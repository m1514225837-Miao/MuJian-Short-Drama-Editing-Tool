import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildSubtitleConcatTimeline,
  createMosaicMaskLayer,
  defaultEffectsSubtitleConfig,
  formatSubtitleCuesToSRT,
  parseSRTTimestamp,
  parseSRTToSubtitleCues,
  resolveLayerTimeRange,
  splitEffectsLayerAt,
  trimEffectsLayerLeftEdge
} from '@shared/effects-v2';
import { sanitizeNameSegment, sanitizeProjectFolderName } from '@shared/export-naming';
import { safeFilename } from '@shared/theme';
import { EpisodeParser } from '@shared/episode-parser';
import { StitchCombiner, makeEmptyStitchSlots } from '@shared/stitch-combiner';
import { resolveConfinedPath } from '@main/media-library-fs';
import { SecretsStore, writeFileAtomicSync } from '@main/disk-and-secrets';
import { AIService, decodeJSONObject } from '@main/ai-providers';
import { StudioController } from '@main/studio-controller';
import type { EffectsLayer, SubtitleCue } from '@shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix = 'dramacut-audit-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe('Audit Regression Suite — Shared Domain Logic', () => {
  it('parses SRT edge cases cleanly: preserves <50, truncates >3 fractional digits, clamps negative export timestamps', () => {
    expect(parseSRTTimestamp('00:00:01,123456')).toBe(1.123);
    expect(parseSRTTimestamp('01:02.5')).toBe(62.5);

    const srt = [
      '1',
      '00:00:00,500 --> 00:00:02,250',
      '<i>限时优惠</i> 满<50元立减',
      '',
      '2',
      '00:00:03,000 --> 00:00:05,123999',
      '{\\an8}a < b 且 x > 10',
      ''
    ].join('\n');

    const cues = parseSRTToSubtitleCues(srt, 'addAll');
    expect(cues).toHaveLength(2);
    expect(cues[0].text).toBe('限时优惠 满<50元立减');
    expect(cues[1].text).toBe('a < b 且 x > 10');
    expect(cues[1].end).toBe(5.123);

    const exported = formatSubtitleCuesToSRT(
      [
        {
          id: 'c1',
          start: -2.5,
          end: 1.5,
          text: '第一行\n\n第二行',
          enabled: true,
          coverOriginal: false
        }
      ],
      'original',
      true
    );
    expect(exported).toContain('00:00:00,000 --> 00:00:01,500');
    expect(exported).toContain('第一行\n第二行');
    expect(exported).not.toContain('第一行\n\n第二行');
  });

  it('keeps buildSubtitleConcatTimeline zero-drift even across many sub-15ms inter-cue gaps', () => {
    const cues: SubtitleCue[] = [];
    for (let i = 0; i < 25; i++) {
      const start = Number((i * 0.388).toFixed(3));
      const end = Number((start + 0.38).toFixed(3));
      cues.push({
        id: `cue-${i}`,
        start,
        end,
        text: `第 ${i + 1} 句`,
        enabled: true,
        coverOriginal: false
      });
    }
    const cfg = defaultEffectsSubtitleConfig();
    const total = 10.0;
    const plan = buildSubtitleConcatTimeline(cues, cfg, total);
    expect(plan.length).toBeGreaterThan(0);

    const sumDuration = plan.reduce((acc, s) => acc + s.duration, 0);
    expect(Math.abs(sumDuration - total)).toBeLessThan(0.005);
    expect(plan[0].start).toBe(0);
    expect(plan[plan.length - 1].end).toBeCloseTo(total, 2);
  });

  it('handles resolveLayerTimeRange fromEnd overflow and zero-length slot bounds accurately', () => {
    const baseLayer = createMosaicMaskLayer({ existingLayers: [], duration: 3 });
    const layer: EffectsLayer = { ...baseLayer, timingMode: 'fromEnd', startOffset: 15, duration: 3 };
    const outRng = resolveLayerTimeRange(layer, { duration: 10 });
    expect(outRng.outOfBounds).toBe(true);
    expect(outRng.duration).toBe(0);

    const inRng = resolveLayerTimeRange(
      { ...layer, startOffset: 2, duration: 3 },
      { duration: 10 }
    );
    expect(inRng.outOfBounds).toBe(false);
    expect(inRng.start).toBeCloseTo(5, 2);
    expect(inRng.end).toBeCloseTo(8, 2);

    const zeroSlotLayer: EffectsLayer = {
      ...baseLayer,
      timingMode: 'fullDuration',
      slotBinding: '空槽位'
    };
    const slotRng = resolveLayerTimeRange(zeroSlotLayer, {
      duration: 10,
      slotSpans: [{ id: 's1', name: '空槽位', start: 4, end: 4.01 }]
    });
    expect(slotRng.outOfBounds).toBe(true);
    expect(slotRng.duration).toBe(0);
  });

  it('neutralizes Windows reserved device names and trailing dots in export-naming and safeFilename', () => {
    for (const bad of ['CON', 'con', 'PRN.txt', 'AUX', 'NUL', 'COM1', 'LPT9', 'folder...']) {
      const seg = sanitizeNameSegment(bad, 64, '默认');
      expect(seg).not.toMatch(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i);
      expect(seg.endsWith('.')).toBe(false);

      const safe = safeFilename(bad);
      expect(safe).not.toMatch(/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i);
      expect(safe.endsWith('.')).toBe(false);
    }
    expect(sanitizeProjectFolderName('CON')).not.toMatch(/^con$/i);
  });

  it('parses episode numbers with strict word boundaries without false-matching inside words', () => {
    expect(EpisodeParser.parse('EP01_豪门逆袭')).toBe(1);
    expect(EpisodeParser.parse('第12集_打脸名场面')).toBe(12);
    expect(EpisodeParser.parse('S01E07')).toBe(7);
    expect(EpisodeParser.parse('003')).toBe(3);
    expect(EpisodeParser.parse('scene5_clip')).toBeNull();
    expect(EpisodeParser.parse('game2_intro')).toBeNull();
    expect(EpisodeParser.parse('reel12_preview')).toBeNull();
  });

  it('deep-clones StitchCombiner segments so combinations never alias mutable segment objects', () => {
    const slots = makeEmptyStitchSlots('三段口播标准版');
    slots[0].items.push({
      id: 'i1',
      name: 'Hook1',
      sourceBadge: '本地',
      enabled: true,
      muted: false,
      payload: {
        kind: 'videoFile',
        path: '/tmp/hook1.mp4',
        rawDuration: 5,
        width: 720,
        height: 1280,
        audioTrack: 1
      },
      trimStart: 0,
      trimEnd: 5
    });
    slots[1].items.push(
      {
        id: 'i2a',
        name: 'BodyA',
        sourceBadge: '本地',
        enabled: true,
        muted: false,
        payload: {
          kind: 'videoFile',
          path: '/tmp/bodyA.mp4',
          rawDuration: 10,
          width: 720,
          height: 1280,
          audioTrack: 1
        },
        trimStart: 0,
        trimEnd: 10
      },
      {
        id: 'i2b',
        name: 'BodyB',
        sourceBadge: '本地',
        enabled: true,
        muted: false,
        payload: {
          kind: 'videoFile',
          path: '/tmp/bodyB.mp4',
          rawDuration: 12,
          width: 720,
          height: 1280,
          audioTrack: 1
        },
        trimStart: 0,
        trimEnd: 12
      }
    );
    slots[2].items.push({
      id: 'i3',
      name: 'CTA1',
      sourceBadge: '本地',
      enabled: true,
      muted: false,
      payload: {
        kind: 'videoFile',
        path: '/tmp/cta1.mp4',
        rawDuration: 4,
        width: 720,
        height: 1280,
        audioTrack: 1
      },
      trimStart: 0,
      trimEnd: 4
    });

    const combos = StitchCombiner.generate({
      slots,
      mode: '全量穷举生成',
      randomCount: 20
    });
    expect(combos).toHaveLength(2);
    expect(combos[0].segments[0]).not.toBe(combos[1].segments[0]);
    combos[0].segments[0].slotName = 'MUTATED';
    expect(combos[1].segments[0].slotName).not.toBe('MUTATED');
  });

  it('trims left edge and splits layers cleanly with keyframes', () => {
    const base = createMosaicMaskLayer({ existingLayers: [], startTime: 2, duration: 6 });
    const layer: EffectsLayer = {
      ...base,
      timingMode: 'fromStart',
      startOffset: 2,
      duration: 6,
      keyframes: [
        { id: 'k1', time: 0, x: 20, y: 20, width: 30, height: 20, scale: 1, opacity: 1 },
        { id: 'k2', time: 4, x: 80, y: 80, width: 30, height: 20, scale: 1, opacity: 1 }
      ]
    };
    const trimPatch = trimEffectsLayerLeftEdge(layer, { duration: 12 }, 4);
    expect(trimPatch).not.toBeNull();
    expect(trimPatch!.startOffset).toBeCloseTo(4, 2);
    expect(trimPatch!.duration).toBeCloseTo(4, 2);

    const split = splitEffectsLayerAt(layer, { id: 'v1', duration: 12 }, 5, [layer]);
    expect(split.didSplit).toBe(true);
    expect(split.leftPatch?.duration).toBeCloseTo(3, 2);
    expect(split.rightLayer?.startOffset).toBeCloseTo(5, 2);
    expect(split.rightLayer?.duration).toBeCloseTo(3, 2);
  });
});

