import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Eye, RefreshCw, Settings2, SlidersHorizontal } from 'lucide-react';
import { SettingsModal } from '../SettingsModal';
import { useModelSelectionStore, type CatalogModel, type ModelCapabilities } from '../../store/modelSelection';
import { useStore } from '../../store/useStore';
import { apiClient } from '../../api/client';
import { ModelIcon } from './ModelIcon';

const EFFORT_LABELS: Record<string, string> = {
  none: '关闭',
  minimal: '极简',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

const REFRESH_TTL_MS = 30_000;
let inflightCatalogPromise: Promise<{ models: CatalogModel[]; default_model_id?: string | null }> | null = null;
const inflightCapabilitiesPromises = new Map<string, Promise<ModelCapabilities>>();

function fetchCatalogDeduped() {
  if (!inflightCatalogPromise) {
    inflightCatalogPromise = apiClient.getModels().finally(() => {
      inflightCatalogPromise = null;
    });
  }
  return inflightCatalogPromise;
}

function fetchCapabilitiesDeduped(model: string, baseUrl: string) {
  const key = `${model}\u0000${baseUrl}`;
  const existing = inflightCapabilitiesPromises.get(key);
  if (existing) return existing;
  const promise = apiClient.getModelCapabilities(model, baseUrl).finally(() => {
    inflightCapabilitiesPromises.delete(key);
  });
  inflightCapabilitiesPromises.set(key, promise);
  return promise;
}

export function ModelPickerButton({ label }: { label?: string } = {}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastFetchedAt = useRef(0);

  const catalog = useModelSelectionStore((state) => state.catalog);
  const defaultModelId = useModelSelectionStore((state) => state.defaultModelId);
  const metadata = useModelSelectionStore((state) => state.metadata);
  const selection = useModelSelectionStore((state) => state.selection);
  const pendingCustom = useModelSelectionStore((state) => state.pendingCustom);
  const setCatalog = useModelSelectionStore((state) => state.setCatalog);
  const applySelection = useModelSelectionStore((state) => state.applySelection);
  const isAuthenticated = Boolean(useStore((state) => state.authIdentity?.userId));

  const syncLatestModels = useCallback(async (force = false) => {
    const now = Date.now();
    if (!force && now - lastFetchedAt.current < REFRESH_TTL_MS && useModelSelectionStore.getState().catalog.length > 0) {
      return;
    }
    setRefreshing(true);
    setRefreshError(false);
    try {
      const { models, default_model_id } = await fetchCatalogDeduped();
      lastFetchedAt.current = Date.now();
      setCatalog(models, default_model_id);
      const current = useModelSelectionStore.getState().selection;
      if (current?.source === 'custom') {
        const caps = await fetchCapabilitiesDeduped(current.model, current.base_url);
        const latestState = useModelSelectionStore.getState();
        if (latestState.selection?.source === 'custom'
          && latestState.selection.model === current.model
          && latestState.selection.base_url === current.base_url) {
          const validEffort = latestState.selection.effort && caps.effort_options.includes(latestState.selection.effort)
            ? latestState.selection.effort
            : caps.default_effort || undefined;
          applySelection({ ...latestState.selection, effort: validEffort }, { ...latestState.metadata, ...caps });
        }
      }
    } catch {
      setRefreshError(true);
    } finally {
      setRefreshing(false);
    }
  }, [applySelection, setCatalog]);

  useEffect(() => {
    void syncLatestModels(false);
    const onFocus = () => {
      if (document.visibilityState === 'visible') void syncLatestModels(false);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [syncLatestModels]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const activeSystemModel: CatalogModel | undefined = selection?.source === 'system'
    ? catalog.find((item) => item.id === selection.model_id)
    : !selection && !pendingCustom
      ? catalog.find((item) => item.id === defaultModelId) || catalog.find((item) => item.available) || catalog[0]
      : undefined;

  const activeCapabilities: ModelCapabilities | null = selection?.source === 'custom'
    ? metadata
    : activeSystemModel || metadata;

  const effortOptions = activeCapabilities?.effort_options || [];
  const rejectedEffortOptions = Object.entries(activeCapabilities?.effort_statuses || {})
    .filter(([option, meta]) => meta?.status === 'rejected' && !effortOptions.includes(option))
    .map(([option]) => option);
  const displayEffortOptions = [...effortOptions, ...rejectedEffortOptions];
  const rawEffort = selection?.effort || activeCapabilities?.default_effort || '';
  const activeEffort = effortOptions.includes(rawEffort)
    ? rawEffort
    : activeCapabilities?.default_effort || '';

  const activeModelName = pendingCustom?.model
    || (selection?.source === 'custom' ? selection.model : activeSystemModel?.model)
    || activeCapabilities?.label
    || '';
  const displayName = label || (pendingCustom
    ? `${pendingCustom.model} · 待补密钥`
    : activeCapabilities?.label || (selection?.source === 'system' ? selection.model_id : selection?.model) || '选择模型');

  const handleToggle = () => {
    if (label || pendingCustom) {
      setSettingsOpen(true);
      return;
    }
    const next = !menuOpen;
    setMenuOpen(next);
    if (next) void syncLatestModels(true);
  };

  const handleSelectEffort = (effort: string) => {
    if (!isAuthenticated || !activeCapabilities) return;
    if (selection?.source === 'custom') {
      applySelection({ ...selection, effort }, activeCapabilities);
      return;
    }
    const target = activeSystemModel;
    if (!target || !target.available) return;
    applySelection({ source: 'system', model_id: target.id, effort }, target);
  };

  const handleSelectSystemModel = (model: CatalogModel) => {
    if (!isAuthenticated || !model.available) return;
    const preserved = selection?.effort && model.effort_options.includes(selection.effort)
      ? selection.effort
      : model.default_effort || undefined;
    applySelection({ source: 'system', model_id: model.id, ...(preserved ? { effort: preserved } : {}) }, model);
  };

  return (
    <div ref={rootRef} className="max-sm:static sm:relative inline-flex items-center">
      <button
        type="button"
        data-testid={label ? 'change-model-button' : 'chat-model-switcher'}
        onClick={handleToggle}
        aria-expanded={!label && !pendingCustom ? menuOpen : undefined}
        aria-haspopup={!label && !pendingCustom ? 'dialog' : undefined}
        className="flex min-h-8 min-w-0 shrink items-center gap-1.5 rounded-lg border border-transparent px-1.5 sm:px-2 py-1 text-xs font-medium text-t-text2 transition-colors hover:border-t-border hover:bg-t-hover hover:text-t-text"
        aria-label={label || '切换 AI 模型与推理强度'}
        title={activeEffort ? `${displayName} · 推理强度：${activeEffort}` : displayName}
      >
        <ModelIcon
          iconUrl={activeCapabilities?.icon_url}
          model={activeModelName}
          provider={activeCapabilities?.provider}
          size={15}
        />
        <span className={label || pendingCustom ? 'max-w-28 sm:max-w-36 truncate' : 'hidden sm:inline max-w-36 truncate'}>
          {displayName}
        </span>
        {!label && !pendingCustom && activeEffort && (
          <span
            data-testid="chat-model-effort-badge"
            className="inline-flex items-center rounded bg-t-hover px-1.5 py-0.5 text-[10.5px] font-medium leading-none text-t-text3"
          >
            {activeEffort}
          </span>
        )}
        {!label && <ChevronDown size={12} className={`shrink-0 opacity-60 transition-transform ${menuOpen ? 'rotate-180' : ''}`} />}
      </button>

      {menuOpen && (
        <div
          role="dialog"
          aria-label="模型与推理强度"
          data-testid="model-effort-popover"
          className="absolute bottom-full z-50 mb-2 max-sm:left-2 max-sm:right-2 max-sm:w-auto sm:left-auto sm:right-0 sm:w-72 rounded-xl border border-t-border bg-t-surface p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-t-divider pb-2 sm:hidden">
            <div className="flex min-w-0 items-center gap-1.5">
              <ModelIcon
                iconUrl={activeCapabilities?.icon_url}
                model={activeModelName}
                provider={activeCapabilities?.provider}
                size={15}
              />
              <span className="truncate text-xs font-semibold text-t-text">{displayName}</span>
            </div>
            {activeEffort && (
              <span className="shrink-0 rounded bg-t-hover px-1.5 py-0.5 text-[10.5px] text-t-text3">{activeEffort}</span>
            )}
          </div>

          {/* 实时思考深度（Effort） */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-t-text">
                <SlidersHorizontal size={13} className="text-t-text3" />
                推理强度（Effort）
              </span>
              <button
                type="button"
                onClick={() => void syncLatestModels(true)}
                disabled={refreshing}
                aria-label="刷新最新模型与推理强度"
                title="拉取最新模型与推理强度"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-t-text3 hover:bg-t-hover hover:text-t-text disabled:opacity-50"
              >
                <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
              </button>
            </div>

            {displayEffortOptions.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="选择推理强度">
                {displayEffortOptions.map((option) => {
                  const selected = activeEffort === option;
                  const isDefault = activeCapabilities?.default_effort === option;
                  const effStatus = activeCapabilities?.effort_statuses?.[option]?.status;
                  const statusLabel = effStatus === 'verified'
                    ? '已验证'
                    : effStatus === 'rejected'
                      ? '已拒绝'
                      : effStatus === 'configured'
                        ? '仅配置'
                        : '';
                  return (
                    <button
                      key={option}
                      type="button"
                      data-testid={`effort-option-${option}`}
                      data-effort-status={effStatus || undefined}
                      aria-pressed={selected}
                      disabled={!isAuthenticated || effStatus === 'rejected'}
                      onClick={() => handleSelectEffort(option)}
                      title={statusLabel ? `${option}（${statusLabel}）` : option}
                      className={`flex flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                        selected
                          ? 'border-t-accent/60 bg-t-accent/10 font-semibold text-t-accent'
                          : 'border-t-border/70 bg-t-bg/50 text-t-text2 hover:border-t-border hover:bg-t-hover hover:text-t-text'
                      }`}
                    >
                      <span className="leading-tight">{option}</span>
                      <span className="mt-0.5 text-[10px] font-normal opacity-75">
                        {EFFORT_LABELS[option] || option}{isDefault ? '·默认' : ''}
                      </span>
                      {statusLabel && (
                        <span className={`mt-0.5 text-[9.5px] leading-none ${effStatus === 'verified' ? 'text-fin-success' : effStatus === 'rejected' ? 'text-fin-danger' : 'text-t-text3'}`}>
                          {statusLabel}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-lg bg-t-bg/60 px-2.5 py-2 text-[11.5px] text-t-text3">
                {refreshing ? '正在拉取最新推理强度配置…' : '当前模型使用服务端默认推理强度'}
              </p>
            )}

            {refreshError && (
              <p className="text-[11px] text-fin-warning">刷新模型配置失败，当前显示最近一次已拉取配置。</p>
            )}
            {!isAuthenticated && (
              <p className="text-[11px] text-t-text3">登录后可直接调整推理强度或切换模型。</p>
            )}
          </div>

          {/* 系统模型快速切换 */}
          {catalog.length > 0 && (
            <div className="mt-3 border-t border-t-divider pt-2.5">
              <div className="mb-1.5 text-[11px] font-medium text-t-text3">切换模型</div>
              <div className="max-h-44 space-y-1 overflow-y-auto">
                {catalog.map((item) => {
                  const isCurrent = selection?.source !== 'custom' && activeSystemModel?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-testid={`quick-model-${item.id}`}
                      disabled={!item.available || !isAuthenticated}
                      onClick={() => handleSelectSystemModel(item)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        isCurrent
                          ? 'bg-t-accent/10 font-medium text-t-text'
                          : 'text-t-text2 hover:bg-t-hover hover:text-t-text'
                      }`}
                    >
                      <ModelIcon iconUrl={item.icon_url} model={item.model} provider={item.provider} size={16} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate">{item.label}</span>
                          {item.vision && <Eye size={11} className="shrink-0 text-t-text3" aria-label="支持识图" />}
                        </div>
                        {!item.available && <div className="text-[10.5px] text-t-text3">暂不可用</div>}
                      </div>
                      {isCurrent && <Check size={14} className="shrink-0 text-t-accent" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 完整设置入口 */}
          <div className="mt-2.5 border-t border-t-divider pt-2">
            <button
              type="button"
              data-testid="open-model-settings"
              onClick={() => {
                setMenuOpen(false);
                setSettingsOpen(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-t-text2 transition-colors hover:bg-t-hover hover:text-t-text"
            >
              <Settings2 size={13} />
              <span>自定义模型与完整设置…</span>
            </button>
          </div>
        </div>
      )}

      {settingsOpen && <SettingsModal isOpen onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
