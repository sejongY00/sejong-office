import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync, zipSync } from 'fflate';
import * as keynoteArchivesNamespace from 'keynote-archives';
import { describe, expect, it } from 'vitest';
import { toZipEntryBytes } from '@/utils/ooxmlSafety';
import { convertIworkToDocx } from './convertToOffice';
import { parseModernPagesDocument } from './parseModernPages';
import { renderModernPagesDocument } from './renderModernPages';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const blankDocxPath = path.resolve(__dirname, '../../../public/templates/blank.docx');

const ka = (
  'default' in keynoteArchivesNamespace && keynoteArchivesNamespace.default
    ? keynoteArchivesNamespace.default
    : keynoteArchivesNamespace
) as unknown as {
  TSPArchiveMessages: {
    ArchiveInfo: {
      create(msg: Record<string, unknown>): Record<string, unknown>;
      toBinary(msg: Record<string, unknown>): Uint8Array;
    };
  };
  KeynoteArchives: Record<
    number,
    {
      create(msg: Record<string, unknown>): Record<string, unknown>;
      toBinary(msg: Record<string, unknown>): Uint8Array;
    }
  >;
};

function writeVarint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return out;
}

function encodeIwaStream(
  objects: Array<{ id: number; type: number; msg: Record<string, unknown> }>,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const item of objects) {
    const codec = ka.KeynoteArchives[item.type];
    const payload = codec.toBinary(codec.create(item.msg));
    const infoBytes = ka.TSPArchiveMessages.ArchiveInfo.toBinary(
      ka.TSPArchiveMessages.ArchiveInfo.create({
        identifier: BigInt(item.id),
        messageInfos: [
          {
            type: item.type,
            version: [1, 0, 0],
            length: payload.byteLength,
            fieldInfos: [],
            objectReferences: [],
            dataReferences: [],
          },
        ],
      }),
    );
    const lenPrefix = new Uint8Array(writeVarint(infoBytes.byteLength));
    chunks.push(lenPrefix, infoBytes, payload);
  }

  const totalLen = chunks.reduce((s, c) => s + c.byteLength, 0);
  const raw = new Uint8Array(totalLen);
  let off = 0;
  for (const c of chunks) {
    raw.set(c, off);
    off += c.byteLength;
  }

  // Encode as uncompressed Snappy literal block inside a single IWA frame
  const snappyHeader = new Uint8Array(writeVarint(raw.byteLength));
  const literalHeader =
    raw.byteLength <= 60
      ? new Uint8Array([(raw.byteLength - 1) << 2])
      : new Uint8Array([
          0xf4,
          (raw.byteLength - 1) & 0xff,
          ((raw.byteLength - 1) >> 8) & 0xff,
        ]);
  const snappyBlock = new Uint8Array(
    snappyHeader.byteLength + literalHeader.byteLength + raw.byteLength,
  );
  snappyBlock.set(snappyHeader, 0);
  snappyBlock.set(literalHeader, snappyHeader.byteLength);
  snappyBlock.set(raw, snappyHeader.byteLength + literalHeader.byteLength);

  const frame = new Uint8Array(4 + snappyBlock.byteLength);
  frame[0] = 0x00;
  frame[1] = snappyBlock.byteLength & 0xff;
  frame[2] = (snappyBlock.byteLength >> 8) & 0xff;
  frame[3] = (snappyBlock.byteLength >> 16) & 0xff;
  frame.set(snappyBlock, 4);
  return frame;
}

function buildCellStorageV5(opts: {
  type: number;
  richTextId?: number;
  cellStyleId?: number;
}): Uint8Array {
  let fields = 0;
  if (opts.richTextId != null) fields |= 0x10;
  if (opts.cellStyleId != null) fields |= 0x20;
  const size = 12 + (opts.richTextId != null ? 4 : 0) + (opts.cellStyleId != null ? 4 : 0);
  const buf = new Uint8Array(size);
  const dv = new DataView(buf.buffer);
  buf[0] = 5;
  buf[1] = opts.type;
  dv.setUint32(8, fields, true);
  let p = 12;
  if (opts.richTextId != null) {
    dv.setUint32(p, opts.richTextId, true);
    p += 4;
  }
  if (opts.cellStyleId != null) {
    dv.setUint32(p, opts.cellStyleId, true);
  }
  return buf;
}

