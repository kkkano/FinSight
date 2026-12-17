"""注册工具的唯一信封入口；保留完整数据并显式表示失败。"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from functools import partial
from inspect import iscoroutinefunction
from threading import Lock

from .catalog import TOOL_KINDS
from .normalize import adapt_result, error_result


ADAPTERS = {name: partial(adapt_result, name) for name in TOOL_KINDS}


def _quote(arguments):
    from backend.services.market_data_gateway import get_market_data_gateway
    return get_market_data_gateway().get_quote(arguments["ticker"])


def _performance(arguments):
    from backend.tools.price import get_performance_comparison_data
    return get_performance_comparison_data(arguments["tickers"])


def _profile(arguments):
    from .sources import company_profile
    return company_profile(arguments)


def _search(arguments):
    from .sources import web_search
    return web_search(arguments)


_DEFAULT_PROVIDERS = {
    "get_stock_price": _quote, "get_quote": _quote,
    "get_performance_comparison": _performance,
    "get_company_info": _profile, "get_company_profile": _profile,
    "search": _search, "web_search": _search,
}
_overrides: dict[str, Callable] = {}
_lock = Lock()


def set_provider(name: str, provider: Callable | None) -> None:
    """替换已注册工具的同步数据源。传入 None 恢复默认，下一次研究生效。"""
    set_providers({name: provider})


def set_providers(changes: Mapping[str, Callable | None]) -> None:
    """一次发布同组数据源，任一项无效时整组拒绝。"""
    from ..financial_tools import provider_names

    updates = dict(changes)
    if updates.keys() - provider_names():
        raise ValueError("tool_adapter_not_registered")
    for provider in updates.values():
        if provider is None:
            continue
        if not callable(provider) or iscoroutinefunction(provider) or iscoroutinefunction(provider.__call__):
            raise TypeError("synchronous_provider_required")
    with _lock:
        for name, provider in updates.items():
            if provider is None:
                _overrides.pop(name, None)
            else:
                _overrides[name] = provider


def provider_snapshot() -> dict[str, Callable]:
    with _lock:
        return {**_DEFAULT_PROVIDERS, **_overrides}


def invoke_adapter(name, arguments, fallback, *, providers=None):
    """数据源只返回原始数据，所有结果统一进入适配器。"""
    adapter = ADAPTERS.get(name)
    if adapter is None:
        raise ValueError("tool_adapter_not_registered")
    if providers is None:
        providers = provider_snapshot()
    provider = providers.get(name, fallback)
    try:
        return adapter(provider(arguments), arguments)
    except Exception as exc:
        return adapter(exc, arguments)


__all__ = ["ADAPTERS", "TOOL_KINDS", "adapt_result", "error_result", "invoke_adapter", "set_provider", "set_providers", "provider_snapshot"]
