import type { DiffTag, DomainId, DomainPreset, EdgeKind, InnovationCategory } from '../types';

export interface DomainPresetOption {
  id: DomainPreset;
  label: string;
  shortLabel: string;
  description: string;
}

export interface DomainUiProfile {
  id: DomainId;
  label: string;
  shortLabel: string;
  description: string;
  dotColor: string;
  badgeCls: string;
  isAiCs: boolean;
  isMathHeavy: boolean;
  isSurvey?: boolean;
  graph: {
    sectionTitle: string;
    defaultTitle: string;
    loadingHeadline: string;
    loadingSubtext: string;
    emptyTitle: string;
    editPlaceholder: string;
    nodeUnitLabel: string;
    shapeStripTitle: string;
    diffTags: Record<DiffTag, { label: string; desc: string }>;
    edgeLegends: Record<EdgeKind, string>;
  };
  innovation: {
    panelTitle: string;
    verifiedBadgeShort: string;
    unverifiedBadgeShort: string;
    verifiedBadge: string;
    unverifiedBadge: string;
    diffLabel: string;
    evidenceLabel: string;
    locateEvidenceBtn: string;
    locateEvidenceTooltip: string;
    verifiedHelpDesc: string;
    unverifiedHelpDesc: string;
    fallbackVerifiedDesc: string;
    fallbackUnverifiedDesc: string;
    streamingMsg: string;
  };
  glossary: {
    drawerTitle: string;
    symbolTabLabel: string;
    topBarBtnLabel: string;
    symbolUnitLabel: string;
  };
}

export const DOMAIN_PRESET_OPTIONS: DomainPresetOption[] = [
  {
    id: 'auto',
    label: '自动识别 (Auto)',
    shortLabel: '自动识别',
    description: '由模型根据论文内容自动判断学科并匹配专属解析范式',
  },
  {
    id: 'ai_cs',
    label: 'AI / 计算机',
    shortLabel: 'AI / 计算机',
    description: '深度学习、机器学习、CV/NLP、系统与算法架构论文',
  },
  {
    id: 'biomed',
    label: '生物医药 / 生命科学',
    shortLabel: '生物医药',
    description: '分子生物、临床医学、药物研发、神经与组学研究',
  },
  {
    id: 'phys_chem_mat',
    label: '物理 / 化学 / 材料',
    shortLabel: '理化材料',
    description: '凝聚态、光学、合成化学、催化、能源与材料表征',
  },
  {
    id: 'engineering',
    label: '工程 / 制造与系统',
    shortLabel: '工程系统',
    description: '电子通信、机械控制、机器人、土木航空与工业系统',
  },
  {
    id: 'econ_social',
    label: '经济 / 金融与社科',
    shortLabel: '经管社科',
    description: '计量经济、金融工程、管理学、心理与社会科学实证',
  },
  {
    id: 'general',
    label: '通用学术 / 跨学科',
    shortLabel: '通用学术',
    description: '跨学科、环境地理、教育法学与综合研究论文',
  },
];

export const VALID_DOMAIN_IDS: readonly DomainId[] = [
  'ai_cs',
  'biomed',
  'phys_chem_mat',
  'engineering',
  'econ_social',
  'general',
];

export const VALID_DOMAIN_PRESETS: readonly DomainPreset[] = ['auto', ...VALID_DOMAIN_IDS];

export function isValidDomainId(v: unknown): v is DomainId {
  return typeof v === 'string' && (VALID_DOMAIN_IDS as readonly string[]).includes(v);
}

export function isValidDomainPreset(v: unknown): v is DomainPreset {
  return typeof v === 'string' && (VALID_DOMAIN_PRESETS as readonly string[]).includes(v);
}

/**
 * Resolve a paper's domain with strict backward compatibility:
 * Legacy V1 cached papers without a `domain` field default to `'ai_cs'`.
 */
export function resolveDomainId(domain?: string | null): DomainId {
  if (isValidDomainId(domain)) return domain;
  return 'ai_cs';
}

