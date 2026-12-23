import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { describe, expect, it } from 'vitest';
import { normalizeMarkdown, remarkFixCjkStrong } from './markdown';

function render(md: string): string {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      { remarkPlugins: [remarkGfm, remarkFixCjkStrong] },
      normalizeMarkdown(md),
    ),
  );
}

describe('remarkFixCjkStrong & normalizeMarkdown', () => {
  it('renders bold wrapping Chinese punctuation adjacent to CJK characters', () => {
    const html = render('**结论：短线尚未确认中期趋势反转。**截至美东时间，当前更像**“基本面仍强”**的状态。');
    expect(html).toContain('<strong>结论：短线尚未确认中期趋势反转。</strong>截至美东时间');
    expect(html).toContain('当前更像<strong>“基本面仍强”</strong>的状态');
    expect(html).not.toContain('**');
  });

  it('repairs CommonMark cross-span mispairing with CJK parentheses, signs, and currency', () => {
    const html = render('**AAPL（苹果）**上涨**+5.2%**，收于**$250.00**左右。');
    expect(html).toContain('<strong>AAPL（苹果）</strong>上涨<strong>+5.2%</strong>');
    expect(html).toContain('收于<strong>$250.00</strong>左右');
    expect(html).not.toContain('**');
  });

  it('preserves inline citation links inside repaired bold spans', () => {
    const html = render('**截至 12 月 22 日，QQQ 报 669.19 美元[1](#src-1)。**截至美东时间');
    expect(html).toContain('<strong>截至 12 月 22 日，QQQ 报 669.19 美元<a href="#src-1">1</a>。</strong>截至美东时间');
    expect(html).not.toContain('**');
  });

  it('trims accidental inner spaces around bold text', () => {
    const html = render('结论是** 重点关注 **下一步。');
    expect(html).toContain('结论是<strong>重点关注</strong>下一步');
    expect(html).not.toContain('**');
  });

  it('never alters inline code, fenced code blocks, or unclosed streaming bold markers', () => {
    const html = render('代码 `**keep**` 与流式 **未闭合内容');
    expect(html).toContain('<code>**keep**</code>');
    expect(html).toContain('**未闭合内容');
  });
});
