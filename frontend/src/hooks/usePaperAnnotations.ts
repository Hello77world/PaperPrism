import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type {
  PaperAnnotation,
  PaperAnnotationCreateRequest,
  PaperAnnotationUpdateRequest,
} from '../types';
import {
  createPaperAnnotation,
  deletePaperAnnotation,
  getPaperAnnotations,
  normalizeErrorDiagnostic,
  updatePaperAnnotation,
} from '../lib/api';

export function sortPaperAnnotations(items: PaperAnnotation[]): PaperAnnotation[] {
  return [...items].sort((a, b) =>
    a.page !== b.page ? a.page - b.page : a.created_at.localeCompare(b.created_at)
  );
}

export interface UsePaperAnnotationsOptions {
  activePaperId: string | null;
  activePaperIdRef: MutableRefObject<string | null>;
  pdfCollapsedRef: MutableRefObject<boolean>;
  setPdfCollapsed: Dispatch<SetStateAction<boolean>>;
  jumpExpandRafRef: MutableRefObject<number | null>;
  setRightPaneTab: Dispatch<SetStateAction<'reading' | 'chat' | 'annotations'>>;
  showWorkbenchToast: (
    type: 'ok' | 'err',
    text: string,
    action?: { label: string; onClick: () => void }
  ) => void;
}

export function usePaperAnnotations({
  activePaperId,
  activePaperIdRef,
  pdfCollapsedRef,
  setPdfCollapsed,
  jumpExpandRafRef,
  setRightPaneTab,
  showWorkbenchToast,
}: UsePaperAnnotationsOptions) {
  const [annotations, setAnnotations] = useState<PaperAnnotation[]>([]);
  const [loadingAnnotations, setLoadingAnnotations] = useState(false);
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null);

  const activeAnnotationIdRef = useRef<string | null>(null);
  activeAnnotationIdRef.current = activeAnnotationId;
  const pendingAnnotationIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!activePaperId) {
      setAnnotations([]);
      setActiveAnnotationId(null);
      setLoadingAnnotations(false);
      return;
    }
    let cancelled = false;
    setLoadingAnnotations(true);
    setActiveAnnotationId(null);
    getPaperAnnotations(activePaperId)
      .then((list) => {
        if (!cancelled) {
          const safeList = Array.isArray(list) ? list : [];
          setAnnotations(safeList);
          const pendingAnnId = pendingAnnotationIdRef.current;
          if (pendingAnnId) {
            pendingAnnotationIdRef.current = null;
            if (safeList.some((a) => a.id === pendingAnnId)) {
              setActiveAnnotationId(pendingAnnId);
            }
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnnotations([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingAnnotations(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePaperId]);

  const handleCreateAnnotation = useCallback(
    async (payload: PaperAnnotationCreateRequest) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        const created = await createPaperAnnotation(paperId, payload);
        setAnnotations((prev) => sortPaperAnnotations([...prev, created]));
        setActiveAnnotationId(created.id);
        showWorkbenchToast(
          'ok',
          created.note ? `已保存第 ${created.page} 页笔记` : `已保存第 ${created.page} 页高亮`
        );
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '保存论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [activePaperIdRef, showWorkbenchToast]
  );

  const handleUpdateAnnotation = useCallback(
    async (annotationId: string, payload: PaperAnnotationUpdateRequest) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        const updated = await updatePaperAnnotation(paperId, annotationId, payload);
        setAnnotations((prev) =>
          prev.map((item) => (item.id === annotationId ? updated : item))
        );
        showWorkbenchToast('ok', '已更新批注笔记');
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '更新论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [activePaperIdRef, showWorkbenchToast]
  );

  const handleDeleteAnnotation = useCallback(
    async (annotationId: string) => {
      const paperId = activePaperIdRef.current;
      if (!paperId) return;
      try {
        await deletePaperAnnotation(paperId, annotationId);
        setAnnotations((prev) => prev.filter((item) => item.id !== annotationId));
        setActiveAnnotationId((cur) => (cur === annotationId ? null : cur));
        showWorkbenchToast('ok', '已删除该条批注');
      } catch (err) {
        const diag = normalizeErrorDiagnostic(err, { defaultTitle: '删除论文批注失败' });
        showWorkbenchToast('err', diag.message || diag.title);
        throw err;
      }
    },
    [activePaperIdRef, showWorkbenchToast]
  );

  const handleSelectAnnotationFromPanel = useCallback(
    (annotation: PaperAnnotation) => {
      const wasCollapsed = pdfCollapsedRef.current;
      if (wasCollapsed) {
        setPdfCollapsed(false);
      }
      if (jumpExpandRafRef.current !== null) {
        window.cancelAnimationFrame(jumpExpandRafRef.current);
        jumpExpandRafRef.current = null;
      }
      if (wasCollapsed || activeAnnotationIdRef.current === annotation.id) {
        setActiveAnnotationId(null);
        jumpExpandRafRef.current = window.requestAnimationFrame(() => {
          jumpExpandRafRef.current = null;
          setActiveAnnotationId(annotation.id);
        });
      } else {
        setActiveAnnotationId(annotation.id);
      }
    },
    [jumpExpandRafRef, pdfCollapsedRef, setPdfCollapsed]
  );

  const handleSelectAnnotationFromPdf = useCallback(
    (annotation: PaperAnnotation) => {
      setActiveAnnotationId(annotation.id);
      setRightPaneTab('annotations');
    },
    [setRightPaneTab]
  );

  return {
    annotations,
    loadingAnnotations,
    activeAnnotationId,
    setActiveAnnotationId,
    pendingAnnotationIdRef,
    handleCreateAnnotation,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    handleSelectAnnotationFromPanel,
    handleSelectAnnotationFromPdf,
  };
}
