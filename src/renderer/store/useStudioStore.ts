import { create } from 'zustand';
import type {
  Clip,
  EffectsLayer,
  ExportRecord,
  JobProgressEvent,
  Project,
  StudioStateSnapshot,
  WorkspaceModule
} from '@shared/types';
import { clipLength } from '@shared/montage-engine';
import {
  resolveSettingsOpenState,
  type SettingsMode,
  type SettingsTab
} from '@shared/theme';

export type { SettingsTab, SettingsMode };

export interface MontagePlaybackState {
  mode: 'idle' | 'source' | 'pick' | 'timeline';
  sourceID: string | null;
  from: number;
  to: number;
  clipIndex: number;
  isPlaying: boolean;
  playhead: number;
  playToken: number;
}

export interface StitchPlaybackState {
  isPlaying: boolean;
  playhead: number;
  activeSegmentIndex: number;
  playToken: number;
}

export interface EffectsRuntimeLocal {
  playhead: number;
  isPlaying: boolean;
  compareOriginal: boolean;
  isPreparingProxy: boolean;
  activeItemID: string | null;
  proxyOverlayKey: string | null;
  proxyOverlayPath: string | null;
}

export type TrimModalTarget =
  | {
      kind: 'timelineClip';
      clipID: string;
      sourceID: string;
      start: number;
      end: number;
    }
  | {
      kind: 'appendFromSource';
      sourceID: string;
      start: number;
      end: number;
      initialPlayhead?: number;
    }
  | {
      kind: 'pickEdit';
      sourceID: string;
      pickIndex: number;
      start: number;
      end: number;
    };

export type EffectsModalKind =
  | null
  | 'exportPicker'
  | 'libraryOverlayPicker'
  | 'multiVideoBatch'
  | 'overlayBatch'
  | 'regionFission'
  | 'savePreset'
  | 'batchExportV2'
  | 'sendToStitch'
  | 'importStitchCombo'
  | 'saveTemplateV2'
  | 'tagPresets'
  | 'fontManager';

export interface ConfirmDialogSpec {
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

export interface ActiveConfirmDialog extends ConfirmDialogSpec {
  resolve: (confirmed: boolean) => void;
}

export interface StudioUIState {
  snapshot: StudioStateSnapshot | null;
  liveJobProgress: JobProgressEvent | null;
  activeModule: WorkspaceModule;
  systemPrefersDark: boolean;

  // Montage selection & player
  focusSourceID: string | null;
  checkedSourceMap: Record<string, boolean>;
  activeTimelineClipID: string | null;
  montagePlayback: MontagePlaybackState;

  // Stitch selection & player
  selectedStitchSlotID: string | null;
  selectedStitchComboID: string | null;
  stitchPlayback: StitchPlaybackState;

  // Effects runtime
  effectsRuntime: EffectsRuntimeLocal;
  effectsLayerClipboard: EffectsLayer | null;

  // Modals & sheets
  showSettingsModal: boolean;
  settingsTab: SettingsTab;
  settingsMode: SettingsMode;
  showNewProjectModal: boolean;
  renameProjectTarget: { id: string; name: string } | null;
  showAnalysisModal: boolean;
  showBatchExportModal: boolean;
  showQueuePopover: boolean;
  trimTarget: TrimModalTarget | null;
  editEpisodeSourceID: string | null;
  exportPlayerRecord: { record: ExportRecord; projectID: string } | null;

  stitchTrimTarget: { slotID: string; itemID: string } | null;
  stitchMontagePickerSlotID: string | null;
  stitchLibraryPickerSlotID: string | null;
  stitchExportPickerSlotID: string | null;
  stitchSaveToPoolTarget: { slotID: string; itemID: string } | null;
  stitchSharedPoolImportOpen: boolean;

  effectsModal: EffectsModalKind;
  confirmDialog: ActiveConfirmDialog | null;
  lockedModalDismissed: boolean;

