"""DRF serializers for the Kanban Planogram plugin."""

from rest_framework import serializers

VALID_KANBAN_STATES = (
    'STOCKED',
    'TRIGGERED',
    'PICKING',
    'STOCKOUT_ALERT',
)

VALID_LAYOUT_MODES = (
    'front_back_2bin',
    'side_by_side_2bin',
    'divided_single_bin',
)

# Forward-compatible fixture & view abstractions for later cabinet / drawer / cart support
VALID_FIXTURE_TYPES = (
    'wire_rack',
    'cabinet',
    'cabinet_drawer',
    'cart',
)

VALID_VIEW_MODES = (
    'elevation',
    'top_down',
)

VALID_LEVEL_TYPES = (
    'shelf',
    'drawer',
)


class PluginHealthSerializer(serializers.Serializer):
    """Serializer for the plugin health check response."""

    status = serializers.CharField()
    plugin = serializers.CharField()
    version = serializers.CharField()


class DimensionsSerializer(serializers.Serializer):
    """Physical rack/fixture dimensions in integer millimeters."""

    width = serializers.IntegerField(min_value=1)
    depth = serializers.IntegerField(min_value=1)
    height = serializers.IntegerField(min_value=1)


class GoldenZoneSerializer(serializers.Serializer):
    """Ergonomic golden zone elevation range in integer millimeters."""

    min_elevation = serializers.IntegerField(min_value=0)
    max_elevation = serializers.IntegerField(min_value=1)


class ShelfSpecSerializer(serializers.Serializer):
    """Wire shelf (or future drawer) elevation and vertical headroom specification."""

    index = serializers.IntegerField(min_value=1)
    label = serializers.CharField(max_length=100)
    elevation_mm = serializers.IntegerField(min_value=0)
    clearance_mm = serializers.IntegerField(min_value=1)
    level_type = serializers.ChoiceField(
        choices=VALID_LEVEL_TYPES,
        default='shelf',
        required=False,
    )


class AssignedPartSerializer(serializers.Serializer):
    """Minimal non-PHI InvenTree Part summary attached to a Kanban bin."""

    pk = serializers.IntegerField()
    name = serializers.CharField()
    IPN = serializers.CharField(allow_blank=True, allow_null=True)
    thumbnail = serializers.CharField(allow_blank=True, allow_null=True)


class BinLayoutSerializer(serializers.Serializer):
    """Serialized physical Kanban bin slot on a wire rack."""

    location_pk = serializers.IntegerField()
    name = serializers.CharField()
    barcode_payload = serializers.CharField()
    shelf_index = serializers.IntegerField(min_value=1)
    x_offset_mm = serializers.IntegerField(min_value=0)
    y_offset_mm = serializers.IntegerField(min_value=0, default=0, required=False)
    width_mm = serializers.IntegerField(min_value=1)
    height_mm = serializers.IntegerField(min_value=1)
    depth_mm = serializers.IntegerField(min_value=1)
    effective_width_mm = serializers.IntegerField(min_value=1)
    required_depth_mm = serializers.IntegerField(min_value=1)
    bin_template_id = serializers.CharField(allow_blank=True)
    layout_mode = serializers.ChoiceField(choices=VALID_LAYOUT_MODES)
    assigned_part = AssignedPartSerializer(allow_null=True)
    bin_qty = serializers.IntegerField(min_value=0)
    kanban_state = serializers.ChoiceField(choices=VALID_KANBAN_STATES)
    state_updated_at = serializers.CharField(allow_blank=True, allow_null=True)
    state_updated_by = serializers.CharField(allow_blank=True, allow_null=True)
    mmis_item_number = serializers.CharField(allow_blank=True)
    warehouse_aisle = serializers.CharField(allow_blank=True)
    clinical_synonyms = serializers.ListField(
        child=serializers.CharField(),
        default=list,
    )


class ChildRackSummarySerializer(serializers.Serializer):
    """Summary link for a child wire rack inside a supply room or nursing unit."""

    pk = serializers.IntegerField()
    name = serializers.CharField()
    rack_code = serializers.CharField()
    description = serializers.CharField(allow_blank=True)


