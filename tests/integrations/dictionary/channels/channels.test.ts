import { beforeEach, expect, test } from "nsh/test";
import type {
  ChannelDescribeHost,
  HostModels,
  HostServices,
} from "../../../../src/framework/integrations";
import type { ModelFacts } from "../../../../src/modules/ai/contracts/model";
import { ProviderProtocolError } from "../../../../src/modules/ai/contracts/errors";
import { createLogger } from "../../../../src/services/log";
import { setLocale } from "nsh/i18n";
import {
  DictionaryChannelError,
  type DictionaryLookupInput,
} from "../../../../src/integrations/dictionary/types";
import {
  aiDictionaryChannel,
  type AiDictionaryConfig,
} from "../../../../src/integrations/dictionary/channels/ai";

beforeEach(() => {
  setLocale("en");
});

const SAMPLE_CONNECTION = {
  providerTypeId: "openai" as const,
  api: "openai-responses" as const,
  baseUrl: "https://api.example.com/v1",
  credential: "sk-test",
};

function makeBinding(config: Partial<AiDictionaryConfig>, enabled = true) {
  const filled: AiDictionaryConfig = {
    modelIds: config.modelIds ?? [],
    ...(config.thinkingLevelsByModelId !== undefined
      ? { thinkingLevelsByModelId: config.thinkingLevelsByModelId }
      : {}),
  };
  return {
    enabled,
    configured: (filled.modelIds[0] ?? "").trim().length > 0,
    credentialRef: null,
    config: filled,
  };
}

function makeDescribeHost(): ChannelDescribeHost {
  return {
    resolveModelBinding: (modelId) =>
      modelId === "m-ready"
        ? { ok: true, label: "OpenAI / GPT-4o Mini" }
        : { ok: false, reason: "Model missing" },
  };
}

function makeHost(overrides: Partial<HostModels> = {}): HostServices {
  const models: HostModels = {
    resolveSaved: async (modelId) =>
      modelId === "m-ready"
        ? {
            ok: true,
            modelId,
            connection: SAMPLE_CONNECTION,
            modelKey: "gpt-4o-mini",
          }
        : { ok: false, reason: "no_models" },
    generateText: async () =>
      JSON.stringify({
        found: true,
        term: "ephemeral",
        phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
        senses: [
          {
            partOfSpeech: "adj.",
            glosses: ["短暂的"],
            example: "Fame is ephemeral.",
            exampleTranslation: "名声是短暂的。",
          },
        ],
        forms: [],
        synonyms: [],
        contextSenseSummary: "此处意为短暂的。",
        contextNote: "常指持续时间很短。",
      }),
    generateTextFromImage: async () => "",
    ...overrides,
  };

  return {
    credential: null,
    models,
    log: createLogger("test/dictionary-channel"),
  };
}

const SAMPLE_INPUT: DictionaryLookupInput = {
  term: "ephemeral",
  contextSentence: "Fame is ephemeral.",
  sourceLanguage: "en",
  explanationLanguage: "zh",
};

test("dictionary channel: config parse and defaults keep an ordered model chain", () => {
  expect(aiDictionaryChannel.config.defaults()).toEqual({ modelIds: [] });
  expect(aiDictionaryChannel.config.parse({ modelIds: ["m-ready", "m-backup"] })).toEqual({
    modelIds: ["m-ready", "m-backup"],
  });
  expect(aiDictionaryChannel.config.parse({ modelIds: [] })).toEqual({ modelIds: [] });
  expect(aiDictionaryChannel.config.parse(null)).toBeNull();
  expect(aiDictionaryChannel.config.parse({ modelId: "m-ready" })).toBeNull();
  expect(aiDictionaryChannel.config.parse({ modelIds: ["m-ready", 123] })).toBeNull();
});

