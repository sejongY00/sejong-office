import { mount } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyThemeOverride,
  cssColorToHex,
  isLightHexColor,
  resetDesktopTitleBarForTests,
  resolveDocumentTitleBarTheme,
  useDesktopTitleBar,
  useDesktopTitleBarState,
  type DesktopTitleBarOptions,
} from './useDesktopTitleBar';

function installBridge(overrides: Partial<SejongDesktopBridge> = {}) {
  const bridge: SejongDesktopBridge = {
    isDesktop: true,
    platform: 'darwin',
    consumeLaunchFiles: vi.fn(async () => []),
    onOpenFiles: vi.fn(() => () => {}),
    readFile: vi.fn(),
    statFile: vi.fn(),
    writeFile: vi.fn(),
    isWindowFullScreen: vi.fn(async () => false),
    onWindowFullScreenChange: vi.fn(() => () => {}),
    setTitleBarTheme: vi.fn(async () => true),
    ...overrides,
  };
  window.sejongDesktop = bridge;
  return bridge;
}

function installMatchMedia(matches = false) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn(() => ({
      matches,
      addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    })),
  });
  return {
    emit: (value: boolean) => listeners.forEach((fn) => fn({ matches: value } as MediaQueryListEvent)),
  };
}

function viewWith(options: () => DesktopTitleBarOptions, priority = 0) {
  return defineComponent({
    setup() {
      useDesktopTitleBar(options, { priority });
      return () => h('div');
    },
  });
}

describe('resolveDocumentTitleBarTheme', () => {
  it('maps Office/PDF extensions to brand colors with white text', () => {
    expect(resolveDocumentTitleBarTheme('a.XLSX', false)).toEqual({ backgroundColor: '#3a8056', color: '#ffffff', isLight: false });
    for (const f of ['a.xltx', 'a.xls', 'a.ods', 'a.csv']) {
      expect(resolveDocumentTitleBarTheme(f, true).backgroundColor).toBe('#3a8056');
    }
    for (const f of ['a.docx', 'a.dotx', 'a.doc', 'a.odt', 'a.rtf', 'a.txt']) {
      expect(resolveDocumentTitleBarTheme(f, false)).toEqual({ backgroundColor: '#446995', color: '#ffffff', isLight: false });
    }
    for (const f of ['a.pptx', 'a.potx', 'a.ppt', 'a.odp']) {
      expect(resolveDocumentTitleBarTheme(f, false)).toEqual({ backgroundColor: '#b75b44', color: '#ffffff', isLight: false });
    }
    expect(resolveDocumentTitleBarTheme('a.pdf', true)).toEqual({ backgroundColor: '#aa5252', color: '#ffffff', isLight: false });
  });

  it('uses neutral light/dark themes with a bottom border for HWP and everything else', () => {
    expect(resolveDocumentTitleBarTheme('a.hwpx', false)).toEqual({ backgroundColor: '#f5f6f8', color: '#1f2937', isLight: true, borderBottom: true });
    expect(resolveDocumentTitleBarTheme('a.hwp', true)).toEqual({ backgroundColor: '#1f1f1f', color: '#f5f5f5', isLight: false, borderBottom: true });
    expect(resolveDocumentTitleBarTheme(undefined, false)).toEqual({ backgroundColor: '#ffffff', color: '#242424', isLight: true, borderBottom: true });
    expect(resolveDocumentTitleBarTheme('notes.pages', true)).toEqual({ backgroundColor: '#1f1f1f', color: '#f5f5f5', isLight: false, borderBottom: true });
  });
});

