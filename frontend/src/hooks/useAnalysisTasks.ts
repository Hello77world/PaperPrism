import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type {
  AccountBalanceResponse,
  ActualSpentInfo,
  AnalysisStageState,
  DomainPreset,
  EstimateResponse,
  LlmSettings,
  PaperAnalysisResult,
  PaperAnalysisTaskState,
  PaperDetailResponse,
  PaperListItem,
  PartialPaperAnalysis,
  SearchResultItem,
} from '../types';
import {
  analyzePaperStream,
  cancelPaperAnalysis,
  estimatePaperCost,
  fetchAccountBalance,
  getPaperDetail,
  listActiveAnalysisTasks,
  normalizeErrorDiagnostic,
  subscribePaperAnalysisStream,
} from '../lib/api';
import { isSurveyPaperType } from '../lib/domainProfiles';
import { isEffectiveVisionEnabled } from '../lib/settings';

const INITIAL_STAGE: AnalysisStageState = {
  running: false,
  stage: '',
  message: '',
  startedAt: null,
  elapsedSec: 0,
  error: null,
  stoppedManually: false,
};

const EMPTY_PARTIAL: PartialPaperAnalysis = {};

export function mergePartialPaperAnalysis(
  prevPartial: PartialPaperAnalysis | undefined,
  incoming: PartialPaperAnalysis | null | undefined
): PartialPaperAnalysis {
  const base = prevPartial ?? {};
  if (!incoming) return base;
  return {
    paper_meta: incoming.paper_meta ?? base.paper_meta,
    architecture_graph: incoming.architecture_graph ?? base.architecture_graph,
    innovations: incoming.innovations ?? base.innovations,
    glossary_and_symbols: incoming.glossary_and_symbols ?? base.glossary_and_symbols,
    survey_overview: incoming.survey_overview ?? base.survey_overview,
    suggested_questions: incoming.suggested_questions ?? base.suggested_questions,
  };
}

export interface LongPaperEstimateModalState {
  paperId: string;
  paperTitle: string;
  force: boolean;
  resume: boolean;
  presetOverride?: DomainPreset;
  surveyMode?: boolean;
  estimate: EstimateResponse;
}

export interface AnalysisTaskActions {
  onStartAnalysis: (paperId: string) => void;
  onStopAnalysis: (paperId: string) => void;
  onStartBatchAnalysis: (paperIds: string[]) => void;
}

export interface UseAnalysisTasksOptions {
  activePaperId: string | null;
  activePaperIdRef: MutableRefObject<string | null>;
  activePaperDetail: PaperDetailResponse | null;
  setActivePaperDetail: Dispatch<SetStateAction<PaperDetailResponse | null>>;
  papersRef: MutableRefObject<PaperListItem[]>;
  settings: LlmSettings;
  domainPreset: DomainPreset;
  importSurveyMode: boolean;
  reanalyzeConfirmOpen: boolean;
  refreshPapers: () => Promise<void>;
  showWorkbenchToast: (
    type: 'ok' | 'err',
    text: string,
    action?: { label: string; onClick: () => void }
  ) => void;
  setHomeNotice: Dispatch<SetStateAction<string | null>>;
  setIncompletePromptOpen: Dispatch<SetStateAction<boolean>>;
  openPaperByIdRef: MutableRefObject<
    (
      paperId: string,
      incompleteMode?: 'auto' | 'prompt',
      surveyModeOverride?: boolean,
      searchJump?: SearchResultItem
    ) => Promise<void>
  >;
  supportsBalanceQuery: (currentSettings: LlmSettings) => boolean;
  silentlyRefreshBalanceIfSupported: (
    currentSettings: LlmSettings,
    preBalancePromise?: Promise<AccountBalanceResponse | null>,
    spentPaperId?: string
  ) => Promise<void>;
  setActualSpent: Dispatch<SetStateAction<ActualSpentInfo | null>>;
}

