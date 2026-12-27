from __future__ import annotations

from dataclasses import dataclass

from backend.schemas import (
    VALID_CONCRETE_DOMAINS,
    VALID_DOMAIN_PRESETS,
    normalize_concrete_domain_value,
    normalize_domain_preset_value,
)


@dataclass(frozen=True)
class DomainProfile:
    id: str
    name_zh: str
    name_en: str
    reviewer_role_zh: str
    diagram_expert_role_zh: str
    critic_role_zh: str
    editor_role_zh: str
    preferred_paper_types: tuple[str, ...]
    default_paper_type: str
    preferred_diagram_modes: tuple[str, ...]
    default_diagram_mode: str
    banned_terms: frozenset[str]
    stage1_glossary_guidance: str
    stage2_graph_paradigm: str
    stage2_verification_criteria: str
    stage2_group_examples: str
    stage2_shape_guidance: str
    stage2_param_state_guidance: str
    graph_title_fallback: str
    sse_stage1_msg: str
    sse_stage2_msg: str
    sse_critic_msg: str
    unverified_evidence_fallback: str
    verified_reason_fallback: str
    unverified_reason_fallback: str
    diff_from_baseline_fallback: str


AI_CS_BANNED_TERMS: frozenset[str] = frozenset(
    {
        "mlp",
        "softmax",
        "relu",
        "gelu",
        "silu",
        "adam",
        "adamw",
        "sgd",
        "dropout",
        "batchnorm",
        "batch normalization",
        "layernorm",
        "layer normalization",
        "backpropagation",
        "gradient descent",
        "cnn",
        "rnn",
        "lstm",
        "gpu",
        "tpu",
        "pytorch",
        "cross-entropy",
        "cross entropy",
    }
)

BIOMED_BANNED_TERMS: frozenset[str] = frozenset(
    {
        "dna",
        "rna",
        "pcr",
        "pbs",
        "p-value",
        "t-test",
        "anova",
        "sd",
        "sem",
    }
)

PHYS_CHEM_MAT_BANNED_TERMS: frozenset[str] = frozenset(
    {
        "ph",
        "rt",
        "room temperature",
    }
)

ENGINEERING_BANNED_TERMS: frozenset[str] = frozenset(
    {
        "cpu",
        "ram",
        "ac",
        "dc",
    }
)

ECON_SOCIAL_BANNED_TERMS: frozenset[str] = frozenset(
    {
        "gdp",
        "ols",
        "p-value",
        "r-squared",
        "mean",
        "variance",
    }
)

GENERAL_BANNED_TERMS: frozenset[str] = frozenset()


