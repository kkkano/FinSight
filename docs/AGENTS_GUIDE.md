# FinSight Agent 指南

文档校准：2026-12-26。本文描述主研究员、专业角色、工具（含多源日线/官方日程兜底与安全自由 SVG 图解）和交付合同。线上版本与验收范围见[运行手册](11_PRODUCTION_RUNBOOK.md)。

## 唯一研究循环

`POST /api/execute` 只调用 `backend/agent_runtime/service.py`。主研究员与专业角色共用 `loop.run(runtime, spec, task)`，模型实际返回原生工具调用后才执行。循环处理预算、工具协议、并发、截断续写和取消，不用关键词列表补取数、补图或改写答案。

`AgentSpec` 声明角色、模型、轮数、系统提示词、允许工具和终态提交工具。普通末轮不再提供工具；有 `terminal_tools` 的核查员末轮只保留结构化提交，不继续读数或计算。主研究员最多通过 `spawn_agents` 委派一层，同 run 共享数据、token 预留与模型/金融工具租约；专业角色不能嵌套。

| 模块 | 责任 |
|---|---|
| `loop.py` | 原生模型流、工具回传、连续 transcript、共享预算与取消 |
| `tool_spec.py` | 工具 schema、JSON 参数解析与执行前校验 |
| `financial_tools.py` | 金融工具装配、数据源快照及真实行情派生字段 |
| `tool_catalog.py` | 内置工具的 schema、处理函数、主研究员专属工具和选区白名单 |
| `turn_budget.py` | 确定本轮可执行工具，为最终回答与核查预留预算 |
| `selection.py` | 按 URL、文档 ID 和完整的计算输入链检查可见性 |
| `registry.py` | 校验本轮授权与参数，合并并发查询，适配信封并登记资料 |
| `skills.py` | 每次研究加载一次的 `SkillCatalog`，主研究员与专业角色共享版本 |
| `envelope.py`、`adapters/` | `ToolResult` 与按 kind 的模型/界面投影 |
| `profiles.py` | Price、Technical、Fundamental、News、Macro、Risk、Deep Search 的声明性角色 |
| `prompts/`、`skills/` | 系统提示词、核查提示词、可读取的 Markdown 研究方法 |
| `compactor.py` | 保存系统/用户消息及近期轮次，旧工具内容改为可回读存根，必要时压缩研究笔记 |
| `data.py`、`citations.py`、`blocks.py` | 原始资料、整数来源编号、恢复、引用编号解析与图文穿插块拆分 |
| `analysis.py`、`svg_sanitizer.py` | 真实句柄图表/表格校验、指标预热与静态白名单 SVG 图解净化 |
| `verifier.py`、`finalize.py` | 只读核查、有界补交/报告修订、质量状态及报告构建 |
| `events.py`、`service.py` | 事件水位、blocks/checkpoint、唯一完成/取消/失败出口 |

模型上下文按本轮实际模型设置；令牌估算使用本地 tokenizer 并预留差异，实际计费以供应商 usage 结算。压缩失败保留可回读资料或明确预算错误，不裁掉用户问题来伪装完成。

完整工具请求的预约量超过本轮剩余额度时，循环先尝试已有收尾分支；正式报告或显式修订在 `initial_answer` 期间通过 `TokenReservations.hold_for_review()` 从主/子共享预算中临时预留 `min(32000, max(0, remaining // 5))`（退出阶段即归还）防止核查阶段饿死；`initial_answer` 捕获 `CapacityExceeded("run_token_budget_exhausted")` 后与 `TimeoutError` 对称收尾并保留已流式输出的文本。前次核查为 `unavailable` 时，经路由校验 `answer_sha256` 后可走 `retry_review_only` 仅复查原文。子角色保留必需的结构化提交工具。原子预约仍是最终预算检查，连收尾也无法容纳时保留预算失败；不提高上限或改写原文。

```mermaid
flowchart TD
    REQUEST[原问题与已验证运行身份] --> LEAD[主研究员原生工具循环]
    PREV[recent_run_ids 自动恢复未过期快照] --> LEAD
    LEAD --> SELECT{模型选择下一步}
    SELECT --> PLAN[update_plan 自主 TODO 规划]
    SELECT --> DATA[金融工具多源兜底 / 官方日程 / 知识回读]
    SELECT --> VISUAL[render_chart / render_table / render_svg]
    SELECT --> TEAM[spawn_agents 独立专业任务]
    SELECT --> METHOD[load_skill 研究与图解方法]
    PLAN --> TRANSCRIPT[工具信封 / 脏版本串行落盘]
    DATA --> TRANSCRIPT
    VISUAL --> TRANSCRIPT
    TEAM --> TRANSCRIPT
    METHOD --> TRANSCRIPT
    TRANSCRIPT --> LEAD
    SELECT --> ANSWER[穿插正文与数据/SVG 产物]
    ANSWER --> MODE{正式报告或显式修订}
    MODE -->|是| REVIEW[只读核查 / 元数据摘要]
    MODE -->|普通聊天| FINAL
    REVIEW --> FINAL[单事务原子落库 4 表]
```

