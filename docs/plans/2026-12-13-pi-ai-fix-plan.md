# pi-ai 修复计划：模型配置、推理等级与文档截断

**目标：** 用 Pi 优先初始化模型，把保存的模型配置作为执行依据，让每个翻译模型独立选择推理等级，并验证实际请求和文档结果。

**依据：** 实施分支 `dsh-eaf077c9-7c0e` 的应用基线 `82fa4197`、[返工计划](2026-12-13-pi-ai-rework-plan.md)、[返工验证记录](../analysis/2026-12-13-pi-ai-rework-verification.md)、独立复现、用户提供的两张模型编辑截图及本轮确认。本文取代原计划中暂缓推理等级和运行时合并目录数据的约定。

**已确认：** 主模型与每个备用模型独立选择，初值均为 `Default`。关闭自定义并保存后保留自定义映射，重新开启时恢复。未选择等级不发送推理控制参数。

**假设：** 没有可用推理档位时，只保留 `Default`。文档截断目前缺少业务验收，尚未证实存在提交错误。只在测试复现错误后改对应业务逻辑。

**架构：** 远程接口决定可用模型 ID。新增模型时按渠道与模型 ID 从 Pi、`models.dev` 依次初始化，之后只读取已保存配置。预设只选择档位，Pi 按模型映射和协议生成请求。普通生成和 Agent 共用有效模型；文档工具使用翻译预设，调度模型不继承工具的等级。

**技术栈：** TypeScript、NSH QuickJS、`pi-ai` 与 `pi-durable` 1.10.0、SQLite、`nsh/test`、`mise`。

---

## 基线与范围

在 `82fa4197` 上，`src/modules/ai/runtime/pi-model.ts:233-239` 的两个委托忽略传入的模型，重新使用 `official.model`。以短提示、`contextLimit: 12000`、`modelFacts.maxTokens: 512`、未指定 `maxOutputTokens` 为例，独立验收在 HTTP 发送边界捕获到：

| Anthropic Messages 路径 | 解析后的 `maxTokens` | 实际 `max_tokens` | 目标 |
| --- | ---: | ---: | ---: |
| 官方 `claude-haiku-4-5` | 512 | 64000 | 512 |
| 目录外 `custom-model` | 512 | 512 | 512 |

这是已复现的普通生成缺陷。不能把该数值外推到所有供应商或显式指定输出上限的请求。单独检查 `model.maxTokens` 会漏掉它。

另有三个现状影响本轮实现：`model-metadata.ts` 先用远程限制，`mergeDiscoveredCatalog()` 会覆盖已有能力，`withPayloadPolicy()` 对所有生成请求无条件清理推理参数。三处都要改变，不能只改编辑器。

不恢复旧 `disableReasoning` 或其重试。不增加渠道、全量导入 Pi Provider、修改上游目录、升级依赖、迁移旧数据或改变恢复确认协议。联网、打包及性能比较仍属发布验收。

## 行为约定

### 配置与执行

1. **初始化一次。** 渠道拉取远程模型 ID，不能把 Pi 静态目录全部添加为账号可用模型。手动添加和自动发现共用一条初始化路径。按明确的渠道目录标识和模型 ID 精确匹配 Pi；不因同名把自定义渠道当作官方渠道。目录查询与是否走官方请求地址是两件事。
2. **按字段补缺。** Pi 内置值优先，缺项再查 `models.dev`。两者均缺时才保留远端明确返回的相应能力或限制；否则沿用仅文本、未知上限、无已知推理等级。`false`、不支持和显式排除不是缺失。不要从模型名、推理布尔值或其他渠道猜等级。
3. **保存后只读配置。** 再次同步已有模型时，保留本地 ID、名称设置、启用状态、协议选择、能力、限制、内置等级快照和自定义映射；只更新远程展示信息和同步状态。新增模型才初始化。目录更新不自动覆盖已存配置；本轮不新增重置入口或字段来源标记。
4. **区分模型与请求。** 保存的输入能力、上下文、最大输出、推理支持与有效映射决定应用模型。Pi 仍提供工厂、协议兼容、认证、请求头和编码规则。预设可指定本次输出上限和档位，不回写模型；保留 Pi 的上下文预算约束。未配置上限时只用统一技术兜底，不重新从目录取值。

### 区分模型开关和请求选择

