import {
  checkPluginVersion,
  type InvenTreePluginContext
} from '@inventreedb/ui';
import {
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useCallback, useEffect, useState } from 'react';
import {
  fetchReplenishmentCsv,
  fetchReplenishmentQueue,
  fetchVelocityAnalytics,
  restockBin,
  startPickBin
} from '../api/client';
import type {
  ReplenishmentQueueResponse,
  ReplenishmentSortMode,
  UpsizePriority,
  VelocityAnalyticsResponse
} from '../types/planogram';
import { BIN_STATUS_STYLES } from '../utils/statusStyles';

const POLL_INTERVAL_MS = 30_000;

type WidgetTab = 'queue' | 'velocity';

interface WidgetPluginContext {
  can_pick?: boolean;
}

function formatAgeMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes}m`;
  }
  const hrs = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hrs}h ${rem}m` : `${hrs}h`;
}

function priorityBadgeStyle(priority: UpsizePriority): {
  color: string;
  label: string;
  variant: 'filled' | 'light';
} {
  if (priority === 'high') {
    return { color: 'red', label: 'UPSIZE', variant: 'filled' };
  }
  if (priority === 'medium') {
    return { color: 'orange', label: 'WATCH', variant: 'light' };
  }
  return { color: 'green', label: 'OK', variant: 'light' };
}

