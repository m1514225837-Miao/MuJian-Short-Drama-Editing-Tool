import {
  GROQ_MODELS,
  type AnalysisCostEstimate,
  type AnalysisVisionDetail,
  type BailianRegion,
  type BailianWorkspace,
  type CostPricingSource,
  type CustomVisionPricing,
  type Source,
  type VoiceSettings
} from './types';

// ============================================================================
// Constants & Pricing Catalog
// ============================================================================

export const YUAN_PER_DOLLAR = 7.2;
export const ANALYSIS_WINDOW_LENGTH = 150.0;
export const ANALYSIS_WINDOW_OVERLAP = 30.0;

export interface ModelTokenPricingUSD {
  /** USD per 1,000,000 input tokens */
  inputPerMillion: number;
  /** USD per 1,000,000 output tokens */
  outputPerMillion: number;
  source: CostPricingSource;
  matchedLabel: string;
}

interface CatalogPricingRule {
  match: RegExp;
  label: string;
  inputPerMillion: number;
  outputPerMillion: number;
}

/**
 * Reference API token pricing in USD / 1M tokens for OpenAI & OpenAI-compatible gateways (incl. Magpie).
 * Rules are ordered from most specific to most general.
 */
const OPENAI_COMPAT_PRICING_RULES: CatalogPricingRule[] = [
  // OpenAI GPT-5.4 / GPT-5 series
  { match: /\bgpt-5\.4-nano\b/i, label: 'gpt-5.4-nano', inputPerMillion: 0.2, outputPerMillion: 1.25 },
  { match: /\bgpt-5\.4-mini\b/i, label: 'gpt-5.4-mini', inputPerMillion: 0.75, outputPerMillion: 4.5 },
  { match: /\bgpt-5\.4\b/i, label: 'gpt-5.4', inputPerMillion: 2.5, outputPerMillion: 15.0 },
  { match: /\bgpt-5-nano\b/i, label: 'gpt-5-nano', inputPerMillion: 0.05, outputPerMillion: 0.4 },
  { match: /\bgpt-5-mini\b/i, label: 'gpt-5-mini', inputPerMillion: 0.25, outputPerMillion: 2.0 },
  { match: /\bgpt-5\b/i, label: 'gpt-5', inputPerMillion: 1.25, outputPerMillion: 10.0 },
  // OpenAI GPT-4.1 / GPT-4o series
  { match: /\bgpt-4\.1-nano\b/i, label: 'gpt-4.1-nano', inputPerMillion: 0.1, outputPerMillion: 0.4 },
  { match: /\bgpt-4\.1-mini\b/i, label: 'gpt-4.1-mini', inputPerMillion: 0.4, outputPerMillion: 1.6 },
  { match: /\bgpt-4\.1\b/i, label: 'gpt-4.1', inputPerMillion: 2.0, outputPerMillion: 8.0 },
  { match: /\bgpt-4o-mini\b/i, label: 'gpt-4o-mini', inputPerMillion: 0.15, outputPerMillion: 0.6 },
  { match: /\bgpt-4o\b/i, label: 'gpt-4o', inputPerMillion: 2.5, outputPerMillion: 10.0 },
  { match: /\bo4-mini\b/i, label: 'o4-mini', inputPerMillion: 1.1, outputPerMillion: 4.4 },
  { match: /\bo3-mini\b/i, label: 'o3-mini', inputPerMillion: 1.1, outputPerMillion: 4.4 },
  { match: /\bo3\b/i, label: 'o3', inputPerMillion: 2.0, outputPerMillion: 8.0 },
  // Anthropic Claude (frequently routed via Magpie / compatible gateways)
  { match: /claude[-._]?(?:3\.5|3-5|4(?:\.\d)?)[-._]?haiku|haiku[-._]?(?:3\.5|4)/i, label: 'Claude Haiku', inputPerMillion: 0.8, outputPerMillion: 4.0 },
  { match: /claude[-._]?(?:3\.5|3\.7|4(?:\.\d)?)[-._]?sonnet|sonnet[-._]?(?:3\.5|3\.7|4)/i, label: 'Claude Sonnet', inputPerMillion: 3.0, outputPerMillion: 15.0 },
  { match: /claude[-._]?(?:3|4(?:\.\d)?)[-._]?opus|opus[-._]?4/i, label: 'Claude Opus', inputPerMillion: 15.0, outputPerMillion: 75.0 },
  // Google Gemini
  { match: /gemini[-._]?2(?:\.\d)?[-._]?flash[-._]?lite/i, label: 'Gemini Flash-Lite', inputPerMillion: 0.1, outputPerMillion: 0.4 },
  { match: /gemini[-._]?(?:2\.5|2\.0|3(?:\.\d)?)[-._]?flash/i, label: 'Gemini Flash', inputPerMillion: 0.3, outputPerMillion: 2.5 },
  { match: /gemini[-._]?(?:2\.5|2\.0|3(?:\.\d)?)[-._]?pro/i, label: 'Gemini Pro', inputPerMillion: 1.25, outputPerMillion: 10.0 },
  // Qwen via OpenAI-compatible gateways
  { match: /qwen[\d.]*-?vl-?flash/i, label: 'Qwen VL Flash', inputPerMillion: 0.15 / YUAN_PER_DOLLAR, outputPerMillion: 1.2 / YUAN_PER_DOLLAR },
  { match: /qwen[\d.]*-?vl-?plus/i, label: 'Qwen VL Plus', inputPerMillion: 1.0 / YUAN_PER_DOLLAR, outputPerMillion: 10.0 / YUAN_PER_DOLLAR },
  { match: /qwen[\d.]*-?vl-?max/i, label: 'Qwen VL Max', inputPerMillion: 3.0 / YUAN_PER_DOLLAR, outputPerMillion: 9.0 / YUAN_PER_DOLLAR },
  // DeepSeek
  { match: /deepseek[-._]?(?:chat|v3)/i, label: 'DeepSeek V3', inputPerMillion: 0.27, outputPerMillion: 1.1 },
  { match: /deepseek[-._]?(?:reasoner|r1)/i, label: 'DeepSeek R1', inputPerMillion: 0.55, outputPerMillion: 2.19 }
];