class RackLayoutResponseSerializer(serializers.Serializer):
    """Full GET / PUT /rack/<pk>/layout/ response contract."""

    rack_pk = serializers.IntegerField()
    rack_name = serializers.CharField()
    rack_code = serializers.CharField(allow_blank=True)
    rack_template_id = serializers.CharField(allow_blank=True, allow_null=True)
    fixture_type = serializers.ChoiceField(
        choices=VALID_FIXTURE_TYPES,
        default='wire_rack',
        required=False,
    )
    view_mode = serializers.ChoiceField(
        choices=VALID_VIEW_MODES,
        default='elevation',
        required=False,
    )
    pathstring = serializers.CharField(allow_blank=True)
    is_configured_rack = serializers.BooleanField()
    node_type = serializers.CharField(allow_blank=True, allow_null=True)
    layout_version = serializers.IntegerField(min_value=0)
    dimensions_mm = DimensionsSerializer(allow_null=True)
    golden_zone_mm = GoldenZoneSerializer(allow_null=True)
    shelves = ShelfSpecSerializer(many=True)
    bins = BinLayoutSerializer(many=True)
    child_racks = ChildRackSummarySerializer(many=True)


class BinLayoutUpdateItemSerializer(serializers.Serializer):
    """Writable bin geometry and assignment payload for PUT /rack/<pk>/layout/."""

    location_pk = serializers.IntegerField(min_value=1)
    shelf_index = serializers.IntegerField(min_value=1)
    x_offset_mm = serializers.IntegerField()
    y_offset_mm = serializers.IntegerField(min_value=0, default=0, required=False)
    width_mm = serializers.IntegerField(min_value=1)
    height_mm = serializers.IntegerField(min_value=1)
    depth_mm = serializers.IntegerField(min_value=1)
    bin_template_id = serializers.CharField(
        max_length=100,
        allow_blank=True,
        required=False,
        default='',
    )
    layout_mode = serializers.ChoiceField(choices=VALID_LAYOUT_MODES)
    assigned_part_pk = serializers.IntegerField(
        min_value=1,
        allow_null=True,
        required=False,
    )
    bin_qty = serializers.IntegerField(min_value=0, required=False)
    mmis_item_number = serializers.CharField(
        max_length=100,
        allow_blank=True,
        required=False,
    )
    warehouse_aisle = serializers.CharField(
        max_length=100,
        allow_blank=True,
        required=False,
    )
    clinical_synonyms = serializers.ListField(
        child=serializers.CharField(max_length=120),
        required=False,
    )


class RackLayoutUpdateSerializer(serializers.Serializer):
    """Request serializer for PUT /rack/<pk>/layout/ (update or initial rack setup)."""

    layout_version = serializers.IntegerField(min_value=0)
    rack_code = serializers.CharField(
        max_length=150,
        allow_blank=True,
        required=False,
    )
    rack_template_id = serializers.CharField(
        max_length=100,
        allow_blank=True,
        allow_null=True,
        required=False,
    )
    fixture_type = serializers.ChoiceField(
        choices=VALID_FIXTURE_TYPES,
        required=False,
        default='wire_rack',
    )
    view_mode = serializers.ChoiceField(
        choices=VALID_VIEW_MODES,
        required=False,
        default='elevation',
    )
    dimensions_mm = DimensionsSerializer()
    golden_zone_mm = GoldenZoneSerializer(required=False, allow_null=True)
    shelves = ShelfSpecSerializer(many=True, min_length=1)
    bins = BinLayoutUpdateItemSerializer(many=True, default=list)


class BinTriggerRequestSerializer(serializers.Serializer):
    """Request body for POST /bin/<pk>/trigger/."""

    force_stockout = serializers.BooleanField(required=False, default=False)
    source = serializers.ChoiceField(
        choices=('barcode', 'ui', 'offline_queue'),
        required=False,
        default='ui',
    )
    occurred_at = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
    )


class BinRestockRequestSerializer(serializers.Serializer):
    """Request body for POST /bin/<pk>/restock/."""

    batch_code = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default='',
    )
    expiry_date = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        allow_null=True,
        default=None,
    )
    quantity_override = serializers.IntegerField(
        min_value=1,
        required=False,
        allow_null=True,
        default=None,
    )


