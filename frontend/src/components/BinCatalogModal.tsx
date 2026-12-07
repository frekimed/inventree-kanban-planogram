import {
  Alert,
  Badge,
  Button,
  Group,
  Modal,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput
} from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import type {
  BinTemplateSpec,
  DisplayUnit,
  LayoutMode,
  PartSearchResult,
  RackLayoutResponse
} from '../types/planogram';
import {
  effectiveFootprintMm,
  findFirstOpenSlot,
  formatDimension,
  formatLayoutMode
} from '../utils/geometry';

export interface NewBinSubmission {
  slotName: string;
  template: BinTemplateSpec;
  layoutMode: LayoutMode;
  shelfIndex: number;
  xOffsetMm: number;
  assignedPart: PartSearchResult | null;
  binQty: number;
  mmisItemNumber: string;
  warehouseAisle: string;
  clinicalSynonyms: string[];
}

export interface BinCatalogModalProps {
  opened: boolean;
  onClose: () => void;
  layout: RackLayoutResponse;
  binCatalog: BinTemplateSpec[];
  displayUnit: DisplayUnit;
  snapGridMm: number;
  preferredShelfIndex?: number | null;
  isSubmitting: boolean;
  onSearchParts: (query: string) => Promise<PartSearchResult[]>;
  onCreateBin: (submission: NewBinSubmission) => Promise<void>;
}

