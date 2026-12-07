import {
  Alert,
  Badge,
  Button,
  Checkbox,
  FileInput,
  Group,
  Modal,
  Paper,
  ScrollArea,
  SegmentedControl,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Textarea
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useState } from 'react';
import type { BulkImportResponse, DisplayUnit } from '../types/planogram';
import { formatDimension } from '../utils/geometry';
import { exportPaperInventoryWorksheetPdf } from '../utils/pdfExport';

export interface InventoryImportModalProps {
  opened: boolean;
  onClose: () => void;
  displayUnit: DisplayUnit;
  onDownloadTemplateCsv: () => Promise<string>;
  onSubmitImport: (options: {
    file?: File | null;
    csvText?: string;
    dryRun: boolean;
    createMissingParts: boolean;
  }) => Promise<BulkImportResponse>;
  onImportCommitted: (response: BulkImportResponse) => void;
}

type InputSourceMode = 'file' | 'paste';

function extractErrorMessage(err: unknown, fallback: string): string {
  const axiosErr = err as { response?: { data?: { detail?: string } } };
  if (axiosErr?.response?.data?.detail) {
    return axiosErr.response.data.detail;
  }
  return err instanceof Error ? err.message : fallback;
}

export function InventoryImportModal({
  opened,
  onClose,
  displayUnit,
  onDownloadTemplateCsv,
  onSubmitImport,
  onImportCommitted
}: InventoryImportModalProps) {
  const [sourceMode, setSourceMode] = useState<InputSourceMode>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pastedText, setPastedText] = useState<string>('');
  const [createMissingParts, setCreateMissingParts] = useState<boolean>(true);
  const [preview, setPreview] = useState<BulkImportResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(false);
  const [committing, setCommitting] = useState<boolean>(false);
  const [downloadingTpl, setDownloadingTpl] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const hasInput =
    sourceMode === 'file'
      ? selectedFile !== null
      : pastedText.trim().length > 0;

  const handleDownloadTemplate = async () => {
    setDownloadingTpl(true);
    try {
      const csv = await onDownloadTemplateCsv();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'kanban_inventory_import_template.csv';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Unable to download import template.'));
    } finally {
      setDownloadingTpl(false);
    }
  };

  const handleRunPreview = async () => {
    if (!hasInput) {
      setError(
        'Select a CSV/Excel (.xlsx) file or paste spreadsheet rows first.'
      );
      return;
    }
    setLoadingPreview(true);
    setError(null);
    try {
      const res = await onSubmitImport({
        file: sourceMode === 'file' ? selectedFile : null,
        csvText: sourceMode === 'paste' ? pastedText : undefined,
        dryRun: true,
        createMissingParts
      });
      setPreview(res);
    } catch (err: unknown) {
      setPreview(null);
      setError(extractErrorMessage(err, 'Failed to validate spreadsheet.'));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleCommit = async () => {
    if (!hasInput || !preview?.can_commit) {
      return;
    }
    setCommitting(true);
    setError(null);
    try {
      const res = await onSubmitImport({
        file: sourceMode === 'file' ? selectedFile : null,
        csvText: sourceMode === 'paste' ? pastedText : undefined,
        dryRun: false,
        createMissingParts
      });
      notifications?.show?.({
        title: 'Inventory Load-Up Complete',
        message: `Imported ${res.summary.bins_to_place} Kanban bin${res.summary.bins_to_place === 1 ? '' : 's'} across ${res.racks_preview.length} rack${res.racks_preview.length === 1 ? '' : 's'}.`,
        color: 'green'
      });
      onImportCommitted(res);
      setPreview(null);
      setSelectedFile(null);
      setPastedText('');
      onClose();
    } catch (err: unknown) {
      setError(extractErrorMessage(err, 'Failed to commit inventory import.'));
    } finally {
      setCommitting(false);
    }
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title='Bulk Inventory & Planogram Load-Up (CSV / Excel)'
      size='xl'
    >
      <Stack gap='sm'>
        {/* Step 1: Paper Tally Worksheet & Spreadsheet Template Downloads */}
        <Paper withBorder radius='md' p='sm'>
          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Stack gap={2} style={{ flex: 1, minWidth: 220 }}>
              <Text size='sm' fw={600}>
                1. Prepare Paper Sheet or Spreadsheet
              </Text>
              <Text size='xs' c='dimmed'>
                Print a blank clipboard worksheet for staff walking supply
                rooms, or download the CSV/Excel template. Bins auto-pack
                left-to-right on each shelf—no millimeter math required.
              </Text>
            </Stack>
            <Group gap='xs' wrap='wrap'>
              <Button
                size='xs'
                color='blue'
                variant='light'
                onClick={() => exportPaperInventoryWorksheetPdf({})}
              >
                Print Blank Worksheet (PDF)
              </Button>
              <Button
                size='xs'
                color='blue'
                variant='filled'
                loading={downloadingTpl}
                onClick={() => void handleDownloadTemplate()}
              >
                Download CSV/Excel Template
              </Button>
            </Group>
          </Group>
        </Paper>

        {/* Step 2: Upload .csv/.xlsx or Paste directly from Excel / Google Sheets */}
        <Paper withBorder radius='md' p='sm'>
          <Stack gap='sm'>
            <Group justify='space-between' align='center' wrap='wrap'>
              <Text size='sm' fw={600}>
                2. Upload Spreadsheet or Paste Rows
              </Text>
              <SegmentedControl
                size='xs'
                color='blue'
                value={sourceMode}
                onChange={(val) => {
                  setSourceMode(val as InputSourceMode);
                  setPreview(null);
                  setError(null);
                }}
                data={[
                  { label: 'Upload CSV / Excel (.xlsx)', value: 'file' },
                  { label: 'Paste from Excel / Sheets', value: 'paste' }
                ]}
              />
            </Group>

            {sourceMode === 'file' ? (
              <FileInput
                aria-label='Upload inventory spreadsheet'
                placeholder='Choose .csv or .xlsx file...'
                accept='.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                value={selectedFile}
                onChange={(file) => {
                  setSelectedFile(file);
                  setPreview(null);
                  setError(null);
                }}
                clearable
              />
            ) : (
              <Textarea
                aria-label='Paste CSV or Excel rows'
                placeholder='Paste copied columns directly from Excel, Google Sheets, or CSV (include the header row)...'
                rows={6}
                ff='monospace'
                value={pastedText}
                onChange={(e) => {
                  setPastedText(e.currentTarget.value);
                  setPreview(null);
                  setError(null);
                }}
              />
            )}

            <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
              <Checkbox
                label='Auto-create missing Parts in InvenTree (matches existing Parts by IPN/Name first)'
                checked={createMissingParts}
                onChange={(e) => {
                  setCreateMissingParts(e.currentTarget.checked);
                  setPreview(null);
                }}
                size='xs'
              />
              <Button
                size='xs'
                color='blue'
                variant='filled'
                disabled={!hasInput}
                loading={loadingPreview}
                onClick={() => void handleRunPreview()}
              >
                Validate &amp; Preview Import
              </Button>
            </Group>
          </Stack>
        </Paper>

        {error && (
          <Alert color='red' title='Import Error'>
            {error}
          </Alert>
        )}

        {/* Step 3: Dry-Run Preview & Atomic Commit */}
        {preview && (
          <Stack gap='sm'>
            <SimpleGrid cols={{ base: 2, sm: 5 }} spacing='xs'>
              <Paper withBorder p='xs' radius='sm'>
                <Text size='xs' c='dimmed'>
                  Valid Bins
                </Text>
                <Text size='md' fw={700} c='blue'>
                  {preview.summary.valid_rows} / {preview.summary.total_rows}
                </Text>
              </Paper>
              <Paper withBorder p='xs' radius='sm'>
                <Text size='xs' c='dimmed'>
                  Rooms
                </Text>
                <Text size='md' fw={700}>
                  +{preview.summary.rooms_to_create} new /{' '}
                  {preview.summary.rooms_existing} existing
                </Text>
              </Paper>
              <Paper withBorder p='xs' radius='sm'>
                <Text size='xs' c='dimmed'>
                  Wire Racks
                </Text>
                <Text size='md' fw={700}>
                  +{preview.summary.racks_to_create} new /{' '}
                  {preview.summary.racks_to_update} update
                </Text>
              </Paper>
              <Paper withBorder p='xs' radius='sm'>
                <Text size='xs' c='dimmed'>
                  Parts
                </Text>
                <Text size='md' fw={700}>
                  {preview.summary.parts_matched} matched / +
                  {preview.summary.parts_to_create} new
                </Text>
              </Paper>
              <Paper withBorder p='xs' radius='sm'>
                <Text size='xs' c='dimmed'>
                  Validation Errors
                </Text>
                <Text
                  size='md'
                  fw={700}
                  c={preview.summary.error_count > 0 ? 'red' : 'green'}
                >
                  {preview.summary.error_count}
                </Text>
              </Paper>
            </SimpleGrid>

            {/* Per-Rack Auto-Packing Utilization Pills */}
            {preview.racks_preview.length > 0 && (
              <Group gap='xs' wrap='wrap'>
                {preview.racks_preview.map((rack) => (
                  <Badge
                    key={`${rack.room}-${rack.rack_code}`}
                    color={rack.errors.length > 0 ? 'red' : 'blue'}
                    variant='light'
                  >
                    {rack.room} / {rack.rack_code} ({rack.rack_template_id}):{' '}
                    {rack.bin_count} bins &middot; max shelf{' '}
                    {rack.max_shelf_usage_pct}% full
                  </Badge>
                ))}
              </Group>
            )}

            {!preview.can_commit && (
              <Alert color='red' title='Fix Validation Errors Before Importing'>
                Resolve the highlighted row or shelf-capacity errors below and
                click <strong>Validate &amp; Preview Import</strong> again.
              </Alert>
            )}

            <ScrollArea.Autosize mah={280} type='auto'>
              <Table striped highlightOnHover fz='xs' verticalSpacing={6}>
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Row</Table.Th>
                    <Table.Th>Status</Table.Th>
                    <Table.Th>Room / Rack</Table.Th>
                    <Table.Th>Auto-Packed Slot</Table.Th>
                    <Table.Th>Bin Template</Table.Th>
                    <Table.Th>Part / IPN</Table.Th>
                    <Table.Th>Qty</Table.Th>
                    <Table.Th>Details</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {preview.rows.map((row) => (
                    <Table.Tr key={row.row_number}>
                      <Table.Td>{row.row_number}</Table.Td>
                      <Table.Td>
                        <Badge
                          size='xs'
                          color={
                            row.status === 'error'
                              ? 'red'
                              : row.status === 'update'
                                ? 'blue'
                                : 'green'
                          }
                          variant={row.status === 'error' ? 'filled' : 'light'}
                        >
                          {row.status.toUpperCase()}
                        </Badge>
                      </Table.Td>
                      <Table.Td>
                        <Text size='xs' fw={600}>
                          {row.rack_code || '-'}
                        </Text>
                        <Text size='xs' c='dimmed'>
                          {row.unit} / {row.room}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size='xs' ff='monospace'>
                          {row.slot_code}
                        </Text>
                        <Text size='xs' c='dimmed'>
                          @ {formatDimension(row.x_offset_mm, displayUnit)}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size='xs'>{row.bin_template_id}</Text>
                        <Text size='xs' c='dimmed'>
                          {row.layout_mode.replace(/_/g, ' ')}
                        </Text>
                      </Table.Td>
                      <Table.Td>
                        <Text size='xs' fw={500}>
                          {row.part_name || '-'}
                        </Text>
                        <Group gap={4}>
                          {row.part_ipn && (
                            <Text size='xs' c='dimmed' ff='monospace'>
                              {row.part_ipn}
                            </Text>
                          )}
                          <Badge
                            size='xs'
                            color={
                              row.part_action === 'match'
                                ? 'green'
                                : row.part_action === 'create'
                                  ? 'blue'
                                  : 'red'
                            }
                            variant='light'
                          >
                            {row.part_action === 'match'
                              ? 'Matched'
                              : row.part_action === 'create'
                                ? 'New Part'
                                : 'Missing'}
                          </Badge>
                        </Group>
                      </Table.Td>
                      <Table.Td>{row.bin_qty}</Table.Td>
                      <Table.Td>
                        {row.errors.length > 0 ? (
                          <Text size='xs' c='red'>
                            {row.errors.join(' ')}
                          </Text>
                        ) : row.warnings.length > 0 ? (
                          <Text size='xs' c='orange'>
                            {row.warnings.join(' ')}
                          </Text>
                        ) : (
                          <Text size='xs' c='green'>
                            Ready
                          </Text>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </ScrollArea.Autosize>

            <Group justify='flex-end' gap='xs'>
              <Button size='sm' variant='default' onClick={onClose}>
                Cancel
              </Button>
              <Button
                size='sm'
                color='blue'
                variant='filled'
                disabled={!preview.can_commit}
                loading={committing}
                onClick={() => void handleCommit()}
              >
                Commit Import ({preview.summary.bins_to_place} Bins)
              </Button>
            </Group>
          </Stack>
        )}
      </Stack>
    </Modal>
  );
}
