import { expect, test } from "nsh/test";
import {
  createChannelCollection,
  createCredentialVault,
  createIntegrationRegistry,
  setIntegrationRegistry,
  type CapabilityChannelDefinition,
} from "../../../src/framework/integrations";
import { registerAiIntegrations } from "../../../src/integrations/ai";
import {
  aiDictionaryChannel,
  buildDictionaryPrompt,
  localDictionaryChannel,
  DictionaryChannelError,
  dictionaryFailureKey,
  parseDictionaryResponse,
  parseDictionaryResponseDetailed,
  parseNativeDictionaryResponse,
  parseNativeDictionaryResponseDetailed,
  registerDictionaryIntegrations,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../../../src/integrations/dictionary";
import type { FetchLike } from "../../../src/services/http";
import { formatDictionaryAnkiNote } from "../../../src/features/dictionary/anki-format";
import {
  extractContextSentence,
  isInlineLexicalQuery,
  isSelectionLookupCandidate,
  normalizeLookupTerm,
} from "../../../src/features/dictionary/lexical-query";
import {
  clearDictionaryCache,
  isDictionaryConfigured,
  listDictionaryChannels,
  lookupDictionaryChannel,
  lookupWord,
  type LookupWordOptions,
} from "../../../src/features/dictionary/lookup";
import {
  DICTIONARY_CHANNELS_STORAGE_KEY,
  createDictionaryChannels,
} from "../../../src/features/dictionary/store";

test("dictionary lexical: normalizeLookupTerm trims outer punctuation and collapses spaces", () => {
  expect(normalizeLookupTerm("  “ephemeral,”  ")).toBe("ephemeral");
  expect(normalizeLookupTerm("  (take   over)! ")).toBe("take over");
  expect(normalizeLookupTerm("「well-being」")).toBe("well-being");
  expect(normalizeLookupTerm("  don't  ")).toBe("don't");
  expect(normalizeLookupTerm("C++")).toBe("C++");
  expect(normalizeLookupTerm("   ...   ")).toBe("");
});

test("dictionary lexical: isInlineLexicalQuery accepts words/short phrases and rejects sentences or non-terms", () => {
  expect(isInlineLexicalQuery("ephemeral")).toBe(true);
  expect(isInlineLexicalQuery("  well-being  ")).toBe(true);
  expect(isInlineLexicalQuery("take over")).toBe(true);
  expect(isInlineLexicalQuery("in spite of")).toBe(true);
  expect(isInlineLexicalQuery("词典")).toBe(true);
  expect(isInlineLexicalQuery("人工智能")).toBe(true);

  expect(isInlineLexicalQuery("")).toBe(false);
  expect(isInlineLexicalQuery("   ")).toBe(false);
  expect(isInlineLexicalQuery("12345")).toBe(false);
  expect(isInlineLexicalQuery("https://example.com/word")).toBe(false);
  expect(isInlineLexicalQuery("hello\nworld")).toBe(false);
  expect(isInlineLexicalQuery("Hello, world.")).toBe(false);
  expect(isInlineLexicalQuery("How are you today")).toBe(false);
  expect(isInlineLexicalQuery("ephemeral.")).toBe(false);
  expect(isInlineLexicalQuery("今天天气很好我们去散步")).toBe(false);
});

test("dictionary lexical: isSelectionLookupCandidate tolerates edge punctuation and rejects long/clause spans", () => {
  expect(isSelectionLookupCandidate("ephemeral,")).toBe(true);
  expect(isSelectionLookupCandidate("“resilience”.")).toBe(true);
  expect(isSelectionLookupCandidate("cut down on")).toBe(true);
  expect(isSelectionLookupCandidate("认知偏差")).toBe(true);

  expect(isSelectionLookupCandidate("")).toBe(false);
  expect(isSelectionLookupCandidate("12345")).toBe(false);
  expect(isSelectionLookupCandidate("https://example.com")).toBe(false);
  expect(isSelectionLookupCandidate("two\nlines")).toBe(false);
  expect(isSelectionLookupCandidate("Hello, world")).toBe(false);
  expect(isSelectionLookupCandidate("this sentence clearly has more than five words")).toBe(false);
});

test("dictionary lexical: extractContextSentence isolates the surrounding sentence or returns undefined for standalone terms", () => {
  const paragraph = "First sentence here. Beauty can be ephemeral in spring! Third sentence.";
  const start = paragraph.indexOf("ephemeral");
  const end = start + "ephemeral".length;

  expect(
    extractContextSentence({
      fullText: paragraph,
      start,
      end,
      term: "ephemeral",
    }),
  ).toBe("Beauty can be ephemeral in spring!");

  expect(
    extractContextSentence({
      fullText: "这一刻充满了短暂的惊喜。下一句开始了。",
      term: "短暂",
    }),
  ).toBe("这一刻充满了短暂的惊喜。");

  expect(
    extractContextSentence({
      fullText: "ephemeral",
      start: 0,
      end: 9,
      term: "ephemeral",
    }),
  ).toBeUndefined();
});

test("dictionary prompt and parser: buildDictionaryPrompt includes explanation language and optional context sentence", () => {
  const withContext = buildDictionaryPrompt({
    term: "ephemeral",
    contextSentence: "Fame on the internet is often ephemeral.",
    sourceLanguage: "en",
    explanationLanguage: "zh-CN",
  });

  expect(withContext.system).toContain("JSON");
  expect(withContext.system).toContain("Simplified Chinese");
  expect(withContext.user).toContain("ephemeral");
  expect(withContext.user).toContain("Fame on the internet is often ephemeral.");
  expect(withContext.user).toContain("contextSenseSummary");

  const withoutContext = buildDictionaryPrompt({
    term: "ephemeral",
    explanationLanguage: "en",
  });

  expect(withoutContext.system).toContain("English");
  expect(withoutContext.user).toContain("ephemeral");
  expect(withoutContext.user).not.toContain("Context sentence:");
});

test("dictionary prompt and parser: parseDictionaryResponse parses valid JSON, markdown-fenced JSON, and not_found", () => {
  const direct = parseDictionaryResponse(
    JSON.stringify({
      found: true,
      term: "ephemeral",
      phonetics: [
        { label: "US", ipa: "/ɪˈfɛmərəl/" },
        { label: "UK", ipa: "/ɪˈfɛmərəl/" },
      ],
      senses: [
        {
          partOfSpeech: "adj.",
          glosses: ["短暂的", "转瞬即逝的"],
          example: "Fashion is by nature ephemeral.",
          exampleTranslation: "时尚本质上是转瞬即逝的。",
        },
      ],
      forms: [{ label: "noun", value: "ephemerality" }],
      synonyms: ["fleeting", "transient"],
      contextSenseSummary: "此处指“转瞬即逝的”。",
      contextNote: "常形容流行或热度维持时间极短。",
    }),
    "ephemeral",
  );

  expect(direct).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "ephemeral",
      phonetics: [
        { label: "US", ipa: "/ɪˈfɛmərəl/" },
        { label: "UK", ipa: "/ɪˈfɛmərəl/" },
      ],
      senses: [
        {
          partOfSpeech: "adj.",
          glosses: ["短暂的", "转瞬即逝的"],
          example: "Fashion is by nature ephemeral.",
          exampleTranslation: "时尚本质上是转瞬即逝的。",
        },
      ],
      forms: [{ label: "noun", value: "ephemerality" }],
      synonyms: ["fleeting", "transient"],
      contextSenseSummary: "此处指“转瞬即逝的”。",
      contextNote: "常形容流行或热度维持时间极短。",
    },
  });

  const fenced = parseDictionaryResponse(
    "Here is the entry:\n```json\n" +
      JSON.stringify({
        found: true,
        term: "",
        phonetics: [{ label: "", ipa: " /rʌn/ " }],
        senses: [{ partOfSpeech: "v.", glosses: ["跑", " "] }],
      }) +
      "\n```",
    "run",
  );

  expect(fenced).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "run",
      phonetics: [{ label: "", ipa: "/rʌn/" }],
      senses: [{ partOfSpeech: "v.", glosses: ["跑"] }],
    },
  });

  expect(
    parseDictionaryResponse(JSON.stringify({ found: false, term: "asdfqwer" }), "asdfqwer"),
  ).toEqual({
    kind: "not_found",
    term: "asdfqwer",
  });
});