class BinResetRequestSerializer(serializers.Serializer):
    """Request body for POST /bin/<pk>/reset/ (Admin override)."""

    audit_note = serializers.CharField(
        max_length=250,
        required=False,
        allow_blank=True,
        default='',
    )


class BarcodeScanRequestSerializer(serializers.Serializer):
    """Request body for POST /barcode/scan/ kiosk workflow endpoint."""

    barcode = serializers.CharField(max_length=120)
    mode = serializers.ChoiceField(
        choices=('trigger', 'pick', 'restock'),
        required=False,
        default='trigger',
    )
    force_stockout = serializers.BooleanField(required=False, default=False)
    batch_code = serializers.CharField(
        max_length=100,
        required=False,
        allow_blank=True,
        default='',
    )
    expiry_date = serializers.CharField(
        max_length=32,
        required=False,
        allow_blank=True,
        allow_null=True,
        default=None,
    )
    quantity_override = serializers.IntegerField(
        min_value=1,
        required=False,
        allow_null=True,
        default=None,
    )
    occurred_at = serializers.CharField(
        required=False,
        allow_blank=True,
        allow_null=True,
    )


class BinStateActionResponseSerializer(serializers.Serializer):
    """Response contract for trigger, pick, restock, reset, and barcode scan actions."""

    location_pk = serializers.IntegerField()
    bin_name = serializers.CharField()
    barcode_payload = serializers.CharField()
    previous_state = serializers.ChoiceField(choices=VALID_KANBAN_STATES)
    kanban_state = serializers.ChoiceField(choices=VALID_KANBAN_STATES)
    duplicate = serializers.BooleanField()
    state_updated_at = serializers.CharField()
    state_updated_by = serializers.CharField()
    bin_qty = serializers.IntegerField(min_value=0)
    part_name = serializers.CharField(allow_blank=True, allow_null=True)
    cycle_time_seconds = serializers.IntegerField(allow_null=True, required=False)
    transfer_summary = serializers.DictField(allow_null=True, required=False)


class ReplenishmentQueueItemSerializer(serializers.Serializer):
    """Single open replenishment row in GET /replenishment/queue/."""

    location_pk = serializers.IntegerField()
    bin_name = serializers.CharField()
    barcode_payload = serializers.CharField()
    unit = serializers.CharField(allow_blank=True)
    unit_pk = serializers.IntegerField(allow_null=True)
    rack_pk = serializers.IntegerField(allow_null=True)
    rack_code = serializers.CharField(allow_blank=True)
    shelf_index = serializers.IntegerField()
    x_offset_mm = serializers.IntegerField()
    mmis_item_number = serializers.CharField(allow_blank=True)
    part_pk = serializers.IntegerField(allow_null=True)
    part_name = serializers.CharField(allow_blank=True)
    bin_qty = serializers.IntegerField(min_value=0)
    warehouse_aisle = serializers.CharField(allow_blank=True)
    kanban_state = serializers.ChoiceField(choices=VALID_KANBAN_STATES)
    triggered_at = serializers.CharField(allow_blank=True, allow_null=True)
    state_updated_at = serializers.CharField(allow_blank=True, allow_null=True)
    state_updated_by = serializers.CharField(allow_blank=True, allow_null=True)
    picked_by = serializers.CharField(allow_blank=True, allow_null=True)
    age_minutes = serializers.IntegerField(min_value=0)


class UnitOptionSerializer(serializers.Serializer):
    """Hospital nursing unit dropdown option for Central Supply queue filtering."""

    pk = serializers.IntegerField()
    name = serializers.CharField()


class ReplenishmentQueueResponseSerializer(serializers.Serializer):
    """Response contract for GET /replenishment/queue/."""

    total_open = serializers.IntegerField(min_value=0)
    stockout_count = serializers.IntegerField(min_value=0)
    picking_count = serializers.IntegerField(min_value=0)
    oldest_trigger_minutes = serializers.IntegerField(min_value=0)
    sort = serializers.CharField()
    available_units = UnitOptionSerializer(many=True)
    queue = ReplenishmentQueueItemSerializer(many=True)


