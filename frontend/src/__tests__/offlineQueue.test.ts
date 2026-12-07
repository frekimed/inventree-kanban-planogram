import type { InvenTreePluginContext } from '@inventreedb/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearOfflineScans,
  enqueueOfflineScan,
  isNetworkError,
  listOfflineScans,
  replayOfflineScans
} from '../utils/offlineQueue';

describe('offlineQueue (ED Wi-Fi dead-zone resilience)', () => {
  beforeEach(async () => {
    await clearOfflineScans();
  });

  it('detects transient network errors vs permanent 4xx errors', () => {
    expect(
      isNetworkError({ code: 'ERR_NETWORK', message: 'Network Error' })
    ).toBe(true);
    expect(isNetworkError({ response: { status: 503 } })).toBe(true);
    expect(isNetworkError({ response: { status: 400 } })).toBe(false);
    expect(isNetworkError({ response: { status: 403 } })).toBe(false);
  });

  it('queues scans chronologically and replays them with original occurred_at timestamps on reconnect', async () => {
    await enqueueOfflineScan({
      kind: 'barcode',
      barcode: 'KANBAN:102',
      mode: 'trigger',
      occurredAt: '2026-11-28T15:02:00Z'
    });
    await enqueueOfflineScan({
      kind: 'barcode',
      barcode: 'KANBAN:101',
      mode: 'trigger',
      occurredAt: '2026-11-28T15:01:00Z'
    });

    const pending = await listOfflineScans();
    expect(pending).toHaveLength(2);
    // Chronological FIFO ordering
    expect(pending[0].barcode).toBe('KANBAN:101');
    expect(pending[1].barcode).toBe('KANBAN:102');

    const postMock = vi
      .fn()
      .mockImplementation(
        (_url: string, body: { barcode: string; occurred_at: string }) =>
          Promise.resolve({
            data: {
              location_pk: Number(body.barcode.split(':')[1]),
              bin_name: `BIN-${body.barcode}`,
              barcode_payload: body.barcode,
              previous_state: 'STOCKED',
              kanban_state: 'TRIGGERED',
              duplicate: false,
              state_updated_at: body.occurred_at,
              state_updated_by: 'nurse_jdoe',
              bin_qty: 25,
              part_name: 'Gauze'
            }
          })
      );

    const api = { post: postMock } as unknown as InvenTreePluginContext['api'];
    const summary = await replayOfflineScans(api);

    expect(summary.synced).toBe(2);
    expect(summary.dropped).toBe(0);
    expect(summary.remaining).toBe(0);
    expect(postMock).toHaveBeenCalledTimes(2);
    expect(postMock.mock.calls[0][1]).toMatchObject({
      barcode: 'KANBAN:101',
      occurred_at: '2026-11-28T15:01:00Z'
    });
    expect(postMock.mock.calls[1][1]).toMatchObject({
      barcode: 'KANBAN:102',
      occurred_at: '2026-11-28T15:02:00Z'
    });
  });

  it('preserves remaining scans when network drops mid-replay', async () => {
    await enqueueOfflineScan({
      kind: 'trigger',
      binLocationPk: 101,
      mode: 'trigger',
      occurredAt: '2026-11-28T15:00:00Z'
    });
    await enqueueOfflineScan({
      kind: 'trigger',
      binLocationPk: 102,
      mode: 'trigger',
      occurredAt: '2026-11-28T15:00:30Z'
    });

    const postMock = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          location_pk: 101,
          bin_name: 'BIN-101',
          barcode_payload: 'KANBAN:101',
          previous_state: 'STOCKED',
          kanban_state: 'TRIGGERED',
          duplicate: false,
          state_updated_at: '2026-11-28T15:00:00Z',
          state_updated_by: 'nurse_jdoe',
          bin_qty: 25,
          part_name: 'Gauze'
        }
      })
      .mockRejectedValueOnce({ code: 'ERR_NETWORK', message: 'Network Error' });

    const api = { post: postMock } as unknown as InvenTreePluginContext['api'];
    const summary = await replayOfflineScans(api);

    expect(summary.synced).toBe(1);
    expect(summary.remaining).toBe(1);
    const remaining = await listOfflineScans();
    expect(remaining[0].binLocationPk).toBe(102);
  });
});
