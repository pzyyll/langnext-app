# AI PDF 翻译（“AI 解析”）实施计划

**目标：** 在文档翻译页面新增 `"ai"`（“AI 解析”）路由，面向 PDF 文档提供完全由多模态 Agent 自主决策与执行的端到端翻译流程。启用后，基于 `pi-durable` 的 Agent 自主完成文档结构感知、路由选择（原位覆盖 / Typst 重排 / 按页混排与双语对照）、翻译、合成、视觉自检与最终 PDF 交付，并由 `DocumentSession` 接管后续保存与历史记录。

**基线：** `c8016e97`；相关基础：[agent/run.ts](../../src/features/document-translation/agent/run.ts)、[agent/recovery.ts](../../src/features/document-translation/agent/recovery.ts)、[session.ts](../../src/features/document-translation/session.ts)、[model-download.ts](../../src/services/model-download.ts)、[model_files.rs](../../ext/langnext-native/src/model_files.rs)。

---

## 一、目标与范围

### 核心定位

- **适用对象**：`.pdf` 文件（覆盖扫描件、发票/表单/合同、多栏论文、技术手册与书籍）。
- **自主决策**：代码层不写死“文档类型 → 固定流水线”规则；仅向 Agent 提供正交的感知、测算、素材提取、页面叠写、Typst 编译、页面拼装与渲染自检工具，由 Agent 根据源 PDF 特征全局或逐页决定使用：
  - **路线 A（原位覆盖 / Reflow）**：保留原页底图、印章、矢量线与表格框，擦除原文并写入译文；
  - **路线 B（Typst 重构重排）**：抠出原图/公式/Logo 后以 Typst 源码重构排版并编译为新 PDF；
  - **混合 / 双语模式**：封面/图表页走路线 A 或直接保留原页，正文页走路线 B（或交错拼装原页与译文页），最终统一合流。
- **兼容性策略**：处于 Demo 阶段，允许按新需求演进 [run.ts](../../src/features/document-translation/agent/run.ts) 与 agent SQLite 表结构，保留与原有 TXT/Markdown/DOCX 本地解析（`"local"`）和 DeepL 文档 API（`"deepl"`）的独立性。

---

## 二、核心架构决策

### 1. 仅支持多模态视觉模型（不做纯文本兜底）

- AI 解析强依赖视觉感知与输出页视觉质检，启动前校验当前选中 AI 预设的可用模型：
  - `resolveEffectiveCapabilities(model).image === true`（定义见 `src/modules/ai/contracts/model.ts` 与 `src/features/models/model-helpers.ts`）；
  - 协议不得为 `GEMINI_INTERACTIONS_API`（见 `src/modules/agent/model.ts` 对 `createAgentModel` 的约束）。
- 不满足视觉能力时，在发起任务前给出明确的模型能力提示，不向工具层降级纯文本拟合描述。

### 2. 按需下载 PDFium 运行时（0 MB 安装包增量）

- **复用现有按需下载框架**：
  - TS 侧复用 `createModelDownload`（`src/services/model-download.ts`），支持分片下载、进度通知、取消、重试与脱敏日志；
  - Rust 侧复用 `model_files.rs`（`ext/langnext-native/src/model_files.rs`）的 `ModelAssetSpec`、`.part` 暂存与 SHA-256 校验逻辑。
- **平台资产清单**：从固定版本（pinned build）的 `bblanchon/pdfium-binaries` 按 `cfg(target_os / target_arch)` 下载对应 `.tgz` 压缩包（`win-x64`、`win-arm64`、`mac-arm64`、`mac-x64`）。
- **双校验与版本隔离目录**：
  - 下载目标落在 `${dataDir}/runtime/pdfium/<revision>/`；
  - 校验 `.tgz` 压缩包 SHA-256 后，在 `publish_model_download` 阶段用 `flate2` + `tar` 解压出 `pdfium.dll` / `libpdfium.dylib`，再对解压后的动态库做第二次 SHA-256 校验；
  - 使用 `<revision>` 版本子目录防止 Windows 进程加载 `pdfium.dll` 后文件被锁定导致升级失败；旧版本目录在下次启动加载前清理。
