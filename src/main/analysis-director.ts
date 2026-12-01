import crypto from 'node:crypto';
import type {
  AnalysisVisionDetail,
  BailianTask,
  BailianWorkspace,
  Clip,
  CustomVisionPricing,
  Dialogue,
  DramaFocusStyle,
  EffectsSubtitleASRCheckpoint,
  MagpieSettings,
  MontageCandidate,
  OpenAISettings,
  Pick,
  Project,
  Source,
  VoiceSettings,
  WhisperSettings
} from '../shared/types';
import { DRAMA_FOCUS_DIRECTIVES } from '../shared/types';
import {
  DRAMA_FOCUS_STYLE_PROFILES,
  localPolishFocusPrompt,
  normalizeDramaFocusStyle
} from '../shared/analysis-config';
import {
  ANALYSIS_WINDOW_LENGTH,
  ANALYSIS_WINDOW_OVERLAP,
  estimateDetailedSourceAnalysis,
  estimateGroqASRCostUSD,
  estimateTextTokens
} from '../shared/ai-pricing';
import { clock } from '../shared/theme';
import {
  activeAnalyzedSources,
  buildChronologicalCandidate,
  buildMontageCandidates,
  clipLength,
  snapPicksToDialogue,
  validPicks
} from '../shared/montage-engine';
import { SourceLanguageHelper, TranslationTarget } from '../shared/episode-parser';
import {
  AIService,
  BailianService,
  BailianTaskEndedError,
  ContentInspectionError,
  MagpieService,
  TruncatedUsageError,
  WhisperService,
  bailianEstimateASR,
  bailianEstimateVisionRequest,
  decodeJSONObject,
  validateBailianWorkspace,
  validateMagpieSettings,
  validateOpenAISettings,
  voiceResultToDialogue,
  type VisionFrameSample
} from './ai-providers';
import { computeSilenceChunkLength, extractAudioFLAC, extractFrameJPEG } from './media-engine';

const WINDOW_LENGTH = ANALYSIS_WINDOW_LENGTH;
const WINDOW_OVERLAP = ANALYSIS_WINDOW_OVERLAP;
const MAX_DIRECTOR_CATALOG_CLIPS = 80;

export function estimateVoiceCost(seconds: number, groqRatePerHour = 0.04): number {
  return estimateGroqASRCostUSD(seconds, groqRatePerHour);
}

