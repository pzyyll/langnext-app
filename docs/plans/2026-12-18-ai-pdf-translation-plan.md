# AI 文档解析（“AI 解析”）实施计划

**目标：** 在文档翻译页面新增 `"ai"`（“AI 解析”）路由，支持常见多格式文档（`PDF`、`DOCX`、`XLSX`、`PPTX`、`MD`、`TXT`）输入，完全交由多模态 Agent 自主完成结构解析、翻译与高保真生成，并严格保持**输入是什么文档格式，输出就是什么文档格式**（`PDF → PDF`、`DOCX → DOCX`、`XLSX → XLSX`、`PPTX → PPTX`、`MD → MD`、`TXT → TXT`），最后由 `DocumentSession` 接管保存与历史记录。

**基线：** `c8016e97`；相关基础：[agent/run.ts](../../src/features/document-translation/agent/run.ts)、[agent/recovery.ts](../../src/features/document-translation/agent/recovery.ts)、[local_document/docx.rs](../../ext/langnext-native/src/local_document/docx.rs)、[session.ts](../../src/features/document-translation/session.ts)、[model-download.ts](../../src/services/model-download.ts)、[model_files.rs](../../ext/langnext-native/src/model_files.rs)。

---

## 一、目标与范围

### 核心定位

- **输入输出格式一致**：支持 `.pdf`、`.docx`、`.xlsx`、`.pptx`、`.md`、`.txt` 输入；沿用 `src/platform/document-files.ts` 现有的 `suggestedDocumentName` 规则，默认产出同扩展名译文（`<stem>.<targetLang>.<originalExt>`，例如 `Budget_2026.xlsx` → `Budget_2026.zh.xlsx`、`Q3_Report.pdf` → `Q3_Report.zh.pdf`）。
- **与 `"local"`（本地解析）的本质区别**：
  - `"local"` 是固定段切分流水线，仅支持 `TXT / Markdown / DOCX`，且 DOCX 明确跳过页眉、页脚、批注、脚注、域、修订和绘图文本；
  - `"ai"` 由多模态 Agent 自主阅读上下文、表格结构、工作表、页眉页脚、公式/代码保护边界与内嵌图片，并自主组合工具完成原格式高保真输出。
- **自主决策**：代码层不写死“文档类型 → 固定流水线”的硬规则；仅向 Agent 提供正交的感知、素材提取、排版测算、原位补丁、PDF 双路线生成与自检工具：
  - **`.pdf` → `.pdf`**：Agent 自主决定走**路线 A（原位覆盖 / Reflow）**、**路线 B（Typst 重构重排）**，还是按页混排与双语对照，并用 `pdf_render(source: "draft")` 视觉自检；
  - **`.docx` / `.xlsx` / `.pptx` → 原格式**：Agent 分片提取正文/表格/工作表/幻灯片/备注/图表标题与内嵌媒体，通过无损 OOXML 原位补丁回写译文（可选缩放 PPT 文本框字号、调整 Excel 列宽、替换内嵌截图译文图），保留全部原样式、公式、边框、母版与动画；
  - **`.md` / `.txt` → 原格式**：Agent 在虚拟工作区中分段翻译并校对，自主保留代码块、链接、Frontmatter 键名、变量占位符与缩进结构，校验后输出原格式文本。
- **兼容性策略**：处于 Demo 阶段，允许按新需求演进 [run.ts](../../src/features/document-translation/agent/run.ts) 与 agent SQLite 表结构，保留与原有 `"local"` 和 `"deepl"` 路由的独立性。

---

## 二、核心架构决策

### 1. 仅支持多模态视觉模型（不做纯文本兜底）

- AI 解析强依赖视觉感知与图文理解，启动前校验当前选中 AI 预设的可用模型：
  - `resolveEffectiveCapabilities(model).image === true`（定义见 `src/modules/ai/contracts/model.ts` 与 `src/features/models/model-helpers.ts`）；
  - 协议不得为 `GEMINI_INTERACTIONS_API`（见 `src/modules/agent/model.ts` 对 `createAgentModel` 的约束）。
- 不满足视觉能力时，在发起任务前给出明确的模型能力提示，不向工具层降级纯文本拟合描述。

