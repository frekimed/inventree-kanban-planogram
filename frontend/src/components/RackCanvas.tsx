import { Box, Group as MantineGroup, Paper, Text } from '@mantine/core';
import type Konva from 'konva';
import {
  Fragment,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { Text as KonvaText, Layer, Line, Rect, Stage } from 'react-konva';
import type {
  DisplayUnit,
  KanbanBinLayout,
  RackLayoutResponse
} from '../types/planogram';
import {
  binTopYPx,
  computeCanvasMetrics,
  elevationToShelfYPx,
  findNearestShelf,
  formatDimension,
  MM_PER_INCH,
  matchesBinSearch,
  mmToXPx,
  snapXToGrid,
  validateBinPlacement,
  xPxToMm,
  yPxToElevationMm
} from '../utils/geometry';
import { BIN_STATUS_STYLES } from '../utils/statusStyles';
import { BinNode } from './BinNode';

export interface RackCanvasProps {
  layout: RackLayoutResponse;
  displayUnit: DisplayUnit;
  showGoldenZone: boolean;
  searchQuery: string;
  selectedBinPk: number | null;
  focusedShelfIndex?: number | null;
  editMode: boolean;
  snapGridMm: number;
  stageRef?: RefObject<Konva.Stage | null>;
  onSelectBin: (bin: KanbanBinLayout) => void;
  onMoveBin?: (
    locationPk: number,
    shelfIndex: number,
    xOffsetMm: number
  ) => void;
  onInvalidDrop?: (reason: string) => void;
}

interface DragFeedback {
  binPk: number;
  targetShelfIndex: number;
  snappedXMm: number;
  widthPx: number;
  heightPx: number;
  ghostXPx: number;
  ghostYPx: number;
  valid: boolean;
  message?: string;
}

const DEFAULT_STAGE_WIDTH = 920;
const STAGE_HEIGHT = 620;
const METRO_POST_WIDTH_PX = 10;
const SHELF_DECK_THICKNESS_PX = 8;

export function RackCanvas({
  layout,
  displayUnit,
  showGoldenZone,
  searchQuery,
  selectedBinPk,
  focusedShelfIndex = null,
  editMode,
  snapGridMm,
  stageRef,
  onSelectBin,
  onMoveBin,
  onInvalidDrop
}: RackCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] =
    useState<number>(DEFAULT_STAGE_WIDTH);
  const [dragFeedback, setDragFeedback] = useState<DragFeedback | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') {
      return;
    }

    const updateWidth = () => {
      const next = Math.floor(el.getBoundingClientRect().width);
      if (next > 200) {
        setViewportWidth(next);
      }
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const dimensions = layout.dimensions_mm;

  const metrics = useMemo(() => {
    if (!dimensions) {
      return null;
    }
    return computeCanvasMetrics(viewportWidth, STAGE_HEIGHT, dimensions);
  }, [viewportWidth, dimensions]);

  const shelfByIndex = useMemo(() => {
    const map = new Map<number, (typeof layout.shelves)[number]>();
    for (const shelf of layout.shelves) {
      map.set(shelf.index, shelf);
    }
    return map;
  }, [layout.shelves]);

  // Metro post elevation ruler ticks: every 12 inches (~304.8mm) or every 300mm
  const rulerTicksMm = useMemo(() => {
    if (!dimensions) {
      return [];
    }
    const stepMm = displayUnit === 'in' ? 12 * MM_PER_INCH : 300;
    const ticks: number[] = [];
    for (let elev = 0; elev <= dimensions.height + 1; elev += stepMm) {
      ticks.push(Math.min(elev, dimensions.height));
    }
    return ticks;
  }, [dimensions, displayUnit]);

  // Subtle 1" (25.4mm) Metro Super Erecta post groove positions
  const metroPostGroovesMm = useMemo(() => {
    if (!dimensions) {
      return [];
    }
    const grooves: number[] = [];
    for (
      let elev = MM_PER_INCH;
      elev < dimensions.height;
      elev += MM_PER_INCH * 2
    ) {
      grooves.push(elev);
    }
    return grooves;
  }, [dimensions]);

  if (!dimensions || !metrics) {
    return null;
  }

  const computeDragCandidate = (
    bin: KanbanBinLayout,
    nodeX: number,
    nodeY: number
  ): DragFeedback | null => {
    const binHeightPx = Math.max(8, bin.height_mm * metrics.scale);
    const binBottomYPx = nodeY + binHeightPx;
    const rawElevationMm = yPxToElevationMm(
      binBottomYPx,
      dimensions.height,
      metrics.scale,
      metrics.rackTopPx
    );
    const targetShelf = findNearestShelf(rawElevationMm, layout.shelves);
    if (!targetShelf) {
      return null;
    }

    const rawXMm = xPxToMm(nodeX, metrics.scale, metrics.rackLeftPx);
    const snappedXMm = snapXToGrid(
      rawXMm,
      bin.effective_width_mm,
      dimensions.width,
      snapGridMm
    );

    const validation = validateBinPlacement(
      {
        location_pk: bin.location_pk,
        shelf_index: targetShelf.index,
        x_offset_mm: snappedXMm,
        width_mm: bin.width_mm,
        height_mm: bin.height_mm,
        depth_mm: bin.depth_mm,
        layout_mode: bin.layout_mode
      },
      layout.bins,
      dimensions,
      layout.shelves
    );

    const shelfYPx = elevationToShelfYPx(
      targetShelf.elevation_mm,
      dimensions.height,
      metrics.scale,
      metrics.rackTopPx
    );

    return {
      binPk: bin.location_pk,
      targetShelfIndex: targetShelf.index,
      snappedXMm,
      widthPx: Math.max(8, bin.effective_width_mm * metrics.scale),
      heightPx: binHeightPx,
      ghostXPx: mmToXPx(snappedXMm, metrics.scale, metrics.rackLeftPx),
      ghostYPx: binTopYPx(shelfYPx, bin.height_mm, metrics.scale),
      valid: validation.valid,
      message: validation.message
    };
  };

  const handleDragMove = (
    bin: KanbanBinLayout,
    event: Konva.KonvaEventObject<DragEvent>
  ) => {
    const node = event.target;
    const feedback = computeDragCandidate(bin, node.x(), node.y());
    setDragFeedback(feedback);
  };

  const handleDragEnd = (
    bin: KanbanBinLayout,
    event: Konva.KonvaEventObject<DragEvent>
  ) => {
    const node = event.target;
    const feedback = computeDragCandidate(bin, node.x(), node.y());
    setDragFeedback(null);

    const origShelf = shelfByIndex.get(bin.shelf_index);
    const origXPx = mmToXPx(bin.x_offset_mm, metrics.scale, metrics.rackLeftPx);
    const origYPx = origShelf
      ? binTopYPx(
          elevationToShelfYPx(
            origShelf.elevation_mm,
            dimensions.height,
            metrics.scale,
            metrics.rackTopPx
          ),
          bin.height_mm,
          metrics.scale
        )
      : node.y();

    if (!feedback || !feedback.valid) {
      // Smoothly snap back to the last valid position
      node.position({ x: origXPx, y: origYPx });
      if (feedback?.message) {
        onInvalidDrop?.(feedback.message);
      }
      return;
    }

    // Snap Konva node cleanly to target shelf coordinates and commit draft update
    node.position({ x: feedback.ghostXPx, y: feedback.ghostYPx });
    if (
      feedback.targetShelfIndex !== bin.shelf_index ||
      feedback.snappedXMm !== bin.x_offset_mm
    ) {
      onMoveBin?.(
        bin.location_pk,
        feedback.targetShelfIndex,
        feedback.snappedXMm
      );
    }
  };

  const searchActive = searchQuery.trim().length > 0;
  const rackBottomPx = metrics.rackTopPx + metrics.rackHeightPx;
  const rackRightPx = metrics.rackLeftPx + metrics.rackWidthPx;

  const goldenZone = layout.golden_zone_mm;
  const goldenTopPx = goldenZone
    ? elevationToShelfYPx(
        goldenZone.max_elevation,
        dimensions.height,
        metrics.scale,
        metrics.rackTopPx
      )
    : 0;
  const goldenBottomPx = goldenZone
    ? elevationToShelfYPx(
        goldenZone.min_elevation,
        dimensions.height,
        metrics.scale,
        metrics.rackTopPx
      )
    : 0;

  return (
    <Paper
      component='section'
      withBorder
      radius='md'
      p='sm'
      bg='#FFFFFF'
      aria-label={`Wire-rack planogram for ${layout.rack_code || layout.rack_name}`}
    >
      <Box ref={containerRef} style={{ width: '100%', overflowX: 'auto' }}>
        <Stage ref={stageRef} width={viewportWidth} height={STAGE_HEIGHT}>
          <Layer>
            {/* White PDF-ready canvas background */}
            <Rect
              x={0}
              y={0}
              width={viewportWidth}
              height={STAGE_HEIGHT}
              fill='#FFFFFF'
              listening={false}
            />

            {/* Background rack interior */}
            <Rect
              x={metrics.rackLeftPx}
              y={metrics.rackTopPx}
              width={metrics.rackWidthPx}
              height={metrics.rackHeightPx}
              fill='#F8F9FA'
              stroke='#DEE2E6'
              strokeWidth={1}
              listening={false}
            />

            {/* Optional ergonomic Golden Zone overlay */}
            {showGoldenZone && goldenZone && (
              <>
                <Rect
                  x={metrics.rackLeftPx}
                  y={goldenTopPx}
                  width={metrics.rackWidthPx}
                  height={Math.max(4, goldenBottomPx - goldenTopPx)}
                  fill='#FFF3BF'
                  opacity={0.48}
                  listening={false}
                />
                <Line
                  points={[
                    metrics.rackLeftPx,
                    goldenTopPx,
                    rackRightPx,
                    goldenTopPx
                  ]}
                  stroke='#F08C00'
                  strokeWidth={1}
                  dash={[6, 4]}
                  opacity={0.75}
                  listening={false}
                />
                <Line
                  points={[
                    metrics.rackLeftPx,
                    goldenBottomPx,
                    rackRightPx,
                    goldenBottomPx
                  ]}
                  stroke='#F08C00'
                  strokeWidth={1}
                  dash={[6, 4]}
                  opacity={0.75}
                  listening={false}
                />
                {/* Right-aligned at bottom of golden zone so Shelf 2 bins never cover the text */}
                <KonvaText
                  x={metrics.rackLeftPx + 8}
                  y={Math.max(goldenTopPx + 4, goldenBottomPx - 16)}
                  width={metrics.rackWidthPx - 16}
                  align='right'
                  text={`GOLDEN ZONE (${formatDimension(goldenZone.min_elevation, displayUnit)} – ${formatDimension(goldenZone.max_elevation, displayUnit)})`}
                  fontSize={10}
                  fontStyle='bold'
                  fill='#D9480F'
                  opacity={0.9}
                  listening={false}
                />
              </>
            )}

            {/* Left elevation ruler */}
            <Line
              points={[
                metrics.rackLeftPx - 24,
                metrics.rackTopPx,
                metrics.rackLeftPx - 24,
                rackBottomPx
              ]}
              stroke='#ADB5BD'
              strokeWidth={1}
              listening={false}
            />
            {rulerTicksMm.map((elevMm) => {
              const y = elevationToShelfYPx(
                elevMm,
                dimensions.height,
                metrics.scale,
                metrics.rackTopPx
              );
              return (
                <Line
                  key={`tick-${elevMm}`}
                  points={[
                    metrics.rackLeftPx - 30,
                    y,
                    metrics.rackLeftPx - 20,
                    y
                  ]}
                  stroke='#868E96'
                  strokeWidth={1}
                  listening={false}
                />
              );
            })}
            {rulerTicksMm.map((elevMm) => {
              const y = elevationToShelfYPx(
                elevMm,
                dimensions.height,
                metrics.scale,
                metrics.rackTopPx
              );
              return (
                <KonvaText
                  key={`label-${elevMm}`}
                  x={4}
                  y={y - 6}
                  width={metrics.rackLeftPx - 36}
                  align='right'
                  text={formatDimension(elevMm, displayUnit)}
                  fontSize={10}
                  fill='#495057'
                  listening={false}
                />
              );
            })}

            {/* Left & Right Metro Chrome Vertical Posts */}
            {[metrics.rackLeftPx - METRO_POST_WIDTH_PX, rackRightPx].map(
              (postX, postIdx) => (
                <Rect
                  key={`metro-post-${postIdx}`}
                  x={postX}
                  y={metrics.rackTopPx - 6}
                  width={METRO_POST_WIDTH_PX}
                  height={metrics.rackHeightPx + 10}
                  fill='#ADB5BD'
                  stroke='#495057'
                  strokeWidth={1}
                  cornerRadius={2}
                  listening={false}
                />
              )
            )}

            {/* Post chrome specular highlight + 1-inch groove ticks */}
            {[metrics.rackLeftPx - METRO_POST_WIDTH_PX, rackRightPx].map(
              (postX, postIdx) => (
                <Line
                  key={`post-highlight-${postIdx}`}
                  points={[
                    postX + 3,
                    metrics.rackTopPx - 4,
                    postX + 3,
                    rackBottomPx + 2
                  ]}
                  stroke='#F8F9FA'
                  strokeWidth={1.5}
                  opacity={0.8}
                  listening={false}
                />
              )
            )}
            {metroPostGroovesMm.map((elevMm) => {
              const y = elevationToShelfYPx(
                elevMm,
                dimensions.height,
                metrics.scale,
                metrics.rackTopPx
              );
              return (
                <Line
                  key={`groove-l-${elevMm}`}
                  points={[
                    metrics.rackLeftPx - METRO_POST_WIDTH_PX + 1,
                    y,
                    metrics.rackLeftPx - 1,
                    y
                  ]}
                  stroke='#495057'
                  strokeWidth={0.75}
                  opacity={0.45}
                  listening={false}
                />
              );
            })}

            {/* Floor line & Metro leveling feet */}
            <Line
              points={[
                metrics.rackLeftPx - 20,
                rackBottomPx + 4,
                rackRightPx + 20,
                rackBottomPx + 4
              ]}
              stroke='#495057'
              strokeWidth={1.5}
              listening={false}
            />

            {/* Metro Wire Shelves (double-truss chrome wire ledges) */}
            {layout.shelves.map((shelf) => {
              const shelfY = elevationToShelfYPx(
                shelf.elevation_mm,
                dimensions.height,
                metrics.scale,
                metrics.rackTopPx
              );
              const isDropTarget =
                dragFeedback?.targetShelfIndex === shelf.index;
              const isFocusedShelf =
                focusedShelfIndex !== null && focusedShelfIndex === shelf.index;
              const topRailColor = isDropTarget
                ? dragFeedback.valid
                  ? '#1971C2'
                  : '#E03131'
                : isFocusedShelf
                  ? '#1971C2'
                  : '#343A40';

              const focusBandHeightPx = Math.min(
                shelf.clearance_mm * metrics.scale,
                Math.max(16, shelfY - metrics.rackTopPx)
              );

              const trussStepPx = Math.max(18, metrics.rackWidthPx / 18);
              const trussPoints: number[] = [];
              let up = true;
              for (
                let x = metrics.rackLeftPx;
                x <= rackRightPx;
                x += trussStepPx
              ) {
                trussPoints.push(
                  Math.min(x, rackRightPx),
                  up ? shelfY + 1 : shelfY + SHELF_DECK_THICKNESS_PX - 1
                );
                up = !up;
              }

              return (
                <Fragment key={`shelf-${shelf.index}`}>
                  {isFocusedShelf && (
                    <Rect
                      x={metrics.rackLeftPx}
                      y={shelfY - focusBandHeightPx}
                      width={metrics.rackWidthPx}
                      height={focusBandHeightPx}
                      fill='#D0EBFF'
                      opacity={0.35}
                      listening={false}
                    />
                  )}
                  <Rect
                    x={metrics.rackLeftPx - METRO_POST_WIDTH_PX - 1}
                    y={shelfY}
                    width={metrics.rackWidthPx + METRO_POST_WIDTH_PX * 2 + 2}
                    height={SHELF_DECK_THICKNESS_PX}
                    fill={
                      isDropTarget || isFocusedShelf ? '#E7F5FF' : '#CED4DA'
                    }
                    stroke={
                      isDropTarget || isFocusedShelf ? topRailColor : '#495057'
                    }
                    strokeWidth={isDropTarget || isFocusedShelf ? 1.5 : 1}
                    cornerRadius={1}
                    listening={false}
                  />
                  <Line
                    points={trussPoints}
                    stroke='#868E96'
                    strokeWidth={0.9}
                    opacity={0.8}
                    listening={false}
                  />
                  <Line
                    points={[metrics.rackLeftPx, shelfY, rackRightPx, shelfY]}
                    stroke={topRailColor}
                    strokeWidth={isDropTarget || isFocusedShelf ? 2.5 : 1.75}
                    listening={false}
                  />
                  <KonvaText
                    x={rackRightPx + METRO_POST_WIDTH_PX + 10}
                    y={shelfY - 5}
                    width={110}
                    text={shelf.label}
                    fontSize={11}
                    fontStyle='bold'
                    fill={
                      isDropTarget || isFocusedShelf ? topRailColor : '#212529'
                    }
                    listening={false}
                  />
                  <KonvaText
                    x={rackRightPx + METRO_POST_WIDTH_PX + 10}
                    y={shelfY + 8}
                    width={110}
                    text={`@ ${formatDimension(shelf.elevation_mm, displayUnit)}`}
                    fontSize={9}
                    fill='#868E96'
                    listening={false}
                  />
                </Fragment>
              );
            })}

            {/* Snapped Drop Preview Ghost in Design / Edit Mode */}
            {dragFeedback && (
              <Rect
                x={dragFeedback.ghostXPx}
                y={dragFeedback.ghostYPx}
                width={dragFeedback.widthPx}
                height={dragFeedback.heightPx}
                fill={dragFeedback.valid ? '#D0EBFF' : '#FFE3E3'}
                stroke={dragFeedback.valid ? '#1971C2' : '#E03131'}
                strokeWidth={2}
                dash={[5, 4]}
                opacity={0.65}
                cornerRadius={4}
                listening={false}
              />
            )}

            {/* Scaled 2-Bin Kanban Containers */}
            {layout.bins.map((bin) => {
              const shelf = shelfByIndex.get(bin.shelf_index);
              if (!shelf) {
                return null;
              }
              const shelfY = elevationToShelfYPx(
                shelf.elevation_mm,
                dimensions.height,
                metrics.scale,
                metrics.rackTopPx
              );
              const xPx = mmToXPx(
                bin.x_offset_mm,
                metrics.scale,
                metrics.rackLeftPx
              );
              const yPx = binTopYPx(shelfY, bin.height_mm, metrics.scale);
              const widthPx = Math.max(
                8,
                bin.effective_width_mm * metrics.scale
              );
              const heightPx = Math.max(8, bin.height_mm * metrics.scale);

              const isInvalidDrag =
                dragFeedback !== null &&
                dragFeedback.binPk === bin.location_pk &&
                !dragFeedback.valid;

              return (
                <BinNode
                  key={bin.location_pk}
                  bin={bin}
                  xPx={xPx}
                  yPx={yPx}
                  widthPx={widthPx}
                  heightPx={heightPx}
                  editable={editMode}
                  isSelected={selectedBinPk === bin.location_pk}
                  isInvalidDrag={isInvalidDrag}
                  dimmedByShelf={
                    focusedShelfIndex !== null &&
                    bin.shelf_index !== focusedShelfIndex
                  }
                  searchActive={searchActive}
                  isSearchMatch={matchesBinSearch(bin, searchQuery)}
                  onSelect={onSelectBin}
                  onDragMove={handleDragMove}
                  onDragEnd={handleDragEnd}
                />
              );
            })}

            {/* Live Collision / Clearance Warning Banner During Invalid Drag */}
            {dragFeedback && !dragFeedback.valid && dragFeedback.message && (
              <>
                <Rect
                  x={metrics.rackLeftPx + 10}
                  y={metrics.rackTopPx + 6}
                  width={Math.max(180, metrics.rackWidthPx - 20)}
                  height={24}
                  fill='#E03131'
                  cornerRadius={4}
                  opacity={0.94}
                  listening={false}
                />
                <KonvaText
                  x={metrics.rackLeftPx + 18}
                  y={metrics.rackTopPx + 12}
                  width={Math.max(160, metrics.rackWidthPx - 36)}
                  text={`Invalid drop: ${dragFeedback.message}`}
                  fontSize={11}
                  fontStyle='bold'
                  fill='#FFFFFF'
                  ellipsis={true}
                  listening={false}
                />
              </>
            )}
          </Layer>
        </Stage>
      </Box>

      {/* Colorblind-safe status legend */}
      <MantineGroup
        gap='md'
        mt='xs'
        pt='xs'
        style={{ borderTop: '1px solid #E9ECEF' }}
        justify='space-between'
        wrap='wrap'
      >
        <MantineGroup gap='md' wrap='wrap'>
          {(['STOCKED', 'TRIGGERED', 'PICKING', 'STOCKOUT_ALERT'] as const).map(
            (state) => {
              const style = BIN_STATUS_STYLES[state];
              return (
                <MantineGroup key={state} gap={6} wrap='nowrap'>
                  <Box
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 3,
                      backgroundColor: style.fill,
                      border: `2px solid ${style.stroke}`,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 9,
                      fontWeight: 700,
                      color: style.stroke
                    }}
                  >
                    {style.badgeGlyph}
                  </Box>
                  <Text size='xs' c='dimmed'>
                    {style.label}
                  </Text>
                </MantineGroup>
              );
            }
          )}
          <MantineGroup gap={6} wrap='nowrap'>
            <Box
              style={{
                width: 14,
                height: 14,
                borderRadius: 3,
                backgroundColor: '#F8F9FA',
                border: '1.5px dashed #ADB5BD'
              }}
            />
            <Text size='xs' c='dimmed'>
              Unassigned Slot
            </Text>
          </MantineGroup>
        </MantineGroup>

        <Text size='xs' c='dimmed'>
          {editMode
            ? `Design Mode: Drag bins across shelves (snap ${snapGridMm} mm) or click to configure`
            : 'Click any bin to inspect SKU, barcode payload, and 2-bin details'}
        </Text>
      </MantineGroup>
    </Paper>
  );
}
