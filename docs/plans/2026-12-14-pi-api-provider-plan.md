# 统一 Pi API、简化渠道注册并接入 OpenCode Go

**目标：** 用 Pi 原生 `Api` 贯通渠道配置、模型发现、普通生成和 Agent。以 OpenCode Go 验证：新增已支持的渠道只需提供渠道定义、展示和注册，不改共享生成逻辑。

**依据：** `main` 的 `5bc99eb0`、此前讨论的渠道注册与 API 统一方案、[模型配置与推理等级约定](2026-12-13-pi-ai-fix-plan.md)、[推理映射复验](../analysis/2026-12-13-pi-ai-rework-verification.md)、[OpenCode Go 直连记录](../analysis/2026-12-13-opencode-go-real-verification.md)。后者是 SDK 验证，不能替代应用验收。

**假设：** 保留已有「使用渠道默认」语义。Go 使用内置对话目录初始化，按模型保存原生 API；本轮没有核实到可验证账号权限的 Go 模型列表接口，不假定存在。应用处于 Demo 阶段，不迁移旧记录，不保留双读或旧 ID 别名。

**架构：** Langnext 管理渠道实例、配置、发现、凭据及 HTTP 边界。渠道定义只注册一次，关联按需实例化的 Pi 工厂；同一个 `Api` 值用于设置、路由和 Pi 调用。Pi 负责生成，Langnext 仅保留标准 Gemini Interactions 的自定义 API。

**技术栈：** TypeScript、NSH QuickJS、`@earendil-works/pi-ai` 和 `@earendil-works/pi-durable` 1.10.0、SQLite、`nsh/test`、`mise`。不引入 Node 运行时，不升级 SDK。

---

## 关键约定

### 一个 API 标识

| 旧协议 ID（只用于定位迁移点） | 最终 `Api` | 展示名 |
| --- | --- | --- |
| `openai-compatible` | `openai-completions` | OpenAI Chat Completions |
| `openai-responses` | `openai-responses` | OpenAI Responses |
| `anthropic` | `anthropic-messages` | Anthropic Messages |
| `gemini-v1beta` | `google-generative-ai` | Google GenerateContent |
| `gemini` | `gemini-interactions` | Gemini Interactions |

- 直接从 `@earendil-works/pi-ai` 导入 `Api`，不新增 `LangnextApi` 联合类型、别名或运行时翻译表。`Api` 允许任意字符串，所以仍须验证应用有可执行实现、渠道允许此 API、当前操作受支持。
- `anthropic`、`gemini` 仍是渠道类型 ID。`google` 仍可作为目录标识。禁止全仓字符串替换；模型 ID、渠道 ID、API、UI 文案和供应商路径不是同一个概念。
- `gemini-interactions` 是应用已有的 API Key + `/v1/interactions`；Pi 的 `google-interactions` 使用 OAuth + `interactions:createPerUserQuota`。不可替换、混用凭据或扩大 Agent 支持范围。

### 配置、发现、执行各自负责什么

| 对象 | 最终约定 |
| --- | --- |
| `ProviderDefinition` | `supportedApis`、`defaultApi`、`defaultBaseUrl`、发现策略、可选 `createPiProvider` 和地址策略。`catalogProviderId` 仅供 `models.dev` 查询，不再用它反查 Pi 工厂。 |
| 渠道及连接快照 | `adapterId` 改为 `defaultApi`。保留本地实例 ID、`presetId`、凭据引用、地址与 HTTP 确认策略。 |
| 已保存模型 | 用 `apiOverride: Api \| null` 替代 `apiTypeOverride`，移除只记录发现来源的 `sourceAdapterId`。`null` 表示动态跟随渠道；有效 `api = apiOverride ?? channel.defaultApi`。请求只携带有效 `api`。 |
| 初始化 | 原有渠道保留默认继承行为。按模型路由的渠道（Go）自动发现和手动添加时，把匹配的 Pi `model.api` 写入 `apiOverride`，即使与渠道默认相同。用户明确选择其他 API 或跟随默认时尊重其选择。目录外模型按用户选择或渠道默认初始化。 |
| 重新同步 | 按渠道实例 ID 和模型 ID 合并。只初始化新增行，保留已有 API 选择、模型限制、能力、启用状态、推理快照和自定义表。不能把用户清空的覆盖再次填回。 |
| 执行 | 已保存事实是可配置参数的唯一来源；Pi 提供协议实现、兼容约束和地址信息。切换 API 不得重置模型事实。主备模型按本地 ID 独立选择等级，`Default`、显式 `off` 及非同值映射语义不变。 |

