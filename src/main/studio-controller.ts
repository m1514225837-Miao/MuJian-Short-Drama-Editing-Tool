import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AnalysisCostEstimate,
  AnalysisVisionDetail,
  BailianRegion,
  BailianWorkspace,
  CacheCategoryKey,
  CacheCleanupResult,
  CandidateScopeMode,
  Clip,
  ConnectionTestReport,
  CutStyle,
  DedupProfile,
  DisplaySettings,
  DramaFocusStyle,
  EffectsAnchorPreset,
  EffectsEvent,
  EffectsEventKind,
  EffectsFontsSnapshot,
  EffectsLayer,
  EffectsLayerOverride,
  EffectsLayerScope,
  EffectsMaskStyle,
  EffectsMode,
  EffectsOverlayBlendMode,
  EffectsOverlayVideoItem,
  EffectsRegionFissionOptions,
  EffectsRegionPreset,
  EffectsSFXSlot,
  EffectsSlotSpan,
  EffectsSnapshot,
  EffectsSoundPack,
  EffectsSubtitleConfig,
  EffectsTagDefaultPreset,
  EffectsTagGroup,
  EffectsTemplateConfig,
  EffectsTextStyleSpec,
  EffectsTimingMode,
  EffectsVideoItem,
  EffectsVideoOverlaySettings,
  EffectsWalletBadgeStyle,
  ExportModuleKind,
  ExportRecord,
  ExportResolution,
  ExportReviewStatus,
  ImportConflictItem,
  ImportConflictSession,
  JobProgressEvent,
  LastExportTarget,
  Library,
  LocalMediaFile,
  MagpieSettings,
  MediaAssetThumbMeta,
  MediaImportFileOperation,
  MediaLibrarySection,
  MontageCandidate,
  OpenAISettings,
  Project,
  QueuedJob,
  RemovedSourceEntry,
  SecretsAvailability,
  Source,
  StitchAspectFitMode,
  StitchGenerationMode,
  StitchItem,
  StitchNamingMode,
  StitchPoolCategory,
  StitchResolvedSlice,
  StitchSnapshot,
  StitchStructureTemplate,
  StitchTemplateSlotSpec,
  StorageCacheSummary,
  StudioStateSnapshot,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleWorkMode,
  TaskLane,
  TemplateBundleExportOptions,
  TemplateBundleExportResult,
  TemplateBundleImportOptions,
  TemplateBundleImportResult,
  TemplateBundleInspectReport,
  TimelineSnapshot,
  UnifiedMediaLibrarySnapshot,
  VoiceSettings,
  WhisperModel,
  WhisperDownloadProgress
} from '../shared/types';
import { EXPORT_REVIEW_META, GROQ_MODELS, WHISPER_MODELS } from '../shared/types';
import { normalizeExportReviewStatus } from '../shared/project-review';
import {
  activeAnalyzedSources,
  applyCandidateToProject,
  assembleProjectCandidates,
  buildMontageCandidates,
  clampTargetSeconds,
  clipLength,
  projectDuration
} from '../shared/montage-engine';
import {
  EpisodeParser,
  SourceLanguageHelper,
  TranslationTarget,
  assignCoexistingDisplaySuffix
} from '../shared/episode-parser';
import {
  DEFAULT_PROJECT_NAME,
  EXPORT_MODULE_FOLDERS,
  buildEffectsBatchFolderName,
  buildEffectsExportStem,
  buildMontageBatchFolderName,
  buildMontageExportStem,
  buildStitchBatchFolderName,
  computeSafeExportNameBudget,
  deduplicateProjectName,
  inferDramaNameFromPaths,
  inferExportRecordModule,
  isDefaultProjectName,
  isProjectNameTaken,
  sanitizeNameSegment,
  sanitizeProjectFolderName
} from '../shared/export-naming';
import {
  StitchCombiner,
  StitchFilenameHelper,
  combinationTotalDuration,
  getBuiltinStitchTemplate,
  getStitchSlotsReadiness,
  makeSlotsFromSpecs,
  resolveStitchItemSlices,
  roundedSliceKey,
  sanitizeTemplateSlotSpecs,
  stitchItemEffectiveRange,
  stitchItemRawDuration
} from '../shared/stitch-combiner';
import {
  EffectsScheduleEngine,
  applyRegionDefaults,
  defaultEffectsOverlaySettings,
  getOverlayEffectiveTrim
} from '../shared/effects-schedule';
import {
  dedupProfileShortLabel,
  normalizeDedupProfile
} from '../shared/dedup-engine';
import {
  V2_REGION_SPECS,
  adaptEffectsForRegion,
  type RegionMediaPoolEntry
} from '../shared/effects-regions';
import {
  applyMainTrackRippleSync,
  applySubtitleWorkModeToCues,
  cloneEffectsLayerForPaste,
  computeSegmentTimelineSpan,
  createAudioSFXLayer,
  createDynamicBannerLayer,
  createMediaEffectLayer,
  createMosaicMaskLayer,
  createSubtitleCue,
  createTagInEffectsPoolMeta,
  createTextDisclaimerLayer,
  createTextTitleLayer,
  decodeSubtitleBufferAuto,
  defaultEffectsPoolMeta,
  defaultEffectsSubtitleConfig,
  deleteTagInEffectsPoolMeta,
  deleteVideoSegmentAt,
  effectsPoolAssetKey,
  ensureTagsExistInCatalog,
  formatSubtitleCuesToSRT,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  getLayerTrackID,
  getTrackDisplayBaseName,
  isLayerVisibleOnVideo,
  normalizeEffectsLayerZIndices,
  normalizeEffectsPoolMeta,
  normalizeEffectsSubtitleConfig,
  normalizePlaybackRate,
  parseSRTToSubtitleCues,
  remapEffectsPoolMetaKeys,
  remapMontageDialoguesToSubtitleCues,
  remapRawDialoguesToEffectsTimeline,
  resetBuiltinTagsInEffectsPoolMeta,
  resolveAssetTags,
  resolveLayerTimeRange,
  resolvePresetForTags,
  setVideoSegmentPlaybackRate,
  sortSubtitleCues,
  splitEffectsLayerAt,
  splitSubtitleCueAt,
  splitVideoSegmentsAt,
  trimVideoSegment,
  updateTagInEffectsPoolMeta
} from '../shared/effects-v2';
import { fileManagerLabel, formatFileSize, pathBasename, pathStem } from '../shared/theme';
import {
  ensureFontsFolder,
  importFontsToLibrary,
  prunePortableFontAliases,
  remapFontIdByRelMoves,
  remapPortableFontAliases,
  renameEffectsFontAlias,
  scanEffectsFonts,
  scanEffectsFontsFromSection,
  trashEffectsFont
} from './effects-fonts';
import {
  SecretsStore,
  backupCorruptLibraryAndReset,
  bailianKeychainAccount,
  computeFastHash,
  createDefaultProject,
  loadLibraryFromDisk,
  loadPreferencesWithMeta,
  matchesFileHash,
  normalizeExportConcurrencySetting,
  savePreferences,
  writeFileAtomicSync
} from './disk-and-secrets';
import {
  ALLOWED_VIDEO_EXTENSIONS,
  ensureThumbnailCached,
  getCachedHardwareEncoderName,
  getPreferredHardwareVideoArgs,
  inspectEffectOverlay,
  inspectVideo,
  killAllActiveTools,
  probeAudioDurationSeconds,
  probeFileJSON,
  renderStitchBatch,
  renderTimeline
} from './media-engine';
import {
  cancelAllProxyTranscodes,
  copyCustomAssetToCache,
  detectActiveSoundSpans,
  ensureBuiltinSFXFile,
  getOverlayProxyCacheFolder,
  getSFXCacheFolder,
  resolvePlayableOverlayProxy,
  resolvedSFXPath
} from './effects-export';
import {
  type EffectsLayerPNGRenderer,
  type EffectsSubtitlePNGRenderer,
  exportEffectsV2MultiLayer
} from './effects-v2-export';
import {
  MediaLibraryWatcher,
  assertManagedCategoryDirectory,
  assetKindFromPath,
  createCategory,
  ensureStandardMediaLibraryStructure,
  extractEffectsRelMoves,
  extractFontsRelMoves,
  ingestExternalPaths,
  isCaseOnlySameEntry,
  isSameInode,
  loadPortableEffectsPoolMeta,
  moveFilesInMediaLibrary,
  moveToTrashOrDelete,
  reconnectOfflineAssets,
  remapPath,
  renameCategory,
  renameMediaLibraryFile as renameMediaLibraryFileOnDisk,
  renameWithCaseSupport,
  resolveConfinedPath,
  rewriteLibraryPaths,
  savePortableEffectsPoolMeta,
  scanUnifiedMediaLibrary,
  scanUnifiedMediaLibraryAsync,
  sectionFolderName
} from './media-library-fs';
import {
  disposeThumbnails,
  getDetailedAudioWaveform as getDetailedAudioWaveformDisk,
  getMediaAssetThumbMeta as getMediaAssetThumbMetaDisk,
  getMediaAssetThumbMetaBatch as getMediaAssetThumbMetaBatchDisk,
  getTimelineAudioWaveform as getTimelineAudioWaveformDisk,
  getVideoFilmstrip as getVideoFilmstripDisk,
  type VideoFilmstripDiskInfo
} from './media-thumbnails';
import {
  exportTemplateBundle as exportTemplateBundleDisk,
  importTemplateBundle as importTemplateBundleDisk,
  inspectTemplateBundle as inspectTemplateBundleDisk
} from './template-bundle';
import {
  AIService,
  BAILIAN_REGIONS,
  MagpieService,
  TruncatedUsageError,
  WhisperDownloader,
  defaultWhisperModelsFolder,
  isAllowedPresetWhisperModel,
  isWhisperModelReady,
  resolveWhisperModelPath,
  testConnections,
  validateBailianWorkspace,
  validateMagpieSettings,
  validateOpenAISettings
} from './ai-providers';
import {
  AnalysisRunner,
  projectEffectiveFocusInstruction
} from './analysis-director';
import { estimateProjectAnalysisSummary } from '../shared/ai-pricing';
import { normalizeDramaFocusStyle } from '../shared/analysis-config';
import {
  clearStorageCache as clearStorageCacheDisk,
  inspectStorageCache,
  pruneOrphanEffectsAssets,
  pruneStalePreviewCache
} from './cache-manager';
import {
  DiskExistenceCache,
  LibraryPersistenceScheduler
} from './persistence-manager';
import {
  computeSoftwareThreadLimit,
  resolveHardwareConcurrencyInfo,
  runConcurrentPool
} from './render-pool';
import {
  DualLaneQueueCoordinator,
  jobLaneForPayload
} from './task-queue-runner';
import {
  getCrashLogsFolder,
  getDefaultExportFolderPath,
  getDefaultMediaLibraryFolderPath,
  getElectronModule,
  getStorageRoot,
  normalizeMediaLibraryRoot,
  resolveBundledPresetsRoot
} from './paths';
import {
  hasDangerousBundleOrExecExtension,
  isMacAppBundleDirectory,
  isOwnedSecureTempDir,
  isPathUnderRoot,
  isPlainObject,
  isSensitiveAppMetadataFile,
  isSymlinkPath,
  isUncPath,
  normalizePathForCompare,
  normalizeUrlOrigin,
  resolveCanonicalPathAllowMissing,
  safeFiniteNumber,
  validateImageMagicBytes
} from './security-utils';

function canReuseStoredSecretForBaseURL(
  requestedBaseURL: string,
  savedBaseURL: string,
  defaultBaseURL: string
): boolean {
  try {
    const req = new URL(requestedBaseURL.trim() || defaultBaseURL);
    const saved = new URL(savedBaseURL.trim() || defaultBaseURL);
    return req.origin.toLowerCase() === saved.origin.toLowerCase();
  } catch {
    return false;
  }
}

function mergeSourceAnalysisFields(live: Source, changed: Source): Source {
  return {
    ...live,
    segments: changed.segments,
    languages: changed.languages,
    through: changed.through,
    proposed: changed.proposed,
    visualThrough: changed.visualThrough,
    reviewed: changed.reviewed,
    highlights: changed.highlights,
    error: changed.error,
    voiceCost: changed.voiceCost,
    bailianTask: changed.bailianTask,
    aiCost: changed.aiCost,
    inputTokens: changed.inputTokens,
    outputTokens: changed.outputTokens,
    analysisRevision: changed.analysisRevision
  };
}

function mergeSourceTranslationFields(live: Source, changed: Source): Source {
  const mergedSegments =
    live.segments.length === changed.segments.length
      ? live.segments.map((seg, i) => ({
          ...seg,
          translations: { ...seg.translations, ...changed.segments[i].translations }
        }))
      : changed.segments;
  return {
    ...live,
    segments: mergedSegments,
    aiCost: changed.aiCost,
    inputTokens: changed.inputTokens,
    outputTokens: changed.outputTokens,
    error: changed.error
  };
}

function makeUUID(): string {
  return crypto.randomUUID().toUpperCase();
}

function normalizeReservedPathKey(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLowerCase()
    : resolved;
}

function uniqueExportPath(
  folder: string,
  baseName: string,
  ext = 'mp4',
  reserved?: Set<string>
): string {
  const maxStem = computeSafeExportNameBudget(path.resolve(folder), ext.length + 8, 96);
  const clean = sanitizeNameSegment(baseName, maxStem, '成片');
  let candidate = path.join(folder, `${clean}.${ext}`);
  let n = 2;
  while (fs.existsSync(candidate) || reserved?.has(normalizeReservedPathKey(candidate))) {
    candidate = path.join(folder, `${clean}_${n}.${ext}`);
    n += 1;
  }
  reserved?.add(normalizeReservedPathKey(candidate));
  return candidate;
}

function uniqueSubfolderPath(
  parentFolder: string,
  baseName: string,
  reserved?: Set<string>,
  extraReserve = 0
): string {
  // Reserve space for filenames (and optional region subfolder) inside the batch subfolder on Windows MAX_PATH (BUG-076)
  const maxFolder = computeSafeExportNameBudget(
    path.resolve(parentFolder),
    54 + Math.max(0, extraReserve),
    64
  );
  const clean = sanitizeNameSegment(baseName, maxFolder, '导出批次');
  let candidate = path.join(parentFolder, clean);
  let n = 2;
  while (fs.existsSync(candidate) || reserved?.has(normalizeReservedPathKey(candidate))) {
    candidate = path.join(parentFolder, `${clean}_${n}`);
    n += 1;
  }
  reserved?.add(normalizeReservedPathKey(candidate));
  return candidate;
}

function safeTrimmedString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (!trimmed) return '';
  return trimmed.length > maxLen ? Array.from(trimmed).slice(0, maxLen).join('').trim() : trimmed;
}

function clipListSignature(list: Clip[]): string {
  return list
    .map((c) => `${c.source}:${c.pick.start.toFixed(2)}-${c.pick.end.toFixed(2)}:${c.audio ?? ''}`)
    .join('|');
}

function pushProjectVersionBounded(proj: Project, clips: Clip[], maxVersions = 50): boolean {
  if (!Array.isArray(clips) || clips.length === 0) return false;
  const sig = clipListSignature(clips);
  const lastVer = proj.versions[proj.versions.length - 1];
  if (lastVer && clipListSignature(lastVer.clips) === sig) {
    return false;
  }
  proj.versions.push({
    id: makeUUID(),
    date: Date.now(),
    clips: structuredClone(clips)
  });
  while (proj.versions.length > maxVersions) {
    proj.versions.shift();
  }
  return true;
}

function formatFileSizeStr(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const mb = bytes / (1024 * 1024);
  if (mb >= 1000) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

export class StudioController {
  readonly storageRoot: string;
  readonly secrets: SecretsStore;
  readonly analysisRunner: AnalysisRunner;
  readonly aiService: AIService;
  readonly whisperDownloader: WhisperDownloader;
  readonly watcher = new MediaLibraryWatcher();
  readonly diskCache = new DiskExistenceCache({ ttlMs: 8000 });
  readonly persistence: LibraryPersistenceScheduler;
  readonly queueRunner: DualLaneQueueCoordinator;

  library: Library;
  locked: boolean;
  voiceSettings: VoiceSettings;
  displaySettings: DisplaySettings;
  mediaImportOperation: MediaImportFileOperation;
  mediaLibrarySnapshot: UnifiedMediaLibrarySnapshot;
  effectsFontsSnapshot: EffectsFontsSnapshot;
  scanningMediaLibrary = false;

  taskQueue: QueuedJob[] = [];
  private reconnectPromise: Promise<void> | null = null;
  private effectsBatchEnqueueChain: Promise<unknown> = Promise.resolve();
  private stateVersion = 0;
  private readonly controllerSessionID = makeUUID();
  private disposed = false;
  private whisperReadyCache = new Map<string, { size: number; ready: boolean }>();

  importingProjectID: string | null = null;
  importPhase = '';
  pendingImportConflict: ImportConflictSession | null = null;
  whisperDownload: WhisperDownloadProgress | null = null;
  private whisperAbortController: AbortController | null = null;
  private lastBackgroundWorkFailed = false;

  message = '';
  issue = '';
  lastExportTarget: LastExportTarget | null = null;

  private undoStacks = new Map<string, TimelineSnapshot[]>();
  private redoStacks = new Map<string, TimelineSnapshot[]>();
  private stitchUndoStacks = new Map<string, StitchSnapshot[]>();
  private stitchRedoStacks = new Map<string, StitchSnapshot[]>();
  private effectsUndoStacks = new Map<string, EffectsSnapshot[]>();
  private effectsRedoStacks = new Map<string, EffectsSnapshot[]>();
  private onStateChanged?: (snapshot: StudioStateSnapshot) => void;
  private onJobProgress?: (evt: JobProgressEvent) => void;
  private readonly enforceStrictPathGrants: boolean;
  private readonly authorizedSavePaths = new Map<string, { expiresAt: number }>();
  private readonly authorizedFolderPaths = new Set<string>();
  private readonly authorizedReadFolderPaths = new Set<string>();
  private readonly authorizedOpenPaths = new Set<string>();
  private readonly recentExportSubmits = new Map<string, number>();
  private readonly jobSettledWaiters = new Map<string, Array<() => void>>();
  private mediaPathRevision = 0;
  private osTmpCanonCache: string | null = null;
  private activeAsyncImports = 0;
  private orphanAssetsIdleTimer: NodeJS.Timeout | null = null;
  private orphanAssetsInterval: NodeJS.Timeout | null = null;
  private mediaRefreshAsyncInFlight: Promise<void> | null = null;

  private bumpMediaPathRevision(): void {
    this.mediaPathRevision += 1;
  }

  private setIssueIfUnlocked(msg: string): void {
    if (!this.locked) {
      this.issue = msg;
    }
  }

  private resolveJobSettledWaiters(jobID: string): void {
    const waiters = this.jobSettledWaiters.get(jobID);
    if (!waiters) return;
    this.jobSettledWaiters.delete(jobID);
    for (const resolve of waiters) {
      try {
        resolve();
      } catch {
        // ignore
      }
    }
  }

  private waitForJobSettled(jobID: string): Promise<void> {
    return new Promise<void>((resolve) => {
      const list = this.jobSettledWaiters.get(jobID) ?? [];
      list.push(resolve);
      this.jobSettledWaiters.set(jobID, list);
    });
  }

  private collectReferencedEffectsAssetPaths(): Set<string> {
    const refs = new Set<string>();
    const add = (p?: string | null) => {
      if (typeof p === 'string' && p.trim()) refs.add(p.trim());
    };
    for (const p of this.library.projects) {
      add(p.effects.config.customIconPath);
      if (p.effects.config.customSFXPaths) {
        for (const v of Object.values(p.effects.config.customSFXPaths)) add(v);
      }
      for (const l of p.effects.layers ?? []) {
        add(l.mediaPath);
        add(l.audioPath);
      }
    }
    for (const preset of this.library.sharedEffectsPresets ?? []) {
      add(preset.config?.customIconPath);
      if (preset.config?.customSFXPaths) {
        for (const v of Object.values(preset.config.customSFXPaths)) add(v);
      }
    }
    for (const tpl of this.library.sharedEffectsTemplates ?? []) {
      for (const l of tpl.layers ?? []) {
        add(l.mediaPath);
        add(l.audioPath);
      }
    }
    return refs;
  }

  private runOrphanEffectsAssetsPrune(): void {
    if (this.disposed || this.locked) return;
    try {
      pruneOrphanEffectsAssets({
        storageRoot: this.storageRoot,
        referencedPaths: this.collectReferencedEffectsAssetPaths()
      });
    } catch {
      // non-fatal background maintenance
    }
  }

  /** Sanitize raw FFprobe / OS errno errors so internal host paths & pointer addresses never leak to UI (BUG-040). */
  private formatFriendlyMediaError(err: unknown, fileLabel?: string): string {
    const raw = err instanceof Error ? err.message : String(err ?? '');
    const lower = raw.toLowerCase();
    const prefix = fileLabel ? `「${fileLabel}」` : '';
    if (lower.includes('moov atom not found') || lower.includes('invalid data found')) {
      return `${prefix}文件损坏、未完整下载或格式不受支持，无法解析。`;
    }
    if (lower.includes('enametoolong')) {
      return `${prefix}名称或路径过长，超出系统长度限制，请缩短后重试。`;
    }
    if (lower.includes('eisdir')) {
      return `${prefix}目标路径是文件夹而非有效文件。`;
    }
    if (lower.includes('enoent')) {
      return `${prefix}文件不存在或已被移动，请重新检查路径。`;
    }
    if (lower.includes('eacces') || lower.includes('eperm')) {
      return `${prefix}没有读取或写入该位置的系统权限。`;
    }
    if (lower.includes('enospc')) {
      return '磁盘剩余空间不足，请清理空间后重试。';
    }
    // Strip FFmpeg bracket headers `[mov,mp4 @ 0x7f...]` and raw filesystem paths (including spaces/parens/CJK)
    const cleaned = raw
      .replace(/\[[^\]]*@\s*0x[0-9a-f]+\]/gi, '')
      .replace(/\b0x[0-9a-f]{6,}\b/gi, '')
      .replace(
        /(?:\/(?:Users|home|var|tmp|private|Volumes|opt|etc|Applications|mnt|media)\/[^\n\r:;"'<>|]+|(?:\/[A-Za-z0-9._\-\u4e00-\u9fa5]+){3,}|[A-Za-z]:\\[^\n\r:;"'<>|]+)/g,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 3) {
      return `${prefix}读取或解析媒体文件失败，请确认文件完整有效。`;
    }
    return `${prefix}${cleaned.slice(0, 180)}`;
  }

  private formatAggregatedMediaErrors(failed: Array<{ name: string; reason: string }>): string {
    if (failed.length === 0) return '';
    if (failed.length === 1) return failed[0].reason;
    const preview = failed
      .slice(0, 3)
      .map((f) => f.name)
      .join('、');
    const tail = failed.length > 3 ? ` 等共 ${failed.length} 个文件` : `（共 ${failed.length} 个文件）`;
    return `有 ${failed.length} 个文件无法导入：${preview}${tail}。首个原因：${failed[0].reason}`;
  }

  private getProjectSpentUSD(proj: Project): number {
    const extraVoice = Number.isFinite(proj.extraVoiceCost) ? Math.max(0, proj.extraVoiceCost!) : 0;
    const extraAi = Number.isFinite(proj.extraAiCost) ? Math.max(0, proj.extraAiCost!) : 0;
    return (
      extraVoice +
      extraAi +
      proj.sources.reduce(
        (sum, s) =>
          sum +
          (Number.isFinite(s.aiCost) ? s.aiCost : 0) +
          (Number.isFinite(s.voiceCost) ? s.voiceCost : 0),
        0
      )
    );
  }

  private recordProjectCost(
    proj: Project,
    delta: { aiCost?: number; voiceCost?: number; inputTokens?: number; outputTokens?: number }
  ): void {
    const addAi = Number.isFinite(delta.aiCost) && delta.aiCost! > 0 ? delta.aiCost! : 0;
    const addVoice = Number.isFinite(delta.voiceCost) && delta.voiceCost! > 0 ? delta.voiceCost! : 0;
    const addIn = Number.isFinite(delta.inputTokens) && delta.inputTokens! > 0 ? Math.round(delta.inputTokens!) : 0;
    const addOut = Number.isFinite(delta.outputTokens) && delta.outputTokens! > 0 ? Math.round(delta.outputTokens!) : 0;
    if (addAi <= 0 && addVoice <= 0 && addIn <= 0 && addOut <= 0) return;
    if (proj.sources[0]) {
      proj.sources[0].aiCost += addAi;
      proj.sources[0].voiceCost += addVoice;
      proj.sources[0].inputTokens += addIn;
      proj.sources[0].outputTokens += addOut;
    } else {
      // Pure-effects / 0-source project ledger so AI spend is never lost (BUG-018)
      proj.extraAiCost = (Number.isFinite(proj.extraAiCost) ? proj.extraAiCost! : 0) + addAi;
      proj.extraVoiceCost = (Number.isFinite(proj.extraVoiceCost) ? proj.extraVoiceCost! : 0) + addVoice;
    }
    proj.updatedAt = Date.now();
    this.persist();
  }

  private isDuplicateExportSubmit(sigKey: string, windowMs = 1200): boolean {
    // Use monotonic clock so system clock rollbacks never silently swallow exports (CHAOS-08)
    const now = performance.now();
    for (const [k, ts] of this.recentExportSubmits.entries()) {
      if (now < ts || now - ts > 5000) this.recentExportSubmits.delete(k);
    }
    const prev = this.recentExportSubmits.get(sigKey);
    if (prev !== undefined && now >= prev && now - prev < windowMs) {
      return true;
    }
    this.recentExportSubmits.set(sigKey, now);
    return false;
  }

  private removeEmptyDirQuietly(dirPath: string): void {
    const removeRecursive = (dir: string, depth: number): void => {
      if (depth > 8) return;
      try {
        if (!fs.existsSync(dir)) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            removeRecursive(path.join(dir, entry.name), depth + 1);
          }
        }
        if (fs.readdirSync(dir).length === 0) {
          fs.rmdirSync(dir);
        }
      } catch {
        // ignore non-empty or protected directory
      }
    };
    removeRecursive(dirPath, 0);
  }

  private invalidateAllUndoStacksForPathMove(): void {
    this.undoStacks.clear();
    this.redoStacks.clear();
    this.stitchUndoStacks.clear();
    this.stitchRedoStacks.clear();
    this.effectsUndoStacks.clear();
    this.effectsRedoStacks.clear();
  }
  private readonly stitchToEffectsInFlight = new Map<string, Promise<StudioStateSnapshot>>();
  private readonly activeAuxiliaryDestinations = new Set<string>();
  private mediaScanGeneration = 0;
  private reconnectAbortController: AbortController | null = null;
  private readonly activeAuxiliaryAbortControllers = new Set<AbortController>();
  private readonly activeAuxiliaryProjectIDs = new Set<string>();
  private readonly activeAuxiliaryProjectCounts = new Map<string, number>();

  private acquireAuxiliaryProjectLock(projectID: string): () => void {
    const prev = this.activeAuxiliaryProjectCounts.get(projectID) ?? 0;
    this.activeAuxiliaryProjectCounts.set(projectID, prev + 1);
    this.activeAuxiliaryProjectIDs.add(projectID);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = (this.activeAuxiliaryProjectCounts.get(projectID) ?? 1) - 1;
      if (cur <= 0) {
        this.activeAuxiliaryProjectCounts.delete(projectID);
        this.activeAuxiliaryProjectIDs.delete(projectID);
      } else {
        this.activeAuxiliaryProjectCounts.set(projectID, cur);
      }
    };
  }
  private mediaProtocolCacheKey = '';
  private mediaProtocolTrustedRoots: string[] = [];
  private mediaProtocolAllowedFiles = new Set<string>();
  private lastMediaRootMtimeSig = '';
  private startupCachePruneTimer: NodeJS.Timeout | null = null;
  private deferredStartupStarted = false;
  layerPNGRenderer?: EffectsLayerPNGRenderer | null;
  subtitlePNGRenderer?: EffectsSubtitlePNGRenderer | null;

  constructor(options?: {
    storageRoot?: string;
    aiService?: AIService;
    analysisRunner?: AnalysisRunner;
    whisperDownloader?: WhisperDownloader;
    layerPNGRenderer?: EffectsLayerPNGRenderer | null;
    subtitlePNGRenderer?: EffectsSubtitlePNGRenderer | null;
    onStateChanged?: (snapshot: StudioStateSnapshot) => void;
    onJobProgress?: (evt: JobProgressEvent) => void;
    persistDebounceMs?: number;
    progressThrottleMs?: number;
    enforceStrictPathGrants?: boolean;
    deferHeavyStartupIO?: boolean;
  }) {
    this.storageRoot = options?.storageRoot ?? getStorageRoot();
    this.enforceStrictPathGrants = Boolean(options?.enforceStrictPathGrants);
    this.secrets = new SecretsStore(this.storageRoot);
    const secretsRepair = this.secrets.repairIfCorrupt();
    this.aiService = options?.aiService ?? new AIService();
    this.analysisRunner = options?.analysisRunner ?? new AnalysisRunner({ service: this.aiService });
    this.whisperDownloader = options?.whisperDownloader ?? new WhisperDownloader();
    this.layerPNGRenderer = options?.layerPNGRenderer ?? null;
    this.subtitlePNGRenderer = options?.subtitlePNGRenderer ?? null;
    this.onStateChanged = options?.onStateChanged;
    this.onJobProgress = options?.onJobProgress;

    const loaded = loadLibraryFromDisk(this.storageRoot);
    this.library = loaded.library;
    this.locked = loaded.locked;
    this.issue = [loaded.issue, secretsRepair.message ?? ''].filter(Boolean).join('\n');

    const defaultDebounce = process.env.VITEST ? 0 : 300;
    this.persistence = new LibraryPersistenceScheduler({
      storageRoot: this.storageRoot,
      getLibrary: () => this.library,
      isLocked: () => this.locked,
      debounceMs: options?.persistDebounceMs ?? defaultDebounce,
      onError: (err) => {
        this.issue = err instanceof Error ? err.message : String(err);
        if (!this.disposed) this.emitState();
      }
    });

    this.queueRunner = new DualLaneQueueCoordinator({
      getQueue: () => this.taskQueue,
      onBeforeJob: async (_job, _lane, signal) => {
        this.lastBackgroundWorkFailed = false;
        await this.reconnectIfNeeded(signal);
      },
      executeJob: async (job, lane, signal, reportPhase) => {
        await this.executeJob(job, lane, signal, reportPhase);
      },
      onJobError: (job, _lane, err, isCancel) => {
        this.handleJobExecutionError(job, err, isCancel);
      },
      onJobSettled: (job) => {
        this.resolveJobSettledWaiters(job.id);
      },
      onStructureChanged: () => {
        this.emitState();
      },
      onProgressEvent: (evt) => {
        this.onJobProgress?.(evt);
      },
      getWhisperDownload: () => this.whisperDownload,
      getImportPhase: () => this.importPhase,
      progressThrottleMs: options?.progressThrottleMs ?? 200
    });

    const prefsLoaded = loadPreferencesWithMeta(this.storageRoot);
    this.voiceSettings = prefsLoaded.prefs.voiceSettings;
    this.displaySettings = prefsLoaded.prefs.displaySettings;
    this.mediaImportOperation = '复制（保留原件）';
    if (prefsLoaded.notice) {
      this.issue = [this.issue, prefsLoaded.notice].filter(Boolean).join('\n');
    }

    const medRoot = this.displaySettings.mediaLibraryFolderPath;
    if (options?.deferHeavyStartupIO) {
      // Cold-start fast path (DESK-015): avoid blocking BrowserWindow creation on full media tree & /tmp walks
      const rootExists = fs.existsSync(medRoot);
      const makeEmptySection = (section: MediaLibrarySection): import('../shared/types').SectionMediaSnapshot => ({
        section,
        rootPath: path.join(medRoot, sectionFolderName(section)),
        rootExists,
        folders: [],
        files: []
      });
      this.mediaLibrarySnapshot = {
        rootPath: medRoot,
        rootExists,
        effects: makeEmptySection('effects'),
        drama: makeEmptySection('drama'),
        fonts: makeEmptySection('fonts'),
        allVideosForStitch: makeEmptySection('drama')
      };
      this.effectsFontsSnapshot = {
        rootPath: path.join(medRoot, sectionFolderName('fonts')),
        rootExists,
        fonts: []
      };
      this.scanningMediaLibrary = true;
    } else {
      // Synchronous initialization path (used by tests & CLI harnesses)
      if (
        normalizePathForCompare(medRoot) === normalizePathForCompare(getDefaultMediaLibraryFolderPath()) ||
        fs.existsSync(medRoot)
      ) {
        try {
          ensureStandardMediaLibraryStructure(medRoot);
        } catch (err) {
          const permWarn = this.formatMediaLibraryPermissionWarning(medRoot, err);
          if (permWarn) {
            this.issue = [this.issue, permWarn].filter(Boolean).join('\n');
          }
        }
      }
      this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(medRoot);
      this.effectsFontsSnapshot = scanEffectsFontsFromSection(medRoot, this.mediaLibrarySnapshot.fonts);
      this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(medRoot);
      this.syncPortableEffectsPoolMeta(medRoot);
      this.startWatchingMediaLibrary();

      // Automatically prune stale preview videos & crash/kill-9 temp residue on cold launch (DESK-014)
      try {
        pruneStalePreviewCache({
          storageRoot: this.storageRoot,
          includeOsTemp: true,
          staleTmpMaxAgeMs: 60_000,
          staleOsTmpMaxAgeMs: 60_000
        });
      } catch {
        // non-fatal startup maintenance
      }
    }

    // Warm up hardware encoder probe & schedule orphan EffectsAssets GC asynchronously (BUG-055)
    if (!process.env.VITEST) {
      void getPreferredHardwareVideoArgs()
        .then(() => {
          if (!this.disposed) this.emitState();
        })
        .catch(() => {
          // non-fatal probe warm-up
        });
      this.orphanAssetsIdleTimer = setTimeout(() => {
        this.orphanAssetsIdleTimer = null;
        this.runOrphanEffectsAssetsPrune();
      }, 1500);
      this.orphanAssetsIdleTimer.unref?.();
      this.orphanAssetsInterval = setInterval(() => {
        this.runOrphanEffectsAssetsPrune();
      }, 6 * 3600 * 1000);
      this.orphanAssetsInterval.unref?.();
    }
  }

  get activeJobPhase(): string {
    return this.queueRunner.getCombinedActivePhase();
  }

  get stopRequested(): boolean {
    return this.queueRunner.hasStopRequested;
  }

  getActiveBackgroundWorkCount(): number {
    return (
      this.taskQueue.length +
      (this.whisperDownload ? 1 : 0) +
      (this.importingProjectID ? 1 : 0) +
      this.activeAsyncImports
    );
  }

  getActiveBackgroundStatusSummary(): {
    count: number;
    phase: string;
    progressFraction: number | null;
    hasFailure?: boolean;
  } {
    const count = this.getActiveBackgroundWorkCount();
    const jobPhase = this.activeJobPhase.trim();
    const importPhase = this.importPhase.trim();
    const dl = this.whisperDownload;
    let phase = jobPhase || importPhase;
    if (!phase && dl) {
      phase = `下载 Whisper 模型：${dl.model}`;
    } else if (!phase && this.stitchToEffectsInFlight.size > 0) {
      phase = '正在渲染串联组合送入特效台…';
    }

    let progressFraction: number | null = null;
    if (dl && dl.expected > 0 && Number.isFinite(dl.written)) {
      progressFraction = Math.max(0, Math.min(1, dl.written / dl.expected));
    } else if (phase) {
      const ratioMatch = /\((\d+)\s*\/\s*(\d+)(?:[^)]*)\)/.exec(phase);
      if (ratioMatch) {
        const cur = Number.parseInt(ratioMatch[1], 10);
        const total = Number.parseInt(ratioMatch[2], 10);
        if (Number.isFinite(cur) && Number.isFinite(total) && total > 0 && cur >= 0 && cur <= total) {
          progressFraction = Math.max(0.02, Math.min(0.99, cur / total));
        }
      }
    }

    const base = { count, phase, progressFraction };
    return this.lastBackgroundWorkFailed ? { ...base, hasFailure: true } : base;
  }

  /**
   * Cancels all active/queued background tasks and child processes without
   * permanently disposing StudioController so the app can keep working if
   * reopened from Dock/Tray (fixes macOS "abort tasks & close" lifecycle).
   */
  cancelAllBackgroundWork(): void {
    if (this.disposed) return;
    this.queueRunner.cancelAllJobs();
    if (this.whisperAbortController) {
      try {
        this.whisperAbortController.abort();
      } catch {
        // ignore
      }
      this.whisperAbortController = null;
    }
    for (const ctrl of Array.from(this.activeAuxiliaryAbortControllers)) {
      try {
        ctrl.abort(new DOMException('已取消', 'AbortError'));
      } catch {
        // ignore
      }
    }
    if (this.reconnectAbortController) {
      try {
        this.reconnectAbortController.abort();
      } catch {
        // ignore
      }
      this.reconnectAbortController = null;
    }
    this.activeAuxiliaryAbortControllers.clear();
    cancelAllProxyTranscodes();
    killAllActiveTools();
    this.flushSyncNow();
    this.emitState();
  }

  /**
   * Executes deferred cold-start I/O (preset incremental sync, chunked async media scan,
   * watcher startup, and delayed crash-residue cleanup) after BrowserWindow creation (DESK-015).
   */
  async runDeferredStartupAsync(): Promise<void> {
    if (this.disposed || this.deferredStartupStarted) return;
    this.deferredStartupStarted = true;
    const medRoot = this.displaySettings.mediaLibraryFolderPath;
    const scanGen = ++this.mediaScanGeneration;
    this.scanningMediaLibrary = true;
    try {
      if (
        normalizePathForCompare(medRoot) === normalizePathForCompare(getDefaultMediaLibraryFolderPath()) ||
        fs.existsSync(medRoot)
      ) {
        try {
          ensureStandardMediaLibraryStructure(medRoot);
        } catch (err) {
          const permWarn = this.formatMediaLibraryPermissionWarning(medRoot, err);
          if (permWarn) {
            this.issue = [this.issue, permWarn].filter(Boolean).join('\n');
          }
        }
      }
      if (this.disposed) return;
      const unified = await scanUnifiedMediaLibraryAsync(medRoot);
      // Guard against root switch or newer sync refresh completing while async cold-start scan was in flight (QA-P1-09)
      if (
        this.disposed ||
        this.mediaScanGeneration !== scanGen ||
        normalizePathForCompare(this.displaySettings.mediaLibraryFolderPath) !==
          normalizePathForCompare(medRoot)
      ) {
        return;
      }
      this.mediaLibrarySnapshot = unified;
      this.effectsFontsSnapshot = scanEffectsFontsFromSection(medRoot, unified.fonts);
      this.lastMediaRootMtimeSig = await this.computeMediaRootMtimeSignatureAsync(medRoot);
      if (
        this.disposed ||
        this.mediaScanGeneration !== scanGen ||
        normalizePathForCompare(this.displaySettings.mediaLibraryFolderPath) !==
          normalizePathForCompare(medRoot)
      ) {
        return;
      }
      this.syncPortableEffectsPoolMeta(medRoot);
      this.bumpMediaPathRevision();
      this.startWatchingMediaLibrary();
    } finally {
      if (this.mediaScanGeneration === scanGen) {
        this.scanningMediaLibrary = false;
      }
      if (!this.disposed) {
        this.emitState();
      }
    }

    if (this.disposed) return;
    this.startupCachePruneTimer = setTimeout(() => {
      this.startupCachePruneTimer = null;
      if (this.disposed) return;
      try {
        // Use conservative 24h OS temp TTL if any background job is already active (QA-P1-06)
        const hasActiveWork = this.taskQueue.length > 0 || this.activeAsyncImports > 0;
        pruneStalePreviewCache({
          storageRoot: this.storageRoot,
          includeOsTemp: true,
          staleTmpMaxAgeMs: hasActiveWork ? 60 * 60 * 1000 : 60_000,
          staleOsTmpMaxAgeMs: hasActiveWork ? 24 * 60 * 60 * 1000 : 60_000
        });
      } catch {
        // non-fatal delayed startup cache maintenance
      }
    }, 800);
    this.startupCachePruneTimer.unref?.();
  }

  dispose(): void {
    this.disposed = true;
    this.mediaScanGeneration += 1;
    if (this.reconnectAbortController) {
      try {
        this.reconnectAbortController.abort();
      } catch {
        // ignore
      }
      this.reconnectAbortController = null;
    }
    if (this.startupCachePruneTimer) {
      clearTimeout(this.startupCachePruneTimer);
      this.startupCachePruneTimer = null;
    }
    if (this.orphanAssetsIdleTimer) {
      clearTimeout(this.orphanAssetsIdleTimer);
      this.orphanAssetsIdleTimer = null;
    }
    if (this.orphanAssetsInterval) {
      clearInterval(this.orphanAssetsInterval);
      this.orphanAssetsInterval = null;
    }
    this.persistence.dispose();
    this.watcher.stop();
    this.queueRunner.abortAll();
    for (const jobID of Array.from(this.jobSettledWaiters.keys())) {
      this.resolveJobSettledWaiters(jobID);
    }
    this.whisperAbortController?.abort();
    for (const ctrl of Array.from(this.activeAuxiliaryAbortControllers)) {
      try {
        ctrl.abort(new DOMException('已取消', 'AbortError'));
      } catch {
        // ignore
      }
    }
    this.activeAuxiliaryAbortControllers.clear();
    cancelAllProxyTranscodes();
    killAllActiveTools({ immediateKill: true });
    disposeThumbnails();
  }

  setOnStateChanged(cb: (snapshot: StudioStateSnapshot) => void): void {
    this.onStateChanged = cb;
  }

  setOnJobProgress(cb: (evt: JobProgressEvent) => void): void {
    this.onJobProgress = cb;
  }

  private startWatchingMediaLibrary(): void {
    this.watcher.start(this.displaySettings.mediaLibraryFolderPath, () => {
      if (this.disposed) return;
      const root = this.displaySettings.mediaLibraryFolderPath;
      const scanGen = ++this.mediaScanGeneration;
      this.diskCache.clear();
      void scanUnifiedMediaLibraryAsync(root)
        .then((unified) => {
          if (
            this.disposed ||
            this.mediaScanGeneration !== scanGen ||
            normalizePathForCompare(this.displaySettings.mediaLibraryFolderPath) !==
              normalizePathForCompare(root)
          ) {
            return;
          }
          this.mediaLibrarySnapshot = unified;
          this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, unified.fonts);
          this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(root);
          this.bumpMediaPathRevision();
          this.emitState();
        })
        .catch(() => {
          // non-fatal watcher async rescan error
        });
    });
  }

  get project(): Project {
    return this.library.projects[this.library.current] ?? this.library.projects[0];
  }

  private projectByID(id: string): Project | undefined {
    return this.library.projects.find((p) => p.id === id);
  }

  private isProjectAnalyzing(id: string): boolean {
    return this.taskQueue.some((j) => j.projectID === id && j.payload.kind === 'analyze');
  }

  private isProjectDirecting(id: string): boolean {
    return this.taskQueue.some((j) => j.projectID === id && j.payload.kind === 'directMontage');
  }

  private isProjectTranslating(id: string): boolean {
    return this.taskQueue.some((j) => j.projectID === id && j.payload.kind === 'translate');
  }

  private isProjectQueued(id: string): boolean {
    return this.taskQueue.some((j) => j.projectID === id);
  }

  private get canSwitchProjects(): boolean {
    return !this.locked && this.importingProjectID == null && this.pendingImportConflict == null;
  }

  private persist(immediate = false): void {
    if (this.locked) return;
    if (immediate) {
      this.persistence.flushSync(true);
    } else {
      this.persistence.schedule();
    }
  }

  flushPersistenceSync(): void {
    this.persistence.flushSync();
  }

  private persistPrefs(): void {
    savePreferences(
      {
        voiceSettings: this.voiceSettings,
        displaySettings: this.displaySettings,
        mediaImportOperation: this.mediaImportOperation
      },
      this.storageRoot
    );
  }

  private emitState(): StudioStateSnapshot {
    this.stateVersion += 1;
    const snap = this.getSnapshot();
    this.onStateChanged?.(snap);
    return snap;
  }

  clearIssue(): StudioStateSnapshot {
    // Keep corrupted-library lock warning visible while locked (BUG-017)
    if (this.locked) return this.emitState();
    this.issue = '';
    return this.emitState();
  }

  /**
   * Opens the application data directory (`storageRoot`) even while the library
   * is read-only locked so users can inspect or manually restore backups (DESK-001).
   */
  async openStorageFolder(): Promise<void> {
    fs.mkdirSync(this.storageRoot, { recursive: true });
    await this.openInFileManager(this.storageRoot, false);
  }

  /**
   * Backs up a corrupt `library.json` to `.corrupt-<ts>`, resets a clean empty
   * library on disk, and lifts the read-only lock so the user is never deadlocked (DESK-001).
   */
  resetCorruptLibrary(): StudioStateSnapshot {
    if (!this.locked) {
      return this.emitState();
    }
    const { library, backupPath } = backupCorruptLibraryAndReset(this.storageRoot);
    this.library = library;
    this.locked = false;
    this.issue = '';
    this.message = backupPath
      ? `已将损坏数据备份为 ${path.basename(backupPath)} 并重建空项目库，现已恢复正常读写。`
      : '已重建空项目库，现已恢复正常读写。';
    this.emitState();
    return this.getSnapshot();
  }

  setStatusMessage(msg: string): StudioStateSnapshot {
    this.message = typeof msg === 'string' ? msg : '';
    return this.emitState();
  }

  private checkWhisperModelCached(modelPath: string): { ready: boolean; size: number | null } {
    const size = this.diskCache.fileSize(modelPath);
    if (size === null) {
      this.whisperReadyCache.delete(modelPath);
      return { ready: false, size: null };
    }
    const cached = this.whisperReadyCache.get(modelPath);
    if (cached && cached.size === size) {
      return { ready: cached.ready, size };
    }
    const ready = isWhisperModelReady(modelPath);
    this.whisperReadyCache.set(modelPath, { size, ready });
    return { ready, size };
  }

  getSnapshot(): StudioStateSnapshot {
    const modelsDir = defaultWhisperModelsFolder(this.storageRoot);
    const readyModels: Record<string, boolean> = {};
    const modelSizes: Record<string, string> = {};
    for (const m of WHISPER_MODELS) {
      if (m.id === 'custom') continue;
      const mp = path.join(modelsDir, m.id);
      const { ready, size } = this.checkWhisperModelCached(mp);
      readyModels[m.id] = ready;
      if (ready && size !== null) {
        modelSizes[m.id] = formatFileSizeStr(size);
      }
    }
    if (this.voiceSettings.whisper.customPath.trim()) {
      const cp = this.voiceSettings.whisper.customPath.trim();
      const { ready, size } = this.checkWhisperModelCached(cp);
      readyModels.custom = ready;
      if (ready && size !== null) {
        modelSizes.custom = formatFileSizeStr(size);
      }
    }

    // Annotate disk existence flags & inferred module using TTL cache (avoids sync syscall storm)
    const annotatedProjects = this.library.projects.map((p) => ({
      ...p,
      pinned: Boolean(p.pinned),
      archived: Boolean(p.archived),
      exports: p.exports.map((e) => ({
        ...e,
        module: inferExportRecordModule(e),
        reviewStatus: normalizeExportReviewStatus(e.reviewStatus),
        existsOnDisk: this.diskCache.exists(e.path)
      })),
      effects: {
        ...p.effects,
        items: p.effects.items.map((it) => ({ ...it, existsOnDisk: this.diskCache.exists(it.path) })),
        overlayItems: p.effects.overlayItems.map((ov) => ({
          ...ov,
          existsOnDisk: this.diskCache.exists(ov.path)
        }))
      }
    }));

    const projectExportFoldersExist: Record<string, boolean> = {};
    for (const p of this.library.projects) {
      const dir = this.getProjectExportDir(p);
      projectExportFoldersExist[p.id] = this.diskCache.isDirectory(dir);
    }

    const validLastExportTarget =
      this.lastExportTarget && this.diskCache.exists(this.lastExportTarget.path)
        ? this.lastExportTarget
        : null;

    const pid = this.project.id;
    const canUndo =
      (this.undoStacks.get(pid)?.length ?? 0) > 0 &&
      !this.locked &&
      !this.isProjectAnalyzing(pid) &&
      !this.isProjectDirecting(pid);
    const canRedo =
      (this.redoStacks.get(pid)?.length ?? 0) > 0 &&
      !this.locked &&
      !this.isProjectAnalyzing(pid) &&
      !this.isProjectDirecting(pid);
    const canUndoStitch = (this.stitchUndoStacks.get(pid)?.length ?? 0) > 0 && !this.locked;
    const canRedoStitch = (this.stitchRedoStacks.get(pid)?.length ?? 0) > 0 && !this.locked;
    const canUndoEffects = (this.effectsUndoStacks.get(pid)?.length ?? 0) > 0 && !this.locked;
    const canRedoEffects = (this.effectsRedoStacks.get(pid)?.length ?? 0) > 0 && !this.locked;
    const iconPath = this.project.effects.config.customIconPath.trim();

    return {
      stateVersion: this.stateVersion,
      controllerSessionID: this.controllerSessionID,
      platform: process.platform,
      storageRoot: this.storageRoot,
      crashLogsDir: getCrashLogsFolder(),
      defaultExportFolderPath: getDefaultExportFolderPath(),
      defaultMediaLibraryFolderPath: getDefaultMediaLibraryFolderPath(),
      locked: this.locked,
      library: {
        ...this.library,
        projects: annotatedProjects
      },
      voiceSettings: this.voiceSettings,
      displaySettings: this.displaySettings,
      mediaLibrarySnapshot: this.mediaLibrarySnapshot,
      effectsFontsSnapshot: this.effectsFontsSnapshot,
      mediaImportOperation: this.mediaImportOperation,
      scanningMediaLibrary: this.scanningMediaLibrary,
      taskQueue: this.queueRunner.getAnnotatedQueue(),
      activeJobPhase: this.queueRunner.getCombinedActivePhase(),
      activePhasesByJobID: this.queueRunner.getActivePhasesByJobID(),
      stopRequested: this.queueRunner.hasStopRequested,
      recommendedExportConcurrency: resolveHardwareConcurrencyInfo(
        this.displaySettings.exportConcurrency,
        getCachedHardwareEncoderName()
      ),
      importingProjectID: this.importingProjectID,
      importPhase: this.importPhase,
      pendingImportConflict: this.pendingImportConflict,
      whisperDownload: this.whisperDownload,
      whisperReadyModels: readyModels,
      whisperModelSizes: modelSizes,
      message: this.message,
      issue: this.issue,
      canUndo,
      canRedo,
      canUndoStitch,
      canRedoStitch,
      canUndoEffects,
      canRedoEffects,
      resolvedCustomIconPath: iconPath && this.diskCache.exists(iconPath) ? iconPath : null,
      lastExportTarget: validLastExportTarget,
      projectExportFoldersExist
    };
  }

  // ==========================================================================
  // Export Directory, Smart Reuse Signatures & Handoff Helpers
  // ==========================================================================

  getProjectExportDir(proj: Pick<Project, 'name'> = this.project): string {
    const baseRoot = this.displaySettings.exportFolderPath;
    const maxProjDir = computeSafeExportNameBudget(path.resolve(baseRoot), 100, 48);
    return path.join(baseRoot, sanitizeNameSegment(sanitizeProjectFolderName(proj.name), maxProjDir, '未命名项目'));
  }

  getModuleExportDir(module: ExportModuleKind, proj: Pick<Project, 'name'> = this.project): string {
    return path.join(this.getProjectExportDir(proj), EXPORT_MODULE_FOLDERS[module]);
  }

  private get includeProjectNameInExport(): boolean {
    return Boolean(this.displaySettings.includeProjectNameInExport);
  }

  private collectReservedExportPaths(): Set<string> {
    const reserved = new Set<string>();
    for (const job of this.taskQueue) {
      const p = job.payload;
      if (
        p.kind === 'exportSingle' ||
        p.kind === 'renderAndSendToEffects' ||
        p.kind === 'stitchToEffects'
      ) {
        if (p.destination) reserved.add(normalizeReservedPathKey(p.destination));
      } else if (p.kind === 'exportBatch' || p.kind === 'exportStitchBatch') {
        if (p.folder) reserved.add(normalizeReservedPathKey(p.folder));
      } else if (p.kind === 'exportEffectsV2Batch') {
        if (p.folder) reserved.add(normalizeReservedPathKey(p.folder));
        for (const t of p.tasks) {
          if (t.destination) reserved.add(normalizeReservedPathKey(t.destination));
        }
      }
    }
    for (const auxPath of this.activeAuxiliaryDestinations) {
      reserved.add(auxPath);
    }
    return reserved;
  }

  private getProjectExportFolderKey(projectName: string): string {
    return path.basename(this.getProjectExportDir({ name: projectName })).toLowerCase();
  }

  private deduplicateProjectNameSafe(desired: string, excludeName?: string): string {
    const existingNames = this.library.projects.map((p) => p.name);
    const takenFolders = new Set(
      this.library.projects
        .filter((p) => p.name !== excludeName)
        .map((p) => this.getProjectExportFolderKey(p.name))
    );
    let candidate = deduplicateProjectName(desired, existingNames, excludeName);
    if (!takenFolders.has(this.getProjectExportFolderKey(candidate))) {
      return candidate;
    }

    // Reserve character budget inside the effective export folder name limit so the numeric suffix
    // is NEVER chopped off by truncation (prevents infinite while-loop when desired >= 48 chars - CHAOS-01)
    const maxProjDir = computeSafeExportNameBudget(
      path.resolve(this.displaySettings.exportFolderPath),
      100,
      48
    );
    const baseChars = Array.from(desired.trim() || DEFAULT_PROJECT_NAME);
    const MAX_DEDUP_ATTEMPTS = 500;
    for (let n = 2; n <= MAX_DEDUP_ATTEMPTS; n += 1) {
      const suffix = ` ${n}`;
      const headBudget = Math.max(1, maxProjDir - suffix.length);
      const trimmedBase = baseChars.slice(0, headBudget).join('').trim() || DEFAULT_PROJECT_NAME;
      candidate = deduplicateProjectName(`${trimmedBase}${suffix}`, existingNames, excludeName);
      if (!takenFolders.has(this.getProjectExportFolderKey(candidate))) {
        return candidate;
      }
    }

    // Hard fallback with random 6-char tag if >500 colliding prefixes exist
    const tag = makeUUID().slice(0, 6);
    const headBudget = Math.max(1, maxProjDir - tag.length - 1);
    const trimmedBase = baseChars.slice(0, headBudget).join('').trim() || '项目';
    return deduplicateProjectName(`${trimmedBase}_${tag}`, existingNames, excludeName);
  }

  private setLastExportTarget(
    targetPath: string,
    isDirectory: boolean,
    module: ExportModuleKind
  ): void {
    this.diskCache.invalidateWithAncestors(targetPath, 4);
    this.bumpMediaPathRevision();
    this.lastExportTarget = {
      path: targetPath,
      isDirectory,
      label: isDirectory ? '打开文件夹' : '定位文件',
      module,
      exportedAt: Date.now()
    };
  }

  private resolveCurrentMontageTitle(proj: Project): string | null {
    if (!proj.activeCandidateID) return null;
    const cand = proj.montageCandidates.find((c) => c.id === proj.activeCandidateID);
    return cand?.title?.trim() || null;
  }

  private computeMontageSignature(
    clips: Clip[],
    sources: Source[],
    resolution: ExportResolution
  ): string {
    const srcMap = new Map(sources.map((s) => [s.id, s]));
    const payload = {
      v: 1,
      resolution,
      clips: clips.map((c) => {
        const src = srcMap.get(c.source);
        return [
          c.source,
          src?.hash || src?.path || '',
          c.audio ?? null,
          Number(c.pick.start.toFixed(3)),
          Number(c.pick.end.toFixed(3))
        ];
      })
    };
    const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return `montage:${digest.slice(0, 24)}`;
  }

  private computeEffectsV2Signature(params: {
    item: EffectsVideoItem;
    layers: EffectsLayer[];
    subtitleConfig?: EffectsSubtitleConfig | null;
    originalVolume: number;
    smartDucking: boolean;
    duckingFloorRatio: number;
    aspectFit: StitchAspectFitMode;
    resolution: ExportResolution;
  }): string {
    const effectiveLayers = [...params.layers]
      .filter((l) => isLayerVisibleOnVideo(l, params.item))
      .map((l) => getEffectiveLayerForVideo(l, params.item))
      .filter((l) => l.visible)
      .sort((a, b) => a.zIndex - b.zIndex)
      .map(({ id: _ignoredId, ...rest }) => rest);

    const activeCues =
      params.subtitleConfig?.enabled && Array.isArray(params.item.subtitleCues)
        ? params.item.subtitleCues
            .filter((c) => c.enabled)
            .map(({ id: _ignoredCueId, ...rest }) => rest)
        : [];

    const payload = {
      v: 2,
      itemPath: params.item.path,
      segments: params.item.segments ?? null,
      slotSpans: params.item.slotSpans ?? null,
      layers: effectiveLayers,
      subtitleConfig: activeCues.length > 0 ? params.subtitleConfig : null,
      subtitleCues: activeCues,
      originalVolume: Number(params.originalVolume.toFixed(3)),
      smartDucking: params.smartDucking,
      duckingFloorRatio: Number(params.duckingFloorRatio.toFixed(3)),
      aspectFit: params.aspectFit,
      resolution: params.resolution
    };
    const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return `effects:${digest.slice(0, 24)}`;
  }

  private computeStitchSignature(params: {
    slices: StitchResolvedSlice[];
    resolution: ExportResolution;
    aspectFit: StitchAspectFitMode;
    normalizeAudio: boolean;
  }): string {
    const payload = {
      v: 1,
      resolution: params.resolution,
      aspectFit: params.aspectFit,
      normalizeAudio: params.normalizeAudio,
      slices: params.slices.map(roundedSliceKey)
    };
    const digest = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return `stitch:${digest.slice(0, 24)}`;
  }

  private findReusableExport(proj: Project, signature: string): ExportRecord | null {
    if (!signature) return null;
    for (const exp of proj.exports) {
      if (exp.contentSignature === signature && fs.existsSync(exp.path)) {
        return exp;
      }
    }
    return null;
  }

  private async ensureEffectsItemFromVideo(
    proj: Project,
    videoPath: string,
    sourceBadge: string,
    slotSpans?: EffectsSlotSpan[] | null,
    subtitleCues?: SubtitleCue[] | null
  ): Promise<EffectsVideoItem> {
    const stdTarget = fs.existsSync(videoPath) ? fs.realpathSync(videoPath) : path.resolve(videoPath);
    const existing = proj.effects.items.find((it) => {
      try {
        const stdIt = fs.existsSync(it.path) ? fs.realpathSync(it.path) : path.resolve(it.path);
        return stdIt === stdTarget;
      } catch {
        return it.path === videoPath;
      }
    });
    if (existing) {
      if (slotSpans && slotSpans.length > 0) {
        existing.slotSpans = slotSpans;
      }
      if (
        subtitleCues &&
        subtitleCues.length > 0 &&
        (!existing.subtitleCues || existing.subtitleCues.length === 0)
      ) {
        existing.subtitleCues = structuredClone(subtitleCues);
      }
      proj.effects.selectedItemID = existing.id;
      return existing;
    }

    const projectID = proj.id;
    const info = await inspectEffectOverlay(videoPath);
    const liveProj = this.projectByID(projectID) ?? proj;
    const existingAfter = liveProj.effects.items.find((it) => {
      try {
        const stdIt = fs.existsSync(it.path) ? fs.realpathSync(it.path) : path.resolve(it.path);
        return stdIt === stdTarget;
      } catch {
        return it.path === videoPath;
      }
    });
    if (existingAfter) {
      if (slotSpans && slotSpans.length > 0) {
        existingAfter.slotSpans = slotSpans;
      }
      if (
        subtitleCues &&
        subtitleCues.length > 0 &&
        (!existingAfter.subtitleCues || existingAfter.subtitleCues.length === 0)
      ) {
        existingAfter.subtitleCues = structuredClone(subtitleCues);
      }
      liveProj.effects.selectedItemID = existingAfter.id;
      return existingAfter;
    }
    const item: EffectsVideoItem = {
      id: makeUUID(),
      name: pathStem(videoPath),
      path: videoPath,
      width: info.width,
      height: info.height,
      duration: info.duration,
      audioTrack: info.audioStreamIndex,
      sourceBadge,
      selectedForBatch: true,
      customEvents: null,
      ...(slotSpans && slotSpans.length > 0 ? { slotSpans } : {}),
      ...(subtitleCues && subtitleCues.length > 0
        ? { subtitleCues: structuredClone(subtitleCues) }
        : {})
    };
    liveProj.effects.items.unshift(item);
    liveProj.effects.selectedItemID = item.id;
    return item;
  }

  private async pushExportedPathToStitchSlot(
    proj: Project,
    slotID: string,
    outPath: string,
    sourceBadge = '特效台成品'
  ): Promise<boolean> {
    const projectID = proj.id;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    if (!slot || !fs.existsSync(outPath)) return false;
    try {
      const stdOut = normalizePathForCompare(fs.realpathSync(outPath));
      const isAlreadyInSlot = (targetSlot: typeof slot): boolean =>
        targetSlot.items.some((it) => {
          if (it.payload.kind !== 'videoFile') return false;
          try {
            return (
              fs.existsSync(it.payload.path) &&
              normalizePathForCompare(fs.realpathSync(it.payload.path)) === stdOut
            );
          } catch {
            return normalizePathForCompare(it.payload.path) === normalizePathForCompare(outPath);
          }
        });
      if (isAlreadyInSlot(slot)) return true;

      const info = await inspectVideo(outPath);
      const liveProj = this.projectByID(projectID);
      const liveSlot = liveProj?.stitch.slots.find((s) => s.id === slotID);
      if (!liveSlot) return false;
      if (isAlreadyInSlot(liveSlot)) return true;

      const stitchItem: StitchItem = {
        id: makeUUID(),
        name: pathStem(outPath),
        sourceBadge,
        payload: {
          kind: 'videoFile',
          path: outPath,
          width: info.width,
          height: info.height,
          rawDuration: info.duration,
          audioTrack: info.audio ?? null
        },
        trimStart: 0,
        trimEnd: info.duration,
        muted: false,
        enabled: true
      };
      liveSlot.items.push(stitchItem);
      return true;
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // Timeline Snapshots & Undo / Redo (Max 40 per project)
  // ==========================================================================

  private captureTimelineSnapshot(proj: Project): TimelineSnapshot {
    return structuredClone({
      clips: proj.clips,
      montageCandidates: proj.montageCandidates,
      activeCandidateID: proj.activeCandidateID ?? null,
      preferredCutStyle: proj.preferredCutStyle ?? null,
      candidateScope: proj.candidateScope,
      lastCandidateSourceIDs: proj.lastCandidateSourceIDs,
      target: proj.target
    });
  }

  private applyTimelineSnapshot(proj: Project, snap: TimelineSnapshot): void {
    if (snap.restoreSources && snap.restoreSources.length > 0) {
      const sorted = [...snap.restoreSources].sort((a, b) => a.index - b.index);
      for (const entry of sorted) {
        if (!proj.sources.some((s) => s.id === entry.source.id)) {
          const insertAt = Math.max(0, Math.min(proj.sources.length, entry.index));
          proj.sources.splice(insertAt, 0, structuredClone(entry.source));
        }
      }
    }
    if (snap.removeSourceIDs && snap.removeSourceIDs.length > 0) {
      const rmSet = new Set(snap.removeSourceIDs);
      proj.sources = proj.sources.filter((s) => !rmSet.has(s.id));
      // Cascade-clean montage-linked stitch slots & combinations referencing removed sources on Redo (BUG-023)
      const usesRemoved = (sit: StitchItem): boolean =>
        sit.payload.kind === 'montage' &&
        (sit.payload.clips.some((c) => rmSet.has(c.source)) ||
          sit.payload.sourceRefs.some((r) => rmSet.has(r.id)));
      let stitchTouched = false;
      for (const slot of proj.stitch.slots) {
        const prevLen = slot.items.length;
        slot.items = slot.items.filter((sit) => !usesRemoved(sit));
        if (slot.items.length !== prevLen) stitchTouched = true;
      }
      const prevCombos = proj.stitch.combinations.length;
      proj.stitch.combinations = proj.stitch.combinations.filter(
        (combo) => !combo.segments.some((seg) => usesRemoved(seg.item))
      );
      if (proj.stitch.combinations.length !== prevCombos) stitchTouched = true;
      if (stitchTouched) {
        this.stitchUndoStacks.delete(proj.id);
        this.stitchRedoStacks.delete(proj.id);
      }
    }
    proj.clips = structuredClone(snap.clips);
    proj.montageCandidates = structuredClone(snap.montageCandidates);
    proj.activeCandidateID = snap.activeCandidateID ?? null;
    proj.preferredCutStyle = snap.preferredCutStyle ?? null;
    proj.candidateScope = snap.candidateScope;
    proj.lastCandidateSourceIDs = [...snap.lastCandidateSourceIDs];
    proj.target = snap.target;
    proj.updatedAt = Date.now();
    this.bumpMediaPathRevision();
  }

  private buildInverseTimelineSnapshot(proj: Project, target: TimelineSnapshot): TimelineSnapshot {
    const inverse = this.captureTimelineSnapshot(proj);
    if (target.restoreSources && target.restoreSources.length > 0) {
      inverse.removeSourceIDs = target.restoreSources.map((e) => e.source.id);
    }
    if (target.removeSourceIDs && target.removeSourceIDs.length > 0) {
      const rmSet = new Set(target.removeSourceIDs);
      const entries: RemovedSourceEntry[] = [];
      proj.sources.forEach((source, index) => {
        if (rmSet.has(source.id)) {
          entries.push({ index, source: structuredClone(source) });
        }
      });
      if (entries.length > 0) {
        inverse.restoreSources = entries;
      }
    }
    return inverse;
  }

  private pushUndoSnapshot(projectID: string, snap: TimelineSnapshot): void {
    const stack = this.undoStacks.get(projectID) ?? [];
    stack.push(snap);
    if (stack.length > 40) stack.shift();
    this.undoStacks.set(projectID, stack);
    this.redoStacks.delete(projectID);
    this.pruneInactiveProjectHistory(projectID);
  }

  recordTimelineMutation(
    projectID: string,
    actionLabel: string,
    mutate: (proj: Project) => void
  ): void {
    if (this.locked) return;
    const proj = this.projectByID(projectID);
    if (!proj) return;
    const before = this.captureTimelineSnapshot(proj);
    mutate(proj);
    const after = this.captureTimelineSnapshot(proj);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      proj.updatedAt = Date.now();
      this.pushUndoSnapshot(projectID, before);
      this.persist();
      if (actionLabel) this.message = actionLabel;
    }
  }

  undoTimeline(): StudioStateSnapshot {
    const proj = this.project;
    if (
      !proj ||
      this.locked ||
      this.isProjectAnalyzing(proj.id) ||
      this.isProjectDirecting(proj.id)
    ) {
      return this.emitState();
    }
    const stack = this.undoStacks.get(proj.id) ?? [];
    const previous = stack[stack.length - 1];
    if (!previous) return this.emitState();
    if (
      ((previous.restoreSources && previous.restoreSources.length > 0) ||
        (previous.removeSourceIDs && previous.removeSourceIDs.length > 0)) &&
      this.isProjectTranslating(proj.id)
    ) {
      this.issue = '当前项目正在执行 AI 翻译任务，请等待完成后再撤销剧集变更。';
      return this.emitState();
    }
    stack.pop();
    this.undoStacks.set(proj.id, stack);

    const currentSnap = this.buildInverseTimelineSnapshot(proj, previous);
    const redo = this.redoStacks.get(proj.id) ?? [];
    redo.push(currentSnap);
    if (redo.length > 40) redo.shift();
    this.redoStacks.set(proj.id, redo);

    this.applyTimelineSnapshot(proj, previous);
    this.persist();
    this.issue = '';
    this.message =
      previous.restoreSources && previous.restoreSources.length > 0
        ? `已撤销剧集移除，恢复了 ${previous.restoreSources.length} 集剧集。`
        : '已撤销上一步时间线操作。';
    return this.emitState();
  }

  redoTimeline(): StudioStateSnapshot {
    const proj = this.project;
    if (
      !proj ||
      this.locked ||
      this.isProjectAnalyzing(proj.id) ||
      this.isProjectDirecting(proj.id)
    ) {
      return this.emitState();
    }
    const redo = this.redoStacks.get(proj.id) ?? [];
    const next = redo[redo.length - 1];
    if (!next) return this.emitState();
    if (
      ((next.restoreSources && next.restoreSources.length > 0) ||
        (next.removeSourceIDs && next.removeSourceIDs.length > 0)) &&
      this.isProjectTranslating(proj.id)
    ) {
      this.issue = '当前项目正在执行 AI 翻译任务，请等待完成后再重做剧集变更。';
      return this.emitState();
    }
    redo.pop();
    this.redoStacks.set(proj.id, redo);

    const currentSnap = this.buildInverseTimelineSnapshot(proj, next);
    const undo = this.undoStacks.get(proj.id) ?? [];
    undo.push(currentSnap);
    if (undo.length > 40) undo.shift();
    this.undoStacks.set(proj.id, undo);

    this.applyTimelineSnapshot(proj, next);
    this.persist();
    this.issue = '';
    this.message =
      next.removeSourceIDs && next.removeSourceIDs.length > 0
        ? `已重做移除 ${next.removeSourceIDs.length} 集剧集。`
        : '已重做时间线操作。';
    return this.emitState();
  }

  recordReorderSnapshot(previousClips: Clip[]): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    if (this.isProjectAnalyzing(proj.id) || this.isProjectDirecting(proj.id)) {
      return this.emitState();
    }
    if (JSON.stringify(previousClips) !== JSON.stringify(proj.clips)) {
      const before = this.captureTimelineSnapshot(proj);
      before.clips = structuredClone(previousClips);
      proj.updatedAt = Date.now();
      this.pushUndoSnapshot(proj.id, before);
      this.persist();
      this.message = `已调整片段顺序（可用 ${this.undoShortcutLabel()} 撤销）。`;
    }
    return this.emitState();
  }

  // ==========================================================================
  // Stitch Snapshots & Undo / Redo (Max 40 per project)
  // ==========================================================================

  private undoShortcutLabel(): string {
    return process.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z';
  }

  private captureStitchSnapshot(proj: Project, actionName?: string): StitchSnapshot {
    return {
      stitch: structuredClone(proj.stitch),
      actionName
    };
  }

  private pushStitchUndoSnapshot(projectID: string, snap: StitchSnapshot): void {
    const stack = this.stitchUndoStacks.get(projectID) ?? [];
    stack.push(snap);
    if (stack.length > 40) stack.shift();
    this.stitchUndoStacks.set(projectID, stack);
    this.stitchRedoStacks.delete(projectID);
    this.pruneInactiveProjectHistory(projectID);
  }

  recordStitchMutation(
    projectID: string,
    actionName: string,
    actionLabel: string,
    mutate: (proj: Project) => void
  ): boolean {
    if (this.locked) return false;
    const proj = this.projectByID(projectID);
    if (!proj) return false;
    const before = this.captureStitchSnapshot(proj, actionName);
    mutate(proj);
    const changed = JSON.stringify(before.stitch) !== JSON.stringify(proj.stitch);
    if (changed) {
      proj.updatedAt = Date.now();
      this.pushStitchUndoSnapshot(projectID, before);
      this.persist();
      if (actionLabel) this.message = actionLabel;
    }
    return changed;
  }

  undoStitch(): StudioStateSnapshot {
    const proj = this.project;
    if (!proj || this.locked) return this.emitState();
    const stack = this.stitchUndoStacks.get(proj.id) ?? [];
    const previous = stack[stack.length - 1];
    if (!previous) return this.emitState();
    stack.pop();
    this.stitchUndoStacks.set(proj.id, stack);

    const redo = this.stitchRedoStacks.get(proj.id) ?? [];
    redo.push(this.captureStitchSnapshot(proj, previous.actionName));
    if (redo.length > 40) redo.shift();
    this.stitchRedoStacks.set(proj.id, redo);

    proj.stitch = structuredClone(previous.stitch);
    proj.updatedAt = Date.now();
    this.bumpMediaPathRevision();
    this.persist();
    this.issue = '';
    this.message = previous.actionName
      ? `已撤销拼接台「${previous.actionName}」。`
      : '已撤销上一步拼接台操作。';
    return this.emitState();
  }

  redoStitch(): StudioStateSnapshot {
    const proj = this.project;
    if (!proj || this.locked) return this.emitState();
    const redo = this.stitchRedoStacks.get(proj.id) ?? [];
    const next = redo[redo.length - 1];
    if (!next) return this.emitState();
    redo.pop();
    this.stitchRedoStacks.set(proj.id, redo);

    const undo = this.stitchUndoStacks.get(proj.id) ?? [];
    undo.push(this.captureStitchSnapshot(proj, next.actionName));
    if (undo.length > 40) undo.shift();
    this.stitchUndoStacks.set(proj.id, undo);

    proj.stitch = structuredClone(next.stitch);
    proj.updatedAt = Date.now();
    this.bumpMediaPathRevision();
    this.persist();
    this.issue = '';
    this.message = next.actionName
      ? `已重做拼接台「${next.actionName}」。`
      : '已重做拼接台操作。';
    return this.emitState();
  }

  // ==========================================================================
  // Effects Snapshots & Undo / Redo (Max 40 per project, smart coalescing)
  // ==========================================================================

  private captureEffectsSnapshot(
    proj: Project,
    actionName?: string,
    coalesceKey?: string
  ): EffectsSnapshot {
    return {
      effects: structuredClone(proj.effects),
      actionName,
      coalesceKey,
      capturedAt: performance.now()
    };
  }

  private maxEffectsUndoStepsForProject(proj: Project | undefined): number {
    if (!proj) return 40;
    const totalCues = (proj.effects.items ?? []).reduce(
      (sum, it) => sum + (it.subtitleCues?.length ?? 0),
      0
    );
    // Dynamically bound deep-cloned undo depth on heavy subtitle projects to avoid +100MB V8 heap blowups (BUG-053)
    if (totalCues >= 400) return 10;
    if (totalCues >= 150) return 20;
    return 40;
  }

  private pruneInactiveProjectHistory(activeProjectID: string): void {
    const prunePair = <T>(
      undoMap: Map<string, T[]>,
      redoMap: Map<string, T[]>
    ): void => {
      const inactiveIDs = Array.from(new Set([...undoMap.keys(), ...redoMap.keys()])).filter(
        (id) => id !== activeProjectID
      );
      // Keep at most 1 inactive project with <= 5 steps; evict older inactive projects cleanly (BUG-053)
      while (inactiveIDs.length > 1) {
        const dropID = inactiveIDs.shift()!;
        undoMap.delete(dropID);
        redoMap.delete(dropID);
      }
      for (const keepID of inactiveIDs) {
        const u = undoMap.get(keepID);
        if (u && u.length > 5) undoMap.set(keepID, u.slice(-5));
        const r = redoMap.get(keepID);
        if (r && r.length > 5) redoMap.set(keepID, r.slice(-5));
      }
    };
    prunePair(this.undoStacks, this.redoStacks);
    prunePair(this.stitchUndoStacks, this.stitchRedoStacks);
    prunePair(this.effectsUndoStacks, this.effectsRedoStacks);
  }

  private pushEffectsUndoSnapshot(projectID: string, snap: EffectsSnapshot): void {
    const stack = this.effectsUndoStacks.get(projectID) ?? [];
    const top = stack[stack.length - 1];
    // Coalesce rapid continuous slider / typing edits on the same field within 650ms
    if (
      snap.coalesceKey &&
      top?.coalesceKey === snap.coalesceKey &&
      snap.capturedAt - top.capturedAt < 650
    ) {
      top.capturedAt = snap.capturedAt;
      this.effectsUndoStacks.set(projectID, stack);
      this.effectsRedoStacks.delete(projectID);
      return;
    }
    stack.push(snap);
    const maxSteps = this.maxEffectsUndoStepsForProject(this.projectByID(projectID));
    while (stack.length > maxSteps) stack.shift();
    this.effectsUndoStacks.set(projectID, stack);
    this.effectsRedoStacks.delete(projectID);
    this.pruneInactiveProjectHistory(projectID);
  }

  private recordEffectsMutation(
    projectID: string,
    actionName: string,
    actionLabel: string,
    mutate: (proj: Project) => void,
    coalesceKey?: string
  ): boolean {
    if (this.locked) return false;
    const proj = this.projectByID(projectID);
    if (!proj) return false;

    // Fast path: when continuous slider coalescing already hits the active undo top, skip full-project clone/stringify (BUG-045)
    // while still detecting drag-back to the pre-drag layer/override state to pop ghost undo steps (BUG-027).
    if (coalesceKey) {
      const stack = this.effectsUndoStacks.get(projectID);
      const top = stack && stack.length > 0 ? stack[stack.length - 1] : undefined;
      const now = performance.now();
      if (top && top.coalesceKey === coalesceKey && now >= top.capturedAt && now - top.capturedAt < 650) {
        mutate(proj);
        let revertedToTop = false;
        if (coalesceKey.startsWith('updateLayer:')) {
          const lid = coalesceKey.split(':')[1];
          const curLayer = proj.effects.layers.find((l) => l.id === lid);
          const prevLayer = top.effects.layers.find((l) => l.id === lid);
          revertedToTop =
            curLayer !== undefined &&
            prevLayer !== undefined &&
            JSON.stringify(curLayer) === JSON.stringify(prevLayer);
        } else if (coalesceKey.startsWith('override:')) {
          const parts = coalesceKey.split(':');
          const vid = parts[1];
          const lid = parts[2];
          const curItem = proj.effects.items.find((i) => i.id === vid);
          const prevItem = top.effects.items.find((i) => i.id === vid);
          revertedToTop =
            JSON.stringify(curItem?.layerOverrides?.[lid] ?? null) ===
            JSON.stringify(prevItem?.layerOverrides?.[lid] ?? null);
        }
        if (revertedToTop) {
          stack!.pop();
          this.effectsUndoStacks.set(projectID, stack!);
          this.persist();
          return false;
        }
        top.capturedAt = now;
        proj.updatedAt = Date.now();
        this.effectsRedoStacks.delete(projectID);
        this.persist();
        if (actionLabel) this.message = actionLabel;
        return true;
      }
    }

    const before = this.captureEffectsSnapshot(proj, actionName, coalesceKey);
    mutate(proj);
    const changed = JSON.stringify(before.effects) !== JSON.stringify(proj.effects);
    if (changed) {
      proj.updatedAt = Date.now();
      this.pushEffectsUndoSnapshot(projectID, before);
      this.persist();
      if (actionLabel) this.message = actionLabel;
    }
    return changed;
  }

  undoEffects(): StudioStateSnapshot {
    const proj = this.project;
    if (!proj || this.locked) return this.emitState();
    const stack = this.effectsUndoStacks.get(proj.id) ?? [];
    const previous = stack[stack.length - 1];
    if (!previous) return this.emitState();
    stack.pop();
    this.effectsUndoStacks.set(proj.id, stack);

    const maxSteps = this.maxEffectsUndoStepsForProject(proj);
    const redo = this.effectsRedoStacks.get(proj.id) ?? [];
    redo.push(this.captureEffectsSnapshot(proj, previous.actionName));
    while (redo.length > maxSteps) redo.shift();
    this.effectsRedoStacks.set(proj.id, redo);

    proj.effects = structuredClone(previous.effects);
    proj.updatedAt = Date.now();
    this.bumpMediaPathRevision();
    this.persist();
    this.issue = '';
    this.message = previous.actionName
      ? `已撤销特效台「${previous.actionName}」。`
      : '已撤销上一步特效台操作。';
    return this.emitState();
  }

  redoEffects(): StudioStateSnapshot {
    const proj = this.project;
    if (!proj || this.locked) return this.emitState();
    const redo = this.effectsRedoStacks.get(proj.id) ?? [];
    const next = redo[redo.length - 1];
    if (!next) return this.emitState();
    redo.pop();
    this.effectsRedoStacks.set(proj.id, redo);

    const maxSteps = this.maxEffectsUndoStepsForProject(proj);
    const undo = this.effectsUndoStacks.get(proj.id) ?? [];
    undo.push(this.captureEffectsSnapshot(proj, next.actionName));
    while (undo.length > maxSteps) undo.shift();
    this.effectsUndoStacks.set(proj.id, undo);

    proj.effects = structuredClone(next.effects);
    proj.updatedAt = Date.now();
    this.bumpMediaPathRevision();
    this.persist();
    this.issue = '';
    this.message = next.actionName
      ? `已重做特效台「${next.actionName}」。`
      : '已重做特效台操作。';
    return this.emitState();
  }

  // ==========================================================================
  // Project Lifecycle
  // ==========================================================================

  selectProject(index: number): StudioStateSnapshot {
    if (
      !this.canSwitchProjects ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= this.library.projects.length
    ) {
      return this.emitState();
    }
    this.library.current = index;
    const activeProj = this.library.projects[index];
    if (activeProj) {
      this.pruneInactiveProjectHistory(activeProj.id);
    }
    this.message = '';
    this.persist();
    return this.emitState();
  }

  selectProjectByID(id: string): StudioStateSnapshot {
    const idx = this.library.projects.findIndex((p) => p.id === id);
    if (idx >= 0) return this.selectProject(idx);
    return this.emitState();
  }

  createProject(name: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (this.importingProjectID != null) {
      this.issue = '当前正在导入视频素材，请等待导入完成后再新建项目。';
      return this.emitState();
    }
    if (this.pendingImportConflict != null) {
      this.issue = '请先处理当前的同名素材导入冲突，再新建项目。';
      return this.emitState();
    }
    const rawName = typeof name === 'string' ? name.trim() : '';
    const desired = Array.from(rawName).slice(0, 120).join('').trim() || DEFAULT_PROJECT_NAME;
    const uniqueName = this.deduplicateProjectNameSafe(desired);
    const created = createDefaultProject(uniqueName);
    this.library.projects.push(created);
    this.library.current = this.library.projects.length - 1;
    this.pruneInactiveProjectHistory(created.id);
    this.persist();
    this.message = `已创建项目「${uniqueName}」。`;
    return this.emitState();
  }

  renameProject(
    id: string,
    name: string,
    options?: { renameExportFolder?: boolean }
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const clean = Array.from(typeof name === 'string' ? name.trim() : '').slice(0, 120).join('').trim();
    const proj = this.projectByID(id);
    if (!clean || !proj) return this.emitState();
    if (this.importingProjectID === proj.id) {
      this.issue = '当前项目正在导入视频素材，请等待导入完成后再重命名。';
      return this.emitState();
    }
    if (clean === proj.name) return this.emitState();

    const existingNames = this.library.projects.map((p) => p.name);
    if (isProjectNameTaken(clean, existingNames, proj.name)) {
      this.issue = `已存在同名项目「${clean}」，请换一个项目名称。`;
      return this.emitState();
    }
    const targetFolderKey = this.getProjectExportFolderKey(clean);
    const folderConflict = this.library.projects.find(
      (p) =>
        p.id !== proj.id &&
        this.getProjectExportFolderKey(p.name) === targetFolderKey
    );
    if (folderConflict) {
      this.issue = `新名称对应的导出文件夹名与项目「${folderConflict.name}」冲突，请换一个名称。`;
      return this.emitState();
    }

    const oldName = proj.name;
    const shouldRenameFolder = options?.renameExportFolder ?? true;
    const oldDir = this.getProjectExportDir(proj);
    const newDir = this.getProjectExportDir({ name: clean });
    let folderNotice = '';

    if (shouldRenameFolder && oldDir !== newDir && fs.existsSync(oldDir)) {
      const sameEntry = fs.existsSync(newDir) && isCaseOnlySameEntry(oldDir, newDir);
      if (this.isProjectQueued(proj.id)) {
        folderNotice = '（该项目有后台任务进行中，本地导出文件夹暂未移动）';
      } else if (fs.existsSync(newDir) && !sameEntry) {
        folderNotice = '（目标导出文件夹已存在，保留原文件夹未覆盖）';
      } else {
        try {
          const stdOld = fs.realpathSync(oldDir);
          renameWithCaseSupport(oldDir, newDir);
          const stdNew = fs.realpathSync(newDir);
          const moves: Array<[string, string]> = [
            [oldDir, newDir],
            [stdOld, stdNew]
          ];
          if (rewriteLibraryPaths(this.library, moves)) {
            this.invalidateAllUndoStacksForPathMove();
            this.bumpMediaPathRevision();
          }
          if (this.lastExportTarget) {
            const p = this.lastExportTarget.path;
            for (const [from, to] of moves) {
              const cleanFrom = from.replace(/[/\\]+$/, '');
              const cleanTo = to.replace(/[/\\]+$/, '');
              if (p === cleanFrom) {
                this.lastExportTarget.path = cleanTo;
                break;
              }
              if (p.startsWith(cleanFrom + path.sep) || p.startsWith(cleanFrom + '/')) {
                this.lastExportTarget.path = cleanTo + p.slice(cleanFrom.length);
                break;
              }
            }
          }
          folderNotice = '，并同步更新了本地导出文件夹';
        } catch (err) {
          folderNotice = `（本地导出文件夹重命名失败：${err instanceof Error ? err.message : String(err)}）`;
        }
      }
    }

    proj.name = clean;
    for (const job of this.taskQueue) {
      if (job.projectID === proj.id) {
        job.projectName = clean;
      }
    }
    proj.updatedAt = Date.now();
    this.issue = '';
    this.message = `已将项目「${oldName}」重命名为「${clean}」${folderNotice}。`;
    this.diskCache.clear();
    this.persist(true);
    return this.emitState();
  }

  deleteProject(id: string): StudioStateSnapshot {
    if (
      !this.canSwitchProjects ||
      this.isProjectQueued(id) ||
      this.importingProjectID === id ||
      this.activeAuxiliaryProjectIDs.has(id)
    ) {
      return this.emitState();
    }
    const idx = this.library.projects.findIndex((p) => p.id === id);
    if (idx < 0) return this.emitState();
    const deletedProj = this.library.projects[idx];
    this.undoStacks.delete(id);
    this.redoStacks.delete(id);
    this.stitchUndoStacks.delete(id);
    this.stitchRedoStacks.delete(id);
    this.effectsUndoStacks.delete(id);
    this.effectsRedoStacks.delete(id);
    // Clear stale lastExportTarget if it pointed inside the deleted project's exports (BUG-037)
    if (this.lastExportTarget && deletedProj) {
      const targetPath = this.lastExportTarget.path;
      const projDir = this.getProjectExportDir(deletedProj);
      if (
        isPathUnderRoot(targetPath, projDir) ||
        deletedProj.exports.some((e) => e.path === targetPath)
      ) {
        this.lastExportTarget = null;
      }
    }
    if (this.library.projects.length === 1) {
      this.library.projects = [createDefaultProject(DEFAULT_PROJECT_NAME)];
      this.library.current = 0;
    } else {
      this.library.projects.splice(idx, 1);
      if (this.library.current >= this.library.projects.length) {
        this.library.current = this.library.projects.length - 1;
      } else if (idx < this.library.current) {
        this.library.current = Math.max(0, this.library.current - 1);
      }
    }
    // Synchronously flush project deletion so crash/quit right after delete cannot resurrect deleted project (BUG-037)
    this.bumpMediaPathRevision();
    this.persist(true);
    return this.emitState();
  }

  updateProjectMeta(
    projectID: string,
    patch: { pinned?: boolean; archived?: boolean }
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.projectByID(projectID);
    if (!proj) return this.emitState();
    let changed = false;
    const notices: string[] = [];
    if (patch.archived !== undefined) {
      const nextArchived = Boolean(patch.archived);
      if (Boolean(proj.archived) !== nextArchived) {
        proj.archived = nextArchived;
        changed = true;
        if (nextArchived && proj.pinned) {
          proj.pinned = false;
        }
        notices.push(nextArchived ? `已归档项目「${proj.name}」` : `已从归档恢复「${proj.name}」`);
      }
    }
    if (patch.pinned !== undefined && !proj.archived) {
      const nextPinned = Boolean(patch.pinned);
      if (Boolean(proj.pinned) !== nextPinned) {
        proj.pinned = nextPinned;
        changed = true;
        notices.push(nextPinned ? `已置顶项目「${proj.name}」` : `已取消置顶「${proj.name}」`);
      }
    }
    if (changed) {
      if (notices.length > 0) this.message = `${notices.join('，')}。`;
      this.persist();
    }
    return this.emitState();
  }

  removeExportRecord(projectID: string, exportID: string): StudioStateSnapshot {
    return this.removeExportRecords(projectID, [exportID]);
  }

  removeExportRecords(projectID: string, exportIDs: string[]): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.projectByID(projectID);
    if (!proj || exportIDs.length === 0) return this.emitState();
    const idSet = new Set(exportIDs);
    const before = proj.exports.length;
    proj.exports = proj.exports.filter((e) => !idSet.has(e.id));
    const removed = before - proj.exports.length;
    if (removed > 0) {
      proj.updatedAt = Date.now();
      this.message = `已移除 ${removed} 条导出记录（本地磁盘文件保留）。`;
      this.persist();
    }
    return this.emitState();
  }

  setExportRecordsReviewStatus(
    projectID: string,
    exportIDs: string[],
    reviewStatus: ExportReviewStatus
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.projectByID(projectID);
    if (!proj || exportIDs.length === 0) return this.emitState();
    const normalized = normalizeExportReviewStatus(reviewStatus);
    const idSet = new Set(exportIDs);
    let updated = 0;
    for (const rec of proj.exports) {
      if (idSet.has(rec.id)) {
        if (normalizeExportReviewStatus(rec.reviewStatus) !== normalized) {
          rec.reviewStatus = normalized;
          updated += 1;
        }
      }
    }
    if (updated > 0) {
      this.message = `已将 ${updated} 条成片标记为「${EXPORT_REVIEW_META[normalized].label}」。`;
      this.persist();
    }
    return this.emitState();
  }

  cleanMissingExportRecords(projectID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.projectByID(projectID);
    if (!proj) return this.emitState();
    for (const rec of proj.exports) {
      this.diskCache.invalidate(rec.path);
    }
    const before = proj.exports.length;
    proj.exports = proj.exports.filter((e) => Boolean(e.path) && fs.existsSync(e.path));
    const removed = before - proj.exports.length;
    if (removed > 0) {
      proj.updatedAt = Date.now();
      this.message = `已清理「${proj.name}」的 ${removed} 条磁盘失效记录。`;
      this.persist();
    } else {
      this.message = `「${proj.name}」的全部成品文件均正常存在。`;
    }
    return this.emitState();
  }

  async retryProject(id: string): Promise<StudioStateSnapshot> {
    if (!this.canSwitchProjects || this.isProjectAnalyzing(id)) return this.emitState();
    const idx = this.library.projects.findIndex((p) => p.id === id);
    if (idx < 0) return this.emitState();
    this.selectProject(idx);
    const proj = this.project;
    if (proj.lastFailedStage === '导出成片' && proj.clips.length > 0) {
      return await this.exportSingle(null);
    }
    const pendingOrErrored = proj.sources
      .filter((s) => s.highlights == null || s.error != null)
      .map((s) => s.id);
    const targetIDs =
      pendingOrErrored.length > 0 ? pendingOrErrored : proj.sources.map((s) => s.id);
    if (targetIDs.length === 0) {
      this.issue = '当前项目还没有导入素材。';
      return this.emitState();
    }
    for (const s of proj.sources) {
      if (targetIDs.includes(s.id)) s.error = null;
    }
    proj.lastError = null;
    proj.lastFailedStage = null;
    this.persist();
    return this.enqueueAnalyze({
      checkedIDs: targetIDs,
      includeAnalyzed: pendingOrErrored.length === 0,
      keepTranscript: true
    });
  }

  // ==========================================================================
  // Sources Import, Conflict Resolution, Episode Redetect & Relink
  // ==========================================================================

  private expandVideoPaths(paths: string[]): string[] {
    if (!Array.isArray(paths)) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    const visitedDirs = new Set<string>();
    const MAX_WALK_DEPTH = 16;
    const walk = (p: string, depth: number) => {
      if (out.length >= 500 || depth > MAX_WALK_DEPTH) return;
      if (typeof p !== 'string' || !p.trim() || p.includes('\0') || isUncPath(p)) return;
      let lst: fs.Stats;
      try {
        lst = fs.lstatSync(p);
      } catch {
        return;
      }
      if (lst.isSymbolicLink()) return;
      if (lst.isDirectory()) {
        let realDir: string;
        try {
          realDir = fs.realpathSync(p);
        } catch {
          return;
        }
        const dirKey = normalizePathForCompare(realDir);
        if (visitedDirs.has(dirKey)) return;
        visitedDirs.add(dirKey);
        let entries: fs.Dirent[];
        try {
          entries = fs
            .readdirSync(p, { withFileTypes: true })
            .filter((e) => !e.name.startsWith('.') && !e.isSymbolicLink())
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        } catch {
          return;
        }
        for (const e of entries) walk(path.join(p, e.name), depth + 1);
      } else if (lst.isFile()) {
        const ext = path.extname(p).slice(1).toLowerCase();
        if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) return;
        let std: string;
        try {
          std = fs.realpathSync(p);
        } catch {
          return;
        }
        if (isSensitiveAppMetadataFile(std)) return;
        const fileKey = normalizePathForCompare(std);
        if (!seen.has(fileKey)) {
          seen.add(fileKey);
          out.push(std);
        }
      }
    };
    for (const p of paths) {
      if (!this.isAuthorizedInputPath(p, { allowDirectory: true })) continue;
      walk(p, 0);
    }
    return out;
  }

  async addSources(paths: string[]): Promise<StudioStateSnapshot> {
    if (!this.canSwitchProjects) return this.emitState();
    const expanded = this.expandVideoPaths(paths).sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
    if (expanded.length === 0) return this.emitState();

    const targetProject = this.project;
    const wasEmptyProject = targetProject.sources.length === 0;
    const wasDefaultProjectName = isDefaultProjectName(targetProject.name);
    const droppedDirs = paths.filter((p) => {
      try {
        return fs.existsSync(p) && fs.statSync(p).isDirectory();
      } catch {
        return false;
      }
    });
    this.importingProjectID = targetProject.id;
    this.importPhase = `准备导入 ${expanded.length} 份素材…`;
    this.message = '';
    this.emitState();

    try {
      const inspectedItems: Source[] = [];
      const failedImports: string[] = [];
      for (let i = 0; i < expanded.length; i++) {
        const filePath = expanded[i];
        this.importPhase = `正在读取片源 (${i + 1}/${expanded.length})：${pathBasename(filePath)}`;
        this.queueRunner.reportAuxiliaryProgress(this.importPhase);
        try {
          const info = await inspectVideo(filePath);
          const hash = computeFastHash(filePath);
          const parsedEp = EpisodeParser.parse(pathStem(filePath));
          inspectedItems.push({
            id: makeUUID(),
            path: filePath,
            hash,
            duration: info.duration,
            width: info.width,
            height: info.height,
            tracks: info.tracks,
            audio: info.audio ?? null,
            episode: parsedEp ?? 1,
            forcedLanguage: '',
            segments: [],
            languages: [],
            through: 0,
            proposed: null,
            visualThrough: 0,
            reviewed: [],
            highlights: null,
            error: null,
            voiceCost: 0,
            bailianTask: null,
            aiCost: 0,
            inputTokens: 0,
            outputTokens: 0,
            analysisRevision: 0,
            displaySuffix: ''
          });
        } catch {
          failedImports.push(pathBasename(filePath));
        }
      }

      let added = 0;
      let duplicates = 0;
      let relinked = 0;
      let clearedErrors = 0;
      let reusedCrossProject = 0;
      const conflictItems: ImportConflictItem[] = [];

      // Build O(1) lookup maps once before iterating inspectedItems to avoid O(N^2) sync fs.realpathSync storm (BUG-050)
      const safeRealPathFast = (fp: string): string => {
        try {
          return fs.realpathSync(fp);
        } catch {
          return fp;
        }
      };
      const sourceByPath = new Map<string, Source>();
      const sourceByHash = new Map<string, Source>();
      const sourceByNormStem = new Map<string, Source>();
      let runningMaxEp = 0;
      for (const s of targetProject.sources) {
        sourceByPath.set(safeRealPathFast(s.path), s);
        if (s.hash && !sourceByHash.has(s.hash)) sourceByHash.set(s.hash, s);
        const normS = SourceLanguageHelper.normalizedStem(pathStem(s.path));
        if (normS && !sourceByNormStem.has(normS)) sourceByNormStem.set(normS, s);
        if (s.episode > runningMaxEp) runningMaxEp = s.episode;
      }

      const crossProjectAnalyzed = new Map<string, Source>();
      for (const p of this.library.projects) {
        for (const s of p.sources) {
          if (s.hash && !s.forcedLanguage && s.highlights != null) {
            const key = `${s.hash}|${s.audio ?? 'null'}`;
            if (!crossProjectAnalyzed.has(key)) crossProjectAnalyzed.set(key, s);
          }
        }
      }

      for (const rawItem of inspectedItems) {
        const item = { ...rawItem };
        const stdItemPath = safeRealPathFast(item.path);

        // Step 1: Same disk path (O(1))
        const samePathSrc = sourceByPath.get(stdItemPath);
        if (samePathSrc) {
          if (samePathSrc.hash === item.hash) {
            if (samePathSrc.error) {
              samePathSrc.error = null;
              clearedErrors += 1;
            }
            duplicates += 1;
            continue;
          }
          conflictItems.push({
            id: makeUUID(),
            existingSourceID: samePathSrc.id,
            existingName: SourceLanguageHelper.sourceDisplayName(samePathSrc),
            existingPath: samePathSrc.path,
            existingEpisode: samePathSrc.episode,
            existingDuration: samePathSrc.duration,
            existingWidth: samePathSrc.width,
            existingHeight: samePathSrc.height,
            existingAnalyzed: samePathSrc.highlights != null,
            isSameDiskPath: true,
            canPreserveAnalysis:
              samePathSrc.highlights != null && Math.abs(item.duration - samePathSrc.duration) <= 0.5,
            incomingSource: { ...item, episode: samePathSrc.episode },
            action: '覆盖原集',
            preserveAnalysis: false
          });
          continue;
        }

        // Step 2: Different path, identical content hash (O(1))
        const sameHashSrc = item.hash ? sourceByHash.get(item.hash) : undefined;
        if (sameHashSrc) {
          duplicates += 1;
          if (!fs.existsSync(sameHashSrc.path)) {
            sameHashSrc.path = item.path;
            sameHashSrc.error = null;
            sourceByPath.set(stdItemPath, sameHashSrc);
            relinked += 1;
          }
          continue;
        }

        // Step 3: Different path, same normalized filename stem, different hash (O(1))
        const incomingNormStem = SourceLanguageHelper.normalizedStem(pathStem(item.path));
        const sameStemSrc = incomingNormStem ? sourceByNormStem.get(incomingNormStem) : undefined;
        if (sameStemSrc) {
          conflictItems.push({
            id: makeUUID(),
            existingSourceID: sameStemSrc.id,
            existingName: SourceLanguageHelper.sourceDisplayName(sameStemSrc),
            existingPath: sameStemSrc.path,
            existingEpisode: sameStemSrc.episode,
            existingDuration: sameStemSrc.duration,
            existingWidth: sameStemSrc.width,
            existingHeight: sameStemSrc.height,
            existingAnalyzed: sameStemSrc.highlights != null,
            isSameDiskPath: false,
            canPreserveAnalysis:
              sameStemSrc.highlights != null && Math.abs(item.duration - sameStemSrc.duration) <= 0.5,
            incomingSource: { ...item, episode: sameStemSrc.episode },
            action: '覆盖原集',
            preserveAnalysis: false
          });
          continue;
        }

        // Step 4: Brand new episode
        const parsedEp = EpisodeParser.parse(pathStem(item.path));
        item.episode = parsedEp ?? runningMaxEp + 1;
        if (item.episode > runningMaxEp) runningMaxEp = item.episode;

        const cached = crossProjectAnalyzed.get(`${item.hash}|${item.audio ?? 'null'}`);
        if (cached) {
          item.through = cached.through;
          item.segments = structuredClone(cached.segments);
          item.languages = [...cached.languages];
          item.visualThrough = cached.visualThrough;
          item.reviewed = structuredClone(cached.reviewed);
          item.highlights = (cached.highlights ?? []).map((c) => ({
            ...c,
            pick: { ...c.pick },
            id: makeUUID(),
            source: item.id
          }));
          reusedCrossProject += 1;
        }

        targetProject.sources.push(item);
        sourceByPath.set(stdItemPath, item);
        if (item.hash && !sourceByHash.has(item.hash)) sourceByHash.set(item.hash, item);
        if (incomingNormStem && !sourceByNormStem.has(incomingNormStem)) {
          sourceByNormStem.set(incomingNormStem, item);
        }
        added += 1;
        await ensureThumbnailCached(item, Math.min(1, item.duration / 2), this.storageRoot).catch(
          () => {}
        );
      }

      let autoRenamedTo: string | null = null;
      if (added > 0 && wasEmptyProject && wasDefaultProjectName) {
        const inferred = inferDramaNameFromPaths({
          droppedDirs,
          videoPaths: expanded
        });
        if (inferred) {
          const uniqueName = this.deduplicateProjectNameSafe(inferred, targetProject.name);
          if (uniqueName !== targetProject.name) {
            targetProject.name = uniqueName;
            autoRenamedTo = uniqueName;
          }
        }
      }

      if (added > 0 || relinked > 0 || clearedErrors > 0 || autoRenamedTo) {
        targetProject.updatedAt = Date.now();
        if (added > 0 || relinked > 0) this.bumpMediaPathRevision();
        this.persist();
      }

      if (failedImports.length > 0) {
        const sample = failedImports.slice(0, 3).join('、');
        this.issue = `以下 ${failedImports.length} 个视频文件无法解析，已自动跳过：${sample}${
          failedImports.length > 3 ? ' 等' : ''
        }。`;
      }

      if (conflictItems.length > 0) {
        this.pendingImportConflict = {
          id: makeUUID(),
          projectID: targetProject.id,
          projectName: targetProject.name,
          items: conflictItems,
          alreadyImportedCount: added,
          reusedUnchangedCount: duplicates
        };
      } else {
        const parts: string[] = [];
        if (added > 0) parts.push(`已导入 ${added} 集`);
        if (autoRenamedTo) parts.push(`已自动将项目命名为「${autoRenamedTo}」`);
        if (reusedCrossProject > 0) parts.push(`复用跨项目分析 ${reusedCrossProject} 集`);
        if (relinked > 0) parts.push(`自动重连 ${relinked} 集`);
        if (duplicates > 0) parts.push(`跳过重复 ${duplicates} 集`);
        if (parts.length > 0) this.message = parts.join('，') + '。';
      }
    } catch (err) {
      this.setIssueIfUnlocked(this.formatFriendlyMediaError(err));
    } finally {
      this.importingProjectID = null;
      this.importPhase = '';
      this.queueRunner.reportAuxiliaryProgress('', true);
    }
    return this.emitState();
  }

  async resolveImportConflicts(session: ImportConflictSession): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const serverSession = this.pendingImportConflict;
    if (
      !serverSession ||
      !session ||
      typeof session !== 'object' ||
      !Array.isArray(session.items) ||
      session.id !== serverSession.id ||
      session.projectID !== serverSession.projectID
    ) {
      this.issue = '导入冲突会话已失效或校验未通过，请重新导入。';
      return this.emitState();
    }
    const proj = this.projectByID(serverSession.projectID);
    if (!proj) {
      this.pendingImportConflict = null;
      return this.emitState();
    }
    if (
      this.isProjectAnalyzing(proj.id) ||
      this.isProjectDirecting(proj.id) ||
      this.isProjectTranslating(proj.id)
    ) {
      this.issue = '当前项目正在执行 AI 任务，请等待完成后再处理导入冲突。';
      return this.emitState();
    }
    this.pendingImportConflict = null;

    // Bind exclusively to server-owned incomingSource entries; only accept user action/preserveAnalysis decisions (QA-P0-01)
    const decisionByID = new Map<
      string,
      { action: '覆盖原集' | '两者共存' | '跳过'; preserveAnalysis: boolean }
    >();
    for (const rawItem of session.items) {
      if (!rawItem || typeof rawItem !== 'object' || typeof rawItem.id !== 'string') continue;
      const act =
        rawItem.action === '覆盖原集' || rawItem.action === '两者共存' || rawItem.action === '跳过'
          ? rawItem.action
          : '跳过';
      decisionByID.set(rawItem.id, {
        action: act,
        preserveAnalysis: Boolean(rawItem.preserveAnalysis)
      });
    }

    const trustedItems = serverSession.items.map((srvItem) => {
      const dec = decisionByID.get(srvItem.id);
      return {
        ...srvItem,
        action: dec ? dec.action : '跳过',
        preserveAnalysis: dec ? dec.preserveAnalysis && srvItem.canPreserveAnalysis : false
      };
    });

    let overwritten = 0;
    let preserved = 0;
    let coexisted = 0;
    let skipped = 0;
    let stitchNeedsRegenerate = false;

    this.recordTimelineMutation(proj.id, '', (target) => {
      for (const item of trustedItems) {
        if (item.action === '跳过') {
          skipped += 1;
          continue;
        }
        const incPath = item.incomingSource?.path;
        if (
          !incPath ||
          typeof incPath !== 'string' ||
          isUncPath(incPath) ||
          isSymlinkPath(incPath) ||
          isSensitiveAppMetadataFile(incPath) ||
          !this.isAuthorizedInputPath(incPath)
        ) {
          skipped += 1;
          continue;
        }

        const existingIdx = target.sources.findIndex((s) => s.id === item.existingSourceID);
        if (item.action === '覆盖原集' && existingIdx >= 0) {
          const old = target.sources[existingIdx];
          const inc = item.incomingSource;
          if (item.preserveAnalysis && item.canPreserveAnalysis) {
            const dur = inc.duration;
            old.path = inc.path;
            old.hash = inc.hash;
            old.duration = dur;
            old.width = inc.width;
            old.height = inc.height;
            old.tracks = inc.tracks;
            old.audio = inc.audio ?? null;
            old.error = null;
            old.through = Math.min(old.through, dur);
            old.visualThrough = Math.min(old.visualThrough, dur);
            old.segments = old.segments
              .filter((d) => d.start < dur)
              .map((d) => ({ ...d, end: Math.min(d.end, dur) }));
            if (old.highlights) {
              old.highlights = old.highlights
                .filter((c) => c.pick.start < dur - 0.1)
                .map((c) => ({
                  ...c,
                  audio: old.audio,
                  pick: { ...c.pick, end: Math.min(c.pick.end, dur) }
                }));
            }
            const clampClipsForSource = (list: Clip[]): Clip[] =>
              list
                .filter((c) => c.source !== old.id || c.pick.start < dur - 0.1)
                .map((c) =>
                  c.source === old.id
                    ? {
                        ...c,
                        audio: old.audio,
                        pick: { ...c.pick, end: Math.min(c.pick.end, dur) }
                      }
                    : c
                );
            target.clips = clampClipsForSource(target.clips);
            for (const cand of target.montageCandidates) {
              cand.clips = clampClipsForSource(cand.clips);
            }
            target.montageCandidates = target.montageCandidates.filter((c) => c.clips.length > 0);
            if (
              target.activeCandidateID &&
              !target.montageCandidates.some((c) => c.id === target.activeCandidateID)
            ) {
              target.activeCandidateID = target.montageCandidates[0]?.id ?? null;
            }
            const syncStitchItemRef = (sit: StitchItem) => {
              if (sit.payload.kind !== 'montage') return;
              for (const ref of sit.payload.sourceRefs) {
                if (ref.id === old.id) {
                  ref.path = inc.path;
                  ref.hash = inc.hash;
                  ref.duration = dur;
                  ref.width = inc.width;
                  ref.height = inc.height;
                }
              }
              // Clamp montage clips referencing the overwritten shorter source to prevent out-of-range stitch export (BUG-023)
              sit.payload.clips = clampClipsForSource(sit.payload.clips);
            };
            for (const slot of target.stitch.slots) {
              for (const sit of slot.items) syncStitchItemRef(sit);
              slot.items = slot.items.filter(
                (sit) => sit.payload.kind !== 'montage' || sit.payload.clips.length > 0
              );
            }
            for (const combo of target.stitch.combinations) {
              for (const seg of combo.segments) syncStitchItemRef(seg.item);
            }
            target.stitch.combinations = target.stitch.combinations.filter((combo) =>
              combo.segments.every(
                (seg) => seg.item.payload.kind !== 'montage' || seg.item.payload.clips.length > 0
              )
            );
            preserved += 1;
          } else {
            old.path = inc.path;
            old.hash = inc.hash;
            old.duration = inc.duration;
            old.width = inc.width;
            old.height = inc.height;
            old.tracks = inc.tracks;
            old.audio = inc.audio ?? null;
            old.segments = [];
            old.languages = [];
            old.through = 0;
            old.proposed = null;
            old.visualThrough = 0;
            old.reviewed = [];
            old.highlights = null;
            old.error = null;
            old.bailianTask = null;
            old.analysisRevision += 1;
            target.clips = target.clips.filter((c) => c.source !== old.id);
            for (const cand of target.montageCandidates) {
              cand.clips = cand.clips.filter((c) => c.source !== old.id);
            }
            target.montageCandidates = target.montageCandidates.filter((c) => c.clips.length > 0);
            if (
              target.activeCandidateID &&
              !target.montageCandidates.some((c) => c.id === target.activeCandidateID)
            ) {
              target.activeCandidateID = target.montageCandidates[0]?.id ?? null;
            }
            target.lastCandidateSourceIDs = target.lastCandidateSourceIDs.filter(
              (sid) => sid !== old.id
            );
            target.versions = target.versions
              .map((v) => ({ ...v, clips: v.clips.filter((c) => c.source !== old.id) }))
              .filter((v) => v.clips.length > 0);
            for (const slot of target.stitch.slots) {
              const beforeLen = slot.items.length;
              slot.items = slot.items.filter((sit) => {
                if (sit.payload.kind !== 'montage') return true;
                const remaining = sit.payload.clips.filter((c) => c.source !== old.id);
                if (remaining.length !== sit.payload.clips.length) {
                  stitchNeedsRegenerate = true;
                  sit.payload.clips = remaining;
                  sit.payload.sourceRefs = sit.payload.sourceRefs.filter((r) => r.id !== old.id);
                }
                return remaining.length > 0;
              });
              if (slot.items.length !== beforeLen) stitchNeedsRegenerate = true;
            }
            overwritten += 1;
          }
          continue;
        }

        if (item.action === '两者共存' && !item.isSameDiskPath) {
          const decorated = assignCoexistingDisplaySuffix(target.sources, item.incomingSource);
          target.sources.push(decorated);
          coexisted += 1;
        }
      }
      if (stitchNeedsRegenerate) {
        this.applyRegenerateStitch(target);
      }
    });

    if (overwritten > 0 || preserved > 0) {
      // Source metadata/timestamps changed in place; clear stale timeline AND stitch undo/redo snapshots (BUG-023)
      this.undoStacks.delete(proj.id);
      this.redoStacks.delete(proj.id);
      this.stitchUndoStacks.delete(proj.id);
      this.stitchRedoStacks.delete(proj.id);
    }
    if (overwritten > 0 || preserved > 0 || coexisted > 0) {
      proj.updatedAt = Date.now();
      this.bumpMediaPathRevision();
      this.persist();
    }

    for (const s of proj.sources) {
      await ensureThumbnailCached(s, Math.min(1, s.duration / 2), this.storageRoot).catch(() => {});
    }

    const parts: string[] = [];
    if (overwritten > 0) parts.push(`覆盖 ${overwritten} 集`);
    if (preserved > 0) parts.push(`保留分析更新 ${preserved} 集`);
    if (coexisted > 0) parts.push(`共存导入 ${coexisted} 集`);
    if (skipped > 0) parts.push(`跳过 ${skipped} 集`);
    this.message = parts.length > 0 ? `导入冲突已处理：${parts.join('，')}。` : '已处理导入冲突。';
    return this.emitState();
  }

  cancelImportConflicts(): StudioStateSnapshot {
    this.pendingImportConflict = null;
    this.message = '已跳过同名变更剧集。';
    return this.emitState();
  }

  updateSource(
    sourceID: string,
    patch: Partial<{ episode: number; audio: number | null; forcedLanguage: string }>,
    invalidate = false
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const src = proj.sources.find((s) => s.id === sourceID);
    if (!src) return this.emitState();
    let normalizedAudio: number | null | undefined = undefined;
    if (patch.audio !== undefined) {
      if (patch.audio === null) {
        normalizedAudio = null;
      } else if (typeof patch.audio === 'number' && Number.isInteger(patch.audio) && patch.audio >= 0 && patch.audio < 64) {
        normalizedAudio = patch.audio;
      }
    }
    const normalizedLang =
      patch.forcedLanguage !== undefined
        ? safeTrimmedString(patch.forcedLanguage, 32)
        : undefined;
    const audioChanged = normalizedAudio !== undefined && normalizedAudio !== src.audio;
    const langChanged = normalizedLang !== undefined && normalizedLang !== src.forcedLanguage;
    if (
      (invalidate || audioChanged || langChanged) &&
      (this.isProjectAnalyzing(proj.id) ||
        this.isProjectDirecting(proj.id) ||
        this.isProjectTranslating(proj.id))
    ) {
      this.issue = '当前项目正在执行 AI 任务，请等待完成后再修改音轨或语言设置。';
      return this.emitState();
    }
    if (patch.episode !== undefined) {
      src.episode = Math.round(safeFiniteNumber(patch.episode, src.episode, 1, 9999));
    }
    if (normalizedAudio !== undefined) {
      src.audio = normalizedAudio;
      if (src.highlights) {
        for (const h of src.highlights) h.audio = normalizedAudio;
      }
      for (const c of proj.clips) {
        if (c.source === src.id) c.audio = normalizedAudio;
      }
      for (const cand of proj.montageCandidates) {
        for (const c of cand.clips) {
          if (c.source === src.id) c.audio = normalizedAudio;
        }
      }
      // Keep montage-linked stitch slot & combination clip audio tracks in sync (BUG-023)
      const syncStitchAudio = (sit: StitchItem) => {
        if (sit.payload.kind !== 'montage') return;
        for (const c of sit.payload.clips) {
          if (c.source === src.id) c.audio = normalizedAudio;
        }
      };
      for (const slot of proj.stitch.slots) {
        for (const sit of slot.items) syncStitchAudio(sit);
      }
      for (const combo of proj.stitch.combinations) {
        for (const seg of combo.segments) syncStitchAudio(seg.item);
      }
      if (audioChanged) {
        // Clear stale audio track snapshots in undo/redo stacks (BUG-023)
        this.undoStacks.delete(proj.id);
        this.redoStacks.delete(proj.id);
        this.stitchUndoStacks.delete(proj.id);
        this.stitchRedoStacks.delete(proj.id);
      }
    }
    if (normalizedLang !== undefined) src.forcedLanguage = normalizedLang;
    if (invalidate) {
      src.segments = [];
      src.languages = [];
      src.through = 0;
      src.proposed = null;
      src.visualThrough = 0;
      src.reviewed = [];
      src.highlights = null;
      src.error = null;
      src.bailianTask = null;
      src.analysisRevision += 1;
    }
    proj.updatedAt = Date.now();
    this.persist();
    return this.emitState();
  }

  async relocateSource(sourceID: string): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const src = this.project.sources.find((s) => s.id === sourceID);
    if (!src) return this.emitState();
    const expectedHash = src.hash;
    const chosen = await this.pickFilesOrFolders({
      title: `重新定位原片：${pathBasename(src.path)}`,
      multiple: false,
      directories: false,
      filters: [{ name: '视频文件', extensions: ['mp4', 'mov', 'm4v', 'webm'] }]
    });
    if (chosen.length === 0) return this.emitState();
    const candidate = chosen[0];
    if (!matchesFileHash(candidate, expectedHash)) {
      this.issue = '所选文件与原片内容不同，请选择同一个视频文件。';
      return this.emitState();
    }
    const liveProj = this.projectByID(projectID);
    const liveSrc = liveProj?.sources.find((s) => s.id === sourceID);
    if (!liveProj || !liveSrc) return this.emitState();
    liveSrc.path = candidate;
    liveSrc.error = null;
    const syncRefPath = (sit: StitchItem) => {
      if (sit.payload.kind !== 'montage') return;
      for (const ref of sit.payload.sourceRefs) {
        if (ref.id === liveSrc.id) ref.path = candidate;
      }
    };
    for (const slot of liveProj.stitch.slots) {
      for (const sit of slot.items) syncRefPath(sit);
    }
    for (const combo of liveProj.stitch.combinations) {
      for (const seg of combo.segments) syncRefPath(seg.item);
    }
    liveProj.lastError = null;
    liveProj.lastFailedStage = null;
    liveProj.updatedAt = Date.now();
    this.invalidateAllUndoStacksForPathMove();
    this.bumpMediaPathRevision();
    this.persist();
    this.message = '已重新连接原片。';
    return this.emitState();
  }

  removeSource(sourceID: string): StudioStateSnapshot {
    return this.removeSources([sourceID]);
  }

  removeSources(sourceIDs: string[]): StudioStateSnapshot {
    const proj = this.project;
    if (!proj || this.locked || sourceIDs.length === 0) return this.emitState();
    if (this.importingProjectID === proj.id) {
      this.issue = '当前项目正在导入视频素材，请等待导入完成后再移除剧集。';
      return this.emitState();
    }
    if (
      this.isProjectAnalyzing(proj.id) ||
      this.isProjectDirecting(proj.id) ||
      this.isProjectTranslating(proj.id)
    ) {
      this.issue = '当前项目正在执行 AI 任务，请等待完成后再移除剧集。';
      return this.emitState();
    }
    const idSet = new Set(sourceIDs);
    const removedEntries: RemovedSourceEntry[] = [];
    proj.sources.forEach((source, index) => {
      if (idSet.has(source.id)) {
        removedEntries.push({ index, source: structuredClone(source) });
      }
    });
    if (removedEntries.length === 0) return this.emitState();

    const before = this.captureTimelineSnapshot(proj);
    before.restoreSources = removedEntries;

    proj.sources = proj.sources.filter((s) => !idSet.has(s.id));
    proj.clips = proj.clips.filter((c) => !idSet.has(c.source));
    for (const cand of proj.montageCandidates) {
      cand.clips = cand.clips.filter((c) => !idSet.has(c.source));
    }
    proj.montageCandidates = proj.montageCandidates.filter((c) => c.clips.length > 0);
    if (
      proj.activeCandidateID &&
      !proj.montageCandidates.some((c) => c.id === proj.activeCandidateID)
    ) {
      proj.activeCandidateID = proj.montageCandidates[0]?.id ?? null;
    }
    proj.lastCandidateSourceIDs = proj.lastCandidateSourceIDs.filter((id) => !idSet.has(id));
    // Cascade-clean montage-linked stitch slots & combinations referencing removed sources (BUG-023)
    const stitchItemUsesDeletedSource = (sit: StitchItem): boolean =>
      sit.payload.kind === 'montage' &&
      (sit.payload.clips.some((c) => idSet.has(c.source)) ||
        sit.payload.sourceRefs.some((r) => idSet.has(r.id)));
    let stitchTouched = false;
    for (const slot of proj.stitch.slots) {
      const beforeLen = slot.items.length;
      slot.items = slot.items.filter((sit) => !stitchItemUsesDeletedSource(sit));
      if (slot.items.length !== beforeLen) stitchTouched = true;
    }
    const beforeComboLen = proj.stitch.combinations.length;
    proj.stitch.combinations = proj.stitch.combinations.filter(
      (combo) => !combo.segments.some((seg) => stitchItemUsesDeletedSource(seg.item))
    );
    if (proj.stitch.combinations.length !== beforeComboLen) stitchTouched = true;
    if (stitchTouched) {
      this.stitchUndoStacks.delete(proj.id);
      this.stitchRedoStacks.delete(proj.id);
    }
    proj.updatedAt = Date.now();

    this.pushUndoSnapshot(proj.id, before);
    this.bumpMediaPathRevision();
    this.persist();
    this.issue = '';
    this.message =
      removedEntries.length === 1
        ? `已从项目移除剧集（可用 ${this.undoShortcutLabel()} 撤销）。`
        : `已从项目移除 ${removedEntries.length} 集剧集（可用 ${this.undoShortcutLabel()} 撤销）。`;
    return this.emitState();
  }

  redetectEpisodes(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    let changed = 0;
    for (const s of this.project.sources) {
      const parsed = EpisodeParser.parse(pathStem(s.path));
      if (parsed != null && parsed !== s.episode) {
        s.episode = parsed;
        changed += 1;
      }
    }
    if (changed > 0) {
      this.project.updatedAt = Date.now();
      this.persist();
      this.message = `已按文件名重新识别更新 ${changed} 集编号。`;
    } else {
      this.message = '所有剧集编号已与文件名一致。';
    }
    return this.emitState();
  }

  // ==========================================================================
  // Montage Timeline, Candidates & Versions
  // ==========================================================================

  updateProject(
    patch: Partial<
      Pick<
        Project,
        | 'target'
        | 'budget'
        | 'focusStyle'
        | 'customFocusPrompt'
        | 'storyContext'
        | 'analysisVisionDetail'
        | 'translationTarget'
        | 'showTranslation'
        | 'preferredCutStyle'
        | 'candidateScope'
      >
    >
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    if (patch.target !== undefined) {
      proj.target = safeFiniteNumber(patch.target, proj.target, 5, 3600);
    }
    if (patch.budget !== undefined) {
      proj.budget = safeFiniteNumber(patch.budget, proj.budget, 0, 100000);
    }
    if (patch.focusStyle !== undefined) {
      proj.focusStyle = normalizeDramaFocusStyle(patch.focusStyle);
    }
    if (patch.customFocusPrompt !== undefined) {
      proj.customFocusPrompt = String(patch.customFocusPrompt ?? '').slice(0, 8000);
    }
    if (patch.storyContext !== undefined) {
      proj.storyContext = String(patch.storyContext ?? '').trim().slice(0, 8000);
    }
    if (patch.analysisVisionDetail !== undefined) {
      proj.analysisVisionDetail = patch.analysisVisionDetail === 'high' ? 'high' : 'standard';
    }
    if (patch.translationTarget !== undefined) {
      const raw = String(patch.translationTarget ?? '').trim();
      if (raw && raw !== '__custom__') {
        proj.translationTarget = TranslationTarget.normalizedCode(raw);
      }
    }
    if (patch.showTranslation !== undefined) {
      proj.showTranslation = Boolean(patch.showTranslation);
    }
    if (patch.preferredCutStyle !== undefined) {
      proj.preferredCutStyle = patch.preferredCutStyle;
    }
    if (patch.candidateScope !== undefined) {
      proj.candidateScope = patch.candidateScope;
    }
    proj.updatedAt = Date.now();
    this.persist();
    return this.emitState();
  }

  refreshLocalCandidates(params: {
    checkedIDs: string[];
    incrementSeed: boolean;
    newTarget?: number;
    newScope?: CandidateScopeMode;
    newCutStyle?: CutStyle;
  }): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    if (this.isProjectAnalyzing(proj.id) || this.isProjectDirecting(proj.id)) {
      return this.emitState();
    }
    const checkedSet = new Set(params.checkedIDs);
    const analyzedChecked = proj.sources.filter(
      (s) => checkedSet.has(s.id) && (s.highlights?.length ?? 0) > 0
    );
    const normalizedTarget =
      params.newTarget !== undefined ? clampTargetSeconds(params.newTarget) : undefined;
    const allowed = new Set(analyzedChecked.map((s) => s.id));
    if (allowed.size === 0) {
      if (normalizedTarget !== undefined) proj.target = normalizedTarget;
      if (params.newScope !== undefined) proj.candidateScope = params.newScope;
      if (params.newCutStyle !== undefined) proj.preferredCutStyle = params.newCutStyle;
      this.persist();
      return this.emitState();
    }

    const prevClipsSig = clipListSignature(proj.clips);
    const prevCandSigs = proj.montageCandidates.map((c) => clipListSignature(c.clips)).join('||');
    const isPureReshuffle =
      params.incrementSeed &&
      normalizedTarget === undefined &&
      params.newScope === undefined &&
      params.newCutStyle === undefined;

    if (isPureReshuffle) {
      const probe = structuredClone(proj);
      probe.variationCounter += 1;
      assembleProjectCandidates(probe, allowed);
      const nextClipsSig = clipListSignature(probe.clips);
      const nextCandSigs = probe.montageCandidates.map((c) => clipListSignature(c.clips)).join('||');
      if (nextClipsSig === prevClipsSig && nextCandSigs === prevCandSigs) {
        this.message = '当前高光片段数量较少，已穷尽全部排列组合，无需重复重排。';
        return this.emitState();
      }
    }

    const label = params.incrementSeed
      ? `已 0 秒免费重排候选方案（可用 ${this.undoShortcutLabel()} 撤销）。`
      : `已按新设置更新候选方案（可用 ${this.undoShortcutLabel()} 撤销）。`;
    this.recordTimelineMutation(proj.id, label, (p) => {
      if (normalizedTarget !== undefined) p.target = normalizedTarget;
      if (params.newScope !== undefined) p.candidateScope = params.newScope;
      if (params.newCutStyle !== undefined) p.preferredCutStyle = params.newCutStyle;
      if (params.incrementSeed) p.variationCounter += 1;
      const prevLen = p.versions.length;
      assembleProjectCandidates(p, allowed);
      if (p.versions.length > prevLen) {
        // Deduplicate & bound version history at 50 (BUG-029)
        const latest = p.versions.pop();
        if (latest) pushProjectVersionBounded(p, latest.clips, 50);
      }
    });
    return this.emitState();
  }

  applyCandidate(candidateID: string): StudioStateSnapshot {
    if (this.isProjectAnalyzing(this.project.id) || this.isProjectDirecting(this.project.id)) {
      this.issue = '当前项目正在执行 AI 分析或编排，请等待完成后再切换方案。';
      return this.emitState();
    }
    const cand = this.project.montageCandidates.find((c) => c.id === candidateID);
    if (!cand) return this.emitState();
    this.recordTimelineMutation(
      this.project.id,
      `已切换到「${cand.title}」。`,
      (proj) => applyCandidateToProject(proj, cand)
    );
    return this.emitState();
  }

  appendClipsToTimeline(clips: Clip[], actionLabel: string): StudioStateSnapshot {
    if (this.isProjectAnalyzing(this.project.id) || this.isProjectDirecting(this.project.id)) {
      this.issue = '当前项目正在执行 AI 分析或编排，请等待完成后再修改时间线。';
      return this.emitState();
    }
    if (clips.length === 0) return this.emitState();
    this.recordTimelineMutation(this.project.id, actionLabel, (proj) => {
      for (const raw of clips) {
        const dup = proj.clips.some(
          (c) =>
            c.source === raw.source &&
            Math.abs(c.pick.start - raw.pick.start) < 0.05 &&
            Math.abs(c.pick.end - raw.pick.end) < 0.05 &&
            (c.audio ?? null) === (raw.audio ?? null)
        );
        if (!dup) {
          proj.clips.push({ ...raw, id: makeUUID() });
        }
      }
    });
    return this.emitState();
  }

  replaceTimelineClip(targetClipID: string, clip: Clip): StudioStateSnapshot {
    if (this.isProjectAnalyzing(this.project.id) || this.isProjectDirecting(this.project.id)) {
      this.issue = '当前项目正在执行 AI 分析或编排，请等待完成后再修改时间线。';
      return this.emitState();
    }
    this.recordTimelineMutation(
      this.project.id,
      `已替换时间线片段（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (proj) => {
      const idx = proj.clips.findIndex((c) => c.id === targetClipID);
      if (idx >= 0) {
        proj.clips[idx] = { ...clip, id: targetClipID };
      }
    });
    return this.emitState();
  }

  setTimelineClips(clips: Clip[], actionLabel: string): StudioStateSnapshot {
    if (this.isProjectAnalyzing(this.project.id) || this.isProjectDirecting(this.project.id)) {
      this.issue = '当前项目正在执行 AI 分析或编排，请等待完成后再修改时间线。';
      return this.emitState();
    }
    this.recordTimelineMutation(this.project.id, actionLabel, (proj) => {
      proj.clips = clips;
    });
    return this.emitState();
  }

  saveTimelineVersion(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (this.project.clips.length === 0) return this.emitState();
    if (!pushProjectVersionBounded(this.project, this.project.clips, 50)) {
      this.message = '当前时间线与最近一次快照完全一致，无需重复保存。';
      return this.emitState();
    }
    this.project.updatedAt = Date.now();
    this.persist();
    this.message = '已保存当前时间线版本。';
    return this.emitState();
  }

  restoreTimelineVersion(versionID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (this.isProjectAnalyzing(this.project.id) || this.isProjectDirecting(this.project.id)) {
      this.issue = '当前项目正在执行 AI 分析或编排，请等待完成后再恢复历史版本。';
      return this.emitState();
    }
    const ver = this.project.versions.find((v) => v.id === versionID);
    if (!ver) return this.emitState();
    const liveIds = new Set(this.project.sources.map((s) => s.id));
    const validClips = structuredClone(ver.clips).filter((c) => liveIds.has(c.source));
    if (validClips.length === 0) {
      this.issue = '该历史版本所引用的剧集原片已全部移除，无法恢复。';
      return this.emitState();
    }
    const dropped = ver.clips.length - validClips.length;
    const label =
      dropped > 0
        ? `已恢复历史剪辑版本（自动跳过 ${dropped} 段已移除原片，可用 ${this.undoShortcutLabel()} 撤销）。`
        : `已恢复历史剪辑版本（可用 ${this.undoShortcutLabel()} 撤销）。`;
    this.recordTimelineMutation(this.project.id, label, (proj) => {
      if (proj.clips.length > 0) {
        pushProjectVersionBounded(proj, proj.clips, 50);
      }
      proj.clips = validClips;
    });
    return this.emitState();
  }

  // ==========================================================================
  // Background Task Queue (Dual-Lane: AI Network Lane + Local Render Lane)
  // ==========================================================================

  private enqueueJob(job: QueuedJob): StudioStateSnapshot {
    if (this.locked) {
      if (!this.issue) {
        this.issue = '当前项目库处于只读保护状态，暂不可提交后台任务。';
      }
      return this.emitState();
    }
    job.lane = jobLaneForPayload(job.payload);
    job.status = 'queued';
    this.taskQueue.push(job);
    this.queueRunner.startIfNeeded();
    return this.emitState();
  }

  cancelJob(jobID: string): StudioStateSnapshot {
    const res = this.queueRunner.cancelJob(jobID);
    if (res.kind === 'active' && res.job) {
      this.message = `正在停止「${res.job.title}」…`;
    } else if (res.kind === 'queued' && res.job) {
      this.message = `已从队列移除：${res.job.projectName} · ${res.job.title}`;
    }
    return this.emitState();
  }

  private async reconnectIfNeeded(signal?: AbortSignal): Promise<void> {
    if (this.locked || this.disposed) return;
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const waitWithCallerSignal = async (promise: Promise<void>): Promise<void> => {
      if (!signal) {
        return await promise;
      }
      let onAbort: (() => void) | null = null;
      const abortPromise = new Promise<never>((_, reject) => {
        onAbort = () => reject(new DOMException('已取消', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        return await Promise.race([promise, abortPromise]);
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
    };

    if (this.reconnectPromise) {
      return await waitWithCallerSignal(this.reconnectPromise);
    }

    // Decouple shared reconnect lifecycle from individual job signals so cancelling an AI job
    // never aborts an unrelated render job awaiting the same singleton reconnect (QA-P1-08)
    const internalAc = new AbortController();
    this.reconnectAbortController = internalAc;
    let run!: Promise<void>;
    run = (async () => {
      try {
        const changed = await reconnectOfflineAssets(
          this.library,
          [
            this.displaySettings.mediaLibraryFolderPath,
            this.displaySettings.exportFolderPath
          ],
          internalAc.signal
        );
        if (changed && !this.disposed) {
          this.diskCache.clear();
          this.invalidateAllUndoStacksForPathMove();
          this.bumpMediaPathRevision();
          this.persist();
          this.emitState();
        }
      } catch {
        // non-fatal best-effort reconnect; never leak unhandled rejections to shared waiters
      } finally {
        if (this.reconnectAbortController === internalAc) {
          this.reconnectAbortController = null;
        }
        if (this.reconnectPromise === run) {
          this.reconnectPromise = null;
        }
      }
    })();
    this.reconnectPromise = run;
    await waitWithCallerSignal(run);
  }

  private handleJobExecutionError(job: QueuedJob, err: unknown, isCancel: boolean): void {
    const msg = err instanceof Error ? err.message : String(err);
    if (isCancel) {
      this.message = `已取消任务：${job.projectName} · ${job.title}`;
      return;
    }
    this.lastBackgroundWorkFailed = true;
    const p = this.projectByID(job.projectID);
    if (p) {
      p.lastError = msg;
      p.lastFailedStage =
        job.payload.kind === 'analyze'
          ? '素材分析'
          : job.payload.kind === 'directMontage'
            ? 'AI 编排'
            : job.payload.kind === 'translate'
              ? '台词翻译'
              : job.payload.kind === 'transcribeEffectsSubtitles'
                ? '字幕识别'
                : job.payload.kind === 'exportStitchBatch' || job.payload.kind === 'stitchToEffects'
                  ? '拼接导出'
                  : job.payload.kind === 'exportEffectsV2Batch'
                    ? '特效渲染'
                    : '导出成片';
      p.updatedAt = Date.now();
      this.persist();
    }
    if (job.projectID === this.project.id) {
      this.setIssueIfUnlocked(msg);
    } else {
      this.message = `后台任务「${job.projectName}」失败：${msg}`;
    }
  }

  private clearProjectLaneError(proj: Project, lane: TaskLane): void {
    const aiStages = new Set(['素材分析', 'AI 编排', '台词翻译', '字幕识别']);
    const renderStages = new Set(['拼接导出', '特效渲染', '导出成片']);
    if (
      !proj.lastFailedStage ||
      (lane === 'ai' && aiStages.has(proj.lastFailedStage)) ||
      (lane === 'render' && renderStages.has(proj.lastFailedStage))
    ) {
      proj.lastError = null;
      proj.lastFailedStage = null;
    }
  }

  private async resolveEffectiveExportConcurrency(): Promise<{
    effective: number;
    swThreadLimit: number | undefined;
  }> {
    await getPreferredHardwareVideoArgs();
    const info = resolveHardwareConcurrencyInfo(
      this.displaySettings.exportConcurrency,
      getCachedHardwareEncoderName()
    );
    return {
      effective: info.effective,
      swThreadLimit: computeSoftwareThreadLimit(info.effective)
    };
  }

  private resolveCredentials(): {
    voiceKey: string;
    gptKey: string;
    vs: VoiceSettings;
  } {
    const vs = this.voiceSettings;
    const bailianKey =
      vs.provider === '阿里云百炼' || vs.vision === '阿里云百炼'
        ? this.secrets.get(bailianKeychainAccount(vs.workspace.region))
        : '';
    const groqKey = this.secrets.get('Groq');
    const openAIKey = this.secrets.get('OpenAI');
    const magpieKey = this.secrets.get('Magpie');

    const voiceKey = vs.provider === '阿里云百炼' ? bailianKey : vs.provider === 'Groq' ? groqKey : '';
    const gptKey =
      vs.vision === '阿里云百炼' ? bailianKey : vs.vision === 'Magpie' ? magpieKey : openAIKey;
    return { voiceKey, gptKey, vs };
  }

  private async executeJob(
    job: QueuedJob,
    _lane: TaskLane,
    signal: AbortSignal,
    reportPhase: (phase: string) => void
  ): Promise<void> {
    const proj = this.projectByID(job.projectID);
    if (!proj) return;
    const p = job.payload;

    if (p.kind === 'analyze') {
      const { voiceKey, gptKey, vs } = this.resolveCredentials();
      const groqRate =
        GROQ_MODELS.find((m) => m.id === vs.groqModel)?.hourlyPriceUSD ?? 0.04;
      const focusInst = projectEffectiveFocusInstruction(proj);
      const targetSources = p.sourceIDs
        .map((sid) => proj.sources.find((s) => s.id === sid))
        .filter((s): s is Source => Boolean(s));
      const isLocalWhisper = vs.provider === '本机 Whisper';
      if (vs.vision !== 'Magpie' && !gptKey.trim()) {
        throw new Error(`请先在「接口设置」中填写 ${vs.vision} API Key 后再分析。`);
      }
      const needsCloudVoice =
        !isLocalWhisper &&
        targetSources.some(
          (s) =>
            s.audio != null &&
            ((p.includeAnalyzed && !p.keepTranscript) || s.through < s.duration - 0.001)
        );
      if (needsCloudVoice && !voiceKey.trim()) {
        throw new Error(`请先在「接口设置」中填写 ${vs.provider} 语音转写 API Key 后再分析。`);
      }

      let spent = this.getProjectSpentUSD(proj);
      const perEpisodeReserve = new Map<string, number>();
      const totalReservedExcluding = (excludeSid: string): number => {
        let sum = 0;
        for (const [k, v] of perEpisodeReserve.entries()) {
          if (k !== excludeSid) sum += v;
        }
        return sum;
      };

      const episodeConcurrency = isLocalWhisper ? 1 : Math.min(3, Math.max(1, p.sourceIDs.length));
      let completedEpisodes = 0;
      const totalEpisodes = p.sourceIDs.length;

      await runConcurrentPool(
        p.sourceIDs,
        episodeConcurrency,
        async (sid, _idx, controls) => {
          const runSignal = controls.signal;
          if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
          const idx = proj.sources.findIndex((s) => s.id === sid);
          if (idx < 0) return;
          const origSrc = proj.sources[idx];
          const workSrc = structuredClone(origSrc);
          if (p.includeAnalyzed && workSrc.highlights != null) {
            workSrc.analysisRevision += 1;
            if (!p.keepTranscript) {
              workSrc.segments = [];
              workSrc.languages = [];
              workSrc.through = 0;
              workSrc.bailianTask = null;
            }
            workSrc.proposed = null;
            workSrc.visualThrough = 0;
            workSrc.reviewed = [];
            workSrc.highlights = null;
            workSrc.error = null;
          }
          const safeFiniteCost = (v: unknown): number =>
            typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
          let prevCost = safeFiniteCost(origSrc.aiCost) + safeFiniteCost(origSrc.voiceCost);
          const allow = async (next: number) => {
            if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
            const safeNext = safeFiniteCost(next);
            const othersReserved = totalReservedExcluding(sid);
            const curEpisodeReserved = perEpisodeReserve.get(sid) ?? 0;
            if (spent + othersReserved + curEpisodeReserved + safeNext > proj.budget) {
              throw new Error(`预计超出当前项目预算（$${proj.budget.toFixed(2)}），已暂停分析。`);
            }
            perEpisodeReserve.set(sid, curEpisodeReserved + safeNext);
          };
          const releaseReserve = (amount: number) => {
            if (!Number.isFinite(amount) || amount <= 0) return;
            const cur = perEpisodeReserve.get(sid) ?? 0;
            const next = Math.max(0, cur - amount);
            if (next <= 1e-9) perEpisodeReserve.delete(sid);
            else perEpisodeReserve.set(sid, next);
          };
          const save = (changed: Source, status: string) => {
            if (!Number.isFinite(changed.aiCost) || changed.aiCost < 0) changed.aiCost = 0;
            if (!Number.isFinite(changed.voiceCost) || changed.voiceCost < 0) changed.voiceCost = 0;
            const curIdx = proj.sources.findIndex((s) => s.id === changed.id);
            let liveEpisode = changed.episode;
            if (curIdx >= 0) {
              proj.sources[curIdx] = mergeSourceAnalysisFields(proj.sources[curIdx], changed);
              liveEpisode = proj.sources[curIdx].episode;
            }
            const newCost = safeFiniteCost(changed.aiCost) + safeFiniteCost(changed.voiceCost);
            spent += Math.max(0, newCost - prevCost);
            prevCost = newCost;
            perEpisodeReserve.delete(sid);
            const concHint = episodeConcurrency > 1 ? ` · ${episodeConcurrency}集并行` : '';
            reportPhase(
              `(${completedEpisodes}/${totalEpisodes}${concHint}) 第 ${liveEpisode} 集 · ${status}`
            );
            this.persist();
          };

          try {
            const finished = await this.analysisRunner.runSource({
              original: workSrc,
              voiceKey,
              gptKey,
              groqModel: vs.groqModel,
              groqRatePerHour: groqRate,
              bailian: vs.provider === '阿里云百炼' ? vs.workspace : null,
              bailianVision: vs.vision === '阿里云百炼' ? vs.workspace : null,
              magpieVision: vs.vision === 'Magpie' ? vs.magpie : null,
              openAIVision: vs.openAI,
              customVisionPricing: vs.customVisionPricing,
              visionDetail: proj.analysisVisionDetail ?? 'standard',
              localWhisper: isLocalWhisper ? vs.whisper : null,
              whisperModelsFolder: defaultWhisperModelsFolder(this.storageRoot),
              focusInstruction: focusInst,
              signal: runSignal,
              save,
              allow,
              releaseReserve
            });
            const fIdx = proj.sources.findIndex((s) => s.id === finished.id);
            let liveEpisode = finished.episode;
            if (fIdx >= 0) {
              proj.sources[fIdx] = mergeSourceAnalysisFields(proj.sources[fIdx], finished);
              liveEpisode = proj.sources[fIdx].episode;
            }
            completedEpisodes += 1;
            const concHint = episodeConcurrency > 1 ? ` · ${episodeConcurrency}集并行` : '';
            reportPhase(`(${completedEpisodes}/${totalEpisodes}${concHint}) 第 ${liveEpisode} 集分析完成`);
            this.persist();
            this.emitState();
          } finally {
            perEpisodeReserve.delete(sid);
          }
        },
        { signal }
      );

      // Generate cross-episode / single-episode candidates (AI Director with local fallback)
      const candAllowed = new Set(p.candidateSourceIDs);
      let aiCandidates: MontageCandidate[] | null = null;
      try {
        reportPhase('AI 总编导正在串联混剪候选方案…');
        const dirRes = await this.analysisRunner.directMontage({
          project: proj,
          allowedSourceIDs: candAllowed,
          gptKey,
          bailianVision: vs.vision === '阿里云百炼' ? vs.workspace : null,
          magpieVision: vs.vision === 'Magpie' ? vs.magpie : null,
          openAIVision: vs.openAI,
          customVisionPricing: vs.customVisionPricing,
          signal,
          allow: async (next) => {
            if (spent + next > proj.budget) throw new Error('budget');
          }
        });
        // Always persist AI Director cost even if returned candidates were empty or matched existing timeline (BUG-019 / BUG-037)
        if (dirRes.cost > 0 || dirRes.input > 0 || dirRes.output > 0) {
          this.recordProjectCost(proj, {
            aiCost: dirRes.cost,
            inputTokens: dirRes.input,
            outputTokens: dirRes.output
          });
        }
        if (dirRes.candidates.length > 0) {
          aiCandidates = dirRes.candidates;
        }
      } catch (err) {
        if (err instanceof TruncatedUsageError) {
          this.recordProjectCost(proj, {
            aiCost: err.cost,
            inputTokens: err.inputTokens,
            outputTokens: err.outputTokens
          });
        }
        if ((err as Error)?.name === 'AbortError' || signal.aborted) {
          throw err;
        }
        aiCandidates = null;
      }

      this.recordTimelineMutation(proj.id, `「${proj.name}」分析完成。`, (target) => {
        if (aiCandidates) {
          if (target.clips.length > 0) {
            pushProjectVersionBounded(target, target.clips, 50);
          }
          target.montageCandidates = aiCandidates;
          target.lastCandidateSourceIDs = activeAnalyzedSources(target, candAllowed).map((s) => s.id);
          const chosen =
            target.montageCandidates.find((c) => c.style === (target.preferredCutStyle ?? '顺剪')) ??
            target.montageCandidates[0];
          if (chosen) applyCandidateToProject(target, chosen);
        } else {
          const prevLen = target.versions.length;
          assembleProjectCandidates(target, candAllowed);
          if (target.versions.length > prevLen) {
            const latest = target.versions.pop();
            if (latest) pushProjectVersionBounded(target, latest.clips, 50);
          }
        }
        this.clearProjectLaneError(target, 'ai');
      });
      return;
    }

    if (p.kind === 'translate') {
      const { gptKey, vs } = this.resolveCredentials();
      let spent = this.getProjectSpentUSD(proj);
      let totalCount = 0;
      let completedEpisodes = 0;
      const totalEpisodes = p.sourceIDs.length;
      const perEpisodeReserve = new Map<string, number>();
      const totalReservedExcluding = (excludeSid: string): number => {
        let sum = 0;
        for (const [k, v] of perEpisodeReserve.entries()) {
          if (k !== excludeSid) sum += v;
        }
        return sum;
      };
      const translateConcurrency = Math.min(3, Math.max(1, p.sourceIDs.length));

      await runConcurrentPool(
        p.sourceIDs,
        translateConcurrency,
        async (sid, _idx, controls) => {
          const runSignal = controls.signal;
          if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
          const idx = proj.sources.findIndex((s) => s.id === sid);
          if (idx < 0) return;
          const src = proj.sources[idx];
          let prevCost = src.aiCost;
          const concHint = translateConcurrency > 1 ? ` · ${translateConcurrency}集并行` : '';
          const releaseReserve = (amount: number) => {
            if (!Number.isFinite(amount) || amount <= 0) return;
            const cur = perEpisodeReserve.get(sid) ?? 0;
            const next = Math.max(0, cur - amount);
            if (next <= 1e-9) perEpisodeReserve.delete(sid);
            else perEpisodeReserve.set(sid, next);
          };
          try {
            const res = await this.analysisRunner.translateSegments({
              original: src,
              targetCode: p.targetCode,
              targetLabel: p.targetLabel,
              gptKey,
              bailianVision: vs.vision === '阿里云百炼' ? vs.workspace : null,
              magpieVision: vs.vision === 'Magpie' ? vs.magpie : null,
              openAIVision: vs.openAI,
              customVisionPricing: vs.customVisionPricing,
              signal: runSignal,
              allow: async (next) => {
                if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
                const othersReserved = totalReservedExcluding(sid);
                const curEpisodeReserved = perEpisodeReserve.get(sid) ?? 0;
                if (spent + othersReserved + curEpisodeReserved + next > proj.budget) {
                  throw new Error('预计超出当前项目预算，已暂停翻译。');
                }
                perEpisodeReserve.set(sid, curEpisodeReserved + next);
              },
              releaseReserve,
              save: (changed, status) => {
                const ci = proj.sources.findIndex((s) => s.id === changed.id);
                let liveEpisode = changed.episode;
                if (ci >= 0) {
                  proj.sources[ci] = mergeSourceTranslationFields(proj.sources[ci], changed);
                  liveEpisode = proj.sources[ci].episode;
                }
                spent += Math.max(0, changed.aiCost - prevCost);
                prevCost = changed.aiCost;
                perEpisodeReserve.delete(sid);
                reportPhase(
                  `(${completedEpisodes}/${totalEpisodes}${concHint}) 第 ${liveEpisode} 集 · ${status}`
                );
                this.persist();
              }
            });
            const ci = proj.sources.findIndex((s) => s.id === res.source.id);
            let liveEpisode = res.source.episode;
            if (ci >= 0) {
              proj.sources[ci] = mergeSourceTranslationFields(proj.sources[ci], res.source);
              liveEpisode = proj.sources[ci].episode;
            }
            totalCount += res.translatedCount;
            completedEpisodes += 1;
            reportPhase(
              `(${completedEpisodes}/${totalEpisodes}${concHint}) 第 ${liveEpisode} 集翻译完成`
            );
            this.persist();
            this.emitState();
          } finally {
            perEpisodeReserve.delete(sid);
          }
        },
        { signal }
      );
      this.clearProjectLaneError(proj, 'ai');
      this.persist();
      this.message = `已完成 ${p.targetLabel} 翻译（新增 ${totalCount} 句，已持久缓存）。`;
      return;
    }

    if (p.kind === 'directMontage') {
      const { gptKey, vs } = this.resolveCredentials();
      reportPhase('AI 总编导正在编排方案…');
      const allowed = new Set(p.sourceIDs);
      const priorSpent = this.getProjectSpentUSD(proj);
      let res: Awaited<ReturnType<AnalysisRunner['directMontage']>>;
      try {
        res = await this.analysisRunner.directMontage({
          project: proj,
          allowedSourceIDs: allowed,
          gptKey,
          bailianVision: vs.vision === '阿里云百炼' ? vs.workspace : null,
          magpieVision: vs.vision === 'Magpie' ? vs.magpie : null,
          openAIVision: vs.openAI,
          customVisionPricing: vs.customVisionPricing,
          signal,
          allow: async (next) => {
            if (priorSpent + next > proj.budget) throw new Error('预计超出当前项目预算，已暂停编排。');
          }
        });
      } catch (err) {
        if (err instanceof TruncatedUsageError) {
          this.recordProjectCost(proj, {
            aiCost: err.cost,
            inputTokens: err.inputTokens,
            outputTokens: err.outputTokens
          });
        }
        throw err;
      }
      this.recordProjectCost(proj, {
        aiCost: res.cost,
        inputTokens: res.input,
        outputTokens: res.output
      });
      const primaryTitle = res.candidates[0]?.title;
      const doneMsg = primaryTitle
        ? `AI 编排完成，已生成 ${res.candidates.length} 套方案并应用「${primaryTitle}」（可用 ${this.undoShortcutLabel()} 撤销）。`
        : `AI 总编导已生成 ${res.candidates.length} 套方案。`;
      this.recordTimelineMutation(proj.id, doneMsg, (target) => {
        if (target.clips.length > 0) {
          pushProjectVersionBounded(target, target.clips, 50);
        }
        target.montageCandidates = res.candidates;
        target.lastCandidateSourceIDs = activeAnalyzedSources(target, allowed).map((s) => s.id);
        const chosen = target.montageCandidates[0];
        if (chosen) applyCandidateToProject(target, chosen);
        this.clearProjectLaneError(target, 'ai');
      });
      return;
    }

    if (p.kind === 'exportSingle' || p.kind === 'renderAndSendToEffects') {
      fs.mkdirSync(path.dirname(p.destination), { recursive: true });
      await renderTimeline({
        clips: p.clips,
        sources: p.sourcesSnapshot,
        destination: p.destination,
        resolution: p.resolution,
        signal,
        onProgress: (_, label) => {
          reportPhase(label);
        }
      });
      this.diskCache.invalidate(p.destination);
      this.diskCache.invalidate(path.dirname(p.destination));
      const rec = await this.buildExportRecord(p.destination, p.styleLabel, p.clips.length, {
        module: 'montage',
        contentSignature: p.contentSignature
      });
      proj.exports.unshift(rec);
      this.clearProjectLaneError(proj, 'render');
      this.setLastExportTarget(p.destination, false, 'montage');

      if (p.kind === 'renderAndSendToEffects') {
        const subCfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
        const remappedCues = remapMontageDialoguesToSubtitleCues(
          p.clips,
          p.sourcesSnapshot,
          proj.translationTarget,
          subCfg.workMode
        );
        const effItem = await this.ensureEffectsItemFromVideo(
          proj,
          p.destination,
          '混剪高光',
          null,
          remappedCues
        );
        const subHint = remappedCues.length > 0 ? `（已自动带入 ${remappedCues.length} 条字幕）` : '';
        this.message = `已导出混剪成片并送入特效台：「${effItem.name}」${subHint}。`;
      } else {
        this.message = `已导出混剪成片：${pathBasename(p.destination)}`;
      }
      proj.updatedAt = Date.now();
      this.persist();
      return;
    }

    if (p.kind === 'exportBatch') {
      fs.mkdirSync(p.folder, { recursive: true });
      const { effective: concurrency, swThreadLimit } =
        await this.resolveEffectiveExportConcurrency();
      const reserved = new Set<string>();
      const planned = p.candidates.map((cand, i) => {
        const stem = buildMontageExportStem({
          projectName: p.projectBaseName,
          clips: cand.clips,
          sources: p.sourcesSnapshot,
          candidateTitle: cand.title,
          cutStyle: cand.style,
          durationSeconds: projectDuration(cand.clips),
          batchIndex: i + 1,
          includeProjectName: Boolean(p.includeProjectName)
        });
        const dest = uniqueExportPath(p.folder, stem, 'mp4', reserved);
        return { cand, dest };
      });

      let doneCount = 0;
      const poolRes = await (async () => {
        try {
          return await runConcurrentPool(
            planned,
            concurrency,
            async ({ cand, dest }, _idx, controls) => {
              const runSignal = controls.signal;
              if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
              const curConcHint = () =>
                controls.getConcurrencyLimit() > 1 ? ` · ${controls.getConcurrencyLimit()}路并行` : '';
              reportPhase(`批量导出 (${doneCount}/${planned.length}${curConcHint()})：${cand.title}`);
              await renderTimeline({
                clips: cand.clips,
                sources: p.sourcesSnapshot,
                destination: dest,
                resolution: p.resolution,
                softwareThreadLimit: swThreadLimit,
                onConcurrencyThrottle: () => controls.throttleTo(1),
                signal: runSignal
              });
              this.diskCache.invalidate(dest);
              const contentSignature = this.computeMontageSignature(
                cand.clips,
                p.sourcesSnapshot,
                p.resolution
              );
              const rec = await this.buildExportRecord(dest, cand.style, cand.clips.length, {
                module: 'montage',
                contentSignature
              });
              proj.exports.unshift(rec);
              doneCount += 1;
              proj.updatedAt = Date.now();
              this.persist();
              reportPhase(`批量导出 (${doneCount}/${planned.length}${curConcHint()})：${cand.title}`);
            },
            { signal, continueOnError: planned.length > 1 }
          );
        } finally {
          if (doneCount === 0) {
            this.removeEmptyDirQuietly(p.folder);
          }
        }
      })();

      this.diskCache.invalidate(p.folder);
      if (doneCount === 0 && poolRes.errors.length > 0) {
        throw poolRes.errors[0].error;
      }
      this.setLastExportTarget(p.folder, true, 'montage');
      proj.updatedAt = Date.now();
      if (poolRes.errors.length > 0) {
        const failedTitles = poolRes.errors
          .slice(0, 3)
          .map((e) => e.item.cand.title)
          .join('、');
        proj.lastError = `混剪批量导出部分失败（成功 ${doneCount} 条，失败 ${poolRes.errors.length} 条：${failedTitles}）`;
        proj.lastFailedStage = '导出成片';
        this.message = proj.lastError;
      } else {
        this.clearProjectLaneError(proj, 'render');
        this.message = `混剪批量导出完成（${doneCount} 条），已保存至 ${path.basename(p.folder)}。`;
      }
      this.persist();
      return;
    }

    if (p.kind === 'exportStitchBatch') {
      const selectedCombos =
        p.combinations && p.combinations.length > 0
          ? p.combinations
          : proj.stitch.combinations.filter((c) => p.comboIDs.includes(c.id));
      if (selectedCombos.length === 0) {
        this.message = '拼接组合列表为空，已跳过导出。';
        return;
      }
      const sourcesSnap = p.sourcesSnapshot ?? proj.sources;
      const namingMode = p.namingMode ?? proj.stitch.namingMode;
      const templateName =
        p.activeTemplateName !== undefined ? p.activeTemplateName : proj.stitch.activeTemplateName;
      const projectName = p.projectName ?? proj.name;

      const reserved = new Set<string>();
      const tasks: Array<{
        comboIndex: number;
        segCount: number;
        destination: string;
        slices: StitchResolvedSlice[];
        contentSignature: string;
      }> = [];

      for (const combo of selectedCombos) {
        const slices: StitchResolvedSlice[] = [];
        for (const seg of combo.segments) {
          slices.push(...resolveStitchItemSlices(seg.item, sourcesSnap, (fp) => fs.existsSync(fp)));
        }
        if (slices.length === 0) continue;
        const fileName = StitchFilenameHelper.outputFileName(combo, projectName, namingMode, {
          includeProjectName: Boolean(p.includeProjectName),
          templateName,
          durationSeconds: combinationTotalDuration(combo)
        });
        const stem = path.basename(fileName, path.extname(fileName));
        const dest = uniqueExportPath(p.folder, stem, 'mp4', reserved);
        const contentSignature = this.computeStitchSignature({
          slices,
          resolution: p.resolution,
          aspectFit: p.aspectFit,
          normalizeAudio: p.normalizeAudio
        });
        tasks.push({
          comboIndex: combo.index,
          segCount: combo.segments.length,
          destination: dest,
          slices,
          contentSignature
        });
      }

      if (tasks.length === 0) {
        throw new Error('所选拼接组合均缺少有效视频文件，无法导出。');
      }

      const { effective: concurrency } = await this.resolveEffectiveExportConcurrency();
      let stitchDoneCount = 0;
      try {
        fs.mkdirSync(p.folder, { recursive: true });
        await renderStitchBatch({
          tasks: tasks.map((t) => ({ destination: t.destination, slices: t.slices })),
          resolution: p.resolution,
          aspectFit: p.aspectFit,
          normalizeAudio: p.normalizeAudio,
          concurrency,
          dedupProfile: p.dedupProfile ?? 'off',
          dedupForceReencode: Boolean(p.dedupForceReencode),
          signal,
          onProgress: (phase) => {
            reportPhase(phase);
          },
          onTaskComplete: async (idx) => {
            const t = tasks[idx];
            if (!t) return;
            stitchDoneCount += 1;
            this.diskCache.invalidate(t.destination);
            const dedupLabel =
              p.dedupProfile && p.dedupProfile !== 'off'
                ? ` · ${dedupProfileShortLabel(p.dedupProfile)}`
                : '';
            const label = `拼接 #${String(t.comboIndex).padStart(2, '0')}${dedupLabel}`;
            const rec = await this.buildExportRecord(t.destination, label, t.segCount, {
              module: 'stitch',
              contentSignature: p.dedupProfile && p.dedupProfile !== 'off' ? undefined : t.contentSignature
            });
            proj.exports.unshift(rec);
            proj.updatedAt = Date.now();
            this.persist();
          }
        });
      } finally {
        if (stitchDoneCount === 0) {
          this.removeEmptyDirQuietly(p.folder);
        }
      }

      this.diskCache.invalidate(p.folder);
      this.setLastExportTarget(p.folder, true, 'stitch');
      this.clearProjectLaneError(proj, 'render');
      proj.updatedAt = Date.now();
      this.persist();
      const dedupDoneHint =
        p.dedupProfile && p.dedupProfile !== 'off'
          ? `（${dedupProfileShortLabel(p.dedupProfile)}）`
          : '';
      this.message = `拼接批量导出完成（${tasks.length} 条）${dedupDoneHint}，已保存至 ${path.basename(p.folder)}。`;
      return;
    }

    if (p.kind === 'stitchToEffects') {
      fs.mkdirSync(path.dirname(p.destination), { recursive: true });
      reportPhase(`正在生成拼接底片送入特效台：${pathBasename(p.destination)}`);
      await renderStitchBatch({
        tasks: [{ destination: p.destination, slices: p.slices }],
        resolution: p.resolution,
        aspectFit: p.aspectFit,
        normalizeAudio: p.normalizeAudio,
        signal,
        onProgress: (phase) => {
          reportPhase(phase);
        }
      });
      const liveProj = this.projectByID(job.projectID);
      if (!liveProj) return;
      const label = `拼接 #${String(p.comboIndex).padStart(2, '0')}`;
      const rec = await this.buildExportRecord(p.destination, label, p.segCount, {
        module: 'stitch',
        contentSignature: p.contentSignature
      });
      liveProj.exports.unshift(rec);
      this.clearProjectLaneError(liveProj, 'render');
      this.setLastExportTarget(p.destination, false, 'stitch');

      const effItem = await this.ensureEffectsItemFromVideo(
        liveProj,
        p.destination,
        '拼接组合',
        p.slotSpans
      );
      liveProj.updatedAt = Date.now();
      this.persist();
      this.message = `已导出拼接成片「${effItem.name}」并送入特效台（含 ${p.slotSpans.length} 个槽位边界）。`;
      return;
    }

    if (p.kind === 'exportEffectsV2Batch') {
      fs.mkdirSync(p.folder, { recursive: true });
      const { effective: concurrency, swThreadLimit } = await this.resolveEffectiveExportConcurrency();
      let pushedAny = false;
      let doneCount = 0;
      const totalCount = p.tasks.length;

      const poolRes = await (async () => {
        try {
          return await runConcurrentPool(
            p.tasks,
            concurrency,
            async (t, _idx, controls) => {
              const runSignal = controls.signal;
              if (runSignal.aborted) throw new DOMException('已取消', 'AbortError');
              const curConcHint = () =>
                controls.getConcurrencyLimit() > 1 ? ` · ${controls.getConcurrencyLimit()}路并行` : '';
              fs.mkdirSync(path.dirname(t.destination), { recursive: true });
              reportPhase(`(${doneCount}/${totalCount}${curConcHint()}) ${t.title}`);
              await exportEffectsV2MultiLayer({
                videoItem: t.item,
                layers: t.layers,
                subtitleConfig: t.subtitleConfig ?? null,
                originalVolume: t.originalVolume,
                smartDucking: t.smartDucking,
                duckingFloorRatio: t.duckingFloorRatio,
                aspectFit: t.aspectFit,
                resolution: t.resolution,
                destination: t.destination,
                layerPNGRenderer: this.layerPNGRenderer,
                subtitlePNGRenderer: this.subtitlePNGRenderer,
                strictPNGRenderer: Boolean(this.layerPNGRenderer || this.subtitlePNGRenderer),
                dedupProfile: t.dedupProfile ?? 'off',
                dedupSeed: t.dedupSeed,
                softwareThreadLimit: swThreadLimit,
                onConcurrencyThrottle: () => controls.throttleTo(1),
                signal: runSignal,
                onProgress: (_, label) => {
                  reportPhase(`(${doneCount}/${totalCount}${curConcHint()}) ${label}`);
                }
              });
              this.diskCache.invalidate(t.destination);
              const visibleLayerCount = t.layers.filter(
                (l) => isLayerVisibleOnVideo(l, t.item) && getEffectiveLayerForVideo(l, t.item).visible
              ).length;
              const rec = await this.buildExportRecord(t.destination, t.styleLabel, visibleLayerCount, {
                module: 'effects',
                contentSignature: t.contentSignature
              });
              proj.exports.unshift(rec);
              if (p.autoSendToStitchSlotID) {
                const ok = await this.pushExportedPathToStitchSlot(
                  proj,
                  p.autoSendToStitchSlotID,
                  t.destination,
                  '特效台成品'
                );
                if (ok) pushedAny = true;
              }
              doneCount += 1;
              proj.updatedAt = Date.now();
              this.persist();
              reportPhase(`(${doneCount}/${totalCount}${curConcHint()}) ${t.title}`);
            },
            { signal, continueOnError: totalCount > 1 }
          );
        } finally {
          if (
            p.cleanupFolderIfEmpty !== false &&
            doneCount === 0 &&
            path.resolve(p.folder) !== path.resolve(this.getModuleExportDir('effects', proj))
          ) {
            this.removeEmptyDirQuietly(p.folder);
          }
        }
      })();

      this.diskCache.invalidate(p.folder);
      if (p.autoSendToStitchSlotID && pushedAny) {
        this.applyRegenerateStitch(proj);
      }

      if (doneCount === 0 && poolRes.errors.length > 0) {
        throw poolRes.errors[0].error;
      }

      const isSingleDirect =
        totalCount === 1 &&
        path.resolve(p.folder) === path.resolve(this.getModuleExportDir('effects', proj));
      if (totalCount === 1 && (isSingleDirect || p.summaryLabel === '多层特效成片导出')) {
        this.setLastExportTarget(p.tasks[0].destination, false, 'effects');
      } else {
        this.setLastExportTarget(p.folder, true, 'effects');
      }

      proj.updatedAt = Date.now();
      const stitchHint = p.autoSendToStitchSlotID && pushedAny ? '并已送入拼接台槽位' : '';
      if (poolRes.errors.length > 0) {
        const failedNames = poolRes.errors
          .slice(0, 3)
          .map((e) => e.item.title)
          .join('、');
        const suffix = poolRes.errors.length > 3 ? ' 等' : '';
        proj.lastError = `特效批量导出部分失败（成功 ${doneCount} 条，失败 ${poolRes.errors.length} 条：${failedNames}${suffix}）`;
        proj.lastFailedStage = '特效渲染';
        this.message = `${proj.lastError}，成功条目已保存至 ${path.basename(p.folder)}。`;
      } else {
        this.clearProjectLaneError(proj, 'render');
        this.message =
          totalCount === 1 && p.summaryLabel === '多层特效成片导出'
            ? `已导出特效成片：${pathBasename(p.tasks[0].destination)}${stitchHint ? `（${stitchHint}）` : ''}`
            : `已完成${p.summaryLabel}（${doneCount} 条），保存至 ${path.basename(p.folder)}${stitchHint ? `，${stitchHint}` : ''}。`;
      }
      this.persist();
      return;
    }

    if (p.kind === 'transcribeEffectsSubtitles') {
      const item = proj.effects.items.find((it) => it.id === p.itemID);
      if (!item || !fs.existsSync(item.path)) {
        throw new Error('目标视频不存在或已移除。');
      }
      const itemPath = item.path;
      const itemName = item.name;
      const itemDur = item.duration;
      const { voiceKey, vs } = this.resolveCredentials();
      const probed = await inspectVideo(itemPath);
      let spent = this.getProjectSpentUSD(proj);
      const groqRate = GROQ_MODELS.find((m) => m.id === vs.groqModel)?.hourlyPriceUSD ?? 0.04;
      const dialogues = await this.analysisRunner.transcribeAudioOnly({
        filePath: itemPath,
        duration: probed.duration || itemDur,
        audioStreamIndex: probed.audio ?? null,
        voiceKey,
        groqModel: vs.groqModel,
        groqRatePerHour: groqRate,
        bailian: vs.provider === '阿里云百炼' ? vs.workspace : null,
        localWhisper: vs.provider === '本机 Whisper' ? vs.whisper : null,
        whisperModelsFolder: defaultWhisperModelsFolder(this.storageRoot),
        signal,
        checkpoint: item.subtitleAsrCheckpoint ?? null,
        onCheckpoint: (cp) => {
          const live = this.projectByID(job.projectID);
          const liveIt = live?.effects.items.find((it) => it.id === p.itemID);
          if (live && liveIt) {
            liveIt.subtitleAsrCheckpoint = cp;
            this.persist();
          }
        },
        allow: async (estCost) => {
          if (spent + estCost > proj.budget) {
            throw new Error(`预计超出当前项目预算（$${proj.budget.toFixed(2)}），已暂停字幕识别。`);
          }
        },
        onCost: (costUSD) => {
          spent += costUSD;
          const live = this.projectByID(job.projectID);
          if (live && costUSD > 0) {
            this.recordProjectCost(live, { voiceCost: costUSD });
          }
        },
        onProgress: (label) => {
          reportPhase(`${itemName} · ${label}`);
        }
      });

      const liveProj = this.projectByID(job.projectID);
      const liveItem = liveProj?.effects.items.find((it) => it.id === p.itemID);
      if (!liveProj || !liveItem) return;

      const mappedCues = remapRawDialoguesToEffectsTimeline(
        dialogues,
        liveItem,
        p.workMode,
        liveProj.translationTarget
      );
      const resultMsg =
        mappedCues.length > 0
          ? p.workMode === 'patchSelected'
            ? `已识别「${liveItem.name}」共 ${mappedCues.length} 句台词（局部改字模式：未选句子保持原视频不变，点击任意一句即可遮盖改写）。`
            : `已识别「${liveItem.name}」共 ${mappedCues.length} 句字幕并载入字幕轨。`
          : `未在「${liveItem.name}」中识别到清晰人声台词，可在左侧「字幕」页手动添加字幕或导入 SRT。`;
      this.recordEffectsMutation(liveProj.id, 'AI 识别字幕', resultMsg, (target) => {
        const tItem = target.effects.items.find((it) => it.id === p.itemID);
        if (!tItem) return;
        tItem.subtitleCues = mappedCues;
        target.effects.subtitleConfig = {
          ...normalizeEffectsSubtitleConfig(target.effects.subtitleConfig),
          enabled: true,
          workMode: p.workMode
        };
      });
      this.clearProjectLaneError(liveProj, 'ai');
      liveProj.updatedAt = Date.now();
      this.persist();
      this.message = resultMsg;
      return;
    }
  }

  private async buildExportRecord(
    destPath: string,
    styleLabel: string,
    clipCount: number,
    meta?: { module?: ExportModuleKind; contentSignature?: string }
  ): Promise<ExportRecord> {
    this.diskCache.invalidateWithAncestors(destPath, 4);
    const stat = fs.statSync(destPath);
    let duration = 0;
    let width = 1080;
    let height = 1920;
    try {
      const info = await inspectEffectOverlay(destPath);
      duration = info.duration;
      width = info.width;
      height = info.height;
    } catch {
      // fallback defaults
    }
    const baseRecord: ExportRecord = {
      id: makeUUID(),
      title: pathStem(destPath),
      path: destPath,
      createdAt: Date.now(),
      duration,
      width,
      height,
      fileSizeBytes: stat.size,
      clipCount,
      styleLabel,
      module: meta?.module ?? inferExportRecordModule({ styleLabel, path: destPath }),
      ...(meta?.contentSignature ? { contentSignature: meta.contentSignature } : {}),
      existsOnDisk: true
    };
    return baseRecord;
  }

  estimateAnalysis(
    sourceIDs: string[],
    includeAnalyzed: boolean,
    keepTranscript: boolean,
    options?: {
      visionDetail?: AnalysisVisionDetail;
      focusStyle?: DramaFocusStyle;
      customFocusPrompt?: string;
      storyContext?: string;
    }
  ): AnalysisCostEstimate {
    const vs = this.voiceSettings;
    const proj = this.project;
    const visionDetail: AnalysisVisionDetail =
      options?.visionDetail ?? proj.analysisVisionDetail ?? 'standard';
    const focusStyle = normalizeDramaFocusStyle(options?.focusStyle ?? proj.focusStyle);
    const customFocusPrompt = options?.customFocusPrompt ?? proj.customFocusPrompt ?? '';
    const storyContext = options?.storyContext ?? proj.storyContext ?? '';
    const focusInstruction = projectEffectiveFocusInstruction({
      focusStyle,
      customFocusPrompt,
      storyContext
    });

    const targetSources: Source[] = [];
    for (const src of proj.sources) {
      if (!sourceIDs.includes(src.id)) continue;
      if (!includeAnalyzed && src.highlights != null) continue;
      const copy: Source = { ...src };
      if (includeAnalyzed && copy.highlights != null) {
        copy.highlights = null;
        if (!keepTranscript) {
          copy.segments = [];
          copy.through = 0;
        }
        copy.visualThrough = 0;
        copy.proposed = null;
      }
      targetSources.push(copy);
    }

    return estimateProjectAnalysisSummary({
      allProjectSources: proj.sources,
      targetSources,
      checkedCount: sourceIDs.length,
      voiceSettings: vs,
      visionDetail,
      focusInstruction,
      extraSpentUSD:
        (Number.isFinite(proj.extraVoiceCost) ? Math.max(0, proj.extraVoiceCost!) : 0) +
        (Number.isFinite(proj.extraAiCost) ? Math.max(0, proj.extraAiCost!) : 0)
    });
  }

  saveAnalysisPromptPreset(preset: {
    name: string;
    focusStyle: DramaFocusStyle;
    storyContext?: string;
    customFocusPrompt: string;
  }): StudioStateSnapshot {
    if (this.locked || !preset || typeof preset !== 'object') return this.emitState();
    const cleanName = safeTrimmedString(preset.name, 80);
    if (!cleanName) {
      this.issue = '请先输入常用指令模板名称。';
      return this.emitState();
    }
    const list = this.library.sharedAnalysisPromptPresets ?? [];
    const existingIdx = list.findIndex((p) => p.name.toLowerCase() === cleanName.toLowerCase());
    const entry = {
      id: existingIdx >= 0 ? list[existingIdx].id : makeUUID(),
      name: cleanName,
      focusStyle: normalizeDramaFocusStyle(preset.focusStyle),
      storyContext: safeTrimmedString(preset.storyContext, 8000),
      customFocusPrompt: safeTrimmedString(preset.customFocusPrompt, 8000),
      createdAt: Date.now()
    };
    const next = [...list];
    if (existingIdx >= 0) {
      next[existingIdx] = entry;
    } else {
      next.unshift(entry);
    }
    this.library.sharedAnalysisPromptPresets = next;
    this.persist();
    this.message = `已保存常用选段指令模板「${cleanName}」。`;
    return this.emitState();
  }

  deleteAnalysisPromptPreset(presetID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const list = this.library.sharedAnalysisPromptPresets ?? [];
    const target = list.find((p) => p.id === presetID);
    this.library.sharedAnalysisPromptPresets = list.filter((p) => p.id !== presetID);
    this.persist();
    if (target) {
      this.message = `已删除指令模板「${target.name}」。`;
    }
    return this.emitState();
  }

  async polishAnalysisFocusPrompt(params: {
    focusStyle: DramaFocusStyle;
    draft: string;
    storyContext?: string;
  }): Promise<{ polished: string; usedAI: boolean; cost: number }> {
    if (this.locked) {
      throw new Error('当前项目库处于只读锁定模式，已禁止发起付费 AI 请求。');
    }
    // Capture initiating project BEFORE await so switching projects mid-request bills the originating project (BUG-018)
    const originProjectID = this.project.id;
    const originBefore = this.project;
    const { gptKey, vs } = this.resolveCredentials();
    const hasCloudCreds = Boolean(vs.vision === 'Magpie' || gptKey.trim());
    if (hasCloudCreds) {
      const spent = this.getProjectSpentUSD(originBefore);
      if (spent >= originBefore.budget) {
        throw new Error(
          `已达到当前项目预算上限（$${originBefore.budget.toFixed(2)}），已暂停 AI 润色。`
        );
      }
    }
    const ac = new AbortController();
    this.activeAuxiliaryAbortControllers.add(ac);
    let res: { polished: string; usedAI: boolean; input: number; output: number; cost: number };
    try {
      res = await this.analysisRunner.polishFocusPrompt({
        focusStyle: params.focusStyle,
        draft: params.draft,
        storyContext: params.storyContext,
        gptKey,
        bailianVision: vs.vision === '阿里云百炼' ? vs.workspace : null,
        magpieVision: vs.vision === 'Magpie' ? vs.magpie : null,
        openAIVision: vs.openAI,
        customVisionPricing: vs.customVisionPricing,
        signal: ac.signal
      });
    } finally {
      this.activeAuxiliaryAbortControllers.delete(ac);
    }
    if (res.cost > 0 || res.input > 0 || res.output > 0) {
      const originProj = this.projectByID(originProjectID) ?? this.project;
      this.recordProjectCost(originProj, {
        aiCost: res.cost,
        inputTokens: res.input,
        outputTokens: res.output
      });
    }
    return {
      polished: res.polished,
      usedAI: res.usedAI,
      cost: res.cost
    };
  }

  enqueueAnalyze(params: {
    checkedIDs: string[];
    includeAnalyzed: boolean;
    keepTranscript: boolean;
  }): StudioStateSnapshot {
    const proj = this.project;
    if (this.isProjectAnalyzing(proj.id)) {
      this.issue = `项目「${proj.name}」已有分析任务在队列中，请等待完成后再提交。`;
      return this.emitState();
    }
    const checkedSet = new Set(params.checkedIDs);
    const targets = proj.sources.filter(
      (s) => checkedSet.has(s.id) && (params.includeAnalyzed || s.highlights == null)
    );
    if (targets.length === 0) return this.emitState();

    const candidateSourceIDs = proj.sources.filter((s) => checkedSet.has(s.id)).map((s) => s.id);
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `分析 ${targets.length} 集高光`,
      payload: {
        kind: 'analyze',
        sourceIDs: targets.map((s) => s.id),
        candidateSourceIDs,
        includeAnalyzed: params.includeAnalyzed,
        keepTranscript: params.keepTranscript
      }
    });
  }

  reanalyzeSingle(sourceID: string, keepTranscript: boolean): StudioStateSnapshot {
    return this.enqueueAnalyze({
      checkedIDs: [sourceID],
      includeAnalyzed: true,
      keepTranscript
    });
  }

  translateEpisode(sourceID: string, targetCode: string, targetLabel: string): StudioStateSnapshot {
    const proj = this.project;
    if (this.isProjectTranslating(proj.id)) return this.emitState();
    const src = proj.sources.find((s) => s.id === sourceID);
    if (!src) return this.emitState();
    const code = TranslationTarget.normalizedCode(targetCode);
    const label = targetLabel.trim() || TranslationTarget.displayLabel(code);
    const hasPending = src.segments.some((seg) => !(seg.translations[code] ?? '').trim());
    if (!hasPending) {
      this.message = `第 ${src.episode} 集台词已缓存「${label}」译文，无需重复翻译。`;
      return this.emitState();
    }
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `翻译第 ${src.episode} 集（${label}）`,
      payload: {
        kind: 'translate',
        sourceIDs: [src.id],
        targetCode: code,
        targetLabel: label
      }
    });
  }

  translateAllTranscribed(targetCode: string, targetLabel: string): StudioStateSnapshot {
    const proj = this.project;
    if (this.isProjectTranslating(proj.id)) return this.emitState();
    const code = TranslationTarget.normalizedCode(targetCode);
    const label = targetLabel.trim() || TranslationTarget.displayLabel(code);
    const hasAnyTranscript = proj.sources.some((s) => s.segments.length > 0);
    if (!hasAnyTranscript) {
      this.message = '当前项目还没有已转写台词的剧集，请先运行 AI 分析或语音转录。';
      return this.emitState();
    }
    const pendingIDs = proj.sources
      .filter((s) => s.segments.some((seg) => !(seg.translations[code] ?? '').trim()))
      .map((s) => s.id);
    if (pendingIDs.length === 0) {
      this.message = `当前全部剧集已缓存「${label}」译文。`;
      return this.emitState();
    }
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `批量翻译 ${pendingIDs.length} 集台词（${label}）`,
      payload: {
        kind: 'translate',
        sourceIDs: pendingIDs,
        targetCode: code,
        targetLabel: label
      }
    });
  }

  requestAIMontageDirection(checkedIDs: string[]): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    if (this.isProjectDirecting(proj.id)) {
      this.message = '当前项目正在进行 AI 编排，请稍候…';
      return this.emitState();
    }
    if (this.isProjectAnalyzing(proj.id)) {
      this.issue = '当前项目正在分析素材，分析完成后将自动执行 AI 编排，无需重复点击。';
      return this.emitState();
    }
    const allowed = new Set(checkedIDs);
    const active = activeAnalyzedSources(proj, allowed);
    const totalHighlights = active.reduce((s, x) => s + (x.highlights?.length ?? 0), 0);
    if (active.length === 0) {
      this.issue = '当前勾选的剧集尚未完成 AI 分析，请先点击右上角「开始分析」提取高光片段后再使用 AI 编排。';
      return this.emitState();
    }
    if (
      (proj.candidateScope === '跨集混剪' && totalHighlights < 2) ||
      (proj.candidateScope === '单集独立' && !active.some((s) => (s.highlights?.length ?? 0) >= 2))
    ) {
      this.issue = '已选剧集的高光片段不足 2 段，无法进行 AI 总编导重排。';
      return this.emitState();
    }
    this.issue = '';
    const hasPendingAI = this.taskQueue.some(
      (j) => (j.lane ?? jobLaneForPayload(j.payload)) === 'ai'
    );
    this.message = hasPendingAI
      ? 'AI 编排已加入队列，等待前序 AI 任务完成后自动执行。'
      : '已启动 AI 总编导方案编排…';
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: 'AI 总编导方案编排',
      payload: { kind: 'directMontage', sourceIDs: active.map((s) => s.id) }
    });
  }

  async exportSingle(customDestination?: string | null): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const proj = this.project;
    if (proj.clips.length === 0) return this.emitState();
    const styleLabel = proj.preferredCutStyle ?? '顺剪';
    const candidateTitle = this.resolveCurrentMontageTitle(proj);
    const stem = buildMontageExportStem({
      projectName: proj.name,
      clips: proj.clips,
      sources: proj.sources,
      candidateTitle,
      cutStyle: styleLabel,
      durationSeconds: projectDuration(proj.clips),
      includeProjectName: this.includeProjectNameInExport
    });
    const contentSignature = this.computeMontageSignature(
      proj.clips,
      proj.sources,
      this.displaySettings.exportResolution
    );
    if (!customDestination?.trim() && this.isDuplicateExportSubmit(`exportSingle:${proj.id}:${contentSignature}`)) {
      this.message = '该成片导出任务已加入队列，请勿重复点击。';
      return this.emitState();
    }
    let dest = customDestination?.trim() || '';
    if (dest) {
      dest = this.validateExportDestinationPath(dest, ['.mp4', '.mov'], '混剪成片');
    } else {
      const moduleDir = this.getModuleExportDir('montage', proj);
      fs.mkdirSync(moduleDir, { recursive: true });
      dest = uniqueExportPath(moduleDir, stem, 'mp4', this.collectReservedExportPaths());
    }
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `导出混剪成片：${pathBasename(dest)}`,
      payload: {
        kind: 'exportSingle',
        clips: structuredClone(proj.clips),
        sourcesSnapshot: structuredClone(proj.sources),
        destination: dest,
        styleLabel,
        resolution: this.displaySettings.exportResolution,
        contentSignature
      }
    });
  }

  enqueueBatchExport(
    candidateIDs: string[],
    resolution: ExportResolution,
    options?: { customParentDir?: string | null; batchName?: string | null }
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const chosen = proj.montageCandidates.filter((c) => candidateIDs.includes(c.id));
    if (chosen.length === 0) return this.emitState();
    const batchSig = `exportBatch:${proj.id}:${chosen.map((c) => c.id).join(',')}:${resolution}`;
    if (this.isDuplicateExportSubmit(batchSig)) {
      this.message = '批量导出任务已加入队列，请勿重复点击。';
      return this.emitState();
    }
    const parentDir = options?.customParentDir?.trim()
      ? this.validateExportParentDir(options.customParentDir)
      : this.getModuleExportDir('montage', proj);
    fs.mkdirSync(parentDir, { recursive: true });
    const defaultBatchName = buildMontageBatchFolderName({
      scope: proj.candidateScope,
      candidates: chosen,
      sources: proj.sources
    });
    const folder = uniqueSubfolderPath(
      parentDir,
      options?.batchName?.trim() || defaultBatchName,
      this.collectReservedExportPaths()
    );
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `混剪批量导出 ${chosen.length} 套方案`,
      payload: {
        kind: 'exportBatch',
        candidates: structuredClone(chosen),
        sourcesSnapshot: structuredClone(proj.sources),
        folder,
        projectBaseName: proj.name,
        resolution,
        includeProjectName: this.includeProjectNameInExport
      }
    });
  }

  async sendMontageToEffects(): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const projectID = proj.id;
    if (proj.clips.length === 0) return this.emitState();
    const styleLabel = proj.preferredCutStyle ?? '顺剪';
    const contentSignature = this.computeMontageSignature(
      proj.clips,
      proj.sources,
      this.displaySettings.exportResolution
    );
    if (this.isDuplicateExportSubmit(`sendMontageToEffects:${proj.id}:${contentSignature}`)) {
      this.message = '正在送入特效台，请勿重复点击。';
      return this.emitState();
    }

    // Smart reuse: if exact same timeline & resolution was already exported and exists on disk, reuse in 0s
    const reusable = this.findReusableExport(proj, contentSignature);
    if (reusable) {
      try {
        const subCfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
        const remappedCues = remapMontageDialoguesToSubtitleCues(
          proj.clips,
          proj.sources,
          proj.translationTarget,
          subCfg.workMode
        );
        const effItem = await this.ensureEffectsItemFromVideo(
          proj,
          reusable.path,
          '混剪高光',
          null,
          remappedCues
        );
        // Re-verify project still exists after async probe (QA-P2-03)
        const liveProj = this.projectByID(projectID);
        if (!liveProj) return this.emitState();
        this.setLastExportTarget(reusable.path, false, 'montage');
        liveProj.updatedAt = Date.now();
        this.persist();
        const subHint = remappedCues.length > 0 ? `，自动带入 ${remappedCues.length} 条字幕` : '';
        this.message = `已 0 秒复用已有混剪成片送入特效台：「${effItem.name}」（无需重复渲染${subHint}）。`;
        return this.emitState();
      } catch {
        // Fallback to fresh render if existing file cannot be probed
      }
    }

    // Re-verify project was not deleted while reusable probe ran (QA-P2-03)
    const liveProjForRender = this.projectByID(projectID);
    if (!liveProjForRender || liveProjForRender.clips.length === 0) return this.emitState();

    const moduleDir = this.getModuleExportDir('montage', liveProjForRender);
    fs.mkdirSync(moduleDir, { recursive: true });
    const stem = buildMontageExportStem({
      projectName: liveProjForRender.name,
      clips: liveProjForRender.clips,
      sources: liveProjForRender.sources,
      candidateTitle: this.resolveCurrentMontageTitle(liveProjForRender),
      cutStyle: styleLabel,
      durationSeconds: projectDuration(liveProjForRender.clips),
      includeProjectName: this.includeProjectNameInExport
    });
    const dest = uniqueExportPath(moduleDir, stem, 'mp4', this.collectReservedExportPaths());
    return this.enqueueJob({
      id: makeUUID(),
      projectID: liveProjForRender.id,
      projectName: liveProjForRender.name,
      title: `导出并送入特效台：${pathBasename(dest)}`,
      payload: {
        kind: 'renderAndSendToEffects',
        clips: structuredClone(proj.clips),
        sourcesSnapshot: structuredClone(proj.sources),
        destination: dest,
        styleLabel,
        resolution: this.displaySettings.exportResolution,
        contentSignature
      }
    });
  }

  async sendExportRecordToEffects(record: ExportRecord, projectID: string): Promise<StudioStateSnapshot> {
    return await this.sendExportRecordsToEffects([record], projectID);
  }

  async sendExportRecordsToEffects(
    records: ExportRecord[],
    projectID: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const targetProj = this.projectByID(projectID);
    if (!targetProj) {
      this.issue = '目标项目不存在或已被删除。';
      return this.emitState();
    }
    const existing = records.filter((r) => Boolean(r.path) && fs.existsSync(r.path));
    if (existing.length === 0) {
      this.issue = '选中的导出视频文件已移动或删除。';
      return this.emitState();
    }
    this.selectProjectByID(projectID);
    const snap = await this.importExportsToEffects(existing, true, projectID);
    this.message = `已将 ${existing.length} 条成片送入「${targetProj.name}」的特效台。`;
    return snap ? this.emitState() : this.emitState();
  }

  async sendExportRecordsToStitch(
    records: ExportRecord[],
    projectID: string,
    slotID?: string | null
  ): Promise<StudioStateSnapshot> {
    if (this.locked || !Array.isArray(records)) return this.emitState();
    const targetProj = this.projectByID(projectID);
    if (!targetProj) {
      this.issue = '目标项目不存在或已被删除。';
      return this.emitState();
    }
    const existing = records.filter(
      (r) =>
        Boolean(r?.path) &&
        !isUncPath(r.path) &&
        !isSymlinkPath(r.path) &&
        this.isAuthorizedInputPath(r.path) &&
        fs.existsSync(r.path)
    );
    if (existing.length === 0) {
      this.issue = '选中的导出视频文件已移动或删除。';
      return this.emitState();
    }
    const slots = targetProj.stitch.slots;
    if (slots.length === 0) {
      this.issue = '目标项目的拼接台暂无可用槽位，请先在拼接台添加槽位。';
      return this.emitState();
    }
    const targetSlot =
      (slotID ? slots.find((s) => s.id === slotID) : undefined) ??
      slots.find((s) => /高光|剧情|正片|中段/.test(s.name)) ??
      slots[0];
    this.selectProjectByID(projectID);
    return await this.importExportsToStitchSlot(existing, targetSlot.id);
  }

  // ==========================================================================
  // Stitch Workbench Operations
  // ==========================================================================

  private applyRegenerateStitch(proj: Project): void {
    proj.stitch.combinations = StitchCombiner.generate({
      slots: proj.stitch.slots,
      mode: proj.stitch.generationMode,
      randomCount: proj.stitch.randomCount
    });
  }

  private applySyncStitchItemInPlace(
    proj: Project,
    slotID: string,
    updatedItem: StitchItem
  ): void {
    for (const combo of proj.stitch.combinations) {
      for (const seg of combo.segments) {
        if (seg.slotID === slotID && seg.item.id === updatedItem.id) {
          seg.item = structuredClone(updatedItem);
        }
      }
    }
  }

  applyStitchTemplate(
    template: StitchStructureTemplate,
    preserveMatchingItems = false
  ): StudioStateSnapshot {
    const proj = this.project;
    const tpl = getBuiltinStitchTemplate(template);
    const preserveHint = preserveMatchingItems ? '并保留同名槽位视频' : '';
    this.recordStitchMutation(
      proj.id,
      '切换槽位模板',
      `已套用内置模版「${tpl.name}」${preserveHint}（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        target.stitch.slots = makeSlotsFromSpecs(
          tpl.slots,
          target.stitch.slots,
          preserveMatchingItems
        );
        target.stitch.activeTemplateID = tpl.id;
        target.stitch.activeTemplateName = tpl.name;
        target.stitch.activeTemplateKind = 'builtin';
        if (preserveMatchingItems) {
          this.applyRegenerateStitch(target);
        } else {
          target.stitch.combinations = [];
        }
      }
    );
    return this.emitState();
  }

  saveCustomStitchTemplate(params: {
    id?: string | null;
    name: string;
    description?: string;
    slots: StitchTemplateSlotSpec[];
    applyAfterSave?: boolean;
    preserveMatchingItems?: boolean;
  }): StudioStateSnapshot {
    if (this.locked || !params || typeof params !== 'object') return this.emitState();
    const cleanName = safeTrimmedString(params.name, 80);
    if (!cleanName) {
      this.issue = '请填写自定义模版名称。';
      return this.emitState();
    }
    const cleanSlots = sanitizeTemplateSlotSpecs(params.slots ?? []);
    if (cleanSlots.length === 0) {
      this.issue = '自定义模版至少需要 1 个有效槽位。';
      return this.emitState();
    }
    const cleanDesc = safeTrimmedString(params.description, 300);
    if (!this.library.sharedStitchTemplates) this.library.sharedStitchTemplates = [];
    const now = Date.now();
    const existing = params.id
      ? this.library.sharedStitchTemplates.find((t) => t.id === params.id)
      : undefined;

    let savedID: string;
    if (existing) {
      existing.name = cleanName;
      existing.description = cleanDesc;
      existing.slots = cleanSlots;
      existing.updatedAt = now;
      savedID = existing.id;
      for (const p of this.library.projects) {
        if (p.stitch.activeTemplateID === existing.id) {
          p.stitch.activeTemplateName = cleanName;
        }
      }
    } else {
      savedID = makeUUID();
      this.library.sharedStitchTemplates.unshift({
        id: savedID,
        name: cleanName,
        description: cleanDesc,
        slots: cleanSlots,
        createdAt: now,
        updatedAt: now
      });
    }

    if (params.applyAfterSave) {
      const proj = this.project;
      const preserve = Boolean(params.preserveMatchingItems);
      const changed = this.recordStitchMutation(
        proj.id,
        '套用自定义模版',
        `已${existing ? '更新' : '创建'}并套用自定义模版「${cleanName}」（${cleanSlots.length} 个槽位，可用 ${this.undoShortcutLabel()} 撤销）。`,
        (target) => {
          target.stitch.slots = makeSlotsFromSpecs(cleanSlots, target.stitch.slots, preserve);
          target.stitch.activeTemplateID = savedID;
          target.stitch.activeTemplateName = cleanName;
          target.stitch.activeTemplateKind = 'custom';
          if (preserve) {
            this.applyRegenerateStitch(target);
          } else {
            target.stitch.combinations = [];
          }
        }
      );
      if (!changed) {
        this.persist();
        this.message = `已${existing ? '更新' : '保存'}自定义模版「${cleanName}」（${cleanSlots.length} 个槽位）。`;
      }
    } else {
      this.persist();
      this.message = `已${existing ? '更新' : '保存'}自定义模版「${cleanName}」（${cleanSlots.length} 个槽位）。`;
    }
    return this.emitState();
  }

  applyCustomStitchTemplate(
    templateID: string,
    preserveMatchingItems = false
  ): StudioStateSnapshot {
    const tpl = (this.library.sharedStitchTemplates ?? []).find((t) => t.id === templateID);
    if (!tpl) {
      this.issue = '未找到指定的自定义模版。';
      return this.emitState();
    }
    const proj = this.project;
    const preserveHint = preserveMatchingItems ? '并保留同名槽位视频' : '';
    this.recordStitchMutation(
      proj.id,
      '套用自定义模版',
      `已套用自定义模版「${tpl.name}」${preserveHint}（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        target.stitch.slots = makeSlotsFromSpecs(
          tpl.slots,
          target.stitch.slots,
          preserveMatchingItems
        );
        target.stitch.activeTemplateID = tpl.id;
        target.stitch.activeTemplateName = tpl.name;
        target.stitch.activeTemplateKind = 'custom';
        if (preserveMatchingItems) {
          this.applyRegenerateStitch(target);
        } else {
          target.stitch.combinations = [];
        }
      }
    );
    return this.emitState();
  }

  duplicateCustomStitchTemplate(templateID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const tpl = (this.library.sharedStitchTemplates ?? []).find((t) => t.id === templateID);
    if (!tpl) return this.emitState();
    const now = Date.now();
    const copyName = `${tpl.name} 副本`;
    this.library.sharedStitchTemplates.unshift({
      id: makeUUID(),
      name: copyName,
      description: tpl.description,
      slots: structuredClone(tpl.slots),
      createdAt: now,
      updatedAt: now
    });
    this.persist();
    this.message = `已复制自定义模版「${copyName}」。`;
    return this.emitState();
  }

  deleteCustomStitchTemplate(templateID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const existing = (this.library.sharedStitchTemplates ?? []).find((t) => t.id === templateID);
    if (!existing) return this.emitState();
    this.library.sharedStitchTemplates = (this.library.sharedStitchTemplates ?? []).filter(
      (t) => t.id !== templateID
    );
    for (const p of this.library.projects) {
      if (p.stitch.activeTemplateID === templateID) {
        p.stitch.activeTemplateID = null;
        p.stitch.activeTemplateName = null;
        p.stitch.activeTemplateKind = null;
      }
    }
    this.persist();
    this.message = `已删除自定义模版「${existing.name}」。`;
    return this.emitState();
  }

  addStitchSlot(
    name: string,
    requirement?: string,
    recommendedPoolCategory?: StitchPoolCategory
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const rawTrimmed = typeof name === 'string' ? name.trim() : '';
    if (!rawTrimmed) {
      this.issue = '槽位名称不能为空。';
      return this.emitState();
    }
    const finalName = Array.from(rawTrimmed).slice(0, 60).join('').trim();
    const cleanReq = Array.from(typeof requirement === 'string' ? requirement.trim() : '')
      .slice(0, 200)
      .join('')
      .trim();
    this.recordStitchMutation(proj.id, '新增槽位', `已新增槽位「${finalName}」。`, (target) => {
      target.stitch.slots.push({
        id: makeUUID(),
        name: finalName,
        ...(cleanReq ? { requirement: cleanReq } : {}),
        ...(recommendedPoolCategory ? { recommendedPoolCategory } : {}),
        items: []
      });
      this.applyRegenerateStitch(target);
    });
    return this.emitState();
  }

  renameStitchSlot(slotID: string, name: string): StudioStateSnapshot {
    return this.updateStitchSlotMeta(slotID, { name });
  }

  updateStitchSlotMeta(
    slotID: string,
    patch: {
      name?: string;
      requirement?: string;
      recommendedPoolCategory?: StitchPoolCategory | null;
    }
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    if (!slot) return this.emitState();
    const nextName = patch.name !== undefined ? safeTrimmedString(patch.name, 60) : undefined;
    if (patch.name !== undefined && !nextName) return this.emitState();

    this.recordStitchMutation(proj.id, '编辑槽位信息', '', (target) => {
      const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
      if (!targetSlot) return;
      if (nextName !== undefined && nextName !== targetSlot.name) {
        targetSlot.name = nextName;
        for (const combo of target.stitch.combinations) {
          for (const seg of combo.segments) {
            if (seg.slotID === slotID) seg.slotName = nextName;
          }
        }
      }
      if (patch.requirement !== undefined) {
        const cleanReq = safeTrimmedString(patch.requirement, 200);
        if (cleanReq) {
          targetSlot.requirement = cleanReq;
        } else {
          delete targetSlot.requirement;
        }
      }
      if (patch.recommendedPoolCategory !== undefined) {
        if (patch.recommendedPoolCategory) {
          targetSlot.recommendedPoolCategory = patch.recommendedPoolCategory;
        } else {
          delete targetSlot.recommendedPoolCategory;
        }
      }
    });
    return this.emitState();
  }

  clearStitchSlotItems(slotID: string): StudioStateSnapshot {
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    if (!slot || slot.items.length === 0) return this.emitState();
    this.recordStitchMutation(
      proj.id,
      '清空槽位素材',
      `已清空「${slot.name}」的 ${slot.items.length} 条视频（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
        if (!targetSlot) return;
        targetSlot.items = [];
        this.applyRegenerateStitch(target);
      }
    );
    return this.emitState();
  }

  moveStitchSlot(slotID: string, delta: -1 | 1): StudioStateSnapshot {
    const proj = this.project;
    const slots = proj.stitch.slots;
    const idx = slots.findIndex((s) => s.id === slotID);
    const next = idx + delta;
    if (idx < 0 || next < 0 || next >= slots.length) return this.emitState();
    this.recordStitchMutation(proj.id, '调整槽位顺序', '', (target) => {
      const s = target.stitch.slots;
      const curIdx = s.findIndex((item) => item.id === slotID);
      const nextIdx = curIdx + delta;
      if (curIdx < 0 || nextIdx < 0 || nextIdx >= s.length) return;
      [s[curIdx], s[nextIdx]] = [s[nextIdx], s[curIdx]];
      this.applyRegenerateStitch(target);
    });
    return this.emitState();
  }

  removeStitchSlot(slotID: string): StudioStateSnapshot {
    const proj = this.project;
    if (proj.stitch.slots.length <= 1) return this.emitState();
    if (!proj.stitch.slots.some((s) => s.id === slotID)) return this.emitState();
    this.recordStitchMutation(
      proj.id,
      '删除槽位',
      `已删除槽位（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        if (target.stitch.slots.length <= 1) return;
        target.stitch.slots = target.stitch.slots.filter((s) => s.id !== slotID);
        this.applyRegenerateStitch(target);
      }
    );
    return this.emitState();
  }

  async importPathsToStitchSlot(paths: string[], slotID: string): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const slot = this.project.stitch.slots.find((s) => s.id === slotID);
    if (!slot) return this.emitState();
    const expanded = this.expandVideoPaths(paths);
    const newItems: StitchItem[] = [];
    const failedFiles: Array<{ name: string; reason: string }> = [];
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const filePath of expanded) {
        try {
          const info = await inspectVideo(filePath);
          newItems.push({
            id: makeUUID(),
            name: pathStem(filePath),
            sourceBadge: '本地素材',
            payload: {
              kind: 'videoFile',
              path: filePath,
              width: info.width,
              height: info.height,
              rawDuration: info.duration,
              audioTrack: info.audio ?? null
            },
            trimStart: 0,
            trimEnd: info.duration,
            muted: false,
            enabled: true
          });
        } catch (err) {
          const base = path.basename(filePath);
          failedFiles.push({ name: base, reason: this.formatFriendlyMediaError(err, base) });
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }
    if (newItems.length > 0) {
      let slotName = slot.name;
      const changed = this.recordStitchMutation(projectID, '导入本地素材', '', (target) => {
        const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
        if (!targetSlot) return;
        slotName = targetSlot.name;
        targetSlot.items.push(...newItems);
        this.applyRegenerateStitch(target);
      });
      if (changed) {
        this.bumpMediaPathRevision();
        this.message = `已导入 ${newItems.length} 条素材到「${slotName}」。`;
      }
    }
    return this.emitState();
  }

  async importMediaFilesToStitchSlot(
    files: LocalMediaFile[],
    slotID: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const slot = this.project.stitch.slots.find((s) => s.id === slotID);
    if (!slot) return this.emitState();
    const newItems: StitchItem[] = [];
    const failedFiles: Array<{ name: string; reason: string }> = [];
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const file of files) {
        if (!file?.path || !this.isAuthorizedInputPath(file.path)) {
          failedFiles.push({
            name: file?.fileName || '未知文件',
            reason: '出于安全限制，该素材路径未获得授权。'
          });
          continue;
        }
        try {
          const info = await inspectVideo(file.path);
          newItems.push({
            id: makeUUID(),
            name: pathStem(file.path),
            sourceBadge: '素材库',
            payload: {
              kind: 'videoFile',
              path: file.path,
              width: info.width,
              height: info.height,
              rawDuration: info.duration,
              audioTrack: info.audio ?? null
            },
            trimStart: 0,
            trimEnd: info.duration,
            muted: false,
            enabled: true
          });
        } catch (err) {
          failedFiles.push({
            name: file.fileName,
            reason: this.formatFriendlyMediaError(err, file.fileName)
          });
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }
    if (newItems.length > 0) {
      let slotName = slot.name;
      const changed = this.recordStitchMutation(projectID, '从素材库导入', '', (target) => {
        const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
        if (!targetSlot) return;
        slotName = targetSlot.name;
        targetSlot.items.push(...newItems);
        this.applyRegenerateStitch(target);
      });
      if (changed) {
        this.bumpMediaPathRevision();
        if (newItems.length === files.length) {
          this.setIssueIfUnlocked('');
        }
        this.message = `已从素材库送入 ${newItems.length} 条到「${slotName}」。`;
      }
    }
    return this.emitState();
  }

  async importExportsToStitchSlot(
    records: ExportRecord[],
    slotID: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked || !Array.isArray(records)) return this.emitState();
    const projectID = this.project.id;
    const slot = this.project.stitch.slots.find((s) => s.id === slotID);
    if (!slot) return this.emitState();
    const newItems: StitchItem[] = [];
    let blockedUnauthorized = 0;
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const rec of records) {
        if (
          !rec?.path ||
          typeof rec.path !== 'string' ||
          isUncPath(rec.path) ||
          isSymlinkPath(rec.path) ||
          isSensitiveAppMetadataFile(rec.path) ||
          !this.isAuthorizedInputPath(rec.path)
        ) {
          blockedUnauthorized += 1;
          continue;
        }
        if (!fs.existsSync(rec.path)) continue;
        try {
          const info = await inspectVideo(rec.path);
          newItems.push({
            id: makeUUID(),
            name: rec.title,
            sourceBadge: '已导出成品',
            payload: {
              kind: 'videoFile',
              path: rec.path,
              width: info.width,
              height: info.height,
              rawDuration: info.duration,
              audioTrack: info.audio ?? null
            },
            trimStart: 0,
            trimEnd: info.duration,
            muted: false,
            enabled: true
          });
        } catch {
          // skip
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (newItems.length > 0) {
      let slotName = slot.name;
      const changed = this.recordStitchMutation(projectID, '导入本剧成品', '', (target) => {
        const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
        if (!targetSlot) return;
        slotName = targetSlot.name;
        targetSlot.items.push(...newItems);
        this.applyRegenerateStitch(target);
      });
      if (changed) {
        this.bumpMediaPathRevision();
        this.message = `已从成品库加入 ${newItems.length} 条到「${slotName}」。`;
      }
    } else if (blockedUnauthorized > 0) {
      this.setIssueIfUnlocked('出于安全限制，未获得授权的视频路径已被拒绝导入拼接槽。');
    }
    return this.emitState();
  }

  addMontageCandidatesToStitchSlot(
    candidates: Array<{ title: string; clips: Clip[] }>,
    slotID: string
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    if (!slot) return this.emitState();
    const srcByID = new Map(proj.sources.map((s) => [s.id, s]));

    const newItems: StitchItem[] = [];
    let skippedOfflineCount = 0;
    for (const cand of candidates) {
      if (cand.clips.length === 0) continue;
      const validClips: Clip[] = [];
      const refsMap = new Map<string, Source>();
      for (const c of cand.clips) {
        const s = srcByID.get(c.source);
        if (!s || !fs.existsSync(s.path)) {
          skippedOfflineCount += 1;
          continue;
        }
        refsMap.set(s.id, s);
        validClips.push(c);
      }
      if (validClips.length === 0) continue;
      const sourceRefs = Array.from(refsMap.values()).map((s) => ({
        id: s.id,
        path: s.path,
        hash: s.hash,
        duration: s.duration,
        width: s.width,
        height: s.height,
        episode: s.episode
      }));
      const rawDur = Math.max(
        0.1,
        validClips.reduce((acc, c) => acc + Math.max(0.1, clipLength(c)), 0)
      );
      newItems.push({
        id: makeUUID(),
        name: cand.title,
        sourceBadge: '混剪台直连',
        payload: {
          kind: 'montage',
          clips: structuredClone(validClips),
          sourceRefs,
          candidateTitle: cand.title
        },
        trimStart: 0,
        trimEnd: rawDur,
        muted: false,
        enabled: true
      });
    }
    if (newItems.length > 0) {
      this.issue = '';
      const skipNote =
        skippedOfflineCount > 0 ? `（已自动跳过 ${skippedOfflineCount} 段离线/失效源片段）` : '';
      this.recordStitchMutation(
        proj.id,
        '导入混剪方案',
        `已直连载入 ${newItems.length} 套混剪方案到「${slot.name}」${skipNote}。`,
        (target) => {
          const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
          if (!targetSlot) return;
          targetSlot.items.push(...newItems);
          this.applyRegenerateStitch(target);
        }
      );
    } else if (skippedOfflineCount > 0) {
      this.issue = '所选混剪方案关联的原视频文件已离线或被移除，请先重连素材后再送入拼接台。';
    }
    return this.emitState();
  }

  toggleStitchItemEnabled(slotID: string, itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    const item = slot?.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    this.recordStitchMutation(proj.id, '切换片段启用状态', '', (target) => {
      const targetItem = target.stitch.slots
        .find((s) => s.id === slotID)
        ?.items.find((i) => i.id === itemID);
      if (!targetItem) return;
      targetItem.enabled = !targetItem.enabled;
      this.applyRegenerateStitch(target);
    });
    return this.emitState();
  }

  toggleStitchItemMuted(slotID: string, itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    const item = slot?.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    this.recordStitchMutation(proj.id, '切换片段静音状态', '', (target) => {
      const targetItem = target.stitch.slots
        .find((s) => s.id === slotID)
        ?.items.find((i) => i.id === itemID);
      if (!targetItem) return;
      targetItem.muted = !targetItem.muted;
      this.applySyncStitchItemInPlace(target, slotID, targetItem);
    });
    return this.emitState();
  }

  updateStitchItemTrim(
    slotID: string,
    itemID: string,
    trimStart: number,
    trimEnd: number
  ): StudioStateSnapshot {
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    const item = slot?.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();

    const raw = stitchItemRawDuration(item);
    const cleanStart = Number.isFinite(trimStart)
      ? Math.max(0, Math.min(Math.max(0, raw - 0.1), trimStart))
      : 0;
    const cleanEnd = Number.isFinite(trimEnd)
      ? Math.max(Math.min(raw, cleanStart + 0.1), Math.min(raw, trimEnd))
      : raw;

    let updatedItem: StitchItem | null = null;
    const changed = this.recordStitchMutation(proj.id, '裁剪片段', '', (target) => {
      const targetItem = target.stitch.slots
        .find((s) => s.id === slotID)
        ?.items.find((i) => i.id === itemID);
      if (!targetItem) return;
      targetItem.trimStart = cleanStart;
      targetItem.trimEnd = cleanEnd;
      this.applySyncStitchItemInPlace(target, slotID, targetItem);
      updatedItem = targetItem;
    });

    if (changed && updatedItem) {
      const eff = stitchItemEffectiveRange(updatedItem);
      const shortcut = this.undoShortcutLabel();
      this.message = eff.isTrimmed
        ? `已裁剪「${(updatedItem as StitchItem).name}」为 ${eff.duration.toFixed(1)}s（可用 ${shortcut} 撤销）。`
        : `已还原「${(updatedItem as StitchItem).name}」完整时长（${eff.duration.toFixed(1)}s，可用 ${shortcut} 撤销）。`;
    }
    return this.emitState();
  }

  removeStitchItem(slotID: string, itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    const item = slot?.items.find((i) => i.id === itemID);
    if (!slot || !item) return this.emitState();
    this.recordStitchMutation(
      proj.id,
      '移除槽位素材',
      `已移除「${item.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
        if (!targetSlot) return;
        targetSlot.items = targetSlot.items.filter((i) => i.id !== itemID);
        this.applyRegenerateStitch(target);
      }
    );
    return this.emitState();
  }

  updateStitchSettings(
    patch: Partial<{
      generationMode: StitchGenerationMode;
      randomCount: number;
      aspectFit: StitchAspectFitMode;
      resolution: ExportResolution;
      normalizeAudio: boolean;
      namingMode: StitchNamingMode;
      dedupProfile: DedupProfile;
      dedupForceReencode: boolean;
    }>,
    regenerate = false
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    this.recordStitchMutation(proj.id, '调整拼接设置', '', (target) => {
      const prevRandomCount =
        Number.isFinite(target.stitch.randomCount) && target.stitch.randomCount >= 1
          ? Math.round(target.stitch.randomCount)
          : 10;
      if (
        patch.generationMode === '全量穷举生成' ||
        patch.generationMode === '随机均衡抽取'
      ) {
        target.stitch.generationMode = patch.generationMode;
      }
      if (patch.aspectFit === '模糊填充' || patch.aspectFit === '居中黑边') {
        target.stitch.aspectFit = patch.aspectFit;
      }
      if (
        patch.resolution === '沿用首段画幅' ||
        patch.resolution === '1080×1920 高清竖屏' ||
        patch.resolution === '720×1280 标准竖屏'
      ) {
        target.stitch.resolution = patch.resolution;
      }
      if (patch.normalizeAudio !== undefined) {
        target.stitch.normalizeAudio = Boolean(patch.normalizeAudio);
      }
      if (patch.namingMode === '溯源全名' || patch.namingMode === '精简序号') {
        target.stitch.namingMode = patch.namingMode;
      }
      if (patch.dedupProfile !== undefined) {
        target.stitch.dedupProfile = normalizeDedupProfile(patch.dedupProfile);
      }
      if (patch.dedupForceReencode !== undefined) {
        target.stitch.dedupForceReencode = Boolean(patch.dedupForceReencode);
      }
      if (patch.randomCount !== undefined) {
        target.stitch.randomCount = Math.round(
          safeFiniteNumber(patch.randomCount, prevRandomCount, 1, 300)
        );
      }
      if (regenerate) {
        this.applyRegenerateStitch(target);
      }
    });
    return this.emitState();
  }

  regenerateStitchCombinations(): StudioStateSnapshot {
    const proj = this.project;
    const readiness = getStitchSlotsReadiness(proj.stitch.slots);
    this.recordStitchMutation(proj.id, '重新生成组合', '', (target) => {
      this.applyRegenerateStitch(target);
    });
    if (!readiness.allReady) {
      const names = readiness.missingSlots.map((s) => s.name).join('、');
      this.message = `还有 ${readiness.missingSlots.length} 个槽位待添加启用视频（${names}），补齐后即可生成组合。`;
    } else {
      this.message = `已生成 ${proj.stitch.combinations.length} 条拼装组合。`;
    }
    return this.emitState();
  }

  toggleStitchComboSelected(comboID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const c = this.project.stitch.combinations.find((x) => x.id === comboID);
    if (c) {
      c.selected = !c.selected;
      this.persist();
    }
    return this.emitState();
  }

  selectAllStitchCombos(selected: boolean): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    for (const c of this.project.stitch.combinations) c.selected = selected;
    this.persist();
    return this.emitState();
  }

  removeStitchCombo(comboID: string): StudioStateSnapshot {
    const proj = this.project;
    if (!proj.stitch.combinations.some((c) => c.id === comboID)) return this.emitState();
    this.recordStitchMutation(
      proj.id,
      '删除拼装组合',
      `已删除拼装组合（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const filtered = target.stitch.combinations.filter((c) => c.id !== comboID);
        filtered.forEach((c, idx) => {
          c.index = idx + 1;
        });
        target.stitch.combinations = filtered;
      }
    );
    return this.emitState();
  }

  saveStitchItemToPool(
    slotID: string,
    itemID: string,
    name: string,
    category: StitchPoolCategory,
    note: string
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const slot = this.project.stitch.slots.find((s) => s.id === slotID);
    const item = slot?.items.find((i) => i.id === itemID);
    if (!item || item.payload.kind !== 'videoFile') {
      this.issue = '混剪直连片段依赖当前剧目原片，请导出成品后再存入跨剧公共素材池。';
      return this.emitState();
    }
    const r = stitchItemEffectiveRange(item);
    this.library.sharedStitchPool.unshift({
      id: makeUUID(),
      name: safeTrimmedString(name, 80) || item.name,
      category,
      note: safeTrimmedString(note, 300),
      path: item.payload.path,
      width: item.payload.width,
      height: item.payload.height,
      rawDuration: item.payload.rawDuration,
      audioTrack: item.payload.audioTrack ?? null,
      trimStart: r.start,
      trimEnd: r.end,
      muted: item.muted,
      createdAt: Date.now()
    });
    this.bumpMediaPathRevision();
    this.persist();
    this.message = `已保存到跨剧公共素材池「${category}」。`;
    return this.emitState();
  }

  async importPathsToSharedPool(
    paths: string[],
    category: StitchPoolCategory,
    note: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const expanded = this.expandVideoPaths(paths);
    const safeNote = safeTrimmedString(note, 300);
    let added = 0;
    for (const filePath of expanded) {
      const existsDup = this.library.sharedStitchPool.some(
        (p) => p.path === filePath && p.category === category
      );
      if (existsDup) continue;
      try {
        const info = await inspectVideo(filePath);
        this.library.sharedStitchPool.unshift({
          id: makeUUID(),
          name: pathStem(filePath),
          category,
          note: safeNote,
          path: filePath,
          width: info.width,
          height: info.height,
          rawDuration: info.duration,
          audioTrack: info.audio ?? null,
          trimStart: 0,
          trimEnd: info.duration,
          muted: false,
          createdAt: Date.now()
        });
        added += 1;
      } catch {
        // skip
      }
    }
    if (added > 0) {
      this.bumpMediaPathRevision();
      this.persist();
      this.message = `已导入 ${added} 项公共素材到「${category}」。`;
    }
    return this.emitState();
  }

  insertSharedPoolItemToSlot(presetID: string, slotID: string): StudioStateSnapshot {
    return this.insertSharedPoolItemsToSlot([presetID], slotID);
  }

  /** Atomic batch insert from shared stitch pool as a single Undo step (BUG-042). */
  insertSharedPoolItemsToSlot(presetIDs: string[], slotID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const slot = proj.stitch.slots.find((s) => s.id === slotID);
    if (!slot || !Array.isArray(presetIDs) || presetIDs.length === 0) return this.emitState();
    const presets = presetIDs
      .map((id) => this.library.sharedStitchPool.find((p) => p.id === id))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    if (presets.length === 0) return this.emitState();
    const label =
      presets.length === 1
        ? `已插入「${presets[0].name}」到「${slot.name}」。`
        : `已批量插入 ${presets.length} 条公共素材到「${slot.name}」。`;
    this.recordStitchMutation(proj.id, '插入公共素材', label, (target) => {
      const targetSlot = target.stitch.slots.find((s) => s.id === slotID);
      if (!targetSlot) return;
      for (const preset of presets) {
        targetSlot.items.push({
          id: makeUUID(),
          name: preset.name,
          sourceBadge: '公共素材池',
          payload: {
            kind: 'videoFile',
            path: preset.path,
            width: preset.width,
            height: preset.height,
            rawDuration: preset.rawDuration,
            audioTrack: preset.audioTrack ?? null
          },
          trimStart: preset.trimStart,
          trimEnd: preset.trimEnd,
          muted: preset.muted,
          enabled: true
        });
      }
      this.applyRegenerateStitch(target);
    });
    return this.emitState();
  }

  removeSharedPoolItem(presetID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.library.sharedStitchPool = this.library.sharedStitchPool.filter((p) => p.id !== presetID);
    this.persist();
    return this.emitState();
  }

  enqueueStitchBatchExport(
    customParentDir?: string | null,
    batchName?: string | null
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const selected = proj.stitch.combinations.filter((c) => c.selected);
    if (selected.length === 0) return this.emitState();
    const stitchSig = `exportStitchBatch:${proj.id}:${selected.map((c) => c.id).join(',')}:${proj.stitch.resolution}`;
    if (this.isDuplicateExportSubmit(stitchSig)) {
      this.message = '拼接批量导出任务已加入队列，请勿重复点击。';
      return this.emitState();
    }

    const parentDir = customParentDir?.trim()
      ? this.validateExportParentDir(customParentDir)
      : this.getModuleExportDir('stitch', proj);
    fs.mkdirSync(parentDir, { recursive: true });
    const defaultBatchName = buildStitchBatchFolderName({
      templateName: proj.stitch.activeTemplateName,
      count: selected.length
    });
    const subFolder = uniqueSubfolderPath(
      parentDir,
      batchName?.trim() || defaultBatchName,
      this.collectReservedExportPaths()
    );
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `拼接批量导出 ${selected.length} 条`,
      payload: {
        kind: 'exportStitchBatch',
        comboIDs: selected.map((c) => c.id),
        combinations: structuredClone(selected),
        sourcesSnapshot: structuredClone(proj.sources),
        namingMode: proj.stitch.namingMode,
        activeTemplateName: proj.stitch.activeTemplateName,
        projectName: proj.name,
        folder: subFolder,
        resolution: proj.stitch.resolution,
        aspectFit: proj.stitch.aspectFit,
        normalizeAudio: proj.stitch.normalizeAudio,
        includeProjectName: this.includeProjectNameInExport,
        dedupProfile: normalizeDedupProfile(proj.stitch.dedupProfile),
        dedupForceReencode: Boolean(proj.stitch.dedupForceReencode)
      }
    });
  }

  // ==========================================================================
  // Effects Studio Operations
  // ==========================================================================

  private getEffectsEvents(item: EffectsVideoItem | undefined): EffectsEvent[] {
    if (!item) return [];
    if (item.customEvents) return item.customEvents;
    return EffectsScheduleEngine.generateEvents(item.duration, this.project.effects.config);
  }

  setEffectsMode(mode: EffectsMode): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.project.effects.mode = mode;
    this.project.updatedAt = Date.now();
    this.persist();
    return this.emitState();
  }

  async importPathsToEffects(paths: string[]): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const expanded = this.expandVideoPaths(paths);
    const inspectedItems: EffectsVideoItem[] = [];
    const failedFiles: Array<{ name: string; reason: string }> = [];
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const filePath of expanded) {
        try {
          const info = await inspectEffectOverlay(filePath);
          inspectedItems.push({
            id: makeUUID(),
            name: pathStem(filePath),
            path: filePath,
            width: info.width,
            height: info.height,
            duration: info.duration,
            audioTrack: info.audioStreamIndex,
            sourceBadge: '本地导入',
            selectedForBatch: true,
            customEvents: null
          });
        } catch (err) {
          const base = path.basename(filePath);
          failedFiles.push({ name: base, reason: this.formatFriendlyMediaError(err, base) });
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }
    if (inspectedItems.length > 0) {
      this.recordEffectsMutation(projectID, '导入视频到特效台', '', (liveProj) => {
        for (const item of inspectedItems) {
          liveProj.effects.items.unshift(item);
        }
        liveProj.effects.selectedItemID = inspectedItems[0].id;
      });
      this.bumpMediaPathRevision();
    }
    return this.emitState();
  }

  async importExportsToEffects(
    records: ExportRecord[],
    _switchModule: boolean,
    explicitProjectID?: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = explicitProjectID ?? this.project.id;
    const inspectedItems: EffectsVideoItem[] = [];
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const rec of records) {
        if (!rec?.path || !this.isAuthorizedInputPath(rec.path) || !fs.existsSync(rec.path)) continue;
        try {
          const info = await inspectEffectOverlay(rec.path);
          inspectedItems.push({
            id: makeUUID(),
            name: rec.title,
            path: rec.path,
            width: info.width,
            height: info.height,
            duration: info.duration,
            audioTrack: info.audioStreamIndex,
            sourceBadge: '成品库',
            selectedForBatch: true,
            customEvents: null
          });
        } catch {
          // skip
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (inspectedItems.length > 0) {
      this.recordEffectsMutation(projectID, '从成品库导入视频到特效台', '', (liveProj) => {
        for (const item of inspectedItems) {
          liveProj.effects.items.unshift(item);
        }
        liveProj.effects.selectedItemID = inspectedItems[0].id;
      });
      this.bumpMediaPathRevision();
    }
    return this.emitState();
  }

  selectEffectsItem(itemID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.project.effects.selectedItemID = itemID;
    this.persist();
    return this.emitState();
  }

  toggleEffectsBatchSelection(itemID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const it = this.project.effects.items.find((i) => i.id === itemID);
    if (it) {
      it.selectedForBatch = !it.selectedForBatch;
      this.persist();
    }
    return this.emitState();
  }

  setAllEffectsBatchSelection(selected: boolean): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    for (const it of this.project.effects.items) it.selectedForBatch = selected;
    this.persist();
    return this.emitState();
  }

  removeEffectsItem(itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const victim = proj.effects.items.find((i) => i.id === itemID);
    if (!victim) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      `移除视频「${victim.name}」`,
      `已移除视频「${victim.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        target.effects.items = target.effects.items.filter((i) => i.id !== itemID);
        target.effects.layers = target.effects.layers.filter(
          (l) => !(l.scope === 'videoOnly' && l.ownerVideoID === itemID)
        );
        if (
          target.effects.selectedLayerID &&
          !target.effects.layers.some((l) => l.id === target.effects.selectedLayerID)
        ) {
          target.effects.selectedLayerID =
            target.effects.layers[target.effects.layers.length - 1]?.id ?? null;
        }
        if (target.effects.selectedItemID === itemID) {
          target.effects.selectedItemID = target.effects.items[0]?.id ?? null;
        }
      }
    );
    return this.emitState();
  }

  async importPathsToEffectsOverlay(paths: string[]): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const expanded = this.expandVideoPaths(paths);
    const inspectedOverlays: EffectsOverlayVideoItem[] = [];
    const failedFiles: Array<{ name: string; reason: string }> = [];
    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const filePath of expanded) {
        try {
          const info = await inspectEffectOverlay(filePath);
          inspectedOverlays.push({
            id: makeUUID(),
            name: pathStem(filePath),
            path: filePath,
            width: info.width,
            height: info.height,
            duration: info.duration,
            audioTrack: info.audioStreamIndex,
            hasAlpha: info.hasAlpha,
            codecName: info.codecName,
            sourceBadge: '外部导入',
            selectedForBatch: true,
            trimStart: 0,
            trimEnd: null
          });
        } catch (err) {
          const base = path.basename(filePath);
          failedFiles.push({ name: base, reason: this.formatFriendlyMediaError(err, base) });
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }
    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }
    if (inspectedOverlays.length > 0) {
      this.recordEffectsMutation(projectID, '导入特效叠加素材', '', (liveProj) => {
        for (const ov of inspectedOverlays) {
          liveProj.effects.overlayItems.unshift(ov);
        }
        liveProj.effects.selectedOverlayItemID = inspectedOverlays[0].id;
        liveProj.effects.mode = '特效视频叠加';
      });
      this.bumpMediaPathRevision();
    }
    return this.emitState();
  }

  async importMediaFilesToEffectsOverlay(
    files: LocalMediaFile[],
    _switchToEffects: boolean
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const projectID = this.project.id;
    const meta = this.ensureEffectsPoolMeta();
    const failedFiles: Array<{ name: string; reason: string }> = [];
    const prepared: Array<{
      file: LocalMediaFile;
      tags: string[];
      overlayItem?: EffectsOverlayVideoItem;
      audioDur?: number;
      imgDims?: { width: number; height: number };
      videoInfo?: Awaited<ReturnType<typeof inspectEffectOverlay>>;
    }> = [];

    this.activeAsyncImports += 1;
    const releaseProjLock = this.acquireAuxiliaryProjectLock(projectID);
    try {
      for (const file of files) {
        if (!file?.path || !this.isAuthorizedInputPath(file.path) || !fs.existsSync(file.path)) continue;
        try {
          const tags = this.resolveTagsForMediaFile(file);
          if (file.kind === 'video') {
            const info = await inspectEffectOverlay(file.path);
            const ov: EffectsOverlayVideoItem = {
              id: makeUUID(),
              name: pathStem(file.path),
              path: file.path,
              width: info.width,
              height: info.height,
              duration: info.duration,
              audioTrack: info.audioStreamIndex,
              hasAlpha: info.hasAlpha,
              codecName: info.codecName,
              sourceBadge: file.folderLabel || '素材库',
              selectedForBatch: true,
              trimStart: 0,
              trimEnd: null
            };
            prepared.push({ file, tags, overlayItem: ov, videoInfo: info });
          } else if (file.kind === 'image') {
            const imgCheck = validateImageMagicBytes(file.path);
            if (!imgCheck.valid) {
              throw new Error(imgCheck.reason || '图片格式校验失败');
            }
            const dims = await this.getLocalImageDimensionsInternal(file.path);
            if (!dims) {
              throw new Error('图片文件已损坏或无法解析尺寸');
            }
            prepared.push({ file, tags, imgDims: dims });
          } else if (file.kind === 'audio') {
            const audioDur = await this.probeAudioDurationInternal(file.path);
            if (!Number.isFinite(audioDur) || audioDur <= 0) {
              throw new Error('音频文件损坏或不包含有效音轨');
            }
            prepared.push({ file, tags, audioDur: Math.max(0.5, audioDur) });
          }
        } catch (err) {
          failedFiles.push({
            name: file.fileName,
            reason: this.formatFriendlyMediaError(err, file.fileName)
          });
        }
      }
    } finally {
      releaseProjLock();
      this.activeAsyncImports = Math.max(0, this.activeAsyncImports - 1);
    }

    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }

    if (prepared.length > 0) {
      // Atomic mutation: overlayItems + layers + mode updated together in ONE undo step (BUG-023)
      const changed = this.recordEffectsMutation(
        projectID,
        '从素材库添加特效',
        `已从素材库添加 ${prepared.length} 项特效（可用 ${this.undoShortcutLabel()} 撤销）。`,
        (liveProj) => {
          const eff = liveProj.effects;
          let firstOverlayID: string | null = null;
          let lastLayerID: string | null = null;
          for (const entry of prepared) {
            if (entry.overlayItem) {
              eff.overlayItems.unshift(entry.overlayItem);
              if (!firstOverlayID) firstOverlayID = entry.overlayItem.id;
            }
            let layer: EffectsLayer;
            if (entry.file.kind === 'audio') {
              layer = createAudioSFXLayer({
                existingLayers: eff.layers,
                name: pathStem(entry.file.fileName),
                startTime: 0,
                duration: entry.audioDur!,
                audioPath: entry.file.path
              });
            } else if (entry.file.kind === 'image') {
              layer = createMediaEffectLayer({
                name: pathStem(entry.file.fileName),
                mediaPath: entry.file.path,
                mediaKind: 'image',
                width: entry.imgDims!.width,
                height: entry.imgDims!.height,
                duration: 4.5,
                hasAlpha:
                  entry.file.fileExtension.toLowerCase() === 'png' ||
                  entry.file.fileExtension.toLowerCase() === 'webp',
                tags: entry.tags,
                tagPresets: meta.tagPresets,
                tagCatalog: meta.tagCatalog,
                existingLayers: eff.layers,
                startTime: 0
              });
            } else {
              const info = entry.videoInfo!;
              layer = createMediaEffectLayer({
                name: pathStem(entry.file.fileName),
                mediaPath: entry.file.path,
                mediaKind: 'video',
                width: info.width,
                height: info.height,
                duration: info.duration,
                hasAlpha: info.hasAlpha,
                codecName: info.codecName,
                audioTrack: info.audioTrackOrdinal,
                tags: entry.tags,
                tagPresets: meta.tagPresets,
                tagCatalog: meta.tagCatalog,
                existingLayers: eff.layers,
                startTime: 0
              });
            }
            eff.layers.push(layer);
            lastLayerID = layer.id;
          }
          if (firstOverlayID) {
            eff.selectedOverlayItemID = firstOverlayID;
            eff.mode = '特效视频叠加';
          }
          if (lastLayerID) {
            eff.selectedLayerID = lastLayerID;
          }
        }
      );
      if (changed) {
        this.bumpMediaPathRevision();
      }
    }
    return this.emitState();
  }

  selectEffectsOverlayItem(overlayID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.project.effects.selectedOverlayItemID = overlayID;
    this.persist();
    return this.emitState();
  }

  toggleEffectsOverlayBatchSelection(overlayID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const ov = this.project.effects.overlayItems.find((o) => o.id === overlayID);
    if (ov) {
      ov.selectedForBatch = !ov.selectedForBatch;
      this.persist();
    }
    return this.emitState();
  }

  setAllEffectsOverlayBatchSelection(selected: boolean): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    for (const ov of this.project.effects.overlayItems) ov.selectedForBatch = selected;
    this.persist();
    return this.emitState();
  }

  removeEffectsOverlayItem(overlayID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const eff = this.project.effects;
    eff.overlayItems = eff.overlayItems.filter((o) => o.id !== overlayID);
    if (eff.selectedOverlayItemID === overlayID) {
      eff.selectedOverlayItemID = eff.overlayItems[0]?.id ?? null;
    }
    this.persist();
    return this.emitState();
  }

  updateSelectedOverlayTrim(start: number, end: number): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const eff = this.project.effects;
    const ov = eff.overlayItems.find((o) => o.id === eff.selectedOverlayItemID);
    if (!ov) return this.emitState();
    const rawStart = Number.isFinite(start) ? start : ov.trimStart;
    const rawEnd = Number.isFinite(end) ? end : ov.trimEnd ?? ov.duration;
    const clampedStart = Math.max(0, Math.min(Math.max(0, ov.duration - 0.1), rawStart));
    const clampedEnd = Math.max(
      Math.min(ov.duration, clampedStart + 0.1),
      Math.min(ov.duration, rawEnd)
    );
    ov.trimStart = clampedStart;
    ov.trimEnd = clampedEnd >= ov.duration - 0.02 ? null : clampedEnd;
    this.persist();
    return this.emitState();
  }

  updateEffectsOverlaySettings(patch: Partial<EffectsVideoOverlaySettings>): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const s = this.project.effects.overlaySettings;
    if (patch.scale !== undefined) s.scale = safeFiniteNumber(patch.scale, s.scale, 0.05, 5);
    if (patch.offsetXRatio !== undefined) {
      s.offsetXRatio = safeFiniteNumber(patch.offsetXRatio, s.offsetXRatio, -2, 2);
    }
    if (patch.offsetYRatio !== undefined) {
      s.offsetYRatio = safeFiniteNumber(patch.offsetYRatio, s.offsetYRatio, -2, 2);
    }
    if (patch.opacity !== undefined) s.opacity = safeFiniteNumber(patch.opacity, s.opacity, 0, 1);
    if (patch.chromaSimilarity !== undefined) {
      s.chromaSimilarity = safeFiniteNumber(patch.chromaSimilarity, s.chromaSimilarity, 0, 1);
    }
    if (patch.chromaBlend !== undefined) {
      s.chromaBlend = safeFiniteNumber(patch.chromaBlend, s.chromaBlend, 0, 1);
    }
    if (patch.lumaThreshold !== undefined) {
      s.lumaThreshold = safeFiniteNumber(patch.lumaThreshold, s.lumaThreshold, 0, 1);
    }
    if (patch.overlayVolume !== undefined) {
      s.overlayVolume = safeFiniteNumber(patch.overlayVolume, s.overlayVolume, 0, 4);
    }
    if (patch.originalVolume !== undefined) {
      s.originalVolume = safeFiniteNumber(patch.originalVolume, s.originalVolume, 0, 4);
    }
    if (patch.duckingFloorRatio !== undefined) {
      s.duckingFloorRatio = safeFiniteNumber(patch.duckingFloorRatio, s.duckingFloorRatio, 0, 1);
    }
    if (patch.startTimeSeconds !== undefined) {
      s.startTimeSeconds = safeFiniteNumber(patch.startTimeSeconds, s.startTimeSeconds, 0, 86400);
    }
    if (patch.blendMode !== undefined) s.blendMode = patch.blendMode;
    if (patch.verticalAlign !== undefined) s.verticalAlign = patch.verticalAlign;
    if (patch.playbackMode !== undefined) s.playbackMode = patch.playbackMode;
    if (patch.muteOverlayAudio !== undefined) s.muteOverlayAudio = Boolean(patch.muteOverlayAudio);
    if (patch.smartDucking !== undefined) s.smartDucking = Boolean(patch.smartDucking);
    if (patch.batchStrategy !== undefined) s.batchStrategy = patch.batchStrategy;
    this.project.updatedAt = Date.now();
    this.persist();
    return this.emitState();
  }

  resetEffectsOverlayTransform(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const def = defaultEffectsOverlaySettings();
    const s = this.project.effects.overlaySettings;
    s.verticalAlign = def.verticalAlign;
    s.scale = def.scale;
    s.offsetXRatio = def.offsetXRatio;
    s.offsetYRatio = def.offsetYRatio;
    s.opacity = def.opacity;
    this.persist();
    return this.emitState();
  }

  updateEffectsConfig(config: EffectsTemplateConfig): StudioStateSnapshot {
    if (this.locked || !config || typeof config !== 'object') return this.emitState();
    const prev = this.project.effects.config;
    // Sanitize customIconPath & customSFXPaths to prevent IPC path-injection into media protocol allowlist (BUG-062)
    const isAuthorizedOrSame = (candidate: unknown, existing: string | undefined): string => {
      if (typeof candidate !== 'string') return existing ?? '';
      const trimmed = candidate.trim();
      if (!trimmed) return '';
      if (existing && trimmed === existing.trim()) return trimmed;
      if (
        trimmed.includes('\0') ||
        isUncPath(trimmed) ||
        isSensitiveAppMetadataFile(trimmed) ||
        !this.isAllowedMediaProtocolPath(trimmed)
      ) {
        return existing ?? '';
      }
      return trimmed;
    };
    const nextCustomIconPath = isAuthorizedOrSame(config.customIconPath, prev.customIconPath);
    const nextCustomSFXPaths: Partial<Record<EffectsSFXSlot, string>> = {};
    const validSlots: EffectsSFXSlot[] = ['领奖弹窗', '金币纸币飞入', '提现点击', '到账提示音'];
    const rawSfx = isPlainObject(config.customSFXPaths) ? config.customSFXPaths : {};
    for (const slot of validSlots) {
      if (Object.prototype.hasOwnProperty.call(rawSfx, slot)) {
        const sanitized = isAuthorizedOrSame(rawSfx[slot], prev.customSFXPaths?.[slot]);
        if (sanitized) nextCustomSFXPaths[slot] = sanitized;
      } else if (prev.customSFXPaths?.[slot]) {
        nextCustomSFXPaths[slot] = prev.customSFXPaths[slot];
      }
    }

    const sanitizedConfig: EffectsTemplateConfig = {
      ...prev,
      ...config,
      customIconPath: nextCustomIconPath,
      customSFXPaths: nextCustomSFXPaths,
      decimalPlaces: Math.round(safeFiniteNumber(config.decimalPlaces, prev.decimalPlaces, 0, 4)),
      startingBalance: safeFiniteNumber(config.startingBalance, prev.startingBalance, 0, 1e9),
      rewardStepAmount: safeFiniteNumber(config.rewardStepAmount, prev.rewardStepAmount, 0.01, 1e9),
      customIntervalSeconds: safeFiniteNumber(
        config.customIntervalSeconds,
        prev.customIntervalSeconds,
        1,
        86400
      ),
      withdrawEveryNRewards: Math.round(
        safeFiniteNumber(config.withdrawEveryNRewards, prev.withdrawEveryNRewards, 1, 100)
      ),
      originalVolume: safeFiniteNumber(config.originalVolume, prev.originalVolume, 0, 4),
      sfxVolume: safeFiniteNumber(config.sfxVolume, prev.sfxVolume, 0, 4),
      duckingFloorRatio: safeFiniteNumber(config.duckingFloorRatio, prev.duckingFloorRatio, 0, 1),
      overlayScale: safeFiniteNumber(config.overlayScale, prev.overlayScale, 0.2, 3),
      topSafeInsetRatio: safeFiniteNumber(config.topSafeInsetRatio, prev.topSafeInsetRatio, 0, 0.5)
    };
    this.project.effects.config = sanitizedConfig;
    const item = this.project.effects.items.find((i) => i.id === this.project.effects.selectedItemID);
    if (item?.customEvents) {
      item.customEvents = EffectsScheduleEngine.recomputeBalances(
        item.customEvents,
        sanitizedConfig.startingBalance,
        item.duration
      );
    }
    this.project.updatedAt = Date.now();
    this.persist();
    return this.emitState();
  }

  selectEffectsRegion(preset: EffectsRegionPreset): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const eff = this.project.effects;
    eff.config = applyRegionDefaults(eff.config, preset, true, true);
    const item = eff.items.find((i) => i.id === eff.selectedItemID);
    if (item) {
      item.customEvents = null;
    }
    this.persist();
    return this.emitState();
  }

  setEffectsCustomIconFromPath(filePath: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (!this.isAllowedMediaHelperPath(filePath)) {
      throw new Error('请通过系统文件选择器选择自定义通知图标。');
    }
    const copied = copyCustomAssetToCache(filePath, 'Icons', this.storageRoot);
    this.project.effects.config.customIconPath = copied;
    this.bumpMediaPathRevision();
    this.persist();
    this.message = '已替换通知图标。';
    return this.emitState();
  }

  clearEffectsCustomIcon(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.project.effects.config.customIconPath = '';
    this.bumpMediaPathRevision();
    this.persist();
    return this.emitState();
  }

  private static readonly VALID_EFFECTS_SFX_SLOTS = new Set<string>([
    '领奖弹窗',
    '金币纸币飞入',
    '提现点击',
    '到账提示音'
  ]);

  private static readonly DANGEROUS_OBJECT_KEYS = new Set<string>([
    '__proto__',
    'constructor',
    'prototype'
  ]);

  setEffectsCustomSFXFromPath(slot: EffectsSFXSlot, filePath: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (typeof slot !== 'string' || !StudioController.VALID_EFFECTS_SFX_SLOTS.has(slot)) {
      throw new Error('无效的自定义音效槽位。');
    }
    if (!this.isAllowedMediaHelperPath(filePath)) {
      throw new Error('请通过系统文件选择器选择自定义音效文件。');
    }
    const copied = copyCustomAssetToCache(filePath, 'SFX', this.storageRoot);
    this.project.effects.config.customSFXPaths[slot] = copied;
    this.bumpMediaPathRevision();
    this.persist();
    this.message = `已替换「${slot}」自定义音效。`;
    return this.emitState();
  }

  resetEffectsCustomSFX(slot: EffectsSFXSlot): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (typeof slot !== 'string' || !StudioController.VALID_EFFECTS_SFX_SLOTS.has(slot)) {
      throw new Error('无效的自定义音效槽位。');
    }
    delete this.project.effects.config.customSFXPaths[slot];
    this.bumpMediaPathRevision();
    this.persist();
    return this.emitState();
  }

  private ensureMutableCustomEvents(): { item: EffectsVideoItem; events: EffectsEvent[] } | null {
    const eff = this.project.effects;
    const item = eff.items.find((i) => i.id === eff.selectedItemID);
    if (!item) return null;
    if (!item.customEvents) {
      item.customEvents = EffectsScheduleEngine.generateEvents(item.duration, eff.config);
    }
    return { item, events: item.customEvents };
  }

  regenerateEffectsEvents(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const eff = this.project.effects;
    const item = eff.items.find((i) => i.id === eff.selectedItemID);
    if (item) {
      item.customEvents = null;
      this.persist();
      this.message = '已按循环节奏重新排布触发节点。';
    }
    return this.emitState();
  }

  insertEffectsEventAtTime(kind: EffectsEventKind, timestamp: number): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const ctx = this.ensureMutableCustomEvents();
    if (!ctx) return this.emitState();
    const { item, events } = ctx;
    const cfg = this.project.effects.config;
    const safeTs = safeFiniteNumber(timestamp, 0, 0, Math.max(0, item.duration));
    const amount =
      kind === '领奖飞币'
        ? cfg.rewardStepAmount
        : Math.max(0.01, cfg.rewardStepAmount * 0.78);
    events.push({
      id: makeUUID(),
      timestamp: safeTs,
      kind,
      amount,
      balanceBefore: 0,
      balanceAfter: 0,
      enabled: true
    });
    item.customEvents = EffectsScheduleEngine.recomputeBalances(
      events,
      cfg.startingBalance,
      item.duration
    );
    this.persist();
    return this.emitState();
  }

  toggleEffectsEventEnabled(eventID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const ctx = this.ensureMutableCustomEvents();
    if (!ctx) return this.emitState();
    const ev = ctx.events.find((e) => e.id === eventID);
    if (ev) ev.enabled = !ev.enabled;
    ctx.item.customEvents = EffectsScheduleEngine.recomputeBalances(
      ctx.events,
      this.project.effects.config.startingBalance,
      ctx.item.duration
    );
    this.persist();
    return this.emitState();
  }

  nudgeEffectsEvent(eventID: string, deltaSeconds: number): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    if (typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds)) return this.emitState();
    const ctx = this.ensureMutableCustomEvents();
    if (!ctx) return this.emitState();
    const ev = ctx.events.find((e) => e.id === eventID);
    if (ev) {
      ev.timestamp = Math.max(0, Math.min(ctx.item.duration, ev.timestamp + deltaSeconds));
    }
    ctx.item.customEvents = EffectsScheduleEngine.recomputeBalances(
      ctx.events,
      this.project.effects.config.startingBalance,
      ctx.item.duration
    );
    this.persist();
    return this.emitState();
  }

  updateEffectsEventAmount(eventID: string, amount: number): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const ctx = this.ensureMutableCustomEvents();
    if (!ctx) return this.emitState();
    const ev = ctx.events.find((e) => e.id === eventID);
    if (ev) ev.amount = safeFiniteNumber(amount, ev.amount, 0.01, 1e9);
    ctx.item.customEvents = EffectsScheduleEngine.recomputeBalances(
      ctx.events,
      this.project.effects.config.startingBalance,
      ctx.item.duration
    );
    this.persist();
    return this.emitState();
  }

  deleteEffectsEvent(eventID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const ctx = this.ensureMutableCustomEvents();
    if (!ctx) return this.emitState();
    const filtered = ctx.events.filter((e) => e.id !== eventID);
    ctx.item.customEvents = EffectsScheduleEngine.recomputeBalances(
      filtered,
      this.project.effects.config.startingBalance,
      ctx.item.duration
    );
    this.persist();
    return this.emitState();
  }

  saveEffectsUserPreset(name: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const clean = safeTrimmedString(name, 80);
    if (!clean) return this.emitState();
    this.library.sharedEffectsPresets.unshift({
      id: makeUUID(),
      name: clean,
      config: structuredClone(this.project.effects.config),
      createdAt: Date.now()
    });
    this.persist();
    this.message = `已保存预设「${clean}」。`;
    return this.emitState();
  }

  applyEffectsUserPreset(presetID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const preset = this.library.sharedEffectsPresets.find((p) => p.id === presetID);
    if (!preset) return this.emitState();
    return this.updateEffectsConfig(structuredClone(preset.config));
  }

  deleteEffectsUserPreset(presetID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.library.sharedEffectsPresets = this.library.sharedEffectsPresets.filter(
      (p) => p.id !== presetID
    );
    this.persist();
    return this.emitState();
  }

  // ==========================================================================
  // Effects Studio 2.0 Operations (Multi-Layer, Tags, Mask, Timeline Cuts)
  // ==========================================================================

  private ensureEffectsPoolMeta() {
    if (!this.library.effectsPoolMeta) {
      this.library.effectsPoolMeta = defaultEffectsPoolMeta();
    } else if (!Array.isArray(this.library.effectsPoolMeta.tagCatalog)) {
      this.library.effectsPoolMeta = normalizeEffectsPoolMeta(this.library.effectsPoolMeta);
    }
    return this.library.effectsPoolMeta;
  }

  private syncPortableEffectsPoolMeta(rootPath: string, switchedRoot = false): void {
    const existing = normalizeEffectsPoolMeta(this.library.effectsPoolMeta);
    const portable = loadPortableEffectsPoolMeta(rootPath);
    if (switchedRoot) {
      // Switching media library root must adopt the new folder's portable tags (or fresh defaults) — NEVER overwrite with old folder's tags (BUG-009)
      this.library.effectsPoolMeta = portable ?? defaultEffectsPoolMeta();
      this.persist();
      return;
    }
    if (portable) {
      const existingTs = existing.updatedAt ?? 0;
      const portableTs = portable.updatedAt ?? 0;
      if (existingTs > 0 && existingTs > portableTs) {
        this.library.effectsPoolMeta = existing;
      } else {
        this.library.effectsPoolMeta = portable;
      }
    } else {
      this.library.effectsPoolMeta = existing;
    }
  }

  private persistEffectsPoolMeta(): void {
    if (this.locked) return;
    this.library.effectsPoolMeta = normalizeEffectsPoolMeta({
      ...this.library.effectsPoolMeta,
      updatedAt: Date.now()
    });
    savePortableEffectsPoolMeta(
      this.displaySettings.mediaLibraryFolderPath,
      this.library.effectsPoolMeta
    );
    this.persist();
  }

  /**
   * Synchronizes queued background job snapshots when media-library files or categories
   * are renamed/moved so queued render jobs do not fail with ENOENT (QA-P2-03).
   */
  private remapQueuedJobPaths(moves: Array<[string, string]>): void {
    if (moves.length === 0 || this.taskQueue.length === 0) return;
    const mapStr = (p: string | undefined): string | undefined => {
      if (!p) return p;
      return remapPath(p, moves) ?? p;
    };
    const remapSources = (sources?: Source[]) => {
      if (!Array.isArray(sources)) return;
      for (const s of sources) {
        const next = remapPath(s.path, moves);
        if (next) s.path = next;
      }
    };
    for (const job of this.taskQueue) {
      const p = job.payload;
      if (p.kind === 'exportSingle' || p.kind === 'exportBatch' || p.kind === 'renderAndSendToEffects') {
        remapSources(p.sourcesSnapshot);
      } else if (p.kind === 'exportStitchBatch') {
        remapSources(p.sourcesSnapshot);
        if (Array.isArray(p.combinations)) {
          for (const combo of p.combinations) {
            for (const seg of combo.segments) {
              const pl = seg.item.payload;
              if (pl.kind === 'videoFile') {
                const next = remapPath(pl.path, moves);
                if (next) pl.path = next;
              } else {
                for (const ref of pl.sourceRefs) {
                  const next = remapPath(ref.path, moves);
                  if (next) ref.path = next;
                }
              }
            }
          }
        }
      } else if (p.kind === 'exportEffectsV2Batch') {
        for (const t of p.tasks) {
          const nextItem = remapPath(t.item.path, moves);
          if (nextItem) t.item.path = nextItem;
          for (const l of t.layers) {
            if (l.mediaPath) l.mediaPath = mapStr(l.mediaPath);
            if (l.audioPath) l.audioPath = mapStr(l.audioPath);
          }
        }
      } else if (p.kind === 'stitchToEffects') {
        for (const sl of p.slices) {
          const next = remapPath(sl.path, moves);
          if (next) sl.path = next;
        }
      }
    }
  }

  private remapEffectsMetaForMoves(moves: Array<[string, string]>): void {
    if (moves.length === 0) return;
    const relMoves = extractEffectsRelMoves(this.displaySettings.mediaLibraryFolderPath, moves);
    if (relMoves.length === 0) return;
    const res = remapEffectsPoolMetaKeys(this.ensureEffectsPoolMeta(), relMoves);
    if (res.changed) {
      this.library.effectsPoolMeta = res.meta;
      this.persistEffectsPoolMeta();
    }
  }

  private remapEffectsFontIdsForMoves(moves: Array<[string, string]>): void {
    if (moves.length === 0) return;
    const root = this.displaySettings.mediaLibraryFolderPath;
    const relMoves = extractFontsRelMoves(root, moves);
    if (relMoves.length === 0) return;

    remapPortableFontAliases(root, relMoves);

    let libraryChanged = false;
    for (const proj of this.library.projects) {
      for (const layer of proj.effects.layers ?? []) {
        if (layer.kind === 'text' && layer.fontId) {
          const next = remapFontIdByRelMoves(layer.fontId, relMoves);
          if (next && next !== layer.fontId) {
            layer.fontId = next;
            libraryChanged = true;
          }
        }
      }
      for (const item of proj.effects.items ?? []) {
        if (!item.layerOverrides) continue;
        for (const ov of Object.values(item.layerOverrides)) {
          if (ov.fontId) {
            const next = remapFontIdByRelMoves(ov.fontId, relMoves);
            if (next && next !== ov.fontId) {
              ov.fontId = next;
              libraryChanged = true;
            }
          }
        }
      }
      if (proj.effects.subtitleConfig?.fontId) {
        const next = remapFontIdByRelMoves(proj.effects.subtitleConfig.fontId, relMoves);
        if (next && next !== proj.effects.subtitleConfig.fontId) {
          proj.effects.subtitleConfig.fontId = next;
          libraryChanged = true;
        }
      }
    }

    for (const tpl of this.library.sharedEffectsTemplates ?? []) {
      for (const layer of tpl.layers ?? []) {
        if (layer.kind === 'text' && layer.fontId) {
          const next = remapFontIdByRelMoves(layer.fontId, relMoves);
          if (next && next !== layer.fontId) {
            layer.fontId = next;
            libraryChanged = true;
          }
        }
      }
      if (tpl.subtitleConfig?.fontId) {
        const next = remapFontIdByRelMoves(tpl.subtitleConfig.fontId, relMoves);
        if (next && next !== tpl.subtitleConfig.fontId) {
          tpl.subtitleConfig.fontId = next;
          libraryChanged = true;
        }
      }
    }

    for (const preset of this.library.sharedTextStylePresets ?? []) {
      if (preset.style.fontId) {
        const next = remapFontIdByRelMoves(preset.style.fontId, relMoves);
        if (next && next !== preset.style.fontId) {
          preset.style.fontId = next;
          libraryChanged = true;
        }
      }
    }

    if (libraryChanged) {
      this.persist();
    }
  }

  private resolveTagsForMediaFile(file: LocalMediaFile): string[] {
    const meta = this.ensureEffectsPoolMeta();
    return resolveAssetTags(file, meta);
  }

  async addEffectsLayerFromMediaFile(
    file: LocalMediaFile,
    startTime = 0,
    placement?: {
      x?: number;
      y?: number;
      anchor?: EffectsAnchorPreset;
      timingMode?: EffectsTimingMode;
    },
    explicitProjectID?: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    if (!file?.path || !this.isAuthorizedInputPath(file.path)) {
      this.issue = `出于安全限制，不允许添加未授权素材路径：${file?.fileName || '未知文件'}`;
      return this.emitState();
    }
    if (!fs.existsSync(file.path)) {
      this.issue = `素材文件不存在：${file.fileName}`;
      return this.emitState();
    }
    const projectID = explicitProjectID ?? this.project.id;
    const meta = this.ensureEffectsPoolMeta();
    const tags = this.resolveTagsForMediaFile(file);

    try {
      let audioDur = 2.5;
      let imgDims: { width: number; height: number } | null = null;
      let videoInfo: Awaited<ReturnType<typeof inspectEffectOverlay>> | null = null;
      if (file.kind === 'audio') {
        const probedDur = await this.probeAudioDurationInternal(file.path);
        if (!Number.isFinite(probedDur) || probedDur <= 0) {
          this.setIssueIfUnlocked(
            `无法添加音频素材「${file.fileName}」：文件损坏、为空或不包含有效音轨。`
          );
          return this.emitState();
        }
        audioDur = Math.max(0.5, probedDur);
      } else if (file.kind === 'image') {
        const imgCheck = validateImageMagicBytes(file.path);
        if (!imgCheck.valid) {
          this.setIssueIfUnlocked(`无法添加图片素材「${file.fileName}」：${imgCheck.reason}`);
          return this.emitState();
        }
        imgDims = await this.getLocalImageDimensionsInternal(file.path);
        if (!imgDims) {
          this.setIssueIfUnlocked(
            `无法添加图片素材「${file.fileName}」：图片已损坏或无法解析尺寸。`
          );
          return this.emitState();
        }
      } else {
        videoInfo = await inspectEffectOverlay(file.path);
      }

      const liveProj = this.projectByID(projectID);
      if (!liveProj) return this.emitState();
      const eff = liveProj.effects;

      let layer: EffectsLayer;
      if (file.kind === 'audio') {
        layer = createAudioSFXLayer({
          existingLayers: eff.layers,
          name: pathStem(file.fileName),
          startTime,
          duration: audioDur,
          audioPath: file.path
        });
      } else if (file.kind === 'image') {
        const dims = imgDims!;
        layer = createMediaEffectLayer({
          name: pathStem(file.fileName),
          mediaPath: file.path,
          mediaKind: 'image',
          width: dims.width,
          height: dims.height,
          duration: 4.5,
          hasAlpha: file.fileExtension.toLowerCase() === 'png' || file.fileExtension.toLowerCase() === 'webp',
          tags,
          tagPresets: meta.tagPresets,
          tagCatalog: meta.tagCatalog,
          existingLayers: eff.layers,
          startTime,
          x: placement?.x,
          y: placement?.y,
          anchor: placement?.anchor
        });
      } else {
        const info = videoInfo!;
        layer = createMediaEffectLayer({
          name: pathStem(file.fileName),
          mediaPath: file.path,
          mediaKind: 'video',
          width: info.width,
          height: info.height,
          duration: info.duration,
          hasAlpha: info.hasAlpha,
          codecName: info.codecName,
          audioTrack: info.audioTrackOrdinal,
          tags,
          tagPresets: meta.tagPresets,
          tagCatalog: meta.tagCatalog,
          existingLayers: eff.layers,
          startTime,
          x: placement?.x,
          y: placement?.y,
          anchor: placement?.anchor
        });
      }
      if (placement?.timingMode) {
        layer.timingMode = placement.timingMode;
        if (placement.timingMode === 'fromStart') {
          layer.startOffset = Math.max(0, Number(startTime.toFixed(2)));
        }
      }

      const beforeSnap = this.captureEffectsSnapshot(liveProj, `添加特效层「${layer.name}」`);
      eff.layers.push(layer);
      eff.selectedLayerID = layer.id;
      liveProj.updatedAt = Date.now();
      this.pushEffectsUndoSnapshot(liveProj.id, beforeSnap);
      this.bumpMediaPathRevision();
      this.persist();
      this.message = `已添加特效层「${layer.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`;
    } catch (err) {
      this.setIssueIfUnlocked(this.formatFriendlyMediaError(err, file.fileName));
    }
    return this.emitState();
  }

  async addEffectsLayerFromLocalPaths(
    paths: string[],
    startTime = 0
  ): Promise<StudioStateSnapshot> {
    if (this.locked || !Array.isArray(paths)) return this.emitState();
    // Capture origin projectID before async probing so switching projects mid-batch never inserts into wrong project (QA-P2-03)
    const targetProjectID = this.project.id;
    const imgExts = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
    const audExts = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac']);
    const failedFiles: Array<{ name: string; reason: string }> = [];
    for (const filePath of paths) {
      if (!this.projectByID(targetProjectID)) break;
      if (!this.isAuthorizedInputPath(filePath)) {
        failedFiles.push({
          name: pathBasename(String(filePath ?? '')) || '未知文件',
          reason: '出于安全限制，该文件路径未获得授权。'
        });
        continue;
      }
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
      } catch {
        continue;
      }
      if (stat.isDirectory()) continue;
      const ext = path.extname(filePath).slice(1).toLowerCase();
      const kind = imgExts.has(ext)
        ? 'image'
        : audExts.has(ext)
          ? 'audio'
          : ALLOWED_VIDEO_EXTENSIONS.has(ext)
            ? 'video'
            : null;
      if (!kind) continue;
      const fakeFile: LocalMediaFile = {
        id: filePath,
        path: filePath,
        fileName: pathBasename(filePath),
        fileExtension: ext,
        kind,
        folderRelativePath: '',
        folderLabel: '本地导入',
        fileSizeBytes: stat.size,
        modifiedAt: stat.mtimeMs
      };
      this.issue = '';
      await this.addEffectsLayerFromMediaFile(fakeFile, startTime, undefined, targetProjectID);
      if (this.issue) {
        failedFiles.push({ name: fakeFile.fileName, reason: this.issue });
      }
    }
    if (failedFiles.length > 0) {
      this.setIssueIfUnlocked(this.formatAggregatedMediaErrors(failedFiles));
    }
    return this.emitState();
  }

  addEffectsBuiltinLayer(
    kind: 'text' | 'dynamicBanner' | 'mosaicMask' | 'audio',
    options?: {
      startTime?: number;
      duration?: number;
      timingMode?: EffectsTimingMode;
      x?: number;
      y?: number;
      anchor?: EffectsAnchorPreset;
      width?: number;
      height?: number;
      scope?: 'template' | 'videoOnly';
      maskStyle?: EffectsMaskStyle;
      walletStyle?: EffectsWalletBadgeStyle;
      appName?: string;
      amountText?: string;
      subText?: string;
      text?: string;
      textVariant?: 'title' | 'disclaimer';
      fontId?: string | null;
      fontLabel?: string;
      soundPack?: EffectsSoundPack;
      sfxSlot?: EffectsSFXSlot;
      name?: string;
    }
  ): StudioStateSnapshot {
    const eff = this.project.effects;
    const meta = this.ensureEffectsPoolMeta();
    let layer: EffectsLayer;

    if (kind === 'text') {
      if (options?.textVariant === 'title') {
        layer = createTextTitleLayer({
          existingLayers: eff.layers,
          text: options?.text,
          name: options?.name,
          startTime: options?.startTime,
          duration: options?.duration,
          timingMode: options?.timingMode,
          x: options?.x,
          y: options?.y,
          anchor: options?.anchor,
          fontId: options?.fontId,
          fontLabel: options?.fontLabel
        });
      } else {
        layer = createTextDisclaimerLayer({
          existingLayers: eff.layers,
          text: options?.text,
          name: options?.name,
          startTime: options?.startTime,
          timingMode: options?.timingMode,
          x: options?.x,
          y: options?.y,
          anchor: options?.anchor,
          tagPresets: meta.tagPresets,
          fontId: options?.fontId,
          fontLabel: options?.fontLabel
        });
      }
    } else if (kind === 'dynamicBanner') {
      layer = createDynamicBannerLayer({
        existingLayers: eff.layers,
        startTime: options?.startTime,
        walletStyle: options?.walletStyle,
        appName: options?.appName,
        amountText: options?.amountText,
        subText: options?.subText,
        x: options?.x,
        y: options?.y,
        anchor: options?.anchor,
        tagPresets: meta.tagPresets
      });
    } else if (kind === 'mosaicMask') {
      layer = createMosaicMaskLayer({
        existingLayers: eff.layers,
        ownerVideoID: eff.selectedItemID ?? null,
        scope: options?.scope ?? 'videoOnly',
        startTime: options?.startTime,
        duration: options?.duration,
        x: options?.x,
        y: options?.y,
        width: options?.width,
        height: options?.height,
        maskStyle: options?.maskStyle,
        name: options?.name
      });
    } else {
      const slot = options?.sfxSlot ?? '到账提示音';
      layer = createAudioSFXLayer({
        existingLayers: eff.layers,
        name: options?.name ?? `内置音效·${slot}`,
        startTime: options?.startTime,
        duration: options?.duration ?? 2.2,
        builtinSoundPack: options?.soundPack ?? '清脆金币收银风',
        builtinSFXSlot: slot
      });
    }

    const proj = this.project;
    this.recordEffectsMutation(
      proj.id,
      `添加「${layer.name}」`,
      `已添加「${layer.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        target.effects.layers.push(layer);
        target.effects.selectedLayerID = layer.id;
      }
    );
    return this.emitState();
  }

  selectEffectsLayer(layerID: string | null): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.project.effects.selectedLayerID = layerID;
    this.persist();
    return this.emitState();
  }

  private sanitizeEffectsLayerPatch(patch: Partial<EffectsLayer>): Partial<EffectsLayer> {
    if (!patch || typeof patch !== 'object') return {};
    const ALLOWED_LAYER_PATCH_KEYS = new Set<string>([
      'trackID',
      'name',
      'visible',
      'locked',
      'zIndex',
      'scope',
      'ownerVideoID',
      'slotBinding',
      'randomPoolTag',
      'anchor',
      'x',
      'y',
      'width',
      'height',
      'scale',
      'opacity',
      'timingMode',
      'startOffset',
      'duration',
      'playbackMode',
      'playbackRate',
      'enterAnim',
      'exitAnim',
      'animDuration',
      'keyframes',
      'mediaPath',
      'mediaKind',
      'mediaWidth',
      'mediaHeight',
      'mediaDuration',
      'mediaHasAlpha',
      'mediaCodecName',
      'mediaAudioTrack',
      'mediaTrimStart',
      'mediaTrimEnd',
      'blendMode',
      'chromaSimilarity',
      'chromaBlend',
      'lumaThreshold',
      'mediaVolume',
      'muteMediaAudio',
      'text',
      'fontId',
      'fontLabel',
      'fontSize',
      'fontBold',
      'fontItalic',
      'textColor',
      'bgEnabled',
      'bgColor',
      'bgAlpha',
      'bgRadius',
      'bgFitText',
      'textAlign',
      'letterSpacing',
      'lineHeight',
      'strokeEnabled',
      'strokeColor',
      'strokeWidth',
      'shadowEnabled',
      'shadowColor',
      'shadowBlur',
      'fadeInDuration',
      'fadeOutDuration',
      'bannerAppName',
      'bannerAmountText',
      'bannerSubText',
      'bannerTimeLabel',
      'bannerAccentColor',
      'bannerWalletStyle',
      'maskStyle',
      'maskIntensity',
      'maskColor',
      'audioPath',
      'builtinSoundPack',
      'builtinSFXSlot',
      'audioVolume'
    ]);
    const NUMERIC_LAYER_BOUNDS: Record<string, [number, number]> = {
      x: [-200, 300],
      y: [-200, 300],
      width: [1, 300],
      height: [1, 300],
      scale: [0.05, 5],
      opacity: [0, 1],
      zIndex: [0, 10000],
      startOffset: [0, 86400],
      duration: [0.05, 86400],
      animDuration: [0, 30],
      mediaWidth: [1, 16384],
      mediaHeight: [1, 16384],
      mediaDuration: [0, 86400],
      mediaTrimStart: [0, 86400],
      mediaTrimEnd: [0, 86400],
      chromaSimilarity: [0, 1],
      chromaBlend: [0, 1],
      lumaThreshold: [0, 1],
      mediaVolume: [0, 4],
      audioVolume: [0, 4],
      fontSize: [8, 240],
      bgAlpha: [0, 1],
      bgRadius: [0, 200],
      letterSpacing: [-10, 80],
      lineHeight: [0.8, 3.5],
      strokeWidth: [0, 30],
      shadowBlur: [0, 120],
      fadeInDuration: [0, 30],
      fadeOutDuration: [0, 30],
      maskIntensity: [0, 100]
    };
    const STRING_LAYER_MAX_LEN: Record<string, number> = {
      name: 120,
      text: 4000,
      fontLabel: 120,
      bannerAppName: 120,
      bannerAmountText: 64,
      bannerSubText: 240,
      bannerTimeLabel: 48
    };
    const BOOLEAN_LAYER_KEYS = new Set<string>([
      'visible',
      'locked',
      'mediaHasAlpha',
      'muteMediaAudio',
      'fontBold',
      'fontItalic',
      'bgEnabled',
      'bgFitText',
      'strokeEnabled',
      'shadowEnabled'
    ]);

    const sanitizedPatch: Partial<EffectsLayer> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_LAYER_PATCH_KEYS.has(k) || v === undefined) continue;
      if (k === 'mediaPath' || k === 'audioPath') {
        const nextPath = typeof v === 'string' ? v.trim() : '';
        if (nextPath) {
          if (
            nextPath.includes('\0') ||
            isUncPath(nextPath) ||
            isSensitiveAppMetadataFile(nextPath) ||
            !this.isAllowedMediaProtocolPath(nextPath)
          ) {
            continue;
          }
        }
        (sanitizedPatch as Record<string, unknown>)[k] = nextPath;
        continue;
      }
      if (k === 'playbackRate') {
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue;
        (sanitizedPatch as Record<string, unknown>)[k] = normalizePlaybackRate(v);
        continue;
      }
      if (k === 'keyframes') {
        if (v === null) {
          (sanitizedPatch as Record<string, unknown>)[k] = [];
          continue;
        }
        if (!Array.isArray(v)) continue;
        const cleanKfs = [];
        for (const rawKf of v.slice(0, 200)) {
          if (!isPlainObject(rawKf)) continue;
          if (typeof rawKf.time !== 'number' || !Number.isFinite(rawKf.time)) continue;
          const kf: Record<string, unknown> = {
            id: typeof rawKf.id === 'string' && rawKf.id.trim() ? rawKf.id.trim().slice(0, 64) : makeUUID(),
            time: Math.max(0, Math.min(86400, Number(rawKf.time.toFixed(3))))
          };
          if (typeof rawKf.x === 'number' && Number.isFinite(rawKf.x)) {
            kf.x = Math.max(-200, Math.min(300, rawKf.x));
          }
          if (typeof rawKf.y === 'number' && Number.isFinite(rawKf.y)) {
            kf.y = Math.max(-200, Math.min(300, rawKf.y));
          }
          if (typeof rawKf.scale === 'number' && Number.isFinite(rawKf.scale)) {
            kf.scale = Math.max(0.05, Math.min(5, rawKf.scale));
          }
          if (typeof rawKf.opacity === 'number' && Number.isFinite(rawKf.opacity)) {
            kf.opacity = Math.max(0, Math.min(1, rawKf.opacity));
          }
          if (
            rawKf.easing === 'linear' ||
            rawKf.easing === 'easeOut' ||
            rawKf.easing === 'easeInOut'
          ) {
            kf.easing = rawKf.easing;
          }
          cleanKfs.push(kf);
        }
        (sanitizedPatch as Record<string, unknown>)[k] = cleanKfs;
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(NUMERIC_LAYER_BOUNDS, k)) {
        if (v === null && (k === 'mediaTrimEnd' || k === 'duration')) {
          (sanitizedPatch as Record<string, unknown>)[k] = null;
          continue;
        }
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        const [minB, maxB] = NUMERIC_LAYER_BOUNDS[k];
        (sanitizedPatch as Record<string, unknown>)[k] = Math.max(minB, Math.min(maxB, v));
        continue;
      }
      if (BOOLEAN_LAYER_KEYS.has(k)) {
        (sanitizedPatch as Record<string, unknown>)[k] = Boolean(v);
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(STRING_LAYER_MAX_LEN, k)) {
        if (typeof v !== 'string') continue;
        const maxLen = STRING_LAYER_MAX_LEN[k];
        (sanitizedPatch as Record<string, unknown>)[k] =
          v.length > maxLen ? Array.from(v).slice(0, maxLen).join('') : v;
        continue;
      }
      if (k === 'randomPoolTag') {
        (sanitizedPatch as Record<string, unknown>)[k] =
          typeof v === 'string' ? safeTrimmedString(v, 40) || null : null;
        continue;
      }
      (sanitizedPatch as Record<string, unknown>)[k] = v;
    }
    return sanitizedPatch;
  }

  updateEffectsLayer(layerID: string, patch: Partial<EffectsLayer>): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const exists = proj.effects.layers.some((l) => l.id === layerID);
    if (!exists) return this.emitState();
    const sanitizedPatch = this.sanitizeEffectsLayerPatch(patch);
    const patchKeys = Object.keys(sanitizedPatch);
    if (patchKeys.length === 0) return this.emitState();
    const keys = patchKeys.sort().join(',');
    const continuousKeys = new Set([
      'x',
      'y',
      'width',
      'height',
      'scale',
      'opacity',
      'keyframes',
      'startOffset',
      'duration',
      'playbackRate',
      'animDuration',
      'maskIntensity',
      'fontSize',
      'textColor',
      'bgColor',
      'bgAlpha',
      'bgRadius',
      'letterSpacing',
      'lineHeight',
      'strokeColor',
      'strokeWidth',
      'shadowColor',
      'shadowBlur',
      'fadeInDuration',
      'fadeOutDuration',
      'text',
      'name',
      'bannerAppName',
      'bannerAmountText',
      'bannerSubText',
      'bannerTimeLabel',
      'bannerAccentColor',
      'chromaSimilarity',
      'chromaBlend',
      'lumaThreshold',
      'mediaVolume',
      'audioVolume',
      'mediaTrimStart',
      'mediaTrimEnd'
    ]);
    // Pure `{ keyframes }` add/delete/clear and discrete `'anchor'` presets must NOT coalesce (BUG-027)
    const isPureKeyframesEdit = patchKeys.length === 1 && patchKeys[0] === 'keyframes';
    const isContinuous =
      patchKeys.length > 0 &&
      !isPureKeyframesEdit &&
      patchKeys.every((k) => continuousKeys.has(k));
    const coalesceKey = isContinuous ? `updateLayer:${layerID}:${keys}` : undefined;

    this.recordEffectsMutation(
      proj.id,
      '调整特效图层参数',
      '',
      (target) => {
        const eff = target.effects;
        const t = eff.layers.find((l) => l.id === layerID);
        if (!t) return;
        const normalizedPatch: Partial<EffectsLayer> = { ...sanitizedPatch };
        if (normalizedPatch.playbackRate !== undefined) {
          normalizedPatch.playbackRate = normalizePlaybackRate(normalizedPatch.playbackRate);
        }
        Object.assign(t, normalizedPatch);
        if (sanitizedPatch.scope === 'videoOnly' && !t.ownerVideoID) {
          t.ownerVideoID = eff.selectedItemID ?? null;
        } else if (sanitizedPatch.scope === 'template') {
          t.ownerVideoID = null;
        }
        // Keep WYSIWYG: if active preview video had stale overrides on the exact keys just updated globally, clear those keys
        const activeVid = eff.items.find((i) => i.id === eff.selectedItemID);
        if (activeVid?.layerOverrides?.[layerID]) {
          const ov = activeVid.layerOverrides[layerID] as Record<string, unknown>;
          for (const k of patchKeys) {
            delete ov[k];
          }
          if (Object.keys(ov).length === 0) {
            delete activeVid.layerOverrides[layerID];
          }
        }
      },
      coalesceKey
    );
    if (sanitizedPatch.mediaPath !== undefined || sanitizedPatch.audioPath !== undefined) {
      this.bumpMediaPathRevision();
    }
    return this.emitState();
  }

  updateEffectsLayerForVideo(
    itemID: string,
    layerID: string,
    patch: EffectsLayerOverride
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    if (
      !layerID ||
      layerID === '__proto__' ||
      layerID === 'constructor' ||
      layerID === 'prototype'
    ) {
      return this.emitState();
    }
    const proj = this.project;
    if (!proj.effects.items.some((i) => i.id === itemID)) return this.emitState();
    if (!proj.effects.layers.some((l) => l.id === layerID)) return this.emitState();
    const sanitizedPatch = this.sanitizeEffectsLayerPatch(
      patch as Partial<EffectsLayer>
    ) as EffectsLayerOverride;
    const patchKeys = Object.keys(sanitizedPatch).sort();
    if (patchKeys.length === 0) return this.emitState();
    const discreteOverrideKeys = new Set([
      'visible',
      'locked',
      'anchor',
      'timingMode',
      'playbackMode',
      'enterAnim',
      'exitAnim',
      'blendMode',
      'muteMediaAudio',
      'fontId',
      'fontBold',
      'fontItalic',
      'bgEnabled',
      'bgFitText',
      'textAlign',
      'strokeEnabled',
      'shadowEnabled',
      'maskStyle',
      'slotBinding'
    ]);
    const isPureKeyframesEdit = patchKeys.length === 1 && patchKeys[0] === 'keyframes';
    const isContinuous =
      patchKeys.length > 0 &&
      !isPureKeyframesEdit &&
      patchKeys.every((k) => !discreteOverrideKeys.has(k));
    const coalesceKey = isContinuous ? `override:${itemID}:${layerID}:${patchKeys.join(',')}` : undefined;
    this.recordEffectsMutation(
      proj.id,
      '单条视频微调',
      '',
      (target) => {
        const item = target.effects.items.find((i) => i.id === itemID);
        if (!item) return;
        if (!item.layerOverrides) item.layerOverrides = {};
        const prevOverride = Object.prototype.hasOwnProperty.call(item.layerOverrides, layerID)
          ? item.layerOverrides[layerID]
          : undefined;
        item.layerOverrides[layerID] = {
          ...(prevOverride ?? {}),
          ...sanitizedPatch
        };
      },
      coalesceKey
    );
    return this.emitState();
  }

  resetEffectsVideoOverrides(itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '还原单条微调',
      `已将「${item.name}」恢复为全局模板参数（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (it) it.layerOverrides = {};
      }
    );
    return this.emitState();
  }

  reorderEffectsLayerZ(layerID: string, direction: 'up' | 'down'): StudioStateSnapshot {
    const proj = this.project;
    this.recordEffectsMutation(
      proj.id,
      '调整图层层级',
      '',
      (target) => {
        const eff = target.effects;
        normalizeEffectsLayerZIndices(eff.layers);
        const activeVideo =
          eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
        const targetLayer = eff.layers.find((l) => l.id === layerID);
        if (!targetLayer || targetLayer.kind === 'audio') return;
        const targetTrackID = getLayerTrackID(targetLayer);
        const visibleVisual = (
          activeVideo
            ? eff.layers.filter((l) => isLayerVisibleOnVideo(l, activeVideo))
            : eff.layers
        ).filter((l) => l.kind !== 'audio');

        const trackMap = new Map<string, EffectsLayer[]>();
        for (const l of visibleVisual) {
          const tid = getLayerTrackID(l);
          const arr = trackMap.get(tid);
          if (arr) arr.push(l);
          else trackMap.set(tid, [l]);
        }

        const tracksDesc = Array.from(trackMap.entries())
          .map(([trackID, clips]) => ({
            trackID,
            minZ: Math.min(...clips.map((c) => c.zIndex)),
            maxZ: Math.max(...clips.map((c) => c.zIndex))
          }))
          .sort((a, b) => b.maxZ - a.maxZ);

        const idx = tracksDesc.findIndex((t) => t.trackID === targetTrackID);
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (idx < 0 || swapIdx < 0 || swapIdx >= tracksDesc.length) return;

        const moving = tracksDesc[idx];
        const neighbor = tracksDesc[swapIdx];

        const movingAll = eff.layers
          .filter((l) => l.kind !== 'audio' && getLayerTrackID(l) === moving.trackID)
          .sort((a, b) => a.zIndex - b.zIndex);
        const neighborAll = eff.layers
          .filter((l) => l.kind !== 'audio' && getLayerTrackID(l) === neighbor.trackID)
          .sort((a, b) => a.zIndex - b.zIndex);

        movingAll.forEach((l, i) => {
          l.zIndex = neighbor.minZ + i * 0.001;
        });
        neighborAll.forEach((l, i) => {
          l.zIndex = moving.minZ + i * 0.001;
        });

        normalizeEffectsLayerZIndices(eff.layers);
      }
    );
    return this.emitState();
  }

  moveEffectsLayersToTrackSlot(
    layerIDs: string[],
    insertIndex: number,
    options?: {
      timingUpdates?: Array<{ layerID: string; patch: EffectsLayerOverride }>;
      videoItemID?: string | null;
      moveWholeTrack?: boolean;
    }
  ): StudioStateSnapshot {
    const proj = this.project;
    const uniqueIDs = Array.from(new Set((layerIDs ?? []).filter(Boolean)));
    if (uniqueIDs.length === 0) return this.emitState();

    const moveWholeTrack = options?.moveWholeTrack !== false;
    const resolveMovedLayers = (allLayers: EffectsLayer[]): EffectsLayer[] => {
      const seeds = allLayers.filter(
        (l) => uniqueIDs.includes(l.id) && l.kind !== 'audio' && !l.locked
      );
      if (seeds.length === 0) return [];
      if (!moveWholeTrack) return seeds;
      const seedTrackIDs = new Set(seeds.map((l) => getLayerTrackID(l)));
      const allowedTrackIDs = new Set<string>();
      for (const tid of seedTrackIDs) {
        const trackClips = allLayers.filter(
          (l) => l.kind !== 'audio' && getLayerTrackID(l) === tid
        );
        if (trackClips.length > 0 && trackClips.every((c) => !c.locked)) {
          allowedTrackIDs.add(tid);
        }
      }
      if (allowedTrackIDs.size === 0) return [];
      return allLayers.filter(
        (l) => l.kind !== 'audio' && allowedTrackIDs.has(getLayerTrackID(l))
      );
    };

    const effNow = proj.effects;
    const activeVideoNow =
      effNow.items.find((i) => i.id === effNow.selectedItemID) ?? effNow.items[0] ?? null;
    const candidateLayers = resolveMovedLayers(effNow.layers);
    if (candidateLayers.length === 0) return this.emitState();

    const validTimingUpdates = (options?.timingUpdates ?? [])
      .map((u) => {
        if (!u || !u.layerID || !u.patch || typeof u.patch !== 'object') return null;
        const cleanPatch = this.sanitizeEffectsLayerPatch(
          u.patch as Partial<EffectsLayer>
        ) as EffectsLayerOverride;
        return Object.keys(cleanPatch).length > 0 ? { layerID: u.layerID, patch: cleanPatch } : null;
      })
      .filter((u): u is { layerID: string; patch: EffectsLayerOverride } => Boolean(u));

    const movedSetNow = new Set(candidateLayers.map((l) => l.id));
    const visibleVisualNow = (
      activeVideoNow
        ? effNow.layers.filter((l) => isLayerVisibleOnVideo(l, activeVideoNow))
        : effNow.layers
    ).filter((l) => l.kind !== 'audio');

    const trackMapNow = new Map<string, EffectsLayer[]>();
    for (const l of visibleVisualNow) {
      const tid = getLayerTrackID(l);
      const arr = trackMapNow.get(tid);
      if (arr) arr.push(l);
      else trackMapNow.set(tid, [l]);
    }
    const tracksDescNow = Array.from(trackMapNow.entries())
      .map(([trackID, clips]) => ({
        trackID,
        clips,
        maxZ: Math.max(...clips.map((c) => c.zIndex))
      }))
      .sort((a, b) => b.maxZ - a.maxZ);

    const clampedIdxNow = Math.max(0, Math.min(tracksDescNow.length, Math.round(insertIndex)));
    const touchedTrackIDsNow = Array.from(
      new Set(candidateLayers.map((l) => getLayerTrackID(l)))
    );
    const touchesPartialTrackNow = touchedTrackIDsNow.some((tid) =>
      effNow.layers.some(
        (l) => l.kind !== 'audio' && getLayerTrackID(l) === tid && !movedSetNow.has(l.id)
      )
    );
    const movedTrackIndicesNow = tracksDescNow
      .map((t, i) => (t.clips.some((c) => movedSetNow.has(c.id)) ? i : -1))
      .filter((i) => i >= 0);
    const isContiguousMovedNow =
      movedTrackIndicesNow.length > 0 &&
      movedTrackIndicesNow[movedTrackIndicesNow.length - 1] - movedTrackIndicesNow[0] + 1 ===
        movedTrackIndicesNow.length;
    const zNoOp =
      !touchesPartialTrackNow &&
      isContiguousMovedNow &&
      clampedIdxNow >= movedTrackIndicesNow[0] &&
      clampedIdxNow <= movedTrackIndicesNow[movedTrackIndicesNow.length - 1] + 1;

    if (zNoOp && validTimingUpdates.length === 0) {
      return this.emitState();
    }

    const actionLabel =
      candidateLayers.length === 1
        ? `调整层级「${candidateLayers[0].name}」`
        : touchedTrackIDsNow.length === 1
          ? `调整轨道层级「${getTrackDisplayBaseName(candidateLayers[0].name)}」`
          : `调整 ${touchedTrackIDsNow.length} 条轨道层级`;

    this.recordEffectsMutation(
      proj.id,
      actionLabel,
      `已${actionLabel}（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const eff = target.effects;
        const vid =
          options?.videoItemID != null
            ? eff.items.find((i) => i.id === options.videoItemID) ?? null
            : null;
        const useVideoOverride = Boolean(vid && eff.items.length > 1);

        for (const { layerID, patch } of validTimingUpdates) {
          const layer = eff.layers.find((l) => l.id === layerID);
          if (!layer || layer.locked) continue;
          const patchKeys = Object.keys(patch) as Array<keyof EffectsLayerOverride>;
          if (useVideoOverride && vid && layer.scope === 'template') {
            if (!vid.layerOverrides) vid.layerOverrides = {};
            vid.layerOverrides[layerID] = {
              ...(vid.layerOverrides[layerID] ?? {}),
              ...patch
            };
          } else {
            Object.assign(layer, patch);
            const activeVid =
              vid ?? eff.items.find((i) => i.id === eff.selectedItemID) ?? null;
            if (activeVid?.layerOverrides?.[layerID]) {
              for (const k of patchKeys) {
                delete activeVid.layerOverrides[layerID][k];
              }
              if (Object.keys(activeVid.layerOverrides[layerID]).length === 0) {
                delete activeVid.layerOverrides[layerID];
              }
              if (Object.keys(activeVid.layerOverrides).length === 0) {
                activeVid.layerOverrides = null;
              }
            }
          }
        }

        if (zNoOp) return;

        normalizeEffectsLayerZIndices(eff.layers);
        const activeVideo =
          eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
        const movedLayers = resolveMovedLayers(eff.layers);
        if (movedLayers.length === 0) return;
        const movedSet = new Set(movedLayers.map((l) => l.id));

        const visibleVisual = (
          activeVideo
            ? eff.layers.filter((l) => isLayerVisibleOnVideo(l, activeVideo))
            : eff.layers
        ).filter((l) => l.kind !== 'audio');

        const trackMap = new Map<string, EffectsLayer[]>();
        for (const l of visibleVisual) {
          const tid = getLayerTrackID(l);
          const arr = trackMap.get(tid);
          if (arr) arr.push(l);
          else trackMap.set(tid, [l]);
        }

        const tracksDesc = Array.from(trackMap.entries())
          .map(([trackID, clips]) => ({
            trackID,
            clips,
            maxZ: Math.max(...clips.map((c) => c.zIndex))
          }))
          .sort((a, b) => b.maxZ - a.maxZ);

        const clampedInsert = Math.max(0, Math.min(tracksDesc.length, Math.round(insertIndex)));

        let aboveRem: { minZ: number; maxZ: number } | null = null;
        for (let j = clampedInsert - 1; j >= 0; j--) {
          const rem = tracksDesc[j].clips.filter((c) => !movedSet.has(c.id));
          if (rem.length > 0) {
            aboveRem = {
              minZ: Math.min(...rem.map((c) => c.zIndex)),
              maxZ: Math.max(...rem.map((c) => c.zIndex))
            };
            break;
          }
        }
        let belowRem: { minZ: number; maxZ: number } | null = null;
        for (let j = clampedInsert; j < tracksDesc.length; j++) {
          const rem = tracksDesc[j].clips.filter((c) => !movedSet.has(c.id));
          if (rem.length > 0) {
            belowRem = {
              minZ: Math.min(...rem.map((c) => c.zIndex)),
              maxZ: Math.max(...rem.map((c) => c.zIndex))
            };
            break;
          }
        }

        const movedByOldTrack = new Map<string, EffectsLayer[]>();
        for (const l of movedLayers) {
          const tid = getLayerTrackID(l);
          const arr = movedByOldTrack.get(tid);
          if (arr) arr.push(l);
          else movedByOldTrack.set(tid, [l]);
        }
        for (const [oldTrackID, group] of movedByOldTrack.entries()) {
          const remainingPeers = eff.layers.filter(
            (l) => l.kind !== 'audio' && getLayerTrackID(l) === oldTrackID && !movedSet.has(l.id)
          );
          if (remainingPeers.length > 0) {
            const oldTrackMatchesMovedID = group.some((m) => m.id === oldTrackID);
            const remainingTrackID = oldTrackMatchesMovedID ? makeUUID() : oldTrackID;
            for (const peer of remainingPeers) {
              peer.trackID = remainingTrackID;
            }
            const newMovedTrackID = makeUUID();
            for (const m of group) {
              m.trackID = newMovedTrackID;
            }
          }
        }

        const allOtherVisual = eff.layers.filter(
          (l) => l.kind !== 'audio' && !movedSet.has(l.id)
        );
        const maxOtherZ =
          allOtherVisual.length > 0 ? Math.max(...allOtherVisual.map((l) => l.zIndex)) : 0;
        const minOtherZ =
          allOtherVisual.length > 0 ? Math.min(...allOtherVisual.map((l) => l.zIndex)) : 0;

        let baseZ: number | null = null;
        if (aboveRem && belowRem) {
          baseZ = belowRem.maxZ + 0.5;
        } else if (belowRem) {
          baseZ = Math.max(belowRem.maxZ, maxOtherZ) + 0.5;
        } else if (aboveRem) {
          baseZ = Math.min(aboveRem.minZ, minOtherZ) - 0.5;
        }

        if (baseZ !== null) {
          const movedSorted = [...movedLayers].sort((a, b) => a.zIndex - b.zIndex);
          const halfSpan = (movedSorted.length - 1) / 2;
          movedSorted.forEach((l, i) => {
            l.zIndex = baseZ! + (i - halfSpan) * 0.0001;
          });
        }

        normalizeEffectsLayerZIndices(eff.layers);
      }
    );
    return this.emitState();
  }

  pasteEffectsLayer(
    sourceLayer: EffectsLayer,
    options?: {
      pasteAtTime?: number | null;
      keepOriginalTiming?: boolean;
      scope?: EffectsLayerScope;
      placement?: 'sameTrack' | 'newTrack';
      preferAfterSource?: boolean;
    }
  ): StudioStateSnapshot {
    if (this.locked || !sourceLayer || typeof sourceLayer !== 'object' || !sourceLayer.kind) {
      return this.emitState();
    }
    // Sanitize pasted layer fields & strip unauthorized mediaPath/audioPath (BUG-062)
    const sanitizedFields = this.sanitizeEffectsLayerPatch(sourceLayer);
    const safeSourceLayer: EffectsLayer = {
      ...sourceLayer,
      ...sanitizedFields,
      mediaPath:
        typeof sanitizedFields.mediaPath === 'string' ? sanitizedFields.mediaPath : undefined,
      audioPath:
        typeof sanitizedFields.audioPath === 'string' ? sanitizedFields.audioPath : undefined
    };
    const proj = this.project;
    const eff = proj.effects;
    const activeVideo =
      eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;

    const requestedPlacement: 'sameTrack' | 'newTrack' =
      options?.placement ?? (options?.keepOriginalTiming ? 'newTrack' : 'sameTrack');
    const resolvedScope: EffectsLayerScope = options?.scope ?? safeSourceLayer.scope;
    const rawSourceTrackID = safeSourceLayer.kind === 'audio' ? null : getLayerTrackID(safeSourceLayer);
    const expectedSameTrackID =
      rawSourceTrackID &&
      resolvedScope === 'videoOnly' &&
      activeVideo?.id &&
      safeSourceLayer.ownerVideoID &&
      activeVideo.id !== safeSourceLayer.ownerVideoID
        ? `${rawSourceTrackID}::${activeVideo.id}`
        : rawSourceTrackID;

    const cloned = cloneEffectsLayerForPaste({
      existingLayers: eff.layers,
      sourceLayer: safeSourceLayer,
      pasteAtTime: options?.pasteAtTime ?? null,
      targetVideo: activeVideo,
      scope: options?.scope,
      keepOriginalTiming: options?.keepOriginalTiming,
      placement: requestedPlacement,
      preferAfterSource: options?.preferAfterSource
    });

    const landedSameTrack =
      sourceLayer.kind !== 'audio' &&
      expectedSameTrackID != null &&
      getLayerTrackID(cloned) === expectedSameTrackID;
    const spilledToNewTrack =
      sourceLayer.kind !== 'audio' && requestedPlacement === 'sameTrack' && !landedSameTrack;

    const rng = activeVideo ? resolveLayerTimeRange(cloned, activeVideo) : null;
    const rangeTag =
      rng && !rng.outOfBounds ? `（${rng.start.toFixed(1)}–${rng.end.toFixed(1)}s）` : '';

    const isDuplicate = Boolean(options?.preferAfterSource || options?.keepOriginalTiming);
    const actionVerb = isDuplicate ? '创建特效副本' : '粘贴特效';
    let statusMsg: string;
    if (sourceLayer.kind === 'audio') {
      statusMsg = `已在独立音效轨${isDuplicate ? '创建副本' : '粘贴'}「${cloned.name}」${rangeTag}（可用 ${this.undoShortcutLabel()} 撤销）。`;
    } else if (landedSameTrack) {
      statusMsg = `已在同一轨道${isDuplicate ? '创建副本' : '粘贴'}「${cloned.name}」${rangeTag}（可用 ${this.undoShortcutLabel()} 撤销）。`;
    } else if (spilledToNewTrack) {
      statusMsg = `原轨道时间已满，已在新轨道${isDuplicate ? '创建副本' : '粘贴'}「${cloned.name}」${rangeTag}（可用 ${this.undoShortcutLabel()} 撤销）。`;
    } else {
      statusMsg = `已在新轨道原位叠加「${cloned.name}」${rangeTag}（可用 ${this.undoShortcutLabel()} 撤销）。`;
    }

    this.recordEffectsMutation(
      proj.id,
      `${actionVerb}「${cloned.name}」`,
      statusMsg,
      (target) => {
        if (landedSameTrack && expectedSameTrackID) {
          for (const existing of target.effects.layers) {
            if (
              existing.kind !== 'audio' &&
              getLayerTrackID(existing) === expectedSameTrackID &&
              !existing.trackID
            ) {
              existing.trackID = expectedSameTrackID;
            }
          }
        }
        target.effects.layers.push(cloned);
        normalizeEffectsLayerZIndices(target.effects.layers);
        target.effects.selectedLayerID = cloned.id;
      }
    );
    return this.emitState();
  }

  duplicateEffectsLayer(
    layerID: string,
    options?: { newTrack?: boolean }
  ): StudioStateSnapshot {
    const eff = this.project.effects;
    const raw = eff.layers.find((l) => l.id === layerID);
    if (!raw) return this.emitState();
    const activeVideo =
      eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
    const effective = getEffectiveLayerForVideo(raw, activeVideo);

    if (options?.newTrack) {
      return this.pasteEffectsLayer(effective, {
        keepOriginalTiming: true,
        placement: 'newTrack'
      });
    }

    const srcRange = activeVideo ? resolveLayerTimeRange(effective, activeVideo) : null;
    const afterEnd =
      effective.timingMode === 'fullDuration'
        ? null
        : srcRange && !srcRange.outOfBounds
          ? Number(srcRange.end.toFixed(2))
          : Number(Math.max(0, (effective.startOffset || 0) + (effective.duration || 3)).toFixed(2));

    return this.pasteEffectsLayer(effective, {
      pasteAtTime: afterEnd,
      keepOriginalTiming: false,
      placement: 'sameTrack',
      preferAfterSource: true
    });
  }

  splitEffectsLayerAt(layerID: string, timelineTime: number): StudioStateSnapshot {
    const proj = this.project;
    const eff = proj.effects;
    const raw = eff.layers.find((l) => l.id === layerID);
    if (!raw || raw.locked) return this.emitState();
    const activeVideo =
      eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
    if (!activeVideo || !isLayerVisibleOnVideo(raw, activeVideo)) return this.emitState();
    const effective = getEffectiveLayerForVideo(raw, activeVideo);
    const res = splitEffectsLayerAt(effective, activeVideo, timelineTime, eff.layers);
    if (!res.didSplit || !res.leftPatch || !res.rightLayer) {
      this.message = '请将播放头移到所选特效轨道中间位置再执行分割。';
      return this.emitState();
    }
    this.recordEffectsMutation(
      proj.id,
      `分割特效轨「${raw.name}」`,
      `已在播放头处分割「${raw.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const targetEff = target.effects;
        const left = targetEff.layers.find((l) => l.id === layerID);
        const vid = targetEff.items.find((i) => i.id === activeVideo.id);
        const leftPatchWithTiming: Partial<EffectsLayer> = { ...res.leftPatch };
        if (vid?.layerOverrides?.[layerID]) {
          if (
            vid.layerOverrides[layerID].startOffset !== undefined &&
            leftPatchWithTiming.startOffset === undefined
          ) {
            leftPatchWithTiming.startOffset = effective.startOffset;
          }
          if (
            vid.layerOverrides[layerID].timingMode !== undefined &&
            leftPatchWithTiming.timingMode === undefined
          ) {
            leftPatchWithTiming.timingMode = effective.timingMode;
          }
        }
        if (left) {
          Object.assign(left, leftPatchWithTiming);
        }
        if (vid?.layerOverrides?.[layerID]) {
          delete vid.layerOverrides[layerID].duration;
          delete vid.layerOverrides[layerID].startOffset;
          delete vid.layerOverrides[layerID].timingMode;
          delete vid.layerOverrides[layerID].keyframes;
          if (Object.keys(vid.layerOverrides[layerID]).length === 0) {
            delete vid.layerOverrides[layerID];
          }
        }
        targetEff.layers.push(res.rightLayer!);
        normalizeEffectsLayerZIndices(targetEff.layers);
        targetEff.selectedLayerID = res.rightLayer!.id;
      }
    );
    return this.emitState();
  }

  deleteEffectsLayer(layerID: string): StudioStateSnapshot {
    const proj = this.project;
    const victim = proj.effects.layers.find((l) => l.id === layerID);
    if (!victim) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      `删除图层「${victim.name}」`,
      `已删除图层「${victim.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const eff = target.effects;
        eff.layers = eff.layers.filter((l) => l.id !== layerID);
        for (const item of eff.items) {
          if (item.layerOverrides && item.layerOverrides[layerID]) {
            delete item.layerOverrides[layerID];
          }
        }
        if (eff.selectedLayerID === layerID) {
          eff.selectedLayerID = eff.layers[eff.layers.length - 1]?.id ?? null;
        }
      }
    );
    return this.emitState();
  }

  batchUpdateEffectsLayers(
    updates: Array<{ layerID: string; patch: EffectsLayerOverride }>,
    videoItemID?: string | null,
    actionLabel?: string
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    if (!Array.isArray(updates) || updates.length === 0) return this.emitState();
    const validUpdates = updates
      .map((u) => {
        if (!u || !u.layerID || !u.patch || typeof u.patch !== 'object') return null;
        const cleanPatch = this.sanitizeEffectsLayerPatch(
          u.patch as Partial<EffectsLayer>
        ) as EffectsLayerOverride;
        return Object.keys(cleanPatch).length > 0 ? { layerID: u.layerID, patch: cleanPatch } : null;
      })
      .filter((u): u is { layerID: string; patch: EffectsLayerOverride } => Boolean(u));
    if (validUpdates.length === 0) return this.emitState();

    const label = safeTrimmedString(actionLabel, 80) || `批量调整 ${validUpdates.length} 个图层`;
    this.recordEffectsMutation(
      proj.id,
      label,
      `已${label}（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const eff = target.effects;
        const vid =
          videoItemID != null
            ? eff.items.find((i) => i.id === videoItemID) ?? null
            : null;
        const useVideoOverride = Boolean(vid && eff.items.length > 1);

        for (const { layerID, patch } of validUpdates) {
          const layer = eff.layers.find((l) => l.id === layerID);
          if (!layer) continue;
          const patchKeys = Object.keys(patch) as Array<keyof EffectsLayerOverride>;
          const onlyVisibility = patchKeys.length === 1 && patchKeys[0] === 'visible';
          if (layer.locked && !onlyVisibility) continue;

          if (useVideoOverride && vid && layer.scope === 'template') {
            if (!vid.layerOverrides) vid.layerOverrides = {};
            vid.layerOverrides[layerID] = {
              ...(vid.layerOverrides[layerID] ?? {}),
              ...patch
            };
          } else {
            Object.assign(layer, patch);
            const activeVid =
              vid ?? eff.items.find((i) => i.id === eff.selectedItemID) ?? null;
            if (activeVid?.layerOverrides?.[layerID]) {
              for (const k of patchKeys) {
                delete activeVid.layerOverrides[layerID][k];
              }
              if (Object.keys(activeVid.layerOverrides[layerID]).length === 0) {
                delete activeVid.layerOverrides[layerID];
              }
              if (Object.keys(activeVid.layerOverrides).length === 0) {
                activeVid.layerOverrides = null;
              }
            }
          }
        }
      }
    );
    return this.emitState();
  }

  batchDeleteEffectsLayers(layerIDs: string[]): StudioStateSnapshot {
    const proj = this.project;
    const uniqueIDs = Array.from(new Set(layerIDs.filter(Boolean)));
    if (uniqueIDs.length === 0) return this.emitState();
    const victims = proj.effects.layers.filter(
      (l) => uniqueIDs.includes(l.id) && !l.locked
    );
    if (victims.length === 0) {
      this.message = '所选图层均已锁定，请先解锁后再删除。';
      return this.emitState();
    }
    const victimSet = new Set(victims.map((v) => v.id));
    this.recordEffectsMutation(
      proj.id,
      `批量删除 ${victims.length} 个图层`,
      `已批量删除 ${victims.length} 个图层（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const eff = target.effects;
        eff.layers = eff.layers.filter((l) => !victimSet.has(l.id));
        for (const item of eff.items) {
          if (!item.layerOverrides) continue;
          for (const id of victimSet) {
            delete item.layerOverrides[id];
          }
          if (Object.keys(item.layerOverrides).length === 0) {
            item.layerOverrides = null;
          }
        }
        if (eff.selectedLayerID && victimSet.has(eff.selectedLayerID)) {
          eff.selectedLayerID = eff.layers[eff.layers.length - 1]?.id ?? null;
        }
      }
    );
    return this.emitState();
  }

  updateEffectsTrack(
    trackID: string,
    patch: { visible?: boolean; locked?: boolean }
  ): StudioStateSnapshot {
    const proj = this.project;
    const eff = proj.effects;
    const activeVideo =
      eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
    const matched = eff.layers.filter(
      (l) =>
        l.kind !== 'audio' &&
        getLayerTrackID(l) === trackID &&
        (!activeVideo || isLayerVisibleOnVideo(l, activeVideo))
    );
    if (matched.length === 0) return this.emitState();
    const baseName = getTrackDisplayBaseName(matched[0].name);
    const label =
      patch.visible !== undefined
        ? patch.visible
          ? `显示轨道「${baseName}」`
          : `隐藏轨道「${baseName}」`
        : patch.locked
          ? `锁定轨道「${baseName}」`
          : `解锁轨道「${baseName}」`;
    this.recordEffectsMutation(
      proj.id,
      label,
      '',
      (target) => {
        const targetEff = target.effects;
        const vid = activeVideo
          ? targetEff.items.find((i) => i.id === activeVideo.id) ?? null
          : null;
        for (const l of targetEff.layers) {
          if (
            l.kind !== 'audio' &&
            getLayerTrackID(l) === trackID &&
            (!vid || isLayerVisibleOnVideo(l, vid))
          ) {
            if (patch.visible !== undefined) {
              l.visible = patch.visible;
              if (vid?.layerOverrides?.[l.id] && vid.layerOverrides[l.id].visible !== undefined) {
                delete vid.layerOverrides[l.id].visible;
                if (Object.keys(vid.layerOverrides[l.id]).length === 0) {
                  delete vid.layerOverrides[l.id];
                }
              }
            }
            if (patch.locked !== undefined) {
              l.locked = patch.locked;
            }
          }
        }
      }
    );
    return this.emitState();
  }

  deleteEffectsTrack(trackID: string): StudioStateSnapshot {
    const proj = this.project;
    const eff = proj.effects;
    const activeVideo =
      eff.items.find((i) => i.id === eff.selectedItemID) ?? eff.items[0] ?? null;
    const victims = eff.layers.filter(
      (l) =>
        l.kind !== 'audio' &&
        getLayerTrackID(l) === trackID &&
        (!activeVideo || isLayerVisibleOnVideo(l, activeVideo))
    );
    if (victims.length === 0) return this.emitState();
    const victimIDs = new Set(victims.map((v) => v.id));
    const baseName = getTrackDisplayBaseName(victims[0].name);
    this.recordEffectsMutation(
      proj.id,
      `删除轨道「${baseName}」`,
      `已删除轨道「${baseName}」（共 ${victims.length} 个片段，可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const targetEff = target.effects;
        targetEff.layers = targetEff.layers.filter((l) => !victimIDs.has(l.id));
        for (const item of targetEff.items) {
          if (!item.layerOverrides) continue;
          for (const vid of victimIDs) {
            delete item.layerOverrides[vid];
          }
          if (Object.keys(item.layerOverrides).length === 0) {
            item.layerOverrides = null;
          }
        }
        if (targetEff.selectedLayerID && victimIDs.has(targetEff.selectedLayerID)) {
          targetEff.selectedLayerID = targetEff.layers[targetEff.layers.length - 1]?.id ?? null;
        }
      }
    );
    return this.emitState();
  }

  detachEffectsLayerToNewTrack(layerID: string): StudioStateSnapshot {
    const proj = this.project;
    const eff = proj.effects;
    const targetLayer = eff.layers.find((l) => l.id === layerID);
    if (!targetLayer || targetLayer.kind === 'audio') return this.emitState();
    const oldTrackID = getLayerTrackID(targetLayer);
    const siblings = eff.layers.filter(
      (l) => l.kind !== 'audio' && getLayerTrackID(l) === oldTrackID
    );
    if (siblings.length <= 1) return this.emitState();

    this.recordEffectsMutation(
      proj.id,
      `独立为新轨道「${targetLayer.name}」`,
      `已将「${targetLayer.name}」独立拆分为新轨道（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const targetEff = target.effects;
        normalizeEffectsLayerZIndices(targetEff.layers);
        const cur = targetEff.layers.find((l) => l.id === layerID);
        if (!cur) return;
        const curOldTrack = getLayerTrackID(cur);
        const trackPeers = targetEff.layers.filter(
          (l) => l.kind !== 'audio' && getLayerTrackID(l) === curOldTrack
        );
        const maxPeerZ = trackPeers.reduce((m, l) => Math.max(m, l.zIndex), cur.zIndex);
        // Ensure remaining peers keep a stable explicit trackID if old trackID happened to be cur.id
        const remainingTrackID = curOldTrack === cur.id ? makeUUID() : curOldTrack;
        for (const peer of trackPeers) {
          if (peer.id !== cur.id) {
            peer.trackID = remainingTrackID;
          }
        }
        cur.trackID = makeUUID();
        cur.zIndex = maxPeerZ + 0.5;
        normalizeEffectsLayerZIndices(targetEff.layers);
        targetEff.selectedLayerID = cur.id;
      }
    );
    return this.emitState();
  }

  updateEffectsV2Settings(
    patch: Partial<{
      originalVolume: number;
      smartDucking: boolean;
      duckingFloorRatio: number;
      resolution: ExportResolution;
      aspectFit: StitchAspectFitMode;
    }>
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const patchKeys = Object.keys(patch).sort();
    const isContinuous =
      patchKeys.length > 0 &&
      patchKeys.every((k) => k === 'originalVolume' || k === 'duckingFloorRatio');
    this.recordEffectsMutation(
      proj.id,
      '调整全局音效与输出参数',
      '',
      (target) => {
        const eff = target.effects;
        if (patch.originalVolume !== undefined) {
          eff.originalVolume = safeFiniteNumber(patch.originalVolume, eff.originalVolume, 0, 4);
        }
        if (patch.smartDucking !== undefined) eff.smartDucking = Boolean(patch.smartDucking);
        if (patch.duckingFloorRatio !== undefined) {
          eff.duckingFloorRatio = safeFiniteNumber(
            patch.duckingFloorRatio,
            eff.duckingFloorRatio,
            0,
            1
          );
        }
        if (patch.resolution !== undefined) eff.resolution = patch.resolution;
        if (patch.aspectFit !== undefined) eff.aspectFit = patch.aspectFit;
      },
      isContinuous ? `v2settings:${patchKeys.join(',')}` : undefined
    );
    return this.emitState();
  }

  // Main Video Track Light Editing (Per Video)
  splitEffectsVideoAt(itemID: string, timelineTime: number): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    const segs = getEffectiveVideoSegments(item);
    const res = splitVideoSegmentsAt(segs, timelineTime);
    if (!res.didSplit) {
      this.message = '请先将播放头移动到片段中间位置再点击分割。';
      return this.emitState();
    }
    this.recordEffectsMutation(
      proj.id,
      '分割主视频轨',
      `已分割「${item.name}」主视频轨（共 ${res.segments.length} 段，可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (it) it.segments = res.segments;
      }
    );
    return this.emitState();
  }

  deleteEffectsVideoSegment(
    itemID: string,
    segmentIndex: number,
    rippleSync = false
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    const segs = getEffectiveVideoSegments(item);
    const res = deleteVideoSegmentAt(segs, segmentIndex);
    if (!res.deleted) {
      this.message = '主视频轨至少保留 1 个片段；可先分割后再删多余段。';
      return this.emitState();
    }
    const deletedSpan = computeSegmentTimelineSpan(segs, segmentIndex);
    let rippleSummary = '';
    this.recordEffectsMutation(
      proj.id,
      rippleSync ? '波纹删除主轨片段' : '删除主轨片段',
      '',
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const beforeVideo = {
          duration: it.duration,
          segments: segs,
          slotSpans: it.slotSpans ? structuredClone(it.slotSpans) : null
        };
        if (rippleSync && deletedSpan) {
          const r = applyMainTrackRippleSync({
            item: it,
            layers: target.effects.layers,
            totalVideoCount: target.effects.items.length,
            pivotTime: deletedSpan.end,
            deltaSeconds: -deletedSpan.duration,
            deletedWindow: { start: deletedSpan.start, end: deletedSpan.end },
            beforeVideo
          });
          const touched = r.shiftedLayerCount + r.shiftedCueCount + r.removedCueCount + r.shiftedMarkerCount + r.removedMarkerCount;
          if (touched > 0) {
            rippleSummary = `，已波纹联动 ${r.shiftedLayerCount} 个特效层与 ${r.shiftedCueCount + r.removedCueCount} 条字幕`;
          }
        }
        it.segments = res.segments;
      }
    );
    this.message = `已删除所选主轨片段${rippleSummary}（可用 ${this.undoShortcutLabel()} 撤销）。`;
    return this.emitState();
  }

  toggleEffectsVideoSegmentMute(itemID: string, segmentIndex: number): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    const segs = getEffectiveVideoSegments(item);
    if (segmentIndex < 0 || segmentIndex >= segs.length) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '切换主轨片段静音',
      '',
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const nextSegs = getEffectiveVideoSegments(it);
        if (nextSegs[segmentIndex]) {
          nextSegs[segmentIndex].muted = !nextSegs[segmentIndex].muted;
          it.segments = nextSegs;
        }
      }
    );
    return this.emitState();
  }

  trimEffectsVideoSegment(
    itemID: string,
    segmentIndex: number,
    start: number,
    end: number,
    rippleSync = false
  ): StudioStateSnapshot {
    const proj = this.project;
    if (!proj.effects.items.some((i) => i.id === itemID)) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      rippleSync ? '波纹裁剪主视频片段' : '裁剪主视频片段',
      '',
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const beforeSegs = getEffectiveVideoSegments(it);
        const afterSegs = trimVideoSegment(beforeSegs, segmentIndex, start, end, it.duration);
        if (rippleSync) {
          const oldSpan = computeSegmentTimelineSpan(beforeSegs, segmentIndex);
          const newSpan = computeSegmentTimelineSpan(afterSegs, segmentIndex);
          if (oldSpan && newSpan) {
            const delta = Number((newSpan.duration - oldSpan.duration).toFixed(3));
            const oldSeg = beforeSegs[segmentIndex];
            const newSeg = afterSegs[segmentIndex];
            const isLeftOnlyTrim =
              Math.abs(newSeg.start - oldSeg.start) > 0.005 &&
              Math.abs(newSeg.end - oldSeg.end) <= 0.005;
            const pivotTime = isLeftOnlyTrim ? oldSpan.start : oldSpan.end;
            const deletedWindow =
              delta < -0.005
                ? isLeftOnlyTrim
                  ? { start: oldSpan.start, end: Number((oldSpan.start - delta).toFixed(3)) }
                  : { start: newSpan.end, end: oldSpan.end }
                : null;
            if (Math.abs(delta) >= 0.005) {
              applyMainTrackRippleSync({
                item: it,
                layers: target.effects.layers,
                totalVideoCount: target.effects.items.length,
                pivotTime,
                deltaSeconds: delta,
                deletedWindow,
                beforeVideo: {
                  duration: it.duration,
                  segments: beforeSegs,
                  slotSpans: it.slotSpans ? structuredClone(it.slotSpans) : null
                }
              });
            }
          }
        }
        it.segments = afterSegs;
      },
      `trimSeg:${itemID}:${segmentIndex}:${rippleSync ? 'r' : 'f'}`
    );
    return this.emitState();
  }

  setEffectsVideoSegmentSpeed(
    itemID: string,
    segmentIndex: number,
    playbackRate: number,
    rippleSync = false
  ): StudioStateSnapshot {
    const proj = this.project;
    if (!proj.effects.items.some((i) => i.id === itemID)) return this.emitState();
    const rate = normalizePlaybackRate(playbackRate);
    this.recordEffectsMutation(
      proj.id,
      rippleSync ? '波纹调整主视频片段倍速' : '调整主视频片段倍速',
      `已将主视频第 ${segmentIndex + 1} 段倍速设为 ${rate}x${rippleSync ? '（已波纹联动后续轨道）' : ''}（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const beforeSegs = getEffectiveVideoSegments(it);
        const afterSegs = setVideoSegmentPlaybackRate(beforeSegs, segmentIndex, rate);
        if (rippleSync) {
          const oldSpan = computeSegmentTimelineSpan(beforeSegs, segmentIndex);
          const newSpan = computeSegmentTimelineSpan(afterSegs, segmentIndex);
          if (oldSpan && newSpan) {
            const delta = Number((newSpan.duration - oldSpan.duration).toFixed(3));
            const oldRate = normalizePlaybackRate(beforeSegs[segmentIndex]?.playbackRate);
            const scale = oldSpan.duration > 0.005 ? newSpan.duration / oldSpan.duration : oldRate / rate;
            if (Math.abs(delta) >= 0.005) {
              applyMainTrackRippleSync({
                item: it,
                layers: target.effects.layers,
                totalVideoCount: target.effects.items.length,
                pivotTime: oldSpan.end,
                deltaSeconds: delta,
                rescaledWindow: {
                  start: oldSpan.start,
                  end: oldSpan.end,
                  scale
                },
                beforeVideo: {
                  duration: it.duration,
                  segments: beforeSegs,
                  slotSpans: it.slotSpans ? structuredClone(it.slotSpans) : null
                }
              });
            }
          }
        }
        it.segments = afterSegs;
      },
      `segSpeed:${itemID}:${segmentIndex}:${rippleSync ? 'r' : 'f'}`
    );
    return this.emitState();
  }

  resetEffectsVideoCuts(itemID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '还原主轨剪辑',
      `已重置「${item.name}」主轨剪辑并同步对齐图层、字幕与标记（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        // Map cut-timeline layers, slotSpans, subtitle cues & markers back to source timestamps before clearing segments (BUG-032)
        const prevSegs = Array.isArray(it.segments) && it.segments.length > 0 ? it.segments : null;
        if (prevSegs) {
          const mapTimelineToSource = (tlTime: number): number => {
            let cursor = 0;
            for (const seg of prevSegs) {
              const rate = normalizePlaybackRate(seg.playbackRate);
              const effDur = Math.max(0.05, (seg.end - seg.start) / rate);
              if (tlTime <= cursor + effDur + 0.002) {
                const local = Math.max(0, Math.min(effDur, tlTime - cursor));
                return Math.max(0, Math.min(it.duration, seg.start + local * rate));
              }
              cursor += effDur;
            }
            const last = prevSegs[prevSegs.length - 1];
            const over = Math.max(0, tlTime - cursor);
            return Math.max(0, Math.min(it.duration, (last?.end ?? it.duration) + over));
          };

          const beforeVideo = {
            duration: it.duration,
            segments: prevSegs,
            slotSpans: it.slotSpans ? structuredClone(it.slotSpans) : null
          };

          // Reverse-map fromStart layers & per-video overrides back to source timeline
          const usePerVideoOverride = target.effects.items.length > 1;
          for (const layer of target.effects.layers) {
            if (!isLayerVisibleOnVideo(layer, it)) continue;
            const eff = getEffectiveLayerForVideo(layer, it);
            if (eff.timingMode !== 'fromStart') continue;
            const rng = resolveLayerTimeRange(eff, beforeVideo);
            if (rng.boundSlotName) continue;
            const oldStart = rng.outOfBounds ? Math.max(0, Number(eff.startOffset) || 0) : rng.start;
            const oldEnd = rng.outOfBounds
              ? oldStart + Math.max(0.1, Number(eff.duration) || 0)
              : rng.end;
            const mappedStart = Number(mapTimelineToSource(oldStart).toFixed(2));
            const mappedEnd = Number(Math.max(mappedStart + 0.1, mapTimelineToSource(oldEnd)).toFixed(2));
            const mappedDur =
              eff.duration !== null && eff.duration !== undefined
                ? Number(Math.max(0.1, mappedEnd - mappedStart).toFixed(2))
                : undefined;
            let mappedKeyframes = eff.keyframes;
            if (Array.isArray(eff.keyframes) && eff.keyframes.length > 0) {
              mappedKeyframes = eff.keyframes.map((kf) => {
                const absOld = oldStart + Math.max(0, Number(kf.time) || 0);
                const absNew = mapTimelineToSource(absOld);
                return {
                  ...kf,
                  time: Math.max(0, Number((absNew - mappedStart).toFixed(3)))
                };
              });
            }
            const startChanged = Math.abs(mappedStart - eff.startOffset) >= 0.005;
            const durChanged =
              mappedDur !== undefined && Math.abs(mappedDur - (eff.duration ?? mappedDur)) >= 0.01;
            if (!startChanged && !durChanged && !mappedKeyframes) continue;

            if (layer.scope === 'template' && usePerVideoOverride) {
              if (!it.layerOverrides) it.layerOverrides = {};
              it.layerOverrides[layer.id] = {
                ...(it.layerOverrides[layer.id] ?? {}),
                ...(startChanged ? { startOffset: mappedStart } : {}),
                ...(durChanged ? { duration: mappedDur } : {}),
                ...(mappedKeyframes ? { keyframes: mappedKeyframes } : {})
              };
            } else {
              if (startChanged) layer.startOffset = mappedStart;
              if (durChanged && mappedDur !== undefined) layer.duration = mappedDur;
              if (mappedKeyframes) layer.keyframes = mappedKeyframes;
              if (it.layerOverrides?.[layer.id]) {
                if (startChanged) delete it.layerOverrides[layer.id].startOffset;
                if (durChanged) delete it.layerOverrides[layer.id].duration;
                if (mappedKeyframes) delete it.layerOverrides[layer.id].keyframes;
                if (Object.keys(it.layerOverrides[layer.id]).length === 0) {
                  delete it.layerOverrides[layer.id];
                }
              }
            }
          }

          if (Array.isArray(it.slotSpans) && it.slotSpans.length > 0) {
            it.slotSpans = it.slotSpans.map((sp) => {
              const ns = Number(mapTimelineToSource(sp.start).toFixed(3));
              const ne = Number(Math.max(ns + 0.05, mapTimelineToSource(sp.end)).toFixed(3));
              return { ...sp, start: ns, end: Math.min(it.duration, ne) };
            });
          }

          if (Array.isArray(it.subtitleCues) && it.subtitleCues.length > 0) {
            const minCueLen = Math.min(0.1, it.duration);
            it.subtitleCues = sortSubtitleCues(
              it.subtitleCues.map((c) => {
                const rawNs = mapTimelineToSource(c.start);
                const ns = Number(
                  Math.max(0, Math.min(Math.max(0, it.duration - minCueLen), rawNs)).toFixed(3)
                );
                const ne = Number(
                  Math.min(it.duration, Math.max(ns + minCueLen, mapTimelineToSource(c.end))).toFixed(3)
                );
                return { ...c, start: ns, end: ne };
              })
            );
          }
          if (Array.isArray(it.markers) && it.markers.length > 0) {
            it.markers = it.markers
              .map((m) => ({ ...m, time: Number(mapTimelineToSource(m.time).toFixed(3)) }))
              .sort((a, b) => a.time - b.time);
          }
        }
        it.segments = null;
      }
    );
    return this.emitState();
  }

  // Timeline Markers CRUD (M key beat / punchline markers)
  addEffectsMarker(
    itemID: string,
    options: { time: number; label?: string; color?: string }
  ): StudioStateSnapshot {
    if (this.locked || !options || typeof options !== 'object') return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    const maxDur = getEffectiveVideoDuration(item);
    const cleanTime = Math.max(
      0,
      Math.min(maxDur, Number(safeFiniteNumber(options.time, 0, 0, maxDur).toFixed(3)))
    );
    const label = safeTrimmedString(options.label, 60) || '标记点';
    const color = safeTrimmedString(options.color, 32) || '#F59E0B';
    this.recordEffectsMutation(
      proj.id,
      `添加标记点「${label}」`,
      `已在 ${cleanTime.toFixed(2)}s 添加时间轴标记点「${label}」。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const next = [...(it.markers ?? [])];
        next.push({ id: makeUUID(), time: cleanTime, label, color });
        next.sort((a, b) => a.time - b.time);
        it.markers = next;
      }
    );
    return this.emitState();
  }

  updateEffectsMarker(
    itemID: string,
    markerID: string,
    patch: { time?: number; label?: string; color?: string }
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !item.markers?.some((m) => m.id === markerID)) return this.emitState();
    const maxDur = getEffectiveVideoDuration(item);
    this.recordEffectsMutation(
      proj.id,
      '更新标记点',
      '',
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it || !it.markers) return;
        const m = it.markers.find((x) => x.id === markerID);
        if (!m) return;
        if (patch.time !== undefined && typeof patch.time === 'number' && Number.isFinite(patch.time)) {
          m.time = Math.max(0, Math.min(maxDur, Number(patch.time.toFixed(3))));
        }
        if (patch.label !== undefined) {
          m.label = safeTrimmedString(patch.label, 60) || '标记点';
        }
        if (patch.color !== undefined) {
          const cleanColor = safeTrimmedString(patch.color, 32);
          if (cleanColor) m.color = cleanColor;
        }
        it.markers.sort((a, b) => a.time - b.time);
      },
      `marker:${itemID}:${markerID}`
    );
    return this.emitState();
  }

  deleteEffectsMarker(itemID: string, markerID: string): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !item.markers?.some((m) => m.id === markerID)) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '删除标记点',
      `已删除时间轴标记点（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it || !it.markers) return;
        it.markers = it.markers.filter((m) => m.id !== markerID);
      }
    );
    return this.emitState();
  }

  // Subtitle Track & Partial Subtitle Patching (字幕轨 + 局部遮盖改字)
  updateEffectsSubtitleConfig(patch: Partial<EffectsSubtitleConfig>): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const patchKeys = Object.keys(patch).sort();
    const discreteSubKeys = new Set([
      'enabled',
      'workMode',
      'displayMode',
      'fontId',
      'fontBold',
      'fontItalic',
      'textAlign',
      'bgEnabled',
      'bgFitText',
      'strokeEnabled',
      'shadowEnabled',
      'coverStyle'
    ]);
    const isContinuous = patchKeys.length > 0 && patchKeys.every((k) => !discreteSubKeys.has(k));
    this.recordEffectsMutation(
      proj.id,
      '调整字幕与遮盖样式',
      '',
      (target) => {
        const cur = normalizeEffectsSubtitleConfig(target.effects.subtitleConfig);
        target.effects.subtitleConfig = normalizeEffectsSubtitleConfig({ ...cur, ...patch });
      },
      isContinuous ? `subCfg:${patchKeys.join(',')}` : undefined
    );
    return this.emitState();
  }

  setEffectsSubtitleWorkMode(
    itemID: string,
    mode: SubtitleWorkMode,
    applyToExisting = true
  ): StudioStateSnapshot {
    const proj = this.project;
    this.recordEffectsMutation(
      proj.id,
      mode === 'patchSelected' ? '切换为局部改字模式' : '切换为全片加字幕模式',
      mode === 'patchSelected'
        ? '已切换为「仅改部分字幕」模式：未改动句子保持原片不变，点选修改的句子自动遮盖原字幕。'
        : '已切换为「全片加字幕」模式：全部台词直接渲染。',
      (target) => {
        const cur = normalizeEffectsSubtitleConfig(target.effects.subtitleConfig);
        target.effects.subtitleConfig = { ...cur, workMode: mode, enabled: true };
        if (applyToExisting) {
          const it = target.effects.items.find((i) => i.id === itemID);
          if (it && Array.isArray(it.subtitleCues) && it.subtitleCues.length > 0) {
            it.subtitleCues = applySubtitleWorkModeToCues(it.subtitleCues, mode);
          }
        }
      }
    );
    return this.emitState();
  }

  addEffectsSubtitleCue(
    itemID: string,
    options?: {
      start?: number;
      end?: number;
      text?: string;
      translation?: string;
      coverOriginal?: boolean;
      enabled?: boolean;
    }
  ): { snapshot: StudioStateSnapshot; createdCueID: string | null } {
    if (this.locked) return { snapshot: this.emitState(), createdCueID: null };
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return { snapshot: this.emitState(), createdCueID: null };
    const maxDur = getEffectiveVideoDuration(item);
    const curCfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
    const coverOriginal =
      options?.coverOriginal !== undefined
        ? Boolean(options.coverOriginal)
        : curCfg.workMode === 'patchSelected';
    const cue = createSubtitleCue({
      start: safeFiniteNumber(options?.start, 0, 0, maxDur),
      end: options?.end !== undefined ? safeFiniteNumber(options.end, maxDur, 0, maxDur) : undefined,
      maxDuration: maxDur,
      text: typeof options?.text === 'string' ? Array.from(options.text).slice(0, 2000).join('') : undefined,
      translation:
        typeof options?.translation === 'string'
          ? Array.from(options.translation).slice(0, 2000).join('')
          : undefined,
      enabled: options?.enabled !== undefined ? Boolean(options.enabled) : true,
      coverOriginal
    });

    this.recordEffectsMutation(
      proj.id,
      coverOriginal ? '新增遮盖改字字幕' : '新增字幕',
      coverOriginal
        ? `已在当前时刻插入局部遮盖改字字幕（可用 ${this.undoShortcutLabel()} 撤销）。`
        : `已在当前时刻插入字幕（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it) return;
        const list = Array.isArray(it.subtitleCues) ? [...it.subtitleCues] : [];
        list.push(cue);
        it.subtitleCues = sortSubtitleCues(list);
        const cfg = normalizeEffectsSubtitleConfig(target.effects.subtitleConfig);
        target.effects.subtitleConfig = { ...cfg, enabled: true };
      }
    );
    return { snapshot: this.emitState(), createdCueID: cue.id };
  }

  updateEffectsSubtitleCue(
    itemID: string,
    cueID: string,
    patch: Partial<SubtitleCue>
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !Array.isArray(item.subtitleCues)) return this.emitState();
    if (!item.subtitleCues.some((c) => c.id === cueID)) return this.emitState();

    const maxDur = getEffectiveVideoDuration(item);
    const ALLOWED_CUE_KEYS = new Set<string>([
      'start',
      'end',
      'text',
      'translation',
      'enabled',
      'coverOriginal',
      'coverBox',
      'yOverride'
    ]);
    const cleanPatch: Partial<SubtitleCue> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (!ALLOWED_CUE_KEYS.has(k) || v === undefined) continue;
      if (k === 'text' || k === 'translation') {
        if (typeof v !== 'string') continue;
        cleanPatch[k] = v.length > 2000 ? Array.from(v).slice(0, 2000).join('') : v;
      } else if (k === 'enabled' || k === 'coverOriginal') {
        cleanPatch[k] = Boolean(v);
      } else if (k === 'start' || k === 'end') {
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        cleanPatch[k] = v;
      } else if (k === 'yOverride') {
        cleanPatch.yOverride =
          v === null ? null : typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : undefined;
      } else if (k === 'coverBox') {
        if (v === null) {
          cleanPatch.coverBox = null;
        } else if (isPlainObject(v)) {
          cleanPatch.coverBox = {
            x: safeFiniteNumber(v.x, 50, 0, 100),
            y: safeFiniteNumber(v.y, 82, 0, 100),
            width: safeFiniteNumber(v.width, 86, 5, 100),
            height: safeFiniteNumber(v.height, 10, 2, 60)
          };
        }
      }
    }
    const patchKeys = Object.keys(cleanPatch).sort();
    if (patchKeys.length === 0) return this.emitState();
    const discreteCueKeys = new Set(['enabled', 'coverOriginal']);
    const isContinuous = patchKeys.length > 0 && patchKeys.every((k) => !discreteCueKeys.has(k));
    this.recordEffectsMutation(
      proj.id,
      '编辑字幕',
      '',
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it || !Array.isArray(it.subtitleCues)) return;
        const idx = it.subtitleCues.findIndex((c) => c.id === cueID);
        if (idx < 0) return;
        const cur = it.subtitleCues[idx];
        const next: SubtitleCue = { ...cur, ...cleanPatch, id: cur.id };
        // Preserve upper bound for imported overshooting SRT cues so text edits don't silently collapse timing (BUG-028)
        const upperBound = Math.max(maxDur, Number.isFinite(cur.end) ? cur.end : 0);
        const minLen = Math.min(0.12, Math.max(0.05, upperBound));
        const cleanStart = Math.max(
          0,
          Math.min(
            Math.max(0, upperBound - minLen),
            typeof next.start === 'number' && Number.isFinite(next.start) ? next.start : cur.start
          )
        );
        const cleanEnd = Math.max(
          Math.min(upperBound, cleanStart + minLen),
          Math.min(
            upperBound,
            typeof next.end === 'number' && Number.isFinite(next.end) ? next.end : cur.end
          )
        );
        next.start = Number(cleanStart.toFixed(3));
        next.end = Number(cleanEnd.toFixed(3));
        it.subtitleCues[idx] = next;
        if (cleanPatch.start !== undefined || cleanPatch.end !== undefined) {
          it.subtitleCues = sortSubtitleCues(it.subtitleCues);
        }
      },
      isContinuous ? `subCue:${itemID}:${cueID}:${patchKeys.join(',')}` : undefined
    );
    return this.emitState();
  }

  deleteEffectsSubtitleCue(itemID: string, cueID: string): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !Array.isArray(item.subtitleCues)) return this.emitState();
    if (!item.subtitleCues.some((c) => c.id === cueID)) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '删除字幕',
      `已删除该句字幕（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it || !Array.isArray(it.subtitleCues)) return;
        it.subtitleCues = it.subtitleCues.filter((c) => c.id !== cueID);
      }
    );
    return this.emitState();
  }

  splitEffectsSubtitleCueAt(
    itemID: string,
    cueID: string,
    splitTime: number
  ): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !Array.isArray(item.subtitleCues)) return this.emitState();
    const targetCue = item.subtitleCues.find((c) => c.id === cueID);
    if (!targetCue) return this.emitState();
    const res = splitSubtitleCueAt(targetCue, splitTime);
    if (!res.didSplit || !res.left || !res.right) {
      this.message = '请将播放头移到该句字幕中间位置后再拆分。';
      return this.emitState();
    }
    this.recordEffectsMutation(
      proj.id,
      '拆分字幕',
      `已将该句字幕拆分为 2 句（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (!it || !Array.isArray(it.subtitleCues)) return;
        const idx = it.subtitleCues.findIndex((c) => c.id === cueID);
        if (idx < 0) return;
        it.subtitleCues.splice(idx, 1, res.left!, res.right!);
        it.subtitleCues = sortSubtitleCues(it.subtitleCues);
      }
    );
    return this.emitState();
  }

  clearEffectsSubtitleCues(itemID: string): StudioStateSnapshot {
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !item.subtitleCues?.length) return this.emitState();
    this.recordEffectsMutation(
      proj.id,
      '清空当前视频字幕',
      `已清空「${item.name}」的字幕轨（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const it = target.effects.items.find((i) => i.id === itemID);
        if (it) it.subtitleCues = [];
      }
    );
    return this.emitState();
  }

  importSRTToEffectsVideo(
    itemID: string,
    srtPath: string,
    workMode?: SubtitleWorkMode
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    const rawPath = typeof srtPath === 'string' ? srtPath.trim() : '';
    if (!rawPath || rawPath.includes('\0')) {
      this.issue = '字幕文件路径无效。';
      return this.emitState();
    }
    if (isUncPath(rawPath)) {
      this.issue = '出于安全限制，不允许直接读取网络共享（UNC）路径字幕文件。';
      return this.emitState();
    }
    const resolvedSrt = path.resolve(rawPath);
    if (isSymlinkPath(resolvedSrt)) {
      this.issue = '出于安全限制，不允许导入符号链接字幕文件。';
      return this.emitState();
    }
    const ext = path.extname(resolvedSrt).toLowerCase();
    if (ext !== '.srt') {
      this.issue = '仅支持导入 .srt 格式字幕文件。';
      return this.emitState();
    }
    if (!this.isAuthorizedInputPath(resolvedSrt)) {
      this.issue = '出于安全限制，请通过系统文件选择器选择未授权的字幕文件。';
      return this.emitState();
    }
    const canonicalSrt = resolveCanonicalPathAllowMissing(resolvedSrt);
    if (!fs.existsSync(canonicalSrt)) {
      this.issue = `未找到字幕文件：${pathBasename(rawPath)}`;
      return this.emitState();
    }
    try {
      const st = fs.statSync(canonicalSrt);
      if (!st.isFile()) {
        this.issue = `所选路径不是有效字幕文件：${pathBasename(rawPath)}`;
        return this.emitState();
      }
      if (st.size > 10 * 1024 * 1024) {
        this.issue = 'SRT 字幕文件体积过大（超过 10 MB 限制），已拒绝读取。';
        return this.emitState();
      }
      // Auto-detect UTF-16 LE/BE, UTF-8 BOM, UTF-8, and GBK/GB18030 Chinese SRT files (BUG-011)
      const rawBuf = fs.readFileSync(canonicalSrt);
      const rawText = decodeSubtitleBufferAuto(rawBuf);
      const curCfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
      const effectiveMode = workMode ?? curCfg.workMode;
      const parsed = parseSRTToSubtitleCues(rawText, effectiveMode);
      if (parsed.length === 0) {
        this.issue = '未能从该 SRT 文件解析出有效字幕条目，请检查时间轴格式（00:00:01,000 --> 00:00:03,000）。';
        return this.emitState();
      }
      this.recordEffectsMutation(
        proj.id,
        '导入 SRT 字幕',
        `已从「${pathBasename(srtPath)}」导入 ${parsed.length} 条字幕（可用 ${this.undoShortcutLabel()} 撤销）。`,
        (target) => {
          const it = target.effects.items.find((i) => i.id === itemID);
          if (!it) return;
          it.subtitleCues = parsed;
          const cfg = normalizeEffectsSubtitleConfig(target.effects.subtitleConfig);
          target.effects.subtitleConfig = { ...cfg, enabled: true, workMode: effectiveMode };
        }
      );
    } catch (err) {
      this.setIssueIfUnlocked(this.formatFriendlyMediaError(err, pathBasename(srtPath)));
    }
    return this.emitState();
  }

  exportEffectsVideoSRT(
    itemID: string,
    destinationPath: string,
    displayMode?: SubtitleDisplayMode,
    onlyEnabled = false
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item || !Array.isArray(item.subtitleCues) || item.subtitleCues.length === 0) {
      this.setIssueIfUnlocked('当前视频暂无可导出的字幕内容。');
      return this.emitState();
    }
    try {
      const cfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
      const srt = formatSubtitleCuesToSRT(
        item.subtitleCues,
        displayMode ?? cfg.displayMode,
        onlyEnabled
      );
      if (!srt.trim()) {
        this.setIssueIfUnlocked('当前没有符合条件的有效字幕条目可导出。');
        return this.emitState();
      }
      const safeDest = this.validateExportDestinationPath(destinationPath, ['.srt'], 'SRT 字幕');
      fs.mkdirSync(path.dirname(safeDest), { recursive: true });
      writeFileAtomicSync(safeDest, srt);
      this.message = `已导出 SRT 字幕文件：${pathBasename(safeDest)}`;
    } catch (err) {
      this.setIssueIfUnlocked(this.formatFriendlyMediaError(err));
    }
    return this.emitState();
  }

  enqueueTranscribeEffectsSubtitles(
    itemID: string,
    workMode?: SubtitleWorkMode
  ): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const item = proj.effects.items.find((i) => i.id === itemID);
    if (!item) return this.emitState();
    if (
      this.taskQueue.some(
        (j) =>
          j.projectID === proj.id &&
          j.payload.kind === 'transcribeEffectsSubtitles' &&
          j.payload.itemID === itemID
      )
    ) {
      this.message = `「${item.name}」已有 AI 字幕识别任务在队列中，请稍候…`;
      return this.emitState();
    }
    if (!fs.existsSync(item.path)) {
      this.issue = `底层视频不存在：${pathBasename(item.path)}`;
      return this.emitState();
    }
    const { voiceKey, vs } = this.resolveCredentials();
    if (vs.provider === '本机 Whisper') {
      const modelsDir = defaultWhisperModelsFolder(this.storageRoot);
      const modelPath = resolveWhisperModelPath(vs.whisper, modelsDir);
      if (!modelPath || !fs.existsSync(modelPath)) {
        this.issue = '本机 Whisper 语音模型尚未下载。请点击右上角「接口设置 → 本机 Whisper」一键下载模型，或切换为 Groq / 阿里云百炼。';
        return this.emitState();
      }
    } else if (!voiceKey) {
      this.issue = `请先在右上角「接口设置」填写 ${vs.provider} 语音识别 API Key，或切换为免费「本机 Whisper」。`;
      return this.emitState();
    }

    const curCfg = normalizeEffectsSubtitleConfig(proj.effects.subtitleConfig);
    const effectiveMode = workMode ?? curCfg.workMode;
    this.issue = '';
    this.message = `已提交 AI 字幕识别任务：「${item.name}」…`;
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `AI 识别字幕：${item.name}`,
      payload: {
        kind: 'transcribeEffectsSubtitles',
        itemID: item.id,
        workMode: effectiveMode
      }
    });
  }

  // Effects Pool Tagging, Tag Catalog CRUD, Verification & Tag Default Presets
  setEffectsPoolAssetTags(assetKey: string, tags: string[]): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const safeKey = safeTrimmedString(assetKey, 300);
    if (!safeKey || !Array.isArray(tags)) return this.emitState();
    const cleaned = Array.from(new Set(tags.map((t) => safeTrimmedString(t, 40)).filter(Boolean)));
    const nextMeta = ensureTagsExistInCatalog(this.ensureEffectsPoolMeta(), cleaned);
    nextMeta.assetTags[safeKey] = cleaned;
    this.library.effectsPoolMeta = nextMeta;
    this.persistEffectsPoolMeta();
    return this.emitState();
  }

  /** Atomic single-persist update for asset tags & verified flag so dual saves never race (BUG-038). */
  updateEffectsPoolAssetMeta(
    assetKey: string,
    patch: { tags?: string[]; verified?: boolean }
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const safeKey = safeTrimmedString(assetKey, 300);
    if (!safeKey) return this.emitState();
    let meta = this.ensureEffectsPoolMeta();
    if (Array.isArray(patch.tags)) {
      const cleaned = Array.from(
        new Set(patch.tags.map((t) => safeTrimmedString(t, 40)).filter(Boolean))
      );
      meta = ensureTagsExistInCatalog(meta, cleaned);
      meta.assetTags[safeKey] = cleaned;
    }
    if (typeof patch.verified === 'boolean') {
      meta.verifiedAssets[safeKey] = patch.verified;
    }
    this.library.effectsPoolMeta = meta;
    this.persistEffectsPoolMeta();
    return this.emitState();
  }

  batchUpdateEffectsAssetTags(params: {
    assetKeys: string[];
    addTags?: string[];
    removeTags?: string[];
  }): StudioStateSnapshot {
    if (this.locked || !params || typeof params !== 'object') return this.emitState();
    const keys = Array.from(
      new Set((Array.isArray(params.assetKeys) ? params.assetKeys : []).map((k) => safeTrimmedString(k, 300)).filter(Boolean))
    );
    const toAdd = Array.from(
      new Set((Array.isArray(params.addTags) ? params.addTags : []).map((t) => safeTrimmedString(t, 40)).filter(Boolean))
    );
    const toRemove = new Set(
      (Array.isArray(params.removeTags) ? params.removeTags : []).map((t) => safeTrimmedString(t, 40)).filter(Boolean)
    );
    if (keys.length === 0 || (toAdd.length === 0 && toRemove.size === 0)) {
      return this.emitState();
    }

    let meta = ensureTagsExistInCatalog(this.ensureEffectsPoolMeta(), toAdd);
    const filesByKey = new Map(
      this.mediaLibrarySnapshot.effects.files.map((f) => [effectsPoolAssetKey(f), f])
    );

    for (const key of keys) {
      const file = filesByKey.get(key);
      const current = file
        ? resolveAssetTags(file, meta)
        : Array.isArray(meta.assetTags[key])
          ? meta.assetTags[key]
          : [];
      const nextSet = new Set(current);
      for (const t of toAdd) nextSet.add(t);
      for (const t of toRemove) nextSet.delete(t);
      meta = {
        ...meta,
        assetTags: {
          ...meta.assetTags,
          [key]: Array.from(nextSet)
        }
      };
    }

    this.library.effectsPoolMeta = meta;
    this.persistEffectsPoolMeta();
    this.message = `已批量更新 ${keys.length} 项特效素材标签。`;
    return this.emitState();
  }

  createEffectsTag(params: {
    name: string;
    group?: EffectsTagGroup;
    color?: string;
  }): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const cappedName = Array.from(typeof params?.name === 'string' ? params.name.trim() : '')
      .slice(0, 40)
      .join('')
      .trim();
    const res = createTagInEffectsPoolMeta(this.ensureEffectsPoolMeta(), {
      ...params,
      name: cappedName
    });
    this.library.effectsPoolMeta = res.meta;
    this.persistEffectsPoolMeta();
    this.message = `已新建标签「${res.created.name}」。`;
    return this.emitState();
  }

  updateEffectsTag(
    tagId: string,
    patch: { name?: string; group?: EffectsTagGroup; color?: string }
  ): StudioStateSnapshot {
    if (this.locked || !patch || typeof patch !== 'object') return this.emitState();
    const cleanPatch = {
      ...(patch.name !== undefined ? { name: safeTrimmedString(patch.name, 40) } : {}),
      ...(patch.group !== undefined ? { group: patch.group } : {}),
      ...(patch.color !== undefined ? { color: safeTrimmedString(patch.color, 32) } : {})
    };
    const res = updateTagInEffectsPoolMeta(this.ensureEffectsPoolMeta(), tagId, cleanPatch);
    this.library.effectsPoolMeta = res.meta;
    if (res.oldName !== res.newName) {
      for (const p of this.library.projects) {
        for (const layer of p.effects.layers) {
          if (layer.randomPoolTag === res.oldName) {
            layer.randomPoolTag = res.newName;
          }
        }
      }
      for (const tpl of this.library.sharedEffectsTemplates ?? []) {
        for (const layer of tpl.layers) {
          if (layer.randomPoolTag === res.oldName) {
            layer.randomPoolTag = res.newName;
          }
        }
      }
    }
    this.persistEffectsPoolMeta();
    this.message =
      res.oldName !== res.newName
        ? `已重命名标签「${res.oldName}」→「${res.newName}」并同步全部关联素材。`
        : `已更新标签「${res.newName}」。`;
    return this.emitState();
  }

  deleteEffectsTag(tagId: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const res = deleteTagInEffectsPoolMeta(this.ensureEffectsPoolMeta(), tagId);
    if (res.deletedName) {
      if (res.meta.tagPresets && Object.prototype.hasOwnProperty.call(res.meta.tagPresets, res.deletedName)) {
        const nextPresets = { ...res.meta.tagPresets };
        delete nextPresets[res.deletedName];
        res.meta.tagPresets = nextPresets;
      }
      for (const p of this.library.projects) {
        for (const layer of p.effects.layers) {
          if (layer.randomPoolTag === res.deletedName) {
            layer.randomPoolTag = null;
          }
        }
      }
      for (const tpl of this.library.sharedEffectsTemplates ?? []) {
        for (const layer of tpl.layers) {
          if (layer.randomPoolTag === res.deletedName) {
            layer.randomPoolTag = null;
          }
        }
      }
    }
    this.library.effectsPoolMeta = res.meta;
    this.persistEffectsPoolMeta();
    if (res.deletedName) {
      this.message = `已删除标签「${res.deletedName}」。`;
    }
    return this.emitState();
  }

  resetBuiltinEffectsTags(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    this.library.effectsPoolMeta = resetBuiltinTagsInEffectsPoolMeta(this.ensureEffectsPoolMeta());
    this.persistEffectsPoolMeta();
    this.message = '已恢复全部内置默认标签（自定义标签已保留）。';
    return this.emitState();
  }

  toggleEffectsPoolAssetVerified(assetKey: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const cleanKey = typeof assetKey === 'string' ? assetKey.trim() : '';
    if (!cleanKey || StudioController.DANGEROUS_OBJECT_KEYS.has(cleanKey)) {
      return this.emitState();
    }
    const meta = this.ensureEffectsPoolMeta();
    meta.verifiedAssets[cleanKey] = !meta.verifiedAssets[cleanKey];
    this.persistEffectsPoolMeta();
    return this.emitState();
  }

  updateEffectsTagDefaultPreset(
    tag: string,
    preset: EffectsTagDefaultPreset
  ): StudioStateSnapshot {
    if (this.locked || !preset || typeof preset !== 'object') return this.emitState();
    const cleanTag = safeTrimmedString(tag, 40);
    if (!cleanTag || StudioController.DANGEROUS_OBJECT_KEYS.has(cleanTag)) {
      return this.emitState();
    }
    const meta = this.ensureEffectsPoolMeta();
    meta.tagPresets[cleanTag] = {
      anchor: preset.anchor,
      x: safeFiniteNumber(preset.x, 50, -50, 150),
      y: safeFiniteNumber(preset.y, 50, -50, 150),
      width: safeFiniteNumber(preset.width, 40, 2, 100),
      height: safeFiniteNumber(preset.height, 40, 2, 100),
      timingMode: preset.timingMode,
      defaultDuration: safeFiniteNumber(preset.defaultDuration, 3, 0.1, 3600),
      blendMode: preset.blendMode,
      zPriority: Math.round(safeFiniteNumber(preset.zPriority, 10, -1000, 1000))
    };
    this.persistEffectsPoolMeta();
    this.message = `已更新分类/标签「${cleanTag}」的默认落点预设。`;
    return this.emitState();
  }

  // Cross-Project Multi-Layer Templates
  saveEffectsMultiLayerTemplate(name: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const clean = Array.from(typeof name === 'string' ? name.trim() : '')
      .slice(0, 80)
      .join('')
      .trim();
    if (!clean) {
      this.issue = '模板名称不能为空。';
      return this.emitState();
    }
    const eff = this.project.effects;
    const templateLayers = eff.layers.filter((l) => l.scope === 'template');
    const subtitleCustomized =
      eff.subtitleConfig != null &&
      JSON.stringify(normalizeEffectsSubtitleConfig(eff.subtitleConfig)) !==
        JSON.stringify(defaultEffectsSubtitleConfig());
    if (templateLayers.length === 0 && (eff.layers.length > 0 || !subtitleCustomized)) {
      this.issue =
        '当前没有可保存的「模板层」（全部图层均标记为「仅本视频」）。请先将需要复用的图层切换为模板层后再保存。';
      return this.emitState();
    }
    if (!this.library.sharedEffectsTemplates) this.library.sharedEffectsTemplates = [];
    this.library.sharedEffectsTemplates.unshift({
      id: makeUUID(),
      name: clean,
      layers: structuredClone(templateLayers),
      subtitleConfig: normalizeEffectsSubtitleConfig(eff.subtitleConfig),
      originalVolume: eff.originalVolume,
      smartDucking: eff.smartDucking,
      duckingFloorRatio: eff.duckingFloorRatio,
      aspectFit: eff.aspectFit,
      resolution: eff.resolution,
      createdAt: Date.now()
    });
    eff.activeTemplateName = clean;
    this.persist();
    this.message = `已保存跨项目特效模板「${clean}」（含 ${templateLayers.length} 个模板层）。`;
    return this.emitState();
  }

  applyEffectsMultiLayerTemplate(templateID: string): StudioStateSnapshot {
    const tpl = (this.library.sharedEffectsTemplates ?? []).find((t) => t.id === templateID);
    if (!tpl) return this.emitState();
    const proj = this.project;
    this.recordEffectsMutation(
      proj.id,
      `套用模板「${tpl.name}」`,
      `已套用特效模板「${tpl.name}」（可用 ${this.undoShortcutLabel()} 撤销）。`,
      (target) => {
        const eff = target.effects;
        const videoOnlyLayers = eff.layers.filter((l) => l.scope === 'videoOnly');
        const trackRemap = new Map<string, string>();
        const clonedTemplateLayers = structuredClone(tpl.layers).map((l) => {
          const newId = makeUUID();
          let nextTrackID: string | undefined;
          if (l.kind !== 'audio') {
            const oldTrack = getLayerTrackID(l);
            let mapped = trackRemap.get(oldTrack);
            if (!mapped) {
              mapped = newId;
              trackRemap.set(oldTrack, mapped);
            }
            nextTrackID = mapped;
          }
          return {
            ...l,
            id: newId,
            ...(nextTrackID ? { trackID: nextTrackID } : {}),
            scope: 'template' as const,
            ownerVideoID: null
          };
        });
        eff.layers = [...clonedTemplateLayers, ...videoOnlyLayers];
        normalizeEffectsLayerZIndices(eff.layers);
        const liveLayerIDs = new Set(eff.layers.map((l) => l.id));
        for (const item of eff.items) {
          if (!item.layerOverrides) continue;
          for (const lid of Object.keys(item.layerOverrides)) {
            if (!liveLayerIDs.has(lid)) {
              delete item.layerOverrides[lid];
            }
          }
          if (Object.keys(item.layerOverrides).length === 0) {
            item.layerOverrides = null;
          }
        }
        eff.selectedLayerID = clonedTemplateLayers[0]?.id ?? eff.layers[0]?.id ?? null;
        eff.activeTemplateName = tpl.name;
        if (tpl.subtitleConfig) {
          eff.subtitleConfig = normalizeEffectsSubtitleConfig(tpl.subtitleConfig);
        }
        eff.originalVolume = tpl.originalVolume;
        eff.smartDucking = tpl.smartDucking;
        eff.duckingFloorRatio = tpl.duckingFloorRatio;
        eff.aspectFit = tpl.aspectFit;
        eff.resolution = tpl.resolution;
      }
    );
    this.bumpMediaPathRevision();
    return this.emitState();
  }

  deleteEffectsMultiLayerTemplate(templateID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const deleted = (this.library.sharedEffectsTemplates ?? []).find((t) => t.id === templateID);
    this.library.sharedEffectsTemplates = (this.library.sharedEffectsTemplates ?? []).filter(
      (t) => t.id !== templateID
    );
    if (deleted) {
      for (const p of this.library.projects) {
        if (p.effects.activeTemplateName === deleted.name) {
          p.effects.activeTemplateName = null;
        }
      }
    }
    this.persist();
    return this.emitState();
  }

  // Custom Fonts & Text Style Presets (Effects Studio 2.0)
  refreshEffectsFonts(): StudioStateSnapshot {
    const root = this.displaySettings.mediaLibraryFolderPath;
    this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(root);
    this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, this.mediaLibrarySnapshot.fonts);
    this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(root);
    this.bumpMediaPathRevision();
    return this.emitState();
  }

  importEffectsFonts(sourcePaths: string[]): {
    snapshot: StudioStateSnapshot;
    importedCount: number;
    duplicateCount: number;
    unsupportedFiles: Array<{ name: string; ext: string }>;
    importedFontIds: string[];
  } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法导入字体文件。');
    }
    if (!Array.isArray(sourcePaths)) {
      return {
        snapshot: this.emitState(),
        importedCount: 0,
        duplicateCount: 0,
        unsupportedFiles: [],
        importedFontIds: []
      };
    }
    const authorizedPaths: string[] = [];
    for (const raw of sourcePaths) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed) || isSymlinkPath(trimmed)) continue;
      if (isSensitiveAppMetadataFile(trimmed)) continue;
      if (!this.isAuthorizedInputPath(trimmed, { allowDirectory: true })) continue;
      authorizedPaths.push(trimmed);
    }
    const root = this.displaySettings.mediaLibraryFolderPath;
    if (authorizedPaths.length === 0) {
      if (sourcePaths.length > 0) {
        this.issue = '出于安全限制，未通过系统文件选择或拖放授权的字体路径已拒绝导入。';
      }
      return {
        snapshot: this.emitState(),
        importedCount: 0,
        duplicateCount: 0,
        unsupportedFiles: [],
        importedFontIds: []
      };
    }
    const res = importFontsToLibrary(authorizedPaths, root);
    this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(root);
    this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, this.mediaLibrarySnapshot.fonts);
    this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(root);
    this.bumpMediaPathRevision();

    const parts: string[] = [];
    if (res.importedCount > 0) {
      parts.push(`已导入 ${res.importedCount} 款字体到「字体」目录`);
    }
    if (res.duplicateCount > 0) {
      parts.push(`已跳过 ${res.duplicateCount} 款已存在字体`);
    }
    if (res.unsupportedFiles.length > 0) {
      const hasTTC = res.unsupportedFiles.some((f) => f.ext === 'ttc' || f.ext === 'otc');
      parts.push(
        hasTTC
          ? `跳过 ${res.unsupportedFiles.length} 个不支持文件（.ttc/.otc 字体合集暂不支持，请使用 .ttf/.otf/.woff/.woff2）`
          : `跳过 ${res.unsupportedFiles.length} 个非字体文件（支持 .ttf/.otf/.woff/.woff2）`
      );
    }
    this.message = parts.length > 0 ? `${parts.join('；')}。` : '未检测到可导入的字体文件。';
    return {
      snapshot: this.emitState(),
      ...res
    };
  }

  renameEffectsFont(fontId: string, newName: string): StudioStateSnapshot {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法重命名字体。');
    }
    const root = this.displaySettings.mediaLibraryFolderPath;
    const res = renameEffectsFontAlias(root, fontId, newName);
    this.effectsFontsSnapshot = scanEffectsFonts(root);

    // Keep fontLabel snapshots in sync across projects/templates
    let labelUpdated = false;
    for (const proj of this.library.projects) {
      for (const layer of proj.effects.layers) {
        if (layer.kind === 'text' && layer.fontId === fontId && layer.fontLabel !== res.displayName) {
          layer.fontLabel = res.displayName;
          labelUpdated = true;
        }
      }
      for (const item of proj.effects.items) {
        if (!item.layerOverrides) continue;
        for (const ov of Object.values(item.layerOverrides)) {
          if (ov.fontId === fontId && ov.fontLabel !== res.displayName) {
            ov.fontLabel = res.displayName;
            labelUpdated = true;
          }
        }
      }
      if (
        proj.effects.subtitleConfig?.fontId === fontId &&
        proj.effects.subtitleConfig.fontLabel !== res.displayName
      ) {
        proj.effects.subtitleConfig.fontLabel = res.displayName;
        labelUpdated = true;
      }
    }
    for (const tpl of this.library.sharedEffectsTemplates ?? []) {
      for (const layer of tpl.layers) {
        if (layer.kind === 'text' && layer.fontId === fontId && layer.fontLabel !== res.displayName) {
          layer.fontLabel = res.displayName;
          labelUpdated = true;
        }
      }
      if (tpl.subtitleConfig?.fontId === fontId && tpl.subtitleConfig.fontLabel !== res.displayName) {
        tpl.subtitleConfig.fontLabel = res.displayName;
        labelUpdated = true;
      }
    }
    for (const preset of this.library.sharedTextStylePresets ?? []) {
      if (preset.style.fontId === fontId && preset.style.fontLabel !== res.displayName) {
        preset.style.fontLabel = res.displayName;
        labelUpdated = true;
      }
    }
    if (labelUpdated) this.persist();
    this.message = `字体名称已更新为「${res.displayName}」。`;
    return this.emitState();
  }

  async trashEffectsFont(fontId: string): Promise<StudioStateSnapshot> {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法移除字体文件。');
    }
    const root = this.displaySettings.mediaLibraryFolderPath;
    const res = await trashEffectsFont(root, fontId);
    this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(root);
    this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, this.mediaLibrarySnapshot.fonts);
    this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(root);
    this.bumpMediaPathRevision();
    this.message = `已将字体「${res.deletedDisplayName}」移入回收站。`;
    return this.emitState();
  }

  async openEffectsFontsFolder(): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const dir = ensureFontsFolder(this.displaySettings.mediaLibraryFolderPath);
    this.effectsFontsSnapshot = scanEffectsFonts(this.displaySettings.mediaLibraryFolderPath);
    await this.openInFileManager(dir, false);
    return this.emitState();
  }

  saveEffectsTextStylePreset(name: string, style: EffectsTextStyleSpec): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const clean = safeTrimmedString(name, 80);
    if (!clean) throw new Error('文字样式名称不能为空。');
    if (!this.library.sharedTextStylePresets) this.library.sharedTextStylePresets = [];
    this.library.sharedTextStylePresets.unshift({
      id: makeUUID(),
      name: clean,
      builtin: false,
      style: structuredClone(style),
      createdAt: Date.now()
    });
    this.persist();
    this.message = `已保存自定义文字样式「${clean}」。`;
    return this.emitState();
  }

  deleteEffectsTextStylePreset(presetID: string): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const prev = this.library.sharedTextStylePresets ?? [];
    const target = prev.find((p) => p.id === presetID);
    this.library.sharedTextStylePresets = prev.filter((p) => p.id !== presetID);
    this.persist();
    if (target) {
      this.message = `已删除自定义文字样式「${target.name}」。`;
    }
    return this.emitState();
  }

  // Import Stitch Combination with Exact Slot Spans (queued on render lane + smart reuse — BUG-016)
  async importStitchComboToEffects(comboID: string): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const projectID = proj.id;
    const combo = proj.stitch.combinations.find((c) => c.id === comboID);
    if (!combo || combo.segments.length === 0) return this.emitState();

    // Coalesce concurrent duplicate clicks on the same combo so two FFmpegs never collide/overwrite (BUG-016)
    const inflightKey = `${projectID}:${comboID}`;
    const existingInFlight = this.stitchToEffectsInFlight.get(inflightKey);
    if (existingInFlight) {
      return await existingInFlight;
    }

    // Wrap execution so inflightKey is ALWAYS registered BEFORE any synchronous failure/early return can settle (BUG-016)
    const rawPromise = (async (): Promise<StudioStateSnapshot> => {
      this.setIssueIfUnlocked('');
      const slices: StitchResolvedSlice[] = [];
      const slotSpans: EffectsSlotSpan[] = [];
      let cursor = 0;
      for (const seg of combo.segments) {
        const segSlices = resolveStitchItemSlices(seg.item, proj.sources, (fp) =>
          fs.existsSync(fp)
        );
        if (segSlices.length === 0) continue;
        const segDur = segSlices.reduce((sum, s) => sum + s.duration, 0);
        slotSpans.push({
          id: seg.slotID,
          name: seg.slotName,
          start: Number(cursor.toFixed(3)),
          end: Number((cursor + segDur).toFixed(3))
        });
        cursor += segDur;
        slices.push(...segSlices);
      }
      if (slices.length === 0) {
        this.setIssueIfUnlocked('该拼接组合关联的视频源文件已离线或不存在，无法送入特效台。');
        return this.emitState();
      }

      const contentSignature = this.computeStitchSignature({
        slices,
        resolution: proj.stitch.resolution,
        aspectFit: proj.stitch.aspectFit,
        normalizeAudio: proj.stitch.normalizeAudio
      });

      // Smart reuse if this exact stitch combination is already exported on disk
      const reusable = this.findReusableExport(proj, contentSignature);
      if (reusable) {
        const effItem = await this.ensureEffectsItemFromVideo(
          proj,
          reusable.path,
          '拼接组合',
          slotSpans
        );
        const liveProj = this.projectByID(projectID);
        if (!liveProj) return this.emitState();
        this.setLastExportTarget(reusable.path, false, 'stitch');
        liveProj.updatedAt = Date.now();
        this.persist();
        this.message = `已 0 秒复用已有拼接成片「${effItem.name}」送入特效台（含 ${slotSpans.length} 个槽位边界）。`;
        return this.emitState();
      }

      const moduleDir = this.getModuleExportDir('stitch', proj);
      fs.mkdirSync(moduleDir, { recursive: true });
      const fileName = StitchFilenameHelper.outputFileName(
        combo,
        proj.name,
        proj.stitch.namingMode,
        {
          includeProjectName: this.includeProjectNameInExport,
          templateName: proj.stitch.activeTemplateName,
          durationSeconds: combinationTotalDuration(combo)
        }
      );
      const stem = path.basename(fileName, path.extname(fileName));
      const dest = uniqueExportPath(moduleDir, stem, 'mp4', this.collectReservedExportPaths());

      // Enqueue as a first-class render-lane job for StatusBar progress, lane mutex & cancelJob support (BUG-016)
      const jobID = makeUUID();
      const settled = this.waitForJobSettled(jobID);
      this.enqueueJob({
        id: jobID,
        projectID: proj.id,
        projectName: proj.name,
        title: `拼接送入特效台：${pathBasename(dest)}`,
        payload: {
          kind: 'stitchToEffects',
          comboID: combo.id,
          comboIndex: combo.index,
          segCount: combo.segments.length,
          slices,
          slotSpans,
          destination: dest,
          resolution: proj.stitch.resolution,
          aspectFit: proj.stitch.aspectFit,
          normalizeAudio: proj.stitch.normalizeAudio,
          contentSignature
        }
      });
      await settled;
      return this.emitState();
    })();

    const trackedPromise = rawPromise.finally(() => {
      if (this.stitchToEffectsInFlight.get(inflightKey) === trackedPromise) {
        this.stitchToEffectsInFlight.delete(inflightKey);
      }
    });
    this.stitchToEffectsInFlight.set(inflightKey, trackedPromise);
    return await trackedPromise;
  }

  // Effects 2.0 Single & Batch Multi-Layer Exports
  async exportEffectsV2Single(options?: {
    customDestination?: string | null;
    autoSendToStitchSlotID?: string | null;
    dedupProfile?: DedupProfile;
  }): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const projectID = proj.id;
    const eff = proj.effects;
    const item = eff.items.find((i) => i.id === eff.selectedItemID);
    if (!item) return this.emitState();

    const dedupProfile = normalizeDedupProfile(options?.dedupProfile);
    const subtitleConfig = normalizeEffectsSubtitleConfig(eff.subtitleConfig);
    const contentSignature = this.computeEffectsV2Signature({
      item,
      layers: eff.layers,
      subtitleConfig,
      originalVolume: eff.originalVolume,
      smartDucking: eff.smartDucking,
      duckingFloorRatio: eff.duckingFloorRatio,
      aspectFit: eff.aspectFit,
      resolution: eff.resolution
    });
    if (
      !options?.customDestination?.trim() &&
      this.isDuplicateExportSubmit(
        `exportEffectsV2Single:${projectID}:${item.id}:${contentSignature}:${options?.autoSendToStitchSlotID ?? ''}:${dedupProfile}`
      )
    ) {
      this.message = '该特效导出任务已加入队列，请勿重复点击。';
      return this.emitState();
    }

    // Smart reuse when sending to Stitch slot without an explicit custom save path (disabled when dedup is active)
    if (
      dedupProfile === 'off' &&
      options?.autoSendToStitchSlotID &&
      !options?.customDestination?.trim()
    ) {
      const reusable = this.findReusableExport(proj, contentSignature);
      if (reusable) {
        const pushed = await this.pushExportedPathToStitchSlot(
          proj,
          options.autoSendToStitchSlotID,
          reusable.path,
          '特效台成品'
        );
        const liveProj = this.projectByID(projectID);
        if (pushed && liveProj) {
          this.applyRegenerateStitch(liveProj);
          this.setLastExportTarget(reusable.path, false, 'effects');
          liveProj.updatedAt = Date.now();
          this.persist();
          this.message = `已 0 秒复用已有特效成片「${reusable.title}」并送入拼接台槽位（无需重复渲染）。`;
          return this.emitState();
        }
      }
    }

    const folder = this.getModuleExportDir('effects', proj);
    const dest = options?.customDestination?.trim()
      ? this.validateExportDestinationPath(options.customDestination, ['.mp4', '.mov'], '特效成片')
      : (() => {
          fs.mkdirSync(folder, { recursive: true });
          const stem = buildEffectsExportStem({
            projectName: proj.name,
            baseVideoName: item.name,
            templateName: eff.activeTemplateName,
            durationSeconds: getEffectiveVideoDuration(item),
            includeProjectName: this.includeProjectNameInExport
          });
          return uniqueExportPath(folder, stem, 'mp4', this.collectReservedExportPaths());
        })();
    const visibleLayerCount = eff.layers.filter(
      (l) => isLayerVisibleOnVideo(l, item) && getEffectiveLayerForVideo(l, item).visible
    ).length;

    const dedupSuffix = dedupProfile !== 'off' ? ` · ${dedupProfileShortLabel(dedupProfile)}` : '';
    return this.enqueueJob({
      id: makeUUID(),
      projectID: proj.id,
      projectName: proj.name,
      title: `导出多层特效成片：${pathBasename(dest)}`,
      payload: {
        kind: 'exportEffectsV2Batch',
        tasks: [
          {
            title: pathStem(dest),
            item: structuredClone(item),
            layers: structuredClone(eff.layers),
            subtitleConfig: structuredClone(subtitleConfig),
            originalVolume: eff.originalVolume,
            smartDucking: eff.smartDucking,
            duckingFloorRatio: eff.duckingFloorRatio,
            aspectFit: eff.aspectFit,
            resolution: eff.resolution,
            destination: dest,
            styleLabel:
              (eff.activeTemplateName
                ? `多层特效 · ${eff.activeTemplateName}`
                : `多层特效 (${visibleLayerCount}层)`) + dedupSuffix,
            contentSignature: dedupProfile === 'off' ? contentSignature : undefined,
            dedupProfile,
            dedupSeed: dedupProfile !== 'off' ? `${makeUUID()}|single|${item.id}` : undefined
          }
        ],
        folder: path.dirname(dest),
        summaryLabel: '多层特效成片导出',
        autoSendToStitchSlotID: options?.autoSendToStitchSlotID ?? null,
        cleanupFolderIfEmpty: !options?.customDestination?.trim()
      }
    });
  }

  private inferOverlayBlendMode(
    fileName: string,
    hasAlpha: boolean,
    tags: string[]
  ): EffectsOverlayBlendMode {
    if (hasAlpha) return '透明通道直叠';
    const hay = `${fileName} ${tags.join(' ')}`.toLowerCase();
    if (hay.includes('绿幕') || hay.includes('green') || hay.includes('chroma')) {
      return '绿幕抠像';
    }
    if (hay.includes('黑底') || hay.includes('black') || hay.includes('screen')) {
      return '黑底去黑（滤色）';
    }
    const preset = resolvePresetForTags(
      tags,
      this.library.effectsPoolMeta?.tagPresets,
      this.library.effectsPoolMeta?.tagCatalog
    );
    return preset.blendMode;
  }

  private async hydrateSwappedMediaLayerMeta(layer: EffectsLayer, chosen: LocalMediaFile): Promise<void> {
    if (!fs.existsSync(chosen.path)) return;
    const tags = this.resolveTagsForMediaFile(chosen);
    if (chosen.kind === 'video') {
      try {
        const info = await inspectEffectOverlay(chosen.path);
        layer.mediaPath = chosen.path;
        layer.name = pathStem(chosen.fileName);
        layer.mediaKind = 'video';
        layer.mediaTrimStart = 0;
        layer.mediaTrimEnd = null;
        layer.mediaWidth = info.width;
        layer.mediaHeight = info.height;
        layer.mediaDuration = info.duration;
        layer.mediaHasAlpha = info.hasAlpha;
        layer.mediaCodecName = info.codecName;
        layer.mediaAudioTrack = info.audioTrackOrdinal;
        layer.blendMode = this.inferOverlayBlendMode(chosen.fileName, info.hasAlpha, tags);
      } catch {
        // Leave original valid layer media untouched if replacement video is corrupt (BUG-001)
      }
    } else {
      const magic = validateImageMagicBytes(chosen.path);
      if (!magic.valid) return;
      const dims = await this.getLocalImageDimensionsInternal(chosen.path);
      if (!dims) return;
      const ext = chosen.fileExtension.toLowerCase();
      layer.mediaPath = chosen.path;
      layer.name = pathStem(chosen.fileName);
      layer.mediaKind = 'image';
      layer.mediaTrimStart = 0;
      layer.mediaTrimEnd = null;
      layer.mediaWidth = dims.width;
      layer.mediaHeight = dims.height;
      layer.mediaDuration = undefined;
      layer.mediaHasAlpha = ext === 'png' || ext === 'webp';
      layer.mediaAudioTrack = null;
      layer.mediaCodecName = undefined;
      layer.blendMode = this.inferOverlayBlendMode(chosen.fileName, Boolean(layer.mediaHasAlpha), tags);
    }
  }

  async enqueueEffectsV2Batch(options: {
    itemIDs: string[];
    autoSendToStitchSlotID?: string | null;
    templateIDs?: string[];
    tagRotationByLayerID?: Record<string, string>;
    customParentDir?: string | null;
    batchName?: string | null;
    dedupProfile?: DedupProfile;
    regionFission?: EffectsRegionFissionOptions | null;
  }): Promise<StudioStateSnapshot> {
    const run = this.effectsBatchEnqueueChain.then(
      () => this.enqueueEffectsV2BatchInner(options),
      () => this.enqueueEffectsV2BatchInner(options)
    );
    this.effectsBatchEnqueueChain = run.catch(() => {});
    return await run;
  }

  private async enqueueEffectsV2BatchInner(options: {
    itemIDs: string[];
    autoSendToStitchSlotID?: string | null;
    templateIDs?: string[];
    tagRotationByLayerID?: Record<string, string>;
    customParentDir?: string | null;
    batchName?: string | null;
    dedupProfile?: DedupProfile;
    regionFission?: EffectsRegionFissionOptions | null;
  }): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const proj = this.project;
    const projectID = proj.id;
    const eff = proj.effects;
    const items = eff.items.filter((i) => options.itemIDs.includes(i.id) && fs.existsSync(i.path));
    if (items.length === 0) return this.emitState();

    const dedupProfile = normalizeDedupProfile(options.dedupProfile);
    const fissionRegions =
      options.regionFission?.regions && options.regionFission.regions.length > 0
        ? Array.from(new Set(options.regionFission.regions))
        : [];
    const batchSubmitSig = `exportEffectsV2Batch:${projectID}:${items.map((i) => i.id).join(',')}:${(options.templateIDs ?? []).join(',')}:${fissionRegions.join(',')}:${dedupProfile}:${options.autoSendToStitchSlotID ?? ''}:${options.batchName?.trim() ?? ''}`;
    if (this.isDuplicateExportSubmit(batchSubmitSig)) {
      this.message = '特效批量导出任务已加入队列，请勿重复点击。';
      return this.emitState();
    }
    const hasRegionFission = fissionRegions.length > 0;
    const createRegionSubfolders =
      hasRegionFission &&
      fissionRegions.length > 1 &&
      options.regionFission?.createRegionSubfolders !== false;
    const runSalt = makeUUID();

    // Build template sets: either multiple selected templates (fission) or current workspace layers
    const selectedTemplates =
      options.templateIDs && options.templateIDs.length > 0
        ? (this.library.sharedEffectsTemplates ?? []).filter((t) =>
            options.templateIDs!.includes(t.id)
          )
        : [];

    const templateSets: Array<{
      name: string;
      templateLabel: string | null;
      layers: EffectsLayer[];
      subtitleConfig: EffectsSubtitleConfig;
      originalVolume: number;
      smartDucking: boolean;
      duckingFloorRatio: number;
      aspectFit: StitchAspectFitMode;
      resolution: ExportResolution;
    }> =
      selectedTemplates.length > 0
        ? selectedTemplates.map((t) => ({
            name: t.name,
            templateLabel: t.name,
            layers: [
              ...structuredClone(t.layers),
              ...structuredClone(eff.layers.filter((l) => l.scope === 'videoOnly'))
            ],
            subtitleConfig: normalizeEffectsSubtitleConfig(t.subtitleConfig ?? eff.subtitleConfig),
            originalVolume: t.originalVolume,
            smartDucking: t.smartDucking,
            duckingFloorRatio: t.duckingFloorRatio,
            aspectFit: t.aspectFit,
            resolution: t.resolution
          }))
        : [
            {
              name: eff.activeTemplateName || '当前模板',
              templateLabel: eff.activeTemplateName || null,
              layers: structuredClone(eff.layers),
              subtitleConfig: normalizeEffectsSubtitleConfig(eff.subtitleConfig),
              originalVolume: eff.originalVolume,
              smartDucking: eff.smartDucking,
              duckingFloorRatio: eff.duckingFloorRatio,
              aspectFit: eff.aspectFit,
              resolution: eff.resolution
            }
          ];

    // Pre-index library media files with resolved tags (for both standard rotation and region intersection)
    const mediaPoolEntries: RegionMediaPoolEntry[] = this.mediaLibrarySnapshot.effects.files
      .filter((f) => f.kind === 'video' || f.kind === 'image')
      .map((file) => ({
        file,
        tags: this.resolveTagsForMediaFile(file)
      }));

    const tagPoolCandidates = new Map<string, LocalMediaFile[]>();
    const rotMap = options.tagRotationByLayerID ?? {};
    const requestedTags = new Set<string>(Object.values(rotMap).filter(Boolean));
    for (const tplSet of templateSets) {
      for (const layer of tplSet.layers) {
        if (layer.kind === 'media' && layer.randomPoolTag) {
          requestedTags.add(layer.randomPoolTag);
        }
      }
    }
    for (const tag of requestedTags) {
      if (!tag || tagPoolCandidates.has(tag)) continue;
      tagPoolCandidates.set(
        tag,
        mediaPoolEntries.filter((e) => e.tags.includes(tag)).map((e) => e.file)
      );
    }

    const regionSlots: Array<EffectsRegionPreset | null> = hasRegionFission
      ? fissionRegions
      : [null];
    const totalPlanned = regionSlots.length * templateSets.length * items.length;
    const reserved = this.collectReservedExportPaths();
    // Enforce parent-directory path-grant & security validation on customParentDir (BUG-058)
    const parentDir = options.customParentDir?.trim()
      ? this.validateExportParentDir(options.customParentDir)
      : this.getModuleExportDir('effects', proj);
    const defaultBatchName = buildEffectsBatchFolderName({
      templateNames: hasRegionFission
        ? [`多地区裂变_${fissionRegions.length}国`]
        : selectedTemplates.length > 0
          ? selectedTemplates.map((t) => t.name)
          : eff.activeTemplateName
            ? [eff.activeTemplateName]
            : [],
      outputCount: totalPlanned,
      fallbackLabel: hasRegionFission ? `多地区裂变_${fissionRegions.length}国` : '多层特效'
    });
    const batchFolder = uniqueSubfolderPath(
      parentDir,
      options.batchName?.trim() || defaultBatchName,
      reserved,
      createRegionSubfolders ? 26 : 0
    );

    const tasks: Array<{
      title: string;
      item: EffectsVideoItem;
      layers: EffectsLayer[];
      subtitleConfig?: EffectsSubtitleConfig | null;
      originalVolume: number;
      smartDucking: boolean;
      duckingFloorRatio: number;
      aspectFit: StitchAspectFitMode;
      resolution: ExportResolution;
      destination: string;
      styleLabel: string;
      contentSignature?: string;
      dedupProfile?: DedupProfile;
      dedupSeed?: string;
      regionTag?: string;
    }> = [];

    let pairIdx = 0;
    let reusedCount = 0;
    let lastReusedPath = '';
    const hasCustomDirOrBatch = Boolean(
      options.customParentDir?.trim() || options.batchName?.trim()
    );

    for (const targetRegion of regionSlots) {
      const regionSpec = targetRegion ? V2_REGION_SPECS[targetRegion] : null;
      for (const tplSet of templateSets) {
        for (const item of items) {
          let layersClone = structuredClone(tplSet.layers);
          let itemForTask = structuredClone(item);
          let subCfgForTask = structuredClone(tplSet.subtitleConfig);
          const regionSwappedLayerIDs = new Set<string>();

          const stripOverrideKeys = (
            layerID: string,
            keys: Array<keyof EffectsLayerOverride>
          ) => {
            const ov = itemForTask.layerOverrides?.[layerID];
            if (!ov) return;
            for (const k of keys) delete ov[k];
            if (Object.keys(ov).length === 0) {
              delete itemForTask.layerOverrides![layerID];
            }
            if (itemForTask.layerOverrides && Object.keys(itemForTask.layerOverrides).length === 0) {
              itemForTask.layerOverrides = null;
            }
          };

          // 1. Optional V2 Multi-Region Automatic Adaptation
          if (targetRegion && regionSpec) {
            // Merge per-video text/banner overrides BEFORE region adaptation so conversion uses
            // the video's actual customized values instead of stale base template values
            const origTextsByID = new Map<string, string | undefined>();
            for (const layer of layersClone) {
              const ov = itemForTask.layerOverrides?.[layer.id];
              if (ov) {
                if (layer.kind === 'dynamicBanner') {
                  if (ov.bannerWalletStyle !== undefined) layer.bannerWalletStyle = ov.bannerWalletStyle;
                  if (ov.bannerAppName !== undefined) layer.bannerAppName = ov.bannerAppName;
                  if (ov.bannerAmountText !== undefined) layer.bannerAmountText = ov.bannerAmountText;
                  if (ov.bannerSubText !== undefined) layer.bannerSubText = ov.bannerSubText;
                  if (ov.bannerTimeLabel !== undefined) layer.bannerTimeLabel = ov.bannerTimeLabel;
                } else if (layer.kind === 'text' && ov.text !== undefined) {
                  layer.text = ov.text;
                }
              }
              origTextsByID.set(layer.id, layer.text);
            }

            const adapted = adaptEffectsForRegion({
              layers: layersClone,
              item: itemForTask,
              subtitleConfig: subCfgForTask,
              targetRegion,
              mediaPool: mediaPoolEntries,
              rotTagByLayerID: rotMap,
              pairIndex: pairIdx,
              options: options.regionFission ?? undefined
            });
            layersClone = adapted.layers;
            subCfgForTask = adapted.subtitleConfig;
            if (adapted.subtitleCues) {
              itemForTask.subtitleCues = adapted.subtitleCues;
            }
            const convertBanner = options.regionFission?.convertBannerCurrency !== false;
            const localizeDisclaimer = options.regionFission?.localizeDisclaimerText !== false;
            for (const layer of layersClone) {
              if (layer.kind === 'dynamicBanner' && convertBanner) {
                stripOverrideKeys(layer.id, [
                  'bannerWalletStyle',
                  'bannerAppName',
                  'bannerAmountText',
                  'bannerSubText',
                  'bannerTimeLabel'
                ]);
              } else if (
                layer.kind === 'text' &&
                localizeDisclaimer &&
                layer.text !== origTextsByID.get(layer.id)
              ) {
                stripOverrideKeys(layer.id, ['text']);
              }
            }
            for (const sw of adapted.swappedMediaLayers) {
              regionSwappedLayerIDs.add(sw.layerID);
              const layerObj = layersClone.find((l) => l.id === sw.layerID);
              if (layerObj) {
                await this.hydrateSwappedMediaLayerMeta(layerObj, sw.targetFile);
                stripOverrideKeys(layerObj.id, ['mediaTrimStart', 'mediaTrimEnd', 'blendMode']);
              }
            }
          }

          // 2. Standard per-layer tag pool rotation (for layers not already swapped by region intersection)
          for (const layer of layersClone) {
            if (regionSwappedLayerIDs.has(layer.id)) continue;
            const rotTag = rotMap[layer.id] || layer.randomPoolTag || '';
            if (!rotTag || layer.kind !== 'media') continue;
            const pool = tagPoolCandidates.get(rotTag) ?? [];
            if (pool.length === 0) continue;
            const chosen = pool[pairIdx % pool.length];
            if (chosen && fs.existsSync(chosen.path)) {
              await this.hydrateSwappedMediaLayerMeta(layer, chosen);
              stripOverrideKeys(layer.id, ['mediaTrimStart', 'mediaTrimEnd', 'blendMode']);
            }
          }

          const contentSignature = this.computeEffectsV2Signature({
            item: itemForTask,
            layers: layersClone,
            subtitleConfig: subCfgForTask,
            originalVolume: tplSet.originalVolume,
            smartDucking: tplSet.smartDucking,
            duckingFloorRatio: tplSet.duckingFloorRatio,
            aspectFit: tplSet.aspectFit,
            resolution: tplSet.resolution
          });

          // Reuse identical on-disk exports only when dedup is OFF and no explicit custom destination
          if (dedupProfile === 'off' && options.autoSendToStitchSlotID && !hasCustomDirOrBatch) {
            const reusable = this.findReusableExport(proj, contentSignature);
            if (reusable) {
              const pushed = await this.pushExportedPathToStitchSlot(
                proj,
                options.autoSendToStitchSlotID,
                reusable.path,
                '特效台成品'
              );
              if (pushed) {
                reusedCount += 1;
                lastReusedPath = reusable.path;
                pairIdx++;
                continue;
              }
            }
          }

          const regionDirBudget = computeSafeExportNameBudget(path.resolve(batchFolder), 42, 24);
          const targetDir =
            createRegionSubfolders && regionSpec
              ? path.join(
                  batchFolder,
                  sanitizeNameSegment(regionSpec.folderTag, regionDirBudget, regionSpec.shortTag)
                )
              : batchFolder;

          const stem = buildEffectsExportStem({
            projectName: proj.name,
            baseVideoName: itemForTask.name,
            templateName: tplSet.templateLabel,
            effectTag: regionSpec?.shortTag ?? null,
            durationSeconds: getEffectiveVideoDuration(itemForTask),
            batchIndex: tasks.length + 1,
            includeProjectName: this.includeProjectNameInExport
          });
          const dest = uniqueExportPath(targetDir, stem, 'mp4', reserved);
          const styleParts = [
            hasRegionFission && regionSpec ? `地区裂变 · ${regionSpec.shortTag}` : `多层特效批量 · ${tplSet.name}`,
            dedupProfile !== 'off' ? dedupProfileShortLabel(dedupProfile) : ''
          ].filter(Boolean);

          tasks.push({
            title: pathStem(dest),
            item: itemForTask,
            layers: layersClone,
            subtitleConfig: subCfgForTask,
            originalVolume: tplSet.originalVolume,
            smartDucking: tplSet.smartDucking,
            duckingFloorRatio: tplSet.duckingFloorRatio,
            aspectFit: tplSet.aspectFit,
            resolution: tplSet.resolution,
            destination: dest,
            styleLabel: styleParts.join(' · '),
            contentSignature: dedupProfile === 'off' ? contentSignature : undefined,
            dedupProfile,
            dedupSeed:
              dedupProfile !== 'off'
                ? `${runSalt}|${pairIdx}|${itemForTask.id}|${regionSpec?.shortTag ?? 'base'}`
                : undefined,
            regionTag: regionSpec?.shortTag
          });
          pairIdx++;
        }
      }
    }

    const liveProj = this.projectByID(projectID);
    if (!liveProj) return this.emitState();

    if (reusedCount > 0) {
      this.applyRegenerateStitch(liveProj);
      liveProj.updatedAt = Date.now();
      this.persist();
    }

    if (tasks.length === 0) {
      if (lastReusedPath) {
        this.setLastExportTarget(lastReusedPath, false, 'effects');
      }
      this.message = `已 0 秒复用 ${reusedCount} 条已有特效成片并送入拼接台槽位（无需重复渲染）。`;
      return this.emitState();
    }

    const summaryBase = hasRegionFission
      ? `多地区裂变批量导出（${fissionRegions.length} 国）`
      : '多层特效批量导出';
    const dedupHint = dedupProfile !== 'off' ? ` · ${dedupProfileShortLabel(dedupProfile)}` : '';
    return this.enqueueJob({
      id: makeUUID(),
      projectID: liveProj.id,
      projectName: liveProj.name,
      title: `${summaryBase}（${tasks.length} 条${reusedCount > 0 ? `，已复用 ${reusedCount} 条` : ''}${dedupHint}）`,
      payload: {
        kind: 'exportEffectsV2Batch',
        tasks,
        folder: batchFolder,
        summaryLabel: summaryBase,
        autoSendToStitchSlotID: options.autoSendToStitchSlotID ?? null
      }
    });
  }

  // ==========================================================================
  // Media Library Operations
  // ==========================================================================

  private formatMediaLibraryPermissionWarning(dirPath: string, err: unknown): string | null {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') {
      return null;
    }
    const reason =
      code === 'EROFS'
        ? '位于只读文件系统'
        : process.platform === 'darwin'
          ? '没有写入权限（请在「系统设置 → 隐私与安全性 → 文件与文件夹」授权，或在设置中更换素材库目录）'
          : '没有写入权限（请检查文件夹只读属性或在设置中更换有写入权限的素材库目录）';
    return `素材库目录（${pathBasename(dirPath) || dirPath}）${reason}，当前仅可只读浏览。`;
  }

  /**
   * Called after OS sleep/resume or screen unlock (`powerMonitor`) to rebuild
   * potentially stalled Chokidar watchers and rescan external disk changes (DESK-013).
   */
  handleSystemResume(): void {
    if (this.disposed) return;
    this.diskCache.clear();
    const root = this.displaySettings.mediaLibraryFolderPath;
    this.watcher.restart(root, () => {
      const curRoot = this.displaySettings.mediaLibraryFolderPath;
      this.diskCache.clear();
      this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(curRoot);
      this.effectsFontsSnapshot = scanEffectsFontsFromSection(curRoot, this.mediaLibrarySnapshot.fonts);
      this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(curRoot);
      this.bumpMediaPathRevision();
      this.emitState();
    });
    void this.refreshMediaLibraryIfChangedAsync();
    void this.reconnectIfNeeded().catch(() => {
      // non-fatal background reconnect
    });
  }

  private computeMediaRootMtimeSignature(root: string): string {
    const sections = [
      path.join(root, sectionFolderName('effects')),
      path.join(root, sectionFolderName('drama')),
      path.join(root, sectionFolderName('fonts'))
    ];
    const parts: string[] = [];
    try {
      parts.push(`${root}:${fs.statSync(root).mtimeMs}`);
    } catch {
      parts.push(`${root}:0`);
    }
    let dirBudget = 256;
    const walkDirMtimes = (dir: string, depth: number): void => {
      if (dirBudget <= 0) return;
      dirBudget -= 1;
      try {
        const st = fs.statSync(dir);
        parts.push(`${dir}:${st.mtimeMs}`);
        if (!st.isDirectory() || depth >= 3) return;
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (dirBudget <= 0) break;
          if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
          walkDirMtimes(path.join(dir, entry.name), depth + 1);
        }
      } catch {
        parts.push(`${dir}:0`);
      }
    };
    for (const sec of sections) {
      walkDirMtimes(sec, 0);
    }
    return parts.join('|');
  }

  private async computeMediaRootMtimeSignatureAsync(root: string): Promise<string> {
    const sections = [
      path.join(root, sectionFolderName('effects')),
      path.join(root, sectionFolderName('drama')),
      path.join(root, sectionFolderName('fonts'))
    ];
    const parts: string[] = [];
    try {
      parts.push(`${root}:${(await fs.promises.stat(root)).mtimeMs}`);
    } catch {
      parts.push(`${root}:0`);
    }
    let dirBudget = 256;
    const walkDirMtimesAsync = async (dir: string, depth: number): Promise<void> => {
      if (dirBudget <= 0) return;
      dirBudget -= 1;
      try {
        const st = await fs.promises.stat(dir);
        parts.push(`${dir}:${st.mtimeMs}`);
        if (!st.isDirectory() || depth >= 3) return;
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          if (dirBudget <= 0) break;
          if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
          await walkDirMtimesAsync(path.join(dir, entry.name), depth + 1);
        }
      } catch {
        parts.push(`${dir}:0`);
      }
    };
    for (const sec of sections) {
      await walkDirMtimesAsync(sec, 0);
    }
    return parts.join('|');
  }

  refreshMediaLibraryIfChanged(): void {
    const root = this.displaySettings.mediaLibraryFolderPath;
    const sig = this.computeMediaRootMtimeSignature(root);
    if (sig === this.lastMediaRootMtimeSig) return;
    this.refreshMediaLibrary(false);
  }

  async refreshMediaLibraryIfChangedAsync(): Promise<void> {
    if (this.disposed) return;
    if (this.mediaRefreshAsyncInFlight) return await this.mediaRefreshAsyncInFlight;
    const run = (async () => {
      const root = this.displaySettings.mediaLibraryFolderPath;
      const scanGen = ++this.mediaScanGeneration;
      const sig = await this.computeMediaRootMtimeSignatureAsync(root);
      if (
        this.disposed ||
        this.mediaScanGeneration !== scanGen ||
        normalizePathForCompare(this.displaySettings.mediaLibraryFolderPath) !==
          normalizePathForCompare(root) ||
        sig === this.lastMediaRootMtimeSig
      ) {
        return;
      }
      this.scanningMediaLibrary = true;
      this.diskCache.clear();
      let applied = false;
      try {
        const unified = await scanUnifiedMediaLibraryAsync(root);
        // Prevent stale async scan from overwriting a newly switched root or newer sync refresh (QA-P1-09)
        if (
          this.disposed ||
          this.mediaScanGeneration !== scanGen ||
          normalizePathForCompare(this.displaySettings.mediaLibraryFolderPath) !==
            normalizePathForCompare(root)
        ) {
          return;
        }
        this.mediaLibrarySnapshot = unified;
        this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, unified.fonts);
        this.lastMediaRootMtimeSig = sig;
        this.bumpMediaPathRevision();
        applied = true;
      } finally {
        if (this.mediaScanGeneration === scanGen) {
          this.scanningMediaLibrary = false;
        }
      }
      if (applied && !this.disposed) {
        this.startWatchingMediaLibrary();
        void this.reconnectIfNeeded().catch(() => {
          // non-fatal background reconnect
        });
        this.emitState();
      }
    })();
    this.mediaRefreshAsyncInFlight = run;
    try {
      await run;
    } finally {
      if (this.mediaRefreshAsyncInFlight === run) {
        this.mediaRefreshAsyncInFlight = null;
      }
    }
  }

  refreshMediaLibrary(ensureIfExists = false): StudioStateSnapshot {
    this.mediaScanGeneration += 1;
    this.scanningMediaLibrary = true;
    this.diskCache.clear();
    try {
      const root = this.displaySettings.mediaLibraryFolderPath;
      if (
        ensureIfExists &&
        !this.locked &&
        (fs.existsSync(root) ||
          normalizePathForCompare(root) === normalizePathForCompare(getDefaultMediaLibraryFolderPath()))
      ) {
        ensureStandardMediaLibraryStructure(root);
      }
      this.mediaLibrarySnapshot = scanUnifiedMediaLibrary(root);
      this.effectsFontsSnapshot = scanEffectsFontsFromSection(root, this.mediaLibrarySnapshot.fonts);
      this.lastMediaRootMtimeSig = this.computeMediaRootMtimeSignature(root);
      this.bumpMediaPathRevision();
    } finally {
      this.scanningMediaLibrary = false;
    }
    this.startWatchingMediaLibrary();
    void this.reconnectIfNeeded().catch(() => {
      // non-fatal background reconnect
    });
    return this.emitState();
  }

  initializeMediaLibraryRoot(): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    ensureStandardMediaLibraryStructure(this.displaySettings.mediaLibraryFolderPath);
    return this.refreshMediaLibrary(false);
  }

  setMediaImportOperation(_op: MediaImportFileOperation): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    // Locked to safe copy mode (preserve original files)
    this.mediaImportOperation = '复制（保留原件）';
    this.persistPrefs();
    return this.emitState();
  }

  createMediaCategory(
    section: MediaLibrarySection,
    name: string,
    parentRelPath: string
  ): { snapshot: StudioStateSnapshot; createdRelPath: string } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法修改素材库目录。');
    }
    ensureStandardMediaLibraryStructure(this.displaySettings.mediaLibraryFolderPath);
    const createdRelPath = createCategory(
      this.displaySettings.mediaLibraryFolderPath,
      section,
      name,
      parentRelPath
    );
    this.refreshMediaLibrary(false);
    this.message = `已创建分类「${name.trim()}」。`;
    return { snapshot: this.emitState(), createdRelPath };
  }

  renameMediaCategory(
    section: MediaLibrarySection,
    relPath: string,
    newName: string
  ): { snapshot: StudioStateSnapshot; renamedRelPath: string } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法修改素材库目录。');
    }
    const res = renameCategory(
      this.displaySettings.mediaLibraryFolderPath,
      section,
      relPath,
      newName
    );
    if (rewriteLibraryPaths(this.library, [res.move])) {
      this.invalidateAllUndoStacksForPathMove();
      this.persist();
    }
    this.remapQueuedJobPaths([res.move]);
    if (section === 'effects') {
      this.remapEffectsMetaForMoves([res.move]);
    } else if (section === 'fonts') {
      this.remapEffectsFontIdsForMoves([res.move]);
    }
    this.refreshMediaLibrary(false);
    this.message = `已重命名分类为「${newName.trim()}」。`;
    return { snapshot: this.emitState(), renamedRelPath: res.renamedRelPath };
  }

  async trashMediaCategory(
    section: MediaLibrarySection,
    relPath: string
  ): Promise<StudioStateSnapshot> {
    if (this.locked) {
      throw new Error('当前项目库处于只读保护模式，暂无法修改素材库目录。');
    }
    if (!relPath) return this.emitState();
    const root = this.displaySettings.mediaLibraryFolderPath;
    const secRoot = path.join(root, sectionFolderName(section));
    const targetDir = assertManagedCategoryDirectory(secRoot, relPath);
    const canonicalSecRoot = resolveCanonicalPathAllowMissing(secRoot);
    const normRel = path.relative(canonicalSecRoot, targetDir).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    await moveToTrashOrDelete(targetDir);
    if (section === 'effects' && normRel) {
      // Prune assetTags & verifiedAssets under deleted category so re-imported files cannot inherit stale compliance verification (BUG-010)
      const prefix = `${normRel}/`;
      const meta = this.ensureEffectsPoolMeta();
      let metaChanged = false;
      for (const k of Object.keys(meta.assetTags)) {
        if (k === normRel || k.startsWith(prefix)) {
          delete meta.assetTags[k];
          metaChanged = true;
        }
      }
      for (const k of Object.keys(meta.verifiedAssets)) {
        if (k === normRel || k.startsWith(prefix)) {
          delete meta.verifiedAssets[k];
          metaChanged = true;
        }
      }
      if (metaChanged) {
        this.persistEffectsPoolMeta();
      }
    } else if (section === 'fonts') {
      prunePortableFontAliases(root);
    }
    this.refreshMediaLibrary(false);
    this.message = '已移除分类文件夹。';
    return this.emitState();
  }

  ingestPathsToMediaLibrary(
    paths: string[],
    section: MediaLibrarySection,
    targetRelPath: string
  ): { snapshot: StudioStateSnapshot; importedCount: number; skippedCount: number } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法修改素材库文件。');
    }
    if (!Array.isArray(paths)) {
      throw new Error('导入素材路径列表格式无效。');
    }
    const safePaths: string[] = [];
    for (const raw of paths) {
      const trimmed = typeof raw === 'string' ? raw.trim() : '';
      if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) {
        throw new Error('出于安全限制，不允许导入网络共享（UNC）或无效路径。');
      }
      const resolved = path.resolve(trimmed);
      if (isSymlinkPath(resolved)) {
        throw new Error('出于安全限制，不允许导入符号链接文件或目录。');
      }
      if (!this.isAuthorizedInputPath(resolved, { allowDirectory: true })) {
        throw new Error('出于安全限制，请通过系统文件选择器或拖拽导入未授权的本地素材路径。');
      }
      safePaths.push(resolved);
    }
    ensureStandardMediaLibraryStructure(this.displaySettings.mediaLibraryFolderPath);
    const res = ingestExternalPaths({
      sourcePaths: safePaths,
      rootPath: this.displaySettings.mediaLibraryFolderPath,
      section,
      targetRelPath,
      operation: '复制（保留原件）'
    });
    if (res.moves.length > 0 && rewriteLibraryPaths(this.library, res.moves)) {
      this.persist();
    }
    this.refreshMediaLibrary(false);
    if (section === 'fonts') {
      this.message = `已复制入库 ${res.importedCount} 款字体${
        res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 项已存在或不支持格式文件）` : ''
      }。`;
    } else {
      this.message = `已复制入库 ${res.importedCount} 项素材${
        res.skippedCount > 0 ? `（跳过 ${res.skippedCount} 项不匹配或已存在文件）` : ''
      }。`;
    }
    return {
      snapshot: this.emitState(),
      importedCount: res.importedCount,
      skippedCount: res.skippedCount
    };
  }

  moveMediaLibraryFiles(
    filePaths: string[],
    section: MediaLibrarySection,
    targetRelPath: string
  ): StudioStateSnapshot {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法修改素材库文件。');
    }
    const committedMoves: Array<[string, string]> = [];
    try {
      moveFilesInMediaLibrary({
        filePaths,
        rootPath: this.displaySettings.mediaLibraryFolderPath,
        section,
        targetRelPath,
        onMoveCommitted: (pair) => committedMoves.push(pair)
      });
    } finally {
      // Always synchronize library references, metadata & UI snapshot for any moves that already hit disk (CHAOS-07)
      if (committedMoves.length > 0) {
        if (rewriteLibraryPaths(this.library, committedMoves)) {
          this.invalidateAllUndoStacksForPathMove();
          this.persist();
        }
        this.remapQueuedJobPaths(committedMoves);
        // Always sync both effects meta and font IDs on cross-section moves so source-section metadata never orphans (QA-P2-02)
        this.remapEffectsMetaForMoves(committedMoves);
        this.remapEffectsFontIdsForMoves(committedMoves);
        this.refreshMediaLibrary(false);
      }
    }
    if (committedMoves.length === 0) {
      this.refreshMediaLibrary(false);
    }
    this.message = `已移动 ${committedMoves.length} ${section === 'fonts' ? '款字体' : '项素材'}。`;
    return this.emitState();
  }

  renameMediaLibraryFile(
    filePath: string,
    newName: string
  ): { snapshot: StudioStateSnapshot; newPath: string } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法修改素材库文件。');
    }
    const res = renameMediaLibraryFileOnDisk(
      filePath,
      newName,
      this.displaySettings.mediaLibraryFolderPath
    );
    if (res.move[0] !== res.move[1]) {
      if (rewriteLibraryPaths(this.library, [res.move])) {
        this.invalidateAllUndoStacksForPathMove();
        this.persist();
      }
      this.remapQueuedJobPaths([res.move]);
      this.remapEffectsMetaForMoves([res.move]);
      this.remapEffectsFontIdsForMoves([res.move]);
    }
    this.refreshMediaLibrary(false);
    this.message = `已重命名为「${res.newFileName}」。`;
    return { snapshot: this.emitState(), newPath: res.newPath };
  }

  async trashMediaLibraryFiles(filePaths: string[]): Promise<StudioStateSnapshot> {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法移除素材库文件。');
    }
    const root = this.displaySettings.mediaLibraryFolderPath;
    const resolveCanonical = (target: string): string => {
      try {
        return fs.realpathSync(target);
      } catch {
        return path.resolve(target);
      }
    };
    const sectionRoots = (['effects', 'drama', 'fonts'] as const).map((sec) =>
      resolveCanonical(path.join(root, sectionFolderName(sec)))
    );
    const effectsRoot = sectionRoots[0];
    const fontsRoot = sectionRoots[2];
    const isStrictlyInsideDir = (target: string, parentDir: string): boolean => {
      const rel = path.relative(parentDir, target);
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
    };

    // Phase 1: Validate every file path BEFORE deleting anything so invalid entries never trigger partial deletion (CHAOS-07)
    const validatedTargets: Array<{
      safePath: string;
      isFont: boolean;
      effectsRelKey: string | null;
    }> = [];
    for (const p of filePaths) {
      if (isSymlinkPath(p)) {
        throw new Error('出于安全限制，不允许通过符号链接移除文件。');
      }
      const safePath = resolveConfinedPath(root, p, { allowRoot: false });
      const baseName = path.basename(safePath);
      if (baseName.startsWith('.')) {
        throw new Error(`不允许移除系统元数据文件「${baseName}」。`);
      }
      const isSectionRoot = sectionRoots.some((sr) => sr === safePath);
      if (isSectionRoot) {
        throw new Error(`不允许移除素材库顶级分区目录「${baseName}」。`);
      }
      const insideAnySection = sectionRoots.some((sr) => isStrictlyInsideDir(safePath, sr));
      if (!insideAnySection) {
        throw new Error('仅允许移除「特效素材」「剧情素材」「字体」分区内的普通文件。');
      }
      if (fs.existsSync(safePath)) {
        const st = fs.lstatSync(safePath);
        if (st.isSymbolicLink() || !st.isFile() || !assetKindFromPath(safePath)) {
          throw new Error(`仅允许移除受支持的媒体或字体文件：「${baseName}」。`);
        }
        const isFont = isStrictlyInsideDir(safePath, fontsRoot);
        const effectsRelKey = isStrictlyInsideDir(safePath, effectsRoot)
          ? path.relative(effectsRoot, safePath).replace(/\\/g, '/') || null
          : null;
        validatedTargets.push({ safePath, isFont, effectsRelKey });
      }
    }

    // Phase 2: Delete validated targets and ALWAYS reconcile metadata + UI snapshot in finally for any deleted files
    let removedCount = 0;
    let touchedFonts = false;
    const deletedEffectsKeys: string[] = [];
    try {
      for (const target of validatedTargets) {
        if (!fs.existsSync(target.safePath)) continue;
        await moveToTrashOrDelete(target.safePath);
        removedCount += 1;
        if (target.isFont) touchedFonts = true;
        if (target.effectsRelKey) deletedEffectsKeys.push(target.effectsRelKey);
      }
    } finally {
      // Remove assetTags & verifiedAssets for all deleted effects files even if a later file fails (prevents compliance leak - CHAOS-07)
      if (deletedEffectsKeys.length > 0) {
        const meta = this.ensureEffectsPoolMeta();
        let metaChanged = false;
        for (const relKey of deletedEffectsKeys) {
          const prefix = `${relKey}/`;
          for (const k of Object.keys(meta.assetTags)) {
            if (k === relKey || k.startsWith(prefix)) {
              delete meta.assetTags[k];
              metaChanged = true;
            }
          }
          for (const k of Object.keys(meta.verifiedAssets)) {
            if (k === relKey || k.startsWith(prefix)) {
              delete meta.verifiedAssets[k];
              metaChanged = true;
            }
          }
        }
        if (metaChanged) {
          this.persistEffectsPoolMeta();
        }
      }
      if (touchedFonts) {
        prunePortableFontAliases(root);
      }
      if (removedCount > 0) {
        this.refreshMediaLibrary(false);
      }
    }
    if (removedCount === 0) {
      this.refreshMediaLibrary(false);
    }
    this.message = `已移除 ${removedCount} 项文件。`;
    return this.emitState();
  }

  async createProjectFromMediaLibrary(
    name: string,
    filePaths: string[]
  ): Promise<StudioStateSnapshot> {
    const trimmed = name.trim();
    const initialName =
      trimmed && !isDefaultProjectName(trimmed)
        ? trimmed
        : inferDramaNameFromPaths({ videoPaths: filePaths }) || DEFAULT_PROJECT_NAME;
    this.createProject(initialName);
    return await this.addSources(filePaths);
  }

  // ==========================================================================
  // Settings, Secrets, Whisper Model Management & Utility RPCs
  // ==========================================================================

  updateDisplaySettings(next: DisplaySettings): StudioStateSnapshot {
    // Disallow changing settings or rewriting library paths under corrupted-library read-only lock (BUG-017)
    if (this.locked) return this.emitState();
    const oldMediaRoot = this.displaySettings.mediaLibraryFolderPath;
    const oldNormalized = normalizeMediaLibraryRoot(oldMediaRoot);
    const requestedMediaRaw = next.mediaLibraryFolderPath.trim() || getDefaultMediaLibraryFolderPath();
    const requestedExportRaw = next.exportFolderPath.trim() || getDefaultExportFolderPath();
    if (
      requestedMediaRaw.includes('\0') ||
      requestedExportRaw.includes('\0') ||
      isUncPath(requestedMediaRaw) ||
      isUncPath(requestedExportRaw)
    ) {
      throw new Error('目录路径无效或不受安全策略允许。');
    }
    let normalizedMedia = normalizeMediaLibraryRoot(requestedMediaRaw);
    const normalizedExport = path.resolve(requestedExportRaw);

    // Under strict IPC path-grant enforcement, changed root directories must come from native OS folder picker (BUG-062)
    if (this.enforceStrictPathGrants) {
      const defMediaNorm = normalizePathForCompare(
        resolveCanonicalPathAllowMissing(normalizeMediaLibraryRoot(getDefaultMediaLibraryFolderPath()))
      );
      const curMediaNorm = normalizePathForCompare(resolveCanonicalPathAllowMissing(oldNormalized));
      const nextMediaNorm = normalizePathForCompare(resolveCanonicalPathAllowMissing(normalizedMedia));
      if (
        nextMediaNorm !== curMediaNorm &&
        nextMediaNorm !== defMediaNorm &&
        !this.authorizedFolderPaths.has(nextMediaNorm)
      ) {
        throw new Error('请通过系统目录选择器更改本地素材库根目录。');
      }
      const defExportNorm = normalizePathForCompare(
        resolveCanonicalPathAllowMissing(getDefaultExportFolderPath())
      );
      const curExportNorm = normalizePathForCompare(
        resolveCanonicalPathAllowMissing(this.displaySettings.exportFolderPath)
      );
      const nextExportNorm = normalizePathForCompare(resolveCanonicalPathAllowMissing(normalizedExport));
      if (
        nextExportNorm !== curExportNorm &&
        nextExportNorm !== defExportNorm &&
        !this.authorizedFolderPaths.has(nextExportNorm)
      ) {
        throw new Error('请通过系统目录选择器更改默认导出成品库目录。');
      }
    }

    const mediaRootChanged =
      oldNormalized !== normalizedMedia || this.mediaLibrarySnapshot.rootPath !== normalizedMedia;

    let mediaPermWarning: string | null = null;
    if (mediaRootChanged) {
      try {
        ensureStandardMediaLibraryStructure(normalizedMedia);
      } catch (err) {
        mediaPermWarning = this.formatMediaLibraryPermissionWarning(normalizedMedia, err);
      }
      normalizedMedia = normalizeMediaLibraryRoot(normalizedMedia);
    }

    const cleaned: DisplaySettings = {
      appearance: next.appearance,
      exportFolderPath: next.exportFolderPath.trim() || getDefaultExportFolderPath(),
      mediaLibraryFolderPath: normalizedMedia,
      exportResolution: next.exportResolution,
      includeProjectNameInExport:
        next.includeProjectNameInExport !== undefined
          ? Boolean(next.includeProjectNameInExport)
          : Boolean(this.displaySettings.includeProjectNameInExport),
      exportConcurrency: normalizeExportConcurrencySetting(
        next.exportConcurrency !== undefined
          ? next.exportConcurrency
          : this.displaySettings.exportConcurrency
      )
    };
    this.displaySettings = cleaned;
    this.diskCache.clear();
    this.persistPrefs();

    const el = getElectronModule();
    if (el?.nativeTheme) {
      el.nativeTheme.themeSource =
        cleaned.appearance === '黑夜模式'
          ? 'dark'
          : cleaned.appearance === '白天模式'
            ? 'light'
            : 'system';
    }

    if (mediaRootChanged) {
      this.mediaScanGeneration += 1;
      const actualRootSwitch = normalizePathForCompare(oldNormalized) !== normalizePathForCompare(normalizedMedia);
      if (
        actualRootSwitch &&
        rewriteLibraryPaths(this.library, [
          [oldMediaRoot, normalizedMedia],
          [oldNormalized, normalizedMedia]
        ])
      ) {
        this.invalidateAllUndoStacksForPathMove();
        this.persist();
      }
      this.syncPortableEffectsPoolMeta(normalizedMedia, actualRootSwitch);
      if (mediaPermWarning) {
        this.issue = mediaPermWarning;
      }
      this.message = `已切换本地素材库根目录：${normalizedMedia}`;
      return this.refreshMediaLibrary(false);
    }

    this.message = '显示与目录设置已保存。';
    return this.emitState();
  }

  toggleQuickAppearance(systemIsDarkOverride?: boolean): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const cur = this.displaySettings.appearance;
    const currentlyDark =
      cur === '黑夜模式'
        ? true
        : cur === '白天模式'
          ? false
          : typeof systemIsDarkOverride === 'boolean'
            ? systemIsDarkOverride
            : Boolean(getElectronModule()?.nativeTheme?.shouldUseDarkColors);
    const nextMode = currentlyDark ? '白天模式' : '黑夜模式';
    this.updateDisplaySettings({ ...this.displaySettings, appearance: nextMode });
    this.message = `已切换为${nextMode}。`;
    return this.emitState();
  }

  async selectMediaLibraryFolder(): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const picked = await this.pickFilesOrFolders({
      title: '选择本地素材库根目录',
      multiple: false,
      directories: true
    });
    if (picked.length === 0) return this.emitState();
    return this.updateDisplaySettings({
      ...this.displaySettings,
      mediaLibraryFolderPath: picked[0]
    });
  }

  async selectExportFolder(): Promise<StudioStateSnapshot> {
    if (this.locked) return this.emitState();
    const picked = await this.pickFilesOrFolders({
      title: '选择默认导出成品库目录',
      multiple: false,
      directories: true
    });
    if (picked.length === 0) return this.emitState();
    this.updateDisplaySettings({
      ...this.displaySettings,
      exportFolderPath: picked[0]
    });
    this.message = `已更新默认成片导出目录：${this.displaySettings.exportFolderPath}`;
    return this.emitState();
  }

  saveAPISettings(params: {
    settings: VoiceSettings;
    groqKey: string;
    openAIKey: string;
    magpieKey: string;
    bailianKey: string;
  }): StudioStateSnapshot {
    if (this.locked) {
      throw new Error('当前项目库处于只读保护模式，已禁止修改接口与密钥设置。');
    }
    const draft: VoiceSettings = structuredClone(params.settings);
    draft.workspace.region =
      draft.workspace.region === 'ap-southeast-1' ? 'ap-southeast-1' : 'cn-beijing';
    draft.workspace.id = draft.workspace.id.trim();
    draft.workspace.visualModel = draft.workspace.visualModel.trim() || 'qwen3-vl-plus';
    draft.workspace.asrModel = draft.workspace.asrModel.trim() || 'qwen3-asr-flash-filetrans';
    draft.whisper.customPath = draft.whisper.customPath.trim();
    draft.openAI.baseURL = draft.openAI.baseURL.trim() || 'https://api.openai.com/v1';
    draft.openAI.model = draft.openAI.model.trim() || 'gpt-5.4-mini';
    draft.magpie.baseURL = draft.magpie.baseURL.trim() || 'http://127.0.0.1:3425/v1';
    draft.magpie.model = draft.magpie.model.trim();
    if (draft.customVisionPricing) {
      draft.customVisionPricing = {
        mode:
          draft.customVisionPricing.mode === 'free' || draft.customVisionPricing.mode === 'custom'
            ? draft.customVisionPricing.mode
            : 'auto',
        inputPerMillionUSD: safeFiniteNumber(
          draft.customVisionPricing.inputPerMillionUSD,
          0.75,
          0,
          10000
        ),
        outputPerMillionUSD: safeFiniteNumber(
          draft.customVisionPricing.outputPerMillionUSD,
          4.5,
          0,
          10000
        )
      };
    }

    if (draft.provider === '阿里云百炼' || draft.vision === '阿里云百炼') {
      validateBailianWorkspace(draft.workspace);
    }
    if (draft.vision === 'OpenAI') validateOpenAISettings(draft.openAI);
    if (draft.vision === 'Magpie') validateMagpieSettings(draft.magpie);
    if (draft.provider === '本机 Whisper') {
      const mp = resolveWhisperModelPath(draft.whisper, defaultWhisperModelsFolder(this.storageRoot));
      if (draft.whisper.model === 'custom') {
        if (!draft.whisper.customPath) {
          throw new Error('请在「接口设置」选择本地 Whisper 模型文件（.bin）。');
        }
        const customRaw = draft.whisper.customPath.trim();
        if (
          customRaw.includes('\0') ||
          isUncPath(customRaw) ||
          isSymlinkPath(path.resolve(customRaw))
        ) {
          throw new Error('出于安全限制，自定义 Whisper 模型路径不允许使用 UNC 网络共享或符号链接。');
        }
        const prevCustom = this.voiceSettings.whisper.customPath?.trim() ?? '';
        const unchangedCustom =
          Boolean(prevCustom) &&
          normalizePathForCompare(customRaw) === normalizePathForCompare(prevCustom);
        if (!unchangedCustom && !this.isAuthorizedInputPath(customRaw)) {
          throw new Error('出于安全限制，请通过系统文件选择器选择本地 Whisper 模型文件。');
        }
        if (!isWhisperModelReady(mp)) {
          throw new Error('所选文件不是有效的 GGML/GGUF Whisper 模型，或文件不存在。');
        }
      } else if (!isWhisperModelReady(mp) && this.whisperDownload?.model !== draft.whisper.model) {
        throw new Error('请先点击「下载模型」，或切换为自定义本地模型选择已有 .bin 文件。');
      }
    }

    const secretsRepair = this.secrets.repairIfCorrupt();

    // Prevent API key exfiltration via baseURL Origin swap with blank key input (BUG-063)
    const oldOpenAIOrigin = normalizeUrlOrigin(
      this.voiceSettings.openAI.baseURL || 'https://api.openai.com/v1'
    );
    const newOpenAIOrigin = normalizeUrlOrigin(draft.openAI.baseURL);
    if (!params.openAIKey.trim() && oldOpenAIOrigin !== newOpenAIOrigin) {
      this.secrets.delete('OpenAI');
    } else {
      this.secrets.set('OpenAI', params.openAIKey);
    }

    const oldMagpieOrigin = normalizeUrlOrigin(
      this.voiceSettings.magpie.baseURL || 'http://127.0.0.1:3425/v1'
    );
    const newMagpieOrigin = normalizeUrlOrigin(draft.magpie.baseURL);
    if (!params.magpieKey.trim() && oldMagpieOrigin !== newMagpieOrigin) {
      this.secrets.delete('Magpie');
    } else {
      this.secrets.set('Magpie', params.magpieKey);
    }

    this.secrets.set('Groq', params.groqKey);
    this.secrets.set(bailianKeychainAccount(draft.workspace.region), params.bailianKey);
    this.voiceSettings = draft;
    if (draft.whisper.customPath) {
      this.diskCache.invalidate(draft.whisper.customPath);
      this.whisperReadyCache.delete(draft.whisper.customPath);
    }
    this.persistPrefs();
    if (secretsRepair.message) {
      this.issue = secretsRepair.message;
    }
    this.message = '接口设置已保存。';
    return this.emitState();
  }

  clearMagpieKey(): SecretsAvailability {
    if (this.locked) return this.secrets.getAvailability();
    this.secrets.repairIfCorrupt();
    this.secrets.delete('Magpie');
    return this.secrets.getAvailability();
  }

  async fetchOpenAIModels(baseURL: string, typedKey: string): Promise<string[]> {
    if (this.locked) {
      throw new Error('当前项目库处于只读保护模式，已禁止发起外部模型拉取请求。');
    }
    const trimmedKey = typedKey.trim();
    const canFallback =
      !trimmedKey &&
      canReuseStoredSecretForBaseURL(
        baseURL,
        this.voiceSettings.openAI.baseURL,
        'https://api.openai.com/v1'
      );
    const key = trimmedKey || (canFallback ? this.secrets.get('OpenAI') : '');
    if (!key) {
      if (!trimmedKey && Boolean(this.secrets.get('OpenAI'))) {
        throw new Error(
          '接口地址与已保存配置不一致，为防止密钥泄露未自动复用旧密钥；请手动输入该地址对应的 OpenAI API Key。'
        );
      }
      throw new Error('请先填写 OpenAI API Key，再读取可用模型。');
    }
    return await this.aiService.fetchOpenAIModels({ baseURL, model: 'gpt-5.4-mini' }, key);
  }

  async fetchMagpieModels(
    baseURL: string,
    mode: MagpieSettings['mode'],
    typedKey: string
  ): Promise<string[]> {
    if (this.locked) {
      throw new Error('当前项目库处于只读保护模式，已禁止发起外部模型拉取请求。');
    }
    const trimmedKey = typedKey.trim();
    const canFallback =
      !trimmedKey &&
      canReuseStoredSecretForBaseURL(
        baseURL,
        this.voiceSettings.magpie.baseURL,
        'http://127.0.0.1:3425/v1'
      );
    const key = trimmedKey || (canFallback ? this.secrets.get('Magpie') : '');
    return await new MagpieService(this.aiService, { baseURL, model: '', mode }, key).models();
  }

  async runConnectionTests(params: {
    settings: VoiceSettings;
    groqKey: string;
    openAIKey: string;
    magpieKey: string;
    bailianKey: string;
  }): Promise<ConnectionTestReport> {
    if (this.locked) {
      throw new Error('当前项目库处于只读保护模式，已禁止发起外部连接测试。');
    }
    const normalizedSettings: VoiceSettings = structuredClone(params.settings);
    const safeBailianRegion: BailianRegion =
      normalizedSettings.workspace?.region === 'ap-southeast-1' ? 'ap-southeast-1' : 'cn-beijing';
    if (normalizedSettings.workspace) {
      normalizedSettings.workspace.region = safeBailianRegion;
    }
    const canReuseOpenAI = canReuseStoredSecretForBaseURL(
      normalizedSettings.openAI.baseURL,
      this.voiceSettings.openAI.baseURL,
      'https://api.openai.com/v1'
    );
    const canReuseMagpie = canReuseStoredSecretForBaseURL(
      normalizedSettings.magpie.baseURL,
      this.voiceSettings.magpie.baseURL,
      'http://127.0.0.1:3425/v1'
    );
    return await testConnections({
      settings: normalizedSettings,
      groqKey: params.groqKey.trim() || this.secrets.get('Groq'),
      openAIKey: params.openAIKey.trim() || (canReuseOpenAI ? this.secrets.get('OpenAI') : ''),
      magpieKey: params.magpieKey.trim() || (canReuseMagpie ? this.secrets.get('Magpie') : ''),
      bailianKey:
        params.bailianKey.trim() ||
        this.secrets.get(bailianKeychainAccount(safeBailianRegion)),
      modelsFolder: defaultWhisperModelsFolder(this.storageRoot),
      service: this.aiService
    });
  }

  startWhisperDownload(model: WhisperModel): StudioStateSnapshot {
    if (this.locked || this.whisperDownload || model === 'custom') return this.emitState();
    if (!isAllowedPresetWhisperModel(model)) {
      throw new Error('无效的 Whisper 模型标识，操作已拒绝。');
    }
    const ctrl = new AbortController();
    this.whisperAbortController = ctrl;
    this.lastBackgroundWorkFailed = false;
    const meta = WHISPER_MODELS.find((m) => m.id === model);
    this.whisperDownload = {
      model,
      written: 0,
      expected: (meta?.approxMB ?? 500) * 1_000_000,
      source: 'Hugging Face'
    };

    this.whisperDownloader
      .download({
        model,
        folder: defaultWhisperModelsFolder(this.storageRoot),
        signal: ctrl.signal,
        onProgress: (written, expected, source) => {
          if (this.disposed) return;
          this.whisperDownload = { model, written, expected, source };
          this.queueRunner.reportAuxiliaryProgress(`正在下载 ${model}`);
        }
      })
      .then(() => {
        this.whisperDownload = null;
        this.whisperAbortController = null;
        if (this.disposed) return;
        const mp = path.join(defaultWhisperModelsFolder(this.storageRoot), model);
        this.diskCache.invalidate(mp);
        this.whisperReadyCache.delete(mp);
        this.queueRunner.reportAuxiliaryProgress('', true);
        this.message = `本机 Whisper 模型下载完成（${meta?.shortName ?? model}）。`;
        this.emitState();
      })
      .catch((err) => {
        const cancelled = (err as Error)?.name === 'AbortError' || ctrl.signal.aborted;
        this.whisperDownload = null;
        this.whisperAbortController = null;
        if (this.disposed) return;
        this.queueRunner.reportAuxiliaryProgress('', true);
        if (cancelled) {
          this.message = '已取消 Whisper 模型下载。';
        } else {
          this.lastBackgroundWorkFailed = true;
          this.setIssueIfUnlocked(err instanceof Error ? err.message : String(err));
        }
        this.emitState();
      });

    return this.emitState();
  }

  cancelWhisperDownload(): StudioStateSnapshot {
    this.whisperAbortController?.abort(new DOMException('已取消', 'AbortError'));
    return this.emitState();
  }

  removeWhisperModel(model: WhisperModel): StudioStateSnapshot {
    if (this.locked) return this.emitState();
    const isKnownModel = WHISPER_MODELS.some((m) => m.id === model && m.id !== 'custom');
    if (!isKnownModel) {
      throw new Error('无效的 Whisper 模型标识，操作已拒绝。');
    }
    if (this.whisperDownload?.model === model) {
      this.issue = '该 Whisper 模型正在下载中，请先取消下载后再删除。';
      return this.emitState();
    }
    const mp = path.join(defaultWhisperModelsFolder(this.storageRoot), model);
    fs.rmSync(mp, { force: true });
    this.diskCache.invalidate(mp);
    this.whisperReadyCache.delete(mp);
    this.message = '已删除本机 Whisper 模型文件。';
    return this.emitState();
  }

  async getThumbnailDataURL(sourceID: string, second: number): Promise<string | null> {
    const src = this.library.projects.flatMap((p) => p.sources).find((s) => s.id === sourceID);
    if (!src || !fs.existsSync(src.path)) return null;
    try {
      const jpgPath = await ensureThumbnailCached(src, second, this.storageRoot);
      if (!jpgPath || !fs.existsSync(jpgPath)) return null;
      const buf = fs.readFileSync(jpgPath);
      if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    } catch {
      return null;
    }
  }

  private unwrapMediaProtocolPath(raw: string): string {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed.toLowerCase().startsWith('dramacut-media://')) return trimmed;
    try {
      const parsed = new URL(trimmed);
      const q = parsed.searchParams.get('path');
      return q ? q.trim() : '';
    } catch {
      return '';
    }
  }

  private isAuthorizedInputPath(
    rawPath: string,
    options?: { allowDirectory?: boolean; allowSymlink?: boolean }
  ): boolean {
    const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return false;
    const resolved = path.resolve(trimmed);
    if (!options?.allowSymlink && isSymlinkPath(resolved)) return false;
    let canonical: string;
    try {
      canonical = resolveCanonicalPathAllowMissing(resolved);
    } catch {
      return false;
    }
    if (isSensitiveAppMetadataFile(resolved) || isSensitiveAppMetadataFile(canonical)) {
      return false;
    }
    if (!this.enforceStrictPathGrants) return true;
    const normCanon = normalizePathForCompare(canonical);
    if (this.authorizedOpenPaths.has(normCanon)) return true;
    for (const dir of this.authorizedReadFolderPaths) {
      if (normCanon === dir || isPathUnderRoot(canonical, dir)) return true;
    }
    for (const dir of this.authorizedFolderPaths) {
      if (normCanon === dir || isPathUnderRoot(canonical, dir)) return true;
    }
    const mediaRoot = resolveCanonicalPathAllowMissing(this.displaySettings.mediaLibraryFolderPath);
    const exportRoot = resolveCanonicalPathAllowMissing(this.displaySettings.exportFolderPath);
    if (isPathUnderRoot(canonical, mediaRoot) || isPathUnderRoot(canonical, exportRoot)) {
      return true;
    }
    if (
      !options?.allowDirectory &&
      this.isAllowedMediaProtocolPath(canonical, { alreadyCanonical: true })
    ) {
      return true;
    }
    return false;
  }

  private isAllowedMediaHelperPath(filePath: string): boolean {
    const trimmed = this.unwrapMediaProtocolPath(filePath);
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return false;
    const real = resolveCanonicalPathAllowMissing(trimmed);
    if (isSensitiveAppMetadataFile(real)) return false;
    if (!this.enforceStrictPathGrants) return true;
    if (this.isAllowedMediaProtocolPath(real, { alreadyCanonical: true })) return true;
    return this.authorizedOpenPaths.has(normalizePathForCompare(real));
  }

  async getMediaAssetThumbMeta(filePath: string): Promise<MediaAssetThumbMeta | null> {
    if (!this.isAllowedMediaHelperPath(filePath)) return null;
    return await getMediaAssetThumbMetaDisk(filePath, this.storageRoot);
  }

  async getMediaAssetThumbMetaBatch(
    filePaths: string[]
  ): Promise<Record<string, MediaAssetThumbMeta>> {
    if (!Array.isArray(filePaths)) return {};
    const allowed = filePaths
      .filter((p): p is string => typeof p === 'string' && this.isAllowedMediaHelperPath(p))
      .slice(0, 500);
    if (allowed.length === 0) return {};
    return await getMediaAssetThumbMetaBatchDisk(allowed, this.storageRoot);
  }

  async getTimelineWaveform(filePath: string, bucketCount = 120): Promise<number[]> {
    if (!this.isAllowedMediaHelperPath(filePath)) return [];
    return await getTimelineAudioWaveformDisk(filePath, bucketCount, this.storageRoot);
  }

  async getDetailedWaveform(
    filePath: string,
    audioStreamIndex: number | null | undefined = null,
    samplesPerSecond = 20
  ): Promise<{ peaks: number[]; samplesPerSecond: number; duration: number } | null> {
    if (!this.isAllowedMediaHelperPath(filePath)) return null;
    return await getDetailedAudioWaveformDisk(
      filePath,
      audioStreamIndex,
      samplesPerSecond,
      this.storageRoot
    );
  }

  async getVideoFilmstrip(
    filePath: string,
    frameCount = 16
  ): Promise<VideoFilmstripDiskInfo | null> {
    if (!this.isAllowedMediaHelperPath(filePath)) return null;
    return await getVideoFilmstripDisk(filePath, frameCount, this.storageRoot);
  }

  // ==========================================================================
  // Portable Team Template Bundle (.dramacut-tpl.zip)
  // ==========================================================================

  exportTemplateBundle(options: TemplateBundleExportOptions): {
    snapshot: StudioStateSnapshot;
    result: TemplateBundleExportResult;
  } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法导出团队模板包。');
    }
    const safeDest = this.validateExportDestinationPath(
      options.destinationPath,
      ['.zip'],
      '团队模板包'
    );
    const result = exportTemplateBundleDisk({
      library: this.library,
      mediaLibraryRoot: this.displaySettings.mediaLibraryFolderPath,
      options: { ...options, destinationPath: safeDest },
      isAllowedAssetPath: (p) => this.isAllowedMediaProtocolPath(p)
    });
    const totalTemplates =
      result.effectsTemplateCount + result.stitchTemplateCount + result.textStylePresetCount;
    const missingHint =
      result.missingAssetPaths.length + result.missingFontIds.length > 0
        ? `（注意：${result.missingAssetPaths.length} 个离线素材、${result.missingFontIds.length} 个缺失字体未打入包内）`
        : '';
    this.message = `已导出团队模板包「${path.basename(result.zipPath)}」：含 ${totalTemplates} 个模板/样式、${result.bundledAssetCount} 个素材、${result.bundledFontCount} 个字体（${formatFileSize(result.fileSizeBytes)}）${missingHint}。`;
    this.issue = '';
    return { snapshot: this.emitState(), result };
  }

  inspectTemplateBundle(zipPath: string): TemplateBundleInspectReport {
    const trimmed = typeof zipPath === 'string' ? zipPath.trim() : '';
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) {
      throw new Error('出于安全限制，模板包路径无效或不支持网络共享（UNC）路径。');
    }
    const resolved = path.resolve(trimmed);
    if (isSymlinkPath(resolved)) {
      throw new Error('出于安全限制，不允许读取符号链接模板包。');
    }
    if (!this.isAuthorizedInputPath(resolved)) {
      throw new Error('出于安全限制，请通过系统文件选择器选择未授权的模板包路径。');
    }
    return inspectTemplateBundleDisk(resolveCanonicalPathAllowMissing(resolved));
  }

  importTemplateBundle(options: TemplateBundleImportOptions): {
    snapshot: StudioStateSnapshot;
    result: TemplateBundleImportResult;
  } {
    if (this.locked) {
      throw new Error('数据文件处于只读锁定保护状态，暂无法导入团队模板包。');
    }
    const trimmedZip = typeof options?.zipPath === 'string' ? options.zipPath.trim() : '';
    if (!trimmedZip || trimmedZip.includes('\0') || isUncPath(trimmedZip)) {
      throw new Error('出于安全限制，模板包路径无效或不支持网络共享（UNC）路径。');
    }
    const resolvedZip = path.resolve(trimmedZip);
    if (isSymlinkPath(resolvedZip)) {
      throw new Error('出于安全限制，不允许导入符号链接模板包。');
    }
    if (!this.isAuthorizedInputPath(resolvedZip)) {
      throw new Error('出于安全限制，请通过系统文件选择器选择未授权的模板包路径。');
    }
    const result = importTemplateBundleDisk({
      library: this.library,
      mediaLibraryRoot: this.displaySettings.mediaLibraryFolderPath,
      options: {
        ...options,
        zipPath: resolveCanonicalPathAllowMissing(resolvedZip)
      }
    });
    this.persistEffectsPoolMeta();
    this.diskCache.clear();
    this.refreshMediaLibrary(false);
    this.refreshEffectsFonts();
    this.bumpMediaPathRevision();

    const importedTotal =
      result.importedEffectsTemplates +
      result.importedStitchTemplates +
      result.importedTextStylePresets;
    const skippedTotal =
      result.skippedEffectsTemplates +
      result.skippedStitchTemplates +
      result.skippedTextStylePresets;
    const skipHint = skippedTotal > 0 ? `，跳过同名 ${skippedTotal} 项` : '';
    this.message = `已导入团队模板包「${result.bundleName}」：导入 ${importedTotal} 项模板/样式${skipHint}，新增 ${result.importedAssets} 个素材（复用 ${result.reusedAssets} 个）、新增 ${result.importedFonts} 个字体（复用 ${result.reusedFonts} 个）。`;
    this.issue = '';
    return { snapshot: this.emitState(), result };
  }

  private async getLocalImageDimensionsInternal(
    filePath: string
  ): Promise<{ width: number; height: number } | null> {
    if (!fs.existsSync(filePath)) return null;
    try {
      const probe = await probeFileJSON(filePath);
      const stream = probe.streams?.find((s) => s.width && s.height);
      if (!stream?.width || !stream?.height) return null;
      return { width: stream.width, height: stream.height };
    } catch {
      return null;
    }
  }

  async getLocalImageDimensions(
    filePath: string
  ): Promise<{ width: number; height: number } | null> {
    if (!this.isAllowedMediaHelperPath(filePath)) return null;
    return await this.getLocalImageDimensionsInternal(filePath);
  }

  private async probeAudioDurationInternal(filePath: string): Promise<number> {
    if (!fs.existsSync(filePath)) return 0;
    try {
      return await probeAudioDurationSeconds(filePath);
    } catch {
      return 0;
    }
  }

  async probeAudioDuration(filePath: string): Promise<number> {
    if (!this.isAllowedMediaHelperPath(filePath)) return 0;
    return await this.probeAudioDurationInternal(filePath);
  }

  async resolvePlayableOverlayProxy(
    filePath: string,
    hasAlphaHint?: boolean
  ): Promise<string> {
    if (this.disposed) {
      throw new DOMException('已取消', 'AbortError');
    }
    if (!this.isAllowedMediaHelperPath(filePath)) {
      throw new Error('出于安全限制，不允许为未授权路径生成代理缓存。');
    }
    const ctrl = new AbortController();
    this.activeAuxiliaryAbortControllers.add(ctrl);
    try {
      return await resolvePlayableOverlayProxy(
        filePath,
        hasAlphaHint,
        getOverlayProxyCacheFolder(this.storageRoot),
        ctrl.signal
      );
    } finally {
      this.activeAuxiliaryAbortControllers.delete(ctrl);
    }
  }

  private sanitizeSFXConfigPaths(config: EffectsTemplateConfig): EffectsTemplateConfig {
    const safeCustom: Partial<Record<EffectsSFXSlot, string>> = {};
    if (config && isPlainObject(config.customSFXPaths)) {
      for (const [k, v] of Object.entries(config.customSFXPaths)) {
        if (typeof v === 'string' && v.trim() && this.isAllowedMediaProtocolPath(v.trim())) {
          safeCustom[k as EffectsSFXSlot] = v.trim();
        }
      }
    }
    return { ...config, customSFXPaths: safeCustom };
  }

  getEffectsSFXPaths(config: EffectsTemplateConfig): Record<EffectsSFXSlot, string> {
    const sfxDir = getSFXCacheFolder(this.storageRoot);
    const safeCfg = this.sanitizeSFXConfigPaths(config);
    return {
      领奖弹窗: resolvedSFXPath('领奖弹窗', safeCfg, sfxDir),
      金币纸币飞入: resolvedSFXPath('金币纸币飞入', safeCfg, sfxDir),
      提现点击: resolvedSFXPath('提现点击', safeCfg, sfxDir),
      到账提示音: resolvedSFXPath('到账提示音', safeCfg, sfxDir)
    };
  }

  auditionEffectsSFX(slot: EffectsSFXSlot, config: EffectsTemplateConfig): string {
    return resolvedSFXPath(slot, this.sanitizeSFXConfigPaths(config), getSFXCacheFolder(this.storageRoot));
  }

  async getActiveSoundSpans(
    filePath: string,
    audioTrackOrdinal: number,
    start: number,
    duration: number
  ): Promise<Array<{ start: number; end: number }>> {
    if (!this.isAllowedMediaHelperPath(filePath)) return [];
    return await detectActiveSoundSpans(filePath, audioTrackOrdinal, start, duration);
  }

  async renderCompatibleStitchPreview(
    slices: StitchResolvedSlice[],
    aspectFit: StitchAspectFitMode,
    resolution: ExportResolution
  ): Promise<string> {
    if (!Array.isArray(slices) || slices.length === 0) {
      throw new Error('拼接预览片段列表为空。');
    }
    for (const s of slices) {
      if (!s || !this.isAllowedMediaHelperPath(s.path)) {
        throw new Error('出于安全限制，拼接预览仅允许读取已授权媒体文件。');
      }
    }
    const out = path.join(this.storageRoot, 'Cache', `preview-stitch-${makeUUID()}.mp4`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await renderStitchBatch({
      tasks: [{ destination: out, slices }],
      resolution,
      aspectFit,
      normalizeAudio: false
    });
    try {
      pruneStalePreviewCache({ storageRoot: this.storageRoot, includeOsTemp: true });
    } catch {
      // non-fatal maintenance
    }
    return out;
  }

  async renderCompatibleTimelinePreview(
    clips: Clip[],
    resolution: ExportResolution
  ): Promise<string> {
    const out = path.join(this.storageRoot, 'Cache', `preview-timeline-${makeUUID()}.mp4`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await renderTimeline({
      clips,
      sources: this.project.sources,
      destination: out,
      resolution
    });
    try {
      pruneStalePreviewCache({ storageRoot: this.storageRoot, includeOsTemp: true });
    } catch {
      // non-fatal maintenance
    }
    return out;
  }

  // ==========================================================================
  // Storage Cache Inspection & Safe Cleanup
  // ==========================================================================

  getStorageCacheSummary(): StorageCacheSummary {
    return inspectStorageCache(this.storageRoot);
  }

  clearStorageCache(categories?: CacheCategoryKey[]): CacheCleanupResult {
    if (this.locked) {
      return {
        freedBytes: 0,
        deletedFiles: 0,
        skippedFiles: 0,
        summary: inspectStorageCache(this.storageRoot)
      };
    }
    const res = clearStorageCacheDisk({
      storageRoot: this.storageRoot,
      categories
    });
    this.diskCache.clear();
    if (res.deletedFiles > 0) {
      const skippedHint = res.skippedFiles > 0 ? `，跳过 ${res.skippedFiles} 个占用中的文件` : '';
      this.message = `已清理缓存 ${formatFileSize(res.freedBytes)}（删除 ${res.deletedFiles} 个文件${skippedHint}）`;
    } else if (res.skippedFiles > 0) {
      this.message = `有 ${res.skippedFiles} 个缓存文件正在使用中，未能清理`;
    } else {
      this.message = '当前没有可清理的缓存文件';
    }
    this.emitState();
    return res;
  }

  // ==========================================================================
  // Path Authorization & Export Destination Validation (BUG-058, BUG-062)
  // ==========================================================================

  authorizeSavePath(filePath: string): void {
    const trimmed = String(filePath ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return;
    // Use monotonic clock so system clock forward jumps never revoke a valid user save grant (CHAOS-08)
    const now = performance.now();
    for (const [k, v] of this.authorizedSavePaths.entries()) {
      if (v.expiresAt <= now) this.authorizedSavePaths.delete(k);
    }
    this.authorizedSavePaths.set(
      normalizePathForCompare(resolveCanonicalPathAllowMissing(trimmed)),
      { expiresAt: now + 30 * 60 * 1000 }
    );
  }

  authorizeFolderPath(dirPath: string): void {
    const trimmed = String(dirPath ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return;
    const norm = normalizePathForCompare(resolveCanonicalPathAllowMissing(trimmed));
    this.authorizedFolderPaths.add(norm);
    this.authorizedFolderPaths.add(
      normalizePathForCompare(resolveCanonicalPathAllowMissing(normalizeMediaLibraryRoot(trimmed)))
    );
  }

  authorizeReadFolderPath(dirPath: string): void {
    const trimmed = String(dirPath ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return;
    this.authorizedReadFolderPaths.add(
      normalizePathForCompare(resolveCanonicalPathAllowMissing(trimmed))
    );
  }

  authorizeOpenPath(filePath: string): void {
    const trimmed = String(filePath ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) return;
    this.authorizedOpenPaths.add(normalizePathForCompare(resolveCanonicalPathAllowMissing(trimmed)));
  }

  private validateExportDestinationPath(
    rawDest: string,
    allowedExts: string[],
    label: string
  ): string {
    const trimmed = String(rawDest ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) {
      throw new Error(`${label}导出路径无效或不受安全策略允许。`);
    }
    const resolved = path.resolve(trimmed);
    const canonical = resolveCanonicalPathAllowMissing(resolved);
    const ext = path.extname(canonical).toLowerCase();
    if (!allowedExts.includes(ext)) {
      throw new Error(`${label}导出文件后缀必须为 ${allowedExts.join(' / ')}。`);
    }
    if (
      isSymlinkPath(resolved) ||
      isSensitiveAppMetadataFile(resolved) ||
      isSensitiveAppMetadataFile(canonical) ||
      hasDangerousBundleOrExecExtension(canonical)
    ) {
      throw new Error('出于安全限制，不允许覆写符号链接、可执行包或应用内部数据文件。');
    }
    if (this.enforceStrictPathGrants) {
      const normCanon = normalizePathForCompare(canonical);
      const exportRoot = resolveCanonicalPathAllowMissing(this.displaySettings.exportFolderPath);
      const inExportDir = isPathUnderRoot(canonical, exportRoot);
      const grant = this.authorizedSavePaths.get(normCanon);
      const granted = Boolean(grant && grant.expiresAt > performance.now());
      if (!inExportDir && !granted) {
        if (grant) this.authorizedSavePaths.delete(normCanon);
        throw new Error(`请通过系统保存对话框选择${label}的导出目标路径。`);
      }
      if (grant) {
        // Single-use save grant consumed on export (BUG-058)
        this.authorizedSavePaths.delete(normCanon);
      }
    }
    return canonical;
  }

  private validateExportParentDir(rawDir: string): string {
    const trimmed = String(rawDir ?? '').trim();
    if (!trimmed || trimmed.includes('\0') || isUncPath(trimmed)) {
      throw new Error('导出目录路径无效或不受安全策略允许。');
    }
    const resolved = path.resolve(trimmed);
    if (isSymlinkPath(resolved)) {
      throw new Error('出于安全限制，不允许向符号链接目录批量导出。');
    }
    const canonical = resolveCanonicalPathAllowMissing(resolved);
    if (hasDangerousBundleOrExecExtension(canonical)) {
      throw new Error('出于安全限制，不允许导出至可执行程序包内部。');
    }
    if (this.enforceStrictPathGrants) {
      const exportRoot = resolveCanonicalPathAllowMissing(this.displaySettings.exportFolderPath);
      const inExportDir = isPathUnderRoot(canonical, exportRoot);
      const granted = this.authorizedFolderPaths.has(normalizePathForCompare(canonical));
      if (!inExportDir && !granted) {
        throw new Error('请通过系统目录选择器指定批量导出目标目录。');
      }
    }
    return canonical;
  }

  // ==========================================================================
  // OS Dialogs & File Explorer Integration
  // ==========================================================================

  async pickFilesOrFolders(options: {
    title?: string;
    multiple?: boolean;
    directories?: boolean;
    filters?: Array<{ name: string; extensions: string[] }>;
  }): Promise<string[]> {
    const el = getElectronModule();
    if (!el?.dialog) return [];
    const props: Array<'openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory'> = [];
    if (options.directories) {
      props.push('openDirectory', 'createDirectory');
    } else {
      props.push('openFile');
    }
    if (options.multiple) props.push('multiSelections');

    const win = el.BrowserWindow.getFocusedWindow() ?? el.BrowserWindow.getAllWindows()[0];
    const dialogOpts = {
      title: options.title ?? '选择文件',
      properties: props,
      filters: options.filters
    };
    const res = win
      ? await el.dialog.showOpenDialog(win, dialogOpts)
      : await el.dialog.showOpenDialog(dialogOpts);
    if (res.canceled) return [];
    for (const picked of res.filePaths) {
      if (options.directories) {
        // Multi-selection folder pickers are read-only media imports; never grant write/export permission (BUG-058)
        if (options.multiple) {
          this.authorizeReadFolderPath(picked);
        } else {
          this.authorizeFolderPath(picked);
        }
      } else {
        this.authorizeOpenPath(picked);
      }
    }
    return res.filePaths;
  }

  async pickSavePath(defaultFilename: string, folderPath?: string): Promise<string | null> {
    const el = getElectronModule();
    if (!el?.dialog) return null;
    // Never mkdirSync an untrusted renderer-supplied folderPath before user confirmation (BUG-058)
    let baseDir = this.displaySettings.exportFolderPath;
    if (folderPath && !folderPath.includes('\0') && !isUncPath(folderPath)) {
      const candidate = path.resolve(folderPath);
      if (
        (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) ||
        this.isInsideKnownAppDirectory(candidate)
      ) {
        baseDir = candidate;
      }
    }
    if (this.isInsideKnownAppDirectory(baseDir)) {
      try {
        fs.mkdirSync(baseDir, { recursive: true });
      } catch {
        // non-fatal
      }
    }
    const isTplZip = defaultFilename.toLowerCase().endsWith('.dramacut-tpl.zip');
    const ext = isTplZip ? '.dramacut-tpl.zip' : path.extname(defaultFilename) || '.mp4';
    const extClean = isTplZip ? 'zip' : ext.replace(/^\./, '').toLowerCase() || 'mp4';
    const rawStem = defaultFilename.toLowerCase().endsWith(ext.toLowerCase())
      ? defaultFilename.slice(0, -ext.length)
      : defaultFilename;
    const finalName = `${sanitizeNameSegment(rawStem, 96, '成片')}${ext}`;
    const filterMap: Record<string, Array<{ name: string; extensions: string[] }>> = {
      srt: [{ name: 'SRT 字幕文件', extensions: ['srt'] }],
      mp4: [{ name: 'MP4 视频', extensions: ['mp4'] }],
      mov: [{ name: 'MOV 视频', extensions: ['mov'] }],
      json: [{ name: 'JSON 文件', extensions: ['json'] }],
      zip: [{ name: '幕剪团队模板包 (.dramacut-tpl.zip)', extensions: ['zip'] }]
    };
    const filters = filterMap[extClean] ?? [
      { name: `${extClean.toUpperCase()} 文件`, extensions: [extClean] }
    ];
    const win = el.BrowserWindow.getFocusedWindow() ?? el.BrowserWindow.getAllWindows()[0];
    const saveOpts = {
      defaultPath: path.join(baseDir, finalName),
      filters
    };
    const res = win
      ? await el.dialog.showSaveDialog(win, saveOpts)
      : await el.dialog.showSaveDialog(saveOpts);
    if (res.canceled || !res.filePath) return null;
    this.authorizeSavePath(res.filePath);
    return res.filePath;
  }

  flushSyncNow(): void {
    this.persistence.flushSync(false);
  }

  private ensureMediaProtocolCache(): void {
    // Decoupled from high-frequency stateVersion so slider ticks / UI state emits do not rebuild O(N) path cache (BUG-046)
    const cacheKey = `${this.mediaPathRevision}|${this.displaySettings.mediaLibraryFolderPath}|${this.displaySettings.exportFolderPath}|${this.lastExportTarget?.path ?? ''}`;
    if (this.mediaProtocolCacheKey === cacheKey) return;

    const canonical = (p: string): string => {
      try {
        return resolveCanonicalPathAllowMissing(p);
      } catch {
        return '';
      }
    };
    const norm = (p: string): string =>
      process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p;

    const bundledPresets = resolveBundledPresetsRoot();
    this.mediaProtocolTrustedRoots = [
      path.join(this.storageRoot, 'Cache'),
      path.join(this.storageRoot, 'media-thumbs'),
      path.join(this.storageRoot, 'EffectsOverlayProxyCache'),
      path.join(this.storageRoot, 'EffectsSFXCache'),
      path.join(this.storageRoot, 'EffectsAssets'),
      this.displaySettings.mediaLibraryFolderPath,
      this.displaySettings.exportFolderPath,
      getDefaultMediaLibraryFolderPath(),
      getDefaultExportFolderPath(),
      ...(bundledPresets ? [bundledPresets] : [])
    ]
      .filter(Boolean)
      .map((r) => canonical(r))
      .filter(Boolean);

    const allowed = new Set<string>();
    const seenRaw = new Set<string>();
    const addRef = (candidate?: string | null): void => {
      if (!candidate || seenRaw.has(candidate)) return;
      seenRaw.add(candidate);
      const resolved = canonical(candidate);
      if (resolved) allowed.add(norm(resolved));
    };

    addRef(this.lastExportTarget?.path);
    for (const pool of this.library.sharedStitchPool) {
      addRef(pool.path);
    }
    for (const preset of this.library.sharedEffectsPresets ?? []) {
      addRef(preset.config?.customIconPath);
      if (preset.config?.customSFXPaths) {
        for (const p of Object.values(preset.config.customSFXPaths)) addRef(p);
      }
    }
    for (const tpl of this.library.sharedEffectsTemplates ?? []) {
      for (const layer of tpl.layers ?? []) {
        addRef(layer.mediaPath);
        addRef(layer.audioPath);
      }
    }
    for (const proj of this.library.projects) {
      for (const src of proj.sources) addRef(src.path);
      for (const exp of proj.exports) addRef(exp.path);
      for (const item of proj.effects.items) addRef(item.path);
      for (const ov of proj.effects.overlayItems) addRef(ov.path);
      for (const layer of proj.effects.layers ?? []) {
        addRef(layer.mediaPath);
        addRef(layer.audioPath);
      }
      addRef(proj.effects.config.customIconPath);
      if (proj.effects.config.customSFXPaths) {
        for (const p of Object.values(proj.effects.config.customSFXPaths)) addRef(p);
      }
      for (const slot of proj.stitch.slots) {
        for (const it of slot.items ?? []) {
          if (!it?.payload) continue;
          if (it.payload.kind === 'videoFile') {
            addRef(it.payload.path);
          } else if (Array.isArray(it.payload.sourceRefs)) {
            for (const ref of it.payload.sourceRefs) addRef(ref?.path);
          }
        }
      }
      for (const combo of proj.stitch.combinations) {
        for (const seg of combo.segments ?? []) {
          const it = seg?.item;
          if (!it?.payload) continue;
          if (it.payload.kind === 'videoFile') {
            addRef(it.payload.path);
          } else if (Array.isArray(it.payload.sourceRefs)) {
            for (const ref of it.payload.sourceRefs) addRef(ref?.path);
          }
        }
      }
    }

    this.mediaProtocolAllowedFiles = allowed;
    this.mediaProtocolCacheKey = cacheKey;
  }

  isAllowedMediaProtocolPath(
    rawFilePath: string,
    options?: { alreadyCanonical?: boolean }
  ): boolean {
    if (!rawFilePath || rawFilePath.includes('\0') || isUncPath(rawFilePath)) return false;
    const canonicalTarget = options?.alreadyCanonical
      ? rawFilePath
      : resolveCanonicalPathAllowMissing(rawFilePath);
    // Explicitly block app secrets / config / metadata files even via symlinks or nested links (BUG-061)
    if (
      isSensitiveAppMetadataFile(rawFilePath) ||
      isSensitiveAppMetadataFile(canonicalTarget)
    ) {
      return false;
    }

    // Rebuild cached O(1) authorization index only when mediaPathRevision or roots change (BUG-046)
    this.ensureMediaProtocolCache();

    // 1. Check trusted app-managed media/cache roots (handles Windows drive roots D:\ — BUG-069)
    for (const root of this.mediaProtocolTrustedRoots) {
      if (isPathUnderRoot(canonicalTarget, root)) {
        return true;
      }
    }

    // 2. Allow DramaCut-owned temporary subdirectories in os.tmpdir() (verified UID-owned non-symlink — BUG-061)
    if (!this.osTmpCanonCache) {
      this.osTmpCanonCache = resolveCanonicalPathAllowMissing(os.tmpdir());
    }
    const osTmpCanon = this.osTmpCanonCache;
    if (isPathUnderRoot(canonicalTarget, osTmpCanon)) {
      const relTmp = path.relative(osTmpCanon, canonicalTarget);
      const segs = relTmp.split(/[\\/]+/).filter(Boolean);
      const firstSeg = segs[0] || '';
      const secondSeg = segs[1] || '';
      const isDramaCutJobTmp = /^dramacut-(?:render|stitch|fxv2)-/i.test(firstSeg);
      const isUnixUserFallback = /^dramacut-\d+$/i.test(firstSeg);
      const isWinUserFallback =
        /^dramacut-user$/i.test(firstSeg) &&
        (secondSeg === 'DramaCutEffectsOverlayProxyCache' || secondSeg === 'DramaCutEffectsSFXCache');
      if (isDramaCutJobTmp || isUnixUserFallback || isWinUserFallback) {
        const tmpRoot = path.join(osTmpCanon, firstSeg);
        if (isOwnedSecureTempDir(tmpRoot)) {
          return true;
        }
      }
    }

    // 3. O(1) Set lookup for any external media file explicitly referenced in the user's library
    const targetKey =
      process.platform === 'win32' || process.platform === 'darwin'
        ? canonicalTarget.toLowerCase()
        : canonicalTarget;
    return this.mediaProtocolAllowedFiles.has(targetKey);
  }

  private isInsideKnownAppDirectory(resolvedPath: string): boolean {
    const canonicalTarget = resolveCanonicalPathAllowMissing(resolvedPath);
    const roots = [
      this.displaySettings.exportFolderPath,
      this.displaySettings.mediaLibraryFolderPath,
      this.storageRoot,
      getCrashLogsFolder(),
      getDefaultExportFolderPath(),
      getDefaultMediaLibraryFolderPath()
    ]
      .filter(Boolean)
      .map((r) => resolveCanonicalPathAllowMissing(r));
    return roots.some((root) => isPathUnderRoot(canonicalTarget, root));
  }

  private isAllowedDirectoryToOpen(canonicalDir: string): boolean {
    if (this.isInsideKnownAppDirectory(canonicalDir)) return true;
    const normDir = normalizePathForCompare(canonicalDir);
    for (const g of this.authorizedFolderPaths) {
      if (normDir === g || isPathUnderRoot(canonicalDir, g)) return true;
    }
    for (const g of this.authorizedReadFolderPaths) {
      if (normDir === g || isPathUnderRoot(canonicalDir, g)) return true;
    }
    // Allow opening parent directory of any media file referenced in the user's library
    this.ensureMediaProtocolCache();
    for (const fileKey of this.mediaProtocolAllowedFiles) {
      if (normalizePathForCompare(path.dirname(fileKey)) === normDir) {
        return true;
      }
    }
    return false;
  }

  async openInFileManager(targetPath: string, reveal = false): Promise<void> {
    const trimmed = String(targetPath ?? '').trim();
    if (!trimmed || trimmed.includes('\0')) return;
    if (isUncPath(trimmed)) {
      throw new Error('出于安全限制，不允许直接打开网络共享（UNC）路径。');
    }
    const resolved = path.resolve(trimmed);
    const canonical = resolveCanonicalPathAllowMissing(resolved);
    const el = getElectronModule();
    if (reveal) {
      if (isSymlinkPath(resolved)) {
        throw new Error('出于安全限制，不允许定位或打开符号链接目标。');
      }
      if (isSensitiveAppMetadataFile(resolved) || isSensitiveAppMetadataFile(canonical)) {
        throw new Error('出于安全限制，不允许定位或打开应用敏感元数据文件。');
      }
      if (this.enforceStrictPathGrants) {
        const allowedReveal =
          this.isAllowedMediaProtocolPath(canonical, { alreadyCanonical: true }) ||
          this.isAuthorizedInputPath(resolved, { allowDirectory: true }) ||
          this.isInsideKnownAppDirectory(canonical);
        if (!allowedReveal) {
          throw new Error('出于安全限制，仅允许定位应用目录或项目关联文件。');
        }
      }
      if (!fs.existsSync(canonical)) {
        throw new Error('目标文件不存在或已被外部移动/删除。');
      }
      el?.shell?.showItemInFolder(canonical);
      return;
    }
    // Check BOTH raw path and resolved symlink realpath (plus all ancestor segments & macOS Contents/Info.plist bundles — BUG-059)
    if (
      hasDangerousBundleOrExecExtension(resolved) ||
      hasDangerousBundleOrExecExtension(canonical) ||
      isMacAppBundleDirectory(canonical)
    ) {
      throw new Error('为保障安全，不允许直接打开可执行程序或安装包。');
    }
    if (isSymlinkPath(resolved)) {
      throw new Error('为保障安全，不允许直接打开符号链接目标。');
    }
    if (isSensitiveAppMetadataFile(resolved) || isSensitiveAppMetadataFile(canonical)) {
      throw new Error('出于安全限制，不允许定位或打开应用敏感元数据文件。');
    }
    if (!fs.existsSync(canonical)) {
      if (!this.isInsideKnownAppDirectory(canonical)) {
        throw new Error('目标目录不存在。');
      }
      fs.mkdirSync(canonical, { recursive: true });
      this.diskCache.invalidateWithAncestors(canonical, 2);
    }
    if (!fs.statSync(canonical).isDirectory()) {
      throw new Error('仅支持在文件管理器中直接打开文件夹。');
    }
    if (this.enforceStrictPathGrants && !this.isAllowedDirectoryToOpen(canonical)) {
      throw new Error('出于安全限制，仅允许打开应用目录或项目关联文件夹。');
    }
    if (!el?.shell) return;
    const openError = await el.shell.openPath(canonical);
    if (openError) {
      throw new Error(`无法在文件管理器中打开目录：${openError}`);
    }
  }
}

export function getPlatformFileManagerName(): string {
  return fileManagerLabel(process.platform);
}