test("dictionary phonetics: shows regional labels only and never a generic IPA label", () => {
  const mixed = parseDictionaryResponse(
    JSON.stringify({
      found: true,
      term: "give",
      phonetics: [
        { label: "IPA", ipa: "/ɡɪv/" },
        { label: "US", ipa: "/ɡɪv/" },
        { label: "UK", ipa: "/ɡɪv/" },
      ],
      senses: [{ partOfSpeech: "v.", glosses: ["给"] }],
    }),
    "give",
  );

  expect(mixed).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "give",
      phonetics: [
        { label: "US", ipa: "/ɡɪv/" },
        { label: "UK", ipa: "/ɡɪv/" },
      ],
      senses: [{ partOfSpeech: "v.", glosses: ["给"] }],
    },
  });

  const genericOnly = parseDictionaryResponse(
    JSON.stringify({
      found: true,
      term: "give",
      phonetics: [{ label: "IPA", ipa: "/ɡɪv/" }],
      senses: [{ partOfSpeech: "v.", glosses: ["给"] }],
    }),
    "give",
  );

  expect(genericOnly).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "give",
      phonetics: [{ label: "", ipa: "/ɡɪv/" }],
      senses: [{ partOfSpeech: "v.", glosses: ["给"] }],
    },
  });
});

test("dictionary prompt and parser: parseDictionaryResponse rejects malformed or empty-sense responses", () => {
  expect(parseDictionaryResponse("not json at all", "test")).toBeNull();
  expect(parseDictionaryResponse(JSON.stringify({ found: true, senses: [] }), "test")).toBeNull();
  expect(
    parseDictionaryResponse(
      JSON.stringify({ found: true, senses: [{ partOfSpeech: "n.", glosses: [] }] }),
      "test",
    ),
  ).toBeNull();
  expect(dictionaryFailureKey("invalid_response")).toBe("dictionary.error.invalid_response");
  expect(dictionaryFailureKey("auth")).toBe("dictionary.error.auth");
});

function makeNativePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    found: true,
    term: "ephemeral",
    phonetics: [
      { label: "US", ipa: "/ɪˈfɛmərəl/" },
      { label: "UK", ipa: "/ɪˈfɛmərəl/" },
    ],
    senses: [
      {
        partOfSpeech: "adj.",
        glosses: ["短暂的", "转瞬即逝的"],
        example: "Fashion is by nature ephemeral.",
        exampleTranslation: "时尚本质上是转瞬即逝的。",
      },
    ],
    forms: [{ label: "noun", value: "ephemerality" }],
    synonyms: ["fleeting", "transient"],
    contextSenseSummary: "此处指“转瞬即逝的”。",
    contextNote: "常形容流行或热度维持时间极短。",
    ...overrides,
  };
}

test("native dictionary parser: parses complete entry, complete not_found, and entry without context", () => {
  const withContext = parseNativeDictionaryResponse(JSON.stringify(makeNativePayload()), {
    term: "ephemeral",
    contextSentence: "Fame is ephemeral.",
    explanationLanguage: "zh-CN",
  });
  expect(withContext).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "ephemeral",
      phonetics: [
        { label: "US", ipa: "/ɪˈfɛmərəl/" },
        { label: "UK", ipa: "/ɪˈfɛmərəl/" },
      ],
      senses: [
        {
          partOfSpeech: "adj.",
          glosses: ["短暂的", "转瞬即逝的"],
          example: "Fashion is by nature ephemeral.",
          exampleTranslation: "时尚本质上是转瞬即逝的。",
        },
      ],
      forms: [{ label: "noun", value: "ephemerality" }],
      synonyms: ["fleeting", "transient"],
      contextSenseSummary: "此处指“转瞬即逝的”。",
      contextNote: "常形容流行或热度维持时间极短。",
    },
  });

  const notFound = parseNativeDictionaryResponse(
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
    { term: "asdfqwer", explanationLanguage: "en" },
  );
  expect(notFound).toEqual({ kind: "not_found", term: "asdfqwer" });

  const withoutContext = parseNativeDictionaryResponse(
    JSON.stringify(
      makeNativePayload({
        forms: [],
        synonyms: [],
        contextSenseSummary: "",
        contextNote: "",
      }),
    ),
    { term: "ephemeral", explanationLanguage: "zh-CN" },
  );
  expect(withoutContext).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "ephemeral",
      phonetics: [
        { label: "US", ipa: "/ɪˈfɛmərəl/" },
        { label: "UK", ipa: "/ɪˈfɛmərəl/" },
      ],
      senses: [
        {
          partOfSpeech: "adj.",
          glosses: ["短暂的", "转瞬即逝的"],
          example: "Fashion is by nature ephemeral.",
          exampleTranslation: "时尚本质上是转瞬即逝的。",
        },
      ],
    },
  });
});

