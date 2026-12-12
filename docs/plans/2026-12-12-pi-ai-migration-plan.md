# 分阶段迁移至 pi-ai 的实施计划

**目标：** 让普通 AI 请求与文档 Agent 共用 `pi-ai` 的模型、供应商和协议实现。一个已选模型的一次生成只走一条路径。移除实验性的模型原生结构化输出，不为它编写 Pi 适配层。

**依据：** `main` 的 `8119d83d`、接入分支 `dsh-eaf077c9-7c0e` 的 `70d1c3fb`、该分支的 `docs/analysis/2026-12-12-pi-ai-protocols-quickjs.md` 及 `pi-ai` 1.10.0 发布包。实施基线必须已包含接入分支的依赖、补丁、Agent 和测试；仅有上述 `main` 提交还不能执行整个计划。

**假设：** 保留用户当前可选的五种协议、渠道配置、模型覆盖、翻译预设和现有业务入口。沿用已锁定的 Pi 版本，本次不升级依赖、不新增供应商设置页，不为旧 Demo 数据编写迁移程序。

**架构：** 普通调用继续使用 `AiClient`，不创建 Harness 或会话数据库。`pi-durable` 只编排 Agent；两者从同一个模型解析入口取得相同的 Pi 协议实现和请求策略。Langnext 管理用户配置、权限、模型发现、请求隐私和业务回退，Pi 负责消息转换、协议收发、工具事件与用量。

**技术栈：** TypeScript、NSH 0.9.0 / QuickJS、`@earendil-works/pi-ai`、`@earendil-works/pi-durable`、现有 `services/http.ts` 和 `mise` 任务。

---

## 一、交付顺序

| 阶段 | 可独立验收的结果 | 退出条件 |
| --- | --- | --- |
| 0. 移除实验功能 | 生成接口不再接受响应 Schema；词典本地校验和工具参数校验不变 | 类型检查、词典校验器与现有协议测试通过 |
| 1. 共用运行环境 | Pi 能在 QuickJS 中通过应用 HTTP 边界完成一次真实 SDK 调用 | 渠道隔离、私密日志、超时、取消和错误分类通过 |
| 2. 统一 Chat | 快速翻译、普通生成、图片输入和文档 Agent 共用 Chat 实现 | 删除独立的 Agent Chat 组装器和旧 Chat 生成代码 |
| 3. 迁移 Responses、Messages | 各协议逐个切换，保留官方和中转站的差异 | 每个协议独立通过验收并删除旧生成实现 |
| 4. 迁移 Gemini | GenerateContent 使用 Pi；现有 Interactions 作为 Pi 扩展保留 | 两种协议的地址、认证和能力不混用 |
| 5. 收敛渠道与发布验证 | 移除过渡分派；模型发现、同步和业务入口通过回归 | 全量检查、实机结果、包体对比和未验证项有记录 |

**迁移单位是协议，不是功能页面，也不是渠道实例。** 过渡期按有效协议静态分派，未迁移协议维持原实现。不要给 `ProviderChannel` 增加持久化的后端开关，不双发请求，不在 Pi 失败后隐式再调用旧实现。每个协议单独提交；遇到阻塞，停在上一个已验收的协议，不把两套实现作为长期交付物。

## 二、目标接口与文件分工

```text
快速翻译、词典、语言检测、OCR、文档翻译预设 → AiClient ──────┐
文档任务 → pi-durable → createAgentModel() ──────────────┤
                                                        ↓
                           解析渠道、模型、有效协议和本次请求策略
                                                        ↓
                       Pi Provider / API（含必要的自定义 API）
                                                        ↓
                            标准 Fetch 适配 → services/http.ts
```

### 协议映射

| Langnext 有效协议 | Pi API | 不能省略的约束 |
| --- | --- | --- |
| `openai-compatible` | `openai-completions` | OpenAI Chat、DeepSeek、手动模型、无密钥本地网关；不能因供应商是 OpenAI 就改走 Responses |
| `openai-responses` | `openai-responses` | 保留模型级覆盖、代理前缀、图片输入与终止状态判断 |
| `anthropic` | `anthropic-messages` | 官方与网关的版本头、温度规则不同；DeepSeek 使用 `/anthropic` 路径 |
| `gemini-v1beta` | `google-generative-ai` | 保留 `v1beta`、模型名编码、图片输入及中转地址 |
| `gemini` | 自定义 `langnext-gemini-interactions` | 现有 `/v1/interactions` 与 Pi 的 `google-interactions` 不是同一认证和端点，禁止直接替换 |

