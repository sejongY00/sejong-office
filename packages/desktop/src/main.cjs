const { app, BrowserWindow, dialog, ipcMain, nativeTheme, net, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {
  createDesktopUpdater,
} = require('./autoUpdater.cjs');
const {
  extractFilePathsFromArgv,
  mimeTypeForPath,
  resolveDistAsset,
} = require('./fileArgs.cjs');
const {
  createAppLogger,
  writeFileAtomically,
} = require('./fileSafety.cjs');
const {
  readDocumentOrPackage,
} = require('./iworkPackage.cjs');
const {
  createOfflineAssetManager,
} = require('./offlineCache.cjs');
const {
  buildIframeWindowControlsScript,
} = require('./windowControlsInjector.cjs');
const {
  handleAppBeforeQuit,
  handleNativeWindowClose,
  requestSingleWindowClose,
  shouldBypassUnloadGuard,
} = require('./windowClose.cjs');
const {
  applyTitleBarOverlay,
  buildNativeTitlebarWindowOptions,
} = require('./titlebar.cjs');

const APP_ORIGIN = 'app://bundle';
const DIST_ROOT = path.resolve(__dirname, '../dist');

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

/** Pending files received before any window finishes mounting. */
const startupQueue = [];
/** Map<number (webContents.id), { pendingFiles: string[], ready: boolean, hasOpenedFile: boolean, confirmedClose: boolean, checkingClose: boolean }> */
const windowStates = new Map();
/** True when the renderer already confirmed unsaved changes and requested app exit. */
let confirmedAppExit = false;
/** True while `before-quit` is running async unsaved checks across open windows. */
let checkingAppQuit = false;
let unsavedRequestSeq = 0;
let appLogger = null;

function getLogger() {
  if (appLogger) return appLogger;
  try {
    appLogger = createAppLogger({ logDir: app.getPath('logs') });
    return appLogger;
  } catch {
    return { log: () => {} };
  }
}

process.on('uncaughtException', (err) => {
  getLogger().log('error', 'uncaughtException', { error: err });
});

function getUnsavedChangesDialogOptions(action = 'close') {
  if (action === 'leave') {
    return {
      type: 'question',
      buttons: ['취소', '저장하지 않고 나가기'],
      defaultId: 0,
      cancelId: 0,
      title: '저장하지 않은 변경 사항',
      message: '저장하지 않은 수정이 있습니다. 저장하지 않고 나갈까요?',
    };
  }
  if (action === 'quit') {
    return {
      type: 'question',
      buttons: ['취소', '저장하지 않고 종료'],
      defaultId: 0,
      cancelId: 0,
      title: '저장하지 않은 변경 사항',
      message: '저장하지 않은 수정이 있습니다. 저장하지 않고 앱을 종료할까요?',
    };
  }
  return {
    type: 'question',
    buttons: ['취소', '저장하지 않고 닫기'],
    defaultId: 0,
    cancelId: 0,
    title: '저장하지 않은 변경 사항',
    message: '저장하지 않은 수정이 있습니다. 저장하지 않고 닫을까요?',
  };
}

function queryWindowUnsavedChanges(win, timeoutMs = 1500) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    return Promise.resolve(false);
  }
  const requestId = `unsaved-${++unsavedRequestSeq}`;
  const senderId = win.webContents.id;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (dirty) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ipcMain.removeListener('sejong:unsaved-changes-reply', onReply);
      win.removeListener('closed', onClosed);
      resolve(Boolean(dirty));
    };
    const onReply = (event, replyId, dirty) => {
      if (replyId === requestId && event.sender.id === senderId) {
        finish(dirty);
      }
    };
    const onClosed = () => finish(false);
    const timer = setTimeout(() => finish(false), timeoutMs);

    ipcMain.on('sejong:unsaved-changes-reply', onReply);
    win.once('closed', onClosed);
    try {
      win.webContents.send('sejong:check-unsaved-changes', requestId);
    } catch {
      finish(false);
    }
  });
}

async function focusAndConfirmWindow(win, dialogOptions) {
  if (win.isMinimized()) win.restore();
  win.focus();
  const { response } = await dialog.showMessageBox(win, dialogOptions);
  return response === 1;
}

async function confirmQuitForUpdate() {
  let dirtyWindow = null;
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    if (await queryWindowUnsavedChanges(win)) {
      dirtyWindow = win;
      break;
    }
  }
  if (!dirtyWindow) return true;

  return focusAndConfirmWindow(dirtyWindow, {
    type: 'question',
    buttons: ['취소', '저장하지 않고 종료'],
    defaultId: 0,
    cancelId: 0,
    title: '저장하지 않은 변경 사항',
    message: '저장하지 않은 수정이 있습니다. 저장하지 않고 앱을 종료한 뒤 업데이트를 진행할까요?',
  });
}

