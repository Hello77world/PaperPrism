import type {
  EdgeKind,
  PaperAnalysisResult,
  PaperAnnotation,
  PaperDetailResponse,
  PaperListItem,
} from '../types';
import {
  getEffectiveUiProfile,
  INNOVATION_CATEGORY_META,
  isSurveyPaperType,
  PAPER_TYPE_LABELS,
  resolvePaperSourceDisplay,
} from './domainProfiles';

function escapeYamlString(value: string | null | undefined): string {
  const cleaned = (value ?? '').replace(/\r?\n/g, ' ').trim();
  return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function formatIsoDateOnly(iso?: string | null): string {
  if (iso) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  return new Date().toISOString().slice(0, 10);
}

function pickNonEmpty(...values: Array<string | null | undefined>): string {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

function stripUnbalancedBraces(value: string): string {
  const drop = new Set<number>();
  const stack: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length && (value[i + 1] === '{' || value[i + 1] === '}')) {
      i += 1;
      continue;
    }
    if (ch === '{') {
      stack.push(i);
    } else if (ch === '}') {
      if (stack.length > 0) {
        stack.pop();
      } else {
        drop.add(i);
      }
    }
  }
  for (const idx of stack) drop.add(idx);
  if (drop.size === 0) return value;
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    if (!drop.has(i)) out += value[i];
  }
  return out;
}

