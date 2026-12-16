const MAX_FRAME_DEPTH = 10;

/**
 * Returns true if `source` is `frameWin` itself or a nested descendant frame inside `frameWin`.
 * Prevents cross-instance postMessage leakage between KeepAlive editor views.
 */
export function isEventFromFrame(
  source: MessageEventSource | null,
  frameWin: Window | null | undefined,
): boolean {
  if (!source || !frameWin) return false;
  let current: Window | null = source as Window;
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
    if (!current || current === window) return false;
    if (current === frameWin) return true;
    try {
      const parent: Window | null = current.parent;
      if (!parent || parent === current) return false;
      current = parent;
    } catch {
      return false;
    }
  }
  return false;
}
