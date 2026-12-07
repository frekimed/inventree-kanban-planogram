import {
  Alert,
  Badge,
  Button,
  Group,
  NumberInput,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useEffect, useMemo, useState } from 'react';
import type {
  DisplayUnit,
  RackLayoutUpdatePayload,
  RackTemplateSpec,
  ShelfSpec
} from '../types/planogram';
import { formatDimension } from '../utils/geometry';

export interface RackSetupWizardProps {
  locationName: string;
  rackTemplates: RackTemplateSpec[];
  displayUnit: DisplayUnit;
  isSubmitting: boolean;
  error: string | null;
  onInitializeRack: (payload: RackLayoutUpdatePayload) => Promise<void>;
}

const FALLBACK_METRO_PRESETS: RackTemplateSpec[] = [
  {
    id: 'METRO-48x18x72',
    manufacturer: 'Metro',
    fixture_type: 'wire_rack',
    view_mode: 'elevation',
    description: 'Metro Super Erecta 48" W x 18" D x 72" H Chrome Wire Rack',
    dimensions_mm: { width: 1219, depth: 457, height: 1829 },
    golden_zone_mm: { min_elevation: 760, max_elevation: 1450 },
    default_shelves: 5,
    shelves: [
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
    ]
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

export function RackSetupWizard({
  locationName,
  rackTemplates,
  displayUnit,
  isSubmitting,
  error,
  onInitializeRack
}: RackSetupWizardProps) {
  const presets =
    rackTemplates.length > 0 ? rackTemplates : FALLBACK_METRO_PRESETS;
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    presets[0].id
  );
  const [rackCode, setRackCode] = useState<string>(locationName);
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

  const selectedPreset = useMemo(
    () => presets.find((p) => p.id === selectedPresetId) ?? presets[0],
    [presets, selectedPresetId]
  );

  useEffect(() => {
    setWidthMm(selectedPreset.dimensions_mm.width);
    setDepthMm(selectedPreset.dimensions_mm.depth);
    setHeightMm(selectedPreset.dimensions_mm.height);
    setShelfCount(selectedPreset.default_shelves);
  }, [selectedPreset]);

  const handleSubmit = async () => {
    const shelves =
      shelfCount === selectedPreset.shelves.length &&
      heightMm === selectedPreset.dimensions_mm.height
        ? selectedPreset.shelves
        : generateEvenShelves(shelfCount, heightMm);

    await onInitializeRack({
      layout_version: 0,
      rack_code: rackCode.trim() || locationName,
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
    });
  };

  return (
    <Paper withBorder radius='md' p='md'>
      <Stack gap='md'>
        <Group justify='space-between' align='center' wrap='wrap'>
          <Stack gap={2}>
            <Title order={4}>Rack Setup Wizard</Title>
            <Text size='sm' c='dimmed'>
              Convert <strong>{locationName}</strong> into an interactive Metro
              wire-rack 2-bin Kanban planogram.
            </Text>
          </Stack>
          <Group gap='xs'>
            <Badge color='blue' variant='light'>
              Metro Wire Rack
            </Badge>
            <Badge color='gray' variant='outline'>
              Cabinets / Drawers / Carts: Planned
            </Badge>
          </Group>
        </Group>

        {error && (
          <Alert color='red' title='Setup Error'>
            {error}
          </Alert>
        )}

        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing='sm'>
          <Select
            label='Standard Metro Wire-Rack Preset'
            value={selectedPresetId}
            onChange={(val) => {
              if (val) {
                setSelectedPresetId(val);
              }
            }}
            data={presets.map((p) => ({
              value: p.id,
              label: `${p.id} — ${p.description}`
            }))}
          />
          <TextInput
            label='Rack Code'
            description='Machine-parseable hospital rack identifier'
            value={rackCode}
            onChange={(e) => setRackCode(e.currentTarget.value)}
          />
        </SimpleGrid>

        <SimpleGrid cols={{ base: 2, sm: 4 }} spacing='sm'>
          <NumberInput
            label={`Width (mm) [${formatDimension(widthMm, displayUnit)}]`}
            value={widthMm}
            min={300}
            max={3000}
            onChange={(val) => setWidthMm(Number(val) || 1219)}
          />
          <NumberInput
            label={`Depth (mm) [${formatDimension(depthMm, displayUnit)}]`}
            value={depthMm}
            min={200}
            max={1200}
            onChange={(val) => setDepthMm(Number(val) || 457)}
          />
          <NumberInput
            label={`Height (mm) [${formatDimension(heightMm, displayUnit)}]`}
            value={heightMm}
            min={600}
            max={2600}
            onChange={(val) => setHeightMm(Number(val) || 1829)}
          />
          <NumberInput
            label='Wire Shelves'
            value={shelfCount}
            min={2}
            max={8}
            onChange={(val) => setShelfCount(Number(val) || 5)}
          />
        </SimpleGrid>

        <Group justify='flex-end'>
          <Button
            color='blue'
            loading={isSubmitting}
            onClick={() => void handleSubmit()}
          >
            Initialize Metro Wire Rack
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
