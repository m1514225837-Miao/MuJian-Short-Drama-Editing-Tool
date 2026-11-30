import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExportRecord, Project, QueuedJob } from '@shared/types';
import {
  filterAndSortExports,
  filterAndSortProjects,
  getProjectLifecycleStatus,
  groupExportsByBatch,
  normalizeExportReviewStatus,
  parentDirOfPath,
  summarizeProjectAIUsage,
  summarizeProjectExports
} from '@shared/project-review';
import { createDefaultProject, loadLibraryFromDisk, saveLibraryToDisk } from '@main/disk-and-secrets';
import { runFFmpeg } from '@main/media-engine';
import { StudioController } from '@main/studio-controller';

function makeExport(overrides: Partial<ExportRecord> = {}): ExportRecord {
  return {
    id: overrides.id ?? 'exp-1',
    title: overrides.title ?? 'demo.mp4',
    path:
      overrides.path ??
      '/Users/tester/Movies/幕剪成品/测试剧/03_拼接投放/五段口播_2条_1127-1500/demo.mp4',
    createdAt: overrides.createdAt ?? 1700000000000,
    duration: overrides.duration ?? 30,
    width: overrides.width ?? 1080,
    height: overrides.height ?? 1920,
    fileSizeBytes: overrides.fileSizeBytes ?? 10 * 1024 * 1024,
    clipCount: overrides.clipCount ?? 3,
    styleLabel: overrides.styleLabel ?? '拼接 #01',
    module: overrides.module ?? 'stitch',
    existsOnDisk: overrides.existsOnDisk ?? true,
    reviewStatus: overrides.reviewStatus
  };
}

