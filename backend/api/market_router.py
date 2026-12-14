from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable

from fastapi import APIRouter, HTTPException, Response

from backend.api.schemas import KlineResponse, StockDataResponse


@dataclass(frozen=True)
class MarketRouterDeps:
    get_market_data_gateway: Callable[[], Any]
    logger: Any


_TICKER_PATTERN = re.compile(r"^[A-Z0-9^][A-Z0-9.^=-]{0,19}$")


def _validate_ticker_or_400(raw_ticker: str) -> str:
    ticker = str(raw_ticker or "").strip().upper()
    if not ticker:
        raise HTTPException(status_code=400, detail="ticker 不能为空")
    if not _TICKER_PATTERN.fullmatch(ticker):
        raise HTTPException(status_code=400, detail=f"ticker 格式非法: {raw_ticker}")
    return ticker


def create_market_router(deps: MarketRouterDeps) -> APIRouter:
    """可信 quote、news、financials 与 Kline 数据网关。"""
    router = APIRouter(tags=["Market"])

    @router.get("/api/stock/company/{ticker}")
    async def get_company_profile(ticker: str):
        from backend.services.company_profile import company_profile
        return await company_profile(_validate_ticker_or_400(ticker))

    @router.get("/api/market/search")
    async def search_market_tickers(q: str = "", limit: int = 20, offset: int = 0):
        from backend.services.ticker_directory import search_tickers
        return await search_tickers(q, limit=limit, offset=offset)

    @router.get("/api/market/trending")
    async def get_market_trending(limit: int = 12):
        from backend.services.ticker_directory import get_trending_tickers
        return await get_trending_tickers(limit=limit)

    @router.get("/api/market/logo/{ticker}")
    async def get_market_logo(ticker: str):
        from backend.services.ticker_directory import get_ticker_logo
        normalized = _validate_ticker_or_400(ticker)
        result = await get_ticker_logo(normalized)
        if result is None:
            return Response(status_code=204, headers={"Cache-Control": "public, max-age=3600"})
        content, media_type = result
        return Response(
            content=content,
            media_type=media_type,
            headers={"Cache-Control": "public, max-age=86400"},
        )

    @router.get("/api/stock/price/{ticker}", response_model=StockDataResponse)
    def get_price(ticker: str):
        normalized = _validate_ticker_or_400(ticker)
        try:
            result = deps.get_market_data_gateway().get_quote(normalized)
            return {"ticker": normalized, "data": result, "cached": bool(result.get("cached"))}
        except Exception as exc:
            deps.logger.warning("[Market] quote unavailable ticker=%s error_type=%s", normalized, type(exc).__name__)
            return {
                "ticker": normalized,
                "data": {"data": {}, "error": "market_data_unavailable", "error_code": "market_data_unavailable"},
                "cached": False,
            }

    @router.get("/api/stock/news/{ticker}", response_model=StockDataResponse)
    def get_news(ticker: str, limit: int = 5):
        normalized = _validate_ticker_or_400(ticker)
        try:
            result = deps.get_market_data_gateway().get_news(normalized, limit=max(1, min(50, limit)))
            return {"ticker": normalized, "data": result, "cached": bool(result.get("cached"))}
        except Exception as exc:
            deps.logger.warning("[Market] news unavailable ticker=%s error_type=%s", normalized, type(exc).__name__)
            return {
                "ticker": normalized,
                "data": {"data": [], "error": "market_data_unavailable", "error_code": "market_data_unavailable"},
                "cached": False,
            }

    @router.get("/api/financials/{ticker}", response_model=StockDataResponse)
    def get_financials(ticker: str):
        normalized = _validate_ticker_or_400(ticker)
        try:
            result = deps.get_market_data_gateway().get_financials(normalized)
            return {"ticker": normalized, "data": result, "cached": bool(result.get("cached"))}
        except Exception as exc:
            deps.logger.warning(
                "[Market] financials unavailable ticker=%s error_type=%s",
                normalized,
                type(exc).__name__,
            )
            return {
                "ticker": normalized,
                "data": {"data": {}, "error": "market_data_unavailable", "error_code": "market_data_unavailable"},
                "cached": False,
            }

    @router.get("/api/stock/kline/{ticker}", response_model=KlineResponse)
    def get_kline_data(ticker: str, period: str = "1y", interval: str = "1d"):
        normalized = _validate_ticker_or_400(ticker)
        try:
            result = deps.get_market_data_gateway().get_kline(
                normalized,
                period=period,
                interval=interval,
            )
            from backend.services.market_history_view import clip_history_period
            result = clip_history_period(result, period)
            return {"ticker": normalized, "data": result, "cached": bool(result.get("cached"))}
        except Exception as exc:
            deps.logger.warning("[Market] kline unavailable ticker=%s error_type=%s", normalized, type(exc).__name__)
            return {
                "ticker": normalized,
                "data": {
                    "data": [],
                    "kline_data": [],
                    "error": "market_data_unavailable",
                    "error_code": "market_data_unavailable",
                },
                "cached": False,
            }

    return router


__all__ = ["MarketRouterDeps", "create_market_router"]
