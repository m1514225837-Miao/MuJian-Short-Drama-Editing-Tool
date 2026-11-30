import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applySubtitleWorkModeToCues,
  buildFFmpegAtempoFilter,
  buildLayerFFmpegMotionSpec,
  buildSubtitleConcatTimeline,
  clampDragStartOnTrack,
  cloneEffectsLayerForPaste,
  computeEdgeAutoScrollDelta,
  computeLayerDurationForSpeedChange,
  computeLayerStageDragPosition,
  computePlayheadScrubTime,
  computeTimelineRulerTicks,
  computeVerticalDropInsertIndex,
  createAudioSFXLayer,
  createDynamicBannerLayer,
  createMediaEffectLayer,
  createMosaicMaskLayer,
  createSubtitleCue,
  createTextDisclaimerLayer,
  defaultEffectsSubtitleConfig,
  deleteVideoSegmentAt,
  deriveAutoTagsForMediaFile,
  evaluateLayerTransformAtTime,
  findMissingFontsInLayers,
  findNonOverlappingTrackSlot,
  formatPlaybackRate,
  formatSubtitleCuesToSRT,
  getAnchorPositionPatch,
  getEffectiveLayerForVideo,
  getEffectiveVideoDuration,
  getEffectiveVideoSegments,
  getLayerAnchorPositionPatch,
  getLayerTrackID,
  groupVisualLayersIntoTracks,
  isLayerVisibleOnVideo,
  nextDuplicateLayerName,
  normalizePlaybackRate,
  parseSRTToSubtitleCues,
  remapMontageDialoguesToSubtitleCues,
  remapRawDialoguesToEffectsTimeline,
  removeLayerKeyframeNear,
  resolveLayerContentPixelRect,
  resolveLayerTimeRange,
  resolvePresetForTags,
  resolveSubtitleCoverBox,
  resolveSubtitleCoverPixelRect,
  setVideoSegmentPlaybackRate,
  splitEffectsLayerAt,
  splitSubtitleCueAt,
  splitVideoSegmentsAt,
  timelineToSourceTime,
  trimEffectsLayerLeftEdge,
  upsertLayerKeyframe
} from '@shared/effects-v2';
import type { Clip, Dialogue, EffectsLayer, EffectsVideoItem, Source } from '@shared/types';
import { AnalysisRunner } from '@main/analysis-director';
import { exportEffectsV2MultiLayer } from '@main/effects-v2-export';
import { loadPreferences, savePreferences } from '@main/disk-and-secrets';
import {
  inspectEffectOverlay,
  inspectVideo,
  renderStitchBatch,
  resolveValidAudioStreamIndex,
  runFFmpeg
} from '@main/media-engine';
import { resolveStitchItemSlices } from '@shared/stitch-combiner';
import { StudioController } from '@main/studio-controller';

function makeIsolatedController(baseTmpDir: string, name: string) {
  const storageRoot = path.join(baseTmpDir, `${name}-storage`);
  const exportDir = path.join(baseTmpDir, `${name}-exports`);
  const mediaLibDir = path.join(baseTmpDir, `${name}-medialib`);
  fs.mkdirSync(storageRoot, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  fs.mkdirSync(mediaLibDir, { recursive: true });
  const prefs = loadPreferences(storageRoot);
  savePreferences(
    {
      ...prefs,
      displaySettings: {
        ...prefs.displaySettings,
        exportFolderPath: exportDir,
        mediaLibraryFolderPath: mediaLibDir
      }
    },
    storageRoot
  );
  const ctrl = new StudioController({ storageRoot });
  return { ctrl, storageRoot, exportDir, mediaLibDir };
}

describe('Effects Studio 2.0 pure domain logic', () => {
  it('resolves default placement presets from folder categories and custom tags', () => {
    const bankTags = deriveAutoTagsForMediaFile({
      folderRelativePath: '到账动画',
      folderLabel: '到账动画',
      fileName: 'paypal_pop.mov',
      kind: 'video'
    });
    expect(bankTags).toContain('到账动画');
    expect(bankTags).toContain('银行到账');
    expect(resolvePresetForTags(bankTags).anchor).toBe('top');

    const coinPreset = resolvePresetForTags(['金币雨']);
    expect(coinPreset.anchor).toBe('center');

    const discPreset = resolvePresetForTags(['免责声明']);
    expect(discPreset.anchor).toBe('bottom');
    expect(discPreset.timingMode).toBe('fullDuration');

    const topPatch = getAnchorPositionPatch('top');
    expect(topPatch.x).toBe(50);
    expect(topPatch.y).toBeLessThan(20);
  });

  it('computes all 4 timing strategies and Stitch slot-bound start timing accurately', () => {
    const videoWithSlots: Pick<EffectsVideoItem, 'duration' | 'segments' | 'slotSpans'> = {
      duration: 20,
      segments: null,
      slotSpans: [
        { id: 's1', name: '槽位1·口播', start: 0, end: 6 },
        { id: 's2', name: '槽位2·到账展示', start: 6, end: 14 },
        { id: 's3', name: '槽位3·引导', start: 14, end: 20 }
      ]
    };

    const baseLayer = createDynamicBannerLayer({ existingLayers: [], startTime: 1.5 });
    baseLayer.duration = 4.0;

    expect(resolveLayerTimeRange(baseLayer, videoWithSlots)).toMatchObject({
      start: 1.5,
      end: 5.5,
      outOfBounds: false
    });

    const slotBound = { ...baseLayer, slotBinding: '槽位2·到账展示' };
    expect(resolveLayerTimeRange(slotBound, videoWithSlots)).toMatchObject({
      start: 7.5,
      end: 11.5,
      boundSlotName: '槽位2·到账展示',
      outOfBounds: false
    });

    const disc = createTextDisclaimerLayer({ existingLayers: [] });
    expect(resolveLayerTimeRange(disc, videoWithSlots)).toMatchObject({
      start: 0,
      end: 20,
      duration: 20
    });

    const tailLayer = { ...baseLayer, timingMode: 'fromEnd' as const, startOffset: 1.0, duration: 3.0 };
    expect(resolveLayerTimeRange(tailLayer, videoWithSlots)).toMatchObject({
      start: 16,
      end: 19,
      duration: 3
    });

    const pctLayer = { ...baseLayer, timingMode: 'percent' as const, startOffset: 50, duration: 4.0 };
    expect(resolveLayerTimeRange(pctLayer, videoWithSlots)).toMatchObject({
      start: 10,
      end: 14,
      duration: 4
    });

    const shortVideo = { duration: 4, segments: null, slotSpans: null };
    const lateLayer = { ...baseLayer, startOffset: 8.0 };
    expect(resolveLayerTimeRange(lateLayer, shortVideo).outOfBounds).toBe(true);
  });

  it('supports main video track splitting, segment deletion, source time mapping, and per-video overrides', () => {
    const video: EffectsVideoItem = {
      id: 'V1',
      name: 'clip1',
      path: '/tmp/clip1.mp4',
      width: 720,
      height: 1280,
      duration: 12.0,
      sourceBadge: '本地',
      selectedForBatch: true,
      segments: null,
      layerOverrides: {}
    };

    const initial = getEffectiveVideoSegments(video);
    expect(initial).toHaveLength(1);
    expect(getEffectiveVideoDuration(video)).toBe(12);

    const split1 = splitVideoSegmentsAt(initial, 4.0);
    expect(split1.didSplit).toBe(true);
    const split2 = splitVideoSegmentsAt(split1.segments, 8.0);
    expect(split2.didSplit).toBe(true);
    expect(split2.segments).toHaveLength(3);

    const del = deleteVideoSegmentAt(split2.segments, 1);
    expect(del.deleted).toBe(true);
    video.segments = del.segments;
    expect(getEffectiveVideoDuration(video)).toBe(8);

    const mapped = timelineToSourceTime(video.segments, 5.5);
    expect(mapped.segmentIndex).toBe(1);
    expect(mapped.sourceTime).toBeCloseTo(9.5, 2);

    const tplLayer = createTextDisclaimerLayer({ existingLayers: [] });
    video.layerOverrides = { [tplLayer.id]: { y: 84, anchor: 'custom' } };
    const eff = getEffectiveLayerForVideo(tplLayer, video);
    expect(eff.y).toBe(84);
    expect(eff.hasOverride).toBe(true);
    expect(tplLayer.y).toBe(91);

    const mask = createMosaicMaskLayer({
      existingLayers: [tplLayer],
      ownerVideoID: 'V1',
      scope: 'videoOnly'
    });
    expect(isLayerVisibleOnVideo(mask, video)).toBe(true);
    expect(isLayerVisibleOnVideo(mask, { ...video, id: 'V2' })).toBe(false);
  });

  it('computes CapCut-style ruler ticks, pixel-snapped playhead scrubbing, edge auto-scroll, and timeline wiring', () => {
    // 1. Dynamic major & minor ruler ticks adapt cleanly to duration and zoomed track width
    const normalTicks = computeTimelineRulerTicks(20, 800);
    expect(normalTicks.major[0]).toEqual({ time: 0, pct: 0 });
    expect(normalTicks.majorStep).toBe(5);
    expect(normalTicks.major.map((t) => t.time)).toEqual([0, 5, 10, 15, 20]);
    expect(normalTicks.minor.length).toBeGreaterThan(normalTicks.major.length);
    for (const tk of [...normalTicks.major, ...normalTicks.minor]) {
      expect(tk.pct).toBeGreaterThanOrEqual(0);
      expect(tk.pct).toBeLessThanOrEqual(100);
    }

    const zoomedTicks = computeTimelineRulerTicks(20, 3200);
    expect(zoomedTicks.majorStep).toBeLessThan(normalTicks.majorStep);

    // 2. Playhead scrubbing supports accurate clamping, pixel-threshold magnetic snapping, Alt bypass, and zero-jump grab offset
    const snapped = computePlayheadScrubTime({
      clientX: 303, // trackLeft=100, trackWidth=1000 => raw 4.06s, within 6px of 4.0s (diff = 3px)
      trackLeft: 100,
      trackWidth: 1000,
      totalDuration: 20,
      snapEnabled: true,
      snapAnchors: [0, 4, 12.5, 20],
      snapThresholdPx: 6
    });
    expect(snapped).toEqual({ time: 4, snappedTo: 4 });

    const unsnapped = computePlayheadScrubTime({
      clientX: 303,
      trackLeft: 100,
      trackWidth: 1000,
      totalDuration: 20,
      snapEnabled: false,
      snapAnchors: [0, 4, 12.5, 20],
      snapThresholdPx: 6
    });
    expect(unsnapped).toEqual({ time: 4.06, snappedTo: null });

    const grabbedWithOffset = computePlayheadScrubTime({
      clientX: 354, // clicked 4px right of 5.0s (x=350) -> preserveGrabOffset keeps it exactly at 5.0s
      trackLeft: 100,
      trackWidth: 1000,
      totalDuration: 20,
      snapEnabled: false,
      grabOffsetPx: 4
    });
    expect(grabbedWithOffset).toEqual({ time: 5, snappedTo: null });

    expect(
      computePlayheadScrubTime({
        clientX: -50,
        trackLeft: 100,
        trackWidth: 1000,
        totalDuration: 20,
        snapEnabled: false
      }).time
    ).toBe(0);
    expect(
      computePlayheadScrubTime({
        clientX: 1500,
        trackLeft: 100,
        trackWidth: 1000,
        totalDuration: 20,
        snapEnabled: false
      }).time
    ).toBe(20);

    // 3. Edge auto-scroll velocity while dragging zoomed timeline
    expect(
      computeEdgeAutoScrollDelta({ clientX: 500, viewportLeft: 210, viewportRight: 1000 })
    ).toBe(0);
    expect(
      computeEdgeAutoScrollDelta({ clientX: 995, viewportLeft: 210, viewportRight: 1000 })
    ).toBeGreaterThan(0);
    expect(
      computeEdgeAutoScrollDelta({ clientX: 215, viewportLeft: 210, viewportRight: 1000 })
    ).toBeLessThan(0);
    expect(
      computeEdgeAutoScrollDelta({
        clientX: 1200,
        viewportLeft: 210,
        viewportRight: 1000,
        maxSpeedPx: 14
      })
    ).toBe(14);

    // 4. UI wiring guards: draggable needle, sticky ruler, scrub pause, keyboard stepping & coalesced video seek
    const tlSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsTimeline.tsx'),
      'utf8'
    );
    expect(tlSrc).toContain('startPlayheadScrub(e, { preserveGrabOffset: true })');
    expect(tlSrc).toContain("position: 'sticky'");
    expect(tlSrc).toContain('onScrubStart');
    expect(tlSrc).toContain('computeEdgeAutoScrollDelta');

    const wbSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(wbSrc).toContain('onScrubStart={pauseIfPlaying}');
    expect(wbSrc).toContain("e.key === 'ArrowLeft' || e.key === 'ArrowRight'");

    const stageSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(stageSrc).toContain('(!switchedVideo && v.seeking)');
    expect(stageSrc).toContain('safeDrawFrameNow();');
    // StrictMode / tab-switch remount resilience: base & overlay <video> src must be managed symmetrically
    expect(stageSrc).not.toContain('src={toMediaURL(baseItem.path)}');
    expect(stageSrc).toContain("if (baseV.getAttribute('src') !== baseSrcUrl)");
    expect(stageSrc).toContain('const OverlayVideoElement');
    // Playhead advancement must wait until base video is decoded & not seeking (prevents jumping back to 0)
    expect(stageSrc).toContain('const basePlaybackReady = Boolean(');
    expect(stageSrc).toContain('baseV.readyState >= 2');
    expect(stageSrc).toContain('!baseV.seeking');
    expect(stageSrc).toContain('pendingSeekTimeRef.current == null');
  });
});

