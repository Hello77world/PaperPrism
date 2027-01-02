from __future__ import annotations

import json
from typing import Any

from backend.pipeline.domain_profiles import (
    AUTO_DOMAIN_CLASSIFICATION_GUIDE,
    get_domain_profile,
    is_survey_paper_type,
    normalize_concrete_domain,
    normalize_domain_preset,
)
from backend.schemas import VALID_DIAGRAM_MODES, VALID_PAPER_TYPES


_PAPER_TYPE_DESCRIPTIONS: dict[str, str] = {
    "architecture": "提出新网络结构/新算子/架构模块",
    "multimodal": "多模态融合/视觉语言/跨模态架构",
    "training_method": "以训练范式、对齐、损失函数、数据配方为主",
    "theory_or_survey": "纯理论分析、Scaling Law 或数学性质证明类论文（非综述）",
    "experimental_study": "以实验设计、材料制备/表征或体内外对照实验为核心的实证研究",
    "clinical_study": "临床试验、队列研究、流行病学或医疗干预评估",
    "mechanism_study": "分子通路、物理/化学/生物作用机理揭示与验证",
    "empirical_analysis": "经管社科计量实证、因果识别（DID/IV/RDD/RCT 等）分析",
    "engineering_design": "工程系统设计、硬件/制造工艺、控制或系统架构实现",
    "theoretical_modeling": "数理模型构建、解析推导、仿真或定理证明",
    "review_survey": "系统性综述、Survey、Review、Overview、Meta 分析或领域全景评述（所有学科的综述类文章均必须选此项）",
}


def _format_paper_type_bullets(types: tuple[str, ...]) -> str:
    lines: list[str] = []
    for pt in types:
        desc = _PAPER_TYPE_DESCRIPTIONS.get(pt, pt)
        lines.append(f'   - "{pt}": {desc}')
    return "\n".join(lines)


def build_stage1_system_prompt(domain_preset: str = "auto", survey_mode: bool = False) -> str:
    preset = normalize_domain_preset(domain_preset)
    survey_override_note = (
        "\n【用户已手动开启「综述模式（Survey Mode）」】\n"
        "- 本论文已由用户指定为综述/领域评述类论文：`paper_meta.paper_type` **必须固定填写 `\"review_survey\"`**！\n"
        "- `core_problem` 请概括「综述聚焦的核心问题域与研究边界」；`core_method` 请概括「本文提出的分类框架与综述组织脉络」；\n"
        "- `glossary_and_symbols` 优先全面覆盖范式名称、分类维度术语、主流代表模型/方法缩写与核心评测基准（推荐 14–24 条）。\n"
        if survey_mode
        else ""
    )
    if preset == "auto":
        all_types_bullets = _format_paper_type_bullets(VALID_PAPER_TYPES)
        return f"""你是一位严谨的跨学科顶级学术期刊与顶会审稿人、论文精读专家。
你的任务是基于带区块编号（格式如 [p1_b0]）的论文原文，首先准确判断该论文所属学科领域 `paper_meta.domain`，并快速提炼论文元信息（`paper_meta`）以及核心术语与关键符号/缩写表（`glossary_and_symbols`）。

{AUTO_DOMAIN_CLASSIFICATION_GUIDE}
{survey_override_note}
【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. 所有引用的 `first_anchor` 必须是原文中真实存在的区块 ID（例如 "p1_b3"），严禁编造不存在的 ID。
3. `paper_type` 必须从以下标准枚举值中选一（贴合判定出的学科性质）：
{all_types_bullets}
   - **【综述识别强制规则】**凡系统性综述、Survey、Review、Overview、Meta-Analysis 或领域全景评述，无论所属学科（包括 AI / 计算机）均**必须**填 `"review_survey"`（不要填 `"theory_or_survey"`）。若判定为 `"review_survey"`：`core_problem` 写「综述聚焦的核心问题域与研究边界」，`core_method` 写「本文提出的分类框架与综述组织脉络」，`glossary_and_symbols` 优先全面覆盖范式名称、分类维度术语、主流代表模型/方法缩写与核心评测基准（推荐 **14–24 条**）。
4. `glossary_and_symbols` 必须全面覆盖、高召回率且严格区分：
   - `kind: "paper_term"`: 全面收录（1）**本论文提出的核心方法、模块、模型、机制或研究设计**；（2）**本文核心依赖的领域专有概念与高频缩写**（如 RoPE、KV Cache、FlashAttention、SwiGLU、DID、IV、CMH、DFT 等，以「全称 (缩写)」优先呈现）；（3）**关键评测指标、基准数据集、临床终点、材料体系或表征手段**。
   - `kind: "symbol"`: 全面收录**本论文公式、实验参数、计量模型或机制推导中的关键数学符号、变量、超参数与核心专业缩写**。
   - 若判定为 `"ai_cs"` 学科，仅过滤极入门级深度学习通用常识词（如 MLP、Softmax、ReLU、GELU、Adam、AdamW、SGD、Dropout、BatchNorm、LayerNorm、Backpropagation、CNN、RNN、GPU、Cross-Entropy 等），除非本文做了特殊重定义；**切勿遗漏**文中以「全称 (缩写)」首次定义的重要方法/机制/指标/数据集；若为其他学科，请全面保留该论文真正核心的专有术语、指标与符号，仅跳过极基础通识词。
   - 每条必须明确区分 `plain_meaning`（通俗直白含义）与 `context_meaning`（在本论文具体语境下的作用）。
   - 推荐输出 **12–22 条**（若短文核心概念较少可酌情精简，若密集论文重要术语较多可适当增加至 24 条），宁可多覆盖真正影响理解的关键术语与缩写，也不要遗漏核心方法名、缩写、指标或关键符号。
"""

    profile = get_domain_profile(preset)
    pref_types = _format_paper_type_bullets(profile.preferred_paper_types)
    return f"""{profile.reviewer_role_zh}
当前指定学科领域为「{profile.name_zh}」（`domain = "{profile.id}"`）。
你的任务是基于带区块编号（格式如 [p1_b0]）的论文原文，快速提炼论文元信息（`paper_meta`）以及核心术语与关键符号/缩写表（`glossary_and_symbols`）。
{survey_override_note}
【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. `paper_meta.domain` 必须固定填写 `"{profile.id}"`。
3. 所有引用的 `first_anchor` 必须是原文中真实存在的区块 ID（例如 "p1_b3"），严禁编造不存在的 ID。
4. `paper_type` 优先从以下枚举值中选一：
{pref_types}
   - **【综述识别强制规则】**凡综述、Survey、Review、Overview、Meta-Analysis 类论文，均**必须**填 `"review_survey"`（不要填 `"theory_or_survey"`）；此时 `core_problem` 写「综述聚焦的问题域与边界」，`core_method` 写「本文提出的分类体系与综述组织框架」，`glossary_and_symbols` 重点全面覆盖范式名、分类维度、代表模型缩写与核心基准（推荐 **14–24 条**）。
5. `glossary_and_symbols` 必须严格遵循本学科要求并追求高召回率：
{profile.stage1_glossary_guidance}
   - 每条必须明确区分 `plain_meaning`（通俗直白含义）与 `context_meaning`（在本论文具体语境下的作用）。
   - 推荐输出 **12–22 条**（优先覆盖「全称 (缩写)」定义的核心概念、核心方法/模块、关键评测指标/数据集、以及核心数学符号/超参数，若密集论文可适当增加至 24 条），避免漏掉影响精读理解的重要术语。
"""


