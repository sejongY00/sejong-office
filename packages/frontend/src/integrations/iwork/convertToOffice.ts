import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import type {
  IworkDocument,
  IworkKind,
  IworkScene,
  IworkTable,
  IworkTextBlock,
} from 'iwork-viewer';
import { fetchBlankTemplate } from '@/utils/appError';
import { toZipEntryBytes, validateAndSanitizeOfficeBlob } from '@/utils/ooxmlSafety';
import { getPagesTableMeta, type PagesStyledParagraph } from './parseModernPages';

export interface ConvertedOfficeDocument {
  readonly filename: string;
  readonly ext: 'docx' | 'xlsx' | 'pptx';
  readonly buffer: ArrayBuffer;
  readonly blob: Blob;
}

const MIME_BY_EXT: Record<'docx' | 'xlsx' | 'pptx', string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

const PPTX_SLIDE_CX = 12192000;
const PPTX_SLIDE_CY = 6858000;
const NUMERIC_CELL_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const INVALID_XML_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function stripInvalidXmlChars(value: string): string {
  return value.replace(INVALID_XML_CHARS_RE, '');
}

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function encodeXmlBytes(xml: string): Uint8Array<ArrayBuffer> {
  return toZipEntryBytes(strToU8(xml));
}

function rezipEntries(entries: Record<string, Uint8Array>): ArrayBuffer {
  const normalized: Record<string, Uint8Array> = {};
  for (const [key, raw] of Object.entries(entries)) {
    normalized[key] = toZipEntryBytes(raw);
  }
  const zipped = zipSync(normalized);
  const out = new Uint8Array(zipped.byteLength);
  out.set(zipped);
  return out.buffer;
}

