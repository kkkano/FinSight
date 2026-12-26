# 用户预测与 US20 公开账本：运行与验收

文档校准于 2026-12-26。个股「我的研究」和相关回答提供个人日线预测。登录用户可从 `/history?view=predictions` 查看记录，携带 `prediction` 精确定位。`/track-record` 展示固定 US20 公开基准，保留顶部个人视图和 `?scope=personal&ticker=…` 登录回跳。公开筛选覆盖固定样本池，状态按高频与异常分组。线上开关与验收范围见[运行手册](11_PRODUCTION_RUNBOOK.md)。

历史快照：agent-20261107-8b809bee23e0 发布时的生产28日视图HTTP200、metadata正常，当时预测/已对账/等待均0、daily_series为空、下一对账日期null；这些计数不代表当前状态，不生成示例曲线或命中率。

研究重构边界：新候选尚未部署；固定公开账本和用户 PostgreSQL Prediction/Outcome 继续分开。27 个冻结预测依赖按评测参考清单保留，M4 的轮数、模型选择与只读核查不改变下方 forecast/采集/结算合同。

公开页面 `/track-record`、只读 API `/api/benchmarks/us20-v1/track-record`。这两个入口不要求登录，仅展示固定公开样本，不包含用户聊天或自定义模型凭据。旧 API `/api/predictions/track-record` 仅保留为隐藏兼容入口，新客户端使用独立的 benchmark 地址。明细支持 `limit` / `offset` 翻页，汇总始终覆盖全部样本。

## 两类数据的边界

| 项目 | 用户 Prediction/Outcome | 固定 US20 公开账本 |
|---|---|---|
| 触发 | 已认证用户主动生成 | 显式启用的交易日后台采集 |
| API | `/api/predictions/generate`、runs、latest、history、stats、详情 | `/api/benchmarks/us20-v1/track-record` |
| 数据范围 | 当前 owner 的标的与预测 | 固定股票池、方向与回撤判断 |
| 模型 | 创建时的请求选择及非敏感指纹 | 冻结服务端配置，清除浏览用户选择 |
| 存储 | PostgreSQL 的运行、Prediction 与 Outcome | 独立持久 `prediction_ledger.db` |
| 评分 | 预测自身 anchor、入场、失效、目标/止损或区间 | 固定五交易日窗口、阈值与简单基准 |
| 访问 | owner 隔离，历史/重算/详情均校验归属 | 公开字段白名单，不包含用户聊天或凭据 |

```mermaid
flowchart TD
    USER[已认证用户] --> CONFIRM[个股或回答内确认日线规则]
    CONFIRM --> PERSONAL[异步 PredictionService]
    PERSONAL -->|同一行情日已有记录| REUSE[打开原记录和真实来源]
    REUSE --> PRIVATE
    PERSONAL --> PSQL[(用户 PostgreSQL 运行与预测)]
    PSQL --> OUTCOME[按预测合同重新评估 Outcome]
    OUTCOME --> PRIVATE[当前用户历史与统计]
    PRIVATE -->|选中 prediction_id| REVIEW[复盘草稿与原研究链接]
    SCHEDULE[交易日采集窗口] --> FREEZE[冻结行情及 ForecastContext]
    FREEZE --> FORECAST[固定 Technical 与 Risk forecast]
    FORECAST --> LEDGER[(US20 独立账本)]
    LEDGER --> SETTLE[自然经过五交易日结算]
    SETTLE --> PUBLIC[公开 cohort 与简单基准]
    WATCH[独立 watchdog] --> HEALTH[只读健康与告警条件]
    HEALTH --> ALERT[明确收件配置及持久投递去重]
```

## 用户异步预测

`POST /api/predictions/generate` 接受 `symbol`、`timeframe=1d` 和可选的 `research_ref` 消息引用，返回 202 与运行视图、created、idempotent_reuse。后台运行状态为 queued/running/succeeded/unavailable/failed/cancelled，预测对象的 waiting/open/triggered/invalidated/hit_target/hit_stop/held_range/broke_range 属于另一层状态，不可混用。

生成需可信历史 K 线，数据不足或模型失败明确保存失败原因，不伪造预测对象。Prediction 保留 anchor、方向、thesis、入场/止损/目标或区间、情景、提示版本与数据时点；Outcome 另保存实际评估时间、行情来源及 algorithm_version。模型 confidence 是预测字段，不是经公开样本校准的准确率。

`GET /runs/{run_id}` 读取任务，latest/history/stats/详情按 owner 查询；`POST /outcomes/recompute` 只重新评价授权范围内已有预测，不重新生成模型判断。运行创建时捕获模型选择；用户自带 key 仅在内存，重启后无法恢复的旧任务明确终止，不能借默认或其他用户凭据继续。

### 关联、复用与恢复