export const DOMAIN_PROFILES: Record<DomainId, DomainUiProfile> = {
  ai_cs: {
    id: 'ai_cs',
    label: 'AI / 计算机',
    shortLabel: 'AI / 计算机',
    description: '深度学习、算法与系统架构',
    dotColor: '#4f46e5',
    badgeCls:
      'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-500/30',
    isAiCs: true,
    isMathHeavy: true,
    graph: {
      sectionTitle: '交互架构简图',
      defaultTitle: 'Method Architecture',
      loadingHeadline: '正在深度抽取网络架构与张量流向...',
      loadingSubtext: '正在实时识别宏观阶段分组、模块差异标签、张量流向与原文公式锚点',
      emptyTitle: '暂无交互架构图',
      editPlaceholder: '例如：把 Encoder 和 Decoder 分成左右两组 / 合并残差节点 / 补充特征融合边',
      nodeUnitLabel: '模块',
      shapeStripTitle: '张量维度流转 (in → out)',
      diffTags: {
        proposed: { label: '本文新增', desc: '作者全新设计并提出的原创模块' },
        modified: { label: '改进已有', desc: '在经典或基线模块基础上进行了结构或公式改进' },
        backbone: { label: '沿用基线', desc: '直接复用现有标准组件，未做核心改动' },
        loss: { label: '损失目标', desc: '用于约束模型优化的训练损失或正则监督项' },
        io: { label: '输入/输出', desc: '模型的数据输入、中间接口或最终预测输出' },
      },
      edgeLegends: {
        flow: '主干数据流',
        skip: '残差 / 跳跃连接',
        cross: '跨分支 / 跨模态',
        loss: '损失 / 监督信号',
      },
    },
    innovation: {
      panelTitle: '创新点与审稿核验',
      verifiedBadgeShort: '有实证',
      unverifiedBadgeShort: '缺验证',
      verifiedBadge: '✓ 有消融实证',
      unverifiedBadge: '⚠ 缺少消融验证',
      diffLabel: '相对 Baseline 改动',
      evidenceLabel: '消融 / 实验证据',
      locateEvidenceBtn: '定位消融证据',
      locateEvidenceTooltip: '定位并高亮消融实验证据',
      verifiedHelpDesc:
        '论文实验章节或消融表格中给出了针对该创新点的独立对照数据，可点击下方「定位消融证据」直接核对。',
      unverifiedHelpDesc:
        '作者虽提出了该观点或方法，但文中未找到对应的独立消融对照数据（并非判定错误，而是提醒精读时重点审视证据是否充分）。',
      fallbackVerifiedDesc: '论文实验章节或消融表格给出了针对该创新点的独立对照数据。',
      fallbackUnverifiedDesc:
        '原文未在实验或消融表格中提供针对该创新点的独立对照数据（并非判定该观点错误，而是提醒精读时重点审视证据是否充分）。',
      streamingMsg: '正在核验作者创新声明与消融实验证据...',
    },
    glossary: {
      drawerTitle: '术语 & 数学符号',
      symbolTabLabel: '数学符号',
      topBarBtnLabel: '术语/符号',
      symbolUnitLabel: '符号',
    },
  },

  biomed: {
    id: 'biomed',
    label: '生物医药 / 生命科学',
    shortLabel: '生物医药',
    description: '分子机理、临床试验与组学研究',
    dotColor: '#059669',
    badgeCls:
      'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/30',
    isAiCs: false,
    isMathHeavy: false,
    graph: {
      sectionTitle: '实验流程与机理路径图',
      defaultTitle: 'Experimental Protocol & Pathway',
      loadingHeadline: '正在提取实验设计流程与生物机理路径...',
      loadingSubtext: '正在识别样本队列、关键干预环节、分子通路与原文证据锚点',
      emptyTitle: '暂无实验 / 机理路径图',
      editPlaceholder: '例如：将动物实验与体外细胞验证分为两组 / 补充上游信号通路调控边',
      nodeUnitLabel: '环节',
      shapeStripTitle: '输入样本 / 条件 → 产物 / 指标',
      diffTags: {
        proposed: { label: '新机制/干预', desc: '本文首次揭示的新通路、靶点或新干预手段' },
        modified: { label: '优化方案', desc: '在既往实验方案或治疗策略上的改进环节' },
        backbone: { label: '常规/对照', desc: '标准实验步骤、常规对照组或已知背景通路' },
        loss: { label: '终点/评估', desc: '核心临床终点、生物标志物检测或统计检验环节' },
        io: { label: '样本/结局', desc: '研究队列、生物样本输入或最终表型/临床结局' },
      },
      edgeLegends: {
        flow: '主干实验 / 通路流',
        skip: '反馈 / 旁路调节',
        cross: '协同 / 交叉作用',
        loss: '终点评估 / 显著性检验',
      },
    },
    innovation: {
      panelTitle: '核心发现与对照实验核验',
      verifiedBadgeShort: '有对照实证',
      unverifiedBadgeShort: '缺独立对照',
      verifiedBadge: '✓ 有对照实验实证',
      unverifiedBadge: '⚠ 缺少独立对照',
      diffLabel: '相对常规对照 / 既往方案差异',
      evidenceLabel: '对照实验 / 统计证据',
      locateEvidenceBtn: '定位实验证据',
      locateEvidenceTooltip: '定位并高亮对照实验与统计结果',
      verifiedHelpDesc:
        '论文在实验或临床结果中给出了针对该发现的独立对照组数据、样本量或统计显著性证据，可点击下方「定位实验证据」直接核对。',
      unverifiedHelpDesc:
        '作者提出了该机制或临床推论，但正文未见针对性的独立对照验证或统计检验（提醒精读时关注证据强度与局限）。',
      fallbackVerifiedDesc: '论文在结果章节给出了针对该发现的对照实验与统计证据。',
      fallbackUnverifiedDesc:
        '原文未针对该发现提供独立对照实验或充分统计检验（提醒精读时重点审视证据是否充分）。',
      streamingMsg: '正在核验核心发现、对照组设计与统计显著性证据...',
    },
    glossary: {
      drawerTitle: '术语 & 符号缩写',
      symbolTabLabel: '符号与缩写',
      topBarBtnLabel: '术语/缩写',
      symbolUnitLabel: '缩写/符号',
    },
  },

  phys_chem_mat: {
    id: 'phys_chem_mat',
    label: '物理 / 化学 / 材料',
    shortLabel: '理化材料',
    description: '合成制备、物理机理与材料表征',
    dotColor: '#0284c7',
    badgeCls:
      'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/30',
    isAiCs: false,
    isMathHeavy: true,
    graph: {
      sectionTitle: '合成机理与表征流程图',
      defaultTitle: 'Synthesis & Mechanism Workflow',
      loadingHeadline: '正在构建制备工艺、物理机理与表征逻辑图...',
      loadingSubtext: '正在识别前驱体/体系、调控改性环节、表征测试与理论公式锚点',
      emptyTitle: '暂无工艺 / 机理图谱',
      editPlaceholder: '例如：将合成制备与电化学表征分为两组 / 补充界面电荷转移关联边',
      nodeUnitLabel: '环节',
      shapeStripTitle: '反应物 / 体系状态 → 产物 / 物理量',
      diffTags: {
        proposed: { label: '新合成/机理', desc: '本文首创的合成路径、新材料体系或新物理机制' },
        modified: { label: '改性/调控', desc: '通过掺杂、界面工程或外场调控实现的优化环节' },
        backbone: { label: '常规基体', desc: '已有常规制备步骤、基础材料体系或标准理论框架' },
        loss: { label: '表征/约束', desc: '关键结构表征、性能评估或热力学/守恒约束条件' },
        io: { label: '原料/产物', desc: '初始原料、边界条件或最终产物与宏观物性输出' },
      },
      edgeLegends: {
        flow: '主反应 / 工艺流',
        skip: '循环 / 反馈路径',
        cross: '耦合 / 界面交互',
        loss: '表征验证 / 能量约束',
      },
    },
    innovation: {
      panelTitle: '核心创新与表征/理论核验',
      verifiedBadgeShort: '有表征实证',
      unverifiedBadgeShort: '缺对照表征',
      verifiedBadge: '✓ 有表征/对照实证',
      unverifiedBadge: '⚠ 缺少对照表征',
      diffLabel: '相对传统体系 / 工艺改进',
      evidenceLabel: '表征数据 / 对照测试证据',
      locateEvidenceBtn: '定位表征证据',
      locateEvidenceTooltip: '定位并高亮表征数据与性能对照证据',
      verifiedHelpDesc:
        '论文通过对比样品测试、原位/非原位表征或第一性原理计算给出了定量支撑，可点击下方「定位表征证据」直接核对。',
      unverifiedHelpDesc:
        '作者提出了该机理或优势，但文中缺少直接对照样品表征或定量验证数据（提醒精读时重点审视推理链条）。',
      fallbackVerifiedDesc: '论文给出了针对该创新点的表征测试或定量对照数据。',
      fallbackUnverifiedDesc:
        '原文未针对该论点提供独立对照样品或定量表征数据（提醒精读时重点审视证据是否充分）。',
      streamingMsg: '正在核验核心创新、表征数据与理论推导证据...',
    },
    glossary: {
      drawerTitle: '术语 & 数学符号',
      symbolTabLabel: '数学符号',
      topBarBtnLabel: '术语/符号',
      symbolUnitLabel: '符号',
    },
  },

  engineering: {
    id: 'engineering',
    label: '工程 / 制造与系统',
    shortLabel: '工程系统',
    description: '电子控制、机械设计与工程系统',
    dotColor: '#d97706',
    badgeCls:
      'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-500/30',
    isAiCs: false,
    isMathHeavy: true,
    graph: {
      sectionTitle: '系统架构与工作流程图',
      defaultTitle: 'System Architecture & Workflow',
      loadingHeadline: '正在抽取工程系统框图与信号控制流...',
      loadingSubtext: '正在识别子系统划分、创新部件设计、闭环反馈与性能指标约束',
      emptyTitle: '暂无系统工作流程图',
      editPlaceholder: '例如：将感知端与执行控制端分为两组 / 补充闭环反馈路径',
      nodeUnitLabel: '子系统',
      shapeStripTitle: '工况输入 / 信号 → 输出响应',
      diffTags: {
        proposed: { label: '创新设计', desc: '本文全新提出的结构、电路、控制律或系统部件' },
        modified: { label: '参数/结构优化', desc: '在既有工程方案上进行的改进与性能优化环节' },
        backbone: { label: '成熟子系统', desc: '沿用的标准硬件、通用算法或成熟工程模块' },
        loss: { label: '约束/性能指标', desc: '系统稳定性、能耗、精度或安全边界等优化约束' },
        io: { label: '工况/输出', desc: '外部工况、传感器输入或最终物理输出响应' },
      },
      edgeLegends: {
        flow: '主干信号 / 能量流',
        skip: '闭环反馈 / 旁路',
        cross: '子系统耦合交互',
        loss: '约束 / 指标校验',
      },
    },
    innovation: {
      panelTitle: '技术创新与实测性能核验',
      verifiedBadgeShort: '有实测验证',
      unverifiedBadgeShort: '缺对比实测',
      verifiedBadge: '✓ 有实测对照验证',
      unverifiedBadge: '⚠ 缺少实测对照',
      diffLabel: '相对既有系统 / 方案改进',
      evidenceLabel: '实测指标 / 仿真对比证据',
      locateEvidenceBtn: '定位测试证据',
      locateEvidenceTooltip: '定位并高亮仿真或实物实测对比证据',
      verifiedHelpDesc:
        '论文在实物实验或对比仿真中给出了定量性能指标提升（效率、精度、时延等），可点击下方「定位测试证据」直接核对。',
      unverifiedHelpDesc:
        '作者提出了该设计优势，但文中缺少与既有工程方案的同工况定量对比测试（提醒关注实际落地条件）。',
      fallbackVerifiedDesc: '论文在实验或仿真章节给出了针对该改进的定量对比指标。',
      fallbackUnverifiedDesc:
        '原文未针对该工程改进提供独立同工况对比测试数据（提醒精读时重点关注实测依据）。',
      streamingMsg: '正在核验工程技术创新点与实测/仿真性能证据...',
    },
    glossary: {
      drawerTitle: '术语 & 数学符号',
      symbolTabLabel: '数学符号',
      topBarBtnLabel: '术语/符号',
      symbolUnitLabel: '符号',
    },
  },

  econ_social: {
    id: 'econ_social',
    label: '经济 / 金融与社科',
    shortLabel: '经管社科',
    description: '计量实证、因果识别与理论框架',
    dotColor: '#7c3aed',
    badgeCls:
      'bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-200/80 dark:border-violet-500/30',
    isAiCs: false,
    isMathHeavy: false,
    graph: {
      sectionTitle: '研究框架与实证路径图',
      defaultTitle: 'Research & Identification Framework',
      loadingHeadline: '正在梳理研究框架、因果识别与传导机制...',
      loadingSubtext: '正在提取核心变量、机制假说、识别策略与稳健性检验锚点',
      emptyTitle: '暂无研究框架图',
      editPlaceholder: '例如：将基准回归与机制检验分为两组 / 补充中介效应传导边',
      nodeUnitLabel: '环节',
      shapeStripTitle: '输入数据 / 变量 → 估计量 / 结论',
      diffTags: {
        proposed: { label: '核心假说/机制', desc: '本文新提出的研究命题、因果渠道或识别设计' },
        modified: { label: '模型拓展', desc: '在基准模型基础上引入异质性、交互项或新控制' },
        backbone: { label: '基准/控制', desc: '标准计量设定、基准回归框架或既有经典理论' },
        loss: { label: '识别/稳健检验', desc: '工具变量、安慰剂检验、内生性处理或稳健性检验' },
        io: { label: '数据/实证结论', desc: '微观/宏观样本数据输入或核心政策与实证结论' },
      },
      edgeLegends: {
        flow: '主因果 / 传导路径',
        skip: '调节 / 反馈效应',
        cross: '交互 / 机制渠道',
        loss: '识别约束 / 稳健检验',
      },
    },
    innovation: {
      panelTitle: '核心命题与实证检验核验',
      verifiedBadgeShort: '有实证检验',
      unverifiedBadgeShort: '缺稳健检验',
      verifiedBadge: '✓ 有实证/稳健检验',
      unverifiedBadge: '⚠ 缺少稳健性检验',
      diffLabel: '相对既有文献 / 基准模型差异',
      evidenceLabel: '实证结果 / 稳健性检验',
      locateEvidenceBtn: '定位实证证据',
      locateEvidenceTooltip: '定位并高亮回归表格与稳健性检验结果',
      verifiedHelpDesc:
        '论文通过基准回归、因果识别或稳健性/安慰剂检验对核心命题进行了定量支持，可点击下方「定位实证证据」直接核对。',
      unverifiedHelpDesc:
        '作者提出了该命题或机制解释，但正文中缺少直接的实证统计检验或充分的稳健性排除（提醒关注内生性与外推边界）。',
      fallbackVerifiedDesc: '论文在实证章节给出了针对该命题的回归与稳健性检验数据。',
      fallbackUnverifiedDesc:
        '原文未针对该命题提供独立稳健性或机制实证检验（提醒精读时审慎评估因果推断强度）。',
      streamingMsg: '正在核验核心假说、因果识别策略与稳健性检验...',
    },
    glossary: {
      drawerTitle: '术语 & 符号缩写',
      symbolTabLabel: '符号与缩写',
      topBarBtnLabel: '术语/缩写',
      symbolUnitLabel: '变量/缩写',
    },
  },

  general: {
    id: 'general',
    label: '通用学术 / 跨学科',
    shortLabel: '通用学术',
    description: '跨学科研究、综合方法与人文社科',
    dotColor: '#0d9488',
    badgeCls:
      'bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-200/80 dark:border-teal-500/30',
    isAiCs: false,
    isMathHeavy: false,
    graph: {
      sectionTitle: '方法与逻辑框架图',
      defaultTitle: 'Research & Method Framework',
      loadingHeadline: '正在提取研究方法流程与核心论证框架...',
      loadingSubtext: '正在识别研究阶段、核心论点、方法步骤与原文证据锚点',
      emptyTitle: '暂无方法逻辑框架图',
      editPlaceholder: '例如：将研究设计与结果验证分为两组 / 补充阶段间的关联边',
      nodeUnitLabel: '环节',
      shapeStripTitle: '输入材料 / 对象 → 输出结果',
      diffTags: {
        proposed: { label: '本文核心贡献', desc: '作者全新提出的方法、观点或分析框架' },
        modified: { label: '拓展/修正', desc: '在已有方法或理论基础上的扩展与完善' },
        backbone: { label: '已有基础', desc: '沿用的经典理论、常规流程或既有工具' },
        loss: { label: '验证/评价标准', desc: '用于检验研究结论有效性的标准或对照分析' },
        io: { label: '研究对象/结论', desc: '研究数据、背景输入或最终发现与结论输出' },
      },
      edgeLegends: {
        flow: '核心逻辑主链',
        skip: '反馈 / 跳跃关联',
        cross: '交叉 / 协同影响',
        loss: '评价 / 验证约束',
      },
    },
    innovation: {
      panelTitle: '核心贡献与论据核验',
      verifiedBadgeShort: '有充分论据',
      unverifiedBadgeShort: '缺直接证据',
      verifiedBadge: '✓ 有独立证据支撑',
      unverifiedBadge: '⚠ 缺少直接证据',
      diffLabel: '相对既有研究的增量贡献',
      evidenceLabel: '核心证据 / 分析支撑',
      locateEvidenceBtn: '定位证据出处',
      locateEvidenceTooltip: '定位并高亮支撑该贡献的原文证据',
      verifiedHelpDesc:
        '论文正文给出了针对该贡献的独立数据、案例对照或严谨论证支撑，可点击下方「定位证据出处」直接核对。',
      unverifiedHelpDesc:
        '作者提出了该观点或贡献，但正文未见独立对照数据或直接实证支撑（提醒精读时重点审视论证充分性）。',
      fallbackVerifiedDesc: '论文在分析章节给出了支撑该贡献的具体证据。',
      fallbackUnverifiedDesc:
        '原文未针对该观点提供独立的直接证据或对照验证（提醒精读时审视证据充分性）。',
      streamingMsg: '正在核验核心贡献声明与原文证据链...',
    },
    glossary: {
      drawerTitle: '术语 & 符号缩写',
      symbolTabLabel: '符号与缩写',
      topBarBtnLabel: '术语/缩写',
      symbolUnitLabel: '符号/缩写',
    },
  },
};