### 文件与测试边界

以下路径相对于实施工作树。标为“新增”的接口为计划中的 Langnext 接口，不是 Pi 已有导出。没有独立职责时直接复用现有文件。

| 边界 | 文件 | 责任与验证重点 |
| --- | --- | --- |
| `resolveSavedModelRequest()` | `src/features/models/{store,model-helpers,model-collection}.ts` | 校验渠道、模型、用途、协议覆盖与 HTTP 授权；不把密钥写入模型记录 |
| `resolvePiModel()`（新增） | `src/modules/ai/runtime/pi-model.ts`、`pi-model.test.ts` | 从有效连接和模型信息生成请求作用域的 Pi 模型及 Provider；同类渠道不能串用凭据与地址 |
| `createPiFetch()`（新增） | `src/modules/ai/runtime/pi-fetch.ts`、`pi-fetch.test.ts`；`src/services/http.ts` | 标准 Fetch 输入、真实响应流、发送计数、脱敏和取消；不解析供应商消息 |
| `AiClient.generateText / streamText / generateTextFromImage` | `src/modules/ai/runtime/client.ts`、`client.test.ts`；新增同目录 `pi-generation.ts` | 适配普通请求和 Pi 事件，返回原有文本结果与 `ProviderProtocolError` |
| `createAgentModel()`、`runDocumentAgent()` | `src/modules/agent/model.ts`、`model.test.ts`；`src/features/document-translation/agent/{run,recovery}.ts` 及同名测试 | 给 Harness 提供同一套 Pi 模型和传输策略；验证工具、取消、预算与恢复 |
| `AiClient.testConnection / discoverModels` | `src/modules/ai/contracts/{protocol,provider,model}.ts`、`src/modules/ai/runtime/{registry,model-metadata}.ts`、`src/integrations/ai/index.ts` | 将远程发现、内置目录和用户配置与生成实现分开；离线目录不证明密钥有效 |

## 三、实施规则

1. 实施前确认上述公开测试边界，检查接入分支是否已包含新改动。先在同一基线上运行 `mise run test-file -- src/modules/ai` 和 `mise run test-file -- src/modules/agent`，记录已有失败。阶段 0 前保留同平台发布包与测量条件供阶段 5 对照。
2. 按任务逐项执行。每个“先失败”场景先跑所列命令，确认失败原因与目标一致；完成最小改动后用同一命令重跑，确认目标用例实际执行。既有行为已满足时保留回归测试，不人为破坏旧实现来制造失败。
3. 使用真实 Pi 模块和 NSH 测试引擎。只在 HTTP 边界通过 `fetchImpl` 注入已核对的服务响应，检查实际出站请求、业务结果和错误。不要模拟 Pi 事件来证明 Pi 能解析协议。普通测试不使用真实密钥、不产生费用。
4. 每个阶段通过后再开始依赖它的下一阶段。跨模块阶段执行 `mise run verify-fast` 和 `mise run test`；依赖、补丁或构建配置变更及最终发布评估执行 `mise run verify`。记录提交、命令、实测结果及仍未覆盖的平台。

## 阶段 0：移除模型原生结构化输出

**范围判断：** 当前生产调用只转发可选的 `structuredOutput`，没有业务调用方主动赋值。`src/integrations/dictionary/channels/ai.tsx` 使用提示词取得文本，再调用 `parseDictionaryResponseDetailed()`。词典响应的本地校验、工具参数定义与模型原生响应格式是三件不同的事。

### 0.1 删除请求契约和转发

