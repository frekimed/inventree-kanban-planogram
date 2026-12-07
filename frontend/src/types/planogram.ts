/**
 * Shared TypeScript types matching kanban_planogram DRF serializers.
 * Zero-PHI guardrail: strictly non-patient physical supply & rack geometry models.
 */

export type DisplayUnit = 'in' | 'mm';

export type KanbanState =
  | 'STOCKED'
  | 'TRIGGERED'
  | 'PICKING'
  | 'STOCKOUT_ALERT';

export type LayoutMode =
  | 'front_back_2bin'
  | 'side_by_side_2bin'
  | 'divided_single_bin';

/** Forward-compatible storage fixture abstractions (wire racks today; cabinets/drawers/carts later). */
export type FixtureType = 'wire_rack' | 'cabinet' | 'cabinet_drawer' | 'cart';
export type ViewMode = 'elevation' | 'top_down';
export type LevelType = 'shelf' | 'drawer';

export interface RackDimensionsMm {
  width: number;
  depth: number;
  height: number;
}

export interface GoldenZoneMm {
  min_elevation: number;
  max_elevation: number;
}

export interface ShelfSpec {
  index: number;
  label: string;
  elevation_mm: number;
  clearance_mm: number;
  level_type?: LevelType;
}

export interface AssignedPartSummary {
  pk: number;
  name: string;
  IPN: string | null;
  thumbnail: string | null;
}

export interface KanbanBinLayout {
  location_pk: number;
  name: string;
  barcode_payload: string;
  shelf_index: number;
  x_offset_mm: number;
  y_offset_mm?: number;
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  effective_width_mm: number;
  required_depth_mm: number;
  bin_template_id: string;
  layout_mode: LayoutMode;
  assigned_part: AssignedPartSummary | null;
  bin_qty: number;
  kanban_state: KanbanState;
  state_updated_at: string | null;
  state_updated_by: string | null;
  mmis_item_number: string;
  warehouse_aisle: string;
  clinical_synonyms: string[];
}

export interface ChildRackSummary {
  pk: number;
  name: string;
  rack_code: string;
  description: string;
}

export interface RackLayoutResponse {
  rack_pk: number;
  rack_name: string;
  rack_code: string;
  rack_template_id: string | null;
  fixture_type?: FixtureType;
  view_mode?: ViewMode;
  pathstring: string;
  is_configured_rack: boolean;
  node_type: string | null;
  layout_version: number;
  dimensions_mm: RackDimensionsMm | null;
  golden_zone_mm: GoldenZoneMm | null;
  shelves: ShelfSpec[];
  bins: KanbanBinLayout[];
  child_racks: ChildRackSummary[];
}

export interface RackTemplateSpec {
  id: string;
  manufacturer: string;
  fixture_type: FixtureType;
  view_mode: ViewMode;
  description: string;
  dimensions_mm: RackDimensionsMm;
  golden_zone_mm: GoldenZoneMm;
  default_shelves: number;
  shelves: ShelfSpec[];
}

export interface BinTemplateSpec {
  template_id: string;
  manufacturer?: string;
  material?: string;
  description: string;
  width_mm: number;
  depth_mm: number;
  height_mm: number;
  layout_mode: LayoutMode;
}

export interface CatalogResponse {
  racks: RackTemplateSpec[];
  bins: BinTemplateSpec[];
}

export interface GeometryConflict {
  code: string;
  message: string;
  location_pks: number[];
  shelf_index: number | null;
}

export interface BinLayoutUpdateItem {
  location_pk: number;
  shelf_index: number;
  x_offset_mm: number;
  y_offset_mm?: number;
  width_mm: number;
  height_mm: number;
  depth_mm: number;
  bin_template_id: string;
  layout_mode: LayoutMode;
  assigned_part_pk: number | null;
  bin_qty: number;
  mmis_item_number: string;
  warehouse_aisle: string;
  clinical_synonyms: string[];
}

