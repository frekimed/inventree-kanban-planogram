import { type InvenTreePluginContext, ModelType } from '@inventreedb/ui';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PlanogramPanel } from '../panels/PlanogramPanel';
import type { RackLayoutResponse } from '../types/planogram';

const mockPdfSave = vi.fn();

vi.mock('jspdf', () => ({
  jsPDF: class MockJsPDF {
    internal = { pageSize: { getWidth: () => 792, getHeight: () => 612 } };
    setFillColor = vi.fn();
    rect = vi.fn();
    setTextColor = vi.fn();
    setFont = vi.fn();
    setFontSize = vi.fn();
    text = vi.fn();
    setDrawColor = vi.fn();
    setLineWidth = vi.fn();
    addImage = vi.fn();
    addPage = vi.fn();
    line = vi.fn();
    save = mockPdfSave;
  }
}));

// Mock react-konva primitives cleanly for jsdom tests (avoiding nested <button>)
vi.mock('react-konva', () => ({
  Stage: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid='konva-stage'>{children}</div>
  ),
  Layer: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid='konva-layer'>{children}</div>
  ),
  Group: ({
    children,
    onClick,
    opacity
  }: {
    children?: React.ReactNode;
    onClick?: () => void;
    opacity?: number;
  }) =>
    onClick ? (
      <button
        type='button'
        data-testid='konva-group'
        data-opacity={opacity ?? 1}
        onClick={onClick}
      >
        {children}
      </button>
    ) : (
      <div data-opacity={opacity ?? 1}>{children}</div>
    ),
  Rect: () => <div data-testid='konva-rect' />,
  Line: () => <div data-testid='konva-line' />,
  Circle: () => <div data-testid='konva-circle' />,
  Arc: () => <div data-testid='konva-arc' />,
  Text: ({ text }: { text?: string }) => <span>{text}</span>
}));

const MOCK_RACK_LAYOUT: RackLayoutResponse = {
  rack_pk: 15,
  rack_name: 'MAIN-ED-TRAUMA1-R03',
  rack_code: 'MAIN-ED-TRAUMA1-R03',
  rack_template_id: 'METRO-48x18x72',
  fixture_type: 'wire_rack',
  view_mode: 'elevation',
  pathstring: 'MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03',
  is_configured_rack: true,
  node_type: 'wire_rack',
  layout_version: 2,
  dimensions_mm: { width: 1219, depth: 457, height: 1829 },
  golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
  shelves: [
    { index: 1, label: 'S1 (Top)', elevation_mm: 1650, clearance_mm: 300 },
    { index: 2, label: 'S2 (Eye)', elevation_mm: 1300, clearance_mm: 320 }
  ],
  bins: [
    {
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
    },
    {
      location_pk: 102,
      name: 'MAIN-ED-TRAUMA1-R03-S2-B02',
      barcode_payload: 'KANBAN:102',
      shelf_index: 2,
      x_offset_mm: 200,
      width_mm: 105,
      height_mm: 76,
      depth_mm: 187,
      effective_width_mm: 105,
      required_depth_mm: 374,
      bin_template_id: 'QUANTUM-QUS220',
      layout_mode: 'front_back_2bin',
      assigned_part: {
        pk: 413,
        name: 'Chlorhexidine Prep Wand 3mL',
        IPN: 'MED-0051210',
        thumbnail: null
      },
      bin_qty: 25,
      kanban_state: 'STOCKED',
      state_updated_at: '2026-11-27T14:22:10Z',
      state_updated_by: 'nurse_jdoe',
      mmis_item_number: 'MED-0051210',
      warehouse_aisle: 'CS-B01-S1',
      clinical_synonyms: ['chloraprep', 'chg wand']
    }
  ],
  child_racks: []
};

