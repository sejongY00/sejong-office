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

module.exports = {
  requestSingleWindowClose,
  shouldBypassUnloadGuard,
};
