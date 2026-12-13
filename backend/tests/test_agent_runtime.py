"""自主循环的真实协议边界与确定性回归，不依赖外部模型或行情。"""
from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest

from backend.agent_runtime.analysis import analyze_dataset, render_chart
from backend.agent_runtime.config import ModelConfig
from backend.agent_runtime.context import tokens
from backend.agent_runtime.compactor import Compactor
from backend.agent_runtime.adapters import adapt_result
from backend.agent_runtime.envelope import ToolResult, to_model
from backend.agent_runtime.data import RunData
from backend.agent_runtime.limits import LeaseLimiter, TokenReservations, CapacityExceeded
from backend.agent_runtime.loop import AgentRuntime
from backend.agent_runtime.model import ModelTransport, ModelProtocolError, verify_tool_capability
from backend.agent_runtime.registry import ToolSpec, schema
from backend.services.run_context import RunContext


def cfg():
    return ModelConfig("fixture-model", "https://models.example/v1", "test-only-credential")


@pytest.fixture(autouse=True)
def isolate_local_stores(monkeypatch, tmp_path):
    monkeypatch.setenv("FINSIGHT_ACTION_STORE", str(tmp_path / "actions.sqlite"))
    monkeypatch.setenv("FINSIGHT_ARTIFACT_DIR", str(tmp_path / "artifacts"))


def finish(text="完成"):
    return [{"choices": [{"delta": {"content": text}, "finish_reason": None}]},
            {"choices": [{"delta": {}, "finish_reason": "stop"}], "usage": {"prompt_tokens": 30, "completion_tokens": 5}}]


def call(name, args, call_id="call_1"):
    return [{"choices": [{"delta": {"tool_calls": [{"index": 0, "id": call_id,
             "function": {"name": name, "arguments": json.dumps(args)}}]}, "finish_reason": "tool_calls"}]}]


async def execute(rt, name, args, call_id="call_1", agent_id="root", role="research_lead"):
    return await rt.registry.execute({"id": call_id, "function": {"name": name, "arguments": args}}, agent_id, role)


class FakeModel:
    config = cfg()
    def __init__(self, turns):
        self.turns = list(turns)
        self.inputs = []
    async def stream(self, messages, tools, **kwargs):
        self.inputs.append(messages)
        for chunk in self.turns.pop(0):
            yield chunk


def runtime(tmp_path, turns, tools=None):
    events = []
    async def emit(kind, payload, agent_id):
        events.append((kind, payload, agent_id))
    context = RunContext.create(owner="fixture-user", entry="chat", budget_seconds=120)
    context.quota_checker = lambda _: None
    rt = AgentRuntime(context=context, session_id="fixture-session", query="测试",
                      model=FakeModel(turns), emit=emit, tools=tools or {},
                      limiter=LeaseLimiter(tmp_path/"quota.sqlite"))
    rt.data.storage_dir = tmp_path / "artifacts"
    return rt, events


@pytest.mark.asyncio
async def test_real_tool_result_is_fed_back_before_answer(tmp_path):
    spec = ToolSpec("get_stock_price", "真实报价", schema({"ticker": {"type":"string"}}, ["ticker"]),
                    lambda _: {"price": 42, "currency": "USD", "source": "fixture", "as_of":"2026-11-06"}, True)
    rt, events = runtime(tmp_path, [call("get_stock_price", {"ticker":"AAPL"}), finish("报价42美元")],
                         {"get_stock_price":spec})
    assert (await rt.run_agent("root", "research_lead", "查AAPL价格"))["summary"] == "报价42美元"
    assert any(m["role"]=="tool" and "42" in m["content"] for m in rt.model.inputs[1])
    assert [k for k, _, _ in events].count("tool.started") == 1
    assert any(k=="content.delta" for k, _, _ in events)
    await rt.close()