DOMAIN_PROFILES: dict[str, DomainProfile] = {
    "ai_cs": DomainProfile(
        id="ai_cs",
        name_zh="AI / 计算机",
        name_en="AI & Computer Science",
        reviewer_role_zh="你是一位严谨的计算机与人工智能顶会审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的 AI / 计算机顶会审稿人与模型架构可视化专家。",
        critic_role_zh="你是一位 AI / 计算机架构图拓扑质检专家（Graph Critic）。",
        editor_role_zh="你是一位 AI / 计算机论文架构图交互微调助手。",
        preferred_paper_types=("architecture", "multimodal", "training_method", "theory_or_survey", "engineering_design", "review_survey"),
        default_paper_type="architecture",
        preferred_diagram_modes=("network_architecture", "training_pipeline", "method_flow", "system_workflow"),
        default_diagram_mode="network_architecture",
        banned_terms=AI_CS_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录**本论文提出的核心模块/机制/方法名**、**本文重度依赖的关键领域技术与缩写**（如 RoPE、KV Cache、FlashAttention、SwiGLU、GQA、MoE、LoRA 等非入门级通识概念）、以及**关键评测指标、基准数据集与核心基线方法**（如 LongBench、PPL、Pass@k、HH-RLHF 等）。\n"
            "- `kind: \"symbol\"`: 全面收录**本论文公式、架构推导或损失函数中的关键数学符号、张量/维度变量、超参数与核心专业缩写**。\n"
            "- 仅过滤极入门级机器学习常识词（如 MLP、Softmax、ReLU、GELU、Adam、AdamW、SGD、Dropout、BatchNorm、LayerNorm、Backpropagation、CNN、RNN、GPU、Cross-Entropy 等），除非本文对其做了特殊重定义；**切勿遗漏**文中以「全称 (缩写)」首次定义的重要术语及核心指标/数据集。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 优先在 `network_architecture`（新网络结构/模块改动）、`training_pipeline`（训练范式/对齐/损失函数）、`method_flow`（推理算法/Agent/理论综述）、`system_workflow`（系统与算子工程）中选择。\n"
            "- **绝对禁止**把每个微小的 `Add & Norm`、残差加法、Dropout、单层线性投影拆成独立碎节点！请合并到所属宏观模块（例如 `\"多头自注意力 + 残差归一化\"`）。\n"
            "- **绝对禁止**画出脱离主数据流的“悬空公式/子定义节点”——子算子计算细节请写入对应模块节点的 `details` 中。\n"
            "- `diff_tag` 语义：`io`=输入/输出张量或数据；`backbone`=沿用基线/标准主干模块；`proposed`=本文全新提出的核心模块/机制；`modified`=在现有模块上改进的部分；`loss`=训练损失函数/正则项/对齐目标。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格核验：\n"
            "  * `\"verified\"`: 原文提供了针对该创新点的定量消融实验（Ablation Study）或受控对比数据；\n"
            "  * `\"unverified\"`: 原文仅作口头声称/假设，缺乏独立消融或受控实验支撑。\n"
            "- `verification_reason` 明确指出哪张表格/哪组消融给出了定量证据，或缺失哪项独立消融对照。"
        ),
        stage2_group_examples="输入与嵌入 / 编码器 / 解码器 / 输出与损失",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：保持极简（如 `[B, L, d]` 或 `(B, L, d)`）；"
            "**仅填写论文中明确写出或可直接由原文维度推导的张量形状；若原文未提及具体维度，必须填 `\"N/A\"`，严禁瞎编！**"
        ),
        stage2_param_state_guidance="`param_state` 准确标注 `\"trainable\" | \"frozen\" | \"none\"`。",
        graph_title_fallback="核心架构与方法流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与专有术语/数学符号...",
        sse_stage2_msg="Stage 2/2：正在构建分组交互架构图与审稿级消融核验",
        sse_critic_msg="正在执行架构图拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供独立消融实验数据",
        verified_reason_fallback="原文实验或消融表格提供了针对该创新点的定量对照数据，证据充分。",
        unverified_reason_fallback="原文未提供针对该创新点的独立消融对照实验，建议精读时重点核查证据充分性。",
        diff_from_baseline_fallback="未说明与基线方法的具体差异",
    ),
    "biomed": DomainProfile(
        id="biomed",
        name_zh="生物医药 / 生命科学",
        name_en="Biomedicine & Life Sciences",
        reviewer_role_zh="你是一位严谨的生物医药与生命科学顶刊（Nature/Science/Cell/NEJM/Lancet 级别）审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的生物医药审稿人与实验流程/分子机制图谱构建专家。",
        critic_role_zh="你是一位生物医药实验流程与作用机制图谱质检专家（Graph Critic）。",
        editor_role_zh="你是一位生物医药论文实验流程/机制图谱交互微调助手。",
        preferred_paper_types=("experimental_study", "clinical_study", "mechanism_study", "review_survey"),
        default_paper_type="experimental_study",
        preferred_diagram_modes=("experimental_protocol", "mechanism_pathway", "method_flow"),
        default_diagram_mode="experimental_protocol",
        banned_terms=BIOMED_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录本论文核心研究的**关键基因/蛋白/靶点、细胞系/动物模型、临床队列与试验名称、核心干预药物、关键检测/统计方法、临床终点评分与生物标志物**。\n"
            "- `kind: \"symbol\"`: 全面收录本论文中频繁使用的**关键生化缩写、受体/通路简写、剂量/统计参数或疗效指标符号**（如 IC50、HR、OR、ORR、PFS、MMS、CMH、ITT 等）。\n"
            "- 仅跳过极基础通识缩写（如 DNA、RNA、PCR、PBS、p-value、ANOVA），切勿遗漏文中以「全称 (缩写)」定义的核心概念与指标。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 优先选择 `experimental_protocol`（体内外实验设计/临床试验分组流程）或 `mechanism_pathway`（分子信号通路/调控机制），综述或综合方法可选 `method_flow`。\n"
            "- 将实验流程或分子机制归纳为 **6–10 个宏观节点**与 **2–4 个清晰阶段分组**（切忌把每个常规缓冲液洗涤或耗材步骤拆碎）。\n"
            "- `diff_tag` 语义映射（保持字段枚举不变）：`io`=研究样本/临床队列输入与最终表型/临床终点输出；`backbone`=标准对照处理/常规检测步骤/已知上游通路；`proposed`=本文新发现的关键靶点/新调控机制/核心干预方案；`modified`=改良实验方案/基因敲除或编辑改造环节；`loss`=核心评价终点/统计学检验或抑制效果判定。\n"
            "- `edges.kind` 语义：`flow`=主流程/激活传导；`skip`=旁路或直接效应；`cross`=协同/交叉调控；`loss`=抑制/负反馈/终点检验。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格按生物医药审稿标准核验（写入 `ablation_evidence` 与 `verification_reason`）：\n"
            "  * `\"verified\"`: 原文对核心结论提供了**受控对照实验**（阴性/阳性/安慰剂/假手术对照）、明确**样本量 $n$ 或生物学重复**、**统计显著性指标**（如 $p$ 值、置信区间、效应量/HR/OR），或独立队列/体内外正反向挽救验证（如敲除+回补）；\n"
            "  * `\"unverified\"`: 仅基于相关性观察、单样本/无对照描述、或作者在 Discussion 中提出的未验证机制猜想。\n"
            "- `diff_from_baseline` 重点说明相较现有标准疗法、传统检测手段或已知通路模型的突破与差异。"
        ),
        stage2_group_examples="样本与队列入组 / 干预与机制调控 / 表型与分子检测 / 临床终点与验证",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：若原文明确给出样本量、剂量或关键尺度（如 `n=120`、`10 mg/kg`）可简短填写；"
            "若无明确量化规模，直接填 `\"N/A\"`，切勿硬套深度学习张量维度！"
        ),
        stage2_param_state_guidance="非机器学习模型节点 `param_state` 统一填 `\"none\"`。",
        graph_title_fallback="实验设计与作用机制流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与核心生物医学术语/缩写...",
        sse_stage2_msg="Stage 2/2：正在构建实验/机制图谱与对照统计证据核验",
        sse_critic_msg="正在执行实验与机制图谱拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供充分的受控对照、样本量或显著性验证数据",
        verified_reason_fallback="原文提供了受控对照实验、样本量及统计显著性（或正反向验证）数据，证据充分。",
        unverified_reason_fallback="原文缺少独立对照实验、统计显著性或功能挽救验证支撑，建议精读时重点核查。",
        diff_from_baseline_fallback="未说明与现有标准方案或已知机制的差异",
    ),
    "phys_chem_mat": DomainProfile(
        id="phys_chem_mat",
        name_zh="物理 / 化学 / 材料",
        name_en="Physics, Chemistry & Materials",
        reviewer_role_zh="你是一位严谨的物理、化学与材料科学顶刊（PRL/JACS/Angew/Adv. Mater./Nature Materials 级别）审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的理化材料审稿人与合成制备/表征/物理机理流程图专家。",
        critic_role_zh="你是一位理化材料制备与机理图谱拓扑质检专家（Graph Critic）。",
        editor_role_zh="你是一位理化材料论文方法/机理图谱交互微调助手。",
        preferred_paper_types=("experimental_study", "mechanism_study", "theoretical_modeling", "review_survey"),
        default_paper_type="experimental_study",
        preferred_diagram_modes=("experimental_protocol", "mechanism_pathway", "method_flow"),
        default_diagram_mode="mechanism_pathway",
        banned_terms=PHYS_CHEM_MAT_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录本文核心的**新材料体系/化合物简称、合成制备工艺、原位/非原位表征技术（如 XRD/XPS/TEM/EIS）、核心物理效应、基准对照体系与计算模型（如 DFT/MD）**。\n"
            "- `kind: \"symbol\"`: 全面收录关键的**物理量符号、热力学/动力学参数、能带/晶格常数、电化学或光学性能指标**（如 $\\eta$、$E_g$、$J_{sc}$、$\\Delta G$、TOF 等）。\n"
            "- 仅跳过极基础常识词（如 pH、室温 RT），确保文中高频专业缩写与核心物理量无遗漏。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 优先选择 `experimental_protocol`（材料合成-表征-性能测试流程）、`mechanism_pathway`（反应路径/载流子迁移/相变或催化机理）或 `method_flow`（理论推导与第一性原理计算流程）。\n"
            "- 将全过程组织为 **6–10 个宏观节点**与 **2–4 个清晰阶段分组**。\n"
            "- `diff_tag` 语义映射：`io`=前驱体/初始态/边界条件与最终产物/核心性能输出；`backbone`=常规基准制备/标准表征或经典理论假设；`proposed`=本文新设计的材料结构/新合成策略/核心反应或物理机理；`modified`=掺杂/界面工程/缺陷调控等改性步骤；`loss`=性能瓶颈/能量势垒/损耗机制或判据。\n"
            "- `edges.kind` 语义：`flow`=制备/反应/演进主路径；`skip`=直接跃迁/捷径通道；`cross`=耦合/表征互证；`loss`=副反应/耗散/势垒约束。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格按理化材料审稿标准核验（写入 `ablation_evidence` 与 `verification_reason`）：\n"
            "  * `\"verified\"`: 原文提供了**对照样品/基准体系对比**、多维度**关键表征证据**（如 XRD/SEM/TEM/XPS/原位光谱/电化学测试等）、重复性/误差分析或**理论计算（DFT/MD/解析推导）与实验定量吻合**；\n"
            "  * `\"unverified\"`: 缺乏对照样品、缺少直接表征证实（仅凭推测解释机理）、或理论假设未经实验/严格证明验证。\n"
            "- `diff_from_baseline` 清晰说明相较基准材料、传统合成路线或经典理论模型的结构/机理差异。"
        ),
        stage2_group_examples="前驱体与制备 / 微结构与机理调控 / 多维表征验证 / 宏观性能与稳定性",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：若原文明确给出关键物理尺度、温度/压力或定量指标（如 `250 °C`、`1.5 nm`）可简短填写；"
            "否则填 `\"N/A\"`，切勿编造维度。"
        ),
        stage2_param_state_guidance="非机器学习模型节点 `param_state` 统一填 `\"none\"`。",
        graph_title_fallback="制备表征与机理流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与核心材料/物理化学符号...",
        sse_stage2_msg="Stage 2/2：正在构建制备/机理图谱与表征对照证据核验",
        sse_critic_msg="正在执行理化材料图谱拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供充分的对照样品对比、关键表征或理论推导证据",
        verified_reason_fallback="原文提供了对照样品对比、多维表征数据或严谨理论推导支撑，证据充分。",
        unverified_reason_fallback="原文缺少关键对照样品或直接表征/推导验证，建议精读时重点核查。",
        diff_from_baseline_fallback="未说明与基准材料或传统工艺的差异",
    ),
    "engineering": DomainProfile(
        id="engineering",
        name_zh="工程 / 制造与系统",
        name_en="Engineering, Manufacturing & Systems",
        reviewer_role_zh="你是一位严谨的工程技术与系统科学顶刊/顶会（IEEE Transactions/ASME/OSDI/SOSP 等）审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的工程系统审稿人与系统架构/控制流程可视化专家。",
        critic_role_zh="你是一位工程系统架构与工作流图谱拓扑质检专家（Graph Critic）。",
        editor_role_zh="你是一位工程论文系统流程图交互微调助手。",
        preferred_paper_types=("engineering_design", "experimental_study", "theoretical_modeling", "review_survey"),
        default_paper_type="engineering_design",
        preferred_diagram_modes=("system_workflow", "network_architecture", "method_flow"),
        default_diagram_mode="system_workflow",
        banned_terms=ENGINEERING_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录本文核心的**子系统/硬件模块、控制策略、制造工艺、通信协议、调度算法、测试基准与性能评价指标**。\n"
            "- `kind: \"symbol\"`: 全面收录控制系统、力学/电路/调度模型中的**状态变量、控制增益、约束边界、专业缩写与关键物理/工程参数**。\n"
            "- 仅跳过极常识性缩写（如 CPU、RAM、AC、DC），确保文中核心缩写与工程指标无遗漏。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 优先选择 `system_workflow`（系统闭环/软硬件架构/制造与调度流程），偏算法推导可选 `method_flow`。\n"
            "- 节点控制在 **6–10 个宏观子系统/阶段**与 **2–4 个清晰分组**。\n"
            "- `diff_tag` 语义映射：`io`=传感器输入/任务请求与执行器输出/系统产出；`backbone`=标准既有子系统/常规控制器；`proposed`=本文全新设计的子系统/核心控制或调度模块；`modified`=对既有部件或协议的工程改进；`loss`=约束校验/误差反馈/安全与能耗目标函数。\n"
            "- `edges.kind` 语义：`flow`=主信号/物料/数据流；`skip`=前馈或直通通道；`cross`=跨子系统协同/同步；`loss`=闭环反馈/约束误差回路。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格按工程审稿标准核验（写入 `ablation_evidence` 与 `verification_reason`）：\n"
            "  * `\"verified\"`: 原文提供了**基准系统/传统方案对照**、**原型实测/硬件在环/严谨仿真验证**，并给出了精度、效率、延迟、能耗、吞吐或工况鲁棒性的定量测试数据；\n"
            "  * `\"unverified\"`: 仅停留在概念设计、理想假设或定性描述，缺少基准对比或实测/仿真定量验证。\n"
            "- `diff_from_baseline` 说明相较传统工程方案在结构、控制策略、成本或性能边界上的实质改进。"
        ),
        stage2_group_examples="感知与输入 / 核心控制与决策 / 执行与硬件子系统 / 反馈与性能约束",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：若原文明确给出信号维度、频率、带宽或工况规格（如 `1 kHz`、`6-DoF`）可简短填写；"
            "否则填 `\"N/A\"`。"
        ),
        stage2_param_state_guidance="涉及可调/在线自适应参数可填 `\"trainable\"`，固定硬件/标定参数填 `\"frozen\"`，其余填 `\"none\"`。",
        graph_title_fallback="系统架构与工程流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与核心工程术语/系统参数...",
        sse_stage2_msg="Stage 2/2：正在构建系统工作流图谱与实测/仿真证据核验",
        sse_critic_msg="正在执行工程系统图谱拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供充分的基准对比、原型实测或仿真定量验证数据",
        verified_reason_fallback="原文提供了与基准方案的定量对比及原型实测/仿真验证数据，证据充分。",
        unverified_reason_fallback="原文缺少受控基准对比或实测/边界工况验证数据，建议精读时重点核查。",
        diff_from_baseline_fallback="未说明与传统工程方案的具体差异",
    ),
    "econ_social": DomainProfile(
        id="econ_social",
        name_zh="经济 / 金融与社科",
        name_en="Economics, Finance & Social Sciences",
        reviewer_role_zh="你是一位严谨的经济学、金融学与社会科学顶刊（AER/QJE/JFE/JF/经济研究/管理世界级别）审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的经管社科审稿人与理论框架/因果识别路径图谱专家。",
        critic_role_zh="你是一位经管社科研究框架与因果识别图谱质检专家（Graph Critic）。",
        editor_role_zh="你是一位经管社科论文研究框架图交互微调助手。",
        preferred_paper_types=("empirical_analysis", "theoretical_modeling", "experimental_study", "review_survey"),
        default_paper_type="empirical_analysis",
        preferred_diagram_modes=("research_framework", "method_flow", "experimental_protocol"),
        default_diagram_mode="research_framework",
        banned_terms=ECON_SOCIAL_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录本文核心的**政策冲击/外生事件、核心解释与被解释变量、因果识别策略与估计量（如 DID/IV/RDD/TWFE/Callaway-Sant'Anna ATT）、核心理论机制、稳健性检验方法与关键数据集**。\n"
            "- `kind: \"symbol\"`: 全面收录计量模型或数理经济模型中的**关键变量、回归系数、固定效应、工具变量与结构参数符号**（如 $\\beta_1$、$Treat_i \\times Post_t$、$\\gamma_i$、$\\lambda_t$ 等）。\n"
            "- 仅跳过极基础通识词（如 GDP、OLS、p-value、均值、方差），确保核心变量缩写、估计量与数据集无遗漏。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 优先选择 `research_framework`（研究假设-数据与变量-因果识别-机制与稳健性检验框架）或 `method_flow`（数理经济/博弈理论推导流程）。\n"
            "- 节点控制在 **6–10 个宏观环节**与 **2–4 个清晰阶段分组**。\n"
            "- `diff_tag` 语义映射：`io`=外生冲击/数据样本与核心被解释结果变量；`backbone`=基准回归模型/传统控制变量与固定效应；`proposed`=本文核心因果识别策略/新提出的作用机制或理论假说；`modified`=工具变量/匹配/断点等识别改进或异质性拓展；`loss`=稳健性检验/安慰剂检验/内生性排除与政策评估标准。\n"
            "- `edges.kind` 语义：`flow`=核心因果传导或研究步骤；`skip`=直接效应路径；`cross`=调节效应/异质性交互；`loss`=稳健性检验/排除竞争性假说。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格按经管社科顶刊实证/理论标准核验（写入 `ablation_evidence` 与 `verification_reason`）：\n"
            "  * `\"verified\"`: 原文提供了严谨的**因果识别证据**（如 DID 平行趋势检验、IV 排他性与第一阶段 F 值、RDD 连续性检验、RCT 随机化检验）、**统计显著性与经济显著性**，以及系统的**稳健性检验**（安慰剂检验、替换核心变量/样本窗口、聚类标准误等）或完整数理命题证明；\n"
            "  * `\"unverified\"`: 仅停留在相关性描述或理论猜想，存在明显内生性未处理，或缺乏针对该机制/假说的稳健性与实证检验。\n"
            "- `diff_from_baseline` 说明相较既有文献在识别策略、数据粒度、理论机制或结论边界上的边际贡献。"
        ),
        stage2_group_examples="研究背景与数据样本 / 因果识别与基准模型 / 作用机制与异质性 / 稳健性与内生性检验",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：若原文明确给出样本观测数、时间跨度或样本结构（如 `N=12,450`、`2010-2022`）可简短填写；"
            "否则填 `\"N/A\"`，切勿硬套深度学习张量维度！"
        ),
        stage2_param_state_guidance="经管社科节点 `param_state` 统一填 `\"none\"`。",
        graph_title_fallback="研究框架与因果识别流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与核心研究变量/计量符号...",
        sse_stage2_msg="Stage 2/2：正在构建研究框架图谱与因果识别/稳健性核验",
        sse_critic_msg="正在执行研究框架图谱拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供充分的因果识别检验、稳健性检验或定量实证证据",
        verified_reason_fallback="原文在基准回归及稳健性/识别检验中给出了显著的定量证据（或严谨命题证明），证据充分。",
        unverified_reason_fallback="原文缺少针对该主张的独立实证检验、稳健性验证或存在未排除的内生性问题，建议重点核查。",
        diff_from_baseline_fallback="未说明与既有文献研究设计或结论的差异",
    ),
    "general": DomainProfile(
        id="general",
        name_zh="通用学术 / 跨学科",
        name_en="General & Interdisciplinary",
        reviewer_role_zh="你是一位严谨的跨学科顶级学术期刊审稿人与论文精读专家。",
        diagram_expert_role_zh="你是一位严谨的跨学科审稿人与研究方法/逻辑流程图构建专家。",
        critic_role_zh="你是一位学术方法流程图拓扑质检专家（Graph Critic）。",
        editor_role_zh="你是一位学术论文流程图交互微调助手。",
        preferred_paper_types=(
            "experimental_study",
            "empirical_analysis",
            "theoretical_modeling",
            "engineering_design",
            "mechanism_study",
            "review_survey",
        ),
        default_paper_type="experimental_study",
        preferred_diagram_modes=("method_flow", "research_framework", "experimental_protocol", "system_workflow"),
        default_diagram_mode="method_flow",
        banned_terms=GENERAL_BANNED_TERMS,
        stage1_glossary_guidance=(
            "- `kind: \"paper_term\"`: 全面收录本论文核心提出或重度依赖的**专有概念、方法/框架名、研究对象、专业缩写、评测指标与关键数据集/基准**。\n"
            "- `kind: \"symbol\"`: 全面收录本论文中关键的**数学符号、核心变量、专业缩写与超参数**。\n"
            "- 聚焦对精读理解本论文有实质帮助的关键术语与缩写，确保无明显遗漏，仅跳过泛化日常词汇。"
        ),
        stage2_graph_paradigm=(
            "- `diagram_mode` 根据论文性质灵活选择 `method_flow`、`research_framework`、`experimental_protocol`、`mechanism_pathway`、`system_workflow` 等。\n"
            "- 节点控制在 **6–10 个宏观模块/步骤**与 **2–4 个清晰阶段分组**。\n"
            "- `diff_tag` 语义映射：`io`=研究输入/数据与最终产出/结论；`backbone`=既有基础方法/标准步骤；`proposed`=本文核心创新方法/新机制；`modified`=在已有方案上的改进环节；`loss`=验证准则/约束条件/评估指标。"
        ),
        stage2_verification_criteria=(
            "- `status` 严格按学术实证与逻辑完备性标准核验：\n"
            "  * `\"verified\"`: 原文提供了针对该贡献的定量对比实验、受控对照、统计显著性验证或完整数学证明；\n"
            "  * `\"unverified\"`: 原文仅作定性断言、猜想或展望，缺少独立验证证据。\n"
            "- `diff_from_baseline` 清晰说明本文方案与已有工作或传统方法的实质区别。"
        ),
        stage2_group_examples="研究输入与准备 / 核心方法与分析 / 验证与评估 / 结论与输出",
        stage2_shape_guidance=(
            "`in_shape` 和 `out_shape`：仅在原文明确给出数据规模、样本量或维度规格时简短填写；"
            "其余情况一律填 `\"N/A\"`。"
        ),
        stage2_param_state_guidance="若不涉及可训练/冻结模型参数，`param_state` 统一填 `\"none\"`。",
        graph_title_fallback="研究方法与核心流程图",
        sse_stage1_msg="Stage 1/2：正在提炼论文速览与核心术语/关键符号...",
        sse_stage2_msg="Stage 2/2：正在构建研究流程图谱与核心主张证据核验",
        sse_critic_msg="正在执行研究流程图谱拓扑自检与结构优化...",
        unverified_evidence_fallback="原文未提供针对该主张的独立定量对比或受控验证证据",
        verified_reason_fallback="原文提供了针对该核心贡献的受控对比、定量实验或严谨推导证据，证据充分。",
        unverified_reason_fallback="原文未提供针对该主张的独立实证或对照验证，建议精读时重点核查。",
        diff_from_baseline_fallback="未说明与既有方法的具体差异",
    ),
}


