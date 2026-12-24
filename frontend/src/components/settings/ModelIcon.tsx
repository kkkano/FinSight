import React from 'react';
import { resolveModelIconUrl } from './modelIconUtils';

export const ModelIcon: React.FC<{
  iconUrl?: string | null;
  model?: string | null;
  provider?: string | null;
  size?: number;
  className?: string;
}> = ({ iconUrl, model, provider, size = 16, className = '' }) => {
  const resolved = resolveModelIconUrl(iconUrl, model, provider);
  if (resolved) {
    return (
      <img
        src={resolved}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`shrink-0 rounded-[4px] object-contain ${className}`}
      />
    );
  }
  const initial = (model || provider || 'M').trim().charAt(0).toUpperCase() || 'M';
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.62)) }}
      className={`inline-flex shrink-0 items-center justify-center rounded-[4px] bg-t-hover font-semibold text-t-text2 ${className}`}
    >
      {initial}
    </span>
  );
};
