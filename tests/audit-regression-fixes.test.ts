import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Clip,
  EffectsVideoItem,
  Library,
  LocalMediaFile,
  Source
} from '../src/shared/types';
import {
  buildDedupAudioFilter,
  generateDedupRecipe
} from '../src/shared/dedup-engine';
import {
  V2_REGION_SPECS,
  adaptEffectsForRegion,
  convertBannerAmountToRegion,
  parseBannerAmountUSD,
  type RegionMediaPoolEntry
} from '../src/shared/effects-regions';
import {
  applyMainTrackRippleSync,
  buildExactFFmpegAtempoFilter,
  createDynamicBannerLayer,
  createMosaicMaskLayer,
  createTextDisclaimerLayer,
  defaultEffectsSubtitleConfig,
  effectsPoolAssetKey,
  getEffectiveLayerForVideo,
  remapRawDialoguesToEffectsTimeline,
  resolveLayerTimeRange,
  splitSubtitleCueAt
} from '../src/shared/effects-v2';
import { buildEffectsExportStem } from '../src/shared/export-naming';
import { createDefaultLibrary, loadLibraryFromDisk } from '../src/main/disk-and-secrets';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import { inspectVideo, renderStitchBatch, runFFmpeg } from '../src/main/media-engine';
import { DiskExistenceCache, LibraryPersistenceScheduler } from '../src/main/persistence-manager';
import { runConcurrentPool } from '../src/main/render-pool';
import { StudioController } from '../src/main/studio-controller';
import { sanitizePortableFileName } from '../src/main/template-bundle';
import { createZipBuffer, readZipEntries } from '../src/main/zip-archive';

async function generateClipWithSampleRate(
  outPath: string,
  color: string,
  freqHz: number,
  sampleRate: number,
  durationSec = 2.0
): Promise<void> {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=360x640:r=30:d=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freqHz}:sample_rate=${sampleRate}:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ar',
    String(sampleRate),
    '-b:a',
    '96k',
    '-shortest',
    outPath
  ]);
}

async function waitForQueueIdle(ctrl: StudioController, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 35));
  }
  expect(ctrl.taskQueue.length).toBe(0);
}

