import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { EffectsFontItem, EffectsFontsSnapshot } from '../shared/types';
import { fontCssFamilyForId } from '../shared/effects-v2';
import { renameFileWithRetrySync } from './disk-and-secrets';
import { moveToTrashOrDelete, uniqueDestinationPath } from './media-library-fs';
import {
  isPathUnderRoot,
  normalizePathForCompare,
  readJsonFileStripBom,
  validateFontMagicBytes
} from './security-utils';

export const FONTS_FOLDER_NAME = '字体';
export const PORTABLE_FONTS_META_FILENAME = '.dramacut-fonts.json';
export const SUPPORTED_FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);

interface PortableFontsMeta {
  version: 1;
  updatedAt: number;
  customNames: Record<string, string>;
}

interface ParsedNameCacheEntry {
  size: number;
  mtimeMs: number;
  detectedName: string;
}

const PARSED_NAME_CACHE_MAX = 5000;
const MAX_FONT_NAME_TABLE_BYTES = 2 * 1024 * 1024;
const parsedNameCache = new Map<string, ParsedNameCacheEntry>();

function safeRealpath(target: string): string {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function toPosixRelative(from: string, to: string): string {
  // Normalize to Unicode NFC so macOS NFD filenames match NFC/Windows font IDs seamlessly (QA-P2-14)
  return path.relative(from, to).split(path.sep).join('/').normalize('NFC');
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
}

export function fontsRootPath(mediaLibraryRoot: string): string {
  return path.join(path.resolve(mediaLibraryRoot), FONTS_FOLDER_NAME);
}

export function ensureFontsFolder(mediaLibraryRoot: string): string {
  const dir = fontsRootPath(mediaLibraryRoot);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function isSupportedFontExtension(extWithOrWithoutDot: string): boolean {
  const ext = extWithOrWithoutDot.replace(/^\./, '').trim().toLowerCase();
  return SUPPORTED_FONT_EXTS.has(ext);
}

// ============================================================================
// Zero-Dependency OpenType / TrueType / WOFF Embedded `name` Table Parser
// ============================================================================

function decodeUTF16BE(buf: Buffer): string {
  const len = Math.floor(buf.length / 2);
  let out = '';
  for (let i = 0; i < len; i++) {
    const code = buf.readUInt16BE(i * 2);
    if (code !== 0) out += String.fromCharCode(code);
  }
  return out;
}

function cleanFontNameCandidate(raw: string): string {
  // Strip control characters and collapse runs of whitespace
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length > 120) return '';
  return cleaned;
}

function extractNameTableBytes(buf: Buffer): Buffer | null {
  if (buf.length < 12) return null;
  const sig = buf.readUInt32BE(0);

  // Uncompressed SFNT: TrueType (0x00010000), OpenType CFF ('OTTO'), Apple TrueType ('true')
  if (sig === 0x00010000 || sig === 0x4f54544f || sig === 0x74727565) {
    const numTables = buf.readUInt16BE(4);
    if (numTables === 0 || numTables > 128) return null;
    if (12 + numTables * 16 > buf.length) return null;
    for (let i = 0; i < numTables; i++) {
      const entryOff = 12 + i * 16;
      const tag = buf.toString('ascii', entryOff, entryOff + 4);
      if (tag === 'name') {
        const offset = buf.readUInt32BE(entryOff + 8);
        const length = buf.readUInt32BE(entryOff + 12);
        if (length > 6 && offset + length <= buf.length) {
          return buf.subarray(offset, offset + length);
        }
        return null;
      }
    }
    return null;
  }

  // WOFF 1.0 ('wOFF' = 0x774F4646)
  if (sig === 0x774f4646 && buf.length >= 44) {
    const numTables = buf.readUInt16BE(12);
    if (numTables === 0 || numTables > 128) return null;
    if (44 + numTables * 20 > buf.length) return null;
    for (let i = 0; i < numTables; i++) {
      const entryOff = 44 + i * 20;
      const tag = buf.toString('ascii', entryOff, entryOff + 4);
      if (tag === 'name') {
        const offset = buf.readUInt32BE(entryOff + 4);
        const compLength = buf.readUInt32BE(entryOff + 8);
        const origLength = buf.readUInt32BE(entryOff + 12);
        if (
          compLength === 0 ||
          origLength === 0 ||
          compLength > origLength ||
          origLength > MAX_FONT_NAME_TABLE_BYTES ||
          offset + compLength > buf.length
        ) {
          return null;
        }
        const rawSlice = buf.subarray(offset, offset + compLength);
        if (compLength < origLength) {
          try {
            return zlib.inflateSync(rawSlice, {
              maxOutputLength: Math.min(origLength + 1024, MAX_FONT_NAME_TABLE_BYTES)
            });
          } catch {
            return null;
          }
        }
        return rawSlice;
      }
    }
  }

  return null;
}

const CHINESE_WIN_LANG_IDS = new Set([0x0804, 0x1004, 0x0404, 0x0c04, 0x1404]);
const SIMPLIFIED_CHINESE_WIN_LANG_IDS = new Set([0x0804, 0x1004]);

export function parseEmbeddedFontNameFromBuffer(buf: Buffer): string | null {
  const nameTable = extractNameTableBytes(buf);
  if (!nameTable) return null;
  return parseNameTableBytes(nameTable);
}

function parseNameTableBytes(nameTable: Buffer): string | null {
  if (nameTable.length < 6) return null;

  const count = nameTable.readUInt16BE(2);
  const stringOffset = nameTable.readUInt16BE(4);
  if (count === 0 || 6 + count * 12 > nameTable.length || stringOffset > nameTable.length) {
    return null;
  }

  // Cap parsed records & decoded string bytes to defeat overlapping-record OpenType CPU/OOM bombs (CHAOS-04)
  const MAX_NAME_RECORDS = 2048;
  const MAX_SINGLE_STRING_BYTES = 512;
  const MAX_TOTAL_DECODED_BYTES = 64 * 1024;
  const cappedCount = Math.min(count, MAX_NAME_RECORDS);
  let totalDecodedBytes = 0;

  let bestScore = -1;
  let bestName = '';

  for (let i = 0; i < cappedCount; i++) {
    if (totalDecodedBytes >= MAX_TOTAL_DECODED_BYTES) break;
    const recOff = 6 + i * 12;
    const platformID = nameTable.readUInt16BE(recOff);
    const encodingID = nameTable.readUInt16BE(recOff + 2);
    const languageID = nameTable.readUInt16BE(recOff + 4);
    const nameID = nameTable.readUInt16BE(recOff + 6);
    const length = nameTable.readUInt16BE(recOff + 8);
    const offset = nameTable.readUInt16BE(recOff + 10);

    // Interested in Full Font Name (4), Typographic Family (16), and Family Name (1)
    if (nameID !== 4 && nameID !== 16 && nameID !== 1) continue;
    const strStart = stringOffset + offset;
    const strEnd = strStart + length;
    if (length === 0 || length > MAX_SINGLE_STRING_BYTES || strEnd > nameTable.length) continue;

    totalDecodedBytes += length;
    let decoded = '';
    if (
      platformID === 0 ||
      (platformID === 3 && (encodingID === 0 || encodingID === 1 || encodingID === 10))
    ) {
      decoded = decodeUTF16BE(nameTable.subarray(strStart, strEnd));
    } else if (platformID === 1 && encodingID === 0) {
      decoded = nameTable.subarray(strStart, strEnd).toString('latin1');
    } else {
      continue;
    }

    const clean = cleanFontNameCandidate(decoded);
    if (!clean) continue;

    // Score language & nameID priority: Simplified Chinese > Traditional Chinese > Contains CJK > English > Other
    let langScore = 10;
    if (platformID === 3 && SIMPLIFIED_CHINESE_WIN_LANG_IDS.has(languageID)) {
      langScore = 100;
    } else if (platformID === 3 && CHINESE_WIN_LANG_IDS.has(languageID)) {
      langScore = 90;
    } else if (/[\u4E00-\u9FFF]/.test(clean)) {
      langScore = 80;
    } else if (platformID === 3 && languageID === 0x0409) {
      langScore = 50;
    } else if (platformID === 0) {
      langScore = 40;
    } else if (platformID === 1 && languageID === 0) {
      langScore = 30;
    }

    const idScore = nameID === 4 ? 9 : nameID === 16 ? 6 : 4;
    const score = langScore * 10 + idScore;
    if (score > bestScore) {
      bestScore = score;
      bestName = clean;
    }
  }

  return bestName || null;
}

function readSliceSync(fd: number, offset: number, length: number): Buffer | null {
  if (offset < 0 || length <= 0 || length > MAX_FONT_NAME_TABLE_BYTES) return null;
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const n = fs.readSync(fd, buf, totalRead, length - totalRead, offset + totalRead);
    if (n <= 0) return null;
    totalRead += n;
  }
  return buf;
}

