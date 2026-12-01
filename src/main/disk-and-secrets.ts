import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type {
  BailianRegion,
  DisplaySettings,
  ExportConcurrencySetting,
  Library,
  MediaImportFileOperation,
  Project,
  SecretsAvailability,
  Source,
  VoiceSettings
} from '../shared/types';
import {
  builtinStitchTemplateID,
  makeEmptyStitchSlots,
  sanitizeTemplateSlotSpecs
} from '../shared/stitch-combiner';
import {
  defaultEffectsOverlaySettings,
  defaultEffectsTemplateConfig
} from '../shared/effects-schedule';
import {
  DEFAULT_EFFECTS_TAG_PRESETS,
  defaultEffectsPoolMeta,
  defaultEffectsSubtitleConfig,
  normalizeEffectsPoolMeta,
  normalizeEffectsSubtitleConfig
} from '../shared/effects-v2';
import { NarrativeRoleResolver, TranslationTarget } from '../shared/episode-parser';
import { normalizeDramaFocusStyle } from '../shared/analysis-config';
import { DEFAULT_PROJECT_NAME, inferExportRecordModule } from '../shared/export-naming';
import { normalizeExportReviewStatus } from '../shared/project-review';
import {
  getDefaultExportFolderPath,
  getDefaultMediaLibraryFolderPath,
  getElectronModule,
  getStorageRoot,
  normalizeMediaLibraryRoot
} from './paths';
import { isPlainObject, readJsonFileStripBom, safeFiniteNumber } from './security-utils';

const SWIFT_EPOCH_OFFSET_SEC = 978307200; // 2001-01-01T00:00:00Z

function makeUUID(): string {
  return crypto.randomUUID().toUpperCase();
}

export function createDefaultProject(name = DEFAULT_PROJECT_NAME): Project {
  const now = Date.now();
  return {
    id: makeUUID(),
    name,
    sources: [],
    clips: [],
    versions: [],
    target: 60.0,
    budget: 1.0,
    preferredCutStyle: null,
    candidateScope: '跨集混剪',
    lastCandidateSourceIDs: [],
    montageCandidates: [],
    activeCandidateID: null,
    variationCounter: 0,
    exports: [],
    focusStyle: '均衡综合',
    customFocusPrompt: '',
    storyContext: '',
    analysisVisionDetail: 'standard',
    translationTarget: 'zh',
    showTranslation: true,
    stitch: {
      activeTemplateID: builtinStitchTemplateID('三段口播标准版'),
      activeTemplateName: '三段口播标准版',
      activeTemplateKind: 'builtin',
      slots: makeEmptyStitchSlots('三段口播标准版'),
      generationMode: '全量穷举生成',
      randomCount: 10,
      aspectFit: '模糊填充',
      resolution: '1080×1920 高清竖屏',
      normalizeAudio: true,
      namingMode: '溯源全名',
      dedupProfile: 'off',
      dedupForceReencode: false,
      combinations: []
    },
    effects: {
      mode: '特效视频叠加',
      items: [],
      selectedItemID: null,
      config: defaultEffectsTemplateConfig(),
      overlayItems: [],
      selectedOverlayItemID: null,
      overlaySettings: defaultEffectsOverlaySettings(),
      layers: [],
      selectedLayerID: null,
      activeTemplateName: null,
      subtitleConfig: defaultEffectsSubtitleConfig(),
      originalVolume: 1.0,
      smartDucking: true,
      duckingFloorRatio: 0.68,
      resolution: '1080×1920 高清竖屏',
      aspectFit: '模糊填充'
    },
    lastError: null,
    lastFailedStage: null,
    pinned: false,
    archived: false,
    createdAt: now,
    updatedAt: now
  };
}

export function createDefaultLibrary(): Library {
  return {
    projects: [createDefaultProject(DEFAULT_PROJECT_NAME)],
    current: 0,
    sharedStitchPool: [],
    sharedStitchTemplates: [],
    sharedEffectsPresets: [],
    sharedEffectsTemplates: [],
    sharedTextStylePresets: [],
    sharedAnalysisPromptPresets: [],
    effectsPoolMeta: defaultEffectsPoolMeta()
  };
}

export function decodeDateValue(raw: unknown, fallback = Date.now()): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Swift ReferenceDate (< 2e9 usually) vs Unix ms (> 1e11)
    if (raw > 1e11) return raw;
    return Math.round((raw + SWIFT_EPOCH_OFFSET_SEC) * 1000);
  }
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export function encodeSwiftDate(ms: number): number {
  return ms / 1000 - SWIFT_EPOCH_OFFSET_SEC;
}

// ============================================================================
// File Fingerprinting (f1-<size>-<sha256> 3x1MB sampling + legacy compat)
// ============================================================================

const LEGACY_HASH_CACHE_MAX = 2000;
const legacyHashCache = new Map<string, { size: number; mtimeMs: number; hash: string }>();

function sleepSyncMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    // ignore in environments without SharedArrayBuffer
  }
}

export function renameFileWithRetrySync(srcPath: string, destPath: string, attempts = 4): void {
  let lastErr: unknown = null;
  const maxAttempts = Math.max(1, attempts);
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(srcPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException)?.code;
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < maxAttempts - 1) {
        sleepSyncMs(25 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  if (lastErr) throw lastErr;
}

function canonicalizePathForCompare(target: string): string {
  const abs = path.resolve(target);
  let resolved = abs;
  try {
    resolved = fs.realpathSync(abs);
  } catch {
    try {
      const parentReal = fs.realpathSync(path.dirname(abs));
      resolved = path.join(parentReal, path.basename(abs));
    } catch {
      resolved = abs;
    }
  }
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}

/**
 * Cross-platform same-file check resilient to case-insensitive filesystems (APFS/NTFS)
 * and symlinks/hard links.
 */
export function isSameFilePath(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (canonicalizePathForCompare(a) === canonicalizePathForCompare(b)) return true;
  try {
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    if (sa.ino !== 0 && sb.ino !== 0 && sa.dev === sb.dev && sa.ino === sb.ino) {
      return true;
    }
  } catch {
    // One or both paths may not exist yet
  }
  return false;
}

function makeCompactAtomicTmpPath(filePath: string): string {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  // Keep temp filename compact (<= ~82 bytes) so near-255B/MAX_PATH targets never fail with ENAMETOOLONG (QA-P3-06)
  const shortBase = Array.from(base).slice(0, 16).join('').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_');
  const tag = crypto.randomBytes(6).toString('hex');
  return path.join(dir, `.${shortBase || 'dc'}.${tag}.tmp`);
}

export function writeFileAtomicSync(
  filePath: string,
  content: string | Buffer,
  options?: { mode?: number }
): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = makeCompactAtomicTmpPath(filePath);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', options?.mode ?? 0o644);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    renameFileWithRetrySync(tmpPath, filePath, 4);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error
    }
    throw err;
  }
}

function isBackupableJsonFile(filePath: string, requireProjectsArray = false): Buffer | null {
  try {
    const rawBytes = fs.readFileSync(filePath);
    if (rawBytes.length === 0) return null;
    const text = rawBytes.toString('utf8').replace(/^\uFEFF/, '');
    const parsed: unknown = JSON.parse(text);
    if (!isPlainObject(parsed)) return null;
    if (requireProjectsArray && !Array.isArray(parsed.projects)) return null;
    return rawBytes;
  } catch {
    return null;
  }
}

export function refreshValidatedBackupSync(
  filePath: string,
  backupPath: string,
  options?: { requireProjectsArray?: boolean; mode?: number }
): void {
  if (!fs.existsSync(filePath)) return;
  const validBytes = isBackupableJsonFile(filePath, options?.requireProjectsArray === true);
  if (!validBytes) return;
  try {
    writeFileAtomicSync(backupPath, validBytes, options?.mode !== undefined ? { mode: options.mode } : undefined);
  } catch {
    // non-fatal backup failure; never corrupt existing valid .bak
  }
}

export async function writeFileAtomicAsync(
  filePath: string,
  content: string | Buffer,
  options?: {
    mode?: number;
    shouldCommit?: () => boolean;
    backupPath?: string;
    validateBackupProjectsArray?: boolean;
  }
): Promise<boolean> {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = makeCompactAtomicTmpPath(filePath);
  let fh: fs.promises.FileHandle | null = null;
  try {
    if (options?.shouldCommit && !options.shouldCommit()) {
      return false;
    }
    fh = await fs.promises.open(tmpPath, 'wx', options?.mode ?? 0o644);
    await fh.writeFile(content);
    await fh.datasync();
    await fh.close();
    fh = null;

    // Critical section on JS main thread: zero await between shouldCommit() check
    // and atomic rename so an in-flight async write can NEVER overwrite a newer flushSync().
    if (options?.shouldCommit && !options.shouldCommit()) {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {
        // ignore cleanup
      }
      return false;
    }

    if (options?.backupPath && fs.existsSync(filePath)) {
      refreshValidatedBackupSync(filePath, options.backupPath, {
        requireProjectsArray: options.validateBackupProjectsArray === true,
        mode: options.mode
      });
    }

    renameFileWithRetrySync(tmpPath, filePath, 4);
    return true;
  } catch (err) {
    if (fh !== null) {
      try {
        await fh.close();
      } catch {
        // ignore close error
      }
    }
    try {
      await fs.promises.unlink(tmpPath);
    } catch {
      // ignore unlink error
    }
    throw err;
  }
}