export function BinCatalogModal({
  opened,
  onClose,
  layout,
  binCatalog,
  displayUnit,
  snapGridMm,
  preferredShelfIndex = null,
  isSubmitting,
  onSearchParts,
  onCreateBin
}: BinCatalogModalProps) {
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(
    binCatalog[0]?.template_id ?? ''
  );
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(
    binCatalog[0]?.layout_mode ?? 'front_back_2bin'
  );
  const [slotName, setSlotName] = useState<string>('');
  const [partQuery, setPartQuery] = useState<string>('');
  const [partResults, setPartResults] = useState<PartSearchResult[]>([]);
  const [selectedPart, setSelectedPart] = useState<PartSearchResult | null>(
    null
  );
  const [binQty, setBinQty] = useState<number>(25);
  const [mmisNumber, setMmisNumber] = useState<string>('');
  const [warehouseAisle, setWarehouseAisle] = useState<string>('');
  const [synonymsInput, setSynonymsInput] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  const selectedTemplate = useMemo(
    () =>
      binCatalog.find((b) => b.template_id === selectedTemplateId) ??
      binCatalog[0] ??
      null,
    [binCatalog, selectedTemplateId]
  );

  // Sync default template when catalog arrives or modal opens
  useEffect(() => {
    if (!opened || !selectedTemplate) {
      return;
    }
    setError(null);
    setSelectedTemplateId(selectedTemplate.template_id);
    // Auto-select compatible mode if default front_back_2bin exceeds rack depth
    const rackDepth = layout.dimensions_mm?.depth ?? 457;
    if (
      selectedTemplate.layout_mode === 'front_back_2bin' &&
      selectedTemplate.depth_mm * 2 > rackDepth
    ) {
      setLayoutMode('side_by_side_2bin');
    } else {
      setLayoutMode(selectedTemplate.layout_mode);
    }
  }, [opened, selectedTemplate?.template_id]);

  // Compute first available shelf slot dynamically (preferring focused shelf when set)
  const openSlot = useMemo(() => {
    if (!selectedTemplate || !layout.dimensions_mm) {
      return null;
    }
    if (preferredShelfIndex !== null) {
      const targetShelf = layout.shelves.filter(
        (s) => s.index === preferredShelfIndex
      );
      if (targetShelf.length > 0) {
        const focusedSlot = findFirstOpenSlot(
          layout.dimensions_mm,
          targetShelf,
          layout.bins,
          selectedTemplate.width_mm,
          selectedTemplate.height_mm,
          selectedTemplate.depth_mm,
          layoutMode,
          snapGridMm
        );
        if (focusedSlot) {
          return focusedSlot;
        }
      }
    }
    return findFirstOpenSlot(
      layout.dimensions_mm,
      layout.shelves,
      layout.bins,
      selectedTemplate.width_mm,
      selectedTemplate.height_mm,
      selectedTemplate.depth_mm,
      layoutMode,
      snapGridMm
    );
  }, [selectedTemplate, layout, layoutMode, snapGridMm, preferredShelfIndex]);

  // Suggest machine-parseable slot name (<RACK_CODE>-S<shelf>-B<nn>)
  useEffect(() => {
    if (!opened) {
      return;
    }
    const rackCode = layout.rack_code || layout.rack_name;
    const shelfIdx = openSlot?.shelfIndex ?? 1;
    const shelfBinCount =
      layout.bins.filter((b) => b.shelf_index === shelfIdx).length + 1;
    const padded = String(shelfBinCount).padStart(2, '0');
    setSlotName(`${rackCode}-S${shelfIdx}-B${padded}`);
  }, [
    opened,
    openSlot?.shelfIndex,
    layout.rack_code,
    layout.rack_name,
    layout.bins.length
  ]);

  const footprint = selectedTemplate
    ? effectiveFootprintMm(
        selectedTemplate.width_mm,
        selectedTemplate.depth_mm,
        layoutMode
      )
    : null;
  const rackDepth = layout.dimensions_mm?.depth ?? 0;
  const depthFits = footprint ? footprint.requiredDepthMm <= rackDepth : false;

  const handlePartSearch = async () => {
    if (!partQuery.trim()) {
      setPartResults([]);
      return;
    }
    try {
      const results = await onSearchParts(partQuery);
      setPartResults(results);
    } catch {
      setPartResults([]);
    }
  };

  const handleSubmit = async () => {
    if (!selectedTemplate) {
      setError('Please select a bin template.');
      return;
    }
    if (!depthFits) {
      setError(
        `Required depth (${footprint?.requiredDepthMm} mm) exceeds rack depth (${rackDepth} mm). Switch to Side-by-Side 2-Bin or Divided Single Bin.`
      );
      return;
    }
    if (!openSlot) {
      setError('No open shelf slot has enough horizontal space for this bin.');
      return;
    }
    if (!slotName.trim()) {
      setError('Bin slot name is required.');
      return;
    }

    setError(null);
    try {
      await onCreateBin({
        slotName: slotName.trim(),
        template: selectedTemplate,
        layoutMode,
        shelfIndex: openSlot.shelfIndex,
        xOffsetMm: openSlot.xOffsetMm,
        assignedPart: selectedPart,
        binQty: Math.max(0, Math.round(binQty)),
        mmisItemNumber: mmisNumber.trim() || selectedPart?.IPN || '',
        warehouseAisle: warehouseAisle.trim(),
        clinicalSynonyms: synonymsInput
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      });
      setSelectedPart(null);
      setPartQuery('');
      setPartResults([]);
      setMmisNumber('');
      setWarehouseAisle('');
      setSynonymsInput('');
      onClose();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to create Kanban bin slot.'
      );
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title='Add 2-Bin Kanban Slot from Catalog'
      size='lg'
    >
      <Stack gap='md'>
        {error && (
          <Alert color='red' title='Cannot Place Bin'>
            {error}
          </Alert>
        )}

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='sm'>
          <Select
            label='Clear Shelf Bin Template'
            value={selectedTemplateId}
            onChange={(val) => {
              if (val) {
                setSelectedTemplateId(val);
              }
            }}
            data={binCatalog.map((b) => ({
              value: b.template_id,
              label: `${b.template_id} — ${b.description}`
            }))}
          />
          <Select
            label='2-Bin Layout Mode'
            value={layoutMode}
            onChange={(val) => {
              if (val) {
                setLayoutMode(val as LayoutMode);
              }
            }}
            data={[
              {
                value: 'front_back_2bin',
                label: 'Front / Back 2-Bin (2x Depth)'
              },
              {
                value: 'side_by_side_2bin',
                label: 'Side-by-Side 2-Bin (2x Width)'
              },
              {
                value: 'divided_single_bin',
                label: 'Divided Single Bin (1x W x D)'
              }
            ]}
          />
        </SimpleGrid>

        {selectedTemplate && footprint && (
          <Paper withBorder p='xs' radius='sm'>
            <Group justify='space-between' wrap='wrap' gap='xs'>
              <Text size='xs'>
                Slot footprint:{' '}
                <strong>
                  {formatDimension(footprint.effectiveWidthMm, displayUnit)} W
                  &times;{' '}
                  {formatDimension(footprint.requiredDepthMm, displayUnit)} D
                  &times;{' '}
                  {formatDimension(selectedTemplate.height_mm, displayUnit)} H
                </strong>{' '}
                ({formatLayoutMode(layoutMode)})
              </Text>
              {depthFits ? (
                openSlot ? (
                  <Badge color='green' variant='light'>
                    Auto-place: Shelf S{openSlot.shelfIndex} @{' '}
                    {formatDimension(openSlot.xOffsetMm, displayUnit)}
                  </Badge>
                ) : (
                  <Badge color='red' variant='light'>
                    Rack shelves full for this width
                  </Badge>
                )
              ) : (
                <Badge color='red' variant='filled'>
                  Exceeds {formatDimension(rackDepth, displayUnit)} rack depth
                </Badge>
              )}
            </Group>
          </Paper>
        )}

        <TextInput
          label='Bin Slot StockLocation Name'
          value={slotName}
          onChange={(e) => setSlotName(e.currentTarget.value)}
        />

        {/* Optional InvenTree Part Search */}
        <Stack gap={6}>
          <Group align='flex-end' gap='xs'>
            <TextInput
              label='Assign InvenTree Supply Part (Optional)'
              placeholder='Search by Part name or IPN...'
              value={partQuery}
              onChange={(e) => setPartQuery(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handlePartSearch();
                }
              }}
              style={{ flex: 1 }}
            />
            <Button
              size='sm'
              variant='default'
              onClick={() => void handlePartSearch()}
            >
              Search Parts
            </Button>
          </Group>

          {partResults.length > 0 && (
            <Select
              label='Matching Parts'
              placeholder='Select a Part to assign...'
              value={selectedPart ? String(selectedPart.pk) : null}
              onChange={(val) => {
                const found =
                  partResults.find((p) => String(p.pk) === val) ?? null;
                setSelectedPart(found);
                if (found?.IPN && !mmisNumber) {
                  setMmisNumber(found.IPN);
                }
              }}
              data={partResults.map((p) => ({
                value: String(p.pk),
                label: p.IPN ? `${p.name} (${p.IPN})` : p.name
              }))}
            />
          )}

          {selectedPart && (
            <Group justify='space-between'>
              <Badge color='blue' variant='light'>
                Selected: {selectedPart.name}
                {selectedPart.IPN ? ` (${selectedPart.IPN})` : ''}
              </Badge>
              <Button
                size='xs'
                variant='subtle'
                color='gray'
                onClick={() => setSelectedPart(null)}
              >
                Clear Part
              </Button>
            </Group>
          )}
        </Stack>

        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing='sm'>
          <NumberInput
            label='Bin Qty (per bin)'
            value={binQty}
            min={0}
            max={10000}
            onChange={(val) => setBinQty(Number(val) || 0)}
          />
          <TextInput
            label='MMIS Item #'
            placeholder='e.g. MED-0048192'
            value={mmisNumber}
            onChange={(e) => setMmisNumber(e.currentTarget.value)}
          />
          <TextInput
            label='Warehouse Aisle'
            placeholder='e.g. CS-A04-S2'
            value={warehouseAisle}
            onChange={(e) => setWarehouseAisle(e.currentTarget.value)}
          />
        </SimpleGrid>

        <TextInput
          label='Clinical Synonyms (comma-separated)'
          placeholder='e.g. 4x4 gauze, sterile sponge'
          value={synonymsInput}
          onChange={(e) => setSynonymsInput(e.currentTarget.value)}
        />

        <Group justify='flex-end' mt='xs'>
          <Button variant='default' onClick={onClose}>
            Cancel
          </Button>
          <Button
            color='blue'
            loading={isSubmitting}
            disabled={!depthFits || !openSlot}
            onClick={() => void handleSubmit()}
          >
            Create &amp; Place Bin
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
