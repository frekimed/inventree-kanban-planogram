import {
  checkPluginVersion,
  type InvenTreePluginContext,
  ModelType
} from '@inventreedb/ui';
import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Title
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type Konva from 'konva';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createChildBinLocation,
  deleteBinLocation,
  fetchCatalog,
  fetchImportTemplateCsv,
  fetchRackDirectory,
  fetchRackLayout,
  fetchRoomFloorplan,
  LayoutValidationError,
  LayoutVersionConflictError,
  restockBin,
  saveRackLayout,
  saveRoomFloorplan,
  scanKanbanBarcode,
  searchParts,
  startPickBin,
  submitBulkInventoryImport,
  toLayoutUpdatePayload,
  triggerBin
} from '../api/client';
import {
  AddRackModal,
  type NewRackSubmission
} from '../components/AddRackModal';
import {
  BinCatalogModal,
  type NewBinSubmission
} from '../components/BinCatalogModal';
import { BinInspector } from '../components/BinInspector';
import { InventoryImportModal } from '../components/InventoryImportModal';
import { RackCanvas } from '../components/RackCanvas';
import { RackNavigator } from '../components/RackNavigator';
import { RackSetupWizard } from '../components/RackSetupWizard';
import { RackToolbar } from '../components/RackToolbar';
import { RoomFloorplanCanvas } from '../components/RoomFloorplanCanvas';
import { RoomSelector } from '../components/RoomSelector';
import { playScanTone, useBarcodeScanner } from '../hooks/useBarcodeScanner';
import { useLayoutHistory } from '../hooks/useLayoutHistory';
import type {
  BarcodeScanMode,
  BinStateActionResponse,
  CatalogResponse,
  DirectoryRoom,
  DisplayUnit,
  KanbanBinLayout,
  PlanogramPanelContext,
  PlanogramViewMode,
  RackLayoutResponse,
  RackLayoutUpdatePayload,
  RoomFloorplanResponse,
  RoomFloorplanUpdatePayload
} from '../types/planogram';
import { effectiveFootprintMm, matchesBinSearch } from '../utils/geometry';
import {
  enqueueOfflineScan,
  isNetworkError,
  listOfflineScans,
  replayOfflineScans
} from '../utils/offlineQueue';
import {
  exportPaperInventoryWorksheetPdf,
  exportRackGuidePdf
} from '../utils/pdfExport';
import {
  rotatedFootprintMm,
  validateRoomFixturePlacement
} from '../utils/roomGeometry';

function extractErrorDetail(err: unknown, fallback: string): string {
  const axiosErr = err as { response?: { data?: { detail?: string } } };
  if (axiosErr?.response?.data?.detail) {
    return axiosErr.response.data.detail;
  }
  return err instanceof Error ? err.message : fallback;
}