function parseEmbeddedFontNameFromFile(filePath: string, fileSize: number): string | null {
  if (fileSize < 16) return null;
  const fd = fs.openSync(filePath, 'r');
  try {
    const headLen = Math.min(fileSize, 44);
    const head = readSliceSync(fd, 0, headLen);
    if (!head || head.length < 12) return null;
    const sig = head.readUInt32BE(0);

    // Uncompressed SFNT: TrueType, OpenType CFF, Apple TrueType
    if (sig === 0x00010000 || sig === 0x4f54544f || sig === 0x74727565) {
      const numTables = head.readUInt16BE(4);
      if (numTables === 0 || numTables > 128) return null;
      const dirBytes = numTables * 16;
      if (12 + dirBytes > fileSize) return null;
      const dirBuf = readSliceSync(fd, 12, dirBytes);
      if (!dirBuf) return null;
      for (let i = 0; i < numTables; i++) {
        const entryOff = i * 16;
        if (dirBuf.toString('ascii', entryOff, entryOff + 4) === 'name') {
          const offset = dirBuf.readUInt32BE(entryOff + 8);
          const length = dirBuf.readUInt32BE(entryOff + 12);
          if (length <= 6 || length > MAX_FONT_NAME_TABLE_BYTES || offset + length > fileSize) {
            return null;
          }
          const nameTable = readSliceSync(fd, offset, length);
          if (!nameTable) return null;
          return parseNameTableBytes(nameTable);
        }
      }
      return null;
    }

    // WOFF 1.0
    if (sig === 0x774f4646 && head.length >= 44) {
      const numTables = head.readUInt16BE(12);
      if (numTables === 0 || numTables > 128) return null;
      const dirBytes = numTables * 20;
      if (44 + dirBytes > fileSize) return null;
      const dirBuf = readSliceSync(fd, 44, dirBytes);
      if (!dirBuf) return null;
      for (let i = 0; i < numTables; i++) {
        const entryOff = i * 20;
        if (dirBuf.toString('ascii', entryOff, entryOff + 4) === 'name') {
          const offset = dirBuf.readUInt32BE(entryOff + 4);
          const compLength = dirBuf.readUInt32BE(entryOff + 8);
          const origLength = dirBuf.readUInt32BE(entryOff + 12);
          if (
            compLength === 0 ||
            origLength === 0 ||
            compLength > origLength ||
            origLength > MAX_FONT_NAME_TABLE_BYTES ||
            offset + compLength > fileSize
          ) {
            return null;
          }
          const rawSlice = readSliceSync(fd, offset, compLength);
          if (!rawSlice) return null;
          const nameTable =
            compLength < origLength
              ? zlib.inflateSync(rawSlice, {
                  maxOutputLength: Math.min(origLength + 1024, MAX_FONT_NAME_TABLE_BYTES)
                })
              : rawSlice;
          return parseNameTableBytes(nameTable);
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function detectFontDisplayName(filePath: string, stat?: fs.Stats): string {
  const fallback = path.basename(filePath, path.extname(filePath)).trim() || path.basename(filePath);
  try {
    const st = stat ?? fs.statSync(filePath);
    const cached = parsedNameCache.get(filePath);
    if (cached && cached.size === st.size && Math.abs(cached.mtimeMs - st.mtimeMs) < 1) {
      return cached.detectedName;
    }
    const ext = path.extname(filePath).slice(1).toLowerCase();
    let detected = fallback;
    if (ext === 'ttf' || ext === 'otf' || ext === 'woff') {
      const parsed = parseEmbeddedFontNameFromFile(filePath, st.size);
      if (parsed) detected = parsed;
    }
    if (parsedNameCache.size >= PARSED_NAME_CACHE_MAX) {
      const oldest = parsedNameCache.keys().next().value;
      if (oldest !== undefined) parsedNameCache.delete(oldest);
    }
    parsedNameCache.set(filePath, {
      size: st.size,
      mtimeMs: st.mtimeMs,
      detectedName: detected
    });
    return detected;
  } catch {
    return fallback;
  }
}

// ============================================================================
// Portable Font Aliases Metadata (.dramacut-fonts.json inside 幕剪素材库/字体)
// ============================================================================

function fontsMetaFilePath(fontsDir: string): string {
  return path.join(fontsDir, PORTABLE_FONTS_META_FILENAME);
}

export function loadPortableFontsMeta(mediaLibraryRoot: string): Record<string, string> {
  try {
    const dir = fontsRootPath(mediaLibraryRoot);
    const target = fontsMetaFilePath(dir);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return {};
    const raw = readJsonFileStripBom(target) as Partial<PortableFontsMeta>;
    const out: Record<string, string> = {};
    if (raw && typeof raw === 'object' && raw.customNames && typeof raw.customNames === 'object' && !Array.isArray(raw.customNames)) {
      for (const [k, v] of Object.entries(raw.customNames)) {
        if (typeof v !== 'string') continue;
        const cleanK = String(k).trim();
        const cleanV = v.trim();
        if (cleanK && cleanV) out[cleanK] = cleanV;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePortableFontsMeta(
  mediaLibraryRoot: string,
  customNames: Record<string, string>
): boolean {
  let tmp = '';
  try {
    const dir = ensureFontsFolder(mediaLibraryRoot);
    const target = fontsMetaFilePath(dir);
    tmp = path.join(dir, `.dramacut-fonts.${crypto.randomUUID()}.tmp`);
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(customNames)) {
      const ck = k.trim();
      const cv = v.trim();
      if (ck && cv) cleaned[ck] = cv;
    }
    const payload: PortableFontsMeta = {
      version: 1,
      updatedAt: Date.now(),
      customNames: cleaned
    };
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    renameFileWithRetrySync(tmp, target);
    return true;
  } catch {
    if (tmp) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup
      }
    }
    return false;
  }
}

// ============================================================================
// Scan, Import, Rename Alias & Trash Operations
// ============================================================================

export function scanEffectsFonts(mediaLibraryRoot: string): EffectsFontsSnapshot {
  const rawRoot = fontsRootPath(mediaLibraryRoot);
  const resolvedRoot = safeRealpath(rawRoot);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return {
      rootPath: resolvedRoot,
      rootExists: false,
      fonts: []
    };
  }

  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  const fonts: EffectsFontItem[] = [];
  const maxFonts = 5000;
  const maxDepth = 16; // Aligned with scanSectionMedia MAX_MEDIA_SCAN_DEPTH (CHAOS-11)

  function walk(dirPath: string, depth: number): void {
    if (depth > maxDepth || fonts.length >= maxFonts) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        if (fonts.length >= maxFonts) return;
        const ext = path.extname(entry.name).slice(1).toLowerCase();
        if (!SUPPORTED_FONT_EXTS.has(ext)) continue;
        const stdPath = safeRealpath(fullPath);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(stdPath);
        } catch {
          continue;
        }
        if (stat.size <= 0) continue;
        const relId = toPosixRelative(resolvedRoot, stdPath);
        const detectedName = detectFontDisplayName(stdPath, stat);
        const customName = customNames[relId]?.trim() || undefined;
        fonts.push({
          id: relId,
          path: stdPath,
          fileName: entry.name,
          fileExtension: ext,
          detectedName,
          displayName: customName || detectedName,
          customName,
          cssFamily: fontCssFamilyForId(relId),
          fileSizeBytes: stat.size,
          modifiedAt: stat.mtimeMs
        });
      }
    }
  }

  walk(resolvedRoot, 0);
  fonts.sort((a, b) => naturalCompare(a.displayName, b.displayName));

  return {
    rootPath: resolvedRoot,
    rootExists: true,
    fonts
  };
}

/**
 * Builds an EffectsFontsSnapshot directly from already-scanned `SectionMediaSnapshot` font files
 * without re-walking the `字体` directory tree a second time (BUG-048).
 */
export function scanEffectsFontsFromSection(
  mediaLibraryRoot: string,
  fontsSection: { rootPath: string; rootExists: boolean; files: Array<{ path: string; fileName: string; fileExtension: string; fileSizeBytes: number; modifiedAt: number }> }
): EffectsFontsSnapshot {
  if (!fontsSection.rootExists) {
    return {
      rootPath: fontsSection.rootPath,
      rootExists: false,
      fonts: []
    };
  }
  const resolvedRoot = safeRealpath(fontsSection.rootPath);
  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  const fonts: EffectsFontItem[] = [];
  for (const file of fontsSection.files) {
    if (fonts.length >= 5000) break;
    if (file.fileSizeBytes <= 0) continue;
    const ext = file.fileExtension.toLowerCase();
    if (!SUPPORTED_FONT_EXTS.has(ext)) continue;
    const relId = toPosixRelative(resolvedRoot, file.path);
    const detectedName = detectFontDisplayName(file.path, {
      size: file.fileSizeBytes,
      mtimeMs: file.modifiedAt
    } as fs.Stats);
    const customName = customNames[relId]?.trim() || undefined;
    fonts.push({
      id: relId,
      path: file.path,
      fileName: file.fileName,
      fileExtension: ext,
      detectedName,
      displayName: customName || detectedName,
      customName,
      cssFamily: fontCssFamilyForId(relId),
      fileSizeBytes: file.fileSizeBytes,
      modifiedAt: file.modifiedAt
    });
  }
  fonts.sort((a, b) => naturalCompare(a.displayName, b.displayName));
  return {
    rootPath: resolvedRoot,
    rootExists: true,
    fonts
  };
}

const MAX_IMPORT_FONT_BYTES = 100 * 1024 * 1024; // 100 MB safety ceiling (BUG-012)

/** Chunked streaming SHA-256 to avoid reading huge files entirely into V8 memory (BUG-012). */
function sha256File(filePath: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      h.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest('hex');
}

export interface ImportFontsResult {
  importedCount: number;
  duplicateCount: number;
  unsupportedFiles: Array<{ name: string; ext: string }>;
  importedFontIds: string[];
}

export function importFontsToLibrary(
  sourcePaths: string[],
  mediaLibraryRoot: string
): ImportFontsResult {
  const dir = ensureFontsFolder(mediaLibraryRoot);
  const stdDir = safeRealpath(dir);

  let importedCount = 0;
  let duplicateCount = 0;
  const unsupportedFiles: Array<{ name: string; ext: string }> = [];
  const importedFontIds: string[] = [];

  const placeFontFile = (srcFile: string): void => {
    const stdSrc = safeRealpath(srcFile);
    const fileName = path.basename(stdSrc);
    const ext = path.extname(fileName).slice(1).toLowerCase();
    if (!SUPPORTED_FONT_EXTS.has(ext)) {
      unsupportedFiles.push({ name: fileName, ext: ext || '无后缀' });
      return;
    }

    // Reject 0-byte, oversized (>100MB), or forged non-font binary headers before importing (BUG-012)
    let stSrc: fs.Stats;
    try {
      stSrc = fs.statSync(stdSrc);
    } catch {
      unsupportedFiles.push({ name: fileName, ext });
      return;
    }
    if (stSrc.size <= 0 || stSrc.size > MAX_IMPORT_FONT_BYTES || !validateFontMagicBytes(stdSrc).valid) {
      unsupportedFiles.push({ name: fileName, ext: stSrc.size <= 0 ? '空文件' : '非有效字体文件' });
      return;
    }

    // Already inside the fonts library directory (case-insensitive safe on macOS/Windows)
    if (
      isPathUnderRoot(stdSrc, stdDir) &&
      normalizePathForCompare(stdSrc) !== normalizePathForCompare(stdDir)
    ) {
      const relCheck = toPosixRelative(stdDir, stdSrc);
      duplicateCount += 1;
      importedFontIds.push(relCheck);
      return;
    }

    // Check if an identical file with the same name already exists in root of fonts dir
    const sameNameDest = path.join(stdDir, fileName);
    if (fs.existsSync(sameNameDest)) {
      try {
        const stDst = fs.statSync(sameNameDest);
        if (stSrc.size === stDst.size && sha256File(stdSrc) === sha256File(sameNameDest)) {
          duplicateCount += 1;
          importedFontIds.push(toPosixRelative(stdDir, safeRealpath(sameNameDest)));
          return;
        }
      } catch {
        // fall through to copy with unique name
      }
    }

    const dest = uniqueDestinationPath(stdDir, fileName);
    fs.copyFileSync(stdSrc, dest);
    importedCount += 1;
    importedFontIds.push(toPosixRelative(stdDir, safeRealpath(dest)));
  };

  const walkSourceDir = (srcDir: string, depth: number): void => {
    if (depth > 5) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(srcDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(srcDir, entry.name);
      if (entry.isDirectory()) {
        walkSourceDir(full, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).slice(1).toLowerCase();
        // When walking a folder, ignore unrelated non-font docs like README.txt/.jpg,
        // but still surface .ttc/.otc/.dfont/.eot as unsupported font formats
        if (
          SUPPORTED_FONT_EXTS.has(ext) ||
          ext === 'ttc' ||
          ext === 'otc' ||
          ext === 'dfont' ||
          ext === 'eot'
        ) {
          placeFontFile(full);
        }
      }
    }
  };

  for (const rawPath of sourcePaths) {
    if (!rawPath || !fs.existsSync(rawPath)) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(rawPath);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walkSourceDir(rawPath, 0);
    } else if (st.isFile()) {
      placeFontFile(rawPath);
    }
  }

  return {
    importedCount,
    duplicateCount,
    unsupportedFiles,
    importedFontIds
  };
}

export function renameEffectsFontAlias(
  mediaLibraryRoot: string,
  fontId: string,
  newName: string
): { displayName: string } {
  const cleanId = fontId.trim();
  if (!cleanId) throw new Error('字体标识不能为空。');
  const snapshot = scanEffectsFonts(mediaLibraryRoot);
  const target = snapshot.fonts.find((f) => f.id === cleanId);
  if (!target) throw new Error('未找到指定的字体文件。');

  const trimmed = Array.from(String(newName ?? '').trim()).slice(0, 80).join('').trim();
  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  if (!trimmed || trimmed === target.detectedName) {
    delete customNames[cleanId];
  } else {
    customNames[cleanId] = trimmed;
  }
  if (!savePortableFontsMeta(mediaLibraryRoot, customNames)) {
    throw new Error('保存字体别名失败：字体目录不可写入。');
  }
  return { displayName: customNames[cleanId] || target.detectedName };
}

export async function trashEffectsFont(
  mediaLibraryRoot: string,
  fontId: string
): Promise<{ deletedDisplayName: string }> {
  const cleanId = fontId.trim();
  if (!cleanId) throw new Error('字体标识不能为空。');
  const snapshot = scanEffectsFonts(mediaLibraryRoot);
  const target = snapshot.fonts.find((f) => f.id === cleanId);
  if (!target) throw new Error('未找到指定的字体文件。');

  await moveToTrashOrDelete(target.path);
  parsedNameCache.delete(target.path);
  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  if (Object.prototype.hasOwnProperty.call(customNames, cleanId)) {
    delete customNames[cleanId];
    savePortableFontsMeta(mediaLibraryRoot, customNames);
  }
  return { deletedDisplayName: target.displayName };
}

export function remapFontIdByRelMoves(
  existingFontId: string | null | undefined,
  relMoves: Array<[string, string]>
): string | null {
  const clean = (existingFontId ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!clean || relMoves.length === 0) return null;
  const caseInsensitive = process.platform === 'win32' || process.platform === 'darwin';
  const cmpClean = caseInsensitive ? clean.toLowerCase() : clean;

  for (const [rawOld, rawNew] of relMoves) {
    const oldRel = rawOld.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const newRel = rawNew.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!oldRel || !newRel || oldRel === newRel) continue;
    const cmpOld = caseInsensitive ? oldRel.toLowerCase() : oldRel;
    if (cmpClean === cmpOld) {
      return newRel;
    }
    if (cmpClean.startsWith(`${cmpOld}/`)) {
      return `${newRel}${clean.slice(oldRel.length)}`;
    }
  }
  return null;
}

