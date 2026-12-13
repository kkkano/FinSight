import { describe, expect, it } from 'vitest';

import { buildChatSuggestions } from './chatSuggestions';

describe('buildChatSuggestions', () => {
  it('uses the first four watchlist tickers', () => {
    const suggestions = buildChatSuggestions([
      { symbol: 'aapl' },
      { symbol: 'MSFT' },
      { symbol: 'NVDA' },
      { symbol: 'TSLA' },
      { symbol: 'GOOGL' },
    ]);

    expect(suggestions).toHaveLength(4);
    expect(suggestions.map((item) => item.label)).toEqual([
      'AAPL 深度研究报告',
      'AAPL 对比 MSFT',
      'NVDA 综合分析',
      'TSLA 综合分析',
    ]);
    expect(suggestions[0].prompt).toContain('AAPL');
    expect(suggestions[0].report).toBe(true);
  });

  it('keeps the four built-in suggestions when watchlist is empty', () => {
    const suggestions = buildChatSuggestions([]);
    expect(suggestions).toHaveLength(4);
    expect(suggestions[3].report).toBe(true);
  });
});
