import { expect, test } from "nsh/test";
import {
  documentFileIconName,
  documentFormatTag,
} from "../../src/features/document-translation/format";
import {
  DOCUMENT_INPUT_LIMIT_BYTES,
  createDocumentFiles,
  documentMediaType,
  fileUriToPath,
  supportsDocumentFormat,
  suggestedDocumentName,
  type DocumentDrop,
  type DocumentFilePorts,
} from "../../src/platform/document-files";

const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);
const DOCX = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);

function picked(name: string, bytes: Uint8Array, status: "read" | "tooLarge" = "read") {
  const file =
    status === "read" ? new File([bytes], name, { type: "application/octet-stream" }) : null;
  return { file, name, type: "application/octet-stream", size: bytes.byteLength, status };
}

function ports(
  overrides: Partial<DocumentFilePorts> = {},
): DocumentFilePorts & { reads: string[]; writes: string[] } {
  const reads: string[] = [];
  const writes: string[] = [];
  return {
    pickFiles: async () => [],
    readDocument: async (path) => {
      reads.push(path);
      return { status: "failed" };
    },
    chooseSavePath: async () => null,
    writeNewFile: async (path) => {
      writes.push(path);
      return "saved";
    },
    ...overrides,
    reads,
    writes,
  };
}

test("document formats: Markdown has its own badge and icon", () => {
  expect(documentFormatTag("notes.md")).toBe("MD");
  expect(documentFormatTag("NOTES.MD")).toBe("MD");
  expect(documentFormatTag("notes.txt")).toBe("TXT");
  expect(documentFileIconName("notes.md")).toBe("mdi:language-markdown-outline");
  expect(documentFileIconName("notes.txt")).toBe("file-text");
  expect(documentFormatTag("notes.doc")).toBeNull();
});

test("document formats: route support follows the filename extension", () => {
  expect(documentMediaType("notes.md")).toBe("text/markdown");
  const cases: Array<[string, boolean, boolean]> = [
    ["notes.txt", true, true],
    ["NOTES.MD", true, false],
    ["notes.docx", true, true],
    ["notes.pdf", false, true],
    ["notes.pptx", false, true],
    ["notes.doc", false, false],
    ["notes", false, false],
    ["notes.md.txt", true, true],
    ["notes.txt.md", true, false],
  ];
  for (const [name, local, deepl] of cases) {
    expect(supportsDocumentFormat(name, "local")).toBe(local);
    expect(supportsDocumentFormat(name, "deepl")).toBe(deepl);
  }
  expect(supportsDocumentFormat("notes.pdf")).toBe(true);
  expect(supportsDocumentFormat("notes.md")).toBe(false);
});

