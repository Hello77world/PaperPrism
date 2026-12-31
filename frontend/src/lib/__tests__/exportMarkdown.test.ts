import { describe, expect, it } from 'vitest';
import type { PaperAnalysisResult, PaperAnnotation } from '../../types';
import { generateBibTeX, generatePaperMarkdown } from '../exportMarkdown';

function createBaseAnalysis(overrides?: Partial<PaperAnalysisResult>): PaperAnalysisResult {
  return {
    paper_meta: {
      id: 'paper-1',
      title: 'Attention Is All You Need',
      authors: ['Ashish Vaswani', 'Noam Shazeer'],
      arxiv_id: '1706.03762',
      domain: 'ai_cs',
      source_type: 'arxiv',
      source_id: '1706.03762',
      source_url: 'https://arxiv.org/abs/1706.03762',
      paper_type: 'architecture',
      one_line_summary: 'Proposes the Transformer architecture based solely on attention mechanisms.',
      core_problem: 'Recurrent models limit parallelization across sequence positions.',
      core_method: 'Stacked self-attention and point-wise feed-forward layers.',
    },
    architecture_graph: {
      diagram_title: 'Transformer Encoder-Decoder',
      diagram_mode: 'network_architecture',
      nodes: [
        {
          id: '1-input',
          label: 'Input "Tokens"',
          diff_tag: 'io',
          in_shape: '[B, L]',
          out_shape: '[B, L, D]',
          formula_ref: null,
          summary: 'Embedding with positional encoding | scaled',
          anchor_ids: ['b1'],
        },
        {
          id: 'attn',
          label: 'Multi-Head Attention',
          diff_tag: 'proposed',
          in_shape: '[B, L, D]',
          out_shape: '[B, L, D]',
          formula_ref: 'Eq. (1)',
          summary: 'Parallel scaled dot-product attention',
          anchor_ids: ['b2'],
        },
      ],
      edges: [
        {
          id: 'e1',
          source: '1-input',
          target: 'attn',
          kind: 'flow',
          label: 'embed',
        },
        {
          id: 'e2',
          source: '1-input',
          target: 'attn',
          kind: 'skip',
          label: null,
        },
      ],
    },
    innovations: [
      {
        id: 'inn-1',
        title: 'Scaled Dot-Product Attention',
        category: 'innovation',
        claim: 'Replaces recurrence with pure attention.',
        diff_from_baseline: 'Removes sequential RNN bottleneck.',
        related_node_ids: ['attn'],
        ablation_evidence: 'Table 3 shows +0.8 BLEU.',
        limitations_or_cost: 'Quadratic memory in sequence length.',
        status: 'verified',
        claim_anchors: ['b2'],
        ablation_anchors: ['b3'],
      },
      {
        id: 'inn-2',
        title: 'Cross-Task Transfer Hypothesis',
        claim: 'Generalizes to arbitrary modalities.',
        diff_from_baseline: 'Unified sequence interface.',
        related_node_ids: [],
        ablation_evidence: '',
        limitations_or_cost: null,
        status: 'unverified',
        claim_anchors: [],
        ablation_anchors: [],
      },
    ],
    glossary_and_symbols: [
      {
        id: 't1',
        term: 'Self-Attention',
        kind: 'paper_term',
        plain_meaning: 'Relates positions of a single sequence.',
        context_meaning: 'Core building block in encoder/decoder.',
        first_anchor: 'P.2',
      },
      {
        id: 's1',
        term: 'd_k',
        kind: 'symbol',
        plain_meaning: 'Dimension of key vectors.',
        context_meaning: 'Used for 1/sqrt(d_k) scaling factor.',
        first_anchor: 'Eq. (1)',
      },
    ],
    ...overrides,
  };
}

