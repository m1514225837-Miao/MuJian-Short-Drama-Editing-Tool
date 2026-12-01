// ============================================================================
// Core Domain Models & Cross-Platform Contracts (1:1 parity with macOS Studio)
// ============================================================================

export type WorkspaceModule =
  | 'montage'
  | 'effects'
  | 'stitch'
  | 'mediaLibrary'
  | 'projects';

export const WORKSPACE_MODULES: Array<{
  id: WorkspaceModule;
  label: string;
  icon: string;
}> = [
  { id: 'montage', label: '混剪台', icon: 'sparkles' },
  { id: 'effects', label: '特效台', icon: 'wand' },
  { id: 'stitch', label: '拼接台', icon: 'columns' },
  { id: 'mediaLibrary', label: '素材库', icon: 'film-stack' },
  { id: 'projects', label: '我的项目', icon: 'folder' }
];

export type AppearanceMode = '黑夜模式' | '白天模式' | '跟随系统';
export const APPEARANCE_MODES: AppearanceMode[] = ['黑夜模式', '白天模式', '跟随系统'];

export type ExportResolution = '沿用首段画幅' | '1080×1920 高清竖屏' | '720×1280 标准竖屏';
export const EXPORT_RESOLUTIONS: ExportResolution[] = [
  '沿用首段画幅',
  '1080×1920 高清竖屏',
  '720×1280 标准竖屏'
];

export const MAX_EXPORT_DIMENSION = 4096;

export function resolveExportDimensions(
  res: ExportResolution,
  fallbackWidth: number,
  fallbackHeight: number
): { width: number; height: number } {
  if (res === '1080×1920 高清竖屏') return { width: 1080, height: 1920 };
  if (res === '720×1280 标准竖屏') return { width: 720, height: 1280 };
  let safeW = Number.isFinite(fallbackWidth) && fallbackWidth > 0 ? fallbackWidth : 1080;
  let safeH = Number.isFinite(fallbackHeight) && fallbackHeight > 0 ? fallbackHeight : 1920;
  // Scale down proportionally to <= 4096px so offscreen Canvas (capped at 4096) & FFmpeg crop/subtitles always match (QA-P1-14)
  const maxDim = Math.max(safeW, safeH);
  if (maxDim > MAX_EXPORT_DIMENSION) {
    const ratio = MAX_EXPORT_DIMENSION / maxDim;
    safeW *= ratio;
    safeH *= ratio;
  }
  const evenW = Math.max(2, Math.min(MAX_EXPORT_DIMENSION, Math.floor(Math.max(2, safeW) / 2) * 2));
  const evenH = Math.max(2, Math.min(MAX_EXPORT_DIMENSION, Math.floor(Math.max(2, safeH) / 2) * 2));
  return { width: evenW, height: evenH };
}

export type CutStyle = '顺剪' | '混剪';
export const CUT_STYLES: CutStyle[] = ['顺剪', '混剪'];

export type CandidateScopeMode = '跨集混剪' | '单集独立';
export const CANDIDATE_SCOPE_MODES: CandidateScopeMode[] = ['跨集混剪', '单集独立'];

export const MONTAGE_TARGET_PRESETS: readonly number[] = [5, 10, 15, 20, 30, 45, 60];
export const MONTAGE_TARGET_MIN_SECONDS = 1;
export const MONTAGE_TARGET_MAX_SECONDS = 600;

export type DramaFocusStyle =
  | '均衡综合'
  | '打脸爽感'
  | '悬念卡点'
  | '虐心催泪'
  | '甜宠互动'
  | '伦理抓马'
  | '前3秒钩子'
  | '逆袭致富';

export const DRAMA_FOCUS_STYLES: DramaFocusStyle[] = [
  '均衡综合',
  '打脸爽感',
  '悬念卡点',
  '虐心催泪',
  '甜宠互动',
  '伦理抓马',
  '前3秒钩子',
  '逆袭致富'
];

export const DRAMA_FOCUS_DIRECTIVES: Record<DramaFocusStyle, string> = {
  均衡综合:
    '遵循短剧投流黄金节奏，均衡覆盖“开场强钩子 → 冲突升级铺垫 → 爽点/情绪转折 → 悬念卡点收束”，每个窗口优先保留信息密度高、因果完整、人物情绪张力强的核心桥段。',
  打脸爽感:
    '优先捕捉主角忍辱反击、亮明身份、甩出黑卡/合同/证据、当众打脸、打脸逆转、碾压嚣张反派的高燃片段，并酌情抬高这类反转片段的评分。',
  悬念卡点:
    '优先捕捉强冲突钩子、突发危机、惊天秘密披露以及在最关键一句或震惊微表情处收束的悬念卡点片段，让观众产生强烈追看欲望，绝不拖到答案彻底揭晓。',
  虐心催泪:
    '优先捕捉生离死别、严重误会决裂、遭背叛羞辱、情绪彻底崩溃或含泪对质的高感染力共情片段，完整保留前因与情绪爆发。',
  甜宠互动:
    '优先捕捉高甜互动、霸总护妻、英雄救美、心动反差萌、公开表白或撒糖拉扯等吸睛 CP 片段，注重表情与动作连贯性。',
  伦理抓马:
    '优先捕捉出轨捉奸、当场撕破脸、豪门婆媳/恶毒继母刁难反杀、真假千金/亲子鉴定炸裂、逼婚退婚等高火药味强情绪对峙片段。',
  前3秒钩子:
    '专攻信息流买量黄金前 3–12 秒吸睛开头：优先捕捉开场即高潮的强视觉/强台词冲击（扇耳光、当众羞辱、持物威胁、突发惊变、炸裂宣言），跳过慢热铺垫。',
  逆袭致富:
    '优先捕捉底层/伪装大佬翻盘、鉴宝捡漏、天价转账/黑卡刷卡、豪车豪宅/权贵撑腰、从被轻视到全场震惊跪舔的阶层反转爽段。'
};

export const DRAMA_FOCUS_SUBTITLES: Record<DramaFocusStyle, string> = {
  均衡综合: '兼顾开场钩子、冲突推进、反转与留钩',
  打脸爽感: '抓主角反击、亮身份、打脸反转爽点',
  悬念卡点: '抓突发危机、秘密披露、留钩卡点收尾',
  虐心催泪: '抓误会决裂、情绪崩溃、强共情对峙',
  甜宠互动: '抓霸总护妻、发糖拉扯、心动反差萌',
  伦理抓马: '抓捉奸手撕、婆媳对峙、亲子鉴定炸裂',
  前3秒钩子: '专抓开场即炸裂的买量吸睛强冲击镜头',
  逆袭致富: '抓隐富亮底牌、捡漏暴富、阶层反杀'
};

export type AnalysisVisionDetail = 'standard' | 'high';

export interface AnalysisPromptPreset {
  id: string;
  name: string;
  focusStyle: DramaFocusStyle;
  storyContext?: string;
  customFocusPrompt: string;
  createdAt: number; // unix ms
}

export type VisionPricingMode = 'auto' | 'free' | 'custom';

export interface CustomVisionPricing {
  mode: VisionPricingMode;
  inputPerMillionUSD: number;
  outputPerMillionUSD: number;
}

export type CostPricingSource = 'catalog' | 'custom' | 'free' | 'fallback';

