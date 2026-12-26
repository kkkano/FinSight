import { useState } from 'react';
import type { FC } from 'react';
import { Building2 } from 'lucide-react';
import { getTickerLogoUrl } from '../../api/marketDirectory';

interface TickerLogoProps {
  symbol: string;
  name?: string | null;
  size?: number;
  className?: string;
}

export const TickerLogo: FC<TickerLogoProps> = ({
  symbol,
  name,
  size = 24,
  className = '',
}) => {
  const normalized = (symbol || '').trim().toUpperCase();
  const [failedSymbol, setFailedSymbol] = useState<string>();

  if (!normalized) return null;

  if (failedSymbol === normalized) {
    return (
      <span
        aria-hidden="true"
        title={`${name || normalized} 暂无图标`}
        style={{ width: size, height: size }}
        className={`inline-flex shrink-0 items-center justify-center rounded-md border border-t-border bg-t-bg2 text-t-text3 ${className}`}
      >
        <Building2 size={Math.round(size * 0.62)} />
      </span>
    );
  }

  return (
    <span
      style={{ width: size, height: size, padding: Math.round(size * 0.13) }}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md ring-1 ring-inset ring-black/5 ${normalized === 'AMZN' ? 'bg-[#232f3e]' : 'bg-white'} ${className}`}
    >
      <img
        src={getTickerLogoUrl(normalized)}
        alt={name ? `${name} (${normalized})` : normalized}
        width={size - 4}
        height={size - 4}
        loading="lazy"
        decoding="async"
        onError={() => setFailedSymbol(normalized)}
        className={`h-full w-full object-contain ${normalized === 'AAPL' ? 'scale-[1.75]' : ''}`}
      />
    </span>
  );
};