### 2. PDFium 按需下载时机（方案 A）与运行时隔离（0 MB 安装包增量）

- **按需下载时机（采用方案 A）**：
  - 切换到 `"ai"` 路由或进入页面默认处于 `"ai"` 时，仅在本地检测 PDFium 是否就绪（不自动静默联网）；
  - 若本地缺失，在工作区卡片内展示轻量提示条（交互对齐 `src/integrations/ocr/channels/paddle.tsx`）并由用户显式点击「下载」；
  - **精确门禁策略**：仅当待翻译文件为 **`.pdf`** 时强依赖 PDFium（PDF 缺失时禁用「开始翻译」）；翻译 `.docx` / `.xlsx` / `.pptx` / `.md` / `.txt` 时**不强制下载 PDFium**，可直接开始翻译。
- **复用现有按需下载框架**：
  - TS 侧复用 `createModelDownload`（`src/services/model-download.ts`），支持分片下载、进度通知、取消、重试与脱敏日志；
  - Rust 侧复用 `model_files.rs`（`ext/langnext-native/src/model_files.rs`）的 `ModelAssetSpec`、`.part` 暂存与 SHA-256 校验逻辑。
- **平台资产与版本目录**：
  - 从固定版本（pinned build）的 `bblanchon/pdfium-binaries` 按 `cfg(target_os / target_arch)` 下载 `.tgz`（`win-x64`、`win-arm64`、`mac-arm64`、`mac-x64`）到 `${dataDir}/runtime/pdfium/<revision>/`；
  - 校验 `.tgz` SHA-256 后，在 `publish_model_download` 阶段用 `flate2` + `tar` 解压动态库并做第二次 SHA-256 校验；
  - 使用 `<revision>` 版本子目录防止 Windows 加载 `pdfium.dll` 后文件锁导致升级失败，旧版本目录在下次启动加载前清理。
- **单线程串行 Worker**：PDFium C API 非线程安全，Rust 侧通过单个专用 worker 线程持有 `Pdfium` 实例并串行调度异步任务。
- **macOS 签名与未来分发约束**：
  - 当前 `package-macos.yml` 为 ad-hoc 签名：上线及升级 PDFium 版本时必须校验 `mac-arm64` 的 `libpdfium.dylib` 已含有效 ad-hoc 签名；
  - 若未来开启 Developer ID 签名与 Apple 公证（Hardened Runtime），需在 entitlements 中配置 `com.apple.security.cs.disable-library-validation = true` 或由自有 CI 重签镜像后托管；
  - 若未来上架 Mac App Store（MAS），MAS 禁止运行时下载动态库，该构建分支需改为随 `Frameworks/` 打包或回退 `PDFKit`。

### 3. 各格式生成引擎与包体预算（安装包总增量 ~3.5 – 6 MB）

- **PDF → PDF（双路线生成 + 统一合流）**：
  - **PDFium** 专职读、几何提取与渲染（含 `source: "input"` 与 `source: "draft"` 视觉自检），不使用 PDFium 文本写入接口；
  - **路线 A（原位覆盖）**：`lopdf` + `subsetter` + 复用已有 `cosmic-text` / `fontdb` 完成区域擦除、排版测算、CJK 子集字体（Type0 / CIDFont）嵌入与内容流叠写；
  - **路线 B（沙箱 Typst 编译）**：静态链接 `typst` + `typst-pdf` crate，**显式禁用 `typst-assets` 默认字体包**，直读系统字体（必要时最多评估单个 ~0.8 MB 数学字体）；
  - **统一合流（`pdf_assemble`）**：支持混合拼装 `input` 原页与来自 `pdf_overlay_page` / `pdf_compile_typst` 的 `draft` 页。
