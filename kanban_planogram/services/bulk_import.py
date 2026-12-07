"""Spreadsheet (CSV & Excel .xlsx) parser and shelf auto-packing engine for initial onboarding.

Supports paper-to-spreadsheet hospital supply room load-ups without requiring
manual millimeter calculations: staff enter Hospital, Unit, Room, Rack Code,
Shelf # (1-5), left-to-right Order, Part Name / IPN, Bin Qty, and optional Bin
Template, and this engine auto-packs bins cleanly onto Metro wire racks while
validating every placement against services.geometry.

Zero-PHI Guardrail:
    Strictly physical supply SKUs, rack geometry, and non-patient location data.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from typing import Any
from xml.etree import ElementTree as ET

from ..fixtures.ed_seed_catalog import (
    BIN_TEMPLATE_BY_ID,
    STANDARD_BIN_CATALOG,
    WIRE_RACK_BY_ID,
)
from .geometry import (
    VALID_LAYOUT_MODES,
    effective_footprint_mm,
    validate_rack_layout,
)

# Canonical column names & flexible aliases for Excel / Google Sheets imports
HEADER_ALIASES: dict[str, str] = {
    'hospital': 'hospital',
    'campus': 'hospital',
    'facility': 'hospital',
    'site': 'hospital',
    'unit': 'unit',
    'department': 'unit',
    'dept': 'unit',
    'nursing_unit': 'unit',
    'room': 'room',
    'supply_room': 'room',
    'room_name': 'room',
    'location_room': 'room',
    'rack_code': 'rack_code',
    'rack': 'rack_code',
    'rack_name': 'rack_code',
    'fixture': 'rack_code',
    'rack_template_id': 'rack_template_id',
    'rack_template': 'rack_template_id',
    'rack_size': 'rack_template_id',
    'metro_rack': 'rack_template_id',
    'shelf_index': 'shelf_index',
    'shelf': 'shelf_index',
    'shelf_number': 'shelf_index',
    'shelf_no': 'shelf_index',
    'level': 'shelf_index',
    'slot_order': 'slot_order',
    'order': 'slot_order',
    'position': 'slot_order',
    'pos': 'slot_order',
    'bin_order': 'slot_order',
    'slot_code': 'slot_code',
    'bin_code': 'slot_code',
    'slot': 'slot_code',
    'bin_template_id': 'bin_template_id',
    'bin_template': 'bin_template_id',
    'bin_size': 'bin_template_id',
    'bin_model': 'bin_template_id',
    'layout_mode': 'layout_mode',
    'kanban_mode': 'layout_mode',
    'two_bin_mode': 'layout_mode',
    'part_name': 'part_name',
    'item_name': 'part_name',
    'item': 'part_name',
    'supply_item': 'part_name',
    'description': 'part_name',
    'part_ipn': 'part_ipn',
    'ipn': 'part_ipn',
    'sku': 'part_ipn',
    'mmis': 'part_ipn',
    'mmis_item_number': 'part_ipn',
    'item_number': 'part_ipn',
    'part_category': 'part_category',
    'category': 'part_category',
    'bin_qty': 'bin_qty',
    'qty': 'bin_qty',
    'qty_per_bin': 'bin_qty',
    'par_qty': 'bin_qty',
    'quantity': 'bin_qty',
    'warehouse_aisle': 'warehouse_aisle',
    'aisle': 'warehouse_aisle',
    'cs_aisle': 'warehouse_aisle',
    'clinical_synonyms': 'clinical_synonyms',
    'synonyms': 'clinical_synonyms',
    'nicknames': 'clinical_synonyms',
    'aliases': 'clinical_synonyms',
    'notes': 'clinical_synonyms',
}

RACK_SIZE_ALIASES: dict[str, str] = {
    '48x18': 'METRO-48x18x72',
    '48x18x72': 'METRO-48x18x72',
    'metro-48x18x72': 'METRO-48x18x72',
    '48x24': 'METRO-48x24x72',
    '48x24x72': 'METRO-48x24x72',
    'metro-48x24x72': 'METRO-48x24x72',
    '60x24': 'METRO-60x24x72',
    '60x24x72': 'METRO-60x24x72',
    'metro-60x24x72': 'METRO-60x24x72',
    '36x18': 'METRO-36x18x72',
    '36x18x72': 'METRO-36x18x72',
    'metro-36x18x72': 'METRO-36x18x72',
}

TEMPLATE_COLUMNS = [
    'hospital',
    'unit',
    'room',
    'rack_code',
    'rack_template_id',
    'shelf_index',
    'slot_order',
    'bin_template_id',
    'layout_mode',
    'part_name',
    'part_ipn',
    'part_category',
    'bin_qty',
    'warehouse_aisle',
    'clinical_synonyms',
]

SHELF_MARGIN_MM = 15
BIN_GAP_MM = 10


def _normalize_header(raw: str) -> str:
    cleaned = re.sub(r'[^a-z0-9]+', '_', str(raw or '').strip().lower()).strip('_')
    return HEADER_ALIASES.get(cleaned, cleaned)


def render_import_template_csv() -> str:
    """Return a ready-to-fill CSV template (opens in Excel / LibreOffice / Google Sheets)."""
    buf = io.StringIO()
    writer = csv.writer(buf, lineterminator='\n')
    writer.writerow(TEMPLATE_COLUMNS)
    writer.writerow(
        [
            'MAIN',
            'ED',
            'TRAUMA-2',
            'MAIN-ED-TRAUMA2-R01',
            'METRO-48x18x72',
            '2',
            '1',
            'ULINE-S-16292',
            'side_by_side_2bin',
            'Gauze Sponge 4x4 Sterile',
            'MED-0048192',
            'ED Clinical Supplies',
            '25',
            'CS-A04-S2',
            '4x4 gauze; sterile sponge',
        ]
    )
    writer.writerow(
        [
            'MAIN',
            'ED',
            'TRAUMA-2',
            'MAIN-ED-TRAUMA2-R01',
            'METRO-48x18x72',
            '2',
            '2',
            'QUANTUM-QSB100',
            'side_by_side_2bin',
            'IV Catheter Safety 18G x 1.25"',
            'MED-0062018',
            'ED Clinical Supplies',
            '50',
            'CS-B03-S1',
            '18 gauge iv; green angiocath',
        ]
    )
    return buf.getvalue()


def parse_csv_text(text: str) -> list[dict[str, str]]:
    """Parse CSV or tab-separated clipboard text into normalized row dicts."""
    stripped = text.lstrip('\ufeff').strip()
    if not stripped:
        return []

    sample_line = stripped.splitlines()[0]
    delimiter = '\t' if '\t' in sample_line and ',' not in sample_line else ','

    reader = csv.reader(io.StringIO(stripped), delimiter=delimiter)
    raw_rows = list(reader)
    if len(raw_rows) < 2:
        return []

    headers = [_normalize_header(h) for h in raw_rows[0]]
    parsed: list[dict[str, str]] = []
    for row_idx, values in enumerate(raw_rows[1:], start=2):
        if not any(str(v).strip() for v in values):
            continue
        row_dict: dict[str, str] = {'_row_number': str(row_idx)}
        for col_idx, key in enumerate(headers):
            if not key:
                continue
            val = values[col_idx].strip() if col_idx < len(values) else ''
            if key not in row_dict or not row_dict[key]:
                row_dict[key] = val
        parsed.append(row_dict)
    return parsed


def _col_letters_to_index(ref: str) -> int:
    letters = ''.join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord('A') + 1)
    return max(0, idx - 1)


def parse_xlsx_bytes(data: bytes) -> list[dict[str, str]]:
    """Parse first worksheet of an Excel .xlsx file using Python stdlib XML/zipfile."""
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        names = set(zf.namelist())
        shared_strings: list[str] = []
        if 'xl/sharedStrings.xml' in names:
            ss_root = ET.fromstring(zf.read('xl/sharedStrings.xml'))
            for si in ss_root.iter():
                if si.tag.endswith('}si') or si.tag == 'si':
                    parts = [
                        t.text or ''
                        for t in si.iter()
                        if t.tag.endswith('}t') or t.tag == 't'
                    ]
                    shared_strings.append(''.join(parts))

        sheet_path = next(
            (
                p
                for p in sorted(names)
                if p.startswith('xl/worksheets/sheet') and p.endswith('.xml')
            ),
            None,
        )
        if sheet_path is None:
            raise ValueError('Excel workbook contains no readable worksheets.')

        sheet_root = ET.fromstring(zf.read(sheet_path))
        matrix: list[list[str]] = []
        for row_el in sheet_root.iter():
            if not (row_el.tag.endswith('}row') or row_el.tag == 'row'):
                continue
            row_cells: dict[int, str] = {}
            max_col = -1
            for cell in row_el:
                if not (cell.tag.endswith('}c') or cell.tag == 'c'):
                    continue
                ref = cell.attrib.get('r', '')
                col_idx = _col_letters_to_index(ref) if ref else (max_col + 1)
                max_col = max(max_col, col_idx)
                cell_type = cell.attrib.get('t', '')
                val = ''
                if cell_type == 'inlineStr':
                    val = ''.join(
                        t.text or ''
                        for t in cell.iter()
                        if t.tag.endswith('}t') or t.tag == 't'
                    )
                else:
                    v_el = next(
                        (
                            ch
                            for ch in cell
                            if ch.tag.endswith('}v') or ch.tag == 'v'
                        ),
                        None,
                    )
                    if v_el is not None and v_el.text is not None:
                        if cell_type == 's':
                            s_idx = int(v_el.text)
                            val = (
                                shared_strings[s_idx]
                                if 0 <= s_idx < len(shared_strings)
                                else ''
                            )
                        else:
                            raw_num = v_el.text.strip()
                            if raw_num.endswith('.0') and raw_num[:-2].lstrip('-').isdigit():
                                raw_num = raw_num[:-2]
                            val = raw_num
                row_cells[col_idx] = val.strip()

            if max_col >= 0:
                matrix.append([row_cells.get(i, '') for i in range(max_col + 1)])

    if len(matrix) < 2:
        return []

    headers = [_normalize_header(h) for h in matrix[0]]
    parsed: list[dict[str, str]] = []
    for row_idx, values in enumerate(matrix[1:], start=2):
        if not any(v.strip() for v in values):
            continue
        row_dict: dict[str, str] = {'_row_number': str(row_idx)}
        for col_idx, key in enumerate(headers):
            if not key:
                continue
            val = values[col_idx].strip() if col_idx < len(values) else ''
            if key not in row_dict or not row_dict[key]:
                row_dict[key] = val
        parsed.append(row_dict)
    return parsed


def parse_spreadsheet_upload(
    *,
    filename: str = '',
    raw_bytes: bytes | None = None,
    csv_text: str | None = None,
) -> list[dict[str, str]]:
    """Dispatch CSV text, CSV file bytes, or Excel .xlsx bytes into normalized rows."""
    if raw_bytes is not None:
        lower = filename.lower()
        is_zip_xlsx = lower.endswith('.xlsx') or raw_bytes[:4] == b'PK\x03\x04'
        if is_zip_xlsx:
            return parse_xlsx_bytes(raw_bytes)
        return parse_csv_text(raw_bytes.decode('utf-8-sig', errors='replace'))

    if csv_text is not None:
        return parse_csv_text(csv_text)

    return []


def _parse_shelf_index(raw: str) -> int | None:
    text = str(raw or '').strip().upper()
    if not text:
        return None
    if text.startswith('S') and text[1:].isdigit():
        return int(text[1:])
    match = re.match(r'^(\d+)', text)
    if match:
        return int(match.group(1))
    aliases = {'TOP': 1, 'EYE': 2, 'WAIST': 3, 'LOW': 4, 'BOTTOM': 5}
    return aliases.get(text)


def _resolve_rack_template(raw: str) -> dict[str, Any] | None:
    cleaned = str(raw or '').strip()
    if not cleaned:
        return WIRE_RACK_BY_ID['METRO-48x18x72']
    if cleaned in WIRE_RACK_BY_ID:
        return WIRE_RACK_BY_ID[cleaned]
    key = cleaned.lower().replace('"', '').replace(' ', '')
    mapped = RACK_SIZE_ALIASES.get(key)
    if mapped and mapped in WIRE_RACK_BY_ID:
        return WIRE_RACK_BY_ID[mapped]
    return None


def _resolve_bin_template(
    raw: str,
    bin_catalog_by_id: dict[str, dict[str, Any]],
) -> dict[str, Any] | None:
    cleaned = str(raw or '').strip()
    if not cleaned:
        return bin_catalog_by_id.get('QUANTUM-QSB100') or next(
            iter(bin_catalog_by_id.values())
        )
    if cleaned in bin_catalog_by_id:
        return bin_catalog_by_id[cleaned]
    upper = cleaned.upper()
    for tid, tpl in bin_catalog_by_id.items():
        if tid.upper() == upper or tid.upper().endswith(upper):
            return tpl
    return None


def _choose_layout_mode(
    raw_mode: str,
    rack_depth_mm: int,
    bin_depth_mm: int,
    default_mode: str,
) -> str | None:
    cleaned = str(raw_mode or '').strip().lower()
    if cleaned:
        aliases = {
            'front_back': 'front_back_2bin',
            'front_back_2bin': 'front_back_2bin',
            'front-to-back': 'front_back_2bin',
            'side_by_side': 'side_by_side_2bin',
            'side_by_side_2bin': 'side_by_side_2bin',
            'side-by-side': 'side_by_side_2bin',
            'divided': 'divided_single_bin',
            'divided_single_bin': 'divided_single_bin',
            'single': 'divided_single_bin',
        }
        resolved = aliases.get(cleaned, cleaned)
        return resolved if resolved in VALID_LAYOUT_MODES else None

    # Smart auto-selection based on rack depth (24" rack supports front-back; 18" uses side-by-side)
    if rack_depth_mm >= bin_depth_mm * 2:
        return 'front_back_2bin'
    if default_mode == 'divided_single_bin':
        return 'divided_single_bin'
    return 'side_by_side_2bin'


def plan_bulk_import(
    raw_rows: list[dict[str, str]],
    *,
    existing_rooms: dict[tuple[str, str, str], int] | None = None,
    existing_racks: dict[tuple[str, str, str, str], dict[str, Any]] | None = None,
    existing_parts_by_ipn: dict[str, dict[str, Any]] | None = None,
    existing_parts_by_name: dict[str, dict[str, Any]] | None = None,
    bin_catalog: list[dict[str, Any]] | None = None,
    create_missing_parts: bool = True,
) -> dict[str, Any]:
    """Validate rows, auto-pack bins left-to-right per shelf, and build a dry-run / commit plan."""
    rooms_lookup = existing_rooms or {}
    racks_lookup = existing_racks or {}
    parts_ipn = {k.strip().lower(): v for k, v in (existing_parts_by_ipn or {}).items() if k}
    parts_name = {k.strip().lower(): v for k, v in (existing_parts_by_name or {}).items() if k}
    catalog_list = bin_catalog if bin_catalog else STANDARD_BIN_CATALOG
    bin_by_id = {
        str(b['template_id']): b
        for b in catalog_list
        if isinstance(b, dict) and b.get('template_id')
    }
    if not bin_by_id:
        bin_by_id = dict(BIN_TEMPLATE_BY_ID)

    parsed_rows: list[dict[str, Any]] = []
    rack_groups: dict[tuple[str, str, str, str], dict[str, Any]] = {}
    rooms_seen_new: set[tuple[str, str, str]] = set()
    rooms_seen_existing: set[tuple[str, str, str]] = set()
    parts_matched_keys: set[str] = set()
    parts_to_create_keys: set[str] = set()

    for idx, raw in enumerate(raw_rows):
        row_num = int(raw.get('_row_number') or (idx + 2))
        errors: list[str] = []
        warnings: list[str] = []

        hospital = (raw.get('hospital') or 'MAIN').strip()
        unit = (raw.get('unit') or 'GENERAL').strip()
        room = (raw.get('room') or '').strip()
        rack_code = (raw.get('rack_code') or '').strip()
        part_name = (raw.get('part_name') or '').strip()
        part_ipn = (raw.get('part_ipn') or '').strip()
        part_category = (raw.get('part_category') or 'Clinical Supplies').strip()
        warehouse_aisle = (raw.get('warehouse_aisle') or '').strip()
        raw_syns = raw.get('clinical_synonyms') or ''
        synonyms = [
            s.strip()
            for s in re.split(r'[;|]', raw_syns)
            if s.strip()
        ]

        if not room:
            errors.append('Missing required "room" name.')
        if not rack_code:
            errors.append('Missing required "rack_code".')

        shelf_index = _parse_shelf_index(raw.get('shelf_index', ''))
        if shelf_index is None or shelf_index < 1:
            errors.append(
                f"Invalid shelf_index {raw.get('shelf_index', '')!r} (expected 1-5 or S1-S5)."
            )
            shelf_index = 1

        raw_order = (raw.get('slot_order') or '').strip()
        if raw_order:
            if raw_order.isdigit() and int(raw_order) >= 1:
                slot_order = int(raw_order)
            else:
                errors.append(f'Invalid slot_order {raw_order!r} (expected positive integer).')
                slot_order = idx + 1
        else:
            slot_order = idx + 1

        raw_qty = (raw.get('bin_qty') or '').strip()
        if not raw_qty:
            bin_qty = 25
            warnings.append('Blank bin_qty defaulted to 25.')
        elif raw_qty.isdigit():
            bin_qty = int(raw_qty)
        else:
            errors.append(f'Invalid bin_qty {raw_qty!r} (expected integer >= 0).')
            bin_qty = 0

        rack_key = (hospital.lower(), unit.lower(), room.lower(), rack_code.lower())
        existing_rack_info = racks_lookup.get(rack_key)

        rack_tpl = _resolve_rack_template(raw.get('rack_template_id', ''))
        if rack_tpl is None:
            errors.append(
                f"Unknown rack_template_id {raw.get('rack_template_id', '')!r}. "
                f"Valid presets: {', '.join(sorted(WIRE_RACK_BY_ID.keys()))}."
            )
            rack_tpl = WIRE_RACK_BY_ID['METRO-48x18x72']
        elif existing_rack_info and not (raw.get('rack_template_id') or '').strip():
            existing_tpl_id = existing_rack_info.get('rack_template_id')
            if existing_tpl_id in WIRE_RACK_BY_ID:
                rack_tpl = WIRE_RACK_BY_ID[existing_tpl_id]

        valid_shelf_indices = {int(s['index']) for s in rack_tpl['shelves']}
        if shelf_index not in valid_shelf_indices:
            errors.append(
                f"Shelf S{shelf_index} does not exist on {rack_tpl['id']} "
                f"(valid shelves: {sorted(valid_shelf_indices)})."
            )

        bin_tpl = _resolve_bin_template(raw.get('bin_template_id', ''), bin_by_id)
        if bin_tpl is None:
            errors.append(
                f"Unknown bin_template_id {raw.get('bin_template_id', '')!r}."
            )
            bin_tpl = next(iter(bin_by_id.values()))

        layout_mode = _choose_layout_mode(
            raw.get('layout_mode', ''),
            int(rack_tpl['dimensions_mm']['depth']),
            int(bin_tpl['depth_mm']),
            str(bin_tpl.get('layout_mode', 'side_by_side_2bin')),
        )
        if layout_mode is None:
            errors.append(
                f"Invalid layout_mode {raw.get('layout_mode', '')!r} "
                '(expected side_by_side_2bin, front_back_2bin, or divided_single_bin).'
            )
            layout_mode = 'side_by_side_2bin'

        # Resolve Part matching (IPN first, then case-insensitive name)
        matched_part = None
        if part_ipn and part_ipn.lower() in parts_ipn:
            matched_part = parts_ipn[part_ipn.lower()]
        elif part_name and part_name.lower() in parts_name:
            matched_part = parts_name[part_name.lower()]

        if matched_part is not None:
            part_action = 'match'
            resolved_part_pk = int(matched_part['pk'])
            resolved_part_name = str(matched_part['name'])
            resolved_part_ipn = part_ipn or str(matched_part.get('IPN') or '')
            parts_matched_keys.add(f'pk:{resolved_part_pk}')
        else:
            resolved_part_pk = None
            resolved_part_name = part_name
            resolved_part_ipn = part_ipn
            if not part_name and not part_ipn:
                part_action = 'missing'
                errors.append('Provide at least part_name or an existing part_ipn.')
            elif not create_missing_parts:
                part_action = 'missing'
                errors.append(
                    f'Part "{part_name or part_ipn}" not found in InvenTree '
                    '(enable auto-create missing parts or import Parts first).'
                )
            elif not part_name:
                part_action = 'missing'
                errors.append(
                    f'Cannot auto-create Part for IPN "{part_ipn}" without part_name.'
                )
            else:
                part_action = 'create'
                parts_to_create_keys.add((part_ipn or part_name).lower())

        room_key = (hospital.lower(), unit.lower(), room.lower())
        if room:
            if room_key in rooms_lookup:
                rooms_seen_existing.add(room_key)
            else:
                rooms_seen_new.add(room_key)

        row_plan: dict[str, Any] = {
            'row_number': row_num,
            'hospital': hospital,
            'unit': unit,
            'room': room,
            'room_key': room_key,
            'rack_code': rack_code,
            'rack_key': rack_key,
            'rack_template_id': rack_tpl['id'],
            'rack_template': rack_tpl,
            'shelf_index': shelf_index,
            'slot_order': slot_order,
            'slot_code': (raw.get('slot_code') or '').strip(),
            'x_offset_mm': 0,
            'bin_template_id': str(bin_tpl['template_id']),
            'width_mm': int(bin_tpl['width_mm']),
            'depth_mm': int(bin_tpl['depth_mm']),
            'height_mm': int(bin_tpl['height_mm']),
            'layout_mode': layout_mode,
            'part_pk': resolved_part_pk,
            'part_name': resolved_part_name,
            'part_ipn': resolved_part_ipn,
            'part_category': part_category,
            'part_action': part_action,
            'bin_qty': bin_qty,
            'warehouse_aisle': warehouse_aisle,
            'clinical_synonyms': synonyms,
            'errors': errors,
            'warnings': warnings,
            'status': 'error' if errors else ('update' if existing_rack_info else 'create'),
        }
        parsed_rows.append(row_plan)

        if room and rack_code:
            group = rack_groups.setdefault(
                rack_key,
                {
                    'hospital': hospital,
                    'unit': unit,
                    'room': room,
                    'room_key': room_key,
                    'rack_code': rack_code,
                    'rack_template': rack_tpl,
                    'existing': existing_rack_info is not None,
                    'existing_rack_pk': existing_rack_info['pk']
                    if existing_rack_info
                    else None,
                    'rows': [],
                },
            )
            group['rows'].append(row_plan)

    # Auto-pack bins left-to-right per shelf on each rack and validate via geometry.py
    racks_preview: list[dict[str, Any]] = []
    for group in rack_groups.values():
        rack_tpl = group['rack_template']
        rack_dims = rack_tpl['dimensions_mm']
        shelves = rack_tpl['shelves']

        rows_by_shelf: dict[int, list[dict[str, Any]]] = {}
        for row_plan in group['rows']:
            rows_by_shelf.setdefault(row_plan['shelf_index'], []).append(row_plan)

        geom_bins: list[dict[str, Any]] = []
        row_by_synth_pk: dict[int, dict[str, Any]] = {}
        max_shelf_pct = 0.0

        for shelf_idx, shelf_rows in sorted(rows_by_shelf.items()):
            shelf_rows.sort(key=lambda r: (r['slot_order'], r['row_number']))
            cursor_x = SHELF_MARGIN_MM
            for pos_idx, row_plan in enumerate(shelf_rows, start=1):
                if not row_plan['slot_code']:
                    row_plan['slot_code'] = f'S{shelf_idx}-B{pos_idx:02d}'

                eff_w, _req_d = effective_footprint_mm(
                    row_plan['width_mm'],
                    row_plan['depth_mm'],
                    row_plan['layout_mode'],
                )
                row_plan['x_offset_mm'] = cursor_x
                cursor_x += eff_w + BIN_GAP_MM

                synth_pk = row_plan['row_number']
                row_by_synth_pk[synth_pk] = row_plan
                geom_bins.append(
                    {
                        'location_pk': synth_pk,
                        'shelf_index': shelf_idx,
                        'x_offset_mm': row_plan['x_offset_mm'],
                        'width_mm': row_plan['width_mm'],
                        'height_mm': row_plan['height_mm'],
                        'depth_mm': row_plan['depth_mm'],
                        'layout_mode': row_plan['layout_mode'],
                    }
                )

            used_w = max(0, cursor_x - BIN_GAP_MM)
            pct = round((used_w / max(1, int(rack_dims['width']))) * 100.0, 1)
            max_shelf_pct = max(max_shelf_pct, pct)

        conflicts = validate_rack_layout(rack_dims, shelves, geom_bins)
        rack_errors: list[str] = []
        for conflict in conflicts:
            rack_errors.append(conflict.message)
            for pk in conflict.location_pks:
                if pk in row_by_synth_pk:
                    row_by_synth_pk[pk]['errors'].append(conflict.message)
                    row_by_synth_pk[pk]['status'] = 'error'

        racks_preview.append(
            {
                'hospital': group['hospital'],
                'unit': group['unit'],
                'room': group['room'],
                'rack_code': group['rack_code'],
                'rack_template_id': rack_tpl['id'],
                'existing': group['existing'],
                'bin_count': len(group['rows']),
                'max_shelf_usage_pct': max_shelf_pct,
                'errors': rack_errors,
            }
        )

    error_count = sum(1 for r in parsed_rows if r['errors'])
    warning_count = sum(len(r['warnings']) for r in parsed_rows)
    valid_rows = len(parsed_rows) - error_count
    racks_to_create = sum(1 for r in racks_preview if not r['existing'])
    racks_to_update = sum(1 for r in racks_preview if r['existing'])

    return {
        'can_commit': len(parsed_rows) > 0 and error_count == 0,
        'summary': {
            'total_rows': len(parsed_rows),
            'valid_rows': valid_rows,
            'error_count': error_count,
            'warning_count': warning_count,
            'rooms_to_create': len(rooms_seen_new),
            'rooms_existing': len(rooms_seen_existing),
            'racks_to_create': racks_to_create,
            'racks_to_update': racks_to_update,
            'parts_matched': len(parts_matched_keys),
            'parts_to_create': len(parts_to_create_keys),
            'bins_to_place': valid_rows,
        },
        'rows': parsed_rows,
        'racks_preview': racks_preview,
        'rack_groups': rack_groups,
    }