| 位置 | 选择 | 实际行为 |
| --- | --- | --- |
| 模型配置 | 自定义关闭（初始） | 隐藏映射表，使用初始化时保存的 Pi 支持等级与映射。不是关闭模型推理。 |
| 模型配置 | 自定义开启 | 首次复制内置行供编辑；以后恢复自定义行。自定义表完整替代内置表，删除的行不会从 Pi 补回。 |
| 预设中的某个模型 | `Default`（初始） | 让供应商决定。不发送等级、关闭标记或零预算，不能把 `Default` 当作一个映射行。 |
| 预设中的某个模型 | 显式 `off` | 仅当模型提供该档时可选，执行相应关闭语义。不是 `Default`，也不是恢复旧开关。 |
| 预设中的某个模型 | 其他显式档位 | 用该模型当前有效映射执行，不发送 UI 文案，不继承上一模型的档位或 API 值。 |

例如，当前 Pi 的 `deepseek-v4-pro` 可选 `Default / off / high / max`。启用自定义后新增 `medium → high`，预设多出 `medium`，选择它应按 `high` 发送。关闭自定义后不再列出 `medium`，重新开启后该行恢复。不要把这些示例等级写成生产常量。

## 文件与公开测试边界

| 任务 | 文件与职责 | 观察点 |
| --- | --- | --- |
| 1 | 修改 `src/modules/ai/contracts/model.ts`、`src/modules/ai/runtime/pi-providers.ts`、`src/modules/ai/runtime/model-metadata.ts`、`src/modules/ai/runtime/client.ts` | `AiClient.discoverModels()` 与 `resolveModelFacts()` 的结果一致 |
| 2 | 新增 `src/modules/ai/runtime/thinking-levels.ts`，修改 `src/features/models/model-collection.ts`、`src/features/models/channel-draft.ts`、`src/features/models/types.ts`、`src/features/models/store.ts`、`src/features/models/model-helpers.ts` | `createChannelDraft()`、`mergeDiscoveredCatalog()`、`resolveSavedModelRequest()` 经保存和再同步后结果一致 |
| 3.1 | 修改 `src/modules/ai/runtime/pi-model.ts`；测试 `src/modules/ai/runtime/client.test.ts` | `AiClient.generateText()` → `streamSimple` → 最终 HTTP 请求 |
| 3.2 | 同一实现文件；测试 `src/modules/ai/runtime/pi-model.test.ts` | `resolvePiModel()` 返回的 `models.stream()` → 最终 HTTP 请求 |
| 4 | 测试 `src/modules/agent/model.test.ts`；仅在传参丢失时修改 `src/modules/agent/model.ts` | `createAgentModel()` → `agent.models.streamSimple()` → 最终 HTTP 请求 |
| 5 | 修改 `src/features/models/edit-model-dialog.tsx`、`src/features/models/editor/controller.ts`，新增 `src/features/models/thinking-levels-field.tsx` | 草稿渠道与已保存渠道的模型编辑、取消、保存、重开 |
| 6 | 修改 `src/features/presets/types.ts`、`src/features/presets/draft.ts`、`src/features/presets/store.ts`、`src/features/presets/validation.ts`、`src/features/presets/model-choices.ts`、`src/features/presets/editor.tsx`、`src/features/presets/models-section.tsx`、`src/modules/ai/ui/model-chain.tsx` | 预设编辑、重排、保存、重载及模型配置改变 |
| 7 | 复用任务 2 的有效映射解析，修改 `src/modules/ai/contracts/protocol.ts`、`src/modules/ai/runtime/pi-generation.ts`、`src/modules/ai/runtime/pi-model.ts`、`src/features/quick-translate/translate.ts` | `translateWithPreset()` 经主模型、备用模型到最终 HTTP 参数 |
| 8.1 | 测试 `src/features/document-translation/agent/recovery.test.ts`；新增隔离测试入口 `src/features/document-translation/agent/__tests__/truncation-app.tsx` | `startDocumentAgent()`、`SqliteTranslationJournal.committed()`、`resumeDocumentAgent()` → 提交与重发结果 |
| 8.2 | 测试 `src/features/document-translation/private-translation.test.ts`，参考 `src/features/document-translation/local-text-job.test.ts` 的原生端口 | `createLocalTextJob().start()`、`retry()` → 进度、渲染输入和输出字节 |

实现前确认上述边界。按 `/tdd` 逐项执行，先写一个场景，运行该项命令，再做最小修复并重跑同一命令。已被前一步修复或基线已通过的覆盖项，记录首次结果，用独立对照证明测试确实走到目标路径；不故意破坏生产代码制造失败。

