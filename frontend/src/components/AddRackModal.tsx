import {
  Alert,
  Badge,
  Button,
  Drawer,
  Group,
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
  DisplayUnit,
  RackLayoutUpdatePayload,
  RackTemplateSpec,
  RotationDeg,
  ShelfSpec
} from '../types/planogram';
import { formatDimension } from '../utils/geometry';

export interface NewRackSubmission {
  name: string;
  description: string;
  rotationDeg: RotationDeg;
  layoutPayload: RackLayoutUpdatePayload;
}

export interface AddRackModalProps {
  opened: boolean;
  onClose: () => void;
  roomName: string;
  existingRackCount: number;
  rackTemplates: RackTemplateSpec[];
  displayUnit: DisplayUnit;
  isSubmitting: boolean;
  onCreateRack: (submission: NewRackSubmission) => Promise<void>;
}

const DEFAULT_SHELVES_5: ShelfSpec[] = [
  {
    index: 1,
    label: 'S1 (Top)',
    elevation_mm: 1650,
    clearance_mm: 300,
    level_type: 'shelf'
  },
  {
    index: 2,
    label: 'S2 (Eye)',
    elevation_mm: 1300,
    clearance_mm: 320,
    level_type: 'shelf'
  },
  {
    index: 3,
    label: 'S3 (Waist)',
    elevation_mm: 950,
    clearance_mm: 320,
    level_type: 'shelf'
  },
  {
    index: 4,
    label: 'S4 (Low)',
    elevation_mm: 550,
    clearance_mm: 370,
    level_type: 'shelf'
  },
  {
    index: 5,
    label: 'S5 (Bottom)',
    elevation_mm: 150,
    clearance_mm: 370,
    level_type: 'shelf'
  }
];

const FALLBACK_RACK_PRESETS: RackTemplateSpec[] = [
  {
    id: 'METRO-48x18x72',
    manufacturer: 'Metro',
    fixture_type: 'wire_rack',
    view_mode: 'elevation',
    description: 'Metro Super Erecta 48" W x 18" D x 72" H Chrome Wire Rack',
    dimensions_mm: { width: 1219, depth: 457, height: 1829 },
    golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
    default_shelves: 5,
    shelves: DEFAULT_SHELVES_5
  },
  {
    id: 'METRO-48x24x72',
    manufacturer: 'Metro',
    fixture_type: 'wire_rack',
    view_mode: 'elevation',
    description: 'Metro Super Erecta 48" W x 24" D x 72" H Chrome Wire Rack',
    dimensions_mm: { width: 1219, depth: 610, height: 1829 },
    golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
    default_shelves: 5,
    shelves: DEFAULT_SHELVES_5
  },
  {
    id: 'METRO-60x24x72',
    manufacturer: 'Metro',
    fixture_type: 'wire_rack',
    view_mode: 'elevation',
    description: 'Metro Super Erecta 60" W x 24" D x 72" H Chrome Wire Rack',
    dimensions_mm: { width: 1524, depth: 610, height: 1829 },
    golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
    default_shelves: 5,
    shelves: DEFAULT_SHELVES_5
  },
  {
    id: 'METRO-36x18x72',
    manufacturer: 'Metro',
    fixture_type: 'wire_rack',
    view_mode: 'elevation',
    description: 'Metro Super Erecta 36" W x 18" D x 72" H Chrome Wire Rack',
    dimensions_mm: { width: 914, depth: 457, height: 1829 },
    golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
    default_shelves: 5,
    shelves: DEFAULT_SHELVES_5
  }
];

function generateEvenShelves(count: number, rackHeightMm: number): ShelfSpec[] {
  const safeCount = Math.max(2, Math.min(8, Math.round(count)));
  const bottomElev = 150;
  const topElev = Math.max(bottomElev + 200, rackHeightMm - 180);
  const step = Math.round((topElev - bottomElev) / (safeCount - 1));
  const clearance = Math.max(150, step - 30);

  const shelves: ShelfSpec[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const idx = i + 1;
    const elev = Math.max(bottomElev, topElev - i * step);
    const suffix = idx === 1 ? ' (Top)' : idx === safeCount ? ' (Bottom)' : '';
    shelves.push({
      index: idx,
      label: `S${idx}${suffix}`,
      elevation_mm: elev,
      clearance_mm: idx === 1 ? 300 : clearance,
      level_type: 'shelf'
    });
  }
  return shelves;
}

