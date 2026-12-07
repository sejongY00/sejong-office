const fsp = require('node:fs/promises');
const path = require('node:path');

const IWORK_PACKAGE_EXTS = new Set(['.pages', '.numbers', '.key']);
const DEFAULT_MAX_PACKAGE_BYTES = 256 * 1024 * 1024;
const SKIPPED_ENTRY_NAMES = new Set(['.DS_Store', '__MACOSX']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(mtimeMs) {
  const d = new Date(Number.isFinite(mtimeMs) ? mtimeMs : Date.now());
  const year = Math.min(2107, Math.max(1980, d.getFullYear()));
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

function isIworkPackagePath(filePath) {
  if (typeof filePath !== 'string') return false;
  return IWORK_PACKAGE_EXTS.has(path.extname(filePath).toLowerCase());
}

/**
 * Recursively collect files inside an Apple iWork package directory and bundle them into
 * an uncompressed (STORE) ZIP archive using only Node built-ins.
 */
async function packDirectoryToZip(dirPath, options = {}) {
  const resolvedRoot = path.resolve(dirPath);
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_MAX_PACKAGE_BYTES;

  const rootStat = await fsp.stat(resolvedRoot);
  if (!rootStat.isDirectory()) {
    throw new Error(`패키지 디렉터리가 아닙니다: ${resolvedRoot}`);
  }

  let maxMtimeMs = rootStat.mtimeMs;
  let totalBytes = 0;
  const collected = [];

  async function walk(currentDir, relPrefix) {
    const dirents = await fsp.readdir(currentDir, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name));

    for (const dirent of dirents) {
      if (SKIPPED_ENTRY_NAMES.has(dirent.name) || dirent.isSymbolicLink()) {
        continue;
      }
      const fullPath = path.join(currentDir, dirent.name);
      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;

      if (dirent.isDirectory()) {
        const subStat = await fsp.stat(fullPath);
        if (subStat.mtimeMs > maxMtimeMs) maxMtimeMs = subStat.mtimeMs;
        await walk(fullPath, relPath);
      } else if (dirent.isFile()) {
        const [data, stat] = await Promise.all([fsp.readFile(fullPath), fsp.stat(fullPath)]);
        totalBytes += data.byteLength;
        if (totalBytes > maxBytes) {
          const err = new Error(
            `iWork 패키지 크기(${Math.round(totalBytes / (1024 * 1024))}MB)가 제한(${Math.round(maxBytes / (1024 * 1024))}MB)을 초과했습니다.`,
          );
          err.code = 'EPACKAGETOOLARGE';
          throw err;
        }
        if (stat.mtimeMs > maxMtimeMs) maxMtimeMs = stat.mtimeMs;
        collected.push({
          nameBytes: Buffer.from(relPath, 'utf8'),
          data,
          crc: crc32(data),
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  await walk(resolvedRoot, '');

  if (collected.length === 0) {
    throw new Error('iWork 패키지 폴더 안에 읽을 수 있는 파일이 없습니다.');
  }

  let localTotal = 0;
  let centralTotal = 0;
  for (const item of collected) {
    localTotal += 30 + item.nameBytes.length + item.data.byteLength;
    centralTotal += 46 + item.nameBytes.length;
  }
  const eocdSize = 22;
  const out = Buffer.allocUnsafe(localTotal + centralTotal + eocdSize);

  let offset = 0;
  const offsets = [];
  for (const item of collected) {
    offsets.push(offset);
    const { dosTime, dosDate } = toDosTimeDate(item.mtimeMs);
    out.writeUInt32LE(0x04034b50, offset);
    out.writeUInt16LE(20, offset + 4);
    out.writeUInt16LE(0x0800, offset + 6);
    out.writeUInt16LE(0, offset + 8);
    out.writeUInt16LE(dosTime, offset + 10);
    out.writeUInt16LE(dosDate, offset + 12);
    out.writeUInt32LE(item.crc, offset + 14);
    out.writeUInt32LE(item.data.byteLength, offset + 18);
    out.writeUInt32LE(item.data.byteLength, offset + 22);
    out.writeUInt16LE(item.nameBytes.length, offset + 26);
    out.writeUInt16LE(0, offset + 28);
    item.nameBytes.copy(out, offset + 30);
    item.data.copy(out, offset + 30 + item.nameBytes.length);
    offset += 30 + item.nameBytes.length + item.data.byteLength;
  }

  const centralStart = offset;
  for (let i = 0; i < collected.length; i += 1) {
    const item = collected[i];
    const { dosTime, dosDate } = toDosTimeDate(item.mtimeMs);
    out.writeUInt32LE(0x02014b50, offset);
    out.writeUInt16LE(20, offset + 4);
    out.writeUInt16LE(20, offset + 6);
    out.writeUInt16LE(0x0800, offset + 8);
    out.writeUInt16LE(0, offset + 10);
    out.writeUInt16LE(dosTime, offset + 12);
    out.writeUInt16LE(dosDate, offset + 14);
    out.writeUInt32LE(item.crc, offset + 16);
    out.writeUInt32LE(item.data.byteLength, offset + 20);
    out.writeUInt32LE(item.data.byteLength, offset + 24);
    out.writeUInt16LE(item.nameBytes.length, offset + 28);
    out.writeUInt16LE(0, offset + 30);
    out.writeUInt16LE(0, offset + 32);
    out.writeUInt16LE(0, offset + 34);
    out.writeUInt16LE(0, offset + 36);
    out.writeUInt32LE(0, offset + 38);
    out.writeUInt32LE(offsets[i], offset + 42);
    item.nameBytes.copy(out, offset + 46);
    offset += 46 + item.nameBytes.length;
  }

  const centralSize = offset - centralStart;
  out.writeUInt32LE(0x06054b50, offset);
  out.writeUInt16LE(0, offset + 4);
  out.writeUInt16LE(0, offset + 6);
  out.writeUInt16LE(collected.length, offset + 8);
  out.writeUInt16LE(collected.length, offset + 10);
  out.writeUInt32LE(centralSize, offset + 12);
  out.writeUInt32LE(centralStart, offset + 16);
  out.writeUInt16LE(0, offset + 20);

  return {
    bytes: new Uint8Array(out.buffer, out.byteOffset, out.byteLength),
    lastModified: Math.floor(maxMtimeMs),
  };
}

/**
 * Read a document file from disk, transparently zipping macOS iWork package directories
 * (`.pages`, `.numbers`, `.key`) so the renderer receives standard ZIP bytes.
 */
async function readDocumentOrPackage(filePath, options = {}) {
  const resolved = path.resolve(String(filePath));
  const stat = await fsp.stat(resolved);

  if (stat.isFile()) {
    const buf = await fsp.readFile(resolved);
    return {
      path: resolved,
      name: path.basename(resolved),
      bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
      lastModified: Math.floor(stat.mtimeMs),
    };
  }

  if (stat.isDirectory() && isIworkPackagePath(resolved)) {
    const packed = await packDirectoryToZip(resolved, options);
    return {
      path: resolved,
      name: path.basename(resolved),
      bytes: packed.bytes,
      lastModified: packed.lastModified,
    };
  }

  const err = new Error(`EISDIR: illegal operation on a directory, read '${resolved}'`);
  err.code = 'EISDIR';
  throw err;
}

module.exports = {
  IWORK_PACKAGE_EXTS,
  isIworkPackagePath,
  packDirectoryToZip,
  readDocumentOrPackage,
};
