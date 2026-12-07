import type {
  DoorWall,
  RoomDimensionsMm,
  RoomFloorplanFixture,
  RoomFloorplanItem,
  RoomWallSegment,
  RotationDeg
} from '../types/planogram';

export interface RoomCanvasMetrics {
  scale: number;
  roomLeftPx: number;
  roomTopPx: number;
  roomWidthPx: number;
  roomDepthPx: number;
}

export interface RoomPlacementResult {
  valid: boolean;
  message?: string;
}

/** Compute top-down (width, depth) footprint after a 90-degree rotation. */
export function rotatedFootprintMm(
  widthMm: number,
  depthMm: number,
  rotationDeg: RotationDeg
): { widthMm: number; depthMm: number } {
  if (rotationDeg === 90 || rotationDeg === 270) {
    return { widthMm: depthMm, depthMm: widthMm };
  }
  return { widthMm, depthMm };
}

/** Compute centered Konva canvas metrics for a 2D supply room floorplan. */
export function computeRoomCanvasMetrics(
  viewportWidthPx: number,
  viewportHeightPx: number,
  room: RoomDimensionsMm,
  paddingPx: number = 48
): RoomCanvasMetrics {
  const usableW = Math.max(160, viewportWidthPx - paddingPx * 2);
  const usableH = Math.max(160, viewportHeightPx - paddingPx * 2);
  const scale = Math.min(usableW / room.width, usableH / room.depth);

  const roomWidthPx = room.width * scale;
  const roomDepthPx = room.depth * scale;
  const roomLeftPx = paddingPx + Math.max(0, (usableW - roomWidthPx) / 2);
  const roomTopPx = paddingPx + Math.max(0, (usableH - roomDepthPx) / 2);

  return {
    scale,
    roomLeftPx,
    roomTopPx,
    roomWidthPx,
    roomDepthPx
  };
}

/** Snap a 1D coordinate to gridMm and clamp inside [0, maxSpan - footprint]. */
export function snapRoomCoord(
  rawMm: number,
  footprintMm: number,
  roomSpanMm: number,
  gridMm: number = 100
): number {
  const safeGrid = Math.max(10, Math.round(gridMm));
  const maxPos = Math.max(0, roomSpanMm - footprintMm);
  const snapped = Math.round(rawMm / safeGrid) * safeGrid;
  return Math.max(0, Math.min(snapped, maxPos));
}

/** Validate 2D room bounds and pairwise AABB collisions (mirrors backend room_geometry.py). */
export function validateRoomFixturePlacement(
  candidate: Pick<
    RoomFloorplanFixture,
    'location_pk' | 'x_mm' | 'y_mm' | 'width_mm' | 'depth_mm' | 'rotation_deg'
  >,
  allFixtures: RoomFloorplanFixture[],
  room: RoomDimensionsMm
): RoomPlacementResult {
  const foot = rotatedFootprintMm(
    candidate.width_mm,
    candidate.depth_mm,
    candidate.rotation_deg
  );

  if (
    candidate.x_mm < 0 ||
    candidate.y_mm < 0 ||
    candidate.x_mm + foot.widthMm > room.width ||
    candidate.y_mm + foot.depthMm > room.depth
  ) {
    return {
      valid: false,
      message: 'Rack exceeds room wall boundaries.'
    };
  }

  for (const other of allFixtures) {
    if (other.location_pk === candidate.location_pk) {
      continue;
    }
    const otherFoot = rotatedFootprintMm(
      other.width_mm,
      other.depth_mm,
      other.rotation_deg
    );
    const overlapX =
      candidate.x_mm < other.x_mm + otherFoot.widthMm &&
      other.x_mm < candidate.x_mm + foot.widthMm;
    const overlapY =
      candidate.y_mm < other.y_mm + otherFoot.depthMm &&
      other.y_mm < candidate.y_mm + foot.depthMm;

    if (overlapX && overlapY) {
      return {
        valid: false,
        message: `Overlaps with ${other.rack_code}`
      };
    }
  }

  return { valid: true };
}

/** Match Room-Wide Item Finder query against a rack's indexed supply terms. */
export function matchesRoomFixtureSearch(
  fixture: RoomFloorplanFixture,
  query: string
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return fixture.searchable_terms.some((term) =>
    term.toLowerCase().includes(needle)
  );
}

