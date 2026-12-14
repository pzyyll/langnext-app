# 统一使用 Pi 推理等级与模型能力

**目标：** 让模型编辑器、预设、普通翻译和 Agent 使用同一个有效 Pi 模型判断推理能力。修复 DeepSeek 切换到 Anthropic Messages 后正向档位消失、已保存预设报「请填写不小于 1024 的整数令牌预算」的问题。

**依据：** `main` 的 `1bb2d265`、三个用户截图、两组模型的离线复现、已安装的 `@earendil-works/pi-ai@1.10.0` 及下文供应商文档。前一轮恢复指纹、会话头隔离和 API 白名单修复已提交，本计划只做回归验证。

**假设：** 保留自定义映射、未收录模型、第三方网关和预设主备独立选择。统一的是等级定义、能力来源和执行，不是强制所有模型提供相同档位。保留 `Default` 与显式 `off` 的业务差异。不升级 SDK，不改模型发现、认证、重试或渠道注册方式。

**架构：** Langnext 保存模型事实和用户选择，先按实际渠道、根地址、模型 ID 和有效 `api` 构造 Pi 模型，再由 `getSupportedThinkingLevels()` 返回候选等级，由 Pi 适配器生成请求。只有 Pi 不能表达的应用约束、已证实的协议限制和跨 API 兼容差异由 Langnext 补充。界面与请求使用同一解析入口，不再各自推断能力。

**技术栈：** TypeScript、NSH QuickJS、`nsh/test`、`pi-ai` / `pi-durable` 1.10.0、`mise`。不新增依赖。

---

## 1. 复现基线与目标

以下均使用 Pi 内置模型初始化的保存快照，关闭自定义。表中不列应用始终提供的 `Default`。

| 渠道与模型 | Chat 原生档位 | 当前切到 Messages | 修复后的 Messages |
| --- | --- | --- | --- |
| DeepSeek `deepseek-flash` | `off / low / high / max` | 只剩 `off` | `off / low / high / max`，正向值通过 `output_config.effort` 发送 |
| OpenCode Go `deepseek-v4.1-flash` | `low / high / max` | 无 | 保留 `low / high / max`，按任务 3 验证 Messages 转换；不新增 `off` |

**原因：** `model-collection.ts` 保存 API 覆盖后保留了原始映射，这是正确的。问题在于 `thinking-levels.ts` 把没有 `forceAdaptiveThinking` 的 Messages 路由一律当作数字预算，`low`、`high`、`max` 因此全部校验失败。预设界面过滤掉这些档位，`translateWithPreset()` 却仍从旧列表取出已保存的选择，直到 `pi-generation.ts` 发请求前才报错。不能通过清空映射、降低预算门槛或把所有请求改成 `Default` 解决。

### 已核实的能力边界

