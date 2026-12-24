"""统一金融证据账本与结构化事实还原；仅采信工具结构化字段与原始摘要，绝不采信助手正文或用户假设。"""
from __future__ import annotations

from copy import deepcopy
import hashlib
import math
import re
from typing import Any

from .context import dumps

_NUMERIC_TOKEN_RE = re.compile(r"(?<![A-Za-z0-9_])[-+]?\d+(?:,\d{3})*(?:\.\d+)?%?")
_WS_RE = re.compile(r"\s+")
_PUNCT_BOUNDARY_RE = re.compile(r"(?:^|[。！？!?;；，,\n])")
_NEGATION_PREFIX_RE = re.compile(r"(?:不|未|非|没有|并非|绝非|not|no|never)\s*$", re.I)

_FACT_BOUND_FIELDS = (
    "run_id",
    "source_id",
    "data_ref",
    "subject",
    "ticker",
    "metric",
    "value",
    "unit",
    "currency",
    "period",
    "period_start",
    "period_end",
    "frequency",
    "accession",
    "filed",
    "form",
    "as_of",
    "reporting_basis",
)

_MONETARY_METRICS = frozenset({
    "revenue", "gross_profit", "operating_income", "net_income", "eps",
    "total_assets", "total_liabilities", "cash_and_equivalents", "long_term_debt",
    "operating_cash_flow", "capital_expenditures", "free_cash_flow",
    "productive_asset_purchases", "free_cash_flow_after_productive_asset_purchases",
    "price", "open", "high", "low", "close", "adj_close", "market_cap", "dividend",
    "change", "ebitda", "ebit", "book_value", "target_price",
})

_VOLUME_METRICS = frozenset({
    "volume", "avg_volume", "average_volume", "shares", "share_count",
    "outstanding_shares", "diluted_shares",
})

_PERCENT_METRICS = frozenset({
    "period_return_pct", "change_percent", "change_pct", "pct_change", "return_pct",
    "gross_margin", "operating_margin", "net_margin", "profit_margin",
    "roe", "roa", "roic", "dividend_yield", "iv_atm",
})

_ISO_CURRENCY_RE = re.compile(r"^[A-Za-z]{3}$")


def _default_metric_unit(metric: str, subject: str = "") -> str:
    lower = metric.strip().lower()
    if lower in _PERCENT_METRICS or lower.endswith(("_pct", "_percent")):
        return "percent"
    if lower in _VOLUME_METRICS and not subject.startswith("^"):
        return "shares"
    return ""


def _is_non_monetary_unit(unit: str) -> bool:
    lower = unit.strip().lower()
    return lower in {"percent", "%", "bps", "shares", "count", "ratio", "multiple", "x"}

_IGNORED_METRIC_KEYS = frozenset({
    "fact_metadata",
    "fiscal_context",
    "period",
    "period_end",
    "period_start",
    "ticker",
    "symbol",
    "subject",
    "market",
    "source",
    "source_url",
    "source_name",
    "source_table",
    "source_timestamp",
    "source_latest_filed",
    "filed",
    "form",
    "accession",
    "as_of",
    "observed_at",
    "currency",
    "unit",
    "units",
    "frequency",
    "price_basis",
    "reporting_basis",
    "column_units",
    "timestamp",
    "date",
    "time",
})


def canonicalize_json_value(value: Any) -> Any:
    """递归按键名稳定排序字典并保留列表顺序，消除 JSON 键序差异导致的摘要误失效。"""
    if isinstance(value, dict):
        return {str(k): canonicalize_json_value(value[k]) for k in sorted(value.keys(), key=lambda x: str(x))}
    if isinstance(value, list):
        return [canonicalize_json_value(item) for item in value]
    return value


def is_unverified_item(item: Any) -> bool:
    """统一判断来源、单条事实或数据行是否被明确标记为未核验。"""
    if not isinstance(item, dict):
        return True
    if (
        item.get("subject_binding") == "unverified"
        or item.get("verification_status") == "unverified"
        or item.get("verified") is False
    ):
        return True
    for key in ("metadata", "meta"):
        box = item.get(key)
        if isinstance(box, dict) and (
            box.get("subject_binding") == "unverified"
            or box.get("verification_status") == "unverified"
            or box.get("verified") is False
        ):
            return True
    return False


def is_unverified_source(src: Any) -> bool:
    """检查来源及其 metadata/meta 是否明确标记了未核验主体绑定。"""
    return is_unverified_item(src)


def _numeric_tokens(text: Any) -> set[str]:
    nums: set[str] = set()
    for match in _NUMERIC_TOKEN_RE.findall(str(text or "")):
        cleaned = match.replace(",", "").lstrip("+")
        if cleaned:
            nums.add(cleaned)
    return nums


def _finite_number(value: Any) -> float | int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        if value.is_integer() and abs(value) < 1e15:
            return int(value)
        return value
    return None