- **单线程串行 Worker**：PDFium C API 非线程安全。Rust 侧通过单个专用 worker 线程持有 `Pdfium` 实例并串行调度异步任务，对外暴露异步 NSH 接口，避免阻塞 UI 线程或多线程并发崩溃。
- **macOS 签名与未来分发约束**：
  - 当前 `package-macos.yml` 为 ad-hoc 签名：上线及升级 PDFium 版本时必须校验 `mac-arm64` 的 `libpdfium.dylib` 已含有效 ad-hoc 签名；
  - 若未来开启 Developer ID 签名与 Apple 公证（Hardened Runtime），需在 entitlements 中配置 `com.apple.security.cs.disable-library-validation = true` 或由自有 CI 重签镜像后托管；
  - 若未来上架 Mac App Store（MAS），MAS 禁止运行时下载动态库，该构建分支需改为随 `Frameworks/` 打包或回退 `PDFKit`。

### 3. 双路线生成 + 统一合流（安装包总增量 ~3.5 – 6 MB）

- **PDFium 专职“读 & 渲染 & 抠图”**：承担文档探查、文本几何提取（含复杂 CID/ToUnicode 字体映射）、高分页面渲染与嵌入图像导出；**不使用 PDFium 的文本写入接口**（缺少 CJK 子集化支持会导致输出 PDF 体积膨胀）。
- **路线 A（Rust 原位覆盖）**：基于 `lopdf` + `subsetter` + 复用已有 `cosmic-text` / `fontdb`，完成区域擦除、文本框排版测算、目标语言字体按实际使用字形子集化（Type0 / CIDFont）与内容流写入。
- **路线 B（沙箱 Typst 编译）**：静态链接 `typst` + `typst-pdf` crate：
  - **显式禁用 `typst-assets` 默认字体包**，直接通过已有 `fontdb` 读取系统字体（如 Windows 微软雅黑/宋体/Segoe UI、macOS 苹方/宋体/SF）；如需补齐纯数学符号字体，最多仅评估内嵌单个 ~0.8 MB 数学字体；
  - 结合已有基础库（`fontdb`、`ttf-parser`、`skrifa`、`harfrust`、`tiny-skia`、`kurbo`、`usvg` 已在 `Cargo.lock` 中），安装包压缩后总增量预计控制在 **~3.5 – 6 MB**。
- **统一合流（`pdf_assemble`）**：将 `input` 原页与来自 `pdf_overlay_page` / `pdf_compile_typst` 的 `draft` 页按页码清单合并为最终候选 PDF，完成统一书签写入与结构校验。

### 4. 沙箱安全边界与持久恢复

- **严禁暴露通用宿主机工具**：绝不安装 `pi-durable` 自带的 `CodingTools`（`read`、`write`、`edit`、`bash`、`powershell`）。
- **内部句柄隔离**：所有 PDF 工具仅接受任务作用域内的 `page`、`imageId`、`assetId`、`draftId` 和虚拟工作区路径；宿主机路径与原始字节不进入工具参数与模型上下文。
- **长任务与恢复**：解除 `src/features/document-translation/agent/run.ts` 原型中的 `translatedCount >= 1` 与 `maxTurns: 2` 限制，按页数动态计算轮次上限，并将虚拟工作区与产物持久化到独立 `AgentSqliteDatabase`（沿用 `src/modules/agent/sqlite.ts` 与 `recovery.ts` 模式），支持用户取消、配置变更检测与断点恢复。

---

## 三、Native Rust 模块与依赖设计（`ext/langnext-native`）

### 1. Cargo 依赖变更

- **新增依赖**：
  - `pdfium-render`（仅启用动态加载特性，运行时绑定已下载的 PDFium 库）
  - `lopdf`（PDF 对象树解析、页面内容流读写、页面拆分与合并）
  - `subsetter`（TTF/OTF/TTC 字体按使用字形子集化，控制 CJK 输出体积）
  - `tar`（配合已有 `flate2` 解压 `.tgz` 格式的 PDFium 发布包）
  - `typst`、`typst-pdf`（禁用默认内置字体特性）
