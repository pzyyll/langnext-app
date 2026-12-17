import { expect, test } from "nsh/test";
import { AUTO_LANGUAGE } from "../../../src/framework/languages";
import { createIntegrationRegistry, type HostServices } from "../../../src/framework/integrations";
import {
  deeplDocumentDefinition,
  registerDocumentTranslationIntegrations,
} from "../../../src/integrations/document-translation/index";

const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);

function jsonResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  };
}

function byteResponse(bytes: Uint8Array) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => "application/pdf" },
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

test("deepl document channel: one upload keeps the receipt inside the job", async () => {
  const calls: Array<{ url: string; authorization: string | undefined; body: unknown }> = [];
  const translated = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x32]);
  const host = {
    credential: { apiKey: "second-key:fx" },
    fetchImpl: async (url: string, init: { headers: Record<string, string>; body?: unknown }) => {
      calls.push({ url, authorization: init.headers.Authorization, body: init.body });
      if (url.endsWith("/v2/document")) {
        return jsonResponse({ document_id: "doc-secret", document_key: "key-secret" });
      }
      if (url.endsWith("/result")) return byteResponse(translated);
      return jsonResponse({ document_id: "doc-secret", status: "done", billed_characters: 12 });
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as HostServices;
  const binding = { enabled: true, configured: true, config: {}, credentialRef: "preset-ref" };
  const input = {
    filename: "notes.pdf",
    bytes: PDF,
    sourceLanguage: AUTO_LANGUAGE,
    targetLanguage: "en" as const,
  };

  const first = await deeplDocumentDefinition.execute(binding, input, {
    ...host,
    credential: { apiKey: "first-key:fx" },
  } as HostServices);
  const second = await deeplDocumentDefinition.execute(binding, input, host);
  expect(calls.map((call) => call.authorization).slice(0, 2)).toEqual([
    "DeepL-Auth-Key first-key:fx",
    "DeepL-Auth-Key second-key:fx",
  ]);
  expect(Object.keys(second).sort()).toEqual(["download", "status"]);
  expect(JSON.stringify(second)).not.toContain("key-secret");
  expect(JSON.stringify(second)).not.toContain("doc-secret");

  expect(await second.status()).toEqual({ status: "done", billedCharacters: 12 });
  expect([...(await second.download())]).toEqual([...translated]);
  expect(calls.map((call) => call.url)).toEqual([
    "https://api-free.deepl.com/v2/document",
    "https://api-free.deepl.com/v2/document",
    "https://api-free.deepl.com/v2/document/doc-secret",
    "https://api-free.deepl.com/v2/document/doc-secret/result",
  ]);
  expect(calls[2]!.body).toBe(JSON.stringify({ document_key: "key-secret" }));
  expect(calls[3]!.body).toBe(JSON.stringify({ document_key: "key-secret" }));
  expect(first).not.toBe(second);
});

test("deepl document channel: a missing registration reads no key and lists no channel", async () => {
  const registry = createIntegrationRegistry();
  let reads = 0;
  const channel = registry.findCapability("document-translation", "deepl");
  if (channel) {
    reads += 1;
    await channel.execute(
      { enabled: true, configured: true, config: {}, credentialRef: null },
      {},
      { credential: { apiKey: "unread-key:fx" } } as unknown as HostServices,
    );
  }
  expect(channel).toBeNull();
  expect(reads).toBe(0);

  let fetches = 0;
  const previous = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetches += 1;
    throw new Error("network");
  }) as typeof fetch;
  try {
    registerDocumentTranslationIntegrations(registry);
    expect(registry.capabilities("document-translation").map((entry) => entry.id)).toEqual([
      "deepl",
    ]);
    expect(registry.diagnostics()).toEqual([]);
    expect(fetches).toBe(0);
  } finally {
    globalThis.fetch = previous;
  }
});
