import type {
  AnalysisCostEstimate,
  AnalysisVisionDetail,
  BailianRegion,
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
  EffectsLayer,
  EffectsLayerOverride,
  EffectsLayerScope,
  EffectsMaskStyle,
  EffectsMode,
  EffectsOverlayVideoItem,
  EffectsRegionFissionOptions,
  EffectsRegionPreset,
  EffectsSFXSlot,
  EffectsSoundPack,
  EffectsSubtitleConfig,
  EffectsTagDefaultPreset,
  EffectsTagGroup,
  EffectsTemplateConfig,
  EffectsTextStyleSpec,
  EffectsTimingMode,
  EffectsVideoOverlaySettings,
  EffectsWalletBadgeStyle,
  ExportRecord,
  ExportResolution,
  ExportReviewStatus,
  ImportConflictSession,
  JobProgressEvent,
  LocalMediaFile,
  MediaAssetThumbMeta,
  MediaImportFileOperation,
  MediaLibrarySection,
  MontageCandidate,
  Project,
  SecretsAvailability,
  StitchAspectFitMode,
  StitchGenerationMode,
  StitchNamingMode,
  StitchPoolCategory,
  StitchResolvedSlice,
  StitchStructureTemplate,
  StitchTemplateSlotSpec,
  StorageCacheSummary,
  StudioStateSnapshot,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleWorkMode,
  TemplateBundleExportOptions,
  TemplateBundleExportResult,
  TemplateBundleImportOptions,
  TemplateBundleImportResult,
  TemplateBundleInspectReport,
  VideoFilmstripInfo,
  VoiceSettings,
  WhisperModel
} from './types';

export interface DetailedAudioWaveform {
  peaks: number[];
  samplesPerSecond: number;
  duration: number;
}

export interface DramaCutAPI {
  getState: () => Promise<StudioStateSnapshot>;
  getThumbnailDataURL: (sourceID: string, second: number) => Promise<string | null>;
  getMediaAssetThumbMeta: (filePath: string) => Promise<MediaAssetThumbMeta | null>;
  getMediaAssetThumbMetaBatch: (filePaths: string[]) => Promise<Record<string, MediaAssetThumbMeta>>;
  getTimelineWaveform: (filePath: string, bucketCount?: number) => Promise<number[]>;
  getDetailedWaveform: (
    filePath: string,
    audioStreamIndex?: number | null,
    samplesPerSecond?: number
  ) => Promise<DetailedAudioWaveform | null>;
  getVideoFilmstrip: (
    filePath: string,
    frameCount?: number
  ) => Promise<VideoFilmstripInfo | null>;
  getLocalImageDimensions: (filePath: string) => Promise<{ width: number; height: number } | null>;
  probeAudioDuration: (filePath: string) => Promise<number>;
  resolvePlayableOverlayProxy: (filePath: string, hasAlphaHint?: boolean) => Promise<string>;
  getEffectsSFXURLs: (config: EffectsTemplateConfig) => Promise<Record<EffectsSFXSlot, string>>;
  auditionEffectsSFX: (slot: EffectsSFXSlot, config: EffectsTemplateConfig) => Promise<string>;
  getActiveSoundSpans: (
    filePath: string,
    audioTrackOrdinal: number,
    start: number,
    duration: number
  ) => Promise<Array<{ start: number; end: number }>>;
  renderCompatibleStitchPreview: (
    slices: StitchResolvedSlice[],
    aspectFit: StitchAspectFitMode,
    resolution: ExportResolution
  ) => Promise<string>;
  renderCompatibleTimelinePreview: (clips: Clip[], resolution: ExportResolution) => Promise<string>;

  // Native File Dialogs & OS integration
  pickFilesOrFolders: (options: {
    title?: string;
    multiple?: boolean;
    directories?: boolean;
    filters?: Array<{ name: string; extensions: string[] }>;
  }) => Promise<string[]>;
  pickSavePath: (defaultFilename: string, folderPath?: string) => Promise<string | null>;
  openInFileManager: (targetPath: string, reveal?: boolean) => Promise<void>;

