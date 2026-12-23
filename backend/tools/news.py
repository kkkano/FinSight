import logging
import os
import re
import time
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta, date
from concurrent.futures import ThreadPoolExecutor
from math import ceil
from email.utils import parsedate_to_datetime
from typing import Optional, List, Dict, Any
from urllib.parse import quote_plus, urljoin, urlsplit

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from .yfinance_client import create_ticker

from .env import ALPHA_VANTAGE_API_KEY, finnhub_client
from .authoritative_feeds import search_authoritative_feeds
from .http import _http_get, _http_get_no_retry
from .financial_facts import search_line_is_noise
from .search import search
from backend.security.ssrf import is_safe_url
from backend.services.market_data_gateway import MarketDataProviderError
from backend.config.ticker_mapping import CN_TO_TICKER, COMPANY_MAP
from backend.research.news_event_quality import (
    domain_matches, news_domain, news_quality_label, normalized_news_time,
    news_subject_match, prepare_news_items,
)

logger = logging.getLogger(__name__)

# ── RSS-dedicated lightweight session ────────────────────────────
_RSS_SESSION: Optional[requests.Session] = None
_RSS_TIMEOUT = int(os.getenv("FINSIGHT_RSS_TIMEOUT", "4"))
_RSS_MAX_RETRIES = int(os.getenv("FINSIGHT_RSS_MAX_RETRIES", "1"))
_MAX_RSS_FEEDS = int(os.getenv("FINSIGHT_MAX_RSS_FEEDS", "6"))
_YFINANCE_NEWS_COOLDOWN_SEC = int(os.getenv("FINSIGHT_YFINANCE_NEWS_COOLDOWN_SEC", "900"))
_YFINANCE_NEWS_DISABLED_UNTIL = 0.0


def _yfinance_news_available() -> bool:
    return time.time() >= _YFINANCE_NEWS_DISABLED_UNTIL


def _mark_yfinance_news_unavailable(exc: Exception) -> None:
    global _YFINANCE_NEWS_DISABLED_UNTIL
    message = str(exc).lower()
    if "too many requests" in message or "rate limited" in message or "timed out" in message or "timeout" in message:
        _YFINANCE_NEWS_DISABLED_UNTIL = max(
            _YFINANCE_NEWS_DISABLED_UNTIL,
            time.time() + max(0, _YFINANCE_NEWS_COOLDOWN_SEC),
        )


def _get_rss_session() -> requests.Session:
    """Lightweight session: 1 retry, short timeout, no aggressive backoff."""
    global _RSS_SESSION
    if _RSS_SESSION is not None:
        return _RSS_SESSION
    retry = Retry(
        total=_RSS_MAX_RETRIES,
        backoff_factor=0.1,
        status_forcelist=[429, 500, 502, 503, 504],
        allowed_methods=["GET"],
        raise_on_status=False,
    )
    adapter = HTTPAdapter(max_retries=retry, pool_connections=6, pool_maxsize=6)
    session = requests.Session()
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    session.headers.update({"User-Agent": "FinSight/1.0 NewsBot"})
    _RSS_SESSION = session
    return session


def _rss_get(url: str, timeout: int = _RSS_TIMEOUT) -> requests.Response:
    """HTTP GET using the lightweight RSS session."""
    return _get_rss_session().get(url, timeout=timeout)

NEWS_TAG_RULES = [
    ("科技", ["tech", "technology", "software", "hardware", "cloud", "cyber", "科技", "软件", "硬件", "云", "数据中心", "互联网"]),
    ("AI", ["ai", "artificial intelligence", "genai", "大模型", "生成式", "人工智能", "AIGC"]),
    ("半导体", ["semiconductor", "chip", "foundry", "tsmc", "asml", "nvidia", "半导体", "芯片", "晶圆", "光刻"]),
    ("军事", ["military", "defense", "missile", "army", "navy", "weapon", "drone", "军事", "国防", "导弹", "战机", "无人机", "武器"]),
    ("能源", ["oil", "crude", "gas", "lng", "opec", "能源", "石油", "原油", "天然气", "煤炭", "电力"]),
    ("宏观", ["cpi", "ppi", "gdp", "pmi", "fomc", "inflation", "jobs", "payroll", "宏观", "经济", "利率", "通胀", "就业", "非农", "央行"]),
    ("金融", ["bank", "banking", "credit", "bond", "yield", "金融", "银行", "债券", "收益率", "信贷"]),
    ("监管", ["regulator", "regulation", "antitrust", "sec", "doj", "监管", "反垄断", "制裁", "罚款"]),
    ("并购", ["merger", "acquisition", "buyout", "deal", "并购", "收购", "合并", "交易", "要约"]),
    ("财报", ["earnings", "guidance", "revenue", "profit", "业绩", "财报", "营收", "利润", "指引"]),
    ("加密", ["crypto", "bitcoin", "ethereum", "blockchain", "加密", "比特币", "以太坊", "区块链"]),
    ("汽车", ["ev", "electric vehicle", "automotive", "auto", "汽车", "电动车", "新能源车"]),
    ("消费", ["consumer", "retail", "e-commerce", "消费", "零售", "电商"]),
    ("医药", ["pharma", "biotech", "drug", "医疗", "医药", "生物", "疫苗"]),
    ("地产", ["real estate", "property", "housing", "地产", "楼市"]),
    ("地缘", ["geopolitical", "geopolitics", "war", "conflict", "sanction", "地缘", "冲突", "战争"]),
    ("中国", ["china", "chinese", "中国", "大陆"]),
    ("美国", ["united states", "u.s.", "美国", "白宫", "华盛顿"]),
]

MARKET_INDICES = {
    "^GSPC": "S&P 500 index",
    "^IXIC": "Nasdaq Composite index",
    "^DJI": "Dow Jones Industrial Average",
    "^RUT": "Russell 2000 index",
    "^VIX": "VIX volatility index",
    "^NYA": "NYSE Composite index",
    "^FTSE": "FTSE 100 index",
    "^N225": "Nikkei 225 index",
    "^HSI": "Hang Seng index"
}

def _is_reasonable_headline(text: str, window: str = "") -> bool:
    """简单过滤：需要日期/时间线索，避免百科/介绍类条目。"""
    combined = (window or "") + " " + text
    has_date = re.search(
        r"(\d{4}-\d{2}-\d{2}|\b20\d{2}\b|\b\d{1,2}\s+(hours?|days?)\s+ago\b)",
        combined,
        re.IGNORECASE,
    )
    if not has_date:
        return False
    lowered = combined.lower()
    if "wall street journal" in lowered:
        return False
    return True



def _get_env_int(key: str, default: int) -> int:
    try:
        return int(os.getenv(key, str(default)))
    except Exception:
        return default



def _contains_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text))



def _headline_is_useful(title: str, snippet: str = "") -> bool:
    combined = f"{title} {snippet}".strip()
    if not combined:
        return False
    min_chars = _get_env_int("NEWS_MIN_TITLE_CHARS", 10)
    min_words = _get_env_int("NEWS_MIN_TITLE_WORDS", 4)
    if min_chars <= 0 and min_words <= 0:
        return True

    compact = re.sub(r"\s+", "", combined)
    if _contains_cjk(combined):
        if min_chars <= 0:
            return True
        return len(compact) >= min_chars

    word_count = len(re.findall(r"[A-Za-z0-9]+", combined))
    if min_words > 0 and min_chars > 0:
        return not (word_count < min_words and len(compact) < min_chars)
    if min_words > 0:
        return word_count >= min_words
    if min_chars > 0:
        return len(compact) >= min_chars
    return True