function buildSyntheticModernPages(): ArrayBuffer {
  const cell00 = buildCellStorageV5({ type: 9, richTextId: 1 });
  const cell01 = buildCellStorageV5({ type: 9, richTextId: 2, cellStyleId: 1 });
  const cell10 = buildCellStorageV5({ type: 9, richTextId: 3 });

  const row0Buf = new Uint8Array(cell00.byteLength + cell01.byteLength);
  row0Buf.set(cell00, 0);
  row0Buf.set(cell01, cell00.byteLength);
  const row0Offsets = new Uint8Array(4);
  const r0Dv = new DataView(row0Offsets.buffer);
  r0Dv.setUint16(0, 0, true);
  r0Dv.setUint16(2, cell00.byteLength, true);

  const row1Offsets = new Uint8Array(4);
  const r1Dv = new DataView(row1Offsets.buffer);
  r1Dv.setUint16(0, 0, true);
  r1Dv.setUint16(2, 0xffff, true);

  const iwa = encodeIwaStream([
    {
      id: 100,
      type: 2022,
      msg: {
        super: { name: 'Heading 1' },
        charProperties: {
          bold: true,
          fontSize: 14,
          fontColor: { model: 1, r: 0.12, g: 0.23, b: 0.37, a: 1, rgbspace: 1 },
        },
      },
    },
    {
      id: 101,
      type: 2022,
      msg: {
        super: { name: 'Body' },
        charProperties: { fontSize: 10.5 },
      },
    },
    {
      id: 102,
      type: 2023,
      msg: {
        labelTypes: [3],
        numberTypes: [0],
      },
    },
    {
      id: 200,
      type: 2001,
      msg: {
        text: ['1. 기본 정보\n\uFFFC\n2. 요청 내용'],
        tableParaStyle: {
          entries: [
            { characterIndex: 0, object: { identifier: BigInt(100) } },
            { characterIndex: 8, object: { identifier: BigInt(101) } },
            { characterIndex: 10, object: { identifier: BigInt(100) } },
          ],
        },
        tableAttachment: {
          entries: [{ characterIndex: 8, object: { identifier: BigInt(201) } }],
        },
      },
    },
    {
      id: 201,
      type: 2003,
      msg: {
        drawable: { identifier: BigInt(300) },
      },
    },
    {
      id: 300,
      type: 6000,
      msg: {
        tableModel: { identifier: BigInt(301) },
      },
    },
    {
      id: 301,
      type: 6001,
      msg: {
        tableId: 'T1',
        numberOfRows: 2,
        numberOfColumns: 2,
        tableName: 'Table 1',
        baseDataStore: {
          columnHeaders: { identifier: BigInt(302) },
          richTextTable: { identifier: BigInt(303) },
          styleTable: { identifier: BigInt(304) },
          tiles: {
            tileSize: 256,
            tiles: [{ tileid: 0, tile: { identifier: BigInt(305) } }],
          },
        },
        mergeOwner: {
          formulaStore: {
            formulas: [
              {
                formulaIndex: 0,
                formula: {
                  aSTNodeArray: {
                    aSTNode: [
                      {
                        aSTColonTract: {
                          absoluteColumn: [{ rangeBegin: 0, rangeEnd: 1 }],
                          absoluteRow: [{ rangeBegin: 1, rangeEnd: 1 }],
                        },
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    },
    {
      id: 302,
      type: 6006,
      msg: {
        bucketHashFunction: 1,
        headers: [
          { index: 0, size: 140, hidingState: 0, numberOfCells: 2 },
          { index: 1, size: 320, hidingState: 0, numberOfCells: 2 },
        ],
      },
    },
    {
      id: 303,
      type: 6005,
      msg: {
        entries: [
          { key: 1, refcount: 1, richTextPayload: { identifier: BigInt(310) } },
          { key: 2, refcount: 1, richTextPayload: { identifier: BigInt(311) } },
          { key: 3, refcount: 1, richTextPayload: { identifier: BigInt(312) } },
        ],
      },
    },
    { id: 310, type: 6218, msg: { storage: { identifier: BigInt(320) } } },
    { id: 311, type: 6218, msg: { storage: { identifier: BigInt(321) } } },
    { id: 312, type: 6218, msg: { storage: { identifier: BigInt(322) } } },
    { id: 320, type: 2001, msg: { text: ['요청 제목'] } },
    {
      id: 321,
      type: 2001,
      msg: {
        text: ['관리자 페이지\n넘버스로 다운로드'],
        tableListStyle: {
          entries: [{ characterIndex: 0, object: { identifier: BigInt(102) } }],
        },
        tableParaData: {
          entries: [{ characterIndex: 0, first: 0, second: 0 }],
        },
        tableParaStarts: {
          entries: [
            { characterIndex: 0, first: 1, second: 0 },
            { characterIndex: 7, first: 0, second: 0 },
          ],
        },
      },
    },
    { id: 322, type: 2001, msg: { text: ['병합된 설명 행'] } },
    {
      id: 304,
      type: 6005,
      msg: {
        entries: [{ key: 1, refcount: 1, reference: { identifier: BigInt(330) } }],
      },
    },
    {
      id: 330,
      type: 6004,
      msg: {
        cellProperties: {
          cellFill: {
            color: { model: 1, r: 1, g: 0.9647, b: 0.8392, a: 1, rgbspace: 1 },
          },
          verticalAlignment: 1,
        },
      },
    },
    {
      id: 305,
      type: 6002,
      msg: {
        rowInfos: [
          {
            tileRowIndex: 0,
            cellCount: 2,
            hasWideOffsets: false,
            cellStorageBuffer: row0Buf,
            cellOffsets: row0Offsets,
          },
          {
            tileRowIndex: 1,
            cellCount: 1,
            hasWideOffsets: false,
            cellStorageBuffer: cell10,
            cellOffsets: row1Offsets,
          },
        ],
      },
    },
  ]);

  const zipped = zipSync({
    'Index/Document.iwa': toZipEntryBytes(iwa),
  });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return copy.buffer;
}

describe('parseModernPages and renderModernPages', () => {
  it('decodes inline tables, rich text cells, cell fills, merges, and flow order from modern Pages IWA', async () => {
    const buffer = buildSyntheticModernPages();
    const parsed = parseModernPagesDocument(buffer, '기능요청서.pages');
    expect(parsed).not.toBeNull();
    if (!parsed) return;

    expect(parsed.headings.map((h) => h.title)).toEqual(['1. 기본 정보', '2. 요청 내용']);
    expect(parsed.items.map((i) => i.kind)).toEqual(['paragraph', 'table', 'paragraph']);

    const tableItem = parsed.items[1];
    expect(tableItem.kind).toBe('table');
    if (tableItem.kind === 'table') {
      expect(tableItem.table.rows).toEqual([
        ['요청 제목', '1. 관리자 페이지\n2. 넘버스로 다운로드'],
        ['병합된 설명 행', ''],
      ]);
      expect(tableItem.table.columnWidths).toEqual([140, 320]);
      expect(tableItem.table.merges).toEqual([{ row: 1, col: 0, rowspan: 1, colspan: 2 }]);
      expect(tableItem.meta.cellBackgrounds[0][1]).toBe('#FFF6D6');
    }

    // Render into DOM and verify HTML output
    const host = document.createElement('div');
    const instance = renderModernPagesDocument(parsed, host);
    expect(host.querySelectorAll('.iwork-nav button')).toHaveLength(2);
    expect(host.querySelectorAll('.iwork-pages-table')).toHaveLength(1);
    const mergedCell = host.querySelector('td[colspan="2"]');
    expect(mergedCell?.textContent).toContain('병합된 설명 행');
    const html = instance.toHtml();
    expect(html).toContain('1. ');
    expect(html).toContain('관리자 페이지');
    expect(html).toContain('2. ');
    expect(html).toContain('넘버스로 다운로드');
    expect(html).not.toContain('1. 1. ');
    instance.destroy();

    // Verify DOCX conversion preserves inline order, cell background, and gridSpan
    const rawTpl = readFileSync(blankDocxPath);
    const tplBuffer = rawTpl.buffer.slice(rawTpl.byteOffset, rawTpl.byteOffset + rawTpl.byteLength);
    const docxBuffer = await convertIworkToDocx(parsed.model, tplBuffer);
    const docxXml = strFromU8(unzipSync(new Uint8Array(docxBuffer))['word/document.xml']);

    const idxH1 = docxXml.indexOf('1. 기본 정보');
    const idxTable = docxXml.indexOf('<w:tbl>');
    const idxH2 = docxXml.indexOf('2. 요청 내용');
    expect(idxH1).toBeGreaterThan(-1);
    expect(idxTable).toBeGreaterThan(idxH1);
    expect(idxH2).toBeGreaterThan(idxTable);
    expect(docxXml).toContain('요청 제목');
    expect(docxXml).toContain('1. ');
    expect(docxXml).toContain('관리자 페이지');
    expect(docxXml).toContain('2. ');
    expect(docxXml).toContain('넘버스로 다운로드');
    expect(docxXml).not.toContain('1. 1. ');
    expect(docxXml).toContain('FFF6D6');
    expect(docxXml).toContain('<w:gridSpan w:val="2"/>');
  });
});