export function computeFastHash(filePath: string): string {
  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const sampleLimit = 3 * 1024 * 1024;
  const chunkSize = 1024 * 1024;
  const hasher = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    if (fileSize <= sampleLimit) {
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(1, fileSize)));
      let pos = 0;
      while (pos < fileSize) {
        const read = fs.readSync(fd, buf, 0, Math.min(buf.length, fileSize - pos), pos);
        if (read <= 0) break;
        hasher.update(buf.subarray(0, read));
        pos += read;
      }
    } else {
      const offsets = [
        0,
        Math.max(0, Math.floor(fileSize / 2) - Math.floor(chunkSize / 2)),
        Math.max(0, fileSize - chunkSize)
      ];
      const buf = Buffer.allocUnsafe(chunkSize);
      for (const offset of offsets) {
        let remaining = chunkSize;
        let cur = offset;
        while (remaining > 0) {
          const read = fs.readSync(fd, buf, 0, remaining, cur);
          if (read <= 0) break;
          hasher.update(buf.subarray(0, read));
          cur += read;
          remaining -= read;
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return `f1-${fileSize}-${hasher.digest('hex')}`;
}

export function computeLegacyFullHash(filePath: string): string {
  const realPath = fs.realpathSync(filePath);
  const stat = fs.statSync(realPath);
  const cached = legacyHashCache.get(realPath);
  if (cached && cached.size === stat.size && Math.abs(cached.mtimeMs - stat.mtimeMs) < 1) {
    return cached.hash;
  }
  const hasher = crypto.createHash('sha256');
  const fd = fs.openSync(realPath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    while (true) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      hasher.update(buf.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  const digest = hasher.digest('hex');
  if (legacyHashCache.size >= LEGACY_HASH_CACHE_MAX) {
    const oldest = legacyHashCache.keys().next().value;
    if (oldest !== undefined) legacyHashCache.delete(oldest);
  }
  legacyHashCache.set(realPath, { size: stat.size, mtimeMs: stat.mtimeMs, hash: digest });
  return digest;
}

export function matchesFileHash(filePath: string, expectedHash: string): boolean {
  if (!fs.existsSync(filePath)) return false;
  if (expectedHash.startsWith('f1-')) {
    return computeFastHash(filePath) === expectedHash;
  }
  return computeLegacyFullHash(filePath) === expectedHash;
}

// ============================================================================
// Library Persistence (library.json)
// ============================================================================

function hydrateSource(raw: Record<string, unknown>): Source {
  const segments = Array.isArray(raw.segments)
    ? raw.segments.filter(isPlainObject).map((seg) => ({
        start: safeFiniteNumber(seg.start, 0, 0),
        end: safeFiniteNumber(seg.end, 0, 0),
        text: String(seg.text ?? ''),
        translations: isPlainObject(seg.translations)
          ? (seg.translations as Record<string, string>)
          : {}
      }))
    : [];

  const hydratePick = (p: Record<string, unknown>) => {
    const kind = String(p.kind ?? '');
    const reason = String(p.reason ?? '');
    const score = safeFiniteNumber(p.score, 80, 0, 100);
    return {
      start: safeFiniteNumber(p.start, 0, 0),
      end: safeFiniteNumber(p.end, 0, 0),
      kind,
      reason,
      score,
      role: NarrativeRoleResolver.resolve(p.role as string | undefined, kind, reason, score)
    };
  };

  return {
    id: String(raw.id ?? makeUUID()),
    path: String(raw.path ?? ''),
    hash: String(raw.hash ?? ''),
    duration: safeFiniteNumber(raw.duration, 0, 0),
    width: Math.round(safeFiniteNumber(raw.width, 720, 1)),
    height: Math.round(safeFiniteNumber(raw.height, 1280, 1)),
    tracks: Array.isArray(raw.tracks)
      ? (raw.tracks.filter(isPlainObject) as unknown as Source['tracks'])
      : [],
    audio:
      typeof raw.audio === 'number' && Number.isInteger(raw.audio) && raw.audio >= 0
        ? raw.audio
        : null,
    episode: Math.max(1, Math.round(safeFiniteNumber(raw.episode, 1, 1))),
    forcedLanguage: String(raw.forcedLanguage ?? ''),
    segments,
    languages: Array.isArray(raw.languages)
      ? raw.languages.filter((x): x is string => typeof x === 'string')
      : [],
    through: safeFiniteNumber(raw.through, 0, 0),
    proposed: Array.isArray(raw.proposed)
      ? raw.proposed.filter(isPlainObject).map((p) => hydratePick(p))
      : null,
    visualThrough: safeFiniteNumber(raw.visualThrough, 0, 0),
    reviewed: Array.isArray(raw.reviewed)
      ? raw.reviewed.filter(isPlainObject).map((p) => hydratePick(p))
      : [],
    highlights: Array.isArray(raw.highlights)
      ? raw.highlights.filter(isPlainObject).map((c) => ({
          id: String(c.id ?? makeUUID()),
          source: String(c.source ?? ''),
          audio:
            typeof c.audio === 'number' && Number.isInteger(c.audio) && c.audio >= 0
              ? c.audio
              : null,
          pick: hydratePick(isPlainObject(c.pick) ? c.pick : {})
        }))
      : null,
    error: typeof raw.error === 'string' ? raw.error : null,
    voiceCost: safeFiniteNumber(raw.voiceCost, 0, 0),
    bailianTask: isPlainObject(raw.bailianTask)
      ? (raw.bailianTask as unknown as Source['bailianTask'])
      : null,
    aiCost: safeFiniteNumber(raw.aiCost, 0, 0),
    inputTokens: Math.round(safeFiniteNumber(raw.inputTokens, 0, 0)),
    outputTokens: Math.round(safeFiniteNumber(raw.outputTokens, 0, 0)),
    analysisRevision: Math.round(safeFiniteNumber(raw.analysisRevision, 0, 0)),
    displaySuffix: String(raw.displaySuffix ?? '')
  };
}

function hydratePick(p: Record<string, unknown>) {
  const kind = String(p.kind ?? '');
  const reason = String(p.reason ?? '');
  const score = safeFiniteNumber(p.score, 80, 0, 100);
  return {
    start: safeFiniteNumber(p.start, 0, 0),
    end: safeFiniteNumber(p.end, 0, 0),
    kind,
    reason,
    score,
    role: NarrativeRoleResolver.resolve(p.role as string | undefined, kind, reason, score)
  };
}

function hydrateClipEntry(raw: Record<string, unknown>): Project['clips'][number] {
  return {
    ...(raw as unknown as Project['clips'][number]),
    id: String(raw.id ?? makeUUID()),
    source: String(raw.source ?? ''),
    audio:
      typeof raw.audio === 'number' && Number.isInteger(raw.audio) && raw.audio >= 0
        ? raw.audio
        : null,
    pick: hydratePick(isPlainObject(raw.pick) ? raw.pick : {})
  };
}

function hydrateEffectsLayer(raw: Record<string, unknown>): Project['effects']['layers'][number] {
  const base = raw as unknown as Project['effects']['layers'][number];
  const out: Record<string, unknown> = {
    ...raw,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : makeUUID(),
    name: typeof raw.name === 'string' ? raw.name : '图层',
    visible: raw.visible !== undefined ? Boolean(raw.visible) : true,
    locked: Boolean(raw.locked),
    zIndex: Math.round(safeFiniteNumber(raw.zIndex, 0, -9999, 9999)),
    startOffset: safeFiniteNumber(raw.startOffset, 0, 0, 86400),
    duration: safeFiniteNumber(raw.duration, 3, 0.05, 86400),
    x: safeFiniteNumber(raw.x, 50, -200, 300),
    y: safeFiniteNumber(raw.y, 50, -200, 300),
    width: safeFiniteNumber(raw.width, 80, 1, 300),
    height: safeFiniteNumber(raw.height, 20, 1, 300),
    scale: safeFiniteNumber(raw.scale, 1, 0.05, 5),
    opacity: safeFiniteNumber(raw.opacity, 1, 0, 1)
  };
  if (raw.volume !== undefined) out.volume = safeFiniteNumber(raw.volume, 1, 0, 4);
  if (raw.playbackRate !== undefined) out.playbackRate = safeFiniteNumber(raw.playbackRate, 1, 0.25, 4);
  if (raw.fontSize !== undefined) out.fontSize = safeFiniteNumber(raw.fontSize, 42, 8, 360);
  if (raw.letterSpacing !== undefined) out.letterSpacing = safeFiniteNumber(raw.letterSpacing, 0, -20, 100);
  if (raw.lineHeight !== undefined) out.lineHeight = safeFiniteNumber(raw.lineHeight, 1.32, 0.6, 3);
  if (raw.strokeWidth !== undefined) out.strokeWidth = safeFiniteNumber(raw.strokeWidth, 0, 0, 40);
  if (raw.shadowBlur !== undefined) out.shadowBlur = safeFiniteNumber(raw.shadowBlur, 0, 0, 60);
  if (raw.bgAlpha !== undefined) out.bgAlpha = safeFiniteNumber(raw.bgAlpha, 0.6, 0, 1);
  if (raw.bgRadius !== undefined) out.bgRadius = safeFiniteNumber(raw.bgRadius, 12, 0, 100);
  if (raw.fadeInDuration !== undefined) out.fadeInDuration = safeFiniteNumber(raw.fadeInDuration, 0, 0, 10);
  if (raw.fadeOutDuration !== undefined) out.fadeOutDuration = safeFiniteNumber(raw.fadeOutDuration, 0, 0, 10);
  if (raw.animDuration !== undefined) out.animDuration = safeFiniteNumber(raw.animDuration, 0.35, 0.05, 5);
  if (raw.mediaTrimStart !== undefined) out.mediaTrimStart = safeFiniteNumber(raw.mediaTrimStart, 0, 0, 86400);
  if (raw.mediaTrimEnd !== undefined && raw.mediaTrimEnd !== null) {
    out.mediaTrimEnd = safeFiniteNumber(raw.mediaTrimEnd, 0, 0, 86400);
  }
  if (Array.isArray(raw.keyframes)) {
    out.keyframes = raw.keyframes.filter(isPlainObject).map((kf) => ({
      ...kf,
      id: typeof kf.id === 'string' && kf.id.trim() ? kf.id : makeUUID(),
      time: safeFiniteNumber(kf.time, 0, 0, 86400),
      ...(kf.x !== undefined ? { x: safeFiniteNumber(kf.x, Number(out.x), -200, 300) } : {}),
      ...(kf.y !== undefined ? { y: safeFiniteNumber(kf.y, Number(out.y), -200, 300) } : {}),
      ...(kf.width !== undefined ? { width: safeFiniteNumber(kf.width, Number(out.width), 1, 300) } : {}),
      ...(kf.height !== undefined ? { height: safeFiniteNumber(kf.height, Number(out.height), 1, 300) } : {}),
      ...(kf.scale !== undefined ? { scale: safeFiniteNumber(kf.scale, Number(out.scale), 0.05, 5) } : {}),
      ...(kf.opacity !== undefined ? { opacity: safeFiniteNumber(kf.opacity, Number(out.opacity), 0, 1) } : {})
    }));
  } else if (raw.keyframes !== undefined) {
    delete out.keyframes;
  }
  return out as unknown as typeof base;
}

function hydrateEffectsVideoItem(raw: Record<string, unknown>): Project['effects']['items'][number] {
  // Cap duration at 4 hours (14400s) to block 24h+ audio-mix OOM bombs from tampered library.json (CHAOS-03)
  const duration = safeFiniteNumber(raw.duration, 0, 0, 14400);
  const cues = Array.isArray(raw.subtitleCues)
    ? raw.subtitleCues.filter(isPlainObject).map((c) => {
        const start = safeFiniteNumber(c.start, 0, 0, 14400);
        const end = safeFiniteNumber(c.end, start + 0.5, start + 0.05, 14400);
        return {
          ...(c as unknown as NonNullable<Project['effects']['items'][number]['subtitleCues']>[number]),
          id: typeof c.id === 'string' && c.id.trim() ? c.id : makeUUID(),
          start,
          end,
          text: typeof c.text === 'string' ? c.text : '',
          translation: typeof c.translation === 'string' ? c.translation : '',
          ...(c.originalText !== undefined ? { originalText: typeof c.originalText === 'string' ? c.originalText : '' } : {}),
          enabled: c.enabled !== undefined ? Boolean(c.enabled) : true,
          coverOriginal: Boolean(c.coverOriginal)
        };
      })
    : undefined;
  return {
    ...(raw as unknown as Project['effects']['items'][number]),
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : makeUUID(),
    name: typeof raw.name === 'string' ? raw.name : '未命名视频',
    path: typeof raw.path === 'string' ? raw.path : '',
    duration,
    width: Math.round(safeFiniteNumber(raw.width, 1080, 0, 16384)),
    height: Math.round(safeFiniteNumber(raw.height, 1920, 0, 16384)),
    ...(cues !== undefined ? { subtitleCues: cues } : {})
  };
}

function hydrateStitchItemSafe(raw: Record<string, unknown>): Project['stitch']['slots'][number]['items'][number] | null {
  const payload = raw.payload;
  if (!isPlainObject(payload)) return null;
  if (payload.kind === 'videoFile') {
    if (typeof payload.path !== 'string' || !payload.path.trim()) return null;
    const rawDuration = safeFiniteNumber(payload.rawDuration, 0, 0, 14400);
    return {
      ...(raw as unknown as Project['stitch']['slots'][number]['items'][number]),
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : makeUUID(),
      name: typeof raw.name === 'string' ? raw.name : '未命名片段',
      trimStart: safeFiniteNumber(raw.trimStart, 0, 0, rawDuration),
      trimEnd: safeFiniteNumber(raw.trimEnd, rawDuration, 0, rawDuration),
      muted: Boolean(raw.muted),
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
      payload: {
        kind: 'videoFile',
        path: payload.path,
        width: Math.round(safeFiniteNumber(payload.width, 1080, 0, 16384)),
        height: Math.round(safeFiniteNumber(payload.height, 1920, 0, 16384)),
        rawDuration,
        audioTrack:
          typeof payload.audioTrack === 'number' && Number.isInteger(payload.audioTrack) && payload.audioTrack >= 0
            ? payload.audioTrack
            : null
      }
    };
  }
  if (payload.kind === 'montage') {
    const clips = Array.isArray(payload.clips)
      ? payload.clips.filter(isPlainObject).map((c) => hydrateClipEntry(c))
      : [];
    const sourceRefs = Array.isArray(payload.sourceRefs)
      ? payload.sourceRefs.filter(isPlainObject).map((r) => ({
          id: typeof r.id === 'string' && r.id.trim() ? r.id : makeUUID(),
          path: typeof r.path === 'string' ? r.path : '',
          hash: typeof r.hash === 'string' ? r.hash : '',
          width: Math.round(safeFiniteNumber(r.width, 1080, 0, 16384)),
          height: Math.round(safeFiniteNumber(r.height, 1920, 0, 16384)),
          duration: safeFiniteNumber(r.duration, 0, 0, 14400),
          episode: Math.max(0, Math.round(safeFiniteNumber(r.episode, 0, 0, 100000)))
        }))
      : [];
    const rawDuration = safeFiniteNumber(raw.trimEnd, 0, 0, 14400);
    return {
      ...(raw as unknown as Project['stitch']['slots'][number]['items'][number]),
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : makeUUID(),
      name: typeof raw.name === 'string' ? raw.name : '混剪片段',
      trimStart: safeFiniteNumber(raw.trimStart, 0, 0, 14400),
      trimEnd: rawDuration,
      muted: Boolean(raw.muted),
      enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
      payload: {
        kind: 'montage',
        clips,
        sourceRefs,
        candidateTitle: typeof payload.candidateTitle === 'string' ? payload.candidateTitle : ''
      }
    };
  }
  return null;
}

function hydrateEffectsOverlayItemSafe(raw: Record<string, unknown>): Project['effects']['overlayItems'][number] | null {
  if (typeof raw.path !== 'string' || !raw.path.trim()) return null;
  return {
    ...(raw as unknown as Project['effects']['overlayItems'][number]),
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : makeUUID(),
    name: typeof raw.name === 'string' ? raw.name : '未命名特效',
    path: raw.path,
    width: Math.round(safeFiniteNumber(raw.width, 1080, 0, 16384)),
    height: Math.round(safeFiniteNumber(raw.height, 1920, 0, 16384)),
    duration: safeFiniteNumber(raw.duration, 0, 0, 14400),
    hasAlpha: Boolean(raw.hasAlpha),
    codecName: typeof raw.codecName === 'string' ? raw.codecName : '',
    selectedForBatch: raw.selectedForBatch !== undefined ? Boolean(raw.selectedForBatch) : true
  };
}

function hydrateProject(raw: Record<string, unknown>): Project {
  const safeProjName = typeof raw.name === 'string' && raw.name.trim() ? raw.name : DEFAULT_PROJECT_NAME;
  const def = createDefaultProject(safeProjName);
  const rawEffects = isPlainObject(raw.effects) ? raw.effects : {};
  const rawItems = Array.isArray(rawEffects.items)
    ? rawEffects.items.filter(isPlainObject).map((it) => hydrateEffectsVideoItem(it))
    : [];
  const rawOverlays = Array.isArray(rawEffects.overlayItems)
    ? rawEffects.overlayItems
        .filter(isPlainObject)
        .map((ov) => hydrateEffectsOverlayItemSafe(ov))
        .filter((ov): ov is NonNullable<typeof ov> => ov !== null)
    : [];

  let effectsMode = rawEffects.mode as Project['effects']['mode'] | undefined;
  if (!effectsMode) {
    effectsMode = rawItems.length > 0 && rawOverlays.length === 0 ? '内置生成模板' : '特效视频叠加';
  }

  const rawStitch = isPlainObject(raw.stitch) ? raw.stitch : {};
  const rawStitchSlots = Array.isArray(rawStitch.slots)
    ? rawStitch.slots.filter(isPlainObject).map((slot) => ({
        ...(slot as unknown as Project['stitch']['slots'][number]),
        id: typeof slot.id === 'string' && slot.id.trim() ? slot.id : makeUUID(),
        name: typeof slot.name === 'string' && slot.name.trim() ? slot.name : '槽位',
        items: Array.isArray(slot.items)
          ? slot.items
              .filter(isPlainObject)
              .map((it) => hydrateStitchItemSafe(it))
              .filter((it): it is NonNullable<typeof it> => it !== null)
          : []
      }))
    : [];

  const normalizedSubCfg = normalizeEffectsSubtitleConfig(
    rawEffects.subtitleConfig as Partial<Project['effects']['subtitleConfig']> | null | undefined
  );

  return {
    ...def,
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id : def.id,
    name: safeProjName,
    sources: Array.isArray(raw.sources)
      ? raw.sources.filter(isPlainObject).map((s) => hydrateSource(s))
      : [],
    clips: Array.isArray(raw.clips)
      ? raw.clips.filter(isPlainObject).map((c) => hydrateClipEntry(c))
      : [],
    versions: Array.isArray(raw.versions)
      ? raw.versions.filter(isPlainObject).map((v) => ({
          id: String(v.id ?? makeUUID()),
          date: decodeDateValue(v.date),
          clips: Array.isArray(v.clips)
            ? v.clips.filter(isPlainObject).map((c) => hydrateClipEntry(c))
            : []
        }))
      : [],
    target: safeFiniteNumber(raw.target, 60, 1, 7200),
    budget: safeFiniteNumber(raw.budget, 1, 0, 100000),
    preferredCutStyle: (raw.preferredCutStyle as Project['preferredCutStyle']) ?? null,
    candidateScope: (raw.candidateScope as Project['candidateScope']) ?? '跨集混剪',
    lastCandidateSourceIDs: Array.isArray(raw.lastCandidateSourceIDs)
      ? raw.lastCandidateSourceIDs.filter((x): x is string => typeof x === 'string')
      : [],
    montageCandidates: Array.isArray(raw.montageCandidates)
      ? raw.montageCandidates.filter(isPlainObject).map((c) => ({
          ...(c as unknown as Project['montageCandidates'][number]),
          clips: Array.isArray(c.clips)
            ? c.clips.filter(isPlainObject).map((cl) => hydrateClipEntry(cl))
            : [],
          createdAt: decodeDateValue(c.createdAt)
        }))
      : [],
    activeCandidateID: typeof raw.activeCandidateID === 'string' ? raw.activeCandidateID : null,
    variationCounter: Math.max(0, Math.round(safeFiniteNumber(raw.variationCounter, 0, 0))),
    exports: Array.isArray(raw.exports)
      ? raw.exports.filter(isPlainObject).map((e) => {
          const base = {
            ...(e as unknown as Project['exports'][number]),
            createdAt: decodeDateValue(e.createdAt)
          };
          return {
            ...base,
            module: inferExportRecordModule(base),
            reviewStatus: normalizeExportReviewStatus(e.reviewStatus)
          };
        })
      : [],
    focusStyle: normalizeDramaFocusStyle(raw.focusStyle),
    customFocusPrompt: String(raw.customFocusPrompt ?? ''),
    storyContext: String(raw.storyContext ?? ''),
    analysisVisionDetail: raw.analysisVisionDetail === 'high' ? 'high' : 'standard',
    translationTarget: (() => {
      const rawTarget = String(raw.translationTarget ?? 'zh').trim();
      if (!rawTarget || rawTarget === '__custom__') return 'zh';
      return TranslationTarget.normalizedCode(rawTarget);
    })(),
    showTranslation: raw.showTranslation !== undefined ? Boolean(raw.showTranslation) : true,
    stitch: {
      ...def.stitch,
      ...(rawStitch as Partial<Project['stitch']>),
      randomCount: Math.round(safeFiniteNumber(rawStitch.randomCount, def.stitch.randomCount, 1, 300)),
      activeTemplateID:
        rawStitch.activeTemplateID !== undefined
          ? (rawStitch.activeTemplateID as string | null)
          : rawStitchSlots.length > 0
            ? null
            : def.stitch.activeTemplateID,
      activeTemplateName:
        rawStitch.activeTemplateName !== undefined
          ? (rawStitch.activeTemplateName as string | null)
          : rawStitchSlots.length > 0
            ? null
            : def.stitch.activeTemplateName,
      activeTemplateKind:
        rawStitch.activeTemplateKind !== undefined
          ? (rawStitch.activeTemplateKind as Project['stitch']['activeTemplateKind'])
          : rawStitchSlots.length > 0
            ? null
            : def.stitch.activeTemplateKind,
      slots: rawStitchSlots.length > 0 ? rawStitchSlots : def.stitch.slots,
      combinations: Array.isArray(rawStitch.combinations)
        ? rawStitch.combinations
            .filter(isPlainObject)
            .map((combo) => ({
              ...(combo as unknown as Project['stitch']['combinations'][number]),
              id: typeof combo.id === 'string' && combo.id.trim() ? combo.id : makeUUID(),
              segments: Array.isArray(combo.segments)
                ? combo.segments
                    .filter(isPlainObject)
                    .map((seg) => {
                      const safeItem = isPlainObject(seg.item) ? hydrateStitchItemSafe(seg.item) : null;
                      if (!safeItem) return null;
                      return {
                        ...(seg as unknown as Project['stitch']['combinations'][number]['segments'][number]),
                        slotID: typeof seg.slotID === 'string' ? seg.slotID : '',
                        slotName: typeof seg.slotName === 'string' ? seg.slotName : '',
                        item: safeItem
                      };
                    })
                    .filter((seg): seg is NonNullable<typeof seg> => seg !== null)
                : []
            }))
            .filter((combo) => combo.segments.length > 0)
        : []
    },
    effects: {
      ...def.effects,
      ...(rawEffects as Partial<Project['effects']>),
      mode: effectsMode,
      config: {
        ...def.effects.config,
        ...(isPlainObject(rawEffects.config)
          ? (rawEffects.config as Partial<Project['effects']['config']>)
          : {}),
        toggles: {
          ...def.effects.config.toggles,
          ...(isPlainObject(rawEffects.config) && isPlainObject(rawEffects.config.toggles)
            ? (rawEffects.config.toggles as Partial<Project['effects']['config']['toggles']>)
            : {})
        }
      },
      overlaySettings: {
        ...def.effects.overlaySettings,
        ...(isPlainObject(rawEffects.overlaySettings)
          ? (rawEffects.overlaySettings as Partial<Project['effects']['overlaySettings']>)
          : {})
      },
      items: rawItems,
      overlayItems: rawOverlays as unknown as Project['effects']['overlayItems'],
      layers: Array.isArray(rawEffects.layers)
        ? rawEffects.layers.filter(isPlainObject).map((l) => hydrateEffectsLayer(l))
        : [],
      selectedLayerID:
        typeof rawEffects.selectedLayerID === 'string' ? rawEffects.selectedLayerID : null,
      activeTemplateName:
        typeof rawEffects.activeTemplateName === 'string' ? rawEffects.activeTemplateName : null,
      subtitleConfig: normalizedSubCfg,
      originalVolume: safeFiniteNumber(rawEffects.originalVolume, 1.0, 0, 4),
      smartDucking: rawEffects.smartDucking !== undefined ? Boolean(rawEffects.smartDucking) : true,
      duckingFloorRatio: safeFiniteNumber(rawEffects.duckingFloorRatio, 0.68, 0, 1),
      resolution: (rawEffects.resolution as Project['effects']['resolution']) ?? '1080×1920 高清竖屏',
      aspectFit: (rawEffects.aspectFit as Project['effects']['aspectFit']) ?? '模糊填充'
    },
    lastError: typeof raw.lastError === 'string' ? raw.lastError : null,
    lastFailedStage: typeof raw.lastFailedStage === 'string' ? raw.lastFailedStage : null,
    extraVoiceCost: safeFiniteNumber(raw.extraVoiceCost, 0, 0),
    extraAiCost: safeFiniteNumber(raw.extraAiCost, 0, 0),
    pinned: Boolean(raw.pinned),
    archived: Boolean(raw.archived),
    createdAt: decodeDateValue(raw.createdAt, def.createdAt),
    updatedAt: decodeDateValue(raw.updatedAt, def.updatedAt)
  };
}

export const CURRENT_LIBRARY_SCHEMA_VERSION = 2;
export const CURRENT_PREFERENCES_SCHEMA_VERSION = 2;

export class FutureSchemaVersionError extends Error {
  readonly fileName: string;
  readonly foundVersion: number;
  readonly supportedVersion: number;

  constructor(fileName: string, foundVersion: number, supportedVersion: number) {
    super(
      `检测到 ${fileName} 由更新版本的幕剪生成（数据版本 v${foundVersion}，当前版本最高支持 v${supportedVersion}）。为防止降级覆盖导致数据丢失，已进入只读保护模式，请升级至最新版本后打开。`
    );
    this.name = 'FutureSchemaVersionError';
    this.fileName = fileName;
    this.foundVersion = foundVersion;
    this.supportedVersion = supportedVersion;
  }
}

function parseLibraryFileStrict(filePath: string): { library: Library; sourceSchemaVersion: number } {
  const parsed: unknown = readJsonFileStripBom(filePath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('library.json 顶层结构损坏。');
  }
  const raw = parsed as Record<string, unknown>;
  const rawSchema =
    typeof raw.schemaVersion === 'number' && Number.isFinite(raw.schemaVersion)
      ? Math.trunc(raw.schemaVersion)
      : 1;
  if (rawSchema > CURRENT_LIBRARY_SCHEMA_VERSION) {
    throw new FutureSchemaVersionError('library.json', rawSchema, CURRENT_LIBRARY_SCHEMA_VERSION);
  }
  if (raw.projects !== undefined && !Array.isArray(raw.projects)) {
    throw new Error('projects 字段格式损坏。');
  }
  const rawProjectsList = Array.isArray(raw.projects) ? raw.projects : [];
  const projectsRaw = rawProjectsList.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && !Array.isArray(item))
  );
  if (rawProjectsList.length > 0 && projectsRaw.length === 0) {
    throw new Error('projects 数组条目损坏，已停止加载以防覆盖原数据。');
  }
  const projects =
    projectsRaw.length > 0
      ? projectsRaw.map((p) => hydrateProject(p))
      : [createDefaultProject()];
  const rawCurrent = Number(raw.current ?? 0);
  if (!Number.isFinite(rawCurrent) || !Number.isInteger(rawCurrent)) {
    throw new Error('项目索引损坏。请恢复本地项目备份。');
  }
  const current = Math.max(0, Math.min(projects.length - 1, rawCurrent));
  const sharedPool = Array.isArray(raw.sharedStitchPool)
    ? raw.sharedStitchPool
        .filter(isPlainObject)
        .map((item) => ({
          ...(item as unknown as Library['sharedStitchPool'][number]),
          createdAt: decodeDateValue(item.createdAt)
        }))
    : [];
  const sharedStitchTemplates = Array.isArray(raw.sharedStitchTemplates)
    ? raw.sharedStitchTemplates
        .filter(isPlainObject)
        .map((item) => {
          const createdAt = decodeDateValue(item.createdAt);
          const slots = Array.isArray(item.slots)
            ? sanitizeTemplateSlotSpecs(item.slots as Library['sharedStitchTemplates'][number]['slots'])
            : [];
          return {
            id: String(item.id ?? makeUUID()),
            name: String(item.name ?? '未命名模版').trim() || '未命名模版',
            description: String(item.description ?? ''),
            slots,
            createdAt,
            updatedAt: decodeDateValue(item.updatedAt, createdAt)
          };
        })
        .filter((tpl) => tpl.slots.length > 0)
    : [];
  const sharedPresets = Array.isArray(raw.sharedEffectsPresets)
    ? raw.sharedEffectsPresets
        .filter(isPlainObject)
        .map((item) => ({
          ...(item as unknown as Library['sharedEffectsPresets'][number]),
          createdAt: decodeDateValue(item.createdAt)
        }))
    : [];
  const sharedTemplates = Array.isArray(raw.sharedEffectsTemplates)
    ? raw.sharedEffectsTemplates
        .filter(isPlainObject)
        .map((item) => ({
          ...(item as unknown as Library['sharedEffectsTemplates'][number]),
          layers: Array.isArray(item.layers)
            ? item.layers.filter(isPlainObject).map((l) => hydrateEffectsLayer(l))
            : [],
          createdAt: decodeDateValue(item.createdAt)
        }))
    : [];
  const sharedTextStylePresets = Array.isArray(raw.sharedTextStylePresets)
    ? raw.sharedTextStylePresets
        .filter(isPlainObject)
        .map((item) => ({
          ...(item as unknown as NonNullable<Library['sharedTextStylePresets']>[number]),
          id: String(item.id ?? makeUUID()),
          name: String(item.name ?? '自定义样式').trim() || '自定义样式',
          builtin: false,
          createdAt: decodeDateValue(item.createdAt)
        }))
    : [];
  const sharedAnalysisPromptPresets = Array.isArray(raw.sharedAnalysisPromptPresets)
    ? raw.sharedAnalysisPromptPresets
        .filter(isPlainObject)
        .map((item) => ({
          id: String(item.id ?? makeUUID()),
          name: String(item.name ?? '未命名指令模板').trim() || '未命名指令模板',
          focusStyle: normalizeDramaFocusStyle(item.focusStyle),
          storyContext: String(item.storyContext ?? ''),
          customFocusPrompt: String(item.customFocusPrompt ?? ''),
          createdAt: decodeDateValue(item.createdAt)
        }))
    : [];
  const rawPoolMeta = (raw.effectsPoolMeta ?? {}) as Record<string, unknown>;
  const effectsPoolMeta = normalizeEffectsPoolMeta({
    assetTags:
      rawPoolMeta.assetTags && typeof rawPoolMeta.assetTags === 'object'
        ? (rawPoolMeta.assetTags as Record<string, string[]>)
        : {},
    verifiedAssets:
      rawPoolMeta.verifiedAssets && typeof rawPoolMeta.verifiedAssets === 'object'
        ? (rawPoolMeta.verifiedAssets as Record<string, boolean>)
        : {},
    tagPresets: {
      ...structuredClone(DEFAULT_EFFECTS_TAG_PRESETS),
      ...(rawPoolMeta.tagPresets && typeof rawPoolMeta.tagPresets === 'object'
        ? (rawPoolMeta.tagPresets as Library['effectsPoolMeta']['tagPresets'])
        : {})
    },
    tagCatalog: Array.isArray(rawPoolMeta.tagCatalog)
      ? (rawPoolMeta.tagCatalog as Library['effectsPoolMeta']['tagCatalog'])
      : undefined,
    deletedBuiltinTagIds: Array.isArray(rawPoolMeta.deletedBuiltinTagIds)
      ? (rawPoolMeta.deletedBuiltinTagIds as string[])
      : undefined,
    updatedAt:
      typeof rawPoolMeta.updatedAt === 'number' && Number.isFinite(rawPoolMeta.updatedAt)
        ? rawPoolMeta.updatedAt
        : undefined
  });

  return {
    library: {
      schemaVersion: CURRENT_LIBRARY_SCHEMA_VERSION,
      projects,
      current,
      sharedStitchPool: sharedPool,
      sharedStitchTemplates,
      sharedEffectsPresets: sharedPresets,
      sharedEffectsTemplates: sharedTemplates,
      sharedTextStylePresets,
      sharedAnalysisPromptPresets,
      effectsPoolMeta
    },
    sourceSchemaVersion: rawSchema
  };
}

function ensurePreMigrationBackup(filePath: string, targetVersion: number): void {
  const preBak = `${filePath}.pre-v${targetVersion}.bak`;
  if (fs.existsSync(preBak) || !fs.existsSync(filePath)) return;
  try {
    fs.copyFileSync(filePath, preBak);
  } catch {
    // non-fatal pre-migration snapshot failure
  }
}

export function loadLibraryFromDisk(storageRoot = getStorageRoot()): {
  library: Library;
  locked: boolean;
  issue: string;
} {
  const filePath = path.join(storageRoot, 'library.json');
  const backupPath = `${filePath}.bak`;
  if (!fs.existsSync(filePath)) {
    if (fs.existsSync(backupPath)) {
      try {
        const { library: recovered } = parseLibraryFileStrict(backupPath);
        try {
          writeFileAtomicSync(filePath, serializeLibraryForDisk(recovered));
        } catch {
          // non-fatal restore write
        }
        return {
          library: recovered,
          locked: false,
          issue: '主项目库文件缺失，已自动从最近备份（library.json.bak）恢复。'
        };
      } catch (err) {
        if (err instanceof FutureSchemaVersionError) {
          return { library: createDefaultLibrary(), locked: true, issue: err.message };
        }
        // fall through to default library
      }
    }
    return { library: createDefaultLibrary(), locked: false, issue: '' };
  }
  try {
    const { library, sourceSchemaVersion } = parseLibraryFileStrict(filePath);
    if (sourceSchemaVersion < CURRENT_LIBRARY_SCHEMA_VERSION) {
      ensurePreMigrationBackup(filePath, CURRENT_LIBRARY_SCHEMA_VERSION);
    }
    return {
      library,
      locked: false,
      issue: ''
    };
  } catch (err) {
    if (err instanceof FutureSchemaVersionError) {
      // Never overwrite a newer schema library with an older backup
      return {
        library: createDefaultLibrary(),
        locked: true,
        issue: err.message
      };
    }
    if (fs.existsSync(backupPath)) {
      try {
        const { library: recovered } = parseLibraryFileStrict(backupPath);
        try {
          fs.copyFileSync(filePath, `${filePath}.corrupt-${Date.now()}`);
        } catch {
          // non-fatal preservation of corrupt copy
        }
        try {
          writeFileAtomicSync(filePath, serializeLibraryForDisk(recovered));
        } catch {
          // non-fatal restore write
        }
        return {
          library: recovered,
          locked: false,
          issue: '检测到 library.json 损坏，已自动从最近备份（library.json.bak）恢复项目数据。'
        };
      } catch {
        // backup is also invalid; lock persistence below
      }
    }
    return {
      library: createDefaultLibrary(),
      locked: true,
      issue: `本地素材库读取失败，已停止写入。请恢复或移除损坏的数据文件。\n${
        err instanceof Error ? err.message : String(err)
      }`
    };
  }
}

/**
 * Backs up a corrupt `library.json` (and any unreadable `.bak`) to timestamped
 * `.corrupt-<ts>` files and initializes a clean empty library on disk (DESK-001).
 */
export function backupCorruptLibraryAndReset(storageRoot = getStorageRoot()): {
  library: Library;
  backupPath: string | null;
} {
  fs.mkdirSync(storageRoot, { recursive: true });
  const filePath = path.join(storageRoot, 'library.json');
  const backupPath = `${filePath}.bak`;
  const ts = Date.now();
  let savedCorruptPath: string | null = null;

  if (fs.existsSync(filePath)) {
    const dest = `${filePath}.corrupt-${ts}`;
    try {
      fs.renameSync(filePath, dest);
      savedCorruptPath = dest;
    } catch {
      try {
        fs.copyFileSync(filePath, dest);
        savedCorruptPath = dest;
      } catch {
        // best-effort backup preservation
      }
    }
  }

  if (fs.existsSync(backupPath)) {
    try {
      parseLibraryFileStrict(backupPath);
    } catch {
      try {
        fs.renameSync(backupPath, `${backupPath}.corrupt-${ts}`);
      } catch {
        // non-fatal invalid backup quarantine
      }
    }
  }

  const fresh = createDefaultLibrary();
  writeFileAtomicSync(filePath, serializeLibraryForDisk(fresh));
  return { library: fresh, backupPath: savedCorruptPath };
}

export function serializeLibraryForDisk(library: Library): string {
  const serialized: Library = {
    ...library,
    schemaVersion: CURRENT_LIBRARY_SCHEMA_VERSION,
    projects: library.projects.map((p) => ({
      ...p,
      createdAt: encodeSwiftDate(p.createdAt),
      updatedAt: encodeSwiftDate(p.updatedAt),
      versions: p.versions.map((v) => ({ ...v, date: encodeSwiftDate(v.date) })),
      montageCandidates: p.montageCandidates.map((c) => ({
        ...c,
        createdAt: encodeSwiftDate(c.createdAt)
      })),
      exports: p.exports.map((e) => ({
        ...e,
        createdAt: encodeSwiftDate(e.createdAt)
      }))
    })),
    sharedStitchPool: library.sharedStitchPool.map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt)
    })),
    sharedStitchTemplates: (library.sharedStitchTemplates ?? []).map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt),
      updatedAt: encodeSwiftDate(item.updatedAt ?? item.createdAt)
    })),
    sharedEffectsPresets: library.sharedEffectsPresets.map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt)
    })),
    sharedEffectsTemplates: (library.sharedEffectsTemplates ?? []).map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt)
    })),
    sharedTextStylePresets: (library.sharedTextStylePresets ?? []).map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt)
    })),
    sharedAnalysisPromptPresets: (library.sharedAnalysisPromptPresets ?? []).map((item) => ({
      ...item,
      createdAt: encodeSwiftDate(item.createdAt)
    })),
    effectsPoolMeta: library.effectsPoolMeta ?? defaultEffectsPoolMeta()
  };
  // Use compact JSON for heavy libraries (>2,000 dialogues or >100 stitch combos) to shrink disk & peak RAM (BUG-053)
  let totalDialogues = 0;
  let totalCombos = 0;
  for (const p of library.projects) {
    totalCombos += p.stitch?.combinations?.length ?? 0;
    for (const s of p.sources ?? []) totalDialogues += s.segments?.length ?? 0;
  }
  const compact = totalDialogues > 2000 || totalCombos > 100;
  return compact ? JSON.stringify(serialized) : JSON.stringify(serialized, null, 2);
}

