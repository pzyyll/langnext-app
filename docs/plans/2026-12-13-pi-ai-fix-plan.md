# pi-ai 修复计划：模型输出上限与文档截断

**目标：** 让官方 Provider 使用 Langnext 合并后的模型，并通过实际出站请求、文档恢复和渲染结果验证修复。

**依据：** 实施分支 `dsh-eaf077c9-7c0e` 的 `82fa4197`、[返工计划](2026-12-13-pi-ai-rework-plan.md) 第 2.2、3.2 节、[返工验证记录](../analysis/2026-12-13-pi-ai-rework-verification.md) 和本轮独立离线复现。

**假设：** 保留现有模型配置优先级和 Pi 的上下文预算规则。文档截断目前缺少业务验收，尚未证实存在提交错误。只在测试复现错误后改相应业务代码。

**架构：** `resolvePiModel()` 合并模型信息，`stream` 和 `streamSimple` 把同一个有效模型传给官方 Provider。普通生成和 Agent 共用该委托。文档工具通过 `translateWithPreset()` 翻译片段，成功后才能提交；本地文档任务独立管理进度和渲染。

**技术栈：** TypeScript、NSH QuickJS、`pi-ai`、`pi-durable`、SQLite、`nsh/test`、`mise`。

---

## 基线与范围

在 `82fa4197` 上，`src/modules/ai/runtime/pi-model.ts:233-239` 的两个委托忽略传入的模型，重新使用 `official.model`。以短提示、`contextLimit: 12000`、`modelFacts.maxTokens: 512`、未指定 `maxOutputTokens` 为例，独立验收在 HTTP 发送边界捕获到：

| Anthropic Messages 路径 | 解析后的 `maxTokens` | 实际 `max_tokens` | 目标 |
| --- | ---: | ---: | ---: |
| 官方 `claude-haiku-4-5` | 512 | 64000 | 512 |
| 目录外 `custom-model` | 512 | 512 | 512 |

这是已复现的普通生成缺陷。不能把该数值外推到所有供应商或显式指定输出上限的请求。单独检查 `model.maxTokens` 会漏掉它。

只在本分支修复。不得恢复 `disableReasoning`、新增推理等级、改模型目录、增加供应商、替换官方 Provider、调整恢复协议或升级依赖。联网、跨平台打包和性能对比仍属发布验收，不作为本轮离线修复的完成证据。

## 文件与公开测试边界

| 任务 | 文件与职责 | 观察点 |
| --- | --- | --- |
| 1.1 | 修改 `src/modules/ai/runtime/pi-model.ts`；测试 `src/modules/ai/runtime/client.test.ts` | `AiClient.generateText()` → `streamSimple` → 最终 HTTP 请求 |
| 1.2 | 同一实现文件；测试 `src/modules/ai/runtime/pi-model.test.ts` | `resolvePiModel()` 返回的 `models.stream()` → 最终 HTTP 请求 |
| 2 | 测试 `src/modules/agent/model.test.ts`；仅在传参丢失时修改 `src/modules/agent/model.ts` | `createAgentModel()` → `agent.models.streamSimple()` → 最终 HTTP 请求 |
| 3.1 | 测试 `src/features/document-translation/agent/recovery.test.ts`；新增隔离测试入口 `src/features/document-translation/agent/__tests__/truncation-app.tsx` | `startDocumentAgent()`、`SqliteTranslationJournal.committed()`、`resumeDocumentAgent()` → 提交与重发结果 |
| 3.2 | 测试 `src/features/document-translation/private-translation.test.ts`，参考 `src/features/document-translation/local-text-job.test.ts` 的原生端口 | `createLocalTextJob().start()`、`retry()` → 进度、渲染输入和输出字节 |

实现前确认上述边界。按 `/tdd` 逐项执行，先写一个场景，运行该项命令，再做最小修复并重跑同一命令。已被前一步修复或基线已通过的覆盖项，记录首次结果，用独立对照证明测试确实走到目标路径；不故意破坏生产代码制造失败。

## 任务 1：修复官方委托（P0）

### 1.1 普通生成使用有效模型

