import { strToU8, zipSync } from 'fflate';
import { IworkContainerMismatchError, parseIworkDocument } from 'iwork-viewer';
import { describe, expect, it } from 'vitest';
import { toZipEntryBytes } from '@/utils/ooxmlSafety';
import {
  formatIworkError,
  iworkKindFromFilename,
  iworkKindLabel,
  iworkTargetOfficeFormat,
} from './loadIwork';

describe('loadIwork helpers', () => {
  it('maps iWork filenames to kinds, labels, and target Office formats', () => {
    expect(iworkKindFromFilename('보고서.pages')).toBe('pages');
    expect(iworkKindFromFilename('가계부.NUMBERS')).toBe('numbers');
    expect(iworkKindFromFilename('발표.key')).toBe('keynote');
    expect(iworkKindFromFilename('문서.docx')).toBeUndefined();

    expect(iworkKindLabel('pages')).toBe('Pages 문서');
    expect(iworkKindLabel('numbers')).toBe('Numbers 스프레드시트');
    expect(iworkKindLabel('keynote')).toBe('Keynote 프레젠테이션');

    expect(iworkTargetOfficeFormat('pages')).toEqual({ ext: 'docx', label: 'Word (.docx)' });
    expect(iworkTargetOfficeFormat('numbers')).toEqual({ ext: 'xlsx', label: 'Excel (.xlsx)' });
    expect(iworkTargetOfficeFormat('keynote')).toEqual({ ext: 'pptx', label: 'PowerPoint (.pptx)' });
  });

  it('formats common iWork parsing errors into Korean user messages', () => {
    expect(
      formatIworkError(new IworkContainerMismatchError('numbers', 'mismatch')),
    ).toContain('확장자와 실제 iWork 문서 종류가 일치하지 않습니다');
    expect(formatIworkError(new Error('Encrypted iwpv2 package'))).toContain('암호가 설정된 iWork 문서');
    expect(formatIworkError(new Error("Corrupted zip: can't find end of central directory"))).toContain(
      '올바른 Apple iWork',
    );
  });

  it('parses a minimal synthetic iWork 09 Pages ZIP container offline', async () => {
    const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sl:document xmlns:sl="http://developer.apple.com/namespaces/sl" xmlns:sf="http://developer.apple.com/namespaces/sf">
  <sf:text-storage sf:kind="body">
    <sf:text-body>
      <sf:p>안녕하세요 세종 오피스</sf:p>
    </sf:text-body>
  </sf:text-storage>
</sl:document>`;

    const zipped = zipSync({
      'index.xml': toZipEntryBytes(strToU8(indexXml)),
    });
    const copy = new Uint8Array(zipped.byteLength);
    copy.set(zipped);

    const parsed = await parseIworkDocument(copy.buffer, 'pages');
    expect(parsed.kind).toBe('pages');
    expect(parsed.generation).toBe('iwork-09');
    expect(parsed.scenes.length).toBeGreaterThan(0);
    const allText = parsed.scenes
      .flatMap((s) => s.blocks.map((b) => b.text))
      .join('\n');
    expect(allText).toContain('안녕하세요 세종 오피스');
  });
});
