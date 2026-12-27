import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Maximize2, Table2, X } from 'lucide-react';
import type { ECharts } from 'echarts';
import EChart from '../charts/EChart';
import type { ResearchArtifact } from '../../types/runtime';
import { useStore } from '../../store/useStore';
import type { EvidenceItem, Message } from '../../types';
import { applyChatHandoff } from '../../hooks/useChatHandoff';
import { chartSources, formatChartTimestamp } from '../../utils/chartSources';
import { buildApiUrl } from '../../config/runtime';
import { buildAuthHeaders } from '../../api/http';
import styles from './ChatDesign.module.css';
import { artifactColumnLabel, artifactValueLabel, artifactMethodRows, buildArtifactPanels, expandNestedTableRows } from './ResearchArtifactView.utils';
import { SvgArtifactView } from './SvgArtifactView';
import {
  buildRegisteredChart,
  exportEChartPngBlob,
  exportEChartSvgString,
  filterArtifactRowsByRange,
  RANGE_LABELS,
  resolveCoveredRanges,
  selectChartRenderer,
  type ChartRangeKey,
} from './charts';

function exportRows(artifact: ResearchArtifact, rowsToExport?: Array<Record<string, unknown>>) {
  const sourceRows = rowsToExport ?? artifact.data?.rows;
  const rawRows = Array.isArray(sourceRows) ? sourceRows.filter((row) => row && typeof row === 'object') : [];
  const rawColumns = Array.from(new Set(rawRows.flatMap((row) => Object.keys(row))));
  const { rows, columns } = artifact.kind === 'table'
    ? expandNestedTableRows(rawRows, rawColumns)
    : { rows: rawRows, columns: rawColumns };
  const cell = (key: string, value: unknown) => {
    let text = value === null || value === undefined ? '' : artifactValueLabel(key, value);
    if (typeof value === 'string' && /^[=+@-]/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  };
  const data = [columns.map((col) => cell('', col)).join(','), ...rows.map((row) => columns.map((key) => cell(key, row[key])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + data], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = artifact.artifact_id + '.csv';
  anchor.click();
  URL.revokeObjectURL(url);
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

interface ArtifactProps { artifact: ResearchArtifact; sources?: EvidenceItem[]; message?: Message }

export function ResearchArtifactView({ artifact, sources = [], message }: ArtifactProps) {
  if (artifact.kind === 'svg') {
    return <SvgArtifactView artifact={artifact} sources={sources} />;
  }

  return <ChartOrTableArtifactView artifact={artifact} sources={sources} message={message} />;
}

function ChartOrTableArtifactView({ artifact, sources = [], message }: ArtifactProps) {
  const dark = useStore((state) => state.theme === 'dark');
  const convention = useStore((state) => state.colorConvention);
  const [showData, setShowData] = useState(artifact.kind === 'table');
  const [expanded, setExpanded] = useState(false);
  const [interval, setIntervalSelection] = useState<[number, number]>();

  const coveredRanges = useMemo(() => resolveCoveredRanges(artifact), [artifact]);
  const extendableRanges = useMemo<ChartRangeKey[]>(() => {
    const avail = artifact.spec?.available_ranges;
    if (!avail || Array.isArray(avail) || !Array.isArray(avail.extendable_ranges)) return [];
    const valid = new Set<ChartRangeKey>(['1mo', '3mo', '6mo', '1y', 'all']);
    return avail.extendable_ranges.filter((r): r is ChartRangeKey => valid.has(r as ChartRangeKey) && !coveredRanges.includes(r as ChartRangeKey));
  }, [artifact.spec?.available_ranges, coveredRanges]);

  const initialRange = useMemo<ChartRangeKey | undefined>(() => {
    const requested = artifact.spec?.default_range;
    if (requested && (coveredRanges.includes(requested) || requested === 'all')) return requested;
    // 未声明 default_range 时完整展示快照全部行，保持旧历史产物与全量区间对比 100% 兼容。
    return coveredRanges.length > 1 ? 'all' : undefined;
  }, [artifact.spec?.default_range, coveredRanges]);

  const [selectedRange, setSelectedRange] = useState<ChartRangeKey | undefined>(initialRange);
  const [extendedCache, setExtendedCache] = useState<Partial<Record<ChartRangeKey, Array<Record<string, unknown>>>>>({});
  const [extendingRange, setExtendingRange] = useState<ChartRangeKey | null>(null);
  const [rangeNotice, setRangeNotice] = useState<string>('');
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);

  const instance = useRef<ECharts | null>(null);
  const figure = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setSelectedRange(initialRange);
    setRangeNotice('');
    setCursorIndex(null);
  }, [artifact.artifact_id, initialRange]);

  useEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement as HTMLElement | null;
    const controls = () => Array.from(figure.current?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]') ?? []);
    controls()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setExpanded(false);
      }
      if (event.key !== 'Tab') return;
      const items = controls();
      const first = items[0];
      const last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [expanded]);

  const sourceRows = artifact.data?.rows;
  const rawRows = useMemo(
    () => (Array.isArray(sourceRows) ? sourceRows.filter((row) => row && typeof row === 'object') : []),
    [sourceRows],
  );
  const xKey = artifact.spec?.x || 'date';
  const displayStart = typeof artifact.metadata?.display_start === 'string' ? artifact.metadata.display_start : undefined;

  const visibleRows = useMemo(() => {
    if (selectedRange === 'all') {
      return filterArtifactRowsByRange(rawRows, xKey, 'all', displayStart);
    }
    if (selectedRange && extendedCache[selectedRange]) {
      return extendedCache[selectedRange]!;
    }
    if (selectedRange && coveredRanges.includes(selectedRange)) {
      return filterArtifactRowsByRange(rawRows, xKey, selectedRange, displayStart);
    }
    return rawRows;
  }, [rawRows, xKey, selectedRange, coveredRanges, extendedCache, displayStart]);

  const renderer = useMemo(() => selectChartRenderer(artifact, visibleRows.length), [artifact, visibleRows.length]);
  const option = useMemo(
    () => buildRegisteredChart(artifact, dark, convention, { rowsOverride: visibleRows }),
    [artifact, dark, convention, visibleRows],
  );
  const panels = useMemo(() => buildArtifactPanels(artifact, dark, convention), [artifact, dark, convention]);
  const { rows: tableRows, columns } = useMemo(() => {
    const rawColumns = Array.from(new Set(visibleRows.flatMap((row) => Object.keys(row)))).slice(0, 12);
    return artifact.kind === 'table'
      ? expandNestedTableRows(visibleRows, rawColumns)
      : { rows: visibleRows, columns: rawColumns };
  }, [artifact.kind, visibleRows]);
  const usedSources = chartSources(artifact.source_refs, sources);
  const sourceNames = [...new Set(usedSources.map((source) => source.name))].join('、');
  const timestamps = [...new Set(usedSources.flatMap((source) => source.timestamps))];
  const asOf =
    timestamps.join('、') ||
    formatChartTimestamp(
      typeof artifact.metadata?.as_of === 'string'
        ? artifact.metadata.as_of
        : typeof artifact.method?.as_of === 'string'
          ? artifact.method.as_of
          : undefined,
    );
  const code = typeof artifact.method?.code === 'string' ? artifact.method.code : '';
  const methodRows = artifactMethodRows({ ...(artifact.metadata ?? {}), ...(artifact.method ?? {}) });
  const windows = (artifact.spec?.annotations ?? []).filter((item) => item.start !== undefined && item.end !== undefined);
  const allRangeButtons = useMemo<ChartRangeKey[]>(() => {
    const list: ChartRangeKey[] = [...coveredRanges, ...extendableRanges];
    if (coveredRanges.length > 1 && !list.includes('all')) list.push('all');
    return list;
  }, [coveredRanges, extendableRanges]);

  const handleSelectRange = async (range: ChartRangeKey) => {
    setRangeNotice('');
    setCursorIndex(null);
    if (range === 'all' || coveredRanges.includes(range) || extendedCache[range]) {
      setSelectedRange(range);
      return;
    }
    // 超出快照覆盖范围：按原 Artifact 的 as_of 与口径发起只读补数，失败则保留原图并提示当前可用范围。
    const ticker = typeof artifact.metadata?.ticker === 'string' ? artifact.metadata.ticker : '';
    const originalAsOf = typeof artifact.metadata?.as_of === 'string'
      ? artifact.metadata.as_of
      : typeof artifact.metadata?.data_end === 'string'
        ? artifact.metadata.data_end
        : '';
    if (!ticker) {
      setRangeNotice(`当前快照仅覆盖 ${coveredRanges.map((r) => RANGE_LABELS[r]).join(' / ')}`);
      return;
    }
    setExtendingRange(range);
    try {
      const indicatorFields = (artifact.spec?.series ?? [])
        .map((s) => s.field)
        .filter((f) => /^ma\d+$/i.test(f));
      const authHeaders = await buildAuthHeaders('/api/execute/chart-range');
      const resp = await fetch(buildApiUrl('/api/execute/chart-range'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        credentials: 'include',
        body: JSON.stringify({
          ticker,
          period: range,
          as_of: originalAsOf || undefined,
          source: artifact.metadata?.source || artifact.metadata?.provider || undefined,
          price_basis: artifact.metadata?.price_basis || undefined,
          indicators: indicatorFields,
        }),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const payload = (await resp.json()) as { rows?: Array<Record<string, unknown>>; warning?: string };
      if (!Array.isArray(payload.rows) || payload.rows.length < 2) {
        throw new Error('empty_extended_rows');
      }
      setExtendedCache((prev) => ({ ...prev, [range]: payload.rows! }));
      setSelectedRange(range);
      if (payload.warning) setRangeNotice(payload.warning);
    } catch {
      setRangeNotice(`暂无法扩展至 ${RANGE_LABELS[range]}（已保留原快照范围：${coveredRanges.map((r) => RANGE_LABELS[r]).join(' / ')}）`);
    } finally {
      setExtendingRange(null);
    }
  };

  const handleChartKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!visibleRows.length) return;
    if (event.key === 'Escape') {
      setCursorIndex(null);
      instance.current?.dispatchAction({ type: 'hideTip' });
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const nextIdx =
      cursorIndex === null
        ? visibleRows.length - 1
        : event.key === 'ArrowLeft'
          ? Math.max(0, cursorIndex - 1)
          : Math.min(visibleRows.length - 1, cursorIndex + 1);
    setCursorIndex(nextIdx);
    instance.current?.dispatchAction({ type: 'showTip', seriesIndex: 0, dataIndex: nextIdx });
  };

  const cursorReadout = useMemo(() => {
    if (cursorIndex === null || !visibleRows[cursorIndex]) return '';
    const row = visibleRows[cursorIndex];
    const dateVal = String(row[xKey] ?? '').slice(0, 10);
    const parts = (artifact.spec?.series ?? []).map((item) => {
      const val = row[item.field];
      const formatted = typeof val === 'number' && Number.isFinite(val) ? val.toFixed(2) : '—';
      return `${item.name || item.field} ${formatted}${item.unit ? ` ${item.unit}` : ''}`;
    });
    return `${dateVal}：${parts.join('，')}`;
  }, [cursorIndex, visibleRows, xKey, artifact.spec?.series]);

  const handleDownloadSvg = () => {
    if (!instance.current) return;
    const svg = exportEChartSvgString(instance.current, dark, convention);
    if (!svg) return;
    triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${artifact.artifact_id}.svg`);
  };

  const handleDownloadPrimary = async () => {
    if (showData || !instance.current) {
      exportRows(artifact, visibleRows);
      return;
    }
    if (renderer === 'svg') {
      const svg = exportEChartSvgString(instance.current, dark, convention);
      if (svg) {
        triggerBlobDownload(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${artifact.artifact_id}.svg`);
        return;
      }
    }
    const pngBlob = await exportEChartPngBlob(instance.current, renderer, dark, convention);
    if (pngBlob) {
      triggerBlobDownload(pngBlob, `${artifact.artifact_id}.png`);
    }
  };

  const handleDownloadPng = async () => {
    if (!instance.current) return;
    const pngBlob = await exportEChartPngBlob(instance.current, renderer, dark, convention);
    if (pngBlob) {
      triggerBlobDownload(pngBlob, `${artifact.artifact_id}.png`);
    }
  };

  return (
    <figure
      ref={figure}
      data-renderer={renderer}
      data-artifact-id={artifact.artifact_id}
      role={expanded ? 'dialog' : undefined}
      aria-modal={expanded || undefined}
      className={`research-artifact ${styles.artifact} ${expanded ? `${styles.artifactExpanded} research-artifact-expanded` : ''}`}
      aria-label={artifact.title}
    >
      <div className="research-artifact-header flex items-center flex-wrap gap-1.5">
        <figcaption className={`min-w-0 flex-1 ${styles.artifactTitle}`}>
          {artifact.title}
          {(sourceNames || asOf) && <p className={styles.artifactSubtitle}>{[sourceNames, asOf].filter(Boolean).join(' · ')}</p>}
        </figcaption>
        {!showData && allRangeButtons.length > 1 && (
          <div className="flex items-center gap-0.5 rounded-lg bg-t-hover/70 p-0.5" role="group" aria-label="图表区间">
            {allRangeButtons.map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={selectedRange === range}
                disabled={extendingRange !== null}
                onClick={() => void handleSelectRange(range)}
                className={`rounded-md px-2 py-1 text-xs transition-colors ${
                  selectedRange === range
                    ? 'bg-t-surface font-medium text-t-text shadow-sm'
                    : 'text-t-text3 hover:text-t-text'
                }`}
              >
                {extendingRange === range ? '加载中…' : RANGE_LABELS[range]}
              </button>
            ))}
          </div>
        )}
        <button type="button" onClick={() => setShowData(!showData)} className={`artifact-action ${styles.composerAction}`} aria-pressed={showData} title="查看数据">
          <Table2 size={15} /><span>数据</span>
        </button>
        {message && !showData && visibleRows.length > 1 && visibleRows.every((row) => row[xKey] != null) &&
          <button type="button" className={styles.composerAction} aria-expanded={!!interval}
            onClick={() => setIntervalSelection(interval ? undefined : [0, visibleRows.length - 1])}>区间追问</button>}
        <button
          type="button"
          onClick={() => void handleDownloadPrimary()}
          disabled={!visibleRows.length}
          className={`artifact-action ${styles.composerAction}`}
          title={showData ? '下载 CSV 数据' : panels.length ? '下载主图' : renderer === 'svg' ? '下载 SVG 图表' : '下载图表或数据'}
        >
          <Download size={15} />
          <span>{panels.length && !showData ? '下载主图' : '下载'}</span>
        </button>
        {!showData && artifact.kind === 'chart' && visibleRows.length > 0 && (
          <>
            {renderer === 'svg' && (
              <button type="button" onClick={handleDownloadSvg} className={`artifact-action ${styles.composerAction} hidden sm:inline-flex`} title="导出 SVG">
                <span>SVG</span>
              </button>
            )}
            <button type="button" onClick={() => void handleDownloadPng()} className={`artifact-action ${styles.composerAction} hidden sm:inline-flex`} title="导出 PNG">
              <span>PNG</span>
            </button>
            <button type="button" onClick={() => exportRows(artifact, visibleRows)} className={`artifact-action ${styles.composerAction} hidden sm:inline-flex`} title="导出 CSV">
              <span>CSV</span>
            </button>
          </>
        )}
        <button type="button" className={`artifact-action ${styles.composerAction}`} aria-label={expanded ? '收起图表' : '放大图表'} onClick={() => setExpanded(!expanded)}>
          {expanded ? <X size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>

      {rangeNotice && <p className="px-4 pt-1 text-xs text-t-warning">{rangeNotice}</p>}
      {interval && message && !showData && <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
        {interval.map((value, side) => <select key={side} className="max-w-full rounded border border-t-border bg-t-surface p-2"
          aria-label={side ? '区间终点' : '区间起点'} value={value} onChange={(e) => {
            const index = Number(e.target.value);
            setIntervalSelection(side ? [Math.min(index, interval[0]), index] : [index, Math.max(index, interval[1])]);
          }}>{visibleRows.map((row, i) => <option key={i} value={i}>{String(row[xKey])}</option>)}</select>)}
        <button type="button" className="design-ghost text-t-accent" disabled={!visibleRows[interval[1]]} onClick={() => {
          const [start, end] = interval.map((i) => String(visibleRows[i][xKey]));
          const session = useStore.getState().sessionId;
          const units = artifact.spec?.series?.map(({ field, unit }) => unit ? `${field}（${unit}）` : field).join('、');
          const endpoints = interval.map((i) => visibleRows[i]);
          applyChatHandoff({ draft: `请解释图中 ${start} 至 ${end} 的变化，核对关键拐点与证据。`, sourceView: 'research', targetSession: session,
            activeSymbol: message.tickers?.length === 1 ? message.tickers[0] : undefined,
            reference: { kind: 'message', session_id: session, message_id: message.id, run_id: message.runId, artifact_id: artifact.artifact_id },
            timeRange: { start, end }, dataRefs: artifact.source_refs?.slice(0, 32),
            selections: [{ type: 'doc', id: artifact.artifact_id, title: artifact.title, snippet: JSON.stringify({ units, endpoints }).slice(0, 1600) }] });
          setIntervalSelection(undefined);
          setExpanded(false);
        }}>引用该区间</button>
      </div>}

      {showData ? (
        <div className="max-h-[420px] overflow-auto p-3">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-t-bg-2">
              <tr>
                {columns.map((key) => (
                  <th className="border-b border-t-border px-3 py-2 text-left font-semibold text-t-text2" key={key}>
                    {artifactColumnLabel(artifact, key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.slice(0, 200).map((row, i) => (
                <tr key={i} className="transition-colors hover:bg-t-hover">
                  {columns.map((key) => (
                    <td key={key} tabIndex={message ? 0 : undefined} className="cursor-pointer border-b border-t-divider px-3 py-2 num">
                      {artifactValueLabel(key, row[key])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {tableRows.length > 200 && <p className="pt-3 text-t-text3">显示前200行；下载包含完整数据。</p>}
        </div>
      ) : option ? (
        <>
          <div
            tabIndex={0}
            role="group"
            aria-label={`${artifact.title}，左右方向键可逐日查看`}
            onKeyDown={handleChartKeyDown}
            style={{ touchAction: 'pan-y' }}
            className="outline-none focus-visible:ring-2 focus-visible:ring-t-accent/60 rounded-lg"
          >
            <EChart
              option={option}
              opts={{ renderer }}
              notMerge
              onChartReady={(chart) => {
                instance.current = chart;
              }}
              style={{ height: expanded ? '55vh' : 'clamp(220px,32vw,292px)' }}
            />
            <span className="sr-only" aria-live="polite">{cursorReadout}</span>
          </div>
          {windows.length > 0 && (
            <details className="border-t border-t-divider px-4 py-2 text-xs text-t-text3">
              <summary className="cursor-pointer">{windows.length} 个区间 · 编号对应主图</summary>
              <ol className="mt-2 grid gap-2 sm:grid-cols-2">
                {windows.map((window, index) => (
                  <li key={index}>
                    <span className="font-medium text-t-text">区间{index + 1}</span> · {window.label}
                    <br />
                    {String(window.start)} → {String(window.end)}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {panels.length > 0 && (
            <>
              <p className="px-4 pb-1 pt-2 text-xs text-t-text3">各区间独立纵轴，展示各自的实际价格。</p>
              <div className={styles.artifactPanels} aria-label="历史区间对照">
                {panels.map((panel, index) => (
                  <section key={panel.title + ':' + index} className="min-w-0 overflow-hidden rounded-lg border border-t-border px-2 pt-2" aria-label={panel.title}>
                    <h4 className="px-1 text-xs font-medium text-t-text">{panel.title}</h4>
                    {panel.baselineIncluded && (
                      <p className="px-1 text-[11px] text-t-text3">
                        含前一期基准{typeof panel.periods === 'number' ? ` · ${panel.periods} 个下跌周期` : ''}
                      </p>
                    )}
                    <EChart option={panel.option} opts={{ renderer: 'svg' }} style={{ height: 110 }} />
                  </section>
                ))}
              </div>
            </>
          )}
          {(artifact.data?.panels?.length ?? 0) > 6 && <p className="px-4 pb-3 text-xs text-t-text3">展示前6个区间，其余区间可查看完整数据。</p>}
        </>
      ) : (
        <p className="p-5 text-sm text-t-text3">暂无可绘图的数据。</p>
      )}

      <div className="border-t border-t-divider px-4 py-2 text-xs leading-5 text-t-text3">
        {artifact.spec?.scale === 'log' && <span className="mr-3">对数坐标</span>}
        {typeof artifact.method?.frequency === 'string' && <span className="mr-3">{artifactValueLabel('frequency', artifact.method.frequency)}</span>}
        {(artifact.limitations ?? []).map((item) => (
          <p key={item}>{item}</p>
        ))}
        {usedSources.length > 0 && <span>{usedSources.length} 个数据来源</span>}
        {!usedSources.length && (artifact.source_refs?.length ?? 0) > 0 && <span>数据来源未注明</span>}
        <details className="mt-2">
          <summary className="cursor-pointer">查看代码和数据</summary>
          {methodRows.length > 0 && (
            <table className={`${styles.detailTable} mt-2`}>
              <tbody>
                {methodRows.map((row) => (
                  <tr key={row.label}>
                    <th>{row.label}</th>
                    <td>{row.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {code && <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-t-bg p-3 font-mono text-xs">{code}</pre>}
          {typeof artifact.method?.description === 'string' && <p>{artifact.method.description}</p>}
          <button type="button" className="mt-2 text-t-accent" onClick={() => setShowData(true)}>
            查看数据（{visibleRows.length} 行）
          </button>
          {!code && <p className="mt-1">没有附上计算代码。</p>}
        </details>
      </div>
    </figure>
  );
}
