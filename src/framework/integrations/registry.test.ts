import type { TranslationKey } from "nsh/i18n";
import { expect, test } from "nsh/test";
import cubeIcon from "../../../assets/icons/cube-outline.svg";
import type { ProtocolDefinition } from "../../modules/ai/contracts/protocol";
import type { ProviderDefinition } from "../../modules/ai/contracts/provider";
import type { ProviderPresentation } from "../../modules/ai/ui/contracts";
import { AUTO_LANGUAGE } from "../languages";
import {
  documentTranslationAvailable,
  registerDocumentTranslationIntegrations,
} from "../../integrations/document-translation";
import type { CapabilityChannelDefinition, CapabilityId, HostServices } from "./contracts";
import { IntegrationError, createIntegrationRegistry } from "./registry";

function exampleProtocol(id = "example:protocol"): ProtocolDefinition {
  return {
    id,
    labelKey: "ai.protocol.example" as TranslationKey,
    resolveTarget: () => ({ method: "GET", url: "https://example.test/v1/models", headers: {} }),
    listModels: async () => [],
  };
}

function exampleProvider(overrides: Partial<ProviderDefinition> = {}): ProviderDefinition {
  return {
    id: "example:provider",
    labelKey: "models.preset.custom",
    allowedProtocolIds: ["example:protocol"],
    defaultProtocolId: "example:protocol",
    defaultBaseUrl: "https://example.test/v1",
    catalogProviderId: null,
    ...overrides,
  };
}

function examplePresentation(providerTypeId = "example:provider"): ProviderPresentation {
  return {
    providerTypeId,
    Settings: (() => null) as unknown as ProviderPresentation["Settings"],
    icon: cubeIcon,
  };
}

function exampleChannel(
  id: string,
  capability: CapabilityId = "tts",
): CapabilityChannelDefinition<{ voice: string }, string, string> {
  return {
    id,
    capability,
    labelKey: `settings.example.${id}` as TranslationKey,
    icon: cubeIcon,
    configurable: true,
    config: {
      parse: (raw) =>
        typeof raw === "object" && raw !== null && "voice" in raw
          ? (raw as { voice: string })
          : null,
      defaults: () => ({ voice: "default" }),
    },
    credential: null,
    describe: () => id,
    readiness: async () => ({ ready: true }),
    execute: async (_binding, input) => input,
    failureKey: () => null,
  };
}

function expectIntegrationError(run: () => void, axis: string, id: string): void {
  let caught: unknown = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof IntegrationError).toBe(true);
  expect(caught).toMatchObject({ name: "IntegrationError", axis, id });
}

test("integration registry: registers and reads the four axes", () => {
  const registry = createIntegrationRegistry();
  const protocol = exampleProtocol();
  const provider = exampleProvider();
  const presentation = examplePresentation();
  const tts = exampleChannel("google-cloud", "tts");
  const ocr = exampleChannel("baidu", "ocr");

  registry.registerProtocol(protocol);
  registry.registerProvider(provider);
  registry.registerPresentation(presentation);
  registry.registerCapability(tts);
  registry.registerCapability(ocr);

  expect(registry.get("protocol", "example:protocol")).toBe(protocol);
  expect(registry.get("provider", "example:provider")).toBe(provider);
  expect(registry.get("provider-presentation", "example:provider")).toBe(presentation);
  expect(registry.capabilities("tts").map((entry) => entry.id)).toEqual(["google-cloud"]);
  expect(registry.capabilities("ocr").map((entry) => entry.id)).toEqual(["baidu"]);
  expect(registry.list("capability").map((entry) => entry.id)).toEqual(["google-cloud", "baidu"]);
});

test("integration registry: rejects blank and duplicate ids", () => {
  const registry = createIntegrationRegistry();
  registry.registerProtocol(exampleProtocol());

  expectIntegrationError(() => registry.registerProtocol(exampleProtocol("  ")), "protocol", "  ");
  expectIntegrationError(
    () => registry.registerProtocol(exampleProtocol()),
    "protocol",
    "example:protocol",
  );
  expectIntegrationError(() => registry.registerCapability(exampleChannel("")), "capability", "");
  registry.registerCapability(exampleChannel("google-cloud"));
  expectIntegrationError(
    () => registry.registerCapability(exampleChannel("google-cloud")),
    "capability",
    "google-cloud",
  );
});