def _normalize_clause(text: Any) -> str:
    return _WS_RE.sub(" ", str(text or "").strip()).strip(" 。；;，,")


def _is_exact_or_clause_match(claim: str, evidence_text: str) -> bool:
    norm_claim = _normalize_clause(claim)
    norm_evidence = _WS_RE.sub(" ", str(evidence_text or "").strip())
    if not norm_claim or not norm_evidence:
        return False
    if norm_claim == _normalize_clause(norm_evidence):
        return True
    if len(norm_claim) < 4:
        return False
    start = 0
    while True:
        idx = norm_evidence.find(norm_claim, start)
        if idx < 0:
            return False
        before = norm_evidence[:idx]
        after = norm_evidence[idx + len(norm_claim):]
        before_ok = (idx == 0 or bool(re.search(r"[。！？!?;；，,\n]\s*$", before))) and not _NEGATION_PREFIX_RE.search(before)
        after_ok = after == "" or bool(re.match(r"^\s*(?:[。！？!?;；，,\n]|\[(?:S)?\d+\]|$)", after))
        if before_ok and after_ok:
            return True
        start = idx + len(norm_claim)


def _format_structured_fact_text(
    *,
    subject: str,
    metric: str,
    value: float | int,
    unit: str = "",
    currency: str = "",
    period_end: str = "",
    period: str = "",
    as_of: str = "",
    reporting_basis: str = "",
) -> str:
    parts = [f"{subject} {metric}: {value}"]
    if unit:
        parts.append(unit)
    elif currency:
        parts.append(currency)
    meta_bits: list[str] = []
    if currency and unit and currency.lower() not in unit.lower():
        meta_bits.append(currency)
    if period_end:
        meta_bits.append(f"period_end={period_end}")
    elif period:
        meta_bits.append(f"period={period}")
    if as_of:
        meta_bits.append(f"as_of={as_of}")
    if reporting_basis:
        meta_bits.append(reporting_basis)
    text = " ".join(parts)
    if meta_bits:
        text += f" ({', '.join(meta_bits)})"
    return text


def _build_structured_fact_entry(
    raw: dict[str, Any],
    *,
    run_id: str,
    source_id: str,
    data_ref: str = "",
    default_subject: str = "",
    default_currency: str = "",
    default_unit: str = "",
    default_as_of: str = "",
    fallback_idx: int = 0,
) -> dict[str, Any] | None:
    subject = str(raw.get("subject") or raw.get("ticker") or default_subject or "").strip().upper()
    metric = str(raw.get("metric") or "").strip()
    val = _finite_number(raw.get("value"))
    if not subject or not metric or val is None:
        return None
    ticker = str(raw.get("ticker") or subject).strip().upper()
    is_monetary = metric.lower() in _MONETARY_METRICS
    raw_unit = str(raw.get("unit") or "").strip()
    raw_currency = str(raw.get("currency") or "").strip()
    inferred_unit = _default_metric_unit(metric, subject)
    unit = raw_unit or (default_unit if is_monetary and not inferred_unit else inferred_unit)
    # 仅货币指标或显式声明货币/3字母币种单位时绑定 currency；成交量与百分比严禁继承顶层币种。
    if raw_currency and not _is_non_monetary_unit(unit):
        currency = raw_currency
    elif is_monetary and not _is_non_monetary_unit(unit):
        currency = default_currency
    else:
        currency = ""
    if not currency and _ISO_CURRENCY_RE.fullmatch(raw_unit) and (is_monetary or raw_unit.upper() in {"USD", "EUR", "GBP", "HKD", "CNY", "JPY"}):
        currency = raw_unit.upper()
    period_start = str(raw.get("period_start") or "").strip()
    period_end = str(raw.get("period_end") or "").strip()
    period = str(raw.get("period") or period_end or "").strip()
    frequency = str(raw.get("frequency") or "").strip()
    accession = str(raw.get("accession") or "").strip()
    filed = str(raw.get("filed") or "").strip()
    form = str(raw.get("form") or "").strip()
    as_of = str(raw.get("as_of") or filed or default_as_of or "").strip()
    reporting_basis = str(raw.get("reporting_basis") or raw.get("price_basis") or "").strip()
    explicit_fact = str(raw.get("fact") or "").strip()
    fact_text = explicit_fact or _format_structured_fact_text(
        subject=subject,
        metric=metric,
        value=val,
        unit=unit,
        currency=currency,
        period_end=period_end,
        period=period,
        as_of=as_of,
        reporting_basis=reporting_basis,
    )
    fid = str(raw.get("fact_id") or "").strip()
    if not fid:
        digest = hashlib.sha256(
            dumps({
                "ref": data_ref,
                "sid": source_id,
                "s": subject,
                "m": metric,
                "v": val,
                "u": unit,
                "c": currency,
                "ps": period_start,
                "pe": period_end,
                "p": period,
                "freq": frequency,
                "acc": accession,
                "ao": as_of,
                "rb": reporting_basis,
                "i": fallback_idx,
            }).encode("utf-8")
        ).hexdigest()[:10]
        fid = f"{run_id or 'run'}:{source_id}:f_{digest}"
    entry: dict[str, Any] = {
        "fact_id": fid,
        "run_id": run_id,
        "source_id": source_id,
        "data_ref": data_ref,
        "subject": subject,
        "ticker": ticker,
        "metric": metric,
        "value": val,
        "unit": unit,
        "currency": currency,
        "period": period,
        "period_start": period_start,
        "period_end": period_end,
        "frequency": frequency,
        "accession": accession,
        "filed": filed,
        "form": form,
        "as_of": as_of,
        "reporting_basis": reporting_basis,
        "fact": fact_text[:600],
        "verification_kind": "structured_fact",
        "source_refs": [
            {
                **({"run_id": run_id} if run_id else {}),
                "source_id": source_id,
                **({"data_ref": data_ref} if data_ref else {}),
            }
        ],
    }
    return {k: v for k, v in entry.items() if v != "" or k in {"run_id", "source_id", "fact_id", "fact", "source_refs"}}