保留继承是为了不删除 `src/features/models/logic.test.ts` 和 `channels.test.tsx` 已验证的用户操作。既不新增“用户是否编辑过”的标志，也不同时保存两个有效 API 值。不要恢复上一提交已移除的预设温度、输出上限控件。

## 文件与公开验收入口

以下路径相对仓库根目录。新文件由相应阶段创建；其他文件先读再改，按实际引用迁移，不另建平行实现。

| 阶段 | 主要文件 | 验收入口 |
| --- | --- | --- |
| 1 | `src/modules/ai/contracts/protocol.ts`、`src/modules/ai/runtime/pi-model.ts`、`src/modules/ai/runtime/thinking-levels.ts`、`src/modules/agent/model.ts` | `AiClient` 和 `createAgentModel()` 接受原生值，拒绝未接入值 |
| 2 | `src/modules/ai/contracts/channel.ts`、`src/modules/ai/contracts/model.ts`、`src/modules/ai/contracts/provider.ts`、`src/features/models/`、`src/framework/integrations/contracts.ts` | 渠道编辑、模型重载、`resolveSavedModelRequest()`、预设及恢复指纹 |
| 3 | `src/modules/ai/runtime/client.ts`、`src/modules/ai/runtime/http.ts`、`src/modules/ai/protocols/` → `src/modules/ai/discovery/` | `testConnection()`、`discoverModels()`、`resolveModelFacts()` |
| 4 | `src/integrations/ai/index.ts`、`src/framework/integrations/registry.ts`、`src/modules/ai/runtime/registry.ts`、`src/modules/ai/runtime/pi-providers.ts`、`src/modules/ai/providers/` | `initializeAiModules()`、隔离注册表、官方与自定义地址分派 |
| 5 | `src/modules/ai/runtime/route.ts`、`src/modules/ai/ui/labels.ts`、`src/modules/ai/ui/connection-fields.tsx`、`src/modules/ai/ui/contracts.ts` | API 选择器、能力校验与真实发送目标一致 |
| 6 | `src/modules/ai/runtime/pi-generation.ts`、`src/modules/ai/runtime/pi-fetch.ts`、`src/features/quick-translate/translate.ts`、`src/features/document-translation/` | 同任务会话复用、任务隔离、多轮工具调用与恢复 |
| 7 | 新增 `src/modules/ai/providers/opencode-go/definition.ts`、`src/modules/ai/providers/opencode-go/presentation.ts`；注册入口及 `locales/en.yml`、`locales/zh-CN.yml` | 从添加 Go 渠道到四种 API 出站、普通翻译及 Agent |

## 实施顺序

按 1 → 7 实施。阶段 3 先用现有工厂验证发现接口，阶段 4 再切换工厂来源。阶段 6 使用隔离注册的 Go 定义验证共享行为；阶段 7 才将定义接入生产注册表。每阶段按 `/tdd` 做纵向小改动。每次先写一个入口行为测试，用该小节命令记录预期失败，再最小实现并重跑同一命令。纯重命名和已有行为以原测试为保护，不人为制造失败。测试使用隔离存储和 HTTP 边界，不以 `Provider.getModels()` 成功、编译通过或断言内部函数被调用代替产品验收。

### 1. 统一 API 值，保住现有五条生成路径

