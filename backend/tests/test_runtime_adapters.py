"""工具类型注册、原始资料和源头转换合同；不调用模型或真实供应商。"""
from copy import deepcopy
import importlib
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.agent_runtime.adapters import ADAPTERS, TOOL_KINDS, adapt_result, invoke_adapter, set_provider
from backend.agent_runtime.context import tokens
from backend.agent_runtime.envelope import to_model, to_ui


def test_provider_changes_only_affect_new_tool_sets(monkeypatch):
    from backend.agent_runtime.registry import financial_tools
    from backend.services import market_data_gateway

    gateway = SimpleNamespace(get_quote=lambda ticker: {"price": 3})
    monkeypatch.setattr(market_data_gateway, "get_market_data_gateway", lambda: gateway)
    name = "get_stock_price"
    try:
        set_provider(name, lambda args: {"price": 1})
        first = financial_tools()[name]
        set_provider(name, lambda args: {"price": 2})
        second = financial_tools()[name]
    finally:
        set_provider(name, None)
    default = financial_tools()[name]
    assert first.openai() == second.openai() == default.openai()
    assert [tool.invoke({"ticker": "AAPL"})["data"]["price"] for tool in (first, second, default)] == [1, 2, 3]
    for internal in ("propose_action", "read_data", "run_python", "render_table"):
        with pytest.raises(ValueError, match="tool_adapter_not_registered"):
            set_provider(internal, lambda args: {})


def test_catalog_covers_all_current_financial_and_runtime_tools():
    from backend.agent_runtime.registry import financial_tools
    assert set(financial_tools()).issubset(ADAPTERS)
    assert set(ADAPTERS) == set(TOOL_KINDS)


def test_exa_publication_timestamp_survives_source_projection_without_changing_data():
    raw = {"results": [{"title": "测试公开资料", "url": "https://example.com/filing",
                        "publishedDate": "2026-11-10T15:30:00Z", "text": "合成协议样本"}]}
    before = deepcopy(raw)
    result = adapt_result("search", raw)
    assert result.data == raw == before
    assert result.sources[0].published_at.isoformat() == "2026-11-10T15:30:00+00:00"


def test_date_only_publication_is_retained_without_inventing_a_time():
    raw = {"results": [{"title": "测试公开资料", "url": "https://example.com/filing",
                        "publishedDate": "2026-11-10"}]}
    result = adapt_result("search", raw)
    assert result.data == raw
    assert result.sources[0].published_at is None


@pytest.mark.parametrize("status,expected", [("ok", "ok"), ("success", "ok"), ("empty", "empty"),
                                           ("error", "error"), ("unavailable", "error"), ("failed", "error")])
def test_failure_is_selected_by_structured_status(status, expected):
    raw = {"status": status, "summary": "error: 这里是源内容而不是错误判定规则", "value": 42}
    result = adapt_result("get_company_info", raw)
    assert result.status == expected and result.data == raw


@pytest.mark.parametrize("status", ["confirmation_required", "blocked", "waiting", "completed"])
def test_control_state_is_kept_in_payload_and_is_not_a_financial_source(status):
    raw = {"status": status, "source": "internal_control", "action_id": "fixture-action"}
    result = adapt_result("propose_action", raw)
    assert result.status == "ok" and result.data == raw and result.sources == []


def test_opaque_quote_is_explicitly_unsupported_and_never_parsed():
    text = "FIXTURE Current Price: $12.50 | Provider: unit_fixture"
    result = adapt_result("get_stock_price", text)
    assert result.status == "error" and result.error.code == "unsupported_payload"
    assert result.data == text


def test_research_calendar_distinguishes_empty_results_from_failed_attempts():
    raw = {"error": "no_calendar_events", "discovery_candidates": [{"verification": "discovery_only"}]}
    assert adapt_result("get_event_calendar", raw).status == "error"
    checked = adapt_result("get_event_calendar", {**raw, "coverage_window": {"days_ahead": 30}})
    assert checked.status == "empty" and checked.error is None
    assert "暂无已确认事件" in to_ui(checked, "get_event_calendar")["result"]
    limited = adapt_result("get_event_calendar", {**raw, "provider_failures": ["provider_rate_limited"]})
    options = adapt_result("get_option_chain_metrics", {"error": "fetch_failed:YFRateLimitError"})
    for result in (limited, options):
        assert result.status == "error" and result.error.retryable
        assert result.error.code == "provider_rate_limited" and "Yahoo" in result.error.user_message
    assert adapt_result("get_company_news", {"status": "empty", "error_code": "news_no_matching_results"}).status == "empty"
    assert adapt_result("get_fred_data", {"status": "data_unavailable", "indicator_metadata": {}}).error.code == "fred_data_unavailable"