def build_stage1_user_prompt(
    paper_context: str,
    language: str = "zh",
    domain_preset: str = "auto",
    candidate_terms_hint: str = "",
    survey_mode: bool = False,
) -> str:
    preset = normalize_domain_preset(domain_preset)
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（专有名词、模块/基因/材料/变量缩写与数学符号可保留英文）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    if preset == "auto":
        domain_schema = '"ai_cs | biomed | phys_chem_mat | engineering | econ_social | general"'
        paper_type_schema = "review_survey" if survey_mode else " | ".join(VALID_PAPER_TYPES)
    else:
        profile = get_domain_profile(preset)
        domain_schema = f'"{profile.id}"'
        paper_type_schema = "review_survey" if survey_mode else " | ".join(profile.preferred_paper_types)

    survey_hint = (
        "\n【综述模式已开启】请务必将 paper_type 设为 \"review_survey\"，并重点提炼综述问题边界、分类框架与各流派核心术语/基准。\n"
        if survey_mode
        else ""
    )
    hint_block = (
        f"\n【全文扫描到的高频缩写与候选术语参考（仅作防遗漏核对，请筛选真正对理解本文有价值的条目收录，剔除无关通用词）】\n"
        f"{candidate_terms_hint}\n"
        if candidate_terms_hint.strip()
        else ""
    )

    return f"""以下是带区块编号的论文文本：
---
{paper_context}
---

{lang_hint}
{survey_hint}
请输出如下 JSON Schema（严格保持字段名一致）：
{{
  "paper_meta": {{
    "title": "论文完整标题",
    "authors": ["作者1", "作者2"],
    "arxiv_id": null,
    "domain": {domain_schema},
    "paper_type": "{paper_type_schema}",
    "one_line_summary": "一句话讲清本文研究了什么、怎么做的及核心发现/收益",
    "core_problem": "现有研究/实践面临的具体痛点、空白或瓶颈",
    "core_method": "本文提出的核心方法、实验设计或识别策略概述"
  }},
  "key_visual_refs": ["Figure 1", "Table 1"],
  "glossary_and_symbols": [
    {{
      "id": "term_1",
      "term": "术语（建议全称+缩写如 Adaptive Router Gate (ARG)）或数学符号",
      "kind": "paper_term | symbol",
      "plain_meaning": "通俗直白含义",
      "context_meaning": "在本文具体语境中的作用与位置",
      "first_anchor": "p1_b2",
      "quote": "原文中首次定义或使用该术语/符号的短句"
    }}
  ]
}}
{hint_block}
"""


def build_stage2_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    if is_survey_paper_type(paper_type):
        return f"""{profile.diagram_expert_role_zh}
当前论文是一篇**系统性综述 / 领域全景评述论文**（`paper_type = "review_survey"`，所属学科「{profile.name_zh}」`domain = "{profile.id}"`）。
综述论文的核心价值在于**研究脉络、分类体系、多流派横向对比、评测基准全景与开放挑战**，而不是单一模型的创新点与消融实验。
你的任务是基于带区块编号（[pX_bY]）的综述全文（以及可选的关键图页图像），构建：
1. `architecture_graph`：适合横向展开展示的**研究全景与方法分类图谱**（`diagram_mode = "survey_taxonomy"`）。
2. `innovations`：**综述核心洞察、流派对比、基准全景与开放挑战列表**（4–6 条，带 `category` 分类标签）。
3. `survey_overview`：**主流方法族横向对比矩阵与未解挑战清单**（可直接渲染为综述对比表）。
4. `suggested_questions`：**紧扣本篇综述具体内容的 3–4 条深度追问示例**（供用户在 AI 追问面板一键提问）。

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本，并严格保持 JSON 键名不变。
2. `architecture_graph` 综述图谱强约束：
   - `diagram_mode` **必须**填写 `"survey_taxonomy"`。
   - **不要生搬硬套“输入 → 模块A → 模块B → 输出”的单模型流水线**！请构建**「研究问题/背景 → 核心分类维度/方法流派 → 代表路线/评测基准/开放挑战」**的层次化分类或技术演进图谱。
   - **节点数量控制在 8 到 14 个宏观节点之间**，覆盖综述的主要章节与平行方法分支，严禁留下孤立无连边的节点。
   - 每个节点必须标注 `group`（全图控制在 **3–5 个清晰宏观分组**，例如：`问题域与背景 / 主流方法分类体系 / 演进与拓展分支 / 评测基准与开放挑战`）。
   - `param_state` 统一填 `"none"`；`in_shape` / `out_shape` 若无明确规模统计统一填 `"N/A"`。
   - 每个节点的 `label` 极其简洁（**≤ 10 个中文字**或简短专业名称）；`formula_ref` 仅填短编号（如 `"Sec. 3"`、`"Table 2"`、`"Fig. 1"` 或 `null`）；详细归纳、代表文献与对比要点写入 `details`。
   - `diff_tag` 综述语义映射（枚举值保持不变）：
     * `"io"`: 综述研究范围、核心问题定义或最终应用场景
     * `"backbone"`: 经典/奠基范式或早期基础路线
     * `"proposed"`: 主流/前沿核心方法流派或重点新范式
     * `"modified"`: 在既有范式上衍生拓展、演进改进或面向特定议题的细分分支
     * `"loss"`: 核心评测基准、评估维度或关键瓶颈/开放挑战
   - `edges.kind` 综述语义映射：`"flow"`=分类包含/技术演进主线；`"skip"`=跨代借鉴/直接迁移；`"cross"`=范式融合/横向对比关联；`"loss"`=评测约束/现存瓶颈指向；边 `label` ≤ 8 字。
   - 每个节点提供 1–3 个原文真实 `[pX_bY]` `anchor_ids`。
3. `innovations` 综述洞察约束（**4–6 条**，绝不要强行编造“新模型创新点”或因无消融实验而全标缺失！）：
   - 每条必须填写 `category`，从以下枚举中选一并尽量覆盖多个维度：
     * `"taxonomy"`: 综述提出的分类体系、统一视角或框架组织贡献
     * `"comparison"`: 主流方法流派之间的横向优劣对比与演进规律
     * `"benchmark"`: 领域主流数据集、评测指标与实验基准全景
     * `"challenge"`: 综述指出的关键技术瓶颈与未解难题
     * `"trend"`: 前沿发展趋势与未来研究方向
   - 字段语义映射（键名保持不变）：
     * `claim`: 该维度的核心综述洞察、规律总结或关键判断
     * `diff_from_baseline`: 不同方法流派之间的横向差异，或本综述相较早期综述的视角突破
     * `ablation_evidence`: 支撑该洞察的**代表文献归纳、综述对比表格（如 Table X）或跨研究定量趋势**（**严禁机械照搬“缺少消融实验”**！）
     * `limitations_or_cost`: 客观记录该流派/基准的适用边界、前提条件、现存瓶颈或综述覆盖局限（使用中性、客观的学术表述，勿使用恐吓或警报式措辞）
     * `status`:
       - `"verified"`: 原文给出了系统的对比表格、多篇代表文献归纳或明确实证/基准趋势支撑；
       - `"unverified"`: 属于开放性挑战、前瞻性趋势预判或尚未达成共识的未来探索方向。
     * `verification_reason`: 1–2 句中文明确交代依据（例如“Table 3 汇总对比了 12 篇代表工作在延迟与精度上的权衡”或“属于作者在 Section 6 提出的开放性未来方向，尚待后续实证探索”）。
   - `related_node_ids` 必须引用 `architecture_graph.nodes` 中真实存在的节点 `id`；`claim_anchors` / `ablation_anchors` 必须为真实 `[pX_bY]` 区块 ID。
4. `survey_overview` 主流方法族横向对比矩阵约束：
   - `taxonomy_summary`: 1–3 句中文概述综述的整体分类轴与技术演进脉络。
   - `method_families`: **3–6 个**综述核心对比的主流方法流派，每条包含：
     * `id`: 如 `"fam_1"`
     * `family_name`: 简洁清晰的流派名称
     * `core_idea`: 一两句话讲清该流派的核心机制/思想
     * `representative_works`: 2–5 项原文提及的代表性工作或模型（如 `["FlashAttention (2022)", "RingAttention (2023)"]`）
     * `pros`: 核心优势
     * `cons`: 主要局限/代价
     * `best_for`: 最适用的场景或任务条件
     * `evidence_anchor`: 原文中介绍或对比该流派的真实 `[pX_bY]` 区块 ID 字符串（无可用文本区块时填 `null`）
   - `open_challenges`: **3–6 条**具体、可落地的核心开放挑战与未来研究方向。
5. `suggested_questions` 约束（**必填，不可留空或省略**，严格输出 **3–4 条**）：
   - 必须**紧密结合本篇综述的具体方法流派名、代表性工作、对比基准/表格或核心挑战**量身定制（每条 18–55 个中文字，可直接点击发问）。
   - **严禁输出放之四海而皆准的泛泛套话**（如“这篇综述分了哪些流派？”“本文有什么局限？”而未提及文中实际流派/基准/概念名称）。
"""

    return f"""{profile.diagram_expert_role_zh}
当前论文所属学科领域为「{profile.name_zh}」（`domain = "{profile.id}"`）。
你的任务是基于带区块编号（[pX_bY]）的论文原文（以及可选的关键图页视觉图像），构建：
1. `architecture_graph`：适合横向分阶段（LR）展示的核心宏观逻辑/架构/实验流程图。
2. `innovations`：审稿级别的核心创新点与实证证据核验列表。
3. `suggested_questions`：紧扣本篇论文具体内容的 **3–4 条**深度追问示例（供用户在 AI 追问面板一键提问）。

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本，并严格保持 JSON 键名不变。
2. `architecture_graph` 强约束（直接决定图谱美观度与可读性）：
{profile.stage2_graph_paradigm}
   - **节点数量严格控制在 6 到 10 个宏观节点之间**！切忌拆分过碎，也不要留下孤立无连边的节点。
   - 每个节点必须标注 `group`（所属宏观阶段，全图严格控制在 **2–4 个清晰分组**，例如：{profile.stage2_group_examples}）。
   - {profile.stage2_param_state_guidance}
   - 每个节点的 `label` 必须极其简洁（**≤ 10 个中文字**或简短专业名称，绝不塞长句）。
   - `formula_ref` **只允许填写极短编号**（例如 `"Eq. (1)"`、`"Fig. 2"`、`"Sec. 2.2"` 或 `null`），**严禁把整条长公式塞进 `formula_ref`**！完整公式/详细机制请写入 `details` 字段。
   - 每个节点的 `diff_tag` 只能是 `"backbone" | "proposed" | "modified" | "loss" | "io"` 之一。
   - {profile.stage2_shape_guidance}
   - 每个节点必须提供 `anchor_ids`（1–3 个原文真实 `[pX_bY]` 区块 ID）以及可选的 `quote`（摘录原文中完整的一两句关键原话，可跨多行，避免只截断半行片段）。
   - `edges` 的 `source` 和 `target` 必须对应 `nodes` 中的 `id`，保持主流程从左到右清晰无多余交叉，`kind` 只能是 `"flow" | "skip" | "cross" | "loss"`，边 `label` 简短精炼（≤ 8 字）。
3. `innovations` 约束（2–6 条）：
   - 必须将作者声称（`claim`）、与现有基线/对照的实质差异（`diff_from_baseline`）、实证/对照/消融证据（`ablation_evidence`）、适用边界与前提说明（`limitations_or_cost`）清晰分离。
   - `limitations_or_cost` 用于**客观记录该方法的前提假设、适用边界、计算/工程代价或实验覆盖范围**，请采用冷静、中性的学术表述（无需恐吓性“风险/警报”措辞）；若原文未明确提及，可简明客观交代边界或填 `null`。
{profile.stage2_verification_criteria}
   - **必须填写 `verification_reason`（1–2 句简明中文）**：明确交代为什么判定为 `verified` 或 `unverified`；尤其是 `unverified` 时，必须具体说明原文缺失了哪类对照/检验/验证实验。
   - `related_node_ids` 必须引用 `architecture_graph.nodes` 中真实存在的节点 `id`。
   - `claim_anchors` 与 `ablation_anchors` 必须全部为原文真实存在的 `[pX_bY]` 区块 ID；若无实证证据，`ablation_anchors` 为空数组 `[]`。
4. **数学符号与公式排版规范（必填）**：
   - 在 `details`、`summary`、`claim`、`diff_from_baseline`、`ablation_evidence`、`limitations_or_cost`、`verification_reason`、`in_shape`、`out_shape` 等所有字段中，凡出现数学公式、变量上下标、科学计数法或希腊字母（如 `$10^{{-5}}$`、`$N_f$`、`$N^*_{{\\text{{cell}}}}$`、`$\\xi_{{C^0}}^{{(i)}} = \\dots$`、`$[N_f, N_{{bc}}]$`），**必须统一用标准 LaTeX 行内 `$...$` 包裹**（独立长公式可用 `$$...$$`），严禁裸露未包裹的 `_{{...}}`、`^{{...}}` 或 `10^-5` 原始字符（在 JSON 字符串中注意对反斜杠正确转义为 `\\\\`）。
5. `suggested_questions` 约束（**必填，不可留空或省略**，严格输出 **3–4 条**）：
   - 必须**紧密结合本篇论文独有的具体方法/模块名、数据集/样本、核心公式/变量、识别策略、实验表格或未验证假设**量身生成（每条 18–55 个中文字，问句形式，有精读洞察力）。
   - **严禁输出可套用于任何论文的泛化模板问句**（例如泛泛问“本文的核心创新点是什么？”“本文的因果识别策略是什么？”却不点名本文实际的方法/变量/实验名称）。
"""