export interface AnalysisCostEstimate {
  /** Voice ASR estimated cost (USD) */
  voice: number;
  /** Text screening + visual review estimated cost (USD), preserved for backwards compatibility */
  vision: number;
  /** AI Montage Director estimated cost (USD) */
  director: number;
  /** Total estimated cost (USD): voice + vision + director */
  total: number;
  /** Lower bound of plausible total cost (USD) */
  lowTotal: number;
  /** Upper bound of plausible total cost (USD) */
  highTotal: number;
  /** Reference CNY per USD exchange rate for display */
  cnyRate: number;
  episodesCount: number;
  windowsCount: number;
  estimatedFrames: number;
  voiceProviderLabel: string;
  visionModelLabel: string;
  pricingSource: CostPricingSource;
  /** Number of already-analyzed episodes used to calibrate token usage */
  calibratedFromEpisodes: number;
  /** Already-spent AI + voice cost in the current project (USD) */
  currentProjectSpent: number;
  breakdown: {
    voice: number;
    textScreen: number;
    visualReview: number;
    director: number;
  };
}

export type NarrativeRole = 'hook' | 'conflict' | 'climax' | 'cliffhanger' | 'resolution';
export const NARRATIVE_ROLE_LABELS: Record<NarrativeRole, string> = {
  hook: '强钩子',
  conflict: '冲突推进',
  climax: '爽点爆发',
  cliffhanger: '悬念卡点',
  resolution: '结局揭晓'
};

export interface Dialogue {
  start: number;
  end: number;
  text: string;
  translations: Record<string, string>;
}

export interface Pick {
  start: number;
  end: number;
  kind: string;
  reason: string;
  score: number;
  role: NarrativeRole;
}

export interface Clip {
  id: string;
  source: string;
  audio?: number | null;
  pick: Pick;
}

export interface Track {
  index: number;
  name: string;
  isDefault: boolean;
}

export type BailianRegion = 'cn-beijing' | 'ap-southeast-1';

export interface BailianWorkspace {
  region: BailianRegion;
  id: string;
  visualModel: string;
  asrModel: string;
}

export interface BailianTask {
  id: string;
  workspace: BailianWorkspace;
  length: number;
  start?: number;
}

export interface Source {
  id: string;
  path: string;
  hash: string;
  duration: number;
  width: number;
  height: number;
  tracks: Track[];
  audio?: number | null;
  episode: number;
  forcedLanguage: string;
  segments: Dialogue[];
  languages: string[];
  through: number;
  proposed?: Pick[] | null;
  visualThrough: number;
  reviewed: Pick[];
  highlights?: Clip[] | null;
  error?: string | null;
  voiceCost: number;
  bailianTask?: BailianTask | null;
  aiCost: number;
  inputTokens: number;
  outputTokens: number;
  analysisRevision: number;
  displaySuffix: string;
}

export interface Version {
  id: string;
  date: number; // unix ms
  clips: Clip[];
}

export interface MontageCandidate {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  style: CutStyle;
  score: number;
  clips: Clip[];
  createdAt: number; // unix ms
}

export type ExportModuleKind = 'montage' | 'effects' | 'stitch';

export type ExportReviewStatus = 'pending' | 'picked' | 'published' | 'rejected';

export const EXPORT_REVIEW_STATUSES: ExportReviewStatus[] = [
  'pending',
  'picked',
  'published',
  'rejected'
];

export const EXPORT_REVIEW_META: Record<
  ExportReviewStatus,
  { label: string; shortLabel: string; shortcutKey: string }
> = {
  pending: { label: '待审', shortLabel: '待审', shortcutKey: '0' },
  picked: { label: '精选可投', shortLabel: '精选', shortcutKey: '1' },
  published: { label: '已投放', shortLabel: '已投', shortcutKey: '2' },
  rejected: { label: '淘汰', shortLabel: '淘汰', shortcutKey: '3' }
};

export interface LastExportTarget {
  path: string;
  isDirectory: boolean;
  label: string;
  module: ExportModuleKind;
  exportedAt: number;
}

export interface ExportRecord {
  id: string;
  title: string;
  path: string;
  createdAt: number; // unix ms
  duration: number;
  width: number;
  height: number;
  fileSizeBytes: number;
  clipCount: number;
  styleLabel: string;
  module?: ExportModuleKind;
  contentSignature?: string;
  existsOnDisk?: boolean;
  reviewStatus?: ExportReviewStatus;
}

// ============================================================================
// Stitch Models
// ============================================================================

export type StitchAspectFitMode = '居中黑边' | '模糊填充';
export const STITCH_ASPECT_FIT_MODES: StitchAspectFitMode[] = ['居中黑边', '模糊填充'];

export type StitchGenerationMode = '全量穷举生成' | '随机均衡抽取';
export const STITCH_GENERATION_MODES: StitchGenerationMode[] = ['全量穷举生成', '随机均衡抽取'];

export type StitchNamingMode = '溯源全名' | '精简序号';
export const STITCH_NAMING_MODES: StitchNamingMode[] = ['溯源全名', '精简序号'];

export type StitchPoolCategory =
  | '主妇口播'
  | '骑手/店主/工人'
  | '领奖提现录屏'
  | '到账证明'
  | '下载引导'
  | '其他通用';
export const STITCH_POOL_CATEGORIES: StitchPoolCategory[] = [
  '主妇口播',
  '骑手/店主/工人',
  '领奖提现录屏',
  '到账证明',
  '下载引导',
  '其他通用'
];

export type StitchStructureTemplate =
  | '五段口播转化'
  | '三段口播标准版'
  | '录屏转化版'
  | '五段全链路';
export const STITCH_STRUCTURE_TEMPLATES: StitchStructureTemplate[] = [
  '五段口播转化',
  '三段口播标准版',
  '录屏转化版',
  '五段全链路'
];

export interface StitchTemplateSlotSpec {
  name: string;
  requirement?: string;
  recommendedPoolCategory?: StitchPoolCategory;
}

export interface BuiltinStitchTemplate {
  id: string;
  templateKey: StitchStructureTemplate;
  name: string;
  badge?: string;
  description: string;
  slots: StitchTemplateSlotSpec[];
}

export interface CustomStitchTemplate {
  id: string;
  name: string;
  description: string;
  slots: StitchTemplateSlotSpec[];
  createdAt: number; // unix ms
  updatedAt: number; // unix ms
}

export interface StitchSourceRef {
  id: string;
  path: string;
  hash: string;
  duration: number;
  width: number;
  height: number;
  episode: number;
}

export type StitchItemPayload =
  | {
      kind: 'videoFile';
      path: string;
      width: number;
      height: number;
      rawDuration: number;
      audioTrack?: number | null;
    }
  | {
      kind: 'montage';
      clips: Clip[];
      sourceRefs: StitchSourceRef[];
      candidateTitle: string;
    };

export interface StitchItem {
  id: string;
  name: string;
  sourceBadge: string;
  payload: StitchItemPayload;
  trimStart: number;
  trimEnd: number;
  muted: boolean;
  enabled: boolean;
}

export interface StitchSlot {
  id: string;
  name: string;
  requirement?: string;
  recommendedPoolCategory?: StitchPoolCategory;
  items: StitchItem[];
}

export interface StitchCombinationSegment {
  id: string;
  slotID: string;
  slotName: string;
  item: StitchItem;
}

export interface StitchCombination {
  id: string;
  index: number;
  segments: StitchCombinationSegment[];
  selected: boolean;
}

