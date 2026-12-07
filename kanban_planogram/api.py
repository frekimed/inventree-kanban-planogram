"""DRF API endpoints for the Kanban Planogram plugin."""

from __future__ import annotations

import json
import zipfile
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
from typing import Any
from xml.etree import ElementTree as ET

from django.core.exceptions import ImproperlyConfigured
from django.db import DatabaseError, transaction
from django.http import HttpResponse
from rest_framework import permissions, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.renderers import BaseRenderer, JSONRenderer
from rest_framework.response import Response
from rest_framework.views import APIView

from . import PLUGIN_VERSION
from .fixtures.ed_seed_catalog import (
    DEFAULT_GOLDEN_ZONE_MM,
    STANDARD_BIN_CATALOG,
    STANDARD_WIRE_RACKS,
)
from .serializers import (
    BarcodeScanRequestSerializer,
    BinResetRequestSerializer,
    BinRestockRequestSerializer,
    BinStateActionResponseSerializer,
    BinTriggerRequestSerializer,
    BulkImportResponseSerializer,
    PluginHealthSerializer,
    RackDirectoryResponseSerializer,
    RackLayoutResponseSerializer,
    RackLayoutUpdateSerializer,
    ReplenishmentQueueResponseSerializer,
    RoomFloorplanResponseSerializer,
    RoomFloorplanUpdateSerializer,
    VelocityAnalyticsResponseSerializer,
)
from .services.bulk_import import (
    parse_spreadsheet_upload,
    plan_bulk_import,
    render_import_template_csv,
)
from .services.geometry import (
    VALID_LAYOUT_MODES,
    effective_footprint_mm,
    validate_rack_layout,
)
from .services.room_geometry import default_perimeter_walls, validate_room_layout
from .services.velocity import aggregate_velocity_analytics
from .services.kanban_state import (
    KANBAN_STATES,
    InvalidStateTransitionError,
    apply_reset,
    apply_restock,
    apply_start_pick,
    apply_trigger,
    parse_iso_timestamp,
    parse_kanban_barcode,
)
from .services.mmis_export import (
    compute_age_minutes,
    render_replenishment_csv,
    sort_replenishment_queue,
    summarize_replenishment_queue,
)


def _extract_plugin_meta(location) -> dict[str, Any]:
    """Safely return the 'kanban_planogram' namespace dict from StockLocation.metadata."""
    raw = getattr(location, 'metadata', None)
    if not isinstance(raw, dict):
        return {}
    scoped = raw.get('kanban_planogram')
    return scoped if isinstance(scoped, dict) else {}


def _extract_part_thumbnail(part) -> str | None:
    """Safely retrieve a thumbnail URL from an InvenTree Part instance."""
    getter = getattr(part, 'get_thumbnail_url', None)
    if callable(getter):
        try:
            url = getter()
            return url or None
        except (AttributeError, ValueError, OSError):
            return None

    image = getattr(part, 'image', None)
    if image:
        thumb = getattr(image, 'thumbnail', None)
        if thumb is not None:
            try:
                return thumb.url or None
            except (AttributeError, ValueError, OSError):
                return None
    return None


def build_rack_layout_payload(
    rack_location,
    child_locations: list[Any],
    parts_by_pk: dict[int, Any],
) -> dict[str, Any]:
    """Assemble the GET / PUT /rack/<pk>/layout/ response dictionary from ORM objects."""
    rack_meta = _extract_plugin_meta(rack_location)
    node_type = rack_meta.get('node_type')
    is_configured_rack = node_type == 'wire_rack'

    pathstring = getattr(rack_location, 'pathstring', '') or getattr(
        rack_location, 'name', ''
    )

    if not is_configured_rack:
        child_racks = []
        for child in child_locations:
            c_meta = _extract_plugin_meta(child)
            if c_meta.get('node_type') == 'wire_rack':
                child_racks.append(
                    {
                        'pk': child.pk,
                        'name': child.name,
                        'rack_code': c_meta.get('rack_code') or child.name,
                        'description': getattr(child, 'description', '') or '',
                    }
                )

        return {
            'rack_pk': rack_location.pk,
            'rack_name': rack_location.name,
            'rack_code': '',
            'rack_template_id': None,
            'fixture_type': 'wire_rack',
            'view_mode': 'elevation',
            'pathstring': pathstring,
            'is_configured_rack': False,
            'node_type': node_type,
            'layout_version': 0,
            'dimensions_mm': None,
            'golden_zone_mm': None,
            'shelves': [],
            'bins': [],
            'child_racks': sorted(child_racks, key=lambda r: r['rack_code']),
        }

    shelves = sorted(
        [
            {
                'index': int(s['index']),
                'label': str(s.get('label') or f"S{s['index']}"),
                'elevation_mm': int(s['elevation_mm']),
                'clearance_mm': int(s['clearance_mm']),
                'level_type': str(s.get('level_type') or 'shelf'),
            }
            for s in rack_meta.get('shelves', [])
        ],
        key=lambda s: s['index'],
    )

    bins: list[dict[str, Any]] = []
    for child in child_locations:
        b_meta = _extract_plugin_meta(child)
        if b_meta.get('node_type') != 'kanban_bin':
            continue

        width_mm = int(b_meta.get('width_mm', 140))
        height_mm = int(b_meta.get('height_mm', 127))
        depth_mm = int(b_meta.get('depth_mm', 276))
        layout_mode = str(b_meta.get('layout_mode', 'front_back_2bin'))
        if layout_mode not in VALID_LAYOUT_MODES:
            layout_mode = 'front_back_2bin'

        eff_w, req_d = effective_footprint_mm(width_mm, depth_mm, layout_mode)

        assigned_part = None
        part_pk = b_meta.get('assigned_part_pk')
        if part_pk is not None and int(part_pk) in parts_by_pk:
            part = parts_by_pk[int(part_pk)]
            assigned_part = {
                'pk': part.pk,
                'name': part.name,
                'IPN': getattr(part, 'IPN', '') or '',
                'thumbnail': _extract_part_thumbnail(part),
            }

        kanban_state = str(b_meta.get('kanban_state', 'STOCKED')).upper()
        if kanban_state not in {'STOCKED', 'TRIGGERED', 'PICKING', 'STOCKOUT_ALERT'}:
            kanban_state = 'STOCKED'

        synonyms = b_meta.get('clinical_synonyms')
        if not isinstance(synonyms, list):
            synonyms = []

        bins.append(
            {
                'location_pk': child.pk,
                'name': child.name,
                'barcode_payload': f'KANBAN:{child.pk}',
                'shelf_index': int(b_meta.get('shelf_index', 1)),
                'x_offset_mm': int(b_meta.get('x_offset_mm', 0)),
                'y_offset_mm': int(b_meta.get('y_offset_mm', 0)),
                'width_mm': width_mm,
                'height_mm': height_mm,
                'depth_mm': depth_mm,
                'effective_width_mm': eff_w,
                'required_depth_mm': req_d,
                'bin_template_id': str(b_meta.get('bin_template_id', '')),
                'layout_mode': layout_mode,
                'assigned_part': assigned_part,
                'bin_qty': max(0, int(b_meta.get('bin_qty', 0))),
                'kanban_state': kanban_state,
                'state_updated_at': b_meta.get('state_updated_at'),
                'state_updated_by': b_meta.get('state_updated_by'),
                'mmis_item_number': str(b_meta.get('mmis_item_number', '') or ''),
                'warehouse_aisle': str(b_meta.get('warehouse_aisle', '') or ''),
                'clinical_synonyms': [str(s) for s in synonyms],
            }
        )

    bins.sort(key=lambda b: (b['shelf_index'], b['x_offset_mm'], b['location_pk']))

    dimensions = rack_meta.get('dimensions_mm') or {
        'width': 1219,
        'depth': 457,
        'height': 1829,
    }
    golden_zone = rack_meta.get('golden_zone_mm') or dict(DEFAULT_GOLDEN_ZONE_MM)

    return {
        'rack_pk': rack_location.pk,
        'rack_name': rack_location.name,
        'rack_code': str(rack_meta.get('rack_code') or rack_location.name),
        'rack_template_id': rack_meta.get('rack_template_id'),
        'fixture_type': str(rack_meta.get('fixture_type') or 'wire_rack'),
        'view_mode': str(rack_meta.get('view_mode') or 'elevation'),
        'pathstring': pathstring,
        'is_configured_rack': True,
        'node_type': 'wire_rack',
        'layout_version': int(rack_meta.get('layout_version', 1)),
        'dimensions_mm': {
            'width': int(dimensions['width']),
            'depth': int(dimensions['depth']),
            'height': int(dimensions['height']),
        },
        'golden_zone_mm': {
            'min_elevation': int(golden_zone['min_elevation']),
            'max_elevation': int(golden_zone['max_elevation']),
        },
        'shelves': shelves,
        'bins': bins,
        'child_racks': [],
    }