def normalize_domain_preset(value: str | None) -> str:
    return normalize_domain_preset_value(value)


def normalize_concrete_domain(value: str | None, *, fallback: str = "ai_cs") -> str:
    return normalize_concrete_domain_value(value, fallback=fallback)


def get_domain_profile(domain: str | None, *, fallback: str = "ai_cs") -> DomainProfile:
    key = normalize_concrete_domain(domain, fallback=fallback)
    return DOMAIN_PROFILES[key]


def infer_domain_from_paper_type(paper_type: str | None, *, fallback: str = "general") -> str:
    pt = (paper_type or "").strip().lower()
    if pt in {"architecture", "multimodal", "training_method"}:
        return "ai_cs"
    if pt == "clinical_study":
        return "biomed"
    if pt == "empirical_analysis":
        return "econ_social"
    if pt == "engineering_design":
        return "engineering"
    return normalize_concrete_domain(fallback, fallback="general")


def is_survey_paper_type(paper_type: str | None) -> bool:
    return (paper_type or "").strip().lower() == "review_survey"


def default_diagram_mode_for_paper_type(domain: str, paper_type: str) -> str:
    d = normalize_concrete_domain(domain, fallback="ai_cs")
    pt = (paper_type or "").strip().lower()
    if pt == "review_survey":
        return "survey_taxonomy"
    if d == "ai_cs":
        if pt == "training_method":
            return "training_pipeline"
        if pt in {"theory_or_survey", "theoretical_modeling"}:
            return "method_flow"
        if pt == "engineering_design":
            return "system_workflow"
        return "network_architecture"
    if pt in {"experimental_study", "clinical_study"}:
        return "experimental_protocol"
    if pt == "mechanism_study":
        return "mechanism_pathway"
    if pt == "empirical_analysis":
        return "research_framework"
    if pt == "engineering_design":
        return "system_workflow"
    if pt in {"theory_or_survey", "theoretical_modeling"}:
        return "method_flow"
    return DOMAIN_PROFILES[d].default_diagram_mode