describe('Audit Regression Suite — Main Security, Secrets & Controller Guards', () => {
  it('enforces path confinement and blocks traversal or prefix-sibling escapes', () => {
    const root = makeTempDir('dramacut-confine-');
    const safeChild = path.join(root, '特效素材', 'coin.png');
    expect(resolveConfinedPath(root, safeChild)).toBe(
      path.join(fs.realpathSync(root), '特效素材', 'coin.png')
    );

    expect(() => resolveConfinedPath(root, path.join(root, '..', 'outside.txt'))).toThrow();
    expect(() => resolveConfinedPath(root, `${root}-sibling/secret.txt`)).toThrow();
  });

  it('persists delete tombstones in SecretsStore and guards against corrupt secrets.json overwrite', () => {
    const root = makeTempDir('dramacut-secrets-');
    const store = new SecretsStore(root);
    store.set('test-account', 'super-secret-value');
    expect(store.get('test-account')).toBe('super-secret-value');

    store.delete('test-account');
    expect(store.get('test-account')).toBe('');
    const raw = JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
    expect(raw['test-account']).toEqual({ enc: 'deleted', val: '' });

    const store2 = new SecretsStore(root);
    expect(store2.get('test-account')).toBe('');

    // Corrupt secrets.json prevents destructive overwrite on set
    fs.writeFileSync(path.join(root, 'secrets.json'), '{not-valid-json', 'utf8');
    expect(() => store2.set('another', 'val')).toThrow(/损坏/);
  });

  it('writes files atomically via writeFileAtomicSync', () => {
    const root = makeTempDir('dramacut-atomic-');
    const target = path.join(root, 'nested', 'state.json');
    writeFileAtomicSync(target, JSON.stringify({ ok: true }));
    expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ ok: true });
  });

  it('enforces StudioController stateVersion, locked guards, folder-safe deduplication, whisper validation, and openInFileManager safety', async () => {
    const root = makeTempDir('dramacut-ctrl-');
    const controller = new StudioController({ storageRoot: root });
    try {
      const snap0 = controller.getSnapshot();
      const v0 = snap0.stateVersion ?? 0;

      // Project name deduplication avoids sanitized export-folder collision
      const snap1 = controller.createProject('测试/项目');
      expect(snap1.stateVersion ?? 0).toBeGreaterThan(v0);
      const snap2 = controller.createProject('测试:项目');
      const names = snap2.library.projects.map((p) => p.name);
      const folders = snap2.library.projects.map((p) => sanitizeProjectFolderName(p.name).toLowerCase());
      expect(new Set(names).size).toBe(names.length);
      expect(new Set(folders).size).toBe(folders.length);

      // removeWhisperModel rejects traversal / unknown models
      expect(() => controller.removeWhisperModel('../../etc/passwd' as any)).toThrow();
      expect(() => controller.removeWhisperModel('custom' as any)).toThrow();

      // openInFileManager rejects executable files and non-directories when reveal=false
      const shPath = path.join(root, 'evil.sh');
      fs.writeFileSync(shPath, '#!/bin/sh\necho hi\n', 'utf8');
      await expect(controller.openInFileManager(shPath, false)).rejects.toThrow();

      const txtPath = path.join(root, 'notes.txt');
      fs.writeFileSync(txtPath, 'hello', 'utf8');
      await expect(controller.openInFileManager(txtPath, false)).rejects.toThrow();

      // Locked guard blocks mutating operations and reports canUndo/canRedo = false
      const projID = controller.getSnapshot().library.projects[controller.getSnapshot().library.current].id;
      const anyCtrl = controller as unknown as {
        locked: boolean;
        undoStacks: Map<string, unknown[]>;
        effectsUndoStacks: Map<string, unknown[]>;
      };
      anyCtrl.undoStacks.set(projID, [{}]);
      anyCtrl.effectsUndoStacks.set(projID, [{}]);
      expect(controller.getSnapshot().canUndo).toBe(true);
      expect(controller.getSnapshot().canUndoEffects).toBe(true);

      anyCtrl.locked = true;
      const lockedSnap = controller.getSnapshot();
      expect(lockedSnap.canUndo).toBe(false);
      expect(lockedSnap.canRedo).toBe(false);
      expect(lockedSnap.canUndoEffects).toBe(false);
      expect(lockedSnap.canRedoEffects).toBe(false);

      const countBeforeLock = lockedSnap.library.projects.length;
      controller.createProject('BlockedDuringLock');
      expect(controller.getSnapshot().library.projects.length).toBe(countBeforeLock);
      controller.undoTimeline();
      controller.undoEffects();
      expect(anyCtrl.undoStacks.get(projID)?.length).toBe(1);
      expect(anyCtrl.effectsUndoStacks.get(projID)?.length).toBe(1);

      anyCtrl.locked = false;
    } finally {
      controller.dispose();
    }
  });
});

