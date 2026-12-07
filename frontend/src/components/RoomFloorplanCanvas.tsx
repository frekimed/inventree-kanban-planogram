import {
  Alert,
  Badge,
  Box,
  Button,
  Divider,
  Group,
  NumberInput,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton
} from '@mantine/core';
import type Konva from 'konva';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Circle,
  Group as KonvaGroup,
  Text as KonvaText,
  Layer,
  Line,
  Rect,
  Stage
} from 'react-konva';
import type {
  DisplayUnit,
  RoomFloorplanFixture,
  RoomFloorplanItem,
  RoomFloorplanResponse,
  RoomFloorplanUpdatePayload,
  RoomWallKind,
  RoomWallSegment,
  RotationDeg
} from '../types/planogram';
import { formatDimension, MM_PER_INCH } from '../utils/geometry';
import {
  buildRoomShapePreset,
  computeRoomCanvasMetrics,
  constrainOrthogonalEndpoint,
  filterRoomItems,
  matchesRoomFixtureSearch,
  type RoomShapePreset,
  rotatedFootprintMm,
  type SnappedWallPoint,
  snapRoomCoord,
  snapWallPointWithEndpoints,
  splitWallSegment,
  validateRoomFixturePlacement,
  wallLengthMm
} from '../utils/roomGeometry';
import { BIN_STATUS_STYLES } from '../utils/statusStyles';

export type RoomEditorTool = 'select' | 'wall' | 'partition' | 'doorway';

export interface RoomFloorplanCanvasProps {
  floorplan: RoomFloorplanResponse;
  displayUnit: DisplayUnit;
  onChangeDisplayUnit: (unit: DisplayUnit) => void;
  canEdit: boolean;
  isSaving: boolean;
  saveError: string | null;
  searchQuery: string;
  onChangeSearchQuery: (query: string) => void;
  onOpenRack: (
    rackPk: number,
    focus?: { shelfIndex?: number | null; binLocationPk?: number | null }
  ) => void;
  onSaveFloorplan: (payload: RoomFloorplanUpdatePayload) => Promise<void>;
  onRefresh: () => void;
  onOpenAddRack?: () => void;
  onOpenBulkImport?: () => void;
  onPrintBlankWorksheet?: () => void;
}

interface FixtureDragFeedback {
  pk: number;
  ghostXPx: number;
  ghostYPx: number;
  widthPx: number;
  depthPx: number;
  snappedXMm: number;
  snappedYMm: number;
  valid: boolean;
  message?: string;
}

interface WallDraftState {
  startXMm: number;
  startYMm: number;
  endXMm: number;
  endYMm: number;
  kind: RoomWallKind;
  /** 'drag' while mouse is held from first mousedown; 'chain' after click-release for multi-segment drawing. */
  interaction: 'drag' | 'chain';
}

const DEFAULT_STAGE_WIDTH = 740;
const STAGE_HEIGHT = 540;

function setStageCursor(
  event: Konva.KonvaEventObject<MouseEvent | DragEvent>,
  cursor: string
) {
  const container = event.target.getStage()?.container();
  if (container) {
    container.style.cursor = cursor;
  }
}