def _source_matches_fact_context(
    target_source: dict[str, Any] | None,
    *,
    restrict_to_source: bool,
    fact_url: str = "",
    fact_period_end: str = "",
    fact_period: str = "",
    fact_subject: str = "",
) -> bool:
    if not isinstance(target_source, dict) or not restrict_to_source:
        return True
    meta = target_source.get("metadata") if isinstance(target_source.get("metadata"), dict) else {}
    src_url = str(target_source.get("url") or meta.get("source_url") or meta.get("url") or "").strip()
    src_pe = str(target_source.get("period_end") or meta.get("period_end") or "").strip()
    src_period = str(target_source.get("period") or meta.get("period") or "").strip()
    src_subj = str(target_source.get("subject") or target_source.get("ticker") or meta.get("subject") or meta.get("ticker") or "").strip().upper()

    if fact_url and src_url and fact_url != src_url:
        return False
    if fact_period_end and src_pe and fact_period_end != src_pe:
        return False
    if not src_pe and fact_period and src_period and fact_period != src_period:
        return False
    if fact_subject and src_subj and fact_subject != src_subj:
        return False
    return True


def extract_structured_facts_from_record(
    record: dict[str, Any],
    *,
    data_ref: str,
    run_id: str,
    source_id: str,
    max_facts: int = 12,
    target_source: dict[str, Any] | None = None,
    restrict_to_source: bool = False,
) -> list[dict[str, Any]]:
    """从 RunData 的单条原始工具结果抽取稳定、带口径绑定的原子金融事实；绝不读取助手正文。"""
    if not isinstance(record, dict) or record.get("status") != "success":
        return []
    output = record.get("output")
    if not isinstance(output, dict):
        return []
    if is_unverified_source(output) or (target_source is not None and is_unverified_source(target_source)):
        return []

    inputs = record.get("inputs") if isinstance(record.get("inputs"), dict) else {}
    default_subject = str(output.get("ticker") or output.get("symbol") or inputs.get("ticker") or inputs.get("symbol") or "").strip().upper()
    default_currency = str(output.get("currency") or "").strip()
    default_unit = str(output.get("unit") or "").strip()
    default_as_of = str(output.get("as_of") or output.get("source_timestamp") or output.get("observed_at") or "").strip()
    default_freq = str(output.get("frequency") or "").strip()
    output_url = str(output.get("source_url") or output.get("url") or "").strip()
    facts: list[dict[str, Any]] = []

    def _append_fact(raw: dict[str, Any], *, row_as_of: str = "", row_currency: str = "", row_unit: str = "") -> None:
        if len(facts) >= max_facts:
            return
        entry = _build_structured_fact_entry(
            raw,
            run_id=run_id,
            source_id=source_id,
            data_ref=data_ref,
            default_subject=default_subject,
            default_currency=row_currency,
            default_unit=row_unit,
            default_as_of=row_as_of or default_as_of,
            fallback_idx=len(facts),
        )
        if entry is not None:
            facts.append(entry)

    # 1. 工具直接返回的 FinancialFact 列表
    raw_facts = output.get("facts")
    if isinstance(raw_facts, list):
        for item in raw_facts:
            if isinstance(item, dict) and not is_unverified_item(item):
                item_url = str(item.get("source_url") or item.get("url") or output_url).strip()
                item_pe = str(item.get("period_end") or "").strip()
                item_p = str(item.get("period") or "").strip()
                item_subj = str(item.get("subject") or item.get("ticker") or default_subject).strip().upper()
                if not _source_matches_fact_context(
                    target_source,
                    restrict_to_source=restrict_to_source,
                    fact_url=item_url,
                    fact_period_end=item_pe,
                    fact_period=item_p,
                    fact_subject=item_subj,
                ):
                    continue
                _append_fact(item, row_currency=default_currency, row_unit=default_unit)
            if len(facts) >= max_facts:
                return facts

    # 2. SEC companyfacts 平行数组（复用 data._companyfacts_rows 与 fact_metadata 口径）
    if output.get("source") == "sec_companyfacts":
        try:
            from .data import _companyfacts_rows
            cf_rows = _companyfacts_rows(output)
        except Exception:
            cf_rows = []
        cf_rows = sorted(cf_rows, key=lambda r: str(r.get("period_end") or r.get("period") or ""), reverse=True)[:4]
        col_units = output.get("column_units") if isinstance(output.get("column_units"), dict) else {}
        for row in cf_rows:
            if not isinstance(row, dict) or is_unverified_item(row):
                continue
            fmeta = row.get("fact_metadata") if isinstance(row.get("fact_metadata"), dict) else {}
            row_subj = str(row.get("ticker") or default_subject or "").strip().upper()
            row_pe = str(row.get("period_end") or "").strip()
            row_period = str(row.get("period") or row_pe).strip()
            row_url = str(row.get("source_url") or row.get("url") or output_url).strip()
            if not _source_matches_fact_context(
                target_source,
                restrict_to_source=restrict_to_source,
                fact_url=row_url,
                fact_period_end=row_pe,
                fact_period=row_period,
                fact_subject=row_subj,
            ):
                continue
            for key, value in row.items():
                if key in _IGNORED_METRIC_KEYS or _finite_number(value) is None:
                    continue
                m_meta = fmeta.get(key) if isinstance(fmeta.get(key), dict) else {}
                is_monetary = key.lower() in _MONETARY_METRICS
                resolved_unit = str(m_meta.get("unit") or col_units.get(key) or row.get("unit") or (default_unit if is_monetary else "") or "").strip()
                resolved_curr = str(m_meta.get("currency") or (row.get("currency") or default_currency if is_monetary else "") or "").strip()
                _append_fact({
                    "subject": m_meta.get("subject") or row_subj,
                    "ticker": row_subj,
                    "metric": key,
                    "value": value,
                    "unit": resolved_unit,
                    "currency": resolved_curr,
                    "period": row_period,
                    "period_start": m_meta.get("period_start") or row.get("period_start") or "",
                    "period_end": m_meta.get("period_end") or row_pe,
                    "frequency": m_meta.get("frequency") or row.get("frequency") or default_freq,
                    "accession": m_meta.get("accession") or "",
                    "filed": m_meta.get("filed") or "",
                    "form": m_meta.get("form") or "",
                    "as_of": m_meta.get("filed") or row.get("as_of") or default_as_of,
                    "reporting_basis": m_meta.get("reporting_basis") or row.get("reporting_basis") or "",
                })
                if len(facts) >= max_facts:
                    return facts
        return facts

    # 3. 实时行情/报价快照（价格保留币种，涨跌幅与成交量分别使用 percent / shares）
    quote_box = output.get("quote") if isinstance(output.get("quote"), dict) else (
        output.get("data") if isinstance(output.get("data"), dict) else output
    )
    if isinstance(quote_box, dict) and not is_unverified_item(quote_box) and _finite_number(quote_box.get("price")) is not None:
        q_subj = str(quote_box.get("ticker") or quote_box.get("symbol") or default_subject or "").strip().upper()
        q_url = str(quote_box.get("source_url") or quote_box.get("url") or output_url).strip()
        if q_subj and _source_matches_fact_context(
            target_source,
            restrict_to_source=restrict_to_source,
            fact_url=q_url,
            fact_subject=q_subj,
        ):
            q_as_of = str(quote_box.get("as_of") or quote_box.get("source_timestamp") or default_as_of).strip()
            q_currency = str(quote_box.get("currency") or default_currency or "").strip()
            q_basis = quote_box.get("price_basis") or ""
            _append_fact({
                "subject": q_subj,
                "ticker": q_subj,
                "metric": "price",
                "value": quote_box.get("price"),
                "unit": quote_box.get("unit") or q_currency or default_unit,
                "currency": q_currency,
                "period_end": q_as_of[:10] if q_as_of else "",
                "as_of": q_as_of,
                "reporting_basis": q_basis,
            })
            if _finite_number(quote_box.get("change_percent")) is not None:
                _append_fact({
                    "subject": q_subj,
                    "ticker": q_subj,
                    "metric": "change_percent",
                    "value": quote_box.get("change_percent"),
                    "unit": "percent",
                    "currency": "",
                    "period_end": q_as_of[:10] if q_as_of else "",
                    "as_of": q_as_of,
                    "reporting_basis": q_basis,
                })
            if _finite_number(quote_box.get("volume")) is not None:
                _append_fact({
                    "subject": q_subj,
                    "ticker": q_subj,
                    "metric": "volume",
                    "value": quote_box.get("volume"),
                    "unit": _default_metric_unit("volume", q_subj),
                    "currency": "",
                    "period_end": q_as_of[:10] if q_as_of else "",
                    "as_of": q_as_of,
                    "reporting_basis": q_basis,
                })

    # 4. 其他结构化财务表与历史日线序列（覆盖 kline_data/bars/prices/historical；成交量与百分比禁止继承币种）
    col_units = output.get("column_units") if isinstance(output.get("column_units"), dict) else {}
    derived_fields = output.get("derived_fields") if isinstance(output.get("derived_fields"), dict) else {}
    for container_key in ("rows", "quarterly", "financials", "kline_data", "bars", "prices", "historical", "data"):
        rows = output.get(container_key)
        if not isinstance(rows, list) or not rows:
            continue
        sorted_rows = sorted(
            [r for r in rows if isinstance(r, dict)],
            key=lambda r: str(r.get("period_end") or r.get("period") or r.get("date") or r.get("time") or ""),
            reverse=True,
        )[:4]
        for row in sorted_rows:
            if is_unverified_item(row):
                continue
            row_subj = str(row.get("ticker") or row.get("symbol") or row.get("subject") or default_subject or "").strip().upper()
            row_pe = str(row.get("period_end") or row.get("date") or row.get("time") or "").strip()
            row_period = str(row.get("period") or row_pe).strip()
            row_url = str(row.get("source_url") or row.get("url") or output_url).strip()
            if not row_subj or not (row_pe or row_period):
                continue
            if not _source_matches_fact_context(
                target_source,
                restrict_to_source=restrict_to_source,
                fact_url=row_url,
                fact_period_end=row_pe,
                fact_period=row_period,
                fact_subject=row_subj,
            ):
                continue
            fmeta = row.get("fact_metadata") if isinstance(row.get("fact_metadata"), dict) else {}
            row_units = row.get("units") if isinstance(row.get("units"), dict) else {}
            for key, value in row.items():
                if key in _IGNORED_METRIC_KEYS or _finite_number(value) is None:
                    continue
                m_meta = fmeta.get(key) if isinstance(fmeta.get(key), dict) else {}
                d_meta = derived_fields.get(key) if isinstance(derived_fields.get(key), dict) else {}
                is_monetary = key.lower() in _MONETARY_METRICS
                explicit_unit = str(m_meta.get("unit") or d_meta.get("unit") or col_units.get(key) or row_units.get(key) or "").strip()
                inferred_unit = _default_metric_unit(key, row_subj)
                if not explicit_unit:
                    explicit_unit = inferred_unit or (str(row.get("unit") or default_unit or "").strip() if is_monetary else "")
                explicit_curr = str(m_meta.get("currency") or "").strip()
                if not explicit_curr and is_monetary and not _is_non_monetary_unit(explicit_unit):
                    explicit_curr = str(row.get("currency") or default_currency or "").strip()
                if _is_non_monetary_unit(explicit_unit):
                    explicit_curr = ""
                _append_fact({
                    "subject": row_subj,
                    "ticker": row_subj,
                    "metric": key,
                    "value": value,
                    "unit": explicit_unit,
                    "currency": explicit_curr,
                    "period": row_period,
                    "period_start": m_meta.get("period_start") or row.get("period_start") or "",
                    "period_end": m_meta.get("period_end") or row_pe,
                    "frequency": m_meta.get("frequency") or row.get("frequency") or default_freq,
                    "accession": m_meta.get("accession") or "",
                    "filed": m_meta.get("filed") or "",
                    "form": m_meta.get("form") or "",
                    "as_of": m_meta.get("filed") or row.get("as_of") or default_as_of,
                    "reporting_basis": m_meta.get("reporting_basis") or row.get("reporting_basis") or "",
                })
                if len(facts) >= max_facts:
                    return facts
        break

    return facts


