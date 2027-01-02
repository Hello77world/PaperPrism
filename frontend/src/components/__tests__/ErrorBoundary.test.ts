import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ErrorBoundary, formatBoundaryErrorMessage } from '../ErrorBoundary';

describe('ErrorBoundary', () => {
  it('normalizes Error instances, strings, and unknown values', () => {
    expect(formatBoundaryErrorMessage(new Error('  PDF canvas crashed  '))).toBe('PDF canvas crashed');
    expect(formatBoundaryErrorMessage('Graph layout overflow')).toBe('Graph layout overflow');
    expect(formatBoundaryErrorMessage(null)).toBe('发生未知的界面渲染异常');
    expect(formatBoundaryErrorMessage(new Error('x'.repeat(500))).length).toBe(320);
  });

  it('derives error state from thrown errors', () => {
    const derived = ErrorBoundary.getDerivedStateFromError(new Error('ReactFlow node error'));
    expect(derived).toEqual({
      hasError: true,
      errorMessage: 'ReactFlow node error',
    });
  });

  it('renders children normally when no error occurred', () => {
    const html = renderToStaticMarkup(
      createElement(ErrorBoundary, {
        mode: 'panel',
        title: '交互方法图谱',
        children: createElement('div', null, 'healthy-content'),
      })
    );
    expect(html).toContain('healthy-content');
    expect(html).not.toContain('渲染异常');
  });

  it('renders compact panel and fullscreen fallback UIs with retry and go-home actions', () => {
    const panelBoundary = new ErrorBoundary({
      mode: 'panel',
      title: 'PDF 原文阅读器',
      children: null,
    });
    panelBoundary.state = {
      hasError: true,
      errorMessage: 'WebGL context lost',
      retryNonce: 0,
    };
    const panelHtml = renderToStaticMarkup(panelBoundary.render() as ReturnType<typeof createElement>);
    expect(panelHtml).toContain('PDF 原文阅读器渲染异常');
    expect(panelHtml).toContain('WebGL context lost');
    expect(panelHtml).toContain('重试');
    expect(panelHtml).toContain('返回首页');
    expect(panelHtml).toContain('dark:bg-slate-900');

    const rootBoundary = new ErrorBoundary({
      mode: 'fullscreen',
      title: 'PaperPrism 工作台',
      children: null,
    });
    rootBoundary.state = {
      hasError: true,
      errorMessage: 'Unexpected root crash',
      retryNonce: 0,
    };
    const rootHtml = renderToStaticMarkup(rootBoundary.render() as ReturnType<typeof createElement>);
    expect(rootHtml).toContain('PaperPrism 工作台渲染异常');
    expect(rootHtml).toContain('min-h-screen');
    expect(rootHtml).toContain('重试');
    expect(rootHtml).toContain('返回首页');
  });
});