interface BailianVLPricingCNY {
  match: RegExp;
  label: string;
  /** CNY per 1M input tokens (cn-beijing baseline) */
  inputPerMillionCNY: number;
  /** CNY per 1M output tokens (cn-beijing baseline) */
  outputPerMillionCNY: number;
}

const BAILIAN_VL_PRICING_RULES: BailianVLPricingCNY[] = [
  { match: /vl-?flash/i, label: 'qwen-vl-flash', inputPerMillionCNY: 0.15, outputPerMillionCNY: 1.2 },
  { match: /vl-?max/i, label: 'qwen-vl-max', inputPerMillionCNY: 3.0, outputPerMillionCNY: 9.0 },
  { match: /vl-?72b/i, label: 'qwen2.5-vl-72b', inputPerMillionCNY: 16.0, outputPerMillionCNY: 48.0 },
  { match: /vl-?7b/i, label: 'qwen2.5-vl-7b', inputPerMillionCNY: 2.0, outputPerMillionCNY: 5.0 },
  { match: /vl-?plus/i, label: 'qwen3-vl-plus', inputPerMillionCNY: 1.0, outputPerMillionCNY: 10.0 }
];

const BAILIAN_REGION_MULTIPLIER: Record<BailianRegion, number> = {
  'cn-beijing': 1.0,
  'ap-southeast-1': 1.2
};

export function resolveBailianASRPricePerSecCNY(region: BailianRegion, asrModel: string): number {
  const m = (asrModel || '').trim().toLowerCase();
  if (m.includes('paraformer')) {
    return region === 'ap-southeast-1' ? 0.0001 : 0.00008;
  }
  return region === 'ap-southeast-1' ? 0.00026 : 0.00022;
}

export function estimateBailianASRCostUSD(ws: BailianWorkspace, seconds: number): number {
  const rateCNY = resolveBailianASRPricePerSecCNY(ws.region, ws.asrModel);
  return (Math.ceil(Math.max(0, seconds)) * rateCNY) / YUAN_PER_DOLLAR;
}

export function estimateGroqASRCostUSD(seconds: number, groqRatePerHour = 0.04): number {
  return (Math.max(10, Math.max(0, seconds)) * groqRatePerHour) / 3600.0;
}