describe('cssColorToHex / isLightHexColor / applyThemeOverride', () => {
  it('converts rgb, rgba, short and long hex; rejects transparent and garbage', () => {
    expect(cssColorToHex('rgb(68, 105, 149)')).toBe('#446995');
    expect(cssColorToHex('rgba(58,128,86,1)')).toBe('#3a8056');
    expect(cssColorToHex('rgb(0 0 0 / 50%)')).toBe('#000000');
    expect(cssColorToHex('#ABC')).toBe('#aabbcc');
    expect(cssColorToHex('#3A8056')).toBe('#3a8056');
    expect(cssColorToHex('#3a8056ff')).toBe('#3a8056');
    expect(cssColorToHex('rgba(0, 0, 0, 0)')).toBeNull();
    expect(cssColorToHex('#00000000')).toBeNull();
    expect(cssColorToHex('transparent')).toBeNull();
    expect(cssColorToHex('')).toBeNull();
    expect(cssColorToHex(undefined)).toBeNull();
    expect(cssColorToHex('rgb(a, b, c)')).toBeNull();
  });

  it('classifies light and dark surfaces by luminance', () => {
    expect(isLightHexColor('#ffffff')).toBe(true);
    expect(isLightHexColor('#f5f6f8')).toBe(true);
    expect(isLightHexColor('#1f1f1f')).toBe(false);
    expect(isLightHexColor('#446995')).toBe(false);
    expect(isLightHexColor('nope')).toBe(false);
  });

  it('applies an iframe override and falls back to the base theme when it is unusable', () => {
    const base = resolveDocumentTitleBarTheme('a.docx', false);
    expect(applyThemeOverride(base, null)).toBe(base);
    expect(applyThemeOverride(base, { backgroundColor: 'rgba(0, 0, 0, 0)' })).toBe(base);
    expect(applyThemeOverride(base, { backgroundColor: 'rgb(31, 31, 31)', color: 'rgb(245, 245, 245)' })).toEqual({
      backgroundColor: '#1f1f1f', color: '#f5f5f5', isLight: false, borderBottom: false,
    });
    expect(applyThemeOverride(base, { backgroundColor: 'rgb(255, 255, 255)' })).toEqual({
      backgroundColor: '#ffffff', color: '#242424', isLight: true, borderBottom: true,
    });
  });
});

