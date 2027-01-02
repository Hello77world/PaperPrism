import { Compass, Crosshair, Layers, X } from 'lucide-react';
import type { EvidenceAnchor, SurveyOverview } from '../../types';
import { MathText } from '../MathText';

interface SurveyComparisonViewProps {
  surveyOverview: SurveyOverview;
  wideMode: boolean;
  activeHighlightKey: string | null;
  onLocateSurveyAnchor?: (
    anchor: EvidenceAnchor,
    familyName: string,
    familyId: string
  ) => void;
  onCloseWideModal?: () => void;
}

/**
 * Compact, high-scannability Survey Mode comparison view.
 * Visually differentiated from peer-review innovation cards via clean teal/slate
 * editorial table chrome and structured pros/cons contrast columns.
 */
export function SurveyComparisonView({
  surveyOverview,
  wideMode,
  activeHighlightKey,
  onLocateSurveyAnchor,
  onCloseWideModal,
}: SurveyComparisonViewProps) {
  const families = surveyOverview.method_families ?? [];
  const challenges = surveyOverview.open_challenges ?? [];

  return (
    <div className="space-y-3">
      {/* Compact Taxonomy Logic Banner */}
      {surveyOverview.taxonomy_summary?.trim() && (
        <div className="rounded-xl border border-teal-200/80 dark:border-teal-500/30 bg-teal-50/45 dark:bg-teal-950/25 px-3.5 py-2.5 text-[12.5px] text-teal-950 dark:text-teal-100 leading-[1.65]">
          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-wide text-teal-700 dark:text-teal-300 mb-1">
            <Layers className="w-3 h-3" />
            <span>综述分类框架</span>
          </div>
          <p className="break-words">
            <MathText text={surveyOverview.taxonomy_summary} />
          </p>
        </div>
      )}

      {/* Scannable Compact Comparison Matrix */}
      {families.length > 0 && (
        <div className="rounded-xl border border-teal-200/75 dark:border-slate-700/90 bg-white dark:bg-slate-900 overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table
              className={`w-full text-left border-collapse ${
                wideMode ? 'min-w-[860px]' : 'min-w-[680px]'
              }`}
            >
              <thead>
                <tr className="border-b border-teal-200/70 dark:border-slate-700/90 bg-teal-50/60 dark:bg-slate-800/90 text-[10.5px] font-semibold uppercase tracking-wide text-teal-900 dark:text-slate-300">
                  <th className="py-2 px-3 w-[16%] whitespace-nowrap">方法流派</th>
                  <th className="py-2 px-2.5 w-[21%]">核心思路</th>
                  <th className="py-2 px-2.5 w-[16%]">代表工作</th>
                  <th className="py-2 px-2.5 w-[16%]">核心优势</th>
                  <th className="py-2 px-2.5 w-[16%]">主要局限</th>
                  <th className="py-2 px-2.5 w-[15%]">适用场景</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-paper-100 dark:divide-slate-800/90 text-[11.5px] align-top">
                {families.map((fam, idx) => {
                  const famKeyId = fam.id || String(idx);
                  const anchorKey = fam.evidence_anchor
                    ? `survey-fam:${famKeyId}:${fam.evidence_anchor.block_id}`
                    : null;
                  const isLocated = Boolean(anchorKey && activeHighlightKey === anchorKey);

                  return (
                    <tr
                      key={famKeyId}
                      className={`transition-colors ${
                        isLocated
                          ? 'bg-indigo-50/55 dark:bg-indigo-950/35'
                          : idx % 2 === 1
                            ? 'bg-paper-50/45 dark:bg-slate-900/50 hover:bg-teal-50/35 dark:hover:bg-slate-800/60'
                            : 'hover:bg-teal-50/35 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <td className="py-2 px-3 font-semibold text-ink-900 dark:text-slate-100">
                        <div className="space-y-1.5">
                          <div className="flex items-start gap-1.5 leading-snug break-words">
                            <span className="font-mono text-[10px] text-teal-600/80 dark:text-teal-400/80 mt-0.5 shrink-0">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <span>
                              <MathText text={fam.family_name} />
                            </span>
                          </div>
                          {fam.evidence_anchor && onLocateSurveyAnchor && (
                            <button
                              type="button"
                              onClick={() => {
                                if (wideMode) onCloseWideModal?.();
                                onLocateSurveyAnchor(
                                  fam.evidence_anchor!,
                                  fam.family_name,
                                  famKeyId
                                );
                              }}
                              aria-pressed={isLocated}
                              title={
                                isLocated
                                  ? '再次点击取消原文高亮'
                                  : `定位至原文 P.${fam.evidence_anchor.page}`
                              }
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium transition-all ${
                                isLocated
                                  ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-400/35'
                                  : 'bg-paper-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300'
                              }`}
                            >
                              <Crosshair className="w-2.5 h-2.5" />
                              <span>P.{fam.evidence_anchor.page}</span>
                              {isLocated && <X className="w-2.5 h-2.5" />}
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                        <MathText text={fam.core_idea} />
                      </td>
                      <td className="py-2 px-2.5">
                        {fam.representative_works && fam.representative_works.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {fam.representative_works.map((work, wIdx) => (
                              <span
                                key={`${famKeyId}-w-${wIdx}`}
                                className="inline-flex px-1.5 py-0.5 rounded bg-paper-100/90 dark:bg-slate-800 text-[10.5px] text-ink-700 dark:text-slate-300 leading-snug break-words"
                              >
                                {work}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-ink-400 dark:text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-2 px-2.5 leading-relaxed break-words">
                        <div className="border-l-2 border-emerald-400/75 dark:border-emerald-500/60 pl-2 text-emerald-950 dark:text-emerald-200/95">
                          <MathText text={fam.pros} />
                        </div>
                      </td>
                      <td className="py-2 px-2.5 leading-relaxed break-words">
                        <div className="border-l-2 border-amber-400/80 dark:border-amber-500/60 pl-2 text-amber-950 dark:text-amber-200/95">
                          <MathText text={fam.cons} />
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-ink-700 dark:text-slate-300 leading-relaxed break-words">
                        <MathText text={fam.best_for} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Open Challenges & Future Directions */}
      {challenges.length > 0 && (
        <div className="rounded-xl border border-violet-200/75 dark:border-violet-500/30 bg-violet-50/35 dark:bg-violet-950/20 px-3.5 py-3 space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-violet-900 dark:text-violet-200">
            <Compass className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
            <span>开放挑战与未来研究方向</span>
            <span className="font-mono text-[10px] text-violet-600/80 dark:text-violet-300/80">
              ({challenges.length})
            </span>
          </div>
          <ol className="space-y-1.5 text-[12.5px] text-ink-800 dark:text-slate-200">
            {challenges.map((ch, idx) => (
              <li key={idx} className="flex items-start gap-2 leading-[1.7]">
                <span className="font-mono text-[10.5px] font-semibold text-violet-600 dark:text-violet-400 mt-0.5 shrink-0">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span className="break-words">
                  <MathText text={ch} />
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