export function remapPortableFontAliases(
  mediaLibraryRoot: string,
  relMoves: Array<[string, string]>
): boolean {
  if (relMoves.length === 0) return false;
  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  const entries = Object.entries(customNames);
  if (entries.length === 0) return false;

  let changed = false;
  const nextNames: Record<string, string> = {};
  for (const [key, val] of entries) {
    const mapped = remapFontIdByRelMoves(key, relMoves);
    if (mapped && mapped !== key) {
      nextNames[mapped] = val;
      changed = true;
    } else {
      nextNames[key] = val;
    }
  }
  if (!changed) return false;
  return savePortableFontsMeta(mediaLibraryRoot, nextNames);
}

export function prunePortableFontAliases(
  mediaLibraryRoot: string,
  existingFontIds?: ReadonlySet<string>
): boolean {
  const customNames = loadPortableFontsMeta(mediaLibraryRoot);
  const keys = Object.keys(customNames);
  if (keys.length === 0) return false;

  const validIds =
    existingFontIds ?? new Set(scanEffectsFonts(mediaLibraryRoot).fonts.map((f) => f.id));
  let changed = false;
  const nextNames: Record<string, string> = {};
  for (const key of keys) {
    if (validIds.has(key)) {
      nextNames[key] = customNames[key];
    } else {
      changed = true;
    }
  }
  if (!changed) return false;
  return savePortableFontsMeta(mediaLibraryRoot, nextNames);
}
