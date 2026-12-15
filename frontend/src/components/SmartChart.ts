/** 旧消息图表、看板和右侧行情面板的公共入口。 */
export { default, SmartChartRenderer } from './charts/smart/Renderer';
export type * from './charts/smart/types';
export type { RealPriceChartRequest } from './charts/smart/parse';
export {
  buildKlineSmartChartData, getRenderableMessageContent, getSmartChartProvenance,
  isPriceLikeInlineBlock, parseSmartChartBlocks, resolveRealPriceChartRequest, stripSmartChartTags,
} from './charts/smart/parse';
export { buildLineOption } from './charts/smart/basic';
export { buildCandlestickOption, buildPriceVolumeOption } from './charts/smart/market';
export { formatSmartChartValue } from './charts/smart/shared';
export { getSmartChartRenderer } from './charts/smart/options';
