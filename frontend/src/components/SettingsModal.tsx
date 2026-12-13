import { AlignCenter, LogOut, Maximize2, Moon, Settings, Sun, X } from 'lucide-react';
import type { FC } from 'react';
import { useState } from 'react';

import { getSupabaseClient } from '../api/supabaseClient';
import { buildAnonymousSessionId, useStore } from '../store/useStore';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog } from './ui/Dialog';
import { useToast } from './ui/Toast';
import { ModelSettings } from './settings/ModelSettings';
import { zh } from '../locales/zh';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const SettingsModal: FC<SettingsModalProps> = ({ isOpen, onClose }) => {
  const [signingOut, setSigningOut] = useState(false);
  const { toast } = useToast();
  const {
    theme,
    setTheme,
    colorConvention,
    setColorConvention,
    layoutMode,
    setLayoutMode,
    showProviderReasoning,
    setShowProviderReasoning,
    authIdentity,
    setAuthIdentity,
    setEntryMode,
    setSessionId,
  } = useStore();

  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const client = getSupabaseClient();
      if (client) {
        const { error } = await client.auth.signOut();
        if (error) throw error;
      }
      setAuthIdentity(null);
      setEntryMode('pending');
      setSessionId(buildAnonymousSessionId());
      onClose();
      window.location.assign('/welcome');
    } catch (error) {
      toast({
        type: 'error',
        title: '退出失败',
        message: error instanceof Error ? error.message : '请稍后重试',
      });
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      labelledBy="settings-modal-title"
      panelClassName="w-full max-w-2xl max-h-[90dvh] overflow-y-auto rounded-lg border border-fin-border bg-fin-panel shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-fin-border p-4">
        <div className="flex items-center gap-2">
          <Settings size={18} className="text-fin-primary" />
          <h2 id="settings-modal-title" className="text-base font-semibold text-fin-text">设置</h2>
        </div>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭设置" className="p-1">
          <X size={18} />
        </Button>
      </div>

      <div className="space-y-4 p-5">
        <ModelSettings />
        <Card className="space-y-3 bg-fin-bg/40 p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h3 className="text-sm font-medium text-fin-text">研究过程展示</h3>
              <p className="mt-1 text-xs leading-relaxed text-fin-muted">
                展开底层推理模型返回的原始思考过程（仅在模型支持时显示）。
              </p>
            </div>
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs font-medium text-fin-text">
              <input
                type="checkbox"
                className="h-4 w-4 rounded accent-fin-primary"
                checked={showProviderReasoning}
                disabled={!authIdentity?.userId}
                onChange={(event) => setShowProviderReasoning(event.target.checked)}
              />
              <span>{zh.settings.showProviderReasoning}</span>
            </label>
          </div>
          {!authIdentity?.userId && <p className="text-xs text-fin-muted">{zh.settings.loginToAdjust}</p>}
        </Card>
        <Card className="space-y-4 bg-fin-bg/40 p-4">
          <h3 className="text-sm font-medium text-fin-text">外观</h3>
          <div className="space-y-1.5">
            <div className="text-xs text-fin-muted">主题模式</div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant={theme === 'light' ? 'primary' : 'secondary'}
                onClick={() => setTheme('light')}
                className="justify-center"
              >
                <Sun size={15} /> 浅色
              </Button>
              <Button
                variant={theme === 'dark' ? 'primary' : 'secondary'}
                onClick={() => setTheme('dark')}
                className="justify-center"
              >
                <Moon size={15} /> 深色
              </Button>
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs text-fin-muted">行情涨跌配色</div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors ${colorConvention === 'intl' ? 'border-fin-primary bg-fin-primary/10 text-fin-text font-medium' : 'border-fin-border text-fin-text-secondary hover:border-fin-primary/40'}`}>
                <input
                  type="radio"
                  name="color-convention"
                  className="sr-only"
                  checked={colorConvention === 'intl'}
                  onChange={() => setColorConvention('intl')}
                />
                <span className="inline-flex items-center gap-1" aria-hidden="true">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                </span>
                <span>绿涨红跌（国际）</span>
              </label>
              <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors ${colorConvention === 'cn' ? 'border-fin-primary bg-fin-primary/10 text-fin-text font-medium' : 'border-fin-border text-fin-text-secondary hover:border-fin-primary/40'}`}>
                <input
                  type="radio"
                  name="color-convention"
                  className="sr-only"
                  checked={colorConvention === 'cn'}
                  onChange={() => setColorConvention('cn')}
                />
                <span className="inline-flex items-center gap-1" aria-hidden="true">
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                </span>
                <span>红涨绿跌（A股）</span>
              </label>
            </div>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs text-fin-muted">内容区宽度</div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors ${layoutMode === 'centered' ? 'border-fin-primary bg-fin-primary/10 text-fin-text font-medium' : 'border-fin-border text-fin-text-secondary hover:border-fin-primary/40'}`}>
                <input
                  type="radio"
                  name="layout-mode"
                  className="sr-only"
                  checked={layoutMode === 'centered'}
                  onChange={() => setLayoutMode('centered')}
                />
                <AlignCenter size={14} className="shrink-0" />
                <span>居中阅读</span>
              </label>
              <label className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 transition-colors ${layoutMode === 'full' ? 'border-fin-primary bg-fin-primary/10 text-fin-text font-medium' : 'border-fin-border text-fin-text-secondary hover:border-fin-primary/40'}`}>
                <input
                  type="radio"
                  name="layout-mode"
                  className="sr-only"
                  checked={layoutMode === 'full'}
                  onChange={() => setLayoutMode('full')}
                />
                <Maximize2 size={14} className="shrink-0" />
                <span>宽屏铺满</span>
              </label>
            </div>
          </div>
        </Card>

        <Card className="flex items-center justify-between gap-4 bg-fin-bg/40 p-4">
          <div className="min-w-0">
            <h3 className="text-sm font-medium text-fin-text">账户</h3>
            <p className="mt-1 truncate text-xs text-fin-muted">
              {authIdentity?.email || '当前未登录'}
            </p>
          </div>
          {authIdentity && (
            <Button variant="secondary" onClick={() => void signOut()} disabled={signingOut}>
              <LogOut size={14} /> {signingOut ? '退出中' : '退出登录'}
            </Button>
          )}
        </Card>
      </div>
    </Dialog>
  );
};
