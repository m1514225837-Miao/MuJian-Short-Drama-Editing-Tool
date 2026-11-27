import crypto from 'node:crypto';
import type {
  BailianWorkspace,
  Clip,
  Dialogue,
  DramaFocusStyle,
  MagpieSettings,
  MontageCandidate,
  OpenAISettings,
  Pick,
  Project,
  Source,
  WhisperSettings
} from '../shared/types';
import { DRAMA_FOCUS_DIRECTIVES } from '../shared/types';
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
  ContentInspectionError,
  MagpieService,
  WhisperService,
  bailianEstimateASR,
  bailianEstimateVisionRequest,
  bailianVisionWindowEstimate,
  decodeJSONObject,
  validateBailianWorkspace,
  validateMagpieSettings,
  validateOpenAISettings,
  voiceResultToDialogue
} from './ai-providers';
import { computeSilenceChunkLength, extractAudioFLAC, extractFrameJPEG } from './media-engine';

const WINDOW_LENGTH = 150.0;
const WINDOW_OVERLAP = 30.0;
const MAX_DIRECTOR_CATALOG_CLIPS = 80;

export function estimateVoiceCost(seconds: number, groqRatePerHour = 0.04): number {
  return (Math.max(10, seconds) * groqRatePerHour) / 3600.0;
}

export function estimateSourceAnalysis(params: {
  source: Source;
  bailian?: BailianWorkspace | null;
  bailianVision?: BailianWorkspace | null;
  localWhisper?: boolean;
  groqRatePerHour?: number;
}): { voice: number; vision: number } {
  const { source, bailian, bailianVision, localWhisper = false, groqRatePerHour = 0.04 } = params;
  if (source.highlights != null) return { voice: 0, vision: 0 };

  const remaining = Math.max(
    0,
    source.duration - source.through - (source.bailianTask?.length ?? 0)
  );
  const visualRemaining = Math.max(0, source.duration - source.visualThrough);
  const windows =
    visualRemaining <= 0
      ? 0
      : visualRemaining <= WINDOW_LENGTH
        ? 1
        : 1 + Math.ceil((visualRemaining - WINDOW_LENGTH) / (WINDOW_LENGTH - WINDOW_OVERLAP));

  const voice =
    source.audio != null && remaining > 0 && !localWhisper
      ? bailian
        ? bailianEstimateASR(bailian, remaining)
        : estimateVoiceCost(remaining, groqRatePerHour)
      : 0;

  const vision =
    windows * (bailianVision ? bailianVisionWindowEstimate(bailianVision) : 0.032);
  return { voice, vision };
}

