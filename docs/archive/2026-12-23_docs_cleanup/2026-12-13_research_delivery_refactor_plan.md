# FinSight 研究交付与运行时重构执行计划（最终可执行版）

- **日期**：2026-12-13（交叉审核收敛修订版）
- **状态**：已定稿，直接进入实施与上线
- **实施分支**：`fix/research-completeness-20261004`（上线验收后合入 `main` 并统一线上、本地与主分支）
- **配套规格**：`docs/design/2026-12-13_research_delivery_refactor_spec.md`

---

## 一、目标与裁剪边界

本次重构只解决线上真实可感知的数据可靠性、研究体验与高性价比性能问题，**严禁新增数据库 schema 迁移，严禁无收益的内部结构推翻重构**。

### 明确砍掉的过度设计与低性价比项
1. **砍掉原阶段 0 双克隆目录 + pgvector 导出 + 30 轮合成微基准表格**：直接以当前 git SHA 与真实 PostgreSQL / 线上部署为基线，不做无意义的目录复制和表格仪式。
2. **砍掉原 5A 内部投影重构**：不动 `RunData.steps` / `RunData.results` / `budget_override` / `trace_raw_enabled` / `quality` 重命名；只删明确泄漏或无效的死代码（`_ACTIONS`、`watchlist_auto_confirm`、不再转发的无用 `schedule_report_index`）。
3. **砍掉原 5B/5C 60 题付费盲评 + 12 组 Sol 盲审 + 48 项手工矩阵作为发布阻断**：改为“确定性单元与契约测试 + 真实 PostgreSQL 事务/故障注入测试 + 前端单测/lint/build + 线上真实账号端到端验收”。
4. **砍掉所有数据库迁移与旧 `reports` 历史数据回填**：零 schema 变更；如实记录 SQL 租户过滤边界，不虚构不存在的 RLS。

---

## 二、分批执行路线（Batch 1 -> Batch 5）

### Batch 1：原子报告交付与完整回放（合并不再拆分 1A/1B）
- **目标**：一次交付在单 PostgreSQL 事务内原子写入 `research_runs` + `conversation_messages` + `reports` + `report_citations`；彻底消除跨租户 `report_id` 冲突、回滚滞留 `running` 90 秒、并发删会话造孤儿报告、租约过期白烧 token 丢答案、以及原生报告回放空白/缺图/缺修订记录的问题。
- **核心改动**：
  - `backend/agent_runtime/finalize.py`：质量门槛强制要求非空正文、零未知引用、至少 1 条有效引用、核查 `completed + pass`、零 findings、**非空 `coverage` 且全部 `met == True`**、`stopped == "completed"`；`build_report` 生成租户隔离确定性 `report_id = rpt_<sha256(owner:run_id)[:24]>`，补齐 `generated_at`、`synthesis_report`、摘要 `summary`、`meta.run_id`、`meta.reviews`、`meta.report_revision`、`meta.artifacts`；`update_session_context` 延后到 `persist_event` 确认后且异常隔离。
  - `backend/services/report_index.py`：抽出 `upsert_report_on_connection` 与 `delete_session_on_connection`，统一用 `jsonb_text` 清洗 NUL 字节。
  - `backend/services/research_run_store.py`：`_finish_locked` 在同一事务内写入 `assistant_message`（含 `reviews` / `report_revision`）并调用 `upsert_report_on_connection`，失败整体回滚；新增 `expire_lease(run_id, user_id)` 供回滚后立即收敛租约，消除 90 秒假 `running`。
  - `backend/services/conversation_store.py`：`delete()` 在单事务内先锁线程，再删 `report_citations` 与 `reports`，最后删线程，彻底堵死孤儿报告竞态。
  - `backend/api/execution_router.py` & `backend/api/app_factory.py`：修复终态重复落库判断（补 `"unconfirmed"`）；心跳检测到租约失效时立即 `run_context.cancel()` 中止 worker；回滚失败时调用 `expire_lease`；停止在 `/api/execute` 链路挂载异步 `schedule_report_index`。
  - `backend/api/report_router.py`：公开分享 `_public_shared_report` 保持严格白名单，剥离 `reviews`/`report_revision`/`run_id`/`session_id`，安全放行脱敏后的公开图表/表格 `artifacts`。
  - `frontend/src/components/ReportCockpit.tsx` & `frontend/src/components/ReportView.tsx`：兼容 `synthesis_report` 与 `sections` 回放，无多代理观点时默认展开正文；在回放页渲染 `meta.artifacts` 图表/表格，私有视图展示核查/修订摘要与原版切换。

### Batch 2：核查与 Token 预算根因修复
- **目标**：消除主循环 token 预算耗尽直接报错崩溃、核查阶段被饿死、以及核查 prompt 被大数组撑爆超时的问题。
- **核心改动**：
  - `backend/agent_runtime/finalize.py`：`initial_answer` 对 `CapacityExceeded("run_token_budget_exhausted")` 与 `TimeoutError` 对称收尾，保留已生成内容。
  - `backend/agent_runtime/loop.py`：root agent 在计算工具轮次剩余预算时为 `review_delivery` 预留缓冲（`min(12000, max(4000, int(maximum * 0.12)))`）。
  - `backend/agent_runtime/verifier.py`：显式区分 `review_budget_exhausted` 与 `review_context_exceeded`，不吞入通用 `review_failed`；传给核查员的 `artifacts` 剔除原始大 `data` 数组，只保留元数据与引用句柄（核查员已具备 `read_data`）。

