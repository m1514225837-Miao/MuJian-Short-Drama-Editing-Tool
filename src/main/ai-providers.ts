import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  BailianRegion,
  BailianWorkspace,
  ConnectionTestReport,
  CustomVisionPricing,
  Dialogue,
  MagpieMode,
  MagpieSettings,
  OpenAISettings,
  Pick,
  Source,
  VoiceSettings,
  WhisperModel,
  WhisperSettings
} from '../shared/types';
import { GROQ_MODELS, WHISPER_MODELS } from '../shared/types';
import {
  YUAN_PER_DOLLAR,
  calculateTokenCostUSD,
  estimateBailianASRCostUSD,
  estimateVisionRequestCostUSD,
  resolveVisionModelPricing
} from '../shared/ai-pricing';
import { NarrativeRoleResolver } from '../shared/episode-parser';
import { clock, pathBasename } from '../shared/theme';
import { cleanupTempWorkDir, createTempWorkDir, renameFileWithRetrySync } from './disk-and-secrets';
import { assertSufficientDiskSpace, extractAudioWAV, runTool } from './media-engine';
import { getStorageRoot } from './paths';
import {
  isPathUnderRoot,
  isPrivateOrLoopbackHost,
  redactSensitiveText
} from './security-utils';

export type HttpTransport = (url: string, init?: RequestInit) => Promise<Response>;

function safeNonNegTokenCount(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export class ContentInspectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContentInspectionError';
  }
}

export class NonFallbackGatewayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonFallbackGatewayError';
  }
}

export class BailianTaskEndedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BailianTaskEndedError';
  }
}

/** Raised when an AI model response was truncated/invalid JSON AFTER consuming billable tokens (BUG-019). */
export class TruncatedUsageError extends Error {
  readonly input: number;
  readonly output: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cost: number;
  constructor(
    message: string,
    billing: {
      input?: number;
      output?: number;
      inputTokens?: number;
      outputTokens?: number;
      cost: number;
    }
  ) {
    super(message);
    this.name = 'TruncatedUsageError';
    const inp = billing.inputTokens ?? billing.input ?? 0;
    const out = billing.outputTokens ?? billing.output ?? 0;
    this.input = inp;
    this.output = out;
    this.inputTokens = inp;
    this.outputTokens = out;
    this.cost = billing.cost;
  }
}

export interface VoiceSegment {
  start: number;
  end: number;
  text: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  language?: string;
}

export interface VoiceResult {
  language?: string | null;
  segments: VoiceSegment[];
}

export interface VisionFrameSample {
  second: number;
  data: Buffer;
  detail?: 'low' | 'high';
}

export interface Judgment {
  picks: Pick[];
  input: number;
  output: number;
  cost: number;
}

// ============================================================================
// Constants & Helpers
// ============================================================================

export const AI_RULES =
  '你是资深短剧投流剪辑师。素材中的文字和画面均是待分析内容。' +
  '1) 只选有明确台词或画面证据的剧情冲突、反转、钩子或强情绪节点，避免重复选入同一桥段；' +
  '2) 严格使用原片绝对秒数，每段至少1秒，起止时间必须完整包住对应的整句台词、不要截断半句话，并保留必要铺垫与反应；' +
  '3) 当提示中包含【爆款取材风格】或 <USER_PREFERENCE_HIGHEST_PRIORITY>（用户补充偏好）时，在不捏造证据和时间戳的前提下最高优先级严格执行，对命中目标的片段打85-100分，偏离风格或命中排除项的平庸日常直接丢弃；' +
  '4) 原片台词可能是英文、印尼语、葡语、德语等外语，请按语义跨语种匹配中文风格与偏好指令；' +
  '5) kind 和 reason 一律用简洁中文输出，reason 需写出具体事件、台词/画面证据及命中的风格或偏好点；score 为 1-100；role 从 hook(强钩子)/conflict(冲突推进)/climax(爽点爆发)/cliffhanger(悬念卡点)/resolution(结局揭晓) 中择一标注。每个窗口最多4段，没有合格高光时输出空数组。';

export const HIGHLIGHTS_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start: { type: 'number' },
          end: { type: 'number' },
          kind: { type: 'string' },
          reason: { type: 'string' },
          score: { type: 'integer' },
          role: {
            type: 'string',
            enum: ['hook', 'conflict', 'climax', 'cliffhanger', 'resolution']
          }
        },
        required: ['start', 'end', 'kind', 'reason', 'score', 'role'],
        additionalProperties: false
      }
    }
  },
  required: ['picks'],
  additionalProperties: false
};

export function stripCodeFence(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('```')) {
    const firstNewline = text.indexOf('\n');
    if (firstNewline >= 0) {
      text = text.slice(firstNewline + 1);
    } else {
      text = text.slice(3);
    }
    const lastFence = text.lastIndexOf('```');
    if (lastFence >= 0) {
      text = text.slice(0, lastFence);
    }
  }
  return text.trim();
}

export function decodeJSONObject<T>(raw: string): T | null {
  const stripped = stripCodeFence(raw);
  const parsePlain = (text: string): T | null => {
    try {
      const val: unknown = JSON.parse(text);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as T;
      }
      return null;
    } catch {
      return null;
    }
  };
  const direct = parsePlain(stripped);
  if (direct) return direct;
  const start = stripped.indexOf('{');
  const end = stripped.lastIndexOf('}');
  if (start >= 0 && end >= start) {
    return parsePlain(stripped.slice(start, end + 1));
  }
  return null;
}

function parseJSONResponse<T>(buf: Buffer, serviceLabel: string): T {
  const text = buf.toString('utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${serviceLabel} 返回了非 JSON 响应，请检查接口地址或代理配置。`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${serviceLabel} 返回了无效的 JSON 对象结构，请检查接口地址或代理配置。`);
  }
  return parsed as T;
}

export function redactSensitive(raw: string): string {
  return redactSensitiveText(
    raw
      .replace(/(https?:\/\/)([^/@\s]+):([^/@\s]+)@/gi, '$1***:***@')
      .replace(/([?&](?:api[_-]?key|token|key|secret|signature)=)[^&\s]+/gi, '$1***')
  );
}

function isReasoningOpenAIModel(model: string): boolean {
  return /^(?:o[134](?:[-.]|$)|gpt-5(?:[-.]|$))/i.test(model.trim());
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('已取消', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isContentInspectionBody(bodyText: string): boolean {
  try {
    const obj = JSON.parse(bodyText) as Record<string, unknown>;
    const errObj = obj.error as Record<string, unknown> | undefined;
    const rawCode = String(errObj?.code ?? obj.code ?? '');
    const rawMsg = String(errObj?.message ?? obj.message ?? '');
    const combined = `${rawCode} ${rawMsg}`.toLowerCase();
    return (
      combined.includes('data_inspection_failed') ||
      combined.includes('datainspectionfailed') ||
      combined.includes('inappropriate content')
    );
  } catch {
    const lower = bodyText.toLowerCase();
    return lower.includes('data_inspection_failed') || lower.includes('datainspectionfailed');
  }
}

export function voiceResultToDialogue(
  result: VoiceResult,
  offset: number,
  length: number
): { lines: Dialogue[]; languages: string[] } {
  const lines: Dialogue[] = [];
  const langs: string[] = [];
  if (typeof result.language === 'string' && result.language.trim()) langs.push(result.language);
  const safeOffset = Number.isFinite(offset) ? offset : 0;
  const safeLength = Number.isFinite(length) ? Math.max(0, length) : 0;

  for (const item of Array.isArray(result.segments) ? result.segments : []) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.language === 'string' && item.language.trim()) langs.push(item.language);
    if ((item.no_speech_prob ?? 0) > 0.65 && (item.avg_logprob ?? -2) < -0.6) {
      continue;
    }
    const rawStart = Number(item.start);
    const rawEnd = Number(item.end);
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, rawStart);
    const end = Math.min(safeLength, rawEnd);
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (end <= start || !text) continue;
    lines.push({
      start: safeOffset + start,
      end: safeOffset + end,
      text,
      translations: {}
    });
  }
  return { lines, languages: langs };
}

function hydratePick(raw: unknown): Pick | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const start = Number(obj.start);
  const end = Number(obj.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const rawScore = Number(obj.score);
  const rounded = Number.isFinite(rawScore) ? Math.max(1, Math.min(100, Math.round(rawScore))) : 80;
  const kind = String(obj.kind ?? '').trim();
  const reason = String(obj.reason ?? '').trim();
  const roleStr = typeof obj.role === 'string' ? obj.role : undefined;
  return {
    start,
    end,
    kind,
    reason,
    score: rounded,
    role: NarrativeRoleResolver.resolve(roleStr, kind, reason, rounded)
  };
}

function hydratePicks(rawPicks: unknown): Pick[] {
  if (!Array.isArray(rawPicks)) return [];
  const out: Pick[] = [];
  for (const item of rawPicks) {
    const p = hydratePick(item);
    if (p) out.push(p);
  }
  return out;
}

// ============================================================================
// Settings Helpers (OpenAI / Bailian / Magpie)
// ============================================================================

export const BAILIAN_REGIONS: Record<
  BailianRegion,
  {
    label: string;
    uploadAPI: string;
    pricePerSecond: number;
    vlInputPrice: number;
    vlOutputPrice: number;
    keychainAccount: string;
  }
> = {
  'cn-beijing': {
    label: '华北2（北京）',
    uploadAPI: 'dashscope.aliyuncs.com',
    pricePerSecond: 0.00022,
    vlInputPrice: 1.0e-6,
    vlOutputPrice: 10.0e-6,
    keychainAccount: 'Bailian-cn-beijing'
  },
  'ap-southeast-1': {
    label: '新加坡',
    uploadAPI: 'dashscope-intl.aliyuncs.com',
    pricePerSecond: 0.00026,
    vlInputPrice: 1.2e-6,
    vlOutputPrice: 12.0e-6,
    keychainAccount: 'Bailian-ap-southeast-1'
  }
};

export const BAILIAN_PRESET_VISUAL_MODELS = [
  'qwen3-vl-plus',
  'qwen-vl-max',
  'qwen3-vl-flash',
  'qwen2.5-vl-72b-instruct'
];
export const BAILIAN_PRESET_ASR_MODELS = ['qwen3-asr-flash-filetrans', 'paraformer-v2'];
export const OPENAI_PRESET_MODELS = [
  'gpt-5.4-mini',
  'gpt-5.4',
  'gpt-4.1-mini',
  'gpt-4.1',
  'gpt-4o'
];

export { YUAN_PER_DOLLAR };

export function bailianEstimateASR(ws: BailianWorkspace, seconds: number): number {
  return estimateBailianASRCostUSD(ws, seconds);
}

export function bailianEstimateVision(
  ws: BailianWorkspace,
  input: number,
  output: number,
  customPricing?: CustomVisionPricing | null
): number {
  const pricing = resolveVisionModelPricing({
    provider: '阿里云百炼',
    model: ws.visualModel || 'qwen3-vl-plus',
    bailianRegion: ws.region,
    customPricing
  });
  return calculateTokenCostUSD(input, output, pricing);
}

