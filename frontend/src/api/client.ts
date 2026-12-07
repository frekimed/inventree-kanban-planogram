import type { InvenTreePluginContext } from '@inventreedb/ui';
import type {
  BarcodeScanMode,
  BinStateActionResponse,
  BulkImportResponse,
  CatalogResponse,
  GeometryConflict,
  PartSearchResult,
  RackDirectoryResponse,
  RackLayoutResponse,
  RackLayoutUpdatePayload,
  ReplenishmentQueueResponse,
  ReplenishmentSortMode,
  RoomFloorplanResponse,
  RoomFloorplanUpdatePayload,
  VelocityAnalyticsResponse
} from '../types/planogram';

const API_BASE = '/plugin/kanban-planogram/api';

export class LayoutVersionConflictError extends Error {
  readonly currentLayout: RackLayoutResponse;

  constructor(message: string, currentLayout: RackLayoutResponse) {
    super(message);
    this.name = 'LayoutVersionConflictError';
    this.currentLayout = currentLayout;
  }
}

export class LayoutValidationError extends Error {
  readonly conflicts: GeometryConflict[];

  constructor(message: string, conflicts: GeometryConflict[]) {
    super(message);
    this.name = 'LayoutValidationError';
    this.conflicts = conflicts;
  }
}

function isValidRackLayoutResponse(data: unknown): data is RackLayoutResponse {
  if (typeof data !== 'object' || data === null) {
    return false;
  }
  const candidate = data as Record<string, unknown>;
  return (
    typeof candidate.rack_pk === 'number' &&
    typeof candidate.is_configured_rack === 'boolean' &&
    Array.isArray(candidate.bins) &&
    Array.isArray(candidate.shelves)
  );
}

/**
 * Fetch the full wire-rack elevation layout & child Kanban bins via InvenTree's
 * pre-authenticated Axios client (context.api).
 */
export async function fetchRackLayout(
  api: InvenTreePluginContext['api'],
  rackPk: number
): Promise<RackLayoutResponse> {
  const response = await api.get<unknown>(`${API_BASE}/rack/${rackPk}/layout/`);

  if (!isValidRackLayoutResponse(response.data)) {
    throw new Error(
      'Plugin API returned an unexpected non-JSON response. In InvenTree Admin Center -> Plugins -> Plugin Settings, ensure "Enable URL integration" is toggled ON, then reload plugins or restart InvenTree.'
    );
  }

  return response.data;
}

/**
 * Atomically persist rack & bin layout mutations with optimistic version locking.
 */
export async function saveRackLayout(
  api: InvenTreePluginContext['api'],
  rackPk: number,
  payload: RackLayoutUpdatePayload
): Promise<RackLayoutResponse> {
  try {
    const response = await api.put<unknown>(
      `${API_BASE}/rack/${rackPk}/layout/`,
      payload
    );
    if (!isValidRackLayoutResponse(response.data)) {
      throw new Error('Unexpected response returned when saving rack layout.');
    }
    return response.data;
  } catch (err: unknown) {
    const axiosErr = err as {
      response?: {
        status?: number;
        data?: {
          detail?: string;
          conflicts?: GeometryConflict[];
          current_layout?: RackLayoutResponse;
        };
      };
    };
    const status = axiosErr?.response?.status;
    const data = axiosErr?.response?.data;

    if (status === 409 && data?.current_layout) {
      throw new LayoutVersionConflictError(
        data.detail ?? 'Layout was modified by another user.',
        data.current_layout
      );
    }

    if (status === 400 && Array.isArray(data?.conflicts)) {
      throw new LayoutValidationError(
        data.detail ?? 'Layout failed geometry validation.',
        data.conflicts
      );
    }

    if (data?.detail) {
      throw new Error(data.detail);
    }
    throw err;
  }
}

/** Fetch standard Metro wire-rack presets and configured Quantum 2-bin catalog. */
export async function fetchCatalog(
  api: InvenTreePluginContext['api']
): Promise<CatalogResponse> {
  const response = await api.get<CatalogResponse>(`${API_BASE}/catalog/`);
  return response.data;
}

/** Fetch the Room -> Rack -> Shelf directory for in-plugin navigation. */
export async function fetchRackDirectory(
  api: InvenTreePluginContext['api']
): Promise<RackDirectoryResponse> {
  const response = await api.get<RackDirectoryResponse>(
    `${API_BASE}/racks/directory/`
  );
  if (
    !response.data ||
    typeof response.data !== 'object' ||
    !Array.isArray(response.data.rooms)
  ) {
    return { rooms: [] };
  }
  return response.data;
}

