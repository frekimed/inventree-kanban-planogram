import {
  Alert,
  Badge,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useState } from 'react';
import type {
  BarcodeScanMode,
  DisplayUnit,
  RackLayoutResponse
} from '../types/planogram';
import { formatDimension } from '../utils/geometry';

export interface RackToolbarProps {
  layout: RackLayoutResponse;
  displayUnit: DisplayUnit;
  onChangeDisplayUnit: (unit: DisplayUnit) => void;
  showGoldenZone: boolean;
  onToggleGoldenZone: (show: boolean) => void;
  kioskScanMode: boolean;
  onToggleKioskScanMode: (enabled: boolean) => void;
  kioskActionMode: BarcodeScanMode;
  onChangeKioskActionMode: (mode: BarcodeScanMode) => void;
  onSubmitManualBarcode: (barcode: string) => void;
  isOnline: boolean;
  pendingOfflineCount: number;
  isSyncingOffline: boolean;
  onSyncOfflineNow: () => void;
  searchQuery: string;
  onChangeSearchQuery: (query: string) => void;
  matchingBinCount: number;
  canEdit: boolean;
  canPick: boolean;
  editMode: boolean;
  onToggleEditMode: (editing: boolean) => void;
  canUndo: boolean;
  canRedo: boolean;
  isDirty: boolean;
  isSaving: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSaveLayout: () => void;
  onDiscardChanges: () => void;
  onOpenAddBinModal: () => void;
  onExportPdf: () => void;
  onOpenLabelPrint: () => void;
  isRefreshing: boolean;
  onRefresh: () => void;
}

