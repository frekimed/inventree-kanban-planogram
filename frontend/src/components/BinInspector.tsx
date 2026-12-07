import {
  Alert,
  Badge,
  Button,
  Divider,
  Drawer,
  Group,
  Image,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useEffect, useState } from 'react';
import type {
  AssignedPartSummary,
  DisplayUnit,
  KanbanBinLayout,
  LayoutMode,
  PartSearchResult,
  RackDimensionsMm,
  ShelfSpec
} from '../types/planogram';
import {
  effectiveFootprintMm,
  formatDimension,
  formatLayoutMode,
  validateBinPlacement
} from '../utils/geometry';
import { BIN_STATUS_STYLES } from '../utils/statusStyles';

export interface BinInspectorProps {
  bin: KanbanBinLayout | null;
  allBins: KanbanBinLayout[];
  rackDimensions: RackDimensionsMm | null;
  shelves: ShelfSpec[];
  shelf: ShelfSpec | null;
  displayUnit: DisplayUnit;
  editMode: boolean;
  canPick: boolean;
  actionLoading: boolean;
  onClose: () => void;
  onNavigateToPart?: (partPk: number) => void;
  onPrintBinLabel?: (binLocationPk: number) => void;
  onSearchParts?: (query: string) => Promise<PartSearchResult[]>;
  onUpdateBin?: (updated: KanbanBinLayout) => void;
  onDeleteBin?: (binLocationPk: number) => Promise<void>;
  onTriggerBin?: (
    binLocationPk: number,
    forceStockout: boolean
  ) => Promise<void>;
  onStartPickBin?: (binLocationPk: number) => Promise<void>;
  onRestockBin?: (
    binLocationPk: number,
    options: { batch_code?: string; expiry_date?: string | null }
  ) => Promise<void>;
}

