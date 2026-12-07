import { unzipSync } from 'fflate';
import {
  DEFAULT_IWORK_PARSE_LIMITS,
  decompressIwaFile,
  type IworkDocument,
  type IworkScene,
  type IworkTable,
  type IworkTextBlock,
} from 'iwork-viewer';
import * as keynoteArchivesNamespace from 'keynote-archives';

type IworkTextParagraph = NonNullable<IworkTextBlock['paragraphs']>[number];

interface KeynoteArchivesNamespace {
  TSPArchiveMessages: {
    ArchiveInfo: {
      fromBinary(bytes: Uint8Array): {
        identifier?: bigint | number;
        messageInfos?: Array<{ type: number; length: bigint | number }>;
      };
    };
  };
  KeynoteArchives: Record<number, { fromBinary(bytes: Uint8Array): Record<string, unknown> } | undefined>;
}

const keynoteArchivesModule = (
  'default' in keynoteArchivesNamespace && keynoteArchivesNamespace.default
    ? keynoteArchivesNamespace.default
    : keynoteArchivesNamespace
) as unknown as KeynoteArchivesNamespace;

const { TSPArchiveMessages, KeynoteArchives } = keynoteArchivesModule;

export interface PagesStyledRun {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  bulletPrefix?: boolean;
}

export interface PagesStyledParagraph {
  runs: PagesStyledRun[];
  bullet?: boolean;
  listLabel?: string;
  listLevel?: number;
  align?: 'left' | 'center' | 'right';
  color?: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  spaceBefore?: number;
  spaceAfter?: number;
  headingId?: string;
  headingTitle?: string;
}

export interface PagesTableVisualMeta {
  cellBackgrounds: (string | undefined)[][];
  cellVerticalAligns: ('top' | 'middle' | 'bottom' | undefined)[][];
  cellParagraphs: (PagesStyledParagraph[] | undefined)[][];
}

export type PagesFlowItem =
  | { kind: 'paragraph'; paragraph: PagesStyledParagraph }
  | { kind: 'table'; table: IworkTable; meta: PagesTableVisualMeta };

export interface PagesSectionHeading {
  id: string;
  title: string;
}

export interface PagesFlowDocument {
  title: string;
  items: PagesFlowItem[];
  headings: PagesSectionHeading[];
  model: IworkDocument;
}

interface RawIwaObject {
  id: number;
  file: string;
  messages: Array<{ type: number; payload: Uint8Array }>;
}

interface ResolvedTextStyle {
  name?: string;
  styleIdentifier?: string;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  color?: string;
  align?: 'left' | 'center' | 'right';
  spaceBefore?: number;
  spaceAfter?: number;
}

interface ResolvedListStyle {
  labelTypes: number[];
  numberTypes: number[];
  strings: string[];
  indents: number[];
  tieredNumbers: boolean[];
}

interface PairAttributeEntry {
  characterIndex: number;
  first: number;
  second: number;
}

interface ListProgressState {
  lastStyleId: number | undefined;
  counters: number[];
}

const tableVisualMetaMap = new WeakMap<IworkTable, PagesTableVisualMeta>();

export function getPagesTableMeta(table: IworkTable): PagesTableVisualMeta | undefined {
  return tableVisualMetaMap.get(table);
}

function readVarint(buf: Uint8Array, startPos: number): [number, number] {
  let res = 0;
  let shift = 0;
  let pos = startPos;
  while (pos < buf.length) {
    const b = buf[pos++];
    res += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [res, pos];
    shift += 7;
    if (shift > 56) throw new Error('Invalid IWA varint');
  }
  throw new Error('Unexpected end of IWA stream');
}

function refId(ref: unknown): number | undefined {
  if (!ref || typeof ref !== 'object') return undefined;
  const id = (ref as { identifier?: unknown }).identifier;
  if (typeof id === 'bigint') return Number(id);
  if (typeof id === 'number' && Number.isFinite(id)) return id;
  return undefined;
}

