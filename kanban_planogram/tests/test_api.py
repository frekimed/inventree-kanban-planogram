"""DRF API unit tests for GET/PUT /rack/<pk>/layout/, /catalog/, and /health/."""

from __future__ import annotations

from contextlib import nullcontext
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
    CatalogView,
    PluginHealthView,
    RackDirectoryView,
    RackLayoutView,
)
from kanban_planogram.fixtures.ed_seed_catalog import (
    BIN_TEMPLATE_BY_ID,
    ED_PILOT_RACKS,
    WIRE_RACK_BY_ID,
)


@dataclass
class FakeUser:
    username: str = 'nurse_jdoe'
    is_authenticated: bool = True
    perms: frozenset[str] = frozenset(
        {'stock.view_stocklocation', 'stock.change_stocklocation'}
    )

    def has_perm(self, perm: str) -> bool:
        return perm in self.perms


@dataclass
class FakeLocation:
    pk: int
    name: str
    pathstring: str
    metadata: dict[str, Any]
    description: str = ''
    save_count: int = field(default=0, init=False)

    def save(self) -> None:
        self.save_count += 1


@dataclass
class FakePart:
    pk: int
    name: str
    IPN: str
    thumbnail_url: str | None = None

    def get_thumbnail_url(self) -> str | None:
        return self.thumbnail_url


def _build_seeded_fakes():
    rack_spec = ED_PILOT_RACKS[0]
    rack_template = WIRE_RACK_BY_ID[rack_spec['rack_template_id']]
    rack = FakeLocation(
        pk=15,
        name=rack_spec['rack_code'],
        pathstring=f"MAIN/ED/TRAUMA-1/{rack_spec['rack_code']}",
        description=rack_spec['description'],
        metadata={
            'kanban_planogram': {
                'schema_version': 1,
                'node_type': 'wire_rack',
                'fixture_type': 'wire_rack',
                'view_mode': 'elevation',
                'rack_code': rack_spec['rack_code'],
                'rack_template_id': rack_spec['rack_template_id'],
                'layout_version': 4,
                'dimensions_mm': dict(rack_template['dimensions_mm']),
                'golden_zone_mm': dict(rack_template['golden_zone_mm']),
                'shelves': [dict(s) for s in rack_template['shelves']],
            }
        },
    )

    children = []
    parts = {}
    for idx, b in enumerate(rack_spec['bins'], start=1):
        tpl = BIN_TEMPLATE_BY_ID[b['bin_template_id']]
        loc_pk = 100 + idx
        part_pk = None
        if b['part_name']:
            part_pk = 400 + idx
            parts[part_pk] = FakePart(
                pk=part_pk,
                name=b['part_name'],
                IPN=b['ipn'],
                thumbnail_url=f'/media/part_images/{part_pk}.thumbnail.png',
            )
        children.append(
            FakeLocation(
                pk=loc_pk,
                name=f"{rack_spec['rack_code']}-{b['slot_code']}",
                pathstring=f"MAIN/ED/TRAUMA-1/{rack_spec['rack_code']}/{rack_spec['rack_code']}-{b['slot_code']}",
                metadata={
                    'kanban_planogram': {
                        'schema_version': 1,
                        'node_type': 'kanban_bin',
                        'bin_template_id': b['bin_template_id'],
                        'shelf_index': b['shelf_index'],
                        'x_offset_mm': b['x_offset_mm'],
                        'width_mm': tpl['width_mm'],
                        'height_mm': tpl['height_mm'],
                        'depth_mm': tpl['depth_mm'],
                        'layout_mode': b['layout_mode'],
                        'assigned_part_pk': part_pk,
                        'bin_qty': b['bin_qty'],
                        'kanban_state': b['kanban_state'],
                        'state_updated_at': '2026-11-27T14:22:10Z',
                        'state_updated_by': 'nurse_jdoe',
                        'mmis_item_number': b['mmis_item_number'],
                        'warehouse_aisle': b['warehouse_aisle'],
                        'clinical_synonyms': list(b['clinical_synonyms']),
                    }
                },
            )
        )
    return rack, children, parts


