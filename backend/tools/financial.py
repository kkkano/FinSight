import logging
import re
import time
from datetime import datetime
from typing import List, Dict, Any
from urllib.parse import quote

from .yfinance_client import create_ticker
from .financial_facts import fact_date, market_cap_lines as _company_market_cap_lines

from .env import ALPHA_VANTAGE_API_KEY, OPENFIGI_API_KEY, EODHD_API_KEY, finnhub_client
from .http import _http_get, _http_post
from .search import search

logger = logging.getLogger(__name__)


def _quarter_label_to_date(label: Any) -> str | None:
    return fact_date(label)


def _build_table_payload(columns: List[str], row_series: List[tuple[str, List[Any]]]) -> dict | None:
    if not columns:
        return None

    index: List[str] = []
    data: List[Dict[str, Any]] = []
    for row_name, values in row_series:
        normalized_values = list(values or [])
        if len(normalized_values) < len(columns):
            normalized_values += [None] * (len(columns) - len(normalized_values))
        else:
            normalized_values = normalized_values[: len(columns)]

        if not any(value is not None for value in normalized_values):
            continue

        row: Dict[str, Any] = {}
        for i, col in enumerate(columns):
            value = normalized_values[i]
            if isinstance(value, (int, float)):
                row[col] = float(value)
            else:
                row[col] = value
        index.append(row_name)
        data.append(row)

    if not index:
        return None
    return {"columns": columns, "index": index, "data": data}


def _convert_sec_companyfacts_payload(payload: Dict[str, Any]) -> dict | None:
    if not isinstance(payload, dict):
        return None
    if payload.get("error"):
        return None

    raw_periods = payload.get("periods")
    if not isinstance(raw_periods, list) or not raw_periods:
        return None

    raw_ends = payload.get("period_ends") or raw_periods
    columns = [fact_date(period) for period in raw_ends]
    if len(columns) != len(raw_periods) or not all(columns):
        return None

    income_table = _build_table_payload(
        columns,
        [
            ("Total Revenue", payload.get("revenue") or []),
            ("Gross Profit", payload.get("gross_profit") or []),
            ("Operating Income", payload.get("operating_income") or []),
            ("Net Income", payload.get("net_income") or []),
            ("Basic EPS", payload.get("eps") or []),
        ],
    )
    balance_table = _build_table_payload(
        columns,
        [
            ("Total Assets", payload.get("total_assets") or []),
            ("Total Liabilities", payload.get("total_liabilities") or []),
            ("Cash And Cash Equivalents", payload.get("cash_and_equivalents") or []),
            ("Long Term Debt", payload.get("long_term_debt") or []),
        ],
    )
    cashflow_table = _build_table_payload(
        columns,
        [
            ("Operating Cash Flow", payload.get("operating_cash_flow") or []),
            ("Free Cash Flow", payload.get("free_cash_flow") or []),
            ("Productive Asset Purchases (includes software and intangibles)", payload.get("productive_asset_purchases") or []),
            ("Cash Flow After Productive Asset Purchases", payload.get("free_cash_flow_after_productive_asset_purchases") or []),
        ],
    )

    if not income_table and not balance_table and not cashflow_table:
        return None

    for table, frequency in ((income_table, "quarterly"), (balance_table, "instant"), (cashflow_table, "quarterly")):
        if table:
            table.update({
                "frequency": frequency, "currency": payload.get("currency"),
                "source": "sec_companyfacts", "fact_metadata": payload.get("fact_metadata") or {},
            })

    return {
        "ticker": str(payload.get("ticker") or "").upper(),
        "timestamp": datetime.now().isoformat(),
        "financials": income_table,
        "balance_sheet": balance_table,
        "cashflow": cashflow_table,
        "error": None,
        "warnings": ["fallback:sec_companyfacts", *(payload.get("warnings") or [])],
        "currency": payload.get("currency"),
        "source": "sec_companyfacts",
    }


def _fetch_financials_from_sec_companyfacts(ticker: str) -> dict | None:
    try:
        from .sec import get_sec_company_facts_quarterly

        sec_payload = get_sec_company_facts_quarterly(ticker, limit=8)
        converted = _convert_sec_companyfacts_payload(sec_payload if isinstance(sec_payload, dict) else {})
        if converted:
            logger.info(f"[Financials] SEC companyfacts fallback hit for {ticker}")
        return converted
    except Exception as exc:
        logger.info(f"[Financials] SEC companyfacts fallback failed for {ticker}: {exc}")
        return None

