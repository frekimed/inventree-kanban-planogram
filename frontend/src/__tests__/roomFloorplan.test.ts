import { describe, expect, it } from 'vitest';
import type {
  RoomFloorplanFixture,
  RoomFloorplanItem
} from '../types/planogram';
import {
  buildDefaultPerimeterWalls,
  buildRoomShapePreset,
  computeRoomCanvasMetrics,
  constrainOrthogonalEndpoint,
  filterRoomItems,
  matchesRoomFixtureSearch,
  rotatedFootprintMm,
  snapRoomCoord,
  snapWallPoint,
  snapWallPointWithEndpoints,
  splitWallSegment,
  validateRoomFixturePlacement,
  wallLengthMm
} from '../utils/roomGeometry';

const SAMPLE_FIXTURES: RoomFloorplanFixture[] = [
  {
    location_pk: 15,
    rack_code: 'MAIN-ED-TRAUMA1-R03',
    rack_name: 'MAIN-ED-TRAUMA1-R03',
    fixture_type: 'wire_rack',
    description: 'Metro 48x18x72',
    x_mm: 200,
    y_mm: 150,
    width_mm: 1219,
    depth_mm: 457,
    height_mm: 1829,
    rotation_deg: 0,
    bin_count: 12,
    open_trigger_count: 3,
    stockout_count: 1,
    searchable_terms: ['MAIN-ED-TRAUMA1-R03', '4x4 gauze', 'MED-0048192']
  },
  {
    location_pk: 16,
    rack_code: 'MAIN-ED-TRAUMA1-R04',
    rack_name: 'MAIN-ED-TRAUMA1-R04',
    fixture_type: 'wire_rack',
    description: 'Metro 60x24x72',
    x_mm: 3800,
    y_mm: 200,
    width_mm: 1524,
    depth_mm: 610,
    height_mm: 1829,
    rotation_deg: 90,
    bin_count: 6,
    open_trigger_count: 2,
    stockout_count: 0,
    searchable_terms: ['MAIN-ED-TRAUMA1-R04', 'nrb mask', 'MED-0081020']
  }
];