export function resolveVisionModelPricing(params: {
  provider: 'OpenAI' | 'Magpie' | '阿里云百炼';
  model: string;
  bailianRegion?: BailianRegion;
  customPricing?: CustomVisionPricing | null;
}): ModelTokenPricingUSD {
  const custom = params.customPricing;
  if (custom?.mode === 'free') {
    return {
      inputPerMillion: 0,
      outputPerMillion: 0,
      source: 'free',
      matchedLabel: '订阅/免费网关'
    };
  }
  if (custom?.mode === 'custom') {
    const inp = Number.isFinite(custom.inputPerMillionUSD) ? Math.max(0, custom.inputPerMillionUSD) : 0;
    const out = Number.isFinite(custom.outputPerMillionUSD) ? Math.max(0, custom.outputPerMillionUSD) : 0;
    return {
      inputPerMillion: inp,
      outputPerMillion: out,
      source: 'custom',
      matchedLabel: '自定义单价'
    };
  }

  const rawModel = (params.model || '').trim();
  if (params.provider === '阿里云百炼') {
    const region = params.bailianRegion ?? 'cn-beijing';
    const mult = BAILIAN_REGION_MULTIPLIER[region] ?? 1.0;
    const matched = BAILIAN_VL_PRICING_RULES.find((r) => r.match.test(rawModel));
    if (matched) {
      return {
        inputPerMillion: (matched.inputPerMillionCNY * mult) / YUAN_PER_DOLLAR,
        outputPerMillion: (matched.outputPerMillionCNY * mult) / YUAN_PER_DOLLAR,
        source: 'catalog',
        matchedLabel: `${matched.label} (${region === 'ap-southeast-1' ? '新加坡' : '北京'})`
      };
    }
    return {
      inputPerMillion: (1.0 * mult) / YUAN_PER_DOLLAR,
      outputPerMillion: (10.0 * mult) / YUAN_PER_DOLLAR,
      source: 'fallback',
      matchedLabel: rawModel || '百炼参考价'
    };
  }

  // Strip provider prefix like "openai/gpt-5.4-mini" or "group/auto-..."
  const normalized = rawModel.includes('/') ? rawModel.slice(rawModel.lastIndexOf('/') + 1) : rawModel;
  const matched =
    OPENAI_COMPAT_PRICING_RULES.find((r) => r.match.test(normalized)) ??
    OPENAI_COMPAT_PRICING_RULES.find((r) => r.match.test(rawModel));
  if (matched) {
    return {
      inputPerMillion: matched.inputPerMillion,
      outputPerMillion: matched.outputPerMillion,
      source: 'catalog',
      matchedLabel: matched.label
    };
  }

  // Default fallback (gpt-5.4-mini reference tier)
  return {
    inputPerMillion: 0.75,
    outputPerMillion: 4.5,
    source: 'fallback',
    matchedLabel: rawModel || '参考默认价'
  };
}

export function calculateTokenCostUSD(
  inputTokens: number,
  outputTokens: number,
  pricing: Pick<ModelTokenPricingUSD, 'inputPerMillion' | 'outputPerMillion'>
): number {
  const safeIn = Number.isFinite(inputTokens) ? Math.max(0, inputTokens) : 0;
  const safeOut = Number.isFinite(outputTokens) ? Math.max(0, outputTokens) : 0;
  return (safeIn * pricing.inputPerMillion + safeOut * pricing.outputPerMillion) / 1_000_000;
}

// ============================================================================
// Accurate Text & Vision Image Token Estimators
// ============================================================================

/**
 * Estimates LLM token count for mixed Chinese / Latin / numeric text without
 * over-counting UTF-8 bytes by 2.5x–3x.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let asciiWordChars = 0;
  let otherChars = 0;

  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjkCount += 1;
    } else if (
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x20
    ) {
      asciiWordChars += 1;
    } else {
      otherChars += 1;
    }
  }

  return Math.ceil(cjkCount * 1.15 + asciiWordChars * 0.28 + otherChars * 0.55);
}

/**
 * Estimates image tokens per extracted frame based on actual provider tokenization:
 * - OpenAI/Magpie detail='low': fixed ~85 tokens per frame (not 1000!)
 * - OpenAI/Magpie detail='high' (720px max edge portrait ~405x720): ~425 tokens per frame
 * - Bailian Qwen-VL (28x28 patch grid): 480px portrait ~220 tokens, 720px ~480 tokens
 */