def build_stage2_user_prompt(
    paper_context: str,
    stage1_meta: dict[str, Any],
    language: str = "zh",
    has_vision_images: bool = False,
    domain: str | None = None,
    paper_type: str | None = None,
) -> str:
    resolved_domain = normalize_concrete_domain(
        domain or stage1_meta.get("domain"),
        fallback="ai_cs",
    )
    profile = get_domain_profile(resolved_domain)
    resolved_paper_type = str(paper_type or stage1_meta.get("paper_type") or profile.default_paper_type)
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（专有名词、符号、基因/材料名与公式保留英文/LaTeX 风格）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    vision_note = (
        "【视觉增强已启用】随附了论文关键图表/分类图图像，请结合图像中的分类层次、演进方向与对照结构，确保图谱主干清晰、无冗余交叉连线。"
        if has_vision_images
        else ""
    )

    if is_survey_paper_type(resolved_paper_type):
        return f"""以下是带区块编号的综述论文文本（顶部附完整章节大纲）：
---
{paper_context}
---

{lang_hint}
{vision_note}

已知 Stage 1 综述论文元信息：
- 标题：{stage1_meta.get('title', '')}
- 学科：{profile.name_zh} ({profile.id})
- 类型：review_survey（系统性综述 / 领域全景评述）
- 一句话总结：{stage1_meta.get('one_line_summary', '')}
- 综述范围与问题域：{stage1_meta.get('core_problem', '')}
- 分类框架与组织脉络：{stage1_meta.get('core_method', '')}

请输出如下综述专项 JSON Schema（严格保持字段名一致）：
{{
  "architecture_graph": {{
    "diagram_title": "领域研究全景与方法分类图谱",
    "diagram_mode": "survey_taxonomy",
    "nodes": [
      {{
        "id": "n_scope",
        "label": "简短节点名（<=10中文字）",
        "diff_tag": "io | backbone | proposed | modified | loss",
        "group": "所属宏观分类组（全图3-5组，如 问题域与背景 / 核心方法流派 / 演进与拓展分支 / 基准与挑战）",
        "param_state": "none",
        "in_shape": "N/A",
        "out_shape": "N/A",
        "formula_ref": "仅写短编号如 Sec. 3 / Table 2 / Fig. 1 或 null",
        "summary": "一句话概述该分类分支或环节的核心特征",
        "details": "详细梳理该流派的核心思路、代表工作及横向优缺点",
        "anchor_ids": ["p1_b5"],
        "quote": "原文关键短句"
      }}
    ],
    "edges": [
      {{
        "id": "e1",
        "source": "n_scope",
        "target": "n_branch_1",
        "kind": "flow | skip | cross | loss",
        "label": "简短关系标签（<=8字）"
      }}
    ]
  }},
  "innovations": [
    {{
      "id": "inn_1",
      "category": "taxonomy | comparison | benchmark | challenge | trend",
      "title": "综述核心洞察 / 对比结论 / 开放挑战标题",
      "claim": "该维度的核心综述结论或关键洞察",
      "diff_from_baseline": "不同方法流派之间的横向差异，或与既有综述的视角对比",
      "related_node_ids": ["n_branch_1"],
      "ablation_evidence": "支撑该洞察的代表文献、综述对比表格（如 Table 2）或跨研究定量趋势",
      "limitations_or_cost": "适用边界、现存瓶颈或局限",
      "status": "verified | unverified",
      "verification_reason": "明确说明是有多篇文献/对比表支撑（verified），还是开放性前沿展望/待探索问题（unverified）",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p3_b2"],
      "quote": "支撑该洞察的原文关键句"
    }}
  ],
  "survey_overview": {{
    "taxonomy_summary": "1-3 句概述本综述的总体分类体系与技术演进脉络",
    "method_families": [
      {{
        "id": "fam_1",
        "family_name": "方法流派名称",
        "core_idea": "核心思想与技术机制",
        "representative_works": ["代表工作1 (年份)", "代表工作2 (年份)"],
        "pros": "核心优势",
        "cons": "主要局限与代价",
        "best_for": "最适用场景与条件",
        "evidence_anchor": "p2_b6"
      }}
    ],
    "open_challenges": [
      "具体开放挑战或未来研究方向 1",
      "具体开放挑战或未来研究方向 2",
      "具体开放挑战或未来研究方向 3"
    ]
  }},
  "suggested_questions": [
    "结合本综述实际流派名/代表工作/基准的深度问题 1？",
    "结合本综述具体对比表/权衡规律的深度问题 2？",
    "结合本综述具体开放挑战/应用场景的深度问题 3？"
  ]
}}
"""

    diagram_mode_choices = " | ".join(profile.preferred_diagram_modes)
    shape_hint = "(B, L, d) 或 N/A" if resolved_domain == "ai_cs" else "原文明确规模/参数 或 N/A"

    return f"""以下是带区块编号的论文文本：
---
{paper_context}
---

{lang_hint}
{vision_note}

已知 Stage 1 论文元信息：
- 标题：{stage1_meta.get('title', '')}
- 学科：{profile.name_zh} ({profile.id})
- 类型：{resolved_paper_type}
- 一句话总结：{stage1_meta.get('one_line_summary', '')}
- 核心方法：{stage1_meta.get('core_method', '')}

请输出如下 JSON Schema（严格保持字段名一致）：
{{
  "architecture_graph": {{
    "diagram_title": "{profile.graph_title_fallback}",
    "diagram_mode": "{diagram_mode_choices}",
    "nodes": [
      {{
        "id": "n_input",
        "label": "简短节点名（<=10中文字）",
        "diff_tag": "backbone | proposed | modified | loss | io",
        "group": "所属宏观阶段（全图2-4组，如 {profile.stage2_group_examples}）",
        "param_state": "trainable | frozen | none",
        "in_shape": "{shape_hint}",
        "out_shape": "{shape_hint}",
        "formula_ref": "仅写短编号如 Eq. (1) / Fig. 2 或 null（详细内容写进 details）",
        "summary": "一句话功能或机制说明",
        "details": "详细机制、完整数学公式/实验条件/识别设定与关键参数说明",
        "anchor_ids": ["p1_b5"],
        "quote": "原文关键短句"
      }}
    ],
    "edges": [
      {{
        "id": "e1",
        "source": "n_input",
        "target": "n_next",
        "kind": "flow | skip | cross | loss",
        "label": "简短标签（可选）"
      }}
    ]
  }},
  "innovations": [
    {{
      "id": "inn_1",
      "title": "核心创新点或关键发现标题",
      "claim": "作者宣称的贡献、发现与效果",
      "diff_from_baseline": "与现有基线、标准方案或既有文献相比的具体差异",
      "related_node_ids": ["n_proposed_1"],
      "ablation_evidence": "具体消融/对照/统计显著性/稳健性/表征验证数据（数学量与科学计数法用 $...$ 包裹，如 $10^{{-5}}$）；若无则写明缺失独立验证",
      "limitations_or_cost": "客观记录适用边界、前提假设、计算代价或实验覆盖范围（中性学术表述，无需警报措辞；无明确说明可填 null）",
      "status": "verified | unverified",
      "verification_reason": "明确说明判定为 verified 或 unverified 的审稿依据",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p2_b7"],
      "quote": "支撑该主张或实证证据的原文关键句"
    }}
  ],
  "suggested_questions": [
    "结合本文具体方法名/模块/公式细节的深度追问 1？",
    "结合本文具体数据集/对照或消融表格结果的深度追问 2？",
    "结合本文具体局限性/适用边界/核心假设的深度追问 3？"
  ]
}}
"""


