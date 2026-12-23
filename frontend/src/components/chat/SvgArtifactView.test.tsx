import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ResearchArtifact } from '../../types/runtime';
import { SvgArtifactView } from './SvgArtifactView';
import { materializeThemedSvg, parseSvgViewBox } from './svgTheme';

const SAMPLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 320"><rect x="16" y="16" width="200" height="80" fill="var(--svg-card)" stroke="var(--svg-line)"/><text x="36" y="60" fill="var(--svg-fg)">实际利率下行</text></svg>';

const SAMPLE_ARTIFACT: ResearchArtifact = {
  artifact_id: 'svg_0123456789abcdef',
  kind: 'svg',
  title: '降息传导黄金机制',
  data: {
    svg: SAMPLE_SVG,
    alt: '展示降息预期如何通过实际利率和美元传导至黄金价格',
    caption: '宏观传导示意图',
    view_box: '0 0 640 320',
  },
  source_refs: [],
};

describe('SvgArtifactView & svgTheme', () => {
  it('never injects model <svg> nodes into rendered main DOM markup', () => {
    const html = renderToStaticMarkup(<SvgArtifactView artifact={SAMPLE_ARTIFACT} />);
    expect(html).toContain('data-testid="svg-artifact-view"');
    expect(html).toContain('降息传导黄金机制');
    expect(html).toContain('宏观传导示意图');
    expect(html).toContain('复制已清洗 SVG');
    expect(html).toContain('下载当前主题 SVG');
    // 主 DOM 中不得直接注入模型源码中的 SVG 节点或文本
    expect(html).not.toContain('实际利率下行');
    expect(html).not.toContain('var(--svg-card)');
  });

  it('injects controlled dark and light semantic variables without scripts or event handlers', () => {
    const darkDoc = materializeThemedSvg(SAMPLE_SVG, 'dark', { includeBackground: true });
    const lightDoc = materializeThemedSvg(SAMPLE_SVG, 'light', { includeBackground: true });

    expect(darkDoc).toContain('--svg-surface:#000000');
    expect(darkDoc).toContain('--svg-fg:#f5f5f5');
    expect(darkDoc).toContain('svg{background:#000000}');
    expect(lightDoc).toContain('--svg-surface:#ffffff');
    expect(lightDoc).toContain('--svg-fg:#101011');
    expect(lightDoc).toContain('svg{background:#ffffff}');

    for (const doc of [darkDoc, lightDoc]) {
      expect(doc).not.toMatch(/<script|foreignObject|on[a-z]+\s*=|javascript:/i);
    }
  });

  it('parses standard viewBox dimensions accurately', () => {
    expect(parseSvgViewBox(SAMPLE_SVG)).toEqual({ width: 640, height: 320 });
    expect(parseSvgViewBox('<svg></svg>')).toBeNull();
  });
});
