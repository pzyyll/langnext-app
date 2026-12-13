# pi-ai 迁移返工验证记录

日期：2026-12-13。依据 `docs/plans/2026-12-13-pi-ai-rework-plan.md`；只记录脱敏摘要，不保存密钥、请求正文或私有样本。

## 提交与验收映射

| 提交 | 场景 | 应用入口 | 实际 Provider/API | 请求字段/次数 | 最终业务状态 | 测试命令与结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `5698a600` | 默认推理策略 | `AiClient.generateText/streamText/generateTextFromImage`、Agent 工具轮次、AI 预设 | Chat/DeepSeek Chat、Responses、Anthropic Messages、Gemini GenerateContent、Gemini Interactions | 五路由矩阵均在最终请求体断言无 `reasoning_effort`/`reasoning`/`thinking`/`thinkingConfig` 等控制字段；普通 400 只发一次；无专用重试 | 模型按 Provider 默认策略完成；预设不再展示关闭思考开关；旧分类与字段已删除 | `client.test.ts` 46、`agent/model.test.ts` 14、`presets.test.tsx` 28、`translate.test.ts` 19、dictionary/detect/host 均通过；lint/check 通过 |
| `df7cd674` | 官方 Provider 与模型事实 | 同上、Models 发现/选择器、Agent 探针 | 官方 OpenAI Responses、DeepSeek Chat、Anthropic Messages、Google GenerateContent 工厂；未匹配走 Pi API 适配 | 四家官方根/模型/API 命中后委托官方 stream/streamSimple；官方与同名网关并发不串地址/凭据；未知输入能力只默认文本；官方事实填充分发现场 | 普通与 Agent 共用 `resolvePiModel` 事实；Agent 固定 128k/8192 已移除；模型级覆盖保留 | `pi-model.test.ts` 8、`client.test.ts` 47、`agent/model.test.ts` 14、`logic.test.ts` 9、`storage.test.ts` 6、`pi-fetch.test.ts` 8 通过 |
| `e7ced4e8` | 结果完整性 | 快速翻译 app、OCR recognize app、文档 Agent run/recovery、AiClient | Responses（SSE/单 JSON）、Chat、Anthropic、Gemini GenerateContent、Gemini Interactions | 仅正常 `stop` + 完整文本可成功；拒答、`length`、`max_tokens`、`MAX_TOKENS`、非完成 Interactions、未知终态均拒绝；已显示增量仅作进度 | 快速翻译不返回半截成功；OCR 返回 failed 而非 recognized；唯一正常完整响应仍成功 | `client.test.ts` 51、`pi-generation.test.ts` 1、`pi-api.test.ts` 3、`translate.test.ts` 19、`local-text-job.test.ts` 8、`agent/run.test.ts` 5、`agent/recovery.test.ts` 6、`recognize.test.ts` 30 通过 |
| `1cd1cf2a` | 最终发布 | `mise run verify`、Windows package | 本地 Pi/QuickJS | verify：1487 tests / 1473 passed / 0 failed / 14 skipped，verify-fast 与 build 通过；ZIP 53,680,410 B、安装器 37,713,778 B | Windows 包构建成功；真实桌面入口（翻译/OCR/文档 Agent）已验证；macOS 未验证 | `mise run verify` 通过；`mise run package -- --target windows` 通过 |

## 隐私与回归

- `src/features/document-translation/private-translation.test.ts`：17 passed。
- `src/integrations/dictionary/channels/channels.test.ts`：14 passed。
- `src/integrations/detect/channels/channels.test.ts`：15 passed。
- 这些用例检查请求次数、私密传输和日志标记；未发现密钥、私密 URL、文档片段、图片或工具参数泄漏。

## 最终检查

- `mise run verify`：通过。格式、lint、类型检查通过；**1487 tests：1473 passed，0 failed，14 skipped**；发布构建成功（2.3 MB js、3.0 MB bytecode、117 assets）。
- Windows 包：`mise run package -- --target windows` 通过。ZIP `53,680,410` B；安装器 `37,713,778` B；相对阶段 1 基线 ZIP `47,927,789` B、安装器 `34,175,112` B。
- macOS：当前无 macOS 主机，未执行，不能写成通过。

