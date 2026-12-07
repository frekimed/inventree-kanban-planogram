"""Deterministic 2-Bin Kanban state machine and transition guards.

Pure Python service with zero Django ORM dependencies so every state rule,
cooldown guard, and escalation path is fast and exhaustively testable.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

KANBAN_STATES = frozenset({'STOCKED', 'TRIGGERED', 'PICKING', 'STOCKOUT_ALERT'})
KANBAN_BARCODE_RE = re.compile(r'^KANBAN:(\d+)$', re.IGNORECASE)


class InvalidStateTransitionError(ValueError):
    """Raised when a requested Kanban action is invalid from the current state."""


@dataclass(frozen=True)
class TransitionResult:
    """Outcome of a single Kanban state machine transition."""

    previous_state: str
    kanban_state: str
    duplicate: bool
    state_updated_at: str
    state_updated_by: str
    cycle_time_seconds: int | None
    updated_meta: dict[str, Any]


def parse_kanban_barcode(barcode_data: str) -> int | None:
    """Parse a KANBAN:<location_pk> barcode payload and return integer pk or None."""
    if not isinstance(barcode_data, str):
        return None
    match = KANBAN_BARCODE_RE.match(barcode_data.strip())
    if not match:
        return None
    pk = int(match.group(1))
    return pk if pk > 0 else None


def parse_iso_timestamp(value: str | None) -> datetime | None:
    """Parse an ISO-8601 UTC timestamp string safely into an aware datetime."""
    if not value or not isinstance(value, str):
        return None
    normalized = value.strip()
    if normalized.endswith('Z'):
        normalized = normalized[:-1] + '+00:00'
    try:
        dt = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def format_iso_utc(dt: datetime) -> str:
    """Format a datetime as compact ISO-8601 UTC string ending in 'Z'."""
    utc_dt = dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return utc_dt.replace(microsecond=0).isoformat().replace('+00:00', 'Z')


def _normalize_state(meta: dict[str, Any]) -> str:
    state = str(meta.get('kanban_state', 'STOCKED')).upper()
    return state if state in KANBAN_STATES else 'STOCKED'


def apply_trigger(
    bin_meta: dict[str, Any],
    *,
    username: str,
    now: datetime | None = None,
    cooldown_sec: int = 300,
    force_stockout: bool = False,
    source: str = 'ui',
) -> TransitionResult:
    """Apply an empty-bin trigger event with duplicate-scan cooldown protection.

    Rules (Section 3.3):
    - STOCKED -> TRIGGERED (records triggered_at & state_updated_at)
    - TRIGGERED within cooldown and not force_stockout -> no-op (duplicate=True)
    - TRIGGERED after cooldown or force_stockout=True -> STOCKOUT_ALERT (STAT)
    - PICKING within cooldown and not force_stockout -> no-op (duplicate=True)
    - PICKING after cooldown or force_stockout=True -> STOCKOUT_ALERT (STAT)
    - STOCKOUT_ALERT -> idempotent no-op (duplicate=True)
    """
    current_time = now or datetime.now(tz=timezone.utc)
    now_iso = format_iso_utc(current_time)
    previous_state = _normalize_state(bin_meta)
    updated = dict(bin_meta)

    if previous_state == 'STOCKED':
        updated['kanban_state'] = 'TRIGGERED'
        updated['triggered_at'] = now_iso
        updated['state_updated_at'] = now_iso
        updated['state_updated_by'] = username
        updated['last_trigger_source'] = source
        updated.pop('picked_by', None)
        return TransitionResult(
            previous_state=previous_state,
            kanban_state='TRIGGERED',
            duplicate=False,
            state_updated_at=now_iso,
            state_updated_by=username,
            cycle_time_seconds=None,
            updated_meta=updated,
        )

    if previous_state == 'STOCKOUT_ALERT':
        existing_ts = str(updated.get('state_updated_at') or now_iso)
        existing_user = str(updated.get('state_updated_by') or username)
        return TransitionResult(
            previous_state=previous_state,
            kanban_state='STOCKOUT_ALERT',
            duplicate=True,
            state_updated_at=existing_ts,
            state_updated_by=existing_user,
            cycle_time_seconds=None,
            updated_meta=updated,
        )

    # previous_state is TRIGGERED or PICKING
    last_dt = parse_iso_timestamp(
        updated.get('state_updated_at') or updated.get('triggered_at')
    )
    elapsed_sec = (
        (current_time - last_dt).total_seconds() if last_dt is not None else float(cooldown_sec)
    )
    within_cooldown = elapsed_sec < max(0, int(cooldown_sec))

    if within_cooldown and not force_stockout:
        existing_ts = str(updated.get('state_updated_at') or now_iso)
        existing_user = str(updated.get('state_updated_by') or username)
        return TransitionResult(
            previous_state=previous_state,
            kanban_state=previous_state,
            duplicate=True,
            state_updated_at=existing_ts,
            state_updated_by=existing_user,
            cycle_time_seconds=None,
            updated_meta=updated,
        )

    updated['kanban_state'] = 'STOCKOUT_ALERT'
    if not updated.get('triggered_at'):
        updated['triggered_at'] = now_iso
    updated['state_updated_at'] = now_iso
    updated['state_updated_by'] = username
    updated['last_trigger_source'] = source
    return TransitionResult(
        previous_state=previous_state,
        kanban_state='STOCKOUT_ALERT',
        duplicate=False,
        state_updated_at=now_iso,
        state_updated_by=username,
        cycle_time_seconds=None,
        updated_meta=updated,
    )


def apply_start_pick(
    bin_meta: dict[str, Any],
    *,
    username: str,
    now: datetime | None = None,
) -> TransitionResult:
    """Lock an open TRIGGERED or STOCKOUT_ALERT bin onto a Central Supply pick cart."""
    current_time = now or datetime.now(tz=timezone.utc)
    now_iso = format_iso_utc(current_time)
    previous_state = _normalize_state(bin_meta)
    updated = dict(bin_meta)

    if previous_state == 'STOCKED':
        raise InvalidStateTransitionError(
            'Cannot start pick for a bin in STOCKED state. Trigger replenishment first.'
        )

    if previous_state == 'PICKING':
        return TransitionResult(
            previous_state=previous_state,
            kanban_state='PICKING',
            duplicate=True,
            state_updated_at=str(updated.get('state_updated_at') or now_iso),
            state_updated_by=str(updated.get('state_updated_by') or username),
            cycle_time_seconds=None,
            updated_meta=updated,
        )

    # TRIGGERED or STOCKOUT_ALERT -> PICKING
    updated['kanban_state'] = 'PICKING'
    updated['picked_by'] = username
    updated['picking_started_at'] = now_iso
    updated['state_updated_at'] = now_iso
    updated['state_updated_by'] = username
    return TransitionResult(
        previous_state=previous_state,
        kanban_state='PICKING',
        duplicate=False,
        state_updated_at=now_iso,
        state_updated_by=username,
        cycle_time_seconds=None,
        updated_meta=updated,
    )


def apply_restock(
    bin_meta: dict[str, Any],
    *,
    username: str,
    now: datetime | None = None,
    batch_code: str | None = None,
    expiry_date: str | None = None,
) -> TransitionResult:
    """Confirm put-away restock at the ED rack, resetting state to STOCKED."""
    current_time = now or datetime.now(tz=timezone.utc)
    now_iso = format_iso_utc(current_time)
    previous_state = _normalize_state(bin_meta)
    updated = dict(bin_meta)

    if previous_state == 'STOCKED':
        raise InvalidStateTransitionError(
            'Bin is already in STOCKED state; no open replenishment to confirm.'
        )

    triggered_dt = parse_iso_timestamp(
        updated.get('triggered_at') or updated.get('state_updated_at')
    )
    cycle_seconds = (
        max(0, int((current_time - triggered_dt).total_seconds()))
        if triggered_dt is not None
        else None
    )

    updated['kanban_state'] = 'STOCKED'
    updated['state_updated_at'] = now_iso
    updated['state_updated_by'] = username
    updated['last_restocked_at'] = now_iso
    updated['last_restocked_by'] = username
    if cycle_seconds is not None:
        updated['last_cycle_time_seconds'] = cycle_seconds
    if batch_code:
        updated['last_batch_code'] = batch_code.strip()
    if expiry_date:
        updated['last_expiry_date'] = expiry_date.strip()
    updated.pop('triggered_at', None)
    updated.pop('picked_by', None)
    updated.pop('picking_started_at', None)

    return TransitionResult(
        previous_state=previous_state,
        kanban_state='STOCKED',
        duplicate=False,
        state_updated_at=now_iso,
        state_updated_by=username,
        cycle_time_seconds=cycle_seconds,
        updated_meta=updated,
    )


def apply_reset(
    bin_meta: dict[str, Any],
    *,
    username: str,
    audit_note: str = '',
    now: datetime | None = None,
) -> TransitionResult:
    """Admin override resetting any bin state back to STOCKED with audit note."""
    current_time = now or datetime.now(tz=timezone.utc)
    now_iso = format_iso_utc(current_time)
    previous_state = _normalize_state(bin_meta)
    updated = dict(bin_meta)

    updated['kanban_state'] = 'STOCKED'
    updated['state_updated_at'] = now_iso
    updated['state_updated_by'] = username
    updated['last_reset_note'] = audit_note.strip()
    updated.pop('triggered_at', None)
    updated.pop('picked_by', None)
    updated.pop('picking_started_at', None)

    return TransitionResult(
        previous_state=previous_state,
        kanban_state='STOCKED',
        duplicate=False,
        state_updated_at=now_iso,
        state_updated_by=username,
        cycle_time_seconds=None,
        updated_meta=updated,
    )