def test_economic_calendar_keeps_official_dates_and_discloses_unavailable_feeds(monkeypatch):
    from datetime import datetime, timezone
    from backend.agent_runtime.adapters import economic_calendar as calendar
    from requests import HTTPError

    def get(url, **kwargs):
        if "bls.gov" in url:
            raise HTTPError(response=SimpleNamespace(status_code=403))
        text = """BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART;VALUE=DATE-TIME:20261223T133000Z
SUMMARY:Personal Income\\, Novem
 ber
END:VEVENT
BEGIN:VEVENT
DTSTART:20261223T110000Z
SUMMARY:Earlier event
END:VEVENT
BEGIN:VEVENT
DTSTART:20261229T110000Z
SUMMARY:Cancelled event
STATUS:CANCELLED
END:VEVENT
END:VCALENDAR""" if "bea.gov" in url else """
<div class="panel"><h4>2027 FOMC Meetings</h4><div class="fomc-meeting">
<div class="fomc-meeting__month">January</div><div class="fomc-meeting__date">26-27*</div></div></div>"""
        return SimpleNamespace(text=text, raise_for_status=lambda: None)

    monkeypatch.setattr(calendar, "_http_get_no_retry", get)
    now = datetime(2026, 12, 23, 12, tzinfo=timezone.utc)
    result = adapt_result("get_economic_events", calendar.economic_events(now=now))
    assert result.status == "ok" and len(result.sources) == 2
    release, meeting = result.data["rows"]
    assert release["title"] == "Personal Income, November"
    assert release["scheduled_at"] == "2026-12-23T08:30:00-05:00"
    assert meeting["date"] == "2027-01-26" and meeting["end_date"] == "2027-01-27"
    assert "美国劳工统计局" in result.notes[-1]
    display = to_ui(result, "get_economic_events")
    assert display["ui_status"] == "partial" and display["missing_sources"] == ["BLS"]
    assert display["fallback_used"] is False and "限制了自动访问" in display["notes"][-1]
    assert display["recovery_links"][0]["url"] == "https://www.bls.gov/schedule/"
    monkeypatch.setattr(calendar, "_read_calendar", lambda url: [])
    failed = invoke_adapter("get_economic_events", {}, lambda args: "")
    assert failed.error.code == "economic_calendar_unavailable" and failed.error.retryable
    assert len(to_ui(failed, "get_economic_events")["recovery_links"]) == 3


def test_us_research_fallback_checks_identity_prices_freshness_and_period(monkeypatch):
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    from backend.agent_runtime.adapters import daily_prices as daily
    from backend.services.market_data_gateway import MarketDataGateway

    today = datetime.now(ZoneInfo("America/New_York")).date()
    raw = {"capability": "kline", "error_code": "market_data_unavailable", "attempted_providers": ["yfinance", "stooq"]}
    monkeypatch.setattr(daily, "_primary", lambda *args: raw)
    code = "usQQQ.OQ"
    quote = [None] * 36
    quote[2], quote[35] = "QQQ.OQ", "USD"
    rows = [[(today - timedelta(days=n)).isoformat(), "102", "100", "105", "98", "1200"] for n in (55, 4, 3)]
    payload = {"code": 0, "data": {code: {"qt": {code: quote}, "day": rows}}}
    monkeypatch.setattr(daily, "_http_get_no_retry", lambda *args, **kwargs: SimpleNamespace(
        json=lambda: payload, raise_for_status=lambda: None))
    monkeypatch.setattr(daily, "_daily", MarketDataGateway(providers={"tencent": daily._tencent_daily},
                                                        primary_provider="tencent", cache_ttl_seconds=0))
    assert daily.research_prices("QQQ", period="2y")["source"] == "tencent"
    assert daily.research_prices("QQQ", interval="1wk") is raw
    assert daily.research_prices("0700.HK") is raw
    history = daily.research_prices("QQQ", period="1mo")
    assert history["attempted_providers"] == ["yfinance", "stooq", "tencent"]
    assert history["source"] == "tencent" and history["degraded"] and len(history["data"]) == 2
    assert history["provider"] == "tencent" and history["fallback_used"] is True
    assert to_ui(adapt_result("get_stock_historical_data", history))["ui_status"] == "fallback"
    assert history["data"][-1]["close"] == 100.0 and history["data"][-1]["open"] == 102.0
    quote[2] = "AAPL.OQ"
    assert daily.research_prices("QQQ")["error_code"] == "market_data_unavailable"
    quote[2] = "QQQ.OQ"
    rows[-1][3] = "80"
    assert daily.research_prices("QQQ")["provider_failures"] == ["invalid_provider_data"]
    rows[-1][3] = "105"
    rows[-2][0] = (today - timedelta(days=13)).isoformat()
    rows[-1][0] = (today - timedelta(days=12)).isoformat()
    assert daily.research_prices("QQQ")["error_code"] == "market_data_unavailable"


