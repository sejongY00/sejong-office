import {
  computed,
  effectScope,
  type EffectScope,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from 'vue';
import type { DocumentSaveStatus } from '@/composables/usePageTitle';

export const DESKTOP_TITLEBAR_HEIGHT = 36;

export interface TitleBarTheme {
  backgroundColor: string;
  color: string;
  isLight: boolean;
  borderBottom?: boolean;
}

export interface TitleBarThemeOverride {
  backgroundColor: string;
  color?: string;
}

export interface TitleBarQuickActions {
  showSave?: boolean;
  saving?: boolean;
  onSave?: () => void;
  showUndoRedo?: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

export interface DesktopTitleBarOptions {
  title?: string;
  saveStatus?: DocumentSaveStatus;
  showHome?: boolean;
  isHome?: boolean;
  onHome?: () => void;
  quickActions?: TitleBarQuickActions;
  /** File name (or extension) used to pick the Office-style base color. */
  themeFilename?: string;
  /** Live header color reported by an embedded editor; wins over the file-type color. */
  themeOverride?: TitleBarThemeOverride | null;
}

const EXTENSION_THEMES: { extensions: string[]; backgroundColor: string }[] = [
  { extensions: ['xlsx', 'xltx', 'xls', 'ods', 'csv'], backgroundColor: '#3a8056' },
  { extensions: ['docx', 'dotx', 'doc', 'odt', 'rtf', 'txt'], backgroundColor: '#446995' },
  { extensions: ['pptx', 'potx', 'ppt', 'odp'], backgroundColor: '#b75b44' },
  { extensions: ['pdf'], backgroundColor: '#aa5252' },
];
const HWP_EXTENSIONS = ['hwp', 'hwpx'];

function extensionOf(filename?: string | null): string {
  const name = (filename ?? '').trim().toLowerCase();
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1) : '';
}

/** Titlebar colors for a document: Excel green, Word blue, PowerPoint orange, PDF red, HWP/default neutral. */
export function resolveDocumentTitleBarTheme(
  filename: string | null | undefined,
  isDark: boolean,
): TitleBarTheme {
  const ext = extensionOf(filename);
  const colored = EXTENSION_THEMES.find((entry) => entry.extensions.includes(ext));
  if (colored) {
    return { backgroundColor: colored.backgroundColor, color: '#ffffff', isLight: false };
  }
  if (HWP_EXTENSIONS.includes(ext)) {
    return isDark
      ? { backgroundColor: '#1f1f1f', color: '#f5f5f5', isLight: false, borderBottom: true }
      : { backgroundColor: '#f5f6f8', color: '#1f2937', isLight: true, borderBottom: true };
  }
  return isDark
    ? { backgroundColor: '#1f1f1f', color: '#f5f5f5', isLight: false, borderBottom: true }
    : { backgroundColor: '#ffffff', color: '#242424', isLight: true, borderBottom: true };
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
}

/**
 * Convert `rgb()/rgba()/#rrggbb/#rgb` (as returned by getComputedStyle) to `#rrggbb`.
 * Returns null for unparsable or fully transparent colors.
 */
export function cssColorToHex(cssColor: string | null | undefined): string | null {
  if (typeof cssColor !== 'string') return null;
  const value = cssColor.trim().toLowerCase();
  if (!value) return null;

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value);
  if (hex) {
    let digits = hex[1];
    if (digits.length === 3) digits = digits.replace(/./g, (ch) => ch + ch);
    if (digits.length === 8) {
      if (digits.slice(6) === '00') return null;
      digits = digits.slice(0, 6);
    }
    return `#${digits}`;
  }

  const rgb = /^rgba?\(\s*([^)]+)\)$/.exec(value);
  if (!rgb) return null;
  const parts = rgb[1].split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channels = parts.slice(0, 3).map((part) =>
    part.endsWith('%') ? (Number.parseFloat(part) / 100) * 255 : Number.parseFloat(part),
  );
  if (channels.some((n) => Number.isNaN(n))) return null;
  if (parts.length >= 4) {
    const alpha = parts[3].endsWith('%')
      ? Number.parseFloat(parts[3]) / 100
      : Number.parseFloat(parts[3]);
    if (!Number.isNaN(alpha) && alpha <= 0) return null;
  }
  return `#${channels.map(toHexByte).join('')}`;
}

/** True when the color is perceptually light (relative luminance > 0.5). */
export function isLightHexColor(hex: string): boolean {
  const match = /^#([0-9a-f]{6})/i.exec(hex.trim());
  if (!match) return false;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = Number.parseInt(match[1].slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5;
}

/** Merge a live iframe header color onto a base theme. Unusable overrides leave the base untouched. */
export function applyThemeOverride(
  base: TitleBarTheme,
  override: TitleBarThemeOverride | null | undefined,
): TitleBarTheme {
  const backgroundColor = cssColorToHex(override?.backgroundColor);
  if (!backgroundColor) return base;
  const isLight = isLightHexColor(backgroundColor);
  const color = cssColorToHex(override?.color) ?? (isLight ? '#242424' : '#ffffff');
  return { backgroundColor, color, isLight, borderBottom: isLight };
}

interface TitleBarEntry {
  id: number;
  priority: number;
  enabled?: () => boolean;
  getOptions: () => DesktopTitleBarOptions;
}

function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.sejongDesktop);
}

