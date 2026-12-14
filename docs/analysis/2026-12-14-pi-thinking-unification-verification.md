# Pi 推理等级统一验证报告

日期：2026-12-14

计划：`docs/plans/2026-12-14-pi-thinking-unification-plan.md`

## 结论

五个实施任务全部完成并分别提交。模型编辑器、预设、普通翻译、文档工具和 Agent 现在共用同一有效 Pi 模型判断推理能力；内置快照、自定义表、已知模型限制和跨 API 兼容补丁不再各自推断。

- 离线与桌面窗口证据完整：全量 `mise run test` 通过，新增跨 API 用例在 Windows 目标下通过。
- 真实服务端接受与推理强度生效未在线验证，原因见「证据边界」；离线捕获只能证明客户端发送正确。

## 提交

| 任务 | 提交 | 摘要 |
| --- | --- | --- |
| 1 | `894c5ccc` | `fix(ai): derive thinking levels from the effective Pi model` |
| 2 | `213c3a00` | `fix(ai): send DeepSeek Messages adaptive effort on the official root` |
| 3 | `2788e819` | `fix(ai): convert OpenCode Go Messages effort for deepseek-v4.1-flash` |
| 4 | `f4c072cc` | `fix(ai): share the effective thinking model with presets and translation` |
| 5 | `03eb0f85` | `refactor(ai): drop duplicated protocol guesses from thinking rules` |
| 1 补充 | `6a2975c5` | `refactor(ai): reuse Pi thinking map type in model contracts` |

## 红绿记录

### 任务 1：Pi 决定有效等级

- 红：`mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts`
  - `expected ["off","high"] to equal ["high"]`（内置快照与 `off: null` 矛盾时旧实现仍提供 off）。
  - `expected ["low","xhigh","max"] to equal ["low"]`（省略映射的 xhigh/max 旧实现仍可选择）。
- 红：`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`
  - `expected ["off","minimal","low","medium","high"] to equal ["medium"]`（自定义表被 Pi 补回未配置等级）。
- 绿：thinking-levels 11/11，pi-model 18/18。

### 任务 2：DeepSeek 官方 Messages

- 红：`mise run test-file -- src/modules/ai/runtime/client.test.ts --filter "DeepSeek Messages"`
  - 发送 `high` 时 `Enter a whole token budget of at least 1024.`，零请求。
- 绿：4/4；出站字段、`medium → high` 自定义映射、切回 Chat、第三方根与官方域非官方路径反例均通过。

### 任务 3：OpenCode Go Messages

- 红：`mise run test-file -- src/features/quick-translate/translate.test.ts --filter "OpenCode Go Messages"`
  - `{"ok":false,"cancelled":false,"error":"Enter a whole token budget of at least 1024."}`（未重存预设直接翻译）。
- 绿：translate 1/1，client Go Messages 1/1；一次 Messages 请求、`adaptive` + `effort: high`、非空 `x-opencode-session`、完整译文。

### 任务 4：编辑器、预设与翻译

- 红（临时移出实现文件后运行）：
  - `--filter "DeepSeek Messages offers"`：预设下拉显示 `Default` 与失效提示，而不是保存的 `high`。
  - `--filter "stale off binding"`：`{"ok":false,...,"error":"off is not supported by this protocol and model."}`。
- 绿：两例均通过；presets 32/32，translate 25/25，models 21/21，recovery 13/13。

### 任务 5：收敛重复规则

- `usesGoogleThinkingLevel` 改为调用 `@earendil-works/pi-ai/api/google-shared`。
- 删除 `resolveOpenAICompatibleRule()` 的厂商 URL 探测表，改由有效模型 `compat.thinkingFormat` / `supportsReasoningEffort` 决定。
- 请求校验优先使用调用方已解析的有效模型；官方目录模型继续拦住已知模型的非法目标值。
- 保留的协议特例都有失败用例：Gemini 3.1 Pro 禁止 `minimal`、Gemini 2.5 Pro 禁止关闭、DeepSeek 兼容别名、预算上下限、重复行与非法值。
- 新增回归：第三方未收录模型自定义映射可发送；两条同名模型并发请求不共享映射、凭据或上限。

## 两个模型切换前后的可选等级

下表为应用始终提供的 `Default` 之外的可选等级。

