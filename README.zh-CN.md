# Langnext

[English](README.md)

Langnext 是一款围绕独立悬浮「快速翻译」窗口构建的桌面端翻译与查词应用。

## 核心功能

### 模型 AI 翻译与多引擎预设

- **多模型渠道与协议。** 支持接入 OpenAI、Google Gemini、Anthropic、DeepSeek 及自定义兼容端点，涵盖 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 与 Gemini 接口协议。
- **AI 预设与回退链。** 可保存可复用的翻译预设，配置主模型与有序回退模型、温度与最大输出令牌数、用于加速响应的「关闭思考」选项，以及自定义提示词模板（`{{source_language}}`、`{{target_language}}`、`{{text}}`）。
- **传统与自托管引擎。** 可与 DeepL API、自建 DeepLX 服务（独立于 DeepL API）、Google Cloud 翻译及免密钥的 Google 网页翻译（非公开接口，不保证稳定性）搭配使用。
- **多预设同屏对照与自动语种路由。** 在「快速翻译」中并排显示多个已启用预设的译文；语言检测支持按优先级串联多模态模型、Google 与 Google Cloud 备用检测器，并在目标语言设为「自动」时在首要语言与目标语言之间自动双向切换。

### 划词翻译与快速取词

- **独立悬浮窗。** 即使主窗口隐藏，也可在 Windows 通过 `Alt+Shift+D`、在 macOS 通过 `⇧⌘D` 或从系统托盘随时呼出「快速翻译」。
- **跨平台多模式取词。** 在 Windows 与 macOS 上均支持划词快捷键（Windows 默认 `Alt+D`，基于 UI Automation；macOS 默认 `⇧⌘T`，基于辅助功能 API，均支持可选的模拟复制回退）、拖选文本后显示悬浮翻译按钮，以及双击复制快速翻译（Windows 为双击 `Ctrl+C`，macOS 为双击 `⌘C`）。
- **辅读与核对。** 在 Windows 与 macOS 上高亮对应原句与译句。默认使用离线模型 Multilingual E5 Small，也可选择兼容 OpenAI 接口的渠道嵌入模型。确认后，Langnext 会将参与对照的原文和译文发送至所选渠道，可能产生费用。支持 Markdown/纯文本切换与译文回译。

### OCR 截图与图片翻译

- **截图与贴图识别。** 在 Windows（`Alt+S`）与 macOS（`⇧⌘S`）支持通过快捷键或托盘框选屏幕区域识别翻译，也支持直接在「快速翻译」输入框粘贴图片。
- **多通道主备识别。** 按优先级串联内置离线 **PaddleOCR**（`PP-OCRv6 Small`，支持 Windows 与 macOS）、多模态视觉模型、百度 OCR 与 Google Cloud Vision，主通道失败时自动回退至备用通道。

### MDX 本地词典与 AI 词典

- **离线 MDX/MDD 词典。** 支持导入本地 `.mdx` 词典文件或目录，自动加载配套 `.mdd` 资源并在本地建立索引，离线渲染完整 HTML 释义、图片与音频。
- **语境感知 AI 词典。** 通过 AI 模型结合选中词汇及其所在上下文句子生成释义。

### 语音发音

- **云端语音合成。** 通过 **Google Cloud TTS**（支持语音家族、性别偏好、分语言语音覆盖、语速与音高调节）或 **Azure Speech** 按优先级朗读原文、译文与回译。
- **词典原声播放。** 支持直接播放本地 MDX/MDD 词典词条内嵌的发音音频。

### Anki 生词本

- **一键写入牌组。** 通过本地 **AnkiConnect** 将「快速翻译」结果或词典词条（含音标、释义及上下文或例句）直接保存到指定的 **Anki** 牌组与笔记类型。

## 开发与构建

如需从源码构建，请参见 [开发文档](docs/development.md)。

## 许可证

本项目采用 [Apache License 2.0](LICENSE) 许可。内置及按需下载的 OCR 第三方组件与模型声明请参见 [许可证与第三方声明](docs/license.md)。