export function getDomainProfile(domain?: string | null): DomainUiProfile {
  return DOMAIN_PROFILES[resolveDomainId(domain)];
}

export function isSurveyPaperType(paperType?: string | null): boolean {
  return (paperType || '').trim().toLowerCase() === 'review_survey';
}

export function getEffectiveUiProfile(
  domain?: string | null,
  paperType?: string | null
): DomainUiProfile {
  const base = getDomainProfile(domain);
  if (!isSurveyPaperType(paperType)) {
    return base;
  }
  const isHumanitiesOrSocial = base.id === 'econ_social' || base.id === 'general';
  const surveyDiffTags: Record<DiffTag, { label: string; desc: string }> = isHumanitiesOrSocial
    ? {
        proposed: { label: '核心/前沿方向', desc: '该领域的主流核心议题或新兴前沿研究方向' },
        modified: {
          label: '拓展/细分分支',
          desc: '在既有框架基础上延伸、细分或针对特定场景展开的研究分支',
        },
        backbone: { label: '基础/经典脉络', desc: '该领域的奠基理论、经典范式或早期基础研究' },
        loss: { label: '核心争议/瓶颈', desc: '领域评测标准、治理挑战、关键瓶颈或共性局限' },
        io: { label: '研究范围/目标', desc: '综述界定的核心问题域、研究对象或治理目标' },
      }
    : {
        proposed: { label: '前沿/主流方向', desc: '当前主流研究范式或新兴前沿技术方向' },
        modified: {
          label: '演进/拓展分支',
          desc: '在既有范式基础上演进优化、方法拓展或面向特定约束的衍生分支',
        },
        backbone: { label: '经典/早期范式', desc: '该领域的奠基工作、传统方法或早期范式' },
        loss: { label: '评测基准/瓶颈', desc: '核心评测基准、关键指标体系或共性瓶颈挑战' },
        io: { label: '研究范围/目标', desc: '综述界定的核心问题域、应用场景或研究目标' },
      };

  return {
    ...base,
    isAiCs: false,
    isSurvey: true,
    graph: {
      ...base.graph,
      sectionTitle: '研究全景与分类图谱',
      defaultTitle: 'Research Taxonomy & Landscape',
      loadingHeadline: '正在梳理综述分类体系与技术演进脉络...',
      loadingSubtext: '正在识别研究范畴、主流方法流派、代表路线、评测基准与原文锚点',
      emptyTitle: '暂无研究分类图谱',
      editPlaceholder: '例如：补充遗漏的技术流派分支 / 调整范式演进层级 / 补充流派对比关联边',
      nodeUnitLabel: '分支',
      shapeStripTitle: '覆盖范围 → 核心特征',
      diffTags: surveyDiffTags,
      edgeLegends: {
        flow: '分类细分 / 演进脉络',
        skip: '范式融合 / 跨代借鉴',
        cross: '横向对比 / 交叉关联',
        loss: '基准评测 / 瓶颈约束',
      },
    },
    innovation: {
      ...base.innovation,
      panelTitle: '综述核心洞察与开放挑战',
      verifiedBadgeShort: '有文献支撑',
      unverifiedBadgeShort: '开放方向',
      verifiedBadge: '✓ 有系统文献/对比表支撑',
      unverifiedBadge: '⚑ 开放挑战 / 待探索方向',
      diffLabel: '流派对比 / 演进差异',
      evidenceLabel: '代表文献与对比依据',
      locateEvidenceBtn: '定位文献/表格证据',
      locateEvidenceTooltip: '定位并高亮综述中的对比表格或代表文献出处',
      verifiedHelpDesc:
        '综述正文通过多篇代表文献归纳或横向对比表格对该洞察给出了系统支撑，可点击下方「定位文献/表格证据」直接核对。',
      unverifiedHelpDesc:
        '属于综述提出的开放性挑战、未解难题或未来研究展望，尚无定论，适合作为科研选题与延伸阅读线索。',
      fallbackVerifiedDesc: '综述通过对比表格或系统文献归纳对该洞察给出了充分支撑。',
      fallbackUnverifiedDesc:
        '属于开放性问题或前沿趋势展望，代表该领域值得进一步探索的研究方向。',
      streamingMsg: '正在提炼综述核心洞察、主流方法族横向对比与开放挑战...',
    },
  };
}

