import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

// ============================================================================
// Common Structural & Numeric Sanitization Helpers
// ============================================================================

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function safeFiniteNumber(
  value: unknown,
  fallback: number,
  min?: number,
  max?: number
): number {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return fallback;
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  let clamped = n;
  if (min !== undefined && clamped < min) clamped = min;
  if (max !== undefined && clamped > max) clamped = max;
  return clamped;
}

// ============================================================================
// UTF-8 BOM Safe JSON Parsing (BUG-005)
// ============================================================================

export function stripUtf8Bom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseJsonStripBom(text: string): unknown {
  return JSON.parse(stripUtf8Bom(text));
}

export function readJsonFileStripBom(filePath: string): unknown {
  return parseJsonStripBom(fs.readFileSync(filePath, 'utf8'));
}

// ============================================================================
// Sensitive Data Redaction (BUG-067)
// ============================================================================

export function redactSensitiveText(text: string): string {
  if (!text) return '';
  return (
    text
      // URL embedded credentials https://user:pass@host (CHAOS-12)
      .replace(/(https?:\/\/[^/\s:@]+:)([^@\s/]+)(@)/gi, '$1***$3')
      // Authorization headers with optional auth scheme (Bearer / Basic / Token / Digest / ApiKey / AWS4-HMAC-SHA256)
      .replace(
        /(["']?authorization["']?\s*[:=]\s*["']?(?:(?:Bearer|Basic|Token|Digest|ApiKey|AWS4-HMAC-SHA256)\s+)?)([^"'\s&;,\r\n]{4,})/gi,
        '$1***'
      )
      // Standalone Bearer / Basic / Token prefixes outside Authorization headers
      .replace(/\b((?:Bearer|Basic|Token)\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1***')
      // Error messages like "Invalid API key provided: <secret>"
      .replace(
        /((?:invalid\s+)?api[\s_-]?key(?:\s+provided)?\s*[:=]\s*["']?)([^"'\s&;,\r\n]{4,})/gi,
        '$1***'
      )
      // OpenAI / Anthropic / Bailian DashScope / Groq / Aliyun / Google Gemini API keys
      .replace(/\b(sk-[A-Za-z0-9_-]{6,})/g, 'sk-***')
      .replace(/\b(gsk_[A-Za-z0-9_-]{6,})/g, 'gsk_***')
      .replace(/\b(LTAI[A-Za-z0-9]{8,})/g, 'LTAI***')
      .replace(/\b(AIza[0-9A-Za-z_-]{16,})/g, 'AIza***')
      // URL query parameters ?key=... / &token=... / &api_key=...
      .replace(/([?&](?:key|api[_-]?key|token|access[_-]?token|secret|signature)=)([^&#\s]{4,})/gi, '$1***')
      // JSON / query / header key-value credentials (OSS, API keys, app secret fields, tokens, signatures — QA-P2-07)
      .replace(
        /(["']?(?:api[_-]?key|x-api-key|openAIKey|openai[_-]?key|groqKey|groq[_-]?key|magpieKey|magpie[_-]?key|bailianKey|bailian[_-]?key|dashscope[_-]?api[_-]?key|access[_-]?token|security[_-]?token|x-oss-security-token|x-oss-signature|ossaccesskeyid|signature|secret[_-]?key|private[_-]?key|secret|password|token)["']?\s*[:=]\s*["']?)([^"'\s&;,\r\n]{4,})/gi,
        '$1***'
      )
  );
}

// ============================================================================
// Path Normalization, Windows Drive-Root & Security Boundaries
// (BUG-058, BUG-059, BUG-061, BUG-062, BUG-069)
// ============================================================================

export function isUncPath(filePath: string): boolean {
  const trimmed = String(filePath ?? '').trim();
  return (
    /^[\\/]{2}/.test(trimmed) ||
    /^\\\\\?\\UNC\\/i.test(trimmed)
  );
}

/**
 * Checks whether a directory on macOS contains app bundle markers
 * (`Contents/Info.plist` or `Contents/MacOS`) even without a `.app` suffix.
 */
export function isMacAppBundleDirectory(dirPath: string): boolean {
  if (process.platform !== 'darwin') return false;
  try {
    const st = fs.lstatSync(dirPath);
    if (!st.isDirectory()) return false;
    return (
      fs.existsSync(path.join(dirPath, 'Contents', 'Info.plist')) ||
      fs.existsSync(path.join(dirPath, 'Contents', 'MacOS'))
    );
  } catch {
    return false;
  }
}

/**
 * Returns a per-user isolated fallback directory under `os.tmpdir()` with `0o700`
 * permissions and rejects symlinks or directories owned by another user (BUG-061).
 */
export function getSecureOsTempFallbackDir(fallbackName: string): string {
  const uidTag = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
  const parentDir = path.join(os.tmpdir(), `dramacut-${uidTag}`);
  const ensureOwnedDir = (dir: string): void => {
    try {
      const lst = fs.lstatSync(dir);
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new Error(`临时目录路径不安全（符号链接或非目录）：${dir}`);
      }
      if (typeof process.getuid === 'function' && lst.uid !== process.getuid()) {
        throw new Error(`临时目录归属权异常：${dir}`);
      }
      if (process.platform !== 'win32') {
        try {
          fs.chmodSync(dir, 0o700);
        } catch {
          // ignore chmod failures on non-POSIX filesystems
        }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        return;
      }
      throw err;
    }
  };
  ensureOwnedDir(parentDir);
  const target = path.join(parentDir, fallbackName);
  ensureOwnedDir(target);
  return target;
}

export function isOwnedSecureTempDir(dirPath: string): boolean {
  try {
    const lst = fs.lstatSync(dirPath);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return false;
    if (typeof process.getuid === 'function' && lst.uid !== process.getuid()) return false;
    return true;
  } catch {
    return false;
  }
}

export function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}

/**
 * Checks whether `candidatePath` equals or is strictly inside `rootPath`.
 * Safely handles Windows drive roots like `D:\` (avoiding `d:\\` bug BUG-069)
 * and POSIX root `/`.
 */
export function isPathUnderRoot(candidatePath: string, rootPath: string): boolean {
  if (!candidatePath || !rootPath) return false;
  const candidate = normalizePathForCompare(candidatePath);
  const root = normalizePathForCompare(rootPath);
  if (candidate === root) return true;
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate.startsWith(prefix);
}

export function isSymlinkPath(filePath: string): boolean {
  try {
    return fs.lstatSync(filePath).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Resolves the realpath of an existing file/directory, or of the deepest
 * existing ancestor joined with the remaining relative segments for a
 * destination file that does not yet exist.
 */
export function resolveCanonicalPathAllowMissing(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch (err) {
    // Do NOT silently swallow cyclic symlink loops (ELOOP) as non-existent paths (CHAOS-08)
    if ((err as NodeJS.ErrnoException)?.code === 'ELOOP') {
      throw new Error(`路径包含循环符号链接，已拒绝访问：${resolved}`);
    }
    // Walk upwards until an existing ancestor is found so symlinks on parent
    // directories are still resolved before security checks.
    const trailing: string[] = [];
    let current = resolved;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return path.join(current, ...trailing.reverse());
      }
      trailing.push(path.basename(current));
      current = parent;
      try {
        const realParent = fs.realpathSync(current);
        return path.join(realParent, ...trailing.reverse());
      } catch (innerErr) {
        if ((innerErr as NodeJS.ErrnoException)?.code === 'ELOOP') {
          throw new Error(`父目录路径包含循环符号链接，已拒绝访问：${current}`);
        }
        // keep walking up
      }
    }
  }
}

export const DANGEROUS_EXEC_AND_BUNDLE_EXTS = new Set([
  // macOS executable bundles & shortcuts
  '.app',
  '.appex',
  '.bundle',
  '.plugin',
  '.prefpane',
  '.service',
  '.qlgenerator',
  '.mdimporter',
  '.saver',
  '.action',
  '.workflow',
  '.pkg',
  '.mpkg',
  '.dmg',
  '.kext',
  '.framework',
  '.xpc',
  '.inetloc',
  '.webloc',
  '.command',
  '.tool',
  '.terminal',
  '.osascript',
  '.scpt',
  '.scptd',
  '.osax',
  '.applescript',
  // Windows executables, scripts & shortcuts
  '.exe',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.msp',
  '.scr',
  '.pif',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.ps1',
  '.psm1',
  '.psd1',
  '.lnk',
  '.url',
  '.hta',
  '.cpl',
  '.reg',
  '.inf',
  '.msc',
  '.gadget',
  // Unix / cross-platform scripts & packages
  '.sh',
  '.bash',
  '.zsh',
  '.csh',
  '.ksh',
  '.fish',
  '.py',
  '.rb',
  '.pl',
  '.php',
  '.jar',
  '.desktop',
  '.appimage',
  '.run'
]);

/**
 * Checks whether the file itself OR any ancestor directory segment carries a
 * dangerous executable/bundle extension (e.g. `/tmp/Evil.app/Contents/MacOS/bin`).
 */
export function hasDangerousBundleOrExecExtension(filePath: string): boolean {
  const normalized = path.resolve(filePath);
  const segments = normalized.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    const ext = path.extname(seg).toLowerCase();
    if (ext && DANGEROUS_EXEC_AND_BUNDLE_EXTS.has(ext)) {
      return true;
    }
  }
  return false;
}

const SENSITIVE_APP_FILENAMES = new Set([
  'secrets.json',
  'secrets.json.bak',
  '.keychain-migrated.json',
  'library.json',
  'library.json.bak',
  'preferences.json',
  'preferences.json.bak',
  'window-state.json',
  '.dramacut-tags.json',
  '.dramacut-fonts.json',
  '.dramacut_effects_initialized',
  'crash.log'
]);

export function isSensitiveAppMetadataFile(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (!base) return false;
  if (SENSITIVE_APP_FILENAMES.has(base)) return true;
  if (base.startsWith('.dramacut')) return true;
  if (
    base.startsWith('secrets.json.') ||
    base.startsWith('library.json.') ||
    base.startsWith('preferences.json.')
  ) {
    return true;
  }
  if (base.endsWith('.tmp') && base.includes('.dramacut')) return true;
  return false;
}

export function isHiddenOrMetadataEntryName(entryName: string): boolean {
  const base = path.basename(entryName);
  if (!base) return true;
  if (base.startsWith('.')) return true;
  return isSensitiveAppMetadataFile(base);
}

export function sanitizeLayerIdForFilename(layerId: string, fallbackIndex = 0): string {
  const cleaned = String(layerId ?? '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || `layer_${fallbackIndex}`;
}

// ============================================================================
// Binary Magic-Byte Validation (BUG-001, BUG-007, BUG-012)
// ============================================================================

export function validateImageBufferMagic(buf: Buffer): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  if (!buf || buf.length <= 0) {
    return { valid: false, reason: '图片文件为空（0 字节）' };
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { valid: true, format: 'png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { valid: true, format: 'jpeg' };
  }
  if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      buf.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return { valid: true, format: 'gif' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, format: 'webp' };
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return { valid: true, format: 'bmp' };
  }
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { valid: true, format: 'heif' };
  }
  return { valid: false, reason: '图片文件头损坏或为伪造后缀文件' };
}

export function validateFontBufferMagic(
  buf: Buffer,
  options?: { allowCollection?: boolean }
): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  if (!buf || buf.length <= 0) {
    return { valid: false, reason: '字体文件为空（0 字节）' };
  }
  if (buf.length < 4) return { valid: false, reason: '字体文件头不完整' };
  const sig4 = buf.subarray(0, 4).toString('ascii');
  if (
    (buf[0] === 0x00 && buf[1] === 0x01 && buf[2] === 0x00 && buf[3] === 0x00) ||
    sig4 === 'true' ||
    sig4 === 'typ1'
  ) {
    return { valid: true, format: 'ttf' };
  }
  if (sig4 === 'OTTO') return { valid: true, format: 'otf' };
  if (sig4 === 'ttcf') {
    if (options?.allowCollection) return { valid: true, format: 'ttc' };
    return { valid: false, reason: '暂不支持 .ttc 字体集合文件，请转换为单个 .ttf/.otf 字体后再导入' };
  }
  if (sig4 === 'wOFF') return { valid: true, format: 'woff' };
  if (sig4 === 'wOF2') return { valid: true, format: 'woff2' };
  return { valid: false, reason: '字体文件头损坏或为伪造后缀文件' };
}

export function validateVideoBufferMagic(buf: Buffer): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  if (!buf || buf.length <= 0) {
    return { valid: false, reason: '视频文件为空（0 字节）' };
  }
  if (buf.length < 4) return { valid: false, reason: '视频文件头不完整' };
  // ISO BMFF (MP4 / MOV / M4V / 3GP)
  if (buf.length >= 8) {
    const box = buf.subarray(4, 8).toString('ascii');
    if (box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'wide' || box === 'free') {
      return { valid: true, format: 'mp4' };
    }
  }
  // Matroska / WebM EBML header
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { valid: true, format: 'matroska' };
  }
  // AVI (RIFF....AVI )
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'AVI '
  ) {
    return { valid: true, format: 'avi' };
  }
  // FLV
  if (buf[0] === 0x46 && buf[1] === 0x4c && buf[2] === 0x56 && buf[3] === 0x01) {
    return { valid: true, format: 'flv' };
  }
  // Ogg container
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { valid: true, format: 'ogg' };
  }
  // ASF / WMV
  if (buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75) {
    return { valid: true, format: 'asf' };
  }
  // MPEG-PS / MPEG-ES
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && (buf[3] === 0xba || buf[3] === 0xb3)) {
    return { valid: true, format: 'mpeg' };
  }
  // MPEG-TS (0x47 sync byte, optionally repeated at +188 or +192)
  if (buf[0] === 0x47 && (buf.length < 189 || buf[188] === 0x47 || (buf.length >= 193 && buf[192] === 0x47))) {
    return { valid: true, format: 'mpegts' };
  }
  return { valid: false, reason: '视频文件头损坏或为伪造后缀文件' };
}

export function validateAudioBufferMagic(buf: Buffer): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  if (!buf || buf.length <= 0) {
    return { valid: false, reason: '音频文件为空（0 字节）' };
  }
  if (buf.length < 4) return { valid: false, reason: '音频文件头不完整' };
  // MP3 ID3 tag
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    return { valid: true, format: 'mp3' };
  }
  // MP3 / ADTS AAC raw frame sync (11-bit sync word 0xFFE / 0xFFF)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x18) !== 0x08) {
    return { valid: true, format: 'mpeg-audio' };
  }
  // WAV (RIFF....WAVE)
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return { valid: true, format: 'wav' };
  }
  // FLAC
  if (buf.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { valid: true, format: 'flac' };
  }
  // Ogg (Vorbis / Opus)
  if (buf.subarray(0, 4).toString('ascii') === 'OggS') {
    return { valid: true, format: 'ogg' };
  }
  // M4A / MP4 audio (ISO BMFF)
  if (buf.length >= 8 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { valid: true, format: 'm4a' };
  }
  // AIFF / AIFC
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'FORM' &&
    (buf.subarray(8, 12).toString('ascii') === 'AIFF' || buf.subarray(8, 12).toString('ascii') === 'AIFC')
  ) {
    return { valid: true, format: 'aiff' };
  }
  // CAF
  if (buf.subarray(0, 4).toString('ascii') === 'caff') {
    return { valid: true, format: 'caf' };
  }
  // Matroska / WebM audio (mka/weba)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { valid: true, format: 'matroska' };
  }
  return { valid: false, reason: '音频文件头损坏或为伪造后缀文件' };
}