## 任务 1：统一模型初始化（P0）

- [ ] **先失败。** 在 `src/modules/ai/runtime/client.test.ts` 用同一 DeepSeek ID 构造远端、Pi 与 `models.dev` 的不同上限。通过 `discoverModels()` 断言只返回远端列出的模型，Pi 命中时上下文为 `1000000`、最大输出为 `384000`，等级为 `off / high / max`。当前优先采用远端限制且没有等级数据，应失败。
- [ ] **实现。** 在 `pi-providers.ts` 复用现有按渠道加载的 `getModels()`，从 `@earendil-works/pi-ai` 调用 `getSupportedThinkingLevels(model)`。保存 `reasoning`、支持档位和 `thinkingLevelMap` 的有效值。Pi 的 `null` 表示排除该档，缺省映射表示使用协议原生规则；`reasoning: false` 时不能把 SDK 返回的单个 `off` 当作可调推理能力。不要直接枚举映射键，也不要导入 `providers/all`。
- [ ] **再验证手动添加。** 通过 `resolveModelFacts()` 查询同一 ID，要求与自动发现的配置相同。`model-metadata.ts` 共用一次解析规则；`client.ts` 在 Pi 命中完整时不必加载 `models.dev`，有缺项时每批最多加载一次。测试 Pi 未收录但 `models.dev` 命中、两者均未命中和自定义渠道同名。现有 `src/services/models-dev/catalog.ts` 不提供精确等级；缺失时允许用户后续新增，不编造档位。

每个场景改动前后运行 `mise run test-file -- src/modules/ai/runtime/client.test.ts`。更新与新优先级冲突的旧断言时，必须用三个不同输入值证明选择顺序，不删减原有发现和错误测试。

## 任务 2：保存唯一模型配置（P0）

- [ ] **先失败。** 在 `src/features/models/logic.test.ts` 测试新增、修改、再次同步。远程能力反转、上限改变时，已有模型的文本/图片设置及 `512` 上限必须不变。手动添加的同渠道同 ID 模型重新发现后，不得重复或抹去编辑。先运行 `mise run test-file -- src/features/models/logic.test.ts`，确认原来的能力覆盖问题，再修复 `mergeDiscoveredCatalog()` 并重跑。
- [ ] **保存与重载。** `ProviderModel` 持有一份可编辑的能力和限制，不依靠逐字段“用户改过”标志。把现有 `capabilitiesOverride` 双层逻辑收敛为直接保存有效能力；同步更新模型草稿、编辑提交、选择器、存储和测试夹具。推理配置单独保存内置快照、自定义开关、可空的自定义表；`null` 代表从未初始化自定义表。在 `thinking-levels.ts` 统一解析，运行时 `ModelFacts` 仅携带当前有效配置，不携带停用的自定义行。
- [ ] **贯通读取。** 在 `src/features/models/models.test.tsx` 中从渠道草稿添加、编辑、保存、重开，再同步验证配置。`resolveSavedModelRequest()` 只构造一份有效事实供 `facts` 和 `connection.modelFacts` 使用；检查 `src/features/models/host-models.ts`、`src/features/ocr/host.ts`、`src/features/document-translation/agent/__tests__/probe-app.tsx` 不丢字段。删除 `client.ts` 中官方数据总在运行时优先的过期注释。

保存场景改动前后运行 `mise run test-file -- src/features/models/models.test.tsx`。随后运行 `mise run test-file -- src/features/models/host-models.test.ts`，验证读取不再依赖初始化目录。仅修改初始化函数而不验证保存和重载不算完成。

## 任务 3：修复官方委托（P0）

### 3.1 普通生成使用有效模型

- [ ] **先复现。** 在 `client.test.ts` 用 `createBuiltInHarness()` 和 `anthropicSse()` 返回完整短文本。选 `providerTypeId: "anthropic"`、`protocolId: "anthropic"`、`baseUrl: null`、测试凭据和上表官方模型。传入文本能力、上下文和输出上限；请求中省略 `maxOutputTokens`。断言生成成功，只发一次 `POST https://api.anthropic.com/v1/messages`，解析捕获的请求体并断言 `max_tokens === 512`。
- [ ] **修复。** 仅将 `streamSimple` 委托的模型参数从目录原件换成传入的有效模型。保留官方工厂、渠道凭据、兼容配置、请求头、`Default` 的推理字段清理和 `protectedStream()`。不要修改共享目录对象，不在 HTTP 层重写 `max_tokens`。
- [ ] **对照。** 依次验证同一官方模型显式指定 `maxOutputTokens: 128` 时发送 `128`，用未经修改的初始化配置和短输入发送 `64000`，目录外模型仍发送 `512`。每次使用新响应。检查官方 `anthropic-version` 头未丢失，未发送 `thinking` 或 `output_config.effort`。保留既有无推理参数测试。

