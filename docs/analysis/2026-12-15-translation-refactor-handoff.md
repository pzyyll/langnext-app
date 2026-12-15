# 翻译执行层重构交接（2026-12-15）

日期：2026-12-15

计划：`docs/plans/2026-12-15-translation-01-module-plan.md` 到 `docs/plans/2026-12-15-translation-06-native-plan.md`

状态：六个阶段按顺序完成并分别本地提交；无下一阶段。

## 提交

| 阶段 | 提交 | 摘要 |
| --- | --- | --- |
| 1 共享执行器 | `6a3601a1` | `refactor(translation): extract shared preset executor` |
| 2 类型化结果 | `c2ea7f21` | `refactor(translation): return typed translation outcomes` |
| 3 任务生命周期 | `ef916bc8` | `refactor(translation): guard replaceable runs with a latest-task slot` |
| 4 资源归属 | `118bfbd1` | `fix(document-translation): own local document handles per job run` |
| 5 失败与恢复 | `544a94ec` | `fix(translation): keep failure causes across model fallback` |
| 6 原生边界 | 本文件所在文档提交 | 评估报告，无生产代码改动 |

## 阶段 1 — 共享执行器

- 新增 `src/modules/translation/types.ts`、`execute.ts`、`execute.test.ts`，保存设置适配器在 `src/features/presets/translate.ts`。
- 预设运行时类型移到 translation 模块，`src/features/presets/types.ts` 保留 re-export；`SavedModelRequestResolution` 移到 `src/modules/ai/runtime/client.ts`，`src/features/models/store.ts` 保留类型 re-export。
- 旧 `src/features/quick-translate/translate.ts` 已删除，调用方按计划表只改导入。`src/modules/translation` 不导入 features/app。
- 红：新公开入口缺失（UNRESOLVED_IMPORT）。绿：第二模型 key、解析语言对、所选模板、local modelId 的隔离用例 3/3。
- 验证：`mise run verify-fast`；定向 7 个套件；`mise run test` 全量。
- 下一阶段：Phase 2。

## 阶段 2 — 类型化结果

- `TranslateWithPresetResult` 改为 `success | cancelled | failed`；`TranslationError` 区分 `input`、`preset`、`credential`、`unavailable` 与 `provider` 的 `code`。
- 已中止 signal 或提供方取消返回 `{ status: "cancelled" }`；等待依赖抛错后若已取消仍返回 cancelled；取消永不归类为网络错误。
- 移除普通调用剥离 `failureKind` 的包装器，私有与普通请求共享同一类别与消息。所有消费方按 `status` 收窄；测试夹具同步。
- 新增 popup 取消查询（无错误、无历史写入）、取消反译（仅关闭反译）与图片提供方取消等用例。
- 验证：`mise run verify-fast` 通过；`git grep -n 'failureKind' -- src` 为空；全量 `mise run test`：`1612 tests: 1598 passed, 0 failed, 14 skipped`。
- 下一阶段：Phase 3。

## 阶段 3 — 任务生命周期

- 新增 `src/shared/latest-task.ts` 与 4 个测试：仅暴露 start/cancel；run 暴露 signal/isCurrent/finish；替换先装新控制器再中止旧控制器，取消先脱离当前控制器再通知监听器。
- 图片会话用任务槽替换 token/abort 字段；OCR、检测、翻译、合成 rejection 映射到既有阶段失败；旧 finally 不清新 running 标志。
- source-detection：已在进入检测、改动 key/缓存/当前请求之前检查调用者 signal；join 的 abort 监听器在 finally 移除；共享检测不因一个等待者离开而中止。
- 验证：`latest-task` 4/4、图片会话 16/16、source-detection 12/12、popup 基线；`mise run verify-fast` 通过；全量 `mise run test`：`1623 tests: 1609 passed, 0 failed, 14 skipped`。
- 下一阶段：Phase 4。

## 阶段 4 — 资源归属

- `local-text-job.ts` 使用 `createLatestTask`；start 在 prepare 前分配 run，迟到 ready 句柄按自身值释放。state 改为持有 run，remove 时先脱离 state 再调用 release 端口。
- 每个 await 后检查所有权；进度回调可同步取消时也复查；`release()` 为终态。检测拒绝映射为既有 `resolution` 失败（`resolutionFailure: "failed"`），取消后的拒绝返回 cancellation。
- 新增 7 个所有权测试；全量 `local-text-job` 后来合计 17 例。
- 验证：`mise run test-native -- --test local_document` 12 passed；`mise run test -- src/modules/ai/runtime/pi-fetch.test.ts src/features/quick-translate/popup.test.tsx` 通过（popup 109）；`mise run verify-fast`；全量 `mise run test`：`1630 tests: 1616 passed, 0 failed, 14 skipped`。
- 下一阶段：Phase 5。

## 阶段 5 — 失败与恢复

- `execute.ts` 的 AI 模型链改用 `src/framework/integrations/chain.ts` 的 `runChain`；每步一个 typed failure：`unavailable` 跳过、可回退 provider 失败继续、终止类别停止、取消立即返回、完成返回 done。
- 分类的可回退范围保持 timeout/network/rate_limited/server；`invalid_response`、`invalid_request`、`auth` 停止；未分类传输拒绝得到既有本地化网络消息且不再尝试下一模型。
- 混合失败保留最后一次真实请求失败原因；全 unavailable 用第一个 reason；耗尽可回退链保留本地化 summary，终止 provider 错误保留 direct message；空模型列表仍是 preflight 失败。
- 本地文档测试用真实 `createPresetTranslator` 覆盖 A-timeout + B-unavailable：`retryable`、`retryMayCharge`、无隐式第二请求、显式 retry 后同 session 与每 part 一份完成译文。本地 job 的分类逻辑无需改动。
- 验证：chain 14、client、session、recovery、private-translation、translate 等套件通过；`mise run verify-fast`；全量 `mise run test`：`1634 tests: 1620 passed, 0 failed, 14 skipped`。
- 下一阶段：Phase 6。

## 阶段 6 — 原生边界

- 修订 `544a94ec`，Windows 11 专业版：`local_document` 原生 12 passed；agent real native parser 1 passed；image session 16 passed；`paddle_ocr` 1 passed / `paddle_ocr_real` ignored（`LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR` 未配置，未下载模型）。
- 结论：**Keep the current boundary; no demonstrated reason to move work.** 没有可复现慢操作或资源问题；本阶段没有性能测量。
- 没有生产代码改动。完整报告见 `docs/analysis/2026-12-15-translation-native-boundary.md`。

## 跳过、限制与记录

- 全量 `mise run test` 的 14 skipped 在改动前基线与每个阶段都一致，未新增跳过。
- Phase 1 首次全量 `mise run test` 出现过 1 个未知 flaky（输出被截断，测试名未取到）；紧接着重跑 `nsh test .` 为 `1588 passed, 0 failed, 14 skipped`，之后各阶段全量均为 0 failed。按无关失败单独记录。
- `local_document` 端口测试不能证明原生物理中断；只能证明 TS 侧不发布旧结果且每句柄只释放一次。
- 未运行真实 PP-OCRv6 Small 推理；未做性能测量（无报告的慢操作）。

## 最终状态

- 分支 main；5 个代码提交 + 文档提交；未 push。
- 最终检查：`mise run verify-fast` 通过；全量 `mise run test` 1634 tests / 1620 passed / 0 failed / 14 skipped；工作树干净。
- 下一阶段：无。
