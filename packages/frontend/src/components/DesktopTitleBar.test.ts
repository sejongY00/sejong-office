import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { defineComponent, h, nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import {
  resetDesktopTitleBarForTests,
  useDesktopTitleBar,
  type DesktopTitleBarOptions,
} from '@/composables/useDesktopTitleBar';
import DesktopTitleBar from './DesktopTitleBar.vue';

function installBridge(platform = 'darwin', extra: Partial<SejongDesktopBridge> = {}) {
  window.sejongDesktop = {
    isDesktop: true,
    platform,
    consumeLaunchFiles: vi.fn(async () => []),
    onOpenFiles: vi.fn(() => () => {}),
    readFile: vi.fn(),
    statFile: vi.fn(),
    writeFile: vi.fn(),
    isWindowFullScreen: vi.fn(async () => false),
    onWindowFullScreenChange: vi.fn(() => () => {}),
    setTitleBarTheme: vi.fn(async () => true),
    getUpdateState: vi.fn(async () => ({ status: 'idle', currentVersion: '1.2.3', mode: 'auto' as const })),
    onUpdateStateChange: vi.fn(() => () => {}),
    checkForUpdates: vi.fn(async () => ({ status: 'checking', currentVersion: '1.2.3', mode: 'auto' as const })),
    ...extra,
  } as SejongDesktopBridge;
  return window.sejongDesktop;
}

async function mountBar(options: () => DesktopTitleBarOptions) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'home', component: { template: '<div />' } }],
  });
  await router.push('/');
  await router.isReady();
  const push = vi.spyOn(router, 'push');
  const Host = defineComponent({
    setup() {
      useDesktopTitleBar(options);
      return () => h(DesktopTitleBar);
    },
  });
  const wrapper = mount(Host, {
    global: { plugins: [router], stubs: { RouterLink: RouterLinkStub } },
  });
  await flushPromises();
  return { wrapper, push };
}