- [ ] **先失败：** 在 `src/features/models/host-models.test.ts` 将旧的 Schema 转发用例改为白名单测试。经 `createTextHostModels().generateText()` 传入带额外实验字段的对象，断言出站请求只含受支持的文本参数，仍传递 `signal`、`timeoutMs` 和 `disableReasoning`。当前会转发实验字段。
- [ ] **实现：** 先从 `src/framework/integrations/contracts.ts`、`src/features/models/host-models.ts` 删除该选项与转发。`src/features/dictionary/lookup.ts` 与宿主接口改用 `TextGenerationRequest`。暂时只让旧协议内部看到旧类型，下一步连同最后的读取点一并删除。
- [ ] **验证：** `mise run test-file -- src/features/models/host-models.test.ts`。本阶段的类型清理与 0.2、0.3 一起完成后提交。

### 0.2 清除五种协议中的实验分支

- [ ] **先失败：** 在 `src/modules/ai/protocols/protocols.test.ts` 逐协议验证：即使外部对象带有旧字段，普通生成也不会发送响应 Schema。旧实现仍会构造 `response_format`、`text.format`、`output_config.format` 或 `generationConfig.responseFormat` 等字段。另保留正常文本、PNG、拒答、截断、流中断及空响应测试。
- [ ] **实现：** 删除 `src/modules/ai/protocols/{openai-chat,openai-responses,anthropic,gemini,gemini-v1beta}/index.ts` 中的原生响应格式构造。在 `src/modules/ai/contracts/protocol.ts` 删除 `BufferedTextGenerationRequest`，客户端、协议和测试统一使用 `TextGenerationRequest`，不保留空别名。清理 `protocols/{shared,openai-common,gemini/shared}.ts` 的格式拒绝分类、`contracts/{provider,errors}.ts` 的专用类型、`providers/deepseek/definition.ts` 的 `supportsStructuredOutput` 和 `runtime/client.ts` 的 Schema 特判（均相对 `src/modules/ai/`）。删除两份 `locales/{en,zh-CN}.yml` 中的 `protocol.error.structuredOutputUnsupported`。
- [ ] **保留：** `disableReasoning` 和现有普通文本请求的有限回退不属于结构化输出。将 `src/modules/ai/runtime/client.test.ts` 中混合测试改写为普通请求用例，确认已交付文本或已取消时不得重发。仅删除确实只测实验格式的断言，不把依赖该字段才生效的严格检查直接套给所有中转站。
- [ ] **验证：** `mise run test-file -- src/modules/ai/protocols/protocols.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。请求不含原生响应 Schema，现有普通请求、错误与回退契约通过。

### 0.3 保留词典本地校验与工具参数校验

- [ ] **先检查：** `git grep -nE 'structuredOutput|StructuredOutput|structured_output_unsupported|DICTIONARY_RESPONSE_FORMAT|BufferedTextGenerationRequest' -- src locales ':!*test*'` 在清理前应有命中；清理后应无命中（退出码 1）。
- [ ] 删除 `src/integrations/dictionary/schema.ts` 的 `DICTIONARY_RESPONSE_FORMAT` 和对 AI 类型的依赖，保留 `DICTIONARY_ENTRY_SCHEMA` 的值及 `as const`。无引用后删除 `src/modules/ai/contracts/json-schema.ts`。更新 `src/integrations/dictionary/schema.test.ts`、`channels/channels.test.ts`，保留合法词条、未找到、非法 JSON、非法词条和模型链测试。不要删除 Ajv、生成脚本、生成的校验器或 `translate_segment` 的参数约束。
- [ ] **验证：** `mise run test-file -- src/integrations/dictionary`、`node .mise/scripts/generate-dictionary-validator.mjs --check`、`mise run test-file -- src/features/document-translation/agent/run.test.ts`、`mise run check`。校验器应保持有效，越权或错误工具参数不会触发翻译。

## 阶段 1：让 Pi 复用应用运行环境

### 1.1 在普通调用中解析可隔离的 Pi 模型

- [ ] **先失败：** 新增 `src/modules/ai/runtime/pi-model.test.ts`。建立两个同类型、同模型名、不同根地址和凭据的渠道，并发解析、交错调用，断言各自只访问自己的目标。再验证手动模型和模型级协议覆盖优先于渠道默认值。初始缺少共享解析入口。
- [ ] **实现：** 在 `src/modules/ai/runtime/pi-model.ts` 复用 `runtime/client.ts` 的渠道允许列表、原点检查和根路径策略。区分渠道实例 ID、供应商类型、有效协议、远端模型 ID。不要把渠道 UUID 当作 Pi 的供应商名，也不要让同名 Provider 在全局 `Models` 中相互覆盖。每次调用或 Agent 会话绑定自己的连接，密钥只在发起请求时使用，不从环境变量兜底。
- [ ] 按需使用 Pi 公开 Provider 和 API 子入口。已知官方模型复用其兼容参数；自定义根地址、模型级覆盖及目录外模型按所选协议构造。把 `src/modules/agent/runtime.ts` 的 `installStructuredClone()` 及 `runtime.test.ts` 移至 `src/modules/ai/runtime/quickjs.ts` 和 `quickjs.test.ts`，更新 `src/modules/agent/{model,session}.ts`。普通调用不依赖先打开 Agent。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/ai/runtime/quickjs.test.ts`。禁用模型、缺失模型、未确认的非本地 HTTP 和试图切换原点的配置应在发送前失败；对应存储层回归用 `mise run test-file -- src/features/models/storage.test.ts`。

