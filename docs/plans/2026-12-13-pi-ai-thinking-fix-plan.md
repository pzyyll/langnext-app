# pi-ai 二次修复计划：让保存的推理映射实际生效

**目标：** 用户为模型保存的档位和 API 参数值必须能在预设中选择，并在对应模型的实际请求中生效。不能表达的映射必须明确拒绝。

**依据：** `dsh-eaf077c9-7c0e` 分支 `46bdeab0`、[原 Fix 计划](2026-12-13-pi-ai-fix-plan.md) 的任务 2、5、6、7、8.1、[实施记录](../analysis/2026-12-13-pi-ai-rework-verification.md) 和第二轮功能审核。

**范围：** 只修审核指出的六项缺口。不重做模型发现、同步、预设排序和文档恢复，不新增渠道、推理控制项或重试机制。不升级依赖，不改 `main`。

**架构：** 初始化仍按 Pi → `models.dev` 补全模型。保存后从当前模型配置生成一份有效事实，供编辑器、预设、普通翻译和 Agent 使用。预设仅按本地模型 ID 保存标准档位，协议适配器负责将该档位转换一次，生成最终参数。

**技术栈：** TypeScript、NSH QuickJS、`pi-ai` / `pi-durable` 1.10.0、SQLite、`nsh/test`、`mise`。

## 修复基线与验收边界

| 优先级 | 已核实的缺口 | 公开入口与验收结果 |
| --- | --- | --- |
| P0 | 未收录模型保存 `medium → high` 后得到空档位 | `resolveSavedModelRequest()` 和预设下拉均得到 `medium`，发送时使用 `high` |
| P0 | Gemini Interactions 把 `medium → high` 发成 `medium` | `AiClient.generateText()` 最终发送 `generation_config.thinking_level: "high"` |
| P1 | `applyOffPayload()` 按 API 名强制写值 | `Default` 不带控制参数；显式 `off` 只使用当前模型、协议支持的关闭方式 |
| P1 | 编辑器只校验字符串格式 | 相同协议规则用于编辑、保存和请求；错误定位到具体行，不发无效请求 |
| P1 | 已保存模型的空限制仍从官方目录回填 | `resolvePiModel()` 和 `createAgentModel()` 只按有效配置与统一技术兜底执行 |
| P1 | 回退只测到替身函数，文档未验证等级隔离和变更后恢复 | `open()` 捕获主备、调度和工具的最终请求；恢复配置不符时零请求 |

在实施工作树根目录按 `/tdd` 顺序执行。每个小项先增加一条行为测试，运行所列命令，记录失败值；再做最小修改，重跑同一命令。覆盖不足但现有行为正确的场景只补测试，不人为制造失败。禁止以同值映射、单独 SDK 示例、模型属性断言或替换整个生成函数代替出站验收。

## 1. 自定义表优先于内置推理标志（P0）

- [ ] **复现。** 在 `src/modules/ai/runtime/thinking-levels.test.ts` 新增未收录模型：`reasoning: false`、内置列表为空、自定义开启、`customThinkingLevelMap: { medium: "high" }`。当前 `effectiveThinkingFacts()` 返回 `false / [] / null`，目标是 `true / ["medium"] / { medium: "high" }`。
- [ ] **修复。** 在 `src/modules/ai/runtime/thinking-levels.ts` 先按开关选择表，再计算有效推理能力、等级和映射。启用自定义时，不得被内置 `reasoning: false` 提前返回。空表仅有 `Default`；关闭时恢复内置快照，保留自定义表。不得把内置标志永久改为 `true`。`null` 排除该档，原生行的空字符串不作为 API 值发送。
- [ ] **贯通。** 在 `src/features/models/models.test.tsx` 从真正未收录的手动模型开始，新增首行、保存、重开、关闭再开启。不要像原测试那样预先注入 `reasoning: true`。在 `src/features/presets/presets.test.tsx` 验证同样的保存状态：开启时可选 `Default / medium`，关闭时仅 `Default`，再次开启恢复 `medium`。确认 `src/features/models/store.ts` 和 `src/features/presets/model-choices.ts` 共用相同解析结果。

运行：`mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts`、`mise run test-file -- src/features/models/models.test.tsx`、`mise run test-file -- src/features/presets/presets.test.tsx`。实际出站由任务 6.1 再验。

## 2. 让非同值映射到达协议请求（P0）

