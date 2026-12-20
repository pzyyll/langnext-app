import { expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { stat as fsStat, unlink as fsUnlink } from "fs/promises";
import { AiDocumentNative, PdfiumRuntimeNative } from "langnext-native";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { LanguageId } from "../../../../src/framework/languages";
import type { HttpResponseLike } from "../../../../src/services/http";
import {
  AI_DOCUMENT_STREAM_IDLE_TIMEOUT_MS,
  classifyAiDocumentFailure,
  createAiDocumentAgentJob,
  type AiDocumentActivity,
  type AiDocumentExecutionEvent,
  type AiDocumentJobPorts,
  type AiTimelineSnapshot,
} from "../../../../src/features/document-translation/agent/ai-job";
import {
  answerRound,
  lastToolJson,
  scriptedPlannedFetch,
  scriptedPlannedFetchSteps,
  scriptedFetch,
  timelineActivateRound,
  timelineCompleteRound,
  timelineCreateRound,
  timelineUpdateRound,
  toolContentsFor,
  toolRound,
} from "./__tests__/ai-job-harness";
import {
  BRIEF_PPTX_BASE64,
  BUDGET_XLSX_BASE64,
  decodeBase64,
  LETTER_DOCX_BASE64,
  Q3_REPORT_PDF_BASE64,
} from "./__tests__/office-fixtures";

initializeAiModules();

const MODEL_BASE_URL = "https://ai-job-model.example.test/v1";

const VISION_MODEL_FACTS: NonNullable<AiDocumentJobPorts["model"]["modelFacts"]> = {
  capabilities: { text: true, image: true, pdf: false, video: false },
  contextLimit: 128_000,
  maxTokens: 8_192,
  reasoning: false,
  thinkingLevels: [],
  thinkingLevelMap: null,
};

/**
 * The verified PDFium runtime must be staged explicitly before these tests:
 * target/agent-test-data/pdfium-job-data/runtime/pdfium/chromium-8206/pdfium.dll
 * (pinned chromium/8206 release, SHA-256 6cf559f7...; see the acceptance report).
 * Without that prerequisite the two PDF job tests report skipped/blocked instead of failing,
 * and the normal suite stays offline.
 */
const PDFIUM_TEST_DATA_ROOT = "target/agent-test-data/pdfium-job-data";

function pdfiumJobRuntimeReady(): boolean {
  try {
    PdfiumRuntimeNative.setTestDataRoot(PDFIUM_TEST_DATA_ROOT);
    return PdfiumRuntimeNative.modelReady();
  } catch {
    return false;
  }
}

const pdfiumJobTest = pdfiumJobRuntimeReady() ? test : test.skip;

function toolImagePngs(body: string): Uint8Array[] {
  const parsed = JSON.parse(body) as {
    messages?: Array<{ content?: unknown }>;
  };
  const urls: string[] = [];
  for (const message of parsed.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as Array<{
      type?: string;
      image_url?: { url?: string };
    }>) {
      if (part?.type === "image_url" && typeof part.image_url?.url === "string") {
        urls.push(part.image_url.url);
      }
    }
  }
  return urls.map((url) => {
    const prefix = "data:image/png;base64,";
    if (!url.startsWith(prefix)) throw new Error(`unexpected tool image URL: ${url.slice(0, 32)}`);
    return decodeBase64(url.slice(prefix.length));
  });
}

function pngDimensions(png: Uint8Array): { width: number; height: number } {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 24 || signature.some((value, index) => png[index] !== value)) {
    throw new Error("tool image is not a PNG");
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

test("ai document job: translates one line into same-format TXT bytes", async () => {
  const boundary = scriptedPlannedFetch([
    toolRound([
      {
        id: "call-extract",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 1 } },
      },
    ]),
    toolRound([
      {
        id: "call-write",
        name: "workspace_file",
        args: { path: "out.txt", content: "太阳" },
      },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);

  const job = createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun\nMoon\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  });

  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(Array.from(result.bytes)).toEqual(Array.from(new TextEncoder().encode("太阳")));
  expect(result.format).toBe("txt");
  expect(result.targetLanguage).toBe("zh");

  expect(boundary.requests).toHaveLength(6);
  const first = JSON.parse(boundary.requests[0]!.body!) as {
    tools?: Array<{ function: { name: string } }>;
  };
  expect(first.tools?.map((tool) => tool.function.name).sort()).toEqual([
    "doc_extract",
    "doc_finalize",
    "doc_inspect",
    "timeline",
    "workspace_delete",
    "workspace_file",
    "workspace_list",
  ]);
  expect(boundary.requests[0]!.body).not.toContain("Sun");
  expect(boundary.requests[2]!.body).not.toContain("Sun");
  expect(boundary.requests[3]!.body).toContain("Sun");
  expect(boundary.requests[3]!.body).not.toContain("Moon");
});

function jobWith(responses: readonly HttpResponseLike[], extra: Partial<AiDocumentJobPorts> = {}) {
  const boundary = scriptedPlannedFetch(responses);
  const job = createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun\nMoon\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
    ...extra,
  });
  return { job, requests: boundary.requests };
}

test("ai document job: a reply without doc_finalize returns empty-response and no bytes", async () => {
  const { job, requests } = jobWith([answerRound("done")]);
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.cancelled).toBe(false);
  expect(result.code).toBe("empty-response");
  expect("bytes" in result).toBe(false);
  expect(requests).toHaveLength(3);
});

