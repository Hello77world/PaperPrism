import { useEffect, useRef } from 'react';

export type RightPaneTab = 'reading' | 'chat' | 'annotations';

export interface UseKeyboardShortcutsOptions {
  readingShortcutsEnabled: boolean;
  hasBlockingModal: boolean;
  confirmDialogOpen: boolean;
  onTogglePdfCollapsed: () => void;
  onSelectRightPaneTab: (tab: RightPaneTab) => void;
  onCloseConfirmDialogs: () => void;
}

export function useKeyboardShortcuts({
  readingShortcutsEnabled,
  hasBlockingModal,
  confirmDialogOpen,
  onTogglePdfCollapsed,
  onSelectRightPaneTab,
  onCloseConfirmDialogs,
}: UseKeyboardShortcutsOptions): void {
  const callbacksRef = useRef({
    onTogglePdfCollapsed,
    onSelectRightPaneTab,
    onCloseConfirmDialogs,
  });
  callbacksRef.current = {
    onTogglePdfCollapsed,
    onSelectRightPaneTab,
    onCloseConfirmDialogs,
  };

  // Reading keyboard shortcuts (#8.6): Ctrl/Cmd+B toggles PDF pane; Alt+1/2/3 switches tabs
  useEffect(() => {
    if (!readingShortcutsEnabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (hasBlockingModal) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        callbacksRef.current.onTogglePdfCollapsed();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === '1') {
          e.preventDefault();
          callbacksRef.current.onSelectRightPaneTab('reading');
        } else if (e.key === '2') {
          e.preventDefault();
          callbacksRef.current.onSelectRightPaneTab('chat');
        } else if (e.key === '3') {
          e.preventDefault();
          callbacksRef.current.onSelectRightPaneTab('annotations');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [readingShortcutsEnabled, hasBlockingModal]);

  // Close confirmation dialogs on Esc
  useEffect(() => {
    if (!confirmDialogOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        callbacksRef.current.onCloseConfirmDialogs();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDialogOpen]);
}
