import { describe, expect, it, vi } from 'vitest';

type Settings = { isMeshVisible?: (id: { GetKey(): string }) => boolean };
const captured: { settings: Settings | null } = { settings: null };

vi.mock('online-3d-viewer', () => {
  class ExporterSettings {
    isMeshVisible?: (id: { GetKey(): string }) => boolean;
  }
  class Exporter {
    Export(
      _model: unknown,
      settings: Settings,
      _format: unknown,
      _extension: string,
      callbacks: { onSuccess: (files: unknown[]) => void },
    ) {
      captured.settings = settings;
      callbacks.onSuccess([]);
    }
  }
  return {
    Exporter,
    ExporterSettings,
    FileFormat: { Text: 0, Binary: 1 },
  };
});

import { exportModel, exportOptionById, SCENE_PRESETS } from './o3dv';

const key = (value: string) => ({ GetKey: () => value });

describe('exportModel', () => {
  const option = exportOptionById('stl-binary');

  it('leaves hidden mesh instances out of the export', async () => {
    await exportModel({} as never, option, new Set(['1:0']));
    const isVisible = captured.settings?.isMeshVisible;
    expect(isVisible?.(key('1:0'))).toBe(false);
    expect(isVisible?.(key('2:1'))).toBe(true);
  });

  it('exports everything when nothing is hidden', async () => {
    captured.settings = null;
    await exportModel({} as never, option, null);
    expect((captured.settings as Settings | null)?.isMeshVisible).toBeUndefined();
  });
});

describe('SCENE_PRESETS', () => {
  it('lists studio, six cube maps and two plain backgrounds', () => {
    expect(SCENE_PRESETS.map((preset) => preset.id)).toEqual([
      'studio',
      'fishermans_bastion',
      'citadella',
      'ice_river',
      'maskonaive',
      'park',
      'teide',
      'plain-light',
      'plain-dark',
    ]);
    const cubes = SCENE_PRESETS.filter((preset) => preset.kind === 'cube');
    expect(cubes).toHaveLength(6);
    for (const cube of cubes) {
      expect(cube.urls).toHaveLength(6);
      expect(cube.urls?.[0]).toBe(
        `/viewer-assets/o3dv/envmaps/${cube.id}/posx.jpg`,
      );
    }
  });
});
