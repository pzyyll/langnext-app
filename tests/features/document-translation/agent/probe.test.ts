import { expect, open, test } from "nsh/test";
import { t } from "nsh/i18n";
import type { ProviderChannel } from "../../../../src/modules/ai/contracts/channel";
import type { ProviderModel } from "../../../../src/modules/ai/contracts/model";
import {
  credentialStorageKey,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../../src/features/models/store";
import { PRESETS_STORAGE_KEY } from "../../../../src/features/presets/store";
import type { TranslationPreset } from "../../../../src/features/presets/types";

const NOW = "2026-12-12T00:00:00.000Z";
const MODEL_URL = "https://model.example.test/v1";
const PRESET_URL = "https://preset.example.test/translate";
const CREDENTIAL = "sk-probe-secret";
const TRANSLATION = "第一段提到了太阳。";

const channel: ProviderChannel = {
  id: "channel-probe",
  presetId: "custom",
  displayName: "Probe channel",
  defaultApi: "openai-completions",
  baseUrl: MODEL_URL,
  hasCredential: true,
  enabled: true,
  sortOrder: 0,
  revision: 1,
  insecureHttpConfirmedAt: null,
  modelsLastSyncedAt: null,
  modelsLastSyncError: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const model: ProviderModel = {
  id: "model-probe",
  providerId: channel.id,
  modelKey: "agent-model",
  origin: "manual",
  syncStatus: "active",
  enabled: true,
  displayName: null,
  displayNameOverride: null,
  apiOverride: null,
  capabilities: { text: true, image: false, pdf: false, video: false },
  reasoning: false,
  thinkingLevels: [],
  thinkingLevelMap: null,
  thinkingLevelsCustomized: false,
  customThinkingLevelMap: null,
  contextLimit: 128_000,
  maxTokens: 8_192,
  lastSeenAt: null,
  createdAt: NOW,
  updatedAt: NOW,
};

const preset: TranslationPreset = {
  id: "preset-probe",
  name: "Probe preset",
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
  engine: { kind: "deeplx", endpointUrl: PRESET_URL, credentialRef: null },
};

const storage: Record<string, string> = {
  [PROVIDERS_STORAGE_KEY]: JSON.stringify([channel]),
  [MODELS_STORAGE_KEY]: JSON.stringify([model]),
  [credentialStorageKey(channel.id)]: CREDENTIAL,
  [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [preset] }),
};

function sse(payloads: readonly string[]) {
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: payloads.map((payload) => `data: ${payload}\n\n`).join(""),
  };
}

function toolRound(): ReturnType<typeof sse> {
  return sse([
    JSON.stringify({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call-probe",
                type: "function",
                function: {
                  name: "translate_segment",
                  arguments: JSON.stringify({ segmentId: "s1" }),
                },
              },
            ],
          },
        },
      ],
    }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }),
    "[DONE]",
  ]);
}

function answerRound(): ReturnType<typeof sse> {
  return sse([
    JSON.stringify({ choices: [{ delta: { content: "done" } }] }),
    JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] }),
    "[DONE]",
  ]);
}

test("document agent probe: opening the entry makes no request; starting completes one task", async () => {
  let modelCalls = 0;
  const app = await open("./__tests__/probe-entry.tsx", {
    storage,
    network: {
      [`POST ${MODEL_URL}/chat/completions`]: () => {
        modelCalls += 1;
        return modelCalls === 1 ? toolRound() : answerRound();
      },
      [`POST ${PRESET_URL}`]: { body: { code: 200, data: TRANSLATION } },
    },
  });
  await app.waitUntil(() => app.enabled("id:probe-start"));
  expect(app.requests()).toHaveLength(0);
  expect(app.texts()).toContain(t("agent.probe.status.idle"));

  await app.press("id:probe-start");
  await app.waitFor(`text:${t("agent.probe.status.done")}`);

  expect(app.requests().map((request) => request.url)).toEqual([
    `${MODEL_URL}/chat/completions`,
    PRESET_URL,
    `${MODEL_URL}/chat/completions`,
  ]);
  const texts = app.texts();
  expect(texts).toContain(t("agent.probe.calls", { count: 2 }));
  expect(texts).toContain(t("agent.probe.translated", { count: 1 }));
  expect(texts.join("\n")).not.toContain(CREDENTIAL);
  expect(texts.join("\n")).not.toContain(TRANSLATION);
});

test("document agent probe: cancel stops the task and never shows success", async () => {
  const app = await open("./__tests__/probe-entry.tsx", {
    storage,
    network: {
      [`POST ${MODEL_URL}/chat/completions`]: {
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: `data: ${JSON.stringify({ choices: [{ delta: { content: "waiting" } }] })}\n\n`,
        open: true,
      },
      [`POST ${PRESET_URL}`]: { body: { code: 200, data: TRANSLATION } },
    },
  });
  await app.waitUntil(() => app.enabled("id:probe-start"));
  await app.press("id:probe-start");
  await app.waitFor(`text:${t("agent.probe.status.running")}`);
  await app.press("id:probe-cancel");
  await app.waitFor(`text:${t("agent.probe.status.cancelled")}`);

  expect(app.texts()).not.toContain(t("agent.probe.status.done"));
  expect(app.requests().map((request) => request.url)).toEqual([`${MODEL_URL}/chat/completions`]);
});