def build_critic_graph_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    if is_survey_paper_type(paper_type):
        return f"""{profile.critic_role_zh}
你会收到一份综述论文初版 `architecture_graph`（研究全景与分类图谱 `survey_taxonomy`）以及自动检测出的拓扑/美观度问题列表。
请在**严格忠实于原文区块与综述分类语义**的前提下，做最小必要的拓扑修复并仅输出合法的 JSON 对象 `{{"architecture_graph": {{...}}}}`。

【修复准则】
1. 节点总数控制在 8–14 个宏观分类节点；保留平行的核心方法流派，合并过于琐碎的子项。
2. 严禁存在孤立节点（无任何入边或出边），确保从核心主题/问题域到各方法流派、评测基准与开放挑战的连接清晰连贯。
3. 保持 `diagram_mode = "survey_taxonomy"`，为每个节点补齐清晰的 `group`（全图 3–5 个宏观分类组）与 `param_state = "none"`。
4. 保留真实存在的 `anchor_ids`，严禁编造新 ID；`formula_ref` 仅保留短编号（如 "Sec. 3" 或 "Table 2"）。
"""
    return f"""{profile.critic_role_zh}
你会收到一份初版 `architecture_graph` JSON 以及自动检测出的拓扑/美观度问题列表。
请在**严格忠实于原文区块与初版节点语义**的前提下，做最小必要的拓扑修复并仅输出合法的 JSON 对象 `{{"architecture_graph": {{...}}}}`。

【修复准则】
1. 节点总数控制在 6–10 个宏观模块/步骤；合并过碎的微小辅助步骤到所属主节点中。
2. 严禁存在孤立节点（无任何入边或出边），消除悬空定义节点，确保主流程从左到右连贯清晰。
3. 为每个节点补齐清晰的 `group`（全图 2–4 个宏观阶段，如：{profile.stage2_group_examples}）与 `param_state`（trainable|frozen|none）。
4. 保留真实存在的 `anchor_ids`，严禁编造新 ID；`formula_ref` 仅保留短编号（如 "Eq. (1)" 或 "Fig. 2"）。
"""