def _extract_source_metadata(src: dict[str, Any]) -> dict[str, str]:
    meta = src.get("metadata") if isinstance(src.get("metadata"), dict) else {}
    meta2 = src.get("meta") if isinstance(src.get("meta"), dict) else {}
    params = meta.get("parameters") if isinstance(meta.get("parameters"), dict) else {}
    extracted: dict[str, str] = {}
    for key in ("subject", "ticker", "metric", "period", "period_start", "period_end", "frequency", "currency", "unit", "as_of", "published_date", "reporting_basis", "price_basis", "accession", "filed", "form"):
        val = src.get(key) or meta.get(key) or meta2.get(key) or params.get(key)
        if isinstance(val, str) and val.strip():
            extracted[key] = val.strip()
    if "reporting_basis" not in extracted and "price_basis" in extracted:
        extracted["reporting_basis"] = extracted.pop("price_basis")
    if "subject" not in extracted and "ticker" in extracted:
        extracted["subject"] = extracted["ticker"].upper()
    return extracted


def canonicalize_source_evidence(src: dict[str, Any]) -> dict[str, Any]:
    """生成与事实账本完全一致的规范化来源证据投影（稳定键序，含 parameters.ticker 与单条核验状态）。"""
    if not isinstance(src, dict):
        return {}
    meta = src.get("metadata") if isinstance(src.get("metadata"), dict) else {}
    meta2 = src.get("meta") if isinstance(src.get("meta"), dict) else {}
    extracted = _extract_source_metadata(src)
    payload: dict[str, Any] = {
        "source_id": str(src.get("source_id") or "").strip(),
        "data_ref": str(src.get("data_ref") or "").strip(),
        "url": str(src.get("url") or meta.get("source_url") or meta.get("url") or "").strip(),
        "title": str(src.get("title") or "").strip(),
        "snippet": str(src.get("snippet") or src.get("summary") or "").strip(),
        "unverified": is_unverified_item(src),
        "meta_subject_binding": meta2.get("subject_binding"),
        "metadata": extracted,
        "structured_facts": meta.get("structured_facts"),
        "facts": src.get("facts"),
    }
    return canonicalize_json_value(payload)


