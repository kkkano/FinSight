import { isRecord } from './shared';
import type { KlineData } from '../../../types';
import { CHART_TYPES, PRICE_CURRENCY_UNITS } from './types';
import type {
  SmartChartBlock, SmartChartData, SmartChartType, SmartChartOhlcPoint,
  SmartChartEvent, SmartChartBand, SmartChartSeries,
} from './types';

export function buildKlineSmartChartData(
  rows: KlineData[],
  valueMode: 'close' | 'return' = 'close',
): SmartChartData {
  const base = rows[0]?.close ?? 0;
  const values = rows.map((row) => {
    if (valueMode === 'return') {
      return base === 0 ? 0 : ((row.close - base) / base) * 100;
    }
    return row.close;
  });
  return {
    labels: rows.map((row) => row.time),
    values,
    ...(valueMode === 'return' ? { unit: '%' } : {}),
    ohlc: rows.map((row) => [row.open, row.close, row.low, row.high]),
    volume: rows.map((row) => row.volume ?? 0),
  };
}

const PRICE_LIKE_INLINE_TYPES = new Set<SmartChartType>([
  'candlestick',
  'price_volume',
  'rs_line',
  'valuation_band',
  'drawdown',
]);

const PRICE_TYPE_ALIASES: Record<string, SmartChartType> = {
  kline: 'candlestick',
  ohlc: 'candlestick',
  line_price: 'line',
};

const PRICE_LIKE_LINE_TITLE = /(?:股价|价格走势|收盘价|行情|stock\s*price|price\s*(?:trend|history|chart)|clos(?:e|ing)\s*price)/i;
const PRICE_LIKE_SERIES_NAME = /^(?:股价|价格|收盘价|行情|stock\s*price|price|close|closing\s*price)$/i;
/**
 * legacy-only：仅无 blocks 的旧历史解析 `<chart>` / `<chart_ref>` 协议。
 * 新研究图表只消费 ResearchArtifactView 的结构化产物。
 */
export function parseSmartChartBlocks(content: string): SmartChartBlock[] {
  const blocks: SmartChartBlock[] = [];

  // Match <chart type="..." title="...">JSON</chart>
  const inlineRegex = /<chart\s+([^>]*)>([\s\S]*?)<\/chart>/g;
  for (const match of content.matchAll(inlineRegex)) {
    const attrs = match[1];
    const json = match[2].trim();
    const rawType = extractAttr(attrs, 'type');
    const type = normalizeSmartChartType(rawType);
    const title = extractAttr(attrs, 'title') ?? '';
    if (!type) continue;
    const symbol = extractAttr(attrs, 'symbol') ?? extractAttr(attrs, 'ticker') ?? extractInlineSymbol(json);
    const normalizedRawType = rawType?.trim().toLowerCase();
    blocks.push({
      mode: 'inline',
      type,
      title,
      dataJson: json,
      priceLike: normalizedRawType === 'line_price'
        || PRICE_LIKE_INLINE_TYPES.has(type)
        || (type === 'line' && hasInlinePriceSemantics(title, json)),
      ...(symbol ? { symbol: symbol.trim().toUpperCase() } : {}),
    });
  }

  // Match <chart_ref type="..." source="..." fields="..." title="..."/>
  const refRegex = /<chart_ref\s+([^>]*?)\/>/g;
  for (const match of content.matchAll(refRegex)) {
    const attrs = match[1];
    const type = normalizeSmartChartType(extractAttr(attrs, 'type'));
    const title = extractAttr(attrs, 'title') ?? '';
    const source = extractAttr(attrs, 'source') ?? '';
    const fields = extractAttr(attrs, 'fields') ?? '';
    if (!type) continue;
    const asOf = extractAttr(attrs, 'as_of') ?? extractAttr(attrs, 'asOf');
    blocks.push({ mode: 'ref', type, title, source, fields, asOf });
  }

  // 每条消息最多渲染 4 张 SmartChart，避免聊天气泡过长。
  return blocks.slice(0, 4);
}

/**
 * legacy-only：清理旧历史正文的 <chart> / <chart_ref> 协议标记。
 */
export function stripSmartChartTags(content: string): string {
  return content
    .replace(/<chart\s+[^>]*>[\s\S]*?<\/chart>/g, '')
    .replace(/<chart_ref\s+[^>]*?\/>/g, '')
    .trim();
}

/** legacy-only：流式阶段直接返回原文，旧图表标记只在历史消息落定后清理。 */
export function getRenderableMessageContent(content: string, isStreaming: boolean = false): string {
  if (isStreaming) return content;
  return stripSmartChartTags(content.replace(/\[CHART:[^\]]+\]/g, ''));
}

function extractAttr(attrs: string, name: string): string | undefined {
  const regex = new RegExp(`${name}=["']([^"']*)["']`);
  const match = attrs.match(regex);
  return match?.[1];
}

function isSmartChartType(value: string | undefined): value is SmartChartType {
  return typeof value === 'string' && (CHART_TYPES as readonly string[]).includes(value);
}

function normalizeSmartChartType(value: string | undefined): SmartChartType | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (isSmartChartType(normalized)) return normalized;
  return PRICE_TYPE_ALIASES[normalized] ?? null;
}

function extractInlineSymbol(json: string): string | undefined {
  try {
    const value: unknown = JSON.parse(json);
    if (!isRecord(value)) return undefined;
    const symbol = value.symbol ?? value.ticker;
    return typeof symbol === 'string' && symbol.trim() ? symbol : undefined;
  } catch {
    return undefined;
  }
}

