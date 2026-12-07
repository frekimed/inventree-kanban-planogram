"""Phase 6 unit tests for CSV/Excel (.xlsx) bulk inventory import and shelf auto-packing."""

from __future__ import annotations

import io
import zipfile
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

from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APIRequestFactory, force_authenticate

from kanban_planogram.api import InventoryBulkImportView, InventoryImportTemplateView
from kanban_planogram.services.bulk_import import (
    parse_csv_text,
    parse_xlsx_bytes,
    plan_bulk_import,
    render_import_template_csv,
)


@dataclass
class FakeUser:
    username: str = 'supply_admin'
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
    description: str = ''
    parent: FakeLocation | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    save_count: int = 0

    def save(self) -> None:
        self.save_count += 1


@dataclass
class FakePart:
    pk: int
    name: str
    IPN: str = ''


def _build_minimal_xlsx(rows: list[list[str]]) -> bytes:
    """Create a valid minimal Excel .xlsx binary in memory using stdlib zipfile."""
    strings: list[str] = []
    str_idx: dict[str, int] = {}

    def _sid(val: str) -> int:
        if val not in str_idx:
            str_idx[val] = len(strings)
            strings.append(val)
        return str_idx[val]

    def _col_letter(n: int) -> str:
        res = ''
        n += 1
        while n > 0:
            n, rem = divmod(n - 1, 26)
            res = chr(65 + rem) + res
        return res

    sheet_rows_xml = []
    for r_i, row in enumerate(rows, start=1):
        cells = []
        for c_i, val in enumerate(row):
            ref = f'{_col_letter(c_i)}{r_i}'
            cells.append(f'<c r="{ref}" t="s"><v>{_sid(val)}</v></c>')
        sheet_rows_xml.append(f'<row r="{r_i}">{"".join(cells)}</row>')

    ss_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + ''.join(f'<si><t>{s}</t></si>' for s in strings)
        + '</sst>'
    )
    sheet_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(sheet_rows_xml)}</sheetData>'
        '</worksheet>'
    )

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w') as zf:
        zf.writestr('xl/sharedStrings.xml', ss_xml)
        zf.writestr('xl/worksheets/sheet1.xml', sheet_xml)
    return buf.getvalue()


def test_parse_csv_and_xlsx_and_auto_pack_shelf_geometry():
    # 1. Template CSV parses cleanly and auto-packs 2 bins side-by-side without collision
    template_csv = render_import_template_csv()
    rows = parse_csv_text(template_csv)
    assert len(rows) == 2

    plan = plan_bulk_import(
        rows,
        existing_parts_by_ipn={
            'med-0048192': {
                'pk': 401,
                'name': 'Gauze Sponge 4x4 Sterile',
                'IPN': 'MED-0048192',
            }
        },
        create_missing_parts=True,
    )
    assert plan['can_commit'] is True
    assert plan['summary']['parts_matched'] == 1
    assert plan['summary']['parts_to_create'] == 1
    assert plan['rows'][0]['x_offset_mm'] == 15
    assert plan['rows'][1]['x_offset_mm'] > plan['rows'][0]['x_offset_mm']
    assert plan['rows'][0]['slot_code'] == 'S2-B01'
    assert plan['rows'][1]['slot_code'] == 'S2-B02'

    # 2. Excel .xlsx upload parses identically via pure stdlib zipfile/XML
    xlsx_bytes = _build_minimal_xlsx(
        [
            ['Room', 'Rack', 'Rack Size', 'Shelf', 'Order', 'Item Name', 'SKU', 'Qty'],
            ['ICU-WEST', 'MAIN-ICU-R01', '48x24', 'S3', '1', 'Saline Flush 10mL', 'MED-99101', '40'],
            ['ICU-WEST', 'MAIN-ICU-R01', '48x24', 'S3', '2', 'Alcohol Prep Pad', 'MED-99102', '100'],
        ]
    )
    xlsx_rows = parse_xlsx_bytes(xlsx_bytes)
    assert len(xlsx_rows) == 2
    xlsx_plan = plan_bulk_import(xlsx_rows, create_missing_parts=True)
    assert xlsx_plan['can_commit'] is True
    # 24" deep rack auto-selects front_back_2bin mode!
    assert xlsx_plan['rows'][0]['rack_template_id'] == 'METRO-48x24x72'
    assert xlsx_plan['rows'][0]['layout_mode'] == 'front_back_2bin'

    # 3. Shelf overflow caught by geometry.py validation
    overflow_rows = [
        {
            '_row_number': str(i + 2),
            'room': 'TRAUMA-2',
            'rack_code': 'MAIN-ED-TRAUMA2-R01',
            'rack_template_id': 'METRO-36x18x72',  # 914mm wide
            'shelf_index': '2',
            'bin_template_id': 'ULINE-S-16294',  # 213mm x 2 = 426mm wide each
            'layout_mode': 'side_by_side_2bin',
            'part_name': f'Bulky Item {i}',
            'bin_qty': '10',
        }
        for i in range(4)  # 4 * 426mm > 914mm -> guaranteed overflow
    ]
    overflow_plan = plan_bulk_import(overflow_rows, create_missing_parts=True)
    assert overflow_plan['can_commit'] is False
    assert overflow_plan['summary']['error_count'] >= 1

    # 4. create_missing_parts=False flags unknown Parts as errors
    strict_plan = plan_bulk_import(xlsx_rows, create_missing_parts=False)
    assert strict_plan['can_commit'] is False
    assert all(r['part_action'] == 'missing' for r in strict_plan['rows'])