function makeMockContext(
  response: RackLayoutResponse,
  options: {
    canEdit?: boolean;
    putImpl?: ReturnType<typeof vi.fn>;
    extraRacks?: Record<number, RackLayoutResponse>;
  } = {}
): InvenTreePluginContext {
  const racksByPk: Record<number, RackLayoutResponse> = {
    [response.rack_pk]: response,
    ...(options.extraRacks ?? {})
  };
  const directoryRooms = [
    {
      room_pk: 3,
      room_name: 'TRAUMA-1',
      unit_pk: 2,
      unit_name: 'ED',
      pathstring: 'MAIN/ED/TRAUMA-1',
      racks: Object.values(racksByPk)
        .filter((r) => r.is_configured_rack)
        .map((r) => ({
          rack_pk: r.rack_pk,
          rack_code: r.rack_code || r.rack_name,
          rack_name: r.rack_name,
          fixture_type: r.fixture_type ?? 'wire_rack',
          description: '',
          bin_count: r.bins.length,
          open_trigger_count: r.bins.filter((b) => b.kanban_state !== 'STOCKED')
            .length,
          stockout_count: r.bins.filter(
            (b) => b.kanban_state === 'STOCKOUT_ALERT'
          ).length,
          shelves: r.shelves.map((s) => ({
            index: s.index,
            label: s.label,
            elevation_mm: s.elevation_mm
          }))
        }))
    }
  ];

  const getMock = vi.fn().mockImplementation((url: string) => {
    if (url.includes('/catalog/')) {
      return Promise.resolve({ data: { racks: [], bins: [] } });
    }
    if (url.includes('/racks/directory/')) {
      return Promise.resolve({ data: { rooms: directoryRooms } });
    }
    if (url.includes('/floorplan/')) {
      return Promise.resolve({
        data: {
          room_pk: 3,
          room_name: 'TRAUMA-1',
          unit_name: 'ED',
          pathstring: 'MAIN/ED/TRAUMA-1',
          layout_version: 1,
          dimensions_mm: { width: 4572, depth: 3658 },
          grid_mm: 100,
          door_wall: 'south',
          door_offset_mm: 1800,
          door_width_mm: 914,
          walls: [
            {
              id: 'wall-north',
              x1_mm: 0,
              y1_mm: 0,
              x2_mm: 4572,
              y2_mm: 0,
              thickness_mm: 120,
              kind: 'wall',
              label: ''
            }
          ],
          fixtures: Object.values(racksByPk)
            .filter((r) => r.is_configured_rack)
            .map((r, idx) => ({
              location_pk: r.rack_pk,
              rack_code: r.rack_code || r.rack_name,
              rack_name: r.rack_name,
              fixture_type: r.fixture_type ?? 'wire_rack',
              description: '',
              x_mm: 200 + idx * 1800,
              y_mm: 150,
              width_mm: r.dimensions_mm?.width ?? 1219,
              depth_mm: r.dimensions_mm?.depth ?? 457,
              height_mm: r.dimensions_mm?.height ?? 1829,
              rotation_deg: 0,
              bin_count: r.bins.length,
              open_trigger_count: r.bins.filter(
                (b) => b.kanban_state !== 'STOCKED'
              ).length,
              stockout_count: r.bins.filter(
                (b) => b.kanban_state === 'STOCKOUT_ALERT'
              ).length,
              searchable_terms: [
                r.rack_code || r.rack_name,
                ...r.bins.flatMap((b) => [
                  b.assigned_part?.name ?? '',
                  ...b.clinical_synonyms
                ])
              ].filter(Boolean)
            })),
          items: Object.values(racksByPk)
            .filter((r) => r.is_configured_rack)
            .flatMap((r) =>
              r.bins.map((b) => ({
                bin_location_pk: b.location_pk,
                bin_name: b.name,
                rack_pk: r.rack_pk,
                rack_code: r.rack_code || r.rack_name,
                shelf_index: b.shelf_index,
                shelf_label:
                  r.shelves.find((s) => s.index === b.shelf_index)?.label ??
                  `S${b.shelf_index}`,
                part_pk: b.assigned_part?.pk ?? null,
                part_name: b.assigned_part?.name ?? '',
                part_ipn: b.assigned_part?.IPN ?? '',
                mmis_item_number: b.mmis_item_number,
                clinical_synonyms: b.clinical_synonyms,
                kanban_state: b.kanban_state,
                bin_qty: b.bin_qty
              }))
            )
        }
      });
    }
    const match = /\/rack\/(\d+)\/layout\//.exec(url);
    const pk = match ? Number(match[1]) : response.rack_pk;
    return Promise.resolve({ data: racksByPk[pk] ?? response });
  });
  return {
    model: ModelType.stocklocation,
    id: response.rack_pk,
    api: {
      get: getMock,
      put:
        options.putImpl ??
        vi.fn().mockResolvedValue({
          data: {
            ...response,
            is_configured_rack: true,
            layout_version: response.layout_version + 1
          }
        }),
      post: vi.fn(),
      delete: vi.fn()
    },
    navigate: vi.fn(),
    context: {
      can_edit: options.canEdit ?? false,
      display_unit: 'in',
      snap_grid_mm: 10
    }
  } as unknown as InvenTreePluginContext;
}