def _fetch_financials_from_yfinance(ticker: str) -> dict:
    """只从 yfinance 获取财报表，不在 provider 内继续跨源回退。"""
    try:
        stock = create_ticker(ticker)

        result = {
            'ticker': ticker,
            'timestamp': datetime.now().isoformat(),
            'financials': None,
            'balance_sheet': None,
            'cashflow': None,
            'error': None,
            'warnings': [],
        }

        def _to_payload(table: Any, *, attr: str) -> dict | None:
            if table is None:
                return None
            try:
                if table.empty:
                    return None
            except Exception:
                return None

            columns = [str(col) for col in table.columns.tolist()]
            index = [str(idx) for idx in table.index.tolist()]
            return {
                'columns': columns,
                'index': index,
                'data': table.to_dict('records'),
                'frequency': 'quarterly' if attr.startswith('quarterly_') else 'annual',
                'source': 'yfinance',
            }

        def _fetch_with_fallbacks(table_label: str, attr_candidates: list[str]) -> dict | None:
            for attr in attr_candidates:
                try:
                    table = getattr(stock, attr)
                    payload = _to_payload(table, attr=attr)
                    if payload:
                        logger.info(f"[Financials] ✅ 成功获取 {ticker} {table_label} 数据 ({attr})")
                        return payload
                except Exception as exc:
                    msg = f"{table_label}:{attr}:{exc}"
                    result['warnings'].append(msg)
                    logger.info(f"[Financials] 获取 {table_label} 失败 ({attr}): {exc}")
            return None

        result['financials'] = _fetch_with_fallbacks(
            '损益表',
            ['quarterly_income_stmt', 'quarterly_financials', 'income_stmt', 'financials'],
        )
        result['balance_sheet'] = _fetch_with_fallbacks(
            '资产负债表',
            ['quarterly_balance_sheet', 'balance_sheet'],
        )
        result['cashflow'] = _fetch_with_fallbacks(
            '现金流量表',
            ['quarterly_cashflow', 'cashflow'],
        )

        try:
            info = stock.info
            currency = info.get('financialCurrency') if isinstance(info, dict) else None
        except Exception:
            currency = None
        result['currency'] = currency
        for name in ('financials', 'balance_sheet', 'cashflow'):
            if result[name]:
                result[name]['currency'] = currency

        if not result['financials'] and not result['balance_sheet'] and not result['cashflow']:
            result['error'] = "无法获取任何财报数据，请检查股票代码是否正确"
        else:
            # 只要拿到任意一张主表，就不把局部失败升级为全局 error
            result['error'] = None

        return result

    except Exception as e:
        logger.info(f"[Financials] 获取财报数据失败: {e}")
        return {
            'ticker': ticker,
            'timestamp': datetime.now().isoformat(),
            'financials': None,
            'balance_sheet': None,
            'cashflow': None,
            'error': f"获取财报数据失败: {str(e)}",
            'warnings': [str(e)],
        }


def get_financial_statements(ticker: str) -> dict:
    """通过统一网关获取财报，并保留旧工具消费者需要的表结构。"""
    from backend.services.market_data_gateway import get_market_data_gateway

    result = get_market_data_gateway().get_financials(ticker)
    data = result.get("data") if isinstance(result, dict) else None
    if isinstance(data, dict) and not result.get("error_code"):
        payload = dict(data)
        payload.update(
            {
                "provider": result.get("provider"),
                "source": result.get("provider"),
                "as_of": result.get("as_of"),
                "freshness_seconds": result.get("freshness_seconds"),
                "quality": result.get("quality"),
                "degraded": result.get("degraded"),
                "error_code": None,
            }
        )
        return payload
    return {
        "ticker": str(ticker or "").strip().upper(),
        "timestamp": datetime.now().isoformat(),
        "financials": None,
        "balance_sheet": None,
        "cashflow": None,
        "provider": None,
        "source": None,
        "as_of": None,
        "quality": "degraded",
        "degraded": True,
        "error_code": "market_data_unavailable",
        "error": "market_data_unavailable",
        "warnings": list(result.get("provider_failures") or []) if isinstance(result, dict) else [],
    }


