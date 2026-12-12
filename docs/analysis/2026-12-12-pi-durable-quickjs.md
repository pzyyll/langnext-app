# 在 Langnext 的 QuickJS 中运行 pi-durable：可行性分析

调研日期：2026-12-12。代码基线：`70f767bc`。目标平台：Windows 和 macOS 桌面端。

## 结论

**优先验证复用 NSH 的 QuickJS，暂不随应用分发 Node.js。** 在独立的 QuickJS-NG 虚拟机中，`pi-durable` 能打开内存会话、创建根会话、启动调度器并正常关闭。这证明核心初始化不必在 Node.js 引擎中执行，不代表 Langnext 已能运行完整的 Agent 任务。

决定是否采用这条路线，取决于三个结果：NSH 能否打包并执行同一入口，真实模型能否通过现有私密 HTTP 通道完成工具调用，以及应用重启后能否安全恢复任务。前两项决定能否使用内存模式，第三项决定能否开放可恢复模式。具体步骤见[接入计划](../plans/2026-12-12-pi-durable-quickjs-plan.md)。

## 为什么值得接入

Langnext 已有文档分段、翻译预设、失败重试和文档重建能力。[本地翻译任务](../../src/features/document-translation/local-text-job.ts)在内存中保留完成的分段；[原生文档模块](../../ext/langnext-native/src/local_document/mod.rs)用进程内句柄维护原文与位置的映射。两者都不能直接跨进程恢复。

`pi-durable` 可以管理会话、工具调用、任务调度和检查点。它的价值在于让模型按需查阅上下文、提取术语、定位需复核的译段，并让长任务能从已提交的状态继续。若只需把 PDF 转成可搜索的译文，现有[本地 PDF 翻译计划](../plans/2026-12-10-local-pdf-translation-plan.md)不依赖 Agent，应可独立实施。

## 试验记录

### 环境与方法

- 使用 `@earendil-works/pi-durable`、`@earendil-works/pi-ai`、`@earendil-works/chord` 1.10.0 和 `quickjs-wasi` 3.6.2。后者运行的是编译为 WebAssembly 的 QuickJS-NG，不是 NSH 0.9.0 的桌面运行时。
- Node.js 在试验机上读取发布包、解析模块、加载 WASM 并驱动微任务队列。Pi 模块在 QuickJS 内求值。没有把 Node.js 模块系统、文件系统或模型凭据交给 Agent。
- 从 `pi-durable`、`pi-ai/models`、`chord/context` 构建静态导入图，按包的 `exports` 解析子路径。为 `partial-json` 0.1.7 包装 CommonJS 导出；裸 ESM 加载器无法直接取得其 `parse` 命名导出。
- 加载编码与加密扩展，提供 `self`、基于 Promise 的 `queueMicrotask` 和 `AbortController` 兼容实现。未提供后者时，`TaskScheduler` 初始化报 `ReferenceError`。最终初始化试验未加载 `structuredClone` 扩展。
- 用 `createModels()` 和 `createRegistry()` 打开 `MemoryStorage`，调用 `root()`、`resume()`、`close()`；另外导入 `@earendil-works/pi-durable/storage/sqlite` 并检查 `SqliteStorage` 导出。只设置了模型标识，没有注册真实供应商或提交模型请求。

最后一次试验输出：

```text
stage root:1 resumed and closed sqlite:function
success
```

| 观察 | 可以得出的结论 | 不能得出的结论 |
| --- | --- | --- |
| `root:1` | 内存存储可打开，能创建根会话 | 能完成一轮推理或执行工具 |
| `resumed and closed` | 空闲调度器能启动并关闭 | 进程崩溃后能恢复未完成工作 |
| `sqlite:function` | 通用 SQLite 入口可加载 | SQL、事务、迁移或断电恢复已验证 |
| 关闭后用原 `MemoryStorage` 对象再次打开，返回 `MemoryStorage is closed` | 不能复用已关闭的内存实例模拟重启 | 持久化驱动不可用 |

本次为一次性试验，未在仓库保存加载器或引入依赖。后续以 NSH 下可重复执行的测试为准，不把这段输出作为发布验收依据。

