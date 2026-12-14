# 修复 OpenAI Chat 跨 API 推理限制与重复目录读取

**目标：** 在 OpenAI 官方渠道切换到 Chat Completions 后，继续校验具体模型能接受的推理值。一次路由解析最多读取一次 Pi 对话模型目录，执行模型和能力约束使用同一份目录快照。

**依据：** `main` 的 `e01e7080`、[上一轮修复计划](2026-12-14-pi-thinking-unification-fix-plan.md) 第 32–33、44 行，以及本轮对 `resolveThinkingModel()` 的离线复核。上一轮已拦截 `off → high`、`high → bogus` 和扩展档位空值，不重新实施这些修复。

**假设：** 延续原计划的保守关闭策略：无法确认支持 `none` 时，不提供 `off`。本次只收紧官方 OpenAI Chat 的模型约束，不改变第三方网关的自定义能力，不迁移已保存数据，不升级 SDK。

**架构：** 共享路由只读取一次目录，分开选择执行模型和只读能力依据。OpenAI 渠道声明可以借用同一模型的 Responses 推理限制；Pi 仍按用户所选 API 编码请求。模型编辑器、预设、普通生成和 Agent 继续消费现有统一解析结果。

**技术栈：** TypeScript、NSH QuickJS、`nsh/test`、`@earendil-works/pi-ai@1.10.0`、`mise`。

---

## 1. 复核结果和边界

