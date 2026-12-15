import { describe, expect, it } from 'vitest';
import { formatDimensions, formatNumber, toWidthDepthHeight } from './format';

describe('model3d format helpers', () => {
  it('maps bounds to width, depth and height by up axis', () => {
    const size = { x: 1, y: 2, z: 3 };
    expect(toWidthDepthHeight(size, 'y')).toEqual({ w: 1, d: 3, h: 2 });
    expect(toWidthDepthHeight(size, 'z')).toEqual({ w: 1, d: 2, h: 3 });
  });

  it('formats numbers with at most three decimals', () => {
    expect(formatNumber(1234.56789)).toBe('1,234.568');
    expect(formatNumber(Number.NaN)).toBe('-');
    expect(formatDimensions({ x: 10, y: 20, z: 30 }, 'z')).toBe('10 × 20 × 30');
  });
});