export interface RackLayoutUpdatePayload {
  layout_version: number;
  rack_code?: string;
  rack_template_id?: string | null;
  fixture_type?: FixtureType;
  view_mode?: ViewMode;
  dimensions_mm: RackDimensionsMm;
  golden_zone_mm?: GoldenZoneMm | null;
  shelves: ShelfSpec[];
  bins: BinLayoutUpdateItem[];
}

export interface PartSearchResult {
  pk: number;
  name: string;
  IPN: string | null;
  thumbnail: string | null;
  description?: string;
}

export interface PlanogramPanelContext {
  can_edit?: boolean;
  can_pick?: boolean;
  display_unit?: DisplayUnit;
  snap_grid_mm?: number;
}

export type BarcodeScanMode = 'trigger' | 'pick' | 'restock';
export type ReplenishmentSortMode = 'pick_route' | 'putaway_route' | 'age';

export interface BinStateActionResponse {
  location_pk: number;
  bin_name: string;
  barcode_payload: string;
  previous_state: KanbanState;
  kanban_state: KanbanState;
  duplicate: boolean;
  state_updated_at: string;
  state_updated_by: string;
  bin_qty: number;
  part_name: string | null;
  cycle_time_seconds?: number | null;
  transfer_summary?: Record<string, unknown> | null;
}

export interface ReplenishmentQueueItem {
  location_pk: number;
  bin_name: string;
  barcode_payload: string;
  unit: string;
  unit_pk: number | null;
  rack_pk: number | null;
  rack_code: string;
  shelf_index: number;
  x_offset_mm: number;
  mmis_item_number: string;
  part_pk: number | null;
  part_name: string;
  bin_qty: number;
  warehouse_aisle: string;
  kanban_state: KanbanState;
  triggered_at: string | null;
  state_updated_at: string | null;
  state_updated_by: string | null;
  picked_by: string | null;
  age_minutes: number;
}

export interface UnitOption {
  pk: number;
  name: string;
}

export interface ReplenishmentQueueResponse {
  total_open: number;
  stockout_count: number;
  picking_count: number;
  oldest_trigger_minutes: number;
  sort: ReplenishmentSortMode;
  available_units: UnitOption[];
  queue: ReplenishmentQueueItem[];
}

export interface DirectoryShelf {
  index: number;
  label: string;
  elevation_mm: number;
  level_type?: LevelType;
}

export interface DirectoryRack {
  rack_pk: number;
  rack_code: string;
  rack_name: string;
  fixture_type?: FixtureType;
  description: string;
  bin_count: number;
  open_trigger_count: number;
  stockout_count: number;
  shelves: DirectoryShelf[];
}

export interface DirectoryRoom {
  room_pk: number | null;
  room_name: string;
  unit_pk: number | null;
  unit_name: string;
  pathstring: string;
  racks: DirectoryRack[];
}

export interface RackDirectoryResponse {
  rooms: DirectoryRoom[];
}

export type DoorWall = 'north' | 'south' | 'east' | 'west';
export type RotationDeg = 0 | 90 | 180 | 270;
export type PlanogramViewMode = 'rooms' | 'room' | 'rack';
export type RoomWallKind = 'wall' | 'partition' | 'doorway';

export interface RoomDimensionsMm {
  width: number;
  depth: number;
}

export interface RoomWallSegment {
  id: string;
  x1_mm: number;
  y1_mm: number;
  x2_mm: number;
  y2_mm: number;
  thickness_mm: number;
  kind: RoomWallKind;
  label?: string;
}

export interface RoomFloorplanItem {
  bin_location_pk: number;
  bin_name: string;
  rack_pk: number;
  rack_code: string;
  shelf_index: number;
  shelf_label: string;
  part_pk: number | null;
  part_name: string;
  part_ipn: string;
  mmis_item_number: string;
  clinical_synonyms: string[];
  kanban_state: KanbanState;
  bin_qty: number;
}