function hasInlinePriceSemantics(title: string, json: string): boolean {
  if (PRICE_LIKE_LINE_TITLE.test(title.trim())) return true;
  try {
    const value: unknown = JSON.parse(json);
    if (!isRecord(value)) return false;
    const unit = typeof value.unit === 'string' ? value.unit.trim().toLowerCase() : '';
    if (PRICE_CURRENCY_UNITS.has(unit)) return true;
    const names = [value.name, value.series_name, value.metric];
    if (Array.isArray(value.series)) {
      names.push(...value.series.map((item) => (isRecord(item) ? item.name : undefined)));
    }
    return names.some((name) => typeof name === 'string' && PRICE_LIKE_SERIES_NAME.test(name.trim()));
  } catch {
    return false;
  }
}

/** legacy-only：旧正文图表的价格语义分流，不用于研究 artifact。 */
export function isPriceLikeInlineBlock(block: SmartChartBlock): boolean {
  return block.mode === 'inline' && (block.priceLike === true || PRICE_LIKE_INLINE_TYPES.has(block.type));
}

export interface RealPriceChartRequest {
  ticker: string;
  chartType: 'candlestick' | 'line';
  valueMode: 'close';
}

/** legacy-only：旧正文标记使用真实行情兼容路径；新研究块不得调用。 */
export function resolveRealPriceChartRequest(
  block: SmartChartBlock,
  tickerCandidates: string[],
): RealPriceChartRequest | null {
  if (!isPriceLikeInlineBlock(block)) return null;
  const ticker = String(block.symbol || tickerCandidates[0] || '').trim().toUpperCase();
  if (!ticker) return null;
  return {
    ticker,
    chartType: block.type === 'candlestick' || block.type === 'price_volume' ? 'candlestick' : 'line',
    valueMode: 'close',
  };
}

export function getSmartChartProvenance(block: SmartChartBlock) {
  return {
    synthetic: block.mode === 'inline',
    source: block.mode === 'ref' ? block.source : undefined,
    asOf: block.asOf,
  };
}

function toChartNumber(value: unknown): number {
  return toOptionalNumber(value) ?? 0;
}

function toOptionalNumber(value: unknown): number | undefined {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim() !== ''
      ? Number(value)
      : NaN;
  return Number.isFinite(numeric) ? numeric : undefined;
}

function toStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.map(String);
}

function toNumberArray(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map(toChartNumber);
}

function toOhlcArray(value: unknown): SmartChartOhlcPoint[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const rows: SmartChartOhlcPoint[] = [];
  for (const row of value) {
    if (!Array.isArray(row) || row.length < 4) return undefined;
    rows.push([
      toChartNumber(row[0]),
      toChartNumber(row[1]),
      toChartNumber(row[2]),
      toChartNumber(row[3]),
    ]);
  }

  return rows.length > 0 ? rows : undefined;
}

function toSeriesArray(value: unknown): SmartChartSeries[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const series = value.flatMap((entry, index): SmartChartSeries[] => {
    if (!isRecord(entry)) return [];
    const values = toNumberArray(entry.values);
    if (!values?.length) return [];

    const rawName = entry.name;
    const rawUnit = entry.unit;
    return [{
      name: typeof rawName === 'string' && rawName.trim() ? rawName : `Series ${index + 1}`,
      values,
      ...(typeof rawUnit === 'string' ? { unit: rawUnit } : {}),
    }];
  });

  return series.length > 0 ? series : undefined;
}

function toBandArray(value: unknown): SmartChartBand[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const bands = value.flatMap((entry, index): SmartChartBand[] => {
    if (!isRecord(entry)) return [];
    const values = toNumberArray(entry.values);
    if (!values?.length) return [];

    const rawName = entry.name;
    return [{
      name: typeof rawName === 'string' && rawName.trim() ? rawName : `Band ${index + 1}`,
      values,
    }];
  });

  return bands.length > 0 ? bands : undefined;
}

function toEventArray(value: unknown): SmartChartEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const events = value.flatMap((entry): SmartChartEvent[] => {
    if (!isRecord(entry)) return [];

    const rawLabel = entry.label ?? entry.name ?? entry.title;
    if (rawLabel === undefined || rawLabel === null) return [];

    const rawDate = entry.date ?? entry.ts ?? entry.time;
    const rawKind = entry.kind ?? entry.type;
    const index = toOptionalNumber(entry.index);
    const eventValue = toOptionalNumber(entry.value);

    return [{
      label: String(rawLabel),
      ...(typeof rawDate === 'string' || typeof rawDate === 'number' ? { date: String(rawDate) } : {}),
      ...(index !== undefined ? { index } : {}),
      ...(eventValue !== undefined ? { value: eventValue } : {}),
      ...(typeof rawKind === 'string' ? { kind: rawKind } : {}),
    }];
  });

  return events.length > 0 ? events : undefined;
}

export function parseInlineData(json: string): SmartChartData | null {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isRecord(parsed)) return null;

    const labels = toStringArray(parsed.labels);
    const ohlc = toOhlcArray(parsed.ohlc);
    const series = toSeriesArray(parsed.series);
    const parsedValues = toNumberArray(parsed.values);
    const values = parsedValues?.length ? parsedValues : ohlc?.map((row) => row[1]) ?? series?.[0]?.values;

    if (!labels?.length || !values?.length) return null;

    const unit = typeof parsed.unit === 'string' ? parsed.unit : undefined;
    const volume = toNumberArray(parsed.volume);
    const bands = toBandArray(parsed.bands);
    const events = toEventArray(parsed.events);

    return {
      labels,
      values,
      ...(unit ? { unit } : {}),
      ...(series ? { series } : {}),
      ...(ohlc ? { ohlc } : {}),
      ...(volume?.length ? { volume } : {}),
      ...(bands ? { bands } : {}),
      ...(events ? { events } : {}),
    };
  } catch {
    return null;
  }
}
