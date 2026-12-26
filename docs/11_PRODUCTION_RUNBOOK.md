# FinSight 生产发布 Runbook

更新于 2026-12-26。线上版本、验收范围和回退点以首表为准。历史发布按各自日期与版本追溯。

## 当前发布状态（2026-12-26）

| 范围 | 核对结果 |
|---|---|
| 生产版本 | [PR #7](https://github.com/kkkano/FinSight/pull/7) 于 15:04:54 UTC 合入 `main`，应用提交 [3f7c93be](https://github.com/kkkano/FinSight/commit/3f7c93bed21c6847feed3950d7578a167b4d8112)。15:17:32 开始切换后端，直连与同源就绪后切换前端，15:18:37 完成。`finsight-current`、[公网构建号](https://finsight-ai.chat/app-version.json) 和 `rollout-research-workspace-20261226-3f7c93be.json` 均对应 `research-workspace-20261226-3f7c93be`。 |
| [对话与持续研究](plans/2026-12-26_conversation_first_research_product_plan.md) | 欢迎页使用点阵背景、蓝色按钮和标有「示例数据」的 NVDA 曲线。登录后以对话为首页，提供搜索、续研、跟踪、自选行情、个人预测与按 ID 复盘。个人状态使用已有 JSONB 和关联字段。 |
| 运行实例 | backend `efc2569a7f27`、frontend `00c8e212b7b4`、PostgreSQL `8ed3192326bb`、dispatcher `e955027f4a83` 均 healthy。dispatcher 引用 job `adc24d76a7ab`，watchdog `f507214809a5` 运行中。五个容器均为 0 重启、0 OOM，卷挂载核对一致。数据库 revision `20261003_0006`。 |
| 回退点与备份 | 保留 `session-ux-budget-20261224-7df89118`、配套安全配置、backend `b32229e8b102` 与 frontend `301621ab5ed4`。按第 9 节恢复应用，保留业务写入。切换前完成 PostgreSQL 自定义格式备份（478737770 字节），在隔离实例完整恢复并比对 9 张关键表的行数和 schema。 |
| 线上参数 | 强制认证，默认研究模型 `gpt-6.1-terra`。研究、简报与报告预算分别为 600、600、900 秒，根运行全站及单用户并发上限均为 10，累计 token 上限为 0。个人预测生成与结果核对已启用，结果核对间隔 1440 分钟。 |
| [应用 CI 51965433673](https://github.com/kkkano/FinSight/actions/runs/51965433673) | 八阶段通过，[归档证据](https://github.com/kkkano/FinSight/actions/runs/51965433673/artifacts/17918383558)。后端与评测 2653 通过、51 跳过、覆盖率 81.99%。PostgreSQL 35 通过、1 跳过，另用非超级用户验证 RLS 通过。内存 hash/96、PostgreSQL bge-m3/1024 各 8 题，均按指定后端运行，质量和漂移通过。前端单测 670、E2E 143 通过，生产依赖审计 0 个已知漏洞。 |
| 镜像核对 | 以合并提交导出源码，使用 Node.js 26.15.1 构建前端。核对上传包摘要、镜像标签、后端 249 个文件和前端 40 个文件。27 个冻结预测文件逐项匹配[参考清单](../tests/agent_eval/reference/manifest.json)，清单 SHA-256 为 `d7b44a2a073beb0a3acfa66190c43ec8fb4d5b059d3c26b014974d0618e4b15f`。 |
| M4 合成核查 | 独立评测环境，运行时摘要 `7209606603361190d5b070e517dfe6ebfae57285e942c8372d745e113c2cd2d2`。`gpt-6.1-terra` 使用 90 秒核查预算完成 24/24，`gpt-6.1-sol` 独立非盲裁定，检出 12/12、误报 0/12、不可用 0/24。 |
| 上线检查 | 切换前有效研究租约、排队或运行的个人预测、DDL、计算任务均为 0。切换后直连、同源代理和两个公网域名的 `/health`、`/livez`、`/readyz` 全部正常。首页、`/chat`、SW、清单、构建号响应均要求重新验证。会话、搜索、跟踪变化、个人预测历史和研究执行 5 个接口匿名访问均返回 401。隔离计算成功，分配 256 MiB，耗时 2735 ms。 |
| 公网浏览器 | Chrome 1440×900、390×844 均通过访客欢迎页、主题切换和刷新、当前 SW 接管、直接看行情、GOOGL 红绿 K 线、公司图标解码、旧 `/today` 跳转及 `/history?view=tracking`、`/chat` 登录回跳地址检查。两组私有请求数均为 0。七个公司图标逐一匹配发布文件。GOOGL 报价来自 Twelve Data，`daily_close`、`trusted`、2026-12-24、USD。 |
| 本地回归 | 后端与评测测试 2652 通过、51 跳过、覆盖率 81.97%。检索及部署合同等 67 通过。OpenAPI 快照、生成类型、合同清单与 27 个冻结文件摘要一致。前端 89 个文件共 670 项单测通过，Lint、生产依赖审计、类型检查与构建通过。Chrome 全量 143 通过、0 跳过。修复同源地址和慢请求取消后复测 19 项全部通过。 |
| 本地生产构建 | Chrome 加载带版本号的静态构建，接入本机 API 同源代理。验证访客、旧 `/today`、登录回跳、公司图标、行情与手机宽度刷新。Service Worker 已接管页面时，慢行情请求随页面取消，刷新可完成。Compose 模板启用全部 profile 解析到 7 个服务。 |
| 隔离数据验证 | PostgreSQL 16.16 / pgvector 0.8.7。五组集成测试 35 通过、1 项需普通角色。使用无 BYPASSRLS 的非超级用户运行研究持久化套件 13 通过，覆盖该项。补充预测和报告组 3 通过。范围有重叠。内存 hash/96 与 PostgreSQL bge-m3/1024 各 8 题，质量与漂移门禁均通过。 |
| 初期观察 | 15:23 UTC（上线后约 4 分钟）根分区使用率 79.2%，可用 6.44 GiB，物理可用 1040 MiB、swap 可用 957 MiB。桌面端 GOOGL 图表脚本一次下载耗时 24.13 秒。三个独立 Chrome 会话冷启动 AAPL，图表脚本下载 2.14、1.78、2.75 秒，打开页面至股价曲线可见 8.68、7.14、8.92 秒。样本量不足以计算稳定的 p95。 |
| 待验 | 缺少本轮同资料回放所需冻结语料与独立评测镜像，12 题与 M3 双方各 60 题对照待补。缺少专用登录身份，真实用户 SSE、保存与同 run 恢复、存量记录跨设备回读、完整 48 项产品验收、跨交易日复盘和 24 小时观察待补。 |

### 历史生产发布（2026-12-24，`41d3799a`）

| 范围 | 当前事实 |
|---|---|
| 生产版本 | `roi-hardening-20261224-41d3799a`，应用提交 `41d3799a` 已推送 `main`。后端 `50001ada9fd9`、前端 `c38fbb18c90d`、compute job `adc24d76a7ab`；dispatcher 代码镜像沿用 `e955027f4a83`，仅更新 job 引用。`finsight-current`、公网 `app-version.json` 与生产回执 `rollout-roi-hardening-20261224-41d3799a.json` 一致。默认模型、失效 StepFun 停用配置与认证配置保持原样 |
| 本次变更 | 一并交付 95 个源码、配置和测试文件：上下文压缩与证据绑定、会话删除和同步竞态修复、模型/推理档位与移动端上下文 UI、Worker 健康探测；补齐严格单候选编号/数量、工具 ID 唯一性及连续重试恢复；修复测试导入、浮点断言、发布契约并补齐 CI。计算 job 同步 `b1f91f72` 的 NaN → JSON null 修复，保留 `uid=65532`、源文件 `0444` |
| 立即回滚 | 上一发布目录 `storage-fix-20261224-5eaeac22` 及其完整安全配置保留：backend `1d3dcace4370`、frontend `3d54e8db26f7`、compute job `b359ad2c299d`、dispatcher `e955027f4a83`。按组件顺序恢复旧配置与镜像，验证就绪后切回软链接；不回退数据库 |
| 本地与 CI 门禁 | [应用提交 CI 51611483362](https://github.com/kkkano/FinSight/actions/runs/51611483362) 八阶段全部通过，含真实 PostgreSQL 契约、非超级用户 RLS、双检索门禁与 E2E。本地后端/Eval/RAG/Unit `2702 passed / 51 skipped / 0 failed`，前端 87 文件 `660 passed`、ESLint、类型检查、生产构建通过；Chrome `137 passed / 1 skipped`，补齐 build fixture 后该用例 `1 passed`，总计 138 项通过。镜像 248 个源码摘要及 27 个冻结预测文件核对通过 |
| 线上验收 | 公网及同源 `/readyz` 均 `ready=true / failed_components=[]`，构建号一致，`/welcome`、`/dashboard/GOOGL` 200，匿名生成和历史读取 401；HTML、SW、manifest、版本文件均 `no-cache, no-store, must-revalidate`。真实登录 profile、会话摘要、正文及图表块读取 200。backend → dispatcher → job 实测返回 `[{"value":1.0,"warmup":null},{"value":null,"warmup":2.0}]`，耗时 2218ms、额度 256MiB。前后端/dispatcher healthy、零重启、无 OOM；PostgreSQL 与 prediction-watchdog 容器 ID 未变，schema 仍 `20261003_0006`，磁盘可用约 7.2GiB |
| 验收范围 | 新增真实模型/SSE/保存/同 run 回放烟测因已有研究占用返回 `root_capacity_exhausted`，未打断当前研究，不计作通过；登录与既有历史读取、隔离计算和公网就绪已通过。完整真实研究及 24 小时观察仍待补，不以 CI 或健康检查替代 |

### 历史生产发布（2026-12-23 / 2026-12-19）

| 范围 | 事实 |
|---|---|
| 历史版本 | `hotfix-compute-20261223-a1ec489b`（提交 `a1ec489b`，前端 `509e84926a96` + `compute-job` `b359ad2c299d`）、`quick-query-fix-20261223-d0cc3c66`（提交 `d0cc3c66`，后端 `1d3dcace4370`、前端 `c6b189cecea7`）、`visual-open-data-20261223-65a5ed38`（提交 `65a5ed38`，后端 `14d6b35e4742`、前端 `79e86593a083`）与 `welcome-dashboard-20261219-1e569b00`（提交 `1e569b00`，后端 `89c16ef72b45`、前端 `85ad88ebc2a3`），均保留为回滚点 |

下列记录按原日期和当时的发布身份保存。当前状态见文首。

## 历史恢复与发布状态（2026-11-14）

三个中断会话已在当前工作树接手。此前 Vectide 返回周额度耗尽；用户最初提供的 gpt-6-luna 在 Chat Completions/Responses 均明确 model_not_found，之后由用户重新指定 gpt-6.1-terra。新密钥只在忽略的私密配置和部署安全环境中使用。

| 范围 | 当前事实 |
|---|---|
| 当前源码 | 业务运行时与 `913da509` 一致（`backend/agent_runtime` 摘要 `8918fb94…` 与评测、发布一致）；评测多端点与发布显式回归确认随本文档提交 push |
| 研究模型 | **生产 2026-11-14 起为 APIKL `https://apikl.ai/v1`、`gpt-6.1-terra`**（用户新提供的 GPT 密钥；原密钥 429 耗尽），部署后容器内探针 HTTP 200，图片输入开启，context 131072 / max_output 16384。DeepSeek 评估：xfmmda 403 后 401 失效、chickener 余额耗尽；APIKL DeepSeek 密钥（`deepseek-flash`/`deepseek-v4-pro`）可用，但新运行时在 DeepSeek 下预算耗尽时不收束答案（chickener 批次 current 21/60 无答复、baseline 3/60），用户据此选择 terra 上线。凭据只在私密配置与服务器安全环境 |
| 发布阻塞 | 无。gpt-6.1-terra 新运行时已上线（当前为修复版 `agentic-20261115-terra-persistfix-e`，见“当前已部署”）。严格比较的 3 项子指标回归经用户逐项确认后以 `--accept-regression` 精确放行（多/少一项均拒绝），其余门槛（60/60、runtime 摘要、模型配置一致、生产冒烟、自动回滚）不变 |
| 上线后修复 | 线上验收 A3（`0700.HK 最近财报怎么样`）发现研究终态保存失败：`fetch_url_content` 把港股公告 PDF 原始字节当 HTML 返回，含 NUL 的工具输出写入 PostgreSQL jsonb 被拒（`unsupported Unicode escape sequence`），整轮回答丢失。修复：入库前递归移除 NUL（`jsonb_text`，覆盖 research_runs/conversation_messages/conversation_threads）；PDF 用 pypdf 抽取正文，其他二进制返回空。改动不在 `backend/agent_runtime`，运行时摘要仍为评测所用 `8918fb94…`。真实 PostgreSQL 16 集成测试与真实腾讯业绩 PDF 抽取验证通过；修复后线上 A3 终态 `done/saved` |
| 运行预算 | context 131072 / max_output 16384 / 本轮 token 160000；研究与 brief 300 秒、报告 600 秒，核查最多 90 秒，必要追加/修订最多 120 秒；M0 实测 101285 输入 tokens，不声明供应商最大窗口 |
| M3 质量 | `20261114_artifact_contract_linux`（gpt-6.1-terra，同一冻结资料）双方 60/60 采集，独立 Sol v5 评分 60/60 完成（换 GPT 新密钥 `--resume` 续评，已有分数不重判）。[完整汇总](../tests/agent_eval/results/m3_quality_summary_v5_20261114_artifact_contract_linux.json)：current 均分 **6.05 vs baseline 5.03**（满分 7），满分题 30 / 15，正常终态 60 / 54，更好 31 / 持平 24 / 更差 5（facts-05、valuation-04、attribution-02、attribution-06、comparison-04）；reports 组 baseline 0/4 完成、current 4/4（5/4/4/7 vs 1/1/2/2）。严格比较回归 3 项：`statistics:limitations`（statistics-01 局限分 -1，总分 5>4）、`multiturn:model_failure_rate`（2 次供应商超时后重试成功）、`reports:model_failure_rate`（3 次结果不确定调用，题目均优于基线），[验收记录](../tests/agent_eval/results/m3_acceptance_v5_20261114_artifact_contract_linux.json)含用户确认依据。DeepSeek 批次见 [chickener 结构汇总](../tests/agent_eval/results/m3_chickener_collection_summary_20261114_chickener_deepseek.json)，未上线 |
| M4 核查 | 旧源码/45 秒预算的 [Terra 24 条合成配对](../tests/agent_eval/results/m4_apikl_terra_review_20261113.json)已完成，[独立 Sol](../tests/agent_eval/results/m4_apikl_terra_adjudication_20261113.json)非盲裁定检出 12/12、误报 0/12、不可用 0/24。当前源码的测量见首表。 |
| 最新本地后端 | image `2e7f4536a7639f6c309cf042a6509d537226585558eb9892196633501c9d85e6`，source `3845bbf00f905b0a79ab1e38c870f501be2ad7d3574e809a59d26e8a4ef93fb4`；265 源文件、146 生产依赖、27 冻结文件与 184 退役排除核验通过 |
| 最新本地前端 | image `b10d5da1…`，build `agentic-20261114t060323z-c8929a-882c2a91e5`；包含真实保存失败的 SSE 终态修复 |
| 最新本地 compute | job `3cf08121…` / `agentic-dataframe-20261114`，支持 DataFrame records；dispatcher `e955027f…` 代码不变。真实 Docker 合成作业验证值、嵌套类型、非有限与大小拒绝及无残留 |
| 发布清单 | 最终 `agentic-20261115-terra-persistfix-e`，canonical SHA-256 `239fdd7425a0d024e3c9e510cc7ab2f7458fda68b937b4179556d7027c4225b0`，base `agentic-20261114-terra-apikl-final`。上一版 `agentic-20261114-terra-apikl-final`（`1de88f87…`）复用 `terra-quality-acceptance` 镜像。DeepSeek 候选仅 validate 未切换 |
| 自动验证 | [CI 43574089889](https://github.com/kkkano/FinSight/actions/runs/43574089889) 对应 `913da509`，全 8 阶段成功：后端 2341 passed / 45 skipped、前端单测 563 passed、E2E 119 直接通过 / 3 重试后通过。评分工具提交 `d9ab11a4` 的 [CI 43601915852](https://github.com/kkkano/FinSight/actions/runs/43601915852) 同样 8 阶段成功：后端 2372 passed / 45 skipped、前端单测 563 passed、E2E 119 直接通过 / 3 重试后通过 |
| 当前已部署 | **`delivery-refactor-20261213-9013762cf9`（2026-12-13，`deployed_healthy`）**。后端 `80a3053ef42e`（`finsight-backend:delivery-refactor-20261213-9013762cf9`，基于 `9013762cf9` 源码，`requirements-runtime.txt` 与前版 100% 一致，5 份核心交付/持久化源码 SHA-256 与镜像内完全一致），前端 `01c1cbe372f9`（build `delivery-refactor-20261213-9013762cf9`）。立即回滚点为 `history-budget-20261119-af301fe978`（后端 `ac3afeb11b5f`、前端 `8c7334466c1e`）。本次只更新前后端，数据库 schema（零迁移）、卷、`finsight-postgres`、`finsight-compute-dispatcher-1` 与 `finsight-prediction-watchdog-1` 未变 |
| 2026-12-13 上线验收 | 本地门禁：后端 640 passed / 15 skipped、真实 PG16 非超级用户 FORCE RLS 集成测试 12/12 passed、OpenAPI snapshot & `schema.d.ts` 一致、前端单测 81 文件 / 565 passed、ESLint 0 错误、Playwright 核心 9 套件 45/45 passed。线上实测：公网 `https://finsight-ai.chat/app-version.json` 命中 `delivery-refactor-20261213-9013762cf9`、`https://api.finsight-ai.chat/readyz` 全绿（含 RAG `BAAI/bge-m3` 2304 文档 `pending=0`）、匿名 `/api/conversations?summary_only=true` 返回 401；真实 QA 账号线上走通 `POST /api/conversations` -> `POST /api/execute` 真实 NVDA SSE 流（`persistence_status="saved"`）-> 同 `run_id` 2.4s 幂等零重算回放 -> `GET /api/execute/runs/{run_id}` `completed` -> `summary_only=true` 纯 SQL 轻投影 -> `DELETE /api/conversations/{id}` 原子清理与 404 二次确认；真实 Chrome 浏览器深/浅色全站复检（Welcome、Chat 新建 2×2 启动卡、`/` 技能菜单、历史会话回放 + 右侧行情卡片、研究报告全屏/导出页脚、History 计数与状态胶囊、Dashboard 8 宫格指标卡与“技术面”`规则计算`、Today、`⌘K` 标的速达、TrackRecord）零控制台错误、零 5xx。生产回执：`finsight-shared/rollout-delivery-refactor-20261213-9013762cf9.json` |
| 2026-11-19 历史回滚基线 | `history-budget-20261119-af301fe978`（后端 `ac3afeb11b5f`、前端 `8c7334466c1e`，生产回执 `finsight-shared/rollout-history-budget-20261119-af301fe978.json`）；作为当前即时回滚点保留 |
| 容量 | 2026-11-14 13:40 UTC 只读盘点约 5.82 GiB 可用、健康正常；后续预验证确认足够容量。该快照只表示当时状态，切换前仍需 fresh inventory |
| 48 项验收 | B7/C1/C2/C6/C7/F3 为明确受控证据，C3 使用不支持工具的受控 ASGI fixture，不能冒充真实供应商能力失败；其余 41 项需真实账号采集与逐项审阅。2026-11-15 在 `persistfix-e` 上用普通 QA 账号完成核心 15 项（A1–A8、B1–B5、C4、C5）真实浏览器采集，证据在 `D:/FinSightArtifacts/research-completeness/acceptance_live/agentic-20261115-terra-persistfix-e/`：14 项机器检查通过、全部终态 `saved`；C5（运行中停止）页面正确显示“已停止，保留已生成内容”且取消接口返回成功，失败仅因采集器在停止后收不到被前端主动断开的流终态。C4 断线重连及 B3 第二轮、B4 第一轮出现 token 预算耗尽且无答复（与 DeepSeek 批次同源的预算收束缺陷）。采集器修复：QA 客户端显式 User-Agent（Cloudflare 1010 拒绝 Python-urllib）、浏览器屏蔽 Service Worker、识别前端实际 API 源 `api.finsight-ai.chat`。逐项独立审阅与其余 33 项尚未执行，故不声明 48 项通过 |
| 登录与观察 | 2026-11-14 13:41 UTC 普通 GitHub 用户自动刷新、欢迎页返回 Today 及真实 profile 200 验证通过，未发研究请求。新发布保存/恢复及持续观察尚待执行；未满 24 小时不宣称观察完成 |

```mermaid
flowchart TD
    SOURCE[当前源码及冻结清单] --> BUILD[候选镜像与精确文件 hash]
    BUILD --> LOCAL[本地依赖 源码 退役范围验证]
    LOCAL --> QUALITY[同模型 同资料 60 题及独立评分]
    QUALITY --> CAPACITY[当次容量 活动任务 备份与回滚点]
    CAPACITY --> ROLLOUT[清单锁定供应商和镜像后发布]
    ROLLOUT --> READY[readyz RAG build ID 与运行身份]
    READY --> USER[真实账号 页面 SSE 保存恢复]
    USER --> OBSERVE[逐项验收及定时观察]
    READY -->|失败| ROLLBACK[恢复完整旧发布]
    USER -->|失败| ROLLBACK
```

发布脚本支持显式 provider，后续阶段读取清单中的 model_provider；旧 Vectide 清单不能临时换 APIKL 配置。研究模型字段从指定评测配置映射，不覆盖 OPENAI_COMPATIBLE、Step Plan 或固定 US20 的原模型。模型/driver/runtime 摘要变化必须重新 prepare，不能绕过 stale guard。

文档、图片和报告不是密钥载体；发布源码和镜像分别扫描安全配置，不上传本机 env、评测资料库或测试参考包。

## 历史生产发布记录（2026-11-11）

本文是当前唯一生产运维规范。最近保存的 2026-11-11 发布记录中，后端为 `step5-api-20261111-a147e695613e`，在既有 `agent-20261110-2a5de207900b` 镜像上仅增加 Step 5 按量模型选项的五个 Python 文件变更。前端与预测 watchdog 仍为 `agent-20261110-2a5de207900b`，独立 compute 仍为 `python-20261107-a0b8e1d70e82`；这些容器未重建。既有运行内容 SHA-256 为 `2a5de207900baa850bb19fbaf0092ea54ec5bd0fd9294a96d8b2c4c92b980ea9`。该次 Step 5 增量通过 `BACKEND_IMAGE_TAG` 独立指定，研究默认模型未变，不包含当前 Agentic 重构；当时未执行数据库迁移，冻结预测代码及参数保持。

该次发布给研究模型目录新增 `stepfun-api:step-5-preview`，显示为“Step 5 Preview（按量）”，使用官方 `https://api.stepfun.com/v1`。密钥只通过安全配置 `FINSIGHT_AGENT_STEPFUN_API_KEY` 提供；原 `STEPFUN_API_KEY` 和 Step Plan 入口保留。显式选择后的模型上下文为 1M、运行输出预算为 16384，支持 low/medium/high 推理档位。默认模型未变，公开模型目录不返回凭据；该次记录已验证鉴权选择、同源目录及服务器原生工具调用，立即回滚点为上一发布目录。

## 0. 源码边界与历史验收记录

- 生产入口只接 `backend/agent_runtime`，旧研究实现不再有选择开关；退役源码及测试只作 `tests/agent_eval/reference/` 对照并排除生产镜像，27 个冻结预测依赖按 manifest 保留。
- 当前代码仅对正式报告和显式修订执行事后核查；只读核查最多 4 轮/90 秒，报告保留原版后最多修订一次，未交付事项最多追加一次。该默认行为已实现，不等于核查准确率完成验收。
- Step 5、Vectide 和旧 Terra 配对结果属于各自历史源码/预算；本轮 M3、90 秒 M4 和部署后 48 项验收以首表当前状态为准。历史成功、失败和附带过度要求均保留。
- 当前实现能力不代表已部署内容；发布身份以首表为准。下方旧镜像、数据库与 RAG 探针保留原日期和边界，不能当作本次上线证明。

## 1. 发布不变量

```mermaid
flowchart TB
    USER[Browser] --> EDGE[HTTPS edge / tunnel]
    EDGE --> FE[Nginx / React]
    FE -->|same-origin HTTP / SSE| BE[FastAPI / native Agent runtime]
    BE --> PG[(PostgreSQL + pgvector)]
    BE --> LLM[研究模型 / 原生工具调用]
    BE --> DATA[行情 / 财报 / 新闻 / 搜索]
    BE --> RAG[默认词法 / 可选托管 embedding与重排]
    BE -. compute profile .-> COMPUTE[私网 dispatcher / 隔离 job]
    BE -. local-ml profile .-> LOCAL[独立 BGE worker]
```

- 会话、权威消息、研究 checkpoint/终态、Watchlist、报告、用户 Prediction/Outcome 的业务事实源是 PostgreSQL；schema 由 Alembic 管理，应用启动不执行 DDL。
- 生产必须启用 Supabase 认证；Chat、History、Prediction、Watchlist、Monitor 和私有报告不得通过伪造 owner 或匿名写入绕过鉴权。
- 待发布代码仅保留 `backend/agent_runtime` 一套研究实现，不再提供旧运行时选择开关。主研究员与专业角色共用工具循环、预算和资料合同；仅主研究员可分工。历史源码与测试对照仅位于 `tests/agent_eval`，被生产镜像排除。当前已部署版本以首表为准，历史记录只证明对应日期的发布；新实现通过验收后再发布。
- 供应商 reasoning 按当前账号的结构化显示设置处理，默认关闭；允许展示的单 run 含子 Agent 最多 20,000 字符保存到 owner 所属消息/checkpoint，历史可展开，不进入金融证据、普通正文或公开报告。核查员内部推理不公开。
- 工具 display 由统一信封按 kind 生成，seq 穿插正文与活动；用户 `/` 菜单与主/专业 Agent load_skill 共用真实 Markdown 目录，技能不扩权或改预算。普通追问继承同会话有效资料，逐记录 TTL 不续期。
- progress 只作过程说明，answer/response 用于正文、复制与后续历史。只读核查不能删除或替换已显示原文；报告修订使用新块和 revision_of，聊天用户修订使用 review_revision 新轮关联，真实失败与缺口分别保留。
- 固定 US20 Technical/Risk forecast、公开账本及独立 watchdog 与用户研究分开；不修改冻结预测算法、模型配置、采集预算或统计口径。公开账本文件继续保存在 backend_data 持久卷中。
- Prediction 只接收可信 provider 的真实 K 线；错误、缺失和日收盘数据必须保留来源、时间与口径，不生成替代行情或假预测。
- 原生短期资料、额度租约和操作收据位于持久目录；文件/SQLite 辅助存储不替代业务 PostgreSQL。不能把这些文件或公开预测账本当作过时垃圾删除。
- `.env.server`、JWT、key、Cookie、DSN 只通过安全配置或环境引用，不进入源码包、镜像、构建日志、截图或发布证据。配置校验只记录存在/匹配布尔值。
- `/livez` 只表示进程存活；`/readyz` 是健康发布及回滚的就绪门禁，`/health` 保留兼容摘要。HTTP 200 前端、容器 running 或无 OOM 不能代替完整就绪。
- 默认同源 API/SSE 由 Nginx 代理；只在实际维护独立 API origin 时设置 `VITE_API_BASE_URL`。
- 运行终态和已提交 blocks 可恢复，最终消息事务提交后才交付保存成功；旧快照不得覆盖权威正文，同 run 恢复不得重新付费执行。
- 当前只运行一个 backend 副本。执行 task、追加要求/取消路由、scheduler 和近期事件缓冲仍在 Web 进程内，不声明多机任务调度。
- API、QA 和发布检查不加载本地 ML 模型；托管模型按 API 调用，local-ml 只在显式启用的独立 worker 推理。
- quality blocked 报告不进入默认索引或分享；共享报告仅投影 allowlist，使用 `private, no-store`。
- 公开只读行情 GET 仍受限流；探针不进入普通流量桶。模型/供应商错误须脱敏并保留稳定失败码。

## 2. 配置与运行模式

以 `.env.server.example` 和实际 Compose 为配置模板；复制并合并安全配置，不用部分配置覆盖数据库、认证、行情与预测字段。部署前只核对值是否存在、是否匹配，不打印内容。

| 范围 | 配置与边界 |
|---|---|
| 生产身份 | `APP_MODE=production`、`SUPABASE_AUTH_REQUIRED=true`；Supabase URL/公开配置与前端匹配，认证域名和 verifier 实际可用 |
| 核心数据库 | `FINSIGHT_POSTGRES_DSN` 与 PostgreSQL 用户/库配置；实际 migration head 匹配镜像，生产不使用内存存储 fallback |
| 原生研究 | `FINSIGHT_AGENT_API_BASE/MODEL/API_KEY`；唯一研究实现，模型通过真实原生工具预检，用户显式选择不静默改用系统模型 |
| 研究模型档位 | 已知模型按官方支持的推理强度显示。新模型可在 `FINSIGHT_AGENT_MODEL_EFFORTS='{"my-model":["low","high"]}'` 中登记其精确 ID 和官方支持的 `reasoning_effort` 值，重启后端生效；未选档位默认由供应商决定 |
| 预算与并发 | `FINSIGHT_AGENT_TOKEN_BUDGET` 默认值为 0，表示关闭单轮研究累计 token 上限。配置正值并重启后端可启用上限。模型窗口、最大输出、超时、轮数、并发、供应商 RPM/TPM 及独立预测预算继续生效 |
| 持久辅助目录 | `FINSIGHT_ARTIFACT_DIR`、`FINSIGHT_ACTION_STORE`、`FINSIGHT_RUNTIME_QUOTA_DB` 位于 backend_data；owner/session/run 与过期边界不变 |
| RAG 存储 | `RAG_V2_BACKEND=postgres`、`RAG_V2_ALLOW_MEMORY_FALLBACK=false`；生产文档、索引状态、向量 identity 一致 |
| 研究快照 | 原生 checkpoint、review/revision 与终态保存于既有权威消息 JSON；本次不新建运行时表，旧图 checkpoint 仅保留历史数据用途 |
| Prediction/Monitor | 保留已授权开关、可信 K 线 provider、原模型及 Outcome/Monitor 配置；不因研究模型切换开启 US20 采集或发送测试告警 |
| 可选图片 | 只对实际验证图片输入的模型启用 `FINSIGHT_AGENT_VISION`；当前轮 PNG 不进入普通历史或原始资料缓存 |
| 新研究节流 | 新发布核对 `FINSIGHT_AGENT_MIN_REQUEST_INTERVAL_SECONDS` 和实际 provider 额度；首增量前 429 有界退避与结构修复共享截止时间，不重复启动业务工具 |
| 隔离计算额度 | `FINSIGHT_ANALYSIS_ADAPTIVE_MEMORY`、`FINSIGHT_ANALYSIS_MIN_JOB_MEMORY_MB`、`FINSIGHT_ANALYSIS_JOB_MEMORY_MB`、`FINSIGHT_ANALYSIS_MEMORY_RESERVE_MB`；实际启用值与容量字段分别核对 |
| MCP | 默认关闭；启用时仍要求可信 principal 与资源 owner 校验 |

### RAG 的三种模式

1. 默认 `RAG_EMBEDDING=lexical`、`RAG_RERANKER=none`：不拉取模型、不启动 `rag-inference`。
2. 托管模型：显式 `RAG_EMBEDDING=remote_api`，配置独立 embedding URL/model/key/dimension；重排需 `RAG_RERANKER=remote_api` 和独立 URL/model/key。历史生产记录使用 SiliconFlow BGE-M3 1024 维与 BGE reranker；发布前重新核对实际配置。identity/维数不匹配、配置或调用失败必须明确降级，不把 hash 或旧未知身份标为真实 BGE。
3. 本地模型：仅在已验证物理内存足够并显式选择 `local-ml` profile 时启用独立 `Dockerfile.rag` worker，配置 URL/token。该模式不是默认发布依赖。2026-11-07 记录曾停用本地推理并清理模型缓存；当前启用情况与缓存以实际盘点为准，再启用时需核验模型文件、资源和真实编码。

本地 worker 原有 3000 MiB 内存、3600 MiB 内存加 swap、1 CPU、128 PID 与至少 2400 MiB 可用物理内存保护仍适用。不能调低保护或借 swap 冒充模型容量。托管模式无需启动本地模型；真实语义与 rerank 是否可用以实际请求、提交向量和回读证明。

### 可选计算

`compute` profile 单独提供 job 镜像与 dispatcher；job 镜像只用于每次独立作业，不是常驻研究进程。配置 `FINSIGHT_ANALYSIS_WORKER_URL/TOKEN`，dispatcher 调度 Docker 权限不交给 API、模型代码或 job。作业无网络/主服务凭据/socket，输入只读，临时目录与进程隔离，资源受限；超时或取消清理所属容器和输入卷。未配置或资源不足时明确不可用，禁止回退到 Web 进程执行开放代码。

未配置时，代码和 Compose 默认仍要求固定 512 MiB job + 256 MiB 物理内存保留，adaptive 为 false。每次任务重新读取可用内存，不借历史快照判断当前容量；dispatcher healthy 不代表任务可执行。

以下是已有低内存配置的操作示例，实际启用状态与额度由本次配置及 health 核对；示例不会自动修改生产：

```dotenv
FINSIGHT_ANALYSIS_ADAPTIVE_MEMORY=true
FINSIGHT_ANALYSIS_MIN_JOB_MEMORY_MB=128
FINSIGHT_ANALYSIS_JOB_MEMORY_MB=256
FINSIGHT_ANALYSIS_MEMORY_RESERVE_MB=128
```

adaptive 作业额度为 `min(max_job, floor((MemAvailable - reserve) / 64) * 64)` MiB，低于 min 时拒绝。该配置下可用物理内存 256–319 MiB 选 128 MiB、320–383 MiB 选 192 MiB、至少 384 MiB 选 256 MiB；低于 256 MiB 拒绝。每次提交重新测量，不把 swap 算入，也不是 OOM 后自动重复运行的升级策略。job 的 `--memory` 与 `--memory-swap` 相同。

```mermaid
flowchart LR
    REQUEST[隔离计算请求] --> MEM[读取当前 MemAvailable]
    MEM --> MODE{adaptive 是否开启}
    MODE -->|否| FIXED[检查固定 job 加 reserve]
    MODE -->|是| BUDGET[减 reserve / 64MiB 向下取整 / max封顶]
    BUDGET --> MIN{达到 min}
    MIN -->|否| REJECT[analysis_capacity_insufficient]
    MIN -->|是| JOB[无网络只读输入 job]
    FIXED -->|足够| JOB
    FIXED -->|不足| REJECT
    JOB --> RESULT[result 或受限错误与日志]
```

compute `/health` 分别报告 `ready/error/available_memory_mb/job_memory_mb/can_accept_job/min_job_memory_mb/max_job_memory_mb/memory_reserve_mb/adaptive_memory`。先确认镜像与配置，再检查能否接收任务；HTTP 200 或 ready=true 不替代一次真实成功作业。独立计算更新不表示 Web 后端已切换新的提示、结果适配或声明检查逻辑。

作业输入最大 4 MiB、代码最大 16000 字符、结果最大 1 MiB、最长 60 秒。`stdout/stderr` 合并为最多 16 KiB 的 `logs`，超出带 `logs_truncated=true`；`code_error` 只包含受限异常类型、最多 500 字符的消息和可得的代码行号，不传完整宿主堆栈。日志仅为诊断，不作为金融结果或公开报告资料。

`datasets` 保留授权原始包，环境预置 `pd/np/get_frame/frames/finsight`。`get_frame(data_ref)`、`get_frame(datasets[data_ref])` 或显式行列表可生成 DataFrame；具名表使用实际 `table` 键，必要时先从原包选择正确层级。SEC 平行数组包额外支持 `table="companyfacts"`，与 read_data 暴露的实际表名一致；财期/指标数组仍需等长。

对于 SEC 平行数组，DataFrame 保留原 `period_ends/periods` 列，增加 `period_end/period` 别名；没有 periods 时 period 使用原 period_ends。原包中已有且为标量的 `ticker/market/source/source_url/as_of/currency/frequency` 也保留为上下文列，不填造缺失字段。多表不猜选、文本或未知结构不强行造表；该入口不自动排序、换单位或补缺值，原始 datasets 不变。

计算与参数错误的模型投影保留受限 `code_error`、真实参数 schema、可用数据表与必填参数；界面只显示安全摘要，不展示原始日志/堆栈。可选 `table` 省略/null/空串表示未指定，多表仍要求明确选择。

需要返回的结果必须赋给 `result`；只 print 返回 `analysis_result_missing`，应查看日志并修改代码后再按剩余预算尝试。编码器将 NumPy 标量经 `item()` 转为原生值、将 `pd.Timestamp` 转为 ISO 时间字符串，再形成原生 JSON 结果；DataFrame 通过 `to_dict(orient="records")` 转为原始行记录，默认不带索引；有意义的索引先 `reset_index()`。Series/数组仍需显式转为 JSON 列表或记录。严格 JSON、1 MiB 结果及日志上限不变；自 `roi-hardening-20261224-41d3799a`（job `adc24d76a7ab`）起，NaN/Infinity 在编码前归一为 JSON null，保留缺失语义，不补零；超大结果或错误 shape 仍拒绝。给 `render_chart` 的表格建议为 `{"rows": [...], "summary": "..."}`，多表明确选择。容量不足、OOM、超时、代码错误和日志应分开记录。

`python-20261107-a0b8e1d70e82` 已独立部署 healthy；本机、真实 Docker、生产任务和主应用联调各自保留验证范围与结果。实际分配额度和任务成功不能仅由健康状态推断。

该版本已有原失败代码/原 SEC 数据不变的生产重放证据：两段小作业都在 256 MiB 分配、128 MiB 保留下返回正确季度收入差额及变化率。这证明相同输入的数据适配与计算通道修复，不代表任意 Python 容量或主模型多会话答案已经通过。

### 原生预算与网络边界

运行时按 `FINSIGHT_RUN_TIMEOUT_SECONDS`、`FINSIGHT_RUN_TIMEOUT_BRIEF_SECONDS`、`FINSIGHT_RUN_TIMEOUT_REPORT_SECONDS` 分别控制研究、简报和报告。服务器模板为 600、600、900 秒，实际配置见首表。缺少新名时兼容旧预算名称。主模型、专业角色、压缩和有界补交共享本轮配额与累计截止时间。核查最多 90 秒，受剩余收尾时间限制。

`backend/analysis_worker/finsight.py` 随 compute job 镜像交付，提供 drawdown_episodes、consecutive_declines、moving_averages、series_statistics、compare_series、financial_ratios、valuation_scenarios；财务纯函数由同镜像的 financial_math.py 提供。新增库与 frames 注入需要匹配的新 job 镜像，旧 compute healthy 不证明已经包含这些函数。API 或 dispatcher 单独重启不更新旧 job 镜像。线上已于 `hotfix-compute-20261223-a1ec489b`（`b359ad2c299d`）更新至最新 `backend/analysis_worker/` 并完成 `backend -> dispatcher -> job` 实测验收。

### 历史预算记录

旧图曾使用语义理解、结构修复和确定性超时投影；这些历史阶段不再是当前生产研究入口。旧预算名称可作为配置兼容输入，但不恢复六节点流程。研究和冻结预测的实际调用预算分别核对。

`LANGGRAPH_EXECUTE_LIVE_TOOLS`、`LANGGRAPH_SYNTHESIZE_MODE`、`FINSIGHT_STRUCTURED_SYNTHESIS` 与旧合成输出额度属于 legacy 配置，不作为原生角色或模型循环的硬合同。预测时限与冻结配置继续独立保留。

`YFINANCE_PROXY` 与 `SEARCH_PROXY` 只由各自客户端读取，不提升为进程级 `HTTP_PROXY/HTTPS_PROXY`；`NO_PROXY/no_proxy` 保持一致。US20 使用既有 `create_ticker` Yahoo 专用代理，不用直连结果替代生产预检。研究模型配置不覆盖公开预测的服务端模型或凭据。

## 3. 发布产物与本地门禁

Git 提交发布可用精确 commit SHA；用户明确授权发布未提交实现时，可使用不可变 release ID、文件 SHA-256 manifest 与镜像 ID，记录基线 SHA、未提交状态、源码范围、测试和镜像导入哈希。不得仅凭 `latest`、可变 tag 或未经核验的任意工作区发布，也不因部署擅自提交、推送或覆盖用户改动。

未提交源码发布需记录基线、runtime manifest、dirty 范围与镜像身份；前端、后端和独立服务更新分别追溯。文档 overlay 单独列出路径，不修改业务源码或 runtime manifest，不能将任一补丁描述为全部文件仍匹配旧清单。

按受影响范围执行并记录：原生循环/信封/核查/权限/预算/交付聚焦、冻结预测与评测参考隔离、真实 PG 事务/RLS/checkpoint、RAG 身份/过滤/长文回读、计算隔离、OpenAPI/前端类型、单测、构建及关键浏览器交互。仅导入模块、HTTP 200、mock 供应商或 `done` 字符串不足以证明真实质量。检查不能访问私有配置或把密钥写入产物。

验证分类至少包括前后端回归、真实 PostgreSQL、隔离 Docker、浏览器和真实模型任务。测试数量有重叠时不相加，候选构建/export smoke 和服务器 prepared 状态不能代替正式启动或完整答案验收。

### 从工作区提交候选

先核对本次文件清单与 `git status --short -uall`。候选需包含新增的研究服务、前端组件、测试、七个公司图标、产品计划和 README 配图。根目录 `test-results/`、`tmp/`、本机配置和生成的 `dist/` 排除在提交之外。确认已授权提交及推送后，在本地候选分支使用已复核的逐行相对路径清单。以下示例的清单位于本地 `tmp/candidate-files.txt`。

```bash
git status --short --branch -uall
git add --dry-run --pathspec-from-file=tmp/candidate-files.txt
git add --pathspec-from-file=tmp/candidate-files.txt
git diff --cached --check
git diff --cached --stat
git diff --cached --name-status
```

核对暂存内容与发布范围一致后提交。从当前分支推送到同名远端分支，向 `main` 发起 PR。每条命令成功后继续，若基线或清单发生变化，重新核对差异及受影响的门禁。

```bash
git commit -m "feat: 以对话组织持续研究、行情与个人预测"
git push -u origin HEAD
git rev-parse HEAD
```

### 云端工作流与准入

[FinSight CI](../.github/workflows/ci.yml) 在分支 push 和 PR 上运行。核对目标 SHA 的八阶段结果和 `release-evidence-<sha>`，合并后以最终 `main` SHA 及其构建为准。CI 归档验证产物，生产切换由发布人按第 4 至 9 节执行。[夜间检索](../.github/workflows/retrieval-nightly.yml) 单独调度。

1. 前端 Lint。后端与评测测试覆盖率下限 75%。运行检索、RAG 和部署合同测试。
2. 使用 PostgreSQL 16/pgvector 执行持久化合同与非超级用户 RLS，核对两份 `gate_summary.json` 中的真实模型、维度、降级原因、质量与漂移。
3. 前端单测、重新生成 API 类型与差异检查、生产依赖审计、构建、Playwright 和证据归档。CI 使用 Python 3.11 与 Node.js 26。本轮本地使用 Python 3.12 与 Node.js 24，另在归档副本以 Node.js 26.15.1 执行干净安装、类型生成与生产构建。
4. 按[质量评测说明](../tests/agent_eval/README.md)与[产品计划第 6 节](plans/2026-12-26_conversation_first_research_product_plan.md#6-对话质量评测)绑定最终源码、真实模型、资料与预算。先验证 12 题和六个产品场景，再完成运行时变更对应的 60 题配对、独立评分及 M4。将失败和未测条件写入发布记录。

## 4. 服务器目录、预检与清理

当前 Compose 项目固定为 `finsight`，防止 release 目录变化生成新项目和空数据库卷。

| 位置 | 用途 |
|---|---|
| `/home/ubuntu/finsight-releases/<release_id>` | 已验证的独立发布快照与 Compose |
| `/home/ubuntu/finsight-current` | 当前发布软链接；操作前解析并记录实际目标 |
| `/home/ubuntu/finsight-shared` | 受限版本化安全配置、上传/部署记录和迁移/回滚交付 |
| 当前 release 的 `.env.server` | 指向 shared 内版本化安全配置的软链接，权限受限，不能随源码打包 |
| `/home/ubuntu/finsight-shared/rag-migration-20261107` | 保留的 RAG 迁移交付，不自动重跑 |
| `/home/ubuntu/finsight-shared/rag-rollback-20261107` | 保留的数据回滚交付；本地归档为 `.omx/rag-migration/rollback-package.tar.gz` |
| `/home/ubuntu/FinSight` | 历史工作区，不再假定为当前运行目录；不覆盖其未提交改动 |

每次操作先记录当前容器实际镜像、Compose labels、发布目录/软链接、持久卷、活跃研究、资源和回滚点。使用明确 `-p finsight`、release 的 `--env-file` 与 `-f docker-compose.yml`；不要输出完整 Compose 展开配置，它可能含密钥。

以下是配置校验形式，`FINSIGHT_RELEASE_DIR` 须预先设为已经核对的精确 release 绝对路径。只输出配置校验的退出状态。按现场启用的 profile 校验，部署了隔离计算时加入 `--profile compute`。

```bash
docker compose -p finsight \
  --env-file "$FINSIGHT_RELEASE_DIR/.env.server" \
  -f "$FINSIGHT_RELEASE_DIR/docker-compose.yml" \
  --profile predictions config --quiet
```

空间门禁维持根分区使用率低于 90%、可用至少 5 GiB；物理可用内存、swap 使用和其他容器占用须当次实测，不能以历史快照或未 OOM 推断容量。生产小内存主机只做少量串行烟测，完整供应商/报告/ML 验收放在开发机或独立环境。

删除/批量移动/数据库结构与恢复必须有明确授权。清理只针对确认可再生成且不再引用的 FinSight 产物，保留当前/立即回滚镜像、安全配置、审计证据、数据库卷、原文/向量回滚输入、业务资料与其他项目。禁用全局 Docker prune/volume 清空来凑空间。清理本地 ML 权重须记录重新下载成本；缓存仅按自身标记和 TTL 清理。

## 5. 数据备份与迁移

PostgreSQL 备份须在隔离临时库实际恢复并校对关键表/记录；只读目录或 `pg_restore --list` 不是恢复证明。备份、安全配置与生产数据不进入公开证据。真实 RLS 拒绝需使用非 superuser、无 BYPASSRLS 角色，跳过不能记通过。

Alembic 迁移先在隔离库验证旧 revision 到镜像 head、事务失败回滚、历史读取与兼容镜像启动。本轮 schema 为 `20261003_0006`；`0005/0006` 是保留数据的前向迁移，生产已有写入后不做 downgrade 删除。应用启动只校验 revision。

存量 RAG 变更先备份原文、metadata 与旧向量；在副本验证无损分块、权限/时间继承、过期记录不变、完整 identity、真向量与回读。生产事务按守卫 COPY/staging、白名单更新、精确片段插入、索引重建和 COMMIT 顺序执行。原文、owner、父哈希或已有片段变化须整批拒绝，不能静默覆盖并发写入。

迁移验收分别记录原始记录、父原文、可索引片段、semantic_ready 与 pending 数量；父原文不是向量单元，不能把总行数当作向量数。优先用存量文档验证生产检索，不为只读探针插入测试记录。

下一严格设计发布不再次执行上述已提交迁移。先确认 schema、索引与回滚包仍匹配，只处理该次实际需要且已授权的变更，不因新镜像自动重跑旧数据包。

## 6. 镜像与顺序部署

发布前核对镜像与源码哈希。完整镜像在构建机生成并按精确 tag 导入。仅源码变动时，可在核对运行镜像 ID、依赖清单及 Compose 一致后，使用固定基底和已构建产物在服务器离线组装复制层，并在隔离容器内检查最终文件。后端、前端、可选 compute job/dispatcher 与 local-ml worker 分开镜像；API 不包含 Torch/Transformers/FlagEmbedding 等本地 ML 依赖。

1. 核对 release manifest、实际镜像 ID、安全配置、Compose 项目/卷和兼容回滚点；有活跃研究时先按合同排空，不直接切走运行。
2. 如有迁移，停止会写入相关数据的本轮服务，执行经过验证的事务；失败回滚并恢复旧服务，不继续使用半迁移数据。
3. 沿用第 4 节 Compose 前缀，以 `up -d --no-build --no-deps backend` 启动新后端。依赖安装和前端编译在构建机完成。
4. 正常健康发布必须后端直连与同源代理 `/readyz` 均通过，再依次启动前端及已授权的独立 profile 服务。当前角色与预测开关不因发布自动改变。
5. `compute` 只有明确配置/资源允许才作为可选服务启动；资源拒绝与真实成功作业各自记录，不沿用旧容量快照。默认不执行任何启动 `rag-inference` 的命令。
6. 检查运行镜像 ID、前端 `app-version.json`、当前软链接与 release 对应；记录 probe、迁移和 canary 状态。

`prediction-watchdog` 仅按既有公开账本授权使用 `predictions` profile；保留 ledger/watchdog 文件。不能为了启动新研究开 US20 采集、补写历史预测或发送测试告警。

前端可独立设置 `FRONTEND_IMAGE_TAG`，并保持后端 `IMAGE_TAG` 与实际运行镜像一致。后端、前端、watchdog 和 compute 版本分别以本次发布记录核对；后续独立打补丁仍逐项核对源码、镜像与 build_id，不由一端推断另一端。

### 对话与持续研究版本的部署入口

构建机用已通过验收的提交导出源码，验证归档和冻结文件摘要。`RELEASE_SHA` 取最终提交完整 SHA。解包到全新目录，使用独立的构建配置，只提供构建所需的公开前端参数和所选镜像标签。前端使用 `frontend/` 上下文，API 与可选推理镜像使用根目录上下文。根目录的 `.dockerignore` 排除前端源码和演示，前端最终镜像只复制 `dist/` 和 Nginx 配置。

```bash
git archive --format=tar.gz --output="source-${RELEASE_SHA}.tar.gz" "${RELEASE_SHA:?}"
sha256sum "source-${RELEASE_SHA}.tar.gz"
```

为 `BACKEND_IMAGE_TAG` 和 `FRONTEND_IMAGE_TAG` 指定包含此次 SHA 的新标签。核对前端认证项目、回调和 API 来源。`FRONTEND_BUILD_ID` 由 Compose 从前端标签传入。分别固定 `IMAGE_TAG` 与 `COMPUTE_IMAGE_TAG` 到已核对的配套服务，防止 watchdog 或计算任务错误继承新标签。以下构建命令从解包后的根目录执行。

```bash
docker compose -p finsight --env-file .env.server -f docker-compose.yml config --quiet
docker compose -p finsight --env-file .env.server -f docker-compose.yml build backend frontend
docker compose -p finsight --env-file .env.server -f docker-compose.yml config --images
```

在隔离环境验证镜像启动、登录、真实研究和计算任务，记录镜像 ID、源码与镜像包摘要。将已核对的镜像导入服务器，为新 release 关联独立的安全配置。确认备份已实际恢复演练，数据库与镜像均为 `20261003_0006` 时跳过迁移。在切换窗口复核有效研究租约 `status='running' AND lease_expires_at>now()` 与个人预测队列，等待在途任务完成。过期研究由既有恢复流程处理。

以下命令在服务器上逐步执行。`FINSIGHT_RELEASE_DIR` 指向新的已核验目录，`--wait` 等待容器健康。任一步失败即停止后续切换，按第 9 节恢复。后端更换容器导致旧 Nginx 的上游地址失效时，检查服务名解析并在核对配置后重载代理，再复测同源就绪。

```bash
release_compose() {
  docker compose -p finsight --env-file "${FINSIGHT_RELEASE_DIR:?}/.env.server" \
    -f "$FINSIGHT_RELEASE_DIR/docker-compose.yml" --profile compute --profile predictions "$@"
}
release_compose config --quiet
release_compose config --images
release_compose up -d --no-build --no-deps --wait backend
curl -fsS http://127.0.0.1:8000/readyz
curl -fsS http://127.0.0.1:5173/readyz
```

两处均返回 `ready=true` 且 `failed_components=[]` 后切换前端。

```bash
release_compose up -d --no-build --no-deps --wait frontend
release_compose ps
curl -fsS https://finsight-ai.chat/readyz
curl -fsS https://api.finsight-ai.chat/readyz
curl -fsS https://finsight-ai.chat/app-version.json
```

确认构建号与镜像 ID 命中候选，完成第 7、8 节的首轮检查，再原子切换 `finsight-current`，记录实际解析路径、回退目标、时间和发布回执。涉及后台任务或存储的额外操作单独核准。

## 7. 真实 canary 与交付验收

必须区分公开只读、服务器内部、开发 fixtures 与真实登录用户检查。真实 canary 使用隔离用户和有效 Supabase 身份；JWT/API key 通过安全配置读取，不写日志或命令历史。没有既有内部 API key或认证不可用时，不临时绕过鉴权、伪造 owner 或把内部函数烟测当作 HTTP 研究通过。

- 核对 `/livez`、`/readyz`、`/health` 的状态和失败组件，验证实际 Supabase verifier/账号；域名不可解析或配置不匹配先记录为外部认证故障。
- 行情检查 provider、as_of、currency、quality 与 `data_kind`；`daily_close` 只证明日收盘，不叫即时现价。Prediction 用可信 K 线验证 anchor、entry/stop/target、方向、状态及 Outcome，不把 open 当终态。
- Chat/Report 保存 run 与消息 ID，验证真实增量、终态正文、`persistence_status=saved`、刷新/重开、同 owner token 更新、同 run 幂等恢复与主动新 run 重试；旧快照和旧 epoch 不污染新消息。
- 故障注入/清空内存/进程重启等破坏性验收仅在隔离环境；验证 checkpoint、数据库 COMMIT 失败回滚、跨 owner/session 拒绝、取消与 interrupted 不重收费。生产只读观察不等于这些故障已测。
- 原生正文、reasoning、artifact/action/review blocks 与版本关系分别检查。reasoning 按账户设置显示，总 20k、owner/run/message 隔离、截断与历史可展开均需验证；核查内部推理不公开。工具 display/参数/结果/来源和 seq 对应实际执行；数据与同伴消息不能授权。
- 检查 content.block_finished 无正文时只更新 phase，answer.completed 后正文立即可读，review.* 独立展示。quote 逐字定位、重复事件幂等；报告 revision_of 和用户 review_revision 保留旧文与来源关系，云恢复不裁剪原文。
- read_data 检查真实列、分页游标、单位及原文；render_chart/render_table 按句柄返回真实数值。核查 coverage 描述交付事项，图表 coverage 描述数值覆盖；旧产物只作历史参照。
- 验证普通追问自动沿用有效记录、原 TTL 不续期、最新行情重新取证；`/api/skills` 和主/专业 load_skill 对应真实 Markdown 目录。SEC 表适配、共同基准、连续下跌定义及未知参数拒绝不得用 fixtures 冒充金融质量。
- 完整报告需逐项核验主体、财期、用户要求、引用、质量与保存；最终核查 pass 且无 findings/缺项、完整收尾才可发布。核查 timeout/unavailable/insufficient 分开，不伪造 quality=pass 或改写正文掩盖失败。
- RAG 分别记录语义、词法、重排、identity、权限/TTL/日期/实体过滤和原文回读；本地小合成指标不能外推生产质量。计算须分别验证 health、真实成功作业和低资源拒绝，健康 dispatcher 不能代替成功作业。
- Monitor lease 按当前标的释放，检查实际 comment 与外部 I/O；验收所需 Prediction/Outcome/Report/usage 记录只输出脱敏 ID/计数，RLS 查询绑定真实 owner。

没有支持内容或保存失败时只保留失败预览，不宣称可恢复或已回答。报告归档、publishable 与执行完成各自检查，不能只 grep `done`。

普通 GitHub 用户的欢迎页进入、身份核验和 token 自动刷新已有实际预检证据；这不等于新发布的 HTTP 研究、SSE 保存与恢复已通过。新运行时切换后的真实用户交付状态以首表对应证据为准。历史生产容器内部调用只验证当时代码/供应商连接，不代表 JWT/HTTP SSE/持久化用户会话验收。

## 8. 前端与观察期

按[产品计划 T01–T18](plans/2026-12-26_conversation_first_research_product_plan.md#71-关键任务)保留真实用户证据。桌面和手机分别检查键盘、明暗主题、草稿、运行中更新保护与旧版缓存切换。

- 访客从 `/welcome` 进入 `/dashboard/GOOGL`，登录后恢复行情草稿。已登录从 `/` 进入 `/chat`，旧 `/today` 到 `/dashboard`。检查旧 `?symbol=`、报告与分享链接。用浏览器核对认证、行情和研究流的请求域名。`VITE_API_BASE_URL` 留空时应走当前站点，独立域名须与构建配置一致。
- 提问、追加、停止、确认、选区追问、换股后查找前一条回答。用全局搜索定位原消息并重开，核对图表、引用、版本、保存终态和账号隔离。
- 在两个设备验证跟踪、已读、稍后与取消。前台会话摘要和跟踪清单约 60 秒查一次，披露、报道与关联预测约 5 分钟查一次。按披露时间和真实来源核对新证据，主动发起对照。
- 个人日线预测须确认后生成，检查同日复用、任务恢复、原回答关联、跨交易日结果和指定 ID 复盘。核对 `/history?view=predictions`、`/track-record?scope=personal&ticker=AAPL` 登录回跳与公开 `/track-record` 数据归属。

核对前端镜像与 `app-version.json`，并检查 HTML、版本文件与 Service Worker 缓存策略。让已接管页面的 Service Worker 保持启用，在多条行情请求尚未返回时刷新，核对已取消请求释放连接，导航和字体可加载。生成中保护当前回答与草稿。旧客户端可由用户使用 `/api/client-recovery` 修复，只清本站 SW 和页面缓存，保留 localStorage、Cookie、模型设置和会话。

健康发布后持续在 T+0、30m、2h、6h、12h、24h记录脱敏状态、错误、provider、LLM usage、Monitor I/O、物理内存/swap、磁盘和迁移 revision。目标延续既有 SLO：warm Dashboard p95 ≤2.5s、cold ≤8s，Prediction p95 ≤45s；Chat 首段 p95 ≤15s；原完成 p95 ≤90s 仅保留为历史性能参考，当前按用户要求以回答质量为主、耗时如实观测；参考 Prediction 成功率 ≥95%，无 lease 时 Monitor I/O 为0。报告/复杂任务与降级单列，不能以增加超时宣称达到目标。

24 小时观察是持续运维证据；原实施计划未要求等待满期才交付，但未满期必须标待补，不写为已通过。旧认证故障恢复不等于取得 24 小时 SLO 或新版本登录/研究端到端成绩。资源异常停止本轮 QA/作业并保留证据，不停其他项目；禁止在 API/QA 另开重型模型或整应用导出进程。观察日志不保存思考原文。

## 9. 回滚

由本轮变更造成的持续5xx、SSE交付异常、租户隔离失败、迁移异常、真实数据污染或明显错误研究输出应停止扩大发布并按兼容回滚方案处理。已有外部故障须与新回归区分，回滚不会自动修好既有 Supabase DNS。

先记录当前/立即回滚镜像、release、安全配置与 schema。应用回滚使用兼容当前 head 的旧业务镜像；原生资料/收据、权威消息、账本和新 schema 保留，不做 `0005/0006` downgrade。仍用 `-p finsight`、选定 rollback release 的安全配置和 `--no-build`，后端通过真实就绪再校验前端；未知 tag 或旧 schema 镜像不能临时拿来回滚。

保留的 RAG 回滚包位于服务器 `/home/ubuntu/finsight-shared/rag-rollback-20261107`，本地归档为 `.omx/rag-migration/rollback-package.tar.gz`；演练结果见原实施报告。执行前须核对输入、owner、identity、片段内容和后续写入守卫，并确认授权；只处理包中界定的原记录与片段，不用整库恢复覆盖发布后的业务写入。

本次保留回滚镜像、安全配置、原文/向量输入和已验证包；生产整套服务回滚未执行，不作为已通过结果。本规范没有为文档验证再次运行生产启动、清理或回滚命令。回滚后仍需身份、行情、Prediction、Chat SSE/历史及隔离烟测。

## 10. 发布状态的维护方式

当前源码、候选和实际已部署版本只维护在首表，避免同一文档多张状态表产生冲突。完成质量、正式发布或验收后，更新首表并链接对应不可变记录；历史候选和各日期 before/after 保留原记录，不改判。

正式发布记录必须包含源码与镜像 identity、模型/预算/耗时策略、冻结文件 hash、当次容量及回滚点、实际运行服务与前端 build、真实身份与同 run 交付证据。统计真实线上、受控故障、fixture 和未测范围时分别注明。没有完整观察窗口时保留其实际时长。

## 11. Agentic 重构的本地实施与发布门槛

线上未提交运行内容已保存为 `891824cfcd974434a5adc3151c19642d7ae3eb03`，标签 `baseline/research-completeness-20261111`。评测目录 `tests/agent_eval/baseline_runtime` 另保存与 M1 实测源码 SHA 一致的 20 个 Python 文件及 3 个词表资产；不编辑冻结副本。

- 工具结果采用 `ToolResult` 的 `status/kind/data/sources/as_of/notes/error` 信封；失败只读取结构化状态。原始数据留在账本，模型投影按类型分页，原文游标仅按实际交付字符推进。
- `settings.py` 按 runtime/limits/providers/storage/features/auth 校验；启动先检查模型三元组、参数冲突、凭据公开配置与持久目录可写性。校验错误只包含字段名和错误码，密钥/DSN 不进入公开 metadata。
- 原生 Chat/Brief/Report 使用 `FINSIGHT_RUN_TIMEOUT_SECONDS`、`FINSIGHT_RUN_TIMEOUT_BRIEF_SECONDS`、`FINSIGHT_RUN_TIMEOUT_REPORT_SECONDS`；缺失新名时回退原有 `LANGGRAPH_*` 对应预算。原生 API 的报告晋升沿用原始起点，冻结预测的 `run_context.py` 与预算入口保持不变。
- 原生服务启动不预构建或加载旧研究图，生产请求不能导入 tests/agent_eval/reference。清单中 27 个冻结预测依赖保留，旧数据库资料不因代码迁移被删除；核心 PostgreSQL、认证、行情、LLM 和 RAG 按实际就绪要求核验。
- 自选增删免确认来自当前登录用户的结构化布尔设置，默认关闭；换账号不复用其他账号的授权。供应商原始推理显示默认关闭，公开摘要与原始字段分别处理。
- 公开战绩响应提供实际 `metadata.window_days`，`null` 表示未按天数截取；不把公开 84 天筛选改写为个人 90 天口径。分享发布时间来自已有 `reports.shared_at`，与报告生成时间分开；分享读取不是冻结快照。

当前仍为一个 API 进程/副本。额度租约、操作收据和 US20 公开账本的 SQLite 路径必须可写且持久化；增加副本前须提供 limits/actions/prediction_store 共享存储、全站额度与执行任务路由。多副本迁移作为条件性工作项，不直接打开 workers 或新增 PostgreSQL 表。

协议回放、浏览器样例和真实模型验收各自保留结果。核对同资料回放、M4 注错与误报、[既有 48 项验收定义](../tests/agent_eval/acceptance_cases.json)、[本次产品验收](plans/2026-12-26_conversation_first_research_product_plan.md#7-验收矩阵与命令)以及稳定观察。历史 Terra 24 条合成配对和独立 Sol 语义评审使用 45 秒预算，本轮按实际源码和配置重测。

正式发布使用已经核对源码的前端和后端镜像；后端须重启以加载新配置域。模型额度、来源配置、冻结回归及现有持久数据需按发布前检查逐项确认。

### 发布与验收所需证据

| 项目 | 必需记录 |
|---|---|
| M3 | 双方完整 60 题、输入/源码/模型/预算绑定、独立 120 份评分、分组质量差值和耗时观察；旧失败与 partial 独立保留 |
| M4 | 当前源码、90 秒核查预算、新 24 条正确/注错配对与独立 Sol 裁定；检出、误报、不可用和非盲评限制 |
| 发布 | 新配套清单及远端 receipt、fresh inventory、实际服务 image ID、前端 build ID、配置匹配与兼容回滚点 |
| 产品 T01–T18 | 对话、行情、跟踪、旧入口和个人预测逐场景记录账号、设备、时间与结果。核对旧数据和跨交易日结果 |
| 48 项产品验收 | 原始输入、真实请求/运行与页面证据、逐项独立结论；明确受控、线上、未测和条件分支 |
| 持久交付 | 同源 SSE、正文/核查/修订保存、刷新/重开、同 run 幂等及跨 owner 拒绝 |
| 持续观察 | 已发生的时间点、健康/错误/用量/资源与回滚条件；未满 24 小时不得写满期通过 |

本节列所需证据，实际完成状态只更新首表。文档核对不启动、清理或回滚生产服务。