- **Office（DOCX / XLSX / PPTX）→ 原格式（OOXML 无损原位补丁）**：
  - 沿用并扩展 [local_document/docx.rs](../../ext/langnext-native/src/local_document/docx.rs) 已验证的 **`zip` + `roxmltree` 字节区间补丁（in-place patch）** 模式：不反序列化重建整个文档对象树，而是在原 XML 字节流上精准替换被翻译节点的文本区间与安全属性（保留 XML 编码、原样式、公式、单元格数据类型、边框、母版、图表关联与动画）；
  - 读取 `.xlsx` 时使用纯 Rust `calamine`（~0.2 MB）或 `zip` + `roxmltree` 联合定位共享字符串表（`sharedStrings.xml`）、内联字符串、工作表名、批注与图表标题，**默认跳过并保护所有公式节点（`<f>`）**；
  - 结合 `doc_extract_image` 与现有 `ImageTranslationNative`（可选），支持把文档内嵌的截图/图表替换为翻译后的新图片字节。
- **MD / TXT → 原格式**：
  - Agent 通过 `workspace_file` 读写译文稿并做局部 patch，完成后按原编码（UTF-8 / BOM）直接输出 `.md` / `.txt`。
- **包体增量**：OOXML 无损回写几乎完全复用已有 `zip` / `roxmltree` / `pulldown-cmark`（新增仅 `calamine` ~0.2 MB），PDFium 0 MB 进包，安装包压缩后总增量控制在 **~3.5 – 6 MB**。

### 4. 沙箱安全边界与持久恢复

- **严禁暴露通用宿主机工具**：绝不安装 `pi-durable` 自带的 `CodingTools`（`read`、`write`、`edit`、`bash`、`powershell`）。
- **内部句柄隔离**：所有工具仅接受任务作用域内的 `docHandle`、稳定节点 ID（`nodeId`）、分片坐标、内部 `assetId` / `draftId` 与虚拟工作区路径；宿主机路径不进入工具参数与模型上下文。
- **长任务与恢复**：解除 `src/features/document-translation/agent/run.ts` 原型中的 `translatedCount >= 1` 与 `maxTurns: 2` 限制，按文档规模动态计算轮次上限，并将状态与草稿持久化到独立 `AgentSqliteDatabase`（沿用 `src/modules/agent/sqlite.ts` 与 `recovery.ts` 模式），支持取消与断点恢复。

---

## 三、Native Rust 模块与依赖设计（`ext/langnext-native`）

### 1. Cargo 依赖变更

- **新增依赖**：
  - `pdfium-render`（动态加载特性）
  - `lopdf`（PDF 对象树与内容流读写、页面拆分与合并）
  - `subsetter`（TTF/OTF/TTC 字体子集化）
  - `tar`（配合已有 `flate2` 解压 `.tgz`）
  - `calamine`（`.xlsx` 工作簿/单元格/公式/合并区域解析）
  - `typst`、`typst-pdf`（禁用默认内置字体特性）
- **复用现有依赖**：`zip`、`roxmltree`、`pulldown-cmark`、`cosmic-text`、`fontdb`、`ttf-parser`、`flate2`、`image`、`sha2`、`rusqlite`、`tokio`、`log`、`nsh-core`。

### 2. 文件边界与模块划分

- **文件读取边界扩展**：
  - `ext/langnext-native/src/document_files.rs`（`document_extension`、`choose_save_path_dialog`）与 `ext/langnext-native/src/app_paths.rs` 补充 `.xlsx` 支持；
  - `src/platform/document-files.ts` 新增 `.xlsx` MIME（`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`）；继续沿用现有 `suggestedDocumentName(name, targetLanguage)` 输出同扩展名译文。
- **在 `ext/langnext-native/src/lib.rs` 注册两个 Native 模块**：

