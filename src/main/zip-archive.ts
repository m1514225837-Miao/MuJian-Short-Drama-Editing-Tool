import zlib from 'node:zlib';

export interface ZipInputEntry {
  /** POSIX-style relative path inside the archive (e.g. "manifest.json" or "assets/coin.mov") */
  name: string;
  data: Buffer;
  /** Default: auto (true for JSON/text/fonts, false for already-compressed media) */
  compress?: boolean;
}

export interface ZipReadEntry {
  name: string;
  data: Buffer;
  compressedSize: number;
  uncompressedSize: number;
}

export interface ZipReadOptions {
  maxEntryBytes?: number;
  maxTotalBytes?: number;
  maxEntries?: number;
  maxCompressionRatio?: number;
  /** Optional filter: return true to extract this entry's bytes, false to skip it */
  filter?: (entryName: string) => boolean;
}

const SIG_LOCAL_FILE_HEADER = 0x04034b50;
const SIG_CENTRAL_DIR_HEADER = 0x02014b50;
const SIG_END_OF_CENTRAL_DIR = 0x06054b50;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const DEFAULT_MAX_ENTRY_BYTES = 512 * 1024 * 1024; // 512 MB per entry
const DEFAULT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB total uncompressed
const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_COMPRESSION_RATIO = 100; // applies to entries > 1 MB
const ZIP32_LIMIT = 0xffffffff;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Validates and normalizes an archive entry path to strict POSIX relative form.
 * Rejects path traversal (`..`), absolute paths, null bytes, and Windows drive prefixes.
 */
export function normalizeZipEntryName(rawName: string): string {
  const raw = String(rawName ?? '');
  if (!raw || raw.includes('\0')) {
    throw new Error('ZIP 条目路径无效（空路径或包含非法空字符）。');
  }
  const posix = raw.replace(/\\/g, '/');
  if (posix.startsWith('/') || /^[a-zA-Z]:/.test(posix)) {
    throw new Error(`ZIP 条目路径不安全（禁止绝对路径）：${raw}`);
  }
  const parts = posix.split('/');
  const clean: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      throw new Error(`ZIP 条目路径不安全（检测到目录穿越）：${raw}`);
    }
    clean.push(part);
  }
  if (clean.length === 0) {
    throw new Error(`ZIP 条目路径无效：${raw}`);
  }
  return clean.join('/');
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

const ALREADY_COMPRESSED_EXTS = new Set([
  'mp4',
  'mov',
  'm4v',
  'webm',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'mp3',
  'm4a',
  'aac',
  'woff',
  'woff2',
  'zip'
]);

function shouldCompressEntry(name: string, explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit;
  const dot = name.lastIndexOf('.');
  if (dot < 0) return true;
  const ext = name.slice(dot + 1).toLowerCase();
  return !ALREADY_COMPRESSED_EXTS.has(ext);
}

/**
 * Creates a standard PKZIP buffer with UTF-8 filename support (`0x0800`).
 */