- **复用现有依赖**：`cosmic-text`、`fontdb`、`ttf-parser`、`flate2`、`image`、`sha2`、`rusqlite`、`tokio`、`log`、`nsh-core`。

### 2. 模块划分与 `lib.rs` 注册

在 `ext/langnext-native/src/lib.rs` 注册两个 Native 模块：

| 模块文件 | 暴露 NSH 模块 | 职责与核心方法 |
| --- | --- | --- |
| `pdfium_runtime.rs` | `PdfiumRuntimeNative` | 声明各平台 `ModelAssetSpec`（pinned build）；提供 `runtime_supported`、`model_assets`、`model_ready`、`append_model_chunk`、`finish_model_asset`、`publish_model_download`（解压 `.tgz` + 二次 SHA-256 校验 + 清理旧版）、`clean_model_download`、`load_status`；维护单线程 PDFium worker。 |
| `pdf_engine/mod.rs` | `PdfEngineNative` | `open_source(bytes)` -> `docHandle`、`release_source(handle)`、`inspect(handle)`、`extract_page(handle, page)`、`render_source_page(handle, page, dpi, crop)`、`render_pdf_bytes(bytes, page, dpi, crop)`、`extract_image(handle, req)`、`measure_text_batch(requests)`、`overlay_page(handle, page, spec)`、`compile_typst(entry_path, virtual_fs, assets)`、`assemble_pdf(handle, pages, outline, meta)`、`validate_pdf(bytes)`。 |
| `pdf_engine/fonts.rs` | 内部模块 | 基于 `fontdb` 按风格（`sans` / `serif` / `mono`）及目标语言解析系统字体与 CJK fallback 链；提取原始字体数据供 `typst` 与 `subsetter` 复用；计算字符覆盖率防止缺字（豆腐块）。 |
| `pdf_engine/overlay.rs` | 内部模块 | 基于 `cosmic-text` 执行自动换行与自适应缩字号；在原页坐标系（左下角原点）中完成局部擦除（支持指定底色或边缘像素采样自动取色）；用 `subsetter` 生成 Type0/CIDFont 子集字体并追加内容流；返回溢出/截断警告。 |
| `pdf_engine/typst_world.rs` | 内部模块 | 实现纯内存沙箱 `typst::World`：仅读取 SQLite 虚拟工作区中的 `.typ` 源码与 `assets/<assetId>` 图像字节，禁止一切宿主机路径逃逸与外部 `@preview` 网络包下载；将诊断信息精准映射回虚拟文件路径与行列号。 |

---

## 四、Agent Tools 清单与契约设计

所有工具通过 `defineTool()` 注册到任务级 `Registry`，均支持 `context.abortSignal` 取消。

### 1. 感知与提取层

| Tool | 入参（核心字段） | 出参（模型可见内容 + 结构化详情） | 说明 |
| --- | --- | --- | --- |
| **`pdf_inspect`** | `includeOutline?: boolean` | 页数、每页尺寸（pt/旋转）、每页文本字符数/字体数/图片数/矢量复杂度摘要、目录树、加密与语言采样。 | Agent 开工前全局规划路线与页分组策略。 |
| **`pdf_extract_page`** | `page: number`（或 `pages: number[]`）、`detail?: "blocks" \| "spans"` | 文本块/行/Span 列表（`id`、`text`、`bbox`、`fontSize`、`fontStyle`、`color`、`rotation`）、页面图片清单（`imageId`、`bbox`、`pixelSize`）、矢量线条/表格边界线索。 | 获取精确坐标与样式，识别不翻译区域（公式/代码/编号）。 |
| **`pdf_render`** | `source: "input" \| "draft"`、`draftId?: string`、`page: number`、`dpi?: number`、`cropBbox?: BBox` | `ImageContent`（PNG/JPEG base64，受像素与字节上限约束）+ 页面实际宽高元数据。 | 统一承担**原页视觉理解**、**局部高清放大**以及**译文草稿视觉质检**。 |
| **`pdf_ocr`** | `page: number`、`cropBbox?: BBox`、`dpi?: number` | `[{ id, text, bbox }]`（坐标映射回 PDF pt 空间）。 | **可选辅助**：复用现有 `PaddleOcrNative` / OCR 渠道，仅在扫描件走路线 A 需要精确擦除坐标时使用。 |

