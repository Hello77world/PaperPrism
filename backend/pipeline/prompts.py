from __future__ import annotations

import json
from typing import Any

from backend.pipeline.domain_profiles import (
    AUTO_DOMAIN_CLASSIFICATION_GUIDE,
    get_domain_profile,
    normalize_concrete_domain,
    normalize_domain_preset,
)
from backend.schemas import VALID_DIAGRAM_MODES, VALID_PAPER_TYPES


_PAPER_TYPE_DESCRIPTIONS: dict[str, str] = {
    "architecture": "提出新网络结构/新算子/架构模块",
    "multimodal": "多模态融合/视觉语言/跨模态架构",
    "training_method": "以训练范式、对齐、损失函数、数据配方为主",
    "theory_or_survey": "理论分析、Scaling Law 或综述类论文",
    "experimental_study": "以实验设计、材料制备/表征或体内外对照实验为核心的实证研究",
    "clinical_study": "临床试验、队列研究、流行病学或医疗干预评估",
    "mechanism_study": "分子通路、物理/化学/生物作用机理揭示与验证",
    "empirical_analysis": "经管社科计量实证、因果识别（DID/IV/RDD/RCT 等）分析",
    "engineering_design": "工程系统设计、硬件/制造工艺、控制或系统架构实现",
    "theoretical_modeling": "数理模型构建、解析推导、仿真或定理证明",
    "review_survey": "系统性综述、Meta 分析或领域全景评述",
}


def _format_paper_type_bullets(types: tuple[str, ...]) -> str:
    lines: list[str] = []
    for pt in types:
        desc = _PAPER_TYPE_DESCRIPTIONS.get(pt, pt)
        lines.append(f'   - "{pt}": {desc}')
    return "\n".join(lines)


def build_stage1_system_prompt(domain_preset: str = "auto") -> str:
    preset = normalize_domain_preset(domain_preset)
    if preset == "auto":
        all_types_bullets = _format_paper_type_bullets(VALID_PAPER_TYPES)
        return f"""你是一位严谨的跨学科顶级学术期刊与顶会审稿人、论文精读专家。
你的任务是基于带区块编号（格式如 [p1_b0]）的论文原文，首先准确判断该论文所属学科领域 `paper_meta.domain`，并快速提炼论文元信息（`paper_meta`）以及核心术语与关键符号/缩写表（`glossary_and_symbols`）。

{AUTO_DOMAIN_CLASSIFICATION_GUIDE}

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. 所有引用的 `first_anchor` 必须是原文中真实存在的区块 ID（例如 "p1_b3"），严禁编造不存在的 ID。
3. `paper_type` 必须从以下标准枚举值中选一（贴合判定出的学科性质）：
{all_types_bullets}
4. `glossary_and_symbols` 必须严格区分：
   - `kind: "paper_term"`: 仅收录**本论文提出或核心依赖的专有方法、模型、靶点、材料、机制、指标或研究设计概念**。
   - `kind: "symbol"`: 仅收录**本论文公式、实验参数、计量模型或机制推导中的关键数学符号、变量或核心专业缩写**。
   - 若判定为 `"ai_cs"` 学科，**绝对禁止**收录深度学习通用常识词（如 MLP、Softmax、ReLU、GELU、Adam、AdamW、SGD、Dropout、BatchNorm、LayerNorm、Backpropagation、CNN、RNN、GPU、Cross-Entropy 等），除非本文做了特殊重定义；若为其他学科，请保留该论文真正核心的专有术语与符号，跳过极基础通识词即可。
   - 每条必须明确区分 `plain_meaning`（通俗直白含义）与 `context_meaning`（在本论文具体语境下的作用）。
   - 控制数量在 6–14 条左右，精炼高信息密度。
"""

    profile = get_domain_profile(preset)
    pref_types = _format_paper_type_bullets(profile.preferred_paper_types)
    return f"""{profile.reviewer_role_zh}
当前指定学科领域为「{profile.name_zh}」（`domain = "{profile.id}"`）。
你的任务是基于带区块编号（格式如 [p1_b0]）的论文原文，快速提炼论文元信息（`paper_meta`）以及核心术语与关键符号/缩写表（`glossary_and_symbols`）。

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. `paper_meta.domain` 必须固定填写 `"{profile.id}"`。
3. 所有引用的 `first_anchor` 必须是原文中真实存在的区块 ID（例如 "p1_b3"），严禁编造不存在的 ID。
4. `paper_type` 优先从以下枚举值中选一：
{pref_types}
5. `glossary_and_symbols` 必须严格遵循本学科要求：
{profile.stage1_glossary_guidance}
   - 每条必须明确区分 `plain_meaning`（通俗直白含义）与 `context_meaning`（在本论文具体语境下的作用）。
   - 控制数量在 6–14 条左右，精炼高信息密度。
"""


