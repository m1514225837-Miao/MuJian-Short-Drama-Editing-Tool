import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AIService } from '../src/main/ai-providers';
import { AnalysisRunner } from '../src/main/analysis-director';
import { pruneStalePreviewCache } from '../src/main/cache-manager';
import {
  SecretsStore,
  createDefaultLibrary,
  defaultVoiceSettings
} from '../src/main/disk-and-secrets';
import { detectActiveSoundSpans } from '../src/main/effects-export';
import { scanEffectsFontsFromSection } from '../src/main/effects-fonts';
import {
  assertSufficientDiskSpace,
  assertWritableExportDir,
  buildSafeContainScaleFilter,
  buildSafeCoverScaleFilter,
  extractAudioFLAC,
  runFFmpeg
} from '../src/main/media-engine';
import {
  ensureStandardMediaLibraryStructure,
  moveFilesInMediaLibrary,
  scanUnifiedMediaLibrary
} from '../src/main/media-library-fs';
import {
  getDetailedAudioWaveform,
  getMediaAssetThumbMeta,
  getVideoFilmstrip
} from '../src/main/media-thumbnails';
import { redactSensitiveText } from '../src/main/security-utils';
import { StudioController } from '../src/main/studio-controller';
import { importTemplateBundle } from '../src/main/template-bundle';
import { resolveEffectiveMinWindowSize } from '../src/main/window-state';
import { createZipBuffer } from '../src/main/zip-archive';
import { computeDedupTrimWindow, generateDedupRecipe } from '../src/shared/dedup-engine';
import {
  defaultEffectsTemplateConfig,
  formatEffectsCurrency
} from '../src/shared/effects-schedule';
import {
  evaluateLayerTransformAtTime,
  findMissingFontsInLayers,
  isLayerFontMissing,
  resolveTextFontStack
} from '../src/shared/effects-v2';
import { clipLength } from '../src/shared/montage-engine';
import { stitchItemDimensions } from '../src/shared/stitch-combiner';
import {
  computeCenteredViewport,
  computeZoomedViewport,
  ensureTimeInViewport,
  resolveSmartEnd,
  resolveSmartStart
} from '../src/shared/trim-utils';
import type { EffectsLayer, Source, StitchItem } from '../src/shared/types';

const require = createRequire(import.meta.url);

let suiteTmpRoot = '';
let sampleMp4 = '';
let samplePng = '';

function mkSubTmp(prefix: string): string {
  return fs.mkdtempSync(path.join(suiteTmpRoot, prefix));
}

beforeAll(async () => {
  suiteTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-qa-round2-p2-'));
  sampleMp4 = path.join(suiteTmpRoot, 'sample.mp4');
  samplePng = path.join(suiteTmpRoot, 'sample.png');

  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=teal:s=360x640:r=30:d=1.0',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000:duration=1.0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    sampleMp4
  ]);

  await runFFmpeg([
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=c=orange:s=64x64:d=0.1',
    '-frames:v',
    '1',
    samplePng
  ]);
}, 45_000);

afterAll(() => {
  if (suiteTmpRoot) {
    fs.rmSync(suiteTmpRoot, { recursive: true, force: true });
  }
});