// macOS Finder passes files via open-file event (can fire before app is ready)
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (!filePath) return;
  const resolved = path.resolve(filePath);
  getLogger().log('info', 'open-file', {
    path: resolved,
    appReady: app.isReady(),
  });
  if (!app.isReady()) {
    if (!startupQueue.includes(resolved)) startupQueue.push(resolved);
    return;
  }
  dispatchFileToWindow(resolved);
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  confirmedAppExit = true;
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const files = extractFilePathsFromArgv(argv, workingDirectory || process.cwd(), __filename);
    getLogger().log('info', 'second-instance', {
      filesCount: files.length,
      files,
    });
    if (files.length > 0) {
      for (const file of files) {
        dispatchFileToWindow(file);
      }
    } else {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
      } else {
        createAppWindow();
      }
    }
  });
}

function createAppWindow(initialFiles = []) {
  const iconPngPath = path.join(DIST_ROOT, 'icons/icon-512.png');
  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 800,
    minHeight: 560,
    title: 'Sejong Office',
    icon: fs.existsSync(iconPngPath) ? iconPngPath : undefined,
    ...buildNativeTitlebarWindowOptions({
      platform: process.platform,
      isDark: nativeTheme.shouldUseDarkColors,
    }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const wcId = win.webContents.id;
  windowStates.set(wcId, {
    pendingFiles: [...initialFiles],
    ready: false,
    hasOpenedFile: initialFiles.length > 0,
    confirmedClose: false,
    checkingClose: false,
  });

  const notifyMaxState = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('sejong:window-maximized-changed', win.isMaximized());
    }
  };
  win.on('maximize', notifyMaxState);
  win.on('unmaximize', notifyMaxState);
  const notifyFullScreenState = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('sejong:window-fullscreen-changed', win.isFullScreen());
    }
  };
  win.on('enter-full-screen', notifyMaxState);
  win.on('leave-full-screen', notifyMaxState);
  win.on('enter-full-screen', notifyFullScreenState);
  win.on('leave-full-screen', notifyFullScreenState);

  // Inject titlebar integration (header theme sync, undo/redo bridge) into embedded OnlyOffice and RHWP iframes
  const iframeScript = buildIframeWindowControlsScript();
  win.webContents.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
    if (isMainFrame) return;
    try {
      const { webFrameMain } = require('electron');
      const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
      if (frame) {
        void frame.executeJavaScript(iframeScript).catch(() => {});
      }
    } catch {
      // Ignore frame lookup errors on destroyed frames
    }
  });

  win.on('closed', () => {
    windowStates.delete(wcId);
  });

  // OS-native close (red traffic light, Windows X, Cmd+W, Alt+F4): ask the renderer (after OnlyOffice/RHWP
  // dirty refresh) and close only this window. Replaces the old frameless custom close button flow.
  win.on('close', (event) => {
    void handleNativeWindowClose({
      event,
      win,
      wcId,
      windowStates,
      confirmedAppExit,
      queryUnsaved: queryWindowUnsavedChanges,
      confirmDiscard: (target) =>
        focusAndConfirmWindow(target, getUnsavedChangesDialogOptions('close')),
      logger: getLogger(),
    });
  });

  // Fallback guard for unload paths that bypass the 'close' event (e.g. app quit)
  win.webContents.on('will-prevent-unload', (event) => {
    const state = windowStates.get(wcId);
    if (shouldBypassUnloadGuard({ confirmedAppExit, state })) {
      getLogger().log('info', 'will-prevent-unload', {
        windowId: win.id,
        confirmedAppExit,
        confirmedClose: Boolean(state?.confirmedClose),
        allowUnload: true,
      });
      event.preventDefault();
      return;
    }
    const choice = dialog.showMessageBoxSync(win, getUnsavedChangesDialogOptions('close'));
    const allowUnload = choice === 1;
    getLogger().log('info', 'will-prevent-unload', {
      windowId: win.id,
      confirmedAppExit: false,
      confirmedClose: false,
      choice,
      allowUnload,
    });
    if (allowUnload) {
      event.preventDefault();
    }
  });

  win.webContents.on('render-process-gone', (_event, details) => {
    getLogger().log('error', 'render-process-gone', {
      windowId: win.id,
      reason: details?.reason,
      exitCode: details?.exitCode,
    });
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  const startUrl = initialFiles.length > 0 ? `${APP_ORIGIN}/?launch=1` : `${APP_ORIGIN}/`;
  void win.loadURL(startUrl);
  return win;
}

/**
 * Send a launched file to an idle home window if one exists, otherwise open a new window
 * (matching the PWA's `multiple-clients` / `navigate-new` behavior).
 */
function dispatchFileToWindow(filePath) {
  for (const win of BrowserWindow.getAllWindows()) {
    const state = windowStates.get(win.webContents.id);
    if (state && !state.hasOpenedFile) {
      state.hasOpenedFile = true;
      if (state.ready) {
        win.webContents.send('sejong:open-files', [filePath]);
      } else {
        state.pendingFiles.push(filePath);
      }
      if (win.isMinimized()) win.restore();
      win.focus();
      return;
    }
  }
  createAppWindow([filePath]);
}

function registerIpcHandlers(updater) {
  ipcMain.handle('sejong:update-get-state', () => updater.getState());
  ipcMain.handle('sejong:update-check', () => updater.checkForUpdates({ silent: false }));
  ipcMain.handle('sejong:update-download', () => updater.downloadUpdate());
  ipcMain.handle('sejong:update-install', () => updater.installUpdate());

  ipcMain.handle('sejong:consume-launch-files', (event) => {
    const state = windowStates.get(event.sender.id);
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    if (!state) {
      getLogger().log('info', 'consume-launch-files', {
        windowId: senderWin?.id,
        filesCount: 0,
        files: [],
      });
      return [];
    }
    state.ready = true;
    const files = [...state.pendingFiles];
    state.pendingFiles.length = 0;
    getLogger().log('info', 'consume-launch-files', {
      windowId: senderWin?.id,
      filesCount: files.length,
      files,
    });
    return files;
  });

  ipcMain.handle('sejong:read-file', async (_event, filePath) => {
    const resolved = path.resolve(String(filePath));
    try {
      const result = await readDocumentOrPackage(resolved);
      getLogger().log('info', 'sejong:read-file', {
        status: 'success',
        path: resolved,
        bytes: result.bytes.byteLength,
      });
      return result;
    } catch (err) {
      getLogger().log('error', 'sejong:read-file', {
        status: 'error',
        path: resolved,
        error: err,
      });
      throw err;
    }
  });

  ipcMain.handle('sejong:stat-file', async (_event, filePath) => {
    const resolved = path.resolve(String(filePath));
    const stat = await fsp.stat(resolved);
    return {
      lastModified: Math.floor(stat.mtimeMs),
    };
  });

  ipcMain.handle('sejong:write-file', async (_event, filePath, data) => {
    const resolved = path.resolve(String(filePath));
    const startedAt = Date.now();
    const inputBytes =
      data && typeof data.byteLength === 'number' ? data.byteLength : undefined;
    try {
      const result = await writeFileAtomically(resolved, data);
      getLogger().log('info', 'sejong:write-file', {
        status: 'success',
        path: resolved,
        bytes: result.bytes,
        durationMs: Date.now() - startedAt,
      });
      return {
        lastModified: result.lastModified,
      };
    } catch (err) {
      const status = err && err.code === 'EINVALIDPAYLOAD' ? 'rejected' : 'error';
      getLogger().log(status === 'rejected' ? 'warn' : 'error', 'sejong:write-file', {
        status,
        path: resolved,
        bytes: inputBytes,
        durationMs: Date.now() - startedAt,
        error: err,
      });
      throw err;
    }
  });

  ipcMain.handle('sejong:window-minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.minimize();
  });

  ipcMain.handle('sejong:window-toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    if (win.isFullScreen()) {
      win.setFullScreen(false);
      return false;
    }
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  ipcMain.handle('sejong:window-is-fullscreen', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && win.isFullScreen());
  });

  ipcMain.handle('sejong:window-set-titlebar-theme', (event, theme) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return applyTitleBarOverlay(win, theme);
  });

  ipcMain.handle('sejong:window-is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && (win.isMaximized() || win.isFullScreen()));
  });

  // Closes only the requesting window. The unsaved-changes guard in the renderer has already run;
  // the last window closing quits the app through `window-all-closed`.
  ipcMain.handle('sejong:window-close', (event) => {
    const senderWin = BrowserWindow.fromWebContents(event.sender);
    const senderWindowId = senderWin && !senderWin.isDestroyed() ? senderWin.id : undefined;
    // close() is async, so count before calling it and leave the closing window out.
    const remainingWindows = BrowserWindow.getAllWindows().filter(
      (w) => !w.isDestroyed() && w.id !== senderWindowId,
    ).length;
    const closed = requestSingleWindowClose({
      senderWin,
      senderId: event.sender.id,
      windowStates,
    });
    getLogger().log('info', 'sejong:window-close', {
      status: closed ? 'close' : 'skipped',
      senderWindowId,
      remainingWindows,
    });
    return closed;
  });

  ipcMain.handle('sejong:confirm-unsaved-changes', async (event, action = 'leave') => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const normalizedAction = action === 'close' ? 'close' : 'leave';
    const options = getUnsavedChangesDialogOptions(normalizedAction);
    const { response } =
      win && !win.isDestroyed()
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options);
    const confirmed = response === 1;
    getLogger().log('info', 'sejong:confirm-unsaved-changes', {
      windowId: win?.id,
      action: normalizedAction,
      confirmed,
    });
    return confirmed;
  });
}

