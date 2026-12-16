import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { stageOfficeBuffer } from '@/composables/officeSession';
import {
  resetDesktopTitleBarForTests,
  useDesktopTitleBarState,
} from '@/composables/useDesktopTitleBar';
import { OFFICE_EDITOR_URL } from '@/config/app';
import OfficeEditorView from './OfficeEditorView.vue';

const editorOrigin = new URL(OFFICE_EDITOR_URL).origin;

function installDesktopBridge() {
  window.sejongDesktop = {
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
  };
}

describe('OfficeEditorView postMessage frame isolation', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    installDesktopBridge();
  });

  afterEach(() => {
    resetDesktopTitleBarForTests();
    delete window.sejongDesktop;
  });

  it('ignores header-theme and editor-actions-state from other iframes, and accepts own and nested frames', async () => {
    stageOfficeBuffer('report.docx', new ArrayBuffer(8), null);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'home', component: { template: '<div />' } },
        { path: '/office', name: 'office-editor', component: OfficeEditorView },
      ],
    });
    await router.push('/office');
    await router.isReady();

    const state = useDesktopTitleBarState();
    const wrapper = mount(OfficeEditorView, {
      global: { plugins: [router] },
    });
    await nextTick();

    const iframeEl = wrapper.find('iframe').element as HTMLIFrameElement;
    const ownFrameWin = { parent: window, postMessage: vi.fn() } as unknown as Window;
    const nestedChildWin = { parent: ownFrameWin } as unknown as Window;
    const foreignFrameWin = { parent: window } as unknown as Window;

    Object.defineProperty(iframeEl, 'contentWindow', {
      configurable: true,
      value: ownFrameWin,
    });

    // Foreign KeepAlive iframe messages must be ignored.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: editorOrigin,
        source: foreignFrameWin,
        data: {
          type: 'sejong-desktop:header-theme',
          source: 'office',
          backgroundColor: 'rgb(58, 128, 86)',
          color: 'rgb(255, 255, 255)',
        },
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: editorOrigin,
        source: foreignFrameWin,
        data: {
          type: 'sejong-desktop:editor-actions-state',
          canUndo: true,
          canRedo: true,
        },
      }),
    );
    await nextTick();

    expect(state.themeOverride.value).toBeNull();
    expect(state.quickActions.value.canUndo).toBe(false);
    expect(state.quickActions.value.canRedo).toBe(false);

    // Messages from a nested child frame inside this editor's iframe are accepted.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: editorOrigin,
        source: nestedChildWin,
        data: {
          type: 'sejong-desktop:header-theme',
          source: 'office',
          backgroundColor: 'rgb(31, 31, 31)',
          color: 'rgb(245, 245, 245)',
        },
      }),
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: editorOrigin,
        source: nestedChildWin,
        data: {
          type: 'sejong-desktop:editor-actions-state',
          canUndo: true,
          canRedo: false,
        },
      }),
    );
    await nextTick();

    expect(state.themeOverride.value).toEqual({
      backgroundColor: 'rgb(31, 31, 31)',
      color: 'rgb(245, 245, 245)',
    });
    expect(state.quickActions.value.canUndo).toBe(true);
    expect(state.quickActions.value.canRedo).toBe(false);

    // Messages directly from own frame are also accepted.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: editorOrigin,
        source: ownFrameWin,
        data: {
          type: 'sejong-desktop:editor-actions-state',
          canUndo: false,
          canRedo: true,
        },
      }),
    );
    await nextTick();

    expect(state.quickActions.value.canUndo).toBe(false);
    expect(state.quickActions.value.canRedo).toBe(true);

    wrapper.unmount();
  });
});
