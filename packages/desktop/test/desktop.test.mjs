import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildIcnsFromPngs,
  buildIcoFromPngs,
  generateDesktopIcons,
  readPngDimensions,
} from '../scripts/generate-desktop-icons.mjs';
import {
  copyRootLicenseDocs,
  stripDesktopUnusedFrontendAssets,
} from '../scripts/copy-web-dist.mjs';

const require = createRequire(import.meta.url);
const {
  extractFilePathsFromArgv,
  mimeTypeForPath,
  resolveDistAsset,
} = require('../src/fileArgs.cjs');
const {
  buildIframeWindowControlsScript,
} = require('../src/windowControlsInjector.cjs');
const {
  applyTitleBarOverlay,
  buildNativeTitlebarWindowOptions,
  normalizeHexColor,
  TITLEBAR_HEIGHT,
} = require('../src/titlebar.cjs');
const {
  handleAppBeforeQuit,
  handleNativeWindowClose,
  requestSingleWindowClose,
  shouldBypassUnloadGuard,
} = require('../src/windowClose.cjs');
const {
  decodeSelectionBin,
  encodeSelectionBin,
  padFontThumbnailSpriteBin,
  patchAllFontsSource,
} = require('../src/koreanFontsPatch.cjs');
const {
  createOfflineAssetManager,
  patchOfficeFontNeedStylesClamp,
  patchRhwpOriginCheck,
  resolveBundledOfficeAsset,
  transformOfficePayload,
} = require('../src/offlineCache.cjs');
const {
  compareSemver,
  createDesktopUpdater,
  selectReleaseAsset,
} = require('../src/autoUpdater.cjs');
const {
  createAppLogger,
  isZipContainerExt,
  validateFileWritePayload,
  writeFileAtomically,
} = require('../src/fileSafety.cjs');
const {
  isIworkPackagePath,
  packDirectoryToZip,
  readDocumentOrPackage,
} = require('../src/iworkPackage.cjs');
const { enrichMacInfoPlist } = require('../scripts/after-pack.cjs');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const frontendPublic = path.resolve(desktopRoot, '../frontend/public');

test('generateDesktopIcons builds valid multi-resolution .ico and .icns files for app and all 6 file types', async () => {
  const tmpOut = mkdtempSync(path.join(os.tmpdir(), 'sejong-icons-'));
  try {
    await generateDesktopIcons(path.join(frontendPublic, 'icons'), tmpOut);

    const expectedBaseNames = [
      'icon',
      'file-word',
      'file-excel',
      'file-csv',
      'file-powerpoint',
      'file-pdf',
      'file-hwp',
    ];

    for (const name of expectedBaseNames) {
      const icoPath = path.join(tmpOut, `${name}.ico`);
      const icnsPath = path.join(tmpOut, `${name}.icns`);
      assert.equal(existsSync(icoPath), true, `Missing ${name}.ico`);
      assert.equal(existsSync(icnsPath), true, `Missing ${name}.icns`);

      const icoBytes = readFileSync(icoPath);
      assert.equal(icoBytes.readUInt16LE(0), 0);
      assert.equal(icoBytes.readUInt16LE(2), 1);
      assert.ok(icoBytes.readUInt16LE(4) >= 7, `${name}.ico should contain multiple sizes`);

      const icnsBytes = readFileSync(icnsPath);
      assert.equal(icnsBytes.subarray(0, 4).toString('ascii'), 'icns');
      assert.equal(icnsBytes.readUInt32BE(4), icnsBytes.byteLength);
      const chunkTypes = [];
      let off = 8;
      while (off + 8 <= icnsBytes.byteLength) {
        chunkTypes.push(icnsBytes.subarray(off, off + 4).toString('ascii'));
        off += icnsBytes.readUInt32BE(off + 4);
      }
      assert.equal(chunkTypes.includes('icp4'), false, `${name}.icns must not contain raw-PNG icp4`);
      assert.equal(chunkTypes.includes('icp5'), false, `${name}.icns must not contain raw-PNG icp5`);
      assert.ok(chunkTypes.includes('ic11'), `${name}.icns missing 32px ic11`);
      assert.ok(chunkTypes.includes('ic12'), `${name}.icns missing 64px ic12`);
      assert.ok(chunkTypes.includes('ic08'), `${name}.icns missing 256px ic08`);
      assert.ok(chunkTypes.includes('ic09'), `${name}.icns missing 512px ic09`);
      if (process.platform === 'darwin') {
        assert.ok(chunkTypes.includes('ic04'), `${name}.icns missing native 16px ic04`);
        assert.ok(chunkTypes.includes('ic05'), `${name}.icns missing native 32px ic05`);
      }
    }
  } finally {
    rmSync(tmpOut, { recursive: true, force: true });
  }
});

test('enrichMacInfoPlist adds LSItemContentTypes and HWP UTIs for Finder icons', () => {
  const enriched = enrichMacInfoPlist({
    CFBundleDocumentTypes: [
      { CFBundleTypeExtensions: ['csv'], CFBundleTypeIconFile: 'file-csv.icns' },
      { CFBundleTypeExtensions: ['docx'], CFBundleTypeIconFile: 'file-word.icns' },
      { CFBundleTypeExtensions: ['hwp', 'hwpx'], CFBundleTypeIconFile: 'file-hwp.icns' },
    ],
  });
  const csvDoc = enriched.CFBundleDocumentTypes[0];
  assert.deepEqual(csvDoc.LSItemContentTypes, ['public.comma-separated-values-text']);
  assert.equal(csvDoc.CFBundleTypeIconSystemGenerated, 0);
  assert.ok(
    enriched.CFBundleDocumentTypes[1].LSItemContentTypes.includes(
      'org.openxmlformats.wordprocessingml.document',
    ),
  );
  assert.ok(
    enriched.UTImportedTypeDeclarations.some((u) => u.UTTypeIdentifier === 'com.hancom.hwp'),
  );
  assert.ok(
    enriched.CFBundleDocumentTypes[1].LSItemContentTypes.includes(
      'com.apple.iwork.pages.sffpages',
    ),
  );
});

test('desktop package.json fileAssociations match manifest.webmanifest file_handlers', () => {
  const pkg = JSON.parse(readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
  const manifest = JSON.parse(
    readFileSync(path.join(frontendPublic, 'manifest.webmanifest'), 'utf8'),
  );

  const manifestExts = new Set();
  for (const handler of manifest.file_handlers ?? []) {
    for (const exts of Object.values(handler.accept)) {
      for (const ext of exts) {
        manifestExts.add(ext.replace(/^\./, '').toLowerCase());
      }
    }
  }

  const desktopExts = new Set();
  for (const assoc of pkg.build?.fileAssociations ?? []) {
    const list = Array.isArray(assoc.ext) ? assoc.ext : [assoc.ext];
    for (const ext of list) {
      desktopExts.add(String(ext).toLowerCase());
    }
    assert.match(assoc.icon, /^file-[a-z]+$/);
    const pngPath = path.join(frontendPublic, 'icons', `${assoc.icon}.png`);
    assert.equal(existsSync(pngPath), true, `Missing source PNG for ${assoc.icon}`);
    const dims = readPngDimensions(readFileSync(pngPath));
    assert.equal(dims.width, 256);
    assert.equal(dims.height, 256);
  }

  assert.deepEqual([...desktopExts].sort(), [...manifestExts].sort());
});

test('extractFilePathsFromArgv picks real document paths and skips flags or scripts', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'sejong-argv-'));
  try {
    const docPath = path.join(tmpDir, 'sample.docx');
    const hwpPath = path.join(tmpDir, '한글문서.hwpx');
    const scriptPath = path.join(tmpDir, 'main.cjs');
    writeFileSync(docPath, 'docx');
    writeFileSync(hwpPath, 'hwpx');
    writeFileSync(scriptPath, '// main');

    const extracted = extractFilePathsFromArgv(
      [
        '/Applications/Sejong Office.app/Contents/MacOS/Sejong Office',
        scriptPath,
        '--inspect=9229',
        '-psn_0_12345',
        docPath,
        hwpPath,
        docPath,
        path.join(tmpDir, 'nonexistent.xlsx'),
      ],
      tmpDir,
      scriptPath,
    );

    assert.deepEqual(extracted, [docPath, hwpPath]);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveDistAsset serves static files, SPA fallback routes, and blocks path traversal', () => {
  const tmpDist = mkdtempSync(path.join(os.tmpdir(), 'sejong-dist-'));
  try {
    const indexHtml = path.join(tmpDist, 'index.html');
    const iconSvg = path.join(tmpDist, 'icon.svg');
    writeFileSync(indexHtml, '<!doctype html>');
    writeFileSync(iconSvg, '<svg></svg>');

    assert.equal(resolveDistAsset(tmpDist, 'app://bundle/icon.svg'), iconSvg);
    assert.equal(resolveDistAsset(tmpDist, 'app://bundle/office?d=1'), indexHtml);
    assert.equal(resolveDistAsset(tmpDist, 'app://bundle/missing.png'), null);
    assert.equal(mimeTypeForPath(iconSvg), 'image/svg+xml');
    assert.equal(mimeTypeForPath('model.wasm'), 'application/wasm');
  } finally {
    rmSync(tmpDist, { recursive: true, force: true });
  }
});