def get_financial_statements_summary(ticker: str) -> str:
    """
    获取财报数据并格式化为可读的文本摘要

    Args:
        ticker: 股票代码

    Returns:
        str: 格式化的财报摘要文本
    """
    data = get_financial_statements(ticker)

    if data.get('error'):
        return f"无法获取 {ticker} 的财报数据: {data['error']}"

    summary_parts = [f"📊 {ticker} 财务报表摘要\n"]
    summary_parts.append("=" * 50 + "\n")

    # 损益表摘要
    if data.get('financials'):
        financials = data['financials']
        summary_parts.append("\n📈 损益表 (Income Statement):\n")
        summary_parts.append("-" * 50 + "\n")

        # 获取最新年份的数据
        if financials.get('columns') and len(financials['columns']) > 0:
            latest_year = financials['columns'][0]
            summary_parts.append(f"最新财报日期: {latest_year}\n\n")

            # 显示关键指标
            key_metrics = ['Total Revenue', 'Net Income', 'Operating Income', 'EBIT', 'Gross Profit']
            for metric in key_metrics:
                # 在 index 中查找
                if financials.get('index'):
                    for idx, row_name in enumerate(financials['index']):
                        if metric.lower() in str(row_name).lower():
                            # 从 data 中获取值
                            if financials.get('data') and len(financials['data']) > idx:
                                value = financials['data'][idx].get(latest_year, 'N/A')
                                if value != 'N/A' and value is not None:
                                    formatted_value = f"${value/1e9:.2f}B" if abs(value) >= 1e9 else f"${value/1e6:.2f}M"
                                    summary_parts.append(f"  {row_name}: {formatted_value}\n")

    # 资产负债表摘要
    if data.get('balance_sheet'):
        balance_sheet = data['balance_sheet']
        summary_parts.append("\n💰 资产负债表 (Balance Sheet):\n")
        summary_parts.append("-" * 50 + "\n")

        if balance_sheet.get('columns') and len(balance_sheet['columns']) > 0:
            latest_year = balance_sheet['columns'][0]
            summary_parts.append(f"最新财报日期: {latest_year}\n\n")

            key_metrics = ['Total Assets', 'Total Liabilities', 'Total Stockholder Equity', 'Cash And Cash Equivalents']
            for metric in key_metrics:
                if balance_sheet.get('index'):
                    for idx, row_name in enumerate(balance_sheet['index']):
                        if metric.lower() in str(row_name).lower():
                            if balance_sheet.get('data') and len(balance_sheet['data']) > idx:
                                value = balance_sheet['data'][idx].get(latest_year, 'N/A')
                                if value != 'N/A' and value is not None:
                                    formatted_value = f"${value/1e9:.2f}B" if abs(value) >= 1e9 else f"${value/1e6:.2f}M"
                                    summary_parts.append(f"  {row_name}: {formatted_value}\n")

    # 现金流量表摘要
    if data.get('cashflow'):
        cashflow = data['cashflow']
        summary_parts.append("\n💵 现金流量表 (Cash Flow):\n")
        summary_parts.append("-" * 50 + "\n")

        if cashflow.get('columns') and len(cashflow['columns']) > 0:
            latest_year = cashflow['columns'][0]
            summary_parts.append(f"最新财报日期: {latest_year}\n\n")

            key_metrics = ['Operating Cash Flow', 'Free Cash Flow', 'Capital Expenditure']
            for metric in key_metrics:
                if cashflow.get('index'):
                    for idx, row_name in enumerate(cashflow['index']):
                        if metric.lower() in str(row_name).lower():
                            if cashflow.get('data') and len(cashflow['data']) > idx:
                                value = cashflow['data'][idx].get(latest_year, 'N/A')
                                if value != 'N/A' and value is not None:
                                    formatted_value = f"${value/1e9:.2f}B" if abs(value) >= 1e9 else f"${value/1e6:.2f}M"
                                    summary_parts.append(f"  {row_name}: {formatted_value}\n")

    return "".join(summary_parts)


