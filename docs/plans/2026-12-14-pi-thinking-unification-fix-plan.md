# Pi 推理等级统一：验收修复计划

**目标：** 修复官方 OpenAI Chat 将 `off` 编码为正向推理的回归，统一编辑器与请求的能力解析，阻止 `xhigh`、`max` 空映射保存后消失。

**依据：** `main` 的 `315bb4bf`、[原计划](2026-12-14-pi-thinking-unification-plan.md)、[实施报告](../analysis/2026-12-14-pi-thinking-unification-verification.md) 及 `4429819d..315bb4bf` 的独立审核。审核复跑 Messages 专项 14/14 通过；这不能证明 OpenAI Chat 关闭语义正确。

**假设：** 沿用原计划的 `Default` 与 `off` 约定。保留第三方自定义值、模型保存快照、主备独立选择和两组 DeepSeek Messages 修复。不升级 SDK，不改存储格式，不增加供应商请求或重试。

**架构：** 渠道定义提供官方根限定的兼容约束。`resolveThinkingModel()` 一次解析有效模型、可选等级及映射错误，编辑器、预设、普通生成和 Agent 共用。Pi 负责等级集合和编码，Langnext 只补充已证实的限制与配置校验。

**技术栈：** TypeScript、NSH QuickJS、`nsh/test`、`@earendil-works/pi-ai@1.10.0`、`mise`。

---

## 文件与验收入口

| 任务 | 修改文件 | 公开入口及结果 |
| --- | --- | --- |
| 1 · P1 官方 Chat 关闭语义 | `src/modules/ai/providers/openai/definition.ts`、`src/modules/ai/contracts/provider.ts`、`src/modules/ai/runtime/thinking-levels.ts`、`src/modules/ai/runtime/pi-model.ts` | `AiClient.generateText()` / `streamText()`：非法映射零请求；显式关闭发送 `none`，默认不发送控制字段 |
| 2 · P1 唯一有效模型 | `src/modules/ai/runtime/pi-model.ts`、`src/modules/ai/runtime/pi-providers.ts`、`src/modules/ai/runtime/thinking-levels.ts`、`src/modules/ai/runtime/pi-generation.ts` | `resolveThinkingModel()` / `resolvePiModel()` / `createAgentModel()`：同一输入得到相同可执行映射，校验不再查第二次目录 |
| 2 · 界面及消费路径 | `src/features/models/store.ts`、`src/features/models/edit-model-dialog.tsx`、`src/features/models/thinking-levels-field.tsx`、`src/features/presets/model-choices.ts` | `resolveSavedModelRequest()`、`resolveModelThinkingLevelInfo()`、编辑器预览和 `translateWithPreset()`：显示、保存、实际发送一致 |
| 3 · P2 空值校验 | `src/features/models/thinking-levels-field.tsx`、`src/features/models/edit-model-dialog.tsx`、`src/modules/ai/runtime/thinking-levels.ts` | `validateThinkingLevelRows()` 和模型编辑弹窗：无效行不可保存，修正后可重载并执行 |

按 `/tdd` 逐个场景先红后绿。每项用列出的同一命令复现失败、实施最小修复并复跑。纯重构以行为测试保护，不制造人为失败。只在 `fetchImpl` 或 NSH 网络边界截获请求，不替换 Pi 编码器。

## 任务 1：恢复官方 OpenAI Chat 的输入约束

**复现：** `thinking-levels.ts` 的 `resolveOpenAICompatibleRule()` 在缺少具体兼容声明时返回 `open-string`。审核用官方 `gpt-5.2` 切到 `openai-completions`，发现 `off → high` 和 `high → bogus` 均通过校验，Pi 分别编码为 `reasoning_effort: "high"` 和 `"bogus"`。