  // Project Lifecycle & Undo/Redo
  selectProject: (index: number) => Promise<StudioStateSnapshot>;
  selectProjectByID: (id: string) => Promise<StudioStateSnapshot>;
  createProject: (name: string) => Promise<StudioStateSnapshot>;
  renameProject: (
    id: string,
    name: string,
    options?: { renameExportFolder?: boolean }
  ) => Promise<StudioStateSnapshot>;
  deleteProject: (id: string) => Promise<StudioStateSnapshot>;
  retryProject: (id: string) => Promise<StudioStateSnapshot>;
  updateProjectMeta: (
    projectID: string,
    patch: { pinned?: boolean; archived?: boolean }
  ) => Promise<StudioStateSnapshot>;
  removeExportRecord: (projectID: string, exportID: string) => Promise<StudioStateSnapshot>;
  removeExportRecords: (projectID: string, exportIDs: string[]) => Promise<StudioStateSnapshot>;
  setExportRecordsReviewStatus: (
    projectID: string,
    exportIDs: string[],
    reviewStatus: ExportReviewStatus
  ) => Promise<StudioStateSnapshot>;
  cleanMissingExportRecords: (projectID: string) => Promise<StudioStateSnapshot>;

  // Montage Workbench
  addSources: (paths: string[]) => Promise<StudioStateSnapshot>;
  resolveImportConflicts: (session: ImportConflictSession) => Promise<StudioStateSnapshot>;
  cancelImportConflicts: () => Promise<StudioStateSnapshot>;
  updateSource: (
    sourceID: string,
    patch: Partial<{ episode: number; audio: number | null; forcedLanguage: string }>,
    invalidate?: boolean
  ) => Promise<StudioStateSnapshot>;
  relocateSource: (sourceID: string) => Promise<StudioStateSnapshot>;
  removeSource: (sourceID: string) => Promise<StudioStateSnapshot>;
  removeSources: (sourceIDs: string[]) => Promise<StudioStateSnapshot>;
  redetectEpisodes: () => Promise<StudioStateSnapshot>;
  updateProject: (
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
  ) => Promise<StudioStateSnapshot>;
  refreshLocalCandidates: (params: {
    checkedIDs: string[];
    incrementSeed: boolean;
    newTarget?: number;
    newScope?: CandidateScopeMode;
    newCutStyle?: CutStyle;
  }) => Promise<StudioStateSnapshot>;
  applyCandidate: (candidateID: string) => Promise<StudioStateSnapshot>;
  appendClipsToTimeline: (clips: Clip[], actionLabel: string) => Promise<StudioStateSnapshot>;
  replaceTimelineClip: (targetClipID: string, clip: Clip) => Promise<StudioStateSnapshot>;
  setTimelineClips: (clips: Clip[], actionLabel: string) => Promise<StudioStateSnapshot>;
  recordReorderSnapshot: (previousClips: Clip[]) => Promise<StudioStateSnapshot>;
  saveTimelineVersion: () => Promise<StudioStateSnapshot>;
  restoreTimelineVersion: (versionID: string) => Promise<StudioStateSnapshot>;
  undoTimeline: () => Promise<StudioStateSnapshot>;
  redoTimeline: () => Promise<StudioStateSnapshot>;

