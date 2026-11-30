import {
  DRAMA_FOCUS_DIRECTIVES,
  DRAMA_FOCUS_STYLES,
  DRAMA_FOCUS_SUBTITLES,
  type DramaFocusStyle,
  type NarrativeRole,
  type Pick
} from './types';

// ============================================================================
// Structured Focus Style Profiles ("爆款取材风格决策卡")
// ============================================================================

export interface DirectorPlanTemplateSpec {
  name: string;
  focus: string;
}

export interface DramaFocusStyleProfile {
  style: DramaFocusStyle;
  badge: string;
  subtitle: string;
  directive: string;
  targets: string[];
  cutRule: string;
  exclusions: string[];
  scoringGuide: string;
  preferredRoles: NarrativeRole[];
  keywords: string[];
  placeholder: string;
  recommendedChipIds: string[];
  /** 3 tailored plan templates for AI Montage Director so director output matches selected style */
  directorPlans: [DirectorPlanTemplateSpec, DirectorPlanTemplateSpec, DirectorPlanTemplateSpec];
}

export const DRAMA_FOCUS_STYLE_PROFILES: Record<DramaFocusStyle, DramaFocusStyleProfile> = {
  均衡综合: {
    style: '均衡综合',
    badge: '通用推荐',
    subtitle: DRAMA_FOCUS_SUBTITLES['均衡综合'],
    directive: DRAMA_FOCUS_DIRECTIVES['均衡综合'],
    targets: [
      '开场 3-8 秒能立刻留住人的强冲突/疑问钩子',
      '推动人物关系剧烈变化的核心对峙与信息揭露',
      '具备明确情绪起伏或身份/局势反转的高光桥段',
      '结尾自然留钩、激发点击下一集的悬念节点'
    ],
    cutRule: '起句落于冲突引爆前 1 句完整铺垫，尾帧落在情绪转折、反杀定格或悬念抛出的整句结尾，禁止截断半句话。',
    exclusions: ['纯走路转场/寒暄日常', '无新信息推进的重复唠叨', '彻底大团圆和解的剧透结尾'],
    scoringGuide: '核心爆点/强钩子 88-100；关键冲突推进 75-87；一般过渡段 ≤60 直接舍弃。',
    preferredRoles: ['hook', 'climax', 'cliffhanger'],
    keywords: ['钩子', '冲突', '反转', '打脸', '悬念', '爆发', '真相', '对峙'],
    placeholder: '例如：优先保留女主亮出黑卡打脸的完整对白，避开回忆片段，单段 10-18 秒…',
    recommendedChipIds: ['full_dialogue', 'no_spoiler', 'skip_filler', 'hook_first_5s'],
    directorPlans: [
      {
        name: '投流悬念留钩版',
        focus: '前3-8秒用强钩子(hook)或高爆冲突开场吸引停留，中段保持人物冲突因果连贯，最后必须停在 cliffhanger(悬念卡点) 或重大反转前夕，绝对禁止放入结局揭晓(resolution)剧透'
      },
      {
        name: '高能冲突反转版',
        focus: '直奔本剧核心冲突升级与反转爆点(climax)，爽感与情绪张力层层递进'
      },
      {
        name: '紧凑快节奏吸睛版',
        focus: '压缩铺垫、高密度串联最抓眼球的高分短段，适合信息流短频快起量'
      }
    ]
  },

  打脸爽感: {
    style: '打脸爽感',
    badge: '爽点爆量',
    subtitle: DRAMA_FOCUS_SUBTITLES['打脸爽感'],
    directive: DRAMA_FOCUS_DIRECTIVES['打脸爽感'],
    targets: [
      '反派当众嘲讽羞辱 → 主角冷脸反杀的完整反转链路',
      '主角亮明真实身份/背景/黑卡/合同/铁证瞬间',
      '反派或势利眼震惊失态、结巴求饶、下跪打脸反应镜头',
      '大佬撑腰、全场鸦雀无声或反转跪舔的高燃时刻'
    ],
    cutRule: '必须完整包住“反派嚣张起手 → 主角反击亮牌 → 反派失态/吃瘪反应”三拍，切勿只切亮牌不留对方震惊反应。',
    exclusions: ['无反击的纯受气长段', '慢节奏温情闲聊', '已彻底平息后的冗长说教'],
    scoringGuide: '完整“羞辱→亮牌→反派吃瘪”打脸段 90-100；单点强硬反击/亮身份 80-89；未形成反杀的纯铺垫 ≤65。',
    preferredRoles: ['climax', 'hook'],
    keywords: ['打脸', '反击', '亮身份', '黑卡', '反杀', '碾压', '震惊', '下跪', '羞辱', '反转', '嚣张', '求饶'],
    placeholder: '例如：必须从反派嘲讽那句切入，完整保留女主亮身份/甩证据及反派震惊失态反应…',
    recommendedChipIds: ['villain_shock', 'full_dialogue', 'props_closeup', 'mid_length_conflict'],
    directorPlans: [
      {
        name: '爽点打脸连贯版',
        focus: '以反派嚣张羞辱或主角亮牌宣言强开场，完整呈现“忍辱→亮牌→打脸反杀”的高燃链路，结尾停在更大反转或反派崩溃卡点'
      },
      {
        name: '亮身份高燃爆点版',
        focus: '集中火力串联主角身份揭露、黑卡/权势碾压与全场震惊反应，最大化情绪爽感密度'
      },
      {
        name: '快节奏反杀连击版',
        focus: '大幅压缩受气铺垫，高能反怼与当众打脸连续出击，前 5 秒即见爽点'
      }
    ]
  },

  悬念卡点: {
    style: '悬念卡点',
    badge: '高转化留存',
    subtitle: DRAMA_FOCUS_SUBTITLES['悬念卡点'],
    directive: DRAMA_FOCUS_DIRECTIVES['悬念卡点'],
    targets: [
      '突发危机、致命威胁、神秘电话/短信/验孕或亲子鉴定结果将揭未揭',
      '关键秘密抛出、门被突然推开、真凶或隐藏身份呼之欲出的瞬间',
      '主角说出关键反问或露出错愕/警觉微表情的骤停节点'
    ],
    cutRule: '结尾必须精准卡在“关键问句刚说完 / 证据刚掀开一角 / 震惊表情定格”的瞬间，严禁多留 2-3 秒把答案或和解演完！',
    exclusions: ['把悬念答案彻底说穿的揭秘后半段', '圆满大结局(resolution)', '平铺直叙的无悬念交代'],
    scoringGuide: '精准卡在悬念引爆前夕 90-100；强危机开场钩子 82-89；已泄底/解开悬念的段落 ≤55 直接过滤。',
    preferredRoles: ['cliffhanger', 'hook'],
    keywords: ['悬念', '卡点', '危机', '秘密', '电话', '突然', '惊变', '门开', '真相', '未解', '质问', '震惊'],
    placeholder: '例如：结尾一定要停在推门瞬间或刚说出“你竟然是…”之前，绝对不要带出后面揭秘画面…',
    recommendedChipIds: ['cliffhanger_cut', 'no_spoiler', 'hook_first_5s', 'skip_filler'],
    directorPlans: [
      {
        name: '极致悬念留钩版',
        focus: '前3-8秒抛出致命危机或惊天秘密钩子，中段层层加码悬疑线索，尾段必须死死卡在 cliffhanger(悬念卡点) 骤停，严禁出现 resolution'
      },
      {
        name: '危机升级追看版',
        focus: '突出突发意外、步步紧逼的对峙与信息错位，拉满“下一秒会发生什么”的迫切感'
      },
      {
        name: '短平快强钩版',
        focus: '3-10秒高频切换强冲突与关键问句，迅速勾起好奇心引导点击看全集'
      }
    ]
  },

  虐心催泪: {
    style: '虐心催泪',
    badge: '强共情泪点',
    subtitle: DRAMA_FOCUS_SUBTITLES['虐心催泪'],
    directive: DRAMA_FOCUS_DIRECTIVES['虐心催泪'],
    targets: [
      '至亲/爱人误会决裂、遭最信任之人背叛或抛弃',
      '绝症/流产/离婚协议/雨中下跪/含泪告别等强烈委屈与心碎桥段',
      '压抑已久后情绪彻底崩溃爆发、红眼眶/落泪对质、追悔莫及名场面'
    ],
    cutRule: '完整保留委屈触发句到眼泪/情绪崩溃高潮的对白与特写，给足 1-2 秒情绪余韵，不要在最痛的一句话中间硬切。',
    exclusions: ['无关搞笑插科打诨', '轻飘飘的日常寒暄', '无情感铺垫的纯动作镜头'],
    scoringGuide: '强背叛/崩溃哭戏/追妻火葬场高虐段 90-100；深刻误会与委屈对峙 78-89；无情绪张力桥段 ≤55。',
    preferredRoles: ['climax', 'conflict', 'cliffhanger'],
    keywords: ['虐', '哭', '泪', '背叛', '误会', '离婚', '决裂', '崩溃', '绝望', '后悔', '心碎', '委屈', '医院', '告别'],
    placeholder: '例如：保留女主红着眼递上离婚协议、男主误会羞辱的完整对白，不要快切跳过哭戏特写…',
    recommendedChipIds: ['full_dialogue', 'mid_length_conflict', 'no_spoiler', 'skip_filler'],
    directorPlans: [
      {
        name: '强共情虐恋钩子版',
        focus: '以最扎心的背叛/离婚/落泪瞬间开场抓住情绪，回溯核心误会冲突，停在主角心死离开或追悔莫及的悬念处，不剧透复合结局'
      },
      {
        name: '情绪崩溃催泪爆发版',
        focus: '聚焦含泪对质、委屈爆发与追妻火葬场核心情感高潮，保证台词与微表情完整连贯'
      },
      {
        name: '紧凑虐心节奏版',
        focus: '剔除冗长旁枝，集中串联高密度扎心金句与情绪爆点，快速点燃共情转化'
      }
    ]
  },

  甜宠互动: {
    style: '甜宠互动',
    badge: 'CP 发糖',
    subtitle: DRAMA_FOCUS_SUBTITLES['甜宠互动'],
    directive: DRAMA_FOCUS_DIRECTIVES['甜宠互动'],
    targets: [
      '霸总当众护妻撑腰、英雄救美、霸道宣示主权',
      '近距离壁咚/擦药/公主抱/眼神拉丝/嘴硬心软的反差宠溺',
      '吃醋修罗场、公开表白、先婚后爱渐生情愫的高甜拉扯'
    ],
    cutRule: '保留肢体互动起手（护在身后/拉手/靠近）到双方对视微笑或害羞反应的连贯镜头，避免拆散一问一答的拉扯节奏。',
    exclusions: ['冗长商战会议与枯燥反派独白', '纯苦情无 CP 互动片段', '毫无暧昧张力的普通对话'],
    scoringGuide: '霸总护妻/高甜拉扯/反差宠溺名场面 90-100；暧昧试探/吃醋修罗场 78-89；无关商战或路人戏 ≤55。',
    preferredRoles: ['climax', 'hook', 'conflict'],
    keywords: ['甜', '护妻', '霸总', '抱', '吻', '表白', '心动', '宠', '吃醋', '暧昧', '拉扯', '救美', '反差', '老婆'],
    placeholder: '例如：优先抓男主当众护妻怼绿茶、近距离眼神拉扯和反差宠溺镜头，过滤纯商战台词…',
    recommendedChipIds: ['full_dialogue', 'villain_shock', 'skip_filler', 'hook_first_5s'],
    directorPlans: [
      {
        name: '高甜拉扯留钩版',
        focus: '以心动护妻或暧昧修罗场强开场，铺开先婚后爱/反差宠溺拉扯，结尾停在即将表白/吻戏或醋意爆发的甜虐卡点'
      },
      {
        name: '霸总护妻发糖高燃版',
        focus: '集中呈现英雄救美、当众撑腰、霸道偏爱与撒糖名场面，情绪愉悦度拉满'
      },
      {
        name: '高密度心动快剪版',
        focus: '紧凑串联眼神杀、肢体接触与高甜金句，适合女性向甜宠短剧快速起量'
      }
    ]
  },

  伦理抓马: {
    style: '伦理抓马',
    badge: '海外爆款',
    subtitle: DRAMA_FOCUS_SUBTITLES['伦理抓马'],
    directive: DRAMA_FOCUS_DIRECTIVES['伦理抓马'],
    targets: [
      '出轨捉奸现场、婚礼/寿宴/家宴当众撕破脸、绿茶小三挑衅反遭手撕',
      '恶毒婆婆/继母/白眼狼亲戚偏心羞辱与主角硬刚对峙',
      '亲子鉴定/遗嘱/真假千金/身世秘密引爆的家庭地震'
    ],
    cutRule: '切在矛盾直接引爆（推门捉奸、甩报告、掀桌子、厉声质问）那一拍，保留针锋相对的完整交锋直到全场哗然。',
    exclusions: ['平淡家常做饭聊天', '无关外部商战', '已经握手言和的平庸收尾'],
    scoringGuide: '捉奸/家宴撕破脸/亲子鉴定炸裂 90-100；婆媳继母强冲突对峙 80-89；低张力日常家庭戏 ≤55。',
    preferredRoles: ['hook', 'climax', 'cliffhanger'],
    keywords: ['出轨', '捉奸', '小三', '婆婆', '继母', '手撕', '离婚', '婚礼', '鉴定', '背叛', '耳光', '千金', '渣男', '绿茶'],
    placeholder: '例如：抓婚礼/卧室捉奸、扇耳光、甩出亲子鉴定或离婚协议的高能争吵段，过滤温情日常…',
    recommendedChipIds: ['physical_conflict', 'full_dialogue', 'no_spoiler', 'hook_first_5s'],
    directorPlans: [
      {
        name: '抓马名场面留钩版',
        focus: '前3秒直接切入捉奸/甩耳光/当众撕破脸名场面，层层升级伦理矛盾，停在秘密揭晓或反杀前夕的炸裂卡点'
      },
      {
        name: '手撕渣男反派高燃版',
        focus: '聚焦对峙撕破脸、揭穿绿茶/恶毒亲戚真面目与硬核反击，情绪宣泄到位'
      },
      {
        name: '高能冲突快节奏版',
        focus: '高频快剪争吵金句、推搡动作与震惊反应，极致吸睛适合海外信息流买量'
      }
    ]
  },

  前3秒钩子: {
    style: '前3秒钩子',
    badge: '买量开头',
    subtitle: DRAMA_FOCUS_SUBTITLES['前3秒钩子'],
    directive: DRAMA_FOCUS_DIRECTIVES['前3秒钩子'],
    targets: [
      '第一秒就有极强视觉冲击的画面（扇耳光、泼水、持刀/枪威胁、当众下跪、撞车/急救、豪车阵列）',
      '一出口就让人停划的炸裂台词（惊人身份宣言、提出离婚、宣布断绝关系、致命指控）',
      '极强反差构图（衣衫褴褛却拿出顶级黑卡、保洁/外卖员被大佬鞠躬称少爷）'
    ],
    cutRule: '严禁拖泥带水！起止必须极其紧凑（建议单段 3-12 秒），开场第一帧即见动作爆点或震撼台词，省去所有前戏铺垫。',
    exclusions: ['超过 5 秒才进入正题的慢热片段', '纯环境空镜与慢速走路', '结局总结性旁白'],
    scoringGuide: '前 3 秒兼具画面冲击+强钩子台词 92-100；单维度强冲击短段 80-91；铺垫冗长段 ≤55 直接过滤。',
    preferredRoles: ['hook', 'climax'],
    keywords: ['钩子', '开场', '耳光', '泼水', '威胁', '下跪', '撞', '惊变', '突然', '宣言', '震惊', '反差'],
    placeholder: '例如：只要 3-10 秒内爆发动作或炸裂台词的镜头，用来做广告前 3 秒贴片开头…',
    recommendedChipIds: ['hook_first_5s', 'physical_conflict', 'short_punchy', 'no_spoiler'],
    directorPlans: [
      {
        name: '黄金前3秒爆款留钩版',
        focus: '第 1 段必须选取视觉/台词冲击力最炸裂的 hook 片段作为前 3 秒黄金开头，紧接核心矛盾推进，停在强 cliffhanger'
      },
      {
        name: '强冲击视觉连击版',
        focus: '优先串联动作冲突、扇耳光、反差震撼等高停留率画面，最大化 3 秒完播率'
      },
      {
        name: '极速投流短片版',
        focus: '节奏拉满、去冗留精，只保留最能锁住划屏手指的高能短段'
      }
    ]
  },

  逆袭致富: {
    style: '逆袭致富',
    badge: '爽文逆袭',
    subtitle: DRAMA_FOCUS_SUBTITLES['逆袭致富'],
    directive: DRAMA_FOCUS_DIRECTIVES['逆袭致富'],
    targets: [
      '主角被拜金前任/势利亲戚/店员看扁赶出门 → 转身亮出巨额资产/黑卡/豪车/大人物撑腰',
      '鉴宝/赌石/炒股/商业竞标一战封神、天价转账或余额数字特写',
      '曾经轻视主角的人得知真相后目瞪口呆、疯狂巴结或后悔痛哭'
    ],
    cutRule: '保留“势利眼嘲讽看不起 → 资产/实力/权贵亮牌 → 对方震惊与地位倒置”的完整阶层反转，注意保留手机转账/黑卡/合同等道具画面。',
    exclusions: ['无实质筹码展示的纯口嗨', '漫长枯燥的财务/公司流程解释', '脱离逆袭主线的支线闲聊'],
    scoringGuide: '完整“看扁→亮资产/大佬撑腰→震惊跪舔” 90-100；单点暴富/鉴宝/刷黑卡爽段 80-89；普通日常 ≤55。',
    preferredRoles: ['climax', 'hook', 'cliffhanger'],
    keywords: ['黑卡', '转账', '亿', '千万', '首富', '豪车', '逆袭', '鉴宝', '捡漏', '势利', '拜金', '收购', '董事长', '老板'],
    placeholder: '例如：优先抓势利眼嘲讽、刷黑卡/手机大额转账特写、大佬鞠躬喊老板的阶层反转段…',
    recommendedChipIds: ['props_closeup', 'villain_shock', 'full_dialogue', 'mid_length_conflict'],
    directorPlans: [
      {
        name: '阶层逆袭留钩版',
        focus: '以主角被轻视看扁或突然亮出惊人底牌强开场，推进身份与财富反转，尾段停在终极底牌即将揭晓或反派彻底傻眼的卡点'
      },
      {
        name: '隐富亮牌高燃爽版',
        focus: '聚焦黑卡刷卡、天价转账、豪门权贵鞠躬撑腰等高能爽段，层层拉高逆袭快感'
      },
      {
        name: '快节奏暴富反杀版',
        focus: '紧凑剪辑“看不起→亮实力→震惊打脸”多轮小高潮，直击爽感转化'
      }
    ]
  }
};