def _company_news_keywords(ticker: str) -> List[str]:
    symbol = str(ticker or "").strip().upper()
    if not symbol:
        return []
    keywords: list[str] = [symbol]
    mapped = COMPANY_MAP.get(symbol)
    if isinstance(mapped, str) and mapped.strip() and mapped.upper() != symbol:
        keywords.append(mapped)
    for alias, value in COMPANY_MAP.items():
        if str(value or "").strip().upper() == symbol:
            keywords.append(str(alias))
    for alias, value in CN_TO_TICKER.items():
        if str(value or "").strip().upper() == symbol:
            keywords.append(str(alias))
    if symbol == "NVDA":
        keywords.extend(["Nvidia", "英伟达"])
    if symbol == "XIACY":
        keywords.extend(["Xiaomi", "小米"])
    if symbol == "LI":
        keywords.extend(["Li Auto", "理想", "理想汽车"])
    result: list[str] = []
    seen: set[str] = set()
    for keyword in keywords:
        text = str(keyword or "").strip()
        key = text.lower()
        if text and key not in seen:
            seen.add(key)
            result.append(text)
    return result


def _company_news_is_relevant(ticker: str, title: str, snippet: str = "") -> bool:
    keywords = _company_news_keywords(ticker)
    if not keywords:
        return True
    title_text = str(title or "")
    snippet_text = str(snippet or "")
    combined = f"{title_text} {snippet_text}".lower()
    negative_context = re.compile(r"\b(unrelated|not related|irrelevant)\s+(?:to\s+)?(?:nvidia|nvda|英伟达|xiaomi|li auto|tesla|microsoft|apple)\b", re.IGNORECASE)
    if negative_context.search(snippet_text):
        snippet_text = ""
        combined = title_text.lower()
    for keyword in keywords:
        kw = keyword.lower()
        if not kw:
            continue
        if _contains_cjk(kw):
            if kw in combined:
                return True
        elif len(kw) <= 5 and kw.replace(".", "").replace("-", "").isalnum():
            if re.search(rf"\b{re.escape(kw)}\b", combined, re.IGNORECASE):
                return True
        elif kw in combined:
            return True
    return False


# NOTE: NEWS_TAG_RULES is defined once at module top level (line ~55).
# Removed duplicate definition that was previously here.


def _keyword_match(text: str, keyword: str) -> bool:
    if not keyword:
        return False
    kw = keyword.lower()
    if _contains_cjk(kw):
        return kw in text
    if len(kw) <= 3 and kw.isalpha():
        return re.search(rf"\b{re.escape(kw)}\b", text) is not None
    return kw in text



def _headline_tags(text: str) -> List[str]:
    if not text:
        return []
    text_lower = text.lower()
    max_tags = max(1, _get_env_int("NEWS_TAG_MAX", 3))
    tags: List[str] = []
    for tag, keywords in NEWS_TAG_RULES:
        if any(_keyword_match(text_lower, kw) for kw in keywords):
            tags.append(tag)
            if len(tags) >= max_tags:
                break
    return tags



def _strip_trailing_source(title: str, source: str) -> str:
    """剥离标题末尾自带的来源后缀（P0-9: 防来源重复显示）。

    只剥离与 source 字段相同（忽略大小写）的尾部片段，
    例如 "Apple Rises - Yahoo Finance" + source="Yahoo Finance" -> "Apple Rises"。
    """
    clean_title = (title or "").strip()
    clean_source = (source or "").strip()
    if not clean_title or not clean_source:
        return clean_title
    pattern = re.compile(
        r"\s*[-–—|]\s*" + re.escape(clean_source) + r"\s*$",
        flags=re.IGNORECASE,
    )
    return pattern.sub("", clean_title).strip()


def _format_headline_line(
    date_str: str,
    title: str,
    source: str,
    url: str = "",
    snippet: str = "",
) -> str:
    tags = _headline_tags(f"{title} {snippet}".strip())
    tag_text = f"[{'/'.join(tags)}] " if tags else ""
    clean_source = (source or "").strip()
    # P0-9: 剥离标题尾部重复的来源，统一为 "[标题](url) — 来源 · 日期" 格式
    clean_title = _strip_trailing_source(title, clean_source) or "Untitled"
    display_title = f"[{clean_title}]({url})" if url else clean_title
    clean_snippet = (snippet or "").strip()
    if len(clean_snippet) > 160:
        clean_snippet = clean_snippet[:157] + "..."
    snippet_text = f" - {clean_snippet}" if clean_snippet else ""
    meta_parts = [p for p in (clean_source, date_str) if p]
    meta_text = f" — {' · '.join(meta_parts)}" if meta_parts else ""
    return f"{tag_text}{display_title}{meta_text}{snippet_text}".strip()


def _domain_from_url(url: str) -> str:
    return news_domain(url)



def _extract_datetime_from_text(text: str, now: datetime) -> Optional[datetime]:
    if not text:
        return None
    lowered = text.lower()

    # Relative English (e.g., "3 hours ago", "2 days ago")
    m = re.search(r"(\d{1,2})\s*(hours?|days?)\s+ago", lowered)
    if m:
        value = int(m.group(1))
        unit = m.group(2)
        if "hour" in unit:
            return now - timedelta(hours=value)
        return now - timedelta(days=value)

    # Relative Chinese (e.g., "3小时前", "2天前", "10分钟前")
    m = re.search(r"(\d{1,2})\s*(小时|天|分钟)前", text)
    if m:
        value = int(m.group(1))
        unit = m.group(2)
        if unit == "小时":
            return now - timedelta(hours=value)
        if unit == "分钟":
            return now - timedelta(minutes=value)
        return now - timedelta(days=value)

    # Absolute date: YYYY-MM-DD or YYYY/MM/DD
    m = re.search(r"(\d{4})[-/](\d{1,2})[-/](\d{1,2})", text)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except Exception:
            return None

    # Absolute date: Month DD, YYYY
    m = re.search(
        r"(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+(\d{1,2}),?\s+(\d{4})",
        text,
        re.IGNORECASE,
    )
    if m:
        try:
            month = m.group(1).title()
            day = int(m.group(2))
            year = int(m.group(3))
            month_map = {
                "Jan": 1,
                "Feb": 2,
                "Mar": 3,
                "Apr": 4,
                "May": 5,
                "Jun": 6,
                "Jul": 7,
                "Aug": 8,
                "Sep": 9,
                "Oct": 10,
                "Nov": 11,
                "Dec": 12,
            }
            return datetime(year, month_map[month], day)
        except Exception:
            return None

    return None



