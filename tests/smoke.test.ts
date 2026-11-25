import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  EffectsOverlayVideoItem,
  EffectsVideoItem,
  Project,
  Source,
  StitchResolvedSlice,
  StitchSlot
} from '@shared/types';
import {
  DEFAULT_EFFECTS_CATEGORIES,
  EFFECTS_REGION_PRESETS,
  EFFECTS_SFX_SLOTS,
  EFFECTS_SOUND_PACKS
} from '@shared/types';
import {
  EpisodeParser,
  NarrativeRoleResolver,
  SourceLanguageHelper,
  assignCoexistingDisplaySuffix
} from '@shared/episode-parser';
import {
  buildMontageCandidates,
  clipLength,
  projectDuration,
  snapPicksToDialogue
} from '@shared/montage-engine';
import {
  StitchCombiner,
  StitchFilenameHelper,
  combinationTotalDuration,
  stitchItemEffectiveRange
} from '@shared/stitch-combiner';
import {
  EffectsBatchPairPlanner,
  EffectsScheduleEngine,
  REGION_PRESET_SPECS,
  adaptConfigToRegion,
  defaultEffectsOverlaySettings,
  defaultEffectsTemplateConfig,
  formatEffectsCurrency,
  parseSeedToBigInt
} from '@shared/effects-schedule';
import { toMediaURL } from '@shared/theme';
import { renderEffectsOverlaySoftwareRGBA } from '@shared/effects-canvas';
import { EFFECTS_SFX_SAMPLE_RATE, synthesizeBuiltinSFX } from '@shared/effects-audio-synth';
import {
  computeFastHash,
  createDefaultLibrary,
  createDefaultProject,
  decodeDateValue,
  defaultDisplaySettings,
  defaultVoiceSettings,
  encodeSwiftDate,
  loadLibraryFromDisk,
  loadPreferences,
  matchesFileHash,
  saveLibraryToDisk,
  savePreferences
} from '@main/disk-and-secrets';
import {
  computeSilenceChunkLength,
  extractFrameJPEG,
  inspectEffectOverlay,
  inspectVideo,
  renderStitchBatch,
  renderTimeline,
  runFFmpeg
} from '@main/media-engine';
import { resolveBinaryPath, normalizeMediaLibraryRoot } from '@main/paths';
import {
  ensureBuiltinSFXFile,
  exportBuiltinTemplate,
  exportVideoOverlay,
  resolvePlayableOverlayProxy
} from '@main/effects-export';
import {
  createCategory,
  ensureStandardMediaLibraryStructure,
  ingestExternalPaths,
  reconnectOfflineAssets,
  renameCategory,
  scanUnifiedMediaLibrary
} from '@main/media-library-fs';
import {
  AIService,
  BailianService,
  ContentInspectionError,
  MagpieService,
  NonFallbackGatewayError,
  WhisperDownloader,
  isWhisperNonSpeech,
  testConnections,
  type HttpTransport
} from '@main/ai-providers';
import { AnalysisRunner } from '@main/analysis-director';
import { StudioController } from '@main/studio-controller';

let hasFFmpeg = false;
try {
  hasFFmpeg = fs.existsSync(resolveBinaryPath('ffmpeg'));
} catch {
  hasFFmpeg = false;
}

let tempWorkRoot = '';
let SAMPLE_DRAMA = '';
let SAMPLE_ALPHA_OVERLAY = '';
let SAMPLE_PRE = '';
let SAMPLE_POST = '';

beforeAll(async () => {
  tempWorkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-vitest-'));
  process.env.DRAMACUT_STORAGE_ROOT = tempWorkRoot;

  if (hasFFmpeg) {
    const sampleDir = path.join(tempWorkRoot, 'samples');
    fs.mkdirSync(sampleDir, { recursive: true });
    SAMPLE_DRAMA = path.join(sampleDir, 'sample_drama.mp4');
    SAMPLE_ALPHA_OVERLAY = path.join(sampleDir, 'sample_alpha.mov');
    SAMPLE_PRE = path.join(sampleDir, 'sample_pre.mov');
    SAMPLE_POST = path.join(sampleDir, 'sample_post.mov');

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=360x640:rate=30:duration=8',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=8',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-ar',
      '48000',
      SAMPLE_DRAMA
    ]);

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red@0.5:s=201x201:r=30:d=2.2,format=rgba',
      '-c:v',
      'qtrle',
      SAMPLE_ALPHA_OVERLAY
    ]);

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=360x640:rate=30:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=520:sample_rate=48000:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-ar',
      '48000',
      SAMPLE_PRE
    ]);

    await runFFmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=360x640:rate=30:duration=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=660:sample_rate=48000:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-ac',
      '2',
      '-ar',
      '48000',
      SAMPLE_POST
    ]);
  }
}, 60000);