- [ ] **先失败：** 在 `src/modules/ai/runtime/client.test.ts` 通过新 ID 调用一条 Chat 请求，确认旧实现拒绝原生值。依次覆盖上表五条路径，检查 URL、认证类型、API 请求体、流式终态和调用次数。对未接入的 `google-interactions` 要求 `invalid_request`、零请求。
- [ ] **实现：** 先替换标识值和 `ProtocolId` 类型，更新 `src/modules/ai/protocols/` 的定义 ID、现有五个渠道定义、测试夹具及消费者。`apiBinding()` 直接按 Pi `Api` 分派，不再返回另一个名称。自定义 API 复用 `GEMINI_INTERACTIONS_API`。保留 `stream`、`streamSimple`、单 JSON 兼容、取消、错误归类、拒答与截断校验。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`。Agent 仍拒绝 `gemini-interactions`，其余已支持路径传入的 API 与实际 Pi `model.api` 相同。

### 2. 统一保存字段和消费链

- [ ] **先失败：** 在 `src/features/models/logic.test.ts` 和 `src/features/models/channels.test.tsx` 用新结构验证：继承模型随渠道默认变化；显式模型不变；清除覆盖后恢复跟随。重载、再同步后仍如此。检查未支持的 API 不会被静默改成 Chat。
- [ ] **实现：** 按配置表迁移 `channel-draft.ts`、`model-collection.ts`、`model-helpers.ts`、`store.ts`、`types.ts`、`host-models.ts`、模型弹窗、列表和 `editor/`。仅保留一个有效 API 解析函数。迁移 `protocolId → api`、`allowedProtocolIds → supportedApis`、`defaultProtocolId → defaultApi`。`catalogProtocolId` 在阶段 3 移除，不新建同义字段。
- [ ] **贯通：** 同步 `src/framework/integrations/model-chain.ts`、`src/features/presets/model-choices.ts`、`src/features/dictionary/lookup.ts`、`src/integrations/dictionary/channels/ai.tsx`、`src/features/ocr/host.ts`、`src/features/document-translation/agent/recovery.ts` 和 `src/features/document-translation/agent/__tests__/probe-app.tsx`。预设依然只绑定模型 ID 和等级；恢复指纹纳入有效 API，不含密钥或会话 ID。API 改变后恢复返回 `configuration`，零请求。
- [ ] **验证：** `mise run test-file -- src/features/models/logic.test.ts`、`mise run test-file -- src/features/models/channels.test.tsx`、`mise run test-file -- src/features/models/host-models.test.ts`、`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。只用新测试数据，不清空真实用户库。

### 3. 从生成 API 中拆出模型发现和连接测试

