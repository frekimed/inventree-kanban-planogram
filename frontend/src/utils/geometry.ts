import type {
  DisplayUnit,
  KanbanBinLayout,
  LayoutMode,
  RackDimensionsMm,
  ShelfSpec
} from '../types/planogram';

export const DEFAULT_CANVAS_PADDING_PX = 56;
export const MM_PER_INCH = 25.4;

export interface CanvasMetrics {
  scale: number;
  paddingLeft: number;
  paddingRight: number;
  paddingTop: number;
  paddingBottom: number;
  rackLeftPx: number;
  rackTopPx: number;
  rackWidthPx: number;
  rackHeightPx: number;
}

export interface PlacementValidationResult {
  valid: boolean;
  code?:
    | 'invalid_shelf'
    | 'out_of_bounds'
    | 'height_exceeded'
    | 'depth_exceeded'
    | 'overlap';
  message?: string;
  collidingBinPks?: number[];
}

/**
 * Return [effectiveWidthMm, requiredDepthMm] matching backend services/geometry.py.
 */
export function effectiveFootprintMm(
  widthMm: number,
  depthMm: number,
  layoutMode: LayoutMode
): { effectiveWidthMm: number; requiredDepthMm: number } {
  if (layoutMode === 'front_back_2bin') {
    return { effectiveWidthMm: widthMm, requiredDepthMm: depthMm * 2 };
  }
  if (layoutMode === 'side_by_side_2bin') {
    return { effectiveWidthMm: widthMm * 2, requiredDepthMm: depthMm };
  }
  return { effectiveWidthMm: widthMm, requiredDepthMm: depthMm };
}

/**
 * Compute uniform mm-to-px scale factor s so the full Metro wire rack fits
 * cleanly inside the viewport with room for elevation ruler and shelf labels.
 */
export function computeScaleFactor(
  viewportWidthPx: number,
  viewportHeightPx: number,
  rack: RackDimensionsMm,
  paddingPx: number = DEFAULT_CANVAS_PADDING_PX,
  extraRightPx: number = 96
): number {
  const usableW = Math.max(100, viewportWidthPx - paddingPx * 2 - extraRightPx);
  const usableH = Math.max(100, viewportHeightPx - paddingPx * 2);
  return Math.min(usableW / rack.width, usableH / rack.height);
}

/**
 * Compute centered Metro rack pixel geometry for a Konva Stage viewport.
 */
export function computeCanvasMetrics(
  viewportWidthPx: number,
  viewportHeightPx: number,
  rack: RackDimensionsMm,
  paddingPx: number = DEFAULT_CANVAS_PADDING_PX
): CanvasMetrics {
  const paddingLeft = paddingPx + 18; // Room for elevation ruler labels
  const paddingRight = paddingPx + 84; // Room for S1..S5 shelf labels
  const paddingTop = paddingPx * 0.7;
  const paddingBottom = paddingPx * 0.7;

  const usableW = Math.max(120, viewportWidthPx - paddingLeft - paddingRight);
  const usableH = Math.max(120, viewportHeightPx - paddingTop - paddingBottom);
  const scale = Math.min(usableW / rack.width, usableH / rack.height);

  const rackWidthPx = rack.width * scale;
  const rackHeightPx = rack.height * scale;
  const extraHorizontal = Math.max(0, usableW - rackWidthPx);
  const rackLeftPx = paddingLeft + extraHorizontal / 2;
  const rackTopPx = paddingTop;

  return {
    scale,
    paddingLeft,
    paddingRight,
    paddingTop,
    paddingBottom,
    rackLeftPx,
    rackTopPx,
    rackWidthPx,
    rackHeightPx
  };
}

/** Map horizontal mm offset to Konva X pixel coordinate. */
export function mmToXPx(
  xMm: number,
  scale: number,
  originXPx: number = DEFAULT_CANVAS_PADDING_PX
): number {
  return originXPx + xMm * scale;
}

/** Map Konva X pixel coordinate back to millimeter offset. */
export function xPxToMm(
  xPx: number,
  scale: number,
  originXPx: number = DEFAULT_CANVAS_PADDING_PX
): number {
  if (scale <= 0) {
    return 0;
  }
  return (xPx - originXPx) / scale;
}