### 1.2 统一 Fetch、隐私和错误处理

- [ ] **先失败：** 新增 `src/modules/ai/runtime/pi-fetch.test.ts`。用真实 Pi Chat 调用和标准 `Request` 分别验证传输：`Headers`、请求体、取消信号、响应头与流必须完整；原有 `FetchLike` 只接受字符串 URL 和精简参数，不能直接当作标准 Fetch。
- [ ] **实现：** 在 `src/services/http.ts` 复用 `createHttpFetch()` 的发送与日志边界，按需补充保留真实 `Response` 的标准接口。`src/modules/ai/runtime/pi-fetch.ts` 只适配 Fetch 契约和本次调用策略，不通过强制类型转换、覆盖全局 `fetch` 或二次消费响应体解决问题。强制受控 HTTP 传输，禁止重定向携带凭据或切换到绕过此边界的连接方式。
- [ ] 逐例验证连接失败、401、429、服务端错误、取消、超时、响应损坏。把状态与 Pi 结束原因映射到 `contracts/errors.ts` 的既有类别。区分首包等待、流式空闲超时（默认 15 秒）和用户取消；持续有数据的长响应不能因总时长被截断。只在实际发送时统计 `onSend`，对支持的 SDK 设置 `maxRetries: 0`，用物理请求数验证结果。
- [ ] 私密请求使用固定日志标签，禁止正文、图片、译文、工具参数、认证头、敏感 URL 及远端错误详情进入日志、错误提示或遥测。保留 `privateAiClient` 与按次 `privatePayloads` 的语义；不能仅靠改写展示文案掩盖泄漏。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/pi-fetch.test.ts`、`mise run test-file -- src/services/http.test.ts`、`mise run test-file -- src/services/http-log.test.ts`。断言发送到正确目标且仅发送预期次数，成功、报错、取消均不泄露标记值。

## 阶段 2：用 Chat 打通普通生成与 Agent

从本阶段开始，每个协议在删除旧的 `generateTextFromImage()` 之前，先让 `src/features/models/model-helpers.ts` 按该路由和模型的实际能力判断图片输入，运行 `mise run test-file -- src/features/models/logic.test.ts`。不能因为旧方法消失就让已支持的模型从 OCR 选择器中消失。

### 2.1 先迁移普通 Chat 请求

- [ ] **先失败：** 在 `src/modules/ai/runtime/client.test.ts` 给 `createAiClient()` 注入标准传输测试边界。经 OpenAI Chat、DeepSeek Chat 和自定义渠道分别调用 `streamText()`。两次文本增量 `H`、`i` 应回调 `H`、`Hi` 并返回 `Hi`；旧路径不能通过新增传输边界。再逐项覆盖 `generateText()` 和 `generateTextFromImage()`。
- [ ] **实现：** 新增 `src/modules/ai/runtime/pi-generation.ts`，在 `client.ts` 中按有效协议接入 `openai-completions`。把系统提示、用户文本、PNG、温度、输出上限和关闭推理意图传给 Pi。只累积可见文本，不能拼入推理块或工具参数；普通请求不注册工具。缓冲调用只返回最终文本，不为取完整结果再发一次请求。
- [ ] **兼容检查：** 覆盖路径前缀、模型 ID 不在目录、无需密钥的本地服务、网关忽略流式参数而返回单个 JSON、请求被拒与半途断流。匿名渠道不得注入伪密钥或读取环境凭据；无法用公开接口等价支持时暂停该协议切换，明确记录最小兼容缺口。不得用另一条完整客户端链兜底。
- [ ] 现有推理提示回退只由 `AiClient` 处理；预设模型链仍由 `translateWithPreset()` 管理。用请求计数区分“同一模型去掉提示重试”和“预设换模型”，取消后两者都不得执行。Pi 不另选模型。对首段已输出后失败的场景，确保不把前后两次输出拼接为一份译文。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/features/quick-translate/translate.test.ts`、`mise run test-file -- src/features/document-translation/private-translation.test.ts`。三条 Chat 路由使用同一传输，正常流无重复请求。