- [ ] **先复现。** 在 `client.test.ts` 用 `createBuiltInHarness()` 和 `anthropicSse()` 返回完整短文本。选 `providerTypeId: "anthropic"`、`protocolId: "anthropic"`、`baseUrl: null`、测试凭据和上表官方模型。传入文本能力、上下文和输出上限；请求中省略 `maxOutputTokens`。断言生成成功，只发一次 `POST https://api.anthropic.com/v1/messages`，解析捕获的请求体并断言 `max_tokens === 512`。
- [ ] **修复。** 仅将 `streamSimple` 委托的模型参数从目录原件换成传入的有效模型。保留官方工厂、渠道凭据、兼容配置、请求头、推理字段清理和 `protectedStream()`。不要修改共享目录对象，不在 HTTP 层重写 `max_tokens`。
- [ ] **对照。** 依次验证同一官方模型显式指定 `maxOutputTokens: 128` 时发送 `128`，移除模型和请求覆盖后短输入恢复目录默认 `64000`，目录外模型仍发送 `512`。每次使用新响应。检查官方 `anthropic-version` 头未丢失，未发送 `thinking` 或 `output_config.effort`。保留既有无推理参数测试。

修复前后运行 `mise run test-file -- src/modules/ai/runtime/client.test.ts`。首次应在实际请求上得到 `64000` 而不是 `512`；修复后全部通过。若首次失败是路由、凭据或流格式错误，先修测试输入。

### 1.2 覆盖另一条流式入口

- [ ] **先复现。** 在 `pi-model.test.ts` 复用 `anthropicSseResponse()` 和同一组官方参数，用 `fetchImpl` 捕获请求。直接消费 `models.stream(model, context).result()`，不传请求级上限。断言正常 `stop`、只请求一次且 `max_tokens === 512`。不要再次测成 `streamSimple`。
- [ ] **修复。** 让 `stream` 同样转发有效模型。模型限制继续按显式解析选项、`modelFacts`、官方目录、现有默认值的顺序选取。请求级上限只作用于本次请求，不回写模型或放大上下文。

修复前后运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。预期旧委托仍发送目录上限，修复后为 `512`。现有四家官方路由、同名网关及凭据隔离测试必须继续通过。

## 任务 2：验证 Agent 实际发送的上限（P1）

- [ ] 在 `model.test.ts` 用 `createAgentModel()` 构造任务 1.1 的官方模型。显式使用 `baseUrl: null`，不沿用网关测试地址。通过 `fetchImpl` 捕获请求，复用 `namedSseResponse()` 的合法 Messages 事件，消费 `agent.models.streamSimple(agent.model, { messages: [userMessage(...)] }).result()`。断言 `stop`、官方地址、一次请求、版本头、无推理控制字段和 `max_tokens === 512`。
- [ ] 再用同一官方模型创建独立实例，保留 `modelFacts.maxTokens: 512`，显式传 `CreateAgentModelOptions.maxTokens: 256`。按前者、后者、前者的顺序发送，分别断言 `512`、`256`、`512`。这能区分覆盖生效与污染共享模型。不要在 `streamSimple` 的请求选项里传上限来掩盖问题。
- [ ] 若仍失败，检查 `createAgentModel()` 转发的选项和任务 1 的共享委托。只修实际丢值处，不在 Agent 内另算默认值或重复构造请求。

运行 `mise run test-file -- src/modules/agent/model.test.ts`。任务 1 后预计直接通过；如复现遗漏，保留失败证据，修复后重跑。仅比较普通与 Agent 的模型属性不算通过。

## 任务 3：证明截断不会产生成功文档（P1）

两个场景均使用单模型 AI 预设、固定 `en` → `zh` 和公开短文本。在翻译请求的 HTTP 边界返回合法 Chat SSE：先发非空 `delta.content`，再发 `finish_reason: "length"` 和 `[DONE]`。完整对照换成不同的完整译文和 `stop`。不得直接伪造 `translateWithPreset()` 失败、返回空文本、模拟断网或让备用模型代答。

### 3.1 Agent 失败片段不提交，恢复时重新翻译