- Pi 的 `MODEL_THINKING_LEVELS`、`THINKING_LEVELS` 从 `@earendil-works/pi-ai/providers/model-schema` 导入。`ModelThinkingLevel`、`ThinkingLevel`、`ThinkingLevelMap`、`getSupportedThinkingLevels()` 从包根导入。上述常量已通过本地 ESM 导入验证，仍需 NSH 验证。
- `node_modules/@earendil-works/pi-ai/dist/models.js`：`getSupportedThinkingLevels()` 读取 `reasoning` 和 `thinkingLevelMap`。`null` 排除档位，缺省值不等于排除；`xhigh`、`max` 需显式映射。`reasoning: false` 返回 `['off']`。它不判断供应商是否接受映射目标，也不推导跨 API 的 `compat`。
- `node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js`：`streamSimple()` 在 `compat.forceAdaptiveThinking === true` 时走 `output_config.effort`，否则走预算。没有显式映射时 `max` 可能落到 `high`。必须检查实际请求体，不能只看下拉框或 `model.compat`。
- [DeepSeek Messages API](https://api-docs.deepseek.com/api/create-message/) 明确支持 `thinking.type: adaptive` 和 `output_config.effort`，忽略 `budget_tokens`。[OpenCode Go](https://opencode.ai/docs/console/go) 明确文本模型可以通过其他 API 调用，由 Console 转换；[接口路径](https://opencode.ai/docs/console/harnesses#base-urls) 不证明每个强度都能被转换。不能用 DeepSeek 官方文档替代 Go 的服务端证据。

## 2. 文件与验收入口

路径相对仓库根目录。测试文件和命令列在各任务中。下表中的 `resolveThinkingModel()` 是本计划新增的内部入口，不是 Pi API。

| 范围 | 文件与责任 | 对外验证入口 |
| --- | --- | --- |
| 快照和类型 | `src/modules/ai/contracts/model.ts`、`src/modules/ai/runtime/pi-providers.ts`、`src/modules/ai/runtime/model-metadata.ts`、`src/modules/ai/discovery/builtin.ts`：统一 Pi 类型和初始化数据 | `discoverModels()`、`resolveModelFacts()`、重新同步 |
| 有效模型 | `src/modules/ai/runtime/thinking-levels.ts` 收敛为配置规范化与选择；`src/modules/ai/runtime/pi-model.ts` 提取无凭据的有效模型构造步骤 | `resolvePiModel()`、`createAgentModel()`、预设选项 |
| 渠道差异 | `src/modules/ai/contracts/provider.ts`、`src/modules/ai/providers/deepseek/definition.ts`、`src/modules/ai/providers/opencode-go/definition.ts`：只描述已验证的目标 API 兼容项 | `AiClient.generateText()`、`streamText()` 的最终 HTTP 请求 |
| 编辑和保存 | `src/features/models/edit-model-dialog.tsx`、`src/features/models/thinking-levels-field.tsx`、`src/features/models/model-collection.ts`、`src/features/models/store.ts`：编辑映射、保存快照、解析有效请求 | 添加、编辑、开关、保存、重载、再同步 |
| 预设与消费 | `src/features/presets/model-choices.ts`、`src/features/presets/validation.ts`、`src/features/presets/models-section.tsx`、`src/features/quick-translate/translate.ts` | `resolveModelThinkingLevelInfo()`、`validatePresetForSave()`、`translateWithPreset()` |
| 协议执行 | `src/modules/ai/runtime/pi-generation.ts`、`src/modules/ai/apis/gemini-interactions/pi-api.ts`、`src/modules/agent/model.ts`：消费同一模型，保留必要的请求策略 | 普通生成、图像输入、Agent 调度与翻译工具 |

### 统一规则

1. **保存配置是事实来源。** 初始化保存 Pi 的 `reasoning`、`thinkingLevelMap` 和原生档位快照。已有模型同步时不覆盖。现有 `thinkingLevels` 仅作为保存时的范围约束或计算结果，不能独立授权发送。不得在运行时从最新目录补回被用户删除的档位或清空的上限。没有保存记录的直接 SDK 调用仍可使用当前目录。
2. **有效模型是唯一计算入口。** 在构造网络客户端、读取凭据之前，按 `apiOverride ?? channel.defaultApi`、渠道定义、配置根、模型 ID 和保存事实构造有效 `Model<Api>`。使用已有 `resolveOfficialPiProvider()`、`isOfficialRoot()` 和路由策略，受支持的直接 Pi 绑定也走同一计算。界面预览不要求密钥，不创建传输，不读取全局注册表替代调用方传入的隔离注册表。
3. **先有模型，再取等级。** 对有效模型调用 Pi 的 `getSupportedThinkingLevels()`。内置快照、用户自定义行和已验证的不可执行项通过模型输入或最小限制表达；不能再根据 URL 子串复制 Pi 的供应商判断。`reasoning: false` 且未自定义、或自定义表为空时，产品只提供 `Default`，不能把 Pi 的占位 `off` 当成可操作开关。
4. **分开保存值与请求值。** 自定义表开启后完整替代内置表。未选行在临时 Pi 映射中显式设为 `null`，避免 Pi 把省略的档位补回来。编辑器空字符串表示允许原生转换，不发送空字符串。`xhigh`、`max` 不得因省略映射静默降级；仅当目标能表达时提供明确映射，否则提示用户修正。数值预算只在已支持预算的接口中转换成 `thinkingBudgets`，不作为 effort 字符串发送。所有转换仅作用于本次有效模型，不能修改保存值或工厂目录对象。
5. **选择失效与非法输入分开。** 已保存的预设等级不再可用时，界面与执行都回到 `Default`，下次保存移除该绑定。不得使用 `clampThinkingLevel()` 自动改成邻近等级。直接调用传入明确非法映射或不受支持的 `off` 时仍须在 HTTP 前拒绝。编辑器对未完成或不可执行的自定义行显示可修复错误，不在后台删除用户映射。
6. **`Default` 不等于 `off`。** `Default` 是没有选择，不是 Pi 等级；保持现有 `onPayload` 清理，保证不发送推理控制字段。显式 `off` 只允许真实关闭，不以最低正向等级替代。切换 API、主备回退或并发调用不能沿用上一次的推理参数。

## 3. 实施任务

按 `/tdd` 逐个场景先红后绿。每项先运行所列命令确认预期行为失败，完成最小实现后重跑同一命令。已有正确行为和纯重命名用原测试保护，不人为制造失败。每个完成任务单独本地提交，不推送。

### 任务 1：让 Pi 决定有效等级

- [ ] **红：** 在 `src/modules/ai/runtime/thinking-levels.test.ts` 和 `src/modules/ai/runtime/pi-model.test.ts` 分别验证：内置快照含 `off` 但映射为 `off: null` 时不可选择；未收录模型仅配置 `medium → high` 时，预设与最终 Pi 模型都只允许 `medium`。旧代码会分别出现列表与映射矛盾、Pi 补回未配置等级的问题。
- [ ] **绿：** 从 Pi 导入常量和类型，替换本地同名数组、`Partial<Record<ModelThinkingLevel, ...>>` 和重复的正向等级定义。保留用于反序列化、顺序、空行和本地化的必要逻辑。`ThinkingLevelMap` 只是结构类型，不能把合法字符串误认为一定能发送。
- [ ] **绿：** 从 `pi-model.ts` 的 `resolvePiModel()` 提取无副作用的 `resolveThinkingModel()`，供模型预览和实际请求共同使用。先复用原有地址、模型和限制解析，再叠加本次推理配置。该入口返回有效 `model` 和按 Pi 顺序计算的 `levels`；`resolvePiModel()` 直接使用返回的 `model`，不再以原始 `modelFacts` 重新覆盖它。让 `thinking-levels.ts` 只依赖 Pi、配置类型和纯函数，避免反向导入 `pi-model.ts` 形成循环。不要为界面构造带假密钥的客户端。
- [ ] **回归：** 处理现有测试中 `thinkingLevels: ['off', 'high']` 与 `off: null` 矛盾的夹具：保留冲突作为拒绝 `off` 的用例，另用合法快照验证正常 `off`，不删除原有覆盖。验证自定义空表、`reasoning: false`、`null`、省略值、原生转换、非同值映射和 `max`。保持现有保存格式，不做全库重写。
- [ ] **命令：** `mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts`；`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。确认 NSH QuickJS 可加载 Pi 的公开子路径。

### 任务 2：修复 DeepSeek 官方 Messages 的推理强度映射

- [ ] **红：** 在 `src/modules/ai/runtime/client.test.ts` 用正式 DeepSeek 定义和 `deepseek-flash` 实际初始化的快照，只把有效 API 改为 `anthropic-messages`。先发 `high`，复现 `thinkingLevelBudgetInvalid`、零请求。不要在夹具中预置目标 `compat` 或把 `high` 改为数字。
- [ ] **绿：** 在 `ProviderDefinition` 增加一个可选的目标 API 兼容解析函数，输入仅为模型 ID、有效 API 和已有的目标模型兼容信息；由有效模型构造步骤在完整官方根匹配后调用。返回 Pi 支持的 `compat` 补充项，不返回等级名单或自行编码请求。优先使用同 API 目录模型已有的兼容信息，不拷贝原 Chat 的 `thinkingFormat`、认证头、请求路径或整个 `compat`。
- [ ] **绿：** 在 DeepSeek 官方根的 `anthropic-messages` 路由中，对文档明确支持 `output_config.effort` 的 `deepseek-flash` 和 `deepseek-v4-pro` 启用 `forceAdaptiveThinking: true`。由 Pi 的 `streamSimple()` 生成 `thinking.type: adaptive` 和 `output_config.effort`。保持原有 Chat 行为、官方路径与温度策略。不能把所有 Anthropic 模型全局切为 adaptive。
- [ ] **出站验收：** 按 `Default → low → high → max → off → Default` 调用 `https://api.deepseek.com/anthropic/v1/messages`。仅在 HTTP 测试边界捕获请求，验证正向 `effort` 分别为 `low`、`high`、`max`，无 `budget_tokens`；关闭为 `thinking.type: disabled`，无正向 effort；两次默认均不带推理控制。另测 `medium → high` 自定义映射以及切回 Chat 后 `reasoning_effort` 正确。每次只发一次请求。
- [ ] **反例：** 同名第三方根、官方域名下的非官方路径和传统 Anthropic 预算模型不得套用该策略。复验 `claude-haiku-4-5` 数字预算及非法映射零请求。
- [ ] **命令：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`；`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。

### 任务 3：验证 OpenCode Go 跨 API 的转换

- [ ] **红：** 在 `src/features/quick-translate/translate.test.ts` 使用 `open()`、隔离存储与网络边界，加载真实 Go 定义、`deepseek-v4.1-flash` 内置快照和已绑定 `high` 的预设。只修改模型 API 后直接翻译，不先打开或重新保存预设。旧实现报预算错误；通过条件是一次 Messages 请求、正确强度字段和完整译文，不能静默回到默认。
- [ ] **绿：** 在 Go 定义中复用任务 2 的兼容入口，仅为已核对的官方 Go 根、`deepseek-v4.1-flash` 和 Messages 组合配置目标兼容。以 Pi adaptive + `output_config.effort` 作为待验证的 Go 出站格式。不要按 `deepseek` 名称前缀推广到其他渠道或 Go 全目录；不改共享生成代码，不绕过 `opencodeGoProvider()`。
- [ ] **验收：** 在 `src/modules/ai/runtime/client.test.ts` 捕获 `/inference/go/anthropic/v1/messages`，核对 `low / high / max` 的实际 effort、无预算、非空 `x-opencode-session`、正确模型及返回文本。`Default` 无推理字段，内置 `off: null` 不提供关闭。切回 Chat 后恢复原映射。自定义网关不继承官方兼容补丁和专属会话头。
- [ ] **命令：** `mise run test-file -- src/features/quick-translate/translate.test.ts`；`mise run test-file -- src/modules/ai/runtime/client.test.ts`。保留原 Go 主备 `429` 回退、调度工具隔离和四种 API 路径用例。
- [ ] **证据边界：** 离线捕获只能证明客户端发送正确，不能证明 Go 实际执行了该强度。按下文授权条件做最小直连验证。若网关明确拒绝字段或有证据表明强度被忽略，停止该组合的完成声明，记录差异并重新确认转换方案。不得自动换 API、去掉强度重发或把成功响应当成强度生效证明。

### 任务 4：统一编辑器、预设和翻译时的选择

- [ ] **红：** 在 `src/features/presets/presets.test.tsx` 复现两组截图。覆盖模型显式覆盖及继承渠道默认两种切换。再在 `src/features/quick-translate/translate.test.ts` 覆盖一个真正失效的绑定：原档位仍在快照中，但切换到不支持 `off` 的 Gemini Interactions 后，未重存预设直接翻译。旧实现可能在发送前拒绝，期望使用 `Default` 完成一次翻译。
- [ ] **绿：** `resolveModelThinkingLevelInfo()`、编辑器未保存的 API 预览、`resolveSavedModelRequest()` 和 `resolveRequestThinkingLevel()` 都使用同一有效模型结果。`store.ts` 交给业务层的 `facts.thinkingLevels` 必须来自当前可执行等级，不能直接复制旧列表。`translateWithPreset()` 在主备循环中按每个本地模型 ID 独立判定，失效时省略 `thinkingLevel`。直接 `AiClient` 的非法请求仍失败，不得捕获所有 `invalid_request` 后改默认重试。
- [ ] **绿：** 首次开启自定义时从当前 API 对应的有效内置快照预填。关闭自定义后恢复内置行为，再开启恢复原表；删除全部行只剩 `Default`。自定义值不随 API 切换被重写；不能表达的行在编辑器中定位并提示。预设仍保留失效提示，保存后清除失效绑定，重排主备不改变绑定。新增可见文案时同时修改 `locales/en.yml` 和 `locales/zh-CN.yml`，使用 `t()`，等级名称保持 Pi 原值。
- [ ] **验收：** 保存、重载、重新同步、切回原 API 后检查快照及自定义表。普通翻译和文档工具都应选择同一有效档位；调度模型不继承工具等级。既有文档任务的工具 API 改变仍应返回 `configuration` 且零请求，不能以预设失效回退绕过恢复检查。
- [ ] **命令：** `mise run test-file -- src/features/presets/presets.test.tsx`；`mise run test-file -- src/features/quick-translate/translate.test.ts`；`mise run test-file -- src/features/models/models.test.tsx`；`mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。

### 任务 5：删除平行规则，验证剩余协议

- [ ] **先保护现有行为：** 用 `src/modules/ai/runtime/client.test.ts` 的非同值映射、非法值零请求、`Default → 显式 → off → Default` 测试作基线。补足尚未覆盖的界面与出站差异。先证明真实请求字段正确，再删除重复逻辑。
- [ ] **收敛：** 核对任务 1 后没有重复的等级常量和映射类型，删除对 Pi 的 URL、供应商与模型版本猜测。用 `@earendil-works/pi-ai/api/google-shared` 的 `usesGoogleThinkingLevel()` 替换本地正则，传入实际的 Google 模型。移除 `resolveOpenAICompatibleRule()` 中复制的厂商探测表以及 `officialRuleModel()` 的第二次目录查询。检查 `resolveThinkingValueRule()`、`validateThinkingLevelEntry()`、`selectableThinkingLevels()` 的调用方，只保留有测试证明的输入校验和执行差异，不换名重建另一套完整协议规则。
- [ ] **保留必要边界：** Pi 只列出档位，不保证任意自定义目标都合法。保留重复行、非法值、已知模型禁止目标、真正的预算上下限和无法表达的关闭校验。预算场景复用 Pi 的 `thinkingBudgets` 和原生换算，保留已验证的数字覆盖，不将数字塞入字符串 effort。保留 `gemini-interactions` 的 API Key 实现，不换成 OAuth 接口。若公开子路径在 NSH 下不可用，先报告阻碍，不导入 `dist/` 私有路径或升级依赖。
- [ ] **回归矩阵：** Chat 与 Responses 的 `medium → high`；传统 Anthropic 与 Gemini 2.5 的数字预算；Gemini 3.1 Pro 禁止 `minimal`、2.5 Pro 禁止关闭；Interactions 的 `medium → low` 且不允许 `off`；第三方未收录模型 `reasoning: false` 开启自定义后仍可发送。两条同名模型的并发请求不共享映射、凭据或上限。
- [ ] **命令：** `mise run test-file -- src/modules/ai/runtime/client.test.ts`；`mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts`；`mise run test-file -- src/modules/ai/apis/gemini-interactions/pi-api.test.ts`；`mise run test-file -- src/modules/agent/model.test.ts`。审查删改后的差异，每个剩余的协议特例都应有具体失败用例和保留理由。

## 4. 最终验证与停止条件

- [ ] 串行运行 `mise run verify-fast` 和 `mise run test`。报告真实执行的通过、失败及跳过数，确认发现、保存、预设、普通生成、Agent、文档恢复、隐私及五条 API 路径均执行。新增跨 API 的预设窗口用例名称包含 `thinking`，在 Windows 运行 `mise run test-file -- src/features/presets/presets.test.tsx --target windows --filter "thinking"`，核对两组截图的预期选项。
- [ ] 在 `docs/analysis/2026-12-14-pi-thinking-unification-verification.md` 记录各任务提交、红绿命令、两个模型切换前后的可选等级及脱敏出站字段。区分离线、桌面、真实服务端接受和强度生效四类证据。若只验证到请求被接受，写明实际强度未证实。
- [ ] 所有请求继续经过 `src/services/http.ts`。离线只注入 `fetchImpl` 或 NSH 网络边界，不替换 Pi 编码器。正式 Go 渠道直连仅使用已授权的主目录 `.env` 中的 `OPENCODEGO_KEY`、公开短文本和官方地址；可能产生额外费用时先确认费用上限。不得把密钥带到代理或备用渠道。DeepSeek 官方直连另需授权。不得记录密钥、完整会话 ID、用户正文或原始响应。
- [ ] 以下任一情况不得验收：仅恢复下拉选项而实际请求仍是预算或默认；将 `max` 静默降为 `high`；同值测试代替自定义映射验证；删除非法映射校验以使测试通过；利用目录覆盖用户配置；隐式切换 API 或新增重试。若服务端证据不足，明确列为未验证项，不阻塞其他独立任务。
