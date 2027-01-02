import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import './index.css';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';

// Defer heavy workbench-only stylesheets (React Flow & KaTeX) until after initial paint
// so HomePage renders immediately without pulling vendor-xyflow or vendor-katex on startup.
function scheduleDeferredWorkbenchStyles(): void {
  if (typeof window === 'undefined') return;
  const loadStyles = () => {
    void import('@xyflow/react/dist/style.css');
    void import('katex/dist/katex.min.css');
  };
  const afterFirstPaint = () => {
    const ric = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      ric(loadStyles, { timeout: 600 });
    } else {
      globalThis.setTimeout(loadStyles, 40);
    }
  };
  window.requestAnimationFrame(afterFirstPaint);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary mode="fullscreen" title="PaperPrism 工作台">
      <App />
    </ErrorBoundary>
  </StrictMode>
);

scheduleDeferredWorkbenchStyles();
