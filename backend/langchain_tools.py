#!/usr/bin/env python3
"""
LangChain tool registry for FinSight.

Uses the latest langchain-core @tool decorator with typed Pydantic schemas
so the tools can be bound to LangGraph/LCEL pipelines without extra glue code.
"""

from __future__ import annotations

from typing import Any, Dict, Literal, Optional
import json

from langchain_core.tools import tool
from pydantic import BaseModel, Field

from backend.tools.price_window import get_price_window_metrics as _get_price_window_metrics
from backend.tools.capital_allocation import get_sec_capital_allocation as _get_sec_capital_allocation
from backend.tools.macro import get_fred_data as _get_fred_data

# Prefer backend.tools; fall back to a sibling tools.py for compatibility.
try:  # pragma: no cover - import guard
    from backend.tools import (  # type: ignore
        analyze_historical_drawdowns as _analyze_historical_drawdowns,
        get_company_info as _get_company_info,
        get_company_news as _get_company_news,
        get_current_datetime as _get_current_datetime,
        get_economic_events as _get_economic_events,
        get_market_sentiment as _get_market_sentiment,
        get_performance_comparison as _get_performance_comparison,
        get_stock_price as _get_stock_price,
        get_stock_historical_data as _get_stock_historical_data,
        run_python_compute as _run_python_compute,
        search as _search,
        fetch_url_document as _fetch_url_document,
    )
except ImportError:  # pragma: no cover - backwards compatibility
    from tools import (  # type: ignore
        analyze_historical_drawdowns as _analyze_historical_drawdowns,
        get_company_info as _get_company_info,
        get_company_news as _get_company_news,
        get_current_datetime as _get_current_datetime,
        get_economic_events as _get_economic_events,
        get_market_sentiment as _get_market_sentiment,
        get_performance_comparison as _get_performance_comparison,
        get_stock_price as _get_stock_price,
        get_stock_historical_data as _get_stock_historical_data,
        run_python_compute as _run_python_compute,
        search as _search,
        fetch_url_document as _fetch_url_document,
    )

try:  # pragma: no cover - optional tools
    from backend.tools import (  # type: ignore
        get_authoritative_media_news as _get_authoritative_media_news,
        get_earnings_call_transcripts as _get_earnings_call_transcripts,
        get_earnings_estimates as _get_earnings_estimates,
        get_eps_revisions as _get_eps_revisions,
        get_event_calendar as _get_event_calendar,
        get_factor_exposure as _get_factor_exposure,
        get_official_macro_releases as _get_official_macro_releases,
        get_local_market_filings as _get_local_market_filings,
        get_option_chain_metrics as _get_option_chain_metrics,
        get_sec_filings as _get_sec_filings,
        get_sec_company_facts_quarterly as _get_sec_company_facts_quarterly,
        get_sec_material_events as _get_sec_material_events,
        get_sec_risk_factors as _get_sec_risk_factors,
        get_institutional_holdings as _get_institutional_holdings,
        get_institution_holdings_by_ticker as _get_institution_holdings_by_ticker,
        get_insider_transactions as _get_insider_transactions,
        get_holdings_overlap as _get_holdings_overlap,
        score_news_source_reliability as _score_news_source_reliability,
    )
except Exception:  # pragma: no cover - optional tools fallback
    try:
        from tools import (  # type: ignore
            get_authoritative_media_news as _get_authoritative_media_news,
            get_earnings_call_transcripts as _get_earnings_call_transcripts,
            get_earnings_estimates as _get_earnings_estimates,
            get_eps_revisions as _get_eps_revisions,
            get_event_calendar as _get_event_calendar,
            get_factor_exposure as _get_factor_exposure,
            get_official_macro_releases as _get_official_macro_releases,
            get_local_market_filings as _get_local_market_filings,
            get_option_chain_metrics as _get_option_chain_metrics,
            get_sec_filings as _get_sec_filings,
            get_sec_company_facts_quarterly as _get_sec_company_facts_quarterly,
            get_sec_material_events as _get_sec_material_events,
            get_sec_risk_factors as _get_sec_risk_factors,
            get_institutional_holdings as _get_institutional_holdings,
            get_institution_holdings_by_ticker as _get_institution_holdings_by_ticker,
            get_insider_transactions as _get_insider_transactions,
            get_holdings_overlap as _get_holdings_overlap,
            score_news_source_reliability as _score_news_source_reliability,
        )
    except Exception:  # pragma: no cover - compatibility mode
        _get_authoritative_media_news = None
        _get_earnings_call_transcripts = None
        _get_earnings_estimates = None
        _get_eps_revisions = None
        _get_option_chain_metrics = None
        _get_factor_exposure = None
        _get_official_macro_releases = None
        _get_local_market_filings = None
        _get_event_calendar = None
        _score_news_source_reliability = None
        _get_sec_filings = None
        _get_sec_company_facts_quarterly = None
        _get_sec_material_events = None
        _get_sec_risk_factors = None
        _get_institutional_holdings = None
        _get_institution_holdings_by_ticker = None
        _get_insider_transactions = None
        _get_holdings_overlap = None

