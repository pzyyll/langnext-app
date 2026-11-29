import { beforeEach, expect, test } from "nsh/test";
import type {
  ChannelDescribeHost,
  HostModels,
  HostServices,
} from "../../../framework/integrations";
import { ProviderProtocolError } from "../../../modules/ai/contracts/errors";
import { createLogger } from "../../../services/log";
import { setLocale } from "nsh/i18n";
import { DICTIONARY_RESPONSE_FORMAT } from "../schema";
import { DictionaryChannelError, type DictionaryLookupInput } from "../types";
import { aiDictionaryChannel, type AiDictionaryConfig } from "./ai";

beforeEach(() => {
  setLocale("en");
});

const SAMPLE_CONNECTION = {
  providerTypeId: "openai" as const,
  protocolId: "openai-responses" as const,
  baseUrl: "https://api.example.com/v1",
  credential: "sk-test",
};

function makeBinding(config: AiDictionaryConfig, enabled = true) {
  return {
    enabled,
    configured: config.modelId.trim().length > 0,
    credentialRef: null,
    config,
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

test("dictionary channel: config parse and defaults validate modelId", () => {
  expect(aiDictionaryChannel.config.defaults()).toEqual({ modelId: "" });
  expect(aiDictionaryChannel.config.parse({ modelId: "m-ready" })).toEqual({ modelId: "m-ready" });
  expect(aiDictionaryChannel.config.parse(null)).toBeNull();
  expect(aiDictionaryChannel.config.parse({ modelId: 123 })).toBeNull();
});

test("dictionary channel: describe and readiness reflect saved model state", async () => {
  const describeHost = makeDescribeHost();
  const host = makeHost();

  expect(aiDictionaryChannel.describe(makeBinding({ modelId: "" }), describeHost)).toBe(
    "Not configured",
  );
  expect(aiDictionaryChannel.describe(makeBinding({ modelId: "m-ready" }), describeHost)).toBe(
    "OpenAI / GPT-4o Mini",
  );
  expect(aiDictionaryChannel.describe(makeBinding({ modelId: "m-gone" }), describeHost)).toBe(
    "Unavailable model",
  );

  expect(await aiDictionaryChannel.readiness(makeBinding({ modelId: "" }), host)).toEqual({
    ready: false,
    reason: "failed",
  });
  expect(await aiDictionaryChannel.readiness(makeBinding({ modelId: "m-gone" }), host)).toEqual({
    ready: false,
    reason: "no_eligible_model",
  });
  expect(await aiDictionaryChannel.readiness(makeBinding({ modelId: "m-ready" }), host)).toEqual({
    ready: true,
  });
});

test("dictionary channel: AI sends shared schema on first call and parses strict native entry or not_found", async () => {
  const calls: Array<{
    modelId: string;
    system: string;
    user: string;
    disableReasoning?: boolean;
    structuredOutput?: unknown;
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
    makeBinding({ modelId: "m-ready" }),
    SAMPLE_INPUT,
    host,
  );
  expect(calls.length).toBe(1);
  expect(calls[0]!.modelId).toBe("gpt-4o-mini");
  expect(calls[0]!.disableReasoning).toBe(true);
  expect(calls[0]!.structuredOutput).toEqual(DICTIONARY_RESPONSE_FORMAT);
  expect(calls[0]!.system).not.toContain('"phonetics": [{');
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
    makeBinding({ modelId: "m-ready" }),
    { term: "asdfqwer", explanationLanguage: "en" },
    notFoundHost,
  );
  expect(notFound).toEqual({ kind: "not_found", term: "asdfqwer" });
});

test("dictionary channel: falls back once to prompt-only call on structured_output_unsupported", async () => {
  const calls: Array<{
    modelId: string;
    system: string;
    user: string;
    disableReasoning?: boolean;
    structuredOutput?: unknown;
  }> = [];

  const fencedHost = makeHost({
    generateText: async (_conn, req) => {
      calls.push(req);
      if (calls.length === 1) {
        throw new ProviderProtocolError(
          "invalid_request",
          "unsupported",
          400,
          "structured_output_unsupported",
        );
      }
      return (
        "```json\n" +
        JSON.stringify({
          found: true,
          term: "ephemeral",
          phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
          senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
        }) +
        "\n```"
      );
    },
  });

  const entry = await aiDictionaryChannel.execute(
    makeBinding({ modelId: "m-ready" }),
    SAMPLE_INPUT,
    fencedHost,
  );
  expect(calls).toHaveLength(2);
  expect(calls[0]!.structuredOutput).toEqual(DICTIONARY_RESPONSE_FORMAT);
  expect(calls[0]!.disableReasoning).toBe(true);
  expect(calls[1]!.structuredOutput).toBeUndefined();
  expect(calls[1]!.disableReasoning).toBeUndefined();
  expect(calls[1]!.system).toContain("JSON");
  expect(entry).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "ephemeral",
      phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
      senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
    },
  });

  let fallbackCalls = 0;
  const partialNotFoundHost = makeHost({
    generateText: async () => {
      fallbackCalls += 1;
      if (fallbackCalls === 1) {
        throw new ProviderProtocolError(
          "invalid_request",
          "unsupported",
          undefined,
          "structured_output_unsupported",
        );
      }
      return JSON.stringify({ found: false, term: "asdfqwer" });
    },
  });
  const notFound = await aiDictionaryChannel.execute(
    makeBinding({ modelId: "m-ready" }),
    { term: "asdfqwer", explanationLanguage: "en" },
    partialNotFoundHost,
  );
  expect(fallbackCalls).toBe(2);
  expect(notFound).toEqual({ kind: "not_found", term: "asdfqwer" });
});

