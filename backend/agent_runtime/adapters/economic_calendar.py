"""把官方发布日程投影为带来源的计划事件，不把搜索片段当作发布日期。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
import re
from zoneinfo import ZoneInfo

from bs4 import BeautifulSoup
from requests import RequestException

from backend.tools.http import _http_get_no_retry


_EASTERN = ZoneInfo("America/New_York")
_FED = "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm"
_SCHEDULES = {
    "美联储": (_FED, _FED),
    "美国经济分析局": ("https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics",
                     "https://www.bea.gov/news/schedule"),
    "美国劳工统计局": ("https://www.bls.gov/schedule/news_release/bls.ics", "https://www.bls.gov/schedule/"),
}
_AGENCIES = {"美联储": "Fed", "美国经济分析局": "BEA", "美国劳工统计局": "BLS"}


def _releases(text: str):
    unfolded = re.sub(r"\r?\n[ \t]", "", text)
    for block in unfolded.split("BEGIN:VEVENT")[1:]:
        fields = {}
        for line in block.partition("END:VEVENT")[0].splitlines():
            key, _, value = line.partition(":")
            fields[key] = value.strip()
        title = fields.get("SUMMARY", "").replace(r"\,", ",")
        if not title or fields.get("STATUS") == "CANCELLED":
            continue
        stamp = fields.get("DTSTART", fields.get("DTSTART;VALUE=DATE-TIME", ""))
        try:
            if stamp.endswith("Z"):
                point = datetime.strptime(stamp, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
            elif "DTSTART;TZID=America/New_York" in fields:
                stamp = fields["DTSTART;TZID=America/New_York"]
                point = datetime.strptime(stamp, "%Y%m%dT%H%M%S").replace(tzinfo=_EASTERN)
            else:
                continue
        except ValueError:
            continue
        local = point.astimezone(_EASTERN)
        yield {"date": local.date().isoformat(), "scheduled_at": local.isoformat(), "title": title}


def _meetings(text: str):
    months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
    for panel in BeautifulSoup(text, "html.parser").select(".panel"):
        header = panel.select_one("h4")
        year = header.get_text(strip=True).split(" ")[0] if header else ""
        if not re.fullmatch(r"\d{4}", year):
            continue
        for meeting in panel.select(".fomc-meeting"):
            month = meeting.select_one(".fomc-meeting__month")
            days = meeting.select_one(".fomc-meeting__date")
            if not month or not days:
                continue
            names = month.get_text(strip=True).split("/")
            span = re.fullmatch(r"(\d{1,2})(?:-(\d{1,2}))?\*?", days.get_text(strip=True))
            if not span:
                continue
            try:
                start = date(int(year), months.index(names[0][:3]) + 1, int(span[1]))
                end = date(int(year), months.index(names[-1][:3]) + 1, int(span[2] or span[1]))
            except ValueError:
                continue
            if start <= end:
                yield {"date": start.isoformat(), "end_date": end.isoformat(), "title": "FOMC 议息会议"}


def _read_calendar(url: str) -> list[dict]:
    response = _http_get_no_retry(url, timeout=4)
    response.raise_for_status()
    return list(_meetings(response.text) if url == _FED else _releases(response.text))


def economic_events(*, now: datetime | None = None) -> dict:
    now = (now or datetime.now(timezone.utc)).astimezone(_EASTERN)
    start = now.date().isoformat()
    end = (now.date() + timedelta(days=45)).isoformat()
    rows, sources, missing, failures, checks = [], [], [], [], []
    notes = ["未来 45 天的计划事件，日期按美国东部时间，日程可能调整。"]
    with ThreadPoolExecutor(max_workers=len(_SCHEDULES)) as pool:
        calendars = {name: pool.submit(_read_calendar, url) for name, (url, _) in _SCHEDULES.items()}
        for publisher, future in calendars.items():
            url = _SCHEDULES[publisher][1]
            reason = "calendar_unavailable"
            try:
                events = future.result()
            except RequestException as exc:
                events = []
                if getattr(exc.response, "status_code", None) == 403:
                    reason = "provider_access_denied"
            if not events or max(event.get("end_date", event["date"]) for event in events) < start:
                missing.append(_AGENCIES[publisher])
                failures.append(reason)
                checks.append({"title": f"核对{publisher}日程", "url": url})
                cause = "限制了自动访问" if reason == "provider_access_denied" else "日程暂时无法获取"
                notes.append(f"{publisher}{cause}，请到官网核对发布时间。")
                continue
            sources.append({"publisher": publisher, "title": f"{publisher}官方日程", "url": url})
            for event in events:
                if event.get("end_date", event["date"]) < start or event["date"] > end:
                    continue
                if event.get("scheduled_at") and datetime.fromisoformat(event["scheduled_at"]) < now:
                    continue
                rows.append({**event, "status": "scheduled", "source": publisher, "source_url": url})
    # 三家机构独立发布，合并日程不构成主备源切换。
    coverage = {"attempted_providers": list(_AGENCIES.values()), "provider_failures": failures,
                "provider": _AGENCIES[sources[0]["publisher"]] if len(sources) == 1 else None,
                "fallback_used": False, "missing_sources": missing, "partial": bool(sources and missing),
                "recovery_links": checks, "notes": notes}
    if not sources:
        return {**coverage, "status": "error", "error_code": "economic_calendar_unavailable", "retryable": True}
    rows.sort(key=lambda event: event.get("scheduled_at", event["date"]))
    return {**coverage, "status": "ok" if rows else "empty", "rows": rows, "sources": sources,
            "as_of": now.isoformat(), "summary": f"{len(rows)} 项计划事件 · {len(sources)} 个官方来源"}