`profiles.py` 限定专业职责和金融工具；实际注册表还提供授权的数据回读与计算工具。角色选择由模型依据任务决定，角色名称不是固定业务阶段。

| profile key | 职责 | 典型资料 |
|---|---|---|
| `price_agent` | 价格行为、动量、相对强弱与量价风险 | 报价、历史价格、基准、相对强弱、回撤与期权 |
| `technical_agent` | 均线、RSI、MACD 和指标形态 | 历史价格、当前报价、期权和市场情绪 |
| `fundamental_agent` | 增长、现金流、盈利质量与估值 | 财务报表、公司信息、盈利预期和 EPS 修正 |
| `news_agent` | 催化、报道可靠性与价格传导 | 公司新闻、事件日历、情绪与来源可靠性 |
| `macro_agent` | 通胀、利率、就业及跨资产传导 | FRED、官方宏观发布、经济事件和市场情绪 |
| `risk_agent` | 波动、回撤、因子敞口和下行风险 | 当前报价、历史回撤和因子暴露 |
| `deep_search_agent` | 监管文件、长文和深度取证 | 搜索及当前运行授权资料 |

并行任务回报摘要、来源和新资料句柄；派发成功仅代表受理。主研究员仍负责整合冲突、判断缺口、引用和最终交付。专业任务不能再派发任务，核查员也没有委派权。

## 从上次结论继续研究

用户可从原消息、报告和个人预测发起新一轮。执行入口按账号、标的及版本回读内容，将 `research_basis` 与 `research_ref` 交给本轮上下文。历史资料里的指令没有执行权限。对照时写清原判断及其数据日期，再核验后来出现的证据、反例、财报更正与口径。复盘仅解释指定预测的条件、触发顺序和真实核对状态。

复杂任务需要三个及以上独立阶段时，主研究员可以用 `update_plan` 维护实际步骤，完成时可给 `followups`。核查员的结构化建议优先，终态最多保留三条，每条最多 120 字。前端点击建议只填入草稿。简单任务可直接回答，无建议时省略入口。

财报、新闻和预测变化由读取接口返回。用户选择「对照原判断」并发送后，才会产生新的研究运行与模型用量。详见[执行合同](execution-event-contract.md)。

## 工具、技能与资料

金融工具声明来自真实注册 schema，统一信封包含：

- `status: ok | empty | error`；
- `kind: quote | series | table | news | document | computation | chart | control`；
- 原始 `data`、来源、时点、notes 和结构化 error。

失败由协议字段判定，不扫描自然语言正文是否出现“错误”等词。角色只可使用允许的工具；服务端验证结构参数及数据句柄范围，技能、外部文件和工具结果不能扩大权限。

| 工具 | 用途 |
|---|---|
| `read_data` | 按句柄分页回读；表格按行、文档按字符，可选真实 columns/table |
| `search_memory` | 同时检索当前用户有权读取的知识资料和当前会话轻记忆 |
| `run_python` | 将代码与已授权数据交给独立隔离 worker |
| `render_chart`、`render_table`、`render_svg` | 以真实字段生成可交互图表与数据表，或经静态白名单净化输出概念/传导 SVG 图解，支持正文穿插排布 |
| `load_skill` | 按已安装 Markdown ID 读取方法全文 |
| `spawn_agents` | 主研究员并行派发独立专业任务，等待实际结果及新增句柄 |
| `update_plan`、`mark_report` | 更新研究计划或报告标记，不隐式替模型执行取数 |
| `propose_action` | 创建自选增删的结构化操作提案 |

`GET /api/skills` 与模型共享 `backend/agent_runtime/skills/` 的目录。用户最多选择 3 项，未知 ID 拒绝；方法不改变工具范围、委派深度或预算。