def _extract_datetime_from_url(url: str) -> Optional[datetime]:
    if not url:
        return None

    # Patterns like /2025/07/23/ or 2025-07-23
    m = re.search(r"(20\d{2})[-/](\d{1,2})[-/](\d{1,2})", url)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except Exception:
            return None

    # Pattern like 20250723 (avoid matching long ids by requiring separators nearby)
    m = re.search(r"(20\d{2})(\d{2})(\d{2})", url)
    if m:
        try:
            return datetime(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except Exception:
            return None

    return None



def _is_finnhub_news_url(url: str) -> bool:
    parsed = urlsplit(url)
    return parsed.hostname == "finnhub.io" and parsed.path.rstrip("/") == "/api/news"


def _resolve_finnhub_news_url(url: str) -> str:
    """仅访问已校验的 Finnhub 跳转端点，不自动跟随到未知地址。"""
    current = url
    for _ in range(3):
        parsed = urlsplit(current)
        if parsed.username or parsed.password or not is_safe_url(current):
            return ""
        if not _is_finnhub_news_url(current):
            return current
        try:
            response = _http_get_no_retry(current, allow_redirects=False, stream=True, timeout=(3, 4))
            try:
                if response.status_code not in (301, 302, 303, 307, 308):
                    return ""
                location = response.headers.get("Location")
                if not location:
                    return ""
                current = urljoin(current, location)
            finally:
                response.close()
        except requests.RequestException:
            return ""
    return ""


def _build_news_item(
    title: str,
    source: str,
    url: str = "",
    published_at: Any = None,
    snippet: str = "",
    ticker: Optional[str] = None,
    confidence: float = 0.7,
    retrieval_kind: str = "provider_feed",
) -> Dict[str, Any]:
    if not title:
        return {}
    normalized_url = (url or "").strip()
    if _is_finnhub_news_url(normalized_url):
        # 跳转由 provider 有界解析；构造函数本身不触发网络访问。
        normalized_url = ""
    published_date, published_precision = normalized_news_time(published_at)
    # Compute tags from headline + snippet for structured output
    tags = _headline_tags(f"{title} {snippet}".strip())
    return {
        "headline": title,
        "title": title,
        "url": normalized_url,
        "source": source or "Unknown",
        "snippet": snippet or "",
        "published_at": published_date,
        "datetime": published_date,
        "published_at_precision": published_precision,
        "retrieval_kind": retrieval_kind,
        "ticker": ticker,
        "confidence": confidence,
        "tags": tags,
    }


def _fallback_news_search_url(title: str, source: str = "") -> str:
    clean_title = str(title or "").strip()
    if not clean_title:
        return ""
    source_text = str(source or "").strip().lower()
    encoded = quote_plus(clean_title)
    if "yahoo" in source_text:
        return f"https://finance.yahoo.com/search?p={encoded}"
    if "benzinga" in source_text:
        return f"https://www.benzinga.com/search?search={encoded}"
    if "reuters" in source_text:
        return f"https://www.reuters.com/site-search/?query={encoded}"
    if "cnbc" in source_text:
        return f"https://www.cnbc.com/search/?query={encoded}"
    if "marketwatch" in source_text:
        return f"https://www.marketwatch.com/search?q={encoded}"
    return f"https://www.google.com/search?q={encoded}"


def _nested_get(mapping: Dict[str, Any], *keys: str) -> Any:
    current: Any = mapping
    for key in keys:
        if not isinstance(current, dict):
            return None
        current = current.get(key)
    return current


def _extract_article_title(article: Dict[str, Any]) -> str:
    return str(
        article.get("title")
        or article.get("headline")
        or _nested_get(article, "content", "title")
        or _nested_get(article, "content", "headline")
        or "No title"
    ).strip()


def _extract_article_source(article: Dict[str, Any]) -> str:
    return str(
        article.get("publisher")
        or article.get("source")
        or _nested_get(article, "content", "provider", "displayName")
        or _nested_get(article, "content", "provider", "name")
        or "Unknown source"
    ).strip()


def _extract_article_url(article: Dict[str, Any]) -> str:
    candidates = [
        article.get("link"),
        article.get("url"),
        _nested_get(article, "content", "canonicalUrl", "url"),
        _nested_get(article, "content", "clickThroughUrl", "url"),
        _nested_get(article, "content", "previewUrl"),
    ]
    for candidate in candidates:
        text = str(candidate or "").strip()
        if text.startswith(("http://", "https://")):
            return text
    return ""


def _extract_article_snippet(article: Dict[str, Any]) -> str:
    return str(
        article.get("summary")
        or article.get("description")
        or _nested_get(article, "content", "summary")
        or _nested_get(article, "content", "description")
        or ""
    ).strip()


def _extract_article_published_at(article: Dict[str, Any]) -> Any:
    return (
        article.get("providerPublishTime")
        or article.get("published_at")
        or article.get("datetime")
        or _nested_get(article, "content", "pubDate")
        or _nested_get(article, "content", "displayTime")
        or 0
    )



def format_news_items(items: List[Dict[str, Any]], title: str = "Latest News") -> str:
    if not items:
        return "No recent news available."
    lines: List[str] = []
    for idx, item in enumerate(items, 1):
        headline = item.get("headline") or item.get("title") or "No title"
        source = item.get("source") or "Unknown"
        url = item.get("url") or ""
        snippet = item.get("snippet") or ""
        date_str = item.get("published_at") or item.get("datetime") or "发布时间未知"
        line = _format_headline_line(date_str, headline, source, url, snippet)
        quality_label = news_quality_label(item)
        if quality_label:
            line += f"（{quality_label}）"
        lines.append(f"{idx}. {line}")
    return f"{title}:\n" + "\n".join(lines)



def _extract_search_items(text: str) -> List[Dict[str, str]]:
    items: List[Dict[str, str]] = []
    current: Dict[str, str] | None = None

    for line in text.splitlines():
        stripped = line.strip()
        if search_line_is_noise(stripped):
            continue
        if re.match(r"^\d+\.", stripped):
            if current:
                items.append(current)
            title = re.sub(r"^\d+\.\s*", "", stripped).strip()
            if search_line_is_noise(title):
                current = None
                continue
            current = {"title": title, "snippet": "", "url": ""}
            markdown = re.search(r"\[([^\]]+)\]\((https?://[^)]+)\)", title)
            if markdown:
                current["title"], current["url"] = markdown.groups()
            continue
        markdown = re.search(r"\[([^\]]+)\]\((https?://[^)]+)\)", stripped)
        if markdown:
            if current:
                items.append(current)
            current = {"title": markdown.group(1), "snippet": "", "url": markdown.group(2)}
            continue
        if stripped.startswith("http"):
            if current and not current.get("url"):
                current["url"] = stripped
            continue
        if stripped and current and not current.get("snippet"):
            current["snippet"] = stripped

    if current:
        items.append(current)

    return items



def _format_search_news_items(
    text: str,
    limit: int = 5,
    max_age_days: int = 7,
    now: Optional[datetime] = None,
) -> tuple[list[str], bool]:
    now = now or datetime.now(UTC).replace(tzinfo=None)
    items = _extract_search_items(text)
    enriched = []

    for item in items:
        title = item.get("title", "")
        snippet = item.get("snippet", "")
        if not _headline_is_useful(title, snippet):
            continue
        candidate_text = f"{title} {snippet}"
        dt = _extract_datetime_from_text(candidate_text, now)
        if not dt and item.get("url"):
            dt = _extract_datetime_from_url(item["url"])
        age_days = (now - dt).days if dt else None
        url = item.get("url", "")
        source = _domain_from_url(url)
        enriched.append(
            {
                "title": title,
                "snippet": snippet,
                "url": url,
                "source": source,
                "date": dt,
                "age_days": age_days,
            }
        )

    recent = [
        item
        for item in enriched
        if item["date"] and timedelta(0) <= (now - item["date"]) <= timedelta(days=max_age_days)
    ]
    use_items = recent if recent else enriched

    lines: List[str] = []
    for item in use_items[:limit]:
        date_str = item["date"].strftime("%Y-%m-%d") if item["date"] else "未知日期"
        source = item["source"] or "source"
        url = item["url"] or ""
        lines.append(
            _format_headline_line(
                date_str,
                item["title"],
                source,
                url,
                item.get("snippet", ""),
            )
            + "（检索线索，发布时间与原文待核实）"
        )

    return lines, bool(recent)



def _build_search_news_items(
    text: str,
    limit: int = 5,
    max_age_days: int = 7,
    now: Optional[datetime] = None,
) -> List[Dict[str, Any]]:
    now = now or datetime.now(UTC).replace(tzinfo=None)
    items = _extract_search_items(text)
    enriched = []

    for item in items:
        title = item.get("title", "")
        snippet = item.get("snippet", "")
        if not _headline_is_useful(title, snippet):
            continue
        candidate_text = f"{title} {snippet}"
        dt = _extract_datetime_from_text(candidate_text, now)
        if not dt and item.get("url"):
            dt = _extract_datetime_from_url(item["url"])
        age_days = (now - dt).days if dt else None
        url = item.get("url", "")
        source = _domain_from_url(url)
        enriched.append(
            {
                "title": title,
                "snippet": snippet,
                "url": url,
                "source": source,
                "date": dt,
                "age_days": age_days,
            }
        )

    recent = [
        item
        for item in enriched
        if item["date"] and timedelta(0) <= (now - item["date"]) <= timedelta(days=max_age_days)
    ]
    use_items = recent if recent else enriched

    results: List[Dict[str, Any]] = []
    for item in use_items[:limit]:
        published_at = item["date"].strftime("%Y-%m-%d") if item["date"] else None
        results.append(
            _build_news_item(
                title=item["title"],
                source=item["source"] or "search",
                url=item["url"],
                published_at=None,
                snippet=item.get("snippet", ""),
                confidence=0.4,
                retrieval_kind="search_snippet",
            )
        )
        if results[-1]:
            results[-1]["date_hint"] = published_at
            results[-1]["date_hint_basis"] = "search_text_or_url"
    return prepare_news_items([item for item in results if item], now=now.replace(tzinfo=UTC), max_age_hours=max_age_days * 24)



def _parse_rss_items(
    xml_text: str,
    limit: int = 5,
    max_age_days: int = 2,
    now: Optional[datetime] = None,
) -> tuple[list[str], bool]:
    now = now or datetime.now(UTC).replace(tzinfo=None)
    lines: List[str] = []
    try:
        root = ET.fromstring(xml_text)
    except Exception:
        return [], False

    items = root.findall(".//item")
    for item in items:
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        if not title or not pub_date:
            continue
        if not _headline_is_useful(title, ""):
            continue

        try:
            dt = parsedate_to_datetime(pub_date)
        except Exception:
            dt = None
        if not dt:
            continue
        if dt.tzinfo:
            dt = dt.astimezone(UTC).replace(tzinfo=None)

        if not timedelta(0) <= (now - dt) <= timedelta(days=max_age_days):
            continue

        source = _domain_from_url(link)
        date_str = dt.strftime("%Y-%m-%d")
        lines.append(_format_headline_line(date_str, title, source, link))
        if len(lines) >= limit:
            break

    return lines, bool(lines)



def _fetch_rss_headlines(
    feed_urls: List[str],
    limit: int = 5,
    max_age_days: int = 2,
) -> tuple[list[str], bool]:
    all_lines: List[str] = []
    feeds_to_try = feed_urls[:_MAX_RSS_FEEDS]
    for url in feeds_to_try:
        try:
            resp = _rss_get(url, timeout=_RSS_TIMEOUT)
            if resp.status_code != 200:
                continue
            lines, ok = _parse_rss_items(resp.text, limit=limit, max_age_days=max_age_days)
            if ok:
                all_lines.extend(lines)
        except Exception:
            continue
        if len(all_lines) >= limit:
            break
    return all_lines[:limit], bool(all_lines)



def _fetch_finnhub_market_news(limit: int = 5, max_age_hours: int = 48) -> tuple[list[str], bool]:
    if not finnhub_client:
        return [], False

    now = datetime.now(UTC).replace(tzinfo=None)
    try:
        items = finnhub_client.general_news("general")
    except Exception:
        return [], False

    lines = []
    for item in items or []:
        ts = item.get("datetime")
        if not ts:
            continue
        try:
            dt = datetime.utcfromtimestamp(ts)
        except Exception:
            continue
        if not timedelta(0) <= (now - dt) <= timedelta(hours=max_age_hours):
            continue
        title = item.get("headline") or item.get("summary") or "No title"
        snippet = item.get("summary") or ""
        if not _headline_is_useful(title, snippet):
            continue
        source = item.get("source") or "finnhub"
        url = item.get("url") or ""
        lines.append(
            _format_headline_line(
                dt.strftime("%Y-%m-%d"),
                title,
                source,
                url,
                snippet,
            )
        )
        if len(lines) >= limit:
            break
    return lines, bool(lines)

MARKET_INDICES = {
    "^GSPC": "S&P 500 index",
    "^IXIC": "Nasdaq Composite index",
    "^DJI": "Dow Jones Industrial Average",
    "^RUT": "Russell 2000 index",
    "^VIX": "VIX volatility index",
    "^NYA": "NYSE Composite index",
    "^FTSE": "FTSE 100 index",
    "^N225": "Nikkei 225 index",
    "^HSI": "Hang Seng index"
}


def _is_market_index(ticker: str) -> bool:
    """判断ticker是否为市场指数"""
    # 方法1: 检查是否在已知指数列表中
    if ticker in MARKET_INDICES:
        return True

    # 方法2: 检查常见指数命名模式
    index_patterns = [
        r'^\^',      # 以 ^ 开头（Yahoo Finance指数标记）
        r'SPX$',     # S&P 500 的另一种写法
        r'NDX$',     # Nasdaq 100
        r'DJI$',     # Dow Jones
    ]

    for pattern in index_patterns:
        if re.match(pattern, ticker):
            return True

    return False


def _get_index_news(ticker: str, limit: int = 5) -> List[Dict[str, Any]]:
    """
    专门为市场指数获取新闻的方法（结构化输出）。
    策略：通过搜索获取宏观市场新闻和指数分析。
    """
    friendly_name = MARKET_INDICES.get(ticker, ticker.replace('^', ''))

    logger.info(f"  → Detected market index: {friendly_name}")
    logger.info("  → Using specialized search strategy for index news...")

    # 策略1: 搜索指数最近表现和分析
    current_date = datetime.now().strftime('%B %Y')
    search_queries = [
        f"{friendly_name} recent performance analysis {current_date}",
        f"{friendly_name} market news today",
        f"What's driving {friendly_name} this week"
    ]

    all_results = []
    for query in search_queries[:2]:  # 只用前2个查询，避免过多请求
        try:
            results = search(query)
            if results and "No search results" not in results:
                all_results.append(results)
            time.sleep(1)
        except Exception as e:
            logger.info(f"  → Search failed for '{query}': {e}")
            continue

    if not all_results:
        return []

    # 解析并格式化搜索结果
    combined_results = "\n\n".join(all_results)

    # 尝试从搜索结果中提取新闻标题和日期
    news_items: List[Dict[str, Any]] = []
    lines = combined_results.split('\n')

    for i, line in enumerate(lines):
        # 寻找标题模式（通常以数字开头）
        if re.match(r'^\d+\.', line.strip()):
            raw_title = line.strip()
            title = re.sub(r'^\d+\.\s*', '', raw_title).strip()
            window = ' '.join(lines[i:i+3])
            # 尝试找到日期信息
            date_match = re.search(r'(\d{1,2}\s+\w+\s+ago|\d{4}-\d{2}-\d{2}|\w+\s+\d{1,2},?\s+\d{4})',
                                  window, re.IGNORECASE)
            if not _is_reasonable_headline(title, window):
                continue
            if not _headline_is_useful(title, window):
                continue
            date_str = date_match.group(1) if date_match else None
            item = _build_news_item(
                title=title,
                source="search",
                url="",
                published_at=date_str,
                snippet=window,
                ticker=ticker,
                confidence=0.4,
                retrieval_kind="search_snippet",
            )
            if item:
                news_items.append(item)

            if len(news_items) >= limit:
                break

    return news_items


def _fast_company_news_links(ticker: str, limit: int = 5) -> List[Dict[str, Any]]:
    symbol = str(ticker or "").strip().upper()
    if not symbol:
        return []
    rows = [
        {
            "title": f"{symbol} Yahoo Finance news",
            "source": "Yahoo Finance",
            "url": f"https://finance.yahoo.com/quote/{quote_plus(symbol)}/news",
            "published_at": None,
            "retrieval_kind": "search_snippet",
            "snippet": "Fast linked news entry for latency-sensitive brief answers.",
            "ticker": symbol,
            "confidence": 0.5,
        },
        {
            "title": f"{symbol} latest stock news search",
            "source": "Search",
            "url": f"https://www.google.com/search?q={quote_plus(symbol + ' latest stock news')}",
            "published_at": None,
            "retrieval_kind": "search_snippet",
            "snippet": "Fast search fallback when live headline APIs are slow or rate-limited.",
            "ticker": symbol,
            "confidence": 0.45,
        },
    ]
    return rows[: max(1, min(limit, len(rows)))]


def _get_finnhub_company_news(ticker: str, limit: int, days: int = 7) -> List[Dict[str, Any]]:
    if not finnhub_client:
        raise MarketDataProviderError("provider_not_configured")
    try:
        logger.info(f"Trying Finnhub news for {ticker}")
        to_date = date.today().strftime("%Y-%m-%d")
        from_date = (date.today() - timedelta(days=max(1, min(int(days), 365)))).strftime("%Y-%m-%d")
        news = finnhub_client.company_news(ticker, _from=from_date, to=to_date)
        if not news:
            return []
        candidates = [article for article in news if isinstance(article, dict)
                      and _headline_is_useful(article.get("headline", ""), article.get("summary", ""))
                      and _company_news_is_relevant(ticker, article.get("headline", ""), article.get("summary", ""))][:max(1, limit * 2)]
        relay_urls = list(dict.fromkeys(str(article.get("url") or "") for article in candidates
                                       if _is_finnhub_news_url(str(article.get("url") or ""))))
        with ThreadPoolExecutor(max_workers=4) as pool:
            resolved = dict(zip(relay_urls, pool.map(_resolve_finnhub_news_url, relay_urls)))
        items = []
        for article in candidates:
            title = article.get('headline', 'No title')
            snippet = article.get('summary') or ""
            if not _headline_is_useful(title, snippet):
                continue
            if not _company_news_is_relevant(ticker, title, snippet):
                continue
            source = article.get('source', 'Unknown')
            pub_time = article.get('datetime', 0)
            url = article.get('url') or ''
            url = resolved.get(url, url)
            if not url:
                continue
            item = _build_news_item(
                title=title,
                source=source,
                url=url,
                published_at=pub_time,
                snippet=snippet,
                ticker=ticker,
                confidence=0.8,
            )
            if item:
                items.append(item)
            if len(items) >= limit:
                break
        if candidates and not items:
            raise MarketDataProviderError("provider_links_unavailable")
        return items
    except MarketDataProviderError:
        raise
    except Exception as e:
        logger.info("Finnhub 新闻获取失败：%s", type(e).__name__)
        raise MarketDataProviderError("provider_request_failed") from None


def _get_yfinance_company_news(ticker: str, limit: int) -> List[Dict[str, Any]]:
    """只调用一次 yfinance news provider，并输出可追溯的真实新闻条目。"""
    if not _yfinance_news_available():
        raise MarketDataProviderError("provider_cooldown")
    try:
        rows = create_ticker(ticker).news
        items: List[Dict[str, Any]] = []
        for article in rows or []:
            if not isinstance(article, dict):
                continue
            title = _extract_article_title(article)
            snippet = _extract_article_snippet(article)
            if not _headline_is_useful(title, snippet):
                continue
            if not _is_market_index(ticker) and not _company_news_is_relevant(ticker, title, snippet):
                continue
            item = _build_news_item(
                title=title,
                source=_extract_article_source(article),
                url=_extract_article_url(article),
                published_at=_extract_article_published_at(article),
                snippet=snippet,
                ticker=ticker,
                confidence=0.7,
            )
            if item:
                items.append(item)
            if len(items) >= limit:
                break
        return items
    except Exception as exc:
        logger.info("yfinance 新闻获取失败：%s %s", ticker, type(exc).__name__)
        _mark_yfinance_news_unavailable(exc)
        raise MarketDataProviderError("provider_request_failed") from None


def _get_authoritative_company_news(ticker: str, limit: int) -> List[Dict[str, Any]]:
    try:
        rows = search_authoritative_feeds(
            f"{ticker} stock news",
            max_results=max(limit * 3, 8),
            authoritative_only=False,
        )
    except Exception as e:
        logger.info(f"Authoritative company news fetch failed for {ticker}: {e}")
        return []

    items: List[Dict[str, Any]] = []
    seen_urls: set[str] = set()
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        title = str(row.get("title") or row.get("headline") or "").strip()
        snippet = str(row.get("snippet") or row.get("summary") or "").strip()
        url = str(row.get("url") or "").strip()
        if not title or not url:
            continue
        if url in seen_urls:
            continue
        if not _headline_is_useful(title, snippet):
            continue
        if not _company_news_is_relevant(ticker, title, snippet):
            continue
        item = _build_news_item(
            title=title,
            source=str(row.get("source") or row.get("domain") or "authoritative_feeds"),
            url=url,
            published_at=row.get("published_date") or row.get("published_at") or row.get("date"),
            snippet=snippet,
            ticker=ticker,
            confidence=0.7,
        )
        if item:
            seen_urls.add(url)
            items.append(item)
        if len(items) >= limit:
            break
    return items


def get_company_news(ticker: str, limit: int = 5, fast: bool = False, max_age_hours: int = 168) -> List[Dict[str, Any]] | Dict[str, Any]:
    """通过统一网关获取公司新闻；`fast` 仅为旧调用签名兼容，不生成搜索占位条目。"""
    del fast
    from backend.services.market_data_gateway import get_market_data_gateway

    hours = max(1, int(max_age_hours))
    limit = max(1, min(int(limit), 20))
    result = get_market_data_gateway().get_news(ticker, limit=limit, days=ceil(hours / 24))
    rows = result.get("data") if isinstance(result, dict) else None
    if not isinstance(rows, list) or result.get("error_code"):
        attempted = list(result.get("attempted_providers") or [])
        failures = list(result.get("provider_failures") or [])
        attempted.append("web_search")
        name = next((name for name in _company_news_keywords(ticker) if name != ticker), ticker)
        try:
            text = search(f'{ticker} {name} latest company news past {ceil(hours / 24)} days')
            if not text or str(text).lower().startswith("search error:"):
                failures.append("search_request_failed")
            else:
                found = _build_search_news_items(str(text), limit=limit * 3, max_age_days=ceil(hours / 24))
                found = [row for row in found if row.get("url") and _company_news_is_relevant(ticker, row.get("title", ""), row.get("snippet", ""))][:limit]
                if found:
                    for row in found:
                        row.update(ticker=ticker, provider="web_search", degraded=True,
                                   attempted_providers=attempted, provider_failures=failures)
                    return prepare_news_items(found, ticker=ticker, max_age_hours=hours)
                failures.append("search_no_matching_results")
        except Exception as exc:
            logger.info("公司新闻补查失败：%s", type(exc).__name__)
            failures.append("search_request_failed")
        empty = bool(failures) and all(code in {"provider_no_results", "search_no_matching_results"} for code in failures)
        return {"status": "empty" if empty else "unavailable", "error": "news_no_matching_results" if empty else "market_data_unavailable",
                "error_code": "news_no_matching_results" if empty else "market_data_unavailable", "data": [], "ticker": ticker,
                "attempted_providers": attempted, "provider_failures": failures,
                "summary": "已检索这些来源，但没有找到匹配条目。" if empty else "新闻来源未能提供可用结果；这不表示该公司没有新闻。"}
    output: List[Dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        item = dict(row)
        item.update(
            {
                "provider": result.get("provider"),
                "as_of": result.get("as_of"),
                "quality": result.get("quality"),
                "degraded": result.get("degraded"),
                "attempted_providers": result.get("attempted_providers", []),
                "provider_failures": result.get("provider_failures", []),
            }
        )
        output.append(item)
    return prepare_news_items(output, ticker=ticker, max_age_hours=hours)



_RELIABILITY_DOMAIN_SCORE_HINTS: Dict[str, float] = {
    "sec.gov": 0.98,
    "reuters.com": 0.95,
    "bloomberg.com": 0.94,
    "wsj.com": 0.92,
    "ft.com": 0.90,
    "cnbc.com": 0.88,
    "marketwatch.com": 0.86,
    "finance.yahoo.com": 0.84,
    "nasdaq.com": 0.84,
    "investing.com": 0.80,
    "fool.com": 0.72,
    "seekingalpha.com": 0.74,
}

_RELIABILITY_SOURCE_SCORE_HINTS: Dict[str, float] = {
    "sec": 0.98,
    "reuters": 0.95,
    "bloomberg": 0.94,
    "wall street journal": 0.92,
    "wsj": 0.92,
    "financial times": 0.90,
    "cnbc": 0.88,
    "marketwatch": 0.86,
    "yahoo": 0.84,
    "nasdaq": 0.84,
    "investing": 0.80,
    "fool": 0.72,
    "seeking alpha": 0.74,
}


def score_news_source_reliability(source: str = "", url: str = "") -> Dict[str, Any]:
    """Rule-based source reliability score for a news item."""
    source_text = str(source or "").strip()
    domain = _domain_from_url(str(url or ""))
    score = 0.55
    reason = "default"

    if domain:
        for hint, hint_score in _RELIABILITY_DOMAIN_SCORE_HINTS.items():
            if domain_matches(domain, hint):
                score = hint_score
                reason = f"domain:{hint}"
                break

    if reason == "default" and source_text and not str(url or "").strip():
        lowered = source_text.lower()
        for hint, hint_score in _RELIABILITY_SOURCE_SCORE_HINTS.items():
            if hint in lowered:
                score = hint_score
                reason = f"source:{hint}"
                break

    if score >= 0.9:
        tier = "high"
    elif score >= 0.8:
        tier = "medium_high"
    elif score >= 0.65:
        tier = "medium"
    else:
        tier = "low"

    return {
        "source": source_text,
        "url": url,
        "domain": domain,
        "reliability_score": round(float(score), 4),
        "reliability_tier": tier,
        "reason": reason,
    }


def _to_date_candidate(value: Any) -> Optional[date]:
    if value is None:
        return None
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, (int, float)):
        try:
            return datetime.utcfromtimestamp(float(value)).date()
        except Exception:
            return None

    text = str(value).strip()
    if not text:
        return None

    text = text.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(text).date()
    except Exception:
        pass

    fmts = [
        "%Y-%m-%d",
        "%Y/%m/%d",
        "%b %d, %Y",
        "%B %d, %Y",
        "%d %b %Y",
        "%d %B %Y",
    ]
    for fmt in fmts:
        try:
            return datetime.strptime(text, fmt).date()
        except Exception:
            continue
    return None


def _within_window(candidate: Optional[date], start_date: date, end_date: date) -> bool:
    if candidate is None:
        return False
    return start_date <= candidate <= end_date


def get_event_calendar(ticker: str, days_ahead: int = 30) -> Dict[str, Any]:
    """Get upcoming earnings/dividend/macro events (free-first)."""
    today = datetime.now(UTC).date()
    days = max(1, min(int(days_ahead or 30), 120))
    end_date = today + timedelta(days=days)
    result: Dict[str, Any] = {
        "ticker": str(ticker or "").upper(),
        "source": "yfinance+search",
        "as_of": datetime.now(UTC).isoformat(),
        "days_ahead": days,
        "earnings_events": [],
        "dividend_events": [],
        "macro_events": [],
        "discovery_candidates": [],
        "error": None,
    }
    if not ticker:
        result["error"] = "ticker_required"
        return result

    try:
        stock = create_ticker(ticker)
        calendar_payload = getattr(stock, "calendar", None)
        if isinstance(calendar_payload, dict):
            result["coverage_window"] = {"direction": "future", "value": days, "unit": "days", "days_ahead": days,
                                         "scope": "provider_calendar", "exhaustive": False, "as_of": result["as_of"]}
            for key, raw_value in calendar_payload.items():
                values = raw_value if isinstance(raw_value, list) else [raw_value]
                for item in values:
                    candidate = _to_date_candidate(item)
                    if not _within_window(candidate, today, end_date):
                        continue
                    key_text = str(key or "").lower()
                    event = {
                        "date": candidate.isoformat(),
                        "title": str(key or "calendar_event"),
                        "source": "yfinance_calendar",
                        "status": "scheduled",
                        "verification": "provider_reported",
                        "occurred_at": None,
                    }
                    if "earn" in key_text:
                        result["earnings_events"].append(event)
                    elif "dividend" in key_text or "ex-dividend" in key_text:
                        result["dividend_events"].append(event)

        earnings_dates = getattr(stock, "earnings_dates", None)
        if earnings_dates is not None and not getattr(earnings_dates, "empty", True):
            result["coverage_window"] = {"direction": "future", "value": days, "unit": "days", "days_ahead": days,
                                         "scope": "provider_calendar", "exhaustive": False, "as_of": result["as_of"]}
            for idx, _row in earnings_dates.head(8).iterrows():
                candidate = _to_date_candidate(idx)
                if not _within_window(candidate, today, end_date):
                    continue
                result["earnings_events"].append(
                    {
                        "date": candidate.isoformat(),
                        "title": "Earnings Date",
                        "source": "yfinance_earnings_dates",
                        "status": "scheduled",
                        "verification": "provider_reported",
                        "occurred_at": None,
                    }
                )
    except Exception as e:
        result["provider_failures"] = ["provider_rate_limited" if type(e).__name__ == "YFRateLimitError" else "provider_request_failed"]
        logger.info(f"[News] get_event_calendar yfinance failed for {ticker}: {e}")

    macro_query = (
        f"US economic calendar next {days} days CPI PCE FOMC NFP GDP release dates"
    )
    macro_keywords = ("fomc", "cpi", "pce", "nonfarm", "payroll", "gdp", "inflation")
    try:
        text = search(macro_query)
        if isinstance(text, str) and text.strip():
            lines = [line.strip("-• ").strip() for line in text.splitlines() if line.strip()]
            for line in lines[:40]:
                lowered = line.lower()
                if not any(k in lowered for k in macro_keywords):
                    continue
                candidate = None
                iso_match = re.search(r"(20\d{2}-\d{2}-\d{2})", line)
                if iso_match:
                    candidate = _to_date_candidate(iso_match.group(1))
                else:
                    md_match = re.search(
                        r"((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+20\d{2})",
                        line,
                        flags=re.IGNORECASE,
                    )
                    if md_match:
                        candidate = _to_date_candidate(md_match.group(1))

                if candidate and not _within_window(candidate, today, end_date):
                    continue

                result["discovery_candidates"].append(
                    {
                        "date": None,
                        "date_hint": candidate.isoformat() if candidate else None,
                        "title": line[:160],
                        "source": "search_macro_calendar",
                        "verification": "discovery_only",
                        "reason": "event_date_not_verified",
                    }
                )
                if len(result["discovery_candidates"]) >= 8:
                    break
    except Exception as e:
        logger.info(f"[News] get_event_calendar macro search failed: {e}")

    def _dedupe_events(events: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        seen = set()
        output = []
        for event in events:
            if not isinstance(event, dict):
                continue
            key = (event.get("date"), event.get("title"), event.get("source"))
            if key in seen:
                continue
            seen.add(key)
            output.append(event)
        output.sort(key=lambda item: str(item.get("date") or "9999-99-99"))
        return output

    result["earnings_events"] = _dedupe_events(result["earnings_events"])
    result["dividend_events"] = _dedupe_events(result["dividend_events"])
    result["macro_events"] = _dedupe_events(result["macro_events"])

    if not result["earnings_events"] and not result["dividend_events"] and not result["macro_events"]:
        result["error"] = "no_calendar_events"
    return result


def _fetch_av_sentiment_feed(ticker: str, limit: int) -> Dict[str, Any]:
    """拉取 Alpha Vantage NEWS_SENTIMENT 原始 feed（供文本/结构化两个出口共用）。

    返回统一形态：
        {"feed": list | None, "error": str | None}
    - 成功：feed 为文章列表（可能为空列表），error=None
    - 失败/限流/无数据：feed=None，error 为人类可读原因

    诚实原则：不在此处编造任何分数，只负责把原始数据/错误如实带出。
    """
    if not ticker:
        return {"feed": None, "error": "ticker is required."}
    if not ALPHA_VANTAGE_API_KEY:
        return {"feed": None, "error": "ALPHA_VANTAGE_API_KEY not configured."}

    try:
        url = "https://www.alphavantage.co/query"
        params = {
            'function': 'NEWS_SENTIMENT',
            'tickers': ticker,
            'limit': limit,
            'apikey': ALPHA_VANTAGE_API_KEY,
        }
        response = _http_get(url, params=params, timeout=10)
        data = response.json()

        if not data or 'feed' not in data or not data.get('feed'):
            if isinstance(data, dict):
                if data.get('Note'):
                    return {"feed": None, "error": f"rate limited ({data.get('Note')})"}
                if data.get('Information'):
                    return {"feed": None, "error": str(data.get('Information'))}
                if data.get('Error Message'):
                    return {"feed": None, "error": str(data.get('Error Message'))}
            return {"feed": None, "error": "no data found."}

        return {"feed": data.get('feed', []), "error": None}
    except Exception as e:
        return {"feed": None, "error": f"fetch failed ({str(e)})"}


def _extract_ticker_sentiment(item: Dict[str, Any], symbol: str):
    """从单篇文章里取目标 ticker 的情绪分数/标签，缺失则回退整体情绪。"""
    symbol_upper = symbol.upper()
    for ts in item.get('ticker_sentiment', []):
        if ts.get('ticker', '').upper() == symbol_upper:
            return ts.get('ticker_sentiment_score'), ts.get('ticker_sentiment_label')
    if item.get('ticker_sentiment'):
        return None, None
    return item.get('overall_sentiment_score'), item.get('overall_sentiment_label')


def _current_sentiment_feed(feed: List[Dict[str, Any]], ticker: str) -> List[Dict[str, Any]]:
    """情绪只是供应商对当前报道的判断，去重且限定时间与主体。"""
    current = []
    for item in prepare_news_items(feed, ticker=ticker):
        quality = item["event_quality"]
        attributed = any(str(row.get("ticker") or "").upper() == ticker.upper()
                         for row in item.get("ticker_sentiment", []) if isinstance(row, dict))
        if quality["freshness"] != "fresh" or not item.get("url"):
            continue
        if not attributed and news_subject_match(ticker, item["title"], item.get("snippet", "")) != "headline":
            continue
        current.append(item)
    return current


def get_news_sentiment(ticker: str, limit: int = 5) -> str:
    """
    获取新闻情绪 (Alpha Vantage NEWS_SENTIMENT)
    """
    if not ticker:
        return "News Sentiment: ticker is required."

    if not ALPHA_VANTAGE_API_KEY:
        return "News Sentiment: ALPHA_VANTAGE_API_KEY not configured."

    try:
        fetched = _fetch_av_sentiment_feed(ticker, limit)
        if fetched.get("error") or fetched.get("feed") is None:
            return f"News Sentiment: {fetched.get('error') or 'no data found.'}"
        feed = _current_sentiment_feed(fetched["feed"], ticker)
        if not feed:
            return f"News Sentiment ({ticker}): 最近7天无可核对发布时间和主体的情绪样本。"

        lines = []
        scores: List[float] = []
        for i, item in enumerate(feed[:limit], 1):
            title = item.get('title', 'No title')
            source = item.get('source', 'Unknown')
            time_published = item.get('time_published', '')
            date_str = time_published[:8]
            if date_str and len(date_str) == 8:
                date_str = f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:]}"
            else:
                date_str = 'Unknown date'
            url = item.get('url') or item.get('link') or ''
            score, label = _extract_ticker_sentiment(item, ticker)
            sentiment_desc = "N/A"
            try:
                if score is not None:
                    score_val = float(score)
                    scores.append(score_val)
                    sentiment_desc = f"{label or 'Unknown'} ({score_val:.2f})"
                elif label:
                    sentiment_desc = label
            except Exception:
                if label:
                    sentiment_desc = label

            headline = f"[{title}]({url})" if url else title
            lines.append(f"{i}. [{date_str}] {headline} ({source}) 情绪: {sentiment_desc}")

        avg_text = ""
        if scores:
            avg_score = sum(scores) / len(scores)
            avg_text = f"\n平均情绪分数: {avg_score:.2f}"

        return f"News Sentiment ({ticker}):{avg_text}\n" + "\n".join(lines)
    except Exception as e:
        return f"News Sentiment: fetch failed ({str(e)})"