### Batch 3：上下文投影、追问自动恢复与严格选中过滤
- **目标**：修复 `/api/execute` 实际路径丢弃选中上下文，打通普通追问自动继承前序数据（带坏快照容错与分类型时效），统一 `strict_selection` 过滤。
- **核心改动**：
  - `backend/agent_runtime/loop.py` & `backend/api/session_context.py`：白名单放行 `source_view`、`source_tab`、`selected_metric`、`time_range`、`data_refs`，并保真 `0` / `False`。
  - `backend/services/research_run_store.py` & `backend/api/execution_router.py` & `backend/agent_runtime/service.py`：新增 `recent_run_ids`（覆盖 `completed/failed/interrupted/cancelled`），普通追问自动按序尝试恢复最近 5 次前序快照，且在首次有效加载后可安全链式继承。
  - `backend/agent_runtime/data.py`：`restore()` 捕获 IO/JSON/结构异常并返回 `False`，杜绝单份坏快照拖垮整条会话；`record()` 按 `kind` 区分 TTL（`quote` 15 分钟、`news` 30 分钟、其余 12 小时），过期条目在 `restore()` 时自动剔除。
  - `backend/agent_runtime/registry.py`：`strict_selection` 在 `context_index`、`_read_data`、`_run_python`、`_artifact` 统一按结构化 URL/文档 ID 过滤可见句柄（零正则/关键词猜测）。

### Batch 4：高性价比只读性能优化
- **目标**：消除只读分页反复写盘和并发乱序覆盖；消除会话列表全量搬运大 JSONB。
- **核心改动**：
  - `backend/agent_runtime/data.py` & `backend/agent_runtime/registry.py`：为 `RunData` 引入 `_save_lock` 与 `_mutation_version` / `_saved_version` 脏状态机；仅在数据实际变化或上次保存失败时写盘，`save()` 串行化防止 `asyncio.gather` 并行工具旧快照覆盖新快照。
  - `backend/services/conversation_store.py`、`backend/api/conversation_router.py`、`backend/api/app_factory.py`：新增 SQL 投影 `list_summaries()`，只查询列表所需元数据及剔除 `welcome` 后的可见消息计数与末条状态，按 `updated_at DESC, session_id DESC` 稳定排序。

### Batch 5：自选股确认收口与清理
- **目标**：隐藏无效的自动确认开关，清理进程内死对象 `_ACTIONS`，补齐收据回读能力。
- **核心改动**：
  - `frontend/src/components/SettingsModal.tsx` & `frontend/src/hooks/useChatStream.ts`：隐藏失效的 `watchlistAutoConfirm` 选项，停止向后端发送 `watchlist_auto_confirm`（保留旧 `localStorage` 兼容读取）。
  - `backend/agent_runtime/service.py` & `backend/agent_runtime/actions.py`：删除无用的 `_ACTIONS` 字典；为 `ActionStore` 增加 `list_for_run(owner, run_id)` 与 `get(owner, run_id, action_id)` 查询能力并同步更新受影响单测。

---

## 三、验证、发布与收尾清单

1. **本地完整验证**：
   - 后端相关单元测试全部通过。
   - 本地隔离 PostgreSQL 16 (`127.0.0.1:15435`) 实测：原子事务 5 点故障注入、跨租户同 `run_id` 无冲突、事务回滚立即收敛、原子删会话无孤儿报告、`list_summaries` 准确度与稳定排序。
   - 前端 `npm run test:unit`、`npm run lint`、`npm run build` 全部通过；如 OpenAPI 有变化则同步快照与类型。
2. **生产发布上线（`175.178.159.112`）**：
   - 本地构建生产前端 `dist/` 与 `/app-version.json`（匹配最新 git SHA）。
   - 发布新不可变目录 `/home/ubuntu/finsight-releases/delivery-refactor-20261213-<sha>`，在服务器低内存安全模式下构建薄层镜像，切换 `-p finsight` Compose（不触碰其他无关容器）。
   - 线上验收：`/readyz`、`/app-version.json`、真实登录流（发起研究/报告 -> 原子落库 -> `/api/reports/index` -> `/api/reports/replay/{report_id}` -> 分享与撤销 -> 会话列表摘要 -> 追问上下文 -> 清理验收测试数据）。
3. **仓库与文档统一收尾**：
   - 将已验证的提交合并/快进到 `main` 并推送 `origin/main`，保证线上代码 == `main` == `E:\FinSight` 主工作区。
   - 优雅停止本地 WSL 临时测试 PostgreSQL 容器后，清理多余工作树（`research-completeness`、`prediction-release`）与临时测试垃圾。
   - 同步更新 `docs/01_ARCHITECTURE.md`、`docs/AGENTS_GUIDE.md`、`docs/execution-event-contract.md`、`docs/11_PRODUCTION_RUNBOOK.md`、`docs/DOCS_INDEX.md` 及核心 Mermaid 架构图。