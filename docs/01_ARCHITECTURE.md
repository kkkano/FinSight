# FinSight 当前架构

文档校准：2026-12-26。本文描述原生研究请求从 SSE 到交付存储、图文与安全 SVG 混排以及看板并发取数的调用路径。质量对照与实际部署状态见[运行手册](11_PRODUCTION_RUNBOOK.md)。

## 1. 产品与入口

[路由入口](../frontend/src/App.tsx)先等待身份恢复。已登录用户从 `/` 进入 `/chat`，访客从 `/welcome` 直接看 `/dashboard/GOOGL`。主导航提供新对话、搜索、自选与行情。`/today` 兼容跳转 `/dashboard`，个股使用 `/dashboard/:symbol`。`/history` 承接全部研究和跟踪清单，`/track-record` 提供公开 US20 及个人旧链接，`/share/r/:token` 是只读分享。

`ChatWorkspace` 在空白页按需呈现最近会话和跟踪变化。自选与个股先展示有来源和时间的行情，选两股或选择具体指标后进入可编辑草稿。个人预测从回答与个股发起，核对任务独立运行。页面入口、更新频率与兼容参数见[前端说明](../frontend/README.md)。

### 检索、跟踪与续研

1. 全局搜索并行读取本人可见的会话正文、报告索引和预测历史，结果按消息、报告、预测 ID 回到原处。会话检索从 `conversation_threads` 读取当前快照，排除归档、删除和非用户可见消息。按时间、会话与消息序号排列，旧消息保留位置回退。
2. `conversation_store` 在会话行锁内合并权威消息，核对回答版本和状态后写入 `research_tracking`，在同一事务更新消息与快照。日线预测成功时写入对应 `prediction_ids`。这两类标注沿用已有 JSONB 字段。
3. `research_library` 按股票并行检查财报和报道。浏览器按问题合并已关联预测、已读与稍后项。来源异常通过 `unavailable` 单列。定时读取仅访问数据接口。
4. 主动发问才经 `POST /api/execute`。`context.research_ref` 在服务端解析为本人可见的 `research_basis`。原回答、报告或预测只提供资料，本轮工具重新查证当前事实。终态与原文通过引用关联。

## 2. 运行总览

```mermaid
flowchart LR
    WEB[React SPA / 终端工作台] --> API[FastAPI]
    API --> LIB[本人消息检索与跟踪] --> PG
    LIB --> SOURCES[披露与报道线索]
    LIB -->|原回答或报告| DRAFT[可编辑的续研草稿]
    USERPRED -->|按 ID 复盘| DRAFT
    DRAFT -->|用户发送| EXEC
    API --> EXEC[唯一 execute SSE 与 chart-range 入口]
    EXEC --> LOOP[原生研究循环 / TODO 规划]
    LOOP <--> MODEL[本轮用户模型]
    LOOP --> TURN[每轮预算与可执行工具]
    CATALOG[工具声明与角色权限] --> TURN
    TURN --> REG[工具执行与资料登记]
    REG --> SCOPE[选区与依赖检查]
    REG --> DATA[行情多源兜底 / 财报 / 官方日程 / 新闻]
    REG --> RAG[按需知识工具]
    REG --> ART[句柄 ECharts 图表 / 表格 / 白名单 SVG]
    REG --> SNAP[RunData 串行脏盘快照 / 分类型 TTL]
    REG -. compute profile .-> PY[隔离 Python 与 finsight]
    LOOP --> BLOCKS[穿插 Blocks 拆分与流式交付]
    BLOCKS --> MODE{正式报告或显式修订}
    MODE -->|是| REVIEW[只读核查 / 剥离大数组]
    MODE -->|普通聊天| DELIVERY
    REVIEW --> DELIVERY[结构质量与有界追加或版本修订]
    DELIVERY --> TX[单事务原子提交 4 表<br/>runs / messages / reports / citations]
    TX -->|成功| CTX[update_session_context 异常隔离]
    TX -->|回滚| EXP[expire_lease 立即收敛 interrupted]
    TX --> WEB
    TX --> PG[(PostgreSQL)]
    RAG --> PG
    RAG -. 可选语义 .-> EMBED[托管 API 或独立 local-ml]
    API --> USERPRED[用户 Prediction 与 Outcome]
    USERPRED --> PG
    API --> BENCH[固定 US20 公开基准]
    BENCH --> YAHOO[冻结 Yahoo 取数]
    BENCH --> LEDGER[(独立持久账本)]
```

