"""Unit & DRF API tests for 2D Supply Room Floorplan geometry & endpoints."""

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
        REST_FRAMEWORK={'UNAUTHENTICATED_USER': None},
    )
    django.setup()

import pytest
from rest_framework.test import APIRequestFactory, force_authenticate

from kanban_planogram.api import RoomFloorplanView
from kanban_planogram.services.room_geometry import (
    rotated_footprint_mm,
    validate_room_layout,
)


@dataclass
class FakeUser:
    username: str = 'admin'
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
    metadata: dict[str, Any] = field(default_factory=dict)
    parent: FakeLocation | None = None
    description: str = ''
    save_count: int = field(default=0, init=False)

    def save(self) -> None:
        self.save_count += 1


@dataclass
class FakePart:
    pk: int
    name: str
    IPN: str = ''


def test_rotated_footprint_and_2d_aabb_collision_validation():
    assert rotated_footprint_mm(1219, 457, 0) == (1219, 457)
    assert rotated_footprint_mm(1219, 457, 90) == (457, 1219)
    assert rotated_footprint_mm(1219, 457, 180) == (1219, 457)
    assert rotated_footprint_mm(1219, 457, 270) == (457, 1219)

    with pytest.raises(ValueError, match='Rotation must be'):
        rotated_footprint_mm(1219, 457, 45)

    room_dims = {'width': 4572, 'depth': 3658}

    # Valid North wall + East wall layout
    valid = validate_room_layout(
        room_dims,
        [
            {'location_pk': 15, 'x_mm': 200, 'y_mm': 150, 'width_mm': 1219, 'depth_mm': 457, 'rotation_deg': 0},
            {'location_pk': 16, 'x_mm': 3800, 'y_mm': 200, 'width_mm': 1524, 'depth_mm': 610, 'rotation_deg': 90},
        ],
    )
    assert valid == []

    # Overlapping fixtures rejected
    overlapping = validate_room_layout(
        room_dims,
        [
            {'location_pk': 15, 'x_mm': 200, 'y_mm': 150, 'width_mm': 1219, 'depth_mm': 457, 'rotation_deg': 0},
            {'location_pk': 16, 'x_mm': 1000, 'y_mm': 300, 'width_mm': 1524, 'depth_mm': 610, 'rotation_deg': 0},
        ],
    )
    assert len(overlapping) == 1
    assert overlapping[0].code == 'overlap'
    assert overlapping[0].location_pks == [15, 16]

    # Out-of-bounds rotated fixture rejected (x=4200 + 610 > 4572)
    oob = validate_room_layout(
        room_dims,
        [
            {'location_pk': 16, 'x_mm': 4200, 'y_mm': 200, 'width_mm': 1524, 'depth_mm': 610, 'rotation_deg': 90},
        ],
    )
    assert len(oob) == 1
    assert oob[0].code == 'out_of_bounds'