export function projectEffectiveFocusInstruction(project: {
  focusStyle: DramaFocusStyle;
  customFocusPrompt: string;
}): string {
  const parts: string[] = [];
  const directive = DRAMA_FOCUS_DIRECTIVES[project.focusStyle];
  if (directive) parts.push(`【${project.focusStyle}】${directive}`);
  const custom = project.customFocusPrompt.trim();
  if (custom) parts.push(`用户补充选段要求：${custom}`);
  return parts.join(' ');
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
    frames: Array<{ second: number; data: Buffer }>;
    key: string;
    bailianVision?: BailianWorkspace | null;
    magpieVision?: MagpieSettings | null;
    openAIVision: OpenAISettings;
    signal?: AbortSignal;
  }) {
    if (params.bailianVision) {
      return await new BailianService(this.service, params.bailianVision, params.key).judge(
        params.prompt,
        params.frames,
        params.signal
      );
    }
    if (params.magpieVision) {
      return await new MagpieService(this.service, params.magpieVision, params.key).judge(
        params.prompt,
        params.frames,
        params.signal
      );
    }
    return await this.service.judgeOpenAI({
      prompt: params.prompt,
      frames: params.frames,
      key: params.key,
      openAI: params.openAIVision,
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
    maxTokens?: number;
    signal?: AbortSignal;
  }) {
    if (params.bailianVision) {
      return await new BailianService(this.service, params.bailianVision, params.key).completeTextJSON(
        params.system,
        params.user,
        params.maxTokens ?? 2400,
        params.signal
      );
    }
    if (params.magpieVision) {
      return await new MagpieService(this.service, params.magpieVision, params.key).completeTextJSON(
        params.system,
        params.user,
        params.maxTokens ?? 2400,
        params.signal
      );
    }
    return await this.service.completeTextJSONOpenAI({
      system: params.system,
      user: params.user,
      key: params.key,
      openAI: params.openAIVision,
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
    const deadline = Date.now() + 300_000;
    while (true) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      await allow(0);
      const res = await client.pollASRResult(taskID, signal);
      if (res) return res;
      if (Date.now() >= deadline) break;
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
    bailian?: BailianWorkspace | null;
    localWhisper?: WhisperSettings | null;
    whisperModelsFolder?: string;
    signal?: AbortSignal;
    onProgress?: (label: string) => void;
  }): Promise<Dialogue[]> {
    const {
      filePath,
      duration,
      audioStreamIndex,
      forcedLanguage = '',
      voiceKey,
      groqModel = 'whisper-large-v3-turbo',
      bailian = null,
      localWhisper = null,
      whisperModelsFolder,
      signal,
      onProgress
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

    const noopAllow = async () => {};
    let cursor = 0;
    const allLines: Dialogue[] = [];

    while (cursor < duration - 0.02) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const length = await computeSilenceChunkLength(pseudoSource, cursor, signal);
      if (length <= 0.05) break;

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
        const audio = await extractAudioFLAC(pseudoSource, cursor, length, signal);
        const id = await client.submitASR(audio, forcedLanguage, signal);
        onProgress?.(`已提交百炼识别字幕（${clock(cursor)} / ${clock(duration)}）`);
        result = await this.waitForBailian(client, id, noopAllow, signal);
      } else {
        const audio = await extractAudioFLAC(pseudoSource, cursor, length, signal);
        result = await this.service.transcribeGroq({
          audio,
          language: forcedLanguage,
          key: voiceKey,
          model: groqModel,
          signal
        });
      }

      const { lines } = voiceResultToDialogue(result, cursor, length);
      allLines.push(...lines);
      cursor = Math.min(duration, cursor + length);
    }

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
    localWhisper?: WhisperSettings | null;
    whisperModelsFolder?: string;
    focusInstruction?: string;
    signal?: AbortSignal;
    save: (source: Source, status: string) => void | Promise<void>;
    allow: (nextCost: number) => Promise<void>;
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
      localWhisper = null,
      whisperModelsFolder,
      focusInstruction = '',
      signal,
      save,
      allow
    } = params;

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

    // Stage A: Audio Transcription
    while (source.audio != null && source.through < source.duration - 0.001) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const start = source.through;
      let length: number;
      if (source.bailianTask && bailian &&
          source.bailianTask.workspace.region === bailian.region &&
          source.bailianTask.workspace.id === bailian.id) {
        length = source.bailianTask.length;
      } else {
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
      const context = `素材区间 ${start} 到 ${end} 秒。原文台词：\n${lines}`;
      const trimmedFocus = focusInstruction.trim();
      const styleHint = trimmedFocus ? `\n选段风格与侧重：${trimmedFocus}` : '';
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

        try {
          const est = bailianVision
            ? bailianEstimateVisionRequest(bailianVision, prompt1, 0)
            : AIService.estimateVisionCost(prompt1, 0);
          await allow(est);
          const j = await this.judge({
            prompt: prompt1,
            frames: [],
            key: gptKey,
            bailianVision,
            magpieVision,
            openAIVision,
            signal
          });
          rawProposed = j.picks;
          inputTok = j.input;
          outputTok = j.output;
          totalCost = j.cost;
        } catch (err) {
          if (err instanceof ContentInspectionError) {
            textFiltered = true;
            const mid = Math.floor(dialogue.length / 2);
            const halves =
              mid > 0 ? [dialogue.slice(0, mid), dialogue.slice(mid)] : [];
            for (const half of halves) {
              if (half.length === 0) continue;
              const subLines = half
                .map((seg) => `${seg.start.toFixed(2)}–${seg.end.toFixed(2)} ${seg.text}`)
                .join('\n');
              const subPrompt = `素材区间 ${start} 到 ${end} 秒。原文台词：\n${subLines}\n根据台词提出候选。`;
              try {
                const est = bailianVision
                  ? bailianEstimateVisionRequest(bailianVision, subPrompt, 0)
                  : AIService.estimateVisionCost(subPrompt, 0);
                await allow(est);
                const subJ = await this.judge({
                  prompt: subPrompt,
                  frames: [],
                  key: gptKey,
                  bailianVision,
                  magpieVision,
                  openAIVision,
                  signal
                });
                rawProposed.push(...subJ.picks);
                inputTok += subJ.input;
                outputTok += subJ.output;
                totalCost += subJ.cost;
              } catch (subErr) {
                if (!(subErr instanceof ContentInspectionError)) throw subErr;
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

      // Pass 2: Frame Sampling & Visual Review
      const stamps: number[] = [];
      for (const pick of candidates) {
        for (const frac of [0.12, 0.5, 0.88]) {
          stamps.push(pick.start + (pick.end - pick.start) * frac);
        }
      }
      const samples = Math.max(1, Math.ceil((end - start) / 15.0));
      for (let i = 0; i < samples; i++) {
        const second = start + ((end - start) * (i + 0.5)) / samples;
        const insideCandidate = candidates.some((p) => second >= p.start && second <= p.end);
        if (!insideCandidate) stamps.push(second);
      }

      const uniqueTimes = Array.from(
        new Set(
          stamps.map((s) => {
            const clamped = Math.max(0, Math.min(Math.max(0, source.duration - 0.12), s));
            return Math.floor(clamped * 10) / 10;
          })
        )
      ).sort((a, b) => a - b);

      const frames: Array<{ second: number; data: Buffer }> = [];
      for (const t of uniqueTimes) {
        if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
        let jpg = await extractFrameJPEG(source, t, signal);
        if (jpg.length === 0 && t > 0.2) {
          jpg = await extractFrameJPEG(source, Math.max(0, t - 0.25), signal);
        }
        if (jpg.length > 0) {
          frames.push({ second: t, data: jpg });
        }
      }
      if (uniqueTimes.length > 0 && frames.length === 0) {
        throw new Error('无法读取候选画面，请检查素材是否损坏。');
      }

      const proposalsJSON = JSON.stringify(candidates);
      const baseContext = textFiltered ? `素材区间 ${start} 到 ${end} 秒。` : context;
      const prompt2 = `${baseContext}\n候选：${proposalsJSON}。结合对应时间的图片复核，并寻找无对白的剧情反转。给出最终建议。${styleHint}${revisionHint}`;
      await save(source, `正在抽取画面并复核高光（${clock(start)}–${clock(end)}）`);

      let picks2: Pick[] = [];
      let input2 = 0;
      let output2 = 0;
      let cost2 = 0;

      try {
        const est = bailianVision
          ? bailianEstimateVisionRequest(bailianVision, prompt2, frames.length)
          : AIService.estimateVisionCost(prompt2, frames.length);
        await allow(est);
        const j2 = await this.judge({
          prompt: prompt2,
          frames,
          key: gptKey,
          bailianVision,
          magpieVision,
          openAIVision,
          signal
        });
        picks2 = j2.picks;
        input2 = j2.input;
        output2 = j2.output;
        cost2 = j2.cost;
      } catch (err) {
        if (err instanceof ContentInspectionError) {
          if (candidates.length > 0) {
            picks2 = candidates;
          } else if (frames.length > 1) {
            const half = Math.floor(frames.length / 2);
            for (const subFrames of [frames.slice(0, half), frames.slice(half)]) {
              if (subFrames.length === 0) continue;
              const subPrompt = `素材区间 ${start} 到 ${end} 秒。结合对应时间的图片寻找剧情冲突与反转，给出最终建议。`;
              try {
                const est = bailianVision
                  ? bailianEstimateVisionRequest(bailianVision, subPrompt, subFrames.length)
                  : AIService.estimateVisionCost(subPrompt, subFrames.length);
                await allow(est);
                const sj = await this.judge({
                  prompt: subPrompt,
                  frames: subFrames,
                  key: gptKey,
                  bailianVision,
                  magpieVision,
                  openAIVision,
                  signal
                });
                picks2.push(...sj.picks);
                input2 += sj.input;
                output2 += sj.output;
                cost2 += sj.cost;
              } catch (subErr) {
                if (!(subErr instanceof ContentInspectionError)) throw subErr;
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
    signal?: AbortSignal;
    save: (source: Source, status: string) => void | Promise<void>;
    allow: (cost: number) => Promise<void>;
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
        ? bailianEstimateVisionRequest(bailianVision, user, 0)
        : AIService.estimateVisionCost(user, 0);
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
          maxTokens: 2400,
          signal: params.signal
        });
      } catch (err) {
        if (err instanceof ContentInspectionError) {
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
    };

    for (let offset = 0; offset < pendingIndices.length; offset += batchSize) {
      if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const chunk = pendingIndices.slice(offset, offset + batchSize);
      await translateChunk(chunk);
      await params.save(
        source,
        `正在翻译为${label}（${Math.min(offset + chunk.length, pendingIndices.length)}/${pendingIndices.length} 句）`
      );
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
    signal?: AbortSignal;
    allow: (cost: number) => Promise<void>;
  }): Promise<{ candidates: MontageCandidate[]; input: number; output: number; cost: number }> {
    const { project, allowedSourceIDs = null, gptKey, bailianVision = null, magpieVision = null, signal, allow } = params;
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

    const focusNote = projectEffectiveFocusInstruction(project) || '均衡综合投流高光';
    let system = '';
    if (project.candidateScope === '单集独立' && sortedSources.length === 1) {
      const ep = sortedSources[0].episode;
      system = `你是爆款海外短剧投流总编导。请仅围绕「第${ep}集」的高光片段挑选并排序，编排出 3 套差异化的单集投流成片方案（仅限本集内部片段，禁止剧透结局）。
严格规则：
1. 第一套为「第${ep}集 · 投流悬念留钩版」：前3-8秒用强钩子(hook)或高爆冲突开场吸引停留，最后停在「cliffhanger(悬念卡点)」或重大反转前夕，绝对禁止把结局揭晓(resolution)放入方案剧透！
2. 另外两套分别侧重「第${ep}集 · 爽点打脸高燃版」与「第${ep}集 · 紧凑快节奏版」。
3. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
4. 输出严格 JSON：{"plans":[{"title":"第${ep}集 · 方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E${ep}-0","E${ep}-1"]}]}`;
    } else if (isMultiSingleMode) {
      const preferChrono = (project.preferredCutStyle ?? '顺剪') === '顺剪';
      const styleRule = preferChrono
        ? '每套方案内部必须严格按该集原片时间先后顺剪串联，还原主线剧情节奏。'
        : '每套方案内部采用投流剪法：强钩子(hook)或高爆冲突开场，避免剧透结局(resolution)，并在高能爆点或悬念卡点(cliffhanger)处收尾。';
      const epList = sortedSources.map((s) => `第${s.episode}集`).join('、');
      system = `你是爆款海外短剧投流总编导。用户已勾选 ${sortedSources.length} 集（${epList}），当前处于「单集独立成片」模式。
请为输入的每一集各自独立编排 1 套单集投流成片方案（共 ${sortedSources.length} 套）。
严格规则：
1. 每一套方案的 keys 必须 100% 来自同一集（例如全为 E1-* 或全为 E2-*），绝对禁止将不同集的片段混入同一套方案！
2. ${styleRule}
3. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
4. 请按集数从低到高输出 ${sortedSources.length} 套方案，输出严格 JSON：{"plans":[{"title":"第1集 · 方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E1-0","E1-1"]}]}`;
    } else {
      system = `你是爆款海外短剧投流总编导。请从给定分集高光片段池中挑选并排序，编排出 3 套适合信息流投放的跨集混剪方案。
严格规则：
1. 第一套必须是「投流悬念留钩版」：前3-8秒用强钩子(hook)或高爆冲突开场吸引停留，中段保持人物冲突主线因果连贯，最后一段必须停在「cliffhanger(悬念卡点)」或重大反转前夕，绝对禁止把结局揭晓(resolution)或和解片段放在混剪里剧透！
2. 另外两套分别侧重「爽点打脸连贯版」与「紧凑快节奏吸睛版」。
3. 当输入包含多个剧集且目标时长允许时，每套方案应尽量均衡覆盖所选各集的核心高光（串联前集钩子/铺垫 → 中段冲突 → 后集悬念卡点），避免只挑单集片段而遗漏其他已选集数。
4. 每套所选片段总时长尽量贴近目标时长（${Math.round(project.target)} 秒，允许偏差 ±25%），keys 数组只能使用输入的片段编号且同一套内不可重复。
5. 输出严格 JSON：{"plans":[{"title":"方案名","subtitle":"18字内卖点说明","badge":"2-4字标签","keys":["E2-0","E1-1"]}]}`;
    }

    const user = `剧目：${project.name}\n目标成片时长：${Math.round(project.target)} 秒\n投流侧重：${focusNote}\n可用分集高光片段：\n${catalogLines.join('\n')}`;

    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    const est = bailianVision
      ? bailianEstimateVisionRequest(bailianVision, user, 0)
      : AIService.estimateVisionCost(user, 0);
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
      maxTokens: directorMaxTokens,
      signal
    });
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');

    const decoded = decodeJSONObject<{
      plans?: Array<{ title?: unknown; subtitle?: unknown; badge?: unknown; keys?: unknown }>;
    }>(res.text);
    if (!decoded || !Array.isArray(decoded.plans)) {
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
      if (perSourcePlan.size === 0) throw new Error('AI 编导未返回有效片段编排。');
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

    if (candidates.length === 0) throw new Error('AI 编导未返回有效片段编排。');
    if (singleOnly) {
      const chrono = buildChronologicalCandidate(project, [singleOnly], `第${singleOnly.episode}集 · `);
      if (chrono) candidates.push(chrono);
    } else {
      const chrono = buildChronologicalCandidate(project, sortedSources);
      if (chrono) candidates.push(chrono);
    }
    return { candidates, input: res.input, output: res.output, cost: res.cost };
  }
}
