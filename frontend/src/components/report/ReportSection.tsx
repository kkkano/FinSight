import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { normalizeMarkdown, remarkFixCjkStrong } from '../../utils/markdown';
import type { ReportSection as ReportSectionType, ReportContent, Citation } from '../../types/index';
import { ChevronDown, ChevronUp, BarChart2 } from 'lucide-react';
import ReactECharts from '../charts/EChart';
import type { ChartTheme } from '../../hooks/useChartTheme';
import { useChartTheme } from '../../hooks/useChartTheme';
import { buildChartOption } from './ReportUtils';

const markdownPlugins = [remarkGfm, remarkFixCjkStrong];

const patchAxisTheme = (axis: any, chartTheme: ChartTheme): any => {
  if (!axis) return axis;
  if (Array.isArray(axis)) {
    return axis.map((item) => patchAxisTheme(item, chartTheme));
  }
  return {
    ...axis,
    axisLine: {
      ...(axis.axisLine || {}),
      lineStyle: {
        ...((axis.axisLine || {}).lineStyle || {}),
        color: (((axis.axisLine || {}).lineStyle || {}).color) || chartTheme.border,
      },
    },
    splitLine: {
      ...(axis.splitLine || {}),
      lineStyle: {
        ...((axis.splitLine || {}).lineStyle || {}),
        color: (((axis.splitLine || {}).lineStyle || {}).color) || chartTheme.grid,
      },
    },
    axisLabel: {
      ...(axis.axisLabel || {}),
      color: (axis.axisLabel || {}).color || chartTheme.textSecondary,
    },
  };
};

const applyChartTheme = (option: any, chartTheme: ChartTheme): any => {
  if (!option) return option;
  return {
    ...option,
    textStyle: {
      ...(option.textStyle || {}),
      color: (option.textStyle || {}).color || chartTheme.text,
    },
    tooltip: {
      ...(option.tooltip || {}),
      backgroundColor: (option.tooltip || {}).backgroundColor || chartTheme.tooltipBackground,
      borderColor: (option.tooltip || {}).borderColor || chartTheme.tooltipBorder,
      textStyle: {
        ...((option.tooltip || {}).textStyle || {}),
        color: (((option.tooltip || {}).textStyle || {}).color) || chartTheme.tooltipText,
      },
    },
    legend: option.legend
      ? {
          ...option.legend,
          textStyle: {
            ...((option.legend || {}).textStyle || {}),
            color: (((option.legend || {}).textStyle || {}).color) || chartTheme.textSecondary,
          },
        }
      : option.legend,
    xAxis: patchAxisTheme(option.xAxis, chartTheme),
    yAxis: patchAxisTheme(option.yAxis, chartTheme),
  };
};

/* ------------------------------------------------------------------ */
/*  SectionRenderer                                                    */
/* ------------------------------------------------------------------ */

export interface ReportSectionProps {
  section: ReportSectionType;
  isOpen: boolean;
  isActive: boolean;
  anchorPrefix: string;
  onToggle: () => void;
  citationMap: Map<string, Citation>;
  onCitationJump: (ref: string) => void;
}

