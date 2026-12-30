import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  CheckSquare,
  ClipboardPaste,
  Copy,
  Languages,
  Scissors,
  Sparkles,
} from 'lucide-react';
import type { ExplainSelectionMode } from '../types';

/**
 * Reliable text copy: tries Navigator Clipboard API first,
 * falls back to PyWebView native Win32 clipboard, then execCommand.
 */
export async function copyTextReliable(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to desktop native bridge
  }

  try {
    const desktopWrite = window.pywebview?.api?.clipboard_write;
    if (desktopWrite) {
      const res = await desktopWrite(text);
      if (res?.ok) return true;
    }
  } catch {
    // Fall through to execCommand
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Reliable text paste: tries Navigator Clipboard API first,
 * falls back to PyWebView native Win32 clipboard.
 */
export async function readTextReliable(): Promise<string | null> {
  try {
    if (navigator.clipboard?.readText) {
      const text = await navigator.clipboard.readText();
      if (typeof text === 'string') return text;
    }
  } catch {
    // Fall through to desktop native bridge
  }

  try {
    const desktopRead = window.pywebview?.api?.clipboard_read;
    if (desktopRead) {
      const res = await desktopRead();
      if (res?.ok && typeof res.text === 'string') {
        return res.text;
      }
    }
  } catch {
    // Ignore clipboard read failure
  }

  return null;
}

type EditableElement = HTMLInputElement | HTMLTextAreaElement;

const EDITABLE_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'email',
  'password',
  'tel',
  'number',
]);

function getEditableElement(target: EventTarget | null): EditableElement | null {
  if (!(target instanceof HTMLElement)) return null;
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement) {
    const t = (target.type || 'text').toLowerCase();
    if (EDITABLE_INPUT_TYPES.has(t)) return target;
  }
  return null;
}

function setReactInputValue(el: EditableElement, nextValue: string, caretPos: number): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try {
    el.setSelectionRange(caretPos, caretPos);
  } catch {
    // Ignore selection range errors on unsupported input types (e.g. number/email)
  }
}

function insertTextIntoEditable(
  el: EditableElement,
  text: string,
  selStart: number,
  selEnd: number
): void {
  el.focus();
  try {
    el.setSelectionRange(selStart, selEnd);
  } catch {
    // Ignore
  }

  const prevVal = el.value;
  let handledByExec = false;
  try {
    handledByExec = document.execCommand('insertText', false, text);
  } catch {
    handledByExec = false;
  }

  if (!handledByExec || el.value === prevVal) {
    const before = prevVal.slice(0, selStart);
    const after = prevVal.slice(selEnd);
    setReactInputValue(el, before + text + after, before.length + text.length);
  }
}

function deleteSelectionFromEditable(el: EditableElement, selStart: number, selEnd: number): void {
  if (selEnd <= selStart) return;
  el.focus();
  try {
    el.setSelectionRange(selStart, selEnd);
  } catch {
    // Ignore
  }

  const prevVal = el.value;
  let handledByExec = false;
  try {
    handledByExec = document.execCommand('delete');
  } catch {
    handledByExec = false;
  }

  if (!handledByExec || el.value === prevVal) {
    const nextVal = prevVal.slice(0, selStart) + prevVal.slice(selEnd);
    setReactInputValue(el, nextVal, selStart);
  }
}

function findPdfPageFromSelection(
  target: HTMLElement | null,
  selection: Selection | null
): { inPdf: boolean; page: number | null } {
  const checkNode = (node: Node | null): HTMLElement | null => {
    if (!node) return null;
    return node instanceof HTMLElement ? node : node.parentElement;
  };

  const candidates = [
    target,
    selection && selection.rangeCount > 0 ? checkNode(selection.getRangeAt(0).startContainer) : null,
    selection ? checkNode(selection.anchorNode) : null,
  ];

  for (const el of candidates) {
    if (!el) continue;
    const pdfArea = el.closest('[data-paperprism-pdf-area="true"]');
    if (pdfArea) {
      const pageEl = el.closest('[data-page-number]') as HTMLElement | null;
      const pageAttr = pageEl?.dataset.pageNumber;
      const parsed = pageAttr ? Number.parseInt(pageAttr, 10) : NaN;
      return { inPdf: true, page: Number.isFinite(parsed) ? parsed : null };
    }
  }
  return { inPdf: false, page: null };
}