test("native dictionary parser: rejects fences, prose, schema violations, and business rule violations", () => {
  const withContextInput: DictionaryLookupInput = {
    term: "ephemeral",
    contextSentence: "Fame is ephemeral.",
    explanationLanguage: "zh-CN",
  };
  const withoutContextInput: DictionaryLookupInput = {
    term: "ephemeral",
    explanationLanguage: "zh-CN",
  };

  const validJson = JSON.stringify(makeNativePayload());
  expect(
    parseNativeDictionaryResponse(`\`\`\`json\n${validJson}\n\`\`\``, withContextInput),
  ).toBeNull();
  expect(parseNativeDictionaryResponse(`Result: ${validJson}`, withContextInput)).toBeNull();

  // Missing root property
  const missingRoot = makeNativePayload();
  delete missingRoot.contextNote;
  expect(parseNativeDictionaryResponse(JSON.stringify(missingRoot), withContextInput)).toBeNull();

  // Missing nested property
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ phonetics: [{ label: "US" }] })),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(
        makeNativePayload({
          senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"], example: "x" }],
        }),
      ),
      withContextInput,
    ),
  ).toBeNull();

  // Wrong types
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ found: "true" })),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ synonyms: "fleeting" })),
      withContextInput,
    ),
  ).toBeNull();

  // Extra root and nested properties
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ extra: 1 })),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ forms: [{ label: "noun", value: "x", extra: 1 }] })),
      withContextInput,
    ),
  ).toBeNull();

  // found:true with no usable sense or blank term
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ senses: [] })),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(
        makeNativePayload({
          senses: [{ partOfSpeech: "n.", glosses: ["   "], example: "", exampleTranslation: "" }],
        }),
      ),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ term: "   " })),
      withContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(
        makeNativePayload({
          found: false,
          term: "   ",
          phonetics: [],
          senses: [],
          forms: [],
          synonyms: [],
          contextSenseSummary: "",
          contextNote: "",
        }),
      ),
      withoutContextInput,
    ),
  ).toBeNull();

  // Nonempty entry fields on found:false
  const notFoundViolations = [
    { phonetics: [{ label: "US", ipa: "/x/" }] },
    { senses: [{ partOfSpeech: "n.", glosses: ["x"], example: "", exampleTranslation: "" }] },
    { forms: [{ label: "plural", value: "xs" }] },
    { synonyms: ["other"] },
    { contextSenseSummary: "summary" },
    { contextNote: "note" },
  ];
  for (const patch of notFoundViolations) {
    expect(
      parseNativeDictionaryResponse(
        JSON.stringify({
          found: false,
          term: "asdfqwer",
          phonetics: [],
          senses: [],
          forms: [],
          synonyms: [],
          contextSenseSummary: "",
          contextNote: "",
          ...patch,
        }),
        withContextInput,
      ),
    ).toBeNull();
  }

  // Populated context fields without a context sentence
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ contextNote: "" })),
      withoutContextInput,
    ),
  ).toBeNull();
  expect(
    parseNativeDictionaryResponse(
      JSON.stringify(makeNativePayload({ contextSenseSummary: "" })),
      withoutContextInput,
    ),
  ).toBeNull();
});

test("dictionary parser diagnostics: reports specific parse, schema, and invariant reasons", () => {
  const withContextInput: DictionaryLookupInput = {
    term: "ephemeral",
    contextSentence: "Fame is ephemeral.",
    explanationLanguage: "zh-CN",
  };
  const withoutContextInput: DictionaryLookupInput = {
    term: "ephemeral",
    explanationLanguage: "zh-CN",
  };

  expect(parseDictionaryResponseDetailed("   ", "upgrade")).toEqual({
    ok: false,
    reason: "empty_output",
  });
  expect(parseDictionaryResponseDetailed("Sorry, cannot help.", "upgrade")).toEqual({
    ok: false,
    reason: "missing_json",
  });
  expect(parseDictionaryResponseDetailed('{"found":true,"term":"up', "upgrade")).toEqual({
    ok: false,
    reason: "missing_json",
  });
  const badJson = parseDictionaryResponseDetailed('{"found":true,"term":up}', "upgrade");
  expect(badJson.ok).toBe(false);
  if (!badJson.ok) {
    expect(badJson.reason).toBe("invalid_json");
    expect(typeof badJson.detail).toBe("string");
  }
  expect(parseDictionaryResponseDetailed('{"term":"upgrade"}', "upgrade")).toEqual({
    ok: false,
    reason: "invalid_found_flag",
  });
  expect(parseDictionaryResponseDetailed('{"found":true,"senses":[]}', "upgrade")).toEqual({
    ok: false,
    reason: "empty_senses",
  });

  const badNative = parseNativeDictionaryResponseDetailed('{"found":true}', withContextInput);
  expect(badNative.ok).toBe(false);
  if (!badNative.ok) {
    expect(badNative.reason).toBe("schema_invalid");
    expect(typeof badNative.detail).toBe("string");
  }
  expect(
    parseNativeDictionaryResponseDetailed(
      JSON.stringify(
        makeNativePayload({
          found: false,
          phonetics: [],
          senses: [],
          forms: [],
          synonyms: ["alias"],
          contextSenseSummary: "",
          contextNote: "",
        }),
      ),
      withContextInput,
    ),
  ).toEqual({
    ok: false,
    reason: "invalid_not_found_payload",
  });
  expect(
    parseNativeDictionaryResponseDetailed(JSON.stringify(makeNativePayload()), withoutContextInput),
  ).toEqual({
    ok: false,
    reason: "unexpected_context_fields",
  });
});

test("dictionary anki format: formats term, phonetics, senses, and context sentence cleanly", () => {
  const formattedWithContext = formatDictionaryAnkiNote(
    {
      found: true,
      term: "ephemeral",
      phonetics: [
        { label: "US", ipa: "/ɪˈfɛmərəl/" },
        { label: "UK", ipa: "/ɪˈfɛmərəl/" },
      ],
      senses: [
        {
          partOfSpeech: "adj.",
          glosses: ["短暂的", "转瞬即逝的"],
          example: "Fashion is ephemeral.",
          exampleTranslation: "时尚转瞬即逝。",
        },
        {
          partOfSpeech: "n.",
          glosses: ["短生植物"],
        },
      ],
      contextSenseSummary: "此处意为“转瞬即逝的”。",
    },
    "  Fame on the internet is often ephemeral.  ",
  );

  expect(formattedWithContext.sourceText).toBe("ephemeral");
  expect(formattedWithContext.translatedText).toContain("US /ɪˈfɛmərəl/ · UK /ɪˈfɛmərəl/");
  expect(formattedWithContext.translatedText).toContain("adj. 短暂的; 转瞬即逝的");
  expect(formattedWithContext.translatedText).toContain("n. 短生植物");
  expect(formattedWithContext.translatedText).toContain("Fame on the internet is often ephemeral.");
  expect(formattedWithContext.translatedText).not.toContain("Fashion is ephemeral.");

  const formattedWithoutContext = formatDictionaryAnkiNote({
    found: true,
    term: "ephemeral",
    phonetics: [],
    senses: [
      {
        partOfSpeech: "adj.",
        glosses: ["short-lived"],
        example: "Mayflies are ephemeral.",
      },
    ],
  });

  expect(formattedWithoutContext).toEqual({
    sourceText: "ephemeral",
    translatedText: "adj. short-lived\nMayflies are ephemeral.",
  });
});