@pytest.mark.asyncio
async def test_read_data_uses_the_same_owned_record_and_safe_cursor(tmp_path):
    rt, _ = runtime(tmp_path, [])
    ref = rt.data.record("fetch_url_content", {}, {"content": "中文原文\n\"引号\"" * 2000})
    result = await execute(rt, "read_data", {"handle": ref, "offset": 0, "limit": 8000})
    page = json.loads(rt.registry.model_text(result, 600).split("\n\n")[-1])
    assert page["next_offset"] == len(page["content"])
    assert page["has_more"] is True
    assert rt.registry.metadata(result)["handles"] == [ref]
    assert len(result.data["content"]) > len(page["content"])
    await rt.close()


@pytest.mark.asyncio
async def test_followup_catalog_excludes_old_control_receipts_and_failures(tmp_path):
    rt, _ = runtime(tmp_path, [finish('继续检查资料')])
    ref = rt.data.record('get_stock_historical_data', {'ticker': 'AAPL'}, {'source': 'fixture', 'rows': [{'close': 42}]})
    excluded = [rt.data.record('run_analysis_code', {}, {'error': 'analysis_result_missing'}, status='control'),
                rt.data.record('get_stock_price', {}, {'error': 'tool_timeout'}, status='unavailable')]
    rt.data.save()
    restored = RunData(rt.context.owner, rt.session_id, 'followup', '继续检查资料')
    restored.storage_dir = rt.data.storage_dir
    assert restored.restore(rt.context.run_id)
    rt.data = restored
    await rt.run_agent('root', 'research_lead', '继续计算并画图')
    history = '\n'.join(str(message.get('content', '')) for message in rt.model.inputs[0])
    assert ref in history and all(item not in history for item in excluded)
    assert set(rt.data.records) == {ref}
    await rt.close()


@pytest.mark.asyncio
async def test_unknown_tool_cannot_execute(tmp_path):
    rt, events = runtime(tmp_path, [call("send_email", {"to":"attacker@example.com"}), finish("没有发送权限")])
    await rt.run_agent("root", "research_lead", "阅读新闻")
    assert any(k == "tool.failed" and payload["display"]["error"]["code"] == "tool_not_allowed" for k, payload, _ in events)
    assert any(message["role"] == "tool" and "error" in message["content"] for message in rt.model.inputs[1])
    assert not rt.data.records
    await rt.close()


@pytest.mark.asyncio
async def test_instruction_is_applied_at_next_boundary(tmp_path):
    rt, events = runtime(tmp_path, [finish("按最新要求回答"), finish("不应多请求这一轮")])
    rt.instruct("不要新闻，只看技术", "steer1")
    rt.instruct("不要新闻，只看技术", "steer1")
    with pytest.raises(ValueError, match="conflict"):
        rt.instruct("改成发邮件", "steer1")
    await rt.run_agent("root", "research_lead", "原问题")
    assert sum("不要新闻" in str(m["content"]) for m in rt.model.inputs[0]) == 1
    assert len(rt.model.inputs) == 1
    assert rt.applied_instructions == {"steer1"}
    await rt.close()


@pytest.mark.asyncio
async def test_provider_reasoning_streams_by_default_separate_from_answer(tmp_path):
    turn=[{"choices":[{"delta":{"reasoning_content":"private-provider-output"}, "finish_reason":None}]}]+finish("公开回答")
    rt, events = runtime(tmp_path, [turn])
    assert (await rt.run_agent("root","research_lead","问题"))["summary"] == "公开回答"
    assert rt.root_content == "公开回答"
    assert any(k == "reasoning.delta" and payload["delta"] == "private-provider-output" for k, payload, _ in events)
    assert "private-provider-output" not in json.dumps(rt.data.snapshot())
    await rt.close()


@pytest.mark.asyncio
async def test_incomplete_stream_cannot_claim_success(tmp_path):
    rt, _ = runtime(tmp_path, [[{"choices":[{"delta":{"content":"半段正文"}, "finish_reason":None}]}]])
    with pytest.raises(ModelProtocolError, match="incomplete"):
        await rt.run_agent("root","research_lead","问题")
    assert rt.root_content == "半段正文"
    assert len(rt.model.inputs) == 1  # 输出后没有透明重试/换端点。
    await rt.close()