afterAll(() => {
  if (tempWorkRoot && fs.existsSync(tempWorkRoot)) {
    fs.rmSync(tempWorkRoot, { recursive: true, force: true });
  }
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('Core Domain & Algorithms (1:1 parity)', () => {
  it('parses episodes with exact rejection rules and suffix disambiguation', () => {
    expect(EpisodeParser.parse('The Double Life - EP01.mp4')).toBe(1);
    expect(EpisodeParser.parse('第 12 集 反转')).toBe(12);
    expect(EpisodeParser.parse('s02e08_cut')).toBe(8);
    expect(EpisodeParser.parse('drama 264')).toBeNull();
    expect(EpisodeParser.parse('drama 480')).toBeNull();
    expect(EpisodeParser.parse('clip 501')).toBeNull();
    expect(EpisodeParser.parse('clip 45')).toBe(45);

    expect(NarrativeRoleResolver.resolve('climax', '高潮', '反击', 95)).toBe('climax');
    expect(NarrativeRoleResolver.resolve('', '突发危机', '神秘电话响起', 80)).toBe('cliffhanger');

    const baseSource = (id: string, p: string): Source => ({
      id,
      path: p,
      hash: 'f1-100-abc',
      duration: 60,
      width: 720,
      height: 1280,
      tracks: [],
      audio: 0,
      episode: 1,
      forcedLanguage: '',
      segments: [],
      languages: ['en'],
      through: 60,
      proposed: null,
      visualThrough: 60,
      reviewed: [],
      highlights: null,
      error: null,
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    });

    const s1 = baseSource('1', '/tmp/英语版/EP01.mp4');
    const s2 = assignCoexistingDisplaySuffix([s1], baseSource('2', '/tmp/印尼版/EP01.mp4'));
    expect(s1.displaySuffix).toBe('· 英语版');
    expect(s2.displaySuffix).toBe('· 印尼版');
  });

  it('fast hashes files, matches on rename, and preserves Swift ReferenceDate serialization', () => {
    const f = path.join(tempWorkRoot, 'hash-sample.bin');
    fs.writeFileSync(f, Buffer.alloc(128 * 1024, 7));
    const h = computeFastHash(f);
    expect(h.startsWith('f1-131072-')).toBe(true);
    expect(matchesFileHash(f, h)).toBe(true);

    const moved = path.join(tempWorkRoot, 'hash-renamed.bin');
    fs.renameSync(f, moved);
    expect(matchesFileHash(moved, h)).toBe(true);

    const lib = createDefaultLibrary();
    saveLibraryToDisk(lib, tempWorkRoot);
    const reloaded = loadLibraryFromDisk(tempWorkRoot);
    expect(reloaded.library.projects.length).toBe(1);
    expect(encodeSwiftDate(decodeDateValue(700000000))).toBeCloseTo(700000000, 1);
  });

  it('snaps picks to dialogue and builds local 0-sec remix candidates', () => {
    const dlg = [
      { start: 2.0, end: 4.5, text: 'Wait!', translations: {} },
      { start: 4.6, end: 7.2, text: 'I am your CEO.', translations: {} },
      { start: 18.0, end: 22.0, text: 'Impossible!', translations: {} }
    ];
    const snapped = snapPicksToDialogue(
      [{ start: 2.8, end: 6.4, kind: '亮身份', reason: '亮明身份', score: 94, role: 'climax' }],
      dlg,
      0,
      60
    );
    expect(snapped[0].start).toBe(2.0);
    expect(snapped[0].end).toBe(7.2);

    const proj: Project = createDefaultProject('LocalRemixTest');
    proj.target = 30;
    proj.sources = [1, 2].map((ep) => ({
      id: `SRC-${ep}`,
      path: `/tmp/ep0${ep}.mp4`,
      hash: `f1-100-${ep}`,
      duration: 90,
      width: 720,
      height: 1280,
      tracks: [{ index: 0, name: 'eng', isDefault: true }],
      audio: 0,
      episode: ep,
      forcedLanguage: '',
      segments: dlg,
      languages: ['en'],
      through: 90,
      proposed: null,
      visualThrough: 90,
      reviewed: [],
      highlights: [
        {
          id: `C-${ep}-1`,
          source: `SRC-${ep}`,
          pick: { start: 1, end: 11, kind: '钩子', reason: '开场冲突', score: 92, role: 'hook' }
        },
        {
          id: `C-${ep}-2`,
          source: `SRC-${ep}`,
          pick: { start: 25, end: 39, kind: '爽点', reason: '当众打脸', score: 96, role: 'climax' }
        },
        {
          id: `C-${ep}-3`,
          source: `SRC-${ep}`,
          pick: { start: 60, end: 72, kind: '悬念', reason: '真相逼近', score: 90, role: 'cliffhanger' }
        }
      ],
      error: null,
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    }));

    const crossCands = buildMontageCandidates(proj, 1, null);
    expect(crossCands.length).toBe(4);
    expect(crossCands[0].clips.length).toBeGreaterThanOrEqual(2);
    expect(projectDuration(crossCands[0].clips)).toBeGreaterThan(10);

    proj.candidateScope = '单集独立';
    const singleEpCands = buildMontageCandidates(proj, 2, null);
    expect(singleEpCands.length).toBe(2);
    expect(singleEpCands.every((c) => c.title.includes('第') && c.title.includes('集'))).toBe(true);
  });

  it('generates exhaustive and balanced random stitch combinations', () => {
    const makeVideoItem = (id: string, name: string, dur: number) => ({
      id,
      name,
      sourceBadge: '本地',
      payload: { kind: 'videoFile' as const, path: `/tmp/${id}.mp4`, width: 720, height: 1280, rawDuration: dur },
      trimStart: 0,
      trimEnd: dur,
      muted: false,
      enabled: true
    });

    const slots: StitchSlot[] = [
      { id: 'S1', name: '前贴', items: [makeVideoItem('a1', '口播1', 4), makeVideoItem('a2', '口播2', 5)] },
      { id: 'S2', name: '高光', items: [makeVideoItem('b1', '打脸', 20), makeVideoItem('b2', '反转', 22), makeVideoItem('b3', '高潮', 18)] },
      { id: 'S3', name: '后贴', items: [makeVideoItem('c1', '引导1', 5)] }
    ];

    const all = StitchCombiner.generate({ slots, mode: '全量穷举生成', randomCount: 10 });
    expect(all.length).toBe(6);

    const balanced = StitchCombiner.generate({ slots, mode: '随机均衡抽取', randomCount: 4 });
    expect(balanced.length).toBe(4);
    const bUsed = new Set(balanced.map((combo) => combo.segments[1].item.id));
    expect(bUsed.size).toBe(3);

    const filename = StitchFilenameHelper.outputFileName(
      balanced[0],
      'TestDrama',
      '溯源全名'
    );
    expect(filename.endsWith('.mp4')).toBe(true);
    expect(filename).not.toContain('TestDrama');

    const filenameWithProj = StitchFilenameHelper.outputFileName(
      balanced[0],
      'TestDrama',
      '溯源全名',
      { includeProjectName: true }
    );
    expect(filenameWithProj.endsWith('.mp4')).toBe(true);
    expect(filenameWithProj).toContain('TestDrama');
  });

  it('schedules effects events, formats all 8 region currencies, pairs batch overlays, and synthesizes 48kHz SFX + RGBA frames', () => {
    for (const preset of EFFECTS_REGION_PRESETS) {
      const cfg = adaptConfigToRegion(defaultEffectsTemplateConfig(), preset, true);
      const formatted = formatEffectsCurrency(cfg, 1234.5);
      expect(formatted).toContain(REGION_PRESET_SPECS[preset].currencySymbol);

      const events = EffectsScheduleEngine.generateEvents(24, cfg);
      expect(events.length).toBeGreaterThanOrEqual(2);
      expect(events[0].balanceAfter).toBeGreaterThan(events[0].balanceBefore);
    }

    const baseItems: EffectsVideoItem[] = ['B1', 'B2'].map((id) => ({
      id,
      name: id,
      path: `/tmp/${id}.mp4`,
      width: 720,
      height: 1280,
      duration: 15,
      sourceBadge: '本地',
      selectedForBatch: true
    }));
    const overlayItems: EffectsOverlayVideoItem[] = ['O1', 'O2', 'O3'].map((id) => ({
      id,
      name: id,
      path: `/tmp/${id}.mov`,
      width: 720,
      height: 1280,
      duration: 5,
      hasAlpha: true,
      codecName: 'qtrle',
      sourceBadge: '本地',
      selectedForBatch: true,
      trimStart: 0,
      trimEnd: 5
    }));

    const randA = EffectsBatchPairPlanner.pair({
      baseItems,
      overlayItems,
      strategy: '随机一对一配对',
      seed: 12345n
    });
    const randB = EffectsBatchPairPlanner.pair({
      baseItems,
      overlayItems,
      strategy: '随机一对一配对',
      seed: 12345n
    });
    expect(randA.map((p) => p.overlay.id)).toEqual(randB.map((p) => p.overlay.id));
    expect(
      EffectsBatchPairPlanner.pair({ baseItems, overlayItems, strategy: '多乘多交叉裂变' }).length
    ).toBe(6);

    const encodedURL = toMediaURL('/tmp/test.mp4');
    expect(toMediaURL(encodedURL)).toBe(encodedURL);
    expect(typeof parseSeedToBigInt('dramacut-42')).toBe('bigint');
    expect(parseSeedToBigInt('dramacut-42')).toBe(parseSeedToBigInt('dramacut-42'));

    for (const pack of EFFECTS_SOUND_PACKS) {
      for (const slot of EFFECTS_SFX_SLOTS) {
        const samples = synthesizeBuiltinSFX(pack, slot);
        expect(samples.length).toBeGreaterThan(EFFECTS_SFX_SAMPLE_RATE * 0.15);
        const wavPath = ensureBuiltinSFXFile(pack, slot, path.join(tempWorkRoot, 'sfx'));
        expect(fs.existsSync(wavPath)).toBe(true);
      }
    }

    const cfg = defaultEffectsTemplateConfig();
    const events = EffectsScheduleEngine.generateEvents(10, cfg);
    const rgba = renderEffectsOverlaySoftwareRGBA(360, 640, 1.0, cfg, events);
    expect(rgba.length).toBe(360 * 640 * 4);
    let nonZeroAlpha = 0;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] > 0) nonZeroAlpha++;
    }
    expect(nonZeroAlpha).toBeGreaterThan(2000);
  });
});