describe('DesktopTitleBar', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  });

  afterEach(() => {
    resetDesktopTitleBarForTests();
    delete window.sejongDesktop;
  });

  it('renders nothing in web browser mode', async () => {
    const { wrapper } = await mountBar(() => ({ title: 'x' }));
    expect(wrapper.find('header').exists()).toBe(false);
  });

  it('shows the home chip, title and save status badge, and goes home through the view handler', async () => {
    installBridge();
    const onHome = vi.fn();
    const { wrapper, push } = await mountBar(() => ({
      title: 'budget.xlsx',
      saveStatus: 'modified',
      showHome: true,
      onHome,
      themeFilename: 'budget.xlsx',
    }));
    const bar = wrapper.find('header.titlebar');
    expect(bar.exists()).toBe(true);
    expect(bar.classes()).toContain('titlebar--mac');
    expect(bar.attributes('style')).toContain('--titlebar-bg: #3a8056');
    expect(wrapper.find('.titlebar__title').text()).toBe('budget.xlsx');
    expect(wrapper.find('.titlebar__badge').text()).toBe('수정됨');

    await wrapper.find('[data-titlebar-action="home"]').trigger('click');
    expect(onHome).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('falls back to router home and shows 저장됨', async () => {
    installBridge();
    const { wrapper, push } = await mountBar(() => ({ title: 'a.docx', saveStatus: 'saved', showHome: true }));
    expect(wrapper.find('.titlebar__badge').text()).toBe('저장됨');
    await wrapper.find('[data-titlebar-action="home"]').trigger('click');
    expect(push).toHaveBeenCalledWith({ name: 'home' });
  });

  it('renders quick actions with disabled states and calls their handlers', async () => {
    installBridge();
    const onSave = vi.fn();
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const canRedo = ref(false);
    const saving = ref(false);
    const { wrapper } = await mountBar(() => ({
      title: 'a.docx',
      showHome: true,
      quickActions: {
        showSave: true, saving: saving.value, onSave,
        showUndoRedo: true, canUndo: true, canRedo: canRedo.value, onUndo, onRedo,
      },
    }));
    const save = wrapper.find('[data-titlebar-action="save"]');
    expect(save.attributes('title')).toBe('저장 (Ctrl/Cmd+S)');
    await save.trigger('click');
    expect(onSave).toHaveBeenCalledTimes(1);
    await wrapper.find('[data-titlebar-action="undo"]').trigger('click');
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-titlebar-action="redo"]').attributes('disabled')).toBeDefined();

    canRedo.value = true;
    saving.value = true;
    await nextTick();
    expect(wrapper.find('[data-titlebar-action="redo"]').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('[data-titlebar-action="save"]').attributes('disabled')).toBeDefined();
  });

  it('hides quick actions when not requested', async () => {
    installBridge();
    const { wrapper } = await mountBar(() => ({ title: 'a', showHome: true }));
    expect(wrapper.find('[data-titlebar-action="save"]').exists()).toBe(false);
    expect(wrapper.find('[data-titlebar-action="undo"]').exists()).toBe(false);
  });

  it('shows brand, update check and licenses link on the home screen and hides the title', async () => {
    const bridge = installBridge();
    const { wrapper } = await mountBar(() => ({ isHome: true, showHome: false, title: 'ignored' }));
    expect(wrapper.find('[data-titlebar-action="home"]').exists()).toBe(false);
    expect(wrapper.find('.titlebar__brand').text()).toContain('Sejong Office');
    expect(wrapper.find('.titlebar__brand img').attributes('src')).toBe('/icons/icon.svg');
    expect(wrapper.find('.titlebar__title').exists()).toBe(false);
    const update = wrapper.find('[data-titlebar-action="update-check"]');
    expect(update.attributes('aria-label')).toContain('업데이트 확인');
    expect(update.attributes('aria-label')).toContain('v1.2.3');
    await update.trigger('click');
    expect(bridge.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-titlebar-action="licenses"]').attributes('aria-label')).toBe('오픈소스 라이선스');
  });

  it('adjusts the macOS safe area for fullscreen and omits the mac class on Windows', async () => {
    let emitFullScreen: (v: boolean) => void = () => {};
    installBridge('darwin', {
      onWindowFullScreenChange: vi.fn((cb) => {
        emitFullScreen = cb;
        return () => {};
      }),
    });
    const { wrapper } = await mountBar(() => ({ title: 'a', showHome: true }));
    expect(wrapper.find('header').classes()).not.toContain('titlebar--mac-fullscreen');
    emitFullScreen(true);
    await nextTick();
    expect(wrapper.find('header').classes()).toContain('titlebar--mac-fullscreen');
    wrapper.unmount();
    resetDesktopTitleBarForTests();

    installBridge('win32');
    const win = await mountBar(() => ({ title: 'a', showHome: true }));
    expect(win.wrapper.find('header').classes()).not.toContain('titlebar--mac');
    expect(win.wrapper.find('header').classes()).not.toContain('titlebar--win-fullscreen');
    win.wrapper.unmount();
    resetDesktopTitleBarForTests();

    let emitWinFullScreen: (v: boolean) => void = () => {};
    installBridge('win32', {
      onWindowFullScreenChange: vi.fn((cb) => {
        emitWinFullScreen = cb;
        return () => {};
      }),
    });
    const winFs = await mountBar(() => ({ title: 'a', showHome: true }));
    expect(winFs.wrapper.find('header').classes()).not.toContain('titlebar--win-fullscreen');
    emitWinFullScreen(true);
    await nextTick();
    expect(winFs.wrapper.find('header').classes()).toContain('titlebar--win-fullscreen');
    expect(winFs.wrapper.find('header').classes()).not.toContain('titlebar--mac-fullscreen');
    emitWinFullScreen(false);
    await nextTick();
    expect(winFs.wrapper.find('header').classes()).not.toContain('titlebar--win-fullscreen');
    winFs.wrapper.unmount();
  });
});
