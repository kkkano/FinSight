# 模型与上市公司图标来源

## 模型品牌

所有第三方 SVG 品牌图标均来自 MIT 许可的上游公开矢量图标库 `@lobehub/icons-static-svg@1.107.0`（`https://www.npmjs.com/package/@lobehub/icons-static-svg`），本地保留静态资源以兼容离线/内网部署与明暗主题对比度。

| 本地文件 | 上游源文件 | 许可协议 | 前后端映射键 |
| --- | --- | --- | --- |
| `stepfun.png` | 阶跃星辰官方静态资源（项目既有资源） | — | `step-*` / `stepfun` |
| `openai.svg` | `@lobehub/icons-static-svg@1.107.0/icons/openai.svg`（加 `#10A37F` 圆角底板） | MIT | `gpt-*` / `chatgpt` / `o1` / `o3` / `o4` / `openai` |
| `anthropic.svg` | `@lobehub/icons-static-svg@1.107.0/icons/claude-color.svg` | MIT | `claude*` / `anthropic` |
| `deepseek.svg` | `@lobehub/icons-static-svg@1.107.0/icons/deepseek-color.svg` | MIT | `deepseek*` |
| `gemini.svg` | `@lobehub/icons-static-svg@1.107.0/icons/gemini-color.svg` | MIT | `gemini*` / `google` |
| `qwen.svg` | `@lobehub/icons-static-svg@1.107.0/icons/qwen-color.svg` | MIT | `qwen*` / `dashscope` / `alibaba` |
| `xai.svg` | `@lobehub/icons-static-svg@1.107.0/icons/xai.svg`（加 `#18181B` 圆角底板） | MIT | `grok*` / `x.ai` / `xai` |

映射见 [model_selection.py](../../../backend/services/model_selection.py) 与 [modelIconUtils.ts](../../src/components/settings/modelIconUtils.ts)。

## 公司标志

`public/company-icons/` 收录 AAPL、MSFT、NVDA、GOOGL、TSLA、AMZN、META 的 PNG。它们通过行情目录 `/api/market/logo/{symbol}` 获取，GOOG 复用 GOOGL。静态文件随前端构建发布，更新品牌时需要重新取图、核对、构建。公司标志的权利归相应权利人。

其余股票请求同一后端接口。服务端按标的从 Financial Modeling Prep 的 `image-stock` 或公司资料接口获取并缓存图片。加载失败时显示通用楼宇图标。详见 [行情目录](../../../backend/services/ticker_directory.py)、[URL 映射](../../src/api/marketDirectory.ts) 和 [TickerLogo](../../src/components/common/TickerLogo.tsx)。
