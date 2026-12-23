import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Maximize2, X } from 'lucide-react';
import type { EvidenceItem } from '../../types';
import type { ResearchArtifact } from '../../types/runtime';
import { useStore } from '../../store/useStore';
import { chartSources } from '../../utils/chartSources';
import styles from './ChatDesign.module.css';
import { materializeThemedSvg, parseSvgViewBox } from './svgTheme';

interface SvgArtifactViewProps {
  artifact: ResearchArtifact;
  sources?: EvidenceItem[];
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * 隔离展示后端白名单清洗后的自由矢量图解：
 * 通过受控 `:root` 语义主题注入 + Blob URL `<img />` 渲染，严禁将模型 SVG 源码注入主页面 DOM。
 */
export function SvgArtifactView({ artifact, sources = [] }: SvgArtifactViewProps) {
  const theme = useStore((state) => (state.theme === 'dark' ? 'dark' : 'light'));
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string>('');
  const [loadFailed, setLoadFailed] = useState(false);
  const containerRef = useRef<HTMLElement | null>(null);

  const rawSanitizedSvg = typeof artifact.data?.svg === 'string' ? artifact.data.svg : '';
  const altText =
    (typeof artifact.data?.alt === 'string' && artifact.data.alt.trim()) ||
    artifact.title ||
    '研究示意图';
  const caption = typeof artifact.data?.caption === 'string' ? artifact.data.caption.trim() : '';

  const themedSvg = useMemo(
    () => (rawSanitizedSvg ? materializeThemedSvg(rawSanitizedSvg, theme, { includeBackground: false }) : ''),
    [rawSanitizedSvg, theme],
  );

  const downloadableSvg = useMemo(
    () => (rawSanitizedSvg ? materializeThemedSvg(rawSanitizedSvg, theme, { includeBackground: true }) : ''),
    [rawSanitizedSvg, theme],
  );

  const aspectRatio = useMemo(() => {
    const parsed = parseSvgViewBox(rawSanitizedSvg);
    return parsed ? `${parsed.width} / ${parsed.height}` : undefined;
  }, [rawSanitizedSvg]);

  useEffect(() => {
    if (!themedSvg) {
      setBlobUrl('');
      return;
    }
    setLoadFailed(false);
    const url = URL.createObjectURL(new Blob([themedSvg], { type: 'image/svg+xml;charset=utf-8' }));
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [themedSvg]);

  useEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setExpanded(false);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [expanded]);

  const usedSources = chartSources(artifact.source_refs, sources);

  const handleCopySvg = async () => {
    if (!downloadableSvg) return;
    try {
      await navigator.clipboard.writeText(downloadableSvg);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // 剪贴板不可用时静默降级
    }
  };

  const handleDownloadSvg = () => {
    if (!downloadableSvg) return;
    triggerDownload(
      new Blob([downloadableSvg], { type: 'image/svg+xml;charset=utf-8' }),
      `${artifact.artifact_id || 'diagram'}.svg`,
    );
  };

  const handleDownloadPng = () => {
    if (!downloadableSvg) return;
    const dims = parseSvgViewBox(rawSanitizedSvg) ?? { width: 800, height: 480 };
    const scale = 2;
    const url = URL.createObjectURL(new Blob([downloadableSvg], { type: 'image/svg+xml;charset=utf-8' }));
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(dims.width * scale);
      canvas.height = Math.round(dims.height * scale);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(scale, scale);
        ctx.drawImage(image, 0, 0, dims.width, dims.height);
        canvas.toBlob((pngBlob) => {
          if (pngBlob) triggerDownload(pngBlob, `${artifact.artifact_id || 'diagram'}.png`);
        }, 'image/png');
      }
      URL.revokeObjectURL(url);
    };
    image.onerror = () => URL.revokeObjectURL(url);
    image.src = url;
  };

  return (
    <figure
      ref={containerRef}
      data-testid="svg-artifact-view"
      data-artifact-id={artifact.artifact_id}
      role={expanded ? 'dialog' : undefined}
      aria-modal={expanded || undefined}
      aria-label={artifact.title}
      className={`research-artifact ${styles.artifact} ${expanded ? `${styles.artifactExpanded} research-artifact-expanded` : ''}`}
    >
      <div className="research-artifact-header flex items-center flex-wrap gap-1.5">
        <figcaption className={`min-w-0 flex-1 ${styles.artifactTitle}`}>
          {artifact.title}
        </figcaption>
        <button
          type="button"
          onClick={handleCopySvg}
          disabled={!downloadableSvg}
          className={`artifact-action ${styles.composerAction}`}
          title="复制已清洗 SVG"
          aria-label="复制已清洗 SVG"
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          <span>{copied ? '已复制' : '复制 SVG'}</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadSvg}
          disabled={!downloadableSvg}
          className={`artifact-action ${styles.composerAction}`}
          title="下载当前主题 SVG"
          aria-label="下载当前主题 SVG"
        >
          <Download size={14} />
          <span>SVG</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadPng}
          disabled={!downloadableSvg}
          className={`artifact-action ${styles.composerAction}`}
          title="导出 PNG"
          aria-label="导出 PNG"
        >
          <span>PNG</span>
        </button>
        <button
          type="button"
          className={`artifact-action ${styles.composerAction}`}
          aria-label={expanded ? '收起图解' : '放大图解'}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <X size={15} /> : <Maximize2 size={15} />}
        </button>
      </div>

      <div className="p-3 sm:p-4 flex items-center justify-center overflow-hidden">
        {blobUrl && !loadFailed ? (
          <img
            src={blobUrl}
            alt={altText}
            onError={() => setLoadFailed(true)}
            style={aspectRatio ? { aspectRatio } : undefined}
            className={`w-full h-auto object-contain select-none ${expanded ? 'max-h-[75vh]' : 'max-h-[520px]'}`}
          />
        ) : (
          <p className="py-6 text-sm text-t-text3">{altText}</p>
        )}
      </div>

      {(caption || usedSources.length > 0) && (
        <div className="border-t border-t-divider px-4 py-2 text-xs leading-5 text-t-text3 flex flex-wrap items-center justify-between gap-2">
          {caption && <span>{caption}</span>}
          {usedSources.length > 0 && (
            <span>
              参考来源：{usedSources.map((item) => item.name).join('、')}
            </span>
          )}
        </div>
      )}
    </figure>
  );
}
