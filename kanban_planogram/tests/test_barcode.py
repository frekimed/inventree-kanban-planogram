"""Integration tests for KANBAN:<pk> barcode scanning & end-to-end replenishment."""

from __future__ import annotations

from dataclasses import dataclass, field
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
        ],
        REST_FRAMEWORK={
            'UNAUTHENTICATED_USER': None,
        },
    )
    django.setup()

from rest_framework.test import APIRequestFactory, force_authenticate

from kanban_planogram.api import (
    BarcodeScanView,
    BinPickView,
    BinResetView,
    BinRestockView,
    BinTriggerView,
    ReplenishmentExportView,
    ReplenishmentQueueView,
)


@dataclass
class FakeUser:
    username: str = 'nurse_jdoe'
    is_authenticated: bool = True
    perms: frozenset[str] = frozenset(
        {
            'stock.view_stocklocation',
            'stock.change_stocklocation',
            'stock.change_stockitem',
        }
    )

    def has_perm(self, perm: str) -> bool:
        return perm in self.perms


@dataclass
class FakeLocation:
    pk: int
    name: str
    metadata: dict[str, Any] = field(default_factory=dict)
    parent: FakeLocation | None = None

    @property
    def parent_id(self) -> int | None:
        return self.parent.pk if self.parent else None

    def save(self) -> None:
        return None


@dataclass
class FakePart:
    pk: int
    name: str


def _build_ed_hierarchy():
    hospital = FakeLocation(pk=1, name='MAIN')
    ed_unit = FakeLocation(pk=2, name='ED', parent=hospital)
    room = FakeLocation(pk=3, name='TRAUMA-1', parent=ed_unit)
    rack = FakeLocation(
        pk=15,
        name='MAIN-ED-TRAUMA1-R03',
        parent=room,
        metadata={
            'kanban_planogram': {
                'schema_version': 1,
                'node_type': 'wire_rack',
                'rack_code': 'MAIN-ED-TRAUMA1-R03',
            }
        },
    )
    bin_gauze = FakeLocation(
        pk=101,
        name='MAIN-ED-TRAUMA1-R03-S2-B01',
        parent=rack,
        metadata={
            'kanban_planogram': {
                'schema_version': 1,
                'node_type': 'kanban_bin',
                'shelf_index': 2,
                'x_offset_mm': 20,
                'assigned_part_pk': 412,
                'bin_qty': 25,
                'kanban_state': 'STOCKED',
                'mmis_item_number': 'MED-0048192',
                'warehouse_aisle': 'CS-A04-S2',
            }
        },
    )
    locations = {loc.pk: loc for loc in [hospital, ed_unit, room, rack, bin_gauze]}
    parts = {412: FakePart(pk=412, name='Gauze Sponge 4x4 Sterile')}
    return locations, parts


def _wire_views(locations: dict[int, FakeLocation], parts: dict[int, FakePart]):
    class StubActionMixin:
        def _get_plugin_setting(self, key: str, default: Any = None) -> Any:
            if key == 'DUPLICATE_SCAN_COOLDOWN_SEC':
                return 300
            if key == 'ENABLE_AUTO_STOCK_TRANSFER':
                return False
            return default

        def _get_bin_location(self, pk: int):
            return locations.get(pk)

        def _get_part_name(self, part_pk: int | None) -> str:
            return parts[int(part_pk)].name if part_pk and int(part_pk) in parts else ''

    class StubScan(StubActionMixin, BarcodeScanView):
        pass

    class StubTrigger(StubActionMixin, BinTriggerView):
        pass

    class StubPick(StubActionMixin, BinPickView):
        pass

    class StubRestock(StubActionMixin, BinRestockView):
        pass

    class StubReset(StubActionMixin, BinResetView):
        pass

    class StubQueueMixin:
        def _get_all_locations(self):
            return list(locations.values())

        def _get_parts_by_pk(self, part_pks: set[int]):
            return {pk: parts[pk] for pk in part_pks if pk in parts}

    class StubQueue(StubQueueMixin, ReplenishmentQueueView):
        pass

    class StubExport(StubQueueMixin, ReplenishmentExportView):
        pass

    return {
        'scan': StubScan.as_view(),
        'trigger': StubTrigger.as_view(),
        'pick': StubPick.as_view(),
        'restock': StubRestock.as_view(),
        'reset': StubReset.as_view(),
        'queue': StubQueue.as_view(),
        'export': StubExport.as_view(),
    }