`backend/api/execution_router.py` 只接入 `backend/agent_runtime/`。原先图、请求编译器及专项 Agent 编排不再是可选生产研究主链；退役源码位于 `tests/agent_eval/reference/`，由清单追踪并从镜像排除。27 个冻结预测依赖保留，不能把共享工具或冻结预测误当成已退役研究代码。

主要 Router 分工：

| Router | 责任 |
|---|---|
| system_router | livez、readyz、health、公开能力和 metrics |
| execution_router | Chat/Report、持久运行回放、取消、追加要求、操作确认、续研与核查修订 |
| market_router | quote/Kline/financials/news/Dashboard |
| conversation_router、watchlist_router、user_router | 已认证会话、正文检索、跟踪状态、变化来源、自选与个人资料 |
| report_router | 私有报告索引/回放及受限分享 |
| predictions_router | 用户异步 Prediction/Outcome |
| prediction_router | 固定 US20 公开账本只读视图 |
| model_router、skill_router | 模型目录/连接测试及实际 Markdown 技能目录 |
| monitor_router、auth_provider_router | 页面 lease/comments 与真实登录 provider 配置 |

### 请求到交付的数据流

```mermaid
sequenceDiagram
    participant UI as Chat 与结构化 handoff
    participant GATE as 身份及模型边界
    participant API as execution_router
    participant STORE as research_run_store
    participant RT as agent_runtime
    UI->>GATE: 认证请求及可选模型选择
    GATE->>API: 已验证 owner 与请求级模型
    API->>STORE: 按 owner 保存问题与运行身份
    STORE-->>API: 新运行或幂等已有运行
    API->>STORE: recent_run_ids 自动恢复前序未过期资料
    API->>RT: 原问题 上下文 图片 技能 预算
    Note over API,RT: 后台心跳监测租约失效即立即 run_context.cancel()
    RT-->>UI: 原文增量 工具状态 数据产物
    opt 正式报告或显式修订
        RT->>RT: 只读核查与有界修订
    end
    RT->>RT: 处理已受理的追加要求并关闭入口
    RT->>STORE: 单事务原子写 runs / messages / reports / citations
    alt 提交成功
        STORE-->>API: persistence_status=saved + report_index 回执
        API->>API: 确认落库后隔离更新 session_context
    else 事务回滚
        STORE-->>API: 回滚并调用 expire_lease 立即收敛租约
    end
    API-->>UI: 唯一终态及权威助手消息
    UI->>API: 重连读取快照及后续事件
    API-->>UI: 已保存内容或明确中断状态
```

ticker、Dashboard 上下文和 history 是研究输入，不能覆盖资源归属或授权。同 owner/run 的重复请求复用既有运行；改变请求指纹会冲突，主动重做使用新 run。网络重连读取内容和水位，不能重新触发取数或模型计费。

## 3. 原生 runtime 边界

`service.py` 组装本轮模型、RunContext、EventSink 和存储依赖，只保留完成、取消、失败三个出口。`loop.py` 运行主研究员和专业角色，模型工具调用与结果回传使用统一 transcript；不按问法固定规划、不注入合成调用、不在循环中清洗正文。

`tool_catalog.py` 按角色和选区生成目录。`turn_budget.py` 将本轮提供给模型的工具集合传给 `registry.py` 执行，收尾时按 `terminal_tools` 收窄。`selection.py` 根据本次请求核对读数、计算、绘图与委派涉及的句柄。`envelope.py/adapters/` 统一 status/kind/data/sources/as_of/notes/error，按 kind 渲染给模型与 UI。金融空结果、供应商失败与普通文档里的错误词分开。