def test_get_and_put_room_floorplan_endpoint():
    ed = FakeLocation(pk=2, name='ED', pathstring='MAIN/ED')
    room = FakeLocation(
        pk=3,
        name='TRAUMA-1',
        pathstring='MAIN/ED/TRAUMA-1',
        parent=ed,
    )
    rack3 = FakeLocation(
        pk=15,
        name='MAIN-ED-TRAUMA1-R03',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03',
        parent=room,
        metadata={
            'kanban_planogram': {
                'node_type': 'wire_rack',
                'rack_code': 'MAIN-ED-TRAUMA1-R03',
                'dimensions_mm': {'width': 1219, 'depth': 457, 'height': 1829},
            }
        },
    )
    rack4 = FakeLocation(
        pk=16,
        name='MAIN-ED-TRAUMA1-R04',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R04',
        parent=room,
        metadata={
            'kanban_planogram': {
                'node_type': 'wire_rack',
                'rack_code': 'MAIN-ED-TRAUMA1-R04',
                'dimensions_mm': {'width': 1524, 'depth': 610, 'height': 1829},
            }
        },
    )
    bin1 = FakeLocation(
        pk=101,
        name='MAIN-ED-TRAUMA1-R03-S2-B01',
        pathstring='MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03/B01',
        parent=rack3,
        metadata={
            'kanban_planogram': {
                'node_type': 'kanban_bin',
                'assigned_part_pk': 412,
                'kanban_state': 'STOCKOUT_ALERT',
                'clinical_synonyms': ['4x4 gauze'],
            }
        },
    )
    all_locs = [ed, room, rack3, rack4, bin1]
    parts = {412: FakePart(pk=412, name='Gauze Sponge 4x4 Sterile', IPN='MED-0048192')}

    class StubRoomFloorplanView(RoomFloorplanView):
        def _get_all_locations(self):
            return all_locs

        def _get_parts_by_pk(self, part_pks: set[int]):
            return {pk: parts[pk] for pk in part_pks if pk in parts}

        def _atomic_context(self):
            return nullcontext()

    view = StubRoomFloorplanView.as_view()
    factory = APIRequestFactory()
    user = FakeUser()

    # 1. GET auto-tiles unconfigured room, returns default perimeter walls & live item catalog
    req_get = factory.get('/plugin/kanban-planogram/api/room/3/floorplan/')
    force_authenticate(req_get, user=user)
    res_get = view(req_get, pk=3)
    assert res_get.status_code == 200
    assert res_get.data['room_name'] == 'TRAUMA-1'
    assert res_get.data['unit_name'] == 'ED'
    assert res_get.data['layout_version'] == 0
    assert len(res_get.data['fixtures']) == 2
    assert len(res_get.data['walls']) >= 4
    assert len(res_get.data['items']) == 1
    assert res_get.data['items'][0]['part_name'] == 'Gauze Sponge 4x4 Sterile'
    assert res_get.data['items'][0]['rack_pk'] == 15
    assert res_get.data['items'][0]['kanban_state'] == 'STOCKOUT_ALERT'
    r03 = next(f for f in res_get.data['fixtures'] if f['location_pk'] == 15)
    assert r03['stockout_count'] == 1
    assert '4x4 gauze' in r03['searchable_terms']

    # 2. PUT valid rotated 2D layout + custom drawn interior partition wall increments version to 1
    req_put = factory.put(
        '/plugin/kanban-planogram/api/room/3/floorplan/',
        data={
            'layout_version': 0,
            'dimensions_mm': {'width': 4572, 'depth': 3658},
            'grid_mm': 100,
            'door_wall': 'south',
            'door_offset_mm': 1800,
            'door_width_mm': 914,
            'walls': [
                {
                    'id': 'wall-north',
                    'x1_mm': 0,
                    'y1_mm': 0,
                    'x2_mm': 4572,
                    'y2_mm': 0,
                    'thickness_mm': 120,
                    'kind': 'wall',
                    'label': '',
                },
                {
                    'id': 'partition-alcove',
                    'x1_mm': 2200,
                    'y1_mm': 0,
                    'x2_mm': 2200,
                    'y2_mm': 1600,
                    'thickness_mm': 100,
                    'kind': 'partition',
                    'label': 'Alcove Divider',
                },
            ],
            'fixtures': [
                {'location_pk': 15, 'x_mm': 200, 'y_mm': 150, 'rotation_deg': 0},
                {'location_pk': 16, 'x_mm': 3800, 'y_mm': 200, 'rotation_deg': 90},
            ],
        },
        format='json',
    )
    force_authenticate(req_put, user=user)
    res_put = view(req_put, pk=3)
    assert res_put.status_code == 200
    assert res_put.data['layout_version'] == 1
    assert len(res_put.data['walls']) == 2
    assert res_put.data['walls'][1]['kind'] == 'partition'
    assert room.save_count == 1

    # 2b. PUT wall exceeding room bounds -> 400 Bad Request
    req_bad_wall = factory.put(
        '/plugin/kanban-planogram/api/room/3/floorplan/',
        data={
            'layout_version': 1,
            'dimensions_mm': {'width': 4572, 'depth': 3658},
            'walls': [
                {
                    'id': 'wall-oob',
                    'x1_mm': 0,
                    'y1_mm': 0,
                    'x2_mm': 6000,
                    'y2_mm': 0,
                    'kind': 'wall',
                }
            ],
            'fixtures': [],
        },
        format='json',
    )
    force_authenticate(req_bad_wall, user=user)
    res_bad_wall = view(req_bad_wall, pk=3)
    assert res_bad_wall.status_code == 400
    assert any(c['code'] == 'wall_out_of_bounds' for c in res_bad_wall.data['conflicts'])

    # 3. PUT stale layout_version=0 -> 409 Conflict
    req_stale = factory.put(
        '/plugin/kanban-planogram/api/room/3/floorplan/',
        data={
            'layout_version': 0,
            'dimensions_mm': {'width': 4572, 'depth': 3658},
            'fixtures': [],
        },
        format='json',
    )
    force_authenticate(req_stale, user=user)
    assert view(req_stale, pk=3).status_code == 409

    # 4. PUT overlapping racks -> 400 Bad Request
    req_overlap = factory.put(
        '/plugin/kanban-planogram/api/room/3/floorplan/',
        data={
            'layout_version': 1,
            'dimensions_mm': {'width': 4572, 'depth': 3658},
            'fixtures': [
                {'location_pk': 15, 'x_mm': 200, 'y_mm': 200, 'rotation_deg': 0},
                {'location_pk': 16, 'x_mm': 500, 'y_mm': 250, 'rotation_deg': 0},
            ],
        },
        format='json',
    )
    force_authenticate(req_overlap, user=user)
    res_overlap = view(req_overlap, pk=3)
    assert res_overlap.status_code == 400
    assert any(c['code'] == 'overlap' for c in res_overlap.data['conflicts'])