function rgbaToHex(colorObj: unknown): string | undefined {
  if (!colorObj || typeof colorObj !== 'object') return undefined;
  const c = colorObj as { r?: unknown; g?: unknown; b?: unknown; a?: unknown };
  if (typeof c.r !== 'number' || typeof c.g !== 'number' || typeof c.b !== 'number') {
    return undefined;
  }
  if (typeof c.a === 'number' && c.a <= 0.01) return undefined;
  const toHex = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * 255)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(c.r)}${toHex(c.g)}${toHex(c.b)}`.toUpperCase();
}

function alignmentFromCode(code: unknown): 'left' | 'center' | 'right' | undefined {
  if (code === 0 || code === 3) return 'left';
  if (code === 1) return 'right';
  if (code === 2) return 'center';
  return undefined;
}

function verticalAlignmentFromCode(code: unknown): 'top' | 'middle' | 'bottom' | undefined {
  if (code === 0) return 'top';
  if (code === 1) return 'middle';
  if (code === 2) return 'bottom';
  return undefined;
}

function decodeMessage(
  rawMap: Map<number, RawIwaObject>,
  decodedCache: Map<string, Record<string, unknown> | null>,
  id: number | undefined,
  preferredType?: number,
): { type: number; data: Record<string, unknown> } | null {
  if (id == null) return null;
  const obj = rawMap.get(id);
  if (!obj || obj.messages.length === 0) return null;
  const msg =
    (preferredType != null
      ? obj.messages.find((m) => m.type === preferredType)
      : undefined) ?? obj.messages[0];
  const cacheKey = `${id}:${msg.type}`;
  if (decodedCache.has(cacheKey)) {
    const cached = decodedCache.get(cacheKey) ?? null;
    return cached ? { type: msg.type, data: cached } : null;
  }
  const decoder = KeynoteArchives[msg.type];
  if (!decoder) {
    decodedCache.set(cacheKey, null);
    return null;
  }
  try {
    const data = decoder.fromBinary(msg.payload);
    decodedCache.set(cacheKey, data);
    return { type: msg.type, data };
  } catch {
    decodedCache.set(cacheKey, null);
    return null;
  }
}

function resolveTextStyle(
  rawMap: Map<number, RawIwaObject>,
  decodedCache: Map<string, Record<string, unknown> | null>,
  styleCache: Map<number, ResolvedTextStyle>,
  styleId: number | undefined,
  depth = 0,
): ResolvedTextStyle {
  if (styleId == null || depth > 8) return {};
  const cached = styleCache.get(styleId);
  if (cached) return cached;

  const decoded = decodeMessage(rawMap, decodedCache, styleId);
  if (!decoded) return {};
  const data = decoded.data as {
    super?: {
      name?: string;
      styleIdentifier?: string;
      parent?: unknown;
    };
    charProperties?: {
      bold?: boolean;
      italic?: boolean;
      fontSize?: number;
      fontColor?: unknown;
    };
    paraProperties?: {
      alignment?: number;
      spaceBefore?: number;
      spaceAfter?: number;
    };
  };

  const parentId = refId(data.super?.parent);
  const base = parentId
    ? resolveTextStyle(rawMap, decodedCache, styleCache, parentId, depth + 1)
    : {};

  const cp = data.charProperties;
  const pp = data.paraProperties;

  const merged: ResolvedTextStyle = {
    name: data.super?.name || base.name,
    styleIdentifier: data.super?.styleIdentifier || base.styleIdentifier,
    bold: cp?.bold !== undefined ? Boolean(cp.bold) : base.bold,
    italic: cp?.italic !== undefined ? Boolean(cp.italic) : base.italic,
    fontSize:
      typeof cp?.fontSize === 'number' && cp.fontSize > 0 ? cp.fontSize : base.fontSize,
    color: rgbaToHex(cp?.fontColor) ?? base.color,
    align: alignmentFromCode(pp?.alignment) ?? base.align,
    spaceBefore:
      typeof pp?.spaceBefore === 'number' ? pp.spaceBefore : base.spaceBefore,
    spaceAfter:
      typeof pp?.spaceAfter === 'number' ? pp.spaceAfter : base.spaceAfter,
  };

  styleCache.set(styleId, merged);
  return merged;
}

function resolveListStyle(
  rawMap: Map<number, RawIwaObject>,
  decodedCache: Map<string, Record<string, unknown> | null>,
  listStyleCache: Map<number, ResolvedListStyle>,
  listStyleId: number | undefined,
  depth = 0,
): ResolvedListStyle | null {
  if (listStyleId == null || depth > 8) return null;
  const cached = listStyleCache.get(listStyleId);
  if (cached) return cached;

  const decoded = decodeMessage(rawMap, decodedCache, listStyleId, 2023);
  if (!decoded || decoded.type !== 2023) return null;

  const data = decoded.data as {
    super?: { parent?: unknown };
    labelTypes?: unknown[];
    numberTypes?: unknown[];
    strings?: unknown[];
    indents?: unknown[];
    tieredNumbers?: unknown[];
  };

  const parentId = refId(data.super?.parent);
  const base = parentId
    ? resolveListStyle(rawMap, decodedCache, listStyleCache, parentId, depth + 1)
    : null;

  const pickArray = <T>(
    current: unknown[] | undefined,
    fallback: T[] | undefined,
    mapItem: (val: unknown) => T,
  ): T[] => {
    if (Array.isArray(current) && current.length > 0) return current.map(mapItem);
    return fallback ? [...fallback] : [];
  };

  const resolved: ResolvedListStyle = {
    labelTypes: pickArray(data.labelTypes, base?.labelTypes, (v) => Number(v ?? 0)),
    numberTypes: pickArray(data.numberTypes, base?.numberTypes, (v) => Number(v ?? 0)),
    strings: pickArray(data.strings, base?.strings, (v) => String(v ?? '')),
    indents: pickArray(data.indents, base?.indents, (v) => Number(v ?? 0)),
    tieredNumbers: pickArray(data.tieredNumbers, base?.tieredNumbers, (v) => Boolean(v)),
  };

  listStyleCache.set(listStyleId, resolved);
  return resolved;
}

function toRoman(num: number, upper: boolean): string {
  if (num <= 0 || num >= 4000) return String(num);
  const table: Array<[number, string]> = [
    [1000, 'M'],
    [900, 'CM'],
    [500, 'D'],
    [400, 'CD'],
    [100, 'C'],
    [90, 'XC'],
    [50, 'L'],
    [40, 'XL'],
    [10, 'X'],
    [9, 'IX'],
    [5, 'V'],
    [4, 'IV'],
    [1, 'I'],
  ];
  let rem = Math.floor(num);
  let out = '';
  for (const [val, sym] of table) {
    while (rem >= val) {
      out += sym;
      rem -= val;
    }
  }
  return upper ? out : out.toLowerCase();
}

function toAlpha(num: number, upper: boolean): string {
  if (num <= 0) return String(num);
  let n = Math.floor(num);
  let out = '';
  while (n > 0) {
    n -= 1;
    out = String.fromCharCode((upper ? 65 : 97) + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function formatListNumber(
  counters: number[],
  level: number,
  numberType: number,
  tiered: boolean,
): string {
  const n = Math.max(1, counters[level] || 1);
  if (tiered && level > 0) {
    const parts: string[] = [];
    for (let i = 0; i <= level; i += 1) {
      parts.push(String(Math.max(1, counters[i] || 1)));
    }
    const core = parts.join('.');
    if (numberType % 3 === 1) return `(${core})`;
    if (numberType % 3 === 2) return `${core})`;
    return `${core}.`;
  }

  let token = String(n);
  if (numberType >= 3 && numberType <= 5) token = toRoman(n, true);
  else if (numberType >= 6 && numberType <= 8) token = toRoman(n, false);
  else if (numberType >= 9 && numberType <= 11) token = toAlpha(n, true);
  else if (numberType >= 12 && numberType <= 14) token = toAlpha(n, false);

  const styleMod = numberType % 3;
  if (styleMod === 1) return `(${token})`;
  if (styleMod === 2) return `${token})`;
  return `${token}.`;
}

function extractPairEntries(rawEntries: unknown): PairAttributeEntry[] {
  if (!Array.isArray(rawEntries)) return [];
  return rawEntries
    .map((entry) => {
      const e = entry as { characterIndex?: unknown; first?: unknown; second?: unknown };
      const ch =
        typeof e.characterIndex === 'bigint'
          ? Number(e.characterIndex)
          : typeof e.characterIndex === 'number'
            ? e.characterIndex
            : 0;
      return {
        characterIndex: ch,
        first: Number(e.first ?? 0),
        second: Number(e.second ?? 0),
      };
    })
    .sort((a, b) => a.characterIndex - b.characterIndex);
}

function findPairAt(
  entries: PairAttributeEntry[],
  charIndex: number,
): PairAttributeEntry | undefined {
  let result: PairAttributeEntry | undefined;
  for (const entry of entries) {
    if (entry.characterIndex <= charIndex) {
      result = entry;
    } else {
      break;
    }
  }
  return result;
}

interface StyleAttributeEntry {
  characterIndex: number;
  objectId: number | undefined;
}

function extractEntries(rawEntries: unknown): StyleAttributeEntry[] {
  if (!Array.isArray(rawEntries)) return [];
  return rawEntries
    .map((entry) => {
      const e = entry as { characterIndex?: unknown; object?: unknown };
      const ch =
        typeof e.characterIndex === 'bigint'
          ? Number(e.characterIndex)
          : typeof e.characterIndex === 'number'
            ? e.characterIndex
            : 0;
      return {
        characterIndex: ch,
        objectId: refId(e.object),
      };
    })
    .sort((a, b) => a.characterIndex - b.characterIndex);
}

function findStyleAt(
  entries: StyleAttributeEntry[],
  charIndex: number,
): number | undefined {
  let result: number | undefined;
  for (const entry of entries) {
    if (entry.characterIndex <= charIndex) {
      result = entry.objectId;
    } else {
      break;
    }
  }
  return result;
}

function buildStyledParagraphsForRange(
  fullText: string,
  rangeStart: number,
  rangeEnd: number,
  paraEntries: StyleAttributeEntry[],
  charEntries: StyleAttributeEntry[],
  resolveStyle: (id: number | undefined) => ResolvedTextStyle,
  fallbackStyle?: ResolvedTextStyle,
  listContext?: {
    listEntries: StyleAttributeEntry[];
    paraDataEntries: PairAttributeEntry[];
    paraStartEntries: PairAttributeEntry[];
    resolveList: (id: number | undefined) => ResolvedListStyle | null;
    state: ListProgressState;
  },
): PagesStyledParagraph[] {
  if (rangeEnd <= rangeStart) return [];
  const paragraphs: PagesStyledParagraph[] = [];

  let lineStart = rangeStart;
  while (lineStart <= rangeEnd) {
    let lineEnd = lineStart;
    while (
      lineEnd < rangeEnd &&
      fullText[lineEnd] !== '\n' &&
      fullText[lineEnd] !== '\r' &&
      fullText[lineEnd] !== '\u2028' &&
      fullText[lineEnd] !== '\u2029'
    ) {
      lineEnd += 1;
    }

    const rawSlice = fullText.slice(lineStart, lineEnd);
    const cleaned = rawSlice.replace(/\uFFFC/g, '');
    const paraStyleId = findStyleAt(paraEntries, lineStart);
    const pStyle = { ...fallbackStyle, ...resolveStyle(paraStyleId) };

    if (cleaned.length > 0 || (lineEnd < rangeEnd && paragraphs.length > 0)) {
      const runs: PagesStyledRun[] = [];
      let cursor = lineStart;
      while (cursor < lineEnd) {
        let nextBoundary = lineEnd;
        for (const ce of charEntries) {
          if (ce.characterIndex > cursor && ce.characterIndex < nextBoundary) {
            nextBoundary = ce.characterIndex;
            break;
          }
        }
        const segment = fullText.slice(cursor, nextBoundary).replace(/\uFFFC/g, '');
        if (segment.length > 0) {
          const charStyleId = findStyleAt(charEntries, cursor);
          const cStyle = charStyleId != null ? resolveStyle(charStyleId) : {};
          const bold = cStyle.bold ?? pStyle.bold;
          const italic = cStyle.italic ?? pStyle.italic;
          const color = cStyle.color ?? pStyle.color;
          const fontSize = cStyle.fontSize ?? pStyle.fontSize;
          const prev = runs[runs.length - 1];
          if (
            prev &&
            prev.bold === bold &&
            prev.italic === italic &&
            prev.color === color &&
            prev.fontSize === fontSize
          ) {
            prev.text += segment;
          } else {
            runs.push({
              text: segment,
              bold: bold || undefined,
              italic: italic || undefined,
              color,
              fontSize,
            });
          }
        }
        cursor = nextBoundary;
      }

      let listLabel: string | undefined;
      let listLevel: number | undefined;
      if (listContext && cleaned.trim().length > 0) {
        const listStyleId = findStyleAt(listContext.listEntries, lineStart);
        const listStyle = listContext.resolveList(listStyleId);
        const levelPair = findPairAt(listContext.paraDataEntries, lineStart);
        const level = Math.max(0, Math.min(8, (levelPair?.first ?? 0) & 0xff));
        const labelType = listStyle?.labelTypes[level] ?? 0;

        if (!listStyle || labelType === 0) {
          listContext.state.counters.fill(0);
          listContext.state.lastStyleId = listStyleId;
        } else {
          if (listContext.state.lastStyleId !== listStyleId) {
            listContext.state.counters.fill(0);
            listContext.state.lastStyleId = listStyleId;
          }
          const exactStart = listContext.paraStartEntries.find(
            (e) => e.characterIndex === lineStart,
          );
          if (exactStart && exactStart.first > 0) {
            listContext.state.counters[level] = exactStart.first;
          } else {
            listContext.state.counters[level] = (listContext.state.counters[level] || 0) + 1;
          }
          for (let sub = level + 1; sub < listContext.state.counters.length; sub += 1) {
            listContext.state.counters[sub] = 0;
          }
          listLevel = level;
          if (labelType === 1) {
            listLabel = '•';
          } else if (labelType === 2) {
            listLabel = listStyle.strings[level] || '•';
          } else if (labelType === 3) {
            const numType = listStyle.numberTypes[level] ?? 0;
            const tiered = listStyle.tieredNumbers[level] ?? false;
            listLabel = formatListNumber(
              listContext.state.counters,
              level,
              numType,
              tiered,
            );
          }
        }
      }

      const plainText = runs.map((r) => r.text).join('').trim();
      const firstRun = runs[0];
      const headingBold = Boolean(pStyle.bold ?? (runs.length === 1 && firstRun?.bold));
      const headingSize = pStyle.fontSize ?? (runs.length === 1 ? firstRun?.fontSize : undefined) ?? 0;
      const looksLikeHeading =
        !listLabel &&
        plainText.length > 0 &&
        plainText.length <= 60 &&
        ((pStyle.name && /heading|title|제목/i.test(pStyle.name)) ||
          (headingBold && headingSize >= 12.5));

      paragraphs.push({
        runs,
        listLabel,
        listLevel,
        align: pStyle.align,
        color: pStyle.color,
        bold: pStyle.bold,
        italic: pStyle.italic,
        fontSize: pStyle.fontSize,
        spaceBefore: pStyle.spaceBefore,
        spaceAfter: pStyle.spaceAfter,
        headingTitle: looksLikeHeading ? plainText : undefined,
      });
    }

    if (lineEnd >= rangeEnd) break;
    if (fullText[lineEnd] === '\r' && fullText[lineEnd + 1] === '\n') {
      lineStart = lineEnd + 2;
    } else {
      lineStart = lineEnd + 1;
    }
  }

  return paragraphs;
}

function decodeDecimal128(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 16 > bytes.length) return NaN;
  const exponent = ((bytes[offset + 15] & 0x7f) << 7) | (bytes[offset + 14] >> 1);
  let mantissa = bytes[offset + 14] & 1;
  for (let index = offset + 13; index >= offset; index -= 1) {
    mantissa = mantissa * 256 + bytes[index];
  }
  const signed = (bytes[offset + 15] & 0x80) !== 0 ? -mantissa : mantissa;
  return signed * 10 ** (exponent - 6176);
}

function formatNumericValue(value: number): string {
  if (!Number.isFinite(value)) return '';
  if (Object.is(value, -0)) return '0';
  const rounded = Math.round(value * 1e10) / 1e10;
  return String(rounded);
}

function formatAppleDate(secondsSince2001: number): string {
  if (!Number.isFinite(secondsSince2001)) return '';
  const appleEpochMs = Date.UTC(2001, 0, 1);
  const date = new Date(appleEpochMs + secondsSince2001 * 1000);
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function readHeaderSizes(
  rawMap: Map<number, RawIwaObject>,
  decodedCache: Map<string, Record<string, unknown> | null>,
  headerRef: unknown,
  count: number,
  defaultSize: number,
): number[] {
  const sizes = Array.from({ length: count }, () => defaultSize);
  if (!headerRef || typeof headerRef !== 'object') return sizes;

  const bucketIds: number[] = [];
  const directId = refId(headerRef);
  if (directId != null) bucketIds.push(directId);
  const buckets = (headerRef as { buckets?: unknown[] }).buckets;
  if (Array.isArray(buckets)) {
    for (const b of buckets) {
      const id = refId(b);
      if (id != null) bucketIds.push(id);
    }
  }

  for (const bucketId of bucketIds) {
    const decoded = decodeMessage(rawMap, decodedCache, bucketId, 6006);
    const headers = decoded?.data?.headers;
    if (!Array.isArray(headers)) continue;
    for (const h of headers) {
      const entry = h as { index?: unknown; size?: unknown };
      const idx = typeof entry.index === 'number' ? entry.index : Number(entry.index);
      const size = typeof entry.size === 'number' ? entry.size : Number(entry.size);
      if (Number.isInteger(idx) && idx >= 0 && idx < count && Number.isFinite(size) && size > 0) {
        sizes[idx] = size;
      }
    }
  }

  return sizes;
}

function readTableMerges(
  model: Record<string, unknown>,
  rowCount: number,
  colCount: number,
): NonNullable<IworkTable['merges']> {
  const merges: NonNullable<IworkTable['merges']> = [];
  const mergeOwner = model.mergeOwner as {
    formulaStore?: {
      formulas?: Array<{
        formula?: {
          aSTNodeArray?: {
            aSTNode?: Array<{
              aSTColonTract?: {
                absoluteColumn?: Array<{ rangeBegin?: number; rangeEnd?: number }>;
                absoluteRow?: Array<{ rangeBegin?: number; rangeEnd?: number }>;
              };
            }>;
          };
        };
      }>;
    };
  };

  for (const item of mergeOwner?.formulaStore?.formulas ?? []) {
    for (const node of item.formula?.aSTNodeArray?.aSTNode ?? []) {
      const tract = node.aSTColonTract;
      if (!tract) continue;
      const colRange = tract.absoluteColumn?.[0];
      const rowRange = tract.absoluteRow?.[0];
      if (!colRange || !rowRange) continue;

      const col = Math.max(0, Number(colRange.rangeBegin ?? 0));
      const colEnd = Math.min(colCount - 1, Number(colRange.rangeEnd ?? col));
      const row = Math.max(0, Number(rowRange.rangeBegin ?? 0));
      const rowEnd = Math.min(rowCount - 1, Number(rowRange.rangeEnd ?? row));
      const colspan = colEnd - col + 1;
      const rowspan = rowEnd - row + 1;
      if (row < rowCount && col < colCount && (rowspan > 1 || colspan > 1)) {
        merges.push({ row, col, rowspan, colspan });
      }
    }
  }
  return merges;
}

function decodePagesTable(
  tableInfoId: number,
  rawMap: Map<number, RawIwaObject>,
  decodedCache: Map<string, Record<string, unknown> | null>,
  styleCache: Map<number, ResolvedTextStyle>,
  listStyleCache: Map<number, ResolvedListStyle>,
): { table: IworkTable; meta: PagesTableVisualMeta } | null {
  const infoDecoded = decodeMessage(rawMap, decodedCache, tableInfoId, 6000);
  if (!infoDecoded) return null;

  const modelId = refId(infoDecoded.data.tableModel);
  const modelDecoded = decodeMessage(rawMap, decodedCache, modelId, 6001);
  if (!modelDecoded) return null;
  const model = modelDecoded.data;

  const rowCount = Math.max(0, Number(model.numberOfRows ?? 0));
  const colCount = Math.max(0, Number(model.numberOfColumns ?? 0));
  if (rowCount === 0 || colCount === 0) return null;

  const store = (model.baseDataStore ?? {}) as Record<string, unknown>;
  const columnWidths = readHeaderSizes(
    rawMap,
    decodedCache,
    store.columnHeaders,
    colCount,
    Number(model.defaultColumnWidth ?? 98),
  );
  const rowHeights = readHeaderSizes(
    rawMap,
    decodedCache,
    store.rowHeaders,
    rowCount,
    Number(model.defaultRowHeight ?? 22),
  );

  // 1. String table
  const stringMap = new Map<number, string>();
  const strListDecoded = decodeMessage(rawMap, decodedCache, refId(store.stringTable), 6005);
  for (const entry of (strListDecoded?.data?.entries as unknown[]) ?? []) {
    const e = entry as { key?: unknown; string?: unknown };
    if (typeof e.key === 'number' && typeof e.string === 'string') {
      stringMap.set(e.key, e.string);
    }
  }

  // 2. Rich text table (6005 -> 6218 -> 2001)
  const resolveStyle = (id: number | undefined) =>
    resolveTextStyle(rawMap, decodedCache, styleCache, id);
  const resolveList = (id: number | undefined) =>
    resolveListStyle(rawMap, decodedCache, listStyleCache, id);

  const richTextMap = new Map<
    number,
    { text: string; buildParagraphs: (fallback?: ResolvedTextStyle) => PagesStyledParagraph[] }
  >();
  const rtListDecoded = decodeMessage(rawMap, decodedCache, refId(store.richTextTable), 6005);
  for (const entry of (rtListDecoded?.data?.entries as unknown[]) ?? []) {
    const e = entry as { key?: unknown; richTextPayload?: unknown };
    if (typeof e.key !== 'number') continue;
    const rtDecoded = decodeMessage(rawMap, decodedCache, refId(e.richTextPayload), 6218);
    const stDecoded = decodeMessage(rawMap, decodedCache, refId(rtDecoded?.data?.storage), 2001);
    if (!stDecoded) continue;
    const storage = stDecoded.data;
    const text = Array.isArray(storage.text) ? storage.text.join('') : '';
    const paraEntries = extractEntries(
      (storage.tableParaStyle as { entries?: unknown } | undefined)?.entries,
    );
    const charEntries = extractEntries(
      (storage.tableCharStyle as { entries?: unknown } | undefined)?.entries,
    );
    const listEntries = extractEntries(
      (storage.tableListStyle as { entries?: unknown } | undefined)?.entries,
    );
    const paraDataEntries = extractPairEntries(
      (storage.tableParaData as { entries?: unknown } | undefined)?.entries,
    );
    const paraStartEntries = extractPairEntries(
      (storage.tableParaStarts as { entries?: unknown } | undefined)?.entries,
    );
    richTextMap.set(e.key, {
      text,
      buildParagraphs: (fallback?: ResolvedTextStyle) =>
        buildStyledParagraphsForRange(
          text,
          0,
          text.length,
          paraEntries,
          charEntries,
          resolveStyle,
          fallback,
          listEntries.length > 0
            ? {
                listEntries,
                paraDataEntries,
                paraStartEntries,
                resolveList,
                state: { lastStyleId: undefined, counters: Array(9).fill(0) },
              }
            : undefined,
        ),
    });
  }

  // 3. Cell style & text style table (6005 -> 6004 | 2021 | 2022)
  const cellFillMap = new Map<
    number,
    { backgroundColor?: string; verticalAlign?: 'top' | 'middle' | 'bottom' }
  >();
  const styleListDecoded = decodeMessage(rawMap, decodedCache, refId(store.styleTable), 6005);
  for (const entry of (styleListDecoded?.data?.entries as unknown[]) ?? []) {
    const e = entry as { key?: unknown; reference?: unknown; style?: unknown };
    if (typeof e.key !== 'number') continue;
    const targetId = refId(e.reference) ?? refId(e.style);
    const cellStyleDecoded = decodeMessage(rawMap, decodedCache, targetId, 6004);
    if (cellStyleDecoded && cellStyleDecoded.type === 6004) {
      const props = cellStyleDecoded.data.cellProperties as
        | { cellFill?: { color?: unknown }; verticalAlignment?: unknown }
        | undefined;
      const bg = rgbaToHex(props?.cellFill?.color);
      const vAlign = verticalAlignmentFromCode(props?.verticalAlignment);
      if (bg || vAlign) {
        cellFillMap.set(e.key, { backgroundColor: bg, verticalAlign: vAlign });
      }
    }
  }

  const rows: string[][] = Array.from({ length: rowCount }, () =>
    Array<string>(colCount).fill(''),
  );
  const cellBackgrounds: (string | undefined)[][] = Array.from({ length: rowCount }, () =>
    Array<string | undefined>(colCount).fill(undefined),
  );
  const cellVerticalAligns: ('top' | 'middle' | 'bottom' | undefined)[][] = Array.from(
    { length: rowCount },
    () => Array<'top' | 'middle' | 'bottom' | undefined>(colCount).fill(undefined),
  );
  const cellParagraphs: (PagesStyledParagraph[] | undefined)[][] = Array.from(
    { length: rowCount },
    () => Array<PagesStyledParagraph[] | undefined>(colCount).fill(undefined),
  );

  // 4. Decode tile rows (CellStorage v5)
  const tilesObj = (store.tiles ?? {}) as {
    tileSize?: number;
    tiles?: Array<{ tile?: unknown; tileid?: number }>;
  };
  const tileSize = Math.max(1, Number(tilesObj.tileSize ?? 256));

  for (const tileEntry of tilesObj.tiles ?? []) {
    const tileDecoded = decodeMessage(rawMap, decodedCache, refId(tileEntry.tile), 6002);
    if (!tileDecoded) continue;
    const tileIdNum = Number(tileEntry.tileid ?? 0);
    const rowOffset = tileIdNum * tileSize;
    const rowInfos = tileDecoded.data.rowInfos as
      | Array<{
          tileRowIndex?: number;
          cellCount?: number;
          hasWideOffsets?: boolean;
          cellStorageBuffer?: Uint8Array;
          cellStorageBufferPreBnc?: Uint8Array;
          cellOffsets?: Uint8Array;
          cellOffsetsPreBnc?: Uint8Array;
        }>
      | undefined;

    for (const ri of rowInfos ?? []) {
      const r = rowOffset + Number(ri.tileRowIndex ?? 0);
      if (r < 0 || r >= rowCount) continue;

      const buf =
        ri.cellStorageBuffer && ri.cellStorageBuffer.length > 0
          ? ri.cellStorageBuffer
          : ri.cellStorageBufferPreBnc;
      const offBuf =
        ri.cellOffsets && ri.cellOffsets.length > 0
          ? ri.cellOffsets
          : ri.cellOffsetsPreBnc;
      if (!buf || !offBuf || offBuf.byteLength === 0) continue;

      const step = ri.hasWideOffsets ? 4 : 2;
      const sentinel = ri.hasWideOffsets ? 0xffffffff : 0xffff;
      const offDv = new DataView(offBuf.buffer, offBuf.byteOffset, offBuf.byteLength);

      const maxColsInRow = Math.min(colCount, Math.floor(offBuf.byteLength / step));
      for (let c = 0; c < maxColsInRow; c += 1) {
        const off =
          step === 4 ? offDv.getUint32(c * 4, true) : offDv.getUint16(c * 2, true);
        if (off === sentinel || off + 12 > buf.length) continue;

        const ver = buf[off];
        if (ver !== 5) continue;

        const cellType = buf[off + 1];
        const dv = new DataView(buf.buffer, buf.byteOffset + off, buf.length - off);
        const fields = dv.getUint32(8, true);
        let p = 12;

        let decimal = NaN;
        let num = NaN;
        let dateSec = NaN;
        let stringId = -1;
        let richTextId = -1;
        let cellStyleId = -1;
        let textStyleId = -1;

        if ((fields & 0x01) !== 0 && p + 16 <= dv.byteLength) {
          decimal = decodeDecimal128(buf, off + p);
          p += 16;
        }
        if ((fields & 0x02) !== 0 && p + 8 <= dv.byteLength) {
          num = dv.getFloat64(p, true);
          p += 8;
        }
        if ((fields & 0x04) !== 0 && p + 8 <= dv.byteLength) {
          dateSec = dv.getFloat64(p, true);
          p += 8;
        }
        if ((fields & 0x08) !== 0 && p + 4 <= dv.byteLength) {
          stringId = dv.getUint32(p, true);
          p += 4;
        }
        if ((fields & 0x10) !== 0 && p + 4 <= dv.byteLength) {
          richTextId = dv.getUint32(p, true);
          p += 4;
        }
        if ((fields & 0x20) !== 0 && p + 4 <= dv.byteLength) {
          cellStyleId = dv.getUint32(p, true);
          p += 4;
        }
        if ((fields & 0x40) !== 0 && p + 4 <= dv.byteLength) {
          textStyleId = dv.getUint32(p, true);
          p += 4;
        }

        if (cellStyleId >= 0) {
          const fillInfo = cellFillMap.get(cellStyleId);
          if (fillInfo?.backgroundColor) {
            cellBackgrounds[r][c] = fillInfo.backgroundColor;
          }
          if (fillInfo?.verticalAlign) {
            cellVerticalAligns[r][c] = fillInfo.verticalAlign;
          }
        }

        const textFallback = textStyleId >= 0 ? resolveStyle(textStyleId) : undefined;

        if (cellType === 9 && richTextId >= 0) {
          const rt = richTextMap.get(richTextId);
          if (rt) {
            const paras = rt.buildParagraphs(textFallback);
            if (paras.length > 0) {
              cellParagraphs[r][c] = paras;
              rows[r][c] = paras
                .map((para) => {
                  const body = para.runs.map((run) => run.text).join('');
                  return para.listLabel ? `${para.listLabel} ${body}` : body;
                })
                .join('\n');
            } else {
              rows[r][c] = rt.text.replace(/\r/g, '');
            }
          }
        } else if (cellType === 3 && stringId >= 0) {
          const strVal = stringMap.get(stringId) ?? '';
          rows[r][c] = strVal;
          if (strVal && textFallback) {
            cellParagraphs[r][c] = [
              {
                runs: [
                  {
                    text: strVal,
                    bold: textFallback.bold,
                    italic: textFallback.italic,
                    color: textFallback.color,
                    fontSize: textFallback.fontSize,
                  },
                ],
                align: textFallback.align,
              },
            ];
          }
        } else if ((cellType === 2 || cellType === 10) && Number.isFinite(decimal)) {
          rows[r][c] = formatNumericValue(decimal);
        } else if (cellType === 5 && Number.isFinite(dateSec)) {
          rows[r][c] = formatAppleDate(dateSec);
        } else if (cellType === 6 && Number.isFinite(num)) {
          rows[r][c] = num > 0 ? 'TRUE' : 'FALSE';
        } else if (cellType === 7 && Number.isFinite(num)) {
          rows[r][c] = formatNumericValue(num / 86400);
        }
      }
    }
  }

  const merges = readTableMerges(model, rowCount, colCount);
  const totalWidth = columnWidths.reduce((s, w) => s + w, 0);
  const totalHeight = rowHeights.reduce((s, h) => s + h, 0);

  const table: IworkTable = {
    id: `table-${tableInfoId}`,
    x: 56,
    y: 0,
    width: totalWidth,
    height: totalHeight,
    rows,
    columnWidths,
    rowHeights,
    merges: merges.length > 0 ? merges : undefined,
    headerRows: Number(model.numberOfHeaderRows ?? 0),
    headerColumns: Number(model.numberOfHeaderColumns ?? 0),
    fontSize: 10.5,
    fontFamily: 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
    headerRowBackground: '#eef2f7',
    headerColumnBackground: '#f8fafc',
    borderColor: '#cbd5e1',
  };

  const meta: PagesTableVisualMeta = {
    cellBackgrounds,
    cellVerticalAligns,
    cellParagraphs,
  };
  tableVisualMetaMap.set(table, meta);

  return { table, meta };
}

function toIworkParagraph(para: PagesStyledParagraph): IworkTextParagraph {
  const firstRun = para.runs[0];
  const runs = para.listLabel
    ? [
        {
          text: `${para.listLabel} `,
          bold: firstRun?.bold ?? para.bold,
          italic: firstRun?.italic ?? para.italic,
          color: firstRun?.color ?? para.color,
        },
        ...para.runs.map((r) => ({
          text: r.text,
          bold: r.bold,
          italic: r.italic,
          color: r.color,
        })),
      ]
    : para.runs.map((r) => ({
        text: r.text,
        bold: r.bold,
        italic: r.italic,
        color: r.color,
      }));
  return {
    runs,
    bullet: para.listLabel ? undefined : para.bullet,
    color: para.color,
    bold: para.bold,
    italic: para.italic,
    spaceBefore: para.spaceBefore,
    spaceAfter: para.spaceAfter,
  };
}

function buildIworkModel(
  title: string,
  items: PagesFlowItem[],
  objectCount: number,
): IworkDocument {
  const blocks: IworkTextBlock[] = [];
  const tables: IworkTable[] = [];
  const pageWidth = 794;
  const contentWidth = pageWidth - 112;
  let yCursor = 56;
  let pendingParas: PagesStyledParagraph[] = [];

  const flushParagraphs = () => {
    if (pendingParas.length === 0) return;
    const text = pendingParas
      .map((p) => {
        const body = p.runs.map((r) => r.text).join('');
        return p.listLabel ? `${p.listLabel} ${body}` : body;
      })
      .join('\n');
    const first = pendingParas[0];
    const estimatedHeight = Math.max(28, pendingParas.length * 24);
    blocks.push({
      id: `block-${blocks.length + 1}`,
      text,
      x: 56,
      y: yCursor,
      width: contentWidth,
      height: estimatedHeight,
      fontSize: first.fontSize ?? 11,
      bold: first.bold,
      italic: first.italic,
      color: first.color,
      align: first.align,
      paragraphs: pendingParas.map(toIworkParagraph),
    });
    yCursor += estimatedHeight + 10;
    pendingParas = [];
  };

  for (const item of items) {
    if (item.kind === 'paragraph') {
      pendingParas.push(item.paragraph);
    } else {
      flushParagraphs();
      const placedTable: IworkTable = {
        ...item.table,
        x: 56,
        y: yCursor,
      };
      const meta = tableVisualMetaMap.get(item.table);
      if (meta) {
        tableVisualMetaMap.set(placedTable, meta);
      }
      tables.push(placedTable);
      yCursor += (item.table.height ?? item.table.rows.length * 28) + 16;
    }
  }
  flushParagraphs();

  const scene: IworkScene = {
    id: 'page-1',
    name: title,
    width: pageWidth,
    height: Math.max(1123, yCursor + 56),
    blocks,
    tables,
    objects: [],
    notes: [],
  };

  return {
    kind: 'pages',
    generation: 'iwork-2013-plus',
    title,
    scenes: [scene],
    diagnostics: ['Decoded modern Apple Pages IWA text flow, inline tables, and cell styles.'],
    limits: [],
    objectCount,
    limitedPreview: false,
  };
}

export function parseModernPagesDocument(
  buffer: ArrayBuffer,
  filename = 'document.pages',
): PagesFlowDocument | null {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(new Uint8Array(buffer));
  } catch {
    return null;
  }

  const names = Object.keys(entries);
  if (
    names.some(
      (n) =>
        n === '[Content_Types].xml' ||
        /^xl\//i.test(n) ||
        /\.iwpv2$/i.test(n) ||
        /(?:^|\/)encryptedpackage$/i.test(n) ||
        /(?:^|\/)(index\.xml(?:\.gz)?|index\.apxl)$/i.test(n),
    )
  ) {
    return null;
  }

  if (!names.some((n) => n.toLowerCase() === 'index/document.iwa')) {
    return null;
  }

  const rawMap = new Map<number, RawIwaObject>();
  for (const [name, raw] of Object.entries(entries)) {
    if (!name.toLowerCase().endsWith('.iwa')) continue;
    let decompressed: Uint8Array;
    try {
      decompressed = decompressIwaFile(raw, DEFAULT_IWORK_PARSE_LIMITS.maxUncompressedBytes);
    } catch {
      continue;
    }
    let pos = 0;
    while (pos < decompressed.length) {
      const [infoLen, afterLen] = readVarint(decompressed, pos);
      pos = afterLen;
      if (pos + infoLen > decompressed.length) break;
      const info = TSPArchiveMessages.ArchiveInfo.fromBinary(
        decompressed.subarray(pos, pos + infoLen),
      );
      pos += infoLen;
      const messages: Array<{ type: number; payload: Uint8Array }> = [];
      for (const mi of info.messageInfos ?? []) {
        const msgLen = Number(mi.length ?? 0);
        if (pos + msgLen > decompressed.length) break;
        messages.push({
          type: mi.type,
          payload: decompressed.subarray(pos, pos + msgLen),
        });
        pos += msgLen;
      }
      const id =
        typeof info.identifier === 'bigint'
          ? Number(info.identifier)
          : Number(info.identifier ?? 0);
      if (id > 0) {
        rawMap.set(id, { id, file: name, messages });
      }
    }
  }

  if (rawMap.size === 0) return null;

  const decodedCache = new Map<string, Record<string, unknown> | null>();
  const styleCache = new Map<number, ResolvedTextStyle>();
  const listStyleCache = new Map<number, ResolvedListStyle>();
  const resolveStyle = (id: number | undefined) =>
    resolveTextStyle(rawMap, decodedCache, styleCache, id);
  const resolveList = (id: number | undefined) =>
    resolveListStyle(rawMap, decodedCache, listStyleCache, id);

  // Pick the primary body storage inside Index/Document.iwa
  let mainStorage: { id: number; data: Record<string, unknown>; text: string } | null = null;
  for (const obj of rawMap.values()) {
    if (obj.file.toLowerCase() !== 'index/document.iwa') continue;
    const msg2001 = obj.messages.find((m) => m.type === 2001);
    if (!msg2001) continue;
    const decoded = decodeMessage(rawMap, decodedCache, obj.id, 2001);
    if (!decoded) continue;
    const text = Array.isArray(decoded.data.text) ? decoded.data.text.join('') : '';
    if (!mainStorage || text.length > mainStorage.text.length) {
      mainStorage = { id: obj.id, data: decoded.data, text };
    }
  }

  if (!mainStorage) return null;
  const fullText = mainStorage.text;
  const paraEntries = extractEntries(
    (mainStorage.data.tableParaStyle as { entries?: unknown } | undefined)?.entries,
  );
  const charEntries = extractEntries(
    (mainStorage.data.tableCharStyle as { entries?: unknown } | undefined)?.entries,
  );
  const listEntries = extractEntries(
    (mainStorage.data.tableListStyle as { entries?: unknown } | undefined)?.entries,
  );
  const paraDataEntries = extractPairEntries(
    (mainStorage.data.tableParaData as { entries?: unknown } | undefined)?.entries,
  );
  const paraStartEntries = extractPairEntries(
    (mainStorage.data.tableParaStarts as { entries?: unknown } | undefined)?.entries,
  );
  const bodyListState: ListProgressState = {
    lastStyleId: undefined,
    counters: Array(9).fill(0),
  };

  // Map inline tableAttachment character indices to decoded tables
  const attachmentEntries = extractEntries(
    (mainStorage.data.tableAttachment as { entries?: unknown } | undefined)?.entries,
  );
  const inlineTables: Array<{ ch: number; table: IworkTable; meta: PagesTableVisualMeta }> = [];

  for (const att of attachmentEntries) {
    const attDecoded = decodeMessage(rawMap, decodedCache, att.objectId, 2003);
    if (!attDecoded || attDecoded.type !== 2003) continue;
    const drawableId = refId(attDecoded.data.drawable);
    const decodedTable =
      drawableId != null
        ? decodePagesTable(drawableId, rawMap, decodedCache, styleCache, listStyleCache)
        : null;
    if (decodedTable) {
      inlineTables.push({
        ch: att.characterIndex,
        table: decodedTable.table,
        meta: decodedTable.meta,
      });
    }
  }

  if (fullText.replace(/\uFFFC/g, '').trim().length === 0 && inlineTables.length === 0) {
    return null;
  }

  inlineTables.sort((a, b) => a.ch - b.ch);

  const items: PagesFlowItem[] = [];
  const headings: PagesSectionHeading[] = [];
  let cursor = 0;

  const pushParagraphRange = (start: number, end: number) => {
    const paras = buildStyledParagraphsForRange(
      fullText,
      start,
      end,
      paraEntries,
      charEntries,
      resolveStyle,
      undefined,
      listEntries.length > 0
        ? {
            listEntries,
            paraDataEntries,
            paraStartEntries,
            resolveList,
            state: bodyListState,
          }
        : undefined,
    );
    for (const para of paras) {
      if (para.headingTitle) {
        const headingId = `sec-${headings.length + 1}`;
        para.headingId = headingId;
        headings.push({ id: headingId, title: para.headingTitle });
      }
      items.push({ kind: 'paragraph', paragraph: para });
    }
  };

  for (const entry of inlineTables) {
    if (entry.ch > cursor) {
      pushParagraphRange(cursor, entry.ch);
    }
    items.push({ kind: 'table', table: entry.table, meta: entry.meta });
    cursor = Math.max(cursor, entry.ch + 1);
  }

  if (cursor < fullText.length) {
    pushParagraphRange(cursor, fullText.length);
  }

  if (items.length === 0) return null;

  const fallbackStem = filename.replace(/\.[^.]+$/, '') || '문서';
  const title = headings[0]?.title || fallbackStem;
  const model = buildIworkModel(title, items, rawMap.size);

  return {
    title,
    items,
    headings,
    model,
  };
}
