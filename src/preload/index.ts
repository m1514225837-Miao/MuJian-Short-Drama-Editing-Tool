import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DramaCutAPI } from '../shared/ipc';

// Synchronously detect initial theme passed by main process to eliminate cold-start dark flash in light mode (BUG-078)
const initialThemeArg = process.argv.find((a) => a.startsWith('--dramacut-initial-theme='));
const initialTheme: 'dark' | 'light' =
  initialThemeArg === '--dramacut-initial-theme=light' ? 'light' : 'dark';
try {
  const g = globalThis as unknown as {
    document?: { documentElement?: { dataset?: Record<string, string> } };
  };
  if (g.document?.documentElement?.dataset) {
    g.document.documentElement.dataset.theme = initialTheme;
  }
} catch {
  // ignore in non-DOM test contexts
}

const api: DramaCutAPI = {
  initialTheme,
  execNativeEditCommand: (cmd) => ipcRenderer.send('studio:execNativeEditCommand', cmd),
  updateEffectsPoolAssetMeta: (assetKey, patch) =>
    ipcRenderer.invoke('studio:updateEffectsPoolAssetMeta', assetKey, patch),
  getState: () => ipcRenderer.invoke('studio:getState'),
  getThumbnailDataURL: (sourceID, second) =>
    ipcRenderer.invoke('studio:getThumbnailDataURL', sourceID, second),
  getMediaAssetThumbMeta: (filePath) =>
    ipcRenderer.invoke('studio:getMediaAssetThumbMeta', filePath),
  getMediaAssetThumbMetaBatch: (filePaths) =>
    ipcRenderer.invoke('studio:getMediaAssetThumbMetaBatch', filePaths),
  getTimelineWaveform: (filePath, bucketCount) =>
    ipcRenderer.invoke('studio:getTimelineWaveform', filePath, bucketCount),
  getDetailedWaveform: (filePath, audioStreamIndex, samplesPerSecond) =>
    ipcRenderer.invoke('studio:getDetailedWaveform', filePath, audioStreamIndex, samplesPerSecond),
  getVideoFilmstrip: (filePath, frameCount) =>
    ipcRenderer.invoke('studio:getVideoFilmstrip', filePath, frameCount),
  getLocalImageDimensions: (filePath) =>
    ipcRenderer.invoke('studio:getLocalImageDimensions', filePath),
  probeAudioDuration: (filePath) => ipcRenderer.invoke('studio:probeAudioDuration', filePath),
  resolvePlayableOverlayProxy: (filePath, hasAlphaHint) =>
    ipcRenderer.invoke('studio:resolvePlayableOverlayProxy', filePath, hasAlphaHint),
  getEffectsSFXURLs: (config) => ipcRenderer.invoke('studio:getEffectsSFXURLs', config),
  auditionEffectsSFX: (slot, config) => ipcRenderer.invoke('studio:auditionEffectsSFX', slot, config),
  getActiveSoundSpans: (fp, ord, start, dur) =>
    ipcRenderer.invoke('studio:getActiveSoundSpans', fp, ord, start, dur),
  renderCompatibleStitchPreview: (slices, aspectFit, resolution) =>
    ipcRenderer.invoke('studio:renderCompatibleStitchPreview', slices, aspectFit, resolution),
  renderCompatibleTimelinePreview: (clips, resolution) =>
    ipcRenderer.invoke('studio:renderCompatibleTimelinePreview', clips, resolution),

  pickFilesOrFolders: (options) => ipcRenderer.invoke('studio:pickFilesOrFolders', options),
  pickSavePath: (defaultFilename, folderPath) =>
    ipcRenderer.invoke('studio:pickSavePath', defaultFilename, folderPath),
  openInFileManager: (targetPath, reveal) =>
    ipcRenderer.invoke('studio:openInFileManager', targetPath, reveal),

  selectProject: (index) => ipcRenderer.invoke('studio:selectProject', index),
  selectProjectByID: (id) => ipcRenderer.invoke('studio:selectProjectByID', id),
  createProject: (name) => ipcRenderer.invoke('studio:createProject', name),
  renameProject: (id, name, options) => ipcRenderer.invoke('studio:renameProject', id, name, options),
  deleteProject: (id) => ipcRenderer.invoke('studio:deleteProject', id),
  retryProject: (id) => ipcRenderer.invoke('studio:retryProject', id),
  updateProjectMeta: (pid, patch) => ipcRenderer.invoke('studio:updateProjectMeta', pid, patch),
  removeExportRecord: (pid, eid) => ipcRenderer.invoke('studio:removeExportRecord', pid, eid),
  removeExportRecords: (pid, eids) => ipcRenderer.invoke('studio:removeExportRecords', pid, eids),
  setExportRecordsReviewStatus: (pid, eids, status) =>
    ipcRenderer.invoke('studio:setExportRecordsReviewStatus', pid, eids, status),
  cleanMissingExportRecords: (pid) => ipcRenderer.invoke('studio:cleanMissingExportRecords', pid),

  addSources: (paths) => ipcRenderer.invoke('studio:addSources', paths),
  resolveImportConflicts: (session) => ipcRenderer.invoke('studio:resolveImportConflicts', session),
  cancelImportConflicts: () => ipcRenderer.invoke('studio:cancelImportConflicts'),
  updateSource: (sid, patch, inv) => ipcRenderer.invoke('studio:updateSource', sid, patch, inv),
  relocateSource: (sid) => ipcRenderer.invoke('studio:relocateSource', sid),
  removeSource: (sid) => ipcRenderer.invoke('studio:removeSource', sid),
  removeSources: (sids) => ipcRenderer.invoke('studio:removeSources', sids),
  redetectEpisodes: () => ipcRenderer.invoke('studio:redetectEpisodes'),
  updateProject: (patch) => ipcRenderer.invoke('studio:updateProject', patch),
  refreshLocalCandidates: (params) => ipcRenderer.invoke('studio:refreshLocalCandidates', params),
  applyCandidate: (cid) => ipcRenderer.invoke('studio:applyCandidate', cid),
  appendClipsToTimeline: (clips, label) =>
    ipcRenderer.invoke('studio:appendClipsToTimeline', clips, label),
  replaceTimelineClip: (tid, clip) => ipcRenderer.invoke('studio:replaceTimelineClip', tid, clip),
  setTimelineClips: (clips, label) => ipcRenderer.invoke('studio:setTimelineClips', clips, label),
  recordReorderSnapshot: (prev) => ipcRenderer.invoke('studio:recordReorderSnapshot', prev),
  saveTimelineVersion: () => ipcRenderer.invoke('studio:saveTimelineVersion'),
  restoreTimelineVersion: (vid) => ipcRenderer.invoke('studio:restoreTimelineVersion', vid),
  undoTimeline: () => ipcRenderer.invoke('studio:undoTimeline'),
  redoTimeline: () => ipcRenderer.invoke('studio:redoTimeline'),

  estimateAnalysis: (ids, inc, keep, options) =>
    ipcRenderer.invoke('studio:estimateAnalysis', ids, inc, keep, options),
  saveAnalysisPromptPreset: (preset) =>
    ipcRenderer.invoke('studio:saveAnalysisPromptPreset', preset),
  deleteAnalysisPromptPreset: (presetID) =>
    ipcRenderer.invoke('studio:deleteAnalysisPromptPreset', presetID),
  polishAnalysisFocusPrompt: (params) =>
    ipcRenderer.invoke('studio:polishAnalysisFocusPrompt', params),
  enqueueAnalyze: (params) => ipcRenderer.invoke('studio:enqueueAnalyze', params),
  reanalyzeSingle: (sid, keep) => ipcRenderer.invoke('studio:reanalyzeSingle', sid, keep),
  translateEpisode: (sid, code, label) =>
    ipcRenderer.invoke('studio:translateEpisode', sid, code, label),
  translateAllTranscribed: (code, label) =>
    ipcRenderer.invoke('studio:translateAllTranscribed', code, label),
  requestAIMontageDirection: (ids) => ipcRenderer.invoke('studio:requestAIMontageDirection', ids),
  cancelJob: (jid) => ipcRenderer.invoke('studio:cancelJob', jid),
  exportSingle: (dest) => ipcRenderer.invoke('studio:exportSingle', dest),
  enqueueBatchExport: (cids, res, opts) =>
    ipcRenderer.invoke('studio:enqueueBatchExport', cids, res, opts),
  sendMontageToEffects: () => ipcRenderer.invoke('studio:sendMontageToEffects'),
  sendExportRecordToEffects: (rec, pid) =>
    ipcRenderer.invoke('studio:sendExportRecordToEffects', rec, pid),
  sendExportRecordsToEffects: (recs, pid) =>
    ipcRenderer.invoke('studio:sendExportRecordsToEffects', recs, pid),
  sendExportRecordsToStitch: (recs, pid, slotID) =>
    ipcRenderer.invoke('studio:sendExportRecordsToStitch', recs, pid, slotID),

  applyStitchTemplate: (tpl, preserve) =>
    ipcRenderer.invoke('studio:applyStitchTemplate', tpl, preserve),
  saveCustomStitchTemplate: (params) =>
    ipcRenderer.invoke('studio:saveCustomStitchTemplate', params),
  applyCustomStitchTemplate: (tid, preserve) =>
    ipcRenderer.invoke('studio:applyCustomStitchTemplate', tid, preserve),
  duplicateCustomStitchTemplate: (tid) =>
    ipcRenderer.invoke('studio:duplicateCustomStitchTemplate', tid),
  deleteCustomStitchTemplate: (tid) =>
    ipcRenderer.invoke('studio:deleteCustomStitchTemplate', tid),
  addStitchSlot: (name, req, cat) =>
    ipcRenderer.invoke('studio:addStitchSlot', name, req, cat),
  renameStitchSlot: (sid, name) => ipcRenderer.invoke('studio:renameStitchSlot', sid, name),
  updateStitchSlotMeta: (sid, patch) =>
    ipcRenderer.invoke('studio:updateStitchSlotMeta', sid, patch),
  clearStitchSlotItems: (sid) => ipcRenderer.invoke('studio:clearStitchSlotItems', sid),
  moveStitchSlot: (sid, delta) => ipcRenderer.invoke('studio:moveStitchSlot', sid, delta),
  removeStitchSlot: (sid) => ipcRenderer.invoke('studio:removeStitchSlot', sid),
  importPathsToStitchSlot: (paths, sid) =>
    ipcRenderer.invoke('studio:importPathsToStitchSlot', paths, sid),
  importMediaFilesToStitchSlot: (files, sid) =>
    ipcRenderer.invoke('studio:importMediaFilesToStitchSlot', files, sid),
  importExportsToStitchSlot: (recs, sid) =>
    ipcRenderer.invoke('studio:importExportsToStitchSlot', recs, sid),
  addMontageCandidatesToStitchSlot: (cands, sid) =>
    ipcRenderer.invoke('studio:addMontageCandidatesToStitchSlot', cands, sid),
  toggleStitchItemEnabled: (sid, iid) =>
    ipcRenderer.invoke('studio:toggleStitchItemEnabled', sid, iid),
  toggleStitchItemMuted: (sid, iid) =>
    ipcRenderer.invoke('studio:toggleStitchItemMuted', sid, iid),
  updateStitchItemTrim: (sid, iid, s, e) =>
    ipcRenderer.invoke('studio:updateStitchItemTrim', sid, iid, s, e),
  removeStitchItem: (sid, iid) => ipcRenderer.invoke('studio:removeStitchItem', sid, iid),
  updateStitchSettings: (patch, reg) => ipcRenderer.invoke('studio:updateStitchSettings', patch, reg),
  regenerateStitchCombinations: () => ipcRenderer.invoke('studio:regenerateStitchCombinations'),
  toggleStitchComboSelected: (cid) => ipcRenderer.invoke('studio:toggleStitchComboSelected', cid),
  selectAllStitchCombos: (sel) => ipcRenderer.invoke('studio:selectAllStitchCombos', sel),
  removeStitchCombo: (cid) => ipcRenderer.invoke('studio:removeStitchCombo', cid),
  saveStitchItemToPool: (sid, iid, name, cat, note) =>
    ipcRenderer.invoke('studio:saveStitchItemToPool', sid, iid, name, cat, note),
  importPathsToSharedPool: (paths, cat, note) =>
    ipcRenderer.invoke('studio:importPathsToSharedPool', paths, cat, note),
  insertSharedPoolItemToSlot: (pid, sid) =>
    ipcRenderer.invoke('studio:insertSharedPoolItemToSlot', pid, sid),
  insertSharedPoolItemsToSlot: (pids, sid) =>
    ipcRenderer.invoke('studio:insertSharedPoolItemsToSlot', pids, sid),
  removeSharedPoolItem: (pid) => ipcRenderer.invoke('studio:removeSharedPoolItem', pid),
  enqueueStitchBatchExport: (dir, batchName) =>
    ipcRenderer.invoke('studio:enqueueStitchBatchExport', dir, batchName),
  undoStitch: () => ipcRenderer.invoke('studio:undoStitch'),
  redoStitch: () => ipcRenderer.invoke('studio:redoStitch'),

  setEffectsMode: (mode) => ipcRenderer.invoke('studio:setEffectsMode', mode),
  importPathsToEffects: (paths) => ipcRenderer.invoke('studio:importPathsToEffects', paths),
  importExportsToEffects: (recs, sw) => ipcRenderer.invoke('studio:importExportsToEffects', recs, sw),
  selectEffectsItem: (iid) => ipcRenderer.invoke('studio:selectEffectsItem', iid),
  toggleEffectsBatchSelection: (iid) =>
    ipcRenderer.invoke('studio:toggleEffectsBatchSelection', iid),
  setAllEffectsBatchSelection: (sel) =>
    ipcRenderer.invoke('studio:setAllEffectsBatchSelection', sel),
  removeEffectsItem: (iid) => ipcRenderer.invoke('studio:removeEffectsItem', iid),
  importPathsToEffectsOverlay: (paths) =>
    ipcRenderer.invoke('studio:importPathsToEffectsOverlay', paths),
  importMediaFilesToEffectsOverlay: (files, sw) =>
    ipcRenderer.invoke('studio:importMediaFilesToEffectsOverlay', files, sw),
  selectEffectsOverlayItem: (oid) => ipcRenderer.invoke('studio:selectEffectsOverlayItem', oid),
  toggleEffectsOverlayBatchSelection: (oid) =>
    ipcRenderer.invoke('studio:toggleEffectsOverlayBatchSelection', oid),
  setAllEffectsOverlayBatchSelection: (sel) =>
    ipcRenderer.invoke('studio:setAllEffectsOverlayBatchSelection', sel),
  removeEffectsOverlayItem: (oid) => ipcRenderer.invoke('studio:removeEffectsOverlayItem', oid),
  updateSelectedOverlayTrim: (s, e) => ipcRenderer.invoke('studio:updateSelectedOverlayTrim', s, e),
  updateEffectsOverlaySettings: (patch) =>
    ipcRenderer.invoke('studio:updateEffectsOverlaySettings', patch),
  resetEffectsOverlayTransform: () => ipcRenderer.invoke('studio:resetEffectsOverlayTransform'),
  updateEffectsConfig: (cfg) => ipcRenderer.invoke('studio:updateEffectsConfig', cfg),
  selectEffectsRegion: (preset) => ipcRenderer.invoke('studio:selectEffectsRegion', preset),
  setEffectsCustomIconFromPath: (fp) =>
    ipcRenderer.invoke('studio:setEffectsCustomIconFromPath', fp),
  clearEffectsCustomIcon: () => ipcRenderer.invoke('studio:clearEffectsCustomIcon'),
  setEffectsCustomSFXFromPath: (slot, fp) =>
    ipcRenderer.invoke('studio:setEffectsCustomSFXFromPath', slot, fp),
  resetEffectsCustomSFX: (slot) => ipcRenderer.invoke('studio:resetEffectsCustomSFX', slot),
  regenerateEffectsEvents: () => ipcRenderer.invoke('studio:regenerateEffectsEvents'),
  insertEffectsEventAtTime: (kind, ts) =>
    ipcRenderer.invoke('studio:insertEffectsEventAtTime', kind, ts),
  toggleEffectsEventEnabled: (eid) => ipcRenderer.invoke('studio:toggleEffectsEventEnabled', eid),
  nudgeEffectsEvent: (eid, d) => ipcRenderer.invoke('studio:nudgeEffectsEvent', eid, d),
  updateEffectsEventAmount: (eid, amt) =>
    ipcRenderer.invoke('studio:updateEffectsEventAmount', eid, amt),
  deleteEffectsEvent: (eid) => ipcRenderer.invoke('studio:deleteEffectsEvent', eid),
  saveEffectsUserPreset: (name) => ipcRenderer.invoke('studio:saveEffectsUserPreset', name),
  applyEffectsUserPreset: (pid) => ipcRenderer.invoke('studio:applyEffectsUserPreset', pid),
  deleteEffectsUserPreset: (pid) => ipcRenderer.invoke('studio:deleteEffectsUserPreset', pid),

  addEffectsLayerFromMediaFile: (file, startTime, placement) =>
    ipcRenderer.invoke('studio:addEffectsLayerFromMediaFile', file, startTime, placement),
  addEffectsLayerFromLocalPaths: (paths, startTime) =>
    ipcRenderer.invoke('studio:addEffectsLayerFromLocalPaths', paths, startTime),
  addEffectsBuiltinLayer: (kind, opts) =>
    ipcRenderer.invoke('studio:addEffectsBuiltinLayer', kind, opts),
  selectEffectsLayer: (lid) => ipcRenderer.invoke('studio:selectEffectsLayer', lid),
  updateEffectsLayer: (lid, patch) =>
    ipcRenderer.invoke('studio:updateEffectsLayer', lid, patch),
  updateEffectsLayerForVideo: (iid, lid, patch) =>
    ipcRenderer.invoke('studio:updateEffectsLayerForVideo', iid, lid, patch),
  resetEffectsVideoOverrides: (iid) =>
    ipcRenderer.invoke('studio:resetEffectsVideoOverrides', iid),
  reorderEffectsLayerZ: (lid, dir) =>
    ipcRenderer.invoke('studio:reorderEffectsLayerZ', lid, dir),
  moveEffectsLayersToTrackSlot: (lids, insertIndex, opts) =>
    ipcRenderer.invoke('studio:moveEffectsLayersToTrackSlot', lids, insertIndex, opts),
  pasteEffectsLayer: (sourceLayer, opts) =>
    ipcRenderer.invoke('studio:pasteEffectsLayer', sourceLayer, opts),
  duplicateEffectsLayer: (lid, opts) =>
    ipcRenderer.invoke('studio:duplicateEffectsLayer', lid, opts),
  splitEffectsLayerAt: (lid, t) => ipcRenderer.invoke('studio:splitEffectsLayerAt', lid, t),
  deleteEffectsLayer: (lid) => ipcRenderer.invoke('studio:deleteEffectsLayer', lid),
  batchUpdateEffectsLayers: (updates, vid, label) =>
    ipcRenderer.invoke('studio:batchUpdateEffectsLayers', updates, vid, label),
  batchDeleteEffectsLayers: (lids) =>
    ipcRenderer.invoke('studio:batchDeleteEffectsLayers', lids),
  updateEffectsTrack: (tid, patch) =>
    ipcRenderer.invoke('studio:updateEffectsTrack', tid, patch),
  deleteEffectsTrack: (tid) => ipcRenderer.invoke('studio:deleteEffectsTrack', tid),
  detachEffectsLayerToNewTrack: (lid) =>
    ipcRenderer.invoke('studio:detachEffectsLayerToNewTrack', lid),
  updateEffectsV2Settings: (patch) =>
    ipcRenderer.invoke('studio:updateEffectsV2Settings', patch),
  splitEffectsVideoAt: (iid, t) => ipcRenderer.invoke('studio:splitEffectsVideoAt', iid, t),
  deleteEffectsVideoSegment: (iid, idx, rippleSync) =>
    ipcRenderer.invoke('studio:deleteEffectsVideoSegment', iid, idx, rippleSync),
  toggleEffectsVideoSegmentMute: (iid, idx) =>
    ipcRenderer.invoke('studio:toggleEffectsVideoSegmentMute', iid, idx),
  trimEffectsVideoSegment: (iid, idx, start, end, rippleSync) =>
    ipcRenderer.invoke('studio:trimEffectsVideoSegment', iid, idx, start, end, rippleSync),
  setEffectsVideoSegmentSpeed: (iid, idx, rate, rippleSync) =>
    ipcRenderer.invoke('studio:setEffectsVideoSegmentSpeed', iid, idx, rate, rippleSync),
  resetEffectsVideoCuts: (iid) => ipcRenderer.invoke('studio:resetEffectsVideoCuts', iid),
  addEffectsMarker: (iid, opts) => ipcRenderer.invoke('studio:addEffectsMarker', iid, opts),
  updateEffectsMarker: (iid, mid, patch) =>
    ipcRenderer.invoke('studio:updateEffectsMarker', iid, mid, patch),
  deleteEffectsMarker: (iid, mid) => ipcRenderer.invoke('studio:deleteEffectsMarker', iid, mid),
  updateEffectsSubtitleConfig: (patch) =>
    ipcRenderer.invoke('studio:updateEffectsSubtitleConfig', patch),
  setEffectsSubtitleWorkMode: (iid, mode, apply) =>
    ipcRenderer.invoke('studio:setEffectsSubtitleWorkMode', iid, mode, apply),
  addEffectsSubtitleCue: (iid, opts) =>
    ipcRenderer.invoke('studio:addEffectsSubtitleCue', iid, opts),
  updateEffectsSubtitleCue: (iid, cid, patch) =>
    ipcRenderer.invoke('studio:updateEffectsSubtitleCue', iid, cid, patch),
  deleteEffectsSubtitleCue: (iid, cid) =>
    ipcRenderer.invoke('studio:deleteEffectsSubtitleCue', iid, cid),
  splitEffectsSubtitleCueAt: (iid, cid, t) =>
    ipcRenderer.invoke('studio:splitEffectsSubtitleCueAt', iid, cid, t),
  clearEffectsSubtitleCues: (iid) => ipcRenderer.invoke('studio:clearEffectsSubtitleCues', iid),
  importSRTToEffectsVideo: (iid, srtPath, mode) =>
    ipcRenderer.invoke('studio:importSRTToEffectsVideo', iid, srtPath, mode),
  exportEffectsVideoSRT: (iid, dest, dm, onlyEn) =>
    ipcRenderer.invoke('studio:exportEffectsVideoSRT', iid, dest, dm, onlyEn),
  enqueueTranscribeEffectsSubtitles: (iid, mode) =>
    ipcRenderer.invoke('studio:enqueueTranscribeEffectsSubtitles', iid, mode),
  setEffectsPoolAssetTags: (key, tags) =>
    ipcRenderer.invoke('studio:setEffectsPoolAssetTags', key, tags),
  batchUpdateEffectsAssetTags: (params) =>
    ipcRenderer.invoke('studio:batchUpdateEffectsAssetTags', params),
  createEffectsTag: (params) => ipcRenderer.invoke('studio:createEffectsTag', params),
  updateEffectsTag: (tagId, patch) =>
    ipcRenderer.invoke('studio:updateEffectsTag', tagId, patch),
  deleteEffectsTag: (tagId) => ipcRenderer.invoke('studio:deleteEffectsTag', tagId),
  resetBuiltinEffectsTags: () => ipcRenderer.invoke('studio:resetBuiltinEffectsTags'),
  toggleEffectsPoolAssetVerified: (key) =>
    ipcRenderer.invoke('studio:toggleEffectsPoolAssetVerified', key),
  updateEffectsTagDefaultPreset: (tag, preset) =>
    ipcRenderer.invoke('studio:updateEffectsTagDefaultPreset', tag, preset),
  saveEffectsMultiLayerTemplate: (name) =>
    ipcRenderer.invoke('studio:saveEffectsMultiLayerTemplate', name),
  applyEffectsMultiLayerTemplate: (tid) =>
    ipcRenderer.invoke('studio:applyEffectsMultiLayerTemplate', tid),
  deleteEffectsMultiLayerTemplate: (tid) =>
    ipcRenderer.invoke('studio:deleteEffectsMultiLayerTemplate', tid),
  exportTemplateBundle: (opts) => ipcRenderer.invoke('studio:exportTemplateBundle', opts),
  inspectTemplateBundle: (zipPath) => ipcRenderer.invoke('studio:inspectTemplateBundle', zipPath),
  importTemplateBundle: (opts) => ipcRenderer.invoke('studio:importTemplateBundle', opts),
  refreshEffectsFonts: () => ipcRenderer.invoke('studio:refreshEffectsFonts'),
  importEffectsFonts: (paths) => ipcRenderer.invoke('studio:importEffectsFonts', paths),
  renameEffectsFont: (fontId, newName) =>
    ipcRenderer.invoke('studio:renameEffectsFont', fontId, newName),
  trashEffectsFont: (fontId) => ipcRenderer.invoke('studio:trashEffectsFont', fontId),
  openEffectsFontsFolder: () => ipcRenderer.invoke('studio:openEffectsFontsFolder'),
  saveEffectsTextStylePreset: (name, style) =>
    ipcRenderer.invoke('studio:saveEffectsTextStylePreset', name, style),
  deleteEffectsTextStylePreset: (presetID) =>
    ipcRenderer.invoke('studio:deleteEffectsTextStylePreset', presetID),
  importStitchComboToEffects: (cid) =>
    ipcRenderer.invoke('studio:importStitchComboToEffects', cid),
  exportEffectsV2Single: (opts) =>
    ipcRenderer.invoke('studio:exportEffectsV2Single', opts),
  enqueueEffectsV2Batch: (opts) =>
    ipcRenderer.invoke('studio:enqueueEffectsV2Batch', opts),
  undoEffects: () => ipcRenderer.invoke('studio:undoEffects'),
  redoEffects: () => ipcRenderer.invoke('studio:redoEffects'),

  refreshMediaLibrary: (ens) => ipcRenderer.invoke('studio:refreshMediaLibrary', ens),
  initializeMediaLibraryRoot: () => ipcRenderer.invoke('studio:initializeMediaLibraryRoot'),
  setMediaImportOperation: (op) => ipcRenderer.invoke('studio:setMediaImportOperation', op),
  createMediaCategory: (sec, name, parent) =>
    ipcRenderer.invoke('studio:createMediaCategory', sec, name, parent),
  renameMediaCategory: (sec, rel, name) =>
    ipcRenderer.invoke('studio:renameMediaCategory', sec, rel, name),
  trashMediaCategory: (sec, rel) => ipcRenderer.invoke('studio:trashMediaCategory', sec, rel),
  ingestPathsToMediaLibrary: (paths, sec, target) =>
    ipcRenderer.invoke('studio:ingestPathsToMediaLibrary', paths, sec, target),
  moveMediaLibraryFiles: (fps, sec, target) =>
    ipcRenderer.invoke('studio:moveMediaLibraryFiles', fps, sec, target),
  renameMediaLibraryFile: (fp, name) =>
    ipcRenderer.invoke('studio:renameMediaLibraryFile', fp, name),
  trashMediaLibraryFiles: (fps) => ipcRenderer.invoke('studio:trashMediaLibraryFiles', fps),
  createProjectFromMediaLibrary: (name, fps) =>
    ipcRenderer.invoke('studio:createProjectFromMediaLibrary', name, fps),

  updateDisplaySettings: (next) => ipcRenderer.invoke('studio:updateDisplaySettings', next),
  toggleQuickAppearance: () => ipcRenderer.invoke('studio:toggleQuickAppearance'),
  selectMediaLibraryFolder: () => ipcRenderer.invoke('studio:selectMediaLibraryFolder'),
  selectExportFolder: () => ipcRenderer.invoke('studio:selectExportFolder'),
  getStorageCacheSummary: () => ipcRenderer.invoke('studio:getStorageCacheSummary'),
  clearStorageCache: (categories) => ipcRenderer.invoke('studio:clearStorageCache', categories),
  getSecretsAvailability: () => ipcRenderer.invoke('studio:getSecretsAvailability'),
  saveAPISettings: (params) => ipcRenderer.invoke('studio:saveAPISettings', params),
  clearMagpieKey: () => ipcRenderer.invoke('studio:clearMagpieKey'),
  fetchOpenAIModels: (base, key) => ipcRenderer.invoke('studio:fetchOpenAIModels', base, key),
  fetchMagpieModels: (base, mode, key) =>
    ipcRenderer.invoke('studio:fetchMagpieModels', base, mode, key),
  testConnections: (params) => ipcRenderer.invoke('studio:testConnections', params),
  startWhisperDownload: (m) => ipcRenderer.invoke('studio:startWhisperDownload', m),
  cancelWhisperDownload: () => ipcRenderer.invoke('studio:cancelWhisperDownload'),
  removeWhisperModel: (m) => ipcRenderer.invoke('studio:removeWhisperModel', m),
  clearIssue: () => ipcRenderer.invoke('studio:clearIssue'),
  setStatusMessage: (msg) => ipcRenderer.invoke('studio:setStatusMessage', msg),
  openStorageFolder: () => ipcRenderer.invoke('studio:openStorageFolder'),
  resetCorruptLibrary: () => ipcRenderer.invoke('studio:resetCorruptLibrary'),

  getPathForDroppedFile: (file) => {
    try {
      const filePath = webUtils.getPathForFile(file);
      if (filePath) {
        // Preload-only trust boundary: register user-dropped OS file/folder with main process
        ipcRenderer.sendSync('studio:authorizeDroppedPath', filePath);
      }
      return filePath;
    } catch {
      return '';
    }
  },
  onStateUpdated: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) =>
      listener(state);
    ipcRenderer.on('studio:stateUpdated', handler);
    return () => ipcRenderer.removeListener('studio:stateUpdated', handler);
  },
  onJobProgress: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) =>
      listener(progress);
    ipcRenderer.on('studio:jobProgress', handler);
    return () => ipcRenderer.removeListener('studio:jobProgress', handler);
  },
  onMenuCommand: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, cmd: 'open-settings' | 'undo' | 'redo') =>
      listener(cmd);
    ipcRenderer.on('menu:command', handler);
    return () => ipcRenderer.removeListener('menu:command', handler);
  },
  onNativeThemeUpdated: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, systemIsDark: boolean) => listener(systemIsDark);
    ipcRenderer.on('nativeTheme:updated', handler);
    return () => ipcRenderer.removeListener('nativeTheme:updated', handler);
  },
  onRenderEffectsLayerPNGRequest: (listener) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      req: Parameters<typeof listener>[0]
    ) => listener(req);
    ipcRenderer.on('effects:renderLayerPNG', handler);
    return () => ipcRenderer.removeListener('effects:renderLayerPNG', handler);
  },
  sendRenderedEffectsLayerPNG: (requestId, pngBytes) => {
    ipcRenderer.send('effects:renderedLayerPNG', requestId, pngBytes);
  },
  onRenderEffectsSubtitlePNGRequest: (listener) => {
    const handler = (
      _: Electron.IpcRendererEvent,
      req: Parameters<typeof listener>[0]
    ) => listener(req);
    ipcRenderer.on('effects:renderSubtitlePNG', handler);
    return () => ipcRenderer.removeListener('effects:renderSubtitlePNG', handler);
  },
  sendRenderedEffectsSubtitlePNG: (requestId, pngBytes) => {
    ipcRenderer.send('effects:renderedSubtitlePNG', requestId, pngBytes);
  },
  onCancelOffscreenRender: (listener) => {
    const handler = (_: Electron.IpcRendererEvent, requestId: string) => listener(requestId);
    ipcRenderer.on('effects:cancelOffscreenRender', handler);
    return () => ipcRenderer.removeListener('effects:cancelOffscreenRender', handler);
  },
  sendOffscreenRenderHeartbeat: (requestId) => {
    ipcRenderer.send('effects:renderHeartbeat', requestId);
  },
  reportRendererError: (payload) => {
    ipcRenderer.send('app:reportRendererError', payload);
  }
};

contextBridge.exposeInMainWorld('dramacut', api);
