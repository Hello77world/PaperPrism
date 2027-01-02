import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type {
  BatchUploadProgress,
  DemoPaperOption,
  ErrorDiagnostic,
  PaperDetailResponse,
  PaperFolder,
  PaperListItem,
} from '../types';
import {
  batchAssignPaperFolder,
  createFolder,
  deleteFolder,
  deletePaper,
  listDemoPapers,
  listFolders,
  listPapers,
  normalizeErrorDiagnostic,
  updateFolder,
  updatePaperMeta,
} from '../lib/api';

export interface UsePaperLibraryOptions {
  activePaperDetail: PaperDetailResponse | null;
  setActivePaperDetail: Dispatch<SetStateAction<PaperDetailResponse | null>>;
  showWorkbenchToast: (
    type: 'ok' | 'err',
    text: string,
    action?: { label: string; onClick: () => void }
  ) => void;
  onStopPaperTaskForDelete: (paperId: string) => void;
  onRemovePaperTasks: (paperIds: Iterable<string>) => void;
  onClearActivePaperAfterDelete: () => void;
}

export interface LibraryFolderActions {
  onToggleFavorite: (paperId: string, nextFavorite: boolean) => void;
  onUpdatePaperTags: (paperId: string, nextTags: string[]) => void;
  onCreateFolder: (name: string, color?: string) => Promise<void>;
  onRenameFolder: (folderId: string, name: string) => Promise<void>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onMovePaperToFolder: (paperId: string, folderId: string | null) => Promise<void>;
  onBatchMoveToFolder: (paperIds: string[], folderId: string | null) => Promise<void>;
  onBatchDeletePapers: (paperIds: string[]) => Promise<void>;
}

