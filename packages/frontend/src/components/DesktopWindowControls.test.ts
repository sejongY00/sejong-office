import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DesktopWindowControls from './DesktopWindowControls.vue';

describe('DesktopWindowControls', () => {
  afterEach(() => {
    delete window.sejongDesktop;
  });

  it('renders single 닫기 icon button in browser mode and emits home on click', async () => {
    const wrapper = mount(DesktopWindowControls);
    const buttons = wrapper.findAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].attributes('aria-label')).toBe('닫기');
    expect(buttons[0].find('svg').exists()).toBe(true);

    await buttons[0].trigger('click');
    expect(wrapper.emitted('home')).toHaveLength(1);
  });

  it('renders no duplicate window buttons in desktop mode (native buttons + integrated titlebar own them)', () => {
    window.sejongDesktop = {
      isDesktop: true,
      consumeLaunchFiles: vi.fn(async () => []),
      onOpenFiles: vi.fn(() => () => {}),
      readFile: vi.fn(),
      statFile: vi.fn(),
      writeFile: vi.fn(),
      minimizeWindow: vi.fn(),
      toggleMaximizeWindow: vi.fn(),
      closeApp: vi.fn(),
    };

    const wrapper = mount(DesktopWindowControls);
    expect(wrapper.findAll('button')).toHaveLength(0);
    expect(wrapper.find('.win-controls').exists()).toBe(false);
    expect(wrapper.find('[data-win-action]').exists()).toBe(false);
  });

  it('keeps the single browser close button in web mode even when showHome is passed', async () => {
    const wrapper = mount(DesktopWindowControls, { props: { showHome: false } });
    const buttons = wrapper.findAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].attributes('data-win-action')).toBe('browser-close');
    await buttons[0].trigger('click');
    expect(wrapper.emitted('home')).toHaveLength(1);
  });

  it('renders nothing in web mode when showBrowserClose is false', () => {
    const wrapper = mount(DesktopWindowControls, { props: { showBrowserClose: false } });
    expect(wrapper.findAll('button')).toHaveLength(0);
  });
});