test("dictionary channel: describe and readiness reflect saved model state", async () => {
  const describeHost = makeDescribeHost();
  const host = makeHost();

  expect(aiDictionaryChannel.describe(makeBinding({ modelIds: [] }), describeHost)).toBe(
    "Not configured",
  );
  expect(aiDictionaryChannel.describe(makeBinding({ modelIds: ["m-ready"] }), describeHost)).toBe(
    "OpenAI / GPT-4o Mini",
  );
  expect(aiDictionaryChannel.describe(makeBinding({ modelIds: ["m-gone"] }), describeHost)).toBe(
    "Unavailable model",
  );

  expect(await aiDictionaryChannel.readiness(makeBinding({ modelIds: [] }), host)).toEqual({
    ready: false,
    reason: "failed",
  });
  expect(await aiDictionaryChannel.readiness(makeBinding({ modelIds: ["m-gone"] }), host)).toEqual({
    ready: false,
    reason: "no_eligible_model",
  });
  expect(await aiDictionaryChannel.readiness(makeBinding({ modelIds: ["m-ready"] }), host)).toEqual(
    {
      ready: true,
    },
  );
  expect(
    await aiDictionaryChannel.readiness(makeBinding({ modelIds: ["m-gone", "m-ready"] }), host),
  ).toEqual({ ready: true });
  expect(
    await aiDictionaryChannel.readiness(makeBinding({ modelIds: ["m-gone", "m-gone-too"] }), host),
  ).toEqual({ ready: false, reason: "no_eligible_model" });
});

test("dictionary channel: requires every saved model to resolve before saving", () => {
  const resolveModelBinding = makeDescribeHost().resolveModelBinding!;
  const draft = (modelIds: string[]) => ({
    config: { modelIds },
    credentialDraft: {},
    savedBinding: makeBinding({ modelIds }),
    credentialReadable: false,
    resolveModelBinding,
  });

  expect(aiDictionaryChannel.saveAvailable!(draft(["m-ready"]))).toBe(true);
  expect(aiDictionaryChannel.saveAvailable!(draft(["m-ready", "m-gone"]))).toBe(false);
  expect(aiDictionaryChannel.saveAvailable!(draft(["m-ready", ""]))).toBe(false);
  expect(aiDictionaryChannel.saveAvailable!(draft([]))).toBe(false);
});

const VALID_ENTRY_TEXT = JSON.stringify({
  found: true,
  term: "ephemeral",
  phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
  senses: [
    {
      partOfSpeech: "adj.",
      glosses: ["短暂的"],
      example: "Fame is ephemeral.",
      exampleTranslation: "名声是短暂的。",
    },
  ],
  forms: [],
  synonyms: [],
  contextSenseSummary: "此处意为短暂的。",
  contextNote: "常指持续时间很短。",
});

const FALLBACK_CONNECTION = {
  providerTypeId: "deepseek" as const,
  api: "openai-completions" as const,
  baseUrl: "https://api.backup.example.com/v1",
  credential: "sk-backup",
};

function makeFallbackHost(run: (modelKey: string) => Promise<string>): {
  host: HostServices;
  calls: string[];
} {
  const calls: string[] = [];
  const host = makeHost({
    resolveSaved: async (modelId) => {
      if (modelId === "m-ready") {
        return { ok: true, modelId, connection: SAMPLE_CONNECTION, modelKey: "gpt-4o-mini" };
      }
      if (modelId === "m-backup") {
        return { ok: true, modelId, connection: FALLBACK_CONNECTION, modelKey: "deepseek-chat" };
      }
      return { ok: false, reason: "no_models" };
    },
    generateText: async (_connection, request) => {
      calls.push(request.modelId);
      return run(request.modelId);
    },
  });
  return { host, calls };
}

test("dictionary channel: runs the next model after a retryable failure", async () => {
  const { host, calls } = makeFallbackHost(async (modelKey) => {
    if (modelKey === "gpt-4o-mini") throw new ProviderProtocolError("rate_limited", "429", 429);
    return VALID_ENTRY_TEXT;
  });

  const result = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-ready", "m-backup"] }),
    SAMPLE_INPUT,
    host,
  );

  expect(calls).toEqual(["gpt-4o-mini", "deepseek-chat"]);
  expect(result.kind).toBe("entry");
});

test("dictionary channel: leaves later models unused when an earlier one succeeds", async () => {
  const { host, calls } = makeFallbackHost(async () => VALID_ENTRY_TEXT);

  const result = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-ready", "m-backup"] }),
    SAMPLE_INPUT,
    host,
  );

  expect(calls).toEqual(["gpt-4o-mini"]);
  expect(result.kind).toBe("entry");
});