describe('Audit Regression Suite — AI Providers Resilience', () => {
  it('omits reasoning payload on non-reasoning OpenAI models and includes it on reasoning models', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
      const bodyStr = JSON.stringify({
        status: 'completed',
        usage: { input_tokens: 10, output_tokens: 5 },
        output: [{ content: [{ type: 'output_text', text: '{"ok":true}' }] }]
      });
      return new Response(bodyStr, {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const svc = new AIService();
    await svc.completeTextJSONOpenAI({
      system: 'sys',
      user: 'hi',
      key: 'sk-test',
      openAI: { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o' },
      maxTokens: 256
    });
    await svc.completeTextJSONOpenAI({
      system: 'sys',
      user: 'hi',
      key: 'sk-test',
      openAI: { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
      maxTokens: 256
    });

    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0].reasoning).toBeUndefined();
    expect(capturedBodies[1].reasoning).toEqual({ effort: 'low' });
  });

  it('decodes fenced and prefixed JSON objects safely without throwing', () => {
    const parsed = decodeJSONObject<{ picks: number[] }>(
      '说明如下：\n```json\n{"picks":[1,2,3]}\n```\n完。'
    );
    expect(parsed).toEqual({ picks: [1, 2, 3] });
    expect(decodeJSONObject('totally not json')).toBeNull();
  });
});