describe('AI Providers & Whisper Offline Protocol Tests', () => {
  it('handles Groq multipart upload, Magpie responses/chat fallback, Bailian OSS polling, HF->hf-mirror download, ContentInspectionError split, translation & director', async () => {
    // 1. Groq
    const groqHttp = new AIService(async (url, init) => {
      expect(url).toContain('/audio/transcriptions');
      expect(init?.headers && (init.headers as Record<string, string>).Authorization).toBe('Bearer gsk-test');
      return jsonResponse({
        language: 'en',
        segments: [{ start: 0.2, end: 3.0, text: 'You fired me?', no_speech_prob: 0.05 }]
      });
    });
    const groqRes = await groqHttp.transcribeGroq({
      audio: Buffer.from('FAKE_FLAC'),
      language: 'en',
      key: 'gsk-test',
      model: 'whisper-large-v3-turbo'
    });
    expect(groqRes.segments[0].text).toBe('You fired me?');

    // 2. Magpie Responses with parameter-strip fallback on 400
    let magpieCalls = 0;
    const magpieHttp = new AIService(async (_url, init) => {
      magpieCalls++;
      const payload = JSON.parse(String(init?.body ?? '{}'));
      if (magpieCalls === 1) {
        expect(payload.reasoning).toBeDefined();
        return jsonResponse({ error: { message: 'Unsupported parameter: reasoning' } }, 400);
      }
      expect(payload.reasoning).toBeUndefined();
      return jsonResponse({
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  picks: [{ start: 1, end: 5, kind: '强钩子', reason: '开场反转', score: 91, role: 'hook' }]
                })
              }
            ]
          }
        ],
        usage: { input_tokens: 120, output_tokens: 45 }
      });
    });
    const magpie = new MagpieService(magpieHttp, {
      baseURL: 'https://magpie.example/v1',
      model: 'gpt-5.4-mini',
      mode: 'responses'
    }, 'mp-key');
    const jRes = await magpie.judge('pick highlights', [{ second: 2, data: Buffer.from('jpg') }]);
    expect(magpieCalls).toBe(2);
    expect(jRes.picks[0].role).toBe('hook');

    // 2b. Magpie unknown model 404 preserves full provider/model guidance + testConnections flags mismatch
    expect(defaultVoiceSettings().magpie.model).toBe('');
    const unknownMsg =
      'magpie knows no model "gpt-5.4-mini"; did you mean group/auto-gpt-6-1-sol, auto/deepseek-v4.1-flash, workbuddy/deepseek-v4.1-flash? Name a model as provider/model';
    const magpie404Http = new AIService(async (url) => {
      if (url.endsWith('/models')) {
        return jsonResponse({
          data: [
            { id: 'group/auto-gpt-6-1-sol' },
            { id: 'auto/deepseek-v4.1-flash' },
            { id: 'workbuddy/deepseek-v4.1-flash' }
          ]
        });
      }
      if (url.includes('api.groq.com')) {
        return jsonResponse({ data: [{ id: 'whisper-large-v3-turbo' }] });
      }
      return jsonResponse({ error: { message: unknownMsg } }, 404);
    });
    const magpieBad = new MagpieService(
      magpie404Http,
      { baseURL: 'http://127.0.0.1:3425/v1', model: 'gpt-5.4-mini', mode: 'responses' },
      ''
    );
    await expect(magpieBad.completeTextJSON('sys', 'usr')).rejects.toThrow(NonFallbackGatewayError);
    await expect(magpieBad.completeTextJSON('sys', 'usr')).rejects.toThrow('Name a model as provider/model');
    await expect(magpieBad.completeTextJSON('sys', 'usr')).rejects.toThrow('拉取模型');

    const badConn = await testConnections({
      settings: {
        ...defaultVoiceSettings(),
        vision: 'Magpie',
        magpie: { baseURL: 'http://127.0.0.1:3425/v1', model: 'gpt-5.4-mini', mode: 'responses' }
      },
      groqKey: 'gsk-ok',
      bailianKey: '',
      openAIKey: '',
      magpieKey: '',
      service: magpie404Http
    });
    expect(badConn.visionOK).toBe(false);
    expect(badConn.visionMessage).toContain('不存在模型「gpt-5.4-mini」');
    expect(badConn.visionMessage).toContain('group/auto-gpt-6-1-sol');

    const goodConn = await testConnections({
      settings: {
        ...defaultVoiceSettings(),
        vision: 'Magpie',
        magpie: { baseURL: 'http://127.0.0.1:3425/v1', model: 'group/auto-gpt-6-1-sol', mode: 'responses' }
      },
      groqKey: 'gsk-ok',
      bailianKey: '',
      openAIKey: '',
      magpieKey: '',
      service: magpie404Http
    });
    expect(goodConn.visionOK).toBe(true);
    expect(goodConn.visionMessage).toContain('已匹配模型「group/auto-gpt-6-1-sol」');

    // 3. Bailian OSS upload + polling
    let bailianPoll = 0;
    const bailianHttp = new AIService(async (url) => {
      if (url.includes('/uploads')) {
        return jsonResponse({
          data: {
            upload_host: 'https://dashscope-test.oss-cn-beijing.aliyuncs.com',
            upload_dir: 'uploads/123',
            oss_access_key_id: 'ak',
            policy: 'pol',
            signature: 'sig',
            x_oss_object_acl: 'private',
            x_oss_forbid_overwrite: 'true'
          }
        });
      }
      if (url.includes('dashscope-test.oss-')) {
        return new Response(null, { status: 204 });
      }
      if (url.includes('/services/audio/asr/transcription')) {
        return jsonResponse({ output: { task_id: 'TASK-999' } });
      }
      if (url.includes('/tasks/TASK-999')) {
        bailianPoll++;
        if (bailianPoll === 1) return jsonResponse({ output: { task_status: 'RUNNING' } });
        return jsonResponse({
          output: {
            task_status: 'SUCCEEDED',
            result: { transcription_url: 'https://dashscope-result.oss-cn-beijing.aliyuncs.com/res.json' }
          }
        });
      }
      return jsonResponse({
        transcripts: [{ sentences: [{ begin_time: 1000, end_time: 4000, text: '我是总裁' }] }]
      });
    });
    const bailian = new BailianService(
      bailianHttp,
      { region: 'cn-beijing', id: 'llm-default', visualModel: 'qwen3.5-plus', asrModel: 'qwen3-asr-flash-filetrans' },
      'sk-bailian'
    );
    const taskId = await bailian.submitASR(Buffer.from('FLAC'), 'zh');
    expect(taskId).toBe('TASK-999');
    expect(await bailian.pollASRResult(taskId)).toBeNull();
    const asrDone = await bailian.pollASRResult(taskId);
    expect(asrDone?.segments[0].text).toBe('我是总裁');

    // 4. WhisperDownloader HF -> hf-mirror fallback + non-speech filter
    expect(isWhisperNonSpeech('[Music]')).toBe(true);
    expect(isWhisperNonSpeech('You will regret this.')).toBe(false);
    const dl = new WhisperDownloader(async (url) => {
      if (url.includes('huggingface.co')) {
        return new Response('blocked', { status: 503 });
      }
      const fakeBin = Buffer.from([0x67, 0x67, 0x6d, 0x6c, ...new Array(1024).fill(1)]);
      return new Response(fakeBin, {
        status: 200,
        headers: { 'content-length': String(fakeBin.length) }
      });
    });
    // Patch minimum size verification won't fail? Note verifyWhisperModelFile checks >= 10MB!
    // Wait: let's verify hf-mirror attempt & cleanup without needing 10MB download if verify checks 10MB,
    // OR provide >= 10MB buffer cleanly in RAM (only 10.5MB) so full downloader path executes 100%!
    const largeFakeBin = Buffer.alloc(10_500_000, 0x55);
    largeFakeBin.write('lmgg', 0); // GGML magic reverse / uint32 0x67676d6c LE = 'lmgg' -> 'l','m','g','g' or let's write exact uint32
    largeFakeBin.writeUInt32LE(0x67676d6c, 0);
    const dlFull = new WhisperDownloader(async (url) => {
      if (url.includes('huggingface.co')) return new Response('timeout', { status: 502 });
      return new Response(largeFakeBin, {
        status: 200,
        headers: { 'content-length': String(largeFakeBin.length) }
      });
    });
    const seenSources: string[] = [];
    const modelOut = await dlFull.download({
      model: 'ggml-base.bin',
      folder: path.join(tempWorkRoot, 'whisper'),
      onProgress: (_w, _e, src) => seenSources.push(src)
    });
    expect(seenSources).toContain('国内镜像 hf-mirror');
    expect(fs.existsSync(modelOut)).toBe(true);

    // 5. AnalysisRunner translation + AI montage director + ContentInspectionError check
    const runnerHttp = new AIService(async (url, init) => {
      const txt = String(init?.body ?? '');
      if (url.includes('models')) return jsonResponse({ data: [{ id: 'gpt-5.4-mini' }] });
      if (txt.includes('INSPECT_TRIGGER')) {
        return jsonResponse({ error: { code: 'data_inspection_failed', message: 'inappropriate content' } }, 400);
      }
      if (txt.includes('待翻译台词')) {
        return jsonResponse({
          status: 'completed',
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: JSON.stringify({ items: [{ i: 0, t: '你炒我鱿鱼？' }] }) }]
            }
          ],
          usage: { input_tokens: 40, output_tokens: 15 }
        });
      }
      return jsonResponse({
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
                      title: 'AI爆款首推版',
                      subtitle: '强钩子开场 + 爆发打脸',
                      badge: 'AI推荐',
                      keys: ['E1-0', 'E1-1']
                    }
                  ]
                })
              }
            ]
          }
        ],
        usage: { input_tokens: 90, output_tokens: 50 }
      });
    });

    await expect(
      runnerHttp.judgeOpenAI({
        prompt: 'INSPECT_TRIGGER',
        frames: [{ second: 1, data: Buffer.from('x') }],
        key: 'sk',
        openAI: { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' }
      })
    ).rejects.toThrow(ContentInspectionError);

    const runner = new AnalysisRunner({ service: runnerHttp });
    const srcForTrans: Source = {
      id: 'T1',
      path: '/tmp/ep1.mp4',
      hash: 'h1',
      duration: 40,
      width: 720,
      height: 1280,
      tracks: [],
      audio: 0,
      episode: 1,
      forcedLanguage: '',
      segments: [{ start: 1, end: 3.5, text: 'You fired me?', translations: {} }],
      languages: ['en'],
      through: 40,
      proposed: null,
      visualThrough: 40,
      reviewed: [],
      highlights: [
        { id: 'H1', source: 'T1', pick: { start: 1, end: 6, kind: '钩子', reason: 'r1', score: 90, role: 'hook' } },
        { id: 'H2', source: 'T1', pick: { start: 10, end: 22, kind: '高潮', reason: 'r2', score: 95, role: 'climax' } }
      ],
      error: null,
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    };
    const trOut = await runner.translateSegments({
      original: srcForTrans,
      targetCode: 'zh',
      targetLabel: '中文',
      gptKey: 'sk',
      save: () => undefined,
      allow: async () => undefined
    });
    expect(trOut.source.segments[0].translations.zh).toBe('你炒我鱿鱼？');

    const proj = createDefaultProject('DirectorTest');
    proj.sources = [srcForTrans];
    const dirRes = await runner.directMontage({
      project: proj,
      gptKey: 'sk',
      allow: async () => undefined
    });
    expect(dirRes.candidates.length).toBe(2);
    expect(dirRes.candidates[0].title).toBe('AI爆款首推版');
    expect(dirRes.candidates[0].clips.length).toBe(2);
  });
});