export function saveLibraryToDisk(
  library: Library,
  storageRoot = getStorageRoot(),
  preSerializedJson?: string
): void {
  fs.mkdirSync(storageRoot, { recursive: true });
  const filePath = path.join(storageRoot, 'library.json');
  const json = preSerializedJson ?? serializeLibraryForDisk(library);

  refreshValidatedBackupSync(filePath, `${filePath}.bak`, { requireProjectsArray: true });
  writeFileAtomicSync(filePath, json);
}

export async function saveLibraryJsonToDiskAsync(
  json: string,
  storageRoot = getStorageRoot(),
  options?: { shouldCommit?: () => boolean }
): Promise<boolean> {
  if (options?.shouldCommit && !options.shouldCommit()) {
    return false;
  }
  await fs.promises.mkdir(storageRoot, { recursive: true });
  if (options?.shouldCommit && !options.shouldCommit()) {
    return false;
  }
  const filePath = path.join(storageRoot, 'library.json');
  return await writeFileAtomicAsync(filePath, json, {
    shouldCommit: options?.shouldCommit,
    backupPath: `${filePath}.bak`,
    validateBackupProjectsArray: true
  });
}

const activeTempWorkDirs = new Set<string>();

function normalizeTempDirKey(dirPath: string): string {
  try {
    const real = fs.realpathSync(dirPath);
    return process.platform === 'win32' || process.platform === 'darwin' ? real.toLowerCase() : real;
  } catch {
    const resolved = path.resolve(dirPath);
    return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
  }
}