describe('useDesktopTitleBar', () => {
  beforeEach(() => {
    installMatchMedia(false);
  });

  afterEach(() => {
    resetDesktopTitleBarForTests();
    delete window.sejongDesktop;
  });

  it('is a no-op in web browser mode', () => {
    const wrapper = mount(viewWith(() => ({ title: 'x' })));
    expect(document.documentElement.classList.contains('is-desktop')).toBe(false);
    wrapper.unmount();
  });

  it('exposes the registered view state with the document theme and mac platform', async () => {
    installBridge();
    const state = useDesktopTitleBarState();
    const title = ref('report.xlsx');
    const wrapper = mount(viewWith(() => ({
      title: title.value,
      saveStatus: 'modified',
      showHome: true,
      themeFilename: title.value,
    })));
    expect(document.documentElement.classList.contains('is-desktop')).toBe(true);
    expect(state.title.value).toBe('report.xlsx');
    expect(state.saveStatus.value).toBe('modified');
    expect(state.showHome.value).toBe(true);
    expect(state.isMac.value).toBe(true);
    expect(state.theme.value.backgroundColor).toBe('#3a8056');
    title.value = 'letter.docx';
    await nextTick();
    expect(state.theme.value.backgroundColor).toBe('#446995');
    wrapper.unmount();
    expect(state.title.value).toBe('');
  });

  it('lets a live iframe override win over the file-type color', async () => {
    installBridge();
    const state = useDesktopTitleBarState();
    const override = ref<{ backgroundColor: string; color?: string } | null>(null);
    const wrapper = mount(viewWith(() => ({
      themeFilename: 'a.docx',
      themeOverride: override.value,
    })));
    expect(state.theme.value.backgroundColor).toBe('#446995');
    override.value = { backgroundColor: 'rgb(31, 31, 31)', color: 'rgb(245, 245, 245)' };
    await nextTick();
    expect(state.theme.value.backgroundColor).toBe('#1f1f1f');
    expect(state.themeOverride.value).toEqual(override.value);
    wrapper.unmount();
  });

  it('prefers the highest priority entry and restores the previous one when it leaves', async () => {
    installBridge();
    const state = useDesktopTitleBarState();
    const base = mount(viewWith(() => ({ title: 'base' })));
    const fallback = mount(viewWith(() => ({ title: 'fallback' }), -1));
    expect(state.title.value).toBe('base');
    const overlay = mount(viewWith(() => ({ title: 'overlay' }), 10));
    const later = mount(viewWith(() => ({ title: 'later' })));
    expect(state.title.value).toBe('overlay');
    overlay.unmount();
    expect(state.title.value).toBe('later');
    later.unmount();
    expect(state.title.value).toBe('base');
    base.unmount();
    expect(state.title.value).toBe('fallback');
    fallback.unmount();
  });

  it('honors the enabled option', async () => {
    installBridge();
    const state = useDesktopTitleBarState();
    const on = ref(false);
    const base = mount(viewWith(() => ({ title: 'base' })));
    const overlay = mount(defineComponent({
      setup() {
        useDesktopTitleBar(() => ({ title: 'loading' }), { priority: 10, enabled: () => on.value });
        return () => h('div');
      },
    }));
    expect(state.title.value).toBe('base');
    on.value = true;
    await nextTick();
    expect(state.title.value).toBe('loading');
    overlay.unmount();
    base.unmount();
  });

  it('restores the active view titlebar on KeepAlive activate/deactivate', async () => {
    installBridge();
    const state = useDesktopTitleBarState();
    const A = defineComponent({ name: 'A', setup() { useDesktopTitleBar(() => ({ title: 'A' })); return () => h('div', 'A'); } });
    const B = defineComponent({ name: 'B', setup() { useDesktopTitleBar(() => ({ title: 'B' })); return () => h('div', 'B'); } });
    const current = ref<'A' | 'B'>('A');
    const wrapper = mount(defineComponent({
      setup() {
        return () => h(KeepAlive, null, { default: () => h(current.value === 'A' ? A : B, { key: current.value }) });
      },
    }));
    expect(state.title.value).toBe('A');
    current.value = 'B';
    await nextTick();
    expect(state.title.value).toBe('B');
    current.value = 'A';
    await nextTick();
    expect(state.title.value).toBe('A');
    current.value = 'B';
    await nextTick();
    expect(state.title.value).toBe('B');
    wrapper.unmount();
  });

  it('syncs the native overlay color once per distinct theme and follows dark mode', async () => {
    const bridge = installBridge({ platform: 'win32' });
    const media = installMatchMedia(false);
    const state = useDesktopTitleBarState();
    const wrapper = mount(viewWith(() => ({ themeFilename: '' })));
    await nextTick();
    expect(bridge.setTitleBarTheme).toHaveBeenCalledTimes(1);
    expect(bridge.setTitleBarTheme).toHaveBeenLastCalledWith({ color: '#ffffff', symbolColor: '#242424', height: 36 });
    expect(state.isMac.value).toBe(false);

    media.emit(true);
    await nextTick();
    expect(state.isDark.value).toBe(true);
    expect(bridge.setTitleBarTheme).toHaveBeenCalledTimes(2);
    expect(bridge.setTitleBarTheme).toHaveBeenLastCalledWith({ color: '#1f1f1f', symbolColor: '#f5f5f5', height: 36 });

    // Same theme again: no duplicate IPC
    media.emit(true);
    await nextTick();
    expect(bridge.setTitleBarTheme).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('skips setTitleBarTheme IPC on macOS even across theme changes', async () => {
    const bridge = installBridge({ platform: 'darwin' });
    const media = installMatchMedia(false);
    const filename = ref('a.docx');
    const state = useDesktopTitleBarState();
    const wrapper = mount(viewWith(() => ({ themeFilename: filename.value })));
    await nextTick();
    expect(state.isMac.value).toBe(true);
    expect(bridge.setTitleBarTheme).not.toHaveBeenCalled();

    filename.value = 'b.xlsx';
    media.emit(true);
    await nextTick();
    expect(state.theme.value.backgroundColor).toBe('#3a8056');
    expect(bridge.setTitleBarTheme).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('tracks fullscreen from the initial query and change events', async () => {
    let emit: (v: boolean) => void = () => {};
    installBridge({
      isWindowFullScreen: vi.fn(async () => true),
      onWindowFullScreenChange: vi.fn((cb) => {
        emit = cb;
        return () => {};
      }),
    });
    const state = useDesktopTitleBarState();
    await Promise.resolve();
    await nextTick();
    expect(state.isFullScreen.value).toBe(true);
    emit(false);
    expect(state.isFullScreen.value).toBe(false);
  });
});
