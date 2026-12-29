/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Segoe UI Variable Text"',
          '"Segoe UI"',
          '"PingFang SC"',
          '"HarmonyOS Sans SC"',
          '"Microsoft YaHei"',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        serif: [
          '"Newsreader"',
          '"Songti SC"',
          '"Microsoft YaHei"',
          'Georgia',
          'serif',
        ],
        mono: [
          '"Cascadia Code"',
          '"Cascadia Mono"',
          '"Consolas"',
          '"SFMono-Regular"',
          'ui-monospace',
          'monospace',
        ],
      },
      colors: {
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
          500: 'rgb(var(--color-ink-500) / <alpha-value>)',
          400: 'rgb(var(--color-ink-400) / <alpha-value>)',
        },
      },
      keyframes: {
        'highlight-pulse': {
          '0%, 100%': {
            boxShadow: '0 0 0 0 rgba(99, 102, 241, 0.45)',
            backgroundColor: 'rgba(99, 102, 241, 0.14)',
          },
          '50%': {
            boxShadow: '0 0 0 6px rgba(99, 102, 241, 0)',
            backgroundColor: 'rgba(99, 102, 241, 0.24)',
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
