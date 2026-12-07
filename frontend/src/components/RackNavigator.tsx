import {
  Anchor,
  Badge,
  Breadcrumbs,
  Button,
  Group,
  Paper,
  Select,
  Text
} from '@mantine/core';
import { useMemo } from 'react';
import type {
  DirectoryRack,
  DirectoryRoom,
  PlanogramViewMode,
  ShelfSpec
} from '../types/planogram';

export interface RackNavigatorProps {
  rooms: DirectoryRoom[];
  activeRoomPk: number | null;
  activeRackPk: number | null;
  hostLocationPk: number | null;
  activeShelves: ShelfSpec[];
  focusedShelfIndex: number | null;
  viewMode: PlanogramViewMode;
  isDirty: boolean;
  onOpenRoomSelector: () => void;
  onOpenRoomFloorplan: (roomPk: number) => void;
  onSelectRack: (rackPk: number) => void;
  onSelectShelf: (shelfIndex: number | null) => void;
  onOpenHostLocation?: (rackPk: number) => void;
}

function formatRackOptionLabel(rack: DirectoryRack): string {
  const alerts: string[] = [];
  if (rack.stockout_count > 0) {
    alerts.push(`${rack.stockout_count} STAT`);
  }
  if (rack.open_trigger_count > 0) {
    alerts.push(`${rack.open_trigger_count} open`);
  }
  const suffix = alerts.length > 0 ? ` (${alerts.join(', ')})` : '';
  return `${rack.rack_code}${suffix}`;
}

