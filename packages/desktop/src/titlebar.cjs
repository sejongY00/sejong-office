/** Height of the integrated titlebar (must match the frontend DesktopTitleBar). */
const TITLEBAR_HEIGHT = 36;

const HEX_PATTERN = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** Normalize `#rgb` / `#rrggbb` / `#rrggbbaa` to lowercase 6 or 8 digit hex; otherwise return fallback. */
function normalizeHexColor(color, fallback) {
  if (typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (!HEX_PATTERN.test(trimmed)) return fallback;
  let hex = trimmed.slice(1).toLowerCase();
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((ch) => ch + ch)
      .join('');
  }
  return `#${hex}`;
}

/** BrowserWindow options for the native OS titlebar integrated into the web content. */
function buildNativeTitlebarWindowOptions({ platform, isDark }) {
  const options = {
    titleBarStyle: 'hidden',
    backgroundColor: isDark ? '#1f1f1f' : '#ffffff',
  };
  if (platform === 'darwin') {
    options.trafficLightPosition = { x: 12, y: 12 };
  } else {
    options.titleBarOverlay = {
      color: isDark ? '#1f1f1f' : '#ffffff',
      symbolColor: isDark ? '#f5f5f5' : '#242424',
      height: TITLEBAR_HEIGHT,
    };
  }
  return options;
}

/** Update the Windows titleBarOverlay colors. No-op on platforms/windows without support. */
function applyTitleBarOverlay(win, theme) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return false;
  if (typeof win.setTitleBarOverlay !== 'function') return false;
  const color = normalizeHexColor(theme?.color, '#ffffff');
  const symbolColor = normalizeHexColor(theme?.symbolColor, '#242424');
  try {
    win.setTitleBarOverlay({ color, symbolColor, height: TITLEBAR_HEIGHT });
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  TITLEBAR_HEIGHT,
  normalizeHexColor,
  buildNativeTitlebarWindowOptions,
  applyTitleBarOverlay,
};
