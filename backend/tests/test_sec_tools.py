# -*- coding: utf-8 -*-
import pytest

import backend.tools.sec as sec


class _FakeResponse:
    def __init__(self, status_code: int, json_payload=None, text: str = ""):
        self.status_code = status_code
        self._json_payload = json_payload
        self.text = text

    def json(self):
        return self._json_payload


def _reset_cache() -> None:
    sec._ticker_cache = {}
    sec._ticker_cache_expire_at = 0.0


def test_get_sec_filings_requires_user_agent(monkeypatch):
    _reset_cache()
    monkeypatch.delenv("SEC_USER_AGENT", raising=False)
    payload = sec.get_sec_filings("AAPL")
    assert payload.get("error") == "missing_sec_user_agent"


def test_get_sec_filings_rejects_non_us_market(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")
    payload = sec.get_sec_filings("600519.SS")
    assert payload.get("error") == "unsupported_market"
    assert payload.get("market") == "CN"


def test_get_sec_filings_success(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")

    def _fake_http_get(url, **kwargs):
        if url.endswith("company_tickers.json"):
            return _FakeResponse(
                200,
                {
                    "0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."},
                },
            )
        if "submissions/CIK0000320193.json" in url:
            return _FakeResponse(
                200,
                {
                    "filings": {
                        "recent": {
                            "form": ["10-Q", "8-K", "10-K"],
                            "filingDate": ["2025-08-01", "2025-07-15", "2024-11-01"],
                            "reportDate": ["2025-06-30", "2025-07-14", "2024-09-30"],
                            "acceptanceDateTime": [
                                "2025-08-01T12:00:00.000Z",
                                "2025-07-15T12:00:00.000Z",
                                "2024-11-01T12:00:00.000Z",
                            ],
                            "accessionNumber": [
                                "0000320193-25-000001",
                                "0000320193-25-000002",
                                "0000320193-24-000003",
                            ],
                            "primaryDocument": ["a10q.htm", "a8k.htm", "a10k.htm"],
                            "primaryDocDescription": ["10-Q", "8-K", "10-K"],
                        }
                    }
                },
            )
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(sec, "_http_get", _fake_http_get)
    payload = sec.get_sec_filings("AAPL", forms="10-K,8-K", limit=10)
    assert payload.get("error") is None
    assert payload.get("cik") == "0000320193"
    filings = payload.get("filings") or []
    assert len(filings) == 2
    assert {item.get("form") for item in filings} == {"10-K", "8-K"}


def _mock_recent(monkeypatch, recent):
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight test@example.com")
    monkeypatch.setattr(sec, "_load_ticker_map", lambda _: {"AAPL": {"cik": "0000320193"}})
    monkeypatch.setattr(sec, "_fetch_submissions", lambda *_: {"filings": {"recent": recent}})


def test_filed_through_filters_before_limit_and_keeps_original_columns(monkeypatch):
    recent = {
        "form": ["8-K"] * 51,
        "filingDate": ["2025-04-16"] * 50 + ["2025-04-15"],
        "reportDate": ["2025-04-10"] * 50 + ["2025-04-09"],
        "acceptanceDateTime": [None] * 50 + ["2025-04-15T21:47:00Z"],
        "accessionNumber": [f"0000320193-25-{n:06d}" for n in range(51, 0, -1)],
        "primaryDocument": ["later.htm"] * 50 + ["target.htm"],
    }
    _mock_recent(monkeypatch, recent)
    result = sec.get_sec_filings("AAPL", forms="8-K", limit=1, filed_through="2025-04-15")
    row, = result["filings"]
    assert row["accession_number"] == "0000320193-25-000001"
    assert row["filing_date"] == "2025-04-15" and row["report_date"] == "2025-04-09"
    assert row["acceptance_datetime"] == "2025-04-15T21:47:00Z"
    assert row["filing_url"] == "https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/target.htm"
    assert len(sec.get_sec_filings("AAPL", limit=99)["filings"]) == 50
    for query, count in [(sec.get_sec_filings, 12), (sec.get_sec_material_events, 10)]:
        current = query("AAPL")
        assert query("AAPL", filed_through=None) == current
        assert len(current["filings"]) == count
        assert current["filings"][0]["filing_date"] == "2025-04-16"


def test_filed_through_keeps_form_and_accession_aligned_with_ragged_columns(monkeypatch):
    recent = {
        "form": ["10-Q", "8-K/A", "10-K", "8-K", "10-Q/A", "8-K", "10-Q", "8-K", "10-K"],
        "filingDate": ["2024-03-01", "2024-02-29", None, "2023-02-29", "20240228", "2024-02-27",
                       "2024-02-26", "2024-02-25T00:00:00Z", "2024-02-24"],
        "accessionNumber": [f"id-{n}" for n in range(9)],
        "primaryDocument": [f"doc{n}.htm" for n in range(7)],
        "reportDate": ["2024-02-01"],
    }
    _mock_recent(monkeypatch, recent)
    rows = sec.get_sec_filings("AAPL", filed_through="2024-02-29")["filings"]
    assert [(r["form"], r["accession_number"]) for r in rows] == [("8-K", "id-5"), ("10-Q", "id-6"), ("10-K", "id-8")]
    assert rows[0]["filing_url"].endswith("/id5/doc5.htm")
    assert rows[-1]["filing_url"] == "" and rows[-1]["report_date"] is None
    amendment, = sec.get_sec_filings("AAPL", forms="8-K/A", filed_through="2024-02-29")["filings"]
    assert amendment["accession_number"] == "id-1"


@pytest.mark.parametrize("day", ["", " 2025-04-15", "20250415", "2025-W16-2", "2025-02-29", "2025-04-15T12:00:00Z"])
def test_filed_through_rejects_invalid_dates_before_network(monkeypatch, day):
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight test@example.com")
    monkeypatch.setattr(sec, "_load_ticker_map", lambda _: pytest.fail("日期无效时不应查询 SEC"))
    assert sec.get_sec_filings("AAPL", filed_through=day)["error"] == "invalid_tool_arguments"


def test_get_sec_material_events_uses_8k(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")

    def _fake_http_get(url, **kwargs):
        if url.endswith("company_tickers.json"):
            return _FakeResponse(
                200,
                {
                    "0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."},
                },
            )
        if "submissions/CIK0000320193.json" in url:
            return _FakeResponse(
                200,
                {
                    "filings": {
                        "recent": {
                            "form": ["8-K", "10-Q", "8-K"],
                            "filingDate": ["2025-08-03", "2025-08-01", "2025-07-01"],
                            "reportDate": ["2025-08-02", "2025-06-30", "2025-06-30"],
                            "acceptanceDateTime": [
                                "2025-08-03T00:00:00.000Z",
                                "2025-08-01T00:00:00.000Z",
                                "2025-07-01T00:00:00.000Z",
                            ],
                            "accessionNumber": [
                                "0000320193-25-000010",
                                "0000320193-25-000011",
                                "0000320193-25-000012",
                            ],
                            "primaryDocument": ["event1.htm", "q2.htm", "event2.htm"],
                            "primaryDocDescription": ["8-K", "10-Q", "8-K"],
                        }
                    }
                },
            )
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(sec, "_http_get", _fake_http_get)
    payload = sec.get_sec_material_events("AAPL")
    assert payload.get("error") is None
    events = payload.get("events") or []
    assert len(events) == payload.get("event_count")
    assert all(event.get("form") == "8-K" for event in events)


def test_get_sec_risk_factors_extracts_item_1a(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")

    def _fake_http_get(url, **kwargs):
        if url.endswith("company_tickers.json"):
            return _FakeResponse(
                200,
                {
                    "0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."},
                },
            )
        if "submissions/CIK0000320193.json" in url:
            return _FakeResponse(
                200,
                {
                    "filings": {
                        "recent": {
                            "form": ["10-K"],
                            "filingDate": ["2025-11-01"],
                            "reportDate": ["2025-09-30"],
                            "acceptanceDateTime": ["2025-11-01T00:00:00.000Z"],
                            "accessionNumber": ["0000320193-25-000020"],
                            "primaryDocument": ["annual.htm"],
                            "primaryDocDescription": ["10-K"],
                        }
                    }
                },
            )
        if "annual.htm" in url:
            return _FakeResponse(
                200,
                text=(
                    "<html><body>Item 1A. Risk Factors "
                    "Our business faces supply-chain and regulatory risks. "
                    "Item 1B. Unresolved Staff Comments</body></html>"
                ),
            )
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(sec, "_http_get", _fake_http_get)
    payload = sec.get_sec_risk_factors("AAPL")
    assert payload.get("error") is None
    assert payload.get("extracted") is True
    assert "Risk Factors" in (payload.get("risk_factors_excerpt") or "")


def test_get_sec_company_facts_quarterly_success(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")

    def _fake_http_get(url, **kwargs):
        if url.endswith("company_tickers.json"):
            return _FakeResponse(
                200,
                {
                    "0": {"cik_str": 320193, "ticker": "AAPL", "title": "Apple Inc."},
                },
            )
        if "companyfacts/CIK0000320193.json" in url:
            return _FakeResponse(
                200,
                {
                    "facts": {
                        "us-gaap": {
                            "Revenues": {
                                "units": {
                                    "USD": [
                                        {"start": "2025-04-01", "end": "2025-06-30", "val": 100.0, "form": "10-Q", "fp": "Q3", "filed": "2025-08-01"},
                                        {"start": "2025-01-01", "end": "2025-03-31", "val": 90.0, "form": "10-Q", "fp": "Q2", "filed": "2025-05-01"},
                                    ]
                                }
                            },
                            "NetIncomeLoss": {
                                "units": {
                                    "USD": [
                                        {"start": "2025-04-01", "end": "2025-06-30", "val": 25.0, "form": "10-Q", "fp": "Q3", "filed": "2025-08-01"},
                                        {"start": "2025-01-01", "end": "2025-03-31", "val": 21.0, "form": "10-Q", "fp": "Q2", "filed": "2025-05-01"},
                                    ]
                                }
                            },
                            "EarningsPerShareDiluted": {
                                "units": {
                                    "USD/shares": [
                                        {"start": "2025-04-01", "end": "2025-06-30", "val": 1.55, "form": "10-Q", "fp": "Q3", "filed": "2025-08-01"},
                                        {"start": "2025-01-01", "end": "2025-03-31", "val": 1.42, "form": "10-Q", "fp": "Q2", "filed": "2025-05-01"},
                                    ]
                                }
                            },
                        }
                    }
                },
            )
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(sec, "_http_get", _fake_http_get)
    payload = sec.get_sec_company_facts_quarterly("AAPL", limit=4)
    assert payload.get("error") is None
    assert payload.get("source") == "sec_companyfacts"
    assert payload.get("periods")[:2] == ["2025-06-30", "2025-03-31"]
    assert (payload.get("revenue") or [None])[0] == 100.0
    assert (payload.get("net_income") or [None])[0] == 25.0
    assert (payload.get("eps") or [None])[0] == 1.55


def test_get_sec_company_facts_quarterly_rejects_non_us(monkeypatch):
    _reset_cache()
    monkeypatch.setenv("SEC_USER_AGENT", "FinSight admin@finsight.app")
    payload = sec.get_sec_company_facts_quarterly("600519.SS")
    assert payload.get("error") == "unsupported_market"
    assert payload.get("market") == "CN"


def test_recent_filings_preserves_structured_sec_items(monkeypatch):
    recent = {
        "form": ["8-K", "8-K", "10-Q"],
        "filingDate": ["2025-05-28", "2025-04-15", "2025-05-28"],
        "reportDate": ["2025-05-28", "2025-04-09", "2025-04-27"],
        "acceptanceDateTime": ["2025-05-28T20:20:00Z", "2025-04-15T21:22:00Z", "2025-05-28T21:00:00Z"],
        "accessionNumber": ["acc-1", "acc-2", "acc-3"],
        "primaryDocument": ["q1.htm", "h20.htm", "q10q.htm"],
        "items": ["2.02,9.01", ["8.01"], ""],
    }
    _mock_recent(monkeypatch, recent)
    result = sec.get_sec_filings("AAPL", forms="8-K,10-Q", limit=5)
    assert [row["items"] for row in result["filings"]] == [["2.02", "9.01"], ["8.01"], []]
