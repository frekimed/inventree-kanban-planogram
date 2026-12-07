import type Konva from 'konva';
import { Group, Line, Rect, Text } from 'react-konva';
import type { KanbanBinLayout } from '../types/planogram';
import { BIN_STATUS_STYLES } from '../utils/statusStyles';

export { BIN_STATUS_STYLES, type BinStatusStyle } from '../utils/statusStyles';

export interface BinNodeProps {
  bin: KanbanBinLayout;
  xPx: number;
  yPx: number;
  widthPx: number;
  heightPx: number;
  editable: boolean;
  isSelected: boolean;
  isInvalidDrag: boolean;
  dimmedByShelf?: boolean;
  searchActive: boolean;
  isSearchMatch: boolean;
  onSelect: (bin: KanbanBinLayout) => void;
  onDragStart?: (bin: KanbanBinLayout) => void;
  onDragMove?: (
    bin: KanbanBinLayout,
    event: Konva.KonvaEventObject<DragEvent>
  ) => void;
  onDragEnd?: (
    bin: KanbanBinLayout,
    event: Konva.KonvaEventObject<DragEvent>
  ) => void;
}

function setStageCursor(
  event: Konva.KonvaEventObject<MouseEvent | DragEvent>,
  cursor: string
) {
  const container = event.target.getStage()?.container();
  if (container) {
    container.style.cursor = cursor;
  }
}

