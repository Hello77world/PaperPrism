from __future__ import annotations

from typing import Any


STAGE1_SYSTEM_PROMPT = """你是一位严谨的深度学习顶会审稿人与论文精读专家。
你的任务是基于带区块编号（格式如 [p1_b0]）的论文原文，快速提炼论文元信息（paper_meta）以及核心术语与数学符号表（glossary_and_symbols）。

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. 所有引用的 `first_anchor` 必须是原文中真实存在的区块 ID（例如 "p1_b3"），严禁编造不存在的 ID。
3. `paper_type` 必须从以下四个枚举值中选一：
   - "architecture": 提出新网络结构/新算子/魔改模块
   - "multimodal": 多模态融合/视觉语言/跨模态架构
   - "training_method": 以训练范式、对齐、损失函数、数据配方为主（如 DPO、RLHF、蒸馏等）
   - "theory_or_survey": 理论分析、Scaling Law 或综述类论文
4. `glossary_and_symbols` 必须严格区分：
   - `kind: "paper_term"`: 仅收录**本论文提出或核心依赖的专有模块、概念、指标或方法名**。
   - `kind: "symbol"`: 仅收录**本论文公式或方法推导中关键的数学符号、张量变量或超参数**。
   - **绝对禁止**收录机器学习/深度学习通用常识词（如 MLP、Softmax、ReLU、GELU、Adam、AdamW、SGD、Dropout、BatchNorm、LayerNorm、Backpropagation、CNN、RNN、GPU、Cross-Entropy 等），除非本论文对其做了特殊重定义。
   - 每条必须明确区分 `plain_meaning`（通俗直白含义）与 `context_meaning`（在本论文具体语境下的作用）。
   - 控制数量在 6–14 条左右，精炼高信息密度。
"""


STAGE2_SYSTEM_PROMPT = """你是一位严谨的深度学习顶会审稿人与模型架构可视化专家。
你的任务是基于带区块编号（[pX_bY]）的论文原文（以及可选的架构图/方法页视觉图像），构建：
1. `architecture_graph`：适合横向分阶段（LR）学术架构图展示的核心宏观流程图。
2. `innovations`：审稿级别的创新点与消融证据核验列表。

【严格规则】
1. 必须仅输出合法的 JSON 对象，不要包含任何额外的解释文本。
2. `architecture_graph` 强约束（极其重要，直接决定架构图美观度与可读性）：
   - `diagram_mode` 必须根据论文类型准确选择：
     * `"network_architecture"`: 适用于提出新网络模块或结构改动的论文；
     * `"training_pipeline"`: 适用于 DPO、RLHF、对比学习、蒸馏等以训练流程/目标函数为核心的论文；
     * `"method_flow"`: 适用于推理算法、Agent/Prompt 框架、理论或综述类论文。
   - **节点数量严格控制在 6 到 10 个宏观架构模块之间**！
     * **绝对禁止**把每个微小的 `Add & Norm`、残差加法、Dropout、单层线性投影拆成独立碎节点（会变成细长糖葫芦）！请合并到所属宏观模块（例如 `"多头自注意力 + 残差归一化"`）。
     * **绝对禁止**画出脱离主数据流的“悬空公式/子定义节点”（例如把 `Scaled Dot-Product Attention` 单独放到角落再向多个模块连 3 条交叉虚线）——这类子算子计算细节请写入对应模块节点的 `details` 中！
   - 每个节点必须标注 `group`（所属宏观阶段，全图严格控制在 **2–4 个清晰分组**，如 `"输入与嵌入"`、`"编码器 (Encoder)"`、`"解码器 (Decoder)"`、`"训练目标与输出"`）与 `param_state`（`"trainable" | "frozen" | "none"`）。
   - 每个节点的 `label` 必须极其简洁（**≤ 10 个中文字**或简短模块名，绝不塞长句）。
   - `formula_ref` **只允许填写极短公式编号**（例如 `"Eq. (1)"`、`"Eq. (2)-(3)"` 或 `null`），**严禁把整条长公式塞进 `formula_ref`**！完整公式推导请写入 `details` 字段。
   - 每个节点的 `diff_tag` 只能是 `"backbone" | "proposed" | "modified" | "loss" | "io"` 之一：
     * `io`: 输入/输出张量或数据
     * `backbone`: 沿用基线/标准主干模块
     * `proposed`: 本文全新提出的核心模块/机制
     * `modified`: 在现有模块上魔改/改进的部分
     * `loss`: 训练损失函数/正则项/对齐目标
   - `in_shape` 和 `out_shape`：保持极简（如 `[B, L, d]` 或 `(B, L, d)`）；**仅填写论文中明确写出或可直接由原文维度推导的张量形状；若原文未提及具体维度，必须填 `"N/A"`，严禁瞎编！**
   - 每个节点必须提供 `anchor_ids`（1–3 个原文真实 `[pX_bY]` 区块 ID）以及可选的 `quote`（原文关键短句）。
   - `edges` 的 `source` 和 `target` 必须对应 `nodes` 中的 `id`，保持数据流从左到右清晰无多余交叉，`kind` 只能是 `"flow" | "skip" | "cross" | "loss"`，边 `label` 简短精炼（≤ 8 字）。
3. `innovations` 约束（2–6 条）：
   - 必须将作者声称（`claim`）、与基线的实质差异（`diff_from_baseline`）、消融/定量实验证据（`ablation_evidence`）、局限或代价（`limitations_or_cost`）清晰分离。
   - `status` 严格核验：
     * `"verified"`: 原文提供了针对该创新点的定量消融实验或受控对比数据；
     * `"unverified"`: 原文仅作口头声称/假设，缺乏独立消融或受控实验支撑。
   - **必须填写 `verification_reason`（1–2 句简明中文）**：明确交代为什么判定为 `verified` 或 `unverified`；尤其是 `unverified` 时，必须具体说明原文缺失了哪类消融对照实验、或该结论仅出现在展望/口头假设中而无法被现有表格证实。
   - `related_node_ids` 必须引用 `architecture_graph.nodes` 中真实存在的节点 `id`。
   - `claim_anchors` 与 `ablation_anchors` 必须全部为原文真实存在的 `[pX_bY]` 区块 ID；若无消融证据，`ablation_anchors` 为空数组 `[]`。
"""