- [ ] **复现。** 在 `src/modules/ai/runtime/client.test.ts` 现有 Interactions 用例旁增加 `medium → high`。请求传 `medium`，捕获 `/v1/interactions` 的 JSON，断言 `generation_config.thinking_level === "high"`。保持预设不变，仅将映射改为 `low`，第二次必须发送 `low`。原 `high → high` 测试不能取代这两条断言。
- [ ] **修复。** 检查 `src/modules/ai/runtime/pi-generation.ts:327`、`src/modules/ai/protocols/gemini/pi-api.ts:48-79` 和 `src/modules/ai/protocols/gemini/index.ts:130-143`。让自定义 Interactions 适配器收到有效模型，而不是只收到 ID；按保存映射解析协议值，原生行才使用原生转换。不要把任意 API 字符串强转成 `ModelThinkingLevel`。保留现有 API Key 路径。
- [ ] **对照。** 对 Pi 原生已读取 `thinkingLevelMap` 的路径，传标准档位和有效映射，不预转换两次。按下表逐行用可识别的不同输入、输出验证。只能使用预算的路径应在支持的预算参数上验证，不能只断言 `thinking` 存在。若某映射无法表达，按任务 4 拒绝，不得静默发送原档位。

| 协议 | 最终请求检查点 |
| --- | --- |
| OpenAI Chat / DeepSeek Chat | 支持等级的模型检查 `reasoning_effort`；保留 DeepSeek `medium → high` 与启用标志的对照 |
| OpenAI Responses | `reasoning.effort` 为实际映射值 |
| Anthropic Messages | 自适应模型检查 `output_config.effort`；预算模型检查 `thinking.budget_tokens` |
| Gemini GenerateContent | 按模型检查 `thinkingConfig` 中转换后的枚举或数字预算 |
| Gemini Interactions | `generation_config.thinking_level` 为映射值，不是所选档位名 |

运行：`mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/ai/protocols/gemini/pi-api.test.ts`。

## 3. 分开处理 Default 与显式 off（P1）

- [ ] **复现。** 在 `src/modules/ai/runtime/client.test.ts` 依次发 `Default → 显式等级 → off → Default`。对比普通 OpenAI Chat 与 DeepSeek Chat：两者共用 `openai-completions`，但不能都强制写入 DeepSeek 的 `thinking.type=disabled`。对 Responses 验证合法的 `off → none`。四次请求各只发送一次。
- [ ] **修复。** 在 `src/modules/ai/runtime/pi-generation.ts` 和 `src/modules/ai/runtime/pi-model.ts` 将请求意图保留到载荷生成阶段。不要仅凭 `settings.reasoning` 缺失判断 `Default`，也不要把 `off` 强转为 Pi 的 `ThinkingLevel`。只在 `Default` 时清理 SDK 自动生成的推理控制字段，不发送 `none`、`false` 或零预算。
- [ ] **显式关闭。** 移除按 API 名无条件覆写整个字段的做法。优先保留 Pi 为该模型生成的合法关闭语义；支持自定义关闭值时读取有效映射。固定开关、预算或省略字段才表示关闭的协议，按当前 SDK 和供应商契约分别验证。不能证明有效的关闭形式不得伪造；不接受把 `off` 转成最低正向等级。不得添加旧 `disableReasoning`、重发或全局状态。

运行：`mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。五种协议的默认无参数断言必须继续通过。

## 4. 编辑与执行共用协议校验（P1）

- [ ] **先失败。** 在 `src/features/models/models.test.tsx` 选一个只接收固定枚举的模型，输入语法合法但不支持的 `bogus`。当前 `src/features/models/thinking-levels-field.tsx:113` 的正则会接受它。要求阻止保存、定位该行、保留草稿。再验证预算字段拒绝非数字，固定开关拒绝不支持的自定义值。
- [ ] **共享规则。** 在 `src/modules/ai/runtime/thinking-levels.ts` 统一处理标准档位、原生值、映射值和当前协议的可表达形式。以安装版本的 Pi 适配器和对应协议文档为证，区分枚举、开放字符串、数字预算和固定开关；不要把某一供应商枚举套到全部兼容网关。记录测试采用的模型、协议和合法值依据。
- [ ] **接入编辑器。** `src/features/models/editor/channel-editor.tsx` 向 `src/features/models/edit-model-dialog.tsx` 提供当前渠道默认协议。复用 `src/features/models/model-helpers.ts` 的 `resolveEffectiveApiType()`，结合尚未保存的协议选择校验。由 `thinking-levels-field.tsx` 显示行错误。错误与无障碍文案通过 `t()` 读取，补齐 `locales/en.yml` 和 `locales/zh-CN.yml`。
- [ ] **接入生成。** 在 `pi-generation.ts` 发出请求前复用同一规则。仍存在但值非法的映射返回本地化 `invalid_request`，断言零 HTTP 请求；已被删除的预设档位沿用原有 `Default` 行为。禁用的自定义表不参与执行。

运行：`mise run test-file -- src/features/models/models.test.tsx`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。在 Windows 用 `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"` 核对错误定位和更正后保存。