describe('Effects Studio 2.0 real FFmpeg export, Undo/Redo, Persistence & Acceptance Tests', () => {
  let tmpDir = '';
  let sampleVideoA = '';
  let sampleVideoB = '';
  let sampleOverlayVideo = '';
  let sampleImagePNG = '';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-fxv2-qa-'));
    sampleVideoA = path.join(tmpDir, 'base_drama_A.mp4');
    sampleVideoB = path.join(tmpDir, 'base_drama_B.mp4');
    sampleOverlayVideo = path.join(tmpDir, 'overlay_coin_green.mp4');
    sampleImagePNG = path.join(tmpDir, 'sticker_badge.png');

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=720x1280:rate=30:duration=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoA
    ]);

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=720x1280:rate=30:duration=3',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:sample_rate=48000:duration=3',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoB
    ]);

    // Green screen overlay video (1.5s) for testing trimmed loop & chromakey
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x00FF00:s=360x360:r=30:d=1.5',
      '-vf',
      'drawbox=x=80:y=80:w=200:h=200:color=0xFFD700:t=fill',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      sampleOverlayVideo
    ]);

    // Sample PNG sticker image
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x38DEC2:s=200x100:d=1',
      '-frames:v',
      '1',
      sampleImagePNG
    ]);
  }, 45000);

  afterAll(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports full Undo / Redo across mosaic masks, layers, main-track cuts, overrides, templates & slider coalescing', async () => {
    const { ctrl } = makeIsolatedController(tmpDir, 'undo-test');
    try {
      await ctrl.importPathsToEffects([sampleVideoA, sampleVideoB]);
      const itemA = ctrl.project.effects.items.find((i) => i.name === 'base_drama_A')!;
      expect(itemA).toBeDefined();
      ctrl.selectEffectsItem(itemA.id);

      // 1. Add mosaic mask -> Undo removes it immediately -> Redo brings it back!
      let snap = ctrl.addEffectsBuiltinLayer('mosaicMask', {
        scope: 'videoOnly',
        startTime: 0.2,
        duration: 2.0,
        x: 45,
        y: 30,
        width: 35,
        height: 10
      });
      expect(snap.canUndoEffects).toBe(true);
      expect(snap.canRedoEffects).toBe(false);
      expect(ctrl.project.effects.layers).toHaveLength(1);
      expect(ctrl.project.effects.layers[0].kind).toBe('mosaicMask');

      snap = ctrl.undoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(0);
      expect(snap.canRedoEffects).toBe(true);
      expect(snap.message).toContain('撤销');

      snap = ctrl.redoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(1);
      expect(ctrl.project.effects.layers[0].kind).toBe('mosaicMask');
      expect(snap.canUndoEffects).toBe(true);
      expect(snap.canRedoEffects).toBe(false);

      // 2. Effects Undo/Redo stack stays 100% isolated from Montage & Stitch
      expect(snap.canUndo).toBe(false);
      expect(snap.canUndoStitch).toBe(false);

      // 3. Continuous slider edits coalesce into 1 single undo step
      const maskID = ctrl.project.effects.layers[0].id;
      ctrl.updateEffectsLayer(maskID, { x: 52 });
      ctrl.updateEffectsLayer(maskID, { x: 58 });
      ctrl.updateEffectsLayer(maskID, { x: 64 });
      expect(ctrl.project.effects.layers[0].x).toBe(64);
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers[0].x).toBe(45);

      // 4. Main track split + delete + mute + trim -> all cleanly undoable!
      ctrl.splitEffectsVideoAt(itemA.id, 2.0);
      expect(ctrl.project.effects.items.find((i) => i.id === itemA.id)!.segments?.length).toBe(2);
      ctrl.deleteEffectsVideoSegment(itemA.id, 1);
      expect(ctrl.project.effects.items.find((i) => i.id === itemA.id)!.segments?.length).toBe(1);
      ctrl.undoEffects(); // restores deleted segment -> 2 segments
      expect(ctrl.project.effects.items.find((i) => i.id === itemA.id)!.segments?.length).toBe(2);
      ctrl.undoEffects(); // restores unsplit -> null / 1 full segment
      expect(ctrl.project.effects.items.find((i) => i.id === itemA.id)!.segments ?? null).toBeNull();

      // 5. Per-video override WYSIWYG: global edit clears conflicting key on active preview video
      ctrl.addEffectsBuiltinLayer('text');
      const textLayer = ctrl.project.effects.layers.find((l) => l.kind === 'text')!;
      ctrl.updateEffectsLayerForVideo(itemA.id, textLayer.id, { y: 82, anchor: 'custom' });
      expect(
        getEffectiveLayerForVideo(
          textLayer,
          ctrl.project.effects.items.find((i) => i.id === itemA.id)!
        ).y
      ).toBe(82);

      // Global update to y=88 should immediately reflect on active video itemA too
      ctrl.updateEffectsLayer(textLayer.id, { y: 88, anchor: 'bottom' });
      const activeAfterGlobal = ctrl.project.effects.items.find((i) => i.id === itemA.id)!;
      expect(
        getEffectiveLayerForVideo(
          ctrl.project.effects.layers.find((l) => l.id === textLayer.id)!,
          activeAfterGlobal
        ).y
      ).toBe(88);

      // Undo global edit restores the per-video override (y=82)
      ctrl.undoEffects();
      const activeAfterUndo = ctrl.project.effects.items.find((i) => i.id === itemA.id)!;
      expect(
        getEffectiveLayerForVideo(
          ctrl.project.effects.layers.find((l) => l.id === textLayer.id)!,
          activeAfterUndo
        ).y
      ).toBe(82);

      // 6. Delete layer & remove video -> both cleanly undoable!
      const countBeforeDel = ctrl.project.effects.layers.length;
      ctrl.deleteEffectsLayer(textLayer.id);
      expect(ctrl.project.effects.layers.length).toBe(countBeforeDel - 1);
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers.length).toBe(countBeforeDel);

      const vidCount = ctrl.project.effects.items.length;
      ctrl.removeEffectsItem(itemA.id);
      expect(ctrl.project.effects.items.length).toBe(vidCount - 1);
      ctrl.undoEffects();
      expect(ctrl.project.effects.items.length).toBe(vidCount);
    } finally {
      ctrl.dispose();
    }
  });

  it('exports edge-clipped mosaic/blur/solid masks + chromakey trimmed-loop video + PNG image + banner + text + SFX via FFmpeg', async () => {
    const info = await inspectEffectOverlay(sampleVideoA);
    const ovInfo = await inspectEffectOverlay(sampleOverlayVideo);

    const videoItem: EffectsVideoItem = {
      id: 'BASE_EDGE',
      name: 'base_drama_A',
      path: sampleVideoA,
      width: info.width,
      height: info.height,
      duration: info.duration,
      audioTrack: info.audioTrackOrdinal,
      sourceBadge: '本地',
      selectedForBatch: true,
      segments: [
        { id: 'S1', start: 0, end: 1.5, muted: false },
        { id: 'S2', start: 2.5, end: 4.0, muted: true }
      ]
    };

    const banner = createDynamicBannerLayer({ existingLayers: [], startTime: 0.2 });
    banner.duration = 2.0;

    const text = createTextDisclaimerLayer({ existingLayers: [banner] });

    // Edge-clipped mosaic mask (partially off left & top edges!)
    const edgeMosaic = createMosaicMaskLayer({
      existingLayers: [banner, text],
      scope: 'template',
      startTime: 0.1,
      duration: 1.2,
      maskStyle: 'mosaic',
      x: 5,
      y: 4,
      width: 36,
      height: 12
    });

    const blurMask = createMosaicMaskLayer({
      existingLayers: [banner, text, edgeMosaic],
      scope: 'template',
      startTime: 1.0,
      duration: 1.2,
      maskStyle: 'blur',
      x: 50,
      y: 50,
      width: 34,
      height: 10
    });

    const solidMask = createMosaicMaskLayer({
      existingLayers: [banner, text, edgeMosaic, blurMask],
      scope: 'template',
      startTime: 1.8,
      duration: 1.0,
      maskStyle: 'solid',
      x: 80,
      y: 70,
      width: 30,
      height: 10
    });

    // Green screen overlay video with trim + loop mode
    const greenOverlay = createMediaEffectLayer({
      name: '绿幕金币',
      mediaPath: sampleOverlayVideo,
      mediaKind: 'video',
      width: ovInfo.width,
      height: ovInfo.height,
      duration: ovInfo.duration,
      hasAlpha: false,
      tags: ['金币雨'],
      existingLayers: [banner, text, edgeMosaic, blurMask, solidMask],
      startTime: 0.2
    });
    greenOverlay.blendMode = '绿幕抠像';
    greenOverlay.playbackMode = '循环铺满（跟随高光）';
    greenOverlay.mediaTrimStart = 0.2;
    greenOverlay.mediaTrimEnd = 1.1;
    greenOverlay.duration = 2.4;

    // PNG sticker image overlay
    const imgSticker = createMediaEffectLayer({
      name: '角标贴纸',
      mediaPath: sampleImagePNG,
      mediaKind: 'image',
      width: 200,
      height: 100,
      duration: 2.0,
      hasAlpha: true,
      tags: ['倒计时'],
      existingLayers: [banner, text, edgeMosaic, blurMask, solidMask, greenOverlay],
      startTime: 0.4
    });

    const sfx = createAudioSFXLayer({
      existingLayers: [banner, text, edgeMosaic, blurMask, solidMask, greenOverlay, imgSticker],
      name: '到账叮咚',
      startTime: 0.3,
      duration: 1.5,
      builtinSoundPack: '清脆金币收银风',
      builtinSFXSlot: '到账提示音'
    });

    const outPath = path.join(tmpDir, 'out_full_qa.mp4');
    await exportEffectsV2MultiLayer({
      videoItem,
      layers: [banner, text, edgeMosaic, blurMask, solidMask, greenOverlay, imgSticker, sfx],
      originalVolume: 0.9,
      smartDucking: true,
      duckingFloorRatio: 0.65,
      aspectFit: '模糊填充',
      resolution: '720×1280 标准竖屏',
      destination: outPath
    });

    expect(fs.existsSync(outPath)).toBe(true);
    const outInfo = await inspectEffectOverlay(outPath);
    expect(outInfo.width).toBe(720);
    expect(outInfo.height).toBe(1280);
    expect(outInfo.duration).toBeGreaterThan(2.6);
    expect(outInfo.duration).toBeLessThan(3.4);
    expect(outInfo.audioTrackOrdinal).not.toBeNull();
  }, 40000);

  it('persists templates, tags, cuts, overrides across restart & runs multi-video batch export + auto-send to Stitch slot', async () => {
    const { ctrl, storageRoot, mediaLibDir } = makeIsolatedController(tmpDir, 'batch-persist');
    try {
      // Seed Media Library effects folder and refresh
      const coinDir = path.join(mediaLibDir, '特效素材', '金币雨');
      fs.mkdirSync(coinDir, { recursive: true });
      fs.copyFileSync(sampleOverlayVideo, path.join(coinDir, 'coin_rain_1.mp4'));
      fs.copyFileSync(sampleImagePNG, path.join(coinDir, 'coin_badge.png'));
      ctrl.refreshMediaLibrary(false);

      const libFiles = ctrl.mediaLibrarySnapshot.effects.files;
      expect(libFiles.length).toBeGreaterThanOrEqual(2);
      const coinVideoFile = libFiles.find((f) => f.fileName === 'coin_rain_1.mp4')!;
      expect(coinVideoFile).toBeDefined();

      // Import 2 videos for batch processing
      await ctrl.importPathsToEffects([sampleVideoA, sampleVideoB]);
      expect(ctrl.project.effects.items).toHaveLength(2);

      // Add layer straight from Media Library pool (should auto-place at center for 金币雨!)
      await ctrl.addEffectsLayerFromMediaFile(coinVideoFile, 0.2);
      const addedMediaLayer = ctrl.project.effects.layers[0];
      expect(addedMediaLayer.anchor).toBe('center');

      // Add banner, text disclaimer, and per-video mosaic mask
      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.2 });
      ctrl.addEffectsBuiltinLayer('text');
      ctrl.addEffectsBuiltinLayer('mosaicMask', { scope: 'videoOnly', startTime: 0.1, duration: 1.5 });

      // Tag & verify library asset + customize tag preset
      ctrl.setEffectsPoolAssetTags('金币雨/coin_rain_1.mp4', ['金币雨', '美区', '爆款']);
      ctrl.toggleEffectsPoolAssetVerified('金币雨/coin_rain_1.mp4');
      ctrl.updateEffectsTagDefaultPreset('爆款', {
        ...resolvePresetForTags(['银行到账']),
        anchor: 'top'
      });

      // Save multi-layer template (saves global template layers = 3, excludes videoOnly mask)
      ctrl.saveEffectsMultiLayerTemplate('QA标准三件套');
      expect(ctrl.library.sharedEffectsTemplates).toHaveLength(1);
      expect(ctrl.library.sharedEffectsTemplates[0].layers).toHaveLength(3);

      // Batch export BOTH videos with tag-pool rotation & auto-send into Stitch slot 0
      const targetSlot = ctrl.project.stitch.slots[0];
      await ctrl.enqueueEffectsV2Batch({
        itemIDs: ctrl.project.effects.items.map((i) => i.id),
        autoSendToStitchSlotID: targetSlot.id,
        tagRotationByLayerID: { [addedMediaLayer.id]: '金币雨' }
      });

      const deadline = Date.now() + 35000;
      while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
      }

      expect(ctrl.issue).toBe('');
      expect(ctrl.project.exports.length).toBe(2);
      expect(targetSlot.items.length).toBe(2);
      for (const exp of ctrl.project.exports) {
        expect(fs.existsSync(exp.path)).toBe(true);
      }

      // Auto-sent Stitch items must store absolute FFmpeg audio stream index (e.g. 1), not audioTrackOrdinal (0),
      // and must render cleanly through renderStitchBatch without "Stream specifier ':0' matches no streams".
      for (const stItem of targetSlot.items) {
        expect(stItem.payload.kind).toBe('videoFile');
        if (stItem.payload.kind === 'videoFile') {
          const probed = await inspectVideo(stItem.payload.path);
          expect(stItem.payload.audioTrack).toBe(probed.audio);
          expect(stItem.payload.audioTrack).toBe(1);
        }
      }
      const stitchAutoOut = path.join(tmpDir, 'auto_sent_stitch_out.mp4');
      await renderStitchBatch({
        tasks: [
          {
            destination: stitchAutoOut,
            slices: resolveStitchItemSlices(targetSlot.items[0], ctrl.project.sources, (fp) =>
              fs.existsSync(fp)
            )
          }
        ],
        resolution: '720×1280 标准竖屏',
        aspectFit: '模糊填充',
        normalizeAudio: true
      });
      const stitchedAutoInfo = await inspectVideo(stitchAutoOut);
      expect(stitchedAutoInfo.audio).not.toBeNull();
      expect(stitchedAutoInfo.duration).toBeGreaterThan(1.5);

      ctrl.dispose();

      // Reload from disk into a fresh StudioController -> verify full persistence roundtrip
      const reloaded = new StudioController({ storageRoot });
      try {
        expect(reloaded.project.effects.items).toHaveLength(2);
        expect(reloaded.project.effects.layers).toHaveLength(4);
        expect(reloaded.library.sharedEffectsTemplates).toHaveLength(1);
        expect(reloaded.library.effectsPoolMeta.assetTags['金币雨/coin_rain_1.mp4']).toEqual([
          '金币雨',
          '美区',
          '爆款'
        ]);
        expect(reloaded.library.effectsPoolMeta.verifiedAssets['金币雨/coin_rain_1.mp4']).toBe(true);
        expect(reloaded.library.effectsPoolMeta.tagPresets['爆款']?.anchor).toBe('top');
        expect(reloaded.project.stitch.slots[0].items.length).toBe(2);
      } finally {
        reloaded.dispose();
      }
    } finally {
      ctrl.dispose();
    }
  }, 45000);

  it('enforces UI layout order (视频 before 特效池), Effects undo routing, and anti-flicker guards', () => {
    const wbSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    // 1. Default left tab is 'videos', and 视频 tab renders before 特效池 tab
    expect(wbSrc).toContain("useState<LeftTab>('videos')");
    const idxVideosBtn = wbSrc.indexOf("onClick={() => setLeftTab('videos')}");
    const idxPoolBtn = wbSrc.indexOf("onClick={() => setLeftTab('pool')}");
    expect(idxVideosBtn).toBeGreaterThan(-1);
    expect(idxPoolBtn).toBeGreaterThan(idxVideosBtn);

    // 2. App.tsx & TopBar.tsx both wire activeModule === 'effects' -> undoEffects / redoEffects
    const appSrc = fs.readFileSync(path.resolve('src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain("active === 'effects'");
    expect(appSrc).toContain('window.dramacut.undoEffects()');
    expect(appSrc).toContain('window.dramacut.redoEffects()');

    const topBarSrc = fs.readFileSync(path.resolve('src/renderer/components/TopBar.tsx'), 'utf8');
    expect(topBarSrc).toContain("activeModule === 'effects'");
    expect(topBarSrc).toContain('snapshot?.canUndoEffects');
    expect(topBarSrc).toContain('window.dramacut.undoEffects()');

    // 3. EffectsStage.tsx uses persistent baseFrameCacheRef and value-keyed rawSegmentsKey (anti-flicker)
    const stageSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(stageSrc).toContain('baseFrameCacheRef');
    expect(stageSrc).toContain('[seekSignal, baseItem?.id, rawSegmentsKey]');
    expect(stageSrc).toContain('useLayoutEffect');

    // 4. Drag-and-drop adding effects is wired across EffectsWorkbench -> EffectsStage & EffectsTimeline
    expect(wbSrc).toContain('EFFECTS_DRAG_MIME');
    expect(wbSrc).toContain('onDropEffectOnStage={handleDropEffectOnStage}');
    expect(wbSrc).toContain('onDropEffectOnTimeline={handleDropEffectOnTimeline}');
    expect(stageSrc).toContain('onDrop={handleStageDrop}');
    expect(stageSrc).toContain('stageDropHover');

    const timelineSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsTimeline.tsx'),
      'utf8'
    );
    expect(timelineSrc).toContain('onDropEffectOnTimeline');
    expect(timelineSrc).toContain('timelineDropTime');
  });

  it('places dragged media & builtin effects at exact canvas drop coords or timeline drop time in 1 atomic undoable step', async () => {
    const { ctrl, mediaLibDir } = makeIsolatedController(tmpDir, 'drag-drop-effects');
    try {
      const coinDir = path.join(mediaLibDir, '特效素材', '金币雨');
      fs.mkdirSync(coinDir, { recursive: true });
      fs.copyFileSync(sampleOverlayVideo, path.join(coinDir, 'drag_coin.mp4'));
      ctrl.refreshMediaLibrary(false);

      const coinFile = ctrl.mediaLibrarySnapshot.effects.files.find(
        (f) => f.fileName === 'drag_coin.mp4'
      )!;
      expect(coinFile).toBeDefined();

      // 1) Simulate dropping media effect onto 9:16 canvas at custom coords (32.5%, 68.0%) at playhead 1.2s
      await ctrl.addEffectsLayerFromMediaFile(coinFile, 1.2, {
        x: 32.5,
        y: 68.0,
        anchor: 'custom'
      });
      expect(ctrl.project.effects.layers).toHaveLength(1);
      expect(ctrl.project.effects.layers[0]).toMatchObject({
        anchor: 'custom',
        x: 32.5,
        y: 68.0,
        startOffset: 1.2
      });
      // Single atomic undo removes it completely
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(0);

      // 2) Simulate dropping builtin dynamic banner onto canvas at (50%, 28%)
      ctrl.addEffectsBuiltinLayer('dynamicBanner', {
        startTime: 2.4,
        x: 50,
        y: 28,
        anchor: 'custom'
      });
      expect(ctrl.project.effects.layers[0]).toMatchObject({
        kind: 'dynamicBanner',
        anchor: 'custom',
        x: 50,
        y: 28,
        startOffset: 2.4
      });

      // 3) Simulate dropping disclaimer text onto timeline at dropTime = 4.6s (uses bottom preset + fromStart at 4.6s)
      ctrl.addEffectsBuiltinLayer('text', {
        startTime: 4.6,
        timingMode: 'fromStart'
      });
      const txtLayer = ctrl.project.effects.layers[1];
      expect(txtLayer).toMatchObject({
        kind: 'text',
        anchor: 'bottom',
        timingMode: 'fromStart',
        startOffset: 4.6
      });
    } finally {
      ctrl.dispose();
    }
  });

  it('self-heals legacy audioTrack=0 and silent video streams in renderStitchBatch', async () => {
    // sampleVideoA has stream 0 = video, stream 1 = audio
    const metaA = await inspectVideo(sampleVideoA);
    expect(metaA.audio).toBe(1);
    expect(await resolveValidAudioStreamIndex(sampleVideoA, 0)).toBe(1);
    expect(await resolveValidAudioStreamIndex(sampleVideoA, 1)).toBe(1);
    expect(await resolveValidAudioStreamIndex(sampleVideoA, null)).toBeNull();

    // Generate a silent (video-only) MP4
    const silentMp4 = path.join(tmpDir, 'silent_only.mp4');
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x223344:s=360x640:r=30:d=1.2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-an',
      silentMp4
    ]);
    expect(await resolveValidAudioStreamIndex(silentMp4, 0)).toBeNull();

    // Stitch with legacy/corrupted audioTrack: 0 on both video+audio and video-only files
    const outPath = path.join(tmpDir, 'stitch_healed.mp4');
    await renderStitchBatch({
      tasks: [
        {
          destination: outPath,
          slices: [
            {
              path: sampleVideoA,
              start: 0,
              duration: 1.0,
              width: metaA.width,
              height: metaA.height,
              audioTrack: 0, // legacy ordinal bug (stream 0 is video!)
              muted: false
            },
            {
              path: silentMp4,
              start: 0,
              duration: 1.0,
              width: 360,
              height: 640,
              audioTrack: 0, // stale index on silent video
              muted: false
            }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '模糊填充',
      normalizeAudio: true
    });

    const outMeta = await inspectVideo(outPath);
    expect(outMeta.width).toBe(720);
    expect(outMeta.height).toBe(1280);
    expect(outMeta.audio).not.toBeNull();
    expect(outMeta.duration).toBeGreaterThan(1.8);
  }, 30000);

  it('computes effect playback speed (0.25x..4x), atempo chains, duration scaling, and track copy/paste math accurately', () => {
    // 1. Playback rate clamping & formatting
    expect(normalizePlaybackRate(undefined)).toBe(1);
    expect(normalizePlaybackRate(0.1)).toBe(0.25);
    expect(normalizePlaybackRate(8)).toBe(4);
    expect(normalizePlaybackRate(1.5)).toBe(1.5);
    expect(formatPlaybackRate(2)).toBe('2x');
    expect(formatPlaybackRate(1.25)).toBe('1.25x');

    // 2. FFmpeg atempo chaining across [0.25, 4.0]
    expect(buildFFmpegAtempoFilter(1.0)).toBeNull();
    expect(buildFFmpegAtempoFilter(1.5)).toBe('atempo=1.5000');
    expect(buildFFmpegAtempoFilter(3.0)).toBe('atempo=2.0,atempo=1.5000');
    expect(buildFFmpegAtempoFilter(4.0)).toBe('atempo=2.0,atempo=2.0000');
    expect(buildFFmpegAtempoFilter(0.25)).toBe('atempo=0.5,atempo=0.5000');

    // 3. Duration scaling on speed change (single play vs loop vs fullDuration vs audio)
    const vidLayer = createMediaEffectLayer({
      name: '金币雨',
      mediaPath: '/tmp/coin.mov',
      mediaKind: 'video',
      width: 720,
      height: 1280,
      duration: 4.0,
      hasAlpha: true,
      tags: ['金币雨'],
      existingLayers: [],
      startTime: 1.0
    });
    expect(computeLayerDurationForSpeedChange(vidLayer, 2.0)).toBe(2.0);
    expect(computeLayerDurationForSpeedChange({ ...vidLayer, playbackRate: 2.0, duration: 2.0 }, 0.5)).toBe(8.0);
    expect(
      computeLayerDurationForSpeedChange(
        { ...vidLayer, playbackMode: '循环铺满（跟随高光）' },
        2.0
      )
    ).toBeUndefined();
    expect(
      computeLayerDurationForSpeedChange({ ...vidLayer, timingMode: 'fullDuration' }, 2.0)
    ).toBeUndefined();

    const sfxLayer = createAudioSFXLayer({
      existingLayers: [vidLayer],
      name: '叮咚',
      startTime: 0.5,
      duration: 2.0
    });
    expect(computeLayerDurationForSpeedChange(sfxLayer, 2.0)).toBe(1.0);
    expect(computeLayerDurationForSpeedChange(sfxLayer, 0.5)).toBe(4.0);

    // 4. Duplicate naming avoids "副本 副本" chains
    expect(nextDuplicateLayerName('金币雨', [{ name: '金币雨' }])).toBe('金币雨 副本');
    expect(
      nextDuplicateLayerName('金币雨 副本', [{ name: '金币雨' }, { name: '金币雨 副本' }])
    ).toBe('金币雨 副本 2');

    // 5. Cloning & pasting at playhead across timing modes & videoOnly owner rebinding
    const videoB: Pick<EffectsVideoItem, 'id' | 'duration' | 'segments' | 'slotSpans'> = {
      id: 'VID_B',
      duration: 20,
      segments: null,
      slotSpans: [
        { id: 's1', name: '槽位1', start: 0, end: 8 },
        { id: 's2', name: '槽位2', start: 8, end: 20 }
      ]
    };

    const lockedSpedUp = {
      ...vidLayer,
      locked: true,
      playbackRate: 2.0,
      duration: 2.0,
      slotBinding: '槽位2'
    };
    const pasted = cloneEffectsLayerForPaste({
      existingLayers: [lockedSpedUp],
      sourceLayer: lockedSpedUp,
      pasteAtTime: 11.5,
      targetVideo: videoB
    });
    expect(pasted.id).not.toBe(lockedSpedUp.id);
    expect(pasted.name).toBe('金币雨 副本');
    expect(pasted.locked).toBe(false);
    expect(pasted.zIndex).toBeGreaterThan(lockedSpedUp.zIndex);
    expect(pasted.playbackRate).toBe(2.0);
    // Same-track paste keeps source trackID
    expect(getLayerTrackID(pasted)).toBe(getLayerTrackID(lockedSpedUp));
    // Relative to slot 2 (starts at 8s): 11.5 - 8 = 3.5s
    expect(pasted.startOffset).toBe(3.5);

    // Pasting again at the SAME occupied time (11.5s) advances cleanly to the next free slot on the SAME track (13.5s -> offset 5.5s)
    const pastedCollision = cloneEffectsLayerForPaste({
      existingLayers: [lockedSpedUp, pasted],
      sourceLayer: lockedSpedUp,
      pasteAtTime: 11.5,
      targetVideo: videoB
    });
    expect(getLayerTrackID(pastedCollision)).toBe(getLayerTrackID(lockedSpedUp));
    expect(pastedCollision.startOffset).toBe(5.5);

    // Grouping all 3 non-overlapping copies collapses them onto ONE single visual track row!
    const groupedRows = groupVisualLayersIntoTracks([lockedSpedUp, pasted, pastedCollision], videoB);
    expect(groupedRows).toHaveLength(1);
    expect(groupedRows[0].clips).toHaveLength(3);
    expect(groupedRows[0].subRowCount).toBe(1);

    // Drag clamping prevents colliding with sibling clips and smoothly jumps into open gaps on the other side
    expect(
      clampDragStartOnTrack({
        siblings: [{ start: 4.0, end: 6.5 }],
        candidateStart: 5.8,
        duration: 2.0,
        scopeStart: 0,
        scopeEnd: 20,
        fallbackStart: 7.0
      })
    ).toBe(6.5);
    expect(
      clampDragStartOnTrack({
        siblings: [{ start: 4.0, end: 6.5 }],
        candidateStart: 2.2,
        duration: 2.0,
        scopeStart: 0,
        scopeEnd: 20,
        fallbackStart: 7.0
      })
    ).toBe(2.0);

    // Non-overlapping slot search falls back to earlier free gap when tail is full
    expect(
      findNonOverlappingTrackSlot({
        occupied: [{ start: 7.5, end: 10.0 }],
        preferredStart: 10.0,
        duration: 2.5,
        scopeStart: 0,
        scopeEnd: 10.0
      })
    ).toBe(5.0);

    const videoOnlyMask = createMosaicMaskLayer({
      existingLayers: [lockedSpedUp, pasted],
      ownerVideoID: 'VID_A',
      scope: 'videoOnly',
      startTime: 1.0
    });
    const pastedMaskOnB = cloneEffectsLayerForPaste({
      existingLayers: [lockedSpedUp, pasted, videoOnlyMask],
      sourceLayer: videoOnlyMask,
      pasteAtTime: 4.2,
      targetVideo: videoB
    });
    expect(pastedMaskOnB.scope).toBe('videoOnly');
    expect(pastedMaskOnB.ownerVideoID).toBe('VID_B');
    expect(pastedMaskOnB.startOffset).toBe(4.2);

    // Full-duration layer fills 100% of track -> spills cleanly to a new track
    const fullDisc = createTextDisclaimerLayer({ existingLayers: [] });
    const pastedFull = cloneEffectsLayerForPaste({
      existingLayers: [fullDisc],
      sourceLayer: fullDisc,
      pasteAtTime: 7.0,
      targetVideo: videoB
    });
    expect(pastedFull.timingMode).toBe('fullDuration');
    expect(pastedFull.startOffset).toBe(0);
    expect(getLayerTrackID(pastedFull)).not.toBe(getLayerTrackID(fullDisc));
  });

  it('supports controller track copy/paste, duplicate, speed Undo/Redo, persistence, and real FFmpeg sped-up/slow-mo export', async () => {
    const { ctrl, storageRoot } = makeIsolatedController(tmpDir, 'copy-paste-speed');
    try {
      // Create a 2s overlay video WITH an audio stream to exercise both setpts video speed & atempo audio speed
      const overlayWithAudio = path.join(tmpDir, 'overlay_speed_audio.mp4');
      await runFFmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x00FF00:s=360x360:r=30:d=2.0',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=660:sample_rate=48000:duration=2.0',
        '-vf',
        'drawbox=x=60:y=60:w=240:h=240:color=0x38DEC2:t=fill',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-shortest',
        overlayWithAudio
      ]);

      await ctrl.importPathsToEffects([sampleVideoA, sampleVideoB]);
      const itemA = ctrl.project.effects.items.find((i) => i.name === 'base_drama_A')!;
      const itemB = ctrl.project.effects.items.find((i) => i.name === 'base_drama_B')!;
      ctrl.selectEffectsItem(itemA.id);

      // 1. Add video overlay layer and adjust speed (slider coalescing + clamping)
      await ctrl.addEffectsLayerFromLocalPaths([overlayWithAudio], 0.2);
      const ovLayer = ctrl.project.effects.layers[0];
      expect(ovLayer.playbackRate).toBe(1.0);

      ctrl.updateEffectsLayer(ovLayer.id, { playbackRate: 1.5, duration: 1.33 });
      ctrl.updateEffectsLayer(ovLayer.id, { playbackRate: 2.0, duration: 1.0 });
      expect(ctrl.project.effects.layers[0].playbackRate).toBe(2.0);
      expect(ctrl.project.effects.layers[0].duration).toBe(1.0);

      // Undo coalesced slider drag reverts straight back to 1.0x
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers[0].playbackRate).toBe(1.0);
      ctrl.redoEffects();
      expect(ctrl.project.effects.layers[0].playbackRate).toBe(2.0);

      // 2. Copy & paste at new playhead (1.8s) -> lands on the SAME track as ovLayer!
      const copiedSnap = structuredClone(ctrl.project.effects.layers[0]);
      ctrl.pasteEffectsLayer(copiedSnap, { pasteAtTime: 1.8 });
      expect(ctrl.project.effects.layers).toHaveLength(2);
      const pasted = ctrl.project.effects.layers[1];
      expect(pasted.name).toBe('overlay_speed_audio 副本');
      expect(pasted.startOffset).toBe(1.8);
      expect(pasted.playbackRate).toBe(2.0);
      expect(getLayerTrackID(pasted)).toBe(getLayerTrackID(ovLayer));
      expect(ctrl.project.effects.selectedLayerID).toBe(pasted.id);

      // Undo removes pasted clip cleanly; Redo restores it on the same track
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(1);
      ctrl.redoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(2);
      expect(getLayerTrackID(ctrl.project.effects.layers[1])).toBe(getLayerTrackID(ovLayer));

      // 3. Duplicate places non-overlapping copy on the SAME track + preserves per-video override WYSIWYG
      ctrl.updateEffectsLayerForVideo(itemA.id, ovLayer.id, { x: 30, playbackRate: 0.5 });
      ctrl.duplicateEffectsLayer(ovLayer.id);
      expect(ctrl.project.effects.layers).toHaveLength(3);
      const dup = ctrl.project.effects.layers[2];
      expect(dup.x).toBe(30);
      expect(dup.playbackRate).toBe(0.5);
      // ovLayer is [0.2..1.2], pasted is [1.8..2.8] -> same-track duplicate advances cleanly to 2.8s!
      expect(getLayerTrackID(dup)).toBe(getLayerTrackID(ovLayer));
      expect(dup.startOffset).toBe(2.8);

      // All 3 visual copies belong to ONE single visual track row!
      const visualRowsBeforeNewTrack = groupVisualLayersIntoTracks(
        ctrl.project.effects.layers.filter((l) => isLayerVisibleOnVideo(l, itemA)),
        itemA
      );
      expect(visualRowsBeforeNewTrack).toHaveLength(1);
      expect(visualRowsBeforeNewTrack[0].clips).toHaveLength(3);
      expect(visualRowsBeforeNewTrack[0].subRowCount).toBe(1);

      // Explicit new-track in-place overlay duplicate keeps original timing on a separate track
      ctrl.duplicateEffectsLayer(ovLayer.id, { newTrack: true });
      const newTrackDup = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(newTrackDup.startOffset).toBe(ovLayer.startOffset);
      expect(getLayerTrackID(newTrackDup)).not.toBe(getLayerTrackID(ovLayer));
      // Undo removes the extra new-track duplicate so subsequent assertions stay lean
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(3);

      // Track-level z-order swap moves ALL clips of a multi-clip track cleanly above/below another track
      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.5 });
      const bannerLayer = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(bannerLayer.zIndex).toBeGreaterThan(dup.zIndex);
      ctrl.reorderEffectsLayerZ(ovLayer.id, 'up');
      const afterUpBanner = ctrl.project.effects.layers.find((l) => l.id === bannerLayer.id)!;
      const afterUpTrackClips = ctrl.project.effects.layers.filter(
        (l) => getLayerTrackID(l) === getLayerTrackID(ovLayer)
      );
      expect(afterUpTrackClips.every((c) => c.zIndex > afterUpBanner.zIndex)).toBe(true);

      // Track-level visibility / lock / detach / delete + Undo work atomically
      const sharedTrackID = getLayerTrackID(ovLayer);
      ctrl.updateEffectsTrack(sharedTrackID, { visible: false, locked: true });
      expect(
        ctrl.project.effects.layers
          .filter((l) => getLayerTrackID(l) === sharedTrackID)
          .every((l) => !l.visible && l.locked)
      ).toBe(true);
      ctrl.undoEffects();
      expect(
        ctrl.project.effects.layers
          .filter((l) => getLayerTrackID(l) === sharedTrackID)
          .every((l) => l.visible && !l.locked)
      ).toBe(true);

      ctrl.detachEffectsLayerToNewTrack(dup.id);
      const detachedDup = ctrl.project.effects.layers.find((l) => l.id === dup.id)!;
      expect(getLayerTrackID(detachedDup)).not.toBe(sharedTrackID);
      ctrl.undoEffects();
      expect(
        getLayerTrackID(ctrl.project.effects.layers.find((l) => l.id === dup.id)!)
      ).toBe(sharedTrackID);

      // Save & re-apply template preserves shared track grouping with fresh track IDs
      ctrl.saveEffectsMultiLayerTemplate('同轨模板QA');
      const savedTpl = ctrl.library.sharedEffectsTemplates![0];
      ctrl.deleteEffectsTrack(sharedTrackID);
      expect(
        ctrl.project.effects.layers.filter((l) => getLayerTrackID(l) === sharedTrackID)
      ).toHaveLength(0);
      ctrl.undoEffects();
      expect(
        ctrl.project.effects.layers.filter((l) => getLayerTrackID(l) === sharedTrackID)
      ).toHaveLength(3);
      ctrl.deleteEffectsLayer(bannerLayer.id);

      // Verify applying saved template keeps the 3 overlay clips on ONE fresh remapped track
      ctrl.applyEffectsMultiLayerTemplate(savedTpl.id);
      const tplOverlays = ctrl.project.effects.layers.filter((l) => l.kind === 'media');
      expect(tplOverlays).toHaveLength(3);
      expect(new Set(tplOverlays.map((l) => getLayerTrackID(l))).size).toBe(1);
      expect(getLayerTrackID(tplOverlays[0])).not.toBe(sharedTrackID);
      // Undo template apply to restore exact layers for FFmpeg export below
      ctrl.undoEffects();

      // Switch to itemB & paste a videoOnly mask -> binds ownerVideoID to itemB
      ctrl.addEffectsBuiltinLayer('mosaicMask', { scope: 'videoOnly', startTime: 0.3 });
      const maskA = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      ctrl.selectEffectsItem(itemB.id);
      ctrl.pasteEffectsLayer(maskA, { pasteAtTime: 1.1 });
      const maskB = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(maskB.ownerVideoID).toBe(itemB.id);
      expect(maskB.startOffset).toBe(1.1);

      // 4. Add sped-up (3x) and slow-mo (0.25x) SFX layers & export via real FFmpeg!
      ctrl.selectEffectsItem(itemA.id);
      ctrl.addEffectsBuiltinLayer('audio', { startTime: 0.2, duration: 0.8, name: '快放音效' });
      const fastSfx = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      ctrl.updateEffectsLayer(fastSfx.id, { playbackRate: 3.0 });

      ctrl.addEffectsBuiltinLayer('audio', { startTime: 1.2, duration: 2.2, name: '慢放音效' });
      const slowSfx = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      ctrl.updateEffectsLayer(slowSfx.id, { playbackRate: 0.25 });

      // Configure looped slow-mo on the pasted overlay video as well
      ctrl.updateEffectsLayer(pasted.id, {
        blendMode: '绿幕抠像',
        playbackMode: '循环铺满（跟随高光）',
        playbackRate: 0.5,
        mediaTrimStart: 0.2,
        mediaTrimEnd: 1.2,
        duration: 2.0
      });

      const outSpeedPath = path.join(tmpDir, 'out_speed_copy_qa.mp4');
      await exportEffectsV2MultiLayer({
        videoItem: ctrl.project.effects.items.find((i) => i.id === itemA.id)!,
        layers: ctrl.project.effects.layers,
        originalVolume: 0.85,
        smartDucking: true,
        duckingFloorRatio: 0.65,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: outSpeedPath
      });
      expect(fs.existsSync(outSpeedPath)).toBe(true);
      const speedOutInfo = await inspectEffectOverlay(outSpeedPath);
      expect(speedOutInfo.width).toBe(720);
      expect(speedOutInfo.height).toBe(1280);
      expect(speedOutInfo.duration).toBeGreaterThan(3.5);
      expect(speedOutInfo.audioTrackOrdinal).not.toBeNull();

      ctrl.dispose();

      // 5. Persistence roundtrip preserves playbackRate, trackID & pasted layers
      const reloaded = new StudioController({ storageRoot });
      try {
        const reloadedFast = reloaded.project.effects.layers.find((l) => l.name === '快放音效');
        const reloadedSlow = reloaded.project.effects.layers.find((l) => l.name === '慢放音效');
        const reloadedOrig = reloaded.project.effects.layers.find(
          (l) => l.name === 'overlay_speed_audio'
        );
        const reloadedPasted = reloaded.project.effects.layers.find(
          (l) => l.name === 'overlay_speed_audio 副本'
        );
        expect(reloadedFast?.playbackRate).toBe(3.0);
        expect(reloadedSlow?.playbackRate).toBe(0.25);
        expect(reloadedPasted?.playbackRate).toBe(0.5);
        expect(getLayerTrackID(reloadedPasted!)).toBe(getLayerTrackID(reloadedOrig!));
      } finally {
        reloaded.dispose();
      }

      // 6. UI wiring checks for same-track copy/paste, track controls & speed controls
      const wbSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
        'utf8'
      );
      const tlSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsTimeline.tsx'),
        'utf8'
      );
      const stageSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsStage.tsx'),
        'utf8'
      );
      expect(wbSrc).toContain('effectsLayerClipboard');
      expect(wbSrc).toContain('pasteEffectsLayer');
      expect(wbSrc).toContain('duplicateEffectsLayer');
      expect(wbSrc).toContain('detachEffectsLayerToNewTrack');
      expect(wbSrc).toContain('deleteEffectsTrack');
      expect(wbSrc).toContain('特效倍速');
      expect(wbSrc).toContain('音效倍速');
      expect(wbSrc).toContain("window.addEventListener('copy'");
      expect(wbSrc).toContain("window.addEventListener('paste'");
      expect(tlSrc).toContain('groupVisualLayersIntoTracks');
      expect(tlSrc).toContain('onCopyLayer');
      expect(tlSrc).toContain('onPasteLayer');
      expect(tlSrc).toContain('onDuplicateLayer');
      expect(tlSrc).toContain('onDuplicateLayerNewTrack');
      expect(tlSrc).toContain('onDetachLayerToNewTrack');
      expect(tlSrc).toContain('formatPlaybackRate');
      expect(stageSrc).toContain('ovV.playbackRate');
      expect(stageSrc).toContain('audio.playbackRate');
    } finally {
      ctrl.dispose();
    }
  }, 45000);

  it('computes main-track segment speed, left-edge layer trim, layer splitting, motion presets, and keyframes accurately', () => {
    const video: EffectsVideoItem = {
      id: 'V_SPEED',
      name: 'speed_base',
      path: '/tmp/speed_base.mp4',
      width: 720,
      height: 1280,
      duration: 8.0,
      sourceBadge: '本地',
      selectedForBatch: true,
      segments: [
        { id: 'S1', start: 0, end: 4, muted: false, playbackRate: 2.0 }, // 2.0s on timeline
        { id: 'S2', start: 4, end: 8, muted: false, playbackRate: 0.5 } // 8.0s on timeline
      ]
    };

    // 1. Main segment effective duration & timelineToSourceTime
    expect(getEffectiveVideoDuration(video)).toBe(10.0);
    const m1 = timelineToSourceTime(video.segments!, 1.0);
    expect(m1.segmentIndex).toBe(0);
    expect(m1.sourceTime).toBeCloseTo(2.0, 2);
    expect(m1.playbackRate).toBe(2.0);

    const m2 = timelineToSourceTime(video.segments!, 6.0); // 4s into S2 at 0.5x => +2s source => 6.0s
    expect(m2.segmentIndex).toBe(1);
    expect(m2.sourceTime).toBeCloseTo(6.0, 2);
    expect(m2.playbackRate).toBe(0.5);

    // Splitting S2 at timeline 6.0s splits at source 6.0s and preserves 0.5x on both halves
    const splitRes = splitVideoSegmentsAt(video.segments!, 6.0);
    expect(splitRes.didSplit).toBe(true);
    expect(splitRes.segments).toHaveLength(3);
    expect(splitRes.segments[1]).toMatchObject({ start: 4, end: 6, playbackRate: 0.5 });
    expect(splitRes.segments[2]).toMatchObject({ start: 6, end: 8, playbackRate: 0.5 });

    const spedSegs = setVideoSegmentPlaybackRate(splitRes.segments, 0, 1.25);
    expect(spedSegs[0].playbackRate).toBe(1.25);

    // 2. Effect layer left-edge trim advances mediaTrimStart by delta * playbackRate and shifts keyframes
    const ovLayer = createMediaEffectLayer({
      name: '特效视频',
      mediaPath: '/tmp/fx.mp4',
      mediaKind: 'video',
      width: 360,
      height: 360,
      duration: 6.0,
      hasAlpha: true,
      tags: ['金币雨'],
      existingLayers: [],
      startTime: 1.0
    });
    ovLayer.playbackRate = 2.0;
    ovLayer.duration = 3.0;
    ovLayer.keyframes = upsertLayerKeyframe(
      upsertLayerKeyframe([], { time: 0.5, x: 30, y: 30, width: 40, height: 20, scale: 1, opacity: 1 }),
      { time: 2.5, x: 70, y: 60, width: 40, height: 20, scale: 1.2, opacity: 0.8 }
    );

    const leftTrimPatch = trimEffectsLayerLeftEdge(ovLayer, video, 1.5); // delta = +0.5s
    expect(leftTrimPatch).not.toBeNull();
    expect(leftTrimPatch!.startOffset).toBe(1.5);
    expect(leftTrimPatch!.duration).toBe(2.5);
    expect(leftTrimPatch!.mediaTrimStart).toBeCloseTo(1.0, 2); // 0.5s * 2.0x = 1.0s
    expect(leftTrimPatch!.keyframes![0].time).toBeCloseTo(0, 2);
    expect(leftTrimPatch!.keyframes![1].time).toBeCloseTo(2.0, 2);

    // 3. Playhead split on keyframed single-play video layer
    const splitLayer = splitEffectsLayerAt(ovLayer, video, 2.5, [ovLayer]); // 1.5s into layer
    expect(splitLayer.didSplit).toBe(true);
    expect(splitLayer.leftPatch!.duration).toBe(1.5);
    expect(splitLayer.rightLayer!.startOffset).toBe(2.5);
    expect(splitLayer.rightLayer!.duration).toBe(1.5);
    expect(splitLayer.rightLayer!.mediaTrimStart).toBeCloseTo(3.0, 2); // 1.5s * 2.0x
    expect(splitLayer.rightLayer!.keyframes![0].time).toBe(0);
    // Midpoint between (0.5s: x=30) and (2.5s: x=70) at localT=1.5s => x=50!
    expect(splitLayer.rightLayer!.keyframes![0].x).toBeCloseTo(50, 1);
    // Split pieces stay on the SAME track!
    expect(getLayerTrackID(splitLayer.rightLayer!)).toBe(getLayerTrackID(ovLayer));

    // 4. Entry/exit motion & keyframe evaluation + FFmpeg motion spec
    const banner = createDynamicBannerLayer({ existingLayers: [], startTime: 1.0 });
    banner.duration = 4.0;
    banner.enterAnim = 'slideTop';
    banner.exitAnim = 'fade';
    banner.animDuration = 0.5;
    const bRng = resolveLayerTimeRange(banner, video);
    const atEntryStart = evaluateLayerTransformAtTime(banner, bRng, 1.0);
    const atSteady = evaluateLayerTransformAtTime(banner, bRng, 2.5);
    const atExitMid = evaluateLayerTransformAtTime(banner, bRng, 4.75);
    expect(atEntryStart.y).toBeLessThan(atSteady.y - 10);
    expect(atEntryStart.opacity).toBeLessThan(0.1);
    expect(atSteady.y).toBeCloseTo(banner.y, 1);
    expect(atExitMid.opacity).toBeGreaterThan(0.1);
    expect(atExitMid.opacity).toBeLessThan(0.95);

    const kfsRemoved = removeLayerKeyframeNear(ovLayer.keyframes, 0.5);
    expect(kfsRemoved).toHaveLength(1);

    const motionSpec = buildLayerFFmpegMotionSpec(ovLayer, resolveLayerTimeRange(ovLayer, video), 720, 1280);
    expect(motionSpec.animated).toBe(true);
    expect(motionSpec.needsDynamicScale).toBe(true);
    expect(motionSpec.cxExpr).toContain('if(lte(t');
  });

  it('supports controller main-segment speed, layer splitting, waveform extraction, and real FFmpeg export of animated/keyframed layers + sped-up main segments', async () => {
    const { ctrl } = makeIsolatedController(tmpDir, 'p0-batch2-full');
    try {
      await ctrl.importPathsToEffects([sampleVideoA]);
      const itemA = ctrl.project.effects.items[0];
      expect(itemA).toBeDefined();
      ctrl.selectEffectsItem(itemA.id);

      // 1. Timeline audio waveform extraction & cache hit
      const wf1 = await ctrl.getTimelineWaveform(sampleVideoA, 64);
      expect(wf1.length).toBe(64);
      expect(wf1.every((v) => v >= 0.06 && v <= 1)).toBe(true);
      const wf2 = await ctrl.getTimelineWaveform(sampleVideoA, 64);
      expect(wf2).toEqual(wf1);

      // Silent video yields empty waveform cleanly
      const silentVid = path.join(tmpDir, 'silent_wf_test.mp4');
      await runFFmpeg([
        '-y',
        '-f',
        'lavfi',
        '-i',
        'color=c=0x111111:s=360x640:r=30:d=1',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-an',
        silentVid
      ]);
      expect(await ctrl.getTimelineWaveform(silentVid, 32)).toEqual([]);

      // 2. Main video split + per-segment speed: seg0 (0..2s @ 2x -> 1s) + seg1 (2..4s @ 0.5x -> 4s) = 5s
      ctrl.splitEffectsVideoAt(itemA.id, 2.0);
      ctrl.setEffectsVideoSegmentSpeed(itemA.id, 0, 2.0);
      ctrl.setEffectsVideoSegmentSpeed(itemA.id, 1, 0.5);
      const updatedItem = ctrl.project.effects.items.find((i) => i.id === itemA.id)!;
      expect(getEffectiveVideoDuration(updatedItem)).toBeCloseTo(5.0, 1);

      // Undo reverts seg1 speed cleanly
      ctrl.undoEffects();
      expect(
        getEffectiveVideoDuration(ctrl.project.effects.items.find((i) => i.id === itemA.id)!)
      ).toBeCloseTo(3.0, 1);
      ctrl.redoEffects();
      expect(
        getEffectiveVideoDuration(ctrl.project.effects.items.find((i) => i.id === itemA.id)!)
      ).toBeCloseTo(5.0, 1);

      // 3. Add moving keyframed mosaic mask, blur mask, solid mask, animated banner, animated text, animated PNG, animated video
      ctrl.addEffectsBuiltinLayer('mosaicMask', {
        scope: 'template',
        startTime: 0.2,
        duration: 2.4,
        maskStyle: 'mosaic',
        x: 25,
        y: 25,
        width: 28,
        height: 10
      });
      const mosaicId = ctrl.project.effects.layers[0].id;
      ctrl.updateEffectsLayer(mosaicId, {
        enterAnim: 'fade',
        animDuration: 0.3,
        keyframes: [
          { id: 'K1', time: 0, x: 25, y: 25, width: 28, height: 10, scale: 1, opacity: 1 },
          { id: 'K2', time: 2.0, x: 75, y: 65, width: 28, height: 10, scale: 1, opacity: 1 }
        ]
      });

      // Split the keyframed mosaic mask at playhead 1.2s -> 2 layers, atomic undo/redo!
      ctrl.splitEffectsLayerAt(mosaicId, 1.2);
      expect(ctrl.project.effects.layers).toHaveLength(2);
      ctrl.undoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(1);
      ctrl.redoEffects();
      expect(ctrl.project.effects.layers).toHaveLength(2);

      // Add animated dynamic banner (slideTop enter + fade exit) & pop text
      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.4, duration: 2.6 });
      const bannerId = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1].id;
      ctrl.updateEffectsLayer(bannerId, { enterAnim: 'slideTop', exitAnim: 'fade', animDuration: 0.35 });

      ctrl.addEffectsBuiltinLayer('text', { startTime: 0.5, timingMode: 'fromStart' });
      const textId = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1].id;
      ctrl.updateEffectsLayer(textId, {
        duration: 2.5,
        enterAnim: 'pop',
        exitAnim: 'slideBottom',
        animDuration: 0.3
      });

      // Animated solid mask + animated PNG + animated video overlay
      ctrl.addEffectsBuiltinLayer('mosaicMask', {
        scope: 'template',
        startTime: 2.2,
        duration: 1.5,
        maskStyle: 'solid',
        x: 50,
        y: 45,
        width: 30,
        height: 8
      });
      const solidId = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1].id;
      ctrl.updateEffectsLayer(solidId, { enterAnim: 'fade', exitAnim: 'fade', animDuration: 0.25 });

      await ctrl.addEffectsLayerFromLocalPaths([sampleImagePNG, sampleOverlayVideo], 0.6);
      const pngLayer = ctrl.project.effects.layers.find((l) => l.mediaPath === sampleImagePNG)!;
      const vidLayer = ctrl.project.effects.layers.find((l) => l.mediaPath === sampleOverlayVideo)!;
      ctrl.updateEffectsLayer(pngLayer.id, {
        duration: 2.0,
        enterAnim: 'pop',
        exitAnim: 'fade',
        animDuration: 0.3
      });
      ctrl.updateEffectsLayer(vidLayer.id, {
        blendMode: '绿幕抠像',
        duration: 1.4,
        enterAnim: 'fade',
        exitAnim: 'fade',
        animDuration: 0.25
      });

      // 4. Real FFmpeg export combining sped-up/slowed-down main segments + moving keyframed masks + animated overlays
      const outPath = path.join(tmpDir, 'out_p0_batch2_qa.mp4');
      await exportEffectsV2MultiLayer({
        videoItem: ctrl.project.effects.items.find((i) => i.id === itemA.id)!,
        layers: ctrl.project.effects.layers,
        originalVolume: 0.85,
        smartDucking: true,
        duckingFloorRatio: 0.65,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: outPath
      });
      expect(fs.existsSync(outPath)).toBe(true);
      const outInfo = await inspectEffectOverlay(outPath);
      expect(outInfo.width).toBe(720);
      expect(outInfo.height).toBe(1280);
      // 2s@2x (1s) + 2s@0.5x (4s) = ~5.0s!
      expect(outInfo.duration).toBeGreaterThan(4.5);
      expect(outInfo.duration).toBeLessThan(5.5);
      expect(outInfo.audioTrackOrdinal).not.toBeNull();

      // 5. UI wiring checks for P0 batch 2 features
      const wbSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsWorkbench.tsx'),
        'utf8'
      );
      const tlSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsTimeline.tsx'),
        'utf8'
      );
      const stageSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsStage.tsx'),
        'utf8'
      );
      expect(wbSrc).toContain('出入场动效与关键帧');
      expect(wbSrc).toContain('setEffectsVideoSegmentSpeed');
      expect(wbSrc).toContain('splitEffectsLayerAt');
      expect(tlSrc).toContain('resizeLeft');
      expect(tlSrc).toContain('WaveformStrip');
      expect(tlSrc).toContain('getTimelineWaveform');
      expect(tlSrc).toContain('onSetMainSegmentSpeed');
      expect(tlSrc).toContain('onSplitLayer');
      expect(stageSrc).toContain('evaluateLayerTransformAtTime');
      expect(stageSrc).toContain('baseV.playbackRate');
    } finally {
      ctrl.dispose();
    }
  }, 50000);

  it('handles SRT roundtrip, montage & sped-up segment dialogue remapping, patchSelected mode, and ffconcat planning', () => {
    // 1. SRT parse + bilingual export + onlyEnabled filtering
    const sampleSRT = [
      '\uFEFF1',
      '00:00:00,500 --> 00:00:02,200',
      '你竟敢当众羞辱我？',
      '',
      '2',
      '00:00:02,600 --> 00:00:05,100',
      '今天我就让你知道我是谁！',
      ''
    ].join('\r\n');

    const cuesAddAll = parseSRTToSubtitleCues(sampleSRT, 'addAll');
    expect(cuesAddAll).toHaveLength(2);
    expect(cuesAddAll[0].enabled).toBe(true);
    expect(cuesAddAll[0].coverOriginal).toBe(false);
    expect(cuesAddAll[0].start).toBeCloseTo(0.5, 2);
    expect(cuesAddAll[0].end).toBeCloseTo(2.2, 2);
    expect(cuesAddAll[0].originalText).toBe('你竟敢当众羞辱我？');

    // Add translation & export bilingual SRT
    cuesAddAll[0].translation = 'How dare you humiliate me in public?';
    cuesAddAll[1].translation = 'Today you will know who I really am!';
    const bilingualSRT = formatSubtitleCuesToSRT(cuesAddAll, 'bilingual', true);
    expect(bilingualSRT).toContain('00:00:00,500 --> 00:00:02,200');
    expect(bilingualSRT).toContain('你竟敢当众羞辱我？\nHow dare you humiliate me in public?');

    // 2. PatchSelected mode: untouched cues become enabled:false + coverOriginal:true; edited cues stay enabled:true!
    cuesAddAll[1].text = '今天让你见识真正的实力！';
    const patched = applySubtitleWorkModeToCues(cuesAddAll, 'patchSelected');
    expect(patched[0].enabled).toBe(false);
    expect(patched[0].coverOriginal).toBe(true);
    expect(patched[1].enabled).toBe(true);
    expect(patched[1].coverOriginal).toBe(true);

    // onlyEnabled SRT export exports ONLY the patched cue
    const patchedOnlySRT = formatSubtitleCuesToSRT(patched, 'original', true);
    expect(patchedOnlySRT).not.toContain('你竟敢当众羞辱我');
    expect(patchedOnlySRT).toContain('今天让你见识真正的实力！');

    // 3. Smart cue split at punctuation
    const longCue = createSubtitleCue({
      start: 1.0,
      end: 5.0,
      text: '别走，我有重要的话告诉你！',
      coverOriginal: true
    });
    const splitRes = splitSubtitleCueAt(longCue, 2.2);
    expect(splitRes.didSplit).toBe(true);
    expect(splitRes.left?.end).toBeCloseTo(2.2, 2);
    expect(splitRes.right?.start).toBeCloseTo(2.2, 2);
    expect(splitRes.left?.text).toBe('别走，');
    expect(splitRes.right?.text).toBe('我有重要的话告诉你！');

    // 4. Montage dialogue remapping across 2 clips
    const fakeSources: Source[] = [
      {
        id: 'SRC1',
        path: '/tmp/ep1.mp4',
        hash: 'h1',
        duration: 20,
        width: 720,
        height: 1280,
        tracks: [],
        audio: 1,
        episode: 1,
        forcedLanguage: '',
        segments: [
          { start: 1.0, end: 3.0, text: '片头无关对白', translations: {} },
          { start: 5.0, end: 8.0, text: '第一段高光台词', translations: { en: 'First highlight line' } }
        ],
        languages: ['zh'],
        through: 20,
        proposed: null,
        visualThrough: 20,
        reviewed: [],
        highlights: [],
        error: null,
        voiceCost: 0,
        bailianTask: null,
        aiCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        analysisRevision: 0,
        displaySuffix: ''
      }
    ];
    const fakeClips: Clip[] = [
      {
        id: 'C1',
        source: 'SRC1',
        pick: { start: 4.5, end: 8.5, kind: 'hook', reason: 'r', score: 95, role: 'hook' }
      },
      {
        id: 'C2',
        source: 'SRC1',
        pick: { start: 0.5, end: 3.5, kind: 'conflict', reason: 'r2', score: 88, role: 'conflict' }
      }
    ];
    const remappedMontage = remapMontageDialoguesToSubtitleCues(fakeClips, fakeSources, 'en', 'addAll');
    expect(remappedMontage).toHaveLength(2);
    expect(remappedMontage[0].text).toBe('第一段高光台词');
    expect(remappedMontage[0].translation).toBe('First highlight line');
    expect(remappedMontage[0].start).toBeCloseTo(0.5, 2);
    expect(remappedMontage[0].end).toBeCloseTo(3.5, 2);
    expect(remappedMontage[1].text).toBe('片头无关对白');
    expect(remappedMontage[1].start).toBeCloseTo(4.5, 2);
    expect(remappedMontage[1].end).toBeCloseTo(6.5, 2);

    // 5. Raw ASR dialogues remapped onto a cut & 2x sped-up EffectsVideoItem
    const rawDialogues: Dialogue[] = [
      { start: 0.2, end: 1.8, text: '第一句', translations: {} },
      { start: 2.0, end: 4.0, text: '第二句加速', translations: {} }
    ];
    const spedVideo: Pick<EffectsVideoItem, 'duration' | 'segments'> = {
      duration: 5.0,
      segments: [
        { id: 'S1', start: 0, end: 2.0, muted: false, playbackRate: 1.0 },
        { id: 'S2', start: 2.0, end: 4.0, muted: false, playbackRate: 2.0 }
      ]
    };
    const remappedRaw = remapRawDialoguesToEffectsTimeline(rawDialogues, spedVideo, 'patchSelected');
    expect(remappedRaw).toHaveLength(2);
    expect(remappedRaw[0].start).toBeCloseTo(0.2, 2);
    expect(remappedRaw[0].end).toBeCloseTo(1.8, 2);
    expect(remappedRaw[0].enabled).toBe(false);
    expect(remappedRaw[0].coverOriginal).toBe(true);
    // 2.0..4.0 at 2x speed maps to timeline 2.0..3.0!
    expect(remappedRaw[1].start).toBeCloseTo(2.0, 2);
    expect(remappedRaw[1].end).toBeCloseTo(3.0, 2);

    // 6. ffconcat timeline planner + cover box pixel rect + missing font detection
    const subCfg = { ...defaultEffectsSubtitleConfig(), fontId: 'custom_missing.ttf', fontLabel: '缺失字体' };
    const timeline = buildSubtitleConcatTimeline(cuesAddAll, subCfg, 6.0);
    expect(timeline.map((s) => s.kind)).toEqual(['empty', 'cue', 'empty', 'cue', 'empty']);
    const sumDur = timeline.reduce((acc, s) => acc + s.duration, 0);
    expect(sumDur).toBeCloseTo(6.0, 1);

    const coverBox = resolveSubtitleCoverBox({ coverBox: { x: 50, y: 82, width: 70, height: 10 } }, subCfg);
    const pxRect = resolveSubtitleCoverPixelRect(coverBox, 720, 1280);
    expect(pxRect.width % 2).toBe(0);
    expect(pxRect.height % 2).toBe(0);
    expect(pxRect.x).toBeGreaterThanOrEqual(0);
    expect(pxRect.y).toBeGreaterThanOrEqual(0);

    const missingFonts = findMissingFontsInLayers(
      [],
      [{ id: 'V1', subtitleCues: cuesAddAll } as EffectsVideoItem],
      [],
      ['V1'],
      subCfg
    );
    expect(missingFonts).toHaveLength(1);
    expect(missingFonts[0].fontId).toBe('custom_missing.ttf');
    expect(missingFonts[0].layerNames).toContain('字幕轨');
  });

  it('supports subtitle CRUD, SRT I/O, AI ASR transcription queue, persistence, and real FFmpeg burn-in + partial cover mask export', async () => {
    const fakeRunner = new AnalysisRunner();
    fakeRunner.transcribeAudioOnly = async () => [
      { start: 0.2, end: 1.4, text: '原字幕第一句', translations: {} },
      { start: 1.6, end: 3.1, text: '原字幕需要修改', translations: {} }
    ];

    const storageRoot = path.join(tmpDir, 'sub-qa-storage');
    const exportDir = path.join(tmpDir, 'sub-qa-exports');
    const mediaLibDir = path.join(tmpDir, 'sub-qa-medialib');
    fs.mkdirSync(storageRoot, { recursive: true });
    fs.mkdirSync(exportDir, { recursive: true });
    fs.mkdirSync(mediaLibDir, { recursive: true });
    const prefs = loadPreferences(storageRoot);
    savePreferences(
      {
        ...prefs,
        voiceSettings: { ...prefs.voiceSettings, provider: 'Groq' },
        displaySettings: {
          ...prefs.displaySettings,
          exportFolderPath: exportDir,
          mediaLibraryFolderPath: mediaLibDir
        }
      },
      storageRoot
    );

    const ctrl = new StudioController({ storageRoot, analysisRunner: fakeRunner });
    try {
      ctrl.secrets.set('Groq', 'gsk-fake-test-key');
      await ctrl.importPathsToEffects([sampleVideoA]);
      const item = ctrl.project.effects.items[0];
      expect(item).toBeDefined();

      // 1. Run AI ASR transcription in patchSelected mode (for videos that already have burned-in subtitles!)
      ctrl.enqueueTranscribeEffectsSubtitles(item.id, 'patchSelected');
      const deadline = Date.now() + 15000;
      while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 80));
      }
      expect(ctrl.issue).toBe('');
      const transcribedItem = ctrl.project.effects.items.find((i) => i.id === item.id)!;
      expect(transcribedItem.subtitleCues).toHaveLength(2);
      // Initially untouched in patchSelected mode!
      expect(transcribedItem.subtitleCues![0].enabled).toBe(false);
      expect(transcribedItem.subtitleCues![0].coverOriginal).toBe(true);
      expect(transcribedItem.subtitleCues![1].enabled).toBe(false);

      // 2. Patch ONLY sentence #2 + add a blank erase-only cover patch with custom coverBox + undo/redo
      const cue2 = transcribedItem.subtitleCues![1];
      ctrl.updateEffectsSubtitleCue(item.id, cue2.id, {
        text: '替换后的新台词',
        enabled: true,
        coverOriginal: true
      });
      const eraseRes = ctrl.addEffectsSubtitleCue(item.id, {
        start: 3.2,
        end: 3.8,
        text: '',
        coverOriginal: true,
        enabled: true
      });
      expect(eraseRes.createdCueID).toBeTruthy();
      ctrl.updateEffectsSubtitleCue(item.id, eraseRes.createdCueID!, {
        coverBox: { x: 50, y: 74, width: 66, height: 9 }
      });
      expect(ctrl.project.effects.items[0].subtitleCues).toHaveLength(3);

      // Undo removes the custom coverBox edit (or add) cleanly
      ctrl.undoEffects();
      ctrl.redoEffects();
      expect(ctrl.project.effects.items[0].subtitleCues).toHaveLength(3);

      // Export & re-import SRT roundtrip
      const exportedSRT = path.join(tmpDir, 'patched_export.srt');
      ctrl.exportEffectsVideoSRT(item.id, exportedSRT, 'original', true);
      expect(fs.existsSync(exportedSRT)).toBe(true);
      const srtBody = fs.readFileSync(exportedSRT, 'utf8');
      expect(srtBody).toContain('替换后的新台词');
      expect(srtBody).not.toContain('原字幕第一句');

      // Update subtitle style & cover mask config + save template
      ctrl.updateEffectsSubtitleConfig({
        coverStyle: 'blur',
        coverIntensity: 18,
        fontSize: 48,
        textColor: '#FFE047'
      });
      ctrl.saveEffectsMultiLayerTemplate('带字幕样式模板');
      expect(ctrl.library.sharedEffectsTemplates[0].subtitleConfig?.textColor).toBe('#FFE047');

      // 3. Real FFmpeg export verifying BOTH partial cover masks (global blur + per-cue custom erase box) AND ffconcat PNG burn-in
      const renderedCueTexts: string[] = [];
      const outPath = path.join(tmpDir, 'out_subtitle_patch_qa.mp4');
      await exportEffectsV2MultiLayer({
        videoItem: ctrl.project.effects.items[0],
        layers: ctrl.project.effects.layers,
        subtitleConfig: ctrl.project.effects.subtitleConfig,
        originalVolume: 0.9,
        smartDucking: false,
        duckingFloorRatio: 0.7,
        aspectFit: '居中黑边',
        resolution: '720×1280 标准竖屏',
        destination: outPath,
        subtitlePNGRenderer: async ({ cue }) => {
          renderedCueTexts.push(cue.text);
          return null; // exercises software PNG fallback + ffconcat pipeline end-to-end
        }
      });
      expect(fs.existsSync(outPath)).toBe(true);
      // ONLY cue2 (enabled + non-empty text) should be rendered as subtitle text PNG;
      // disabled cue1 and blank erase-only cue3 must NOT generate text PNGs (cue3 still applies its FFmpeg cover mask!)
      expect(renderedCueTexts).toEqual(['替换后的新台词']);
      const outInfo = await inspectEffectOverlay(outPath);
      expect(outInfo.width).toBe(720);
      expect(outInfo.height).toBe(1280);
      expect(outInfo.duration).toBeGreaterThan(3.5);
      expect(outInfo.audioTrackOrdinal).not.toBeNull();

      // 4. Reload from disk and verify subtitleCues + subtitleConfig persistence
      ctrl.dispose();
      const reloaded = new StudioController({ storageRoot });
      try {
        expect(reloaded.project.effects.items[0].subtitleCues).toHaveLength(3);
        expect(reloaded.project.effects.subtitleConfig?.textColor).toBe('#FFE047');
        expect(reloaded.project.effects.subtitleConfig?.workMode).toBe('patchSelected');
        expect(reloaded.library.sharedEffectsTemplates[0].subtitleConfig?.coverStyle).toBe('blur');
      } finally {
        reloaded.dispose();
      }

      // 5. Verify IME-safe text input wiring (prevents async IPC from aborting Chinese Pinyin composition)
      const subPanelSrc = fs.readFileSync(
        path.resolve('src/renderer/components/EffectsSubtitlePanel.tsx'),
        'utf8'
      );
      const imeSrc = fs.readFileSync(
        path.resolve('src/renderer/components/ImeFields.tsx'),
        'utf8'
      );
      expect(subPanelSrc).toContain('ImeInput');
      expect(subPanelSrc).toContain('ImeTextarea');
      expect(imeSrc).toContain('onCompositionStart');
      expect(imeSrc).toContain('onCompositionEnd');
      expect(imeSrc).toContain('committedQueueRef');
    } finally {
      ctrl.dispose();
    }
  }, 45000);

  it('applies original subtitle cover mask ONLY to base video BEFORE visual effects in both preview and FFmpeg export', async () => {
    // 1. Preview compositing order in EffectsStage.tsx: base cover mask (4A) -> visual layers (4B) -> new subtitle text (4C)
    const stageSrc = fs.readFileSync(
      path.resolve('src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    const coverIdx = stageSrc.indexOf('activeSubPair?.cue.coverOriginal');
    const layersIdx = stageSrc.indexOf('for (const layer of st.visualLayersSorted)');
    const subTextIdx = stageSrc.indexOf('drawSubtitleCueOnCanvas(ctx, CANVAS_W, CANVAS_H');
    expect(coverIdx).toBeGreaterThan(-1);
    expect(layersIdx).toBeGreaterThan(coverIdx);
    expect(subTextIdx).toBeGreaterThan(layersIdx);

    // 2. Real FFmpeg pixel-level proof: white base + black solid cover mask (x=50,y=80,w=90,h=14) + yellow sticker overlapping center (x=50,y=80)
    const whiteBase = path.join(tmpDir, 'white_base_cover_order.mp4');
    const yellowSticker = path.join(tmpDir, 'yellow_coin_sticker.png');
    const outPath = path.join(tmpDir, 'out_cover_below_fx.mp4');
    const frameRaw = path.join(tmpDir, 'frame_cover_below_fx.rgb');

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xFFFFFF:s=720x1280:r=30:d=1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      whiteBase
    ]);
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xFFE000:s=240x240',
      '-frames:v',
      '1',
      yellowSticker
    ]);

    const baseItem: EffectsVideoItem = {
      id: 'V_COVER_ORDER',
      name: 'white_base',
      path: whiteBase,
      width: 720,
      height: 1280,
      duration: 1.0,
      audioTrack: null,
      sourceBadge: '本地',
      selectedForBatch: true,
      subtitleCues: [
        {
          id: 'cue-erase',
          start: 0,
          end: 1.0,
          text: '',
          enabled: true,
          coverOriginal: true,
          coverBox: { x: 50, y: 80, width: 90, height: 14 }
        }
      ]
    };

    const stickerLayer: EffectsLayer = {
      id: 'L_COIN_STICKER',
      trackID: 'L_COIN_STICKER',
      name: '金币贴纸',
      kind: 'media',
      visible: true,
      locked: false,
      zIndex: 1,
      scope: 'template',
      ownerVideoID: null,
      slotBinding: '整条视频',
      anchor: 'custom',
      x: 50,
      y: 80,
      width: 34,
      height: 20,
      scale: 1,
      opacity: 1,
      timingMode: 'fullDuration',
      startOffset: 0,
      duration: 1,
      playbackMode: '单次播放（播完消失）',
      mediaKind: 'image',
      mediaPath: yellowSticker,
      mediaWidth: 240,
      mediaHeight: 240
    };

    const subCfg = {
      ...defaultEffectsSubtitleConfig(),
      enabled: true,
      workMode: 'patchSelected' as const,
      coverStyle: 'solid' as const,
      coverColor: '#000000',
      coverOpacity: 1.0
    };

    await exportEffectsV2MultiLayer({
      videoItem: baseItem,
      layers: [stickerLayer],
      subtitleConfig: subCfg,
      originalVolume: 0,
      smartDucking: false,
      duckingFloorRatio: 0.7,
      aspectFit: '居中黑边',
      resolution: '720×1280 标准竖屏',
      destination: outPath
    });

    await runFFmpeg([
      '-y',
      '-ss',
      '0.5',
      '-i',
      outPath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      frameRaw
    ]);

    const rgb = fs.readFileSync(frameRaw);
    const sample = (px: number, py: number) => {
      const idx = (py * 720 + px) * 3;
      return { r: rgb[idx], g: rgb[idx + 1], b: rgb[idx + 2] };
    };

    // Outside cover box -> original white base untouched
    const topWhite = sample(86, 200);
    expect(topWhite.r).toBeGreaterThan(230);
    expect(topWhite.g).toBeGreaterThan(230);
    expect(topWhite.b).toBeGreaterThan(230);

    // Inside cover box, outside yellow sticker -> base video cleanly masked to black
    const maskedBase = sample(86, 1024);
    expect(maskedBase.r).toBeLessThan(25);
    expect(maskedBase.g).toBeLessThan(25);
    expect(maskedBase.b).toBeLessThan(25);

    // Inside BOTH cover box AND yellow sticker -> yellow effect layer sits ABOVE cover mask (not blocked!)
    const overlappedEffect = sample(360, 1024);
    expect(overlappedEffect.r).toBeGreaterThan(200);
    expect(overlappedEffect.g).toBeGreaterThan(180);
    expect(overlappedEffect.b).toBeLessThan(50);
  }, 45000);

  it('aligns thin bottom disclaimer stickers flush to the exact canvas bottom without 96% clamp or gap in preview and FFmpeg export', async () => {
    // 1. Pure geometry: wide disclaimer PNG (1080x123) inside a W=100%, H=9% layer box
    const disclaimerLayer = createMediaEffectLayer({
      name: '底部-免责声明',
      mediaPath: '/tmp/fake_disclaimer.png',
      mediaKind: 'image',
      width: 1080,
      height: 123,
      duration: 4.5,
      hasAlpha: true,
      tags: ['免责声明'],
      existingLayers: []
    });
    disclaimerLayer.width = 100;
    disclaimerLayer.height = 9;
    disclaimerLayer.scale = 1;

    // Fitted content height is 61.5px on 540x960 (6.41% of canvas height, NOT 9%)
    const previewContent = resolveLayerContentPixelRect(disclaimerLayer, 540, 960);
    expect(previewContent.width).toBeCloseTo(540, 1);
    expect(previewContent.height).toBeCloseTo(61.5, 1);

    // Clicking 9-grid bottom-center ('bc') computes exact flush y > 96% with zero bottom gap
    const bcPatch = getLayerAnchorPositionPatch('bc', disclaimerLayer, { canvasW: 540, canvasH: 960 });
    expect(bcPatch.anchor).toBe('bc');
    expect(bcPatch.x).toBe(50);
    expect(bcPatch.y).toBeGreaterThan(96.5);
    const flushBottomPreview = resolveLayerContentPixelRect(
      { ...disclaimerLayer, x: bcPatch.x, y: bcPatch.y },
      540,
      960
    );
    expect(flushBottomPreview.y + flushBottomPreview.height).toBeGreaterThanOrEqual(960);
    expect(flushBottomPreview.y + flushBottomPreview.height).toBeLessThanOrEqual(960.5);

    // Top-center ('tc') aligns flush to top edge (y < 4%, top <= 0)
    const tcPatch = getLayerAnchorPositionPatch('tc', disclaimerLayer, { canvasW: 540, canvasH: 960 });
    expect(tcPatch.y).toBeLessThan(3.5);
    const flushTopPreview = resolveLayerContentPixelRect(
      { ...disclaimerLayer, x: tcPatch.x, y: tcPatch.y },
      540,
      960
    );
    expect(flushTopPreview.y).toBeLessThanOrEqual(0);

    // Corner 9-grid anchors align smaller sticker flush to left/right/top/bottom edges
    const smallBadge: EffectsLayer = {
      ...disclaimerLayer,
      width: 30,
      height: 10,
      mediaWidth: 324,
      mediaHeight: 192
    };
    const brPatch = getLayerAnchorPositionPatch('br', smallBadge, { canvasW: 540, canvasH: 960 });
    const brRect = resolveLayerContentPixelRect({ ...smallBadge, ...brPatch }, 540, 960);
    expect(brRect.x + brRect.width).toBeGreaterThanOrEqual(540);
    expect(brRect.y + brRect.height).toBeGreaterThanOrEqual(960);

    // Stage drag: snaps magnetically to exact bottom edge (not capped at 96%), and can drag even further for transparent padding
    const visHPct = (previewContent.height / 960) * 100;
    const dragNearBottom = computeLayerStageDragPosition({
      rawX: 50.4,
      rawY: 96.4,
      visualWidthPct: 100,
      visualHeightPct: visHPct
    });
    expect(dragNearBottom.x).toBe(50);
    expect(dragNearBottom.snappedCenterX).toBe(true);
    expect(dragNearBottom.snappedBottom).toBe(true);
    expect(dragNearBottom.y).toBe(bcPatch.y);

    const dragPastBottom = computeLayerStageDragPosition({
      rawX: 50,
      rawY: 99.6,
      visualWidthPct: 100,
      visualHeightPct: visHPct
    });
    expect(dragPastBottom.snappedBottom).toBe(false);
    expect(dragPastBottom.y).toBe(99.6);

    const dragNearTop = computeLayerStageDragPosition({
      rawX: 50,
      rawY: 2.9,
      visualWidthPct: 100,
      visualHeightPct: visHPct
    });
    expect(dragNearTop.snappedTop).toBe(true);
    expect(dragNearTop.y).toBe(tcPatch.y);

    // 2. Real FFmpeg pixel verification: thin 720x75 yellow disclaimer on 720x1280 blue video -> ZERO gap at bottom row y=1279
    const edgeDir = path.join(tmpDir, 'bottom-flush-test');
    fs.mkdirSync(edgeDir, { recursive: true });
    const blueBase = path.join(edgeDir, 'blue_base.mp4');
    const yellowStrip = path.join(edgeDir, 'disclaimer_720x75.png');
    const outPath = path.join(edgeDir, 'out_bottom_flush.mp4');
    const frameRaw = path.join(edgeDir, 'frame_720x1280.rgb');

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0x1E3A8A:s=720x1280:r=30:d=1.0',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      blueBase
    ]);
    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=0xFACC15:s=720x75:d=0.1',
      '-frames:v',
      '1',
      yellowStrip
    ]);

    const exportLayer: EffectsLayer = {
      ...disclaimerLayer,
      id: 'L_BOTTOM_DISCLAIMER',
      trackID: 'L_BOTTOM_DISCLAIMER',
      mediaPath: yellowStrip,
      mediaWidth: 720,
      mediaHeight: 75,
      width: 100,
      height: 9,
      scale: 1,
      opacity: 1,
      timingMode: 'fullDuration',
      startOffset: 0,
      duration: 1
    };
    const alignedPatch = getLayerAnchorPositionPatch('bc', exportLayer, { canvasW: 540, canvasH: 960 });
    exportLayer.anchor = alignedPatch.anchor;
    exportLayer.x = alignedPatch.x;
    exportLayer.y = alignedPatch.y;
    expect(exportLayer.y).toBeGreaterThan(96.9);

    const baseItem: EffectsVideoItem = {
      id: 'V_FLUSH_BASE',
      name: 'blue_base',
      path: blueBase,
      sourceBadge: '测试',
      duration: 1.0,
      width: 720,
      height: 1280,
      selectedForBatch: true,
      segments: null,
      layerOverrides: {}
    };

    await exportEffectsV2MultiLayer({
      videoItem: baseItem,
      layers: [exportLayer],
      originalVolume: 0,
      smartDucking: false,
      duckingFloorRatio: 0.7,
      aspectFit: '居中黑边',
      resolution: '720×1280 标准竖屏',
      destination: outPath
    });

    await runFFmpeg([
      '-y',
      '-ss',
      '0.5',
      '-i',
      outPath,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      frameRaw
    ]);

    const rgb = fs.readFileSync(frameRaw);
    const sample = (px: number, py: number) => {
      const idx = (py * 720 + px) * 3;
      return { r: rgb[idx], g: rgb[idx + 1], b: rgb[idx + 2] };
    };

    // Above the disclaimer strip -> blue base video untouched
    const aboveStrip = sample(360, 1180);
    expect(aboveStrip.b).toBeGreaterThan(100);
    expect(aboveStrip.r).toBeLessThan(60);

    // Very bottom pixel rows (y = 1279, 1278, 1270) across left/center/right -> solid yellow with ZERO bottom gap!
    for (const py of [1279, 1278, 1270]) {
      for (const px of [20, 360, 700]) {
        const p = sample(px, py);
        expect(p.r).toBeGreaterThan(200);
        expect(p.g).toBeGreaterThan(170);
        expect(p.b).toBeLessThan(60);
      }
    }
  }, 45000);

  it('supports Jianying-style vertical clip drag reordering, multi-clip detachment, atomic timing+z Undo/Redo, and clean track headers', async () => {
    // 1. Pure vertical hit-test geometry checks
    const trackRects = [
      { trackID: 'T0', top: 100, bottom: 130 },
      { trackID: 'T1', top: 130, bottom: 160 },
      { trackID: 'T2', top: 160, bottom: 190 }
    ];

    // Single-clip track T1: own row & no-op adjacent halves return null
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 145,
        trackRects,
        sourceTrackIndex: 1,
        isSoleClipOnSourceTrack: true
      })
    ).toBeNull();
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 122, // lower half of T0 -> slot 1 (no-op for T1)
        trackRects,
        sourceTrackIndex: 1,
        isSoleClipOnSourceTrack: true
      })
    ).toBeNull();
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 110, // upper half of T0 -> slot 0 (above T0)
        trackRects,
        sourceTrackIndex: 1,
        isSoleClipOnSourceTrack: true
      })
    ).toBe(0);
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 182, // lower half of T2 -> slot 3 (below T2)
        trackRects,
        sourceTrackIndex: 1,
        isSoleClipOnSourceTrack: true
      })
    ).toBe(3);

    // Multi-clip track T2 (isSoleClipOnSourceTrack = false): middle stays in track, edges detach above/below sibling
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 175,
        trackRects,
        sourceTrackIndex: 2,
        isSoleClipOnSourceTrack: false
      })
    ).toBeNull();
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 162, // top edge of T2 -> slot 2 (new layer directly above sibling)
        trackRects,
        sourceTrackIndex: 2,
        isSoleClipOnSourceTrack: false
      })
    ).toBe(2);
    expect(
      computeVerticalDropInsertIndex({
        pointerY: 188, // bottom edge of T2 -> slot 3 (new layer directly below sibling)
        trackRects,
        sourceTrackIndex: 2,
        isSoleClipOnSourceTrack: false
      })
    ).toBe(3);

    // 2. Controller vertical slot move, partial track detachment, fullDuration, atomic timing+z Undo/Redo, locks & hidden videoOnly layers
    const { ctrl, storageRoot } = makeIsolatedController(tmpDir, 'vertical-clip-reorder');
    try {
      await ctrl.importPathsToEffects([sampleVideoA, sampleVideoB]);
      const itemA = ctrl.project.effects.items.find((i) => i.name === 'base_drama_A')!;
      const itemB = ctrl.project.effects.items.find((i) => i.name === 'base_drama_B')!;
      ctrl.selectEffectsItem(itemA.id);

      // Build 3 distinct visual tracks bottom-to-top: mask (T_bottom, x2) -> text fullDuration (T_mid) -> banner (T_top)
      ctrl.addEffectsBuiltinLayer('mosaicMask', { startTime: 0.2 });
      const maskA = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      ctrl.updateEffectsLayer(maskA.id, { timingMode: 'fromStart', startOffset: 0.2, duration: 0.6 });
      // Add a sibling clip on maskA's track (x2 track)
      ctrl.duplicateEffectsLayer(maskA.id);
      const maskB = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(getLayerTrackID(maskB)).toBe(getLayerTrackID(maskA));

      ctrl.addEffectsBuiltinLayer('text'); // fullDuration
      const textLayer = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      expect(textLayer.timingMode).toBe('fullDuration');

      // Add a videoOnly layer on itemB between text and banner to verify hidden tracks never collide on zIndex
      ctrl.selectEffectsItem(itemB.id);
      ctrl.addEffectsBuiltinLayer('mosaicMask', { scope: 'videoOnly', startTime: 0.2 });
      const hiddenOnA = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];
      ctrl.selectEffectsItem(itemA.id);

      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 1.0 });
      const bannerLayer = ctrl.project.effects.layers[ctrl.project.effects.layers.length - 1];

      const visibleTrackOrderOnA = () =>
        groupVisualLayersIntoTracks(
          ctrl.project.effects.layers.filter((l) => isLayerVisibleOnVideo(l, itemA)),
          itemA
        ).map((t) => t.clips.map((c) => c.id));

      // Initial visible order top-to-bottom: [banner], [text], [maskA, maskB]
      expect(visibleTrackOrderOnA()).toEqual([
        [bannerLayer.id],
        [textLayer.id],
        [maskA.id, maskB.id]
      ]);

      // Move fullDuration textLayer to very top (insertIndex = 0)
      ctrl.moveEffectsLayersToTrackSlot([textLayer.id], 0);
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [bannerLayer.id],
        [maskA.id, maskB.id]
      ]);

      // Dragging ANY clip of an x2 track vertically moves the ENTIRE track [maskA, maskB] together
      // WITHOUT splitting them apart, while still applying maskA's horizontal startOffset atomically!
      const origMaskAStart = ctrl.project.effects.layers.find((l) => l.id === maskA.id)!.startOffset;
      const origMaskBStart = ctrl.project.effects.layers.find((l) => l.id === maskB.id)!.startOffset;
      ctrl.moveEffectsLayersToTrackSlot([maskA.id], 1, {
        timingUpdates: [{ layerID: maskA.id, patch: { startOffset: 0.35 } }]
      });
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [maskA.id, maskB.id],
        [bannerLayer.id]
      ]);
      const movedMaskA = ctrl.project.effects.layers.find((l) => l.id === maskA.id)!;
      const movedMaskB = ctrl.project.effects.layers.find((l) => l.id === maskB.id)!;
      expect(movedMaskA.startOffset).toBe(0.35);
      expect(movedMaskB.startOffset).toBe(origMaskBStart);
      expect(getLayerTrackID(movedMaskA)).toBe(getLayerTrackID(movedMaskB));
      // Hidden layer on itemB still exists cleanly with distinct integer zIndex
      const allZ = ctrl.project.effects.layers.filter((l) => l.kind !== 'audio').map((l) => l.zIndex);
      expect(new Set(allZ).size).toBe(allZ.length);
      expect(ctrl.project.effects.layers.some((l) => l.id === hiddenOnA.id)).toBe(true);

      // ONE Undo reverts BOTH the whole-track z-order AND the horizontal startOffset change atomically!
      ctrl.undoEffects();
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [bannerLayer.id],
        [maskA.id, maskB.id]
      ]);
      expect(ctrl.project.effects.layers.find((l) => l.id === maskA.id)!.startOffset).toBe(
        origMaskAStart
      );

      // Redo reapplies both cleanly
      ctrl.redoEffects();
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [maskA.id, maskB.id],
        [bannerLayer.id]
      ]);

      // Locking a sibling on the x2 track protects the entire track from vertical reorder
      ctrl.updateEffectsLayer(maskB.id, { locked: true });
      ctrl.moveEffectsLayersToTrackSlot([maskA.id], 0);
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [maskA.id, maskB.id],
        [bannerLayer.id]
      ]);
      ctrl.updateEffectsLayer(maskB.id, { locked: false });

      // Locked single layer cannot be moved vertically
      ctrl.updateEffectsLayer(bannerLayer.id, { locked: true });
      ctrl.moveEffectsLayersToTrackSlot([bannerLayer.id], 0);
      expect(visibleTrackOrderOnA()).toEqual([
        [textLayer.id],
        [maskA.id, maskB.id],
        [bannerLayer.id]
      ]);

      // Multi-select vertical move: move [textLayer, maskA] (whole x2 track) together to very bottom
      ctrl.moveEffectsLayersToTrackSlot([textLayer.id, maskA.id], 3);
      expect(visibleTrackOrderOnA()).toEqual([
        [bannerLayer.id],
        [textLayer.id],
        [maskA.id, maskB.id]
      ]);

      // Explicit moveWholeTrack: false still supports single-clip detachment when explicitly requested
      ctrl.moveEffectsLayersToTrackSlot([maskA.id], 0, { moveWholeTrack: false });
      expect(visibleTrackOrderOnA()).toEqual([
        [maskA.id],
        [bannerLayer.id],
        [textLayer.id],
        [maskB.id]
      ]);
    } finally {
      fs.rmSync(storageRoot, { recursive: true, force: true });
    }

    // 3. UI wiring regression guard on EffectsTimeline.tsx
    const timelineSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsTimeline.tsx'),
      'utf8'
    );
    expect(timelineSrc).not.toContain('ArrowUp');
    expect(timelineSrc).not.toContain('ArrowDown');
    expect(timelineSrc).not.toContain('上移一轨');
    expect(timelineSrc).not.toContain('下移一轨');
    expect(timelineSrc).not.toContain('onReorderLayerZ');
    expect(timelineSrc).toContain('onMoveLayersToTrackSlot');
    expect(timelineSrc).toContain('computeVerticalDropInsertIndex');
    expect(timelineSrc).toContain('data-visual-track-index');
    expect(timelineSrc).toContain('data-vertical-insert-indicator');
    // Track header still keeps Eye / Lock / Trash controls
    expect(timelineSrc).toContain('隐藏整条轨道');
    expect(timelineSrc).toContain('锁定整条轨道');
    expect(timelineSrc).toContain('删除整条轨道');
  });
});