class DirectoryShelfSerializer(serializers.Serializer):
    """Compact shelf summary inside the Room -> Rack -> Shelf navigator."""

    index = serializers.IntegerField(min_value=1)
    label = serializers.CharField()
    elevation_mm = serializers.IntegerField(min_value=0)
    level_type = serializers.ChoiceField(
        choices=VALID_LEVEL_TYPES,
        default='shelf',
        required=False,
    )


class DirectoryRackSerializer(serializers.Serializer):
    """Configured rack/fixture summary inside a Room directory entry."""

    rack_pk = serializers.IntegerField()
    rack_code = serializers.CharField()
    rack_name = serializers.CharField()
    fixture_type = serializers.ChoiceField(
        choices=VALID_FIXTURE_TYPES,
        default='wire_rack',
        required=False,
    )
    description = serializers.CharField(allow_blank=True)
    bin_count = serializers.IntegerField(min_value=0)
    open_trigger_count = serializers.IntegerField(min_value=0)
    stockout_count = serializers.IntegerField(min_value=0)
    shelves = DirectoryShelfSerializer(many=True)


class DirectoryRoomSerializer(serializers.Serializer):
    """Supply room grouping its configured racks for in-plugin navigation."""

    room_pk = serializers.IntegerField(allow_null=True)
    room_name = serializers.CharField()
    unit_pk = serializers.IntegerField(allow_null=True)
    unit_name = serializers.CharField(allow_blank=True)
    pathstring = serializers.CharField(allow_blank=True)
    racks = DirectoryRackSerializer(many=True)


class RackDirectoryResponseSerializer(serializers.Serializer):
    """Response contract for GET /racks/directory/."""

    rooms = DirectoryRoomSerializer(many=True)


class RoomDimensionsSerializer(serializers.Serializer):
    """Top-down 2D supply room dimensions in integer millimeters."""

    width = serializers.IntegerField(min_value=600)
    depth = serializers.IntegerField(min_value=600)


class RoomFloorplanFixtureSerializer(serializers.Serializer):
    """Serialized rack/cabinet/cart placed on a 2D supply room floorplan."""

    location_pk = serializers.IntegerField()
    rack_code = serializers.CharField()
    rack_name = serializers.CharField()
    fixture_type = serializers.ChoiceField(
        choices=VALID_FIXTURE_TYPES,
        default='wire_rack',
    )
    description = serializers.CharField(allow_blank=True)
    x_mm = serializers.IntegerField(min_value=0)
    y_mm = serializers.IntegerField(min_value=0)
    width_mm = serializers.IntegerField(min_value=1)
    depth_mm = serializers.IntegerField(min_value=1)
    height_mm = serializers.IntegerField(min_value=1)
    rotation_deg = serializers.ChoiceField(choices=(0, 90, 180, 270))
    bin_count = serializers.IntegerField(min_value=0)
    open_trigger_count = serializers.IntegerField(min_value=0)
    stockout_count = serializers.IntegerField(min_value=0)
    searchable_terms = serializers.ListField(
        child=serializers.CharField(),
        default=list,
    )


class RoomWallSegmentSerializer(serializers.Serializer):
    """Editable 2D architectural wall, interior partition, or doorway segment."""

    id = serializers.CharField(max_length=80)
    x1_mm = serializers.IntegerField(min_value=0)
    y1_mm = serializers.IntegerField(min_value=0)
    x2_mm = serializers.IntegerField(min_value=0)
    y2_mm = serializers.IntegerField(min_value=0)
    thickness_mm = serializers.IntegerField(min_value=40, max_value=400, default=120)
    kind = serializers.ChoiceField(
        choices=('wall', 'partition', 'doorway'),
        default='wall',
    )
    label = serializers.CharField(
        max_length=80,
        required=False,
        allow_blank=True,
        default='',
    )