  // Actions
  setSnapshot: (snapshot: StudioStateSnapshot) => void;
  setLiveJobProgress: (progress: JobProgressEvent | null) => void;
  setActiveModule: (module: WorkspaceModule) => void;
  setSystemPrefersDark: (isDark: boolean) => void;

  setFocusSourceID: (sourceID: string | null) => void;
  setSourceChecked: (sourceID: string, checked: boolean) => void;
  setAllSourcesChecked: (sourceIDs: string[], checked: boolean) => void;
  clearCheckedSources: (sourceIDs: string[]) => void;
  setActiveTimelineClipID: (clipID: string | null) => void;

  playSourceRange: (sourceID: string, from: number, to: number, mode?: 'source' | 'pick') => void;
  playTimelineFromIndex: (clips: Clip[], clipIndex: number, offsetInsideClip?: number) => void;
  setMontagePlaying: (playing: boolean) => void;
  setMontagePlayhead: (playhead: number, clipIndex?: number) => void;
  stopMontagePlayback: () => void;

  setSelectedStitchSlotID: (slotID: string | null) => void;
  setSelectedStitchComboID: (comboID: string | null) => void;
  setStitchPlaying: (playing: boolean) => void;
  seekStitchPlayhead: (playhead: number, segmentIndex?: number) => void;
  setStitchPlayheadTick: (playhead: number, segmentIndex: number) => void;

  setEffectsRuntime: (patch: Partial<EffectsRuntimeLocal>) => void;
  setEffectsLayerClipboard: (layer: EffectsLayer | null) => void;

  openSettings: (tab?: SettingsTab, mode?: SettingsMode) => void;
  closeSettings: () => void;
  setShowNewProjectModal: (open: boolean) => void;
  setRenameProjectTarget: (target: { id: string; name: string } | null) => void;
  setShowAnalysisModal: (open: boolean) => void;
  setShowBatchExportModal: (open: boolean) => void;
  setShowQueuePopover: (open: boolean) => void;
  setTrimTarget: (target: TrimModalTarget | null) => void;
  setEditEpisodeSourceID: (sourceID: string | null) => void;
  setExportPlayerRecord: (target: { record: ExportRecord; projectID: string } | null) => void;

  setStitchTrimTarget: (target: { slotID: string; itemID: string } | null) => void;
  setStitchMontagePickerSlotID: (slotID: string | null) => void;
  setStitchLibraryPickerSlotID: (slotID: string | null) => void;
  setStitchExportPickerSlotID: (slotID: string | null) => void;
  setStitchSaveToPoolTarget: (target: { slotID: string; itemID: string } | null) => void;
  setStitchSharedPoolImportOpen: (open: boolean) => void;