test("dictionary channel: stops the chain on a failure another model would repeat", async () => {
  const auth = makeFallbackHost(async () => {
    throw new ProviderProtocolError("auth", "bad key", 401);
  });
  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready", "m-backup"] }),
      SAMPLE_INPUT,
      auth.host,
    ),
  ).rejects.toMatchObject({ failure: "auth" });
  expect(auth.calls).toEqual(["gpt-4o-mini"]);

  const invalid = makeFallbackHost(async () => "not json");
  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready", "m-backup"] }),
      SAMPLE_INPUT,
      invalid.host,
    ),
  ).rejects.toMatchObject({ failure: "invalid_response" });
  expect(invalid.calls).toEqual(["gpt-4o-mini"]);
});

test("dictionary channel: skips an unavailable model and runs the next one", async () => {
  const { host, calls } = makeFallbackHost(async () => VALID_ENTRY_TEXT);

  const result = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-gone", "m-backup"] }),
    SAMPLE_INPUT,
    host,
  );

  expect(calls).toEqual(["deepseek-chat"]);
  expect(result.kind).toBe("entry");
});

test("dictionary channel: reports unconfigured when no saved model resolves", async () => {
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelIds: ["m-gone"] }), SAMPLE_INPUT, makeHost()),
  ).rejects.toMatchObject({ failure: "unconfigured" });
});

test("dictionary channel: stops before the next model when the first is cancelled", async () => {
  const controller = new AbortController();
  const { host, calls } = makeFallbackHost(async (modelKey) => {
    controller.abort();
    if (modelKey === "gpt-4o-mini") {
      throw new ProviderProtocolError("invalid_request", "bad request", 400);
    }
    return VALID_ENTRY_TEXT;
  });

  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready", "m-backup"] }),
      { ...SAMPLE_INPUT, signal: controller.signal },
      host,
    ),
  ).rejects.toMatchObject({ failure: "cancelled" });
  expect(calls).toEqual(["gpt-4o-mini"]);
});

test("dictionary channel: AI sends a prompt-only request and parses the entry or not_found", async () => {
  const calls: Array<{
    modelId: string;
    system: string;
    user: string;
  }> = [];
  const host = makeHost({
    generateText: async (_conn, req) => {
      calls.push(req);
      return JSON.stringify({
        found: true,
        term: "ephemeral",
        phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
        senses: [
          {
            partOfSpeech: "adj.",
            glosses: ["短暂的"],
            example: "Fame is ephemeral.",
            exampleTranslation: "名声是短暂的。",
          },
        ],
        forms: [],
        synonyms: [],
        contextSenseSummary: "此处意为短暂的。",
        contextNote: "常指持续时间很短。",
      });
    },
  });

  const entryResult = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-ready"] }),
    SAMPLE_INPUT,
    host,
  );
  expect(calls.length).toBe(1);
  expect(calls[0]!.modelId).toBe("gpt-4o-mini");
  expect(calls[0]!.system).toContain("Respond with a single valid JSON object ONLY.");
  expect(calls[0]!.system).toContain('"phonetics": [{');
  expect(calls[0]!.user).toContain("Fame is ephemeral.");
  expect(entryResult.kind).toBe("entry");
  if (entryResult.kind === "entry") {
    expect(entryResult.entry.contextSenseSummary).toBe("此处意为短暂的。");
  }

  const notFoundHost = makeHost({
    generateText: async () =>
      JSON.stringify({
        found: false,
        term: "asdfqwer",
        phonetics: [],
        senses: [],
        forms: [],
        synonyms: [],
        contextSenseSummary: "",
        contextNote: "",
      }),
  });
  const notFound = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-ready"] }),
    { term: "asdfqwer", explanationLanguage: "en" },
    notFoundHost,
  );
  expect(notFound).toEqual({ kind: "not_found", term: "asdfqwer" });
});

