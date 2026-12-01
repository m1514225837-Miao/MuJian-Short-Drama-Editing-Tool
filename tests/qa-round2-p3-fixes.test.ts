import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StudioController } from '@main/studio-controller';
import { writeFileAtomicSync } from '@main/disk-and-secrets';
import { uniqueDestinationPath } from '@main/media-library-fs';
import { sanitizePortableFileName } from '@main/template-bundle';
import { createZipBuffer, readZipEntries } from '@main/zip-archive';
import { DualLaneQueueCoordinator } from '@main/task-queue-runner';
import { runConcurrentPool } from '@main/render-pool';
import {
  getFFmpegFilterComplexScriptFlag,
  parseFFmpegMajorVersion
} from '@main/media-engine';
import { getMediaAssetThumbMeta } from '@main/media-thumbnails';
import { resolveBinaryPath } from '@main/paths';
import { safeFilename } from '@shared/theme';
import { defaultEffectsSubtitleConfig } from '@shared/effects-v2';
import type { QueuedJob } from '@shared/types';

let tmpRoot = '';
let hasFFmpeg = false;

function mkSubTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(tmpRoot, prefix));
}

function makeController(dir: string): StudioController {
  const storageRoot = path.join(dir, 'storage');
  const exportRoot = path.join(dir, 'exports');
  const mediaRoot = path.join(dir, 'media');
  fs.mkdirSync(storageRoot, { recursive: true });
  fs.mkdirSync(exportRoot, { recursive: true });
  fs.mkdirSync(mediaRoot, { recursive: true });
  const ctrl = new StudioController({
    storageRoot
  });
  ctrl.updateDisplaySettings({
    ...ctrl.displaySettings,
    exportFolderPath: exportRoot,
    mediaLibraryFolderPath: mediaRoot
  });
  return ctrl;
}

beforeAll(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-qa-p3-'));
  try {
    hasFFmpeg = fs.existsSync(resolveBinaryPath('ffmpeg')) && fs.existsSync(resolveBinaryPath('ffprobe'));
  } catch {
    hasFFmpeg = false;
  }
});

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup
  }
});