function memoryVaultStorage(seed: Record<string, string> = {}) {
  const store = { ...seed };
  return {
    store,
    storage: {
      getItem: async (key: string) => store[key] ?? null,
      setItem: async (key: string, value: string) => {
        store[key] = value;
      },
      removeItem: async (key: string) => {
        delete store[key];
      },
    },
  };
}

function fakeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type TestDictionaryChannel = CapabilityChannelDefinition<
  Record<string, unknown>,
  DictionaryLookupInput,
  DictionaryLookupResult
> & { dictionaryExecution: "on_device" | "on_demand" };

function fakeDictionaryChannel(
  id: string,
  execute: (input: DictionaryLookupInput) => Promise<DictionaryLookupResult>,
  readiness: { ready: true } | { ready: false; reason: string } = { ready: true },
  execution: "on_device" | "on_demand" = "on_demand",
): TestDictionaryChannel {
  return {
    id,
    capability: "dictionary",
    dictionaryExecution: execution,
    labelKey: "settings.dictionary.ai",
    icon: aiDictionaryChannel.icon,
    configurable: false,
    portability: { kind: "local-only" },
    config: {
      parse: (raw) =>
        raw && typeof raw === "object" && !Array.isArray(raw)
          ? (raw as Record<string, unknown>)
          : {},
      defaults: () => ({}),
    },
    credential: null,
    describe: () => id,
    readiness: async () => readiness,
    execute: async (_binding, input) => execute(input),
    failureKey: dictionaryFailureKey,
  };
}

function testDictionaryEntry(term: string, gloss: string): DictionaryLookupResult {
  return {
    kind: "entry",
    entry: {
      found: true,
      term,
      phonetics: [],
      senses: [{ partOfSpeech: "n.", glosses: [gloss] }],
    },
  };
}

function dictionaryChannelsFor(
  order: readonly string[],
  definitions: readonly TestDictionaryChannel[],
  setup: Readonly<
    Record<string, { config?: unknown; enabled?: boolean; configured?: boolean }>
  > = {},
) {
  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order,
      channels: Object.fromEntries(
        order.map((id) => [
          id,
          {
            enabled: setup[id]?.enabled ?? true,
            configured: setup[id]?.configured ?? true,
            config: setup[id]?.config ?? {},
            credentialRef: null,
          },
        ]),
      ),
    }),
  });
  return createChannelCollection({
    capability: "dictionary",
    storage,
    storageKey: DICTIONARY_CHANNELS_STORAGE_KEY,
    vault: createCredentialVault({ storage, namespace: "secret.dict.chain.test" }),
    definitions: () =>
      definitions as unknown as readonly CapabilityChannelDefinition<unknown, unknown, unknown>[],
    policy: { enableOnFirstSave: true },
  });
}

test("dictionary lookup: reports unconfigured when no dictionary channel is enabled", async () => {
  clearDictionaryCache();
  const { storage } = memoryVaultStorage();
  const channels = createDictionaryChannels(storage);
  await channels.load();

  expect(isDictionaryConfigured(channels)).toBe(false);
  const outcome = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });
  expect(outcome).toEqual({ ok: false, failure: "unconfigured" });
});

test("dictionary lookup: caches normalized queries and invalidates on context or channel change", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerDictionaryIntegrations(registry);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: { enabled: true, configured: true, config: { modelIds: ["m1"] }, credentialRef: null },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();
  expect(isDictionaryConfigured(channels)).toBe(true);

  let modelCalls = 0;
  const options: LookupWordOptions = {
    channels,
    resolveSavedModelRequest: async (modelId) => ({
      ok: true,
      modelId,
      connection: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: "https://api.example.com/v1",
        credential: "sk-test",
      },
      modelKey: modelId === "m2" ? "gpt-4.1" : "gpt-4.1-mini",
    }),
    generateText: async (_conn, req) => {
      modelCalls += 1;
      return JSON.stringify({
        found: true,
        term: "ephemeral",
        phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
        senses: [
          {
            partOfSpeech: "adj.",
            glosses: [`gloss-${req.modelId}-${modelCalls}`],
            example: "",
            exampleTranslation: "",
          },
        ],
        forms: [],
        synonyms: [],
        contextSenseSummary: "",
        contextNote: "",
      });
    },
  };

  const first = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, options);
  const second = await lookupWord({ term: "  “EPHEMERAL,”  ", explanationLanguage: "zh" }, options);
  expect(first.ok).toBe(true);
  expect(second).toEqual(first);
  expect(modelCalls).toBe(1);

  const withContext = await lookupWord(
    { term: "ephemeral", contextSentence: "Youth is ephemeral.", explanationLanguage: "zh" },
    {
      ...options,
      generateText: async (_conn, req) => {
        modelCalls += 1;
        return JSON.stringify({
          found: true,
          term: "ephemeral",
          phonetics: [{ label: "US", ipa: "/ɪˈfɛmərəl/" }],
          senses: [
            {
              partOfSpeech: "adj.",
              glosses: [`gloss-${req.modelId}-${modelCalls}`],
              example: "",
              exampleTranslation: "",
            },
          ],
          forms: [],
          synonyms: [],
          contextSenseSummary: "此处意为短暂的。",
          contextNote: "",
        });
      },
    },
  );
  expect(withContext.ok).toBe(true);
  expect(modelCalls).toBe(2);

  await channels.save("ai", { modelIds: ["m2"] }, { mode: "keep" });
  const afterConfigChange = await lookupWord(
    { term: "ephemeral", explanationLanguage: "zh" },
    options,
  );
  expect(afterConfigChange.ok).toBe(true);
  expect(modelCalls).toBe(3);
  if (afterConfigChange.ok && afterConfigChange.result.kind === "entry") {
    expect(afterConfigChange.result.entry.senses[0]!.glosses[0]).toBe("gloss-gpt-4.1-3");
  }
});

test("dictionary lookup: deduplicates concurrent in-flight identical requests", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerDictionaryIntegrations(registry);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: { enabled: true, configured: true, config: { modelIds: ["m1"] }, credentialRef: null },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();

  const gate = fakeDeferred<string>();
  let calls = 0;
  const options: LookupWordOptions = {
    channels,
    resolveSavedModelRequest: async (modelId) => ({
      ok: true,
      modelId,
      connection: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: "https://api.example.com/v1",
        credential: "sk-test",
      },
      modelKey: "gpt-4.1-mini",
    }),
    generateText: () => {
      calls += 1;
      return gate.promise;
    },
  };

  const p1 = lookupWord({ term: "resilience", explanationLanguage: "zh" }, options);
  const p2 = lookupWord({ term: "  resilience  ", explanationLanguage: "zh" }, options);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(1);

  gate.resolve(
    JSON.stringify({
      found: true,
      term: "resilience",
      phonetics: [],
      senses: [{ partOfSpeech: "n.", glosses: ["韧性"], example: "", exampleTranslation: "" }],
      forms: [],
      synonyms: [],
      contextSenseSummary: "",
      contextNote: "",
    }),
  );

  const [r1, r2] = await Promise.all([p1, p2]);
  expect(r1).toEqual(r2);
  expect(calls).toBe(1);
});