### 2.2 删除 Agent 专属 Chat 实现

- [ ] **先失败：** 扩展 `src/modules/agent/model.test.ts`，让同一渠道分别从 `AiClient` 和 `createAgentModel()` 发起请求。验证两者遵守相同的目标地址、凭据和隐私策略，Agent 能收到完整工具调用 ID、跨事件参数、用量和停止原因。旧实现固定使用 `langnext` 和独立组装器，不能证明实际 Provider 行为。
- [ ] **实现：** `src/modules/agent/model.ts` 只为 Harness 绑定阶段 1 的模型、Provider 和请求策略。`src/features/document-translation/agent/run.ts` 从解析结果取 `providerId`，不写死 `AGENT_PROVIDER_ID`。确保 Harness 内部每轮都使用注入的 Fetch、取消信号和请求预算。会话内复用稳定 `sessionId`，独立任务不共享。保留授权片段检查、两轮上限及 `recovery.ts` 对结果未知请求的确认机制。
- [ ] **验证：** `mise run test-file -- src/modules/agent`、`mise run test-file -- src/features/document-translation/agent`。有效调用只翻译一次，下一轮按原 ID 回传结果；不可解析参数、越权、取消、重复请求和重启恢复均有断言。`src/modules/agent/pi-ai-opencode.test.ts` 仅作为官方 Provider 会话头的兼容性案例，不要求新增渠道。
- [ ] **清理：** 本协议验收后删除 `src/modules/ai/protocols/openai-chat/agent.ts`、`AgentChatAssembler` 及普通 Chat 的重复请求构造与 SSE 解析。保留 `openai-chat/index.ts`、`openai-common.ts` 中仍被目录、连接检查或其他协议使用的部分。把断言转移到公开接口，不为旧内部函数保留死代码。

## 阶段 3：逐个迁移 Responses 和 Anthropic

每个协议分别完成以下测试循环，不能因一个官方模型通过就同时切换所有中转渠道。共用阶段 1、2 的实现，只有协议特有差异才新增策略。

### 3.1 OpenAI Responses