# ============================================
# Pydantic input models (LangChain-friendly)
# ============================================

class StockTickerInput(BaseModel):
    """Ticker symbol input."""

    ticker: str = Field(
        description="Ticker or index symbol, e.g. 'AAPL', 'TSLA', '^GSPC'"
    )


class NewsTickerInput(BaseModel):
    """Ticker news input."""

    ticker: str = Field(description="Ticker or index symbol, e.g. 'AAPL', 'TSLA', '^GSPC'")
    limit: int = Field(default=5, ge=1, le=10, description="Maximum number of headlines")
    fast: bool = Field(default=False, description="Use fast linked fallback for latency-sensitive brief answers")
    max_age_hours: int = Field(default=168, ge=1, le=8760, description="新闻时间窗口（小时）")


class SearchQueryInput(BaseModel):
    """Free-form search query."""

    query: str = Field(description="Natural language finance/market search query")


class UrlFetchInput(BaseModel):
    """Safe URL fetch inputs."""

    url: str = Field(description="HTTP(S) URL to fetch")
    max_length: int = Field(default=6000, ge=500, le=20000, description="Maximum extracted text length")


class TickerComparisonInput(BaseModel):
    """Structured mapping for performance comparison."""

    tickers: Dict[str, str] = Field(
        description="Mapping of label to ticker, e.g. {'Apple': 'AAPL', 'NVIDIA': 'NVDA'}"
    )


class OptionChainInput(BaseModel):
    """Option-chain derived metric inputs."""

    ticker: str = Field(description="Ticker symbol, e.g. 'AAPL'")
    expiry: Optional[str] = Field(
        default=None,
        description="Optional expiry date in YYYY-MM-DD format",
    )


class EventCalendarInput(BaseModel):
    """Event calendar inputs."""

    ticker: str = Field(description="Ticker symbol, e.g. 'AAPL'")
    days_ahead: int = Field(default=30, ge=1, le=120, description="Forward window in days")


class SourceReliabilityInput(BaseModel):
    """News source reliability inputs."""

    source: str = Field(default="", description="Source name, e.g. Reuters")
    url: str = Field(default="", description="Optional article URL")


class AuthoritativeMediaInput(BaseModel):
    """Authoritative media retrieval inputs."""

    query: str = Field(description="Query for authoritative media coverage")
    max_results: int = Field(default=8, ge=1, le=20, description="Maximum article rows")
    authoritative_only: bool = Field(default=True, description="Keep only trusted media domains")
    max_age_hours: int = Field(default=168, ge=1, le=8760, description="新闻时间窗口（小时）")


class EarningsTranscriptInput(BaseModel):
    """Free transcript lookup inputs."""

    ticker: str = Field(description="Ticker symbol, e.g. 'AAPL'")
    limit: int = Field(default=6, ge=1, le=20, description="Maximum transcript rows")


class MacroOfficialInput(BaseModel):
    """Official macro release inputs (BLS/BEA/FED)."""

    query: str = Field(default="", description="Optional macro topic query, e.g. 'US CPI payrolls'")
    max_results: int = Field(default=10, ge=1, le=30, description="Maximum official release rows")
    include_content: bool = Field(default=False, description="就业查询实读最多一份已发现的 BLS Employment Situation 正文")


class FredDataInput(BaseModel):
    series_id: Optional[str] = None
    indicators: Optional[list[Literal["cpi", "fed_rate", "gdp_growth", "unemployment", "treasury_10y", "yield_spread", "nonfarm_payroll_change"]]] = None
    as_of: Optional[str] = Field(default=None, description="冻结 UTC 时刻（含时区）或日期，按 FRED vintage 核对")


class LocalFilingsInput(BaseModel):
    """Local market filing lookup inputs for CN/HK symbols."""

    ticker: str = Field(description="Ticker symbol, e.g. '600519.SS' or '0700.HK'")
    limit: int = Field(default=8, ge=1, le=20, description="Maximum filing rows")
    include_financial_facts: bool = Field(default=False, description="从已核验公告正文抽取带财期、币种和原文定位的财务数值")
    company_name: str = Field(default="", description="语义请求已确认的发行人名称")
    query: str = Field(default="", description="原始研究要求与财期范围")
    financial_metrics: Optional[list[str]] = Field(default=None, description="本轮实际需要抽取的规范财务指标")
    time_scope: Optional[dict[str, Any]] = None


_SEC_FILED_THROUGH_DESCRIPTION = "历史查询的资料截止日，按 SEC 申报日筛选（YYYY-MM-DD，含当日），范围限于 filings.recent。"