  // AI Tasks & Queue
  estimateAnalysis: (
    sourceIDs: string[],
    includeAnalyzed: boolean,
    keepTranscript: boolean,
    options?: {
      visionDetail?: AnalysisVisionDetail;
      focusStyle?: DramaFocusStyle;
      customFocusPrompt?: string;
      storyContext?: string;
    }
  ) => Promise<AnalysisCostEstimate>;
  saveAnalysisPromptPreset: (preset: {
    name: string;
    focusStyle: DramaFocusStyle;
    storyContext?: string;
    customFocusPrompt: string;
  }) => Promise<StudioStateSnapshot>;
  deleteAnalysisPromptPreset: (presetID: string) => Promise<StudioStateSnapshot>;
  polishAnalysisFocusPrompt: (params: {
    focusStyle: DramaFocusStyle;
    draft: string;
    storyContext?: string;
  }) => Promise<{ polished: string; usedAI: boolean; cost: number }>;
  enqueueAnalyze: (params: {
    checkedIDs: string[];
    includeAnalyzed: boolean;
    keepTranscript: boolean;
  }) => Promise<StudioStateSnapshot>;
  reanalyzeSingle: (sourceID: string, keepTranscript: boolean) => Promise<StudioStateSnapshot>;
  translateEpisode: (sourceID: string, targetCode: string, targetLabel: string) => Promise<StudioStateSnapshot>;
  translateAllTranscribed: (targetCode: string, targetLabel: string) => Promise<StudioStateSnapshot>;
  requestAIMontageDirection: (checkedIDs: string[]) => Promise<StudioStateSnapshot>;
  cancelJob: (jobID: string) => Promise<StudioStateSnapshot>;
  exportSingle: (customDestination?: string | null) => Promise<StudioStateSnapshot>;
  enqueueBatchExport: (
    candidateIDs: string[],
    resolution: ExportResolution,
    options?: { customParentDir?: string | null; batchName?: string | null }
  ) => Promise<StudioStateSnapshot>;
  sendMontageToEffects: () => Promise<StudioStateSnapshot>;
  sendExportRecordToEffects: (record: ExportRecord, projectID: string) => Promise<StudioStateSnapshot>;
  sendExportRecordsToEffects: (records: ExportRecord[], projectID: string) => Promise<StudioStateSnapshot>;
  sendExportRecordsToStitch: (
    records: ExportRecord[],
    projectID: string,
    slotID?: string | null
  ) => Promise<StudioStateSnapshot>;

  // Stitch Workbench
  applyStitchTemplate: (
    template: StitchStructureTemplate,
    preserveMatchingItems?: boolean
  ) => Promise<StudioStateSnapshot>;
  saveCustomStitchTemplate: (params: {
    id?: string | null;
    name: string;
    description?: string;
    slots: StitchTemplateSlotSpec[];
    applyAfterSave?: boolean;
    preserveMatchingItems?: boolean;
  }) => Promise<StudioStateSnapshot>;
  applyCustomStitchTemplate: (
    templateID: string,
    preserveMatchingItems?: boolean
  ) => Promise<StudioStateSnapshot>;
  duplicateCustomStitchTemplate: (templateID: string) => Promise<StudioStateSnapshot>;
  deleteCustomStitchTemplate: (templateID: string) => Promise<StudioStateSnapshot>;
  addStitchSlot: (
    name: string,
    requirement?: string,
    recommendedPoolCategory?: StitchPoolCategory
  ) => Promise<StudioStateSnapshot>;
  renameStitchSlot: (slotID: string, name: string) => Promise<StudioStateSnapshot>;
  updateStitchSlotMeta: (
    slotID: string,
    patch: {
      name?: string;
      requirement?: string;
      recommendedPoolCategory?: StitchPoolCategory | null;
    }
  ) => Promise<StudioStateSnapshot>;
  clearStitchSlotItems: (slotID: string) => Promise<StudioStateSnapshot>;
  moveStitchSlot: (slotID: string, delta: -1 | 1) => Promise<StudioStateSnapshot>;
  removeStitchSlot: (slotID: string) => Promise<StudioStateSnapshot>;
  importPathsToStitchSlot: (paths: string[], slotID: string) => Promise<StudioStateSnapshot>;
  importMediaFilesToStitchSlot: (files: LocalMediaFile[], slotID: string) => Promise<StudioStateSnapshot>;
  importExportsToStitchSlot: (records: ExportRecord[], slotID: string) => Promise<StudioStateSnapshot>;
  addMontageCandidatesToStitchSlot: (
    candidates: Array<{ title: string; clips: Clip[] }>,
    slotID: string
  ) => Promise<StudioStateSnapshot>;
  toggleStitchItemEnabled: (slotID: string, itemID: string) => Promise<StudioStateSnapshot>;
  toggleStitchItemMuted: (slotID: string, itemID: string) => Promise<StudioStateSnapshot>;
  updateStitchItemTrim: (slotID: string, itemID: string, trimStart: number, trimEnd: number) => Promise<StudioStateSnapshot>;
  removeStitchItem: (slotID: string, itemID: string) => Promise<StudioStateSnapshot>;
  updateStitchSettings: (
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
    regenerate?: boolean
  ) => Promise<StudioStateSnapshot>;
  regenerateStitchCombinations: () => Promise<StudioStateSnapshot>;
  toggleStitchComboSelected: (comboID: string) => Promise<StudioStateSnapshot>;
  selectAllStitchCombos: (selected: boolean) => Promise<StudioStateSnapshot>;
  removeStitchCombo: (comboID: string) => Promise<StudioStateSnapshot>;
  saveStitchItemToPool: (
    slotID: string,
    itemID: string,
    name: string,
    category: StitchPoolCategory,
    note: string
  ) => Promise<StudioStateSnapshot>;
  importPathsToSharedPool: (
    paths: string[],
    category: StitchPoolCategory,
    note: string
  ) => Promise<StudioStateSnapshot>;
  insertSharedPoolItemToSlot: (presetID: string, slotID: string) => Promise<StudioStateSnapshot>;
  insertSharedPoolItemsToSlot: (presetIDs: string[], slotID: string) => Promise<StudioStateSnapshot>;
  removeSharedPoolItem: (presetID: string) => Promise<StudioStateSnapshot>;
  enqueueStitchBatchExport: (
    customParentDir?: string | null,
    batchName?: string | null
  ) => Promise<StudioStateSnapshot>;
  undoStitch: () => Promise<StudioStateSnapshot>;
  redoStitch: () => Promise<StudioStateSnapshot>;