test("document files: open and drop keep pdf and docx bytes and reject the rest", async () => {
  expect(DOCUMENT_INPUT_LIMIT_BYTES).toBe(10_000_000);
  expect(fileUriToPath("file:///C:/Users/A%20B/季度.pdf")).toBe("C:\\Users\\A B\\季度.pdf");
  expect(fileUriToPath("https://example.test/notes.pdf")).toBeNull();
  expect(suggestedDocumentName("季度 报告.docx", "en")).toBe("季度 报告.en.docx");
  expect(suggestedDocumentName("notes.pdf", "zh")).toBe("notes.zh.pdf");

  let options:
    | {
        multiple?: boolean | null;
        maxSize?: number | null;
        filters?: { extensions: string[] }[] | null;
      }
    | undefined;
  const opened = ports({
    pickFiles: async (requested) => {
      options = requested;
      return [picked("my report.pdf", PDF)];
    },
  });
  const files = createDocumentFiles(opened);
  const pdf = await files.open();
  expect(options).toMatchObject({
    multiple: false,
    maxSize: DOCUMENT_INPUT_LIMIT_BYTES,
    filters: [{ extensions: ["pdf", "docx", "pptx", "txt"] }],
  });
  expect(pdf).toEqual({
    ok: true,
    name: "my report.pdf",
    mediaType: "application/pdf",
    bytes: PDF,
  });

  const dropped = ports({
    readDocument: async (path) => {
      dropped.reads.push(path);
      return { status: "read", name: "季度报告.docx", bytes: DOCX };
    },
  });
  const docx = await createDocumentFiles(dropped).acceptDrop({
    uris: ["file:///C:/Docs/季度报告.docx"],
    links: [],
    files: [picked("ignored.pdf", PDF)],
  } satisfies DocumentDrop);
  expect(dropped.reads).toEqual(["C:\\Docs\\季度报告.docx"]);
  expect(docx).toEqual({
    ok: true,
    name: "季度报告.docx",
    mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes: DOCX,
  });

  const pptx = await createDocumentFiles({
    ...ports(),
    readDocument: async () => ({ status: "read", name: "slides.pptx", bytes: DOCX }),
  }).acceptDrop({ uris: ["file:///C:/Docs/slides.pptx"], links: [], files: [] });
  expect(pptx).toEqual({
    ok: true,
    name: "slides.pptx",
    mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes: DOCX,
  });

  const txt = await createDocumentFiles({
    ...ports(),
    readDocument: async () => ({ status: "read", name: "notes.txt", bytes: PDF }),
  }).acceptDrop({ uris: ["file:///C:/Docs/notes.txt"], links: [], files: [] });
  expect(txt).toEqual({
    ok: true,
    name: "notes.txt",
    mediaType: "text/plain",
    bytes: PDF,
  });

  const web = ports();
  const fromBrowser = await createDocumentFiles({
    ...web,
    readDocument: async (path) => {
      web.reads.push(path);
      return { status: "read", name: path, bytes: PDF };
    },
  }).acceptDrop({ uris: [], links: [], files: [picked("notes.pdf", PDF)] });
  expect(web.reads).toEqual([]);
  expect(fromBrowser.ok).toBe(true);

  const cases: Array<{
    drop?: DocumentDrop;
    pick?: ReturnType<typeof picked>[];
    reason: string;
    reads?: boolean;
  }> = [
    { pick: [], reason: "cancelled" },
    { pick: [picked("empty.pdf", new Uint8Array())], reason: "empty" },
    { pick: [picked("big.pdf", Uint8Array.from([1]), "tooLarge")], reason: "tooLarge" },
    { pick: [picked("notes.doc", PDF)], reason: "unsupported" },
    { pick: [picked("a.pdf", PDF), picked("b.pdf", PDF)], reason: "multiple" },
    {
      drop: { uris: ["file:///C:/Docs/a.pdf", "file:///C:/Docs/b.docx"], links: [], files: [] },
      reason: "multiple",
    },
    {
      drop: { uris: ["file:///C:/Docs/notes.pdf"], links: ["https://example.test/a"], files: [] },
      reason: "link",
    },
  ];
  for (const entry of cases) {
    const spy = ports({
      pickFiles: async () => entry.pick ?? [],
      readDocument: async (path) => {
        spy.reads.push(path);
        return { status: "directory", name: "docs" };
      },
    });
    const adapter = createDocumentFiles(spy);
    const result = entry.drop ? await adapter.acceptDrop(entry.drop) : await adapter.open();
    expect(result).toEqual({ ok: false, reason: entry.reason });
    expect(spy.reads).toEqual([]);
  }

  const directory = ports({
    readDocument: async (path) => {
      directory.reads.push(path);
      return { status: "directory", name: "Docs" };
    },
  });
  expect(
    await createDocumentFiles(directory).acceptDrop({
      uris: ["file:///C:/Docs"],
      links: [],
      files: [],
    }),
  ).toEqual({ ok: false, reason: "directory" });
});