test('buildIframeWindowControlsScript drops custom window buttons and 120Hz drag, keeps Korean fonts', () => {
  const script = buildIframeWindowControlsScript();
  for (const removed of [
    'createControlsBar',
    'installHeaderDrag',
    'sejong-win-btn',
    'sejong-win-controls',
    'drag-start',
    'drag-end',
    'sejong-desktop:window-control',
    "label: '닫기'",
  ]) {
    assert.equal(script.includes(removed), false, `Should not contain ${removed}`);
  }
  assert.ok(script.includes('ensureKoreanFontAliasesCss'));
  assert.ok(script.includes('NanumGothic-Regular.ttf'));
  assert.ok(script.includes('sejong-kr-font-aliases-style'));
  assert.doesNotThrow(() => new Function(script));
});

test('buildIframeWindowControlsScript hides RHWP duplicates but never #menu-bar, and reports header themes', () => {
  const script = buildIframeWindowControlsScript();
  assert.match(script, /#rhwp-embed-close-btn, #rhwp-embed-doc-title \{ display: none !important; \}/);
  assert.doesNotMatch(script, /#menu-bar\s*\{[^}]*display:\s*none/);
  assert.ok(script.includes('#menu-bar > #toolbox-basic-toggle { margin-left: auto !important; }'));
  assert.ok(script.includes("getElementById('menu-bar')"));
  assert.ok(script.includes("sendHeaderTheme('rhwp'"));
  assert.ok(script.includes("sendHeaderTheme('office'"));
  assert.ok(script.includes("'sejong-desktop:header-theme'"));
  assert.ok(script.includes('getComputedStyle'));
  assert.ok(script.includes('lastThemeKey'));
});

test('buildIframeWindowControlsScript hides OnlyOffice #app-title with display:none, adjusts #file-menu-panel, and bridges undo/redo', () => {
  const script = buildIframeWindowControlsScript();
  assert.ok(script.includes('#app-title { display: none !important; }'));
  assert.ok(script.includes('#file-menu-panel { top: 28px !important; }'));
  assert.ok(script.includes('#slot-btn-close { display: none !important; }'));
  assert.ok(script.includes("new Event('resize')"));
  assert.ok(script.includes('requestAnimationFrame'));
  assert.ok(script.includes('#toolbar .header'));
  assert.ok(script.includes('.header-background-color'));
  assert.ok(script.includes('#slot-btn-dt-undo button'));
  assert.ok(script.includes('#slot-btn-dt-redo button'));
  assert.ok(script.includes("'sejong-desktop:editor-action'"));
  assert.ok(script.includes("'sejong-desktop:editor-actions-state'"));
  assert.ok(script.includes('event.source !== window.parent'));
  assert.ok(script.includes('btn.click()'));
});

test('buildIframeWindowControlsScript undo/redo bridge clicks enabled buttons and reports state', () => {
  const posted = [];
  const messageHandlers = [];
  const makeBtn = (disabled) => ({
    disabled,
    clicks: 0,
    classList: { contains: () => false },
    parentElement: { classList: { contains: () => false } },
    click() {
      this.clicks += 1;
    },
  });
  const undoBtn = makeBtn(false);
  const redoBtn = makeBtn(true);
  const doc = {
    body: {},
    head: { appendChild() {} },
    documentElement: {},
    getElementById: (id) => (id === 'box-document-title' ? {ownerDocument: doc} : null),
    createElement: () => ({}),
    querySelector: (sel) =>
      sel === '#slot-btn-dt-undo button' ? undoBtn : sel === '#slot-btn-dt-redo button' ? redoBtn : null,
  };
  const parentWin = { postMessage() {} };
  const fakeWindow = {
    document: doc,
    parent: parentWin,
    frames: [],
    top: { postMessage: (m) => posted.push(m) },
    addEventListener: (type, fn) => type === 'message' && messageHandlers.push(fn),
    dispatchEvent() {},
    getComputedStyle: () => ({ backgroundColor: 'rgb(68, 105, 149)', color: 'rgb(255, 255, 255)' }),
  };
  doc.defaultView = fakeWindow;
  const script = buildIframeWindowControlsScript();
  new Function(
    'window',
    'document',
    'location',
    'MutationObserver',
    'Event',
    'setInterval',
    'setTimeout',
    'clearInterval',
    script,
  )(
    fakeWindow,
    doc,
    { pathname: '/' },
    class {
      observe() {}
    },
    class {},
    () => 1,
    () => 1,
    () => {},
  );

  assert.deepEqual(
    posted.find((m) => m.type === 'sejong-desktop:header-theme'),
    {
      type: 'sejong-desktop:header-theme',
      source: 'office',
      backgroundColor: 'rgb(68, 105, 149)',
      color: 'rgb(255, 255, 255)',
    },
  );
  assert.deepEqual(posted.find((m) => m.type === 'sejong-desktop:editor-actions-state'), {
    type: 'sejong-desktop:editor-actions-state',
    canUndo: true,
    canRedo: false,
  });

  const send = (data, source = parentWin) => messageHandlers.forEach((fn) => fn({ data, source }));
  send({ type: 'sejong-desktop:editor-action', action: 'undo' });
  send({ type: 'sejong-desktop:editor-action', action: 'redo' });
  send({ type: 'sejong-desktop:editor-action', action: 'undo' }, {});
  assert.equal(undoBtn.clicks, 1);
  assert.equal(redoBtn.clicks, 0);
});

test('buildIframeWindowControlsScript re-reports action state via MutationObserver on late-mounted redo button and disabled flips, and falls back across transparent colors', () => {
  const posted = [];
  const observers = [];
  let resizeCount = 0;
  let rafCallbacks = [];
  const makeBtn = (disabled) => ({
    disabled,
    classList: { contains: () => false },
    parentElement: { classList: { contains: () => false } },
    click() {},
  });
  const undoBtn = makeBtn(false);
  let redoBtn = null;
  const titleContainer = { ownerDocument: null, color: 'rgba(0, 0, 0, 0.0)' };
  const fallbackHeader = { ownerDocument: null, color: 'rgb(0 0 0 / 0%)' };
  const ribbonHeader = { ownerDocument: null, color: 'rgb(58, 128, 86)' };

  const doc = {
    body: {},
    head: { appendChild() {} },
    documentElement: {},
    getElementById: (id) => {
      if (id === 'app-title') return { ownerDocument: doc };
      if (id === 'box-document-title') return titleContainer;
      return null;
    },
    createElement: () => ({}),
    querySelector: (sel) => {
      if (sel === '#slot-btn-dt-undo button') return undoBtn;
      if (sel === '#slot-btn-dt-redo button') return redoBtn;
      if (sel === '#toolbar .header') return fallbackHeader;
      if (sel === '.header-background-color') return ribbonHeader;
      return null;
    },
  };
  titleContainer.ownerDocument = doc;
  fallbackHeader.ownerDocument = doc;
  ribbonHeader.ownerDocument = doc;

  const fakeWindow = {
    document: doc,
    parent: {},
    frames: [],
    top: { postMessage: (m) => posted.push(m) },
    addEventListener() {},
    dispatchEvent() {
      resizeCount += 1;
    },
    requestAnimationFrame(cb) {
      rafCallbacks.push(cb);
    },
    getComputedStyle: (el) => ({
      backgroundColor: el.color || 'rgb(0 0 0 / 0)',
      color: 'rgb(255, 255, 255)',
    }),
  };
  doc.defaultView = fakeWindow;

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      observers.push(this);
    }
    observe(target, opts) {
      this.targets.push({ target, opts });
    }
    disconnect() {}
    trigger() {
      this.cb();
    }
  }

  const script = buildIframeWindowControlsScript();
  new Function(
    'window',
    'document',
    'location',
    'MutationObserver',
    'Event',
    'setInterval',
    'setTimeout',
    'clearInterval',
    script,
  )(
    fakeWindow,
    doc,
    { pathname: '/' },
    FakeMutationObserver,
    class {},
    () => 1,
    () => 1,
    () => {},
  );

  // Transparent #box-document-title (rgba(..., 0.0)) and #toolbar .header (rgb(... / 0%)) are skipped;
  // falls back to .header-background-color.
  assert.deepEqual(
    posted.find((m) => m.type === 'sejong-desktop:header-theme'),
    {
      type: 'sejong-desktop:header-theme',
      source: 'office',
      backgroundColor: 'rgb(58, 128, 86)',
      color: 'rgb(255, 255, 255)',
    },
  );

  // Resize was dispatched immediately and scheduled via requestAnimationFrame.
  assert.equal(resizeCount, 1);
  assert.equal(rafCallbacks.length, 1);
  rafCallbacks.forEach((cb) => cb());
  assert.equal(resizeCount, 2);

  // Initial state: only undo exists and is enabled.
  const actionStates = () => posted.filter((m) => m.type === 'sejong-desktop:editor-actions-state');
  assert.deepEqual(actionStates(), [
    { type: 'sejong-desktop:editor-actions-state', canUndo: true, canRedo: false },
  ]);

  // Action observer watches container subtree with childList + attributes so late-mounted redo is caught.
  const actionObs = observers.find((o) =>
    o.targets.some((t) => t.target === titleContainer && t.opts?.subtree && t.opts?.childList),
  );
  assert.ok(actionObs, 'Expected MutationObserver on #box-document-title with subtree+childList');

  // Late mount of redo button (enabled)
  redoBtn = makeBtn(false);
  actionObs.trigger();
  assert.deepEqual(actionStates().at(-1), {
    type: 'sejong-desktop:editor-actions-state',
    canUndo: true,
    canRedo: true,
  });

  // Flip undo button disabled attribute
  undoBtn.disabled = true;
  actionObs.trigger();
  assert.deepEqual(actionStates().at(-1), {
    type: 'sejong-desktop:editor-actions-state',
    canUndo: false,
    canRedo: true,
  });
});

