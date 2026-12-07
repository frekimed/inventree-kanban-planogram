"""Exhaustive unit tests for kanban_planogram.services.kanban_state & mmis_export."""

from datetime import datetime, timedelta, timezone

import pytest

from kanban_planogram.services.kanban_state import (
    InvalidStateTransitionError,
    apply_reset,
    apply_restock,
    apply_start_pick,
    apply_trigger,
    parse_kanban_barcode,
)
from kanban_planogram.services.mmis_export import (
    render_replenishment_csv,
    sort_replenishment_queue,
    summarize_replenishment_queue,
)


def _base_bin_meta(state: str = 'STOCKED', updated_at: str | None = None):
    return {
        'schema_version': 1,
        'node_type': 'kanban_bin',
        'kanban_state': state,
        'state_updated_at': updated_at,
        'state_updated_by': 'seed',
        'bin_qty': 25,
    }


def test_parse_kanban_barcode():
    assert parse_kanban_barcode('KANBAN:101') == 101
    assert parse_kanban_barcode('  kanban:42 ') == 42
    assert parse_kanban_barcode('KANBAN:0') is None
    assert parse_kanban_barcode('KANBAN:abc') is None
    assert parse_kanban_barcode('PART:101') is None
    assert parse_kanban_barcode('') is None


def test_stocked_trigger_transitions_to_triggered():
    t0 = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    res = apply_trigger(
        _base_bin_meta('STOCKED'),
        username='nurse_jdoe',
        now=t0,
        source='barcode',
    )
    assert res.previous_state == 'STOCKED'
    assert res.kanban_state == 'TRIGGERED'
    assert res.duplicate is False
    assert res.state_updated_at == '2026-11-28T12:00:00Z'
    assert res.updated_meta['triggered_at'] == '2026-11-28T12:00:00Z'
    assert res.updated_meta['last_trigger_source'] == 'barcode'


def test_duplicate_trigger_within_cooldown_is_idempotent_noop():
    t0 = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    first = apply_trigger(_base_bin_meta('STOCKED'), username='nurse_a', now=t0)

    # Second scan 90 seconds later (< 300s cooldown) -> no-op, does NOT escalate!
    t1 = t0 + timedelta(seconds=90)
    second = apply_trigger(
        first.updated_meta,
        username='nurse_b',
        now=t1,
        cooldown_sec=300,
        force_stockout=False,
    )
    assert second.previous_state == 'TRIGGERED'
    assert second.kanban_state == 'TRIGGERED'
    assert second.duplicate is True
    assert second.state_updated_at == '2026-11-28T12:00:00Z'
    assert second.state_updated_by == 'nurse_a'


def test_trigger_after_cooldown_or_force_stockout_escalates_to_stat():
    t0 = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    first = apply_trigger(_base_bin_meta('STOCKED'), username='nurse_a', now=t0)

    # After 300s cooldown -> STOCKOUT_ALERT
    t_after = t0 + timedelta(seconds=301)
    escalated = apply_trigger(
        first.updated_meta,
        username='nurse_b',
        now=t_after,
        cooldown_sec=300,
    )
    assert escalated.previous_state == 'TRIGGERED'
    assert escalated.kanban_state == 'STOCKOUT_ALERT'
    assert escalated.duplicate is False

    # Force stockout immediately within cooldown -> STOCKOUT_ALERT
    forced = apply_trigger(
        first.updated_meta,
        username='nurse_b',
        now=t0 + timedelta(seconds=10),
        cooldown_sec=300,
        force_stockout=True,
    )
    assert forced.kanban_state == 'STOCKOUT_ALERT'
    assert forced.duplicate is False

    # Already STOCKOUT_ALERT -> idempotent duplicate
    again = apply_trigger(
        escalated.updated_meta,
        username='nurse_c',
        now=t_after + timedelta(seconds=600),
    )
    assert again.kanban_state == 'STOCKOUT_ALERT'
    assert again.duplicate is True


def test_start_pick_and_restock_lifecycle_and_cycle_time():
    t0 = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    triggered = apply_trigger(_base_bin_meta('STOCKED'), username='nurse_a', now=t0)

    t_pick = t0 + timedelta(minutes=12)
    picking = apply_start_pick(
        triggered.updated_meta,
        username='supply_tech1',
        now=t_pick,
    )
    assert picking.previous_state == 'TRIGGERED'
    assert picking.kanban_state == 'PICKING'
    assert picking.duplicate is False
    assert picking.updated_meta['picked_by'] == 'supply_tech1'

    # Idempotent repeat pick
    repeat_pick = apply_start_pick(
        picking.updated_meta,
        username='supply_tech2',
        now=t_pick + timedelta(seconds=30),
    )
    assert repeat_pick.duplicate is True
    assert repeat_pick.kanban_state == 'PICKING'

    # Put-away restock 25 minutes after initial trigger
    t_restock = t0 + timedelta(minutes=25)
    restocked = apply_restock(
        picking.updated_meta,
        username='supply_tech1',
        now=t_restock,
        batch_code='LOT2026A',
        expiry_date='2028-06-30',
    )
    assert restocked.previous_state == 'PICKING'
    assert restocked.kanban_state == 'STOCKED'
    assert restocked.cycle_time_seconds == 1500
    assert restocked.updated_meta['last_batch_code'] == 'LOT2026A'
    assert restocked.updated_meta['last_expiry_date'] == '2028-06-30'
    assert 'picked_by' not in restocked.updated_meta


