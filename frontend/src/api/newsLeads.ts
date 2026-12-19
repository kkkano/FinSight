import type { NewsItem } from '../types/dashboard';

let recentNewsRequests: number[] = [];

export async function loadNewsLeads(symbol: string, signal: AbortSignal) {
  if (symbol && !/^[A-Z]{1,5}$/.test(symbol)) throw new Error('暂不支持该标的');
  const now = Date.now();
  recentNewsRequests = recentNewsRequests.filter((at) => now - at < 30_000);
  if (recentNewsRequests.length >= 5) throw new Error('稍后可刷新新闻');
  recentNewsRequests.push(now);
  const ticker = symbol.toLowerCase();
  const query = symbol ? `(and z:${ticker} (or T:fin_news T:sec))` : 'T:market';
  const params = new URLSearchParams({ q: query, n: '25' });
  const start = performance.now();
  const response = await fetch(`https://api.tickertick.com/feed?${params}`, {
    credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.any([signal, AbortSignal.timeout(5500)]),
  });
  if (!response.ok) throw new Error('备用新闻暂时不可用');
  const payload = await response.json();
  const items: NewsItem[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(payload?.stories)) throw new Error('新闻格式无效');
  for (const story of payload.stories) {
    const tags = story?.tickers ?? story?.tags;
    if (symbol && (!Array.isArray(tags) || !tags.includes(ticker))) continue;
    if (typeof story?.title !== 'string' || !story.title.trim() || !Number.isFinite(story.time)
        || story.time > Date.now() || now - story.time > 30 * 86400000 || typeof story.url !== 'string') continue;
    let link: URL;
    try { link = new URL(story.url); } catch { continue; }
    if (link.protocol !== 'https:' || !link.href.startsWith(`${link.origin}/`) || seen.has(link.href)) continue;
    const ts = new Date(story.time).toISOString();
    const source = link.hostname.replace(/^www\./, '');
    seen.add(link.href);
    // 个股标签只用于检索，未经核实的文章不参与重大事件和情绪统计。
    items.push({ title: story.title.trim(), url: link.href, ts, source, event_quality: {
      published_at: ts, published_precision: 'timestamp', observed_at: new Date().toISOString(),
      freshness: now - story.time > 7 * 86400000 ? 'stale' : 'fresh', max_age_hours: 168,
      content_kind: 'discovery', evidence_role: 'discovery', subject_match: symbol ? 'none' : 'market',
      source_domain: source, source_tier: 'unknown', usable_as_catalyst: false, verification: 'discovery_only',
    } });
  }
  if (!items.length) throw new Error('未找到近期线索');
  items.sort((a, b) => b.ts.localeCompare(a.ts));
  return { items, latency: Math.round(performance.now() - start) };
}
