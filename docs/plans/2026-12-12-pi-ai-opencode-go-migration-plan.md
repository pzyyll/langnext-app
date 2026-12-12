# Opencode Go 渠道与 pi-ai 迁移计划

日期：2026-12-12  
状态：计划，待实施  
前置验证：[pi-ai 协议与 QuickJS 兼容性](../analysis/2026-12-12-pi-ai-protocols-quickjs.md)、[pi-ai 补丁](../../patches/@earendil-works__pi-ai@1.10.0.patch)

## 目标

1. 新增 **Opencode Go** 渠道，直接使用 pi-ai 的 `opencode-go` provider，不再经应用自建的 OpenAI-compatible 请求层。
2. 该渠道支持文本翻译（快速翻译、AI 预设）和文档 Agent 的工具调用，包含 `x-opencode-session` 头、取消、错误与用量映射。
3. 以此渠道为样板，按协议逐步把现有 OpenAI、DeepSeek、Anthropic Messages、Gemini 渠道迁移到 pi-ai；未迁移渠道保持原路径。

不在本次范围：Bedrock、Codex OAuth、Google Interactions、图片与分类器协议；真实联网费用需另行确认。

## 现状

- 渠道与模型：`ProviderChannel`、`ProviderModel` 由 [models 存储](../../src/features/models/store.ts) 管理；`resolveSavedModelRequest()` 把模型解析成连接信息。
- 协议：`src/modules/ai/protocols/*` 实现 OpenAI Chat、OpenAI Responses、Anthropic、Gemini；provider 定义在 `src/modules/ai/providers/*`，由 [AI 集成](../../src/integrations/ai/index.ts) 注册。
- Agent：`src/modules/agent/model.ts` 把应用模型注册成 pi-ai 的自定义 provider（`langnext`），但协议解析仍走应用自己的 `openai-chat/agent.ts`。
- 预设：`src/features/quick-translate/translate.ts` 走应用 `aiClient.streamText`，与 Agent 是两条路径。
- pi-ai 1.10.0 已加补丁，`opencodeGoProvider()`、OpenCode Go 模型目录和 `x-opencode-session` 已在 QuickJS 中验证；`src/modules/agent/pi-ai-opencode.test.ts` 是当前守卫测试。

## 关键设计

### 1. 渠道模型

- 新 provider 类型 `opencode-go`，定义在 `src/modules/ai/providers/opencode-go/definition.ts`：默认 base URL `https://opencode.ai/inference/go/openai/v1`，默认/允许协议取 pi-ai 模型自身的 `api`（`openai-completions`、`openai-responses`、`anthropic-messages`、`google-generative-ai`）。
- `catalogProviderId: "opencode-go"`；模型列表来自 pi-ai 内置目录，不请求网络。
- 模型记录：每个 pi-ai 模型写入 `modelKey`、`sourceAdapterId = model.api`、`apiTypeOverride = model.api`、上下文/最大输出/能力；不从 models.dev 目录补齐。
- 渠道新增持久化字段 `backend: "legacy" | "pi-ai"`。`opencode-go` 创建时固定为 `pi-ai`；现有渠道默认 `legacy`，迁移时逐渠道切换。该字段先不出现在 UI，避免用户误选。
- 凭据沿用现有安全存储；`OPENCODEGO_KEY` 只用于测试手工导入，不在应用运行时读取 `.env`。
- UI：新增 provider 卡、图标、`models.preset.opencodeGo` 中英文文案；Base URL 固定，协议按模型只读展示，凭据仍可编辑/替换。

### 2. pi-ai 运行时封装

新增 `src/modules/ai/pi-ai/`：

- `client.ts`：从 `opencodeGoProvider()` 或后续 provider 工厂取得 `Provider`，按 `model.api` 调 `provider.streamSimple/stream`。
- `fetch.ts`：把 `services/http.ts` 的 fetch 边界适配成标准 `fetch`；pi-ai SDK 通过 `StreamOptions.fetch` 注入，保留日志、脱敏、代理与超时。不得直接使用 `globalThis.fetch`。
- `session.ts`：为每个 Agent 会话/任务生成稳定 `sessionId`，传给 `StreamOptions.sessionId`；预设/一次性翻译每次请求生成 UUID。
- `errors.ts`：pi-ai `AssistantMessage.errorMessage`、HTTP 状态和 SDK 异常映射到 `ProviderProtocolError` 分类。
- `usage.ts`：把 pi-ai `usage`（含 reasoning、cache）映射到应用用量记录。
- `models.ts`：读取 pi-ai 内置模型目录，生成 `ProviderModel`；升级 pi-ai 后同步刷新。

`compat` 入口只用于临时验证；正式代码使用 `Provider`/`Models` API，避免依赖已标注废弃的 compat。

### 3. Agent 路径

- `createAgentModel()` 增加 `backend` 分支：`pi-ai` 时不再注册应用自定义 provider，而是把 `opencodeGoProvider()` 放进 `createModels()`，让 pi-durable Harness 直接调用 pi-ai 的 `streamSimple`。
- Harness 的工具调用消费逻辑不变：pi-ai 产生 `toolcall_*` 事件和 `done.reason = "toolUse"`，现有 `AgentChatAssembler` 只用于 legacy 分支。
- `sessionId` 取会话/任务的稳定 ID；`apiKey` 取渠道凭据；`identity` 可选传应用标识，但 `x-opencode-session` 必须来自 `sessionId`。
- 取消、超时、错误走 pi-ai 的 `signal`/`timeoutMs`，映射后仍返回现有失败码。

### 4. 预设与快速翻译