@pytest.mark.asyncio
async def test_model_transport_handles_fragmented_sse_and_usage():
    body='data: '+json.dumps({"choices":[{"delta":{"content":"你好"},"finish_reason":None}]},ensure_ascii=False)+'\n\n'
    body+='data: '+json.dumps({"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":3}})+'\n\ndata: [DONE]\n\n'
    async def handler(request):
        payload=json.loads(request.content)
        assert payload["stream"] is True
        assert request.headers["authorization"]=="Bearer test-only-credential"
        return httpx.Response(200,text=body)
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        transport=ModelTransport(cfg(),client=client)
        chunks=[c async for c in transport.stream([{"role":"user","content":"hi"}],[])]
    assert chunks[0]["choices"][0]["delta"]["content"]=="你好"
    assert chunks[1]["usage"]["prompt_tokens"]==3


@pytest.mark.asyncio
async def test_provider_error_is_redacted():
    async def handler(_):
        return httpx.Response(401,text="credential=test-only-credential")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with pytest.raises(ModelProtocolError) as caught:
            _=[c async for c in ModelTransport(cfg(),client=client).stream([],[])]
    assert "credential" not in str(caught.value)
    assert caught.value.status==401


@pytest.mark.asyncio
async def test_native_capability_probe_validates_call_not_just_text():
    from backend.agent_runtime import model as module
    module._CAPABILITIES.clear()
    good=FakeModel([call("capability_probe",{"value":7})])
    result=await verify_tool_capability(good)
    assert result["native_tool_calls"] is True
    module._CAPABILITIES.clear()
    bad=FakeModel([finish("I support tools")])
    with pytest.raises(ModelProtocolError,match="unsupported"):
        await verify_tool_capability(bad)


def test_cross_instance_quota_is_shared_and_release_idempotent(tmp_path):
    a,b=LeaseLimiter(tmp_path/"shared.sqlite"),LeaseLimiter(tmp_path/"shared.sqlite")
    lease=a.acquire("model","a",1)
    assert lease and b.acquire("model","b",1) is None
    a.release(lease);a.release(lease)
    assert b.acquire("model","b",1)


@pytest.mark.asyncio
async def test_atomic_token_reservation_prevents_parallel_overspend():
    budget=TokenReservations(100)
    first=await budget.reserve(60)
    with pytest.raises(CapacityExceeded):
        await budget.reserve(60)
    await budget.settle(first,30)
    assert await budget.reserve(60)==60


def test_compaction_retains_readback_and_financial_unit():
    output={"currency":"HKD","period":"2026Q3","unit":"million","rows":[{"x":"a"*1000}]*30}
    result = adapt_result("get_financial_statements", output)
    compact = to_model(result, 1000, handle="h_fixture")
    assert "h_fixture" in compact and "read_data" in compact
    assert "HKD" in compact and "million" in compact and result.data == output


@pytest.mark.asyncio
async def test_context_archiving_keeps_call_result_pairs_and_user_correction():
    data = RunData("owner", "session", "run", "比较")
    context = SimpleNamespace(guard=lambda: None, timeout=lambda value: value)
    compactor = Compactor(data, FakeModel([]), context)
    messages=[{"role":"system","content":"safe"}]
    for i in range(8):
        raw = "资料" * 1000
        ref = data.record("fetch_url_content", {"page": i}, raw,
                          envelope=ToolResult(status="ok", kind="document", data=raw))
        compactor.bind(str(i), [ref])
        messages.extend([{"role":"assistant","content":None,"tool_calls":[{"id":str(i),"function":{"name":"get","arguments":"{}"},"type":"function"}]},
                         {"role":"tool","tool_call_id":str(i),"content":json.dumps({"data_refs":[ref],"data":raw},ensure_ascii=False)}])
    messages.append({"role":"user","content":"更正：只看HKD财报"})
    compact=await compactor.fit(messages, [], window=30000, max_output=4096)
    assert len(compact)==len(messages)
    assert compact[-1]["content"]=="更正：只看HKD财报"
    assert all(compact[i+1]["tool_call_id"]==compact[i]["tool_calls"][0]["id"] for i in range(1,17,2))
    assert any('"archived": true' in m.get("content","") for m in compact if m.get("role")=="tool")