def get_company_info(ticker: str) -> str:
    """
    从多个来源获取公司资料信息。
    优先使用 yfinance，失败时回退到 Finnhub, Alpha Vantage 或网页搜索。
    """
    # 方法1: yfinance
    try:
        stock = create_ticker(ticker)
        info = stock.info
        if info and 'longName' in info:
            summary = info.get('longBusinessSummary', '')
            description = (summary[:200] + '...') if summary else 'No description available'
            valuation_lines = _company_valuation_lines(info)
            return f"""Company Profile ({ticker}):
- Name: {info.get('longName', 'Unknown')}
- Sector: {info.get('sector', 'Unknown')}
- Industry: {info.get('industry', 'Unknown')}
{_company_market_cap_lines(info.get('marketCap'), info.get('currency'))}
{valuation_lines}
- Website: {info.get('website', 'N/A')}
- Source: yfinance
- Source URL: https://finance.yahoo.com/quote/{quote(ticker, safe='')}/profile/
- Retrieved At: {datetime.utcnow().isoformat()}Z
- Description: {description}"""
    except Exception as e:
        logger.info(f"yfinance info fetch for '{ticker}' failed: {e}")

    # 方法2: Finnhub (新增)
    if finnhub_client:
        try:
            logger.info(f"Trying Finnhub for company info: {ticker}")
            profile = finnhub_client.company_profile2(symbol=ticker)
            if profile and 'name' in profile:
                return f"""Company Profile ({ticker}):
- Name: {profile.get('name', 'Unknown')}
- Sector: {profile.get('finnhubIndustry', 'Unknown')}
{_company_market_cap_lines(profile.get('marketCapitalization'), profile.get('currency'), scale=1_000_000)}
- Website: {profile.get('weburl', 'N/A')}"""  # Finnhub 不提供业务正文，不填充建议性占位文本。
        except Exception as e:
            logger.info(f"Finnhub profile fetch failed: {e}")

    # 方法3: Alpha Vantage
    try:
        logger.info(f"Trying Alpha Vantage for company info: {ticker}")
        url = "https://www.alphavantage.co/query"
        params = {'function': 'OVERVIEW', 'symbol': ticker, 'apikey': ALPHA_VANTAGE_API_KEY}
        response = _http_get(url, params=params, timeout=10)
        data = response.json()
        if 'Symbol' in data and data['Symbol']:
            description = data.get('Description', 'No description')[:200] + '...'
            valuation_lines = _company_valuation_lines({
                "trailingPE": data.get("PERatio"),
                "forwardPE": data.get("ForwardPE"),
                "priceToBook": data.get("PriceToBookRatio"),
                "priceToSalesTrailing12Months": data.get("PriceToSalesRatioTTM"),
                "enterpriseToEbitda": data.get("EVToEBITDA"),
            })
            return f"""Company Profile ({ticker}):
- Name: {data.get('Name', 'Unknown')}
- Sector: {data.get('Sector', 'Unknown')}
- Industry: {data.get('Industry', 'Unknown')}
{_company_market_cap_lines(data.get('MarketCapitalization'), data.get('Currency'))}
{valuation_lines}
- Description: {description}"""
    except Exception as e:
        logger.info(f"Alpha Vantage overview fetch failed: {e}")

    # 方法4: 网页搜索
    logger.info(f"Falling back to web search for '{ticker}' company info")
    return search(f"{ticker} company profile stock information")


def _company_valuation_lines(info: Dict[str, Any]) -> str:
    fields = (
        ("Trailing P/E", info.get("trailingPE")),
        ("Forward P/E", info.get("forwardPE")),
        ("Price/Book", info.get("priceToBook")),
        ("Price/Sales", info.get("priceToSalesTrailing12Months")),
        ("EV/EBITDA", info.get("enterpriseToEbitda")),
    )
    lines: List[str] = []
    for label, raw_value in fields:
        try:
            value = float(raw_value)
        except (TypeError, ValueError):
            continue
        if value <= 0:
            continue
        lines.append(f"- {label}: {value:.2f}")
    return "\n".join(lines)


def _serialize_table_records(table: Any, *, max_rows: int = 8) -> List[Dict[str, Any]]:
    if table is None:
        return []
    try:
        if getattr(table, "empty", True):
            return []
        frame = table.reset_index()
    except Exception:
        return []

    if frame is None or frame.empty:
        return []

    first_col = frame.columns[0]
    frame = frame.rename(columns={first_col: "period"})

    records: List[Dict[str, Any]] = []
    for _, row in frame.head(max_rows).iterrows():
        item: Dict[str, Any] = {}
        for column in frame.columns:
            value = row[column]
            if hasattr(value, "isoformat"):
                try:
                    item[str(column)] = value.isoformat()
                    continue
                except Exception:
                    pass
            if value is None:
                item[str(column)] = None
                continue
            try:
                if isinstance(value, (int, float)):
                    item[str(column)] = float(value)
                else:
                    item[str(column)] = str(value)
            except Exception:
                item[str(column)] = str(value)
        records.append(item)
    return records