class PluginHealthView(APIView):
    """Lightweight health and version endpoint mounted at /plugin/kanban-planogram/api/health/."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = PluginHealthSerializer

    def get(self, request, *args, **kwargs):
        """Return plugin status and version."""
        serializer = self.serializer_class(
            data={
                'status': 'ok',
                'plugin': 'kanban-planogram',
                'version': PLUGIN_VERSION,
            }
        )
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class CatalogView(APIView):
    """GET /plugin/kanban-planogram/api/catalog/ returning rack & bin templates."""

    permission_classes = [permissions.IsAuthenticated]

    def _get_configured_bin_catalog_json(self) -> str | None:
        """Read BIN_CATALOG_JSON from plugin settings when running inside InvenTree."""
        try:
            from plugin.registry import registry

            plugin = registry.get_plugin('kanban-planogram')
            if plugin is not None:
                return plugin.get_setting('BIN_CATALOG_JSON')
        except (ImportError, AttributeError, RuntimeError):
            return None
        return None

    def get(self, request, *args, **kwargs):
        """Return standard Metro rack templates and hospital bin catalog."""
        bins_catalog = STANDARD_BIN_CATALOG
        raw_json = self._get_configured_bin_catalog_json()
        if raw_json:
            try:
                parsed = json.loads(raw_json)
                if isinstance(parsed, list) and parsed:
                    bins_catalog = parsed
            except (TypeError, ValueError):
                bins_catalog = STANDARD_BIN_CATALOG

        # Merge active BinTemplate rows if AppMixin models are migrated
        try:
            from .models import BinTemplate

            db_templates = [
                tpl.to_catalog_dict()
                for tpl in BinTemplate.objects.filter(is_active=True)
            ]
            if db_templates:
                merged_by_id = {
                    str(item['template_id']): item
                    for item in bins_catalog
                    if isinstance(item, dict) and item.get('template_id')
                }
                for item in db_templates:
                    merged_by_id[str(item['template_id'])] = item
                bins_catalog = list(merged_by_id.values())
        except (ImportError, DatabaseError, ImproperlyConfigured, RuntimeError):
            pass

        return Response(
            {
                'racks': STANDARD_WIRE_RACKS,
                'bins': bins_catalog,
            },
            status=status.HTTP_200_OK,
        )


class RackLayoutView(APIView):
    """GET and PUT /plugin/kanban-planogram/api/rack/<int:pk>/layout/ endpoint."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = RackLayoutResponseSerializer

    def _get_location_and_children(self, pk: int):
        """Fetch StockLocation and direct children (overridable in unit tests)."""
        from stock.models import StockLocation

        try:
            rack = StockLocation.objects.get(pk=pk)
        except StockLocation.DoesNotExist:
            return None, []

        children = list(StockLocation.objects.filter(parent=rack))
        return rack, children

    def _get_parts_by_pk(self, part_pks: set[int]) -> dict[int, Any]:
        """Batch-fetch Parts referenced by Kanban bins (overridable in unit tests)."""
        if not part_pks:
            return {}
        from part.models import Part

        return {part.pk: part for part in Part.objects.filter(pk__in=part_pks)}

    def _atomic_context(self):
        """Return Django atomic transaction context (overridable in DB-less unit tests)."""
        return transaction.atomic()

    def _save_location(self, location) -> None:
        """Persist updated StockLocation metadata (overridable in unit tests)."""
        location.save()

    def _serialize_rack_response(self, rack, children) -> dict[str, Any]:
        part_pks: set[int] = set()
        for child in children:
            b_meta = _extract_plugin_meta(child)
            part_pk = b_meta.get('assigned_part_pk')
            if part_pk is not None:
                part_pks.add(int(part_pk))

        parts_by_pk = self._get_parts_by_pk(part_pks)
        payload = build_rack_layout_payload(rack, children, parts_by_pk)
        serializer = self.serializer_class(data=payload)
        serializer.is_valid(raise_exception=True)
        return serializer.data

    def get(self, request, pk: int, *args, **kwargs):
        """Return the complete wire-rack elevation and child Kanban bins."""
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'You do not have permission to view stock locations.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        rack, children = self._get_location_and_children(pk)
        if rack is None:
            return Response(
                {'detail': f'StockLocation {pk} not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        return Response(
            self._serialize_rack_response(rack, children),
            status=status.HTTP_200_OK,
        )


    def put(self, request, pk: int, *args, **kwargs):
        """Atomically validate and persist rack dimensions, shelves, and bin coordinates."""
        if not request.user.has_perm('stock.change_stocklocation'):
            return Response(
                {'detail': 'You do not have permission to edit stock locations.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        rack, children = self._get_location_and_children(pk)
        if rack is None:
            return Response(
                {'detail': f'StockLocation {pk} not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        input_serializer = RackLayoutUpdateSerializer(data=request.data)
        if not input_serializer.is_valid():
            return Response(
                {
                    'detail': 'Invalid rack layout payload.',
                    'errors': input_serializer.errors,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        validated = input_serializer.validated_data
        rack_meta = _extract_plugin_meta(rack)
        is_existing_rack = rack_meta.get('node_type') == 'wire_rack'
        current_version = int(rack_meta.get('layout_version', 1)) if is_existing_rack else 0
        requested_version = int(validated['layout_version'])

        # 1. Optimistic locking check
        if requested_version != current_version:
            return Response(
                {
                    'detail': (
                        f'Layout version conflict: expected {current_version}, '
                        f'got {requested_version}. Reload the latest layout before saving.'
                    ),
                    'current_layout_version': current_version,
                    'current_layout': self._serialize_rack_response(rack, children),
                },
                status=status.HTTP_409_CONFLICT,
            )

        # 2. Verify every referenced bin location_pk is a direct child of this rack
        children_by_pk = {child.pk: child for child in children}
        requested_bins = validated.get('bins', [])
        seen_bin_pks: set[int] = set()
        for bin_item in requested_bins:
            bin_pk = int(bin_item['location_pk'])
            if bin_pk in seen_bin_pks:
                return Response(
                    {
                        'detail': f'Duplicate bin location_pk {bin_pk} in layout payload.',
                        'conflicts': [
                            {
                                'code': 'duplicate_bin',
                                'message': f'Duplicate bin location_pk {bin_pk}.',
                                'location_pks': [bin_pk],
                                'shelf_index': bin_item['shelf_index'],
                            }
                        ],
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            seen_bin_pks.add(bin_pk)
            if bin_pk not in children_by_pk:
                return Response(
                    {
                        'detail': f'Bin StockLocation {bin_pk} is not a child of rack {pk}.',
                        'conflicts': [
                            {
                                'code': 'invalid_bin_location',
                                'message': f'Bin StockLocation {bin_pk} does not belong to rack {pk}.',
                                'location_pks': [bin_pk],
                                'shelf_index': bin_item['shelf_index'],
                            }
                        ],
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

        # 3. Server-side geometry, clearance, depth, and overlap validation
        conflicts = validate_rack_layout(
            validated['dimensions_mm'],
            validated['shelves'],
            requested_bins,
        )
        if conflicts:
            return Response(
                {
                    'detail': 'Rack layout failed geometry validation.',
                    'conflicts': [c.to_dict() for c in conflicts],
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # 4. Atomic save of rack metadata + child Kanban bin metadata
        next_version = current_version + 1
        golden_zone = (
            validated.get('golden_zone_mm')
            or rack_meta.get('golden_zone_mm')
            or dict(DEFAULT_GOLDEN_ZONE_MM)
        )

        updated_rack_meta = dict(rack.metadata or {})
        updated_rack_meta['kanban_planogram'] = {
            'schema_version': 1,
            'node_type': 'wire_rack',
            'fixture_type': validated.get(
                'fixture_type', rack_meta.get('fixture_type', 'wire_rack')
            ),
            'view_mode': validated.get(
                'view_mode', rack_meta.get('view_mode', 'elevation')
            ),
            'rack_code': validated.get('rack_code')
            or rack_meta.get('rack_code')
            or rack.name,
            'rack_template_id': validated.get(
                'rack_template_id', rack_meta.get('rack_template_id')
            ),
            'layout_version': next_version,
            'dimensions_mm': {
                'width': int(validated['dimensions_mm']['width']),
                'depth': int(validated['dimensions_mm']['depth']),
                'height': int(validated['dimensions_mm']['height']),
            },
            'golden_zone_mm': {
                'min_elevation': int(golden_zone['min_elevation']),
                'max_elevation': int(golden_zone['max_elevation']),
            },
            'shelves': [
                {
                    'index': int(s['index']),
                    'label': str(s['label']),
                    'elevation_mm': int(s['elevation_mm']),
                    'clearance_mm': int(s['clearance_mm']),
                    'level_type': str(s.get('level_type') or 'shelf'),
                }
                for s in validated['shelves']
            ],
        }

        ctx = self._atomic_context() or nullcontext()
        with ctx:
            rack.metadata = updated_rack_meta
            self._save_location(rack)

            for bin_item in requested_bins:
                child = children_by_pk[int(bin_item['location_pk'])]
                existing_bin_meta = _extract_plugin_meta(child)
                child_full_meta = dict(child.metadata or {})

                assigned_part_pk = (
                    bin_item['assigned_part_pk']
                    if 'assigned_part_pk' in bin_item
                    else existing_bin_meta.get('assigned_part_pk')
                )
                bin_qty = (
                    int(bin_item['bin_qty'])
                    if 'bin_qty' in bin_item
                    else int(existing_bin_meta.get('bin_qty', 0))
                )
                mmis_num = (
                    str(bin_item['mmis_item_number'])
                    if 'mmis_item_number' in bin_item
                    else str(existing_bin_meta.get('mmis_item_number', '') or '')
                )
                aisle = (
                    str(bin_item['warehouse_aisle'])
                    if 'warehouse_aisle' in bin_item
                    else str(existing_bin_meta.get('warehouse_aisle', '') or '')
                )
                synonyms = (
                    list(bin_item['clinical_synonyms'])
                    if 'clinical_synonyms' in bin_item
                    else list(existing_bin_meta.get('clinical_synonyms', []))
                )

                child_full_meta['kanban_planogram'] = {
                    'schema_version': 1,
                    'node_type': 'kanban_bin',
                    'bin_template_id': bin_item.get(
                        'bin_template_id',
                        existing_bin_meta.get('bin_template_id', ''),
                    ),
                    'shelf_index': int(bin_item['shelf_index']),
                    'x_offset_mm': int(bin_item['x_offset_mm']),
                    'y_offset_mm': int(bin_item.get('y_offset_mm', 0)),
                    'width_mm': int(bin_item['width_mm']),
                    'height_mm': int(bin_item['height_mm']),
                    'depth_mm': int(bin_item['depth_mm']),
                    'layout_mode': str(bin_item['layout_mode']),
                    'assigned_part_pk': assigned_part_pk,
                    'bin_qty': bin_qty,
                    'kanban_state': existing_bin_meta.get('kanban_state', 'STOCKED'),
                    'state_updated_at': existing_bin_meta.get('state_updated_at'),
                    'state_updated_by': existing_bin_meta.get('state_updated_by'),
                    'mmis_item_number': mmis_num,
                    'warehouse_aisle': aisle,
                    'clinical_synonyms': synonyms,
                }
                child.metadata = child_full_meta
                self._save_location(child)

        return Response(
            self._serialize_rack_response(rack, children),
            status=status.HTTP_200_OK,
        )


class _KanbanBinActionMixin:
    """Shared helpers for bin state transition endpoints (overridable in unit tests)."""

    def _get_plugin_setting(self, key: str, default: Any = None) -> Any:
        try:
            from plugin.registry import registry

            plugin = registry.get_plugin('kanban-planogram')
            if plugin is not None:
                val = plugin.get_setting(key)
                if val is not None and val != '':
                    return val
        except (ImportError, AttributeError, RuntimeError):
            return default
        return default

    def _get_bin_location(self, pk: int):
        from stock.models import StockLocation

        try:
            return StockLocation.objects.get(pk=pk)
        except StockLocation.DoesNotExist:
            return None

    def _get_part_name(self, part_pk: int | None) -> str:
        if not part_pk:
            return ''
        try:
            from part.models import Part

            part = Part.objects.filter(pk=int(part_pk)).first()
            return part.name if part else ''
        except (ImportError, AttributeError, RuntimeError):
            return ''

    def _save_location(self, location) -> None:
        location.save()

    def _maybe_transfer_stock(
        self,
        *,
        bin_location,
        part_pk: int | None,
        quantity: int,
        batch_code: str,
        expiry_date: str | None,
        user,
    ) -> dict[str, Any] | None:
        """Optionally transfer or create StockItem when ENABLE_AUTO_STOCK_TRANSFER is ON."""
        enabled = bool(self._get_plugin_setting('ENABLE_AUTO_STOCK_TRANSFER', False))
        if not enabled or not part_pk or quantity <= 0:
            return None

        central_pk = self._get_plugin_setting('CENTRAL_SUPPLY_LOCATION', None)
        try:
            from part.models import Part
            from stock.models import StockItem

            part = Part.objects.filter(pk=int(part_pk)).first()
            if part is None:
                return {'performed': False, 'reason': 'Assigned part not found'}

            if central_pk:
                source_item = (
                    StockItem.objects.filter(
                        part=part,
                        location_id=int(central_pk),
                        quantity__gte=quantity,
                    )
                    .order_by('expiry_date', 'pk')
                    .first()
                )
                if source_item is not None:
                    source_item.move(
                        bin_location,
                        '2-Bin Kanban restock transfer',
                        user,
                        quantity=quantity,
                    )
                    return {
                        'performed': True,
                        'mode': 'transfer',
                        'quantity': quantity,
                        'from_location_pk': int(central_pk),
                    }

            create_kwargs: dict[str, Any] = {
                'part': part,
                'location': bin_location,
                'quantity': quantity,
            }
            if batch_code:
                create_kwargs['batch'] = batch_code
            if expiry_date:
                create_kwargs['expiry_date'] = expiry_date
            item = StockItem.objects.create(**create_kwargs)
            return {
                'performed': True,
                'mode': 'created',
                'quantity': quantity,
                'stock_item_pk': item.pk,
            }
        except (ImportError, AttributeError, ValueError, RuntimeError) as exc:
            return {'performed': False, 'reason': str(exc)}

    def _validate_kanban_bin(self, pk: int):
        location = self._get_bin_location(pk)
        if location is None:
            return None, None, Response(
                {'detail': f'StockLocation {pk} not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        bin_meta = _extract_plugin_meta(location)
        if bin_meta.get('node_type') != 'kanban_bin':
            return None, None, Response(
                {'detail': f'StockLocation {pk} is not configured as a kanban_bin.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return location, bin_meta, None

    def _record_replenishment_event(
        self,
        *,
        location,
        result,
        part_name: str,
        source: str = 'ui',
        batch_code: str = '',
        expiry_date: str | None = None,
        audit_note: str = '',
    ) -> None:
        """Persist an immutable ReplenishmentEvent audit row when AppMixin tables exist."""
        try:
            from .models import ReplenishmentEvent

            updated_meta = result.updated_meta
            event_type = (
                'RESET'
                if source == 'admin_override'
                else 'RESTOCKED'
                if result.kanban_state == 'STOCKED'
                else result.kanban_state
            )
            rack = getattr(location, 'parent', None)
            room = getattr(rack, 'parent', None) if rack is not None else None
            unit = getattr(room, 'parent', None) if room is not None else None
            rack_meta = _extract_plugin_meta(rack) if rack is not None else {}
            occurred_dt = parse_iso_timestamp(result.state_updated_at) or datetime.now(
                tz=timezone.utc
            )

            ReplenishmentEvent.objects.create(
                location_pk=location.pk,
                bin_name=getattr(location, 'name', '') or '',
                rack_pk=rack.pk if rack is not None else None,
                rack_code=(
                    str(rack_meta.get('rack_code') or rack.name)
                    if rack is not None
                    else ''
                ),
                shelf_index=max(1, int(updated_meta.get('shelf_index', 1))),
                unit_pk=unit.pk if unit is not None else None,
                unit_name=unit.name if unit is not None else '',
                part_pk=updated_meta.get('assigned_part_pk'),
                part_name=part_name or '',
                mmis_item_number=str(updated_meta.get('mmis_item_number', '') or ''),
                event_type=event_type,
                previous_state=result.previous_state,
                new_state=result.kanban_state,
                source=source if source in {'barcode', 'ui', 'offline_queue', 'admin_override'} else 'ui',
                actor_username=result.state_updated_by or '',
                bin_qty=max(0, int(updated_meta.get('bin_qty', 0))),
                cycle_time_seconds=result.cycle_time_seconds,
                batch_code=batch_code or '',
                expiry_date=expiry_date or '',
                audit_note=audit_note or '',
                occurred_at=occurred_dt,
            )
        except (
            ImportError,
            DatabaseError,
            ImproperlyConfigured,
            RuntimeError,
            AttributeError,
        ):
            # Gracefully degrade if AppMixin / migrations are not yet enabled
            pass

    def _persist_and_respond(
        self,
        *,
        location,
        result,
        transfer_summary: dict[str, Any] | None = None,
        source: str = 'ui',
        batch_code: str = '',
        expiry_date: str | None = None,
        audit_note: str = '',
    ) -> Response:
        part_pk = result.updated_meta.get('assigned_part_pk')
        part_name = self._get_part_name(part_pk)

        if not result.duplicate:
            full_meta = dict(location.metadata or {})
            full_meta['kanban_planogram'] = result.updated_meta
            location.metadata = full_meta
            self._save_location(location)
            self._record_replenishment_event(
                location=location,
                result=result,
                part_name=part_name,
                source=source,
                batch_code=batch_code,
                expiry_date=expiry_date,
                audit_note=audit_note,
            )

        payload = {
            'location_pk': location.pk,
            'bin_name': location.name,
            'barcode_payload': f'KANBAN:{location.pk}',
            'previous_state': result.previous_state,
            'kanban_state': result.kanban_state,
            'duplicate': result.duplicate,
            'state_updated_at': result.state_updated_at,
            'state_updated_by': result.state_updated_by,
            'bin_qty': max(0, int(result.updated_meta.get('bin_qty', 0))),
            'part_name': part_name,
            'cycle_time_seconds': result.cycle_time_seconds,
            'transfer_summary': transfer_summary,
        }
        out = BinStateActionResponseSerializer(data=payload)
        out.is_valid(raise_exception=True)
        return Response(out.data, status=status.HTTP_200_OK)


class BinTriggerView(_KanbanBinActionMixin, APIView):
    """POST /plugin/kanban-planogram/api/bin/<int:pk>/trigger/."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'You do not have permission to trigger bin replenishment.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        serializer = BinTriggerRequestSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        location, bin_meta, err_response = self._validate_kanban_bin(pk)
        if err_response is not None:
            return err_response

        cooldown_sec = int(
            self._get_plugin_setting('DUPLICATE_SCAN_COOLDOWN_SEC', 300) or 300
        )
        occurred_at = parse_iso_timestamp(validated.get('occurred_at'))
        username = getattr(request.user, 'username', '') or 'unknown'

        result = apply_trigger(
            bin_meta,
            username=username,
            now=occurred_at,
            cooldown_sec=cooldown_sec,
            force_stockout=bool(validated['force_stockout']),
            source=str(validated['source']),
        )
        return self._persist_and_respond(
            location=location,
            result=result,
            source=str(validated['source']),
        )


class BinPickView(_KanbanBinActionMixin, APIView):
    """POST /plugin/kanban-planogram/api/bin/<int:pk>/pick/."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.change_stockitem'):
            return Response(
                {'detail': 'You do not have permission to start replenishment picks.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        location, bin_meta, err_response = self._validate_kanban_bin(pk)
        if err_response is not None:
            return err_response

        username = getattr(request.user, 'username', '') or 'unknown'
        try:
            result = apply_start_pick(bin_meta, username=username)
        except InvalidStateTransitionError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return self._persist_and_respond(location=location, result=result)


class BinRestockView(_KanbanBinActionMixin, APIView):
    """POST /plugin/kanban-planogram/api/bin/<int:pk>/restock/."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.change_stockitem'):
            return Response(
                {'detail': 'You do not have permission to confirm restocks.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        serializer = BinRestockRequestSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        location, bin_meta, err_response = self._validate_kanban_bin(pk)
        if err_response is not None:
            return err_response

        username = getattr(request.user, 'username', '') or 'unknown'
        try:
            result = apply_restock(
                bin_meta,
                username=username,
                batch_code=validated.get('batch_code') or None,
                expiry_date=validated.get('expiry_date') or None,
            )
        except InvalidStateTransitionError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        qty = validated.get('quantity_override') or int(bin_meta.get('bin_qty', 0))
        transfer_summary = self._maybe_transfer_stock(
            bin_location=location,
            part_pk=bin_meta.get('assigned_part_pk'),
            quantity=int(qty),
            batch_code=str(validated.get('batch_code') or ''),
            expiry_date=validated.get('expiry_date'),
            user=request.user,
        )
        return self._persist_and_respond(
            location=location,
            result=result,
            transfer_summary=transfer_summary,
            source='ui',
            batch_code=str(validated.get('batch_code') or ''),
            expiry_date=validated.get('expiry_date'),
        )


class BinResetView(_KanbanBinActionMixin, APIView):
    """POST /plugin/kanban-planogram/api/bin/<int:pk>/reset/ (Admin override)."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.change_stocklocation'):
            return Response(
                {'detail': 'Admin stock.change_stocklocation permission required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        serializer = BinResetRequestSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)

        location, bin_meta, err_response = self._validate_kanban_bin(pk)
        if err_response is not None:
            return err_response

        username = getattr(request.user, 'username', '') or 'unknown'
        audit_note = str(serializer.validated_data.get('audit_note') or '')
        result = apply_reset(
            bin_meta,
            username=username,
            audit_note=audit_note,
        )
        return self._persist_and_respond(
            location=location,
            result=result,
            source='admin_override',
            audit_note=audit_note,
        )


class BarcodeScanView(_KanbanBinActionMixin, APIView):
    """POST /plugin/kanban-planogram/api/barcode/scan/ single-scan kiosk endpoint."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, *args, **kwargs):
        serializer = BarcodeScanRequestSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        validated = serializer.validated_data

        location_pk = parse_kanban_barcode(validated['barcode'])
        if location_pk is None:
            return Response(
                {
                    'detail': (
                        f"Unrecognized Kanban barcode {validated['barcode']!r}. "
                        'Expected format: KANBAN:<location_pk>.'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        mode = validated['mode']
        if mode == 'trigger':
            if not request.user.has_perm('stock.view_stocklocation'):
                return Response(
                    {'detail': 'Permission stock.view_stocklocation required.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        elif not request.user.has_perm('stock.change_stockitem'):
            return Response(
                {'detail': 'Permission stock.change_stockitem required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        location, bin_meta, err_response = self._validate_kanban_bin(location_pk)
        if err_response is not None:
            return err_response

        username = getattr(request.user, 'username', '') or 'unknown'
        occurred_at = parse_iso_timestamp(validated.get('occurred_at'))

        if mode == 'trigger':
            cooldown_sec = int(
                self._get_plugin_setting('DUPLICATE_SCAN_COOLDOWN_SEC', 300) or 300
            )
            result = apply_trigger(
                bin_meta,
                username=username,
                now=occurred_at,
                cooldown_sec=cooldown_sec,
                force_stockout=bool(validated['force_stockout']),
                source='barcode',
            )
            return self._persist_and_respond(
                location=location,
                result=result,
                source='barcode',
            )

        if mode == 'pick':
            try:
                result = apply_start_pick(bin_meta, username=username, now=occurred_at)
            except InvalidStateTransitionError as exc:
                return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            return self._persist_and_respond(
                location=location,
                result=result,
                source='barcode',
            )

        # mode == 'restock'
        try:
            result = apply_restock(
                bin_meta,
                username=username,
                now=occurred_at,
                batch_code=validated.get('batch_code') or None,
                expiry_date=validated.get('expiry_date') or None,
            )
        except InvalidStateTransitionError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        qty = validated.get('quantity_override') or int(bin_meta.get('bin_qty', 0))
        transfer_summary = self._maybe_transfer_stock(
            bin_location=location,
            part_pk=bin_meta.get('assigned_part_pk'),
            quantity=int(qty),
            batch_code=str(validated.get('batch_code') or ''),
            expiry_date=validated.get('expiry_date'),
            user=request.user,
        )
        return self._persist_and_respond(
            location=location,
            result=result,
            transfer_summary=transfer_summary,
            source='ui',
            batch_code=str(validated.get('batch_code') or ''),
            expiry_date=validated.get('expiry_date'),
        )


def _resolve_hierarchy_context(
    bin_location,
    locations_by_pk: dict[int, Any],
) -> tuple[Any | None, Any | None, set[int]]:
    """Walk parent chain for a bin -> (rack_location, unit_location, ancestor_pks)."""
    chain: list[Any] = []
    ancestor_pks: set[int] = {bin_location.pk}
    curr = getattr(bin_location, 'parent', None)
    if curr is None:
        parent_id = getattr(bin_location, 'parent_id', None)
        if parent_id in locations_by_pk:
            curr = locations_by_pk[parent_id]

    visited: set[int] = {bin_location.pk}
    while curr is not None and curr.pk not in visited:
        visited.add(curr.pk)
        ancestor_pks.add(curr.pk)
        chain.append(curr)
        next_parent = getattr(curr, 'parent', None)
        if next_parent is None:
            parent_id = getattr(curr, 'parent_id', None)
            next_parent = locations_by_pk.get(parent_id)
        curr = next_parent

    # Expected taxonomy: bin -> rack (0) -> room (1) -> unit (2) -> hospital (3)
    rack = chain[0] if len(chain) >= 1 else None
    if len(chain) >= 3:
        unit = chain[2]
    elif len(chain) >= 2:
        unit = chain[1]
    else:
        unit = rack
    return rack, unit, ancestor_pks


class _ReplenishmentQueryMixin:
    """Shared queue aggregation logic for queue and export endpoints."""

    def _get_all_locations(self) -> list[Any]:
        from stock.models import StockLocation

        return list(StockLocation.objects.select_related('parent').all())

    def _get_parts_by_pk(self, part_pks: set[int]) -> dict[int, Any]:
        if not part_pks:
            return {}
        from part.models import Part

        return {part.pk: part for part in Part.objects.filter(pk__in=part_pks)}

    def _build_queue_response(
        self,
        *,
        unit_pk: int | None,
        sort_mode: str,
        states: set[str],
        now: datetime | None = None,
    ) -> dict[str, Any]:
        ref_now = now or datetime.now(tz=timezone.utc)
        all_locations = self._get_all_locations()
        locations_by_pk = {loc.pk: loc for loc in all_locations}

        candidate_bins: list[tuple[Any, dict[str, Any], Any | None, Any | None]] = []
        available_units_map: dict[int, str] = {}
        part_pks: set[int] = set()

        for loc in all_locations:
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') != 'kanban_bin':
                continue
            rack, unit, ancestor_pks = _resolve_hierarchy_context(loc, locations_by_pk)
            if unit is not None:
                available_units_map[unit.pk] = unit.name

            state = str(meta.get('kanban_state', 'STOCKED')).upper()
            if state not in states:
                continue
            if unit_pk is not None and unit_pk not in ancestor_pks:
                continue

            part_pk = meta.get('assigned_part_pk')
            if part_pk is not None:
                part_pks.add(int(part_pk))
            candidate_bins.append((loc, meta, rack, unit))

        parts_by_pk = self._get_parts_by_pk(part_pks)
        rows: list[dict[str, Any]] = []

        for loc, meta, rack, unit in candidate_bins:
            rack_meta = _extract_plugin_meta(rack) if rack is not None else {}
            rack_code = (
                str(rack_meta.get('rack_code') or rack.name) if rack is not None else ''
            )
            part_pk = meta.get('assigned_part_pk')
            part = parts_by_pk.get(int(part_pk)) if part_pk is not None else None
            triggered_at = meta.get('triggered_at') or meta.get('state_updated_at')

            rows.append(
                {
                    'location_pk': loc.pk,
                    'bin_name': loc.name,
                    'barcode_payload': f'KANBAN:{loc.pk}',
                    'unit': unit.name if unit is not None else '',
                    'unit_pk': unit.pk if unit is not None else None,
                    'rack_pk': rack.pk if rack is not None else None,
                    'rack_code': rack_code,
                    'shelf_index': int(meta.get('shelf_index', 1)),
                    'x_offset_mm': int(meta.get('x_offset_mm', 0)),
                    'mmis_item_number': str(meta.get('mmis_item_number', '') or ''),
                    'part_pk': part.pk if part is not None else None,
                    'part_name': part.name if part is not None else '',
                    'bin_qty': max(0, int(meta.get('bin_qty', 0))),
                    'warehouse_aisle': str(meta.get('warehouse_aisle', '') or ''),
                    'kanban_state': str(meta.get('kanban_state', 'STOCKED')).upper(),
                    'triggered_at': triggered_at,
                    'state_updated_at': meta.get('state_updated_at'),
                    'state_updated_by': meta.get('state_updated_by'),
                    'picked_by': meta.get('picked_by'),
                    'age_minutes': compute_age_minutes(triggered_at, now=ref_now),
                }
            )

        sorted_rows = sort_replenishment_queue(rows, sort_mode=sort_mode)
        summary = summarize_replenishment_queue(sorted_rows)
        available_units = [
            {'pk': pk, 'name': name}
            for pk, name in sorted(available_units_map.items(), key=lambda kv: kv[1])
        ]

        return {
            **summary,
            'sort': sort_mode,
            'available_units': available_units,
            'queue': sorted_rows,
        }

    def _parse_query_params(self, request) -> tuple[int | None, str, set[str]]:
        unit_param = request.query_params.get('unit_pk')
        unit_pk = int(unit_param) if unit_param and unit_param.isdigit() else None

        sort_mode = request.query_params.get('sort', 'pick_route')
        if sort_mode not in {'pick_route', 'putaway_route', 'age'}:
            sort_mode = 'pick_route'

        raw_states = request.query_params.get(
            'state', 'TRIGGERED,STOCKOUT_ALERT,PICKING'
        )
        parsed_states = {
            s.strip().upper()
            for s in raw_states.split(',')
            if s.strip().upper() in KANBAN_STATES
        }
        if not parsed_states:
            parsed_states = {'TRIGGERED', 'STOCKOUT_ALERT', 'PICKING'}
        return unit_pk, sort_mode, parsed_states


class ReplenishmentQueueView(_ReplenishmentQueryMixin, APIView):
    """GET /plugin/kanban-planogram/api/replenishment/queue/."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = ReplenishmentQueueResponseSerializer

    def get(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        unit_pk, sort_mode, states = self._parse_query_params(request)
        payload = self._build_queue_response(
            unit_pk=unit_pk,
            sort_mode=sort_mode,
            states=states,
        )
        serializer = self.serializer_class(data=payload)
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class _CSVRenderer(BaseRenderer):
    """Allow DRF ?format=csv content negotiation on ReplenishmentExportView."""

    media_type = 'text/csv'
    format = 'csv'
    charset = 'utf-8'

    def render(self, data, accepted_media_type=None, renderer_context=None):
        if isinstance(data, (bytes, bytearray)):
            return data
        return str(data).encode(self.charset)


class ReplenishmentExportView(_ReplenishmentQueryMixin, APIView):
    """GET /plugin/kanban-planogram/api/replenishment/export/?format=csv|json."""

    permission_classes = [permissions.IsAuthenticated]
    renderer_classes = [JSONRenderer, _CSVRenderer]

    def get(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        unit_pk, sort_mode, states = self._parse_query_params(request)
        export_format = str(request.query_params.get('format', 'csv')).lower()
        payload = self._build_queue_response(
            unit_pk=unit_pk,
            sort_mode=sort_mode,
            states=states,
        )

        if export_format == 'json':
            return Response(payload, status=status.HTTP_200_OK)

        csv_body = render_replenishment_csv(payload['queue'])
        response = HttpResponse(csv_body, content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = (
            'attachment; filename="kanban_replenishment_queue.csv"'
        )
        return response


class RackDirectoryView(_ReplenishmentQueryMixin, APIView):
    """GET /plugin/kanban-planogram/api/racks/directory/ for Room -> Rack -> Shelf switching."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = RackDirectoryResponseSerializer

    def _resolve_parent(self, loc, locations_by_pk: dict[int, Any]):
        parent = getattr(loc, 'parent', None)
        if parent is not None:
            return parent
        parent_id = getattr(loc, 'parent_id', None)
        return locations_by_pk.get(parent_id)

    def get(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        all_locations = self._get_all_locations()
        locations_by_pk = {loc.pk: loc for loc in all_locations}

        # Aggregate bin counts and open trigger stats per parent rack_pk
        bin_stats: dict[int, dict[str, int]] = {}
        for loc in all_locations:
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') != 'kanban_bin':
                continue
            parent = self._resolve_parent(loc, locations_by_pk)
            if parent is None:
                continue
            stats = bin_stats.setdefault(
                parent.pk,
                {'bin_count': 0, 'open_trigger_count': 0, 'stockout_count': 0},
            )
            stats['bin_count'] += 1
            state = str(meta.get('kanban_state', 'STOCKED')).upper()
            if state in {'TRIGGERED', 'STOCKOUT_ALERT', 'PICKING'}:
                stats['open_trigger_count'] += 1
            if state == 'STOCKOUT_ALERT':
                stats['stockout_count'] += 1

        # Group configured wire_rack (and future cabinet/cart) nodes by their parent Room
        rooms_map: dict[int | None, dict[str, Any]] = {}
        for loc in all_locations:
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') != 'wire_rack':
                continue

            room = self._resolve_parent(loc, locations_by_pk)
            unit = self._resolve_parent(room, locations_by_pk) if room is not None else None
            room_key = room.pk if room is not None else None

            if room_key not in rooms_map:
                rooms_map[room_key] = {
                    'room_pk': room.pk if room is not None else None,
                    'room_name': room.name if room is not None else 'Unassigned Room',
                    'unit_pk': unit.pk if unit is not None else None,
                    'unit_name': unit.name if unit is not None else '',
                    'pathstring': (
                        getattr(room, 'pathstring', '') or room.name
                        if room is not None
                        else ''
                    ),
                    'racks': [],
                }

            stats = bin_stats.get(
                loc.pk,
                {'bin_count': 0, 'open_trigger_count': 0, 'stockout_count': 0},
            )
            shelves = sorted(
                [
                    {
                        'index': int(s['index']),
                        'label': str(s.get('label') or f"S{s['index']}"),
                        'elevation_mm': int(s['elevation_mm']),
                        'level_type': str(s.get('level_type') or 'shelf'),
                    }
                    for s in meta.get('shelves', [])
                ],
                key=lambda s: s['index'],
            )

            rooms_map[room_key]['racks'].append(
                {
                    'rack_pk': loc.pk,
                    'rack_code': str(meta.get('rack_code') or loc.name),
                    'rack_name': loc.name,
                    'fixture_type': str(meta.get('fixture_type') or 'wire_rack'),
                    'description': getattr(loc, 'description', '') or '',
                    'bin_count': stats['bin_count'],
                    'open_trigger_count': stats['open_trigger_count'],
                    'stockout_count': stats['stockout_count'],
                    'shelves': shelves,
                }
            )

        # Also discover explicitly configured supply_room nodes and newly created
        # empty/leaf Supply Room StockLocations (e.g. MAIN-1 before racks are added).
        room_ancestor_pks: set[int] = set()
        for existing_room_pk in list(rooms_map.keys()):
            if existing_room_pk is None:
                continue
            curr = self._resolve_parent(
                locations_by_pk.get(existing_room_pk),
                locations_by_pk,
            )
            visited: set[int] = {existing_room_pk}
            while curr is not None and curr.pk not in visited:
                visited.add(curr.pk)
                room_ancestor_pks.add(curr.pk)
                curr = self._resolve_parent(curr, locations_by_pk)

        has_children_pks: set[int] = set()
        for loc in all_locations:
            parent = self._resolve_parent(loc, locations_by_pk)
            if parent is not None:
                has_children_pks.add(parent.pk)

        def _has_fixture_ancestor(loc) -> bool:
            curr = self._resolve_parent(loc, locations_by_pk)
            seen: set[int] = {loc.pk}
            while curr is not None and curr.pk not in seen:
                seen.add(curr.pk)
                c_type = _extract_plugin_meta(curr).get('node_type')
                if c_type in {'wire_rack', 'kanban_bin'}:
                    return True
                curr = self._resolve_parent(curr, locations_by_pk)
            return False

        for loc in all_locations:
            if loc.pk in rooms_map:
                continue
            meta = _extract_plugin_meta(loc)
            node_type = meta.get('node_type')
            if node_type in {'wire_rack', 'kanban_bin'}:
                continue
            if _has_fixture_ancestor(loc):
                continue

            is_explicit_room = node_type == 'supply_room'
            is_new_leaf_room = (
                loc.pk not in room_ancestor_pks and loc.pk not in has_children_pks
            )
            if not (is_explicit_room or is_new_leaf_room):
                continue

            unit = self._resolve_parent(loc, locations_by_pk)
            rooms_map[loc.pk] = {
                'room_pk': loc.pk,
                'room_name': loc.name,
                'unit_pk': unit.pk if unit is not None else None,
                'unit_name': unit.name if unit is not None else '',
                'pathstring': getattr(loc, 'pathstring', '') or loc.name,
                'racks': [],
            }

        rooms_list = []
        for room_entry in rooms_map.values():
            room_entry['racks'].sort(key=lambda r: r['rack_code'])
            rooms_list.append(room_entry)
        rooms_list.sort(key=lambda r: (r['unit_name'], r['room_name']))

        serializer = self.serializer_class(data={'rooms': rooms_list})
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class RoomFloorplanView(_ReplenishmentQueryMixin, APIView):
    """GET and PUT /plugin/kanban-planogram/api/room/<int:pk>/floorplan/."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = RoomFloorplanResponseSerializer

    def _atomic_context(self):
        return transaction.atomic()

    def _save_location(self, location) -> None:
        location.save()

    def _resolve_parent(self, loc, locations_by_pk: dict[int, Any]):
        parent = getattr(loc, 'parent', None)
        if parent is not None:
            return parent
        parent_id = getattr(loc, 'parent_id', None)
        return locations_by_pk.get(parent_id)

    def _build_floorplan_payload(
        self,
        room_location,
        all_locations: list[Any],
    ) -> dict[str, Any]:
        locations_by_pk = {loc.pk: loc for loc in all_locations}
        unit = self._resolve_parent(room_location, locations_by_pk)
        room_meta = _extract_plugin_meta(room_location)

        dimensions = room_meta.get('dimensions_mm') or {
            'width': 4572,  # 15 ft default hospital supply room
            'depth': 3658,  # 12 ft default
        }
        room_w = int(dimensions.get('width', 4572))
        room_d = int(dimensions.get('depth', 3658))
        grid_mm = int(room_meta.get('grid_mm', 100) or 100)
        door_wall = str(room_meta.get('door_wall', 'south') or 'south')
        if door_wall not in {'north', 'south', 'east', 'west'}:
            door_wall = 'south'
        door_offset_mm = int(room_meta.get('door_offset_mm', room_w // 2 - 457))
        door_width_mm = int(room_meta.get('door_width_mm', 914))

        # Direct child racks/fixtures under this room
        child_racks = []
        for loc in all_locations:
            parent = self._resolve_parent(loc, locations_by_pk)
            if parent is None or parent.pk != room_location.pk:
                continue
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') == 'wire_rack':
                child_racks.append((loc, meta))
        child_racks.sort(key=lambda pair: str(pair[1].get('rack_code') or pair[0].name))
        rack_pks = {loc.pk for loc, _ in child_racks}

        # Collect bins + part names for room-wide search & trigger counters
        bins_by_rack: dict[int, list[tuple[Any, dict[str, Any]]]] = {pk: [] for pk in rack_pks}
        part_pks: set[int] = set()
        for loc in all_locations:
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') != 'kanban_bin':
                continue
            parent = self._resolve_parent(loc, locations_by_pk)
            if parent is not None and parent.pk in bins_by_rack:
                bins_by_rack[parent.pk].append((loc, meta))
                p_pk = meta.get('assigned_part_pk')
                if p_pk is not None:
                    part_pks.add(int(p_pk))

        parts_by_pk = self._get_parts_by_pk(part_pks)

        saved_positions: dict[int, dict[str, Any]] = {}
        for saved in room_meta.get('fixtures', []):
            if isinstance(saved, dict) and saved.get('location_pk') is not None:
                saved_positions[int(saved['location_pk'])] = saved

        fixtures: list[dict[str, Any]] = []
        items: list[dict[str, Any]] = []
        auto_cursor_x = 150
        auto_cursor_y = 150

        for rack_loc, rack_meta in child_racks:
            r_dims = rack_meta.get('dimensions_mm') or {
                'width': 1219,
                'depth': 457,
                'height': 1829,
            }
            w_mm = int(r_dims.get('width', 1219))
            d_mm = int(r_dims.get('depth', 457))
            h_mm = int(r_dims.get('height', 1829))
            rack_code = str(rack_meta.get('rack_code') or rack_loc.name)
            shelf_labels = {
                int(s['index']): str(s.get('label') or f"S{s['index']}")
                for s in rack_meta.get('shelves', [])
                if isinstance(s, dict) and s.get('index') is not None
            }

            saved = saved_positions.get(rack_loc.pk)
            if saved is not None:
                x_mm = max(0, int(saved.get('x_mm', 0)))
                y_mm = max(0, int(saved.get('y_mm', 0)))
                rot = int(saved.get('rotation_deg', 0))
                if rot not in {0, 90, 180, 270}:
                    rot = 0
            else:
                if auto_cursor_x + w_mm > room_w - 100:
                    auto_cursor_x = 150
                    auto_cursor_y = min(room_d - d_mm - 100, auto_cursor_y + d_mm + 350)
                x_mm = max(0, min(auto_cursor_x, max(0, room_w - w_mm)))
                y_mm = max(0, min(auto_cursor_y, max(0, room_d - d_mm)))
                rot = 0
                auto_cursor_x += w_mm + 250

            rack_bins = bins_by_rack.get(rack_loc.pk, [])
            open_triggers = 0
            stockouts = 0
            terms: set[str] = {
                rack_code,
                rack_loc.name,
            }
            for bin_loc, bin_meta in rack_bins:
                state = str(bin_meta.get('kanban_state', 'STOCKED')).upper()
                if state not in KANBAN_STATES:
                    state = 'STOCKED'
                if state in {'TRIGGERED', 'STOCKOUT_ALERT', 'PICKING'}:
                    open_triggers += 1
                if state == 'STOCKOUT_ALERT':
                    stockouts += 1
                terms.add(bin_loc.name)
                mmis_num = str(bin_meta.get('mmis_item_number', '') or '')
                if mmis_num:
                    terms.add(mmis_num)
                synonyms = [str(syn) for syn in (bin_meta.get('clinical_synonyms') or []) if syn]
                for syn in synonyms:
                    terms.add(syn)
                p_pk = bin_meta.get('assigned_part_pk')
                part = parts_by_pk.get(int(p_pk)) if p_pk is not None else None
                part_name = ''
                part_ipn = ''
                if part is not None:
                    part_name = part.name
                    part_ipn = str(getattr(part, 'IPN', '') or '')
                    terms.add(part_name)
                    if part_ipn:
                        terms.add(part_ipn)

                shelf_idx = max(1, int(bin_meta.get('shelf_index', 1)))
                items.append(
                    {
                        'bin_location_pk': bin_loc.pk,
                        'bin_name': bin_loc.name,
                        'rack_pk': rack_loc.pk,
                        'rack_code': rack_code,
                        'shelf_index': shelf_idx,
                        'shelf_label': shelf_labels.get(shelf_idx, f'S{shelf_idx}'),
                        'part_pk': part.pk if part is not None else None,
                        'part_name': part_name,
                        'part_ipn': part_ipn,
                        'mmis_item_number': mmis_num,
                        'clinical_synonyms': synonyms,
                        'kanban_state': state,
                        'bin_qty': max(0, int(bin_meta.get('bin_qty', 0))),
                    }
                )

            fixtures.append(
                {
                    'location_pk': rack_loc.pk,
                    'rack_code': rack_code,
                    'rack_name': rack_loc.name,
                    'fixture_type': str(rack_meta.get('fixture_type') or 'wire_rack'),
                    'description': getattr(rack_loc, 'description', '') or '',
                    'x_mm': x_mm,
                    'y_mm': y_mm,
                    'width_mm': w_mm,
                    'depth_mm': d_mm,
                    'height_mm': h_mm,
                    'rotation_deg': rot,
                    'bin_count': len(rack_bins),
                    'open_trigger_count': open_triggers,
                    'stockout_count': stockouts,
                    'searchable_terms': sorted(terms),
                }
            )

        items.sort(key=lambda it: (it['part_name'].lower() or it['bin_name'].lower(), it['rack_code'], it['shelf_index']))

        raw_walls = room_meta.get('walls')
        if isinstance(raw_walls, list) and len(raw_walls) > 0:
            walls = [
                {
                    'id': str(w.get('id') or f'wall-{idx}'),
                    'x1_mm': max(0, int(w.get('x1_mm', 0))),
                    'y1_mm': max(0, int(w.get('y1_mm', 0))),
                    'x2_mm': max(0, int(w.get('x2_mm', 0))),
                    'y2_mm': max(0, int(w.get('y2_mm', 0))),
                    'thickness_mm': max(40, min(400, int(w.get('thickness_mm', 120) or 120))),
                    'kind': str(w.get('kind', 'wall'))
                    if str(w.get('kind', 'wall')) in {'wall', 'partition', 'doorway'}
                    else 'wall',
                    'label': str(w.get('label', '') or ''),
                }
                for idx, w in enumerate(raw_walls)
                if isinstance(w, dict)
            ]
        elif isinstance(raw_walls, list) and room_meta.get('node_type') == 'supply_room':
            # Explicitly saved empty wall list
            walls = []
        else:
            walls = default_perimeter_walls(
                room_w,
                room_d,
                door_wall,
                door_offset_mm,
                door_width_mm,
            )

        return {
            'room_pk': room_location.pk,
            'room_name': room_location.name,
            'unit_name': unit.name if unit is not None else '',
            'pathstring': getattr(room_location, 'pathstring', '') or room_location.name,
            'layout_version': int(room_meta.get('layout_version', 0))
            if room_meta.get('node_type') == 'supply_room'
            else 0,
            'dimensions_mm': {'width': room_w, 'depth': room_d},
            'grid_mm': grid_mm,
            'door_wall': door_wall,
            'door_offset_mm': max(0, door_offset_mm),
            'door_width_mm': door_width_mm,
            'walls': walls,
            'fixtures': fixtures,
            'items': items,
        }

    def get(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        all_locations = self._get_all_locations()
        room = next((loc for loc in all_locations if loc.pk == pk), None)
        if room is None:
            return Response(
                {'detail': f'Supply room StockLocation {pk} not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        payload = self._build_floorplan_payload(room, all_locations)
        serializer = self.serializer_class(data=payload)
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)

    def put(self, request, pk: int, *args, **kwargs):
        if not request.user.has_perm('stock.change_stocklocation'):
            return Response(
                {'detail': 'Permission stock.change_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        all_locations = self._get_all_locations()
        locations_by_pk = {loc.pk: loc for loc in all_locations}
        room = locations_by_pk.get(pk)
        if room is None:
            return Response(
                {'detail': f'Supply room StockLocation {pk} not found.'},
                status=status.HTTP_404_NOT_FOUND,
            )

        input_serializer = RoomFloorplanUpdateSerializer(data=request.data)
        if not input_serializer.is_valid():
            return Response(
                {
                    'detail': 'Invalid room floorplan payload.',
                    'errors': input_serializer.errors,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        validated = input_serializer.validated_data
        room_meta = _extract_plugin_meta(room)
        current_version = (
            int(room_meta.get('layout_version', 1))
            if room_meta.get('node_type') == 'supply_room'
            else 0
        )
        if int(validated['layout_version']) != current_version:
            return Response(
                {
                    'detail': (
                        f'Room floorplan version conflict: expected {current_version}, '
                        f'got {validated["layout_version"]}.'
                    ),
                    'current_floorplan': self._build_floorplan_payload(room, all_locations),
                },
                status=status.HTTP_409_CONFLICT,
            )

        # Build validation items using each child rack's authoritative dimensions
        validation_fixtures: list[dict[str, Any]] = []
        for item in validated['fixtures']:
            rack_pk = int(item['location_pk'])
            rack_loc = locations_by_pk.get(rack_pk)
            parent = self._resolve_parent(rack_loc, locations_by_pk) if rack_loc else None
            if rack_loc is None or parent is None or parent.pk != room.pk:
                return Response(
                    {
                        'detail': f'Fixture {rack_pk} is not a child of room {pk}.',
                        'conflicts': [
                            {
                                'code': 'invalid_fixture',
                                'message': f'Fixture {rack_pk} does not belong to room {pk}.',
                                'location_pks': [rack_pk],
                            }
                        ],
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            r_meta = _extract_plugin_meta(rack_loc)
            r_dims = r_meta.get('dimensions_mm') or {'width': 1219, 'depth': 457}
            validation_fixtures.append(
                {
                    'location_pk': rack_pk,
                    'x_mm': int(item['x_mm']),
                    'y_mm': int(item['y_mm']),
                    'width_mm': int(r_dims.get('width', 1219)),
                    'depth_mm': int(r_dims.get('depth', 457)),
                    'rotation_deg': int(item['rotation_deg']),
                }
            )

        submitted_walls = validated.get('walls')
        if submitted_walls is None:
            walls_to_save = room_meta.get('walls')
            if not isinstance(walls_to_save, list):
                walls_to_save = default_perimeter_walls(
                    int(validated['dimensions_mm']['width']),
                    int(validated['dimensions_mm']['depth']),
                    str(validated['door_wall']),
                    int(validated['door_offset_mm']),
                    int(validated['door_width_mm']),
                )
        else:
            walls_to_save = [
                {
                    'id': str(w['id']),
                    'x1_mm': int(w['x1_mm']),
                    'y1_mm': int(w['y1_mm']),
                    'x2_mm': int(w['x2_mm']),
                    'y2_mm': int(w['y2_mm']),
                    'thickness_mm': int(w.get('thickness_mm', 120)),
                    'kind': str(w.get('kind', 'wall')),
                    'label': str(w.get('label', '') or ''),
                }
                for w in submitted_walls
            ]

        conflicts = validate_room_layout(
            validated['dimensions_mm'],
            validation_fixtures,
            walls=walls_to_save,
        )
        if conflicts:
            return Response(
                {
                    'detail': 'Room floorplan failed 2D geometry validation.',
                    'conflicts': [c.to_dict() for c in conflicts],
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        updated_meta = dict(room.metadata or {})
        updated_meta['kanban_planogram'] = {
            'schema_version': 1,
            'node_type': 'supply_room',
            'layout_version': current_version + 1,
            'dimensions_mm': {
                'width': int(validated['dimensions_mm']['width']),
                'depth': int(validated['dimensions_mm']['depth']),
            },
            'grid_mm': int(validated['grid_mm']),
            'door_wall': str(validated['door_wall']),
            'door_offset_mm': int(validated['door_offset_mm']),
            'door_width_mm': int(validated['door_width_mm']),
            'walls': walls_to_save,
            'fixtures': [
                {
                    'location_pk': int(item['location_pk']),
                    'x_mm': int(item['x_mm']),
                    'y_mm': int(item['y_mm']),
                    'rotation_deg': int(item['rotation_deg']),
                }
                for item in validated['fixtures']
            ],
        }

        ctx = self._atomic_context() or nullcontext()
        with ctx:
            room.metadata = updated_meta
            self._save_location(room)

        payload = self._build_floorplan_payload(room, all_locations)
        serializer = self.serializer_class(data=payload)
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class VelocityAnalyticsView(_ReplenishmentQueryMixin, APIView):
    """GET /plugin/kanban-planogram/api/analytics/velocity/?unit_pk=<int>&days=30."""

    permission_classes = [permissions.IsAuthenticated]
    serializer_class = VelocityAnalyticsResponseSerializer

    def _get_replenishment_events(
        self,
        *,
        since: datetime,
        unit_pk: int | None,
    ) -> list[dict[str, Any]]:
        """Query persisted ReplenishmentEvent audit rows (overridable in unit tests)."""
        try:
            from .models import ReplenishmentEvent

            qs = ReplenishmentEvent.objects.filter(occurred_at__gte=since)
            if unit_pk is not None:
                qs = qs.filter(unit_pk=unit_pk)
            return list(
                qs.values(
                    'location_pk',
                    'bin_name',
                    'rack_pk',
                    'rack_code',
                    'shelf_index',
                    'unit_pk',
                    'unit_name',
                    'part_pk',
                    'part_name',
                    'mmis_item_number',
                    'event_type',
                    'previous_state',
                    'new_state',
                    'bin_qty',
                    'cycle_time_seconds',
                    'occurred_at',
                )
            )
        except (ImportError, DatabaseError, ImproperlyConfigured, RuntimeError):
            return []

    def get(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        unit_param = request.query_params.get('unit_pk')
        unit_pk = int(unit_param) if unit_param and unit_param.isdigit() else None

        days_param = request.query_params.get('days', '30')
        try:
            window_days = max(1, min(365, int(days_param)))
        except (TypeError, ValueError):
            window_days = 30

        all_locations = self._get_all_locations()
        locations_by_pk = {loc.pk: loc for loc in all_locations}
        available_units_map: dict[int, str] = {}
        candidate_bins: list[tuple[Any, dict[str, Any], Any | None, Any | None]] = []
        part_pks: set[int] = set()

        for loc in all_locations:
            meta = _extract_plugin_meta(loc)
            if meta.get('node_type') != 'kanban_bin':
                continue
            rack, unit, ancestor_pks = _resolve_hierarchy_context(loc, locations_by_pk)
            if unit is not None:
                available_units_map[unit.pk] = unit.name
            if unit_pk is not None and unit_pk not in ancestor_pks:
                continue
            p_pk = meta.get('assigned_part_pk')
            if p_pk is not None:
                part_pks.add(int(p_pk))
            candidate_bins.append((loc, meta, rack, unit))

        parts_by_pk = self._get_parts_by_pk(part_pks)
        bin_snapshots: list[dict[str, Any]] = []
        for loc, meta, rack, unit in candidate_bins:
            rack_meta = _extract_plugin_meta(rack) if rack is not None else {}
            rack_code = (
                str(rack_meta.get('rack_code') or rack.name) if rack is not None else ''
            )
            p_pk = meta.get('assigned_part_pk')
            part = parts_by_pk.get(int(p_pk)) if p_pk is not None else None
            bin_snapshots.append(
                {
                    'location_pk': loc.pk,
                    'bin_name': loc.name,
                    'rack_pk': rack.pk if rack is not None else None,
                    'rack_code': rack_code,
                    'shelf_index': max(1, int(meta.get('shelf_index', 1))),
                    'unit_pk': unit.pk if unit is not None else None,
                    'unit_name': unit.name if unit is not None else '',
                    'part_pk': part.pk if part is not None else None,
                    'part_name': part.name if part is not None else '',
                    'mmis_item_number': str(meta.get('mmis_item_number', '') or ''),
                    'bin_qty': max(0, int(meta.get('bin_qty', 0))),
                    'kanban_state': str(meta.get('kanban_state', 'STOCKED')).upper(),
                }
            )

        since = datetime.now(tz=timezone.utc) - timedelta(days=window_days)
        events = self._get_replenishment_events(since=since, unit_pk=unit_pk)
        available_units = [
            {'pk': pk, 'name': name}
            for pk, name in sorted(available_units_map.items(), key=lambda kv: kv[1])
        ]

        payload = aggregate_velocity_analytics(
            bins=bin_snapshots,
            events=events,
            window_days=window_days,
            unit_pk=unit_pk,
            available_units=available_units,
        )
        serializer = self.serializer_class(data=payload)
        serializer.is_valid(raise_exception=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class InventoryImportTemplateView(APIView):
    """GET /plugin/kanban-planogram/api/import/template/ downloads a ready-to-fill CSV."""

    permission_classes = [permissions.IsAuthenticated]
    renderer_classes = [_CSVRenderer, JSONRenderer]

    def get(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.view_stocklocation'):
            return Response(
                {'detail': 'Permission stock.view_stocklocation required.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        csv_body = render_import_template_csv()
        response = HttpResponse(csv_body, content_type='text/csv; charset=utf-8')
        response['Content-Disposition'] = (
            'attachment; filename="kanban_inventory_import_template.csv"'
        )
        return response


def _parse_bool_flag(raw: Any, default: bool) -> bool:
    if raw is None or raw == '':
        return default
    if isinstance(raw, bool):
        return raw
    return str(raw).strip().lower() in {'1', 'true', 'yes', 'on'}


class InventoryBulkImportView(_ReplenishmentQueryMixin, APIView):
    """POST /plugin/kanban-planogram/api/import/inventory/ for CSV & Excel .xlsx onboarding."""

    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    serializer_class = BulkImportResponseSerializer

    def _atomic_context(self):
        return transaction.atomic()

    def _get_all_parts(self) -> list[Any]:
        from part.models import Part

        return list(Part.objects.all())

    def _get_or_create_location(self, name: str, description: str, parent=None):
        from stock.models import StockLocation

        location, _created = StockLocation.objects.get_or_create(
            name=name,
            parent=parent,
            defaults={'description': description},
        )
        return location

    def _get_or_create_part_category(self, name: str):
        from part.models import PartCategory

        category, _ = PartCategory.objects.get_or_create(
            name=name or 'Clinical Supplies',
            defaults={'description': 'Hospital non-PHI clinical supply category'},
        )
        return category

    def _create_part(self, *, name: str, ipn: str, category_name: str):
        from part.models import Part

        category = self._get_or_create_part_category(category_name)
        return Part.objects.create(
            name=name,
            IPN=ipn or None,
            description=f'Hospital Kanban supply SKU ({ipn})' if ipn else name,
            category=category,
            active=True,
            purchaseable=True,
            trackable=False,
        )

    def _save_location(self, location) -> None:
        location.save()

    def _get_bin_catalog(self) -> list[dict[str, Any]]:
        bins_catalog = list(STANDARD_BIN_CATALOG)
        try:
            from plugin.registry import registry

            plugin = registry.get_plugin('kanban-planogram')
            if plugin is not None:
                raw_json = plugin.get_setting('BIN_CATALOG_JSON')
                if raw_json:
                    parsed = json.loads(raw_json)
                    if isinstance(parsed, list) and parsed:
                        bins_catalog = parsed
        except (ImportError, AttributeError, RuntimeError, TypeError, ValueError):
            pass
        return bins_catalog

    def _index_existing_hierarchy(
        self,
        all_locations: list[Any],
    ) -> tuple[dict[tuple[str, str, str], int], dict[tuple[str, str, str, str], dict[str, Any]]]:
        by_pk = {loc.pk: loc for loc in all_locations}
        existing_rooms: dict[tuple[str, str, str], int] = {}
        existing_racks: dict[tuple[str, str, str, str], dict[str, Any]] = {}

        def _parent(loc):
            p = getattr(loc, 'parent', None)
            if p is not None:
                return p
            return by_pk.get(getattr(loc, 'parent_id', None))

        for loc in all_locations:
            p1 = _parent(loc)
            p2 = _parent(p1) if p1 is not None else None
            p3 = _parent(p2) if p2 is not None else None
            meta = _extract_plugin_meta(loc)

            if meta.get('node_type') == 'wire_rack' and p1 is not None:
                room_name = p1.name.lower()
                unit_name = p2.name.lower() if p2 is not None else 'general'
                hosp_name = p3.name.lower() if p3 is not None else 'main'
                rack_code = str(meta.get('rack_code') or loc.name).lower()
                existing_rooms[(hosp_name, unit_name, room_name)] = p1.pk
                existing_racks[(hosp_name, unit_name, room_name, rack_code)] = {
                    'pk': loc.pk,
                    'rack_template_id': meta.get('rack_template_id'),
                }
            elif p1 is not None and p2 is not None and p3 is None:
                # 3-level location (Hospital -> Unit -> Room)
                existing_rooms[(p2.name.lower(), p1.name.lower(), loc.name.lower())] = (
                    loc.pk
                )

        return existing_rooms, existing_racks

    def post(self, request, *args, **kwargs):
        if not request.user.has_perm('stock.change_stocklocation'):
            return Response(
                {'detail': 'Permission stock.change_stocklocation required to import inventory.'},
                status=status.HTTP_403_FORBIDDEN,
            )

        dry_run = _parse_bool_flag(request.data.get('dry_run'), True)
        create_missing_parts = _parse_bool_flag(
            request.data.get('create_missing_parts'), True
        )

        uploaded_file = request.FILES.get('file')
        csv_text = request.data.get('csv_text')

        if uploaded_file is None and not csv_text:
            return Response(
                {
                    'detail': (
                        'Provide either an uploaded spreadsheet "file" (.csv or .xlsx) '
                        'or pasted "csv_text".'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            raw_rows = parse_spreadsheet_upload(
                filename=getattr(uploaded_file, 'name', '') if uploaded_file else '',
                raw_bytes=uploaded_file.read() if uploaded_file else None,
                csv_text=str(csv_text) if csv_text is not None else None,
            )
        except (ValueError, KeyError, OSError, zipfile.BadZipFile, ET.ParseError) as exc:
            return Response(
                {'detail': f'Could not parse spreadsheet: {exc}'},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if not raw_rows:
            return Response(
                {
                    'detail': (
                        'No data rows found in spreadsheet. Ensure the first row contains '
                        'column headers (room, rack_code, shelf_index, part_name, ...).'
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        all_locations = self._get_all_locations()
        existing_rooms, existing_racks = self._index_existing_hierarchy(all_locations)

        existing_parts_by_ipn: dict[str, dict[str, Any]] = {}
        existing_parts_by_name: dict[str, dict[str, Any]] = {}
        for part in self._get_all_parts():
            info = {'pk': part.pk, 'name': part.name, 'IPN': getattr(part, 'IPN', '') or ''}
            if info['IPN']:
                existing_parts_by_ipn[info['IPN'].lower()] = info
            if info['name']:
                existing_parts_by_name[info['name'].lower()] = info

        plan = plan_bulk_import(
            raw_rows,
            existing_rooms=existing_rooms,
            existing_racks=existing_racks,
            existing_parts_by_ipn=existing_parts_by_ipn,
            existing_parts_by_name=existing_parts_by_name,
            bin_catalog=self._get_bin_catalog(),
            create_missing_parts=create_missing_parts,
        )

        created_rack_pks: list[int] = []
        committed = False

        if not dry_run:
            if not plan['can_commit']:
                payload = {
                    'dry_run': False,
                    'committed': False,
                    'can_commit': False,
                    'summary': plan['summary'],
                    'racks_preview': plan['racks_preview'],
                    'rows': [
                        {k: v for k, v in r.items() if k not in {'room_key', 'rack_key', 'rack_template', 'slot_order', 'width_mm', 'depth_mm', 'height_mm'}}
                        for r in plan['rows']
                    ],
                    'created_rack_pks': [],
                }
                out = self.serializer_class(data=payload)
                out.is_valid(raise_exception=True)
                return Response(out.data, status=status.HTTP_400_BAD_REQUEST)

            now_iso = (
                datetime.now(tz=timezone.utc)
                .replace(microsecond=0)
                .isoformat()
                .replace('+00:00', 'Z')
            )
            username = getattr(request.user, 'username', '') or 'bulk_import'

            ctx = self._atomic_context() or nullcontext()
            with ctx:
                created_parts_cache: dict[str, int] = {}
                touched_rooms: dict[int, tuple[Any, list[tuple[Any, dict[str, Any]]]]] = {}

                for group in plan['rack_groups'].values():
                    hosp_loc = self._get_or_create_location(
                        group['hospital'], f"{group['hospital']} Hospital Campus", parent=None
                    )
                    unit_loc = self._get_or_create_location(
                        group['unit'], f"{group['unit']} Department", parent=hosp_loc
                    )
                    room_loc = self._get_or_create_location(
                        group['room'], f"{group['room']} Supply Room", parent=unit_loc
                    )

                    rack_tpl = group['rack_template']
                    rack_loc = self._get_or_create_location(
                        group['rack_code'],
                        rack_tpl.get('description', 'Metro Wire Rack'),
                        parent=room_loc,
                    )
                    rack_full_meta = dict(rack_loc.metadata or {})
                    prev_rack_meta = _extract_plugin_meta(rack_loc)
                    prev_version = int(prev_rack_meta.get('layout_version', 0))
                    rack_full_meta['kanban_planogram'] = {
                        'schema_version': 1,
                        'node_type': 'wire_rack',
                        'fixture_type': rack_tpl.get('fixture_type', 'wire_rack'),
                        'view_mode': rack_tpl.get('view_mode', 'elevation'),
                        'rack_code': group['rack_code'],
                        'rack_template_id': rack_tpl['id'],
                        'layout_version': prev_version + 1,
                        'dimensions_mm': dict(rack_tpl['dimensions_mm']),
                        'golden_zone_mm': dict(rack_tpl['golden_zone_mm']),
                        'shelves': [dict(s) for s in rack_tpl['shelves']],
                    }
                    rack_loc.metadata = rack_full_meta
                    self._save_location(rack_loc)
                    created_rack_pks.append(rack_loc.pk)

                    touched_rooms.setdefault(room_loc.pk, (room_loc, []))[1].append(
                        (rack_loc, rack_tpl)
                    )

                    for row_plan in group['rows']:
                        part_pk = row_plan['part_pk']
                        if part_pk is None and row_plan['part_action'] == 'create':
                            cache_key = (
                                row_plan['part_ipn'] or row_plan['part_name']
                            ).lower()
                            if cache_key in created_parts_cache:
                                part_pk = created_parts_cache[cache_key]
                            else:
                                new_part = self._create_part(
                                    name=row_plan['part_name'],
                                    ipn=row_plan['part_ipn'],
                                    category_name=row_plan['part_category'],
                                )
                                part_pk = new_part.pk
                                created_parts_cache[cache_key] = part_pk
                            row_plan['part_pk'] = part_pk

                        bin_name = f"{group['rack_code']}-{row_plan['slot_code']}"
                        bin_loc = self._get_or_create_location(
                            bin_name,
                            f"Kanban Bin Slot ({row_plan['bin_template_id']})",
                            parent=rack_loc,
                        )
                        bin_full_meta = dict(bin_loc.metadata or {})
                        prev_bin_meta = _extract_plugin_meta(bin_loc)
                        bin_full_meta['kanban_planogram'] = {
                            'schema_version': 1,
                            'node_type': 'kanban_bin',
                            'bin_template_id': row_plan['bin_template_id'],
                            'shelf_index': int(row_plan['shelf_index']),
                            'x_offset_mm': int(row_plan['x_offset_mm']),
                            'y_offset_mm': 0,
                            'width_mm': int(row_plan['width_mm']),
                            'height_mm': int(row_plan['height_mm']),
                            'depth_mm': int(row_plan['depth_mm']),
                            'layout_mode': row_plan['layout_mode'],
                            'assigned_part_pk': part_pk,
                            'bin_qty': int(row_plan['bin_qty']),
                            'kanban_state': prev_bin_meta.get('kanban_state', 'STOCKED'),
                            'state_updated_at': prev_bin_meta.get('state_updated_at') or now_iso,
                            'state_updated_by': prev_bin_meta.get('state_updated_by') or username,
                            'mmis_item_number': row_plan['part_ipn'],
                            'warehouse_aisle': row_plan['warehouse_aisle'],
                            'clinical_synonyms': list(row_plan['clinical_synonyms']),
                        }
                        bin_loc.metadata = bin_full_meta
                        self._save_location(bin_loc)

                # Initialize 2D room floorplan metadata on any newly created supply rooms
                for room_loc, rack_entries in touched_rooms.values():
                    rm_full = dict(room_loc.metadata or {})
                    rm_meta = _extract_plugin_meta(room_loc)
                    if rm_meta.get('node_type') != 'supply_room':
                        room_w, room_d = 4572, 3658
                        placed_fixtures = []
                        cursor_x, cursor_y = 200, 150
                        for rack_loc, rack_tpl in rack_entries:
                            rw = int(rack_tpl['dimensions_mm']['width'])
                            rd = int(rack_tpl['dimensions_mm']['depth'])
                            if cursor_x + rw > room_w - 100:
                                cursor_x = 200
                                cursor_y = min(room_d - rd - 150, cursor_y + rd + 400)
                            placed_fixtures.append(
                                {
                                    'location_pk': rack_loc.pk,
                                    'x_mm': max(0, min(cursor_x, room_w - rw)),
                                    'y_mm': max(0, min(cursor_y, room_d - rd)),
                                    'rotation_deg': 0,
                                }
                            )
                            cursor_x += rw + 300
                        rm_full['kanban_planogram'] = {
                            'schema_version': 1,
                            'node_type': 'supply_room',
                            'layout_version': 1,
                            'dimensions_mm': {'width': room_w, 'depth': room_d},
                            'grid_mm': 100,
                            'door_wall': 'south',
                            'door_offset_mm': 1800,
                            'door_width_mm': 914,
                            'walls': default_perimeter_walls(room_w, room_d, 'south', 1800, 914),
                            'fixtures': placed_fixtures,
                        }
                        room_loc.metadata = rm_full
                        self._save_location(room_loc)

            committed = True

        response_payload = {
            'dry_run': dry_run,
            'committed': committed,
            'can_commit': plan['can_commit'],
            'summary': plan['summary'],
            'racks_preview': plan['racks_preview'],
            'rows': [
                {
                    k: v
                    for k, v in r.items()
                    if k
                    not in {
                        'room_key',
                        'rack_key',
                        'rack_template',
                        'slot_order',
                        'width_mm',
                        'depth_mm',
                        'height_mm',
                    }
                }
                for r in plan['rows']
            ],
            'created_rack_pks': created_rack_pks,
        }
        out = self.serializer_class(data=response_payload)
        out.is_valid(raise_exception=True)
        return Response(out.data, status=status.HTTP_200_OK)
