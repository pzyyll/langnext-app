# 在 NSH QuickJS 中接入 pi-durable 的实施计划

**目标：** 不随 Langnext 分发 Node.js，用真实 NSH 运行时完成一次受控的文档翻译工具调用，再独立验证跨进程恢复是否可行。

**依据：** [QuickJS 可行性分析](../analysis/2026-12-12-pi-durable-quickjs.md)、[本地文档翻译计划](2026-12-10-local-document-translation-plan.md)、[本地 PDF 翻译计划](2026-12-10-local-pdf-translation-plan.md)。基线为 `70f767bc`。以下任务均未实施。

**假设：** 首轮只验证桌面端、一个支持工具调用的 `openai-compatible` 模型、一份用户明确选定的短 TXT 和一个已有翻译预设。默认不落盘。真实联网试验须先确认模型、接收方、公开样本与费用上限。持久化试验只用非敏感测试数据。

**架构：** 由应用创建和关闭任务，Pi 负责模型轮次和工具调用。模型适配器通过现有私密 HTTP 通道请求模型，工具按片段 ID 调用现有翻译预设。Rust 保留文档句柄与文件操作；可恢复模式另接独立 SQLite 数据库。

**技术栈：** NSH 0.9.0、QuickJS、TypeScript、Rust、`rusqlite`。Pi 三个包的试验基线为 1.10.0；实施时复核稳定版、公开导出和许可。若版本或契约与基线不符，先确认选用版本，不静默升级。

---

## 范围与决策点

| 阶段 | 通过条件 | 不通过时 |
| --- | --- | --- |
| A：宿主兼容 | NSH 测试与桌面构建均执行到真实 Harness | 定位首个不兼容模块；不引入整套 Node.js 模拟层 |
| B：内存闭环 | 真实模型发起工具调用，收到工具结果并结束；取消和日志检查通过 | 保持普通翻译不变，不进入持久化开发 |
| C：可恢复任务 | 两次独立进程运行之间可恢复已提交状态，结果未知的请求不自动重发 | 只保留内存方案，不宣传断点续译 |
| D：发布评估 | Windows 和 macOS 各有实测包体、启动与交互数据，无隐私回归 | 记录阻塞项，不默认开启，不自动切换到 Node.js |

首轮不做通用聊天界面、后台常驻服务、第三方插件、任意代码执行、OCR、PDF 排版或全供应商支持。不改变现有 `local` 与 `deepl` 路由，不把普通文档自动发给第二个模型。

## 文件与测试边界

下表中的 `src/modules/agent/` 和 `src/features/document-translation/agent/` 为拟新增目录。接口名是 Langnext 侧的设计，不是对 Pi 已有 API 的声明。

| 公开边界 | 新增实现与测试 | 复用或修改 |
| --- | --- | --- |
| `openAgentSession()`：会话生命周期 | `src/modules/agent/session.ts`、`session.test.ts` | 修改 `package.json`、`pnpm-lock.yaml`；按 `.mise/tasks/setup` 使用 pnpm |
| `createAgentModel()`：模型事件与请求隐私 | `src/modules/agent/model.ts`、`model.test.ts`；`src/modules/ai/protocols/openai-chat/agent.ts` | 复用 `src/modules/ai/runtime/{client,http}.ts`、`src/modules/ai/contracts/protocol.ts` 和 `src/services/http.ts` |
| `runDocumentAgent()`：工具授权、译文和取消 | `src/features/document-translation/agent/run.ts`、`run.test.ts` | 复用 `src/features/document-translation/{platform,local-text-job}.ts`、`src/features/quick-translate/translate.ts`、`ext/langnext-native/src/local_document/mod.rs` |
| 桌面验证入口：真实模型与原生工具 | `src/features/document-translation/agent/__tests__/probe-app.tsx`、`probe.test.ts` | 试验构建临时接入 `App.tsx`；复用 `src/app/ai-setup.ts`、`src/features/models/store.ts`、`src/features/presets/store.ts`；文案加入 `locales/en.yml` 和 `locales/zh-CN.yml` |
| `openAgentDatabase()`：隔离、事务与重开 | `ext/langnext-native/src/agent_database.rs`、`ext/langnext-native/tests/agent_database.rs`、`src/modules/agent/sqlite.ts`、`sqlite.test.ts` | 修改 `ext/langnext-native/src/lib.rs` 注册原生模块；复用现有 `rusqlite` |
| `resumeDocumentAgent()`：任务恢复与重复计费保护 | `src/features/document-translation/agent/recovery.ts`、`recovery.test.ts` | 扩展前述 `session.ts`、`run.ts` 和桌面验证入口 |