## 实机说明

- 已获得 `OPENCODEGO_KEY` 与 `deepseek-v4.1-flash` 的测试授权；此前直接通过 pi-ai 内置 `opencode-go` provider 验证了文本、取消和两轮工具调用（见 `2026-12-13-opencode-go-real-verification.md`）。
- 使用桌面宿主运行临时入口，入口直接调用生产代码 `translateWithPreset`、`aiOcrChannel` 和 `runDocumentAgent`，经本地代理转发到 opencode-go（代理补充 `x-opencode-session`）：
  - 快速翻译：返回 `ok:true`，译文 `你好`。
  - OCR：实际发出大字号 `HELLO WORLD` PNG 请求，返回 `status:"recognized"`、`text:"HELLO WORLD"`，验证图片进入请求并被真实模型识别。
  - 文档 Agent：`ids:[s1,s2]`，`ok:true`，两段译文均提交（`图书馆九点开门。`、`访客可以借五本书。`），验证工具轮次与真实模型调用。
  - 代理日志观察到 6 个快速翻译/OCR 请求，模型 `deepseek-v4.1-flash`，HTTP 200 `text/event-stream`，请求体字段无 `reasoning_effort`/`reasoning`/`thinking`，`max_completion_tokens:8192`，消息数为 2。Agent 的额外请求未单独保留日志计数。
- 该验证使用临时桌面入口和本地代理；应用通用 OpenAI-compatible 通道仍不会发送 `x-opencode-session`，因此不等于正式渠道可直接使用。临时入口、代理和日志已删除，不写入仓库。
- 真实供应商费用、样本和平台授权未扩展；macOS 打包未执行，发布验收仍缺 macOS。
- 不能把独立 Node SDK 演示或离线 mock 记为实机通过。
## 修复复验（2026-12-13，pi-ai 模型配置修复）

依据 `docs/plans/2026-12-13-pi-ai-fix-plan.md`；本节只追加，不覆盖上方原记录。

### 提交

- `205bd745` `fix(ai): honor saved model facts and thinking levels`：Pi 事实优先、官方委托转发有效模型、思考等级运行时与五协议载荷。
- `e80a2349` `feat(models): edit and persist reasoning levels`：模型编辑器等级开关/自定义表/持久化/本地化。
- `bade20fb` `feat(presets): bind reasoning levels per model`：预设主/备模型独立稀疏等级、清理与校验。
- `4d1b1a73` `test(document-translation): cover truncation recovery`：文档截断真实 SSE、恢复与私密翻译验收。

### 命令与结果

- `mise run verify-fast`：通过（格式、lint、TS/native 类型检查）。
- `mise run test`：**1517 tests：1503 passed，0 failed，14 skipped**（5m 16s）。
- 定向：`thinking-levels.test.ts` 5、`client.test.ts` 59、`pi-model.test.ts` 9、`agent/model.test.ts` 15、`translate.test.ts` 20、`models.test.tsx` 13、`storage.test.ts` 7、`presets.test.tsx` 30、`presets/store.test.ts` 26、`presets/storage-ui.test.ts` 7、`recovery.test.ts` 7、`private-translation.test.ts` 18、`probe.test.ts` 2、`local-text-job.test.ts` 8。
- Windows：`mise run package -- --target windows` 通过；ZIP `53,690,955` B，安装器 `37,729,639` B。
- 桌面：模型编辑器 12/13 通过；唯一失败是既有“重排写入失败”用例在 `--target windows` 下不支持 `modules` 替身（错误明确要求无 `--target`），与本轮改动无关。预设紧凑暗色/中文/减少动画用例、每模型等级用例在 Windows 桌面通过。
- macOS：按用户要求跳过，未验证；不能写成通过。

### 初始化与再同步