class SecFilingsInput(BaseModel):
    """SEC filing lookup inputs."""

    ticker: str = Field(description="US ticker symbol, e.g. 'AAPL'")
    forms: str = Field(
        default="10-K,10-Q,8-K",
        description="Comma-separated SEC form types, e.g. '10-K,8-K'",
    )
    limit: int = Field(default=12, ge=1, le=50, description="Maximum filing rows to return")
    include_content: bool = Field(default=False, description="读取最新年报/季报业务正文或最多6份8-K及每份2份官方附件")
    filed_through: str | None = Field(default=None, description=_SEC_FILED_THROUGH_DESCRIPTION)


class SecMaterialEventsInput(BaseModel):
    """SEC 8-K material events lookup inputs."""

    ticker: str = Field(description="US ticker symbol, e.g. 'AAPL'")
    limit: int = Field(default=10, ge=1, le=50, description="Maximum event rows to return")
    include_content: bool = Field(default=False, description="实读最多6份8-K及各2份官方附件，核对已宣布派息等事件")
    filed_through: str | None = Field(default=None, description=_SEC_FILED_THROUGH_DESCRIPTION)


class SecCompanyFactsInput(BaseModel):
    """SEC company facts quarterly inputs."""

    ticker: str = Field(description="US ticker symbol, e.g. 'AAPL'")
    limit: int = Field(default=8, ge=1, le=12, description="Maximum quarterly periods to return")
    time_scope: Optional[dict[str, Any]] = None
    calculations: Optional[list[dict[str, Any]]] = None


class PriceWindowInput(BaseModel):
    ticker: str
    sessions: int = Field(default=20, ge=1, le=252)
    metrics: Optional[list[Literal["cumulative_return", "max_drawdown", "volume_breakout"]]] = None
    as_of: Optional[str] = Field(default=None, description="冻结 UTC 时刻（含时区）或日期（UTC 当日结束）")
    price_basis: Literal["close"] = "close"


class CapitalAllocationInput(BaseModel):
    ticker: str
    frequency: Literal["quarterly", "annual"] = "quarterly"
    as_of: Optional[str] = Field(default=None, description="冻结 UTC 时刻（含时区）或日期（UTC 当日结束）")
    limit: int = Field(default=2, ge=1, le=8)


class InstitutionalHoldingsInput(BaseModel):
    """SEC 13F institutional holdings inputs."""

    cik_or_name: str = Field(description="SEC CIK, US ticker, or institution name")
    quarter: Optional[str] = Field(default=None, description="Optional quarter, e.g. 2025Q1")
    limit: int = Field(default=100, ge=1, le=500, description="Maximum holding rows")


class InstitutionHoldingsByTickerInput(BaseModel):
    """SEC 13F holder lookup inputs."""

    ticker: str = Field(description="US ticker symbol, e.g. 'AAPL'")
    limit: int = Field(default=50, ge=1, le=200, description="Maximum holder rows")


class InsiderTransactionsInput(BaseModel):
    """SEC Form 4 insider transaction inputs."""

    ticker: str = Field(description="US ticker symbol, e.g. 'AAPL'")
    days: int = Field(default=180, ge=1, le=720, description="Lookback window in days")
    limit: int = Field(default=50, ge=1, le=200, description="Maximum transaction rows")


class HoldingsOverlapInput(BaseModel):
    """Compare portfolio positions to an institution's 13F holdings."""

    positions: list[dict[str, Any]] = Field(
        description="Portfolio positions, e.g. [{'ticker':'AAPL','weight':0.6}]"
    )
    holder_cik_or_name: str = Field(description="SEC CIK, US ticker, or institution name")
    quarter: Optional[str] = Field(default=None, description="Optional quarter, e.g. 2025Q1")


class FactorExposureInput(BaseModel):
    """Portfolio factor exposure inputs."""

    positions: list[dict[str, Any]] = Field(
        description="Portfolio positions, e.g. [{'ticker':'AAPL','weight':0.6}]"
    )
    lookback_days: int = Field(default=252, ge=30, le=1260, description="Historical lookback window")


class EmptyInput(BaseModel):
    """No-argument tool input placeholder."""

    pass




class PythonComputeInput(BaseModel):
    """Restricted compute inputs over collected plan step outputs."""

    dataset_refs: list[str] = Field(description="Collected step refs, e.g. ['step:get_stock_price']")
    operation: str = Field(description="growth_rates/valuation_sanity/surprise_impact/ratio_table")
    params: dict[str, Any] = Field(default_factory=dict, description="Operation parameters; arbitrary code is rejected")
    datasets: dict[str, Any] = Field(default_factory=dict, description="Resolved step outputs injected by executor")
    timeout_s: float = Field(default=10.0, ge=1.0, le=30.0, description="Compute timeout in seconds")


# ============================================
# Tool definitions
# ============================================

@tool("get_stock_price", args_schema=StockTickerInput, return_direct=False)
def get_stock_price(ticker: str) -> str:
    """Fetch a live quote with multi-source fallback (Alpha Vantage -> Finnhub -> yfinance -> scrape)."""

    try:
        return _get_stock_price(ticker)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_stock_price failed: {exc}"


