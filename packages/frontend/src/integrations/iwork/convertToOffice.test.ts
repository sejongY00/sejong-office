import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import type { IworkDocument } from 'iwork-viewer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  convertIworkToDocx,
  convertIworkToOffice,
  convertIworkToPptx,
  convertIworkToXlsx,
} from './convertToOffice';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const templatesDir = path.resolve(__dirname, '../../../public/templates');

function readTemplate(ext: 'docx' | 'xlsx' | 'pptx'): ArrayBuffer {
  const buf = readFileSync(path.join(templatesDir, `blank.${ext}`));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

describe('convertToOffice', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts a multi-page Pages document with styled blocks and merged tables to DOCX', async () => {
    const doc: IworkDocument = {
      kind: 'pages',
      generation: 'iwork-2013-plus',
      title: '분기 보고서',
      scenes: [
        {
          id: 'page-1',
          name: '1페이지',
          width: 794,
          height: 1123,
          blocks: [
            {
              id: 'b1',
              text: '제목 <A & B>',
              x: 40,
              y: 40,
              width: 500,
              height: 40,
              bold: true,
              fontSize: 18,
              align: 'center',
              color: '#1e3a8a',
            },
            {
              id: 'b2',
              text: '',
              x: 40,
              y: 100,
              width: 500,
              height: 60,
              paragraphs: [
                {
                  bullet: true,
                  runs: [
                    { text: '핵심 ', bold: true },
                    { text: '항목', italic: true, color: 'rgb(20, 30, 40)' },
                  ],
                },
              ],
            },
          ],
          tables: [
            {
              id: 't1',
              x: 40,
              y: 200,
              rows: [
                ['구분', '1분기', '2분기'],
                ['매출', '100', '200'],
                ['비고', '합계', ''],
              ],
              headerRows: 1,
              headerColumns: 1,
              columnWidths: [120, 100, 100],
              merges: [{ row: 2, col: 1, rowspan: 1, colspan: 2 }],
            },
          ],
          objects: [],
          notes: ['각주 참고'],
        },
        {
          id: 'page-2',
          name: '2페이지',
          width: 794,
          height: 1123,
          blocks: [
            {
              id: 'b3',
              text: '두 번째 페이지 본문',
              x: 40,
              y: 40,
              width: 400,
              height: 30,
            },
          ],
          tables: [],
          objects: [],
          notes: [],
        },
      ],
      diagnostics: [],
      limits: [],
      objectCount: 4,
      limitedPreview: false,
    };

    const buffer = await convertIworkToDocx(doc, readTemplate('docx'));
    const entries = unzipSync(new Uint8Array(buffer));
    expect(entries['[Content_Types].xml']).toBeDefined();
    expect(entries['word/document.xml']).toBeDefined();

    const xml = strFromU8(entries['word/document.xml']);
    expect(xml).toContain('제목 &lt;A &amp; B&gt;');
    expect(xml).toContain('• ');
    expect(xml).toContain('<w:b/>');
    expect(xml).toContain('<w:i/>');
    expect(xml).toContain('1E3A8A');
    expect(xml).toContain('141E28');
    expect(xml).toContain('<w:tbl>');
    expect(xml).toContain('<w:gridSpan w:val="2"/>');
    expect(xml).toContain('<w:br w:type="page"/>');
    expect(xml).toContain('두 번째 페이지 본문');
    expect(xml).toContain('각주 참고');
  });

  it('converts a multi-sheet Numbers workbook preserving numeric vs code strings and merges to XLSX', async () => {
    const doc: IworkDocument = {
      kind: 'numbers',
      generation: 'iwork-2013-plus',
      title: '매출현황',
      scenes: [
        {
          id: 'sheet-1',
          name: '2026:매출/현황[1]',
          width: 1440,
          height: 900,
          blocks: [],
          tables: [
            {
              id: 'tbl-1',
              x: 0,
              y: 0,
              rows: [
                ['코드', '금액', '비고'],
                ['00123', '45000.5', '정상 & <검증>'],
                ['합계', '45000.5', ''],
              ],
              columnWidths: [100, 140, 200],
              merges: [{ row: 2, col: 1, rowspan: 1, colspan: 2 }],
            },
          ],
          objects: [],
          notes: [],
        },
        {
          id: 'sheet-2',
          name: '2026:매출/현황[1]',
          width: 1440,
          height: 900,
          blocks: [{ id: 'n1', text: '요약 메모', x: 0, y: 0, width: 200, height: 30 }],
          tables: [],
          objects: [],
          notes: [],
        },
      ],
      diagnostics: [],
      limits: [],
      objectCount: 2,
      limitedPreview: false,
    };

    const buffer = await convertIworkToXlsx(doc, readTemplate('xlsx'));
    const entries = unzipSync(new Uint8Array(buffer));
    const workbookXml = strFromU8(entries['xl/workbook.xml']);
    const relsXml = strFromU8(entries['xl/_rels/workbook.xml.rels']);
    const contentTypes = strFromU8(entries['[Content_Types].xml']);
    const sheet1Xml = strFromU8(entries['xl/worksheets/sheet1.xml']);
    const sheet2Xml = strFromU8(entries['xl/worksheets/sheet2.xml']);

    expect(workbookXml).toContain('2026 매출 현황 1');
    expect(workbookXml).toContain('2026 매출 현황 1 (2)');
    expect(relsXml).toContain('worksheets/sheet1.xml');
    expect(relsXml).toContain('worksheets/sheet2.xml');
    expect(contentTypes).toContain('/xl/worksheets/sheet1.xml');
    expect(contentTypes).toContain('/xl/worksheets/sheet2.xml');

    // Leading-zero code stays string, numeric value becomes t="n"
    expect(sheet1Xml).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">00123</t></is></c>');
    expect(sheet1Xml).toContain('<c r="B2" t="n"><v>45000.5</v></c>');
    expect(sheet1Xml).toContain('정상 &amp; &lt;검증&gt;');
    expect(sheet1Xml).toContain('<mergeCell ref="B3:C3"/>');
    expect(sheet2Xml).toContain('요약 메모');
  });

  it('converts a multi-slide Keynote presentation with text boxes and tables to PPTX', async () => {
    const doc: IworkDocument = {
      kind: 'keynote',
      generation: 'iwork-2013-plus',
      title: '발표자료',
      scenes: [
        {
          id: 'slide-1',
          name: '슬라이드 1',
          width: 1280,
          height: 720,
          blocks: [
            {
              id: 'title',
              text: '발표 제목',
              x: 80,
              y: 60,
              width: 900,
              height: 100,
              bold: true,
              fontSize: 32,
            },
          ],
          tables: [],
          objects: [],
          notes: [],
        },
        {
          id: 'slide-2',
          name: '슬라이드 2',
          width: 1280,
          height: 720,
          blocks: [],
          tables: [
            {
              id: 't1',
              x: 80,
              y: 120,
              width: 800,
              height: 300,
              rows: [
                ['항목', '값'],
                ['A', '10'],
              ],
              headerRows: 1,
            },
          ],
          objects: [],
          notes: [],
        },
      ],
      diagnostics: [],
      limits: [],
      objectCount: 2,
      limitedPreview: false,
    };

    const buffer = await convertIworkToPptx(doc, readTemplate('pptx'));
    const entries = unzipSync(new Uint8Array(buffer));
    const presXml = strFromU8(entries['ppt/presentation.xml']);
    const presRels = strFromU8(entries['ppt/_rels/presentation.xml.rels']);
    const slide1 = strFromU8(entries['ppt/slides/slide1.xml']);
    const slide2 = strFromU8(entries['ppt/slides/slide2.xml']);

    expect(presXml).toContain('id="256"');
    expect(presXml).toContain('id="257"');
    expect(presRels).toContain('slides/slide1.xml');
    expect(presRels).toContain('slides/slide2.xml');
    expect(slide1).toContain('발표 제목');
    expect(slide2).toContain('<a:tbl>');
    expect(slide2).toContain('항목');
  });

  it('produces validated OOXML blobs through convertIworkToOffice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        const match = /blank\.(docx|xlsx|pptx)$/.exec(url);
        if (!match) return new Response('Not Found', { status: 404 });
        const ext = match[1] as 'docx' | 'xlsx' | 'pptx';
        return new Response(readTemplate(ext), { status: 200 });
      }),
    );

    const doc: IworkDocument = {
      kind: 'pages',
      generation: 'iwork-09',
      title: '테스트',
      scenes: [
        {
          id: 'p1',
          name: 'Page 1',
          width: 794,
          height: 1123,
          blocks: [{ id: 'b1', text: '본문 테스트', x: 10, y: 10, width: 200, height: 40 }],
          tables: [],
          objects: [],
          notes: [],
        },
      ],
      diagnostics: [],
      limits: [],
      objectCount: 1,
      limitedPreview: false,
    };

    const converted = await convertIworkToOffice(doc, '계약서.pages');
    expect(converted.ext).toBe('docx');
    expect(converted.filename).toBe('계약서.docx');
    expect(converted.buffer.byteLength).toBeGreaterThan(0);
    expect(converted.blob.size).toBe(converted.buffer.byteLength);
  });
});