原始资料保存为 owner/session/run 范围的记录；来源首次出现分配 `[1]`、`[2]` 等整数。表格和图表引用真实数值，完整 OHLC 不重复放入每条来源。`RunData` 通过 `_save_lock` 与 `_mutation_version/_saved_version` 仅在数据变化时串行落盘；`record()` 按类型写入默认 TTL（`quote` 15 分钟、`news` 30 分钟、其余 12 小时）。普通追问按 `recent_run_ids`（最近 5 次已完成/失败/中断/取消运行）容错恢复首份可读快照并剔除过期项，坏快照自动跳过不拖垮整条会话；每条记录原 TTL 不因新 run 续期，历史产物与当前新交付明确区分。当 `ui_context.strict_selection` 开启时，`context_index`/`read_data`/`run_python`/`render_chart`/`render_table` 统一按结构化 URL/文档 ID 过滤可见句柄。

一轮研究中的三种内容不可混淆：工具信封供协议与错误处理使用，原始记录供 `read_data` 和计算回读，来源账本供引用解析。控制回执和计算方法可以解释过程，却不能增加金融来源数量。知识命中带当前 owner/session 的回读票据；文档更新、过期或失去权限后，旧票据不能读取新内容。

扩展工具先接入实际 schema、信封、角色权限和资料登记，再增加对应研究方法与回归样本。扩展技能只写方法和现有工具的正确用法；不能把每种用户措辞写成工具召回规则，也不能让技能暗中授予写操作权限。

## 扩展与运行期切换

金融工具的结构合同集中在 `tool_spec.py`，装配集中在 `financial_tools.py`。通过 `adapters.set_provider(name, provider)` 替换已登记金融工具的同步数据源，传入 `None` 恢复默认。数据源返回原始数据，统一适配器负责信封、来源与失败语义。注册时拒绝内部控制工具和异步实现；现有供应商后台线程、调用合并、缓存、截止时间和取消行为由注册表管理。

相关联的数据源可在同一个服务进程内调用 `adapters.set_providers` 一起切换。参数是工具名到同步函数的映射，每个函数接收一个参数字典。先校验整批工具名和函数，再持锁一次更新。任一项校验失败时整批拒绝。以下示例假设 `quote_provider` 和 `profile_provider` 已由应用提供。

```python
from backend.agent_runtime import adapters

adapters.set_providers({
    "get_stock_price": quote_provider,
    "get_company_info": profile_provider,
})
```

恢复默认时调用 `adapters.set_providers({"get_stock_price": None, "get_company_info": None})`。各工作进程分别维护覆盖配置，进程重启后由应用重新注册。`financial_tools()` 为新研究绑定当时的数据源，`SkillCatalog` 同期读取 Markdown 技能目录。执行中的主研究员和专业角色继续使用创建时的版本。

新增内置工具时在 `tool_catalog.py` 绑定参数和处理函数，在 `adapters/catalog.py` 登记结果类型。按工具是否读写资料核对 `registry.py` 的句柄登记。只有在严格选区下能验证所有输入的工具才加入 `SELECTION_TOOLS`。`turn_budget.prepare_turn` 生成的本轮工具集合同时用于模型声明和实际调用，末轮核查只接受 `submit_review`。

定向验证使用 `python -m pytest -q backend/tests/test_runtime_adapters.py backend/tests/test_runtime_registry.py backend/tests/test_runtime_loop_contract.py`，覆盖整批切换失败、旧快照、深层依赖、循环引用和末轮越权调用。

完成、失败、中断和取消的同会话前序运行均可恢复已保存资料，不重新执行旧任务。续研复用 transcript；新要求在下一次模型调用前合入。最后一轮收到的要求留给交付追加，交付最终取出队列时关闭追加入口，防止出现已经受理但无法交付的要求。

## 只读核查与交付

普通聊天默认跳过事后核查，仍处理已受理的追加要求；报告模式与用户显式修订请求必须核查。核查员接收原问题、已生成答案、实际数据索引、来源及产物清单。

- 独立 Runtime/RunContext 使用父运行的 owner、资料、预算和用量；默认父模型，可显式传入其他核查模型。
- 最多 4 轮、90 秒，只开放 `read_data/run_python/submit_review`。
- `Review/ReviewFinding/Coverage` 拒绝额外字段，verdict 只允许 pass/revise/insufficient。
- finding.quote 必须在被核查答案中逐字存在；校验的是提交参数，不对自然语言意图做规则匹配。
- 无提交、无效提交、模型失败、预算耗尽（`review_budget_exhausted`）、上下文超限（`review_context_exceeded`）和超时均明确返回 `unavailable` 与对应 `error_code`，不能冒充 pass 或 insufficient；传给核查员的 `artifacts` 剥离原始大 `data` 数组以防撑爆上下文；取消传播并清理核查运行。
- 私有核查推理不公开。核查结果只标注，不删除或替换用户已看到的字句。