export interface SharedStitchPresetItem {
  id: string;
  name: string;
  category: StitchPoolCategory;
  note: string;
  path: string;
  width: number;
  height: number;
  rawDuration: number;
  audioTrack?: number | null;
  trimStart: number;
  trimEnd: number;
  muted: boolean;
  createdAt: number; // unix ms
}

export type DedupProfile = 'off' | 'light' | 'medium' | 'strong';

export const DEDUP_PROFILES: Array<{
  id: DedupProfile;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  {
    id: 'off',
    label: '关闭去重（原画原声直出）',
    shortLabel: '关闭',
    description: '默认档位，仅剥离基础元数据，适合样片核验或无去重需求场景'
  },
  {
    id: 'light',
    label: '轻度去重（日常爆量推荐）',
    shortLabel: '轻度',
    description: '随机微缩放裁剪 + 极微色彩/增益/底噪，人眼几乎无感、画质零劣化'
  },
  {
    id: 'medium',
    label: '中度去重（高光复用二轮起量）',
    shortLabel: '中度',
    description: '叠加 ±1.5% 音画同步微变速、极微变调与锐化，打破视觉/声纹指纹'
  },
  {
    id: 'strong',
    label: '强力去重（高敏户抗严审）',
    shortLabel: '强力',
    description: '叠加隐形微动帧噪点 + 微边框 + EQ 微调，拼接自动切每条独立重编码'
  }
];

export interface EffectsRegionFissionOptions {
  regions: EffectsRegionPreset[];
  convertBannerCurrency?: boolean;
  matchRegionMediaTags?: boolean;
  switchSubtitleLanguage?: boolean;
  localizeDisclaimerText?: boolean;
  createRegionSubfolders?: boolean;
}

export interface StitchWorkspaceState {
  activeTemplateID?: string | null;
  activeTemplateName?: string | null;
  activeTemplateKind?: 'builtin' | 'custom' | null;
  slots: StitchSlot[];
  generationMode: StitchGenerationMode;
  randomCount: number;
  aspectFit: StitchAspectFitMode;
  resolution: ExportResolution;
  normalizeAudio: boolean;
  namingMode: StitchNamingMode;
  dedupProfile?: DedupProfile;
  dedupForceReencode?: boolean;
  combinations: StitchCombination[];
}

export interface StitchResolvedSlice {
  path: string;
  start: number;
  duration: number;
  width: number;
  height: number;
  audioTrack?: number | null;
  muted: boolean;
}

export interface StitchTimelineSegmentRange {
  id: string;
  index: number;
  slotName: string;
  itemName: string;
  start: number;
  end: number;
  duration: number;
}

// ============================================================================
// Effects Studio Models
// ============================================================================

export type EffectsMode = '特效视频叠加' | '内置生成模板';
export const EFFECTS_MODES: EffectsMode[] = ['特效视频叠加', '内置生成模板'];

export type EffectsOverlayPlaybackMode = '单次播放（播完消失）' | '循环铺满（跟随高光）';
export const EFFECTS_OVERLAY_PLAYBACK_MODES: EffectsOverlayPlaybackMode[] = [
  '单次播放（播完消失）',
  '循环铺满（跟随高光）'
];

export type EffectsOverlayBlendMode = '透明通道直叠' | '绿幕抠像' | '黑底去黑（滤色）';
export const EFFECTS_OVERLAY_BLEND_MODES: EffectsOverlayBlendMode[] = [
  '透明通道直叠',
  '绿幕抠像',
  '黑底去黑（滤色）'
];

export type EffectsOverlayVerticalAlign = '贴顶对齐' | '居中对齐' | '贴底对齐';
export const EFFECTS_OVERLAY_VERTICAL_ALIGNS: EffectsOverlayVerticalAlign[] = [
  '贴顶对齐',
  '居中对齐',
  '贴底对齐'
];

export type EffectsBatchPairingStrategy = '一对一轮流配对' | '随机一对一配对' | '多乘多交叉裂变';
export const EFFECTS_BATCH_PAIRING_STRATEGIES: EffectsBatchPairingStrategy[] = [
  '一对一轮流配对',
  '随机一对一配对',
  '多乘多交叉裂变'
];

export type EffectsWalletBadgeStyle =
  | 'PayPal'
  | 'Cash App'
  | 'PIX'
  | 'DANA'
  | 'Mercado Pago'
  | '微信零钱'
  | '支付宝';
export const EFFECTS_WALLET_STYLES: EffectsWalletBadgeStyle[] = [
  'PayPal',
  'Cash App',
  'PIX',
  'DANA',
  'Mercado Pago',
  '微信零钱',
  '支付宝'
];

export type EffectsRegionPreset =
  | '美区 · PayPal ($)'
  | '美区 · Cash App ($)'
  | '巴西 · PIX (R$)'
  | '印尼 · DANA (Rp)'
  | '欧洲 · PayPal (€)'
  | '拉美西语 · Mercado Pago ($)'
  | '中文 · 微信零钱 (¥)'
  | '中文 · 支付宝 (¥)';

export const EFFECTS_REGION_PRESETS: EffectsRegionPreset[] = [
  '美区 · PayPal ($)',
  '美区 · Cash App ($)',
  '巴西 · PIX (R$)',
  '印尼 · DANA (Rp)',
  '欧洲 · PayPal (€)',
  '拉美西语 · Mercado Pago ($)',
  '中文 · 微信零钱 (¥)',
  '中文 · 支付宝 (¥)'
];

export type EffectsLayoutStyle = '轻量避让风' | '强冲击吸睛风';
export const EFFECTS_LAYOUT_STYLES: EffectsLayoutStyle[] = ['轻量避让风', '强冲击吸睛风'];

export type EffectsRhythmPreset = '高频每 5s' | '标准每 8s' | '舒缓每 12s' | '自定义间隔';
export const EFFECTS_RHYTHM_PRESETS: EffectsRhythmPreset[] = [
  '高频每 5s',
  '标准每 8s',
  '舒缓每 12s',
  '自定义间隔'
];

export type EffectsSoundPack = '清脆金币收银风' | '真机系统通知风' | '高燃爆奖街机风';
export const EFFECTS_SOUND_PACKS: EffectsSoundPack[] = [
  '清脆金币收银风',
  '真机系统通知风',
  '高燃爆奖街机风'
];

export type EffectsSFXSlot = '领奖弹窗' | '金币纸币飞入' | '提现点击' | '到账提示音';
export const EFFECTS_SFX_SLOTS: EffectsSFXSlot[] = [
  '领奖弹窗',
  '金币纸币飞入',
  '提现点击',
  '到账提示音'
];

export type EffectsEventKind = '领奖飞币' | '提现到账';

export interface EffectsComponentToggles {
  watchProgress: boolean;
  balanceBar: boolean;
  rewardPopup: boolean;
  coinParticles: boolean;
  withdrawAction: boolean;
  arrivalBanner: boolean;
}

