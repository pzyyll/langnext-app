# Pi API 与 OpenCode Go 验收修复计划

**目标：** 文档恢复前检查翻译工具主备模型的有效 API；让渠道声明专属会话头；让注册表只接受实际接入的 API。

**依据：** 对 `e635935c..57fabf02` 的完成度审核。计划编写基线为 `21fbffaa`。原计划和验收报告已从当前工作树删除，如需查证，使用 `git show e635935c:docs/plans/2026-12-14-pi-api-provider-plan.md` 和 `git show 57fabf02:docs/analysis/2026-12-14-pi-api-provider-verification.md`。

**假设：** 仅修复审核确认的三项问题，不重新实施七阶段迁移。保持模型默认继承、显式覆盖、主备回退和 Pi 工厂行为。Demo 不迁移旧指纹；不能证明配置一致的旧 AI 任务按 `configuration` 拒绝恢复，不删除原记录。

**架构：** 文档层把工具模型的有效 API 纳入现有预设指纹；渠道定义声明由工厂管理的会话头，通用运行时过滤外部注入；能力表同时作为 API 白名单和能力查询的唯一来源。

**技术栈：** TypeScript、NSH QuickJS、`nsh/test`、SQLite、`pi-ai` / `pi-durable` 1.10.0。无新增依赖、数据库列或界面设置。

---

## 文件与验收入口

| 优先级 | 修改范围 | 公开入口与验收结果 |
| --- | --- | --- |
| P1 | `src/features/document-translation/agent/recovery.ts`、`src/features/models/store.ts` | `startDocumentAgent()` / `resumeDocumentAgent()`：只改工具模型有效 API 也必须停止恢复，零网络请求 |
| P2 | `src/modules/ai/contracts/provider.ts`、`src/modules/ai/providers/opencode-go/definition.ts`、`src/modules/ai/runtime/pi-model.ts` | `resolvePiModel()` / `createAgentModel()`：官方工厂设置真实会话头，自定义根不接收预注入的专属头 |
| P2 | `src/modules/ai/runtime/executable-apis.ts` | `getApiCapabilities()`、`createAiRegistry().registerProvider()` 与集成注册校验：拒绝原型链属性名 |

每个任务按 `/tdd` 逐个场景实施。先运行该任务指定的失败测试命令，确认失败来自目标行为而非夹具、编译或环境问题，再最小修改并用同一命令验证通过。保留原有正向测试。不要先批量写完所有测试，也不要为纯重构人为制造失败。

## 1. P1：将翻译工具主备模型的有效 API 纳入恢复指纹

**现状：** `recovery.ts` 的 `modelFingerprint(input.model)` 已包含调度模型 API；`presetFingerprint()` 只记录工具模型 ID、推理等级和模板等信息。`src/features/quick-translate/translate.ts` 在执行工具时才逐个解析模型。只改工具模型的 API，原有恢复检查不会发现。现有调度模型 API 变更用例不能覆盖这个问题。

### 1.1 先用主模型重现

- [ ] 在 `src/features/document-translation/agent/recovery.test.ts` 复用原有 SQLite 两片段场景。首次运行只授权并提交 `s1`。保持数据库、源文、调度模型、预设、工具模型 ID 和推理等级不变，只把工具主模型从 `openai-completions` 改为 `openai-responses`，再请求恢复 `s2`。
- [ ] 首次执行必须有出站请求且 `s1` 成功。恢复前重置请求捕获，断言返回 `{ ok: false, cancelled: false, code: "configuration" }`，调度和工具请求合计为零。恢复原 API 后再次恢复，应只翻译 `s2`，复用已提交的 `s1` 和原会话 ID。
- [ ] 运行 `mise run test-file -- src/features/document-translation/agent/recovery.test.ts`。预期修复前未拦截 API 变化，修复后上述断言全部通过。

### 1.2 生成非敏感的路由快照