## 实施步骤

先确认上述测试边界。每次只选一个行为，先写失败测试，再实现使其通过的最小改动。每步列出的命令在实现前后各运行一次，确认失败原因符合预期且实际执行了目标用例。测试仅在 HTTP 边界注入响应，不替换 Harness、调度器、翻译分发器或 SQLite。每个通过验证的阶段独立本地提交。

### A1. 在 NSH 中打开和关闭内存会话

**边界：** `openAgentSession()`。文件：`src/modules/agent/session.ts`、`src/modules/agent/session.test.ts`、`package.json`、`pnpm-lock.yaml`。

- [ ] **先失败：** 在 NSH 里打开会话、创建根会话、启动调度器并关闭，再用新存储打开第二个独立会话。初始失败应为入口不存在或模块不能解析，不能用 Node 测试通过替代。
- [ ] **再通过：** 精确锁定已确认的 `@earendil-works/pi-durable`、`@earendil-works/pi-ai`、`@earendil-works/chord` 版本。只引入核心、`pi-ai/models` 和 `chord/context` 等必要入口。会话持有自己的 `MemoryStorage`，失败或取消也要关闭；不复用关闭后的存储。
- [ ] 逐项执行实际路径：取消信号、定时唤醒、随机 ID 和工具参数复制。先验证 NSH 对 `partial-json` 的打包结果；仅在复现缺失能力后增加局部适配并补对应测试。禁止用固定随机数、空实现或吞掉模块加载错误来通过测试。
- [ ] **验证：** `mise run test-file -- src/modules/agent/session.test.ts`。预期两次会话均能正常关闭，无悬挂定时器。用 `mise run setup` 验证锁文件安装。此时尚不能宣称发布包已包含 Agent，桌面构建见 B3。

### B1. 接通一个支持工具的模型协议

**边界：** `createAgentModel()`。文件：`src/modules/agent/model.ts`、`src/modules/agent/model.test.ts`、`src/modules/ai/protocols/openai-chat/agent.ts`。

- [ ] **先失败：** 按 `src/modules/ai/runtime/client.test.ts` 的 HTTP 注入方式，传入一条跨多个 SSE 事件的工具调用。应收到一个完整的调用 ID、工具名和参数，而不是空文本。现有 `onText` 只有累计文本，不能满足此契约。
- [ ] **再通过：** 按已锁定的 `pi-ai` 公开类型注册应用模型。复用 `aiClient.resolveRequestTarget()` 解析目标，由 `createJsonHttpClient({ privatePayloads: true, logLabel: "POST /chat/completions" })` 的 `postEventStream()` 发送请求。沿用现有重定向限制和取消信号。凭据在发送前读取，不进入模型描述、会话或检查点。
- [ ] 将工具定义、调用、对应结果和文本映射到两端协议。按调用索引聚合参数，保留 ID，结束后才解析。逐例覆盖参数残缺、工具结果回传、普通文本结束、用量、取消、超时和远端错误。拒绝不支持的协议，不静默改用其他模型。
- [ ] 用不同标记检查日志：请求正文、响应片段、端点中的私密信息、凭据、参数和错误正文均不得出现。按 `src/features/document-translation/private-translation.test.ts` 的模式同时检查实际出站请求与日志，避免把未发送误判成脱敏成功。
- [ ] **验证：** `mise run test-file -- src/modules/agent/model.test.ts`。预期分片只产生一次工具调用，下一轮按原 ID 回传结果，取消后无新请求。回归：`mise run test-file -- src/modules/ai`。

### B2. 用一个真实文档片段完成工具闭环

**边界：** `runDocumentAgent()`。文件：`src/features/document-translation/agent/run.ts`、`src/features/document-translation/agent/run.test.ts`。

