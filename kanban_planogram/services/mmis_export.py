"""Replenishment queue sorting, KPI aggregation, and MMIS/ERP CSV formatting.

Zero-PHI guardrail: strictly non-patient hospital supply pick/put-away data.
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, timezone
from typing import Any

from .kanban_state import parse_iso_timestamp

STATE_PICK_PRIORITY: dict[str, int] = {
    'STOCKOUT_ALERT': 0,
    'TRIGGERED': 1,
    'PICKING': 2,
    'STOCKED': 3,
}

CSV_EXPORT_COLUMNS: list[str] = [
    'unit',
    'rack_code',
    'shelf_index',
    'bin_name',
    'mmis_item_number',
    'part_name',
    'bin_qty',
    'warehouse_aisle',
    'kanban_state',
    'triggered_at',
]


def compute_age_minutes(
    triggered_at: str | None,
    now: datetime | None = None,
) -> int:
    """Compute elapsed whole minutes since a bin was triggered."""
    dt = parse_iso_timestamp(triggered_at)
    if dt is None:
        return 0
    ref = now or datetime.now(tz=timezone.utc)
    return max(0, int((ref - dt).total_seconds() // 60))


def sort_replenishment_queue(
    items: list[dict[str, Any]],
    sort_mode: str = 'pick_route',
) -> list[dict[str, Any]]:
    """Sort open Kanban replenishment rows for warehouse picking, ED put-away, or age.

    - pick_route: Priority (STOCKOUT_ALERT first) -> warehouse_aisle ASC -> mmis_item_number ASC
    - putaway_route: rack_code ASC -> shelf_index ASC -> x_offset_mm ASC
    - age: oldest triggered_at ASC -> priority ASC
    """
    if sort_mode == 'putaway_route':
        return sorted(
            items,
            key=lambda item: (
                str(item.get('rack_code') or ''),
                int(item.get('shelf_index', 0)),
                int(item.get('x_offset_mm', 0)),
                int(item.get('location_pk', 0)),
            ),
        )

    if sort_mode == 'age':
        return sorted(
            items,
            key=lambda item: (
                -int(item.get('age_minutes', 0)),
                STATE_PICK_PRIORITY.get(str(item.get('kanban_state')), 9),
                int(item.get('location_pk', 0)),
            ),
        )

    # Default: pick_route (Central Supply warehouse walking order)
    def _pick_key(item: dict[str, Any]):
        aisle = str(item.get('warehouse_aisle') or '')
        return (
            STATE_PICK_PRIORITY.get(str(item.get('kanban_state')), 9),
            (1 if not aisle else 0),  # Non-empty aisles sorted first
            aisle,
            str(item.get('mmis_item_number') or ''),
            str(item.get('triggered_at') or ''),
            int(item.get('location_pk', 0)),
        )

    return sorted(items, key=_pick_key)


def summarize_replenishment_queue(items: list[dict[str, Any]]) -> dict[str, int]:
    """Compute Central Supply dashboard KPI badge metrics."""
    stockout_count = sum(
        1 for item in items if item.get('kanban_state') == 'STOCKOUT_ALERT'
    )
    picking_count = sum(
        1 for item in items if item.get('kanban_state') == 'PICKING'
    )
    oldest_minutes = max(
        (int(item.get('age_minutes', 0)) for item in items),
        default=0,
    )
    return {
        'total_open': len(items),
        'stockout_count': stockout_count,
        'picking_count': picking_count,
        'oldest_trigger_minutes': oldest_minutes,
    }


def render_replenishment_csv(items: list[dict[str, Any]]) -> str:
    """Format replenishment queue rows as RFC-4180 CSV for MMIS / ERP import."""
    buffer = io.StringIO()
    writer = csv.DictWriter(
        buffer,
        fieldnames=CSV_EXPORT_COLUMNS,
        extrasaction='ignore',
        lineterminator='\n',
    )
    writer.writeheader()
    for item in items:
        writer.writerow(
            {
                'unit': item.get('unit', ''),
                'rack_code': item.get('rack_code', ''),
                'shelf_index': item.get('shelf_index', ''),
                'bin_name': item.get('bin_name', ''),
                'mmis_item_number': item.get('mmis_item_number', ''),
                'part_name': item.get('part_name', ''),
                'bin_qty': item.get('bin_qty', 0),
                'warehouse_aisle': item.get('warehouse_aisle', ''),
                'kanban_state': item.get('kanban_state', ''),
                'triggered_at': item.get('triggered_at', ''),
            }
        )
    return buffer.getvalue()
