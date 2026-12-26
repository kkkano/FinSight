export interface ChatSuggestion {
  symbols: string[];
  label: string;
  prompt: string;
  description?: string;
  report?: boolean;
}

export const buildChatSuggestions = (watchlist: Array<{ symbol: string }>): ChatSuggestion[] => {
  const tickers = [...new Set(watchlist.map((item) => item.symbol.trim().toUpperCase()).filter(Boolean))];
  const primary = tickers[0] || 'NVDA';
  const left = tickers[0] || 'MSFT';
  const right = tickers[1] || (left === 'GOOGL' ? 'MSFT' : 'GOOGL');
  const report = tickers[2] || tickers[0] || 'AAPL';
  return [
    { symbols: [primary], label: `${primary} 这周为什么波动？`, description: '对照行业和公司事件',
      prompt: `过去五个交易日，${primary} 的涨跌和行业同步吗？请按时间核对公司事件和大盘表现，给出来源。` },
    { symbols: [left, right], label: `${left} 和 ${right} 谁增长更稳？`, description: '比较近四季收入和现金流',
      prompt: `把 ${left} 和 ${right} 最近四季的收入增速和自由现金流画在一起。对齐财期，解释哪家增长更稳。` },
    { symbols: [report], label: `${report} 的估值合理吗？`, description: '用最新财报检验增长假设', report: true,
      prompt: `请用 ${report} 最新财报和电话会写一份估值研究报告。现在的估值需要怎样的增速？哪些证据会推翻这个假设？` },
  ];
};