- [ ] 在 `recovery.test.ts` 通过 `open()` 加载表中的测试入口。参考 `src/features/document-translation/agent/probe.test.ts` 的工具调用和 `src/features/quick-translate/translate.test.ts` 的单模型存储种子。用 `makeSeedStorage()`、`PRESETS_STORAGE_KEY` 和隔离的 `network` 准备翻译渠道。入口初始化 AI 模块，调用 `loadModelsState()`、`presetsStore.load()`，使用临时 SQLite 文件和仅授权 `s1` 的 TXT。不要使用原有 DeepLX 成功夹具替代 AI 翻译。
- [ ] 区分两个 URL：调度模型正常调用 `translate_segment(s1)`，随后正常回复 `done`；只有工具内的预设翻译响应被截断。断言预设确实发出一次请求，首次任务返回 `ok: false`、`cancelled: false`、`code: "incomplete"`。重新打开该库，通过 `documentTaskId(sourceFingerprint(bytes))` 和 `SqliteTranslationJournal` 验证 `committed("s1") === null`，`unknownSegments()` 为空。关闭检查连接。
- [ ] 保持文件、授权、预设、模型和数据库路径不变，显式调用 `resumeDocumentAgent()`，不传 `confirmUnknown`。这次工具得到完整回复。断言预设累计只请求两次，恢复成功且只有一条 `s1` 完整译文；重新打开后也只读到该译文。入口只输出状态、计数和比较结果，不展示正文或密钥。按现有测试方式在 `finally` 关闭连接并清理测试库。
- [ ] 若出现误提交，先定位 `src/features/document-translation/agent/run.ts` 的工具结果与 `finish()`，再检查 `src/features/document-translation/agent/recovery.ts` 的日志状态。明确失败应调用 `failed()` 而非 `complete()`；真正发送后结果未知的请求仍须确认。不要靠忽略已提交记录来迫使恢复重发。

运行 `mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。截断必须失败且未提交，完整恢复必须成功。若基线通过，仅补测试；若失败，修复后重跑，并确认原有已提交片段复用和未知请求确认用例仍通过。

### 3.2 本地任务不得渲染半截译文

- [ ] 在 `private-translation.test.ts` 复用 `aiPreset()`、`resolution()`、`withBoundary()` 和 `eventResponse()`。原生 `prepare` 返回两个短段，记录 `onProgress` 与 `render` 入参。`ports.translate` 只转接真实 `translateWithPreset()` 并注入模型解析，保留传入的 `privacy: "document"` 和取消信号；不替换 `streamText`。
- [ ] 第一段完整，第二段截断。断言 `start()` 返回 `ok: false`、`code: "translation"`、`retryable: true`，没有成功字节，没有进入 `render` 阶段，也没有报告两段全部完成。此时只有两次翻译请求。
- [ ] 显式调用 `retry()`，第二段改为完整响应。验证请求顺序为第一段、第二段、第二段；只渲染一次，入参是按原顺序排列的两条完整译文，不含截断片段。只有这次返回成功字节。若失败，仅修 `src/features/document-translation/local-text-job.ts` 中已证实的完成计数、重试位置或渲染条件。

运行 `mise run test-file -- src/features/document-translation/private-translation.test.ts`。首次即通过则保留测试；否则修复后重跑同一命令。再运行 `mise run test-file -- src/features/document-translation/local-text-job.test.ts`，确认既有重试、取消和渲染测试通过。

## 交付与停止条件

- [ ] 所有请求仍经 `src/services/http.ts`。仅使用离线测试边界和虚构凭据，未匹配的请求直接失败。不得记录原始请求体、文档、译文、凭据或私密响应。不得修改用户存储或真实任务库。
- [ ] 在实施工作树根目录串行运行 `mise run verify-fast`，通过后运行 `mise run test`。确认新增用例实际执行、零失败，报告跳过项与原因。超时或缺失结果按未验证处理，不沿用上轮通过数。
- [ ] 在 `docs/analysis/2026-12-13-pi-ai-rework-verification.md` 追加独立的修复复验小节，保留原记录。列明代码提交、命令、实际出站上限、首次与恢复状态、请求和渲染次数，区分已复现缺陷与首次即通过的覆盖项。不要把离线测试写成供应商实测。
- [ ] 按任务本地提交，不推送，不改 `main`。只有两条官方委托、普通与 Agent 出站值、文档恢复与渲染结果均有直接证据，且项目检查通过，才关闭本轮修复。
