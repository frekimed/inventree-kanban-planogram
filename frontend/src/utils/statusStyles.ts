import type { KanbanState } from '../types/planogram';

export interface BinStatusStyle {
  fill: string;
  stroke: string;
  textColor: string;
  badgeBg: string;
  badgeGlyph: string;
  strokeWidth: number;
  label: string;
  mantineColor: string;
}

/**
 * High-contrast, colorblind-safe status tokens shared between the Konva
 * wire-rack elevation and the Central Supply dashboard widget.
 */
export const BIN_STATUS_STYLES: Record<KanbanState, BinStatusStyle> = {
  STOCKED: {
    fill: '#EBFBEE',
    stroke: '#2F9E44',
    textColor: '#1B4332',
    badgeBg: '#2F9E44',
    badgeGlyph: '✓',
    strokeWidth: 1.5,
    label: 'Stocked',
    mantineColor: 'green'
  },
  TRIGGERED: {
    fill: '#FFF9DB',
    stroke: '#F08C00',
    textColor: '#663C00',
    badgeBg: '#F08C00',
    badgeGlyph: '↻',
    strokeWidth: 1.75,
    label: 'Triggered',
    mantineColor: 'orange'
  },
  PICKING: {
    fill: '#E7F5FF',
    stroke: '#1971C2',
    textColor: '#0B3D6B',
    badgeBg: '#1971C2',
    badgeGlyph: 'P',
    strokeWidth: 1.75,
    label: 'Picking',
    mantineColor: 'blue'
  },
  STOCKOUT_ALERT: {
    fill: '#FFF5F5',
    stroke: '#E03131',
    textColor: '#7A0B0B',
    badgeBg: '#E03131',
    badgeGlyph: '!',
    strokeWidth: 2.5,
    label: 'STAT Stockout',
    mantineColor: 'red'
  }
};