export function normalizeDramaFocusStyle(raw: unknown): DramaFocusStyle {
  if (typeof raw === 'string' && (DRAMA_FOCUS_STYLES as string[]).includes(raw)) {
    return raw as DramaFocusStyle;
  }
  return '均衡综合';
}

// ============================================================================
// Quick Preference Chips ("快捷选段偏好芯片")
// ============================================================================

export type PreferenceChipCategory = '切点与留钩' | '画面与冲突' | '过滤与排除' | '时长与节奏';

export interface AnalysisPreferenceChip {
  id: string;
  label: string;
  category: PreferenceChipCategory;
  snippet: string;
}

export const ANALYSIS_PREFERENCE_CHIPS: AnalysisPreferenceChip[] = [
  {
    id: 'full_dialogue',
    label: '完整保留对白',
    category: '切点与留钩',
    snippet: '起止必须包住整句关键对白，严禁截断半句话'
  },
  {
    id: 'villain_shock',
    label: '留反派震惊反应',
    category: '切点与留钩',
    snippet: '反击/亮牌后务必多留2-3秒反派震惊失态或吃瘪反应镜头'
  },
  {
    id: 'cliffhanger_cut',
    label: '悬念问句处卡点',
    category: '切点与留钩',
    snippet: '结尾精准卡在关键问句、推门瞬间或震惊微表情处骤停'
  },
  {
    id: 'no_spoiler',
    label: '严禁剧透结局',
    category: '过滤与排除',
    snippet: '严禁选入大团圆和解、真相彻底说穿的结局剧透片段'
  },
  {
    id: 'skip_filler',
    label: '剔除回忆与过场',
    category: '过滤与排除',
    snippet: '过滤纯回忆闪回、走路转场、寒暄日常与无冲突说教'
  },
  {
    id: 'props_closeup',
    label: '抓黑卡/转账/证据特写',
    category: '画面与冲突',
    snippet: '优先保留黑卡、支票、手机转账、亲子鉴定、离婚协议等关键道具特写'
  },
  {
    id: 'physical_conflict',
    label: '抓耳光/推搡强动作',
    category: '画面与冲突',
    snippet: '优先捕捉扇耳光、泼水、推搡、下跪、当场捉奸等强视觉动作冲突'
  },
  {
    id: 'hook_first_5s',
    label: '优先前5秒强冲突',
    category: '时长与节奏',
    snippet: '优先挑选前5秒即有炸裂台词或动作冲击的片段做买量开头'
  },
  {
    id: 'mid_length_conflict',
    label: '单段偏10-20秒完整冲突',
    category: '时长与节奏',
    snippet: '偏向10-20秒因果完整的冲突对白段，避免过碎的2-3秒零散镜头'
  },
  {
    id: 'short_punchy',
    label: '短频快3-10秒高能',
    category: '时长与节奏',
    snippet: '偏向3-10秒高密度强冲击短段，去前戏直奔爆点'
  }
];