function normalizeHexColor(color: string | undefined): string | undefined {
  if (!color) return undefined;
  const trimmed = color.trim();
  const hexMatch = /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1];
    if (raw.length === 3) {
      return `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toUpperCase();
    }
    return raw.toUpperCase();
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(trimmed);
  if (rgbMatch) {
    const hex = [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
      .map((n) => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
    return hex;
  }
  return undefined;
}

type SceneFlowItem =
  | { kind: 'block'; y: number; x: number; z: number; item: IworkTextBlock }
  | { kind: 'table'; y: number; x: number; z: number; item: IworkTable };

function sortSceneItems(scene: IworkScene): SceneFlowItem[] {
  const items: SceneFlowItem[] = [
    ...scene.blocks.map((item) => ({
      kind: 'block' as const,
      y: item.y ?? 0,
      x: item.x ?? 0,
      z: item.zIndex ?? 0,
      item,
    })),
    ...scene.tables.map((item) => ({
      kind: 'table' as const,
      y: item.y ?? 0,
      x: item.x ?? 0,
      z: item.zIndex ?? 0,
      item,
    })),
  ];

  items.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 4) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return a.z - b.z;
  });
  return items;
}

function buildDocxRunXml(
  text: string,
  style: { bold?: boolean; italic?: boolean; color?: string; fontSize?: number },
): string {
  const rPrParts: string[] = [];
  if (style.bold) rPrParts.push('<w:b/>');
  if (style.italic) rPrParts.push('<w:i/>');
  const hex = normalizeHexColor(style.color);
  if (hex) rPrParts.push(`<w:color w:val="${hex}"/>`);
  if (style.fontSize && Number.isFinite(style.fontSize) && style.fontSize > 0) {
    const halfPoints = Math.max(12, Math.min(144, Math.round(style.fontSize * 2)));
    rPrParts.push(`<w:sz w:val="${halfPoints}"/><w:szCs w:val="${halfPoints}"/>`);
  }
  const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';

  const lines = text.split(/\r?\n/);
  const inner = lines
    .map((line, idx) => {
      const textEl = `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`;
      return idx === 0 ? textEl : `<w:br/>${textEl}`;
    })
    .join('');
  return `<w:r>${rPr}${inner}</w:r>`;
}

function buildDocxParagraphsForBlock(block: IworkTextBlock): string[] {
  const jc =
    block.align === 'center'
      ? '<w:jc w:val="center"/>'
      : block.align === 'right'
        ? '<w:jc w:val="right"/>'
        : '';

  if (block.paragraphs && block.paragraphs.length > 0) {
    return block.paragraphs.map((para) => {
      const styledPara = para as PagesStyledParagraph;
      const paraJc =
        styledPara.align === 'center'
          ? '<w:jc w:val="center"/>'
          : styledPara.align === 'right'
            ? '<w:jc w:val="right"/>'
            : jc;
      const spacingAttrs: string[] = [];
      if (para.spaceBefore && para.spaceBefore > 0) {
        spacingAttrs.push(`w:before="${Math.round(para.spaceBefore * 20)}"`);
      }
      if (para.spaceAfter && para.spaceAfter > 0) {
        spacingAttrs.push(`w:after="${Math.round(para.spaceAfter * 20)}"`);
      }
      const spacing = spacingAttrs.length ? `<w:spacing ${spacingAttrs.join(' ')}/>` : '';
      const pPr = paraJc || spacing ? `<w:pPr>${paraJc}${spacing}</w:pPr>` : '';

      const runXmlList: string[] = [];
      if (para.bullet) {
        runXmlList.push(
          buildDocxRunXml('• ', {
            bold: para.bold ?? block.bold,
            italic: para.italic ?? block.italic,
            color: para.color ?? block.color,
            fontSize: styledPara.fontSize ?? block.fontSize,
          }),
        );
      }
      for (const run of styledPara.runs) {
        if (!run.text) continue;
        runXmlList.push(
          buildDocxRunXml(run.text, {
            bold: run.bold ?? para.bold ?? block.bold,
            italic: run.italic ?? para.italic ?? block.italic,
            color: run.color ?? para.color ?? block.color,
            fontSize: run.fontSize ?? styledPara.fontSize ?? block.fontSize,
          }),
        );
      }
      return `<w:p>${pPr}${runXmlList.join('')}</w:p>`;
    });
  }

  const lines = (block.text ?? '').split(/\r?\n/);
  const pPr = jc ? `<w:pPr>${jc}</w:pPr>` : '';
  return lines.map((line) => {
    if (!line) return `<w:p>${pPr}</w:p>`;
    return `<w:p>${pPr}${buildDocxRunXml(line, {
      bold: block.bold,
      italic: block.italic,
      color: block.color,
      fontSize: block.fontSize,
    })}</w:p>`;
  });
}

type MergeLookupEntry = {
  kind: 'origin' | 'vContinue' | 'hSkip';
  rowspan: number;
  colspan: number;
};

function buildTableMergeLookup(
  table: IworkTable,
  rowCount: number,
  colCount: number,
): Map<string, MergeLookupEntry> {
  const map = new Map<string, MergeLookupEntry>();
  for (const merge of table.merges ?? []) {
    const r0 = Math.max(0, merge.row);
    const c0 = Math.max(0, merge.col);
    const rowspan = Math.max(1, Math.min(merge.rowspan, rowCount - r0));
    const colspan = Math.max(1, Math.min(merge.colspan, colCount - c0));
    if (rowspan === 1 && colspan === 1) continue;

    for (let r = r0; r < r0 + rowspan; r += 1) {
      for (let c = c0; c < c0 + colspan; c += 1) {
        const key = `${r}:${c}`;
        if (r === r0 && c === c0) {
          map.set(key, { kind: 'origin', rowspan, colspan });
        } else if (c === c0) {
          map.set(key, { kind: 'vContinue', rowspan, colspan });
        } else {
          map.set(key, { kind: 'hSkip', rowspan, colspan });
        }
      }
    }
  }
  return map;
}

function buildDocxTable(table: IworkTable): string {
  const rows = table.rows ?? [];
  if (rows.length === 0) return '';
  const colCount = Math.max(
    1,
    rows.reduce((max, row) => Math.max(max, row.length), 0),
    table.columnWidths?.length ?? 0,
  );
  const merges = buildTableMergeLookup(table, rows.length, colCount);
  const headerRows = table.headerRows ?? 0;
  const headerColumns = table.headerColumns ?? 0;
  const borderColor = normalizeHexColor(table.borderColor) ?? 'CBD5E1';
  const headerRowBg = normalizeHexColor(table.headerRowBackground) ?? 'F1F5F9';
  const headerColBg = normalizeHexColor(table.headerColumnBackground) ?? 'F8FAFC';
  const visualMeta = getPagesTableMeta(table);

  const defaultColTwips = Math.max(720, Math.floor(9000 / colCount));
  const rawWidths = Array.from({ length: colCount }, (_, idx) => {
    const px = table.columnWidths?.[idx];
    return px && px > 0 ? Math.max(480, Math.round(px * 15)) : defaultColTwips;
  });
  const gridCols = rawWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join('');

  const trList = rows
    .map((row, r) => {
      const cells: string[] = [];
      for (let c = 0; c < colCount; c += 1) {
        const mergeInfo = merges.get(`${r}:${c}`);
        if (mergeInfo?.kind === 'hSkip') continue;

        const tcPrParts: string[] = [];
        const span = mergeInfo ? mergeInfo.colspan : 1;
        const widthSum = rawWidths
          .slice(c, c + span)
          .reduce((sum, w) => sum + w, 0);
        tcPrParts.push(`<w:tcW w:w="${widthSum}" w:type="dxa"/>`);
        if (span > 1) {
          tcPrParts.push(`<w:gridSpan w:val="${span}"/>`);
        }
        if (mergeInfo?.kind === 'origin' && mergeInfo.rowspan > 1) {
          tcPrParts.push('<w:vMerge w:val="restart"/>');
        } else if (mergeInfo?.kind === 'vContinue') {
          tcPrParts.push('<w:vMerge/>');
        }

        const isHeaderRow = r < headerRows;
        const isHeaderCol = c < headerColumns;
        const cellBgHex = normalizeHexColor(visualMeta?.cellBackgrounds[r]?.[c]);
        if (cellBgHex) {
          tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${cellBgHex}"/>`);
        } else if (isHeaderRow) {
          tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${headerRowBg}"/>`);
        } else if (isHeaderCol) {
          tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${headerColBg}"/>`);
        }

        const cellVAlign = visualMeta?.cellVerticalAligns[r]?.[c];
        if (cellVAlign === 'middle') {
          tcPrParts.push('<w:vAlign w:val="center"/>');
        } else if (cellVAlign === 'bottom') {
          tcPrParts.push('<w:vAlign w:val="bottom"/>');
        }

        const styledCellParas =
          mergeInfo?.kind === 'vContinue' ? undefined : visualMeta?.cellParagraphs[r]?.[c];
        if (styledCellParas && styledCellParas.length > 0) {
          const cellParaXml = styledCellParas
            .map((cp) => {
              const firstRun = cp.runs.find((run) => run.text.length > 0);
              const markerXml = cp.listLabel
                ? buildDocxRunXml(`${cp.listLabel} `, {
                    bold: firstRun?.bold ?? cp.bold ?? (isHeaderRow || isHeaderCol),
                    italic: firstRun?.italic ?? cp.italic,
                    color: firstRun?.color ?? cp.color,
                    fontSize: firstRun?.fontSize ?? cp.fontSize ?? table.fontSize ?? 10.5,
                  })
                : '';
              const runsXml = cp.runs
                .filter((run) => run.text.length > 0)
                .map((run) =>
                  buildDocxRunXml(run.text, {
                    bold: run.bold ?? cp.bold ?? (isHeaderRow || isHeaderCol),
                    italic: run.italic ?? cp.italic,
                    color: run.color ?? cp.color,
                    fontSize: run.fontSize ?? cp.fontSize ?? table.fontSize ?? 10.5,
                  }),
                )
                .join('');
              const pAlign =
                cp.align === 'center'
                  ? '<w:pPr><w:jc w:val="center"/></w:pPr>'
                  : cp.align === 'right'
                    ? '<w:pPr><w:jc w:val="right"/></w:pPr>'
                    : '';
              return `<w:p>${pAlign}${markerXml}${runsXml}</w:p>`;
            })
            .join('');
          cells.push(`<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr>${cellParaXml}</w:tc>`);
        } else {
          const cellValue = mergeInfo?.kind === 'vContinue' ? '' : (row[c] ?? '');
          const pContent = cellValue
            ? buildDocxRunXml(cellValue, {
                bold: isHeaderRow || isHeaderCol,
                fontSize: table.fontSize ?? 10.5,
              })
            : '';
          cells.push(`<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr><w:p>${pContent}</w:p></w:tc>`);
        }
      }
      return `<w:tr>${cells.join('')}</w:tr>`;
    })
    .join('');

  return (
    `<w:tbl>` +
    `<w:tblPr>` +
    `<w:tblW w:w="0" w:type="auto"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:left w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:bottom w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:right w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:insideH w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `<w:insideV w:val="single" w:sz="4" w:space="0" w:color="${borderColor}"/>` +
    `</w:tblBorders>` +
    `</w:tblPr>` +
    `<w:tblGrid>${gridCols}</w:tblGrid>` +
    `${trList}` +
    `</w:tbl>`
  );
}

export async function convertIworkToDocx(
  doc: IworkDocument,
  templateBuffer?: ArrayBuffer,
): Promise<ArrayBuffer> {
  const baseBuffer = templateBuffer ?? (await fetchBlankTemplate('docx'));
  const entries = unzipSync(new Uint8Array(baseBuffer));
  const documentXml = strFromU8(entries['word/document.xml']);

  const sectMatch = /<w:sectPr[\s\S]*<\/w:sectPr>/.exec(documentXml);
  const sectPr =
    sectMatch?.[0] ??
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:gutter="0" w:header="709" w:footer="709"/></w:sectPr>';
  const openTagMatch = /<w:document[^>]*>/.exec(documentXml);
  const openDocTag =
    openTagMatch?.[0] ??
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">';

  const bodyParts: string[] = [];
  const scenes = doc.scenes.length ? doc.scenes : [];

  scenes.forEach((scene, sceneIdx) => {
    if (sceneIdx > 0) {
      bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
    if (doc.kind !== 'pages' && scene.name) {
      bodyParts.push(
        `<w:p>${buildDocxRunXml(scene.name, { bold: true, fontSize: 13 })}</w:p>`,
      );
    }
    const items = sortSceneItems(scene);
    for (const entry of items) {
      if (entry.kind === 'block') {
        bodyParts.push(...buildDocxParagraphsForBlock(entry.item));
      } else {
        const tbl = buildDocxTable(entry.item);
        if (tbl) {
          bodyParts.push(tbl);
          bodyParts.push('<w:p/>');
        }
      }
    }
    for (const note of scene.notes ?? []) {
      if (note.trim()) {
        bodyParts.push(
          `<w:p>${buildDocxRunXml(note, { italic: true, color: '#475569', fontSize: 9.5 })}</w:p>`,
        );
      }
    }
  });

  if (bodyParts.length === 0) {
    const fallbackText = doc.title?.trim();
    bodyParts.push(
      fallbackText ? `<w:p>${buildDocxRunXml(fallbackText, {})}</w:p>` : '<w:p/>',
    );
  }

  const nextDocumentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `${openDocTag}<w:body>${bodyParts.join('')}${sectPr}</w:body></w:document>`;

  entries['word/document.xml'] = encodeXmlBytes(nextDocumentXml);
  return rezipEntries(entries);
}

function colIndexToName(index: number): string {
  let n = index;
  let name = '';
  while (n >= 0) {
    name = String.fromCharCode((n % 26) + 65) + name;
    n = Math.floor(n / 26) - 1;
  }
  return name;
}

function sanitizeSheetName(rawName: string, usedNames: Set<string>, fallbackIndex: number): string {
  let cleaned = stripInvalidXmlChars(rawName || '')
    .replace(/[\[\]:*?\/\\]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!cleaned) cleaned = `Sheet${fallbackIndex}`;
  if (cleaned.length > 31) cleaned = cleaned.slice(0, 31).trim();

  let candidate = cleaned || `Sheet${fallbackIndex}`;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const tag = ` (${suffix})`;
    const stem = cleaned.slice(0, Math.max(1, 31 - tag.length)).trimEnd();
    candidate = `${stem}${tag}`;
    suffix += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function buildXlsxCellXml(ref: string, rawValue: string): string {
  if (!rawValue) return '';
  const trimmed = rawValue.trim();
  if (NUMERIC_CELL_RE.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      return `<c r="${ref}" t="n"><v>${trimmed}</v></c>`;
    }
  }
  return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(rawValue)}</t></is></c>`;
}

