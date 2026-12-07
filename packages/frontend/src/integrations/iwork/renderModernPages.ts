import type {
  IworkTable,
  IworkViewerFitMode,
  IworkViewerFitViewport,
  IworkViewerInstance,
  IworkViewerZoomState,
} from 'iwork-viewer';
import type {
  PagesFlowDocument,
  PagesStyledParagraph,
  PagesTableVisualMeta,
} from './parseModernPages';

const MIN_SCALE = 0.25;
const MAX_SCALE = 4;
const ZOOM_STEP = 0.1;
const PAGE_WIDTH_PX = 794;

export const MODERN_PAGES_VIEWER_STYLE = `
.iwork-viewer{width:100%;height:100%;display:grid;grid-template-columns:minmax(190px,250px) minmax(0,1fr);overflow:hidden;background:var(--file-viewer-render-surface-background,#e8edf2);color:#172033;font-family:Pretendard,'Apple SD Gothic Neo','Malgun Gothic','Helvetica Neue',sans-serif}
.iwork-nav{min-height:0;overflow:auto;padding:14px 10px;border-right:1px solid rgba(15,23,42,.1);background:rgba(255,255,255,.96)}
.iwork-nav button{display:block;width:100%;margin:0 0 5px;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:#475569;text-align:left;font-size:13px;cursor:pointer;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.iwork-nav button.active,.iwork-nav button:hover{background:#e8f4ff;color:#0369a1}
.iwork-stage{min-width:0;min-height:0;overflow:auto;padding:24px;box-sizing:border-box}
.iwork-pages-wrap{position:relative;margin:0 auto 24px}
.iwork-pages-sheet{width:794px;padding:56px 56px 64px;box-sizing:border-box;background:#fff;color:#172033;box-shadow:0 18px 48px rgba(15,23,42,.15);transform-origin:top left;color-scheme:light}
.iwork-pages-p{margin:0 0 8px;line-height:1.5;font-size:14px;white-space:pre-wrap;word-break:break-word}
.iwork-pages-p--heading{margin-top:20px;margin-bottom:8px;padding-bottom:4px}
.iwork-pages-table{width:100%;margin:10px 0 18px;border-collapse:collapse;table-layout:fixed;background:#fff;font-size:13.5px;line-height:1.45}
.iwork-pages-table td{padding:7px 9px;border:1px solid #cbd5e1;vertical-align:middle;word-break:break-word;overflow-wrap:anywhere}
.iwork-pages-cell-p{margin:0 0 3px;white-space:pre-wrap}
.iwork-pages-cell-p:last-child{margin-bottom:0}
[data-viewer-theme='dark'] .iwork-viewer{background:var(--file-viewer-render-surface-background,#0d1117)}
[data-viewer-theme='dark'] .iwork-nav{background:#161b22;border-color:#30363d;color:#e6edf3}
[data-viewer-theme='dark'] .iwork-nav button{color:#94a3b8}
[data-viewer-theme='dark'] .iwork-nav button.active,[data-viewer-theme='dark'] .iwork-nav button:hover{background:#1f2937;color:#60a5fa}
@media(max-width:720px){.iwork-viewer{grid-template-columns:1fr}.iwork-nav{display:flex;min-height:auto;max-height:96px;overflow:auto;border-right:0;border-bottom:1px solid #d8dee6}.iwork-nav button{flex:0 0 auto;width:auto}.iwork-stage{padding:10px}}
@media print{.iwork-nav{display:none}.iwork-viewer{display:block;height:auto;background:#fff}.iwork-stage{overflow:visible;padding:0}.iwork-pages-wrap{width:auto!important;height:auto!important;margin:0}.iwork-pages-sheet{width:100%;padding:0;box-shadow:none;transform:none!important}.iwork-pages-table tr{break-inside:avoid}}
`;

function clampScale(value: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100));
}