1. 用户确认日线规则后提交。若从回答生成，服务端先核对 `session_id`、`message_id`、可选 `run_id`、账号和股票。成功落库时在同一事务把新预测 ID 写回原回答。独立生成的记录可没有原研究。
2. 相同条件的活动任务可复用。行情锚点已有判断时打开原记录，关联仍以原判断为准。页面按账号与股票暂存任务 ID，刷新后按 ID 读取并核对标的。超时可继续查看进度，任务成功后再读取预测详情。
3. 历史支持 `q`、`symbol`、`status` 和分页。复盘使用 `research_ref.kind=prediction` 和选中的 `prediction_id`，服务端读取对应的条件、结果和可见原研究。已删除、跨账号及无效版本按引用校验处理。同股的另一条记录不会自动替补。

### 个人结果核对

方向判断按入场、失效和目标/止损条件核对。同一日线同时触及止损和目标时按止损处理。区间判断逐日核对锚点之后十个交易日的收盘价，缺行情时保留可核验进度。实际状态、核对所用行情及评估时间分别来自 Prediction 和 Outcome。

配置 PostgreSQL 后，异步生成由 `PREDICTION_GENERATION_ENABLED` 控制。`PREDICTION_OUTCOME_SCHEDULER_ENABLED` 控制结果核对，默认间隔 `PREDICTION_OUTCOME_INTERVAL_MINUTES=1440`。跟踪页每五分钟读取已关联记录，展示有触发或结算时间的进展。页面刷新频率与后台核对周期各自独立。

## US20 采集与评分

固定 `us20-v1` 股票池，共 20 只股票。每个交易日美东 08:45 开始、09:20 截止；Technical 预测五日上涨/下跌/横盘，Risk 预测五日按收盘序列计算的最大回撤是否至少 5%。两个 Agent 使用同一份截至前一交易日收盘的冻结数据；结果不确定时允许明确弃权。

每日 40 个机会，先首试后重试，最多 60 次 LLM 尝试、每个机会最多两次、并发 2。每次输出预算默认 4096 token、最低 2048，硬超时 60 秒；SDK/内部 helper 不重复重试。剩余不足 65 秒不启动新尝试，超时返回的结果不会越过截止登记。

行情拉取失败时机会保留 `queued`，记录数据错误但不消耗 LLM 尝试次数；下一轮按同一知识截止时间重新拉取，过 09:20 才记为 `missed`。已有冻结行情的首试优先，缺行情股票不会阻塞其它股票的重试；每日最多 20 次重试，并为全部 40 个机会保留首试额度。例如 2 个机会缺价时，其他 38 个首试加 20 个重试后，仍有 2 次预算供恢复行情的机会首试。

起点为发布后下一个常规交易时段开盘价 P0，终点为包含该日的第五个交易时段收盘价 P5。涨跌超过 ±0.5% 才归为上涨/下跌，边界值归横盘。风险事件使用 P0 和五个收盘的运行高点计算最大回撤，与终点跌幅不同。

交易日历使用锁定版本的 pandas_market_calendars，包含跨年、提前收市和时区处理。行情通过现有 `backend.tools.yfinance_client.create_ticker` 工厂复用 `YFINANCE_PROXY`，固定 yfinance 0.2.66 / Yahoo，显式关闭 auto_adjust、back_adjust 和 repair；不计现金分红回报，不做跨供应商回退。结算时冻结整个价格窗口，两类预测共享该窗口；缺行情显示等待数据，不延长预测期限。

该账本是固定公开样本的独立评估数据集；现有 PostgreSQL 个股 Prediction/Outcome 继续按用户隔离，两套样本不合并统计。
用户触发的 PredictionTrack 可以覆盖不同标的与判断范围；US20 账本每天固定 20 只股票、两个五交易日判断，并按相同样本与简单基准比较。两者的采样方式、期限、访问边界和存储不同，当前分别展示、分别统计。兼容旧账本地址的静态路由位于现有 `predictions_router` 的 ID 详情路由前；两个 Router 在应用中的注册顺序不影响新旧账本地址。

## 开关与部署准备

采集默认关闭。`.env.server.example` 提供以下部署配置项，真实配置写入不入库的 `.env.server`：

```dotenv
PREDICTION_ENABLED=true
PREDICTION_DAILY_ATTEMPTS=60
PREDICTION_OUTPUT_TOKENS=4096
PREDICTION_ALERT_EMAIL=your-own-alert-address@example.com
```

独立 watchdog 使用标准 SMTP 客户端读取 SMTP_SERVER / SMTP_PORT / SMTP_USER / SMTP_PASSWORD / EMAIL_FROM，587 使用 STARTTLS、465 使用 TLS。收件人必须明确配置，不能根据提交邮箱或聊天内容推断。模型使用服务端已有端点配置；没有其它配置时可用 STEPFUN_API_KEY。后台预测显式清除请求级用户模型选择，不使用浏览器自定义 key。

