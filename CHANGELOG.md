# 更新日志

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 格式，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/) 规范。

历史版本条目保留当时的接口和产品名称；当前路由、执行入口和部署事实以 README、`docs/01_ARCHITECTURE.md` 与 `docs/11_PRODUCTION_RUNBOOK.md` 为准。

---

## 2026-12-26 · 对话与持续研究

- [欢迎页](docs/assets/welcome.png)恢复点阵背景、蓝色主按钮和标有「示例数据」的英伟达曲线。访客可以直接看行情，已登录用户可以继续原来的研究。
- 登录后进入对话。主导航提供新对话、搜索和自选与行情。旧今日、历史、个人预测、公开基准和报告链接继续可用，登录后保留个人预测的股票筛选。
- 支持搜索中间轮次并返回原消息，按账号和会话隔离草稿。选中文字、指标、表格值或图表区间后可编辑追问。模型提供的后续问题随回答保存。
- 新增按问题跟踪、财报与报道线索、关联预测进展、稍后处理和新旧判断对照。首页会话与跟踪清单按分钟同步，变化来源按五分钟检查，来源失败可单独重试。
- 自选页支持两股对比、真实公司标志、来源时点和近月收盘走势。个股「我的研究」聚合回答、报告与个人预测。日线预测支持确认、任务恢复、已有记录复用和按 ID 复盘。
- 更新中英文 README 封面和 12 张界面截图，重录[新季报与原判断对照](docs/assets/demo.gif)。本地免登录演示支持从仓库根目录加载前端样式，修复样例 K 线涨跌单色和毛利率单位错误，补齐净利率曲线。
- 修复生产构建未指定 API 地址时浏览器请求访客本机的问题。默认使用同源代理，支持构建时指定独立 API 域名。行情慢请求随页面取消，避免刷新时占满浏览器连接。
- 研究引用、跟踪状态、预测关联和检索接口同步到 OpenAPI 与前端类型。应用已通过 [PR #7](https://github.com/kkkano/FinSight/pull/7) 合入并上线，沿用现有 PostgreSQL 结构。验收结果与回退点见[生产运行手册](docs/11_PRODUCTION_RUNBOOK.md)。

## 2026-12-24

- 修复会话删除与同步竞态，补齐模型、上下文压缩和计算异常处理。侧栏支持研究中、未读与置顶更新，调整运行预算与并发。各构建的线上证据见[运行手册](docs/11_PRODUCTION_RUNBOOK.md)。

## 2026-12-23

### 品牌升级、自主可视化混排与看板/战绩体验打磨

- **品牌 Logo 与欢迎页焕新**：全站切换为新版橙蓝斜切 F/S 矢量 Logo（`logo.svg`、`favicon.svg`、`finsight-research.svg`），欢迎页重构为纯黑/纯白高对比居中布局，保留简洁文案并以三栏自适应主题 SVG 示意图直白展示自主规划取数、图表/图解混排与引用核验/实时看板能力。
- **自主规划与图文/SVG 混排工作台**：新增 `blocks.py`、`svg_sanitizer.py`、`adapters/daily_prices.py`、`adapters/economic_calendar.py` 与 `skills/visual-explanation.md`，支持多源日线与均线预热、官方宏观日程兜底、`[[artifact:<id>]]` 穿插排布、白名单静态净化自由 SVG 图解（前端 `SvgArtifactView` Blob `<img>` 隔离渲染）及 `POST /api/execute/chart-range` 按需周期扩展。
- **看板交互优化**：移除看板右上角冗余返回箭头按钮；概览页「股价走势」保留 OHLC 数据并新增「曲线 / K线」双模式切换，与技术面专业 K 线互补。
- **战绩页样式修复与交互升级**：恢复全局 `.design-*` 共享样式令牌；`/track-record` 顶部新增「公开基准 / 我的预测」范围切换；用带实时搜索与状态分组的自定义 `FilterDropdown` 弹层替换浏览器原生 `<select>`，并明确标注 US20 固定 20 只美股基准样本。
- **文档与演示资产同步**：更新中英文 `README`、`frontend/README.md`、核心架构/契约文档、Mermaid 图、全站最新截图及 `docs/assets/demo.gif`。

## 2026-12-19

### 欢迎页改版、看板并发与研究抽屉

- 欢迎页切换为深色点阵居中布局（保留原版橙蓝 K 线 F Logo），支持 GitHub / 邮箱验证码 / 直接看行情三入口与独立主题记忆，并补充存储访问容错。
- 看板后端 `snapshot.py` 各分区改为并行启动并用 `asyncio.shield` 保护 singleflight；前端新增美股日线、季报、新闻线索与日线技术指标分区兜底，主源等待阈值设为 2500ms。
- 对话研究区新增 `ResearchDrawer` 抽屉收拢研究过程、参考资料与核查详情，支持修订前后版本切换与缺失资料补取。
- 运行时支持核查 `unavailable` 时仅复查原文不重跑主回答，通过 `TokenReservations.hold_for_review()` 动态预留核查预算，并按同一工具参数的最后一次尝试统计错误。

## 2026-12-17

### 研究工具与资料追溯

- 数据源可整批替换或恢复默认，同一次研究使用一致的提供方快照。
- 将内置工具目录、选区检查与每轮预算拆成独立模块，核查收尾仅执行当轮声明的提交工具。
- 迭代追溯来源，保留首次访问顺序。严格选区遇到缺失或循环依赖时拒绝相应计算链。
- 清理配置、编排、RAG、报告和数据工具模块的未使用导入。

## 2026-12-14

### 维护性与运行恢复

- 将工具参数协议、金融工具装配与调用执行分离，提供受约束的数据源替换入口和每轮技能快照。
- 图表拆为解析、来源、渲染和分类构建模块，15 种图表共用完整类型映射与公共入口。
- 合并研究交付追加与修订，修复续研丢失追加要求、末轮要求被提前消费和回放前缀淘汰后的正文缺失。
- SSE 重连按最后游标重新请求，取消可以结束无超时读取，保留末尾无换行终态及业务回调错误。
- 前端升级 Vite 8、React 插件 6、Vitest 5、ESLint 10、PWA 2 和兼容依赖，构建/CI 使用 Node 26。TypeScript 5.9 与 Tailwind 3.4 保持依赖合同；移除三个无引用依赖、旧 pnpm 锁及模板图标。
- 浏览器验收更新当前可访问名称，截图写入测试产物目录。同步架构、扩展、核查与运维文档。

## 2026-11-13 运行时重构

本条记录当前源码和发布候选；实际上线、评测成绩和观察期以生产运行手册及本轮证据为准。

### 变更

- 研究入口统一为原生工具循环；主研究员和专业角色共享工具信封、原始资料、整数引用、额度和取消，移除按问法补工具与模板改写正文。
- 只读核查生成结构化 findings/coverage；正文先可读，追加与报告修订保留原答案和版本关系，权威消息保存后交付唯一终态。
- 旧图、collector 与执行面板退役至评测参考；27 个冻结预测依赖保留，用户 Prediction/Outcome 与 US20 公开账本继续分开。
- 前端状态按域拆分，ECharts 按需加载，统一对话/页面主题、单行活动、来源与核查显示；固定文案和真实数据空态同步。
- settings 按配置域启动校验，默认 RAG 为词法检索，托管语义和隔离计算显式启用。
- 研究和独立评测支持用户指定的 APIKL gpt-6.1-terra；密钥留在私密配置，原生工具/SSE 探针已有实测，完整质量对照另行记录。
- 更新 README、贡献指南、前端说明、架构/事件/模型/RAG/图表/预测规范、Mermaid 与运行手册，归档旧开发/样式/研究图说明。

### 验证与发布

- 固定 60 题同模型同资料对照、24 条核查配对和 48 项产品验收分别留证；资产单测、录制或连接成功不代替质量通过。
- 候选镜像绑定当前源码摘要，校验退役文件排除、冻结文件与依赖一致，供应商锁定在发布清单；实际生产切换仍需质量与容量门槛。

---

## [2026-09-15 工作树快照]

### 修复

- 修复真实 PostgreSQL Prediction outcome 中 UUID 未序列化、历史聚合漏传 `prediction_id` 导致 latest/history 接口返回 500 的问题。

### 新增

- 新增 Today 默认工作区，汇总登录用户的自选报价、最近 Prediction/Outcome 与待跟进判断；匿名状态明确引导登录并保留只读行情入口。
- 新增 `/livez` 进程存活探针和 `/readyz` 依赖就绪探针；生产 readiness 覆盖认证、PostgreSQL/Alembic、可信行情、六节点 Graph、持久化 checkpointer、LLM 与 PostgreSQL/pgvector RAG。
- 会话、执行、报告、自选和 Monitor 统一绑定已验证用户 owner；删除会话同时清理线程报告/RAG 与 LangGraph checkpoint。

### 变更

- 根路径默认进入 Today，主导航更新为 Today、Dashboard、Chat、History；Ask/Research/Portfolio/Library 保留为后续目标信息架构。
- 前端构建默认使用同源 API，Nginx 代理 API、SSE、`/livez`、`/readyz` 和 `/health`；后端容器改用 `/readyz` 健康门禁。
- quality blocked 报告改为不可发布预览，不写默认索引或共享；最终报告旧缓存硬禁用；共享报告改为字段 allowlist 投影和 `private, no-store`。
- MCP 默认关闭；私有报告 MCP 工具只有 transport 提供可信 principal 且 session owner 一致时才可读取。
- 升级前端生产依赖，`npm audit --omit=dev` 为 0；完整开发依赖仍有 17 个已知漏洞，继续作为 Phase 8 后续。
- Playwright 登录测试统一使用 Supabase client contract fixture，不再通过 localStorage 伪造登录身份。
- 生产 Runbook 增加严格磁盘容量阻断、上一稳定 SHA 镜像 ID/tag 断言，以及备份恢复后的关键业务表逐表行数对比；容量不足时必须清理安全缓存或扩容后重新预检。
- 生产启动新增一次性真实 BGE-M3 embedding readiness probe；Dockerfile/Compose healthcheck 的 start period 调整为 180 秒，覆盖 CPU 模型冷启动并在 probe 失败时保持 fail closed。
- 移除代码中未使用且已无法从当前 PyPI 索引安装的 `litellm==1.30.0`；LLM 运行时继续统一使用 `langchain-openai` 与 OpenAI-compatible client。
- 同步 README、系统架构、设计合同、前端说明和生产 Runbook；校准为 9 个 FastAPI Router、37 个 OpenAPI 操作和 6 个当前产品路由。
- 将已完成 overhaul spec、历史 QA/发布证据、ADR、源笔记和被替代文档归档到 `docs/archive/2026-07-overhaul-closeout/`。
- 将未被引用的旧 Schema Router、Forum/Supervisor 与 Agent 优化草案归档到 `docs/archive/2026-09-15-doc-reconcile/`。
- 删除从 `frontend/src/main.tsx` 生产入口不可达的旧 execution 面板、Phase Labs 页面、无效 barrel、独立 retry scope 及其测试。
- 当前文档索引收敛到 `docs/DOCS_INDEX.md`；历史材料不再作为架构事实源。

---

## [2.0.0-rc1] - 2026-07-12

### 新增

- 完成 WP0-WP6、前端 TERMINAL 重设计、功能联动审计与 Agent 原生化：统一 planning/policy/execution/synthesis/rendering 边界，引入 PostgreSQL prediction/outcome/run-cost 可追溯链路、7 个统一 AgentProfile、真实行情图表治理、watchlist、晨报/监控联动、报告分享、SSE 续传、PWA、组合归因与报告回测联动。
- 新增多用户隔离、服务端可信行情锚点、受控 prediction 校验回路、确定性 outcome、页面 lease 与可重放点评流。

### 修复

- 修复匿名会话错误启动需鉴权的 monitor lease/comment stream，以及晨报深链在会话初始化竞态中丢失 Chat 草稿的问题。
- 收口 PostgreSQL UUID、JSONB 默认表达式与旧 prediction scenarios 绑定兼容问题。

### 验证与部署

- Linux 后端分片全量 `2119 passed / 9 skipped`，golden `12 passed`，前端 `69 files / 304 tests`，production build/PWA 成功。
- 真实 PostgreSQL 验证 prediction→outcome→run/cost 全链路、租户隔离与复合外键；生产三容器 healthy，公网健康检查、真实 Chat/SSE、AAPL 图表与晨报联动通过。
- A 股联网脚本已实际执行，但周末且外部数据源不可用；保留真实失败记录，未伪造成功。

## [Unreleased] - 2026-05-18

### 新增

- **执行追踪 Console 重构 + LLM token 可观测**（2026-05-31）：
  - 主聊天 SSE 流接入 `executionStore`，user/expert/dev 三模式底部指挥台从空白变实时执行追踪（`ChatInput` 接线 `beginExternalExecution`/`ingestExternalThinking`/`completeExternalExecution`）。
  - 新增**并行执行泳道瀑布图**（`ParallelWaterfall`）：按 `parallel_group` 分泳道，bar 宽度 ∝ `duration_ms`，区分 tool(amber)/agent(violet)，一眼看出并行结构与瓶颈。
  - 专家指挥台新增**预算优先级表**（`agent_selection.budget_priority`：rank/effort/latency）+ agent **数据源 chips**。
  - 后端 **LLM token 埋点**：`ContextVar` 累加器在 LLM 统一入口（`llm_retry`）+ 4 处节点直接调用提取 token，兼容 LangChain 新旧响应；`done.metrics` 聚合 `total_tokens`/`total_cost_usd`/`tokens_by_model`，前端 `ExecutionStats` 展示 token+成本，单价可经 `LLM_PRICING_JSON` 配置。
  - 文档同步：README / README_CN 新增「执行追踪与可观测性」章节 + 系统架构 mermaid 重画。

- **对话执行路由与 TechnicalAgent 能力扩面**（2026-05-21）：
  - `understand_request` 不再允许 `direct_answer` 吞掉结构化可执行 `task_hints`；当前轮有 ticker / URL / selection / 显式取证信号时直接进入 research。
  - direct 聊天答复清理“是否启动研究/进入研究链路”类二次确认话术，避免明确请求被反问绕圈。
  - 显式深度报告 query（如 `deep report` / `filing document longform` / `10-K/10-Q`）可覆盖前端默认 `chat`，进入 `investment_report` 与 `report_generation` lane。
  - request-understanding tasks 路径的研报计划补齐 SEC 10-K/10-Q、CompanyFacts、8-K、权威媒体、业绩电话会 transcript 与报告 agent 步骤，避免只跑价格/新闻/公司信息。
  - 显式技术面 query 在 chat 模式也会计划 `technical_agent`，与 `get_stock_price`、`get_technical_snapshot` 一起执行。
  - 显式 `investment_report` 与技术面 query 在 `conversation_router` 走 fast path，不再先等待会话路由 LLM，降低报告/技术面请求的首段阻塞。
  - Agent 内部 LLM 分析、gap detection 与 summary update 增加硬超时；LLM 长尾时回退确定性摘要，避免单 Agent 拖垮整轮报告。
  - `technical_agent` 工具面从 K 线 + search 扩展为 K 线、当前报价、期权 IV/PCR/Skew、市场情绪和 search；确定性摘要补支撑/阻力、MA20 偏离、成交量相对均量，并把新增信号写入 evidence。
  - Docker 后端构建支持可配置 apt 镜像、45 秒下载超时与 5 次重试；生产 compose 默认使用 TUNA Debian 镜像，避免服务器发版卡在 `apt-get update`。
  - torch 预安装层复用生产 `PIP_INDEX_URL` 作为依赖 fallback，并加 300 秒超时与 10 次重试，避免 `files.pythonhosted.org` 依赖下载超时阻断发版。
  - 单公司深度报告会把竞品 ticker 收敛为 `peer_tickers` 上下文，不再把“覆盖 NVIDIA/AMD/TSMC 竞争”误判成多公司 compare 报告；显式“比较/对比/谁更值得买”仍保持 compare。
  - DeepSearch 财务研报查询保留用户点名主题（产品路线、分析师评级、竞品格局、估值、6-12 个月风险机会），并默认限制 gap follow-up 为 1 轮 / 1 条查询，减少报告长尾空转。
  - 技术面摘要默认使用确定性指标路径，不再等待 TechnicalAgent 内部 LLM；需要技术 Agent 自身 LLM 精修时可用 `TECHNICAL_AGENT_LLM_SUMMARY_ENABLED=1` 显式开启。
  - Agent 内部 LLM 精修默认改为 opt-in（`AGENT_LLM_ANALYZE_ENABLED=1` 或单 Agent env），默认走工具/确定性摘要，避免 Price/Macro/Fundamental/News 的 LLM 长尾把报告卡住。
  - DeepSearch targeted gap query 会把 LLM 产出的长中文缺口压缩为短 ticker/topic 查询，避免整段需求进入搜索引擎导致 403/timeout 和低相关 Yahoo RSS 结果。
  - RAG bge-m3 线上下载失败时，hash fallback 仍保持 1024 维，匹配既有 pgvector schema，避免 `hash produced 96` 维度错误阻断 deep report。
  - `investment_report` 合成默认预算从 800s/3 attempts 收敛为 180s/1 attempt/60s token acquire，并增加代码层硬上限 120s/1 attempt/45s acquire；报告合成关闭 OpenAI SDK 内部重试，失败后回退模板报告，优先保证报告可返回。
  - 深度报告 verifier 收敛到 45s 单次核查，避免主报告合成完成后继续被事实核查 LLM 长尾卡住。
  - chat/brief 下纯报价或技术面任务直接使用短任务图渲染，跳过 synthesis LLM，避免技术面回答在工具结果已齐时继续等待长尾合成。
  - 技术面 chat 短答改为“技术面结论 + 可执行结论”，并完整清理内部 Suggested ladder 报价梯度，避免残留 `| :` 这类半截模板噪声。
  - 公司研报模板不再回显完整用户 query，避免把“不要问我要不要启动研究”这类控制语句带进报告正文。
- **后端 Agent 能力诊断强化**（`315e519` 2026-05-20）：
  - Planner 输出 `agent_selection` 诊断，每个被跳过的 Agent 附带跳过原因与预算优先级排序，`plan_ready` / `decision_note` 事件同步携带。
  - Planner JSON Schema 容错：解析失败时自动构造重试 prompt 二次修复（`PlannerSchemaShapeError`）。
  - 对话路由安全边界：识别并拦截索取内幕/非公开信息的请求，阻止进入 research 链路。
  - 新闻引用兜底：当 plan 无新闻源时直接抓取文章，确保回复契约有可引用 URL。
  - 多轮对话上下文延续：用历史 ticker 补全当前轮主题提示。
  - Research 辩论新增只读裁决产物（`adjudications`）。
- **Evidence Research Agents**：新增证据驱动研究链路
  - `EvidenceLedger` / query coverage 合同，统一 `claims`、`sources`、`uncertainties`、`contradictions` 与未覆盖目标。
  - DeepSearch flow facade，阶段化 `plan_search -> fetch_sources -> extract_claims -> gap_check -> targeted_followup -> ledger_write`，新写入使用 `ws:deepsearch:*` working set。
  - 多空辩论节点 `research_debate`，输出 Bull/Bear/Judge scorecard、共识、分歧和待补数据。
  - SEC 13F / Form 4 公开持仓工具，US-only 起步，明确 13F 延迟和 Form 4 披露边界。
  - 报告页展示 Evidence Ledger、Debate Scorecard、Holdings Watch 和 query coverage warning。
  - 只读研究 API、MCP server facade、A2A agent card/long-task adapter，默认 feature flag 关闭。
- **单 Agent 质量合同**：新增 `agent_quality_contract`、`agent_research_loop` 和 fixture eval gate
  - Fundamental / News / Risk Agent 输出 source-backed native claims，并写入 `evidence_quality.agent_quality`。
  - Agent 自检输出 `agent_self_check`，对缺证据、缺 claims、claim 未挂源、freshness 缺口给出 deterministic gap plan。
  - `scripts/agent_quality_eval.py` + `tests/eval/agent_quality_cases.json` 提供可重复 before/after 质量门禁。
- **Evidence Research 评估门禁**：新增 `tests/eval/evidence_research_cases.json` 与 `scripts/evidence_research_eval.py`，覆盖深研、辩论、持仓、CN 市场拒绝和 unsafe insider 边界。
- **README 截图扩充**：Platform Preview 新增两张截图
  - ThinkingBubble 用户视图 — 折叠式推理节点（逻辑查图 / 规划策略 / 执行分析）
  - 执行时间线 + 分析师摘要卡片 — 逐 Agent 步骤追踪、11 智能体完成网格
  - 同步更新 `README.md`（英文）与 `readme_cn.md`（中文）
- **`frontend/docs/DELETION_LOG.md`**：P3-2 死代码清理完整记录
  - 删除 12 个文件、1 个目录（`src/components/cards/`），合计 -2002 行
  - Tier 1：3 个直接孤立文件（alertFeed.ts、DashboardWidgets.tsx、NewsFilterPills.tsx）
  - Tier 2：9 个级联孤立文件（SnapshotCard、MarketChartCard 等 v1 遗留卡片）
  - TypeScript 编译零错误验证通过

### 修复

- **前端单测入口**：`npm --prefix frontend run test:unit` 限定到 `src`，避免 Vitest 误收集 `frontend/e2e/*.spec.ts` 的 Playwright 测试。
- **`ReportView.tsx`**：`sections` 变量包裹 `useMemo`，消除 `catalystItems` / `metricItems` 不必要的重复计算
- **`ErrorBoundary.tsx`**：eslint 禁用注释移至行尾，消除多余空行
- **`taskStateMachine.ts`**：移除未使用的 `ListTodo` 图标导入

### 文档

- 新增 `docs/release_evidence/2026-05-18_evidence_research_agents.md`，记录本分支验证命令、chat-router eval 环境阻塞、默认关闭 flags 和残余风险。

---

## [1.1.1] - 2026-03-05

### 修复与硬化 (Core Fixes & Stability)

- **网络连接性深度硬化 (SSE & Tunnel 重构)**
  - 架构更新：将所有 API 后端流量物理分离，独立到专属的 `api.finsight-ai.chat` 二级域名子通道，解决 Cloudflare Tunnel HTTP/2 强制复用导致的前端静态资源与流式拉取互相干涉断联问题。
  - 强化反发呆心跳协议：SSE 心跳由弱穿透的空白注释（`: heartbeat`）变更为伪装数据的硬性数据事件投喂，心跳间隔由 15s 缩短至 8s。
  - 深度防断层防御：前端 API Client 加入严密的边界接管，针对断联进行 `sawError`/`sawDone` 状态监测并增加兜底自动报错防僵死。
  - 网关链路拉长：Nginx 针对深度生成类请求的 `proxy_read_timeout` 与 `proxy_send_timeout` 预先扩大到 `2400s`。
- **Agent 执行跟踪修复**：修复 LangGraph 内部长流事件 (`langgraph_*`) 发送至前端在 `AgentLogPanel` 的源路由判定，同时在 `ThinkingUserView` 中主动过滤空 pending 阶段的白版占据。

### 文档 (Documentation)

- 新增：`docs/12_PRODUCTION_SSE_TUNNEL_POSTMORTEM.md`，深度记录了此次大模型长轮询被代理网关（Tunnel底层的 H2 Reset）连坐断网的根因诊断复盘记录。
- 更新说明 `README.md` 中暴露前端的反向代理端口映射记录，并插入了系统 Logo。

---

## [1.1.0] - 2026-03-02

在 v1.0.0 核心平台基础上，新增 Phase 1-4 实验性功能套件，覆盖对话式提醒、智能选股、A 股市场数据与策略回测。

### 新增

- **Phase 1 — 对话式价格提醒闭环**
  - LangGraph 自动提取提醒参数（ticker / direction / threshold）via `alert_extractor` 节点
  - `alert_action` 落库写入 `subscriptions.json`，支持与现有订阅类型（news/risk）合并
  - 调度器支持两种触发模式：`price_change_pct`（冷却窗口，`PRICE_ALERT_COOLDOWN_MINUTES` 可配）、`price_target`（一次性触发后设 `price_target_fired` 标志）
  - 前端 `SubscribeModal` 新增 `%涨跌` / `到价` 两种模式，移除 `either` 模糊选项
  - 聊天上下文自动注入 `user_email`，无邮箱时返回引导提示而非静默失败

- **Phase 2 — 智能选股 MVP**
  - `screen_stocks` 工具支持多条件自然语言选股，响应含 `capability_note` 覆盖边界提示
  - 新增 `GET /api/screener/screen` 路由
  - 前端 `/phase-labs` 入口，含 `ScreenerResultPanel` 结果面板

- **Phase 3 — A 股市场扩展**
  - `cn_market_flow`：北向/南向资金净流入，含近 5 日历史趋势
  - `cn_market_board`：板块与概念板块实时涨跌排行
  - `concept_map`：关键词 → 概念板块映射表（用于意图识别辅助）
  - 新增 `GET /api/cn-market/flow`、`/board`、`/concept-map` 三条路由
  - 前端 `CNMarketPanel` 集成至 `/phase-labs`

- **Phase 4 — 策略回测**
  - 内置三种策略：SMA 双均线、MACD 信号线交叉、RSI 均值回归
  - A 股 T+1 结算强制执行（买入当日不可卖出）
  - 参数化佣金率与滑点对最终净值有可验证影响
  - 通过 `t_plus_one` bar 偏移防止前视偏差（look-ahead bias）
  - 新增 `POST /api/backtest/run` 路由
  - 前端 `BacktestPanel` 集成至 `/phase-labs`

### 技术

- `parse_operation` 意图优先级更新：`backtest` 前移，避免被 `technical` 意图截胡
- 新增 58 个测试（Phase 1: 26 个，Phase 2-4 + 回归: 32 个），全部通过
- `RAG_ENABLE_RERANKER` 改为显式开关（默认关闭），稳定 CI 测试环境

---

## [1.0.0] - 2026-02-08

从 v0.8.0 LangGraph 管线基础上完成生产就绪化，覆盖 LLM 容错、UI 打磨、安全加固与文档体系建设。

### 新增

- **LLM 端点轮询容错**：通过 `llm_factory` 注入实现多端点 round-robin 故障切换，429/配额错误时自动旋转至下一端点（`LLM_RATE_LIMIT_RETRY_MAX_ATTEMPTS` 可配）
- **raw_url 代理模式**：支持完整代理 URL 直通，兼容企业级 API 网关场景
- **消息持久化**：对话消息通过 `localStorage` 自动持久化，页面刷新后恢复会话历史
- **移动端侧边栏**：响应式抽屉式侧边栏，带遮罩层，支持手势关闭
- **共享 UI 组件库**：抽取 `Button`、`Card`、`Badge`、`Input` 四个基础组件至 `frontend/src/components/ui/`，统一设计规范
- **GraphState 类型契约**：定义 `Policy`、`PlanIR`、`Artifacts`、`Trace` 等 TypedDict 契约，贯通前后端状态流转
- **证据质量信号**：Agent 卡片展示证据质量评分与新鲜度徽章
- **执行进度条**：聊天界面显示当前执行步骤的实时进度状态
- **Agent 选择评分可视化**：Trace 面板暴露并渲染 Agent 选择分数与决策理由
- **章节级引用**：报告 payload 与模板中支持 section-level citations
- **渐进式升级策略**：Agent 证据质量信号触发渐进式数据源升级
- **Filing 指标标准化**：基本面 Agent 统一 YoY/QoQ 同比环比指标格式
- **宏观 Agent 增强**：来源优先级合并与冲突感知的证据质量评估
- **检索评估增强**：新增漂移门控与 Postgres 夜间基准测试

### 修复

- **配置端点安全加固**：`/api/config` 接口添加字段白名单过滤，API Key 返回时自动脱敏
- **深色模式悬停可见性**：修复深色主题下悬停状态颜色对比度不足的问题
- **编码损坏修复**：解决 `ChatInput.tsx` 和 `client.ts` 中非 ASCII 字符编码异常
- **比较结论硬编码**：移除 MSFT/AAPL 比较报告中硬编码的结论文本，改为动态生成
- **updateLastMessage 变异模式**：重构为不可变更新模式，消除 Zustand 状态直接修改
- **report_builder 最小字符数**：`min_chars` 阈值从 2000 降低至 800，减少短报告被误判为不合格

### 变更

- **AgentLogPanel 拆分**：将 Agent 日志面板拆分为独立子组件，提升可维护性
- **ReportView 组件拆分**：报告视图按职责拆分为多个聚焦组件

### 样式

- **text-2xs 设计令牌**：新增超小号文本尺寸令牌
- **NavItem 设计令牌修复**：修正导航项令牌引用错误
- **border-radius 统一**：全局圆角值归一化，消除不一致
- **ARIA 无障碍**：关键交互元素补充 `aria-label` 和 `role` 属性

### 文档

- 新增 `LANGGRAPH_FLOW.md` -- LangGraph 11 节点管线可视化流程
- 新增 `AGENTS_GUIDE.md` -- 6 个金融子 Agent 能力与配置说明
- 新增 `WORKBENCH_ROADMAP.md` -- Workbench 分析师工作台路线图
- 新增 `ISSUE_TRACKER.md` -- 已知问题与待办追踪
- 新增 `CONTRIBUTING.md` -- 项目贡献指南
- 更新 `06_LANGGRAPH_REFACTOR_GUIDE.md` -- 补充 patch note 与 fund-domain 路线图

---

## [0.8.0] - 2026-02-07

从 Supervisor-Forum 架构迁移至 LangGraph StateGraph，实现 11 节点声明式管线编排，完成生产级发布。

### 新增

- **LangGraph 11 节点管线**：基于 `StateGraph` 架构实现完整编排链路
  - `BuildInitialState` -> `NormalizeUIContext` -> `DecideOutputMode` -> `ResolveSubject` -> `Clarify` -> `ParseOperation` -> `PolicyGate` -> `Planner` -> `ExecutePlan` -> `Synthesize` -> `Render`
- **6 个金融子 Agent**：每个 Agent 配备独立熔断器与重试策略
  - `PriceAgent` -- 实时行情（yfinance / Finnhub / Alpha Vantage 多源回退）
  - `NewsAgent` -- 新闻舆情（RSS + Finnhub + 反思循环 + 结构化输出）
  - `TechnicalAgent` -- 技术分析（MACD / RSI / 布林带）
  - `FundamentalAgent` -- 基本面研究（财报解读 + 估值模型）
  - `MacroAgent` -- 宏观分析（FRED API 实时数据）
  - `DeepSearchAgent` -- 深度研报（多轮搜索 + SSRF 防护 + 搜索收敛）
- **Planner-Executor 模式**：通过 `PlanIR` 中间表示驱动计划生成与执行
  - 支持 `stub`（确定性）和 `llm`（约束生成）两种 Planner 模式
  - A/B 实验框架：按 thread 稳定分桶，可配拆分比例与盐值
- **SSE 流式传输**：支持 `trace` 与 `raw` 两种事件类型的服务端推送
  - 前端实时消费 Agent 执行轨迹与中间结果
  - 支持 `EventSource` 与 `fetch` 两种客户端消费模式
- **Dashboard 仪表盘**：
  - Watchlist 自选股列表（实时行情卡片）
  - News Feed 新闻流（多选新闻上下文关联分析）
  - Market Data 市场概览数据
  - 多选新闻触发 NEWS 意图强制分类
- **Workbench 工作台**：面向分析师的专业工作流视图
- **设计系统**：`fin-*` CSS 自定义属性体系
  - 完整的浅色/深色双主题色板
  - 语义色定义（primary / success / danger / warning / predict）
  - 文本层级、边框、卡片、面板等组件级令牌
- **持久化 Checkpointer**：支持 `sqlite` 和 `postgres` 两种后端
  - 可控回退：`LANGGRAPH_CHECKPOINTER_ALLOW_MEMORY_FALLBACK` 开关
- **统一状态契约**：`subject_type + operation + output_mode` 三元组驱动全管线
- **PolicyGate 策略门控**：管线执行前的安全与合规校验节点
- **Session 上下文管理**：TTL 驱动的 LRU 会话上下文缓存
- **安全基础设施**：
  - API Key 认证（`API_AUTH_ENABLED`）
  - HTTP 速率限制（`RATE_LIMIT_ENABLED`）
  - CORS 精细控制
  - SSRF 防护（URL 校验 + 私有 IP 检测）

### 变更

- 主编排路径从 `SupervisorAgent + ForumHost` 迁移至 `LangGraph StateGraph`
- 旧 Supervisor/SchemaRouter/ConversationRouter 标记为 `@deprecated`
- API 路由入口统一为 `/chat/supervisor` 和 `/chat/supervisor/stream`
- 测试框架配置更新：`pytest.ini` 添加废弃警告过滤

### 依赖

- `langgraph` 升级至 `1.0.7`
- `langgraph-checkpoint` 升级至 `3.0.0`
- `langgraph-checkpoint-sqlite` 升级至 `3.0.3`
- `langgraph-checkpoint-postgres` 升级至 `3.0.4`
- `langchain` 升级至 `1.2.7`
- `langchain-core` 升级至 `1.2.7`

---

[1.1.0]: https://github.com/<org>/FinSight/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/<org>/FinSight/compare/v0.8.0...v1.0.0
[0.8.0]: https://github.com/<org>/FinSight/releases/tag/v0.8.0