def test_invalid_transitions_and_admin_reset():
    stocked = _base_bin_meta('STOCKED')
    with pytest.raises(InvalidStateTransitionError):
        apply_start_pick(stocked, username='tech')

    with pytest.raises(InvalidStateTransitionError):
        apply_restock(stocked, username='tech')

    t0 = datetime(2026, 11, 28, 12, 0, 0, tzinfo=timezone.utc)
    reset_res = apply_reset(
        _base_bin_meta('STOCKOUT_ALERT', '2026-11-28T11:00:00Z'),
        username='admin',
        audit_note='Verified Bin A physically stocked',
        now=t0,
    )
    assert reset_res.previous_state == 'STOCKOUT_ALERT'
    assert reset_res.kanban_state == 'STOCKED'
    assert reset_res.updated_meta['last_reset_note'] == 'Verified Bin A physically stocked'


def test_mmis_queue_sorting_summary_and_csv_export():
    items = [
        {
            'location_pk': 102,
            'unit': 'ED',
            'rack_code': 'MAIN-ED-TRAUMA1-R04',
            'shelf_index': 2,
            'x_offset_mm': 210,
            'bin_name': 'MAIN-ED-TRAUMA1-R04-S2-B02',
            'mmis_item_number': 'MED-0081020',
            'part_name': 'Non-Rebreather Mask',
            'bin_qty': 15,
            'warehouse_aisle': 'CS-D01-S2',
            'kanban_state': 'TRIGGERED',
            'triggered_at': '2026-11-28T11:30:00Z',
            'age_minutes': 30,
        },
        {
            'location_pk': 107,
            'unit': 'ED',
            'rack_code': 'MAIN-ED-TRAUMA1-R03',
            'shelf_index': 3,
            'x_offset_mm': 20,
            'bin_name': 'MAIN-ED-TRAUMA1-R03-S3-B01',
            'mmis_item_number': 'MED-0062018',
            'part_name': 'IV Catheter 18G',
            'bin_qty': 50,
            'warehouse_aisle': 'CS-B03-S1',
            'kanban_state': 'STOCKOUT_ALERT',
            'triggered_at': '2026-11-28T11:45:00Z',
            'age_minutes': 15,
        },
        {
            'location_pk': 103,
            'unit': 'ED',
            'rack_code': 'MAIN-ED-TRAUMA1-R03',
            'shelf_index': 2,
            'x_offset_mm': 20,
            'bin_name': 'MAIN-ED-TRAUMA1-R03-S2-B01',
            'mmis_item_number': 'MED-0048192',
            'part_name': 'Gauze Sponge 4x4 Sterile',
            'bin_qty': 25,
            'warehouse_aisle': 'CS-A04-S2',
            'kanban_state': 'TRIGGERED',
            'triggered_at': '2026-11-28T11:00:00Z',
            'age_minutes': 60,
        },
    ]

    # pick_route: STOCKOUT_ALERT first, then warehouse_aisle ASC (CS-A04 before CS-D01)
    by_pick = sort_replenishment_queue(items, 'pick_route')
    assert [i['location_pk'] for i in by_pick] == [107, 103, 102]

    # putaway_route: R03 S2 -> R03 S3 -> R04 S2
    by_putaway = sort_replenishment_queue(items, 'putaway_route')
    assert [i['location_pk'] for i in by_putaway] == [103, 107, 102]

    # age: oldest first (60m -> 30m -> 15m)
    by_age = sort_replenishment_queue(items, 'age')
    assert [i['location_pk'] for i in by_age] == [103, 102, 107]

    summary = summarize_replenishment_queue(by_pick)
    assert summary == {
        'total_open': 3,
        'stockout_count': 1,
        'picking_count': 0,
        'oldest_trigger_minutes': 60,
    }

    csv_text = render_replenishment_csv(by_pick)
    lines = csv_text.strip().splitlines()
    assert lines[0] == (
        'unit,rack_code,shelf_index,bin_name,mmis_item_number,part_name,'
        'bin_qty,warehouse_aisle,kanban_state,triggered_at'
    )
    assert len(lines) == 4
    assert 'MED-0062018' in lines[1]