  // Effects Workbench
  setEffectsMode: (mode: EffectsMode) => Promise<StudioStateSnapshot>;
  importPathsToEffects: (paths: string[]) => Promise<StudioStateSnapshot>;
  importExportsToEffects: (records: ExportRecord[], switchModule: boolean) => Promise<StudioStateSnapshot>;
  selectEffectsItem: (itemID: string) => Promise<StudioStateSnapshot>;
  toggleEffectsBatchSelection: (itemID: string) => Promise<StudioStateSnapshot>;
  setAllEffectsBatchSelection: (selected: boolean) => Promise<StudioStateSnapshot>;
  removeEffectsItem: (itemID: string) => Promise<StudioStateSnapshot>;
  importPathsToEffectsOverlay: (paths: string[]) => Promise<StudioStateSnapshot>;
  importMediaFilesToEffectsOverlay: (
    files: LocalMediaFile[],
    switchToEffects: boolean
  ) => Promise<StudioStateSnapshot>;
  selectEffectsOverlayItem: (overlayID: string) => Promise<StudioStateSnapshot>;
  toggleEffectsOverlayBatchSelection: (overlayID: string) => Promise<StudioStateSnapshot>;
  setAllEffectsOverlayBatchSelection: (selected: boolean) => Promise<StudioStateSnapshot>;
  removeEffectsOverlayItem: (overlayID: string) => Promise<StudioStateSnapshot>;
  updateSelectedOverlayTrim: (start: number, end: number) => Promise<StudioStateSnapshot>;
  updateEffectsOverlaySettings: (patch: Partial<EffectsVideoOverlaySettings>) => Promise<StudioStateSnapshot>;
  resetEffectsOverlayTransform: () => Promise<StudioStateSnapshot>;
  updateEffectsConfig: (config: EffectsTemplateConfig) => Promise<StudioStateSnapshot>;
  selectEffectsRegion: (preset: EffectsRegionPreset) => Promise<StudioStateSnapshot>;
  setEffectsCustomIconFromPath: (filePath: string) => Promise<StudioStateSnapshot>;
  clearEffectsCustomIcon: () => Promise<StudioStateSnapshot>;
  setEffectsCustomSFXFromPath: (slot: EffectsSFXSlot, filePath: string) => Promise<StudioStateSnapshot>;
  resetEffectsCustomSFX: (slot: EffectsSFXSlot) => Promise<StudioStateSnapshot>;
  regenerateEffectsEvents: () => Promise<StudioStateSnapshot>;
  insertEffectsEventAtTime: (kind: EffectsEventKind, timestamp: number) => Promise<StudioStateSnapshot>;
  toggleEffectsEventEnabled: (eventID: string) => Promise<StudioStateSnapshot>;
  nudgeEffectsEvent: (eventID: string, deltaSeconds: number) => Promise<StudioStateSnapshot>;
  updateEffectsEventAmount: (eventID: string, amount: number) => Promise<StudioStateSnapshot>;
  deleteEffectsEvent: (eventID: string) => Promise<StudioStateSnapshot>;
  saveEffectsUserPreset: (name: string) => Promise<StudioStateSnapshot>;
  applyEffectsUserPreset: (presetID: string) => Promise<StudioStateSnapshot>;
  deleteEffectsUserPreset: (presetID: string) => Promise<StudioStateSnapshot>;