/** Map bottom-up shelf elevation (mm) to top-down Konva Y pixel coordinate. */
export function elevationToShelfYPx(
  elevationMm: number,
  rackHeightMm: number,
  scale: number,
  originYPx: number = DEFAULT_CANVAS_PADDING_PX
): number {
  return originYPx + (rackHeightMm - elevationMm) * scale;
}

/** Map Konva Y pixel coordinate back to bottom-up millimeter elevation. */
export function yPxToElevationMm(
  yPx: number,
  rackHeightMm: number,
  scale: number,
  originYPx: number = DEFAULT_CANVAS_PADDING_PX
): number {
  if (scale <= 0) {
    return 0;
  }
  return rackHeightMm - (yPx - originYPx) / scale;
}

/** Map bin height sitting on a shelf to its top-left Konva Y pixel coordinate. */
export function binTopYPx(
  shelfYPx: number,
  binHeightMm: number,
  scale: number
): number {
  return shelfYPx - binHeightMm * scale;
}

/** Snap horizontal mm offset to grid and clamp within rack width bounds. */
export function snapXToGrid(
  xMm: number,
  effectiveWidthMm: number,
  rackWidthMm: number,
  gridMm: number = 10
): number {
  const safeGrid = Math.max(1, Math.round(gridMm));
  const maxX = Math.max(0, rackWidthMm - effectiveWidthMm);
  const snapped = Math.round(xMm / safeGrid) * safeGrid;
  return Math.max(0, Math.min(snapped, maxX));
}

/** Find the shelf whose elevation is closest to a given bottom-up elevation in mm. */
export function findNearestShelf(
  elevationMm: number,
  shelves: ShelfSpec[]
): ShelfSpec | null {
  if (shelves.length === 0) {
    return null;
  }
  let closest = shelves[0];
  let bestDist = Math.abs(shelves[0].elevation_mm - elevationMm);
  for (let i = 1; i < shelves.length; i += 1) {
    const dist = Math.abs(shelves[i].elevation_mm - elevationMm);
    if (dist < bestDist) {
      bestDist = dist;
      closest = shelves[i];
    }
  }
  return closest;
}

/** Check whether two horizontal spans [xA, xA + wA) and [xB, xB + wB) overlap. */
export function spansOverlap(
  xA: number,
  wA: number,
  xB: number,
  wB: number
): boolean {
  return xA < xB + wB && xB < xA + wA;
}

/**
 * Validate a single candidate bin placement against rack bounds, shelf clearance,
 * 2-bin depth rules, and sibling bins on the same shelf (mirrors backend geometry.py).
 */
export function validateBinPlacement(
  candidate: Pick<
    KanbanBinLayout,
    | 'location_pk'
    | 'shelf_index'
    | 'x_offset_mm'
    | 'width_mm'
    | 'height_mm'
    | 'depth_mm'
    | 'layout_mode'
  >,
  allBins: KanbanBinLayout[],
  rack: RackDimensionsMm,
  shelves: ShelfSpec[]
): PlacementValidationResult {
  const shelf = shelves.find((s) => s.index === candidate.shelf_index);
  if (!shelf) {
    return {
      valid: false,
      code: 'invalid_shelf',
      message: `Shelf ${candidate.shelf_index} does not exist on this rack.`
    };
  }

  const { effectiveWidthMm, requiredDepthMm } = effectiveFootprintMm(
    candidate.width_mm,
    candidate.depth_mm,
    candidate.layout_mode
  );

  if (
    candidate.x_offset_mm < 0 ||
    candidate.x_offset_mm + effectiveWidthMm > rack.width
  ) {
    return {
      valid: false,
      code: 'out_of_bounds',
      message: `Bin exceeds rack width (${rack.width} mm).`
    };
  }

  if (candidate.height_mm > shelf.clearance_mm) {
    return {
      valid: false,
      code: 'height_exceeded',
      message: `Bin height (${candidate.height_mm} mm) exceeds ${shelf.label} clearance (${shelf.clearance_mm} mm).`
    };
  }

  if (requiredDepthMm > rack.depth) {
    const hint =
      candidate.layout_mode === 'front_back_2bin'
        ? ' Switch to Side-by-Side 2-Bin or Divided Single Bin.'
        : '';
    return {
      valid: false,
      code: 'depth_exceeded',
      message: `Requires ${requiredDepthMm} mm shelf depth (rack is ${rack.depth} mm).${hint}`
    };
  }

  const colliding = allBins.filter((other) => {
    if (other.location_pk === candidate.location_pk) {
      return false;
    }
    if (other.shelf_index !== candidate.shelf_index) {
      return false;
    }
    const otherWidth = effectiveFootprintMm(
      other.width_mm,
      other.depth_mm,
      other.layout_mode
    ).effectiveWidthMm;
    return spansOverlap(
      candidate.x_offset_mm,
      effectiveWidthMm,
      other.x_offset_mm,
      otherWidth
    );
  });

  if (colliding.length > 0) {
    const names = colliding
      .map((c) => c.assigned_part?.name ?? c.name)
      .join(', ');
    return {
      valid: false,
      code: 'overlap',
      message: `Overlaps with ${names}`,
      collidingBinPks: colliding.map((c) => c.location_pk)
    };
  }

  return { valid: true };
}