| 模块文件 | 暴露 NSH 模块 | 职责与核心方法 |
| --- | --- | --- |
| `pdfium_runtime.rs` | `PdfiumRuntimeNative` | 声明各平台 `ModelAssetSpec`（pinned build）；提供 `runtime_supported`、`model_assets`、`model_ready`、`append_model_chunk`、`finish_model_asset`、`publish_model_download`（解压 `.tgz` + 二次 SHA-256 校验 + 清理旧版）、`clean_model_download`、`load_status`；维护单线程 PDFium worker。 |
| `ai_document/mod.rs` | `AiDocumentNative` | `open_source(name, bytes)` -> `docHandle`、`release_source(handle)`、`inspect(handle, opts)`、`extract(handle, req)`、`extract_image(handle, req)`、`render_source_page(handle, page, dpi, crop)`、`render_pdf_bytes(bytes, page, dpi, crop)`、`measure_text_batch(requests)`、`apply_ooxml_edits(handle, edits)`、`overlay_page(handle, page, spec)`、`compile_typst(entry_path, virtual_fs, assets)`、`assemble_pdf(handle, pages, outline, meta)`、`validate_output(format, bytes)`。 |
| `ai_document/source.rs` | 内部模块 | 统一多格式只读句柄并生成稳定 `nodeId`：`Pdf`（PDFium）、`Docx`（正文/表格/页眉页脚/批注/脚注/文本框/媒体）、`Xlsx`（`calamine` + OOXML XML 节点映射，标识公式与共享字符串引用计数）、`Pptx`（幻灯片/表格/备注/图表文本/媒体）、`Markdown`/`Txt`（UTF-8/UTF-16 行切片与 `pulldown-cmark` 大纲）。 |
| `ai_document/ooxml_patch.rs` | 内部模块 | 面向 DOCX / XLSX / PPTX 的无损原位补丁引擎：按 `nodeId` 替换 XML 文本区间（处理 Excel `sharedStrings.xml` 按引用拆分成独立共享项或内联串以避免一改影响未选区域）、更新工作表名/图表标题、调整 Excel 列宽与 PPT 字号缩放、按 `media/*` 替换图片，并校验 ZIP 与全部改动 XML 可重新解析。 |
| `ai_document/fonts.rs` | 内部模块 | 基于 `fontdb` 按风格与目标语言解析系统字体与 CJK fallback 链；供 `typst`、`cosmic-text` 与 `subsetter` 复用。 |
| `ai_document/overlay.rs` | 内部模块 | 仅用于 PDF 源的路线 A：`cosmic-text` 换行测算与自适应缩字号、`lopdf` 擦除（支持边缘自动取色）与 `subsetter` CIDFont 子集写入。 |
| `ai_document/typst_world.rs` | 内部模块 | 仅用于 PDF 源的路线 B：纯内存沙箱 `typst::World`，仅读取虚拟工作区源码与 `assets/<assetId>`，返回精准行列诊断报错。 |

---

## 四、Agent Tools 清单与契约设计

所有工具通过 `defineTool()` 注册到任务级 `Registry`，均支持 `context.abortSignal` 取消。

### 1. 感知与提取层

| Tool | 入参（核心字段） | 出参（模型可见内容 + 结构化详情） | 适用格式 |
| --- | --- | --- | --- |
| **`doc_inspect`** | `includeOutline?: boolean` | `{ format, languageSample, outline?, summary }`（PDF 页数/尺寸/密度；DOCX 节/段落/页眉页脚/表格/图片数；XLSX 工作表列表/行列数/合并格/图片数；PPTX 幻灯片数；MD/TXT 行数与标题大纲）。 | 全部 |
| **`doc_extract`** | 按格式分片查询（`page`、`sheet + rowRange + colRange`、`part + blockRange`、`lineRange`） | 返回带稳定 **`nodeId`** 的结构化切片与 `hasMore` 游标：PDF 含 `bbox`/字号/颜色与 `imageId`；DOCX 含所在部件（正文/页眉/页脚/批注）与段落/表格；XLSX 含单元格坐标、值、是否含公式 (`hasFormula`)、合并信息；PPTX 含文本框尺寸/字号与备注；MD/TXT 含行号片段。 | 全部 |
| **`doc_extract_image`** | `target: { kind: "pdf_crop", page, cropBbox, dpi? } \| { kind: "source_image", imageId }` | `{ assetId, width, height, mimeType }`，并可选附带缩略图给多模态模型查看图片内容（判断是否含需要翻译的文字）。 | PDF / DOCX / XLSX / PPTX |
| **`pdf_render`** | `source: "input" \| "draft"`、`draftId?: string`、`page: number`、`dpi?: number`、`cropBbox?: BBox` | `ImageContent`（PNG/JPEG base64）+ 宽高元数据。 | **仅 PDF**（源 PDF 感知 + 译文 PDF 视觉自检） |
| **`ocr_region`** *(可选辅助)* | `target: { kind: "pdf_page", page, cropBbox?, dpi? } \| { kind: "asset", assetId }` | `[{ id, text, bbox }]`。复用 `PaddleOcrNative` / OCR 渠道，用于扫描 PDF 擦除定位或识别 Office 内嵌图片文字。 | PDF / 内嵌图片 |