### 2. 素材与排版测算层

| Tool | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- |
| **`pdf_extract_image`** | `page: number`、`imageId?: string`、`cropBbox?: BBox`、`dpi?: number` | `{ assetId, width, height, mimeType }` | 从原 PDF 提取内嵌原图或高分裁切复杂图表/公式/印章，存入任务资产库供路线 B（`assets/<assetId>.png`）或路线 A 复用。 |
| **`measure_text`** | `items: [{ id, text, maxWidth, maxHeight?, fontStyle, fontSize, lineHeight?, minFontSize? }]` | `[{ id, fits, usedWidth, usedHeight, lineCount, suggestedFontSize, overflowRatio }]` | 批量 `cosmic-text` 排版测算，让 Agent 在调用 `pdf_overlay_page` 前即可精确敲定字号与换行，减少无效渲染轮次。 |

### 3. 生成与拼装层

| Tool | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- |
| **`pdf_overlay_page`** | `page: number`、`redactions: [{ bbox, fillColor?: "auto" \| hex }]`、`placements: [{ text, bbox, fontStyle, fontSize, color, align?, lineHeight?, autoFit?: boolean }]`、`images?: [{ assetId, bbox }]`、`mode?: "replace" \| "bilingual"` | `{ draftId, pageCount: 1, warnings: [...] }` | **路线 A**：生成覆盖后的单页（或双语对照双页）草稿 PDF，返回结构化溢出/字体缺失告警。 |
| **`workspace_file`** | `op: "list" \| "read" \| "write" \| "edit" \| "delete"`、`path?: string`、`content?: string`、`edits?: [{ oldText, newText }]` | 目录清单 / 文件片段 / 修改确认与行号 | 操作存于 SQLite 的虚拟工作区（如 `glossary.json`、`main.typ`、`chapters/p1.typ`），支持视觉质检后局部 patch 而非重写全文。 |
| **`pdf_compile_typst`** | `entryPath?: string`（默认 `"main.typ"`） | `{ draftId, pageCount, warnings: [...] }` 或 `{ isError: true, diagnostics: [{ path, line, col, message }] }` | **路线 B**：基于沙箱 `TypstWorld` 编译虚拟工作区，精准返回行号报错供 Agent 自修。 |
| **`pdf_assemble`** | `pages: [{ source: "input" \| "draft", draftId?: string, page: number }]`、`outline?: [...]` | `{ draftId, pageCount, warnings: [...] }` | **统一合流**：将 `input` 原页与来自 `overlay` / `typst` 的 `draft` 页拼装为完整候选 PDF（自动嵌入与去重子集字体），可直接再交由 `pdf_render` 抽检。 |

### 4. 交付与协作层

| Tool | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- |
| **`pdf_finalize`** | `draftId: string`、`detectedSourceLanguage?: string`、`summary?: string` | `{ ok: true, pageCount, byteLength }` 或校验失败错误 | 校验候选 PDF 页数、对象树合法性与字体完整性，将结果字节标记为任务最终输出并触发 `control: { terminate: true }`（或等待收尾回复）。 |
| **`report_progress`** | `stage: "inspect" \| "translate" \| "compose" \| "verify"`、`completedPages: number`、`totalPages: number` | `{ ok: true }` | 同步真实进度给前端 UI（替换当前仅面向段落数的计数展示）。 |
| **`delegate_subtask`** *(二期长文档增强)* | `pages: number[]`、`instructions: string`、`glossaryRef?: string` | 子任务结果摘要与产出的 `draftId` / 工作区路径 | 基于 `pi-durable` 子 `Conversation` 并发/分批处理 10+ 页长文档，防止单会话上下文膨胀。 |

---

## 五、SQLite 持久化表结构（`AgentSqliteDatabase`）