export interface EffectsTemplateConfig {
  regionPreset: EffectsRegionPreset;
  currencySymbol: string;
  symbolPrefix: boolean;
  decimalPlaces: number;
  decimalSeparator: string;
  thousandsSeparator: string;
  walletStyle: EffectsWalletBadgeStyle;
  walletDisplayName: string;
  senderAppName: string;
  customIconPath: string;
  watchText: string;
  rewardTitle: string;
  withdrawButtonText: string;
  arrivalTemplate: string;
  arrivalSubtitle: string;
  notificationTimeLabel: string;
  layoutStyle: EffectsLayoutStyle;
  toggles: EffectsComponentToggles;
  overlayScale: number;
  topSafeInsetRatio: number;
  rhythmPreset: EffectsRhythmPreset;
  customIntervalSeconds: number;
  openingHookIn3Seconds: boolean;
  startingBalance: number;
  rewardStepAmount: number;
  withdrawEveryNRewards: number;
  soundPack: EffectsSoundPack;
  customSFXPaths: Record<string, string>;
  originalVolume: number;
  sfxVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  aspectFit: StitchAspectFitMode;
  resolution: ExportResolution;
}

export interface EffectsEvent {
  id: string;
  timestamp: number;
  kind: EffectsEventKind;
  amount: number;
  balanceBefore: number;
  balanceAfter: number;
  enabled: boolean;
}

export interface EffectsVideoSegment {
  id: string;
  start: number;
  end: number;
  muted: boolean;
  playbackRate?: number; // 0.25 .. 4.0 (default 1.0)
}

export interface EffectsSlotSpan {
  id: string;
  name: string;
  start: number;
  end: number;
}

export type EffectsAnchorPreset =
  | 'top'
  | 'center'
  | 'bottom'
  | 'tl'
  | 'tc'
  | 'tr'
  | 'ml'
  | 'mc'
  | 'mr'
  | 'bl'
  | 'bc'
  | 'br'
  | 'custom';

export type EffectsLayerKind =
  | 'media'
  | 'text'
  | 'dynamicBanner'
  | 'mosaicMask'
  | 'audio';

export type EffectsTimingMode =
  | 'fromStart'
  | 'fullDuration'
  | 'fromEnd'
  | 'percent';

export const EFFECTS_TIMING_MODES: Array<{ id: EffectsTimingMode; label: string }> = [
  { id: 'fromStart', label: '从开头固定秒数' },
  { id: 'fullDuration', label: '全片常驻（自适应长度）' },
  { id: 'fromEnd', label: '距结尾倒数' },
  { id: 'percent', label: '按视频进度百分比' }
];

export type EffectsMaskStyle = 'mosaic' | 'blur' | 'solid';
export const EFFECTS_MASK_STYLES: Array<{ id: EffectsMaskStyle; label: string }> = [
  { id: 'mosaic', label: '马赛克' },
  { id: 'blur', label: '高斯模糊' },
  { id: 'solid', label: '纯色遮罩' }
];

export type EffectsLayerScope = 'template' | 'videoOnly';

export type EffectsMotionPreset = 'none' | 'fade' | 'slideTop' | 'slideBottom' | 'pop';
export const EFFECTS_MOTION_PRESETS: Array<{ id: EffectsMotionPreset; label: string }> = [
  { id: 'none', label: '无动效' },
  { id: 'fade', label: '淡入淡出' },
  { id: 'slideTop', label: '顶部滑入' },
  { id: 'slideBottom', label: '底部弹入' },
  { id: 'pop', label: '缩放弹出' }
];

export interface EffectsLayerKeyframe {
  id: string;
  /** Relative seconds from layer start (>= 0) */
  time: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  opacity: number;
}

export interface EffectsLayer {
  id: string;
  /** Visual timeline track / lane ID. Clips sharing the same trackID render on one horizontal track row. */
  trackID?: string;
  name: string;
  kind: EffectsLayerKind;
  visible: boolean;
  locked: boolean;
  zIndex: number;
  scope: EffectsLayerScope;
  ownerVideoID?: string | null;
  slotBinding: string; // '' or '整条视频' or specific slot name

  // Normalized canvas coordinates (0..100 percentages)
  anchor: EffectsAnchorPreset;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number; // 0.3 .. 2.0
  opacity: number; // 0.05 .. 1.0

  // Timing
  timingMode: EffectsTimingMode;
  startOffset: number; // seconds (fromStart/fromEnd) or 0..100 (percent)
  duration: number; // seconds
  playbackMode: EffectsOverlayPlaybackMode;
  playbackRate?: number; // 0.25 .. 4.0 (default 1.0, applies to media video & audio layers)

  // Entry/Exit Motion & Transform Keyframes (visual layers)
  enterAnim?: EffectsMotionPreset;
  exitAnim?: EffectsMotionPreset;
  animDuration?: number; // seconds (0.1 .. 1.5, default 0.35)
  keyframes?: EffectsLayerKeyframe[];

  // Media layer properties
  mediaPath?: string;
  mediaKind?: MediaAssetKind;
  mediaWidth?: number;
  mediaHeight?: number;
  mediaDuration?: number;
  mediaHasAlpha?: boolean;
  mediaCodecName?: string;
  mediaAudioTrack?: number | null;
  mediaTrimStart?: number;
  mediaTrimEnd?: number | null;
  blendMode?: EffectsOverlayBlendMode;
  chromaSimilarity?: number;
  chromaBlend?: number;
  lumaThreshold?: number;
  mediaVolume?: number;
  muteMediaAudio?: boolean;

  // Text layer (标题花字 / 免责声明 / 自定义文字)
  text?: string;
  fontId?: string | null; // portable relative key in 幕剪素材库/字体/, null/'' = 系统默认无衬线
  fontLabel?: string; // saved display name snapshot for missing-font diagnostics
  fontSize?: number; // px relative to 1080 canvas width (16..140)
  fontBold?: boolean;
  fontItalic?: boolean;
  textColor?: string;
  bgEnabled?: boolean;
  bgColor?: string;
  bgAlpha?: number; // 0..1
  bgRadius?: number; // px relative to 1080 canvas width (0..40)
  bgFitText?: boolean; // default true: adaptive tight fit around text lines
  textAlign?: 'left' | 'center' | 'right';
  letterSpacing?: number; // px relative to 1080 canvas width (-4..30)
  lineHeight?: number; // line-height multiplier (1.0..2.2, default 1.32)
  strokeEnabled?: boolean;
  strokeColor?: string;
  strokeWidth?: number; // px relative to 1080 canvas width (0..20)
  shadowEnabled?: boolean;
  shadowColor?: string;
  shadowBlur?: number; // px relative to 1080 canvas width (0..32)
  fadeInDuration?: number; // seconds (0..3)
  fadeOutDuration?: number; // seconds (0..3)

  // Dynamic Notification Banner (银行/钱包到账通知横幅)
  bannerAppName?: string;
  bannerAmountText?: string;
  bannerSubText?: string;
  bannerTimeLabel?: string;
  bannerAccentColor?: string;
  bannerWalletStyle?: EffectsWalletBadgeStyle;

  // Privacy Mask / Mosaic layer
  maskStyle?: EffectsMaskStyle;
  maskIntensity?: number; // mosaic block size or blur sigma (4..36)
  maskColor?: string;

  // Independent Audio / SFX layer
  audioPath?: string;
  builtinSoundPack?: EffectsSoundPack;
  builtinSFXSlot?: EffectsSFXSlot;
  audioVolume?: number;

  // Optional batch pool rotation tag (e.g. '金币雨')
  randomPoolTag?: string | null;
  sourceTagHint?: string;
}