- [ ] **先失败：** 在 `src/modules/agent/model.test.ts` 用 `openai-responses` 模型提交一个分片工具调用并回传结果。当前 Agent 只接受 Chat。再在 `src/modules/ai/protocols/protocols.test.ts` 通过 `AiClient` 覆盖文本、图片、拒答、响应不完整和终态前中断。
- [ ] **实现：** 扩展 `runtime/pi-model.ts` 的映射，使用 Pi Responses API。保留 OpenAI 默认 Responses、显式 Chat 覆盖、允许的自定义或 DeepSeek 路由与路径前缀。验证 SDK 最终 URL、请求头及输出上限，不以 `resolveRequestTarget()` 的预测代替实际发送证据。
- [ ] **验证与清理：** `mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/modules/ai/protocols/protocols.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。成功后移除 `src/modules/ai/protocols/openai-responses/index.ts` 的旧生成逻辑，保留仍有调用方的目录功能。

### 3.2 Anthropic Messages

- [ ] **先失败：** 在 `src/modules/agent/model.test.ts` 经 Messages 模型验证 `tool_use` 与工具结果关联。再在 `src/modules/ai/protocols/protocols.test.ts` 分别断言官方、兼容网关和 DeepSeek 的实际请求；不能只验证响应文本。
- [ ] **实现：** 映射到 `anthropic-messages`。按 `src/modules/ai/protocols/anthropic/index.ts` 保留官方 `2026-10-21` 版本头并省略温度，兼容网关沿用 `2023-06-01`。保留 `src/modules/ai/providers/deepseek/definition.ts` 的 `/anthropic` 根路径与 Chat 目录策略。优先用 Pi 提供的请求头和兼容选项，仅在必要时调整参数，不重写消息转换器。
- [ ] **验证与清理：** `mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/modules/ai/protocols/protocols.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。确认思考块不进入可见答案，图片、取消与错误分类通过，再删除 Messages 的旧生成实现。

## 阶段 4：迁移 Gemini，保留两种 API 的区别

### 4.1 GenerateContent

- [ ] **先失败：** 用 `src/modules/agent/model.test.ts` 验证 `gemini-v1beta` 的函数调用和结果；在 `src/modules/ai/protocols/protocols.test.ts` 验证代理前缀、包含斜杠的模型名、图片、流式输出和安全拦截。
- [ ] **实现：** 通过 `runtime/pi-model.ts` 绑定 `google-generative-ai`。确认根地址只含一个 `/v1beta`，模型名没有重复编码，凭据只送到所选目标。测试网关实际接受的认证方式和流式方法，不能把本地聚合流误当成服务器支持非流式请求。
- [ ] **验证与清理：** `mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/modules/ai/protocols/protocols.test.ts`。确认被阻止、截断或无有效候选时不会交付错误译文，再移除 `src/modules/ai/protocols/gemini-v1beta/index.ts` 的旧生成实现。

### 4.2 标准 Gemini Interactions

- [ ] **先失败：** 新增 `src/modules/ai/protocols/gemini/pi-api.test.ts`，从共享模型入口请求 `gemini`，断言 `POST /v1/interactions`、`x-goog-api-key`、`Api-Revision: 2026-05-20`、正确代理前缀及最终 `model_output` 文本。若误接 Pi 的 `google-interactions`，将要求 OAuth 或使用 `interactions:createPerUserQuota`，测试必须失败。
- [ ] **实现：** 在同目录新增 `pi-api.ts`，复用 `index.ts` 和 `shared.ts` 中现有的标准 Interactions 编解码，注册为 Pi 自定义 API，仍由统一传输发送。保留文本、图片、流式结果及默认选择；不再保留可绕过 Pi 的平行生成入口。工具能力在有真实契约与测试前标为不支持，Agent 选择该路由须在联网前拒绝，不自动换成 GenerateContent。
- [ ] **验证：** `mise run test-file -- src/modules/ai/protocols/gemini/pi-api.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`。两种 Gemini 路由的请求和失败行为相互独立。

## 阶段 5：收敛渠道、删除过渡代码并评估发布

### 5.1 分离模型发现与生成能力

- [ ] **先失败：** 在 `src/features/models/logic.test.ts`、`storage.test.ts` 增加一组场景：官方目录有某模型，但当前渠道远程返回空列表。同步后应将原远程模型标为缺失，保留手动模型和用户覆盖。若以 Pi 目录代替同步结果，测试会错误地保留该远程模型。再验证修改渠道默认协议后，模型级覆盖仍有效，纯文本模型不能发送图片请求。
- [ ] **实现：** 将 `src/modules/ai/contracts/protocol.ts` 中的旧生成方法替换为已验证的路由能力描述；`src/features/models/model-helpers.ts` 从有效路由及模型能力判定用途。迁移每个协议时就更新该协议的能力判断，本步移除最后的旧判断。同步收敛 `src/modules/ai/runtime/registry.ts`、`src/integrations/ai/index.ts` 和 `src/modules/ai/providers/` 中的重复默认值，保留展示、允许协议、目录和独有路径规则。
- [ ] **目录策略：** 用户配置和启用状态以 `modelsStore` 为准；远程发现仍用已配置端点与凭据，支持空列表、分页、手动添加和缺失标记。官方模型的运行参数优先取匹配的 Pi 模型，缺少的元数据沿用 `models.dev`；用户显式覆盖优先。不要把 Pi 静态目录写成远程同步结果，也不要据此判定测试连接成功。
- [ ] **验证：** `mise run test-file -- src/features/models`、`mise run test-file -- src/modules/ai/runtime/registry.test.ts`、`mise run test-file -- src/modules/ai/ui/registry.test.ts`。同供应商多渠道、编辑未保存配置、替换凭据、禁用模型、同步和手动覆盖行为不变。

