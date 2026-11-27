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
import { DEFAULT_PROJECT_NAME, inferExportRecordModule } from '../shared/export-naming';
import {
  getDefaultExportFolderPath,
  getDefaultMediaLibraryFolderPath,
  getElectronModule,
  getStorageRoot,
  normalizeMediaLibraryRoot
} from './paths';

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

export function writeFileAtomicSync(
  filePath: string,
  content: string | Buffer,
  options?: { mode?: number }
): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${base}.${makeUUID()}.tmp`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', options?.mode ?? 0o644);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 3) {
          sleepSyncMs(25 * (attempt + 1));
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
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

export async function writeFileAtomicAsync(
  filePath: string,
  content: string | Buffer,
  options?: { mode?: number; shouldCommit?: () => boolean }
): Promise<boolean> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.${base}.${makeUUID()}.tmp`);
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

    if (options?.shouldCommit && !options.shouldCommit()) {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {
        // ignore cleanup
      }
      return false;
    }

    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      if (options?.shouldCommit && !options.shouldCommit()) {
        try {
          await fs.promises.unlink(tmpPath);
        } catch {
          // ignore cleanup
        }
        return false;
      }
      try {
        await fs.promises.rename(tmpPath, filePath);
        return true;
      } catch (err) {
        lastErr = err;
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 3) {
          await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;
    return false;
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
    ? raw.segments.map((seg: Record<string, unknown>) => ({
        start: Number(seg.start ?? 0),
        end: Number(seg.end ?? 0),
        text: String(seg.text ?? ''),
        translations:
          seg.translations && typeof seg.translations === 'object'
            ? (seg.translations as Record<string, string>)
            : {}
      }))
    : [];

  const hydratePick = (p: Record<string, unknown>) => {
    const kind = String(p.kind ?? '');
    const reason = String(p.reason ?? '');
    const score = Number(p.score ?? 80);
    return {
      start: Number(p.start ?? 0),
      end: Number(p.end ?? 0),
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
    duration: Number(raw.duration ?? 0),
    width: Number(raw.width ?? 720),
    height: Number(raw.height ?? 1280),
    tracks: Array.isArray(raw.tracks) ? (raw.tracks as Source['tracks']) : [],
    audio: raw.audio !== undefined ? (raw.audio as number | null) : null,
    episode: Number(raw.episode ?? 1),
    forcedLanguage: String(raw.forcedLanguage ?? ''),
    segments,
    languages: Array.isArray(raw.languages) ? (raw.languages as string[]) : [],
    through: Number(raw.through ?? 0),
    proposed: Array.isArray(raw.proposed)
      ? raw.proposed.map((p) => hydratePick(p as Record<string, unknown>))
      : null,
    visualThrough: Number(raw.visualThrough ?? 0),
    reviewed: Array.isArray(raw.reviewed)
      ? raw.reviewed.map((p) => hydratePick(p as Record<string, unknown>))
      : [],
    highlights: Array.isArray(raw.highlights)
      ? raw.highlights.map((c: Record<string, unknown>) => ({
          id: String(c.id ?? makeUUID()),
          source: String(c.source ?? ''),
          audio: c.audio !== undefined ? (c.audio as number | null) : null,
          pick: hydratePick((c.pick ?? {}) as Record<string, unknown>)
        }))
      : null,
    error: raw.error !== undefined ? (raw.error as string | null) : null,
    voiceCost: Number(raw.voiceCost ?? 0),
    bailianTask: (raw.bailianTask as Source['bailianTask']) ?? null,
    aiCost: Number(raw.aiCost ?? 0),
    inputTokens: Number(raw.inputTokens ?? 0),
    outputTokens: Number(raw.outputTokens ?? 0),
    analysisRevision: Number(raw.analysisRevision ?? 0),
    displaySuffix: String(raw.displaySuffix ?? '')
  };
}

function hydrateProject(raw: Record<string, unknown>): Project {
  const def = createDefaultProject(String(raw.name ?? DEFAULT_PROJECT_NAME));
  const rawEffects = (raw.effects ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(rawEffects.items) ? rawEffects.items : [];
  const rawOverlays = Array.isArray(rawEffects.overlayItems) ? rawEffects.overlayItems : [];

  let effectsMode = rawEffects.mode as Project['effects']['mode'] | undefined;
  if (!effectsMode) {
    effectsMode = rawItems.length > 0 && rawOverlays.length === 0 ? '内置生成模板' : '特效视频叠加';
  }

  const rawStitch = (raw.stitch ?? {}) as Record<string, unknown>;

  return {
    ...def,
    id: String(raw.id ?? def.id),
    name: String(raw.name ?? def.name),
    sources: Array.isArray(raw.sources)
      ? raw.sources.map((s) => hydrateSource(s as Record<string, unknown>))
      : [],
    clips: Array.isArray(raw.clips) ? (raw.clips as Project['clips']) : [],
    versions: Array.isArray(raw.versions)
      ? raw.versions.map((v: Record<string, unknown>) => ({
          id: String(v.id ?? makeUUID()),
          date: decodeDateValue(v.date),
          clips: Array.isArray(v.clips) ? (v.clips as Project['clips']) : []
        }))
      : [],
    target: Number(raw.target ?? 60),
    budget: Number(raw.budget ?? 1),
    preferredCutStyle: (raw.preferredCutStyle as Project['preferredCutStyle']) ?? null,
    candidateScope: (raw.candidateScope as Project['candidateScope']) ?? '跨集混剪',
    lastCandidateSourceIDs: Array.isArray(raw.lastCandidateSourceIDs)
      ? (raw.lastCandidateSourceIDs as string[])
      : [],
    montageCandidates: Array.isArray(raw.montageCandidates)
      ? raw.montageCandidates.map((c: Record<string, unknown>) => ({
          ...(c as unknown as Project['montageCandidates'][number]),
          createdAt: decodeDateValue(c.createdAt)
        }))
      : [],
    activeCandidateID: (raw.activeCandidateID as string | null) ?? null,
    variationCounter: Number(raw.variationCounter ?? 0),
    exports: Array.isArray(raw.exports)
      ? raw.exports.map((e: Record<string, unknown>) => {
          const base = {
            ...(e as unknown as Project['exports'][number]),
            createdAt: decodeDateValue(e.createdAt)
          };
          return {
            ...base,
            module: inferExportRecordModule(base)
          };
        })
      : [],
    focusStyle: (raw.focusStyle as Project['focusStyle']) ?? '均衡综合',
    customFocusPrompt: String(raw.customFocusPrompt ?? ''),
    translationTarget: (() => {
      const rawTarget = String(raw.translationTarget ?? 'zh').trim();
      if (!rawTarget || rawTarget === '__custom__') return 'zh';
      return TranslationTarget.normalizedCode(rawTarget);
    })(),
    showTranslation: raw.showTranslation !== undefined ? Boolean(raw.showTranslation) : true,
    stitch: {
      ...def.stitch,
      ...(rawStitch as Partial<Project['stitch']>),
      activeTemplateID:
        rawStitch.activeTemplateID !== undefined
          ? (rawStitch.activeTemplateID as string | null)
          : Array.isArray(rawStitch.slots) && rawStitch.slots.length > 0
            ? null
            : def.stitch.activeTemplateID,
      activeTemplateName:
        rawStitch.activeTemplateName !== undefined
          ? (rawStitch.activeTemplateName as string | null)
          : Array.isArray(rawStitch.slots) && rawStitch.slots.length > 0
            ? null
            : def.stitch.activeTemplateName,
      activeTemplateKind:
        rawStitch.activeTemplateKind !== undefined
          ? (rawStitch.activeTemplateKind as Project['stitch']['activeTemplateKind'])
          : Array.isArray(rawStitch.slots) && rawStitch.slots.length > 0
            ? null
            : def.stitch.activeTemplateKind,
      slots: Array.isArray(rawStitch.slots) && rawStitch.slots.length > 0
        ? (rawStitch.slots as Project['stitch']['slots'])
        : def.stitch.slots,
      combinations: Array.isArray(rawStitch.combinations)
        ? (rawStitch.combinations as Project['stitch']['combinations'])
        : []
    },
    effects: {
      ...def.effects,
      ...(rawEffects as Partial<Project['effects']>),
      mode: effectsMode,
      config: {
        ...def.effects.config,
        ...((rawEffects.config ?? {}) as Partial<Project['effects']['config']>),
        toggles: {
          ...def.effects.config.toggles,
          ...(((rawEffects.config as Record<string, unknown> | undefined)?.toggles ?? {}) as Partial<
            Project['effects']['config']['toggles']
          >)
        }
      },
      overlaySettings: {
        ...def.effects.overlaySettings,
        ...((rawEffects.overlaySettings ?? {}) as Partial<Project['effects']['overlaySettings']>)
      },
      layers: Array.isArray(rawEffects.layers)
        ? (rawEffects.layers as Project['effects']['layers'])
        : [],
      selectedLayerID: (rawEffects.selectedLayerID as string | null) ?? null,
      activeTemplateName: (rawEffects.activeTemplateName as string | null) ?? null,
      subtitleConfig: normalizeEffectsSubtitleConfig(
        rawEffects.subtitleConfig as Partial<Project['effects']['subtitleConfig']> | null | undefined
      ),
      originalVolume: Number(rawEffects.originalVolume ?? 1.0),
      smartDucking: rawEffects.smartDucking !== undefined ? Boolean(rawEffects.smartDucking) : true,
      duckingFloorRatio: Number(rawEffects.duckingFloorRatio ?? 0.68),
      resolution: (rawEffects.resolution as Project['effects']['resolution']) ?? '1080×1920 高清竖屏',
      aspectFit: (rawEffects.aspectFit as Project['effects']['aspectFit']) ?? '模糊填充'
    },
    lastError: (raw.lastError as string | null) ?? null,
    lastFailedStage: (raw.lastFailedStage as string | null) ?? null,
    createdAt: decodeDateValue(raw.createdAt, def.createdAt),
    updatedAt: decodeDateValue(raw.updatedAt, def.updatedAt)
  };
}

export function loadLibraryFromDisk(storageRoot = getStorageRoot()): {
  library: Library;
  locked: boolean;
  issue: string;
} {
  const filePath = path.join(storageRoot, 'library.json');
  if (!fs.existsSync(filePath)) {
    return { library: createDefaultLibrary(), locked: false, issue: '' };
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('library.json 顶层结构损坏。');
    }
    const raw = parsed as Record<string, unknown>;
    if (raw.projects !== undefined && !Array.isArray(raw.projects)) {
      throw new Error('projects 字段格式损坏。');
    }
    const projectsRaw = Array.isArray(raw.projects)
      ? raw.projects.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item && typeof item === 'object' && !Array.isArray(item))
        )
      : [];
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
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            ...(item as unknown as Library['sharedStitchPool'][number]),
            createdAt: decodeDateValue(item.createdAt)
          }))
      : [];
    const sharedStitchTemplates = Array.isArray(raw.sharedStitchTemplates)
      ? raw.sharedStitchTemplates
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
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
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            ...(item as unknown as Library['sharedEffectsPresets'][number]),
            createdAt: decodeDateValue(item.createdAt)
          }))
      : [];
    const sharedTemplates = Array.isArray(raw.sharedEffectsTemplates)
      ? raw.sharedEffectsTemplates
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            ...(item as unknown as Library['sharedEffectsTemplates'][number]),
            createdAt: decodeDateValue(item.createdAt)
          }))
      : [];
    const sharedTextStylePresets = Array.isArray(raw.sharedTextStylePresets)
      ? raw.sharedTextStylePresets
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            ...(item as unknown as NonNullable<Library['sharedTextStylePresets']>[number]),
            id: String(item.id ?? makeUUID()),
            name: String(item.name ?? '自定义样式').trim() || '自定义样式',
            builtin: false,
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
        : undefined
    });

    return {
      library: {
        projects,
        current,
        sharedStitchPool: sharedPool,
        sharedStitchTemplates,
        sharedEffectsPresets: sharedPresets,
        sharedEffectsTemplates: sharedTemplates,
        sharedTextStylePresets,
        effectsPoolMeta
      },
      locked: false,
      issue: ''
    };
  } catch (err) {
    return {
      library: createDefaultLibrary(),
      locked: true,
      issue: `本地素材库读取失败，已停止写入。请恢复或移除损坏的数据文件。\n${
        err instanceof Error ? err.message : String(err)
      }`
    };
  }
}