export function registerActiveTempWorkDir(dirPath: string): void {
  if (!dirPath) return;
  activeTempWorkDirs.add(normalizeTempDirKey(dirPath));
}

export function unregisterActiveTempWorkDir(dirPath: string): void {
  if (!dirPath) return;
  activeTempWorkDirs.delete(normalizeTempDirKey(dirPath));
}

export function isActiveTempWorkDir(dirPath: string): boolean {
  if (!dirPath || activeTempWorkDirs.size === 0) return false;
  return activeTempWorkDirs.has(normalizeTempDirKey(dirPath));
}

export function cleanupTempWorkDir(dirPath: string): void {
  unregisterActiveTempWorkDir(dirPath);
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

export function createTempWorkDir(prefix = 'dramacut-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  registerActiveTempWorkDir(dir);
  return dir;
}

export function thumbnailPath(sourceHash: string, second: number, storageRoot = getStorageRoot()): string {
  const safeHash =
    String(sourceHash ?? '')
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/\.{2,}/g, '_')
      .replace(/^\.+/, '_') || 'thumb';
  const centi = Math.trunc(Math.max(0, Number.isFinite(second) ? second : 0) * 100);
  return path.join(storageRoot, 'Cache', `${safeHash}-${centi}.jpg`);
}

// ============================================================================
// Preferences Store (cross-platform replacement for UserDefaults)
// ============================================================================