export function validateVideoMagicBytes(filePath: string): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { valid: false, reason: '目标不是有效文件' };
    if (stat.size <= 0) return { valid: false, reason: '视频文件为空（0 字节）' };
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(256, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return validateVideoBufferMagic(buf);
  } catch (err) {
    return {
      valid: false,
      reason: `无法读取视频文件：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function validateAudioMagicBytes(filePath: string): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { valid: false, reason: '目标不是有效文件' };
    if (stat.size <= 0) return { valid: false, reason: '音频文件为空（0 字节）' };
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(64, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return validateAudioBufferMagic(buf);
  } catch (err) {
    return {
      valid: false,
      reason: `无法读取音频文件：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function validateImageMagicBytes(filePath: string): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { valid: false, reason: '目标不是有效文件' };
    if (stat.size <= 0) return { valid: false, reason: '图片文件为空（0 字节）' };
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(64, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return validateImageBufferMagic(buf);
  } catch (err) {
    return {
      valid: false,
      reason: `无法读取图片文件：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function validateFontMagicBytes(filePath: string): {
  valid: boolean;
  format?: string;
  reason?: string;
} {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { valid: false, reason: '目标不是有效文件' };
    if (stat.size <= 0) return { valid: false, reason: '字体文件为空（0 字节）' };
    if (stat.size > 100 * 1024 * 1024) {
      return { valid: false, reason: '单个字体文件超过 100MB 上限' };
    }
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(Math.min(12, stat.size));
    try {
      fs.readSync(fd, buf, 0, buf.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    return validateFontBufferMagic(buf);
  } catch (err) {
    return {
      valid: false,
      reason: `无法读取字体文件：${err instanceof Error ? err.message : String(err)}`
    };
  }
}

// ============================================================================
// URL Origin & SSRF Guard Helpers (BUG-063, BUG-064)
// ============================================================================

export function normalizeUrlOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function expandIPv6ToGroups(rawIp: string): number[] | null {
  const clean = rawIp.split('%')[0].toLowerCase();
  // Convert trailing embedded IPv4 dotted quad (e.g. ::ffff:127.0.0.1 or 0:0:0:0:0:ffff:127.0.0.1) to two 16-bit hex groups
  const v4TailMatch = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(clean);
  let normalized = clean;
  if (v4TailMatch) {
    const parts = v4TailMatch[2].split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p) || p < 0 || p > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    normalized = `${v4TailMatch[1]}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 0) return null;
  const full = [...left, ...new Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const nums: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }
  return nums;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  // Strip brackets and trailing DNS root dots (e.g. `localhost.` -> `localhost` - CHAOS-12)
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  const hostNoZone = host.split('%')[0];
  const ipVer = net.isIP(hostNoZone);
  if (ipVer === 4) {
    const parts = hostNoZone.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast (224.0.0.0/4), Reserved (240.0.0.0/4) & Broadcast (255.255.255.255)
    return false;
  }
  if (ipVer === 6) {
    const groups = expandIPv6ToGroups(hostNoZone);
    if (!groups) return true;
    const isAllZeroPrefix6 =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    // Unspecified (::) and loopback (::1, 0:0:0:0:0:0:0:1)
    if (isAllZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) return true;
    // Unique local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    if ((groups[0] & 0xff00) === 0xff00) return true;
    // NAT64 well-known (64:ff9b::/96 & 64:ff9b:1::/48)
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) return true;
    // IPv4-mapped (::ffff:a.b.c.d / 0:0:0:0:0:ffff:a.b.c.d), IPv4-translated (::ffff:0:a.b.c.d), IPv4-compatible (::a.b.c.d)
    const isV4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      ((groups[4] === 0 && (groups[5] === 0xffff || groups[5] === 0)) ||
        (groups[4] === 0xffff && groups[5] === 0));
    if (isV4Mapped) {
      const hi = groups[6];
      const lo = groups[7];
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrLoopbackHost(dotted);
    }
    return false;
  }
  return false;
}

function isAllowedLanIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isFinite(p) || p < 0 || p > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 10) return true; // 10.0.0.0/8 RFC 1918 private LAN
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC 1918 private LAN
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC 1918 private LAN
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 RFC 6598 (Tailscale / virtual LAN)
  return false;
}

/**
 * Allowlist check for hosts permitted to use plaintext HTTP (loopback & trusted private LAN only).
 * Explicitly excludes public hosts, unspecified 0.0.0.0/::, multicast, and cloud metadata (169.254.0.0/16).
 */
export function isLocalOrLanHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host || host.startsWith('.') || host.includes('..')) return false;
  if (
    host === 'localhost' ||
    host === 'localhost.localdomain' ||
    (host.endsWith('.localhost') && host.length > '.localhost'.length) ||
    (host.endsWith('.local') && host.length > '.local'.length)
  ) {
    return true;
  }
  const hostNoZone = host.split('%')[0];
  const ipVer = net.isIP(hostNoZone);
  if (ipVer === 4) {
    return isAllowedLanIPv4(hostNoZone);
  }
  if (ipVer === 6) {
    const groups = expandIPv6ToGroups(hostNoZone);
    if (!groups) return false;
    const isLoopback =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1;
    if (isLoopback) return true; // ::1
    if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 Unique Local Address (ULA)
    if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local LAN
    const isV4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isV4Mapped) {
      const hi = groups[6];
      const lo = groups[7];
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isAllowedLanIPv4(dotted);
    }
    return false;
  }
  return false;
}
