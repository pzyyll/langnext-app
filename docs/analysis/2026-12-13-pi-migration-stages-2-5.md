# pi-ai 迁移阶段 2–5 实施记录

日期：2026-12-13。分支 `dsh-eaf077c9-7c0e`，基线阶段 1 提交 `b84a1f49`。

## 已完成

- **阶段 2.1 Chat**（`97bf0a1c`）：`AiClient` 的 `openai-compatible` 生成、流式与图片请求统一走 `pi-generation` + `resolvePiModel`；注入标准/私密 `fetch`，保留单 JSON Chat 回包兼容；reasoning 回退与超时分类保持。
- **阶段 2.2 Agent**（`11587787`）：`createAgentModel()` 直接返回 Pi 的 `models`、`model` 与 `providerId`；`run.ts` 使用解析后的 provider id；删除 `AgentChatAssembler`、`agentChatBody` 和旧 Agent 协议文件。
- **阶段 3.1 Responses**（`71d96606`）：`resolvePiModel` 支持 `openai-responses`，AiClient 三种生成入口与 Agent 工具调用走 Pi；保留默认 Responses、显式 Chat、路径前缀与 reasoning-off 字段。
- **阶段 3.2 Messages**（`43ff6c59`）：支持 `anthropic-messages`；官方根保留 `2026-10-21` 版本头并省略温度，DeepSeek/自定义根保留 SDK 版本和温度；图片、思考块、取消与错误分类通过。
- **阶段 4.1 Gemini v1beta**（`888677cc`）：支持 `google-generative-ai`，根地址只保留一个 `/v1beta`，凭据走 `x-goog-api-key`；文本、图片、流式和 Agent 函数调用通过。
- **阶段 4.2 Gemini Interactions**（`98a38ed9`）：新增 `protocols/gemini/pi-api.ts` 自定义 Pi API，复用现有 Interactions 编解码，统一走应用 HTTP 边界；Agent 在联网前拒绝该无工具契约路由。
- **收口与兼容**（`bc34f677`）：AiClient 只剩一条 Pi 生成路径；协议声明 `capabilities` 供图片预检；Responses/Messages 的单 JSON 网关回包转换为 Pi SSE；字典、OCR、快捷翻译的请求断言更新为 Pi 形状。

## 验证证据

- `src/modules/ai/runtime/client.test.ts`：48 passed。
- `src/modules/ai/protocols/protocols.test.ts`：41 passed。
- `src/modules/ai/protocols/gemini/pi-api.test.ts`：2 passed。
- `src/modules/agent/model.test.ts`：12 passed（含 Chat、Responses、Anthropic、Gemini v1beta 工具调用与 Gemini Interactions 预检拒绝）。
- `src/modules/ai/runtime/pi-model.test.ts`、`pi-fetch.test.ts`、Agent 的 run/recovery/probe/session/sqlite/opencode 测试通过。
- `src/features/dictionary/dictionary.test.ts`：34 passed；`src/features/ocr/recognize.test.ts`：29 passed；`src/features/quick-translate/translate.test.ts`：17 passed；`private-translation.test.ts`：17 passed。
- 完整 `mise run test`：**1503 tests，1489 passed，0 failed，14 skipped**。quick-translate/popup 的失败根因是测试种子凭据键 `ch-1` 与 fixture 默认 channel id `ch-openai`/`ch-detect` 不一致，已由 `3e8cbd63` 修正；业务断言全部通过。
- `mise run verify-fast`：format、lint、type check 通过。

## 发布实测

- Windows 打包成功：`mise run package -- --target windows`。
- 便携 ZIP：`53,653,047` B（阶段 1 基线 `47,927,789` B，+5,725,258 B / +11.9%）。
- 安装器：`37,697,535` B（基线 `34,175,112` B，+3,522,423 B / +10.3%）。
- 构建产物：`Langnext-0.2.1-windows-x86_64.zip`、`langnext-windows-setup-0.2.1.exe`。

## 未完成/未验证

- 阶段 5.1：现有 `src/features/models/logic.test.ts` 已覆盖远程空列表/缺失标记、手动模型保留、模型级协议/名称/上限覆盖；`model-helpers` 已改按协议能力判断，未新增重复用例。
- 旧协议实现仍保留 `@deprecated` 的生成方法，仅用于协议级兼容测试；运行时已无旧生成分派。阶段 5.2 的完全删除与旧测试迁移尚未完成。
- 未执行 macOS 打包/对比；未做真实供应商请求：没有供应商、样本和费用上限授权，按计划记为未验证，未用模拟响应替代。
- 未运行包含完整 release build 的 `mise run verify`；已分别运行 `mise run verify-fast`、完整 `mise run test` 和 Windows package，证据见上。