export interface PersistedPreferences {
  schemaVersion?: number;
  voiceSettings: VoiceSettings;
  displaySettings: DisplaySettings;
  mediaImportOperation: MediaImportFileOperation;
}

export function defaultVoiceSettings(): VoiceSettings {
  return {
    provider: 'Groq',
    vision: 'OpenAI',
    groqModel: 'whisper-large-v3-turbo',
    openAI: {
      baseURL: 'https://api.openai.com/v1',
      model: 'gpt-5.4-mini'
    },
    workspace: {
      region: 'cn-beijing',
      id: '',
      visualModel: 'qwen3-vl-plus',
      asrModel: 'qwen3-asr-flash-filetrans'
    },
    whisper: {
      model: 'ggml-large-v3-turbo-q5_0.bin',
      customPath: ''
    },
    magpie: {
      baseURL: 'http://127.0.0.1:3425/v1',
      model: '',
      mode: 'responses'
    },
    customVisionPricing: {
      mode: 'auto',
      inputPerMillionUSD: 0.75,
      outputPerMillionUSD: 4.5
    }
  };
}

export function normalizeExportConcurrencySetting(raw: unknown): ExportConcurrencySetting {
  if (raw === 'auto') return 'auto';
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (n === 1 || n === 2 || n === 3 || n === 4) return n;
  return 'auto';
}