test("integration registry: unknown lookups name the axis and id", () => {
  const registry = createIntegrationRegistry();

  expectIntegrationError(() => registry.get("protocol", "missing"), "protocol", "missing");
  expect(registry.find("provider", "missing")).toBeNull();
  expectIntegrationError(
    () => registry.get("provider-presentation", "missing"),
    "provider-presentation",
    "missing",
  );
});

test("integration registry: diagnostics report cross-axis inconsistencies", () => {
  const registry = createIntegrationRegistry();
  registry.registerProtocol(exampleProtocol());
  registry.registerProvider(
    exampleProvider({
      allowedProtocolIds: ["example:protocol", "example:missing"],
      catalogProtocolId: "example:catalog-missing",
    }),
  );
  registry.registerCapability(exampleChannel("orphan", "audio" as unknown as CapabilityId));

  const diagnostics = registry.diagnostics();
  const codes = diagnostics.map((entry) => entry.code);
  expect(codes.includes("unknown_protocol")).toBe(true);
  expect(codes.includes("missing_presentation")).toBe(true);
  expect(codes.includes("invalid_capability")).toBe(true);
  expect(diagnostics.some((entry) => entry.message.includes("example:missing"))).toBe(true);
  expect(diagnostics.some((entry) => entry.id === "orphan")).toBe(true);
});

test("integration registry: consistent assembly reports no diagnostics", () => {
  const registry = createIntegrationRegistry();
  registry.registerProtocol(exampleProtocol());
  registry.registerProvider(exampleProvider());
  registry.registerPresentation(examplePresentation());
  registry.registerCapability(exampleChannel("google-cloud"));

  expect(registry.diagnostics()).toEqual([]);
});
test("integration registry: capability lookup is scoped to one capability", () => {
  const registry = createIntegrationRegistry();
  const tts = exampleChannel("google-cloud", "tts");
  const ocr = exampleChannel("google-cloud", "ocr");
  registry.registerCapability(tts);
  registry.registerCapability(ocr);

  expect(registry.findCapability("tts", "google-cloud")).toBe(tts);
  expect(registry.findCapability("ocr", "google-cloud")).toBe(ocr);
  expect(registry.findCapability("detect", "google-cloud")).toBeNull();
  expect(registry.capabilities("detect")).toEqual([]);
});

test("integration registry: document translation exists only in a build that registers DeepL", async () => {
  const absent = createIntegrationRegistry();
  expect(absent.capabilities("document-translation")).toEqual([]);
  expect(documentTranslationAvailable(absent)).toBe(false);

  const registry = createIntegrationRegistry();
  registerDocumentTranslationIntegrations(registry);
  const channel = registry.findCapability("document-translation", "deepl");
  expect(channel).not.toBeNull();
  expect(registry.capabilities("document-translation").map((entry) => entry.id)).toEqual(["deepl"]);
  expect(documentTranslationAvailable(registry)).toBe(true);
  expect(registry.diagnostics()).toEqual([]);
  expect(channel!.credential).toBeNull();
  expect(channel!.bindingStore).toBeUndefined();
  expect(channel!.Settings).toBeUndefined();
  expect(channel!.configurable).toBe(false);

  const file = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);
  let requested = "";
  const host = {
    credential: null,
    fetchImpl: async (url: string) => {
      requested = url;
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ document_id: "doc-1", document_key: "key-1" }),
      };
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as HostServices;
  const uploaded = await channel!.execute(
    { enabled: true, configured: true, config: {}, credentialRef: null },
    {
      action: "upload",
      apiKey: "free-key:fx",
      filename: "notes.pdf",
      bytes: file,
      sourceLanguage: AUTO_LANGUAGE,
      targetLanguage: "en",
    },
    host,
  );
  expect(requested).toBe("https://api-free.deepl.com/v2/document");
  expect(uploaded).toEqual({ documentId: "doc-1", documentKey: "key-1" });
  expect(host.credential).toBeNull();
});