describe('PlanogramPanel (Phase 1 & Phase 2)', () => {
  it('renders Metro wire rack, filters by clinical synonym, exports PDF, and opens BinInspector', async () => {
    mockPdfSave.mockClear();
    const context = makeMockContext(MOCK_RACK_LAYOUT);

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R03' })
      ).toBeTruthy();
    });

    expect(screen.getByText('Gauze Sponge 4x4 Sterile')).toBeTruthy();
    expect(screen.getByText('Chlorhexidine Prep Wand 3mL')).toBeTruthy();

    // Instant Item Finder using synonym "4x4 gauze"
    const searchInput = screen.getByLabelText('Find item on rack');
    fireEvent.change(searchInput, { target: { value: '4x4 gauze' } });

    await waitFor(() => {
      expect(screen.getByText('1 / 2 matching')).toBeTruthy();
    });

    const binGroups = screen.getAllByTestId('konva-group');
    const opacities = binGroups.map((el) => el.getAttribute('data-opacity'));
    expect(opacities).toContain('1');
    expect(opacities).toContain('0.25');

    // Trigger Landscape Letter PDF guide export
    fireEvent.click(screen.getByText('Export PDF Guide'));
    expect(mockPdfSave).toHaveBeenCalledWith(
      'MAIN-ED-TRAUMA1-R03_v2_planogram.pdf'
    );

    // Click Gauze bin -> opens BinInspector Drawer
    fireEvent.click(screen.getByText('Gauze Sponge 4x4 Sterile'));
    await waitFor(() => {
      expect(screen.getByText('KANBAN:101')).toBeTruthy();
      expect(screen.getByText('CS-A04-S2')).toBeTruthy();
    });
  });

  it('allows Design Mode edits, Undo/Redo, and atomic Save Layout', async () => {
    const putMock = vi.fn().mockResolvedValue({
      data: { ...MOCK_RACK_LAYOUT, layout_version: 3 }
    });
    const context = makeMockContext(MOCK_RACK_LAYOUT, {
      canEdit: true,
      putImpl: putMock
    });

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Design / Edit Mode')).toBeTruthy();
    });

    // Switch to Design / Edit Mode
    fireEvent.click(screen.getByText('Design / Edit Mode'));
    await waitFor(() => {
      expect(screen.getByText('+ Add Bin')).toBeTruthy();
    });

    // Open BinInspector in Edit Mode and apply a valid X offset edit
    fireEvent.click(screen.getByText('Gauze Sponge 4x4 Sterile'));
    await waitFor(() => {
      expect(screen.getByText('Apply Changes to Draft')).toBeTruthy();
    });

    const xInput = screen.getByLabelText('X Offset (mm)');
    fireEvent.change(xInput, { target: { value: '500' } });
    fireEvent.click(screen.getByText('Apply Changes to Draft'));

    // Sticky amber dirty banner appears
    await waitFor(() => {
      expect(screen.getByText('Unsaved Planogram Changes')).toBeTruthy();
    });

    // Undo and Redo buttons activate
    const undoBtn = screen.getByText('Undo').closest('button');
    expect(undoBtn?.disabled).toBe(false);
    fireEvent.click(screen.getByText('Undo'));
    await waitFor(() => {
      expect(screen.queryByText('Unsaved Planogram Changes')).toBeNull();
    });

    fireEvent.click(screen.getByText('Redo'));
    await waitFor(() => {
      expect(screen.getByText('Unsaved Planogram Changes')).toBeTruthy();
    });

    // Click Save Layout -> calls PUT /rack/15/layout/
    fireEvent.click(screen.getByText('Save Layout'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    expect(putMock.mock.calls[0][0]).toBe(
      '/plugin/kanban-planogram/api/rack/15/layout/'
    );
  });

  it('lists child racks and shows RackSetupWizard for admins on unconfigured location', async () => {
    const roomResponse: RackLayoutResponse = {
      ...MOCK_RACK_LAYOUT,
      rack_pk: 10,
      rack_name: 'TRAUMA-1',
      rack_code: '',
      is_configured_rack: false,
      node_type: null,
      layout_version: 0,
      dimensions_mm: null,
      golden_zone_mm: null,
      shelves: [],
      bins: [],
      child_racks: [
        {
          pk: 15,
          name: 'MAIN-ED-TRAUMA1-R03',
          rack_code: 'MAIN-ED-TRAUMA1-R03',
          description: 'Trauma Bay 1 Metro Rack'
        }
      ]
    };

    const putMock = vi.fn().mockResolvedValue({
      data: { ...MOCK_RACK_LAYOUT, rack_pk: 10, layout_version: 1 }
    });
    const context = makeMockContext(roomResponse, {
      canEdit: true,
      putImpl: putMock
    });

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(
        screen.getByText('Wire Racks Inside This Location (1):')
      ).toBeTruthy();
      expect(screen.getByText('Rack Setup Wizard')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Initialize Metro Wire Rack'));
    await waitFor(() => {
      expect(putMock).toHaveBeenCalledTimes(1);
    });
    expect(putMock.mock.calls[0][1].layout_version).toBe(0);
  });

  it('shows actionable error alert when URL integration is disabled and API returns HTML', async () => {
    const context = {
      model: ModelType.stocklocation,
      id: 15,
      api: {
        get: vi.fn().mockResolvedValue({ data: '<!doctype html><html></html>' })
      },
      navigate: vi.fn(),
      context: { can_edit: false, display_unit: 'in', snap_grid_mm: 10 }
    } as unknown as InvenTreePluginContext;

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText(/Enable URL integration/i)).toBeTruthy();
    });
  });

  it('triggers bin replenishment from BinInspector and handles Kiosk barcode scan', async () => {
    const postMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/barcode/scan/')) {
        return Promise.resolve({
          data: {
            location_pk: 102,
            bin_name: 'MAIN-ED-TRAUMA1-R03-S2-B02',
            barcode_payload: 'KANBAN:102',
            previous_state: 'STOCKED',
            kanban_state: 'TRIGGERED',
            duplicate: false,
            state_updated_at: '2026-11-28T12:05:00Z',
            state_updated_by: 'nurse_jdoe',
            bin_qty: 25,
            part_name: 'Chlorhexidine Prep Wand 3mL'
          }
        });
      }
      return Promise.resolve({
        data: {
          location_pk: 102,
          bin_name: 'MAIN-ED-TRAUMA1-R03-S2-B02',
          barcode_payload: 'KANBAN:102',
          previous_state: 'STOCKED',
          kanban_state: 'TRIGGERED',
          duplicate: false,
          state_updated_at: '2026-11-28T12:00:00Z',
          state_updated_by: 'nurse_jdoe',
          bin_qty: 25,
          part_name: 'Chlorhexidine Prep Wand 3mL'
        }
      });
    });

    const context = makeMockContext(MOCK_RACK_LAYOUT);
    (context.api as unknown as { post: typeof postMock }).post = postMock;

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Chlorhexidine Prep Wand 3mL')).toBeTruthy();
    });

    // Enable Kiosk Scan Mode and submit KANBAN:102
    fireEvent.click(screen.getByLabelText('Kiosk Scan Mode'));
    const scanInput = await screen.findByLabelText(
      'Manual Kanban barcode input'
    );
    fireEvent.change(scanInput, { target: { value: 'KANBAN:102' } });
    fireEvent.click(screen.getByText('Submit Scan'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/barcode/scan/',
        expect.objectContaining({ barcode: 'KANBAN:102', mode: 'trigger' })
      );
    });
  });

  it('queues kiosk barcode scan offline on network error and auto-syncs on reconnect', async () => {
    const postMock = vi
      .fn()
      .mockRejectedValueOnce({ code: 'ERR_NETWORK', message: 'Network Error' })
      .mockResolvedValueOnce({
        data: {
          location_pk: 102,
          bin_name: 'MAIN-ED-TRAUMA1-R03-S2-B02',
          barcode_payload: 'KANBAN:102',
          previous_state: 'STOCKED',
          kanban_state: 'TRIGGERED',
          duplicate: false,
          state_updated_at: '2026-11-28T15:10:00Z',
          state_updated_by: 'nurse_jdoe',
          bin_qty: 25,
          part_name: 'Chlorhexidine Prep Wand 3mL'
        }
      });

    const context = makeMockContext(MOCK_RACK_LAYOUT);
    (context.api as unknown as { post: typeof postMock }).post = postMock;

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Chlorhexidine Prep Wand 3mL')).toBeTruthy();
    });

    fireEvent.click(screen.getByLabelText('Kiosk Scan Mode'));
    const scanInput = await screen.findByLabelText(
      'Manual Kanban barcode input'
    );
    fireEvent.change(scanInput, { target: { value: 'KANBAN:102' } });
    fireEvent.click(screen.getByText('Submit Scan'));

    // Offline banner shows 1 queued
    await waitFor(() => {
      expect(screen.getByText('1 queued')).toBeTruthy();
    });

    // Simulate network reconnect -> window 'online' event triggers automatic replay
    fireEvent(window, new Event('online'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('1 queued')).toBeNull();
    });
  });

  it('switches racks in-place via the Room-Rack-Shelf navigator and focuses a shelf', async () => {
    const rack4: RackLayoutResponse = {
      ...MOCK_RACK_LAYOUT,
      rack_pk: 16,
      rack_name: 'MAIN-ED-TRAUMA1-R04',
      rack_code: 'MAIN-ED-TRAUMA1-R04',
      bins: [
        {
          ...MOCK_RACK_LAYOUT.bins[0],
          location_pk: 201,
          name: 'MAIN-ED-TRAUMA1-R04-S1-B01',
          shelf_index: 1,
          assigned_part: {
            pk: 501,
            name: 'Nasal Cannula Adult',
            IPN: 'MED-0081010',
            thumbnail: null
          }
        }
      ]
    };

    const context = makeMockContext(MOCK_RACK_LAYOUT, {
      extraRacks: { 16: rack4 }
    });

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R03' })
      ).toBeTruthy();
      expect(
        screen.getByLabelText('Select Wire Rack', { selector: 'input' })
      ).toBeTruthy();
    });

    // Switch to R04 using the in-plugin Rack selector without leaving the panel
    const rackSelect = screen.getByLabelText('Select Wire Rack', {
      selector: 'input'
    });
    fireEvent.click(rackSelect);
    const r04Option = await screen.findByText(/MAIN-ED-TRAUMA1-R04/);
    fireEvent.click(r04Option);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R04' })
      ).toBeTruthy();
      expect(screen.getByText('Nasal Cannula Adult')).toBeTruthy();
    });
    expect(screen.getByText('Open in Stock')).toBeTruthy();

    // Focus Shelf S1 (Top) via Shelf Focus selector
    const shelfSelect = screen.getByLabelText('Focus Shelf', {
      selector: 'input'
    });
    fireEvent.click(shelfSelect);
    const s1Option = await screen.findByRole('option', {
      name: 'S1 (Top)',
      hidden: true
    });
    fireEvent.click(s1Option);

    await waitFor(() => {
      expect(screen.getByText('Show All Shelves')).toBeTruthy();
    });
  });

  it('starts at Room Selector on a room location, opens 2D Room Floorplan, filters live item list, highlights rack, and drills into rack with Back to Room Layout', async () => {
    const rack4: RackLayoutResponse = {
      ...MOCK_RACK_LAYOUT,
      rack_pk: 16,
      rack_name: 'MAIN-ED-TRAUMA1-R04',
      rack_code: 'MAIN-ED-TRAUMA1-R04',
      bins: [
        {
          ...MOCK_RACK_LAYOUT.bins[0],
          location_pk: 201,
          name: 'MAIN-ED-TRAUMA1-R04-S2-B01',
          shelf_index: 2,
          assigned_part: {
            pk: 501,
            name: 'Non-Rebreather Oxygen Mask Adult',
            IPN: 'MED-0081020',
            thumbnail: null
          },
          clinical_synonyms: ['nrb mask']
        }
      ]
    };

    const roomLocationResponse: RackLayoutResponse = {
      ...MOCK_RACK_LAYOUT,
      rack_pk: 3,
      rack_name: 'TRAUMA-1',
      rack_code: '',
      is_configured_rack: false,
      node_type: 'supply_room',
      dimensions_mm: null,
      golden_zone_mm: null,
      shelves: [],
      bins: [],
      child_racks: []
    };

    const context = makeMockContext(roomLocationResponse, {
      canEdit: true,
      extraRacks: { 15: MOCK_RACK_LAYOUT, 16: rack4 }
    });

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    // 1. Starts on Room Selector by default when opened from a non-rack location
    await waitFor(() => {
      expect(screen.getByText('Select a Supply Room')).toBeTruthy();
      expect(screen.getByText('Open 2D Room Floorplan')).toBeTruthy();
    });

    // 2. Selecting TRAUMA-1 opens the 2D Room Floorplan by default (with + Add Rack button)
    fireEvent.click(screen.getByText('Open 2D Room Floorplan'));
    await waitFor(() => {
      expect(screen.getByText(/TRAUMA-1 — 2D Room Floorplan/)).toBeTruthy();
      expect(screen.getByText('Room Item Finder')).toBeTruthy();
      expect(screen.getByText('+ Add Rack')).toBeTruthy();
    });

    // 2b. Clicking + Add Rack opens the slide-out drawer with sublocation & Metro rack size inputs
    fireEvent.click(screen.getByText('+ Add Rack'));
    await waitFor(() => {
      expect(screen.getByText('Add Wire Rack to TRAUMA-1')).toBeTruthy();
      expect(screen.getByText('Add Rack to Room')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Cancel'));

    // 3. Edit Room Layout exposes wall-drawing tools, active guidance strip, and irregular shape presets
    fireEvent.click(screen.getByText('Edit Room Layout'));
    await waitFor(() => {
      expect(screen.getByText('Draw Wall')).toBeTruthy();
      expect(screen.getByText('Draw Partition')).toBeTruthy();
      expect(screen.getByText('Draw Doorway')).toBeTruthy();
      expect(screen.getByText('L-Shape')).toBeTruthy();
      expect(screen.getByText('Alcove')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Draw Wall'));
    await waitFor(() => {
      expect(screen.getByText(/Draw Wall active:/)).toBeTruthy();
    });
    fireEvent.click(screen.getByText('L-Shape'));
    await waitFor(() => {
      expect(screen.getByText('Unsaved Room Floorplan')).toBeTruthy();
    });
    fireEvent.click(screen.getByText('Click to Open Rack'));

    // 4. Live room item search for "nrb mask" displays matching item -> clicking highlights its rack
    const roomSearch = screen.getByLabelText('Find item across room racks');
    fireEvent.change(roomSearch, { target: { value: 'nrb mask' } });
    await waitFor(() => {
      expect(screen.getByText('Non-Rebreather Oxygen Mask Adult')).toBeTruthy();
      expect(screen.getByText('Synonym: nrb mask')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Non-Rebreather Oxygen Mask Adult'));
    await waitFor(() => {
      expect(
        screen.getByText(/Located: Non-Rebreather Oxygen Mask Adult/)
      ).toBeTruthy();
    });

    // 5. Clicking highlighted rack / Open button drills straight into R04 elevation with Back to Room Layout
    fireEvent.click(screen.getByText(/Open MAIN-ED-TRAUMA1-R04 →/));
    await waitFor(() => {
      expect(screen.getByText('← Back to Room Layout')).toBeTruthy();
      expect(
        screen.getByRole('heading', { name: 'MAIN-ED-TRAUMA1-R04' })
      ).toBeTruthy();
    });

    // 6. Clicking Back to Room Layout returns to the 2D Room Floorplan
    fireEvent.click(screen.getByText('← Back to Room Layout'));
    await waitFor(() => {
      expect(screen.getByText(/TRAUMA-1 — 2D Room Floorplan/)).toBeTruthy();
    });
  });

  it('prints blank paper tally worksheet and runs bulk CSV dry-run preview & commit from Room Selector', async () => {
    mockPdfSave.mockClear();
    const postMock = vi
      .fn()
      .mockImplementation((_url: string, body: { dry_run: boolean }) =>
        Promise.resolve({
          data: {
            dry_run: body.dry_run,
            committed: !body.dry_run,
            can_commit: true,
            summary: {
              total_rows: 1,
              valid_rows: 1,
              error_count: 0,
              warning_count: 0,
              rooms_to_create: 1,
              rooms_existing: 0,
              racks_to_create: 1,
              racks_to_update: 0,
              parts_matched: 0,
              parts_to_create: 1,
              bins_to_place: 1
            },
            racks_preview: [
              {
                hospital: 'MAIN',
                unit: 'ED',
                room: 'TRAUMA-2',
                rack_code: 'MAIN-ED-TRAUMA2-R01',
                rack_template_id: 'METRO-48x18x72',
                existing: false,
                bin_count: 1,
                max_shelf_usage_pct: 25.0,
                errors: []
              }
            ],
            rows: [
              {
                row_number: 2,
                status: 'create',
                hospital: 'MAIN',
                unit: 'ED',
                room: 'TRAUMA-2',
                rack_code: 'MAIN-ED-TRAUMA2-R01',
                rack_template_id: 'METRO-48x18x72',
                shelf_index: 2,
                slot_code: 'S2-B01',
                x_offset_mm: 15,
                bin_template_id: 'QUANTUM-QSB100',
                layout_mode: 'side_by_side_2bin',
                part_pk: null,
                part_name: 'Trauma Shears Heavy Duty',
                part_ipn: 'MED-99111',
                part_category: 'ED Clinical Supplies',
                part_action: 'create',
                bin_qty: 10,
                warehouse_aisle: 'CS-A1',
                clinical_synonyms: ['shears'],
                errors: [],
                warnings: []
              }
            ],
            created_rack_pks: body.dry_run ? [] : [99]
          }
        })
      );

    const roomLocationResponse: RackLayoutResponse = {
      ...MOCK_RACK_LAYOUT,
      rack_pk: 3,
      rack_name: 'TRAUMA-1',
      rack_code: '',
      is_configured_rack: false,
      node_type: 'supply_room',
      dimensions_mm: null,
      golden_zone_mm: null,
      shelves: [],
      bins: [],
      child_racks: []
    };

    const context = makeMockContext(roomLocationResponse, {
      canEdit: true,
      extraRacks: { 15: MOCK_RACK_LAYOUT }
    });
    (context.api as unknown as { post: typeof postMock }).post = postMock;

    render(
      <MantineProvider>
        <PlanogramPanel context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Import Inventory (CSV / Excel)')).toBeTruthy();
      expect(screen.getByText('Print Blank Worksheet')).toBeTruthy();
    });

    // Print totally blank clipboard paper worksheet PDF (no prefilled room name)
    fireEvent.click(screen.getByText('Print Blank Worksheet'));
    expect(mockPdfSave).toHaveBeenCalledWith(
      'kanban_paper_inventory_worksheet.pdf'
    );

    // Open Bulk Import Wizard, switch to Paste mode, preview (dry_run=true), then commit (dry_run=false)
    fireEvent.click(screen.getByText('Import Inventory (CSV / Excel)'));
    await waitFor(() => {
      expect(
        screen.getByText('Bulk Inventory & Planogram Load-Up (CSV / Excel)')
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByText('Paste from Excel / Sheets'));
    const pasteBox = await screen.findByLabelText('Paste CSV or Excel rows');
    fireEvent.change(pasteBox, {
      target: {
        value:
          'room,rack_code,shelf_index,part_name,part_ipn,bin_qty\nTRAUMA-2,MAIN-ED-TRAUMA2-R01,2,Trauma Shears Heavy Duty,MED-99111,10'
      }
    });

    fireEvent.click(screen.getByText('Validate & Preview Import'));
    await waitFor(() => {
      expect(screen.getByText('S2-B01')).toBeTruthy();
      expect(screen.getByText('Commit Import (1 Bins)')).toBeTruthy();
    });
    expect(postMock).toHaveBeenCalledWith(
      '/plugin/kanban-planogram/api/import/inventory/',
      expect.objectContaining({ dry_run: true, create_missing_parts: true })
    );

    fireEvent.click(screen.getByText('Commit Import (1 Bins)'));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/import/inventory/',
        expect.objectContaining({ dry_run: false, create_missing_parts: true })
      );
    });
  });
});