test("dictionary channel: never retries a rejected request or invalid output", async () => {
  const singleCallFailures = [
    {
      label: "malformed output",
      run: async () => "not json",
      expectedFailure: "invalid_response",
    },
    {
      label: "empty sense list",
      run: async () => '{"found":true,"term":"ephemeral","senses":[]}',
      expectedFailure: "invalid_response",
    },
    {
      label: "refusal or truncation",
      run: async () => {
        throw new ProviderProtocolError("invalid_response", "truncated");
      },
      expectedFailure: "invalid_response",
    },
    {
      label: "unrelated 400",
      run: async () => {
        throw new ProviderProtocolError("invalid_request", "bad request", 400);
      },
      expectedFailure: "unsupported",
    },
  ];

  for (const item of singleCallFailures) {
    let calls = 0;
    const host = makeHost({
      generateText: async () => {
        calls += 1;
        return item.run();
      },
    });
    await expect(
      aiDictionaryChannel.execute(makeBinding({ modelIds: ["m-ready"] }), SAMPLE_INPUT, host),
    ).rejects.toMatchObject({ failure: item.expectedFailure });
    expect(calls).toBe(1);
  }

  const controller = new AbortController();
  let cancelCalls = 0;
  const abortAfterErrorHost = makeHost({
    generateText: async () => {
      cancelCalls += 1;
      controller.abort();
      throw new ProviderProtocolError("invalid_request", "bad request", 400);
    },
  });
  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready"] }),
      { ...SAMPLE_INPUT, signal: controller.signal },
      abortAfterErrorHost,
    ),
  ).rejects.toMatchObject({ failure: "cancelled" });
  expect(cancelCalls).toBe(1);
});

test("dictionary channel: maps malformed responses, protocol errors, and aborts to DictionaryChannelError", async () => {
  const badJsonHost = makeHost({ generateText: async () => "not json" });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelIds: ["m-ready"] }), SAMPLE_INPUT, badJsonHost),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  const authHost = makeHost({
    generateText: async () => {
      throw new ProviderProtocolError("auth", "bad key", 401);
    },
  });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelIds: ["m-ready"] }), SAMPLE_INPUT, authHost),
  ).rejects.toMatchObject({ failure: "auth" });

  const rateHost = makeHost({
    generateText: async () => {
      throw new ProviderProtocolError("rate_limited", "429", 429);
    },
  });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelIds: ["m-ready"] }), SAMPLE_INPUT, rateHost),
  ).rejects.toMatchObject({ failure: "rate_limit" });

  const controller = new AbortController();
  controller.abort();
  let called = false;
  const abortHost = makeHost({
    generateText: async () => {
      called = true;
      return "{}";
    },
  });
  let caught: unknown = null;
  try {
    await aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready"] }),
      { ...SAMPLE_INPUT, signal: controller.signal },
      abortHost,
    );
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof DictionaryChannelError).toBe(true);
  expect((caught as DictionaryChannelError).failure).toBe("cancelled");
  expect(called).toBe(false);
});

test("dictionary channel: logs specific invalid-response reasons at warn and raw output at debug", async () => {
  const warnCalls: unknown[][] = [];
  const debugCalls: unknown[][] = [];
  const spyHost = (overrides: Partial<HostModels>): HostServices => ({
    ...makeHost(overrides),
    log: {
      debug: (...args) => debugCalls.push(args),
      info: () => {},
      warn: (...args) => warnCalls.push(args),
      error: () => {},
    },
  });

  const malformedHost = spyHost({
    generateText: async () => '{"found":true,"term":"upgrade","senses":[]}',
  });

  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready"] }),
      SAMPLE_INPUT,
      malformedHost,
    ),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  // The channel logs the rejection detail, then the chain logs the failed request.
  const rejection = warnCalls.find((call) => call[0] === "Dictionary AI response rejected")!;
  expect(warnCalls).toHaveLength(2);
  expect(rejection[1]).toMatchObject({
    provider: "openai",
    protocol: "openai-responses",
    model: "gpt-4o-mini",
    reason: "empty_senses",
    rawLength: 43,
  });
  expect(JSON.stringify(rejection)).not.toContain('"senses":[]');
  expect(debugCalls).toHaveLength(1);
  expect(debugCalls[0]![1]).toMatchObject({
    model: "gpt-4o-mini",
    reason: "empty_senses",
    rawText: '{"found":true,"term":"upgrade","senses":[]}',
  });

  warnCalls.length = 0;
  debugCalls.length = 0;

  const truncatedProtocol = spyHost({
    generateText: async () => {
      throw new ProviderProtocolError(
        "invalid_response",
        "Provider stopped before the text was complete.",
      );
    },
  });

  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelIds: ["m-ready"] }),
      SAMPLE_INPUT,
      truncatedProtocol,
    ),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  expect(warnCalls).toHaveLength(1);
  expect(warnCalls[0]![1]).toMatchObject({
    provider: "openai",
    protocol: "openai-responses",
    model: "gpt-4o-mini",
    failure: "invalid_response",
    kind: "invalid_response",
    detail: "Provider stopped before the text was complete.",
  });
});