修复前后运行 `mise run test-file -- src/modules/ai/runtime/client.test.ts`。首次应在实际请求上得到 `64000` 而不是 `512`；修复后全部通过。若首次失败是路由、凭据或流格式错误，先修测试输入。

### 3.2 覆盖另一条流式入口

- [ ] **先复现。** 在 `pi-model.test.ts` 复用 `anthropicSseResponse()` 和同一组官方参数，用 `fetchImpl` 捕获请求。直接消费 `models.stream(model, context).result()`，不传请求级上限。断言正常 `stop`、只请求一次且 `max_tokens === 512`。不要再次测成 `streamSimple`。
- [ ] **修复。** 让 `stream` 同样转发有效模型。从保存配置构造有效模型，不能在构造末尾再用目录对象覆盖能力、限制、推理标志或映射。删除已保存模型路径上与 `modelFacts` 竞争的重复限制来源，检查内部调用方。请求级上限只作用于本次请求，不回写模型或放大上下文。未绑定保存记录的 SDK 测试不可冒充已保存模型测试。

修复前后运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`。预期旧委托仍发送目录上限，修复后为 `512`。现有四家官方路由、同名网关及凭据隔离测试必须继续通过。

## 任务 4：验证 Agent 实际发送的上限（P1）

- [ ] 在 `model.test.ts` 用 `createAgentModel()` 构造任务 3.1 的官方模型。显式使用 `baseUrl: null`，不沿用网关测试地址。通过 `fetchImpl` 捕获请求，复用 `namedSseResponse()` 的合法 Messages 事件，消费 `agent.models.streamSimple(agent.model, { messages: [userMessage(...)] }).result()`。断言 `stop`、官方地址、一次请求、版本头、无推理控制字段和 `max_tokens === 512`。
- [ ] 为两个渠道的同一官方模型创建独立实例，两个保存配置的 `modelFacts.maxTokens` 分别为 `512`、`256`。按前者、后者、前者的顺序发送，分别断言 `512`、`256`、`512`。这能区分覆盖生效与污染共享模型。不要在 `streamSimple` 的请求选项里传上限来掩盖问题。
- [ ] 若仍失败，检查 `createAgentModel()` 转发的选项和任务 3 的共享委托。只修实际丢值处，不在 Agent 内另算默认值或重复构造请求。

运行 `mise run test-file -- src/modules/agent/model.test.ts`。任务 3 后预计直接通过；如复现遗漏，保留失败证据，修复后重跑。仅比较普通与 Agent 的模型属性不算通过。

## 任务 5：模型编辑器提供自定义推理等级（P1）

用户截图 `rex-clipboard-65.png` 对应关闭态，`rex-clipboard-72.png` 对应展开态。以下文字定义完整行为，不依赖临时文件，也不复制截图里的窗口样式或红框。

- [ ] **关闭态。** 在 `src/features/models/models.test.tsx` 打开已有模型。先验证当前缺少控件，再在能力和 Token 限制区域下方放置「推理等级」、帮助图标和右侧 `Switch`。关闭时隐藏表格，帮助说明使用 Pi 内置档位，而不是禁用推理。保存前只改对话框草稿。
- [ ] **首次开启。** 展示「档位」下拉框、「API 参数值」输入框、逐行删除图标及「添加档位」。预填全部支持的 Pi 档位与已知映射，例如 GPT-5.4 的 `off → none`；没有显式映射时标明按 Pi 原生转换，不伪造 API 字符串。没有内置等级时从空表开始，允许添加首行。编辑不得修改内置快照或另一个渠道。
- [ ] **新增和校验。** 左列使用 Pi `ModelThinkingLevel` 的 `off / minimal / low / medium / high / xhigh / max`，允许补充内置模型没有的档位，不允许重复选择或添加 `Default`。右列填写单个参数值，而非 JSON 请求片段或字段名；允许多个档位指向同一值。新增行必须选择档位并填写非空值，已有原生映射可不改。校验空白、重复、无效协议值并定位到行；档位用尽时禁用添加。启用且删除全部行后仅剩 `Default`，不自动补回内置行。
- [ ] **持久化。** 保存自定义行，关闭并保存，重开应显示关闭态、预设使用内置列表；再次开启恢复之前的行，不能重新预填覆盖。未保存的切换与编辑可取消。测试新增渠道草稿、已有渠道、取消和重启，禁止静默保存无效的未完成行。
- [ ] **控件与本地化。** 复用 `src/components/ui/` 的 `Switch`、`buildHoverTooltip()`、`Select`、`Input`、`Button` 和 MDI 图标。所有标签、帮助、错误、无障碍名称用 `t()`，同步 `locales/en.yml` 与 `locales/zh-CN.yml`。API 原值保持原样。键盘可操作增删，长表格可滚动，保存和取消始终可达。

逐个场景先后运行 `mise run test-file -- src/features/models/models.test.tsx`。补充 `mise run test-file -- src/features/models/storage.test.ts`，确认保存失败不丢草稿，未启用的自定义映射不进入请求。

## 任务 6：每个预设模型独立选择推理等级（P1）

- [ ] **先验证存储。** 在 `src/features/presets/store.test.ts` 验证一条 AI 预设中主模型选 `high`，备用模型一选 `low`，备用模型二为 `Default`，保存重载仍一致。保留现有 `modelIds` 顺序，新增按本地 `ProviderModel.id` 索引的稀疏 `thinkingLevelsByModelId`，只保存非默认的标准档位，不保存上游模型名、API 值、数组下标或整份映射。草稿、变更检测、校验和序列化使用同一约定。前后运行 `mise run test-file -- src/features/presets/store.test.ts`。
- [ ] **再验证界面。** 在 `src/features/presets/presets.test.tsx` 为主模型和每个备用模型分别验证下拉框。通过 `ModelChainFields` 的可选行扩展在对应模型旁显示「推理等级」，仅 AI 翻译预设启用。首项为 `Default`（中文「默认」），后续仅列对应模型有效档位，按 Pi 顺序展示。无模型时禁用，只有默认项时不允许误选。不能用主模型列表或所有模型的交集替代。
- [ ] **切换和排序。** 选择新模型时重算该行并从 `Default` 开始；重排时选择跟随本地模型 ID；删除时清理该绑定；同名不同渠道互不影响。模型映射值变更但档位仍在时使用新映射。若已选档位被移除，编辑器显示 `Default` 并提示原选择失效，保存时清理；执行时同样回到 `Default`，不自动升档，不覆盖其他行。保留已有不可用模型提示和校验。非 AI 预设不显示、不存储此项。

界面场景前后运行 `mise run test-file -- src/features/presets/presets.test.tsx`，随后运行 `mise run test-file -- src/features/presets/storage-ui.test.ts`。对照同一预设中模型调换顺序、修改映射、关闭和恢复自定义后的真实选项与保存值。

## 任务 7：按每次实际选中的模型发送（P0）

### 7.1 区分默认、显式关闭和显式档位

- [ ] **先失败。** 在 `src/modules/ai/runtime/client.test.ts` 对同一 DeepSeek 模型按 `Default → medium（自定义映射为 high）→ off → Default` 顺序请求，捕获四次 HTTP 请求。当前无条件清理会使显式请求失败。要求第一、第四次无推理控制字段；第二次 `thinking.type === "enabled"` 且 `reasoning_effort === "high"`；第三次 `thinking.type === "disabled"`，不再携带上次的等级。每次只发一次。
- [ ] **实现。** 用 `thinking-levels.ts` 统一有效档位、映射校验和本次选择解析，供模型配置、预设和生成使用。扩展 `TextGenerationRequest`，经 `pi-generation.ts` 将标准档位与请求模型的 `thinkingLevelMap` 传给 Pi。未选中的映射不得泄漏；自定义表没有的档位显式排除，不依赖 SDK 对缺键的推断。不得给共享 Provider 写入当前选择。
- [ ] **保留请求意图。** `withPayloadPolicy()` 仅在 `Default` 时剔除 SDK 自动注入的控制字段。`off` 属于 `ModelThinkingLevel`，不是 `SimpleStreamOptions.reasoning` 接受的 `ThinkingLevel`；保留独立的显式关闭意图，按协议生成合法关闭参数，不能用类型断言硬塞。显式档位优先走 Pi 原生转换；仅当现有协议适配缺少对应行为时在该适配内补齐。不能把无法表达的自定义值悄悄改成其他档位、忽略后报成功，或直接拼接任意请求字段。

前后运行 `mise run test-file -- src/modules/ai/runtime/client.test.ts`。原有无推理参数用例限定为 `Default`，保留每条请求的参数缺失断言，另外逐协议增加正向对照：

| 路径 | 必须在 HTTP 边界核对的结果 |
| --- | --- |
| OpenAI Chat 与 DeepSeek Chat | 普通 Chat 的 `reasoning_effort`、DeepSeek 的开关与映射值；默认时均不出现。 |
| OpenAI Responses | `reasoning.effort` 使用有效映射，支持时显式 `off → none`，默认时没有 `reasoning`。 |
| Anthropic Messages | 自适应模型核对 `output_config.effort`；预算模型核对合法 `thinking` 预算，不把档位字符串直接写入预算。 |
| Gemini GenerateContent | 按模型核对 `thinkingConfig` 的等级或预算，保留 Pi 的大小写转换；默认时无该配置。 |
| Gemini Interactions | 在 `src/modules/ai/protocols/gemini/pi-api.ts` 与 `src/modules/ai/protocols/gemini/index.ts` 贯通已支持的 `generation_config.thinking_level`；不得改用 OAuth 接口，也不把最低等级冒充关闭。 |

协议只能使用枚举、预算或固定开关时，编辑器和执行共用其约束：允许协议支持的映射，不支持的输入应给出本地化错误。验证 `mise run test-file -- src/modules/ai/protocols/gemini/pi-api.test.ts`。保留未选择等级的 OCR、词典、语言检测及 Agent 调度请求不发送控制字段的行为。

### 7.2 从保存的预设验证回退与文档工具

- [ ] 在 `src/features/quick-translate/translate.test.ts` 使用真实存储种子和 `open()` 网络边界，先验证主模型选定的档位到达实际请求。让主模型返回现有可回退错误，断言备用请求使用自己的模型 ID、映射和值。再使备用模型为 `Default`，验证未继承主模型控制字段。只按现有模型链回退，不新增等级重试。
- [ ] 在 `translateWithPreset()` 的模型循环中按本次本地模型 ID 和解析到的事实选取等级，不在循环外生成共用参数。测试同名跨渠道、配置中删掉旧档位、修改映射后不重存预设直接执行。前后运行 `mise run test-file -- src/features/quick-translate/translate.test.ts`，要求请求次数、顺序、最终译文和物理参数均正确。
- [ ] 在 `src/features/document-translation/agent/recovery.ts` 更新 `presetFingerprint()`，按 `modelIds` 顺序纳入每个绑定的等级，避免对象键顺序影响结果。`modelFingerprint()` 只使用实际生效配置，不包含停用的映射和凭据。在 `src/features/document-translation/agent/recovery.test.ts` 验证改变预设等级后恢复返回 `configuration`，不发请求。任务 8.1 同时验证调度请求保持默认，工具翻译请求按预设发送。不得放松原有确认机制。

## 任务 8：证明截断不会产生成功文档（P1）

两个场景均使用单模型 AI 预设、固定 `en` → `zh` 和公开短文本。在翻译请求的 HTTP 边界返回合法 Chat SSE：先发非空 `delta.content`，再发 `finish_reason: "length"` 和 `[DONE]`。完整对照换成不同的完整译文和 `stop`。不得直接伪造 `translateWithPreset()` 失败、返回空文本、模拟断网或让备用模型代答。

### 8.1 Agent 失败片段不提交，恢复时重新翻译

- [ ] 在 `recovery.test.ts` 通过 `open()` 加载表中的测试入口。参考 `src/features/document-translation/agent/probe.test.ts` 的工具调用和 `src/features/quick-translate/translate.test.ts` 的单模型存储种子。用 `makeSeedStorage()`、`PRESETS_STORAGE_KEY` 和隔离的 `network` 准备翻译渠道。入口初始化 AI 模块，调用 `loadModelsState()`、`presetsStore.load()`，使用临时 SQLite 文件和仅授权 `s1` 的 TXT。不要使用原有 DeepLX 成功夹具替代 AI 翻译。
- [ ] 区分两个 URL：调度模型正常调用 `translate_segment(s1)`，随后正常回复 `done`；只有工具内的预设翻译响应被截断。断言预设确实发出一次请求，首次任务返回 `ok: false`、`cancelled: false`、`code: "incomplete"`。重新打开该库，通过 `documentTaskId(sourceFingerprint(bytes))` 和 `SqliteTranslationJournal` 验证 `committed("s1") === null`，`unknownSegments()` 为空。关闭检查连接。
- [ ] 保持文件、授权、预设、模型和数据库路径不变，显式调用 `resumeDocumentAgent()`，不传 `confirmUnknown`。这次工具得到完整回复。断言预设累计只请求两次，恢复成功且只有一条 `s1` 完整译文；重新打开后也只读到该译文。入口只输出状态、计数和比较结果，不展示正文或密钥。按现有测试方式在 `finally` 关闭连接并清理测试库。
- [ ] 若出现误提交，先定位 `src/features/document-translation/agent/run.ts` 的工具结果与 `finish()`，再检查 `src/features/document-translation/agent/recovery.ts` 的日志状态。明确失败应调用 `failed()` 而非 `complete()`；真正发送后结果未知的请求仍须确认。不要靠忽略已提交记录来迫使恢复重发。

运行 `mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。截断必须失败且未提交，完整恢复必须成功。若基线通过，仅补测试；若失败，修复后重跑，并确认原有已提交片段复用和未知请求确认用例仍通过。