沿用 `src/modules/agent/sqlite.ts` 与 `src/features/document-translation/agent/recovery.ts` 的隔离原则：使用独立 Agent 数据库（与翻译历史数据库分离），由 `SqliteStorage` 管理 `pi-durable` 会话并在同库新增 PDF 任务状态表：

1. **`agent_pdf_tasks`**
   - `task_id TEXT PRIMARY KEY`（由源 PDF SHA-256 + 语言/预设/模型配置指纹生成）
   - `source_fingerprint TEXT NOT NULL`
   - `source_name TEXT NOT NULL`
   - `source_language TEXT NOT NULL`
   - `target_language TEXT NOT NULL`
   - `preset_fingerprint TEXT NOT NULL`
   - `model_fingerprint TEXT NOT NULL`
   - `provider_session_id TEXT NOT NULL`
   - `status TEXT NOT NULL`（`running` | `completed` | `cancelled` | `failed`）
   - `final_draft_id TEXT`
   - `detected_source_language TEXT`
   - `created_at INTEGER NOT NULL`、`updated_at INTEGER NOT NULL`
2. **`agent_pdf_workspace_files`**
   - `task_id TEXT NOT NULL`、`path TEXT NOT NULL`、`content TEXT NOT NULL`、`updated_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, path)`
   - 存储术语表 `glossary.json`、Typst 源码 `*.typ` 等工作区文本。
3. **`agent_pdf_assets`**
   - `task_id TEXT NOT NULL`、`asset_id TEXT NOT NULL`、`mime_type TEXT NOT NULL`、`width INTEGER NOT NULL`、`height INTEGER NOT NULL`、`bytes BLOB NOT NULL`、`created_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, asset_id)`
4. **`agent_pdf_drafts`**
   - `task_id TEXT NOT NULL`、`draft_id TEXT NOT NULL`、`kind TEXT NOT NULL`（`overlay` | `typst` | `assembled`）、`page_count INTEGER NOT NULL`、`meta_json TEXT NOT NULL`、`bytes BLOB NOT NULL`、`created_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, draft_id)`
   - 可在任务完成后保留有限窗口或由上层在保存交付后按策略清理过期草稿。

---

## 六、前端路由、下载引导与 UI 接入

### 1. 路由与格式支持

- **`src/features/document-translation/route.ts`**：
  - 将 `DocumentTranslationRoute` 扩展为 `"local" | "ai" | "deepl"`；
  - 新增 `AI_DOCUMENT_EXTENSIONS = ["pdf"] as const`；
  - 更新 `supportsDocumentFormat(name, route)` 区分 `"local"`、`"ai"`、`"deepl"`。
- **`src/features/document-translation/preferences.ts` & 配置同步兼容**：
  - 更新 `isRoute()` 同时接受 `"ai"`；
  - 验证 `src/features/configuration/{translation,payload,storage-reconstruction}.ts` 对 `"ai"` 路由的严格导入/导出与往返一致性。
- **`src/platform/document-files.ts`**：
  - `open(route)` 按路由选择对应文件过滤器（`"ai"` 使用 PDF 过滤器）；
  - 确保 `acceptDrop`、大小限制（`DOCUMENT_INPUT_LIMIT_BYTES` 或按 PDF 需求评估上限）与 `suggestedDocumentName` 输出 `.pdf`。

### 2. PDFium 运行时管理层

- **新增 `src/platform/pdfium-native.ts`**：
  - 封装 `PdfiumRuntimeNative` 与 `createModelDownload`（对标 `src/platform/paddle-ocr-native.ts`），导出 `createPdfiumRuntime()`、`canUsePdfium(os)`。

### 3. 会话与 Agent 调度

- **`src/features/document-translation/agent/run.ts` & `recovery.ts`（或拆分 `pdf-job.ts` / `pdf-tools.ts`）**：
  - 实现 `createPdfAgentJob(ports)` 对接 `DocumentSession`：
    - 使用 `openAgentStorage` 打开独立 SQLite 数据库与 `pi-durable` `Harness`；
    - 通过 `createAgentModel` 构建当前 AI 预设选中的主视觉模型；
    - 动态按 PDF 页数设置 `maxTurns`、支持 `AbortSignal` 立即中止所有工具与 `PdfEngineNative` 调用；
    - 通过 `report_progress` 回调实时推送阶段与页数进度；
    - 在任务结束后从 `agent_pdf_drafts` 读取 `final_draft_id` 对应字节并释放 `docHandle`。