export function ReplenishWidget({
  context
}: {
  context: InvenTreePluginContext;
}) {
  const widgetContext = (context.context ?? {}) as WidgetPluginContext;
  const canPick = Boolean(widgetContext.can_pick ?? true);

  const [activeTab, setActiveTab] = useState<WidgetTab>('queue');
  const [data, setData] = useState<ReplenishmentQueueResponse | null>(null);
  const [velocityData, setVelocityData] =
    useState<VelocityAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [velocityLoading, setVelocityLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [velocityError, setVelocityError] = useState<string | null>(null);
  const [unitPk, setUnitPk] = useState<string>('all');
  const [windowDays, setWindowDays] = useState<string>('30');
  const [sortMode, setSortMode] = useState<ReplenishmentSortMode>('pick_route');
  const [busyBinPk, setBusyBinPk] = useState<number | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetchReplenishmentQueue(context.api, {
        unit_pk: unitPk === 'all' ? null : Number(unitPk),
        sort: sortMode
      });
      setData(response);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Central Supply replenishment queue.'
      );
    } finally {
      setLoading(false);
    }
  }, [context.api, unitPk, sortMode]);

  const loadVelocity = useCallback(async () => {
    setVelocityLoading(true);
    setVelocityError(null);
    try {
      const response = await fetchVelocityAnalytics(context.api, {
        unit_pk: unitPk === 'all' ? null : Number(unitPk),
        days: Number(windowDays) || 30
      });
      setVelocityData(response);
    } catch (err: unknown) {
      setVelocityError(
        err instanceof Error
          ? err.message
          : 'Unable to load bin velocity & upsizing analytics.'
      );
    } finally {
      setVelocityLoading(false);
    }
  }, [context.api, unitPk, windowDays]);

  useEffect(() => {
    void loadQueue();
    const timer = window.setInterval(() => {
      void loadQueue();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [loadQueue]);

  useEffect(() => {
    void loadVelocity();
  }, [loadVelocity]);

  const handleStartPick = async (locationPk: number) => {
    setBusyBinPk(locationPk);
    try {
      await startPickBin(context.api, locationPk);
      notifications?.show?.({
        title: 'Locked for Pick',
        message: `Bin #${locationPk} moved to PICKING.`,
        color: 'blue'
      });
      await loadQueue();
    } catch (err: unknown) {
      notifications?.show?.({
        title: 'Pick Failed',
        message: err instanceof Error ? err.message : 'Unable to start pick.',
        color: 'red'
      });
    } finally {
      setBusyBinPk(null);
    }
  };

  const handleMarkRestocked = async (locationPk: number) => {
    setBusyBinPk(locationPk);
    try {
      await restockBin(context.api, locationPk, {});
      notifications?.show?.({
        title: 'Marked Restocked',
        message: `Bin #${locationPk} reset to STOCKED.`,
        color: 'green'
      });
      await Promise.all([loadQueue(), loadVelocity()]);
    } catch (err: unknown) {
      notifications?.show?.({
        title: 'Restock Failed',
        message:
          err instanceof Error ? err.message : 'Unable to mark restocked.',
        color: 'red'
      });
    } finally {
      setBusyBinPk(null);
    }
  };

  const handleExportCsv = async () => {
    setExporting(true);
    try {
      const csv = await fetchReplenishmentCsv(context.api, {
        unit_pk: unitPk === 'all' ? null : Number(unitPk),
        sort: sortMode
      });
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `kanban_replenishment_${sortMode}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      notifications?.show?.({
        title: 'CSV Export Failed',
        message:
          err instanceof Error ? err.message : 'Could not export pick list.',
        color: 'red'
      });
    } finally {
      setExporting(false);
    }
  };

  const unitSource =
    data?.available_units ?? velocityData?.available_units ?? [];
  const unitOptions = [
    { value: 'all', label: 'All Hospital Units' },
    ...unitSource.map((u) => ({
      value: String(u.pk),
      label: u.name
    }))
  ];

  const upsizeCount = velocityData?.summary?.upsize_candidate_count ?? 0;

  return (
    <Stack gap='sm'>
      <Group justify='space-between' align='center' wrap='wrap'>
        <Group gap='xs' align='center' wrap='wrap'>
          <Title order={4}>Central Supply 2-Bin Replenishment</Title>
          <SegmentedControl
            size='xs'
            color='blue'
            value={activeTab}
            onChange={(val) => setActiveTab(val as WidgetTab)}
            data={[
              {
                label: `Active Pick Queue (${data?.total_open ?? 0})`,
                value: 'queue'
              },
              {
                label:
                  upsizeCount > 0
                    ? `Velocity & Upsizing (${upsizeCount} alert${upsizeCount === 1 ? '' : 's'})`
                    : 'Velocity & Upsizing',
                value: 'velocity'
              }
            ]}
          />
        </Group>

        <Group gap='xs' wrap='wrap'>
          {activeTab === 'queue' && (
            <Button
              size='xs'
              variant='light'
              color='blue'
              loading={exporting}
              onClick={() => void handleExportCsv()}
            >
              Export CSV
            </Button>
          )}
          <Button
            size='xs'
            variant='light'
            color='blue'
            loading={activeTab === 'queue' ? loading : velocityLoading}
            onClick={() =>
              void (activeTab === 'queue' ? loadQueue() : loadVelocity())
            }
          >
            Refresh
          </Button>
        </Group>
      </Group>

      {activeTab === 'queue' ? (
        <>
          {/* KPI Badges */}
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing='xs'>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Open Triggers
              </Text>
              <Text size='lg' fw={700}>
                {data?.total_open ?? 0}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                STAT Stockouts
              </Text>
              <Text
                size='lg'
                fw={700}
                c={(data?.stockout_count ?? 0) > 0 ? 'red' : undefined}
              >
                {data?.stockout_count ?? 0}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Active Picking
              </Text>
              <Text size='lg' fw={700} c='blue'>
                {data?.picking_count ?? 0}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Oldest Trigger Age
              </Text>
              <Text size='lg' fw={700}>
                {formatAgeMinutes(data?.oldest_trigger_minutes ?? 0)}
              </Text>
            </Paper>
          </SimpleGrid>

          {/* STAT Stockout Banner */}
          {(data?.stockout_count ?? 0) > 0 && (
            <Alert color='red' variant='filled' title='STAT Stockout Alert'>
              {data?.stockout_count} bin
              {data?.stockout_count === 1 ? '' : 's'} escalated to STAT
              priority. Pick these items first!
            </Alert>
          )}

          {/* Unit Filter & Route Ordering Controls */}
          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Select
              aria-label='Filter by Hospital Unit'
              size='xs'
              value={unitPk}
              onChange={(val) => setUnitPk(val ?? 'all')}
              data={unitOptions}
              style={{ minWidth: 180 }}
            />

            <SegmentedControl
              size='xs'
              color='blue'
              value={sortMode}
              onChange={(val) => setSortMode(val as ReplenishmentSortMode)}
              data={[
                { label: 'Warehouse Pick Order', value: 'pick_route' },
                { label: 'ED Put-Away Order', value: 'putaway_route' }
              ]}
            />
          </Group>

          {error && (
            <Alert color='red' title='Queue Error'>
              {error}
            </Alert>
          )}

          {loading && !data ? (
            <Group justify='center' py='md'>
              <Loader size='sm' />
              <Text size='sm' c='dimmed'>
                Loading replenishment queue...
              </Text>
            </Group>
          ) : data && data.queue.length === 0 ? (
            <Alert color='green' variant='light' title='All Bins Stocked'>
              No open 2-bin Kanban triggers for the selected filter.
            </Alert>
          ) : (
            <ScrollArea>
              <Table striped highlightOnHover verticalSpacing='xs' fz='xs'>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Status</Table.Th>
                    <Table.Th>Supply Item / MMIS #</Table.Th>
                    <Table.Th>Aisle</Table.Th>
                    <Table.Th>Unit / Rack / Shelf</Table.Th>
                    <Table.Th>Qty</Table.Th>
                    <Table.Th>Age</Table.Th>
                    {canPick && <Table.Th>Actions</Table.Th>}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {(data?.queue ?? []).map((row) => {
                    const style = BIN_STATUS_STYLES[row.kanban_state];
                    const isBusy = busyBinPk === row.location_pk;
                    return (
                      <Table.Tr key={row.location_pk}>
                        <Table.Td>
                          <Badge
                            size='xs'
                            color={style.mantineColor}
                            variant={
                              row.kanban_state === 'STOCKOUT_ALERT'
                                ? 'filled'
                                : 'light'
                            }
                          >
                            {style.badgeGlyph} {style.label}
                          </Badge>
                        </Table.Td>
                        <Table.Td>
                          <Stack gap={0}>
                            <Text size='xs' fw={600}>
                              {row.part_name || row.bin_name}
                            </Text>
                            {row.mmis_item_number && (
                              <Text size='xs' c='dimmed' ff='monospace'>
                                {row.mmis_item_number}
                              </Text>
                            )}
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Text size='xs' ff='monospace'>
                            {row.warehouse_aisle || '-'}
                          </Text>
                        </Table.Td>
                        <Table.Td>
                          <Stack gap={0}>
                            {row.rack_pk && context.navigate ? (
                              <Button
                                size='compact-xs'
                                variant='subtle'
                                color='blue'
                                px={0}
                                justify='flex-start'
                                onClick={() =>
                                  context.navigate(
                                    `/stock/location/${row.rack_pk}/`
                                  )
                                }
                              >
                                {row.unit ? `${row.unit} / ` : ''}
                                {row.rack_code}
                              </Button>
                            ) : (
                              <Text size='xs' fw={500}>
                                {row.unit ? `${row.unit} / ` : ''}
                                {row.rack_code}
                              </Text>
                            )}
                            <Text size='xs' c='dimmed'>
                              Shelf S{row.shelf_index} &middot;{' '}
                              {row.barcode_payload}
                            </Text>
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Text size='xs' fw={700}>
                            {row.bin_qty}
                          </Text>
                        </Table.Td>
                        <Table.Td>{formatAgeMinutes(row.age_minutes)}</Table.Td>
                        {canPick && (
                          <Table.Td>
                            <Group gap={6} wrap='nowrap'>
                              {row.kanban_state !== 'PICKING' && (
                                <Button
                                  size='xs'
                                  mih={44}
                                  color='blue'
                                  variant='light'
                                  loading={isBusy}
                                  onClick={() =>
                                    void handleStartPick(row.location_pk)
                                  }
                                >
                                  Start Pick
                                </Button>
                              )}
                              <Button
                                size='xs'
                                mih={44}
                                color='green'
                                variant='light'
                                loading={isBusy}
                                onClick={() =>
                                  void handleMarkRestocked(row.location_pk)
                                }
                              >
                                Mark Restocked
                              </Button>
                            </Group>
                          </Table.Td>
                        )}
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </ScrollArea>
          )}
        </>
      ) : (
        /* Velocity & Bin Right-Sizing Analytics View (Phase 5) */
        <>
          <SimpleGrid cols={{ base: 2, sm: 4 }} spacing='xs'>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Upsize Candidates
              </Text>
              <Text size='lg' fw={700} c={upsizeCount > 0 ? 'orange' : 'green'}>
                {upsizeCount}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                STAT Stockouts ({windowDays}d)
              </Text>
              <Text
                size='lg'
                fw={700}
                c={
                  (velocityData?.summary?.total_stockouts ?? 0) > 0
                    ? 'red'
                    : undefined
                }
              >
                {velocityData?.summary?.total_stockouts ?? 0}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Triggers ({windowDays}d)
              </Text>
              <Text size='lg' fw={700} c='blue'>
                {velocityData?.summary?.total_triggers ?? 0}
              </Text>
            </Paper>
            <Paper withBorder p='xs' radius='sm'>
              <Text size='xs' c='dimmed'>
                Avg Replenish Cycle
              </Text>
              <Text size='lg' fw={700}>
                {velocityData?.summary?.avg_cycle_minutes != null
                  ? formatAgeMinutes(
                      Math.round(velocityData.summary.avg_cycle_minutes)
                    )
                  : '—'}
              </Text>
            </Paper>
          </SimpleGrid>

          {upsizeCount > 0 && (
            <Alert
              color='orange'
              variant='light'
              title='Bin Right-Sizing Recommendations'
            >
              {upsizeCount} bin{upsizeCount === 1 ? '' : 's'} experienced
              repeated STAT stockouts or high replenishment velocity over the
              last {windowDays} days. Click any rack code to adjust{' '}
              <code>bin_qty</code> in the Planogram editor.
            </Alert>
          )}

          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Group gap='xs' wrap='wrap'>
              <Select
                aria-label='Filter Analytics by Hospital Unit'
                size='xs'
                value={unitPk}
                onChange={(val) => setUnitPk(val ?? 'all')}
                data={unitOptions}
                style={{ minWidth: 180 }}
              />
              {velocityData?.data_source === 'live_snapshot' && (
                <Badge size='xs' color='gray' variant='light'>
                  Live Snapshot (awaiting audit log history)
                </Badge>
              )}
            </Group>

            <SegmentedControl
              size='xs'
              color='blue'
              value={windowDays}
              onChange={(val) => setWindowDays(val)}
              data={[
                { label: '7 Days', value: '7' },
                { label: '30 Days', value: '30' },
                { label: '90 Days', value: '90' }
              ]}
            />
          </Group>

          {velocityError && (
            <Alert color='red' title='Analytics Error'>
              {velocityError}
            </Alert>
          )}

          {velocityLoading && !velocityData ? (
            <Group justify='center' py='md'>
              <Loader size='sm' />
              <Text size='sm' c='dimmed'>
                Calculating replenishment velocity...
              </Text>
            </Group>
          ) : velocityData && velocityData.bins.length === 0 ? (
            <Alert color='blue' variant='light' title='No Kanban Bins Found'>
              Configure wire racks and Kanban bins to track replenishment
              velocity.
            </Alert>
          ) : (
            <ScrollArea>
              <Table striped highlightOnHover verticalSpacing='xs' fz='xs'>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Priority</Table.Th>
                    <Table.Th>Supply Item / MMIS #</Table.Th>
                    <Table.Th>Unit / Rack / Shelf</Table.Th>
                    <Table.Th>Triggers / STAT</Table.Th>
                    <Table.Th>Avg Cycle</Table.Th>
                    <Table.Th>Bin Qty</Table.Th>
                    <Table.Th>Recommendation</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {(velocityData?.bins ?? []).map((row) => {
                    const badge = priorityBadgeStyle(row.upsize_priority);
                    const needsUpsize =
                      row.recommended_bin_qty > row.current_bin_qty;
                    return (
                      <Table.Tr key={row.location_pk}>
                        <Table.Td>
                          <Badge
                            size='xs'
                            color={badge.color}
                            variant={badge.variant}
                          >
                            {badge.label}
                          </Badge>
                        </Table.Td>
                        <Table.Td>
                          <Stack gap={0}>
                            <Text size='xs' fw={600}>
                              {row.part_name || row.bin_name}
                            </Text>
                            {row.mmis_item_number && (
                              <Text size='xs' c='dimmed' ff='monospace'>
                                {row.mmis_item_number}
                              </Text>
                            )}
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Stack gap={0}>
                            {row.rack_pk && context.navigate ? (
                              <Button
                                size='compact-xs'
                                variant='subtle'
                                color='blue'
                                px={0}
                                justify='flex-start'
                                onClick={() =>
                                  context.navigate(
                                    `/stock/location/${row.rack_pk}/`
                                  )
                                }
                              >
                                {row.unit_name ? `${row.unit_name} / ` : ''}
                                {row.rack_code}
                              </Button>
                            ) : (
                              <Text size='xs' fw={500}>
                                {row.unit_name ? `${row.unit_name} / ` : ''}
                                {row.rack_code}
                              </Text>
                            )}
                            <Text size='xs' c='dimmed'>
                              Shelf S{row.shelf_index}
                            </Text>
                          </Stack>
                        </Table.Td>
                        <Table.Td>
                          <Text size='xs' fw={600}>
                            {row.trigger_count} ({row.triggers_per_week}/wk)
                          </Text>
                          {row.stockout_count > 0 && (
                            <Text size='xs' c='red' fw={600}>
                              {row.stockout_count} STAT
                            </Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          {row.avg_cycle_minutes != null
                            ? formatAgeMinutes(
                                Math.round(row.avg_cycle_minutes)
                              )
                            : '—'}
                        </Table.Td>
                        <Table.Td>
                          {needsUpsize ? (
                            <Text size='xs' fw={700} c='orange'>
                              {row.current_bin_qty} &rarr;{' '}
                              {row.recommended_bin_qty}
                            </Text>
                          ) : (
                            <Text size='xs'>{row.current_bin_qty}</Text>
                          )}
                        </Table.Td>
                        <Table.Td>
                          <Text size='xs' c='dimmed'>
                            {row.recommendation_reason}
                          </Text>
                        </Table.Td>
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </ScrollArea>
          )}
        </>
      )}
    </Stack>
  );
}

/**
 * InvenTree UI entrypoint for the Central Supply dashboard widget.
 */
export function renderReplenishWidget(context: InvenTreePluginContext) {
  checkPluginVersion(context);
  return <ReplenishWidget context={context} />;
}