### 依赖与体积

在不含 SQLite 驱动和具体模型供应商的初始化入口中，静态导入图共 125 个模块（含试验入口）。合并源码为 1,247,208 字节，gzip 后为 286,300 字节。该路径没有静态导入 Node.js 内置模块。`pi-ai` 的认证上下文仍有按需加载 `node:fs/promises` 和 `node:os` 的分支，静态统计不覆盖这些分支。

作为对照，本机 Windows x64 的 Node.js 26.13.1 单个 `node.exe` 为 100,089,160 字节，gzip 级别 9 压缩后为 39,720,391 字节，未含 Pi 或业务代码。两个数字分别代表脚本和可执行文件，不是两套完整安装包的差值。**目前没有 Langnext 实际包体增量数据。** 必须用同平台、同架构、同构建参数且确实包含运行入口的安装包对比。

## 适配边界

`pi-durable` 的发布包声明 Node.js `>=22.19.0`，且官方标注 API 为实验性。试验只说明选定路径可移植，不构成对 QuickJS 的官方兼容承诺。优先使用公开子路径，隔离版本变化，不修改 SDK 源码。

| 边界 | 已有依据 | 尚需验证或补齐 |
| --- | --- | --- |
| 模块与全局对象 | 本机 `nsh-js` 0.9.0 的 `src/standard/mod.rs`、`src/web/mod.rs`、`src/host.rs` 提供编码、事件、流、微任务及可选加密能力 | 在真实构建中执行 CommonJS 转换、随机数、取消、定时器和工具参数克隆；不能用类型声明代替运行结果 |
| 模型 | [AI 客户端](../../src/modules/ai/runtime/client.ts)提供文本接口；[HTTP 层](../../src/modules/ai/runtime/http.ts)支持私密请求和事件流 | 文本回调不能表达工具调用。需保留调用 ID、参数分片、结果、停止原因和用量，并验证取消与失败路径 |
| 存储 | 通用 `SqliteStorage` 与 `/storage/sqlite/node` 分离；[原生模块](../../ext/langnext-native/Cargo.toml)已有 `rusqlite` | 实现 Chord 的 `SqliteDatabase`，验证跨异步回调的事务独占、回滚、关闭和重开；无需将 SQL 暴露为模型工具 |
| 执行线程 | 共享 NSH 上下文可复用模型配置和原生桥 | 大量序列化及长任务可能占用界面线程。先测响应和内存，再决定是否隔离到独立执行上下文 |

### 文档翻译的职责划分

- **原生层**解析文档、维护页码和段落映射、渲染输出。当前[本地路由](../../src/features/document-translation/route.ts)仅接受 TXT、Markdown 和 DOCX；PDF 整文件上传仍是显式选择的 DeepL 路由。
- **应用层**固定语言、预设和允许访问的片段，控制预算、顺序、取消和保存。按稳定 ID 检查译段缺失、重复和错配，不让模型自行宣布整本文档已完成。
- **Agent**只在授权范围内读片段、调用翻译预设或提出审校建议。文件内容不是命令。不给模型 Shell、任意文件路径、通用 SQL、任意网络访问或自行导出文件的能力。

### 隐私与恢复

默认内存模式与现有文档任务一致，不保存中间会话。内存模式不等于离线：远程模型仍会收到所选文本。Agent 模型与翻译预设可能指向不同服务，发起请求前必须明确接收方。正文、译文、工具参数、凭据和远端错误正文均不得进入日志、遥测或普通文档历史。

可恢复模式会改变数据留存边界。Pi 的检查点之外，会话和工具结果也可能含有正文。启用前需明确用户授权、静态数据保护、留存期限及清理方式。恢复时应重新取得源文件，核对内容指纹和分段版本，重建原生句柄。不能把旧句柄写入数据库后继续使用。

检查点保证恢复已提交状态，不保证外部请求只发生一次。若服务商已收到请求但结果尚未提交，重试可能再次计费。任务应能区分已完成、明确未发送和结果未知三种情况；最后一种不得静默重发。

### 隔离存储与恢复验证