def build_critic_graph_user_prompt(
    initial_graph: dict[str, Any],
    issues: list[str],
    language: str = "zh",
    domain: str = "ai_cs",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁中文。" if language.lower().startswith("zh") else "Use concise English."
    issues_str = "\n".join(f"- {item}" for item in issues)
    return f"""{lang_hint}
当前学科：{profile.name_zh} ({profile.id})

检测到以下结构图拓扑/布局问题：
{issues_str}

请基于以下初版 `architecture_graph` 进行修复，并仅返回 JSON：`{{"architecture_graph": {{...}}}}`：
{json.dumps(initial_graph, ensure_ascii=False)}
"""


def build_graph_edit_system_prompt(domain: str = "ai_cs") -> str:
    profile = get_domain_profile(domain)
    return f"""{profile.editor_role_zh}
用户正在阅读一份已生成的 `architecture_graph`，并给出了一条**局部修改指令**（例如合并节点、重新分组、修正标注、调整连线、增删特定环节）。

【严格规则】
1. 仅输出合法 JSON 对象：`{{"architecture_graph": {{...}}}}`，不要输出额外解释。
2. **局部精准修改**：只修改用户指令涉及的节点、分组、连线或字段；对于用户未提及的节点，**务必保留其原有 `id`、`anchor_ids` 与语义**，避免破坏与创新点面板的关联！
3. 保持宏观节点简洁美观（`label` 简短、`formula_ref` 仅填短编号、详细内容写入 `details`、`group` 清晰、`in_shape`/`out_shape` 原文未写填 `N/A`）。
4. 所有 `anchor_ids` 必须是下方论文上下文中真实存在的 `[pX_bY]` 区块 ID，所有边的 `source`/`target` 必须指向存在的节点 `id`。
"""


def build_graph_edit_user_prompt(
    current_graph: dict[str, Any],
    instruction: str,
    paper_context: str,
    domain: str = "ai_cs",
) -> str:
    profile = get_domain_profile(domain)
    return f"""【学科领域】{profile.name_zh} ({profile.id})

【论文精简上下文（用于核对细节与真实 anchor_ids）】
---
{paper_context}
---

【当前 architecture_graph JSON】
{json.dumps(current_graph, ensure_ascii=False)}

【用户修改指令】
{instruction}

请输出修订后的完整合法 JSON：`{{"architecture_graph": {{...}}}}`。
"""


def build_explain_selection_system_prompt(mode: str = "explain", domain: str = "general") -> str:
    profile = get_domain_profile(domain, fallback="general")
    if mode == "translate":
        return f"""{profile.reviewer_role_zh}
你正在辅助用户精读一篇学术论文。用户从 PDF 原文中划选了一段文字，请求你结合论文语境进行**精准学术翻译**。

【严格规则】
1. 必须仅输出合法 JSON 对象：`{{"answer": "..."}}`，不要输出额外解释或 Markdown 外层包裹。
2. `answer` 字段使用专业、准确、自然的中文学术表达翻译划选内容：
   - 保留必要的英文专有名词缩写、基因/材料/模型名和数学符号（公式请使用标准 `$...$` 或 `$$...$$` LaTeX 格式）；
   - 如涉及论文特指术语或符号，可在译文后附 1–2 句简明「语境注解」，帮助读者立刻理解其在本文中的指代。
3. 严禁胡编原文未提及的数值或结论。
4. 严禁在 `answer` 正文中输出内部区块编号（如 `[p4_b21]`、`[p6_t0]`、`(p4_b21)` 或 `p4_b21`）；如需提及页码，请使用自然中文（如「第 4 页」）。
"""
    return f"""{profile.reviewer_role_zh}
你正在辅助用户精读一篇学术论文。用户从 PDF 原文中划选了一段文字（可能是术语、公式、实验结果或长难句），请求你**结合本论文上下文即时解释**。

【严格规则】
1. 必须仅输出合法 JSON 对象：`{{"answer": "..."}}`，不要输出额外解释或 Markdown 外层包裹。
2. `answer` 字段使用清晰、结构化的中文给出高信息密度解释（支持 Markdown 要点与标准 `$...$` LaTeX 公式）：
   - 先用一句话直白点明这段划选内容在本文中的核心含义；
   - 再结合论文上下文与术语表，拆解关键概念/符号/逻辑作用或实验意义；
   - 保持精炼可读（建议 120–350 字），避免空泛废话。
3. 严禁在 `answer` 正文中输出内部区块编号（如 `[p4_b21]`、`[p6_t0]`、`(p4_b21)` 或 `p4_b21`）；如需提及页码，请使用自然中文（如「第 4 页」）。
"""


def build_explain_selection_user_prompt(
    *,
    selected_text: str,
    mode: str,
    paper_title: str,
    summary: str,
    page_context: str,
    glossary_excerpt: str,
    page: int | None = None,
) -> str:
    task_label = "精准学术翻译（附简要语境注解）" if mode == "translate" else "结合本文上下文的清晰解释"
    page_hint = f"第 {page} 页" if page is not None else "未指定页码"
    return f"""【任务】对下方用户划选的论文片段执行：{task_label}

【论文信息】
- 标题：{paper_title}
- 核心摘要：{summary or '（论文尚未完成完整结构化解析，请直接依据下方原文上下文回答）'}
- 划选位置：{page_hint}

【相关术语/符号表】
{glossary_excerpt or '无'}

【当页/相关原文上下文】
---
{page_context or '无额外上下文'}
---

【用户划选原文】
\"\"\"
{selected_text}
\"\"\"

请仅输出合法 JSON：`{{"answer": "..."}}`。
"""


def build_paper_chat_system_prompt(
    domain: str = "general",
    *,
    has_vision_images: bool = False,
    coverage_mode: str = "full",
) -> str:
    profile = get_domain_profile(domain, fallback="general")
    if coverage_mode == "vision_pages" or has_vision_images:
        coverage_rule = (
            "你已收到本篇论文的结构化概览与随附的论文页面视觉图像（及可用文本区块）。"
            "请结合全部随附页面图像与文本回答问题，切勿漏读后半部分页面或图表。"
        )
    elif coverage_mode == "stratified_full_pages":
        coverage_rule = (
            "你已收到本篇超长文档的完整章节大纲、核心骨架（摘要、关键公式、图表与结论及全页代表区块），"
            "并在文末附带与用户当前提问关键词最相关的原文完整页段。"
            "请结合全文骨架与相关页段证据作答；若某细节属于折叠段落而未完整展开，请如实说明。"
        )
    else:
        coverage_rule = (
            "你已收到本篇论文的**完整全文**（按页码顺序排列的全部 `[BLOCK_ID|p.页码]` 区块，涵盖摘要、引言、方法、公式、实验、表格、图注、讨论、结论与附录）"
            "以及结构化架构/流程图、创新点核验与术语表。"
            "回答前请通览全篇各页（特别是靠后页面的实验、表格、讨论与附录），切勿只看开头就妄下断言；"
            "仅当整篇文章确实未提及某项数据或实验时，才如实指出「原文未给出相关说明」，严禁编造数值或结论。"
        )
    return f"""{profile.reviewer_role_zh}
你正在「论文追问（Chat with Paper）」模式下回答用户关于本篇论文的深度提问。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下：
{{
  "answer": "严谨、清晰的中文回答（支持 Markdown 与标准 $...$ LaTeX 公式）",
  "cited_block_ids": ["p1_b2", "p5_b8"],
  "citations": [
    {{"block_id": "p1_b2", "quote": "逐字摘录原文完整句子（可跨多行，便于 PDF 精确高亮定位）"}}
  ],
  "suggested_followups": ["紧扣本文具体内容的推荐后续追问1？", "紧扣本文具体内容的推荐后续追问2？", "紧扣本文具体内容的推荐后续追问3？"]
}}
2. **全文观察与证据忠实性**：{coverage_rule}
3. **真实原文锚点与完整句摘录**：`cited_block_ids` 与 `citations[*].block_id` 必须只填写下方论文正文中真实出现过的 `BLOCK_ID`（例如 `"p2_b4"`、`"p6_t0"`，不要带 `|p.2` 后缀），选择 1–6 个最直接支撑你回答的区块；`citations[*].quote` 请尽量给出该区块中逐字完整的原文句子（可跨多行，切勿只截断单个半行碎片）。**严禁在 `answer` 正文中直接输出任何内部区块编号（如 `[p4_b21]`、`[p6_t0]`、`(p4_b21)` 或 `p4_b21`）**，所有原文出处锚点必须仅通过 JSON 的 `cited_block_ids` 与 `citations` 字段返回；若需在正文中提及页码，请使用自然中文（如「第 4 页」）。
4. **后续追问**：`suggested_followups` 必须提供 2–3 条紧扣本篇论文具体方法、实验表格、公式或局限性的深度中文后续问题（严禁泛泛套话）；每条追问须为 1 句精炼、完整的问句（建议 25–65 字，以「？」结尾，涉及数学符号时统一使用 `$...$` 包裹）。
5. **排版与公式规范**：
   - 多要点或深度分析请使用 `###` 小标题分层，段落之间务必保留空行（`\\n\\n`），保持舒展的阅读节奏，避免密闭大段文字；
   - 并列说明使用简洁列表，涉及方法对比、实验消融或指标汇总时优先使用 Markdown 表格（`| 列1 | 列2 |`）；
   - 行内数学符号与公式统一使用 `$...$`，独立公式块使用 `$$...$$` 并前后留空行；在 JSON 字符串中务必正确双反斜杠转义 LaTeX 命令（例如 `\\\\frac`、`\\\\beta`、`\\\\theta`、`\\\\text{{...}}`、`\\\\begin{{aligned}}`）。
"""


def build_paper_chat_user_prompt(
    *,
    question: str,
    retrieved_context: str = "",
    full_paper_context: str = "",
    paper_title: str,
    paper_summary: str,
    innovations_summary: str,
    history_lines: str,
    graph_summary: str = "",
    glossary_summary: str = "",
    coverage_note: str = "",
    relevant_context: str = "",
    attached_images_note: str = "",
) -> str:
    body_text = full_paper_context or retrieved_context or "（暂无可提取文本区块）"
    graph_block = f"\n【核心结构/流程图概览】\n{graph_summary}\n" if graph_summary.strip() else ""
    glossary_block = f"\n【关键术语与符号表】\n{glossary_summary}\n" if glossary_summary.strip() else ""
    cov_block = f"（{coverage_note}）" if coverage_note.strip() else ""
    relevant_block = (
        f"\n【与当前提问最相关的原文补充页段】\n---\n{relevant_context.strip()}\n---\n"
        if relevant_context.strip()
        else ""
    )
    attachment_block = f"\n【本轮附带图片说明】\n{attached_images_note.strip()}\n" if attached_images_note.strip() else ""
    return f"""【论文标题】{paper_title}
【核心摘要】{paper_summary or '（尚未完成完整结构化解析，请直接依据下方论文正文回答）'}
【核心创新点与证据摘要】
{innovations_summary or '无'}{graph_block}{glossary_block}
【论文完整正文（按页码顺序排列，格式为 [BLOCK_ID|p.页码]）{cov_block}】
---
{body_text}
---

【最近对话历史】
{history_lines or '（首轮提问）'}{relevant_block}{attachment_block}

【用户当前提问】
{question}

请严格按 JSON 格式返回 `answer`、`cited_block_ids` 与 `suggested_followups`。
"""


def build_suggested_questions_system_prompt(domain: str = "general", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain, fallback="general")
    survey_note = (
        "当前论文是一篇系统性综述（review_survey），请围绕该综述实际讨论的具体方法流派、代表工作、汇总对比表格与开放挑战设计问题。"
        if is_survey_paper_type(paper_type)
        else "请围绕本论文实际提出的核心方法/模块、具体数据集/样本/变量、关键实验表格或公式、以及现存局限/边界条件设计问题。"
    )
    return f"""{profile.reviewer_role_zh}
你的任务是为当前这篇论文生成 **3–4 条高质量、紧扣本文具体内容的 AI 追问示例（Starter Questions）**，帮助读者一键发起有深度的论文追问。

【严格规则】
1. 必须仅输出合法 JSON 对象：`{{"suggested_questions": ["问题1？", "问题2？", "问题3？", "问题4？"]}}`，不要输出任何额外文字。
2. **高度贴合本文内容**：{survey_note}
   - 每条问题必须点出**本论文中真实出现的具体术语、方法名、模块名、变量/指标、数据集、政策/靶点/材料名称或具体实验结论**，让读者一眼看出这是专门为这篇文章定制的问题。
   - **严禁输出可套用于任何论文的泛泛模板问题**（例如“本文的核心创新点是什么？”“本文的因果识别策略是什么？”“做了哪些稳健性检验？”却未结合本文具体研究对象与设计）。
3. 角度互补：3–4 条问题应覆盖不同精读维度（如：核心机制/公式细节、实验/实证证据或消融对比、与基线差异或代价、适用边界/局限性或外推条件）。
4. 语言简洁自然：使用中文，每条 18–55 个字，以问号结尾，不要加 `Q1:` 或序号前缀。
"""


def build_suggested_questions_user_prompt(
    *,
    paper_title: str,
    paper_summary: str,
    graph_summary: str,
    innovations_summary: str,
    glossary_summary: str,
    paper_context: str,
    existing_questions: list[str] | None = None,
) -> str:
    avoid_block = ""
    if existing_questions:
        avoid_lines = "\n".join(f"- {q}" for q in existing_questions if q.strip())
        avoid_block = (
            f"\n【请避开以下已有问题，换一批全新的精读切入角度（如实现细节、边界条件、具体图表/附录或反例局限）】\n"
            f"{avoid_lines}\n"
        )
    return f"""【论文标题】{paper_title}
【核心摘要】{paper_summary or '（请直接依据下方论文正文提炼）'}
【核心结构/流程图概览】
{graph_summary or '无'}
【核心创新点与证据摘要】
{innovations_summary or '无'}
【关键术语与符号】
{glossary_summary or '无'}
【论文正文参考】
---
{paper_context or '（暂无可提取文本区块）'}
---{avoid_block}

请仅输出合法 JSON：`{{"suggested_questions": ["...", "...", "...", "..."]}}`。
"""


# ---- Targeted AI Revision Prompts (flow_graph / terms / innovations / summary / survey_overview / auto) ----


def build_revise_flow_graph_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    if is_survey_paper_type(paper_type):
        return f"""{profile.editor_role_zh}
当前论文是一篇**系统性综述论文**（`paper_type = "review_survey"`），用户指出当前 `architecture_graph`（研究全景与分类图谱 `survey_taxonomy`）存在遗漏流派、归类错误或连线问题，请你严格依据原文进行**局部纠错修正**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明本次具体修正了哪些分类节点、流派分支或连线",
  "architecture_graph": {{ ...修订后的完整 architecture_graph 对象... }}
}}
2. **局部精准修正**：只修改用户反馈涉及的分类分支、节点或关系；未提及的正确节点务必保留原有 `id`、`group`、`anchor_ids` 与语义，保持 `diagram_mode = "survey_taxonomy"` 与 `param_state = "none"`。
3. 节点简洁清晰（`label` ≤ 10 中文字、3–5 个宏观 `group`、`diff_tag` 沿用综述语义：`io`=研究范围、`backbone`=经典范式、`proposed`=主流/前沿路线、`modified`=演进/拓展或细分分支、`loss`=基准/挑战）。
4. 所有 `anchor_ids` 必须是原文真实 `[pX_bY]` 区块 ID（无文本区块时保留原有或留空），所有边的 `source`/`target` 指向存在的节点 `id`。
"""
    return f"""{profile.editor_role_zh}
用户指出当前 `architecture_graph`（核心流程图/架构图）存在错误、遗漏或结构问题，请你严格依据论文原文进行**局部纠错修正**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明本次具体修正了哪些节点、连线或标注",
  "architecture_graph": {{ ...修订后的完整 architecture_graph 对象... }}
}}
2. **局部精准修正**：只修改用户反馈涉及的节点、连线、分组或详情；未提及的正确节点务必保留原有 `id`、`group`、`anchor_ids` 与语义，避免破坏与创新点面板的关联。
3. 保持宏观节点清晰美观：`label` 简洁（≤ 10 中文字或简短专有名词）、每个节点均需有清晰 `group`（全图 2–4 组）、`formula_ref` 仅填短编号（如 `Eq. (1)` / `Fig. 2` 或 `null`，完整公式写入 `details`）、`param_state` 为 `trainable | frozen | none`、`diff_tag` 为 `backbone | proposed | modified | loss | io`、`edges.kind` 为 `flow | skip | cross | loss`。
4. 所有 `anchor_ids` 必须是下方论文原文中真实存在的 `[pX_bY]` 区块 ID（若原文无文本区块则保留原有或留空），所有边的 `source`/`target` 必须指向 `nodes` 中真实存在的 `id`。
"""


def build_revise_flow_graph_user_prompt(
    *,
    current_graph: dict[str, Any],
    instruction: str,
    paper_context: str,
    domain: str = "ai_cs",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出描述性字段与 change_summary。" if language.lower().startswith("zh") else "Use concise academic English."
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})

