# pi-ai 基础协议与 QuickJS 兼容性验证

日期：2026-12-12  
环境：NSH 0.9.0（QuickJS 0.9.0 headless engine）、pi-ai 1.10.0、Windows x64。本次只增加依赖补丁和验证测试，未改动产品请求路径。

## 结论

pi-ai 1.10.0 提供 **11 个文本基础协议**、44 个已知 provider，以及 3 个图片协议和 6 个分类器协议。当前要迁移的四类渠道都能在 QuickJS 中运行并正确解析文本与工具调用：

| 现有渠道 | 对应 pi-ai 协议 | 文本流 | 工具调用 |
| --- | --- | --- | --- |
| DeepSeek、OpenAI-compatible | `openai-completions` | 通过 | 通过 |
| OpenAI Responses | `openai-responses` | 通过 | 通过 |
| Anthropic Messages | `anthropic-messages` | 通过 | 通过 |
| Gemini | `google-generative-ai` | 通过 | 通过 |

但有一个**构建期阻塞**和一个**非目标协议的打包限制**：

1. `pi-ai` 的 `utils/provider-env.js` 在 Bun 环境回退中静态 `require("node:fs")`。NSH 打包器会解析该引用，直接报 `nsh has no module node:fs`，导致连 lazy 模块都无法打包。把该回退函数改为返回 `undefined` 后，11 个协议全部能注册、加载。这是 Bun 专用回退，删除不影响 Node/QuickJS 行为。
2. `bedrock-converse-stream` 用运行期变量 `import()` 加载实现，NSH 打包器只允许已注册模块，运行时报找不到模块；需要静态导入并用 `setBedrockProviderModule()` 覆盖。Bedrock 不在本次四类渠道内。

## 补丁涉及的功能

`provider-env.js` 的 `getProviderEnvValue(name, env)` 负责解析 pi-ai 内置 provider 的**环境配置和凭据**，顺序为：显式 `options.env` → `process.env` → Bun 的 `/proc/self/environ` 回退。它被 OpenAI/Responses、Google、Anthropic 等适配器用来读取 API key 和 provider 级配置（如 `OPENCODE_API_KEY`、`GEMINI_API_KEY`、区域/代理相关变量），**不参与**模型目录、消息转换或流式解析。

`getBunSandboxEnvValue` 只在 `process.versions.bun` 且进程环境为空时使用；NSH/Node 运行不会进入。补丁把它改为直接返回 `undefined`，因此：

- 删除静态 `require("node:fs")`，NSH 打包器可以解析；
- Node 和 NSH 的 env 解析行为不变；
- 若未来在 Bun 编译沙箱里运行 Langnext，这个回退会失效；当前不需要这个场景。

补丁文件是 `patches/@earendil-works__pi-ai@1.10.0.patch`，由 `pnpm-workspace.yaml` 的 `patchedDependencies` 应用；`src/modules/agent/pi-ai-patch.test.ts` 在 QuickJS 中重新导入 `compat` 验证补丁生效。升级 pi-ai 时需要重新生成补丁。
## 协议清单（pi-ai 1.10.0）

`KnownApi` 文本协议（11 个）：

- `openai-completions`
- `openai-responses`
- `azure-openai-responses`
- `openai-codex-responses`
- `anthropic-messages`
- `google-generative-ai`
- `google-vertex`
- `google-interactions`
- `mistral-conversations`
- `bedrock-converse-stream`
- `pi-messages`

另有：`KnownImageApi` 3 个（`openrouter-chat-images`、`openrouter-images`、`pi-image`），`KnownClassifierApi` 6 个（`typesafe-system-one`、`cloudflare-workers-ai-system-one`、`llama-cpp-classify`、`openai-decisions`、`pi-decision` 等）。`KnownProvider` 共 44 个，包含 `openai`、`anthropic`、`google`、`google-vertex`、`deepseek`、`opencode`、`opencode-go` 等。

## 验证方法

在 NSH headless 测试引擎（QuickJS）中动态导入 `@earendil-works/pi-ai/compat`，调用 `registerBuiltInApiProviders()`，然后逐个协议执行：

- **传输路径**：用假 `fetch` 返回 500 JSON，确认 `streamSimple()` 能构造 SDK、注入 `options.fetch`、消费事件并以 error 结束。
- **成功解析**：用假 `fetch` 返回 200 SSE，分别喂入 OpenAI Chat、OpenAI Responses、Anthropic Messages、Gemini 的最小响应，断言解析出的文本为 `Hi`。
- **工具调用**：同样四种协议各喂入一个 `translate_segment` 调用，断言 `toolcall_end` 的 name 与 arguments 正确。