### 2. 排版测算与虚拟工作区

| Tool | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- |
| **`measure_text`** | `items: [{ id, text, maxWidth, maxHeight?, fontStyle, fontSize, lineHeight?, minFontSize? }]` | `[{ id, fits, usedWidth, usedHeight, lineCount, suggestedFontSize, overflowRatio }]` | 批量 `cosmic-text` 测算，用于 PDF 路线 A 字号适配、PPTX 文本框溢出缩字号估算及 Excel 列宽调整评估。 |
| **`workspace_file`** | `op: "list" \| "read" \| "write" \| "edit" \| "delete"`、`path?: string`、`content?: string`、`edits?: [{ oldText, newText }]` | 目录清单 / 文件片段 / 修改确认与行号 | 操作 SQLite 虚拟工作区：存放术语表 `glossary.json`、PDF 路线 B 的 `.typ` 源码，以及 **MD / TXT 的译文成品与局部修校稿**。 |

### 3. 原格式写入与生成层

| Tool | 适用输入格式 | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- | --- |
| **`doc_apply_edits`** | `docx` / `xlsx` / `pptx` | `baseDraftId?: string`（支持增量连续批次编辑）、`textEdits: [{ nodeId, translatedText, fontScale?: number }]`、`sheetRenames?: [{ sheetId, name }]`、`colWidths?: [{ sheetId, col, width }]`、`imageReplacements?: [{ imageId, assetId }]` | `{ draftId, appliedCount, skippedFormulaCount, warnings: [...] }` | **Office 无损回写**：按 `nodeId` 批量原地更新译文与排版微调，产出同格式 `draftId`（`.docx` / `.xlsx` / `.pptx`），自动保护公式并返回 XML/截断警告。 |
| **`pdf_overlay_page`** | `pdf` | `page`、`redactions`、`placements`、`images?`、`mode?: "replace" \| "bilingual"` | `{ draftId, pageCount: 1, warnings: [...] }` | **PDF 路线 A**：原位擦除与叠写，产出单页或双语页 PDF 草稿。 |
| **`pdf_compile_typst`** | `pdf` | `entryPath?: string` | `{ draftId, pageCount, warnings }` 或行列报错 | **PDF 路线 B**：编译虚拟工作区 Typst 源码为 PDF 草稿。 |
| **`pdf_assemble`** | `pdf` | `pages: [{ source: "input" \| "draft", draftId?, page }]`、`outline?` | `{ draftId, pageCount, warnings: [...] }` | **PDF 合流**：按页拼装 `input` 原页与 `draft` 页，去重嵌入子集字体。 |

### 4. 交付与协作层

| Tool | 入参（核心字段） | 出参 | 说明 |
| --- | --- | --- | --- |
| **`doc_finalize`** | `source: { kind: "draft", draftId: string } \| { kind: "workspace_file", path: string }`、`detectedSourceLanguage?: string`、`summary?: string` | `{ ok: true, format, byteLength }` 或校验失败错误 | 按输入格式执行严格校验（PDF 对象树/字体、OOXML ZIP+XML 合法性、MD/TXT 非空 UTF-8），确认输出与输入格式一致后提交给 `DocumentSession`。 |
| **`report_progress`** | `stage: "inspect" \| "translate" \| "compose" \| "verify"`、`unit: "page" | "sheet" | "slide" | "section"`、`completed: number`、`total: number` | `{ ok: true }` | 同步真实进度给前端 UI。 |
| **`delegate_subtask`** *(二期长文档增强)* | `scope`、`instructions`、`glossaryRef?` | 子任务结果摘要与产出的 `draftId` / 工作区路径 | 基于 `pi-durable` 子 `Conversation` 并发/分批处理超大工作簿或长文档。 |

---

## 五、SQLite 持久化表结构（`AgentSqliteDatabase`）

沿用 `src/modules/agent/sqlite.ts` 与 `src/features/document-translation/agent/recovery.ts` 的隔离原则：使用独立 Agent 数据库（与翻译历史数据库分离），由 `SqliteStorage` 管理 `pi-durable` 会话并在同库新增任务状态表：