test("dictionary channel: never runs prompt fallback on invalid native output, refusal, truncation, unrelated 400, or cancellation", async () => {
  const noRetryErrors = [
    {
      label: "fenced native output",
      run: async () =>
        "```json\n" +
        JSON.stringify({
          found: true,
          term: "ephemeral",
          phonetics: [],
          senses: [
            { partOfSpeech: "adj.", glosses: ["短暂的"], example: "", exampleTranslation: "" },
          ],
          forms: [],
          synonyms: [],
          contextSenseSummary: "",
          contextNote: "",
        }) +
        "\n```",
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

  for (const item of noRetryErrors) {
    let calls = 0;
    const host = makeHost({
      generateText: async () => {
        calls += 1;
        return item.run();
      },
    });
    await expect(
      aiDictionaryChannel.execute(makeBinding({ modelId: "m-ready" }), SAMPLE_INPUT, host),
    ).rejects.toMatchObject({ failure: item.expectedFailure });
    expect(calls).toBe(1);
  }

  const controller = new AbortController();
  let cancelCalls = 0;
  const abortAfterUnsupportedHost = makeHost({
    generateText: async () => {
      cancelCalls += 1;
      controller.abort();
      throw new ProviderProtocolError(
        "invalid_request",
        "unsupported",
        400,
        "structured_output_unsupported",
      );
    },
  });
  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelId: "m-ready" }),
      { ...SAMPLE_INPUT, signal: controller.signal },
      abortAfterUnsupportedHost,
    ),
  ).rejects.toMatchObject({ failure: "cancelled" });
  expect(cancelCalls).toBe(1);
});

test("dictionary channel: maps malformed responses, protocol errors, and aborts to DictionaryChannelError", async () => {
  const badJsonHost = makeHost({ generateText: async () => "not json" });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelId: "m-ready" }), SAMPLE_INPUT, badJsonHost),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  const authHost = makeHost({
    generateText: async () => {
      throw new ProviderProtocolError("auth", "bad key", 401);
    },
  });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelId: "m-ready" }), SAMPLE_INPUT, authHost),
  ).rejects.toMatchObject({ failure: "auth" });

  const rateHost = makeHost({
    generateText: async () => {
      throw new ProviderProtocolError("rate_limited", "429", 429);
    },
  });
  await expect(
    aiDictionaryChannel.execute(makeBinding({ modelId: "m-ready" }), SAMPLE_INPUT, rateHost),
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
      makeBinding({ modelId: "m-ready" }),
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

  const malformedFallback = spyHost({
    generateText: async (_conn, req) => {
      if (req.structuredOutput) {
        throw new ProviderProtocolError(
          "invalid_request",
          "unsupported",
          400,
          "structured_output_unsupported",
        );
      }
      return '{"found":true,"term":"upgrade","senses":[]}';
    },
  });

  await expect(
    aiDictionaryChannel.execute(
      makeBinding({ modelId: "m-ready" }),
      SAMPLE_INPUT,
      malformedFallback,
    ),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  expect(warnCalls).toHaveLength(1);
  expect(warnCalls[0]![1]).toMatchObject({
    mode: "fallback",
    provider: "openai",
    protocol: "openai-responses",
    model: "gpt-4o-mini",
    reason: "empty_senses",
    rawLength: 43,
  });
  expect(JSON.stringify(warnCalls[0])).not.toContain('"senses":[]');
  expect(debugCalls).toHaveLength(1);
  expect(debugCalls[0]![1]).toMatchObject({
    mode: "fallback",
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
      makeBinding({ modelId: "m-ready" }),
      SAMPLE_INPUT,
      truncatedProtocol,
    ),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  expect(warnCalls).toHaveLength(1);
  expect(warnCalls[0]![1]).toMatchObject({
    mode: "native",
    provider: "openai",
    protocol: "openai-responses",
    model: "gpt-4o-mini",
    failure: "invalid_response",
    kind: "invalid_response",
    detail: "Provider stopped before the text was complete.",
  });
});

test("dictionary channel: forwards resolved channel maxTokens on native and fallback requests", async () => {
  const seenMaxTokens: Array<number | null | undefined> = [];
  const host: HostServices = {
    ...makeHost({
      resolveSaved: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: "deepseek-flash",
        maxTokens: 393_216,
        connection: {
          providerTypeId: "deepseek",
          protocolId: "anthropic",
          baseUrl: "https://api.deepseek.com/anthropic",
          credential: "sk-ds",
        },
      }),
      generateText: async (_conn, req) => {
        seenMaxTokens.push(req.maxOutputTokens);
        if (req.structuredOutput) {
          throw new ProviderProtocolError(
            "invalid_request",
            "unsupported",
            400,
            "structured_output_unsupported",
          );
        }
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
    makeBinding({ modelId: "m-ds" }),
    SAMPLE_INPUT,
    host,
  );
  expect(result.kind).toBe("entry");
  expect(seenMaxTokens).toEqual([393_216, 393_216]);
});
