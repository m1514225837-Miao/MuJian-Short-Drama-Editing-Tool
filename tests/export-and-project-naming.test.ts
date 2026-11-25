import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_PROJECT_NAME,
  EXPORT_MODULE_FOLDERS,
  buildEffectsBatchFolderName,
  buildEffectsExportStem,
  buildMontageBatchFolderName,
  buildMontageExportStem,
  buildStitchBatchFolderName,
  buildStitchExportStem,
  deduplicateProjectName,
  getExportRecordBatchFolderLabel,
  inferDramaNameFromPaths,
  inferExportRecordModule,
  isDefaultProjectName,
  stripExportDecorations
} from '@shared/export-naming';
import { StitchFilenameHelper } from '@shared/stitch-combiner';
import type { Clip, MontageCandidate, Source, StitchCombination } from '@shared/types';
import { runFFmpeg } from '@main/media-engine';
import { StudioController } from '@main/studio-controller';

async function waitForQueueDrain(ctrl: StudioController, timeoutMs = 45000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
  }
  expect(ctrl.taskQueue.length).toBe(0);
}

describe('Export Naming, Directory Hierarchy & Project Name Lifecycle', () => {
  it('builds clean unified stems with anti-stacking, optional project prefix, duration, and batch indexes', () => {
    const src1: Source = {
      id: 'S1',
      path: '/tmp/EP01.mp4',
      hash: 'h1',
      duration: 60,
      width: 720,
      height: 1280,
      tracks: [],
      audio: 0,
      episode: 1,
      forcedLanguage: '',
      segments: [],
      languages: [],
      through: 60,
      proposed: null,
      visualThrough: 60,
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
    };
    const src3: Source = { ...src1, id: 'S3', episode: 3, path: '/tmp/EP03.mp4', hash: 'h3' };
    const src2: Source = { ...src1, id: 'S2', episode: 2, path: '/tmp/EP02.mp4', hash: 'h2' };
    const clips: Clip[] = [
      {
        id: 'C1',
        source: 'S1',
        audio: 0,
        pick: { start: 0, end: 20, kind: 'hook', reason: 'r1', score: 90, role: 'hook' }
      },
      {
        id: 'C2',
        source: 'S2',
        audio: 0,
        pick: { start: 5, end: 25, kind: 'climax', reason: 'r2', score: 92, role: 'climax' }
      },
      {
        id: 'C3',
        source: 'S3',
        audio: 0,
        pick: { start: 10, end: 28, kind: 'cliff', reason: 'r3', score: 88, role: 'cliffhanger' }
      }
    ];

    // Montage single default (no project prefix)
    const montageStem = buildMontageExportStem({
      projectName: '霸总娇妻',
      clips,
      sources: [src1, src2, src3],
      candidateTitle: '投流悬念留钩版',
      cutStyle: '混剪',
      durationSeconds: 58,
      includeProjectName: false
    });
    expect(montageStem).toBe('EP01-EP03_投流悬念留钩版_58s');

    // Montage deduplicates leading `第1集 · ` when epTag is EP01
    const singleEpStem = buildMontageExportStem({
      projectName: '霸总娇妻',
      clips: [clips[0]],
      sources: [src1],
      candidateTitle: '第1集 · 顺剪独立版',
      cutStyle: '顺剪',
      durationSeconds: 20,
      batchIndex: 1,
      includeProjectName: true
    });
    expect(singleEpStem).toBe('霸总娇妻_01_EP01_顺剪独立版_20s');

    // Effects anti-stacking strips prior duration, stage tags, batch index and duplicate project prefix
    const fx1 = buildEffectsExportStem({
      projectName: '霸总娇妻',
      baseVideoName: '01_霸总娇妻_EP01-EP03_投流悬念留钩版_58s',
      templateName: null,
      durationSeconds: 55,
      includeProjectName: false
    });
    expect(fx1).toBe('EP01-EP03_投流悬念留钩版_特效_55s');

    // Re-exporting an already-effected clip with a named template replaces stage tag instead of stacking
    const fx2 = buildEffectsExportStem({
      projectName: '霸总娇妻',
      baseVideoName: fx1,
      templateName: '美区模板',
      durationSeconds: 55,
      batchIndex: 2,
      includeProjectName: true
    });
    expect(fx2).toBe('霸总娇妻_02_EP01-EP03_投流悬念留钩版_美区模板_55s');

    // Legacy `-待加特效` suffix is cleanly stripped
    expect(
      stripExportDecorations('我的第一部短剧-顺剪-待加特效', { projectName: '我的第一部短剧' })
    ).toBe('顺剪');

    // Stitch naming modes: concise vs traceable with anti-stacking
    const combo: StitchCombination = {
      id: 'CM1',
      index: 1,
      selected: true,
      segments: [
        {
          id: 'SG1',
          slotID: 'SL1',
          slotName: '口播',
          item: {
            id: 'I1',
            name: '主妇口播A',
            sourceBadge: '本地素材',
            payload: { kind: 'videoFile', path: '/tmp/a.mp4', width: 720, height: 1280, rawDuration: 10 },
            trimStart: 0,
            trimEnd: 10,
            muted: false,
            enabled: true
          }
        },
        {
          id: 'SG2',
          slotID: 'SL2',
          slotName: '剧情',
          item: {
            id: 'I2',
            name: '霸总娇妻_01_EP01_投流悬念_22s',
            sourceBadge: '特效台成品',
            payload: { kind: 'videoFile', path: '/tmp/b.mp4', width: 720, height: 1280, rawDuration: 22 },
            trimStart: 0,
            trimEnd: 22,
            muted: false,
            enabled: true
          }
        }
      ]
    };

    const concise = StitchFilenameHelper.outputFileName(combo, '霸总娇妻', '精简序号', {
      includeProjectName: false,
      templateName: '五段口播转化'
    });
    expect(concise).toBe('001_五段口播转化_32s.mp4');

    const conciseWithProj = StitchFilenameHelper.outputFileName(combo, '霸总娇妻', '精简序号', {
      includeProjectName: true,
      templateName: '五段口播转化'
    });
    expect(conciseWithProj).toBe('霸总娇妻_001_五段口播转化_32s.mp4');

    const trace = buildStitchExportStem({
      combo,
      projectName: '霸总娇妻',
      namingMode: '溯源全名',
      durationSeconds: 32,
      includeProjectName: false
    });
    expect(trace).toBe('01_主妇口播A_EP01_投流悬念_32s');
    expect(trace).not.toContain('霸总娇妻');

    // Semantic-first batch folder names
    const fixedDate = new Date(2026, 10, 25, 16, 30);
    const cand: MontageCandidate = {
      id: 'CAND1',
      title: '投流悬念留钩版',
      subtitle: '',
      badge: '推荐',
      style: '混剪',
      score: 90,
      clips,
      createdAt: Date.now()
    };
    expect(
      buildMontageBatchFolderName({
        scope: '跨集混剪',
        candidates: [cand],
        sources: [src1, src2, src3],
        date: fixedDate
      })
    ).toBe('跨集混剪_EP01-EP03_1条_1125-1630');

    expect(
      buildEffectsBatchFolderName({
        templateNames: ['美区模板'],
        outputCount: 6,
        date: fixedDate
      })
    ).toBe('美区模板_6条_1125-1630');

    expect(
      buildEffectsBatchFolderName({
        templateNames: ['美区模板', '巴西模板'],
        outputCount: 12,
        date: fixedDate
      })
    ).toBe('2套模板裂变_12条_1125-1630');

    expect(
      buildStitchBatchFolderName({
        templateName: '五段口播转化',
        count: 24,
        date: fixedDate
      })
    ).toBe('五段口播转化_24条_1125-1630');
  });

  it('infers drama names cleanly from folders and episode filenames, deduplicates names, and classifies export records', () => {
    expect(isDefaultProjectName(DEFAULT_PROJECT_NAME)).toBe(true);
    expect(isDefaultProjectName('未命名项目 2')).toBe(true);
    expect(isDefaultProjectName('我的第一部短剧')).toBe(true);
    expect(isDefaultProjectName('霸总娇妻')).toBe(false);

    expect(
      inferDramaNameFromPaths({
        droppedDirs: ['/Users/demo/Desktop/霸总娇妻'],
        videoPaths: ['/Users/demo/Desktop/霸总娇妻/EP01.mp4']
      })
    ).toBe('霸总娇妻');

    // Generic child folder `正片` falls back to parent drama folder `千金归来`
    expect(
      inferDramaNameFromPaths({
        droppedDirs: ['/Users/demo/千金归来/正片'],
        videoPaths: ['/Users/demo/千金归来/正片/01.mp4']
      })
    ).toBe('千金归来');

    // Loose files in Downloads extract common drama stem after stripping episode markers
    expect(
      inferDramaNameFromPaths({
        videoPaths: [
          '/Users/demo/Downloads/闪婚首富_EP01.mp4',
          '/Users/demo/Downloads/闪婚首富_EP02.mp4'
        ]
      })
    ).toBe('闪婚首富');

    expect(deduplicateProjectName('未命名项目', ['未命名项目', '未命名项目 2'])).toBe('未命名项目 3');

    expect(
      inferExportRecordModule({
        styleLabel: '顺剪',
        path: '/tmp/幕剪成品/剧A/01_高光混剪/EP01_顺剪_30s.mp4'
      })
    ).toBe('montage');
    expect(
      inferExportRecordModule({
        styleLabel: '多层特效 (2层)',
        path: '/tmp/幕剪成品/剧A/02_特效包装/EP01_特效_30s.mp4'
      })
    ).toBe('effects');
    expect(
      inferExportRecordModule({
        styleLabel: '拼接 #01',
        path: '/tmp/幕剪成品/剧A/03_拼接投放/五段口播转化_5条_1125-1630/001_五段口播转化_30s.mp4'
      })
    ).toBe('stitch');

    expect(
      getExportRecordBatchFolderLabel(
        '/tmp/幕剪成品/剧A/03_拼接投放/五段口播转化_5条_1125-1630/001_五段口播转化_30s.mp4'
      )
    ).toBe('五段口播转化_5条_1125-1630');
    expect(
      getExportRecordBatchFolderLabel('/tmp/幕剪成品/剧A/01_高光混剪/EP01_顺剪_30s.mp4')
    ).toBe('');
  });

  describe('End-to-End Controller Workflows (Real FFmpeg)', () => {
    let tmpDir = '';
    let exportDir = '';
    let mediaLibDir = '';
    let dramaDir = '';
    let ep1Path = '';
    let ep2Path = '';
    let hookClipPath = '';

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-export-naming-'));
      exportDir = path.join(tmpDir, '幕剪成品');
      mediaLibDir = path.join(tmpDir, '幕剪素材库');
      dramaDir = path.join(tmpDir, '霸总娇妻');
      fs.mkdirSync(dramaDir, { recursive: true });
      fs.mkdirSync(exportDir, { recursive: true });

      ep1Path = path.join(dramaDir, 'EP01.mp4');
      ep2Path = path.join(dramaDir, 'EP02.mp4');
      hookClipPath = path.join(tmpDir, '口播A.mp4');

      for (const [outPath, color] of [
        [ep1Path, '0x1E293B'],
        [ep2Path, '0x312E81'],
        [hookClipPath, '0x064E3B']
      ] as const) {
        await runFFmpeg([
          '-y',
          '-f',
          'lavfi',
          '-i',
          `color=c=${color}:s=360x640:r=24:d=1.2`,
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:sample_rate=48000:duration=1.2',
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
    }, 30000);

    afterAll(() => {
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('auto-names empty project on import, exports hierarchically across all 3 modules with 0s reuse, and syncs folder rename + references', async () => {
      const storageRoot = path.join(tmpDir, 'storage');
      const ctrl = new StudioController({ storageRoot });
      ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        exportFolderPath: exportDir,
        mediaLibraryFolderPath: mediaLibDir,
        includeProjectNameInExport: false
      });

      // 1. Default initial project name is unified `未命名项目`
      expect(ctrl.project.name).toBe(DEFAULT_PROJECT_NAME);

      // 2. Importing a drama directory into empty default project auto-names it `霸总娇妻`
      await ctrl.addSources([dramaDir]);
      expect(ctrl.project.name).toBe('霸总娇妻');
      expect(ctrl.project.sources.length).toBe(2);

      // 3. Create blank project deduplicates (`未命名项目`), duplicate rename is blocked
      const firstProjID = ctrl.project.id;
      ctrl.createProject('');
      expect(ctrl.project.name).toBe('未命名项目');
      ctrl.createProject('');
      expect(ctrl.project.name).toBe('未命名项目 2');
      ctrl.renameProject(ctrl.project.id, '霸总娇妻');
      expect(ctrl.issue).toContain('同名');
      ctrl.issue = '';
      ctrl.selectProjectByID(firstProjID);
      expect(ctrl.project.name).toBe('霸总娇妻');

      // Prepare timeline & candidate for Montage export
      const s1 = ctrl.project.sources[0];
      const clip1: Clip = {
        id: 'CLIP_1',
        source: s1.id,
        audio: s1.audio ?? null,
        pick: { start: 0, end: 1.0, kind: 'hook', reason: '开场钩子', score: 95, role: 'hook' }
      };
      const cand1: MontageCandidate = {
        id: 'CAND_1',
        title: '投流悬念留钩版',
        subtitle: '强钩子',
        badge: '推荐',
        style: '混剪',
        score: 95,
        clips: [clip1],
        createdAt: Date.now()
      };
      ctrl.project.montageCandidates = [cand1];
      ctrl.project.activeCandidateID = cand1.id;
      ctrl.project.preferredCutStyle = '混剪';
      ctrl.project.clips = [clip1];

      // 4. Montage single export -> `{exportDir}/霸总娇妻/01_高光混剪/EP01_投流悬念留钩版_1s.mp4`
      await ctrl.exportSingle();
      await waitForQueueDrain(ctrl);
      expect(ctrl.issue).toBe('');
      expect(ctrl.project.exports.length).toBe(1);
      const montageRec = ctrl.project.exports[0];
      expect(montageRec.module).toBe('montage');
      expect(path.dirname(montageRec.path)).toBe(
        path.join(exportDir, '霸总娇妻', EXPORT_MODULE_FOLDERS.montage)
      );
      expect(path.basename(montageRec.path)).toBe('EP01_投流悬念留钩版_1s.mp4');
      expect(fs.existsSync(montageRec.path)).toBe(true);
      expect(ctrl.lastExportTarget?.path).toBe(montageRec.path);

      // 5. Montage -> Effects right away: 0s smart reuse (no duplicate export or `-待加特效`)
      await ctrl.sendMontageToEffects();
      expect(ctrl.taskQueue.length).toBe(0);
      expect(ctrl.project.exports.length).toBe(1);
      expect(ctrl.project.effects.items.length).toBe(1);
      expect(ctrl.project.effects.items[0].path).toBe(montageRec.path);
      expect(ctrl.message).toContain('0 秒复用');

      // 6. Montage batch export with custom batch name
      ctrl.enqueueBatchExport([cand1.id], '沿用首段画幅', {
        batchName: '美区测投首轮'
      });
      await waitForQueueDrain(ctrl);
      const montageBatchRec = ctrl.project.exports[0];
      expect(path.dirname(montageBatchRec.path)).toBe(
        path.join(exportDir, '霸总娇妻', EXPORT_MODULE_FOLDERS.montage, '美区测投首轮')
      );
      expect(path.basename(montageBatchRec.path)).toBe('01_EP01_投流悬念留钩版_1s.mp4');
      expect(ctrl.lastExportTarget?.isDirectory).toBe(true);
      expect(ctrl.lastExportTarget?.path).toBe(path.dirname(montageBatchRec.path));

      // 7. Effects V2 single export -> `02_特效包装/EP01_投流悬念留钩版_特效_1s.mp4` (no stacked `_1s_特效_1s`)
      ctrl.addEffectsBuiltinLayer('text', { text: '测试字幕' });
      await ctrl.exportEffectsV2Single();
      await waitForQueueDrain(ctrl);
      expect(ctrl.issue).toBe('');
      const fxRec = ctrl.project.exports[0];
      expect(fxRec.module).toBe('effects');
      expect(path.dirname(fxRec.path)).toBe(
        path.join(exportDir, '霸总娇妻', EXPORT_MODULE_FOLDERS.effects)
      );
      expect(path.basename(fxRec.path)).toBe('EP01_投流悬念留钩版_特效_1s.mp4');
      expect(fs.existsSync(fxRec.path)).toBe(true);

      // 8. Effects V2 -> Stitch right away: 0s smart reuse without re-rendering
      const slot0 = ctrl.project.stitch.slots[0];
      const exportsBeforeReuse = ctrl.project.exports.length;
      await ctrl.exportEffectsV2Single({ autoSendToStitchSlotID: slot0.id });
      expect(ctrl.taskQueue.length).toBe(0);
      expect(ctrl.project.exports.length).toBe(exportsBeforeReuse);
      expect(slot0.items.length).toBe(1);
      expect(slot0.items[0].payload.kind).toBe('videoFile');
      if (slot0.items[0].payload.kind === 'videoFile') {
        expect(slot0.items[0].payload.path).toBe(fxRec.path);
      }

      // 9. Fill remaining stitch slots & batch export with custom batch name
      await ctrl.importPathsToStitchSlot([hookClipPath], ctrl.project.stitch.slots[1].id);
      await ctrl.importPathsToStitchSlot([ep2Path], ctrl.project.stitch.slots[2].id);
      ctrl.updateStitchSettings({ namingMode: '精简序号' }, false);
      expect(ctrl.project.stitch.combinations.length).toBeGreaterThanOrEqual(1);

      ctrl.enqueueStitchBatchExport(null, '首轮投放A组');
      await waitForQueueDrain(ctrl);
      expect(ctrl.issue).toBe('');
      const stitchRec = ctrl.project.exports[0];
      expect(stitchRec.module).toBe('stitch');
      expect(path.dirname(stitchRec.path)).toBe(
        path.join(exportDir, '霸总娇妻', EXPORT_MODULE_FOLDERS.stitch, '首轮投放A组')
      );
      expect(path.basename(stitchRec.path)).toMatch(/^001_三段口播标准版_\d+s\.mp4$/);

      // 10. Stitch -> Effects on that exported combo: 0s smart reuse (with slotSpans preserved!)
      const combo0 = ctrl.project.stitch.combinations[0];
      const countBeforeStitchReuse = ctrl.project.exports.length;
      await ctrl.importStitchComboToEffects(combo0.id);
      expect(ctrl.project.exports.length).toBe(countBeforeStitchReuse);
      expect(ctrl.message).toContain('0 秒复用');
      const importedStitchFx = ctrl.project.effects.items.find((it) => it.path === stitchRec.path);
      expect(importedStitchFx).toBeDefined();
      expect(importedStitchFx?.slotSpans?.length).toBe(3);

      // 11. Project Rename with `renameExportFolder: true` renames disk directory and rewrites ALL internal references
      const snapBeforeRename = ctrl.getSnapshot();
      expect(snapBeforeRename.projectExportFoldersExist?.[firstProjID]).toBe(true);

      ctrl.renameProject(firstProjID, '豪门宠妻', { renameExportFolder: true });
      expect(ctrl.issue).toBe('');
      expect(ctrl.project.name).toBe('豪门宠妻');
      expect(fs.existsSync(path.join(exportDir, '霸总娇妻'))).toBe(false);
      expect(fs.existsSync(path.join(exportDir, '豪门宠妻'))).toBe(true);

      for (const exp of ctrl.project.exports) {
        expect(exp.path).toContain(path.join(exportDir, '豪门宠妻'));
        expect(fs.existsSync(exp.path)).toBe(true);
      }
      for (const fxIt of ctrl.project.effects.items) {
        expect(fxIt.path).toContain(path.join(exportDir, '豪门宠妻'));
        expect(fs.existsSync(fxIt.path)).toBe(true);
      }
      const renamedSlot0Item = ctrl.project.stitch.slots[0].items[0];
      expect(renamedSlot0Item.payload.kind).toBe('videoFile');
      if (renamedSlot0Item.payload.kind === 'videoFile') {
        expect(renamedSlot0Item.payload.path).toContain(path.join(exportDir, '豪门宠妻'));
        expect(fs.existsSync(renamedSlot0Item.payload.path)).toBe(true);
      }

      // 12. Project Rename with `renameExportFolder: false` leaves disk directory untouched
      ctrl.renameProject(firstProjID, '豪门宠妻终版', { renameExportFolder: false });
      expect(ctrl.project.name).toBe('豪门宠妻终版');
      expect(fs.existsSync(path.join(exportDir, '豪门宠妻'))).toBe(true);
      expect(fs.existsSync(path.join(exportDir, '豪门宠妻终版'))).toBe(false);

      // 13. Creating project from Media Library with blank name infers drama folder name
      const mlDramaDir = path.join(mediaLibDir, '剧情素材', '逆袭千金');
      fs.mkdirSync(mlDramaDir, { recursive: true });
      const mlEp1 = path.join(mlDramaDir, 'EP01.mp4');
      fs.copyFileSync(ep1Path, mlEp1);
      await ctrl.createProjectFromMediaLibrary('', [mlEp1]);
      expect(ctrl.project.name).toBe('逆袭千金');

      ctrl.dispose();
    }, 60000);
  });
});
