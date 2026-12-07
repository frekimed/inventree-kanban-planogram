import type { InvenTreePluginContext } from '@inventreedb/ui';
import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type {
  ReplenishmentQueueResponse,
  VelocityAnalyticsResponse
} from '../types/planogram';
import { ReplenishWidget } from '../widgets/ReplenishWidget';

const MOCK_VELOCITY: VelocityAnalyticsResponse = {
  window_days: 30,
  unit_pk: null,
  data_source: 'audit_log',
  available_units: [{ pk: 2, name: 'ED' }],
  summary: {
    total_triggers: 14,
    total_stockouts: 3,
    total_restocks: 13,
    avg_cycle_minutes: 45,
    upsize_candidate_count: 1
  },
  bins: [
    {
      location_pk: 107,
      bin_name: 'MAIN-ED-TRAUMA1-R03-S3-B01',
      rack_pk: 15,
      rack_code: 'MAIN-ED-TRAUMA1-R03',
      shelf_index: 3,
      unit_pk: 2,
      unit_name: 'ED',
      part_pk: 407,
      part_name: 'IV Catheter Safety 18G x 1.25"',
      mmis_item_number: 'MED-0062018',
      current_bin_qty: 50,
      recommended_bin_qty: 80,
      trigger_count: 14,
      stockout_count: 3,
      restock_count: 13,
      triggers_per_week: 3.27,
      avg_cycle_minutes: 45,
      upsize_priority: 'high',
      recommendation_reason:
        '3 STAT stockouts in 30d (3.3 triggers/wk) — upsize bin qty from 50 to 80'
    }
  ]
};

const MOCK_QUEUE: ReplenishmentQueueResponse = {
  total_open: 2,
  stockout_count: 1,
  picking_count: 0,
  oldest_trigger_minutes: 45,
  sort: 'pick_route',
  available_units: [{ pk: 2, name: 'ED' }],
  queue: [
    {
      location_pk: 107,
      bin_name: 'MAIN-ED-TRAUMA1-R03-S3-B01',
      barcode_payload: 'KANBAN:107',
      unit: 'ED',
      unit_pk: 2,
      rack_pk: 15,
      rack_code: 'MAIN-ED-TRAUMA1-R03',
      shelf_index: 3,
      x_offset_mm: 20,
      mmis_item_number: 'MED-0062018',
      part_pk: 407,
      part_name: 'IV Catheter Safety 18G x 1.25"',
      bin_qty: 50,
      warehouse_aisle: 'CS-B03-S1',
      kanban_state: 'STOCKOUT_ALERT',
      triggered_at: '2026-11-28T11:15:00Z',
      state_updated_at: '2026-11-28T11:30:00Z',
      state_updated_by: 'nurse_jdoe',
      picked_by: null,
      age_minutes: 45
    },
    {
      location_pk: 103,
      bin_name: 'MAIN-ED-TRAUMA1-R03-S2-B01',
      barcode_payload: 'KANBAN:103',
      unit: 'ED',
      unit_pk: 2,
      rack_pk: 15,
      rack_code: 'MAIN-ED-TRAUMA1-R03',
      shelf_index: 2,
      x_offset_mm: 20,
      mmis_item_number: 'MED-0048192',
      part_pk: 403,
      part_name: 'Gauze Sponge 4x4 Sterile',
      bin_qty: 25,
      warehouse_aisle: 'CS-A04-S2',
      kanban_state: 'TRIGGERED',
      triggered_at: '2026-11-28T11:45:00Z',
      state_updated_at: '2026-11-28T11:45:00Z',
      state_updated_by: 'nurse_jdoe',
      picked_by: null,
      age_minutes: 15
    }
  ]
};

describe('ReplenishWidget (Phase 3 Central Supply Dashboard)', () => {
  it('displays KPI metrics, STAT banner, toggles route order, triggers inline pick/restock, and renders Velocity & Upsizing alerts', async () => {
    const getMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('/analytics/velocity/')) {
        return Promise.resolve({ data: MOCK_VELOCITY });
      }
      return Promise.resolve({ data: MOCK_QUEUE });
    });
    const postMock = vi.fn().mockResolvedValue({
      data: {
        location_pk: 107,
        kanban_state: 'PICKING'
      }
    });

    const context = {
      api: { get: getMock, post: postMock },
      context: { can_pick: true }
    } as unknown as InvenTreePluginContext;

    render(
      <MantineProvider>
        <ReplenishWidget context={context} />
      </MantineProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('STAT Stockout Alert')).toBeTruthy();
      expect(screen.getByText('Gauze Sponge 4x4 Sterile')).toBeTruthy();
      expect(screen.getByText('IV Catheter Safety 18G x 1.25"')).toBeTruthy();
    });

    // Switch route order -> queries API with sort=putaway_route
    fireEvent.click(screen.getByText('ED Put-Away Order'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/replenishment/queue/',
        { params: { sort: 'putaway_route' } }
      );
    });

    // Click Start Pick on first row -> calls POST /bin/107/pick/
    const pickButtons = screen.getAllByText('Start Pick');
    fireEvent.click(pickButtons[0]);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/bin/107/pick/',
        {}
      );
    });

    // Click Mark Restocked -> calls POST /bin/107/restock/
    const restockButtons = screen.getAllByText('Mark Restocked');
    fireEvent.click(restockButtons[0]);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/bin/107/restock/',
        { batch_code: '', expiry_date: null, quantity_override: null }
      );
    });

    // Switch to Velocity & Upsizing tab -> displays upsize recommendations & queries 90-day window
    fireEvent.click(screen.getByText(/Velocity & Upsizing/i));
    await waitFor(() => {
      expect(screen.getByText('Bin Right-Sizing Recommendations')).toBeTruthy();
      expect(screen.getByText('UPSIZE')).toBeTruthy();
      expect(screen.getByText(/50 → 80/)).toBeTruthy();
    });

    fireEvent.click(screen.getByText('90 Days'));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith(
        '/plugin/kanban-planogram/api/analytics/velocity/',
        { params: { days: 90 } }
      );
    });
  });
});