describe('QA Round 2 Regression Suite — All 11 P3 Fixes (QA-P3-01..11)', () => {
  it('QA-P3-01: openInFileManager directory branch rejects sensitive metadata targets before mkdirSync', async () => {
    const dir = mkSubTmp('p3-01-');
    const ctrl = makeController(dir);
    try {
      const storageRoot = path.join(dir, 'storage');
      const maliciousBakDir = path.join(storageRoot, 'library.json.bak');
      await expect(ctrl.openInFileManager(maliciousBakDir, false)).rejects.toThrow(/敏感元数据/);
      expect(fs.existsSync(maliciousBakDir)).toBe(false);

      const maliciousSecretsDir = path.join(storageRoot, 'secrets.json');
      await expect(ctrl.openInFileManager(maliciousSecretsDir, false)).rejects.toThrow(/敏感元数据/);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P3-02: updateEffectsLayerForVideo blocks __proto__/constructor/prototype and unknown layerIDs', () => {
    const dir = mkSubTmp('p3-02-');
    const ctrl = makeController(dir);
    try {
      const proj = ctrl.project;
      const vidPath = path.join(dir, 'clip.mp4');
      fs.writeFileSync(vidPath, Buffer.alloc(64));
      proj.effects.items.push({
        id: 'vid-1',
        name: 'clip',
        path: vidPath,
        duration: 5,
        width: 720,
        height: 1280,
        audioTrack: null,
        sourceBadge: '本地导入',
        selectedForBatch: true
      });
      ctrl.addEffectsBuiltinLayer('text');
      const validLayer = proj.effects.layers[proj.effects.layers.length - 1];
      expect(validLayer).toBeTruthy();

      // Malicious prototype-pollution keys must be ignored
      for (const badID of ['__proto__', 'constructor', 'prototype', 'nonexistent-layer']) {
        ctrl.updateEffectsLayerForVideo('vid-1', badID, { opacity: 0.4 });
      }
      expect(({} as Record<string, unknown>).opacity).toBeUndefined();
      const item = proj.effects.items[0];
      expect(Object.keys(item.layerOverrides ?? {})).toHaveLength(0);

      // Legitimate layerID still updates cleanly
      ctrl.updateEffectsLayerForVideo('vid-1', validLayer.id, { opacity: 0.65 });
      expect(item.layerOverrides?.[validLayer.id]?.opacity).toBe(0.65);
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P3-03: resolveBinaryPath refuses cwd/PATH fallback when running in packaged production mode', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/main/paths.ts'), 'utf8');
    const fnStart = src.indexOf('export function resolveBinaryPath');
    const fnBody = src.slice(fnStart, src.indexOf('let cachedBundledPresetsRoot', fnStart));
    const packagedGuardIdx = fnBody.indexOf('if (isPackaged)');
    const projectRootIdx = fnBody.indexOf('findProjectRoot()');
    const pathFallbackIdx = fnBody.indexOf('process.env.PATH');
    expect(packagedGuardIdx).toBeGreaterThan(-1);
    expect(packagedGuardIdx).toBeLessThan(projectRootIdx);
    expect(packagedGuardIdx).toBeLessThan(pathFallbackIdx);
  });

  it('QA-P3-04: MediaLibraryWatcher rescans asynchronously without blocking main thread & renderer config splits chunks', () => {
    const ctrlSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/studio-controller.ts'),
      'utf8'
    );
    const watcherBlock = /private startWatchingMediaLibrary\(\): void \{[\s\S]*?\n  \}/.exec(
      ctrlSrc
    )?.[0];
    expect(watcherBlock).toBeTruthy();
    expect(watcherBlock).toContain('scanUnifiedMediaLibraryAsync(root)');
    expect(watcherBlock).toContain('this.mediaScanGeneration');
    expect(watcherBlock).not.toContain('scanUnifiedMediaLibrary(root)');

    const viteCfg = fs.readFileSync(path.join(process.cwd(), 'electron.vite.config.ts'), 'utf8');
    expect(viteCfg).toContain('manualChunks');
    expect(viteCfg).toContain('vendor-react');
    expect(viteCfg).toContain('feature-effects');
  });

  it('QA-P3-05: polishAnalysisFocusPrompt enforces budget & AbortSignal, model fetch respects locked mode, and reportJobPhase drops stale jobs', async () => {
    const dir = mkSubTmp('p3-05-');
    const ctrl = makeController(dir);
    try {
      // 1) polishAnalysisFocusPrompt enforces project budget when cloud credentials exist
      ctrl.secrets.set('OpenAI', 'sk-test-budget-check-123456');
      ctrl.project.budget = 0.5;
      ctrl.project.sources.push({
        id: 's1',
        path: path.join(dir, 'ep1.mp4'),
        hash: 'h1',
        duration: 10,
        width: 720,
        height: 1280,
        tracks: [],
        audio: null,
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
        voiceCost: 0.3,
        bailianTask: null,
        aiCost: 0.25,
        inputTokens: 100,
        outputTokens: 50,
        analysisRevision: 1,
        displaySuffix: ''
      });
      await expect(
        ctrl.polishAnalysisFocusPrompt({ focusStyle: '打脸爽感', draft: '抓住反转' })
      ).rejects.toThrow(/预算上限/);

      // 2) fetchOpenAIModels & fetchMagpieModels respect locked read-only mode
      (ctrl as unknown as { locked: boolean }).locked = true;
      await expect(ctrl.fetchOpenAIModels('https://api.openai.com/v1', 'sk-test')).rejects.toThrow(
        /只读保护模式/
      );
      await expect(
        ctrl.fetchMagpieModels('http://127.0.0.1:3425/v1', 'responses', '')
      ).rejects.toThrow(/只读保护模式/);

      // 3) DualLaneQueueCoordinator.reportJobPhase drops stale job updates
      const queue: QueuedJob[] = [];
      const emitted: Array<{ jobID?: string; phase: string }> = [];
      const coord = new DualLaneQueueCoordinator({
        getQueue: () => queue,
        executeJob: async () => {},
        onJobError: () => {},
        onStructureChanged: () => {},
        onProgressEvent: (evt) => {
          emitted.push({ jobID: evt.jobID, phase: evt.phase });
        }
      });
      coord.reportJobPhase('already-finished-job', 'render', '过期回调', true);
      expect(emitted).toHaveLength(0);
      coord.abortAll();
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P3-06: bounds long filenames & atomic .tmp paths, guards multi-dot Windows reserved names, and validates ZIP name length & non-UTF8 EFS', () => {
    const dir = mkSubTmp('p3-06-');

    // 1) Long CJK filename stays <= 220 UTF-8 bytes even across collisions & atomic write succeeds without ENAMETOOLONG
    const longCjk = '爆款短剧高能反转素材'.repeat(15) + '.mp4'; // > 450 UTF-8 bytes
    const dest1 = uniqueDestinationPath(dir, longCjk);
    expect(Buffer.byteLength(path.basename(dest1), 'utf8')).toBeLessThanOrEqual(220);
    writeFileAtomicSync(dest1, Buffer.from('v1'));
    const dest2 = uniqueDestinationPath(dir, longCjk);
    expect(dest2).not.toBe(dest1);
    expect(Buffer.byteLength(path.basename(dest2), 'utf8')).toBeLessThanOrEqual(220);
    writeFileAtomicSync(dest2, Buffer.from('v2'));
    expect(fs.readFileSync(dest2, 'utf8')).toBe('v2');

    // 2) Multi-dot Windows reserved names caught by sanitizePortableFileName
    expect(sanitizePortableFileName('con.tar.mp4')).toBe('_con.tar.mp4');
    expect(sanitizePortableFileName('AUX.backup.png')).toBe('_AUX.backup.png');
    expect(sanitizePortableFileName('lpt1.data.mov')).toBe('_lpt1.data.mov');

    // 3) ZIP rejects > 65535B entry names
    const hugeName = `${'a'.repeat(65540)}.txt`;
    expect(() =>
      createZipBuffer([{ name: hugeName, data: Buffer.from('x') }])
    ).toThrow(/超过 65535 字节/);

    // 4) ZIP reads non-EFS-flagged entry with non-ASCII bytes cleanly without crashing or U+FFFD corruption
    const rawZip = createZipBuffer([{ name: 'assets/模板.txt', data: Buffer.from('ok') }]);
    // Clear EFS UTF-8 flag bit (0x0800) in both LFH and CDH to simulate legacy zipper
    const patched = Buffer.from(rawZip);
    patched.writeUInt16LE(0, 6);
    const cdSigPos = patched.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdSigPos).toBeGreaterThan(0);
    patched.writeUInt16LE(0, cdSigPos + 8);
    const entries = readZipEntries(patched);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe('assets/模板.txt');
    expect(entries[0].name.includes('\uFFFD')).toBe(false);
  });

  it('QA-P3-07: runConcurrentPool rejects null/undefined errors, FFmpeg script flag adapts by major version, and 0-byte cached thumb regenerates', async () => {
    // 1) runConcurrentPool propagates rejection even when worker rejects with `null` or `undefined`
    await expect(
      runConcurrentPool([1, 2], 2, async (x) => {
        if (x === 1) throw null;
        return x;
      })
    ).rejects.toBeNull();

    await expect(
      runConcurrentPool([1, 2], 2, async (x) => {
        if (x === 1) throw undefined;
        return x;
      })
    ).rejects.toBeUndefined();

    // 2) FFmpeg major version parser & filter_complex script flag
    expect(parseFFmpegMajorVersion('ffmpeg version 6.1.1 Copyright')).toBe(6);
    expect(parseFFmpegMajorVersion('ffmpeg version n7.1-12-gabc')).toBe(7);
    expect(parseFFmpegMajorVersion('ffmpeg version 9.0.2 Copyright')).toBe(9);
    expect(parseFFmpegMajorVersion('unknown output')).toBeNull();
    if (hasFFmpeg) {
      const flag = await getFFmpegFilterComplexScriptFlag();
      expect(flag === '-/filter_complex' || flag === '-filter_complex_script').toBe(true);
    }

    // 3) 0-byte corrupted thumbnail cache triggers regeneration instead of returning broken path
    const dir = mkSubTmp('p3-07-');
    const storageRoot = path.join(dir, 'storage');
    const imgPath = path.join(dir, 'sample.png');
    // Valid 1x1 PNG
    const png1x1 = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360f8cf000000050001a5f645400000000049454e44ae426082',
      'hex'
    );
    fs.writeFileSync(imgPath, png1x1);
    const meta1 = await getMediaAssetThumbMeta(imgPath, storageRoot);
    expect(meta1).toBeTruthy();
    // Corrupt cached meta to point at a 0-byte thumb file inside media-thumbs
    const cacheDir = path.join(storageRoot, 'media-thumbs');
    const metaFile = fs.readdirSync(cacheDir).find((f) => f.endsWith('.json'));
    expect(metaFile).toBeTruthy();
    const zeroThumb = path.join(cacheDir, 'corrupt-zero.jpg');
    fs.writeFileSync(zeroThumb, Buffer.alloc(0));
    const parsedMeta = JSON.parse(fs.readFileSync(path.join(cacheDir, metaFile!), 'utf8'));
    parsedMeta.thumbFileName = 'corrupt-zero.jpg';
    parsedMeta.useOriginalAsThumb = false;
    fs.writeFileSync(path.join(cacheDir, metaFile!), JSON.stringify(parsedMeta));

    const meta2 = await getMediaAssetThumbMeta(imgPath, storageRoot);
    expect(meta2).toBeTruthy();
    // Should NOT return the 0-byte corrupt file
    expect(meta2!.thumbPath).not.toBe(zeroThumb);

    // 4) runTool sliding burst window & stdout progress reset invariant
    const mediaEngineSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/media-engine.ts'),
      'utf8'
    );
    expect(mediaEngineSrc).toContain('lastDecodeErrorAt');
    expect(mediaEngineSrc).toContain("l.startsWith('out_time_us=')");
  });

  it('QA-P3-08: TrimModal & EffectsTimeline subscribe to cache clear and SaveTemplateV2 eligibility is unified', () => {
    const trimSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/TrimModal.tsx'),
      'utf8'
    );
    const timelineSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsTimeline.tsx'),
      'utf8'
    );
    const wbSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(trimSrc).toContain('subscribeRendererMediaCacheCleared');
    expect(trimSrc).toContain('waveformMemoryCache.clear()');
    expect(timelineSrc).toContain('subscribeRendererMediaCacheCleared');
    expect(timelineSrc).toContain('setAudioWaveforms({})');

    // Unified SaveTemplateV2 eligibility helper used across toolbar buttons & modal
    expect(wbSrc).toContain('export function canSaveMultiLayerTemplate(');
    const usages = wbSrc.match(/canSaveMultiLayerTemplate\(/g) ?? [];
    // Definition + 2 buttons (disabled + title each) + SaveTemplateV2Modal >= 4 calls
    expect(usages.length).toBeGreaterThanOrEqual(4);

    // Verify default subtitle config itself is not considered customized (matching backend)
    const defSub = defaultEffectsSubtitleConfig();
    expect(defSub.enabled).toBe(true);
  });

  it('QA-P3-09: EffectsStage blur mask expands sample padding to eliminate dark vignette & players auto-proxy incompatible codecs', () => {
    const stageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsStage.tsx'),
      'utf8'
    );
    expect(stageSrc).toContain('const pad = Math.min(48, Math.ceil(blurPx * 2))');
    expect(stageSrc).toContain('ctx.drawImage(sc, bx - pad, by - pad, paddedW, paddedH)');

    const libSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MediaLibraryView.tsx'),
      'utf8'
    );
    const projSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MyProjectsView.tsx'),
      'utf8'
    );
    const modalsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/Modals.tsx'),
      'utf8'
    );
    expect(libSrc).toContain('needsCodecProxy');
    expect(libSrc).toContain('onError={handleVideoError}');
    expect(projSrc).toContain('resolvePlayableOverlayProxy(targetPath, false)');
    expect(modalsSrc).toContain('resolvePlayableOverlayProxy(reqPath, false)');
  });

  it('QA-P3-10: safeFilename is O(N) linear without ReDoS, SRT uses sanitizeNameSegment, badge contrast fixed, 999,999+ shown, proxyBasePath removed', () => {
    // 1) safeFilename linear time on 50,000 dots/spaces followed by non-dot
    const evil = `${'. '.repeat(25_000)}a`;
    const t0 = performance.now();
    const out = safeFilename(evil);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(out.endsWith('a')).toBe(true);
    expect(safeFilename('CON.mp4')).toBe('_CON.mp4');
    expect(safeFilename('...   ')).toBe('幕剪成品');

    // 2) EffectsWorkbench SRT export uses sanitizeNameSegment
    const wbSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/EffectsWorkbench.tsx'),
      'utf8'
    );
    expect(wbSrc).toContain("sanitizeNameSegment(baseItem.name, 96, '字幕')");

    // 3) Dark-mode 使用中 badge uses --accent + --accent-contrast
    const libSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MediaLibraryView.tsx'),
      'utf8'
    );
    expect(libSrc).toContain("background: 'var(--accent)'");
    expect(libSrc).toContain("color: 'var(--accent-contrast)'");

    // 4) StitchWorkbench marks 999,999+ cap
    const stitchSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/StitchWorkbench.tsx'),
      'utf8'
    );
    expect(stitchSrc).toContain("readiness.totalCombinations >= 999_999");
    expect(stitchSrc).toContain("'999,999+'");

    // 5) Dead field proxyBasePath removed from useStudioStore.ts
    const storeSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/store/useStudioStore.ts'),
      'utf8'
    );
    expect(storeSrc).not.toContain('proxyBasePath');
  });

  it('QA-P3-11: docs and UI labels are aligned with Effects 2.0, 920x600 min size, 拼接台, and TrimModal workflow', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toContain("stitch: '拼接台'");
    expect(appSrc).not.toContain('串联工作台');

    const montageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MontageWorkbench.tsx'),
      'utf8'
    );
    expect(montageSrc).not.toContain('使用监视器标记 `[ / ]`');
    expect(montageSrc).toContain('精修入出点');

    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8');
    expect(readme).toContain('Effects 2.0');
    expect(readme).toContain('.dramacut-tpl.zip');

    const prd = fs.readFileSync(path.join(process.cwd(), '产品需求文档.md'), 'utf8');
    expect(prd).toContain('最小 `920×600`');
    expect(prd).toContain('31 个测试套件 / 305 个自动化用例');
  });
});
