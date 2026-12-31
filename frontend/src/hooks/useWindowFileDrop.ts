import { useEffect, useRef, useState } from 'react';

export interface UseWindowFileDropOptions {
  /** Whether dropping files should trigger onDropFiles and display the drop overlay. */
  enabled: boolean;
  onDropFiles: (files: File[]) => void | Promise<void>;
}

/**
 * Global window drag-and-drop guard: prevents WebView2 from ever navigating to file:///
 * and powers full-window Drop Overlay PDF import when enabled.
 */
export function useWindowFileDrop({ enabled, onDropFiles }: UseWindowFileDropOptions): boolean {
  const [windowFileDragOver, setWindowFileDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onDropFilesRef = useRef(onDropFiles);
  onDropFilesRef.current = onDropFiles;

  useEffect(() => {
    if (!enabled) {
      dragDepthRef.current = 0;
      setWindowFileDragOver(false);
    }
  }, [enabled]);

  useEffect(() => {
    const hasFiles = (dt: DataTransfer | null): boolean =>
      Boolean(dt && Array.from(dt.types || []).includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      if (enabledRef.current) {
        setWindowFileDragOver(true);
      }
    };

    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = enabledRef.current ? 'copy' : 'none';
      }
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setWindowFileDragOver(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setWindowFileDragOver(false);
      if (!enabledRef.current) return;
      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;
      const droppedList = Array.from(files);
      const pdfFiles = droppedList.filter(
        (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
      );
      if (pdfFiles.length > 0) {
        void onDropFilesRef.current(pdfFiles);
      } else if (droppedList[0]) {
        void onDropFilesRef.current([droppedList[0]]);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return windowFileDragOver;
}