export function defaultDisplaySettings(): DisplaySettings {
  return {
    appearance: '黑夜模式',
    exportFolderPath: getDefaultExportFolderPath(),
    mediaLibraryFolderPath: getDefaultMediaLibraryFolderPath(),
    exportResolution: '沿用首段画幅',
    includeProjectNameInExport: false,
    exportConcurrency: 'auto'
  };
}

export interface LoadedPreferencesResult {
  prefs: PersistedPreferences;
  notice: string;
  corruptBackupPath?: string;
}

export function loadPreferencesWithMeta(storageRoot = getStorageRoot()): LoadedPreferencesResult {
  const filePath = path.join(storageRoot, 'preferences.json');
  const backupPath = `${filePath}.bak`;
  const defVoice = defaultVoiceSettings();
  const defDisplay = defaultDisplaySettings();
  const defaultPrefs: PersistedPreferences = {
    schemaVersion: CURRENT_PREFERENCES_SCHEMA_VERSION,
    voiceSettings: defVoice,
    displaySettings: defDisplay,
    mediaImportOperation: '复制（保留原件）'
  };

  const parsePrefsFile = (
    candidate: string
  ): { prefs: PersistedPreferences; sourceSchemaVersion: number } => {
    const raw = readJsonFileStripBom(candidate) as Partial<PersistedPreferences> & {
      schemaVersion?: unknown;
    };
    if (!isPlainObject(raw)) {
      throw new Error('preferences.json 结构损坏');
    }
    const sourceSchemaVersion =
      typeof raw.schemaVersion === 'number' && Number.isFinite(raw.schemaVersion)
        ? Math.trunc(raw.schemaVersion)
        : 1;
    const v = isPlainObject(raw.voiceSettings)
      ? (raw.voiceSettings as Partial<VoiceSettings>)
      : undefined;
    const d = isPlainObject(raw.displaySettings)
      ? (raw.displaySettings as Partial<DisplaySettings>)
      : undefined;
    const rawPricing = isPlainObject(v?.customVisionPricing)
      ? (v.customVisionPricing as NonNullable<VoiceSettings['customVisionPricing']>)
      : undefined;
    const allowedAppearances = new Set<DisplaySettings['appearance']>([
      '黑夜模式',
      '白天模式',
      '跟随系统'
    ]);
    const appearance =
      d?.appearance && allowedAppearances.has(d.appearance)
        ? d.appearance
        : defDisplay.appearance;
    const rawOpenAI = isPlainObject(v?.openAI) ? (v.openAI as Record<string, unknown>) : {};
    const rawWorkspace = isPlainObject(v?.workspace) ? (v.workspace as Record<string, unknown>) : {};
    const rawWhisper = isPlainObject(v?.whisper) ? (v.whisper as Record<string, unknown>) : {};
    const rawMagpie = isPlainObject(v?.magpie) ? (v.magpie as Record<string, unknown>) : {};
    const strOr = (val: unknown, fb: string): string => (typeof val === 'string' ? val : fb);
    return {
      sourceSchemaVersion,
      prefs: {
        schemaVersion: CURRENT_PREFERENCES_SCHEMA_VERSION,
        voiceSettings: {
        ...defVoice,
        ...(v ?? {}),
        openAI: {
          baseURL: strOr(rawOpenAI.baseURL, defVoice.openAI.baseURL),
          model: strOr(rawOpenAI.model, defVoice.openAI.model)
        },
        workspace: {
          ...defVoice.workspace,
          id: strOr(rawWorkspace.id, defVoice.workspace.id),
          asrModel: strOr(rawWorkspace.asrModel, defVoice.workspace.asrModel),
          visualModel: strOr(rawWorkspace.visualModel, defVoice.workspace.visualModel),
          region:
            rawWorkspace.region === 'ap-southeast-1'
              ? 'ap-southeast-1'
              : 'cn-beijing'
        },
        whisper: {
          ...defVoice.whisper,
          model: strOr(rawWhisper.model, defVoice.whisper.model) as VoiceSettings['whisper']['model'],
          customPath: strOr(rawWhisper.customPath, defVoice.whisper.customPath)
        },
        magpie: {
          ...defVoice.magpie,
          baseURL: strOr(rawMagpie.baseURL, defVoice.magpie.baseURL),
          model: strOr(rawMagpie.model, defVoice.magpie.model),
          mode:
            rawMagpie.mode === 'responses' || rawMagpie.mode === 'chat'
              ? rawMagpie.mode
              : defVoice.magpie.mode
        },
        customVisionPricing: {
          mode:
            rawPricing?.mode === 'free' || rawPricing?.mode === 'custom'
              ? rawPricing.mode
              : 'auto',
          inputPerMillionUSD: safeFiniteNumber(
            rawPricing?.inputPerMillionUSD,
            defVoice.customVisionPricing!.inputPerMillionUSD,
            0,
            10000
          ),
          outputPerMillionUSD: safeFiniteNumber(
            rawPricing?.outputPerMillionUSD,
            defVoice.customVisionPricing!.outputPerMillionUSD,
            0,
            10000
          )
        }
      },
      displaySettings: {
        appearance,
        exportFolderPath:
          typeof d?.exportFolderPath === 'string' && d.exportFolderPath.trim()
            ? d.exportFolderPath.trim()
            : defDisplay.exportFolderPath,
        mediaLibraryFolderPath:
          typeof d?.mediaLibraryFolderPath === 'string' && d.mediaLibraryFolderPath.trim()
            ? normalizeMediaLibraryRoot(d.mediaLibraryFolderPath)
            : defDisplay.mediaLibraryFolderPath,
        exportResolution:
          typeof d?.exportResolution === 'string' && d.exportResolution.trim()
            ? (d.exportResolution as DisplaySettings['exportResolution'])
            : defDisplay.exportResolution,
        includeProjectNameInExport: Boolean(d?.includeProjectNameInExport ?? false),
        exportConcurrency: normalizeExportConcurrencySetting(d?.exportConcurrency)
      },
        // Media library imports are locked to safe copy mode (preserve original files)
        mediaImportOperation: '复制（保留原件）'
      }
    };
  };

  const mainExists = fs.existsSync(filePath);
  if (mainExists) {
    try {
      const { prefs, sourceSchemaVersion } = parsePrefsFile(filePath);
      if (sourceSchemaVersion < CURRENT_PREFERENCES_SCHEMA_VERSION) {
        ensurePreMigrationBackup(filePath, CURRENT_PREFERENCES_SCHEMA_VERSION);
      }
      if (sourceSchemaVersion > CURRENT_PREFERENCES_SCHEMA_VERSION) {
        return {
          prefs,
          notice: `检测到偏好设置由更新版本的幕剪生成（v${sourceSchemaVersion}，当前支持 v${CURRENT_PREFERENCES_SCHEMA_VERSION}），部分新版本选项将在升级后完整生效。`
        };
      }
      return { prefs, notice: '' };
    } catch {
      // DESK-017: Preserve corrupt copy, self-heal from .bak if valid, or reset cleanly & notify user
      const corruptCopy = `${filePath}.corrupt-${Date.now()}`;
      let savedCorrupt: string | undefined;
      try {
        fs.copyFileSync(filePath, corruptCopy);
        savedCorrupt = corruptCopy;
      } catch {
        // best-effort forensic backup
      }
      if (fs.existsSync(backupPath)) {
        try {
          const { prefs } = parsePrefsFile(backupPath);
          try {
            writeFileAtomicSync(filePath, JSON.stringify(prefs, null, 2));
          } catch {
            // non-fatal self-heal write
          }
          return {
            prefs,
            corruptBackupPath: savedCorrupt,
            notice: `检测到偏好设置文件（preferences.json）损坏，已自动从最近备份恢复${
              savedCorrupt ? `（原损坏文件已备份为 ${path.basename(savedCorrupt)}）` : ''
            }。`
          };
        } catch {
          // backup is also unusable
        }
      }
      try {
        writeFileAtomicSync(filePath, JSON.stringify(defaultPrefs, null, 2));
      } catch {
        // non-fatal reset write
      }
      return {
        prefs: defaultPrefs,
        corruptBackupPath: savedCorrupt,
        notice: `检测到偏好设置文件（preferences.json）损坏且无可用备份，已恢复默认偏好设置${
          savedCorrupt ? `（原损坏文件已备份为 ${path.basename(savedCorrupt)}）` : ''
        }。`
      };
    }
  }

  if (fs.existsSync(backupPath)) {
    try {
      const { prefs } = parsePrefsFile(backupPath);
      try {
        writeFileAtomicSync(filePath, JSON.stringify(prefs, null, 2));
      } catch {
        // non-fatal restore write
      }
      return {
        prefs,
        notice: '主偏好设置文件（preferences.json）缺失，已自动从最近备份恢复。'
      };
    } catch {
      // ignore invalid backup when main file doesn't exist
    }
  }

  return { prefs: defaultPrefs, notice: '' };
}