export function usePaperLibrary({
  activePaperDetail,
  setActivePaperDetail,
  showWorkbenchToast,
  onStopPaperTaskForDelete,
  onRemovePaperTasks,
  onClearActivePaperAfterDelete,
}: UsePaperLibraryOptions) {
  const [papers, setPapers] = useState<PaperListItem[]>([]);
  const [folders, setFolders] = useState<PaperFolder[]>([]);
  const [demoOptions, setDemoOptions] = useState<DemoPaperOption[]>([]);
  const [loadingPapers, setLoadingPapers] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<BatchUploadProgress | null>(null);

  const [homeDiagnostic, setHomeDiagnostic] = useState<ErrorDiagnostic | null>(null);
  const [homeNotice, setHomeNotice] = useState<string | null>(null);
  const lastHomeRetryRef = useRef<(() => void) | null>(null);

  const [deleteTargetPaper, setDeleteTargetPaper] = useState<PaperListItem | null>(null);
  const [deletingPaper, setDeletingPaper] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const papersRef: MutableRefObject<PaperListItem[]> = useRef<PaperListItem[]>([]);
  papersRef.current = papers;
  const importAbortRef = useRef<AbortController | null>(null);
  const batchCancelRef = useRef(false);

  const refreshFolders = useCallback(async () => {
    try {
      const list = await listFolders();
      setFolders(Array.isArray(list) ? list : []);
    } catch {
      // Non-blocking
    }
  }, []);

  const refreshPapers = useCallback(async () => {
    try {
      const list = await listPapers();
      setPapers(list);
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '无法加载本地论文库' }));
      lastHomeRetryRef.current = () => {
        setHomeDiagnostic(null);
        void refreshPapers();
      };
    } finally {
      setLoadingPapers(false);
    }
  }, []);

  const loadDemoOptions = useCallback(() => {
    listDemoPapers()
      .then(setDemoOptions)
      .catch(() => {
        // Fallback demo options inside HomePage remain active
      });
  }, []);

  useEffect(() => {
    return () => {
      importAbortRef.current?.abort();
    };
  }, []);

  const handleCancelImport = useCallback(() => {
    const currentBusy = busyAction;
    importAbortRef.current?.abort();
    importAbortRef.current = null;
    setBusyAction(null);
    setHomeDiagnostic(null);
    setHomeNotice(
      currentBusy === 'upload'
        ? '已取消本次 PDF 上传'
        : currentBusy === 'url'
          ? '已取消本次在线论文抓取'
          : '已取消当前操作'
    );
  }, [busyAction]);

  const handleCancelBatchQueue = useCallback(() => {
    batchCancelRef.current = true;
    importAbortRef.current?.abort();
    setBatchProgress((prev) => (prev ? { ...prev, cancelling: true } : null));
  }, []);

  const handleToggleFavorite = useCallback(
    async (paperId: string, nextFavorite: boolean) => {
      setPapers((prev) =>
        prev.map((p) => (p.id === paperId ? { ...p, is_favorite: nextFavorite } : p))
      );
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, is_favorite: nextFavorite } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { is_favorite: nextFavorite });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, ...updated } }
            : prev
        );
      } catch (err) {
        setPapers((prev) =>
          prev.map((p) => (p.id === paperId ? { ...p, is_favorite: !nextFavorite } : p))
        );
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, is_favorite: !nextFavorite } }
            : prev
        );
        const msg = err instanceof Error ? err.message : '更新收藏状态失败';
        if (activePaperDetail) {
          showWorkbenchToast('err', msg);
        } else {
          setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '更新收藏状态失败' }));
        }
      }
    },
    [activePaperDetail, setActivePaperDetail, showWorkbenchToast]
  );

  const handleUpdatePaperTags = useCallback(
    async (paperId: string, nextTags: string[]) => {
      const prevPapers = papersRef.current;
      setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, tags: nextTags } : p)));
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, tags: nextTags } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { tags: nextTags });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        setActivePaperDetail((prev) =>
          prev && prev.paper.id === paperId
            ? { ...prev, paper: { ...prev.paper, ...updated } }
            : prev
        );
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '更新论文标签失败' }));
      }
    },
    [setActivePaperDetail]
  );

  const handleCreateFolder = useCallback(async (name: string, color?: string) => {
    try {
      const created = await createFolder({ name, color });
      setFolders((prev) => [...prev, created]);
      setHomeNotice(`已新建文件夹「${created.name}」`);
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '新建文件夹失败' }));
    }
  }, []);

  const handleRenameFolder = useCallback(async (folderId: string, name: string) => {
    try {
      const updated = await updateFolder(folderId, { name });
      setFolders((prev) => prev.map((f) => (f.id === folderId ? updated : f)));
    } catch (err) {
      setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '重命名文件夹失败' }));
    }
  }, []);

  const handleDeleteFolder = useCallback(
    async (folderId: string) => {
      try {
        await deleteFolder(folderId);
        setFolders((prev) => prev.filter((f) => f.id !== folderId));
        setPapers((prev) =>
          prev.map((p) => (p.folder_id === folderId ? { ...p, folder_id: null } : p))
        );
        setActivePaperDetail((prev) =>
          prev && prev.paper.folder_id === folderId
            ? { ...prev, paper: { ...prev.paper, folder_id: null } }
            : prev
        );
        setHomeNotice('已删除文件夹，其中论文已保留在「未分类」中。');
      } catch (err) {
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '删除文件夹失败' }));
      }
    },
    [setActivePaperDetail]
  );

  const handleMovePaperToFolder = useCallback(
    async (paperId: string, folderId: string | null) => {
      const prevPapers = papersRef.current;
      setPapers((prev) =>
        prev.map((p) => (p.id === paperId ? { ...p, folder_id: folderId } : p))
      );
      setActivePaperDetail((prev) =>
        prev && prev.paper.id === paperId
          ? { ...prev, paper: { ...prev.paper, folder_id: folderId } }
          : prev
      );
      try {
        const updated = await updatePaperMeta(paperId, { folder_id: folderId });
        setPapers((prev) => prev.map((p) => (p.id === paperId ? { ...p, ...updated } : p)));
        void refreshFolders();
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '移动文件夹失败' }));
      }
    },
    [refreshFolders, setActivePaperDetail]
  );

  const handleBatchMoveToFolder = useCallback(
    async (paperIds: string[], folderId: string | null) => {
      if (paperIds.length === 0) return;
      const idSet = new Set(paperIds);
      const prevPapers = papersRef.current;
      setPapers((prev) =>
        prev.map((p) => (idSet.has(p.id) ? { ...p, folder_id: folderId } : p))
      );
      try {
        const res = await batchAssignPaperFolder(paperIds, folderId);
        void refreshFolders();
        const targetLabel = folderId
          ? folders.find((f) => f.id === folderId)?.name || '所选文件夹'
          : '未分类';
        setHomeNotice(`已将 ${res.updated} 篇论文移至「${targetLabel}」`);
      } catch (err) {
        setPapers(prevPapers);
        setHomeDiagnostic(normalizeErrorDiagnostic(err, { defaultTitle: '批量移动文件夹失败' }));
      }
    },
    [folders, refreshFolders]
  );

  const handleBatchDeletePapers = useCallback(
    async (paperIds: string[]) => {
      if (paperIds.length === 0) return;
      let deletedCount = 0;
      const deletedSet = new Set<string>();
      for (const pid of paperIds) {
        try {
          onStopPaperTaskForDelete(pid);
          await deletePaper(pid);
          deletedSet.add(pid);
          deletedCount += 1;
        } catch {
          // Continue deleting remaining selected papers
        }
      }
      if (deletedSet.size > 0) {
        setPapers((prev) => prev.filter((p) => !deletedSet.has(p.id)));
        onRemovePaperTasks(deletedSet);
        void refreshFolders();
        setHomeNotice(`已永久删除 ${deletedCount} 篇论文及其解析与批注记录。`);
      }
    },
    [onRemovePaperTasks, onStopPaperTaskForDelete, refreshFolders]
  );

  const handleRequestDeletePaper = useCallback(
    (paperId: string) => {
      const target =
        papersRef.current.find((p) => p.id === paperId) ??
        (activePaperDetail?.paper.id === paperId ? activePaperDetail.paper : null);
      if (!target) return;
      setDeleteError(null);
      setDeleteTargetPaper(target);
    },
    [activePaperDetail]
  );

  const handleConfirmDeletePaper = useCallback(async () => {
    if (!deleteTargetPaper || deletingPaper) return;
    const target = deleteTargetPaper;
    setDeletingPaper(true);
    setDeleteError(null);
    try {
      onStopPaperTaskForDelete(target.id);
      await deletePaper(target.id);
      setPapers((prev) => prev.filter((p) => p.id !== target.id));
      onRemovePaperTasks([target.id]);
      const wasActive = activePaperDetail?.paper.id === target.id;
      if (wasActive) {
        onClearActivePaperAfterDelete();
      }
      setDeleteTargetPaper(null);
      const label = target.title || target.filename;
      if (wasActive || !activePaperDetail) {
        setHomeNotice(`已永久删除论文「${label}」及其解析记录与对话历史。`);
      } else {
        showWorkbenchToast('ok', `已删除论文「${label}」`);
      }
    } catch (err) {
      const diag = normalizeErrorDiagnostic(err, { defaultTitle: '删除论文失败' });
      setDeleteError(diag.message || diag.title || '删除论文失败，请稍后重试');
    } finally {
      setDeletingPaper(false);
    }
  }, [
    activePaperDetail,
    deleteTargetPaper,
    deletingPaper,
    onClearActivePaperAfterDelete,
    onRemovePaperTasks,
    onStopPaperTaskForDelete,
    showWorkbenchToast,
  ]);

  const libraryActions: LibraryFolderActions = useMemo(
    () => ({
      onToggleFavorite: handleToggleFavorite,
      onUpdatePaperTags: handleUpdatePaperTags,
      onCreateFolder: handleCreateFolder,
      onRenameFolder: handleRenameFolder,
      onDeleteFolder: handleDeleteFolder,
      onMovePaperToFolder: handleMovePaperToFolder,
      onBatchMoveToFolder: handleBatchMoveToFolder,
      onBatchDeletePapers: handleBatchDeletePapers,
    }),
    [
      handleBatchDeletePapers,
      handleBatchMoveToFolder,
      handleCreateFolder,
      handleDeleteFolder,
      handleMovePaperToFolder,
      handleRenameFolder,
      handleToggleFavorite,
      handleUpdatePaperTags,
    ]
  );

  return {
    papers,
    setPapers,
    papersRef,
    folders,
    demoOptions,
    loadingPapers,
    busyAction,
    setBusyAction,
    batchProgress,
    setBatchProgress,
    homeDiagnostic,
    setHomeDiagnostic,
    homeNotice,
    setHomeNotice,
    lastHomeRetryRef,
    deleteTargetPaper,
    setDeleteTargetPaper,
    deletingPaper,
    deleteError,
    setDeleteError,
    importAbortRef,
    batchCancelRef,
    refreshFolders,
    refreshPapers,
    loadDemoOptions,
    handleCancelImport,
    handleCancelBatchQueue,
    handleToggleFavorite,
    handleUpdatePaperTags,
    handleCreateFolder,
    handleRenameFolder,
    handleDeleteFolder,
    handleMovePaperToFolder,
    handleBatchMoveToFolder,
    handleBatchDeletePapers,
    handleRequestDeletePaper,
    handleConfirmDeletePaper,
    libraryActions,
  };
}
