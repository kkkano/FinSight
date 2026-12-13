# FinSight 研究交付与运行时重构实施规格（最终可执行版）

- **日期**：2026-12-13（交叉审核定稿）
- **约束红线**：
  1. **零数据库 schema 迁移**：不新增 Alembic 版本，不改现有表结构。
  2. **如实声明安全边界**：当前仅 `research_runs` 与 `conversation_messages` 启用了 PostgreSQL RLS；`conversation_threads`、`reports`、`report_citations` 通过严格应用层 `WHERE user_id = :user_id` 隔离，不虚构未开启的 RLS。
  3. **禁止自然语言正则/关键词猜意图**：`strict_selection` 与所有上下文投影严格基于结构化字段。

---

## 一、Batch 1：原子报告交付、租约收敛与完整回放

### 1.1 质量门槛与报告装配（`backend/agent_runtime/finalize.py`）
1. **发布门槛（`evaluate_report_quality` / `report_quality`）**：
   - 仅当存在 `runtime.report_title` 时进入报告质量门槛检查；
   - 必须同时满足：
     - `response.strip()` 非空；
     - `cited["unknown"]` 为空；
     - 至少存在 1 条有效引用（`cited["resolved"]` 非空，或 `runtime.data.artifacts` 中存在有效 `source_refs`），否则追加 reason `missing_citations`；
     - `review.get("status") == "completed"` 且 `review.get("verdict") == "pass"`；
     - `review.get("findings")` 为空；
     - `review.get("coverage")` 为**非空列表**且所有项 `item.get("met") is True`，为空时追加 `missing_coverage`；
     - `result.get("stopped") == "completed"`。
2. **跨租户安全 `report_id` 与完整负载（`build_report`）**：
   - `report_id = f"rpt_{hashlib.sha256(f'{runtime.context.owner}:{runtime.context.run_id}'.encode('utf-8')).hexdigest()[:24]}"`；
   - 保证同一 `(owner, run_id)` 幂等，且不同用户复用相同 `run_id` 时永不触发 `reports.report_id` 全局主键冲突；
   - 必填字段：
     - `report_id`、`title`、`ticker`、`generated_at`（ISO-8601 UTC）、`synthesis_report`（完整 `response` 正文）、`summary`（去 Markdown 标题后的首段精简摘要，<= 240 字符）、`sections`、`citations`、`quality`；
     - `meta` 中包含：`run_id`、`session_id`、`reviews`（`deepcopy(runtime.reviews)`）、`report_revision`（`deepcopy(runtime.report_revision)`）、`artifacts`（`deepcopy(runtime.data.artifacts)`）。
3. **落库顺序与内存缓存隔离**：
   - `completed_event` 中不再在 `persist_event` 之前调用 `deps.schedule_report_index`；
   - `deps.update_session_context` 必须移至 `persist_event` 返回且 `persistence_status in {"saved", "ephemeral"}` 之后执行，并用 `try/except Exception` 保护，仅记录 warning，绝不覆盖已确认的持久化结果。

### 1.2 单事务原子提交与删除（`report_index.py` / `research_run_store.py` / `conversation_store.py`）
1. **`backend/services/report_index.py`**：
   - 抽出 `upsert_report_on_connection(conn, *, session_id, report, trace_digest=None, include_blocked=False, user_id=None) -> dict[str, Any]` 与 `delete_session_on_connection(conn, *, session_id, user_id=None) -> dict[str, int]`；
   - 所有 JSONB 列写入统一使用 `jsonb_text(...)` 去除 NUL 字节；
   - `upsert_report` / `delete_session` 复用上述 connection 级函数；
   - 若写入非 `publishable` 报告且 `include_blocked=False`，返回 `{"indexed": False, "skipped": True, "reason": "not_publishable"}`。