- **`src/features/document-translation/session.ts` & `platform.ts`**：
  - 在 `DocumentSessionView` 增加 `supportsAiRoute`、`aiProgress`（阶段 + 已完成页/总页数）及细分失败码（如未选 AI 视觉模型、`missing-pdfium`、`model`、`empty-response`）；
  - `setPreset` / `setRoute` / `refresh` / `restorePreferences`：当选择 AI 预设时允许切换 `"ai"`；若当前预设切换为非视觉 AI 模型或非 AI 预设，合理回退或停留在可用路由并给出清晰状态提示；
  - `save()` 支持 `route === "ai"` 时写出生成的 PDF 字节并写入 `documentHistoryStore`。

### 4. 页面 UI 与双语文案

- **`src/features/document-translation/page.tsx`**：
  - 解析方式下拉框（`testID="document-route"`）在支持 AI 路由时显示“AI 解析”选项（`documentTranslation.routeAi`）；
  - 当选择 `"ai"` 且 `pdfium` 状态为 `missing` / `downloading` / `error` 时，在工作区顶部或卡片内展示轻量内联引导条（交互对齐 `src/integrations/ocr/channels/paddle.tsx`：大小提示、一键下载、实时百分比进度、取消与重试按钮），就绪前禁用开始翻译；
  - 翻译过程中展示阶段文案与页级进度条；当所选 AI 预设主模型未开启视觉能力时提示更换支持图像的模型。
- **`locales/en.yml` & `locales/zh-CN.yml`**：
  - 同步添加 `documentTranslation.routeAi`、PDF 过滤器文案、PDFium 下载/进度/错误文案、AI 模型不支持视觉能力的提示文案及新阶段标签，保持 `AGENTS.md` 要求的简洁无冗余副标题风格。

---

## 七、分阶段实施里程碑（M1–M5）

### M1：PDFium 按需下载与动态加载运行时

- **范围**：`ext/langnext-native/src/pdfium_runtime.rs`、`lib.rs`、`Cargo.toml`、`src/platform/pdfium-native.ts`、`src/platform/document-files.ts`（如有共享辅助）。
- **交付**：各平台固定版本 `.tgz` 资产清单、分片写入、双 SHA-256 校验、解压与版本目录管理、单线程 PDFium worker 懒加载与 TS 下载控制器。
- **验证**：`mise run test-native -- pdfium_runtime`、`mise run test -- tests/platform/`、`mise run lint-ui`、`mise run check`。

### M2：PDF 感知、渲染与路线 A（原位覆盖 + 拼装）

- **范围**：`ext/langnext-native/src/pdf_engine/{mod,fonts,overlay}.rs`，集成 `pdfium-render`、`lopdf`、`subsetter`。
- **交付**：`inspect`、`extract_page`、`render_source_page` / `render_pdf_bytes`、`extract_image`、`measure_text_batch`、`overlay_page`（含自动底色取样、中文换行、CIDFont 子集化）、`assemble_pdf`、`validate_pdf`。
- **验证**：构造含英文文本、表格、插图、CJK 译文与双语对照的测试 PDF，跑通 `mise run test-native -- pdf_engine` 并检查输出文件大小与可读回提取结果。

### M3：路线 B 沙箱 Typst 编译器集成与体积校验

- **范围**：`ext/langnext-native/src/pdf_engine/typst_world.rs`、`Cargo.toml` 引入 `typst` + `typst-pdf`（禁用默认字体包）。
- **交付**：纯内存沙箱 `TypstWorld`（读取虚拟文件与 `assets/` 图像、加载系统 CJK 字体、精确行列诊断报错）、接入 `compile_typst` 与 `assemble_pdf`。
- **验证**：`mise run test-native -- typst_world`，并执行 Release 构建实测对比基线安装包/可执行文件体积增量是否在目标预算（~3.5–6 MB）内。

### M4：`pi-durable` PDF Agent 编排器与全套 Tools

