# 翻译原生边界评估

日期：2026-12-15

修订：`544a94ecdd8cbf93e3d50d6653d1593fc176b511`

平台：Windows 11 专业版（Windows NT 10.0.26300.0），Node v26.13.1

计划：`docs/plans/2026-12-15-translation-06-native-plan.md`

## 结论

保留当前 TS/Rust 边界。没有可复现的慢操作、资源问题或缺失平台能力足以证明需要把更多工作移进 Rust。

> Keep the current boundary; no demonstrated reason to move work.

本阶段只做正确性验证，没有做性能测量；不能据此声称应用达到某个未测量的性能目标。本阶段没有改动生产代码、依赖、存储、打包或发布配置。

## 覆盖与结果

| 边界 | 验证命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| 本地文档桥（TXT/Markdown/DOCX、无效段集、过期句柄） | `mise run test-native -- --test local_document` | 12 passed / 0 failed | TXT UTF-16 LE/BE、BOM/软换行/末尾换行、Markdown 受保护语法、DOCX 包往返与 UTF-16、无效译文集合与释放后 `stale` 句柄均覆盖。 |
| 文档智能体真实原生解析 | `mise run test -- src/features/document-translation/agent/run.test.ts --filter "real native parser"` | 1 passed / 0 failed | 经 NSH 桥返回两段，顺序与源一致。 |
| OCR 与合成编排 | `mise run test -- src/features/image-translation/session.test.ts` | 16 passed / 0 failed | 成功时合成一次；取消、替换、提供方取消均不合成。只覆盖编排，不证明图片质量或真实推理。 |
| 其余 Paddle OCR 原生（非真实模型） | `mise run test-native -- --test paddle_ocr` | 1 passed / 1 ignored | `paddle_ocr_install_manifest_and_staged_lifecycle` 通过。 |
| 真实 PP-OCRv6 Small 推理 | `paddle_ocr_real`（`--ignored`） | 未运行 | 环境变量 `LANGNEXT_PADDLE_OCR_TEST_MODEL_DIR` 为空，没有已配置的 PP-OCRv6 Small 资产；按计划不下载模型，也不以 mock 代替。 |

`local_document` 的原生测试还明确验证了：`LocalDocumentNative::release` 对未知句柄是幂等的（可重复释放），释放后 `render` 返回 `stale` 且无字节；这不免除 TypeScript 侧每句柄只释放一次的职责。

## 测量

没有测量，原因是本阶段没有收到可复现的慢操作、资源占用或缺失平台能力的报告。没有新增遥测、常驻 profiler 或新桥接 API。现有结果只回答正确性：

- 没有端到端耗时、冷启动、重复运行中位数/范围、内存或 UI 卡顿数据。
- 没有真实 PP-OCRv6 Small 推理；`paddle_ocr_real` 位被忽略，因为测试资产未配置。
- 测试通过不能证明 native 计算在客户端取消后停止；取消只保证 TS 侧不再发布旧结果。

若以后出现可复现的慢操作，必须先记录操作、公开夹具、输入规模、OS、硬件、修订与构建模式，在同一负载下分别观察准备、原生调用、模型 I/O、渲染与历史写入，并区分冷启动和重复运行；在此之前不提出 Rust 迁移。

## 下一步

无代码变更。未来迁移需要单独批准、在公开边界复现问题、先冻结输出与取消行为，再比较同负载前后结果。