watchdog 配置与独立启动示例：先按[运行手册](11_PRODUCTION_RUNBOOK.md)核对已部署的精确 `FINSIGHT_RELEASE_DIR`、镜像与配置；固定 Compose 项目为 `finsight`，避免 release 目录名改变项目和持久卷。以下为操作形式，本轮文档核对不启动服务：

```bash
docker compose -p finsight \
  --env-file "$FINSIGHT_RELEASE_DIR/.env.server" \
  -f "$FINSIGHT_RELEASE_DIR/docker-compose.yml" \
  --profile predictions up -d --no-build --no-deps prediction-watchdog
```

`prediction-watchdog` 是独立容器进程，复用后端构建配置与 SMTP，后端停止时仍会检查。后端维持单 worker；v1 不支持多个采集实例同时运行。数据写入 backend_data 卷内的 prediction_ledger.db，告警去重状态写入 prediction_watchdog.json。关闭/重启不得删除这些文件。

不能沿用只列 `backend frontend` 的启动命令：即使启用了 profile，显式服务列表也必须包含 `prediction-watchdog`。完成实际部署网络的 Yahoo 全池与 SMTP 验证后，再选择美东 08:45 前启用采集；若当日截止后才首次启用，当天 40 个机会会记为 missed 并参与低覆盖告警。

不使用 Docker 时，分别启动后端及 `python scripts/prediction_watchdog.py`；可用 `--once` 接入已有独立定时机制。看门狗默认每 300 秒检查，不能放在预测任务自己的 scheduler 中。共宿主部署不能覆盖整机故障，需要外部可用性监控时将检查部署到另一宿主。

## 健康与告警

`/health` 的 `components.prediction_collection` 展示应有批次、最近批次、接受数/40、尝试数和失败原因计数等。09:25 ET 后没有当日批次，或接受数低于 30/40，触发告警条件；30/40 与 38/40 只显示部分覆盖。休市、采集窗口内及功能关闭时不会触发低覆盖告警。

健康接口不发送邮件。独立 watchdog 对连续两次后端不可访问发告警，持久化去重；SMTP 失败最多尝试三次，不把未投递记作成功。SMTP 未配置会给出明确状态。告警条件与实际投递结果分别记录。

## 审计与公开原则

每个机会唯一登记，首次合法预测冻结；失败重试保留次数、实际端点/模型、提交参数、完成原因、token 用量和响应摘要。弃权保留理由、证据引用和提示版本。跨日重启会结清所有已过截止的未采集机会，避免旧批次悬空。公开结果按 Agent、实际模型确认状态、提示/策略/评分版本分组。供应商没有报告模型身份时显示未确认。

采集起点按股票池持久化：已有库取最早批次，新库取首次实际运行采集循环的纽约日期。重启时为起点之后、已过截止且没有批次的 NYSE 交易日补写每日 40 条 `missed`，不拉行情、不调用模型、不伪造预测或增加尝试次数。不会补写启用之前的历史；关闭采集时不登记新起点，已有起点也不会因关闭或重启而后移。

方向基准是相同已结算样本的“永远看多”；风险基准是“始终不发生”，并显示 TP/FP/TN/FN 与事件发生率。AI 落后基准也公开保留；不能通过删除失败样本、改窗口或换基准改善成绩。空结果显示等待首批结算，早期样本不足与窗口重叠明确提示。

测试 fixture 只在临时数据库/浏览器 mock 中使用，不写入公开账本。真实战绩必须先登记并自然经过五个交易日。技术测试通过不代表已经获得预测优势。

## 验证入口

个人预测回归覆盖 `backend/tests/test_prediction_service.py`、`test_prediction_service_postgres.py`、`test_predictions_router.py`、`test_prediction_outcomes.py`。对照 `frontend/e2e/today.spec.ts` 与 `research-workspace.spec.ts`，核对按 ID 复盘、失败重试、登录回跳和同股记录归属。

公开基准聚焦测试：`backend/tests/test_prediction_forecasting.py`、`test_prediction_pipeline.py`、`test_prediction_watchdog.py`。覆盖结构化真实产出路径、推理 JSON、预算/重启/截止、日历、评分、源口径、失败可见、公开白名单和告警去重。

前端测试：`frontend/src/pages/trackRecord.test.tsx` 与 `frontend/e2e/track-record.spec.ts`。覆盖公开入口、待结算、AI 落后基准、未知模型、失败明细、历史分页及移动布局。

上线前须从实际部署网络验证 Yahoo 行情可达与样本池数据覆盖，并验证告警收件配置。新实例没有历史成熟样本是预期状态，不能通过导入开发 fixture 代替首批真实结果。