2. **`backend/services/research_run_store.py`**：
   - `_finish_locked(conn, owner, row, current, event)`：
     - 在写入 `assistant_message` 时一并保留 `reviews`、`report_revision` 与既有 `review_revision`；
     - 若终态为 `completed` 且 `payload.get("publishable") is True` 且 `isinstance(payload.get("report"), dict)`：
       - 校验 `report.get("meta", {}).get("run_id") in (None, row["run_id"])` 且会话一致；
       - 在**同一数据库事务 `conn`** 内调用 `upsert_report_on_connection(...)`；
       - 若返回非 `indexed=True`，抛出 `ReportIndexStoreUnavailable("report_index_not_committed")` 触发整笔事务原子回滚（`research_runs`、`conversation_messages`、`reports`、`report_citations` 全部不提交）；
       - 成功时在 `payload` 写入 `report_index = {"indexed": True, "report_id": ...}`。
   - 新增 `expire_lease(run_id: str, *, user_id: str) -> bool`：
     - 仅在 `status = 'running' AND worker_id = :worker_id` 条件下将 `lease_expires_at = NOW()`；
     - 在 `execution_router.py:_persist_callback` 遇到终态事务异常回滚时调用，使客户端后续查询/重连立即收敛为 `interrupted`，避免 90 秒假 `running`。
3. **`backend/services/conversation_store.py`**：
   - `PostgresConversationStore.delete(session_id, user_id)` 在单个事务内：先 `_configure_owner`，再 `_locked_thread(conn, owner, sid, create=False)` 锁住线程，接着若 `reports` 表存在则调用 `delete_session_on_connection(conn, session_id=sid, user_id=owner)`，最后删除 `conversation_threads`（级联清理消息与运行记录）。

### 1.3 执行路由与流控修复（`execution_router.py` / `app_factory.py` / `report_router.py`）
1. **`execution_router.py`**：
   - 修复双次落库判断：`if payload.get("persistence_status") not in {"saved", "failed", "ephemeral", "unconfirmed"}:`；
   - `_buffered_sse_response` 接收 `run_context`：后台心跳 `heartbeat()` 返回 `False`（租约被抢占或过期）时立即调用 `run_context.cancel()` 中止 worker；
   - `_persist_callback` 发生数据库/索引异常回滚时，调用 `store.expire_lease(run_id, user_id=user_id)` 后返回 `persistence_status="unconfirmed"`。
2. **`app_factory.py`**：
   - 不再向 `execution_router` / `AgentRuntimeService` 注入异步 `schedule_report_index`，报告归档唯一真源为 `_finish_locked` 原子事务。
3. **`report_router.py`**：
   - `_public_shared_report` 保持严格白名单：不暴露 `meta.reviews`、`meta.report_revision`、`meta.run_id`、`session_id`；允许透出经过字段白名单清洗的公开图表/表格 `artifacts`（仅含 `artifact_id`、`kind`、`title`、`spec`、`data`、`source_refs`、`limitations`）。

### 1.4 前端回放补齐（`ReportCockpit.tsx` / `ReportView.tsx`）
1. **`ReportCockpit.tsx`**：
   - `synthesis` 优先取 `report.synthesis_report`，为空时降级拼接 `report.sections[].contents[].content`；
   - 当 `viewpoints.length === 0`（原生 `agent_runtime` 报告）时默认 `synthExpanded = true`，打开即见正文。
2. **`ReportView.tsx`**：
   - 读取 `report.meta?.artifacts`（或兼容 `report.artifacts`）中的 `chart`/`table` 项并用 `ResearchArtifactView` 渲染；
   - 非公开只读模式（`!readOnly`）下，若存在 `meta.report_revision` 或 `meta.reviews`，展示紧凑的核查/修订状态条并允许展开查看初稿 `original`。

---

## 二、Batch 2：核查与 Token 预算根因修复

1. **`backend/agent_runtime/finalize.py`**：
   - `initial_answer` 捕获 `CapacityExceeded`（`str(exc) == "run_token_budget_exhausted"`），刷新已流式输出文本并返回 `{"stopped": "token_budget", "summary": runtime.root_content}`，避免主循环预算耗尽直接报错丢答。
2. **`backend/agent_runtime/loop.py`**：
   - 当 `spec.agent_id == "root"` 且存在 `budget` 时，计算工具轮次剩余预算时预留 `review_reserve = min(12000, max(4000, int(budget.maximum * 0.12)))`，避免主循环吃光全部 token 导致 `review_delivery` 必然失败。
3. **`backend/agent_runtime/verifier.py`**：
   - 显式捕获 `CapacityExceeded` -> `review_budget_exhausted`、`ContextBudgetExceeded` -> `review_context_exceeded`；
   - 组装给核查员的 `artifacts` 摘要时剥离原始 `data` 数组，只保留 `artifact_id`、`kind`、`title`、`dataset_refs`、`source_refs`、`spec`、`coverage`、`method`、`limitations`。

---

## 三、Batch 3：上下文投影、追问自动恢复与严格选中过滤