1. **`agent_ai_document_tasks`**
   - `task_id TEXT PRIMARY KEY`（由源文件 SHA-256 + 源格式 + 语言/预设/模型配置指纹生成）
   - `source_fingerprint TEXT NOT NULL`、`source_name TEXT NOT NULL`、`source_format TEXT NOT NULL`
   - `source_language TEXT NOT NULL`、`target_language TEXT NOT NULL`
   - `preset_fingerprint TEXT NOT NULL`、`model_fingerprint TEXT NOT NULL`、`provider_session_id TEXT NOT NULL`
   - `status TEXT NOT NULL`（`running` | `completed` | `cancelled` | `failed`）
   - `final_output_ref TEXT`、`detected_source_language TEXT`
   - `created_at INTEGER NOT NULL`、`updated_at INTEGER NOT NULL`
2. **`agent_ai_workspace_files`**
   - `task_id TEXT NOT NULL`、`path TEXT NOT NULL`、`content TEXT NOT NULL`、`updated_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, path)`
3. **`agent_ai_assets`**
   - `task_id TEXT NOT NULL`、`asset_id TEXT NOT NULL`、`mime_type TEXT NOT NULL`、`width INTEGER NOT NULL`、`height INTEGER NOT NULL`、`bytes BLOB NOT NULL`、`created_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, asset_id)`
4. **`agent_ai_drafts`**
   - `task_id TEXT NOT NULL`、`draft_id TEXT NOT NULL`、`kind TEXT NOT NULL`（`ooxml_patch` | `pdf_overlay` | `pdf_typst` | `pdf_assembled` | `text_file`）、`extension TEXT NOT NULL`、`mime_type TEXT NOT NULL`、`meta_json TEXT NOT NULL`、`bytes BLOB NOT NULL`、`created_at INTEGER NOT NULL`
   - `PRIMARY KEY (task_id, draft_id)`

---

## 六、前端路由、下载引导与 UI 接入

### 1. 路由与多格式支持

- **`src/features/document-translation/route.ts`**：
  - 将 `DocumentTranslationRoute` 扩展为 `"local" | "ai" | "deepl"`；
  - 新增 `AI_DOCUMENT_EXTENSIONS = ["pdf", "docx", "xlsx", "pptx", "md", "txt"] as const`；
  - 更新 `supportsDocumentFormat(name, route)` 区分 `"local"`、`"ai"`、`"deepl"`。
- **`src/features/document-translation/preferences.ts` & 配置同步兼容**：
  - 更新 `isRoute()` 同时接受 `"ai"`；
  - 验证 `src/features/configuration/{translation,payload,storage-reconstruction}.ts` 对 `"ai"` 路由的严格导入/导出与往返一致性。
- **`src/platform/document-files.ts`**：
  - `open(route)` 按路由选择对应文件过滤器（`"ai"` 过滤 `PDF · DOCX · XLSX · PPTX · MD · TXT`）；
  - `save(input)` 保持现有 `suggestedDocumentName(name, targetLanguage)`，确保输出与输入保持相同扩展名（如 `Budget_2026.xlsx` → `Budget_2026.zh.xlsx`）。

### 2. PDFium 运行时管理层

- **新增 `src/platform/pdfium-native.ts`**：
  - 封装 `PdfiumRuntimeNative` 与 `createModelDownload`（对标 `src/platform/paddle-ocr-native.ts`），导出 `createPdfiumRuntime()`、`canUsePdfium(os)`。

### 3. 会话与 Agent 调度

- **`src/features/document-translation/agent/`（演进 `run.ts`、`recovery.ts`，并拆分 `ai-job.ts` / `ai-tools.ts` / `ai-store.ts`）**：
  - 实现 `createAiDocumentAgentJob(ports)` 对接 `DocumentSession`：
    - 使用 `openAgentStorage` 打开独立 SQLite 数据库与 `pi-durable` `Harness`；
    - 通过 `createAgentModel` 构建当前 AI 预设选中的主视觉模型；
    - 按源格式注册对应可用工具集合（非 PDF 源不注册 `pdf_overlay_page` / `pdf_compile_typst` / `pdf_assemble`，PDF 源不注册 `doc_apply_edits`），并随文档规模动态设 `maxTurns`；
    - 通过 `report_progress` 回调实时推送阶段与页/工作表/幻灯片/章节进度；
    - 任务结束后读取与原格式一致的最终字节并释放 `docHandle`。