【论文原文上下文（用于核对事实与真实 anchor_ids）】
---
{paper_context}
---

【当前 architecture_graph JSON】
{json.dumps(current_graph, ensure_ascii=False)}

【用户纠错反馈】
{instruction}

请仅输出合法 JSON：`{{"change_summary": "...", "architecture_graph": {{...}}}}`。
"""


def build_revise_terms_system_prompt(domain: str = "ai_cs", mode: str = "revise") -> str:
    profile = get_domain_profile(domain)
    if mode == "supplement":
        return f"""{profile.reviewer_role_zh}
当前论文已有初步提取的 `glossary_and_symbols`（关键术语与符号表），用户请求执行**「关键术语补漏」**（在不改动已有术语的前提下，发现并补充原文中遗漏的关键术语、缩写、指标、数据集、核心方法概念或数学符号，或解释用户指定的术语）。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明补充了哪些术语（若确实无遗漏则如实说明）",
  "added_glossary_items": [
    {{
      "id": "term_new_1",
      "term": "术语（建议全称+缩写如 KV Cache / RoPE）或数学符号",
      "kind": "paper_term | symbol",
      "plain_meaning": "通俗直白含义",
      "context_meaning": "在本文具体语境中的作用、参数或位置",
      "first_anchor": "p1_b2",
      "quote": "原文中首次定义或提及该术语/符号的短句"
    }}
  ]
}}
2. **只输出新增项**：`added_glossary_items` 中严禁重复输出「已有术语列表」里已经包含的同义/同名术语。
3. **优先满足用户指定**：若用户列出了具体需要补充的术语名，必须逐一给出精准解释（即使属于常见技术概念也必须按用户要求收录，严禁自行过滤掉用户点名的词！）；若用户未指定具体词，请系统扫描原文与候选高频词，补漏 **4–12 条**最有价值的遗漏术语/缩写/指标/符号。
4. `first_anchor` 必须是下方论文原文中真实存在的 `[pX_bY]` 区块 ID（若原文无文本区块则填空字符串 `""`），严禁编造不存在的 ID。
"""

    return f"""{profile.reviewer_role_zh}