export interface RoomFloorplanFixture {
  location_pk: number;
  rack_code: string;
  rack_name: string;
  fixture_type: FixtureType;
  description: string;
  x_mm: number;
  y_mm: number;
  width_mm: number;
  depth_mm: number;
  height_mm: number;
  rotation_deg: RotationDeg;
  bin_count: number;
  open_trigger_count: number;
  stockout_count: number;
  searchable_terms: string[];
}

export interface RoomFloorplanResponse {
  room_pk: number;
  room_name: string;
  unit_name: string;
  pathstring: string;
  layout_version: number;
  dimensions_mm: RoomDimensionsMm;
  grid_mm: number;
  door_wall: DoorWall;
  door_offset_mm: number;
  door_width_mm: number;
  walls: RoomWallSegment[];
  fixtures: RoomFloorplanFixture[];
  items: RoomFloorplanItem[];
}

export interface RoomFloorplanUpdatePayload {
  layout_version: number;
  dimensions_mm: RoomDimensionsMm;
  grid_mm: number;
  door_wall: DoorWall;
  door_offset_mm: number;
  door_width_mm: number;
  walls?: RoomWallSegment[];
  fixtures: Array<{
    location_pk: number;
    x_mm: number;
    y_mm: number;
    rotation_deg: RotationDeg;
  }>;
}

export type UpsizePriority = 'high' | 'medium' | 'low';

export interface VelocityBinMetric {
  location_pk: number;
  bin_name: string;
  rack_pk: number | null;
  rack_code: string;
  shelf_index: number;
  unit_pk: number | null;
  unit_name: string;
  part_pk: number | null;
  part_name: string;
  mmis_item_number: string;
  current_bin_qty: number;
  recommended_bin_qty: number;
  trigger_count: number;
  stockout_count: number;
  restock_count: number;
  triggers_per_week: number;
  avg_cycle_minutes: number | null;
  upsize_priority: UpsizePriority;
  recommendation_reason: string;
}

export interface VelocitySummary {
  total_triggers: number;
  total_stockouts: number;
  total_restocks: number;
  avg_cycle_minutes: number | null;
  upsize_candidate_count: number;
}

export interface VelocityAnalyticsResponse {
  window_days: number;
  unit_pk: number | null;
  data_source: 'audit_log' | 'live_snapshot';
  available_units: UnitOption[];
  summary: VelocitySummary;
  bins: VelocityBinMetric[];
}

export interface BulkImportRowPreview {
  row_number: number;
  status: 'create' | 'update' | 'error';
  hospital: string;
  unit: string;
  room: string;
  rack_code: string;
  rack_template_id: string;
  shelf_index: number;
  slot_code: string;
  x_offset_mm: number;
  bin_template_id: string;
  layout_mode: LayoutMode;
  part_pk: number | null;
  part_name: string;
  part_ipn: string;
  part_category: string;
  part_action: 'match' | 'create' | 'missing';
  bin_qty: number;
  warehouse_aisle: string;
  clinical_synonyms: string[];
  errors: string[];
  warnings: string[];
}

export interface BulkImportRackPreview {
  hospital: string;
  unit: string;
  room: string;
  rack_code: string;
  rack_template_id: string;
  existing: boolean;
  bin_count: number;
  max_shelf_usage_pct: number;
  errors: string[];
}

export interface BulkImportSummary {
  total_rows: number;
  valid_rows: number;
  error_count: number;
  warning_count: number;
  rooms_to_create: number;
  rooms_existing: number;
  racks_to_create: number;
  racks_to_update: number;
  parts_matched: number;
  parts_to_create: number;
  bins_to_place: number;
}

export interface BulkImportResponse {
  dry_run: boolean;
  committed: boolean;
  can_commit: boolean;
  summary: BulkImportSummary;
  racks_preview: BulkImportRackPreview[];
  rows: BulkImportRowPreview[];
  created_rack_pks: number[];
}
