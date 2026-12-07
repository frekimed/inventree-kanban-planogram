"""Exhaustive unit tests for kanban_planogram.services.geometry and seed catalog."""

import pytest

from kanban_planogram.fixtures.ed_seed_catalog import (
    BIN_TEMPLATE_BY_ID,
    ED_PILOT_RACKS,
    STANDARD_BIN_CATALOG,
    STANDARD_WIRE_RACKS,
    WIRE_RACK_BY_ID,
)
from kanban_planogram.services.geometry import (
    effective_footprint_mm,
    find_first_open_slot,
    snap_x_to_grid,
    validate_rack_layout,
)


def _metro_48x18():
    rack = WIRE_RACK_BY_ID['METRO-48x18x72']
    return rack['dimensions_mm'], rack['shelves']


def _metro_60x24():
    rack = WIRE_RACK_BY_ID['METRO-60x24x72']
    return rack['dimensions_mm'], rack['shelves']


def test_effective_footprint_modes():
    assert effective_footprint_mm(140, 276, 'front_back_2bin') == (140, 552)
    assert effective_footprint_mm(210, 375, 'side_by_side_2bin') == (420, 375)
    assert effective_footprint_mm(168, 454, 'divided_single_bin') == (168, 454)

    with pytest.raises(ValueError, match='Unsupported layout_mode'):
        effective_footprint_mm(100, 100, 'stacked')


def test_valid_touching_bins_pass():
    dims, shelves = _metro_48x18()
    bins = [
        {
            'location_pk': 101,
            'shelf_index': 2,
            'x_offset_mm': 0,
            'width_mm': 105,
            'height_mm': 76,
            'depth_mm': 187,
            'layout_mode': 'front_back_2bin',
        },
        {
            'location_pk': 102,
            'shelf_index': 2,
            'x_offset_mm': 105,  # Exact touching edge is valid
            'width_mm': 105,
            'height_mm': 76,
            'depth_mm': 187,
            'layout_mode': 'front_back_2bin',
        },
    ]
    assert validate_rack_layout(dims, shelves, bins) == []


def test_overlapping_bins_on_same_shelf_rejected():
    dims, shelves = _metro_48x18()
    bins = [
        {
            'location_pk': 101,
            'shelf_index': 2,
            'x_offset_mm': 0,
            'width_mm': 168,
            'height_mm': 102,
            'depth_mm': 454,
            'layout_mode': 'divided_single_bin',
        },
        {
            'location_pk': 102,
            'shelf_index': 2,
            'x_offset_mm': 150,  # Overlaps by 18 mm
            'width_mm': 168,
            'height_mm': 102,
            'depth_mm': 454,
            'layout_mode': 'divided_single_bin',
        },
    ]
    conflicts = validate_rack_layout(dims, shelves, bins)
    assert len(conflicts) == 1
    assert conflicts[0].code == 'overlap'
    assert conflicts[0].location_pks == [101, 102]
    assert conflicts[0].shelf_index == 2


def test_side_by_side_2bin_uses_double_width_for_collision_and_bounds():
    dims, shelves = _metro_48x18()
    # QUANTUM-QUS240 is 210mm single bin -> 420mm side_by_side_2bin
    bins = [
        {
            'location_pk': 201,
            'shelf_index': 4,
            'x_offset_mm': 0,
            'width_mm': 210,
            'height_mm': 178,
            'depth_mm': 375,
            'layout_mode': 'side_by_side_2bin',
        },
        {
            'location_pk': 202,
            'shelf_index': 4,
            'x_offset_mm': 300,  # Collides with [0, 420]
            'width_mm': 210,
            'height_mm': 178,
            'depth_mm': 375,
            'layout_mode': 'side_by_side_2bin',
        },
    ]
    conflicts = validate_rack_layout(dims, shelves, bins)
    assert any(c.code == 'overlap' and c.location_pks == [201, 202] for c in conflicts)

    # Out of bounds when placed at x=900 (900 + 420 = 1320 > 1219)
    oob_conflicts = validate_rack_layout(
        dims,
        shelves,
        [{**bins[0], 'x_offset_mm': 900}],
    )
    assert len(oob_conflicts) == 1
    assert oob_conflicts[0].code == 'out_of_bounds'


def test_negative_x_offset_rejected():
    dims, shelves = _metro_48x18()
    conflicts = validate_rack_layout(
        dims,
        shelves,
        [
            {
                'location_pk': 301,
                'shelf_index': 3,
                'x_offset_mm': -10,
                'width_mm': 105,
                'height_mm': 76,
                'depth_mm': 137,
                'layout_mode': 'front_back_2bin',
            }
        ],
    )
    assert len(conflicts) == 1
    assert conflicts[0].code == 'out_of_bounds'