test("dictionary lookup: falls back along enabled channel priority and never caches failures", async () => {
  clearDictionaryCache();
  const attempts: string[] = [];

  const primary: CapabilityChannelDefinition<
    { fail: boolean },
    DictionaryLookupInput,
    DictionaryLookupResult
  > = {
    id: "primary",
    capability: "dictionary",
    labelKey: "settings.dictionary.ai",
    icon: aiDictionaryChannel.icon,
    configurable: false,
    portability: { kind: "local-only" },
    config: { parse: () => ({ fail: true }), defaults: () => ({ fail: true }) },
    credential: null,
    describe: () => "Primary",
    readiness: async () => ({ ready: true }),
    execute: async (_binding, input) => {
      attempts.push("primary");
      if (input.term === "cancel-me") {
        const { DictionaryChannelError } =
          await import("../../../src/integrations/dictionary/types");
        throw new DictionaryChannelError("cancelled");
      }
      const { DictionaryChannelError } = await import("../../../src/integrations/dictionary/types");
      throw new DictionaryChannelError("rate_limit");
    },
    failureKey: dictionaryFailureKey,
  };

  const backup: CapabilityChannelDefinition<
    Record<string, never>,
    DictionaryLookupInput,
    DictionaryLookupResult
  > = {
    id: "backup",
    capability: "dictionary",
    labelKey: "settings.dictionary.ai",
    icon: aiDictionaryChannel.icon,
    configurable: false,
    portability: { kind: "local-only" },
    config: { parse: () => ({}), defaults: () => ({}) },
    credential: null,
    describe: () => "Backup",
    readiness: async () => ({ ready: true }),
    execute: async (_binding, input) => {
      attempts.push("backup");
      return {
        kind: "entry",
        entry: {
          found: true,
          term: input.term,
          phonetics: [],
          senses: [{ partOfSpeech: "n.", glosses: ["备用释义"] }],
        },
      };
    },
    failureKey: dictionaryFailureKey,
  };

  const definitions = [
    primary as unknown as CapabilityChannelDefinition<unknown, unknown, unknown>,
    backup as unknown as CapabilityChannelDefinition<unknown, unknown, unknown>,
  ];
  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["primary", "backup"],
      channels: {
        primary: { enabled: true, configured: true, config: {}, credentialRef: null },
        backup: { enabled: true, configured: true, config: {}, credentialRef: null },
      },
    }),
  });
  const channels = createChannelCollection({
    capability: "dictionary",
    storage,
    storageKey: DICTIONARY_CHANNELS_STORAGE_KEY,
    vault: createCredentialVault({ storage, namespace: "secret.dict.test" }),
    definitions: () => definitions,
    policy: { enableOnFirstSave: true },
  });
  await channels.load();

  const fallbackResult = await lookupWord(
    { term: "Fallback", explanationLanguage: "zh" },
    { channels },
  );
  expect(attempts).toEqual(["primary", "backup"]);
  expect(fallbackResult.ok).toBe(true);

  attempts.length = 0;
  const cancelledResult = await lookupWord(
    { term: "cancel-me", explanationLanguage: "zh" },
    { channels },
  );
  expect(attempts).toEqual(["primary"]);
  expect(cancelledResult).toEqual({ ok: false, failure: "cancelled" });

  // Retrying after failure must attempt again (failures are not cached).
  await lookupWord({ term: "cancel-me", explanationLanguage: "zh" }, { channels });
  expect(attempts).toEqual(["primary", "primary"]);
});

test("dictionary lookup: prompt output succeeds in one HTTP call and returns not_found as a result", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerAiIntegrations(registry);
  registerDictionaryIntegrations(registry);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-oai"] },
          credentialRef: null,
        },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();

  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<
      string,
      unknown
    >;
    requests.push({ url, body });
    const payload =
      requests.length === 1
        ? makeNativePayload({ contextSenseSummary: "", contextNote: "" })
        : {
            found: false,
            term: "asdfqwer",
            phonetics: [],
            senses: [],
            forms: [],
            synonyms: [],
            contextSenseSummary: "",
            contextNote: "",
          };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(payload) }],
          },
        ],
      }),
    };
  };

  const resolveSavedModelRequest = async (modelId: string) => ({
    ok: true as const,
    modelId,
    modelKey: "gpt-4.1-mini",
    connection: {
      providerTypeId: "openai",
      api: "openai-responses",
      baseUrl: null,
      credential: "sk-test",
    },
  });

  const entryOutcome = await lookupWord(
    { term: "ephemeral", explanationLanguage: "zh-CN" },
    { channels, resolveSavedModelRequest, fetchImpl },
  );
  expect(requests).toHaveLength(1);
  expect(requests[0]!.url).toBe("https://api.openai.com/v1/responses");
  expect("text" in requests[0]!.body).toBe(false);
  expect(JSON.stringify(requests[0]!.body)).toContain(
    "Respond with a single valid JSON object ONLY.",
  );
  expect(requests[0]!.body.reasoning).toBeUndefined();
  expect(entryOutcome.ok).toBe(true);

  const notFoundOutcome = await lookupWord(
    { term: "asdfqwer", explanationLanguage: "en" },
    { channels, resolveSavedModelRequest, fetchImpl },
  );
  expect(requests).toHaveLength(2);
  expect(notFoundOutcome).toEqual({
    ok: true,
    channelId: "ai",
    result: { kind: "not_found", term: "asdfqwer" },
  });
});

test("dictionary lookup: prompt-only request omits response_format on Chat Completions routes", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerAiIntegrations(registry);
  registerDictionaryIntegrations(registry);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: { enabled: true, configured: true, config: { modelIds: ["m1"] }, credentialRef: null },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();

  const deepseekRequests: Array<{ url: string; body: Record<string, unknown> }> = [];
  const deepseekOutcome = await lookupWord(
    { term: "ephemeral", explanationLanguage: "zh" },
    {
      channels,
      resolveSavedModelRequest: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: "deepseek-chat",
        connection: {
          providerTypeId: "deepseek",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk-ds",
        },
      }),
      fetchImpl: async (url, init) => {
        const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<
          string,
          unknown
        >;
        deepseekRequests.push({ url, body });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content:
                    "```json\n" +
                    JSON.stringify({
                      found: true,
                      term: "ephemeral",
                      phonetics: [],
                      senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
                    }) +
                    "\n```",
                },
              },
            ],
          }),
        };
      },
    },
  );
  expect(deepseekRequests).toHaveLength(1);
  expect(deepseekRequests[0]!.url).toBe("https://api.deepseek.com/chat/completions");
  expect(deepseekRequests[0]!.body.response_format).toBeUndefined();
  expect(deepseekRequests[0]!.body.reasoning_effort).toBeUndefined();
  expect(deepseekOutcome).toEqual({
    ok: true,
    channelId: "ai",
    result: {
      kind: "entry",
      entry: {
        found: true,
        term: "ephemeral",
        phonetics: [],
        senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
      },
    },
  });
});