function buildXlsxWorksheetXml(scene: IworkScene | null): string {
  const rowXmls: string[] = [];
  const mergeRefs: string[] = [];
  const colWidths = new Map<number, number>();
  let currentRow = 0;
  let maxCol = 0;

  if (scene) {
    if (scene.tables.length > 0) {
      scene.tables.forEach((table, tableIdx) => {
        if (tableIdx > 0) currentRow += 1;
        const startRow = currentRow;
        const rows = table.rows ?? [];
        const colCount = Math.max(
          1,
          rows.reduce((max, row) => Math.max(max, row.length), 0),
          table.columnWidths?.length ?? 0,
        );
        maxCol = Math.max(maxCol, colCount - 1);

        if (table.columnWidths) {
          table.columnWidths.forEach((px, idx) => {
            if (px > 0) {
              const charWidth = Math.min(60, Math.max(8, Math.round((px / 7) * 10) / 10));
              colWidths.set(idx, Math.max(colWidths.get(idx) ?? 0, charWidth));
            }
          });
        }

        for (let r = 0; r < rows.length; r += 1) {
          const excelRow = startRow + r + 1;
          const cells: string[] = [];
          const row = rows[r] ?? [];
          for (let c = 0; c < row.length; c += 1) {
            const val = row[c] ?? '';
            if (val !== '') {
              cells.push(buildXlsxCellXml(`${colIndexToName(c)}${excelRow}`, val));
            }
          }
          if (cells.length > 0) {
            rowXmls.push(`<row r="${excelRow}">${cells.join('')}</row>`);
          }
        }

        for (const merge of table.merges ?? []) {
          const r1 = startRow + Math.max(0, merge.row) + 1;
          const c1 = Math.max(0, merge.col);
          const r2 = r1 + Math.max(1, merge.rowspan) - 1;
          const c2 = c1 + Math.max(1, merge.colspan) - 1;
          maxCol = Math.max(maxCol, c2);
          if (r2 > r1 || c2 > c1) {
            mergeRefs.push(`${colIndexToName(c1)}${r1}:${colIndexToName(c2)}${r2}`);
          }
        }

        currentRow = startRow + rows.length;
      });
    } else if (scene.blocks.length > 0) {
      for (const block of scene.blocks) {
        const lines = (block.text ?? '').split(/\r?\n/).filter((line) => line.length > 0);
        for (const line of lines) {
          currentRow += 1;
          rowXmls.push(
            `<row r="${currentRow}">${buildXlsxCellXml(`A${currentRow}`, line)}</row>`,
          );
        }
      }
    }
  }

  const maxRow = Math.max(1, currentRow);
  const dimensionRef =
    currentRow === 0 && maxCol === 0
      ? 'A1'
      : `A1:${colIndexToName(maxCol)}${maxRow}`;

  const colsXml =
    colWidths.size > 0
      ? `<cols>${[...colWidths.entries()]
          .sort(([a], [b]) => a - b)
          .map(
            ([idx, width]) =>
              `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`,
          )
          .join('')}</cols>`
      : '';

  const mergeXml =
    mergeRefs.length > 0
      ? `<mergeCells count="${mergeRefs.length}">${mergeRefs
          .map((ref) => `<mergeCell ref="${ref}"/>`)
          .join('')}</mergeCells>`
      : '';

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<dimension ref="${dimensionRef}"/>` +
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0"/></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="18"/>` +
    `${colsXml}` +
    `<sheetData>${rowXmls.join('')}</sheetData>` +
    `${mergeXml}` +
    `</worksheet>`
  );
}

