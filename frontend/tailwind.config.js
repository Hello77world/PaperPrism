/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Inter Variable"',
          '"Inter"',
          '"Noto Sans SC Variable"',
          '"Noto Sans SC"',
          '"PingFang SC"',
          '"Microsoft YaHei"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        serif: [
          '"Crimson Pro"',
          '"Newsreader"',
          'Georgia',
          'Cambria',
          '"Source Han Serif SC"',
          '"Noto Sans SC Variable"',
          '"Noto Serif SC"',
          '"Songti SC"',
          '"Microsoft YaHei"',
          'serif',
        ],
        mono: [
          '"JetBrains Mono"',
          '"Cascadia Mono"',
          '"Cascadia Code"',
          '"Consolas"',
          '"SFMono-Regular"',
          'ui-monospace',
          'monospace',
        ],
      },
      colors: {
        surface: {
          canvas: 'rgb(var(--surface-canvas) / <alpha-value>)',
          panel: 'rgb(var(--surface-panel) / <alpha-value>)',
          elevated: 'rgb(var(--surface-elevated) / <alpha-value>)',
          subtle: 'rgb(var(--surface-subtle) / <alpha-value>)',
        },
        line: {
          subtle: 'rgb(var(--border-subtle) / <alpha-value>)',
          strong: 'rgb(var(--border-strong) / <alpha-value>)',
        },
        accent: {
          DEFAULT: 'rgb(var(--accent-primary) / <alpha-value>)',
          hover: 'rgb(var(--accent-hover) / <alpha-value>)',
          soft: 'rgb(var(--accent-soft) / <alpha-value>)',
          border: 'rgb(var(--accent-border) / <alpha-value>)',
          ink: 'rgb(var(--accent-ink) / <alpha-value>)',
          fg: 'rgb(var(--accent-fg) / <alpha-value>)',
        },
        paper: {
          50: 'rgb(var(--color-paper-50) / <alpha-value>)',
          100: 'rgb(var(--color-paper-100) / <alpha-value>)',
          200: 'rgb(var(--color-paper-200) / <alpha-value>)',
          300: 'rgb(var(--color-paper-300) / <alpha-value>)',
        },
        ink: {
          900: 'rgb(var(--color-ink-900) / <alpha-value>)',
          800: 'rgb(var(--color-ink-800) / <alpha-value>)',
          700: 'rgb(var(--color-ink-700) / <alpha-value>)',
          600: 'rgb(var(--color-ink-600) / <alpha-value>)',
          500: 'rgb(var(--color-ink-500) / <alpha-value>)',
          400: 'rgb(var(--color-ink-400) / <alpha-value>)',
        },
        /* Harmonize dark-mode slate surfaces to Warm Obsidian Study */
        slate: {
          700: '#313746',
          800: '#212632',
          900: '#15181F',
          950: '#0E1014',
        },
      },
      boxShadow: {
        card: '0 1px 2px rgba(23, 25, 28, 0.04), 0 1px 1px rgba(23, 25, 28, 0.02)',
        'card-hover': '0 4px 14px rgba(23, 25, 28, 0.07), 0 1px 3px rgba(23, 25, 28, 0.04)',
        popover: '0 10px 30px -6px rgba(15, 23, 42, 0.16), 0 4px 10px -2px rgba(15, 23, 42, 0.08)',
      },
      keyframes: {
        'highlight-pulse': {
          '0%, 100%': {
            boxShadow: '0 0 0 0 rgba(29, 78, 216, 0.42)',
            backgroundColor: 'rgba(29, 78, 216, 0.12)',
          },
          '50%': {
            boxShadow: '0 0 0 6px rgba(29, 78, 216, 0)',
            backgroundColor: 'rgba(29, 78, 216, 0.22)',
          },
        },
      },
      animation: {
        'highlight-pulse': 'highlight-pulse 1.5s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      },
    },
  },
  plugins: [],
};