function escapeBibTeX(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  const balanced = stripUnbalancedBraces(normalized);
  return balanced.replace(/(?<!\\)([%&#_])/g, '\\$1').replace(/\s+/g, ' ').trim();
}

function cleanBibTeXIdentifier(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

function inferPaperYear(input: {
  arxivId?: string | null;
  sourceId?: string | null;
  createdAt?: string | null;
}): string {
  const idCandidate = (input.arxivId || input.sourceId || '').trim();
  const arxivMatch = idCandidate.match(/^(?:arxiv:\s*)?(\d{2})(\d{2})\.\d{4,5}/i);
  if (arxivMatch) {
    const yy = Number.parseInt(arxivMatch[1], 10);
    if (Number.isFinite(yy)) {
      return String(yy >= 90 ? 1900 + yy : 2000 + yy);
    }
  }
  const yearMatch = idCandidate.match(/\b(19|20)\d{2}\b/);
  if (yearMatch) return yearMatch[0];
  if (input.createdAt) {
    const d = new Date(input.createdAt);
    if (!Number.isNaN(d.getTime())) return String(d.getFullYear());
  }
  return String(new Date().getFullYear());
}

export type BibTeXSourceInput =
  | PaperDetailResponse
  | {
      paper?: Partial<PaperListItem> | null;
      analysis?: PaperAnalysisResult | null;
    };

/**
 * Generate a Zotero / Obsidian / Overleaf compatible BibTeX entry from a paper detail.
 */
export function generateBibTeX(detail: BibTeXSourceInput): string {
  const meta = detail.analysis?.paper_meta;
  const paper = detail.paper;

  const title = pickNonEmpty(meta?.title, paper?.title, paper?.filename, 'Untitled Paper');
  const authors = meta?.authors?.filter((a) => a && a.trim()) ?? [];
  const sourceType = pickNonEmpty(meta?.source_type, paper?.source_type).toLowerCase();
  const arxivId = pickNonEmpty(meta?.arxiv_id, paper?.arxiv_id);
  const sourceId = pickNonEmpty(meta?.source_id, paper?.source_id, arxivId);
  const rawSourceUrl = pickNonEmpty(meta?.source_url, paper?.source_url);
  const sourceDisplay = resolvePaperSourceDisplay({
    arxiv_id: arxivId || null,
    source_type: sourceType || null,
    source_id: sourceId || null,
    source_url: rawSourceUrl || null,
  });
  const sourceUrl = sourceDisplay?.href || rawSourceUrl;
  const year = inferPaperYear({
    arxivId,
    sourceId,
    createdAt: paper?.created_at,
  });

  // Build clean ASCII citation key: <firstAuthorLast><year><firstSignificantWord>
  const firstAuthor = (authors[0] || 'paperprism').trim();
  const lastNameRaw = firstAuthor.includes(',')
    ? firstAuthor.split(',')[0].trim().split(/\s+/).filter(Boolean).pop()
    : firstAuthor.split(/\s+/).filter(Boolean).pop();
  const lastName = lastNameRaw?.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
  const titleWord =
    title
      .replace(/[^A-Za-z0-9\s]/g, ' ')
      .split(/\s+/)
      .find((w) => w.length >= 3 && !/^(the|and|for|with|from|via|into|that|this)$/i.test(w))
      ?.toLowerCase() || 'paper';
  const citeKey = `${lastName || 'paper'}${year}${titleWord}`;

  const isArxiv = sourceType === 'arxiv' || (!sourceType && Boolean(arxivId));
  const isDoi = sourceType === 'doi' || /^10\.\d{4,9}\//.test(sourceId);
  const entryType = isArxiv ? 'misc' : 'article';

  const fields: string[] = [];
  fields.push(`  title = {${escapeBibTeX(title)}}`);
  if (authors.length > 0) {
    fields.push(`  author = {${authors.map(escapeBibTeX).join(' and ')}}`);
  }
  fields.push(`  year = {${year}}`);
  if (isArxiv && (sourceId || arxivId)) {
    fields.push(`  eprint = {${cleanBibTeXIdentifier(sourceId || arxivId)}}`);
    fields.push('  archivePrefix = {arXiv}');
  }
  if (isDoi && sourceId) {
    fields.push(`  doi = {${cleanBibTeXIdentifier(sourceId)}}`);
  }
  if (sourceUrl) {
    fields.push(`  url = {${cleanBibTeXIdentifier(sourceUrl)}}`);
  }
  fields.push('  note = {Exported by PaperPrism}');

  return `@${entryType}{${citeKey},\n${fields.join(',\n')}\n}`;
}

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

type ExportPaperMeta = Pick<
  PaperListItem,
  'arxiv_id' | 'source_type' | 'source_id' | 'source_url' | 'domain' | 'tags' | 'created_at' | 'title' | 'filename'
>;

export function generatePaperMarkdown(
  analysis: PaperAnalysisResult,
  paper?: Partial<ExportPaperMeta> | null,
  annotations?: PaperAnnotation[] | null
): string {
  const { paper_meta, architecture_graph, innovations, glossary_and_symbols, survey_overview } =
    analysis;
  const isSurvey = isSurveyPaperType(paper_meta.paper_type);
  const profile = getEffectiveUiProfile(
    pickNonEmpty(paper_meta.domain, paper?.domain) || undefined,
    paper_meta.paper_type
  );
  const resolvedArxivId = pickNonEmpty(paper_meta.arxiv_id, paper?.arxiv_id);
  const resolvedSourceType = pickNonEmpty(paper_meta.source_type, paper?.source_type);
  const resolvedSourceId = pickNonEmpty(
    paper_meta.source_id,
    paper?.source_id,
    resolvedArxivId
  );
  const rawSourceUrl = pickNonEmpty(paper_meta.source_url, paper?.source_url);
  const source = resolvePaperSourceDisplay({
    arxiv_id: resolvedArxivId || null,
    source_type: resolvedSourceType || null,
    source_id: resolvedSourceId || null,
    source_url: rawSourceUrl || null,
  });
  const resolvedSourceUrl = pickNonEmpty(source?.href, rawSourceUrl);
  const paperTags = Array.isArray(paper?.tags) ? paper.tags.filter((t) => Boolean(t?.trim())) : [];
  const createdDate = formatIsoDateOnly(paper?.created_at);

  const lines: string[] = [];

  // Standard YAML Frontmatter for Obsidian / Notion / Zotero knowledge bases
  lines.push('---');
  lines.push(`title: ${escapeYamlString(paper_meta.title)}`);
  lines.push(`domain: ${escapeYamlString(profile.id)}`);
  lines.push(`paper_type: ${escapeYamlString(paper_meta.paper_type)}`);
  lines.push(`source_id: ${escapeYamlString(resolvedSourceId)}`);
  lines.push(`source_url: ${escapeYamlString(resolvedSourceUrl)}`);
  if (paperTags.length > 0) {
    lines.push('tags:');
    for (const tag of paperTags) {
      lines.push(`  - ${escapeYamlString(tag)}`);
    }
  } else {
    lines.push('tags: []');
  }
  lines.push(`created: ${escapeYamlString(createdDate)}`);
  lines.push('generator: PaperPrism');
  lines.push('---');
  lines.push('');

  lines.push(`# ${paper_meta.title}`);
  lines.push('');
  if (paper_meta.authors?.length) {
    lines.push(`- **作者**：${paper_meta.authors.join(', ')}`);
  }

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
  lines.push(`- **${isSurvey ? '综述范围与核心问题' : '核心问题'}**：${paper_meta.core_problem}`);
  lines.push(`- **${isSurvey ? '分类框架与组织脉络' : '核心方法'}**：${paper_meta.core_method}`);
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
  if (survey_overview) {
    if (survey_overview.taxonomy_summary?.trim()) {
      lines.push(`> **分类总览**：${survey_overview.taxonomy_summary.trim()}`);
      lines.push('');
    }
    if (survey_overview.method_families?.length > 0) {
      lines.push('### 3.1 主流方法族横向对比表');
      lines.push('');
      lines.push('| 方法流派 | 核心思路 | 代表工作 | 核心优势 | 主要局限 | 适用场景 |');
      lines.push('| --- | --- | --- | --- | --- | --- |');
      for (const fam of survey_overview.method_families) {
        const works = (fam.representative_works ?? []).filter(Boolean).join('；');
        lines.push(
          `| **${escapeMdCell(fam.family_name)}** | ${escapeMdCell(fam.core_idea)} | ${escapeMdCell(works)} | ${escapeMdCell(fam.pros)} | ${escapeMdCell(fam.cons)} | ${escapeMdCell(fam.best_for)} |`
        );
      }
      lines.push('');
    }
    if (survey_overview.open_challenges?.length > 0) {
      lines.push('### 3.2 开放挑战与未来方向');
      lines.push('');
      for (const ch of survey_overview.open_challenges) {
        if (ch?.trim()) {
          lines.push(`- ${ch.trim()}`);
        }
      }
      lines.push('');
    }
    lines.push('### 3.3 综述核心洞察明细');
    lines.push('');
  }
  lines.push(
    `| ${isSurvey ? '综述洞察' : '创新/核心点'} | ${isSurvey ? '支撑状态' : '核验状态'} | ${profile.innovation.diffLabel} | ${profile.innovation.evidenceLabel} | ${isSurvey ? '适用边界/瓶颈' : '代价/局限'} |`
  );
  lines.push('| --- | --- | --- | --- | --- |');
  for (const item of innovations) {
    const statusText =
      item.status === 'verified'
        ? `✅ ${profile.innovation.verifiedBadgeShort} (verified)`
        : isSurvey
          ? `⚑ ${profile.innovation.unverifiedBadgeShort} (open)`
          : `⚠️ ${profile.innovation.unverifiedBadgeShort} (unverified)`;
    const catPrefix =
      item.category && INNOVATION_CATEGORY_META[item.category]
        ? `[${INNOVATION_CATEGORY_META[item.category].label}] `
        : '';
    lines.push(
      `| **${catPrefix}${escapeMdCell(item.title)}**<br/>${escapeMdCell(item.claim)} | ${statusText} | ${escapeMdCell(item.diff_from_baseline)} | ${escapeMdCell(item.ablation_evidence)} | ${escapeMdCell(item.limitations_or_cost)} |`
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

  if (annotations && annotations.length > 0) {
    lines.push('## 五、个人划词批注与笔记');
    lines.push('');
    const sorted = [...annotations].sort((a, b) =>
      a.page !== b.page ? a.page - b.page : a.created_at.localeCompare(b.created_at)
    );
    for (const ann of sorted) {
      lines.push(`- **[P.${ann.page}]**${ann.note ? ` ${ann.note.replace(/\r?\n/g, ' ').trim()}` : ''}`);
      if (ann.quote?.trim()) {
        lines.push(`  > ${ann.quote.replace(/\r?\n/g, ' ').trim()}`);
      }
    }
    lines.push('');
  }

  lines.push('## 引用格式 (BibTeX)');
  lines.push('');
  lines.push('```bibtex');
  lines.push(generateBibTeX({ analysis, paper }));
  lines.push('```');
  lines.push('');
  lines.push('---');
  lines.push('*由 PaperPrism 多学科论文精读工作台自动导出*');
  return lines.join('\n');
}

export async function downloadPaperMarkdown(
  analysis: PaperAnalysisResult,
  paper?: Partial<ExportPaperMeta> | null,
  annotations?: PaperAnnotation[] | null
): Promise<ExportSaveResult> {
  const md = generatePaperMarkdown(analysis, paper, annotations);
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