def test_us_research_uses_nasdaq_for_ten_year_windows(monkeypatch):
    from backend.agent_runtime.adapters import daily_prices as daily

    rows = [
        {"date": "12/22/2026", "close": "669.19", "volume": "38,047,270",
         "open": "670.20", "high": "670.27", "low": "663.36"},
        {"date": "12/21/2026", "close": "678.00", "volume": "1,000",
         "open": "677.00", "high": "680.00", "low": "676.00"},
    ]

    class Response:
        status_code = 200

        def json(self):
            return {"data": {"tradesTable": {"rows": rows}}}

    monkeypatch.setattr(daily, "_primary", lambda *args: {
        "error_code": "market_data_unavailable",
        "attempted_providers": ["yfinance", "stooq"],
        "provider_failures": ["provider_rate_limited"],
    })
    monkeypatch.setattr(daily, "_http_get_no_retry", lambda *args, **kwargs: Response())

    result = daily.research_prices("QQQ", period="10y")

    assert result["provider"] == "nasdaq"
    assert result["source"] == "nasdaq"
    assert result["fallback_used"] is True
    assert result["kline_data"][0]["time"] == "2026-12-21"
    assert result["kline_data"][-1]["volume"] == 38047270.0


def test_daily_backup_can_complete_while_primary_is_still_waiting(monkeypatch):
    from datetime import date
    from threading import Event
    from backend.agent_runtime.adapters import daily_prices as daily

    release = Event()

    def slow_primary(*args):
        release.wait(timeout=2)
        return {"source": "slow_primary"}

    monkeypatch.setattr(daily, "_primary", slow_primary)
    monkeypatch.setattr(daily, "_BACKUP_AFTER_SECONDS", 0.02)
    row = {"time": date.today().isoformat(), "close": 42}
    monkeypatch.setattr(daily._daily, "get_kline", lambda *args, **kwargs: {
        "source": "tencent", "kline_data": [row], "attempted_providers": ["tencent"],
    })
    try:
        history = daily.research_prices("QQQ", period="1mo")
        assert history["source"] == "tencent" and history["provider_failures"] == ["provider_timeout"]
    finally:
        release.set()


def test_json_machine_payload_is_decoded_without_body_matching():
    raw = {"status": "ok", "revenue": 42.125, "currency": "fixture-unit", "summary": "错误一词属于资料正文"}
    assert adapt_result("get_company_info", json.dumps(raw)).data == raw


def test_yahoo_limit_and_manual_checks_are_separate_from_citable_sources(monkeypatch):
    from backend.agent_runtime.adapters import daily_prices as daily
    from requests import HTTPError

    def limited(*args):
        raise HTTPError(response=SimpleNamespace(status_code=429))

    monkeypatch.setattr(daily, "_primary", limited)
    monkeypatch.setattr(daily._daily, "get_kline", lambda *args, **kwargs: {"error_code": "market_data_unavailable"})
    for name, raw in [("get_stock_price", daily.research_prices("QQQ")),
                      ("get_option_chain_metrics", {"status_code": 429}),
                      ("get_event_calendar", {"error": "no_calendar_events", "provider_failures": ["YFRateLimitError"]})]:
        result = adapt_result(name, raw)
        assert result.error.code == "provider_rate_limited" and result.error.retryable
        display = to_ui(result, name, {"ticker": "QQQ"})
        assert display["ui_status"] == "error" and not display["fallback_used"]
        assert display["recovery_links"][0]["url"].startswith("https://finance.yahoo.com/quote/QQQ/")
        assert result.sources == []