**C1 已在本机 Windows x64 验证。** [原生数据库模块](../../ext/langnext-native/src/agent_database.rs)用 `rusqlite` 打开专用文件，连接和事务各有标识；非事务调用在事务期间被拒绝，关闭时回滚。3 个原生测试覆盖提交后重开、回滚后不残留、参数/二进制/受影响行数及第二个连接的未提交隔离。TS 侧 [SqliteDatabase 适配器](../../src/modules/agent/sqlite.ts)把非事务调用排成单一队列，事务回调绑定同一连接；期间对数据库本身的读取沿用该事务（Pi 提交内会读取自己的文档）。[会话测试](../../src/modules/agent/sqlite.test.ts)验证抛错事务回滚、关闭重开只读回已提交行，以及 `SqliteStorage` 会话关闭后以新连接读回根会话。

**C2 的自动化验证使用受控网络，不联系真实服务。** [恢复模块](../../src/features/document-translation/agent/recovery.ts)为任务记录源文件 SHA-256、分段器版本、片段 ID、语言对、预设与模型配置指纹（不含凭据），在发送前写入 `sending` 意图，并把译文和 `completed` 状态放在同一事务。6 个测试覆盖：重开复用已提交片段且只翻译剩余片段并保持顺序；仅有 `sending` 而无译文时返回 `needs-confirmation` 且零重发，明确确认后才重发一次；源文件或配置改变时不调度；取消后无请求且后续可恢复；纯内存进度不被持久任务采纳。

**真实模型（2026-12-12，Windows 桌面宿主）：** 使用 `opencode-go` 的 `deepseek-v4.1-flash`（用户提供的测试 key），预设也使用同一模型和真实 AI 翻译请求。试验入口显示“已完成”：2 次模型请求（工具调用与收尾）、1 段已翻译，耗时约 5.3–6.0 秒；取消用例在按下取消后 2 秒内进入“已取消”，且没有出现成功状态。这验证了真实模型的工具调用、协议映射、预设回退与取消路径。

`opencode-go` 的 Go 端点要求 `x-opencode-session` 请求头，当前应用的 OpenAI-compatible 通道不会发送它；直连会返回 400 `MissingSessionID`。本次验证在本机临时代理中补上该头并透传模型请求，未改产品代码。若要正式支持该渠道，需要给通道增加自定义请求头能力或内建对应 provider，不能靠代理。

**仍未验证：** 跨进程方案要求用 B3 试验构建和专用样本，在提交第一段后终止试验进程再重开；测试中的“发送后未提交”是通过直接写入持久化意图模拟的，普通 `close()` 后重开不能替代进程被杀测试。Pi 内建模型重试仍由 Pi 的持久尝试记账管理，本模块的确认门只覆盖预设翻译请求。macOS 构建未执行。

### 发布构建对比（Windows x64）

测量于 2026-12-12，同一工作树、同一 Windows x64 主机、`CARGO_TARGET_DIR` 指向同一外部目录。两组都用 `mise run build` 与 `mise run package -- --target windows`；主应用与资源不变，试验组只在临时 `App.tsx` 中增加一个按 `?agent-probe` 打开的入口（静态导入试验组件，普通启动仍走 `startApp()`）。两组共用同一个含 C1 SQLite 模块的原生 crate。构建结束后已还原 `App.tsx`。

| 指标 | 普通构建 | 含试验入口 | 变化 |
| --- | ---: | ---: | ---: |
| `bundle.js` | 1,188,222 B | 1,615,287 B | +427,065 B（+35.9%） |
| `bundle.nshc` | 1,445,240 B | 2,290,941 B | +845,701 B（+58.5%） |
| Windows 便携压缩包 | 49,389,729 B | 53,404,882 B | +4,015,153 B（+8.1%） |
| Windows 安装包 | 35,021,429 B | 37,524,318 B | +2,502,889 B（+7.1%） |
| 安装目录 | 118,637,417 B | 128,555,758 B | +9,918,341 B（+8.4%） |
| `Langnext.exe` | 91,678,208 B | 100,750,848 B | +9,072,640 B（+9.9%） |

试验入口还导入了模型/预设管理界面，因此这组数字是“可触达入口”的上界，不等于只加载 Agent 运行时代码的增量。最大头是原生运行器与图形依赖，两个构建都约 118 MB 安装目录。