class RoomFloorplanItemSerializer(serializers.Serializer):
    """Searchable supply item / Kanban bin entry inside a supply room."""

    bin_location_pk = serializers.IntegerField()
    bin_name = serializers.CharField()
    rack_pk = serializers.IntegerField()
    rack_code = serializers.CharField()
    shelf_index = serializers.IntegerField(min_value=1)
    shelf_label = serializers.CharField(allow_blank=True)
    part_pk = serializers.IntegerField(allow_null=True)
    part_name = serializers.CharField(allow_blank=True)
    part_ipn = serializers.CharField(allow_blank=True)
    mmis_item_number = serializers.CharField(allow_blank=True)
    clinical_synonyms = serializers.ListField(
        child=serializers.CharField(),
        default=list,
    )
    kanban_state = serializers.ChoiceField(choices=VALID_KANBAN_STATES)
    bin_qty = serializers.IntegerField(min_value=0)


class RoomFloorplanResponseSerializer(serializers.Serializer):
    """Response contract for GET / PUT /room/<pk>/floorplan/."""

    room_pk = serializers.IntegerField()
    room_name = serializers.CharField()
    unit_name = serializers.CharField(allow_blank=True)
    pathstring = serializers.CharField(allow_blank=True)
    layout_version = serializers.IntegerField(min_value=0)
    dimensions_mm = RoomDimensionsSerializer()
    grid_mm = serializers.IntegerField(min_value=10)
    door_wall = serializers.ChoiceField(choices=('north', 'south', 'east', 'west'))
    door_offset_mm = serializers.IntegerField(min_value=0)
    door_width_mm = serializers.IntegerField(min_value=300)
    walls = RoomWallSegmentSerializer(many=True, default=list)
    fixtures = RoomFloorplanFixtureSerializer(many=True)
    items = RoomFloorplanItemSerializer(many=True, default=list)


class RoomFixtureUpdateItemSerializer(serializers.Serializer):
    """Writable fixture coordinate & rotation for PUT /room/<pk>/floorplan/."""

    location_pk = serializers.IntegerField(min_value=1)
    x_mm = serializers.IntegerField()
    y_mm = serializers.IntegerField()
    rotation_deg = serializers.ChoiceField(choices=(0, 90, 180, 270), default=0)


class RoomFloorplanUpdateSerializer(serializers.Serializer):
    """Request body for PUT /room/<pk>/floorplan/."""

    layout_version = serializers.IntegerField(min_value=0)
    dimensions_mm = RoomDimensionsSerializer()
    grid_mm = serializers.IntegerField(min_value=10, max_value=600, default=100)
    door_wall = serializers.ChoiceField(
        choices=('north', 'south', 'east', 'west'),
        default='south',
    )
    door_offset_mm = serializers.IntegerField(min_value=0, default=1800)
    door_width_mm = serializers.IntegerField(min_value=300, max_value=2400, default=914)
    walls = RoomWallSegmentSerializer(many=True, required=False, default=None, allow_null=True)
    fixtures = RoomFixtureUpdateItemSerializer(many=True, default=list)


class VelocityBinMetricSerializer(serializers.Serializer):
    """Per-bin replenishment velocity and bin_qty right-sizing recommendation."""

    location_pk = serializers.IntegerField()
    bin_name = serializers.CharField(allow_blank=True)
    rack_pk = serializers.IntegerField(allow_null=True)
    rack_code = serializers.CharField(allow_blank=True)
    shelf_index = serializers.IntegerField(min_value=1)
    unit_pk = serializers.IntegerField(allow_null=True)
    unit_name = serializers.CharField(allow_blank=True)
    part_pk = serializers.IntegerField(allow_null=True)
    part_name = serializers.CharField(allow_blank=True)
    mmis_item_number = serializers.CharField(allow_blank=True)
    current_bin_qty = serializers.IntegerField(min_value=0)
    recommended_bin_qty = serializers.IntegerField(min_value=0)
    trigger_count = serializers.IntegerField(min_value=0)
    stockout_count = serializers.IntegerField(min_value=0)
    restock_count = serializers.IntegerField(min_value=0)
    triggers_per_week = serializers.FloatField(min_value=0.0)
    avg_cycle_minutes = serializers.FloatField(allow_null=True)
    upsize_priority = serializers.ChoiceField(choices=('high', 'medium', 'low'))
    recommendation_reason = serializers.CharField()