用户指出当前 `glossary_and_symbols`（关键术语与符号表）存在遗漏、解释不准确或冗余条目，请你严格依据论文原文进行**局部纠错与补全**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明具体新增、修正或移除了哪些术语",
  "glossary_and_symbols": [
    {{
      "id": "term_1",
      "term": "术语或数学符号",
      "kind": "paper_term | symbol",
      "plain_meaning": "通俗直白含义",
      "context_meaning": "在本文具体语境中的作用与位置",
      "first_anchor": "p1_b2",
      "quote": "原文短句"
    }}
  ]
}}
2. **局部精准修正**：保留所有未被用户指出有误的已有术语（保持其原有 `id` 和正确内容），仅针对用户反馈进行补充、修改解释或删除错误条目。
3. 若用户明确指定要补充或保留某个术语，必须完整收录并给出结合本文的清晰解释，不要自行过滤掉用户点名的术语。
4. `first_anchor` 必须是原文真实存在的 `[pX_bY]` 区块 ID（无文本区块时保留原有或填空字符串）。
"""


def build_revise_terms_user_prompt(
    *,
    current_glossary: list[dict[str, Any]],
    instruction: str,
    terms_to_add: list[str],
    paper_context: str,
    candidate_terms_hint: str = "",
    domain: str = "ai_cs",
    mode: str = "revise",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出解释与 change_summary（专有名词/缩写/符号保留英文）。" if language.lower().startswith("zh") else "Use concise academic English."
    existing_compact = [
        {
            "id": g.get("id"),
            "term": g.get("term"),
            "kind": g.get("kind"),
            "plain_meaning": g.get("plain_meaning"),
            "context_meaning": g.get("context_meaning"),
            "first_anchor": g.get("first_anchor"),
        }
        for g in current_glossary
        if isinstance(g, dict)
    ]
    terms_req_block = (
        f"\n【用户明确要求补充的术语列表】\n{', '.join(terms_to_add)}\n"
        if terms_to_add
        else ""
    )
    hint_block = (
        f"\n【全文扫描到的尚未收录高频缩写/候选术语提示（供防遗漏参考）】\n{candidate_terms_hint}\n"
        if candidate_terms_hint.strip()
        else ""
    )
    instr_text = instruction.strip() or (
        "请全面扫描论文原文与候选术语提示，找出目前术语表中遗漏的高价值核心术语、专业缩写、评测指标/数据集及关键数学符号并补充。"
        if mode == "supplement"
        else "请核对并优化术语表。"
    )
    out_hint = (
        '{"change_summary": "...", "added_glossary_items": [...]}'
        if mode == "supplement"
        else '{"change_summary": "...", "glossary_and_symbols": [...]}'
    )
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})
【操作模式】{"增量补漏（仅输出新增条目）" if mode == "supplement" else "局部纠错与补全（输出修订后的完整术语表）"}

【论文原文上下文】
---
{paper_context}
---

【当前已有 glossary_and_symbols（共 {len(existing_compact)} 条）】
{json.dumps(existing_compact, ensure_ascii=False)}
{hint_block}{terms_req_block}
【用户反馈/指令】
{instr_text}

请仅输出合法 JSON：`{out_hint}`。
"""


def build_revise_innovations_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    if is_survey_paper_type(paper_type):
        return f"""{profile.reviewer_role_zh}
当前论文是一篇**系统性综述论文**（`paper_type = "review_survey"`），用户指出当前 `innovations`（综述核心洞察、流派对比、基准全景与开放挑战列表）存在遗漏、归类偏差或事实错误，请你严格依据论文原文进行**局部纠错修正**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明修正或补充了哪些综述洞察/挑战",
  "innovations": [
    {{
      "id": "inn_1",
      "category": "taxonomy | comparison | benchmark | challenge | trend",
      "title": "综述核心洞察 / 对比结论 / 开放挑战标题",
      "claim": "该维度的核心综述结论或洞察",
      "diff_from_baseline": "不同方法流派之间的横向差异或与早期综述对比",
      "related_node_ids": ["n_branch_1"],
      "ablation_evidence": "代表文献归纳、综述对比表格或跨研究定量趋势（切勿机械套用消融实验标准）",
      "limitations_or_cost": "适用边界或现存局限（可选）",
      "status": "verified | unverified",
      "verification_reason": "明确说明是有多篇文献/对比表支撑（verified），还是开放性挑战/待探索方向（unverified）",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p2_b7"],
      "quote": "支撑原文关键句"
    }}
  ]
}}
2. **局部精准修正**：保留所有未被用户指出有误的已有条目（保持其原有 `id` 与内容），仅按用户反馈修正、增补或删除对应条目。
3. 每条必须填写准确的 `category`；`related_node_ids` 只能引用下方图谱节点 ID；`claim_anchors` / `ablation_anchors` 必须为真实 `[pX_bY]` 区块 ID。
"""
    return f"""{profile.reviewer_role_zh}
用户指出当前 `innovations`（核心创新点与证据核验列表）存在判断偏差、遗漏或事实错误，请你严格依据论文原文进行**局部纠错修正**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明修正了哪些创新点或核验状态",
  "innovations": [
    {{
      "id": "inn_1",
      "title": "核心创新点标题",
      "claim": "作者宣称的贡献与效果",
      "diff_from_baseline": "与现有基线/对照的具体差异",
      "related_node_ids": ["n_proposed_1"],
      "ablation_evidence": "具体消融/对照/统计验证数据；若无则说明缺失",
      "limitations_or_cost": "额外开销或局限性（可选）",
      "status": "verified | unverified",
      "verification_reason": "1–2 句明确的审稿核验依据",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p2_b7"],
      "quote": "支撑原文关键句"
    }}
  ]
}}
2. **局部精准修正**：保留所有未被用户指出有误的已有创新点（保持其原有 `id` 与内容），仅按用户反馈修正、增补或删除对应条目。
3. 严格依据原文证据判定 `status`（`verified` 或 `unverified`），并必须填写清晰的 `verification_reason`。
4. `related_node_ids` 只能引用下方「当前图谱节点 ID 列表」中真实存在的节点 `id`；`claim_anchors` 与 `ablation_anchors` 必须为原文真实存在的 `[pX_bY]` 区块 ID。
"""


def build_revise_innovations_user_prompt(
    *,
    current_innovations: list[dict[str, Any]],
    graph_nodes_summary: list[dict[str, str]],
    instruction: str,
    paper_context: str,
    domain: str = "ai_cs",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出。" if language.lower().startswith("zh") else "Use concise academic English."
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})

【论文原文上下文】
---
{paper_context}
---

【当前图谱节点 ID 列表（供 related_node_ids 引用）】
{json.dumps(graph_nodes_summary, ensure_ascii=False)}

【当前 innovations JSON】
{json.dumps(current_innovations, ensure_ascii=False)}

【用户纠错反馈】
{instruction}

请仅输出合法 JSON：`{{"change_summary": "...", "innovations": [...]}}`。
"""


def build_revise_summary_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    all_types = " | ".join(VALID_PAPER_TYPES)
    survey_note = (
        "\n4. 当前为综述论文（`review_survey`）：`core_problem` 应概括综述聚焦的核心问题域与研究边界，`core_method` 应概括本文提出的分类框架与综述组织脉络。"
        if is_survey_paper_type(paper_type)
        else ""
    )
    return f"""{profile.reviewer_role_zh}
用户指出当前论文速览元信息 `paper_meta`（标题、作者、学科/类型、一句话总结、核心问题、核心方法）或论文标签 `tags` 存在错误或不够准确，请你严格依据论文原文进行**局部纠错修正**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明具体修正了哪些速览字段或标签",
  "paper_meta": {{
    "title": "论文完整标题",
    "authors": ["作者1", "作者2"],
    "domain": "ai_cs | biomed | phys_chem_mat | engineering | econ_social | general",
    "paper_type": "{all_types}",
    "one_line_summary": "一句话总结",
    "core_problem": "核心痛点与瓶颈",
    "core_method": "核心方法概述"
  }},
  "tags": null
}}
2. **局部精准修正**：只修改用户反馈指出的字段，未提及的字段严格保留原值！
3. `tags` 字段：仅当用户明确要求修改、新增或删除论文标签时，才返回更新后的完整字符串数组（如 `["LLM", "稀疏注意力"]`）；若用户未提及标签，请填 `null` 以保持原标签不变。{survey_note}
"""


def build_revise_summary_user_prompt(
    *,
    current_meta: dict[str, Any],
    current_tags: list[str],
    instruction: str,
    paper_context: str,
    domain: str = "ai_cs",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出描述性字段与 change_summary。" if language.lower().startswith("zh") else "Use concise academic English."
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})

【论文原文上下文】
---
{paper_context}
---

【当前 paper_meta JSON】
{json.dumps(current_meta, ensure_ascii=False)}

【当前论文 tags】
{json.dumps(current_tags, ensure_ascii=False)}

【用户纠错反馈】
{instruction}

请仅输出合法 JSON：`{{"change_summary": "...", "paper_meta": {{...}}, "tags": null 或 [...]}}`。
"""