1. **真实 `/api/execute` 上下文白名单（`loop.py` / `session_context.py`）**：
   - `loop.py` 中 `ui` 允许字段扩展为：`active_symbol`、`view`、`source_view`、`source_tab`、`selection`、`selections`、`strict_selection`、`selected_metric`、`time_range`、`data_refs`；
   - 过滤空值时仅过滤 `None` 与空字符串/空集合，**严禁过滤 `0` 或 `False`**；
   - `session_context._build_ui_context` 同步支持 `selected_metric`、`time_range`、`data_refs`；不向模型暴露 `__user_id`。
2. **追问自动恢复（`research_run_store.py` / `execution_router.py` / `service.py`）**：
   - `research_run_store.py` 新增 `recent_run_ids(session_id, before_run_id, *, user_id, limit=5)`，按 `created_at DESC` 返回同一 `(user_id, session_id)` 下状态属于 `('completed', 'failed', 'interrupted', 'cancelled')` 的前序 `run_id` 列表；
   - 普通追问（未显式指定 `resume_from_run_id` 且非 `review_revision`）时，自动按序尝试 `runtime.data.restore(prev_id)`，首个恢复成功即停止并标记脏状态以便后续链式继承。
3. **快照容错与分类型时效（`data.py`）**：
   - `RunData.restore` 捕获 `(OSError, ValueError, KeyError, TypeError)` 并返回 `False`；
   - `RunData.record` 按 `kind` 设定默认 TTL：`quote` = 900s（15 分钟）、`news` = 1800s（30 分钟）、其余 = 43200s（12 小时）；`restore()` 加载后自动清除已过期条目，确保过期行情/新闻重新拉取。
4. **`strict_selection` 统一结构化过滤（`registry.py`）**：
   - 提取当前 `ui_context` 中结构化 `selection`/`selections` 的 `url` / `id` / `document_id` 集合；
   - 当 `strict_selection` 为真且存在有效选中项时，`context_index`、`_read_data`、`_run_python`、`_artifact` 仅暴露/允许读取与选中项结构化匹配的句柄或本轮新产生的计算/图表句柄。

---

## 四、Batch 4：只读性能优化

1. **`RunData` 脏状态与串行保存锁（`data.py` / `registry.py`）**：
   - `RunData` 新增 `_save_lock: Lock`、`_mutation_version: int = 0`、`_saved_version: int = 0` 与只读属性 `needs_save`；
   - `record()`、`add_source()`、`add_artifact()`、`restore()` 成功变更数据时递增 `_mutation_version`；
   - `save(force: bool = False)` 获取 `_save_lock`，在 `self._lock` 下抓取版本号与深拷贝快照；若 `not force and version == self._saved_version and path.is_file()` 直接跳过写盘；否则原子写临时文件并 `os.replace`，成功后更新 `_saved_version = version`；
   - `registry.py` 在工具调用后仅当 `runtime.data.needs_save` 时落盘。
2. **会话列表 SQL 摘要投影（`conversation_store.py` / `conversation_router.py` / `app_factory.py`）**：
   - `PostgresConversationStore.list_summaries(include_archived=False, user_id="public")` 用单条 SQL 投影出 `session_id`、`title`、`last_message_preview`、`created_at`、`updated_at`、`message_count`（剔除 `id='welcome'` 且仅统计 `role IN ('user','assistant')`）、末条可见助手消息的 `run_status` / `answer_status`，仅返回可见消息数 > 0 的会话，按 `updated_at DESC, session_id DESC` 排序；
   - `ConversationRouterDeps` 新增可选 `list_conversation_summaries`，生产装配优先使用 SQL 摘要投影，未提供时兼容回退到 `list_conversation_records`。

---

## 五、Batch 5：自选股确认收口与死代码清理

1. **`SettingsModal.tsx` & `useChatStream.ts`**：
   - 界面隐藏无效的 `watchlistAutoConfirm` 复选框；请求载荷不再发送 `watchlist_auto_confirm`；保留对历史 `localStorage` 配置的静默容错解析。
2. **`service.py` & `actions.py`**：
   - 删除 `service.py` 中只写不读的 `_ACTIONS` 字典与无用导入；
   - `ActionStore` 新增 `list_for_run(owner: str, run_id: str)` 与 `get(owner: str, run_id: str, action_id: str)`，支持按租户和运行回读持久化动作收据；
   - 同步更新相关前端与后端单测断言。