def _serialize_calendar_payload(calendar_payload: Any) -> Dict[str, Any]:
    if not isinstance(calendar_payload, dict):
        return {}

    result: Dict[str, Any] = {}
    for key, value in calendar_payload.items():
        key_text = str(key)
        if isinstance(value, list):
            serialized_list: List[Any] = []
            for item in value:
                if hasattr(item, "isoformat"):
                    try:
                        serialized_list.append(item.isoformat())
                        continue
                    except Exception:
                        pass
                serialized_list.append(str(item))
            result[key_text] = serialized_list
            continue

        if hasattr(value, "isoformat"):
            try:
                result[key_text] = value.isoformat()
                continue
            except Exception:
                pass

        if isinstance(value, (int, float)):
            result[key_text] = float(value)
        elif value is None:
            result[key_text] = None
        else:
            result[key_text] = str(value)
    return result


def _infer_revision_signal(eps_revisions: List[Dict[str, Any]]) -> str:
    if not eps_revisions:
        return "unknown"

    score = 0.0
    for row in eps_revisions:
        if not isinstance(row, dict):
            continue
        up_7 = float(row.get("upLast7days") or 0.0)
        up_30 = float(row.get("upLast30days") or 0.0)
        down_7 = float(row.get("downLast7Days") or 0.0)
        down_30 = float(row.get("downLast30days") or 0.0)
        score += up_7 + up_30 - down_7 - down_30

    if score >= 6:
        return "positive"
    if score <= -6:
        return "negative"
    return "neutral"


def get_earnings_estimates(ticker: str) -> Dict[str, Any]:
    """
    Get forward earnings estimates and EPS revision trends from free yfinance.
    """
    result: Dict[str, Any] = {
        "ticker": str(ticker or "").upper(),
        "source": "yfinance",
        "as_of": datetime.now().isoformat(),
        "earnings_estimate": [],
        "eps_trend": [],
        "eps_revisions": [],
        "calendar": {},
        "revision_signal": "unknown",
        "error": None,
    }

    if not ticker:
        result["error"] = "ticker_required"
        return result

    last_exc: Exception | None = None
    for attempt in range(2):
        try:
            stock = create_ticker(ticker)
            result["earnings_estimate"] = _serialize_table_records(getattr(stock, "earnings_estimate", None), max_rows=8)
            result["eps_trend"] = _serialize_table_records(getattr(stock, "eps_trend", None), max_rows=8)
            result["eps_revisions"] = _serialize_table_records(getattr(stock, "eps_revisions", None), max_rows=8)
            result["calendar"] = _serialize_calendar_payload(getattr(stock, "calendar", None))
            result["revision_signal"] = _infer_revision_signal(result["eps_revisions"])

            if (
                not result["earnings_estimate"]
                and not result["eps_trend"]
                and not result["eps_revisions"]
                and not result["calendar"]
            ):
                result["error"] = "no_earnings_estimate_data"
            else:
                result["error"] = None
            return result
        except Exception as e:
            last_exc = e
            err_name = e.__class__.__name__.lower()
            transient = isinstance(e, (TimeoutError, ConnectionError)) or any(
                tok in err_name for tok in ("sslerror", "timeout", "connection", "curlerror")
            )
            if attempt == 0 and transient:
                time.sleep(0.35)
                continue
            break

    logger.info(f"[EarningsEstimates] fetch failed for {ticker}: {last_exc}")
    result["error"] = f"fetch_failed: {last_exc.__class__.__name__ if last_exc else 'unknown'}"
    return result


def get_eps_revisions(ticker: str) -> Dict[str, Any]:
    """
    Lightweight wrapper focused on EPS revision data.
    """
    payload = get_earnings_estimates(ticker)
    return {
        "ticker": payload.get("ticker"),
        "source": payload.get("source"),
        "as_of": payload.get("as_of"),
        "eps_revisions": payload.get("eps_revisions") if isinstance(payload.get("eps_revisions"), list) else [],
        "eps_trend": payload.get("eps_trend") if isinstance(payload.get("eps_trend"), list) else [],
        "revision_signal": payload.get("revision_signal", "unknown"),
        "error": payload.get("error"),
    }

# ============================================
# 新闻获取
# ============================================