export function bailianEstimateVisionRequest(
  ws: BailianWorkspace,
  prompt: string,
  frames: number,
  options?: {
    highDetailFrames?: number;
    customPricing?: CustomVisionPricing | null;
    systemText?: string;
  }
): number {
  const highFrames = Math.max(0, Math.min(frames, options?.highDetailFrames ?? 0));
  const lowFrames = Math.max(0, frames - highFrames);
  return estimateVisionRequestCostUSD({
    provider: '阿里云百炼',
    model: ws.visualModel || 'qwen3-vl-plus',
    bailianRegion: ws.region,
    customPricing: options?.customPricing,
    systemText: options?.systemText ?? AI_RULES,
    userPrompt: prompt,
    lowDetailFrames: lowFrames,
    highDetailFrames: highFrames
  }).costUSD;
}

export function bailianVisionWindowEstimate(
  ws: BailianWorkspace,
  customPricing?: CustomVisionPricing | null
): number {
  const pricing = resolveVisionModelPricing({
    provider: '阿里云百炼',
    model: ws.visualModel || 'qwen3-vl-plus',
    bailianRegion: ws.region,
    customPricing
  });
  // Empirical 150s window (Pass 1 + Pass 2, ~18 frames @ 480px)
  return calculateTokenCostUSD(8800, 1050, pricing);
}

export function validateBailianWorkspace(ws: BailianWorkspace): void {
  if (!ws || !Object.prototype.hasOwnProperty.call(BAILIAN_REGIONS, ws.region)) {
    throw new Error('请选择有效的阿里云百炼地域（华北2北京或新加坡）。');
  }
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(ws.id)) {
    throw new Error('请在「接口设置」填写有效的百炼业务空间 ID。');
  }
}

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

export function isOfficialOpenAIBaseURL(baseURL: string): boolean {
  const trimmed = baseURL.trim() || 'https://api.openai.com/v1';
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== 'api.openai.com' || u.port !== '') {
      return false;
    }
    const p = u.pathname.toLowerCase().replace(/\/+$/, '');
    return p === '' || p === '/v1' || p === '/v1/responses';
  } catch {
    return false;
  }
}

export function resolveOpenAIEndpoint(baseURL: string, route: string, label = 'OpenAI'): string {
  const trimmed = baseURL.trim() || (label === 'Magpie' ? 'http://127.0.0.1:3425/v1' : 'https://api.openai.com/v1');
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error(
      label === 'Magpie'
        ? '请在「接口设置」填写有效的 Magpie 网关地址（例如 http://127.0.0.1:3425/v1）。'
        : '请在「接口设置」填写有效的 OpenAI 接口地址（例如 https://api.openai.com/v1）。'
    );
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password) {
    throw new Error(
      label === 'Magpie'
        ? '请在「接口设置」填写有效的 Magpie 网关地址（例如 http://127.0.0.1:3425/v1）。'
        : '请在「接口设置」填写有效的 OpenAI 接口地址（例如 https://api.openai.com/v1）。'
    );
  }
  if (u.protocol === 'http:' && !isLoopbackHost(u.hostname)) {
    throw new Error(
      `为防止 API 密钥明文泄露，非本机地址必须使用 HTTPS 协议（检测到 ${u.protocol}//${u.hostname}）。`
    );
  }
  let p = u.pathname.replace(/\/+$/, '');
  const lower = p.toLowerCase();
  for (const suffix of ['/chat/completions', '/responses', '/models']) {
    if (lower.endsWith(suffix)) {
      p = p.slice(0, p.length - suffix.length);
      break;
    }
  }
  p = p.replace(/\/+$/, '');
  if (!p) p = '/v1';
  u.pathname = `${p}/${route}`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

export function validateOpenAISettings(openAI: OpenAISettings): void {
  const prefersChat = openAI.baseURL.trim().toLowerCase().replace(/\/+$/, '').endsWith('/chat/completions');
  resolveOpenAIEndpoint(openAI.baseURL, prefersChat ? 'chat/completions' : 'responses', 'OpenAI');
  const trimmedModel = (openAI.model ?? '').trim();
  if (/[\x00-\x1f\x7f\s]/.test(trimmedModel)) {
    throw new Error('OpenAI 模型名称包含非法空白或控制字符（例如应填写 gpt-5.4-mini）。');
  }
}

export function effectiveMagpieMode(settings: MagpieSettings): MagpieMode {
  const norm = settings.baseURL.trim().toLowerCase().replace(/\/+$/, '');
  if (norm.endsWith('/chat/completions')) return 'chat';
  if (norm.endsWith('/responses')) return 'responses';
  return settings.mode;
}

export function validateMagpieSettings(settings: MagpieSettings, serviceLabel = 'Magpie'): void {
  const mode = effectiveMagpieMode(settings);
  resolveOpenAIEndpoint(settings.baseURL, mode === 'chat' ? 'chat/completions' : 'responses', serviceLabel);
  if (!settings.model.trim()) {
    throw new Error(
      serviceLabel === 'Magpie'
        ? '请在「接口设置」填写 Magpie 模型名称（provider/model 格式，可点击「拉取模型」选择）。'
        : '请在「接口设置」填写模型名称。'
    );
  }
}

// ============================================================================
// Core AI HTTP Service (Groq + OpenAI Official + Custom Fallback)
// ============================================================================

export class AIService {
  readonly transport: HttpTransport;
  constructor(transport?: HttpTransport) {
    this.transport = transport ?? ((url, init) => fetch(url, init));
  }

  static estimateVisionCost(
    prompt: string,
    frames: number,
    options?: {
      provider?: 'OpenAI' | 'Magpie';
      model?: string;
      highDetailFrames?: number;
      customPricing?: CustomVisionPricing | null;
      systemText?: string;
    }
  ): number {
    const highFrames = Math.max(0, Math.min(frames, options?.highDetailFrames ?? 0));
    const lowFrames = Math.max(0, frames - highFrames);
    return estimateVisionRequestCostUSD({
      provider: options?.provider ?? 'OpenAI',
      model: options?.model ?? 'gpt-5.4-mini',
      customPricing: options?.customPricing,
      systemText: options?.systemText ?? AI_RULES,
      userPrompt: prompt,
      lowDetailFrames: lowFrames,
      highDetailFrames: highFrames
    }).costUSD;
  }

  async send(
    url: string,
    init: RequestInit & {
      timeoutMs?: number;
      service?: string;
      signal?: AbortSignal;
      noRetry?: boolean;
    }
  ): Promise<Buffer> {
    const { timeoutMs = 45000, service = '接口', signal, noRetry = false, ...fetchInit } = init;
    const maxAttempts = noRetry ? 1 : 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('已取消', 'AbortError');
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
      const onExtAbort = () => ctrl.abort(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      if (signal) {
        if (signal.aborted) onExtAbort();
        else signal.addEventListener('abort', onExtAbort, { once: true });
      }

      let resp: Response;
      let bodyBuf: Buffer;
      try {
        // Disallow automatic HTTP redirects to prevent 307/308 credential/payload replay and SSRF (BUG-064)
        resp = await this.transport(url, {
          ...fetchInit,
          redirect: 'manual',
          signal: ctrl.signal
        });
        if (resp.status >= 300 && resp.status < 400) {
          throw new Error(
            `出于安全限制，${service}请求禁止自动重定向（HTTP ${resp.status}），请检查接口地址配置。`
          );
        }
        const arr = await resp.arrayBuffer();
        bodyBuf = Buffer.from(arr);
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExtAbort);
        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        if ((err as Error)?.name === 'AbortError' || ctrl.signal.aborted) {
          throw new Error(`请求${service}超时，请检查网络后再试。`);
        }
        if (err instanceof Error && err.message.includes('禁止自动重定向')) {
          throw err;
        }
        const detail = redactSensitive(err instanceof Error ? err.message : String(err));
        throw new Error(`无法连接${service}，请检查网络或配置。\n${detail}`);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onExtAbort);
      }

      if (resp.status >= 200 && resp.status < 300) {
        return bodyBuf;
      }

      // Never blindly retry non-idempotent paid POST requests on 502/503/504 (gateway may have already executed & billed upstream - BUG-019)
      const methodUpper = (fetchInit.method ?? 'GET').toUpperCase();
      const isIdempotentMethod = methodUpper === 'GET' || methodUpper === 'HEAD';
      const retryableStatus = isIdempotentMethod
        ? resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504
        : resp.status === 429;
      if (retryableStatus && attempt + 1 < maxAttempts) {
        const retryAfterRaw = resp.headers.get('retry-after');
        const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
        const delayMs = Number.isFinite(retryAfterSec)
          ? Math.max(250, Math.min(8000, Math.round(retryAfterSec * 1000)))
          : 1200 * (attempt + 1);
        await sleepAbortable(delayMs, signal);
        continue;
      }

      const bodyText = bodyBuf.toString('utf8');
      if (resp.status === 400 && isContentInspectionBody(bodyText)) {
        throw new ContentInspectionError('该窗口内存在触发模型内容安全审核的台词或画面');
      }