# 舆情分数进程内缓存：Alpha Vantage 免费版 25 次/天 + 1 次/秒，
# 监控引擎每 15 分钟扫描会迅速烧光配额。成功结果缓存 1 小时（可用环境变量覆盖）。
_SENTIMENT_SCORE_CACHE: Dict[str, tuple[float, Dict[str, Any]]] = {}


def _sentiment_cache_ttl_seconds() -> float:
    try:
        return float(os.getenv("NEWS_SENTIMENT_CACHE_TTL_SECONDS", "3600"))
    except (TypeError, ValueError):
        return 3600.0


def get_news_sentiment_score(ticker: str, limit: int = 10) -> Dict[str, Any]:
    """结构化版本的新闻舆情分数（供监控引擎等程序化调用）。

    与 get_news_sentiment 复用同一份 Alpha Vantage 抓取逻辑（_fetch_av_sentiment_feed），
    但返回结构化结果而非文本，便于规则引擎做阈值判断。

    返回:
        {"ticker": str, "score": float | None, "label": str | None,
         "article_count": int, "error": str | None}
    - score 为 N 篇文章中目标 ticker_sentiment_score 的平均值（保留 4 位小数）
    - 拿不到数据/限流/无情绪分时 score=None + error 说明原因（诚实原则：绝不编造分数）
    - label 依平均分粗分档：>=0.15 Bullish / <=-0.15 Bearish / 其余 Neutral
    - 成功结果进程内缓存 1 小时（NEWS_SENTIMENT_CACHE_TTL_SECONDS），节省 AV 免费配额
    """
    symbol = str(ticker or "").strip().upper()
    result: Dict[str, Any] = {
        "ticker": symbol,
        "score": None,
        "label": None,
        "article_count": 0,
        "error": None,
    }
    if not symbol:
        result["error"] = "ticker is required."
        return result

    # 缓存命中（只缓存成功结果，失败/限流不缓存以便尽快重试）
    ttl = _sentiment_cache_ttl_seconds()
    cached = _SENTIMENT_SCORE_CACHE.get(symbol)
    if cached and ttl > 0:
        cached_at, cached_result = cached
        if time.time() - cached_at < ttl:
            return dict(cached_result)
        _SENTIMENT_SCORE_CACHE.pop(symbol, None)

    fetched = _fetch_av_sentiment_feed(symbol, limit)
    if fetched.get("error") or fetched.get("feed") is None:
        result["error"] = fetched.get("error") or "no data found."
        return result

    feed = _current_sentiment_feed(fetched["feed"], symbol)
    scores: List[float] = []
    for item in feed[:limit]:
        score, _label = _extract_ticker_sentiment(item, symbol)
        if score is None:
            continue
        try:
            scores.append(float(score))
        except (TypeError, ValueError):
            continue

    if not scores:
        # 有文章但没有可用情绪分（如全部字段缺失）—— 视为数据不可用，不编造 0
        result["error"] = "no sentiment scores in feed."
        return result

    avg = sum(scores) / len(scores)
    if avg >= 0.15:
        label = "Bullish"
    elif avg <= -0.15:
        label = "Bearish"
    else:
        label = "Neutral"

    result["score"] = round(avg, 4)
    result["label"] = label
    result["article_count"] = len(scores)
    # 写入缓存（仅成功结果）
    if _sentiment_cache_ttl_seconds() > 0:
        _SENTIMENT_SCORE_CACHE[symbol] = (time.time(), dict(result))
    return result