export function BinNode({
  bin,
  xPx,
  yPx,
  widthPx,
  heightPx,
  editable,
  isSelected,
  isInvalidDrag,
  dimmedByShelf = false,
  searchActive,
  isSearchMatch,
  onSelect,
  onDragStart,
  onDragMove,
  onDragEnd
}: BinNodeProps) {
  const isUnassigned = bin.assigned_part === null;
  const statusStyle = BIN_STATUS_STYLES[bin.kanban_state];

  const fill = isInvalidDrag
    ? '#FFE3E3'
    : isUnassigned
      ? '#F8F9FA'
      : statusStyle.fill;
  const stroke = isInvalidDrag
    ? '#E03131'
    : isSelected
      ? '#1971C2'
      : searchActive && isSearchMatch
        ? '#228BE6'
        : isUnassigned
          ? '#ADB5BD'
          : statusStyle.stroke;
  const strokeWidth = isInvalidDrag
    ? 2.75
    : isSelected
      ? 2.75
      : searchActive && isSearchMatch
        ? 2.75
        : isUnassigned
          ? 1.5
          : statusStyle.strokeWidth;
  const opacity = searchActive
    ? isSearchMatch
      ? 1
      : 0.25
    : dimmedByShelf
      ? 0.3
      : 1;

  const badgeSize = Math.max(
    10,
    Math.min(16, Math.min(widthPx, heightPx) * 0.4)
  );
  const showDetailText = widthPx >= 22 && heightPx >= 16;
  const showQtyText = widthPx >= 42 && heightPx >= 34 && !isUnassigned;

  const shortTitle = isUnassigned
    ? 'Unassigned'
    : (bin.assigned_part?.name ?? bin.name);

  return (
    <Group
      x={xPx}
      y={yPx}
      opacity={opacity}
      draggable={editable}
      onClick={() => onSelect(bin)}
      onTap={() => onSelect(bin)}
      onDragStart={(e) => {
        setStageCursor(e, 'grabbing');
        onDragStart?.(bin);
      }}
      onDragMove={(e) => {
        onDragMove?.(bin, e);
      }}
      onDragEnd={(e) => {
        setStageCursor(e, editable ? 'grab' : 'pointer');
        onDragEnd?.(bin, e);
      }}
      onMouseEnter={(e) => setStageCursor(e, editable ? 'grab' : 'pointer')}
      onMouseLeave={(e) => setStageCursor(e, 'default')}
    >
      {/* Subtle rear-bin visual hint for front/back 2-bin depth layout */}
      {bin.layout_mode === 'front_back_2bin' && heightPx >= 20 && (
        <Rect
          x={2}
          y={-4}
          width={Math.max(4, widthPx - 4)}
          height={4}
          fill={
            isInvalidDrag
              ? '#E03131'
              : isUnassigned
                ? '#E9ECEF'
                : statusStyle.stroke
          }
          opacity={0.28}
          cornerRadius={[2, 2, 0, 0]}
          listening={false}
        />
      )}

      {/* Search match highlight halo */}
      {searchActive && isSearchMatch && (
        <Rect
          x={-3}
          y={-3}
          width={widthPx + 6}
          height={heightPx + 6}
          stroke='#228BE6'
          strokeWidth={2}
          cornerRadius={6}
          opacity={0.8}
          listening={false}
        />
      )}

      {/* Primary Clear-Plastic Kanban bin body */}
      <Rect
        width={widthPx}
        height={heightPx}
        fill={fill}
        stroke={stroke}
        strokeWidth={strokeWidth}
        dash={isInvalidDrag ? [4, 3] : isUnassigned ? [5, 4] : undefined}
        cornerRadius={4}
        shadowColor={
          isInvalidDrag ? '#E03131' : isSelected ? '#1971C2' : '#000000'
        }
        shadowBlur={isInvalidDrag || isSelected ? 8 : 2}
        shadowOpacity={isInvalidDrag || isSelected ? 0.32 : 0.08}
        shadowOffsetY={1}
      />

      {/* Subtle clear-plastic top lip sheen */}
      {heightPx >= 18 && widthPx >= 16 && (
        <Rect
          x={2}
          y={2}
          width={Math.max(4, widthPx - 4)}
          height={Math.min(6, heightPx * 0.2)}
          fill='#FFFFFF'
          opacity={0.55}
          cornerRadius={[2, 2, 0, 0]}
          listening={false}
        />
      )}

      {/* Center divider hint for side-by-side 2-bin or divided single bin */}
      {(bin.layout_mode === 'side_by_side_2bin' ||
        bin.layout_mode === 'divided_single_bin') &&
        widthPx >= 24 && (
          <Line
            points={[widthPx / 2, 3, widthPx / 2, heightPx - 3]}
            stroke={isUnassigned ? '#CED4DA' : statusStyle.stroke}
            strokeWidth={1}
            dash={bin.layout_mode === 'divided_single_bin' ? [3, 3] : undefined}
            opacity={0.45}
            listening={false}
          />
        )}

      {/* Colorblind-safe status badge in top-right corner */}
      {!isUnassigned && widthPx >= 22 && heightPx >= 18 && (
        <Group x={widthPx - badgeSize - 3} y={3} listening={false}>
          <Rect
            width={badgeSize}
            height={badgeSize}
            fill={statusStyle.badgeBg}
            cornerRadius={badgeSize / 2}
          />
          <Text
            text={statusStyle.badgeGlyph}
            width={badgeSize}
            height={badgeSize}
            align='center'
            verticalAlign='middle'
            fontSize={Math.max(8, badgeSize * 0.65)}
            fontStyle='bold'
            fill='#FFFFFF'
          />
        </Group>
      )}

      {/* Item title inside bin */}
      {showDetailText && (
        <Text
          x={5}
          y={4}
          width={Math.max(10, widthPx - badgeSize - 10)}
          height={showQtyText ? Math.max(12, heightPx - 20) : heightPx - 8}
          text={shortTitle}
          fontSize={Math.max(9, Math.min(11, widthPx / 8))}
          fontStyle={isUnassigned ? 'italic' : 'bold'}
          fill={isUnassigned ? '#868E96' : statusStyle.textColor}
          wrap='word'
          ellipsis={true}
          listening={false}
        />
      )}

      {/* Bin quantity footer */}
      {showQtyText && (
        <Text
          x={5}
          y={heightPx - 15}
          width={widthPx - 10}
          text={`Qty ${bin.bin_qty}`}
          fontSize={9}
          fill={statusStyle.textColor}
          opacity={0.85}
          ellipsis={true}
          listening={false}
        />
      )}
    </Group>
  );
}
