# opencode-go 真实请求验证

日期：2026-12-13。使用主目录 `.env` 中的 `OPENCODEGO_KEY`（未写入本文件、未记录请求头或完整响应），模型 `deepseek-v4.1-flash`，通过 pi-ai 内置 `opencode-go` provider 直连。

## 结果

| 项目 | 结果 |
| --- | --- |
| 端点 | `https://opencode.ai/inference/go/openai/v1/chat/completions`，HTTP 200，`text/event-stream` |
| 文本 | 返回 `OK`；usage input 40 / output 11 / reasoning 8 / total 51 |
| 取消 | 发出请求后 100 ms abort，115 ms 内得到 `aborted`，无文本输出 |
| 工具轮次 | 第一轮 `toolUse`：`add(a=2,b=3)`；两轮请求都携带 1 个工具；第二轮返回 `5` |

两次工具请求均由 pi-ai 的 `opencode-go` provider 注入 `x-opencode-session`，未手工修改产品代码或代理。

## 复现方式

验证脚本运行时从 `.env` 读取环境变量，不落盘 key；只打印端点、状态、事件类型、模型、文本和 usage。可用 Node ESM 直接调用：

```js
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
```

工具轮次必须先把 `{ messages, tools }` 交给 `normalizeContext()`，再传给 provider；直接给 `provider.streamSimple` 传原始 `context.tools` 会被忽略。

## 注意

- 这是对 pi-ai 内置 provider 的真实验证，不是应用通用 OpenAI-compatible 通道。opencode-go Go 端点要求 `x-opencode-session`；应用当前通用通道不会发送该头，正式接入仍需内建 opencode-go provider 或通道自定义请求头能力。
- 临时代码和脚本已删除；仓库不包含 key、session id 或请求正文。