- [ ] **先失败：** 在 `src/modules/ai/runtime/client.test.ts` 验证同一发现策略可供多个生成 API 使用。DeepSeek 选 Messages 时，目录仍请求一次 `https://api.deepseek.com/models`，生成走 `/anthropic/v1/messages`。内置目录模式应零网络返回模型，不能报告连接成功。
- [ ] **远程策略：** 新增 `src/modules/ai/contracts/discovery.ts`。将现有目录逻辑提取到 `src/modules/ai/discovery/openai.ts`、`src/modules/ai/discovery/anthropic.ts`、`src/modules/ai/discovery/google.ts`。OpenAI Chat 和 Responses 共享目录；两种 Gemini API 共享 Google 目录。保留原始分页、去重、认证、路径前缀、取消和错误清理。远程发现失败时保留原模型及错误状态，不自动切换为内置列表。自定义渠道根据所选 API 选择已有发现函数，不把协议字符串当 URL。
- [ ] **内置策略：** 新增 `src/modules/ai/discovery/builtin.ts`，只读当前工厂 `getModels()` 的对话模型，排除不在 `supportedApis` 和应用可执行集合内的项。不导入分类器、图像生成目录或其他渠道。内置与远程结果共用 `src/modules/ai/runtime/model-metadata.ts`；手动添加也走 `resolveModelFacts()`。远端定义可用 ID，内置模式只代表 SDK 已知 ID。按渠道精确匹配 Pi 数据，缺项再用 `models.dev`，保留现有未知模型规则。
- [ ] **连接测试：** 远程渠道继续用现有只读目录请求验证；内置渠道没有已核实的无费用探测时不提供“测试连接”，直接调用 `testConnection()` 也不得返回成功。`src/features/models/editor/controller.ts`、`editor/channel-editor.tsx` 将此时的拉取操作标记为“导入内置模型”，说明未验证账号权限。不能以生成请求暗中测密钥。检查草稿与已保存渠道两条路径。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/features/models/models.test.tsx`。目录专用测试由 `src/modules/ai/protocols/protocols.test.ts` 迁至新建 `src/modules/ai/discovery/discovery.test.ts`，运行 `mise run test-file -- src/modules/ai/discovery/discovery.test.ts`。阶段 4 将本阶段的内置策略接到正式工厂。

### 4. 渠道定义持有 Pi 工厂，消除第二份渠道名单

- [ ] **先失败：** 在 `src/modules/ai/runtime/registry.test.ts` 使用隔离注册表注册一个附带真实 Pi 工厂的测试渠道。不编辑 `pi-providers.ts` 的渠道名单，仍应能读取目录并发送到该定义允许的地址。重复 ID、空 API 列表、默认 API 不在支持列表、未接入的 API 都应在注册校验时拒绝。
- [ ] **实现：** 在 `ProviderDefinition` 关联可选的 `createPiProvider`、发现策略、原生 API 初始化策略和必要的同源地址规则。`src/modules/ai/providers/{openai,anthropic,deepseek,gemini}/definition.ts` 分别按子路径引入对应工厂；`custom/definition.ts` 无官方工厂。不要导入 `providers/all`。工厂延迟创建，缓存按定义隔离；不缓存凭据、可变用户模型或会话状态。
- [ ] **统一入口：** `src/framework/integrations/registry.ts` 为生产注册源。`src/modules/ai/runtime/registry.ts` 保留薄适配和隔离测试能力，复用同一校验。`pi-providers.ts` 删除 `ROUTES` 和 `google → gemini` 反查；目录、手动添加、模型约束和执行都从实际注册定义取工厂。`src/modules/ai/runtime/thinking-levels.ts` 不再为目录查询临时改写 Chat 或 Interactions 的 API。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/registry.test.ts`、`mise run test-file -- src/framework/integrations/registry.test.ts`、`mise run test-file -- src/app/ai-setup.test.ts`、`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。同名网关不得切回官方根地址；同名不同渠道交替请求时凭据和模型限制不能串用。

### 5. 拆除旧 Protocol 层，保留必要的执行与 UI 能力

- [ ] **先失败：** 在 `src/modules/ai/ui/registry.test.ts` 验证无需单独注册协议展示对象即可按原生 API 读取本地化标签。用 `src/features/models/channels.test.tsx` 检查下拉框仅列出当前渠道支持且本应用可执行的 API。`Api` 是开放字符串，不能据此放开 Bedrock、Vertex 或 OAuth 等当前未接入的路径。
- [ ] **拆分：** 将 `contracts/protocol.ts` 中仍使用的生成请求与图片类型移至新建 `src/modules/ai/contracts/generation.ts`，HTTP/目录契约归入对应模块。`src/modules/ai/runtime/pi-model.ts` 保留一份按原生 `Api` 选择的可执行绑定及操作能力，UI 从 `src/modules/ai/ui/labels.ts` 读取标签。不要换个名字重建带目录、展示和生成的 `ProtocolDefinition`。
- [ ] **移除：** 将标准 Interactions 的实现与测试迁到 `src/modules/ai/apis/gemini-interactions/`，保留 API Key、版本头、请求构造和 SSE 解析。按实际调用方迁走共享辅助函数。删除无调用的旧协议模块、`registerProtocol`、`getProtocol`、框架的 `protocol` 轴及相关启动注册。`AiClient.resolveRequestTarget()` 若只供旧测试使用，先把目标地址和头断言迁到实际 HTTP 捕获，再移除。保留 `ProviderProtocolError` 等业务错误语义。
- [ ] **验证：** `mise run test-file -- src/modules/ai/ui/registry.test.ts`、`mise run test-file -- src/features/models/channels.test.tsx`、`mise run test-file -- src/modules/ai/apis/gemini-interactions/pi-api.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。用 `git grep -nE 'ProtocolId|ProtocolDefinition|registerProtocol|allowedProtocolIds|catalogProtocolId|sourceAdapterId|apiTypeOverride|openai-compatible|gemini-v1beta' -- src` 排查残留；不留旧类型、属性、分支或兼容表。另人工复核 `gemini`、`anthropic` 的保留位置均为渠道或目录语义。

### 6. 多 API 地址分派与会话传递