  // Effects 2.0 Multi-Layer, Tags, Mask & Timeline Cuts
  addEffectsLayerFromMediaFile: (
    file: LocalMediaFile,
    startTime?: number,
    placement?: {
      x?: number;
      y?: number;
      anchor?: EffectsAnchorPreset;
      timingMode?: EffectsTimingMode;
    }
  ) => Promise<StudioStateSnapshot>;
  addEffectsLayerFromLocalPaths: (
    paths: string[],
    startTime?: number
  ) => Promise<StudioStateSnapshot>;
  addEffectsBuiltinLayer: (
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
  ) => Promise<StudioStateSnapshot>;
  selectEffectsLayer: (layerID: string | null) => Promise<StudioStateSnapshot>;
  updateEffectsLayer: (
    layerID: string,
    patch: Partial<EffectsLayer>
  ) => Promise<StudioStateSnapshot>;
  updateEffectsLayerForVideo: (
    itemID: string,
    layerID: string,
    patch: EffectsLayerOverride
  ) => Promise<StudioStateSnapshot>;
  resetEffectsVideoOverrides: (itemID: string) => Promise<StudioStateSnapshot>;
  reorderEffectsLayerZ: (
    layerID: string,
    direction: 'up' | 'down'
  ) => Promise<StudioStateSnapshot>;
  moveEffectsLayersToTrackSlot: (
    layerIDs: string[],
    insertIndex: number,
    options?: {
      timingUpdates?: Array<{ layerID: string; patch: EffectsLayerOverride }>;
      videoItemID?: string | null;
      moveWholeTrack?: boolean;
    }
  ) => Promise<StudioStateSnapshot>;
  pasteEffectsLayer: (
    sourceLayer: EffectsLayer,
    options?: {
      pasteAtTime?: number | null;
      keepOriginalTiming?: boolean;
      scope?: EffectsLayerScope;
      placement?: 'sameTrack' | 'newTrack';
    }
  ) => Promise<StudioStateSnapshot>;
  duplicateEffectsLayer: (
    layerID: string,
    options?: { newTrack?: boolean }
  ) => Promise<StudioStateSnapshot>;
  splitEffectsLayerAt: (layerID: string, timelineTime: number) => Promise<StudioStateSnapshot>;
  deleteEffectsLayer: (layerID: string) => Promise<StudioStateSnapshot>;
  batchUpdateEffectsLayers: (
    updates: Array<{ layerID: string; patch: EffectsLayerOverride }>,
    videoItemID?: string | null,
    actionLabel?: string
  ) => Promise<StudioStateSnapshot>;
  batchDeleteEffectsLayers: (layerIDs: string[]) => Promise<StudioStateSnapshot>;
  updateEffectsTrack: (
    trackID: string,
    patch: { visible?: boolean; locked?: boolean }
  ) => Promise<StudioStateSnapshot>;
  deleteEffectsTrack: (trackID: string) => Promise<StudioStateSnapshot>;
  detachEffectsLayerToNewTrack: (layerID: string) => Promise<StudioStateSnapshot>;
  updateEffectsV2Settings: (
    patch: Partial<{
      originalVolume: number;
      smartDucking: boolean;
      duckingFloorRatio: number;
      resolution: ExportResolution;
      aspectFit: StitchAspectFitMode;
    }>
  ) => Promise<StudioStateSnapshot>;
  splitEffectsVideoAt: (itemID: string, timelineTime: number) => Promise<StudioStateSnapshot>;
  deleteEffectsVideoSegment: (
    itemID: string,
    segmentIndex: number,
    rippleSync?: boolean
  ) => Promise<StudioStateSnapshot>;
  toggleEffectsVideoSegmentMute: (
    itemID: string,
    segmentIndex: number
  ) => Promise<StudioStateSnapshot>;
  trimEffectsVideoSegment: (
    itemID: string,
    segmentIndex: number,
    start: number,
    end: number,
    rippleSync?: boolean
  ) => Promise<StudioStateSnapshot>;
  setEffectsVideoSegmentSpeed: (
    itemID: string,
    segmentIndex: number,
    playbackRate: number,
    rippleSync?: boolean
  ) => Promise<StudioStateSnapshot>;
  resetEffectsVideoCuts: (itemID: string) => Promise<StudioStateSnapshot>;
  addEffectsMarker: (
    itemID: string,
    options: { time: number; label?: string; color?: string }
  ) => Promise<StudioStateSnapshot>;
  updateEffectsMarker: (
    itemID: string,
    markerID: string,
    patch: { time?: number; label?: string; color?: string }
  ) => Promise<StudioStateSnapshot>;
  deleteEffectsMarker: (itemID: string, markerID: string) => Promise<StudioStateSnapshot>;
  updateEffectsSubtitleConfig: (
    patch: Partial<EffectsSubtitleConfig>
  ) => Promise<StudioStateSnapshot>;
  setEffectsSubtitleWorkMode: (
    itemID: string,
    mode: SubtitleWorkMode,
    applyToExisting?: boolean
  ) => Promise<StudioStateSnapshot>;
  addEffectsSubtitleCue: (
    itemID: string,
    options?: {
      start?: number;
      end?: number;
      text?: string;
      translation?: string;
      coverOriginal?: boolean;
      enabled?: boolean;
    }
  ) => Promise<{ snapshot: StudioStateSnapshot; createdCueID: string | null }>;
  updateEffectsSubtitleCue: (
    itemID: string,
    cueID: string,
    patch: Partial<SubtitleCue>
  ) => Promise<StudioStateSnapshot>;
  deleteEffectsSubtitleCue: (
    itemID: string,
    cueID: string
  ) => Promise<StudioStateSnapshot>;
  splitEffectsSubtitleCueAt: (
    itemID: string,
    cueID: string,
    splitTime: number
  ) => Promise<StudioStateSnapshot>;
  clearEffectsSubtitleCues: (itemID: string) => Promise<StudioStateSnapshot>;
  importSRTToEffectsVideo: (
    itemID: string,
    srtPath: string,
    workMode?: SubtitleWorkMode
  ) => Promise<StudioStateSnapshot>;
  exportEffectsVideoSRT: (
    itemID: string,
    destinationPath: string,
    displayMode?: SubtitleDisplayMode,
    onlyEnabled?: boolean
  ) => Promise<StudioStateSnapshot>;
  enqueueTranscribeEffectsSubtitles: (
    itemID: string,
    workMode?: SubtitleWorkMode
  ) => Promise<StudioStateSnapshot>;
  setEffectsPoolAssetTags: (
    assetKey: string,
    tags: string[]
  ) => Promise<StudioStateSnapshot>;
  batchUpdateEffectsAssetTags: (params: {
    assetKeys: string[];
    addTags?: string[];
    removeTags?: string[];
  }) => Promise<StudioStateSnapshot>;
  createEffectsTag: (params: {
    name: string;
    group?: EffectsTagGroup;
    color?: string;
  }) => Promise<StudioStateSnapshot>;
  updateEffectsTag: (
    tagId: string,
    patch: { name?: string; group?: EffectsTagGroup; color?: string }
  ) => Promise<StudioStateSnapshot>;
  deleteEffectsTag: (tagId: string) => Promise<StudioStateSnapshot>;
  resetBuiltinEffectsTags: () => Promise<StudioStateSnapshot>;
  toggleEffectsPoolAssetVerified: (assetKey: string) => Promise<StudioStateSnapshot>;
  updateEffectsTagDefaultPreset: (
    tag: string,
    preset: EffectsTagDefaultPreset
  ) => Promise<StudioStateSnapshot>;
  saveEffectsMultiLayerTemplate: (name: string) => Promise<StudioStateSnapshot>;
  applyEffectsMultiLayerTemplate: (templateID: string) => Promise<StudioStateSnapshot>;
  deleteEffectsMultiLayerTemplate: (templateID: string) => Promise<StudioStateSnapshot>;
  exportTemplateBundle: (
    options: TemplateBundleExportOptions
  ) => Promise<{ snapshot: StudioStateSnapshot; result: TemplateBundleExportResult }>;
  inspectTemplateBundle: (zipPath: string) => Promise<TemplateBundleInspectReport>;
  importTemplateBundle: (
    options: TemplateBundleImportOptions
  ) => Promise<{ snapshot: StudioStateSnapshot; result: TemplateBundleImportResult }>;
  refreshEffectsFonts: () => Promise<StudioStateSnapshot>;
  importEffectsFonts: (paths: string[]) => Promise<{
    snapshot: StudioStateSnapshot;
    importedCount: number;
    duplicateCount: number;
    unsupportedFiles: Array<{ name: string; ext: string }>;
    importedFontIds: string[];
  }>;
  renameEffectsFont: (fontId: string, newName: string) => Promise<StudioStateSnapshot>;
  trashEffectsFont: (fontId: string) => Promise<StudioStateSnapshot>;
  openEffectsFontsFolder: () => Promise<StudioStateSnapshot>;
  saveEffectsTextStylePreset: (
    name: string,
    style: EffectsTextStyleSpec
  ) => Promise<StudioStateSnapshot>;
  deleteEffectsTextStylePreset: (presetID: string) => Promise<StudioStateSnapshot>;
  importStitchComboToEffects: (comboID: string) => Promise<StudioStateSnapshot>;
  exportEffectsV2Single: (options?: {
    customDestination?: string | null;
    autoSendToStitchSlotID?: string | null;
    dedupProfile?: DedupProfile;
  }) => Promise<StudioStateSnapshot>;
  enqueueEffectsV2Batch: (options: {
    itemIDs: string[];
    autoSendToStitchSlotID?: string | null;
    templateIDs?: string[];
    tagRotationByLayerID?: Record<string, string>;
    customParentDir?: string | null;
    batchName?: string | null;
    dedupProfile?: DedupProfile;
    regionFission?: EffectsRegionFissionOptions | null;
  }) => Promise<StudioStateSnapshot>;
  undoEffects: () => Promise<StudioStateSnapshot>;
  redoEffects: () => Promise<StudioStateSnapshot>;