`profiles.py` 声明 Price、Technical、Fundamental、News、Macro、Risk、Deep Search 角色。主研究员用 spawn_agents 并行分工，所有角色共享本轮资料、token 预留和配额；专业角色不能再委派。技能从 `skills/*.md` 读取，系统提示词提供目录，load_skill 只返回方法，不增加工具权限。

`data.py` 保存未改写的原始资料、衍生计算和来源关系，通过 `_save_lock` 与 `_mutation_version/_saved_version` 脏状态机保证仅在数据变化时串行写盘（防止并行工具旧快照覆盖新快照）。来源首次出现分配整数编号；`citations.py` 仅解析编号并查账本。`record()` 按类型区分 TTL（`quote` 15 分钟、`news` 30 分钟、其余 12 小时），普通追问通过 `recent_run_ids` 按序容错恢复最近 5 次前序快照并自动剔除过期条目。来源按首次访问顺序去重。严格选区检查要求衍生计算的所有父资料都可见，遇到缺失父节点或循环引用时拒绝该链。检查结果只在当次遍历内复用。

`compactor.py` 保留系统/用户消息和近期轮次，完整旧工具轮次可改为可回读存根或研究笔记。预算估算使用本地 tokenizer 并加余量，计费使用供应商 usage，不能将 UTF-8 字节数当作实际 token。

| 边界 | 当前实现与输入输出 |
|---|---|
| 模型传输 | `model.py`：原生正文流、工具片段和 usage；能力探针与真实运行分别记录 |
| 模型选择 | `config.py/model_options.py`：请求选择、研究专属配置、系统默认；公开 metadata 不含凭据 |
| 研究方法 | `skills.py` 与 Markdown 技能：方法可读取，schema、权限与预算由代码控制 |
| 工具执行 | `tool_spec.py` 定义参数合同，`tool_catalog.py` 声明内置工具，`financial_tools.py` 绑定数据源快照，`registry.py` 管理调用合并与资料登记 |
| 数值与出处 | `data.py/analysis.py/svg_sanitizer.py/blocks.py`：原始句柄、衍生关系、真实图表/表格、安全静态 SVG 图解与穿插正文块拆分 |
| 运行资源 | `limits.py`、RunContext：活动 run、供应商账号配额和整轮预算；换角色不重置额度 |
| 交付 | `events.py/finalize.py`：正文、核查、版本、质量及保存状态各自独立 |

## 4. 核查、补交与发布

`verifier.py` 在同一循环上创建只读核查运行：输入原问题、原答案、实际数据索引/来源/产物，只允许 read_data、run_python、submit_review，最多 4 轮和 90 秒。默认父模型，显式换模型仍共享 owner、数据、预算、取消与用量。Review/Finding/Coverage 禁止额外字段，quote 必须逐字存在；坏提交/超时返回 unavailable，核查推理不公开。

`finalize.py` 通过 `should_review` 统一判定正式报告和显式修订的事后核查；需要核查的运行在 `initial_answer` 阶段通过 `TokenReservations.hold_for_review()` 从主/子共享预算中临时预留 `min(32000, max(0, remaining // 5))`（退出阶段后立即归还），并对 `CapacityExceeded("run_token_budget_exhausted")` 与 `TimeoutError` 对称收尾，保留已流式生成的正文。若前次核查状态为 `unavailable`，用户通过 `review_revision` 触发“继续核查”时路由在校验原运行、消息 ID 与 `answer_sha256` 后进入 `retry_review_only` 路径，直接复查原答案而不重跑主回答；工具错误统计按 `(tool_name, inputs)` 取最后一次尝试结果，后续重试成功可清除历史失败标记。`verifier.py` 传给核查员的 `artifacts` 剥离原始大 `data` 数组（仅保留元数据与引用句柄），并显式区分 `review_budget_exhausted` 与 `review_context_exceeded`。