export function PlanogramPanel({
  context
}: {
  context: InvenTreePluginContext;
}) {
  const pluginContext = (context.context ?? {}) as PlanogramPanelContext;
  const hostLocationId =
    context.model === ModelType.stocklocation && context.id
      ? Number(context.id)
      : null;
  const [activeRackPk, setActiveRackPk] = useState<number | null>(
    hostLocationId
  );
  const [activeRoomPk, setActiveRoomPk] = useState<number | null>(null);
  const [viewMode, setViewMode] = useState<PlanogramViewMode>(
    hostLocationId ? 'rack' : 'rooms'
  );
  const [showRackSetup, setShowRackSetup] = useState<boolean>(false);
  const [roomFloorplan, setRoomFloorplan] =
    useState<RoomFloorplanResponse | null>(null);
  const [roomLoading, setRoomLoading] = useState<boolean>(false);
  const [roomSaveError, setRoomSaveError] = useState<string | null>(null);
  const [directoryRooms, setDirectoryRooms] = useState<DirectoryRoom[]>([]);
  const [focusedShelfIndex, setFocusedShelfIndex] = useState<number | null>(
    null
  );
  const hasUserNavigatedRef = useRef<boolean>(false);
  const pendingRackFocusRef = useRef<{
    shelfIndex?: number | null;
    binLocationPk?: number | null;
  } | null>(null);
  const locationId = activeRackPk;
  const canEdit = Boolean(pluginContext.can_edit);
  const canPick = Boolean(pluginContext.can_pick ?? pluginContext.can_edit);
  const snapGridMm = Number(pluginContext.snap_grid_mm) || 10;

  const [editMode, setEditMode] = useState<boolean>(false);
  const [kioskScanMode, setKioskScanMode] = useState<boolean>(false);
  const [kioskActionMode, setKioskActionMode] =
    useState<BarcodeScanMode>('trigger');
  const [loading, setLoading] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [pendingOfflineCount, setPendingOfflineCount] = useState<number>(0);
  const [syncingOffline, setSyncingOffline] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflictLayout, setConflictLayout] =
    useState<RackLayoutResponse | null>(null);
  const [catalog, setCatalog] = useState<CatalogResponse>({
    racks: [],
    bins: []
  });
  const [addBinModalOpen, setAddBinModalOpen] = useState<boolean>(false);
  const [addRackModalOpen, setAddRackModalOpen] = useState<boolean>(false);
  const [importModalOpen, setImportModalOpen] = useState<boolean>(false);
  const [displayUnit, setDisplayUnit] = useState<DisplayUnit>(
    pluginContext.display_unit === 'mm' ? 'mm' : 'in'
  );
  const [showGoldenZone, setShowGoldenZone] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedBinPk, setSelectedBinPk] = useState<number | null>(null);

  const stageRef = useRef<Konva.Stage | null>(null);

  const {
    layout,
    canUndo,
    canRedo,
    isDirty,
    resetFromServer,
    pushDraft,
    undo,
    redo,
    discard
  } = useLayoutHistory(editMode);

  const loadLayout = useCallback(async () => {
    if (!locationId) {
      resetFromServer(null);
      return;
    }
    setLoading(true);
    setError(null);
    setSaveError(null);
    setConflictLayout(null);
    try {
      const data = await fetchRackLayout(context.api, Number(locationId));
      resetFromServer(data);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to load wire-rack planogram layout.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, [context.api, locationId, resetFromServer]);

  const loadDirectory = useCallback(async () => {
    try {
      const dir = await fetchRackDirectory(context.api);
      setDirectoryRooms(dir.rooms);
    } catch {
      // Directory is optional enhancement; keep panel functional if unavailable
    }
  }, [context.api]);

  const availableRooms = useMemo(() => directoryRooms, [directoryRooms]);
  const hasDiscoverableRoom = useMemo(
    () =>
      availableRooms.some(
        (room) =>
          room.racks.length > 0 ||
          (hostLocationId !== null && room.room_pk === hostLocationId)
      ),
    [availableRooms, hostLocationId]
  );

  const resolvedRoomPk = useMemo(() => {
    if (activeRoomPk !== null) {
      return activeRoomPk;
    }
    if (activeRackPk !== null) {
      const byRack = availableRooms.find((room) =>
        room.racks.some((r) => r.rack_pk === activeRackPk)
      );
      if (byRack?.room_pk != null) {
        return byRack.room_pk;
      }
    }
    if (hostLocationId !== null) {
      const byHost = availableRooms.find(
        (room) => room.room_pk === hostLocationId
      );
      if (byHost?.room_pk != null) {
        return byHost.room_pk;
      }
    }
    return availableRooms[0]?.room_pk ?? null;
  }, [activeRoomPk, activeRackPk, availableRooms, hostLocationId]);

  const loadRoomFloorplan = useCallback(
    async (roomPk: number | null) => {
      if (!roomPk) {
        setRoomFloorplan(null);
        return;
      }
      setRoomLoading(true);
      setRoomSaveError(null);
      try {
        const fp = await fetchRoomFloorplan(context.api, roomPk);
        setRoomFloorplan(fp);
      } catch (err: unknown) {
        setRoomSaveError(
          extractErrorDetail(err, 'Failed to load 2D room floorplan.')
        );
      } finally {
        setRoomLoading(false);
      }
    },
    [context.api]
  );

  useEffect(() => {
    hasUserNavigatedRef.current = false;
    pendingRackFocusRef.current = null;
    setShowRackSetup(false);
    setActiveRackPk(hostLocationId);
    setActiveRoomPk(null);
    setViewMode(hostLocationId ? 'rack' : 'rooms');
  }, [hostLocationId]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  // Default to Room Selector whenever opening a non-rack location (e.g. Hospital, Unit, or Room)
  useEffect(() => {
    if (
      !hasUserNavigatedRef.current &&
      !showRackSetup &&
      layout &&
      !layout.is_configured_rack &&
      hasDiscoverableRoom
    ) {
      setViewMode('rooms');
    }
  }, [layout, hasDiscoverableRoom, showRackSetup]);

  useEffect(() => {
    if (viewMode === 'room' && resolvedRoomPk !== null) {
      void loadRoomFloorplan(resolvedRoomPk);
    }
  }, [viewMode, resolvedRoomPk, loadRoomFloorplan]);

  useEffect(() => {
    const pending = pendingRackFocusRef.current;
    pendingRackFocusRef.current = null;
    setSelectedBinPk(pending?.binLocationPk ?? null);
    setFocusedShelfIndex(pending?.shelfIndex ?? null);
    setEditMode(false);
    void loadLayout();
  }, [loadLayout]);

  useEffect(() => {
    if (!canEdit) {
      return;
    }
    let active = true;
    fetchCatalog(context.api)
      .then((res) => {
        if (
          active &&
          res &&
          Array.isArray(res.racks) &&
          Array.isArray(res.bins)
        ) {
          setCatalog(res);
        }
      })
      .catch(() => {
        // Fallback presets inside RackSetupWizard cover catalog unavailability
      });
    return () => {
      active = false;
    };
  }, [canEdit, context.api]);

  const applyServerStateUpdate = useCallback(
    (result: BinStateActionResponse) => {
      if (!layout) {
        return;
      }
      const updatedLayout: RackLayoutResponse = {
        ...layout,
        bins: layout.bins.map((b) =>
          b.location_pk === result.location_pk
            ? {
                ...b,
                kanban_state: result.kanban_state,
                state_updated_at: result.state_updated_at,
                state_updated_by: result.state_updated_by
              }
            : b
        )
      };
      resetFromServer(updatedLayout);
      void loadDirectory();
    },
    [layout, loadDirectory, resetFromServer]
  );

  const syncOfflineQueue = useCallback(async () => {
    setSyncingOffline(true);
    try {
      const summary = await replayOfflineScans(context.api);
      setPendingOfflineCount(summary.remaining);
      if (summary.synced > 0) {
        notifications?.show?.({
          title: 'Offline Scans Synced',
          message: `Replayed ${summary.synced} queued scan${summary.synced === 1 ? '' : 's'} cleanly.`,
          color: 'green'
        });
        await loadLayout();
      }
    } finally {
      setSyncingOffline(false);
    }
  }, [context.api, loadLayout]);

  useEffect(() => {
    let active = true;
    listOfflineScans()
      .then((items) => {
        if (!active) {
          return;
        }
        setPendingOfflineCount(items.length);
        if (
          items.length > 0 &&
          (typeof navigator === 'undefined' || navigator.onLine)
        ) {
          void syncOfflineQueue();
        }
      })
      .catch(() => {});

    const handleOnline = () => {
      setIsOnline(true);
      void syncOfflineQueue();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      active = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [syncOfflineQueue]);

  const handleTriggerBin = useCallback(
    async (binLocationPk: number, forceStockout: boolean) => {
      setActionLoading(true);
      try {
        const res = await triggerBin(context.api, binLocationPk, {
          force_stockout: forceStockout,
          source: 'ui'
        });
        applyServerStateUpdate(res);
        if (res.duplicate) {
          notifications?.show?.({
            title: 'Already Triggered (Cooldown Guard)',
            message: `${res.bin_name} was recently triggered — duplicate request ignored.`,
            color: 'yellow'
          });
        } else {
          notifications?.show?.({
            title:
              res.kanban_state === 'STOCKOUT_ALERT'
                ? 'STAT Stockout Escalated'
                : 'Replenishment Triggered',
            message: `${res.part_name || res.bin_name} queued for ${res.bin_qty} units.`,
            color: res.kanban_state === 'STOCKOUT_ALERT' ? 'red' : 'orange'
          });
        }
      } catch (err: unknown) {
        if (isNetworkError(err)) {
          await enqueueOfflineScan({
            kind: 'trigger',
            binLocationPk,
            mode: 'trigger',
            forceStockout
          });
          const pending = await listOfflineScans();
          setPendingOfflineCount(pending.length);
          notifications?.show?.({
            title: 'Queued Offline',
            message: `Trigger for Bin #${binLocationPk} saved locally and will sync when Wi-Fi reconnects.`,
            color: 'yellow'
          });
          return;
        }
        notifications?.show?.({
          title: 'Trigger Failed',
          message: extractErrorDetail(err, 'Could not trigger replenishment.'),
          color: 'red'
        });
      } finally {
        setActionLoading(false);
      }
    },
    [applyServerStateUpdate, context.api]
  );

  const handleStartPickBin = useCallback(
    async (binLocationPk: number) => {
      setActionLoading(true);
      try {
        const res = await startPickBin(context.api, binLocationPk);
        applyServerStateUpdate(res);
        notifications?.show?.({
          title: 'Pick Started',
          message: `${res.part_name || res.bin_name} locked onto pick cart.`,
          color: 'blue'
        });
      } catch (err: unknown) {
        notifications?.show?.({
          title: 'Start Pick Failed',
          message: extractErrorDetail(err, 'Could not start pick.'),
          color: 'red'
        });
      } finally {
        setActionLoading(false);
      }
    },
    [applyServerStateUpdate, context.api]
  );

  const handleRestockBin = useCallback(
    async (
      binLocationPk: number,
      options: { batch_code?: string; expiry_date?: string | null }
    ) => {
      setActionLoading(true);
      try {
        const res = await restockBin(context.api, binLocationPk, options);
        applyServerStateUpdate(res);
        notifications?.show?.({
          title: 'Restock Confirmed',
          message: `${res.part_name || res.bin_name} is now STOCKED.`,
          color: 'green'
        });
      } catch (err: unknown) {
        notifications?.show?.({
          title: 'Restock Failed',
          message: extractErrorDetail(err, 'Could not confirm restock.'),
          color: 'red'
        });
      } finally {
        setActionLoading(false);
      }
    },
    [applyServerStateUpdate, context.api]
  );

  const handleBarcodeScan = useCallback(
    async (barcode: string) => {
      setActionLoading(true);
      try {
        const res = await scanKanbanBarcode(
          context.api,
          barcode,
          kioskActionMode
        );
        applyServerStateUpdate(res);
        setSelectedBinPk(res.location_pk);
        playScanTone(res.duplicate ? 'duplicate' : 'ok');
        notifications?.show?.({
          title: res.duplicate
            ? `Duplicate Scan Ignored (${res.barcode_payload})`
            : `Scanned ${res.barcode_payload} → ${res.kanban_state}`,
          message: `${res.part_name || res.bin_name} (${res.bin_qty} units)`,
          color: res.duplicate
            ? 'yellow'
            : res.kanban_state === 'STOCKOUT_ALERT'
              ? 'red'
              : res.kanban_state === 'STOCKED'
                ? 'green'
                : 'orange'
        });
      } catch (err: unknown) {
        if (isNetworkError(err)) {
          await enqueueOfflineScan({
            kind: 'barcode',
            barcode: barcode.trim().toUpperCase(),
            mode: kioskActionMode
          });
          const pending = await listOfflineScans();
          setPendingOfflineCount(pending.length);
          playScanTone('duplicate');
          notifications?.show?.({
            title: `Queued Offline (${barcode.trim().toUpperCase()})`,
            message:
              'Wi-Fi unavailable — scan saved in IndexedDB with timestamp and will auto-sync on reconnect.',
            color: 'yellow'
          });
          return;
        }
        playScanTone('error');
        notifications?.show?.({
          title: `Barcode Scan Error (${barcode})`,
          message: extractErrorDetail(err, 'Unable to process Kanban barcode.'),
          color: 'red'
        });
      } finally {
        setActionLoading(false);
      }
    },
    [applyServerStateUpdate, context.api, kioskActionMode]
  );

  useBarcodeScanner(!editMode && kioskScanMode, (barcode) => {
    void handleBarcodeScan(barcode);
  });

  const matchingBinCount = useMemo(() => {
    if (!layout || !Array.isArray(layout.bins)) {
      return 0;
    }
    return layout.bins.filter((bin) => matchesBinSearch(bin, searchQuery))
      .length;
  }, [layout, searchQuery]);

  const selectedBin: KanbanBinLayout | null = useMemo(() => {
    if (!layout || selectedBinPk === null) {
      return null;
    }
    return layout.bins.find((b) => b.location_pk === selectedBinPk) ?? null;
  }, [layout, selectedBinPk]);

  const selectedShelf = useMemo(() => {
    if (!layout || !selectedBin) {
      return null;
    }
    return (
      layout.shelves.find((s) => s.index === selectedBin.shelf_index) ?? null
    );
  }, [layout, selectedBin]);

  const handleMoveBin = useCallback(
    (locationPk: number, shelfIndex: number, xOffsetMm: number) => {
      pushDraft((current) => ({
        ...current,
        bins: current.bins.map((bin) =>
          bin.location_pk === locationPk
            ? { ...bin, shelf_index: shelfIndex, x_offset_mm: xOffsetMm }
            : bin
        )
      }));
    },
    [pushDraft]
  );

  const handleUpdateBin = useCallback(
    (updatedBin: KanbanBinLayout) => {
      pushDraft((current) => ({
        ...current,
        bins: current.bins.map((b) =>
          b.location_pk === updatedBin.location_pk ? updatedBin : b
        )
      }));
      notifications?.show?.({
        title: 'Draft Updated',
        message: `Updated ${updatedBin.name}. Click "Save Layout" to persist.`,
        color: 'blue'
      });
    },
    [pushDraft]
  );

  const handleSaveLayout = useCallback(async () => {
    if (!layout || !locationId) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    setConflictLayout(null);
    try {
      const payload = toLayoutUpdatePayload(layout);
      const saved = await saveRackLayout(
        context.api,
        Number(locationId),
        payload
      );
      resetFromServer(saved);
      notifications?.show?.({
        title: 'Planogram Saved',
        message: `Saved ${saved.rack_code} (layout v${saved.layout_version}).`,
        color: 'green'
      });
    } catch (err: unknown) {
      if (err instanceof LayoutVersionConflictError) {
        setConflictLayout(err.currentLayout);
        setSaveError(err.message);
      } else if (err instanceof LayoutValidationError) {
        setSaveError(err.conflicts.map((c) => c.message).join(' '));
      } else {
        setSaveError(
          err instanceof Error ? err.message : 'Failed to save rack layout.'
        );
      }
    } finally {
      setSaving(false);
    }
  }, [context.api, layout, locationId, resetFromServer]);

  const handleInitializeRack = useCallback(
    async (payload: RackLayoutUpdatePayload) => {
      if (!locationId) {
        return;
      }
      setSaving(true);
      setSaveError(null);
      try {
        const saved = await saveRackLayout(
          context.api,
          Number(locationId),
          payload
        );
        resetFromServer(saved);
        void loadDirectory();
        setEditMode(true);
        notifications?.show?.({
          title: 'Metro Rack Initialized',
          message: `${saved.rack_code} is ready for 2-bin Kanban placement.`,
          color: 'green'
        });
      } catch (err: unknown) {
        setSaveError(
          err instanceof Error ? err.message : 'Failed to initialize wire rack.'
        );
      } finally {
        setSaving(false);
      }
    },
    [context.api, locationId, resetFromServer]
  );

  const handleCreateBin = useCallback(
    async (submission: NewBinSubmission) => {
      if (!layout || !locationId) {
        return;
      }
      setSaving(true);
      setSaveError(null);
      try {
        const created = await createChildBinLocation(
          context.api,
          Number(locationId),
          submission.slotName,
          `Kanban Bin Slot (${submission.template.template_id})`
        );

        const { effectiveWidthMm, requiredDepthMm } = effectiveFootprintMm(
          submission.template.width_mm,
          submission.template.depth_mm,
          submission.layoutMode
        );

        const newBin: KanbanBinLayout = {
          location_pk: created.pk,
          name: created.name,
          barcode_payload: `KANBAN:${created.pk}`,
          shelf_index: submission.shelfIndex,
          x_offset_mm: submission.xOffsetMm,
          y_offset_mm: 0,
          width_mm: submission.template.width_mm,
          height_mm: submission.template.height_mm,
          depth_mm: submission.template.depth_mm,
          effective_width_mm: effectiveWidthMm,
          required_depth_mm: requiredDepthMm,
          bin_template_id: submission.template.template_id,
          layout_mode: submission.layoutMode,
          assigned_part: submission.assignedPart
            ? {
                pk: submission.assignedPart.pk,
                name: submission.assignedPart.name,
                IPN: submission.assignedPart.IPN,
                thumbnail: submission.assignedPart.thumbnail
              }
            : null,
          bin_qty: submission.binQty,
          kanban_state: 'STOCKED',
          state_updated_at: null,
          state_updated_by: null,
          mmis_item_number: submission.mmisItemNumber,
          warehouse_aisle: submission.warehouseAisle,
          clinical_synonyms: submission.clinicalSynonyms
        };

        const nextDraft: RackLayoutResponse = {
          ...layout,
          bins: [...layout.bins, newBin]
        };

        const saved = await saveRackLayout(
          context.api,
          Number(locationId),
          toLayoutUpdatePayload(nextDraft)
        );
        resetFromServer(saved);
        setSelectedBinPk(created.pk);
        notifications?.show?.({
          title: 'Kanban Bin Added',
          message: `Placed ${created.name} on Shelf S${submission.shelfIndex}.`,
          color: 'green'
        });
      } finally {
        setSaving(false);
      }
    },
    [context.api, layout, locationId, resetFromServer]
  );

  const handleDeleteBin = useCallback(
    async (binLocationPk: number) => {
      await deleteBinLocation(context.api, binLocationPk);
      setSelectedBinPk(null);
      notifications?.show?.({
        title: 'Bin Slot Deleted',
        message: `Removed StockLocation #${binLocationPk}.`,
        color: 'orange'
      });
      await loadLayout();
    },
    [context.api, loadLayout]
  );

  const handleExportPdf = useCallback(() => {
    if (!layout) {
      return;
    }
    let stageDataUrl: string | null = null;
    try {
      stageDataUrl =
        stageRef.current?.toDataURL({
          pixelRatio: 2,
          mimeType: 'image/png'
        }) ?? null;
    } catch {
      stageDataUrl = null;
    }
    exportRackGuidePdf({
      layout,
      stageDataUrl,
      displayUnit
    });
    notifications?.show?.({
      title: 'PDF Guide Exported',
      message: `Generated laminated rack guide for ${layout.rack_code || layout.rack_name}.`,
      color: 'teal'
    });
  }, [layout, displayUnit]);

  const handleToggleEditMode = useCallback(
    (nextEditMode: boolean) => {
      if (!nextEditMode && isDirty) {
        discard();
      }
      if (nextEditMode) {
        setKioskScanMode(false);
      }
      setEditMode(nextEditMode);
    },
    [discard, isDirty]
  );

  const handleSelectRackFromNavigator = useCallback(
    (
      nextRackPk: number,
      focus?: { shelfIndex?: number | null; binLocationPk?: number | null }
    ) => {
      if (isDirty) {
        notifications?.show?.({
          title: 'Unsaved Changes',
          message: 'Save or discard your layout edits before switching racks.',
          color: 'yellow'
        });
        return;
      }
      hasUserNavigatedRef.current = true;
      setShowRackSetup(false);
      const owningRoom = availableRooms.find((room) =>
        room.racks.some((r) => r.rack_pk === nextRackPk)
      );
      if (owningRoom?.room_pk != null) {
        setActiveRoomPk(owningRoom.room_pk);
      }
      if (nextRackPk === activeRackPk) {
        setFocusedShelfIndex(focus?.shelfIndex ?? null);
        setSelectedBinPk(focus?.binLocationPk ?? null);
      } else {
        pendingRackFocusRef.current = focus ?? null;
        setActiveRackPk(nextRackPk);
      }
      setViewMode('rack');
    },
    [activeRackPk, availableRooms, isDirty]
  );

  const handleOpenRoomSelector = useCallback(() => {
    if (isDirty) {
      notifications?.show?.({
        title: 'Unsaved Changes',
        message: 'Save or discard your layout edits before leaving this rack.',
        color: 'yellow'
      });
      return;
    }
    hasUserNavigatedRef.current = true;
    setShowRackSetup(false);
    setViewMode('rooms');
  }, [isDirty]);

  const handleOpenRoomFloorplan = useCallback(
    (nextRoomPk: number) => {
      if (isDirty) {
        notifications?.show?.({
          title: 'Unsaved Changes',
          message:
            'Save or discard your layout edits before returning to the room floorplan.',
          color: 'yellow'
        });
        return;
      }
      hasUserNavigatedRef.current = true;
      setShowRackSetup(false);
      setActiveRoomPk(nextRoomPk);
      setFocusedShelfIndex(null);
      setSelectedBinPk(null);
      setViewMode('room');
      void loadRoomFloorplan(nextRoomPk);
    },
    [isDirty, loadRoomFloorplan]
  );

  const handleSaveRoomFloorplan = useCallback(
    async (payload: RoomFloorplanUpdatePayload) => {
      if (!resolvedRoomPk) {
        return;
      }
      setSaving(true);
      setRoomSaveError(null);
      try {
        const saved = await saveRoomFloorplan(
          context.api,
          resolvedRoomPk,
          payload
        );
        setRoomFloorplan(saved);
        void loadDirectory();
        notifications?.show?.({
          title: 'Room Floorplan Saved',
          message: `Saved ${saved.room_name} 2D floorplan (v${saved.layout_version}).`,
          color: 'green'
        });
      } catch (err: unknown) {
        setRoomSaveError(
          extractErrorDetail(err, 'Failed to save room floorplan.')
        );
      } finally {
        setSaving(false);
      }
    },
    [context.api, loadDirectory, resolvedRoomPk]
  );

  const handleCreateRackInRoom = useCallback(
    async (submission: NewRackSubmission) => {
      if (!resolvedRoomPk) {
        return;
      }
      setSaving(true);
      setRoomSaveError(null);
      try {
        // 1. Create child StockLocation under the Supply Room via native InvenTree API
        const created = await createChildBinLocation(
          context.api,
          resolvedRoomPk,
          submission.name,
          submission.description
        );

        // 2. Initialize the new StockLocation as a Metro wire_rack planogram
        await saveRackLayout(context.api, created.pk, submission.layoutPayload);

        // 3. Place the newly created rack into the first open spot on the 2D floorplan
        if (roomFloorplan) {
          const dims = submission.layoutPayload.dimensions_mm;
          const foot = rotatedFootprintMm(
            dims.width,
            dims.depth,
            submission.rotationDeg
          );
          const grid = Math.max(50, roomFloorplan.grid_mm || 100);
          let chosenX = 150;
          let chosenY = 150;
          let found = false;

          outer: for (
            let y = 100;
            y <=
            Math.max(100, roomFloorplan.dimensions_mm.depth - foot.depthMm);
            y += grid
          ) {
            for (
              let x = 100;
              x <=
              Math.max(100, roomFloorplan.dimensions_mm.width - foot.widthMm);
              x += grid
            ) {
              const check = validateRoomFixturePlacement(
                {
                  location_pk: created.pk,
                  x_mm: x,
                  y_mm: y,
                  width_mm: dims.width,
                  depth_mm: dims.depth,
                  rotation_deg: submission.rotationDeg
                },
                roomFloorplan.fixtures,
                roomFloorplan.dimensions_mm
              );
              if (check.valid) {
                chosenX = x;
                chosenY = y;
                found = true;
                break outer;
              }
            }
          }

          if (found) {
            try {
              const updatedFloorplan = await saveRoomFloorplan(
                context.api,
                resolvedRoomPk,
                {
                  layout_version: roomFloorplan.layout_version,
                  dimensions_mm: roomFloorplan.dimensions_mm,
                  grid_mm: roomFloorplan.grid_mm,
                  door_wall: roomFloorplan.door_wall,
                  door_offset_mm: roomFloorplan.door_offset_mm,
                  door_width_mm: roomFloorplan.door_width_mm,
                  walls: roomFloorplan.walls,
                  fixtures: [
                    ...roomFloorplan.fixtures.map((f) => ({
                      location_pk: f.location_pk,
                      x_mm: f.x_mm,
                      y_mm: f.y_mm,
                      rotation_deg: f.rotation_deg
                    })),
                    {
                      location_pk: created.pk,
                      x_mm: chosenX,
                      y_mm: chosenY,
                      rotation_deg: submission.rotationDeg
                    }
                  ]
                }
              );
              setRoomFloorplan(updatedFloorplan);
            } catch {
              // If floorplan placement couldn't auto-save (e.g. room is tight), reload floorplan cleanly
              await loadRoomFloorplan(resolvedRoomPk);
            }
          } else {
            await loadRoomFloorplan(resolvedRoomPk);
          }
        } else {
          await loadRoomFloorplan(resolvedRoomPk);
        }

        await loadDirectory();
        notifications?.show?.({
          title: 'Wire Rack Added',
          message: `Created ${created.name} inside ${roomFloorplan?.room_name || 'supply room'}.`,
          color: 'green'
        });
      } finally {
        setSaving(false);
      }
    },
    [
      context.api,
      loadDirectory,
      loadRoomFloorplan,
      resolvedRoomPk,
      roomFloorplan
    ]
  );

  const navigatorBar = (
    <RackNavigator
      rooms={availableRooms}
      activeRoomPk={resolvedRoomPk}
      activeRackPk={activeRackPk}
      hostLocationPk={hostLocationId}
      activeShelves={layout?.is_configured_rack ? layout.shelves : []}
      focusedShelfIndex={focusedShelfIndex}
      viewMode={viewMode}
      isDirty={isDirty}
      onOpenRoomSelector={handleOpenRoomSelector}
      onOpenRoomFloorplan={handleOpenRoomFloorplan}
      onSelectRack={(rackPk) => handleSelectRackFromNavigator(rackPk)}
      onSelectShelf={setFocusedShelfIndex}
      onOpenHostLocation={(rackPk) =>
        context.navigate(`/stock/location/${rackPk}/`)
      }
    />
  );

  const importWizardModal = canEdit ? (
    <InventoryImportModal
      opened={importModalOpen}
      onClose={() => setImportModalOpen(false)}
      displayUnit={displayUnit}
      onDownloadTemplateCsv={() => fetchImportTemplateCsv(context.api)}
      onSubmitImport={(opts) => submitBulkInventoryImport(context.api, opts)}
      onImportCommitted={() => {
        void loadDirectory();
        if (resolvedRoomPk !== null) {
          void loadRoomFloorplan(resolvedRoomPk);
        }
        if (locationId) {
          void loadLayout();
        }
      }}
    />
  ) : null;

  if (viewMode === 'rooms') {
    return (
      <Stack gap='sm'>
        {navigatorBar}
        <RoomSelector
          rooms={availableRooms}
          hostLocationPk={hostLocationId}
          hostLocationName={layout?.rack_name}
          canEdit={canEdit}
          canInitializeHostAsRack={Boolean(
            hostLocationId && layout && !layout.is_configured_rack
          )}
          onSelectRoom={handleOpenRoomFloorplan}
          onSelectRackDirect={(rackPk) => handleSelectRackFromNavigator(rackPk)}
          onOpenBulkImport={
            canEdit ? () => setImportModalOpen(true) : undefined
          }
          onPrintPaperWorksheet={() => exportPaperInventoryWorksheetPdf({})}
          onShowRackSetupWizard={() => {
            hasUserNavigatedRef.current = true;
            setShowRackSetup(true);
            setActiveRackPk(hostLocationId);
            setViewMode('rack');
          }}
        />
        {importWizardModal}
      </Stack>
    );
  }

  if (viewMode === 'room') {
    return (
      <Stack gap='sm'>
        {navigatorBar}
        {roomLoading && !roomFloorplan ? (
          <Center py='xl'>
            <Stack align='center' gap='xs'>
              <Loader size='md' />
              <Text size='sm' c='dimmed'>
                Loading 2D supply room floorplan...
              </Text>
            </Stack>
          </Center>
        ) : roomFloorplan ? (
          <RoomFloorplanCanvas
            floorplan={roomFloorplan}
            displayUnit={displayUnit}
            onChangeDisplayUnit={setDisplayUnit}
            canEdit={canEdit}
            isSaving={saving}
            saveError={roomSaveError}
            searchQuery={searchQuery}
            onChangeSearchQuery={setSearchQuery}
            onOpenRack={handleSelectRackFromNavigator}
            onSaveFloorplan={handleSaveRoomFloorplan}
            onRefresh={() => void loadRoomFloorplan(resolvedRoomPk)}
            onOpenAddRack={
              canEdit ? () => setAddRackModalOpen(true) : undefined
            }
            onOpenBulkImport={
              canEdit ? () => setImportModalOpen(true) : undefined
            }
            onPrintBlankWorksheet={() => exportPaperInventoryWorksheetPdf({})}
          />
        ) : (
          <Alert color='blue' title='2D Supply Room Map'>
            Select a supply room containing configured Metro racks to view its
            2D floorplan.
          </Alert>
        )}
        {canEdit && roomFloorplan && (
          <AddRackModal
            opened={addRackModalOpen}
            onClose={() => setAddRackModalOpen(false)}
            roomName={roomFloorplan.room_name}
            existingRackCount={roomFloorplan.fixtures.length}
            rackTemplates={catalog.racks}
            displayUnit={displayUnit}
            isSubmitting={saving}
            onCreateRack={handleCreateRackInRoom}
          />
        )}
        {importWizardModal}
      </Stack>
    );
  }

  if (!locationId) {
    return (
      <Stack gap='sm'>
        {navigatorBar}
        <Alert color='blue' title='Rack Planogram'>
          Select a Room and Wire Rack above, or open a StockLocation to view its
          planogram.
        </Alert>
      </Stack>
    );
  }

  if (loading && !layout) {
    return (
      <Center py='xl'>
        <Stack align='center' gap='xs'>
          <Loader size='md' />
          <Text size='sm' c='dimmed'>
            Loading Metro wire-rack planogram...
          </Text>
        </Stack>
      </Center>
    );
  }

  if (error) {
    return (
      <Alert color='red' title='Unable to Load Planogram'>
        <Stack gap='xs'>
          <Text size='sm'>{error}</Text>
          <Button size='xs' variant='light' onClick={() => void loadLayout()}>
            Retry
          </Button>
        </Stack>
      </Alert>
    );
  }

  if (!layout) {
    return null;
  }

  if (!layout.is_configured_rack) {
    return (
      <Stack gap='md'>
        {navigatorBar}
        <Paper withBorder radius='md' p='md'>
          <Stack gap='md'>
            <Group justify='space-between' align='center'>
              <Title order={4}>{layout.rack_name}</Title>
              <Badge color='gray' variant='light'>
                Not Configured as Wire Rack
              </Badge>
            </Group>

            {layout.child_racks.length > 0 ? (
              <Stack gap='xs'>
                <Text size='sm' fw={600}>
                  Wire Racks Inside This Location ({layout.child_racks.length}):
                </Text>
                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='sm'>
                  {layout.child_racks.map((rack) => (
                    <Paper key={rack.pk} withBorder p='sm' radius='sm'>
                      <Group justify='space-between' align='center'>
                        <Stack gap={2}>
                          <Text fw={600} size='sm'>
                            {rack.rack_code}
                          </Text>
                          {rack.description && (
                            <Text size='xs' c='dimmed'>
                              {rack.description}
                            </Text>
                          )}
                        </Stack>
                        <Button
                          size='xs'
                          variant='light'
                          onClick={() => handleSelectRackFromNavigator(rack.pk)}
                        >
                          Open Rack
                        </Button>
                      </Group>
                    </Paper>
                  ))}
                </SimpleGrid>
              </Stack>
            ) : (
              <Text size='sm' c='dimmed'>
                This StockLocation is not configured as a <code>wire_rack</code>{' '}
                node yet.
              </Text>
            )}
          </Stack>
        </Paper>

        {canEdit && (
          <RackSetupWizard
            locationName={layout.rack_name}
            rackTemplates={catalog.racks}
            displayUnit={displayUnit}
            isSubmitting={saving}
            error={saveError}
            onInitializeRack={handleInitializeRack}
          />
        )}
      </Stack>
    );
  }

  return (
    <Stack gap='sm'>
      {navigatorBar}
      <RackToolbar
        layout={layout}
        displayUnit={displayUnit}
        onChangeDisplayUnit={setDisplayUnit}
        showGoldenZone={showGoldenZone}
        onToggleGoldenZone={setShowGoldenZone}
        kioskScanMode={kioskScanMode}
        onToggleKioskScanMode={setKioskScanMode}
        kioskActionMode={kioskActionMode}
        onChangeKioskActionMode={setKioskActionMode}
        onSubmitManualBarcode={(code) => void handleBarcodeScan(code)}
        isOnline={isOnline}
        pendingOfflineCount={pendingOfflineCount}
        isSyncingOffline={syncingOffline}
        onSyncOfflineNow={() => void syncOfflineQueue()}
        searchQuery={searchQuery}
        onChangeSearchQuery={setSearchQuery}
        matchingBinCount={matchingBinCount}
        canEdit={canEdit}
        canPick={canPick}
        editMode={editMode}
        onToggleEditMode={handleToggleEditMode}
        canUndo={canUndo}
        canRedo={canRedo}
        isDirty={isDirty}
        isSaving={saving}
        onUndo={undo}
        onRedo={redo}
        onSaveLayout={() => void handleSaveLayout()}
        onDiscardChanges={discard}
        onOpenAddBinModal={() => setAddBinModalOpen(true)}
        onExportPdf={handleExportPdf}
        onOpenLabelPrint={() =>
          context.navigate(`/stock/location/${layout.rack_pk}/sublocations/`)
        }
        isRefreshing={loading}
        onRefresh={() => void loadLayout()}
      />

      {saveError && (
        <Alert
          color='red'
          title={
            conflictLayout
              ? 'Concurrent Edit Conflict (409)'
              : 'Layout Save Error'
          }
        >
          <Group justify='space-between' align='center' wrap='wrap'>
            <Text size='sm'>{saveError}</Text>
            {conflictLayout && (
              <Button
                size='xs'
                color='red'
                variant='light'
                onClick={() => {
                  resetFromServer(conflictLayout);
                  setConflictLayout(null);
                  setSaveError(null);
                }}
              >
                Reload Latest (v{conflictLayout.layout_version})
              </Button>
            )}
          </Group>
        </Alert>
      )}

      <RackCanvas
        layout={layout}
        displayUnit={displayUnit}
        showGoldenZone={showGoldenZone}
        searchQuery={searchQuery}
        selectedBinPk={selectedBinPk}
        focusedShelfIndex={focusedShelfIndex}
        editMode={editMode}
        snapGridMm={snapGridMm}
        stageRef={stageRef}
        onSelectBin={(bin) => setSelectedBinPk(bin.location_pk)}
        onMoveBin={handleMoveBin}
        onInvalidDrop={(reason) => {
          notifications?.show?.({
            title: 'Invalid Drop Position',
            message: reason,
            color: 'red'
          });
        }}
      />

      <BinInspector
        bin={selectedBin}
        allBins={layout.bins}
        rackDimensions={layout.dimensions_mm}
        shelves={layout.shelves}
        shelf={selectedShelf}
        displayUnit={displayUnit}
        editMode={editMode}
        canPick={canPick}
        actionLoading={actionLoading}
        onClose={() => setSelectedBinPk(null)}
        onNavigateToPart={(partPk) => context.navigate(`/part/${partPk}/`)}
        onPrintBinLabel={(binPk) =>
          context.navigate(`/stock/location/${binPk}/`)
        }
        onSearchParts={(query) => searchParts(context.api, query)}
        onUpdateBin={handleUpdateBin}
        onDeleteBin={canEdit ? handleDeleteBin : undefined}
        onTriggerBin={handleTriggerBin}
        onStartPickBin={canPick ? handleStartPickBin : undefined}
        onRestockBin={canPick ? handleRestockBin : undefined}
      />

      {canEdit && (
        <BinCatalogModal
          opened={addBinModalOpen}
          onClose={() => setAddBinModalOpen(false)}
          layout={layout}
          binCatalog={catalog.bins}
          displayUnit={displayUnit}
          snapGridMm={snapGridMm}
          preferredShelfIndex={focusedShelfIndex}
          isSubmitting={saving}
          onSearchParts={(query) => searchParts(context.api, query)}
          onCreateBin={handleCreateBin}
        />
      )}
    </Stack>
  );
}

/**
 * InvenTree UI entrypoint for the StockLocation Rack Planogram panel.
 */
export function renderPlanogramPanel(context: InvenTreePluginContext) {
  checkPluginVersion(context);
  return <PlanogramPanel context={context} />;
}
