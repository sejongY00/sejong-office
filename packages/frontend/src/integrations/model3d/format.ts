import type { UpAxis } from './types';

export function formatNumber(value: number, maxDigits = 3) {
  if (!Number.isFinite(value)) return '-';
  return value.toLocaleString('ko-KR', { maximumFractionDigits: maxDigits });
}

/** Maps world bounds to width (x), depth and height according to which axis points up. */
export function toWidthDepthHeight(
  size: { x: number; y: number; z: number },
  upAxis: UpAxis,
) {
  return upAxis === 'z'
    ? { w: size.x, d: size.y, h: size.z }
    : { w: size.x, d: size.z, h: size.y };
}

export function formatDimensions(
  size: { x: number; y: number; z: number },
  upAxis: UpAxis,
) {
  const { w, d, h } = toWidthDepthHeight(size, upAxis);
  return `${formatNumber(w)} × ${formatNumber(d)} × ${formatNumber(h)}`;
}
