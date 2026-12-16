/**
 * Script injected into embedded office iframes (OnlyOffice & RHWP Studio) when running inside
 * the Electron desktop app with the integrated native OS titlebar.
 * 1. Hides duplicate embed chrome (RHWP close button/doc title, OnlyOffice title row) while keeping the RHWP #menu-bar.
 * 2. Reports the editor header colors to the parent window so the titlebar can match them.
 * 3. Bridges undo/redo between the parent titlebar and OnlyOffice's hidden quick-access buttons.
 * 4. Registers Korean font aliases.
 */
function buildIframeWindowControlsScript() {
  return `(() => {
    if (window.__sejongDesktopControlsInstalled) return;
    window.__sejongDesktopControlsInstalled = true;

    const HEADER_THEME_MSG = 'sejong-desktop:header-theme';
    const EDITOR_ACTION_MSG = 'sejong-desktop:editor-action';
    const EDITOR_STATE_MSG = 'sejong-desktop:editor-actions-state';
    const UNDO_SELECTOR = '#slot-btn-dt-undo button';
    const REDO_SELECTOR = '#slot-btn-dt-redo button';

    function postToTop(message) {
      try {
        window.top?.postMessage(message, '*');
      } catch {}
    }

    function ensureStyles(doc) {
      if (doc.getElementById('sejong-titlebar-integration-style')) return;
      const style = doc.createElement('style');
      style.id = 'sejong-titlebar-integration-style';
      style.textContent = [
        '/* RHWP: the integrated titlebar owns close/title. #menu-bar (파일 편집 보기 ...) stays visible. */',
        '#rhwp-embed-close-btn, #rhwp-embed-doc-title { display: none !important; }',
        '#menu-bar > #toolbox-basic-toggle { margin-left: auto !important; }',
        '/* OnlyOffice: hide #app-title with display:none so VBoxLayout (:visible) reclaims the 28px row.',
        '   Elements stay in the DOM so undo/redo .click() and getComputedStyle colors keep working. */',
        '#slot-btn-close { display: none !important; }',
        '#app-title { display: none !important; }',
        '/* OnlyOffice offsets #file-menu-panel by tabs(28px) + hidden #app-title(28px) = 56px in',
        '   twoLevelHeader mode (#toolbar.top-title); pull it back flush under the ribbon tabs. */',
        'body:has(#toolbar.top-title) #file-menu-panel { top: 28px !important; }',
      ].join('\\n');
      (doc.head || doc.documentElement)?.appendChild(style);
    }

    function ensureKoreanFontAliasesCss(doc) {
      if (doc.getElementById('sejong-kr-font-aliases-style')) return;
      const style = doc.createElement('style');
      style.id = 'sejong-kr-font-aliases-style';
      const base = location.pathname.startsWith('/rhwp') ? '/rhwp/fonts' : '/fonts';
      const groups = [
        {
          reg: base + '/NanumGothic-Regular.ttf',
          bold: base + '/NanumGothic-Bold.ttf',
          names: ['나눔고딕', 'NanumGothic', 'Nanum Gothic', '맑은 고딕', 'Malgun Gothic', '굴림', '굴림체', 'Gulim', 'GulimChe', '새굴림'],
        },
        {
          reg: base + '/NanumBarunGothic-Regular.ttf',
          bold: base + '/NanumBarunGothic-Bold.ttf',
          names: ['나눔바른고딕', 'NanumBarunGothic', 'Nanum Barun Gothic', '돋움', '돋움체', 'Dotum', 'DotumChe', '함초롬돋움', 'HCR Dotum', '한컴돋움'],
        },
        {
          reg: base + '/NanumSquare-Regular.ttf',
          bold: base + '/NanumSquare-Bold.ttf',
          names: ['나눔스퀘어', 'NanumSquare', 'Nanum Square', 'NanumSquare Bold', '나눔스퀘어 Bold'],
        },
        {
          reg: base + '/NanumMyeongjo-Regular.ttf',
          bold: base + '/NanumMyeongjo-Regular.ttf',
          names: ['나눔명조', 'NanumMyeongjo', 'Nanum Myeongjo', '바탕', '바탕체', 'Batang', 'BatangChe', '함초롬바탕', 'HCR Batang', '한컴바탕', '신명조', '휴먼명조', 'HY신명조', '궁서', '궁서체', 'Gungsuh', 'GungsuhChe'],
        },
      ];
      const rules = [];
      for (const g of groups) {
        for (const n of g.names) {
          rules.push(
            '@font-face { font-family: "' + n + '"; src: local("' + n + '"), url("' + g.reg + '") format("truetype"); font-weight: 400; font-style: normal; font-display: swap; }',
            '@font-face { font-family: "' + n + '"; src: local("' + n + ' Bold"), local("' + n + '"), url("' + g.bold + '") format("truetype"); font-weight: 700; font-style: normal; font-display: swap; }',
          );
        }
      }
      style.textContent = rules.join('\\n');
      (doc.head || doc.documentElement)?.appendChild(style);
    }

    let lastThemeKey = '';
    function readColors(el) {
      const cs = (el.ownerDocument?.defaultView || window).getComputedStyle(el);
      return { backgroundColor: cs.backgroundColor, color: cs.color };
    }

    function isTransparent(color) {
      if (!color || typeof color !== 'string') return true;
      const trimmed = color.trim().toLowerCase();
      if (!trimmed || trimmed === 'transparent') return true;
      const slashAlpha = /\\/\\s*([0-9.]+%?)\\s*\\)$/.exec(trimmed);
      if (slashAlpha) {
        return parseFloat(slashAlpha[1]) === 0;
      }
      const commaAlpha = /^rgba\\(\\s*[^,]+,\\s*[^,]+,\\s*[^,]+,\\s*([0-9.]+%?)\\s*\\)$/.exec(trimmed);
      if (commaAlpha) {
        return parseFloat(commaAlpha[1]) === 0;
      }
      return false;
    }

    function sendHeaderTheme(source, elOrCandidates) {
      const candidates = Array.isArray(elOrCandidates) ? elOrCandidates : [elOrCandidates];
      let resolved = null;
      for (const el of candidates) {
        if (!el) continue;
        const colors = readColors(el);
        if (!isTransparent(colors.backgroundColor)) {
          resolved = colors;
          break;
        }
      }
      if (!resolved) return;
      const { backgroundColor, color } = resolved;
      const key = source + '|' + backgroundColor + '|' + color;
      if (key === lastThemeKey) return;
      lastThemeKey = key;
      postToTop({ type: HEADER_THEME_MSG, source, backgroundColor, color });
    }

    function isDisabledButton(btn) {
      return Boolean(
        btn.disabled ||
          btn.classList.contains('disabled') ||
          btn.parentElement?.classList.contains('disabled'),
      );
    }

    function ensureActionObserver(doc) {
      const observeOpts = {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['disabled', 'class'],
      };
      const container =
        doc.getElementById('box-document-title') ||
        doc.getElementById('app-title');
      if (container) {
        if (doc.__sejongActionObservedRoot === container) return;
        doc.__sejongActionObserver?.disconnect?.();
        doc.__sejongActionObserver = new MutationObserver(() => sendActionState(doc));
        doc.__sejongActionObserver.observe(container, observeOpts);
        doc.__sejongActionObservedRoot = container;
        return;
      }
      const slots = [
        doc.getElementById('slot-btn-dt-undo'),
        doc.getElementById('slot-btn-dt-redo'),
      ].filter(Boolean);
      if (!slots.length) return;
      if (!doc.__sejongActionObserver) {
        doc.__sejongActionObserver = new MutationObserver(() => sendActionState(doc));
        doc.__sejongActionObservedSlots = new Set();
      }
      for (const slot of slots) {
        if (doc.__sejongActionObservedSlots.has(slot)) continue;
        doc.__sejongActionObservedSlots.add(slot);
        doc.__sejongActionObserver.observe(slot, observeOpts);
      }
    }

    let lastActionState = '';
    function sendActionState(doc) {
      ensureActionObserver(doc);
      const undoBtn = doc.querySelector(UNDO_SELECTOR);
      const redoBtn = doc.querySelector(REDO_SELECTOR);
      if (!undoBtn && !redoBtn) return;
      const canUndo = Boolean(undoBtn) && !isDisabledButton(undoBtn);
      const canRedo = Boolean(redoBtn) && !isDisabledButton(redoBtn);
      const key = canUndo + '|' + canRedo;
      if (key === lastActionState) return;
      lastActionState = key;
      postToTop({ type: EDITOR_STATE_MSG, canUndo, canRedo });
    }

    function scheduleLayoutResize(doc) {
      if (doc.__sejongResizeDispatched) return;
      doc.__sejongResizeDispatched = true;
      const view = doc.defaultView || window;
      const dispatch = () => {
        try {
          view.dispatchEvent(new Event('resize'));
        } catch {}
      };
      // Trigger VBoxLayout.doLayout() immediately, on the next animation frame, and after late init.
      dispatch();
      const raf =
        typeof view.requestAnimationFrame === 'function'
          ? view.requestAnimationFrame.bind(view)
          : typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame
            : null;
      if (raf) raf(dispatch);
      setTimeout(dispatch, 400);
    }

    function tryMount(doc) {
      if (!doc || !doc.body) return;
      ensureStyles(doc);
      ensureKoreanFontAliasesCss(doc);

      // 1. RHWP Studio: report #menu-bar colors (menu bar itself is never hidden)
      sendHeaderTheme('rhwp', doc.getElementById('menu-bar'));

      // 2. OnlyOffice: report title/tab header colors and undo/redo availability
      const ooAppTitle = doc.getElementById('app-title');
      const ooTitleBar = doc.getElementById('box-document-title');
      const ooToolbar = doc.getElementById('toolbar');
      if (ooAppTitle || ooTitleBar || ooToolbar) {
        const themeCandidates = [
          ooTitleBar,
          doc.querySelector?.('#toolbar .header'),
          doc.querySelector?.('.header-background-color'),
          doc.querySelector?.('#toolbar .box-tabs .extra'),
          doc.querySelector?.('#toolbar:not(.style-off-tabs) .toolbar'),
          doc.querySelector?.('#toolbar:not(.style-off-tabs)'),
          ooToolbar,
        ];
        sendHeaderTheme('office', themeCandidates);
        sendActionState(doc);
        if (ooAppTitle || ooTitleBar) {
          scheduleLayoutResize(doc);
        }
      }
    }

    function clickEditorButton(doc, selector) {
      const btn = doc.querySelector(selector);
      if (!btn) return false;
      if (!isDisabledButton(btn)) btn.click();
      return true;
    }

    function handleEditorAction(action, message) {
      const selector = action === 'undo' ? UNDO_SELECTOR : action === 'redo' ? REDO_SELECTOR : '';
      if (!selector) return;
      if (clickEditorButton(document, selector)) return;
      // Not in this frame: forward downward to nested frames (each has this script injected too).
      for (let i = 0; i < window.frames.length; i += 1) {
        try {
          window.frames[i].postMessage(message, '*');
        } catch {}
      }
    }

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || data.type !== EDITOR_ACTION_MSG) return;
      if (event.source !== window.parent) return;
      handleEditorAction(data.action, { type: EDITOR_ACTION_MSG, action: data.action });
    });

    function scanAllDocuments() {
      tryMount(document);
      for (let i = 0; i < window.frames.length; i += 1) {
        try {
          const subDoc = window.frames[i].document;
          if (subDoc) tryMount(subDoc);
        } catch {}
      }
    }

    scanAllDocuments();
    const timer = setInterval(scanAllDocuments, 300);
    setTimeout(() => clearInterval(timer), 60000);
    const obs = new MutationObserver(scanAllDocuments);
    if (document.documentElement) {
      obs.observe(document.documentElement, { childList: true, subtree: true });
      // Theme switches toggle classes/styles on <html>/<body>; undo/redo toggle disabled state.
      obs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-theme'],
      });
      if (document.body) {
        obs.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
      }
    }
  })();`;
}

module.exports = {
  buildIframeWindowControlsScript,
};