  setEffectsModal: (modal: EffectsModalKind) => void;
  openConfirmDialog: (dialog: ActiveConfirmDialog) => void;
  resolveConfirmDialog: (confirmed: boolean) => void;
  setLockedModalDismissed: (dismissed: boolean) => void;
}

export function hasBlockingIssue(state: {
  snapshot: StudioStateSnapshot | null;
  lockedModalDismissed: boolean;
}): boolean {
  return Boolean(state.snapshot?.issue && !(state.snapshot.locked && state.lockedModalDismissed));
}

export function getCurrentProject(snapshot: StudioStateSnapshot | null): Project | null {
  const projects = snapshot?.library?.projects;
  if (!Array.isArray(projects) || projects.length === 0) return null;
  const rawIdx = Number(snapshot!.library.current);
  const safeIdx = Number.isFinite(rawIdx) ? Math.trunc(rawIdx) : 0;
  const idx = Math.max(0, Math.min(projects.length - 1, safeIdx));
  return projects[idx] ?? projects[0] ?? null;
}

export function getCheckedSourceIDs(project: Project | null, checkedMap: Record<string, boolean>): string[] {
  if (!project || !Array.isArray(project.sources)) return [];
  return project.sources
    .filter((s) => checkedMap[s.id] !== false)
    .map((s) => s.id);
}

/**
 * Pauses all active workbench playback loops (Montage / Stitch / Effects) whenever
 * an overlapping player or trim/effects modal opens so audio never plays in parallel (QA-P1-22).
 */
function pauseAllPlaybackPatch(
  state: Pick<StudioUIState, 'montagePlayback' | 'stitchPlayback' | 'effectsRuntime'>
): Partial<Pick<StudioUIState, 'montagePlayback' | 'stitchPlayback' | 'effectsRuntime'>> {
  return {
    montagePlayback: state.montagePlayback.isPlaying
      ? { ...state.montagePlayback, isPlaying: false }
      : state.montagePlayback,
    stitchPlayback: state.stitchPlayback.isPlaying
      ? { ...state.stitchPlayback, isPlaying: false }
      : state.stitchPlayback,
    effectsRuntime: state.effectsRuntime.isPlaying
      ? { ...state.effectsRuntime, isPlaying: false }
      : state.effectsRuntime
  };
}

export const useStudioStore = create<StudioUIState>((set) => ({
  snapshot: null,
  liveJobProgress: null,
  activeModule: 'montage',
  systemPrefersDark:
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true,

  focusSourceID: null,
  checkedSourceMap: {},
  activeTimelineClipID: null,
  montagePlayback: {
    mode: 'idle',
    sourceID: null,
    from: 0,
    to: 0,
    clipIndex: 0,
    isPlaying: false,
    playhead: 0,
    playToken: 0
  },

  selectedStitchSlotID: null,
  selectedStitchComboID: null,
  stitchPlayback: {
    isPlaying: false,
    playhead: 0,
    activeSegmentIndex: 0,
    playToken: 0
  },

  effectsRuntime: {
    playhead: 0,
    isPlaying: false,
    compareOriginal: false,
    isPreparingProxy: false,
    activeItemID: null,
    proxyOverlayKey: null,
    proxyOverlayPath: null
  },
  effectsLayerClipboard: null,

  showSettingsModal: false,
  settingsTab: 'storage',
  settingsMode: 'center',
  showNewProjectModal: false,
  renameProjectTarget: null,
  showAnalysisModal: false,
  showBatchExportModal: false,
  showQueuePopover: false,
  trimTarget: null,
  editEpisodeSourceID: null,
  exportPlayerRecord: null,

  stitchTrimTarget: null,
  stitchMontagePickerSlotID: null,
  stitchLibraryPickerSlotID: null,
  stitchExportPickerSlotID: null,
  stitchSaveToPoolTarget: null,
  stitchSharedPoolImportOpen: false,

  effectsModal: null,
  confirmDialog: null,
  lockedModalDismissed: false,

  setSnapshot: (snapshot) =>
    set((state) => {
      const isDifferentSession = Boolean(
        snapshot.controllerSessionID &&
          state.snapshot?.controllerSessionID &&
          snapshot.controllerSessionID !== state.snapshot.controllerSessionID
      );
      if (
        !isDifferentSession &&
        snapshot.stateVersion != null &&
        state.snapshot?.stateVersion != null &&
        snapshot.stateVersion <= state.snapshot.stateVersion
      ) {
        return state;
      }

      const allProjects = Array.isArray(snapshot.library?.projects) ? snapshot.library.projects : [];
      const prevProj = getCurrentProject(state.snapshot);
      const proj = getCurrentProject(snapshot);
      const projectChanged = (prevProj?.id ?? null) !== (proj?.id ?? null);

      const projSources = Array.isArray(proj?.sources) ? proj!.sources : [];
      const projClips = Array.isArray(proj?.clips) ? proj!.clips : [];
      const projSlots = Array.isArray(proj?.stitch?.slots) ? proj!.stitch.slots : [];
      const projCombos = Array.isArray(proj?.stitch?.combinations) ? proj!.stitch.combinations : [];
      const projFxItems = Array.isArray(proj?.effects?.items) ? proj!.effects.items : [];

      let nextFocus = state.focusSourceID;
      if (proj) {
        if (!nextFocus || !projSources.some((s) => s.id === nextFocus)) {
          nextFocus = projSources[0]?.id ?? null;
        }
      } else {
        nextFocus = null;
      }

      let nextClipID = state.activeTimelineClipID;
      if (proj) {
        if (!nextClipID || !projClips.some((c) => c.id === nextClipID)) {
          nextClipID = projClips[0]?.id ?? null;
        }
      } else {
        nextClipID = null;
      }

      let nextStitchSlotID = state.selectedStitchSlotID;
      if (proj) {
        if (!nextStitchSlotID || !projSlots.some((sl) => sl.id === nextStitchSlotID)) {
          nextStitchSlotID = projSlots[0]?.id ?? null;
        }
      } else {
        nextStitchSlotID = null;
      }

      let nextStitchComboID = state.selectedStitchComboID;
      if (proj) {
        if (!nextStitchComboID || !projCombos.some((c) => c.id === nextStitchComboID)) {
          nextStitchComboID = projCombos[0]?.id ?? null;
        }
      } else {
        nextStitchComboID = null;
      }

      // Keep montage playback & source-bound modals valid if project switched or referenced sources/clips changed
      let nextMontagePlayback = state.montagePlayback;
      if (projectChanged) {
        nextMontagePlayback = {
          mode: 'idle',
          sourceID: null,
          from: 0,
          to: 0,
          clipIndex: 0,
          isPlaying: false,
          playhead: 0,
          playToken: state.montagePlayback.playToken + 1
        };
      } else if (state.montagePlayback.mode === 'source' || state.montagePlayback.mode === 'pick') {
        const stillExists =
          Boolean(proj) &&
          Boolean(state.montagePlayback.sourceID) &&
          projSources.some((s) => s.id === state.montagePlayback.sourceID);
        if (!stillExists) {
          nextMontagePlayback = {
            mode: 'idle',
            sourceID: null,
            from: 0,
            to: 0,
            clipIndex: 0,
            isPlaying: false,
            playhead: 0,
            playToken: state.montagePlayback.playToken + 1
          };
        }
      } else if (state.montagePlayback.mode === 'timeline') {
        if (!proj || projClips.length === 0) {
          nextMontagePlayback = {
            mode: 'idle',
            sourceID: null,
            from: 0,
            to: 0,
            clipIndex: 0,
            isPlaying: false,
            playhead: 0,
            playToken: state.montagePlayback.playToken + 1
          };
        } else {
          const totalDur = projClips.reduce((s, c) => s + clipLength(c), 0);
          if (
            state.montagePlayback.clipIndex >= projClips.length ||
            state.montagePlayback.playhead > totalDur + 0.05
          ) {
            const clampedIdx = Math.max(
              0,
              Math.min(projClips.length - 1, state.montagePlayback.clipIndex)
            );
            nextMontagePlayback = {
              ...state.montagePlayback,
              clipIndex: clampedIdx,
              sourceID: projClips[clampedIdx]?.source ?? null,
              to: totalDur,
              playhead: Math.max(0, Math.min(totalDur, state.montagePlayback.playhead))
            };
          }
        }
      }

      const stitchComboChanged = projectChanged || nextStitchComboID !== state.selectedStitchComboID;
      const nextStitchPlayback = stitchComboChanged
        ? {
            isPlaying: false,
            playhead: 0,
            activeSegmentIndex: 0,
            playToken: state.stitchPlayback.playToken + 1
          }
        : state.stitchPlayback;

      const nextEditEpisodeSourceID =
        state.editEpisodeSourceID && projSources.some((s) => s.id === state.editEpisodeSourceID)
          ? state.editEpisodeSourceID
          : null;

      let nextTrimTarget: TrimModalTarget | null = null;
      const curTrim = state.trimTarget;
      if (curTrim && proj) {
        const refSource = projSources.find((s) => s.id === curTrim.sourceID);
        if (refSource) {
          if (curTrim.kind === 'timelineClip') {
            if (projClips.some((c) => c.id === curTrim.clipID)) {
              nextTrimTarget = curTrim;
            }
          } else if (curTrim.kind === 'pickEdit') {
            if (refSource.highlights?.[curTrim.pickIndex]) {
              nextTrimTarget = curTrim;
            }
          } else {
            nextTrimTarget = curTrim;
          }
        }
      }

      const hasStitchSlot = (slotID: string | null): string | null =>
        slotID && projSlots.some((sl) => sl.id === slotID) ? slotID : null;

      const nextStitchTrimTarget =
        state.stitchTrimTarget &&
        (projSlots.find((sl) => sl.id === state.stitchTrimTarget!.slotID)?.items ?? []).some(
          (it) => it.id === state.stitchTrimTarget!.itemID
        )
          ? state.stitchTrimTarget
          : null;
      const nextStitchSaveToPoolTarget =
        state.stitchSaveToPoolTarget &&
        (projSlots.find((sl) => sl.id === state.stitchSaveToPoolTarget!.slotID)?.items ?? []).some(
          (it) => it.id === state.stitchSaveToPoolTarget!.itemID
        )
          ? state.stitchSaveToPoolTarget
          : null;
      const nextStitchMontagePickerSlotID = hasStitchSlot(state.stitchMontagePickerSlotID);
      const nextStitchLibraryPickerSlotID = hasStitchSlot(state.stitchLibraryPickerSlotID);
      const nextStitchExportPickerSlotID = hasStitchSlot(state.stitchExportPickerSlotID);

      const nextRenameProjectTarget =
        state.renameProjectTarget &&
        allProjects.some((p) => p.id === state.renameProjectTarget!.id)
          ? state.renameProjectTarget
          : null;
      const nextExportPlayerRecord =
        state.exportPlayerRecord &&
        (allProjects.find((p) => p.id === state.exportPlayerRecord!.projectID)?.exports ?? []).some(
          (e) => e.id === state.exportPlayerRecord!.record.id
        )
          ? state.exportPlayerRecord
          : null;

      // Prune checkedSourceMap keys belonging to removed sources/projects
      let nextCheckedSourceMap = state.checkedSourceMap;
      const checkedKeys = Object.keys(state.checkedSourceMap);
      if (checkedKeys.length > 0) {
        const liveSourceIDs = new Set<string>();
        for (const p of allProjects) {
          for (const s of Array.isArray(p?.sources) ? p.sources : []) liveSourceIDs.add(s.id);
        }
        if (checkedKeys.some((k) => !liveSourceIDs.has(k))) {
          nextCheckedSourceMap = {};
          for (const k of checkedKeys) {
            if (liveSourceIDs.has(k)) nextCheckedSourceMap[k] = state.checkedSourceMap[k];
          }
        }
      }

      // Sync active effects item tracking when switching project or selecting item
      const selectedFxID =
        proj &&
        proj.effects?.selectedItemID &&
        projFxItems.some((i) => i.id === proj.effects.selectedItemID)
          ? proj.effects.selectedItemID
          : projFxItems[0]?.id ?? null;
      const fxChanged = projectChanged || selectedFxID !== state.effectsRuntime.activeItemID;

      // Cancel any lingering confirm dialog from the previous project so it can never act on the new project (CHAOS-12)
      let nextConfirmDialog = state.confirmDialog;
      if (projectChanged && state.confirmDialog) {
        const staleConfirm = state.confirmDialog;
        queueMicrotask(() => staleConfirm.resolve(false));
        nextConfirmDialog = null;
      }

      return {
        snapshot,
        confirmDialog: nextConfirmDialog,
        liveJobProgress:
          (snapshot.taskQueue?.length ?? 0) === 0 && !snapshot.whisperDownload && !snapshot.importPhase
            ? null
            : state.liveJobProgress
              ? {
                  ...state.liveJobProgress,
                  activeJobPhase: snapshot.activeJobPhase,
                  activePhasesByJobID:
                    snapshot.activePhasesByJobID ?? state.liveJobProgress.activePhasesByJobID,
                  whisperDownload: snapshot.whisperDownload,
                  importPhase: snapshot.importPhase
                }
              : null,
        focusSourceID: nextFocus,
        checkedSourceMap: nextCheckedSourceMap,
        activeTimelineClipID: nextClipID,
        montagePlayback: nextMontagePlayback,
        stitchPlayback: nextStitchPlayback,
        editEpisodeSourceID: nextEditEpisodeSourceID,
        trimTarget: nextTrimTarget,
        renameProjectTarget: nextRenameProjectTarget,
        exportPlayerRecord: nextExportPlayerRecord,
        stitchTrimTarget: nextStitchTrimTarget,
        stitchSaveToPoolTarget: nextStitchSaveToPoolTarget,
        stitchMontagePickerSlotID: nextStitchMontagePickerSlotID,
        stitchLibraryPickerSlotID: nextStitchLibraryPickerSlotID,
        stitchExportPickerSlotID: nextStitchExportPickerSlotID,
        ...(projectChanged
          ? {
              showBatchExportModal: false,
              stitchSharedPoolImportOpen: false
            }
          : {}),
        selectedStitchSlotID: nextStitchSlotID,
        selectedStitchComboID: nextStitchComboID,
        lockedModalDismissed: snapshot.locked ? state.lockedModalDismissed : false,
        ...(projectChanged
          ? {
              showAnalysisModal: false,
              effectsModal: null
            }
          : {}),
        effectsRuntime: fxChanged
          ? {
              ...state.effectsRuntime,
              activeItemID: selectedFxID,
              playhead: 0,
              isPlaying: false,
              ...(projectChanged
                ? {
                    proxyOverlayKey: null,
                    proxyOverlayPath: null,
                    isPreparingProxy: false
                  }
                : {})
            }
          : state.effectsRuntime
      };
    }),

  setLiveJobProgress: (liveJobProgress) => set({ liveJobProgress }),
  setActiveModule: (activeModule) =>
    set((state) => {
      if (state.activeModule === activeModule) return state;
      return {
        activeModule,
        montagePlayback:
          activeModule !== 'montage' && state.montagePlayback.isPlaying
            ? { ...state.montagePlayback, isPlaying: false }
            : state.montagePlayback,
        stitchPlayback:
          activeModule !== 'stitch' && state.stitchPlayback.isPlaying
            ? { ...state.stitchPlayback, isPlaying: false }
            : state.stitchPlayback,
        effectsRuntime:
          activeModule !== 'effects' && state.effectsRuntime.isPlaying
            ? { ...state.effectsRuntime, isPlaying: false }
            : state.effectsRuntime
      };
    }),
  setSystemPrefersDark: (systemPrefersDark) => set({ systemPrefersDark }),

  setFocusSourceID: (focusSourceID) => set({ focusSourceID }),
  setSourceChecked: (sourceID, checked) =>
    set((state) => ({
      checkedSourceMap: { ...state.checkedSourceMap, [sourceID]: checked }
    })),
  setAllSourcesChecked: (sourceIDs, checked) =>
    set((state) => {
      const next = { ...state.checkedSourceMap };
      for (const id of sourceIDs) next[id] = checked;
      return { checkedSourceMap: next };
    }),
  clearCheckedSources: (sourceIDs) =>
    set((state) => {
      if (sourceIDs.length === 0) return state;
      const next = { ...state.checkedSourceMap };
      for (const id of sourceIDs) delete next[id];
      return { checkedSourceMap: next };
    }),
  setActiveTimelineClipID: (activeTimelineClipID) => set({ activeTimelineClipID }),

  playSourceRange: (sourceID, from, to, mode = 'source') =>
    set((state) => {
      const clampedFrom = Math.max(0, from);
      const clampedTo = Math.max(clampedFrom + 0.1, to);
      return {
        focusSourceID: sourceID,
        montagePlayback: {
          mode,
          sourceID,
          from: clampedFrom,
          to: clampedTo,
          clipIndex: 0,
          isPlaying: true,
          // In 'pick' mode SequencePlayer uses relative 0..(to-from) playhead (BUG-030)
          playhead: mode === 'pick' ? 0 : clampedFrom,
          playToken: state.montagePlayback.playToken + 1
        }
      };
    }),

  playTimelineFromIndex: (clips, clipIndex, offsetInsideClip = 0) =>
    set((state) => {
      if (clips.length === 0) return state;
      const clampedIdx = Math.max(0, Math.min(clips.length - 1, clipIndex));
      let acc = 0;
      for (let i = 0; i < clampedIdx; i++) {
        acc += clipLength(clips[i]);
      }
      const clip = clips[clampedIdx];
      const len = clipLength(clip);
      const localOff = Math.max(0, Math.min(Math.max(0, len - 0.05), offsetInsideClip));
      return {
        activeTimelineClipID: clip.id,
        montagePlayback: {
          mode: 'timeline',
          sourceID: clip.source,
          from: 0,
          to: clips.reduce((s, c) => s + clipLength(c), 0),
          clipIndex: clampedIdx,
          isPlaying: true,
          playhead: acc + localOff,
          playToken: state.montagePlayback.playToken + 1
        }
      };
    }),

  setMontagePlaying: (playing) =>
    set((state) => ({
      montagePlayback: { ...state.montagePlayback, isPlaying: playing }
    })),

  setMontagePlayhead: (playhead, clipIndex) =>
    set((state) => ({
      montagePlayback: {
        ...state.montagePlayback,
        playhead,
        clipIndex: clipIndex ?? state.montagePlayback.clipIndex
      }
    })),

  stopMontagePlayback: () =>
    set((state) => ({
      montagePlayback: { ...state.montagePlayback, isPlaying: false }
    })),

  setSelectedStitchSlotID: (selectedStitchSlotID) => set({ selectedStitchSlotID }),
  setSelectedStitchComboID: (selectedStitchComboID) =>
    set((state) => ({
      selectedStitchComboID,
      stitchPlayback: {
        isPlaying: false,
        playhead: 0,
        activeSegmentIndex: 0,
        playToken: state.stitchPlayback.playToken + 1
      }
    })),
  setStitchPlaying: (isPlaying) =>
    set((state) => ({
      stitchPlayback: { ...state.stitchPlayback, isPlaying }
    })),
  seekStitchPlayhead: (playhead, segmentIndex) =>
    set((state) => ({
      stitchPlayback: {
        ...state.stitchPlayback,
        playhead: Math.max(0, playhead),
        activeSegmentIndex: segmentIndex ?? state.stitchPlayback.activeSegmentIndex,
        playToken: state.stitchPlayback.playToken + 1
      }
    })),
  setStitchPlayheadTick: (playhead, activeSegmentIndex) =>
    set((state) => ({
      stitchPlayback: {
        ...state.stitchPlayback,
        playhead: Math.max(0, playhead),
        activeSegmentIndex
      }
    })),

  setEffectsRuntime: (patch) =>
    set((state) => ({
      effectsRuntime: { ...state.effectsRuntime, ...patch }
    })),
  setEffectsLayerClipboard: (effectsLayerClipboard) => set({ effectsLayerClipboard }),

  openSettings: (tab, mode) =>
    set((state) => resolveSettingsOpenState(state.settingsTab, tab, mode)),
  closeSettings: () => set({ showSettingsModal: false }),
  setShowNewProjectModal: (showNewProjectModal) => set({ showNewProjectModal }),
  setRenameProjectTarget: (renameProjectTarget) => set({ renameProjectTarget }),
  setShowAnalysisModal: (showAnalysisModal) => set({ showAnalysisModal }),
  setShowBatchExportModal: (showBatchExportModal) => set({ showBatchExportModal }),
  setShowQueuePopover: (showQueuePopover) => set({ showQueuePopover }),
  setTrimTarget: (trimTarget) =>
    set((state) => {
      if (!trimTarget) return { trimTarget: null };
      return {
        trimTarget,
        ...pauseAllPlaybackPatch(state)
      };
    }),
  setEditEpisodeSourceID: (editEpisodeSourceID) => set({ editEpisodeSourceID }),
  setExportPlayerRecord: (exportPlayerRecord) =>
    set((state) => {
      if (!exportPlayerRecord) return { exportPlayerRecord: null };
      return {
        exportPlayerRecord,
        ...pauseAllPlaybackPatch(state)
      };
    }),

  setStitchTrimTarget: (stitchTrimTarget) =>
    set((state) => {
      if (!stitchTrimTarget) return { stitchTrimTarget: null };
      return {
        stitchTrimTarget,
        ...pauseAllPlaybackPatch(state)
      };
    }),
  setStitchMontagePickerSlotID: (stitchMontagePickerSlotID) => set({ stitchMontagePickerSlotID }),
  setStitchLibraryPickerSlotID: (stitchLibraryPickerSlotID) => set({ stitchLibraryPickerSlotID }),
  setStitchExportPickerSlotID: (stitchExportPickerSlotID) => set({ stitchExportPickerSlotID }),
  setStitchSaveToPoolTarget: (stitchSaveToPoolTarget) => set({ stitchSaveToPoolTarget }),
  setStitchSharedPoolImportOpen: (stitchSharedPoolImportOpen) => set({ stitchSharedPoolImportOpen }),

  setEffectsModal: (effectsModal) =>
    set((state) => {
      if (!effectsModal) return { effectsModal: null };
      return {
        effectsModal,
        ...pauseAllPlaybackPatch(state)
      };
    }),
  openConfirmDialog: (confirmDialog) =>
    set((state) => {
      // Settle any previous pending confirm dialog asynchronously as cancelled before opening a new one
      const prev = state.confirmDialog;
      if (prev) queueMicrotask(() => prev.resolve(false));
      return { confirmDialog };
    }),
  resolveConfirmDialog: (confirmed) =>
    set((state) => {
      const active = state.confirmDialog;
      if (!active) return state;
      queueMicrotask(() => active.resolve(confirmed));
      return { confirmDialog: null };
    }),
  setLockedModalDismissed: (lockedModalDismissed) => set({ lockedModalDismissed })
}));

/**
 * Non-blocking in-app themed confirmation dialog replacing synchronous `window.confirm()`
 * so offscreen Canvas renders never freeze and Windows Electron input focus stays intact (DESK-004).
 */
export function requestConfirm(spec: ConfirmDialogSpec): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    useStudioStore.getState().openConfirmDialog({ ...spec, resolve });
  });
}

export function formatIPCError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:[A-Za-z]*Error:\s*)?/, '').trim();
}

export async function runStudioAction(
  fn: () => Promise<StudioStateSnapshot>
): Promise<StudioStateSnapshot | null> {
  try {
    const snap = await fn();
    useStudioStore.getState().setSnapshot(snap);
    return snap;
  } catch (err) {
    const msg = formatIPCError(err);
    const errSnap = await window.dramacut.setStatusMessage(msg).catch(() => null);
    if (errSnap) {
      useStudioStore.getState().setSnapshot(errSnap);
    }
    return null;
  }
}