## 5. 已保存配置不再回读目录（P1）

- [ ] **复现。** 在 `src/modules/ai/runtime/pi-model.test.ts` 给官方 `claude-haiku-4-5` 传入已保存的 `modelFacts`，令上下文与输出限制均为 `null`。当前解析为目录值 `200000 / 64000`，应为已有技术兜底 `128000 / 8192`。另用带内置映射的模型验证已保存的空映射不会重新引入目录映射。
- [ ] **修复。** 在 `src/modules/ai/runtime/pi-model.ts:244-264` 区分“有保存记录，某字段为空”和“完全没有保存记录”。前者的模型字段只来自有效事实或统一技术兜底，不能使用 `?? official.model` 补回；检查 `src/modules/agent/model.ts` 的重复限制选项不覆盖保存值。保留官方工厂、协议兼容配置、必要头、既有上下文安全预算和请求级 `maxOutputTokens`。不改变初始化优先级。
- [ ] **出站。** 用短提示且不传请求级上限，普通生成和 Agent 分别捕获 `max_tokens: 8192`。保留显式保存 `512`、请求级 `128`、未修改初始化值 `64000` 和 Agent 跨实例 `512 / 256 / 512` 的原断言。

运行：`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`。

## 6. 补齐业务入口验收（P1）

### 6.1 主备回退使用各自的配置

- [ ] 在 `src/features/quick-translate/translate.test.ts` 用 `makeSeedStorage()`、`PRESETS_STORAGE_KEY` 和 `open("./__tests__/translate-app.tsx", ...)`。保留原测试，但本用例不得替换 `resolveModelRequest` 或 `streamText`。用两个渠道、不同本地 ID、相同上游模型名并设置独立映射。至少一个是任务 1 的未收录模型。
- [ ] 主模型请求返回 `429`，备用模型成功。检查 `app.requests()` 的顺序、次数、模型、各自映射后的字段以及最终译文。再把备用改成 `Default`，确认不继承主模型参数。若失败，只修 `src/features/quick-translate/translate.ts` 循环内对应的解析或传递路径。

运行：`mise run test-file -- src/features/quick-translate/translate.test.ts`。

### 6.2 文档工具与调度模型隔离

- [ ] 扩展 `src/features/document-translation/agent/recovery.test.ts` 的截断测试，沿用 `src/features/document-translation/agent/__tests__/truncation-app.tsx` 和隔离 SQLite。给工具翻译预设指定非同值映射。按两个 URL 分别验证：调度请求始终无控制字段，工具首次和恢复请求均按预设映射。保留截断未提交、恢复只翻译一次、最后只提交完整译文的断言。
- [ ] 另用同一临时库、源文件和模型，仅改变预设中一个绑定的等级后调用 `resumeDocumentAgent()`，应返回 `code: "configuration"`，调度和翻译均零请求。仅比较哈希值不算通过。若失败，只修 `src/features/document-translation/agent/recovery.ts` 的指纹或恢复检查，不改变发送确认规则。

运行：`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。不要重写已通过的本地文档渲染逻辑。

## 交付与停止条件

- [ ] 所有模拟响应只放在 `src/services/http.ts` 的测试传输边界或 `nsh/test` 的 `network`。使用虚构凭据和公开短样本，禁止真实联网、计费、写用户库或保存原始载荷。记录仅含脱敏字段、计数和状态。
- [ ] 串行运行 `mise run verify-fast` 和 `mise run test`。报告本次实际通过、失败、跳过和未执行项。UI 检查单列；测试环境不支持的项目不能计为通过。
- [ ] 在 `docs/analysis/2026-12-13-pi-ai-rework-verification.md` 追加二次复验记录，按六项列出提交、命令、修复前后结果。映射证据必须列出“所选档位 → 保存的值 → 实际出站字段”，拒绝场景列出错误及零请求证据。不得用旧报告或全量通过数替代。
- [ ] 仅在实施分支按任务本地提交，不推送。六项均有直接证据后再申请验收。
