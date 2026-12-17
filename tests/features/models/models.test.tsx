import { expect, open, test } from "nsh/test";
import {
  credentialStorageKey,
  MODELS_STORAGE_KEY,
  PROVIDERS_STORAGE_KEY,
} from "../../../src/features/models/store";
import { startDraftFromEmptyState } from "./__tests__/fixtures";
import type { ProviderChannel } from "../../../src/modules/ai/contracts/channel";
import type { ProviderModel } from "../../../src/modules/ai/contracts/model";

const APP_ENTRY = "../../../App.tsx";

const viewport = { width: 1040, height: 720, platform: "windows" as const };

/** Launch opens the documents page; every flow in this file starts on Integrations > Models. */
async function openModels(options?: Parameters<typeof open>[1]) {
  const app = await open(APP_ENTRY, options);
  await app.press("id:nav-integrations");
  await app.waitFor("id:models-section");
  return app;
}

function sampleChannels(): ProviderChannel[] {
  return [
    {
      id: "ch-openai",
      presetId: "openai",
      displayName: "OpenAI Main",
      defaultApi: "openai-completions",
      baseUrl: null,
      hasCredential: true,
      enabled: true,
      sortOrder: 0,
      revision: 1,
      insecureHttpConfirmedAt: null,
      modelsLastSyncedAt: null,
      modelsLastSyncError: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "ch-claude",
      presetId: "anthropic",
      displayName: "Claude Team",
      defaultApi: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      hasCredential: true,
      enabled: false,
      sortOrder: 1,
      revision: 1,
      insecureHttpConfirmedAt: null,
      modelsLastSyncedAt: null,
      modelsLastSyncError: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function sampleModels(): ProviderModel[] {
  return [
    {
      id: "m-existing",
      providerId: "ch-openai",
      modelKey: "gpt-4o",
      origin: "remote",
      syncStatus: "active",
      enabled: true,
      displayName: "GPT-4o",
      displayNameOverride: "Custom GPT-4o",
      apiOverride: null,
      capabilities: { text: true, image: true, pdf: true, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
      contextLimit: 128_000,
      maxTokens: 16_384,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "m-legacy",
      providerId: "ch-openai",
      modelKey: "legacy-gpt",
      origin: "remote",
      syncStatus: "active",
      enabled: false,
      displayName: "Legacy GPT",
      displayNameOverride: null,
      apiOverride: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
      contextLimit: null,
      maxTokens: null,
      lastSeenAt: "2026-01-01T00:00:00.000Z",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "m-manual",
      providerId: "ch-openai",
      modelKey: "custom-local",
      origin: "manual",
      syncStatus: "active",
      enabled: true,
      displayName: null,
      displayNameOverride: "Local Model",
      apiOverride: null,
      capabilities: { text: true, image: false, pdf: false, video: false },
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: false,
      customThinkingLevelMap: null,
      contextLimit: null,
      maxTokens: null,
      lastSeenAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
}

function seededStorage(
  channels = sampleChannels(),
  models = sampleModels(),
): Record<string, string> {
  return {
    "settings.language": "en",
    [PROVIDERS_STORAGE_KEY]: JSON.stringify(channels),
    [MODELS_STORAGE_KEY]: JSON.stringify(models),
    [credentialStorageKey("ch-openai")]: "sk-openai-secret",
    [credentialStorageKey("ch-claude")]: "sk-ant-secret",
  };
}

test("creates a new channel with non-loopback HTTP confirmation and stores secrets separately", async () => {
  const app = await openModels({
    ...viewport,
    storage: { "settings.language": "en" },
  });
  expect(app.shows("id:empty-add-channel-button")).toBe(true);

  await app.press("id:empty-add-channel-button");
  await app.waitFor("id:add-channel-dialog");
  await app.press("id:provider-preset-custom");
  await app.waitUntil(() => !app.shows("id:add-channel-dialog"));
  await app.waitFor("id:provider-editor");

  await app.clear("id:channel-name-input");
  await app.press("id:save-channel-button");
  expect(app.texts()).toContain("Display name is required.");

  await app.type("id:channel-name-input", "Self Hosted");
  await app.type("id:connection-url-input", "http://192.168.1.50:8080/v1");
  await app.waitFor("id:connection-insecure-checkbox");

  await app.press("id:save-channel-button");
  expect(app.texts()).toContain("Confirm unencrypted http:// before saving this channel.");

  await app.press("id:connection-insecure-checkbox");
  await app.type("id:connection-token-input", "sk-secret-token-123");
  await app.press("id:save-channel-button");

  await app.waitUntil(() => app.storage()[PROVIDERS_STORAGE_KEY] !== undefined);
  expect(app.shows("id:provider-editor")).toBe(true);
  expect(app.texts()).toContain("Self Hosted");

  const storedProvidersRaw = app.storage()[PROVIDERS_STORAGE_KEY];
  const storedProviders = JSON.parse(storedProvidersRaw!) as ProviderChannel[];
  expect(storedProviders).toHaveLength(1);
  expect(storedProviders[0]!.displayName).toBe("Self Hosted");
  expect(storedProviders[0]!.presetId).toBe("custom");
  expect(storedProviders[0]!.hasCredential).toBe(true);
  expect(storedProviders[0]!.insecureHttpConfirmedAt).not.toBeNull();
  expect(storedProvidersRaw).not.toContain("sk-secret-token-123");
  expect(app.storage()[credentialStorageKey(storedProviders[0]!.id)]).toBe("sk-secret-token-123");
});

test("supports inline rename, channel toggle, dirty guard, cancel/save, and token reset", async () => {
  const app = await openModels({
    ...viewport,
    storage: seededStorage(),
  });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:provider-editor");

  await app.press("id:rename-channel-button");
  await app.waitFor("id:rename-channel-input");
  await app.clear("id:rename-channel-input");
  await app.type("id:rename-channel-input", "OpenAI Renamed");
  await app.press("id:confirm-rename-channel");
  await app.waitUntil(() => !app.shows("id:rename-channel-input"));
  expect(app.texts()).toContain("OpenAI Renamed");

  await app.press("id:channel-enabled-switch");
  const afterToggle = JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[];
  expect(afterToggle[0]!.enabled).toBe(false);

  expect(app.enabled("id:test-connection-button")).toBe(true);
  await app.type("id:connection-url-input", "https://proxy.example.com/v1");
  expect(app.texts()).toContain("Unsaved");
  expect(app.enabled("id:test-connection-button")).toBe(true);
  expect(app.enabled("id:get-models-button")).toBe(true);

  await app.press("id:cancel-channel-button");
  expect(app.value("id:connection-url-input")).toBe("");
  expect(app.enabled("id:test-connection-button")).toBe(true);

  await app.press("id:clear-token-button");
  expect(app.shows("id:keep-token-button")).toBe(true);
  await app.press("id:save-channel-button");

  await app.waitUntil(() => app.storage()[credentialStorageKey("ch-openai")] === undefined);
  const afterSave = JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[];
  expect(afterSave[0]!.hasCredential).toBe(false);
});

test("reorders channels and deletes a channel with its models and credentials", async () => {
  const app = await openModels({
    ...viewport,
    storage: seededStorage(),
  });

  // The reorder grip stays hidden until the row is hovered.
  await app.hover("id:add-channel-button");
  expect(app.viewStyle("id:channel-grip-ch-claude")?.opacity).toBe(0);
  await app.hover("id:channel-row-ch-claude");
  expect(app.viewStyle("id:channel-grip-ch-claude")?.opacity).toBe(1);

  // Dragging the second channel above the first persists the new order.
  await app.drag("id:channel-row-ch-claude", { x: 0, y: -80 });
  await app.waitUntil(
    () =>
      (JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[])[0]!.id ===
      "ch-claude",
  );
  const reordered = JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[];
  expect(reordered[1]!.id).toBe("ch-openai");

  await app.press("id:channel-item-ch-claude");
  await app.waitFor("id:provider-editor");
  expect(app.texts()).toContain("Claude Team");

  await app.press("id:delete-channel-button");
  await app.waitFor("id:delete-channel-dialog");
  await app.press("role:button[Delete]");
  await app.waitUntil(() => !app.shows("id:delete-channel-dialog"));
  await app.waitFor("id:channels-list");

  const remaining = JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[];
  expect(remaining).toHaveLength(1);
  expect(remaining[0]!.id).toBe("ch-openai");
  expect(app.storage()[credentialStorageKey("ch-claude")]).toBeUndefined();
});

test("reorders channels with the grip arrow keys and keeps the focus", async () => {
  // A Linux host delivers raw keys to the focused view, as a desktop does.
  const app = await openModels({
    ...viewport,
    platform: "linux",
    storage: seededStorage(),
  });

  await app.press("id:channel-grip-ch-claude");
  await app.keyboard.press("arrowup");
  await app.waitUntil(
    () =>
      (JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[])[0]!.id ===
      "ch-claude",
  );

  // The grip keeps the focus across the reorder, so the next key moves it back.
  await app.keyboard.press("arrowdown");
  await app.waitUntil(
    () =>
      (JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[])[0]!.id ===
      "ch-openai",
  );
});

test("keeps the previous channel order when the reorder write fails", async () => {
  const failing = await openModels({
    ...viewport,
    platform: "linux",
    storage: seededStorage(),
    modules: {
      nsh: {
        "Storage.setItem": async (key: string) => {
          if (key === PROVIDERS_STORAGE_KEY) throw new Error("Simulated write failure");
        },
      },
    },
  });
  await failing.waitFor("id:channel-item-ch-claude");

  await failing.press("id:channel-grip-ch-claude");
  await failing.keyboard.press("arrowup");
  await failing.waitFor("id:channels-reorder-error");

  const stored = JSON.parse(failing.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[];
  expect(stored[0]!.id).toBe("ch-openai");
  expect(stored[1]!.id).toBe("ch-claude");
});

test("tests connection and syncs remote models while preserving overrides and manual entries", async () => {
  const channels = sampleChannels().map((ch) =>
    ch.id === "ch-openai"
      ? { ...ch, presetId: "custom" as const, baseUrl: "https://api.openai.com/v1" }
      : ch,
  );
  const app = await openModels({
    ...viewport,
    storage: seededStorage(channels),
    network: {
      "GET https://api.openai.com/v1/models": {
        status: 200,
        body: {
          data: [{ id: "gpt-4o" }, { id: "gpt-4.1-mini" }],
        },
      },
      "GET https://api.anthropic.com/v1/models*": (req) => {
        if (req.url.includes("after_id=gpt-4o")) {
          return {
            status: 200,
            body: {
              data: [{ id: "claude-sonnet-4-20250514", display_name: "Claude Sonnet 4" }],
              has_more: false,
            },
          };
        }
        return {
          status: 200,
          body: {
            data: [{ id: "gpt-4o" }],
            has_more: true,
            last_id: "gpt-4o",
          },
        };
      },
    },
  });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:test-connection-button");

  await app.press("id:test-connection-button");
  await app.waitUntil(() => app.texts().some((t) => t.includes("2 models reachable")));
  expect(app.requests()[0]!.headers.authorization).toBe("Bearer sk-openai-secret");

  await app.press("id:get-models-button");
  await app.waitUntil(() => app.shows("id:model-row-gpt-4.1-mini"));

  expect(app.texts()).toContain("Custom GPT-4o");
  expect(app.texts()).toContain("Local Model");
  expect(app.texts()).toContain("Missing");

  const storedModels = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const added = storedModels.find((m) => m.modelKey === "gpt-4.1-mini");
  const kept = storedModels.find((m) => m.modelKey === "gpt-4o");
  const legacy = storedModels.find((m) => m.modelKey === "legacy-gpt");
  const manual = storedModels.find((m) => m.modelKey === "custom-local");

  expect(added?.enabled).toBe(false);
  expect(kept?.enabled).toBe(true);
  expect(kept?.displayNameOverride).toBe("Custom GPT-4o");
  expect(kept?.capabilities.pdf).toBe(true);
  expect(legacy?.syncStatus).toBe("missing");
  expect(manual?.origin).toBe("manual");

  await app.press("id:connection-adapter-select");
  await app.waitFor("role:option[Anthropic Messages]");
  await app.press("role:option[Anthropic Messages]");
  await app.clear("id:connection-url-input");
  await app.type("id:connection-url-input", "https://api.anthropic.com");
  await app.press("id:get-models-button");
  await app.waitUntil(() => app.shows("id:model-row-claude-sonnet-4-20250514"));

  const antRequests = app.requests().filter((r) => r.url.includes("anthropic.com/v1/models"));
  expect(antRequests.length).toBe(2);
  expect(antRequests[0]!.headers["anthropic-version"]).toBe("2026-10-21");
  expect(antRequests[0]!.headers["x-api-key"]).toBe("sk-openai-secret");
  expect(app.count("id:model-row-gpt-4o")).toBe(1);
  expect(app.shows("id:model-row-gpt-4o >> text:Custom GPT-4o")).toBe(true);

  const modelsAfterResync = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const keptAfterResync = modelsAfterResync.filter((m) => m.modelKey === "gpt-4o");
  expect(keptAfterResync).toHaveLength(1);
  expect(keptAfterResync[0]!.id).toBe(kept?.id);
  expect(keptAfterResync[0]!.displayNameOverride).toBe("Custom GPT-4o");
  expect(keptAfterResync[0]!.capabilities.pdf).toBe(true);
  expect(keptAfterResync[0]!.enabled).toBe(true);

  expect(
    app.shows("id:model-row-claude-sonnet-4-20250514 >> text:Default (OpenAI Chat Completions)"),
  ).toBe(true);
  expect(app.texts()).not.toContain("Source: Anthropic Messages");

  await app.press("id:save-channel-button");
  await app.waitUntil(() => !app.shows("id:save-channel-button"));
  expect(
    app.shows("id:model-row-claude-sonnet-4-20250514 >> text:Default (Anthropic Messages)"),
  ).toBe(true);
});

test("records normalized sync errors without losing existing models", async () => {
  const app = await openModels({
    ...viewport,
    storage: seededStorage(),
    network: {
      "GET https://api.openai.com/v1/models": {
        status: 401,
        body: { error: { message: "Unauthorized" } },
      },
    },
  });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:provider-editor");

  await app.press("id:get-models-button");
  await app.waitUntil(() =>
    app.texts().some((t) => t.includes("Authentication failed (HTTP 401)")),
  );
  expect(app.shows("id:model-row-gpt-4o")).toBe(true);
});

test("adds manual models, configures model overrides, searches, persists filter, and bulk deletes", async () => {
  const app = await openModels({
    ...viewport,
    storage: seededStorage(),
    network: {
      "GET https://models.dev/models.json": { status: 200, body: {} },
    },
  });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:provider-editor");

  await app.press("id:add-model-button");
  await app.waitFor("id:add-model-dialog");
  await app.type("id:add-model-key-input", "o4-mini");
  await app.type("id:add-model-name-input", "O4 Mini");
  await app.press("id:confirm-add-model");
  await app.waitUntil(() => !app.shows("id:add-model-dialog"));
  expect(app.shows("id:model-row-o4-mini")).toBe(true);

  await app.press("id:configure-model-o4-mini");
  await app.waitFor("id:edit-model-dialog");
  await app.clear("id:edit-model-name-input");
  await app.type("id:edit-model-name-input", "O4 Reasoning");
  await app.press("id:edit-model-cap-image");
  await app.press("id:edit-model-cap-pdf");
  await app.type("id:edit-model-context-input", "200000");
  await app.type("id:edit-model-max-tokens-input", "32768");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  expect(app.texts()).toContain("O4 Reasoning");
  expect(app.texts()).toContain("200K ctx");
  expect(app.texts()).toContain("32768 out");

  await app.type("id:models-search-input", "Custom GPT");
  expect(app.shows("id:model-row-gpt-4o")).toBe(true);
  expect(app.shows("id:model-row-legacy-gpt")).toBe(false);
  await app.press("label:Clear model search");
  expect(app.shows("id:model-row-legacy-gpt")).toBe(true);

  await app.press("id:models-filter-select");
  await app.waitFor("role:option[Disabled]");
  await app.press("role:option[Disabled]");
  expect(app.storage()["models.enabledFilter"]).toBe("disabled");
  expect(app.shows("id:model-row-legacy-gpt")).toBe(true);
  expect(app.shows("id:model-row-gpt-4o")).toBe(false);

  const reopened = await openModels({
    ...viewport,
    storage: app.storage(),
  });
  await reopened.press("id:channel-item-ch-openai");
  await reopened.waitFor("id:provider-editor");
  expect(reopened.shows("id:model-row-legacy-gpt")).toBe(true);
  expect(reopened.shows("id:model-row-gpt-4o")).toBe(false);

  await reopened.press("id:select-models-button");
  await reopened.press("id:select-all-models-checkbox");
  await reopened.press("id:bulk-delete-models-button");
  await reopened.waitFor("id:bulk-delete-models-dialog");
  await reopened.press("role:button[Delete]");
  await reopened.waitUntil(() => !reopened.shows("id:bulk-delete-models-dialog"));
  expect(reopened.shows("id:model-row-legacy-gpt")).toBe(false);
});

test("renders cleanly at the minimum viewport in dark mode with reduced motion", async () => {
  const app = await openModels({
    ...viewport,
    width: 720,
    height: 520,
    colorScheme: "dark",
    reducedMotion: true,
    storage: seededStorage(),
  });

  expect(app.shows("id:models-section")).toBe(true);
  expect(app.shows("id:channels-list")).toBe(true);
  expect(app.shows("id:provider-editor")).toBe(false);

  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:provider-editor");
  expect(app.shows("id:models-breadcrumb")).toBe(true);
  expect(app.shows("id:model-row-gpt-4o")).toBe(true);

  await app.press("id:toggle-model-legacy-gpt");
  const updated = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(updated.find((m) => m.modelKey === "legacy-gpt")?.enabled).toBe(true);

  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  expect(app.shows("id:provider-editor")).toBe(false);
});

test("toggles a channel inline on the list and restores row focus via breadcrumb", async () => {
  const app = await openModels({
    ...viewport,
    platform: "linux",
    storage: seededStorage(),
  });

  await app.press("id:channel-toggle-ch-claude");
  await app.waitUntil(
    () =>
      (JSON.parse(app.storage()[PROVIDERS_STORAGE_KEY]!) as ProviderChannel[]).find(
        (ch) => ch.id === "ch-claude",
      )?.enabled === true,
  );
  expect(app.shows("id:channels-list")).toBe(true);
  expect(app.shows("id:provider-editor")).toBe(false);

  await app.press("id:channel-item-ch-claude");
  await app.waitFor("id:models-breadcrumb");
  await app.waitFor("id:provider-editor");

  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  expect(app.shows("id:provider-editor")).toBe(false);

  // Returning via breadcrumb restores focus to the opened channel row.
  await app.keyboard.press("enter");
  await app.waitFor("id:provider-editor");
  expect(app.texts()).toContain("Claude Team");
});

test("model editor: custom reasoning levels round-trip, stay editable, and leave the Pi snapshot intact", async () => {
  const customChannel: ProviderChannel = {
    ...sampleChannels()[0]!,
    presetId: "custom",
    displayName: "Custom Gateway",
    baseUrl: "https://gateway.example.test/v1",
  };
  const channels = [customChannel, ...sampleChannels().slice(1)];
  const reasoning: ProviderModel = {
    ...sampleModels()[0]!,
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"],
    thinkingLevelMap: { off: "none", high: "high", max: "max" },
  };
  const models = sampleModels().map((model) => (model.id === "m-existing" ? reasoning : model));
  const app = await openModels({ ...viewport, storage: seededStorage(channels, models) });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:configure-model-gpt-4o");

  await app.press("id:configure-model-gpt-4o");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-thinking-levels-switch")).toBe(true);
  expect(app.shows("id:edit-model-thinking-levels-table")).toBe(false);

  await app.hover("id:edit-model-thinking-levels-help");
  await app.waitFor("id:edit-model-thinking-levels-help-tooltip");
  expect(app.texts()).toContain(
    "Uses the levels and mapping built into Pi. Turning this off keeps reasoning enabled.",
  );
  await app.hover("id:edit-model-dialog-header");

  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-levels-table");
  expect(app.value("id:edit-model-thinking-level-value-off")).toBe("none");
  expect(app.value("id:edit-model-thinking-level-value-low")).toBe("");
  expect(app.value("id:edit-model-thinking-level-value-high")).toBe("high");
  expect(app.value("id:edit-model-thinking-level-value-max")).toBe("max");

  await app.press("id:edit-model-thinking-level-add");
  await app.waitFor("id:edit-model-thinking-level-row-new-4");
  await app.press("id:edit-model-thinking-level-select-new-4");
  await app.waitFor("role:option[medium]");
  expect(app.shows("role:option[off]")).toBe(false);
  expect(app.shows("role:option[low]")).toBe(false);
  await app.press("role:option[medium]");
  await app.type("id:edit-model-thinking-level-value-medium", "high");

  await app.press("id:edit-model-thinking-level-remove-low");
  expect(app.shows("id:edit-model-thinking-level-row-low")).toBe(false);

  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const stored = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const saved = stored.find((model) => model.id === "m-existing")!;
  expect(saved.thinkingLevelsCustomized).toBe(true);
  expect(saved.customThinkingLevelMap).toEqual({
    off: "none",
    medium: "high",
    high: "high",
    max: "max",
  });
  expect(saved.thinkingLevels).toEqual(["off", "low", "high", "max"]);
  expect(saved.thinkingLevelMap).toEqual({ off: "none", high: "high", max: "max" });
  expect(stored.find((model) => model.id === "m-legacy")!.customThinkingLevelMap).toBeNull();

  await app.press("id:configure-model-gpt-4o");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-thinking-levels-table")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-row-medium")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-row-low")).toBe(false);
  await app.press("id:edit-model-thinking-levels-switch");
  expect(app.shows("id:edit-model-thinking-levels-table")).toBe(false);
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const disabled = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const disabledModel = disabled.find((model) => model.id === "m-existing")!;
  expect(disabledModel.thinkingLevelsCustomized).toBe(false);
  expect(disabledModel.customThinkingLevelMap).toEqual({
    off: "none",
    medium: "high",
    high: "high",
    max: "max",
  });

  const restarted = await openModels({ ...viewport, storage: app.storage() });
  await restarted.press("id:channel-item-ch-openai");
  await restarted.waitFor("id:configure-model-gpt-4o");
  await restarted.press("id:configure-model-gpt-4o");
  await restarted.waitFor("id:edit-model-dialog");
  expect(restarted.shows("id:edit-model-thinking-levels-table")).toBe(false);
  await restarted.press("id:edit-model-thinking-levels-switch");
  expect(restarted.shows("id:edit-model-thinking-level-row-medium")).toBe(true);
  expect(restarted.shows("id:edit-model-thinking-level-row-low")).toBe(false);

  await restarted.press("id:edit-model-dialog >> role:button[Cancel]");
  await restarted.waitUntil(() => !restarted.shows("id:edit-model-dialog"));
  const afterCancel = JSON.parse(restarted.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(afterCancel.find((model) => model.id === "m-existing")!.thinkingLevelsCustomized).toBe(
    false,
  );
});

test("model editor: reasoning rows validate, exhaustion disables adding, and deleting all keeps Default only", async () => {
  const customChannel: ProviderChannel = {
    ...sampleChannels()[0]!,
    presetId: "custom",
    displayName: "Custom Gateway",
    baseUrl: "https://gateway.example.test/v1",
  };
  const channels = [customChannel, ...sampleChannels().slice(1)];
  const models = sampleModels().map((model) =>
    model.id === "m-manual"
      ? { ...model, reasoning: true, thinkingLevels: [], thinkingLevelMap: null }
      : model,
  );
  const app = await openModels({ ...viewport, storage: seededStorage(channels, models) });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:configure-model-custom-local");

  await app.press("id:configure-model-custom-local");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-levels-table");
  expect(app.texts()).toContain("No levels. Add one to start.");

  await app.press("id:edit-model-thinking-level-add");
  await app.waitFor("id:edit-model-thinking-level-row-new-0");
  await app.press("id:confirm-edit-model");
  expect(app.texts()).toContain("Choose a level.");

  await app.press("id:edit-model-thinking-level-select-new-0");
  await app.waitFor("role:option[low]");
  expect(app.shows("role:option[off]")).toBe(true);
  await app.press("role:option[low]");
  await app.press("id:confirm-edit-model");
  expect(app.texts()).toContain("Enter an API parameter value.");

  await app.type("id:edit-model-thinking-level-value-low", '{"x": 1}');
  await app.press("id:confirm-edit-model");
  expect(app.texts()).toContain("Enter one parameter value without spaces or JSON.");

  await app.clear("id:edit-model-thinking-level-value-low");
  await app.type("id:edit-model-thinking-level-value-low", "low");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const stored = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(stored.find((model) => model.id === "m-manual")!.customThinkingLevelMap).toEqual({
    low: "low",
  });

  await app.press("id:configure-model-custom-local");
  await app.waitFor("id:edit-model-dialog");
  const remaining = ["off", "minimal", "medium", "high", "xhigh", "max"];
  for (let index = 1; index <= remaining.length; index += 1) {
    const label = remaining[index - 1]!;
    await app.press("id:edit-model-thinking-level-add");
    await app.waitFor(`id:edit-model-thinking-level-row-new-${index}`);
    await app.press(`id:edit-model-thinking-level-select-new-${index}`);
    await app.waitFor(`role:option[${label}]`);
    if (index === 1) {
      expect(app.shows("role:option[low]")).toBe(false);
      expect(app.shows("role:option[off]")).toBe(true);
    }
    await app.press(`role:option[${label}]`);
  }
  expect(app.enabled("id:edit-model-thinking-level-add")).toBe(false);

  for (const level of ["low", "off", "minimal", "medium", "high", "xhigh", "max"]) {
    await app.press(`id:edit-model-thinking-level-remove-${level}`);
  }
  expect(app.texts()).toContain("No levels. Add one to start.");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const emptied = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const emptyModel = emptied.find((model) => model.id === "m-manual")!;
  expect(emptyModel.thinkingLevelsCustomized).toBe(true);
  expect(emptyModel.customThinkingLevelMap).toEqual({});

  await app.press("id:configure-model-custom-local");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-thinking-level-row-low")).toBe(false);
  expect(app.texts()).toContain("No levels. Add one to start.");
}, 120000);

test("model editor: a channel draft keeps custom reasoning edits until the channel is saved", async () => {
  const app = await openModels({ ...viewport, storage: { "settings.language": "en" } });
  await startDraftFromEmptyState(app, "openai");
  await app.clear("id:channel-name-input");
  await app.type("id:channel-name-input", "Draft Reasoner");
  await app.type("id:connection-token-input", "sk-draft");
  await app.press("id:add-model-button");
  await app.waitFor("id:add-model-dialog");
  await app.type("id:add-model-key-input", "draft-reasoner");
  await app.press("id:confirm-add-model");
  await app.waitUntil(() => !app.shows("id:add-model-dialog"));

  await app.press("id:configure-model-draft-reasoner");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.press("id:edit-model-thinking-level-add");
  await app.waitFor("id:edit-model-thinking-level-row-new-0");
  await app.press("id:edit-model-thinking-level-select-new-0");
  await app.waitFor("role:option[high]");
  await app.press("role:option[high]");
  await app.type("id:edit-model-thinking-level-value-high", "high");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  await app.press("id:configure-model-draft-reasoner");
  await app.waitFor("id:edit-model-dialog");
  expect(app.value("id:edit-model-thinking-level-value-high")).toBe("high");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  await app.press("id:save-channel-button");
  await app.waitUntil(() => !app.shows("id:cancel-channel-button"));

  const models = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const saved = models.find((model) => model.modelKey === "draft-reasoner")!;
  expect(saved.thinkingLevelsCustomized).toBe(false);
  expect(saved.customThinkingLevelMap).toEqual({ high: "high" });

  const restarted = await openModels({ ...viewport, storage: app.storage() });
  await restarted.press("text:Draft Reasoner");
  await restarted.waitFor("id:model-row-draft-reasoner");
  await restarted.press("id:configure-model-draft-reasoner");
  await restarted.waitFor("id:edit-model-dialog");
  expect(restarted.shows("id:edit-model-thinking-levels-table")).toBe(false);
  await restarted.press("id:edit-model-thinking-levels-switch");
  expect(restarted.value("id:edit-model-thinking-level-value-high")).toBe("high");
});

test("model editor: uncataloged manual model (reasoning=false) persists custom levels without mutating built-in snapshot", async () => {
  // Start from a genuinely uncataloged manual model (reasoning: false, thinkingLevels: []).
  const app = await openModels({ ...viewport, storage: seededStorage() });
  await app.press("id:channel-item-ch-openai");
  await app.waitFor("id:configure-model-custom-local");

  await app.press("id:configure-model-custom-local");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-levels-table");
  expect(app.texts()).toContain("No levels. Add one to start.");

  await app.press("id:edit-model-thinking-level-add");
  await app.waitFor("id:edit-model-thinking-level-row-new-0");
  await app.press("id:edit-model-thinking-level-select-new-0");
  await app.waitFor("role:option[medium]");
  await app.press("role:option[medium]");
  await app.type("id:edit-model-thinking-level-value-medium", "high");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const stored = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const saved = stored.find((model) => model.id === "m-manual")!;
  expect(saved.reasoning).toBe(false);
  expect(saved.thinkingLevels).toEqual([]);
  expect(saved.thinkingLevelMap).toBeNull();
  expect(saved.thinkingLevelsCustomized).toBe(true);
  expect(saved.customThinkingLevelMap).toEqual({ medium: "high" });

  // Reopen, verify table shows Medium -> high, then toggle customization OFF.
  const reopened = await openModels({ ...viewport, storage: app.storage() });
  await reopened.press("id:channel-item-ch-openai");
  await reopened.waitFor("id:configure-model-custom-local");
  await reopened.press("id:configure-model-custom-local");
  await reopened.waitFor("id:edit-model-dialog");
  expect(reopened.shows("id:edit-model-thinking-levels-table")).toBe(true);
  expect(reopened.value("id:edit-model-thinking-level-value-medium")).toBe("high");

  await reopened.press("id:edit-model-thinking-levels-switch");
  expect(reopened.shows("id:edit-model-thinking-levels-table")).toBe(false);
  await reopened.press("id:confirm-edit-model");
  await reopened.waitUntil(() => !reopened.shows("id:edit-model-dialog"));

  const disabledStored = JSON.parse(reopened.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const disabledModel = disabledStored.find((model) => model.id === "m-manual")!;
  expect(disabledModel.reasoning).toBe(false);
  expect(disabledModel.thinkingLevelsCustomized).toBe(false);
  expect(disabledModel.customThinkingLevelMap).toEqual({ medium: "high" });

  // Reopen and toggle customization back ON; Medium -> high is restored.
  await reopened.press("id:configure-model-custom-local");
  await reopened.waitFor("id:edit-model-dialog");
  expect(reopened.shows("id:edit-model-thinking-levels-table")).toBe(false);
  await reopened.press("id:edit-model-thinking-levels-switch");
  await reopened.waitFor("id:edit-model-thinking-levels-table");
  expect(reopened.value("id:edit-model-thinking-level-value-medium")).toBe("high");
});

test("model editor: validates thinking level values per protocol, focuses invalid row, and respects unsaved protocol override", async () => {
  const channels: ProviderChannel[] = [
    {
      ...sampleChannels()[0]!,
      id: "ch-resp",
      displayName: "OpenAI Responses",
      defaultApi: "openai-responses",
    },
    {
      ...sampleChannels()[1]!,
      id: "ch-claude",
      enabled: true,
    },
    {
      id: "ch-gem",
      presetId: "gemini",
      displayName: "Gemini",
      defaultApi: "gemini-interactions",
      baseUrl: null,
      hasCredential: true,
      enabled: true,
      sortOrder: 2,
      revision: 1,
      insecureHttpConfirmedAt: null,
      modelsLastSyncedAt: null,
      modelsLastSyncError: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "ch-gw",
      presetId: "custom",
      displayName: "Custom Gateway",
      defaultApi: "openai-completions",
      baseUrl: "https://gateway.example.test/v1",
      hasCredential: true,
      enabled: true,
      sortOrder: 3,
      revision: 1,
      insecureHttpConfirmedAt: null,
      modelsLastSyncedAt: null,
      modelsLastSyncError: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const models: ProviderModel[] = [
    {
      ...sampleModels()[0]!,
      id: "m-resp",
      providerId: "ch-resp",
      modelKey: "gpt-5.2",
      displayName: "GPT-5.2",
      displayNameOverride: null,
      reasoning: true,
      thinkingLevels: ["low", "medium", "high"],
      thinkingLevelMap: { low: "low", medium: "medium", high: "high" },
    },
    {
      ...sampleModels()[0]!,
      id: "m-haiku",
      providerId: "ch-claude",
      modelKey: "claude-haiku-4-5",
      displayName: "Claude Haiku 4.5",
      displayNameOverride: null,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: {},
    },
    {
      ...sampleModels()[0]!,
      id: "m-gem",
      providerId: "ch-gem",
      modelKey: "gemini-2.5-flash",
      displayName: "Gemini 2.5 Flash",
      displayNameOverride: null,
      reasoning: true,
      thinkingLevels: ["off", "medium"],
      thinkingLevelMap: { medium: "medium" },
    },
    {
      ...sampleModels()[2]!,
      id: "m-gw",
      providerId: "ch-gw",
      modelKey: "vendor-reasoner",
      displayNameOverride: "Vendor Reasoner",
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
  ];
  const storage = {
    ...seededStorage(channels, models),
    "models.v2.credentials.ch-gem": "AIza-gem",
    "models.v2.credentials.ch-gw": "sk-gw",
  };
  const app = await openModels({ ...viewport, storage });
  await app.press("id:channel-item-ch-resp");
  await app.waitFor("id:configure-model-gpt-5.2");

  // 1. Fixed enum model (OpenAI Responses gpt-5.2): rejects syntactically valid "bogus", preserves draft, focuses row, then accepts "high".
  await app.press("id:configure-model-gpt-5.2");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-level-value-medium");
  await app.clear("id:edit-model-thinking-level-value-medium");
  await app.type("id:edit-model-thinking-level-value-medium", "bogus");
  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-medium")).toBe(true);
  expect(app.value("id:edit-model-thinking-level-value-medium")).toBe("bogus");

  await app.clear("id:edit-model-thinking-level-value-medium");
  await app.type("id:edit-model-thinking-level-value-medium", "high");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // 2. Budget & fixed-toggle model (Anthropic claude-haiku-4-5): rejects non-numeric budget "high" and unsupported off "bogus".
  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  await app.press("id:channel-item-ch-claude");
  await app.waitFor("id:configure-model-claude-haiku-4-5");
  await app.press("id:configure-model-claude-haiku-4-5");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-level-value-medium");
  await app.type("id:edit-model-thinking-level-value-medium", "high");
  await app.type("id:edit-model-thinking-level-value-off", "bogus");
  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-medium")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-off")).toBe(true);
  expect(app.value("id:edit-model-thinking-level-value-medium")).toBe("high");
  expect(app.value("id:edit-model-thinking-level-value-off")).toBe("bogus");

  await app.clear("id:edit-model-thinking-level-value-medium");
  await app.type("id:edit-model-thinking-level-value-medium", "4096");
  await app.clear("id:edit-model-thinking-level-value-off");
  await app.type("id:edit-model-thinking-level-value-off", "disabled");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // 3. Unsaved API switch inside EditModelDialog: numeric budget "4096" fails on Gemini Interactions, passes after switching API Type to Google GenerateContent.
  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  await app.press("id:channel-item-ch-gem");
  await app.waitFor("id:configure-model-gemini-2.5-flash");
  await app.press("id:configure-model-gemini-2.5-flash");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-level-value-medium");
  expect(app.shows("id:edit-model-thinking-level-value-off")).toBe(false);
  await app.clear("id:edit-model-thinking-level-value-medium");
  await app.type("id:edit-model-thinking-level-value-medium", "4096");
  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-medium")).toBe(true);

  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[Google GenerateContent]");
  await app.press("role:option[Google GenerateContent]");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // 4. Custom OpenAI-compatible gateway keeps open string values (does not enforce one vendor's enum).
  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  await app.press("id:channel-item-ch-gw");
  await app.waitFor("id:configure-model-vendor-reasoner");
  await app.press("id:configure-model-vendor-reasoner");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.press("id:edit-model-thinking-level-add");
  await app.waitFor("id:edit-model-thinking-level-row-new-0");
  await app.press("id:edit-model-thinking-level-select-new-0");
  await app.waitFor("role:option[medium]");
  await app.press("role:option[medium]");
  await app.type("id:edit-model-thinking-level-value-medium", "vendor_fast");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  const saved = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(saved.find((m) => m.id === "m-resp")!.customThinkingLevelMap?.medium).toBe("high");
  expect(saved.find((m) => m.id === "m-haiku")!.customThinkingLevelMap).toEqual({
    off: "disabled",
    medium: "4096",
  });
  expect(saved.find((m) => m.id === "m-gem")!.apiOverride).toBe("google-generative-ai");
  expect(saved.find((m) => m.id === "m-gem")!.customThinkingLevelMap).toEqual({ medium: "4096" });
  expect(saved.find((m) => m.id === "m-gw")!.customThinkingLevelMap).toEqual({
    medium: "vendor_fast",
  });
}, 120000);

test("model editor: an unsaved DeepSeek Messages override previews the saved flash levels", async () => {
  const channel: ProviderChannel = {
    ...sampleChannels()[0]!,
    id: "ch-ds-preview",
    presetId: "deepseek",
    displayName: "DeepSeek Preview",
    defaultApi: "openai-completions",
    baseUrl: null,
  };
  const model: ProviderModel = {
    ...sampleModels()[0]!,
    id: "m-ds-preview",
    providerId: channel.id,
    modelKey: "deepseek-flash",
    displayName: "DeepSeek Flash",
    displayNameOverride: null,
    apiOverride: null,
    reasoning: true,
    thinkingLevels: ["off", "low", "high", "max"],
    thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
  };
  const storage = seededStorage([channel], [model]);
  storage[credentialStorageKey(channel.id)] = "sk-ds";
  const app = await openModels({ ...viewport, storage });
  await app.press("id:channel-item-ch-ds-preview");
  await app.waitFor("id:configure-model-deepseek-flash");

  await app.press("id:configure-model-deepseek-flash");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[Anthropic Messages]");
  await app.press("role:option[Anthropic Messages]");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-levels-table");

  // The unsaved Messages preview prefills the built-in snapshot instead of the budget fallback.
  expect(app.value("id:edit-model-thinking-level-value-off")).toBe("");
  expect(app.value("id:edit-model-thinking-level-value-low")).toBe("low");
  expect(app.value("id:edit-model-thinking-level-value-high")).toBe("high");
  expect(app.value("id:edit-model-thinking-level-value-max")).toBe("max");

  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));
  const saved = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  const savedModel = saved.find((entry) => entry.id === "m-ds-preview")!;
  expect(savedModel.apiOverride).toBe("anthropic-messages");
  expect(savedModel.customThinkingLevelMap).toEqual({
    off: "",
    low: "low",
    high: "high",
    max: "max",
  });

  // Switching the unsaved API back keeps the custom values.
  await app.press("id:configure-model-deepseek-flash");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  await app.press("role:option[OpenAI Chat Completions]");
  expect(app.value("id:edit-model-thinking-level-value-low")).toBe("low");
  expect(app.value("id:edit-model-thinking-level-value-high")).toBe("high");
  expect(app.value("id:edit-model-thinking-level-value-max")).toBe("max");
  await app.press("id:edit-model-dialog >> role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));
});

test("model editor: extended rows cannot save an empty native mapping", async () => {
  const channel: ProviderChannel = {
    ...sampleChannels()[0]!,
    id: "ch-extended",
    presetId: "custom",
    displayName: "Extended Gateway",
    defaultApi: "openai-completions",
    baseUrl: "https://vendor.example.test/v1",
  };
  const seed = (customThinkingLevelMap: ProviderModel["customThinkingLevelMap"]) => {
    const model: ProviderModel = {
      ...sampleModels()[2]!,
      id: "m-extended",
      providerId: channel.id,
      modelKey: "extended-reasoner",
      displayNameOverride: "Extended Reasoner",
      reasoning: true,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap,
      enabled: true,
    };
    return seededStorage([channel], [model]);
  };
  const readModel = (app: Awaited<ReturnType<typeof openModels>>) =>
    (JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[]).find(
      (entry) => entry.id === "m-extended",
    )!;

  // A restored native empty low row becomes xhigh: the old native flag must not survive.
  const switched = await openModels({ ...viewport, storage: seed({ low: "" }) });
  await switched.press("id:channel-item-ch-extended");
  await switched.waitFor("id:configure-model-extended-reasoner");
  await switched.press("id:configure-model-extended-reasoner");
  await switched.waitFor("id:edit-model-dialog");
  await switched.waitFor("id:edit-model-thinking-level-row-low");
  await switched.press("id:edit-model-thinking-level-select-low");
  await switched.waitFor("role:option[xhigh]");
  await switched.press("role:option[xhigh]");
  await switched.press("id:confirm-edit-model");
  expect(switched.shows("id:edit-model-dialog")).toBe(true);
  expect(switched.shows("id:edit-model-thinking-level-error-xhigh")).toBe(true);
  expect(readModel(switched).customThinkingLevelMap).toEqual({ low: "" });

  await switched.type("id:edit-model-thinking-level-value-xhigh", "xhigh");
  await switched.press("id:confirm-edit-model");
  await switched.waitUntil(() => !switched.shows("id:edit-model-dialog"));
  expect(readModel(switched).customThinkingLevelMap).toEqual({ xhigh: "xhigh" });

  // A historical empty max row stays visible for repair but cannot save as native.
  const repaired = await openModels({ ...viewport, storage: seed({ max: "" }) });
  await repaired.press("id:channel-item-ch-extended");
  await repaired.waitFor("id:configure-model-extended-reasoner");
  await repaired.press("id:configure-model-extended-reasoner");
  await repaired.waitFor("id:edit-model-dialog");
  await repaired.waitFor("id:edit-model-thinking-level-row-max");
  expect(repaired.value("id:edit-model-thinking-level-value-max")).toBe("");
  await repaired.press("id:confirm-edit-model");
  expect(repaired.shows("id:edit-model-dialog")).toBe(true);
  expect(repaired.shows("id:edit-model-thinking-level-error-max")).toBe(true);
  expect(readModel(repaired).customThinkingLevelMap).toEqual({ max: "" });

  await repaired.type("id:edit-model-thinking-level-value-max", "max");
  await repaired.press("id:confirm-edit-model");
  await repaired.waitUntil(() => !repaired.shows("id:edit-model-dialog"));
  expect(readModel(repaired).customThinkingLevelMap).toEqual({ max: "max" });
});

test("model editor: official OpenAI Chat checks model constraints across unsaved switch, gpt-5 off repair, and gpt-4o", async () => {
  const channels: ProviderChannel[] = [
    {
      ...sampleChannels()[0]!,
      id: "ch-openai-resp",
      presetId: "openai",
      displayName: "OpenAI Official",
      defaultApi: "openai-responses",
      baseUrl: null,
    },
    {
      ...sampleChannels()[0]!,
      id: "ch-openai-chat",
      presetId: "openai",
      displayName: "OpenAI Official Chat",
      defaultApi: "openai-completions",
      baseUrl: null,
      sortOrder: 1,
    },
    {
      ...sampleChannels()[0]!,
      id: "ch-openai-chat-custom",
      presetId: "openai",
      displayName: "OpenAI Chat Custom",
      defaultApi: "openai-completions",
      baseUrl: null,
      sortOrder: 2,
    },
  ];
  const models: ProviderModel[] = [
    {
      ...sampleModels()[0]!,
      id: "m-52",
      providerId: "ch-openai-resp",
      modelKey: "gpt-5.2",
      displayName: "GPT-5.2",
      displayNameOverride: null,
      reasoning: true,
      thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
      thinkingLevelMap: { off: "none", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
    },
    {
      ...sampleModels()[0]!,
      id: "m-5",
      providerId: "ch-openai-resp",
      modelKey: "gpt-5",
      displayName: "GPT-5",
      displayNameOverride: null,
      reasoning: true,
      thinkingLevels: ["minimal", "low", "medium", "high"],
      thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high" },
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: { off: "none", high: "high" },
    },
    {
      ...sampleModels()[0]!,
      id: "m-4o-chat",
      providerId: "ch-openai-chat",
      modelKey: "gpt-4o",
      displayName: "GPT-4o",
      displayNameOverride: null,
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
    },
    {
      ...sampleModels()[0]!,
      id: "m-4o-custom",
      providerId: "ch-openai-chat-custom",
      modelKey: "gpt-4o",
      displayName: "GPT-4o",
      displayNameOverride: "GPT-4o Custom",
      reasoning: false,
      thinkingLevels: [],
      thinkingLevelMap: null,
      thinkingLevelsCustomized: true,
      customThinkingLevelMap: { off: "none" },
    },
  ];
  const storage = seededStorage(channels, models);
  storage[credentialStorageKey("ch-openai-resp")] = "sk-openai";
  storage[credentialStorageKey("ch-openai-chat")] = "sk-openai";
  storage[credentialStorageKey("ch-openai-chat-custom")] = "sk-openai";
  const app = await openModels({ ...viewport, storage });
  await app.press("id:channel-item-ch-openai-resp");
  await app.waitFor("id:configure-model-gpt-5.2");

  // 1. Switch gpt-5.2 unsaved API to Chat: high -> max blocks save with row error; high -> xhigh saves & reloads.
  await app.press("id:configure-model-gpt-5.2");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  await app.press("role:option[OpenAI Chat Completions]");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-level-value-high");
  await app.clear("id:edit-model-thinking-level-value-high");
  await app.type("id:edit-model-thinking-level-value-high", "max");
  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-high")).toBe(true);

  await app.clear("id:edit-model-thinking-level-value-high");
  await app.type("id:edit-model-thinking-level-value-high", "xhigh");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // 2. Switch gpt-5 unsaved API to Chat: existing invalid off row stays visible (not deleted), blocks save, and can be repaired.
  await app.press("id:configure-model-gpt-5");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  await app.press("role:option[OpenAI Chat Completions]");
  expect(app.shows("id:edit-model-thinking-level-row-off")).toBe(true);
  expect(app.value("id:edit-model-thinking-level-value-off")).toBe("none");
  expect(app.shows("id:edit-model-thinking-level-row-off >> text:off")).toBe(true);

  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-off")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-row-off")).toBe(true);

  await app.press("id:edit-model-thinking-level-select-off");
  await app.waitFor("role:option[low]");
  expect(app.shows("role:option[off]")).toBe(false);
  await app.press("role:option[low]");
  await app.clear("id:edit-model-thinking-level-value-low");
  await app.type("id:edit-model-thinking-level-value-low", "low");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // 3. Official OpenAI Chat gpt-4o cannot offer levels or obtain off via custom table.
  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  await app.press("id:channel-item-ch-openai-chat");
  await app.waitFor("id:configure-model-gpt-4o");
  await app.press("id:configure-model-gpt-4o");
  await app.waitFor("id:edit-model-dialog");
  await app.press("id:edit-model-thinking-levels-switch");
  await app.waitFor("id:edit-model-thinking-levels-table");
  expect(app.enabled("id:edit-model-thinking-level-add")).toBe(false);
  await app.press("id:edit-model-dialog >> role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  await app.press("id:models-breadcrumb-root");
  await app.waitFor("id:channels-list");
  await app.press("id:channel-item-ch-openai-chat-custom");
  await app.waitFor("id:configure-model-gpt-4o");
  await app.press("id:configure-model-gpt-4o");
  await app.waitFor("id:edit-model-dialog");
  await app.waitFor("id:edit-model-thinking-level-row-off");
  await app.press("id:confirm-edit-model");
  expect(app.shows("id:edit-model-dialog")).toBe(true);
  expect(app.shows("id:edit-model-thinking-level-error-off")).toBe(true);
  await app.press("id:edit-model-dialog >> role:button[Cancel]");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  // Reload confirms gpt-5.2 and repaired gpt-5 persisted with Chat constraints.
  const reopened = await openModels({ ...viewport, storage: app.storage() });
  await reopened.press("id:channel-item-ch-openai-resp");
  await reopened.waitFor("id:configure-model-gpt-5.2");
  await reopened.press("id:configure-model-gpt-5.2");
  await reopened.waitFor("id:edit-model-dialog");
  expect(reopened.value("id:edit-model-thinking-level-value-high")).toBe("xhigh");
  await reopened.press("id:edit-model-dialog >> role:button[Cancel]");
  await reopened.waitUntil(() => !reopened.shows("id:edit-model-dialog"));

  const stored = JSON.parse(reopened.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(stored.find((m) => m.id === "m-52")!.apiOverride).toBe("openai-completions");
  expect(stored.find((m) => m.id === "m-52")!.customThinkingLevelMap?.high).toBe("xhigh");
  expect(stored.find((m) => m.id === "m-5")!.customThinkingLevelMap).toEqual({
    low: "low",
    high: "high",
  });
}, 120000);

test("models: configuring a legacy stored model without thinking fields opens without crashing", async () => {
  const legacyDeepSeekChannel: ProviderChannel = {
    id: "ch-deepseek-legacy",
    presetId: "deepseek",
    displayName: "DeepSeek Legacy",
    defaultApi: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    hasCredential: true,
    enabled: true,
    sortOrder: 0,
    revision: 1,
    insecureHttpConfirmedAt: null,
    modelsLastSyncedAt: null,
    modelsLastSyncError: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  // Stored records from earlier app versions may omit thinking fields completely.
  const legacyModelRecord = {
    id: "m-ds-flash-legacy",
    providerId: legacyDeepSeekChannel.id,
    modelKey: "deepseek-flash",
    origin: "remote",
    syncStatus: "active",
    enabled: true,
    displayName: "deepseek-flash",
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  const app = await openModels({
    ...viewport,
    storage: {
      [PROVIDERS_STORAGE_KEY]: JSON.stringify([legacyDeepSeekChannel]),
      [MODELS_STORAGE_KEY]: JSON.stringify([legacyModelRecord]),
      [credentialStorageKey(legacyDeepSeekChannel.id)]: "sk-deepseek-legacy",
    },
  });

  await app.press("id:channel-item-ch-deepseek-legacy");
  await app.waitFor("id:configure-model-deepseek-flash");
  await app.press("id:configure-model-deepseek-flash");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-thinking-levels-switch")).toBe(true);
  expect(app.shows("id:edit-model-thinking-levels-table")).toBe(false);

  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  await app.press("id:configure-model-deepseek-flash");
  await app.waitFor("id:edit-model-dialog");
  expect(app.shows("id:edit-model-thinking-levels-table")).toBe(false);
});

test("models: builtin discovery gets bundled chat models with zero HTTP in draft and saved editors", async () => {
  const app = await open("./__tests__/builtin-app.tsx", {
    ...viewport,
    storage: { "settings.language": "en" },
    network: {},
  });
  await app.press("id:nav-integrations");
  await app.waitFor("id:models-section");

  await startDraftFromEmptyState(app, "example:builtin");

  expect(app.shows("id:test-connection-button")).toBe(false);
  expect(app.shows("id:builtin-catalog-note")).toBe(false);
  expect(app.texts()).toContain("Get models");
  expect(app.texts().some((text) => text.includes("bundled model catalog"))).toBe(false);

  await app.type("id:connection-token-input", "sk-builtin-dummy");
  await app.press("id:get-models-button");
  await app.waitFor("id:model-row-builtin-chat");

  expect(app.shows("id:model-row-builtin-claude")).toBe(true);
  expect(app.shows("id:model-row-builtin-classifier")).toBe(false);
  expect(app.shows("id:model-row-builtin-image")).toBe(false);
  expect(app.shows("id:connection-status")).toBe(false);
  expect(app.texts().some((text) => text.includes("Synced 2 models"))).toBe(true);
  expect(app.requests()).toEqual([]);

  await app.press("id:save-channel-button");
  await app.waitUntil(() => !app.shows("id:cancel-channel-button"));

  expect(app.shows("id:test-connection-button")).toBe(false);
  expect(app.shows("id:builtin-catalog-note")).toBe(false);
  expect(app.texts()).toContain("Get models");

  await app.press("id:get-models-button");
  await app.waitUntil(() => app.texts().some((text) => text.includes("Synced 2 models")));
  expect(app.shows("id:connection-status")).toBe(false);
  expect(app.requests()).toEqual([]);
});

test("models: remote discovery failure preserves prior models and records sync error without builtin fallback", async () => {
  const channel: ProviderChannel = {
    id: "ch-remote-fail",
    presetId: "openai",
    displayName: "OpenAI Remote Fail",
    defaultApi: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    hasCredential: true,
    enabled: true,
    sortOrder: 0,
    revision: 1,
    insecureHttpConfirmedAt: null,
    modelsLastSyncedAt: null,
    modelsLastSyncError: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const existingModel: ProviderModel = {
    id: "m-existing-openai",
    providerId: channel.id,
    modelKey: "gpt-4o",
    origin: "remote",
    syncStatus: "active",
    enabled: true,
    displayName: "GPT-4o",
    displayNameOverride: null,
    apiOverride: null,
    capabilities: { text: true, image: true, pdf: false, video: false },
    contextLimit: 128_000,
    maxTokens: 16_384,
    reasoning: false,
    thinkingLevels: [],
    thinkingLevelMap: null,
    thinkingLevelsCustomized: false,
    customThinkingLevelMap: null,
    lastSeenAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  const app = await openModels({
    ...viewport,
    storage: {
      "settings.language": "en",
      [PROVIDERS_STORAGE_KEY]: JSON.stringify([channel]),
      [MODELS_STORAGE_KEY]: JSON.stringify([existingModel]),
      [credentialStorageKey(channel.id)]: "sk-openai-fail",
    },
    network: {
      "GET https://models.dev/models.json": { status: 404, body: {} },
      "GET https://api.openai.com/v1/models": { status: 500, body: { error: "down" } },
    },
  });

  await app.press("id:channel-item-ch-remote-fail");
  await app.waitFor("id:model-row-gpt-4o");
  expect(app.shows("id:test-connection-button")).toBe(true);
  expect(app.texts()).toContain("Get models");

  await app.press("id:get-models-button");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("Sync error:")));

  expect(app.shows("id:model-row-gpt-4o")).toBe(true);
  expect(app.shows("id:model-row-gpt-4.1")).toBe(false);
  const storedModels = JSON.parse(app.storage()[MODELS_STORAGE_KEY]!) as ProviderModel[];
  expect(storedModels.map((m) => m.modelKey)).toEqual(["gpt-4o"]);
});

test("models: OpenCode Go gets built-in models with native APIs at zero HTTP and preserves user edits across reload", async () => {
  const app = await openModels({
    ...viewport,
    storage: { "settings.language": "en" },
    network: {},
  });

  await startDraftFromEmptyState(app, "opencode-go");

  expect(app.value("id:channel-name-input")).toBe("OpenCode Go");
  expect(app.value("id:connection-url-input")).toBe("https://opencode.ai/inference/go");
  expect(app.shows("id:test-connection-button")).toBe(false);
  expect(app.shows("id:builtin-catalog-note")).toBe(false);
  expect(app.texts()).toContain("Get models");

  // Only the four supported APIs are selectable in the channel dropdown.
  await app.press("id:connection-adapter-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  expect(app.shows("role:option[OpenAI Responses]")).toBe(true);
  expect(app.shows("role:option[Anthropic Messages]")).toBe(true);
  expect(app.shows("role:option[Google GenerateContent]")).toBe(true);
  expect(app.shows("role:option[Gemini Interactions]")).toBe(false);
  expect(app.shows("role:option[bedrock-converse-stream]")).toBe(false);
  await app.press("role:option[OpenAI Chat Completions]");

  await app.type("id:connection-token-input", "sk-go-dummy");
  await app.press("id:get-models-button");
  await app.waitFor("id:model-row-deepseek-v4.1-flash");

  expect(app.requests()).toEqual([]);
  expect(app.shows("id:connection-status")).toBe(false);
  expect(app.texts().some((text) => text.includes("Synced") && text.includes("added)"))).toBe(true);

  expect(app.shows("id:model-row-grok-4.7")).toBe(true);
  expect(app.shows("id:model-row-minimax-m3")).toBe(true);
  expect(app.shows("id:model-row-gemini-4-argon")).toBe(true);
  // Classifier / image entries stay excluded.
  expect(app.shows("id:model-row-gemini-decision-1")).toBe(false);

  expect(app.shows("id:model-row-deepseek-v4.1-flash >> text:OpenAI Chat Completions")).toBe(true);
  expect(app.shows("id:model-row-grok-4.7 >> text:OpenAI Responses")).toBe(true);
  expect(app.shows("id:model-row-minimax-m3 >> text:Anthropic Messages")).toBe(true);
  expect(app.shows("id:model-row-gemini-4-argon >> text:Google GenerateContent")).toBe(true);

  // User edits one model's API override and name; getting models again must preserve both.
  await app.press("id:configure-model-minimax-m3");
  await app.waitFor("id:edit-model-dialog");
  await app.clear("id:edit-model-name-input");
  await app.type("id:edit-model-name-input", "MiniMax Custom");
  await app.press("id:edit-model-api-select");
  await app.waitFor("role:option[OpenAI Chat Completions]");
  await app.press("role:option[OpenAI Chat Completions]");
  await app.press("id:confirm-edit-model");
  await app.waitUntil(() => !app.shows("id:edit-model-dialog"));

  expect(app.shows("id:model-row-minimax-m3 >> text:MiniMax Custom")).toBe(true);
  expect(app.shows("id:model-row-minimax-m3 >> text:OpenAI Chat Completions")).toBe(true);

  await app.press("id:get-models-button");
  await app.waitUntil(() =>
    app.texts().some((text) => text.includes("Synced") && text.includes("added)")),
  );
  expect(app.shows("id:model-row-minimax-m3 >> text:MiniMax Custom")).toBe(true);
  expect(app.shows("id:model-row-minimax-m3 >> text:OpenAI Chat Completions")).toBe(true);
  expect(app.requests()).toEqual([]);

  await app.press("id:save-channel-button");
  await app.waitUntil(() => !app.shows("id:cancel-channel-button"));

  const reopened = await openModels({
    ...viewport,
    storage: app.storage(),
    network: {},
  });
  await reopened.press("text:OpenCode Go");
  await reopened.waitFor("id:model-row-minimax-m3");
  expect(reopened.shows("id:model-row-minimax-m3 >> text:MiniMax Custom")).toBe(true);
  expect(reopened.shows("id:model-row-minimax-m3 >> text:OpenAI Chat Completions")).toBe(true);
  expect(reopened.shows("id:model-row-grok-4.7 >> text:OpenAI Responses")).toBe(true);
  expect(reopened.shows("id:model-row-gemini-4-argon >> text:Google GenerateContent")).toBe(true);
  expect(reopened.requests()).toEqual([]);
});

test("models: OpenCode Go renders cleanly in zh-CN light and dark themes at minimum viewport", async () => {
  for (const colorScheme of ["light", "dark"] as const) {
    const app = await openModels({
      ...viewport,
      width: 720,
      height: 520,
      colorScheme,
      reducedMotion: true,
      storage: { "settings.language": "zh-CN" },
      network: {},
    });

    await startDraftFromEmptyState(app, "opencode-go");
    await app.waitFor("id:provider-editor");
    expect(app.shows("id:test-connection-button")).toBe(false);
    expect(app.shows("id:builtin-catalog-note")).toBe(false);
    expect(app.texts()).toContain("获取模型");
    await app.press("id:get-models-button");
    await app.waitFor("id:model-row-minimax-m3");
    await app.waitUntil(() => app.texts().some((text) => text.includes("已同步")));
    expect(app.requests()).toEqual([]);
  }
});