function renderParagraphEl(
  para: PagesStyledParagraph,
  className: string,
): HTMLParagraphElement {
  const p = document.createElement('p');
  p.className = className;
  if (para.headingId) {
    p.dataset.headingId = para.headingId;
    p.classList.add('iwork-pages-p--heading');
  }
  if (para.align) p.style.textAlign = para.align;
  if (typeof para.spaceBefore === 'number' && para.spaceBefore > 0) {
    p.style.marginTop = `${Math.round(para.spaceBefore)}px`;
  }
  if (typeof para.spaceAfter === 'number' && para.spaceAfter > 0) {
    p.style.marginBottom = `${Math.round(para.spaceAfter)}px`;
  }
  if (para.listLevel && para.listLevel > 0) {
    p.style.paddingLeft = `${para.listLevel * 18}px`;
  }

  if (para.runs.length === 0 && !para.listLabel) {
    p.appendChild(document.createElement('br'));
    return p;
  }

  if (para.listLabel) {
    const marker = document.createElement('span');
    marker.className = 'iwork-pages-list-marker';
    marker.textContent = `${para.listLabel} `;
    const firstRun = para.runs[0];
    const markerColor = firstRun?.color ?? para.color;
    const markerSize = firstRun?.fontSize ?? para.fontSize;
    if (markerColor) marker.style.color = markerColor;
    if (markerSize && markerSize > 0) {
      marker.style.fontSize = `${Math.round(markerSize * 1.333 * 10) / 10}px`;
    }
    p.appendChild(marker);
  }

  for (const run of para.runs) {
    const span = document.createElement('span');
    span.textContent = run.bulletPrefix ? `• ${run.text}` : run.text;
    if (run.bold) span.style.fontWeight = '700';
    if (run.italic) span.style.fontStyle = 'italic';
    if (run.color) span.style.color = run.color;
    if (run.fontSize && run.fontSize > 0) {
      span.style.fontSize = `${Math.round(run.fontSize * 1.333 * 10) / 10}px`;
    }
    p.appendChild(span);
  }
  return p;
}