@tool("get_company_news", args_schema=NewsTickerInput, return_direct=False)
def get_company_news(ticker: str, limit: int = 5, fast: bool = False, max_age_hours: int = 168) -> str:
    """Retrieve the latest company or index headlines, ordered by recency."""

    try:
        news = _get_company_news(ticker, limit=limit, fast=fast, max_age_hours=max_age_hours)
        if isinstance(news, (list, dict)):
            return json.dumps(news, ensure_ascii=False)
        return str(news)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_company_news failed: {exc}"


@tool("get_company_info", args_schema=StockTickerInput, return_direct=False)
def get_company_info(ticker: str) -> str:
    """Return company fundamentals such as industry, market cap, website, and a short description."""

    try:
        return _get_company_info(ticker)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_company_info failed: {exc}"


@tool("search", args_schema=SearchQueryInput, return_direct=False)
def search(query: str) -> str:
    """Blend Tavily AI search (if configured) with DuckDuckGo/Wikipedia fallback for market context."""

    try:
        return _search(query)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"search failed: {exc}"


@tool("fetch_url_content", args_schema=UrlFetchInput, return_direct=False)
def fetch_url_content(url: str, max_length: int = 6000) -> str:
    """Fetch a safe HTTP(S) URL and extract title, source and readable page text."""

    try:
        payload = _fetch_url_document(url, max_length=max_length)
        if not isinstance(payload, dict):
            return json.dumps({"url": url, "error": "fetch_failed"}, ensure_ascii=False)
        return json.dumps(payload, ensure_ascii=False)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"fetch_url_content failed: {exc}"


@tool("get_market_sentiment", args_schema=EmptyInput, return_direct=False)
def get_market_sentiment() -> str:
    """Return current market fear/greed sentiment with the latest available index value."""

    try:
        return _get_market_sentiment()
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_market_sentiment failed: {exc}"


@tool("get_economic_events", args_schema=EmptyInput, return_direct=False)
def get_economic_events() -> str:
    """List near-term macro events (FOMC, CPI, payrolls) with dates for quick planning."""

    try:
        return _get_economic_events()
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_economic_events failed: {exc}"


@tool("get_official_macro_releases", args_schema=MacroOfficialInput, return_direct=False)
def get_official_macro_releases(query: str = "", max_results: int = 10, include_content: bool = False) -> str:
    """Get official macro release links from BLS/BEA/FED feeds."""

    if not callable(_get_official_macro_releases):
        return "get_official_macro_releases unavailable: backend.tools function not found"
    try:
        kwargs = {"include_content": True} if include_content else {}
        payload = _get_official_macro_releases(query=query, max_results=max_results, **kwargs)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_official_macro_releases failed: {exc}"


@tool("get_fred_data", args_schema=FredDataInput, return_direct=False)
def get_fred_data(series_id: Optional[str] = None, indicators: Optional[list[str]] = None, as_of: Optional[str] = None) -> str:
    """获取有明确期间、单位和来源的官方宏观指标；新增非农是 PAYEMS 月差人数，非存量。"""
    return json.dumps(_get_fred_data(series_id=series_id, indicators=indicators, as_of=as_of), ensure_ascii=False)


@tool("get_performance_comparison", args_schema=TickerComparisonInput, return_direct=False)
def get_performance_comparison(tickers: Dict[str, str]) -> str:
    """Compare multi-asset performance (YTD and 1Y) for a labeled ticker set."""

    try:
        return _get_performance_comparison(tickers)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_performance_comparison failed: {exc}"


@tool("analyze_historical_drawdowns", args_schema=StockTickerInput, return_direct=False)
def analyze_historical_drawdowns(ticker: str) -> str:
    """Summarize the largest drawdowns in the last ~20 years with duration and recovery time.

    This tool returns a textual summary. When the user asks how severe the drawdown was
    or requests a visual analysis, also call get_stock_historical_data and render_chart
    with chart_type='drawdown' so the answer includes a real data-bound chart.
    """

    try:
        return _analyze_historical_drawdowns(ticker)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"analyze_historical_drawdowns failed: {exc}"


@tool("get_technical_snapshot", args_schema=StockTickerInput, return_direct=False)
def get_technical_snapshot(ticker: str) -> str:
    """
    Compute a lightweight technical snapshot (MA/RSI/MACD) from recent daily prices.

    Returns a JSON string so the planner/synthesizer can reliably parse it.
    """

    try:
        data = _get_stock_historical_data(ticker, period="6mo", interval="1d")
        return technical_snapshot_from_history(ticker, data)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return json.dumps({"ticker": ticker, "error": "technical_snapshot_unavailable", "error_type": exc.__class__.__name__}, ensure_ascii=False)