- [ ] 在 `src/features/models/store.ts` 增加只读查询 `resolveSavedModelApi(modelId)`：从当前已加载模型和渠道找到对应记录，复用 `src/features/models/model-helpers.ts` 的 `resolveEffectiveApi(model, channel.defaultApi)`。返回 `Api | null`，不读取密钥、不发请求、不调用模型发现。不要复制 `resolveSavedModelRequest()` 的可用性、授权或回退判断。
- [ ] 在 `recovery.ts` 的 `metadataFor()` 构造 AI 预设指纹时，按 `engine.modelIds` 原顺序记录每个 `[本地模型 ID, 有效 API, 已选推理等级或 null]`。保留模板、默认模板及原有其他字段。只保存现有哈希，不保存解析结果、密钥、会话 ID 或完整连接对象。非 AI 预设不读取模型配置，指纹不变。
- [ ] 生产路径使用上述只读查询。已有 `input.resolvePresetModel` 注入路径必须从同一解析结果取 `connection.api`，不可误查全局模型库；必要时让 `metadataFor()` 返回 Promise，并在 `durableRun()` 中等待。保持 `presetFingerprint()` 为纯计算，显式传入此次解析的 API 快照，更新其现有直接测试。不要给 AI 调用者留下省略整个快照的默认分支。
- [ ] 找不到模型或渠道时用 `null` 占位，不丢弃该 ID，不用默认 Chat 补齐。已知 API 与 `null` 间的变化也属于配置变化。保持现有首次运行可跳过不可用主模型并尝试备用的行为。解析异常不能当成一致；取消时不得启动调度。
- [ ] 复用现有 `metadataMatches()`，在确认未知请求、写入新翻译或启动 Agent 之前拒绝不匹配。不要用新配置覆盖旧任务来让恢复通过。重跑 1.1 命令。

### 1.3 再验证备用、继承与等效配置

- [ ] 在 `recovery.test.ts` 增加仅改变未被调用的备用模型 API 的场景，预期同样返回 `configuration`，零请求。使用 `open()` 和已有 `src/features/document-translation/agent/__tests__/truncation-app.tsx` 的隔离存储路径，至少验证一次真正的已保存渠道默认值变化，而不只使用注入的解析器。测试入口若需支持两次运行间修改配置，仅扩展该测试夹具。
- [ ] 在 `src/features/models/host-models.test.ts` 或上述恢复集成场景验证：继承模型随渠道默认 API 改变；显式覆盖不受无关默认值变化影响；从继承改为同值显式覆盖、仅轮换密钥时，均允许继续。保持调度模型 API、预设等级、截断重译和未知请求确认的现有断言。
- [ ] 依次运行 `mise run test-file -- src/features/document-translation/agent/recovery.test.ts`、`mise run test-file -- src/features/models/host-models.test.ts`。确认新增用例实际执行，不能以只比较两个哈希代替恢复入口验证。

## 2. P2：把专属会话头策略移到渠道定义

**现状：** `src/modules/ai/runtime/pi-model.ts` 的 `stripOpenCodeSessionHeader()` 对所有渠道硬编码 `x-opencode-session`。删除过滤会使预注入头到达自定义网关；只改函数名也无法解决耦合。