def _make_stub_view(locations_map, parts_map):
    class StubRackLayoutView(RackLayoutView):
        def _get_location_and_children(self, pk: int):
            return locations_map.get(pk, (None, []))

        def _get_parts_by_pk(self, part_pks: set[int]):
            return {pk: parts_map[pk] for pk in part_pks if pk in parts_map}

        def _atomic_context(self):
            return nullcontext()

    return StubRackLayoutView.as_view()


def _build_put_payload(rack: FakeLocation, children: list[FakeLocation], **overrides):
    meta = rack.metadata['kanban_planogram']
    payload = {
        'layout_version': meta['layout_version'],
        'rack_code': meta['rack_code'],
        'rack_template_id': meta['rack_template_id'],
        'dimensions_mm': dict(meta['dimensions_mm']),
        'golden_zone_mm': dict(meta['golden_zone_mm']),
        'shelves': [dict(s) for s in meta['shelves']],
        'bins': [
            {
                'location_pk': c.pk,
                'shelf_index': c.metadata['kanban_planogram']['shelf_index'],
                'x_offset_mm': c.metadata['kanban_planogram']['x_offset_mm'],
                'width_mm': c.metadata['kanban_planogram']['width_mm'],
                'height_mm': c.metadata['kanban_planogram']['height_mm'],
                'depth_mm': c.metadata['kanban_planogram']['depth_mm'],
                'bin_template_id': c.metadata['kanban_planogram']['bin_template_id'],
                'layout_mode': c.metadata['kanban_planogram']['layout_mode'],
                'assigned_part_pk': c.metadata['kanban_planogram']['assigned_part_pk'],
                'bin_qty': c.metadata['kanban_planogram']['bin_qty'],
                'mmis_item_number': c.metadata['kanban_planogram']['mmis_item_number'],
                'warehouse_aisle': c.metadata['kanban_planogram']['warehouse_aisle'],
                'clinical_synonyms': list(
                    c.metadata['kanban_planogram']['clinical_synonyms']
                ),
            }
            for c in children
        ],
    }
    payload.update(overrides)
    return payload


def test_health_and_catalog_endpoints():
    factory = APIRequestFactory()
    user = FakeUser()

    req_health = factory.get('/plugin/kanban-planogram/api/health/')
    force_authenticate(req_health, user=user)
    res_health = PluginHealthView.as_view()(req_health)
    assert res_health.status_code == 200
    assert res_health.data['status'] == 'ok'

    req_catalog = factory.get('/plugin/kanban-planogram/api/catalog/')
    force_authenticate(req_catalog, user=user)
    res_catalog = CatalogView.as_view()(req_catalog)
    assert res_catalog.status_code == 200
    assert len(res_catalog.data['racks']) == 4
    assert len(res_catalog.data['bins']) == 8


def test_get_rack_layout_returns_full_serialized_metro_rack():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)

    factory = APIRequestFactory()
    request = factory.get('/plugin/kanban-planogram/api/rack/15/layout/')
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=15)

    assert response.status_code == 200
    data = response.data
    assert data['rack_pk'] == 15
    assert data['rack_name'] == 'MAIN-ED-TRAUMA1-R03'
    assert data['is_configured_rack'] is True
    assert data['fixture_type'] == 'wire_rack'
    assert data['view_mode'] == 'elevation'
    assert data['layout_version'] == 4
    assert len(data['shelves']) == 5
    assert len(data['bins']) == 12


def test_get_room_location_lists_child_racks():
    rack, _, _ = _build_seeded_fakes()
    room = FakeLocation(
        pk=10,
        name='TRAUMA-1',
        pathstring='MAIN/ED/TRAUMA-1',
        metadata={},
    )
    view = _make_stub_view({10: (room, [rack])}, {})

    factory = APIRequestFactory()
    request = factory.get('/plugin/kanban-planogram/api/rack/10/layout/')
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=10)

    assert response.status_code == 200
    assert response.data['is_configured_rack'] is False
    assert len(response.data['child_racks']) == 1


