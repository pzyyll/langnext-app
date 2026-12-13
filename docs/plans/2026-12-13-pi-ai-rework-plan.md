# pi-ai 迁移返工计划

**目标：** 让普通生成和文档 Agent 复用官方 Provider 与真实模型能力，不指定推理等级，且不把拒答或截断内容当作完整业务结果。

**依据：** `dsh-eaf077c9-7c0e` 分支 `7d434c8e` 的功能复核、[阶段 1 记录](../analysis/2026-12-12-pi-migration-handoff.md)、[阶段 2–5 记录](../analysis/2026-12-13-pi-migration-stages-2-5.md)及本次需求变更。本文替代此前“恢复关闭推理”的返工建议。所有任务均待实施。

**假设：** 暂时移除不再生效的“关闭思考”开关，不增加替代控件。沿用当前凭据要求、单 JSON 网关兼容、已授权文档片段、模型链和恢复确认策略。只改现有路径，不新增渠道、正式 Agent 页面或第二套请求后端。

**架构：** `AiClient` 和 `createAgentModel()` 继续共用 `resolvePiModel()`。优先从匹配的 Pi 官方 Provider 取模型并执行请求；应用负责选择渠道、绑定凭据、保护 HTTP 边界和判定业务结果。普通调用不创建 Harness，工具轮次仍由 `pi-durable` 管理。

**技术栈：** NSH 0.9.0 / QuickJS、TypeScript、`pi-ai` 与 `pi-durable` 1.10.0、现有 `mise` 任务。本次不升级 SDK。

---

## 交付顺序

| 阶段 | 交付结果 | 不能作为完成证据的做法 |
| --- | --- | --- |
| 1. 默认请求 | 五种路由均不发送推理控制参数，不再为去掉参数重发请求 | 只删 UI、传 `off`、把模型标成不支持推理 |
| 2. 官方 Provider 与模型能力 | 官方路由复用对应工厂和模型；普通请求、Agent 和模型选择器使用一致的事实 | 只导入官方目录，实际仍全部调用自建 Provider；用固定值冒充模型事实 |
| 3. 结果完整性 | 拒答、截断、未完成和缺少终态不能产生成功译文或 OCR 结果 | 只检查有无文本，或把半截答案写成成功用例 |
| 4. 业务验收 | 每项要求都能追溯到实际入口、出站请求、结果与测试记录 | 只报总通过数、只跑 SDK 示例，或将未测项列为通过 |

阶段 1 先建立出站约束，阶段 2 每接入一个官方 Provider 都重跑该约束；阶段 3 可在阶段 1 后独立实施。阶段 4 等待前三项完成。按阶段本地提交，不推送。

## 文件与公开测试边界

路径相对于本分支。下列新增文件为拟建路径，其余复用现有实现。

| 边界 | 实现文件 | 测试文件 |
| --- | --- | --- |
| 预设编辑、保存、执行 | `src/features/presets/{types,draft,store,validation}.ts`、`{editor,models-section}.tsx`，`src/features/quick-translate/translate.ts` | `src/features/presets/{store.test.ts,storage-ui.test.ts,presets.test.tsx}`、`src/features/quick-translate/translate.test.ts` |
| `AiClient` 和 Agent 的实际出站请求 | `src/modules/ai/runtime/{client,pi-generation,pi-model,pi-fetch}.ts`、`src/modules/agent/model.ts` | `src/modules/ai/runtime/{client,pi-fetch}.test.ts`、`src/modules/agent/model.test.ts` |
| 官方模型与渠道解析 | 新增 `src/modules/ai/runtime/pi-providers.ts`，修改同目录 `pi-model.ts`、`model-metadata.ts` 和 `src/features/models/{store,model-helpers,model-collection}.ts` | `src/modules/ai/runtime/pi-model.test.ts`、`src/features/models/{logic,storage}.test.ts` |
| 最终结果与业务提交 | `src/modules/ai/runtime/pi-generation.ts`、`src/modules/ai/protocols/gemini/pi-api.ts`、`src/features/document-translation/agent/run.ts` | `src/modules/ai/runtime/{client,pi-generation}.test.ts`、`src/modules/ai/protocols/gemini/pi-api.test.ts`、`src/features/document-translation/agent/{run,recovery}.test.ts` |

