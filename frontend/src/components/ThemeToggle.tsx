import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../lib/theme';

interface ThemeToggleProps {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
  showLabels?: boolean;
}

const OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
];

export function ThemeToggle({ mode, onChange, showLabels = false }: ThemeToggleProps) {
  return (
    <div
      role="radiogroup"
      aria-label="颜色主题"
      className="inline-flex items-center rounded-lg border border-paper-200 dark:border-slate-700 bg-paper-100/85 dark:bg-slate-800/90 p-0.5"
    >
      {OPTIONS.map((opt) => {
        const Icon = opt.icon;
        const active = mode === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            title={`主题：${opt.label}`}
            className={`inline-flex items-center justify-center gap-1 rounded-md transition-all ${
              showLabels ? 'px-2.5 py-1 text-xs font-medium' : 'px-1.5 py-1 text-[11px]'
            } ${
              active
                ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-300 shadow-sm'
                : 'text-ink-500 dark:text-slate-400 hover:text-ink-900 dark:hover:text-slate-200'
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" />
            {showLabels && <span>{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