describe('MyProjects dual-pane review helpers (shared/project-review)', () => {
  it('sorts pinned projects first, separates archived projects, and filters by lifecycle status', () => {
    const p1: Project = {
      ...createDefaultProject('剧目A'),
      id: 'p1',
      updatedAt: 1000,
      exports: [makeExport({ id: 'e1' })]
    };
    const p2: Project = {
      ...createDefaultProject('剧目B置顶'),
      id: 'p2',
      pinned: true,
      updatedAt: 500,
      exports: [makeExport({ id: 'e2' })]
    };
    const p3: Project = {
      ...createDefaultProject('剧目C失败'),
      id: 'p3',
      updatedAt: 2000,
      lastError: '编码失败',
      lastFailedStage: '特效渲染'
    };
    const p4: Project = {
      ...createDefaultProject('剧目D归档'),
      id: 'p4',
      archived: true,
      updatedAt: 3000
    };

    const queue: QueuedJob[] = [
      {
        id: 'j1',
        projectID: 'p1',
        projectName: '剧目A',
        title: '批量导出',
        payload: { kind: 'directMontage', sourceIDs: [] }
      }
    ];

    expect(getProjectLifecycleStatus(p1, queue)).toBe('processing');
    expect(getProjectLifecycleStatus(p2, queue)).toBe('completed');
    expect(getProjectLifecycleStatus(p3, queue)).toBe('failed');
    expect(getProjectLifecycleStatus(p4, queue)).toBe('draft');

    const active = filterAndSortProjects({
      projects: [p1, p2, p3, p4],
      queue,
      archived: false,
      statusFilter: 'all',
      search: '',
      sortBy: 'updated'
    });
    expect(active.map((p) => p.id)).toEqual(['p2', 'p3', 'p1']);

    const archived = filterAndSortProjects({
      projects: [p1, p2, p3, p4],
      queue,
      archived: true,
      statusFilter: 'all',
      search: '',
      sortBy: 'updated'
    });
    expect(archived.map((p) => p.id)).toEqual(['p4']);

    const failedOnly = filterAndSortProjects({
      projects: [p1, p2, p3, p4],
      queue,
      archived: false,
      statusFilter: 'failed',
      search: '',
      sortBy: 'updated'
    });
    expect(failedOnly.map((p) => p.id)).toEqual(['p3']);
  });

  it('filters exports by 4-state review status, hides rejected, sorts by priority, and groups by batch folder', () => {
    const records: ExportRecord[] = [
      makeExport({
        id: 'r1',
        title: 'clip_01.mp4',
        reviewStatus: 'pending',
        createdAt: 1000,
        duration: 20,
        fileSizeBytes: 5_000_000
      }),
      makeExport({
        id: 'r2',
        title: 'clip_02.mp4',
        reviewStatus: 'picked',
        createdAt: 2000,
        duration: 45,
        fileSizeBytes: 12_000_000
      }),
      makeExport({
        id: 'r3',
        title: 'clip_03.mp4',
        reviewStatus: 'rejected',
        createdAt: 3000,
        duration: 15,
        fileSizeBytes: 3_000_000
      }),
      makeExport({
        id: 'r4',
        title: 'fx_pix.mp4',
        module: 'effects',
        path: '/Users/tester/Movies/幕剪成品/测试剧/02_特效包装/巴西PIX_2条/fx_pix.mp4',
        reviewStatus: 'published',
        createdAt: 4000,
        existsOnDisk: false,
        fileSizeBytes: 8_000_000
      })
    ];

    const visible = filterAndSortExports({
      exports: records,
      moduleFilter: 'all',
      reviewFilter: 'all',
      hideRejected: true,
      search: '',
      sortBy: 'review'
    });
    expect(visible.map((r) => r.id)).toEqual(['r2', 'r4', 'r1']);

    const groups = groupExportsByBatch(visible, true);
    expect(groups).toHaveLength(2);
    expect(groups[0].folderLabel).toBe('五段口播_2条_1127-1500');
    expect(groups[0].pickedCount).toBe(1);
    expect(groups[0].items.map((i) => i.id)).toEqual(['r2', 'r1']);
    expect(groups[0].folderPath).toBe(
      '/Users/tester/Movies/幕剪成品/测试剧/03_拼接投放/五段口播_2条_1127-1500'
    );

    expect(groups[1].folderLabel).toBe('巴西PIX_2条');
    expect(groups[1].missingCount).toBe(1);
    expect(groups[1].diskBytes).toBe(0);

    expect(parentDirOfPath('C:\\Videos\\out\\demo.mp4')).toBe('C:\\Videos\\out');
    expect(normalizeExportReviewStatus('unknown')).toBe('pending');
  });

  it('summarizes AI usage budget ratio and export disk health accurately', () => {
    const proj = createDefaultProject('预算剧');
    proj.budget = 0.5;
    proj.sources = [
      {
        id: 's1',
        path: '/tmp/ep1.mp4',
        hash: 'h1',
        duration: 60,
        width: 1080,
        height: 1920,
        tracks: [],
        episode: 1,
        forcedLanguage: '',
        segments: [],
        languages: [],
        through: 60,
        visualThrough: 60,
        reviewed: [],
        highlights: [],
        voiceCost: 0.12,
        aiCost: 0.33,
        inputTokens: 100_000,
        outputTokens: 20_000,
        analysisRevision: 1,
        displaySuffix: ''
      }
    ];
    proj.exports = [
      makeExport({ id: 'e1', reviewStatus: 'picked', fileSizeBytes: 1000, existsOnDisk: true }),
      makeExport({ id: 'e2', reviewStatus: 'published', fileSizeBytes: 2000, existsOnDisk: true }),
      makeExport({ id: 'e3', reviewStatus: 'rejected', fileSizeBytes: 5000, existsOnDisk: false })
    ];

    const ai = summarizeProjectAIUsage(proj);
    expect(ai.totalCost).toBeCloseTo(0.45, 5);
    expect(ai.budgetPercent).toBe(90);
    expect(ai.isNearBudget).toBe(true);
    expect(ai.totalTokens).toBe(120_000);

    const exp = summarizeProjectExports(proj);
    expect(exp.totalCount).toBe(3);
    expect(exp.existingCount).toBe(2);
    expect(exp.missingCount).toBe(1);
    expect(exp.diskBytes).toBe(3000);
    expect(exp.reviewCounts).toEqual({ pending: 0, picked: 1, published: 1, rejected: 1 });
  });
});