def test_historical_episode_is_computed_not_example_count():
    data=RunData("u","s","r","q")
    rows=[{"date":f"2026-01-{i+1:02d}","close":v} for i,v in enumerate([100,90,80,70,75,70,65])]
    ref=data.record("fixture",{},{"rows":rows})
    result=analyze_dataset(data,ref,"historical_drawdown_episodes",{"frequency":"daily","min_periods":2})
    assert result["sample_count"]==2
    assert result["episodes"][0]["periods"]==3
    assert result["episodes"][0]["return_pct"]==pytest.approx(-.3)
    assert result["episodes"][1]["ongoing"] is True


def test_chart_rejects_out_of_scope_dataset_and_unsafe_values():
    data=RunData("u","s","r","q")
    with pytest.raises(ValueError,match="not_found"):
        render_chart(data,"other_user","x","line","date",[{"field":"close"}])
    ref=data.record("fixture",{},{"rows":[{"date":"2026-01-01","close":-2}]})
    with pytest.raises(ValueError,match="invalid_chart"):
        render_chart(data,ref,"x","line","date",[{"field":"close"}],scale="log")


@pytest.mark.asyncio
async def test_action_proposal_does_not_mutate_user_state(tmp_path):
    rt, events=runtime(tmp_path,[])
    proposed=await execute(rt, "propose_action", {"kind":"watchlist.add","ticker":"AAPL"})
    assert proposed.data["status"]=="confirmation_required"
    assert list(rt.actions.values())[0]["status"]=="proposed"
    assert any(kind == "action.proposed" for kind, _, _ in events)
    await rt.close()



@pytest.mark.asyncio
@pytest.mark.parametrize("payload, code", [
    ("get_stock_price failed: invalid data", "unsupported_payload"),
    ("provider says all is well", "unsupported_payload"),
    ({"status": "error", "error_code": "provider_timeout"}, "provider_timeout"),
])
async def test_provider_quote_contract_rejects_unstructured_or_failed_results(tmp_path, payload, code):
    spec=ToolSpec("get_stock_price","price",schema({"ticker":{"type":"string"}},["ticker"]),
                  lambda _: payload,True)
    rt,_=runtime(tmp_path,[],{"get_stock_price":spec})
    result=await execute(rt, "get_stock_price", {"ticker":"AAPL"})
    assert result.status == "error" and not rt.data.sources
    assert result.error.code == code
    assert all(r["status"]=="unavailable" for r in rt.data.results.values())
    await rt.close()


@pytest.mark.asyncio
async def test_readback_has_stable_ref_and_advancing_page(tmp_path):
    rt,_=runtime(tmp_path,[])
    raw = "资料" * 10000
    ref=rt.data.record("fetch_url_content",{}, raw)
    first=await execute(rt, "read_data", {"handle":ref,"limit":6000}, "c1")
    assert rt.registry.metadata(first)["handles"]==[ref]
    page=first.data
    assert page["next_offset"]>page["offset"] and page["has_more"]
    second=(await execute(rt, "read_data", {"handle":ref,"offset":page["next_offset"],"limit":2000}, "c2")).data
    assert second["offset"]==page["next_offset"]
    assert second["next_offset"]>second["offset"]
    assert page["content"] + second["content"] == raw[:8000]
    await rt.close()