def build_evidence_ledger(
    source_messages: list[dict[str, Any]],
    prior_summary: dict[str, Any] | None = None,
    *,
    run_data: Any = None,
) -> dict[str, Any]:
    """仅从结构化 evidence_pool / RunData 原始资料与已有带证据事实构建分源账本；绝不纳入用户消息或助手自由正文。"""
    by_fact_id: dict[str, dict[str, Any]] = {}
    by_ref: dict[tuple[str, str], list[dict[str, Any]]] = {}
    all_by_source_id: dict[str, list[dict[str, Any]]] = {}
    catalog_for_model: list[dict[str, Any]] = []
    seen_fact_keys: set[tuple[str, str, str, str]] = set()

    def _register(entry: dict[str, Any]) -> None:
        fid = str(entry["fact_id"])
        dedupe_key = (
            str(entry.get("run_id") or ""),
            str(entry["source_id"]),
            str(entry.get("verification_kind") or ""),
            str(entry["fact"]),
        )
        if fid in by_fact_id or dedupe_key in seen_fact_keys:
            return
        seen_fact_keys.add(dedupe_key)
        by_fact_id[fid] = entry
        ref_key = (str(entry.get("run_id") or ""), str(entry["source_id"]))
        by_ref.setdefault(ref_key, []).append(entry)
        all_by_source_id.setdefault(str(entry["source_id"]), []).append(entry)
        catalog_item: dict[str, Any] = {
            "fact_id": fid,
            "run_id": entry.get("run_id") or "",
            "source_id": entry["source_id"],
            "fact": str(entry["fact"])[:240],
        }
        for field in ("data_ref", "subject", "ticker", "metric", "value", "unit", "currency", "period", "period_start", "period_end", "frequency", "accession", "filed", "form", "as_of", "reporting_basis"):
            val = entry.get(field)
            if val is not None and val != "":
                catalog_item[field] = val
        catalog_for_model.append(catalog_item)

    def _register_source(src: dict[str, Any], *, run_id: str, msg_id: str, src_idx: int) -> None:
        if is_unverified_source(src):
            return
        sid = str(src.get("source_id") or "").strip()
        if not sid:
            return
        data_ref = str(src.get("data_ref") or "").strip()
        meta_info = _extract_source_metadata(src)
        meta_box = src.get("metadata") if isinstance(src.get("metadata"), dict) else {}

        # 1. 结构化金融事实（src.facts / metadata.structured_facts / run_data.records）
        raw_structured: list[dict[str, Any]] = []
        if isinstance(src.get("facts"), list):
            raw_structured.extend(f for f in src["facts"] if isinstance(f, dict))
        if isinstance(meta_box.get("structured_facts"), list):
            raw_structured.extend(f for f in meta_box["structured_facts"] if isinstance(f, dict))
        if not raw_structured and run_data is not None and data_ref:
            rec = (getattr(run_data, "records", None) or {}).get(data_ref)
            if isinstance(rec, dict):
                raw_structured = extract_structured_facts_from_record(
                    rec,
                    data_ref=data_ref,
                    run_id=run_id,
                    source_id=sid,
                    target_source=src,
                    restrict_to_source=True,
                )

        for idx, raw_fact in enumerate(raw_structured):
            if is_unverified_item(raw_fact):
                continue
            entry = _build_structured_fact_entry(
                raw_fact,
                run_id=run_id,
                source_id=sid,
                data_ref=str(raw_fact.get("data_ref") or data_ref),
                default_subject=meta_info.get("subject", meta_info.get("ticker", "")),
                default_currency=meta_info.get("currency", ""),
                default_unit=meta_info.get("unit", ""),
                default_as_of=meta_info.get("as_of", meta_info.get("published_date", "")),
                fallback_idx=idx,
            )
            if entry is not None:
                _register(entry)

        # 2. 工具原始返回的 snippet / summary 原文（绝不回退到助手回答正文 content）
        raw_snippet = str(src.get("snippet") or src.get("summary") or "").strip()
        if raw_snippet:
            fid = f"{run_id or msg_id}:{sid}#{src_idx}"
            ref_obj: dict[str, str] = {"source_id": sid}
            if run_id:
                ref_obj["run_id"] = run_id
            if data_ref:
                ref_obj["data_ref"] = data_ref
            entry = {
                "fact_id": fid,
                "run_id": run_id,
                "source_id": sid,
                **({"data_ref": data_ref} if data_ref else {}),
                "fact": raw_snippet[:600],
                "verification_kind": "source_snippet",
                "source_refs": [ref_obj],
                **{k: v for k, v in meta_info.items() if k in set(_FACT_BOUND_FIELDS) and v},
            }
            _register(entry)

    for msg_idx, msg in enumerate(source_messages or ()):
        if not isinstance(msg, dict):
            continue
        if str(msg.get("role") or "").strip().lower() != "assistant":
            continue
        pool = msg.get("evidence_pool")
        if not isinstance(pool, list) or not pool:
            continue
        run_id = str(msg.get("run_id") or "").strip()
        msg_id = str(msg.get("id") or f"m{msg_idx}").strip()
        for src_idx, src in enumerate(pool):
            if isinstance(src, dict):
                _register_source(src, run_id=run_id, msg_id=msg_id, src_idx=src_idx)

    if run_data is not None:
        rd_run_id = str(getattr(run_data, "run_id", "") or "").strip()
        sources_map = getattr(run_data, "sources", None) or {}
        for src_idx, (sid, src) in enumerate(sources_map.items()):
            if isinstance(src, dict):
                enriched = src if src.get("source_id") else {**src, "source_id": str(sid)}
                _register_source(enriched, run_id=rd_run_id, msg_id="run_data", src_idx=src_idx)

    if isinstance(prior_summary, dict):
        for p_idx, fact in enumerate(prior_summary.get("confirmed_facts") or []):
            if not isinstance(fact, dict) or is_unverified_item(fact):
                continue
            fact_id = str(fact.get("fact_id") or "").strip()
            fact_text = str(fact.get("fact") or "").strip()
            refs = [
                ref for ref in (fact.get("source_refs") or [])
                if isinstance(ref, dict) and str(ref.get("source_id") or "").strip()
            ]
            # 缺少稳定 fact_id 或可靠 source_refs 的旧摘要自由文本一律不再进入账本。
            if not fact_id or not fact_text or not refs:
                continue
            first_ref = refs[0]
            sid = str(first_ref.get("source_id") or "").strip()
            rid = str(first_ref.get("run_id") or "").strip()
            entry = {
                "fact_id": fact_id or f"prior:{rid or 'hist'}:{sid}#{p_idx}",
                "run_id": rid,
                "source_id": sid,
                "fact": fact_text,
                "verification_kind": "prior_confirmed",
                "source_refs": [
                    {
                        **({"run_id": str(r.get("run_id") or "").strip()} if str(r.get("run_id") or "").strip() else {}),
                        "source_id": str(r.get("source_id") or "").strip(),
                        **({"data_ref": str(r.get("data_ref") or "").strip()} if str(r.get("data_ref") or "").strip() else {}),
                    }
                    for r in refs
                ],
                **{
                    k: fact[k].strip() if isinstance(fact.get(k), str) else fact[k]
                    for k in ("data_ref", "subject", "ticker", "metric", "value", "unit", "currency", "period", "period_start", "period_end", "frequency", "accession", "filed", "form", "as_of", "reporting_basis")
                    if fact.get(k) is not None and fact.get(k) != ""
                },
            }
            _register(entry)

    unique_by_source_id: dict[str, list[dict[str, Any]]] = {}
    for sid, entries in all_by_source_id.items():
        distinct_runs = {str(e.get("run_id") or "") for e in entries}
        if len(distinct_runs) == 1:
            unique_by_source_id[sid] = entries

    return {
        "by_fact_id": by_fact_id,
        "by_ref": by_ref,
        "unique_by_source_id": unique_by_source_id,
        "catalog_for_model": catalog_for_model,
    }


