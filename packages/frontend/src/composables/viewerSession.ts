import type { ViewerKind } from '@/config/app';

interface PendingViewerFiles {
  kind: ViewerKind;
  files: File[];
}

let pending: PendingViewerFiles | null = null;
let iworkToken = 0;

export function stageViewerFiles(kind: ViewerKind, files: readonly File[]) {
  pending = { kind, files: [...files] };
  if (kind === 'iwork') {
    iworkToken += 1;
  }
}

export function iworkOpenToken(): number {
  return iworkToken;
}

export function consumeViewerFiles(kind: ViewerKind): File[] {
  if (pending?.kind !== kind) return [];
  const files = pending.files;
  pending = null;
  return files;
}