质量来自引用解析、工具错误、核查及循环是否完整结束。报告需同时满足非空正文、零未知引用、至少 1 条有效引用、核查 `completed + pass`、零 findings、非空 `coverage` 且全部 `met=true`、`stopped=completed` 才可发布；`report_id` 采用跨租户安全的确定性 `rpt_<sha256(owner:run_id)[:24]>`。发布时在 `_finish_locked` 同一 PostgreSQL 事务内原子写入 `research_runs`、`conversation_messages`、`reports` 与 `report_citations`，回滚后立即调用 `expire_lease` 收敛租约，避免 90 秒假 `running`。会话删除同样在单事务内先锁线程、再清报告及引用、最后删线程，彻底消除孤儿报告竞态。完整字段见[事件合同](execution-event-contract.md)。

## 5. 计算与真实数据

行情网关规范化 quote/Kline/news/financials，保留 provider、源时间、抓取时间、币种及质量。日收盘不是即时行情，未知复权/股息/延迟不补成确定值。看板后端 `backend/dashboard/snapshot.py` 并行启动各分区取数，`_singleflight_call` 以 `asyncio.shield` 保护共享任务避免单页取消打断其他请求；前端在主源等待 2500ms 或主源缺失分区时，可对美股日线、季报、新闻线索与日线技术指标启用降级兜底并明确标注来源与降级状态。财务事实入口按发行人、指标、真实财期、频率与单位取值；累计与单季、财报时间与发布时间分开。

开放代码只进入 `backend/analysis_worker/` 的独立 dispatcher/job，无网络和宿主凭据；未配置或资源不足明确不可用。环境提供 datasets、frames、get_frame、pd、np、finsight；后者提供回撤、连续下跌、均线、统计、共同基准比较。result 是计算交付，日志不能代替结果。DataFrame 按 records 传输，不包含索引；有意义的索引应先 reset_index。有限数值和 1 MiB 上限保持。数值和计算元数据从数据记录进入 artifact，不由模型任意 JS 绘制。

研究使用共享金融工具并保留真实市场口径。固定 US20 的 Yahoo 单源、时限、模型和输入合同不随研究扩面改变；不要把用户多标的研究与公开固定评估合并统计。

## 6. 存储与认证

| 内容 | 事实源与范围 |
|---|---|
| 会话、权威消息、研究 blocks/checkpoint/终态、报告、自选 | PostgreSQL，按 owner/session/run/message 隔离 |
| 用户 Prediction/Outcome、用量与归档、Monitor | PostgreSQL，各自业务合同 |
| RAG 原文/片段/向量/观测 | PostgreSQL + pgvector，实际 embedding_identity 与权限过滤 |
| 短期研究原始资料 | FINSIGHT_ARTIFACT_DIR 文件目录，逐记录 TTL |
| 操作收据与额度租约 | FINSIGHT_ACTION_STORE / FINSIGHT_RUNTIME_QUOTA_DB SQLite |
| 固定 US20 公开评估账本 | 独立 prediction_ledger.db 与 watchdog 投递记录 |

PostgreSQL schema 由 Alembic 管理，应用启动只验证 revision，2026-12-13 重构保持零 schema 迁移。安全边界如实声明：`research_runs` 与 `conversation_messages` 启用了 PostgreSQL FORCE RLS；`conversation_threads`、`reports` 与 `report_citations` 通过严格应用层 `WHERE user_id = :user_id` 与事务内所有权校验隔离。会话列表 `GET /api/conversations?summary_only=true` 使用 `PostgresConversationStore.list_summaries()` 单 SQL 摘要投影，避免全量拉取历史大 JSONB。M4 的 review/revision 与报告回放产物存入既有 JSONB，不新增表。

资源 owner 只来自已验证 Supabase 身份。模型配置、自选确认、续研、知识票据、报告与运行重放分别校验范围；客户端不能用 session 或上下文覆盖 owner。共享报告使用明确字段投影，私有思考和凭据不进入公开响应。