AUTO_DOMAIN_CLASSIFICATION_GUIDE = """【学科自动判定要求（domain 字段）】
你必须先根据论文标题、摘要、研究对象、方法范式与证据形态，将 `paper_meta.domain` 准确判定为以下 6 个标准学科 ID 之一（严禁填 "auto" 或其他自造字符串）：
- "ai_cs": 人工智能、机器学习、深度学习、计算机视觉、NLP、计算机体系结构/系统/网络/软件工程
- "biomed": 生物学、基础医学、临床医学、药学、神经科学、生物信息与生命科学
- "phys_chem_mat": 物理学、化学、化工、材料科学、凝聚态、光学、能源催化
- "engineering": 机械、电子电气、自动化控制、航空航天、土木、机器人硬件、工业制造与工程系统
- "econ_social": 经济学、金融学、管理学、计量实证、社会学、政治学、教育学、心理学等社科研究
- "general": 难以归入上述单一学科的交叉综合、人文或通用学术论文"""


__all__ = [
    "AUTO_DOMAIN_CLASSIFICATION_GUIDE",
    "DOMAIN_PROFILES",
    "DomainProfile",
    "VALID_CONCRETE_DOMAINS",
    "VALID_DOMAIN_PRESETS",
    "default_diagram_mode_for_paper_type",
    "get_domain_profile",
    "infer_domain_from_paper_type",
    "is_survey_paper_type",
    "normalize_concrete_domain",
    "normalize_domain_preset",
]