- [ ] **红：** 在 `src/modules/ai/runtime/client.test.ts` 用正式 `openai` 定义、默认官方根、`gpt-5.2` 和显式 Chat 覆盖重现两个反例。每次只配置被测档位，直接请求须返回 `invalid_request`，捕获请求数为 0。先跑 `mise run test-file -- src/modules/ai/runtime/client.test.ts`，确认原实现错误发出了请求。
- [ ] **绿：** 用 `isOfficialRoot()` 对完整配置根做匹配，在 OpenAI 渠道定义声明官方 Chat 的 effort 约束。沿用现有渠道策略入口；若 Pi 的 `compat` 没有对应字段，将校验约束作为渠道定义的可选业务字段，不伪造 Pi 字段。不要按 URL 子串、模型名称或仅凭 `providerTypeId` 判断。`gpt-5.2` 在本地目录中是 Responses 模型，不能要求先命中同 API 目录项才应用官方 Chat 约束，也不能复制 Responses 的路径、头或整个 `compat`。
- [ ] **正向值：** 官方 Chat 的正向映射必须是 Pi 正向等级中的可表达值，保留已有已知模型限制。拒绝 `bogus` 和正向等级映射为 `none`。不得把本地自定义表本身当成供应商能力证据。第三方同名模型仍能使用 `medium → vendor_fast`；非官方根与官方域名下的代理路径不得继承官方策略。
- [ ] **关闭语义：** `Default` 省略 `reasoning_effort` 和 `thinking`。支持关闭的官方 Chat 模型显式 `off` 只允许关闭值 `none`，不得把错误的显式值悄悄改写。已选择 `off` 且使用原生转换时，对已证实支持 `none` 的模型在临时 Pi 映射中补 `off: "none"`；已禁用或无法确认可关闭时不提供该选项，直接显式请求应拒绝。不可把 `off: null` 恢复成可用档位。
- [ ] **修正冲突测试：** 基线 `client.test.ts:3573–3585` 将官方 `gpt-5.2` 的原生 `off` 断言为不发字段，与原计划第 53 行冲突。保留同一模型和调用，改为断言实际关闭 `reasoning_effort: "none"`，另保留前后两次 `Default` 无字段的断言。补 `Default → medium 映射 high → off → Default` 和非法请求零出站；不能删掉原生 `off` 场景。
- [ ] **验收：** 重跑 `mise run test-file -- src/modules/ai/runtime/client.test.ts`。核对上述序列、两个非法映射、第三方自定义映射、DeepSeek Chat 的固定开关及 Responses 用例全部通过。不要只检查 `validateThinkingLevelEntry()` 的返回值。

## 任务 2：让所有入口消费同一份有效模型

**复现：** 基线中 `resolveThinkingModel()` 仅由 `resolvePiModel()` 调用，其返回的 `levels` 没有生产消费者。预设和模型存储通过 `selectableThinkingLevels()` 另算一次；`resolveThinkingValueRule()` 即使拿到 `context.model` 仍调用 `officialRuleModel()`。同一配置可能得到不同结果。