describe('generateBibTeX', () => {
  it('generates @misc BibTeX entry for arXiv papers with inferred year and cite key', () => {
    const analysis = createBaseAnalysis();
    const bib = generateBibTeX({
      analysis,
      paper: {
        created_at: '2026-01-15T10:00:00Z',
      },
    });

    expect(bib).toContain('@misc{vaswani2017attention,');
    expect(bib).toContain('title = {Attention Is All You Need}');
    expect(bib).toContain('author = {Ashish Vaswani and Noam Shazeer}');
    expect(bib).toContain('year = {2017}');
    expect(bib).toContain('eprint = {1706.03762}');
    expect(bib).toContain('archivePrefix = {arXiv}');
    expect(bib).toContain('url = {https://arxiv.org/abs/1706.03762}');
    expect(bib).toContain('note = {Exported by PaperPrism}');
  });

  it('generates @article BibTeX entry for DOI papers, preserves balanced braces, and escapes special chars', () => {
    const analysis = createBaseAnalysis({
      paper_meta: {
        ...createBaseAnalysis().paper_meta,
        title: 'The {Deep}\nLearning & Vision 100% Study #1_v2',
        authors: ['Smith, John'],
        arxiv_id: null,
        source_type: 'doi',
        source_id: '10.1038/s41586-2023-06123-4',
        source_url: 'https://example.com/a_b?x=1&y=2',
      },
    });

    const bib = generateBibTeX({ analysis });
    expect(bib).toContain('@article{smith2023deep,');
    expect(bib).toContain('title = {The {Deep} Learning \\& Vision 100\\% Study \\#1\\_v2}');
    expect(bib).toContain('doi = {10.1038/s41586-2023-06123-4}');
    expect(bib).toContain('url = {https://example.com/a_b?x=1&y=2}');
    expect(bib).not.toContain('archivePrefix');
  });

  it('strips unbalanced braces, parses arXiv: prefix year, and falls back past empty strings', () => {
    const analysis = createBaseAnalysis({
      paper_meta: {
        ...createBaseAnalysis().paper_meta,
        title: 'Broken {Title} }Extra',
        authors: ['van der Waals, Johannes'],
        arxiv_id: '',
        source_type: '',
        source_id: '',
        source_url: '',
      },
    });

    const bib = generateBibTeX({
      analysis,
      paper: {
        arxiv_id: 'arXiv:2401.12345',
        source_type: 'arxiv',
        source_id: 'arXiv:2401.12345',
        source_url: 'https://arxiv.org/abs/2401.12345',
      },
    });

    expect(bib).toContain('@misc{waals2024broken,');
    expect(bib).toContain('title = {Broken {Title} Extra}');
    expect(bib).toContain('year = {2024}');
    expect(bib).toContain('eprint = {arXiv:2401.12345}');
    expect(bib).toContain('url = {https://arxiv.org/abs/2401.12345}');
  });

  it('falls back gracefully when metadata fields are missing or empty', () => {
    const bib = generateBibTeX({
      paper: {
        filename: 'draft.pdf',
        created_at: '2025-05-01T00:00:00Z',
      },
      analysis: null,
    });

    expect(bib).toContain('@article{paperprism2025draft,');
    expect(bib).toContain('title = {draft.pdf}');
    expect(bib).toContain('year = {2025}');
    expect(bib).not.toContain('author =');
    expect(bib).not.toContain('eprint =');
    expect(bib).not.toContain('doi =');
  });
});