test("ai document job: whitespace-only final output is refused", async () => {
  const { job, requests } = jobWith([
    toolRound([
      { id: "call-write", name: "workspace_file", args: { path: "out.txt", content: " \n\t" } },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe("invalid-output");
  expect("bytes" in result).toBe(false);
  const toolMessageRequest = JSON.parse(requests[4]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  expect(JSON.stringify(toolMessageRequest.messages)).toContain("empty");
});

test("ai document job: the agent receives the validation error and corrects the draft", async () => {
  const { job, requests } = jobWith([
    toolRound([
      {
        id: "call-write-empty",
        name: "workspace_file",
        args: { path: "out.txt", content: " \n\t" },
      },
    ]),
    toolRound([
      {
        id: "call-finalize-empty",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    toolRound([
      { id: "call-write-good", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
    ]),
    toolRound([
      {
        id: "call-finalize-good",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("太阳");
  expect(requests).toHaveLength(7);
  const afterRejected = JSON.parse(requests[4]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const rejectedOutputs = afterRejected.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(rejectedOutputs.some((content) => content.includes("empty"))).toBe(true);
  const finalRequest = JSON.parse(requests[6]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const finalOutputs = finalRequest.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(finalOutputs.some((content) => content.includes('"ok":true'))).toBe(true);
});

function createJobFor(
  name: string,
  bytes: Uint8Array,
  responses: readonly HttpResponseLike[],
  extra: Partial<AiDocumentJobPorts> = {},
) {
  const boundary = scriptedPlannedFetch(responses);
  const job = createAiDocumentAgentJob({
    name,
    bytes,
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
    ...extra,
  });
  return { job, requests: boundary.requests };
}

test("ai document job: doc_inspect returns outline, line count, bounded sample and summary", async () => {
  const lines = [
    "# Getting Started",
    "",
    "Intro paragraph.",
    "",
    "## Installation",
    "",
    "Install it.",
    "",
    ...Array.from(
      { length: 120 },
      (_, index) => `Body line ${index + 1} ${"lorem ipsum ".repeat(5)}`,
    ),
  ];
  const source = `${lines.join("\n")}\n`;
  const { job, requests } = createJobFor("guide.md", new TextEncoder().encode(source), [
    toolRound([{ id: "call-inspect", name: "doc_inspect", args: { includeOutline: true } }]),
    toolRound([
      {
        id: "call-extract",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 1 } },
      },
    ]),
    toolRound([
      { id: "call-write", name: "workspace_file", args: { path: "out.md", content: source } },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.md" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.format).toBe("markdown");

  const inspectContent = toolContentsFor(requests[3]).find((content) =>
    content.includes('"summary"'),
  );
  expect(inspectContent).toBeDefined();
  const inspect = JSON.parse(inspectContent!) as {
    status: string;
    format: string;
    lineCount: number;
    languageSample: string;
    summary: string;
    outline: Array<{ level: number; text: string; line: number }>;
  };
  expect(inspect.status).toBe("ok");
  expect(inspect.format).toBe("markdown");
  expect(inspect.lineCount).toBe(lines.length);
  expect(inspect.outline.map((item) => [item.level, item.text])).toEqual([
    [1, "Getting Started"],
    [2, "Installation"],
  ]);
  expect(inspect.languageSample.length).toBeLessThanOrEqual(1000);
  expect(inspect.languageSample).toContain("Getting Started");
  expect(inspect.summary).toContain(`${lines.length} lines`);

  const extractContent = toolContentsFor(requests[4]).find((content) =>
    content.includes('"nodeId"'),
  );
  expect(extractContent).toBeDefined();
  const extracted = JSON.parse(extractContent!) as {
    status: string;
    slices: Array<{ text: string; lineStart: number; lineEnd: number }>;
  };
  expect(extracted.slices[0]).toMatchObject({
    text: "# Getting Started",
    lineStart: 1,
    lineEnd: 1,
  });
});

test("ai document job: revises a Markdown draft with exact edits and protects its structure", async () => {
  const sourceLines = [
    "---",
    "title: Quick Guide",
    "lang: en",
    "---",
    "",
    "# Getting Started",
    "",
    "Read the [manual](https://example.test/docs/manual) first.",
    "",
    "- item one",
    "  - nested item",
    "",
    "## Installation",
    "",
    "```js",
    "const value = 1;",
    "```",
    "",
    "Hello {{user_name}}, welcome to {{product}}.",
  ];
  const source = `${sourceLines.join("\n")}\n`;
  const draftLines = [
    "---",
    "title: Quick Guide",
    "lang: en",
    "---",
    "",
    "# 初稿",
    "",
    "请先阅读[手册](https://example.test/other) 先。",
    "",
    "- 第一项",
    "  - 嵌套项",
    "",
    "## 安装",
    "",
    "```js",
    "const value = 1;",
    "```",
    "",
    "你好 {{user_name}}，欢迎使用 {{product}}。",
  ];
  const draft = `${draftLines.join("\n")}\n`;
  const oldBlock = ["# 初稿", "", "请先阅读[手册](https://example.test/other) 先。"].join("\n");
  const newBlock = ["# 快速入门", "", "请先阅读[手册](https://example.test/docs/manual)。"].join(
    "\n",
  );
  const expected = draft.replace(oldBlock, newBlock);

  const docEvents: AiDocumentExecutionEvent[] = [];
  const { job, requests } = createJobFor(
    "guide.md",
    new TextEncoder().encode(source),
    [
      toolRound([{ id: "call-inspect", name: "doc_inspect", args: { includeOutline: true } }]),
      toolRound([
        { id: "call-write", name: "workspace_file", args: { path: "out.md", content: draft } },
      ]),
      toolRound([
        {
          id: "call-finalize-invalid",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.md" } },
        },
      ]),
      toolRound([{ id: "call-read", name: "workspace_file", args: { path: "out.md" } }]),
      toolRound([
        {
          id: "call-edit",
          name: "workspace_file",
          args: { path: "out.md", oldText: oldBlock, newText: newBlock },
        },
      ]),
      toolRound([
        {
          id: "call-finalize",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.md" } },
        },
      ]),
      answerRound("done"),
    ],
    { onDocumentEvent: (event) => docEvents.push(event) },
  );

  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.format).toBe("markdown");
  expect(new TextDecoder().decode(result.bytes)).toBe(expected);
  expect(expected).toContain("# 快速入门");
  expect(expected).toContain("  - 嵌套项");
  expect(expected).toContain("```js\nconst value = 1;\n```");
  expect(expected).toContain("{{user_name}}");
  expect(expected).toContain("{{product}}");
  expect(requests).toHaveLength(9);
  expect(
    docEvents.map((event) =>
      event.type === "workspace-write"
        ? `${event.type}:${event.target}:${event.correction}`
        : `${event.type}:${event.operation}`,
    ),
  ).toEqual([
    "workspace-write:candidate-output:false",
    "operation-start:validate-output",
    "operation-rejected:validate-output",
    "workspace-write:candidate-output:true",
    "operation-start:validate-output",
    "operation-succeeded:validate-output",
  ]);

  const inspectContent = toolContentsFor(requests[3]).find((content) =>
    content.includes('"protectedSpans"'),
  );
  expect(inspectContent).toBeDefined();
  const inspect = JSON.parse(inspectContent!) as {
    outline: Array<{ text: string }>;
    protectedSpans: Array<{ kind: string; text: string }>;
  };
  expect(inspect.outline.map((item) => item.text)).toEqual(["Getting Started", "Installation"]);
  const protectedKinds = new Set(inspect.protectedSpans.map((span) => span.kind));
  expect([...protectedKinds].sort()).toEqual([
    "code",
    "frontmatter",
    "indent",
    "link",
    "placeholder",
  ]);
  expect(inspect.protectedSpans.map((span) => span.text)).toContain(
    "https://example.test/docs/manual",
  );
  expect(inspect.protectedSpans.map((span) => span.text)).toContain("{{user_name}}");

  const rejected = toolContentsFor(requests[5]).find((content) =>
    content.includes("link destination"),
  );
  expect(rejected).toBeDefined();
  const readBack = toolContentsFor(requests[6]).find((content) => content.includes("# 初稿"));
  expect(readBack).toBeDefined();
  const edited = toolContentsFor(requests[7]).find((content) => content.includes("lineRange"));
  expect(edited).toBeDefined();
});

test("ai document job: lists and deletes a glossary beside the draft without losing the draft", async () => {
  const source = "# Guide\n\nHello.\n";
  const draft = "# 指南\n\n你好。\n";
  const { job, requests } = createJobFor("guide.md", new TextEncoder().encode(source), [
    toolRound([
      { id: "call-write-draft", name: "workspace_file", args: { path: "out.md", content: draft } },
    ]),
    toolRound([
      {
        id: "call-write-glossary",
        name: "workspace_file",
        args: { path: "glossary.json", content: '{"Guide":"指南"}\n' },
      },
    ]),
    toolRound([{ id: "call-list-1", name: "workspace_list", args: {} }]),
    toolRound([{ id: "call-delete", name: "workspace_delete", args: { path: "glossary.json" } }]),
    toolRound([{ id: "call-list-2", name: "workspace_list", args: {} }]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.md" } },
      },
    ]),
    answerRound("done"),
  ]);

  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe(draft);
  expect(requests).toHaveLength(9);

  const firstList = toolContentsFor(requests[5]).at(-1);
  expect(firstList).toBeDefined();
  const listed = JSON.parse(firstList!) as {
    files: Array<{ path: string; byteLength: number }>;
  };
  expect(listed.files.map((file) => file.path)).toEqual(["glossary.json", "out.md"]);
  expect(listed.files.every((file) => file.byteLength > 0)).toBe(true);

  const deleted = toolContentsFor(requests[6]).at(-1);
  expect(deleted).toBeDefined();
  expect(JSON.parse(deleted!)).toMatchObject({ ok: true, path: "glossary.json" });

  const secondList = toolContentsFor(requests[7]).at(-1);
  expect(secondList).toBeDefined();
  expect(JSON.parse(secondList!)).toMatchObject({
    files: [{ path: "out.md" }],
  });
  const finalized = toolContentsFor(requests[8]).at(-1);
  expect(finalized).toBeDefined();
  expect(JSON.parse(finalized!)).toMatchObject({ ok: true, format: "markdown" });
});

function utf16leWithBom(text: string): Uint8Array {
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = 0xff;
  bytes[1] = 0xfe;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    bytes[2 + index * 2] = unit & 0xff;
    bytes[3 + index * 2] = (unit >>> 8) & 0xff;
  }
  return bytes;
}

function txtTranslationFlow(content: string, rangeEnd = 1): HttpResponseLike[] {
  return [
    toolRound([
      {
        id: "call-extract",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: rangeEnd } },
      },
    ]),
    toolRound([{ id: "call-write", name: "workspace_file", args: { path: "out.txt", content } }]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ];
}

test("ai document job: preserves UTF-16LE BOM and CRLF on text export", async () => {
  const source = utf16leWithBom("Sun\r\nMoon\r\n");
  const { job, requests } = createJobFor("sun.txt", source, txtTranslationFlow("太阳\n月亮\n", 2));
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const expected = utf16leWithBom("太阳\r\n月亮\r\n");
  expect(Array.from(result.bytes)).toEqual(Array.from(expected));
  const extractContent = toolContentsFor(requests[3]).at(-1);
  expect(extractContent).toContain("Sun");
  expect(extractContent).toContain("Moon");
});

test("ai document job: keeps UTF-8 BOM state and LF newlines on export", async () => {
  const encoder = new TextEncoder();
  const body = encoder.encode("太阳\n月亮\n");
  const withBom = new Uint8Array(3 + body.length);
  withBom.set([0xef, 0xbb, 0xbf]);
  withBom.set(body, 3);
  const noBomSource = encoder.encode("Sun\nMoon\n");
  const bomSource = new Uint8Array(3 + noBomSource.length);
  bomSource.set([0xef, 0xbb, 0xbf]);
  bomSource.set(noBomSource, 3);

  const withBomJob = createJobFor("bom.txt", bomSource, txtTranslationFlow("太阳\n月亮\n", 2));
  const bomResult = await withBomJob.job.start();
  expect(bomResult.ok).toBe(true);
  if (!bomResult.ok) return;
  expect(Array.from(bomResult.bytes)).toEqual(Array.from(withBom));

  const plainJob = createJobFor("plain.txt", noBomSource, txtTranslationFlow("太阳\n月亮\n", 2));
  const plainResult = await plainJob.job.start();
  expect(plainResult.ok).toBe(true);
  if (!plainResult.ok) return;
  expect(Array.from(plainResult.bytes)).toEqual(Array.from(body));
  expect(plainResult.bytes[0]).not.toBe(0xef);
});

test("ai document job: finishes two ranges and a review across successive tool rounds", async () => {
  const source = "Alpha\nBeta\n";
  const { job, requests } = createJobFor("book.txt", new TextEncoder().encode(source), [
    toolRound([
      { id: "call-extract-1", name: "doc_extract", args: { lineRange: { start: 1, end: 1 } } },
    ]),
    toolRound([
      {
        id: "call-write-1",
        name: "workspace_file",
        args: { path: "out.txt", content: "初稿一\n第二行" },
      },
    ]),
    toolRound([
      { id: "call-extract-2", name: "doc_extract", args: { lineRange: { start: 2, end: 2 } } },
    ]),
    toolRound([
      {
        id: "call-write-2",
        name: "workspace_file",
        args: { path: "out.txt", content: "第一行\n第二行" },
      },
    ]),
    toolRound([{ id: "call-read", name: "workspace_file", args: { path: "out.txt" } }]),
    toolRound([
      {
        id: "call-edit",
        name: "workspace_file",
        args: { path: "out.txt", oldText: "第二行", newText: "第二行修订" },
      },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);

  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("第一行\n第二行修订");
  expect(requests).toHaveLength(10);
  const secondExtract = toolContentsFor(requests[5]).at(-1);
  expect(secondExtract).toContain("Beta");
  expect(secondExtract).not.toContain("Alpha");
  const reviewed = toolContentsFor(requests[7]).at(-1);
  expect(reviewed).toContain("第一行\\n第二行");
});

test("ai document job: completes more than twelve tool rounds without a turn limit", async () => {
  const repeated = Array.from({ length: 13 }, (_, index) =>
    toolRound([
      {
        id: `call-loop-${index}`,
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 1 } },
      },
    ]),
  );
  const { job, requests } = createJobFor("loop.txt", new TextEncoder().encode("Sun\n"), [
    ...repeated,
    toolRound([
      { id: "call-write", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("太阳");
  expect(requests).toHaveLength(18);
});

test("ai document job: caps requested extraction ranges and slice sizes", async () => {
  const lines = Array.from(
    { length: 1500 },
    (_, index) => `Line ${index + 1} ${"word ".repeat(20)}`,
  );
  const source = `${lines.join("\n")}\n`;
  const { job, requests } = createJobFor("long.txt", new TextEncoder().encode(source), [
    toolRound([
      {
        id: "call-wide",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 5000 } },
      },
    ]),
    toolRound([
      {
        id: "call-zero",
        name: "doc_extract",
        args: { lineRange: { start: 0, end: 1 } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await job.start();
  expect(result.ok).toBe(false);
  const bounded = JSON.parse(toolContentsFor(requests[3]).at(-1)!) as {
    status: string;
    slices: Array<{ lineEnd: number; hasMore: boolean; text: string }>;
  };
  expect(bounded.status).toBe("ok");
  expect(bounded.slices[0]!.lineEnd).toBeLessThanOrEqual(200);
  expect(bounded.slices[0]!.hasMore).toBe(true);
  expect(new TextEncoder().encode(bounded.slices[0]!.text).byteLength).toBeLessThanOrEqual(
    64 * 1024,
  );
  const invalid = toolContentsFor(requests[4]).at(-1);
  expect(invalid).toContain("lineRange.start");
});

test("ai document job: uses one Timeline tool and accepts different plans for the same format", async () => {
  const firstSteps = [
    { id: "labels", title: "Translate workbook labels" },
    { id: "check", title: "Check formulas and produce the workbook" },
  ];
  const secondSteps = [
    { id: "columns", title: "Translate contact headers" },
    { id: "details", title: "Preserve names and addresses" },
    { id: "output", title: "Check contacts and generate the workbook" },
  ];
  const firstBoundary = scriptedFetch([timelineCreateRound(firstSteps), answerRound("done")]);
  const firstSnapshots: AiTimelineSnapshot[] = [];
  const first = createAiDocumentAgentJob({
    name: "Budget_2026.xlsx",
    bytes: await officeFixture("Budget_2026.xlsx"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: firstBoundary.fetchImpl,
    },
    onTimeline: (snapshot) => firstSnapshots.push(snapshot),
  });
  const firstResult = await first.start();
  expect(firstResult.ok).toBe(false);
  if (!firstResult.ok) expect(firstResult.code).toBe("empty-response");
  const firstRequest = JSON.parse(firstBoundary.requests[0]!.body!) as {
    tools?: Array<{ function: { name: string; description?: string } }>;
    messages?: Array<{ role?: string; content?: unknown }>;
  };
  const toolNames = firstRequest.tools?.map((tool) => tool.function.name) ?? [];
  expect(toolNames).toContain("timeline");
  expect(toolNames).not.toContain("report_progress");
  const timelineTool = firstRequest.tools?.find((tool) => tool.function.name === "timeline");
  expect(timelineTool?.function.description).toContain("Current UI language: English (en)");
  const prompt = String(
    firstRequest.messages?.find((message) => message.role === "user")?.content ?? "",
  );
  expect(prompt).toContain('timeline action "create"');
  expect(prompt).toContain("wait for acceptance");
  expect(prompt).toContain("Request generic task titles without source quotations");
  expect(prompt).toContain("Translate the document itself into zh");
  expect(firstSnapshots).toHaveLength(1);
  expect(firstSnapshots[0]!.steps.map((step) => [step.id, step.title, step.status])).toEqual([
    ["labels", "Translate workbook labels", "pending"],
    ["check", "Check formulas and produce the workbook", "pending"],
  ]);
  expect(firstSnapshots[0]!.currentId).toBeNull();
  expect(Object.isFrozen(firstSnapshots[0]!)).toBe(true);
  expect(Object.isFrozen(firstSnapshots[0]!.steps[0])).toBe(true);
  expect(toolContentsFor(firstBoundary.requests[1]).at(-1)).toContain(
    '"title":"Translate workbook labels"',
  );

  const secondBoundary = scriptedFetch([timelineCreateRound(secondSteps), answerRound("done")]);
  const secondSnapshots: AiTimelineSnapshot[] = [];
  await createAiDocumentAgentJob({
    name: "Supplier_Contacts.xlsx",
    bytes: await officeFixture("Budget_2026.xlsx"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: secondBoundary.fetchImpl,
    },
    onTimeline: (snapshot) => secondSnapshots.push(snapshot),
  }).start();
  expect(secondSnapshots[0]!.steps.map((step) => step.title)).toEqual(
    secondSteps.map((step) => step.title),
  );
  expect(secondSnapshots[0]!.steps.map((step) => step.title)).not.toEqual(
    firstSnapshots[0]!.steps.map((step) => step.title),
  );
});

test("ai document job: accepts activation, notes, counts, completion, and host final settlement", async () => {
  const boundary = scriptedFetch([
    timelineCreateRound([
      { id: "labels", title: "Align speaker labels" },
      { id: "output", title: "Write and validate translated text" },
    ]),
    timelineActivateRound("labels", {
      note: "Aligning speaker labels",
      progress: { unit: "section", completed: 1, total: 2 },
    }),
    toolRound([
      {
        id: "call-write",
        name: "workspace_file",
        args: { path: "out.txt", content: "太阳\n月亮\n" },
      },
    ]),
    timelineCompleteRound("labels"),
    timelineActivateRound("output"),
    timelineUpdateRound("output", {
      progress: { unit: "section", completed: 2, total: 2 },
    }),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const snapshots: AiTimelineSnapshot[] = [];
  const events: AiDocumentExecutionEvent[] = [];
  const job = createAiDocumentAgentJob({
    name: "life.txt",
    bytes: new TextEncoder().encode("Sun\nMoon\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
    onDocumentEvent: (event) => events.push(event),
    onTimeline: (snapshot) => snapshots.push(snapshot),
  });
  const result = await job.start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("太阳\n月亮\n");
  expect(snapshots.map((snapshot) => snapshot.currentId)).toEqual([
    null,
    "labels",
    null,
    "output",
    "output",
    null,
  ]);
  expect(snapshots[0]!.nextAction).toBe("start");
  expect(snapshots[1]!.steps[0]).toMatchObject({
    status: "in_progress",
    note: "Aligning speaker labels",
    progress: { unit: "section", completed: 1, total: 2 },
  });
  expect(snapshots[1]!.nextAction).toBe("update");
  expect(snapshots[2]!.steps[0]!.status).toBe("completed");
  expect(snapshots[3]!.steps[1]).toMatchObject({
    status: "in_progress",
    note: null,
    progress: null,
  });
  expect(snapshots[3]!.nextAction).toBe("finalize");
  expect(snapshots[4]!.steps[1]!.progress).toEqual({
    unit: "section",
    completed: 2,
    total: 2,
  });
  expect(snapshots[5]!.steps.map((step) => step.status)).toEqual(["completed", "completed"]);
  expect(snapshots[5]!.nextAction).toBe("none");
  expect(
    events.map((event) =>
      event.type === "workspace-write"
        ? `${event.type}:${event.target}:${event.correction}`
        : `${event.type}:${event.operation}`,
    ),
  ).toEqual([
    "workspace-write:candidate-output:false",
    "operation-start:validate-output",
    "operation-succeeded:validate-output",
  ]);
  expect(events.map((event) => event.stepId)).toEqual(["labels", "output", "output"]);
});

test("ai document job: rejects invalid Timeline calls with corrections without changing state", async () => {
  const boundary = scriptedFetch([
    timelineCreateRound([]),
    timelineCreateRound([
      { id: "a", title: "One" },
      { id: "a", title: "Two" },
    ]),
    toolRound([
      {
        id: "call-bad-title",
        name: "timeline",
        args: {
          action: "create",
          uiLocale: "en",
          steps: [{ id: "a", title: "Bad\nTitle" }],
        },
      } as never,
    ]),
    timelineCreateRound([
      { id: "a", title: "First" },
      { id: "b", title: "Second" },
    ]),
    timelineUpdateRound("c", { status: "in_progress" }),
    timelineUpdateRound("b", { status: "in_progress" }),
    timelineCompleteRound("a"),
    timelineActivateRound("a", {
      note: "Working",
      progress: { unit: "section", completed: 2, total: 4 },
    }),
    timelineUpdateRound("a", { progress: { unit: "section", completed: 1, total: 4 } }),
    timelineUpdateRound("a", { progress: { unit: "page", completed: 2, total: 4 } }),
    timelineUpdateRound("a", { progress: { unit: "section", completed: 2, total: 5 } }),
    timelineUpdateRound("b", { status: "in_progress" }),
    timelineCompleteRound("a"),
    timelineActivateRound("b"),
    timelineCompleteRound("b"),
    timelineUpdateRound("a", { status: "completed", note: "Again" }),
    toolRound([
      {
        id: "call-update-extra",
        name: "timeline",
        args: {
          action: "update",
          uiLocale: "en",
          stepId: "b",
          status: "in_progress",
          extra: true,
        },
      } as never,
    ]),
    timelineUpdateRound("b", { note: "中文", uiLocale: "zh-CN" }),
    timelineCreateRound([{ id: "c", title: "Replacement" }]),
    timelineCreateRound(
      [
        { id: "a", title: "First" },
        { id: "b", title: "Second" },
      ],
      { id: "call-replay-create" },
    ),
    answerRound("done"),
  ]);
  const snapshots: AiTimelineSnapshot[] = [];
  const job = createAiDocumentAgentJob({
    name: "validate.txt",
    bytes: new TextEncoder().encode("Sun\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
    onTimeline: (snapshot) => snapshots.push(snapshot),
  });
  await job.start();

  const toolText = (requestIndex: number) =>
    toolContentsFor(boundary.requests[requestIndex]).at(-1) ?? "";
  expect(toolText(1)).toContain("between 1 and 24");
  expect(toolText(2)).toContain("unique");
  expect(toolText(3)).toContain("plain, single-line");
  expect(toolText(5)).toContain("Unknown Timeline step id");
  expect(toolText(5)).toContain("Current step: none");
  expect(toolText(6)).toContain("first pending");
  expect(toolText(7)).toContain("Activate the next pending step");
  expect(toolText(9)).toContain("cannot decrease");
  expect(toolText(10)).toContain("change progress units");
  expect(toolText(11)).toContain("change its progress total");
  expect(toolText(12)).toContain("already active");
  expect(toolText(15)).toContain("final Timeline step cannot be completed");
  expect(toolText(16)).toContain("Completed Timeline steps are immutable");
  expect(toolText(17)).toContain("unknown field");
  expect(toolText(18)).toContain("English (en)");
  expect(toolText(18)).toContain('uiLocale "en"');
  expect(toolText(19)).toContain("cannot be replaced");
  expect(toolText(20)).toContain('"action":"create"');
  expect(snapshots).toHaveLength(4);
  expect(snapshots.map((snapshot) => snapshot.currentId)).toEqual([null, "a", null, "b"]);
  expect(snapshots[3]!.steps.map((step) => step.status)).toEqual(["completed", "in_progress"]);
});

async function fsExists(path: string): Promise<boolean> {
  try {
    await fsStat(path);
    return true;
  } catch {
    return false;
  }
}

async function removeFile(path: string): Promise<void> {
  await fsUnlink(path).catch(() => undefined);
}

async function officeFixture(name: string): Promise<Uint8Array> {
  if (name === "letter.docx") return decodeBase64(LETTER_DOCX_BASE64);
  if (name === "Budget_2026.xlsx") return decodeBase64(BUDGET_XLSX_BASE64);
  if (name === "brief.pptx") return decodeBase64(BRIEF_PPTX_BASE64);
  throw new Error(`unknown fixture ${name}`);
}

function officeJob(
  fetchImpl: AiDocumentJobPorts["model"]["fetchImpl"],
  name: string,
  bytes: Uint8Array,
  extra: Partial<AiDocumentJobPorts> = {},
  modelOverrides: Partial<AiDocumentJobPorts["model"]> = {},
) {
  return createAiDocumentAgentJob({
    name,
    bytes,
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl,
      ...modelOverrides,
    },
    ...extra,
  });
}

test("ai document job: requires a prior planning round and active final row before output", async () => {
  const boundary = scriptedFetch([
    toolRound([
      {
        id: "plan",
        name: "timeline",
        args: {
          action: "create",
          uiLocale: "en",
          steps: [
            { id: "draft", title: "Draft the translation" },
            { id: "output", title: "Write the final output" },
          ],
        },
      },
      {
        id: "activate",
        name: "timeline",
        args: {
          action: "update",
          uiLocale: "en",
          stepId: "draft",
          status: "in_progress",
        },
      },
      {
        id: "write-bundled",
        name: "workspace_file",
        args: { path: "out.txt", content: "太阳" },
      },
    ]),
    toolRound([{ id: "read-bundled", name: "workspace_file", args: { path: "out.txt" } }]),
    toolRound([
      {
        id: "finalize-early",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await createAiDocumentAgentJob({
    name: "gate.txt",
    bytes: new TextEncoder().encode("Sun\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  }).start();
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.code).toBe("empty-response");
  const firstRound = toolContentsFor(boundary.requests[1]);
  expect(firstRound.some((content) => content.includes('"title":"Draft the translation"'))).toBe(
    true,
  );
  expect(
    firstRound.some((content) =>
      content.includes("wait for the next request before using this tool"),
    ),
  ).toBe(true);
  expect(toolContentsFor(boundary.requests[2]).at(-1)).toContain("workspace file does not exist");
  expect(toolContentsFor(boundary.requests[3]).at(-1)).toContain("active final Timeline step");

  const unplanned = scriptedFetch([answerRound("done")]);
  const missing = await createAiDocumentAgentJob({
    name: "unplanned.txt",
    bytes: new TextEncoder().encode("Sun\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: unplanned.fetchImpl,
    },
  }).start();
  expect(missing.ok).toBe(false);
  if (!missing.ok) expect(missing.code).toBe("timeline-required");
  expect(unplanned.requests).toHaveLength(1);
});

test("ai document job: allows source inspection before planning and publishes after activation", async () => {
  const boundary = scriptedFetch([
    toolRound([
      { id: "inspect-before", name: "doc_inspect", args: {} },
      { id: "extract-before", name: "doc_extract", args: { lineRange: { start: 1, end: 1 } } },
    ]),
    timelineCreateRound([{ id: "work", title: "Translate the document" }]),
    timelineActivateRound("work"),
    toolRound([
      { id: "write", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
    ]),
    toolRound([
      {
        id: "finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await createAiDocumentAgentJob({
    name: "reads.txt",
    bytes: new TextEncoder().encode("Sun\n"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  }).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(new TextDecoder().decode(result.bytes)).toBe("太阳");
  expect(toolContentsFor(boundary.requests[1]).at(-1)).toContain('"slices"');
});
test("ai document job: delivers a DOCX in two batches and reopens both edits", async () => {
  const letter = await officeFixture("letter.docx");
  let headerDraftId = "";
  const boundary = scriptedPlannedFetchSteps([
    () =>
      toolRound([{ id: "call-header", name: "doc_extract", args: { part: "word/header1.xml" } }]),
    () =>
      toolRound([
        {
          id: "call-edit-header",
          name: "doc_apply_edits",
          args: {
            textEdits: [
              {
                nodeId: "docx:word/header1.xml:1:1",
                translatedText: "季度报告页眉",
              },
            ],
          },
        },
      ]),
    (requests) => {
      const edited = lastToolJson(requests.at(-1));
      expect(edited.ok).toBe(true);
      expect(edited.appliedCount).toBe(1);
      headerDraftId = String(edited.draftId);
      return toolRound([
        {
          id: "call-body",
          name: "doc_extract",
          args: { part: "word/document.xml" },
        },
      ]);
    },
    () => {
      return toolRound([
        {
          id: "call-edit-table",
          name: "doc_apply_edits",
          args: {
            baseDraftId: headerDraftId,
            textEdits: [
              {
                nodeId: "docx:word/document.xml:3:1",
                translatedText: "支持计划",
              },
            ],
          },
        },
      ]);
    },
    (requests) => {
      const draft = lastToolJson(requests.at(-1));
      expect(draft.ok).toBe(true);
      expect(draft.appliedCount).toBe(1);
      return toolRound([
        {
          id: "call-finalize-office",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: String(draft.draftId) } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const events: AiDocumentExecutionEvent[] = [];
  const result = await officeJob(boundary.fetchImpl, "letter.docx", letter, {
    onDocumentEvent: (event) => events.push(event),
  }).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.format).toBe("docx");
  expect(result.bytes.byteLength).toBeGreaterThan(100);

  const validated = await AiDocumentNative.validateOutput("docx", result.bytes);
  expect(validated.ok).toBe(true);
  const reopened = await AiDocumentNative.openSource("letter.docx", result.bytes);
  expect(reopened.status).toBe("ready");
  const handle = reopened.docHandle!;
  try {
    const header = await AiDocumentNative.extract(handle, {
      part: "word/header1.xml",
      blockRange: { start: 1, end: 1 },
    });
    expect(header.slices[0]?.text).toBe("季度报告页眉");
    const body = await AiDocumentNative.extract(handle, { part: "word/document.xml" });
    const texts = body.slices.map((slice) => slice.text);
    expect(texts).toContain("支持计划");
    expect(texts).toContain("Research & Development");
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
  expect(
    events.map((event) =>
      event.type === "workspace-write"
        ? `${event.type}:${event.target}`
        : `${event.type}:${event.operation}`,
    ),
  ).toEqual([
    "operation-start:apply-edits",
    "operation-succeeded:apply-edits",
    "operation-start:apply-edits",
    "operation-succeeded:apply-edits",
    "operation-start:validate-output",
    "operation-succeeded:validate-output",
  ]);
  expect(boundary.requests).toHaveLength(8);
});

test("ai document job: updates workbook layout with renames and column widths", async () => {
  const workbook = await officeFixture("Budget_2026.xlsx");
  const boundary = scriptedPlannedFetchSteps([
    () => toolRound([{ id: "call-inspect-sheet", name: "doc_inspect", args: {} }]),
    () =>
      toolRound([
        {
          id: "call-sheet-cells",
          name: "doc_extract",
          args: { sheetRange: "Plan!A1:C2" },
        },
      ]),
    (requests) => {
      const inspect = lastToolJson(requests[3]) as {
        sheets?: Array<{ name: string }>;
      };
      expect(inspect.sheets?.map((sheet) => sheet.name)).toEqual(["Plan", "Archive", "Notes"]);
      const cells = lastToolJson(requests.at(-1)) as {
        slices?: Array<{ cell?: string; text: string; hasFormula?: boolean }>;
      };
      expect(cells.slices?.find((slice) => slice.cell === "C2")?.hasFormula).toBe(true);
      return toolRound([
        {
          id: "call-layout",
          name: "doc_apply_edits",
          args: {
            textEdits: [
              { nodeId: "xlsx:1:A1", translatedText: "成本" },
              { nodeId: "xlsx:1:C2", translatedText: "99" },
            ],
            sheetRenames: [{ sheetId: "3", name: "说明" }],
            colWidths: [{ sheetId: "3", column: "B", width: 24 }],
          },
        },
      ]);
    },
    (requests) => {
      const draft = lastToolJson(requests.at(-1));
      expect(draft.appliedCount).toBe(3);
      expect(draft.skippedFormulaCount).toBe(1);
      return toolRound([
        {
          id: "call-finalize-sheet",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: String(draft.draftId) } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const result = await officeJob(boundary.fetchImpl, "Budget_2026.xlsx", workbook).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const reopened = await AiDocumentNative.openSource("Budget_2026.xlsx", result.bytes);
  expect(reopened.status).toBe("ready");
  const handle = reopened.docHandle!;
  try {
    const inspect = await AiDocumentNative.inspect(handle, {});
    const notes = inspect.sheets.find((sheet) => sheet.id === "3");
    expect(notes?.name).toBe("说明");
    expect(notes?.columnWidths).toContain("B=24.00");
    const plan = await AiDocumentNative.extract(handle, { sheetRange: "Plan!A1:A1" });
    expect(plan.slices[0]?.text).toBe("成本");
    const archive = await AiDocumentNative.extract(handle, { sheetRange: "Archive!A1:A1" });
    expect(archive.slices[0]?.text).toBe("Cost");
    const formula = await AiDocumentNative.extract(handle, { sheetRange: "Plan!C2:C2" });
    expect(formula.slices[0]).toMatchObject({ text: "30", hasFormula: true });
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
});

test("ai document job: measures a PPTX title and applies the computed font scale", async () => {
  const deck = await officeFixture("brief.pptx");
  let measuredScale = 0;
  const boundary = scriptedPlannedFetchSteps([
    () => toolRound([{ id: "call-deck", name: "doc_extract", args: {} }]),
    (requests) => {
      const deckNodes = lastToolJson(requests.at(-1)) as {
        slices?: Array<{
          nodeId: string;
          text: string;
          fontSize?: number;
          width?: number;
          height?: number;
        }>;
      };
      const title = deckNodes.slices?.find((slice) => slice.text === "Quarterly Brief");
      expect(title?.fontSize).toBe(32);
      expect(title?.width).toBe(360);
      expect(title?.height).toBe(72);
      return toolRound([
        {
          id: "call-measure",
          name: "measure_text",
          args: {
            items: [
              {
                id: "title",
                text: "季度财务报告与全年展望",
                fontSize: 32,
                width: 180,
                height: 72,
                minSize: 12,
              },
            ],
          },
        },
      ]);
    },
    (requests) => {
      const measured = lastToolJson(requests.at(-1)) as {
        items?: Array<{ fit: boolean; suggestedSize: number; overflowRatio: number }>;
      };
      const item = measured.items?.[0];
      expect(item?.fit).toBe(false);
      expect(item?.overflowRatio).toBeGreaterThan(1);
      measuredScale = (item?.suggestedSize ?? 16) / 32;
      expect(item?.suggestedSize).toBeLessThan(32);
      return toolRound([
        {
          id: "call-fit-title",
          name: "doc_apply_edits",
          args: {
            textEdits: [
              {
                nodeId: "pptx:ppt/slides/slide1.xml:1:1",
                translatedText: "季度简报",
                fontScale: measuredScale,
              },
            ],
          },
        },
      ]);
    },
    (requests) => {
      const draft = lastToolJson(requests.at(-1));
      expect(draft.ok).toBe(true);
      expect(draft.appliedCount).toBe(1);
      return toolRound([
        {
          id: "call-finalize-deck",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: String(draft.draftId) } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const result = await officeJob(boundary.fetchImpl, "brief.pptx", deck).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.format).toBe("pptx");
  expect(measuredScale).toBeLessThan(1);
  const reopened = await AiDocumentNative.openSource("brief.pptx", result.bytes);
  const handle = reopened.docHandle!;
  try {
    const extracted = await AiDocumentNative.extract(handle, {});
    const title = extracted.slices.find((slice) => slice.text === "季度简报");
    expect(title?.fontSize).toBeLessThan(32);
    expect(title?.fontSize).toBeGreaterThan(0);
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
});

test("ai document job: replaces one embedded screenshot with a composed asset", async () => {
  const letter = await officeFixture("letter.docx");
  const original = await AiDocumentNative.openSource("letter.docx", letter);
  const originalHandle = original.docHandle!;
  const before = await AiDocumentNative.extractImage(originalHandle, "word/media/image1.png");
  AiDocumentNative.releaseSource(originalHandle);
  expect(before.ok).toBe(true);
  expect(before.width).toBe(240);

  const boundary = scriptedPlannedFetchSteps([
    () => toolRound([{ id: "call-inspect-doc", name: "doc_inspect", args: {} }]),
    () =>
      toolRound([
        {
          id: "call-extract-image",
          name: "doc_extract_image",
          args: { source: "input", imageId: "word/media/image1.png" },
        },
      ]),
    (requests) => {
      const extract = lastToolJson(requests.at(-1));
      expect(extract.ok).toBe(true);
      expect(extract.width).toBe(240);
      return toolRound([
        {
          id: "call-compose-image",
          name: "doc_compose_image",
          args: {
            assetId: String(extract.assetId),
            regions: [{ id: "r1", text: "译", left: 10, top: 10, width: 100, height: 40 }],
          },
        },
      ]);
    },
    (requests) => {
      const composed = lastToolJson(requests.at(-1));
      expect(composed.ok).toBe(true);
      expect(composed.width).toBe(240);
      return toolRound([
        {
          id: "call-replace-image",
          name: "doc_apply_edits",
          args: {
            imageReplacements: [
              { imageId: "word/media/image1.png", assetId: String(composed.assetId) },
            ],
          },
        },
      ]);
    },
    (requests) => {
      const draft = lastToolJson(requests.at(-1));
      expect(draft.ok).toBe(true);
      expect(draft.appliedCount).toBe(1);
      return toolRound([
        {
          id: "call-finalize-image",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: String(draft.draftId) } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const result = await officeJob(boundary.fetchImpl, "letter.docx", letter).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  const reopened = await AiDocumentNative.openSource("letter.docx", result.bytes);
  const handle = reopened.docHandle!;
  try {
    const after = await AiDocumentNative.extractImage(handle, "word/media/image1.png");
    expect(after.ok).toBe(true);
    expect(after.bytes).not.toEqual(before.bytes);
    expect(after.width).toBe(240);
    expect(after.mimeType).toBe("image/png");
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
});

test("ai document job: rejects a foreign draft and exposes no PDF tools on Office input", async () => {
  const letter = await officeFixture("letter.docx");
  const databasePath = `${process.dataDir ?? "target/agent-test-data"}/ai-office-${crypto.randomUUID()}.sqlite3`;
  try {
    const firstBoundary = scriptedPlannedFetchSteps([
      () => toolRound([{ id: "call-inspect-doc", name: "doc_inspect", args: {} }]),
      () =>
        toolRound([
          {
            id: "call-edit-own",
            name: "doc_apply_edits",
            args: {
              textEdits: [{ nodeId: "docx:word/document.xml:1:1", translatedText: "研发 & 支持" }],
            },
          },
        ]),
      (requests) => {
        const draft = lastToolJson(requests.at(-1));
        return toolRound([
          {
            id: "call-finalize-own",
            name: "doc_finalize",
            args: { source: { kind: "draft", draftId: String(draft.draftId) } },
          },
        ]);
      },
      answerRound("done"),
    ]);
    const first = await officeJob(firstBoundary.fetchImpl, "letter.docx", letter, {
      databasePath,
    }).start();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const ownDraftId = String(lastToolJson(firstBoundary.requests[4]).draftId);

    const foreignBoundary = scriptedPlannedFetchSteps([
      (requests) => {
        const firstBody = JSON.parse(requests[0]!.body!) as {
          tools?: Array<{ function: { name: string } }>;
        };
        const names = firstBody.tools?.map((tool) => tool.function.name) ?? [];
        expect(names).toContain("doc_apply_edits");
        expect(names).toContain("measure_text");
        expect(names).toContain("doc_extract_image");
        expect(names).toContain("doc_compose_image");
        expect(names.some((name) => name.toLowerCase().includes("pdf"))).toBe(false);
        return toolRound([
          {
            id: "call-foreign-draft",
            name: "doc_apply_edits",
            args: { baseDraftId: ownDraftId, textEdits: [] },
          },
        ]);
      },
      () =>
        toolRound([
          {
            id: "call-foreign-finalize",
            name: "doc_finalize",
            args: { source: { kind: "draft", draftId: ownDraftId } },
          },
        ]),
      answerRound("done"),
    ]);
    const foreign = await officeJob(foreignBoundary.fetchImpl, "letter.docx", letter, {
      databasePath,
      targetLanguage: "ja" as LanguageId,
    }).start();
    expect(foreign.ok).toBe(false);
    if (foreign.ok) return;
    expect("bytes" in foreign).toBe(false);
    expect(toolContentsFor(foreignBoundary.requests[3]).at(-1)).toContain("draft is not available");
    expect(toolContentsFor(foreignBoundary.requests[4]).at(-1)).toContain(
      "source is not available",
    );
    expect(toolContentsFor(foreignBoundary.requests[3]).at(-1)).not.toContain("Research");
  } finally {
    for (const suffix of ["", "-wal", "-shm"]) {
      const path = `${databasePath}${suffix}`;
      if (await fsExists(path)) await removeFile(path);
    }
  }
});

pdfiumJobTest(
  "ai document job: previews PDFs with scoped tools and finalizes the corrected overlay draft",
  async () => {
    PdfiumRuntimeNative.setTestDataRoot(PDFIUM_TEST_DATA_ROOT);
    expect(PdfiumRuntimeNative.modelReady()).toBe(true);
    const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
    let firstDraft = "";
    let correctedDraftId = "";
    const boundary = scriptedPlannedFetchSteps([
      () => toolRound([{ id: "call-pdf-inspect", name: "doc_inspect", args: {} }]),
      (requests) => {
        const tools =
          (
            JSON.parse(requests[0]!.body!) as {
              tools?: Array<{ function: { name: string } }>;
            }
          ).tools?.map((tool) => tool.function.name) ?? [];
        expect(tools).toContain("pdf_render");
        expect(tools).toContain("pdf_overlay_page");
        expect(tools).toContain("doc_extract_image");
        expect(tools).not.toContain("doc_apply_edits");
        expect(tools).toContain("pdf_compile_typst");
        const inspect = lastToolJson(requests[3]);
        expect((inspect.pages as Array<{ index: number }>).map((page) => page.index)).toEqual([
          1, 2,
        ]);
        return toolRound([{ id: "call-pdf-page", name: "doc_extract", args: { part: "page:1" } }]);
      },
      (requests) => {
        const page = lastToolJson(requests[4]) as {
          slices?: Array<{ text: string; bbox?: number[] }>;
        };
        expect(page.slices?.[0]).toMatchObject({ text: "Q3 Report" });
        expect(page.slices?.[0]?.bbox?.length).toBe(4);
        return toolRound([
          {
            id: "call-first-overlay",
            name: "pdf_overlay_page",
            args: {
              page: 1,
              mode: "replace",
              redactions: [{ x: 60, y: 680, width: 220, height: 44, color: "#ffffff" }],
              placements: [
                {
                  text: "季度报告",
                  x: 80,
                  y: 600,
                  width: 200,
                  height: 36,
                  fontSize: 24,
                  color: "#000000",
                  minSize: 8,
                },
              ],
            },
          },
        ]);
      },
      (requests) => {
        const first = lastToolJson(requests[5]);
        expect(first.ok).toBe(true);
        expect(first.appliedRedactions).toBe(1);
        expect(first.placedTexts).toBe(1);
        firstDraft = String(first.draftId);
        expect(firstDraft.length).toBeGreaterThan(0);
        return toolRound([
          {
            id: "call-corrected-overlay",
            name: "pdf_overlay_page",
            args: {
              page: 1,
              mode: "replace",
              redactions: [{ x: 60, y: 680, width: 220, height: 44, color: "#ffffff" }],
              placements: [
                {
                  text: "季度报告",
                  x: 60,
                  y: 690,
                  width: 200,
                  height: 36,
                  fontSize: 24,
                  color: "#000000",
                  minSize: 8,
                },
              ],
            },
          },
        ]);
      },
      (requests) => {
        const corrected = lastToolJson(requests[6]);
        expect(corrected.ok).toBe(true);
        correctedDraftId = String(corrected.draftId);
        expect(correctedDraftId).not.toBe(firstDraft);
        return toolRound([
          {
            id: "call-render-draft",
            name: "pdf_render",
            args: { source: "draft", draftId: correctedDraftId, page: 1, dpi: 72 },
          },
        ]);
      },
      (requests) => {
        const draftPngs = toolImagePngs(requests.at(-1)?.body ?? "");
        expect(draftPngs).toHaveLength(1);
        expect(pngDimensions(draftPngs[0]!)).toEqual({ width: 612, height: 792 });
        return toolRound([
          {
            id: "call-pdf-finalize",
            name: "doc_finalize",
            args: { source: { kind: "draft", draftId: correctedDraftId } },
          },
        ]);
      },
      answerRound("done"),
    ]);
    const result = await officeJob(
      boundary.fetchImpl,
      "Q3_Report.pdf",
      pdf,
      {},
      {
        modelFacts: VISION_MODEL_FACTS,
      },
    ).start();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.format).toBe("pdf");
    const validated = await AiDocumentNative.validateOutput("pdf", result.bytes);
    expect(validated.ok).toBe(true);
    const reopened = await AiDocumentNative.openSource("Q3_Report.pdf", result.bytes);
    expect(reopened.status).toBe("ready");
    const handle = reopened.docHandle!;
    try {
      const inspect = await AiDocumentNative.inspect(handle, {});
      expect(inspect.pages).toHaveLength(1);
      expect(inspect.pages[0]).toMatchObject({ width: 612, height: 792 });
    } finally {
      AiDocumentNative.releaseSource(handle);
    }
  },
);

test("ai document job: reports Typst diagnostics, edits the source and finalizes a compiled PDF draft", async () => {
  const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
  let compileError: unknown = null;
  let compiledDraft = "";
  const boundary = scriptedPlannedFetchSteps([
    (requests) => {
      const tools =
        (
          JSON.parse(requests[0]!.body!) as {
            tools?: Array<{ function: { name: string } }>;
          }
        ).tools?.map((tool) => tool.function.name) ?? [];
      expect(tools).toContain("pdf_compile_typst");
      expect(tools).toContain("pdf_assemble");
      expect(tools).toContain("ocr_region");
      return toolRound([
        {
          id: "call-write-typst",
          name: "workspace_file",
          args: {
            path: "main.typ",
            content:
              '#set page(width: 360pt, height: 240pt)\n#set text(font: "Microsoft YaHei", size: 16pt)\n= 季度报告\n#let broken = )\n',
          },
        },
      ]);
    },
    () =>
      toolRound([
        { id: "call-compile-bad", name: "pdf_compile_typst", args: { entryPath: "main.typ" } },
      ]),
    (requests) => {
      compileError = lastToolJson(requests.at(-1));
      expect(compileError).toMatchObject({ ok: false });
      const diagnostics =
        (compileError as { diagnostics?: Array<{ path?: string; line: number }> }).diagnostics ??
        [];
      expect(diagnostics.length).toBeGreaterThan(0);
      expect(diagnostics[0]?.path).toBe("main.typ");
      expect(diagnostics[0]?.line).toBeGreaterThanOrEqual(3);
      return toolRound([
        {
          id: "call-fix-typst",
          name: "workspace_file",
          args: {
            path: "main.typ",
            oldText: "#let broken = )",
            newText: "Translated summary.",
          },
        },
      ]);
    },
    () =>
      toolRound([
        { id: "call-compile-good", name: "pdf_compile_typst", args: { entryPath: "main.typ" } },
      ]),
    (requests) => {
      const compiled = lastToolJson(requests.at(-1));
      expect(compiled.ok).toBe(true);
      expect(Number(compiled.pageCount)).toBeGreaterThanOrEqual(1);
      compiledDraft = String(compiled.draftId);
      return toolRound([
        {
          id: "call-finalize-typst",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: compiledDraft } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const events: AiDocumentExecutionEvent[] = [];
  const activities: AiDocumentActivity[] = [];
  const result = await officeJob(boundary.fetchImpl, "Q3_Report.pdf", pdf, {
    onDocumentEvent: (event) => events.push(event),
    onActivity: (activity) => activities.push(activity),
  }).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(compiledDraft.length).toBeGreaterThan(0);
  expect(
    events.map((event) =>
      event.type === "workspace-write"
        ? `${event.type}:${event.target}:${event.correction}`
        : `${event.type}:${event.operation}`,
    ),
  ).toEqual([
    "workspace-write:typst-source:false",
    "operation-start:compile",
    "operation-rejected:compile",
    "workspace-write:typst-source:true",
    "operation-start:compile",
    "operation-succeeded:compile",
    "operation-start:validate-output",
    "operation-succeeded:validate-output",
  ]);
  const compileResults = activities.filter(
    (activity): activity is Extract<AiDocumentActivity, { kind: "tool-result" }> =>
      activity.kind === "tool-result" && activity.tool === "pdf_compile_typst",
  );
  expect(compileResults).toHaveLength(2);
  expect(compileResults[0]).toMatchObject({ failed: true });
  const firstDetail = JSON.parse(compileResults[0]!.detail ?? "{}");
  expect(
    Object.keys(firstDetail).every((key) =>
      ["diagnostic", "ok", "omittedDiagnostics", "stepOrdinal"].includes(key),
    ),
  ).toBe(true);
  expect(firstDetail).toMatchObject({ ok: false, stepOrdinal: 1 });
  expect(Object.keys(firstDetail.diagnostic).sort()).toEqual(["column", "line", "severity"]);
  expect(compileResults[0]!.detail).not.toContain("main.typ");
  expect(compileResults[0]!.detail).not.toContain("broken");
  expect(compileResults[1]).toMatchObject({ failed: false });
  for (const activity of activities) {
    if (activity.kind === "tool-result") {
      expect(activity.detail).not.toContain("季度报告");
      expect(activity.detail).not.toContain("Translated summary.");
    }
  }
  expect(result.format).toBe("pdf");
  expect((await AiDocumentNative.validateOutput("pdf", result.bytes)).ok).toBe(true);
  const reopened = await AiDocumentNative.openSource("Q3_Report.pdf", result.bytes);
  const handle = reopened.docHandle!;
  try {
    const inspect = await AiDocumentNative.inspect(handle, {});
    expect(inspect.pages.length).toBeGreaterThanOrEqual(1);
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
});

test("ai document job: assembles original, overlay and Typst drafts into one PDF", async () => {
  const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
  let overlayDraft = "";
  let typstDraft = "";
  const boundary = scriptedPlannedFetchSteps([
    () =>
      toolRound([
        {
          id: "call-write-main",
          name: "workspace_file",
          args: {
            path: "main.typ",
            content:
              '#set page(width: 320pt, height: 200pt)\n#set text(font: "Microsoft YaHei", size: 14pt)\nTranslated page.\n',
          },
        },
      ]),
    () =>
      toolRound([
        { id: "call-compile-typst", name: "pdf_compile_typst", args: { entryPath: "main.typ" } },
      ]),
    (requests) => {
      const compiled = lastToolJson(requests.at(-1));
      expect(compiled.ok).toBe(true);
      typstDraft = String(compiled.draftId);
      return toolRound([
        {
          id: "call-overlay-index",
          name: "pdf_overlay_page",
          args: {
            page: 1,
            mode: "replace",
            redactions: [{ x: 60, y: 680, width: 160, height: 40, color: "#ffffff" }],
            placements: [
              {
                text: "季度报告",
                x: 60,
                y: 690,
                width: 160,
                height: 32,
                fontSize: 20,
                minSize: 8,
              },
            ],
          },
        },
      ]);
    },
    (requests) => {
      const overlay = lastToolJson(requests.at(-1));
      expect(overlay.ok).toBe(true);
      overlayDraft = String(overlay.draftId);
      return toolRound([
        {
          id: "call-assemble",
          name: "pdf_assemble",
          args: {
            pages: [
              { source: "input", page: 2 },
              { source: "draft", draftId: overlayDraft },
              { source: "draft", draftId: typstDraft },
            ],
            outline: ["Original Appendix", "Overlay", "Typst"],
          },
        },
      ]);
    },
    (requests) => {
      const assembled = lastToolJson(requests.at(-1));
      expect(assembled.ok).toBe(true);
      expect(assembled.pageCount).toBe(3);
      return toolRound([
        {
          id: "call-finalize-assembled",
          name: "doc_finalize",
          args: { source: { kind: "draft", draftId: String(assembled.draftId) } },
        },
      ]);
    },
    answerRound("done"),
  ]);
  const result = await officeJob(boundary.fetchImpl, "Q3_Report.pdf", pdf).start();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.format).toBe("pdf");
  expect((await AiDocumentNative.validateOutput("pdf", result.bytes)).ok).toBe(true);
  const reopened = await AiDocumentNative.openSource("Q3_Report.pdf", result.bytes);
  const handle = reopened.docHandle!;
  try {
    const inspect = await AiDocumentNative.inspect(handle, {});
    expect(inspect.pages).toHaveLength(3);
  } finally {
    AiDocumentNative.releaseSource(handle);
  }
});

test("ai document job: optional OCR reports unavailability without downloading a model", async () => {
  const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
  let ocrResult: unknown = null;
  const boundary = scriptedPlannedFetchSteps([
    () =>
      toolRound([
        {
          id: "call-ocr",
          name: "ocr_region",
          args: { assetId: "missing-asset" },
        },
      ]),
    (requests) => {
      ocrResult = toolContentsFor(requests.at(-1)).at(-1);
      return answerRound("done");
    },
  ]);
  const result = await officeJob(boundary.fetchImpl, "scan.pdf", pdf).start();
  expect(result.ok).toBe(false);
  expect(String(ocrResult)).toContain("asset is not available");
  expect(boundary.requests).toHaveLength(4);
});

pdfiumJobTest(
  "ai document job: pdf_render returns image content to the provider and pdf_crop stores an asset",
  async () => {
    PdfiumRuntimeNative.setTestDataRoot(PDFIUM_TEST_DATA_ROOT);
    expect(PdfiumRuntimeNative.modelReady()).toBe(true);
    const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
    let renderInputBody = "";
    let cropResult: unknown = null;
    let pageTwoBody = "";
    const boundary = scriptedPlannedFetchSteps([
      () =>
        toolRound([
          {
            id: "call-render-input",
            name: "pdf_render",
            args: {
              source: "input",
              page: 1,
              cropBbox: { x: 390, y: 490, width: 120, height: 70 },
              dpi: 72,
            },
          },
        ]),
      (requests) => {
        renderInputBody = requests.at(-1)?.body ?? "";
        return toolRound([
          {
            id: "call-pdf-crop",
            name: "doc_extract_image",
            args: {
              source: "pdf_crop",
              page: 1,
              cropBbox: { x: 390, y: 490, width: 120, height: 70 },
              dpi: 72,
            },
          },
        ]);
      },
      (requests) => {
        cropResult = toolContentsFor(requests.at(-1)).at(-1);
        return toolRound([
          {
            id: "call-render-page-two",
            name: "pdf_render",
            args: { source: "input", page: 2, dpi: 72 },
          },
        ]);
      },
      (requests) => {
        pageTwoBody = requests.at(-1)?.body ?? "";
        return answerRound("done");
      },
    ]);
    const result = await officeJob(
      boundary.fetchImpl,
      "Q3_Report.pdf",
      pdf,
      {},
      {
        modelFacts: VISION_MODEL_FACTS,
      },
    ).start();
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("empty-response");

    expect(renderInputBody).toContain("image_url");
    const inputPngs = toolImagePngs(renderInputBody);
    expect(inputPngs).toHaveLength(1);
    expect(pngDimensions(inputPngs[0]!)).toEqual({ width: 120, height: 70 });

    expect(String(cropResult)).toContain("assetId");
    expect(String(cropResult)).toContain('"width":120');
    expect(String(cropResult)).toContain('"height":70');

    const pageTwoPngs = toolImagePngs(pageTwoBody);
    expect(pageTwoPngs.map(pngDimensions)).toEqual([
      { width: 120, height: 70 },
      { width: 612, height: 792 },
    ]);
  },
);

function parsedRequest(body: string | undefined) {
  return JSON.parse(body ?? "{}") as {
    messages?: Array<{ role?: string; content?: unknown }>;
    tools?: Array<{
      function: {
        name: string;
        description?: string;
        parameters?: {
          properties?: Record<
            string,
            {
              description?: string;
              enum?: unknown[];
              properties?: Record<string, { description?: string; enum?: unknown[] }>;
              required?: string[];
            }
          >;
        };
      };
    }>;
  };
}

test("ai document job: tells Office models to publish an immutable draft", async () => {
  const letter = await officeFixture("letter.docx");
  const boundary = scriptedFetch([answerRound("done")]);
  await officeJob(boundary.fetchImpl, "letter.docx", letter).start();
  const body = parsedRequest(boundary.requests[0]?.body);
  const prompt = String(body.messages?.find((message) => message.role === "user")?.content ?? "");
  expect(prompt).toContain("doc_apply_edits");
  expect(prompt).toContain("baseDraftId");
  expect(prompt).toContain("doc_finalize");
  expect(prompt).toContain('kind: "draft"');
  expect(prompt).not.toContain("Write the complete translated document with workspace_file");
  const finalize = body.tools?.find((tool) => tool.function.name === "doc_finalize")?.function;
  const source = finalize?.parameters?.properties?.source;
  expect(source?.properties?.kind?.enum).toEqual(["draft"]);
  expect(source?.required).toContain("draftId");
  expect(source?.properties?.path).toBeUndefined();
  expect(finalize?.description?.toLowerCase()).toContain("draft");
  const edits = body.tools?.find((tool) => tool.function.name === "doc_apply_edits")?.function;
  expect(edits?.description).toContain("baseDraftId");
  expect(edits?.parameters?.properties?.baseDraftId?.description).toContain("draft");
});

pdfiumJobTest(
  "ai document job: tells PDF models about overlay, Typst, assembly, preview and draft finalization",
  async () => {
    PdfiumRuntimeNative.setTestDataRoot(PDFIUM_TEST_DATA_ROOT);
    const pdf = decodeBase64(Q3_REPORT_PDF_BASE64);
    const boundary = scriptedFetch([answerRound("done")]);
    await officeJob(boundary.fetchImpl, "Q3_Report.pdf", pdf).start();
    const body = parsedRequest(boundary.requests[0]?.body);
    const prompt = String(body.messages?.find((message) => message.role === "user")?.content ?? "");
    expect(prompt).toContain("pdf_overlay_page");
    expect(prompt).toContain("pdf_compile_typst");
    expect(prompt).toContain("pdf_assemble");
    expect(prompt).toContain("pdf_render");
    expect(prompt).toContain('kind: "draft"');
    expect(prompt).toContain(".typ");
    expect(prompt.toLowerCase()).toContain("intermediate");
    expect(prompt).not.toContain("Write the complete translated document with workspace_file");
    const finalize = body.tools?.find((tool) => tool.function.name === "doc_finalize")?.function;
    const source = finalize?.parameters?.properties?.source;
    expect(source?.properties?.kind?.enum).toEqual(["draft"]);
    expect(source?.required).toContain("draftId");
    expect(source?.properties?.path).toBeUndefined();
    const compile = body.tools?.find(
      (tool) => tool.function.name === "pdf_compile_typst",
    )?.function;
    expect(compile?.description?.toLowerCase()).toContain("draft");
    expect(compile?.description?.toLowerCase()).toContain("typst");
    const overlay = body.tools?.find((tool) => tool.function.name === "pdf_overlay_page")?.function;
    expect(overlay?.description).toContain("baseDraftId");
  },
);

test("ai document job: restricts doc_finalize to the source kind each format can validate", async () => {
  const letter = await officeFixture("letter.docx");
  const boundary = scriptedPlannedFetchSteps([
    () =>
      toolRound([
        { id: "w1", name: "workspace_file", args: { path: "out.txt", content: "Translated" } },
      ]),
    () =>
      toolRound([
        {
          id: "bad-finalize",
          name: "doc_finalize",
          args: { source: { kind: "workspace_file", path: "out.txt" } },
        },
      ]),
    () => answerRound("done"),
  ]);
  const result = await officeJob(boundary.fetchImpl, "letter.docx", letter).start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect("bytes" in result).toBe(false);
  expect(boundary.requests).toHaveLength(5);
  const workspaceResult = toolContentsFor(boundary.requests[3]).at(-1) ?? "";
  expect(workspaceResult).toContain("byteLength");
  const binaryError = (toolContentsFor(boundary.requests[4]).at(-1) ?? "").toLowerCase();
  expect(binaryError).toContain("draft");
  expect(binaryError).not.toContain("zip");

  const binaryFinalize = parsedRequest(boundary.requests[0]?.body).tools?.find(
    (tool) => tool.function.name === "doc_finalize",
  )?.function;
  expect(binaryFinalize?.parameters?.properties?.source?.properties?.kind?.enum).toEqual(["draft"]);

  const { job, requests } = jobWith([
    toolRound([
      {
        id: "bad-text-finalize",
        name: "doc_finalize",
        args: { source: { kind: "draft", draftId: "missing" } },
      },
    ]),
    answerRound("done"),
  ]);
  await job.start();
  const textFinalize = parsedRequest(requests[0]?.body).tools?.find(
    (tool) => tool.function.name === "doc_finalize",
  )?.function;
  expect(textFinalize?.parameters?.properties?.source?.properties?.kind?.enum).toEqual([
    "workspace_file",
  ]);
  expect(textFinalize?.parameters?.properties?.source?.properties?.draftId).toBeUndefined();
  expect((toolContentsFor(requests[3]).at(-1) ?? "").toLowerCase()).toContain("workspace_file");
});

test("ai document job: exposes the UTF-8 byte continuation offset for capped lines", async () => {
  const source = `${"a".repeat(65_535)}界之后\n下一行\n`;
  let firstSlice: { text?: string; hasMore?: boolean; nextLine?: number; nextLineOffset?: number } =
    {};
  let restSlice: {
    text?: string;
    hasMore?: boolean;
    nextLine?: number | null;
    nextLineOffset?: number | null;
  } = {};
  let firstContents = "";
  let restContents = "";
  let schemaLineOffset: { type?: string; minimum?: number } | undefined;
  const boundary = scriptedPlannedFetchSteps([
    (requests) => {
      const body = parsedRequest(requests[0]?.body);
      const extract = body.tools?.find((tool) => tool.function.name === "doc_extract")?.function;
      const properties = extract?.parameters?.properties as
        | Record<string, { type?: string; minimum?: number; description?: string }>
        | undefined;
      schemaLineOffset = properties?.lineOffset;
      return toolRound([
        { id: "extract-1", name: "doc_extract", args: { lineRange: { start: 1, end: 2 } } },
      ]);
    },
    (requests) => {
      firstContents = toolContentsFor(requests[3]).at(-1) ?? "";
      try {
        const parsed = JSON.parse(firstContents) as {
          slices?: Array<{
            text: string;
            hasMore: boolean;
            nextLine?: number;
            nextLineOffset?: number;
          }>;
        };
        firstSlice = parsed.slices?.[0] ?? {};
      } catch {
        firstSlice = {};
      }
      return toolRound([
        {
          id: "extract-2",
          name: "doc_extract",
          args: {
            lineRange: { start: firstSlice.nextLine ?? 1, end: 2 },
            lineOffset: firstSlice.nextLineOffset,
          },
        },
      ]);
    },
    (requests) => {
      restContents = toolContentsFor(requests[4]).at(-1) ?? "";
      try {
        const parsed = JSON.parse(restContents) as {
          slices?: Array<{
            text: string;
            hasMore: boolean;
            nextLine?: number | null;
            nextLineOffset?: number | null;
          }>;
        };
        restSlice = parsed.slices?.[0] ?? {};
      } catch {
        restSlice = {};
      }
      return answerRound("done");
    },
  ]);
  const result = await createAiDocumentAgentJob({
    name: "long.txt",
    bytes: new TextEncoder().encode(source),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  }).start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.code).toBe("empty-response");
  expect(boundary.requests).toHaveLength(5);
  expect(schemaLineOffset?.type).toBe("integer");
  expect(schemaLineOffset?.minimum).toBe(0);
  expect(firstContents).toContain('"slices"');
  expect(restContents).toContain('"slices"');
  expect(firstSlice.hasMore).toBe(true);
  expect(firstSlice.nextLine).toBe(1);
  expect(firstSlice.nextLineOffset).toBe(65_535);
  expect(`${firstSlice.text ?? ""}${restSlice.text ?? ""}`).toBe(
    `${"a".repeat(65_535)}界之后\n下一行`,
  );
  expect(restSlice.hasMore).toBe(false);
  expect(restSlice.nextLine ?? null).toBeNull();
  expect(restSlice.nextLineOffset ?? null).toBeNull();
});

test("ai document job: classifies provider failures into safe actionable categories", () => {
  expect(
    classifyAiDocumentFailure(
      "model_error",
      "Authentication failed (HTTP 401). Check the API key for this channel.",
    ),
  ).toEqual({ failureCategory: "authentication", httpStatus: 401 });
  expect(classifyAiDocumentFailure("model_error", "服务商限流（HTTP 429）。请稍后重试。")).toEqual({
    failureCategory: "rateLimit",
    httpStatus: 429,
  });
  expect(
    classifyAiDocumentFailure("model_error", "Request timed out while contacting provider."),
  ).toEqual({ failureCategory: "timeout" });
  expect(classifyAiDocumentFailure("model_error", "Network request failed.")).toEqual({
    failureCategory: "network",
  });
  expect(
    classifyAiDocumentFailure("model_error", "Provider returned an unreadable JSON payload."),
  ).toEqual({ failureCategory: "invalidResponse" });
  expect(
    classifyAiDocumentFailure(
      "model_error",
      "Provider stopped the stream before the text was complete.",
    ),
  ).toEqual({ failureCategory: "invalidResponse" });
  expect(
    classifyAiDocumentFailure("model_error", "Request rejected by provider (HTTP 404)."),
  ).toEqual({ failureCategory: "modelUnavailable", httpStatus: 404 });
  expect(
    classifyAiDocumentFailure("model_error", "Request rejected by provider (HTTP 400)."),
  ).toEqual({ failureCategory: "requestRejected", httpStatus: 400 });
  expect(
    classifyAiDocumentFailure("model_error", "Provider returned server error (HTTP 503)."),
  ).toEqual({ failureCategory: "providerServer", httpStatus: 503 });
  expect(
    classifyAiDocumentFailure("model_error", "The maximum context length was exceeded."),
  ).toEqual({ failureCategory: "contextLimit" });
  expect(
    classifyAiDocumentFailure("model_error", "The selected protocol is not supported for tools."),
  ).toEqual({ failureCategory: "protocolUnsupported" });
  expect(classifyAiDocumentFailure("no_model", "opencode-go/hy4-flash")).toEqual({
    failureCategory: "modelUnavailable",
  });
  expect(classifyAiDocumentFailure("turn_limit", "8 turns")).toEqual({
    failureCategory: "interrupted",
  });
  expect(classifyAiDocumentFailure("faulted", "storage rejected commit")).toEqual({
    failureCategory: "agentError",
  });
  expect(classifyAiDocumentFailure("model_error", "provider stopped unexpectedly")).toEqual({
    failureCategory: "providerError",
  });
});

test("ai document job: captures the failing stage and sanitized exception with a stack", async () => {
  const boundary = scriptedPlannedFetch([
    toolRound([{ id: "w1", name: "workspace_file", args: { path: "out.txt", content: "太阳" } }]),
    toolRound([
      {
        id: "f1",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const result = await createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
    onTimeline: (snapshot) => {
      if (
        snapshot.steps.length > 0 &&
        snapshot.steps.every((step) => step.status === "completed")
      ) {
        throw new Error("activity consumer failed Bearer sk-private-marker", {
          cause: new Error("storage write failed for sk-cause-marker"),
        });
      }
    },
  }).start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result).toMatchObject({
    code: "model",
    cancelled: false,
    failureCategory: "agentError",
    failureTechnical: {
      stage: "collect-result",
      reason: "exception",
      errorName: "Error",
      message: "activity consumer failed Bearer [redacted]",
    },
  });
  expect(result.failureTechnical?.stack).toContain("at ");
  expect(result.failureTechnical?.causes).toHaveLength(1);
  expect(result.failureTechnical?.causes?.[0]?.message).toBe(
    "storage write failed for [redacted-key]",
  );
  expect(result.failureTechnical?.causes?.[0]?.stack).toContain("at ");
  expect(JSON.stringify(result.failureTechnical)).not.toContain("sk-private-marker");
  expect(JSON.stringify(result.failureTechnical)).not.toContain("sk-cause-marker");
});

test("ai document job: uses a longer stream timeout and retries a localized timeout", async () => {
  expect(AI_DOCUMENT_STREAM_IDLE_TIMEOUT_MS).toBe(120_000);
  setLocale("zh-CN");
  try {
    const stalled: HttpResponseLike = {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      json: async () => ({}),
      text: async () => "",
      body: new ReadableStream<Uint8Array>({ start() {} }),
    };
    const boundary = scriptedPlannedFetchSteps(
      [
        stalled,
        toolRound([
          {
            id: "call-write",
            name: "workspace_file",
            args: { path: "out.txt", content: "太阳" },
          },
        ]),
        toolRound([
          {
            id: "call-finalize",
            name: "doc_finalize",
            args: { source: { kind: "workspace_file", path: "out.txt" } },
          },
        ]),
        answerRound("done"),
      ],
      { uiLocale: "zh-CN", title: "翻译并校验文本" },
    );
    const result = await createAiDocumentAgentJob({
      name: "sun.txt",
      bytes: new TextEncoder().encode("Sun"),
      sourceLanguage: "en" as LanguageId,
      targetLanguage: "zh" as LanguageId,
      streamIdleTimeoutMs: 25,
      model: {
        providerTypeId: "openai",
        api: "openai-completions",
        baseUrl: MODEL_BASE_URL,
        credential: "sk-ai-job-private",
        modelId: "agent-model",
        fetchImpl: boundary.fetchImpl,
      },
    }).start();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new TextDecoder().decode(result.bytes)).toBe("太阳");
    expect(boundary.requests).toHaveLength(6);
  } finally {
    setLocale("en");
  }
}, 15_000);

test("ai document job: emits live activity from committed assistant and tool entries", async () => {
  const boundary = scriptedPlannedFetch([
    toolRound([
      {
        id: "call-extract",
        name: "doc_extract",
        args: { lineRange: { start: 1, end: 1 } },
      },
    ]),
    toolRound([
      { id: "call-write", name: "workspace_file", args: { path: "out.txt", content: "太阳" } },
    ]),
    toolRound([
      {
        id: "call-finalize",
        name: "doc_finalize",
        args: { source: { kind: "workspace_file", path: "out.txt" } },
      },
    ]),
    answerRound("done"),
  ]);
  const activities: AiDocumentActivity[] = [];
  const result = await createAiDocumentAgentJob({
    name: "sun.txt",
    bytes: new TextEncoder().encode("Sun"),
    sourceLanguage: "en" as LanguageId,
    targetLanguage: "zh" as LanguageId,
    onActivity: (activity) => activities.push(activity),
    model: {
      providerTypeId: "openai",
      api: "openai-completions",
      baseUrl: MODEL_BASE_URL,
      credential: "sk-ai-job-private",
      modelId: "agent-model",
      fetchImpl: boundary.fetchImpl,
    },
  }).start();
  expect(result.ok).toBe(true);
  expect(activities.filter((a) => a.kind === "tool-call").map((a) => a.tool)).toEqual([
    "timeline",
    "timeline",
    "doc_extract",
    "workspace_file",
    "doc_finalize",
  ]);
  expect(activities.filter((a) => a.kind === "tool-result").map((a) => a.tool)).toEqual([
    "timeline",
    "timeline",
    "doc_extract",
    "workspace_file",
    "doc_finalize",
  ]);
  expect(
    activities.every(
      (a) => a.kind === "tool-call" || a.kind === "tool-result" || a.kind === "attempt",
    ),
  ).toBe(true);
  expect(JSON.stringify(activities)).not.toContain("done");
  expect(activities.filter((a) => a.kind === "tool-result").every((a) => a.failed === false)).toBe(
    true,
  );
  expect(new Set(activities.map((a) => a.id)).size).toBe(activities.length);
});