test("dictionary channel: forwards the resolved channel maxTokens on the prompt request", async () => {
  const seenRequests: Array<{ maxOutputTokens?: number | null }> = [];
  const host: HostServices = {
    ...makeHost({
      resolveSaved: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: "deepseek-flash",
        maxTokens: 393_216,
        connection: {
          providerTypeId: "deepseek",
          api: "anthropic-messages",
          baseUrl: "https://api.deepseek.com/anthropic",
          credential: "sk-ds",
        },
      }),
      generateText: async (_conn, req) => {
        seenRequests.push(req);
        return JSON.stringify({
          found: true,
          term: "ephemeral",
          phonetics: [],
          senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
        });
      },
    }),
  };

  const result = await aiDictionaryChannel.execute(
    makeBinding({ modelIds: ["m-ds"] }),
    SAMPLE_INPUT,
    host,
  );
  expect(result.kind).toBe("entry");
  expect(seenRequests).toHaveLength(1);
  expect(seenRequests[0]!.maxOutputTokens).toBe(393_216);
});

test("dictionary channel: parses, sanitizes, and forwards per-model thinking levels across fallback", async () => {
  expect(
    aiDictionaryChannel.config.parse({
      modelIds: ["m-ready", "m-backup"],
      thinkingLevelsByModelId: { "m-ready": "medium", "m-backup": "high", "m-gone": "low" },
    }),
  ).toEqual({
    modelIds: ["m-ready", "m-backup"],
    thinkingLevelsByModelId: { "m-ready": "medium", "m-backup": "high" },
  });
  expect(
    aiDictionaryChannel.config.parse({
      modelIds: ["m-ready"],
      thinkingLevelsByModelId: { "m-gone": "low" },
    }),
  ).toEqual({ modelIds: ["m-ready"] });
  expect(
    aiDictionaryChannel.config.parse({
      modelIds: ["m-ready"],
      thinkingLevelsByModelId: { "m-ready": "turbo" },
    }),
  ).toBeNull();

  const sanitized = aiDictionaryChannel.sanitizeForSave!({
    config: {
      modelIds: ["m-ready", "m-backup"],
      thinkingLevelsByModelId: { "m-ready": "high", "m-backup": "low" },
    },
    credentialDraft: {},
    savedBinding: makeBinding({ modelIds: [] }),
    credentialReadable: false,
    resolveModelThinkingLevels: (modelId) =>
      modelId === "m-ready"
        ? { known: true, levels: ["low"] }
        : { known: true, levels: ["low", "high"] },
  });
  expect(sanitized).toEqual({
    modelIds: ["m-ready", "m-backup"],
    thinkingLevelsByModelId: { "m-backup": "low" },
  });

  const makeFacts = (levels: readonly ("off" | "low" | "medium" | "high")[]): ModelFacts => ({
    capabilities: { text: true, image: false, pdf: false, video: false },
    contextLimit: null,
    maxTokens: null,
    reasoning: levels.length > 0,
    thinkingLevels: [...levels],
    thinkingLevelMap: null,
  });
  const seen: Array<{ modelId: string; thinkingLevel: string | undefined }> = [];
  const host = makeHost({
    resolveSaved: async (modelId) => ({
      ok: true,
      modelId,
      modelKey: `key-${modelId}`,
      facts: modelId === "m-ready" ? makeFacts(["low"]) : makeFacts(["medium", "high"]),
      connection: SAMPLE_CONNECTION,
    }),
    generateText: async (_connection, request) => {
      seen.push({ modelId: request.modelId, thinkingLevel: request.thinkingLevel });
      if (request.modelId === "key-m-ready") {
        throw new ProviderProtocolError("rate_limited", "429", 429);
      }
      return VALID_ENTRY_TEXT;
    },
  });

  const result = await aiDictionaryChannel.execute(
    makeBinding({
      modelIds: ["m-ready", "m-backup"],
      thinkingLevelsByModelId: { "m-ready": "high", "m-backup": "medium" },
    }),
    SAMPLE_INPUT,
    host,
  );
  expect(result.kind).toBe("entry");
  expect(seen).toEqual([
    { modelId: "key-m-ready", thinkingLevel: undefined },
    { modelId: "key-m-backup", thinkingLevel: "medium" },
  ]);
});