- 同一 `deepseek-v4-pro` 同时存在于远程目录、Pi 内置和 models.dev 时，发现与 `resolveModelFacts()` 均取 Pi 内置事实（1,000,000 ctx / 384,000 out / `off,high,max`），不把 Pi 全目录加为可用模型。
- Pi 未命中时取 models.dev；两者均无时只保留远程明确值/文本能力。同名自定义网关不命中 Pi 官方渠道，保留 models.dev 事实。
- 远程列表中的模型在 Pi 事实完整时不再请求 models.dev；渠道测试同步改为 0 次。
- 再同步已有模型保留本地 ID、名称、启用、协议、能力、上下文/输出上限和等级快照，只更新远程展示名、同步状态与 `lastSeenAt`；远程能力反转、上限改为 999,000/9,999 时保存值不变。
- 手工模型与远程同 ID 再同步不重复、不改成远程来源，保留手工能力/上限。

### 编辑器与预设

- 自定义关闭：隐藏表格，运行时使用 Pi 内置快照；首次开启复制内置行，之后恢复自定义表；删除行不回填；取消不落盘；保存失败保留草稿。
- 自定义空值表示“按 Pi 原生映射转换”，运行时有效等级保留该档、映射表省略空值；`null` 表示隐藏该档。
- 预设按 `ProviderModel.id` 稀疏保存；主模型与每个 fallback 独立下拉，初值 Default；重排/换模型/删除保持对应；失效档回 Default 并在保存时清理。
- 指纹按 `modelIds` 顺序纳入等级；仅键顺序不同不改变指纹，等级值改变会改变指纹。

### 出站字段与上限

- Default：五协议矩阵均无 `reasoning_effort`/`reasoning`/`thinking`/`thinkingConfig` 等控制字段；显式等级不被 `withPayloadPolicy()` 剥离。
- DeepSeek Chat：`medium -> high` 发送 `thinking.type=enabled` + `reasoning_effort=high`；显式 off 发送 `thinking.type=disabled`；Default 两者均无。
- Responses：显式档 `reasoning.effort`；off `effort=none`；Default 无 `reasoning`。Anthropic：显式档 `thinking.type=enabled`；off/Default 均不发送 `thinking`（省略即关闭）。Gemini GenerateContent：显式档有 `thinkingConfig`，off `thinkingBudget:0`，Default 无。Interactions：显式档 `generation_config.thinking_level`，off `thinking_budget:0`。
- 官方 Anthropic `claude-haiku-4-5` 保存 `contextLimit:12000,maxTokens:512` 时实际出站 `max_tokens=512`；未指定请求上限为 512，显式请求上限 128 为 128；未修改的官方基线为 64,000；自定义模型同为 512。
- Agent 两个实例 512/256 交替发送 `[512,256,512]`，无跨实例泄漏；官方 URL 与 `anthropic-version` 保持。
- 文档：截断预设首轮 `ok:false,code=incomplete`，不提交、不渲染；重开恢复后只重译未提交段；私密翻译截断不返回 bytes，重试只渲染一次完整两段。

### 限制

- 等级 API 参数值当前只做单 token/非 JSON 片段校验，未按供应商枚举或预算做协议级校验；本轮未扩展该约束。
- `reasoning=false` 的模型在编辑器中仍可打开自定义表，但有效档位为空，预设只有 Default；产品语义未改。
- 桌面截图由 Windows 真实窗口测试覆盖最小视口/暗色/减少动画，但未另存图片；未做 macOS 桌面核对。

## 第二轮思考档位与配置真相修复核对（2026-12-13）

本轮按 [2026-12-13-pi-ai-thinking-fix-plan.md](../plans/2026-12-13-pi-ai-thinking-fix-plan.md) 在隔离 worktree `dsh-eaf077c9-7c0e`（基线 `3a0fd7e0`）严格按 TDD 顺序完成 6 个任务。

### 任务与 Red → Green 记录