export function RoomFloorplanCanvas({
  floorplan,
  displayUnit,
  onChangeDisplayUnit,
  canEdit,
  isSaving,
  saveError,
  searchQuery,
  onChangeSearchQuery,
  onOpenRack,
  onSaveFloorplan,
  onRefresh,
  onOpenAddRack,
  onOpenBulkImport,
  onPrintBlankWorksheet
}: RoomFloorplanCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] =
    useState<number>(DEFAULT_STAGE_WIDTH);
  const [editMode, setEditMode] = useState<boolean>(false);
  const [editorTool, setEditorTool] = useState<RoomEditorTool>('select');
  const [draft, setDraft] = useState<RoomFloorplanResponse>(floorplan);
  const [selectedFixturePk, setSelectedFixturePk] = useState<number | null>(
    null
  );
  const [selectedWallId, setSelectedWallId] = useState<string | null>(null);
  const [selectedItemBinPk, setSelectedItemBinPk] = useState<number | null>(
    null
  );
  const [wallDraft, setWallDraft] = useState<WallDraftState | null>(null);
  const [hoverSnapPt, setHoverSnapPt] = useState<SnappedWallPoint | null>(null);
  const [dragFeedback, setDragFeedback] = useState<FixtureDragFeedback | null>(
    null
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(floorplan);
    setLocalError(null);
    setSelectedWallId(null);
    setSelectedItemBinPk(null);
    setWallDraft(null);
  }, [floorplan]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }
    const updateWidth = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 240) {
        setViewportWidth(next);
      }
    };
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keyboard shortcuts in Edit Mode: Escape cancels wall drawing; Delete/Backspace removes selected wall
  useEffect(() => {
    if (!editMode) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT')
      ) {
        return;
      }
      if (event.key === 'Escape') {
        if (wallDraft) {
          event.preventDefault();
          setWallDraft(null);
        } else if (editorTool !== 'select') {
          event.preventDefault();
          setEditorTool('select');
          setHoverSnapPt(null);
        }
        return;
      }
      if (
        selectedWallId &&
        (event.key === 'Delete' || event.key === 'Backspace')
      ) {
        event.preventDefault();
        setDraft((prev) => ({
          ...prev,
          walls: (prev.walls ?? []).filter((w) => w.id !== selectedWallId)
        }));
        setSelectedWallId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editMode, editorTool, selectedWallId, wallDraft]);

  const isDirty = draft !== floorplan;
  const walls = useMemo(() => draft.walls ?? [], [draft.walls]);
  const items = useMemo(() => draft.items ?? [], [draft.items]);

  const metrics = useMemo(
    () =>
      computeRoomCanvasMetrics(
        viewportWidth,
        STAGE_HEIGHT,
        draft.dimensions_mm
      ),
    [viewportWidth, draft.dimensions_mm]
  );

  const selectedFixture = useMemo(
    () =>
      draft.fixtures.find((f) => f.location_pk === selectedFixturePk) ?? null,
    [draft.fixtures, selectedFixturePk]
  );

  const selectedWall = useMemo(
    () => walls.find((w) => w.id === selectedWallId) ?? null,
    [walls, selectedWallId]
  );

  const filteredItems = useMemo(
    () => filterRoomItems(items, searchQuery),
    [items, searchQuery]
  );

  const selectedSearchItem: RoomFloorplanItem | null = useMemo(() => {
    if (selectedItemBinPk === null) {
      return null;
    }
    return items.find((i) => i.bin_location_pk === selectedItemBinPk) ?? null;
  }, [items, selectedItemBinPk]);

  useEffect(() => {
    if (
      selectedItemBinPk !== null &&
      !filteredItems.some((m) => m.item.bin_location_pk === selectedItemBinPk)
    ) {
      setSelectedItemBinPk(null);
    }
  }, [filteredItems, selectedItemBinPk]);

  const matchingRackPksFromItems = useMemo(() => {
    const pks = new Set<number>();
    for (const m of filteredItems) {
      pks.add(m.item.rack_pk);
    }
    return pks;
  }, [filteredItems]);

  const searchActive = searchQuery.trim().length > 0;
  const matchingFixtureCount = useMemo(() => {
    if (!searchActive) {
      return draft.fixtures.length;
    }
    return draft.fixtures.filter(
      (f) =>
        matchingRackPksFromItems.has(f.location_pk) ||
        matchesRoomFixtureSearch(f, searchQuery)
    ).length;
  }, [draft.fixtures, matchingRackPksFromItems, searchActive, searchQuery]);

  const gridStepMm = displayUnit === 'in' ? 12 * MM_PER_INCH : 300;
  const verticalGridLines = useMemo(() => {
    const lines: number[] = [];
    for (let x = gridStepMm; x < draft.dimensions_mm.width; x += gridStepMm) {
      lines.push(x);
    }
    return lines;
  }, [draft.dimensions_mm.width, gridStepMm]);

  const horizontalGridLines = useMemo(() => {
    const lines: number[] = [];
    for (let y = gridStepMm; y < draft.dimensions_mm.depth; y += gridStepMm) {
      lines.push(y);
    }
    return lines;
  }, [draft.dimensions_mm.depth, gridStepMm]);

  const isWallDrawingTool =
    editMode &&
    (editorTool === 'wall' ||
      editorTool === 'partition' ||
      editorTool === 'doorway');

  const pointerToSnappedRoomMm = (
    stage: Konva.Stage | null,
    excludeWallId?: string
  ): SnappedWallPoint | null => {
    const pos = stage?.getPointerPosition();
    if (!pos) {
      return null;
    }
    const rawXMm = (pos.x - metrics.roomLeftPx) / metrics.scale;
    const rawYMm = (pos.y - metrics.roomTopPx) / metrics.scale;
    return snapWallPointWithEndpoints(
      rawXMm,
      rawYMm,
      draft.dimensions_mm,
      draft.grid_mm,
      walls,
      { excludeWallId }
    );
  };

  const commitWallSegment = (
    startXMm: number,
    startYMm: number,
    endXMm: number,
    endYMm: number,
    kind: RoomWallKind
  ): RoomWallSegment | null => {
    const len = wallLengthMm({
      x1_mm: startXMm,
      y1_mm: startYMm,
      x2_mm: endXMm,
      y2_mm: endYMm
    });
    if (len < Math.max(50, draft.grid_mm * 0.5)) {
      return null;
    }
    const newWall: RoomWallSegment = {
      id: `${kind}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      x1_mm: startXMm,
      y1_mm: startYMm,
      x2_mm: endXMm,
      y2_mm: endYMm,
      thickness_mm: kind === 'partition' ? 80 : 120,
      kind,
      label: kind === 'doorway' ? 'Door' : ''
    };
    setDraft((prev) => ({
      ...prev,
      walls: [...(prev.walls ?? []), newWall]
    }));
    setSelectedWallId(newWall.id);
    setLocalError(null);
    return newWall;
  };

  const handleStageMouseDown = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (!editMode) {
      return;
    }
    const stage = event.target.getStage();

    if (isWallDrawingTool) {
      const pt = pointerToSnappedRoomMm(stage);
      if (!pt) {
        return;
      }
      setSelectedFixturePk(null);

      // If already chaining click-to-click, this click finishes the current segment and starts the next!
      if (wallDraft && wallDraft.interaction === 'chain') {
        const shiftHeld =
          'shiftKey' in event.evt ? Boolean(event.evt.shiftKey) : false;
        const targetPt = pt.snappedToVertex
          ? pt
          : {
              ...constrainOrthogonalEndpoint(
                { x_mm: wallDraft.startXMm, y_mm: wallDraft.startYMm },
                pt,
                shiftHeld
              ),
              snappedToVertex: false
            };

        const committed = commitWallSegment(
          wallDraft.startXMm,
          wallDraft.startYMm,
          targetPt.x_mm,
          targetPt.y_mm,
          wallDraft.kind
        );

        if (!committed) {
          // Clicking the same point finishes the chain cleanly
          setWallDraft(null);
          return;
        }

        // If user snapped onto an existing corner (closing an L-shape/room), stop chain cleanly;
        // otherwise keep chaining from the new corner for fast multi-wall drawing!
        if (targetPt.snappedToVertex || wallDraft.kind === 'doorway') {
          setWallDraft(null);
        } else {
          setWallDraft({
            startXMm: targetPt.x_mm,
            startYMm: targetPt.y_mm,
            endXMm: targetPt.x_mm,
            endYMm: targetPt.y_mm,
            kind: editorTool as RoomWallKind,
            interaction: 'chain'
          });
        }
        return;
      }

      // First press: start in 'drag' mode (if user drags & releases -> places wall; if user clicks & releases -> enters 'chain' mode!)
      setSelectedWallId(null);
      setWallDraft({
        startXMm: pt.x_mm,
        startYMm: pt.y_mm,
        endXMm: pt.x_mm,
        endYMm: pt.y_mm,
        kind: editorTool as RoomWallKind,
        interaction: 'drag'
      });
      return;
    }

    // Clicking empty background deselects active rack/wall
    if (event.target === stage || event.target.name() === 'room-floor-bg') {
      setSelectedFixturePk(null);
      setSelectedWallId(null);
    }
  };

  const handleStageMouseMove = (
    event: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (!editMode) {
      return;
    }
    const stage = event.target.getStage();
    if (!isWallDrawingTool) {
      if (hoverSnapPt) {
        setHoverSnapPt(null);
      }
      return;
    }

    const pt = pointerToSnappedRoomMm(stage);
    if (!pt) {
      return;
    }

    if (!wallDraft) {
      setHoverSnapPt(pt);
      return;
    }

    const shiftHeld =
      'shiftKey' in event.evt ? Boolean(event.evt.shiftKey) : false;
    const targetPt: SnappedWallPoint = pt.snappedToVertex
      ? pt
      : {
          ...constrainOrthogonalEndpoint(
            { x_mm: wallDraft.startXMm, y_mm: wallDraft.startYMm },
            pt,
            shiftHeld
          ),
          snappedToVertex: false
        };

    setHoverSnapPt(targetPt);
    setWallDraft((prev) =>
      prev ? { ...prev, endXMm: targetPt.x_mm, endYMm: targetPt.y_mm } : null
    );
  };

  const handleStageMouseUp = () => {
    if (!wallDraft || wallDraft.interaction !== 'drag') {
      return;
    }
    const len = wallLengthMm({
      x1_mm: wallDraft.startXMm,
      y1_mm: wallDraft.startYMm,
      x2_mm: wallDraft.endXMm,
      y2_mm: wallDraft.endYMm
    });

    if (len >= Math.max(50, draft.grid_mm * 0.5)) {
      // User clicked-and-dragged: commit the drawn wall immediately!
      commitWallSegment(
        wallDraft.startXMm,
        wallDraft.startYMm,
        wallDraft.endXMm,
        wallDraft.endYMm,
        wallDraft.kind
      );
      setWallDraft(null);
    } else {
      // User clicked and released in place: switch to Click-to-Click Polyline mode!
      setWallDraft((prev) => (prev ? { ...prev, interaction: 'chain' } : null));
    }
  };

  const handleStageDblClick = () => {
    if (wallDraft) {
      setWallDraft(null);
    }
  };

  const updateWallEndpointFromNode = (
    wallId: string,
    endpoint: 'start' | 'end',
    node: Konva.Node
  ) => {
    const rawXMm = (node.x() - metrics.roomLeftPx) / metrics.scale;
    const rawYMm = (node.y() - metrics.roomTopPx) / metrics.scale;
    const snapped = snapWallPointWithEndpoints(
      rawXMm,
      rawYMm,
      draft.dimensions_mm,
      draft.grid_mm,
      walls,
      { excludeWallId: wallId }
    );
    node.position({
      x: metrics.roomLeftPx + snapped.x_mm * metrics.scale,
      y: metrics.roomTopPx + snapped.y_mm * metrics.scale
    });
    setDraft((prev) => ({
      ...prev,
      walls: (prev.walls ?? []).map((w) => {
        if (w.id !== wallId) {
          return w;
        }
        const next =
          endpoint === 'start'
            ? { ...w, x1_mm: snapped.x_mm, y1_mm: snapped.y_mm }
            : { ...w, x2_mm: snapped.x_mm, y2_mm: snapped.y_mm };
        if (next.x1_mm === next.x2_mm && next.y1_mm === next.y2_mm) {
          return w;
        }
        return next;
      })
    }));
  };

  const computeDragState = (
    fixture: RoomFloorplanFixture,
    nodeX: number,
    nodeY: number
  ): FixtureDragFeedback => {
    const foot = rotatedFootprintMm(
      fixture.width_mm,
      fixture.depth_mm,
      fixture.rotation_deg
    );
    const rawXMm = (nodeX - metrics.roomLeftPx) / metrics.scale;
    const rawYMm = (nodeY - metrics.roomTopPx) / metrics.scale;
    const snappedXMm = snapRoomCoord(
      rawXMm,
      foot.widthMm,
      draft.dimensions_mm.width,
      draft.grid_mm
    );
    const snappedYMm = snapRoomCoord(
      rawYMm,
      foot.depthMm,
      draft.dimensions_mm.depth,
      draft.grid_mm
    );

    const validation = validateRoomFixturePlacement(
      {
        location_pk: fixture.location_pk,
        x_mm: snappedXMm,
        y_mm: snappedYMm,
        width_mm: fixture.width_mm,
        depth_mm: fixture.depth_mm,
        rotation_deg: fixture.rotation_deg
      },
      draft.fixtures,
      draft.dimensions_mm
    );

    return {
      pk: fixture.location_pk,
      ghostXPx: metrics.roomLeftPx + snappedXMm * metrics.scale,
      ghostYPx: metrics.roomTopPx + snappedYMm * metrics.scale,
      widthPx: foot.widthMm * metrics.scale,
      depthPx: foot.depthMm * metrics.scale,
      snappedXMm,
      snappedYMm,
      valid: validation.valid,
      message: validation.message
    };
  };

  const handleFixtureDragMove = (
    fixture: RoomFloorplanFixture,
    event: Konva.KonvaEventObject<DragEvent>
  ) => {
    const node = event.target;
    setDragFeedback(computeDragState(fixture, node.x(), node.y()));
  };

  const handleFixtureDragEnd = (
    fixture: RoomFloorplanFixture,
    event: Konva.KonvaEventObject<DragEvent>
  ) => {
    const node = event.target;
    const fb = computeDragState(fixture, node.x(), node.y());
    setDragFeedback(null);

    const origXPx = metrics.roomLeftPx + fixture.x_mm * metrics.scale;
    const origYPx = metrics.roomTopPx + fixture.y_mm * metrics.scale;

    if (!fb.valid) {
      node.position({ x: origXPx, y: origYPx });
      setLocalError(fb.message ?? 'Invalid rack placement on floorplan.');
      return;
    }

    setLocalError(null);
    node.position({ x: fb.ghostXPx, y: fb.ghostYPx });
    if (fb.snappedXMm !== fixture.x_mm || fb.snappedYMm !== fixture.y_mm) {
      setDraft((prev) => ({
        ...prev,
        fixtures: prev.fixtures.map((f) =>
          f.location_pk === fixture.location_pk
            ? { ...f, x_mm: fb.snappedXMm, y_mm: fb.snappedYMm }
            : f
        )
      }));
    }
  };

  const handleRotateSelected = () => {
    if (!selectedFixture) {
      return;
    }
    const nextRot = ((selectedFixture.rotation_deg + 90) % 360) as RotationDeg;
    const foot = rotatedFootprintMm(
      selectedFixture.width_mm,
      selectedFixture.depth_mm,
      nextRot
    );
    const clampedX = snapRoomCoord(
      selectedFixture.x_mm,
      foot.widthMm,
      draft.dimensions_mm.width,
      draft.grid_mm
    );
    const clampedY = snapRoomCoord(
      selectedFixture.y_mm,
      foot.depthMm,
      draft.dimensions_mm.depth,
      draft.grid_mm
    );

    const validation = validateRoomFixturePlacement(
      {
        ...selectedFixture,
        x_mm: clampedX,
        y_mm: clampedY,
        rotation_deg: nextRot
      },
      draft.fixtures,
      draft.dimensions_mm
    );
    if (!validation.valid) {
      setLocalError(
        `Cannot rotate ${selectedFixture.rack_code}: ${validation.message}`
      );
      return;
    }

    setLocalError(null);
    setDraft((prev) => ({
      ...prev,
      fixtures: prev.fixtures.map((f) =>
        f.location_pk === selectedFixture.location_pk
          ? { ...f, x_mm: clampedX, y_mm: clampedY, rotation_deg: nextRot }
          : f
      )
    }));
  };

  const handleApplyRoomShapePreset = (preset: RoomShapePreset) => {
    setDraft((prev) => ({
      ...prev,
      walls: buildRoomShapePreset(
        preset,
        prev.dimensions_mm,
        prev.door_width_mm
      )
    }));
    setSelectedWallId(null);
    setWallDraft(null);
  };

  const handleSplitSelectedWall = () => {
    if (!selectedWall) {
      return;
    }
    const [segA, segB] = splitWallSegment(selectedWall, draft.grid_mm);
    setDraft((prev) => ({
      ...prev,
      walls: (prev.walls ?? []).flatMap((w) =>
        w.id === selectedWall.id ? [segA, segB] : [w]
      )
    }));
    setSelectedWallId(segA.id);
  };

  const handleSave = async () => {
    setLocalError(null);
    await onSaveFloorplan({
      layout_version: draft.layout_version,
      dimensions_mm: draft.dimensions_mm,
      grid_mm: draft.grid_mm,
      door_wall: draft.door_wall,
      door_offset_mm: draft.door_offset_mm,
      door_width_mm: draft.door_width_mm,
      walls: draft.walls ?? [],
      fixtures: draft.fixtures.map((f) => ({
        location_pk: f.location_pk,
        x_mm: f.x_mm,
        y_mm: f.y_mm,
        rotation_deg: f.rotation_deg
      }))
    });
  };

  const handleSelectSearchItem = (item: RoomFloorplanItem) => {
    setSelectedItemBinPk((prev) =>
      prev === item.bin_location_pk ? null : item.bin_location_pk
    );
  };

  return (
    <Stack gap='sm'>
      {/* Room Floorplan Toolbar */}
      <Paper withBorder radius='md' p='sm'>
        <Stack gap='sm'>
          <Group justify='space-between' align='center' wrap='wrap'>
            <Group gap='sm' align='center' wrap='wrap'>
              <Title order={4}>
                {draft.unit_name ? `${draft.unit_name} / ` : ''}
                {draft.room_name} &mdash; 2D Room Floorplan
              </Title>
              <Badge variant='light' color='gray'>
                {formatDimension(draft.dimensions_mm.width, displayUnit)} W
                &times;{' '}
                {formatDimension(draft.dimensions_mm.depth, displayUnit)} D
              </Badge>
              <Badge variant='outline' color='blue'>
                v{draft.layout_version}
              </Badge>
              {canEdit && (
                <SegmentedControl
                  size='xs'
                  color='blue'
                  value={editMode ? 'edit' : 'navigate'}
                  onChange={(val) => {
                    if (val === 'navigate' && isDirty) {
                      setDraft(floorplan);
                    }
                    setEditMode(val === 'edit');
                    setEditorTool('select');
                    setWallDraft(null);
                    setHoverSnapPt(null);
                  }}
                  data={[
                    { label: 'Click to Open Rack', value: 'navigate' },
                    { label: 'Edit Room Layout', value: 'edit' }
                  ]}
                />
              )}
            </Group>

            <Group gap='xs' wrap='wrap'>
              {canEdit && onOpenAddRack && (
                <Button
                  size='xs'
                  color='blue'
                  variant='filled'
                  onClick={onOpenAddRack}
                >
                  + Add Rack
                </Button>
              )}
              {onPrintBlankWorksheet && (
                <Button
                  size='xs'
                  color='blue'
                  variant='light'
                  onClick={onPrintBlankWorksheet}
                >
                  Print Blank Worksheet
                </Button>
              )}
              {canEdit && onOpenBulkImport && (
                <Button
                  size='xs'
                  color='blue'
                  variant='light'
                  onClick={onOpenBulkImport}
                >
                  Import CSV / Excel
                </Button>
              )}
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
              <Button
                size='xs'
                color='blue'
                variant='light'
                onClick={onRefresh}
              >
                Refresh
              </Button>
            </Group>
          </Group>

          {/* Drag-and-Drop Wall & Rack Drawing Tool Palette in Edit Mode */}
          {editMode && (
            <Stack gap='xs'>
              <Divider />
              <Group
                justify='space-between'
                align='center'
                wrap='wrap'
                gap='xs'
              >
                <Group gap='xs' wrap='wrap'>
                  <Text size='xs' fw={600} c='dimmed'>
                    Floorplan Tool:
                  </Text>
                  <Button
                    size='xs'
                    color='blue'
                    variant={editorTool === 'select' ? 'filled' : 'light'}
                    onClick={() => {
                      setEditorTool('select');
                      setWallDraft(null);
                      setHoverSnapPt(null);
                    }}
                  >
                    Move Racks &amp; Handles
                  </Button>
                  <Button
                    size='xs'
                    color='blue'
                    variant={editorTool === 'wall' ? 'filled' : 'light'}
                    onClick={() => {
                      setEditorTool('wall');
                      setWallDraft(null);
                    }}
                  >
                    Draw Wall
                  </Button>
                  <Button
                    size='xs'
                    color='blue'
                    variant={editorTool === 'partition' ? 'filled' : 'light'}
                    onClick={() => {
                      setEditorTool('partition');
                      setWallDraft(null);
                    }}
                  >
                    Draw Partition
                  </Button>
                  <Button
                    size='xs'
                    color='blue'
                    variant={editorTool === 'doorway' ? 'filled' : 'light'}
                    onClick={() => {
                      setEditorTool('doorway');
                      setWallDraft(null);
                    }}
                  >
                    Draw Doorway
                  </Button>
                </Group>

                <Group gap='xs' wrap='wrap'>
                  <Text size='xs' fw={600} c='dimmed'>
                    Shape Presets:
                  </Text>
                  <Button
                    size='xs'
                    color='blue'
                    variant='light'
                    onClick={() => handleApplyRoomShapePreset('rectangle')}
                  >
                    Rectangle
                  </Button>
                  <Button
                    size='xs'
                    color='blue'
                    variant='light'
                    onClick={() => handleApplyRoomShapePreset('l_shape')}
                  >
                    L-Shape
                  </Button>
                  <Button
                    size='xs'
                    color='blue'
                    variant='light'
                    onClick={() => handleApplyRoomShapePreset('alcove')}
                  >
                    Alcove
                  </Button>
                  <Button
                    size='xs'
                    color='red'
                    variant='light'
                    disabled={walls.length === 0}
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, walls: [] }));
                      setSelectedWallId(null);
                      setWallDraft(null);
                    }}
                  >
                    Clear Walls
                  </Button>
                </Group>
              </Group>

              {/* Active Wall-Drawing Guidance Strip */}
              {isWallDrawingTool && (
                <Alert color='blue' variant='light' py={6} px='sm'>
                  <Group
                    justify='space-between'
                    align='center'
                    wrap='wrap'
                    gap='xs'
                  >
                    <Text size='xs'>
                      <strong>
                        {editorTool === 'wall'
                          ? 'Draw Wall'
                          : editorTool === 'partition'
                            ? 'Draw Partition'
                            : 'Draw Doorway'}{' '}
                        active:
                      </strong>{' '}
                      Click point-to-point (or click &amp; drag) on the grid to
                      draw irregular walls. Automatically snaps to existing
                      corners (green ring). Hold <strong>Shift</strong> for
                      diagonal angles.
                    </Text>
                    <Group gap='xs'>
                      {wallDraft && (
                        <Button
                          size='compact-xs'
                          color='blue'
                          variant='filled'
                          onClick={() => setWallDraft(null)}
                        >
                          Finish Chain (Esc)
                        </Button>
                      )}
                      <Button
                        size='compact-xs'
                        color='blue'
                        variant='subtle'
                        onClick={() => {
                          setEditorTool('select');
                          setWallDraft(null);
                          setHoverSnapPt(null);
                        }}
                      >
                        Done Drawing
                      </Button>
                    </Group>
                  </Group>
                </Alert>
              )}

              {/* Selected Rack or Selected Wall quick controls */}
              {(selectedFixture || selectedWall) && (
                <Group gap='xs' wrap='wrap' align='center'>
                  {selectedFixture && (
                    <>
                      <Badge color='blue' variant='light'>
                        Rack: {selectedFixture.rack_code} (
                        {selectedFixture.rotation_deg}&deg;)
                      </Badge>
                      <Button
                        size='xs'
                        color='blue'
                        variant='filled'
                        onClick={handleRotateSelected}
                      >
                        Rotate 90&deg;
                      </Button>
                    </>
                  )}
                  {selectedWall && (
                    <>
                      <Badge color='blue' variant='light'>
                        Selected {selectedWall.kind}:{' '}
                        {formatDimension(
                          wallLengthMm(selectedWall),
                          displayUnit
                        )}
                      </Badge>
                      <Select
                        aria-label='Wall type'
                        size='xs'
                        w={135}
                        value={selectedWall.kind}
                        onChange={(val) => {
                          if (!val) {
                            return;
                          }
                          setDraft((prev) => ({
                            ...prev,
                            walls: (prev.walls ?? []).map((w) =>
                              w.id === selectedWall.id
                                ? { ...w, kind: val as RoomWallKind }
                                : w
                            )
                          }));
                        }}
                        data={[
                          { value: 'wall', label: 'Solid Wall' },
                          { value: 'partition', label: 'Partition' },
                          { value: 'doorway', label: 'Doorway' }
                        ]}
                      />
                      <Button
                        size='xs'
                        color='blue'
                        variant='light'
                        onClick={handleSplitSelectedWall}
                      >
                        Split Wall (Add Corner)
                      </Button>
                      <Button
                        size='xs'
                        color='red'
                        variant='light'
                        onClick={() => {
                          setDraft((prev) => ({
                            ...prev,
                            walls: (prev.walls ?? []).filter(
                              (w) => w.id !== selectedWall.id
                            )
                          }));
                          setSelectedWallId(null);
                        }}
                      >
                        Delete Wall
                      </Button>
                    </>
                  )}
                </Group>
              )}

              {/* Room Dimensions & Snap Grid */}
              <SimpleGrid cols={{ base: 2, sm: 3 }} spacing='xs'>
                <NumberInput
                  size='xs'
                  label={`Room Width (mm) [${formatDimension(draft.dimensions_mm.width, displayUnit)}]`}
                  value={draft.dimensions_mm.width}
                  min={1200}
                  max={20000}
                  step={305}
                  onChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      dimensions_mm: {
                        ...prev.dimensions_mm,
                        width: Number(val) || 4572
                      }
                    }))
                  }
                />
                <NumberInput
                  size='xs'
                  label={`Room Depth (mm) [${formatDimension(draft.dimensions_mm.depth, displayUnit)}]`}
                  value={draft.dimensions_mm.depth}
                  min={1200}
                  max={20000}
                  step={305}
                  onChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      dimensions_mm: {
                        ...prev.dimensions_mm,
                        depth: Number(val) || 3658
                      }
                    }))
                  }
                />
                <NumberInput
                  size='xs'
                  label='Snap Grid (mm)'
                  value={draft.grid_mm}
                  min={25}
                  max={300}
                  step={25}
                  onChange={(val) =>
                    setDraft((prev) => ({
                      ...prev,
                      grid_mm: Number(val) || 100
                    }))
                  }
                />
              </SimpleGrid>
            </Stack>
          )}
        </Stack>
      </Paper>

      {(localError || saveError) && (
        <Alert color='red' title='Floorplan Validation'>
          {localError || saveError}
        </Alert>
      )}

      {isDirty && (
        <Alert color='yellow' variant='light' title='Unsaved Room Floorplan'>
          <Group justify='space-between' align='center' wrap='wrap'>
            <Text size='sm'>
              You have unsaved walls, rack positions, or room dimensions.
            </Text>
            <Group gap='xs'>
              <Button
                size='xs'
                variant='default'
                disabled={isSaving}
                onClick={() => {
                  setDraft(floorplan);
                  setLocalError(null);
                  setWallDraft(null);
                }}
              >
                Discard
              </Button>
              <Button
                size='xs'
                color='blue'
                variant='filled'
                loading={isSaving}
                onClick={() => void handleSave()}
              >
                Save Room Floorplan
              </Button>
            </Group>
          </Group>
        </Alert>
      )}

      {/* Selected Item Callout Strip */}
      {selectedSearchItem && !editMode && (
        <Alert
          color='blue'
          variant='light'
          title={`Located: ${selectedSearchItem.part_name || selectedSearchItem.bin_name}`}
        >
          <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
            <Group gap='xs' wrap='wrap'>
              <Badge color='blue' variant='filled'>
                {selectedSearchItem.rack_code}
              </Badge>
              <Badge color='gray' variant='light'>
                {selectedSearchItem.shelf_label} &middot;{' '}
                {selectedSearchItem.bin_name}
              </Badge>
              <Badge
                color={
                  BIN_STATUS_STYLES[selectedSearchItem.kanban_state]
                    .mantineColor
                }
                variant='light'
              >
                {BIN_STATUS_STYLES[selectedSearchItem.kanban_state].label}
              </Badge>
            </Group>
            <Group gap='xs'>
              <Button
                size='xs'
                color='blue'
                variant='filled'
                onClick={() =>
                  onOpenRack(selectedSearchItem.rack_pk, {
                    shelfIndex: selectedSearchItem.shelf_index,
                    binLocationPk: selectedSearchItem.bin_location_pk
                  })
                }
              >
                Open {selectedSearchItem.rack_code} &rarr;
              </Button>
              <Button
                size='xs'
                color='blue'
                variant='subtle'
                onClick={() => setSelectedItemBinPk(null)}
              >
                Clear Highlight
              </Button>
            </Group>
          </Group>
        </Alert>
      )}

      {/* Split Workspace: 2D Floorplan Blueprint + Live Room Item Search List */}
      <Box
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))',
          gap: 12,
          alignItems: 'start'
        }}
      >
        {/* Interactive 2D Konva Room Floorplan */}
        <Paper
          component='section'
          withBorder
          radius='md'
          p='sm'
          bg='#FFFFFF'
          style={{ gridColumn: viewportWidth >= 600 ? 'span 2' : 'span 1' }}
          aria-label={`2D Room Floorplan for ${draft.room_name}`}
        >
          <Box
            ref={containerRef}
            style={{
              width: '100%',
              overflowX: 'auto',
              cursor: isWallDrawingTool ? 'crosshair' : 'default'
            }}
          >
            <Stage
              width={viewportWidth}
              height={STAGE_HEIGHT}
              onMouseDown={handleStageMouseDown}
              onMouseMove={handleStageMouseMove}
              onMouseUp={handleStageMouseUp}
              onMouseLeave={() => setHoverSnapPt(null)}
              onDblClick={handleStageDblClick}
              onTouchStart={handleStageMouseDown}
              onTouchMove={handleStageMouseMove}
              onTouchEnd={handleStageMouseUp}
            >
              <Layer>
                {/* Clean blueprint-white backdrop */}
                <Rect
                  name='room-floor-bg'
                  x={0}
                  y={0}
                  width={viewportWidth}
                  height={STAGE_HEIGHT}
                  fill='#FFFFFF'
                />

                {/* Supply Room Floor Grid Bounds */}
                <Rect
                  name='room-floor-bg'
                  x={metrics.roomLeftPx}
                  y={metrics.roomTopPx}
                  width={metrics.roomWidthPx}
                  height={metrics.roomDepthPx}
                  fill='#F8FAFC'
                  stroke={walls.length > 0 ? '#CBD5E1' : '#334155'}
                  strokeWidth={walls.length > 0 ? 1.5 : 3}
                  dash={walls.length > 0 ? [6, 4] : undefined}
                  cornerRadius={2}
                />

                {/* Subtle 1-ft / 300mm Architectural Floor Tile Grid */}
                {verticalGridLines.map((xMm) => {
                  const x = metrics.roomLeftPx + xMm * metrics.scale;
                  return (
                    <Line
                      key={`gx-${xMm}`}
                      points={[
                        x,
                        metrics.roomTopPx + 2,
                        x,
                        metrics.roomTopPx + metrics.roomDepthPx - 2
                      ]}
                      stroke='#E2E8F0'
                      strokeWidth={1}
                      listening={false}
                    />
                  );
                })}
                {horizontalGridLines.map((yMm) => {
                  const y = metrics.roomTopPx + yMm * metrics.scale;
                  return (
                    <Line
                      key={`gy-${yMm}`}
                      points={[
                        metrics.roomLeftPx + 2,
                        y,
                        metrics.roomLeftPx + metrics.roomWidthPx - 2,
                        y
                      ]}
                      stroke='#E2E8F0'
                      strokeWidth={1}
                      listening={false}
                    />
                  );
                })}

                {/* Room Width & Depth Dimension Callouts */}
                <KonvaText
                  x={metrics.roomLeftPx}
                  y={metrics.roomTopPx - 24}
                  width={metrics.roomWidthPx}
                  align='center'
                  text={`NORTH — ${formatDimension(draft.dimensions_mm.width, displayUnit)}`}
                  fontSize={11}
                  fontStyle='bold'
                  fill='#475569'
                  listening={false}
                />
                <KonvaText
                  x={metrics.roomLeftPx}
                  y={metrics.roomTopPx + metrics.roomDepthPx + 12}
                  width={metrics.roomWidthPx}
                  align='center'
                  text={`SOUTH — ${formatDimension(draft.dimensions_mm.depth, displayUnit)} deep`}
                  fontSize={10}
                  fill='#64748B'
                  listening={false}
                />

                {/* Editable Architectural Walls, Interior Partitions & Doorways */}
                {walls.map((wall) => {
                  const x1 = metrics.roomLeftPx + wall.x1_mm * metrics.scale;
                  const y1 = metrics.roomTopPx + wall.y1_mm * metrics.scale;
                  const x2 = metrics.roomLeftPx + wall.x2_mm * metrics.scale;
                  const y2 = metrics.roomTopPx + wall.y2_mm * metrics.scale;
                  const isSelected = editMode && selectedWallId === wall.id;
                  const strokeWidth = Math.max(
                    wall.kind === 'partition' ? 3 : 5,
                    Math.min(12, wall.thickness_mm * metrics.scale)
                  );

                  const wallStroke = isSelected
                    ? '#1C7ED6'
                    : wall.kind === 'doorway'
                      ? '#228BE6'
                      : wall.kind === 'partition'
                        ? '#64748B'
                        : '#1E293B';

                  return (
                    <Fragment key={wall.id}>
                      {/* Invisible thicker hit area for easy wall selection */}
                      <Line
                        points={[x1, y1, x2, y2]}
                        stroke='transparent'
                        strokeWidth={18}
                        listening={editMode && editorTool === 'select'}
                        onClick={() => {
                          if (editMode && editorTool === 'select') {
                            setSelectedWallId(wall.id);
                            setSelectedFixturePk(null);
                          }
                        }}
                        onTap={() => {
                          if (editMode && editorTool === 'select') {
                            setSelectedWallId(wall.id);
                            setSelectedFixturePk(null);
                          }
                        }}
                        onMouseEnter={(e) => {
                          if (editMode && editorTool === 'select') {
                            setStageCursor(e, 'pointer');
                          }
                        }}
                        onMouseLeave={(e) => setStageCursor(e, 'default')}
                      />
                      <Line
                        points={[x1, y1, x2, y2]}
                        stroke={wallStroke}
                        strokeWidth={strokeWidth}
                        lineCap='round'
                        dash={
                          wall.kind === 'doorway'
                            ? [8, 6]
                            : wall.kind === 'partition'
                              ? [10, 4]
                              : undefined
                        }
                        listening={false}
                      />
                      {wall.kind === 'doorway' && (
                        <>
                          <Rect
                            x={(x1 + x2) / 2 - 28}
                            y={(y1 + y2) / 2 - 22}
                            width={56}
                            height={14}
                            fill='#FFFFFF'
                            stroke='#228BE6'
                            strokeWidth={1}
                            cornerRadius={3}
                            listening={false}
                          />
                          <KonvaText
                            x={(x1 + x2) / 2 - 28}
                            y={(y1 + y2) / 2 - 20}
                            width={56}
                            align='center'
                            text={wall.label || 'DOOR'}
                            fontSize={9}
                            fontStyle='bold'
                            fill='#1971C2'
                            listening={false}
                          />
                        </>
                      )}
                      {/* Show subtle corner snap nodes while drawing walls */}
                      {isWallDrawingTool && (
                        <>
                          <Circle
                            x={x1}
                            y={y1}
                            radius={4}
                            fill='#FFFFFF'
                            stroke='#64748B'
                            strokeWidth={1.5}
                            listening={false}
                          />
                          <Circle
                            x={x2}
                            y={y2}
                            radius={4}
                            fill='#FFFFFF'
                            stroke='#64748B'
                            strokeWidth={1.5}
                            listening={false}
                          />
                        </>
                      )}
                      {/* Live Draggable Endpoint Handles for Selected Wall */}
                      {isSelected && editorTool === 'select' && (
                        <>
                          <Circle
                            x={x1}
                            y={y1}
                            radius={7}
                            fill='#FFFFFF'
                            stroke='#1C7ED6'
                            strokeWidth={2.5}
                            draggable
                            onDragMove={(e) =>
                              updateWallEndpointFromNode(
                                wall.id,
                                'start',
                                e.target
                              )
                            }
                            onDragEnd={(e) =>
                              updateWallEndpointFromNode(
                                wall.id,
                                'start',
                                e.target
                              )
                            }
                            onMouseEnter={(e) => setStageCursor(e, 'move')}
                            onMouseLeave={(e) => setStageCursor(e, 'default')}
                          />
                          <Circle
                            x={x2}
                            y={y2}
                            radius={7}
                            fill='#FFFFFF'
                            stroke='#1C7ED6'
                            strokeWidth={2.5}
                            draggable
                            onDragMove={(e) =>
                              updateWallEndpointFromNode(
                                wall.id,
                                'end',
                                e.target
                              )
                            }
                            onDragEnd={(e) =>
                              updateWallEndpointFromNode(
                                wall.id,
                                'end',
                                e.target
                              )
                            }
                            onMouseEnter={(e) => setStageCursor(e, 'move')}
                            onMouseLeave={(e) => setStageCursor(e, 'default')}
                          />
                        </>
                      )}
                    </Fragment>
                  );
                })}

                {/* Live Hover Snap Indicator while Wall Drawing Tool is Active */}
                {isWallDrawingTool && hoverSnapPt && (
                  <Circle
                    x={metrics.roomLeftPx + hoverSnapPt.x_mm * metrics.scale}
                    y={metrics.roomTopPx + hoverSnapPt.y_mm * metrics.scale}
                    radius={hoverSnapPt.snappedToVertex ? 8 : 5}
                    fill={hoverSnapPt.snappedToVertex ? '#D3F9D8' : '#D0EBFF'}
                    stroke={hoverSnapPt.snappedToVertex ? '#2F9E44' : '#1C7ED6'}
                    strokeWidth={2.5}
                    listening={false}
                  />
                )}

                {/* Live Wall-Drawing Preview Line + Start Anchor + Length Readout */}
                {wallDraft && (
                  <>
                    <Circle
                      x={
                        metrics.roomLeftPx + wallDraft.startXMm * metrics.scale
                      }
                      y={metrics.roomTopPx + wallDraft.startYMm * metrics.scale}
                      radius={6}
                      fill='#1C7ED6'
                      listening={false}
                    />
                    <Line
                      points={[
                        metrics.roomLeftPx + wallDraft.startXMm * metrics.scale,
                        metrics.roomTopPx + wallDraft.startYMm * metrics.scale,
                        metrics.roomLeftPx + wallDraft.endXMm * metrics.scale,
                        metrics.roomTopPx + wallDraft.endYMm * metrics.scale
                      ]}
                      stroke='#1C7ED6'
                      strokeWidth={5}
                      dash={[6, 4]}
                      lineCap='round'
                      listening={false}
                    />
                    <KonvaText
                      x={
                        metrics.roomLeftPx +
                        ((wallDraft.startXMm + wallDraft.endXMm) / 2) *
                          metrics.scale -
                        36
                      }
                      y={
                        metrics.roomTopPx +
                        ((wallDraft.startYMm + wallDraft.endYMm) / 2) *
                          metrics.scale -
                        20
                      }
                      width={72}
                      align='center'
                      text={formatDimension(
                        wallLengthMm({
                          x1_mm: wallDraft.startXMm,
                          y1_mm: wallDraft.startYMm,
                          x2_mm: wallDraft.endXMm,
                          y2_mm: wallDraft.endYMm
                        }),
                        displayUnit
                      )}
                      fontSize={10}
                      fontStyle='bold'
                      fill='#1C7ED6'
                      listening={false}
                    />
                  </>
                )}

                {/* Drag Drop Ghost Preview for Racks */}
                {dragFeedback && (
                  <Rect
                    x={dragFeedback.ghostXPx}
                    y={dragFeedback.ghostYPx}
                    width={dragFeedback.widthPx}
                    height={dragFeedback.depthPx}
                    fill={dragFeedback.valid ? '#D0EBFF' : '#FFE3E3'}
                    stroke={dragFeedback.valid ? '#1C7ED6' : '#E03131'}
                    strokeWidth={2}
                    dash={[5, 4]}
                    opacity={0.75}
                    cornerRadius={4}
                    listening={false}
                  />
                )}

                {/* Top-Down Metro Wire Racks (clickable to drill into Rack Planogram!) */}
                {draft.fixtures.map((fixture) => {
                  const foot = rotatedFootprintMm(
                    fixture.width_mm,
                    fixture.depth_mm,
                    fixture.rotation_deg
                  );
                  const xPx = metrics.roomLeftPx + fixture.x_mm * metrics.scale;
                  const yPx = metrics.roomTopPx + fixture.y_mm * metrics.scale;
                  const wPx = Math.max(24, foot.widthMm * metrics.scale);
                  const dPx = Math.max(24, foot.depthMm * metrics.scale);

                  const isItemHighlighted =
                    selectedSearchItem !== null &&
                    selectedSearchItem.rack_pk === fixture.location_pk;
                  const isSearchMatch =
                    !searchActive ||
                    matchingRackPksFromItems.has(fixture.location_pk) ||
                    matchesRoomFixtureSearch(fixture, searchQuery);
                  const isSelected =
                    editMode && selectedFixturePk === fixture.location_pk;
                  const isInvalidDrag =
                    dragFeedback?.pk === fixture.location_pk &&
                    !dragFeedback.valid;

                  const hasStat = fixture.stockout_count > 0;
                  const hasOpen = fixture.open_trigger_count > 0;

                  const fillColor = isInvalidDrag
                    ? '#FFE3E3'
                    : isItemHighlighted
                      ? '#D0EBFF'
                      : hasStat
                        ? '#FFF5F5'
                        : hasOpen
                          ? '#FFF9DB'
                          : '#EBFBEE';
                  const strokeColor = isInvalidDrag
                    ? '#E03131'
                    : isItemHighlighted || isSelected
                      ? '#1C7ED6'
                      : searchActive && isSearchMatch
                        ? '#228BE6'
                        : hasStat
                          ? '#E03131'
                          : hasOpen
                            ? '#F08C00'
                            : '#2F9E44';

                  const opacity =
                    selectedSearchItem !== null
                      ? isItemHighlighted
                        ? 1
                        : 0.25
                      : searchActive && !isSearchMatch
                        ? 0.25
                        : 1;

                  const frontStripe =
                    fixture.rotation_deg === 0
                      ? { x: 2, y: dPx - 6, w: wPx - 4, h: 4 }
                      : fixture.rotation_deg === 180
                        ? { x: 2, y: 2, w: wPx - 4, h: 4 }
                        : fixture.rotation_deg === 90
                          ? { x: 2, y: 2, w: 4, h: dPx - 4 }
                          : { x: wPx - 6, y: 2, w: 4, h: dPx - 4 };

                  const statusText = hasStat
                    ? `${fixture.stockout_count} STAT • ${fixture.bin_count} bins`
                    : hasOpen
                      ? `${fixture.open_trigger_count} open • ${fixture.bin_count} bins`
                      : `${fixture.bin_count} bins stocked`;

                  const canDragRack = editMode && editorTool === 'select';

                  return (
                    <KonvaGroup
                      key={fixture.location_pk}
                      x={xPx}
                      y={yPx}
                      opacity={opacity}
                      draggable={canDragRack}
                      listening={!isWallDrawingTool}
                      onClick={() => {
                        if (editMode) {
                          setSelectedFixturePk(fixture.location_pk);
                          setSelectedWallId(null);
                        } else if (isItemHighlighted && selectedSearchItem) {
                          onOpenRack(fixture.location_pk, {
                            shelfIndex: selectedSearchItem.shelf_index,
                            binLocationPk: selectedSearchItem.bin_location_pk
                          });
                        } else {
                          onOpenRack(fixture.location_pk);
                        }
                      }}
                      onTap={() => {
                        if (editMode) {
                          setSelectedFixturePk(fixture.location_pk);
                          setSelectedWallId(null);
                        } else if (isItemHighlighted && selectedSearchItem) {
                          onOpenRack(fixture.location_pk, {
                            shelfIndex: selectedSearchItem.shelf_index,
                            binLocationPk: selectedSearchItem.bin_location_pk
                          });
                        } else {
                          onOpenRack(fixture.location_pk);
                        }
                      }}
                      onDragStart={(e) => {
                        setSelectedFixturePk(fixture.location_pk);
                        setSelectedWallId(null);
                        setStageCursor(e, 'grabbing');
                      }}
                      onDragMove={(e) => handleFixtureDragMove(fixture, e)}
                      onDragEnd={(e) => {
                        setStageCursor(e, canDragRack ? 'grab' : 'pointer');
                        handleFixtureDragEnd(fixture, e);
                      }}
                      onMouseEnter={(e) =>
                        setStageCursor(e, canDragRack ? 'grab' : 'pointer')
                      }
                      onMouseLeave={(e) => setStageCursor(e, 'default')}
                    >
                      {/* Blue Highlight Halo when matched by live search or selected item */}
                      {(isItemHighlighted ||
                        (searchActive && isSearchMatch)) && (
                        <Rect
                          x={-5}
                          y={-5}
                          width={wPx + 10}
                          height={dPx + 10}
                          stroke='#1C7ED6'
                          strokeWidth={isItemHighlighted ? 3.5 : 2.5}
                          cornerRadius={7}
                          opacity={isItemHighlighted ? 1 : 0.8}
                          listening={false}
                        />
                      )}

                      {/* Rack top-down chassis */}
                      <Rect
                        width={wPx}
                        height={dPx}
                        fill={fillColor}
                        stroke={strokeColor}
                        strokeWidth={
                          isItemHighlighted || isSelected || hasStat
                            ? 2.5
                            : 1.75
                        }
                        cornerRadius={4}
                        shadowColor='#000000'
                        shadowBlur={isItemHighlighted || isSelected ? 10 : 3}
                        shadowOpacity={0.16}
                        shadowOffsetY={1}
                      />

                      {/* Subtle wire-shelf top-down grating lines */}
                      {[0.25, 0.5, 0.75].map((ratio) => (
                        <Fragment key={`grate-${ratio}`}>
                          <Line
                            points={
                              fixture.rotation_deg === 0 ||
                              fixture.rotation_deg === 180
                                ? [wPx * ratio, 4, wPx * ratio, dPx - 4]
                                : [4, dPx * ratio, wPx - 4, dPx * ratio]
                            }
                            stroke={strokeColor}
                            strokeWidth={0.75}
                            opacity={0.22}
                            listening={false}
                          />
                        </Fragment>
                      ))}

                      {/* Front-access aisle edge indicator */}
                      <Rect
                        x={frontStripe.x}
                        y={frontStripe.y}
                        width={frontStripe.w}
                        height={frontStripe.h}
                        fill='#1C7ED6'
                        opacity={0.85}
                        cornerRadius={2}
                        listening={false}
                      />

                      {/* Rack label & status summary */}
                      <KonvaText
                        x={6}
                        y={6}
                        width={Math.max(16, wPx - 12)}
                        height={Math.max(14, dPx * 0.52)}
                        text={fixture.rack_code}
                        fontSize={Math.max(9, Math.min(11.5, wPx / 12))}
                        fontStyle='bold'
                        fill='#0F172A'
                        wrap='word'
                        ellipsis={true}
                        listening={false}
                      />
                      {dPx >= 42 && (
                        <KonvaText
                          x={6}
                          y={Math.min(dPx - 20, dPx * 0.56)}
                          width={Math.max(16, wPx - 12)}
                          text={statusText}
                          fontSize={9}
                          fill={hasStat ? '#C92A2A' : '#334155'}
                          ellipsis={true}
                          listening={false}
                        />
                      )}
                    </KonvaGroup>
                  );
                })}

                {/* Invalid Drag Banner */}
                {dragFeedback &&
                  !dragFeedback.valid &&
                  dragFeedback.message && (
                    <>
                      <Rect
                        x={metrics.roomLeftPx + 10}
                        y={metrics.roomTopPx + 8}
                        width={Math.max(180, metrics.roomWidthPx - 20)}
                        height={24}
                        fill='#E03131'
                        cornerRadius={4}
                        listening={false}
                      />
                      <KonvaText
                        x={metrics.roomLeftPx + 18}
                        y={metrics.roomTopPx + 14}
                        width={Math.max(160, metrics.roomWidthPx - 36)}
                        text={`Invalid placement: ${dragFeedback.message}`}
                        fontSize={11}
                        fontStyle='bold'
                        fill='#FFFFFF'
                        listening={false}
                      />
                    </>
                  )}
              </Layer>
            </Stage>
          </Box>

          <Group
            justify='space-between'
            mt='xs'
            pt='xs'
            style={{ borderTop: '1px solid #E9ECEF' }}
            wrap='wrap'
          >
            <Group gap='md' wrap='wrap'>
              <Group gap={6}>
                <Box
                  style={{
                    width: 14,
                    height: 6,
                    borderRadius: 2,
                    backgroundColor: '#1C7ED6'
                  }}
                />
                <Text size='xs' c='dimmed'>
                  Blue edge = Front Access
                </Text>
              </Group>
              <Text size='xs' c='dimmed'>
                Green = Stocked &middot; Amber = Open &middot; Red = STAT
              </Text>
            </Group>
            <Text size='xs' c='dimmed'>
              {isWallDrawingTool
                ? 'Click point-to-point or click & drag to draw walls (Esc to finish)'
                : editMode
                  ? 'Drag racks or click any wall to adjust endpoints, split, or delete'
                  : 'Click any rack to open its shelf elevation planogram'}
            </Text>
          </Group>
        </Paper>

        {/* Live Room Item Search & Interactive Match List */}
        <Paper
          withBorder
          radius='md'
          p='sm'
          aria-label={`Live item search for ${draft.room_name}`}
        >
          <Stack gap='xs'>
            <Group justify='space-between' align='center'>
              <Text size='sm' fw={600}>
                Room Item Finder
              </Text>
              <Badge
                color={
                  searchActive
                    ? filteredItems.length > 0
                      ? 'blue'
                      : 'red'
                    : 'gray'
                }
                variant='light'
              >
                {searchActive
                  ? `${filteredItems.length} item${filteredItems.length === 1 ? '' : 's'} · ${matchingFixtureCount} / ${draft.fixtures.length} rack${draft.fixtures.length === 1 ? '' : 's'}`
                  : `${items.length} item${items.length === 1 ? '' : 's'}`}
              </Badge>
            </Group>

            <Group gap='xs' wrap='nowrap'>
              <TextInput
                aria-label='Find item across room racks'
                placeholder='Search part, SKU, MMIS #, or synonym...'
                value={searchQuery}
                onChange={(e) => onChangeSearchQuery(e.currentTarget.value)}
                style={{ flex: 1 }}
                size='xs'
              />
              {searchActive && (
                <Button
                  size='xs'
                  color='blue'
                  variant='subtle'
                  onClick={() => {
                    onChangeSearchQuery('');
                    setSelectedItemBinPk(null);
                  }}
                >
                  Clear
                </Button>
              )}
            </Group>

            <Text size='xs' c='dimmed'>
              Select an item below to highlight its rack on the 2D floorplan.
            </Text>

            <ScrollArea.Autosize mah={430} type='auto' offsetScrollbars>
              <Stack gap={6}>
                {filteredItems.length === 0 ? (
                  <Paper withBorder radius='sm' p='sm'>
                    <Text size='xs' c='dimmed' ta='center'>
                      No items in {draft.room_name} match &ldquo;{searchQuery}
                      &rdquo;.
                    </Text>
                  </Paper>
                ) : (
                  filteredItems.map(({ item, matchedSynonym }) => {
                    const isSelected =
                      selectedItemBinPk === item.bin_location_pk;
                    return (
                      <Paper
                        key={item.bin_location_pk}
                        withBorder
                        radius='sm'
                        p='xs'
                        style={{
                          borderColor: isSelected
                            ? 'var(--mantine-color-blue-filled)'
                            : undefined,
                          borderWidth: isSelected ? 2 : 1
                        }}
                      >
                        <Stack gap={4}>
                          <UnstyledButton
                            onClick={() => handleSelectSearchItem(item)}
                            style={{ width: '100%', textAlign: 'left' }}
                            aria-pressed={isSelected}
                          >
                            <Group
                              justify='space-between'
                              align='flex-start'
                              wrap='nowrap'
                              gap='xs'
                            >
                              <Stack gap={2} style={{ minWidth: 0, flex: 1 }}>
                                <Text size='xs' fw={600} lineClamp={2}>
                                  {item.part_name || item.bin_name}
                                </Text>
                                <Text size='xs' c='dimmed' truncate>
                                  {item.rack_code} &middot; {item.shelf_label}
                                </Text>
                                {matchedSynonym && (
                                  <Text size='xs' c='blue'>
                                    Synonym: {matchedSynonym}
                                  </Text>
                                )}
                              </Stack>
                              <Badge
                                size='xs'
                                style={{ flexShrink: 0 }}
                                color={
                                  BIN_STATUS_STYLES[item.kanban_state]
                                    .mantineColor
                                }
                                variant={
                                  item.kanban_state === 'STOCKOUT_ALERT'
                                    ? 'filled'
                                    : 'light'
                                }
                              >
                                {BIN_STATUS_STYLES[item.kanban_state].label}
                              </Badge>
                            </Group>
                          </UnstyledButton>

                          {isSelected && (
                            <Button
                              size='compact-xs'
                              color='blue'
                              variant='filled'
                              fullWidth
                              onClick={() =>
                                onOpenRack(item.rack_pk, {
                                  shelfIndex: item.shelf_index,
                                  binLocationPk: item.bin_location_pk
                                })
                              }
                            >
                              Open {item.rack_code} ({item.shelf_label}) &rarr;
                            </Button>
                          )}
                        </Stack>
                      </Paper>
                    );
                  })
                )}
              </Stack>
            </ScrollArea.Autosize>
          </Stack>
        </Paper>
      </Box>
    </Stack>
  );
}
