// Real "open / save" through the File System Access API (desktop Chrome, Edge, Whale).
// A file opened through the picker or dropped onto the page keeps its handle, so Save overwrites
// that same file on disk. Other browsers (Safari, Firefox, mobile) fall back to <input> + download.

import { zipSync } from 'fflate';
import { extensionOf, isIwork } from '@/config/app';
import type { DesktopFileSystemFileHandle } from '@/pwa/fileLaunch';
import { downloadBlob } from '@/utils/downloadBlob';
import { toZipEntryBytes } from '@/utils/ooxmlSafety';

type PickerType = { description?: string; accept: Record<string, string[]> };
type PermissionHandle = FileSystemFileHandle & {
  queryPermission(desc: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(desc: { mode: 'readwrite' }): Promise<PermissionState>;
};
type PickerWindow = Window & {
  showOpenFilePicker?(options: {
    multiple?: boolean;
    types?: PickerType[];
  }): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?(options: {
    suggestedName?: string;
    types?: PickerType[];
  }): Promise<FileSystemFileHandle>;
};
type HandleItem = DataTransferItem & {
  getAsFileSystemHandle?(): Promise<FileSystemHandle | null>;
  webkitGetAsEntry?(): FileSystemEntryLike | null;
};

type FileSystemEntryLike = {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
  file?(success: (file: File) => void, error?: (err: unknown) => void): void;
  createReader?(): {
    readEntries(
      success: (entries: FileSystemEntryLike[]) => void,
      error?: (err: unknown) => void,
    ): void;
  };
};

type IterableDirectoryHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterableIterator<FileSystemHandle>;
};

const SKIPPED_PACKAGE_ENTRIES = new Set(['.DS_Store', '__MACOSX']);

async function collectDirectoryHandleEntries(
  dirHandle: FileSystemDirectoryHandle,
  prefix: string,
  entries: Record<string, Uint8Array>,
): Promise<number> {
  let maxLastModified = 0;
  for await (const child of (dirHandle as IterableDirectoryHandle).values()) {
    if (SKIPPED_PACKAGE_ENTRIES.has(child.name)) continue;
    const relPath = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.kind === 'directory') {
      const subMod = await collectDirectoryHandleEntries(
        child as FileSystemDirectoryHandle,
        relPath,
        entries,
      );
      if (subMod > maxLastModified) maxLastModified = subMod;
    } else if (child.kind === 'file') {
      const file = await (child as FileSystemFileHandle).getFile();
      if (file.lastModified > maxLastModified) maxLastModified = file.lastModified;
      entries[relPath] = toZipEntryBytes(new Uint8Array(await file.arrayBuffer()));
    }
  }
  return maxLastModified;
}

async function packDirectoryHandleToIworkFile(
  dirHandle: FileSystemDirectoryHandle,
): Promise<File | null> {
  const entries: Record<string, Uint8Array> = {};
  const maxLastModified = await collectDirectoryHandleEntries(dirHandle, '', entries);
  if (Object.keys(entries).length === 0) return null;
  const zipped = zipSync(entries, { level: 0 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new File([copy], dirHandle.name, {
    lastModified: maxLastModified || Date.now(),
  });
}

function readAllDirectoryEntries(entry: FileSystemEntryLike): Promise<FileSystemEntryLike[]> {
  return new Promise((resolve, reject) => {
    const reader = entry.createReader?.();
    if (!reader) {
      resolve([]);
      return;
    }
    const all: FileSystemEntryLike[] = [];
    const readNext = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) {
            resolve(all);
            return;
          }
          all.push(...batch);
          readNext();
        },
        (err) => reject(err),
      );
    };
    readNext();
  });
}

function readEntryAsFile(entry: FileSystemEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    if (!entry.file) {
      reject(new Error(`파일을 읽을 수 없습니다: ${entry.name}`));
      return;
    }
    entry.file(resolve, reject);
  });
}

async function collectWebkitEntryFiles(
  entry: FileSystemEntryLike,
  prefix: string,
  entries: Record<string, Uint8Array>,
): Promise<number> {
  let maxLastModified = 0;
  const children = await readAllDirectoryEntries(entry);
  for (const child of children) {
    if (SKIPPED_PACKAGE_ENTRIES.has(child.name)) continue;
    const relPath = prefix ? `${prefix}/${child.name}` : child.name;
    if (child.isDirectory) {
      const subMod = await collectWebkitEntryFiles(child, relPath, entries);
      if (subMod > maxLastModified) maxLastModified = subMod;
    } else if (child.isFile) {
      const file = await readEntryAsFile(child);
      if (file.lastModified > maxLastModified) maxLastModified = file.lastModified;
      entries[relPath] = toZipEntryBytes(new Uint8Array(await file.arrayBuffer()));
    }
  }
  return maxLastModified;
}