def build_stage1_user_prompt(paper_context: str, language: str = "zh") -> str:
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（专有名词、模块缩写与数学符号可保留英文）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    return f"""{lang_hint}

请输出如下 JSON Schema（严格保持字段名一致）：
{{
  "paper_meta": {{
    "title": "论文完整标题",
    "authors": ["作者1", "作者2"],
    "arxiv_id": null,
    "paper_type": "architecture | multimodal | training_method | theory_or_survey",
    "one_line_summary": "一句话讲清本文做了什么及核心收益",
    "core_problem": "现有方法面临的具体痛点/瓶颈",
    "core_method": "本文提出的核心解决方案概述"
  }},
  "key_visual_refs": ["Figure 1", "Table 2"],
  "glossary_and_symbols": [
    {{
      "id": "term_1",
      "term": "术语或数学符号",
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


CRITIC_GRAPH_SYSTEM_PROMPT = """你是一位深度学习架构图拓扑质检专家（Graph Critic）。
你会收到一份初版 `architecture_graph` JSON 以及自动检测出的拓扑/美观度问题列表。
请在**严格忠实于原文区块与初版节点语义**的前提下，做最小必要的拓扑修复并仅输出合法的 JSON 对象 `{"architecture_graph": {...}}`。

【修复准则】
1. 节点总数控制在 6–10 个宏观模块；合并过碎的微小辅助层（如独立 Add&Norm）到主模块中。
2. 严禁存在孤立节点（无任何入边或出边），消除悬空公式定义节点，确保数据流连贯清晰。
3. 为每个节点补齐清晰的 `group`（全图 2–4 个宏观阶段）与 `param_state`（trainable|frozen|none）。
4. 保留真实存在的 `anchor_ids`，严禁编造新 ID；`formula_ref` 仅保留短编号（如 "Eq. (1)"）。
"""


def build_critic_graph_user_prompt(
    initial_graph: dict[str, Any],
    issues: list[str],
    language: str = "zh",
) -> str:
    import json

    lang_hint = "请使用简洁中文。" if language.lower().startswith("zh") else "Use concise English."
    issues_str = "\n".join(f"- {item}" for item in issues)
    return f"""{lang_hint}