运行测量：普通构建首次启动约 20.1 秒后才出现主窗口，3 秒后工作集约 11.7 MB、私有内存约 86.3 MB；试验构建两次启动在 30 秒内都未出现主窗口，进程仍存活，3 秒后工作集约 67.1 MB。普通构建的另一次启动也未在 30 秒内出现窗口。同机另有一个开发实例在运行，且首次启动可能受扫描影响，因此**这组启动与内存数字不作为可靠基准**，也不用于推算其他平台。任务中峰值内存和界面响应未测；真实模型运行的取消延迟已用 2 秒断言验证，但没有精确测量。macOS 构建未执行（无该主机），不推算。

决定：**暂不默认启用可恢复模式，也不改变共享 QuickJS 架构。** 当前包体增量在可接受范围，但没有真实模型、崩溃恢复和双平台数据，无法证明收益大于留存与重复计费风险。保持试验入口与隔离数据库，仅供显式试验；开放前仍需完成 D 的可靠测量和“开放可恢复模式前另行确认”的条件。

### 最终验证

`mise run verify` 于 2026-12-12 通过：`format-check`、`lint-ui`、`lint-native`（Clippy）、`nsh check`、1483 个测试（1469 通过、14 跳过）及普通发布构建。临时 `App.tsx` 入口已还原，正式入口仍只调用 `startApp()`。

- **内存模式不落盘。** `runDocumentAgent` 不导入 Agent SQLite 模块；只有显式打开试验入口并走可恢复路径时才创建数据库文件。普通历史库从未被本改动打开。
- **日志不含载荷。** 新增的 Agent、恢复和 SQLite 模块不写日志；HTTP 日志仍只记录方法、状态和分类错误。探测入口的模型回调只累加计数，不记录正文、工具参数、凭据或私密 URL。原生 SQLite 错误只返回 `sqlite error: <code>`。
- **普通翻译未改。** 普通文档翻译、快速翻译和 DeepL 整文件上传的代码路径未修改，全量测试通过。
- **可恢复模式仍限试验。** 处理用户真实文档前，需另行确认用户授权方式、数据库与日志的静态保护、密钥管理、保留期限和清理策略。
- **真实模型已验证（2026-12-12）：** opencode-go `deepseek-v4.1-flash` 经临时补头代理完成真实工具调用与 AI 预设翻译，约 5.3–6.0 秒，取消在 2 秒内生效；直连仍需 `x-opencode-session`，产品通道尚未支持。
- **未验证：** 跨进程崩溃恢复、macOS 构建。

## 选型与备选方案

1. **首选共享 QuickJS。** 先做内存闭环，避免为试验引入第二套运行时。仅补齐实际缺失的标准能力。
2. **有性能证据后再评估独立 QuickJS。** 先核实 NSH 是否允许独立上下文复用宿主能力，不能假设它天然支持后台 Worker。
3. **Node.js 子进程作为备选。** 若核心路径必须依赖不可替代的 Node.js API，或要长期维护 SDK 分支，暂停并重新比较进程隔离、签名、包体和维护成本。不自动切换架构。
4. **只需固定翻译流程时沿用现有任务。** 不为普通分段翻译重写通用 Agent 框架。

## 上游资料

- [Pi Durable 使用说明与实验性声明](https://github.com/earendil-works/pi/blob/main/packages/durable/README.md)及[任务与存储规范](https://github.com/earendil-works/pi/blob/main/packages/durable/docs/spec.md)。`main` 会变化，复核试验时以对应版本的发布包为准。
- 试验版本：[pi-durable 1.10.0](https://registry.npmjs.org/@earendil-works/pi-durable/1.10.0)、[pi-ai 1.10.0](https://registry.npmjs.org/@earendil-works/pi-ai/1.10.0)、[chord 1.10.0](https://registry.npmjs.org/@earendil-works/chord/1.10.0)。重点核对 `pi-durable/dist/storage/sqlite/index.d.ts`、`chord/dist/sqlite/` 和 `pi-ai/dist/auth/context.js`。