interface MenuState {
  x: number;
  y: number;
  kind: 'editable' | 'selection';
  selectedText: string;
  editableEl: EditableElement | null;
  selStart: number;
  selEnd: number;
  isReadOnly: boolean;
  inPdfArea: boolean;
  pdfPage: number | null;
  selectAllScope: HTMLElement | null;
}

interface ContextMenuProps {
  onExplainPdfSelection?: (text: string, page: number | null, mode: ExplainSelectionMode) => void;
  onNotify?: (type: 'ok' | 'err', text: string) => void;
}

export function ContextMenu({ onExplainPdfSelection, onNotify }: ContextMenuProps) {
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [clampedPos, setClampedPos] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const editableEl = getEditableElement(target);

      if (editableEl) {
        e.preventDefault();
        const selStart = editableEl.selectionStart ?? editableEl.value.length;
        const selEnd = editableEl.selectionEnd ?? editableEl.value.length;
        const selectedText =
          selEnd > selStart ? editableEl.value.slice(selStart, selEnd) : '';
        setMenu({
          x: e.clientX,
          y: e.clientY,
          kind: 'editable',
          selectedText,
          editableEl,
          selStart,
          selEnd,
          isReadOnly: Boolean(editableEl.readOnly || editableEl.disabled),
          inPdfArea: false,
          pdfPage: null,
          selectAllScope: null,
        });
        setClampedPos({ x: e.clientX, y: e.clientY });
        return;
      }

      const selection = window.getSelection();
      const selectedText = selection?.toString().trim() ?? '';
      if (selectedText.length > 0) {
        e.preventDefault();
        const { inPdf, page } = findPdfPageFromSelection(target, selection);
        const scope =
          (target?.closest('[data-paperprism-pdf-area="true"]') as HTMLElement | null) ||
          (target?.closest('main, section, article') as HTMLElement | null) ||
          null;
        setMenu({
          x: e.clientX,
          y: e.clientY,
          kind: 'selection',
          selectedText,
          editableEl: null,
          selStart: 0,
          selEnd: 0,
          isReadOnly: true,
          inPdfArea: inPdf,
          pdfPage: page,
          selectAllScope: scope,
        });
        setClampedPos({ x: e.clientX, y: e.clientY });
        return;
      }

      setMenu(null);
    };

    const closeMenu = () => setMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };

    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const pad = 8;
    const maxX = Math.max(pad, window.innerWidth - rect.width - pad);
    const maxY = Math.max(pad, window.innerHeight - rect.height - pad);
    const nx = Math.min(Math.max(menu.x, pad), maxX);
    const ny = Math.min(Math.max(menu.y, pad), maxY);
    setClampedPos({ x: nx, y: ny });
  }, [menu]);

  if (!menu || !clampedPos) return null;

  const hasSelection = menu.selectedText.length > 0;
  const showPdfAiActions =
    menu.kind === 'selection' &&
    menu.inPdfArea &&
    menu.selectedText.length >= 2 &&
    Boolean(onExplainPdfSelection);

  const handleCopy = async () => {
    const text = menu.selectedText;
    setMenu(null);
    if (!text) return;
    const ok = await copyTextReliable(text);
    if (!ok) {
      onNotify?.('err', '复制失败，请使用 Ctrl+C 重试');
    }
  };

  const handleCut = async () => {
    const { editableEl, selectedText, selStart, selEnd, isReadOnly } = menu;
    setMenu(null);
    if (!editableEl || isReadOnly || !selectedText) return;
    const ok = await copyTextReliable(selectedText);
    if (ok) {
      deleteSelectionFromEditable(editableEl, selStart, selEnd);
    } else {
      onNotify?.('err', '剪切失败，请使用 Ctrl+X 重试');
    }
  };

  const handlePaste = async () => {
    const { editableEl, selStart, selEnd, isReadOnly } = menu;
    setMenu(null);
    if (!editableEl || isReadOnly) return;
    const text = await readTextReliable();
    if (text !== null) {
      insertTextIntoEditable(editableEl, text, selStart, selEnd);
      return;
    }
    editableEl.focus();
    try {
      const ok = document.execCommand('paste');
      if (!ok) {
        onNotify?.('err', '浏览器限制读取剪贴板，请使用 Ctrl+V 粘贴');
      }
    } catch {
      onNotify?.('err', '浏览器限制读取剪贴板，请使用 Ctrl+V 粘贴');
    }
  };

  const handleSelectAll = () => {
    const { kind, editableEl, selectAllScope } = menu;
    setMenu(null);
    if (kind === 'editable' && editableEl) {
      editableEl.focus();
      editableEl.select();
      return;
    }
    try {
      const sel = window.getSelection();
      if (sel && selectAllScope) {
        const range = document.createRange();
        range.selectNodeContents(selectAllScope);
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      document.execCommand('selectAll');
    } catch {
      // Ignore
    }
  };

  const handleExplain = (mode: ExplainSelectionMode) => {
    const { selectedText, pdfPage } = menu;
    setMenu(null);
    onExplainPdfSelection?.(selectedText, pdfPage, mode);
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      onContextMenu={(e) => e.preventDefault()}
      style={{ left: `${clampedPos.x}px`, top: `${clampedPos.y}px` }}
      className="fixed z-[100] min-w-[184px] rounded-xl border border-paper-200 dark:border-slate-700/90 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md shadow-xl shadow-ink-900/15 dark:shadow-black/50 py-1.5 px-1 text-xs select-none"
    >
      {showPdfAiActions && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleExplain('explain')}
            className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-left font-medium text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>结合本文解释</span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => handleExplain('translate')}
            className="w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-lg text-left font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 transition-colors"
          >
            <span className="inline-flex items-center gap-2">
              <Languages className="w-3.5 h-3.5 shrink-0" />
              <span>精准翻译</span>
            </span>
          </button>
          <div className="my-1 mx-1.5 h-px bg-paper-200 dark:bg-slate-800" />
        </>
      )}

      {menu.kind === 'editable' && (
        <button
          type="button"
          role="menuitem"
          disabled={!hasSelection || menu.isReadOnly}
          onClick={handleCut}
          className="w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded-lg text-left text-ink-800 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <Scissors className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400" />
            <span>剪切</span>
          </span>
          <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Ctrl+X</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        disabled={!hasSelection}
        onClick={handleCopy}
        className="w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded-lg text-left text-ink-800 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors"
      >
        <span className="inline-flex items-center gap-2">
          <Copy className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400" />
          <span>复制</span>
        </span>
        <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Ctrl+C</span>
      </button>

      {menu.kind === 'editable' && (
        <button
          type="button"
          role="menuitem"
          disabled={menu.isReadOnly}
          onClick={handlePaste}
          className="w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded-lg text-left text-ink-800 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:pointer-events-none transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <ClipboardPaste className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400" />
            <span>粘贴</span>
          </span>
          <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Ctrl+V</span>
        </button>
      )}

      <div className="my-1 mx-1.5 h-px bg-paper-200 dark:bg-slate-800" />

      <button
        type="button"
        role="menuitem"
        onClick={handleSelectAll}
        className="w-full flex items-center justify-between gap-4 px-2.5 py-1.5 rounded-lg text-left text-ink-800 dark:text-slate-200 hover:bg-paper-100 dark:hover:bg-slate-800 transition-colors"
      >
        <span className="inline-flex items-center gap-2">
          <CheckSquare className="w-3.5 h-3.5 text-ink-500 dark:text-slate-400" />
          <span>全选</span>
        </span>
        <span className="font-mono text-[10px] text-ink-400 dark:text-slate-500">Ctrl+A</span>
      </button>
    </div>
  );
}