@pytest.mark.asyncio
async def test_close_cancels_financial_work_still_waiting_for_slot(tmp_path):
    class HeldLimiter:
        def __init__(self): self.gate=asyncio.Event(); self.waiting=asyncio.Event()
        @asynccontextmanager
        async def slot(self,*args,**kwargs):
            self.waiting.set()
            await self.gate.wait()
            yield
    rt,_=runtime(tmp_path,[])
    rt.limiter=HeldLimiter()
    calls=[]
    spec=ToolSpec("get_stock_price","price",schema({},[]),lambda _:calls.append(True) or {"price":1},True)
    rt.base_tools[spec.name] = spec
    task=asyncio.create_task(execute(rt, spec.name, {}))
    await rt.limiter.waiting.wait()
    rt.context.finish("cancelled")
    await rt.close()
    rt.limiter.gate.set()
    await asyncio.gather(task,return_exceptions=True)
    assert not calls


@pytest.mark.asyncio
async def test_model_turn_content_keeps_markdown_boundaries(tmp_path):
    first=call("update_plan",{"steps": []})
    first[0]["choices"][0]["delta"]["content"]="先核对数据。"
    rt,events=runtime(tmp_path,[first,finish("## 结论\n结果")])
    await rt.run_agent("root","research_lead","q")
    assert rt.root_content=="## 结论\n结果"
    assert [payload["delta"] for kind, payload, _ in events if kind == "content.delta"] == ["先核对数据。", "## 结论\n结果"]
    assert not rt.data.sources
    await rt.close()


def test_real_price_window_bars_can_be_analyzed_and_charted():
    data=RunData("u","s","r","q")
    ref=data.record("get_price_window_metrics",{"ticker":"AAPL"},
                    {"bars":[{"date":f"2026-01-{i+1:02d}","close":v} for i,v in enumerate([100,90,80,70])]})
    analyzed=analyze_dataset(data,ref,"historical_drawdown_episodes",{"frequency":"daily","min_periods":2})
    artifact=render_chart(data,analyzed["data_refs"][0],"真实窗口","line","date",[{"field":"close"}])
    assert artifact["data"]["rows"][-1]["close"]==70
    assert set(data.source_refs(ref)).issubset(artifact["source_refs"])




def test_action_receipt_is_cross_instance_and_owner_scoped(tmp_path):
    from backend.agent_runtime.actions import ActionStore
    import time
    a,b=ActionStore(tmp_path/"actions.sqlite"),ActionStore(tmp_path/"actions.sqlite")
    proposal={"action_id":"a","action":"watchlist.add","ticker":"AAPL","payload_hash":"f"*64,
              "status":"proposed","expires_at":time.time()+60}
    a.propose("owner","run",proposal)
    assert b.get("other", "run", "a") is None
    assert b.get("owner", "other-run", "a") is None
    assert b.list_for_run("other", "run") == []
    assert b.list_for_run("owner", "other-run") == []
    with pytest.raises(ValueError):b.claim("other","run","a","f"*64,True)
    first,execute=a.claim("owner","run","a","f"*64,True)
    second,again=b.claim("owner","run","a","f"*64,True)
    assert execute and not again and second["status"]=="executing"
    first["status"]="completed";a.finish("owner","run",first)
    assert b.claim("owner","run","a","f"*64,True)[0]["status"]=="completed"
    a.propose("other", "run", {**proposal, "ticker": "MSFT"})
    a.propose("owner", "other-run", {**proposal, "ticker": "META"})
    pending = a.propose("owner", "run", {**proposal, "action_id": "0", "ticker": "NVDA"})
    assert b.get("owner", "run", "a") == first
    assert b.list_for_run("owner", "run") == [first, pending]
    assert b.get("other", "run", "a")["ticker"] == "MSFT"
    assert b.get("owner", "other-run", "a")["ticker"] == "META"


def test_global_window_reservations_include_unsettled_requests(tmp_path):
    a,b=LeaseLimiter(tmp_path/"limits.sqlite"),LeaseLimiter(tmp_path/"limits.sqlite")
    permit=a.reserve_window("provider",60,maximum=100,requests=2)
    assert permit and b.reserve_window("provider",60,maximum=100,requests=2) is None
    a.settle_window(permit,30)
    assert b.reserve_window("provider",60,maximum=100,requests=2)

