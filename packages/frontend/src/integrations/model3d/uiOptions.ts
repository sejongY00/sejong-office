import type { CameraPresetId } from './types';

export interface ColorSwatch {
  id: string;
  label: string;
  /** Sent to the engine. Must match the --v3d-swatch-* token of the same id in model3d.css. */
  hex: string;
}

export const MODEL_SWATCHES: readonly ColorSwatch[] = [
  { id: 'm-steel', label: '스틸', hex: '#b8c0cc' },
  { id: 'm-white', label: '흰색', hex: '#ffffff' },
  { id: 'm-graphite', label: '흑연', hex: '#3a3f47' },
  { id: 'm-red', label: '빨강', hex: '#e5534b' },
  { id: 'm-orange', label: '주황', hex: '#f0883e' },
  { id: 'm-yellow', label: '노랑', hex: '#e3b341' },
  { id: 'm-green', label: '초록', hex: '#3fb950' },
  { id: 'm-blue', label: '파랑', hex: '#388bfd' },
  { id: 'm-violet', label: '보라', hex: '#a371f7' },
];

export const BACKGROUND_SWATCHES: readonly ColorSwatch[] = [
  { id: 'b-white', label: '흰색', hex: '#ffffff' },
  { id: 'b-paper', label: '밝은 회색', hex: '#f2f2f2' },
  { id: 'b-mist', label: '안개 회색', hex: '#d8dde3' },
  { id: 'b-gray', label: '중간 회색', hex: '#8b949e' },
  { id: 'b-slate', label: '슬레이트', hex: '#3a3f47' },
  { id: 'b-ink', label: '짙은 회색', hex: '#161a1d' },
  { id: 'b-black', label: '검정', hex: '#000000' },
  { id: 'b-navy', label: '남색', hex: '#14263d' },
  { id: 'b-forest', label: '숲색', hex: '#17301f' },
  { id: 'b-wine', label: '와인색', hex: '#3a1d24' },
];

export const CAMERA_PRESETS: readonly { id: CameraPresetId; label: string }[] = [
  { id: 'iso', label: '등각' },
  { id: 'front', label: '정면' },
  { id: 'back', label: '후면' },
  { id: 'top', label: '상단' },
  { id: 'bottom', label: '하단' },
  { id: 'left', label: '좌측' },
  { id: 'right', label: '우측' },
];