export function RackToolbar({
  layout,
  displayUnit,
  onChangeDisplayUnit,
  showGoldenZone,
  onToggleGoldenZone,
  kioskScanMode,
  onToggleKioskScanMode,
  kioskActionMode,
  onChangeKioskActionMode,
  onSubmitManualBarcode,
  isOnline,
  pendingOfflineCount,
  isSyncingOffline,
  onSyncOfflineNow,
  searchQuery,
  onChangeSearchQuery,
  matchingBinCount,
  canEdit,
  canPick,
  editMode,
  onToggleEditMode,
  canUndo,
  canRedo,
  isDirty,
  isSaving,
  onUndo,
  onRedo,
  onSaveLayout,
  onDiscardChanges,
  onOpenAddBinModal,
  onExportPdf,
  onOpenLabelPrint,
  isRefreshing,
  onRefresh
}: RackToolbarProps) {
  const [manualBarcode, setManualBarcode] = useState<string>('');
  const dims = layout.dimensions_mm;
  const bins = Array.isArray(layout.bins) ? layout.bins : [];
  const openTriggers = bins.filter(
    (b) => b.kanban_state === 'TRIGGERED' || b.kanban_state === 'STOCKOUT_ALERT'
  ).length;
  const stockoutCount = bins.filter(
    (b) => b.kanban_state === 'STOCKOUT_ALERT'
  ).length;

  const submitManual = () => {
    const trimmed = manualBarcode.trim();
    if (!trimmed) {
      return;
    }
    onSubmitManualBarcode(trimmed);
    setManualBarcode('');
  };

  return (
    <Stack gap='xs'>
      <Paper withBorder radius='md' p='sm'>
        <Stack gap='sm'>
          <Group justify='space-between' align='center' wrap='wrap'>
            <Group gap='sm' align='center' wrap='wrap'>
              <Title order={4}>{layout.rack_code || layout.rack_name}</Title>
              {dims && (
                <Badge variant='light' color='gray'>
                  Metro {formatDimension(dims.width, displayUnit)} W &times;{' '}
                  {formatDimension(dims.depth, displayUnit)} D &times;{' '}
                  {formatDimension(dims.height, displayUnit)} H
                </Badge>
              )}
              <Badge variant='outline' color='blue'>
                v{layout.layout_version}
              </Badge>
              {canEdit ? (
                <SegmentedControl
                  size='xs'
                  color='blue'
                  value={editMode ? 'edit' : 'clinical'}
                  onChange={(val) => onToggleEditMode(val === 'edit')}
                  data={[
                    { label: 'Clinical View', value: 'clinical' },
                    { label: 'Design / Edit Mode', value: 'edit' }
                  ]}
                />
              ) : (
                <Badge variant='light' color='gray'>
                  Clinical Read-Only
                </Badge>
              )}
            </Group>

            <Group gap='xs' wrap='wrap'>
              {stockoutCount > 0 && (
                <Badge color='red' variant='filled'>
                  {stockoutCount} STAT Stockout
                </Badge>
              )}
              {openTriggers > 0 && (
                <Badge color='orange' variant='light'>
                  {openTriggers} Open Trigger{openTriggers === 1 ? '' : 's'}
                </Badge>
              )}
              <Button
                size='xs'
                variant='light'
                color='blue'
                onClick={onExportPdf}
              >
                Export PDF Guide
              </Button>
              <Button
                size='xs'
                variant='light'
                color='blue'
                onClick={onOpenLabelPrint}
              >
                Bin Labels
              </Button>
              <Button
                size='xs'
                variant='light'
                color='blue'
                loading={isRefreshing}
                onClick={onRefresh}
              >
                Refresh
              </Button>
            </Group>
          </Group>

          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Group gap='xs' style={{ flex: 1, minWidth: 260 }}>
              <TextInput
                aria-label='Find item on rack'
                placeholder='Find item, MMIS #, or synonym (e.g. 4x4 gauze)...'
                value={searchQuery}
                onChange={(event) =>
                  onChangeSearchQuery(event.currentTarget.value)
                }
                style={{ flex: 1, minWidth: 220 }}
                size='sm'
              />
              {searchQuery.trim().length > 0 && (
                <>
                  <Badge
                    color={matchingBinCount > 0 ? 'blue' : 'red'}
                    variant='light'
                    size='lg'
                  >
                    {matchingBinCount} / {bins.length} matching
                  </Badge>
                  <Button
                    size='xs'
                    variant='subtle'
                    onClick={() => onChangeSearchQuery('')}
                  >
                    Clear
                  </Button>
                </>
              )}
            </Group>

            <Group gap='sm' wrap='wrap'>
              {editMode && (
                <Group gap='xs' wrap='nowrap'>
                  <Button size='xs' color='blue' onClick={onOpenAddBinModal}>
                    + Add Bin
                  </Button>
                  <Button
                    size='xs'
                    variant='default'
                    disabled={!canUndo}
                    onClick={onUndo}
                    title='Undo (Ctrl+Z)'
                  >
                    Undo
                  </Button>
                  <Button
                    size='xs'
                    variant='default'
                    disabled={!canRedo}
                    onClick={onRedo}
                    title='Redo (Ctrl+Y)'
                  >
                    Redo
                  </Button>
                </Group>
              )}

              {!editMode && (
                <Switch
                  label='Kiosk Scan Mode'
                  checked={kioskScanMode}
                  onChange={(event) =>
                    onToggleKioskScanMode(event.currentTarget.checked)
                  }
                  size='sm'
                />
              )}

              <Switch
                label='Golden Zone'
                checked={showGoldenZone}
                onChange={(event) =>
                  onToggleGoldenZone(event.currentTarget.checked)
                }
                size='sm'
              />

              <Group gap={6} wrap='nowrap'>
                <Text size='xs' c='dimmed'>
                  Units:
                </Text>
                <SegmentedControl
                  size='xs'
                  color='blue'
                  value={displayUnit}
                  onChange={(val) => onChangeDisplayUnit(val as DisplayUnit)}
                  data={[
                    { label: 'in', value: 'in' },
                    { label: 'mm', value: 'mm' }
                  ]}
                />
              </Group>
            </Group>
          </Group>
        </Stack>
      </Paper>

      {/* Offline / Pending IndexedDB Sync Banner */}
      {(!isOnline || pendingOfflineCount > 0) && (
        <Alert
          aria-live='polite'
          color={!isOnline ? 'red' : 'orange'}
          variant='light'
          title={
            !isOnline
              ? 'Offline Mode — Scans Queued Locally'
              : `Pending Offline Scans (${pendingOfflineCount} queued)`
          }
        >
          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Group gap='xs'>
              <Badge color={!isOnline ? 'red' : 'orange'} variant='filled'>
                {pendingOfflineCount} queued
              </Badge>
              <Text size='sm'>
                {!isOnline
                  ? 'Wi-Fi disconnected. Scans captured now are saved in IndexedDB with original timestamps and will auto-sync on reconnect.'
                  : 'Connectivity restored. Ready to replay queued scans with original timestamps.'}
              </Text>
            </Group>
            {isOnline && pendingOfflineCount > 0 && (
              <Button
                mih={44}
                size='sm'
                color='orange'
                loading={isSyncingOffline}
                onClick={onSyncOfflineNow}
              >
                Sync Now
              </Button>
            )}
          </Group>
        </Alert>
      )}

      {/* Active Kiosk Barcode Scanner Strip */}
      {!editMode && kioskScanMode && (
        <Alert
          aria-live='polite'
          color='blue'
          variant='light'
          title='Kiosk HID Barcode Scanner Active'
        >
          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Group gap='xs' wrap='wrap'>
              <Badge color='blue' variant='filled'>
                Listening for KANBAN:&lt;pk&gt;
              </Badge>
              {canPick && (
                <SegmentedControl
                  size='xs'
                  value={kioskActionMode}
                  onChange={(val) =>
                    onChangeKioskActionMode(val as BarcodeScanMode)
                  }
                  data={[
                    { label: 'Trigger Empty', value: 'trigger' },
                    { label: 'Put-Away Restock', value: 'restock' }
                  ]}
                />
              )}
            </Group>
            <Group gap='xs'>
              <TextInput
                aria-label='Manual Kanban barcode input'
                size='sm'
                placeholder='Scan or enter KANBAN:101...'
                value={manualBarcode}
                onChange={(e) => setManualBarcode(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitManual();
                  }
                }}
              />
              <Button
                mih={44}
                size='sm'
                variant='filled'
                onClick={submitManual}
              >
                Submit Scan
              </Button>
            </Group>
          </Group>
        </Alert>
      )}

      {/* Sticky Amber Dirty State Guard Banner */}
      {isDirty && (
        <Alert
          color='yellow'
          variant='light'
          style={{ position: 'sticky', top: 8, zIndex: 20 }}
          title='Unsaved Planogram Changes'
        >
          <Group justify='space-between' align='center' wrap='wrap'>
            <Text size='sm'>
              You have unsaved bin positions or slot edits. Save to validate
              geometry on the server and increment layout version.
            </Text>
            <Group gap='xs'>
              <Button
                size='xs'
                variant='default'
                disabled={isSaving}
                onClick={onDiscardChanges}
              >
                Discard
              </Button>
              <Button
                size='xs'
                color='orange'
                loading={isSaving}
                onClick={onSaveLayout}
              >
                Save Layout
              </Button>
            </Group>
          </Group>
        </Alert>
      )}
    </Stack>
  );
}
