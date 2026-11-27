import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Clip,
  EffectsVideoItem,
  LocalMediaFile,
  Source
} from '../src/shared/types';
import {
  applyDedupQualityJitter,
  applyDedupToStereoPCM,
  buildDedupAudioFilter,
  buildDedupBaseVideoFilter,
  computeDedupTrimWindow,
  generateDedupRecipe,
  resolveStitchVariantCount
} from '../src/shared/dedup-engine';
import {
  V2_REGION_SPECS,
  adaptEffectsForRegion,
  convertBannerAmountToRegion,
  diagnoseRegionFissionPlan,
  type RegionMediaPoolEntry
} from '../src/shared/effects-regions';
import {
  createDynamicBannerLayer,
  createMediaEffectLayer,
  createTextDisclaimerLayer,
  defaultEffectsSubtitleConfig,
  remapMontageDialoguesToSubtitleCues
} from '../src/shared/effects-v2';
import { exportEffectsV2MultiLayer } from '../src/main/effects-v2-export';
import { inspectVideo, renderStitchBatch, runFFmpeg } from '../src/main/media-engine';
import { StudioController } from '../src/main/studio-controller';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function generateTestClip(
  outPath: string,
  color: string,
  freqHz: number,
  durationSec = 1.4
): Promise<void> {
  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    `color=c=${color}:s=360x640:r=30:d=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    outPath
  ]);
}

async function waitForQueueIdle(ctrl: StudioController, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 40));
  }
  expect(ctrl.taskQueue.length).toBe(0);
}

describe('Phase 1: Dedup Engine, V1 Cleanup & V2 Multi-Region Automatic Fission', () => {
  let rootTmp: string;
  let clipA: string;
  let clipB: string;

  beforeAll(async () => {
    rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-phase1-'));
    clipA = path.join(rootTmp, 'drama_hook.mp4');
    clipB = path.join(rootTmp, 'drama_climax.mp4');
    await Promise.all([
      generateTestClip(clipA, '0x1e3a8a', 440, 1.3),
      generateTestClip(clipB, '0x7c2d12', 587, 1.3)
    ]);
  }, 30_000);

  afterAll(() => {
    fs.rmSync(rootTmp, { recursive: true, force: true });
  });

  it('generates deterministic per-seed dedup recipes across off/light/medium/strong profiles', () => {
    const off = generateDedupRecipe('off', 'seed-1');
    expect(off.enabled).toBe(false);
    expect(buildDedupBaseVideoFilter(off, 720, 1280)).toBe('');
    expect(buildDedupAudioFilter(off)).toBe('');

    const lightA = generateDedupRecipe('light', 'seed-A');
    const lightB = generateDedupRecipe('light', 'seed-B');
    const lightARepeat = generateDedupRecipe('light', 'seed-A');
    expect(lightA).toEqual(lightARepeat);
    expect(lightA.enabled).toBe(true);
    expect(lightA.speedFactor).toBe(1);
    expect(lightA.zoomFactor).toBeGreaterThan(1.005);
    expect(lightA.zoomFactor).not.toBe(lightB.zoomFactor);

    const medium = generateDedupRecipe('medium', 'seed-M');
    expect(Math.abs(medium.speedFactor - 1)).toBeGreaterThanOrEqual(0.005);
    expect(Math.abs(medium.pitchRatio - 1)).toBeGreaterThanOrEqual(0.004);
    expect(buildDedupBaseVideoFilter(medium, 720, 1280, { includeSpeed: true })).toContain('unsharp=');
    expect(buildDedupAudioFilter(medium, { includeSpeed: true })).toContain('asetrate=');

    const strong = generateDedupRecipe('strong', 'seed-S');
    expect(strong.temporalNoiseStrength).toBeGreaterThanOrEqual(2);
    expect(strong.borderPx).toBeGreaterThanOrEqual(2);
    const strongVF = buildDedupBaseVideoFilter(strong, 720, 1280);
    expect(strongVF).toContain('noise=');
    expect(strongVF).toContain('drawbox=');
    expect(buildDedupAudioFilter(strong)).toContain('equalizer=');

    // PCM noise + gain perturbation stays finite and non-identical
    const pcm = new Float32Array(200).fill(0.25);
    applyDedupToStereoPCM(pcm, lightA);
    expect(pcm.some((v) => Number.isNaN(v))).toBe(false);
    expect(pcm[0]).not.toBeCloseTo(0.25, 4);

    // Stitch variant count rules
    expect(resolveStitchVariantCount('off', 10)).toBe(1);
    expect(resolveStitchVariantCount('light', 10, false)).toBe(2);
    expect(resolveStitchVariantCount('medium', 10, false)).toBe(3);
    expect(resolveStitchVariantCount('light', 10, true)).toBe(1);
    expect(resolveStitchVariantCount('strong', 10, false)).toBe(1);

    // Quality jitter & safe trim window
    const jittered = applyDedupQualityJitter(['-c:v', 'libx264', '-crf', '20'], {
      ...lightA,
      qualityDelta: 1
    });
    expect(jittered[3]).toBe('21');
    const trimmed = computeDedupTrimWindow(0, 1.5, strong, 30);
    expect(trimmed.start).toBeGreaterThan(0);
    expect(trimmed.duration).toBeLessThan(1.5);
  });

  it('converts FX currency cleanly, localizes banners/subtitles/disclaimers, intersects region media tags, and diagnoses gaps', () => {
    // 1. FX currency conversion with marketing rounding
    expect(convertBannerAmountToRegion('+$85.00', '巴西 · PIX (R$)')).toMatch(/^\+R\$ \d+/);
    const idr = convertBannerAmountToRegion('+$85.00', '印尼 · DANA (Rp)');
    expect(idr).toMatch(/^\+Rp [\d.]+$/);
    expect(idr).not.toContain(','); // IDR has 0 decimal places
    expect(convertBannerAmountToRegion('+$85.00', '欧洲 · PayPal (€)')).toContain('€');
    expect(convertBannerAmountToRegion('+$85.00', '中文 · 微信零钱 (¥)')).toContain('¥');

    // 2. Montage -> Effects subtitle remapping preserves multi-language `translations` cache
    const src: Source = {
      id: 'SRC-1',
      path: clipA,
      hash: 'f1-100-abc',
      duration: 10,
      width: 360,
      height: 640,
      tracks: [],
      audio: 1,
      episode: 1,
      displaySuffix: '',
      forcedLanguage: '',
      segments: [
        {
          start: 0.2,
          end: 1.1,
          text: '你居然敢赶我走？',
          translations: {
            en: 'How dare you kick me out?',
            pt: 'Como você ousa me expulsar?',
            id: 'Berani-beraninya kamu mengusirku?'
          }
        }
      ],
      languages: ['zh'],
      through: 10,
      visualThrough: 10,
      proposed: null,
      reviewed: [],
      highlights: [],
      error: null,
      voiceCost: 0,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1
    };
    const clip: Clip = {
      id: 'C1',
      source: 'SRC-1',
      audio: 1,
      pick: { start: 0, end: 1.3, kind: '高光', reason: '冲突', score: 90, role: 'hook' }
    };
    const cues = remapMontageDialoguesToSubtitleCues([clip], [src], 'en', 'addAll');
    expect(cues.length).toBe(1);
    expect(cues[0].translation).toBe('How dare you kick me out?');
    expect(cues[0].translations?.pt).toBe('Como você ousa me expulsar?');
    expect(cues[0].translations?.id).toBe('Berani-beraninya kamu mengusirku?');

    // 3. Multi-region adaptation with region-tagged media intersection & diagnostics
    const banner = createDynamicBannerLayer({ existingLayers: [], startTime: 0.2 });
    const disclaimer = createTextDisclaimerLayer({ existingLayers: [banner] });
    const bankLayer = createMediaEffectLayer({
      name: 'us_bank',
      mediaPath: '/lib/us_bank.mp4',
      mediaKind: 'video',
      width: 360,
      height: 640,
      duration: 2,
      hasAlpha: false,
      tags: ['银行页面', '美区'],
      existingLayers: [banner, disclaimer]
    });
    bankLayer.randomPoolTag = '银行页面';

    const makeFile = (p: string, name: string): LocalMediaFile => ({
      id: p,
      path: p,
      fileName: name,
      fileExtension: 'mp4',
      kind: 'video',
      folderRelativePath: '银行页面',
      folderLabel: '银行页面',
      fileSizeBytes: 1000,
      modifiedAt: Date.now()
    });
    const mediaPool: RegionMediaPoolEntry[] = [
      { file: makeFile('/lib/us_bank.mp4', 'us_bank.mp4'), tags: ['银行页面', '美区'] },
      { file: makeFile('/lib/br_pix_bank.mp4', 'br_pix_bank.mp4'), tags: ['银行页面', '巴西'] }
      // Intentionally NO Indonesia bank video -> should produce warning for ID!
    ];

    const baseItem: EffectsVideoItem = {
      id: 'ITEM-1',
      name: 'ep01_cut',
      path: clipA,
      width: 360,
      height: 640,
      duration: 1.3,
      audioTrack: 0,
      sourceBadge: '测试',
      selectedForBatch: true,
      subtitleCues: cues
    };
    const subCfg = { ...defaultEffectsSubtitleConfig(), enabled: true, displayMode: 'original' as const };

    const brAdapted = adaptEffectsForRegion({
      layers: [banner, disclaimer, bankLayer],
      item: baseItem,
      subtitleConfig: subCfg,
      targetRegion: '巴西 · PIX (R$)',
      mediaPool
    });
    const brBanner = brAdapted.layers.find((l) => l.kind === 'dynamicBanner')!;
    const brDisclaimer = brAdapted.layers.find((l) => l.kind === 'text')!;
    const brMedia = brAdapted.layers.find((l) => l.kind === 'media')!;
    expect(brBanner.bannerWalletStyle).toBe('PIX');
    expect(brBanner.bannerAmountText).toContain('R$');
    expect(brBanner.bannerTimeLabel).toBe('agora');
    expect(brDisclaimer.text).toBe(V2_REGION_SPECS['巴西 · PIX (R$)'].defaultDisclaimer);
    expect(brMedia.mediaPath).toBe('/lib/br_pix_bank.mp4');
    expect(brAdapted.swappedMediaLayers.length).toBe(1);
    expect(brAdapted.subtitleConfig.displayMode).toBe('translation');
    expect(brAdapted.subtitleCues?.[0].translation).toBe('Como você ousa me expulsar?');
    expect(brAdapted.warnings.length).toBe(0);

    // Diagnostics catch missing Indonesia media asset cleanly
    const diag = diagnoseRegionFissionPlan({
      regions: ['巴西 · PIX (R$)', '印尼 · DANA (Rp)'],
      items: [baseItem],
      layers: [banner, disclaimer, bankLayer],
      subtitleConfig: subCfg,
      mediaPool
    });
    expect(diag[0].warnings.length).toBe(0);
    expect(diag[1].warnings.some((w) => w.includes('ID-DANA') && w.includes('#印尼'))).toBe(true);
  });

  it('produces distinct real FFmpeg outputs under Effects V2 dedup (light/medium/strong) and Stitch dual-mode dedup', async () => {
    const infoA = await inspectVideo(clipA);
    const infoB = await inspectVideo(clipB);

    // 1. Effects V2 dedup: same input & banner with two seeds produce valid, hash-distinct MP4s
    const baseItem: EffectsVideoItem = {
      id: 'FX-DEDUP-1',
      name: 'dedup_base',
      path: clipA,
      width: infoA.width,
      height: infoA.height,
      duration: infoA.duration,
      audioTrack: 0,
      sourceBadge: '测试',
      selectedForBatch: true
    };
    const banner = createDynamicBannerLayer({ existingLayers: [], startTime: 0.1 });
    const outLight1 = path.join(rootTmp, 'fx_dedup_light_1.mp4');
    const outLight2 = path.join(rootTmp, 'fx_dedup_light_2.mp4');
    const outStrong = path.join(rootTmp, 'fx_dedup_strong.mp4');

    await Promise.all([
      exportEffectsV2MultiLayer({
        videoItem: baseItem,
        layers: [banner],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        aspectFit: '模糊填充',
        resolution: '720×1280 标准竖屏',
        destination: outLight1,
        dedupProfile: 'light',
        dedupSeed: 'fx-seed-001'
      }),
      exportEffectsV2MultiLayer({
        videoItem: baseItem,
        layers: [banner],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        aspectFit: '模糊填充',
        resolution: '720×1280 标准竖屏',
        destination: outLight2,
        dedupProfile: 'light',
        dedupSeed: 'fx-seed-002'
      }),
      exportEffectsV2MultiLayer({
        videoItem: baseItem,
        layers: [banner],
        originalVolume: 1,
        smartDucking: false,
        duckingFloorRatio: 0.68,
        aspectFit: '模糊填充',
        resolution: '720×1280 标准竖屏',
        destination: outStrong,
        dedupProfile: 'strong',
        dedupSeed: 'fx-seed-strong'
      })
    ]);

    expect(sha256File(outLight1)).not.toBe(sha256File(outLight2));
    const strongProbe = await inspectVideo(outStrong);
    expect(strongProbe.width).toBe(720);
    expect(strongProbe.height).toBe(1280);
    expect(strongProbe.tracks.length).toBe(1);

    // 2. Stitch fast-variant dedup (light) & strong full-reencode dedup on identical slice combos
    const identicalSlices = [
      {
        path: clipA,
        start: 0,
        duration: 0.8,
        audioTrack: infoA.audio,
        muted: false,
        width: infoA.width,
        height: infoA.height
      },
      {
        path: clipB,
        start: 0,
        duration: 0.8,
        audioTrack: infoB.audio,
        muted: false,
        width: infoB.width,
        height: infoB.height
      }
    ];
    const stitchFast1 = path.join(rootTmp, 'stitch_fast_1.mp4');
    const stitchFast2 = path.join(rootTmp, 'stitch_fast_2.mp4');
    await renderStitchBatch({
      tasks: [
        { destination: stitchFast1, slices: identicalSlices },
        { destination: stitchFast2, slices: identicalSlices }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '模糊填充',
      normalizeAudio: true,
      concurrency: 2,
      dedupProfile: 'light',
      dedupForceReencode: false,
      dedupRunSalt: 'stitch-fast-salt'
    });
    expect(fs.existsSync(stitchFast1)).toBe(true);
    expect(fs.existsSync(stitchFast2)).toBe(true);
    expect(sha256File(stitchFast1)).not.toBe(sha256File(stitchFast2));

    const stitchStrong1 = path.join(rootTmp, 'stitch_strong_1.mp4');
    const stitchStrong2 = path.join(rootTmp, 'stitch_strong_2.mp4');
    await renderStitchBatch({
      tasks: [
        { destination: stitchStrong1, slices: identicalSlices },
        { destination: stitchStrong2, slices: identicalSlices }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '模糊填充',
      normalizeAudio: false,
      concurrency: 2,
      dedupProfile: 'strong',
      dedupRunSalt: 'stitch-strong-salt'
    });
    expect(sha256File(stitchStrong1)).not.toBe(sha256File(stitchStrong2));
  }, 45_000);

  it('defaults Stitch dedupProfile to off and runs end-to-end V2 multi-region fission with region subfolders & dedup', async () => {
    const storeDir = path.join(rootTmp, 'e2e-region-fission-store');
    const exportDir = path.join(rootTmp, 'e2e-region-fission-out');
    const ctrl = new StudioController({ storageRoot: storeDir });
    try {
      // Default dedup profile MUST be 'off'
      expect(ctrl.project.stitch.dedupProfile).toBe('off');
      expect(ctrl.project.stitch.dedupForceReencode).toBe(false);

      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        exportFolderPath: exportDir
      });
      await ctrl.importPathsToEffects([clipA]);
      ctrl.addEffectsBuiltinLayer('dynamicBanner');
      ctrl.addEffectsBuiltinLayer('text', { text: '仅供娱乐展示' });

      const item = ctrl.project.effects.items[0];
      await ctrl.enqueueEffectsV2Batch({
        itemIDs: [item.id],
        customParentDir: exportDir,
        batchName: 'fission_3regions',
        dedupProfile: 'light',
        regionFission: {
          regions: ['美区 · PayPal ($)', '巴西 · PIX (R$)', '印尼 · DANA (Rp)'],
          convertBannerCurrency: true,
          matchRegionMediaTags: true,
          switchSubtitleLanguage: true,
          localizeDisclaimerText: true,
          createRegionSubfolders: true
        }
      });

      await waitForQueueIdle(ctrl, 45_000);

      expect(ctrl.project.exports.length).toBe(3);
      const paths = ctrl.project.exports.map((e) => e.path);
      for (const p of paths) {
        expect(fs.existsSync(p)).toBe(true);
      }
      // Verify 3 distinct region subfolders & region tags
      expect(paths.some((p) => p.includes('美区PayPal') && p.includes('US-PayPal'))).toBe(true);
      expect(paths.some((p) => p.includes('巴西PIX') && p.includes('BR-PIX'))).toBe(true);
      expect(paths.some((p) => p.includes('印尼DANA') && p.includes('ID-DANA'))).toBe(true);

      // Verify all 3 outputs have distinct file hashes
      const hashes = new Set(paths.map((p) => sha256File(p)));
      expect(hashes.size).toBe(3);

      // Also verify Stitch dedup settings persist cleanly
      ctrl.updateStitchSettings({ dedupProfile: 'medium', dedupForceReencode: true });
      ctrl.dispose();
      const reloaded = new StudioController({ storageRoot: storeDir });
      try {
        expect(reloaded.project.stitch.dedupProfile).toBe('medium');
        expect(reloaded.project.stitch.dedupForceReencode).toBe(true);
      } finally {
        reloaded.dispose();
      }
    } finally {
      ctrl.dispose();
    }
  }, 60_000);
});