| 渠道与模型 | Chat 原生 | 修复前 Messages | 修复后 Messages |
| --- | --- | --- | --- |
| DeepSeek `deepseek-flash` | `off / low / high / max` | 只剩 `off`，保存的 `high` 发请求前报预算错误 | `off / low / high / max`，正向值走 `output_config.effort` |
| OpenCode Go `deepseek-v4.1-flash` | `low / high / max`（无 `off`） | 无 | `low / high / max`，按 `output_config.effort` 发送；不新增 `off` |

自定义表示例：`medium → high` 在 Messages 出站为 `output_config.effort: "high"`；未收录模型只配置 `medium → high` 时可选等级只有 `medium`。

## 脱敏出站字段

官方 DeepSeek Messages（`POST https://api.deepseek.com/anthropic/v1/messages`）：

| 选择 | `thinking` | `output_config` | `max_tokens` |
| --- | --- | --- | --- |
| `Default` | 无 | 无 | 保存值或技术兜底 |
| `low` | `{ type: "adaptive", display: "summarized" }` | `{ effort: "low" }` | 同上，无 `budget_tokens` |
| `high` | 同上 | `{ effort: "high" }` | 同上 |
| `max` | 同上 | `{ effort: "max" }` | 同上 |
| `off` | `{ type: "disabled" }` | 无 | 同上 |

官方 OpenCode Go Messages（`POST https://opencode.ai/inference/go/anthropic/v1/messages`）：

| 选择 | `thinking` | `output_config` | 会话头 |
| --- | --- | --- | --- |
| `Default` | 无 | 无 | 非空随机 `x-opencode-session` |
| `low / high / max` | `{ type: "adaptive", ... }` | `{ effort: "low|high|max" }`，无预算字段 | 同上 |
| `off` | 请求前拒绝（内置 `off: null`） | — | — |

自定义网关不继承官方兼容补丁或专属会话头；Chat 路由不受影响，继续发送 `reasoning_effort`。

## 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `mise run verify-fast` | 通过（格式、oxlint、Clippy、`nsh check`） |
| `mise run test` | Rust 182 通过 / 0 失败 / 14 忽略；node 22 通过 / 0 失败；UI 1570 用例 1556 通过 / 0 失败 / 14 跳过 |
| `mise run test-file -- src/features/presets/presets.test.tsx --target windows --filter "thinking"` | 6/6 通过（含 DeepSeek Messages 两组预设选项） |

全量套件实际执行了模型发现、保存与重载、预设、普通生成、Agent、文档恢复、隐私传输和五条 API 路径。抽查日志中的代表用例均有通过记录：

- `ai client: Pi facts lead discovery and manual resolution for the same DeepSeek ID`
- `model editor: custom reasoning levels round-trip, stay editable, and leave the Pi snapshot intact`
- `presets ui: DeepSeek Messages offers its saved positive thinking levels`
- `presets ui: thinking choices respect the model protocol override and mapped values`
- `text streaming: accepts native Pi Api values across all five generation paths`
- `recovery: changing one bound thinking level in the preset stops resumeDocumentAgent before any request`
- `ai client: a private-payload call keeps its content on the private transport`
- `agent model: assembles one tool call split across SSE events`

14 个跳过项为既有平台相关用例，与本次改动无关。

## 证据边界

| 类别 | 是否有证据 | 说明 |
| --- | --- | --- |
| 离线客户端 | 是 | 所有出站字段在 HTTP 边界捕获，未替换 Pi 编码器。 |
| 桌面窗口 | 是 | Windows 目标的预设 thinking 用例通过。 |
| 真实服务端接受 | 否 | 未向 DeepSeek 或 OpenCode Go 发送真实请求。计划要求 DeepSeek 官方直连另行授权；Go 直连可能产生费用，本轮未确认费用上限。 |
| 推理强度生效 | 否 | 即使服务端返回成功，也不能证明强度被实际执行。 |

因此，任务 3 的完成声明只覆盖客户端出站格式；Go 是否真正按 `effort` 调整推理强度仍未证实。若后续授权直连，应使用 `.env` 中 `OPENCODEGO_KEY`、公开短文本和官方地址各发一次最小请求，仅记录状态与字段接受情况，不记录密钥、完整会话 ID、正文或原始响应。

## 测试夹具修正

- `thinkingLevels` 含 `max` 但 `thinkingLevelMap` 缺少显式映射的旧夹具已修正为显式映射：Pi 对 `xhigh`/`max` 要求显式映射，省略会静默降级；自定义表为空值的 `xhigh`/`max` 行不再可选。
- 文档恢复指纹用例的模型事实同步为完整临时映射，与新 `resolveSavedModelRequest` 返回一致，API 变化仍返回 `configuration` 且零请求。