describe('Unified Media Library & Offline Asset Reconnection', () => {
  it('initializes standard structure, creates/renames categories, ingests files, and relinks moved assets by hash', async () => {
    const mlRoot = path.join(tempWorkRoot, 'UnifiedLib');
    ensureStandardMediaLibraryStructure(mlRoot);
    const snap1 = scanUnifiedMediaLibrary(mlRoot);
    expect(snap1.rootExists).toBe(true);
    for (const cat of DEFAULT_EFFECTS_CATEGORIES) {
      expect(snap1.effects.folders.some((f) => f.title === cat)).toBe(true);
    }

    const createdRelPath = createCategory(mlRoot, 'effects', '测试分类', '');
    expect(createdRelPath).toBe('测试分类');

    const { renamedRelPath } = renameCategory(mlRoot, 'effects', createdRelPath, '新金币雨');
    expect(renamedRelPath).toBe('新金币雨');

    const fakeVideo = path.join(tempWorkRoot, 'raw_ep01.mp4');
    fs.writeFileSync(fakeVideo, Buffer.alloc(64 * 1024, 9));
    const expectedHash = computeFastHash(fakeVideo);

    const ing = ingestExternalPaths({
      sourcePaths: [fakeVideo],
      rootPath: mlRoot,
      section: 'drama',
      targetRelPath: '测试剧集',
      operation: '移动（省空间）'
    });
    expect(ing.importedCount).toBe(1);
    expect(fs.existsSync(fakeVideo)).toBe(false);

    const lib = createDefaultLibrary();
    lib.projects[0].sources.push({
      id: 'S-OFF',
      path: fakeVideo,
      hash: expectedHash,
      duration: 10,
      width: 720,
      height: 1280,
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
      error: '原片文件离线',
      voiceCost: 0,
      bailianTask: null,
      aiCost: 0,
      inputTokens: 0,
      outputTokens: 0,
      analysisRevision: 1,
      displaySuffix: ''
    });

    const relinked = await reconnectOfflineAssets(lib, [mlRoot]);
    expect(relinked).toBe(true);
    expect(fs.existsSync(lib.projects[0].sources[0].path)).toBe(true);
    expect(lib.projects[0].sources[0].error).toBeNull();
  });

  it('switches StudioController mediaLibraryFolderPath, persists preferences, and updates mediaLibrarySnapshot', () => {
    const ctrlStorage = path.join(tempWorkRoot, 'ctrl-storage');
    const initialRoot = path.join(tempWorkRoot, 'MediaRootA');
    const nextRoot = path.join(tempWorkRoot, 'MediaRootB');
    fs.mkdirSync(initialRoot, { recursive: true });
    fs.mkdirSync(path.join(nextRoot, '剧情素材'), { recursive: true });
    fs.mkdirSync(path.join(nextRoot, '特效素材'), { recursive: true });
    fs.writeFileSync(path.join(nextRoot, '剧情素材', 'new_ep01.mp4'), Buffer.alloc(1024, 1));
    fs.writeFileSync(path.join(nextRoot, '特效素材', 'new_fx.mp4'), Buffer.alloc(1024, 2));

    savePreferences(
      {
        voiceSettings: defaultVoiceSettings(),
        displaySettings: {
          ...defaultDisplaySettings(),
          exportFolderPath: path.join(tempWorkRoot, 'Exports'),
          mediaLibraryFolderPath: initialRoot
        },
        mediaImportOperation: '复制（保留原件）'
      },
      ctrlStorage
    );

    const emitted: string[] = [];
    const ctrl = new StudioController({
      storageRoot: ctrlStorage,
      onStateChanged: (snap) => {
        emitted.push(snap.mediaLibrarySnapshot.rootPath);
      }
    });

    try {
      const expectedInitial = normalizeMediaLibraryRoot(initialRoot);
      const expectedNext = normalizeMediaLibraryRoot(nextRoot);
      expect(ctrl.getSnapshot().mediaLibrarySnapshot.rootPath).toBe(expectedInitial);
      expect(ctrl.getSnapshot().mediaLibrarySnapshot.drama.files.length).toBe(0);

      const updated = ctrl.updateDisplaySettings({
        ...ctrl.displaySettings,
        mediaLibraryFolderPath: nextRoot
      });

      expect(updated.displaySettings.mediaLibraryFolderPath).toBe(expectedNext);
      expect(updated.mediaLibrarySnapshot.rootPath).toBe(expectedNext);
      expect(updated.mediaLibrarySnapshot.rootExists).toBe(true);
      expect(updated.mediaLibrarySnapshot.drama.files.some((f) => f.fileName === 'new_ep01.mp4')).toBe(
        true
      );
      expect(updated.mediaLibrarySnapshot.effects.files.some((f) => f.fileName === 'new_fx.mp4')).toBe(
        true
      );
      expect(fs.existsSync(path.join(expectedNext, '特效素材', '金币雨'))).toBe(true);
      expect(emitted[emitted.length - 1]).toBe(expectedNext);

      const persisted = loadPreferences(ctrlStorage);
      expect(persisted.displaySettings.mediaLibraryFolderPath).toBe(expectedNext);

      // Re-saving displaySettings (e.g. clicking 保存并应用) preserves the updated directory
      const resaved = ctrl.updateDisplaySettings({
        ...updated.displaySettings,
        appearance: '白天模式'
      });
      expect(resaved.displaySettings.mediaLibraryFolderPath).toBe(expectedNext);
      expect(resaved.mediaLibrarySnapshot.rootPath).toBe(expectedNext);
      expect(loadPreferences(ctrlStorage).displaySettings.mediaLibraryFolderPath).toBe(expectedNext);
    } finally {
      ctrl.dispose();
    }
  });
});