test('buildNativeTitlebarWindowOptions uses hidden titlebar with traffic lights on macOS and overlay elsewhere', () => {
  const mac = buildNativeTitlebarWindowOptions({ platform: 'darwin', isDark: false });
  assert.equal(mac.frame, undefined);
  assert.equal(mac.titleBarStyle, 'hidden');
  assert.equal(mac.backgroundColor, '#ffffff');
  assert.deepEqual(mac.trafficLightPosition, { x: 12, y: 12 });
  assert.equal(mac.titleBarOverlay, undefined);

  const win = buildNativeTitlebarWindowOptions({ platform: 'win32', isDark: true });
  assert.equal(win.frame, undefined);
  assert.equal(win.titleBarStyle, 'hidden');
  assert.equal(win.backgroundColor, '#1f1f1f');
  assert.equal(win.trafficLightPosition, undefined);
  assert.deepEqual(win.titleBarOverlay, { color: '#1f1f1f', symbolColor: '#f5f5f5', height: 36 });
  assert.equal(TITLEBAR_HEIGHT, 36);
  assert.deepEqual(buildNativeTitlebarWindowOptions({ platform: 'linux', isDark: false }).titleBarOverlay, {
    color: '#ffffff',
    symbolColor: '#242424',
    height: 36,
  });
});

test('normalizeHexColor accepts #rgb, #rrggbb, #rrggbbaa and falls back on invalid input', () => {
  assert.equal(normalizeHexColor('#ABC', '#000000'), '#aabbcc');
  assert.equal(normalizeHexColor('#3A8056', '#000000'), '#3a8056');
  assert.equal(normalizeHexColor('  #3a805680 ', '#000000'), '#3a805680');
  for (const bad of ['red', '#12', '#12345', '3a8056', 'rgb(1,2,3)', '', null, undefined, 42]) {
    assert.equal(normalizeHexColor(bad, '#fallback'), '#fallback');
  }
});

test('applyTitleBarOverlay calls setTitleBarOverlay safely with normalized colors', () => {
  const calls = [];
  const win = { isDestroyed: () => false, setTitleBarOverlay: (o) => calls.push(o) };
  assert.equal(applyTitleBarOverlay(win, { color: '#ABC', symbolColor: '#fff' }), true);
  assert.deepEqual(calls[0], { color: '#aabbcc', symbolColor: '#ffffff', height: 36 });
  assert.equal(applyTitleBarOverlay(win, { color: 'nope' }), true);
  assert.deepEqual(calls[1], { color: '#ffffff', symbolColor: '#242424', height: 36 });

  assert.equal(applyTitleBarOverlay(null, {}), false);
  assert.equal(applyTitleBarOverlay({ isDestroyed: () => true, setTitleBarOverlay: () => calls.push('x') }, {}), false);
  assert.equal(applyTitleBarOverlay({ isDestroyed: () => false }, {}), false);
  assert.equal(
    applyTitleBarOverlay(
      {
        isDestroyed: () => false,
        setTitleBarOverlay: () => {
          throw new Error('unsupported');
        },
      },
      {},
    ),
    false,
  );
  assert.equal(calls.length, 2);
});

test('patchRhwpOriginCheck allows app:// parent origin in RHWP Studio bridge and is idempotent', () => {
  const sample = 'function dw(e){if(!e||e===`null`)return!1;try{let t=new URL(e).protocol;return t===`http:`||t===`https:`}catch{return!1}}';
  const once = patchRhwpOriginCheck(sample);
  assert.ok(once.includes('t===`http:`||t===`https:`||t===`app:`'));
  assert.equal(patchRhwpOriginCheck(once), once);
});

test('patchOfficeFontNeedStylesClamp clamps font styles with |15, is idempotent, and applies via transformOfficePayload', () => {
  const sample = 'function fn(e,t){return t===void 0?e===void 0||e===0?15:e:t|3}const other=x|3;';
  const once = patchOfficeFontNeedStylesClamp(sample);
  assert.equal(once, 'function fn(e,t){return t===void 0?e===void 0||e===0?15:e:t|15}const other=x|3;');
  assert.equal(patchOfficeFontNeedStylesClamp(once), once);

  const unrelated = 'function keep(a,b){return a|3+b|30}';
  assert.equal(patchOfficeFontNeedStylesClamp(unrelated), unrelated);

  const transformed = transformOfficePayload(
    'https://editor.sejong.dev/assets/document-DIk9yCTi.js',
    Buffer.from(sample, 'utf8'),
    'application/javascript',
  );
  assert.equal(transformed.contentType, 'text/javascript; charset=utf-8');
  assert.equal(transformed.body.toString('utf8'), once);
});