describe('MyProjects persistence & StudioController IPC actions', () => {
  let tmpDir: string;
  let sampleVideoPath: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-myprojects-'));
    sampleVideoPath = path.join(tmpDir, 'sample_export.mp4');
    await runFFmpeg([
      '-f',
      'lavfi',
      '-i',
      'color=c=teal:s=360x640:d=1',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo:d=1',
      '-shortest',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      sampleVideoPath
    ]);
  }, 30000);

  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup
    }
  });

  it('hydrates legacy library.json cleanly and round-trips pinned/archived/reviewStatus', () => {
    const legacyDir = path.join(tmpDir, 'legacy-lib');
    fs.mkdirSync(legacyDir, { recursive: true });
    const proj = createDefaultProject('旧版剧目');
    delete (proj as Partial<Project>).pinned;
    delete (proj as Partial<Project>).archived;
    const rec = makeExport({ id: 'old-exp', path: sampleVideoPath });
    delete rec.reviewStatus;
    proj.exports = [rec];

    saveLibraryToDisk(
      {
        projects: [proj],
        current: 0,
        sharedStitchPool: [],
        sharedStitchTemplates: [],
        sharedEffectsPresets: [],
        sharedEffectsTemplates: [],
        sharedTextStylePresets: [],
        effectsPoolMeta: { assetTags: {}, verifiedAssets: {}, tagPresets: {} }
      },
      legacyDir
    );

    const loaded = loadLibraryFromDisk(legacyDir);
    expect(loaded.locked).toBe(false);
    expect(loaded.library.projects[0].pinned).toBe(false);
    expect(loaded.library.projects[0].archived).toBe(false);
    expect(loaded.library.projects[0].exports[0].reviewStatus).toBe('pending');
  });

  it('supports pin/archive, batch review tagging, missing cleanup, and sending exports to effects & stitch', async () => {
    const storeDir = path.join(tmpDir, 'ctrl-store');
    const ctrl = new StudioController({ storageRoot: storeDir, persistDebounceMs: 0 });

    const projA = ctrl.library.projects[0];
    ctrl.createProject('测试剧B');
    const projB = ctrl.library.projects[ctrl.library.current];
    const missingPath = path.join(tmpDir, 'does_not_exist.mp4');

    projB.exports = [
      makeExport({ id: 'eb1', title: 'exists_1.mp4', path: sampleVideoPath }),
      makeExport({ id: 'eb2', title: 'missing_2.mp4', path: missingPath })
    ];

    // Switch active workspace back to projA to verify decoupled operations on projB
    ctrl.selectProjectByID(projA.id);
    const prevUpdatedAt = projB.updatedAt;

    // 1. Pin & Archive metadata (archiving auto-clears pin, does not mutate updatedAt)
    let snap = ctrl.updateProjectMeta(projB.id, { pinned: true });
    expect(snap.library.projects.find((p) => p.id === projB.id)?.pinned).toBe(true);
    expect(snap.library.projects.find((p) => p.id === projB.id)?.updatedAt).toBe(prevUpdatedAt);

    snap = ctrl.updateProjectMeta(projB.id, { archived: true });
    expect(snap.library.projects.find((p) => p.id === projB.id)?.archived).toBe(true);
    expect(snap.library.projects.find((p) => p.id === projB.id)?.pinned).toBe(false);

    snap = ctrl.updateProjectMeta(projB.id, { archived: false });
    expect(snap.library.projects.find((p) => p.id === projB.id)?.archived).toBe(false);

    // 2. Batch 4-state review tagging
    snap = ctrl.setExportRecordsReviewStatus(projB.id, ['eb1', 'eb2'], 'picked');
    const updatedB = snap.library.projects.find((p) => p.id === projB.id)!;
    expect(updatedB.exports.map((e) => e.reviewStatus)).toEqual(['picked', 'picked']);

    // 3. Clean missing disk exports (removes missing_2.mp4 only)
    snap = ctrl.cleanMissingExportRecords(projB.id);
    const cleanedB = snap.library.projects.find((p) => p.id === projB.id)!;
    expect(cleanedB.exports.map((e) => e.id)).toEqual(['eb1']);

    // 4. Send export records to Effects (switches workspace project to projB)
    snap = await ctrl.sendExportRecordsToEffects(cleanedB.exports, projB.id);
    expect(snap.library.projects[snap.library.current].id).toBe(projB.id);
    expect(snap.library.projects[snap.library.current].effects.items.length).toBe(1);

    // 5. Send export records to Stitch slot
    const targetSlot = snap.library.projects[snap.library.current].stitch.slots[0];
    snap = await ctrl.sendExportRecordsToStitch(cleanedB.exports, projB.id, targetSlot.id);
    const slotAfter = snap.library.projects[snap.library.current].stitch.slots.find(
      (s) => s.id === targetSlot.id
    )!;
    expect(slotAfter.items.length).toBe(1);

    // 6. Batch remove export records
    snap = ctrl.removeExportRecords(projB.id, ['eb1']);
    expect(snap.library.projects.find((p) => p.id === projB.id)!.exports.length).toBe(0);

    ctrl.dispose();
  }, 30000);
});