- 新增统一的 `ModelGateway`（或等价接口）：`legacy` 走现有 `aiClient.streamText`，`pi-ai` 走 pi-ai provider。
- `translateWithPreset` 的 AI 分支只调用 gateway；DeepL/DeepLX/Google 引擎保持不变。
- 预设的模型链、模板、成本/用量展示沿用现有数据；pi-ai 只替换底层请求与流式解析。

## 实施阶段

### 阶段 0：准备（0.5 天）

- [ ] 保留并提交 `pi-ai` 补丁；把 `pi-ai-opencode.test.ts` 扩展为会话头、文本、工具调用三项守卫。
- [ ] 设计并迁移 `ProviderChannel.backend` 字段（存储、连接快照、`resolveSavedModelRequest` 返回值），默认 `legacy`。
- [ ] 建立 `src/modules/ai/pi-ai/` 骨架与 fetch 适配器；先用假 fetch 测文本、错误、取消。

### 阶段 1：Opencode Go 纵向切片（1–2 天）

边界：只新增 provider 与 `pi-ai` 后端，不改现有渠道默认行为。

- [ ] 新增 `providers/opencode-go/definition.ts`、`presentation.ts`、图标和中英文文案；在 `src/integrations/ai/index.ts` 注册。
- [ ] 从 pi-ai 内置目录同步模型到渠道；至少包含 `deepseek-v4.1-flash`；模型选择器可显示并启用文本模型。
- [ ] 新增渠道 UI：默认 Base URL 只读、协议按模型只读、凭据编辑；创建后 `backend = "pi-ai"`。
- [ ] `resolveSavedModelRequest` 返回 `backend`；pi-ai 文本客户端接到快速翻译与 AI 预设。
- [ ] Agent 的 `createAgentModel` 支持 pi-ai 分支；用文档 Agent 做工具调用验证。
- [ ] 自动测试：`pi-ai-opencode.test.ts`（会话头/文本/工具）、模型目录、渠道创建、假 fetch 预设；真实桌面测试用测试 key 直连，不经代理。
- [ ] 验收：快速翻译成功、文档 Agent 工具调用成功、取消生效、日志无 key/正文、现有渠道测试全部不变。

### 阶段 2：逐协议迁移（每个协议 0.5–1 天）

顺序按风险和覆盖面：

1. `openai-responses`（现有 OpenAI 渠道）
2. `openai-completions`（DeepSeek、custom/OpenAI-compatible）
3. `anthropic-messages`
4. `google-generative-ai`

每个协议：

- [ ] 渠道编辑里以隐藏开关把 `backend` 切到 `pi-ai`；先内部试用，再作为新渠道默认。
- [ ] 文本、工具、用量、错误、取消与 legacy 逐项对比；保留回退开关。
- [ ] 迁移 AI 预设路径；DeepL/DeepLX/Google 不动。
- [ ] 真实桌面测试：同一 key/模型分别跑 legacy 与 pi-ai，记录输出、延迟、用量和失败分类。

### 阶段 3：统一与清理（1 天）

- [ ] 默认新渠道走 pi-ai；旧渠道在设置里可切回 legacy，保留一个版本。
- [ ] 迁移完成且无回归后，删除对应 `src/modules/ai/protocols/*` 请求实现、`openai-chat/agent.ts` 和 `AgentChatAssembler` 的重复逻辑。
- [ ] 删除兼容分支与 `backend` UI 隐藏逻辑，保留 Bedrock/Codex/Interactions 的明确不支持提示。
- [ ] `mise run verify`、真实模型回归、包体对比后更新分析文档。

## 测试与验收

| 层级 | 内容 | 通过标准 |
| --- | --- | --- |
| QuickJS 单测 | provider 加载、模型目录、会话头、文本/工具/用量/错误/取消 | 全部通过，不依赖真实网络 |
| Headless UI | 创建 Opencode Go、凭据、模型启用、快速翻译假请求 | 请求 URL/头/解析正确 |
| 桌面真实 | `deepseek-v4.1-flash` 直连（无代理）、快速翻译、文档 Agent 工具、取消 | 成功/取消/用量符合预期，日志脱敏 |
| 回归 | 现有 OpenAI/DeepSeek/Anthropic/Gemini 渠道 | 行为不变，`mise run verify` 通过 |
| 包体 | 引入 pi-ai provider/SDK 后的 bundle、安装包、启动 | 记录增量，不推算未测平台 |

## 风险与待确认

- **依赖补丁**：pi-ai 升级需重新生成 `provider-env` 补丁；若上游修复则删除本地补丁。
- **包体**：`opencodeGoProvider()` 会拉入四种协议实现和分类器；阶段 1 先测量，必要时只保留实际使用的协议。
- **模型目录**：使用 pi-ai 内置目录会随依赖升级变化；渠道模型与用户自定义模型如何合并需要在实现前确认。
- **sessionId 稳定性**：`x-opencode-session` 只用于路由/缓存；不能写入用户内容或密钥。
- **错误与隐私**：pi-ai SDK 的错误正文可能含远端文本；映射时必须脱敏，沿用 `services/http.ts` 的私密请求规则。
- **backend 字段**：显式字段比“provider 类型隐含”更适合逐渠道灰度；若不想改存储，需要另定开关方案。

## 完成定义

- 新渠道 Opencode Go 可用 pi-ai 直连，文本与工具调用均通过真实桌面验证。
- 四个现有协议渠道至少各有一个可灰度切换的 `pi-ai` 后端，legacy 可回退。
- 自动测试覆盖协议、会话头、工具、取消、错误与用量；`mise run verify` 通过。
- 分析文档记录真实网络、包体、未测平台与剩余不支持协议。
