import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import type { FetchLike, HttpRequestInit, HttpResponseLike } from "../../../src/services/http";
import {
  createDeepLDocumentClient,
  DEEPL_DOCUMENT_RESULT_LIMIT_BYTES,
} from "../../../src/modules/deepl/documents";

const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
const DOCX = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const PPTX = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x01]);
const TXT = Uint8Array.from([0x48, 0x65, 0x6c, 0x6c, 0x6f]);
const TRANSLATED = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32]);

interface Sent {
  url: string;
  init: HttpRequestInit;
}

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name) => headers[name.toLowerCase()] ?? null,
    },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function byteResponse(
  bytes: Uint8Array,
  headers: Record<string, string> = { "content-type": "application/pdf" },
): HttpResponseLike {
  return {
    ok: true,
    status: 200,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    json: async () => {
      throw new Error("binary");
    },
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

async function formFile(
  body: FormData,
): Promise<{ name: string; type: string; bytes: number[]; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  let name = "";
  let type = "";
  let bytes: number[] = [];
  for (const [key, value] of body) {
    if (typeof value === "string") {
      fields[key] = value;
      continue;
    }
    name = value instanceof File ? value.name : "";
    type = value instanceof File ? value.type : "";
    bytes = [...new Uint8Array(await value.arrayBuffer())];
  }
  return { name, type, bytes, fields };
}

test("deepl documents: uploads, polls, and downloads without turning an error into a file", async () => {
  const sent: Sent[] = [];
  const script: Array<
    (url: string, init: HttpRequestInit) => HttpResponseLike | Promise<HttpResponseLike>
  > = [
    () => jsonResponse(200, { document_id: "pdf-id", document_key: "pdf-key" }),
    () => jsonResponse(200, { document_id: "docx-id", document_key: "docx-key" }),
    () => jsonResponse(200, { document_id: "pdf-id", status: "queued" }, { "retry-after": "2" }),
    () => jsonResponse(200, { document_id: "pdf-id", status: "translating" }),
    () => jsonResponse(200, { document_id: "pdf-id", status: "done", billed_characters: 1200 }),
    () => byteResponse(TRANSLATED),
    () => jsonResponse(200, { document_id: "only-id" }),
    () =>
      jsonResponse(200, {
        document_id: "bad-id",
        document_key: "bad-key",
        status: "error",
        message: "raw provider text",
      }),
    () => byteResponse(new Uint8Array()),
    () => byteResponse(Uint8Array.from([0x7b, 0x7d]), { "content-type": "application/json" }),
  ];
  const fetchImpl: FetchLike = async (url, init) => {
    sent.push({ url, init });
    const next = script.shift();
    if (!next) throw new Error("unexpected request");
    return next(url, init);
  };
  const client = createDeepLDocumentClient({ fetchImpl, resultLimitBytes: 8 });

  const pdf = await client.upload({
    apiKey: "free-key:fx",
    filename: "notes.pdf",
    bytes: PDF,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: "zh",
  });
  expect(pdf).toEqual({ documentId: "pdf-id", documentKey: "pdf-key" });
  expect(sent[0]!.url).toBe("https://api-free.deepl.com/v2/document");
  expect(sent[0]!.init.method).toBe("POST");
  expect(sent[0]!.init.headers.Authorization).toBe("DeepL-Auth-Key free-key:fx");
  expect(sent[0]!.init.headers["Content-Type"]).toBeUndefined();
  expect(sent[0]!.init.redirect).toBe("error");
  const uploadedPdf = await formFile(sent[0]!.init.body as FormData);
  expect(uploadedPdf.name).toBe("notes.pdf");
  expect(uploadedPdf.bytes).toEqual([...PDF]);
  expect(uploadedPdf.fields).toEqual({ target_lang: "ZH-HANS" });

  const docx = await client.upload({
    apiKey: "pro-key",
    filename: "table.docx",
    bytes: DOCX,
    sourceLanguage: "en",
    targetLanguage: "de",
  });
  expect(docx).toEqual({ documentId: "docx-id", documentKey: "docx-key" });
  expect(sent[1]!.url).toBe("https://api.deepl.com/v2/document");
  const uploadedDocx = await formFile(sent[1]!.init.body as FormData);
  expect(uploadedDocx.name).toBe("table.docx");
  expect(uploadedDocx.type).toBe(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  );
  expect(uploadedDocx.bytes).toEqual([...DOCX]);
  expect(uploadedDocx.fields).toEqual({ source_lang: "EN", target_lang: "DE" });

  const pptxSent: { url: string; init: RequestInit }[] = [];
  const pptxClient = createDeepLDocumentClient({
    fetchImpl: async (url, init) => {
      pptxSent.push({ url, init });
      return jsonResponse(200, { document_id: "pptx-id", document_key: "pptx-key" });
    },
  });
  await pptxClient.upload({
    apiKey: "free-key:fx",
    filename: "slides.pptx",
    bytes: PPTX,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: "en",
  });
  const uploadedPptx = await formFile(pptxSent[0]!.init.body as FormData);
  expect(uploadedPptx.type).toBe(
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  );
  await pptxClient.upload({
    apiKey: "free-key:fx",
    filename: "notes.txt",
    bytes: TXT,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: "en",
  });
  const uploadedTxt = await formFile(pptxSent[1]!.init.body as FormData);
  expect(uploadedTxt.type).toBe("text/plain");

  const queued = await client.status({
    apiKey: "free-key:fx",
    documentId: pdf.documentId,
    documentKey: pdf.documentKey,
  });
  expect(queued).toEqual({ status: "queued", retryAfterMs: 2000 });
  expect(sent[2]!.url).toBe("https://api-free.deepl.com/v2/document/pdf-id");
  expect(sent[2]!.init.body).toBe(JSON.stringify({ document_key: "pdf-key" }));
  expect(sent[2]!.init.redirect).toBe("error");

  expect(
    await client.status({
      apiKey: "free-key:fx",
      documentId: pdf.documentId,
      documentKey: pdf.documentKey,
    }),
  ).toEqual({ status: "translating", retryAfterMs: null });

  expect(
    await client.status({
      apiKey: "free-key:fx",
      documentId: pdf.documentId,
      documentKey: pdf.documentKey,
    }),
  ).toEqual({ status: "done", billedCharacters: 1200 });

  const downloaded = await client.download({
    apiKey: "free-key:fx",
    documentId: pdf.documentId,
    documentKey: pdf.documentKey,
  });
  expect([...downloaded]).toEqual([...TRANSLATED]);
  expect(sent[5]!.url).toBe("https://api-free.deepl.com/v2/document/pdf-id/result");
  expect(sent[5]!.init.body).toBe(JSON.stringify({ document_key: "pdf-key" }));

  await expect(
    client.upload({
      apiKey: "free-key:fx",
      filename: "broken.pdf",
      bytes: PDF,
      sourceLanguage: AUTO_LANGUAGE,
      targetLanguage: "en",
    }),
  ).rejects.toMatchObject({ kind: "invalid_response" });

  const failed = await client.status({
    apiKey: "free-key:fx",
    documentId: "bad-id",
    documentKey: "bad-key",
  });
  expect(failed).toEqual({ status: "error" });
  expect(JSON.stringify(failed)).not.toContain("raw provider text");

  await expect(
    client.download({
      apiKey: "free-key:fx",
      documentId: pdf.documentId,
      documentKey: pdf.documentKey,
    }),
  ).rejects.toMatchObject({ kind: "invalid_response" });
  await expect(
    client.download({
      apiKey: "free-key:fx",
      documentId: pdf.documentId,
      documentKey: pdf.documentKey,
    }),
  ).rejects.toMatchObject({ kind: "invalid_response" });

  const callsBeforeRejectedLanguage = sent.length;
  await expect(
    client.upload({
      apiKey: "free-key:fx",
      filename: "notes.pdf",
      bytes: PDF,
      sourceLanguage: AUTO_LANGUAGE,
      targetLanguage: "bn",
    }),
  ).rejects.toMatchObject({ kind: "invalid_request" });
  expect(sent.length).toBe(callsBeforeRejectedLanguage);
  expect(DEEPL_DOCUMENT_RESULT_LIMIT_BYTES).toBe(50_000_000);
});

test("deepl documents: a result stops at the byte ceiling while it is read", async () => {
  const chunks = [Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5])];
  let reads = 0;
  const fetchImpl: FetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (name.toLowerCase() === "content-length" ? "3" : "application/pdf") },
    json: async () => ({}),
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks[reads];
        reads += 1;
        if (!next) controller.close();
        else controller.enqueue(next);
      },
    }),
  });
  const client = createDeepLDocumentClient({ fetchImpl, resultLimitBytes: 4 });
  await expect(
    client.download({ apiKey: "free-key:fx", documentId: "pdf-id", documentKey: "pdf-key" }),
  ).rejects.toMatchObject({ kind: "invalid_request" });
  expect(reads).toBeGreaterThan(1);
});

test("deepl documents: a stalled upload times out without a file", async () => {
  const fetchImpl: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(new Error("aborted"));
      });
    });
  const client = createDeepLDocumentClient({ fetchImpl });
  await expect(
    client.upload(
      {
        apiKey: "free-key:fx",
        filename: "notes.pdf",
        bytes: PDF,
        sourceLanguage: AUTO_LANGUAGE,
        targetLanguage: "en",
      },
      { timeoutMs: 20 },
    ),
  ).rejects.toMatchObject({ kind: "timeout" });
});
