import { zh } from '../locales/zh';

export interface ChatSuggestion {
  label: string;
  prompt: string;
  description?: string;
  report?: boolean;
}

export const buildChatSuggestions = (watchlist: Array<{ symbol: string }>): ChatSuggestion[] => {
  const tickers = watchlist
    .map((item) => item.symbol.trim().toUpperCase())
    .filter(Boolean)
    .slice(0, 4);
  if (tickers.length > 0) {
    const primary = tickers[0];
    const cards: ChatSuggestion[] = tickers.map((ticker, index) => {
      if (index === 0) {
        return {
          label: `${ticker} 深度研究报告`,
          description: '综合财报、竞争格局、估值与核心风险',
          prompt: `请写一份 ${ticker} 深度投资研究报告，结合最新财报、电话会与权威消息说明投资结论与主要风险`,
          report: true,
        };
      }
      if (index === 1) {
        return {
          label: `${primary} 对比 ${ticker}`,
          description: '营收增速、盈利能力、估值与技术面横向对比',
          prompt: `横向对比 ${primary} 与 ${ticker}：营收增长、利润率、估值水平与主要风险`,
        };
      }
      return {
        label: `${ticker} 综合分析`,
        description: '最新走势、基本面催化与关键价位风险',
        prompt: `分析一下 ${ticker} 的最新基本面、技术面、催化剂与主要风险`,
      };
    });
    const supplemental: ChatSuggestion[] = [
      {
        label: `${primary} 技术面与关键价位`,
        description: 'RSI、MACD、均线形态与支撑阻力扫描',
        prompt: `分析 ${primary} 的技术面形态、均线趋势、支撑阻力位与主要风险`,
      },
      {
        label: `${primary} 财报与估值拆解`,
        description: '营收增速、利润率变化与同行估值分位',
        prompt: `拆解 ${primary} 最新财报业绩、核心财务指标与当前估值水平`,
      },
      {
        label: `${primary} 近期消息与催化`,
        description: '梳理最新公告、事件催化及市场分歧',
        prompt: `汇总 ${primary} 近期重要新闻与事件催化，评估对股价的潜在影响`,
      },
    ];
    for (const extra of supplemental) {
      if (cards.length >= 4) break;
      cards.push(extra);
    }
    return cards;
  }
  return [
    { label: zh.chat.suggestions.nvdaLabel, description: 'RSI、MACD 与支撑阻力位拆解', prompt: zh.chat.suggestions.nvdaPrompt },
    { label: zh.chat.suggestions.compareLabel, description: '营收增速、估值与技术面强弱对比', prompt: zh.chat.suggestions.comparePrompt },
    { label: zh.chat.suggestions.teslaLabel, description: '近 24 小时关键催化及股价影响解读', prompt: zh.chat.suggestions.teslaPrompt },
    { label: zh.chat.suggestions.reportLabel, description: '结合 10-K/10-Q 与业绩电话会出具完整结论', prompt: zh.chat.suggestions.reportPrompt, report: true },
  ];
};