- [ ] **先失败：** 用真实 `LocalDocumentNative.prepare()` 解析含两个可区分段落的短 TXT，只授权第一段。HTTP 测试响应要求执行 `translate_segment`。期望仅第一段进入翻译预设，第二轮模型请求包含同一调用 ID 对应的工具结果。没有工具时测试应失败。
- [ ] **再通过：** 应用固定文档、授权片段 ID、语言对、模型、预设和调用预算。工具只接受片段 ID，从当前任务取原文，调用 `translateWithPreset()` 并传递 `signal` 和 `privacy: "document"`。不接受模型提供的路径、URL、凭据、替代文本或预设。工具结果与最终译文按 ID 关联，模型的自由文本不能覆盖已提交译文。
- [ ] 原型只允许一次有效片段翻译和前后两轮 Agent 请求。拒绝越权 ID、未知工具和额外调用；重复请求不得再次计费。首轮样本不触发预设回退。取消或失败后不再调度，释放原生句柄并关闭会话。若 SDK 有自动重试，验证实际发送次数而非仅统计逻辑轮次。
- [ ] **验证：** `mise run test-file -- src/features/document-translation/agent/run.test.ts`。预期成功场景完成一次翻译，越权场景不发送翻译请求，取消场景无后续轮次。回归：`mise run test-file -- src/features/document-translation/private-translation.test.ts`。

### B3. 在桌面构建中验证真实模型

**边界：** 用户主动发起的试验任务。文件：`src/features/document-translation/agent/__tests__/probe-app.tsx`、`src/features/document-translation/agent/probe.test.ts`、`locales/en.yml`、`locales/zh-CN.yml`；仅试验构建临时修改 `App.tsx`。

- [ ] **先失败：** 参考 `src/modules/ai/runtime/__tests__/redirect-app.tsx` 和对应的 `open()` 测试。打开入口时不得联网；确认后才允许执行 B2，取消后不得出现成功结果。缺失入口或未完成状态转换时测试失败。
- [ ] **再通过：** 在独立试验入口初始化已有模型和预设，显示两处接收方、授权片段范围及开始、取消操作。只展示任务状态、调用次数和耗时，不展示密钥。所有文案用 `t()`。入口无自动执行、隐藏开关或硬编码凭据，不接管正式文档页面。
- [ ] **自动验证：** `mise run test-file -- src/features/document-translation/agent/probe.test.ts`。自动测试使用受控的网络边界，不联系真实服务。
- [ ] **实机验证：** 在隔离的试验工作区让 `App.tsx` 显式加载试验入口，执行 `mise run build`，从 `.nsh/out/` 运行产物。取得联网与费用授权后，选择公开 TXT 样本、已配置的工具模型和预设。核对模型主动调用工具、预设返回译文、模型收到结果后结束；另测中途取消。只记录状态、次数、用量和耗时。未获授权或只有模拟响应时，标为未验证。
- [ ] 保留试验入口供 C、D 使用，不提交对正式 `App.tsx` 的临时替换。若真实服务不能按目标协议调用工具，先区分模型能力、协议映射和宿主错误，不进入 C。

### C1. 接入隔离的 SQLite 存储

**边界：** `openAgentDatabase()`。文件：`ext/langnext-native/src/{agent_database,lib}.rs`、`ext/langnext-native/tests/agent_database.rs`、`src/modules/agent/sqlite.ts`、`src/modules/agent/sqlite.test.ts`。

- [ ] **先失败：** 在独立临时数据库中提交第一条记录，第二次事务写入后主动抛错。关闭并重开后只能读到第一条。缺失驱动或未实现回滚时失败。
- [ ] **再通过：** 用 `rusqlite` 在专用目录打开独立数据库，不复用普通历史库。不让模型选择数据库路径或执行 SQL。按 Chord 的 `SqliteDatabase` 实现 `exec`、`run`、`runCounted`、`get`、`all`、`transaction`、`close`。只接通通用 `@earendil-works/pi-durable/storage/sqlite`，不用 `/node`。
- [ ] 原生层用连接和事务标识限定调用范围，事务回调期间排队处理非事务请求，异常或关闭时回滚。用真实驱动验证参数绑定、二进制值、受影响行数与并发隔离。再用 Pi 的公开迁移入口和 `SqliteStorage` 创建会话，关闭后以新连接重开，读回相同的已提交状态。
- [ ] **验证：** `mise run test-native -- agent_database`（测试名带 `agent_database`，确认运行数大于零）；`mise run test-file -- src/modules/agent/sqlite.test.ts`。预期回滚不留残写，重开后会话可读，普通历史库无变化。

