

export function observedMessageTickers(message?: {
  tickers?: string[];
  thinking?: Array<{ result?: Record<string, unknown> }>;
  report?: { ticker?: string | null } | null;
}): string[] {
  const fromThinking = (message?.thinking ?? []).flatMap((step) => {
    const result = step.result ?? {};
    const payload = result.payload && typeof result.payload === 'object' ? result.payload as Record<string, unknown> : result;
    const inputs = payload.inputs && typeof payload.inputs === 'object' ? payload.inputs as Record<string, unknown> : {};
    return [inputs.ticker, inputs.symbol].filter((item): item is string => typeof item === 'string');
  });
  const reportTicker = typeof message?.report?.ticker === 'string' && message.report.ticker.trim()
    ? message.report.ticker.split(',').map((ticker) => ticker.trim().toUpperCase())
    : [];
  const tickers = [...(message?.tickers ?? []), ...fromThinking, ...reportTicker]
    .filter((value) => typeof value === 'string').map((value) => value.trim().toUpperCase());
  return [...new Set(tickers)].filter((ticker) => ticker && ticker !== 'RESEARCH');
}