export type EffectsLayerOverrideKey =
  | 'visible'
  | 'anchor'
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'scale'
  | 'opacity'
  | 'timingMode'
  | 'startOffset'
  | 'duration'
  | 'playbackMode'
  | 'playbackRate'
  | 'mediaTrimStart'
  | 'mediaTrimEnd'
  | 'enterAnim'
  | 'exitAnim'
  | 'animDuration'
  | 'keyframes'
  | 'slotBinding'
  | 'text'
  | 'fontId'
  | 'fontLabel'
  | 'fontSize'
  | 'fontBold'
  | 'fontItalic'
  | 'textColor'
  | 'bgEnabled'
  | 'bgColor'
  | 'bgAlpha'
  | 'bgRadius'
  | 'bgFitText'
  | 'textAlign'
  | 'letterSpacing'
  | 'lineHeight'
  | 'strokeEnabled'
  | 'strokeColor'
  | 'strokeWidth'
  | 'shadowEnabled'
  | 'shadowColor'
  | 'shadowBlur'
  | 'fadeInDuration'
  | 'fadeOutDuration'
  | 'bannerAppName'
  | 'bannerAmountText'
  | 'bannerSubText'
  | 'bannerWalletStyle'
  | 'bannerTimeLabel'
  | 'bannerAccentColor'
  | 'maskStyle'
  | 'maskIntensity'
  | 'maskColor'
  | 'blendMode'
  | 'chromaSimilarity'
  | 'chromaBlend'
  | 'lumaThreshold'
  | 'mediaVolume'
  | 'muteMediaAudio'
  | 'audioVolume'
  | 'builtinSoundPack'
  | 'builtinSFXSlot';

export type EffectsLayerOverride = {
  [K in EffectsLayerOverrideKey]?: EffectsLayer[K];
};

export interface EffectsTagDefaultPreset {
  anchor: EffectsAnchorPreset;
  x: number;
  y: number;
  width: number;
  height: number;
  timingMode: EffectsTimingMode;
  defaultDuration: number;
  blendMode: EffectsOverlayBlendMode;
  zPriority: number;
}

export type EffectsTagGroup = '功能场景' | '投放地区' | '画面属性' | '自定义';

export const EFFECTS_TAG_GROUPS: EffectsTagGroup[] = [
  '功能场景',
  '投放地区',
  '画面属性',
  '自定义'
];

export interface EffectsTagDef {
  id: string;
  name: string;
  group: EffectsTagGroup;
  color: string;
  builtin: boolean;
  defaultName?: string;
}

export interface EffectsPoolMeta {
  assetTags: Record<string, string[]>;
  verifiedAssets: Record<string, boolean>;
  tagPresets: Record<string, EffectsTagDefaultPreset>;
  tagCatalog?: EffectsTagDef[];
  deletedBuiltinTagIds?: string[];
  updatedAt?: number;
}

export interface MediaAssetThumbMeta {
  filePath: string;
  fingerprint: string;
  kind: MediaAssetKind;
  thumbPath: string | null;
  width: number;
  height: number;
  duration: number;
  hasAlpha: boolean;
  codecName: string;
  waveformPeaks?: number[];
}

export interface EffectsFontItem {
  /** Portable relative key inside 幕剪素材库/字体 (e.g. "庞门正道标题体.ttf") */
  id: string;
  /** Absolute file path on disk */
  path: string;
  /** File name with extension */
  fileName: string;
  /** Lowercase extension without dot: ttf | otf | woff | woff2 */
  fileExtension: string;
  /** Auto-parsed embedded font name (preferring Chinese, fallback to filename stem) */
  detectedName: string;
  /** Effective display name (customName if set, otherwise detectedName) */
  displayName: string;
  /** Optional user-defined custom alias */
  customName?: string;
  /** Deterministic CSS font-family name registered via FontFace API */
  cssFamily: string;
  fileSizeBytes: number;
  modifiedAt: number; // unix ms
}

export interface EffectsFontsSnapshot {
  rootPath: string;
  rootExists: boolean;
  fonts: EffectsFontItem[];
}

export interface EffectsTextStyleSpec {
  fontId?: string | null;
  fontLabel?: string;
  fontSize?: number;
  fontBold?: boolean;
  fontItalic?: boolean;
  textColor: string;
  textAlign?: 'left' | 'center' | 'right';
  letterSpacing?: number;
  lineHeight?: number;
  strokeEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  shadowEnabled: boolean;
  shadowColor: string;
  shadowBlur: number;
  bgEnabled: boolean;
  bgColor: string;
  bgAlpha: number;
  bgRadius: number;
  bgFitText?: boolean;
}

export interface EffectsTextStylePreset {
  id: string;
  name: string;
  builtin?: boolean;
  style: EffectsTextStyleSpec;
  createdAt: number; // unix ms
}

export type SubtitleDisplayMode = 'original' | 'translation' | 'bilingual';
export const SUBTITLE_DISPLAY_MODES: Array<{ id: SubtitleDisplayMode; label: string }> = [
  { id: 'original', label: '仅原文' },
  { id: 'translation', label: '仅译文' },
  { id: 'bilingual', label: '双语对照' }
];

export type SubtitleWorkMode = 'addAll' | 'patchSelected';
export const SUBTITLE_WORK_MODES: Array<{ id: SubtitleWorkMode; label: string; desc: string }> = [
  { id: 'addAll', label: '全片加字幕', desc: '适用于无字幕视频，全部台词直接渲染' },
  { id: 'patchSelected', label: '仅改部分字幕', desc: '适用于已有硬字幕视频，只遮盖改写选中的句子' }
];

export interface SubtitleCoverBox {
  x: number; // 0..100 (% center X)
  y: number; // 0..100 (% center Y)
  width: number; // 8..100 (%)
  height: number; // 3..45 (%)
}

export interface SubtitleCue {
  id: string;
  start: number; // timeline seconds
  end: number; // timeline seconds
  text: string;
  translation?: string;
  translations?: Record<string, string>; // multi-language cache carried from montage for region fission
  originalText?: string; // ASR/SRT snapshot for diff & restore
  enabled: boolean; // false = untouched in patchSelected mode
  coverOriginal: boolean; // draw blur/mosaic/solid cover mask during [start, end]
  coverBox?: SubtitleCoverBox | null; // optional per-cue cover box override
  yOverride?: number | null; // optional per-cue vertical override (0..100%)
}

export interface EffectsSubtitleConfig {
  enabled: boolean;
  workMode: SubtitleWorkMode;
  displayMode: SubtitleDisplayMode;
  // Subtitle placement (0..100%)
  x: number;
  y: number;
  width: number;
  // Typography (reuses custom imported fonts)
  fontId?: string | null;
  fontLabel?: string;
  fontSize: number; // px relative to 1080 width
  fontBold: boolean;
  fontItalic: boolean;
  textColor: string;
  secondaryColor: string;
  secondaryScale: number; // 0.55..1.1
  textAlign: 'left' | 'center' | 'right';
  letterSpacing: number;
  lineHeight: number;
  strokeEnabled: boolean;
  strokeColor: string;
  strokeWidth: number;
  shadowEnabled: boolean;
  shadowColor: string;
  shadowBlur: number;
  bgEnabled: boolean;
  bgColor: string;
  bgAlpha: number;
  bgRadius: number;
  bgFitText: boolean;
  // Cover mask settings for partial subtitle replacement (coverOriginal === true)
  coverStyle: EffectsMaskStyle;
  coverIntensity: number; // blur sigma / mosaic block size (4..36)
  coverColor: string;
  coverOpacity: number; // 0.2..1.0
  coverX: number; // 0..100
  coverY: number; // 0..100
  coverWidth: number; // 10..100
  coverHeight: number; // 3..40
}