def test_calendar_with_verified_events_and_failed_lookup_is_partial():
    raw = {"ticker": "QQQ", "earnings_events": [{"date": "2026-12-31"}], "dividend_events": [],
           "provider_failures": ["provider_rate_limited"]}
    display = to_ui(adapt_result("get_event_calendar", raw), "get_event_calendar")
    assert display["ui_status"] == "partial" and display["missing_sources"] == ["Yahoo Finance"]
    assert "财报 1 项" in display["result"] and display["recovery_links"]
    chain = to_ui(adapt_result("get_option_chain_metrics", {"error": "empty_option_chain", "ticker": "QQQ"}),
                  "get_option_chain_metrics")
    assert chain["ui_status"] == "empty" and chain["notes"] and chain["recovery_links"]


def test_recovered_option_chain_retains_metrics_after_yahoo_rate_limit():
    raw = {"status": "ok", "ticker": "QQQ", "attempted_providers": ["yfinance", "cboe"], "provider": "cboe",
           "provider_failures": ["provider_rate_limited"], "iv_atm": 0.235, "put_call_ratio_volume": 0.85}
    display = to_ui(adapt_result("get_option_chain_metrics", raw), "get_option_chain_metrics")
    assert display["ui_status"] == "fallback" and display["provider"] == "cboe"
    assert display["result"] == "平值隐含波动率 23.50%"
    assert {"label": "看跌/看涨成交量比", "value": 0.85} in display["key_facts"]


def test_serialized_envelope_is_not_wrapped_a_second_time():
    result = adapt_result("get_company_news", {"status": "ok", "news": [], "source": "unit_fixture"})
    restored = adapt_result("get_company_news", result.model_dump(mode="json"))
    assert restored == result and restored.data == result.data


def test_quote_source_is_structured_gateway_and_fallback_is_not_called(monkeypatch):
    from backend.services import market_data_gateway
    raw = {"status": "ok", "source": "unit_fixture", "as_of": "2026-01-02", "data": {"price": 12.125, "currency": "fixture-unit"}}
    seen = []
    def get_quote(ticker):
        seen.append(ticker)
        return raw
    monkeypatch.setattr(market_data_gateway, "get_market_data_gateway", lambda: SimpleNamespace(get_quote=get_quote))
    def forbidden(_arguments):
        raise AssertionError("不得通过格式化报价入口")
    result = invoke_adapter("get_stock_price", {"ticker": "FIXTURE"}, forbidden)
    assert seen == ["FIXTURE"] and result.data == raw and result.status == "ok"
    assert result.as_of is None and to_ui(result)["as_of"] == "2026-01-02"


def test_timeout_is_structured_and_does_not_copy_exception_message():
    def timeout(_):
        raise TimeoutError("private-provider-detail")
    result = invoke_adapter("get_company_news", {}, timeout)
    assert result.error.code == "provider_timeout" and result.error.retryable is True
    assert "private-provider-detail" not in result.model_dump_json()


def test_performance_comparison_exposes_numeric_rows_and_preserves_text_client(monkeypatch):
    from datetime import datetime
    import pandas as pd
    from backend.tools import price

    closing = pd.DataFrame({"Close": [50., 40.]}, index=pd.DatetimeIndex([datetime.now().replace(day=1), datetime.now()]))
    monkeypatch.setattr(price, "create_ticker", lambda _: SimpleNamespace(history=lambda **_: closing))
    monkeypatch.setattr(price.time, "sleep", lambda _: None)
    result = invoke_adapter("get_performance_comparison", {"tickers": {"Intel": "INTC"}},
                            lambda _: pytest.fail("研究工具不应解析文本表格"))
    assert result.status == "ok" and result.data["rows"][0]["ticker"] == "INTC"
    assert result.data["rows"][0]["ytd_return_pct"] == pytest.approx(-20)
    assert "-20.00%" in price.get_performance_comparison(["INTC"])