所有测试都在 QuickJS 中运行，未开真实网络。详细 fixture 探针验证后已删除；`src/modules/agent/pi-ai-patch.test.ts` 作为补丁守卫保留，验证完整 `compat` 入口仍能在 QuickJS 中加载。

## 结果

| 协议 | 模块加载 | 500 传输 | 文本解析 | 工具调用 | 备注 |
| --- | --- | --- | --- | --- | --- |
| `openai-completions` | 通过 | 通过 | 通过 | 通过 | OpenAI Chat / DeepSeek |
| `openai-responses` | 通过 | 通过 | 通过 | 通过 | OpenAI |
| `anthropic-messages` | 通过 | 通过 | 通过 | 通过 | Anthropic |
| `google-generative-ai` | 通过 | 通过 | 通过 | 通过 | Gemini |
| `google-vertex` | 通过 | 通过 | 未测 | 未测 | 与 Gemini 共用部分适配 |
| `mistral-conversations` | 通过 | 通过 | 未测 | 未测 | |
| `azure-openai-responses` | 通过 | 通过 | 未测 | 未测 | |
| `pi-messages` | 通过 | 通过 | 未测 | 未测 | |
| `openai-codex-responses` | 通过 | 运行到 token 解析 | 未测 | 未测 | 需要 OAuth/账号信息 |
| `google-interactions` | 通过 | 运行到凭据检查 | 未测 | 未测 | 需要 provider env 凭据 |
| `bedrock-converse-stream` | 通过 | 运行期动态 import 失败 | 未测 | 未测 | 需静态模块覆盖，非目标渠道 |

关键证据（详细 fixture 探针为临时文件，验证后已删除）：

- 无补丁时：懒加载的 openai-completions 与完整 `compat` 均在打包阶段失败，错误为 `utils/provider-env.js: nsh has no module node:fs`。
- 补丁后：临时 `compat` 探针在 QuickJS 中列出全部 11 个协议；临时 `protocols` 探针中 8 个协议收到假 500，`openai-codex-responses`/`google-interactions` 运行到凭据阶段，Bedrock 在动态 import 处失败。
- 临时 `success` 探针四协议文本均通过；临时 `tools` 探针四协议工具调用均通过。
- 保留的 `pi-ai-patch.test.ts` 验证 `pnpm patch` 安装后完整 `compat` 仍能加载。

## 迁移建议

1. **可以迁移四类目标渠道。** 协议解析、SSE、工具调用和错误路径都已在 QuickJS 中跑通。
2. **pi-ai 补丁已加入。** `patches/@earendil-works__pi-ai@1.10.0.patch` 去掉 `provider-env.js` 的 Bun 专用 `node:fs` 回退；如果上游修复，删除本地补丁与 `patchedDependencies` 条目。NSH 若以后原生支持 `node:fs`，也可以从框架层移除这个补丁。
3. **保留应用 HTTP 边界。** pi-ai 的 `StreamOptions` 支持 `fetch`、`headers`、`identity`（`dist/types.d.ts:55-90`），把 `services/http.ts` 的 fetch 包装注入即可保留日志脱敏、错误分类和代理设置。迁移不需要直接使用 `globalThis.fetch`。
4. **按协议映射渠道。** 现有渠道的 `adapterId` 映射到 pi-ai 的 `api`：DeepSeek/OpenAI-compatible → `openai-completions`，OpenAI → `openai-responses`，Anthropic → `anthropic-messages`，Gemini → `google-generative-ai`。先做适配层，不要一次性替换所有渠道。
5. **Bedrock 暂缓。** 若以后需要，静态导入 `bedrock-converse-stream` 并调用 `setBedrockProviderModule()`，同时评估 AWS SDK 的体积和 QuickJS 运行路径。
6. **下一步验证：** 用真实 opencode-go / DeepSeek key，让 pi-ai 内置 provider 直连（包括 `x-opencode-session`），确认真实网络、取消、usage 和工具轮次；再测发布包体增量。本次只验证 QuickJS 兼容与协议解析，未验证真实 provider 网络。

## 未验证

- 真实网络请求、真实 provider 差异、流式取消与超时（本次全部用假 fetch）。
- `google-vertex`、`mistral-conversations`、`azure-openai-responses`、`pi-messages` 的成功响应解析。
- 图片协议与分类器协议。
- 引入 pi-ai 全量协议后的发布包体积与启动影响。