export function useAnalysisTasks({
  activePaperId,
  activePaperIdRef,
  activePaperDetail,
  setActivePaperDetail,
  papersRef,
  settings,
  domainPreset,
  importSurveyMode,
  reanalyzeConfirmOpen,
  refreshPapers,
  showWorkbenchToast,
  setHomeNotice,
  setIncompletePromptOpen,
  openPaperByIdRef,
  supportsBalanceQuery,
  silentlyRefreshBalanceIfSupported,
  setActualSpent,
}: UseAnalysisTasksOptions) {
  const [analysisTasksByPaperId, setAnalysisTasksByPaperId] = useState<
    Record<string, PaperAnalysisTaskState>
  >({});
  const [longPaperEstimateModal, setLongPaperEstimateModal] =
    useState<LongPaperEstimateModalState | null>(null);
  const [reanalyzeEstimate, setReanalyzeEstimate] = useState<EstimateResponse | null>(null);
  const [loadingReanalyzeEstimate, setLoadingReanalyzeEstimate] = useState(false);

  const streamAbortsRef = useRef<Record<string, AbortController>>({});
  const stopRefreshTimersRef = useRef<Record<string, number>>({});
  const analysisTasksRef = useRef<Record<string, PaperAnalysisTaskState>>({});
  analysisTasksRef.current = analysisTasksByPaperId;

  const activeTask = activePaperId ? analysisTasksByPaperId[activePaperId] : undefined;
  const stageState: AnalysisStageState = activeTask ?? INITIAL_STAGE;
  const activeAnalyzeSurveyMode = Boolean(activeTask?.running && activeTask.surveyMode);
  const partialAnalysis: PartialPaperAnalysis =
    activeTask?.partialAnalysis ?? activePaperDetail?.partial_analysis ?? EMPTY_PARTIAL;

  const runningTaskIds = useMemo(
    () =>
      Object.values(analysisTasksByPaperId)
        .filter((t) => t.running)
        .map((t) => t.paperId),
    [analysisTasksByPaperId]
  );
  const runningTasksCount = runningTaskIds.length;
  const backgroundRunningCount = useMemo(
    () =>
      activePaperId
        ? runningTaskIds.filter((id) => id !== activePaperId).length
        : runningTasksCount,
    [activePaperId, runningTaskIds, runningTasksCount]
  );

  const attachToRunningAnalysisStream = useCallback(
    async (paperId: string, paperTitleOverride?: string) => {
      if (streamAbortsRef.current[paperId]) return;
      const controller = new AbortController();
      streamAbortsRef.current[paperId] = controller;

      const resolvedTitle =
        paperTitleOverride ||
        papersRef.current.find((p) => p.id === paperId)?.title ||
        papersRef.current.find((p) => p.id === paperId)?.filename ||
        paperId;

      const startedAt = analysisTasksRef.current[paperId]?.startedAt ?? Date.now();
      let completedNormally = false;
      try {
        await subscribePaperAnalysisStream(
          paperId,
          { signal: controller.signal },
          {
            onStage: (payload) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const started = cur?.startedAt ?? startedAt;
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      surveyMode: false,
                    }),
                    running: true,
                    stage: payload.stage,
                    message: payload.message,
                    progress: payload.progress ?? cur?.progress,
                    startedAt: started,
                    elapsedSec: Math.max(0, Math.floor((Date.now() - started) / 1000)),
                    error: null,
                    stoppedManually: false,
                  },
                };
              });
            },
            onPartial: (partial) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const prevPartial = cur?.partialAnalysis ?? {};
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      running: true,
                      stage: 'running',
                      message: '正在后台解析...',
                      startedAt,
                      elapsedSec: 0,
                      surveyMode: false,
                    }),
                    paperTitle: partial.paper_meta?.title || cur?.paperTitle || resolvedTitle,
                    partialAnalysis: mergePartialPaperAnalysis(prevPartial, partial),
                  },
                };
              });
            },
            onDone: (analysis: PaperAnalysisResult) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              const finishedTitle = analysis.paper_meta.title || resolvedTitle;
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === paperId
                  ? {
                      ...prev,
                      paper: {
                        ...prev.paper,
                        title: finishedTitle || prev.paper.title,
                        domain: analysis.paper_meta.domain || prev.paper.domain,
                        paper_type: analysis.paper_meta.paper_type || prev.paper.paper_type,
                        status: 'analyzed',
                        has_partial: false,
                        active_stage: null,
                        active_progress: null,
                        active_message: null,
                      },
                      analysis,
                      partial_analysis: null,
                    }
                  : prev
              );
              setAnalysisTasksByPaperId((prev) => {
                if (!(paperId in prev)) return prev;
                const next = { ...prev };
                delete next[paperId];
                return next;
              });
              void refreshPapers();
              if (activePaperIdRef.current && activePaperIdRef.current !== paperId) {
                showWorkbenchToast('ok', `后台论文解析完成：「${finishedTitle.slice(0, 36)}」`, {
                  label: '立即查看',
                  onClick: () => {
                    void openPaperByIdRef.current(paperId, 'prompt');
                  },
                });
              }
            },
            onError: (diagnostic) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              setAnalysisTasksByPaperId((prev) => ({
                ...prev,
                [paperId]: {
                  ...(prev[paperId] ?? {
                    paperId,
                    paperTitle: resolvedTitle,
                  }),
                  running: false,
                  stage: 'error',
                  message: '',
                  error: diagnostic,
                  stoppedManually: false,
                },
              }));
              void refreshPapers();
            },
          }
        );

        if (streamAbortsRef.current[paperId] === controller && !completedNormally) {
          void refreshPapers();
        }
      } catch {
        // Fallback polling for orphaned tasks remains active if stream reconnect fails transiently
      } finally {
        if (streamAbortsRef.current[paperId] === controller) {
          delete streamAbortsRef.current[paperId];
        }
      }
    },
    [
      activePaperIdRef,
      openPaperByIdRef,
      papersRef,
      refreshPapers,
      setActivePaperDetail,
      showWorkbenchToast,
    ]
  );

  const hydrateRunningTasks = useCallback(() => {
    listActiveAnalysisTasks()
      .then((tasks) => {
        if (!Array.isArray(tasks) || tasks.length === 0) return;
        setAnalysisTasksByPaperId((prev) => {
          const next = { ...prev };
          for (const item of tasks) {
            if (next[item.paper_id]?.running) continue;
            const startedMs = Date.parse(item.started_at);
            const startedAt = Number.isFinite(startedMs) ? startedMs : Date.now();
            next[item.paper_id] = {
              paperId: item.paper_id,
              paperTitle: item.title || item.paper_id,
              running: true,
              stage: item.stage || 'running',
              message: item.message || '正在后台解析...',
              progress: typeof item.progress === 'number' ? item.progress : undefined,
              startedAt,
              elapsedSec: Math.max(0, Math.floor((Date.now() - startedAt) / 1000)),
              stoppedManually: false,
              error: null,
            };
          }
          return next;
        });
        for (const item of tasks) {
          void attachToRunningAnalysisStream(item.paper_id, item.title || item.paper_id);
        }
      })
      .catch(() => {
        // Non-blocking
      });
  }, [attachToRunningAnalysisStream]);

  // Poll backend active tasks only for orphaned tasks (fallback if live SSE reconnect drops)
  const hasOrphanedRemoteTask = useMemo(
    () =>
      Object.values(analysisTasksByPaperId).some(
        (t) => t.running && !streamAbortsRef.current[t.paperId]
      ),
    [analysisTasksByPaperId]
  );

  useEffect(() => {
    if (!hasOrphanedRemoteTask) return;
    const id = window.setInterval(() => {
      listActiveAnalysisTasks()
        .then((remoteTasks) => {
          const remoteMap = new Map(remoteTasks.map((t) => [t.paper_id, t]));
          const finishedOrphanIds: string[] = [];
          setAnalysisTasksByPaperId((prev) => {
            let changed = false;
            const next: Record<string, PaperAnalysisTaskState> = { ...prev };
            for (const [pid, task] of Object.entries(prev)) {
              if (!task.running || streamAbortsRef.current[pid]) continue;
              const remote = remoteMap.get(pid);
              if (remote) {
                if (
                  remote.stage !== task.stage ||
                  remote.message !== task.message ||
                  remote.progress !== task.progress
                ) {
                  next[pid] = {
                    ...task,
                    stage: remote.stage || task.stage,
                    message: remote.message || task.message,
                    progress: typeof remote.progress === 'number' ? remote.progress : task.progress,
                  };
                  changed = true;
                }
              } else {
                delete next[pid];
                finishedOrphanIds.push(pid);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
          if (finishedOrphanIds.length > 0) {
            void refreshPapers();
            const curActiveId = activePaperIdRef.current;
            if (curActiveId && finishedOrphanIds.includes(curActiveId)) {
              getPaperDetail(curActiveId)
                .then((detail) => {
                  if (activePaperIdRef.current === curActiveId) {
                    setActivePaperDetail(detail);
                  }
                })
                .catch(() => {});
            }
          }
        })
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(id);
  }, [activePaperIdRef, hasOrphanedRemoteTask, refreshPapers, setActivePaperDetail]);

  // Fetch cost/token estimate whenever Re-analyze modal opens
  useEffect(() => {
    if (!reanalyzeConfirmOpen || !activePaperDetail) {
      setReanalyzeEstimate(null);
      setLoadingReanalyzeEstimate(false);
      return;
    }
    const controller = new AbortController();
    setLoadingReanalyzeEstimate(true);
    estimatePaperCost(
      activePaperDetail.paper.id,
      {
        provider: settings.provider,
        model: settings.model,
        use_vision: isEffectiveVisionEnabled(settings),
      },
      controller.signal
    )
      .then((est) => {
        if (!controller.signal.aborted) {
          setReanalyzeEstimate(est);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setReanalyzeEstimate(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingReanalyzeEstimate(false);
        }
      });
    return () => controller.abort();
  }, [reanalyzeConfirmOpen, activePaperDetail, settings]);

  // 1s live elapsed timer for all concurrently running analyses
  useEffect(() => {
    if (runningTasksCount === 0) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setAnalysisTasksByPaperId((prev) => {
        let changed = false;
        const next: Record<string, PaperAnalysisTaskState> = { ...prev };
        for (const [pid, task] of Object.entries(prev)) {
          if (!task.running || !task.startedAt) continue;
          const elapsedSec = Math.max(0, Math.floor((now - task.startedAt) / 1000));
          if (elapsedSec !== task.elapsedSec) {
            next[pid] = { ...task, elapsedSec };
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [runningTasksCount]);

  // Unmount cleanup for active SSE subscriptions and stop-refresh timers
  useEffect(() => {
    return () => {
      for (const ctrl of Object.values(streamAbortsRef.current)) {
        ctrl.abort();
      }
      streamAbortsRef.current = {};
      for (const timer of Object.values(stopRefreshTimersRef.current)) {
        window.clearTimeout(timer);
      }
      stopRefreshTimersRef.current = {};
    };
  }, []);

  const startStreamingAnalysis = useCallback(
    async (
      paperId: string,
      force: boolean,
      currentSettings: LlmSettings,
      resume = true,
      presetOverride?: DomainPreset,
      surveyMode = false,
      paperTitleOverride?: string
    ) => {
      const effectivePreset = presetOverride ?? domainPreset;
      const existingStopTimer = stopRefreshTimersRef.current[paperId];
      if (existingStopTimer) {
        window.clearTimeout(existingStopTimer);
        delete stopRefreshTimersRef.current[paperId];
      }

      const prevController = streamAbortsRef.current[paperId];
      if (prevController) {
        prevController.abort();
      }
      const controller = new AbortController();
      streamAbortsRef.current[paperId] = controller;

      const resolvedTitle =
        paperTitleOverride ||
        papersRef.current.find((p) => p.id === paperId)?.title ||
        papersRef.current.find((p) => p.id === paperId)?.filename ||
        (activePaperIdRef.current === paperId
          ? activePaperDetail?.paper.title || activePaperDetail?.paper.filename
          : undefined) ||
        paperId;

      if (activePaperIdRef.current === paperId) {
        setIncompletePromptOpen(false);
      }
      setActualSpent((prev) => (prev?.paperId === paperId ? null : prev));

      const preBalancePromise: Promise<AccountBalanceResponse | null> = supportsBalanceQuery(
        currentSettings
      )
        ? fetchAccountBalance({
            provider: currentSettings.provider,
            apiKey: currentSettings.apiKey,
            baseUrl: currentSettings.baseUrl,
          }).catch(() => null)
        : Promise.resolve(null);

      if (force) {
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? {
                ...prev,
                analysis: null,
                partial_analysis: null,
                can_undo: false,
                revision_history_count: 0,
                paper: { ...prev.paper, has_partial: false },
              }
            : prev
        );
      }

      const startedAt = Date.now();
      setAnalysisTasksByPaperId((prev) => ({
        ...prev,
        [paperId]: {
          paperId,
          paperTitle: resolvedTitle,
          running: true,
          stage: 'preparing',
          message:
            resume && !force ? '正在检查断点并连接 AI 解析管线...' : '正在连接 AI 解析管线...',
          progress: 8,
          startedAt,
          elapsedSec: 0,
          error: null,
          stoppedManually: false,
          surveyMode: Boolean(surveyMode),
          partialAnalysis: force ? {} : prev[paperId]?.partialAnalysis,
        },
      }));

      let completedNormally = false;
      try {
        await analyzePaperStream(
          paperId,
          {
            force,
            resume: force ? false : resume,
            language: 'zh',
            domainPreset: effectivePreset,
            surveyMode,
            settings: currentSettings,
            signal: controller.signal,
          },
          {
            onStage: (payload) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const started = cur?.startedAt ?? startedAt;
                const elapsed = Math.max(0, Math.floor((Date.now() - started) / 1000));
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      surveyMode: Boolean(surveyMode),
                    }),
                    running: true,
                    stage: payload.stage,
                    message: payload.message,
                    progress: payload.progress ?? cur?.progress,
                    startedAt: started,
                    elapsedSec: elapsed,
                    error: null,
                    stoppedManually: false,
                  },
                };
              });
            },
            onPartial: (partial) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[paperId];
                const prevPartial = cur?.partialAnalysis ?? {};
                return {
                  ...prev,
                  [paperId]: {
                    ...(cur ?? {
                      paperId,
                      paperTitle: resolvedTitle,
                      running: true,
                      stage: 'running',
                      message: '正在流式解析...',
                      startedAt,
                      elapsedSec: 0,
                      surveyMode: Boolean(surveyMode),
                    }),
                    paperTitle: partial.paper_meta?.title || cur?.paperTitle || resolvedTitle,
                    partialAnalysis: mergePartialPaperAnalysis(prevPartial, partial),
                  },
                };
              });
            },
            onDone: (analysis: PaperAnalysisResult, meta) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              const finishedTitle = analysis.paper_meta.title || resolvedTitle;
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === paperId
                  ? {
                      ...prev,
                      paper: {
                        ...prev.paper,
                        title: finishedTitle || prev.paper.title,
                        domain: analysis.paper_meta.domain || prev.paper.domain,
                        domain_preset: analysis.paper_meta.domain_preset || effectivePreset,
                        paper_type: analysis.paper_meta.paper_type || prev.paper.paper_type,
                        status: 'analyzed',
                        has_partial: false,
                        last_provider: currentSettings.provider,
                        last_model: currentSettings.model,
                        active_stage: null,
                        active_progress: null,
                        active_message: null,
                      },
                      analysis,
                      partial_analysis: null,
                      ...(meta?.cached
                        ? {}
                        : { can_undo: false, revision_history_count: 0 }),
                    }
                  : prev
              );
              setAnalysisTasksByPaperId((prev) => {
                if (!(paperId in prev)) return prev;
                const next = { ...prev };
                delete next[paperId];
                return next;
              });
              void refreshPapers();
              if (activePaperIdRef.current && activePaperIdRef.current !== paperId) {
                showWorkbenchToast('ok', `后台论文解析完成：「${finishedTitle.slice(0, 36)}」`, {
                  label: '立即查看',
                  onClick: () => {
                    void openPaperByIdRef.current(paperId, 'prompt');
                  },
                });
              }
              if (!meta?.cached) {
                void silentlyRefreshBalanceIfSupported(currentSettings, preBalancePromise, paperId);
              }
            },
            onError: (diagnostic) => {
              if (streamAbortsRef.current[paperId] !== controller) return;
              completedNormally = true;
              setAnalysisTasksByPaperId((prev) => ({
                ...prev,
                [paperId]: {
                  ...(prev[paperId] ?? {
                    paperId,
                    paperTitle: resolvedTitle,
                  }),
                  running: false,
                  stage: 'error',
                  message: '',
                  error: diagnostic,
                  stoppedManually: false,
                },
              }));
              void refreshPapers();
            },
          }
        );

        if (streamAbortsRef.current[paperId] === controller && !completedNormally) {
          setAnalysisTasksByPaperId((prev) => {
            const cur = prev[paperId];
            if (!cur?.running) return prev;
            return {
              ...prev,
              [paperId]: { ...cur, running: false },
            };
          });
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (streamAbortsRef.current[paperId] !== controller) return;
        const diagnostic = normalizeErrorDiagnostic(err, { defaultTitle: 'AI 论文解析失败' });
        setAnalysisTasksByPaperId((prev) => ({
          ...prev,
          [paperId]: {
            ...(prev[paperId] ?? {
              paperId,
              paperTitle: resolvedTitle,
            }),
            running: false,
            stage: 'error',
            message: '',
            error: diagnostic,
            stoppedManually: false,
          },
        }));
        void refreshPapers();
      } finally {
        if (streamAbortsRef.current[paperId] === controller) {
          delete streamAbortsRef.current[paperId];
        }
      }
    },
    [
      activePaperDetail?.paper.filename,
      activePaperDetail?.paper.title,
      activePaperIdRef,
      domainPreset,
      openPaperByIdRef,
      papersRef,
      refreshPapers,
      setActivePaperDetail,
      setActualSpent,
      setIncompletePromptOpen,
      showWorkbenchToast,
      silentlyRefreshBalanceIfSupported,
      supportsBalanceQuery,
    ]
  );

  const handleStopPaperAnalysis = useCallback(
    (targetPaperId?: string) => {
      const pid = targetPaperId || activePaperIdRef.current;
      if (!pid) return;

      const controller = streamAbortsRef.current[pid];
      if (controller) {
        controller.abort();
        delete streamAbortsRef.current[pid];
      }
      void cancelPaperAnalysis(pid).catch(() => {});

      setAnalysisTasksByPaperId((prev) => {
        const cur = prev[pid];
        if (!cur) return prev;
        return {
          ...prev,
          [pid]: {
            ...cur,
            running: false,
            stage: '',
            message: '',
            progress: undefined,
            startedAt: null,
            error: null,
            stoppedManually: true,
          },
        };
      });

      const prevTimer = stopRefreshTimersRef.current[pid];
      if (prevTimer) {
        window.clearTimeout(prevTimer);
      }
      stopRefreshTimersRef.current[pid] = window.setTimeout(() => {
        delete stopRefreshTimersRef.current[pid];
        getPaperDetail(pid)
          .then((detail) => {
            if (activePaperIdRef.current === pid) {
              setActivePaperDetail((prev) =>
                prev && prev.paper.id === pid
                  ? {
                      ...prev,
                      paper: detail.paper,
                      partial_analysis: detail.partial_analysis ?? prev.partial_analysis,
                    }
                  : prev
              );
            }
            if (detail.partial_analysis) {
              setAnalysisTasksByPaperId((prev) => {
                const cur = prev[pid];
                if (!cur) return prev;
                const prevPartial = cur.partialAnalysis ?? {};
                return {
                  ...prev,
                  [pid]: {
                    ...cur,
                    partialAnalysis: mergePartialPaperAnalysis(prevPartial, detail.partial_analysis),
                  },
                };
              });
            }
          })
          .catch(() => {
            // Ignore silent refresh error after manual stop
          });
        void refreshPapers();
      }, 350);
    },
    [activePaperIdRef, refreshPapers, setActivePaperDetail]
  );

  const handleStopActiveAnalysis = useCallback(() => {
    handleStopPaperAnalysis(activePaperIdRef.current ?? undefined);
  }, [activePaperIdRef, handleStopPaperAnalysis]);

  const stopPaperTaskForDelete = useCallback((paperId: string) => {
    if (streamAbortsRef.current[paperId]) {
      streamAbortsRef.current[paperId].abort();
      delete streamAbortsRef.current[paperId];
    }
    void cancelPaperAnalysis(paperId).catch(() => {});
  }, []);

  const removePaperTasks = useCallback((paperIds: Iterable<string>) => {
    const idSet = new Set(paperIds);
    if (idSet.size === 0) return;
    setAnalysisTasksByPaperId((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const pid of idSet) {
        if (pid in next) {
          delete next[pid];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const requestAnalysisWithEstimateCheck = useCallback(
    async (
      paperId: string,
      paperTitle: string,
      force: boolean,
      currentSettings: LlmSettings,
      resume = true,
      presetOverride?: DomainPreset,
      surveyMode = false,
      skipLongPaperModal = false
    ) => {
      if (!skipLongPaperModal) {
        try {
          const est = await estimatePaperCost(paperId, {
            provider: currentSettings.provider,
            model: currentSettings.model,
            use_vision: isEffectiveVisionEnabled(currentSettings),
          });
          if (est.warn_long_paper) {
            setLongPaperEstimateModal({
              paperId,
              paperTitle,
              force,
              resume,
              presetOverride,
              surveyMode,
              estimate: est,
            });
            return;
          }
        } catch {
          // Non-blocking: if estimate fails, proceed directly with analysis
        }
      }
      void startStreamingAnalysis(
        paperId,
        force,
        currentSettings,
        resume,
        presetOverride,
        surveyMode,
        paperTitle
      );
    },
    [startStreamingAnalysis]
  );

  const handleStartBackgroundPaperAnalysis = useCallback(
    (paperId: string) => {
      if (analysisTasksRef.current[paperId]?.running) return;
      const item = papersRef.current.find((p) => p.id === paperId);
      const title = item?.title || item?.filename || paperId;
      const surveyFlag = item ? isSurveyPaperType(item.paper_type) : importSurveyMode;
      void requestAnalysisWithEstimateCheck(
        paperId,
        title,
        false,
        settings,
        true,
        domainPreset,
        surveyFlag,
        false
      );
    },
    [domainPreset, importSurveyMode, papersRef, requestAnalysisWithEstimateCheck, settings]
  );

  const handleStartBatchAnalysis = useCallback(
    (paperIds: string[]) => {
      const targets = paperIds.filter((id) => !analysisTasksRef.current[id]?.running);
      if (targets.length === 0) return;
      for (const pid of targets) {
        const item = papersRef.current.find((p) => p.id === pid);
        const title = item?.title || item?.filename || pid;
        const surveyFlag = item ? isSurveyPaperType(item.paper_type) : importSurveyMode;
        void startStreamingAnalysis(
          pid,
          false,
          settings,
          true,
          domainPreset,
          surveyFlag,
          title
        );
      }
      setHomeNotice(`已同时启动 ${targets.length} 篇论文并发解析，点击任意卡片可查看实时进度。`);
    },
    [domainPreset, importSurveyMode, papersRef, setHomeNotice, settings, startStreamingAnalysis]
  );

  const analysisActions: AnalysisTaskActions = useMemo(
    () => ({
      onStartAnalysis: handleStartBackgroundPaperAnalysis,
      onStopAnalysis: handleStopPaperAnalysis,
      onStartBatchAnalysis: handleStartBatchAnalysis,
    }),
    [handleStartBackgroundPaperAnalysis, handleStartBatchAnalysis, handleStopPaperAnalysis]
  );

  return {
    analysisTasksByPaperId,
    setAnalysisTasksByPaperId,
    analysisTasksRef,
    activeTask,
    stageState,
    activeAnalyzeSurveyMode,
    partialAnalysis,
    runningTasksCount,
    backgroundRunningCount,
    longPaperEstimateModal,
    setLongPaperEstimateModal,
    reanalyzeEstimate,
    loadingReanalyzeEstimate,
    attachToRunningAnalysisStream,
    hydrateRunningTasks,
    startStreamingAnalysis,
    handleStopPaperAnalysis,
    handleStopActiveAnalysis,
    stopPaperTaskForDelete,
    removePaperTasks,
    requestAnalysisWithEstimateCheck,
    handleStartBackgroundPaperAnalysis,
    handleStartBatchAnalysis,
    analysisActions,
  };
}
