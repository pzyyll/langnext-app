import type { Api } from "@earendil-works/pi-ai";
import type { TranslationKey } from "nsh/i18n";
import { expect, test } from "nsh/test";
import cubeIcon from "../../../assets/icons/cube-outline.svg";
import type { ProviderDefinition } from "../../../src/modules/ai/contracts/provider";
import type { ProviderPresentation } from "../../../src/modules/ai/ui/contracts";
import {
  documentTranslationAvailable,
  registerDocumentTranslationIntegrations,
} from "../../../src/integrations/document-translation";
import type {
  CapabilityChannelDefinition,
  CapabilityId,
} from "../../../src/framework/integrations/contracts";
import {
  IntegrationError,
  createIntegrationRegistry,
} from "../../../src/framework/integrations/registry";

function exampleProvider(overrides: Partial<ProviderDefinition> = {}): ProviderDefinition {
  return {
    id: "example:provider",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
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
    portability: { kind: "local-only" },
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

test("integration registry: registers and reads the three axes", () => {
  const registry = createIntegrationRegistry();
  const provider = exampleProvider();
  const presentation = examplePresentation();
  const tts = exampleChannel("google-cloud", "tts");
  const ocr = exampleChannel("baidu", "ocr");

  registry.registerProvider(provider);
  registry.registerPresentation(presentation);
  registry.registerCapability(tts);
  registry.registerCapability(ocr);

  expect(registry.get("provider", "example:provider")).toBe(provider);
  expect(registry.get("provider-presentation", "example:provider")).toBe(presentation);
  expect(registry.capabilities("tts").map((entry) => entry.id)).toEqual(["google-cloud"]);
  expect(registry.capabilities("ocr").map((entry) => entry.id)).toEqual(["baidu"]);
  expect(registry.list("capability").map((entry) => entry.id)).toEqual(["google-cloud", "baidu"]);
});

test("integration registry: rejects blank and duplicate ids", () => {
  const registry = createIntegrationRegistry();
  registry.registerProvider(exampleProvider());

  expectIntegrationError(
    () => registry.registerProvider(exampleProvider({ id: "  " })),
    "provider",
    "  ",
  );
  expectIntegrationError(
    () => registry.registerProvider(exampleProvider()),
    "provider",
    "example:provider",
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

  expectIntegrationError(() => registry.get("provider", "missing"), "provider", "missing");
  expect(registry.find("provider", "missing")).toBeNull();
  expectIntegrationError(
    () => registry.get("provider-presentation", "missing"),
    "provider-presentation",
    "missing",
  );
});

test("integration registry: diagnostics report cross-axis inconsistencies", () => {
  const registry = createIntegrationRegistry();
  registry.registerProvider(
    exampleProvider({
      supportedApis: [
        "openai-completions",
        "bedrock-converse-stream" as Api,
        "google-interactions" as Api,
      ],
    }),
  );
  registry.registerCapability(exampleChannel("orphan", "audio" as unknown as CapabilityId));

  const diagnostics = registry.diagnostics();
  const codes = diagnostics.map((entry) => entry.code);
  expect(codes.includes("unknown_protocol")).toBe(true);
  expect(codes.includes("missing_presentation")).toBe(true);
  expect(codes.includes("invalid_capability")).toBe(true);
  expect(diagnostics.some((entry) => entry.message.includes("bedrock-converse-stream"))).toBe(true);
  expect(diagnostics.some((entry) => entry.message.includes("google-interactions"))).toBe(true);
  expect(diagnostics.some((entry) => entry.id === "orphan")).toBe(true);

  const protoRegistry = createIntegrationRegistry();
  for (const protoKey of ["constructor", "toString", "__proto__"]) {
    const id = `example:proto-${protoKey}`;
    protoRegistry.registerProvider(
      exampleProvider({
        id,
        supportedApis: [protoKey as Api],
        defaultApi: protoKey as Api,
      }),
    );
    protoRegistry.registerPresentation(examplePresentation(id));
  }
  const protoDiagnostics = protoRegistry.diagnostics();
  expect(
    protoDiagnostics.map((entry) => ({
      code: entry.code,
      id: entry.id,
      hasKey: entry.message.includes(entry.id.replace("example:proto-", "")),
    })),
  ).toEqual([
    { code: "unknown_protocol", id: "example:proto-constructor", hasKey: true },
    { code: "unknown_protocol", id: "example:proto-toString", hasKey: true },
    { code: "unknown_protocol", id: "example:proto-__proto__", hasKey: true },
  ]);
});

test("integration registry: consistent assembly reports no diagnostics", () => {
  const registry = createIntegrationRegistry();
  registry.registerProvider(exampleProvider());
  registry.registerPresentation(examplePresentation());
  registry.registerCapability(exampleChannel("google-cloud"));

  expect(registry.diagnostics()).toEqual([]);

  const badPortability = {
    ...exampleChannel("bad-portability"),
    portability: { kind: "portable" },
  } as unknown as CapabilityChannelDefinition<{ voice: string }, string, string>;
  registry.registerCapability(badPortability);
  expect(registry.diagnostics()).toMatchObject([
    { code: "invalid_portability", axis: "capability", id: "bad-portability" },
  ]);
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
});
