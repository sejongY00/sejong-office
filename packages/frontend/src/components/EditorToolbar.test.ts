import { flushPromises, mount, RouterLinkStub } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resetDesktopTitleBarForTests,
  useDesktopTitleBarState,
} from '@/composables/useDesktopTitleBar';
import { hasAnyUnsavedChanges } from '@/composables/useUnsavedGuard';
import { APP_LATEST_RELEASE_URL } from '@/config/app';
import type { DocumentSaveStatus } from '@/composables/usePageTitle';
import EditorToolbar from './EditorToolbar.vue';

function mockDesktopBridge(
  overrides: Partial<SejongDesktopBridge> = {},
): SejongDesktopBridge {
  return {
    isDesktop: true,
    consumeLaunchFiles: vi.fn(async () => []),
    onOpenFiles: vi.fn(() => () => {}),
    readFile: vi.fn(),
    statFile: vi.fn(),
    writeFile: vi.fn(),
    ...overrides,
  };
}

function mockMatchMedia(standalone: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: standalone && query === '(display-mode: standalone)',
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
}

function mountToolbar(saveStatus: DocumentSaveStatus = 'pristine') {
  return mount(EditorToolbar, {
    props: {
      filename: 'example.mmd',
      saveStatus,
    },
    global: {
      stubs: {
        RouterLink: RouterLinkStub,
      },
    },
  });
}