| 任务 | 本地 Commit | Red 失败证据 | Green 靶向验证 |
| --- | --- | --- | --- |
| Task 1（自定义表优先于内建 `reasoning`） | `59a6ce93` | `thinking-levels.test.ts`：`expected {"reasoning":false,"thinkingLevels":[],"thinkingLevelMap":null}` 未激活；`presets.test.tsx:2132`：`expected false to be true`（下拉禁用） | `thinking-levels.test.ts` 6/6；`models.test.tsx` 14/14；`presets.test.tsx` 31/31 |
| Task 2（非恒等映射送达各协议请求体） | `7f3d6dc9` | `pi-api.test.ts`：`expected {"thinking_level":"medium"}`；`client.test.ts`：Interactions `expected "medium" to be "high"`，5 协议测试在 Gemini 2.5 `"4096"` 处报 `Provider returned an unexpected response shape.` | `pi-api.test.ts` 4/4；`client.test.ts` 61/61 |
| Task 3（`Default` 与显式 `off` 严格分离） | `356c8c01` | `client.test.ts:2873`：`expected undefined to be "none"`；`pi-model.test.ts:401`：`expected undefined to equal {"type":"disabled"}` | `client.test.ts` 62/62；`pi-model.test.ts` 10/10 |
| Task 4（编辑器与运行时共用协议级校验） | `c450600f` | `models.test.tsx:927`：`expected false to be true`（错误保存 `"bogus"` 并关闭弹窗）；`client.test.ts:3207`：未在发请求前拒绝 | `models.test.tsx` 15/15；`client.test.ts` 63/63；Windows 窗口 `--filter "model editor"` 5/5 |
| Task 5（已保存配置 `null` 不再回落官方目录） | `1caaf8bf` | `pi-model.test.ts:420`：`expected 200000 to be 128000`；`client.test.ts:3240`：`expected 64000 to be 8192`；`agent/model.test.ts:853`：`expected 50000 to be 128000` | `pi-model.test.ts` 11/11；`client.test.ts` 64/64；`agent/model.test.ts` 16/16 |
| Task 6（回退链、Default 隔离与文档 Agent 隔离） | `7a70d350`（含后续格式与测试类型清理 `8eab6df4`） | 同步补齐并验证真实回退链（429 后备用模型仅受自身档位约束）与改档恢复即断路 | `translate.test.ts` 21/21；`recovery.test.ts` 8/8 |

### 协议对照表：`selected level -> saved value -> outbound wire field`

| 协议 / 模型族 | 选中档位 | 保存值 (`thinkingLevelMap` / `customThinkingLevelMap`) | 实际外发请求字段 (`client.test.ts` / `pi-api.test.ts` / `translate.test.ts`) |
| --- | --- | --- | --- |
| `openai-compatible`（未收录 `reasoning: false`，开启自定义表） | `medium` | `"high"` | `reasoning_effort: "high"` |
| `openai-compatible`（普通 OpenAI 格式） | `off` | `"none"` | `reasoning_effort: "none"`（不发 `thinking`） |
| `openai-compatible`（普通 OpenAI 格式，原生映射） | `off` | `""` | `reasoning_effort: "off"` |
| `openai-compatible`（普通 OpenAI 格式，`Default` 未传档位） | `Default` (`undefined`) | 仅配置 `{ medium: "high" }` | 不含 `reasoning_effort` / `reasoning` / `thinking` / `enable_thinking` |
| `openai-compatible`（`deepseek` 格式） | `medium` / `off` / `Default` | `{ medium: "high", off: "disabled" }` | `thinking: { type: "enabled" }` + `reasoning_effort: "high"` / `thinking: { type: "disabled" }` / 不含 `thinking` |
| `openai-responses` | `medium` / `off` / `Default` | `{ medium: "xhigh", off: "none" }` | `reasoning.effort: "xhigh"` / `reasoning.effort: "none"` / 不含 `reasoning` |
| `anthropic`（adaptive 模型） | `medium` / `off` | `{ medium: "max", off: "disabled" }` | `thinking: { type: "adaptive" }` + `output_config.effort: "max"` / 不含 `output_config` |
| `anthropic`（非 adaptive budget 模型） | `medium` / `off` / `Default` | `{ medium: "8192", off: "disabled" }` | `thinking: { type: "enabled", budget_tokens: 8192 }` / `thinking: { type: "disabled" }` / 不含 `thinking` |
| `google-generative-ai`（ThinkingLevel 模型族） | `medium` | `"high"` | `generationConfig.thinkingConfig.thinkingLevel: "HIGH"` |
| `google-generative-ai`（Budget 模型族如 `gemini-2.5-*`） | `medium` / `off` / `Default` | `{ medium: "4096", off: "0" }` | `generationConfig.thinkingConfig.thinkingBudget: 4096` / `0` / 不含 `thinkingConfig` |
| `gemini-interactions` | `medium` / `Default` | `{ medium: "high" }` | `generation_config.thinking_level: "high"` / 不含 `thinking_level` |
| 已保存模型 `null` 真相（如 `claude-haiku-4-5`、`deepseek-v4-pro`） | `Default` / `medium` | `contextLimit: null, maxTokens: null, thinkingLevelMap: null` | 运行时采用技术兜底 `128_000 / 8_192`，官方目录不回灌 `max_tokens` 与关闭的推理表 |