## 未完成或需后续确认

- 真实 Go / DeepSeek 服务端接受与强度生效（见上）。
- 若 Go 网关后续拒绝 `output_config` 或证据表明强度被忽略，应停止该组合的完成声明并重新确认转换方案，不自动换 API、去掉强度重发或把成功响应当成强度生效。

---

# 复验：审核修复（2026-12-14）

计划：`docs/plans/2026-12-14-pi-thinking-unification-fix-plan.md`

**结论修正：** 原报告「所有入口已经共用同一有效 Pi 模型」的结论只在出站字段层面成立。独立审核发现 `resolveThinkingModel()` 返回的 `levels` 没有生产消费者，预设、模型存储和编辑器仍各自经 `selectableThinkingLevels()` 计算，规则层即使拿到有效模型仍会再查一次目录；同时官方 OpenAI Chat 在缺少 `compat` 时退化为 `open-string`，把显式 `off` 编码成正向 `reasoning_effort`。本轮已修复并由同一入口产出 `model`、`levels`、`levelErrors` 和校验规则数据。

## 提交

| 任务 | 提交 | 摘要 |
| --- | --- | --- |
| 修复 1 | `4a589e1d` | `fix(ai): constrain official OpenAI Chat thinking values` |
| 修复 2 | `0fd834d4` | `refactor(ai): resolve one effective thinking model for every entry` |
| 修复 3 | `e01e7080` | `fix(ai): require explicit mappings for extended thinking levels` |

## 失败复现与红绿

### 1. 官方 OpenAI Chat 关闭语义

- 红：`mise run test-file -- src/modules/ai/runtime/client.test.ts --filter "official root constrains effort"`
  - `off → high` 实际发出一次请求，`caught` 为网络错误、`count` 为 1；旧规则把未知值当开放字符串。
- 绿：同一命令 1/1；`off → high`、`high → bogus`、`medium → none` 均 `invalid_request` 且零出站。
- 停止条件核对：显式 `off` 现在只接受关闭值 `none`；原生 `off` 在临时 Pi 映射补 `none`；`Default` 前后两次均无 `reasoning_effort`/`thinking`；第三方根与官方域代理路径仍可发送 `medium → vendor_fast`。
- 原因：OpenAI 渠道定义新增官方根限定的 `resolveOfficialThinkingValues`（正向值取 Pi 正向等级，关闭值为 `none`），由 `isOfficialRoot()` 对完整配置根匹配后解析；未伪造 Pi `compat` 字段。

### 2. 唯一有效模型

- 红：`mise run test-file -- src/modules/ai/runtime/pi-model.test.ts --filter "executable levels and row errors"`
  - `expected ["off","high"] to equal ["high"]`（禁止 `off` 的 Gemini Interactions 仍把 off 算作可执行等级）。
- 绿：同一命令 1/1；Gemini 3.1 Pro 的 `low → minimal` 进入 `levelErrors`，`medium → high` 保留。
- 实际调用链（`git grep` 追踪）：
  - 编辑器：`edit-model-dialog.tsx` → `resolveThinkingRuleContext()` + `resolveThinkingModel()`（内置预览）。
  - 预设：`model-choices.ts` → `resolveThinkingModel()`。
  - 保存请求：`store.ts` → `resolveThinkingModel()` 输出 `facts.thinkingLevels` 与映射。
  - 普通生成与 Agent：`resolvePiModel()` → `resolveThinkingModel()`，`pi-generation.ts` 只用返回的 `levels`/`levelErrors`。
  - `thinking-levels.ts` 不再导入注册表或目录；`officialRuleModel()`、`resolveOfficialPiModelForRules()`、`selectableThinkingLevels()` 已删除。
- 交叉验收：同一保存配置在预设显示、失效回退和出站字段上一致；新增 OpenAI Chat 非法映射 → 预设 `Default` + 失效提示 → 翻译回退 `Default`、零推理字段。

### 3. 空扩展档位

- 红：`mise run test-file -- src/features/models/models.test.tsx --filter "extended rows cannot save"`
  - 原生空值 `low` 行切到 `xhigh` 后弹窗关闭并保存（`expected false to be true`）。