export interface EffectsMultiLayerTemplate {
  id: string;
  name: string;
  layers: EffectsLayer[];
  subtitleConfig?: EffectsSubtitleConfig;
  originalVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  aspectFit: StitchAspectFitMode;
  resolution: ExportResolution;
  createdAt: number; // unix ms
}

export interface EffectsTimelineMarker {
  id: string;
  time: number; // timeline seconds
  label: string;
  color?: string;
}

export interface VideoFilmstripInfo {
  spriteUrl: string;
  frameCount: number;
  frameWidth: number;
  frameHeight: number;
  duration: number;
}

export interface EffectsSubtitleASRCheckpoint {
  cursor: number;
  lines: Dialogue[];
  bailianTask?: BailianTask | null;
}

export interface EffectsVideoItem {
  id: string;
  name: string;
  path: string;
  width: number;
  height: number;
  duration: number;
  audioTrack?: number | null;
  sourceBadge: string;
  selectedForBatch: boolean;
  customEvents?: EffectsEvent[] | null;
  existsOnDisk?: boolean;
  segments?: EffectsVideoSegment[] | null;
  slotSpans?: EffectsSlotSpan[] | null;
  layerOverrides?: Record<string, EffectsLayerOverride> | null;
  subtitleCues?: SubtitleCue[] | null;
  markers?: EffectsTimelineMarker[] | null;
  /** Persistent checkpoint for Effects AI subtitle transcription (prevents Bailian double-billing on disconnect - BUG-018) */
  subtitleAsrCheckpoint?: EffectsSubtitleASRCheckpoint | null;
}

export interface EffectsOverlayVideoItem {
  id: string;
  name: string;
  path: string;
  width: number;
  height: number;
  duration: number;
  audioTrack?: number | null;
  hasAlpha: boolean;
  codecName: string;
  sourceBadge: string;
  selectedForBatch: boolean;
  trimStart: number;
  trimEnd?: number | null;
  existsOnDisk?: boolean;
}

export interface EffectsVideoOverlaySettings {
  startTimeSeconds: number;
  playbackMode: EffectsOverlayPlaybackMode;
  blendMode: EffectsOverlayBlendMode;
  chromaSimilarity: number;
  chromaBlend: number;
  lumaThreshold: number;
  verticalAlign: EffectsOverlayVerticalAlign;
  scale: number;
  offsetXRatio: number;
  offsetYRatio: number;
  opacity: number;
  overlayVolume: number;
  muteOverlayAudio: boolean;
  originalVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  batchStrategy: EffectsBatchPairingStrategy;
}

export interface EffectsUserPreset {
  id: string;
  name: string;
  config: EffectsTemplateConfig;
  createdAt: number; // unix ms
}

export interface EffectsWorkspaceState {
  mode: EffectsMode;
  items: EffectsVideoItem[];
  selectedItemID?: string | null;
  config: EffectsTemplateConfig;
  overlayItems: EffectsOverlayVideoItem[];
  selectedOverlayItemID?: string | null;
  overlaySettings: EffectsVideoOverlaySettings;
  // Effects 2.0 unified multi-layer state
  layers: EffectsLayer[];
  selectedLayerID?: string | null;
  activeTemplateName?: string | null;
  subtitleConfig?: EffectsSubtitleConfig;
  originalVolume: number;
  smartDucking: boolean;
  duckingFloorRatio: number;
  resolution: ExportResolution;
  aspectFit: StitchAspectFitMode;
}

export interface EffectsRuntimeState {
  playhead: number;
  totalDuration: number;
  isPlaying: boolean;
  compareOriginal: boolean;
  isPreparingProxy: boolean;
  activeItemID?: string | null;
  proxyVideoPath?: string | null;
  proxyOverlayPath?: string | null;
}

// ============================================================================
// Project, Library & Queue
// ============================================================================

export interface Project {
  id: string;
  name: string;
  sources: Source[];
  clips: Clip[];
  versions: Version[];
  target: number;
  budget: number;
  preferredCutStyle?: CutStyle | null;
  candidateScope: CandidateScopeMode;
  lastCandidateSourceIDs: string[];
  montageCandidates: MontageCandidate[];
  activeCandidateID?: string | null;
  variationCounter: number;
  exports: ExportRecord[];
  focusStyle: DramaFocusStyle;
  customFocusPrompt: string;
  storyContext?: string;
  analysisVisionDetail?: AnalysisVisionDetail;
  translationTarget: string;
  showTranslation: boolean;
  stitch: StitchWorkspaceState;
  effects: EffectsWorkspaceState;
  lastError?: string | null;
  lastFailedStage?: string | null;
  /** Project-level AI cost ledger independent of sources[0] (BUG-018: pure-effects / 0-source projects) */
  extraVoiceCost?: number;
  extraAiCost?: number;
  pinned?: boolean;
  archived?: boolean;
  createdAt: number; // unix ms
  updatedAt: number; // unix ms
}

export interface Library {
  schemaVersion?: number;
  projects: Project[];
  current: number;
  sharedStitchPool: SharedStitchPresetItem[];
  sharedStitchTemplates: CustomStitchTemplate[];
  sharedEffectsPresets: EffectsUserPreset[];
  sharedEffectsTemplates: EffectsMultiLayerTemplate[];
  sharedTextStylePresets?: EffectsTextStylePreset[];
  sharedAnalysisPromptPresets?: AnalysisPromptPreset[];
  effectsPoolMeta: EffectsPoolMeta;
}

export interface RemovedSourceEntry {
  index: number;
  source: Source;
}

export interface TimelineSnapshot {
  clips: Clip[];
  montageCandidates: MontageCandidate[];
  activeCandidateID?: string | null;
  preferredCutStyle?: CutStyle | null;
  candidateScope: CandidateScopeMode;
  lastCandidateSourceIDs: string[];
  target: number;
  restoreSources?: RemovedSourceEntry[];
  removeSourceIDs?: string[];
}

export interface StitchSnapshot {
  stitch: StitchWorkspaceState;
  actionName?: string;
}

export interface EffectsSnapshot {
  effects: EffectsWorkspaceState;
  actionName?: string;
  coalesceKey?: string;
  capturedAt: number;
}

export type ProjectFilter = '全部状态' | '已完成' | '处理中' | '处理失败';
export const PROJECT_FILTERS: ProjectFilter[] = ['全部状态', '已完成', '处理中', '处理失败'];

export type ProjectStatusKind =
  | { kind: 'processing'; detail: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'completed' }
  | { kind: 'draft' };

export type ImportConflictAction = '覆盖原集' | '两者共存' | '跳过';
export const IMPORT_CONFLICT_ACTIONS: ImportConflictAction[] = ['覆盖原集', '两者共存', '跳过'];

export interface ImportConflictItem {
  id: string;
  existingSourceID: string;
  existingName: string;
  existingPath: string;
  existingEpisode: number;
  existingDuration: number;
  existingWidth: number;
  existingHeight: number;
  existingAnalyzed: boolean;
  isSameDiskPath: boolean;
  canPreserveAnalysis: boolean;
  incomingSource: Source;
  action: ImportConflictAction;
  preserveAnalysis: boolean;
}

export interface ImportConflictSession {
  id: string;
  projectID: string;
  projectName: string;
  items: ImportConflictItem[];
  alreadyImportedCount: number;
  reusedUnchangedCount: number;
}