export function BinInspector({
  bin,
  allBins,
  rackDimensions,
  shelves,
  shelf,
  displayUnit,
  editMode,
  canPick,
  actionLoading,
  onClose,
  onNavigateToPart,
  onPrintBinLabel,
  onSearchParts,
  onUpdateBin,
  onDeleteBin,
  onTriggerBin,
  onStartPickBin,
  onRestockBin
}: BinInspectorProps) {
  const [draftPart, setDraftPart] = useState<AssignedPartSummary | null>(null);
  const [draftQty, setDraftQty] = useState<number>(0);
  const [draftLayoutMode, setDraftLayoutMode] =
    useState<LayoutMode>('front_back_2bin');
  const [draftShelfIndex, setDraftShelfIndex] = useState<number>(1);
  const [draftXOffsetMm, setDraftXOffsetMm] = useState<number>(0);
  const [draftMmis, setDraftMmis] = useState<string>('');
  const [draftAisle, setDraftAisle] = useState<string>('');
  const [draftSynonyms, setDraftSynonyms] = useState<string>('');
  const [partQuery, setPartQuery] = useState<string>('');
  const [partResults, setPartResults] = useState<PartSearchResult[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [restockBatchCode, setRestockBatchCode] = useState<string>('');
  const [restockExpiryDate, setRestockExpiryDate] = useState<string>('');

  useEffect(() => {
    if (!bin) {
      return;
    }
    setDraftPart(bin.assigned_part);
    setDraftQty(bin.bin_qty);
    setDraftLayoutMode(bin.layout_mode);
    setDraftShelfIndex(bin.shelf_index);
    setDraftXOffsetMm(bin.x_offset_mm);
    setDraftMmis(bin.mmis_item_number);
    setDraftAisle(bin.warehouse_aisle);
    setDraftSynonyms(bin.clinical_synonyms.join(', '));
    setPartQuery('');
    setPartResults([]);
    setValidationError(null);
    setConfirmDelete(false);
    setRestockBatchCode('');
    setRestockExpiryDate('');
  }, [bin]);

  if (!bin) {
    return (
      <Drawer
        opened={false}
        onClose={onClose}
        position='right'
        title='Bin Inspector'
      />
    );
  }

  const statusStyle = BIN_STATUS_STYLES[bin.kanban_state];
  const part = bin.assigned_part;

  const handleSearch = async () => {
    if (!onSearchParts || !partQuery.trim()) {
      return;
    }
    try {
      const results = await onSearchParts(partQuery);
      setPartResults(results);
    } catch {
      setPartResults([]);
    }
  };

  const handleApplyEdit = () => {
    if (!rackDimensions || !onUpdateBin) {
      return;
    }

    const validation = validateBinPlacement(
      {
        location_pk: bin.location_pk,
        shelf_index: draftShelfIndex,
        x_offset_mm: Math.round(draftXOffsetMm),
        width_mm: bin.width_mm,
        height_mm: bin.height_mm,
        depth_mm: bin.depth_mm,
        layout_mode: draftLayoutMode
      },
      allBins,
      rackDimensions,
      shelves
    );

    if (!validation.valid) {
      setValidationError(
        validation.message ??
          'Bin placement violates rack geometry constraints.'
      );
      return;
    }

    const { effectiveWidthMm, requiredDepthMm } = effectiveFootprintMm(
      bin.width_mm,
      bin.depth_mm,
      draftLayoutMode
    );

    setValidationError(null);
    onUpdateBin({
      ...bin,
      shelf_index: draftShelfIndex,
      x_offset_mm: Math.round(draftXOffsetMm),
      layout_mode: draftLayoutMode,
      effective_width_mm: effectiveWidthMm,
      required_depth_mm: requiredDepthMm,
      assigned_part: draftPart,
      bin_qty: Math.max(0, Math.round(draftQty)),
      mmis_item_number: draftMmis.trim(),
      warehouse_aisle: draftAisle.trim(),
      clinical_synonyms: draftSynonyms
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    });
  };

  const handleConfirmDelete = async () => {
    if (!onDeleteBin) {
      return;
    }
    setDeleting(true);
    try {
      await onDeleteBin(bin.location_pk);
      onClose();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <Drawer
      opened={Boolean(bin)}
      onClose={onClose}
      position='right'
      size='md'
      title={
        <Group gap='xs'>
          <Title order={5}>{bin.name}</Title>
          <Badge color={statusStyle.mantineColor} variant='filled'>
            {statusStyle.badgeGlyph} {statusStyle.label}
          </Badge>
        </Group>
      }
    >
      <Stack gap='md'>
        {/* Assigned Supply SKU */}
        {!editMode ? (
          part ? (
            <Paper withBorder p='sm' radius='md'>
              <Group align='flex-start' wrap='nowrap'>
                {part.thumbnail && (
                  <Image
                    src={part.thumbnail}
                    alt={part.name}
                    w={56}
                    h={56}
                    radius='sm'
                    fit='contain'
                  />
                )}
                <Stack gap={4} style={{ flex: 1 }}>
                  <Text fw={700} size='sm'>
                    {part.name}
                  </Text>
                  <Group gap='xs'>
                    {part.IPN && (
                      <Badge size='xs' variant='outline' color='gray'>
                        IPN: {part.IPN}
                      </Badge>
                    )}
                    {bin.mmis_item_number && (
                      <Badge size='xs' variant='light' color='indigo'>
                        MMIS: {bin.mmis_item_number}
                      </Badge>
                    )}
                  </Group>
                  <Text size='sm'>
                    Replenishment Qty (per bin):{' '}
                    <strong>{bin.bin_qty} units</strong>
                  </Text>
                  {bin.warehouse_aisle && (
                    <Text size='xs' c='dimmed'>
                      Central Supply Aisle:{' '}
                      <strong>{bin.warehouse_aisle}</strong>
                    </Text>
                  )}
                </Stack>
              </Group>

              {bin.clinical_synonyms.length > 0 && (
                <Group gap={6} mt='xs'>
                  {bin.clinical_synonyms.map((syn) => (
                    <Badge key={syn} size='xs' variant='dot' color='blue'>
                      {syn}
                    </Badge>
                  ))}
                </Group>
              )}

              {onNavigateToPart && (
                <Button
                  mt='sm'
                  size='xs'
                  variant='light'
                  fullWidth
                  onClick={() => onNavigateToPart(part.pk)}
                >
                  Open Part in InvenTree
                </Button>
              )}
            </Paper>
          ) : (
            <Alert color='gray' title='Unassigned Bin Slot'>
              <Text size='sm'>
                No supply SKU is currently assigned to this Kanban bin slot.
              </Text>
            </Alert>
          )
        ) : (
          <Paper withBorder p='sm' radius='md'>
            <Stack gap='sm'>
              <Title order={6}>Edit Bin Assignment &amp; Coordinates</Title>

              {validationError && (
                <Alert color='red' title='Invalid Placement'>
                  {validationError}
                </Alert>
              )}

              <Group align='flex-end' gap='xs'>
                <TextInput
                  label='Search Part'
                  placeholder='Name or IPN...'
                  value={partQuery}
                  onChange={(e) => setPartQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSearch();
                    }
                  }}
                  style={{ flex: 1 }}
                  size='xs'
                />
                <Button
                  size='xs'
                  variant='default'
                  onClick={() => void handleSearch()}
                >
                  Search
                </Button>
              </Group>

              {partResults.length > 0 && (
                <Select
                  size='xs'
                  label='Select Matching Part'
                  placeholder='Choose Part...'
                  value={draftPart ? String(draftPart.pk) : null}
                  onChange={(val) => {
                    const found =
                      partResults.find((p) => String(p.pk) === val) ?? null;
                    setDraftPart(
                      found
                        ? {
                            pk: found.pk,
                            name: found.name,
                            IPN: found.IPN,
                            thumbnail: found.thumbnail
                          }
                        : null
                    );
                    if (found?.IPN && !draftMmis) {
                      setDraftMmis(found.IPN);
                    }
                  }}
                  data={partResults.map((p) => ({
                    value: String(p.pk),
                    label: p.IPN ? `${p.name} (${p.IPN})` : p.name
                  }))}
                />
              )}

              <Group justify='space-between' align='center'>
                <Text size='xs'>
                  Assigned:{' '}
                  <strong>{draftPart ? draftPart.name : 'Unassigned'}</strong>
                </Text>
                {draftPart && (
                  <Button
                    size='xs'
                    variant='subtle'
                    color='gray'
                    onClick={() => setDraftPart(null)}
                  >
                    Unassign
                  </Button>
                )}
              </Group>

              <SimpleGrid cols={2} spacing='xs'>
                <Select
                  size='xs'
                  label='Shelf'
                  value={String(draftShelfIndex)}
                  onChange={(val) => {
                    if (val) {
                      setDraftShelfIndex(Number(val));
                    }
                  }}
                  data={shelves.map((s) => ({
                    value: String(s.index),
                    label: s.label
                  }))}
                />
                <NumberInput
                  size='xs'
                  label='X Offset (mm)'
                  value={draftXOffsetMm}
                  min={0}
                  step={10}
                  onChange={(val) => setDraftXOffsetMm(Number(val) || 0)}
                />
                <Select
                  size='xs'
                  label='2-Bin Layout Mode'
                  value={draftLayoutMode}
                  onChange={(val) => {
                    if (val) {
                      setDraftLayoutMode(val as LayoutMode);
                    }
                  }}
                  data={[
                    { value: 'front_back_2bin', label: 'Front / Back 2-Bin' },
                    { value: 'side_by_side_2bin', label: 'Side-by-Side 2-Bin' },
                    {
                      value: 'divided_single_bin',
                      label: 'Divided Single Bin'
                    }
                  ]}
                />
                <NumberInput
                  size='xs'
                  label='Bin Qty'
                  value={draftQty}
                  min={0}
                  onChange={(val) => setDraftQty(Number(val) || 0)}
                />
                <TextInput
                  size='xs'
                  label='MMIS Item #'
                  value={draftMmis}
                  onChange={(e) => setDraftMmis(e.currentTarget.value)}
                />
                <TextInput
                  size='xs'
                  label='Warehouse Aisle'
                  value={draftAisle}
                  onChange={(e) => setDraftAisle(e.currentTarget.value)}
                />
              </SimpleGrid>

              <TextInput
                size='xs'
                label='Clinical Synonyms (comma-separated)'
                value={draftSynonyms}
                onChange={(e) => setDraftSynonyms(e.currentTarget.value)}
              />

              <Button size='xs' color='blue' onClick={handleApplyEdit}>
                Apply Changes to Draft
              </Button>
            </Stack>
          </Paper>
        )}

        <Divider label='Physical Slot Geometry' labelPosition='left' />

        <SimpleGrid cols={2} spacing='xs'>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              Shelf
            </Text>
            <Text size='sm' fw={600}>
              {shelf ? shelf.label : `Shelf ${bin.shelf_index}`}
            </Text>
          </Paper>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              Horizontal Offset
            </Text>
            <Text size='sm' fw={600}>
              {formatDimension(bin.x_offset_mm, displayUnit)}
            </Text>
          </Paper>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              Bin Template
            </Text>
            <Text size='sm' fw={600}>
              {bin.bin_template_id || 'Custom'}
            </Text>
          </Paper>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              2-Bin Mode
            </Text>
            <Text size='sm' fw={600}>
              {formatLayoutMode(bin.layout_mode)}
            </Text>
          </Paper>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              Single Bin (W &times; D &times; H)
            </Text>
            <Text size='sm' fw={600}>
              {formatDimension(bin.width_mm, displayUnit)} &times;{' '}
              {formatDimension(bin.depth_mm, displayUnit)} &times;{' '}
              {formatDimension(bin.height_mm, displayUnit)}
            </Text>
          </Paper>
          <Paper withBorder p='xs' radius='sm'>
            <Text size='xs' c='dimmed'>
              Slot Footprint (W &times; D)
            </Text>
            <Text size='sm' fw={600}>
              {formatDimension(bin.effective_width_mm, displayUnit)} &times;{' '}
              {formatDimension(bin.required_depth_mm, displayUnit)}
            </Text>
          </Paper>
        </SimpleGrid>

        <Paper withBorder p='xs' radius='sm'>
          <Group justify='space-between' align='center'>
            <Stack gap={2}>
              <Text size='xs' c='dimmed'>
                Slot Barcode Payload (Product-Independent)
              </Text>
              <Text size='sm' fw={700} ff='monospace'>
                {bin.barcode_payload}
              </Text>
            </Stack>
            {onPrintBinLabel && (
              <Button
                size='xs'
                variant='light'
                onClick={() => onPrintBinLabel(bin.location_pk)}
              >
                Print Label
              </Button>
            )}
          </Group>
        </Paper>

        {(bin.state_updated_at || bin.state_updated_by) && (
          <Text size='xs' c='dimmed'>
            Last state update: {bin.state_updated_at ?? 'N/A'}
            {bin.state_updated_by ? ` by ${bin.state_updated_by}` : ''}
          </Text>
        )}

        <Divider label='2-Bin Kanban Actions' labelPosition='left' />

        <Stack gap='xs'>
          <Group grow>
            <Button
              mih={44}
              color={bin.kanban_state === 'STOCKED' ? 'orange' : 'red'}
              variant={
                bin.kanban_state === 'STOCKOUT_ALERT' ? 'light' : 'filled'
              }
              loading={actionLoading}
              disabled={!onTriggerBin || bin.kanban_state === 'STOCKOUT_ALERT'}
              onClick={() =>
                void onTriggerBin?.(
                  bin.location_pk,
                  bin.kanban_state !== 'STOCKED'
                )
              }
            >
              {bin.kanban_state === 'STOCKED'
                ? 'Trigger Replenish'
                : bin.kanban_state === 'STOCKOUT_ALERT'
                  ? 'STAT Alert Active'
                  : 'Escalate STAT Stockout'}
            </Button>

            {canPick &&
              (bin.kanban_state === 'TRIGGERED' ||
                bin.kanban_state === 'STOCKOUT_ALERT') && (
                <Button
                  mih={44}
                  color='blue'
                  variant='light'
                  loading={actionLoading}
                  disabled={!onStartPickBin}
                  onClick={() => void onStartPickBin?.(bin.location_pk)}
                >
                  Start Pick
                </Button>
              )}
          </Group>

          {canPick && bin.kanban_state !== 'STOCKED' && (
            <Paper withBorder p='xs' radius='sm'>
              <Stack gap='xs'>
                <Text size='xs' fw={600}>
                  Put-Away Restock Confirmation (Optional Lot / Expiry)
                </Text>
                <SimpleGrid cols={2} spacing='xs'>
                  <TextInput
                    size='sm'
                    label='Lot / Batch Code'
                    placeholder='e.g. LOT2026A'
                    value={restockBatchCode}
                    onChange={(e) => setRestockBatchCode(e.currentTarget.value)}
                  />
                  <TextInput
                    size='sm'
                    label='Expiry Date'
                    placeholder='YYYY-MM-DD'
                    value={restockExpiryDate}
                    onChange={(e) =>
                      setRestockExpiryDate(e.currentTarget.value)
                    }
                  />
                </SimpleGrid>
                <Button
                  mih={44}
                  color='green'
                  loading={actionLoading}
                  disabled={!onRestockBin}
                  onClick={() =>
                    void onRestockBin?.(bin.location_pk, {
                      batch_code: restockBatchCode.trim(),
                      expiry_date: restockExpiryDate.trim() || null
                    })
                  }
                >
                  Confirm Restock
                </Button>
              </Stack>
            </Paper>
          )}
        </Stack>

        {editMode && onDeleteBin && (
          <>
            <Divider label='Danger Zone' labelPosition='left' />
            {!confirmDelete ? (
              <Button
                size='xs'
                color='red'
                variant='outline'
                onClick={() => setConfirmDelete(true)}
              >
                Delete Bin Slot StockLocation
              </Button>
            ) : (
              <Alert color='red' title='Confirm Delete Bin Slot'>
                <Stack gap='xs'>
                  <Text size='xs'>
                    Permanently delete child StockLocation{' '}
                    <strong>{bin.name}</strong>?
                  </Text>
                  <Group gap='xs'>
                    <Button
                      size='xs'
                      color='red'
                      loading={deleting}
                      onClick={() => void handleConfirmDelete()}
                    >
                      Yes, Delete Slot
                    </Button>
                    <Button
                      size='xs'
                      variant='default'
                      onClick={() => setConfirmDelete(false)}
                    >
                      Cancel
                    </Button>
                  </Group>
                </Stack>
              </Alert>
            )}
          </>
        )}
      </Stack>
    </Drawer>
  );
}