describe('EditorToolbar release download button', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    resetDesktopTitleBarForTests();
    delete window.sejongDesktop;
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('shows the download link directly to the left of the license link in web mode', () => {
    mockMatchMedia(false);
    const wrapper = mountToolbar();

    const downloadLink = wrapper.find('[data-download-release-link]');
    expect(downloadLink.exists()).toBe(true);
    expect(downloadLink.element.tagName).toBe('A');
    expect(downloadLink.attributes('href')).toBe(APP_LATEST_RELEASE_URL);
    expect(downloadLink.attributes('target')).toBe('_blank');
    expect(downloadLink.attributes('rel')).toBe('noopener noreferrer');
    expect(downloadLink.attributes('aria-label')).toBe('데스크톱 앱 다운로드');
    expect(downloadLink.find('svg').exists()).toBe(true);

    const rightControls = wrapper.find('.toolbar__right').findAll('a, button');
    const downloadIndex = rightControls.findIndex((el) =>
      el.element.hasAttribute('data-download-release-link'),
    );
    const licenseIndex = rightControls.findIndex(
      (el) => el.attributes('aria-label') === '라이선스',
    );
    expect(downloadIndex).toBeGreaterThanOrEqual(0);
    expect(licenseIndex - downloadIndex).toBe(1);
  });

  it('still shows the download link directly to the left of the license link in PWA standalone mode', () => {
    mockMatchMedia(true);
    const wrapper = mountToolbar();

    const downloadLink = wrapper.find('[data-download-release-link]');
    expect(downloadLink.exists()).toBe(true);
    expect(downloadLink.attributes('href')).toBe(
      'https://github.com/sejongY00/sejong-office/releases/latest',
    );

    const rightControls = wrapper.find('.toolbar__right').findAll('a, button');
    const downloadIndex = rightControls.findIndex((el) =>
      el.element.hasAttribute('data-download-release-link'),
    );
    const licenseIndex = rightControls.findIndex(
      (el) => el.attributes('aria-label') === '라이선스',
    );
    expect(downloadIndex).toBeGreaterThanOrEqual(0);
    expect(licenseIndex - downloadIndex).toBe(1);
  });

  it('hides the download link in Electron desktop mode, keeps license, and leaves window controls to the titlebar', () => {
    mockMatchMedia(false);
    window.sejongDesktop = mockDesktopBridge();
    const wrapper = mountToolbar('modified');

    expect(wrapper.find('[data-download-release-link]').exists()).toBe(false);
    expect(wrapper.find('[aria-label="라이선스"]').exists()).toBe(true);
    expect(wrapper.find('.win-controls').exists()).toBe(false);
    expect(wrapper.find('[data-win-action]').exists()).toBe(false);
    // The file name moves to the integrated titlebar
    expect(wrapper.find('.toolbar__title').text()).toBe('');
    const state = useDesktopTitleBarState();
    expect(state.title.value).toBe('example.mmd');
    expect(state.saveStatus.value).toBe('modified');
    expect(state.showHome.value).toBe(true);
    wrapper.unmount();
  });

  it('shows the file name in the toolbar in web mode', () => {
    const wrapper = mountToolbar('modified');
    expect(wrapper.find('.toolbar__title').text()).toBe('example.mmd - 수정됨');
    wrapper.unmount();
  });

  it('tracks modified saveStatus in unsaved checker and beforeunload', async () => {
    const wrapper = mountToolbar('modified');
    expect(await hasAnyUnsavedChanges()).toBe(true);

    const modifiedUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(modifiedUnload);
    expect(modifiedUnload.defaultPrevented).toBe(true);

    await wrapper.setProps({ saveStatus: 'saved' });
    expect(await hasAnyUnsavedChanges()).toBe(false);

    const savedUnload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(savedUnload);
    expect(savedUnload.defaultPrevented).toBe(false);

    await wrapper.setProps({ saveStatus: 'modified' });
    expect(await hasAnyUnsavedChanges()).toBe(true);
    wrapper.unmount();
    expect(await hasAnyUnsavedChanges()).toBe(false);
  });

  it('asks the native confirm dialog before the titlebar home action leaves a modified document', async () => {
    const confirmUnsavedChanges = vi
      .fn<(action?: 'close' | 'leave') => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const windowConfirm = vi.spyOn(window, 'confirm').mockReturnValue(true);

    window.sejongDesktop = mockDesktopBridge({ confirmUnsavedChanges });

    const wrapper = mountToolbar('modified');
    const { onHome } = useDesktopTitleBarState();
    expect(onHome.value).toBeTypeOf('function');

    onHome.value?.();
    await flushPromises();
    expect(wrapper.emitted('close')).toBeUndefined();

    onHome.value?.();
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);

    expect(confirmUnsavedChanges).toHaveBeenNthCalledWith(1, 'leave');
    expect(confirmUnsavedChanges).toHaveBeenNthCalledWith(2, 'leave');
    expect(windowConfirm).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('hides the open button when showOpen is false', async () => {
    const wrapper = mountToolbar();
    expect(wrapper.find('[data-open-button]').exists()).toBe(true);

    await wrapper.setProps({ showOpen: false });
    expect(wrapper.find('[data-open-button]').exists()).toBe(false);
  });

  it('renders right slot actions to the left of download and license links', () => {
    mockMatchMedia(false);
    const wrapper = mount(EditorToolbar, {
      props: {
        filename: 'sample.pages',
        showOpen: false,
        showSave: false,
      },
      slots: {
        left: '<span data-left-badge>Pages</span>',
        right: '<button type="button" data-right-action>편집</button>',
      },
      global: {
        stubs: {
          RouterLink: RouterLinkStub,
        },
      },
    });

    expect(wrapper.find('header.toolbar').classes()).toContain('toolbar--actions-right');
    expect(wrapper.find('.toolbar__left [data-open-button]').exists()).toBe(false);
    expect(wrapper.find('.toolbar__left [data-left-badge]').exists()).toBe(true);

    const rightControls = wrapper.find('.toolbar__right').findAll('a, button');
    const actionIndex = rightControls.findIndex((el) =>
      el.element.hasAttribute('data-right-action'),
    );
    const downloadIndex = rightControls.findIndex((el) =>
      el.element.hasAttribute('data-download-release-link'),
    );
    const licenseIndex = rightControls.findIndex(
      (el) => el.attributes('aria-label') === '라이선스',
    );

    expect(actionIndex).toBe(0);
    expect(downloadIndex).toBeGreaterThan(actionIndex);
    expect(licenseIndex - downloadIndex).toBe(1);
  });

  it('hides download and license links when showUtilityLinks is false while keeping the web close button', () => {
    mockMatchMedia(false);
    const webWrapper = mount(EditorToolbar, {
      props: {
        filename: 'sample.pages',
        showOpen: false,
        showSave: false,
        showUtilityLinks: false,
      },
      slots: {
        right: '<button type="button" data-right-action>편집</button>',
      },
      global: {
        stubs: {
          RouterLink: RouterLinkStub,
        },
      },
    });

    expect(webWrapper.find('[data-download-release-link]').exists()).toBe(false);
    expect(webWrapper.find('[aria-label="라이선스"]').exists()).toBe(false);
    expect(webWrapper.find('[data-right-action]').exists()).toBe(true);
    expect(webWrapper.find('[data-win-action="browser-close"]').exists()).toBe(true);

    window.sejongDesktop = mockDesktopBridge();
    const desktopWrapper = mount(EditorToolbar, {
      props: {
        filename: 'sample.pages',
        showOpen: false,
        showSave: false,
        showUtilityLinks: false,
      },
      slots: {
        right: '<button type="button" data-right-action>편집</button>',
      },
      global: {
        stubs: {
          RouterLink: RouterLinkStub,
        },
      },
    });

    expect(desktopWrapper.find('[data-download-release-link]').exists()).toBe(false);
    expect(desktopWrapper.find('[aria-label="라이선스"]').exists()).toBe(false);
    expect(desktopWrapper.find('[data-right-action]').exists()).toBe(true);
    expect(desktopWrapper.find('[data-win-action]').exists()).toBe(false);
  });
});
