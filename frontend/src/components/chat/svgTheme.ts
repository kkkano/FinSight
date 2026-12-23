/**
 * SVG 自由图解语义主题变量注入器。
 * 仅在根 <svg> 注入受控的静态 :root 颜色变量与字体栈，供 Blob <img> 隔离展示和独立下载复用。
 */

export type SvgThemeMode = 'dark' | 'light';

export const SVG_FONT_STACK =
  "Geist, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif";

export const SVG_THEME_TOKENS: Record<SvgThemeMode, Record<string, string>> = {
  dark: {
    '--svg-fg': '#f5f5f5',
    '--svg-copy': '#e4e4e4',
    '--svg-muted': '#a5a5a7',
    '--svg-line': '#2c2c2e',
    '--svg-surface': '#000000',
    '--svg-card': '#101011',
    '--svg-accent': '#8dbdff',
    '--svg-amber': '#e2b677',
    '--svg-teal': '#4cc9d8',
    '--svg-violet': '#ad91ff',
    '--svg-up': '#4cc38a',
    '--svg-down': '#ff7a7a',
  },
  light: {
    '--svg-fg': '#101011',
    '--svg-copy': '#242426',
    '--svg-muted': '#5c5c60',
    '--svg-line': '#e5e5e7',
    '--svg-surface': '#ffffff',
    '--svg-card': '#f6f6f7',
    '--svg-accent': '#1959a8',
    '--svg-amber': '#95570c',
    '--svg-teal': '#0b6e7f',
    '--svg-violet': '#6741d9',
    '--svg-up': '#0f7a44',
    '--svg-down': '#c92a2a',
  },
};

function buildThemeStyleBlock(theme: SvgThemeMode, includeBackground: boolean): string {
  const tokens = SVG_THEME_TOKENS[theme];
  const declarations = Object.entries(tokens)
    .map(([key, value]) => `${key}:${value}`)
    .join(';');
  const bgRule = includeBackground ? `svg{background:${tokens['--svg-surface']}}` : '';
  return `<style>:root{${declarations}}text,tspan{font-family:${SVG_FONT_STACK}}${bgRule}</style>`;
}

/**
 * 将后端已清洗的静态 SVG 注入当前深/浅主题变量表，生成适合 Blob <img> 或独立下载的完整 SVG 文档。
 */
export function materializeThemedSvg(
  sanitizedSvg: string,
  theme: SvgThemeMode,
  options?: { includeBackground?: boolean },
): string {
  const trimmed = sanitizedSvg.trim();
  const match = trimmed.match(/^<svg\b[^>]*>/i);
  if (!match) return trimmed;
  const openTag = match[0];
  const rest = trimmed.slice(openTag.length);
  const styleBlock = buildThemeStyleBlock(theme, options?.includeBackground ?? false);
  return `${openTag}${styleBlock}${rest}`;
}

/**
 * 为已清洗 SVG 解析标准 viewBox 宽高，供灯箱、PNG 导出及占位比例使用。
 */
export function parseSvgViewBox(svg: string): { width: number; height: number } | null {
  const match = svg.match(/\bviewBox\s*=\s*["']\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s+([+-]?[\d.]+)\s*["']/i);
  if (!match) return null;
  const width = Number(match[3]);
  const height = Number(match[4]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return { width, height };
}