export function estimateSourceAnalysis(params: {
  source: Source;
  bailian?: BailianWorkspace | null;
  bailianVision?: BailianWorkspace | null;
  localWhisper?: boolean;
  groqRatePerHour?: number;
  openAIVision?: OpenAISettings;
  magpieVision?: MagpieSettings | null;
  customVisionPricing?: CustomVisionPricing | null;
  visionDetail?: AnalysisVisionDetail;
  focusInstruction?: string;
}): { voice: number; vision: number } {
  const {
    source,
    bailian = null,
    bailianVision = null,
    localWhisper = false,
    groqRatePerHour = 0.04,
    openAIVision = { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
    magpieVision = null,
    customVisionPricing,
    visionDetail = 'standard',
    focusInstruction = ''
  } = params;
  if (source.highlights != null) return { voice: 0, vision: 0 };

  const synthSettings: VoiceSettings = {
    provider: localWhisper ? '本机 Whisper' : bailian ? '阿里云百炼' : 'Groq',
    vision: bailianVision ? '阿里云百炼' : magpieVision ? 'Magpie' : 'OpenAI',
    groqModel: groqRatePerHour >= 0.08 ? 'whisper-large-v3' : 'whisper-large-v3-turbo',
    openAI: openAIVision,
    workspace:
      bailianVision ??
      bailian ?? {
        region: 'cn-beijing',
        id: '',
        visualModel: 'qwen3-vl-plus',
        asrModel: 'qwen3-asr-flash-filetrans'
      },
    whisper: { model: 'ggml-large-v3-turbo-q5_0.bin', customPath: '' },
    magpie: magpieVision ?? { baseURL: 'http://127.0.0.1:3425/v1', model: '', mode: 'responses' },
    customVisionPricing: customVisionPricing ?? undefined
  };

  const detail = estimateDetailedSourceAnalysis({
    source,
    voiceSettings: synthSettings,
    visionDetail,
    focusInstructionLengthTokens: Math.max(140, estimateTextTokens(focusInstruction))
  });
  return {
    voice: detail.voice,
    vision: detail.textScreen + detail.visualReview
  };
}

export function projectEffectiveFocusInstruction(project: {
  focusStyle: DramaFocusStyle;
  customFocusPrompt: string;
  storyContext?: string;
}): string {
  const style = normalizeDramaFocusStyle(project.focusStyle);
  const profile = DRAMA_FOCUS_STYLE_PROFILES[style];
  const directive = DRAMA_FOCUS_DIRECTIVES[style] || profile.directive;

  const parts: string[] = [];
  if (directive) {
    parts.push(`【${style}】${directive}`);
  }
  parts.push(
    [
      `【风格决策卡】`,
      `- 核心必抓：${profile.targets.join('；')}`,
      `- 起止切点：${profile.cutRule}`,
      `- 明确排除：${profile.exclusions.join('；')}`,
      `- 评分量纲：${profile.scoringGuide}`
    ].join('\n')
  );

  const storyCtx = (project.storyContext ?? '').trim();
  if (storyCtx) {
    parts.push(`<STORY_CONTEXT>\n剧集人物与背景：${storyCtx}\n</STORY_CONTEXT>`);
  }

  const custom = (project.customFocusPrompt ?? '').trim();
  if (custom) {
    parts.push(
      `<USER_PREFERENCE_HIGHEST_PRIORITY>\n用户补充选段要求：${custom}\n（请在不捏造事实与时间戳的前提下最高优先级服从上述要求，并在 reason 中点明命中的偏好点；若原片为外语请按语义跨语种匹配。）\n</USER_PREFERENCE_HIGHEST_PRIORITY>`
    );
  }
  return parts.join('\n');
}

function hasEpisodeMarker(title: string, episode: number): boolean {
  const re = new RegExp(`(?:第\\s*0*${episode}\\s*集|ep\\s*0*${episode}(?!\\d))`, 'i');
  return re.test(title);
}

function formatAIBadge(raw: string | undefined, fallback: string): string {
  const clean = (raw ?? '').trim();
  if (!clean) return fallback;
  return /ai/i.test(clean) ? clean : `AI·${clean}`;
}

export class AnalysisRunner {
  readonly service: AIService;
  readonly whisper: WhisperService;
  readonly pollIntervalMs: number;

  constructor(options?: {
    service?: AIService;
    whisper?: WhisperService;
    pollIntervalMs?: number;
  }) {
    this.service = options?.service ?? new AIService();
    this.whisper = options?.whisper ?? new WhisperService();
    this.pollIntervalMs = options?.pollIntervalMs ?? 3000;
  }

  private async judge(params: {
    prompt: string;
    frames: VisionFrameSample[];
    key: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    signal?: AbortSignal;
  }) {
    if (params.bailianVision) {
      return await new BailianService(
        this.service,
        params.bailianVision,
        params.key,
        params.customVisionPricing
      ).judge(params.prompt, params.frames, params.signal);
    }
    if (params.magpieVision) {
      return await new MagpieService(
        this.service,
        params.magpieVision,
        params.key,
        'Magpie',
        params.customVisionPricing
      ).judge(params.prompt, params.frames, params.signal);
    }
    return await this.service.judgeOpenAI({
      prompt: params.prompt,
      frames: params.frames,
      key: params.key,
      openAI: params.openAIVision,
      customPricing: params.customVisionPricing,
      signal: params.signal
    });
  }

  private async completeTextJSON(params: {
    system: string;
    user: string;
    key: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    maxTokens?: number;
    signal?: AbortSignal;
  }) {
    if (params.bailianVision) {
      return await new BailianService(
        this.service,
        params.bailianVision,
        params.key,
        params.customVisionPricing
      ).completeTextJSON(params.system, params.user, params.maxTokens ?? 2400, params.signal);
    }
    if (params.magpieVision) {
      return await new MagpieService(
        this.service,
        params.magpieVision,
        params.key,
        'Magpie',
        params.customVisionPricing
      ).completeTextJSON(params.system, params.user, params.maxTokens ?? 2400, params.signal);
    }
    return await this.service.completeTextJSONOpenAI({
      system: params.system,
      user: params.user,
      key: params.key,
      openAI: params.openAIVision,
      customPricing: params.customVisionPricing,
      maxTokens: params.maxTokens ?? 2400,
      signal: params.signal
    });
  }

  private async waitForBailian(
    client: BailianService,
    taskID: string,
    allow: (cost: number) => Promise<void>,
    signal?: AbortSignal
  ) {
    // Use monotonic clock so NTP/system clock jumps never prematurely abort or infinitely loop polling (CHAOS-08)
    const deadline = performance.now() + 300_000;
    while (true) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      // Do NOT call allow(0) here: polling an already-submitted, already-billed Bailian task has $0 marginal cost
      // and must never be aborted when a parallel episode exhausts project budget (QA-P2-04).
      const res = await client.pollASRResult(taskID, signal);
      if (res) return res;
      if (performance.now() >= deadline) break;
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('已取消', 'AbortError'));
          return;
        }
        const onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('已取消', 'AbortError'));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, this.pollIntervalMs);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new Error('百炼仍在转录。已保留任务编号，再次开始可继续查询。');
  }

  /**
   * Audio-only ASR transcription for Effects Studio subtitle track generation.
   * Reuses the configured Voice Provider (Local Whisper / Bailian / Groq) without requiring Vision APIs.
   */
  async transcribeAudioOnly(params: {
    filePath: string;
    duration: number;
    audioStreamIndex: number | null;
    forcedLanguage?: string;
    voiceKey: string;
    groqModel?: string;
    groqRatePerHour?: number;
    bailian?: BailianWorkspace | null;
    localWhisper?: WhisperSettings | null;
    whisperModelsFolder?: string;
    signal?: AbortSignal;
    allow?: (estimatedCostUSD: number) => Promise<void>;
    onCost?: (costUSD: number) => void;
    onProgress?: (label: string) => void;
    checkpoint?: EffectsSubtitleASRCheckpoint | null;
    onCheckpoint?: (cp: EffectsSubtitleASRCheckpoint | null) => void;
  }): Promise<Dialogue[]> {
    const {
      filePath,
      duration,
      audioStreamIndex,
      forcedLanguage = '',
      voiceKey,
      groqModel = 'whisper-large-v3-turbo',
      groqRatePerHour = 0.04,
      bailian = null,
      localWhisper = null,
      whisperModelsFolder,
      signal,
      allow,
      onCost,
      onProgress,
      checkpoint = null,
      onCheckpoint
    } = params;

    if (audioStreamIndex == null) {
      throw new Error('该视频没有可识别的音轨，请手动添加或导入 SRT 字幕。');
    }
    if (!Number.isFinite(duration) || duration < 0.2) {
      throw new Error('视频时长过短，无法进行语音字幕识别。');
    }

    if (localWhisper) {
      // model validation happens inside whisper.transcribe
    } else if (bailian) {
      validateBailianWorkspace(bailian);
      if (!voiceKey) throw new Error('请在「接口设置」填写阿里云百炼 API Key，或切换为本机 Whisper。');
    } else if (!voiceKey) {
      throw new Error('请在「接口设置」填写语音识别密钥（Groq / 百炼），或切换为本机 Whisper。');
    }

    const pseudoSource: Source = {
      id: crypto.randomUUID().toUpperCase(),
      path: filePath,
      hash: '',
      duration,
      width: 720,
      height: 1280,
      tracks: [],
      audio: audioStreamIndex,
      episode: 1,
      forcedLanguage,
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

    const budgetAllow = allow ?? (async () => {});
    // Resume from persisted Bailian/chunk checkpoint if present (prevents double-billing on disconnect - BUG-018)
    let cursor =
      checkpoint && Number.isFinite(checkpoint.cursor) && checkpoint.cursor >= 0 && checkpoint.cursor < duration
        ? checkpoint.cursor
        : 0;
    const allLines: Dialogue[] = Array.isArray(checkpoint?.lines) ? [...checkpoint.lines] : [];
    let pendingBailianTask: BailianTask | null = checkpoint?.bailianTask ?? null;

    while (cursor < duration - 0.02) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const pendingMatchesWorkspace = Boolean(
        pendingBailianTask &&
          bailian &&
          pendingBailianTask.workspace.region === bailian.region &&
          pendingBailianTask.workspace.id === bailian.id &&
          Math.abs((pendingBailianTask.start ?? cursor) - cursor) < 0.05 &&
          pendingBailianTask.length > 0.05
      );
      const length = pendingMatchesWorkspace
        ? pendingBailianTask!.length
        : await computeSilenceChunkLength(pseudoSource, cursor, signal);
      if (!Number.isFinite(length) || length <= 0.05) break;

      onProgress?.(`正在 AI 识别字幕（${clock(cursor)} / ${clock(duration)}）`);
      let result;
      if (localWhisper) {
        result = await this.whisper.transcribe({
          source: pseudoSource,
          start: cursor,
          length,
          settings: localWhisper,
          modelsFolder: whisperModelsFolder,
          signal
        });
      } else if (bailian) {
        const client = new BailianService(this.service, bailian, voiceKey);
        let taskId = pendingMatchesWorkspace ? pendingBailianTask!.id : '';
        if (!taskId) {
          const estCost = bailianEstimateASR(bailian, length);
          await budgetAllow(estCost);
          const audio = await extractAudioFLAC(pseudoSource, cursor, length, signal);
          taskId = await client.submitASR(audio, forcedLanguage, signal);
          // Immediately record cost & persist task_id right after submitASR succeeds (BUG-018)
          onCost?.(estCost);
          pendingBailianTask = { id: taskId, workspace: bailian, length, start: cursor };
          onCheckpoint?.({
            cursor,
            lines: [...allLines],
            bailianTask: pendingBailianTask
          });
          onProgress?.(`已提交百炼识别字幕（${clock(cursor)} / ${clock(duration)}）`);
        } else {
          onProgress?.(`正在续查百炼字幕任务（${clock(cursor)} / ${clock(duration)}）`);
        }
        try {
          result = await this.waitForBailian(client, taskId, budgetAllow, signal);
        } catch (err) {
          if (err instanceof BailianTaskEndedError) {
            // Clear dead task_id so next retry can submit cleanly
            pendingBailianTask = null;
            onCheckpoint?.({ cursor, lines: [...allLines], bailianTask: null });
          }
          throw err;
        }
        pendingBailianTask = null;
      } else {
        const estCost = (Math.max(0, groqRatePerHour) / 3600) * length;
        await budgetAllow(estCost);
        const audio = await extractAudioFLAC(pseudoSource, cursor, length, signal);
        result = await this.service.transcribeGroq({
          audio,
          language: forcedLanguage,
          key: voiceKey,
          model: groqModel,
          signal
        });
        onCost?.(estCost);
      }

      const { lines } = voiceResultToDialogue(result, cursor, length);
      allLines.push(...lines);
      cursor = Math.min(duration, cursor + length);
      onCheckpoint?.({ cursor, lines: [...allLines], bailianTask: null });
    }

    onCheckpoint?.(null);
    onProgress?.(`字幕识别完成（共 ${allLines.length} 句）`);
    return allLines;
  }

  async runSource(params: {
    original: Source;
    voiceKey: string;
    gptKey: string;
    groqModel?: string;
    groqRatePerHour?: number;
    bailian?: BailianWorkspace | null;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision?: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    visionDetail?: AnalysisVisionDetail;
    localWhisper?: WhisperSettings | null;
    whisperModelsFolder?: string;
    focusInstruction?: string;
    signal?: AbortSignal;
    save: (source: Source, status: string) => void | Promise<void>;
    allow: (nextCost: number) => Promise<void>;
    releaseReserve?: (amount: number) => void;
  }): Promise<Source> {
    const {
      voiceKey,
      gptKey,
      groqModel = 'whisper-large-v3-turbo',
      groqRatePerHour = 0.04,
      bailian = null,
      bailianVision = null,
      magpieVision = null,
      openAIVision = { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' },
      customVisionPricing = null,
      visionDetail = 'standard',
      localWhisper = null,
      whisperModelsFolder,
      focusInstruction = '',
      signal,
      save,
      allow
    } = params;

    const estimateVisionStepCost = (
      promptText: string,
      frameSamples: VisionFrameSample[]
    ): number => {
      const highDetailFrames = frameSamples.filter((f) => f.detail === 'high').length;
      if (bailianVision) {
        return bailianEstimateVisionRequest(bailianVision, promptText, frameSamples.length, {
          highDetailFrames,
          customPricing: customVisionPricing
        });
      }
      return AIService.estimateVisionCost(promptText, frameSamples.length, {
        provider: magpieVision ? 'Magpie' : 'OpenAI',
        model: magpieVision ? magpieVision.model : openAIVision.model,
        highDetailFrames,
        customPricing: customVisionPricing
      });
    };

    let source: Source = structuredClone(params.original);
    if (source.highlights != null) return source;
    if (source.duration < 1) {
      throw new Error('素材长度不足 1 秒。');
    }

    if (source.audio != null && source.through < source.duration - 0.001) {
      if (localWhisper) {
        // validated inside whisper.transcribe
      } else if (bailian) {
        validateBailianWorkspace(bailian);
        if (!voiceKey) throw new Error('请在「接口设置」填写阿里云百炼 API Key。');
      } else if (!voiceKey) {
        throw new Error('请在「接口设置」填写语音识别密钥。');
      }
    }

    if (bailianVision) validateBailianWorkspace(bailianVision);
    if (magpieVision) validateMagpieSettings(magpieVision);
    if (!magpieVision && !bailianVision) validateOpenAISettings(openAIVision);
    if (!magpieVision && !gptKey) {
      throw new Error(bailianVision ? '请在「接口设置」填写阿里云百炼 API Key。' : '请在「接口设置」填写 OpenAI 密钥。');
    }

    // Normalize non-finite cursor/duration fields from tampered library.json so Stage A/B never skip silently or infinite-loop
    if (!Number.isFinite(source.duration) || source.duration <= 0) {
      throw new Error('剧集时长无效，无法执行 AI 分析。');
    }
    if (!Number.isFinite(source.through) || source.through < 0) source.through = 0;
    if (!Number.isFinite(source.visualThrough) || source.visualThrough < 0) source.visualThrough = 0;

    // Stage A: Audio Transcription
    while (source.audio != null && source.through < source.duration - 0.001) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const start = source.through;
      let length: number;
      const validBailianTask = Boolean(
        source.bailianTask &&
          bailian &&
          source.bailianTask.workspace.region === bailian.region &&
          source.bailianTask.workspace.id === bailian.id &&
          Number.isFinite(source.bailianTask.length) &&
          source.bailianTask.length > 0.05 &&
          source.bailianTask.length <= Math.max(60, source.duration - start + 1)
      );
      if (validBailianTask) {
        length = source.bailianTask!.length;
      } else {
        source.bailianTask = null;
        length = await computeSilenceChunkLength(source, start, signal);
      }
      if (!Number.isFinite(length) || length <= 0.05) {
        source.through = source.duration;
        source.bailianTask = null;
        break;
      }

      await save(source, `正在识别台词（${clock(start)} / ${clock(source.duration)}）`);
      let result;

      if (localWhisper) {
        await allow(0);
        result = await this.whisper.transcribe({
          source,
          start,
          length,
          settings: localWhisper,
          modelsFolder: whisperModelsFolder,
          signal
        });
      } else if (bailian) {
        const client = new BailianService(this.service, bailian, voiceKey);
        const existingTask =
          source.bailianTask &&
          source.bailianTask.workspace.region === bailian.region &&
          source.bailianTask.workspace.id === bailian.id
            ? source.bailianTask
            : null;
        if (existingTask) {
          try {
            result = await this.waitForBailian(client, existingTask.id, allow, signal);
          } catch (err) {
            if (err && (err as Error).name === 'BailianTaskEndedError') {
              source.bailianTask = null;
              await save(source, '百炼转录任务已失效，请重试。');
            }
            throw err;
          }
        } else {
          const audio = await extractAudioFLAC(source, start, length, signal);
          const est = bailianEstimateASR(bailian, length);
          await allow(est);
          const id = await client.submitASR(audio, source.forcedLanguage, signal);
          source.voiceCost += est;
          source.bailianTask = { id, workspace: bailian, length };
          await save(source, `已提交百炼转录（${clock(start)} / ${clock(source.duration)}）`);
          try {
            result = await this.waitForBailian(client, id, allow, signal);
          } catch (err) {
            if (err && (err as Error).name === 'BailianTaskEndedError') {
              source.bailianTask = null;
              await save(source, '百炼转录任务已失效，请重试。');
            }
            throw err;
          }
        }
      } else {
        const audio = await extractAudioFLAC(source, start, length, signal);
        const est = estimateVoiceCost(length, groqRatePerHour);
        await allow(est);
        result = await this.service.transcribeGroq({
          audio,
          language: source.forcedLanguage,
          key: voiceKey,
          model: groqModel,
          signal
        });
        source.voiceCost += est;
      }

      source.bailianTask = null;
      const { lines, languages } = voiceResultToDialogue(result, start, length);
      for (const l of languages) {
        const norm = SourceLanguageHelper.normalizeCode(l);
        if (norm) source.languages.push(norm);
      }
      source.segments.push(...lines);
      source.through = Math.min(source.duration, start + length);
      await save(source, `已完成台词（${clock(source.through)} / ${clock(source.duration)}）`);
    }

    if (source.audio == null && source.through < source.duration - 0.001) {
      source.through = source.duration;
      await save(source, '素材无音轨，直接分析画面');
    }

    // Stage B: 150s Window / 30s Overlap 2-Pass Text + Vision Review
    while (source.visualThrough < source.duration - 0.001) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const start = source.visualThrough;
      const end = Math.min(start + WINDOW_LENGTH, source.duration);
      const nextVisualThrough =
        end >= source.duration - 0.001
          ? source.duration
          : Math.max(start + WINDOW_OVERLAP, end - WINDOW_OVERLAP);

      const dialogue = source.segments.filter((seg) => seg.end > start && seg.start < end);
      const lines = dialogue.map((seg) => `${seg.start.toFixed(2)}–${seg.end.toFixed(2)} ${seg.text}`).join('\n');

      // Rolling prior-window recap (zero extra LLM calls, boosts cross-window continuity & identity tracking)
      const priorHighlights = source.reviewed
        .filter((p) => p.end <= start + WINDOW_OVERLAP)
        .slice(-4);
      const priorSummaryBlock =
        priorHighlights.length > 0
          ? `【前文已识别高光（仅用于保持人物关系与因果连贯，禁止重复选入已过区间）】\n${priorHighlights
              .map(
                (p) =>
                  `- ${p.start.toFixed(1)}–${p.end.toFixed(1)}s [${p.role}/${p.kind}] ${
                    p.reason.length > 52 ? `${p.reason.slice(0, 52)}…` : p.reason
                  }`
              )
              .join('\n')}\n`
          : '';

      const context = `${priorSummaryBlock}素材区间 ${start} 到 ${end} 秒。原文台词：\n${lines}`;
      const trimmedFocus = focusInstruction.trim();
      const styleHint = trimmedFocus ? `\n选段风格与侧重：\n${trimmedFocus}` : '';
      const revisionHint =
        source.analysisRevision > 0
          ? `\n（第 ${source.analysisRevision + 1} 轮重选：请在真实台词与画面证据范围内，优先发掘与常规切点不同角度的冲突钩子、情绪转折或悬念片段。）`
          : '';

      let textFiltered = false;

      // Pass 1: Text Proposal
      let candidates: Pick[];
      if (source.proposed != null) {
        candidates = source.proposed;
      } else if (dialogue.length === 0) {
        source.proposed = [];
        await save(source, `无对白区间，按镜头抽帧复核（${clock(start)}–${clock(end)}）`);
        candidates = [];
      } else {
        await save(source, `正在根据台词初筛（${clock(start)}–${clock(end)}）`);
        const prompt1 = `${context}\n根据台词提出候选。${styleHint}${revisionHint}`;

        let rawProposed: Pick[] = [];
        let inputTok = 0;
        let outputTok = 0;
        let totalCost = 0;

        let est1 = 0;
        try {
          est1 = estimateVisionStepCost(prompt1, []);
          await allow(est1);
          const j = await this.judge({
            prompt: prompt1,
            frames: [],
            key: gptKey,
            bailianVision,
            magpieVision,
            openAIVision,
            customVisionPricing,
            signal
          });
          rawProposed = j.picks;
          inputTok = j.input;
          outputTok = j.output;
          totalCost = j.cost;
        } catch (err) {
          if (err instanceof TruncatedUsageError) {
            source.aiCost += err.cost;
            source.inputTokens += err.inputTokens;
            source.outputTokens += err.outputTokens;
            await save(source, `模型输出截断，已记录本次计费并保留上一阶段`);
            throw err;
          }
          if (err instanceof ContentInspectionError) {
            // Release failed full-window reservation before reserving split halves (prevents 3x budget over-reservation - BUG-019)
            params.releaseReserve?.(est1);
            textFiltered = true;
            const mid = Math.floor(dialogue.length / 2);
            const halves =
              mid > 0 ? [dialogue.slice(0, mid), dialogue.slice(mid)] : [];
            for (const half of halves) {
              if (half.length === 0) continue;
              const subLines = half
                .map((seg) => `${seg.start.toFixed(2)}–${seg.end.toFixed(2)} ${seg.text}`)
                .join('\n');
              const subPrompt = `${priorSummaryBlock}素材区间 ${start} 到 ${end} 秒。原文台词：\n${subLines}\n根据台词提出候选。${styleHint}${revisionHint}`;
              let subEst = 0;
              try {
                subEst = estimateVisionStepCost(subPrompt, []);
                await allow(subEst);
                const subJ = await this.judge({
                  prompt: subPrompt,
                  frames: [],
                  key: gptKey,
                  bailianVision,
                  magpieVision,
                  openAIVision,
                  customVisionPricing,
                  signal
                });
                rawProposed.push(...subJ.picks);
                inputTok += subJ.input;
                outputTok += subJ.output;
                totalCost += subJ.cost;
              } catch (subErr) {
                // Persist any already-spent cost & tokens from earlier halves before propagating failure (QA-P2-04)
                const flushPartialHalfUsage = async (extraCost = 0, extraIn = 0, extraOut = 0, note: string) => {
                  const combinedCost = totalCost + extraCost;
                  const combinedIn = inputTok + extraIn;
                  const combinedOut = outputTok + extraOut;
                  if (combinedCost > 0 || combinedIn > 0 || combinedOut > 0) {
                    source.aiCost += combinedCost;
                    source.inputTokens += combinedIn;
                    source.outputTokens += combinedOut;
                    totalCost = 0;
                    inputTok = 0;
                    outputTok = 0;
                    await save(source, note);
                  }
                };
                if (subErr instanceof TruncatedUsageError) {
                  await flushPartialHalfUsage(
                    subErr.cost,
                    subErr.inputTokens,
                    subErr.outputTokens,
                    '模型输出截断，已记录本次计费并保留上一阶段'
                  );
                  throw subErr;
                }
                if (subErr instanceof ContentInspectionError) {
                  params.releaseReserve?.(subEst);
                } else {
                  await flushPartialHalfUsage(0, 0, 0, '分段重试失败，已记录前序已产生的 API 计费');
                  throw subErr;
                }
              }
            }
          } else {
            throw err;
          }
        }

        const snapped = snapPicksToDialogue(rawProposed, dialogue, start, end);
        const proposed = validPicks(snapped, start, end).slice(0, 4);
        source.proposed = proposed;
        source.aiCost += totalCost;
        source.inputTokens += inputTok;
        source.outputTokens += outputTok;
        await save(source, `已提出 ${proposed.length} 段候选（${clock(start)}–${clock(end)}）`);
        candidates = proposed;
      }

      // Pass 2: Adaptive Frame Sampling & Visual Review
      const stampMap = new Map<number, 'low' | 'high'>();
      const addStamp = (rawSec: number, isCandidateFrame: boolean) => {
        const clamped = Math.max(0, Math.min(Math.max(0, source.duration - 0.12), rawSec));
        const quant = Math.floor(clamped * 10) / 10;
        const desiredDetail: 'low' | 'high' =
          isCandidateFrame && visionDetail === 'high' ? 'high' : 'low';
        const prev = stampMap.get(quant);
        if (!prev || desiredDetail === 'high') {
          stampMap.set(quant, desiredDetail);
        }
      };

      for (const pick of candidates) {
        const spanLen = Math.max(0.5, pick.end - pick.start);
        const fracs =
          spanLen > 25
            ? [0.08, 0.29, 0.5, 0.71, 0.92]
            : spanLen > 12
              ? [0.1, 0.36, 0.64, 0.9]
              : [0.12, 0.5, 0.88];
        for (const frac of fracs) {
          addStamp(pick.start + spanLen * frac, true);
        }
      }

      const bgStepSec = visionDetail === 'high' ? 10.0 : 15.0;
      const samples = Math.max(1, Math.ceil((end - start) / bgStepSec));
      for (let i = 0; i < samples; i++) {
        const second = start + ((end - start) * (i + 0.5)) / samples;
        const insideCandidate = candidates.some((p) => second >= p.start && second <= p.end);
        if (!insideCandidate) addStamp(second, false);
      }

      const uniqueEntries = Array.from(stampMap.entries()).sort((a, b) => a[0] - b[0]);

      const frames: VisionFrameSample[] = [];
      for (const [t, frameDetail] of uniqueEntries) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        const maxEdge = frameDetail === 'high' ? 720 : 480;
        let jpg = await extractFrameJPEG(source, t, signal, maxEdge);
        if (jpg.length === 0 && t > 0.2) {
          jpg = await extractFrameJPEG(source, Math.max(0, t - 0.25), signal, maxEdge);
        }
        if (jpg.length > 0) {
          frames.push({ second: t, data: jpg, detail: frameDetail });
        }
      }
      if (uniqueEntries.length > 0 && frames.length === 0) {
        throw new Error('无法读取候选画面，请检查素材是否损坏。');
      }

      const proposalsJSON = JSON.stringify(candidates);
      const baseContext = textFiltered ? `${priorSummaryBlock}素材区间 ${start} 到 ${end} 秒。` : context;
      const prompt2 = `${baseContext}\n候选：${proposalsJSON}。结合对应时间的图片复核起止切点、微表情、道具细节与情绪反应，并寻找无对白的强视觉冲突或反转。给出最终建议。${styleHint}${revisionHint}`;
      await save(source, `正在抽取画面并复核高光（${clock(start)}–${clock(end)}）`);

      let picks2: Pick[] = [];
      let input2 = 0;
      let output2 = 0;
      let cost2 = 0;

      let est2 = 0;
      try {
        est2 = estimateVisionStepCost(prompt2, frames);
        await allow(est2);
        const j2 = await this.judge({
          prompt: prompt2,
          frames,
          key: gptKey,
          bailianVision,
          magpieVision,
          openAIVision,
          customVisionPricing,
          signal
        });
        picks2 = j2.picks;
        input2 = j2.input;
        output2 = j2.output;
        cost2 = j2.cost;
      } catch (err) {
        if (err instanceof TruncatedUsageError) {
          source.aiCost += err.cost;
          source.inputTokens += err.inputTokens;
          source.outputTokens += err.outputTokens;
          await save(source, `模型输出截断，已记录本次计费并保留上一阶段`);
          throw err;
        }
        if (err instanceof ContentInspectionError) {
          params.releaseReserve?.(est2);
          if (candidates.length > 0) {
            picks2 = candidates;
          } else if (frames.length > 1) {
            const half = Math.floor(frames.length / 2);
            for (const subFrames of [frames.slice(0, half), frames.slice(half)]) {
              if (subFrames.length === 0) continue;
              const subPrompt = `${priorSummaryBlock}素材区间 ${start} 到 ${end} 秒。结合对应时间的图片寻找剧情冲突与反转，给出最终建议。${styleHint}${revisionHint}`;
              let subEst2 = 0;
              try {
                subEst2 = estimateVisionStepCost(subPrompt, subFrames);
                await allow(subEst2);
                const sj = await this.judge({
                  prompt: subPrompt,
                  frames: subFrames,
                  key: gptKey,
                  bailianVision,
                  magpieVision,
                  openAIVision,
                  customVisionPricing,
                  signal
                });
                picks2.push(...sj.picks);
                input2 += sj.input;
                output2 += sj.output;
                cost2 += sj.cost;
              } catch (subErr) {
                if (subErr instanceof TruncatedUsageError) {
                  source.aiCost += subErr.cost;
                  source.inputTokens += subErr.inputTokens;
                  source.outputTokens += subErr.outputTokens;
                  await save(source, `模型输出截断，已记录本次计费并保留上一阶段`);
                  throw subErr;
                }
                if (subErr instanceof ContentInspectionError) {
                  params.releaseReserve?.(subEst2);
                } else {
                  throw subErr;
                }
              }
            }
          }
        } else {
          throw err;
        }
      }

      const snapped2 = snapPicksToDialogue(picks2, dialogue, start, end);
      const valid2 = validPicks(snapped2, start, end);
      source.reviewed.push(...valid2);
      source.visualThrough = nextVisualThrough;
      source.proposed = null;
      source.aiCost += cost2;
      source.inputTokens += input2;
      source.outputTokens += output2;
      await save(source, `已复核高光（${clock(source.visualThrough)} / ${clock(source.duration)}）`);
    }

    // Stage C: Final Consolidation
    const consolidated = validPicks(source.reviewed, 0, source.duration);
    source.highlights = consolidated.map((pick) => ({
      id: crypto.randomUUID().toUpperCase(),
      source: source.id,
      audio: source.audio ?? null,
      pick
    }));
    await save(source, `分析完成，共 ${source.highlights.length} 段高光`);
    return source;
  }

  async translateSegments(params: {
    original: Source;
    targetCode: string;
    targetLabel: string;
    gptKey: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision?: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    signal?: AbortSignal;
    save: (source: Source, status: string) => void | Promise<void>;
    allow: (cost: number) => Promise<void>;
    releaseReserve?: (cost: number) => void;
  }): Promise<{ source: Source; translatedCount: number }> {
    const code = TranslationTarget.normalizedCode(params.targetCode);
    const label = params.targetLabel.trim() || TranslationTarget.displayLabel(code);
    const source: Source = structuredClone(params.original);
    const pendingIndices = source.segments
      .map((seg, idx) => ({ seg, idx }))
      .filter(({ seg }) => !(seg.translations[code] ?? '').trim())
      .map(({ idx }) => idx);

    if (pendingIndices.length === 0) {
      return { source, translatedCount: 0 };
    }

    const bailianVision = params.bailianVision ?? null;
    const magpieVision = params.magpieVision ?? null;
    const openAIVision = params.openAIVision ?? { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' };
    const customVisionPricing = params.customVisionPricing ?? null;
    if (bailianVision) validateBailianWorkspace(bailianVision);
    if (magpieVision) validateMagpieSettings(magpieVision);
    if (!magpieVision && !bailianVision) validateOpenAISettings(openAIVision);
    if (!magpieVision && !params.gptKey) {
      throw new Error(bailianVision ? '请在「接口设置」填写阿里云百炼 API Key。' : '请在「接口设置」填写 OpenAI 密钥。');
    }

    const batchSize = 40;
    const translatedSet = new Set<number>();
    const system = `你是资深海外短剧字幕翻译。把输入的多语种对白准确、口语化、紧凑地翻译为目标语言「${label}」，保留人称称谓与情绪张力。严格输出 JSON：{"items":[{"i":原序号,"t":"译文"}]}，不要漏掉任何序号。`;

    const translateChunk = async (chunk: number[]): Promise<void> => {
      if (chunk.length === 0) return;
      if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const linesText = chunk.map((i) => `${i}: ${source.segments[i].text}`).join('\n');
      const user = `目标语言：${label}（${code}）\n待翻译台词（格式 序号: 原文）：\n${linesText}`;
      const est = bailianVision
        ? bailianEstimateVisionRequest(bailianVision, user, 0, {
            customPricing: customVisionPricing,
            systemText: system
          })
        : AIService.estimateVisionCost(user, 0, {
            provider: magpieVision ? 'Magpie' : 'OpenAI',
            model: magpieVision ? magpieVision.model : openAIVision.model,
            customPricing: customVisionPricing,
            systemText: system
          });
      await params.allow(est);

      let res: { text: string; input: number; output: number; cost: number };
      try {
        res = await this.completeTextJSON({
          system,
          user,
          key: params.gptKey,
          bailianVision,
          magpieVision,
          openAIVision,
          customVisionPricing,
          maxTokens: 2400,
          signal: params.signal
        });
      } catch (err) {
        if (err instanceof TruncatedUsageError) {
          source.aiCost += err.cost;
          source.inputTokens += err.input;
          source.outputTokens += err.output;
          await params.save(source, '翻译响应截断（已记录本次调用费用）');
          throw err;
        }
        if (err instanceof ContentInspectionError) {
          params.releaseReserve?.(est);
          if (chunk.length > 1) {
            const mid = Math.floor(chunk.length / 2);
            await translateChunk(chunk.slice(0, mid));
            await translateChunk(chunk.slice(mid));
          }
          return;
        }
        throw err;
      }

      source.aiCost += res.cost;
      source.inputTokens += res.input;
      source.outputTokens += res.output;

      const decoded = decodeJSONObject<{ items?: Array<{ i?: unknown; t?: unknown }> }>(res.text);
      if (!decoded || !Array.isArray(decoded.items)) {
        await params.save(source, `翻译返回格式异常（已记录本次调用费用）`);
        throw new Error('模型返回的翻译格式无法解析，请稍后重试。');
      }
      const validSet = new Set(chunk);
      for (const item of decoded.items) {
        if (!item || typeof item !== 'object') continue;
        const idx = Number(item.i);
        if (!Number.isInteger(idx) || !validSet.has(idx)) continue;
        const text = String(item.t ?? '').trim();
        if (text) {
          source.segments[idx].translations[code] = text;
          translatedSet.add(idx);
        }
      }
      await params.save(
        source,
        `正在翻译为${label}（${translatedSet.size}/${pendingIndices.length} 句）`
      );
    };

    for (let offset = 0; offset < pendingIndices.length; offset += batchSize) {
      if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const chunk = pendingIndices.slice(offset, offset + batchSize);
      await translateChunk(chunk);
    }

    return { source, translatedCount: translatedSet.size };
  }

  async directMontage(params: {
    project: Project;
    allowedSourceIDs?: Set<string> | null;
    gptKey: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision?: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    signal?: AbortSignal;
    allow: (cost: number) => Promise<void>;
  }): Promise<{ candidates: MontageCandidate[]; input: number; output: number; cost: number }> {
    const {
      project,
      allowedSourceIDs = null,
      gptKey,
      bailianVision = null,
      magpieVision = null,
      customVisionPricing = null,
      signal,
      allow
    } = params;
    const openAIVision = params.openAIVision ?? { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' };
    const sortedSources = activeAnalyzedSources(project, allowedSourceIDs);
    if (sortedSources.length === 0) {
      return { candidates: [], input: 0, output: 0, cost: 0 };
    }

    interface CatalogEntry {
      key: string;
      sourceIndex: number;
      sourceID: string;
      episode: number;
      index: number;
      clip: Clip;
    }

    const keyMap = new Map<string, Clip>();
    const entries: CatalogEntry[] = [];
    const usedEpisodeNumbers = new Set<number>();

    sortedSources.forEach((source, sIdx) => {
      const needsDisambiguation = usedEpisodeNumbers.has(source.episode);
      usedEpisodeNumbers.add(source.episode);
      (source.highlights ?? []).forEach((clip, idx) => {
        let key = needsDisambiguation ? `E${source.episode}S${sIdx}-${idx}` : `E${source.episode}-${idx}`;
        if (keyMap.has(key)) key = `E${source.episode}S${sIdx}-${idx}`;
        keyMap.set(key, clip);
        entries.push({ key, sourceIndex: sIdx, sourceID: source.id, episode: source.episode, index: idx, clip });
      });
    });

    const isMultiSingleMode = project.candidateScope === '单集独立' && sortedSources.length >= 2;
    const enoughClips =
      project.candidateScope === '跨集混剪'
        ? keyMap.size >= 2
        : sortedSources.length === 1
          ? (sortedSources[0].highlights?.length ?? 0) >= 2
          : sortedSources.some((s) => (s.highlights?.length ?? 0) >= 2);
    if (!enoughClips) {
      return {
        candidates: buildMontageCandidates(project, project.variationCounter, allowedSourceIDs),
        input: 0,
        output: 0,
        cost: 0
      };
    }

    if (bailianVision) validateBailianWorkspace(bailianVision);
    if (magpieVision) validateMagpieSettings(magpieVision);
    if (!magpieVision && !bailianVision) validateOpenAISettings(openAIVision);
    if (!magpieVision && !gptKey) {
      throw new Error(bailianVision ? '请在「接口设置」填写阿里云百炼 API Key。' : '请在「接口设置」填写 OpenAI 密钥。');
    }

    let selectedEntries: CatalogEntry[];
    if (entries.length <= MAX_DIRECTOR_CATALOG_CLIPS) {
      selectedEntries = entries;
    } else if (isMultiSingleMode) {
      const chosen: CatalogEntry[] = [];
      const chosenKeys = new Set<string>();
      const append = (e: CatalogEntry) => {
        if (chosen.length < MAX_DIRECTOR_CATALOG_CLIPS && !chosenKeys.has(e.key)) {
          chosenKeys.add(e.key);
          chosen.push(e);
        }
      };
      const quota = Math.max(2, Math.floor(MAX_DIRECTOR_CATALOG_CLIPS / Math.max(1, sortedSources.length)));
      for (const src of sortedSources) {
        const group = entries
          .filter((e) => e.sourceID === src.id)
          .sort((a, b) => {
            const aNR = a.clip.pick.role !== 'resolution';
            const bNR = b.clip.pick.role !== 'resolution';
            if (aNR !== bNR) return aNR ? -1 : 1;
            if (a.clip.pick.score !== b.clip.pick.score) return b.clip.pick.score - a.clip.pick.score;
            return a.index - b.index;
          });
        group.slice(0, quota).forEach(append);
      }
      entries
        .filter((e) => !chosenKeys.has(e.key))
        .sort((a, b) => {
          const aNR = a.clip.pick.role !== 'resolution';
          const bNR = b.clip.pick.role !== 'resolution';
          if (aNR !== bNR) return aNR ? -1 : 1;
          if (a.clip.pick.score !== b.clip.pick.score) return b.clip.pick.score - a.clip.pick.score;
          return a.sourceIndex !== b.sourceIndex ? a.sourceIndex - b.sourceIndex : a.index - b.index;
        })
        .forEach(append);
      selectedEntries = chosen.sort((a, b) =>
        a.sourceIndex !== b.sourceIndex ? a.sourceIndex - b.sourceIndex : a.index - b.index
      );
    } else {
      const chosen: CatalogEntry[] = [];
      const chosenKeys = new Set<string>();
      const append = (e: CatalogEntry) => {
        if (chosen.length < MAX_DIRECTOR_CATALOG_CLIPS && !chosenKeys.has(e.key)) {
          chosenKeys.add(e.key);
          chosen.push(e);
        }
      };
      const nonRes = entries.filter((e) => e.clip.pick.role !== 'resolution');
      const bestPerEp: CatalogEntry[] = [];
      const seenSrc = new Set<string>();
      for (const e of nonRes) {
        if (seenSrc.has(e.sourceID)) continue;
        seenSrc.add(e.sourceID);
        const epGroup = nonRes.filter((x) => x.sourceID === e.sourceID);
        const best = epGroup.sort((a, b) =>
          b.clip.pick.score !== a.clip.pick.score ? b.clip.pick.score - a.clip.pick.score : a.index - b.index
        )[0];
        if (best) bestPerEp.push(best);
      }
      if (bestPerEp.length > 40) {
        const earliestHook = nonRes.find((e) => e.clip.pick.role === 'hook');
        if (earliestHook) append(earliestHook);
        const bestCliff = nonRes
          .filter((e) => e.clip.pick.role === 'cliffhanger')
          .sort((a, b) => b.clip.pick.score - a.clip.pick.score)[0];
        if (bestCliff) append(bestCliff);
        bestPerEp
          .sort((a, b) =>
            b.clip.pick.score !== a.clip.pick.score
              ? b.clip.pick.score - a.clip.pick.score
              : a.sourceIndex - b.sourceIndex
          )
          .slice(0, 40)
          .forEach(append);
      } else {
        bestPerEp.forEach(append);
      }
      nonRes
        .filter((e) => !chosenKeys.has(e.key))
        .sort((a, b) =>
          b.clip.pick.score !== a.clip.pick.score
            ? b.clip.pick.score - a.clip.pick.score
            : a.sourceIndex !== b.sourceIndex
              ? a.sourceIndex - b.sourceIndex
              : a.index - b.index
        )
        .forEach(append);
      if (chosen.length < MAX_DIRECTOR_CATALOG_CLIPS) {
        entries
          .filter((e) => !chosenKeys.has(e.key))
          .sort((a, b) =>
            b.clip.pick.score !== a.clip.pick.score
              ? b.clip.pick.score - a.clip.pick.score
              : a.sourceIndex !== b.sourceIndex
                ? a.sourceIndex - b.sourceIndex
                : a.index - b.index
          )
          .forEach(append);
      }
      selectedEntries = chosen.sort((a, b) =>
        a.sourceIndex !== b.sourceIndex ? a.sourceIndex - b.sourceIndex : a.index - b.index
      );
    }

    const roleLabels: Record<string, string> = {
      hook: '强钩子',
      conflict: '冲突推进',
      climax: '爽点爆发',
      cliffhanger: '悬念卡点',
      resolution: '结局揭晓'
    };
    const catalogLines = selectedEntries.map((entry) => {
      const clip = entry.clip;
      const reason = clip.pick.reason.length > 64 ? `${clip.pick.reason.slice(0, 64)}…` : clip.pick.reason;
      return `${entry.key} | 第${entry.episode}集 ${clipLength(clip).toFixed(1)}s | 定位:${clip.pick.role}(${roleLabels[clip.pick.role] ?? '冲突推进'}) | 评分:${clip.pick.score} | 类型:${clip.pick.kind} | 理由:${reason}`;
    });

    const focusStyle = normalizeDramaFocusStyle(project.focusStyle);
    const focusProfile = DRAMA_FOCUS_STYLE_PROFILES[focusStyle];
    const [plan1, plan2, plan3] = focusProfile.directorPlans;
    const focusNote = projectEffectiveFocusInstruction(project) || '均衡综合投流高光';
    let system = '';
    if (project.candidateScope === '单集独立' && sortedSources.length === 1) {
      const ep = sortedSources[0].episode;
      system = `你是爆款海外短剧投流总编导。请仅围绕「第${ep}集」的高光片段挑选并排序，紧扣当前取材风格「${focusStyle}」，编排出 3 套差异化的单集投流成片方案（仅限本集内部片段，禁止剧透结局）。
严格规则：
1. 第一套为「第${ep}集 · ${plan1.name}」：${plan1.focus}；绝对禁止把结局揭晓(resolution)放入方案剧透！
2. 第二套为「第${ep}集 · ${plan2.name}」：${plan2.focus}。
3. 第三套为「第${ep}集 · ${plan3.name}」：${plan3.focus}。
4. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
5. 输出严格 JSON：{"plans":[{"title":"第${ep}集 · 方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E${ep}-0","E${ep}-1"]}]}`;
    } else if (isMultiSingleMode) {
      const preferChrono = (project.preferredCutStyle ?? '顺剪') === '顺剪';
      const styleRule = preferChrono
        ? `每套方案内部必须严格按该集原片时间先后顺剪串联，围绕「${focusStyle}」优先保留最贴合风格的高分片段还原主线节奏。`
        : `每套方案内部采用「${focusStyle}」投流剪法：强钩子(hook)或风格核心爆点开场，避免剧透结局(resolution)，并在高能爆点或悬念卡点(cliffhanger)处收尾。`;
      const epList = sortedSources.map((s) => `第${s.episode}集`).join('、');
      system = `你是爆款海外短剧投流总编导。用户已勾选 ${sortedSources.length} 集（${epList}），当前处于「单集独立成片」模式，取材风格为「${focusStyle}」。
请为输入的每一集各自独立编排 1 套单集投流成片方案（共 ${sortedSources.length} 套）。
严格规则：
1. 每一套方案的 keys 必须 100% 来自同一集（例如全为 E1-* 或全为 E2-*），绝对禁止将不同集的片段混入同一套方案！
2. ${styleRule}
3. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
4. 请按集数从低到高输出 ${sortedSources.length} 套方案，输出严格 JSON：{"plans":[{"title":"第1集 · 方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E1-0","E1-1"]}]}`;
    } else {
      system = `你是爆款海外短剧投流总编导。请从给定分集高光片段池中挑选并排序，紧扣当前取材风格「${focusStyle}」，编排出 3 套适合信息流投放的跨集混剪方案。
严格规则：
1. 第一套为「${plan1.name}」：${plan1.focus}；绝对禁止把结局揭晓(resolution)或和解片段放在混剪里剧透！
2. 第二套为「${plan2.name}」：${plan2.focus}。
3. 第三套为「${plan3.name}」：${plan3.focus}。
4. 当输入包含多个剧集且目标时长允许时，每套方案应尽量均衡覆盖所选各集的核心高光（串联前集钩子/铺垫 → 中段冲突 → 后集悬念卡点），避免只挑单集片段而遗漏其他已选集数。
5. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
6. 输出严格 JSON：{"plans":[{"title":"方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E2-0","E1-1"]}]}`;
    }

    const user = `剧目：${project.name}\n目标成片时长：${Math.round(project.target)} 秒\n投流侧重：\n${focusNote}\n可用分集高光片段：\n${catalogLines.join('\n')}`;

    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const est = bailianVision
      ? bailianEstimateVisionRequest(bailianVision, user, 0, {
          customPricing: customVisionPricing,
          systemText: system
        })
      : AIService.estimateVisionCost(user, 0, {
          provider: magpieVision ? 'Magpie' : 'OpenAI',
          model: magpieVision ? magpieVision.model : openAIVision.model,
          customPricing: customVisionPricing,
          systemText: system
        });
    await allow(est);

    const directorMaxTokens = isMultiSingleMode
      ? Math.min(8192, Math.max(2400, sortedSources.length * 220))
      : 2400;
    const res = await this.completeTextJSON({
      system,
      user,
      key: gptKey,
      bailianVision,
      magpieVision,
      openAIVision,
      customVisionPricing,
      maxTokens: directorMaxTokens,
      signal
    });
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');

    const decoded = decodeJSONObject<{
      plans?: Array<{ title?: unknown; subtitle?: unknown; badge?: unknown; keys?: unknown }>;
    }>(res.text);
    if (!decoded || !Array.isArray(decoded.plans)) {
      if (res.input > 0 || res.output > 0 || res.cost > 0) {
        throw new TruncatedUsageError('AI 编导方案格式无法解析。', {
          input: res.input,
          output: res.output,
          cost: res.cost
        });
      }
      throw new Error('AI 编导方案格式无法解析。');
    }

    const candidates: MontageCandidate[] = [];
    if (isMultiSingleMode) {
      const preferChrono = (project.preferredCutStyle ?? '顺剪') === '顺剪';
      const perSourcePlan = new Map<string, MontageCandidate>();
      for (const plan of decoded.plans) {
        if (!plan || typeof plan !== 'object' || !Array.isArray(plan.keys)) continue;
        const used = new Set<string>();
        let ownerID: string | null = null;
        const clips: Clip[] = [];
        for (const rawKey of plan.keys) {
          if (typeof rawKey !== 'string') continue;
          const trimmed = rawKey.trim();
          const match = keyMap.get(trimmed);
          if (!match) continue;
          if (!ownerID) ownerID = match.source;
          if (match.source !== ownerID || used.has(trimmed)) continue;
          used.add(trimmed);
          clips.push({
            id: crypto.randomUUID().toUpperCase(),
            source: match.source,
            audio: match.audio,
            pick: { ...match.pick }
          });
        }
        if (!ownerID || clips.length === 0 || perSourcePlan.has(ownerID)) continue;
        if (preferChrono) clips.sort((a, b) => a.pick.start - b.pick.start);
        const ep = sortedSources.find((s) => s.id === ownerID)?.episode ?? 1;
        const rawTitle = String(plan.title ?? '').trim() || (preferChrono ? '顺剪独立版' : '投流独立版');
        const finalTitle = hasEpisodeMarker(rawTitle, ep) ? rawTitle : `第${ep}集 · ${rawTitle}`;
        perSourcePlan.set(ownerID, {
          id: crypto.randomUUID().toUpperCase(),
          title: finalTitle,
          subtitle: String(plan.subtitle ?? '').trim() || `仅取第 ${ep} 集高光，独立编排成片`,
          badge: formatAIBadge(
            typeof plan.badge === 'string' ? plan.badge : undefined,
            preferChrono ? 'AI·单集顺剪' : 'AI单集'
          ),
          style: preferChrono ? '顺剪' : '混剪',
          score: Math.round(clips.reduce((s, c) => s + c.pick.score, 0) / clips.length),
          clips,
          createdAt: Date.now()
        });
      }
      if (perSourcePlan.size === 0) {
        if (res.input > 0 || res.output > 0 || res.cost > 0) {
          throw new TruncatedUsageError('AI 编导未返回有效片段编排。', {
            input: res.input,
            output: res.output,
            cost: res.cost
          });
        }
        throw new Error('AI 编导未返回有效片段编排。');
      }
      for (const src of sortedSources) {
        const aiCand = perSourcePlan.get(src.id);
        if (aiCand) {
          candidates.push(aiCand);
        } else {
          const local = buildMontageCandidates(project, project.variationCounter, new Set([src.id]));
          const fb = local.find((c) => (preferChrono ? c.style === '顺剪' : c.style === '混剪')) ?? local[0];
          if (fb) candidates.push(fb);
        }
      }
      return { candidates, input: res.input, output: res.output, cost: res.cost };
    }

    const seenSig = new Set<string>();
    const singleOnly =
      project.candidateScope === '单集独立' && sortedSources.length === 1 ? sortedSources[0] : null;
    for (const plan of decoded.plans) {
      if (!plan || typeof plan !== 'object' || !Array.isArray(plan.keys)) continue;
      const used = new Set<string>();
      const clips: Clip[] = [];
      for (const rawKey of plan.keys) {
        if (typeof rawKey !== 'string') continue;
        const trimmed = rawKey.trim();
        if (used.has(trimmed)) continue;
        const match = keyMap.get(trimmed);
        if (!match) continue;
        if (singleOnly && match.source !== singleOnly.id) continue;
        used.add(trimmed);
        clips.push({
          id: crypto.randomUUID().toUpperCase(),
          source: match.source,
          audio: match.audio,
          pick: { ...match.pick }
        });
      }
      if (clips.length === 0) continue;
      const sig = clips.map((c) => `${c.source}:${c.pick.start}:${c.pick.end}`).join('|');
      if (seenSig.has(sig)) continue;
      seenSig.add(sig);

      let title = String(plan.title ?? '').trim() || 'AI 编导方案';
      if (singleOnly && !hasEpisodeMarker(title, singleOnly.episode)) {
        title = `第${singleOnly.episode}集 · ${title}`;
      }
      candidates.push({
        id: crypto.randomUUID().toUpperCase(),
        title,
        subtitle:
          String(plan.subtitle ?? '').trim() ||
          (singleOnly ? '本集人物主线连贯编排' : '跨集人物主线连贯编排'),
        badge: formatAIBadge(typeof plan.badge === 'string' ? plan.badge : undefined, 'AI编导'),
        style: '混剪',
        score: Math.round(clips.reduce((s, c) => s + c.pick.score, 0) / clips.length),
        clips,
        createdAt: Date.now()
      });
    }

    if (candidates.length === 0) {
      if (res.input > 0 || res.output > 0 || res.cost > 0) {
        throw new TruncatedUsageError('AI 编导未返回有效片段编排。', {
          input: res.input,
          output: res.output,
          cost: res.cost
        });
      }
      throw new Error('AI 编导未返回有效片段编排。');
    }
    if (singleOnly) {
      const chrono = buildChronologicalCandidate(project, [singleOnly], `第${singleOnly.episode}集 · `);
      if (chrono) candidates.push(chrono);
    } else {
      const chrono = buildChronologicalCandidate(project, sortedSources);
      if (chrono) candidates.push(chrono);
    }
    return { candidates, input: res.input, output: res.output, cost: res.cost };
  }

  async polishFocusPrompt(params: {
    focusStyle: DramaFocusStyle;
    draft: string;
    storyContext?: string;
    gptKey: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision?: OpenAISettings;
    customVisionPricing?: CustomVisionPricing | null;
    signal?: AbortSignal;
  }): Promise<{ polished: string; usedAI: boolean; input: number; output: number; cost: number }> {
    const focusStyle = normalizeDramaFocusStyle(params.focusStyle);
    const profile = DRAMA_FOCUS_STYLE_PROFILES[focusStyle];
    const draft = params.draft.trim();
    const storyCtx = (params.storyContext ?? '').trim();

    const bailianVision = params.bailianVision ?? null;
    const magpieVision = params.magpieVision ?? null;
    const openAIVision = params.openAIVision ?? { baseURL: 'https://api.openai.com/v1', model: 'gpt-5.4-mini' };
    const hasCloudCreds = Boolean(magpieVision || params.gptKey.trim());

    if (!hasCloudCreds) {
      return {
        polished: localPolishFocusPrompt({ focusStyle, draft, storyContext: storyCtx }),
        usedAI: false,
        input: 0,
        output: 0,
        cost: 0
      };
    }

    if (bailianVision) validateBailianWorkspace(bailianVision);
    if (magpieVision) validateMagpieSettings(magpieVision);
    if (!magpieVision && !bailianVision) validateOpenAISettings(openAIVision);

    const system =
      '你是资深海外短剧投流剪辑指令专家。请把用户的选段想法润色为精准、可执行、可直接喂给 AI 审片模型的简明指令（总字数控制在 90-170 字，纯中文，不要 Markdown 标题或多余解释）。' +
      '内容须紧扣四大要素：1) 明确核心抓点（具象事件/台词/道具/反应动作）；2) 明确起止切点要求（完整对白、不剧透或卡点位置）；3) 明确排除项（如回忆/过场/平淡日常）；4) 单段时长或节奏偏好。' +
      '严格输出 JSON：{"prompt":"润色后的完整选段指令"}。';

    const user = [
      `当前爆款取材风格：${focusStyle}（${profile.subtitle}）`,
      storyCtx ? `剧集人物背景：${storyCtx}` : '',
      draft ? `用户原始需求：${draft}` : '用户未输入草稿，请基于该风格生成一段高转化实战选段指令。'
    ]
      .filter(Boolean)
      .join('\n');

    let res: { text: string; input: number; output: number; cost: number };
    try {
      res = await this.completeTextJSON({
        system,
        user,
        key: params.gptKey,
        bailianVision,
        magpieVision,
        openAIVision,
        customVisionPricing: params.customVisionPricing,
        maxTokens: 500,
        signal: params.signal
      });
    } catch (err) {
      if (err instanceof TruncatedUsageError) {
        return {
          polished: localPolishFocusPrompt({ focusStyle, draft, storyContext: storyCtx }),
          usedAI: false,
          input: err.input,
          output: err.output,
          cost: err.cost
        };
      }
      throw err;
    }

    const decoded = decodeJSONObject<{ prompt?: unknown }>(res.text);
    const polished = String(decoded?.prompt ?? '').trim();
    if (!polished) {
      return {
        polished: localPolishFocusPrompt({ focusStyle, draft, storyContext: storyCtx }),
        usedAI: false,
        input: res.input,
        output: res.output,
        cost: res.cost
      };
    }
    return {
      polished,
      usedAI: true,
      input: res.input,
      output: res.output,
      cost: res.cost
    };
  }
}