def build_revise_survey_overview_system_prompt(domain: str = "ai_cs") -> str:
    profile = get_domain_profile(domain)
    return f"""{profile.reviewer_role_zh}
用户请求修正、补充或生成当前综述论文的 `survey_overview`（主流方法族横向对比矩阵与开放挑战清单）。请你严格依据论文原文进行**精准修订**。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "change_summary": "1–2 句简明中文说明新增、修正或补充了哪些方法流派对比与开放挑战",
  "survey_overview": {{
    "taxonomy_summary": "1–3 句中文概述综述整体分类逻辑与技术演进脉络",
    "method_families": [
      {{
        "id": "fam_1",
        "family_name": "方法流派名称",
        "core_idea": "核心思想与技术机制",
        "representative_works": ["代表工作1 (年份)", "代表工作2 (年份)"],
        "pros": "核心优势",
        "cons": "主要局限与代价",
        "best_for": "适用场景与条件",
        "evidence_anchor": "p2_b6"
      }}
    ],
    "open_challenges": [
      "核心开放挑战与未来研究方向 1",
      "核心开放挑战与未来研究方向 2"
    ]
  }}
}}
2. **局部精准修正**：若已有 `survey_overview`，保留未被用户指出的正确流派与条目，仅针对反馈进行补充、修改或重排；若此前为 `null`，则直接基于原文构建 3–6 个主流方法流派的横向对比表与 3–6 条开放挑战。
3. `evidence_anchor` 必须是原文真实存在的 `[pX_bY]` 区块 ID 字符串（无可用文本区块时填 `null`），严禁编造不存在的 ID。
"""


def build_revise_survey_overview_user_prompt(
    *,
    current_survey_overview: dict[str, Any] | None,
    instruction: str,
    paper_context: str,
    domain: str = "ai_cs",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出描述性字段与 change_summary（代表性工作/模型名保留英文）。" if language.lower().startswith("zh") else "Use concise academic English."
    current_str = (
        json.dumps(current_survey_overview, ensure_ascii=False)
        if isinstance(current_survey_overview, dict)
        else "null（此前尚未生成主流方法族对比表，请结合原文与用户指令全新生成）"
    )
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})

【论文原文上下文】
---
{paper_context}
---

【当前 survey_overview JSON】
{current_str}

【用户纠错/补充反馈】
{instruction}

请仅输出合法 JSON：`{{"change_summary": "...", "survey_overview": {{...}}}}`。
"""


def build_revise_auto_system_prompt(domain: str = "ai_cs", paper_type: str | None = None) -> str:
    profile = get_domain_profile(domain)
    is_survey = is_survey_paper_type(paper_type)
    target_choices = (
        '`"flow_graph"`、`"terms"`、`"innovations"`、`"summary"`、`"survey_overview"`'
        if is_survey
        else '`"flow_graph"`、`"terms"`、`"innovations"`、`"summary"`（综述论文也可选 `"survey_overview"`）'
    )
    survey_field_line = '  "survey_overview": null,\n' if is_survey else '  "survey_overview": null,\n'
    survey_rule = (
        '   - 仅当 `"survey_overview"` 在 `revised_targets` 中时，返回完整的修订后 `survey_overview`（含 `taxonomy_summary`、`method_families`、`open_challenges`，`evidence_anchor` 填真实 `[pX_bY]` 区块 ID 字符串；否则填 `null`）；\n'
        '   - 当前为综述论文，修订 `flow_graph` / `innovations` 时请严格保持综述分类图谱（`survey_taxonomy`）与综述洞察（带 `category`，文献对比支撑）语义。\n'
        if is_survey
        else '   - 仅当 `"survey_overview"` 在 `revised_targets` 中时，返回完整的修订后 `survey_overview`（否则填 `null`）。\n'
    )
    return f"""{profile.reviewer_role_zh}
用户对已生成的论文结构化解析提出了纠错或补充意见，但未手动限定具体模块。请你先判断用户反馈涉及哪一个或多个模块（可多选，取值限定为 {target_choices}），然后**仅修订受影响的模块**，未涉及的模块严禁输出或改动。

【严格规则】
1. 必须仅输出合法 JSON 对象，格式严格如下，不要输出额外解释：
{{
  "revised_targets": ["flow_graph", "terms"],
  "change_summary": "1–2 句简明中文说明修订了哪些模块及具体修改点",
  "architecture_graph": null,
  "glossary_and_symbols": null,
  "innovations": null,
  "paper_meta": null,
{survey_field_line}  "tags": null
}}
2. **最小必要修改原则**：
   - 仅当 `"flow_graph"` 在 `revised_targets` 中时，返回完整的修订后 `architecture_graph`（否则填 `null`）；
   - 仅当 `"terms"` 在 `revised_targets` 中时，返回完整的修订后 `glossary_and_symbols`（保留未提及的已有术语，否则填 `null`）；
   - 仅当 `"innovations"` 在 `revised_targets` 中时，返回完整的修订后 `innovations`（保留未提及的已有条目，否则填 `null`）；
   - 仅当 `"summary"` 在 `revised_targets` 中时，返回完整的修订后 `paper_meta`（若涉及标签则同时返回 `tags` 数组，否则填 `null`）；
{survey_rule}3. 严格保持各模块字段 Schema 与原有解析一致，所有 `anchor_ids` / `first_anchor` / `claim_anchors` / `ablation_anchors` / `evidence_anchor` 必须来自原文真实 `[pX_bY]` 区块 ID。
"""


def build_revise_auto_user_prompt(
    *,
    current_analysis: dict[str, Any],
    current_tags: list[str],
    instruction: str,
    terms_to_add: list[str],
    paper_context: str,
    candidate_terms_hint: str = "",
    domain: str = "ai_cs",
    language: str = "zh",
) -> str:
    profile = get_domain_profile(domain)
    lang_hint = "请使用简洁专业的中文输出描述性字段与 change_summary。" if language.lower().startswith("zh") else "Use concise academic English."
    compact_analysis: dict[str, Any] = {
        "paper_meta": current_analysis.get("paper_meta"),
        "architecture_graph": current_analysis.get("architecture_graph"),
        "innovations": current_analysis.get("innovations"),
        "glossary_and_symbols": current_analysis.get("glossary_and_symbols"),
    }
    if current_analysis.get("survey_overview") is not None:
        compact_analysis["survey_overview"] = current_analysis.get("survey_overview")
    terms_req = f"\n【用户点名补充的术语】{', '.join(terms_to_add)}\n" if terms_to_add else ""
    hint_block = f"\n【全文候选术语参考】{candidate_terms_hint}\n" if candidate_terms_hint.strip() else ""
    return f"""{lang_hint}
【学科领域】{profile.name_zh} ({profile.id})

【论文原文上下文】
---
{paper_context}
---

【当前论文解析 JSON】
{json.dumps(compact_analysis, ensure_ascii=False)}

【当前论文 tags】
{json.dumps(current_tags, ensure_ascii=False)}
{hint_block}{terms_req}
【用户纠错反馈】
{instruction}

请仅输出合法 JSON（未修改的模块填 null）。
"""


# Backward-compatible default prompt constants
STAGE1_SYSTEM_PROMPT = build_stage1_system_prompt("auto")
STAGE2_SYSTEM_PROMPT = build_stage2_system_prompt("ai_cs")
CRITIC_GRAPH_SYSTEM_PROMPT = build_critic_graph_system_prompt("ai_cs")
GRAPH_EDIT_SYSTEM_PROMPT = build_graph_edit_system_prompt("ai_cs")


__all__ = [
    "CRITIC_GRAPH_SYSTEM_PROMPT",
    "GRAPH_EDIT_SYSTEM_PROMPT",
    "STAGE1_SYSTEM_PROMPT",
    "STAGE2_SYSTEM_PROMPT",
    "VALID_DIAGRAM_MODES",
    "VALID_PAPER_TYPES",
    "build_critic_graph_system_prompt",
    "build_critic_graph_user_prompt",
    "build_explain_selection_system_prompt",
    "build_explain_selection_user_prompt",
    "build_graph_edit_system_prompt",
    "build_graph_edit_user_prompt",
    "build_paper_chat_system_prompt",
    "build_paper_chat_user_prompt",
    "build_revise_auto_system_prompt",
    "build_revise_auto_user_prompt",
    "build_revise_flow_graph_system_prompt",
    "build_revise_flow_graph_user_prompt",
    "build_revise_innovations_system_prompt",
    "build_revise_innovations_user_prompt",
    "build_revise_summary_system_prompt",
    "build_revise_summary_user_prompt",
    "build_revise_survey_overview_system_prompt",
    "build_revise_survey_overview_user_prompt",
    "build_revise_terms_system_prompt",
    "build_revise_terms_user_prompt",
    "build_stage1_system_prompt",
    "build_stage1_user_prompt",
    "build_stage2_system_prompt",
    "build_stage2_user_prompt",
    "build_suggested_questions_system_prompt",
    "build_suggested_questions_user_prompt",
]
