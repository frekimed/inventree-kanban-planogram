"""Pure unit-level Kanban velocity & bin right-sizing analytics engine.

Zero-PHI Guardrail:
    Aggregates strictly physical supply bin trigger/stockout frequencies and
    replenishment cycle durations to recommend bin_qty upsizing.
"""

from __future__ import annotations

import math
from typing import Any

PRIORITY_RANK = {'high': 2, 'medium': 1, 'low': 0}


def _round_up_pack(value: float) -> int:
    """Round recommended bin_qty up to a clean clinical pack increment (5 or 10)."""
    step = 10 if value >= 50 else 5
    return int(math.ceil(value / step) * step)


def compute_recommended_bin_qty(
    current_qty: int,
    *,
    stockout_count: int,
    triggers_per_week: float,
    window_days: int,
) -> tuple[int, str, str]:
    """Return (recommended_bin_qty, upsize_priority, recommendation_reason)."""
    qty = max(0, int(current_qty))

    if stockout_count >= 2 or (stockout_count >= 1 and triggers_per_week >= 3.0):
        recommended = max(qty + 5, _round_up_pack(qty * 1.5)) if qty > 0 else 10
        plural = '' if stockout_count == 1 else 's'
        reason = (
            f'{stockout_count} STAT stockout{plural} in {window_days}d '
            f'({triggers_per_week:.1f} triggers/wk) — upsize bin qty '
            f'from {qty} to {recommended}'
        )
        return recommended, 'high', reason

    if stockout_count >= 1:
        recommended = max(qty + 5, _round_up_pack(qty * 1.25)) if qty > 0 else 10
        reason = (
            f'1 STAT stockout in {window_days}d — consider upsizing bin qty '
            f'from {qty} to {recommended}'
        )
        return recommended, 'medium', reason

    if triggers_per_week >= 4.0:
        recommended = max(qty + 5, _round_up_pack(qty * 1.25)) if qty > 0 else 10
        reason = (
            f'High turnover ({triggers_per_week:.1f} triggers/wk) — consider '
            f'upsizing bin qty from {qty} to {recommended}'
        )
        return recommended, 'medium', reason

    return qty, 'low', 'Bin size matches unit demand'