### 拒绝与隔离证据

- **编辑器保存期拦截（Task 4）**：固定枚举模型填入 `"bogus"`、Budget 模型填入 `"high"`、固定开启切换模型（无 budget）配置 `off` 映射，均拒绝保存、保持抽屉未关闭并定位错误行；未保存切换渠道协议或网关代理后按当前草稿有效协议实时重校（自定义 `openai-compatible` 网关保留 `"vendor_fast"`）。
- **运行时发前拒绝（Task 4）**：`client.test.ts` 验证 7 组非法映射（OpenAI Chat/Responses 非法枚举、DeepSeek `off` 非法值、Anthropic adaptive 非法枚举、Anthropic budget `"high"`、Gemini ThinkingLevel 不支持 `off`、Gemini 2.5 `"high"`、Gemini Interactions 不支持 `off`）在发起 HTTP 前全部抛出 `ProviderProtocolError { kind: "invalid_request" }`，发出请求数严格为 `0`。
- **文档翻译恢复隔离（Task 6）**：`recovery.test.ts` 验证文档 Agent 调度请求始终不携带译文预设思考字段，而预设翻译首轮截断与恢复重译均准确外发 `reasoning_effort: "high"`；只把预设单模型绑定档位从 `"medium"` 改为 `"high"` 后调用 `resumeDocumentAgent`，直接返回 `{ ok: false, cancelled: false, code: "configuration" }` 且拦截到的网络请求为 `0`（不变回原始预设调用则返回 `ok: true`）。

### 协议与模型规则依据

- OpenAI Chat / DeepSeek Chat / OpenAI Responses / Anthropic adaptive 与 budget / Gemini `generateContent` 规则对齐 `@earendil-works/pi-ai` 1.10.0 各 adapter（`openai-completions.js`、`openai-responses.js`、`anthropic-messages.js`、`google-generative-ai.js`、`google-shared.js`、`simple-options.js`）实现与 `clampThinkingLevel` / `reasoning_effort` / `thinkingBudget` 语义。
- Gemini Interactions API 对齐 v1 OpenAPI `GenerationConfig` schema 与官方文档：`thinking_level` 仅接受 `minimal | low | medium | high | xhigh`（`off` 与预算整数不适用，`minimal` 依模型能力范围限制）。

### 整仓与界面验证结果

- `mise run verify-fast`（在格式与测试类型清理 `8eab6df4` 之后运行）：通过（`format-check` 510 文件通过，`lint-ui` 通过，`lint-native` 通过，`check` 通过）。
- `mise run test`（串行执行，紧随 `verify-fast` 通过后运行）：通过（Rust `cargo test` 181 passed / 0 failed / 14 ignored；NSH 汇总 `1532 tests: 1518 passed, 0 failed, 14 skipped`，14 个跳过均为上述被标记 `#[ignore]` 的 Rust 桌面/真实模型用例，TS/JS 用例 0 跳过）。
- Windows 真实窗口测试：`mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"` 于 Task 4 完成时实跑通过（5 passed, 0 failed）；后续 Task 5/6 与格式整理未改 UI 布局逻辑，因此未重跑桌面窗口用例。
- macOS 桌面窗口核对：当前环境为 Windows，未执行。