### C2. 验证重启恢复与重复计费保护

**边界：** `resumeDocumentAgent()`。文件：`src/features/document-translation/agent/{recovery,recovery.test,run}.ts`、`src/modules/agent/session.ts`、`src/features/document-translation/agent/__tests__/probe-app.tsx`。

- [ ] **先失败：** 两个片段分别执行 B2 的受限任务。第一段提交后关闭，第二次用新连接和新原生句柄打开。断言只处理第二段，最终按原顺序返回两段结果。仅有内存状态时应丢失进度。
- [ ] **再通过：** 记录源文件内容指纹、分段算法版本、片段 ID、语言对、预设与模型配置指纹、已提交译文和请求状态。配置指纹不得含密钥。重新选择源文件并解析，比对通过后才允许调度。文件、配置或分段不匹配时停止，不重用旧句柄，不猜测对应关系。
- [ ] 在发送前持久化请求意图；将完成状态与结果放在同一提交中。重启时区分未发送、已完成和结果未知。已完成直接复用；结果未知须提示可能重复计费，得到明确确认后才可重发。所有发送路径包括 Pi 内建重试和预设回退均受此约束。确认前不调用会启动调度的 `resume()`、提交或等待操作。
- [ ] **自动验证：** `mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。分别验证已提交、发送后未提交、源文件改变和取消四个场景。未确认的结果未知请求必须为零次重发。
- [ ] **跨进程验证：** 用 B3 的试验构建和专用非敏感样本，在第一段完成后终止试验进程并重开；再验证发送后结果未提交的场景。只操作试验进程与临时库，不操作用户数据。核对实际请求次数、状态和输出顺序。普通 `close()` 后重开不代替崩溃测试。

### D. 比较发布构建并决定是否采用

- [ ] 在同一主机、同一架构和相同构建选项下，对比普通 Langnext 与包含可触达 Agent 入口的构建。测量时保留相同的主应用与资源，只增加按需打开 B3 入口的临时入口点；不拿替换掉主应用的最小试验包作对照。确认打包后离开开发环境也能运行，不依赖系统上的 Node.js。
- [ ] 两组均运行 `mise run build`，分别在对应主机运行 `mise run package -- --target windows` 与 `mise run package -- --target macos`。按平台和架构记录压缩包、安装后字节数、冷启动时间、空闲与任务中峰值内存、界面响应和取消延迟。区分模型等待与本地执行时间。未测的平台不推算。
- [ ] 把构建版本、环境、指标和阻塞项补入[分析记录](../analysis/2026-12-12-pi-durable-quickjs.md)。如果出现持续界面阻塞，先定位同步工作，再评估独立 QuickJS 上下文；若必须长期维护 SDK 分支，再比较 Node.js 子进程。改变架构前单独确认。

## 最终验证与开放条件

- [ ] 移除临时入口改动，确认正式 `App.tsx` 仍启动原应用。因变更包含依赖、原生桥和构建，执行 `mise run verify`。预期校验、格式、静态检查、全量测试与发布构建通过。额外记录真实模型、跨进程和双平台验证，不能用自动化通过代替实机结果。
- [ ] 内存模式不得写入 Agent 数据库、普通历史或任务正文日志。确认 Pi 遥测、HTTP 失败和调试路径不泄露正文、工具参数、密钥或私密 URL。现有普通文档翻译与 DeepL 整文件上传行为保持不变。
- [ ] **开放可恢复模式前另行确认：** 用户授权方式、数据库及其日志与备份的静态保护、密钥管理、保留期限和清理策略。没有确认前，持久化只用于隔离试验，不处理用户真实文档。
- [ ] **接入 PDF 前：** 等本地 PDF 计划独立通过解析、页码、渲染和平台验证，再用同一片段接口接入。首个场景只验证跨页术语一致性，不改变 PDF 支持范围或默认上传策略。