function renderTableEl(
  table: IworkTable,
  meta: PagesTableVisualMeta,
): HTMLTableElement {
  const tableEl = document.createElement('table');
  tableEl.className = 'iwork-pages-table';

  const colCount = Math.max(
    1,
    table.rows.reduce((max, r) => Math.max(max, r.length), 0),
    table.columnWidths?.length ?? 0,
  );
  const widths = Array.from({ length: colCount }, (_, idx) =>
    table.columnWidths?.[idx] && table.columnWidths[idx] > 0
      ? table.columnWidths[idx]
      : 100,
  );
  const totalWidth = widths.reduce((sum, w) => sum + w, 0) || 1;

  const colgroup = document.createElement('colgroup');
  for (const w of widths) {
    const col = document.createElement('col');
    col.style.width = `${((w / totalWidth) * 100).toFixed(2)}%`;
    colgroup.appendChild(col);
  }
  tableEl.appendChild(colgroup);

  const mergeLookup = new Map<
    string,
    { kind: 'origin' | 'covered'; rowspan: number; colspan: number }
  >();
  for (const m of table.merges ?? []) {
    const r0 = Math.max(0, m.row);
    const c0 = Math.max(0, m.col);
    const rowspan = Math.max(1, Math.min(m.rowspan, table.rows.length - r0));
    const colspan = Math.max(1, Math.min(m.colspan, colCount - c0));
    if (rowspan === 1 && colspan === 1) continue;
    for (let r = r0; r < r0 + rowspan; r += 1) {
      for (let c = c0; c < c0 + colspan; c += 1) {
        mergeLookup.set(`${r}:${c}`, {
          kind: r === r0 && c === c0 ? 'origin' : 'covered',
          rowspan,
          colspan,
        });
      }
    }
  }

  const tbody = document.createElement('tbody');
  table.rows.forEach((row, r) => {
    const tr = document.createElement('tr');
    for (let c = 0; c < colCount; c += 1) {
      const merge = mergeLookup.get(`${r}:${c}`);
      if (merge?.kind === 'covered') continue;

      const td = document.createElement('td');
      if (merge?.kind === 'origin') {
        if (merge.colspan > 1) td.colSpan = merge.colspan;
        if (merge.rowspan > 1) td.rowSpan = merge.rowspan;
      }

      const bg = meta.cellBackgrounds[r]?.[c];
      if (bg) {
        td.style.backgroundColor = bg;
      } else if (r < (table.headerRows ?? 0)) {
        td.style.backgroundColor = table.headerRowBackground ?? '#eef2f7';
      } else if (c < (table.headerColumns ?? 0)) {
        td.style.backgroundColor = table.headerColumnBackground ?? '#f8fafc';
      }

      const vAlign = meta.cellVerticalAligns[r]?.[c];
      if (vAlign) td.style.verticalAlign = vAlign;

      const paras = meta.cellParagraphs[r]?.[c];
      if (paras && paras.length > 0) {
        for (const para of paras) {
          td.appendChild(renderParagraphEl(para, 'iwork-pages-cell-p'));
        }
      } else {
        const val = row[c] ?? '';
        if (val) {
          const p = document.createElement('p');
          p.className = 'iwork-pages-cell-p';
          p.textContent = val;
          td.appendChild(p);
        }
      }
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });

  tableEl.appendChild(tbody);
  return tableEl;
}

export function renderModernPagesDocument(
  doc: PagesFlowDocument,
  target: HTMLDivElement,
): IworkViewerInstance {
  let scale = 1;
  let activeHeadingId = doc.headings[0]?.id ?? 'doc-top';

  const style = document.createElement('style');
  style.textContent = MODERN_PAGES_VIEWER_STYLE;

  const root = document.createElement('div');
  root.className = 'iwork-viewer';

  const nav = document.createElement('nav');
  nav.className = 'iwork-nav';

  const stage = document.createElement('main');
  stage.className = 'iwork-stage';

  const wrap = document.createElement('div');
  wrap.className = 'iwork-pages-wrap';

  const sheet = document.createElement('article');
  sheet.className = 'iwork-pages-sheet iwork-scene';

  for (const item of doc.items) {
    if (item.kind === 'paragraph') {
      sheet.appendChild(renderParagraphEl(item.paragraph, 'iwork-pages-p'));
    } else {
      sheet.appendChild(renderTableEl(item.table, item.meta));
    }
  }

  wrap.appendChild(sheet);
  stage.appendChild(wrap);

  const navItems =
    doc.headings.length > 0
      ? doc.headings
      : [{ id: 'doc-top', title: doc.title || '문서' }];

  for (const entry of navItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.headingId = entry.id;
    btn.textContent = entry.title;
    btn.title = entry.title;
    btn.classList.toggle('active', entry.id === activeHeadingId);
    btn.addEventListener('click', () => {
      activeHeadingId = entry.id;
      nav.querySelectorAll('button').forEach((b) => {
        b.classList.toggle('active', b.dataset.headingId === activeHeadingId);
      });
      if (entry.id === 'doc-top') {
        stage.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        const headingEl = sheet.querySelector(
          `[data-heading-id="${CSS.escape(entry.id)}"]`,
        );
        headingEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
    nav.appendChild(btn);
  }

  root.append(nav, stage);
  target.replaceChildren(style, root);

  const applyScale = () => {
    sheet.style.transform = `scale(${scale})`;
    const baseHeight = Math.max(sheet.scrollHeight || sheet.offsetHeight || 1123, 400);
    wrap.style.width = `${Math.round(PAGE_WIDTH_PX * scale)}px`;
    wrap.style.height = `${Math.round(baseHeight * scale)}px`;
  };

  applyScale();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(applyScale);
  }

  const getState = (): IworkViewerZoomState => ({
    scale,
    label: `${Math.round(scale * 100)}%`,
    canZoomIn: scale < MAX_SCALE,
    canZoomOut: scale > MIN_SCALE,
    canReset: scale !== 1,
    minScale: MIN_SCALE,
    maxScale: MAX_SCALE,
  });

  const setScale = (value: number): IworkViewerZoomState => {
    scale = clampScale(value);
    applyScale();
    return getState();
  };

  const fit = (
    mode: IworkViewerFitMode = 'auto',
    viewport: IworkViewerFitViewport = {},
  ): IworkViewerZoomState | undefined => {
    const availW = viewport.width || stage.clientWidth;
    const availH = viewport.height || stage.clientHeight;
    if (availW <= 0) return undefined;
    const sheetHeight = Math.max(sheet.scrollHeight || sheet.offsetHeight || 1123, 400);
    const widthScale = availW / PAGE_WIDTH_PX;
    const heightScale = availH > 0 ? availH / sheetHeight : widthScale;

    let targetScale = widthScale;
    if (mode === 'contain' || mode === 'scale-down') {
      targetScale = Math.min(widthScale, heightScale, 1);
    } else if (mode === 'height') {
      targetScale = heightScale;
    } else if (mode === 'actual') {
      targetScale = 1;
    } else {
      targetScale = Math.min(widthScale, 1.35);
    }
    return setScale(targetScale);
  };

  return {
    element: target,
    model: doc.model,
    printStyle: MODERN_PAGES_VIEWER_STYLE,
    captureSource: 'rendered',
    getZoomState: getState,
    setZoom: setScale,
    zoomIn: () => setScale(scale + ZOOM_STEP),
    zoomOut: () => setScale(scale - ZOOM_STEP),
    resetZoom: () => setScale(1),
    fit,
    getPrintPages: () => [sheet],
    getThumbnailTarget: () => sheet,
    captureEmbeddedPreview: () => null,
    toHtml: () => root.outerHTML,
    destroy() {
      target.replaceChildren();
    },
  };
}
