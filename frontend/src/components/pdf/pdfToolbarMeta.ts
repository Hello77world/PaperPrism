export interface PdfToggleButtonMeta {
  /** Icon reflecting the current active visual state (consistent with ThemeToggle). */
  icon: 'moon' | 'sun';
  title: string;
  ariaLabel: string;
  ariaPressed: boolean;
}

/**
 * Compute consistent current-state icon & accessibility metadata for the PDF
 * night-reading soft-invert button.
 *
 * Semantics match `ThemeToggle`:
 * - Night mode ON  -> shows Moon icon, highlighted/pressed, tooltip tells user
 *                     the current mode is night invert and clicking restores white paper.
 * - Night mode OFF -> shows Sun icon, unpressed, tooltip tells user the current
 *                     mode is white paper and clicking enables night invert.
 */
export function getPdfNightModeButtonMeta(enabled: boolean): PdfToggleButtonMeta {
  if (enabled) {
    return {
      icon: 'moon',
      title: '当前：夜读反色，点击恢复白底（不影响高亮、选词与页边笔记图标）',
      ariaLabel: '当前：夜读反色，点击恢复白底',
      ariaPressed: true,
    };
  }
  return {
    icon: 'sun',
    title: '当前：白底原色，点击开启夜读反色（不影响高亮、选词与页边笔记图标）',
    ariaLabel: '当前：白底原色，点击开启夜读反色',
    ariaPressed: false,
  };
}