/** Fetch the 2D supply room floorplan & child rack footprints. */
export async function fetchRoomFloorplan(
  api: InvenTreePluginContext['api'],
  roomPk: number
): Promise<RoomFloorplanResponse> {
  const response = await api.get<RoomFloorplanResponse>(
    `${API_BASE}/room/${roomPk}/floorplan/`
  );
  return response.data;
}

/** Persist updated 2D room floorplan coordinates & rotations with optimistic locking. */
export async function saveRoomFloorplan(
  api: InvenTreePluginContext['api'],
  roomPk: number,
  payload: RoomFloorplanUpdatePayload
): Promise<RoomFloorplanResponse> {
  const response = await api.put<RoomFloorplanResponse>(
    `${API_BASE}/room/${roomPk}/floorplan/`,
    payload
  );
  return response.data;
}

/** Search active InvenTree Parts via the native REST API for bin assignment. */
export async function searchParts(
  api: InvenTreePluginContext['api'],
  query: string
): Promise<PartSearchResult[]> {
  const response = await api.get<
    PartSearchResult[] | { results?: PartSearchResult[] }
  >('/api/part/', {
    params: {
      search: query.trim(),
      active: true,
      limit: 20
    }
  });
  const raw = response.data;
  if (Array.isArray(raw)) {
    return raw;
  }
  return Array.isArray(raw?.results) ? raw.results : [];
}

/** Create a child StockLocation under a wire rack using InvenTree's native API. */
export async function createChildBinLocation(
  api: InvenTreePluginContext['api'],
  parentPk: number,
  name: string,
  description: string
): Promise<{ pk: number; name: string }> {
  const response = await api.post<{ pk: number; name: string }>(
    '/api/stock/location/',
    {
      name,
      parent: parentPk,
      description,
      structural: false
    }
  );
  return response.data;
}

/** Delete a child bin StockLocation using InvenTree's native API. */
export async function deleteBinLocation(
  api: InvenTreePluginContext['api'],
  locationPk: number
): Promise<void> {
  await api.delete(`/api/stock/location/${locationPk}/`);
}

/** Convert a RackLayoutResponse draft into a PUT /rack/<pk>/layout/ payload. */
export function toLayoutUpdatePayload(
  layout: RackLayoutResponse
): RackLayoutUpdatePayload {
  if (!layout.dimensions_mm) {
    throw new Error('Cannot save layout without rack dimensions.');
  }
  return {
    layout_version: layout.layout_version,
    rack_code: layout.rack_code || layout.rack_name,
    rack_template_id: layout.rack_template_id,
    fixture_type: layout.fixture_type ?? 'wire_rack',
    view_mode: layout.view_mode ?? 'elevation',
    dimensions_mm: layout.dimensions_mm,
    golden_zone_mm: layout.golden_zone_mm,
    shelves: layout.shelves,
    bins: layout.bins.map((b) => ({
      location_pk: b.location_pk,
      shelf_index: b.shelf_index,
      x_offset_mm: b.x_offset_mm,
      y_offset_mm: b.y_offset_mm ?? 0,
      width_mm: b.width_mm,
      height_mm: b.height_mm,
      depth_mm: b.depth_mm,
      bin_template_id: b.bin_template_id,
      layout_mode: b.layout_mode,
      assigned_part_pk: b.assigned_part ? b.assigned_part.pk : null,
      bin_qty: b.bin_qty,
      mmis_item_number: b.mmis_item_number,
      warehouse_aisle: b.warehouse_aisle,
      clinical_synonyms: b.clinical_synonyms
    }))
  };
}

/** Trigger an empty Bin A replenishment request (or escalate to STAT stockout). */
export async function triggerBin(
  api: InvenTreePluginContext['api'],
  binLocationPk: number,
  options: {
    force_stockout?: boolean;
    source?: 'barcode' | 'ui' | 'offline_queue';
    occurred_at?: string;
  } = {}
): Promise<BinStateActionResponse> {
  const response = await api.post<BinStateActionResponse>(
    `${API_BASE}/bin/${binLocationPk}/trigger/`,
    {
      force_stockout: Boolean(options.force_stockout),
      source: options.source ?? 'ui',
      ...(options.occurred_at ? { occurred_at: options.occurred_at } : {})
    }
  );
  return response.data;
}

/** Lock an open replenishment trigger onto a Central Supply pick cart. */
export async function startPickBin(
  api: InvenTreePluginContext['api'],
  binLocationPk: number
): Promise<BinStateActionResponse> {
  const response = await api.post<BinStateActionResponse>(
    `${API_BASE}/bin/${binLocationPk}/pick/`,
    {}
  );
  return response.data;
}