def test_read_data_opens_sec_filings_and_material_event_tables():
    from backend.agent_runtime.data import RunData

    data = RunData("fixture-owner", "session", "run", "INTC")
    filing = {"form": "8-K", "filing_date": "2026-11-02"}
    event = {**filing, "subject": "季度业绩"}
    ref = data.record("get_sec_material_events", {"ticker": "INTC"},
                      {"ticker": "INTC", "filings": [filing], "events": [event]})
    assert data.rows(ref, "filings")[0] == {**filing, "ticker": "INTC", "source_table": "filings"}
    assert data.rows(ref, "events")[0] == {**event, "ticker": "INTC", "source_table": "events"}


@pytest.mark.parametrize("name", ["get_sec_filings", "get_sec_material_events"])
def test_sec_filed_through_optional_schema_and_envelopes(monkeypatch, name):
    from backend.agent_runtime.financial_tools import financial_tools
    from backend.tools import sec

    monkeypatch.setenv("SEC_USER_AGENT", "FinSight test@example.com")
    monkeypatch.setattr(sec, "_load_ticker_map", lambda _: {"MSFT": {"cik": "0000789019"}})
    recent = {"form": ["8-K"], "filingDate": ["2025-04-15"]}
    monkeypatch.setattr(sec, "_fetch_submissions", lambda *_: {"filings": {"recent": recent}})
    tool = financial_tools()[name]
    schema = tool.openai()["function"]["parameters"]
    assert "filed_through" not in schema["required"]
    description = schema["properties"]["filed_through"]["description"]
    assert all(part in description for part in ("YYYY-MM-DD", "申报日", "含当日"))

    def invoke(**kwargs):
        return tool.invoke(tool.validate({"ticker": "MSFT", **kwargs}))

    assert invoke() == invoke(filed_through=None)
    empty = invoke(filed_through="2025-04-14")
    assert empty["status"] == "empty" and empty["error"] is None
    assert empty["data"]["filings"] == [] and empty["data"]["filed_through"] == "2025-04-14"
    assert empty["data"]["coverage"]["scope"] == "filings.recent"
    assert empty["data"]["coverage"]["exhaustive"] is False
    assert any("filings.recent" in note for note in empty["notes"])
    invalid = invoke(filed_through="2025-02-29")
    assert invalid["status"] == "error" and invalid["error"]["code"] == "invalid_tool_arguments"

    monkeypatch.setattr(sec, "_fetch_submissions", lambda *_: {})
    assert invoke(filed_through="2025-04-15")["status"] == "error"

    def unavailable(*args):
        raise RuntimeError("submissions_http_503")

    monkeypatch.setattr(sec, "_fetch_submissions", unavailable)
    failed = invoke(filed_through="2025-04-15")
    assert failed["status"] == "error" and failed["error"]["code"] == "sec_fetch_failed"


def test_sec_filed_through_failed_primary_keeps_index_link_only(monkeypatch):
    from backend.agent_runtime.financial_tools import financial_tools
    from backend.tools import sec

    monkeypatch.setenv("SEC_USER_AGENT", "FinSight test@example.com")
    monkeypatch.setattr(sec, "_load_ticker_map", lambda _: {"MSFT": {"cik": "0000789019"}})
    recent = {"form": ["8-K"], "filingDate": ["2025-04-15"], "accessionNumber": ["0000789019-25-000001"],
              "primaryDocument": ["event.htm"]}
    monkeypatch.setattr(sec, "_fetch_submissions", lambda *_: {"filings": {"recent": recent}})
    monkeypatch.setattr(sec, "_http_get_no_retry", lambda *a, **k: SimpleNamespace(status_code=503))
    tool = financial_tools()["get_sec_filings"]
    result = tool.invoke(tool.validate({"ticker": "MSFT", "filed_through": "2025-04-15", "include_content": True}))
    row, = result["data"]["filings"]
    assert row["filing_url"].endswith("event.htm") and row["content_read"] is False
    assert row["content_error"] == "material_document_http_503"
    assert not any(source.get("url") for source in result["sources"])