- [ ] **先失败：** 在 `src/modules/ai/runtime/pi-model.test.ts` 复用隔离注册表和已有工厂测试，声明一个与 Go 不同的受管头名，例如 `x-example-session`。调用方传入混合大小写的伪造值和一个普通测试头，通过 `stream()` 或 `streamSimple()` 捕获自定义根的实际请求。仅受管头应消失，普通头保留，调用方对象不变。复跑 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`，确认旧实现只识别 Go 头。
- [ ] **实现：** 在 `ProviderDefinition` 新增可选 `managedSessionHeader?: string`，含义为只允许渠道工厂生成的会话头名。Go 定义声明 `x-opencode-session`。保留 `usesProviderSession` 现有会话传递语义；不要借此让未声明的工厂获得任务 ID。
- [ ] **保持隔离：** `resolvePiModel()` 从当前 `registry.listProviders()` 收集声明的受管头名，在该次模型解析范围内按小写去重。让 `withCallSettings()` 在两种流调用进入 Pi 之前统一过滤外部传入的这些头。过滤也适用于同一注册表的其他渠道，保持原先不会把 Go 头带给其他供应商的行为。不要使用跨注册表全局缓存，不要删除工厂随后生成的正式头，不在 HTTP 传输层自行注入头。
- [ ] **真实 Go 回归：** 在 `src/modules/agent/model.test.ts` 现有官方根与自定义根用例中显式传入伪造的 `X-OpenCode-Session`。官方根实际发送任务 ID，未指定任务时使用 Harness 的调用 ID；自定义根完全不发送该头。覆盖另一种流调用及同一注册表中的非 Go 渠道。保留四种官方 API、同任务回退、跨任务隔离和地址前缀测试。
- [ ] **验证：** 依次运行 `mise run test-file -- src/modules/ai/runtime/pi-model.test.ts`、`mise run test-file -- src/modules/agent/model.test.ts`、`mise run test-file -- src/modules/ai/runtime/client.test.ts`。执行 `git grep -in opencode -- src/modules/ai/runtime ':!*test*'`，预期共享生产运行时零命中。检查其他渠道的必要认证和兼容头未被移除。

## 3. P2：只接受能力表自身声明的 API

**现状：** `API_CAPABILITIES[api] ?? null` 能读到从 `Object.prototype` 继承的属性，因此 `isExecutableApi()` 可能把未接入的标识判为有效。问题发生在注册校验，不代表这些名称能成功生成。

- [ ] **先失败：** 在 `src/modules/ai/runtime/registry.test.ts` 扩展未知 API 用例，分别用 `constructor`、`toString`、`__proto__` 作为唯一 `supportedApis` 项和 `defaultApi`，避免因默认值不在列表而误通过。断言 `getApiCapabilities()` 返回 `null`、`isExecutableApi()` 返回 `false`，注册拒绝且未留下可查定义。运行 `mise run test-file -- src/modules/ai/runtime/registry.test.ts`，确认旧实现错误接受原型属性。
- [ ] **实现：** 在 `src/modules/ai/runtime/executable-apis.ts` 的 `getApiCapabilities()` 先用 `Object.prototype.hasOwnProperty.call(API_CAPABILITIES, api)` 判断自有属性，不存在则返回 `null`。保留 `Object.keys()` 生成的执行列表与现有五种 API；不另建名单，不对三个示例名称做特判。
- [ ] **双入口验证：** 在 `src/framework/integrations/registry.test.ts` 的生产装配校验中验证上述名称产生 `unknown_protocol`，而不是要求延迟校验的注册表立即抛错。保留合法 API、重复渠道和普通未知 API 的对照用例。依次运行 `mise run test-file -- src/modules/ai/runtime/registry.test.ts`、`mise run test-file -- src/framework/integrations/registry.test.ts`，两者均须通过。

## 最终验收与交付

- [ ] 三项修复按任务独立本地提交，使用 Conventional Commits，不推送。仅暂存本任务文件，不混入其他进行中的修改。若工作树已有无关失败，保留失败证据并区分影响，不修改无关模块。
- [ ] 串行执行 `mise run verify-fast`、`mise run test`。确认恢复、两套注册表、四种 Go API、Agent、主备回退和模型编辑器用例实际运行。必要时用 `mise run test-file -- . --filter "OpenCode Go"` 定位缺失或失败的专项，不以过滤测试替代全量检查。
- [ ] 交付时报告每项红绿证据、提交号、全量通过和跳过数、未验证范围。出现配置不一致仍发请求、专属头泄漏或未接入 API 注册成功时，不得标记完成。不得通过放宽断言、更改旧测试预期或禁用功能消除失败。

### 可选：真实 OpenCode Go 账号验证

仅在需要确认供应商行为时使用已授权的主目录 `.env` 中的 `OPENCODEGO_KEY`。若可能产生额外费用，先确认费用上限。仅由本地验证入口将密钥临时注入隔离的 Go 官方渠道，使用公开短文本，通过 Langnext 正式业务入口和 `src/services/http.ts` 发出最少请求。禁用非官方网关及跨渠道回退，不使用真实用户文档，不在命令行、日志、截图或提交中暴露密钥、会话 ID 和正文。

真实验证与离线验收分开记录，仅报告实际调用的 API、模型及结果。未执行时明确标注，不阻塞三项离线修复，也不宣称账号或整个目录已验证。