def technical_snapshot_from_history(ticker: str, data: dict) -> str:
    """使用调用方已核验的日线计算指标，保留行情来源与取数限制。"""
    try:
        if not isinstance(data, dict):
            return json.dumps({"ticker": ticker, "error": "invalid_kline_payload"}, ensure_ascii=False)
        if data.get("error"):
            return json.dumps({"ticker": ticker, "error": data["error"], "source": data.get("source")}, ensure_ascii=False)
        if data.get("interval") not in (None, "1d"):
            return json.dumps({"ticker": ticker, "error": "daily_interval_required"}, ensure_ascii=False)

        kline = data.get("kline_data") or []
        if not isinstance(kline, list) or not kline:
            return json.dumps(
                {"ticker": ticker, "error": "no_kline_data", "source": data.get("source")}, ensure_ascii=False
            )

        from backend.tools.financial_facts import fact_number, normalize_currency
        from backend.tools.technical import _calc_ma, _calc_rsi, _calc_macd
        from backend.services.market_hours import filter_open_daily_bars
        from backend.services.data_contract import AssetContext

        kline = filter_open_daily_bars(kline, symbol=ticker, as_of=data.get("observed_at"))

        closes = []
        rows = []
        last_time = None
        for item in kline:
            if not isinstance(item, dict) or (close := fact_number(item.get("close"))) is None or close <= 0:
                return json.dumps({"ticker": ticker, "error": "invalid_close_data", "source": data.get("source")}, ensure_ascii=False)
            closes.append(close)
            rows.append(item)
            last_time = item.get("time") or item.get("datetime") or item.get("ts")

        if len(closes) < 30:
            return json.dumps(
                {
                    "ticker": ticker,
                    "error": "insufficient_points",
                    "points": len(closes),
                    "source": data.get("source"),
                },
                ensure_ascii=False,
            )

        import pandas as pd  # local import to keep cold-start minimal

        series = pd.Series(closes)
        close = float(series.iloc[-1])

        ma20 = _calc_ma(series, 20)
        ma50 = _calc_ma(series, 50)
        ma200 = _calc_ma(series, 200)
        rsi14 = _calc_rsi(series, 14)
        macd, signal, histogram = _calc_macd(series)
        recent = rows[-20:]
        lows = [fact_number(item.get("low")) for item in recent]
        highs = [fact_number(item.get("high")) for item in recent]
        opens = [fact_number(item.get("open")) for item in recent]
        complete_hlc = all(low is not None and high is not None and opening is not None
            and 0 < low <= min(opening, float(item["close"])) <= max(opening, float(item["close"])) <= high
            for item, low, high, opening in zip(recent, lows, highs, opens))
        support = min(lows) if complete_hlc else None
        resistance = max(highs) if complete_hlc else None
        currency = normalize_currency(data.get("currency"))
        source_time = str(last_time)[:10] if last_time else None
        missing = [key for key, value in {"support": support, "resistance": resistance,
            "currency": currency, "source_time": source_time}.items() if value is None]

        trend = "sideways"
        if ma20 is not None and ma50 is not None:
            if close > ma20 > ma50:
                trend = "uptrend"
            elif close < ma20 < ma50:
                trend = "downtrend"

        rsi_state = "neutral"
        if rsi14 is not None:
            if rsi14 >= 70:
                rsi_state = "overbought"
            elif rsi14 <= 30:
                rsi_state = "oversold"

        momentum = None
        if macd is not None and signal is not None:
            momentum = "bullish" if macd > signal else "bearish"

        payload = {
            "ticker": str(ticker).upper(),
            "subject": str(ticker).upper(),
            "kind": "technical_snapshot",
            "frequency": "daily",
            "interval": "1d",
            "points": len(closes),
            "as_of": last_time,
            "source_timestamp": source_time,
            "source_time_precision": data.get("source_time_precision") or ("date" if source_time else "unknown"),
            "source_time_status": "provided" if source_time else "unknown",
            "source_timezone": data.get("source_timezone"),
            "source": data.get("source"),
            "source_url": data.get("source_url"),
            "market_session": ("continuous_close" if AssetContext.from_symbol(ticker).market == "CRYPTO" else "regular_close") if last_time else "unknown",
            "price_basis": data.get("price_basis"),
            "currency": currency,
            "unit": currency,
            "support": support,
            "resistance": resistance,
            "support_resistance_window": 20,
            "support_resistance_definition": "min_low_max_high_over_last_20_available_daily_bars",
            "support_resistance_period_start": recent[0].get("time"),
            "support_resistance_period_end": recent[-1].get("time"),
            "indicator_parameters": {"ma": {"windows": [20, 50, 200], "method": "simple_moving_average"},
                "rsi": {"window": 14, "smoothing": "wilder_rma", "flat_value": 50.0, "unit": "index", "range": [0, 100]},
                "macd": {"fast": 12, "slow": 26, "signal": 9, "adjust": False, "histogram": "dif_minus_dea"}},
            "missing_metrics": missing,
            "close": close,
            "ma20": ma20,
            "ma50": ma50,
            "ma200": ma200,
            "rsi14": rsi14,
            "rsi_state": rsi_state,
            "macd": macd,
            "macd_signal": signal,
            "macd_hist": histogram,
            "momentum": momentum,
            "trend": trend,
        }
        for field in ("degraded", "attempted_providers", "provider_failures", "notes"):
            if field in data:
                payload[field] = data[field]
        payload["structured_data"] = dict(payload)
        return json.dumps(payload, ensure_ascii=False)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return json.dumps({"ticker": ticker, "error": "technical_snapshot_unavailable", "error_type": exc.__class__.__name__}, ensure_ascii=False)