export function hasPromptSnippet(prompt: string, snippet: string): boolean {
  const normPrompt = prompt.trim();
  const normSnippet = snippet.trim();
  if (!normPrompt || !normSnippet) return false;
  return normPrompt.includes(normSnippet);
}

export function togglePromptSnippet(prompt: string, snippet: string): string {
  const cleanSnippet = snippet.trim();
  if (!cleanSnippet) return prompt;
  if (hasPromptSnippet(prompt, cleanSnippet)) {
    const escaped = cleanSnippet.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return prompt
      .replace(new RegExp(`[；;，,\\n\\s]*${escaped}[；;。]?`, 'g'), '')
      .replace(/^[；;，,\s]+/, '')
      .replace(/[；;]{2,}/g, '；')
      .trim();
  }
  const base = prompt.trim();
  if (!base) return `${cleanSnippet}。`;
  const sep = /[；;。！？\n]$/.test(base) ? '' : '；';
  return `${base}${sep}${cleanSnippet}。`;
}

export function orderedChipsForStyle(style: DramaFocusStyle): AnalysisPreferenceChip[] {
  const profile = DRAMA_FOCUS_STYLE_PROFILES[normalizeDramaFocusStyle(style)];
  const recSet = new Set(profile.recommendedChipIds);
  const recommended = profile.recommendedChipIds
    .map((id) => ANALYSIS_PREFERENCE_CHIPS.find((c) => c.id === id))
    .filter((c): c is AnalysisPreferenceChip => Boolean(c));
  const others = ANALYSIS_PREFERENCE_CHIPS.filter((c) => !recSet.has(c.id));
  return [...recommended, ...others];
}