export function createZipBuffer(entries: ZipInputEntry[]): Buffer {
  const { dosTime, dosDate } = encodeDosDateTime(new Date());
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const seenNames = new Set<string>();
  let localOffset = 0;

  for (const entry of entries) {
    const cleanName = normalizeZipEntryName(entry.name);
    if (seenNames.has(cleanName)) {
      throw new Error(`ZIP 中存在重复条目路径：${cleanName}`);
    }
    seenNames.add(cleanName);

    const nameBuf = Buffer.from(cleanName, 'utf8');
    if (nameBuf.length > 0xffff) {
      throw new Error(`ZIP 条目路径过长（超过 65535 字节）：${cleanName.slice(0, 80)}…`);
    }
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    if (rawData.length > ZIP32_LIMIT) {
      throw new Error(`单个文件超过 ZIP32 大小限制：${cleanName}`);
    }

    const checksum = crc32(rawData);
    let method = METHOD_STORE;
    let payload = rawData;

    if (shouldCompressEntry(cleanName, entry.compress) && rawData.length > 0) {
      const deflated = zlib.deflateRawSync(rawData, { level: 6 });
      if (deflated.length < rawData.length) {
        method = METHOD_DEFLATE;
        payload = deflated;
      }
    }

    if (localOffset > ZIP32_LIMIT) {
      throw new Error('模板包体积超过标准 ZIP 4GB 上限，请减少打包的特效视频数量。');
    }

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(SIG_LOCAL_FILE_HEADER, 0);
    lfh.writeUInt16LE(20, 4); // version needed to extract (2.0)
    lfh.writeUInt16LE(FLAG_UTF8, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra field length

    localParts.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(SIG_CENTRAL_DIR_HEADER, 0);
    cdh.writeUInt16LE(0x0314, 4); // version made by (Unix 2.0)
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(FLAG_UTF8, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(checksum, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra length
    cdh.writeUInt16LE(0, 32); // comment length
    cdh.writeUInt16LE(0, 34); // disk number start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE(0x81a40000, 38); // external attrs (-rw-r--r--)
    cdh.writeUInt32LE(localOffset, 42);

    centralParts.push(cdh, nameBuf);
    localOffset += lfh.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const entryCount = seenNames.size;
  if (entryCount > 0xffff) {
    throw new Error('ZIP 文件条目数量超出上限。');
  }
  if (localOffset > ZIP32_LIMIT || centralDirBuf.length > ZIP32_LIMIT) {
    throw new Error('模板包体积超过标准 ZIP 4GB 上限，请减少打包的特效视频数量。');
  }

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_END_OF_CENTRAL_DIR, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function decodeZipEntryName(nameBytes: Buffer, flags: number): string {
  if ((flags & FLAG_UTF8) !== 0) {
    return nameBytes.toString('utf8');
  }
  let hasHighBit = false;
  for (let i = 0; i < nameBytes.length; i++) {
    if (nameBytes[i] >= 0x80) {
      hasHighBit = true;
      break;
    }
  }
  if (!hasHighBit) {
    return nameBytes.toString('utf8');
  }
  // EFS UTF-8 flag is unset with non-ASCII bytes: try strict UTF-8 first, then legacy GB18030/Latin1 (QA-P3-06)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes);
  } catch {
    try {
      return new TextDecoder('gb18030', { fatal: true }).decode(nameBytes);
    } catch {
      return nameBytes.toString('latin1');
    }
  }
}

function findEOCDOffset(buf: Buffer): number {
  const minOffset = Math.max(0, buf.length - 22 - 0xffff);
  for (let pos = buf.length - 22; pos >= minOffset; pos--) {
    if (buf.readUInt32LE(pos) === SIG_END_OF_CENTRAL_DIR) {
      const commentLen = buf.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buf.length) {
        return pos;
      }
    }
  }
  return -1;
}

/**
 * Reads and verifies entries from a standard PKZIP buffer with path-traversal and zip-bomb protection.
 */
export function readZipEntries(buf: Buffer, options?: ZipReadOptions): ZipReadEntry[] {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('文件不是有效的 ZIP 模板包（文件头缺失或已损坏）。');
  }
  const eocdOffset = findEOCDOffset(buf);
  if (eocdOffset < 0) {
    throw new Error('文件不是有效的 ZIP 模板包（未找到中央目录结束标记）。');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 超大压缩包格式，请使用幕剪导出的标准模板包。');
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error('ZIP 模板包结构已损坏（中央目录越界）。');
  }

  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxCompressionRatio = options?.maxCompressionRatio ?? DEFAULT_MAX_COMPRESSION_RATIO;
  if (totalEntries > maxEntries) {
    throw new Error(`ZIP 模板包条目数超出安全上限（${totalEntries} > ${maxEntries}）。`);
  }
  let totalExtractedBytes = 0;
  let totalCompressedBytes = 0;

  const results: ZipReadEntry[] = [];
  const seenNames = new Set<string>();
  const claimedRanges: Array<[number, number]> = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new Error('ZIP 模板包结构已损坏（中央目录条目截断）。');
    }
    const sig = buf.readUInt32LE(cursor);
    if (sig !== SIG_CENTRAL_DIR_HEADER) {
      throw new Error('ZIP 模板包结构已损坏（无效中央目录签名）。');
    }

    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new Error('不支持带密码加密的 ZIP 模板包，请先取消密码后再导入。');
    }
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc = buf.readUInt32LE(cursor + 16);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 超大条目格式。');
    }

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error('ZIP 模板包结构已损坏（条目元数据越界）。');
    }
    const rawName = decodeZipEntryName(buf.subarray(cursor + 46, nameEnd), flags);
    cursor = nameEnd + extraLen + commentLen;

    // Skip directory entries
    if (rawName.endsWith('/') || rawName.endsWith('\\')) {
      continue;
    }

    const cleanName = normalizeZipEntryName(rawName);
    if (seenNames.has(cleanName)) {
      throw new Error(`ZIP 模板包包含重复条目路径（可能存在篡改或冲突）：${cleanName}`);
    }
    seenNames.add(cleanName);
    if (options?.filter && !options.filter(cleanName)) {
      continue;
    }

    if (uncompSize > maxEntryBytes) {
      throw new Error(`ZIP 条目体积超出安全上限：${cleanName}`);
    }
    const ratioCheckMinBytes = 64 * 1024;
    if (
      method === METHOD_DEFLATE &&
      uncompSize >= ratioCheckMinBytes &&
      (compSize === 0 || uncompSize / compSize > maxCompressionRatio)
    ) {
      throw new Error(`ZIP 条目压缩比异常（疑似压缩炸弹）：${cleanName}`);
    }
    const remainingBudget = Math.max(0, maxTotalBytes - totalExtractedBytes);
    if (uncompSize > remainingBudget) {
      throw new Error('ZIP 模板包总解压体积超出安全上限。');
    }

    if (localHeaderOffset + 30 > buf.length) {
      throw new Error(`ZIP 本地文件头越界：${cleanName}`);
    }
    if (buf.readUInt32LE(localHeaderOffset) !== SIG_LOCAL_FILE_HEADER) {
      throw new Error(`ZIP 本地文件头签名无效：${cleanName}`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length || dataEnd > cdOffset) {
      throw new Error(`ZIP 文件数据截断：${cleanName}`);
    }
    // Reject overlapping Central Directory entries pointing to shared compressed payload (ZIP bomb vector, QA-P1-03)
    const entryRangeStart = localHeaderOffset;
    const entryRangeEnd = dataEnd;
    for (const [prevStart, prevEnd] of claimedRanges) {
      if (entryRangeStart < prevEnd && prevStart < entryRangeEnd) {
        throw new Error(`ZIP 模板包包含重叠条目数据区间（疑似压缩炸弹或篡改）：${cleanName}`);
      }
    }
    claimedRanges.push([entryRangeStart, entryRangeEnd]);

    const compressed = buf.subarray(dataStart, dataEnd);
    let data: Buffer;
    if (method === METHOD_STORE) {
      if (compSize !== uncompSize || compSize > maxEntryBytes || compSize > remainingBudget) {
        throw new Error(`ZIP 未压缩条目长度声明不一致或超出上限：${cleanName}`);
      }
      data = Buffer.from(compressed);
    } else if (method === METHOD_DEFLATE) {
      // Never trust CD uncompSize alone: bound actual inflate allocation tightly by declared uncompSize AND remaining total budget (BUG-007)
      // For valid 0-byte DEFLATE entries, Node.js requires maxOutputLength >= 1 (QA-P1-03)
      const strictMaxOut =
        uncompSize === 0 ? 1 : Math.max(1, Math.min(uncompSize, maxEntryBytes, remainingBudget));
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: strictMaxOut });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/maxOutputLength|ERR_BUFFER_TOO_LARGE|larger than|length/i.test(msg)) {
          throw new Error(`ZIP 条目实际解压体积超出声明或安全上限（疑似压缩炸弹）：${cleanName}`);
        }
        throw err;
      }
      if (uncompSize === 0 && data.length !== 0) {
        throw new Error(`ZIP 条目实际解压体积超出声明或安全上限（疑似压缩炸弹）：${cleanName}`);
      }
      if (
        data.length >= ratioCheckMinBytes &&
        (compSize === 0 || data.length / compSize > maxCompressionRatio)
      ) {
        throw new Error(`ZIP 条目实际压缩比异常（疑似压缩炸弹）：${cleanName}`);
      }
    } else {
      throw new Error(`不支持的 ZIP 压缩算法（method=${method}）：${cleanName}`);
    }

    if (data.length !== uncompSize) {
      throw new Error(`ZIP 条目解压长度校验失败：${cleanName}`);
    }
    totalExtractedBytes += data.length;
    totalCompressedBytes += Math.max(1, compSize);
    if (totalExtractedBytes > maxTotalBytes) {
      throw new Error('ZIP 模板包总解压体积超出安全上限。');
    }
    if (
      totalExtractedBytes >= 1024 * 1024 &&
      totalExtractedBytes / Math.max(1, Math.min(totalCompressedBytes, buf.length)) > maxCompressionRatio
    ) {
      throw new Error(`ZIP 模板包总体压缩比异常（疑似压缩炸弹）：${cleanName}`);
    }
    const actualCrc = crc32(data);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP 条目 CRC32 校验失败（文件可能损坏）：${cleanName}`);
    }

    results.push({
      name: cleanName,
      data,
      compressedSize: compSize,
      uncompressedSize: uncompSize
    });
  }

  return results;
}

export function readZipEntryByName(
  buf: Buffer,
  targetName: string,
  options?: Omit<ZipReadOptions, 'filter'>
): Buffer | null {
  const normalizedTarget = normalizeZipEntryName(targetName);
  const found = readZipEntries(buf, { ...options, filter: (name) => name === normalizedTarget });
  return found[0]?.data ?? null;
}