### 5.2 检查单一调用路径与业务回归

- [ ] 检查 `src/modules/ai/runtime/{client,http}.ts`、`src/modules/ai/protocols/` 和 `src/modules/agent/model.ts` 的剩余调用方。移除过渡分派、重复的消息转换、空实现及无调用方的流解析器。目录查询和自定义 Interactions 仍使用的 HTTP 功能不得误删。正式代码不使用 `pi-ai/compat` 全量注册，不直接导入 `dist` 内部文件。
- [ ] 用 `git grep -nE 'AgentChatAssembler|agentChatBody|AGENT_CHAT_PROTOCOL|AGENT_PROVIDER_ID|DICTIONARY_RESPONSE_FORMAT|structured_output_unsupported' -- src locales` 检查残留，预期无命中。再追踪每种协议的实际出站请求，确认普通调用不创建 Harness，Agent 无独立协议栈，失败时不会调用第二个后端。
- [ ] 以下回归分别运行 `mise run test-file -- <路径>`。每项检查业务行为与出站次数，不能只比较 SDK 返回的字符串。

| 路径 | 验收重点 |
| --- | --- |
| `src/features/quick-translate/translate.test.ts` | 模板、累计文本、取消和模型回退；非 AI 引擎不受影响 |
| `src/integrations/dictionary`、`src/integrations/detect/channels/channels.test.ts` | 词典提示词与本地校验，语言检测短文本，错误不泄露凭据 |
| `src/integrations/ocr/channels/channels.test.ts`、`src/features/ocr/recognize.test.ts` | 支持图片的模型能接收 PNG，错误和截断不当作成功 |
| `src/features/document-translation`、`src/features/image-translation/session.test.ts` | 正文与图片隐私、翻译预设、授权片段、取消和恢复确认 |
| `src/modules/ai`、`src/modules/agent` | 五种应用协议、四种内置 Pi API、一个自定义 API、工具调用与依赖补丁守卫 |

### 5.3 实机验证与回退

- [ ] 执行 `mise run verify`。在 Windows、macOS 各自宿主运行 `mise run package -- --target windows`、`mise run package -- --target macos`，对比相同架构、入口和构建参数下的安装包字节数、冷启动及首次模型请求耗时。不得用只含 Harness 的旧测量推算全体 Provider 增量。
- [ ] 真实请求前取得对供应商、公开样本和费用上限的授权。逐协议验证普通生成与取消，支持工具的路由再验证一次文档工具往返，支持图片的路由验证 PNG。只记录版本、平台、请求次数、耗时、用量、状态与脱敏后的错误类别。禁止对同一用户输入做新旧双发。未获授权、没有凭据或没有对应设备的项目标为未验证，不能以模拟响应代替。
- [ ] 若发生凭据串用、私密正文泄漏、无意重发、模型误路由或已有业务不可用，停止该阶段交付。保留失败用例和脱敏证据，按协议回退对应提交，不改用户配置、不自动换供应商。若修复要求删除现有能力、扩展 SDK 补丁或改变请求策略，先提交具体差异供确认。

**完成定义：** 同一有效路由只有一个生成实现；普通请求与 Agent 共用 Pi 和应用 HTTP 边界；没有原生响应 Schema 请求或专用回退；词典校验、工具参数约束、模型发现及现有隐私承诺保持有效。自动化、实机、包体和未验证项分别记录，不能用“SDK 支持”代替产品验收。