test('patchAllFontsSource registers 나눔고딕, 나눔바른고딕, 나눔스퀘어 and automatic Korean aliases', () => {
  const sampleRecords = [
    {
      name: 'NanumGothic',
      altNames: ['나눔고딕'],
      path: '/fonts/NanumGothic.ttf',
      index: 0,
      italic: 0,
      bold: 0,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [524288, 0],
      weight: 400,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
    {
      name: 'NanumBarunGothic',
      altNames: ['나눔바른고딕'],
      path: '/fonts/NanumBarunGothic.ttf',
      index: 0,
      italic: 0,
      bold: 0,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [524288, 0],
      weight: 400,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
    {
      name: 'NanumSquare',
      altNames: ['나눔스퀘어'],
      path: '/fonts/NanumSquareR.ttf',
      index: 0,
      italic: 0,
      bold: 0,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [524288, 0],
      weight: 400,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
    {
      name: 'NanumSquare Bold',
      altNames: [],
      path: '/fonts/NanumSquareB.ttf',
      index: 0,
      italic: 0,
      bold: 0,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [524288, 0],
      weight: 700,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
    {
      name: 'Carlito',
      altNames: [],
      path: '/fonts/Carlito-Bold.ttf',
      index: 0,
      italic: 0,
      bold: 1,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [1, 0],
      weight: 700,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
    {
      name: 'NanumMyeongjo',
      altNames: ['나눔명조'],
      path: '/fonts/NanumMyeongjo.ttf',
      index: 0,
      italic: 0,
      bold: 0,
      fixed: 0,
      panose: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      unicodeRange: [0, 0, 0, 0],
      codePageRange: [524288, 0],
      weight: 400,
      width: 5,
      familyClass: 0,
      format: 1,
      avgCharWidth: 500,
      ascent: 800,
      descent: 200,
      lineGap: 0,
      xHeight: 500,
      capHeight: 700,
      type: 0,
      trailing: Buffer.alloc(0),
    },
  ];

  const base64 = encodeSelectionBin({ records: sampleRecords });
  const fakeAllFonts = [
    'window["__fonts_files"] = ["181","182","183","184","185","186","187"];',
    'window["__fonts_infos"] = [',
    '["Calibri",115,0,-1,-1,-1,-1,-1,-1],',
    '["NanumBarunGothic",181,0,-1,-1,182,0,-1,-1],',
    '["NanumGothic",183,0,-1,-1,184,0,-1,-1],',
    '["NanumMyeongjo",185,0,-1,-1,-1,-1,-1,-1],',
    '["NanumSquare",187,0,-1,-1,-1,-1,-1,-1],',
    '["Noto Sans KR",231,0,-1,-1,228,0,-1,-1]',
    '];',
    `window["g_fonts_selection_bin"] = "${base64}";`,
  ].join('\n');

  const patched = patchAllFontsSource(fakeAllFonts);
  assert.ok(patched.includes('__SEJONG_KR_FONTS_PATCHED__'));
  assert.ok(patched.includes('["Calibri",115,0,114,0,112,0,113,0]'));
  assert.ok(patched.includes('["Noto Sans KR",183,0,-1,-1,184,0,-1,-1]'));
  assert.ok(patched.includes('["NanumSquare",187,0,-1,-1,186,0,-1,-1]'));
  assert.ok(patched.includes('["NanumMyeongjo",185,0,-1,-1,-1,-1,-1,-1]'));
  assert.ok(patched.includes('["바탕",185,0,-1,-1,-1,-1,-1,-1]'));
  for (const name of [
    '나눔고딕',
    '나눔바른고딕',
    '나눔스퀘어',
    '나눔명조',
    '맑은 고딕',
    '바탕',
    '돋움',
    '굴림',
    '궁서',
    '함초롬바탕',
    '함초롬돋움',
    'Aptos',
    'Cambria',
  ]) {
    assert.ok(patched.includes(`["${name}",`), `Missing __fonts_infos row for ${name}`);
  }

  const selMarker = 'window["g_fonts_selection_bin"] = "';
  const selStart = patched.indexOf(selMarker) + selMarker.length;
  const selEnd = patched.indexOf('"', selStart);
  const decoded = decodeSelectionBin(patched.slice(selStart, selEnd));
  const gothicRec = decoded.records.find((r) => r.name === 'NanumGothic');
  const barunRec = decoded.records.find((r) => r.name === 'NanumBarunGothic');
  const myeongjoRec = decoded.records.find((r) => r.name === 'NanumMyeongjo');
  const squareBoldRec = decoded.records.find((r) => r.name === 'NanumSquare Bold');
  const carlitoRec = decoded.records.find((r) => r.name === 'Carlito');
  assert.ok(gothicRec.altNames.includes('맑은 고딕'));
  assert.ok(barunRec.altNames.includes('함초롬돋움'));
  assert.ok(myeongjoRec.altNames.includes('함초롬바탕'));
  assert.equal(squareBoldRec.bold, 1);
  assert.ok(carlitoRec.altNames.includes('Calibri'));
  assert.ok(carlitoRec.altNames.includes('Aptos'));
});

test('padFontThumbnailSpriteBin pads sprite tile count and offline manager serves cached assets when offline', async () => {
  const header = Buffer.alloc(12);
  header.writeUInt32BE(10, 0);
  header.writeUInt32BE(4, 4);
  header.writeUInt32BE(2, 8);
  const body = Buffer.from([0, 40, 0, 40]);
  const padded = padFontThumbnailSpriteBin(Buffer.concat([header, body]), 5);
  assert.equal(padded.readUInt32BE(8), 5);

  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'sejong-offline-'));
  try {
    const distRoot = path.join(tmpRoot, 'dist');
    const cacheDir = path.join(tmpRoot, 'cache');
    let online = true;

    const manager = createOfflineAssetManager({
      distRoot,
      cacheDir,
      netFetch: async (req) => {
        if (!online) throw new Error('ERR_INTERNET_DISCONNECTED');
        return new Response('console.log("cached-sdk");', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        });
      },
    });

    const url = 'https://editor.sejong.dev/sdkjs/word/sdk-all-min.js';
    const first = await manager.handleEditorRequest(new Request(url));
    assert.equal(first.status, 200);
    assert.equal(await first.text(), 'console.log("cached-sdk");');

    // Disconnect network and verify offline disk cache serves the asset
    online = false;
    const second = await manager.handleEditorRequest(new Request(url));
    assert.equal(second.status, 200);
    assert.equal(await second.text(), 'console.log("cached-sdk");');

    // Pre-bundled Office, RHWP, font slot fallbacks, and CDN font mappings work 100% offline from first launch
    mkdirSync(path.join(distRoot, 'offline-office/fonts'), { recursive: true });
    mkdirSync(path.join(distRoot, 'offline-rhwp/assets'), { recursive: true });
    mkdirSync(path.join(distRoot, 'fonts'), { recursive: true });

    writeFileSync(path.join(distRoot, 'offline-office/editor.html'), '<!doctype html><title>Office</title>');
    writeFileSync(path.join(distRoot, 'offline-office/fonts/183'), 'NANUM_CATALOG_183');
    writeFileSync(path.join(distRoot, 'offline-rhwp/index.html'), '<!doctype html><title>RHWP</title>');
    writeFileSync(path.join(distRoot, 'offline-rhwp/assets/rhwp_bg.wasm'), '\0asm');
    writeFileSync(path.join(distRoot, 'fonts/NanumMyeongjo-Regular.ttf'), 'MYEONGJO_TTF');
    writeFileSync(path.join(distRoot, 'fonts/NanumBarunGothic-Regular.ttf'), 'BARUN_TTF');

    assert.ok(
      resolveBundledOfficeAsset(
        distRoot,
        'https://editor.sejong.dev/editor?embed=1&locale=ko&embedOrigin=app%3A%2F%2Fbundle',
      )?.endsWith(path.join('offline-office', 'editor.html')),
    );
    assert.ok(
      resolveBundledOfficeAsset(distRoot, 'https://editor.sejong.dev/fonts/999')?.endsWith(
        path.join('offline-office', 'fonts', '183'),
      ),
    );
    assert.ok(
      resolveBundledOfficeAsset(distRoot, 'https://sejongy00.github.io/rhwp/')?.endsWith(
        path.join('offline-rhwp', 'index.html'),
      ),
    );
    assert.ok(
      resolveBundledOfficeAsset(
        distRoot,
        'https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_2104@1.0/HANBatang.woff',
      )?.endsWith(path.join('fonts', 'NanumMyeongjo-Regular.ttf')),
    );
    assert.ok(
      resolveBundledOfficeAsset(
        distRoot,
        'https://cdn.jsdelivr.net/gh/projectnoonnu/noonfonts_four@1.0/HCRDotum.woff',
      )?.endsWith(path.join('fonts', 'NanumBarunGothic-Regular.ttf')),
    );

    const rhwpRes = await manager.handleEditorRequest(
      new Request('https://sejongy00.github.io/rhwp/'),
    );
    assert.equal(rhwpRes.status, 200);
    assert.match(await rhwpRes.text(), /<title>RHWP<\/title>/);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('autoUpdater compares semver, selects OS/arch installer assets, and handles offline and online checks', async () => {
  assert.equal(compareSemver('v0.1.1', '0.1.0'), 1);
  assert.equal(compareSemver('0.1.0', 'v0.1.0'), 0);
  assert.equal(compareSemver('0.1.0-beta.1', '0.1.0'), -1);

  const sampleAssets = [
    { name: 'Sejong-Office-0.2.0-mac-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
    { name: 'Sejong-Office-0.2.0-mac-arm64.dmg.blockmap', browser_download_url: 'https://example.com/arm64.blockmap' },
    { name: 'Sejong-Office-0.2.0-mac-x64.dmg', browser_download_url: 'https://example.com/x64.dmg' },
    { name: 'Sejong-Office-0.2.0-win-x64.__uninstaller.exe', browser_download_url: 'https://example.com/uninst.exe' },
    { name: 'Sejong-Office-0.2.0-win-x64.exe', browser_download_url: 'https://example.com/win.exe' },
  ];

  assert.equal(selectReleaseAsset(sampleAssets, 'darwin', 'arm64')?.name, 'Sejong-Office-0.2.0-mac-arm64.dmg');
  assert.equal(selectReleaseAsset(sampleAssets, 'darwin', 'x64')?.name, 'Sejong-Office-0.2.0-mac-x64.dmg');
  assert.equal(selectReleaseAsset(sampleAssets, 'win32', 'x64')?.name, 'Sejong-Office-0.2.0-win-x64.exe');

  // Offline silent check stays idle; manual check surfaces error cleanly
  const offlineUpdater = createDesktopUpdater({
    app: { isPackaged: true, getVersion: () => '0.1.0', getPath: () => os.tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
    net: {
      fetch: async () => {
        throw new Error('ERR_INTERNET_DISCONNECTED');
      },
    },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    platform: 'darwin',
    arch: 'arm64',
  });

  const silentRes = await offlineUpdater.checkForUpdates({ silent: true });
  assert.equal(silentRes.status, 'idle');

  const manualRes = await offlineUpdater.checkForUpdates({ silent: false });
  assert.equal(manualRes.status, 'error');

  // Online GitHub release check detects newer version and picks matching macOS arm64 dmg
  const onlineUpdater = createDesktopUpdater({
    app: { isPackaged: true, getVersion: () => '0.1.0', getPath: () => os.tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
    net: {
      fetch: async () =>
        new Response(
          JSON.stringify({
            tag_name: 'v0.2.0',
            html_url: 'https://github.com/sejongY00/sejong-office/releases/tag/v0.2.0',
            assets: sampleAssets,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    platform: 'darwin',
    arch: 'arm64',
  });

  const avail = await onlineUpdater.checkForUpdates({ silent: true });
  assert.equal(avail.status, 'available');
  assert.equal(avail.latestVersion, '0.2.0');
  assert.equal(avail.mode, 'manual-dmg');
  assert.equal(avail.downloadUrl, 'https://example.com/arm64.dmg');
});

test('manual-dmg updater defers opening installer until installUpdate and quits after unsaved confirmation', async () => {
  const downloadsDir = mkdtempSync(path.join(os.tmpdir(), 'sejong-updater-dl-'));
  try {
    let allowQuit = false;
    const events = [];
    const openedPaths = [];
    let openPathResult = '';

    const updater = createDesktopUpdater({
      app: {
        isPackaged: true,
        getVersion: () => '0.1.0',
        getPath: (key) => (key === 'downloads' ? downloadsDir : os.tmpdir()),
        quit: () => events.push('app.quit'),
      },
      BrowserWindow: { getAllWindows: () => [] },
      net: {
        fetch: async (url) => {
          if (url.includes('api.github.com')) {
            return new Response(
              JSON.stringify({
                tag_name: 'v0.2.0',
                html_url: 'https://github.com/sejongY00/sejong-office/releases/tag/v0.2.0',
                assets: [
                  { name: 'Sejong-Office-0.2.0-mac-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
                ],
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { 'content-length': '4' },
          });
        },
      },
      shell: {
        openExternal: async () => {},
        openPath: async (target) => {
          openedPaths.push(target);
          events.push('shell.openPath');
          return openPathResult;
        },
      },
      confirmBeforeQuitForUpdate: async () => {
        events.push('confirmBeforeQuitForUpdate');
        return allowQuit;
      },
      onBeforeQuitForUpdate: () => events.push('onBeforeQuitForUpdate'),
      platform: 'darwin',
      arch: 'arm64',
    });

    await updater.checkForUpdates({ silent: false });
    const downloaded = await updater.downloadUpdate();
    const expectedPath = path.join(downloadsDir, 'Sejong-Office-0.2.0-mac-arm64.dmg');
    assert.equal(downloaded.status, 'downloaded');
    assert.equal(downloaded.downloadedPath, expectedPath);
    assert.equal(existsSync(expectedPath), true);
    // Download completion must NOT auto-open the installer
    assert.deepEqual(openedPaths, []);
    assert.deepEqual(events, []);

    // Cancelled by user -> no openPath, no onBeforeQuitForUpdate, no app.quit
    allowQuit = false;
    assert.equal(await updater.installUpdate(), false);
    assert.deepEqual(openedPaths, []);
    assert.deepEqual(events, ['confirmBeforeQuitForUpdate']);

    // shell.openPath error -> sets error state and does NOT quit
    events.length = 0;
    allowQuit = true;
    openPathResult = 'Failed to open DMG';
    assert.equal(await updater.installUpdate(), false);
    assert.equal(updater.getState().status, 'error');
    assert.deepEqual(events, ['confirmBeforeQuitForUpdate', 'shell.openPath']);

    // Confirmed & openPath succeeds -> openPath -> onBeforeQuitForUpdate -> app.quit
    events.length = 0;
    openedPaths.length = 0;
    openPathResult = '';
    assert.equal(await updater.installUpdate(), true);
    assert.deepEqual(openedPaths, [expectedPath]);
    assert.deepEqual(events, [
      'confirmBeforeQuitForUpdate',
      'shell.openPath',
      'onBeforeQuitForUpdate',
      'app.quit',
    ]);
  } finally {
    rmSync(downloadsDir, { recursive: true, force: true });
  }
});

test('auto updater mode respects confirmBeforeQuitForUpdate before quitAndInstall', async () => {
  const listeners = new Map();
  const events = [];
  let allowQuit = false;

  const mockAutoUpdater = {
    on(event, fn) {
      listeners.set(event, fn);
    },
    async checkForUpdates() {
      listeners.get('update-available')?.({ version: '0.2.0' });
    },
    async downloadUpdate() {
      listeners.get('update-downloaded')?.({ version: '0.2.0' });
    },
    quitAndInstall(isSilent, isForceRunAfter) {
      events.push(`quitAndInstall:${isSilent}:${isForceRunAfter}`);
    },
  };

  const updater = createDesktopUpdater({
    app: { isPackaged: true, getVersion: () => '0.1.0', getPath: () => os.tmpdir() },
    BrowserWindow: { getAllWindows: () => [] },
    net: { fetch: async () => new Response() },
    shell: { openExternal: async () => {}, openPath: async () => '' },
    autoUpdater: mockAutoUpdater,
    confirmBeforeQuitForUpdate: async () => {
      events.push('confirmBeforeQuitForUpdate');
      return allowQuit;
    },
    onBeforeQuitForUpdate: () => events.push('onBeforeQuitForUpdate'),
    platform: 'win32',
    arch: 'x64',
  });

  await updater.checkForUpdates({ silent: false });
  await updater.downloadUpdate();
  assert.equal(updater.getState().status, 'downloaded');

  allowQuit = false;
  assert.equal(await updater.installUpdate(), false);
  assert.deepEqual(events, ['confirmBeforeQuitForUpdate']);

  events.length = 0;
  allowQuit = true;
  assert.equal(await updater.installUpdate(), true);
  assert.deepEqual(events, [
    'confirmBeforeQuitForUpdate',
    'onBeforeQuitForUpdate',
    'quitAndInstall:false:true',
  ]);
});

test('desktop packaging includes LICENSE, THIRD-PARTY-NOTICES.md, and THIRD-PARTY-LICENSES.txt', () => {
  const pkg = JSON.parse(readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'));
  const extraResources = pkg.build?.extraResources ?? [];
  const targets = new Map(extraResources.map((item) => [item.to, item.from]));

  assert.equal(targets.get('LICENSE'), 'dist/LICENSE');
  assert.equal(targets.get('THIRD-PARTY-NOTICES.md'), 'dist/THIRD-PARTY-NOTICES.md');
  assert.equal(targets.get('THIRD-PARTY-LICENSES.txt'), 'dist/THIRD-PARTY-LICENSES.txt');

  const tmpDist = mkdtempSync(path.join(os.tmpdir(), 'sejong-desktop-licenses-'));
  try {
    writeFileSync(path.join(tmpDist, 'THIRD-PARTY-LICENSES.txt'), 'stub notices\n', 'utf8');
    mkdirSync(path.join(tmpDist, 'viewer-assets'), { recursive: true });
    writeFileSync(path.join(tmpDist, 'viewer-assets', 'dummy.txt'), 'unused', 'utf8');

    const repoRoot = path.resolve(desktopRoot, '../..');
    copyRootLicenseDocs(repoRoot, tmpDist);
    stripDesktopUnusedFrontendAssets(tmpDist);

    assert.equal(existsSync(path.join(tmpDist, 'LICENSE')), true);
    assert.equal(existsSync(path.join(tmpDist, 'THIRD-PARTY-NOTICES.md')), true);
    assert.equal(existsSync(path.join(tmpDist, 'THIRD-PARTY-LICENSES.txt')), true);
    assert.equal(existsSync(path.join(tmpDist, 'viewer-assets')), false);
  } finally {
    rmSync(tmpDist, { recursive: true, force: true });
  }
});

test('desktop main and preload distinguish close vs leave unsaved changes dialogs', () => {
  const mainSource = readFileSync(path.join(desktopRoot, 'src/main.cjs'), 'utf8');
  const preloadSource = readFileSync(path.join(desktopRoot, 'src/preload.cjs'), 'utf8');

  assert.equal(mainSource.includes("buttons: ['취소', '저장하지 않고 닫기']"), true);
  assert.equal(mainSource.includes("buttons: ['취소', '저장하지 않고 나가기']"), true);
  assert.equal(mainSource.includes('저장하지 않고 계속'), false);
  assert.equal(mainSource.includes("ipcMain.handle('sejong:confirm-unsaved-changes'"), true);
  assert.match(
    preloadSource,
    /confirmUnsavedChanges:\s*\(action\s*=\s*'leave'\)\s*=>\s*ipcRenderer\.invoke\('sejong:confirm-unsaved-changes',\s*action\)/,
  );
});

function makeMinimalZipBuffer(fillByte = 0x41, totalLength = 64) {
  const len = Math.max(22, totalLength);
  const buf = Buffer.alloc(len, fillByte);
  // Local file header PK\x03\x04
  buf[0] = 0x50;
  buf[1] = 0x4b;
  buf[2] = 0x03;
  buf[3] = 0x04;
  // EOCD PK\x05\x06 at tail
  const eocdOffset = len - 22;
  buf[eocdOffset] = 0x50;
  buf[eocdOffset + 1] = 0x4b;
  buf[eocdOffset + 2] = 0x05;
  buf[eocdOffset + 3] = 0x06;
  return buf;
}

function makeMinimalOle2Buffer(totalLength = 512) {
  const buf = Buffer.alloc(totalLength, 0x00);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(buf, 0);
  return buf;
}

test('isZipContainerExt recognizes OOXML, ODF, and HWPX container extensions', () => {
  for (const ext of ['.docx', '.dotx', '.xlsx', '.xltx', '.pptx', '.potx', '.odt', '.ods', '.odp', '.hwpx']) {
    assert.equal(isZipContainerExt(`/tmp/sample${ext}`), true);
    assert.equal(isZipContainerExt(`/tmp/sample${ext.toUpperCase()}`), true);
  }
  for (const ext of ['.hwp', '.doc', '.xls', '.ppt', '.pdf', '.txt', '.csv']) {
    assert.equal(isZipContainerExt(`/tmp/sample${ext}`), false);
  }
});

test('validateFileWritePayload validates ZIP, PDF, OLE2, binary office, and rejects invalid inputs with Korean messages', () => {
  // Non-Buffer / non-Uint8Array
  for (const bad of [null, undefined, 'PK\x03\x04', 123, {}, new ArrayBuffer(32), new Int8Array(32)]) {
    const res = validateFileWritePayload('/tmp/a.docx', bad);
    assert.equal(res.ok, false);
    assert.match(res.error, /[가-힣]/);
  }

  // ZIP container checks
  assert.equal(validateFileWritePayload('/tmp/empty.docx', Buffer.alloc(0)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/short.docx', Buffer.from([0x50, 0x4b, 0x03, 0x04])).ok, false);

  const missingHeader = makeMinimalZipBuffer();
  missingHeader[0] = 0x00;
  assert.equal(validateFileWritePayload('/tmp/nohdr.docx', missingHeader).ok, false);

  const missingEocd = Buffer.alloc(64, 0x20);
  missingEocd.set([0x50, 0x4b, 0x03, 0x04], 0);
  assert.equal(validateFileWritePayload('/tmp/noeocd.hwpx', missingEocd).ok, false);

  // EOCD outside last 65557 bytes must fail
  const staleEocd = Buffer.alloc(70000, 0x00);
  staleEocd.set([0x50, 0x4b, 0x03, 0x04], 0);
  staleEocd.set([0x50, 0x4b, 0x05, 0x06], 100);
  assert.equal(validateFileWritePayload('/tmp/stale-eocd.docx', staleEocd).ok, false);

  const validZip = makeMinimalZipBuffer();
  assert.equal(validateFileWritePayload('/tmp/valid.docx', validZip).ok, true);
  assert.equal(validateFileWritePayload('/tmp/valid.hwpx', new Uint8Array(validZip)).ok, true);

  // PDF checks
  assert.equal(validateFileWritePayload('/tmp/empty.pdf', Buffer.alloc(0)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/bad.pdf', Buffer.from('NOT-PDF')).ok, false);
  assert.equal(validateFileWritePayload('/tmp/good.pdf', Buffer.from('%PDF-1.7\n')).ok, true);

  // OLE2 checks
  assert.equal(validateFileWritePayload('/tmp/empty.hwp', Buffer.alloc(0)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/short.hwp', makeMinimalOle2Buffer(256)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/bad.doc', Buffer.alloc(512, 0x11)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/good.hwp', makeMinimalOle2Buffer(512)).ok, true);
  assert.equal(validateFileWritePayload('/tmp/good.xls', makeMinimalOle2Buffer(512)).ok, true);

  // Other binary office extensions reject 0-byte buffers
  assert.equal(validateFileWritePayload('/tmp/empty.rtf', Buffer.alloc(0)).ok, false);
  assert.equal(validateFileWritePayload('/tmp/nonempty.rtf', Buffer.from('{\\rtf1}')).ok, true);
});

test('writeFileAtomically writes safely, leaves original untouched on rejection, serializes concurrent writes, and supports Korean NFD filenames', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'sejong-file-safety-'));
  try {
    const docxPath = path.join(tmpDir, 'report.docx');
    const originalZip = makeMinimalZipBuffer(0x41, 128);
    writeFileSync(docxPath, originalZip);
    if (process.platform !== 'win32') {
      chmodSync(docxPath, 0o640);
    }

    // Rejected 0-byte and garbage writes must fail and leave original untouched
    await assert.rejects(
      () => writeFileAtomically(docxPath, Buffer.alloc(0)),
      (err) => err.code === 'EINVALIDPAYLOAD' && /[가-힣]/.test(err.message),
    );
    await assert.rejects(
      () => writeFileAtomically(docxPath, Buffer.from('corrupt-garbage-payload-without-pk')),
      (err) => err.code === 'EINVALIDPAYLOAD',
    );
    assert.deepEqual(readFileSync(docxPath), originalZip);
    assert.deepEqual(readdirSync(tmpDir), ['report.docx']);

    // Valid write replaces contents, preserves mode, and leaves no temp files
    const updatedZip = makeMinimalZipBuffer(0x42, 256);
    const result = await writeFileAtomically(docxPath, new Uint8Array(updatedZip));
    assert.equal(result.bytes, updatedZip.length);
    assert.equal(typeof result.lastModified, 'number');
    assert.deepEqual(readFileSync(docxPath), updatedZip);
    if (process.platform !== 'win32') {
      assert.equal(statSync(docxPath).mode & 0o777, 0o640);
    }
    assert.deepEqual(readdirSync(tmpDir), ['report.docx']);

    // Concurrent writes serialize cleanly via per-path queue
    const payloads = Array.from({ length: 8 }, (_, idx) =>
      makeMinimalZipBuffer(0x50 + idx, 100 + idx * 17),
    );
    const results = await Promise.all(payloads.map((buf) => writeFileAtomically(docxPath, buf)));
    assert.equal(results.length, payloads.length);
    assert.deepEqual(readFileSync(docxPath), payloads[payloads.length - 1]);
    assert.deepEqual(readdirSync(tmpDir), ['report.docx']);

    // Korean NFD filename round-trip
    const nfdName = '비개발자_웹앱_시작_안내.docx'.normalize('NFD');
    const nfdPath = path.join(tmpDir, nfdName);
    const nfdZip = makeMinimalZipBuffer(0x63, 96);
    const nfdRes = await writeFileAtomically(nfdPath, nfdZip);
    assert.equal(nfdRes.bytes, nfdZip.length);
    assert.deepEqual(readFileSync(nfdPath), nfdZip);
    assert.equal(readdirSync(tmpDir).some((name) => name.endsWith('.tmp')), false);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createAppLogger writes structured lines, rotates to .1, and never throws on errors', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'sejong-logger-'));
  try {
    const logger = createAppLogger({
      logDir: tmpDir,
      fileName: 'sejong-office.log',
      maxBytes: 350,
    });

    const circular = {};
    circular.self = circular;

    logger.log('info', 'app-startup', { version: '0.1.8', buffer: Buffer.from('secret-bytes') });
    logger.log('warn', 'sejong:write-file', { status: 'rejected', path: '/tmp/a.docx', circular });
    logger.log('error', 'uncaughtException', { error: new Error('boom') });

    assert.equal(existsSync(logger.logPath), true);
    assert.equal(existsSync(logger.rotatedPath), true);

    const rotatedLines = readFileSync(logger.rotatedPath, 'utf8').trim().split('\n');
    const activeLines = readFileSync(logger.logPath, 'utf8').trim().split('\n');
    assert.ok(rotatedLines.length >= 1);
    assert.ok(activeLines.length >= 1);

    const parsedRotated = rotatedLines.map((line) => JSON.parse(line));
    const parsedActive = activeLines.map((line) => JSON.parse(line));
    assert.equal(parsedRotated[0].event, 'app-startup');
    assert.equal(parsedRotated[0].meta.buffer, '[Binary bytes=12]');
    assert.equal(
      parsedActive.some((entry) => entry.event === 'uncaughtException' && entry.meta.error.message === 'boom'),
      true,
    );

    // Additional writes rotate again while keeping only 1 backup file (.1)
    logger.log('info', 'after-rotate-1', { padding: 'x'.repeat(300) });
    logger.log('info', 'after-rotate-2', { ok: true });
    assert.equal(readdirSync(tmpDir).filter((n) => n.startsWith('sejong-office.log')).length, 2);

    // Non-throwing when logDir cannot be created (points at an existing file)
    const badLogger = createAppLogger({ logDir: logger.logPath });
    assert.doesNotThrow(() => badLogger.log('info', 'should-not-throw', { ok: true }));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('main.cjs wires writeFileAtomically, app logger events, and multi-window close guard', () => {
  const mainSource = readFileSync(path.join(desktopRoot, 'src/main.cjs'), 'utf8');

  // File safety & atomic write wiring
  assert.equal(mainSource.includes("require('./fileSafety.cjs')"), true);
  assert.equal(mainSource.includes('await writeFileAtomically(resolved, data)'), true);
  assert.equal(mainSource.includes('fsp.writeFile('), false);

  // Logger initialization and required event logging
  assert.equal(mainSource.includes("createAppLogger({ logDir: app.getPath('logs') })"), true);
  for (const eventName of [
    "'app-startup'",
    "'open-file'",
    "'second-instance'",
    "'consume-launch-files'",
    "'sejong:read-file'",
    "'sejong:write-file'",
    "'will-prevent-unload'",
    "'sejong:confirm-unsaved-changes'",
    "'sejong:window-close'",
    "'render-process-gone'",
    "'uncaughtException'",
  ]) {
    assert.equal(mainSource.includes(eventName), true, `Missing log event ${eventName} in main.cjs`);
  }

  // sejong:window-close closes only the requesting window and never quits the app
  const closeHandler = mainSource.match(
    /ipcMain\.handle\('sejong:window-close',[\s\S]*?\n  \}\);/,
  )?.[0];
  assert.ok(closeHandler, 'sejong:window-close handler not found');
  assert.match(closeHandler, /requestSingleWindowClose\(\{[\s\S]*senderId:\s*event\.sender\.id/);
  assert.match(closeHandler, /status:\s*closed \? 'close' : 'skipped'/);
  assert.match(closeHandler, /remainingWindows/);
  assert.doesNotMatch(closeHandler, /app\.quit\(\)|confirmedAppExit\s*=/);
  assert.match(mainSource, /shouldBypassUnloadGuard\(\{\s*confirmedAppExit,\s*state\s*\}\)/);
  assert.match(mainSource, /confirmedClose:\s*false,/);
  assert.match(mainSource, /app\.on\('window-all-closed',\s*\(\)\s*=>\s*\{\s*app\.quit\(\);\s*\}\)/);
  assert.match(
    mainSource,
    /will-prevent-unload',\s*\(event\)\s*=>\s*\{\s*const state = windowStates\.get\(wcId\);/,
  );
  assert.match(mainSource, /const wcId = win\.webContents\.id;/);
  assert.match(closeHandler, /w\.id !== senderWindowId/);

  const windowCloseSource = readFileSync(path.join(desktopRoot, 'src/windowClose.cjs'), 'utf8');
  assert.match(windowCloseSource, /senderWin\.close\(\)/);
  assert.doesNotMatch(windowCloseSource, /app\.quit\(\)|confirmedAppExit\s*=/);
});

test('main.cjs and preload.cjs wire the native titlebar and drop the 120Hz polling drag', () => {
  const mainSource = readFileSync(path.join(desktopRoot, 'src/main.cjs'), 'utf8');
  const preloadSource = readFileSync(path.join(desktopRoot, 'src/preload.cjs'), 'utf8');

  assert.doesNotMatch(mainSource, /frame:\s*false/);
  assert.match(mainSource, /\.\.\.buildNativeTitlebarWindowOptions\(\{[\s\S]*platform:\s*process\.platform[\s\S]*nativeTheme\.shouldUseDarkColors/);
  assert.match(mainSource, /nativeTheme,/);
  assert.doesNotMatch(mainSource, /\bscreen[,.]|getCursorScreenPoint/);
  for (const removed of ['activeDrags', 'stopWindowDrag', 'sejong:window-drag-start', 'sejong:window-drag-move', 'sejong:window-drag-end']) {
    assert.equal(mainSource.includes(removed), false, `main.cjs still has ${removed}`);
    assert.equal(preloadSource.includes(removed), false, `preload.cjs still has ${removed}`);
  }
  for (const removed of ['startWindowDrag', 'moveWindowDrag', 'endWindowDrag']) {
    assert.equal(preloadSource.includes(removed), false);
  }

  assert.match(mainSource, /checkingClose:\s*false,/);
  assert.match(mainSource, /app\.on\('before-quit',\s*\(event\)\s*=>/);
  assert.match(mainSource, /handleAppBeforeQuit\(\{[\s\S]*queryUnsaved:\s*queryWindowUnsavedChanges/);
  assert.match(mainSource, /win\.on\('close',\s*\(event\)\s*=>/);
  assert.match(mainSource, /handleNativeWindowClose\(\{[\s\S]*queryUnsaved:\s*queryWindowUnsavedChanges/);
  assert.match(mainSource, /confirmDiscard:[\s\S]*focusAndConfirmWindow\(target, getUnsavedChangesDialogOptions\('close'\)\)/);
  assert.ok(mainSource.includes("win.on('enter-full-screen', notifyFullScreenState)"));
  assert.ok(mainSource.includes("win.on('leave-full-screen', notifyFullScreenState)"));
  assert.ok(mainSource.includes("'sejong:window-fullscreen-changed', win.isFullScreen()"));
  assert.match(mainSource, /ipcMain\.handle\('sejong:window-is-fullscreen'[\s\S]*Boolean\(win && win\.isFullScreen\(\)\)/);
  assert.match(mainSource, /ipcMain\.handle\('sejong:window-set-titlebar-theme'[\s\S]*applyTitleBarOverlay\(win, theme\)/);
  // Existing window IPC stays for compatibility
  for (const channel of ['window-close', 'window-minimize', 'window-toggle-maximize', 'window-is-maximized']) {
    assert.ok(mainSource.includes(`'sejong:${channel}'`), `missing ${channel}`);
  }
  // will-prevent-unload stays as fallback
  assert.ok(mainSource.includes("'will-prevent-unload'"));

  assert.ok(preloadSource.includes('platform: process.platform'));
  assert.ok(preloadSource.includes("isWindowFullScreen: () => ipcRenderer.invoke('sejong:window-is-fullscreen')"));
  assert.ok(preloadSource.includes("ipcRenderer.on('sejong:window-fullscreen-changed', listener)"));
  assert.ok(preloadSource.includes("ipcRenderer.removeListener('sejong:window-fullscreen-changed', listener)"));
  assert.ok(preloadSource.includes("setTitleBarTheme: (theme) => ipcRenderer.invoke('sejong:window-set-titlebar-theme', theme)"));
});

function createFakeWindow() {
  return {
    closeCalls: 0,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
    close() {
      this.closeCalls += 1;
    },
  };
}

test('requestSingleWindowClose closes only the requesting window and bypasses unload guard only for it', () => {
  const winA = createFakeWindow();
  const winB = createFakeWindow();
  const windowStates = new Map([
    [1, { confirmedClose: false }],
    [2, { confirmedClose: false }],
  ]);

  assert.equal(requestSingleWindowClose({ senderWin: winA, senderId: 1, windowStates }), true);
  assert.equal(winA.closeCalls, 1);
  assert.equal(winB.closeCalls, 0);
  assert.equal(windowStates.get(1).confirmedClose, true);
  assert.equal(windowStates.get(2).confirmedClose, false);

  assert.equal(shouldBypassUnloadGuard({ confirmedAppExit: false, state: windowStates.get(1) }), true);
  assert.equal(shouldBypassUnloadGuard({ confirmedAppExit: false, state: windowStates.get(2) }), false);
});

test('shouldBypassUnloadGuard allows every window when the whole app is exiting for an update', () => {
  assert.equal(shouldBypassUnloadGuard({ confirmedAppExit: true, state: { confirmedClose: false } }), true);
  assert.equal(shouldBypassUnloadGuard({ confirmedAppExit: true, state: undefined }), true);
});

test('requestSingleWindowClose returns false for missing or destroyed windows', () => {
  const windowStates = new Map([[1, { confirmedClose: false }]]);
  const destroyed = createFakeWindow();
  destroyed.destroyed = true;

  assert.equal(requestSingleWindowClose({ senderWin: null, senderId: 1, windowStates }), false);
  assert.equal(requestSingleWindowClose({ senderWin: destroyed, senderId: 1, windowStates }), false);
  assert.equal(destroyed.closeCalls, 0);
  assert.equal(windowStates.get(1).confirmedClose, false);
});

test('requestSingleWindowClose and shouldBypassUnloadGuard tolerate a missing window state', () => {
  const win = createFakeWindow();
  const windowStates = new Map();

  assert.equal(requestSingleWindowClose({ senderWin: win, senderId: 99, windowStates }), true);
  assert.equal(win.closeCalls, 1);
  assert.equal(windowStates.size, 0);
  assert.equal(shouldBypassUnloadGuard({ confirmedAppExit: false, state: undefined }), false);
});

function createNativeCloseHarness({ dirty = false, allowed = true, windowIds = [1, 2] } = {}) {
  const wins = new Map();
  const windowStates = new Map();
  for (const id of windowIds) {
    wins.set(id, { ...createFakeWindow(), id });
    windowStates.set(id, { confirmedClose: false, checkingClose: false });
  }
  const calls = { query: 0, confirm: 0 };
  const makeEvent = () => ({
    prevented: 0,
    preventDefault() {
      this.prevented += 1;
    },
  });
  const run = (id, overrides = {}) => {
    const event = makeEvent();
    const promise = handleNativeWindowClose({
      event,
      win: wins.get(id),
      wcId: id,
      windowStates,
      confirmedAppExit: false,
      queryUnsaved: async () => {
        calls.query += 1;
        return dirty;
      },
      confirmDiscard: async () => {
        calls.confirm += 1;
        return allowed;
      },
      logger: { log() {} },
      ...overrides,
    });
    return { event, promise };
  };
  return { wins, windowStates, calls, run };
}

test('handleNativeWindowClose closes a clean window without asking', async () => {
  const h = createNativeCloseHarness({ dirty: false });
  const { event, promise } = h.run(1);
  await promise;
  assert.equal(event.prevented, 1);
  assert.equal(h.calls.query, 1);
  assert.equal(h.calls.confirm, 0);
  assert.equal(h.wins.get(1).closeCalls, 1);
  assert.equal(h.wins.get(2).closeCalls, 0);
  assert.equal(h.windowStates.get(1).confirmedClose, true);
});

test('handleNativeWindowClose keeps a dirty window open when the user cancels, then allows retry', async () => {
  const h = createNativeCloseHarness({ dirty: true, allowed: false });
  const first = h.run(1);
  await first.promise;
  assert.equal(h.calls.confirm, 1);
  assert.equal(h.wins.get(1).closeCalls, 0);
  assert.equal(h.windowStates.get(1).checkingClose, false);
  assert.equal(h.windowStates.get(1).confirmedClose, false);
  await h.run(1).promise;
  assert.equal(h.calls.confirm, 2);
});

test('handleNativeWindowClose closes only that window after the user confirms discard', async () => {
  const h = createNativeCloseHarness({ dirty: true, allowed: true });
  await h.run(2).promise;
  assert.equal(h.calls.confirm, 1);
  assert.equal(h.wins.get(2).closeCalls, 1);
  assert.equal(h.wins.get(1).closeCalls, 0);
  assert.equal(h.windowStates.get(2).confirmedClose, true);
  assert.equal(h.windowStates.get(1).confirmedClose, false);
  // The follow-up close event from win.close() passes straight through
  const again = h.run(2);
  assert.equal(await again.promise, 'bypass');
  assert.equal(again.event.prevented, 0);
});

test('handleNativeWindowClose ignores re-entrant close while a check is running', async () => {
  const h = createNativeCloseHarness({ dirty: true, allowed: true });
  const first = h.run(1);
  const second = h.run(1);
  assert.equal(second.event.prevented, 1);
  assert.equal(await second.promise, 'busy');
  await first.promise;
  assert.equal(h.calls.query, 1);
  assert.equal(h.calls.confirm, 1);
  assert.equal(h.wins.get(1).closeCalls, 1);
});

test('handleNativeWindowClose bypasses when the whole app is exiting or the window is already confirmed', async () => {
  const h = createNativeCloseHarness({ dirty: true });
  const exiting = h.run(1, { confirmedAppExit: true });
  assert.equal(await exiting.promise, 'bypass');
  assert.equal(exiting.event.prevented, 0);
  h.windowStates.get(2).confirmedClose = true;
  const confirmed = h.run(2);
  assert.equal(await confirmed.promise, 'bypass');
  assert.equal(confirmed.event.prevented, 0);
  assert.equal(h.calls.query, 0);
});

test('handleNativeWindowClose stops when the window is destroyed during the check and resets state on errors', async () => {
  const h = createNativeCloseHarness({ dirty: true });
  const destroyed = h.run(1, {
    queryUnsaved: async () => {
      h.wins.get(1).destroyed = true;
      return true;
    },
  });
  assert.equal(await destroyed.promise, 'destroyed');
  assert.equal(h.calls.confirm, 0);
  assert.equal(h.wins.get(1).closeCalls, 0);

  const failing = h.run(2, {
    queryUnsaved: async () => {
      throw new Error('ipc failed');
    },
  });
  assert.equal(await failing.promise, 'error');
  assert.equal(h.windowStates.get(2).checkingClose, false);
  assert.equal(h.wins.get(2).closeCalls, 0);
});

test('handleNativeWindowClose bypasses when the window is missing from windowStates to avoid re-entry loops', async () => {
  const h = createNativeCloseHarness({ dirty: true });
  const strayWin = { ...createFakeWindow(), id: 999 };
  const event = {
    prevented: 0,
    preventDefault() {
      this.prevented += 1;
    },
  };
  const outcome = await handleNativeWindowClose({
    event,
    win: strayWin,
    wcId: 999,
    windowStates: h.windowStates,
    confirmedAppExit: false,
    queryUnsaved: async () => {
      h.calls.query += 1;
      return true;
    },
    confirmDiscard: async () => {
      h.calls.confirm += 1;
      return true;
    },
    logger: { log() {} },
  });
  assert.equal(outcome, 'bypass');
  assert.equal(event.prevented, 0);
  assert.equal(h.calls.query, 0);
  assert.equal(strayWin.closeCalls, 0);
});

function createBeforeQuitHarness({ dirtyById = {}, allowedById = {} } = {}) {
  const win1 = { ...createFakeWindow(), id: 1 };
  const win2 = { ...createFakeWindow(), id: 2 };
  let confirmedAppExit = false;
  let checkingAppQuit = false;
  let quitCalls = 0;
  const queried = [];
  const confirmed = [];
  const makeEvent = () => ({
    prevented: 0,
    preventDefault() {
      this.prevented += 1;
    },
  });
  const run = (overrides = {}) => {
    const event = makeEvent();
    const promise = handleAppBeforeQuit({
      event,
      isConfirmedAppExit: () => confirmedAppExit,
      isCheckingAppQuit: () => checkingAppQuit,
      setCheckingAppQuit: (v) => {
        checkingAppQuit = Boolean(v);
      },
      setConfirmedAppExit: (v) => {
        confirmedAppExit = Boolean(v);
      },
      getWindows: () => [win1, win2],
      queryUnsaved: async (w) => {
        queried.push(w.id);
        return Boolean(dirtyById[w.id]);
      },
      confirmDiscard: async (w) => {
        confirmed.push(w.id);
        return allowedById[w.id] !== false;
      },
      quitApp: () => {
        quitCalls += 1;
      },
      logger: { log() {} },
      ...overrides,
    });
    return { event, promise };
  };
  return {
    win1,
    win2,
    queried,
    confirmed,
    get confirmedAppExit() {
      return confirmedAppExit;
    },
    set confirmedAppExit(v) {
      confirmedAppExit = v;
    },
    get checkingAppQuit() {
      return checkingAppQuit;
    },
    get quitCalls() {
      return quitCalls;
    },
    run,
  };
}

test('handleAppBeforeQuit quits cleanly when all windows are clean', async () => {
  const h = createBeforeQuitHarness({ dirtyById: { 1: false, 2: false } });
  const { event, promise } = h.run();
  const outcome = await promise;
  assert.equal(outcome, 'quit');
  assert.equal(event.prevented, 1);
  assert.deepEqual(h.queried, [1, 2]);
  assert.deepEqual(h.confirmed, []);
  assert.equal(h.confirmedAppExit, true);
  assert.equal(h.checkingAppQuit, false);
  assert.equal(h.quitCalls, 1);
});

test('handleAppBeforeQuit cancels app quit when user rejects discard on the second dirty window and resets checking flag', async () => {
  const h = createBeforeQuitHarness({
    dirtyById: { 1: false, 2: true },
    allowedById: { 2: false },
  });
  const { event, promise } = h.run();
  const outcome = await promise;
  assert.equal(outcome, 'cancelled');
  assert.equal(event.prevented, 1);
  assert.deepEqual(h.queried, [1, 2]);
  assert.deepEqual(h.confirmed, [2]);
  assert.equal(h.confirmedAppExit, false);
  assert.equal(h.checkingAppQuit, false);
  assert.equal(h.quitCalls, 0);
});

test('handleAppBeforeQuit confirms app exit and calls quitApp when user approves dirty window discard', async () => {
  const h = createBeforeQuitHarness({
    dirtyById: { 1: true, 2: true },
    allowedById: { 1: true, 2: true },
  });
  const { event, promise } = h.run();
  const outcome = await promise;
  assert.equal(outcome, 'quit');
  assert.equal(event.prevented, 1);
  assert.deepEqual(h.queried, [1, 2]);
  assert.deepEqual(h.confirmed, [1, 2]);
  assert.equal(h.confirmedAppExit, true);
  assert.equal(h.checkingAppQuit, false);
  assert.equal(h.quitCalls, 1);
});

test('handleAppBeforeQuit guards against re-entrant Cmd+Q and bypasses once confirmedAppExit is true', async () => {
  let releaseFirstWindow;
  const h = createBeforeQuitHarness({ dirtyById: { 1: false, 2: false } });
  const slowFirst = h.run({
    queryUnsaved: (w) => {
      h.queried.push(w.id);
      if (w.id === 1) {
        return new Promise((resolve) => {
          releaseFirstWindow = () => resolve(false);
        });
      }
      return Promise.resolve(false);
    },
  });
  const dup = h.run();
  assert.equal(dup.event.prevented, 1);
  assert.equal(await dup.promise, 'busy');
  assert.equal(h.checkingAppQuit, true);

  releaseFirstWindow();
  assert.equal(await slowFirst.promise, 'quit');
  assert.equal(h.checkingAppQuit, false);
  assert.equal(h.confirmedAppExit, true);
  assert.equal(h.quitCalls, 1);

  // Follow-up before-quit after confirmedAppExit=true passes straight through without preventDefault
  const passThrough = h.run();
  assert.equal(await passThrough.promise, 'bypass');
  assert.equal(passThrough.event.prevented, 0);
  assert.equal(h.quitCalls, 1);
});

test('iworkPackage packs macOS iWork package directories into valid ZIP bytes and rejects plain directories', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'sejong-iwork-pkg-'));
  try {
    const pagesPkg = path.join(tmpDir, '보고서.pages');
    const indexDir = path.join(pagesPkg, 'Index');
    const dataDir = path.join(pagesPkg, 'Data');
    const plainDir = path.join(tmpDir, 'ordinary-folder');
    mkdirSync(indexDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(plainDir, { recursive: true });

    const docIwa = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
    const previewPdf = Buffer.from('%PDF-1.4\n%test\n', 'utf8');
    writeFileSync(path.join(indexDir, 'Document.iwa'), docIwa);
    writeFileSync(path.join(dataDir, '한글이미지.png'), previewPdf);
    writeFileSync(path.join(pagesPkg, '.DS_Store'), Buffer.from('ignored'));

    assert.equal(isIworkPackagePath(pagesPkg), true);
    assert.equal(isIworkPackagePath(plainDir), false);

    const packed = await packDirectoryToZip(pagesPkg);
    assert.equal(Buffer.from(packed.bytes.subarray(0, 4)).toString('hex'), '504b0304');

    const snapshot = await readDocumentOrPackage(pagesPkg);
    assert.equal(snapshot.name, '보고서.pages');
    assert.deepEqual(snapshot.bytes, packed.bytes);

    // Verify generated ZIP entries contain expected files and skip .DS_Store
    const { unzipSync } = await import('fflate');
    const unzipped = unzipSync(snapshot.bytes);
    assert.deepEqual(Object.keys(unzipped).sort(), ['Data/한글이미지.png', 'Index/Document.iwa']);
    assert.deepEqual(Buffer.from(unzipped['Index/Document.iwa']), docIwa);
    assert.deepEqual(Buffer.from(unzipped['Data/한글이미지.png']), previewPdf);

    // extractFilePathsFromArgv accepts .pages/.numbers/.key package directories, ignores plain folders
    const extracted = extractFilePathsFromArgv(
      ['Sejong Office', pagesPkg, plainDir],
      tmpDir,
      '',
    );
    assert.deepEqual(extracted, [pagesPkg]);

    await assert.rejects(() => readDocumentOrPackage(plainDir), { code: 'EISDIR' });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});


