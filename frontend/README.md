# FinSight 前端

更新：2026-12-23。React 19、TypeScript、Vite、Tailwind 与 Zustand。当前布局和研究事件见[设计合同](../DESIGN.md)与[架构](../docs/01_ARCHITECTURE.md)；实际部署与登录验收见运行手册。

## 页面与身份

| 页面 | 边界 |
|---|---|
| Today | 根路径默认入口；个人摘要使用当前登录身份 |
| Dashboard | 真实行情/财务/新闻/技术指标，概览走势支持「曲线 / K线」双模式切换，结构化 Ask AI handoff；主源慢于 2500ms 或缺区时启用显式降级兜底 |
| Chat | 原生研究、自主 TODO 折叠条、图文与 ECharts/安全 SVG 图解混排、图表区间按需扩展、追加/停止/确认/续研、过程/资料/核查抽屉（`ResearchDrawer`）和报告 |
| History | 已保存会话、报告与用户 Prediction/Outcome |
| TrackRecord | 顶部「公开基准 / 我的预测」范围切换；US20 固定公开账本配自定义可搜索标的/分组状态下拉，与个人预测分开统计 |
| Welcome/Login | 纯黑/纯白高对比居中欢迎页，采用新版橙蓝斜切 F/S 矢量 Logo 与三栏核心能力 SVG 示意图（独立记忆主题，含存储容错）；支持 GitHub/邮箱登录与直接看行情入口 |
| `/share/r/:token` | 公开、只读、字段受限的分享报告 |

Chat/History 使用真实认证。body、session 和缓存不能覆盖服务端 owner；切账号清理会话、资料和临时模型凭据，同账号令牌刷新保留自己的有效状态。认证夹具只用于确定性集成测试，不证明线上 OAuth 或跨账号隔离通过。

## 数据流与目录

```mermaid
flowchart LR
    PAGE[页面和组件] --> DOMAIN[分域 API 和查询]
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
| `components/welcome/`、`constants/brand.ts` | 欢迎页矢量能力图解、认证入口与统一品牌 Logo/Favicon 版本化路径 |
| `components/ChatInput.tsx`、`hooks/useChatStream.ts` | 输入、报告模式、受理与运行生命周期 |
| `components/chat/`、`components/chat/charts/` | 正文与产物穿插时间线、单行折叠活动、`ResearchDrawer`、`ResearchArtifactView`、`SvgArtifactView` 与 `svgTheme` 令牌映射 |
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

Node.js 26（CI 与镜像构建使用 26，本地已验证 24.14.1），使用当前 npm 锁文件。

```bash
npm ci
npm run dev
npm run test:unit
npm run lint
npm run build
npm run test:e2e
```

Playwright 配置自行启动 `127.0.0.1:4273`；本机有 Edge 可设置 `PLAYWRIGHT_CHANNEL=msedge`。按变更运行相关测试；完整模型质量与真实用户验收另见[评测说明](../tests/agent_eval/README.md)。不沿用旧日期 audit 数量声明当前依赖安全。

VITE_API_BASE_URL 和 Supabase 公开项目 URL/publishable key 可进入前端；服务端模型 key、worker token、数据库 DSN、Supabase secret/service role key 留在服务器。自定义模型 key 仅在页面/请求内存，不能写 localStorage、消息或公开请求。

正文首增量、工具活动、正文完成、核查、持久化和唯一终态分别处理。停止保留部分内容，断线恢复同 run，保存失败不把历史标成功。表格/图表横滚限于自身容器，支持键盘、中文 IME、aria-live 活动和减少动画。

## 样式与发布

index.css 定义唯一主题变量和正文 fs-prose，按用途拆分的 CSS 管公共组件，ChatDesign.module.css 管对话布局。语义色与字体见[Token 说明](src/styles/tokens.md)，修改遵循现有设计合同，不另建主题。

构建生成 app-version.json，发布与实际镜像绑定，构建成功不等于上线。HTTP/SSE/产物、恢复和发布门槛见[事件合同](../docs/execution-event-contract.md)、[图表规范](../docs/REPORT_CHART_SPEC.md)与[运行手册](../docs/11_PRODUCTION_RUNBOOK.md)。

## 图表与流式执行维护

`components/SmartChart.ts` 保留公共导入入口。`components/charts/smart/` 分别维护类型、解析、来源、基础图表、行情图、比较、估值和渲染，`options.ts` 的类型映射覆盖全部图表类型。ECharts 引擎按需加载。

SSE 的原生事件投影、兼容分派和读取边界集中在 `api/sse.ts`，重连由 `api/domains/chat.ts` 按 run 和游标管理。`useChatStream.ts` 负责会话作用域、请求快照与权威交付恢复。浏览器测试截图写入 `frontend/test-results/` 或 `.omx/artifacts/`，历史文档证据保持原日期。

构建使用 Vite 8 与原生 Rolldown，测试使用 Vitest 5，Lint 使用 ESLint 10。TypeScript 维持 OpenAPI 生成器支持的 5.9；Tailwind 保持现有 3.4 样式合同。依赖以 npm 锁文件为准。