@tool("get_current_datetime", args_schema=EmptyInput, return_direct=False)
def get_current_datetime() -> str:
    """Provide the current timestamp to anchor analysis and reporting."""

    try:
        return _get_current_datetime()
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_current_datetime failed: {exc}"


@tool("get_earnings_estimates", args_schema=StockTickerInput, return_direct=False)
def get_earnings_estimates(ticker: str) -> str:
    """Get forward earnings estimates and revision signal."""

    if not callable(_get_earnings_estimates):
        return "get_earnings_estimates unavailable: backend.tools function not found"
    try:
        payload = _get_earnings_estimates(ticker)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_earnings_estimates failed: {exc}"


@tool("get_eps_revisions", args_schema=StockTickerInput, return_direct=False)
def get_eps_revisions(ticker: str) -> str:
    """Get EPS revision table and trend signal."""

    if not callable(_get_eps_revisions):
        return "get_eps_revisions unavailable: backend.tools function not found"
    try:
        payload = _get_eps_revisions(ticker)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_eps_revisions failed: {exc}"


@tool("get_option_chain_metrics", args_schema=OptionChainInput, return_direct=False)
def get_option_chain_metrics(ticker: str, expiry: Optional[str] = None) -> str:
    """Get option-derived metrics such as IV, put/call ratio and skew."""

    if not callable(_get_option_chain_metrics):
        return "get_option_chain_metrics unavailable: backend.tools function not found"
    try:
        payload = _get_option_chain_metrics(ticker, expiry=expiry)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_option_chain_metrics failed: {exc}"


@tool("get_factor_exposure", args_schema=FactorExposureInput, return_direct=False)
def get_factor_exposure(positions: list[dict[str, Any]], lookback_days: int = 252) -> str:
    """Estimate portfolio factor exposures from free market data."""

    if not callable(_get_factor_exposure):
        return "get_factor_exposure unavailable: backend.tools function not found"
    try:
        payload = _get_factor_exposure(positions, lookback_days=lookback_days)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_factor_exposure failed: {exc}"


@tool("get_event_calendar", args_schema=EventCalendarInput, return_direct=False)
def get_event_calendar(ticker: str, days_ahead: int = 30) -> str:
    """Get upcoming earnings/dividend/macro events for a ticker."""

    if not callable(_get_event_calendar):
        return "get_event_calendar unavailable: backend.tools function not found"
    try:
        payload = _get_event_calendar(ticker, days_ahead=days_ahead)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_event_calendar failed: {exc}"


@tool("score_news_source_reliability", args_schema=SourceReliabilityInput, return_direct=False)
def score_news_source_reliability(source: str = "", url: str = "") -> str:
    """Score source reliability with rule-based heuristics."""

    if not callable(_score_news_source_reliability):
        return "score_news_source_reliability unavailable: backend.tools function not found"
    try:
        payload = _score_news_source_reliability(source=source, url=url)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"score_news_source_reliability failed: {exc}"


@tool("get_authoritative_media_news", args_schema=AuthoritativeMediaInput, return_direct=False)
def get_authoritative_media_news(query: str, max_results: int = 8, authoritative_only: bool = True, max_age_hours: int = 168) -> str:
    """Get authoritative media links from free publisher feeds."""

    if not callable(_get_authoritative_media_news):
        return "get_authoritative_media_news unavailable: backend.tools function not found"
    try:
        payload = _get_authoritative_media_news(
            query=query,
            max_results=max_results,
            authoritative_only=authoritative_only,
            max_age_hours=max_age_hours,
        )
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_authoritative_media_news failed: {exc}"


@tool("get_earnings_call_transcripts", args_schema=EarningsTranscriptInput, return_direct=False)
def get_earnings_call_transcripts(ticker: str, limit: int = 6) -> str:
    """Find free earnings-call transcript links and snippets."""

    if not callable(_get_earnings_call_transcripts):
        return "get_earnings_call_transcripts unavailable: backend.tools function not found"
    try:
        payload = _get_earnings_call_transcripts(ticker=ticker, limit=limit)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_earnings_call_transcripts failed: {exc}"


@tool("get_local_market_filings", args_schema=LocalFilingsInput, return_direct=False)
def get_local_market_filings(ticker: str, limit: int = 8, include_financial_facts: bool = False,
                             company_name: str = "", query: str = "", financial_metrics: Optional[list[str]] = None,
                             time_scope: Optional[dict[str, Any]] = None) -> str:
    """Find CN/HK exchange disclosures via free local filing sources."""

    if not callable(_get_local_market_filings):
        return "get_local_market_filings unavailable: backend.tools function not found"
    try:
        payload = _get_local_market_filings(ticker=ticker, limit=limit, include_financial_facts=include_financial_facts,
                                            company_name=company_name, query=query, financial_metrics=financial_metrics, time_scope=time_scope)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_local_market_filings failed: {exc}"


