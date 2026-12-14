import { useEffect, useState } from 'react';
import type { FC } from 'react';
import { getTickerLogoUrl } from '../../api/marketDirectory';

interface TickerLogoProps {
  symbol: string;
  name?: string | null;
  size?: number;
  className?: string;
}

const BADGE_PALETTE = [
  'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/25',
  'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25',
  'bg-violet-500/15 text-violet-600 dark:text-violet-400 border-violet-500/25',
  'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25',
  'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/25',
  'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/25',
];

function hashSymbol(symbol: string): number {
  let hash = 0;
  for (let i = 0; i < symbol.length; i += 1) {
    hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  }
  return hash;
}

function monogramFor(symbol: string): string {
  const clean = (symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!clean) return '?';
  return clean.slice(0, 2);
}

export const TickerLogo: FC<TickerLogoProps> = ({
  symbol,
  name,
  size = 24,
  className = '',
}) => {
  const normalized = (symbol || '').trim().toUpperCase();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [normalized]);

  if (!normalized) return null;

  const palette = BADGE_PALETTE[hashSymbol(normalized) % BADGE_PALETTE.length];
  const fontSize = Math.max(9, Math.round(size * 0.38));

  if (failed) {
    return (
      <span
        aria-hidden="true"
        title={name || normalized}
        style={{ width: size, height: size, fontSize }}
        className={`inline-flex shrink-0 items-center justify-center rounded-md border font-semibold tracking-tight select-none ${palette} ${className}`}
      >
        {monogramFor(normalized)}
      </span>
    );
  }

  return (
    <span
      style={{ width: size, height: size }}
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-t-border/70 bg-white/95 p-0.5 shadow-2xs ${className}`}
    >
      <img
        src={getTickerLogoUrl(normalized)}
        alt={name ? `${name} (${normalized})` : normalized}
        width={size - 4}
        height={size - 4}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
        className="h-full w-full object-contain"
      />
    </span>
  );
};