/** Snap a 2D wall endpoint in mm to the room grid and clamp inside room canvas bounds. */
export function snapWallPoint(
  rawXMm: number,
  rawYMm: number,
  room: RoomDimensionsMm,
  gridMm: number = 100
): { x_mm: number; y_mm: number } {
  const safeGrid = Math.max(10, Math.round(gridMm));
  const snapX = Math.round(rawXMm / safeGrid) * safeGrid;
  const snapY = Math.round(rawYMm / safeGrid) * safeGrid;
  return {
    x_mm: Math.max(0, Math.min(snapX, room.width)),
    y_mm: Math.max(0, Math.min(snapY, room.depth))
  };
}

export interface SnappedWallPoint {
  x_mm: number;
  y_mm: number;
  snappedToVertex: boolean;
}

/**
 * Magnetically snap a pointer coordinate to the nearest existing wall endpoint
 * or room corner within snapRadiusMm; falls back to grid snapping.
 */
export function snapWallPointWithEndpoints(
  rawXMm: number,
  rawYMm: number,
  room: RoomDimensionsMm,
  gridMm: number,
  existingWalls: RoomWallSegment[],
  options?: { excludeWallId?: string; snapRadiusMm?: number }
): SnappedWallPoint {
  const snapRadius = options?.snapRadiusMm ?? Math.max(140, gridMm * 1.4);
  const candidates: Array<{ x_mm: number; y_mm: number }> = [
    { x_mm: 0, y_mm: 0 },
    { x_mm: room.width, y_mm: 0 },
    { x_mm: room.width, y_mm: room.depth },
    { x_mm: 0, y_mm: room.depth }
  ];

  for (const wall of existingWalls) {
    if (options?.excludeWallId && wall.id === options.excludeWallId) {
      continue;
    }
    candidates.push({ x_mm: wall.x1_mm, y_mm: wall.y1_mm });
    candidates.push({ x_mm: wall.x2_mm, y_mm: wall.y2_mm });
  }

  let best: { x_mm: number; y_mm: number } | null = null;
  let bestDist = snapRadius;
  for (const pt of candidates) {
    const dist = Math.hypot(rawXMm - pt.x_mm, rawYMm - pt.y_mm);
    if (dist <= bestDist) {
      bestDist = dist;
      best = pt;
    }
  }

  if (best) {
    return { x_mm: best.x_mm, y_mm: best.y_mm, snappedToVertex: true };
  }

  const gridPt = snapWallPoint(rawXMm, rawYMm, room, gridMm);
  return { ...gridPt, snappedToVertex: false };
}

/** Split an existing wall segment cleanly at its midpoint into two connected segments. */
export function splitWallSegment(
  wall: RoomWallSegment,
  gridMm: number = 100
): [RoomWallSegment, RoomWallSegment] {
  const rawMidX = (wall.x1_mm + wall.x2_mm) / 2;
  const rawMidY = (wall.y1_mm + wall.y2_mm) / 2;
  const safeGrid = Math.max(10, Math.round(gridMm));
  const midX =
    wall.x1_mm === wall.x2_mm
      ? wall.x1_mm
      : Math.round(rawMidX / safeGrid) * safeGrid;
  const midY =
    wall.y1_mm === wall.y2_mm
      ? wall.y1_mm
      : Math.round(rawMidY / safeGrid) * safeGrid;

  const stamp = Date.now();
  return [
    {
      ...wall,
      id: `${wall.id}-a-${stamp}`,
      x2_mm: midX,
      y2_mm: midY
    },
    {
      ...wall,
      id: `${wall.id}-b-${stamp}`,
      x1_mm: midX,
      y1_mm: midY
    }
  ];
}

export type RoomShapePreset = 'rectangle' | 'l_shape' | 'alcove';