async function packWebkitEntryToIworkFile(entry: FileSystemEntryLike): Promise<File | null> {
  const entries: Record<string, Uint8Array> = {};
  const maxLastModified = await collectWebkitEntryFiles(entry, '', entries);
  if (Object.keys(entries).length === 0) return null;
  const zipped = zipSync(entries, { level: 0 });
  const copy = new Uint8Array(zipped.byteLength);
  copy.set(zipped);
  return new File([copy], entry.name, {
    lastModified: maxLastModified || Date.now(),
  });
}

const picker = window as PickerWindow;
const handles = new WeakMap<File, FileSystemFileHandle>();
// Disk version (lastModified) each handle's contents were last read at or written as. Another app
// editing the file moves the disk version past this.
const knownVersion = new WeakMap<FileSystemFileHandle, number>();
// Handles we are writing right now, so our own save isn't reported as an outside change.
const writing = new WeakSet<FileSystemFileHandle>();

function remember(file: File, handle: FileSystemFileHandle): File {
  handles.set(file, handle);
  knownVersion.set(handle, file.lastModified);
  return file;
}

export function bindFileHandle(file: File, handle: FileSystemFileHandle): File {
  return remember(file, handle);
}

/** The on-disk file this File was read from, if the browser gave us one. */
export function handleOf(file: File | null | undefined): FileSystemFileHandle | null {
  return (file && handles.get(file)) ?? null;
}

function pickerTypes(extensions: string[]): PickerType[] | undefined {
  // The MIME key is only a bucket; Chrome filters by the extensions.
  return extensions.length
    ? [{ description: '지원 파일', accept: { 'application/octet-stream': extensions } }]
    : undefined;
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Open button handler. Uses the native picker when available (so the file can be saved in place),
 * otherwise clicks the given <input type=file>, whose change handler stays the fallback path.
 */
export async function pickFiles(
  input: HTMLInputElement | null,
  onFiles: (files: File[]) => void,
): Promise<void> {
  if (!picker.showOpenFilePicker || !input) {
    input?.click();
    return;
  }
  // Wildcards such as image/* can't be expressed as extensions; let the input handle those.
  const accept = input.accept.split(',').map((s) => s.trim()).filter(Boolean);
  if (accept.some((a) => a.endsWith('/*'))) {
    input.click();
    return;
  }
  try {
    const picked = await picker.showOpenFilePicker({
      multiple: input.multiple,
      types: pickerTypes(accept.filter((a) => a.startsWith('.'))),
    });
    const files = await Promise.all(
      picked.map(async (handle) => remember(await handle.getFile(), handle)),
    );
    if (files.length) onFiles(files);
  } catch (err) {
    if (!isAbort(err)) throw err;
  }
}

/** Files from a drop event, with their disk handles when the browser offers them. */
export function filesFromDrop(event: DragEvent): Promise<File[]> {
  const plain = Array.from(event.dataTransfer?.files ?? []);
  const items = Array.from(event.dataTransfer?.items ?? []).filter(
    (item) => item.kind === 'file',
  );
  // getAsFileSystemHandle / webkitGetAsEntry must be called synchronously, before the drop event returns.
  const pendingHandles = items.map((item) => (item as HandleItem).getAsFileSystemHandle?.());
  const webkitEntries = items.map((item) => (item as HandleItem).webkitGetAsEntry?.() ?? null);

  if (pendingHandles.length && !pendingHandles.some((p) => !p)) {
    return Promise.all(pendingHandles)
      .then(async (found) => {
        const files: File[] = [];
        for (const handle of found) {
          if (!handle) continue;
          if (handle.kind === 'file') {
            const fileHandle = handle as FileSystemFileHandle;
            files.push(remember(await fileHandle.getFile(), fileHandle));
          } else if (handle.kind === 'directory' && isIwork(handle.name)) {
            const packed = await packDirectoryHandleToIworkFile(handle as FileSystemDirectoryHandle);
            if (packed) files.push(packed);
          }
        }
        return files.length ? files : plain;
      })
      .catch(() => plain);
  }

  const hasIworkPackageDir = webkitEntries.some(
    (entry) => Boolean(entry && entry.isDirectory && isIwork(entry.name)),
  );
  if (!hasIworkPackageDir) {
    return Promise.resolve(plain);
  }

  return Promise.all(
    webkitEntries.map(async (entry, idx) => {
      if (entry && entry.isDirectory && isIwork(entry.name)) {
        return packWebkitEntryToIworkFile(entry);
      }
      if (entry && entry.isFile) {
        return readEntryAsFile(entry);
      }
      return plain[idx] ?? null;
    }),
  )
    .then((resolved) => {
      const files = resolved.filter((file): file is File => Boolean(file));
      return files.length ? files : plain;
    })
    .catch(() => plain);
}

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'mdown', 'csv']);