/**
 * Find the first valid (shelf_index, x_offset_mm) slot for a new bin template.
 * Mirrors backend services/geometry.py find_first_open_slot.
 */
export function findFirstOpenSlot(
  rack: RackDimensionsMm,
  shelves: ShelfSpec[],
  existingBins: KanbanBinLayout[],
  widthMm: number,
  heightMm: number,
  depthMm: number,
  layoutMode: LayoutMode,
  gridMm: number = 10
): { shelfIndex: number; xOffsetMm: number } | null {
  const { effectiveWidthMm, requiredDepthMm } = effectiveFootprintMm(
    widthMm,
    depthMm,
    layoutMode
  );
  if (requiredDepthMm > rack.depth || effectiveWidthMm > rack.width) {
    return null;
  }

  const safeGrid = Math.max(1, Math.round(gridMm));
  const sortedShelves = [...shelves].sort((a, b) => a.index - b.index);

  for (const shelf of sortedShelves) {
    if (heightMm > shelf.clearance_mm) {
      continue;
    }
    const occupied = existingBins
      .filter((b) => b.shelf_index === shelf.index)
      .map((b) => {
        const effW = effectiveFootprintMm(
          b.width_mm,
          b.depth_mm,
          b.layout_mode
        ).effectiveWidthMm;
        return { start: b.x_offset_mm, end: b.x_offset_mm + effW };
      })
      .sort((a, b) => a.start - b.start);

    let candidate = 0;
    while (candidate + effectiveWidthMm <= rack.width) {
      let collided = false;
      for (const occ of occupied) {
        if (candidate < occ.end && occ.start < candidate + effectiveWidthMm) {
          candidate = Math.ceil(occ.end / safeGrid) * safeGrid;
          collided = true;
          break;
        }
      }
      if (!collided) {
        return { shelfIndex: shelf.index, xOffsetMm: candidate };
      }
    }
  }

  return null;
}

/** Format millimeter dimension for either US hospital inches or metric mm. */
export function formatDimension(mm: number, unit: DisplayUnit): string {
  if (unit === 'in') {
    const inches = mm / MM_PER_INCH;
    const rounded = Math.round(inches * 10) / 10;
    return `${Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1)}"`;
  }
  return `${Math.round(mm)} mm`;
}

/** Format human-readable label for a 2-bin layout mode. */
export function formatLayoutMode(mode: LayoutMode): string {
  switch (mode) {
    case 'front_back_2bin':
      return 'Front / Back 2-Bin';
    case 'side_by_side_2bin':
      return 'Side-by-Side 2-Bin';
    case 'divided_single_bin':
      return 'Divided Single Bin';
  }
}

/** Case-insensitive item finder matching Part name, IPN, MMIS #, bin name, or synonyms. */
export function matchesBinSearch(bin: KanbanBinLayout, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }

  const haystacks: string[] = [
    bin.name,
    bin.bin_template_id,
    bin.mmis_item_number,
    bin.warehouse_aisle,
    ...bin.clinical_synonyms
  ];

  if (bin.assigned_part) {
    haystacks.push(bin.assigned_part.name);
    if (bin.assigned_part.IPN) {
      haystacks.push(bin.assigned_part.IPN);
    }
  }

  return haystacks.some((value) => value.toLowerCase().includes(needle));
}