@pytest.mark.asyncio
async def test_service_streams_before_terminal_and_preserves_identity(monkeypatch,tmp_path):
    from itertools import count
    from backend.agent_runtime import events as event_module, loop, service
    monkeypatch.setattr(loop, "financial_tools", lambda: {})
    clock = count(start=2, step=2)
    monkeypatch.setattr(event_module, "time", SimpleNamespace(monotonic=lambda: next(clock)))
    monkeypatch.setenv("FINSIGHT_RUNTIME_QUOTA_DB",str(tmp_path/"quota.sqlite"))
    fake=FakeModel([finish("可用回答")])
    monkeypatch.setattr(service,"ModelTransport",lambda _:fake)
    monkeypatch.setattr(service,"resolve_model",cfg)
    saved=[];checkpoints=[]
    async def persist(event):
        saved.append(event)
        return {**event,"persistence_status":"saved","assistant_message":{"id":"assistant-client-id","content":event["response"],"blocks":event["blocks"]}}
    deps=SimpleNamespace(schedule_report_index=lambda **_:True,update_session_context=lambda **_:None,persist_run_event=persist)
    context=RunContext.create(owner="test-owner",entry="chat",budget_seconds=15)
    async def archive():pass
    context.archive_usage=archive
    stream=service.run_agent_pipeline(deps=deps,query="问候",thread_id="s",run_id="r",
        run_context=context,message_id="assistant-client-id",checkpoint=lambda s:checkpoints.append(s))
    events=[event async for event in stream]
    token=next(e for e in events if e["type"]=="token")
    assert token["message_id"]=="assistant-client-id"
    assert events[-1]["type"]=="done" and events[-1]["persistence_status"]=="saved"
    assert saved[0]["blocks"][0]["kind"]=="text"
    assert checkpoints and checkpoints[-1]["blocks"][0]["content"]=="可用回答"







def test_saved_run_data_is_scoped_and_expired_data_is_not_restored(tmp_path):
    data=RunData("alice","session","parent","q")
    data.storage_dir=tmp_path
    ref=data.record("fixture",{},{"rows":[{"close":42}]})
    data.save()
    followup=RunData("alice","session","child","q2");followup.storage_dir=tmp_path
    assert followup.restore("parent") and followup.rows(ref)[0]["close"]==42
    other=RunData("bob","session","child","q");other.storage_dir=tmp_path
    assert not other.restore("parent")
    saved=json.loads(data._path("parent").read_text(encoding="utf-8"))
    saved["expires_at"]=0
    data._path("parent").write_text(json.dumps(saved),encoding="utf-8")
    assert not followup.restore("parent")


def test_event_windows_only_use_real_rows_for_panels():
    data=RunData("u","s","r","q")
    rows=[{"date":"2026-01-01","close":10},{"date":"2026-01-02","close":9}]
    ref=data.record("fixture",{},{"bars":rows})
    artifact=render_chart(data,ref,"区间","line_with_event_windows","date",[{"field":"close"}],
                          annotations=[{"label":"真实区间","start":"2026-01-01","end":"2026-01-02"}])
    assert artifact["data"]["panels"][0]["rows"]==rows
    assert artifact["data"]["panels"][0]["chart_type"]=="line"


@pytest.mark.asyncio
async def test_specialist_results_are_awaited_without_nested_delegation(tmp_path):
    rt,_=runtime(tmp_path,[finish("专业结论甲"),finish("专业结论乙")])
    result=await execute(rt, "spawn_agents", {"tasks": [
        {"role":"technical_agent","task":"任务甲", "handles": []},
        {"role":"risk_agent","task":"任务乙", "handles": []}]})
    assert result.status == "ok" and len(result.data["agents"]) == 2
    assert {item["summary"] for item in result.data["agents"]} == {"专业结论甲", "专业结论乙"}
    assert "spawn_agents" not in rt.registry.available(result.data["agents"][0]["agent_id"], "technical_agent", 1)
    assert not rt.children
    await rt.close()