export function estimateImageTokensPerFrame(
  provider: 'OpenAI' | 'Magpie' | '阿里云百炼',
  detail: AnalysisVisionDetail = 'standard'
): number {
  if (provider === '阿里云百炼') {
    return detail === 'high' ? 480 : 220;
  }
  return detail === 'high' ? 425 : 85;
}

export function estimateVisionRequestCostUSD(params: {
  provider: 'OpenAI' | 'Magpie' | '阿里云百炼';
  model: string;
  bailianRegion?: BailianRegion;
  customPricing?: CustomVisionPricing | null;
  systemText: string;
  userPrompt: string;
  lowDetailFrames: number;
  highDetailFrames?: number;
  expectedOutputTokens?: number;
}): { inputTokens: number; outputTokens: number; costUSD: number } {
  const pricing = resolveVisionModelPricing({
    provider: params.provider,
    model: params.model,
    bailianRegion: params.bailianRegion,
    customPricing: params.customPricing
  });

  const lowCount = Math.max(0, params.lowDetailFrames);
  const highCount = Math.max(0, params.highDetailFrames ?? 0);
  const totalFrames = lowCount + highCount;

  // Each frame carries a short timestamp caption (~14 tokens) + visual tokens
  const imageTokens =
    lowCount * estimateImageTokensPerFrame(params.provider, 'standard') +
    highCount * estimateImageTokensPerFrame(params.provider, 'high') +
    totalFrames * 14;

  const textTokens =
    estimateTextTokens(params.systemText) + estimateTextTokens(params.userPrompt) + 120; // schema / framing overhead

  const inputTokens = textTokens + imageTokens;
  const outputTokens = params.expectedOutputTokens ?? (totalFrames > 0 ? 700 : 520);
  return {
    inputTokens,
    outputTokens,
    costUSD: calculateTokenCostUSD(inputTokens, outputTokens, pricing)
  };
}

// ============================================================================
// Physics-Based Window & Project Cost Modeling + Historical Calibration
// ============================================================================

export function computeAnalysisWindowSpans(
  duration: number,
  visualThrough: number
): Array<{ start: number; end: number }> {
  const spans: Array<{ start: number; end: number }> = [];
  if (!Number.isFinite(duration) || duration <= 0) return spans;
  // Cap extreme tampered durations & total windows to prevent OOM / UI hangs (CHAOS-09)
  const MAX_ANALYSIS_DURATION_SEC = 24 * 3600;
  const MAX_ANALYSIS_WINDOWS = 1000;
  const safeDuration = Math.min(duration, MAX_ANALYSIS_DURATION_SEC);
  const safeThrough = Number.isFinite(visualThrough) ? visualThrough : 0;
  let cursor = Math.max(0, Math.min(safeDuration, safeThrough));
  while (cursor < safeDuration - 0.001 && spans.length < MAX_ANALYSIS_WINDOWS) {
    const end = Math.min(cursor + ANALYSIS_WINDOW_LENGTH, safeDuration);
    spans.push({ start: cursor, end });
    if (end >= safeDuration - 0.001) break;
    const next = Math.max(cursor + ANALYSIS_WINDOW_OVERLAP, end - ANALYSIS_WINDOW_OVERLAP);
    if (next <= cursor) break;
    cursor = next;
  }
  return spans;
}

export interface SourceAnalysisCostBreakdown {
  voice: number;
  textScreen: number;
  visualReview: number;
  windowsCount: number;
  estimatedFrames: number;
  expectedInputTokens: number;
  expectedOutputTokens: number;
}