当前仍是单 API 进程/副本。正在运行的 task、取消/追加路由、scheduler 和近期事件缓冲在进程内；扩大副本之前必须设计共享 limits/actions/prediction_store 和任务路由，不能仅增加 workers。

### 状态与故障传播

| 事实 | 用户结果 | 恢复边界 |
|---|---|---|
| 金融工具空或失败 | 保留其他证据，暴露缺口或质量原因 | 不把空值写成零，不伪装完成工具 |
| 原生工具能力不支持 | 研究准入拒绝 | 重新选择经过探针验证的模型 |
| 模型或整轮预算耗尽 | 保留已有部分答复与原因 | 不延长截止时间或隐式换端点拼接正文 |
| 核查未完成 | 原答案可读，核查标为不可用 | 不当作核查通过 |
| 消息事务未保存 | 保留当前预览，明确保存失败 | 不承诺进程重启后的恢复 |
| 活动进程失联 | 租约过期后标记 interrupted | 返回已提交快照，不重跑付费任务 |
| 用户取消 | 模型、工具、专业任务和核查共用取消信号 | 旧网络事件不能复活新消息 |

## 7. 前端合同

原生 text/reasoning/artifact/action/review 块与真实工具活动按 seq 展示。progress 不进普通正文复制，核查标注不改正文，报告旧版可展开。用户修订的 review_revision 关系在本地请求快照、done 和云端消息恢复中保持；正文首尾空格保留以支持逐字 quote 定位。

图表和表格从服务端数据产物生成，支持通过 `POST /api/execute/chart-range` 按需扩展历史行情窗口；概念与传导机制图解经 `render_svg` 白名单净化后由前端 `SvgArtifactView` 通过 Blob `<img>` 隔离渲染，禁止执行模型任意脚本。正文中的 `[[artifact:<id>]]` 占位符由 `blocks.py` 拆分为有序穿插块，正文 Markdown 中出现工具名或代码仍不触发工具执行；无 blocks 的历史消息保留展示兼容，新 runtime 不经过历史补图改写。

固定文案集中 `zh.ts`（含 `review_budget_exhausted` / `review_context_exceeded`），工具名/错误码只在诊断详情中出现。用户可见的“已核查”“资料不足以核实”和“核查未完成”对应不同结构状态。深浅主题、涨跌配色与居中/全宽布局（`layoutMode` -> `:root[data-layout]`）统一由语义 token 驱动；前端工作台提供可直接输入的对话首页、`/` 技能选择器、`Ctrl / ⌘ K` 全局搜索、语义化独立核查卡、报告全屏阅读/Markdown 导出/历史制品回放及右侧行情一键联动。

## 8. 模型与部署边界

研究模型使用当前请求选择，其次研究专属配置，最后系统默认。Step Plan 与独立 Step 5 按量目录项分开，后者使用 FINSIGHT_AGENT_STEPFUN_API_KEY，1M 上下文与 16384 运行输出预算；不改变冻结预测默认。自带模型凭据只在当前页面/请求内存中，核查与专业角色不回退到其他用户配置。

默认 Compose 运行 PostgreSQL、API 和前端；compute 与 local-ml 为显式可选 profile。API 镜像不安装本地重型推理库，不在 QA 子进程另开 BGE 副本。RAG 默认词法，可选独立托管 embedding/rerank 或私网 local-ml；相同维数不代表相同向量身份，语义不可用时明确词法降级。

发布身份按实际软链接、运行镜像和 `app-version.json` 核对。运行时提示词属于部署和评测输入，前端演示与评测夹具单独存放。

完整质量对比、核查检出/误报、验收、真实登录与部署观察分别留证。旧图已退役，新功能不能恢复其生产路由。发布、迁移、备份和回滚统一见[生产运行手册](11_PRODUCTION_RUNBOOK.md)；研究、检索、数值与事件细节分别见 [Agent 指南](AGENTS_GUIDE.md)、[RAG 架构](05_RAG_ARCHITECTURE.md)、[图表合同](REPORT_CHART_SPEC.md)和[事件合同](execution-event-contract.md)。