def test_front_back_2bin_depth_rule_enforced_per_rack_depth():
    # QUS230 has depth 276mm -> front_back_2bin needs 552mm
    bin_qus230 = {
        'location_pk': 401,
        'shelf_index': 2,
        'x_offset_mm': 0,
        'width_mm': 140,
        'height_mm': 127,
        'depth_mm': 276,
        'layout_mode': 'front_back_2bin',
    }
    # Fails on 18" deep Metro rack (457mm < 552mm)
    dims_18, shelves_18 = _metro_48x18()
    conflicts_18 = validate_rack_layout(dims_18, shelves_18, [bin_qus230])
    assert len(conflicts_18) == 1
    assert conflicts_18[0].code == 'depth_exceeded'
    assert 'side_by_side_2bin' in conflicts_18[0].message

    # Passes on 24" deep Metro rack (610mm >= 552mm)
    dims_24, shelves_24 = _metro_60x24()
    assert validate_rack_layout(dims_24, shelves_24, [bin_qus230]) == []

    # Passes on 18" rack when switched to side_by_side_2bin (depth 276 <= 457)
    assert (
        validate_rack_layout(
            dims_18,
            shelves_18,
            [{**bin_qus230, 'layout_mode': 'side_by_side_2bin'}],
        )
        == []
    )


def test_shelf_clearance_and_nonexistent_shelf_rejected():
    dims, shelves = _metro_48x18()
    # S2 clearance is 320mm; 350mm tall bin must fail
    tall_conflicts = validate_rack_layout(
        dims,
        shelves,
        [
            {
                'location_pk': 501,
                'shelf_index': 2,
                'x_offset_mm': 0,
                'width_mm': 105,
                'height_mm': 350,
                'depth_mm': 137,
                'layout_mode': 'front_back_2bin',
            }
        ],
    )
    assert len(tall_conflicts) == 1
    assert tall_conflicts[0].code == 'height_exceeded'

    missing_shelf = validate_rack_layout(
        dims,
        shelves,
        [
            {
                'location_pk': 502,
                'shelf_index': 99,
                'x_offset_mm': 0,
                'width_mm': 105,
                'height_mm': 76,
                'depth_mm': 137,
                'layout_mode': 'front_back_2bin',
            }
        ],
    )
    assert len(missing_shelf) == 1
    assert missing_shelf[0].code == 'invalid_shelf'


def test_snap_x_to_grid_and_find_first_open_slot():
    assert snap_x_to_grid(146, 140, 1219, 10) == 150
    assert snap_x_to_grid(-25, 140, 1219, 10) == 0
    assert snap_x_to_grid(1200, 140, 1219, 10) == 1079

    dims, shelves = _metro_48x18()
    existing = [
        {
            'location_pk': 1,
            'shelf_index': 1,
            'x_offset_mm': 0,
            'width_mm': 168,
            'height_mm': 102,
            'depth_mm': 454,
            'layout_mode': 'divided_single_bin',
        }
    ]
    slot = find_first_open_slot(
        dims,
        shelves,
        existing,
        width_mm=168,
        height_mm=102,
        depth_mm=454,
        layout_mode='divided_single_bin',
        grid_mm=10,
    )
    assert slot == (1, 170)


def test_all_seed_catalog_and_ed_pilot_racks_pass_geometry_validation():
    """Every seeded ED Trauma Metro wire rack must be 100% geometry-valid."""
    assert len(STANDARD_WIRE_RACKS) == 4
    assert len(STANDARD_BIN_CATALOG) == 8
    assert all(b.get('material') == 'clear' for b in STANDARD_BIN_CATALOG)

    for rack_spec in ED_PILOT_RACKS:
        rack_template = WIRE_RACK_BY_ID[rack_spec['rack_template_id']]
        bins_payload = []
        for idx, b in enumerate(rack_spec['bins'], start=1):
            tpl = BIN_TEMPLATE_BY_ID[b['bin_template_id']]
            bins_payload.append(
                {
                    'location_pk': idx,
                    'shelf_index': b['shelf_index'],
                    'x_offset_mm': b['x_offset_mm'],
                    'width_mm': tpl['width_mm'],
                    'height_mm': tpl['height_mm'],
                    'depth_mm': tpl['depth_mm'],
                    'layout_mode': b['layout_mode'],
                }
            )
        conflicts = validate_rack_layout(
            rack_template['dimensions_mm'],
            rack_template['shelves'],
            bins_payload,
        )
        assert conflicts == [], f"Seed rack {rack_spec['rack_code']} failed: {conflicts}"