export function estimateDetailedSourceAnalysis(params: {
  source: Source;
  voiceSettings: VoiceSettings;
  visionDetail?: AnalysisVisionDetail;
  focusInstructionLengthTokens?: number;
  calibrationFactor?: number;
}): SourceAnalysisCostBreakdown {
  const { source, voiceSettings } = params;
  const visionDetail: AnalysisVisionDetail = params.visionDetail ?? 'standard';
  const focusTokens = Math.max(0, params.focusInstructionLengthTokens ?? 180);
  const calibration = Math.max(0.55, Math.min(1.85, params.calibrationFactor ?? 1.0));

  if (source.highlights != null) {
    return {
      voice: 0,
      textScreen: 0,
      visualReview: 0,
      windowsCount: 0,
      estimatedFrames: 0,
      expectedInputTokens: 0,
      expectedOutputTokens: 0
    };
  }

  // 1. Voice ASR
  const remainingAudio = Math.max(
    0,
    source.duration - source.through - (source.bailianTask?.length ?? 0)
  );
  let voice = 0;
  if (source.audio != null && remainingAudio > 0 && voiceSettings.provider !== '本机 Whisper') {
    if (voiceSettings.provider === '阿里云百炼') {
      voice = estimateBailianASRCostUSD(voiceSettings.workspace, remainingAudio);
    } else {
      const groqRate =
        GROQ_MODELS.find((m) => m.id === voiceSettings.groqModel)?.hourlyPriceUSD ?? 0.04;
      voice = estimateGroqASRCostUSD(remainingAudio, groqRate);
    }
  }

  // 2. Vision / Text 2-Pass windows
  const spans = computeAnalysisWindowSpans(source.duration, source.visualThrough);
  if (spans.length === 0) {
    return {
      voice,
      textScreen: 0,
      visualReview: 0,
      windowsCount: 0,
      estimatedFrames: 0,
      expectedInputTokens: 0,
      expectedOutputTokens: 0
    };
  }

  const visionProvider = voiceSettings.vision;
  const visionModel =
    visionProvider === '阿里云百炼'
      ? voiceSettings.workspace.visualModel || 'qwen3-vl-plus'
      : visionProvider === 'Magpie'
        ? voiceSettings.magpie.model || ''
        : voiceSettings.openAI.model || 'gpt-5.4-mini';

  const pricing = resolveVisionModelPricing({
    provider: visionProvider,
    model: visionModel,
    bailianRegion: voiceSettings.workspace.region,
    customPricing: voiceSettings.customVisionPricing
  });

  const hasTranscriptReady = source.through >= source.duration - 0.1 && source.segments.length > 0;
  const bgStepSec = visionDetail === 'high' ? 10.0 : 15.0;
  const lowImgTok = estimateImageTokensPerFrame(visionProvider, 'standard');
  const highImgTok = estimateImageTokensPerFrame(visionProvider, 'high');

  let textScreen = 0;
  let visualReview = 0;
  let totalFrames = 0;
  let expectedInputTokens = 0;
  let expectedOutputTokens = 0;

  // Base system instructions + JSON schema overhead
  const baseSystemTokens = 320;

  for (let wIdx = 0; wIdx < spans.length; wIdx++) {
    const span = spans[wIdx];
    const spanSec = Math.max(1, span.end - span.start);

    // Dialogue tokens in this window: exact if already transcribed, otherwise duration-proportional
    let dialogueTokens = 0;
    let hasDialogueInWindow = source.audio != null;
    if (hasTranscriptReady) {
      const segs = source.segments.filter((s) => s.end > span.start && s.start < span.end);
      hasDialogueInWindow = segs.length > 0;
      if (segs.length > 0) {
        const joined = segs
          .map((s) => `${s.start.toFixed(2)}-${s.end.toFixed(2)} ${s.text}`)
          .join('\n');
        dialogueTokens = estimateTextTokens(joined);
      }
    } else if (source.audio != null) {
      // Short-drama dialogue density empirically averages ~10.5 tokens/sec (incl. timestamps)
      dialogueTokens = Math.round(spanSec * 10.5);
    }

    const prevSummaryTokens = wIdx > 0 ? 110 : 0;

    // Pass 1: Text proposal (skipped if no dialogue or already proposed in resumed first window)
    const skipPass1 = !hasDialogueInWindow || (wIdx === 0 && source.proposed != null);
    if (!skipPass1) {
      const p1In = Math.round(
        (baseSystemTokens + focusTokens + prevSummaryTokens + dialogueTokens + 80) * calibration
      );
      const p1Out = Math.round(
        Math.max(180, Math.min(620, 140 + (spanSec / ANALYSIS_WINDOW_LENGTH) * 340)) * calibration
      );
      textScreen += calculateTokenCostUSD(p1In, p1Out, pricing);
      expectedInputTokens += p1In;
      expectedOutputTokens += p1Out;
    }

    // Pass 2: Visual sampling & review
    const expectedCandidates = Math.max(1, Math.min(4, Math.round((spanSec / ANALYSIS_WINDOW_LENGTH) * 3.2)));
    const candidateFramesPerPick = visionDetail === 'high' ? 4 : 3.4;
    const candidateFrames = Math.round(expectedCandidates * candidateFramesPerPick);
    const rawBgFrames = Math.max(1, Math.ceil(spanSec / bgStepSec));
    // Roughly 30% of background timestamps fall inside candidate spans and are skipped
    const bgFrames = Math.max(1, Math.round(rawBgFrames * 0.72));
    const windowFrames = candidateFrames + bgFrames;
    totalFrames += windowFrames;

    // In high detail mode, candidate key frames use high detail while background scan stays low detail
    const frameVisualTokens =
      visionDetail === 'high'
        ? candidateFrames * highImgTok + bgFrames * lowImgTok
        : windowFrames * lowImgTok;
    const frameCaptionTokens = windowFrames * 14;
    const proposalsJsonTokens = expectedCandidates * 85;

    const p2In = Math.round(
      (baseSystemTokens +
        focusTokens +
        prevSummaryTokens +
        dialogueTokens +
        proposalsJsonTokens +
        frameCaptionTokens +
        frameVisualTokens +
        100) *
        calibration
    );
    const p2Out = Math.round(
      Math.max(220, Math.min(820, 180 + (spanSec / ANALYSIS_WINDOW_LENGTH) * 440)) * calibration
    );
    visualReview += calculateTokenCostUSD(p2In, p2Out, pricing);
    expectedInputTokens += p2In;
    expectedOutputTokens += p2Out;
  }

  return {
    voice,
    textScreen,
    visualReview,
    windowsCount: spans.length,
    estimatedFrames: totalFrames,
    expectedInputTokens,
    expectedOutputTokens
  };
}

