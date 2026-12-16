/**
 * Close only the window that asked for it. Marks that window's state so its
 * `will-prevent-unload` guard is bypassed; other windows keep their guard.
 * The app quits on its own via `window-all-closed` once the last window is gone.
 */
function requestSingleWindowClose({ senderWin, senderId, windowStates }) {
  if (!senderWin || senderWin.isDestroyed()) return false;
  const state = windowStates.get(senderId);
  if (state) state.confirmedClose = true;
  senderWin.close();
  return true;
}

/** Allow unload without the unsaved-changes dialog only for app-wide exit or an already-confirmed window. */
function shouldBypassUnloadGuard({ confirmedAppExit, state }) {
  return Boolean(confirmedAppExit || state?.confirmedClose);
}

/**
 * Handles the `close` event raised by OS-native close (red traffic light, Windows X, Cmd+W, Alt+F4).
 * Runs the async unsaved-changes check, then closes only this window through requestSingleWindowClose.
 * Returns a promise so tests can await the whole flow; Electron ignores it.
 */
async function handleNativeWindowClose({
  event,
  win,
  wcId,
  windowStates,
  confirmedAppExit,
  queryUnsaved,
  confirmDiscard,
  logger,
}) {
  const state = windowStates.get(wcId);
  if (!state) return 'bypass';
  if (shouldBypassUnloadGuard({ confirmedAppExit, state })) return 'bypass';
  event.preventDefault();
  if (state.checkingClose) return 'busy';
  state.checkingClose = true;

  let outcome = 'cancelled';
  try {
    const dirty = await queryUnsaved(win);
    if (!win || win.isDestroyed()) {
      outcome = 'destroyed';
      return outcome;
    }
    let allowed = true;
    if (dirty) allowed = await confirmDiscard(win);
    logger?.log?.('info', 'native-window-close', { windowId: win.id, dirty, allowed });
    if (!allowed) return outcome;
    outcome = 'closed';
    requestSingleWindowClose({ senderWin: win, senderId: wcId, windowStates });
    return outcome;
  } catch (err) {
    logger?.log?.('error', 'native-window-close', { windowId: win?.id, error: err });
    return 'error';
  } finally {
    // Reset unless the window is closing (state then disappears with 'closed').
    if (outcome !== 'closed') state.checkingClose = false;
  }
}

/**
 * Handles Electron's `before-quit` (e.g. macOS Cmd+Q or Quit menu) across all open windows.
 * Prevents the initial quit so async unsaved-changes checks can run for every window; once all
 * windows are clean or confirmed, marks app-wide exit confirmed and re-triggers quitApp() so each
 * window's close/unload guard passes straight through.
 */
async function handleAppBeforeQuit({
  event,
  isConfirmedAppExit,
  isCheckingAppQuit,
  setCheckingAppQuit,
  setConfirmedAppExit,
  getWindows,
  queryUnsaved,
  confirmDiscard,
  quitApp,
  logger,
}) {
  if (isConfirmedAppExit()) return 'bypass';
  event.preventDefault();
  if (isCheckingAppQuit()) return 'busy';
  setCheckingAppQuit(true);

  try {
    const windows = getWindows();
    for (const win of windows) {
      if (!win || win.isDestroyed()) continue;
      const dirty = await queryUnsaved(win);
      if (!dirty) continue;
      if (!win || win.isDestroyed()) continue;
      const allowed = await confirmDiscard(win);
      logger?.log?.('info', 'app-before-quit-window', {
        windowId: win.id,
        dirty,
        allowed,
      });
      if (!allowed) return 'cancelled';
    }
    setConfirmedAppExit(true);
    logger?.log?.('info', 'app-before-quit', { outcome: 'quit', windowsCount: windows.length });
    quitApp();
    return 'quit';
  } catch (err) {
    logger?.log?.('error', 'app-before-quit', { error: err });
    return 'error';
  } finally {
    setCheckingAppQuit(false);
  }
}

module.exports = {
  handleAppBeforeQuit,
  handleNativeWindowClose,
  requestSingleWindowClose,
  shouldBypassUnloadGuard,
};
