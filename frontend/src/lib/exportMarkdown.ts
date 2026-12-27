import type { EdgeKind, PaperAnalysisResult, PaperListItem } from '../types';
import {
  getDomainProfile,
  PAPER_TYPE_LABELS,
  resolvePaperSourceDisplay,
} from './domainProfiles';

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

export interface ExportSaveResult {
  saved: boolean;
  cancelled?: boolean;
  path?: string;
  method: 'desktop' | 'browser';
}

export function generatePaperMarkdown(
  analysis: PaperAnalysisResult,
  paper?: Pick<PaperListItem, 'arxiv_id' | 'source_type' | 'source_id' | 'source_url' | 'domain'> | null
): string {
  const { paper_meta, architecture_graph, innovations, glossary_and_symbols } = analysis;
  const profile = getDomainProfile(paper_meta.domain ?? paper?.domain);
  const lines: string[] = [];

  lines.push(`# ${paper_meta.title}`);
  lines.push('');
  if (paper_meta.authors?.length) {
    lines.push(`- **作者**：${paper_meta.authors.join(', ')}`);
  }

  const source = resolvePaperSourceDisplay({
    arxiv_id: paper_meta.arxiv_id ?? paper?.arxiv_id,
    source_type: paper_meta.source_type ?? paper?.source_type,
    source_id: paper_meta.source_id ?? paper?.source_id,
    source_url: paper_meta.source_url ?? paper?.source_url,
  });
  if (source) {
    lines.push(
      source.href
        ? `- **来源**：[${source.label}](${source.href})`
        : `- **来源**：\`${source.label}\``
    );
  }

  const typeLabel = PAPER_TYPE_LABELS[paper_meta.paper_type]?.label || paper_meta.paper_type;
  lines.push(`- **学科领域**：${profile.label} (\`${profile.id}\`)`);
  lines.push(`- **论文类型**：${typeLabel} (\`${paper_meta.paper_type}\`)`);
  lines.push('');

  lines.push('## 一、论文速览');
  lines.push('');
  lines.push(`> ${paper_meta.one_line_summary}`);
  lines.push('');
  lines.push(`- **核心问题**：${paper_meta.core_problem}`);
  lines.push(`- **核心方法**：${paper_meta.core_method}`);
  lines.push('');

  lines.push(
    `## 二、${profile.graph.sectionTitle}（${architecture_graph.diagram_title || profile.graph.defaultTitle}）`
  );
  lines.push('');
  lines.push('```mermaid');
  lines.push('flowchart TD');
  for (const node of architecture_graph.nodes) {
    const mid = sanitizeMermaidId(node.id);
    const tag = profile.graph.diffTags[node.diff_tag]?.label ?? node.diff_tag;
    const hasShapes =
      (node.in_shape && node.in_shape !== 'N/A') || (node.out_shape && node.out_shape !== 'N/A');
    const shapeInfo =
      hasShapes || profile.isAiCs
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

  lines.push(`### ${profile.graph.nodeUnitLabel}明细`);
  lines.push('');
  const shapeColTitle = profile.isAiCs ? '输入 → 输出 Shape' : '输入 → 输出';
  lines.push(`| ${profile.graph.nodeUnitLabel} | 标签 | ${shapeColTitle} | 公式/依据 | 核心说明 |`);
  lines.push('| --- | --- | --- | --- | --- |');
  for (const node of architecture_graph.nodes) {
    const tagLabel = profile.graph.diffTags[node.diff_tag]?.label ?? node.diff_tag;
    const hasShapes =
      (node.in_shape && node.in_shape !== 'N/A') || (node.out_shape && node.out_shape !== 'N/A');
    const shapeCell = hasShapes
      ? `\`${escapeMdCell(node.in_shape)} → ${escapeMdCell(node.out_shape)}\``
      : '—';
    lines.push(
      `| ${escapeMdCell(node.label)} | ${tagLabel} | ${shapeCell} | ${escapeMdCell(node.formula_ref)} | ${escapeMdCell(node.summary)} |`
    );
  }
  lines.push('');

  lines.push(`## 三、${profile.innovation.panelTitle}`);
  lines.push('');
  lines.push(
    `| 创新/核心点 | 核验状态 | ${profile.innovation.diffLabel} | ${profile.innovation.evidenceLabel} | 代价/局限 |`
  );
  lines.push('| --- | --- | --- | --- | --- |');
  for (const item of innovations) {
    const statusText =
      item.status === 'verified'
        ? `✅ ${profile.innovation.verifiedBadgeShort} (verified)`
        : `⚠️ ${profile.innovation.unverifiedBadgeShort} (unverified)`;
    lines.push(
      `| **${escapeMdCell(item.title)}**<br/>${escapeMdCell(item.claim)} | ${statusText} | ${escapeMdCell(item.diff_from_baseline)} | ${escapeMdCell(item.ablation_evidence)} | ${escapeMdCell(item.limitations_or_cost)} |`
    );
  }
  lines.push('');

  const terms = glossary_and_symbols.filter((g) => g.kind === 'paper_term');
  const symbols = glossary_and_symbols.filter((g) => g.kind === 'symbol');

  lines.push(`## 四、${profile.glossary.drawerTitle}`);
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
    lines.push(`### 4.2 ${profile.glossary.symbolTabLabel}`);
    lines.push('');
    lines.push(`| ${profile.glossary.symbolUnitLabel} | 通俗含义 | 本文语境作用 | 首次出处锚点 |`);
    lines.push('| --- | --- | --- | --- |');
    for (const s of symbols) {
      lines.push(
        `| \`${escapeMdCell(s.term)}\` | ${escapeMdCell(s.plain_meaning)} | ${escapeMdCell(s.context_meaning)} | \`${escapeMdCell(s.first_anchor)}\` |`
      );
    }
    lines.push('');
  }

  lines.push('---');
  lines.push('*由 PaperLens 多学科论文精读工作台自动导出*');
  return lines.join('\n');
}

export async function downloadPaperMarkdown(
  analysis: PaperAnalysisResult,
  paper?: Pick<PaperListItem, 'arxiv_id' | 'source_type' | 'source_id' | 'source_url' | 'domain'> | null
): Promise<ExportSaveResult> {
  const md = generatePaperMarkdown(analysis, paper);
  const safeName = (analysis.paper_meta.title || 'paper-notes')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 72)
    .trim();
  const filename = `${safeName || 'paper-notes'}.md`;

  const desktopApi = typeof window !== 'undefined' ? window.pywebview?.api : undefined;
  if (desktopApi?.save_text_file) {
    const res = await desktopApi.save_text_file(filename, md);
    if (res?.error) {
      throw new Error(res.error);
    }
    return {
      saved: Boolean(res?.saved),
      cancelled: Boolean(res?.cancelled),
      path: res?.path,
      method: 'desktop',
    };
  }

  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 15000);

  return { saved: true, method: 'browser' };
}
