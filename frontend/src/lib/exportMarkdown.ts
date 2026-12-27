import type { DiffTag, EdgeKind, PaperAnalysisResult } from '../types';

function escapeMdCell(value: string | null | undefined): string {
  if (!value) return '—';
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function sanitizeMermaidId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_]/g, '_');
  return /^[0-9]/.test(cleaned) ? `n_${cleaned}` : cleaned || 'node';
}

function escapeMermaidLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/\r?\n/g, ' ');
}

const DIFF_TAG_ZH: Record<DiffTag, string> = {
  proposed: '本文新增',
  modified: '改进已有',
  backbone: '沿用基线',
  loss: '损失目标',
  io: '输入/输出',
};

function edgeArrow(kind: EdgeKind): string {
  switch (kind) {
    case 'skip':
      return '-.->';
    case 'loss':
      return '-.->';
    case 'cross':
      return '<-->';
    case 'flow':
    default:
      return '-->';
  }
}

export function generatePaperMarkdown(analysis: PaperAnalysisResult): string {
  const { paper_meta, architecture_graph, innovations, glossary_and_symbols } = analysis;
  const lines: string[] = [];

  lines.push(`# ${paper_meta.title}`);
  lines.push('');
  if (paper_meta.authors?.length) {
    lines.push(`- **作者**：${paper_meta.authors.join(', ')}`);
  }
  if (paper_meta.arxiv_id) {
    lines.push(`- **arXiv**：[${paper_meta.arxiv_id}](https://arxiv.org/abs/${paper_meta.arxiv_id})`);
  }
  lines.push(`- **论文类型**：\`${paper_meta.paper_type}\``);
  lines.push('');

  lines.push('## 一、论文速览');
  lines.push('');
  lines.push(`> ${paper_meta.one_line_summary}`);
  lines.push('');
  lines.push(`- **核心问题**：${paper_meta.core_problem}`);
  lines.push(`- **核心方法**：${paper_meta.core_method}`);
  lines.push('');

  lines.push(`## 二、交互架构简图（${architecture_graph.diagram_title || 'Method Overview'}）`);
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart TD');
  for (const node of architecture_graph.nodes) {
    const mid = sanitizeMermaidId(node.id);
    const tag = DIFF_TAG_ZH[node.diff_tag] ?? node.diff_tag;
    const shapeInfo =
      node.in_shape || node.out_shape
        ? `<br/>${escapeMermaidLabel(node.in_shape || 'N/A')} → ${escapeMermaidLabel(node.out_shape || 'N/A')}`
        : '';
    const formula = node.formula_ref ? ` (${escapeMermaidLabel(node.formula_ref)})` : '';
    lines.push(
      `  ${mid}["[${tag}] ${escapeMermaidLabel(node.label)}${formula}${shapeInfo}"]`
    );
  }
  for (const edge of architecture_graph.edges) {
    const src = sanitizeMermaidId(edge.source);
    const dst = sanitizeMermaidId(edge.target);
    const arrow = edgeArrow(edge.kind);
    if (edge.label) {
      lines.push(`  ${src} ${arrow}|"${escapeMermaidLabel(edge.label)}"| ${dst}`);
    } else {
      lines.push(`  ${src} ${arrow} ${dst}`);
    }
  }
  lines.push('```');
  lines.push('');

  lines.push('### 模块明细');
  lines.push('');
  lines.push('| 模块 | 标签 | 输入 → 输出 Shape | 公式 | 核心说明 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const node of architecture_graph.nodes) {
    lines.push(
      `| ${escapeMdCell(node.label)} | \`${node.diff_tag}\` | \`${escapeMdCell(node.in_shape)} → ${escapeMdCell(node.out_shape)}\` | ${escapeMdCell(node.formula_ref)} | ${escapeMdCell(node.summary)} |`
    );
  }
  lines.push('');

  lines.push('## 三、核心创新点与审稿核验证据');
  lines.push('');
  lines.push('| 创新点 | 核验状态 | 相对 Baseline 改动 | 消融/实验证据 | 代价/局限 |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const item of innovations) {
    const statusText = item.status === 'verified' ? '✅ 已实证 (verified)' : '⚠️ 待核验 (unverified)';
    lines.push(
      `| **${escapeMdCell(item.title)}**<br/>${escapeMdCell(item.claim)} | ${statusText} | ${escapeMdCell(item.diff_from_baseline)} | ${escapeMdCell(item.ablation_evidence)} | ${escapeMdCell(item.limitations_or_cost)} |`
    );
  }
  lines.push('');

  const terms = glossary_and_symbols.filter((g) => g.kind === 'paper_term');
  const symbols = glossary_and_symbols.filter((g) => g.kind === 'symbol');

  lines.push('## 四、关键术语与数学符号表');
  lines.push('');
  if (terms.length > 0) {
    lines.push('### 4.1 关键术语');
    lines.push('');
    lines.push('| 术语 | 通俗含义 | 本文语境作用 | 首次出处锚点 |');
    lines.push('| --- | --- | --- | --- |');
    for (const t of terms) {
      lines.push(
        `| **${escapeMdCell(t.term)}** | ${escapeMdCell(t.plain_meaning)} | ${escapeMdCell(t.context_meaning)} | \`${escapeMdCell(t.first_anchor)}\` |`
      );
    }
    lines.push('');
  }

  if (symbols.length > 0) {
    lines.push('### 4.2 数学符号');
    lines.push('');
    lines.push('| 符号 | 通俗含义 | 本文语境作用 | 首次出处锚点 |');
    lines.push('| --- | --- | --- | --- |');
    for (const s of symbols) {
      lines.push(
        `| \`${escapeMdCell(s.term)}\` | ${escapeMdCell(s.plain_meaning)} | ${escapeMdCell(s.context_meaning)} | \`${escapeMdCell(s.first_anchor)}\` |`
      );
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('*由 PaperLens 深度学习论文精读工作台自动导出*');
  return lines.join('\n');
}

export function downloadPaperMarkdown(analysis: PaperAnalysisResult): void {
  const md = generatePaperMarkdown(analysis);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeName = (analysis.paper_meta.title || 'paper-notes')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 72)
    .trim();
  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeName || 'paper-notes'}.md`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