const entries = shallowRef<TitleBarEntry[]>([]);
const isDark = ref(false);
const isFullScreen = ref(false);
const isMac = ref(false);
let nextEntryId = 1;
let runtimeScope: EffectScope | null = null;
let stopRuntimeListeners: Array<() => void> = [];

const activeOptions = computed<DesktopTitleBarOptions>(() => {
  let winner: TitleBarEntry | undefined;
  for (const entry of entries.value) {
    if (entry.enabled && !entry.enabled()) continue;
    if (!winner || entry.priority >= winner.priority) winner = entry;
  }
  return winner?.getOptions() ?? {};
});

const theme = computed<TitleBarTheme>(() => {
  const options = activeOptions.value;
  const base = resolveDocumentTitleBarTheme(options.themeFilename, isDark.value);
  return applyThemeOverride(base, options.themeOverride);
});

/** Reactive global titlebar state consumed by DesktopTitleBar.vue. */
export function useDesktopTitleBarState() {
  startDesktopTitleBarRuntime();
  const options = activeOptions;
  return {
    title: computed(() => options.value.title ?? ''),
    saveStatus: computed<DocumentSaveStatus>(() => options.value.saveStatus ?? 'pristine'),
    showHome: computed(() => options.value.showHome ?? !options.value.isHome),
    isHome: computed(() => Boolean(options.value.isHome)),
    onHome: computed(() => options.value.onHome),
    quickActions: computed<TitleBarQuickActions>(() => options.value.quickActions ?? {}),
    theme,
    themeOverride: computed(() => options.value.themeOverride ?? null),
    isFullScreen,
    isMac,
    isDark,
  };
}

/**
 * Starts the one-time desktop runtime: root class for the layout offset, system dark-mode
 * tracking, fullscreen tracking and the native overlay color sync. Safe to call repeatedly.
 */
export function startDesktopTitleBarRuntime(): void {
  if (runtimeScope || !isDesktopApp()) return;
  const bridge = window.sejongDesktop;
  runtimeScope = effectScope(true);

  document.documentElement.classList.add('is-desktop');
  isMac.value = bridge?.platform === 'darwin';

  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (media) {
    isDark.value = media.matches;
    const onChange = (event: MediaQueryListEvent) => {
      isDark.value = event.matches;
    };
    media.addEventListener?.('change', onChange);
    stopRuntimeListeners.push(() => media.removeEventListener?.('change', onChange));
  }

  void bridge?.isWindowFullScreen?.()
    .then((value) => {
      isFullScreen.value = Boolean(value);
    })
    .catch(() => undefined);
  const stopFullScreen = bridge?.onWindowFullScreenChange?.((value) => {
    isFullScreen.value = Boolean(value);
  });
  if (stopFullScreen) stopRuntimeListeners.push(stopFullScreen);

  runtimeScope.run(() => {
    let lastKey = '';
    watch(
      theme,
      (next) => {
        if (isMac.value) return;
        const symbolColor = next.color;
        const key = `${next.backgroundColor}|${symbolColor}`;
        if (key === lastKey) return;
        lastKey = key;
        void bridge?.setTitleBarTheme?.({
          color: next.backgroundColor,
          symbolColor,
          height: DESKTOP_TITLEBAR_HEIGHT,
        });
      },
      { immediate: true },
    );
  });
}

/**
 * Register the titlebar content for the current view. The most recently registered entry with the
 * highest priority wins; entries drop out on deactivate/unmount and come back on activate, so
 * KeepAlive views restore their titlebar. No-op in the web browser build.
 */
export function useDesktopTitleBar(
  getOptions: () => DesktopTitleBarOptions,
  { priority = 0, enabled }: { priority?: number; enabled?: () => boolean } = {},
) {
  if (!isDesktopApp()) return;
  startDesktopTitleBarRuntime();

  const entry: TitleBarEntry = { id: nextEntryId++, priority, enabled, getOptions };
  const register = () => {
    if (!entries.value.includes(entry)) entries.value = [...entries.value, entry];
  };
  const unregister = () => {
    entries.value = entries.value.filter((item) => item !== entry);
  };

  register();
  if (getCurrentInstance()) {
    onMounted(register);
    onActivated(() => {
      // Re-append so the reactivated view becomes the most recent entry.
      unregister();
      register();
    });
    onDeactivated(unregister);
    onUnmounted(unregister);
  }
  return unregister;
}

/** Test helper: reset module state between tests. */
export function resetDesktopTitleBarForTests() {
  runtimeScope?.stop();
  runtimeScope = null;
  for (const stop of stopRuntimeListeners) stop();
  stopRuntimeListeners = [];
  document.documentElement.classList.remove('is-desktop');
  entries.value = [];
  isFullScreen.value = false;
  isDark.value = false;
  isMac.value = false;
}