export function RackNavigator({
  rooms,
  activeRoomPk,
  activeRackPk,
  hostLocationPk,
  activeShelves,
  focusedShelfIndex,
  viewMode,
  isDirty,
  onOpenRoomSelector,
  onOpenRoomFloorplan,
  onSelectRack,
  onSelectShelf,
  onOpenHostLocation
}: RackNavigatorProps) {
  const activeRoom = useMemo(() => {
    if (activeRoomPk !== null) {
      const byRoomPk = rooms.find((room) => room.room_pk === activeRoomPk);
      if (byRoomPk) {
        return byRoomPk;
      }
    }
    if (activeRackPk !== null) {
      const byRack = rooms.find((room) =>
        room.racks.some((r) => r.rack_pk === activeRackPk)
      );
      if (byRack) {
        return byRack;
      }
    }
    if (hostLocationPk !== null) {
      const byHost = rooms.find((room) => room.room_pk === hostLocationPk);
      if (byHost) {
        return byHost;
      }
    }
    return rooms[0] ?? null;
  }, [rooms, activeRoomPk, activeRackPk, hostLocationPk]);

  const activeDirectoryRack = useMemo(() => {
    if (!activeRoom || activeRackPk === null) {
      return null;
    }
    return activeRoom.racks.find((r) => r.rack_pk === activeRackPk) ?? null;
  }, [activeRoom, activeRackPk]);

  if (rooms.length === 0) {
    return null;
  }

  const roomOptions = rooms
    .filter((room) => room.room_pk !== null)
    .map((room) => {
      const prefix = room.unit_name ? `${room.unit_name} / ` : '';
      return {
        value: String(room.room_pk),
        label: `${prefix}${room.room_name}`
      };
    });

  const rackOptions = (activeRoom?.racks ?? []).map((rack) => ({
    value: String(rack.rack_pk),
    label: formatRackOptionLabel(rack)
  }));

  const shelvesForSelector =
    activeShelves.length > 0
      ? activeShelves
      : (activeDirectoryRack?.shelves ?? []);

  const shelfOptions = [
    {
      value: 'all',
      label: `All Shelves (${shelvesForSelector.length})`
    },
    ...shelvesForSelector.map((shelf) => ({
      value: String(shelf.index),
      label: shelf.label
    }))
  ];

  const switchedFromHost =
    activeRackPk !== null &&
    hostLocationPk !== null &&
    activeRackPk !== hostLocationPk;

  const breadcrumbItems = [
    viewMode === 'rooms' ? (
      <Text key='rooms' size='sm' fw={600}>
        Supply Rooms
      </Text>
    ) : (
      <Anchor
        key='rooms'
        component='button'
        type='button'
        size='sm'
        fw={500}
        c='blue'
        disabled={isDirty}
        onClick={onOpenRoomSelector}
      >
        Supply Rooms
      </Anchor>
    )
  ];

  if (viewMode !== 'rooms' && activeRoom) {
    const roomLabel = activeRoom.unit_name
      ? `${activeRoom.unit_name} / ${activeRoom.room_name}`
      : activeRoom.room_name;
    if (viewMode === 'room') {
      breadcrumbItems.push(
        <Text key='room' size='sm' fw={600}>
          {roomLabel}
        </Text>
      );
    } else {
      breadcrumbItems.push(
        <Anchor
          key='room'
          component='button'
          type='button'
          size='sm'
          fw={500}
          c='blue'
          disabled={isDirty || activeRoom.room_pk === null}
          onClick={() => {
            if (activeRoom.room_pk !== null) {
              onOpenRoomFloorplan(activeRoom.room_pk);
            }
          }}
        >
          {roomLabel}
        </Anchor>
      );
    }
  }

  if (viewMode === 'rack' && activeDirectoryRack) {
    breadcrumbItems.push(
      <Text key='rack' size='sm' fw={600}>
        {activeDirectoryRack.rack_code}
      </Text>
    );
  }

  return (
    <Paper withBorder radius='md' px='sm' py='xs'>
      <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
        <Group gap='sm' align='center' wrap='wrap'>
          {viewMode === 'rack' && activeRoom?.room_pk != null && (
            <Button
              size='xs'
              color='blue'
              variant='filled'
              disabled={isDirty}
              onClick={() => onOpenRoomFloorplan(activeRoom.room_pk as number)}
            >
              &larr; Back to Room Layout
            </Button>
          )}
          {viewMode === 'room' && (
            <Button
              size='xs'
              color='blue'
              variant='light'
              disabled={isDirty}
              onClick={onOpenRoomSelector}
            >
              &larr; All Rooms
            </Button>
          )}
          <Breadcrumbs separator='>'>{breadcrumbItems}</Breadcrumbs>
        </Group>

        <Group gap='xs' align='center' wrap='wrap'>
          {viewMode === 'room' && roomOptions.length > 1 && (
            <Select
              aria-label='Select Supply Room'
              size='xs'
              w={210}
              disabled={isDirty}
              value={
                activeRoom?.room_pk != null ? String(activeRoom.room_pk) : null
              }
              onChange={(val) => {
                if (val) {
                  onOpenRoomFloorplan(Number(val));
                }
              }}
              data={roomOptions}
            />
          )}

          {viewMode === 'rack' && (
            <>
              {rackOptions.length > 0 && (
                <Select
                  aria-label='Select Wire Rack'
                  size='xs'
                  w={230}
                  placeholder='Switch rack...'
                  disabled={isDirty}
                  value={
                    activeDirectoryRack
                      ? String(activeDirectoryRack.rack_pk)
                      : null
                  }
                  onChange={(val) => {
                    if (val) {
                      onSelectRack(Number(val));
                    }
                  }}
                  data={rackOptions}
                />
              )}

              {shelvesForSelector.length > 0 && (
                <Select
                  aria-label='Focus Shelf'
                  size='xs'
                  w={175}
                  value={
                    focusedShelfIndex === null
                      ? 'all'
                      : String(focusedShelfIndex)
                  }
                  onChange={(val) => {
                    if (!val || val === 'all') {
                      onSelectShelf(null);
                    } else {
                      onSelectShelf(Number(val));
                    }
                  }}
                  data={shelfOptions}
                />
              )}

              {focusedShelfIndex !== null && (
                <Button
                  size='xs'
                  color='blue'
                  variant='subtle'
                  onClick={() => onSelectShelf(null)}
                >
                  Show All Shelves
                </Button>
              )}

              {switchedFromHost &&
                onOpenHostLocation &&
                activeRackPk !== null && (
                  <Button
                    size='xs'
                    color='blue'
                    variant='light'
                    onClick={() => onOpenHostLocation(activeRackPk)}
                    title='Open this rack as the active StockLocation page in InvenTree'
                  >
                    Open in Stock
                  </Button>
                )}
            </>
          )}

          {isDirty && (
            <Badge color='yellow' variant='filled' size='sm'>
              Save or discard to navigate
            </Badge>
          )}
        </Group>
      </Group>
    </Paper>
  );
}
