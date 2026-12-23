import type { ECharts } from 'echarts';
import type { ResearchArtifact } from '../../../types/runtime';
import { getFinancialChartTheme } from './theme';

export type ChartRendererType = 'svg' | 'canvas';

export const RENDERER_THRESHOLDS = {
  maxSvgRows: 1500,
  maxSvgPrimitives: 3000,
  maxSvgHeatmapCells: 400,
  maxSvgScatterPoints: 800,
} as const;

/**
 * 综合总图元估算、图表类型与显式 spec.renderer 决定使用 SVG 或 Canvas。
 * 常规聊天图表默认 SVG 以获得任意缩放清晰度与矢量导出；超高密度图元自动切换 Canvas。
 */
export function selectChartRenderer(artifact: ResearchArtifact, visibleRowsCount?: number): ChartRendererType {
  const spec = artifact.spec as Record<string, unknown> | undefined;
  const requested = spec?.renderer;
  if (requested === 'svg' || requested === 'canvas') {
    return requested;
  }

  const rows = Array.isArray(artifact.data?.rows) ? artifact.data.rows : [];
  const rowCount = typeof visibleRowsCount === 'number' ? visibleRowsCount : rows.length;
  const series = Array.isArray(spec?.series) ? spec.series : [];
  const seriesCount = Math.max(1, series.length);
  const chartType = String(spec?.chart_type || 'line');

  if (chartType === 'heatmap') {
    return rowCount > RENDERER_THRESHOLDS.maxSvgHeatmapCells ? 'canvas' : 'svg';
  }
  if (chartType === 'scatter') {
    return rowCount * seriesCount > RENDERER_THRESHOLDS.maxSvgScatterPoints ? 'canvas' : 'svg';
  }
  if (rowCount > RENDERER_THRESHOLDS.maxSvgRows) {
    return 'canvas';
  }
  if (rowCount * seriesCount > RENDERER_THRESHOLDS.maxSvgPrimitives) {
    return 'canvas';
  }
  return 'svg';
}

/**
 * 为 ECharts SVG 导出字符串补齐当前主题纯黑/纯白背景，确保独立打开清晰可读。
 */
export function exportEChartSvgString(
  chart: ECharts,
  dark: boolean,
  convention: 'intl' | 'cn' = 'intl',
): string | null {
  const maybeRender = chart as unknown as { renderToSVGString?: () => string };
  if (typeof maybeRender.renderToSVGString !== 'function') return null;
  const raw = maybeRender.renderToSVGString();
  if (!raw || !raw.includes('<svg')) return null;
  const theme = getFinancialChartTheme(dark, convention);
  return raw.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => {
    let next = full;
    if (!/\bxmlns\s*=/i.test(attrs)) {
      next = next.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    }
    const styleBg = `background:${theme.background}`;
    if (/\bstyle\s*=\s*"([^"]*)"/i.test(next)) {
      return next.replace(/\bstyle\s*=\s*"([^"]*)"/i, `style="$1;${styleBg}"`);
    }
    return next.replace(/>$/, ` style="${styleBg}">`);
  });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] || 'application/octet-stream';
  const isBase64 = Boolean(match[2]);
  const payload = match[3] || '';
  if (!isBase64) {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

/**
 * 无论 ECharts 当前使用 SVG 还是 Canvas 渲染器，始终输出真正的二进制 PNG Blob（PNG 魔数）。
 */
export async function exportEChartPngBlob(
  chart: ECharts,
  renderer: ChartRendererType,
  dark: boolean,
  convention: 'intl' | 'cn' = 'intl',
  pixelRatio = 2,
): Promise<Blob | null> {
  const theme = getFinancialChartTheme(dark, convention);
  if (renderer === 'canvas') {
    const dataUrl = chart.getDataURL({
      type: 'png',
      pixelRatio,
      backgroundColor: theme.background,
    });
    if (dataUrl.startsWith('data:image/png')) {
      return dataUrlToBlob(dataUrl);
    }
  }

  const svg = exportEChartSvgString(chart, dark, convention);
  if (!svg) {
    const fallbackUrl = chart.getDataURL({
      type: 'png',
      pixelRatio,
      backgroundColor: theme.background,
    });
    return fallbackUrl.startsWith('data:image/png') ? dataUrlToBlob(fallbackUrl) : null;
  }

  const width = Math.max(1, Math.round(chart.getWidth() || 720));
  const height = Math.max(1, Math.round(chart.getHeight() || 360));
  const svgWithDims = svg.replace(/<svg\b([^>]*)>/i, (full, attrs: string) => {
    let next = full;
    if (!/\bwidth\s*=/i.test(attrs)) {
      next = next.replace('<svg', `<svg width="${width}"`);
    }
    if (!/\bheight\s*=/i.test(attrs)) {
      next = next.replace('<svg', `<svg height="${height}"`);
    }
    return next;
  });

  const url = URL.createObjectURL(new Blob([svgWithDims], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err);
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.scale(pixelRatio, pixelRatio);
    ctx.drawImage(image, 0, 0, width, height);
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/png');
    });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