export const INNOVATION_CATEGORY_META: Record<
  InnovationCategory,
  { label: string; cls: string }
> = {
  taxonomy: {
    label: '分类框架',
    cls: 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-500/35',
  },
  comparison: {
    label: '流派对比',
    cls: 'bg-sky-50 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 border-sky-200/80 dark:border-sky-500/35',
  },
  benchmark: {
    label: '评测基准',
    cls: 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-200/80 dark:border-emerald-500/35',
  },
  challenge: {
    label: '开放挑战',
    cls: 'bg-amber-50 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-200/80 dark:border-amber-500/35',
  },
  trend: {
    label: '未来趋势',
    cls: 'bg-violet-50 dark:bg-violet-500/20 text-violet-700 dark:text-violet-300 border-violet-200/80 dark:border-violet-500/35',
  },
  innovation: {
    label: '核心创新',
    cls: 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-200/80 dark:border-indigo-500/35',
  },
};

export const PAPER_TYPE_LABELS: Record<string, { label: string; cls: string }> = {
  architecture: {
    label: '网络架构',
    cls: 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/30',
  },
  multimodal: {
    label: '多模态 / VLM',
    cls: 'bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/30',
  },
  training_method: {
    label: '训练 / 对齐方法',
    cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
  },
  theory_or_survey: {
    label: '理论 / 综述',
    cls: 'bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-500/30',
  },
  experimental_study: {
    label: '实验研究',
    cls: 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30',
  },
  clinical_study: {
    label: '临床研究',
    cls: 'bg-rose-50 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30',
  },
  mechanism_study: {
    label: '机理研究',
    cls: 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/30',
  },
  empirical_analysis: {
    label: '实证分析',
    cls: 'bg-violet-50 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/30',
  },
  engineering_design: {
    label: '工程设计',
    cls: 'bg-amber-50 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/30',
  },
  theoretical_modeling: {
    label: '理论建模',
    cls: 'bg-cyan-50 dark:bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border-cyan-200 dark:border-cyan-500/30',
  },
  review_survey: {
    label: '综述评述',
    cls: 'bg-teal-50 dark:bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-200 dark:border-teal-500/30',
  },
};

