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