export function loadPreferences(storageRoot = getStorageRoot()): PersistedPreferences {
  return loadPreferencesWithMeta(storageRoot).prefs;
}

export function savePreferences(prefs: PersistedPreferences, storageRoot = getStorageRoot()): void {
  fs.mkdirSync(storageRoot, { recursive: true });
  const filePath = path.join(storageRoot, 'preferences.json');
  const normalized: PersistedPreferences = {
    ...prefs,
    schemaVersion: CURRENT_PREFERENCES_SCHEMA_VERSION,
    mediaImportOperation: '复制（保留原件）'
  };
  refreshValidatedBackupSync(filePath, `${filePath}.bak`);
  writeFileAtomicSync(filePath, JSON.stringify(normalized, null, 2));
}

// ============================================================================
// Encrypted API Key Secrets Store ("studio.dramacut.api")
// ============================================================================

export const SECRETS_SERVICE = 'studio.dramacut.api';

export function bailianKeychainAccount(region: BailianRegion): string {
  return `Bailian-${region}`;
}

interface StoredSecretEntry {
  enc: 'safeStorage' | 'plain' | 'deleted';
  val: string;
}

export interface SecretsRepairResult {
  status: 'ok' | 'recovered-from-backup' | 'quarantined-reset';
  backupPath?: string;
  message?: string;
}

export class SecretsStore {
  private cache = new Map<string, string>();
  private readonly filePath: string;
  private readonly backupPath: string;
  private readonly keychainMarkerPath: string;
  private checkedKeychainAccounts: Set<string> | null = null;
  private keychainUnavailable = false;
  private keychainProbeCount = 0;

  constructor(storageRoot = getStorageRoot()) {
    this.filePath = path.join(storageRoot, 'secrets.json');
    this.backupPath = `${this.filePath}.bak`;
    this.keychainMarkerPath = path.join(storageRoot, '.keychain-migrated.json');
  }

  getKeychainProbeCount(): number {
    return this.keychainProbeCount;
  }

  private getCheckedKeychainAccounts(): Set<string> {
    if (this.checkedKeychainAccounts) return this.checkedKeychainAccounts;
    const set = new Set<string>();
    try {
      if (fs.existsSync(this.keychainMarkerPath)) {
        const parsed = readJsonFileStripBom(this.keychainMarkerPath) as {
          checkedAccounts?: unknown;
        };
        if (Array.isArray(parsed?.checkedAccounts)) {
          for (const item of parsed.checkedAccounts) {
            if (typeof item === 'string' && item.trim()) set.add(item.trim());
          }
        }
      }
    } catch {
      // ignore corrupt marker; will regenerate cleanly
    }
    this.checkedKeychainAccounts = set;
    return set;
  }

  private markKeychainAccountChecked(account: string): void {
    const checked = this.getCheckedKeychainAccounts();
    if (checked.has(account)) return;
    checked.add(account);
    try {
      fs.mkdirSync(path.dirname(this.keychainMarkerPath), { recursive: true });
      writeFileAtomicSync(
        this.keychainMarkerPath,
        JSON.stringify(
          { checkedAccounts: Array.from(checked).sort(), updatedAt: Date.now() },
          null,
          2
        ),
        { mode: 0o600 }
      );
    } catch {
      // non-fatal marker write failure on read-only directory
    }
  }

