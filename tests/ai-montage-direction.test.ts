import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Source } from '@shared/types';
import { AIService } from '@main/ai-providers';
import { defaultDisplaySettings, defaultVoiceSettings, savePreferences } from '@main/disk-and-secrets';
import { StudioController } from '@main/studio-controller';

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeIsolatedStorage(dirsToClean: string[]): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-ai-dir-'));
  dirsToClean.push(tmp);
  const mediaDir = path.join(tmp, 'media');
  const exportDir = path.join(tmp, 'exports');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  savePreferences(
    {
      voiceSettings: defaultVoiceSettings(),
      displaySettings: {
        ...defaultDisplaySettings(),
        mediaLibraryFolderPath: mediaDir,
        exportFolderPath: exportDir
      },
      mediaImportOperation: '复制（保留原件）'
    },
    tmp
  );
  return tmp;
}

function makeTestSource(id: string, episode: number, filePath: string, withHighlights: boolean): Source {
  return {
    id,
    path: filePath,
    hash: `h-${id}`,
    duration: 90,
    width: 720,
    height: 1280,
    tracks: [],
    audio: 0,
    episode,
    forcedLanguage: '',
    segments: withHighlights
      ? [{ start: 1, end: 4, text: 'You fired me?', translations: { zh: '你炒我鱿鱼？' } }]
      : [],
    languages: withHighlights ? ['en'] : [],
    through: withHighlights ? 90 : 0,
    proposed: null,
    visualThrough: withHighlights ? 90 : 0,
    reviewed: [],
    highlights: withHighlights
      ? [
          {
            id: `${id}-H1`,
            source: id,
            audio: 0,
            pick: { start: 2, end: 12, kind: '开场钩子', reason: '强冲突开局', score: 92, role: 'hook' }
          },
          {
            id: `${id}-H2`,
            source: id,
            audio: 0,
            pick: { start: 30, end: 44, kind: '爽点反转', reason: '身份揭晓打脸', score: 96, role: 'climax' }
          },
          {
            id: `${id}-H3`,
            source: id,
            audio: 0,
            pick: { start: 70, end: 82, kind: '悬念卡点', reason: '反转前夕收尾', score: 94, role: 'cliffhanger' }
          }
        ]
      : null,
    error: null,
    voiceCost: 0,
    bailianTask: null,
    aiCost: 0,
    inputTokens: 0,
    outputTokens: 0,
    analysisRevision: 1,
    displaySuffix: ''
  };
}