export const ReportSection: React.FC<ReportSectionProps> = ({
  section,
  isOpen,
  isActive,
  anchorPrefix,
  onToggle,
  citationMap,
  onCitationJump,
}) => {
  const chartTheme = useChartTheme();
  const sectionId = `${anchorPrefix}-section-${section.order}`;
  const agentName = (section as any).agent_name;
  const dataSources: string[] = (section as any).data_sources || [];
  const hasError = (section as any).error;
  const status = (section as any).status;

  return (
    <div
      id={sectionId}
      data-report-anchor={anchorPrefix}
      data-section-order={section.order}
      className={`border ${hasError ? 'border-t-warning/50' : 'border-t-border'} rounded-xl overflow-hidden bg-t-surface shadow-sm transition-all ${isActive ? 'ring-1 ring-t-accent/40' : ''}`}
    >
      <button
        onClick={onToggle}
        className={`w-full flex items-center justify-between px-4 py-3 ${hasError ? 'bg-t-warning/10' : 'bg-t-bg2/70'} hover:bg-t-hover transition-colors`}
      >
        <div className="flex items-center gap-3">
          <span className={`h-6 w-6 rounded-full ${hasError ? 'bg-t-warning/15 text-t-warning' : 'bg-t-accent/15 text-t-accent'} flex items-center justify-center text-xs font-bold`}>
            {section.order}
          </span>
          <div className="text-left">
            <h3 className="text-sm font-semibold text-t-text">{section.title}</h3>
            {agentName && (
              <div className="flex items-center gap-2 mt-0.5">
                <span className="text-2xs px-1.5 py-0.5 rounded bg-t-bg2 border border-t-border text-t-text2">
                  {agentName}
                </span>
                {status === 'not_run' && (
                  <span className="text-2xs px-1.5 py-0.5 rounded bg-t-bg2 text-t-text3">
                    未运行
                  </span>
                )}
                {dataSources.length > 0 && (
                  <span className="text-2xs text-t-text3">
                    · {dataSources.join(', ')}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {isOpen ? <ChevronUp size={16} className="text-t-text3" /> : <ChevronDown size={16} className="text-t-text3" />}
      </button>

      <div
        className={`grid transition-all duration-300 ease-out ${isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
      >
        <div className="overflow-hidden">
          <div className="p-4 bg-t-surface space-y-4">
            {section.contents.map((content: ReportContent, idx: number) => {
              const chartTitle = content.metadata?.title || '未命名图表';
              const imageUrl = typeof content.content === 'string' ? content.content : content.content?.url;
              const imageAlt = content.metadata?.title || content.content?.alt || '报告配图';
              const chartOption = content.type === 'chart' ? buildChartOption(content) : null;
              const themedChartOption = chartOption ? applyChartTheme(chartOption, chartTheme) : null;
              const citations = content.citation_refs || [];

              return (
                <div key={idx} className="text-sm text-t-text2">
                  {content.type === 'text' && (
                    <div className="fs-prose leading-relaxed prose prose-sm dark:prose-invert max-w-none">
                      <ReactMarkdown remarkPlugins={markdownPlugins}>{normalizeMarkdown(String(content.content || ''))}</ReactMarkdown>
                    </div>
                  )}

                  {content.type === 'chart' && (
                    <div className="bg-t-bg2/60 p-3 rounded-lg border border-t-border">
                      {themedChartOption ? (
                        <ReactECharts
                          option={themedChartOption}
                          style={{ height: 260, width: '100%' }}
                          notMerge
                          lazyUpdate
                        />
                      ) : (
                        <div className="h-[260px] flex items-center justify-center text-t-text3 flex-col">
                          <BarChart2 size={32} className="mb-2 opacity-60" />
                          <span className="text-xs font-semibold text-t-text2">
                            图表：{chartTitle}
                          </span>
                          <span className="text-[11px] text-t-text3 mt-1">暂无可渲染的图表配置</span>
                        </div>
                      )}
                    </div>
                  )}

                  {content.type === 'table' && (
                    <div className="overflow-x-auto rounded-lg border border-t-border">
                      <table className="min-w-full divide-y divide-t-border">
                        <thead className="bg-t-bg2">
                          <tr>
                            {content.content.headers?.map((h: string, i: number) => (
                              <th key={i} className="px-3 py-2 text-left text-[11px] font-semibold text-t-text3 tracking-wider">{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="bg-t-surface divide-y divide-t-divider">
                          {content.content.rows?.map((row: string[], rI: number) => (
                            <tr key={rI} className="hover:bg-t-hover/60 transition-colors">
                              {row.map((cell, cI) => (
                                <td key={cI} className="px-3 py-2 whitespace-nowrap text-xs text-t-text2">{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {content.type === 'image' && imageUrl && (
                    <div className="overflow-hidden rounded-lg border border-t-border">
                      <img src={imageUrl} alt={imageAlt} className="w-full h-auto" />
                    </div>
                  )}

                  {citations.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {citations.map((ref) => {
                        const citation = citationMap.get(ref);
                        return (
                          <button
                            key={ref}
                            type="button"
                            onClick={() => onCitationJump(ref)}
                            className="px-2 py-0.5 rounded-full border border-t-border bg-t-bg2 text-[11px] text-t-text2 hover:border-t-accent hover:text-t-accent transition"
                            title={citation?.title || ref}
                          >
                            {citation?.source_id || ref}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