test("dictionary lookup: invalid output advances to the next channel without a retry", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerAiIntegrations(registry);
  registerDictionaryIntegrations(registry);

  const backupChannel: CapabilityChannelDefinition<
    Record<string, never>,
    DictionaryLookupInput,
    DictionaryLookupResult
  > = {
    id: "backup",
    capability: "dictionary",
    labelKey: "settings.dictionary.ai",
    icon: aiDictionaryChannel.icon,
    configurable: false,
    portability: { kind: "local-only" },
    config: { parse: () => ({}), defaults: () => ({}) },
    credential: null,
    describe: () => "Backup",
    readiness: async () => ({ ready: true }),
    execute: async (_binding, input) => ({
      kind: "entry",
      entry: {
        found: true,
        term: input.term,
        phonetics: [],
        senses: [{ partOfSpeech: "n.", glosses: ["备用结果"] }],
      },
    }),
    failureKey: dictionaryFailureKey,
  };
  registry.registerCapability(backupChannel);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai", "backup"],
      channels: {
        ai: { enabled: true, configured: true, config: { modelIds: ["m1"] }, credentialRef: null },
        backup: { enabled: true, configured: true, config: {}, credentialRef: null },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();

  let httpCalls = 0;
  const outcome = await lookupWord(
    { term: "ephemeral", explanationLanguage: "zh" },
    {
      channels,
      resolveSavedModelRequest: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: "gpt-4.1-mini",
        connection: {
          providerTypeId: "openai",
          api: "openai-completions",
          baseUrl: null,
          credential: "sk-oai",
        },
      }),
      fetchImpl: async () => {
        httpCalls += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ finish_reason: "stop", message: { content: "not a dictionary entry" } }],
          }),
        };
      },
    },
  );

  expect(httpCalls).toBe(1);
  expect(outcome).toEqual({
    ok: true,
    channelId: "backup",
    result: {
      kind: "entry",
      entry: {
        found: true,
        term: "ephemeral",
        phonetics: [],
        senses: [{ partOfSpeech: "n.", glosses: ["备用结果"] }],
      },
    },
  });
});

test("dictionary lookup: Anthropic channel model sends configured channel maxTokens instead of fallback default", async () => {
  clearDictionaryCache();
  const registry = createIntegrationRegistry();
  registerAiIntegrations(registry);
  registerDictionaryIntegrations(registry);
  setIntegrationRegistry(registry);

  const { storage } = memoryVaultStorage({
    [DICTIONARY_CHANNELS_STORAGE_KEY]: JSON.stringify({
      version: 1,
      order: ["ai"],
      channels: {
        ai: {
          enabled: true,
          configured: true,
          config: { modelIds: ["m-ds-flash"] },
          credentialRef: null,
        },
      },
    }),
  });
  const channels = createDictionaryChannels(storage);
  await channels.load();

  const sentBodies: Array<Record<string, unknown>> = [];
  const outcome = await lookupWord(
    { term: "upgrade", explanationLanguage: "zh" },
    {
      channels,
      resolveSavedModelRequest: async (modelId) => ({
        ok: true,
        modelId,
        modelKey: "deepseek-flash",
        maxTokens: 393_216,
        facts: {
          capabilities: { text: true, image: false, pdf: false, video: false },
          contextLimit: 1_000_000,
          maxTokens: 393_216,
          reasoning: false,
          thinkingLevels: [],
          thinkingLevelMap: null,
        },
        connection: {
          providerTypeId: "deepseek",
          api: "anthropic-messages",
          baseUrl: "https://api.deepseek.com/anthropic",
          credential: "sk-ds",
          modelFacts: {
            capabilities: { text: true, image: false, pdf: false, video: false },
            contextLimit: 1_000_000,
            maxTokens: 393_216,
            reasoning: false,
            thinkingLevels: [],
            thinkingLevelMap: null,
          },
        },
      }),
      fetchImpl: async (_url, init) => {
        sentBodies.push(
          JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>,
        );
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stop_reason: "end_turn",
            content: [
              { type: "thinking", thinking: "long reasoning" },
              {
                type: "text",
                text: JSON.stringify({
                  found: true,
                  term: "upgrade",
                  phonetics: [],
                  senses: [{ partOfSpeech: "v.", glosses: ["升级"] }],
                }),
              },
            ],
          }),
        };
      },
    },
  );

  expect(outcome.ok).toBe(true);
  expect(sentBodies).toHaveLength(1);
  expect(sentBodies[0]!.max_tokens).toBe(393_216);
});

test("dictionary lookup: a local miss falls through to a later AI hit", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const local = fakeDictionaryChannel("local", async (input) => {
    calls.push("local");
    return { kind: "not_found", term: input.term };
  });
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls.push("ai");
    return testDictionaryEntry(input.term, "AI 释义");
  });
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();

  const outcome = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(calls).toEqual(["local", "ai"]);
  expect(outcome).toEqual({
    ok: true,
    channelId: "ai",
    result: testDictionaryEntry("ephemeral", "AI 释义"),
  });
});

test("dictionary lookup: when every channel misses the first miss is reported", async () => {
  clearDictionaryCache();
  const local = fakeDictionaryChannel("local", async () => ({
    kind: "not_found",
    term: "local-miss",
  }));
  const ai = fakeDictionaryChannel("ai", async () => ({ kind: "not_found", term: "ai-miss" }));
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();

  const outcome = await lookupWord({ term: "asdfqwer", explanationLanguage: "en" }, { channels });

  expect(outcome).toEqual({
    ok: true,
    channelId: "local",
    result: { kind: "not_found", term: "local-miss" },
  });
});

test("dictionary lookup: a local miss followed by an AI failure returns the failure, not the miss", async () => {
  clearDictionaryCache();
  const local = fakeDictionaryChannel("local", async (input) => ({
    kind: "not_found",
    term: input.term,
  }));
  const ai = fakeDictionaryChannel("ai", async () => {
    throw new DictionaryChannelError("network");
  });
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();

  const outcome = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(outcome).toEqual({ ok: false, failure: "network" });
});

test("dictionary lookup: local cancellation does not start a later channel", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const local = fakeDictionaryChannel("local", async () => {
    calls.push("local");
    throw new DictionaryChannelError("cancelled");
  });
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls.push("ai");
    return testDictionaryEntry(input.term, "AI 释义");
  });
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();

  const outcome = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(calls).toEqual(["local"]);
  expect(outcome).toEqual({ ok: false, failure: "cancelled" });
});

