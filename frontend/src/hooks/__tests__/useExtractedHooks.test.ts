import { describe, expect, it } from 'vitest';
import { sortPaperAnnotations } from '../usePaperAnnotations';
import { mergePartialPaperAnalysis } from '../useAnalysisTasks';
import type { PaperAnnotation, PartialPaperAnalysis } from '../../types';

describe('extracted hook state helpers', () => {
  it('sorts annotations by page ascending then created_at ascending without mutating input', () => {
    const input: PaperAnnotation[] = [
      {
        id: 'a3',
        paper_id: 'p1',
        page: 3,
        quote: 'q3',
        note: 'n3',
        color: 'yellow',
        kind: 'note',
        rects: [],
        created_at: '2026-01-01T00:00:03Z',
        updated_at: '2026-01-01T00:00:03Z',
      },
      {
        id: 'a2',
        paper_id: 'p1',
        page: 1,
        quote: 'q2',
        note: 'n2',
        color: 'yellow',
        kind: 'note',
        rects: [],
        created_at: '2026-01-01T00:00:05Z',
        updated_at: '2026-01-01T00:00:05Z',
      },
      {
        id: 'a1',
        paper_id: 'p1',
        page: 1,
        quote: 'q1',
        note: 'n1',
        color: 'green',
        kind: 'highlight',
        rects: [],
        created_at: '2026-01-01T00:00:01Z',
        updated_at: '2026-01-01T00:00:01Z',
      },
    ];
    const sorted = sortPaperAnnotations(input);
    expect(sorted.map((a) => a.id)).toEqual(['a1', 'a2', 'a3']);
    // Original array remains untouched
    expect(input.map((a) => a.id)).toEqual(['a3', 'a2', 'a1']);
  });

  it('merges incoming partial analysis updates while preserving prior Stage 1 fields', () => {
    const prev: PartialPaperAnalysis = {
      paper_meta: {
        id: 'p1',
        title: 'Stage 1 Title',
        authors: ['Alice'],
        paper_type: 'architecture',
        domain: 'ai_cs',
        one_line_summary: 'Summary',
        core_problem: 'Problem',
        core_method: 'Method',
      },
      glossary_and_symbols: [],
    };
    const merged = mergePartialPaperAnalysis(prev, {
      suggested_questions: ['Q1?', 'Q2?'],
    });
    expect(merged.paper_meta?.title).toBe('Stage 1 Title');
    expect(merged.glossary_and_symbols).toEqual([]);
    expect(merged.suggested_questions).toEqual(['Q1?', 'Q2?']);
  });
});