export const DIAGRAM_MODE_LABELS: Record<string, string> = {
  network_architecture: '网络架构图',
  training_pipeline: '训练 / 对齐流程图',
  method_flow: '方法流程图',
  experimental_protocol: '实验方案流程图',
  mechanism_pathway: '机理与通路图',
  research_framework: '研究与实证框架图',
  system_workflow: '系统架构工作流',
  survey_taxonomy: '研究脉络与分类图谱',
};

export interface DetectedOnlineSource {
  kind: 'arxiv' | 'biorxiv' | 'pubmed' | 'doi' | 'pdf_url' | 'unknown';
  label: string;
  badgeCls: string;
}

export function detectOnlineSource(raw: string): DetectedOnlineSource | null {
  const s = raw.trim();
  if (!s) return null;
  const lower = s.toLowerCase();

  if (
    lower.includes('arxiv.org') ||
    /^(arxiv:)?\d{4}\.\d{4,5}(v\d+)?$/i.test(s) ||
    /^[a-z-]+(\.[a-z-]+)?\/\d{7}(v\d+)?$/i.test(s)
  ) {
    return {
      kind: 'arxiv',
      label: 'arXiv',
      badgeCls: 'bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border-indigo-200 dark:border-indigo-500/35',
    };
  }

  if (
    lower.includes('biorxiv.org') ||
    lower.includes('medrxiv.org') ||
    /^(doi:\s*)?10\.1101\//i.test(s)
  ) {
    return {
      kind: 'biorxiv',
      label: lower.includes('medrxiv') ? 'medRxiv' : 'bioRxiv',
      badgeCls: 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/35',
    };
  }

  if (
    lower.includes('pubmed.ncbi.nlm.nih.gov') ||
    lower.includes('pmc.ncbi.nlm.nih.gov') ||
    lower.includes('ncbi.nlm.nih.gov/pmc') ||
    /^pmc\d+$/i.test(s) ||
    /^pmid:\s*\d+$/i.test(s)
  ) {
    return {
      kind: 'pubmed',
      label: 'PubMed / PMC',
      badgeCls: 'bg-sky-50 dark:bg-sky-500/20 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-500/35',
    };
  }

  if (
    lower.includes('doi.org/') ||
    /^(doi:\s*)?10\.\d{4,9}\/[-._;()/:A-Za-z0-9]+$/i.test(s)
  ) {
    return {
      kind: 'doi',
      label: 'DOI (OpenAlex OA)',
      badgeCls: 'bg-violet-50 dark:bg-violet-500/20 text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-500/35',
    };
  }

  if (/^https?:\/\/.+/i.test(s)) {
    return {
      kind: 'pdf_url',
      label: lower.includes('.pdf') ? 'PDF 链接' : '在线链接',
      badgeCls: 'bg-amber-50 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-500/35',
    };
  }

  return {
    kind: 'unknown',
    label: '待识别输入',
    badgeCls: 'bg-paper-100 dark:bg-slate-800 text-ink-500 dark:text-slate-400 border-paper-200 dark:border-slate-700',
  };
}

