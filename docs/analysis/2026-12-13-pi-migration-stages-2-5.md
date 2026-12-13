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
- **删除旧生成实现**（`d9fd11c3`）：协议定义只保留目录发现与目标路由；移除 `generateText`/`streamText`/图片生成、消息转换和流解析器；协议测试从 41 个收敛到 12 个路由/目录用例，生成覆盖由 client、pi-api 和 agent 测试承担。

## 验证证据

- `src/modules/ai/runtime/client.test.ts`：48 passed。
- `src/modules/ai/protocols/protocols.test.ts`：41 passed。
- `src/modules/ai/protocols/gemini/pi-api.test.ts`：2 passed。
- `src/modules/agent/model.test.ts`：12 passed（含 Chat、Responses、Anthropic、Gemini v1beta 工具调用与 Gemini Interactions 预检拒绝）。
- `src/modules/ai/runtime/pi-model.test.ts`、`pi-fetch.test.ts`、Agent 的 run/recovery/probe/session/sqlite/opencode 测试通过。
- `src/features/dictionary/dictionary.test.ts`：34 passed；`src/features/ocr/recognize.test.ts`：29 passed；`src/features/quick-translate/translate.test.ts`：17 passed；`private-translation.test.ts`：17 passed。
- 完整 `mise run test`：**1474 tests，1460 passed，0 failed，14 skipped**（删除旧协议生成用例后）。quick-translate/popup 的种子凭据问题已由 `3e8cbd63` 修正，业务断言全部通过。
- `mise run verify-fast`：format、lint、type check 通过。

## 发布实测

- Windows 打包成功：`mise run package -- --target windows`。
- 便携 ZIP：`53,646,008` B（阶段 1 基线 `47,927,789` B，+5,718,219 B / +11.9%）。
- 安装器：`37,689,368` B（基线 `34,175,112` B，+3,514,256 B / +10.3%）。
- 构建产物：`Langnext-0.2.1-windows-x86_64.zip`、`langnext-windows-setup-0.2.1.exe`（清理旧生成实现后重新打包）。

## 未完成/未验证

- 阶段 5.1：`src/features/models/logic.test.ts` 覆盖远程空列表/缺失标记、手动模型保留、模型级协议/名称/上限覆盖；`model-helpers` 按协议能力判断。
- 已用主目录 `.env` 的 `OPENCODEGO_KEY` 对 `deepseek-v4.1-flash` 做真实 pi-ai `opencode-go` 直连验证：文本、取消、两轮工具调用均通过；详见 [opencode-go 真实请求验证](./2026-12-13-opencode-go-real-verification.md)。该验证走 pi-ai 内置 provider（自动发送 `x-opencode-session`），不是应用通用 OpenAI-compatible 通道。
- 未执行 macOS 打包/对比；其他供应商的真实请求仍需授权，按计划保留为未验证。
- 未运行包含完整 release build 的 `mise run verify`；已分别运行 `mise run verify-fast`、完整 `mise run test` 和 Windows package，证据见上。