[Chat Completions 参考](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create) 中的 `reasoning_effort` 枚举是接口可识别值的合集，不代表每个模型都支持全部值。[GPT-5](https://developers.openai.com/api/docs/models/gpt-5) 支持 `minimal / low / medium / high`；[GPT-5.2](https://developers.openai.com/api/docs/models/gpt-5.2) 支持 `none / low / medium / high / xhigh`。本地 Pi 目录对这两个模型的映射与官方文档一致，但均列在 `openai-responses` 下。

| 输入：官方 `openai-completions` | 基线解析结果 | 目标 |
| --- | --- | --- |
| `gpt-5`，自定义 `off → none` 或原生 `off` | 允许 `none` | 不提供关闭；直接选择时零请求 |
| `gpt-5.2`，自定义 `high → max` | 允许 `max` | 拒绝非法目标；不能静默改为 `high` |
| `gpt-5.2`，原生 `off` | 补 `none` | 保持；显式关闭与默认严格分开 |
| `gpt-5.2`，`medium → high` | 允许 `high` | 保持；按映射目标而不是本地名称校验 |
| 未收录模型，原生 `off` | 自动补 `none` | 无关闭依据，不补值、不提供关闭 |
| 同名模型，非官方根，`medium → vendor_fast` | 允许自定义值 | 保持原值，不套用官方限制 |

这里的反例使用保存的自定义配置或显式调用，不表示未编辑的内置模型都会出现错误。`getModels()` 读取的是本地目录，不是网络调用。用计数包装器委托真实 OpenAI 工厂，单次 `resolveThinkingModel()` 在官方 Chat、官方 Responses、非官方路径分别调用 `getModels()` 2、3、0 次。此项属于重复工作和一致性问题，不是重复计费，也没有测得性能损失。

## 2. 文件与验收入口

| 责任 | 修改文件 | 公开验收入口 |
| --- | --- | --- |
| 单次目录快照与执行绑定 | `src/modules/ai/runtime/pi-providers.ts`、`src/modules/ai/runtime/pi-model.ts` | `resolveThinkingModel()`、`resolveThinkingRuleContext()`、`resolvePiModel()`：同一次决策使用同一目录，仍按用户选择的 API 执行 |
| 官方模型限制 | `src/modules/ai/contracts/provider.ts`、`src/modules/ai/providers/openai/definition.ts`、`src/modules/ai/runtime/thinking-levels.ts` | `AiClient.generateText()` / `streamText()`：非法值零出站，合法值到达 Chat 请求体 |
| 编辑和消费 | 优先只补下文测试。核对 `src/features/models/edit-model-dialog.tsx`、`src/features/models/store.ts`、`src/features/presets/model-choices.ts` | `resolveModelThinkingLevelInfo()`、`resolveSavedModelRequest()`、`translateWithPreset()`、`createAgentModel()`：预览、保存和执行一致 |

按 `/tdd` 逐个场景先红后绿。先做任务 1，为任务 2 提供唯一的目录输入。每个行为用下列同一命令先确认预期失败，再做最小修复并复跑。已有正确行为用回归测试保护，不人为制造失败。

## 3. 实施任务

### 任务 1 · P2：一个解析过程只读取一次目录

- [ ] **红：** 在 `src/modules/ai/runtime/pi-model.test.ts` 中通过 `createAiRegistry()` 注册隔离的 OpenAI 定义。包装其真实 Pi 工厂的公开 `getModels()`，仅累计调用次数，原样返回真实目录。注册、准备 `modelFacts` 后清零，再分别调用一次 `resolveThinkingModel()`。官方 `gpt-5.2` Chat 与 Responses 各应读 1 次，`https://api.openai.com/custom-proxy` 应为 0 次。基线前两例分别为 2 和 3。运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。
- [ ] **绿：** 在 `resolveThinkingRoute()` 完成 `resolveOperation()` 与完整官方根判定后，按需取得一次 `officialPiChatModels(provider)`，在本次调用内复用。调整 `resolveOfficialPiProvider()`、`supportsPiFactoryApi()` 和 `targetCatalogModel()` 的输入，或合并仅有一个调用者的辅助函数。不得在这些分支重新取目录。保留 `piApis` 显式声明的优先级；否则用本次渠道完整目录判断工厂是否实现该 API，不能只看当前模型 ID。
- [ ] **执行隔离：** 只有模型 ID 和 API 均匹配的条目可作为执行模型。工厂支持目标 API 但条目未命中时，保留现有 `model: null` 和工厂分派；工厂不支持时用已有直接绑定。非官方根不查官方目录，不接收专属头。不能因借用了能力约束就把 Chat 请求路由到 Responses。
- [ ] **边界：** 一次是指一次 `resolveThinkingRoute()`，不是跨预览、保存和发送的全局缓存。保留按定义隔离的工厂缓存，不缓存用户模型、凭据或会话。另测同一模型切换 API、手动模型、多 API 工厂及 Gemini Interactions 原有只读约束。计数断言必须和最终模型 API、地址及绑定断言一起通过。重跑任务 1 命令。

### 任务 2 · P1：按具体模型限制官方 Chat 推理值

- [ ] **红：** 在 `src/modules/ai/runtime/client.test.ts` 的 `OpenAI Chat` 用例中加入上表负例。先分别验证 `gpt-5` 的显式 `off → none`、`gpt-5.2` 的 `high → max`，再覆盖原生关闭与目录外模型。传入含该档位的有效保存事实，不能通过删掉被测档位、缺少密钥或返回模拟 HTTP 错误获得假通过。直接调用必须返回 `ProviderProtocolError`、`kind: invalid_request`，请求数为 0。运行 `mise run test-file -- src/modules/ai/runtime/client.test.ts --filter "OpenAI Chat"`，确认基线错误进入发送路径。
- [ ] **绿：** 在 `OfficialThinkingValuesInput` 中提供本次快照中同 ID 候选的只读推理信息，限 `api`、`reasoning`、Pi 可用等级及映射。复用 `resolveOfficialThinkingValues()`，不在共享代码增加 `provider.id === "openai"` 分支。仅在官方 OpenAI Chat 下，先取精确 Chat 条目；没有时才取同 ID 的 Responses 条目作为能力参考。不得按前缀、相似名称或其他渠道猜测。保留 Gemini Interactions 已有特例，不让任意渠道自动跨 API 借用限制。
- [ ] **正向值：** 对有明确能力的模型，使用 Pi `getSupportedThinkingLevels()` 和目录映射得到可表达的正向目标值，与 Chat 正向枚举取交集。校验最终发送的值，不能要求本地行名也在目标集合内。原生转换同样受限：在 `resolveThinkingValueRule()` 中检查省略映射时实际会发送的值，不得只收窄 `values` 而保留无条件的 `allowNative: true`。补测 `gpt-5.2` 的原生 `minimal` 被拒绝，但自定义 `minimal → high` 可用；`max` 不可作为目标。目录明确为 `reasoning: false` 的官方模型不提供推理选项。没有可靠模型级资料的目录外模型保持上一轮官方 Chat 的正向枚举校验，不扩展到任意字符串。不可从用户自定义表反推官方能力。
- [ ] **关闭值：** 仅在模型支持推理、Pi 允许 `off` 且该模型有明确 `off → none` 依据时，在 `OfficialThinkingValues` 返回 `off: "none"`。其余情况仍返回带正向约束的对象，但省略 `off`；不能返回 `null` 退回开放字符串规则。`off: null`、缺少关闭依据或未收录时，不接受自定义 `off → none`，也不自动补 `none`。保存时明确排除的档位不得因目录支持而被补回。`Default` 始终不发推理字段。
- [ ] **隔离：** 目录只限制映射，不覆盖用户选择、推理开关、上限、上下文或自定义表。不得复制另一 API 的 `compat`、头、地址、工厂绑定。所有约束只作用于当次临时模型，并通过现有 `levels`、`levelErrors` 和 `rules` 传给调用方。
- [ ] **验收：** 重跑任务 2 命令。用真实 Pi 编码器和 HTTP 捕获验证 `gpt-5.2` 的 `Default → medium 映射 high → off → Default` 始终走 `/v1/chat/completions`，`reasoning_effort` 依次为缺省、`high`、`none`、缺省。保留 `off → high`、`high → bogus`、正向映射为 `none` 的零请求断言。非官方根和官方域名下的代理路径仍可发送 `vendor_fast`。

### 任务 3：验证编辑器、预设、翻译和 Agent 使用一致的限制

- [ ] **隔离旧夹具：** `src/features/models/models.test.tsx:544` 的表格往返用例把官方 `gpt-4o` 当成支持 `off / max` 的模型，但 Pi 1.10.0 将其标为 `reasoning: false`。仅给需要任意档位的编辑器用例传入独立第三方渠道种子，保留原来的增删、顺序、开关、重载和快照断言，勿修改共享 `sampleChannels()` 默认值。另在官方根断言用户表不能让 `gpt-4o` 获得 `off`，避免为迁就夹具放宽生产逻辑。
- [ ] 在 `src/features/models/models.test.tsx` 中切换尚未保存的 API 到 Chat。给 `gpt-5.2` 设置 `high → max`，应阻止保存并定位错误行；改为 `high → xhigh` 后可保存、重载。`gpt-5` 不提供可用的 `off`，已有非法行可修正，不自动删除。运行 `mise run test-file -- src/features/models/models.test.tsx --filter "model editor"`。
- [ ] 在 `src/features/presets/presets.test.tsx` 与 `src/features/quick-translate/translate.test.ts` 复用现有官方 Chat 隔离存储场景。分别覆盖模型显式覆盖和跟随渠道默认。已保存但失效的 `off` 在预设显示 `Default`，不重新保存直接翻译只发一次无推理字段的请求，保存后清理失效绑定；其他模型的有效绑定不变。不得将直接调用的非法值也静默降为默认。运行 `mise run test-file -- src/features/presets/presets.test.tsx` 和 `mise run test-file -- src/features/quick-translate/translate.test.ts`。
- [ ] 在 `src/modules/agent/model.test.ts` 扩展现有有效映射测试。比较相同配置下 Agent 与普通生成的临时映射，确认禁止的值不会被 Pi 补回。运行 `mise run test-file -- src/modules/agent/model.test.ts`。若业务入口仍不一致，修复共享解析或调用参数，不在 UI、翻译或 Agent 各加一份模型名单。

## 4. 交付与停止条件

- [ ] 串行运行 `mise run verify-fast`、`mise run test`。确认本轮用例和既有 DeepSeek、Go Messages、Gemini、扩展等级、主备回退及文档恢复用例实际执行。Windows 窗口验收运行 `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"`。若其他进程锁定测试程序，使用隔离的 `CARGO_TARGET_DIR` 或等待其结束，不终止用户进程。构建失败或筛选到 0 项不可记为通过。
- [ ] 在[原验证报告](../analysis/2026-12-14-pi-thinking-unification-verification.md)追加复验记录，分开列明前一轮三个提交和本轮实际执行的命令、失败复现、通过及跳过数、目录读取计数和脱敏出站字段。缺失的历史证据写明未留存，不用旧报告代替新结果。
- [ ] 只用 `fetchImpl` 或 NSH 网络边界做离线验证，保留 `src/services/http.ts`。无需读取 `.env`、真实调用供应商或产生费用。模型文档、Pi 目录和离线出站均不证明账号权限。OpenCode Go 真实强度验证仍为独立未验证项，不扩大本轮范围。
- [ ] 如目标 API 的官方文档与已安装 Pi 目录明确冲突，报告具体模型与值，暂停该组合，不擅自升级 SDK 或复制整套供应商规则。若官方根非法值仍出站、合法映射被误删、代理继承官方策略、Chat 被改发 Responses 或单次解析重复取目录，不得验收。每个完成任务独立本地提交，不推送。