- [ ] **多 API：** 在 `src/modules/ai/runtime/pi-model.test.ts` 用真实多 API 工厂作隔离注册测试。先验证同渠道两个模型能分别走 Chat、Messages，再覆盖显式改 API 和目录外手动模型。不要再要求“目录模型原生 API 等于用户选择”才能进入支持该 API 的工厂。优先使用已保存 API 和对应地址，不能把原 API 的路径、兼容头或不适用的 `compat` 复制到另一 API。工厂不支持所选 API 时按渠道明确声明的直接 Pi 绑定执行，绝不在失败后隐式重发。
- [ ] **地址边界：** `route.ts` 只计算一次有效根地址。官方匹配看完整规范化根路径，不仅看域名。原生模型可使用经核对的 Pi 地址；覆盖或未知模型由渠道地址策略确定。自定义根始终保留用户前缀，不从 Pi 目录替换主机。`assertSameOrigin()` 从用户配置根开始校验，`createPiFetch()` 继续拒绝跨源和重定向。对 `stream`、`streamSimple` 均传有效模型，保留配置限制、推理映射与隐私策略。
- [ ] **普通调用：** 在 `src/features/quick-translate/translate.test.ts` 先验证主模型 `429`、备用成功时，同一 Go 任务各次发送共享一个不含业务数据的随机 ID；新任务必须不同。扩展 `AiClientCallOptions` 传递 `sessionId`，在模型循环外创建，在 `pi-generation.ts` 传入需要会话的 Pi 工厂。无上层任务的独立调用按次生成。其他渠道不添加 Go 专属头，不用全局单例。日志不记录该 ID。
- [ ] **文档与 Agent：** `src/features/document-translation/local-text-job.ts` 在任务内保存随机会话 ID，分片和显式重试复用。在 `src/features/document-translation/agent/recovery.ts` 创建 `agent_document_tasks` 行时保存随机 `provider_session_id`，恢复时读取原值。`src/features/document-translation/agent/run.ts` 将它传给 `createAgentModel()` 和工具的 `translateWithPreset()`。`pi-durable` 自带会话级 `sessionId`，但文档恢复会再次调用 `session.root()`。仅对需要任务会话的工厂，在外发时优先使用显式任务 ID；没有任务 ID 的 Agent 透传 Pi 自带值，不改 Harness 的内部会话。工具与调度的等级、凭据和调用上下文独立。禁止把源文哈希、文件名、密钥或恢复指纹当作外发 ID。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/ai/runtime/pi-fetch.test.ts`、`mise run test-file -- src/features/quick-translate/translate.test.ts`、`mise run test-file -- src/features/document-translation/local-text-job.test.ts`、`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。本阶段使用隔离注册，产品入口的 Go 测试在阶段 7 注册后执行。

### 7. 正式注册 OpenCode Go 并验收

- [ ] **先失败：** 在 `src/features/models/models.test.tsx` 从“添加渠道”选择 Go，输入虚构凭据，导入模型并保存重载。当前入口不存在。完成后验证导入零 HTTP、没有虚假“连接成功”、不同原生 API 初始化正确，用户修改后重新导入不覆盖。已有渠道列表和排序测试同步加入新项，不放宽断言。
- [ ] **渠道定义：** `id: "opencode-go"`，默认根 `https://opencode.ai/inference/go`，默认 API `openai-completions`，只允许下表四种 API。按子路径 `@earendil-works/pi-ai/providers/opencode-go` 关联 `opencodeGoProvider()`。使用内置发现、原生 API 初始化和会话传递。`catalogProviderId` 仅在仓库快照能证明有对应目录时设置，不用其他供应商的同名模型替代 Go 模型。
- [ ] **注册展示：** 新建文件见文件表。复用 `ConnectionFields`，图标先复用 `assets/icons/cube-outline.svg`，不下载外部素材。在 `src/integrations/ai/index.ts` 注册定义和展示。所有新增文案用 `t()` 并补齐两套 locale。此阶段若还需要在共享运行时新增 `if (providerId === "opencode-go")`，说明阶段 4 或 6 未完成，应回到对应阶段修复。

下表是本地 1.10.0 的代表模型。根路径相对 Go 默认根。数量和模型列表不硬编码进生产逻辑。

| 代表模型 | 原生 API | API 根路径 | 预期请求路径（相对 Go 根） |
| --- | --- | --- | --- |
| `deepseek-v4.1-flash` | `openai-completions` | `/openai/v1` | `/openai/v1/chat/completions` |
| `grok-4.7` | `openai-responses` | `/openai/v1` | `/openai/v1/responses` |
| `minimax-m3` | `anthropic-messages` | `/anthropic` | `/anthropic/v1/messages` |
| `gemini-4-argon` | `google-generative-ai` | `/google/v1beta` | `/google/v1beta/models/gemini-4-argon:streamGenerateContent` |