### 8.2 本地任务不得渲染半截译文

- [ ] 在 `private-translation.test.ts` 复用 `aiPreset()`、`resolution()`、`withBoundary()` 和 `eventResponse()`。原生 `prepare` 返回两个短段，记录 `onProgress` 与 `render` 入参。`ports.translate` 只转接真实 `translateWithPreset()` 并注入模型解析，保留传入的 `privacy: "document"` 和取消信号；不替换 `streamText`。
- [ ] 第一段完整，第二段截断。断言 `start()` 返回 `ok: false`、`code: "translation"`、`retryable: true`，没有成功字节，没有进入 `render` 阶段，也没有报告两段全部完成。此时只有两次翻译请求。
- [ ] 显式调用 `retry()`，第二段改为完整响应。验证请求顺序为第一段、第二段、第二段；只渲染一次，入参是按原顺序排列的两条完整译文，不含截断片段。只有这次返回成功字节。若失败，仅修 `src/features/document-translation/local-text-job.ts` 中已证实的完成计数、重试位置或渲染条件。

运行 `mise run test-file -- src/features/document-translation/private-translation.test.ts`。首次即通过则保留测试；否则修复后重跑同一命令。再运行 `mise run test-file -- src/features/document-translation/local-text-job.test.ts`，确认既有重试、取消和渲染测试通过。