**执行规则：** 先确认上述测试边界。每次只选一个行为，先写失败用例，运行该任务列出的命令并核对失败原因，再做最小改动，用同一命令重跑。既有行为已经满足时保留其回归用例。使用真实 NSH 和 Pi 模块，只在 `fetchImpl` 注入服务响应。以最后一次发送前的实际 URL、请求头、请求体、次数和业务结果为准，不用手造 Pi 成功事件代替协议解析。NSH 在本工作树不接受没有 `App.tsx` 的子目录作为测试入口，下文均用具体文件或项目根目录。

## 阶段 1：使用服务端默认推理策略

### 1.1 先移除请求参数和专用重试

- [ ] **先失败：** 在 `client.test.ts` 经 `generateText()`、`streamText()` 和 `generateTextFromImage()` 逐个覆盖下表，至少包括一个 Pi 标明支持推理的官方模型。用 `model.test.ts` 经 `createAgentModel()` 验证支持工具的路由，包含工具回传后的第二轮。旧实现会给部分请求补入 `none`、`off` 或 `low`。
- [ ] **实现：** 在 `pi-generation.ts` 去掉根据 `disableReasoning` 设置的 `reasoning` 和 `samplingParams`，在 `client.ts` 删除 `runWithReasoningFallback()`。清理 `src/modules/ai/protocols/gemini/{index,pi-api}.ts` 的等级映射。不得用 `false`、`none`、`off`、零预算或 `null` 代替省略字段。
- [ ] **复查 SDK 默认值：** Pi 1.10.0 的 Responses、Messages 和 Google 实现可在调用方未传等级时自行构造控制参数。若实际发包仍有这些字段，在 `pi-model.ts` 共用的请求选项中组合已有 `onPayload`，只剔除当前协议的推理控制字段。保留原回调的其他修改、消息中的思考签名、工具定义、温度、输出上限和用量。不要修改 `model.reasoning`、`thinkingLevelMap` 或全局 Provider 对象来影响发包。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`。同一模型的普通无效请求返回 400/422 时只发送一次。合法工具第二轮、用户选择的业务模型链不算推理重试。保留取消、超时、鉴权及限流测试。

| 路由 | 在最终请求体中检查相应控制字段不存在 |
| --- | --- |
| Chat，包括 DeepSeek | `reasoning_effort`、`reasoning.effort`、`thinking.type`、`enable_thinking` |
| Responses | `reasoning.effort`，不得留下仅用于指定等级的空对象 |
| Anthropic Messages | `thinking.type`、`thinking.budget_tokens`、`output_config.effort` |
| Gemini GenerateContent | `generationConfig.thinkingConfig` 中的等级、预算和显式开关 |
| Gemini Interactions | `generation_config.thinking_level` |

### 1.2 移除失效开关及其传递链

- [ ] **先失败：** 替换 `presets.test.tsx` 中旧的开关保存用例：创建、编辑并重新打开 AI 预设，不展示“关闭思考”，保存结果不再要求或写入 `disableReasoning`；切换模型仍保留温度、模板和输出上限。先验证当前 UI 或存储契约不符合要求。
- [ ] **实现：** 清理文件表中的预设、快速翻译及 `src/framework/integrations/contracts.ts`、`src/features/models/host-models.ts`、`src/integrations/{dictionary,detect}/channels/ai.tsx`、`src/modules/ai/contracts/{protocol,errors}.ts`。删除 `src/features/document-translation/agent/recovery.ts` 中该无效预设字段的指纹输入，保留有效配置变更检测。同步移除 `src/modules/ai/protocols/{shared,openai-common,gemini/shared}.ts` 中仅供旧提示拒绝使用的分类及 `locales/{en,zh-CN}.yml` 对应文案。只清理相关测试夹具，不删除业务断言。
- [ ] **验证：** `mise run test-file -- src/features/presets/presets.test.tsx`、`mise run test-file -- src/features/presets/store.test.ts`、`mise run test-file -- src/features/models/host-models.test.ts`、`mise run check`。执行 `git grep -nE 'disableReasoning|runWithReasoningFallback|reasoning_unsupported' -- src locales ':!*test*'`，预期生产代码无命中。不得删除 Pi 模型的真实推理能力或工具参数校验。

**后续独立需求，不在本次交付：** 读取 Pi 的原生推理等级与模型支持范围，允许在模型配置中定制，预设切换模型时动态显示相应下拉列表。届时“默认（不传）”与“显式 `off`”是两种不同选择。本轮不设计等级枚举、存储字段或下拉框。

## 阶段 2：复用官方 Provider，统一模型事实

### 2.1 按供应商、端点和有效协议选择实现

- [ ] **先失败：** 在 `pi-model.test.ts` 分别从四个公开 Provider 的 `getModels()` 选取有代表性的固定模型 ID。先写一个非 DeepSeek 模型用例，验证解析后的能力、限制和实际请求兼容参数，而不是只断言 `model.provider` 字符串。当前仅按官方 DeepSeek Chat 查目录，其他模型走统一默认值。固定样本与期望来自锁定版本目录，不在断言中复算被测结果。
- [ ] **实现：** 在 `pi-providers.ts` 按下表显式引入 `@earendil-works/pi-ai/providers/*` 公开工厂。命中时以官方模型为基础，并将实际流调用委托给相应 Provider 的 `stream` / `streamSimple`。允许为了凭据、隐私、请求策略和会话隔离添加薄包装，不得只读取目录后继续统一调用裸 API。普通请求与 Harness 使用相同选择规则，不注册所有供应商，不导入 SDK 私有 `dist` 路径。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/ai/runtime/pi-fetch.test.ts`。逐个核对实际分发与发送结果，另验证同名模型的两个渠道并发时不串地址、凭据或会话。保留 `createPiFetch()`、原点检查、私密日志、`maxRetries: 0` 和应用显式凭据，不启用环境凭据或 OAuth 回退。若某个官方工厂在 QuickJS 无法加载，列为该路由阻塞，不能用裸 API 测试通过代替。

| 条件：官方根地址、模型 ID 与有效 API 匹配 | 优先使用 | 不得改变的路由 |
| --- | --- | --- |
| OpenAI Responses | `openaiProvider()` | 显式选 Chat 时仍用 Chat，不能改成 Responses |
| DeepSeek Chat | `deepseekProvider()` | Messages 保留 `/anthropic` 前缀，目录仍走 Chat |
| Anthropic Messages | `anthropicProvider()` | 官方 `2026-10-21` 且不传温度；网关保留原版本与温度策略 |
| Google GenerateContent | `googleProvider()` | `gemini-v1beta` 只加一次版本路径；标准 `gemini` 仍用现有自定义 Interactions API |

自定义网关、官方工厂不支持的协议组合及目录外手动模型继续使用匹配的 Pi API 适配。先解析有效协议和经批准的目标，再选择实现。不得因模型同名把网关流量发往官方端点，也不得因调用失败自动改走另一后端。

### 2.2 统一普通请求、Agent 和选择器的模型信息

- [ ] **先失败：** 在 `pi-model.test.ts` 和 `src/modules/agent/model.test.ts` 对同一个已配置模型分别取普通与 Agent 的运行时结果。选择上下文或输出上限不同于 `128000/8192` 的模型，并验证纯文本模型、支持图片的模型和显式关闭图片的覆盖。当前 Agent 会提前填入固定值，`pi-model.ts` 还会把未知输入能力当作支持图片。
- [ ] **实现：** `resolveSavedModelRequest()` 经 `src/features/models/store.ts`、`host-models.ts` 和 `src/modules/ai/runtime/client.ts` 传递所需模型事实；同步检查 `src/features/document-translation/agent/__tests__/probe-app.tsx` 向 `createAgentModel()` 传递的参数。区分模型固有限制与本次请求的 `maxOutputTokens`，不因请求上限人工增大上下文。移除 `src/modules/agent/model.ts` 的重复默认值。在 `pi-model.ts` 统一解析，普通和 Agent 不各算一遍。
- [ ] **事实优先级：** 保留用户明确的模型级协议、名称和能力覆盖；实际部署报告的上下文及输出限制优先于通用目录。其余能力、成本、`compat`、推理支持及等级映射优先取匹配的 Pi 官方模型，再按字段由 `models.dev` 补足。无法确认输入能力时只默认文本。SDK 必填数值无来源时仅在最终转换处提供明确标注的技术兜底，不能回写为真实目录值或把未知成本解释为免费。
- [ ] **验证：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/features/models/logic.test.ts`、`mise run test-file -- src/features/models/storage.test.ts`。新增“Pi 目录存在但远程列表为空”的同步用例：远程模型标缺失，手动添加与用户覆盖保留；静态目录不能证明密钥可用。再次运行阶段 1 的出站测试，防止真实推理能力使 SDK 重新写入等级。

## 阶段 3：阻止不完整结果进入翻译和 OCR

### 3.1 以终止语义判断成功

- [ ] **先失败：** 在 `src/modules/ai/runtime/client.test.ts` 拆分现有 `Responses refusals and incomplete replies keep their text`。分别注入明确拒答和 `response.incomplete`（`max_output_tokens`，已有文本 `Par`），预期拒绝并返回 `invalid_response`。另以正常完整响应为正例，不能仅根据字符串形式猜测拒答。
- [ ] **实现：** 在 `pi-generation.ts` 检查 Pi 最终消息的 `stopReason`、`rawStopReason` 和原生终态。对 Pi 会折叠为文本的拒答，按需组合 `onProviderStreamEvent`，只保留本轮完成或拒答标记，不另写 SSE 解析器。同步修正单 JSON 转换，不能把拒答块转换成普通文本或给显式未完成结果补成功终态。保留有效单 JSON 网关响应。
- [ ] **逐协议验证：** 覆盖 Chat 的 `length`、Responses 的拒答与未完成、Messages 的 `max_tokens`、GenerateContent 的 `MAX_TOKENS` 与拦截、Interactions 的非完成状态。普通请求只有正常完成且存在有效文本时才可成功。`toolUse` 在 Agent 中是合法的中间轮次；不要把普通文本规则套到工具调度上。取消、超时、权限错误沿用原分类。
- [ ] **命令：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/ai/runtime/pi-generation.test.ts`、`mise run test-file -- src/modules/ai/protocols/gemini/pi-api.test.ts`。同时覆盖流式和实际支持的缓冲响应；已显示部分增量也不能把失败标为成功。

### 3.2 验证最终业务状态，不只测 SDK

- [ ] **先失败：** 通过真实预设调用链返回“部分文本后因长度停止”。断言单模型的文档片段没有成功提交，OCR 没有把半截结果作为识别成功返回，快速翻译没有把失败轮次当成最终成功。若现有测试替换了整个生成函数，至少增加一个从业务入口贯穿 `AiClient` 到 HTTP 边界的用例。
- [ ] **实现：** 检查 `src/features/quick-translate/translate.ts`、`src/features/document-translation/{local-text-job,agent/run,agent/recovery}.ts`、`src/integrations/ocr/channels/ai.tsx`。只修复吞掉错误或提前提交结果的路径。保留预设明确允许的回退，下一模型成功时只采纳其完整结果，不拼接两轮文本。已完成片段与结果未知请求的恢复规则不变。
- [ ] **验证：** `mise run test-file -- src/features/quick-translate/translate.test.ts`、`mise run test-file -- src/features/document-translation/local-text-job.test.ts`、`mise run test-file -- src/features/document-translation/agent/run.test.ts`、`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`、`mise run test-file -- src/features/ocr/recognize.test.ts`。

## 阶段 4：交付证据与停止条件

- [ ] **回归与隐私：** 执行 `mise run test-file -- src/features/document-translation/private-translation.test.ts`、`mise run test-file -- src/integrations/dictionary/channels/channels.test.ts`、`mise run test-file -- src/integrations/detect/channels/channels.test.ts`。检查每个目标发送次数和日志标记；密钥、私密 URL、文档片段、图片、工具参数和远端错误正文不得泄漏。不得恢复实验性响应 Schema。
- [ ] **最终检查：** 在提交候选版本上顺序执行 `mise run verify`，记录格式、静态检查、类型检查、测试通过/跳过/失败数及发布构建。预设 UI 有修改时按仓库要求验证桌面明暗主题、切换模型与保存重开。Windows、macOS 在各自主机用 `mise run package -- --target windows`、`mise run package -- --target macos` 对比同条件包体、冷启动和首次请求耗时。超时或缺失平台不得写成通过。
- [ ] **实机：** 先取得供应商、公开样本和费用上限授权。通过应用的实际模型选择、翻译预设、图片识别和现有文档 Agent 试验入口验证；按路由记录结果，不能用独立 Node SDK 演示代替。无授权时只做离线检查，明确保留未验证项。
- [ ] **记录：** 新增 `docs/analysis/2026-12-13-pi-ai-rework-verification.md`，逐项填写“提交 → 场景 → 应用入口 → 实际 Provider/API → 请求字段存在性与次数 → 最终业务状态 → 测试命令与结果”。只保存脱敏摘要，不保存请求正文。删改旧断言须注明对应新验收用例；唯一明确取消的功能是旧的关闭推理行为，不能借此放宽模型能力或结果完整性要求。

**停止条件：** 官方渠道改发其他目标、默认请求仍携带显式推理控制、拒答或半截文本被提交、取消后额外计费请求、私密数据泄漏，均阻止对应阶段验收。保留失败测试与复现条件，修复后再继续。若只剩实机授权或平台缺失，分别报告“实现已验证”和“发布验收待完成”，不把两者合并为全部完成。