- **`src/features/document-translation/session.ts` & `platform.ts`**：
  - 在 `DocumentSessionView` 增加 `supportsAiRoute`、`aiProgress`（`stage`、`unit`、`completed`、`total`）及细分失败码（如未选视觉模型、`missing-pdfium`、`model`、`empty-response`）；
  - 启动前置校验：仅当 `route === "ai"` 且 `file` 为 `.pdf` 时校验 PDFium 就绪；
  - `save()` 在 `route === "ai"` 时按原格式建议名写出字节并记录 `documentHistoryStore`。

### 4. 页面 UI 与双语文案

- **`src/features/document-translation/page.tsx`**：
  - 解析方式下拉框（`testID="document-route"`）在支持 AI 路由时显示“AI 解析”选项（`documentTranslation.routeAi`）；
  - 选择 `"ai"` 时，空态提示显示支持格式 `PDF · DOCX · XLSX · PPTX · MD · TXT`；
  - 方案 A PDFium 下载条：选择 `"ai"` 且尚未选文件或所选为 `.pdf`、且 `pdfium` 为 `missing` / `downloading` / `error` 时，在工作区卡片内展示轻量下载引导条（点击「下载」后实时展示进度与「取消」），**仅在所选文件为 `.pdf` 时禁用「开始翻译」**；
  - 翻译过程中展示动态阶段文案与进度条（兼容页/工作表/幻灯片/章节），支持取消。
- **`locales/en.yml` & `locales/zh-CN.yml`**：
  - 同步添加 `documentTranslation.routeAi`、`emptySubAi`、多格式文件过滤器文案、PDFium 下载/进度/错误文案、AI 模型不支持视觉能力的提示文案及新阶段/单位标签，保持 `AGENTS.md` 要求的简洁无冗余风格。

---

## 七、分阶段实施里程碑（M1–M5）

### M1：PDFium 按需下载与动态加载运行时

- **范围**：`ext/langnext-native/src/pdfium_runtime.rs`、`lib.rs`、`Cargo.toml`、`src/platform/pdfium-native.ts`。
- **交付**：各平台固定版本 `.tgz` 资产清单、分片写入、双 SHA-256 校验、解压与版本目录管理、单线程 PDFium worker 懒加载与 TS 下载控制器。
- **验证**：`mise run test-native -- pdfium_runtime`、`mise run test -- tests/platform/`、`mise run lint-ui`、`mise run check`。

### M2：多格式感知提取、OOXML 无损回写与 PDF 路线 A

- **范围**：`ext/langnext-native/src/ai_document/{mod,source,ooxml_patch,fonts,overlay}.rs`、`document_files.rs`、`app_paths.rs`，集成 `pdfium-render`、`lopdf`、`subsetter`、`calamine`。
- **交付**：`PDF / DOCX / XLSX / PPTX / MD / TXT` 统一探查与 `nodeId` 提取、媒体提取、OOXML 无损原位补丁（DOCX/XLSX/PPTX → 原格式）、PDF 渲染与路线 A 原位覆盖/拼装、`validate_output`。
- **验证**：构造 PDF、XLSX（含公式/合并单元格/多工作表）、DOCX（含页眉页脚/表格/图片）、PPTX（含备注/文本框）测试样本，跑通 `mise run test-native -- ai_document`，验证公式/样式无损保留与输出格式一致性。

### M3：PDF 路线 B 沙箱 Typst 编译器集成与体积校验

- **范围**：`ext/langnext-native/src/ai_document/typst_world.rs`、`Cargo.toml` 引入 `typst` + `typst-pdf`（禁用默认字体包）。
- **交付**：纯内存沙箱 `TypstWorld`（读取虚拟工作区源码与 `assets/` 图像、加载系统 CJK 字体、精确行列诊断报错）、接入 `pdf_compile_typst` 与 `pdf_assemble`。
- **验证**：`mise run test-native -- typst_world`，执行 Release 构建实测对比基线安装包/可执行文件体积增量是否在目标预算（~3.5–6 MB）内。

