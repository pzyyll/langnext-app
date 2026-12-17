import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import cubeIcon from "../../../../assets/icons/cube-outline.svg";
import { createAiRegistry } from "../../../../src/modules/ai/runtime/registry";
import type { ProviderPresentation } from "../../../../src/modules/ai/ui/contracts";
import { getApiLabel } from "../../../../src/modules/ai/ui/labels";
import { createProviderSettingsRegistry } from "../../../../src/modules/ai/ui/registry";

function examplePresentation(providerTypeId = "example:provider"): ProviderPresentation {
  return {
    providerTypeId,
    Settings: (() => null) as unknown as ProviderPresentation["Settings"],
    icon: cubeIcon,
  };
}

function createRuntime() {
  const runtime = createAiRegistry();
  runtime.registerProvider({
    id: "example:provider",
    labelKey: "models.preset.custom",
    supportedApis: ["openai-completions"],
    defaultApi: "openai-completions",
    defaultBaseUrl: "https://example.test/v1",
    catalogProviderId: null,
  });
  return { runtime, presentations: createProviderSettingsRegistry(runtime) };
}

function expectInvalidRequest(run: () => void, message: string): void {
  let caught: unknown = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toMatchObject({
    name: "ProviderProtocolError",
    kind: "invalid_request",
    message,
  });
}

test("ai registry: registers a presentation for an existing provider", () => {
  const { presentations } = createRuntime();
  const presentation = examplePresentation();

  presentations.register(presentation);

  expect(presentations.get("example:provider")).toBe(presentation);
  expect(presentations.list()).toEqual([presentation]);
  expect(presentations.find("example:missing")).toBeNull();
});

test("ai registry: rejects duplicate presentations", () => {
  const { presentations } = createRuntime();
  presentations.register(examplePresentation());

  expectInvalidRequest(
    () => presentations.register(examplePresentation()),
    t("ai.error.duplicateModule", { id: "example:provider" }),
  );
});

test("ai registry: rejects a presentation without a runtime provider", () => {
  const { presentations } = createRuntime();

  expectInvalidRequest(
    () => presentations.register(examplePresentation("example:missing")),
    t("ai.error.unknownProvider", { id: "example:missing" }),
  );
  expectInvalidRequest(
    () => presentations.get("example:missing"),
    t("ai.error.unknownPresentation", { id: "example:missing" }),
  );
});

test("ai ui: resolves localized API labels from native Pi Api values without protocol registrations", () => {
  expect(getApiLabel("openai-completions")).toBe("OpenAI Chat Completions");
  expect(getApiLabel("openai-responses")).toBe("OpenAI Responses");
  expect(getApiLabel("anthropic-messages")).toBe("Anthropic Messages");
  expect(getApiLabel("gemini-interactions")).toBe("Gemini Interactions");
  expect(getApiLabel("google-generative-ai")).toBe("Google GenerateContent");
  expect(getApiLabel("bedrock-converse-stream")).toBe("bedrock-converse-stream");
  expect(getApiLabel("google-interactions")).toBe("google-interactions");
});