@tool("get_sec_filings", args_schema=SecFilingsInput, return_direct=False)
def get_sec_filings(ticker: str, forms: str = "10-K,10-Q,8-K", limit: int = 12,
                    include_content: bool = False, filed_through: str | None = None) -> str:
    """查询美股 SEC 申报。历史问题用 filed_through 限定申报日，用 include_content 读取正文及业绩附件。"""

    if not callable(_get_sec_filings):
        return "get_sec_filings unavailable: backend.tools function not found"
    try:
        cutoff = {"filed_through": filed_through} if filed_through is not None else {}
        payload = _get_sec_filings(ticker=ticker, forms=forms, limit=limit, include_content=include_content, **cutoff)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_sec_filings failed: {exc}"


@tool("get_sec_material_events", args_schema=SecMaterialEventsInput, return_direct=False)
def get_sec_material_events(ticker: str, limit: int = 10, include_content: bool = False,
                            filed_through: str | None = None) -> str:
    """查询美股 SEC 8-K 重大事项。历史问题用 filed_through 限定申报日，用 include_content 读取正文及附件。"""

    if not callable(_get_sec_material_events):
        return "get_sec_material_events unavailable: backend.tools function not found"
    try:
        cutoff = {"filed_through": filed_through} if filed_through is not None else {}
        payload = _get_sec_material_events(ticker=ticker, limit=limit, include_content=include_content, **cutoff)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_sec_material_events failed: {exc}"


@tool("get_sec_company_facts_quarterly", args_schema=SecCompanyFactsInput, return_direct=False)
def get_sec_company_facts_quarterly(ticker: str, limit: int = 8, time_scope: Optional[dict[str, Any]] = None,
    calculations: Optional[list[dict[str, Any]]] = None) -> str:
    """按请求财期取得 SEC CompanyFacts，并核对同口径两期计算。"""

    if not callable(_get_sec_company_facts_quarterly):
        return "get_sec_company_facts_quarterly unavailable: backend.tools function not found"
    try:
        payload = _get_sec_company_facts_quarterly(ticker=ticker, limit=limit, time_scope=time_scope, calculations=calculations)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_sec_company_facts_quarterly failed: {exc}"


@tool("get_price_window_metrics", args_schema=PriceWindowInput, return_direct=False)
def get_price_window_metrics(ticker: str, sessions: int = 20, metrics: Optional[list[str]] = None,
    as_of: Optional[str] = None, price_basis: str = "close") -> str:
    """按完成交易日计算可复核的收益、最大收盘回撤或量价突破，不含股息。"""
    return json.dumps(_get_price_window_metrics(ticker, sessions, metrics, as_of, price_basis), ensure_ascii=False)


@tool("get_sec_capital_allocation", args_schema=CapitalAllocationInput, return_direct=False)
def get_sec_capital_allocation(ticker: str, frequency: str = "quarterly", as_of: Optional[str] = None, limit: int = 2) -> str:
    """核对同季度或完整财年资本分配的现金支付及期末普通股净变化。"""
    return json.dumps(_get_sec_capital_allocation(ticker, frequency, as_of, limit), ensure_ascii=False)


@tool("get_sec_risk_factors", args_schema=StockTickerInput, return_direct=False)
def get_sec_risk_factors(ticker: str) -> str:
    """Extract latest SEC Item 1A risk factor excerpt for a US ticker."""

    if not callable(_get_sec_risk_factors):
        return "get_sec_risk_factors unavailable: backend.tools function not found"
    try:
        payload = _get_sec_risk_factors(ticker=ticker)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_sec_risk_factors failed: {exc}"


@tool("get_institutional_holdings", args_schema=InstitutionalHoldingsInput, return_direct=False)
def get_institutional_holdings(cik_or_name: str, quarter: Optional[str] = None, limit: int = 100) -> str:
    """Get institution-level SEC 13F holdings; 13F data is delayed after quarter end."""

    if not callable(_get_institutional_holdings):
        return "get_institutional_holdings unavailable: backend.tools function not found"
    try:
        payload = _get_institutional_holdings(cik_or_name=cik_or_name, quarter=quarter, limit=limit)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_institutional_holdings failed: {exc}"


@tool("get_institution_holdings_by_ticker", args_schema=InstitutionHoldingsByTickerInput, return_direct=False)
def get_institution_holdings_by_ticker(ticker: str, limit: int = 50) -> str:
    """Get a read-only SEC 13F holder lookup stub for a US ticker."""

    if not callable(_get_institution_holdings_by_ticker):
        return "get_institution_holdings_by_ticker unavailable: backend.tools function not found"
    try:
        payload = _get_institution_holdings_by_ticker(ticker=ticker, limit=limit)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_institution_holdings_by_ticker failed: {exc}"