describe('2D supply room floorplan geometry', () => {
  it('computes rotated top-down footprints accurately', () => {
    expect(rotatedFootprintMm(1219, 457, 0)).toEqual({
      widthMm: 1219,
      depthMm: 457
    });
    expect(rotatedFootprintMm(1219, 457, 90)).toEqual({
      widthMm: 457,
      depthMm: 1219
    });
    expect(rotatedFootprintMm(1219, 457, 270)).toEqual({
      widthMm: 457,
      depthMm: 1219
    });
  });

  it('computes centered room metrics and snaps coordinates within walls', () => {
    const metrics = computeRoomCanvasMetrics(920, 540, {
      width: 4572,
      depth: 3658
    });
    expect(metrics.scale).toBeGreaterThan(0);
    expect(metrics.roomWidthPx).toBeLessThanOrEqual(920);
    expect(metrics.roomDepthPx).toBeLessThanOrEqual(540);

    expect(snapRoomCoord(240, 1219, 4572, 100)).toBe(200);
    expect(snapRoomCoord(-50, 1219, 4572, 100)).toBe(0);
    expect(snapRoomCoord(4000, 1219, 4572, 100)).toBe(3353);
  });

  it('validates 2D AABB collisions and room bounds including rotated racks', () => {
    const room = { width: 4572, depth: 3658 };

    // Valid position
    expect(
      validateRoomFixturePlacement(SAMPLE_FIXTURES[0], SAMPLE_FIXTURES, room)
        .valid
    ).toBe(true);

    // Overlapping R04 (at x=3800..4410, y=200..1724)
    const overlap = validateRoomFixturePlacement(
      { ...SAMPLE_FIXTURES[0], x_mm: 3000, y_mm: 300 },
      SAMPLE_FIXTURES,
      room
    );
    expect(overlap.valid).toBe(false);
    expect(overlap.message).toContain('MAIN-ED-TRAUMA1-R04');

    // Out of bounds
    const oob = validateRoomFixturePlacement(
      { ...SAMPLE_FIXTURES[1], x_mm: 4100 },
      SAMPLE_FIXTURES,
      room
    );
    expect(oob.valid).toBe(false);
  });

  it('matches room-wide item search across rack searchable terms', () => {
    expect(matchesRoomFixtureSearch(SAMPLE_FIXTURES[0], '4x4 gauze')).toBe(
      true
    );
    expect(matchesRoomFixtureSearch(SAMPLE_FIXTURES[1], '4x4 gauze')).toBe(
      false
    );
    expect(matchesRoomFixtureSearch(SAMPLE_FIXTURES[1], 'NRB MASK')).toBe(true);
  });

  it('snaps drawn wall endpoints, constrains orthogonal walls, builds perimeter walls, and filters live room items', () => {
    const room = { width: 4572, depth: 3658 };
    expect(snapWallPoint(242, -30, room, 100)).toEqual({ x_mm: 200, y_mm: 0 });
    expect(snapWallPoint(5000, 4000, room, 100)).toEqual({
      x_mm: 4572,
      y_mm: 3658
    });

    const orthoH = constrainOrthogonalEndpoint(
      { x_mm: 200, y_mm: 300 },
      { x_mm: 1800, y_mm: 420 },
      false
    );
    expect(orthoH).toEqual({ x_mm: 1800, y_mm: 300 });
    expect(
      wallLengthMm({
        x1_mm: 200,
        y1_mm: 300,
        x2_mm: orthoH.x_mm,
        y2_mm: orthoH.y_mm
      })
    ).toBe(1600);

    const walls = buildDefaultPerimeterWalls(room, 'south', 1800, 914);
    expect(walls.length).toBeGreaterThanOrEqual(5);
    expect(walls.some((w) => w.kind === 'doorway')).toBe(true);

    const sampleItems: RoomFloorplanItem[] = [
      {
        bin_location_pk: 101,
        bin_name: 'MAIN-ED-TRAUMA1-R03-S2-B01',
        rack_pk: 15,
        rack_code: 'MAIN-ED-TRAUMA1-R03',
        shelf_index: 2,
        shelf_label: 'S2 (Eye)',
        part_pk: 412,
        part_name: 'Gauze Sponge 4x4 Sterile',
        part_ipn: 'MED-0048192',
        mmis_item_number: 'MED-0048192',
        clinical_synonyms: ['4x4 gauze', 'sterile sponge'],
        kanban_state: 'TRIGGERED',
        bin_qty: 25
      },
      {
        bin_location_pk: 201,
        bin_name: 'MAIN-ED-TRAUMA1-R04-S2-B01',
        rack_pk: 16,
        rack_code: 'MAIN-ED-TRAUMA1-R04',
        shelf_index: 2,
        shelf_label: 'S2 (Eye)',
        part_pk: 501,
        part_name: 'Non-Rebreather Oxygen Mask Adult',
        part_ipn: 'MED-0081020',
        mmis_item_number: 'MED-0081020',
        clinical_synonyms: ['nrb mask'],
        kanban_state: 'STOCKED',
        bin_qty: 10
      }
    ];

    const matches = filterRoomItems(sampleItems, 'nrb mask');
    expect(matches).toHaveLength(1);
    expect(matches[0].item.rack_pk).toBe(16);
    expect(matches[0].matchedSynonym).toBe('nrb mask');
  });

  it('magnetically snaps to existing wall endpoints, splits walls, and builds L-Shape / Alcove room presets', () => {
    const room = { width: 4572, depth: 3658 };
    const lShapeWalls = buildRoomShapePreset('l_shape', room);
    expect(lShapeWalls.length).toBe(8);
    expect(lShapeWalls.some((w) => w.kind === 'doorway')).toBe(true);

    const alcoveWalls = buildRoomShapePreset('alcove', room);
    expect(alcoveWalls.length).toBe(10);

    // Magnetic snap locks onto an existing wall corner within 140mm even off-grid
    const cornerSnap = snapWallPointWithEndpoints(
      4520,
      3610,
      room,
      100,
      lShapeWalls
    );
    expect(cornerSnap).toEqual({
      x_mm: 4572,
      y_mm: 3658,
      snappedToVertex: true
    });

    // Splitting a straight wall produces two connected segments at its midpoint
    const [segA, segB] = splitWallSegment(
      {
        id: 'wall-n',
        x1_mm: 0,
        y1_mm: 0,
        x2_mm: 4000,
        y2_mm: 0,
        thickness_mm: 120,
        kind: 'wall',
        label: ''
      },
      100
    );
    expect(segA.x2_mm).toBe(2000);
    expect(segB.x1_mm).toBe(2000);
    expect(segA.y2_mm).toBe(0);
    expect(segB.y1_mm).toBe(0);
  });
});