def get_market_news_headlines(limit: int = 5) -> str:
    """
    市场泛化新闻：不带 ticker 的情况，抓取全球/美股要闻。
    使用搜索聚合并提取编号行作为标题，否则返回简短提示。
    """
    # 0) 官方 RSS（Reuters/Bloomberg），优先 48h 内
    bloomberg_default_feeds = [
        "https://feeds.bloomberg.com/markets/news.rss",
        "https://feeds.bloomberg.com/technology/news.rss",
        "https://feeds.bloomberg.com/politics/news.rss",
        "https://feeds.bloomberg.com/wealth/news.rss",
        "https://feeds.bloomberg.com/pursuits/news.rss",
        "https://feeds.bloomberg.com/businessweek/news.rss",
        "https://feeds.bloomberg.com/industries/news.rss",
    ]
    market_default_feeds = [
        "https://feeds.marketwatch.com/marketwatch/topstories/",
        "https://rss.nytimes.com/services/xml/rss/nyt/Business.xml",
        "https://seekingalpha.com/feed.xml",
    ]

    reuters_env = os.getenv("REUTERS_RSS_URLS", "").strip()
    reuters_feeds = [u.strip() for u in reuters_env.split(",") if u.strip()]

    bloomberg_env = os.getenv("BLOOMBERG_RSS_URLS", "").strip()
    bloomberg_env_feeds = [u.strip() for u in bloomberg_env.split(",") if u.strip()]
    if bloomberg_env_feeds:
        bloomberg_feeds = bloomberg_default_feeds + [
            u for u in bloomberg_env_feeds if u not in bloomberg_default_feeds
        ]
    else:
        bloomberg_feeds = bloomberg_default_feeds

    market_env = os.getenv("MARKET_NEWS_RSS_URLS", "").strip()
    market_env_feeds = [u.strip() for u in market_env.split(",") if u.strip()]
    if market_env_feeds:
        market_feeds = market_default_feeds + [
            u for u in market_env_feeds if u not in market_default_feeds
        ]
    else:
        market_feeds = market_default_feeds

    rss_feeds: List[str] = []
    seen_urls = set()
    for url in (bloomberg_feeds + market_feeds + reuters_feeds):
        if url and url not in seen_urls:
            seen_urls.add(url)
            rss_feeds.append(url)

    rss_lines, rss_ok = _fetch_rss_headlines(rss_feeds, limit=limit * 2, max_age_days=2)
    if rss_ok:
        return "最近48小时市场要闻(RSS):\n" + "\n".join(rss_lines[:limit])

    # 1) Finnhub 市场新闻（48h）
    finnhub_lines, finnhub_ok = _fetch_finnhub_market_news(limit=limit * 2, max_age_hours=48)
    if finnhub_ok:
        return "最近48小时市场要闻(Finnhub):\n" + "\n".join(finnhub_lines[:limit])

    # 2) 搜索聚合兜底
    queries = [
        "global stock market breaking news today",
        "US stock market headlines today",
        "market moving news today equities"
    ]
    combined = []
    for q in queries:
        try:
            res = search(q)
            combined.append(res)
        except Exception as e:
            logger.info(f"[MarketNews] search failed for '{q}': {e}")
            continue
    if not combined:
        return "未能获取可靠的市场热点信息，请直接查看 Bloomberg/Reuters/WSJ 等权威来源。"

    text = "\n\n".join(combined)
    lines, has_recent = _format_search_news_items(text, limit=limit, max_age_days=3)
    if not has_recent:
        lines, has_recent = _format_search_news_items(text, limit=limit, max_age_days=7)

    if not has_recent:
        retry_queries = [
            "global stock market news last 24 hours",
            "US stock market headlines last 24 hours",
            "market moving news past week site:reuters.com",
        ]
        retry_combined = []
        for q in retry_queries:
            try:
                res = search(q)
                retry_combined.append(res)
            except Exception as e:
                logger.info(f"[MarketNews] retry search failed for '{q}': {e}")
                continue
        if retry_combined:
            retry_text = "\n\n".join(retry_combined)
            retry_lines, retry_recent = _format_search_news_items(retry_text, limit=limit, max_age_days=7)
            if retry_lines and retry_recent:
                return "市场新闻检索线索（原文与发布时间待核实）:\n" + "\n".join(retry_lines)
            if retry_recent:
                lines = retry_lines
                has_recent = True

    if has_recent and lines:
        return "市场新闻检索线索（原文与发布时间待核实）:\n" + "\n".join(lines)

    return "近7天内未检索到可靠市场热点，请直接查看 Bloomberg/Reuters/WSJ 等权威来源。"
# ============================================
# 其他工具函数（保持不变或稍作修改）
# ============================================