/**
 * Calibrates token estimates from already-analyzed episodes in the same project
 * when their recorded actual tokens are available.
 */
export function computeProjectCalibrationFactor(params: {
  analyzedSources: Source[];
  voiceSettings: VoiceSettings;
  visionDetail: AnalysisVisionDetail;
  focusInstructionLengthTokens: number;
}): { factor: number; sampleCount: number } {
  const ratios: number[] = [];

  for (const src of params.analyzedSources) {
    if (src.highlights == null) continue;
    if (!Number.isFinite(src.duration) || src.duration < 10) continue;
    const actualTotalTokens = (src.inputTokens || 0) + (src.outputTokens || 0);
    if (actualTotalTokens <= 200) continue;
    // Skip sources whose tokens were likely dominated by heavy translations (> 2x dialogue segments)
    const simCopy: Source = {
      ...src,
      highlights: null,
      visualThrough: 0,
      proposed: null
    };
    const baseline = estimateDetailedSourceAnalysis({
      source: simCopy,
      voiceSettings: params.voiceSettings,
      visionDetail: params.visionDetail,
      focusInstructionLengthTokens: params.focusInstructionLengthTokens,
      calibrationFactor: 1.0
    });
    const baseTotal = baseline.expectedInputTokens + baseline.expectedOutputTokens;
    if (baseTotal > 200) {
      const ratio = actualTotalTokens / baseTotal;
      if (Number.isFinite(ratio) && ratio >= 0.4 && ratio <= 2.4) {
        ratios.push(ratio);
      }
    }
  }

  if (ratios.length === 0) return { factor: 1.0, sampleCount: 0 };
  const avg = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  // Blend gently towards empirical average based on sample count (up to 75% weight)
  const weight = Math.min(0.75, ratios.length * 0.28);
  const blended = 1.0 * (1 - weight) + avg * weight;
  return {
    factor: Math.max(0.6, Math.min(1.75, blended)),
    sampleCount: ratios.length
  };
}