- [ ] **真实发送边界：** 在 `src/modules/ai/runtime/client.test.ts` 通过正式注册定义发起四种 API 请求。核对完整 URL、方法、模型 ID、认证类型、`x-opencode-session`、有效配置和最终文本。测试一次同模型显式改 API、一个手动目录外模型、一个非官方根。官方 Go 由 Pi 工厂注入会话头；自定义根按用户地址追加表中 API 路径且只追加一次，使用直接 Pi 绑定，不转发官方专属头。不在全局 HTTP 层手写头，不用临时代理。
- [ ] **业务入口：** 用 `open()` + 隔离 `storage` / `network` 复验 Go 主备、`Default` 与显式档位和多轮工具调用。通过 `createAgentModel()`、文档 `startDocumentAgent()` / `resumeDocumentAgent()` 检查同任务 ID 连续、新任务隔离、调度与工具参数不串用、截断不提交。保留 `src/modules/agent/pi-ai-opencode.test.ts` 的 SDK 冒烟用例，但不能当作产品验收。
- [ ] **验证：** `mise run test-file -- src/features/models/models.test.tsx`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/features/quick-translate/translate.test.ts`、`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。官方根的四条路径都必须检查非空会话头，不只是 Chat。

### 可选：OpenCode Go 真实账号验证

用户已授权在实施中按需使用主目录 `.env` 中的 `OPENCODEGO_KEY`。离线测试通过后，如需确认真实账号权限或服务端行为，仅向 OpenCode Go 官方地址发送最少量的公开短文本，走 Langnext 正式渠道和待验证的业务入口。若可能产生额外费用，先确认费用上限。

仅由本地验证入口读取该变量，作为测试渠道凭据临时传入。不要让应用自动读取 `.env`，不要把密钥发送给自定义网关、代理或备用渠道，也不要在命令行、日志、截图、报告或提交中暴露密钥。常规测试不依赖该变量。

## 交付与停止条件

- [ ] 所有网络调用仍走 `src/services/http.ts`。离线测试只替换 `fetchImpl` 或 NSH 网络边界，禁止真实计费请求。无配置密钥不得生成；不从 SDK 环境变量、其他渠道或日志读取凭据。不保存或展示真实请求体、密钥、会话 ID 和用户文档。
- [ ] 串行执行 `mise run verify-fast`、`mise run test`。确认普通翻译、OCR、词典、语言检测、推理等级、文档恢复、注册和地址隔离测试实际执行。Windows 用 `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "OpenCode Go"` 核对新增界面；新用例名称必须包含 `OpenCode Go`。检查中英文、明暗主题和最小窗口。若涉及构建、依赖或打包变更则按仓库要求改跑 `mise run verify`。
- [ ] 新增 `docs/analysis/2026-12-14-pi-api-provider-verification.md`。按阶段列出提交、命令、失败复现、通过/跳过数及未验证项。Go 表格只记录 API、脱敏路径、头是否存在、同任务是否一致和调用结果。独立列出离线、桌面、真实联网证据。未执行联网验证时说明原因；执行后只报告实际验证过的模型和业务路径，不推断整个目录均可用。
- [ ] 每个完成阶段只提交本任务改动，使用 Conventional Commits，本地提交不推送。验收时检查 Go 产品接入差异仅在渠道定义、展示、注册、文案和测试；不得以改写业务模块、复制协议实现或关闭既有安全检查达成。

**停止条件：** 若测试发现 QuickJS 不能执行任一目标 API、实际出站地址或身份与配置不符、恢复后重复提交，先保留失败用例并修复，不能以 SDK 单测或缩减 API 列表通过验收。若需要另加运行时、升级依赖或启用计费探测，先征得批准。真实账号可用模型清单和联网验证不阻塞离线实施，但不能据此宣称账号已验证。

## 实施前核对依据

- 本地 `node_modules/@earendil-works/pi-ai/dist/types.d.ts`、`dist/models.js`、`dist/providers/opencode-go.js`、`dist/providers/opencode-headers.js`：开放 API 类型、按 `model.api` 分派及仅在提供 `sessionId` 时注入会话头。
- 本地 `node_modules/@earendil-works/pi-durable/dist/harness/provider.js`、`dist/harness/generation.js`：会话身份按 conversation 持久化。不能由此推断重新创建文档根会话后身份仍相同。
- [Pi 模型与 Provider](https://github.com/earendil-works/pi/blob/main/packages/ai/README.md)、[OpenCode Go](https://opencode.ai/docs/go/)、[Go 根地址与会话头](https://opencode.ai/docs/console/harnesses)。`/models` 是 CLI 操作，不是已验证的 HTTP 列表端点。实施时若上游文档与锁定 SDK 冲突，先报告差异再决定，不擅自升级。