export function serializeLibraryForDisk(library: Library): string {
  const serialized: Library = {
    ...library,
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
    effectsPoolMeta: library.effectsPoolMeta ?? defaultEffectsPoolMeta()
  };
  return JSON.stringify(serialized, null, 2);
}

export function saveLibraryToDisk(library: Library, storageRoot = getStorageRoot()): void {
  fs.mkdirSync(storageRoot, { recursive: true });
  const filePath = path.join(storageRoot, 'library.json');
  const json = serializeLibraryForDisk(library);

  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, `${filePath}.bak`);
    } catch {
      // non-fatal backup failure
    }
  }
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
  try {
    await fs.promises.copyFile(filePath, `${filePath}.bak`);
  } catch {
    // non-fatal backup failure (e.g. file does not exist yet)
  }
  return await writeFileAtomicAsync(filePath, json, { shouldCommit: options?.shouldCommit });
}

export function createTempWorkDir(prefix = 'dramacut-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function thumbnailPath(sourceHash: string, second: number, storageRoot = getStorageRoot()): string {
  const safeHash = sourceHash.replace(/[/:]/g, '_');
  const centi = Math.trunc(Math.max(0, second) * 100);
  return path.join(storageRoot, 'Cache', `${safeHash}-${centi}.jpg`);
}

