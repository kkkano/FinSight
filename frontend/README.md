# FinSight 前端

更新：2026-12-26。React 19、TypeScript、Vite、Tailwind 与 Zustand。当前布局和研究事件见[设计合同](../DESIGN.md)与[架构](../docs/01_ARCHITECTURE.md)；实际部署与登录验收见运行手册。

## 页面与身份

| 页面 | 边界 |
|---|---|
| `/`、`/welcome` | 等待身份恢复。登录后进入 `/chat`，首次访客进入欢迎页。直接看行情及已选择访客模式的用户进入 `/dashboard/GOOGL`。`/?symbol=…` 优先保留目标股票。 |
| `/chat` | 新对话与会话恢复。空白页展示最多两条继续研究和三条跟踪变化。有内容后支持追加、停止、确认、续研、核查、报告及图表区间追问。点击 AI 追问可带原回答引用起草问题。「⋯」提供更新、跟踪、导出、删除，按需显示「日线预测」和「查看已保存的报告」。 |
| `/dashboard`、`/today` | 自选与行情，旧今日链接跳转至此。侧栏展示前四只自选，点击行尾「×」可移出，结果同步到个股页和行情页。空自选展示四个示例股票代码，价格和走势走同一行情接口。目录可搜索，支持两股比较。 |
| `/dashboard/:symbol` | 曲线与 K 线、财务、新闻和技术指标。`?tab=research` 打开我的研究，`analysis=prediction&predictionId=…` 定位指定预测。 |
| `/history` | 登录后查看全部研究。`q` 搜索，`view=reports`、`view=tracking`、`view=predictions` 直达各分区。`report` 或 `prediction` 指定记录。 |
| `/track-record` | 固定样本公开基准。`scope=personal&ticker=…` 兼容个人视图和登录回跳，个人记录独立统计。 |
| `/share/r/:token` | 公开只读分享，受限字段投影。 |

搜索使用 `Ctrl / ⌘ K`。消息链接携带 `session` 与 `message`，早期缺 ID 的消息可用 `index` 定位。`/chat?report_id=…` 回到报告所在会话。访客从行情提问时在当前标签页暂存待发送草稿，30 分钟内登录可恢复。切换账号清理旧会话、资料和临时模型凭据，同账号令牌刷新保留已有状态。

## 更新频率与空态

| 前台页面 | 检查内容 | 间隔 |
|---|---|---|
| 空白对话首页 | 会话摘要，研究中优先。本地流式消息随事件更新 | 60 秒，恢复可见时补查 |
| 首页和全部跟踪 | 本人跟踪清单、暂停与已读状态，每页最多 100 项 | 60 秒 |
| 首页和全部跟踪 | 当前页未暂停标的的披露、报道线索及关联个人预测 | 5 分钟 |
| 自选与行情 | 报价和近月走势依赖的日线 | 分别为 60 秒和 5 分钟 |

标签页隐藏时暂停周期查询，恢复时按过期状态补查。标的和预测 ID 在当前跟踪页内分别去重。首页省略空模块和稍后项，单个来源失败显示重试。点击「对照原判断」生成可编辑草稿，用户发送才发起新研究。来源时间、任务状态及已结算结果以服务端记录为准。

## 数据流与目录

```mermaid
flowchart LR
    PAGE[页面和组件] --> DOMAIN[分域 API 和查询]
    PAGE --> SEARCH[搜索与跟踪] --> REF[原消息 / 报告 / 预测]
    REF --> DRAFT[当前会话的待发送引用与选区]
    DRAFT -->|确认发送| DOMAIN
    DOMAIN --> HTTP[HTTP / SSE]
    HTTP --> STREAM[同 run seq 与穿插 blocks]
    STREAM --> CHAT[正文 折叠活动 核查 数据/SVG 产物]
    CHAT --> SAVE[服务器权威消息恢复]
    SAVE --> STREAM
    PAGE --> STORE[按域状态和账号偏好]
    STORE --> MODEL[内存模型选择]
    MODEL --> GENERATE[仅生成请求带模型头]
    CHAT -. 按需加载 .-> CHART[ECharts 图表与 /chart-range 扩展]
    CHAT -. Blob img 隔离 .-> SVG[安全自由 SVG 图解与主题令牌]
```

| 位置 | 责任 |
|---|---|
| `src/pages/`、`components/layout/` | 页面、工作区外壳、响应式导航和右栏 |
| `components/welcome/`、`constants/brand.ts` | [点阵欢迎页](../docs/assets/welcome.png)、英伟达行情示例、独立主题记忆、登录回跳与统一品牌 Logo/Favicon 路径 |
| `components/ChatInput.tsx`、`hooks/useChatStream.ts` | 输入、报告模式、受理与运行生命周期 |
| `components/chat/`、`components/chat/charts/` | 正文与产物穿插时间线、单行折叠活动、`ResearchDrawer`、`ResearchArtifactView`、`SvgArtifactView` 与 `svgTheme` 令牌映射 |
| `components/research/`、`hooks/useResearchLibrary.ts` | 继续研究、跟踪状态与预测动作。`utils/researchChanges.ts` 合并事件，`utils/researchLinks.ts` 生成目标地址。 |
| `pages/MarketsPage.tsx`、`hooks/useDailyHistory.ts` | 股票目录、自选报价、来源时点、收盘回退与双股比较 |
| `hooks/useChatHandoff.ts`、`store/composer.ts` | 按会话恢复草稿、资料引用与选区，提交后消费转入数据 |
| `components/dashboard/`、`components/track-record/` | 个股看板（含概览曲线/K线切换、财务、新闻、技术面）与战绩页（公开基准/我的预测切换及自定义搜索/分组筛选弹层） |
| `api/domains/`、`api/queries/`、`api/dailyHistory.ts` 等 | 分域请求、查询及看板美股日线/季报/新闻降级兜底；`utils/dailyTechnicals.ts` 与 `supplementDashboard.ts` 负责本地技术指标与分区合并；`client.ts` 保留兼容出口 |
| `api/sse.ts`、`store/researchStream.ts` | 事件解析、序号、blocks 与终态合并 |
| `store/useStore.ts` | 组合 chatSession/conversations/composer/theme/auth slices |
| `store/conversationPersistence.ts` | 服务器恢复与账号范围持久化 |
| `store/modelSelection.ts`、`researchPreferences.ts` | 账号模型偏好、自选免确认和研究设置 |
| `components/agent-log/` | 独立诊断视图，不维护第二条执行流 |
| `components/charts/EChart.tsx`、`InlineChart.tsx` | 按需加载图表与数据产物 |
| `locales/zh.ts` | 固定用户文案 |