describe('Montage Source Removal & Undo/Redo', () => {
  it('supports single/batch source removal, timeline cleanup, lossless undo/redo, and keeps local files intact', () => {
    const ctrlStorage = path.join(tempWorkRoot, 'ctrl-remove-sources');
    const diskVideoA = path.join(tempWorkRoot, 'ep01_keep_on_disk.mp4');
    const diskVideoB = path.join(tempWorkRoot, 'ep02_keep_on_disk.mp4');
    const diskVideoC = path.join(tempWorkRoot, 'ep03_keep_on_disk.mp4');
    fs.writeFileSync(diskVideoA, Buffer.alloc(1024, 1));
    fs.writeFileSync(diskVideoB, Buffer.alloc(1024, 2));
    fs.writeFileSync(diskVideoC, Buffer.alloc(1024, 3));

    const ctrl = new StudioController({ storageRoot: ctrlStorage });
    try {
      const makeSrc = (id: string, ep: number, filePath: string, analyzed: boolean): Source => ({
        id,
        path: filePath,
        hash: `hash-${id}`,
        duration: 90,
        width: 720,
        height: 1280,
        tracks: [],
        audio: 0,
        episode: ep,
        forcedLanguage: '',
        segments: analyzed
          ? [{ start: 1, end: 4, text: `Episode ${ep} line`, translations: { zh: `第${ep}集台词` } }]
          : [],
        languages: analyzed ? ['en'] : [],
        through: analyzed ? 90 : 0,
        proposed: null,
        visualThrough: analyzed ? 90 : 0,
        reviewed: [],
        highlights: analyzed
          ? [
              {
                id: `HL-${id}`,
                source: id,
                audio: 0,
                pick: {
                  start: 5,
                  end: 15,
                  kind: '高光',
                  reason: `EP${ep} 名场面`,
                  score: 92,
                  role: 'climax'
                }
              }
            ]
          : null,
        error: null,
        voiceCost: analyzed ? 0.01 : 0,
        bailianTask: null,
        aiCost: analyzed ? 0.02 : 0,
        inputTokens: analyzed ? 500 : 0,
        outputTokens: analyzed ? 100 : 0,
        analysisRevision: 1,
        displaySuffix: ''
      });

      const s1 = makeSrc('SRC-1', 1, diskVideoA, false);
      const s2 = makeSrc('SRC-2', 2, diskVideoB, true);
      const s3 = makeSrc('SRC-3', 3, diskVideoC, true);
      ctrl.project.sources = [s1, s2, s3];
      ctrl.project.clips = [
        {
          id: 'CLIP-2',
          source: 'SRC-2',
          audio: 0,
          pick: { start: 5, end: 15, kind: '高光', reason: 'EP2 名场面', score: 92, role: 'climax' }
        },
        {
          id: 'CLIP-3',
          source: 'SRC-3',
          audio: 0,
          pick: { start: 5, end: 15, kind: '高光', reason: 'EP3 名场面', score: 90, role: 'hook' }
        }
      ];
      ctrl.project.montageCandidates = [
        {
          id: 'CAND-ONLY-2',
          title: '仅第2集',
          subtitle: '测试方案',
          badge: '顺剪',
          style: '顺剪',
          clips: [structuredClone(ctrl.project.clips[0])],
          score: 90,
          createdAt: Date.now()
        },
        {
          id: 'CAND-2-3',
          title: '2+3集',
          subtitle: '测试方案',
          badge: '混剪',
          style: '混剪',
          clips: structuredClone(ctrl.project.clips),
          score: 94,
          createdAt: Date.now()
        }
      ];
      ctrl.project.activeCandidateID = 'CAND-ONLY-2';
      ctrl.project.lastCandidateSourceIDs = ['SRC-2', 'SRC-3'];

      // 1. Single removal of an unreferenced blank source still records undo and status message
      const afterSingle = ctrl.removeSource('SRC-1');
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-2', 'SRC-3']);
      expect(afterSingle.canUndo).toBe(true);
      expect(afterSingle.message).toContain('撤销');
      expect(fs.existsSync(diskVideoA)).toBe(true);

      // Undo restores SRC-1 at original index 0
      const afterUndoSingle = ctrl.undoTimeline();
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-1', 'SRC-2', 'SRC-3']);
      expect(afterUndoSingle.canRedo).toBe(true);

      // Redo re-removes SRC-1
      ctrl.redoTimeline();
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-2', 'SRC-3']);

      // Restore SRC-1 before batch test
      ctrl.undoTimeline();
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-1', 'SRC-2', 'SRC-3']);

      // 2. Batch remove SRC-1 and SRC-2 (analyzed + referenced in timeline/candidates)
      const afterBatch = ctrl.removeSources(['SRC-1', 'SRC-2']);
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-3']);
      expect(ctrl.project.clips.map((c) => c.id)).toEqual(['CLIP-3']);
      expect(ctrl.project.montageCandidates.map((c) => c.id)).toEqual(['CAND-2-3']);
      expect(ctrl.project.montageCandidates[0].clips.map((c) => c.id)).toEqual(['CLIP-3']);
      expect(ctrl.project.activeCandidateID).toBe('CAND-2-3');
      expect(ctrl.project.lastCandidateSourceIDs).toEqual(['SRC-3']);
      expect(afterBatch.canUndo).toBe(true);
      expect(afterBatch.message).toContain('2 集');
      // Never delete files on disk
      expect(fs.existsSync(diskVideoA)).toBe(true);
      expect(fs.existsSync(diskVideoB)).toBe(true);

      // 3. Even if another episode is added later, undo preserves it and restores SRC-1 & SRC-2 with full analysis
      const s4 = makeSrc('SRC-4', 4, diskVideoC, false);
      ctrl.project.sources.push(s4);
      const afterUndoBatch = ctrl.undoTimeline();
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-1', 'SRC-2', 'SRC-3', 'SRC-4']);
      const restoredS2 = ctrl.project.sources.find((s) => s.id === 'SRC-2')!;
      expect(restoredS2.segments.length).toBe(1);
      expect(restoredS2.highlights?.length).toBe(1);
      expect(restoredS2.visualThrough).toBe(90);
      expect(ctrl.project.clips.map((c) => c.id)).toEqual(['CLIP-2', 'CLIP-3']);
      expect(ctrl.project.montageCandidates.map((c) => c.id)).toEqual(['CAND-ONLY-2', 'CAND-2-3']);
      expect(ctrl.project.activeCandidateID).toBe('CAND-ONLY-2');
      expect(afterUndoBatch.canRedo).toBe(true);

      // 4. Redo re-removes SRC-1 & SRC-2 without touching newly added SRC-4
      ctrl.redoTimeline();
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-3', 'SRC-4']);
      expect(ctrl.project.clips.map((c) => c.id)).toEqual(['CLIP-3']);

      // 5. Blocks removal while AI analysis task is active on current project
      ctrl.taskQueue.push({
        id: 'JOB-ANALYZE',
        projectID: ctrl.project.id,
        projectName: ctrl.project.name,
        title: 'AI 分析',
        payload: {
          kind: 'analyze',
          sourceIDs: ['SRC-3'],
          candidateSourceIDs: ['SRC-3'],
          includeAnalyzed: false,
          keepTranscript: true
        }
      });
      const blocked = ctrl.removeSources(['SRC-3']);
      expect(ctrl.project.sources.map((s) => s.id)).toEqual(['SRC-3', 'SRC-4']);
      expect(blocked.issue).toContain('AI 任务');
    } finally {
      ctrl.dispose();
    }
  });
});

