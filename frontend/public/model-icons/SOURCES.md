# 模型品牌图标来源说明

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

> 前后端映射逻辑保持一致：[model_selection.py](file:///e:/FinSight/backend/services/model_selection.py#L170-L192) 与 [modelIconUtils.ts](file:///e:/FinSight/frontend/src/components/settings/modelIconUtils.ts#L1-L17)。