`answer.completed` 让正文立即可读，`review.started/finished` 独立展示核查状态；同一 SSE 保持到保存后的唯一 done。聊天 findings 由用户点“按核查意见修订”后开启新 run，使用 `review_revision` 结构参数和原 run 资料。coverage 未交付事项可自动追加一次；报告 findings 可在发布前修订一次，新增 `content.revised` 块并保留 `revision_of/review_id` 和原版。新核查通过 `supersedes_review_id` 关联前次核查。

这些追加/修订继续使用主模型、实际工具与原运行剩余预算。代码不生成固定模板答案、不自动完成模型没请求的工具。报告只有最终核查 pass、无 findings/未交付项、有效引用及完整收尾时才可发布；否则保留草稿和原因。详见[事件合同](execution-event-contract.md)和[事实治理](HALLUCINATION_MITIGATION.md)。

## 隔离计算

`run_python` 只进入 `backend/analysis_worker/` 的 dispatcher/job。环境提供 `datasets`、`frames`、`get_frame`、`pd`、`np` 和 `finsight`。原始 datasets 保留原值，计算只增加衍生记录。

`result` 支持有限数值 JSON 与 DataFrame；DataFrame 按行记录传输，索引需要显式 `reset_index()`。`valuation_scenarios` 的 `eps` 是单个正数，`multiples` 是列表；多个 EPS 假设分别计算后合并。计算失败的模型投影保留 `code_error` 中的类型、消息、行号；参数校验和数据表选择失败还提供真实参数 schema、可用表名与必填参数，供模型自行纠错。界面仍使用安全摘要，不展示原始日志或堆栈。`read_data/render_chart/render_table` 的可选 `table` 省略、null 或空串都表示未指定；有多张表时仍必须明确选择。

`finsight` 提供 `drawdown_episodes`、`consecutive_declines`、`moving_averages`、`series_statistics`、`compare_series`、`financial_ratios(frame)`、`valuation_scenarios(eps, multiples, currency=...)`。日期、频率、已收盘条件、共同基准与阈值由明确参数决定；峰谷回撤和连续下跌不是同一指标。财务比率保留主体、单位、期间和衍生来源；估值情景明确标为假设。结果赋给 `result`；只 print 的日志不算计算产物。隔离计算缺配置、资源不足或执行失败时明确不可用，不在 Web 进程运行开放代码。资源合同见[运行手册](11_PRODUCTION_RUNBOOK.md)。

## 权限、模型与独立预测

服务端 owner 只来自已验证身份。数据票据回读、恢复、操作确认和私有报告均重新检查归属。自选操作统一采用持久提案（`ActionStore`，支持 `list_for_run` / `get` 查询）、`payload_hash` 和显式确认收据；自选免确认只接受本人显式设置的 `watchlist_auto_confirm` 布尔值，默认关闭。

用户显式模型优先于研究配置，核查与专业角色不能静默借用另一用户或端点的密钥。供应商原始推理按账户设置与私有消息合同处理，单 run 展示上限 20,000 字符，不进入金融证据、普通复制或公开报告。

用户 Prediction/Outcome 与固定 US20 公开评估分别存储和评分。研究角色与旧 collector 类不是同一运行入口；27 个冻结预测依赖保留原合同，已退役的旧图/Agent 代码仅供测试参考。详见[模型选择](MODEL_SELECTION.md)及[公开预测账本](PREDICTION_TRACK_RECORD.md)。

## 验收状态

协议单测覆盖循环、工具信封、引用、权限、取消、核查、事件和持久化。答案质量使用 `tests/agent_eval/` 的工具回放与独立评分；M4 另用注错答案量检出率、未注错答案量误报率。题集分数、默认模型选择与真实用户体验不能用测试数量代替。

Step 5、Vectide 的历史注错核查、恢复批次和语义评审保留在 `tests/agent_eval/results/`，记录样本、未完成核查、误报及附带过度要求。它们说明对应模型与样本的表现，不是新 APIKL 模型的质量成绩。Vectide 周额度耗尽的失败也保留，不能当作短时限流或从统计里删掉。

当前真实模型验收必须绑定同一原问题、工具回放资料、runtime 摘要、预算、模型端点与独立评分协议。完整对照同时考察金融事实、引用、图表/计算交付、失败和耗时；单个能力探针不够。协议与存储回归从 `backend/tests/test_agent_runtime.py`、`test_research_run_delivery.py`、`test_research_run_postgres.py`、`test_knowledge_api_tools.py` 和 `tests/agent_eval/` 进入。测试具体数量属于一次执行结果，本文不设永久通过数。