### M4：`pi-durable` AI 文档 Agent 编排器与全套 Tools

- **范围**：`src/features/document-translation/agent/{ai-job,ai-tools,ai-store}.ts`（以及演进替换 `run.ts`、`recovery.ts` 对应原型约束）。
- **交付**：SQLite 多格式任务与虚拟工作区存储、全部沙箱工具（`doc_inspect`、`doc_extract`、`doc_extract_image`、`pdf_render`、`ocr_region`、`measure_text`、`workspace_file`、`doc_apply_edits`、`pdf_overlay_page`、`pdf_compile_typst`、`pdf_assemble`、`doc_finalize`、`report_progress`）、多模态 `ImageContent` 返回、动态轮次与取消控制、断点恢复。
- **验证**：使用 Mock `pi-ai` 流与真实 `AiDocumentNative` / `MemoryStorage` / `AgentSqliteDatabase` 编写集成测试（覆盖 `PDF → PDF` 路线 A/B/混排、`XLSX → XLSX`、`DOCX → DOCX`、`PPTX → PPTX`、`MD/TXT → MD/TXT`、视觉自检修正、取消与恢复），执行 `mise run test -- tests/features/document-translation`。

### M5：文档翻译页面 “AI 解析” 路由、UI 引导与整体验收

- **范围**：`src/features/document-translation/{route,preferences,session,platform,page}.ts(x)`、`src/platform/document-files.ts`、`src/features/configuration/` 测试补充、`locales/{en,zh-CN}.yml`。
- **交付**：多格式路由切换、“AI 解析”选项、方案 A PDFium 下载条（仅 `.pdf` 阻断启动）、视觉模型能力前置拦截、动态单位进度条、同格式保存与历史记录集成。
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
| **OOXML 跨 Run 样式拆碎与 XML 转义** | DOCX/PPTX 一句话常被拆成多个 `<w:r>` / `<a:r>`，错误替换会丢加粗/颜色或破坏 XML 合法性 | 沿用 `local_document/docx.rs` 验证过的 `GroupBuilder` + 签名对齐策略，在补丁后强制过一遍 `roxmltree::Document::parse` 校验 |
| **Excel 公式与共享字符串误改** | `sharedStrings.xml` 被多处引用或公式单元格含字符串缓存，直接覆盖会连带污染未选单元格或毁坏公式 | 严格跳过含 `<f>` 的单元格；`ooxml_patch.rs` 在需要局部差异修改时自动将共享字符串拆分/转内联，避免副作用 |
| **macOS 公证与动态库签名校验** | Hardened Runtime 开启后，跨 Team ID 或未签名外部 `libpdfium.dylib` 可能被拦截 | 核验 `mac-arm64` dylib ad-hoc 签名有效；若启用公证，提前评估 `disable-library-validation` entitlement 或自有 CI 重签分发 |
| **Windows `pdfium.dll` 文件锁** | 已加载 DLL 无法在运行期原地覆盖升级 | 强制按 `<revision>` 子目录存放，升级写入新目录；启动时在加载前清理已废弃旧目录 |
| **系统极简环境 CJK/数学字体缺失** | PDF 路线 A/B 在个别精简系统上缺字或公式方块 | `fonts.rs` 建立跨平台字体回退链并检测缺字告警；M3 阶段实测评估是否内嵌单个 ~0.8 MB 数学字体 |
| **PDFium 非线程安全** | 多任务或并发渲染崩溃 | `PdfiumRuntimeNative` 强制单线程专属 worker 串行调度 |
| **恶意文档 Prompt Injection** | 文档文本内含诱导指令试图读取宿主机数据或泄露密钥 | 彻底移除 `CodingTools` 与网络/凭证工具；所有工具仅绑定任务局部资源句柄与虚拟工作区 |
| **超长文档上下文爆炸与费用失控** | 大工作簿或长文档易耗尽上下文与预算 | `doc_extract` 强制分片，`pdf_render` 限制 DPI 与单次页数，`maxTurns` 动态限流；二期通过 `delegate_subtask` 隔离上下文 |