/** Confirm put-away restock at the ED wire rack, resetting state to STOCKED. */
export async function restockBin(
  api: InvenTreePluginContext['api'],
  binLocationPk: number,
  options: {
    batch_code?: string;
    expiry_date?: string | null;
    quantity_override?: number | null;
  } = {}
): Promise<BinStateActionResponse> {
  const response = await api.post<BinStateActionResponse>(
    `${API_BASE}/bin/${binLocationPk}/restock/`,
    {
      batch_code: options.batch_code ?? '',
      expiry_date: options.expiry_date || null,
      quantity_override: options.quantity_override ?? null
    }
  );
  return response.data;
}

/** Process a single-scan KANBAN:<pk> kiosk barcode payload. */
export async function scanKanbanBarcode(
  api: InvenTreePluginContext['api'],
  barcode: string,
  mode: BarcodeScanMode = 'trigger',
  options: {
    force_stockout?: boolean;
    batch_code?: string;
    expiry_date?: string | null;
    occurred_at?: string;
  } = {}
): Promise<BinStateActionResponse> {
  const response = await api.post<BinStateActionResponse>(
    `${API_BASE}/barcode/scan/`,
    {
      barcode: barcode.trim(),
      mode,
      force_stockout: Boolean(options.force_stockout),
      batch_code: options.batch_code ?? '',
      expiry_date: options.expiry_date || null,
      ...(options.occurred_at ? { occurred_at: options.occurred_at } : {})
    }
  );
  return response.data;
}

/** Fetch the Central Supply open replenishment queue and KPI summary. */
export async function fetchReplenishmentQueue(
  api: InvenTreePluginContext['api'],
  params: {
    unit_pk?: number | null;
    sort?: ReplenishmentSortMode;
    state?: string;
  } = {}
): Promise<ReplenishmentQueueResponse> {
  const query: Record<string, string | number> = {
    sort: params.sort ?? 'pick_route'
  };
  if (params.unit_pk) {
    query.unit_pk = params.unit_pk;
  }
  if (params.state) {
    query.state = params.state;
  }
  const response = await api.get<ReplenishmentQueueResponse>(
    `${API_BASE}/replenishment/queue/`,
    { params: query }
  );
  return response.data;
}

/** Download the replenishment queue CSV via authenticated context.api. */
export async function fetchReplenishmentCsv(
  api: InvenTreePluginContext['api'],
  params: {
    unit_pk?: number | null;
    sort?: ReplenishmentSortMode;
  } = {}
): Promise<string> {
  const query: Record<string, string | number> = {
    format: 'csv',
    sort: params.sort ?? 'pick_route'
  };
  if (params.unit_pk) {
    query.unit_pk = params.unit_pk;
  }
  const response = await api.get<string>(`${API_BASE}/replenishment/export/`, {
    params: query,
    responseType: 'text'
  });
  return typeof response.data === 'string'
    ? response.data
    : String(response.data ?? '');
}

/** Fetch unit-level replenishment velocity & bin right-sizing upsize alerts. */
export async function fetchVelocityAnalytics(
  api: InvenTreePluginContext['api'],
  params: {
    unit_pk?: number | null;
    days?: number;
  } = {}
): Promise<VelocityAnalyticsResponse> {
  const query: Record<string, number> = {
    days: params.days ?? 30
  };
  if (params.unit_pk) {
    query.unit_pk = params.unit_pk;
  }
  const response = await api.get<VelocityAnalyticsResponse>(
    `${API_BASE}/analytics/velocity/`,
    { params: query }
  );
  return response.data;
}

/** Download the ready-to-fill CSV inventory import template (opens in Excel/Sheets). */
export async function fetchImportTemplateCsv(
  api: InvenTreePluginContext['api']
): Promise<string> {
  const response = await api.get<string>(`${API_BASE}/import/template/`, {
    responseType: 'text'
  });
  return typeof response.data === 'string'
    ? response.data
    : String(response.data ?? '');
}

/** Validate (dry_run=true) or commit (dry_run=false) a CSV / Excel .xlsx inventory load-up. */
export async function submitBulkInventoryImport(
  api: InvenTreePluginContext['api'],
  options: {
    file?: File | null;
    csvText?: string;
    dryRun: boolean;
    createMissingParts: boolean;
  }
): Promise<BulkImportResponse> {
  if (options.file) {
    const formData = new FormData();
    formData.append('file', options.file);
    formData.append('dry_run', options.dryRun ? 'true' : 'false');
    formData.append(
      'create_missing_parts',
      options.createMissingParts ? 'true' : 'false'
    );
    const response = await api.post<BulkImportResponse>(
      `${API_BASE}/import/inventory/`,
      formData
    );
    return response.data;
  }

  const response = await api.post<BulkImportResponse>(
    `${API_BASE}/import/inventory/`,
    {
      csv_text: options.csvText ?? '',
      dry_run: options.dryRun,
      create_missing_parts: options.createMissingParts
    }
  );
  return response.data;
}