- 绿：同一命令 1/1；`xhigh`、历史空 `max` 行保存均被拒绝、错误行显示、持久化不变；补明确值后可保存。
- 共享校验对 `xhigh`/`max` 的缺失、空字符串、纯空白一律返回 `models.error.thinkingLevelValueRequired`；编辑器换档只在原行原本允许原生转换时保留 `native`，新行不会被放行。
- 持久化与出站：DeepSeek 官方 Messages 的自定义 `max → max` 保存后翻译一次请求、`output_config.effort: "max"`、无 `budget_tokens`；历史空 `max` 行不作为可选等级，失效绑定回退 `Default` 且无推理字段。

## 验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `mise run verify-fast` | 通过（格式、oxlint、Clippy、`nsh check`） |
| `mise run test`（首次） | UI 1578 用例中 1 失败：`popup.test.tsx` 模板切换在 5 秒等待内未完成；单测与整套 popup（107/107）复跑均通过，判定为满负载计时抖动 |
| `mise run test`（复跑） | Rust 182 通过 / 0 失败 / 14 忽略；node 22 通过 / 0 失败；UI 1578 用例 1564 通过 / 0 失败 / 14 跳过（5m 38s） |
| `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"` | 7/7 通过，含错误行保留与修正后保存 |

全量套件实际执行了 OpenAI Chat、Responses、DeepSeek Messages、OpenCode Go Messages、Gemini、预设回退、文档恢复和 Agent 用例；14 个跳过项为既有平台相关用例。

## 未验证范围

| 类别 | 证据 | 说明 |
| --- | --- | --- |
| 离线客户端 | 是 | 所有出站字段在 `fetchImpl` 或 NSH 网络边界捕获，未替换 Pi 编码器。 |
| 桌面窗口 | 是 | Windows 目标的模型编辑器用例通过。 |
| 真实 Go 服务端接受 | 否 | 本轮未发送真实请求；可能产生费用且未确认上限，HTTP 成功也不能证明强度生效。 |
| DeepSeek 官方直连 | 否 | 计划要求另行授权，未执行。 |

若后续授权直连，仅使用 `.env` 的 `OPENCODEGO_KEY`、官方 Go 根、公开短文本和正式业务入口各发一次最小请求，经 `src/services/http.ts`，禁用代理与跨渠道回退；只记录客户端编码、服务端接受与强度生效三类证据，不记录凭据、会话 ID、正文或原始响应。

---

# 复验：OpenAI Chat 模型级推理限制与单次目录读取（2026-12-14）

计划：`docs/plans/2026-12-14-openai-chat-thinking-constraints-plan.md`

**结论：** 官方 OpenAI Chat Completions 渠道现已按具体模型约束可用正负档位与 `off → none` 关闭依据，且单次 `resolveThinkingRoute()` 对官方渠道最多读取 1 次 Pi 对话目录、非官方根 0 次读取。模型编辑器、预设、快捷翻译与 Agent 继续共用同一 `resolveThinkingModel()` / `resolveThinkingRuleContext()` 解析输出，未在业务入口各自维护模型名单。

## 提交对比（区分两轮修复）

### 前一轮审核修复提交（基线 `e01e7080`，已既成，本轮未重做）

| 任务 | 提交 | 摘要 |
| --- | --- | --- |
| 修复 1 | `4a589e1d` | `fix(ai): constrain official OpenAI Chat thinking values` |
| 修复 2 | `0fd834d4` | `refactor(ai): resolve one effective thinking model for every entry` |
| 修复 3 | `e01e7080` | `fix(ai): require explicit mappings for extended thinking levels` |

### 本轮实施提交

| 任务 | 提交 | 摘要 |
| --- | --- | --- |
| 任务 1（单次目录快照） | `48ba79f7` | `refactor(ai): reuse one Pi catalog snapshot per thinking route` |
| 任务 2（官方 Chat 模型级约束） | `b606a999` | `fix(ai): enforce model-specific thinking values on official OpenAI Chat` |
| 任务 3（编辑器 / 预设 / 翻译 / Agent 验证） | `1de29aff` | `test(ai): verify official OpenAI Chat thinking constraints across UI and agent` |

> 历史证据边界说明：前一轮三个提交（`4a589e1d`、`0fd834d4`、`e01e7080`）的原始中间日志未额外存档，仅有上一节摘要；以下均为本轮重新执行的实测记录，未沿用旧结果替代。

## 目录读取计数（`getModels()`）

通过 `createAiRegistry()` 包装真实 Pi 工厂的公开 `getModels()`，仅统计调用次数并原样返回目录：