test("dictionary lookup: an unconfigured local channel maps to the unconfigured outcome", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const local = fakeDictionaryChannel(
    "local",
    async (input) => {
      calls.push("local");
      return { kind: "not_found", term: input.term };
    },
    { ready: false, reason: "unconfigured" },
  );
  const channels = dictionaryChannelsFor(["local"], [local]);
  await channels.load();

  const outcome = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(calls).toEqual([]);
  expect(outcome).toEqual({ ok: false, failure: "unconfigured" });
});

test("dictionary lookup: a replaced local source is visible on the next query", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  let fixture: DictionaryLookupResult = { kind: "not_found", term: "ephemeral" };
  const local = fakeDictionaryChannel("local", async () => {
    calls.push("local");
    return fixture;
  });
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls.push("ai");
    return testDictionaryEntry(input.term, "AI 释义");
  });
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();

  const before = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });
  expect(before).toEqual({
    ok: true,
    channelId: "ai",
    result: testDictionaryEntry("ephemeral", "AI 释义"),
  });

  fixture = testDictionaryEntry("ephemeral", "替换后的本地释义");
  const after = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(calls).toEqual(["local", "ai", "local"]);
  expect(after).toEqual({
    ok: true,
    channelId: "local",
    result: testDictionaryEntry("ephemeral", "替换后的本地释义"),
  });
});

test("dictionary lookup: a participating local channel bypasses the completed-result cache with AI first", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls.push("ai");
    return testDictionaryEntry(input.term, "AI 释义");
  });
  const local = fakeDictionaryChannel("local", async (input) => {
    calls.push("local");
    return { kind: "not_found", term: input.term };
  });
  const channels = dictionaryChannelsFor(["ai", "local"], [ai, local]);
  await channels.load();

  const first = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });
  const second = await lookupWord({ term: "ephemeral", explanationLanguage: "zh" }, { channels });

  expect(calls).toEqual(["ai", "ai"]);
  expect(second).toEqual(first);
  expect(first).toEqual({
    ok: true,
    channelId: "ai",
    result: testDictionaryEntry("ephemeral", "AI 释义"),
  });
});

test("dictionary lookup: AI-only not_found results stay cached", async () => {
  clearDictionaryCache();
  let calls = 0;
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls += 1;
    return { kind: "not_found", term: input.term };
  });
  const channels = dictionaryChannelsFor(["ai"], [ai]);
  await channels.load();

  const first = await lookupWord({ term: "asdfqwer", explanationLanguage: "en" }, { channels });
  const second = await lookupWord({ term: "asdfqwer", explanationLanguage: "en" }, { channels });

  expect(calls).toBe(1);
  expect(second).toEqual(first);
  expect(first).toEqual({
    ok: true,
    channelId: "ai",
    result: { kind: "not_found", term: "asdfqwer" },
  });
});

test("dictionary lookup: a local chain shares in-flight work per case-preserving term", async () => {
  clearDictionaryCache();
  let calls = 0;
  const pending: Array<(result: DictionaryLookupResult) => void> = [];
  const local = fakeDictionaryChannel("local", async () => {
    calls += 1;
    return new Promise<DictionaryLookupResult>((resolve) => {
      pending.push(resolve);
    });
  });
  const channels = dictionaryChannelsFor(["local"], [local]);
  await channels.load();

  const usMiss: DictionaryLookupResult = { kind: "not_found", term: "US" };
  const first = lookupWord({ term: "US", explanationLanguage: "zh" }, { channels });
  const shared = lookupWord({ term: "  US  ", explanationLanguage: "zh" }, { channels });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(1);

  pending[0]!(usMiss);
  const [firstOutcome, sharedOutcome] = await Promise.all([first, shared]);
  expect(sharedOutcome).toEqual(firstOutcome);
  expect(firstOutcome).toEqual({ ok: true, channelId: "local", result: usMiss });

  const lower = lookupWord({ term: "us", explanationLanguage: "zh" }, { channels });
  const repeat = lookupWord({ term: "US", explanationLanguage: "zh" }, { channels });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(3);

  pending[1]!({ kind: "not_found", term: "us" });
  pending[2]!(usMiss);
  await Promise.all([lower, repeat]);
});

function glossEntry(term: string, gloss: string) {
  return {
    found: true as const,
    term,
    phonetics: [],
    senses: [{ partOfSpeech: "n.", glosses: [gloss] }],
  };
}

test("dictionary compare: requests one channel and leaves the other idle", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const local = fakeDictionaryChannel(
    "local",
    async (input) => {
      calls.push("local");
      return testDictionaryEntry(input.term, "local gloss");
    },
    { ready: true },
    "on_device",
  );
  const ai = fakeDictionaryChannel(
    "ai",
    async (input) => {
      calls.push("ai");
      return testDictionaryEntry(input.term, "ai gloss");
    },
    { ready: true },
    "on_demand",
  );
  const channels = dictionaryChannelsFor(["local", "ai"], [local, ai]);
  await channels.load();
  const request = { term: "ephemeral", explanationLanguage: "zh" };

  const aiOutcome = await lookupDictionaryChannel("ai", request, { channels });
  expect(calls).toEqual(["ai"]);
  expect(aiOutcome).toEqual({ kind: "entry", entry: glossEntry("ephemeral", "ai gloss") });

  calls.length = 0;
  const localOutcome = await lookupDictionaryChannel("local", request, { channels });
  expect(calls).toEqual(["local"]);
  expect(localOutcome).toEqual({ kind: "entry", entry: glossEntry("ephemeral", "local gloss") });
});