// ============================================================================
// Local Montage Scoring Bonus for Selected Style
// ============================================================================

export function computeFocusStyleBonus(pick: Pick, style: DramaFocusStyle): number {
  const normStyle = normalizeDramaFocusStyle(style);
  const profile = DRAMA_FOCUS_STYLE_PROFILES[normStyle];
  let bonus = 0;

  if (profile.preferredRoles.includes(pick.role)) {
    bonus += pick.role === profile.preferredRoles[0] ? 6 : 3;
  }

  // Penalize resolution strongly when focusing on hooks/cliffhangers/drama teasers
  if (
    pick.role === 'resolution' &&
    (normStyle === '悬念卡点' || normStyle === '前3秒钩子' || normStyle === '伦理抓马')
  ) {
    bonus -= 10;
  }

  const haystack = `${pick.kind} ${pick.reason}`.toLowerCase();
  let keywordHits = 0;
  for (const kw of profile.keywords) {
    if (haystack.includes(kw.toLowerCase())) {
      keywordHits += 1;
    }
  }
  bonus += Math.min(8, keywordHits * 3);

  return bonus;
}

// ============================================================================
// Local Rule-Based Prompt Polish Fallback (zero-cost / offline)
// ============================================================================

export function localPolishFocusPrompt(params: {
  focusStyle: DramaFocusStyle;
  draft: string;
  storyContext?: string;
}): string {
  const profile = DRAMA_FOCUS_STYLE_PROFILES[normalizeDramaFocusStyle(params.focusStyle)];
  const draft = params.draft.trim();
  const lines: string[] = [];

  if (draft) {
    lines.push(`核心抓点：${draft.replace(/[。；;]+$/, '')}。`);
  } else {
    lines.push(`核心抓点：重点围绕【${profile.style}】抓取${profile.targets.slice(0, 2).join('、')}。`);
  }
  lines.push(`切点要求：${profile.cutRule}`);
  lines.push(`排除项：跳过${profile.exclusions.join('、')}。`);
  if (params.storyContext?.trim()) {
    lines.push(`结合剧情背景（${params.storyContext.trim()}）准确识别主角身份与反转节点。`);
  }
  return lines.join('\n');
}