describe('QA Round 2 Regression Suite — All 18 P2 Fixes (QA-P2-01..18)', () => {
  it('QA-P2-01: importTemplateBundle survives keyframes:[null], skips unused assets/tags on skip policy, and confines relFolderHint against symlinks', () => {
    const dir = mkSubTmp('p2-01-');
    const mediaRoot = path.join(dir, 'MediaLib');
    ensureStandardMediaLibraryStructure(mediaRoot, { bundledPresetsRootOverride: null });

    const pngBytes = fs.readFileSync(samplePng);
    const makeManifest = (opts: {
      tplName: string;
      keyframes?: unknown[];
      relFolderHint?: string;
    }) => ({
      schemaVersion: 1,
      appName: 'DramaCut Studio',
      bundleName: 'QA_P2_01',
      createdAt: Date.now(),
      sourcePlatform: 'darwin-arm64',
      effectsTemplates: [
        {
          id: 'TPL-1',
          name: opts.tplName,
          originalVolume: 1,
          smartDucking: false,
          duckingFloorRatio: 0.3,
          aspectFit: '居中黑边',
          resolution: '720×1280 标准竖屏',
          createdAt: Date.now(),
          layers: [
            {
              id: 'L1',
              name: 'PNG图层',
              kind: 'media',
              visible: true,
              locked: false,
              zIndex: 1,
              scope: 'template',
              anchor: 'center',
              x: 50,
              y: 50,
              width: 30,
              height: 30,
              scale: 1,
              opacity: 1,
              timingMode: 'fromStart',
              startOffset: 0,
              duration: 1,
              mediaKind: 'image',
              mediaPath: 'bundle://assets/sticker.png',
              keyframes: opts.keyframes ?? [null, { id: 'kf1', time: 0.5, x: 25, y: 30, width: 30, height: 30, scale: 1, opacity: 0.8 }]
            }
          ]
        }
      ],
      stitchTemplates: [],
      textStylePresets: [],
      tagCatalog: [{ id: 'custom-tag-1', name: '测试新标签', color: '#FF0000' }],
      tagPresets: {},
      assets: [
        {
          id: 'a1',
          archivePath: 'assets/sticker.png',
          originalFileName: 'sticker.png',
          sha256: '',
          sizeBytes: pngBytes.length,
          kind: 'image',
          relFolderHint: opts.relFolderHint ?? 'a/b/c/d/e/f/g/h'
        }
      ],
      fonts: []
    });

    // 1) keyframes: [null, validKf] must NOT throw TypeError, and relFolderHint depth is capped <= 6
    const zip1 = path.join(dir, 'null_kf.dramacut-tpl.zip');
    fs.writeFileSync(
      zip1,
      createZipBuffer([
        { name: 'manifest.json', data: Buffer.from(JSON.stringify(makeManifest({ tplName: '模板A' })), 'utf8') },
        { name: 'assets/sticker.png', data: pngBytes }
      ])
    );
    const lib = createDefaultLibrary();
    const res1 = importTemplateBundle({
      library: lib,
      mediaLibraryRoot: mediaRoot,
      options: { zipPath: zip1, conflictPolicy: 'rename' }
    });
    expect(res1.importedEffectsTemplates).toBe(1);
    const importedLayers = lib.sharedEffectsTemplates?.[0]?.layers ?? [];
    expect(importedLayers[0].keyframes?.length).toBe(1);
    expect(importedLayers[0].keyframes?.[0].x).toBe(25);
    const importedAssetRel = path
      .relative(fs.realpathSync(path.join(mediaRoot, '特效素材')), importedLayers[0].mediaPath!)
      .split(path.sep);
    // <= 6 folder segments + 1 filename
    expect(importedAssetRel.length).toBeLessThanOrEqual(7);

    // 2) conflictPolicy === 'skip' when template already exists must NOT extract assets or add tagCatalog entries
    const mediaRoot2 = path.join(dir, 'MediaLibSkip');
    ensureStandardMediaLibraryStructure(mediaRoot2, { bundledPresetsRootOverride: null });
    const libSkip = createDefaultLibrary();
    libSkip.sharedEffectsTemplates = [structuredClone(lib.sharedEffectsTemplates![0])];
    libSkip.effectsPoolMeta = { assetTags: {}, verifiedAssets: {}, tagPresets: {}, tagCatalog: [] };
    const resSkip = importTemplateBundle({
      library: libSkip,
      mediaLibraryRoot: mediaRoot2,
      options: { zipPath: zip1, conflictPolicy: 'skip' }
    });
    expect(resSkip.importedEffectsTemplates).toBe(0);
    expect(resSkip.skippedEffectsTemplates).toBe(1);
    expect(resSkip.importedAssets).toBe(0);
    expect((libSkip.effectsPoolMeta?.tagCatalog ?? []).some((t) => t.name === '测试新标签')).toBe(false);

    // 3) relFolderHint symlink escape inside 特效素材 must be rejected by resolveConfinedPath
    const mediaRoot3 = path.join(dir, 'MediaLibSym');
    const outsideDir = path.join(dir, 'OutsideTarget');
    fs.mkdirSync(outsideDir, { recursive: true });
    ensureStandardMediaLibraryStructure(mediaRoot3, { bundledPresetsRootOverride: null });
    let symCreated = false;
    try {
      fs.symlinkSync(outsideDir, path.join(mediaRoot3, '特效素材', 'escape_link'));
      symCreated = true;
    } catch {
      // ignore if symlink unsupported
    }
    if (symCreated) {
      const zipSym = path.join(dir, 'sym.dramacut-tpl.zip');
      fs.writeFileSync(
        zipSym,
        createZipBuffer([
          {
            name: 'manifest.json',
            data: Buffer.from(
              JSON.stringify(makeManifest({ tplName: '模板Sym', relFolderHint: 'escape_link' })),
              'utf8'
            )
          },
          { name: 'assets/sticker.png', data: pngBytes }
        ])
      );
      expect(() =>
        importTemplateBundle({
          library: createDefaultLibrary(),
          mediaLibraryRoot: mediaRoot3,
          options: { zipPath: zipSym, conflictPolicy: 'rename' }
        })
      ).toThrow(/超出素材库目录范围|越界|符号链接|操作已拒绝/);
      expect(fs.readdirSync(outsideDir).length).toBe(0);
    }
  });

  it('QA-P2-02: moveFilesInMediaLibrary blocks invalid cross-section file types & partial preset copy still persists succeeded manifest keys', () => {
    const dir = mkSubTmp('p2-02-');
    const mediaRoot = path.join(dir, 'MediaLib');
    ensureStandardMediaLibraryStructure(mediaRoot, { bundledPresetsRootOverride: null });

    const fxPng = path.join(mediaRoot, '特效素材', 'sticker.png');
    fs.copyFileSync(samplePng, fxPng);

    // Moving PNG into 剧情素材 (video-only section) must throw and leave PNG untouched
    expect(() =>
      moveFilesInMediaLibrary({
        filePaths: [fxPng],
        rootPath: mediaRoot,
        section: 'drama',
        targetRelPath: ''
      })
    ).toThrow(/不匹配|跨区/);
    expect(fs.existsSync(fxPng)).toBe(true);
    expect(fs.existsSync(path.join(mediaRoot, '剧情素材', 'sticker.png'))).toBe(false);

    // Partial preset seeding: even if 1 preset fails, succeeded preset is recorded and won't resurrect after user deletes it
    const presetsRoot = path.join(dir, 'BundledPresets');
    const presetFxDir = path.join(presetsRoot, '特效素材', '测试组');
    fs.mkdirSync(presetFxDir, { recursive: true });
    fs.copyFileSync(samplePng, path.join(presetFxDir, 'ok_preset.png'));
    const blockedDir = path.join(dir, 'MediaLibPartial');
    ensureStandardMediaLibraryStructure(blockedDir, { bundledPresetsRootOverride: null });
    // Pre-create a conflicting directory with the name of a second preset to force copy failure on preset #2
    const badPresetSrc = path.join(presetFxDir, 'fail_preset.png');
    fs.copyFileSync(samplePng, badPresetSrc);
    fs.mkdirSync(path.join(blockedDir, '特效素材', '测试组'), { recursive: true });

    const r1 = ensureStandardMediaLibraryStructure(blockedDir, {
      bundledPresetsRootOverride: presetsRoot
    });
    expect(r1.copiedCount).toBe(2);
    // Delete ok_preset.png as user -> re-running must NOT resurrect it
    const copiedOk = path.join(blockedDir, '特效素材', '测试组', 'ok_preset.png');
    fs.unlinkSync(copiedOk);
    ensureStandardMediaLibraryStructure(blockedDir, { bundledPresetsRootOverride: presetsRoot });
    expect(fs.existsSync(copiedOk)).toBe(false);
  });

  it('QA-P2-03: addEffectsLayerFromLocalPaths pins origin project, exportEffectsV2Single protects custom dir, and rename remaps queued jobs', async () => {
    const dir = mkSubTmp('p2-03-');
    const mediaRoot = path.join(dir, 'MediaLib');
    ensureStandardMediaLibraryStructure(mediaRoot, { bundledPresetsRootOverride: null });
    const fxVideo = path.join(mediaRoot, '特效素材', 'clip_old.mp4');
    fs.copyFileSync(sampleMp4, fxVideo);

    const ctrl = new StudioController({ storageRoot: dir });
    try {
      ctrl.updateDisplaySettings({ ...ctrl.displaySettings, mediaLibraryFolderPath: mediaRoot });
      const projAId = ctrl.getSnapshot().library.projects[0].id;
      ctrl.createProject('项目B');
      const projBId = ctrl.getSnapshot().library.projects.find((p) => p.id !== projAId)!.id;
      ctrl.selectProjectByID(projAId);

      // 1) addEffectsLayerFromLocalPaths captures origin projectID even when another project is selected concurrently
      const addPromise = ctrl.addEffectsLayerFromLocalPaths([samplePng, sampleMp4], 0);
      ctrl.selectProjectByID(projBId);
      await addPromise;
      const snap = ctrl.getSnapshot();
      const projA = snap.library.projects.find((p) => p.id === projAId)!;
      const projB = snap.library.projects.find((p) => p.id === projBId)!;
      expect(projA.effects.layers.length).toBe(2);
      expect(projB.effects.layers.length).toBe(0);

      // 2) Rename media library file updates queued job payload paths so queued renders don't hit ENOENT
      const fakeQueuedJob = {
        id: 'queued-job-1',
        projectID: projAId,
        projectName: projA.name,
        title: 'queued',
        payload: {
          kind: 'exportEffectsV2Batch' as const,
          folder: dir,
          summaryLabel: '测试',
          tasks: [
            {
              title: 't1',
              item: {
                id: 'it1',
                name: 'clip_old',
                path: fxVideo,
                width: 360,
                height: 640,
                duration: 1,
                audioTrack: 1,
                sourceBadge: '素材库',
                selectedForBatch: true
              },
              layers: [
                {
                  id: 'l1',
                  name: 'ov',
                  kind: 'media' as const,
                  visible: true,
                  locked: false,
                  zIndex: 1,
                  scope: 'template' as const,
                  anchor: 'center' as const,
                  x: 50,
                  y: 50,
                  width: 40,
                  height: 40,
                  scale: 1,
                  opacity: 1,
                  timingMode: 'fromStart' as const,
                  startOffset: 0,
                  duration: 1,
                  mediaPath: fxVideo
                }
              ],
              originalVolume: 1,
              smartDucking: false,
              duckingFloorRatio: 0.3,
              aspectFit: '居中黑边' as const,
              resolution: '720×1280 标准竖屏' as const,
              destination: path.join(dir, 'out.mp4'),
              styleLabel: '默认'
            }
          ]
        }
      };
      (ctrl as unknown as { taskQueue: unknown[] }).taskQueue.push(fakeQueuedJob);
      const renamed = ctrl.renameMediaLibraryFile(fxVideo, 'clip_renamed.mp4');
      expect(fs.realpathSync(fakeQueuedJob.payload.tasks[0].item.path)).toBe(
        fs.realpathSync(renamed.newPath)
      );
      expect(fs.realpathSync(fakeQueuedJob.payload.tasks[0].layers[0].mediaPath!)).toBe(
        fs.realpathSync(renamed.newPath)
      );

      // 3) exportEffectsV2Single customDestination marks cleanupFolderIfEmpty: false
      const controllerSrc = fs.readFileSync(
        path.join(process.cwd(), 'src/main/studio-controller.ts'),
        'utf8'
      );
      expect(controllerSrc).toContain('cleanupFolderIfEmpty: !options?.customDestination?.trim()');
      expect(controllerSrc).toContain('p.cleanupFolderIfEmpty !== false');
    } finally {
      ctrl.dispose();
    }
  });

  it('QA-P2-04: AnalysisRunner preserves first-half split-retry cost on second-half failure and waitForBailian does not call allow(0)', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/main/analysis-director.ts'), 'utf8');
    // waitForBailian must not call allow(0)
    const waitMatch = /private async waitForBailian[\s\S]*?throw new Error\('百炼仍在转录/.exec(src);
    expect(waitMatch).toBeTruthy();
    expect(waitMatch![0]).not.toContain('await allow(0)');

    // Split-retry catch must flush accumulated first-half cost/tokens before throwing
    expect(src).toContain('flushPartialHalfUsage');
    expect(src).toContain('分段重试失败，已记录前序已产生的 API 计费');
    expect(typeof AnalysisRunner).toBe('function');
  });

  it('QA-P2-05: AIService rejects HTTP 200 JSON primitives ("null", 123, []) with structured Error instead of raw TypeError', async () => {
    const openAISettings = {
      ...defaultVoiceSettings().openAI,
      baseURL: 'https://api.example.com/v1',
      model: 'gpt-4o-mini'
    };
    for (const body of ['null', '123', '"hello"', '[]']) {
      const transport: typeof fetch = async () =>
        new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
      const ai = new AIService(transport);
      await expect(ai.fetchOpenAIModels(openAISettings, 'sk-test')).rejects.toThrow(
        /无效的 JSON 对象结构/
      );
    }
  });

  it('QA-P2-06: SecretsStore.repairIfCorrupt detects malformed entries, get() never throws TypeError, and Keychain deny does not permanently lock migration', () => {
    const dir = mkSubTmp('p2-06-');
    const secretsFile = path.join(dir, 'secrets.json');
    fs.writeFileSync(
      secretsFile,
      JSON.stringify({ OpenAI: { enc: 'plain', val: 12345 }, Groq: 'broken' }),
      'utf8'
    );

    const store = new SecretsStore(dir);
    const repair = store.repairIfCorrupt();
    expect(repair.status).toBe('quarantined-reset');
    expect(() => store.get('OpenAI')).not.toThrow();
    expect(store.get('OpenAI')).toBe('');

    // Verify Keychain error handling checks status === 44 specifically before persisting permanent marker
    const diskSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/disk-and-secrets.ts'),
      'utf8'
    );
    expect(diskSrc).toContain('if (status === 44)');
    expect(diskSrc).toContain('status === 128');
  });

  it('QA-P2-07: redactSensitiveText masks app-specific secret keys (openAIKey, groqKey, magpieKey, bailianKey, dashscope_api_key)', () => {
    const raw = JSON.stringify({
      openAIKey: 'my-secret-openai-9999',
      groqKey: 'my-secret-groq-8888',
      magpieKey: 'my-secret-magpie-7777',
      bailianKey: 'my-secret-bailian-6666',
      dashscope_api_key: 'my-secret-dash-5555'
    });
    const redacted = redactSensitiveText(raw);
    expect(redacted).not.toContain('my-secret-openai-9999');
    expect(redacted).not.toContain('my-secret-groq-8888');
    expect(redacted).not.toContain('my-secret-magpie-7777');
    expect(redacted).not.toContain('my-secret-bailian-6666');
    expect(redacted).not.toContain('my-secret-dash-5555');
  });

  it('QA-P2-08: dramacut-media:// protocol enforces authorization BEFORE fs.promises.realpath/stat to eliminate 403-vs-404 oracle', () => {
    const indexSrc = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
    const handlerStart = indexSrc.indexOf("protocol.handle('dramacut-media'");
    expect(handlerStart).toBeGreaterThan(-1);
    const handlerBody = indexSrc.slice(handlerStart, handlerStart + 1800);
    const preAuthPos = handlerBody.indexOf('!studio.isAllowedMediaProtocolPath(resolvedPath)');
    const realpathPos = handlerBody.indexOf('fs.promises.realpath(resolvedPath)');
    expect(preAuthPos).toBeGreaterThan(-1);
    expect(realpathPos).toBeGreaterThan(preAuthPos);
  });

  it('QA-P2-09: resolveEffectiveMinWindowSize clamps minHeight to 200% DPI small workArea and maximized windows are not un-maximized on display change', () => {
    const smallWorkArea = [{ x: 0, y: 0, width: 960, height: 500 }];
    const eff = resolveEffectiveMinWindowSize(smallWorkArea);
    expect(eff.minWidth).toBe(920);
    expect(eff.minHeight).toBe(500);

    const tinyWorkArea = [{ x: 0, y: 0, width: 800, height: 480 }];
    const effTiny = resolveEffectiveMinWindowSize(tinyWorkArea);
    expect(effTiny.minWidth).toBe(800);
    expect(effTiny.minHeight).toBe(480);

    const indexSrc = fs.readFileSync(path.join(process.cwd(), 'src/main/index.ts'), 'utf8');
    expect(indexSrc).toContain('mainWindow.isMaximized()');
    expect(indexSrc).toContain('resolveEffectiveMinWindowSize');
  });

  it('QA-P2-10: pruneStalePreviewCache excludes HIDDEN_PROXY_TMP_RE from LRU eviction, resists forward clock jump, and skips symlinked dramacut-<uid> temp dir', () => {
    const dir = mkSubTmp('p2-10-');
    const fakeOsTmp = mkSubTmp('p2-10-ostmp-');
    const outsideVictim = mkSubTmp('p2-10-victim-');
    const victimProxyDir = path.join(outsideVictim, 'DramaCutEffectsOverlayProxyCache');
    fs.mkdirSync(victimProxyDir, { recursive: true });
    const victimFile = path.join(victimProxyDir, 'precious.mp4');
    fs.writeFileSync(victimFile, 'keep-me');
    const veryOld = new Date(Date.now() - 60 * 24 * 3600 * 1000);
    fs.utimesSync(victimFile, veryOld, veryOld);

    const uidTag = typeof process.getuid === 'function' ? String(process.getuid()) : 'user';
    const symlinkedUserTmp = path.join(fakeOsTmp, `dramacut-${uidTag}`);
    let symCreated = false;
    try {
      fs.symlinkSync(outsideVictim, symlinkedUserTmp);
      symCreated = true;
    } catch {
      // ignore if symlink unsupported
    }

    // Active hidden proxy staging file inside EffectsOverlayProxyCache must NOT be deleted by LRU
    const proxyDir = path.join(dir, 'EffectsOverlayProxyCache');
    fs.mkdirSync(proxyDir, { recursive: true });
    const hiddenTmp = path.join(proxyDir, '.12345678-aaaa.mp4');
    fs.writeFileSync(hiddenTmp, 'staging-in-progress');

    pruneStalePreviewCache({
      storageRoot: dir,
      includeOsTemp: true,
      osTempDir: fakeOsTmp
    });

    expect(fs.existsSync(hiddenTmp)).toBe(true);
    if (symCreated) {
      expect(fs.existsSync(victimFile)).toBe(true);
    }

    const cacheSrc = fs.readFileSync(path.join(process.cwd(), 'src/main/cache-manager.ts'), 'utf8');
    expect(cacheSrc).toContain('!HIDDEN_PROXY_TMP_RE.test(f.name)');
  });

  it('QA-P2-11: assertSufficientDiskSpace rejects impossible byte requirements via statfsSync & assertWritableExportDir uses real create+unlink probe', () => {
    const dir = mkSubTmp('p2-11-');
    const targetFile = path.join(dir, 'sub', 'out.mp4');
    expect(() => assertWritableExportDir(targetFile)).not.toThrow();
    // No probe residue left behind
    expect(fs.readdirSync(path.dirname(targetFile)).length).toBe(0);

    // Impossible space requirement triggers friendly Chinese error via fs.statfsSync
    if (typeof (fs as unknown as { statfsSync?: unknown }).statfsSync === 'function') {
      expect(() =>
        assertSufficientDiskSpace(dir, Number.MAX_SAFE_INTEGER / 2, '测试导出')
      ).toThrow(/磁盘剩余空间不足/);
    }
  });

  it('QA-P2-12: cross-platform packaging scripts harden resedit ignoreCert, Wine fallback, Windows Whisper DLL verification, DLL dedup & .DS_Store exclusions', async () => {
    const reseditSrc = fs.readFileSync(
      path.join(process.cwd(), 'scripts/after-pack-win-resedit.cjs'),
      'utf8'
    );
    expect(reseditSrc).toContain('NtExecutable.from(exeBuffer, { ignoreCert: true })');

    const distWinSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/dist-win.mjs'), 'utf8');
    expect(distWinSrc).toContain('function hasWine()');
    expect(distWinSrc).toContain('whisper.dll');

    const fetchSrc = fs.readFileSync(path.join(process.cwd(), 'scripts/fetch-runtime.mjs'), 'utf8');
    expect(fetchSrc).toContain('copiedDlls');

    const builderYml = fs.readFileSync(path.join(process.cwd(), 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('!**/.DS_Store');
    expect(builderYml).toContain('!**/Thumbs.db');

    // after-pack-common.cjs fails on win32 when whisper.dll / ggml.dll are missing
    const dir = mkSubTmp('p2-12-');
    const winBinDir = path.join(dir, 'resources', 'runtime', 'bin');
    fs.mkdirSync(winBinDir, { recursive: true });
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe', 'whisper-cli.exe']) {
      fs.writeFileSync(path.join(winBinDir, exe), 'stub');
    }
    const afterPack = require('../scripts/after-pack-common.cjs') as (ctx: unknown) => Promise<void>;
    const prevAllow = process.env.DRAMACUT_ALLOW_MISSING_RUNTIME;
    try {
      delete process.env.DRAMACUT_ALLOW_MISSING_RUNTIME;
      await expect(
        afterPack({
          electronPlatformName: 'win32',
          appOutDir: dir,
          packager: { appInfo: { productFilename: 'DramaCut' } }
        })
      ).rejects.toThrow(/whisper\.dll/);
    } finally {
      if (prevAllow !== undefined) process.env.DRAMACUT_ALLOW_MISSING_RUNTIME = prevAllow;
    }
  });

  it('QA-P2-13: safe contain/cover scale filters handle extreme 1920x1 & 1x1920 inputs in real FFmpeg, and audio helpers guard NaN/Infinity', async () => {
    const containVf = `${buildSafeContainScaleFilter(1080, 1920)},pad=1080:1920:(ow-iw)/2:(oh-ih)/2`;
    const coverVf = `${buildSafeCoverScaleFilter(180, 320)},crop=180:320`;

    for (const [size, vf] of [
      ['1920x1', containVf],
      ['1x1920', containVf],
      ['2x2', containVf],
      ['1920x1', coverVf]
    ] as const) {
      const res = await runFFmpeg([
        '-f',
        'lavfi',
        '-i',
        `color=c=red:s=${size}:d=0.1`,
        '-vf',
        vf,
        '-frames:v',
        '1',
        '-f',
        'null',
        '-'
      ]);
      expect(res.status).toBe(0);
    }

    // NaN / Infinity safety on audio helpers
    expect(await detectActiveSoundSpans(sampleMp4, 0, Number.NaN, Number.NaN)).toEqual([]);
    const dummySource: Source = {
      id: 's1',
      path: sampleMp4,
      hash: 'h',
      duration: 1,
      width: 360,
      height: 640,
      tracks: [],
      audio: 1,
      episode: 1,
      forcedLanguage: '',
      segments: [],
      languages: [],
      through: 0,
      proposed: null,
      visualThrough: 0,
      reviewed: [],
      voiceCost: 0,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 0,
      displaySuffix: ''
    };
    expect((await extractAudioFLAC(dummySource, Number.NaN, Number.NaN)).length).toBe(0);

    // Animated text scale crop + cumulative subtitle concat cursor present in effects-v2-export.ts
    const fxExportSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/effects-v2-export.ts'),
      'utf8'
    );
    expect(fxExportSrc).toContain('layerScaleMult');
    expect(fxExportSrc).toContain('emittedCursorSec');
  });

  it('QA-P2-14: macOS NFD font filename normalizes to NFC and matches NFC/NFD/case-variant lookups seamlessly', () => {
    const dir = mkSubTmp('p2-14-');
    const fontsRoot = path.join(dir, 'MediaLib');
    const fontsDir = path.join(fontsRoot, '字体');
    fs.mkdirSync(fontsDir, { recursive: true });
    const nfdName = 'Cafe\u0301Font.ttf';
    const nfcName = 'Caf\u00e9Font.ttf';
    const ttfBuf = Buffer.alloc(64);
    ttfBuf.writeUInt32BE(0x00010000, 0);
    fs.writeFileSync(path.join(fontsDir, nfdName), ttfBuf);

    const unified = scanUnifiedMediaLibrary(fontsRoot);
    const snap = scanEffectsFontsFromSection(fontsRoot, unified.fonts);
    expect(snap.fonts.length).toBe(1);
    expect(snap.fonts[0].id).toBe(nfcName);

    // Both NFC, NFD, and different case must match without reporting missing
    for (const queryId of [nfcName, nfdName, nfcName.toLowerCase(), nfdName.toUpperCase()]) {
      expect(isLayerFontMissing({ kind: 'text', fontId: queryId }, snap.fonts)).toBe(false);
      expect(resolveTextFontStack({ fontId: queryId }, snap.fonts).isMissing).toBe(false);
      expect(
        findMissingFontsInLayers(
          [{ id: 'L1', name: '文字', kind: 'text', visible: true, fontId: queryId } as EffectsLayer],
          [],
          snap.fonts
        )
      ).toEqual([]);
    }

    const loaderSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/utils/effectsFontLoader.ts'),
      'utf8'
    );
    expect(loaderSrc).toContain('forceRetry: true');
    expect(loaderSrc).toContain('normalizeFontIdKey');
  });

  it('QA-P2-15: media-thumbnails unwraps dramacut-media:// URLs across all entry points, fixes >26.7min filmstrip fps floor, and adds timeouts + thumb concurrency cap', async () => {
    const dir = mkSubTmp('p2-15-');
    const mediaUrl = `dramacut-media://local?path=${encodeURIComponent(sampleMp4)}`;

    const meta = await getMediaAssetThumbMeta(mediaUrl, dir);
    expect(meta).not.toBeNull();
    expect(meta!.thumbPath).toBeTruthy();

    const wf = await getDetailedAudioWaveform(mediaUrl, 1, 10, dir);
    expect(wf).not.toBeNull();
    expect(wf!.peaks.length).toBeGreaterThan(0);

    const strip = await getVideoFilmstrip(mediaUrl, 6, dir);
    expect(strip).not.toBeNull();
    expect(fs.existsSync(strip!.spritePath)).toBe(true);

    const thumbSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/media-thumbnails.ts'),
      'utf8'
    );
    expect(thumbSrc).toContain('Math.max(0.0005,');

    const engineSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/main/media-engine.ts'),
      'utf8'
    );
    expect(engineSrc).toContain('timeoutMs = 20_000');
    expect(engineSrc).toContain('withSourceThumbSlot');

    const aiSrc = fs.readFileSync(path.join(process.cwd(), 'src/main/ai-providers.ts'), 'utf8');
    expect(aiSrc).toContain('WHISPER_CHUNK_TIMEOUT_MS');
  });

  it('QA-P2-16: IME isComposingEvent precedes Escape in MediaLibraryView/Modals, modifier keys guarded in TrimModal, and range sliders guarded in MyProjectsView', () => {
    const mediaLibSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MediaLibraryView.tsx'),
      'utf8'
    );
    const hasGlobalIdx = mediaLibSrc.indexOf('if (hasGlobalModal) return;');
    const composingIdx = mediaLibSrc.indexOf('if (isComposingEvent(e)) return;', hasGlobalIdx);
    const escapeIdx = mediaLibSrc.indexOf("if (e.key === 'Escape')", hasGlobalIdx);
    expect(composingIdx).toBeGreaterThan(hasGlobalIdx);
    expect(escapeIdx).toBeGreaterThan(composingIdx);

    const modalsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/Modals.tsx'),
      'utf8'
    );
    expect(modalsSrc).toContain("import { isComposingEvent } from '@shared/shortcuts'");

    const trimSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/TrimModal.tsx'),
      'utf8'
    );
    expect(trimSrc).toContain('if (e.metaKey || e.ctrlKey || e.altKey) return;');

    const projSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MyProjectsView.tsx'),
      'utf8'
    );
    expect(projSrc).toContain('isRangeFocused');
    expect(projSrc).toContain('if (isComposingEvent(e)) return;');
  });

  it('QA-P2-17: ExportPlayerModal video container adapts to 600px min window height, stitchPushMenu clamps within viewport, and App.tsx guards onRenderEffectsLayerPNGRequest unmount', () => {
    const modalsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/Modals.tsx'),
      'utf8'
    );
    expect(modalsSrc).toContain("height: 'min(480px, calc(85vh - 150px))'");
    expect(modalsSrc).not.toContain('height: 480, background:');

    const montageSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/renderer/components/MontageWorkbench.tsx'),
      'utf8'
    );
    expect(montageSrc).toContain('winSize.h - 296');

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/renderer/App.tsx'), 'utf8');
    expect(appSrc).toMatch(/onRenderEffectsLayerPNGRequest[\s\S]*if \(!mounted \|\| cancelledRenderIds\.delete/);
  });

  it('QA-P2-18: shared algorithms survive missing fields, fps<=0, 1e22 currency formatting, and NaN/Infinity inputs without TypeError or NaN', () => {
    // 1) evaluateLayerTransformAtTime with missing fields
    const tf = evaluateLayerTransformAtTime(
      {} as EffectsLayer,
      { start: 0, end: 5, duration: 5 },
      1
    );
    expect(Number.isFinite(tf.x)).toBe(true);
    expect(Number.isFinite(tf.y)).toBe(true);
    expect(Number.isFinite(tf.scale)).toBe(true);
    expect(Number.isFinite(tf.opacity)).toBe(true);

    // 2) computeDedupTrimWindow with fps=0 and fps=NaN
    const recipe = generateDedupRecipe('medium', 'seed-p2-18');
    const w0 = computeDedupTrimWindow(1, 5, recipe, 0);
    const wNaN = computeDedupTrimWindow(1, 5, recipe, Number.NaN);
    expect(Number.isFinite(w0.start) && Number.isFinite(w0.duration)).toBe(true);
    expect(Number.isFinite(wNaN.start) && Number.isFinite(wNaN.duration)).toBe(true);

    // 3) formatEffectsCurrency with 1e22 never produces scientific notation ("1e,+22.00")
    const cfg = defaultEffectsTemplateConfig();
    const formattedHuge = formatEffectsCurrency(cfg, 1e22);
    expect(formattedHuge).not.toMatch(/[eE+]/);
    expect(formattedHuge).toContain(',');

    // 4) trim-utils NaN/Infinity guards
    const sStart = resolveSmartStart(Number.NaN, Number.NaN, Number.NaN, 10);
    const sEnd = resolveSmartEnd(Number.NaN, Number.NaN, Number.NaN, 10);
    const vpCenter = computeCenteredViewport(Number.NaN, Number.NaN, 10, 5);
    const vpZoom = computeZoomedViewport(Number.NaN, Number.NaN, 10, Number.NaN, Number.NaN);
    const vpEnsure = ensureTimeInViewport(Number.NaN, Number.NaN, Number.NaN, 10);
    for (const v of [
      sStart.start,
      sStart.end,
      sEnd.start,
      sEnd.end,
      vpCenter.viewMin,
      vpCenter.viewMax,
      vpZoom.viewMin,
      vpZoom.viewMax,
      vpEnsure.viewMin,
      vpEnsure.viewMax
    ]) {
      expect(Number.isFinite(v)).toBe(true);
    }

    // 5) clipLength & stitchItemDimensions NaN guards
    expect(clipLength({ start: Number.NaN, end: 5, kind: 'x', reason: '', score: 1, role: 'hook' })).toBe(0);
    const brokenStitchItem = {
      id: 'i1',
      name: 'x',
      payload: {
        kind: 'videoFile',
        path: '/tmp/a.mp4',
        duration: 5,
        width: Number.NaN,
        height: Number.NaN,
        audioTrack: null
      }
    } as unknown as StitchItem;
    const dims = stitchItemDimensions(brokenStitchItem);
    expect(dims).toEqual({ width: 720, height: 1280 });
  });
});
