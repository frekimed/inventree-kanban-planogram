"""Hospital 2-Bin Kanban and Wire-Rack Planogram Plugin for InvenTree."""

import re

from plugin import InvenTreePlugin
from plugin.mixins import (
    AppMixin,
    BarcodeMixin,
    SettingsMixin,
    UrlsMixin,
    UserInterfaceMixin,
)

from . import PLUGIN_VERSION
from .fixtures.ed_seed_catalog import default_bin_catalog_json
from .services.kanban_state import parse_kanban_barcode

KANBAN_BARCODE_RE = re.compile(r'^KANBAN:(\d+)$', re.IGNORECASE)


class KanbanPlanogramPlugin(
    AppMixin,
    BarcodeMixin,
    SettingsMixin,
    UrlsMixin,
    UserInterfaceMixin,
    InvenTreePlugin,
):
    """Hospital 2-Bin Kanban & Wire-Rack Planogram plugin for InvenTree."""

    # Plugin metadata
    TITLE = 'Kanban Planogram'
    NAME = 'KanbanPlanogramPlugin'
    SLUG = 'kanban-planogram'
    DESCRIPTION = (
        'Hospital 2-Bin Kanban and Wire-Rack Planogram Plugin for InvenTree'
    )
    VERSION = PLUGIN_VERSION

    # Additional project information
    AUTHOR = 'Cody Staub'
    WEBSITE = 'https://github.com/frekimed/inventree-kanban-planogram'
    LICENSE = 'MIT'

    # Minimum supported InvenTree version
    MIN_VERSION = '1.0.0'

    # Render custom UI elements on the plugin settings page
    ADMIN_SOURCE = 'Settings.js:RenderPluginSettings'

    # Plugin settings (SettingsMixin)
    SETTINGS = {
        'DISPLAY_UNIT': {
            'name': 'Display Unit',
            'description': 'Measurement unit displayed in the planogram UI (internal storage is always integer mm)',
            'choices': [
                ('in', 'Inches (in)'),
                ('mm', 'Millimeters (mm)'),
            ],
            'default': 'in',
        },
        'SNAP_GRID_MM': {
            'name': 'Snap Grid (mm)',
            'description': 'Horizontal drag-and-drop grid increment in millimeters',
            'validator': int,
            'default': 10,
        },
        'DUPLICATE_SCAN_COOLDOWN_SEC': {
            'name': 'Duplicate Scan Cooldown (seconds)',
            'description': 'Seconds during which repeat trigger scans are treated as idempotent no-ops',
            'validator': int,
            'default': 300,
        },
        'ENABLE_AUTO_STOCK_TRANSFER': {
            'name': 'Enable Auto Stock Transfer',
            'description': 'Automatically transfer bin_qty from Central Supply on restock confirmation',
            'validator': bool,
            'default': False,
        },
        'CENTRAL_SUPPLY_LOCATION': {
            'name': 'Central Supply Location',
            'description': 'Source StockLocation used when auto stock transfer is enabled',
            'model': 'stock.stocklocation',
        },
        'BIN_CATALOG_JSON': {
            'name': 'Bin Catalog JSON',
            'description': 'JSON array of standard Kanban bin templates available in the planogram editor',
            'default': default_bin_catalog_json(),
        },
    }

    # Custom URL endpoints (UrlsMixin)
    def setup_urls(self):
        """Mount plugin REST API endpoints under /plugin/kanban-planogram/api/."""
        from django.urls import path

        from .api import (
            BarcodeScanView,
            BinPickView,
            BinResetView,
            BinRestockView,
            BinTriggerView,
            CatalogView,
            InventoryBulkImportView,
            InventoryImportTemplateView,
            PluginHealthView,
            RackDirectoryView,
            RackLayoutView,
            ReplenishmentExportView,
            ReplenishmentQueueView,
            RoomFloorplanView,
            VelocityAnalyticsView,
        )

        return [
            path('api/health/', PluginHealthView.as_view(), name='api-health'),
            path('api/catalog/', CatalogView.as_view(), name='api-catalog'),
            path(
                'api/analytics/velocity/',
                VelocityAnalyticsView.as_view(),
                name='api-analytics-velocity',
            ),
            path(
                'api/import/template/',
                InventoryImportTemplateView.as_view(),
                name='api-import-template',
            ),
            path(
                'api/import/inventory/',
                InventoryBulkImportView.as_view(),
                name='api-import-inventory',
            ),
            path(
                'api/racks/directory/',
                RackDirectoryView.as_view(),
                name='api-racks-directory',
            ),
            path(
                'api/room/<int:pk>/floorplan/',
                RoomFloorplanView.as_view(),
                name='api-room-floorplan',
            ),
            path(
                'api/rack/<int:pk>/layout/',
                RackLayoutView.as_view(),
                name='api-rack-layout',
            ),
            path(
                'api/bin/<int:pk>/trigger/',
                BinTriggerView.as_view(),
                name='api-bin-trigger',
            ),
            path(
                'api/bin/<int:pk>/pick/',
                BinPickView.as_view(),
                name='api-bin-pick',
            ),
            path(
                'api/bin/<int:pk>/restock/',
                BinRestockView.as_view(),
                name='api-bin-restock',
            ),
            path(
                'api/bin/<int:pk>/reset/',
                BinResetView.as_view(),
                name='api-bin-reset',
            ),
            path(
                'api/barcode/scan/',
                BarcodeScanView.as_view(),
                name='api-barcode-scan',
            ),
            path(
                'api/replenishment/queue/',
                ReplenishmentQueueView.as_view(),
                name='api-replenishment-queue',
            ),
            path(
                'api/replenishment/export/',
                ReplenishmentExportView.as_view(),
                name='api-replenishment-export',
            ),
        ]

    # Barcode scanning protocol (BarcodeMixin)
    def scan(self, barcode_data: str, user=None, **kwargs):
        """Parse KANBAN:<location_pk> bin slot barcodes."""
        location_pk = parse_kanban_barcode(barcode_data)
        if location_pk is None:
            return None

        from stock.models import StockLocation

        try:
            location = StockLocation.objects.get(pk=location_pk)
        except StockLocation.DoesNotExist:
            return None

        meta = (location.metadata or {}).get('kanban_planogram', {})
        if meta.get('node_type') != 'kanban_bin':
            return None

        label = StockLocation.barcode_model_type()
        return {
            label: location.format_matched_response(user=user),
            'kanban_planogram': {
                'location_pk': location.pk,
                'barcode_payload': f'KANBAN:{location.pk}',
                'kanban_state': meta.get('kanban_state', 'STOCKED'),
                'bin_qty': meta.get('bin_qty', 0),
                'mmis_item_number': meta.get('mmis_item_number', ''),
            },
        }

    # User interface elements (UserInterfaceMixin)
    def get_ui_panels(self, request, context: dict, **kwargs):
        """Inject the Rack Planogram panel onto StockLocation detail pages."""
        if context.get('target_model') != 'stocklocation':
            return []

        user = getattr(request, 'user', None)
        can_edit = bool(
            user and user.is_authenticated and user.has_perm('stock.change_stocklocation')
        )

        return [
            {
                'key': 'kanban-rack-planogram',
                'title': 'Rack Planogram',
                'description': 'Interactive 2-bin Kanban wire-rack elevation',
                'icon': 'ti:layout-grid:outline',
                'source': self.plugin_static_file('Panel.js:renderPlanogramPanel'),
                'context': {
                    'can_edit': can_edit,
                    'can_pick': bool(
                        user
                        and user.is_authenticated
                        and user.has_perm('stock.change_stockitem')
                    ),
                    'display_unit': self.get_setting('DISPLAY_UNIT') or 'in',
                    'snap_grid_mm': int(self.get_setting('SNAP_GRID_MM') or 10),
                },
            }
        ]

    def get_ui_dashboard_items(self, request, context: dict, **kwargs):
        """Inject the Central Supply Replenishment widget onto the dashboard."""
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return []

        return [
            {
                'key': 'kanban-replenishment-widget',
                'title': 'Central Supply Replenishment',
                'description': '2-Bin Kanban replenishment trigger queue',
                'icon': 'ti:packages:outline',
                'source': self.plugin_static_file('Dashboard.js:renderReplenishWidget'),
                'context': {
                    'can_pick': user.has_perm('stock.change_stockitem'),
                    'display_unit': self.get_setting('DISPLAY_UNIT') or 'in',
                },
            }
        ]