def test_company_profile_uses_structured_provider_without_formatting(monkeypatch):
    from backend.tools import financial
    raw = {"longName": "协议样本公司", "marketCap": 42.125, "currency": "fixture-unit"}
    monkeypatch.setattr(financial, "create_ticker", lambda _ticker: SimpleNamespace(info=raw))
    result = invoke_adapter("get_company_info", {"ticker": "FIXTURE"}, lambda _: pytest.fail("不调用格式化资料入口"))
    assert result.status == "ok" and result.data["marketCap"] == raw["marketCap"]
    assert result.data["longName"] == raw["longName"] and result.data["source"] == "yfinance"


def test_search_uses_structured_provider_and_retains_full_result(monkeypatch):
    provider = importlib.import_module("backend.tools.search")
    raw = {"results": [{"title": "协议资料", "url": "https://example.invalid/document", "content": "完整协议正文"}]}
    monkeypatch.setattr(provider, "EXA_API_KEY", "")
    monkeypatch.setattr(provider, "TAVILY_API_KEY", "fixture-key")
    monkeypatch.setattr(provider, "TAVILY_AVAILABLE", True)
    monkeypatch.setattr(provider, "TavilyClient", lambda **_: SimpleNamespace(search=lambda **_: raw))
    result = invoke_adapter("search", {"query": "协议查询"}, lambda _: pytest.fail("不调用格式化搜索入口"))
    assert result.status == "ok" and result.data["results"] == raw["results"]
    assert result.sources[-1].url == raw["results"][0]["url"]


def test_search_duckduckgo_uses_compat_client_helper(monkeypatch):
    provider = importlib.import_module("backend.tools.search")
    calls = []
    fake_rows = [{"title": "NVIDIA 8-K", "href": "https://www.sec.gov/example.htm", "body": "H20 update"}]
    monkeypatch.setattr(provider, "EXA_API_KEY", "")
    monkeypatch.setattr(provider, "TAVILY_API_KEY", "")
    monkeypatch.setattr(provider, "WIKIPEDIA_AVAILABLE", False)
    monkeypatch.setattr(provider, "DDGS_AVAILABLE", True)
    monkeypatch.setattr(provider, "DDGS", object())
    monkeypatch.setattr(provider, "create_ddgs_client", lambda proxy=None: (
        calls.append(proxy) or SimpleNamespace(text=lambda q, **kw: fake_rows)
    ))
    result = invoke_adapter("search", {"query": "NVIDIA H20"}, lambda _: pytest.fail("不调用格式化搜索入口"))
    assert result.status == "ok" and result.data["source"] == "duckduckgo"
    assert calls == [None]
    assert result.data["results"][0]["url"] == "https://www.sec.gov/example.htm"


def _recorded(tool):
    root = Path(__file__).resolve().parents[2] / "tests/agent_eval/contract_fixtures"
    for path in sorted(root.glob("*.json")):
        record = json.loads(path.read_text(encoding="utf-8"))
        if record.get("tool") == tool:
            return record
    raise AssertionError("缺少明确的真实录制")


@pytest.mark.parametrize("tool", ["get_stock_historical_data", "get_sec_company_facts_quarterly", "get_company_news"])
def test_archived_real_payload_is_retained_and_rendered_under_budget(tool):
    record = _recorded(tool)
    before = deepcopy(record["raw_output"])
    result = adapt_result(tool, record["raw_output"], record["arguments"])
    text = to_model(result, 2000, handle="h_recorded", source_ids=["1"])
    assert result.data == before and record["raw_output"] == before
    assert tokens(text) <= 2000 and result.kind == TOOL_KINDS[tool]


def test_batch_provider_replacement_is_atomic(monkeypatch):
    from backend.agent_runtime import adapters

    monkeypatch.setattr(adapters, "_overrides", {})
    before = adapters.provider_snapshot()
    updates = {"get_stock_price": lambda _: {"price": 4}, "get_company_info": lambda _: {"name": "A"}}
    adapters.set_providers(updates)
    active = adapters.provider_snapshot()
    assert active == {**before, **updates}

    async def invalid(_):
        return {}

    with pytest.raises(TypeError, match="synchronous_provider_required"):
        adapters.set_providers({"get_stock_price": None, "get_company_info": invalid})
    assert adapters.provider_snapshot() == active
    adapters.set_providers(dict.fromkeys(updates))
    assert adapters.provider_snapshot() == before
    assert active["get_stock_price"]({}) == {"price": 4}
