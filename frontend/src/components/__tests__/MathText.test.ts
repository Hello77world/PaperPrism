import { describe, expect, it } from 'vitest';
import {
  formatPlainMathForTooltip,
  plainMathToLatex,
  renderKatexHtml,
  segmentMixedText,
} from '../MathText';

describe('MathText scientific notation, compound equations & safe heuristics', () => {
  it('recognizes scientific notation with negative and braced exponents in safe mode', () => {
    const text = '误差降至 10^-5 至 10^{-6} 量级，收敛阈值 2.3×10^-4，迭代 10^3 次。';
    const segs = segmentMixedText(text, 'safe');
    const mathSegs = segs.filter((s) => s.type === 'math').map((s) => s.content);
    expect(mathSegs).toEqual(['10^-5', '10^{-6}', '2.3×10^-4', '10^3']);

    expect(plainMathToLatex('10^-5')).toBe('10^{-5}');
    expect(plainMathToLatex('2.3×10^-4')).toBe('2.3 \\times 10^{-4}');
    expect(renderKatexHtml(plainMathToLatex('10^-5'), false)).toContain('katex');
  });

  it('keeps Figure 3 real-world long compound equation intact as a single math segment', () => {
    const eq =
      'ξ_{C^0}^{(i)} = φ(X_{bc,I_2}^{(i)} W^{(i)T}) c^{(i)} - φ(X_{bc,I_1}^{(i+1)} W^{(i+1)T}) c^{(i+1)} = 0';
    const prose = `在子域界面施加连续性约束：${eq}，以保证解的光滑拼接。`;
    const segs = segmentMixedText(prose, 'full');
    const mathSegs = segs.filter((s) => s.type === 'math');
    expect(mathSegs).toHaveLength(1);
    expect(mathSegs[0].content).toBe(eq);

    const latex = plainMathToLatex(eq);
    const html = renderKatexHtml(latex, false);
    expect(html).not.toBeNull();
    expect(html).not.toContain('katex-error');
  });

  it('handles multi-letter uppercase subscripts (NB_x/NB_y/NB_t) and star-subscripts (N*_cell)', () => {
    const text = '时空网格划分参数 NB_x、NB_y、NB_t 与自适应单元数 N*_cell。';
    const segs = segmentMixedText(text, 'safe');
    const mathSegs = segs.filter((s) => s.type === 'math').map((s) => s.content);
    expect(mathSegs).toEqual(['NB_x', 'NB_y', 'NB_t', 'N*_cell']);

    expect(plainMathToLatex('NB_x')).toBe('NB_{x}');
    expect(plainMathToLatex('N*_cell')).toBe('N^*_{\\text{cell}}');
    expect(renderKatexHtml(plainMathToLatex('N*_cell'), false)).not.toContain('katex-error');
  });

  it('recognizes innovation card math expressions ([N_f, N_bc], Hc = K, pinv(H), C^0, L_2)', () => {
    const text = '将配置点 [N_f, N_bc] 装配为线性方程 Hc = K，通过 pinv(H) 求解并满足 C^0 与 L_2 误差控制。';
    const segs = segmentMixedText(text, 'safe');
    const mathSegs = segs.filter((s) => s.type === 'math').map((s) => s.content);
    expect(mathSegs).toEqual(['[N_f, N_bc]', 'Hc = K', 'pinv(H)', 'C^0', 'L_2']);
    expect(plainMathToLatex('pinv(H)')).toBe('\\operatorname{pinv}(H)');
  });

  it('does not corrupt URLs, filenames, versions, block IDs, or snake_case identifiers', () => {
    const text =
      '访问 https://github.com/Hello77world/PaperPrism 查看 v1.5.0 与 backend/main.py 中的 use_vision、API_KEY 和 (2023, 2024)。';
    const segs = segmentMixedText(text, 'safe');
    expect(segs.filter((s) => s.type !== 'text')).toHaveLength(0);
  });

  it('recognizes tensor shapes with subscripts/exponents and formats tooltips cleanly', () => {
    const shape1 = '(B, H, L, d_h)';
    const segs1 = segmentMixedText(shape1, 'safe');
    expect(segs1).toEqual([{ type: 'math', content: shape1, displayMode: false, isExplicit: false }]);

    const shape2 = '网格输入 (NB_x × NB_y)';
    const segs2 = segmentMixedText(shape2, 'safe');
    expect(segs2.filter((s) => s.type === 'math').map((s) => s.content)).toEqual(['NB_x', 'NB_y']);

    expect(formatPlainMathForTooltip('$10^{-5}$ → $N^*_{\\text{cell}}$')).toBe('10⁻⁵ → N*_cell');
  });
});