export type QueuedJobKind =
  | {
      kind: 'analyze';
      sourceIDs: string[];
      candidateSourceIDs: string[];
      includeAnalyzed: boolean;
      keepTranscript: boolean;
    }
  | {
      kind: 'translate';
      sourceIDs: string[];
      targetCode: string;
      targetLabel: string;
    }
  | {
      kind: 'directMontage';
      sourceIDs: string[];
    }
  | {
      kind: 'exportSingle';
      clips: Clip[];
      sourcesSnapshot: Source[];
      destination: string;
      styleLabel: string;
      resolution: ExportResolution;
      contentSignature?: string;
    }
  | {
      kind: 'exportBatch';
      candidates: MontageCandidate[];
      sourcesSnapshot: Source[];
      folder: string;
      projectBaseName: string;
      resolution: ExportResolution;
      includeProjectName?: boolean;
    }
  | {
      kind: 'exportStitchBatch';
      comboIDs: string[];
      combinations?: StitchCombination[];
      sourcesSnapshot?: Source[];
      namingMode?: StitchNamingMode;
      activeTemplateName?: string | null;
      projectName?: string;
      folder: string;
      resolution: ExportResolution;
      aspectFit: StitchAspectFitMode;
      normalizeAudio: boolean;
      includeProjectName?: boolean;
      dedupProfile?: DedupProfile;
      dedupForceReencode?: boolean;
    }
  | {
      kind: 'exportEffectsV2Batch';
      tasks: Array<{
        title: string;
        item: EffectsVideoItem;
        layers: EffectsLayer[];
        subtitleConfig?: EffectsSubtitleConfig | null;
        originalVolume: number;
        smartDucking: boolean;
        duckingFloorRatio: number;
        aspectFit: StitchAspectFitMode;
        resolution: ExportResolution;
        destination: string;
        styleLabel: string;
        contentSignature?: string;
        dedupProfile?: DedupProfile;
        dedupSeed?: string;
        regionTag?: string;
      }>;
      folder: string;
      summaryLabel: string;
      autoSendToStitchSlotID?: string | null;
      cleanupFolderIfEmpty?: boolean;
    }
  | {
      kind: 'transcribeEffectsSubtitles';
      itemID: string;
      workMode: SubtitleWorkMode;
    }
  | {
      kind: 'renderAndSendToEffects';
      clips: Clip[];
      sourcesSnapshot: Source[];
      destination: string;
      styleLabel: string;
      resolution: ExportResolution;
      contentSignature?: string;
    }
  | {
      kind: 'stitchToEffects';
      comboID: string;
      comboIndex: number;
      segCount: number;
      slices: StitchResolvedSlice[];
      slotSpans: EffectsSlotSpan[];
      destination: string;
      resolution: ExportResolution;
      aspectFit: StitchAspectFitMode;
      normalizeAudio: boolean;
      contentSignature: string;
    };

export type TaskLane = 'ai' | 'render';

export interface QueuedJob {
  id: string;
  projectID: string;
  projectName: string;
  title: string;
  payload: QueuedJobKind;
  lane?: TaskLane;
  status?: 'running' | 'stopping' | 'queued';
}

export interface JobProgressEvent {
  jobID?: string;
  lane?: TaskLane;
  phase: string;
  activeJobPhase: string;
  activePhasesByJobID: Record<string, string>;
  whisperDownload?: WhisperDownloadProgress | null;
  importPhase?: string;
}

export type ExportConcurrencySetting = 'auto' | 1 | 2 | 3 | 4;
export const EXPORT_CONCURRENCY_OPTIONS: Array<{
  value: ExportConcurrencySetting;
  label: string;
}> = [
  { value: 'auto', label: '自动推荐（按本机芯片与显卡自适应）' },
  { value: 1, label: '1 路（省电静音 / 低配办公本）' },
  { value: 2, label: '2 路（均衡 · Win 独显 / 轻薄本推荐）' },
  { value: 3, label: '3 路（高速 · Mac M 系列推荐）' },
  { value: 4, label: '4 路（极限满载 · 高配工作站）' }
];

export interface HardwareConcurrencyInfo {
  effective: number;
  recommended: number;
  encoderLabel: string;
  cpuCores: number;
  reason: string;
}

// ============================================================================
// AI Providers, Local Whisper & Display Settings
// ============================================================================

export type VoiceProvider = 'Groq' | '阿里云百炼' | '本机 Whisper';
export const VOICE_PROVIDERS: VoiceProvider[] = ['Groq', '阿里云百炼', '本机 Whisper'];

export type VisionProvider = 'OpenAI' | 'Magpie' | '阿里云百炼';
export const VISION_PROVIDERS: VisionProvider[] = ['OpenAI', 'Magpie', '阿里云百炼'];

export type GroqModel = 'whisper-large-v3-turbo' | 'whisper-large-v3';
export const GROQ_MODELS: Array<{ id: GroqModel; label: string; hourlyPriceUSD: number }> = [
  { id: 'whisper-large-v3-turbo', label: 'Whisper Large V3 Turbo（极速推荐 · $0.04/h）', hourlyPriceUSD: 0.04 },
  { id: 'whisper-large-v3', label: 'Whisper Large V3（高准多语言 · $0.111/h）', hourlyPriceUSD: 0.111 }
];

export type MagpieMode = 'responses' | 'chat';
export const MAGPIE_MODES: Array<{ id: MagpieMode; label: string }> = [
  { id: 'responses', label: 'Responses（/v1/responses）' },
  { id: 'chat', label: 'Chat Completions（/v1/chat/completions）' }
];

export type WhisperModel =
  | 'ggml-large-v3-turbo-q5_0.bin'
  | 'ggml-small.bin'
  | 'ggml-base.bin'
  | 'ggml-large-v3-turbo.bin'
  | 'custom';

export const WHISPER_MODELS: Array<{
  id: WhisperModel;
  label: string;
  shortName: string;
  approxMB: number;
}> = [
  {
    id: 'ggml-large-v3-turbo-q5_0.bin',
    label: 'Large V3 Turbo 量化版（推荐 · 约 574 MB）',
    shortName: 'Large V3 Turbo (q5_0)',
    approxMB: 574
  },
  {
    id: 'ggml-small.bin',
    label: 'Small 多语言版（约 488 MB）',
    shortName: 'Small',
    approxMB: 488
  },
  {
    id: 'ggml-base.bin',
    label: 'Base 轻量版（约 148 MB）',
    shortName: 'Base',
    approxMB: 148
  },
  {
    id: 'ggml-large-v3-turbo.bin',
    label: 'Large V3 Turbo 完整版（约 1.6 GB）',
    shortName: 'Large V3 Turbo',
    approxMB: 1620
  },
  {
    id: 'custom',
    label: '自定义本地模型（.bin）',
    shortName: '自定义模型',
    approxMB: 0
  }
];

export interface OpenAISettings {
  baseURL: string;
  model: string;
}

export interface MagpieSettings {
  baseURL: string;
  model: string;
  mode: MagpieMode;
}

export interface WhisperSettings {
  model: WhisperModel;
  customPath: string;
}

export interface VoiceSettings {
  provider: VoiceProvider;
  vision: VisionProvider;
  groqModel: GroqModel;
  openAI: OpenAISettings;
  workspace: BailianWorkspace;
  whisper: WhisperSettings;
  magpie: MagpieSettings;
  customVisionPricing?: CustomVisionPricing;
}