export async function convertIworkToXlsx(
  doc: IworkDocument,
  templateBuffer?: ArrayBuffer,
): Promise<ArrayBuffer> {
  const baseBuffer = templateBuffer ?? (await fetchBlankTemplate('xlsx'));
  const entries = unzipSync(new Uint8Array(baseBuffer));

  for (const key of Object.keys(entries)) {
    if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(key)) {
      delete entries[key];
    }
  }

  const scenes: Array<IworkScene | null> = doc.scenes.length > 0 ? doc.scenes : [null];
  const usedNames = new Set<string>();
  const sheetEntries: Array<{ name: string; id: number; rId: string; path: string }> = [];

  scenes.forEach((scene, idx) => {
    const num = idx + 1;
    const name = sanitizeSheetName(scene?.name || `Sheet${num}`, usedNames, num);
    const rId = `rId${num + 2}`;
    const relTarget = `worksheets/sheet${num}.xml`;
    entries[`xl/${relTarget}`] = encodeXmlBytes(buildXlsxWorksheetXml(scene));
    sheetEntries.push({ name, id: num, rId, path: relTarget });
  });

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView xWindow="0" yWindow="0" windowWidth="25200" windowHeight="11985"/></bookViews>` +
    `<sheets>${sheetEntries
      .map(
        (s) =>
          `<sheet name="${escapeXml(s.name)}" sheetId="${s.id}" r:id="${s.rId}"/>`,
      )
      .join('')}</sheets>` +
    `</workbook>`;
  entries['xl/workbook.xml'] = encodeXmlBytes(workbookXml);

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>` +
    `${sheetEntries
      .map(
        (s) =>
          `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.path}"/>`,
      )
      .join('')}` +
    `</Relationships>`;
  entries['xl/_rels/workbook.xml.rels'] = encodeXmlBytes(workbookRelsXml);

  let contentTypes = strFromU8(entries['[Content_Types].xml']);
  contentTypes = contentTypes.replace(
    /<Override\s+PartName="\/xl\/worksheets\/sheet\d+\.xml"[^>]*\/>\s*/gi,
    '',
  );
  const sheetOverrides = sheetEntries
    .map(
      (s) =>
        `<Override PartName="/xl/${s.path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  contentTypes = contentTypes.replace('</Types>', `${sheetOverrides}</Types>`);
  entries['[Content_Types].xml'] = encodeXmlBytes(contentTypes);

  return rezipEntries(entries);
}