| 场景 | 修复前（基线） | 修复后 | 最终绑定与路由断言 |
| --- | --- | --- | --- |
| 官方 OpenAI Chat（`gpt-5.2`，`baseUrl: null`） | `2` | `1` | `api: "openai-completions"`，`baseUrl: "https://api.openai.com/v1"`，`official: null` |
| 官方 OpenAI Responses（`gpt-5.2`，`baseUrl: null`） | `3` | `1` | `api: "openai-responses"`，`baseUrl: "https://api.openai.com/v1"`，`official.model.api: "openai-responses"` |
| 官方域名自定义代理（`https://api.openai.com/custom-proxy`） | `0` | `0` | Chat / Responses 均保留代理根，`official: null` |
| Gemini Interactions（`gemini-3.1-pro-preview`） | 未单独在红测试计数（代码路径原为 `2`） | `1` | `api: "gemini-interactions"`，`official: null`，保留只读目录约束 |
| 多 API 工厂无 `piApis`（手动 ID，官方根） | 未单独在红测试计数 | `1` | 按完整渠道目录判定工厂支持，保留 `official.model: null` |

同一次 `resolveThinkingModel()` 调用内复用快照，不跨预览、保存和发送全局缓存；同一模型连续切换 API 仍按每次解析读取 1 次。

## 红绿复现记录

### 任务 1：单次目录快照

- **红：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`
  - 20 用例 19 通过 / 1 失败：`expected {"officialChatCalls":2,"officialResponsesCalls":3,"customProxyCalls":0} to equal {"officialChatCalls":1,"officialResponsesCalls":1,"customProxyCalls":0}`。
- **绿：** `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts` -> 20/20 通过；`mise run format-check`、`mise run lint-ui`、`mise run check` 全通过。

### 任务 2：官方 OpenAI Chat 模型级推理限制

- **红：** `mise run test-file -- src/modules/ai/runtime/client.test.ts --filter "OpenAI Chat"`
  - 4 用例 3 通过 / 1 失败；以下 10 项在基线错误进入 HTTP 发送路径（`kind: null, count: 1`）：`gpt-5 explicit off -> none`、`gpt-5.2 high -> max`、`gpt-5 native off`、`gpt-5 high -> xhigh`、`gpt-5 high -> max`、`gpt-5.2 native minimal`、`unlisted native off`、`unlisted explicit off -> none`、`gpt-4o off -> none`、`gpt-4o high -> high`（`unlisted high -> bogus` 与 `gpt-5.2 off: null` 已在基线拦截，返回 `invalid_request` / `count: 0`）。
- **绿：**
  - `mise run test-file -- src/modules/ai/runtime/client.test.ts --filter "OpenAI Chat"` -> 4/4 通过（含 `generateText` 与 `streamText`）。
  - `mise run test-file -- src/modules/ai/runtime/thinking-levels.test.ts` -> 13/13 通过（含窄枚举 `allowNative: false` 校验与 Anthropic adaptive 原生 `minimal → low`）。
  - `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts` -> 21/21 通过（含 `chat-latest` 无显式 `off → none` 依据时不提供 `off`，及 `gpt-4o` 在官方 Chat 下不提供推理等级）。
  - `mise run format-check`、`mise run lint-ui`、`mise run check` 全通过。

### 任务 3：编辑器、预设、翻译与 Agent 一致性

- **旧夹具隔离：**
  - 隔离前运行 `mise run test-file -- src/features/models/models.test.tsx --filter "model editor"`：7 用例 5 通过 / 2 失败（`models.test.tsx:544` 官方 `gpt-4o` 预期 `none` 失败 `expected null to be "none"`；`models.test.tsx:637` 官方未收录模型不再提供 `off` 失败 `expected false to be true`）。
  - 仅在 `544` 与 `637` 两例改用独立第三方 `custom` 网关（`https://gateway.example.test/v1`），未修改共享 `sampleChannels()` 默认值；并修复 `ThinkingLevelsField` 在历史非法档位（如 `gpt-5` 上保存的 `off`）被移出下拉可选项时保留原档位名称显示以便人工修正，不自动删除行。
- **绿：**
  - `mise run test-file -- src/features/models/models.test.tsx --filter "model editor"` -> 8/8 通过。
  - `mise run test-file -- src/features/presets/presets.test.tsx` -> 34/34 通过。
  - `mise run test-file -- src/features/quick-translate/translate.test.ts` -> 28/28 通过。
  - `mise run test-file -- src/modules/agent/model.test.ts` -> 19/19 通过。

## 脱敏出站字段（离线 `fetchImpl` 与 NSH 网络边界捕获）