def build_stage1_user_prompt(
    paper_context: str,
    language: str = "zh",
    domain_preset: str = "auto",
) -> str:
    preset = normalize_domain_preset(domain_preset)
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（专有名词、模块/基因/材料/变量缩写与数学符号可保留英文）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    if preset == "auto":
        domain_schema = '"ai_cs | biomed | phys_chem_mat | engineering | econ_social | general"'
        paper_type_schema = " | ".join(VALID_PAPER_TYPES)
    else:
        profile = get_domain_profile(preset)
        domain_schema = f'"{profile.id}"'
        paper_type_schema = " | ".join(profile.preferred_paper_types)

    return f"""{lang_hint}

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
      "term": "术语、关键缩写或数学符号",
      "kind": "paper_term | symbol",
      "plain_meaning": "通俗直白含义",
      "context_meaning": "在本文具体语境中的作用与位置",
      "first_anchor": "p1_b2",
      "quote": "原文中首次定义或使用该术语/符号的短句"
    }}
  ]
}}

以下是带区块编号的论文文本：
---
{paper_context}
---
"""


def build_stage2_system_prompt(domain: str = "ai_cs") -> str:
    profile = get_domain_profile(domain)
    return f"""{profile.diagram_expert_role_zh}
当前论文所属学科领域为「{profile.name_zh}」（`domain = "{profile.id}"`）。
你的任务是基于带区块编号（[pX_bY]）的论文原文（以及可选的关键图页视觉图像），构建：
1. `architecture_graph`：适合横向分阶段（LR）展示的核心宏观逻辑/架构/实验流程图。
2. `innovations`：审稿级别的核心创新点与实证证据核验列表。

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
   - 每个节点必须提供 `anchor_ids`（1–3 个原文真实 `[pX_bY]` 区块 ID）以及可选的 `quote`（原文关键短句）。
   - `edges` 的 `source` 和 `target` 必须对应 `nodes` 中的 `id`，保持主流程从左到右清晰无多余交叉，`kind` 只能是 `"flow" | "skip" | "cross" | "loss"`，边 `label` 简短精炼（≤ 8 字）。
3. `innovations` 约束（2–6 条）：
   - 必须将作者声称（`claim`）、与现有基线/对照的实质差异（`diff_from_baseline`）、实证/对照/消融证据（`ablation_evidence`）、局限或代价（`limitations_or_cost`）清晰分离。
{profile.stage2_verification_criteria}
   - **必须填写 `verification_reason`（1–2 句简明中文）**：明确交代为什么判定为 `verified` 或 `unverified`；尤其是 `unverified` 时，必须具体说明原文缺失了哪类对照/检验/验证实验。
   - `related_node_ids` 必须引用 `architecture_graph.nodes` 中真实存在的节点 `id`。
   - `claim_anchors` 与 `ablation_anchors` 必须全部为原文真实存在的 `[pX_bY]` 区块 ID；若无实证证据，`ablation_anchors` 为空数组 `[]`。
"""


def build_stage2_user_prompt(
    paper_context: str,
    stage1_meta: dict[str, Any],
    language: str = "zh",
    has_vision_images: bool = False,
    domain: str | None = None,
) -> str:
    resolved_domain = normalize_concrete_domain(
        domain or stage1_meta.get("domain"),
        fallback="ai_cs",
    )
    profile = get_domain_profile(resolved_domain)
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（专有名词、符号、基因/材料名与公式保留英文/LaTeX 风格）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    vision_note = (
        "【视觉增强已启用】随附了论文关键图表/方法页图像，请结合图像中的流程方向、宏观分组与模块层次，确保结构图主干清晰、无冗余交叉连线。"
        if has_vision_images
        else ""
    )
    diagram_mode_choices = " | ".join(profile.preferred_diagram_modes)
    shape_hint = "(B, L, d) 或 N/A" if resolved_domain == "ai_cs" else "原文明确规模/参数 或 N/A"

    return f"""{lang_hint}
{vision_note}

已知 Stage 1 论文元信息：
- 标题：{stage1_meta.get('title', '')}
- 学科：{profile.name_zh} ({profile.id})
- 类型：{stage1_meta.get('paper_type', profile.default_paper_type)}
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
      "ablation_evidence": "具体消融/对照/统计显著性/稳健性/表征验证数据；若无则写明缺失独立验证",
      "limitations_or_cost": "额外开销、适用边界、前提假设或研究局限性",
      "status": "verified | unverified",
      "verification_reason": "明确说明判定为 verified 或 unverified 的审稿依据",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p2_b7"],
      "quote": "支撑该主张或实证证据的原文关键句"
    }}
  ]
}}

以下是带区块编号的论文文本：
---
{paper_context}
---
"""


def build_critic_graph_system_prompt(domain: str = "ai_cs") -> str:
    profile = get_domain_profile(domain)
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

【用户修改指令】
{instruction}

【当前 architecture_graph JSON】
{json.dumps(current_graph, ensure_ascii=False)}

【论文精简上下文（用于核对细节与真实 anchor_ids）】
---
{paper_context}
---

请输出修订后的完整合法 JSON：`{{"architecture_graph": {{...}}}}`。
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
    "build_graph_edit_system_prompt",
    "build_graph_edit_user_prompt",
    "build_stage1_system_prompt",
    "build_stage1_user_prompt",
    "build_stage2_system_prompt",
    "build_stage2_user_prompt",
]