export interface DisplaySettings {
  appearance: AppearanceMode;
  exportFolderPath: string;
  mediaLibraryFolderPath: string;
  exportResolution: ExportResolution;
  includeProjectNameInExport?: boolean;
  exportConcurrency?: ExportConcurrencySetting;
}

export interface ConnectionTestReport {
  voiceOK: boolean;
  voiceMessage: string;
  visionOK: boolean;
  visionMessage: string;
  allOK: boolean;
  summaryText: string;
}

// ============================================================================
// Unified Media Library Models
// ============================================================================

export type MediaLibrarySection = 'effects' | 'drama' | 'fonts';
export type MediaAssetKind = 'video' | 'image' | 'audio' | 'font';
export type MediaImportFileOperation = '复制（保留原件）' | '移动（省空间）';

export const DEFAULT_EFFECTS_CATEGORIES = [
  '金币雨',
  '倒计时',
  '到账动画',
  '银行页面',
  '钱包'
] as const;

export interface LocalMediaFolder {
  id: string;
  title: string;
  relativePath: string;
  depth: number;
  count: number;
}

export interface LocalMediaFile {
  id: string;
  path: string;
  fileName: string;
  fileExtension: string;
  kind: MediaAssetKind;
  folderRelativePath: string;
  folderLabel: string;
  fileSizeBytes: number;
  modifiedAt: number; // unix ms
}

export interface SectionMediaSnapshot {
  section: MediaLibrarySection;
  rootPath: string;
  rootExists: boolean;
  folders: LocalMediaFolder[];
  files: LocalMediaFile[];
  truncated?: boolean;
}

export interface UnifiedMediaLibrarySnapshot {
  rootPath: string;
  rootExists: boolean;
  effects: SectionMediaSnapshot;
  drama: SectionMediaSnapshot;
  fonts: SectionMediaSnapshot;
  allVideosForStitch: SectionMediaSnapshot;
}

// ============================================================================
// Synced Renderer Snapshot
// ============================================================================

export interface WhisperDownloadProgress {
  model: WhisperModel;
  written: number;
  expected: number;
  source: string;
}

export interface SecretsAvailability {
  hasGroq: boolean;
  hasOpenAI: boolean;
  hasMagpie: boolean;
  bailianRegions: BailianRegion[];
  usingPlaintextFallback?: boolean;
}

export type CacheCategoryKey = 'previews' | 'proxies' | 'thumbnails' | 'sfx';

export interface CacheCategoryStats {
  key: CacheCategoryKey;
  label: string;
  description: string;
  sizeBytes: number;
  fileCount: number;
}

export interface StorageCacheSummary {
  totalBytes: number;
  totalFiles: number;
  categories: CacheCategoryStats[];
  protectedDataBytes: number;
  whisperModelsBytes: number;
  computedAt: number;
}

export interface CacheCleanupResult {
  freedBytes: number;
  deletedFiles: number;
  skippedFiles: number;
  summary: StorageCacheSummary;
}

// ============================================================================
// Portable Team Template Bundle (.dramacut-tpl.zip)
// ============================================================================

export type TemplateBundleConflictPolicy = 'rename' | 'overwrite' | 'skip';

export interface TemplateBundleAssetEntry {
  id: string;
  archivePath: string; // POSIX relative inside zip, e.g. "assets/<sha12>_<name>"
  originalFileName: string;
  sha256: string;
  sizeBytes: number;
  kind: MediaAssetKind;
  relFolderHint?: string;
  tags?: string[];
  verified?: boolean;
}

export interface TemplateBundleFontEntry {
  archivePath: string; // POSIX relative inside zip, e.g. "fonts/<sha12>_<name>"
  originalFontId: string;
  fileName: string;
  displayName?: string;
  customName?: string;
  sha256: string;
  sizeBytes: number;
}

export interface TemplateBundleManifest {
  schemaVersion: 1;
  appName: 'DramaCut Studio';
  bundleName: string;
  createdAt: number;
  sourcePlatform: string;
  effectsTemplates: EffectsMultiLayerTemplate[];
  stitchTemplates: CustomStitchTemplate[];
  textStylePresets: EffectsTextStylePreset[];
  tagCatalog?: EffectsTagDef[];
  tagPresets?: Record<string, EffectsTagDefaultPreset>;
  assets: TemplateBundleAssetEntry[];
  fonts: TemplateBundleFontEntry[];
}

export interface TemplateBundleInspectReport {
  zipPath: string;
  bundleName: string;
  createdAt: number;
  sourcePlatform: string;
  effectsTemplateNames: string[];
  stitchTemplateNames: string[];
  textStylePresetNames: string[];
  assetCount: number;
  fontCount: number;
  totalAssetBytes: number;
}

export interface TemplateBundleExportOptions {
  destinationPath: string;
  bundleName?: string;
  effectsTemplateIDs?: string[];
  stitchTemplateIDs?: string[];
  textStylePresetIDs?: string[];
}

export interface TemplateBundleExportResult {
  zipPath: string;
  effectsTemplateCount: number;
  stitchTemplateCount: number;
  textStylePresetCount: number;
  bundledAssetCount: number;
  bundledFontCount: number;
  missingAssetPaths: string[];
  missingFontIds: string[];
  fileSizeBytes: number;
}

export interface TemplateBundleImportOptions {
  zipPath: string;
  conflictPolicy: TemplateBundleConflictPolicy;
}

export interface TemplateBundleImportResult {
  bundleName: string;
  importedEffectsTemplates: number;
  skippedEffectsTemplates: number;
  importedStitchTemplates: number;
  skippedStitchTemplates: number;
  importedTextStylePresets: number;
  skippedTextStylePresets: number;
  importedAssets: number;
  reusedAssets: number;
  importedFonts: number;
  reusedFonts: number;
}

export interface StudioStateSnapshot {
  stateVersion?: number;
  controllerSessionID?: string;
  platform: NodeJS.Platform;
  storageRoot: string;
  crashLogsDir: string;
  defaultExportFolderPath: string;
  defaultMediaLibraryFolderPath: string;
  locked: boolean;
  library: Library;
  voiceSettings: VoiceSettings;
  displaySettings: DisplaySettings;
  mediaLibrarySnapshot: UnifiedMediaLibrarySnapshot;
  effectsFontsSnapshot: EffectsFontsSnapshot;
  mediaImportOperation: MediaImportFileOperation;
  scanningMediaLibrary: boolean;
  taskQueue: QueuedJob[];
  activeJobPhase: string;
  activePhasesByJobID?: Record<string, string>;
  stopRequested: boolean;
  recommendedExportConcurrency?: HardwareConcurrencyInfo;
  importingProjectID?: string | null;
  importPhase: string;
  pendingImportConflict?: ImportConflictSession | null;
  whisperDownload?: WhisperDownloadProgress | null;
  whisperReadyModels: Record<string, boolean>;
  whisperModelSizes: Record<string, string>;
  message: string;
  issue: string;
  canUndo: boolean;
  canRedo: boolean;
  canUndoStitch: boolean;
  canRedoStitch: boolean;
  canUndoEffects: boolean;
  canRedoEffects: boolean;
  resolvedCustomIconPath?: string | null;
  lastExportTarget?: LastExportTarget | null;
  projectExportFoldersExist?: Record<string, boolean>;
}