describe('Stitch Workbench Trim & Undo/Redo', () => {
  it('undoes and redoes stitch item trim (clearing 已裁剪 flag and syncing combinations) independently from montage undo', () => {
    const ctrlStorage = path.join(tempWorkRoot, 'ctrl-stitch-undo');
    const ctrl = new StudioController({ storageRoot: ctrlStorage });
    try {
      const slotA = ctrl.project.stitch.slots[0];
      const slotB = ctrl.project.stitch.slots[1];
      const slotC = ctrl.project.stitch.slots[2];
      expect(slotA).toBeDefined();
      expect(slotB).toBeDefined();
      expect(slotC).toBeDefined();

      // Seed one video item in each slot (slotA has non-integer rawDuration 15.37s)
      slotA.items.push({
        id: 'STITCH-ITEM-A',
        name: '口播片段A',
        sourceBadge: '本地素材',
        payload: {
          kind: 'videoFile',
          path: '/tmp/a.mp4',
          width: 720,
          height: 1280,
          rawDuration: 15.37,
          audioTrack: 0
        },
        trimStart: 0,
        trimEnd: 15.37,
        muted: false,
        enabled: true
      });
      slotB.items.push({
        id: 'STITCH-ITEM-B',
        name: '剧情片段B',
        sourceBadge: '本地素材',
        payload: {
          kind: 'videoFile',
          path: '/tmp/b.mp4',
          width: 720,
          height: 1280,
          rawDuration: 10,
          audioTrack: 0
        },
        trimStart: 0,
        trimEnd: 10,
        muted: false,
        enabled: true
      });
      slotC.items.push({
        id: 'STITCH-ITEM-C',
        name: '结尾引导C',
        sourceBadge: '本地素材',
        payload: {
          kind: 'videoFile',
          path: '/tmp/c.mp4',
          width: 720,
          height: 1280,
          rawDuration: 5,
          audioTrack: 0
        },
        trimStart: 0,
        trimEnd: 5,
        muted: false,
        enabled: true
      });
      ctrl.project.stitch.combinations = StitchCombiner.generate({
        slots: ctrl.project.stitch.slots,
        mode: '全量穷举生成',
        randomCount: 10
      });

      // Also create a montage edit so montage undo stack is non-empty
      ctrl.setTimelineClips(
        [
          {
            id: 'M-CLIP-1',
            source: 'SRC-X',
            audio: 0,
            pick: { start: 0, end: 8, kind: '高光', reason: '测试', score: 90, role: 'hook' }
          }
        ],
        '测试混剪编辑'
      );
      expect(ctrl.getSnapshot().canUndo).toBe(true);
      expect(ctrl.getSnapshot().canUndoStitch).toBe(false);

      // 1. Trim slotA item from 0..15.37 down to 2.0..8.5 (6.5s)
      const afterTrim1 = ctrl.updateStitchItemTrim(slotA.id, 'STITCH-ITEM-A', 2.0, 8.5);
      expect(afterTrim1.canUndoStitch).toBe(true);
      expect(afterTrim1.canRedoStitch).toBe(false);
      expect(afterTrim1.message).toContain('已裁剪');
      expect(afterTrim1.message).toContain('撤销');

      const trimmedItem1 = ctrl.project.stitch.slots[0].items[0];
      const eff1 = stitchItemEffectiveRange(trimmedItem1);
      expect(eff1.isTrimmed).toBe(true);
      expect(eff1.duration).toBeCloseTo(6.5, 2);
      expect(combinationTotalDuration(ctrl.project.stitch.combinations[0])).toBeCloseTo(21.5, 2);

      // 2. No-op trim with identical values must NOT push a duplicate undo step
      const afterNoop = ctrl.updateStitchItemTrim(slotA.id, 'STITCH-ITEM-A', 2.0, 8.5);
      expect(afterNoop.canUndoStitch).toBe(true);

      // 3. Second trim: narrow further to 3.0..6.0 (3.0s)
      ctrl.updateStitchItemTrim(slotA.id, 'STITCH-ITEM-A', 3.0, 6.0);
      expect(stitchItemEffectiveRange(ctrl.project.stitch.slots[0].items[0]).duration).toBeCloseTo(3.0, 2);
      expect(combinationTotalDuration(ctrl.project.stitch.combinations[0])).toBeCloseTo(18.0, 2);

      // 4. First undoStitch reverts to first trim (2.0..8.5)
      const afterUndo1 = ctrl.undoStitch();
      const itemAfterUndo1 = ctrl.project.stitch.slots[0].items[0];
      expect(stitchItemEffectiveRange(itemAfterUndo1).isTrimmed).toBe(true);
      expect(itemAfterUndo1.trimStart).toBeCloseTo(2.0, 2);
      expect(itemAfterUndo1.trimEnd).toBeCloseTo(8.5, 2);
      expect(combinationTotalDuration(ctrl.project.stitch.combinations[0])).toBeCloseTo(21.5, 2);
      expect(afterUndo1.canUndoStitch).toBe(true);
      expect(afterUndo1.canRedoStitch).toBe(true);
      expect(afterUndo1.message).toContain('已撤销拼接台');

      // 5. Second undoStitch reverts all the way back to original untrimmed 0..15.37 (isTrimmed = false!)
      const afterUndo2 = ctrl.undoStitch();
      const itemAfterUndo2 = ctrl.project.stitch.slots[0].items[0];
      const effRestored = stitchItemEffectiveRange(itemAfterUndo2);
      expect(effRestored.isTrimmed).toBe(false);
      expect(itemAfterUndo2.trimStart).toBe(0);
      expect(itemAfterUndo2.trimEnd).toBeCloseTo(15.37, 2);
      expect(combinationTotalDuration(ctrl.project.stitch.combinations[0])).toBeCloseTo(30.37, 2);
      expect(afterUndo2.canUndoStitch).toBe(false);
      expect(afterUndo2.canRedoStitch).toBe(true);

      // Montage timeline was completely unaffected even if undoStitch is invoked again when empty
      ctrl.undoStitch();
      expect(ctrl.project.clips.map((c) => c.id)).toEqual(['M-CLIP-1']);
      expect(ctrl.getSnapshot().canUndo).toBe(true);

      // Disk persistence reflects the undone untrimmed state
      const reloaded = loadLibraryFromDisk(ctrlStorage);
      const persistedItem = reloaded.library.projects[0].stitch.slots[0].items[0];
      expect(stitchItemEffectiveRange(persistedItem).isTrimmed).toBe(false);
      expect(persistedItem.trimEnd).toBeCloseTo(15.37, 2);

      // 6. redoStitch re-applies trim cleanly and syncs combinations
      const afterRedo1 = ctrl.redoStitch();
      const itemAfterRedo1 = ctrl.project.stitch.slots[0].items[0];
      expect(stitchItemEffectiveRange(itemAfterRedo1).isTrimmed).toBe(true);
      expect(itemAfterRedo1.trimStart).toBeCloseTo(2.0, 2);
      expect(itemAfterRedo1.trimEnd).toBeCloseTo(8.5, 2);
      expect(combinationTotalDuration(ctrl.project.stitch.combinations[0])).toBeCloseTo(21.5, 2);
      expect(afterRedo1.canUndoStitch).toBe(true);
      expect(afterRedo1.canRedoStitch).toBe(true);

      // 7. Restoring full length directly clears isTrimmed and is also undoable
      const afterRestoreFull = ctrl.updateStitchItemTrim(slotA.id, 'STITCH-ITEM-A', 0, 15.37);
      expect(stitchItemEffectiveRange(ctrl.project.stitch.slots[0].items[0]).isTrimmed).toBe(false);
      expect(afterRestoreFull.message).toContain('已还原');
      expect(afterRestoreFull.canRedoStitch).toBe(false);
      ctrl.undoStitch();
      expect(stitchItemEffectiveRange(ctrl.project.stitch.slots[0].items[0]).isTrimmed).toBe(true);

      // 8. Destructive stitch actions (mute, remove item, switch template) are also undoable
      ctrl.toggleStitchItemMuted(slotA.id, 'STITCH-ITEM-A');
      expect(ctrl.project.stitch.slots[0].items[0].muted).toBe(true);
      ctrl.undoStitch();
      expect(ctrl.project.stitch.slots[0].items[0].muted).toBe(false);

      ctrl.removeStitchItem(slotA.id, 'STITCH-ITEM-A');
      expect(ctrl.project.stitch.slots[0].items.length).toBe(0);
      ctrl.undoStitch();
      expect(ctrl.project.stitch.slots[0].items.map((i) => i.id)).toEqual(['STITCH-ITEM-A']);

      ctrl.applyStitchTemplate('五段全链路');
      expect(ctrl.project.stitch.slots.length).toBe(5);
      expect(ctrl.project.stitch.slots[0].items.length).toBe(0);
      ctrl.undoStitch();
      expect(ctrl.project.stitch.slots.length).toBe(3);
      expect(ctrl.project.stitch.slots[0].items.map((i) => i.id)).toEqual(['STITCH-ITEM-A']);

      // 9. Montage undoTimeline only touches montage and leaves stitch untouched
      ctrl.undoTimeline();
      expect(ctrl.project.clips.length).toBe(0);
      expect(ctrl.project.stitch.slots[0].items.map((i) => i.id)).toEqual(['STITCH-ITEM-A']);
    } finally {
      ctrl.dispose();
    }
  });
});