| 模型与渠道 | 输入 / 选择 | 请求数与错误 | 路由 URL（无凭据） | `reasoning_effort` | `thinking` |
| --- | --- | --- | --- | --- | --- |
| 官方 Chat `gpt-5.2` | `Default → medium(→high) → off(原生) → Default` | 4 次正常出站 | `POST https://api.openai.com/v1/chat/completions` | 缺省 / `"high"` / `"none"` / 缺省 | 缺省 |
| 官方 Chat `gpt-5.2` | `minimal → high`、`high → xhigh` | 各 1 次正常出站 | `POST https://api.openai.com/v1/chat/completions` | `"high"` / `"xhigh"` | 缺省 |
| 官方 Chat `gpt-5.2` | `high → max`、`原生 minimal`、`off: null`、预设 `off → high`、`high → bogus`、`medium → none` | **0 请求**，`ProviderProtocolError(invalid_request)` | — | — | — |
| 官方 Chat `gpt-5` | `Default`、`原生 minimal`、`medium → high` | 各 1 次正常出站 | `POST https://api.openai.com/v1/chat/completions` | 缺省 / `"minimal"` / `"high"` | 缺省 |
| 官方 Chat `gpt-5` | 显式 `off → none`、原生 `off`、`high → xhigh`、`high → max` | **0 请求**，`ProviderProtocolError(invalid_request)` | — | — | — |
| 官方 Chat `gpt-5`（预设旧绑定 `off`，未重存直接翻译） | `override` 与 `channel default` 两种配置 | 各 1 次正常出站（降为 `Default`） | `POST https://api.openai.com/v1/chat/completions` | 缺省 | 缺省 |
| 官方 Chat `gpt-4o`（目录 `reasoning: false`） | 传入自定义 `off → none` 或 `high → high` | **0 请求**，`ProviderProtocolError(invalid_request)` | — | — | — |
| 官方 Chat 未收录模型 `gpt-unlisted-chat` | `medium → high` | 1 次正常出站 | `POST https://api.openai.com/v1/chat/completions` | `"high"` | 缺省 |
| 官方 Chat 未收录模型 `gpt-unlisted-chat` | 原生 `off`、显式 `off → none`、`high → bogus` | **0 请求**，`ProviderProtocolError(invalid_request)` | — | — | — |
| 第三方根与官方域代理（`custom` `relay.example.test/v1`、`openai` `api.openai.com/custom-proxy`） | `gpt-5` / `gpt-5.2`：`off → none`、`medium → vendor_fast` | 正常出站 | 各自配置根 + `/chat/completions` | `"none"` / `"vendor_fast"` | 缺省 |

## 本轮全量验证命令与结果

| 命令 | 结果 |
| --- | --- |
| `mise run verify-fast` | 通过（`format-check` 512 文件、`lint-ui`、`lint-native` Clippy、`nsh check`） |
| `mise run test` | Rust：182 通过 / 0 失败 / 14 忽略；Node：22 通过 / 0 失败 / 0 跳过；UI：1585 用例 1571 通过 / 0 失败 / 14 跳过（4m 55s） |
| `mise run test-file -- src/features/models/models.test.tsx --target windows --filter "model editor"` | 默认 `target\debug\nsh-app-langnext-native-windows-host.exe` 被外部进程锁定（`os error 5`）；改用隔离 `CARGO_TARGET_DIR=.nsh\target-windows-verify` 后首次因 `onig_sys` MSVC `cl.exe` `C1056` 失败，设 `NUM_JOBS=1`、`CARGO_BUILD_JOBS=2` 复跑 **8/8 通过**（33m 49s，含原生与 Windows 宿主机编译） |

全量套件抽检日志确认本轮新增用例及既有回归均实际执行并通过：DeepSeek Messages / Chat、OpenCode Go Messages（含 `deepseek-v4.1-flash` 与 429 主备回退）、Gemini GenerateContent / Interactions、扩展等级（`extended rows cannot save`）、预设回退与文档恢复（`recovery:` 12 项全通过）。14 个 Rust `ignored` 与 14 个 UI `skipped` 均为既有平台无关或条件跳过用例。

## 证据边界（本轮不变）

- 全部分析与测试均在离线 `fetchImpl` 与 NSH 网络边界下完成，保留 `src/services/http.ts`，未读取 `.env`，未调用真实供应商接口，未产生任何费用。
- 官方参考文档、Pi 1.10.0 目录与离线出站均**不证明**账号权限或服务端实际推理强度；OpenCode Go 的真实推理强度生效仍为独立未验证项。