旧 components/execution 和 executionStore 已退役。原生运行不从正文标记触发工具或补图；没有 blocks 的历史消息保持展示兼容。整数来源对应真实账本，核查逐字引用原回答，修订保留旧版。

## 开发与验证

CI 与镜像构建使用 Node.js 26，按当前 npm 锁文件安装依赖。本地回归使用 24.14.1，另用 26.15.1 从候选归档干净安装并构建。

```bash
npm ci
npm run dev
# 其余检查在前端目录的另一个终端执行
npm run gen:api
npm run test:unit
npm run lint
npm audit --omit=dev --audit-level=high
npm run build
npm run test:e2e
```

在 `frontend/` 执行 `node e2e/research-preview.mjs`，或从仓库根目录执行 `node frontend/e2e/research-preview.mjs`。演示进程从前端目录读取 Tailwind 配置。打开 [5174 对话首页](http://127.0.0.1:5174/chat)即可使用演示账户。身份、行情和回答均为本地样例，重启后重置。生产镜像只发布构建产物和 Nginx 配置。公司标志及降级策略见[图标来源](public/model-icons/SOURCES.md)。

复现 [README 动图](../docs/assets/demo.gif)时，在「跟踪变化」打开苹果服务收入问题，查看表格和「区间追问」。回到首页，在「新季报披露」点「对照原判断」，编辑并发送，确认新回答列出 75% 并能定位原回答。界面截图及中英文封面的数字口径见[设计说明](../DESIGN.md#source-of-truth)。

Playwright 配置自行启动 `127.0.0.1:4273`；本机有 Edge 可设置 `PLAYWRIGHT_CHANNEL=msedge`。按变更运行相关测试；完整模型质量与真实用户验收另见[评测说明](../tests/agent_eval/README.md)。不沿用旧日期 audit 数量声明当前依赖安全。

`VITE_API_BASE_URL` 未设置或留空时，开发服务器连接 `http://127.0.0.1:8000`，生产构建使用同源相对路径。容器中的 Nginx 把 API、SSE 与健康检查转发给后端。部署独立 API 域名时，在构建时传入完整 HTTPS 地址。发布前在浏览器检查 `/api/auth/providers`、`/api/stock/price/…` 和 `/api/execute` 的实际请求目标。

API 地址和 Supabase 公开项目 URL/publishable key 可进入前端。服务端模型 key、worker token、数据库 DSN、Supabase secret/service role key 留在服务器。自定义模型 key 仅在页面/请求内存，不能写 localStorage、消息或公开请求。

正文首增量、工具活动、正文完成、核查、持久化和唯一终态分别处理。停止保留部分内容，断线恢复同 run，保存失败不把历史标成功。表格/图表横滚限于自身容器，支持键盘、中文 IME、aria-live 活动和减少动画。

## 样式与发布

index.css 定义唯一主题变量和正文 fs-prose，按用途拆分的 CSS 管公共组件，ChatDesign.module.css 管对话布局。语义色与字体见[Token 说明](src/styles/tokens.md)，修改遵循现有设计合同，不另建主题。

构建生成 `app-version.json`，发布时与实际镜像绑定。Service Worker 缓存静态资源，导航优先访问网络。`/api/` 由浏览器直接请求，离开页面和超时可取消在途请求。验收生产构建时，在行情加载期间刷新并核对导航、字体加载和登录回跳。HTTP/SSE、产物与恢复合同见[事件合同](../docs/execution-event-contract.md)、[图表规范](../docs/REPORT_CHART_SPEC.md)与[运行手册](../docs/11_PRODUCTION_RUNBOOK.md)。

## 图表与流式执行维护

`components/SmartChart.ts` 保留公共导入入口。`components/charts/smart/` 分别维护类型、解析、来源、基础图表、行情图、比较、估值和渲染，`options.ts` 的类型映射覆盖全部图表类型。ECharts 引擎按需加载。

SSE 的原生事件投影、兼容分派和读取边界集中在 `api/sse.ts`，重连由 `api/domains/chat.ts` 按 run 和游标管理。`useChatStream.ts` 负责会话作用域、请求快照与权威交付恢复。浏览器测试截图写入 `frontend/test-results/` 或 `.omx/artifacts/`，历史文档证据保持原日期。

构建使用 Vite 8 与原生 Rolldown，测试使用 Vitest 5，Lint 使用 ESLint 10。TypeScript 维持 OpenAPI 生成器支持的 5.9；Tailwind 保持现有 3.4 样式合同。依赖以 npm 锁文件为准。