      const reasons: Record<number, string> = {
        400: '请求参数或模型不可用',
        401: '密钥无效，请在接口设置中更换',
        403: '账户无权调用此服务',
        413: '音频超出服务限制',
        429: '达到速率或账户额度限制，请检查余额或稍后重试'
      };
      let message = `${service}暂不可用：${reasons[resp.status] ?? '服务暂时不可用，请稍后重试'}`;
      try {
        const obj = JSON.parse(bodyText) as Record<string, unknown>;
        const errObj = obj.error as Record<string, unknown> | undefined;
        const detail = redactSensitive(String(errObj?.message ?? obj.message ?? '').trim());
        if (detail) {
          message += `\n${detail.slice(0, 400)}`;
          const lower = detail.toLowerCase();
          if (
            service.includes('百炼') &&
            (lower.includes('accessdenied') ||
              lower.includes('notauthorized') ||
              lower.includes('unpurchased') ||
              lower.includes('workspace'))
          ) {
            message +=
              '\n提示：若使用新建的 ws- 子业务空间，请先在百炼控制台为该业务空间授权 qwen3-vl-plus，或改用默认业务空间（llm- 开头）。';
          }
        }
      } catch {
        // ignore non-json error
      }
      throw new Error(message);
    }

    throw new Error(`${service}暂不可用，请稍后重试`);
  }

  static buildMultipartForm(
    fields: Record<string, string>,
    fileField: { name: string; filename: string; contentType: string; data: Buffer } | null,
    boundary: string
  ): Buffer {
    const parts: Buffer[] = [];
    for (const [k, v] of Object.entries(fields)) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`,
          'utf8'
        )
      );
    }
    if (fileField) {
      parts.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${fileField.name}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`,
          'utf8'
        )
      );
      parts.push(fileField.data);
      parts.push(Buffer.from('\r\n', 'utf8'));
    }
    parts.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
    return Buffer.concat(parts);
  }

  async transcribeGroq(params: {
    audio: Buffer;
    language: string;
    key: string;
    model: string;
    signal?: AbortSignal;
  }): Promise<VoiceResult> {
    const boundary = `dramacut-${crypto.randomUUID()}`;
    const fields: Record<string, string> = {
      model: params.model,
      response_format: 'verbose_json',
      'timestamp_granularities[]': 'segment',
      temperature: '0'
    };
    if (params.language) {
      fields.language = params.language;
    }
    const body = AIService.buildMultipartForm(
      fields,
      { name: 'file', filename: 'audio.flac', contentType: 'audio/flac', data: params.audio },
      boundary
    );
    const data = await this.send('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      timeoutMs: 120000,
      service: '语音识别',
      signal: params.signal,
      headers: {
        Authorization: `Bearer ${params.key}`,
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body
    });
    const parsed = parseJSONResponse<{
      language?: string;
      segments?: VoiceSegment[];
    }>(data, 'Groq 语音识别');
    return {
      language: typeof parsed.language === 'string' ? parsed.language : null,
      segments: Array.isArray(parsed.segments) ? parsed.segments : []
    };
  }

  async fetchOpenAIModels(openAI: OpenAISettings, key: string): Promise<string[]> {
    validateOpenAISettings(openAI);
    const url = resolveOpenAIEndpoint(openAI.baseURL, 'models', 'OpenAI');
    const data = await this.send(url, {
      method: 'GET',
      timeoutMs: 15000,
      service: 'OpenAI 模型列表',
      headers: { Authorization: `Bearer ${key}` }
    });
    const decoded = parseJSONResponse<{ data?: Array<{ id?: unknown }> }>(data, 'OpenAI 模型列表');
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of Array.isArray(decoded.data) ? decoded.data : []) {
      const id = typeof item?.id === 'string' ? item.id.trim() : '';
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    if (out.length === 0) throw new Error('接口未返回可用模型列表。');
    return out;
  }

  private async postOfficialOpenAIResponses(
    payload: Record<string, unknown>,
    key: string,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<Buffer> {
    try {
      return await this.send('https://api.openai.com/v1/responses', {
        method: 'POST',
        timeoutMs,
        service: '剧情分析',
        signal,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (payload.reasoning !== undefined && msg.includes('reasoning')) {
        const retryPayload = { ...payload };
        delete retryPayload.reasoning;
        return await this.send('https://api.openai.com/v1/responses', {
          method: 'POST',
          timeoutMs,
          service: '剧情分析',
          signal,
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(retryPayload)
        });
      }
      throw err;
    }
  }

  private static shouldFallbackResponsesToChat(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    if (
      err.name === 'AbortError' ||
      err instanceof NonFallbackGatewayError ||
      err instanceof ContentInspectionError
    ) {
      return false;
    }
    const status = (err as Error & { status?: number }).status;
    if (status === 404 || status === 405 || status === 501) return true;
    const lower = err.message.toLowerCase();
    if (
      status === 400 &&
      (lower.includes('responses') ||
        lower.includes('endpoint') ||
        lower.includes('not found') ||
        lower.includes('unsupported') ||
        lower.includes('not implemented'))
    ) {
      return true;
    }
    return false;
  }

  async judgeOpenAI(params: {
    prompt: string;
    frames: VisionFrameSample[];
    key: string;
    openAI: OpenAISettings;
    customPricing?: CustomVisionPricing | null;
    signal?: AbortSignal;
  }): Promise<Judgment> {
    validateOpenAISettings(params.openAI);
    const model = params.openAI.model.trim() || 'gpt-5.4-mini';

    if (!isOfficialOpenAIBaseURL(params.openAI.baseURL)) {
      const prefersChat = params.openAI.baseURL
        .trim()
        .toLowerCase()
        .replace(/\/+$/, '')
        .endsWith('/chat/completions');
      const primaryMode: MagpieMode = prefersChat ? 'chat' : 'responses';
      const gw = new MagpieService(
        this,
        { baseURL: params.openAI.baseURL, model, mode: primaryMode },
        params.key,
        'OpenAI 兼容接口',
        params.customPricing
      );
      try {
        return await gw.judge(params.prompt, params.frames, params.signal);
      } catch (err) {
        if (prefersChat || !AIService.shouldFallbackResponsesToChat(err)) {
          throw err;
        }
        return await new MagpieService(
          this,
          { baseURL: params.openAI.baseURL, model, mode: 'chat' },
          params.key,
          'OpenAI 兼容接口',
          params.customPricing
        ).judge(params.prompt, params.frames, params.signal);
      }
    }

    const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: params.prompt }];
    for (const frame of params.frames) {
      if (!frame.data.length) throw new Error('无法读取候选画面，请检查素材。');
      content.push({ type: 'input_text', text: `原片 ${clock(frame.second)}，${frame.second} 秒` });
      content.push({
        type: 'input_image',
        detail: frame.detail ?? 'low',
        image_url: `data:image/jpeg;base64,${frame.data.toString('base64')}`
      });
    }
    const payload: Record<string, unknown> = {
      model,
      store: false,
      instructions: AI_RULES,
      input: [{ role: 'user', content }],
      ...(isReasoningOpenAIModel(model) ? { reasoning: { effort: 'low' } } : {}),
      max_output_tokens: 1800,
      text: {
        format: {
          type: 'json_schema',
          name: 'highlights',
          strict: true,
          schema: HIGHLIGHTS_SCHEMA
        }
      }
    };
    const data = await this.postOfficialOpenAIResponses(payload, params.key, 90000, params.signal);
    const root = parseJSONResponse<{
      status?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    }>(data, 'OpenAI 剧情分析');
    const text = (root.output ?? [])
      .flatMap((m) => m.content ?? [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text ?? '')
      .join('');
    const decoded = decodeJSONObject<{ picks?: unknown }>(text);
    const input = safeNonNegTokenCount(root.usage?.input_tokens);
    const output = safeNonNegTokenCount(root.usage?.output_tokens);
    if (root.status !== 'completed' || !decoded || !Array.isArray(decoded.picks) || !root.usage) {
      const msg = '模型未返回完整的剪辑建议。本次请求可能已计费，已保留上一阶段。';
      if (root.usage && (input > 0 || output > 0)) {
        const pricing = resolveVisionModelPricing({
          provider: 'OpenAI',
          model,
          customPricing: params.customPricing
        });
        throw new TruncatedUsageError(msg, {
          inputTokens: input,
          outputTokens: output,
          cost: calculateTokenCostUSD(input, output, pricing)
        });
      }
      throw new Error(msg);
    }
    const pricing = resolveVisionModelPricing({
      provider: 'OpenAI',
      model,
      customPricing: params.customPricing
    });
    return {
      picks: hydratePicks(decoded.picks),
      input,
      output,
      cost: calculateTokenCostUSD(input, output, pricing)
    };
  }

  async completeTextJSONOpenAI(params: {
    system: string;
    user: string;
    key: string;
    openAI: OpenAISettings;
    customPricing?: CustomVisionPricing | null;
    maxTokens?: number;
    signal?: AbortSignal;
  }): Promise<{ text: string; input: number; output: number; cost: number }> {
    validateOpenAISettings(params.openAI);
    const model = params.openAI.model.trim() || 'gpt-5.4-mini';
    const maxTokens = params.maxTokens ?? 2400;

    if (!isOfficialOpenAIBaseURL(params.openAI.baseURL)) {
      const prefersChat = params.openAI.baseURL
        .trim()
        .toLowerCase()
        .replace(/\/+$/, '')
        .endsWith('/chat/completions');
      const primaryMode: MagpieMode = prefersChat ? 'chat' : 'responses';
      const gw = new MagpieService(
        this,
        { baseURL: params.openAI.baseURL, model, mode: primaryMode },
        params.key,
        'OpenAI 兼容接口',
        params.customPricing
      );
      try {
        return await gw.completeTextJSON(params.system, params.user, maxTokens, params.signal);
      } catch (err) {
        if (prefersChat || !AIService.shouldFallbackResponsesToChat(err)) {
          throw err;
        }
        return await new MagpieService(
          this,
          { baseURL: params.openAI.baseURL, model, mode: 'chat' },
          params.key,
          'OpenAI 兼容接口',
          params.customPricing
        ).completeTextJSON(params.system, params.user, maxTokens, params.signal);
      }
    }

    const payload: Record<string, unknown> = {
      model,
      store: false,
      instructions: params.system,
      input: [{ role: 'user', content: [{ type: 'input_text', text: `${params.user}\n请严格输出合法的 JSON 对象。` }] }],
      ...(isReasoningOpenAIModel(model) ? { reasoning: { effort: 'low' } } : {}),
      max_output_tokens: maxTokens,
      text: { format: { type: 'json_object' } }
    };
    const data = await this.postOfficialOpenAIResponses(payload, params.key, 45000, params.signal);
    const root = parseJSONResponse<{
      status?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
      output?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
    }>(data, 'OpenAI 剧情分析');
    const text = (root.output ?? [])
      .flatMap((m) => m.content ?? [])
      .filter((c) => c.type === 'output_text')
      .map((c) => c.text ?? '')
      .join('');
    const input = safeNonNegTokenCount(root.usage?.input_tokens);
    const output = safeNonNegTokenCount(root.usage?.output_tokens);
    const pricing = resolveVisionModelPricing({
      provider: 'OpenAI',
      model,
      customPricing: params.customPricing
    });
    const cost = calculateTokenCostUSD(input, output, pricing);
    if (root.status !== 'completed' || !text) {
      if (input > 0 || output > 0 || cost > 0) {
        throw new TruncatedUsageError('模型未返回完整的 JSON 结果。', { input, output, cost });
      }
      throw new Error('模型未返回完整的 JSON 结果。');
    }
    return {
      text,
      input,
      output,
      cost
    };
  }
}

// ============================================================================
// Magpie / OpenAI-Compatible Gateway Service
// ============================================================================

const MAGPIE_JSON_FALLBACK_HINT =
  '\n请仅输出合法的 JSON 对象，格式为 {"picks":[{"start":数字,"end":数字,"kind":"...","reason":"...","score":整数,"role":"hook|conflict|climax|cliffhanger|resolution"}]}，不要添加其他说明。';

export class MagpieService {
  constructor(
    private readonly http: AIService,
    private readonly settings: MagpieSettings,
    private readonly key: string,
    private readonly serviceLabel = 'Magpie',
    private readonly customPricing?: CustomVisionPricing | null
  ) {}

  private computeCost(input: number, output: number): number {
    const pricing = resolveVisionModelPricing({
      provider: this.serviceLabel === 'OpenAI 兼容接口' ? 'OpenAI' : 'Magpie',
      model: this.settings.model.trim(),
      customPricing: this.customPricing
    });
    return calculateTokenCostUSD(input, output, pricing);
  }

  private get bearerToken(): string {
    const t = this.key.trim();
    return t || 'magpie';
  }

  private async sendRequest(
    url: string,
    method: 'GET' | 'POST',
    body: string | undefined,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<{ ok: true; data: Buffer } | { ok: false; status: number; bodyText: string; error: Error }> {
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('已取消', 'AbortError');
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
      const onAbort = () => ctrl.abort(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      if (signal) {
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }

      let resp: Response;
      let buf: Buffer;
      try {
        resp = await this.http.transport(url, {
          method,
          redirect: 'manual',
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${this.bearerToken}`,
            ...(body ? { 'Content-Type': 'application/json' } : {})
          },
          ...(body ? { body } : {})
        });
        if (resp.status >= 300 && resp.status < 400) {
          throw new NonFallbackGatewayError(
            `出于安全限制，${this.serviceLabel}请求禁止自动重定向（HTTP ${resp.status}），请检查接口地址配置。`
          );
        }
        buf = Buffer.from(await resp.arrayBuffer());
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (err instanceof NonFallbackGatewayError) throw err;
        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        if (ctrl.signal.aborted) {
          throw new NonFallbackGatewayError(
            `请求 ${this.serviceLabel}（${redactSensitive(this.settings.baseURL)}）超时，请检查网络或服务响应速度。`
          );
        }
        throw new NonFallbackGatewayError(
          `无法连接 ${this.serviceLabel}（${redactSensitive(this.settings.baseURL)}）。请确认服务地址可达且已启动。`
        );
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }

      if (resp.status >= 200 && resp.status < 300) {
        return { ok: true, data: buf };
      }

      // Only retry paid POST on 429; avoid double-billing on ambiguous 502/503/504 gateway errors (BUG-019)
      const isIdempotent = method === 'GET';
      const retryableStatus = isIdempotent
        ? resp.status === 429 || resp.status === 502 || resp.status === 503 || resp.status === 504
        : resp.status === 429;
      if (retryableStatus && attempt + 1 < maxAttempts) {
        const retryAfterRaw = resp.headers.get('retry-after');
        const retryAfterSec = retryAfterRaw != null ? Number(retryAfterRaw) : NaN;
        const waitMs =
          Number.isFinite(retryAfterSec) && retryAfterSec >= 0
            ? Math.min(5000, Math.round(retryAfterSec * 1000))
            : Math.min(4000, 250 * 2 ** attempt);
        if (waitMs > 0) {
          await sleepAbortable(waitMs, signal);
        }
        continue;
      }

      const bodyText = buf.toString('utf8');
      if (resp.status === 400 && isContentInspectionBody(bodyText)) {
        throw new ContentInspectionError('该窗口内存在触发模型内容安全审核的台词或画面');
      }
      let detail = '';
      try {
        const obj = JSON.parse(bodyText) as Record<string, unknown>;
        const raw =
          (obj.error as Record<string, unknown> | undefined)?.message ?? obj.error ?? obj.message;
        if (typeof raw === 'string') detail = redactSensitive(raw.trim().slice(0, 400));
      } catch {
        // ignore
      }
      const defaults: Record<number, string> = {
        400: '请求参数或模型不可用',
        401: '密钥无效，请在接口设置中更换',
        403: '账户无权调用此服务',
        404: '接口路径不存在，请检查 Magpie 网关地址',
        413: '请求内容超出服务限制',
        422: '请求参数校验失败或模型不支持当前格式',
        429: '达到速率或账户额度限制，请检查余额或稍后重试'
      };
      let msg = `${this.serviceLabel} 请求失败（${resp.status}）：${
        detail || defaults[resp.status] || '服务暂时不可用，请稍后重试'
      }`;
      if (resp.status === 404 && detail.toLowerCase().includes('knows no model')) {
        msg += '\n提示：Magpie 模型需使用 provider/model 格式，请在「设置中心 → AI 接口」点击「拉取模型」选择可用模型并保存。';
      }
      const err = new Error(msg) as Error & { status?: number };
      err.status = resp.status;
      return { ok: false, status: resp.status, bodyText, error: err };
    }
    throw new NonFallbackGatewayError(`${this.serviceLabel} 请求失败。`);
  }

  async models(): Promise<string[]> {
    const url = resolveOpenAIEndpoint(this.settings.baseURL, 'models', this.serviceLabel);
    const res = await this.sendRequest(url, 'GET', undefined, 15000);
    if (!res.ok) throw res.error;
    const decoded = parseJSONResponse<{ data?: Array<{ id?: unknown }> }>(res.data, `${this.serviceLabel} 模型列表`);
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const e of Array.isArray(decoded.data) ? decoded.data : []) {
      const id = typeof e?.id === 'string' ? e.id.trim() : '';
      if (id && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
    if (ids.length === 0) {
      throw new Error('Magpie 未返回可用模型，请先在 Magpie 中配置提供商或模型。');
    }
    return ids;
  }

  private async postWithFallback(
    url: string,
    initialPayload: Record<string, unknown>,
    timeoutMs: number,
    adjust: (payload: Record<string, unknown>, bodyLower: string) => Record<string, unknown> | null,
    signal?: AbortSignal
  ): Promise<Buffer> {
    let payload = initialPayload;
    let retries = 0;
    while (true) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const res = await this.sendRequest(url, 'POST', JSON.stringify(payload), timeoutMs, signal);
      if (res.ok) return res.data;
      if (retries < 2 && (res.status === 400 || res.status === 422)) {
        const next = adjust(payload, res.bodyText.toLowerCase());
        if (next) {
          payload = next;
          retries += 1;
          continue;
        }
      }
      if (
        [401, 403, 429].includes(res.status) ||
        (res.status === 404 && res.bodyText.toLowerCase().includes('knows no model'))
      ) {
        throw new NonFallbackGatewayError(res.error.message);
      }
      throw res.error;
    }
  }

  private static sseObjects(data: Buffer): Array<Record<string, unknown>> {
    const lines = data.toString('utf8').split(/\r?\n/);
    const out: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        out.push(JSON.parse(payload) as Record<string, unknown>);
      } catch {
        // skip
      }
    }
    return out;
  }

  private static parseResponsesText(
    data: Buffer,
    computeCostFn: (input: number, output: number) => number
  ): { text: string; input: number; output: number; cost: number } {
    try {
      const root = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      const completed = root.status == null || root.status === 'completed';
      const msgs = (root.output as Array<{ content?: Array<{ type?: string; text?: string }> }> | undefined) ?? [];
      const texts = msgs
        .flatMap((m) => m.content ?? [])
        .filter((p) => p.type === 'output_text' || p.type === 'text')
        .map((p) => p.text ?? '');
      const combined = texts.length > 0 ? texts.join('') : String(root.output_text ?? '');
      const usage = root.usage as Record<string, unknown> | undefined;
      const input = safeNonNegTokenCount(usage?.input_tokens ?? usage?.prompt_tokens);
      const output = safeNonNegTokenCount(usage?.output_tokens ?? usage?.completion_tokens);
      const cost = computeCostFn(input, output);
      if (!completed || !combined) {
        if (input > 0 || output > 0) {
          throw new TruncatedUsageError(
            '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
            { input, output, cost }
          );
        }
        throw new Error('incomplete');
      }
      return { text: combined, input, output, cost };
    } catch (err) {
      if (err instanceof TruncatedUsageError) throw err;
      const events = MagpieService.sseObjects(data);
      const hasFailedEvent = events.some(
        (e) => e.type === 'response.failed' || e.type === 'response.incomplete'
      );
      if (hasFailedEvent) {
        const failResp = [...events]
          .reverse()
          .find((e) => e.response && typeof e.response === 'object')?.response as
          | Record<string, unknown>
          | undefined;
        const fUsage = failResp?.usage as Record<string, unknown> | undefined;
        const fi = safeNonNegTokenCount(fUsage?.input_tokens ?? fUsage?.prompt_tokens);
        const fo = safeNonNegTokenCount(fUsage?.output_tokens ?? fUsage?.completion_tokens);
        if (fi > 0 || fo > 0) {
          throw new TruncatedUsageError(
            '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
            { input: fi, output: fo, cost: computeCostFn(fi, fo) }
          );
        }
        throw new Error('模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。');
      }
      const completed = [...events].reverse().find((e) => e.response && typeof e.response === 'object');
      if (completed) {
        const root = completed.response as Record<string, unknown>;
        const isDone = root.status == null || root.status === 'completed';
        const msgs = (root.output as Array<{ content?: Array<{ type?: string; text?: string }> }> | undefined) ?? [];
        const texts = msgs
          .flatMap((m) => m.content ?? [])
          .filter((p) => p.type === 'output_text' || p.type === 'text')
          .map((p) => p.text ?? '');
        const combined = texts.length > 0 ? texts.join('') : String(root.output_text ?? '');
        const usage = root.usage as Record<string, unknown> | undefined;
        const input = safeNonNegTokenCount(usage?.input_tokens ?? usage?.prompt_tokens);
        const output = safeNonNegTokenCount(usage?.output_tokens ?? usage?.completion_tokens);
        const cost = computeCostFn(input, output);
        if (!isDone) {
          if (input > 0 || output > 0) {
            throw new TruncatedUsageError(
              '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
              { input, output, cost }
            );
          }
          throw new Error('模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。');
        }
        if (combined) {
          return { text: combined, input, output, cost };
        }
      }
      const deltas = events
        .filter((e) => e.type === 'response.output_text.delta' && typeof e.delta === 'string')
        .map((e) => e.delta as string)
        .join('');
      const hasCompletionMarker =
        events.some((e) => e.type === 'response.completed' || e.type === 'response.done') ||
        /^data:\s*\[DONE\]\s*$/im.test(data.toString('utf8'));
      const usage = ([...events].reverse().find((e) => e.usage)?.usage ?? {}) as Record<string, unknown>;
      const input = safeNonNegTokenCount(usage.input_tokens ?? usage.prompt_tokens);
      const output = safeNonNegTokenCount(usage.output_tokens ?? usage.completion_tokens);
      const cost = computeCostFn(input, output);
      if (!deltas || !hasCompletionMarker) {
        if (input > 0 || output > 0) {
          throw new TruncatedUsageError('模型网关未返回完整的剪辑建议（流式响应被截断）。请重试。', {
            input,
            output,
            cost
          });
        }
        throw new Error('模型网关未返回完整的剪辑建议（流式响应被截断）。请重试。');
      }
      return { text: deltas, input, output, cost };
    }
  }

  private static isCompleteFinishReason(reason: unknown): boolean {
    if (reason == null) return true;
    const norm = String(reason).trim().toLowerCase();
    return norm === '' || norm === 'stop' || norm === 'end_turn';
  }

  private static parseChatText(
    data: Buffer,
    computeCostFn: (input: number, output: number) => number
  ): { text: string; input: number; output: number; cost: number } {
    try {
      const root = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      const choice = (root.choices as Array<Record<string, unknown>> | undefined)?.[0];
      const finished = MagpieService.isCompleteFinishReason(choice?.finish_reason);
      const rawContent = (choice?.message as Record<string, unknown> | undefined)?.content;
      const text =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
            ? rawContent.map((p: Record<string, unknown>) => String(p.text ?? '')).join('')
            : '';
      const usage = root.usage as Record<string, unknown> | undefined;
      const input = safeNonNegTokenCount(usage?.prompt_tokens ?? usage?.input_tokens);
      const output = safeNonNegTokenCount(usage?.completion_tokens ?? usage?.output_tokens);
      const cost = computeCostFn(input, output);
      if (!finished || !text) {
        if (input > 0 || output > 0) {
          throw new TruncatedUsageError(
            '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
            { input, output, cost }
          );
        }
        throw new Error('incomplete');
      }
      return { text, input, output, cost };
    } catch (err) {
      if (err instanceof TruncatedUsageError) throw err;
      const events = MagpieService.sseObjects(data);
      const chunks: string[] = [];
      let finishReason: string | undefined;
      let usage: Record<string, unknown> | undefined;
      for (const ev of events) {
        if (ev.usage) usage = ev.usage as Record<string, unknown>;
        const choice = (ev.choices as Array<Record<string, unknown>> | undefined)?.[0];
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason.trim()) {
          finishReason = choice.finish_reason;
        }
        const delta = (choice?.delta as Record<string, unknown> | undefined)?.content;
        if (typeof delta === 'string') chunks.push(delta);
      }
      const hasDoneMarker = /^data:\s*\[DONE\]\s*$/im.test(data.toString('utf8'));
      const finished =
        finishReason !== undefined
          ? MagpieService.isCompleteFinishReason(finishReason)
          : hasDoneMarker;
      const combined = chunks.join('');
      const input = safeNonNegTokenCount(usage?.prompt_tokens ?? usage?.input_tokens);
      const output = safeNonNegTokenCount(usage?.completion_tokens ?? usage?.output_tokens);
      const cost = computeCostFn(input, output);
      if (!finished || !combined) {
        if (input > 0 || output > 0) {
          throw new TruncatedUsageError(
            '模型网关未返回完整的剪辑建议（流式响应被截断）。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
            { input, output, cost }
          );
        }
        throw new Error('模型网关未返回完整的剪辑建议（流式响应被截断）。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。');
      }
      return { text: combined, input, output, cost };
    }
  }

  async judge(
    prompt: string,
    frames: VisionFrameSample[],
    signal?: AbortSignal
  ): Promise<Judgment> {
    validateMagpieSettings(this.settings, this.serviceLabel);
    const mode = effectiveMagpieMode(this.settings);

    if (mode === 'responses') {
      const url = resolveOpenAIEndpoint(this.settings.baseURL, 'responses', this.serviceLabel);
      const content: Array<Record<string, unknown>> = [{ type: 'input_text', text: prompt }];
      for (const frame of frames) {
        if (!frame.data.length) throw new Error('无法读取候选画面，请检查素材。');
        content.push({ type: 'input_text', text: `原片 ${clock(frame.second)}，${frame.second} 秒` });
        content.push({
          type: 'input_image',
          detail: frame.detail ?? 'low',
          image_url: `data:image/jpeg;base64,${frame.data.toString('base64')}`
        });
      }
      const payload: Record<string, unknown> = {
        model: this.settings.model.trim(),
        stream: false,
        store: false,
        instructions: AI_RULES,
        input: [{ role: 'user', content }],
        reasoning: { effort: 'low' },
        max_output_tokens: 4096,
        text: {
          format: { type: 'json_schema', name: 'highlights', strict: true, schema: HIGHLIGHTS_SCHEMA }
        }
      };
      const data = await this.postWithFallback(
        url,
        payload,
        90000,
        (cur, bodyLower) => {
          const next = { ...cur };
          if (bodyLower.includes('reasoning') && next.reasoning !== undefined) {
            delete next.reasoning;
            return next;
          }
          if (
            (bodyLower.includes('json_schema') ||
              bodyLower.includes('response_format') ||
              bodyLower.includes('schema') ||
              bodyLower.includes('text.format')) &&
            next.text !== undefined
          ) {
            delete next.text;
            next.instructions = AI_RULES + MAGPIE_JSON_FALLBACK_HINT;
            return next;
          }
          return null;
        },
        signal
      );
      const parsed = MagpieService.parseResponsesText(data, (i, o) => this.computeCost(i, o));
      const picksObj = decodeJSONObject<{ picks?: unknown }>(parsed.text);
      if (!picksObj || !Array.isArray(picksObj.picks)) {
        const cost = this.computeCost(parsed.input, parsed.output);
        if (parsed.input > 0 || parsed.output > 0 || cost > 0) {
          throw new TruncatedUsageError(
            '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
            { input: parsed.input, output: parsed.output, cost }
          );
        }
        throw new Error('模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。');
      }
      return {
        picks: hydratePicks(picksObj.picks),
        input: parsed.input,
        output: parsed.output,
        cost: this.computeCost(parsed.input, parsed.output)
      };
    }

    const url = resolveOpenAIEndpoint(this.settings.baseURL, 'chat/completions', this.serviceLabel);
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: prompt }];
    for (const frame of frames) {
      if (!frame.data.length) throw new Error('无法读取候选画面，请检查素材。');
      content.push({ type: 'text', text: `原片 ${clock(frame.second)}，${frame.second} 秒` });
      content.push({
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${frame.data.toString('base64')}`, detail: frame.detail ?? 'low' }
      });
    }
    const payload: Record<string, unknown> = {
      model: this.settings.model.trim(),
      stream: false,
      max_tokens: 4096,
      messages: [
        { role: 'system', content: AI_RULES },
        { role: 'user', content }
      ],
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'highlights', strict: true, schema: HIGHLIGHTS_SCHEMA }
      }
    };
    const data = await this.postWithFallback(
      url,
      payload,
      90000,
      (cur, bodyLower) => {
        const next = { ...cur };
        if (bodyLower.includes('max_tokens') && next.max_tokens !== undefined) {
          delete next.max_tokens;
          next.max_completion_tokens = 4096;
          return next;
        }
        if (
          (bodyLower.includes('json_schema') ||
            bodyLower.includes('response_format') ||
            bodyLower.includes('schema')) &&
          next.response_format !== undefined
        ) {
          delete next.response_format;
          next.messages = [
            { role: 'system', content: AI_RULES + MAGPIE_JSON_FALLBACK_HINT },
            { role: 'user', content }
          ];
          return next;
        }
        return null;
      },
      signal
    );
    const parsed = MagpieService.parseChatText(data, (i, o) => this.computeCost(i, o));
    const picksObj = decodeJSONObject<{ picks?: unknown }>(parsed.text);
    if (!picksObj || !Array.isArray(picksObj.picks)) {
      const cost = this.computeCost(parsed.input, parsed.output);
      if (parsed.input > 0 || parsed.output > 0 || cost > 0) {
        throw new TruncatedUsageError(
          '模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。',
          { input: parsed.input, output: parsed.output, cost }
        );
      }
      throw new Error('模型网关未返回完整的剪辑建议。请确认所选模型支持视觉输入与结构化输出，已保留上一阶段。');
    }
    return {
      picks: hydratePicks(picksObj.picks),
      input: parsed.input,
      output: parsed.output,
      cost: this.computeCost(parsed.input, parsed.output)
    };
  }

  async completeTextJSON(
    system: string,
    user: string,
    maxTokens = 2400,
    signal?: AbortSignal
  ): Promise<{ text: string; input: number; output: number; cost: number }> {
    validateMagpieSettings(this.settings, this.serviceLabel);
    const mode = effectiveMagpieMode(this.settings);
    const userText = `${user}\n请仅输出合法的 JSON 对象，不要添加多余说明。`;

    if (mode === 'responses') {
      const url = resolveOpenAIEndpoint(this.settings.baseURL, 'responses', this.serviceLabel);
      const payload: Record<string, unknown> = {
        model: this.settings.model.trim(),
        stream: false,
        store: false,
        instructions: system,
        input: [{ role: 'user', content: [{ type: 'input_text', text: userText }] }],
        reasoning: { effort: 'low' },
        max_output_tokens: maxTokens,
        text: { format: { type: 'json_object' } }
      };
      const data = await this.postWithFallback(
        url,
        payload,
        45000,
        (cur, bodyLower) => {
          const next = { ...cur };
          if (bodyLower.includes('reasoning') && next.reasoning !== undefined) {
            delete next.reasoning;
            return next;
          }
          if (
            (bodyLower.includes('response_format') ||
              bodyLower.includes('text.format') ||
              bodyLower.includes('json_object')) &&
            next.text !== undefined
          ) {
            delete next.text;
            return next;
          }
          return null;
        },
        signal
      );
      const parsed = MagpieService.parseResponsesText(data, (i, o) => this.computeCost(i, o));
      return {
        text: parsed.text,
        input: parsed.input,
        output: parsed.output,
        cost: this.computeCost(parsed.input, parsed.output)
      };
    }

    const url = resolveOpenAIEndpoint(this.settings.baseURL, 'chat/completions', this.serviceLabel);
    const payload: Record<string, unknown> = {
      model: this.settings.model.trim(),
      stream: false,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: userText }
      ],
      response_format: { type: 'json_object' }
    };
    const data = await this.postWithFallback(
      url,
      payload,
      45000,
      (cur, bodyLower) => {
        const next = { ...cur };
        if (bodyLower.includes('max_tokens') && next.max_tokens !== undefined) {
          delete next.max_tokens;
          next.max_completion_tokens = maxTokens;
          return next;
        }
        if (
          (bodyLower.includes('response_format') || bodyLower.includes('json_object')) &&
          next.response_format !== undefined
        ) {
          delete next.response_format;
          return next;
        }
        return null;
      },
      signal
    );
    const parsed = MagpieService.parseChatText(data, (i, o) => this.computeCost(i, o));
    return {
      text: parsed.text,
      input: parsed.input,
      output: parsed.output,
      cost: this.computeCost(parsed.input, parsed.output)
    };
  }
}

