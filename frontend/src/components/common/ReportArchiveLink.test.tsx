import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { ReportArchiveLink } from './ReportArchiveLink';

describe('ReportArchiveLink', () => {
  it('links a completed report message to its history archive', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ReportArchiveLink reportId="lg-123" />
      </MemoryRouter>,
    );

    expect(html).toContain('查看已保存的报告');
    expect(html).toContain('href="/history?report=lg-123"');
  });

  it('隐藏未通过归档检查的报告入口', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <ReportArchiveLink reportId=" " />
        <ReportArchiveLink reportId="blocked" quality={{ state: 'block', reasons: [] }} />
        <ReportArchiveLink reportId="draft" quality={{ state: 'warn', reasons: [], publishable: false }} />
      </MemoryRouter>,
    );
    expect(html).toBe('');
  });
});