def test_get_rack_layout_permission_and_404():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)
    factory = APIRequestFactory()

    req_forbidden = factory.get('/plugin/kanban-planogram/api/rack/15/layout/')
    force_authenticate(req_forbidden, user=FakeUser(perms=frozenset()))
    assert view(req_forbidden, pk=15).status_code == 403

    req_missing = factory.get('/plugin/kanban-planogram/api/rack/999/layout/')
    force_authenticate(req_missing, user=FakeUser())
    assert view(req_missing, pk=999).status_code == 404


def test_put_rack_layout_valid_save_increments_version_and_persists():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)
    factory = APIRequestFactory()

    payload = _build_put_payload(rack, children)
    # Move Shelf 1 Bin 1 (pk=101) from x=20 to x=600 (open space on S1)
    payload['bins'][0]['x_offset_mm'] = 600
    payload['bins'][0]['bin_qty'] = 18

    request = factory.put(
        '/plugin/kanban-planogram/api/rack/15/layout/',
        data=payload,
        format='json',
    )
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=15)

    assert response.status_code == 200
    assert response.data['layout_version'] == 5
    assert rack.save_count == 1
    moved = next(b for b in response.data['bins'] if b['location_pk'] == 101)
    assert moved['x_offset_mm'] == 600
    assert moved['bin_qty'] == 18
    # Existing Kanban state must be preserved
    assert moved['kanban_state'] == 'STOCKED'


def test_put_rack_layout_rejects_overlapping_bins_with_400():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)
    factory = APIRequestFactory()

    payload = _build_put_payload(rack, children)
    # Force S1-B02 (pk=102) onto S1-B01 (pk=101, x=20, w=168) -> overlap!
    payload['bins'][1]['x_offset_mm'] = 100

    request = factory.put(
        '/plugin/kanban-planogram/api/rack/15/layout/',
        data=payload,
        format='json',
    )
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=15)

    assert response.status_code == 400
    assert any(c['code'] == 'overlap' for c in response.data['conflicts'])
    assert rack.save_count == 0


def test_put_rack_layout_rejects_out_of_bounds_with_400():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)
    factory = APIRequestFactory()

    payload = _build_put_payload(rack, children)
    payload['bins'][0]['x_offset_mm'] = 1150  # 1150 + 168 > 1219

    request = factory.put(
        '/plugin/kanban-planogram/api/rack/15/layout/',
        data=payload,
        format='json',
    )
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=15)

    assert response.status_code == 400
    assert any(c['code'] == 'out_of_bounds' for c in response.data['conflicts'])
    assert rack.save_count == 0


def test_put_rack_layout_rejects_stale_version_with_409():
    rack, children, parts = _build_seeded_fakes()
    view = _make_stub_view({15: (rack, children)}, parts)
    factory = APIRequestFactory()

    payload = _build_put_payload(rack, children, layout_version=3)  # Current is 4

    request = factory.put(
        '/plugin/kanban-planogram/api/rack/15/layout/',
        data=payload,
        format='json',
    )
    force_authenticate(request, user=FakeUser())
    response = view(request, pk=15)

    assert response.status_code == 409
    assert response.data['current_layout_version'] == 4
    assert response.data['current_layout']['layout_version'] == 4
    assert rack.save_count == 0


def test_put_rack_layout_initializes_blank_location_and_checks_permissions():
    blank = FakeLocation(
        pk=50,
        name='MAIN-ED-TRAUMA1-R05',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R05',
        metadata={},
    )
    view = _make_stub_view({50: (blank, [])}, {})
    factory = APIRequestFactory()
    metro = WIRE_RACK_BY_ID['METRO-48x24x72']

    setup_payload = {
        'layout_version': 0,
        'rack_code': 'MAIN-ED-TRAUMA1-R05',
        'rack_template_id': 'METRO-48x24x72',
        'dimensions_mm': metro['dimensions_mm'],
        'golden_zone_mm': metro['golden_zone_mm'],
        'shelves': metro['shelves'],
        'bins': [],
    }

    # Clinical read-only user lacking stock.change_stocklocation -> 403
    req_readonly = factory.put(
        '/plugin/kanban-planogram/api/rack/50/layout/',
        data=setup_payload,
        format='json',
    )
    force_authenticate(
        req_readonly,
        user=FakeUser(perms=frozenset({'stock.view_stocklocation'})),
    )
    assert view(req_readonly, pk=50).status_code == 403

    # Admin user initializes new Metro rack -> 200 & layout_version == 1
    req_admin = factory.put(
        '/plugin/kanban-planogram/api/rack/50/layout/',
        data=setup_payload,
        format='json',
    )
    force_authenticate(req_admin, user=FakeUser())
    res = view(req_admin, pk=50)
    assert res.status_code == 200
    assert res.data['is_configured_rack'] is True
    assert res.data['layout_version'] == 1
    assert res.data['dimensions_mm'] == {'width': 1219, 'depth': 610, 'height': 1829}