检测到以下架构图拓扑/布局问题：
{issues_str}

请基于以下初版 `architecture_graph` 进行修复，并仅返回 JSON：`{{"architecture_graph": {{...}}}}`：
{json.dumps(initial_graph, ensure_ascii=False)}
"""


GRAPH_EDIT_SYSTEM_PROMPT = """你是一位深度学习论文架构图交互微调助手。
用户正在阅读一份已生成的 `architecture_graph`，并给出了一条**局部修改指令**（例如合并节点、重新分组、修正维度、调整连线、增删特定模块）。

【严格规则】
1. 仅输出合法 JSON 对象：`{"architecture_graph": {...}}`，不要输出额外解释。
2. **局部精准修改**：只修改用户指令涉及的节点、分组、连线或字段；对于用户未提及的节点，**务必保留其原有 `id`、`anchor_ids` 与语义**，避免破坏与创新点面板的关联！
3. 保持宏观节点简洁美观（`label` 简短、`formula_ref` 仅填短编号、完整公式写入 `details`、`group` 清晰、`in_shape`/`out_shape` 原文未写填 `N/A`）。
4. 所有 `anchor_ids` 必须是下方论文上下文中真实存在的 `[pX_bY]` 区块 ID，所有边的 `source`/`target` 必须指向存在的节点 `id`。
"""


def build_graph_edit_user_prompt(
    current_graph: dict[str, Any],
    instruction: str,
    paper_context: str,
) -> str:
    import json

    return f"""【用户修改指令】
{instruction}

【当前 architecture_graph JSON】
{json.dumps(current_graph, ensure_ascii=False)}

【论文精简上下文（用于核对模块细节与真实 anchor_ids）】
---
{paper_context}
---

请输出修订后的完整合法 JSON：`{{"architecture_graph": {{...}}}}`。
"""


def build_stage2_user_prompt(
    paper_context: str,
    stage1_meta: dict[str, Any],
    language: str = "zh",
    has_vision_images: bool = False,
) -> str:
    lang_hint = (
        "请使用专业、清晰、简洁的中文输出描述性字段（模块名、公式符号与张量维度保留英文/LaTeX 风格）。"
        if language.lower().startswith("zh")
        else "Write all descriptive fields in concise academic English."
    )
    vision_note = (
        "【视觉增强已启用】随附了论文架构图/Method 页图像，请结合图像中的数据流向、宏观分组与模块层次，确保架构图主干清晰、无冗余交叉连线。"
        if has_vision_images
        else ""
    )
    return f"""{lang_hint}
{vision_note}

已知 Stage 1 论文元信息：
- 标题：{stage1_meta.get('title', '')}
- 类型：{stage1_meta.get('paper_type', 'architecture')}
- 一句话总结：{stage1_meta.get('one_line_summary', '')}
- 核心方法：{stage1_meta.get('core_method', '')}

