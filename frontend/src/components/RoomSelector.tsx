import {
  Badge,
  Button,
  Group,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title
} from '@mantine/core';
import { useMemo, useState } from 'react';
import type { DirectoryRoom } from '../types/planogram';

export interface RoomSelectorProps {
  rooms: DirectoryRoom[];
  hostLocationPk: number | null;
  hostLocationName?: string;
  canEdit: boolean;
  canInitializeHostAsRack: boolean;
  onSelectRoom: (roomPk: number) => void;
  onSelectRackDirect: (rackPk: number) => void;
  onShowRackSetupWizard?: () => void;
  onOpenBulkImport?: () => void;
  onPrintPaperWorksheet?: () => void;
}

export function RoomSelector({
  rooms,
  hostLocationPk,
  hostLocationName,
  canEdit,
  canInitializeHostAsRack,
  onSelectRoom,
  onSelectRackDirect,
  onShowRackSetupWizard,
  onOpenBulkImport,
  onPrintPaperWorksheet
}: RoomSelectorProps) {
  const [filterQuery, setFilterQuery] = useState<string>('');

  const filteredRooms = useMemo(() => {
    const needle = filterQuery.trim().toLowerCase();
    const list = rooms.filter((room) => {
      if (!needle) {
        return true;
      }
      return (
        room.room_name.toLowerCase().includes(needle) ||
        room.unit_name.toLowerCase().includes(needle) ||
        room.pathstring.toLowerCase().includes(needle) ||
        room.racks.some((r) => r.rack_code.toLowerCase().includes(needle))
      );
    });

    // Prioritize the room matching the currently opened InvenTree StockLocation
    return [...list].sort((a, b) => {
      const aMatch = a.room_pk === hostLocationPk ? 0 : 1;
      const bMatch = b.room_pk === hostLocationPk ? 0 : 1;
      if (aMatch !== bMatch) {
        return aMatch - bMatch;
      }
      return `${a.unit_name}/${a.room_name}`.localeCompare(
        `${b.unit_name}/${b.room_name}`
      );
    });
  }, [rooms, filterQuery, hostLocationPk]);

  return (
    <Stack gap='md'>
      <Paper withBorder radius='md' p='md'>
        <Stack gap='sm'>
          <Group justify='space-between' align='center' wrap='wrap'>
            <Stack gap={2}>
              <Title order={4}>Select a Supply Room</Title>
              <Text size='sm' c='dimmed'>
                Choose a supply room to open its interactive 2D floorplan,
                locate items across racks, and click any rack to inspect its
                shelf elevation.
              </Text>
            </Stack>

            <Group gap='xs' wrap='wrap'>
              <Badge color='blue' variant='light' size='md'>
                {rooms.length} Supply Room{rooms.length === 1 ? '' : 's'}
              </Badge>
              {onPrintPaperWorksheet && (
                <Button
                  size='xs'
                  color='blue'
                  variant='light'
                  onClick={onPrintPaperWorksheet}
                >
                  Print Blank Worksheet
                </Button>
              )}
              {canEdit && onOpenBulkImport && (
                <Button
                  size='xs'
                  color='blue'
                  variant='filled'
                  onClick={onOpenBulkImport}
                >
                  Import Inventory (CSV / Excel)
                </Button>
              )}
              {canEdit && canInitializeHostAsRack && onShowRackSetupWizard && (
                <Button
                  size='xs'
                  color='blue'
                  variant='light'
                  onClick={onShowRackSetupWizard}
                >
                  Configure &ldquo;{hostLocationName || 'This Location'}
                  &rdquo; as Wire Rack
                </Button>
              )}
            </Group>
          </Group>

          {rooms.length > 1 && (
            <TextInput
              aria-label='Filter supply rooms'
              placeholder='Filter by unit, room name, or rack code...'
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.currentTarget.value)}
              size='sm'
            />
          )}
        </Stack>
      </Paper>

      {filteredRooms.length === 0 ? (
        <Paper withBorder radius='md' p='lg'>
          <Text size='sm' c='dimmed' ta='center'>
            No configured supply rooms match &ldquo;{filterQuery}&rdquo;.
          </Text>
        </Paper>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} spacing='md'>
          {filteredRooms.map((room) => {
            const totalBins = room.racks.reduce(
              (sum, r) => sum + r.bin_count,
              0
            );
            const totalOpen = room.racks.reduce(
              (sum, r) => sum + r.open_trigger_count,
              0
            );
            const totalStat = room.racks.reduce(
              (sum, r) => sum + r.stockout_count,
              0
            );
            const isCurrentLocation =
              hostLocationPk !== null && room.room_pk === hostLocationPk;

            return (
              <Paper
                key={room.room_pk ?? room.room_name}
                withBorder
                radius='md'
                p='md'
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  gap: 12
                }}
              >
                <Stack gap='xs'>
                  <Group
                    justify='space-between'
                    align='flex-start'
                    wrap='nowrap'
                  >
                    <Stack gap={2}>
                      {room.unit_name && (
                        <Text size='xs' fw={600} c='blue'>
                          {room.unit_name}
                        </Text>
                      )}
                      <Title order={5}>{room.room_name}</Title>
                    </Stack>
                    {isCurrentLocation && (
                      <Badge color='blue' variant='light' size='xs'>
                        Current Location
                      </Badge>
                    )}
                  </Group>

                  <Group gap='xs' wrap='wrap'>
                    <Badge color='gray' variant='light' size='sm'>
                      {room.racks.length} Rack
                      {room.racks.length === 1 ? '' : 's'}
                    </Badge>
                    <Badge color='gray' variant='outline' size='sm'>
                      {totalBins} Bin{totalBins === 1 ? '' : 's'}
                    </Badge>
                    {totalStat > 0 && (
                      <Badge color='red' variant='filled' size='sm'>
                        {totalStat} STAT
                      </Badge>
                    )}
                    {totalOpen > 0 && (
                      <Badge color='orange' variant='light' size='sm'>
                        {totalOpen} Open
                      </Badge>
                    )}
                    {totalOpen === 0 && totalStat === 0 && (
                      <Badge
                        color={room.racks.length > 0 ? 'green' : 'blue'}
                        variant='light'
                        size='sm'
                      >
                        {room.racks.length > 0 ? 'All Stocked' : 'New Room'}
                      </Badge>
                    )}
                  </Group>

                  {room.racks.length > 0 && (
                    <Group gap={6} wrap='wrap' mt={4}>
                      {room.racks.map((rack) => (
                        <Button
                          key={rack.rack_pk}
                          size='compact-xs'
                          variant='subtle'
                          color='blue'
                          onClick={() => onSelectRackDirect(rack.rack_pk)}
                        >
                          {rack.rack_code}
                        </Button>
                      ))}
                    </Group>
                  )}
                </Stack>

                <Button
                  color='blue'
                  variant='filled'
                  fullWidth
                  mih={40}
                  disabled={room.room_pk === null}
                  onClick={() => {
                    if (room.room_pk !== null) {
                      onSelectRoom(room.room_pk);
                    }
                  }}
                >
                  Open 2D Room Floorplan
                </Button>
              </Paper>
            );
          })}
        </SimpleGrid>
      )}
    </Stack>
  );
}