def test_full_end_to_end_2bin_kanban_lifecycle():
    """Phase 3 Gate: STOCKED -> KANBAN:101 scan -> TRIGGERED -> queue & CSV -> PICKING -> STOCKED."""
    locations, parts = _build_ed_hierarchy()
    views = _wire_views(locations, parts)
    factory = APIRequestFactory()

    nurse = FakeUser(
        username='nurse_jdoe',
        perms=frozenset({'stock.view_stocklocation'}),
    )
    supply_tech = FakeUser(
        username='supply_tech1',
        perms=frozenset({'stock.view_stocklocation', 'stock.change_stockitem'}),
    )

    # 1. Nurse scans KANBAN:101 (case-insensitive) -> STOCKED -> TRIGGERED
    req_scan = factory.post(
        '/plugin/kanban-planogram/api/barcode/scan/',
        data={'barcode': 'kanban:101', 'mode': 'trigger'},
        format='json',
    )
    force_authenticate(req_scan, user=nurse)
    res_scan = views['scan'](req_scan)
    assert res_scan.status_code == 200
    assert res_scan.data['previous_state'] == 'STOCKED'
    assert res_scan.data['kanban_state'] == 'TRIGGERED'
    assert res_scan.data['duplicate'] is False
    assert res_scan.data['part_name'] == 'Gauze Sponge 4x4 Sterile'

    # 2. Immediate duplicate scan within cooldown -> duplicate=True, remains TRIGGERED
    req_dup = factory.post(
        '/plugin/kanban-planogram/api/barcode/scan/',
        data={'barcode': 'KANBAN:101', 'mode': 'trigger'},
        format='json',
    )
    force_authenticate(req_dup, user=nurse)
    res_dup = views['scan'](req_dup)
    assert res_dup.status_code == 200
    assert res_dup.data['kanban_state'] == 'TRIGGERED'
    assert res_dup.data['duplicate'] is True

    # 3. Appears in Central Supply replenishment queue filtered by ED unit (pk=2)
    req_queue = factory.get(
        '/plugin/kanban-planogram/api/replenishment/queue/?unit_pk=2&sort=pick_route'
    )
    force_authenticate(req_queue, user=supply_tech)
    res_queue = views['queue'](req_queue)
    assert res_queue.status_code == 200
    assert res_queue.data['total_open'] == 1
    assert res_queue.data['queue'][0]['location_pk'] == 101
    assert res_queue.data['queue'][0]['unit'] == 'ED'
    assert res_queue.data['queue'][0]['rack_code'] == 'MAIN-ED-TRAUMA1-R03'
    assert res_queue.data['available_units'] == [{'pk': 2, 'name': 'ED'}]

    # 4. Appears in downloadable MMIS CSV export
    req_csv = factory.get(
        '/plugin/kanban-planogram/api/replenishment/export/?format=csv&unit_pk=2'
    )
    force_authenticate(req_csv, user=supply_tech)
    res_csv = views['export'](req_csv)
    assert res_csv.status_code == 200
    assert 'text/csv' in res_csv['Content-Type']
    csv_text = res_csv.content.decode('utf-8')
    assert 'MED-0048192' in csv_text
    assert 'Gauze Sponge 4x4 Sterile' in csv_text

    # 5. Nurse cannot call pick (lacks stock.change_stockitem) -> 403
    req_nurse_pick = factory.post('/plugin/kanban-planogram/api/bin/101/pick/')
    force_authenticate(req_nurse_pick, user=nurse)
    assert views['pick'](req_nurse_pick, pk=101).status_code == 403

    # 6. Central Supply starts pick -> PICKING
    req_pick = factory.post('/plugin/kanban-planogram/api/bin/101/pick/')
    force_authenticate(req_pick, user=supply_tech)
    res_pick = views['pick'](req_pick, pk=101)
    assert res_pick.status_code == 200
    assert res_pick.data['kanban_state'] == 'PICKING'

    # 7. Central Supply scans put-away restock with lot & expiry -> STOCKED
    req_restock = factory.post(
        '/plugin/kanban-planogram/api/bin/101/restock/',
        data={'batch_code': 'LOT2026A', 'expiry_date': '2028-06-30'},
        format='json',
    )
    force_authenticate(req_restock, user=supply_tech)
    res_restock = views['restock'](req_restock, pk=101)
    assert res_restock.status_code == 200
    assert res_restock.data['previous_state'] == 'PICKING'
    assert res_restock.data['kanban_state'] == 'STOCKED'

    # 8. Queue is now empty
    req_queue_after = factory.get('/plugin/kanban-planogram/api/replenishment/queue/')
    force_authenticate(req_queue_after, user=supply_tech)
    res_queue_after = views['queue'](req_queue_after)
    assert res_queue_after.data['total_open'] == 0


def test_invalid_barcodes_and_non_bin_location_rejected():
    locations, parts = _build_ed_hierarchy()
    views = _wire_views(locations, parts)
    factory = APIRequestFactory()
    user = FakeUser()

    # Invalid prefix -> 400
    req_bad = factory.post(
        '/plugin/kanban-planogram/api/barcode/scan/',
        data={'barcode': 'PART:412', 'mode': 'trigger'},
        format='json',
    )
    force_authenticate(req_bad, user=user)
    assert views['scan'](req_bad).status_code == 400

    # Non-existent location -> 404
    req_missing = factory.post(
        '/plugin/kanban-planogram/api/barcode/scan/',
        data={'barcode': 'KANBAN:9999', 'mode': 'trigger'},
        format='json',
    )
    force_authenticate(req_missing, user=user)
    assert views['scan'](req_missing).status_code == 404

    # Wire rack (pk=15) is not a kanban_bin -> 400
    req_rack = factory.post(
        '/plugin/kanban-planogram/api/barcode/scan/',
        data={'barcode': 'KANBAN:15', 'mode': 'trigger'},
        format='json',
    )
    force_authenticate(req_rack, user=user)
    assert views['scan'](req_rack).status_code == 400
