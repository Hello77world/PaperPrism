import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../lib/theme';

interface ThemeToggleProps {
  mode: ThemeMode;
  onChange: (mode: ThemeMode) => void;
  showLabels?: boolean;
  variant?: 'segmented' | 'cycle';
}

const OPTIONS: { value: ThemeMode; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor },
];

export function ThemeToggle({
  mode,
  onChange,
  showLabels = false,
  variant = 'segmented',
}: ThemeToggleProps) {
  if (variant === 'cycle') {
    const currentIndex = Math.max(
      0,
      OPTIONS.findIndex((o) => o.value === mode)
    );
    const current = OPTIONS[currentIndex] ?? OPTIONS[0];
    const next = OPTIONS[(currentIndex + 1) % OPTIONS.length];
    const Icon = current.icon;

    return (
      <button
        type="button"
        onClick={() => onChange(next.value)}
        title={`当前主题：${current.label}（点击切换为${next.label}）`}
        aria-label={`当前主题：${current.label}，点击切换为${next.label}`}
        className="inline-flex items-center justify-center w-8 h-8 rounded-lg text-ink-500 hover:text-ink-900 hover:bg-surface-subtle transition-colors shrink-0 cursor-pointer"
      >
        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
      </button>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="颜色主题"
      className="inline-flex items-center rounded-lg border border-line-subtle bg-surface-subtle p-0.5"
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
            className={`inline-flex items-center justify-center gap-1.5 rounded-md transition-all cursor-pointer ${
              showLabels ? 'px-2.5 py-1 text-xs font-medium' : 'px-2 py-1 text-[11px]'
            } ${
              active
                ? 'bg-surface-panel text-accent-ink shadow-card font-semibold'
                : 'text-ink-500 hover:text-ink-900'
            }`}
          >
            <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {showLabels && <span>{opt.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