def aggregate_velocity_analytics(
    *,
    bins: list[dict[str, Any]],
    events: list[dict[str, Any]],
    window_days: int,
    unit_pk: int | None,
    available_units: list[dict[str, Any]],
) -> dict[str, Any]:
    """Compute per-bin and unit-wide replenishment velocity & upsizing candidates."""
    days = max(1, min(365, int(window_days)))
    weeks = days / 7.0

    stats_by_bin: dict[int, dict[str, Any]] = {}
    for b in bins:
        pk = int(b['location_pk'])
        stats_by_bin[pk] = {
            'location_pk': pk,
            'bin_name': str(b.get('bin_name', '')),
            'rack_pk': b.get('rack_pk'),
            'rack_code': str(b.get('rack_code', '')),
            'shelf_index': int(b.get('shelf_index', 1)),
            'unit_pk': b.get('unit_pk'),
            'unit_name': str(b.get('unit_name', '')),
            'part_pk': b.get('part_pk'),
            'part_name': str(b.get('part_name', '')),
            'mmis_item_number': str(b.get('mmis_item_number', '')),
            'current_bin_qty': max(0, int(b.get('bin_qty', 0))),
            'current_state': str(b.get('kanban_state', 'STOCKED')).upper(),
            'trigger_count': 0,
            'stockout_count': 0,
            'restock_count': 0,
            'cycle_seconds': [],
        }

    has_audit_events = len(events) > 0
    for ev in events:
        pk = int(ev.get('location_pk', 0))
        if pk not in stats_by_bin:
            # Include historical events for bins belonging to the requested unit even if retired
            ev_unit_pk = ev.get('unit_pk')
            if unit_pk is not None and ev_unit_pk != unit_pk:
                continue
            stats_by_bin[pk] = {
                'location_pk': pk,
                'bin_name': str(ev.get('bin_name', f'Bin #{pk}')),
                'rack_pk': ev.get('rack_pk'),
                'rack_code': str(ev.get('rack_code', '')),
                'shelf_index': int(ev.get('shelf_index', 1)),
                'unit_pk': ev_unit_pk,
                'unit_name': str(ev.get('unit_name', '')),
                'part_pk': ev.get('part_pk'),
                'part_name': str(ev.get('part_name', '')),
                'mmis_item_number': str(ev.get('mmis_item_number', '')),
                'current_bin_qty': max(0, int(ev.get('bin_qty', 0))),
                'current_state': str(ev.get('new_state', 'STOCKED')).upper(),
                'trigger_count': 0,
                'stockout_count': 0,
                'restock_count': 0,
                'cycle_seconds': [],
            }

        entry = stats_by_bin[pk]
        ev_type = str(ev.get('event_type', '')).upper()
        prev_state = str(ev.get('previous_state', '')).upper()
        if ev_type == 'TRIGGERED':
            entry['trigger_count'] += 1
        elif ev_type == 'STOCKOUT_ALERT':
            entry['stockout_count'] += 1
            if prev_state == 'STOCKED':
                entry['trigger_count'] += 1
        elif ev_type == 'RESTOCKED':
            entry['restock_count'] += 1
            cyc = ev.get('cycle_time_seconds')
            if cyc is not None and int(cyc) >= 0:
                entry['cycle_seconds'].append(int(cyc))

    # Day-1 live fallback: surface active STAT stockouts / triggers if audit table has no events yet
    if not has_audit_events:
        for entry in stats_by_bin.values():
            if entry['current_state'] == 'STOCKOUT_ALERT':
                entry['stockout_count'] = max(entry['stockout_count'], 1)
                entry['trigger_count'] = max(entry['trigger_count'], 1)
            elif entry['current_state'] in {'TRIGGERED', 'PICKING'}:
                entry['trigger_count'] = max(entry['trigger_count'], 1)

    total_triggers = 0
    total_stockouts = 0
    total_restocks = 0
    all_cycles: list[int] = []
    upsize_candidate_count = 0
    rows: list[dict[str, Any]] = []

    for entry in stats_by_bin.values():
        t_count = entry['trigger_count']
        s_count = entry['stockout_count']
        r_count = entry['restock_count']
        cycles = entry['cycle_seconds']

        total_triggers += t_count
        total_stockouts += s_count
        total_restocks += r_count
        all_cycles.extend(cycles)

        triggers_per_week = round(t_count / weeks, 2)
        avg_cycle_minutes = (
            round((sum(cycles) / len(cycles)) / 60.0, 1) if cycles else None
        )

        rec_qty, priority, reason = compute_recommended_bin_qty(
            entry['current_bin_qty'],
            stockout_count=s_count,
            triggers_per_week=triggers_per_week,
            window_days=days,
        )
        if priority in {'high', 'medium'}:
            upsize_candidate_count += 1

        rows.append(
            {
                'location_pk': entry['location_pk'],
                'bin_name': entry['bin_name'],
                'rack_pk': entry['rack_pk'],
                'rack_code': entry['rack_code'],
                'shelf_index': entry['shelf_index'],
                'unit_pk': entry['unit_pk'],
                'unit_name': entry['unit_name'],
                'part_pk': entry['part_pk'],
                'part_name': entry['part_name'],
                'mmis_item_number': entry['mmis_item_number'],
                'current_bin_qty': entry['current_bin_qty'],
                'recommended_bin_qty': rec_qty,
                'trigger_count': t_count,
                'stockout_count': s_count,
                'restock_count': r_count,
                'triggers_per_week': triggers_per_week,
                'avg_cycle_minutes': avg_cycle_minutes,
                'upsize_priority': priority,
                'recommendation_reason': reason,
            }
        )

    rows.sort(
        key=lambda r: (
            -PRIORITY_RANK.get(r['upsize_priority'], 0),
            -r['stockout_count'],
            -r['trigger_count'],
            r['rack_code'],
            r['shelf_index'],
            r['bin_name'],
        )
    )

    overall_avg_cycle = (
        round((sum(all_cycles) / len(all_cycles)) / 60.0, 1) if all_cycles else None
    )

    return {
        'window_days': days,
        'unit_pk': unit_pk,
        'data_source': 'audit_log' if has_audit_events else 'live_snapshot',
        'available_units': available_units,
        'summary': {
            'total_triggers': total_triggers,
            'total_stockouts': total_stockouts,
            'total_restocks': total_restocks,
            'avg_cycle_minutes': overall_avg_cycle,
            'upsize_candidate_count': upsize_candidate_count,
        },
        'bins': rows,
    }