## 交付与停止条件

- [ ] 所有请求仍经 `src/services/http.ts`。仅使用离线测试边界和虚构凭据，未匹配的请求直接失败。不得记录原始请求体、文档、译文、凭据或私密响应。不得修改用户存储或真实任务库。
- [ ] 用桌面窗口核对两种模型编辑状态、主备模型的独立下拉框和长列表；检查中英文、明暗主题、最小窗口、焦点、键盘增删、保存与取消。在 Windows 上分别运行 `mise run test-file -- src/features/models/models.test.tsx --target windows` 和 `mise run test-file -- src/features/presets/presets.test.tsx --target windows`，记录实际查看的状态及未验证项。无头断言不能替代截图复核。
- [ ] 在实施工作树根目录串行运行 `mise run verify-fast`，通过后运行 `mise run test`。确认新增用例实际执行、零失败，报告跳过项与原因。超时或缺失结果按未验证处理，不沿用上轮通过数。
- [ ] 在 `docs/analysis/2026-12-13-pi-ai-rework-verification.md` 追加独立的修复复验小节，保留原记录。列明代码提交、命令、初始化与再同步对照、开关往返、主备模型选择、各协议脱敏字段值、实际出站上限、首次与恢复状态、请求和渲染次数。区分已复现缺陷与首次即通过的覆盖项。不要把离线测试写成供应商实测。
- [ ] 按任务本地提交，不推送，不改 `main`。只有初始化、保存重载、两条官方委托、主备独立选择、默认与显式等级出站、普通与 Agent 上限、文档恢复与渲染均有直接证据，且项目检查通过，才关闭本轮修复。