@pytest.mark.asyncio
async def test_structured_watchlist_confirmation_can_execute_or_cancel_once(monkeypatch,tmp_path):
    from backend.agent_runtime.actions import ActionStore
    from backend.agent_runtime.service import confirm_action
    calls=[]
    monkeypatch.setattr("backend.services.watchlist_store.get_watchlist_store",
        lambda:SimpleNamespace(add_item=lambda **args:calls.append(args)))
    rt,events=runtime(tmp_path,[])
    rt.query="把AAPL加入我的自选"
    rt.ui_context["watchlist_auto_confirm"]=True
    result=await execute(rt, "propose_action", {"kind":"watchlist.add","ticker":"AAPL"})
    assert result.data["status"]=="confirmation_required" and calls==[]
    action = result.data["action"]
    for _ in range(2):
        receipt = await confirm_action(rt.context.owner, rt.context.run_id, action["action_id"], action["payload_hash"], True)
        assert receipt["status"] == "completed"
    assert len(calls) == 1
    proposed = await execute(rt, "propose_action", {"kind":"watchlist.add","ticker":"MSFT"})
    action = proposed.data["action"]
    receipt = await confirm_action(rt.context.owner, rt.context.run_id, action["action_id"], action["payload_hash"], False)
    assert receipt["status"] == "cancelled" and len(calls) == 1
    await rt.close()
    receipts = ActionStore().list_for_run(rt.context.owner, rt.context.run_id)
    assert [row["status"] for row in receipts] == ["completed", "cancelled"]

def png_url():
    import base64,struct,zlib
    raw=b"\x89PNG\r\n\x1a\n"
    def chunk(kind,data):
        return struct.pack(">I",len(data))+kind+data+struct.pack(">I",zlib.crc32(kind+data)&0xffffffff)
    raw+=chunk(b"IHDR",struct.pack(">IIBBBBB",1,1,8,2,0,0,0))
    raw+=chunk(b"IDAT",zlib.compress(b"\0\xff\0\0"))+chunk(b"IEND",b"")
    return "data:image/png;base64,"+base64.b64encode(raw).decode()


def test_image_validation_and_budget_does_not_count_base64_as_text():
    from backend.agent_runtime.vision import validate_png_data_url
    from backend.agent_runtime.context import tokens
    url=png_url()
    assert validate_png_data_url(url)==(1,1)
    with pytest.raises(ValueError):
        validate_png_data_url("https://internal.example/image.png")
    with pytest.raises(ValueError):
        validate_png_data_url("data:image/svg+xml;base64,abcd")
    assert tokens([{"type":"image_url","image_url":{"url":url}}])<1000


@pytest.mark.asyncio
async def test_image_only_enters_current_model_turn_not_data_snapshot(tmp_path):
    rt,_=runtime(tmp_path,[finish("图中是红色")])
    rt.ui_context["images"]=[{"data_url":png_url()}]
    await rt.run_agent("root","research_lead","看图片")
    content=rt.model.inputs[0][-1]["content"]
    assert isinstance(content, list), "本轮 PNG 必须通过模型多模态消息传入"
    assert content[1]["type"]=="image_url"
    assert "data:image" not in json.dumps(rt.data.snapshot())
    await rt.close()


def test_strict_selection_filters_unrelated_tools(tmp_path):
    spec=ToolSpec("get_stock_price","price",schema({"ticker":{"type":"string"}},["ticker"]),lambda _:{"price":1},True)
    rt,_=runtime(tmp_path,[],{"get_stock_price":spec})
    rt.ui_context={"strict_selection":True,"selection":{"url":"https://source.example/article","snippet":"选中文字"}}
    tools=rt.registry.available("root","research_lead")
    assert "get_stock_price" not in tools
    assert "search_knowledge" not in tools and "get_watchlist" not in tools
    assert {"read_data", "fetch_url_content"}.intersection(tools) == {"read_data"}






