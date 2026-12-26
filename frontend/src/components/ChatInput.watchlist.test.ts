import { describe, expect, it } from 'vitest';

import { buildChatSuggestions } from './chatSuggestions';

describe('buildChatSuggestions', () => {
  it('poses three concrete questions about the watchlist', () => {
    const suggestions = buildChatSuggestions([
      { symbol: 'aapl' },
      { symbol: 'MSFT' },
      { symbol: 'NVDA' },
      { symbol: 'TSLA' },
      { symbol: 'GOOGL' },
    ]);

    expect(suggestions).toHaveLength(3);
    expect(suggestions[0].prompt).toContain('AAPL');
    expect(suggestions[1].prompt).toContain('AAPL 和 MSFT');
    expect(suggestions[2]).toMatchObject({ report: true, prompt: expect.stringContaining('NVDA') });
  });

  it('offers a comparison and a report even with zero or one stock', () => {
    expect(buildChatSuggestions([])[1].prompt).toContain('MSFT 和 GOOGL');
    expect(buildChatSuggestions([{ symbol: 'GOOGL' }])[1].prompt).toContain('GOOGL 和 MSFT');
    expect(buildChatSuggestions([])[2].report).toBe(true);
  });
});
