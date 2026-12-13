import { useEffect, useState } from 'react';
import { ChevronDown, Cpu } from 'lucide-react';
import { SettingsModal } from '../SettingsModal';
import { useModelSelectionStore } from '../../store/modelSelection';
import { apiClient } from '../../api/client';

export function ModelPickerButton({ label }: { label?: string } = {}) {
  const [open, setOpen] = useState(false);
  const metadata = useModelSelectionStore((state) => state.metadata);
  const selection = useModelSelectionStore((state) => state.selection);
  const pendingCustom = useModelSelectionStore((state) => state.pendingCustom);
  const setCatalog = useModelSelectionStore((state) => state.setCatalog);
  useEffect(() => {
    let active = true;
    if (!useModelSelectionStore.getState().catalog.length) {
      void apiClient.getModels().then(({ models, default_model_id }) => {
        if (active) setCatalog(models, default_model_id);
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [setCatalog]);
  return <>
    <button type="button" data-testid={label ? 'change-model-button' : 'chat-model-switcher'} onClick={() => setOpen(true)}
      className="flex min-h-8 min-w-0 items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1 text-xs font-medium text-t-text2 transition-colors hover:border-t-border hover:bg-t-hover hover:text-t-text"
      aria-label={label || '切换 AI 模型'}>
      {metadata?.icon_url ? <img src={metadata.icon_url} alt="" className="h-4 w-4" /> : <Cpu size={14} />}
      <span className="max-w-36 truncate">{label || (pendingCustom ? `${pendingCustom.model} · 待补密钥`
        : metadata?.label || (selection?.source === 'system' ? selection.model_id : selection?.model) || '选择模型')}</span>
      {!label && <ChevronDown size={12} className="shrink-0 opacity-60" />}
    </button>
    {open && <SettingsModal isOpen onClose={() => setOpen(false)} />}
  </>;
}