- **范围**：`src/features/document-translation/agent/{pdf-job,pdf-tools,pdf-store}.ts`（以及替换/重构 `run.ts`、`recovery.ts` 对应逻辑）。
- **交付**：SQLite 任务与虚拟工作区存储、12 个核心 Tools 的严格 Schema 与沙箱实现、多模态 `ImageContent` 返回、动态轮次与取消控制、断点恢复。
- **验证**：使用 Mock `pi-ai` 流与真实 `PdfEngineNative` / `MemoryStorage` / `AgentSqliteDatabase` 编写完整集成测试（覆盖路线 A、路线 B、混合拼装、视觉自检修正、取消与恢复），执行 `mise run test -- tests/features/document-translation`。

### M5：文档翻译页面 “AI 解析” 路由、UI 引导与整体验收

- **范围**：`src/features/document-translation/{route,preferences,session,platform,page}.ts(x)`、`src/features/configuration/` 测试补充、`locales/{en,zh-CN}.yml`。
- **交付**：路由切换、“AI 解析”选项、PDFium 内联按需下载 UI、视觉模型能力前置拦截、页级进度条、保存与历史记录集成。
- **验证**：`mise run verify-fast`、`mise run test`、`mise run test-native`、`mise run test-desktop`（视桌面测试环境可用性）及 `mise run verify`（因涉及 Cargo 新依赖与打包）。

---

## 八、验证策略与风险清单

### 验证矩阵（遵循 `AGENTS.md`）

| 阶段 / 变更面 | 必跑检查 |
| --- | --- |
| 原生 Rust（M1–M3） | `mise run format-check`、`mise run lint-native`、`mise run test-native -- <filter>`（各里程碑结束补全量 `mise run test-native`） |
| TS / TSX / 文案（M1, M4, M5） | `mise run lint-ui`、`mise run check`、`mise run test -- tests/features/document-translation tests/features/configuration tests/platform` |
| 依赖变动 / 合并前最终验收 | `mise run verify`（含 validator check、`verify-fast`、全量测试与 Release 构建）+ 检查 Windows/macOS 打包体积增量 |

### 风险与缓解措施

| 风险 | 影响 | 缓解方案 |
| --- | --- | --- |
| **macOS 公证与动态库签名校验** | Hardened Runtime 开启后，未开启特殊权限或跨 Team ID 签名的外部 `libpdfium.dylib` 可能加载失败；`arm64` 拒绝无签名二进制 | 上线前核验 `mac-arm64` dylib ad-hoc 签名有效；若启用公证，提前评估 `disable-library-validation` entitlement 或自有 CI 重签分发；M1 阶段在真机验证加载 |
| **Windows `pdfium.dll` 文件锁** | 已加载 DLL 无法在运行期原地覆盖升级 | 强制按 `<revision>` 子目录存放，升级写入新目录；启动时在加载前清理已废弃旧目录 |
| **系统极简环境 CJK/数学字体缺失** | 路线 A/B 在个别精简系统上缺字或公式方块 | `fonts.rs` 建立跨平台字体回退链并在 `measure_text` / `overlay_page` / `compile_typst` 中检测缺字告警；必要时在 M3 实测是否只内嵌单个 ~0.8 MB 数学字体 |
| **PDFium 非线程安全** | 多任务或并发渲染触发内存安全问题或崩溃 | `PdfiumRuntimeNative` 强制使用单线程专属 worker 串行处理所有 PDFium 请求 |
| **恶意 PDF Prompt Injection** | PDF 文本内含诱导指令试图读取宿主机数据或泄露密钥 | 彻底移除 `CodingTools` 与网络/凭证工具；所有工具仅绑定任务局部资源句柄与虚拟工作区；渲染图像走隐私隔离开关 |
| **超长 PDF 上下文爆炸与费用失控** | 50+ 页 PDF 在单会话反复传图快速耗尽上下文与预算 | `pdf_render` 限制默认 DPI 与单次页数；通过 `report_progress` + `maxTurns` 上限控制开销；长文档在二期通过 `delegate_subtask` 分片隔离上下文 |
