/**
 * 聊天内嵌专业金融图表主题令牌（对齐纯黑 / 纯白阅读体验与国际/A股涨跌配色）。
 */

export const CHART_FONT_FAMILY =
  "Geist, 'PingFang SC', 'Noto Sans SC', 'Microsoft YaHei UI', -apple-system, BlinkMacSystemFont, sans-serif";

export interface FinancialChartTheme {
  dark: boolean;
  background: string;
  solid: string;
  fg: string;
  copy: string;
  muted: string;
  faint: string;
  border: string;
  grid: string;
  up: string;
  down: string;
  downSoft: string;
  primaryLine: string;
  primaryAreaTop: string;
  primaryAreaBottom: string;
  indicatorAmber: string;
  accent: string;
  teal: string;
  violet: string;
  palette: string[];
}

export function getFinancialChartTheme(dark: boolean, convention: 'intl' | 'cn' = 'intl'): FinancialChartTheme {
  const green = dark ? '#4cc38a' : '#0f7a44';
  const red = dark ? '#ff7a7a' : '#c92a2a';
  const up = convention === 'cn' ? red : green;
  const down = convention === 'cn' ? green : red;

  if (dark) {
    return {
      dark: true,
      background: '#000000',
      solid: '#101011',
      fg: '#f5f5f5',
      copy: '#e4e4e4',
      muted: '#a5a5a7',
      faint: '#939396',
      border: '#29292b',
      grid: 'rgba(255,255,255,0.08)',
      up,
      down,
      downSoft: 'rgba(255,122,122,0.14)',
      primaryLine: '#f5f5f5',
      primaryAreaTop: 'rgba(245,245,245,0.14)',
      primaryAreaBottom: 'rgba(245,245,245,0.0)',
      indicatorAmber: '#e2b677',
      accent: '#8dbdff',
      teal: '#4cc9d8',
      violet: '#ad91ff',
      palette: ['#f5f5f5', '#e2b677', '#8dbdff', '#4cc9d8', '#ad91ff', '#4cc38a', '#ff7a7a'],
    };
  }

  return {
    dark: false,
    background: '#ffffff',
    solid: '#ffffff',
    fg: '#101011',
    copy: '#242426',
    muted: '#5c5c60',
    faint: '#6e6e73',
    border: '#e5e5e7',
    grid: 'rgba(16,16,17,0.08)',
    up,
    down,
    downSoft: 'rgba(201,42,42,0.10)',
    primaryLine: '#101011',
    primaryAreaTop: 'rgba(16,16,17,0.10)',
    primaryAreaBottom: 'rgba(16,16,17,0.0)',
    indicatorAmber: '#95570c',
    accent: '#1959a8',
    teal: '#0b6e7f',
    violet: '#6741d9',
    palette: ['#101011', '#95570c', '#1959a8', '#0b6e7f', '#6741d9', '#0f7a44', '#c92a2a'],
  };
}