  // Unified Media Library
  refreshMediaLibrary: (ensureIfExists?: boolean) => Promise<StudioStateSnapshot>;
  initializeMediaLibraryRoot: () => Promise<StudioStateSnapshot>;
  setMediaImportOperation: (op: MediaImportFileOperation) => Promise<StudioStateSnapshot>;
  createMediaCategory: (
    section: MediaLibrarySection,
    name: string,
    parentRelPath: string
  ) => Promise<{ snapshot: StudioStateSnapshot; createdRelPath: string }>;
  renameMediaCategory: (
    section: MediaLibrarySection,
    relPath: string,
    newName: string
  ) => Promise<{ snapshot: StudioStateSnapshot; renamedRelPath: string }>;
  trashMediaCategory: (section: MediaLibrarySection, relPath: string) => Promise<StudioStateSnapshot>;
  ingestPathsToMediaLibrary: (
    paths: string[],
    section: MediaLibrarySection,
    targetRelPath: string
  ) => Promise<{ snapshot: StudioStateSnapshot; importedCount: number; skippedCount: number }>;
  moveMediaLibraryFiles: (
    filePaths: string[],
    section: MediaLibrarySection,
    targetRelPath: string
  ) => Promise<StudioStateSnapshot>;
  renameMediaLibraryFile: (
    filePath: string,
    newName: string
  ) => Promise<{ snapshot: StudioStateSnapshot; newPath: string }>;
  trashMediaLibraryFiles: (filePaths: string[]) => Promise<StudioStateSnapshot>;
  createProjectFromMediaLibrary: (name: string, filePaths: string[]) => Promise<StudioStateSnapshot>;

