import { describe, expect, it } from 'vitest';
import type { KanbanBinLayout, ShelfSpec } from '../types/planogram';
import {
  binTopYPx,
  computeScaleFactor,
  effectiveFootprintMm,
  elevationToShelfYPx,
  findFirstOpenSlot,
  findNearestShelf,
  formatDimension,
  matchesBinSearch,
  mmToXPx,
  snapXToGrid,
  spansOverlap,
  validateBinPlacement,
  xPxToMm,
  yPxToElevationMm
} from '../utils/geometry';

const SAMPLE_SHELVES: ShelfSpec[] = [
  { index: 1, label: 'S1 (Top)', elevation_mm: 1650, clearance_mm: 300 },
  { index: 2, label: 'S2 (Eye)', elevation_mm: 1300, clearance_mm: 320 },
  { index: 3, label: 'S3 (Waist)', elevation_mm: 950, clearance_mm: 320 }
];

const SAMPLE_BIN: KanbanBinLayout = {
  location_pk: 101,
  name: 'MAIN-ED-TRAUMA1-R03-S2-B01',
  barcode_payload: 'KANBAN:101',
  shelf_index: 2,
  x_offset_mm: 20,
  width_mm: 168,
  height_mm: 102,
  depth_mm: 454,
  effective_width_mm: 168,
  required_depth_mm: 454,
  bin_template_id: 'QUANTUM-QSB105',
  layout_mode: 'divided_single_bin',
  assigned_part: {
    pk: 412,
    name: 'Gauze Sponge 4x4 Sterile',
    IPN: 'MED-0048192',
    thumbnail: null
  },
  bin_qty: 25,
  kanban_state: 'TRIGGERED',
  state_updated_at: '2026-11-27T14:22:10Z',
  state_updated_by: 'nurse_jdoe',
  mmis_item_number: 'MED-0048192',
  warehouse_aisle: 'CS-A04-S2',
  clinical_synonyms: ['4x4 gauze', 'sterile sponge']
};

describe('frontend geometry math', () => {
  it('computes uniform mm-to-px scale factor for Metro 48x18x72 rack', () => {
    const scale = computeScaleFactor(
      900,
      700,
      { width: 1219, depth: 457, height: 1829 },
      48,
      0
    );
    expect(scale).toBeCloseTo((700 - 96) / 1829, 5);
  });

  it('maps X offsets and bottom-up shelf elevations bidirectionally', () => {
    const scale = 0.5;
    const pad = 48;
    const xPx = mmToXPx(200, scale, pad);
    expect(xPx).toBe(148);
    expect(xPxToMm(xPx, scale, pad)).toBeCloseTo(200, 5);

    const shelfY = elevationToShelfYPx(1300, 1800, scale, pad);
    expect(shelfY).toBe(298);
    expect(yPxToElevationMm(shelfY, 1800, scale, pad)).toBeCloseTo(1300, 5);

    expect(binTopYPx(shelfY, 120, scale)).toBe(238);
  });

  it('snaps X coordinates to grid and clamps to rack bounds', () => {
    expect(snapXToGrid(146, 140, 1219, 10)).toBe(150);
    expect(snapXToGrid(-50, 140, 1219, 10)).toBe(0);
    expect(snapXToGrid(1150, 140, 1219, 10)).toBe(1079);
  });

  it('matches backend 2-bin effective footprint rules', () => {
    expect(effectiveFootprintMm(140, 276, 'front_back_2bin')).toEqual({
      effectiveWidthMm: 140,
      requiredDepthMm: 552
    });
    expect(effectiveFootprintMm(210, 375, 'side_by_side_2bin')).toEqual({
      effectiveWidthMm: 420,
      requiredDepthMm: 375
    });
    expect(effectiveFootprintMm(168, 454, 'divided_single_bin')).toEqual({
      effectiveWidthMm: 168,
      requiredDepthMm: 454
    });
  });

  it('validates live drag placement for overlap, clearance, depth, and bounds', () => {
    const rack18 = { width: 1219, depth: 457, height: 1829 };
    const sibling: KanbanBinLayout = {
      ...SAMPLE_BIN,
      location_pk: 102,
      x_offset_mm: 200
    };

    // Valid non-overlapping move
    expect(
      validateBinPlacement(
        { ...sibling, x_offset_mm: 400 },
        [SAMPLE_BIN, sibling],
        rack18,
        SAMPLE_SHELVES
      ).valid
    ).toBe(true);

    // Overlapping move onto SAMPLE_BIN [20, 188]
    const overlapRes = validateBinPlacement(
      { ...sibling, x_offset_mm: 100 },
      [SAMPLE_BIN, sibling],
      rack18,
      SAMPLE_SHELVES
    );
    expect(overlapRes.valid).toBe(false);
    expect(overlapRes.code).toBe('overlap');

    // Exceeding shelf clearance (300mm on S1)
    const tallRes = validateBinPlacement(
      { ...sibling, shelf_index: 1, height_mm: 350, x_offset_mm: 0 },
      [SAMPLE_BIN, sibling],
      rack18,
      SAMPLE_SHELVES
    );
    expect(tallRes.valid).toBe(false);
    expect(tallRes.code).toBe('height_exceeded');

    // Front/back 2-bin depth overflow on 18" rack
    const depthRes = validateBinPlacement(
      {
        ...sibling,
        shelf_index: 1,
        x_offset_mm: 0,
        depth_mm: 276,
        layout_mode: 'front_back_2bin'
      },
      [SAMPLE_BIN, sibling],
      rack18,
      SAMPLE_SHELVES
    );
    expect(depthRes.valid).toBe(false);
    expect(depthRes.code).toBe('depth_exceeded');
  });

  it('finds nearest shelf and first open slot cleanly', () => {
    expect(findNearestShelf(1260, SAMPLE_SHELVES)?.index).toBe(2);
    expect(findNearestShelf(1700, SAMPLE_SHELVES)?.index).toBe(1);

    const slot = findFirstOpenSlot(
      { width: 1219, depth: 457, height: 1829 },
      SAMPLE_SHELVES,
      [{ ...SAMPLE_BIN, shelf_index: 1, x_offset_mm: 0 }],
      168,
      102,
      454,
      'divided_single_bin',
      10
    );
    expect(slot).toEqual({ shelfIndex: 1, xOffsetMm: 170 });
  });

  it('detects horizontal overlaps cleanly while permitting flush touching bins', () => {
    expect(spansOverlap(0, 140, 140, 140)).toBe(false);
    expect(spansOverlap(0, 140, 139, 140)).toBe(true);
    expect(spansOverlap(200, 100, 50, 100)).toBe(false);
  });

  it('formats dimensions in inches and millimeters', () => {
    expect(formatDimension(1219, 'in')).toBe('48"');
    expect(formatDimension(457, 'in')).toBe('18"');
    expect(formatDimension(1219, 'mm')).toBe('1219 mm');
  });

  it('matches clinical search across part name, IPN, MMIS #, and synonyms', () => {
    expect(matchesBinSearch(SAMPLE_BIN, '')).toBe(true);
    expect(matchesBinSearch(SAMPLE_BIN, '4x4 gauze')).toBe(true);
    expect(matchesBinSearch(SAMPLE_BIN, 'MED-0048192')).toBe(true);
    expect(matchesBinSearch(SAMPLE_BIN, 'SPONGE')).toBe(true);
    expect(matchesBinSearch(SAMPLE_BIN, 'tourniquet')).toBe(false);
  });
});