def resolve_company_ticker(company: str, limit: int = 5) -> Dict[str, Any]:
    """Resolve a company name to tickers using OpenFIGI/Finnhub/EODHD/search."""
    if not company:
        return {"query": company, "source": "none", "matches": []}

    matches: List[Dict[str, Any]] = []
    sources: List[str] = []
    seen = set()

    def _append_matches(items: List[Dict[str, Any]], source: str) -> None:
        if not items:
            return
        if source not in sources:
            sources.append(source)
        for item in items:
            symbol = item.get("symbol") if isinstance(item, dict) else None
            if not symbol or symbol in seen:
                continue
            matches.append(item)
            seen.add(symbol)
            if len(matches) >= limit:
                return

    if OPENFIGI_API_KEY:
        try:
            _append_matches(_openfigi_symbol_lookup(company, limit), "openfigi")
        except Exception as e:
            logger.info(f"OpenFIGI lookup failed for {company}: {e}")

    if len(matches) < limit and finnhub_client:
        try:
            lookup = finnhub_client.symbol_lookup(company)
            results = lookup.get("result", []) if isinstance(lookup, dict) else []
            finnhub_matches = []
            for item in results:
                symbol = item.get("displaySymbol") or item.get("symbol")
                if not symbol:
                    continue
                finnhub_matches.append({
                    "symbol": symbol,
                    "description": item.get("description") or "",
                    "type": item.get("type") or "",
                    "primaryExchange": item.get("primaryExchange") or item.get("exchange") or "",
                    "source": "finnhub",
                })
            _append_matches(finnhub_matches, "finnhub")
        except Exception as e:
            logger.info(f"Finnhub symbol lookup failed for {company}: {e}")

    if len(matches) < limit and EODHD_API_KEY:
        try:
            _append_matches(_eodhd_symbol_lookup(company, limit), "eodhd")
        except Exception as e:
            logger.info(f"EODHD lookup failed for {company}: {e}")

    if len(matches) < limit:
        try:
            text = search(f"{company} ticker symbol")
            pattern = r"\b[A-Z]{1,5}(?:[.-][A-Z]{1,4})?\b"
            symbols = []
            for symbol in re.findall(pattern, text or ""):
                if symbol not in symbols:
                    symbols.append(symbol)
            search_matches = [
                {"symbol": sym, "description": "", "type": "search", "primaryExchange": "", "source": "search"}
                for sym in symbols[:limit]
            ]
            _append_matches(search_matches, "search")
        except Exception as e:
            logger.info(f"Search fallback for ticker lookup failed: {e}")

    source_label = "+".join(sources) if sources else "error"
    return {"query": company, "source": source_label, "matches": matches[:limit]}



def _openfigi_symbol_lookup(company: str, limit: int = 5) -> List[Dict[str, Any]]:
    if not OPENFIGI_API_KEY:
        return []
    url = "https://api.openfigi.com/v3/search"
    headers = {"X-OPENFIGI-APIKEY": OPENFIGI_API_KEY}
    payload = {"query": company, "limit": max(limit, 5)}
    resp = _http_post(url, headers=headers, json=payload, timeout=10)
    resp.raise_for_status()
    data = resp.json()
    results = data.get("data", []) if isinstance(data, dict) else []
    matches: List[Dict[str, Any]] = []
    for item in results:
        symbol = item.get("ticker")
        if not symbol:
            continue
        exchange = item.get("exchCode") or item.get("mic") or ""
        desc = item.get("name") or item.get("securityDescription") or ""
        matches.append({
            "symbol": symbol,
            "description": desc,
            "type": item.get("securityType") or item.get("marketSecDes") or "",
            "primaryExchange": exchange,
            "source": "openfigi",
        })
    return matches



def _eodhd_symbol_lookup(company: str, limit: int = 5) -> List[Dict[str, Any]]:
    if not EODHD_API_KEY:
        return []
    url = f"https://eodhd.com/api/search/{quote(company)}"
    params = {"api_token": EODHD_API_KEY, "fmt": "json"}
    resp = _http_get(url, params=params, timeout=10)
    resp.raise_for_status()
    data = resp.json()
    if not isinstance(data, list):
        return []
    matches: List[Dict[str, Any]] = []
    for item in data[: max(limit, 5)]:
        symbol = item.get("Code") or item.get("code")
        exchange = item.get("Exchange") or item.get("exchange") or ""
        if symbol and exchange and "." not in symbol:
            symbol = f"{symbol}.{exchange}"
        if not symbol:
            continue
        matches.append({
            "symbol": symbol,
            "description": item.get("Name") or item.get("name") or "",
            "type": item.get("Type") or item.get("type") or "",
            "primaryExchange": exchange,
            "source": "eodhd",
        })
    return matches