- [ ] **红：** 在 `src/modules/ai/runtime/pi-model.test.ts` 用禁止 `off` 的 `gemini-interactions` 配置和保存的 `off` 选择，比较 `resolveThinkingModel().levels` 与实际可执行集合。另用 Gemini 3.1 Pro 的 `low → minimal`、`medium → high`，要求只排除非法项。当前仅调用 `getSupportedThinkingLevels()` 的返回结果不能剔除这些不合法目标。运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。
- [ ] **单向依赖：** `pi-model.ts` 负责路由、官方根、目录匹配、渠道补丁及有效模型构造；`thinking-levels.ts` 仅接受已解析数据，执行纯映射规范化和输入校验，不导入注册表或目录查询。将 Gemini Interactions 等确需跨 API 的已知模型约束作为只读输入，在同一次解析中取得，不将来源模型当成目标请求模型。
- [ ] **单次解析：** 在现有 `resolveThinkingModel()` 中先应用保存快照或自定义表，构造候选 Pi 模型，再按 Pi 顺序取等级并校验映射。返回有效 `model`、可执行 `levels` 和按等级索引的拒绝原因。对不可用行只在临时 Pi 映射中标记 `null`，不修改用户保存值。保留 `reasoning: false`、自定义空表只显示 `Default` 的产品规则。校验原始行要早于过滤，不能丢失错误原因。
- [ ] **消除重复路径：** 移除 `officialRuleModel()`、重复 `ruleCompat()` 查询及无调用者的 `resolveOfficialPiModelForRules()`；如仍需其跨 API 匹配逻辑，把逻辑合入上游解析。`selectableThinkingLevels()` 删除或仅作为共享结果的读取器。不得用 `as unknown as Model<Api>` 的局部对象代替实际模型。不得在校验每一行时重新构建模型或重新查目录。
- [ ] **界面与保存：** 编辑器使用未保存的 API、渠道根和当前行预览；预设读取保存配置；`resolveSavedModelRequest()` 从同一结果输出 `facts.thinkingLevels` 和映射，不再独立拼装。预览无需凭据、网络或默认全局注册表替换注入的注册表。仍保留用户自定义开关、删除行、重新同步及主备模型独立绑定。
- [ ] **执行：** `resolvePiModel()` 复用有效模型；`pi-generation.ts` 使用该次解析的等级及错误，不再次查询目录。直接非法请求仍须零出站；已保存预设的失效绑定在业务选择阶段回到 `Default`，下次保存清理，不能通过捕获请求异常重发实现。Agent 与普通调用使用同一有效模型，不改变调度与翻译工具的等级隔离。
- [ ] **交叉验收：** 在 `src/features/presets/presets.test.tsx`、`src/features/quick-translate/translate.test.ts` 对同一保存配置验证预设选项、失效回退和出站字段，覆盖任务 1 的非法值及合法非同值映射。运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/features/presets/presets.test.tsx`、`mise run test-file -- src/features/quick-translate/translate.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`。
- [ ] **结构验收：** 用 `git grep -nE 'resolveThinkingModel\(|officialRuleModel\(|resolveOfficialPiModelForRules\(|selectableThinkingLevels\(' -- src` 追踪实际生产调用。允许共享包装函数；必须能从编辑器、预设、保存请求和 Agent 追到同一入口，并证明 `levels` 被消费。仅同名函数、注释或 grep 命中数量不能作为通过依据。

## 任务 3：阻止空的扩展档位被静默丢弃

**复现：** `customTableLevels()` 排除空的 `xhigh`、`max`，但 `validateThinkingLevelEntry()` 允许 `native: true` 的空值通过。编辑器切换档位时仅更新 `level`，可以沿用上一行状态中的原生转换标记。

- [ ] **红：** 在 `src/features/models/models.test.tsx` 从允许原生转换的空值 `low` 行开始，分别改成 `xhigh`、`max`，不填写目标直接保存。选择允许显式映射的模型，确保两个选项未被占用。预期弹窗保留、焦点定位到错误行、持久化状态不变。用 `mise run test-file -- src/features/models/models.test.tsx --filter "model editor"` 复现旧行为。
- [ ] **绿：** 在共享行校验中，扩展档位缺失、空字符串或纯空白映射一律要求明确值，不能被旧 `native` 标记放行。编辑器换档时根据新等级重新判断原生转换资格，保留已输入的非空值，不自动猜测 `max → high`。复用现有 `models.error.thinkingLevelValueRequired` 和错误行聚焦逻辑。普通档位合法的原生空值保持不变。
- [ ] **持久化与请求：** 在 `src/modules/ai/runtime/thinking-levels.test.ts` 覆盖原生标记、空白和历史空行。历史无效行可重新打开修正，修正前不作为可选等级。修正为合法映射后保存重载，检查预设可选及真实出站。使用支持 `max` 的 DeepSeek 官方 Messages 核对 `max → max`，并保留独立的非同值映射用例，不能以显示了档位替代实际编码断言。
- [ ] **验收：** 重跑编辑器命令及 `mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。确认关闭再开启自定义、空表、未收录模型和原生普通档位测试仍通过。

## 最终验证与交付

- [ ] 串行运行 `mise run verify-fast`、`mise run test`。核对两组 DeepSeek Messages、OpenAI Chat、Responses、Gemini、预设回退、文档恢复和 Agent 用例实际执行。Windows 执行 `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"`，确认错误焦点和修正后保存行为。若补充文案，使用 `t()` 并同步 `locales/en.yml`、`locales/zh-CN.yml`。
- [ ] 在 `docs/analysis/2026-12-14-pi-thinking-unification-verification.md` 追加复验章节，保留原始记录，修正关于「所有入口已经统一」的结论。列明每项失败复现、命令、通过和跳过数、实际调用链、未验证范围及提交号。每个完成任务只提交相关文件，使用 Conventional Commits，本地提交不推送。
- [ ] **真实 Go 验证单列。** 可按已有授权使用主目录 `.env` 中的 `OPENCODEGO_KEY`，若可能产生额外费用先确认上限。仅使用官方 Go 根、公开短文本和正式 Langnext 业务入口，经 `src/services/http.ts` 发送最少请求，禁用代理和跨渠道回退。不得打印或提交凭据、会话 ID、正文或原始响应。分别记录客户端编码、服务端接受与强度生效证据；HTTP 成功不能证明强度已生效。未执行时注明原因，不阻塞三项离线修复，不宣称已完成真实服务端验收。
- [ ] **停止条件：** 显式 `off` 仍可能发送正向值或被当成默认、非法值进入网络、界面和请求仍各自计算能力、无效行能保存后消失，任一出现均不得完成验收。不得通过删除负例、放宽断言、自动切换协议或增加重试规避问题。
