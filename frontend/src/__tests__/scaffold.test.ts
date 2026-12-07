import { describe, expect, it } from 'vitest';
import {
  RenderPluginSettings,
  renderPlanogramPanel,
  renderReplenishWidget
} from '../index';

describe('Phase 0 frontend entrypoints', () => {
  it('exports renderPlanogramPanel, renderReplenishWidget, and RenderPluginSettings', () => {
    expect(typeof renderPlanogramPanel).toBe('function');
    expect(typeof renderReplenishWidget).toBe('function');
    expect(typeof RenderPluginSettings).toBe('function');
  });
});