test("document files: save writes the same bytes or leaves everything untouched", async () => {
  const source = "C:\\Docs\\notes.pdf";
  const bytes = PDF;
  const cancelled = ports();
  expect(
    await createDocumentFiles(cancelled).save({
      name: "notes.pdf",
      bytes,
      sourcePath: source,
      targetLanguage: "zh",
    }),
  ).toEqual({ ok: false, reason: "cancelled" });
  expect(cancelled.writes).toEqual([]);

  let suggested = "";
  const existing = ports({
    chooseSavePath: async (name) => {
      suggested = name;
      return source;
    },
  });
  expect(
    await createDocumentFiles(existing).save({
      name: "notes.pdf",
      bytes,
      sourcePath: source,
      targetLanguage: "zh",
    }),
  ).toEqual({ ok: false, reason: "exists" });
  expect(suggested).toBe("notes.zh.pdf");
  expect(existing.writes).toEqual([]);

  const failed = ports({
    chooseSavePath: async () => "C:\\Docs\\notes.zh.pdf",
    writeNewFile: async (path, written) => {
      failed.writes.push(path);
      expect([...written]).toEqual([...bytes]);
      return "failed";
    },
  });
  expect(
    await createDocumentFiles(failed).save({
      name: "notes.pdf",
      bytes,
      sourcePath: source,
      targetLanguage: "zh",
    }),
  ).toEqual({ ok: false, reason: "failed" });

  const saved = ports({
    chooseSavePath: async () => "C:\\Out\\notes.zh.pdf",
    writeNewFile: async (path, written) => {
      saved.writes.push(path);
      expect([...written]).toEqual([...bytes]);
      return "saved";
    },
  });
  expect(
    await createDocumentFiles(saved).save({
      name: "notes.pdf",
      bytes,
      sourcePath: source,
      targetLanguage: "zh",
    }),
  ).toEqual({ ok: true, path: "C:\\Out\\notes.zh.pdf" });
});

test("document files: the AI picker offers six formats and accepts an XLSX workbook", async () => {
  let options:
    | {
        maxSize?: number | null;
        filters?: Array<{ name?: string; extensions: string[] }> | null;
      }
    | undefined;
  const picker = ports({
    pickFiles: async (requested) => {
      options = requested;
      return [picked("Budget_2026.xlsx", DOCX)];
    },
  });
  const result = await createDocumentFiles(picker).open("ai");
  expect(options).toMatchObject({
    multiple: false,
    maxSize: DOCUMENT_INPUT_LIMIT_BYTES,
    filters: [{ extensions: ["pdf", "docx", "xlsx", "pptx", "md", "txt"] }],
  });
  expect(options?.filters?.[0]?.name).toContain("XLSX");
  expect(result).toEqual({
    ok: true,
    name: "Budget_2026.xlsx",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes: DOCX,
  });
});

test("document files: XLSX acceptance is case-insensitive and stays on the AI route", async () => {
  expect(supportsDocumentFormat("Budget_2026.xlsx", "ai")).toBe(true);
  expect(supportsDocumentFormat("Budget_2026.XLSX", "ai")).toBe(true);
  expect(supportsDocumentFormat("Budget_2026.xlsx", "local")).toBe(false);
  expect(supportsDocumentFormat("Budget_2026.xlsx", "deepl")).toBe(false);
  expect(documentFormatTag("Budget_2026.XLSX")).toBe("XLSX");
  expect(documentMediaType("Budget_2026.XLSX")).toBe(
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );

  const dropped = await createDocumentFiles({
    ...ports(),
    readDocument: async () => ({
      status: "read",
      name: "Budget_2026.XLSX",
      bytes: DOCX,
    }),
  }).acceptDrop(
    {
      uris: ["file:///C:/Docs/Budget_2026.XLSX"],
      links: [],
      files: [],
    },
    "ai",
  );
  expect(dropped).toEqual({
    ok: true,
    name: "Budget_2026.XLSX",
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes: DOCX,
  });

  const wrongRoute = await createDocumentFiles({
    ...ports(),
    readDocument: async () => ({
      status: "read",
      name: "Budget_2026.XLSX",
      bytes: DOCX,
    }),
  }).acceptDrop({ uris: ["file:///C:/Docs/Budget_2026.XLSX"], links: [], files: [] }, "local");
  expect(wrongRoute).toEqual({ ok: false, reason: "unsupported" });
});
