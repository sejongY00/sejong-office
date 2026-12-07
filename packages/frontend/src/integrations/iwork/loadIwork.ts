import {
  IworkContainerMismatchError,
  renderIworkDocument,
  type IworkKind,
  type IworkViewerInstance,
} from 'iwork-viewer';
import iworkWorkerUrl from 'iwork-viewer/worker/iwork.worker.js?url';
import { extensionOf } from '@/config/app';
import { parseModernPagesDocument } from './parseModernPages';
import { renderModernPagesDocument } from './renderModernPages';

export type { IworkKind, IworkViewerInstance };

export interface TargetOfficeFormat {
  readonly ext: 'docx' | 'xlsx' | 'pptx';
  readonly label: string;
}

export function iworkKindFromFilename(filename: string): IworkKind | undefined {
  const ext = extensionOf(filename);
  if (ext === 'pages') return 'pages';
  if (ext === 'numbers') return 'numbers';
  if (ext === 'key') return 'keynote';
  return undefined;
}

export function iworkKindLabel(kind: IworkKind): string {
  if (kind === 'pages') return 'Pages 문서';
  if (kind === 'numbers') return 'Numbers 스프레드시트';
  return 'Keynote 프레젠테이션';
}

export function iworkTargetOfficeFormat(kind: IworkKind): TargetOfficeFormat {
  if (kind === 'pages') return { ext: 'docx', label: 'Word (.docx)' };
  if (kind === 'numbers') return { ext: 'xlsx', label: 'Excel (.xlsx)' };
  return { ext: 'pptx', label: 'PowerPoint (.pptx)' };
}

export function formatIworkError(error: unknown): string {
  if (error instanceof IworkContainerMismatchError) {
    return '선택한 파일의 확장자와 실제 iWork 문서 종류가 일치하지 않습니다. 확장자를 확인한 뒤 다시 열어 주세요.';
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  if (/iwpv2|encrypt|password/i.test(msg)) {
    return '암호가 설정된 iWork 문서(iwpv2)는 브라우저에서 열 수 없습니다. Mac 또는 iCloud에서 암호를 해제한 뒤 다시 열어 주세요.';
  }
  if (/corrupted zip|end of central directory|not a zip|end of data reached|invalid.*zip/i.test(msg)) {
    return '올바른 Apple iWork(.pages · .numbers · .key) 파일이 아니거나 손상된 파일입니다.';
  }
  if (/exceeded.*limit|maxUncompressedBytes|maxCompressionRatio/i.test(msg)) {
    return '문서 크기가 허용 한도를 초과하여 열 수 없습니다.';
  }
  return msg || 'iWork 문서를 열지 못했습니다.';
}

function shouldFallbackWithoutWorker(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false;
  if (error instanceof IworkContainerMismatchError) return false;
  const msg = error instanceof Error ? error.message : String(error ?? '');
  if (/iwpv2|encrypt|password|corrupted zip|end of central directory|not a zip/i.test(msg)) {
    return false;
  }
  return true;
}

export async function openIworkInContainer(
  buffer: ArrayBuffer,
  target: HTMLDivElement,
  filename: string,
  signal?: AbortSignal,
): Promise<IworkViewerInstance> {
  const kind = iworkKindFromFilename(filename);
  if (kind === 'pages') {
    const modernPages = parseModernPagesDocument(buffer, filename);
    if (signal?.aborted) {
      throw new DOMException('iWork parsing was aborted.', 'AbortError');
    }
    if (modernPages) {
      return renderModernPagesDocument(modernPages, target);
    }
  }
  try {
    return await renderIworkDocument(buffer, target, kind, {
      workerUrl: iworkWorkerUrl,
      useWorker: true,
      embeddedPreview: 'fallback',
      signal,
    });
  } catch (err) {
    if (!shouldFallbackWithoutWorker(err)) {
      throw err;
    }
    return await renderIworkDocument(buffer, target, kind, {
      useWorker: false,
      embeddedPreview: 'fallback',
      signal,
    });
  }
}