export function AddRackModal({
  opened,
  onClose,
  roomName,
  existingRackCount,
  rackTemplates,
  displayUnit,
  isSubmitting,
  onCreateRack
}: AddRackModalProps) {
  const presets =
    rackTemplates.length > 0 ? rackTemplates : FALLBACK_RACK_PRESETS;

  const suggestedCode = `${roomName}-R${String(existingRackCount + 1).padStart(2, '0')}`;
  const [rackName, setRackName] = useState<string>(suggestedCode);
  const [description, setDescription] = useState<string>(
    presets[0].description
  );
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    presets[0].id
  );
  const [widthMm, setWidthMm] = useState<number>(
    presets[0].dimensions_mm.width
  );
  const [depthMm, setDepthMm] = useState<number>(
    presets[0].dimensions_mm.depth
  );
  const [heightMm, setHeightMm] = useState<number>(
    presets[0].dimensions_mm.height
  );
  const [shelfCount, setShelfCount] = useState<number>(
    presets[0].default_shelves
  );
  const [rotationDeg, setRotationDeg] = useState<RotationDeg>(0);
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? presets[0],
    [presets, selectedPresetId]
  );

  // Reset form defaults cleanly each time the drawer opens
  useEffect(() => {
    if (!opened) {
      return;
    }
    const nextCode = `${roomName}-R${String(existingRackCount + 1).padStart(2, '0')}`;
    setRackName(nextCode);
    setSelectedPresetId(presets[0].id);
    setDescription(presets[0].description);
    setWidthMm(presets[0].dimensions_mm.width);
    setDepthMm(presets[0].dimensions_mm.depth);
    setHeightMm(presets[0].dimensions_mm.height);
    setShelfCount(presets[0].default_shelves);
    setRotationDeg(0);
    setLocalError(null);
  }, [opened, roomName, existingRackCount, presets]);

  const handleSelectPreset = (presetId: string | null) => {
    if (!presetId) {
      return;
    }
    setSelectedPresetId(presetId);
    const preset = presets.find((p) => p.id === presetId);
    if (preset) {
      setWidthMm(preset.dimensions_mm.width);
      setDepthMm(preset.dimensions_mm.depth);
      setHeightMm(preset.dimensions_mm.height);
      setShelfCount(preset.default_shelves);
      setDescription(preset.description);
    }
  };

  const handleSubmit = async () => {
    const trimmedName = rackName.trim();
    if (!trimmedName) {
      setLocalError('Enter a sublocation name / rack code (e.g. MAIN-1-R01).');
      return;
    }
    setLocalError(null);

    const shelves =
      shelfCount === selectedPreset.shelves.length &&
      heightMm === selectedPreset.dimensions_mm.height
        ? selectedPreset.shelves
        : generateEvenShelves(shelfCount, heightMm);

    try {
      await onCreateRack({
        name: trimmedName,
        description: description.trim() || selectedPreset.description,
        rotationDeg,
        layoutPayload: {
          layout_version: 0,
          rack_code: trimmedName,
          rack_template_id: selectedPreset.id,
          fixture_type: 'wire_rack',
          view_mode: 'elevation',
          dimensions_mm: {
            width: Math.max(300, Math.round(widthMm)),
            depth: Math.max(200, Math.round(depthMm)),
            height: Math.max(600, Math.round(heightMm))
          },
          golden_zone_mm: selectedPreset.golden_zone_mm,
          shelves,
          bins: []
        }
      });
      onClose();
    } catch (err: unknown) {
      setLocalError(
        err instanceof Error ? err.message : 'Unable to create wire rack.'
      );
    }
  };

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      position='right'
      size='md'
      title={`Add Wire Rack to ${roomName}`}
    >
      <Stack gap='md'>
        <Text size='sm' c='dimmed'>
          Creates a new child StockLocation under <strong>{roomName}</strong>{' '}
          and drops it directly onto the 2D room floorplan.
        </Text>

        {localError && (
          <Alert color='red' title='Unable to Add Rack'>
            {localError}
          </Alert>
        )}

        <TextInput
          label='Rack Sublocation Name / Code'
          description='Unique identifier for this Metro rack inside the room'
          placeholder={`${roomName}-R01`}
          required
          value={rackName}
          onChange={(e) => setRackName(e.currentTarget.value)}
        />

        <TextInput
          label='Sublocation Description'
          placeholder='e.g. Trauma Airway & IV Supplies Rack'
          value={description}
          onChange={(e) => setDescription(e.currentTarget.value)}
        />

        <Select
          label='Metro Wire-Rack Size'
          value={selectedPresetId}
          onChange={handleSelectPreset}
          data={presets.map((p) => ({
            value: p.id,
            label: `${p.id} — ${formatDimension(p.dimensions_mm.width, displayUnit)} W × ${formatDimension(p.dimensions_mm.depth, displayUnit)} D × ${formatDimension(p.dimensions_mm.height, displayUnit)} H`
          }))}
        />

        <Paper withBorder radius='sm' p='xs'>
          <Group justify='space-between' align='center' wrap='wrap' gap='xs'>
            <Text size='xs' fw={600}>
              Selected Dimensions
            </Text>
            <Group gap='xs'>
              <Badge color='blue' variant='light' size='sm'>
                {formatDimension(widthMm, displayUnit)} W &times;{' '}
                {formatDimension(depthMm, displayUnit)} D &times;{' '}
                {formatDimension(heightMm, displayUnit)} H
              </Badge>
              <Badge color='gray' variant='outline' size='sm'>
                {shelfCount} Shelves
              </Badge>
            </Group>
          </Group>
        </Paper>

        <SimpleGrid cols={2} spacing='xs'>
          <NumberInput
            size='xs'
            label={`Width (mm) [${formatDimension(widthMm, displayUnit)}]`}
            value={widthMm}
            min={300}
            max={3000}
            onChange={(val) => setWidthMm(Number(val) || 1219)}
          />
          <NumberInput
            size='xs'
            label={`Depth (mm) [${formatDimension(depthMm, displayUnit)}]`}
            value={depthMm}
            min={200}
            max={1200}
            onChange={(val) => setDepthMm(Number(val) || 457)}
          />
          <NumberInput
            size='xs'
            label={`Height (mm) [${formatDimension(heightMm, displayUnit)}]`}
            value={heightMm}
            min={600}
            max={2600}
            onChange={(val) => setHeightMm(Number(val) || 1829)}
          />
          <NumberInput
            size='xs'
            label='Wire Shelves'
            value={shelfCount}
            min={2}
            max={8}
            onChange={(val) => setShelfCount(Number(val) || 5)}
          />
        </SimpleGrid>

        <Select
          label='Initial Floorplan Orientation'
          value={String(rotationDeg)}
          onChange={(val) => {
            if (val !== null) {
              setRotationDeg(Number(val) as RotationDeg);
            }
          }}
          data={[
            { value: '0', label: '0° — Front faces South (North wall)' },
            { value: '90', label: '90° — Front faces West (East wall)' },
            { value: '180', label: '180° — Front faces North (South wall)' },
            { value: '270', label: '270° — Front faces East (West wall)' }
          ]}
        />

        <Group justify='flex-end' gap='xs' mt='sm'>
          <Button variant='default' disabled={isSubmitting} onClick={onClose}>
            Cancel
          </Button>
          <Button
            color='blue'
            variant='filled'
            loading={isSubmitting}
            onClick={() => void handleSubmit()}
          >
            Add Rack to Room
          </Button>
        </Group>
      </Stack>
    </Drawer>
  );
}