export interface PaperSourceDisplay {
  label: string;
  href?: string;
}

export function resolvePaperSourceDisplay(input: {
  arxiv_id?: string | null;
  source_type?: string | null;
  source_id?: string | null;
  source_url?: string | null;
}): PaperSourceDisplay | null {
  const st = (input.source_type || '').toLowerCase();
  const sid = (input.source_id || '').trim();
  const surl = (input.source_url || '').trim();
  const arxivId = (input.arxiv_id || '').trim();

  if (st === 'arxiv' || (!st && arxivId)) {
    const id = sid || arxivId;
    if (id) {
      return {
        label: `arXiv:${id}`,
        href: surl || `https://arxiv.org/abs/${id}`,
      };
    }
  }

  if (st === 'doi' && sid) {
    return {
      label: `DOI:${sid}`,
      href: surl || `https://doi.org/${sid}`,
    };
  }

  if (st === 'biorxiv' || st === 'medrxiv') {
    const prefix = st === 'medrxiv' ? 'medRxiv' : 'bioRxiv';
    return {
      label: sid ? `${prefix}:${sid}` : prefix,
      href: surl || (sid ? `https://doi.org/${sid}` : undefined),
    };
  }

  if (st === 'pubmed' || st === 'pmc') {
    const isPmc = sid.toUpperCase().startsWith('PMC');
    return {
      label: sid ? (isPmc ? sid.toUpperCase() : `PubMed:${sid}`) : 'PubMed',
      href:
        surl ||
        (sid
          ? isPmc
            ? `https://pmc.ncbi.nlm.nih.gov/articles/${sid.toUpperCase()}/`
            : `https://pubmed.ncbi.nlm.nih.gov/${sid}/`
          : undefined),
    };
  }

  if (surl) {
    try {
      const host = new URL(surl).hostname.replace(/^www\./, '');
      return { label: sid || host, href: surl };
    } catch {
      return { label: sid || '在线来源', href: surl };
    }
  }

  if (arxivId) {
    return {
      label: `arXiv:${arxivId}`,
      href: `https://arxiv.org/abs/${arxivId}`,
    };
  }

  return null;
}