def test_get_racks_directory_groups_by_room_with_shelves_and_trigger_counts():
    @dataclass
    class TreeLoc:
        pk: int
        name: str
        pathstring: str
        metadata: dict[str, Any]
        parent: TreeLoc | None = None
        description: str = ''

    hosp = TreeLoc(pk=1, name='MAIN', pathstring='MAIN', metadata={})
    ed = TreeLoc(pk=2, name='ED', pathstring='MAIN/ED', metadata={}, parent=hosp)
    room = TreeLoc(
        pk=3, name='TRAUMA-1', pathstring='MAIN/ED/TRAUMA-1', metadata={}, parent=ed
    )
    rack3 = TreeLoc(
        pk=15,
        name='MAIN-ED-TRAUMA1-R03',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03',
        parent=room,
        metadata={
            'kanban_planogram': {
                'node_type': 'wire_rack',
                'rack_code': 'MAIN-ED-TRAUMA1-R03',
                'shelves': [
                    {'index': 1, 'label': 'S1 (Top)', 'elevation_mm': 1650},
                    {'index': 2, 'label': 'S2 (Eye)', 'elevation_mm': 1300},
                ],
            }
        },
    )
    bin1 = TreeLoc(
        pk=101,
        name='MAIN-ED-TRAUMA1-R03-S2-B01',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03/B01',
        parent=rack3,
        metadata={'kanban_planogram': {'node_type': 'kanban_bin', 'kanban_state': 'STOCKOUT_ALERT'}},
    )
    bin2 = TreeLoc(
        pk=102,
        name='MAIN-ED-TRAUMA1-R03-S2-B02',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03/B02',
        parent=rack3,
        metadata={'kanban_planogram': {'node_type': 'kanban_bin', 'kanban_state': 'TRIGGERED'}},
    )
    new_empty_room = TreeLoc(
        pk=4,
        name='MAIN-1',
        pathstring='MAIN/ED/MAIN-1',
        metadata={},
        parent=ed,
    )

    class StubDirectoryView(RackDirectoryView):
        def _get_all_locations(self):
            return [hosp, ed, room, rack3, bin1, bin2, new_empty_room]

    factory = APIRequestFactory()
    req = factory.get('/plugin/kanban-planogram/api/racks/directory/')
    force_authenticate(req, user=FakeUser())
    res = StubDirectoryView.as_view()(req)

    assert res.status_code == 200
    assert len(res.data['rooms']) == 2
    by_name = {r['room_name']: r for r in res.data['rooms']}
    assert 'MAIN-1' in by_name
    assert by_name['MAIN-1']['unit_name'] == 'ED'
    assert by_name['MAIN-1']['racks'] == []
    assert 'MAIN' not in by_name
    assert 'ED' not in by_name

    room_data = by_name['TRAUMA-1']
    assert room_data['unit_name'] == 'ED'
    assert room_data['room_name'] == 'TRAUMA-1'
    assert len(room_data['racks']) == 1
    rack_entry = room_data['racks'][0]
    assert rack_entry['rack_pk'] == 15
    assert rack_entry['bin_count'] == 2
    assert rack_entry['open_trigger_count'] == 2
    assert rack_entry['stockout_count'] == 1
    assert [s['index'] for s in rack_entry['shelves']] == [1, 2]
