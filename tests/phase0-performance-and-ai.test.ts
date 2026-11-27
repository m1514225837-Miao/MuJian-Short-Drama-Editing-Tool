import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DRAMA_FOCUS_DIRECTIVES, type JobProgressEvent, type Source } from '../src/shared/types';
import { AnalysisRunner } from '../src/main/analysis-director';
import { createDefaultLibrary, loadLibraryFromDisk } from '../src/main/disk-and-secrets';
import { inspectVideo, renderStitchBatch, runFFmpeg } from '../src/main/media-engine';
import {
  DiskExistenceCache,
  LibraryPersistenceScheduler
} from '../src/main/persistence-manager';
import {
  computeSoftwareThreadLimit,
  isNVENCConcurrencyError,
  resolveHardwareConcurrencyInfo,
  runConcurrentPool
} from '../src/main/render-pool';
import { StudioController } from '../src/main/studio-controller';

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

async function waitForQueueIdle(ctrl: StudioController, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 30));
  }
  expect(ctrl.taskQueue.length).toBe(0);
}

describe('Phase 0: Persistence, Concurrency Pool, Dual-Lane Queue & AI Upgrades', () => {
  let rootTmp: string;
  let clipA: string;
  let clipB: string;

  beforeAll(async () => {
    rootTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-phase0-'));
    clipA = path.join(rootTmp, 'ep01.mp4');
    clipB = path.join(rootTmp, 'ep02.mp4');
    await Promise.all([
      generateTestClip(clipA, '0x1d4ed8', 440, 1.3),
      generateTestClip(clipB, '0x15803d', 523, 1.3)
    ]);
  }, 30_000);

  afterAll(() => {
    fs.rmSync(rootTmp, { recursive: true, force: true });
  });

  it('caches filesystem existence/size and refreshes accurately on invalidation', () => {
    const cache = new DiskExistenceCache({ ttlMs: 10_000 });
    const dir = path.join(rootTmp, 'cache-probe-dir');
    const file = path.join(dir, 'sample.txt');

    expect(cache.exists(file)).toBe(false);
    expect(cache.isDirectory(dir)).toBe(false);
    expect(cache.fileSize(file)).toBeNull();

    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, 'hello-phase0', 'utf8');

    // Still returns cached negative entry until invalidated
    expect(cache.exists(file)).toBe(false);

    cache.invalidatePrefix(dir);
    expect(cache.isDirectory(dir)).toBe(true);
    expect(cache.exists(file)).toBe(true);
    expect(cache.fileSize(file)).toBe(12);

    fs.rmSync(file, { force: true });
    cache.invalidate(file);
    expect(cache.exists(file)).toBe(false);
  });

  it('coalesces rapid library mutations into a single async atomic write and supports flushSync', async () => {
    const storeDir = path.join(rootTmp, 'persist-debounce');
    const lib = createDefaultLibrary();
    const scheduler = new LibraryPersistenceScheduler({
      storageRoot: storeDir,
      getLibrary: () => lib,
      isLocked: () => false,
      debounceMs: 80
    });

    for (let i = 1; i <= 10; i++) {
      lib.projects[0].name = `剧集版本-${i}`;
      scheduler.schedule();
    }

    expect(scheduler.writeCount).toBe(0);
    await new Promise((r) => setTimeout(r, 150));
    await scheduler.waitForIdle();

    expect(scheduler.writeCount).toBe(1);
    const loaded1 = loadLibraryFromDisk(storeDir);
    expect(loaded1.locked).toBe(false);
    expect(loaded1.library.projects[0].name).toBe('剧集版本-10');

    // Immediate synchronous flush before exit never loses last-moment edits
    lib.projects[0].name = '退出前最终名';
    scheduler.schedule();
    scheduler.flushSync();
    expect(scheduler.writeCount).toBe(2);
    const loaded2 = loadLibraryFromDisk(storeDir);
    expect(loaded2.library.projects[0].name).toBe('退出前最终名');
  });

  it('computes cross-platform Mac/Win hardware concurrency and handles NVENC session errors', async () => {
    const macM1 = resolveHardwareConcurrencyInfo('auto', 'h264_videotoolbox', {
      platform: 'darwin',
      arch: 'arm64',
      cpuCores: 8
    });
    expect(macM1.recommended).toBe(3);
    expect(macM1.effective).toBe(3);

    const macM3Max = resolveHardwareConcurrencyInfo('auto', 'h264_videotoolbox', {
      platform: 'darwin',
      arch: 'arm64',
      cpuCores: 14
    });
    expect(macM3Max.recommended).toBe(4);

    const winNvenc = resolveHardwareConcurrencyInfo('auto', 'h264_nvenc', {
      platform: 'win32',
      arch: 'x64',
      cpuCores: 16
    });
    expect(winNvenc.recommended).toBe(2);
    expect(winNvenc.effective).toBe(2);

    const winLaptop = resolveHardwareConcurrencyInfo('auto', null, {
      platform: 'win32',
      arch: 'x64',
      cpuCores: 4
    });
    expect(winLaptop.recommended).toBe(1);

    const manualOverride = resolveHardwareConcurrencyInfo(3, 'h264_nvenc', {
      platform: 'win32',
      arch: 'x64',
      cpuCores: 8
    });
    expect(manualOverride.effective).toBe(3);
    expect(manualOverride.recommended).toBe(2);

    expect(computeSoftwareThreadLimit(1, 8)).toBeUndefined();
    expect(computeSoftwareThreadLimit(2, 8)).toBe(4);
    expect(isNVENCConcurrencyError('OpenEncodeSessionEx failed: incompatible client key')).toBe(true);
    expect(isNVENCConcurrencyError('NVENC out of memory')).toBe(true);
    expect(isNVENCConcurrencyError('No such file or directory')).toBe(false);

    // Pool dynamic throttle + continueOnError fault tolerance
    let activeNow = 0;
    let maxAfterThrottle = 0;
    let throttled = false;
    const pool = await runConcurrentPool(
      [0, 1, 2, 3, 4],
      3,
      async (n, _idx, controls) => {
        activeNow += 1;
        if (throttled && activeNow > maxAfterThrottle) {
          maxAfterThrottle = activeNow;
        }
        await new Promise((r) => setTimeout(r, 25));
        if (n === 0) {
          controls.throttleTo(1);
          throttled = true;
        }
        if (n === 2) {
          activeNow -= 1;
          throw new Error('simulated single-item failure');
        }
        activeNow -= 1;
        return n * 10;
      },
      { continueOnError: true }
    );

    expect(pool.peakConcurrency).toBe(3);
    expect(pool.errors.length).toBe(1);
    expect(pool.errors[0].index).toBe(2);
    expect(pool.results[0]).toBe(0);
    expect(pool.results[1]).toBe(10);
    expect(pool.results[2]).toBeUndefined();
    expect(pool.results[3]).toBe(30);
    expect(pool.results[4]).toBe(40);
  });

  it('passes full DRAMA_FOCUS_DIRECTIVES in analyze, runs cloud episodes concurrently, and runs AI + Render lanes in parallel without spamming full snapshots', async () => {
    const storageRoot = path.join(rootTmp, 'dual-lane-store');
    const capturedInstructions: string[] = [];
    let aiActive = 0;
    let peakAiEpisodes = 0;
    let sawDualLaneOverlap = false;

    const fakeRunner = new AnalysisRunner();
    fakeRunner.runSource = async (params) => {
      capturedInstructions.push(params.focusInstruction ?? '');
      aiActive += 1;
      if (aiActive > peakAiEpisodes) peakAiEpisodes = aiActive;
      await params.allow(0.05);
      for (let step = 1; step <= 4; step++) {
        params.save(
          {
            ...params.original,
            aiCost: params.original.aiCost + 0.01,
            inputTokens: params.original.inputTokens + 100
          },
          `分析步骤 ${step}/4`
        );
        await new Promise((r) => setTimeout(r, 35));
      }
      aiActive -= 1;
      return {
        ...params.original,
        aiCost: params.original.aiCost + 0.04,
        inputTokens: params.original.inputTokens + 400,
        highlights: [
          {
            id: `HL-${params.original.episode}`,
            source: params.original.id,
            audio: params.original.audio,
            pick: {
              start: 0.1,
              end: 1.0,
              kind: '反转打脸',
              reason: '高能冲突',
              score: 92,
              role: 'climax'
            }
          }
        ]
      } as Source;
    };
    fakeRunner.directMontage = async () => ({
      candidates: [],
      cost: 0,
      input: 0,
      output: 0
    });

    const progressEvents: JobProgressEvent[] = [];
    let fullStateUpdates = 0;

    const ctrl = new StudioController({
      storageRoot,
      analysisRunner: fakeRunner,
      progressThrottleMs: 10,
      onStateChanged: (snap) => {
        fullStateUpdates += 1;
        const lanesRunning = new Set(
          snap.taskQueue.filter((j) => j.status === 'running').map((j) => j.lane)
        );
        if (lanesRunning.has('ai') && lanesRunning.has('render')) {
          sawDualLaneOverlap = true;
        }
      },
      onJobProgress: (evt) => {
        progressEvents.push(evt);
        if (Object.keys(evt.activePhasesByJobID).length >= 2) {
          sawDualLaneOverlap = true;
        }
      }
    });

    try {
      // Configure dummy keys so analyze does not fail credential validation
      ctrl.secrets.set('Groq', 'gsk_test_phase0');
      ctrl.secrets.set('OpenAI', 'sk_test_phase0');
      ctrl.updateProject({ focusStyle: '打脸爽感', customFocusPrompt: '重点抓前3秒钩子' });

      // Import 2 episodes + seed a clip so render lane can export while AI lane analyzes
      await ctrl.addSources([clipA, clipB]);
      const proj = ctrl.project;
      expect(proj.sources.length).toBe(2);

      // Add a timeline clip from ep01 so we can kick off an exportSingle on the render lane
      ctrl.appendClipsToTimeline(
        [
          {
            id: 'CLIP-RENDER-1',
            source: proj.sources[0].id,
            audio: proj.sources[0].audio,
            pick: {
              start: 0,
              end: 1.1,
              kind: '测试片段',
              reason: '并发渲染测试',
              score: 90,
              role: 'hook'
            }
          }
        ],
        '并发渲染测试'
      );

      const stateUpdatesBeforeJobs = fullStateUpdates;

      // Enqueue AI analysis (ai lane) AND single export (render lane) back-to-back
      ctrl.enqueueAnalyze({
        checkedIDs: proj.sources.map((s) => s.id),
        includeAnalyzed: true,
        keepTranscript: false
      });
      await ctrl.exportSingle(path.join(rootTmp, 'dual-lane-out.mp4'));

      await waitForQueueIdle(ctrl, 30_000);

      // 1. Full DRAMA_FOCUS_DIRECTIVES was passed into analyze!
      expect(capturedInstructions.length).toBe(2);
      for (const inst of capturedInstructions) {
        expect(inst).toContain('【打脸爽感】');
        expect(inst).toContain(DRAMA_FOCUS_DIRECTIVES['打脸爽感']);
        expect(inst).toContain('重点抓前3秒钩子');
      }

      // 2. Cloud multi-episode analysis ran concurrently across the 2 episodes
      expect(peakAiEpisodes).toBe(2);

      // 3. AI lane and Render lane ran simultaneously in parallel
      expect(sawDualLaneOverlap).toBe(true);
      expect(fs.existsSync(path.join(rootTmp, 'dual-lane-out.mp4'))).toBe(true);

      // 4. High-frequency progress went through lightweight onJobProgress rather than flooding full snapshots
      expect(progressEvents.length).toBeGreaterThan(0);
      expect(fullStateUpdates - stateUpdatesBeforeJobs).toBeLessThan(20);
    } finally {
      ctrl.dispose();
    }
  }, 30_000);

  it('runs concurrent renderStitchBatch cleanly and tolerates single-item failures in exportEffectsV2Batch', async () => {
    // 1. Real FFmpeg concurrent stitch batch (concurrency = 2)
    const stitchDir = path.join(rootTmp, 'concurrent-stitch');
    const infoA = await inspectVideo(clipA);
    const infoB = await inspectVideo(clipB);
    const out1 = path.join(stitchDir, 'combo_01.mp4');
    const out2 = path.join(stitchDir, 'combo_02.mp4');

    const completedIdx: number[] = [];
    await renderStitchBatch({
      tasks: [
        {
          destination: out1,
          slices: [
            {
              path: clipA,
              start: 0,
              duration: 0.7,
              audioTrack: infoA.audio,
              muted: false,
              width: infoA.width,
              height: infoA.height
            },
            {
              path: clipB,
              start: 0,
              duration: 0.7,
              audioTrack: infoB.audio,
              muted: false,
              width: infoB.width,
              height: infoB.height
            }
          ]
        },
        {
          destination: out2,
          slices: [
            {
              path: clipB,
              start: 0.1,
              duration: 0.7,
              audioTrack: infoB.audio,
              muted: false,
              width: infoB.width,
              height: infoB.height
            },
            {
              path: clipA,
              start: 0.1,
              duration: 0.7,
              audioTrack: infoA.audio,
              muted: false,
              width: infoA.width,
              height: infoA.height
            }
          ]
        }
      ],
      resolution: '720×1280 标准竖屏',
      aspectFit: '模糊填充',
      normalizeAudio: true,
      concurrency: 2,
      onTaskComplete: (idx) => {
        completedIdx.push(idx);
      }
    });

    expect(completedIdx.sort()).toEqual([0, 1]);
    expect(fs.existsSync(out1)).toBe(true);
    expect(fs.existsSync(out2)).toBe(true);

    // 2. Partial-failure fault tolerance in exportEffectsV2Batch + persistence of exportConcurrency & bannerAccentColor
    const fxStore = path.join(rootTmp, 'fx-fault-tolerance');
    const fxOutDir = path.join(rootTmp, 'fx-partial-out');
    const ctrl = new StudioController({ storageRoot: fxStore });
    try {
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        exportFolderPath: fxOutDir,
        exportConcurrency: 2
      });
      await ctrl.importPathsToEffects([clipA, clipB]);
      ctrl.addEffectsBuiltinLayer('dynamicBanner');
      const banner = ctrl.project.effects.layers.find((l) => l.kind === 'dynamicBanner')!;
      ctrl.updateEffectsLayer(banner.id, { bannerAccentColor: '#F59E0B' });
      const secondItem = ctrl.project.effects.items[1];
      ctrl.updateEffectsLayerForVideo(secondItem.id, banner.id, { bannerAccentColor: '#3B82F6' });

      // Point second item at an unreadable corrupted MP4 on disk so enqueue succeeds and FFmpeg fails mid-batch
      const corruptClip = path.join(rootTmp, 'corrupt-video.mp4');
      fs.writeFileSync(corruptClip, Buffer.from('not-a-real-mp4-payload'));
      secondItem.path = corruptClip;
      ctrl.project.effects.items[0].selectedForBatch = true;
      secondItem.selectedForBatch = true;

      await ctrl.enqueueEffectsV2Batch({
        customParentDir: fxOutDir,
        batchName: 'partial_fault_test',
        itemIDs: ctrl.project.effects.items.map((i) => i.id)
      });

      await waitForQueueIdle(ctrl, 30_000);

      // The valid first video STILL succeeded and registered in project exports!
      expect(ctrl.project.exports.length).toBe(1);
      expect(fs.existsSync(ctrl.project.exports[0].path)).toBe(true);
      // Partial failure was reported cleanly without crashing the whole batch
      expect(ctrl.project.lastError).toContain('部分失败');
      expect(ctrl.project.lastError).toContain('成功 1 条');
      expect(ctrl.project.lastError).toContain('失败 1 条');

      // Reload verifies exportConcurrency and bannerAccentColor override survived restart
      ctrl.dispose();
      const reloaded = new StudioController({ storageRoot: fxStore });
      try {
        expect(reloaded.displaySettings.exportConcurrency).toBe(2);
        const reloadedBanner = reloaded.project.effects.layers.find((l) => l.kind === 'dynamicBanner');
        expect(reloadedBanner?.bannerAccentColor).toBe('#F59E0B');
        expect(
          reloaded.project.effects.items[1].layerOverrides?.[reloadedBanner!.id]?.bannerAccentColor
        ).toBe('#3B82F6');
      } finally {
        reloaded.dispose();
      }
    } finally {
      ctrl.dispose();
    }
  }, 45_000);
});
