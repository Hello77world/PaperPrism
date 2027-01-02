import { describe, expect, it } from 'vitest';
import type { InnovationItem } from '../../../types';
import { getEffectiveUiProfile } from '../../../lib/domainProfiles';
import {
  computeInnovationStats,
  filterInnovations,
  getFallbackVerificationReason,
  getInnovationLinkState,
  hasInnovationRisk,
} from '../innovationUtils';

const SAMPLE_ITEMS: InnovationItem[] = [
  {
    id: 'inn-1',
    title: 'Adaptive Router Gate',
    claim: 'Reduces attention complexity by 3.4x.',
    diff_from_baseline: 'Dynamic content-aware selection instead of fixed window.',
    related_node_ids: ['n1', 'n2'],
    ablation_evidence: 'Table 2 shows +8.5% over random Top-k.',
    limitations_or_cost: 'Adds 4.2% latency on very short sequences (<512).',
    status: 'verified',
    claim_anchors: ['b1'],
    ablation_anchors: ['b2'],
  },
  {
    id: 'inn-2',
    title: 'Zero-Shot Cross-Lingual Transfer',
    claim: 'Transfers seamlessly to unseen languages.',
    diff_from_baseline: 'No language-specific adapter needed.',
    related_node_ids: ['n3'],
    ablation_evidence: '',
    limitations_or_cost: null,
    status: 'unverified',
    claim_anchors: ['b3'],
    ablation_anchors: [],
  },
  {
    id: 'inn-3',
    title: 'Local Window Fusion',
    claim: 'Preserves local syntax alongside sparse retrieval.',
    diff_from_baseline: 'Parallel sliding window branch.',
    related_node_ids: ['n4'],
    ablation_evidence: 'Removing LWF drops LongBench by 4.6%.',
    limitations_or_cost: 'Fixed window size w=128 requires extra KV cache.',
    status: 'verified',
    claim_anchors: ['b4'],
    ablation_anchors: ['b5'],
  },
  {
    id: 'inn-4',
    title: 'Training Stability Claim',
    claim: 'Eliminates gradient spikes at 70B scale.',
    diff_from_baseline: 'Adds QK-norm.',
    related_node_ids: [],
    ablation_evidence: 'Only tested up to 7B in paper.',
    limitations_or_cost: 'No 70B experimental verification provided.',
    status: 'unverified',
    claim_anchors: ['b6'],
    ablation_anchors: [],
  },
];

describe('innovationUtils stats and filtering', () => {
  it('computes accurate verified, unverified, and risk counts', () => {
    const stats = computeInnovationStats(SAMPLE_ITEMS);
    expect(stats).toEqual({
      total: 4,
      verified: 2,
      unverified: 2,
      risk: 3,
    });
  });

  it('detects explicit limitation/cost risk items cleanly', () => {
    expect(hasInnovationRisk(SAMPLE_ITEMS[0])).toBe(true);
    expect(hasInnovationRisk(SAMPLE_ITEMS[1])).toBe(false);
    expect(
      hasInnovationRisk({
        ...SAMPLE_ITEMS[1],
        limitations_or_cost: '   ',
      })
    ).toBe(false);
  });

  it('filters innovations by all, verified, unverified, and risk', () => {
    expect(filterInnovations(SAMPLE_ITEMS, 'all')).toHaveLength(4);
    expect(filterInnovations(SAMPLE_ITEMS, 'verified').map((i) => i.id)).toEqual([
      'inn-1',
      'inn-3',
    ]);
    expect(filterInnovations(SAMPLE_ITEMS, 'unverified').map((i) => i.id)).toEqual([
      'inn-2',
      'inn-4',
    ]);
    expect(filterInnovations(SAMPLE_ITEMS, 'risk').map((i) => i.id)).toEqual([
      'inn-1',
      'inn-3',
      'inn-4',
    ]);
  });

  it('computes active linkage feedback flags accurately', () => {
    expect(getInnovationLinkState('inn-1', 'claim:inn-1', null)).toEqual({
      isClaimActive: true,
      isAblationActive: false,
      isNodesActive: false,
      hasAnyActiveLink: true,
    });

    expect(getInnovationLinkState('inn-1', 'ablation:inn-1', 'inn-nodes:inn-1')).toEqual({
      isClaimActive: false,
      isAblationActive: true,
      isNodesActive: true,
      hasAnyActiveLink: true,
    });

    expect(getInnovationLinkState('inn-2', 'claim:inn-1', 'inn-nodes:inn-1')).toEqual({
      isClaimActive: false,
      isAblationActive: false,
      isNodesActive: false,
      hasAnyActiveLink: false,
    });
  });

  it('provides meaningful fallback verification explanations', () => {
    const profile = getEffectiveUiProfile('ai_cs', 'architecture');
    const verifiedFallback = getFallbackVerificationReason(SAMPLE_ITEMS[0], profile);
    const unverifiedFallback = getFallbackVerificationReason(SAMPLE_ITEMS[1], profile);
    expect(verifiedFallback).toContain('Table 2');
    expect(unverifiedFallback.length).toBeGreaterThan(5);
  });
});
