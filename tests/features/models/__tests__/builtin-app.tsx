import { createProvider } from "@earendil-works/pi-ai/models";
import {
  stream as chatStream,
  streamSimple as chatStreamSimple,
} from "@earendil-works/pi-ai/api/openai-completions";
import {
  stream as anthropicStream,
  streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import cubeIcon from "../../../../assets/icons/cube-outline.svg";
import { registerBuiltinIntegrations } from "../../../../src/app/integrations-setup";
import { startApp } from "../../../../src/app/startup";
import { ConnectionFields } from "../../../../src/modules/ai/ui/connection-fields";

startApp({
  registerIntegrations: (registry) => {
    registerBuiltinIntegrations(registry);
    registry.registerProvider({
      id: "example:builtin",
      labelKey: "models.preset.custom",
      supportedApis: ["openai-completions", "anthropic-messages"],
      defaultApi: "openai-completions",
      defaultBaseUrl: "https://builtin.example.test/go",
      catalogProviderId: null,
      discovery: { kind: "builtin" },
      createPiProvider: () =>
        createProvider({
          id: "example:builtin",
          baseUrl: "https://builtin.example.test/go",
          models: [
            {
              id: "builtin-chat",
              name: "Builtin Chat",
              api: "openai-completions",
              provider: "example:builtin",
              baseUrl: "https://builtin.example.test/go/openai/v1",
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 64_000,
              maxTokens: 4_096,
              reasoning: false,
            },
            {
              id: "builtin-claude",
              name: "Builtin Claude",
              api: "anthropic-messages",
              provider: "example:builtin",
              baseUrl: "https://builtin.example.test/go/anthropic",
              input: ["text", "image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 200_000,
              maxTokens: 8_192,
              reasoning: true,
            },
            {
              id: "builtin-classifier",
              type: "classifier",
              name: "Classifier",
              api: "typesafe-system-one",
              provider: "example:builtin",
              baseUrl: "https://builtin.example.test",
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 8_192,
            },
            {
              id: "builtin-image",
              type: "image",
              name: "Image Gen",
              api: "openai-images",
              provider: "example:builtin",
              baseUrl: "https://builtin.example.test",
              input: ["text"],
              output: ["image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            },
          ],
          auth: {},
          api: {
            "openai-completions": { stream: chatStream, streamSimple: chatStreamSimple },
            "anthropic-messages": { stream: anthropicStream, streamSimple: anthropicStreamSimple },
          },
        }),
    });
    registry.registerPresentation({
      providerTypeId: "example:builtin",
      Settings: ConnectionFields,
      icon: cubeIcon,
    });
  },
});