  private parseSecretsFileStrict(targetPath: string): Record<string, StoredSecretEntry> {
    const parsed: unknown = readJsonFileStripBom(targetPath);
    if (!isPlainObject(parsed)) {
      throw new Error('secrets.json 结构损坏');
    }
    const validated: Record<string, StoredSecretEntry> = {};
    for (const [k, rawEntry] of Object.entries(parsed)) {
      if (
        !isPlainObject(rawEntry) ||
        (rawEntry.enc !== 'safeStorage' && rawEntry.enc !== 'plain' && rawEntry.enc !== 'deleted') ||
        typeof rawEntry.val !== 'string'
      ) {
        throw new Error(`secrets.json 条目「${k}」格式损坏`);
      }
      validated[k] = { enc: rawEntry.enc, val: rawEntry.val };
    }
    return validated;
  }

  private readMap(strict = false): Record<string, StoredSecretEntry> {
    if (!fs.existsSync(this.filePath)) {
      if (!strict && fs.existsSync(this.backupPath)) {
        try {
          return this.parseSecretsFileStrict(this.backupPath);
        } catch {
          // backup unusable
        }
      }
      return {};
    }
    try {
      return this.parseSecretsFileStrict(this.filePath);
    } catch (err) {
      if (strict) {
        throw new Error(
          `本地密钥文件损坏，已中止写入以防覆盖其他 API Key：${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
      if (fs.existsSync(this.backupPath)) {
        try {
          return this.parseSecretsFileStrict(this.backupPath);
        } catch {
          // backup also corrupt
        }
      }
      return {};
    }
  }

  private writeMap(map: Record<string, StoredSecretEntry>): void {
    // Maintain a verified .bak backup before replacing secrets.json (DESK-002)
    if (fs.existsSync(this.filePath)) {
      try {
        this.parseSecretsFileStrict(this.filePath);
        const existingBytes = fs.readFileSync(this.filePath);
        writeFileAtomicSync(this.backupPath, existingBytes, { mode: 0o600 });
      } catch {
        // Never overwrite a good .bak with a corrupted secrets.json
      }
    }
    writeFileAtomicSync(this.filePath, JSON.stringify(map, null, 2), { mode: 0o600 });
  }

  /**
   * Checks `secrets.json` health; if corrupt or missing while `.bak` exists,
   * automatically restores from `.bak` or quarantines the broken file to
   * `secrets.json.corrupt-<ts>` so future API key writes are never deadlocked (DESK-002).
   */
  repairIfCorrupt(): SecretsRepairResult {
    const mainExists = fs.existsSync(this.filePath);
    if (!mainExists) {
      if (fs.existsSync(this.backupPath)) {
        try {
          const recovered = this.parseSecretsFileStrict(this.backupPath);
          writeFileAtomicSync(this.filePath, JSON.stringify(recovered, null, 2), { mode: 0o600 });
          this.cache.clear();
          return {
            status: 'recovered-from-backup',
            message: '检测到本地密钥文件（secrets.json）缺失，已自动从最近备份恢复 API Key。'
          };
        } catch {
          // ignore unreadable backup when main file does not exist
        }
      }
      return { status: 'ok' };
    }

    try {
      this.parseSecretsFileStrict(this.filePath);
      return { status: 'ok' };
    } catch {
      const corruptPath = `${this.filePath}.corrupt-${Date.now()}`;
      try {
        const corruptBytes = fs.readFileSync(this.filePath);
        writeFileAtomicSync(corruptPath, corruptBytes, { mode: 0o600 });
      } catch {
        // best-effort forensic backup
      }

      if (fs.existsSync(this.backupPath)) {
        try {
          const recovered = this.parseSecretsFileStrict(this.backupPath);
          writeFileAtomicSync(this.filePath, JSON.stringify(recovered, null, 2), { mode: 0o600 });
          this.cache.clear();
          return {
            status: 'recovered-from-backup',
            backupPath: corruptPath,
            message: `检测到本地密钥文件（secrets.json）损坏，已自动从最近备份恢复 API Key（损坏原件已备份为 ${path.basename(corruptPath)}）。`
          };
        } catch {
          // backup is also invalid; fall through to quarantine reset
        }
      }

      writeFileAtomicSync(this.filePath, JSON.stringify({}, null, 2), { mode: 0o600 });
      this.cache.clear();
      return {
        status: 'quarantined-reset',
        backupPath: corruptPath,
        message: `检测到本地密钥文件（secrets.json）损坏且无可用备份，已将原文件备份为 ${path.basename(corruptPath)} 并重置密钥存储，请重新填写并保存 API Key。`
      };
    }
  }

  get(account: string): string {
    if (this.cache.has(account)) {
      return this.cache.get(account)!;
    }
    const map = this.readMap(false);
    const entry = map[account];
    if (entry && isPlainObject(entry) && typeof entry.val === 'string') {
      if (entry.enc === 'deleted') {
        this.cache.set(account, '');
        return '';
      }
      if (entry.enc === 'safeStorage') {
        const el = getElectronModule();
        if (!el?.safeStorage?.isEncryptionAvailable()) {
          // Do not cache empty value while OS safeStorage is unavailable
          return '';
        }
        try {
          const decoded = el.safeStorage.decryptString(Buffer.from(entry.val, 'base64'));
          this.cache.set(account, decoded);
          return decoded;
        } catch {
          return '';
        }
      }
      if (entry.enc === 'plain') {
        const decoded = Buffer.from(entry.val, 'base64').toString('utf8');
        // Transparently upgrade legacy/fallback plain Base64 entry when safeStorage becomes available (BUG-067)
        const el = getElectronModule();
        if (decoded && el?.safeStorage?.isEncryptionAvailable()) {
          try {
            const encrypted = el.safeStorage.encryptString(decoded).toString('base64');
            map[account] = { enc: 'safeStorage', val: encrypted };
            this.writeMap(map);
          } catch {
            // non-fatal upgrade failure
          }
        }
        this.cache.set(account, decoded);
        return decoded;
      }
    }

    // One-time read-only migration from macOS Keychain if user already saved keys in legacy Mac app.
    // Persists `.keychain-migrated.json` per checked account so subsequent cold starts NEVER
    // synchronously spawn `/usr/bin/security` and stall the main thread (BUG-067 / DESK-015).
    if (
      process.platform === 'darwin' &&
      !this.keychainUnavailable &&
      !process.env.DRAMACUT_DISABLE_KEYCHAIN_FALLBACK &&
      !this.getCheckedKeychainAccounts().has(account)
    ) {
      this.keychainProbeCount += 1;
      try {
        const out = execFileSync(
          '/usr/bin/security',
          ['find-generic-password', '-s', SECRETS_SERVICE, '-a', account, '-w'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 400 }
        ).trim();
        this.markKeychainAccountChecked(account);
        if (out) {
          // Persist migrated legacy key into secrets.json so future reads come straight from local store
          try {
            this.set(account, out);
          } catch {
            // non-fatal import write
          }
        }
        this.cache.set(account, out);
        return out;
      } catch (err) {
        const execErr = err as (NodeJS.ErrnoException & { status?: number }) | undefined;
        const code = execErr?.code;
        const status = execErr?.status;
        if (status === 44) {
          // Exit code 44 (errSecItemNotFound): persist marker so we never re-probe on future cold starts
          this.markKeychainAccountChecked(account);
        } else if (
          code === 'ENOENT' ||
          code === 'ETIMEDOUT' ||
          code === 'EACCES' ||
          status === 128 || // errSecUserCanceled (user clicked Deny on Keychain dialog — QA-P2-06)
          status === 36 || // errSecAuthFailed
          status !== undefined
        ) {
          // Temporary refusal / unavailable Keychain: stop probing for THIS session only, do NOT permanently mark migrated
          this.keychainUnavailable = true;
        }
      }
    }

    this.cache.set(account, '');
    return '';
  }

  set(account: string, value: string): void {
    const trimmed = value.trim();
    if (!trimmed) return; // Keep existing secret when input left blank
    const map = this.readMap(true);
    const el = getElectronModule();
    if (el?.safeStorage?.isEncryptionAvailable()) {
      const encrypted = el.safeStorage.encryptString(trimmed).toString('base64');
      map[account] = { enc: 'safeStorage', val: encrypted };
    } else {
      map[account] = { enc: 'plain', val: Buffer.from(trimmed, 'utf8').toString('base64') };
    }
    this.writeMap(map);
    this.cache.set(account, trimmed);
  }

  delete(account: string): void {
    const map = this.readMap(true);
    map[account] = { enc: 'deleted', val: '' };
    this.writeMap(map);
    this.cache.set(account, '');
  }

  getAvailability(): SecretsAvailability {
    const bailianRegions: BailianRegion[] = [];
    for (const r of ['cn-beijing', 'ap-southeast-1'] as BailianRegion[]) {
      if (this.get(bailianKeychainAccount(r)).length > 0) {
        bailianRegions.push(r);
      }
    }
    const map = this.readMap(false);
    const usingPlaintextFallback = Object.values(map).some(
      (entry) => entry && entry.enc === 'plain' && Boolean(entry.val)
    );
    return {
      hasGroq: this.get('Groq').length > 0,
      hasOpenAI: this.get('OpenAI').length > 0,
      hasMagpie: this.get('Magpie').length > 0,
      bailianRegions,
      usingPlaintextFallback
    };
  }
}