async function waitForQueueIdle(ctrl: StudioController, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (ctrl.taskQueue.length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  expect(ctrl.taskQueue.length).toBe(0);
}

describe('AI Montage Direction UX & Controller Behavior', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('guides users cleanly when episodes are unanalyzed or currently analyzing', () => {
    const tmp = makeIsolatedStorage(dirsToClean);
    const dummyVideo = path.join(tmp, 'ep1.mp4');
    fs.writeFileSync(dummyVideo, Buffer.alloc(1024, 1));

    const ctrl = new StudioController({ storageRoot: tmp });
    try {
      const unanalyzed = makeTestSource('SRC-1', 1, dummyVideo, false);
      ctrl.project.sources = [unanalyzed];

      const snap1 = ctrl.requestAIMontageDirection(['SRC-1']);
      expect(snap1.taskQueue.length).toBe(0);
      expect(snap1.issue).toContain('开始分析');

      // While analyzing, requesting AI montage direction gives a clear message instead of failing silently
      ctrl.taskQueue.push({
        id: 'ANALYZE-1',
        projectID: ctrl.project.id,
        projectName: ctrl.project.name,
        title: 'AI 分析',
        payload: {
          kind: 'analyze',
          sourceIDs: ['SRC-1'],
          includeAnalyzed: false,
          keepTranscript: true,
          candidateSourceIDs: ['SRC-1']
        }
      });
      const snap2 = ctrl.requestAIMontageDirection(['SRC-1']);
      expect(snap2.taskQueue.length).toBe(1);
      expect(snap2.issue).toContain('正在分析素材');
    } finally {
      ctrl.dispose();
    }
  });

  it('applies primary AI candidate even when preferredCutStyle was 顺剪, tags AI badge, and prevents duplicate queueing', async () => {
    const tmp = makeIsolatedStorage(dirsToClean);
    const dummyVideo = path.join(tmp, 'ep1.mp4');
    fs.writeFileSync(dummyVideo, Buffer.alloc(1024, 1));

    let resolveFetch!: (res: Response) => void;
    const mockAI = new AIService(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const ctrl = new StudioController({ storageRoot: tmp, aiService: mockAI });
    try {
      ctrl.secrets.set('OpenAI', 'sk-test');
      const analyzed = makeTestSource('SRC-1', 1, dummyVideo, true);
      ctrl.project.sources = [analyzed];
      ctrl.project.preferredCutStyle = '顺剪';
      ctrl.project.clips = [structuredClone(analyzed.highlights![0])];

      const queuedSnap = ctrl.requestAIMontageDirection(['SRC-1']);
      expect(queuedSnap.taskQueue.length).toBe(1);
      expect(queuedSnap.taskQueue[0].payload.kind).toBe('directMontage');
      expect(queuedSnap.issue).toBe('');

      // Duplicate click while directing does not enqueue a second job and provides feedback
      const dupSnap = ctrl.requestAIMontageDirection(['SRC-1']);
      expect(dupSnap.taskQueue.length).toBe(1);
      expect(dupSnap.message).toContain('正在进行 AI 编排');

      // Wait a tick for executeJob to invoke mocked fetch
      await new Promise((r) => setTimeout(r, 30));
      expect(typeof resolveFetch).toBe('function');

      // AI deliberately reorders clips (climax -> hook -> cliffhanger) with a non-"AI" badge text
      resolveFetch(
        jsonResponse({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify({
                    plans: [
                      {
                        title: 'AI强钩子反转版',
                        subtitle: '反转开场直奔爽点，悬念收尾',
                        badge: '悬念留钩',
                        keys: ['E1-1', 'E1-0', 'E1-2']
                      }
                    ]
                  })
                }
              ]
            }
          ],
          usage: { input_tokens: 120, output_tokens: 60 }
        })
      );

      await waitForQueueIdle(ctrl);

      expect(ctrl.issue).toBe('');
      expect(ctrl.project.montageCandidates.length).toBe(2); // AI plan + local chronological fallback
      const aiCand = ctrl.project.montageCandidates[0];
      expect(aiCand.title).toBe('AI强钩子反转版');
      expect(aiCand.badge).toBe('AI·悬念留钩');
      // Must apply AI's primary candidate rather than falling back to the local 顺剪 plan
      expect(ctrl.project.activeCandidateID).toBe(aiCand.id);
      expect(ctrl.project.clips.map((c) => c.pick.start)).toEqual([30, 2, 70]);
      expect(ctrl.message).toContain('AI 编排完成');
      expect(ctrl.getSnapshot().canUndo).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it('records lastFailedStage as AI 编排 when directMontage fails', async () => {
    const tmp = makeIsolatedStorage(dirsToClean);
    const dummyVideo = path.join(tmp, 'ep1.mp4');
    fs.writeFileSync(dummyVideo, Buffer.alloc(1024, 1));

    const ctrl = new StudioController({ storageRoot: tmp });
    try {
      // Ensure OpenAI key is missing so directMontage fails immediately
      ctrl.secrets.set('OpenAI', '');
      const analyzed = makeTestSource('SRC-1', 1, dummyVideo, true);
      ctrl.project.sources = [analyzed];

      ctrl.requestAIMontageDirection(['SRC-1']);
      await waitForQueueIdle(ctrl);

      expect(ctrl.project.lastFailedStage).toBe('AI 编排');
      expect(ctrl.issue).toContain('OpenAI');
    } finally {
      ctrl.dispose();
    }
  });
});