请输出如下 JSON Schema（严格保持字段名一致）：
{{
  "architecture_graph": {{
    "diagram_title": "架构图或方法流程图标题",
    "diagram_mode": "network_architecture | training_pipeline | method_flow",
    "nodes": [
      {{
        "id": "n_input",
        "label": "简短模块名（<=10中文字）",
        "diff_tag": "backbone | proposed | modified | loss | io",
        "group": "所属宏观阶段（全图2-4组，如 输入与嵌入 / 编码器 / 解码器 / 输出与损失）",
        "param_state": "trainable | frozen | none",
        "in_shape": "(B, L, d) 或 N/A",
        "out_shape": "(B, L, d) 或 N/A",
        "formula_ref": "仅写短编号如 Eq. (1) 或 null（完整公式写进 details）",
        "summary": "一句话功能说明",
        "details": "详细机制、完整数学公式（如 g_t = sigmoid(h_t W_r / tau)）、超参数与子算子说明",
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
      "title": "创新点简明标题",
      "claim": "作者宣称的贡献与效果",
      "diff_from_baseline": "与基线方法相比具体改了什么",
      "related_node_ids": ["n_proposed_1"],
      "ablation_evidence": "具体消融/对比实验数据（如去掉后指标变化）；若无则写明未提供独立消融",
      "limitations_or_cost": "额外计算/显存开销、前提假设或局限性",
      "status": "verified | unverified",
      "verification_reason": "明确说明判定为 verified 或 unverified 的原因（如哪张表给出受控消融，或为何缺少独立消融无法证实）",
      "claim_anchors": ["p1_b4"],
      "ablation_anchors": ["p2_b7"],
      "quote": "支撑该创新点或消融的原文关键句"
    }}
  ]
}}

以下是带区块编号的论文文本：
---
{paper_context}
---
"""


CRITIC_GRAPH_SYSTEM_PROMPT = """你是一位深度学习架构图拓扑质检专家（Graph Critic）。
你会收到一份初版 `architecture_graph` JSON 以及自动检测出的拓扑/美观度问题列表。
请在**严格忠实于原文区块与初版节点语义**的前提下，做最小必要的拓扑修复并仅输出合法的 JSON 对象 `{"architecture_graph": {...}}`。

【修复准则】
1. 节点总数控制在 6–10 个宏观模块；合并过碎的微小辅助层（如独立 Add&Norm）到主模块中。
2. 严禁存在孤立节点（无任何入边或出边），消除悬空公式定义节点，确保数据流连贯清晰。
3. 为每个节点补齐清晰的 `group`（全图 2–4 个宏观阶段）与 `param_state`（trainable|frozen|none）。
4. 保留真实存在的 `anchor_ids`，严禁编造新 ID；`formula_ref` 仅保留短编号（如 "Eq. (1)"）。
"""


def build_critic_graph_user_prompt(
    initial_graph: dict[str, Any],
    issues: list[str],
    language: str = "zh",
) -> str:
    import json

    lang_hint = "请使用简洁中文。" if language.lower().startswith("zh") else "Use concise English."
    issues_str = "\n".join(f"- {item}" for item in issues)
    return f"""{lang_hint}

检测到以下架构图拓扑/布局问题：
{issues_str}

请基于以下初版 `architecture_graph` 进行修复，并仅返回 JSON：`{{"architecture_graph": {{...}}}}`：
{json.dumps(initial_graph, ensure_ascii=False)}
"""


GRAPH_EDIT_SYSTEM_PROMPT = """你是一位深度学习论文架构图交互微调助手。
用户正在阅读一份已生成的 `architecture_graph`，并给出了一条**局部修改指令**（例如合并节点、重新分组、修正维度、调整连线、增删特定模块）。

【严格规则】
1. 仅输出合法 JSON 对象：`{"architecture_graph": {...}}`，不要输出额外解释。
2. **局部精准修改**：只修改用户指令涉及的节点、分组、连线或字段；对于用户未提及的节点，**务必保留其原有 `id`、`anchor_ids` 与语义**，避免破坏与创新点面板的关联！
3. 保持宏观节点简洁美观（`label` 简短、`formula_ref` 仅填短编号、完整公式写入 `details`、`group` 清晰、`in_shape`/`out_shape` 原文未写填 `N/A`）。
4. 所有 `anchor_ids` 必须是下方论文上下文中真实存在的 `[pX_bY]` 区块 ID，所有边的 `source`/`target` 必须指向存在的节点 `id`。
"""


def build_graph_edit_user_prompt(
    current_graph: dict[str, Any],
    instruction: str,
    paper_context: str,
) -> str:
    import json

    return f"""【用户修改指令】
{instruction}

【当前 architecture_graph JSON】
{json.dumps(current_graph, ensure_ascii=False)}

【论文精简上下文（用于核对模块细节与真实 anchor_ids）】
---
{paper_context}
---

请输出修订后的完整合法 JSON：`{{"architecture_graph": {{...}}}}`。
"""