// ============================================================================
// Preferences Store (cross-platform replacement for UserDefaults)
// ============================================================================

export interface PersistedPreferences {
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

export function loadPreferences(storageRoot = getStorageRoot()): PersistedPreferences {
  const filePath = path.join(storageRoot, 'preferences.json');
  const defVoice = defaultVoiceSettings();
  const defDisplay = defaultDisplaySettings();
  if (!fs.existsSync(filePath)) {
    return {
      voiceSettings: defVoice,
      displaySettings: defDisplay,
      mediaImportOperation: '复制（保留原件）'
    };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedPreferences>;
    const v = raw.voiceSettings;
    const d = raw.displaySettings;
    return {
      voiceSettings: {
        ...defVoice,
        ...(v ?? {}),
        openAI: { ...defVoice.openAI, ...(v?.openAI ?? {}) },
        workspace: { ...defVoice.workspace, ...(v?.workspace ?? {}) },
        whisper: { ...defVoice.whisper, ...(v?.whisper ?? {}) },
        magpie: { ...defVoice.magpie, ...(v?.magpie ?? {}) }
      },
      displaySettings: {
        appearance: d?.appearance ?? defDisplay.appearance,
        exportFolderPath: d?.exportFolderPath?.trim() || defDisplay.exportFolderPath,
        mediaLibraryFolderPath: d?.mediaLibraryFolderPath?.trim()
          ? normalizeMediaLibraryRoot(d.mediaLibraryFolderPath)
          : defDisplay.mediaLibraryFolderPath,
        exportResolution: d?.exportResolution ?? defDisplay.exportResolution,
        includeProjectNameInExport: Boolean(d?.includeProjectNameInExport ?? false),
        exportConcurrency: normalizeExportConcurrencySetting(d?.exportConcurrency)
      },
      mediaImportOperation: raw.mediaImportOperation ?? '复制（保留原件）'
    };
  } catch {
    return {
      voiceSettings: defVoice,
      displaySettings: defDisplay,
      mediaImportOperation: '复制（保留原件）'
    };
  }
}

export function savePreferences(prefs: PersistedPreferences, storageRoot = getStorageRoot()): void {
  fs.mkdirSync(storageRoot, { recursive: true });
  const filePath = path.join(storageRoot, 'preferences.json');
  writeFileAtomicSync(filePath, JSON.stringify(prefs, null, 2));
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

export class SecretsStore {
  private cache = new Map<string, string>();
  private readonly filePath: string;

  constructor(storageRoot = getStorageRoot()) {
    this.filePath = path.join(storageRoot, 'secrets.json');
  }

  private readMap(strict = false): Record<string, StoredSecretEntry> {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('secrets.json 结构损坏');
      }
      return parsed as Record<string, StoredSecretEntry>;
    } catch (err) {
      if (strict) {
        throw new Error(
          `本地密钥文件损坏，已中止写入以防覆盖其他 API Key：${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
      return {};
    }
  }

  private writeMap(map: Record<string, StoredSecretEntry>): void {
    writeFileAtomicSync(this.filePath, JSON.stringify(map, null, 2), { mode: 0o600 });
  }

  get(account: string): string {
    if (this.cache.has(account)) {
      return this.cache.get(account)!;
    }
    const map = this.readMap(false);
    const entry = map[account];
    if (entry) {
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
      const decoded = Buffer.from(entry.val, 'base64').toString('utf8');
      this.cache.set(account, decoded);
      return decoded;
    }

    // Read-only migration from macOS Keychain if user already saved keys in legacy Mac app
    if (process.platform === 'darwin' && !process.env.DRAMACUT_DISABLE_KEYCHAIN_FALLBACK) {
      try {
        const out = execFileSync(
          'security',
          ['find-generic-password', '-s', SECRETS_SERVICE, '-a', account, '-w'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }
        ).trim();
        this.cache.set(account, out);
        return out;
      } catch {
        // Not found in Keychain or timed out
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
    return {
      hasGroq: this.get('Groq').length > 0,
      hasOpenAI: this.get('OpenAI').length > 0,
      hasMagpie: this.get('Magpie').length > 0,
      bailianRegions
    };
  }
}
