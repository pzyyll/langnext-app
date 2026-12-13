# pi-ai 迁移返工验证记录

日期：2026-12-13。依据 `docs/plans/2026-12-13-pi-ai-rework-plan.md`；只记录脱敏摘要，不保存密钥、请求正文或私有样本。

## 提交与验收映射

| 提交 | 场景 | 应用入口 | 实际 Provider/API | 请求字段/次数 | 最终业务状态 | 测试命令与结果 |
| --- | --- | --- | --- | --- | --- | --- |
| `5698a600` | 默认推理策略 | `AiClient.generateText/streamText/generateTextFromImage`、Agent 工具轮次、AI 预设 | Chat/DeepSeek Chat、Responses、Anthropic Messages、Gemini GenerateContent、Gemini Interactions | 五路由矩阵均在最终请求体断言无 `reasoning_effort`/`reasoning`/`thinking`/`thinkingConfig` 等控制字段；普通 400 只发一次；无专用重试 | 模型按 Provider 默认策略完成；预设不再展示关闭思考开关；旧分类与字段已删除 | `client.test.ts` 46、`agent/model.test.ts` 14、`presets.test.tsx` 28、`translate.test.ts` 19、dictionary/detect/host 均通过；lint/check 通过 |
| `df7cd674` | 官方 Provider 与模型事实 | 同上、Models 发现/选择器、Agent 探针 | 官方 OpenAI Responses、DeepSeek Chat、Anthropic Messages、Google GenerateContent 工厂；未匹配走 Pi API 适配 | 四家官方根/模型/API 命中后委托官方 stream/streamSimple；官方与同名网关并发不串地址/凭据；未知输入能力只默认文本；官方事实填充分发现场 | 普通与 Agent 共用 `resolvePiModel` 事实；Agent 固定 128k/8192 已移除；模型级覆盖保留 | `pi-model.test.ts` 8、`client.test.ts` 47、`agent/model.test.ts` 14、`logic.test.ts` 9、`storage.test.ts` 6、`pi-fetch.test.ts` 8 通过 |
| `e7ced4e8` | 结果完整性 | 快速翻译 app、OCR recognize app、文档 Agent run/recovery、AiClient | Responses（SSE/单 JSON）、Chat、Anthropic、Gemini GenerateContent、Gemini Interactions | 仅正常 `stop` + 完整文本可成功；拒答、`length`、`max_tokens`、`MAX_TOKENS`、非完成 Interactions、未知终态均拒绝；已显示增量仅作进度 | 快速翻译不返回半截成功；OCR 返回 failed 而非 recognized；唯一正常完整响应仍成功 | `client.test.ts` 51、`pi-generation.test.ts` 1、`pi-api.test.ts` 3、`translate.test.ts` 19、`local-text-job.test.ts` 8、`agent/run.test.ts` 5、`agent/recovery.test.ts` 6、`recognize.test.ts` 30 通过 |
| `pending` | 最终发布 | `mise run verify`、Windows package | 本地 Pi/QuickJS | verify：1487 tests / 1473 passed / 0 failed / 14 skipped，verify-fast 与 build 通过；ZIP 53,680,410 B、安装器 37,713,778 B | Windows 包构建成功；macOS 与真实应用入口未验证 | `mise run verify` 通过；`mise run package -- --target windows` 通过 |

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
- 本次返工要求的是应用实际入口；尝试用本地代理把 opencode-go 接入快速翻译测试入口，但 NSH 无头测试网络沙箱拒绝未列出的真实请求（`Network request failed`），因此未完成应用实际入口的真实供应商验证。该临时测试和代理已删除，未计入通过。
- 真实供应商费用、样本和平台授权未扩展；macOS 打包未执行。
- 不能把独立 Node SDK 演示或离线 mock 记为实机通过。