app.whenReady().then(async () => {
  const cliFiles = extractFilePathsFromArgv(process.argv, process.cwd(), __filename);
  getLogger().log('info', 'app-startup', {
    version: app.getVersion(),
    isPackaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    cliFilesCount: cliFiles.length,
    startupQueueCount: startupQueue.length,
  });

  try {
    await session.defaultSession.clearStorageData({ storages: ['serviceworkers'] });
  } catch {
    // Ignore storage cleanup errors
  }

  const dockIconPath = path.join(DIST_ROOT, 'icons/icon-512.png');
  if (process.platform === 'darwin' && app.dock && fs.existsSync(dockIconPath)) {
    try {
      app.dock.setIcon(dockIconPath);
    } catch {
      // Ignore dock icon errors
    }
  }

  protocol.handle('app', async (request) => {
    const assetPath = resolveDistAsset(DIST_ROOT, request.url);
    if (!assetPath) {
      return new Response('Not Found', { status: 404 });
    }
    const body = fs.readFileSync(assetPath);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': mimeTypeForPath(assetPath),
        'access-control-allow-origin': '*',
      },
    });
  });

  // Intercept remote office/HWP/diagram editor assets so bundled Korean fonts, patched AllFonts.js,
  // and persistent disk cache make the app work 100% offline.
  const offlineManager = createOfflineAssetManager({
    distRoot: DIST_ROOT,
    cacheDir: path.join(app.getPath('userData'), 'offline-cache'),
    netFetch: (req) => net.fetch(req, { bypassCustomProtocolHandlers: true }),
  });

  const OFFLINE_CACHED_HOSTS = new Set([
    'editor.sejong.dev',
    'sejongy00.github.io',
    'cdn.jsdelivr.net',
  ]);

  protocol.handle('https', async (request) => {
    try {
      const u = new URL(request.url);
      if (OFFLINE_CACHED_HOSTS.has(u.hostname)) {
        return await offlineManager.handleEditorRequest(request);
      }
    } catch {
      // Fall back to direct network fetch
    }
    return net.fetch(request, { bypassCustomProtocolHandlers: true });
  });

  setTimeout(() => {
    void offlineManager.warmOfflineEditorsInBackground();
  }, 2500);

  let electronAutoUpdater = null;
  try {
    ({ autoUpdater: electronAutoUpdater } = require('electron-updater'));
  } catch {
    // electron-updater optional fallback
  }

  const updater = createDesktopUpdater({
    app,
    BrowserWindow,
    net,
    shell,
    autoUpdater: electronAutoUpdater,
    confirmBeforeQuitForUpdate: confirmQuitForUpdate,
    onBeforeQuitForUpdate: () => {
      confirmedAppExit = true;
    },
  });

  registerIpcHandlers(updater);

  if (app.isPackaged) {
    setTimeout(() => {
      void updater.checkForUpdates({ silent: true });
    }, 5000);
  }

  for (const file of cliFiles) {
    if (!startupQueue.includes(file)) startupQueue.push(file);
  }

  if (startupQueue.length === 0) {
    createAppWindow();
  } else {
    const initial = startupQueue.splice(0, startupQueue.length);
    for (const filePath of initial) {
      createAppWindow([filePath]);
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createAppWindow();
    }
  });
});

app.on('before-quit', (event) => {
  void handleAppBeforeQuit({
    event,
    isConfirmedAppExit: () => confirmedAppExit,
    isCheckingAppQuit: () => checkingAppQuit,
    setCheckingAppQuit: (next) => {
      checkingAppQuit = Boolean(next);
    },
    setConfirmedAppExit: (next) => {
      confirmedAppExit = Boolean(next);
    },
    getWindows: () => BrowserWindow.getAllWindows(),
    queryUnsaved: queryWindowUnsavedChanges,
    confirmDiscard: (target) =>
      focusAndConfirmWindow(target, getUnsavedChangesDialogOptions('quit')),
    quitApp: () => app.quit(),
    logger: getLogger(),
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