/** Build starter architectural wall layouts for regular or irregular supply rooms. */
export function buildRoomShapePreset(
  preset: RoomShapePreset,
  room: RoomDimensionsMm,
  doorWidthMm: number = 914
): RoomWallSegment[] {
  const w = Math.max(1200, Math.round(room.width));
  const d = Math.max(1200, Math.round(room.depth));
  const dw = Math.max(
    600,
    Math.min(Math.round(doorWidthMm), Math.round(w * 0.3))
  );

  if (preset === 'rectangle') {
    return buildDefaultPerimeterWalls(
      room,
      'south',
      Math.round((w - dw) / 2),
      dw
    );
  }

  if (preset === 'l_shape') {
    // Cut out the top-right quadrant (inner corner at 60% W, 40% D)
    const cutX = Math.round((w * 0.6) / 100) * 100;
    const cutY = Math.round((d * 0.4) / 100) * 100;
    const doorStart = Math.max(200, Math.round((w - dw) / 2));
    const doorEnd = Math.min(w - 200, doorStart + dw);
    return [
      {
        id: 'wall-n',
        x1_mm: 0,
        y1_mm: 0,
        x2_mm: cutX,
        y2_mm: 0,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'wall-cut-v',
        x1_mm: cutX,
        y1_mm: 0,
        x2_mm: cutX,
        y2_mm: cutY,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'wall-cut-h',
        x1_mm: cutX,
        y1_mm: cutY,
        x2_mm: w,
        y2_mm: cutY,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'wall-e',
        x1_mm: w,
        y1_mm: cutY,
        x2_mm: w,
        y2_mm: d,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'wall-s-a',
        x1_mm: 0,
        y1_mm: d,
        x2_mm: doorStart,
        y2_mm: d,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'door-s',
        x1_mm: doorStart,
        y1_mm: d,
        x2_mm: doorEnd,
        y2_mm: d,
        thickness_mm: 120,
        kind: 'doorway',
        label: 'Entry Door'
      },
      {
        id: 'wall-s-b',
        x1_mm: doorEnd,
        y1_mm: d,
        x2_mm: w,
        y2_mm: d,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      {
        id: 'wall-w',
        x1_mm: 0,
        y1_mm: 0,
        x2_mm: 0,
        y2_mm: d,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      }
    ];
  }

  // 'alcove': Recessed center bay along the North wall
  const leftX = Math.round((w * 0.25) / 100) * 100;
  const rightX = Math.round((w * 0.75) / 100) * 100;
  const recessY = Math.round((d * 0.25) / 100) * 100;
  const doorStart = Math.max(200, Math.round((w - dw) / 2));
  const doorEnd = Math.min(w - 200, doorStart + dw);
  return [
    {
      id: 'wall-n-l',
      x1_mm: 0,
      y1_mm: recessY,
      x2_mm: leftX,
      y2_mm: recessY,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-alc-l',
      x1_mm: leftX,
      y1_mm: recessY,
      x2_mm: leftX,
      y2_mm: 0,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-alc-top',
      x1_mm: leftX,
      y1_mm: 0,
      x2_mm: rightX,
      y2_mm: 0,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-alc-r',
      x1_mm: rightX,
      y1_mm: 0,
      x2_mm: rightX,
      y2_mm: recessY,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-n-r',
      x1_mm: rightX,
      y1_mm: recessY,
      x2_mm: w,
      y2_mm: recessY,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-e',
      x1_mm: w,
      y1_mm: recessY,
      x2_mm: w,
      y2_mm: d,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-s-a',
      x1_mm: 0,
      y1_mm: d,
      x2_mm: doorStart,
      y2_mm: d,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'door-s',
      x1_mm: doorStart,
      y1_mm: d,
      x2_mm: doorEnd,
      y2_mm: d,
      thickness_mm: 120,
      kind: 'doorway',
      label: 'Entry Door'
    },
    {
      id: 'wall-s-b',
      x1_mm: doorEnd,
      y1_mm: d,
      x2_mm: w,
      y2_mm: d,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    },
    {
      id: 'wall-w',
      x1_mm: 0,
      y1_mm: recessY,
      x2_mm: 0,
      y2_mm: d,
      thickness_mm: 120,
      kind: 'wall',
      label: ''
    }
  ];
}

/** Snap drawn wall segment to clean 90-deg horizontal/vertical orientation unless freeAngle is enabled. */
export function constrainOrthogonalEndpoint(
  start: { x_mm: number; y_mm: number },
  current: { x_mm: number; y_mm: number },
  freeAngle: boolean = false
): { x_mm: number; y_mm: number } {
  if (freeAngle) {
    return current;
  }
  const dx = Math.abs(current.x_mm - start.x_mm);
  const dy = Math.abs(current.y_mm - start.y_mm);
  if (dx >= dy) {
    return { x_mm: current.x_mm, y_mm: start.y_mm };
  }
  return { x_mm: start.x_mm, y_mm: current.y_mm };
}

/** Euclidean length of a drawn wall segment in millimeters. */
export function wallLengthMm(
  wall: Pick<RoomWallSegment, 'x1_mm' | 'y1_mm' | 'x2_mm' | 'y2_mm'>
): number {
  const dx = wall.x2_mm - wall.x1_mm;
  const dy = wall.y2_mm - wall.y1_mm;
  return Math.round(Math.hypot(dx, dy));
}

/** Generate editable 4-wall room perimeter segments with an entry doorway opening. */
export function buildDefaultPerimeterWalls(
  room: RoomDimensionsMm,
  doorWall: DoorWall = 'south',
  doorOffsetMm: number = 1800,
  doorWidthMm: number = 914
): RoomWallSegment[] {
  const w = Math.max(600, Math.round(room.width));
  const d = Math.max(600, Math.round(room.depth));
  const dw = Math.max(
    300,
    Math.min(Math.round(doorWidthMm), Math.min(w, d) - 200)
  );
  const segments: RoomWallSegment[] = [];

  const splitEdge = (
    prefix: DoorWall,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    hasDoor: boolean
  ) => {
    if (!hasDoor) {
      segments.push({
        id: `wall-${prefix}`,
        x1_mm: x1,
        y1_mm: y1,
        x2_mm: x2,
        y2_mm: y2,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      });
      return;
    }

    const horizontal = y1 === y2;
    const span = horizontal ? Math.abs(x2 - x1) : Math.abs(y2 - y1);
    const offset = Math.max(
      100,
      Math.min(Math.round(doorOffsetMm), Math.max(100, span - dw - 100))
    );
    const end = Math.min(span, offset + dw);

    if (horizontal) {
      if (offset > 0) {
        segments.push({
          id: `wall-${prefix}-a`,
          x1_mm: 0,
          y1_mm: y1,
          x2_mm: offset,
          y2_mm: y2,
          thickness_mm: 120,
          kind: 'wall',
          label: ''
        });
      }
      segments.push({
        id: `door-${prefix}`,
        x1_mm: offset,
        y1_mm: y1,
        x2_mm: end,
        y2_mm: y2,
        thickness_mm: 120,
        kind: 'doorway',
        label: 'Entry Door'
      });
      if (end < w) {
        segments.push({
          id: `wall-${prefix}-b`,
          x1_mm: end,
          y1_mm: y1,
          x2_mm: w,
          y2_mm: y2,
          thickness_mm: 120,
          kind: 'wall',
          label: ''
        });
      }
    } else {
      if (offset > 0) {
        segments.push({
          id: `wall-${prefix}-a`,
          x1_mm: x1,
          y1_mm: 0,
          x2_mm: x2,
          y2_mm: offset,
          thickness_mm: 120,
          kind: 'wall',
          label: ''
        });
      }
      segments.push({
        id: `door-${prefix}`,
        x1_mm: x1,
        y1_mm: offset,
        x2_mm: x2,
        y2_mm: end,
        thickness_mm: 120,
        kind: 'doorway',
        label: 'Entry Door'
      });
      if (end < d) {
        segments.push({
          id: `wall-${prefix}-b`,
          x1_mm: x1,
          y1_mm: end,
          x2_mm: x2,
          y2_mm: d,
          thickness_mm: 120,
          kind: 'wall',
          label: ''
        });
      }
    }
  };

  splitEdge('north', 0, 0, w, 0, doorWall === 'north');
  splitEdge('east', w, 0, w, d, doorWall === 'east');
  splitEdge('south', 0, d, w, d, doorWall === 'south');
  splitEdge('west', 0, 0, 0, d, doorWall === 'west');
  return segments;
}

export interface RoomItemSearchMatch {
  item: RoomFloorplanItem;
  matchedSynonym: string | null;
}

/** Live-filter room supply items by part name, IPN, MMIS #, clinical synonym, bin, or rack. */
export function filterRoomItems(
  items: RoomFloorplanItem[],
  query: string
): RoomItemSearchMatch[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return items.map((item) => ({ item, matchedSynonym: null }));
  }

  const results: RoomItemSearchMatch[] = [];
  for (const item of items) {
    const matchedSynonym =
      item.clinical_synonyms.find((syn) =>
        syn.toLowerCase().includes(needle)
      ) ?? null;

    const directHit =
      item.part_name.toLowerCase().includes(needle) ||
      item.part_ipn.toLowerCase().includes(needle) ||
      item.mmis_item_number.toLowerCase().includes(needle) ||
      item.bin_name.toLowerCase().includes(needle) ||
      item.rack_code.toLowerCase().includes(needle) ||
      item.shelf_label.toLowerCase().includes(needle);

    if (directHit || matchedSynonym !== null) {
      results.push({ item, matchedSynonym });
    }
  }
  return results;
}