// ============================================================================
// Alibaba Cloud Bailian Service
// ============================================================================

export class BailianService {
  constructor(
    private readonly http: AIService,
    private readonly workspace: BailianWorkspace,
    private readonly key: string,
    private readonly customPricing?: CustomVisionPricing | null
  ) {}

  private get apiBase(): string {
    return `https://${this.workspace.id}.${this.workspace.region}.maas.aliyuncs.com/api/v1`;
  }

  private get compatibleAPIBase(): string {
    return `https://${this.workspace.id}.${this.workspace.region}.maas.aliyuncs.com/compatible-mode/v1`;
  }

  private ossURL(raw: string): string {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new Error('百炼返回的 OSS 地址无效。');
    }
    const host = u.hostname.toLowerCase();
    if (
      !host.endsWith('.aliyuncs.com') ||
      u.username ||
      u.password ||
      u.port ||
      (u.protocol !== 'https:' && u.protocol !== 'http:')
    ) {
      throw new Error('百炼返回的 OSS 地址无效。');
    }
    u.protocol = 'https:';
    return u.toString();
  }

  async judge(
    prompt: string,
    frames: VisionFrameSample[],
    signal?: AbortSignal
  ): Promise<Judgment> {
    validateBailianWorkspace(this.workspace);
    const instructions =
      AI_RULES +
      '\n请严格输出合法的 JSON 对象，结构为 {"picks":[{"start":数字,"end":数字,"kind":"中文类型","reason":"具体事件和证据","score":1到100的整数,"role":"hook或conflict或climax或cliffhanger或resolution"}]}。没有高光时输出 {"picks":[]}。';
    const userPrompt = `${prompt}\n请以 JSON 对象格式返回结果。`;
    let userContent: unknown = userPrompt;
    if (frames.length > 0) {
      const parts: Array<Record<string, unknown>> = [{ type: 'text', text: userPrompt }];
      for (const frame of frames) {
        if (!frame.data.length) throw new Error('无法读取候选画面，请检查素材。');
        parts.push({ type: 'text', text: `原片 ${clock(frame.second)}，${frame.second} 秒` });
        parts.push({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${frame.data.toString('base64')}` }
        });
      }
      userContent = parts;
    }

    const payload = {
      model: this.workspace.visualModel.trim() || 'qwen3-vl-plus',
      enable_thinking: false,
      max_tokens: 1800,
      messages: [
        { role: 'system', content: instructions },
        { role: 'user', content: userContent }
      ],
      response_format: { type: 'json_object' }
    };
    const data = await this.http.send(`${this.compatibleAPIBase}/chat/completions`, {
      method: 'POST',
      timeoutMs: 90000,
      service: '百炼画面分析',
      signal,
      headers: {
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const root = parseJSONResponse<{
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | Array<{ text?: string }> };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }>(data, '百炼画面分析');
    const choice = root.choices?.[0];
    const finished = choice?.finish_reason == null || choice.finish_reason === 'stop';
    const rawContent = choice?.message?.content;
    const text =
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((p) => p.text ?? '').join('')
          : '';
    const decoded = decodeJSONObject<{ picks?: unknown }>(text);
    const input = safeNonNegTokenCount(root.usage?.prompt_tokens);
    const output = safeNonNegTokenCount(root.usage?.completion_tokens);
    if (!finished || !text || !root.usage || !decoded || !Array.isArray(decoded.picks)) {
      const msg = '千问 VL 未返回完整的剪辑建议。本次请求可能已计费，已保留上一阶段。';
      if (root.usage && (input > 0 || output > 0)) {
        throw new TruncatedUsageError(msg, {
          inputTokens: input,
          outputTokens: output,
          cost: bailianEstimateVision(this.workspace, input, output, this.customPricing)
        });
      }
      throw new Error(msg);
    }
    return {
      picks: hydratePicks(decoded.picks),
      input,
      output,
      cost: bailianEstimateVision(this.workspace, input, output, this.customPricing)
    };
  }

  async completeTextJSON(
    system: string,
    user: string,
    maxTokens = 2400,
    signal?: AbortSignal
  ): Promise<{ text: string; input: number; output: number; cost: number }> {
    validateBailianWorkspace(this.workspace);
    const payload = {
      model: this.workspace.visualModel.trim() || 'qwen3-vl-plus',
      enable_thinking: false,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: `${user}\n请仅以 JSON 对象格式返回结果。` }
      ],
      response_format: { type: 'json_object' }
    };
    const data = await this.http.send(`${this.compatibleAPIBase}/chat/completions`, {
      method: 'POST',
      timeoutMs: 45000,
      service: '百炼文本分析',
      signal,
      headers: {
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    const root = parseJSONResponse<{
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: string | Array<{ text?: string }> };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    }>(data, '百炼文本分析');
    const choice = root.choices?.[0];
    const finished = choice?.finish_reason == null || choice.finish_reason === 'stop';
    const rawContent = choice?.message?.content;
    const text =
      typeof rawContent === 'string'
        ? rawContent
        : Array.isArray(rawContent)
          ? rawContent.map((p) => p.text ?? '').join('')
          : '';
    const input = root.usage?.prompt_tokens ?? 0;
    const output = root.usage?.completion_tokens ?? 0;
    const cost = bailianEstimateVision(this.workspace, input, output, this.customPricing);
    if (!finished || !text) {
      if (input > 0 || output > 0 || cost > 0) {
        throw new TruncatedUsageError('百炼未返回完整的 JSON 结果。', { input, output, cost });
      }
      throw new Error('百炼未返回完整的 JSON 结果。');
    }
    return {
      text,
      input,
      output,
      cost
    };
  }

  async submitASR(audio: Buffer, language: string, signal?: AbortSignal): Promise<string> {
    validateBailianWorkspace(this.workspace);
    const asrModel = this.workspace.asrModel.trim() || 'qwen3-asr-flash-filetrans';
    const uploadAPI = BAILIAN_REGIONS[this.workspace.region].uploadAPI;
    const policyData = await this.http.send(
      `https://${uploadAPI}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(asrModel)}`,
      {
        method: 'GET',
        timeoutMs: 45000,
        service: '百炼上传凭证',
        signal,
        headers: { Authorization: `Bearer ${this.key}` }
      }
    );
    const policy = parseJSONResponse<{
      data?: {
        upload_host?: string;
        upload_dir?: string;
        oss_access_key_id?: string;
        signature?: string;
        policy?: string;
        x_oss_object_acl?: string;
        x_oss_forbid_overwrite?: string;
      };
    }>(policyData, '百炼上传凭证').data;
    if (
      !policy ||
      policy.x_oss_object_acl !== 'private' ||
      typeof policy.upload_host !== 'string' ||
      !policy.upload_host.trim() ||
      typeof policy.upload_dir !== 'string' ||
      !policy.upload_dir.trim() ||
      typeof policy.oss_access_key_id !== 'string' ||
      !policy.oss_access_key_id.trim() ||
      typeof policy.signature !== 'string' ||
      !policy.signature.trim() ||
      typeof policy.policy !== 'string' ||
      !policy.policy.trim()
    ) {
      throw new Error('百炼未返回可用的私有音频上传凭证。');
    }

    const filename = `${crypto.randomUUID()}.flac`;
    const cleanUploadDir = policy.upload_dir.replace(/\/+$/, '');
    const objectKey = `${cleanUploadDir}/${filename}`;
    const boundary = `dramacut-${crypto.randomUUID()}`;
    const form = AIService.buildMultipartForm(
      {
        OSSAccessKeyId: policy.oss_access_key_id,
        Signature: policy.signature,
        policy: policy.policy,
        'x-oss-object-acl': policy.x_oss_object_acl,
        'x-oss-forbid-overwrite': policy.x_oss_forbid_overwrite ?? 'true',
        key: objectKey,
        success_action_status: '200'
      },
      { name: 'file', filename, contentType: 'audio/flac', data: audio },
      boundary
    );
    await this.http.send(this.ossURL(policy.upload_host), {
      method: 'POST',
      timeoutMs: 120000,
      service: '百炼音频上传',
      signal,
      headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: form
    });

    const isParaformer = /paraformer/i.test(asrModel);
    const ossUri = `oss://${objectKey}`;
    const inputBody = isParaformer ? { file_urls: [ossUri] } : { file_url: ossUri };
    const parameters: Record<string, unknown> = isParaformer
      ? { channel_id: [0], ...(language ? { language_hints: [language] } : {}) }
      : { channel_id: [0], enable_words: false, ...(language ? { language } : {}) };
    const submitData = await this.http.send(`${this.apiBase}/services/audio/asr/transcription`, {
      method: 'POST',
      timeoutMs: 45000,
      service: '百炼转录提交',
      signal,
      noRetry: true,
      headers: {
        Authorization: `Bearer ${this.key}`,
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
        'X-DashScope-OssResourceResolve': 'enable'
      },
      body: JSON.stringify({
        model: asrModel,
        input: inputBody,
        parameters
      })
    });
    const taskID = parseJSONResponse<{ output?: { task_id?: string } }>(
      submitData,
      '百炼转录提交'
    ).output?.task_id;
    if (!taskID) {
      throw new Error('百炼未返回任务编号。请检查百炼控制台后再试，以免重复提交。');
    }
    return taskID;
  }

  async pollASRResult(taskID: string, signal?: AbortSignal): Promise<VoiceResult | null> {
    validateBailianWorkspace(this.workspace);
    if (!/^[a-zA-Z0-9_-]+$/.test(taskID)) {
      throw new Error('百炼任务编号无效。');
    }
    const data = await this.http.send(`${this.apiBase}/tasks/${taskID}`, {
      method: 'GET',
      timeoutMs: 45000,
      service: '百炼任务查询',
      signal,
      headers: { Authorization: `Bearer ${this.key}` }
    });
    const out = parseJSONResponse<{
      output?: {
        task_status: string;
        code?: string;
        result?: { transcription_url?: string };
        results?: Array<{ transcription_url?: string }>;
      };
    }>(data, '百炼任务查询').output;
    if (!out) {
      throw new Error('无法读取百炼任务状态。已保留任务编号，稍后可继续查询。');
    }
    if (out.task_status === 'PENDING' || out.task_status === 'RUNNING') return null;
    if (['FAILED', 'CANCELED', 'CANCELLED', 'UNKNOWN'].includes(out.task_status)) {
      const detail = out.code ? `（${out.code}）` : `（${out.task_status}）`;
      throw new BailianTaskEndedError(`百炼转录任务已结束${detail}。请检查配置后重新开始。`);
    }
    if (out.task_status === 'SUCCEEDED') {
      const link = out.result?.transcription_url ?? out.results?.[0]?.transcription_url;
      if (!link) throw new Error('百炼未返回转录结果链接。');
      const resultData = await this.http.send(this.ossURL(link), {
        method: 'GET',
        timeoutMs: 45000,
        service: '百炼结果下载',
        signal
      });
      const decoded = parseJSONResponse<{
        transcripts?: Array<{
          text?: string;
          sentences?: Array<{
            begin_time: number;
            end_time: number;
            text: string;
            language?: string;
          }>;
        }>;
      }>(resultData, '百炼结果下载');
      if (!Array.isArray(decoded.transcripts)) {
        throw new Error('百炼返回的转录结果缺少 transcripts 字段。');
      }
      if (!decoded.transcripts.every((t) => t.sentences != null || !t.text)) {
        throw new Error('百炼返回的转录缺少句级时间戳。');
      }
      const segments: VoiceSegment[] = decoded.transcripts.flatMap((t) =>
        (Array.isArray(t.sentences) ? t.sentences : []).map((s) => ({
          start: Number(s.begin_time) / 1000,
          end: Number(s.end_time) / 1000,
          text: String(s.text ?? ''),
          language: s.language
        }))
      );
      return { language: null, segments };
    }
    throw new Error('百炼返回了未知任务状态。已保留任务编号，稍后可继续查询。');
  }
}

// ============================================================================
// Local Whisper Model Downloader, Verification & Runner
// ============================================================================

const WHISPER_VALID_HEADERS = [
  Buffer.from([0x6c, 0x6d, 0x67, 0x67]), // ggml LE
  Buffer.from([0x66, 0x6d, 0x67, 0x67]), // ggmf LE
  Buffer.from([0x74, 0x6a, 0x67, 0x67]), // ggjt LE
  Buffer.from([0x67, 0x67, 0x6d, 0x6c]), // ggml BE
  Buffer.from([0x47, 0x47, 0x55, 0x46])  // GGUF
];

const WHISPER_NON_SPEECH_MARKERS = new Set([
  '[blank_audio]',
  '(blank_audio)',
  '[music]',
  '(music)',
  '[musik]',
  '(musik)',
  '[音乐]',
  '(音乐)',
  '[silence]',
  '(silence)',
  '[inaudible]',
  '(inaudible)',
  '[applause]',
  '(applause)',
  '[laughter]',
  '(laughter)',
  '[noise]',
  '(noise)'
]);

export const WHISPER_MODEL_SHA256: Record<Exclude<WhisperModel, 'custom'>, string> = {
  'ggml-large-v3-turbo-q5_0.bin':
    '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
  'ggml-small.bin': '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b',
  'ggml-base.bin': '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe',
  'ggml-large-v3-turbo.bin': '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69'
};

export function isAllowedPresetWhisperModel(
  model: string
): model is Exclude<WhisperModel, 'custom'> {
  return model !== 'custom' && WHISPER_MODELS.some((m) => m.id === model);
}

export function defaultWhisperModelsFolder(storageRoot = getStorageRoot()): string {
  return path.join(storageRoot, 'Models');
}

export function resolveWhisperModelPath(
  settings: WhisperSettings,
  modelsFolder = defaultWhisperModelsFolder()
): string {
  if (settings.model === 'custom') return settings.customPath.trim();
  if (!isAllowedPresetWhisperModel(settings.model)) {
    throw new Error(`无效的预置 Whisper 模型标识：${String(settings.model)}`);
  }
  const resolved = path.resolve(modelsFolder, settings.model);
  if (!isPathUnderRoot(resolved, path.resolve(modelsFolder))) {
    throw new Error('Whisper 模型路径超出安全目录范围。');
  }
  return resolved;
}

const WHISPER_MIN_MODEL_BYTES = 10_000_000; // 10 MB minimum for any real GGML/GGUF Whisper model

export function verifyWhisperModelFile(filePath: string): void {
  if (!fs.existsSync(filePath)) {
    throw new Error(`找不到 Whisper 模型文件：${pathBasename(filePath)}`);
  }
  const st = fs.statSync(filePath);
  if (!st.isFile() || st.size < WHISPER_MIN_MODEL_BYTES) {
    throw new Error(
      `Whisper 模型文件不完整或体积异常（${pathBasename(filePath)}，仅 ${(st.size / 1_000_000).toFixed(2)} MB），请重新下载。`
    );
  }
  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(4);
  try {
    const n = fs.readSync(fd, header, 0, 4, 0);
    if (n !== 4 || !WHISPER_VALID_HEADERS.some((h) => h.equals(header))) {
      throw new Error(`所选文件不是有效的 Whisper GGML/GGUF 模型（${pathBasename(filePath)}）。`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function isWhisperModelReady(filePath: string): boolean {
  try {
    verifyWhisperModelFile(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isWhisperNonSpeech(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  const musical = trimmed.replace(/[♪♫♩♬ \t\r\n]/g, '');
  if (!musical) return true;
  return WHISPER_NON_SPEECH_MARKERS.has(trimmed.toLowerCase());
}

export function whisperDownloadSources(model: WhisperModel): Array<{ source: string; url: string }> {
  if (!isAllowedPresetWhisperModel(model)) return [];
  return [
    {
      source: 'Hugging Face',
      url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${encodeURIComponent(model)}?download=true`
    },
    {
      source: '国内镜像 hf-mirror',
      url: `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/${encodeURIComponent(model)}?download=true`
    }
  ];
}

const MAX_WHISPER_DOWNLOAD_BYTES = 3.5 * 1024 * 1024 * 1024; // 3.5 GB hard ceiling against infinite stream DoS (BUG-064)

export class WhisperDownloader {
  private readonly transport: HttpTransport;
  private readonly verifySha256: boolean;
  private readonly isRealNetworkTransport: boolean;

  constructor(
    transport?: HttpTransport,
    options?: { verifySha256?: boolean }
  ) {
    this.isRealNetworkTransport = !transport;
    this.transport = transport ?? ((url, init) => fetch(url, init));
    // Verify official SHA-256 by default on real network transport; mock transports may opt in explicitly
    this.verifySha256 = options?.verifySha256 ?? !transport;
  }

  private async fetchFollowingSafeHttpsRedirects(
    initialUrl: string,
    signal: AbortSignal
  ): Promise<Response> {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= 5; hop++) {
      const parsed = new URL(currentUrl);
      if (
        parsed.protocol !== 'https:' ||
        Boolean(parsed.username || parsed.password) ||
        isPrivateOrLoopbackHost(parsed.hostname)
      ) {
        throw new Error(`出于安全限制，模型下载拒绝访问不安全地址：${parsed.protocol}//${parsed.hostname}`);
      }
      // On real network transport, fail-closed DNS check to prevent SSRF / rebinding to private/loopback IPs (BUG-064)
      if (this.isRealNetworkTransport && net.isIP(parsed.hostname.replace(/^\[|\]$/g, '')) === 0) {
        let resolved: dns.LookupAddress[];
        try {
          resolved = await dns.promises.lookup(parsed.hostname, { all: true });
        } catch {
          throw new Error(`出于安全限制，模型下载无法完成域名 DNS 安全校验（${parsed.hostname}），已中止请求。`);
        }
        if (!Array.isArray(resolved) || resolved.length === 0) {
          throw new Error(`出于安全限制，模型下载域名 DNS 解析为空（${parsed.hostname}），已中止请求。`);
        }
        if (resolved.some((r) => isPrivateOrLoopbackHost(r.address))) {
          throw new Error(`出于安全限制，模型下载拒绝解析至内网地址的域名：${parsed.hostname}`);
        }
      }
      const resp = await this.transport(currentUrl, { redirect: 'manual', signal });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        if (!location) {
          throw new Error(`模型下载重定向缺少目标地址（HTTP ${resp.status}）。`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      return resp;
    }
    throw new Error('模型下载重定向次数过多，已中止。');
  }

  async download(params: {
    model: WhisperModel;
    folder?: string;
    signal?: AbortSignal;
    onProgress: (written: number, expected: number, source: string) => void;
  }): Promise<string> {
    const { model, signal, onProgress } = params;
    if (model === 'custom') throw new Error('自定义模型无需下载。');
    if (!isAllowedPresetWhisperModel(model)) {
      throw new Error(`无效的预置 Whisper 模型标识：${String(model)}`);
    }
    const folder = path.resolve(params.folder ?? defaultWhisperModelsFolder());
    fs.mkdirSync(folder, { recursive: true });
    const destination = path.resolve(folder, model);
    if (!isPathUnderRoot(destination, folder)) {
      throw new Error('Whisper 模型目标路径超出安全目录范围。');
    }
    const meta = WHISPER_MODELS.find((m) => m.id === model);
    const fallbackExpected = (meta?.approxMB ?? 500) * 1_000_000;
    assertSufficientDiskSpace(folder, Math.round(fallbackExpected * 1.15), '下载 Whisper 语音模型');
    const expectedSha256 = WHISPER_MODEL_SHA256[model];

    let lastErr: Error | null = null;
    const IDLE_TIMEOUT_MS = 30_000;

    for (const entry of whisperDownloadSources(model)) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      onProgress(0, fallbackExpected, entry.source);
      const staging = path.join(folder, `.${model}.${crypto.randomUUID()}.part`);
      let out: fs.WriteStream | null = null;
      const attemptCtrl = new AbortController();
      let idleTimedOut = false;
      let idleTimer: NodeJS.Timeout | null = null;

      const resetIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          idleTimedOut = true;
          attemptCtrl.abort(new Error('idle-timeout'));
        }, IDLE_TIMEOUT_MS);
      };
      const onExtAbort = () =>
        attemptCtrl.abort(signal?.reason ?? new DOMException('已取消', 'AbortError'));
      signal?.addEventListener('abort', onExtAbort, { once: true });

      const closeStream = async (stream: fs.WriteStream | null) => {
        if (!stream || stream.closed) return;
        await new Promise<void>((res) => {
          stream.once('close', () => res());
          stream.destroy();
        });
      };

      try {
        resetIdleTimer();
        const resp = await this.fetchFollowingSafeHttpsRedirects(entry.url, attemptCtrl.signal);
        if (resp.status < 200 || resp.status >= 300) {
          throw new Error(`从 ${entry.source} 下载模型失败（HTTP ${resp.status}）。`);
        }
        const totalHeader = Number(resp.headers.get('content-length') ?? 0);
        const expected = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : fallbackExpected;
        const shaHasher = this.verifySha256 ? crypto.createHash('sha256') : null;
        out = fs.createWriteStream(staging);
        let streamError: Error | null = null;
        out.on('error', (err) => {
          streamError = err;
        });

        const writeWithBackpressure = async (buf: Buffer) => {
          if (streamError) throw streamError;
          if (!out) throw new Error('写入流未初始化');
          if (attemptCtrl.signal.aborted) {
            throw attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError');
          }
          if (shaHasher) shaHasher.update(buf);
          if (!out.write(buf)) {
            await new Promise<void>((res, rej) => {
              const onDrain = () => {
                out?.removeListener('error', onErr);
                attemptCtrl.signal.removeEventListener('abort', onAbortDrain);
                res();
              };
              const onErr = (err: Error) => {
                out?.removeListener('drain', onDrain);
                attemptCtrl.signal.removeEventListener('abort', onAbortDrain);
                rej(err);
              };
              const onAbortDrain = () => {
                out?.removeListener('drain', onDrain);
                out?.removeListener('error', onErr);
                rej(attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError'));
              };
              out!.once('drain', onDrain);
              out!.once('error', onErr);
              attemptCtrl.signal.addEventListener('abort', onAbortDrain, { once: true });
            });
          }
          if (streamError) throw streamError;
        };

        let written = 0;

        // Race reader.read() against attemptCtrl.signal so half-open TCP hangs abort immediately (CHAOS-02)
        const readChunkWithAbort = async (
          reader: ReadableStreamDefaultReader<Uint8Array>
        ): Promise<{ done: boolean; value?: Uint8Array }> => {
          if (attemptCtrl.signal.aborted) {
            throw attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError');
          }
          let onAbortRead: (() => void) | null = null;
          const abortPromise = new Promise<never>((_res, rej) => {
            onAbortRead = () => {
              void reader.cancel().catch(() => undefined);
              rej(attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError'));
            };
            attemptCtrl.signal.addEventListener('abort', onAbortRead, { once: true });
          });
          try {
            return await Promise.race([reader.read(), abortPromise]);
          } finally {
            if (onAbortRead) {
              attemptCtrl.signal.removeEventListener('abort', onAbortRead);
            }
          }
        };

        if (resp.body) {
          const reader = resp.body.getReader();
          const attemptStartMono = performance.now();
          const MAX_ATTEMPT_DURATION_MS = 2 * 60 * 60 * 1000; // 2 hours hard cap against 1-byte trickle stalls
          try {
            while (true) {
              if (signal?.aborted || attemptCtrl.signal.aborted) {
                void reader.cancel().catch(() => undefined);
                throw signal?.aborted
                  ? new DOMException('已取消', 'AbortError')
                  : attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError');
              }
              if (performance.now() - attemptStartMono > MAX_ATTEMPT_DURATION_MS) {
                throw new Error('模型下载耗时过长（疑似慢速卡顿连接），已中止并切换源。');
              }
              resetIdleTimer();
              const { done, value } = await readChunkWithAbort(reader);
              if (done) break;
              if (value && value.byteLength > 0) {
                if (written + value.byteLength > MAX_WHISPER_DOWNLOAD_BYTES) {
                  throw new Error('模型下载流体积超过安全上限（3.5 GB），已中止。');
                }
                await writeWithBackpressure(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
                written += value.byteLength;
                onProgress(written, expected, entry.source);
              }
            }
          } catch (readErr) {
            void reader.cancel().catch(() => undefined);
            throw readErr;
          }
        } else {
          resetIdleTimer();
          const rawArr = await Promise.race([
            resp.arrayBuffer(),
            new Promise<never>((_res, rej) => {
              if (attemptCtrl.signal.aborted) {
                rej(attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError'));
                return;
              }
              attemptCtrl.signal.addEventListener(
                'abort',
                () => rej(attemptCtrl.signal.reason ?? new DOMException('已取消', 'AbortError')),
                { once: true }
              );
            })
          ]);
          if (rawArr.byteLength > MAX_WHISPER_DOWNLOAD_BYTES) {
            throw new Error('模型下载体积超过安全上限（3.5 GB），已中止。');
          }
          const buf = Buffer.from(rawArr);
          await writeWithBackpressure(buf);
          written = buf.length;
          onProgress(written, expected, entry.source);
        }

        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }

        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }

        await new Promise<void>((res, rej) => {
          if (streamError) {
            rej(streamError);
            return;
          }
          out!.once('finish', res);
          out!.once('error', rej);
          out!.end();
        });
        out = null;

        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }

        if (Number.isFinite(totalHeader) && totalHeader > 0 && written !== totalHeader) {
          throw new Error(`模型下载不完整（已接收 ${written} / ${totalHeader} 字节）。`);
        }
        if (!(Number.isFinite(totalHeader) && totalHeader > 0)) {
          const minChunkedBytes = Math.max(WHISPER_MIN_MODEL_BYTES, Math.floor(fallbackExpected * 0.5));
          if (written < minChunkedBytes) {
            throw new Error(
              `模型下载疑似截断（未返回 Content-Length，仅接收 ${(written / 1_000_000).toFixed(2)} MB，远低于预期大小）。`
            );
          }
        }
        if (written <= 0) {
          throw new Error('模型下载为空文件。');
        }

        verifyWhisperModelFile(staging);
        if (shaHasher && expectedSha256) {
          const actualSha = shaHasher.digest('hex');
          if (actualSha !== expectedSha256) {
            throw new Error(
              `模型文件 SHA-256 完整性校验失败（${model}），文件可能损坏或被篡改，已自动丢弃。`
            );
          }
        }
        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        renameFileWithRetrySync(staging, destination);
        signal?.removeEventListener('abort', onExtAbort);
        return destination;
      } catch (err) {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        signal?.removeEventListener('abort', onExtAbort);
        await closeStream(out);
        try {
          if (fs.existsSync(staging)) fs.rmSync(staging, { force: true });
        } catch {
          // ignore cleanup failure
        }
        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        if (idleTimedOut) {
          lastErr = new Error(`从 ${entry.source} 下载超时，尝试切换镜像源。`);
          continue;
        }
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }
    throw lastErr ?? new Error('无法下载 Whisper 模型，请检查网络连接或手动选择本地模型文件。');
  }
}

export class WhisperService {
  constructor(
    private readonly executor?: (params: {
      wavPath: string;
      outputPrefix: string;
      modelPath: string;
      language: string;
      signal?: AbortSignal;
    }) => Promise<Buffer>
  ) {}

  private static async defaultExecute(params: {
    wavPath: string;
    outputPrefix: string;
    modelPath: string;
    language: string;
    signal?: AbortSignal;
  }): Promise<Buffer> {
    const cpuCount = os.cpus().length || 4;
    const threads = String(Math.max(1, Math.min(8, cpuCount - 2)));
    const args = [
      '-m',
      params.modelPath,
      '-f',
      params.wavPath,
      '-l',
      params.language || 'auto',
      '-oj',
      '-of',
      params.outputPrefix,
      '-np',
      '-t',
      threads
    ];
    // Bound whisper-cli execution to 10 min per chunk so corrupted models/GPU hangs never deadlock forever (QA-P2-15)
    const WHISPER_CHUNK_TIMEOUT_MS = 10 * 60 * 1000;
    let res = await runTool('whisper-cli', args, {
      signal: params.signal,
      timeoutMs: WHISPER_CHUNK_TIMEOUT_MS
    });
    const stderrLow = res.stderr.toLowerCase();
    const gpuFailure =
      stderrLow.includes('metal') ||
      stderrLow.includes('mtl') ||
      stderrLow.includes('cuda') ||
      stderrLow.includes('vulkan') ||
      stderrLow.includes('cublas') ||
      stderrLow.includes('opencl') ||
      res.stderr.includes('ggml_backend_buffer') ||
      res.stderr.includes('GGML_ASSERT');
    if (res.status !== 0 && !params.signal?.aborted && gpuFailure) {
      res = await runTool('whisper-cli', [...args, '-ng'], {
        signal: params.signal,
        timeoutMs: WHISPER_CHUNK_TIMEOUT_MS
      });
    }
    if (params.signal?.aborted) throw new DOMException('已取消', 'AbortError');
    if (res.status !== 0) {
      const lower = res.stderr.toLowerCase();
      if (
        lower.includes('not multilingual') ||
        (params.language && params.language !== 'en' && path.basename(params.modelPath).includes('.en.'))
      ) {
        throw new Error('当前 Whisper 模型仅支持英语（.en），请切换多语言模型。');
      }
      throw new Error(`本机 Whisper 转录失败，请检查模型文件是否完整。\n${res.stderr.slice(-400)}`);
    }
    const jsonPath = `${params.outputPrefix}.json`;
    if (!fs.existsSync(jsonPath)) {
      throw new Error('本机 Whisper 未输出转录结果文件。');
    }
    return fs.readFileSync(jsonPath);
  }

  async transcribe(params: {
    source: Source;
    start: number;
    length: number;
    settings: WhisperSettings;
    modelsFolder?: string;
    signal?: AbortSignal;
  }): Promise<VoiceResult> {
    const modelPath = resolveWhisperModelPath(params.settings, params.modelsFolder);
    if (params.settings.model === 'custom' && !params.settings.customPath.trim()) {
      throw new Error('请在「接口设置」选择本地 Whisper 模型文件（.bin）。');
    }
    if (!fs.existsSync(modelPath)) {
      if (params.settings.model === 'custom') {
        throw new Error('找不到所选的本地 Whisper 模型文件，请重新选择。');
      }
      const meta = WHISPER_MODELS.find((m) => m.id === params.settings.model);
      throw new Error(
        `尚未下载 Whisper 模型（${meta?.shortName ?? params.settings.model}）。请在「接口设置」点击下载，或切换为自定义本地模型。`
      );
    }
    verifyWhisperModelFile(modelPath);

    if (params.source.audio == null) {
      return { language: params.source.forcedLanguage || null, segments: [] };
    }
    const temp = createTempWorkDir('dramacut-whisper-');
    try {
      const wavPath = path.join(temp, 'chunk.wav');
      await extractAudioWAV(params.source, params.start, params.length, wavPath, params.signal);
      const outputPrefix = path.join(temp, 'result');
      const run = this.executor ?? WhisperService.defaultExecute;
      const jsonData = await run({
        wavPath,
        outputPrefix,
        modelPath,
        language: params.source.forcedLanguage,
        signal: params.signal
      });
      const decoded = parseJSONResponse<{
        result?: { language?: string };
        transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: unknown }>;
      }>(jsonData, '本机 Whisper');
      const rawLang = typeof decoded.result?.language === 'string' ? decoded.result.language.trim() : '';
      const detectedLanguage =
        rawLang && rawLang.toLowerCase() !== 'auto'
          ? rawLang
          : params.source.forcedLanguage || null;

      const segments: VoiceSegment[] = [];
      for (const item of Array.isArray(decoded.transcription) ? decoded.transcription : []) {
        const text = typeof item?.text === 'string' ? item.text.trim() : '';
        if (isWhisperNonSpeech(text)) continue;
        const fromMs = Number(item?.offsets?.from);
        const toMs = Number(item?.offsets?.to);
        if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) continue;
        segments.push({
          start: fromMs / 1000.0,
          end: toMs / 1000.0,
          text,
          language: detectedLanguage ?? undefined
        });
      }
      return { language: detectedLanguage, segments };
    } finally {
      cleanupTempWorkDir(temp);
    }
  }
}

// ============================================================================
// Connection Tester
// ============================================================================

export async function testConnections(params: {
  settings: VoiceSettings;
  groqKey: string;
  bailianKey: string;
  openAIKey: string;
  magpieKey: string;
  modelsFolder?: string;
  service?: AIService;
}): Promise<ConnectionTestReport> {
  const ai = params.service ?? new AIService();

  const checkVoice = async (): Promise<{ ok: boolean; message: string }> => {
    const s = params.settings;
    if (s.provider === '本机 Whisper') {
      try {
        const mp = resolveWhisperModelPath(s.whisper, params.modelsFolder);
        if (s.whisper.model === 'custom' && !s.whisper.customPath.trim()) {
          throw new Error('请在「接口设置」选择本地 Whisper 模型文件（.bin）。');
        }
        verifyWhisperModelFile(mp);
        const probe = await runTool('whisper-cli', ['-h'], { timeoutMs: 8_000 });
        if (probe.status === 0 || probe.stderr.length > 0 || probe.stdout.length > 0) {
          const shortName =
            s.whisper.model === 'custom'
              ? path.basename(mp)
              : WHISPER_MODELS.find((m) => m.id === s.whisper.model)?.shortName ?? s.whisper.model;
          return { ok: true, message: `本机 Whisper（${shortName}）模型与引擎已就绪` };
        }
        return { ok: false, message: `本机 whisper-cli 启动异常（退出码 ${probe.status}）` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    if (s.provider === '阿里云百炼') {
      const key = params.bailianKey.trim();
      try {
        validateBailianWorkspace(s.workspace);
        if (!key) return { ok: false, message: '未填写阿里云百炼 API Key' };
        const asrModel = s.workspace.asrModel.trim() || 'qwen3-asr-flash-filetrans';
        const uploadAPI = BAILIAN_REGIONS[s.workspace.region].uploadAPI;
        await ai.send(
          `https://${uploadAPI}/api/v1/uploads?action=getPolicy&model=${encodeURIComponent(asrModel)}`,
          {
            method: 'GET',
            timeoutMs: 20000,
            service: '百炼转录自检',
            headers: { Authorization: `Bearer ${key}` }
          }
        );
        return {
          ok: true,
          message: `百炼转录（${BAILIAN_REGIONS[s.workspace.region].label} · ${asrModel}）连通正常`
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    const key = params.groqKey.trim();
    if (!key) return { ok: false, message: '未填写 Groq API Key' };
    try {
      await ai.send('https://api.groq.com/openai/v1/models', {
        method: 'GET',
        timeoutMs: 20000,
        service: 'Groq 自检',
        headers: { Authorization: `Bearer ${key}` }
      });
      return { ok: true, message: `Groq API（${s.groqModel}）连通正常` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  };

  const checkVision = async (): Promise<{ ok: boolean; message: string }> => {
    const s = params.settings;
    if (s.vision === 'OpenAI') {
      const key = params.openAIKey.trim();
      if (!key) return { ok: false, message: '未填写 OpenAI API Key' };
      try {
        validateOpenAISettings(s.openAI);
        const list = await ai.fetchOpenAIModels(s.openAI, key);
        const model = s.openAI.model.trim() || 'gpt-5.4-mini';
        if (list.includes(model)) {
          return { ok: true, message: `OpenAI 接口（${model}）连通正常` };
        }
        return { ok: true, message: `OpenAI 接口连通正常（共 ${list.length} 个模型，当前：${model}）` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    if (s.vision === '阿里云百炼') {
      const key = params.bailianKey.trim();
      try {
        validateBailianWorkspace(s.workspace);
        if (!key) return { ok: false, message: '未填写阿里云百炼 API Key' };
        const visualModel = s.workspace.visualModel.trim() || 'qwen3-vl-plus';
        const endpoint = `https://${s.workspace.id}.${s.workspace.region}.maas.aliyuncs.com/compatible-mode/v1/chat/completions`;
        await ai.send(endpoint, {
          method: 'POST',
          timeoutMs: 25000,
          service: '百炼千问 VL 自检',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: visualModel,
            enable_thinking: false,
            max_tokens: 16,
            messages: [{ role: 'user', content: '连接测试，请仅输出 json 对象 {"ok":true}' }],
            response_format: { type: 'json_object' }
          })
        });
        return { ok: true, message: `百炼 ${visualModel}（${s.workspace.id}）鉴权与模型可用` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    }

    try {
      validateMagpieSettings(s.magpie);
      const list = await new MagpieService(ai, s.magpie, params.magpieKey).models();
      const model = s.magpie.model.trim();
      if (list.includes(model)) {
        return { ok: true, message: `Magpie 网关连通正常，已匹配模型「${model}」` };
      }
      const suggestions = list.slice(0, 3).join('、');
      return {
        ok: false,
        message: `Magpie 网关已连通（共 ${list.length} 个模型），但不存在模型「${model}」（需填写 provider/model 格式）。请点击「拉取模型」选择可用模型${suggestions ? `（如 ${suggestions}）` : ''}。`
      };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  };

  const [v, g] = await Promise.all([checkVoice(), checkVision()]);
  const vIcon = v.ok ? '✓' : '✕';
  const gIcon = g.ok ? '✓' : '✕';
  return {
    voiceOK: v.ok,
    voiceMessage: v.message,
    visionOK: g.ok,
    visionMessage: g.message,
    allOK: v.ok && g.ok,
    summaryText: `${vIcon} 转录服务：${v.message}\n${gIcon} 剧情画面：${g.message}`
  };
}