describe.skipIf(!hasFFmpeg)('Real FFmpeg Media Engine & Effects Rendering (using sample assets)', () => {
  it('inspects drama + alpha MOV overlay, extracts thumbnail, builds timeline export, stitch batch, proxy webm, overlay export, and builtin template export', async () => {
    // 1. Inspect drama & alpha overlay
    const dramaMeta = await inspectVideo(SAMPLE_DRAMA);
    expect(dramaMeta.width).toBeGreaterThan(200);
    expect(dramaMeta.duration).toBeGreaterThan(5);

    const ovMeta = await inspectEffectOverlay(SAMPLE_ALPHA_OVERLAY);
    expect(ovMeta.hasAlpha).toBe(true);
    expect(ovMeta.codecName).toBe('qtrle');

    const dramaHash = computeFastHash(SAMPLE_DRAMA);
    const dramaSource: Source = {
      id: 'REAL-EP1',
      path: SAMPLE_DRAMA,
      hash: dramaHash,
      duration: dramaMeta.duration,
      width: dramaMeta.width,
      height: dramaMeta.height,
      tracks: dramaMeta.tracks,
      audio: dramaMeta.audio,
      episode: 1,
      forcedLanguage: 'en',
      segments: [],
      languages: ['en'],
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
      analysisRevision: 1,
      displaySuffix: ''
    };

    // 2. Frame JPEG + Silence Chunk
    const jpg = await extractFrameJPEG(dramaSource, 2.0);
    expect(jpg[0]).toBe(0xff);
    expect(jpg[1]).toBe(0xd8);
    const chunkLen = await computeSilenceChunkLength(dramaSource, 0);
    expect(chunkLen).toBeGreaterThan(5);

    // 3. Real renderTimeline export (2 short clips)
    const timelineOut = path.join(tempWorkRoot, 'timeline_out.mp4');
    await renderTimeline({
      clips: [
        {
          id: 'C1',
          source: dramaSource.id,
          audio: dramaSource.audio,
          pick: { start: 1.0, end: 2.8, kind: '测试', reason: 'p1', score: 90, role: 'hook' }
        },
        {
          id: 'C2',
          source: dramaSource.id,
          audio: dramaSource.audio,
          pick: { start: 5.0, end: 6.8, kind: '测试', reason: 'p2', score: 92, role: 'climax' }
        }
      ],
      sources: [dramaSource],
      destination: timelineOut,
      resolution: '720×1280 标准竖屏'
    });
    const tProbe = await inspectVideo(timelineOut);
    expect(tProbe.width).toBe(720);
    expect(tProbe.height).toBe(1280);
    expect(tProbe.duration).toBeGreaterThan(2.5);

    // 4. Real renderStitchBatch (pre-roll MOV + timeline slice + post-roll MOV)
    const preMeta = await inspectVideo(SAMPLE_PRE);
    const postMeta = await inspectVideo(SAMPLE_POST);
    const stitchOut = path.join(tempWorkRoot, 'stitch_out.mp4');
    const slices: StitchResolvedSlice[] = [
      {
        path: SAMPLE_PRE,
        start: 0,
        duration: Math.min(1.5, preMeta.duration),
        width: preMeta.width,
        height: preMeta.height,
        audioTrack: preMeta.audio,
        muted: false
      },
      {
        path: SAMPLE_DRAMA,
        start: 3.0,
        duration: 1.5,
        width: dramaMeta.width,
        height: dramaMeta.height,
        audioTrack: dramaMeta.audio,
        muted: false
      },
      {
        path: SAMPLE_POST,
        start: 0,
        duration: Math.min(1.5, postMeta.duration),
        width: postMeta.width,
        height: postMeta.height,
        audioTrack: postMeta.audio,
        muted: true
      }
    ];
    await renderStitchBatch({
      tasks: [{ destination: stitchOut, slices }],
      resolution: '720×1280 标准竖屏',
      aspectFit: '模糊填充',
      normalizeAudio: true
    });
    const sProbe = await inspectVideo(stitchOut);
    expect(sProbe.width).toBe(720);
    expect(sProbe.height).toBe(1280);
    expect(sProbe.duration).toBeGreaterThan(3.5);

    // 5. VP9 Alpha proxy conversion for qtrle .mov
    const proxyPath = await resolvePlayableOverlayProxy(SAMPLE_ALPHA_OVERLAY, true, tempWorkRoot);
    expect(fs.existsSync(proxyPath)).toBe(true);
    expect(proxyPath.endsWith('.webm')).toBe(true);

    // 6. Real Mode 1 exportVideoOverlay (with odd-height qtrle alpha overlay!)
    const tOvProbe = await inspectEffectOverlay(timelineOut);
    const baseItem: EffectsVideoItem = {
      id: 'BASE1',
      name: 'timeline_out',
      path: timelineOut,
      width: 720,
      height: 1280,
      duration: tProbe.duration,
      audioTrack: tOvProbe.audioTrackOrdinal,
      sourceBadge: '测试',
      selectedForBatch: true
    };
    const overlayItem: EffectsOverlayVideoItem = {
      id: 'OV1',
      name: 'sample_alpha.mov',
      path: SAMPLE_ALPHA_OVERLAY,
      width: ovMeta.width,
      height: ovMeta.height,
      duration: ovMeta.duration,
      audioTrack: ovMeta.audioTrackOrdinal,
      hasAlpha: true,
      codecName: ovMeta.codecName,
      sourceBadge: '本地',
      selectedForBatch: true,
      trimStart: 0,
      trimEnd: Math.min(1.8, ovMeta.duration)
    };
    const overlayOut = path.join(tempWorkRoot, 'effects_overlay_out.mp4');
    const cfg = defaultEffectsTemplateConfig();
    cfg.resolution = '720×1280 标准竖屏';
    await exportVideoOverlay({
      videoItem: baseItem,
      overlayItem,
      overlaySettings: defaultEffectsOverlaySettings(),
      config: cfg,
      destination: overlayOut
    });
    const ovOutProbe = await inspectVideo(overlayOut);
    expect(ovOutProbe.width).toBe(720);
    expect(ovOutProbe.height).toBe(1280);
    expect(ovOutProbe.tracks.length).toBe(1);

    // 7. Real Mode 2 exportBuiltinTemplate (software RGBA fallback + ducked WAV audio)
    const builtinOut = path.join(tempWorkRoot, 'effects_builtin_out.mp4');
    const events = EffectsScheduleEngine.generateEvents(baseItem.duration, cfg);
    await exportBuiltinTemplate({
      videoItem: baseItem,
      config: cfg,
      events,
      destination: builtinOut
    });
    const bOutProbe = await inspectVideo(builtinOut);
    expect(bOutProbe.width).toBe(720);
    expect(bOutProbe.height).toBe(1280);
    expect(bOutProbe.tracks.length).toBe(1);
  });
});