test("dictionary compare: lists ready channels in settings order and skips idle ones", async () => {
  clearDictionaryCache();
  const calls: string[] = [];
  const local = fakeDictionaryChannel(
    "local",
    async () => {
      calls.push("local");
      return testDictionaryEntry("ephemeral", "local gloss");
    },
    { ready: true },
    "on_device",
  );
  local.labelKey = "settings.dictionary.local.title";
  const ai = fakeDictionaryChannel(
    "ai",
    async () => {
      calls.push("ai");
      return testDictionaryEntry("ephemeral", "ai gloss");
    },
    { ready: false, reason: "unconfigured" },
    "on_demand",
  );
  const offline = fakeDictionaryChannel(
    "freedict",
    async () => {
      calls.push("freedict");
      return testDictionaryEntry("ephemeral", "online gloss");
    },
    { ready: true },
    "on_demand",
  );
  const channels = dictionaryChannelsFor(["ai", "local", "freedict"], [ai, local, offline], {
    ai: { enabled: false },
    freedict: { configured: false },
  });
  await channels.load();

  expect(localDictionaryChannel.dictionaryExecution).toBe("on_device");
  expect(aiDictionaryChannel.dictionaryExecution).toBe("on_demand");
  expect(listDictionaryChannels({ channels })).toEqual([
    {
      id: "local",
      labelKey: "settings.dictionary.local.title",
      execution: "on_device",
    },
  ]);
  const skipped = await lookupDictionaryChannel(
    "ai",
    { term: "ephemeral", explanationLanguage: "zh" },
    { channels },
  );
  const unconfigured = await lookupDictionaryChannel(
    "freedict",
    { term: "ephemeral", explanationLanguage: "zh" },
    { channels },
  );
  expect(skipped).toEqual({ kind: "unavailable" });
  expect(unconfigured).toEqual({ kind: "unavailable" });
  expect(calls).toEqual([]);

  const unready = fakeDictionaryChannel(
    "local",
    async () => {
      calls.push("local");
      return testDictionaryEntry("ephemeral", "local gloss");
    },
    { ready: false, reason: "unconfigured" },
    "on_device",
  );
  const unreadyChannels = dictionaryChannelsFor(["local"], [unready]);
  await unreadyChannels.load();
  const unavailable = await lookupDictionaryChannel(
    "local",
    { term: "ephemeral", explanationLanguage: "zh" },
    { channels: unreadyChannels },
  );
  expect(unavailable).toEqual({ kind: "unavailable" });
  expect(calls).toEqual([]);
});

test("dictionary compare: shares one pending lookup and caches only on-demand results", async () => {
  clearDictionaryCache();
  const pending: Array<(result: DictionaryLookupResult) => void> = [];
  let calls = 0;
  const ai = fakeDictionaryChannel("ai", async () => {
    calls += 1;
    return new Promise<DictionaryLookupResult>((resolve) => {
      pending.push(resolve);
    });
  });
  const channels = dictionaryChannelsFor(["ai"], [ai]);
  await channels.load();
  const request = { term: "  US  ", explanationLanguage: "zh" };
  const first = lookupDictionaryChannel("ai", request, { channels });
  const second = lookupDictionaryChannel(
    "ai",
    { term: "US", explanationLanguage: "zh" },
    { channels },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(1);
  pending[0]!(testDictionaryEntry("US", "shared"));
  const [left, right] = await Promise.all([first, second]);
  expect(right).toEqual(left);
  expect(left).toEqual({ kind: "entry", entry: glossEntry("US", "shared") });

  const cached = await lookupDictionaryChannel("ai", request, { channels });
  expect(cached).toEqual(left);
  expect(calls).toBe(1);

  const lower = lookupDictionaryChannel(
    "ai",
    { term: "us", explanationLanguage: "zh" },
    { channels },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(calls).toBe(2);
  pending[1]!(testDictionaryEntry("us", "lower"));
  expect(await lower).toEqual({ kind: "entry", entry: glossEntry("us", "lower") });
});

test("dictionary compare: a saved route change misses the cache and a credential change does not", async () => {
  clearDictionaryCache();
  let modelKey = "gpt-a";
  let credential = "sk-a";
  let calls = 0;
  const ai = fakeDictionaryChannel("ai", async (input) => {
    calls += 1;
    return testDictionaryEntry(input.term, modelKey);
  });
  const channels = dictionaryChannelsFor(["ai"], [ai], { ai: { config: { modelIds: ["m1"] } } });
  await channels.load();
  const options: LookupWordOptions = {
    channels,
    resolveSavedModelRequest: async (modelId) => ({
      ok: true,
      modelId,
      modelKey,
      connection: {
        providerTypeId: "openai",
        api: "openai-responses",
        baseUrl: "https://api.example.com/v1",
        credential,
      },
    }),
  };
  const request = { term: "ephemeral", explanationLanguage: "zh" };
  const first = await lookupDictionaryChannel("ai", request, options);
  credential = "sk-b";
  const sameRoute = await lookupDictionaryChannel("ai", request, options);
  expect(calls).toBe(1);
  expect(sameRoute).toEqual(first);

  modelKey = "gpt-b";
  const changed = await lookupDictionaryChannel("ai", request, options);
  expect(calls).toBe(2);
  expect(changed).toEqual({ kind: "entry", entry: glossEntry("ephemeral", "gpt-b") });
});

test("dictionary compare: does not cache a local replacement, an error, or a cancellation", async () => {
  clearDictionaryCache();
  let gloss = "old book";
  let calls = 0;
  const local = fakeDictionaryChannel(
    "local",
    async (input) => {
      calls += 1;
      return testDictionaryEntry(input.term, gloss);
    },
    { ready: true },
    "on_device",
  );
  const channels = dictionaryChannelsFor(["local"], [local]);
  await channels.load();
  const request = { term: "ephemeral", explanationLanguage: "zh" };
  await lookupDictionaryChannel("local", request, { channels });
  gloss = "new book";
  const replaced = await lookupDictionaryChannel("local", request, { channels });
  expect(calls).toBe(2);
  expect(replaced).toEqual({ kind: "entry", entry: glossEntry("ephemeral", "new book") });

  let fail = true;
  let errors = 0;
  const ai = fakeDictionaryChannel("ai", async (input) => {
    errors += 1;
    if (fail) throw new DictionaryChannelError("network");
    return testDictionaryEntry(input.term, "recovered");
  });
  const aiChannels = dictionaryChannelsFor(["ai"], [ai]);
  await aiChannels.load();
  const failed = await lookupDictionaryChannel("ai", request, { channels: aiChannels });
  expect(failed).toEqual({ kind: "error", failure: "network" });
  fail = false;
  const recovered = await lookupDictionaryChannel("ai", request, { channels: aiChannels });
  expect(errors).toBe(2);
  expect(recovered).toEqual({ kind: "entry", entry: glossEntry("ephemeral", "recovered") });

  let underlying: AbortSignal | undefined;
  const gate = fakeDictionaryChannel("ai", async (input) => {
    underlying = input.signal;
    return new Promise<DictionaryLookupResult>((_resolve, reject) => {
      const cancel = () => reject(new DictionaryChannelError("cancelled"));
      if (input.signal?.aborted) {
        cancel();
        return;
      }
      input.signal?.addEventListener("abort", cancel, { once: true });
    });
  });
  const gated = dictionaryChannelsFor(["ai"], [gate]);
  await gated.load();
  const firstController = new AbortController();
  const secondController = new AbortController();
  const left = lookupDictionaryChannel("ai", request, {
    channels: gated,
    signal: firstController.signal,
  });
  const right = lookupDictionaryChannel("ai", request, {
    channels: gated,
    signal: secondController.signal,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  firstController.abort();
  expect(await left).toEqual({ kind: "cancelled" });
  expect(underlying?.aborted).toBe(false);
  secondController.abort();
  expect(underlying?.aborted).toBe(true);
  expect(await right).toEqual({ kind: "cancelled" });
});
