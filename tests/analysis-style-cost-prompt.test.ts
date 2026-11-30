import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DRAMA_FOCUS_DIRECTIVES,
  DRAMA_FOCUS_STYLES,
  type Source,
  type VoiceSettings
} from '@shared/types';
import {
  ANALYSIS_PREFERENCE_CHIPS,
  DRAMA_FOCUS_STYLE_PROFILES,
  computeFocusStyleBonus,
  hasPromptSnippet,
  orderedChipsForStyle,
  togglePromptSnippet
} from '@shared/analysis-config';
import {
  calculateTokenCostUSD,
  estimateImageTokensPerFrame,
  estimateProjectAnalysisSummary,
  estimateTextTokens,
  resolveBailianASRPricePerSecCNY,
  resolveVisionModelPricing
} from '@shared/ai-pricing';
import { buildMontageCandidates } from '@shared/montage-engine';
import { AIService } from '@main/ai-providers';
import {
  AnalysisRunner,
  projectEffectiveFocusInstruction
} from '@main/analysis-director';
import {
  createDefaultProject,
  defaultDisplaySettings,
  defaultVoiceSettings,
  savePreferences
} from '@main/disk-and-secrets';
import { StudioController } from '@main/studio-controller';

function jsonResponse(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function makeIsolatedStorage(dirsToClean: string[]): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dramacut-analysis-upgrade-'));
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

function makeMockSource(overrides: Partial<Source> = {}): Source {
  return {
    id: overrides.id ?? 'SRC-1',
    path: overrides.path ?? '/tmp/ep01.mp4',
    hash: overrides.hash ?? 'h-1',
    duration: overrides.duration ?? 120,
    width: 720,
    height: 1280,
    tracks: [],
    audio: overrides.audio !== undefined ? overrides.audio : 0,
    episode: overrides.episode ?? 1,
    forcedLanguage: '',
    segments: overrides.segments ?? [],
    languages: overrides.languages ?? [],
    through: overrides.through ?? 0,
    proposed: overrides.proposed ?? null,
    visualThrough: overrides.visualThrough ?? 0,
    reviewed: overrides.reviewed ?? [],
    highlights: overrides.highlights !== undefined ? overrides.highlights : null,
    error: null,
    voiceCost: overrides.voiceCost ?? 0,
    bailianTask: null,
    aiCost: overrides.aiCost ?? 0,
    inputTokens: overrides.inputTokens ?? 0,
    outputTokens: overrides.outputTokens ?? 0,
    analysisRevision: overrides.analysisRevision ?? 0,
    displaySuffix: ''
  };
}

describe('Upgraded Focus Styles, Accurate Cost Engine & Preference Prompt System', () => {
  const dirsToClean: string[] = [];

  afterEach(() => {
    while (dirsToClean.length > 0) {
      const dir = dirsToClean.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('defines structured rubrics for all 8 focus styles (including non-empty 均衡综合) and injects high-priority user preferences + story context', () => {
    expect(DRAMA_FOCUS_STYLES.length).toBe(8);
    for (const style of DRAMA_FOCUS_STYLES) {
      expect(DRAMA_FOCUS_DIRECTIVES[style].trim().length).toBeGreaterThan(20);
      const profile = DRAMA_FOCUS_STYLE_PROFILES[style];
      expect(profile.targets.length).toBeGreaterThanOrEqual(3);
      expect(profile.exclusions.length).toBeGreaterThanOrEqual(3);
      expect(profile.cutRule.length).toBeGreaterThan(15);
      expect(profile.directorPlans.length).toBe(3);
    }

    const instruction = projectEffectiveFocusInstruction({
      focusStyle: '伦理抓马',
      storyContext: '保洁阿姨其实是隐藏首富千金',
      customFocusPrompt: '优先保留婚礼当场甩亲子鉴定报告的对白'
    });
    expect(instruction).toContain('【伦理抓马】');
    expect(instruction).toContain(DRAMA_FOCUS_DIRECTIVES['伦理抓马']);
    expect(instruction).toContain('【风格决策卡】');
    expect(instruction).toContain('<STORY_CONTEXT>');
    expect(instruction).toContain('保洁阿姨其实是隐藏首富千金');
    expect(instruction).toContain('<USER_PREFERENCE_HIGHEST_PRIORITY>');
    expect(instruction).toContain('优先保留婚礼当场甩亲子鉴定报告的对白');
  });

  it('adapts both AI Director plan templates and local montage ranking to the selected focusStyle', async () => {
    const proj = createDefaultProject('豪门甜宠剧');
    proj.focusStyle = '甜宠互动';
    proj.target = 30;
    const src = makeMockSource({
      id: 'EP1',
      episode: 1,
      highlights: [
        {
          id: 'C1',
          source: 'EP1',
          audio: 0,
          pick: { start: 5, end: 15, kind: '商战争吵', reason: '股东大会争论合同', score: 86, role: 'conflict' }
        },
        {
          id: 'C2',
          source: 'EP1',
          audio: 0,
          pick: { start: 20, end: 32, kind: '霸总护妻', reason: '男主当众护妻壁咚表白发糖拉扯', score: 85, role: 'climax' }
        },
        {
          id: 'C3',
          source: 'EP1',
          audio: 0,
          pick: { start: 50, end: 60, kind: '悬念危机', reason: '神秘电话打来', score: 84, role: 'cliffhanger' }
        }
      ]
    });
    proj.sources = [src];

    // Local bonus strongly prefers sweet-romance clip under 甜宠互动
    const bonusBusiness = computeFocusStyleBonus(src.highlights![0].pick, '甜宠互动');
    const bonusSweet = computeFocusStyleBonus(src.highlights![1].pick, '甜宠互动');
    expect(bonusSweet).toBeGreaterThan(bonusBusiness);

    const localCands = buildMontageCandidates(proj, 0);
    expect(localCands.some((c) => c.title.includes('霸总护妻发糖高燃版'))).toBe(true);

    // AI Director receives style-tailored plan templates instead of hardcoded 打脸版
    let capturedSystem = '';
    const mockAI = new AIService(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { instructions?: string };
      capturedSystem = body.instructions ?? '';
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
                      title: '高甜拉扯留钩版',
                      subtitle: '霸总护妻发糖开场，悬念收尾',
                      badge: '甜宠留钩',
                      keys: ['E1-1', 'E1-2']
                    }
                  ]
                })
              }
            ]
          }
        ],
        usage: { input_tokens: 400, output_tokens: 120 }
      });
    });

    const runner = new AnalysisRunner({ service: mockAI });
    const dirRes = await runner.directMontage({
      project: proj,
      gptKey: 'sk-test',
      openAIVision: { baseURL: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
      allow: async () => {}
    });

    expect(capturedSystem).toContain('甜宠互动');
    expect(capturedSystem).toContain('高甜拉扯留钩版');
    expect(capturedSystem).toContain('霸总护妻发糖高燃版');
    // Actual billing uses gpt-4o-mini ($0.15/1M in, $0.60/1M out), NOT hardcoded gpt-5.4-mini
    const expectedCost = (400 * 0.15 + 120 * 0.6) / 1_000_000;
    expect(dirRes.cost).toBeCloseTo(expectedCost, 8);
  });

  it('preserves styleHint during ContentInspectionError fallback retry and injects prior-window summary across windows', async () => {
    const promptsSent: string[] = [];
    let pass1FirstAttempt = true;

    const mockAI = new AIService(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        input?: Array<{ content?: Array<{ type?: string; text?: string }> }>;
      };
      const textPart = body.input?.[0]?.content?.find((c) => c.type === 'input_text')?.text ?? '';
      promptsSent.push(textPart);

      // Simulate content inspection block on first Pass 1 call
      if (pass1FirstAttempt && textPart.includes('根据台词提出候选')) {
        pass1FirstAttempt = false;
        return jsonResponse(
          { error: { code: 'data_inspection_failed', message: 'inappropriate content' } },
          400
        );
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
                  picks: [
                    {
                      start: 130,
                      end: 145,
                      kind: '反转打脸',
                      reason: '女主亮出黑卡震惊反派',
                      score: 94,
                      role: 'climax'
                    }
                  ]
                })
              }
            ]
          }
        ],
        usage: { input_tokens: 500, output_tokens: 150 }
      });
    });

    const runner = new AnalysisRunner({ service: mockAI });
    const src = makeMockSource({
      id: 'SRC-CI',
      path: '/nonexistent/video.mp4',
      duration: 220,
      through: 220,
      segments: [
        { start: 125, end: 135, text: 'Line 1', translations: {} },
        { start: 140, end: 155, text: 'Line 2', translations: {} },
        { start: 165, end: 180, text: 'Line 3', translations: {} },
        { start: 190, end: 210, text: 'Line 4', translations: {} }
      ],
      reviewed: [
        {
          start: 10,
          end: 25,
          kind: '前情铺垫',
          reason: '反派在宴会羞辱女主',
          score: 88,
          role: 'hook'
        }
      ],
      visualThrough: 120 // second window (120..220s) to verify prior summary injection + content inspection split retry
    });

    const focusInst = projectEffectiveFocusInstruction({
      focusStyle: '打脸爽感',
      customFocusPrompt: '必须保留亮黑卡特写'
    });

    await expect(
      runner.runSource({
        original: src,
        voiceKey: '',
        gptKey: 'sk-test',
        focusInstruction: focusInst,
        save: () => {},
        allow: async () => {}
      })
    ).rejects.toThrow('无法读取候选画面');

    // First call failed content inspection, followed by 2 split retries — all 3 must include both prior summary & styleHint
    expect(promptsSent.length).toBe(3);
    for (const p of promptsSent) {
      expect(p).toContain('前文已识别高光');
      expect(p).toContain('反派在宴会羞辱女主');
      expect(p).toContain('【打脸爽感】');
      expect(p).toContain('必须保留亮黑卡特写');
    }
  });

  it('calculates accurate model-aware pricing, realistic text/image token counts, duration scaling, custom/free overrides & historical calibration', () => {
    // 1. Model pricing differentiation
    const mini = resolveVisionModelPricing({ provider: 'OpenAI', model: 'gpt-5.4-mini' });
    const flagship = resolveVisionModelPricing({ provider: 'OpenAI', model: 'gpt-5.4' });
    const claudeViaMagpie = resolveVisionModelPricing({ provider: 'Magpie', model: 'anthropic/claude-sonnet-4' });
    const qwenFlash = resolveVisionModelPricing({ provider: '阿里云百炼', model: 'qwen3-vl-flash', bailianRegion: 'cn-beijing' });
    const qwenMax = resolveVisionModelPricing({ provider: '阿里云百炼', model: 'qwen-vl-max', bailianRegion: 'cn-beijing' });
    const freeOverride = resolveVisionModelPricing({
      provider: 'Magpie',
      model: 'custom/local-model',
      customPricing: { mode: 'free', inputPerMillionUSD: 0, outputPerMillionUSD: 0 }
    });
    const customOverride = resolveVisionModelPricing({
      provider: 'Magpie',
      model: 'custom/local-model',
      customPricing: { mode: 'custom', inputPerMillionUSD: 1.5, outputPerMillionUSD: 6.0 }
    });

    expect(mini.source).toBe('catalog');
    expect(flagship.inputPerMillion).toBeGreaterThan(mini.inputPerMillion * 2);
    expect(claudeViaMagpie.source).toBe('catalog');
    expect(claudeViaMagpie.inputPerMillion).toBe(3.0);
    expect(qwenMax.inputPerMillion).toBeGreaterThan(qwenFlash.inputPerMillion * 10);
    expect(freeOverride.source).toBe('free');
    expect(calculateTokenCostUSD(50000, 5000, freeOverride)).toBe(0);
    expect(customOverride.source).toBe('custom');
    expect(calculateTokenCostUSD(1_000_000, 1_000_000, customOverride)).toBeCloseTo(7.5, 6);

    // Bailian ASR differentiation
    expect(resolveBailianASRPricePerSecCNY('cn-beijing', 'paraformer-v2')).toBeLessThan(
      resolveBailianASRPricePerSecCNY('cn-beijing', 'qwen3-asr-flash-filetrans')
    );

    // 2. Text & image token estimators no longer grossly inflate Chinese bytes or low-detail frames
    const zhSample = '女主当众甩出百亿黑卡，反派彻底傻眼下跪求饶。'; // 22 chars (66 UTF-8 bytes)
    const zhTokens = estimateTextTokens(zhSample);
    expect(zhTokens).toBeGreaterThan(15);
    expect(zhTokens).toBeLessThan(35);
    expect(estimateImageTokensPerFrame('OpenAI', 'standard')).toBe(85);
    expect(estimateImageTokensPerFrame('OpenAI', 'high')).toBe(425);
    expect(estimateImageTokensPerFrame('阿里云百炼', 'standard')).toBe(220);

    // 3. Duration scaling & realistic gpt-5.4-mini single-window cost (far more accurate than old hardcoded $0.032)
    const vs: VoiceSettings = defaultVoiceSettings();
    const shortEp = makeMockSource({ id: 'SHORT', duration: 25, through: 0, visualThrough: 0 });
    const fullEp = makeMockSource({ id: 'FULL', duration: 145, through: 0, visualThrough: 0 });

    const estShort = estimateProjectAnalysisSummary({
      allProjectSources: [shortEp],
      targetSources: [shortEp],
      checkedCount: 1,
      voiceSettings: vs,
      visionDetail: 'standard'
    });
    const estFull = estimateProjectAnalysisSummary({
      allProjectSources: [fullEp],
      targetSources: [fullEp],
      checkedCount: 1,
      voiceSettings: vs,
      visionDetail: 'standard'
    });
    const estFullHigh = estimateProjectAnalysisSummary({
      allProjectSources: [fullEp],
      targetSources: [fullEp],
      checkedCount: 1,
      voiceSettings: vs,
      visionDetail: 'high'
    });

    expect(estFull.vision).toBeGreaterThan(estShort.vision);
    expect(estFull.estimatedFrames).toBeGreaterThan(estShort.estimatedFrames);
    // Realistic gpt-5.4-mini single window is ~$0.007–$0.015 instead of inflated $0.032
    expect(estFull.vision).toBeGreaterThan(0.004);
    expect(estFull.vision).toBeLessThan(0.02);
    expect(estFull.director).toBeGreaterThan(0);
    expect(estFullHigh.vision).toBeGreaterThan(estFull.vision);

    // 4. Historical calibration adjusts future episodes smoothly using already-analyzed token actuals
    const heavyAnalyzedEp = makeMockSource({
      id: 'HIST-1',
      duration: 120,
      through: 120,
      visualThrough: 120,
      highlights: [
        {
          id: 'H1',
          source: 'HIST-1',
          audio: 0,
          pick: { start: 10, end: 25, kind: '反转', reason: '高能', score: 92, role: 'climax' }
        }
      ],
      inputTokens: 11000,
      outputTokens: 1500,
      aiCost: 0.015,
      voiceCost: 0.002
    });
    const estCalibrated = estimateProjectAnalysisSummary({
      allProjectSources: [heavyAnalyzedEp, fullEp],
      targetSources: [fullEp],
      checkedCount: 2,
      voiceSettings: vs,
      visionDetail: 'standard'
    });
    expect(estCalibrated.calibratedFromEpisodes).toBe(1);
    expect(estCalibrated.currentProjectSpent).toBeCloseTo(0.017, 6);
    expect(estCalibrated.vision).toBeGreaterThan(estFull.vision);
  });

  it('supports quick preference chips toggling, AI/fallback prompt polishing, and persistent prompt presets & storyContext', async () => {
    // 1. Chip toggle & style ordering
    const chips = orderedChipsForStyle('悬念卡点');
    expect(chips[0].id).toBe('cliffhanger_cut');
    const chipA = ANALYSIS_PREFERENCE_CHIPS[0];
    const chipB = ANALYSIS_PREFERENCE_CHIPS[1];

    let prompt = togglePromptSnippet('', chipA.snippet);
    expect(hasPromptSnippet(prompt, chipA.snippet)).toBe(true);
    prompt = togglePromptSnippet(prompt, chipB.snippet);
    expect(hasPromptSnippet(prompt, chipA.snippet)).toBe(true);
    expect(hasPromptSnippet(prompt, chipB.snippet)).toBe(true);
    prompt = togglePromptSnippet(prompt, chipA.snippet);
    expect(hasPromptSnippet(prompt, chipA.snippet)).toBe(false);
    expect(hasPromptSnippet(prompt, chipB.snippet)).toBe(true);

    // 2. Controller preset CRUD, storyContext/visionDetail persistence & polishAnalysisFocusPrompt (fallback + AI)
    const tmp = makeIsolatedStorage(dirsToClean);
    const mockAI = new AIService(async () =>
      jsonResponse({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({
                  prompt: '核心抓点：抓前夫后悔下跪求复婚与女主冷漠甩离婚协议；切点：保留完整对白与震惊反应；排除回忆过场；单段10-18秒。'
                })
              }
            ]
          }
        ],
        usage: { input_tokens: 180, output_tokens: 70 }
      })
    );

    const ctrl = new StudioController({ storageRoot: tmp, aiService: mockAI });
    try {
      ctrl.updateProject({
        focusStyle: '伦理抓马',
        storyContext: '女主是被赶出豪门的真千金',
        analysisVisionDetail: 'high',
        customFocusPrompt: '抓家宴撕破脸和甩亲子鉴定报告'
      });

      ctrl.saveAnalysisPromptPreset({
        name: '豪门抓马买量通用',
        focusStyle: '伦理抓马',
        storyContext: '女主是被赶出豪门的真千金',
        customFocusPrompt: '抓家宴撕破脸和甩亲子鉴定报告'
      });
      expect(ctrl.library.sharedAnalysisPromptPresets?.length).toBe(1);

      // Without OpenAI key -> smooth local structured polish fallback
      ctrl.secrets.set('OpenAI', '');
      const localRes = await ctrl.polishAnalysisFocusPrompt({
        focusStyle: '打脸爽感',
        draft: '抓女主亮黑卡打脸',
        storyContext: '女主是首富千金'
      });
      expect(localRes.usedAI).toBe(false);
      expect(localRes.cost).toBe(0);
      expect(localRes.polished).toContain('抓女主亮黑卡打脸');
      expect(localRes.polished).toContain('切点要求');

      // With OpenAI key -> AI polish returns refined prompt and bills accurately
      ctrl.secrets.set('OpenAI', 'sk-polish-test');
      const aiRes = await ctrl.polishAnalysisFocusPrompt({
        focusStyle: '虐心催泪',
        draft: '抓前夫后悔求复婚'
      });
      expect(aiRes.usedAI).toBe(true);
      expect(aiRes.polished).toContain('离婚协议');
      expect(aiRes.cost).toBeGreaterThan(0);

      // Reload from disk to verify persistence of new fields + presets + customVisionPricing
      ctrl.saveAPISettings({
        settings: {
          ...ctrl.voiceSettings,
          customVisionPricing: {
            mode: 'custom',
            inputPerMillionUSD: 0.5,
            outputPerMillionUSD: 2.0
          }
        },
        groqKey: '',
        openAIKey: '',
        magpieKey: '',
        bailianKey: ''
      });
      ctrl.dispose();

      const reloaded = new StudioController({ storageRoot: tmp });
      try {
        expect(reloaded.project.focusStyle).toBe('伦理抓马');
        expect(reloaded.project.storyContext).toBe('女主是被赶出豪门的真千金');
        expect(reloaded.project.analysisVisionDetail).toBe('high');
        expect(reloaded.library.sharedAnalysisPromptPresets?.length).toBe(1);
        expect(reloaded.library.sharedAnalysisPromptPresets?.[0].name).toBe('豪门抓马买量通用');
        expect(reloaded.voiceSettings.customVisionPricing?.mode).toBe('custom');
        expect(reloaded.voiceSettings.customVisionPricing?.inputPerMillionUSD).toBe(0.5);

        const presetID = reloaded.library.sharedAnalysisPromptPresets![0].id;
        reloaded.deleteAnalysisPromptPreset(presetID);
        expect(reloaded.library.sharedAnalysisPromptPresets?.length).toBe(0);
      } finally {
        reloaded.dispose();
      }
    } finally {
      ctrl.dispose();
    }
  });
});