describe('generatePaperMarkdown', () => {
  it('generates escaped YAML frontmatter, metadata, Mermaid graph, tables, and BibTeX', () => {
    const analysis = createBaseAnalysis({
      paper_meta: {
        ...createBaseAnalysis().paper_meta,
        title: 'Attention: "Line1"\n\\Path',
      },
    });

    const md = generatePaperMarkdown(analysis, {
      tags: ['transformer', 'nlp "core"', '   '],
      created_at: '2026-03-20T08:30:00Z',
    });

    expect(md).toContain('---');
    expect(md).toContain('title: "Attention: \\"Line1\\" \\\\Path"');
    expect(md).toContain('domain: "ai_cs"');
    expect(md).toContain('paper_type: "architecture"');
    expect(md).toContain('source_id: "1706.03762"');
    expect(md).toContain('source_url: "https://arxiv.org/abs/1706.03762"');
    expect(md).toContain('tags:\n  - "transformer"\n  - "nlp \\"core\\""');
    expect(md).toContain('created: "2026-03-20"');
    expect(md).toContain('generator: PaperPrism');

    // Escaped Mermaid ID (leading digit prefixed with n_) and quotes
    expect(md).toContain('n_1_input["[输入/输出] Input \'Tokens\'<br/>[B, L] → [B, L, D]"]');
    expect(md).toContain('n_1_input -->|"embed"| attn');
    expect(md).toContain('n_1_input -.-> attn');

    // Escaped pipe inside markdown table cell & null fallback to em dash
    expect(md).toContain('Embedding with positional encoding \\| scaled');
    expect(md).toContain('| — |');

    // Verified vs unverified innovation badges
    expect(md).toContain('verified');
    expect(md).toContain('unverified');

    // Glossary terms & symbols
    expect(md).toContain('### 4.1 关键术语');
    expect(md).toContain('**Self-Attention**');
    expect(md).toContain('### 4.2 数学符号');
    expect(md).toContain('`d_k`');

    // Embedded BibTeX block
    expect(md).toContain('## 引用格式 (BibTeX)');
    expect(md).toContain('```bibtex');
    expect(md).toContain('@misc{vaswani2017');
  });

  it('sorts and groups annotations by page then created_at time', () => {
    const analysis = createBaseAnalysis();
    const annotations: PaperAnnotation[] = [
      {
        id: 'a3',
        paper_id: 'paper-1',
        page: 5,
        quote: 'Later page\nquote',
        note: 'Key ablation result',
        color: 'yellow',
        kind: 'note',
        rects: [],
        created_at: '2026-01-01T10:00:00Z',
        updated_at: '2026-01-01T10:00:00Z',
      },
      {
        id: 'a2',
        paper_id: 'paper-1',
        page: 2,
        quote: 'Second note on page 2',
        note: 'Note 2B',
        color: 'green',
        kind: 'highlight',
        rects: [],
        created_at: '2026-01-01T12:00:00Z',
        updated_at: '2026-01-01T12:00:00Z',
      },
      {
        id: 'a1',
        paper_id: 'paper-1',
        page: 2,
        quote: 'First note on page 2',
        note: 'Note 2A',
        color: 'blue',
        kind: 'highlight',
        rects: [],
        created_at: '2026-01-01T09:00:00Z',
        updated_at: '2026-01-01T09:00:00Z',
      },
      {
        id: 'a4',
        paper_id: 'paper-1',
        page: 8,
        quote: '   ',
        note: '',
        color: 'pink',
        kind: 'bookmark',
        rects: [],
        created_at: '2026-01-01T13:00:00Z',
        updated_at: '2026-01-01T13:00:00Z',
      },
    ];

    const md = generatePaperMarkdown(analysis, undefined, annotations);
    expect(md).toContain('## 五、个人划词批注与笔记');

    const idx2A = md.indexOf('- **[P.2]** Note 2A');
    const idx2B = md.indexOf('- **[P.2]** Note 2B');
    const idx5 = md.indexOf('- **[P.5]** Key ablation result');
    const idx8 = md.indexOf('- **[P.8]**');

    expect(idx2A).toBeGreaterThan(-1);
    expect(idx2B).toBeGreaterThan(idx2A);
    expect(idx5).toBeGreaterThan(idx2B);
    expect(idx8).toBeGreaterThan(idx5);
    expect(md).toContain('  > Later page quote');
  });

  it('handles empty tags, empty source, empty glossary, empty annotations, and invalid date fallback', () => {
    const analysis = createBaseAnalysis({
      paper_meta: {
        id: 'paper-empty',
        title: 'Minimal Paper',
        authors: [],
        arxiv_id: null,
        domain: 'general',
        source_type: null,
        source_id: null,
        source_url: null,
        paper_type: 'theory_or_survey',
        one_line_summary: 'Short overview.',
        core_problem: 'Open gap.',
        core_method: 'Taxonomy.',
      },
      architecture_graph: {
        diagram_title: '',
        diagram_mode: 'survey_taxonomy',
        nodes: [
          {
            id: 'n1',
            label: 'Category A',
            diff_tag: 'backbone',
            in_shape: 'N/A',
            out_shape: 'N/A',
            summary: 'Baseline group',
            anchor_ids: [],
          },
        ],
        edges: [],
      },
      innovations: [],
      glossary_and_symbols: [],
    });

    const md = generatePaperMarkdown(
      analysis,
      { tags: [], created_at: 'not-a-valid-date' },
      []
    );

    expect(md).toContain('tags: []');
    expect(md).toContain('source_id: ""');
    expect(md).toContain('source_url: ""');
    expect(md).toMatch(/created: "\d{4}-\d{2}-\d{2}"/);
    expect(md).not.toContain('- **作者**：');
    expect(md).not.toContain('- **来源**：');
    expect(md).not.toContain('### 4.1 关键术语');
    expect(md).not.toContain('## 五、个人划词批注与笔记');
    expect(md).toContain('| Category A |');
    expect(md).toContain('| — |');
  });

  it('falls back to paper metadata when paper_meta source fields are empty strings', () => {
    const analysis = createBaseAnalysis({
      paper_meta: {
        ...createBaseAnalysis().paper_meta,
        arxiv_id: '',
        source_type: '',
        source_id: '',
        source_url: '',
        domain: '',
      },
    });

    const md = generatePaperMarkdown(analysis, {
      domain: 'biomed',
      arxiv_id: '2405.99999',
      source_type: 'arxiv',
      source_id: '2405.99999',
      source_url: 'https://arxiv.org/abs/2405.99999',
    });

    expect(md).toContain('domain: "biomed"');
    expect(md).toContain('source_id: "2405.99999"');
    expect(md).toContain('source_url: "https://arxiv.org/abs/2405.99999"');
    expect(md).toContain('eprint = {2405.99999}');
  });
});