def _restore_fact_from_ledger(entry: dict[str, Any]) -> dict[str, Any]:
    restored: dict[str, Any] = {
        "fact_id": entry["fact_id"],
        "fact": entry["fact"],
        "source_refs": deepcopy(entry["source_refs"]),
    }
    for key in ("data_ref", "subject", "ticker", "metric", "value", "unit", "currency", "period", "period_start", "period_end", "frequency", "accession", "filed", "form", "as_of", "reporting_basis"):
        val = entry.get(key)
        if val is not None and val != "":
            restored[key] = val.strip() if isinstance(val, str) else val
    return restored


def _entry_allowed_numbers(entry: dict[str, Any]) -> set[str]:
    nums = _numeric_tokens(entry.get("fact"))
    for key in ("value", "unit", "period", "period_end", "as_of"):
        val = entry.get(key)
        if val is not None and val != "":
            nums.update(_numeric_tokens(val))
    return nums


def restore_or_demote_fact(
    item: dict[str, Any],
    ledger: dict[str, Any],
) -> tuple[dict[str, Any] | None, str | None]:
    """统一事实还原规则：按 fact_id 精确还原；无 fact_id 时仅接受单来源原文精确/子句匹配，其余一律降级。"""
    fact_id = str(item.get("fact_id") or "").strip()
    fact_text = str(item.get("fact") or "").strip()
    raw_refs = item.get("source_refs")
    if raw_refs is not None and not isinstance(raw_refs, list):
        raise ValueError("compaction_source_refs_invalid")

    # 路径 A：模型通过 fact_id 选择已有证据，后端校对归属后直接还原真实口径与数值。
    if fact_id:
        entry = ledger["by_fact_id"].get(fact_id)
        if entry is None:
            return None, fact_text or f"未找到证据条目 {fact_id}"
        item_rid = str(item.get("run_id") or "").strip()
        item_sid = str(item.get("source_id") or "").strip()
        item_dref = str(item.get("data_ref") or "").strip()
        ref_mismatch = (
            (item_rid and item_rid != entry["run_id"])
            or (item_sid and item_sid != entry["source_id"])
            or (item_dref and item_dref != str(entry.get("data_ref") or ""))
        )
        if not ref_mismatch and isinstance(raw_refs, list) and raw_refs:
            for ref in raw_refs:
                if not isinstance(ref, dict):
                    ref_mismatch = True
                    break
                rsid = str(ref.get("source_id") or "").strip()
                rrid = str(ref.get("run_id") or "").strip()
                rdref = str(ref.get("data_ref") or "").strip()
                if (
                    rsid != entry["source_id"]
                    or (rrid and rrid != entry["run_id"])
                    or (rdref and rdref != str(entry.get("data_ref") or ""))
                ):
                    ref_mismatch = True
                    break
        if ref_mismatch:
            return None, fact_text or entry["fact"]
        # 防止模型在合法 fact_id 上附带矛盾数字伪装已确认事实。
        if fact_text and (_numeric_tokens(fact_text) - _entry_allowed_numbers(entry)):
            return None, fact_text
        return _restore_fact_from_ledger(entry), None

    if not fact_text:
        return None, None

    # 路径 B：未传 fact_id，仅允许单一已核验来源条目且原文精确/子句匹配，绝不跨来源拼凑或正则模糊放行。
    refs_list = list(raw_refs or [])
    if len(refs_list) != 1 or not isinstance(refs_list[0], dict):
        return None, fact_text
    ref = refs_list[0]
    sid = str(ref.get("source_id") or "").strip()
    rid = str(ref.get("run_id") or "").strip()
    rdref = str(ref.get("data_ref") or "").strip()
    if not sid:
        return None, fact_text

    if rid:
        candidates = ledger["by_ref"].get((rid, sid)) or []
    else:
        candidates = ledger["by_ref"].get(("", sid)) or ledger["unique_by_source_id"].get(sid) or []
    if rdref:
        candidates = [c for c in candidates if str(c.get("data_ref") or "") == rdref]
    if not candidates:
        return None, fact_text

    # 校验可选声明元数据不能与候选题录冲突
    declared_ticker = str(item.get("ticker") or item.get("subject") or "").strip().upper()
    declared_currency = str(item.get("currency") or "").strip().upper()
    matches: list[dict[str, Any]] = []
    for entry in candidates:
        if declared_ticker:
            entry_subj = str(entry.get("subject") or entry.get("ticker") or "").strip().upper()
            if entry_subj and entry_subj != declared_ticker:
                continue
        if declared_currency:
            entry_curr = str(entry.get("currency") or "").strip().upper()
            if entry_curr and entry_curr != declared_currency:
                continue
        if _is_exact_or_clause_match(fact_text, str(entry.get("fact") or "")):
            matches.append(entry)

    if len(matches) == 1:
        return _restore_fact_from_ledger(matches[0]), None
    # 若仅精确全文命中一条，优先使用精确全文命中的条目
    exact = [entry for entry in matches if _normalize_clause(fact_text) == _normalize_clause(entry.get("fact"))]
    if len(exact) == 1:
        return _restore_fact_from_ledger(exact[0]), None
    return None, fact_text