  // Settings, Secrets, Whisper & Messages
  updateDisplaySettings: (next: DisplaySettings) => Promise<StudioStateSnapshot>;
  toggleQuickAppearance: () => Promise<StudioStateSnapshot>;
  selectMediaLibraryFolder: () => Promise<StudioStateSnapshot>;
  selectExportFolder: () => Promise<StudioStateSnapshot>;
  getStorageCacheSummary: () => Promise<StorageCacheSummary>;
  clearStorageCache: (categories?: CacheCategoryKey[]) => Promise<CacheCleanupResult>;
  getSecretsAvailability: () => Promise<SecretsAvailability>;
  saveAPISettings: (params: {
    settings: VoiceSettings;
    groqKey: string;
    openAIKey: string;
    magpieKey: string;
    bailianKey: string;
  }) => Promise<StudioStateSnapshot>;
  clearMagpieKey: () => Promise<SecretsAvailability>;
  fetchOpenAIModels: (baseURL: string, typedKey: string) => Promise<string[]>;
  fetchMagpieModels: (baseURL: string, mode: VoiceSettings['magpie']['mode'], typedKey: string) => Promise<string[]>;
  testConnections: (params: {
    settings: VoiceSettings;
    groqKey: string;
    openAIKey: string;
    magpieKey: string;
    bailianKey: string;
  }) => Promise<ConnectionTestReport>;
  startWhisperDownload: (model: WhisperModel) => Promise<StudioStateSnapshot>;
  cancelWhisperDownload: () => Promise<StudioStateSnapshot>;
  removeWhisperModel: (model: WhisperModel) => Promise<StudioStateSnapshot>;
  clearIssue: () => Promise<StudioStateSnapshot>;
  setStatusMessage: (msg: string) => Promise<StudioStateSnapshot>;
  openStorageFolder?: () => Promise<void>;
  resetCorruptLibrary?: () => Promise<StudioStateSnapshot>;

