import type { InnovationItem } from '../../types';
import type { DomainUiProfile } from '../../lib/domainProfiles';

export type InnovationFilterKey = 'all' | 'verified' | 'unverified' | 'risk';

export interface InnovationStats {
  total: number;
  verified: number;
  unverified: number;
  risk: number;
}

export interface InnovationLinkState {
  isClaimActive: boolean;
  isAblationActive: boolean;
  isNodesActive: boolean;
  hasAnyActiveLink: boolean;
}

/**
 * Returns true when an innovation item carries explicit limitations, trade-offs, or risk caveats.
 */
export function hasInnovationRisk(item: InnovationItem): boolean {
  return Boolean(item.limitations_or_cost && item.limitations_or_cost.trim().length > 0);
}

/**
 * Compute overview verification counts for the InnovationPanel summary bar.
 */
export function computeInnovationStats(items: readonly InnovationItem[]): InnovationStats {
  let verified = 0;
  let unverified = 0;
  let risk = 0;

  for (const item of items) {
    if (item.status === 'verified') {
      verified += 1;
    } else {
      unverified += 1;
    }
    if (hasInnovationRisk(item)) {
      risk += 1;
    }
  }

  return {
    total: items.length,
    verified,
    unverified,
    risk,
  };
}

/**
 * Filter innovations by the selected review filter pill.
 */
export function filterInnovations(
  items: readonly InnovationItem[],
  filter: InnovationFilterKey
): InnovationItem[] {
  if (filter === 'all') return [...items];
  if (filter === 'verified') return items.filter((item) => item.status === 'verified');
  if (filter === 'unverified') return items.filter((item) => item.status !== 'verified');
  return items.filter((item) => hasInnovationRisk(item));
}

/**
 * Determine active cross-panel linkage state for a given innovation card.
 */
export function getInnovationLinkState(
  itemId: string,
  activeHighlightKey: string | null,
  activeNodeGroupKey: string | null
): InnovationLinkState {
  const isClaimActive = activeHighlightKey === `claim:${itemId}`;
  const isAblationActive = activeHighlightKey === `ablation:${itemId}`;
  const isNodesActive = activeNodeGroupKey === `inn-nodes:${itemId}`;
  return {
    isClaimActive,
    isAblationActive,
    isNodesActive,
    hasAnyActiveLink: isClaimActive || isAblationActive || isNodesActive,
  };
}

export function getFallbackVerificationReason(
  item: InnovationItem,
  profile: DomainUiProfile
): string {
  if (item.status === 'verified') {
    return item.ablation_evidence
      ? profile.isSurvey
        ? `综述通过代表文献或横向对比表给出了支撑（${item.ablation_evidence.slice(0, 60)}${item.ablation_evidence.length > 60 ? '…' : ''}），可点击下方「${profile.innovation.locateEvidenceBtn}」核对。`
        : `论文给出了定量或独立对照证据（${item.ablation_evidence.slice(0, 60)}${item.ablation_evidence.length > 60 ? '…' : ''}），可点击下方「${profile.innovation.locateEvidenceBtn}」核对。`
      : profile.innovation.fallbackVerifiedDesc;
  }
  return profile.innovation.fallbackUnverifiedDesc;
}