export function estimateProjectAnalysisSummary(params: {
  allProjectSources: Source[];
  targetSources: Source[];
  checkedCount: number;
  voiceSettings: VoiceSettings;
  visionDetail?: AnalysisVisionDetail;
  focusInstruction?: string;
  extraSpentUSD?: number;
}): AnalysisCostEstimate {
  const visionDetail: AnalysisVisionDetail = params.visionDetail ?? 'standard';
  const focusTokens = Math.max(140, estimateTextTokens(params.focusInstruction ?? ''));
  const vs = params.voiceSettings;

  const visionProvider = vs.vision;
  const visionModelRaw =
    visionProvider === '阿里云百炼'
      ? vs.workspace.visualModel || 'qwen3-vl-plus'
      : visionProvider === 'Magpie'
        ? vs.magpie.model || '未填模型'
        : vs.openAI.model || 'gpt-5.4-mini';

  const pricing = resolveVisionModelPricing({
    provider: visionProvider,
    model: visionModelRaw,
    bailianRegion: vs.workspace.region,
    customPricing: vs.customVisionPricing
  });

  const voiceProviderLabel =
    vs.provider === '本机 Whisper'
      ? '本机 Whisper (免费)'
      : vs.provider === '阿里云百炼'
        ? `百炼 · ${vs.workspace.asrModel || 'qwen3-asr-flash-filetrans'}`
        : `Groq · ${vs.groqModel === 'whisper-large-v3' ? 'Whisper V3' : 'Whisper Turbo'}`;

  const visionModelLabel = `${visionProvider} · ${visionModelRaw}`;

  const currentProjectSpent =
    (Number.isFinite(params.extraSpentUSD) ? Math.max(0, params.extraSpentUSD!) : 0) +
    params.allProjectSources.reduce(
      (sum, s) =>
        sum +
        (Number.isFinite(s.voiceCost) ? s.voiceCost : 0) +
        (Number.isFinite(s.aiCost) ? s.aiCost : 0),
      0
    );

  // Calibrate using already-analyzed episodes (excluding episodes currently being simulated as unanalyzed)
  const targetIDs = new Set(params.targetSources.map((s) => s.id));
  const calibrationPool = params.allProjectSources.filter(
    (s) => s.highlights != null && !targetIDs.has(s.id)
  );
  const calibration = computeProjectCalibrationFactor({
    analyzedSources: calibrationPool,
    voiceSettings: vs,
    visionDetail,
    focusInstructionLengthTokens: focusTokens
  });

  let voice = 0;
  let textScreen = 0;
  let visualReview = 0;
  let windowsCount = 0;
  let estimatedFrames = 0;

  for (const src of params.targetSources) {
    const item = estimateDetailedSourceAnalysis({
      source: src,
      voiceSettings: vs,
      visionDetail,
      focusInstructionLengthTokens: focusTokens,
      calibrationFactor: calibration.factor
    });
    voice += item.voice;
    textScreen += item.textScreen;
    visualReview += item.visualReview;
    windowsCount += item.windowsCount;
    estimatedFrames += item.estimatedFrames;
  }

  // Director step (1 text-only JSON call after episodes finish)
  let director = 0;
  const totalCandidateSources = Math.max(params.targetSources.length, params.checkedCount);
  if (params.targetSources.length > 0 && totalCandidateSources > 0) {
    const estClips = Math.min(80, Math.max(4, totalCandidateSources * 4));
    const dirIn = 460 + focusTokens + estClips * 46;
    const dirOut = Math.min(2000, Math.max(380, totalCandidateSources > 4 ? totalCandidateSources * 120 : 480));
    director = calculateTokenCostUSD(dirIn, dirOut, pricing);
  }

  const vision = textScreen + visualReview;
  const total = voice + vision + director;
  // Tighter band if calibrated from project history
  const lowRatio = calibration.sampleCount > 0 ? 0.85 : 0.78;
  const highRatio = calibration.sampleCount > 0 ? 1.2 : 1.32;
  const lowTotal = voice + (vision + director) * lowRatio;
  const highTotal = voice + (vision + director) * highRatio;

  return {
    voice,
    vision,
    director,
    total,
    lowTotal,
    highTotal,
    cnyRate: YUAN_PER_DOLLAR,
    episodesCount: params.targetSources.length,
    windowsCount,
    estimatedFrames,
    voiceProviderLabel,
    visionModelLabel,
    pricingSource: pricing.source,
    calibratedFromEpisodes: calibration.sampleCount,
    currentProjectSpent,
    breakdown: {
      voice,
      textScreen,
      visualReview,
      director
    }
  };
}