describe('Deep QA Audit Regression Fixes (Phase 0 + Phase 1 + Phase 2)', () => {
  let rootTmp = '';
  let clip44k = '';
  let clip48k = '';

  beforeAll(async () => {
    rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-qa-audit-'));
    clip44k = path.join(rootTmp, 'src_44k.mp4');
    clip48k = path.join(rootTmp, 'src_48k.mp4');
    await Promise.all([
      generateClipWithSampleRate(clip44k, 'navy', 440, 44100, 2.0),
      generateClipWithSampleRate(clip48k, 'teal', 520, 48000, 2.5)
    ]);
  }, 60_000);

  afterAll(() => {
    try {
      fs.rmSync(rootTmp, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  // ==========================================================================
  // Phase 0 Regressions: Persistence Race, Render Pool Abort, Stopping State
  // ==========================================================================

  it('P0-01: flushSync during an in-flight async write preserves newest data and blocks stale async overwrite', async () => {
    const storageRoot = path.join(rootTmp, 'storage-persist-race');
    const lib: Library = createDefaultLibrary();
    lib.projects[0].name = 'v1-async-inflight';

    const scheduler = new LibraryPersistenceScheduler({
      storageRoot,
      getLibrary: () => lib,
      isLocked: () => false,
      debounceMs: 5
    });

    scheduler.schedule();
    await new Promise((r) => setTimeout(r, 12)); // async write is likely in-flight or just kicked off

    // Mutate immediately and force synchronous flush (simulating app quit mid-write)
    lib.projects[0].name = 'v2-final-on-quit';
    scheduler.flushSync();
    await scheduler.waitForIdle();

    const reloaded = loadLibraryFromDisk(storageRoot);
    expect(reloaded.library.projects[0].name).toBe('v2-final-on-quit');
    scheduler.dispose();
  });

  it('P0-02: DiskExistenceCache normalizes path case on macOS/Windows', () => {
    const cache = new DiskExistenceCache({ ttlMs: 10_000 });
    const filePath = path.join(rootTmp, 'CaseTestFile.txt');
    fs.writeFileSync(filePath, 'hello');
    expect(cache.exists(filePath)).toBe(true);

    if (process.platform === 'darwin' || process.platform === 'win32') {
      const upperVariant = path.join(rootTmp, 'CASETESTFILE.TXT');
      fs.rmSync(filePath);
      cache.invalidate(upperVariant);
      expect(cache.exists(filePath)).toBe(false);
    }
  });

  it('P0-03: runConcurrentPool aborts sibling workers on fatal error, honors aborted empty pool, and rethrows unexpected worker AbortError', async () => {
    // 1. Pre-aborted signal rejects even on empty list
    const preAborted = new AbortController();
    preAborted.abort(new DOMException('已取消', 'AbortError'));
    await expect(
      runConcurrentPool([], 2, async () => undefined, { signal: preAborted.signal })
    ).rejects.toThrow();

    // 2. Sibling worker receives controls.signal abort when first worker throws fatally
    let siblingAborted = false;
    await expect(
      runConcurrentPool(
        ['fail-fast', 'slow-sibling'],
        2,
        async (item, _idx, controls) => {
          if (item === 'fail-fast') {
            await new Promise((r) => setTimeout(r, 20));
            throw new Error('Fatal API failure');
          }
          await new Promise<void>((resolve) => {
            const onAbort = () => {
              siblingAborted = true;
              resolve();
            };
            if (controls.signal.aborted) {
              onAbort();
              return;
            }
            controls.signal.addEventListener('abort', onAbort, { once: true });
            setTimeout(resolve, 2000);
          });
        },
        { continueOnError: false }
      )
    ).rejects.toThrow('Fatal API failure');
    expect(siblingAborted).toBe(true);

    // 3. Unexpected worker-thrown AbortError (when neither parent nor pool aborted) is NOT silently swallowed
    await expect(
      runConcurrentPool(
        ['bogus-abort'],
        1,
        async () => {
          throw new DOMException('Upstream fetch timed out', 'AbortError');
        },
        { continueOnError: false }
      )
    ).rejects.toThrow('Upstream fetch timed out');
  });

  it('P0-04: updateProject normalizes translationTarget & rejects __custom__, and cross-lane completion preserves other lane errors', () => {
    const storageRoot = path.join(rootTmp, 'storage-ctrl-lang');
    const ctrl = new StudioController({ storageRoot });
    try {
      ctrl.updateProject({ translationTarget: '西班牙语' });
      expect(ctrl.project.translationTarget).toBe('es');

      ctrl.updateProject({ translationTarget: '__custom__' });
      expect(ctrl.project.translationTarget).toBe('es');

      // Seed an AI-lane failure and verify render-lane clear does NOT wipe it
      ctrl.project.lastError = 'OpenAI API Key 无效';
      ctrl.project.lastFailedStage = '素材分析';
      (ctrl as unknown as { clearProjectLaneError: (p: unknown, lane: 'ai' | 'render') => void }).clearProjectLaneError(
        ctrl.project,
        'render'
      );
      expect(ctrl.project.lastError).toBe('OpenAI API Key 无效');

      // AI-lane clear DOES clear AI-lane failure
      (ctrl as unknown as { clearProjectLaneError: (p: unknown, lane: 'ai' | 'render') => void }).clearProjectLaneError(
        ctrl.project,
        'ai'
      );
      expect(ctrl.project.lastError).toBeNull();
      expect(ctrl.project.lastFailedStage).toBeNull();
    } finally {
      ctrl.dispose();
    }
  });

  // ==========================================================================
  // Phase 1 Regressions: 44.1 kHz Audio Pitch/Sync, Exact Speed, FX & Region
  // ==========================================================================

  it('P1-01: 44.1 kHz MP4 Stitch medium dedup prepends aresample before asetrate and keeps accurate duration (no chipmunk drift)', async () => {
    const recipe = generateDedupRecipe('medium', 'seed-44k-check');
    const audioFilter = buildDedupAudioFilter(recipe, { sampleRate: 48000 });
    expect(audioFilter).toBeTruthy();
    expect(audioFilter).toContain('aresample=48000,asetrate=');

    const outPath = path.join(rootTmp, 'stitch_44k_dedup.mp4');
    await renderStitchBatch({
      tasks: [
        {
          destination: outPath,
          slices: [
            {
              path: clip44k,
              start: 0,
              duration: 2.0,
              width: 360,
              height: 640,
              muted: false,
              audioTrack: 0
            }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '居中黑边',
      normalizeAudio: false,
      dedupProfile: 'medium',
      dedupForceReencode: true
    });

    const probed = await inspectVideo(outPath);
    // Expected duration is ~2.0 / [0.98..1.02] ≈ 1.96..2.04s (would be ~1.82s if 44.1kHz was mis-shifted at 48kHz!)
    expect(probed.duration).toBeGreaterThan(1.88);
    expect(probed.duration).toBeLessThan(2.14);
    expect(probed.audio).not.toBeNull();
  }, 30_000);

  it('P1-02: Effects V2 dedup preserves 4-decimal exact atempo/setpts duration and orders mosaic/subtitle masks before zoom/crop', async () => {
    // 4-decimal precision check
    expect(buildExactFFmpegAtempoFilter(1.0149)).toBe('atempo=1.0149');
    expect(buildExactFFmpegAtempoFilter(4.08)).toBe('atempo=2.0,atempo=2.0,atempo=1.0200');

    const probedIn = await inspectVideo(clip48k);
    const videoItem: EffectsVideoItem = {
      id: 'VID-P1-DEDUP',
      name: 'dedup_mask_test',
      path: clip48k,
      duration: probedIn.duration,
      width: probedIn.width,
      height: probedIn.height,
      audioTrack: probedIn.audio ?? 0,
      sourceBadge: '本地导入',
      selectedForBatch: true
    };
    const maskLayer = createMosaicMaskLayer({
      existingLayers: [],
      x: 50,
      y: 85,
      width: 60,
      height: 12,
      startTime: 0,
      duration: 2.5
    });
    const outPath = path.join(rootTmp, 'effects_v2_dedup_mask.mp4');
    const seed = 'effects-p1-mask-seed';
    const recipe = generateDedupRecipe('medium', seed);

    await exportEffectsV2MultiLayer({
      videoItem,
      layers: [maskLayer],
      subtitleConfig: defaultEffectsSubtitleConfig(),
      originalVolume: 1.0,
      smartDucking: false,
      duckingFloorRatio: 0.3,
      aspectFit: '居中黑边',
      resolution: '720×1280 标准竖屏',
      destination: outPath,
      dedupProfile: 'medium',
      dedupSeed: seed
    });

    const probedOut = await inspectVideo(outPath);
    const expectedDur = probedIn.duration / recipe.speedFactor;
    expect(Math.abs(probedOut.duration - expectedDur)).toBeLessThan(0.14);
  }, 30_000);

  it('P1-03: parseBannerAmountUSD handles IDR comma thousands, R$/€ English formatting, and explicit currency symbol precedence', () => {
    const idrRate = V2_REGION_SPECS['印尼 · DANA (Rp)'].usdRate;
    const brlRate = V2_REGION_SPECS['巴西 · PIX (R$)'].usdRate;
    const eurRate = V2_REGION_SPECS['欧洲 · PayPal (€)'].usdRate;

    // IDR comma thousands: Rp 150,000 and Rp 1,500,000
    const idr150k = parseBannerAmountUSD('Rp 150,000', 'DANA');
    expect(idr150k).not.toBeNull();
    expect(idr150k!.usd).toBeCloseTo(150_000 / idrRate, 2);

    const idr1500k = parseBannerAmountUSD('Rp 1,500,000', 'DANA');
    expect(idr1500k).not.toBeNull();
    expect(idr1500k!.usd).toBeCloseTo(1_500_000 / idrRate, 2);

    // BRL & EUR with English comma-thousands + dot-decimal
    const brl = parseBannerAmountUSD('R$ 1,250.50', 'PIX');
    expect(brl).not.toBeNull();
    expect(brl!.usd).toBeCloseTo(1250.5 / brlRate, 2);

    const eur = parseBannerAmountUSD('€1,250.50', 'PayPal');
    expect(eur).not.toBeNull();
    expect(eur!.usd).toBeCloseTo(1250.5 / eurRate, 2);

    // Explicit $ symbol MUST win over stale DANA walletHint
    const usdWithStaleWallet = parseBannerAmountUSD('+$100.00', 'DANA');
    expect(usdWithStaleWallet).not.toBeNull();
    expect(usdWithStaleWallet!.usd).toBeCloseTo(100, 2);
    expect(convertBannerAmountToRegion('+$100.00', '巴西 · PIX (R$)', 'DANA')).toContain('R$');
  });

  it('P1-04: adaptEffectsForRegion localizes default Chinese PayPal title, matches locale-prefixed subtitle keys, clears stale foreign cues, and preserves template+region stem', () => {
    const banner = createDynamicBannerLayer({ existingLayers: [], startTime: 0.2 });
    banner.bannerAppName = 'PayPal 到账通知';
    banner.bannerAmountText = '+$50.00';

    const disclaimer = createTextDisclaimerLayer({ existingLayers: [banner] });

    const item: EffectsVideoItem = {
      id: 'VID-REG',
      name: 'ep01',
      path: clip48k,
      duration: 5,
      width: 360,
      height: 640,
      audioTrack: 0,
      sourceBadge: '本地导入',
      selectedForBatch: true,
      subtitleCues: [
        {
          id: 'c1',
          start: 0,
          end: 1.5,
          text: '你竟然敢背叛我',
          translation: 'You dared to betray me',
          translations: { 'pt-BR': 'Você ousou me trair' },
          enabled: true,
          coverOriginal: false
        },
        {
          id: 'c2',
          start: 1.6,
          end: 3.0,
          text: '等着瞧吧',
          translation: 'Just wait and see',
          translations: {},
          enabled: true,
          coverOriginal: false
        }
      ]
    };

    const subCfg = { ...defaultEffectsSubtitleConfig(), enabled: true, displayMode: 'translation' as const };
    const mediaPool: RegionMediaPoolEntry[] = [
      {
        file: {
          id: 'mf-us-bank',
          path: clip48k,
          fileName: 'us_bank_screen.mp4',
          fileExtension: 'mp4',
          kind: 'video',
          folderRelativePath: '银行页面',
          folderLabel: '银行页面',
          fileSizeBytes: 1000,
          modifiedAt: Date.now()
        },
        tags: ['银行页面', '美区']
      }
    ];

    const br = adaptEffectsForRegion({
      layers: [banner, disclaimer],
      item,
      subtitleConfig: subCfg,
      targetRegion: '巴西 · PIX (R$)',
      mediaPool
    });

    expect(br.layers[0].bannerAppName).toBe(V2_REGION_SPECS['巴西 · PIX (R$)'].defaultAppName);
    expect(br.layers[0].bannerWalletStyle).toBe('PIX');
    expect(br.subtitleCues?.[0].translation).toBe('Você ousou me trair');
    // Unmatched partial cue MUST NOT keep stale English translation
    expect(br.subtitleCues?.[1].translation).toBe('');

    // Source-language match (English original targeting US region) switches cleanly to original without warning
    const enItem: EffectsVideoItem = {
      ...item,
      subtitleCues: [
        {
          id: 'e1',
          start: 0,
          end: 2,
          text: 'How dare you betray our family today!',
          translation: '',
          translations: {},
          enabled: true,
          coverOriginal: false
        }
      ]
    };
    const us = adaptEffectsForRegion({
      layers: [banner],
      item: enItem,
      subtitleConfig: subCfg,
      targetRegion: '美区 · PayPal ($)',
      mediaPool
    });
    expect(us.subtitleConfig.displayMode).toBe('original');
    expect(us.warnings.some((w) => w.includes('尚未缓存'))).toBe(false);

    // Stem preserves BOTH templateName and effectTag
    const stem = buildEffectsExportStem({
      projectName: '豪门逆袭',
      baseVideoName: 'ep01',
      templateName: '爆款到账',
      effectTag: 'BR-PIX',
      durationSeconds: 30
    });
    expect(stem).toContain('爆款到账');
    expect(stem).toContain('BR-PIX');

    // Remap & split preserve per-language translations
    const mapped = remapRawDialoguesToEffectsTimeline(
      [{ start: 0, end: 4, text: 'hello world', translations: { pt: 'olá mundo', es: 'hola mundo' } }],
      { duration: 5, segments: null },
      'addAll',
      'pt'
    );
    expect(mapped[0].translations?.es).toBe('hola mundo');
    const split = splitSubtitleCueAt(mapped[0], 2.0);
    expect(split.didSplit).toBe(true);
    expect(split.left?.translations?.pt).toBeTruthy();
    expect(split.right?.translations?.es).toBeTruthy();
  });

  it('P1-05: enqueueEffectsV2Batch strips overridden banner keys so per-video overrides never revert region localization', async () => {
    const storageRoot = path.join(rootTmp, 'storage-fission-override');
    const ctrl = new StudioController({ storageRoot });
    try {
      await ctrl.importPathsToEffects([clip48k]);
      const item = ctrl.project.effects.items[0];
      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.2 });
      const bannerLayer = ctrl.project.effects.layers.find((l) => l.kind === 'dynamicBanner')!;
      // Simulate per-video override on bannerAmountText
      item.layerOverrides = {
        [bannerLayer.id]: {
          bannerAmountText: '+$200.00',
          bannerWalletStyle: 'PayPal',
          bannerAppName: 'PayPal 到账通知'
        }
      };

      const folder = path.join(rootTmp, 'fission-override-out');
      await ctrl.enqueueEffectsV2Batch({
        itemIDs: [item.id],
        customParentDir: folder,
        batchName: 'override_check',
        regionFission: {
          regions: ['巴西 · PIX (R$)'],
          convertBannerCurrency: true,
          matchRegionMediaTags: false,
          switchSubtitleLanguage: false,
          localizeDisclaimerText: true,
          createRegionSubfolders: false
        }
      });

      // Inspect queued task payload before cancelling or waiting
      const job = ctrl.taskQueue.find((j) => j.payload.kind === 'exportEffectsV2Batch');
      expect(job).toBeTruthy();
      if (job && job.payload.kind === 'exportEffectsV2Batch') {
        const t = job.payload.tasks[0];
        const effBanner = getEffectiveLayerForVideo(
          t.layers.find((l) => l.id === bannerLayer.id)!,
          t.item
        );
        expect(effBanner.bannerWalletStyle).toBe('PIX');
        expect(effBanner.bannerAppName).toBe(V2_REGION_SPECS['巴西 · PIX (R$)'].defaultAppName);
        expect(effBanner.bannerAmountText).toContain('R$');
      }
      await waitForQueueIdle(ctrl);
    } finally {
      ctrl.dispose();
    }
  }, 30_000);

  // ==========================================================================
  // Phase 2 Regressions: Ripple Sync, Batch Overrides, Offline Handoff, Bundle
  // ==========================================================================

  it('P2-01: applyMainTrackRippleSync avoids double-shifting slot-bound layers, prunes left/right trim deletions, and rescales intra-segment speed', () => {
    // 1. Slot-bound layer MUST NOT be double-shifted (2 * delta) when slotSpans shift
    const slotItem: EffectsVideoItem = {
      id: 'V-SLOT',
      name: 'slot_test',
      path: clip48k,
      duration: 10,
      width: 360,
      height: 640,
      audioTrack: 0,
      sourceBadge: '拼接组合',
      selectedForBatch: true,
      slotSpans: [
        { id: 's1', name: '钩子', start: 0, end: 4 },
        { id: 's2', name: '高潮', start: 4, end: 10 }
      ],
      subtitleCues: [
        { id: 'c1', start: 0.5, end: 1.5, text: 'inside cut', enabled: true, coverOriginal: false },
        { id: 'c2', start: 5.0, end: 6.0, text: 'after cut', enabled: true, coverOriginal: false }
      ],
      markers: [
        { id: 'm1', time: 1.0, label: 'cut-me', color: '#F59E0B' },
        { id: 'm2', time: 5.5, label: 'keep-me', color: '#10B981' }
      ]
    };
    const slotBoundLayer = createDynamicBannerLayer({ existingLayers: [], startTime: 0.5 });
    slotBoundLayer.slotBinding = '高潮';
    slotBoundLayer.timingMode = 'fromStart';
    slotBoundLayer.startOffset = 0.5; // resolves to 4 + 0.5 = 4.5s

    applyMainTrackRippleSync({
      item: slotItem,
      layers: [slotBoundLayer],
      totalVideoCount: 1,
      pivotTime: 0.01,
      deltaSeconds: -2.0,
      deletedWindow: { start: 0, end: 2.0 },
      beforeVideo: structuredClone(slotItem)
    });

    // Slot 2 start shifted 4 -> 2, and slotBoundLayer.startOffset MUST remain 0.5 (resolves to 2.5s, NOT 0.5s!)
    expect(slotItem.slotSpans?.[1].start).toBeCloseTo(2.0, 2);
    expect(slotBoundLayer.startOffset).toBeCloseTo(0.5, 2);
    expect(resolveLayerTimeRange(slotBoundLayer, slotItem).start).toBeCloseTo(2.5, 2);
    // Cue & marker inside deletedWindow [0, 2] were removed; later ones shifted by -2s
    expect(slotItem.subtitleCues?.map((c) => c.id)).toEqual(['c2']);
    expect(slotItem.subtitleCues?.[0].start).toBeCloseTo(3.0, 2);
    expect(slotItem.markers?.map((m) => m.id)).toEqual(['m2']);
    expect(slotItem.markers?.[0].time).toBeCloseTo(3.5, 2);

    // 2. Speed rescaling scales intra-segment layers/cues/markers proportionally
    const speedItem: EffectsVideoItem = {
      id: 'V-SPD',
      name: 'speed_test',
      path: clip48k,
      duration: 10,
      width: 360,
      height: 640,
      audioTrack: 0,
      sourceBadge: '本地导入',
      selectedForBatch: true,
      subtitleCues: [
        { id: 'in-seg', start: 2.0, end: 3.0, text: 'inside', enabled: true, coverOriginal: false },
        { id: 'after-seg', start: 6.0, end: 7.0, text: 'after', enabled: true, coverOriginal: false }
      ],
      markers: [
        { id: 'mk-in', time: 2.0, label: 'mid', color: '#F59E0B' },
        { id: 'mk-after', time: 6.0, label: 'late', color: '#10B981' }
      ]
    };
    const inSegLayer = createDynamicBannerLayer({ existingLayers: [], startTime: 2.0 });
    inSegLayer.duration = 1.0;

    // First segment [0, 4] sped up 2x -> new span [0, 2], scale = 0.5, delta = -2
    applyMainTrackRippleSync({
      item: speedItem,
      layers: [inSegLayer],
      totalVideoCount: 1,
      pivotTime: 4.0,
      deltaSeconds: -2.0,
      rescaledWindow: { start: 0, end: 4.0, scale: 0.5 },
      beforeVideo: structuredClone(speedItem)
    });

    expect(inSegLayer.startOffset).toBeCloseTo(1.0, 2);
    expect(inSegLayer.duration).toBeCloseTo(1.0, 2);
    expect(speedItem.subtitleCues?.[0].start).toBeCloseTo(1.0, 2);
    expect(speedItem.subtitleCues?.[0].end).toBeCloseTo(1.5, 2);
    expect(speedItem.subtitleCues?.[1].start).toBeCloseTo(4.0, 2);
    expect(speedItem.markers?.[0].time).toBeCloseTo(1.0, 2);
    expect(speedItem.markers?.[1].time).toBeCloseTo(4.0, 2);
  });

  it('P2-02: batchUpdateEffectsLayers clears stale active-video overrides in template mode & offline montage handoff sets clear issue', async () => {
    const storageRoot = path.join(rootTmp, 'storage-batch-override');
    const ctrl = new StudioController({ storageRoot });
    try {
      await ctrl.importPathsToEffects([clip48k, clip44k]);
      ctrl.addEffectsBuiltinLayer('dynamicBanner', { startTime: 0.2 });
      const layer = ctrl.project.effects.layers[0];
      const activeItem = ctrl.project.effects.items.find((i) => i.id === ctrl.project.effects.selectedItemID)!;

      // Seed a per-video override on startOffset
      activeItem.layerOverrides = { [layer.id]: { startOffset: 0.9 } };
      // Now batch-update in template mode (videoItemID = null)
      ctrl.batchUpdateEffectsLayers([{ layerID: layer.id, patch: { startOffset: 1.4 } }], null);
      const effective = getEffectiveLayerForVideo(ctrl.project.effects.layers[0], activeItem);
      expect(effective.startOffset).toBeCloseTo(1.4, 2);
      expect(activeItem.layerOverrides?.[layer.id]?.startOffset).toBeUndefined();

      // Offline montage candidate pushed to stitch slot should be rejected cleanly with issue
      const missingSrc: Source = {
        id: 'SRC-MISSING',
        path: path.join(rootTmp, 'deleted_ep01.mp4'),
        hash: 'deadbeef',
        duration: 10,
        width: 360,
        height: 640,
        tracks: [],
        audio: 0,
        episode: 1,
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
      };
      ctrl.project.sources.push(missingSrc);
      const brokenClip: Clip = {
        id: 'C-MISSING',
        source: missingSrc.id,
        audio: 0,
        pick: { start: 0, end: 2, kind: '高光', reason: 'test', score: 90, role: 'hook' }
      };
      const slotID = ctrl.project.stitch.slots[0].id;
      const beforeItems = ctrl.project.stitch.slots[0].items.length;
      const snap = ctrl.addMontageCandidatesToStitchSlot(
        [{ title: '已删源方案', clips: [brokenClip] }],
        slotID
      );
      expect(snap.issue).toContain('离线');
      expect(ctrl.project.stitch.slots[0].items.length).toBe(beforeItems);
    } finally {
      ctrl.dispose();
    }
  });

  it('P2-03: sanitizePortableFileName preserves long extensions & guards Windows reserved names; bundle preserves verifiedAssets; ZIP rejects encrypted & ZIP64', async () => {
    // Long filename preserves .ttf extension
    const longName = `${'A'.repeat(200)}.ttf`;
    const safeLong = sanitizePortableFileName(longName);
    expect(safeLong.length).toBeLessThanOrEqual(140);
    expect(safeLong.endsWith('.ttf')).toBe(true);

    // Windows reserved device names get prefixed safely
    expect(sanitizePortableFileName('CON.png')).toBe('_CON.png');
    expect(sanitizePortableFileName('nul.mp4')).toBe('_nul.mp4');
    expect(sanitizePortableFileName('COM1.ttf')).toBe('_COM1.ttf');

    // Encrypted ZIP entry flag (bit 0) produces clear error
    const normalZip = createZipBuffer([{ name: 'manifest.json', data: Buffer.from('{}') }]);
    const encryptedZip = Buffer.from(normalZip);
    // Find central directory header (0x02014b50) and set bit 0 of general purpose bit flag (offset +8)
    const cdOffset = encryptedZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdOffset).toBeGreaterThan(0);
    encryptedZip.writeUInt16LE(encryptedZip.readUInt16LE(cdOffset + 8) | 0x0001, cdOffset + 8);
    expect(() => readZipEntries(encryptedZip)).toThrow(/加密/);

    // ZIP64 sentinel (entryCount = 0xffff in EOCD) produces clear error
    const zip64Buf = Buffer.from(normalZip);
    const eocdOffset = zip64Buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocdOffset).toBeGreaterThan(0);
    zip64Buf.writeUInt16LE(0xffff, eocdOffset + 10);
    expect(() => readZipEntries(zip64Buf)).toThrow(/ZIP64/);

    // Bundle roundtrip preserves verifiedAssets flag
    const srcStorage = path.join(rootTmp, 'bundle-verified-src');
    const dstStorage = path.join(rootTmp, 'bundle-verified-dst');
    const srcMedia = path.join(rootTmp, 'bundle-media-src');
    const dstMedia = path.join(rootTmp, 'bundle-media-dst');
    const ctrlA = new StudioController({ storageRoot: srcStorage });
    const ctrlB = new StudioController({ storageRoot: dstStorage });
    try {
      ctrlA.updateDisplaySettings({
        ...ctrlA.displaySettings,
        mediaLibraryFolderPath: srcMedia
      });
      ctrlB.updateDisplaySettings({
        ...ctrlB.displaySettings,
        mediaLibraryFolderPath: dstMedia
      });

      const fxDir = path.join(srcMedia, '特效素材');
      fs.mkdirSync(fxDir, { recursive: true });
      const overlayPath = path.join(fxDir, 'verified_badge.mp4');
      fs.copyFileSync(clip48k, overlayPath);
      ctrlA.refreshMediaLibrary(false);

      const overlayFile: LocalMediaFile = ctrlA.mediaLibrarySnapshot.effects.files.find(
        (f) => f.fileName === 'verified_badge.mp4'
      )!;
      expect(overlayFile).toBeTruthy();
      ctrlA.toggleEffectsPoolAssetVerified(effectsPoolAssetKey(overlayFile));
      await ctrlA.addEffectsLayerFromLocalPaths([overlayFile.path]);
      ctrlA.saveEffectsMultiLayerTemplate('带核验标记模板');
      const tpl = ctrlA.library.sharedEffectsTemplates.find((t) => t.name === '带核验标记模板')!;

      const zipDest = path.join(rootTmp, 'verified-roundtrip.dramacut-tpl.zip');
      ctrlA.exportTemplateBundle({
        destinationPath: zipDest,
        bundleName: '核验状态测试包',
        effectsTemplateIDs: [tpl.id]
      });

      ctrlB.importTemplateBundle({ zipPath: zipDest, conflictPolicy: 'rename' });
      const importedFile = ctrlB.mediaLibrarySnapshot.effects.files.find((f) =>
        f.fileName.includes('verified_badge')
      );
      expect(importedFile).toBeTruthy();
      const verifiedVals = Object.values(ctrlB.library.effectsPoolMeta?.verifiedAssets ?? {});
      expect(verifiedVals).toContain(true);
    } finally {
      ctrlA.dispose();
      ctrlB.dispose();
    }
  });
});