class VelocitySummarySerializer(serializers.Serializer):
    """Unit-wide replenishment velocity KPI summary."""

    total_triggers = serializers.IntegerField(min_value=0)
    total_stockouts = serializers.IntegerField(min_value=0)
    total_restocks = serializers.IntegerField(min_value=0)
    avg_cycle_minutes = serializers.FloatField(allow_null=True)
    upsize_candidate_count = serializers.IntegerField(min_value=0)


class VelocityAnalyticsResponseSerializer(serializers.Serializer):
    """Response contract for GET /analytics/velocity/."""

    window_days = serializers.IntegerField(min_value=1, max_value=365)
    unit_pk = serializers.IntegerField(allow_null=True)
    data_source = serializers.ChoiceField(choices=('audit_log', 'live_snapshot'))
    available_units = UnitOptionSerializer(many=True)
    summary = VelocitySummarySerializer()
    bins = VelocityBinMetricSerializer(many=True)


class BulkImportRowPreviewSerializer(serializers.Serializer):
    """Per-row dry-run preview or commit record for inventory bulk import."""

    row_number = serializers.IntegerField(min_value=1)
    status = serializers.ChoiceField(choices=('create', 'update', 'error'))
    hospital = serializers.CharField(allow_blank=True)
    unit = serializers.CharField(allow_blank=True)
    room = serializers.CharField(allow_blank=True)
    rack_code = serializers.CharField(allow_blank=True)
    rack_template_id = serializers.CharField()
    shelf_index = serializers.IntegerField(min_value=1)
    slot_code = serializers.CharField(allow_blank=True)
    x_offset_mm = serializers.IntegerField(min_value=0)
    bin_template_id = serializers.CharField()
    layout_mode = serializers.ChoiceField(choices=VALID_LAYOUT_MODES)
    part_pk = serializers.IntegerField(allow_null=True)
    part_name = serializers.CharField(allow_blank=True)
    part_ipn = serializers.CharField(allow_blank=True)
    part_category = serializers.CharField(allow_blank=True)
    part_action = serializers.ChoiceField(choices=('match', 'create', 'missing'))
    bin_qty = serializers.IntegerField(min_value=0)
    warehouse_aisle = serializers.CharField(allow_blank=True)
    clinical_synonyms = serializers.ListField(
        child=serializers.CharField(),
        default=list,
    )
    errors = serializers.ListField(child=serializers.CharField(), default=list)
    warnings = serializers.ListField(child=serializers.CharField(), default=list)


class BulkImportRackPreviewSerializer(serializers.Serializer):
    """Per-rack utilization & validation summary during bulk import."""

    hospital = serializers.CharField()
    unit = serializers.CharField()
    room = serializers.CharField()
    rack_code = serializers.CharField()
    rack_template_id = serializers.CharField()
    existing = serializers.BooleanField()
    bin_count = serializers.IntegerField(min_value=0)
    max_shelf_usage_pct = serializers.FloatField(min_value=0.0)
    errors = serializers.ListField(child=serializers.CharField(), default=list)


class BulkImportSummarySerializer(serializers.Serializer):
    """Aggregate counts returned by dry-run preview and committed bulk import."""

    total_rows = serializers.IntegerField(min_value=0)
    valid_rows = serializers.IntegerField(min_value=0)
    error_count = serializers.IntegerField(min_value=0)
    warning_count = serializers.IntegerField(min_value=0)
    rooms_to_create = serializers.IntegerField(min_value=0)
    rooms_existing = serializers.IntegerField(min_value=0)
    racks_to_create = serializers.IntegerField(min_value=0)
    racks_to_update = serializers.IntegerField(min_value=0)
    parts_matched = serializers.IntegerField(min_value=0)
    parts_to_create = serializers.IntegerField(min_value=0)
    bins_to_place = serializers.IntegerField(min_value=0)


class BulkImportResponseSerializer(serializers.Serializer):
    """Response contract for POST /import/inventory/."""

    dry_run = serializers.BooleanField()
    committed = serializers.BooleanField()
    can_commit = serializers.BooleanField()
    summary = BulkImportSummarySerializer()
    racks_preview = BulkImportRackPreviewSerializer(many=True)
    rows = BulkImportRowPreviewSerializer(many=True)
    created_rack_pks = serializers.ListField(
        child=serializers.IntegerField(),
        default=list,
    )