@tool("get_insider_transactions", args_schema=InsiderTransactionsInput, return_direct=False)
def get_insider_transactions(ticker: str, days: int = 180, limit: int = 50) -> str:
    """Get recent SEC Form 4 insider transactions for a US ticker."""

    if not callable(_get_insider_transactions):
        return "get_insider_transactions unavailable: backend.tools function not found"
    try:
        payload = _get_insider_transactions(ticker=ticker, days=days, limit=limit)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_insider_transactions failed: {exc}"


@tool("get_holdings_overlap", args_schema=HoldingsOverlapInput, return_direct=False)
def get_holdings_overlap(
    positions: list[dict[str, Any]],
    holder_cik_or_name: str,
    quarter: Optional[str] = None,
) -> str:
    """Compare portfolio tickers against an institution's disclosed SEC 13F holdings."""

    if not callable(_get_holdings_overlap):
        return "get_holdings_overlap unavailable: backend.tools function not found"
    try:
        payload = _get_holdings_overlap(positions=positions, holder_cik_or_name=holder_cik_or_name, quarter=quarter)
        return json.dumps(payload, ensure_ascii=False) if isinstance(payload, (dict, list)) else str(payload)
    except Exception as exc:  # pragma: no cover - runtime data issues
        return f"get_holdings_overlap failed: {exc}"




@tool("run_python_compute", args_schema=PythonComputeInput, return_direct=False)
def run_python_compute(
    dataset_refs: list[str],
    operation: str,
    params: dict[str, Any] | None = None,
    datasets: dict[str, Any] | None = None,
    timeout_s: float = 10.0,
) -> str:
    """Run restricted deterministic calculations over already collected evidence."""

    try:
        payload = _run_python_compute(
            dataset_refs=dataset_refs,
            operation=operation,
            params=params or {},
            datasets=datasets or {},
            timeout_s=timeout_s,
        )
        return json.dumps(payload, ensure_ascii=False)
    except Exception as exc:  # pragma: no cover
        return f"run_python_compute failed: {exc}"


# ============================================
# Registry helpers
# ============================================

FINANCIAL_TOOLS = [
    get_fred_data,
    get_price_window_metrics,
    get_sec_capital_allocation,
    get_current_datetime,
    get_stock_price,
    get_technical_snapshot,
    get_option_chain_metrics,
    get_sec_filings,
    get_sec_material_events,
    get_sec_company_facts_quarterly,
    get_sec_risk_factors,
    get_institutional_holdings,
    get_institution_holdings_by_ticker,
    get_insider_transactions,
    get_holdings_overlap,
    run_python_compute,
    get_company_info,
    get_company_news,
    get_event_calendar,
    get_authoritative_media_news,
    get_earnings_call_transcripts,
    score_news_source_reliability,
    get_local_market_filings,
    fetch_url_content,
    search,
    get_market_sentiment,
    get_economic_events,
    get_official_macro_releases,
    get_earnings_estimates,
    get_eps_revisions,
    get_performance_comparison,
    analyze_historical_drawdowns,
    get_factor_exposure,
]


def get_tool_names() -> list[str]:
    """Return tool names in registry order."""

    return [tool.name for tool in FINANCIAL_TOOLS]


def get_tools_description() -> str:
    """Human-readable registry overview."""

    descriptions = []
    for i, tool in enumerate(FINANCIAL_TOOLS, 1):
        descriptions.append(f"{i}. {tool.name}: {tool.description}")
    return "\n".join(descriptions)


def get_tool_by_name(name: str) -> Optional[Any]:
    """Locate a tool by its registry name."""

    for tool in FINANCIAL_TOOLS:
        if tool.name == name:
            return tool
    return None


__all__ = [
    "get_fred_data",
    "get_price_window_metrics",
    "get_sec_capital_allocation",
    "FINANCIAL_TOOLS",
    "get_tool_names",
    "get_tools_description",
    "get_tool_by_name",
    "get_stock_price",
    "get_technical_snapshot",
    "get_option_chain_metrics",
    "get_sec_filings",
    "get_sec_material_events",
    "get_sec_company_facts_quarterly",
    "get_sec_risk_factors",
    "get_institutional_holdings",
    "get_institution_holdings_by_ticker",
    "get_insider_transactions",
    "get_holdings_overlap",
    "run_python_compute",
    "get_company_news",
    "get_event_calendar",
    "get_authoritative_media_news",
    "get_earnings_call_transcripts",
    "score_news_source_reliability",
    "get_local_market_filings",
    "get_company_info",
    "fetch_url_content",
    "search",
    "get_market_sentiment",
    "get_economic_events",
    "get_official_macro_releases",
    "get_earnings_estimates",
    "get_eps_revisions",
    "get_performance_comparison",
    "analyze_historical_drawdowns",
    "get_factor_exposure",
    "get_current_datetime",
]