function clampEmu(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function buildPptxShapeXml(
  shapeId: number,
  block: IworkTextBlock,
  scaleX: number,
  scaleY: number,
): string {
  const x = clampEmu((block.x ?? 0) * scaleX, 0, PPTX_SLIDE_CX - 180000);
  const y = clampEmu((block.y ?? 0) * scaleY, 0, PPTX_SLIDE_CY - 180000);
  const cx = clampEmu((block.width || 300) * scaleX, 360000, PPTX_SLIDE_CX - x);
  const cy = clampEmu((block.height || 60) * scaleY, 240000, PPTX_SLIDE_CY - y);

  const algn =
    block.align === 'center' ? 'ctr' : block.align === 'right' ? 'r' : 'l';
  const anchor =
    block.verticalAlign === 'middle'
      ? 'ctr'
      : block.verticalAlign === 'bottom'
        ? 'b'
        : 't';

  const makeRun = (
    text: string,
    opts: { bold?: boolean; italic?: boolean; color?: string; fontSize?: number },
  ) => {
    const attrs: string[] = ['lang="ko-KR"', 'dirty="0"'];
    if (opts.bold) attrs.push('b="1"');
    if (opts.italic) attrs.push('i="1"');
    if (opts.fontSize && Number.isFinite(opts.fontSize) && opts.fontSize > 0) {
      const sz = Math.max(800, Math.min(9600, Math.round(opts.fontSize * 100)));
      attrs.push(`sz="${sz}"`);
    }
    const hex = normalizeHexColor(opts.color) ?? '172033';
    return `<a:r><a:rPr ${attrs.join(' ')}><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`;
  };

  let pXmlList: string[];
  if (block.paragraphs && block.paragraphs.length > 0) {
    pXmlList = block.paragraphs.map((para) => {
      const runs: string[] = [];
      if (para.bullet) {
        runs.push(
          makeRun('• ', {
            bold: para.bold ?? block.bold,
            italic: para.italic ?? block.italic,
            color: para.color ?? block.color,
            fontSize: block.fontSize,
          }),
        );
      }
      for (const r of para.runs) {
        if (!r.text) continue;
        runs.push(
          makeRun(r.text, {
            bold: r.bold ?? para.bold ?? block.bold,
            italic: r.italic ?? para.italic ?? block.italic,
            color: r.color ?? para.color ?? block.color,
            fontSize: block.fontSize,
          }),
        );
      }
      return `<a:p><a:pPr algn="${algn}"/>${runs.join('')}<a:endParaRPr lang="ko-KR" dirty="0"/></a:p>`;
    });
  } else {
    const lines = (block.text ?? '').split(/\r?\n/);
    pXmlList = lines.map((line) => {
      const run = line
        ? makeRun(line, {
            bold: block.bold,
            italic: block.italic,
            color: block.color,
            fontSize: block.fontSize,
          })
        : '';
      return `<a:p><a:pPr algn="${algn}"/>${run}<a:endParaRPr lang="ko-KR" dirty="0"/></a:p>`;
    });
  }

  return (
    `<p:sp>` +
    `<p:nvSpPr><p:cNvPr id="${shapeId}" name="TextBox ${shapeId}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>` +
    `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>` +
    `</p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" anchor="${anchor}"/><a:lstStyle/>${pXmlList.join('')}</p:txBody>` +
    `</p:sp>`
  );
}

function buildPptxTableXml(
  shapeId: number,
  table: IworkTable,
  scaleX: number,
  scaleY: number,
): string {
  const rows = table.rows ?? [];
  if (rows.length === 0) return '';
  const colCount = Math.max(
    1,
    rows.reduce((max, row) => Math.max(max, row.length), 0),
    table.columnWidths?.length ?? 0,
  );
  const merges = buildTableMergeLookup(table, rows.length, colCount);

  const x = clampEmu((table.x ?? 0) * scaleX, 0, PPTX_SLIDE_CX - 360000);
  const y = clampEmu((table.y ?? 0) * scaleY, 0, PPTX_SLIDE_CY - 360000);
  const cx = clampEmu(
    (table.width ?? colCount * 100) * scaleX,
    900000,
    PPTX_SLIDE_CX - x,
  );
  const cy = clampEmu(
    (table.height ?? rows.length * 32) * scaleY,
    360000,
    PPTX_SLIDE_CY - y,
  );

  const rawColWidths = Array.from({ length: colCount }, (_, idx) => {
    const px = table.columnWidths?.[idx];
    return px && px > 0 ? Math.round(px * scaleX) : Math.round(cx / colCount);
  });
  const totalColW = rawColWidths.reduce((s, w) => s + w, 0) || cx;
  const normalizedColW = rawColWidths.map((w) => Math.max(120000, Math.round((w / totalColW) * cx)));
  const gridCols = normalizedColW.map((w) => `<a:gridCol w="${w}"/>`).join('');

  const rowHeight = Math.max(240000, Math.round(cy / rows.length));
  const headerRows = table.headerRows ?? 0;
  const headerCols = table.headerColumns ?? 0;
  const fontSz = Math.max(900, Math.min(4800, Math.round((table.fontSize ?? 11) * 100)));

  const trList = rows
    .map((row, r) => {
      const cells = Array.from({ length: colCount }, (_, c) => {
        const merge = merges.get(`${r}:${c}`);
        const attrs: string[] = [];
        if (merge?.kind === 'origin') {
          if (merge.colspan > 1) attrs.push(`gridSpan="${merge.colspan}"`);
          if (merge.rowspan > 1) attrs.push(`rowSpan="${merge.rowspan}"`);
        } else if (merge?.kind === 'vContinue') {
          attrs.push('vMerge="1"');
        } else if (merge?.kind === 'hSkip') {
          attrs.push('hMerge="1"');
        }

        const isHeader = r < headerRows || c < headerCols;
        const text = merge && merge.kind !== 'origin' ? '' : (row[c] ?? '');
        const runXml = text
          ? `<a:r><a:rPr lang="ko-KR" sz="${fontSz}"${isHeader ? ' b="1"' : ''} dirty="0"><a:solidFill><a:srgbClr val="172033"/></a:solidFill></a:rPr><a:t>${escapeXml(text)}</a:t></a:r>`
          : '';
        const fill = isHeader
          ? '<a:solidFill><a:srgbClr val="F1F5F9"/></a:solidFill>'
          : '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>';
        const border = '<a:ln w="12700"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>';

        return (
          `<a:tc${attrs.length ? ` ${attrs.join(' ')}` : ''}>` +
          `<a:txBody><a:bodyPr/><a:lstStyle/><a:p>${runXml}<a:endParaRPr lang="ko-KR" dirty="0"/></a:p></a:txBody>` +
          `<a:tcPr>${border.replace('<a:ln', '<a:lnL').replace('</a:ln>', '</a:lnL>')}` +
          `${border.replace('<a:ln', '<a:lnR').replace('</a:ln>', '</a:lnR>')}` +
          `${border.replace('<a:ln', '<a:lnT').replace('</a:ln>', '</a:lnT>')}` +
          `${border.replace('<a:ln', '<a:lnB').replace('</a:ln>', '</a:lnB>')}${fill}</a:tcPr>` +
          `</a:tc>`
        );
      }).join('');
      return `<a:tr h="${rowHeight}">${cells}</a:tr>`;
    })
    .join('');

  return (
    `<p:graphicFrame>` +
    `<p:nvGraphicFramePr><p:cNvPr id="${shapeId}" name="Table ${shapeId}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
    `<a:tbl><a:tblPr firstRow="${headerRows > 0 ? 1 : 0}" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${trList}</a:tbl>` +
    `</a:graphicData></a:graphic>` +
    `</p:graphicFrame>`
  );
}

function buildPptxSlideXml(scene: IworkScene | null): string {
  const sceneW = scene && scene.width > 0 ? scene.width : 1024;
  const sceneH = scene && scene.height > 0 ? scene.height : 768;
  const scaleX = PPTX_SLIDE_CX / sceneW;
  const scaleY = PPTX_SLIDE_CY / sceneH;

  const shapes: string[] = [];
  let nextId = 2;
  if (scene) {
    for (const entry of sortSceneItems(scene)) {
      if (entry.kind === 'block') {
        shapes.push(buildPptxShapeXml(nextId++, entry.item, scaleX, scaleY));
      } else {
        const tbl = buildPptxTableXml(nextId++, entry.item, scaleX, scaleY);
        if (tbl) shapes.push(tbl);
      }
    }
  }

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld><p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `${shapes.join('')}` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`
  );
}

export async function convertIworkToPptx(
  doc: IworkDocument,
  templateBuffer?: ArrayBuffer,
): Promise<ArrayBuffer> {
  const baseBuffer = templateBuffer ?? (await fetchBlankTemplate('pptx'));
  const entries = unzipSync(new Uint8Array(baseBuffer));

  for (const key of Object.keys(entries)) {
    if (/^ppt\/slides\/(?:_rels\/)?slide\d+\.xml(?:\.rels)?$/i.test(key)) {
      delete entries[key];
    }
  }

  const scenes: Array<IworkScene | null> = doc.scenes.length > 0 ? doc.scenes : [null];
  const slideRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
    `</Relationships>`;

  const slideMeta: Array<{ id: number; rId: string; partPath: string; relTarget: string }> = [];
  scenes.forEach((scene, idx) => {
    const num = idx + 1;
    const partPath = `ppt/slides/slide${num}.xml`;
    entries[partPath] = encodeXmlBytes(buildPptxSlideXml(scene));
    entries[`ppt/slides/_rels/slide${num}.xml.rels`] = encodeXmlBytes(slideRelsXml);
    slideMeta.push({
      id: 256 + idx,
      rId: `rId${100 + num}`,
      partPath,
      relTarget: `slides/slide${num}.xml`,
    });
  });

  let presXml = strFromU8(entries['ppt/presentation.xml']);
  const sldIdLst = `<p:sldIdLst>${slideMeta
    .map((s) => `<p:sldId id="${s.id}" r:id="${s.rId}"/>`)
    .join('')}</p:sldIdLst>`;
  if (/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/.test(presXml)) {
    presXml = presXml.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/, sldIdLst);
  } else {
    presXml = presXml.replace('</p:sldMasterIdLst>', `</p:sldMasterIdLst>${sldIdLst}`);
  }
  entries['ppt/presentation.xml'] = encodeXmlBytes(presXml);

  let presRels = strFromU8(entries['ppt/_rels/presentation.xml.rels']);
  presRels = presRels.replace(
    /<Relationship\b[^>]*Type="http:\/\/schemas\.openxmlformats\.org\/officeDocument\/2006\/relationships\/slide"[^>]*\/>\s*/gi,
    '',
  );
  const slideRelTags = slideMeta
    .map(
      (s) =>
        `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${s.relTarget}"/>`,
    )
    .join('');
  presRels = presRels.replace('</Relationships>', `${slideRelTags}</Relationships>`);
  entries['ppt/_rels/presentation.xml.rels'] = encodeXmlBytes(presRels);

  let contentTypes = strFromU8(entries['[Content_Types].xml']);
  contentTypes = contentTypes.replace(
    /<Override\s+PartName="\/ppt\/slides\/slide\d+\.xml"[^>]*\/>\s*/gi,
    '',
  );
  const slideOverrides = slideMeta
    .map(
      (s) =>
        `<Override PartName="/${s.partPath}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )
    .join('');
  contentTypes = contentTypes.replace('</Types>', `${slideOverrides}</Types>`);
  entries['[Content_Types].xml'] = encodeXmlBytes(contentTypes);

  return rezipEntries(entries);
}

function replaceExtension(filename: string, ext: 'docx' | 'xlsx' | 'pptx'): string {
  const trimmed = filename.trim() || '문서';
  const dot = trimmed.lastIndexOf('.');
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  return `${stem}.${ext}`;
}

function targetExtForKind(kind: IworkKind): 'docx' | 'xlsx' | 'pptx' {
  if (kind === 'pages') return 'docx';
  if (kind === 'numbers') return 'xlsx';
  return 'pptx';
}

export async function convertIworkToOffice(
  doc: IworkDocument,
  originalFilename: string,
): Promise<ConvertedOfficeDocument> {
  const ext = targetExtForKind(doc.kind);
  const filename = replaceExtension(originalFilename, ext);

  const rawBuffer =
    ext === 'docx'
      ? await convertIworkToDocx(doc)
      : ext === 'xlsx'
        ? await convertIworkToXlsx(doc)
        : await convertIworkToPptx(doc);

  const rawBlob = new Blob([rawBuffer], { type: MIME_BY_EXT[ext] });
  const validatedBlob = await validateAndSanitizeOfficeBlob(rawBlob, filename);
  const finalBuffer =
    validatedBlob === rawBlob ? rawBuffer : await validatedBlob.arrayBuffer();

  return {
    filename,
    ext,
    buffer: finalBuffer,
    blob: validatedBlob,
  };
}
