import { useEffect, useMemo, useState } from 'react';
import ReactECharts from '../EChart';

import { apiClient } from '../../../api/client';
import { useChartTheme } from '../../../hooks/useChartTheme';
import { useDashboardSnapshot } from '../../../hooks/useDashboardData';
import { applyPredictionOverlay } from '../PredictionOverlay';
import { SourceBadge } from '../../ui/SourceBadge';
import {
  loadPredictionOverlay,
  type PredictionOverlay,
} from '../../../types/chartPrediction';
import type { SmartChartBlock, SmartChartData } from './types';
import { getSmartChartProvenance, isPriceLikeInlineBlock, parseInlineData } from './parse';
import { resolveRefData } from './references';
import { buildOption, getSmartChartRenderer } from './options';

interface SmartChartRendererProps {
  block: SmartChartBlock;
  /** 真实行情输入；传入时优先于 store 中的 ref 数据。 */
  marketSeries?: SmartChartData;
  /** 已由调用方取得并白名单解析的 AI 标注。 */
  predictionOverlay?: PredictionOverlay | null;
  /** 深链只携带 id；组件通过受鉴权 API 读取完整标注。 */
  predictionId?: string | null;
  /** 侧栏及放大视图填满调用方提供的高度。 */
  fillContainer?: boolean;
  /** 调用方已有行情标题时避免重复显示。 */
  showTitle?: boolean;
  /** 调用方已筛选周期时，初始展示完整区间。 */
  fullRange?: boolean;
}

export function SmartChartRenderer({
  block,
  marketSeries,
  predictionOverlay,
  predictionId,
  fillContainer = false,
  showTitle = true,
  fullRange = false,
}: SmartChartRendererProps) {
  const theme = useChartTheme();
  const dashboardData = useDashboardSnapshot();
  const [remotePrediction, setRemotePrediction] = useState<PredictionOverlay | null>(null);
  const [predictionUnavailable, setPredictionUnavailable] = useState(false);
  const [overlayEnabled, setOverlayEnabled] = useState(true);

  useEffect(() => {
    setOverlayEnabled(true);
    setPredictionUnavailable(false);
    setRemotePrediction(null);
    if (!predictionId || predictionOverlay) return;

    let cancelled = false;
    loadPredictionOverlay(predictionId, block.symbol, apiClient.getPrediction)
      .then((result) => {
        if (cancelled) return;
        if (result.status === 'unavailable') {
          setPredictionUnavailable(true);
          return;
        }
        setRemotePrediction(result.overlay);
      });

    return () => {
      cancelled = true;
    };
  }, [block.symbol, predictionId, predictionOverlay]);

  const effectivePrediction = overlayEnabled
    ? (predictionOverlay ?? remotePrediction)
    : null;

  const chart = useMemo(() => {
    // 防御性边界：即使调用方忘了分流，模型生成的价格数组也绝不进入 ECharts。
    if (isPriceLikeInlineBlock(block)) return null;
    let data: SmartChartData | null = null;

    if (block.mode === 'inline' && block.dataJson) {
      data = parseInlineData(block.dataJson);
    } else if (block.mode === 'ref') {
      data = marketSeries ?? resolveRefData(
          block.source ?? '',
          block.fields ?? '',
          dashboardData,
        );
    }

    if (!data) return null;
    const marketOption = buildOption(block.type, data, block.title, theme);
    if (!marketOption) return null;
    const option = block.mode === 'ref'
      ? applyPredictionOverlay(marketOption, effectivePrediction, data.labels)
      : marketOption;
    if (fullRange && Array.isArray(option.dataZoom)) {
      option.dataZoom = option.dataZoom.map((zoom) => ({ ...zoom, start: 0, end: 100 }));
    }
    return {
      option: showTitle ? option : { ...option, title: { show: false } },
      renderer: getSmartChartRenderer(block.type, data),
    };
  }, [block, dashboardData, effectivePrediction, fullRange, marketSeries, showTitle, theme]);

  if (!chart) return null;

  const height = block.type === 'price_volume' ? 340 : block.type === 'pie' ? 220 : 200;
  const provenance = getSmartChartProvenance(block);
  const sourceMeta = block.mode === 'ref' && block.source
    ? dashboardData?.meta?.[block.source]
    : undefined;

  return (
    <div className={fillContainer ? 'flex h-full min-h-0 flex-col' : 'my-3 rounded-lg border border-t-border bg-t-card p-3'}>
      <div className="mb-2 flex min-h-5 shrink-0 flex-wrap items-center justify-end gap-x-3 gap-y-1">
        <SourceBadge
          synthetic={provenance.synthetic}
          source={sourceMeta?.provider ?? provenance.source}
          asOf={provenance.asOf ?? sourceMeta?.as_of}
          degraded={sourceMeta?.fallback_used}
          className="!font-sans !text-xs !text-t-text2"
        />
        {effectivePrediction && (
          <button
            type="button"
            className="inline-flex min-h-7 items-center rounded px-2 text-xs text-t-warning hover:bg-t-warning/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-t-accent"
            onClick={() => setOverlayEnabled(false)}
            title="关闭 AI 标注；真实行情不会重新请求或改变"
          >
            AI标注 · 关闭
          </button>
        )}
        {!effectivePrediction && (remotePrediction || predictionOverlay) && (
          <button
            type="button"
            className="inline-flex min-h-7 items-center rounded px-2 text-xs text-t-text2 hover:bg-t-hover hover:text-t-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-t-accent"
            onClick={() => setOverlayEnabled(true)}
          >
            AI标注 · 开启
          </button>
        )}
        {predictionUnavailable && (
          <span className="text-xs text-t-warning">AI 标注暂不可用</span>
        )}
      </div>
      <div className={fillContainer ? 'min-h-0 flex-1' : undefined}>
        <ReactECharts
          option={chart.option}
          style={{ width: '100%', height: fillContainer ? '100%' : height }}
          opts={{ renderer: chart.renderer }}
          notMerge
          lazyUpdate
        />
      </div>
    </div>
  );
}

export default SmartChartRenderer;