def test_bulk_import_endpoints_dry_run_and_atomic_commit():
    locations: list[FakeLocation] = []
    parts: list[FakePart] = [
        FakePart(pk=401, name='Gauze Sponge 4x4 Sterile', IPN='MED-0048192')
    ]
    next_pk = {'loc': 100, 'part': 500}

    class StubImportView(InventoryBulkImportView):
        def _atomic_context(self):
            return nullcontext()

        def _get_all_locations(self):
            return list(locations)

        def _get_all_parts(self):
            return list(parts)

        def _get_or_create_location(self, name: str, description: str, parent=None):
            for loc in locations:
                if loc.name == name and loc.parent == parent:
                    return loc
            next_pk['loc'] += 1
            created = FakeLocation(
                pk=next_pk['loc'],
                name=name,
                description=description,
                parent=parent,
            )
            locations.append(created)
            return created

        def _create_part(self, *, name: str, ipn: str, category_name: str):
            next_pk['part'] += 1
            p = FakePart(pk=next_pk['part'], name=name, IPN=ipn)
            parts.append(p)
            return p

    factory = APIRequestFactory()
    user = FakeUser()

    # 1. Template CSV download
    req_tpl = factory.get('/plugin/kanban-planogram/api/import/template/')
    force_authenticate(req_tpl, user=user)
    res_tpl = InventoryImportTemplateView.as_view()(req_tpl)
    assert res_tpl.status_code == 200
    assert 'rack_code' in res_tpl.content.decode('utf-8')

    # 2. Dry-run preview via .xlsx file upload (writes zero locations)
    xlsx_bytes = _build_minimal_xlsx(
        [
            ['hospital', 'unit', 'room', 'rack_code', 'shelf_index', 'slot_order', 'part_name', 'part_ipn', 'bin_qty'],
            ['MAIN', 'ED', 'TRAUMA-2', 'MAIN-ED-TRAUMA2-R01', '2', '1', 'Gauze Sponge 4x4 Sterile', 'MED-0048192', '25'],
            ['MAIN', 'ED', 'TRAUMA-2', 'MAIN-ED-TRAUMA2-R01', '2', '2', 'Trauma Shears Heavy Duty', 'MED-0099111', '10'],
        ]
    )
    upload = SimpleUploadedFile(
        'trauma2_loadup.xlsx',
        xlsx_bytes,
        content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    req_dry = factory.post(
        '/plugin/kanban-planogram/api/import/inventory/',
        data={'file': upload, 'dry_run': 'true', 'create_missing_parts': 'true'},
        format='multipart',
    )
    force_authenticate(req_dry, user=user)
    res_dry = StubImportView.as_view()(req_dry)
    assert res_dry.status_code == 200
    assert res_dry.data['dry_run'] is True
    assert res_dry.data['committed'] is False
    assert res_dry.data['can_commit'] is True
    assert res_dry.data['summary']['parts_matched'] == 1
    assert res_dry.data['summary']['parts_to_create'] == 1
    assert len(locations) == 0  # Dry-run never mutates DB!

    # 3. Commit import via pasted CSV text -> creates Hospital -> Unit -> Room -> Rack -> 2 Bins + 1 new Part
    upload_commit = SimpleUploadedFile(
        'trauma2_loadup.xlsx',
        xlsx_bytes,
        content_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    )
    req_commit = factory.post(
        '/plugin/kanban-planogram/api/import/inventory/',
        data={'file': upload_commit, 'dry_run': 'false', 'create_missing_parts': 'true'},
        format='multipart',
    )
    force_authenticate(req_commit, user=user)
    res_commit = StubImportView.as_view()(req_commit)
    assert res_commit.status_code == 200
    assert res_commit.data['committed'] is True
    assert len(res_commit.data['created_rack_pks']) == 1
    assert len(parts) == 2
    # Created: MAIN, ED, TRAUMA-2 (with 2D floorplan!), R01, B01, B02 = 6 locations
    assert len(locations) == 6
    room_loc = next(loc for loc in locations if loc.name == 'TRAUMA-2')
    assert room_loc.metadata['kanban_planogram']['node_type'] == 'supply_room'
    assert len(room_loc.metadata['kanban_planogram']['walls']) >= 4
    bin_locs = [
        loc
        for loc in locations
        if loc.metadata.get('kanban_planogram', {}).get('node_type') == 'kanban_bin'
    ]
    assert len(bin_locs) == 2
    assert bin_locs[0].metadata['kanban_planogram']['assigned_part_pk'] == 401
    assert bin_locs[1].metadata['kanban_planogram']['assigned_part_pk'] == 501
