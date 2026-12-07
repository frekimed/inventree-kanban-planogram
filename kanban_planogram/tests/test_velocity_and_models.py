"""Phase 5 unit tests for velocity analytics, bin right-sizing, and audit models."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import django
from django.conf import settings

if not settings.configured:
    settings.configure(
        DEBUG=True,
        SECRET_KEY='test-secret-key',
        ROOT_URLCONF=__name__,
        ALLOWED_HOSTS=['*'],
        INSTALLED_APPS=[
            'django.contrib.auth',
            'django.contrib.contenttypes',
            'rest_framework',
            'kanban_planogram',
        ],
        REST_FRAMEWORK={'UNAUTHENTICATED_USER': None},
    )
    django.setup()

from rest_framework.test import APIRequestFactory, force_authenticate

from kanban_planogram.api import VelocityAnalyticsView
from kanban_planogram.services.velocity import (
    aggregate_velocity_analytics,
    compute_recommended_bin_qty,
)


@dataclass
class FakeUser:
    username: str = 'cs_tech'
    is_authenticated: bool = True
    perms: frozenset[str] = frozenset({'stock.view_stocklocation'})

    def has_perm(self, perm: str) -> bool:
        return perm in self.perms


@dataclass
class FakeLocation:
    pk: int
    name: str
    metadata: dict[str, Any] = field(default_factory=dict)
    parent: FakeLocation | None = None


@dataclass
class FakePart:
    pk: int
    name: str


def test_compute_recommended_bin_qty_thresholds():
    # Frequent STAT stockouts -> high priority +50% upsize
    rec, prio, reason = compute_recommended_bin_qty(
        50,
        stockout_count=3,
        triggers_per_week=3.5,
        window_days=30,
    )
    assert prio == 'high'
    assert rec == 80  # ceil(75 / 10) * 10
    assert '3 STAT stockouts' in reason

    # High turnover without stockout -> medium priority +25%
    rec2, prio2, reason2 = compute_recommended_bin_qty(
        25,
        stockout_count=0,
        triggers_per_week=4.5,
        window_days=30,
    )
    assert prio2 == 'medium'
    assert rec2 == 35
    assert 'High turnover' in reason2

    # Healthy bin -> low priority, unchanged qty
    rec3, prio3, _ = compute_recommended_bin_qty(
        25,
        stockout_count=0,
        triggers_per_week=1.2,
        window_days=30,
    )
    assert prio3 == 'low'
    assert rec3 == 25


def test_velocity_analytics_endpoint_with_audit_events_and_live_fallback():
    hosp = FakeLocation(pk=1, name='MAIN')
    ed = FakeLocation(pk=2, name='ED', parent=hosp)
    room = FakeLocation(pk=3, name='TRAUMA-1', parent=ed)
    rack = FakeLocation(
        pk=15,
        name='MAIN-ED-TRAUMA1-R03',
        parent=room,
        metadata={
            'kanban_planogram': {
                'node_type': 'wire_rack',
                'rack_code': 'MAIN-ED-TRAUMA1-R03',
            }
        },
    )
    bin_iv = FakeLocation(
        pk=107,
        name='MAIN-ED-TRAUMA1-R03-S3-B01',
        parent=rack,
        metadata={
            'kanban_planogram': {
                'node_type': 'kanban_bin',
                'shelf_index': 3,
                'assigned_part_pk': 407,
                'bin_qty': 50,
                'mmis_item_number': 'MED-0062018',
                'kanban_state': 'STOCKOUT_ALERT',
            }
        },
    )
    bin_gauze = FakeLocation(
        pk=103,
        name='MAIN-ED-TRAUMA1-R03-S2-B01',
        parent=rack,
        metadata={
            'kanban_planogram': {
                'node_type': 'kanban_bin',
                'shelf_index': 2,
                'assigned_part_pk': 403,
                'bin_qty': 25,
                'mmis_item_number': 'MED-0048192',
                'kanban_state': 'STOCKED',
            }
        },
    )
    all_locs = [hosp, ed, room, rack, bin_iv, bin_gauze]
    parts = {
        407: FakePart(pk=407, name='IV Catheter Safety 18G'),
        403: FakePart(pk=403, name='Gauze Sponge 4x4 Sterile'),
    }

    now = datetime.now(tz=timezone.utc)
    sample_events = [
        {
            'location_pk': 107,
            'unit_pk': 2,
            'event_type': 'TRIGGERED',
            'previous_state': 'STOCKED',
            'new_state': 'TRIGGERED',
            'cycle_time_seconds': None,
            'occurred_at': now - timedelta(days=5),
        },
        {
            'location_pk': 107,
            'unit_pk': 2,
            'event_type': 'STOCKOUT_ALERT',
            'previous_state': 'TRIGGERED',
            'new_state': 'STOCKOUT_ALERT',
            'cycle_time_seconds': None,
            'occurred_at': now - timedelta(days=5),
        },
        {
            'location_pk': 107,
            'unit_pk': 2,
            'event_type': 'STOCKOUT_ALERT',
            'previous_state': 'STOCKED',
            'new_state': 'STOCKOUT_ALERT',
            'cycle_time_seconds': None,
            'occurred_at': now - timedelta(days=2),
        },
        {
            'location_pk': 107,
            'unit_pk': 2,
            'event_type': 'RESTOCKED',
            'previous_state': 'PICKING',
            'new_state': 'STOCKED',
            'cycle_time_seconds': 2400,  # 40 min
            'occurred_at': now - timedelta(days=2),
        },
    ]

    class StubVelocityView(VelocityAnalyticsView):
        events_to_return = sample_events

        def _get_all_locations(self):
            return all_locs

        def _get_parts_by_pk(self, part_pks: set[int]):
            return {pk: parts[pk] for pk in part_pks if pk in parts}

        def _get_replenishment_events(self, *, since, unit_pk):
            return self.events_to_return

    factory = APIRequestFactory()
    user = FakeUser()

    # 1. With audit log events -> high-priority upsize alert ranked first
    req = factory.get('/plugin/kanban-planogram/api/analytics/velocity/?unit_pk=2&days=30')
    force_authenticate(req, user=user)
    res = StubVelocityView.as_view()(req)
    assert res.status_code == 200
    assert res.data['data_source'] == 'audit_log'
    assert res.data['summary']['total_stockouts'] == 2
    assert res.data['summary']['upsize_candidate_count'] == 1
    assert res.data['summary']['avg_cycle_minutes'] == 40.0
    top_bin = res.data['bins'][0]
    assert top_bin['location_pk'] == 107
    assert top_bin['upsize_priority'] == 'high'
    assert top_bin['recommended_bin_qty'] == 80

    # 2. Live snapshot fallback when no audit events exist yet
    class StubLiveFallbackView(StubVelocityView):
        events_to_return = []

    req_live = factory.get('/plugin/kanban-planogram/api/analytics/velocity/?days=30')
    force_authenticate(req_live, user=user)
    res_live = StubLiveFallbackView.as_view()(req_live)
    assert res_live.status_code == 200
    assert res_live.data['data_source'] == 'live_snapshot'
    assert res_live.data['summary']['total_stockouts'] == 1
    assert res_live.data['bins'][0]['upsize_priority'] == 'medium'


def test_zero_phi_guardrail_in_phase5_models_and_migrations():
    """Verify Phase 5 models, migrations, and velocity engine contain zero PHI fields."""
    forbidden = ('patient_name', 'mrn', 'encounter_id', 'date_of_birth', 'ssn', 'billing_code')
    root = Path(__file__).resolve().parent.parent
    for rel in ('models.py', 'admin.py', 'apps.py', 'services/velocity.py', 'migrations/0001_initial.py'):
        text = (root / rel).read_text(encoding='utf-8').lower()
        for token in forbidden:
            assert token not in text, f'Forbidden PHI token {token!r} found in {rel}'

    # Also verify pure aggregate function handles empty lists cleanly
    empty = aggregate_velocity_analytics(
        bins=[],
        events=[],
        window_days=30,
        unit_pk=None,
        available_units=[],
    )
    assert empty['summary']['upsize_candidate_count'] == 0
    assert empty['bins'] == []
