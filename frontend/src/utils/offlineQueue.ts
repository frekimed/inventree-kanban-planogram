import type { InvenTreePluginContext } from '@inventreedb/ui';
import { scanKanbanBarcode, triggerBin } from '../api/client';
import type {
  BarcodeScanMode,
  BinStateActionResponse
} from '../types/planogram';

const DB_NAME = 'inventree-kanban-offline-v1';
const STORE_NAME = 'pending_scans';
const FALLBACK_STORAGE_KEY = 'inventree_kanban_offline_queue_v1';

export interface QueuedScanEvent {
  id: string;
  kind: 'barcode' | 'trigger';
  barcode?: string;
  binLocationPk?: number;
  mode: BarcodeScanMode;
  forceStockout?: boolean;
  occurredAt: string;
  attempts: number;
}

export interface OfflineReplaySummary {
  synced: number;
  dropped: number;
  remaining: number;
  results: BinStateActionResponse[];
}

function generateId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function openQueueDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open IndexedDB queue.'));
  });
}

function readFallbackStorage(): QueuedScanEvent[] {
  if (typeof window === 'undefined' || !window.localStorage) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueuedScanEvent[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackStorage(items: QueuedScanEvent[]): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors in restricted kiosk modes
  }
}

/** Detect transient Wi-Fi / network errors vs. deterministic HTTP 4xx server errors. */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (!err || typeof err !== 'object') {
    return false;
  }
  const maybeAxios = err as {
    code?: string;
    message?: string;
    response?: { status?: number };
  };
  if (maybeAxios.response && typeof maybeAxios.response.status === 'number') {
    // Server replied with HTTP 502/503/504 gateway timeout counts as transient
    return (
      maybeAxios.response.status === 502 ||
      maybeAxios.response.status === 503 ||
      maybeAxios.response.status === 504
    );
  }
  if (
    maybeAxios.code === 'ERR_NETWORK' ||
    maybeAxios.code === 'ECONNABORTED' ||
    maybeAxios.code === 'ERR_INTERNET_DISCONNECTED'
  ) {
    return true;
  }
  const msg = (maybeAxios.message ?? '').toLowerCase();
  return (
    msg.includes('network error') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('load failed')
  );
}

/** Persist a scan event locally with its original clinical occurrence timestamp. */
export async function enqueueOfflineScan(
  input: Omit<QueuedScanEvent, 'id' | 'occurredAt' | 'attempts'> & {
    occurredAt?: string;
  }
): Promise<QueuedScanEvent> {
  const record: QueuedScanEvent = {
    ...input,
    id: generateId(),
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    attempts: 0
  };

  if (hasIndexedDb()) {
    try {
      const db = await openQueueDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error('Failed to write offline scan.'));
      });
      db.close();
      return record;
    } catch {
      // Fall through to localStorage fallback
    }
  }

  const existing = readFallbackStorage();
  writeFallbackStorage([...existing, record]);
  return record;
}

/** List all pending offline scans in FIFO chronological order (oldest first). */
export async function listOfflineScans(): Promise<QueuedScanEvent[]> {
  let items: QueuedScanEvent[] = [];

  if (hasIndexedDb()) {
    try {
      const db = await openQueueDb();
      items = await new Promise<QueuedScanEvent[]>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => resolve((req.result as QueuedScanEvent[]) ?? []);
        req.onerror = () =>
          reject(req.error ?? new Error('Failed to read offline scans.'));
      });
      db.close();
    } catch {
      items = readFallbackStorage();
    }
  } else {
    items = readFallbackStorage();
  }

  return [...items].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
}

/** Remove a single synced or dropped scan event from local storage. */
export async function removeOfflineScan(id: string): Promise<void> {
  if (hasIndexedDb()) {
    try {
      const db = await openQueueDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error('Failed to delete offline scan.'));
      });
      db.close();
      return;
    } catch {
      // Fall through
    }
  }

  const remaining = readFallbackStorage().filter((item) => item.id !== id);
  writeFallbackStorage(remaining);
}

/** Clear all queued offline scan events. */
export async function clearOfflineScans(): Promise<void> {
  if (hasIndexedDb()) {
    try {
      const db = await openQueueDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error ?? new Error('Failed to clear offline scans.'));
      });
      db.close();
      return;
    } catch {
      // Fall through
    }
  }

  writeFallbackStorage([]);
}

/**
 * Replay all queued scans sequentially with their original occurred_at timestamps.
 * Stops early if connectivity drops again so remaining scans stay queued safely.
 */
export async function replayOfflineScans(
  api: InvenTreePluginContext['api']
): Promise<OfflineReplaySummary> {
  const queue = await listOfflineScans();
  if (queue.length === 0) {
    return { synced: 0, dropped: 0, remaining: 0, results: [] };
  }

  let synced = 0;
  let dropped = 0;
  const results: BinStateActionResponse[] = [];

  for (const item of queue) {
    try {
      let res: BinStateActionResponse;
      if (item.kind === 'barcode' && item.barcode) {
        res = await scanKanbanBarcode(api, item.barcode, item.mode, {
          force_stockout: item.forceStockout,
          occurred_at: item.occurredAt
        });
      } else if (item.binLocationPk) {
        res = await triggerBin(api, item.binLocationPk, {
          force_stockout: item.forceStockout,
          source: 'offline_queue',
          occurred_at: item.occurredAt
        });
      } else {
        await removeOfflineScan(item.id);
        dropped += 1;
        continue;
      }

      results.push(res);
      await removeOfflineScan(item.id);
      synced += 1;
    } catch (err: unknown) {
      if (isNetworkError(err)) {
        // Still offline — preserve this and subsequent events for next reconnect
        break;
      }
      // Permanent 4xx error (e.g. deleted location or invalid barcode) -> drop
      await removeOfflineScan(item.id);
      dropped += 1;
    }
  }

  const remaining = (await listOfflineScans()).length;
  return { synced, dropped, remaining, results };
}
