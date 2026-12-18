import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import type { LanguageId } from "../../../../src/framework/languages";
import type { HttpRequestInit, HttpResponseLike } from "../../../../src/services/http";
import { createAiDocumentAgentJob } from "../../../../src/features/document-translation/agent/ai-job";

initializeAiModules();

const MODEL_BASE_URL = "https://ai-job-model.example.test/v1";

interface CapturedRequest {
  url: string;
  body: string | undefined;
}

interface ScriptedToolCall {
  id: string;
  name: string;
  args: unknown;
}

function sseResponse(payloads: readonly string[]): HttpResponseLike {
  const encoder = new TextEncoder();
  return {
    ok: true,
    status: 200,
    headers: { get: () => "text/event-stream" },
    json: async () => ({}),
    text: async () => payloads.join("\n"),
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const payload of payloads) controller.enqueue(encoder.encode(`data: ${payload}\n\n`));
        controller.close();
      },
    }),
  };
}

function toolRound(calls: readonly ScriptedToolCall[]): HttpResponseLike {
  return sseResponse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: calls.map((call, index) => ({
              index,
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.args) },
            })),
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ]);
}

function answerRound(text = "done"): HttpResponseLike {
  return sseResponse([
    JSON.stringify({ choices: [{ delta: { content: text } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

function scriptedFetch(responses: readonly HttpResponseLike[]): {
  requests: CapturedRequest[];
  fetchImpl: (url: string, init: HttpRequestInit) => Promise<HttpResponseLike>;
} {
  const requests: CapturedRequest[] = [];
  return {
    requests,
    fetchImpl: async (url, init) => {
      requests.push({ url, body: typeof init.body === "string" ? init.body : undefined });
      const index = Math.min(requests.length - 1, responses.length - 1);
      return responses[index]!;
    },
  };
}

test("ai document job: translates one line into same-format TXT bytes", async () => {
  const boundary = scriptedFetch([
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

  expect(boundary.requests).toHaveLength(4);
  const first = JSON.parse(boundary.requests[0]!.body!) as {
    tools?: Array<{ function: { name: string } }>;
  };
  expect(first.tools?.map((tool) => tool.function.name).sort()).toEqual([
    "doc_extract",
    "doc_finalize",
    "doc_inspect",
    "report_progress",
    "workspace_delete",
    "workspace_file",
    "workspace_list",
  ]);
  expect(boundary.requests[0]!.body).not.toContain("Sun");
  expect(boundary.requests[1]!.body).toContain("Sun");
  expect(boundary.requests[1]!.body).not.toContain("Moon");
});

function jobWith(responses: readonly HttpResponseLike[]) {
  const boundary = scriptedFetch(responses);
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
  expect(requests).toHaveLength(1);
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
  const toolMessageRequest = JSON.parse(requests[2]!.body!) as {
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
  expect(requests).toHaveLength(5);
  const afterRejected = JSON.parse(requests[2]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const rejectedOutputs = afterRejected.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(rejectedOutputs.some((content) => content.includes("empty"))).toBe(true);
  const finalRequest = JSON.parse(requests[4]!.body!) as {
    messages: Array<{ role: string; content?: unknown }>;
  };
  const finalOutputs = finalRequest.messages
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
  expect(finalOutputs.some((content) => content.includes('"ok":true'))).toBe(true);
});

function toolContents(request: CapturedRequest | undefined): string[] {
  const body = JSON.parse(request?.body ?? "{}") as {
    messages?: Array<{ role?: string; content?: unknown }>;
  };
  return (body.messages ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content));
}

function createJobFor(name: string, bytes: Uint8Array, responses: readonly HttpResponseLike[]) {
  const boundary = scriptedFetch(responses);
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

  const inspectContent = toolContents(requests[1]).find((content) => content.includes('"summary"'));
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

  const extractContent = toolContents(requests[2]).find((content) => content.includes('"nodeId"'));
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

  const { job, requests } = createJobFor("guide.md", new TextEncoder().encode(source), [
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
  ]);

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
  expect(requests).toHaveLength(7);

  const inspectContent = toolContents(requests[1]).find((content) =>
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

  const rejected = toolContents(requests[3]).find((content) =>
    content.includes("link destination"),
  );
  expect(rejected).toBeDefined();
  const readBack = toolContents(requests[4]).find((content) => content.includes("# 初稿"));
  expect(readBack).toBeDefined();
  const edited = toolContents(requests[5]).find((content) => content.includes("lineRange"));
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
  expect(requests).toHaveLength(7);

  const firstList = toolContents(requests[3]).at(-1);
  expect(firstList).toBeDefined();
  const listed = JSON.parse(firstList!) as {
    files: Array<{ path: string; byteLength: number }>;
  };
  expect(listed.files.map((file) => file.path)).toEqual(["glossary.json", "out.md"]);
  expect(listed.files.every((file) => file.byteLength > 0)).toBe(true);

  const deleted = toolContents(requests[4]).at(-1);
  expect(deleted).toBeDefined();
  expect(JSON.parse(deleted!)).toMatchObject({ ok: true, path: "glossary.json" });

  const secondList = toolContents(requests[5]).at(-1);
  expect(secondList).toBeDefined();
  expect(JSON.parse(secondList!)).toMatchObject({
    files: [{ path: "out.md" }],
  });
  const finalized = toolContents(requests[6]).at(-1);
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
  const extractContent = toolContents(requests[1]).at(-1);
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
  expect(requests).toHaveLength(8);
  const secondExtract = toolContents(requests[3]).at(-1);
  expect(secondExtract).toContain("Beta");
  expect(secondExtract).not.toContain("Alpha");
  const reviewed = toolContents(requests[5]).at(-1);
  expect(reviewed).toContain("第一行\\n第二行");
});

test("ai document job: stops a provider that repeatedly requests the same slice with turn-limit", async () => {
  const repeated = Array.from({ length: 100 }, () =>
    toolRound([
      { id: "call-loop", name: "doc_extract", args: { lineRange: { start: 1, end: 1 } } },
    ]),
  );
  const { job, requests } = createJobFor("loop.txt", new TextEncoder().encode("Sun\n"), repeated);
  const result = await job.start();
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.cancelled).toBe(false);
  expect(result.code).toBe("turn-limit");
  expect("bytes" in result).toBe(false);
  expect(requests.length).toBeGreaterThan(2);
  expect(requests.length).toBeLessThanOrEqual(64);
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
  const bounded = JSON.parse(toolContents(requests[1]).at(-1)!) as {
    status: string;
    slices: Array<{ lineEnd: number; hasMore: boolean; text: string }>;
  };
  expect(bounded.status).toBe("ok");
  expect(bounded.slices[0]!.lineEnd).toBeLessThanOrEqual(200);
  expect(bounded.slices[0]!.hasMore).toBe(true);
  expect(new TextEncoder().encode(bounded.slices[0]!.text).byteLength).toBeLessThanOrEqual(
    64 * 1024,
  );
  const invalid = toolContents(requests[2]).at(-1);
  expect(invalid).toContain("lineRange.start");
});

test("ai document job: forwards valid progress reports and rejects invalid counts", async () => {
  const source = "Sun\n";
  const updates: Array<{
    stage: string;
    unit: string | null;
    completed: number;
    total: number;
  }> = [];
  const boundary = scriptedFetch([
    toolRound([
      {
        id: "call-progress",
        name: "report_progress",
        args: { stage: "translate", unit: "section", completed: 1, total: 2 },
      },
    ]),
    toolRound([
      {
        id: "call-progress-invalid",
        name: "report_progress",
        args: { stage: "translate", unit: "section", completed: 3, total: 2 },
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
  const job = createAiDocumentAgentJob({
    name: "doc.txt",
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
    onProgress: (progress) => updates.push(progress),
  });
  const result = await job.start();
  expect(result.ok).toBe(true);
  expect(updates).toEqual([{ stage: "translate", unit: "section", completed: 1, total: 2 }]);
  const rejected = toolContents(boundary.requests[2]).at(-1);
  expect(rejected).toBeDefined();
  expect(rejected).toContain("Progress counts");
});