async function readLastModified(handle: FileSystemFileHandle): Promise<number> {
  const desktopHandle = handle as DesktopFileSystemFileHandle;
  if (typeof desktopHandle.getLastModified === 'function') {
    return desktopHandle.getLastModified();
  }
  // getFile() only reads metadata in browsers; desktop handles prefer statFile via getLastModified().
  return (await handle.getFile()).lastModified;
}

function assertNonEmptySaveBlob(
  blob: Blob,
  fileName: string,
  hasTargetHandle: boolean,
): void {
  if (blob.size > 0) return;
  const ext = extensionOf(fileName);
  if (hasTargetHandle || !TEXT_EXTENSIONS.has(ext)) {
    throw new Error('저장할 파일 데이터가 비어 있어 저장할 수 없습니다.');
  }
}

/** True when another app has changed the file since we last read or wrote it. */
export async function changedOnDisk(handle: FileSystemFileHandle): Promise<boolean> {
  if (writing.has(handle)) return false;
  const known = knownVersion.get(handle);
  if (known === undefined) return false;
  try {
    return (await readLastModified(handle)) !== known;
  } catch {
    // Moved, deleted or permission lost: nothing to reload from.
    return false;
  }
}

/** Fresh contents from disk (for "reload"), keeping the handle so Save still overwrites it. */
export async function readFromDisk(handle: FileSystemFileHandle): Promise<File> {
  return remember(await handle.getFile(), handle);
}

/** "Keep my version": stop reporting the current disk version as a change. */
export async function acceptDiskVersion(handle: FileSystemFileHandle): Promise<void> {
  knownVersion.set(handle, await readLastModified(handle));
}

async function canWrite(handle: FileSystemFileHandle): Promise<boolean> {
  const h = handle as PermissionHandle;
  if (!h.queryPermission) return true;
  if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
}

/**
 * Save button handler: overwrite `handle` if given, else ask where to save, else download.
 * Call it straight from the click: the permission prompt and save dialog need that user gesture,
 * which is why the bytes come from `produce` only after the target is settled.
 * Returns the file written to (keep it for the next save), or null when cancelled or downloaded.
 * Pass `onSaved` when callers need to distinguish a completed download from cancellation.
 */
export async function saveFile(
  options: {
    suggestedName: string;
    handle?: FileSystemFileHandle | null;
    onSaved?: (handle: FileSystemFileHandle | null) => void;
  },
  produce: () => Blob | Promise<Blob>,
): Promise<FileSystemFileHandle | null> {
  let target: FileSystemFileHandle | null = null;
  try {
    if (options.handle && (await canWrite(options.handle))) {
      target = options.handle;
    } else if (picker.showSaveFilePicker) {
      const ext = /\.[^.]+$/.exec(options.suggestedName)?.[0];
      target = await picker.showSaveFilePicker({
        suggestedName: options.suggestedName,
        types: pickerTypes(ext ? [ext] : []),
      });
    }
  } catch (err) {
    if (isAbort(err)) return null;
    // Lost user activation (SecurityError) or similar: still give the user the file.
    target = null;
  }

  if (
    target &&
    target === options.handle &&
    (await changedOnDisk(target)) &&
    !window.confirm(
      `${target.name} 파일이 다른 곳에서 수정됐습니다.\n덮어쓰면 그 수정 내용이 사라집니다. 덮어쓸까요?`,
    )
  ) {
    return null;
  }

  const blob = await produce();
  assertNonEmptySaveBlob(
    blob,
    target?.name ?? options.suggestedName,
    Boolean(options.handle || target),
  );
  if (!target) {
    downloadBlob(blob, options.suggestedName);
    options.onSaved?.(null);
    return null;
  }
  writing.add(target);
  try {
    const writable = await target.createWritable();
    await writable.write(blob);
    await writable.close();
    knownVersion.set(target, await readLastModified(target));
  } finally {
    writing.delete(target);
  }
  options.onSaved?.(target);
  return target;
}