  // Events & Dropped File Utility
  initialTheme?: 'dark' | 'light';
  execNativeEditCommand?: (cmd: 'undo' | 'redo') => void;
  updateEffectsPoolAssetMeta?: (
    assetKey: string,
    patch: { tags?: string[]; verified?: boolean }
  ) => Promise<StudioStateSnapshot>;
  getPathForDroppedFile: (file: File) => string;
  onStateUpdated: (listener: (state: StudioStateSnapshot) => void) => () => void;
  onJobProgress: (listener: (progress: JobProgressEvent) => void) => () => void;
  onMenuCommand: (listener: (command: 'open-settings' | 'undo' | 'redo') => void) => () => void;
  onNativeThemeUpdated?: (listener: (systemIsDark: boolean) => void) => () => void;
  onRenderEffectsLayerPNGRequest: (
    listener: (req: {
      requestId: string;
      width: number;
      height: number;
      layer: EffectsLayer;
    }) => void
  ) => () => void;
  sendRenderedEffectsLayerPNG: (requestId: string, pngBytes: Uint8Array | null) => void;
  onRenderEffectsSubtitlePNGRequest: (
    listener: (req: {
      requestId: string;
      width: number;
      height: number;
      cue: SubtitleCue;
      config: EffectsSubtitleConfig;
      cropBand?: { y: number; height: number };
    }) => void
  ) => () => void;
  sendRenderedEffectsSubtitlePNG: (requestId: string, pngBytes: Uint8Array | null) => void;
  onCancelOffscreenRender?: (listener: (requestId: string) => void) => () => void;
  sendOffscreenRenderHeartbeat?: (requestId: string) => void;
  reportRendererError: (payload: {
    source: string;
    message: string;
    stack?: string;
    componentStack?: string;
  }) => void;
}
