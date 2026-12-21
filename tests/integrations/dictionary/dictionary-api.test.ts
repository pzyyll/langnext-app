import { beforeEach, expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import { formatDictionaryAnkiNote } from "../../../src/features/dictionary/anki-format";
import {
  DictionaryChannelError,
  dictionaryApiChannel,
  dictionaryChannelDefinitions,
  type DictionaryApiConfig,
  type DictionaryLookupInput,
} from "../../../src/integrations/dictionary";
import type { HostServices } from "../../../src/framework/integrations";
import type { FetchLike, HttpRequestInit, HttpResponseLike } from "../../../src/services/http";
import { createLogger } from "../../../src/services/log";

interface RecordedCall {
  url: string;
  init: HttpRequestInit;
}

function makeBinding(config: Partial<DictionaryApiConfig>) {
  return {
    enabled: true,
    configured: true,
    credentialRef: null,
    config: {
      api: config.api ?? "v2",
      baseUrl: config.baseUrl ?? "https://api.opendictionary.dev",
    },
  };
}

function makeHost(fetchImpl: FetchLike): HostServices {
  return {
    credential: null,
    models: {
      resolveSaved: async () => ({ ok: false, reason: "unused" }),
      generateText: async () => "",
      generateTextFromImage: async () => "",
    },
    fetchImpl,
    log: createLogger("test/dictionary-api"),
  };
}

function jsonResponse(body: unknown, status = 200): HttpResponseLike {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const HELLO_INPUT: DictionaryLookupInput = {
  term: "Hello",
  explanationLanguage: "zh-CN",
  sourceLanguage: "en",
};

const V2_HELLO_FIXTURE = [
  {
    word: "hello",
    origin: "early 19th century: variant of earlier hollo",
    phonetics: [
      {
        text: "/həˈləʊ/",
        audio:
          "https://upload.wikimedia.org/wikipedia/commons/transcoded/9/9f/En-uk-hello.ogg/En-uk-hello.ogg.mp3",
        sourceUrl: "https://commons.wikimedia.org/w/index.php?curid=9021983",
        license: {
          name: "BY-SA 3.0",
          url: "https://creativecommons.org/licenses/by-sa/3.0",
        },
      },
      {
        text: "/hɛˈloʊ/",
        audio: "",
      },
    ],
    meanings: [
      {
        partOfSpeech: "interjection",
        definitions: [
          {
            definition:
              "A greeting (salutation) said when meeting someone or acknowledging someone's arrival or presence.",
            example: "Hello, everyone.",
            synonyms: ["hi"],
            antonyms: ["goodbye"],
          },
          {
            definition: "A greeting used when answering the telephone.",
            example: "Hello? How may I help you?",
          },
        ],
        synonyms: ["greetings"],
        antonyms: ["bye"],
      },
    ],
    license: {
      name: "CC BY-SA 4.0",
      url: "https://creativecommons.org/licenses/by-sa/4.0/",
    },
    sourceUrls: ["https://en.wiktionary.org/wiki/hello"],
  },
];

beforeEach(() => {
  setLocale("en");
});

test("dictionary-api: config defaults and parse normalize the origin and reject invalid values", () => {
  expect(dictionaryApiChannel.config.defaults()).toEqual({
    api: "v2",
    baseUrl: "https://api.opendictionary.dev",
  });
  expect(
    dictionaryApiChannel.config.parse({ api: "v2", baseUrl: "https://api.opendictionary.dev/" }),
  ).toEqual({
    api: "v2",
    baseUrl: "https://api.opendictionary.dev",
  });
  expect(
    dictionaryApiChannel.config.parse({ api: "v3", baseUrl: "https://api.dictionaryapi.dev" }),
  ).toEqual({
    api: "v3",
    baseUrl: "https://api.dictionaryapi.dev",
  });
  expect(dictionaryApiChannel.config.parse({ api: "v2" })).toEqual({
    api: "v2",
    baseUrl: "https://api.opendictionary.dev",
  });
  expect(dictionaryApiChannel.config.parse({ api: "v1" })).toBeNull();
  expect(
    dictionaryApiChannel.config.parse({
      api: "v2",
      baseUrl: "https://api.dictionaryapi.dev/api/v2/entries/en",
    }),
  ).toBeNull();
  expect(dictionaryApiChannel.config.parse({ api: "v2", baseUrl: "file:///tmp" })).toBeNull();
  expect(
    dictionaryApiChannel.config.parse({
      api: "v2",
      baseUrl: "https://user:pass@api.opendictionary.dev",
    }),
  ).toBeNull();
  expect(
    dictionaryApiChannel.config.parse({
      api: "v2",
      baseUrl: "https://api.opendictionary.dev?a=1",
    }),
  ).toBeNull();
  expect(
    dictionaryApiChannel.config.parse({
      api: "v2",
      baseUrl: "https://api.opendictionary.dev#frag",
    }),
  ).toBeNull();
  expect(dictionaryApiChannel.config.parse({})).toBeNull();
  expect(dictionaryApiChannel.config.parse(null)).toBeNull();
});

test("dictionary-api: describe, failureKey, metadata, and registry registration", () => {
  expect(
    dictionaryApiChannel.describe({
      enabled: true,
      configured: true,
      credentialRef: null,
      config: { api: "v2", baseUrl: "https://api.opendictionary.dev" },
    }),
  ).toBe("Dictionary API v2");
  expect(
    dictionaryApiChannel.describe({
      enabled: true,
      configured: true,
      credentialRef: null,
      config: { api: "v2", baseUrl: "https://api.dictionaryapi.dev" },
    }),
  ).toBe("Dictionary API v2 · api.dictionaryapi.dev");
  expect(
    dictionaryApiChannel.describe({
      enabled: true,
      configured: true,
      credentialRef: null,
      config: { api: "v3", baseUrl: "https://api.opendictionary.dev" },
    }),
  ).toBe("Open Dictionary v3");

  expect(dictionaryApiChannel.failureKey("unsupported")).toBe("dictionary.error.englishOnly");
  expect(dictionaryApiChannel.failureKey("network")).toBe("dictionary.error.network");
  expect(dictionaryApiChannel.failureKey("mystery")).toBeNull();

  expect(dictionaryApiChannel.credential).toBeNull();
  expect(dictionaryApiChannel.settingsSave).toBe("automatic");
  expect(dictionaryApiChannel.dictionaryExecution).toBe("on_demand");
  expect(dictionaryChannelDefinitions.some((def) => def.id === "dictionary-api")).toBe(true);
});

test("dictionary-api v2: requests the normalized route, sends User-Agent, and omits context", async () => {
  const calls: RecordedCall[] = [];
  const host = makeHost(async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(V2_HELLO_FIXTURE);
  });

  await dictionaryApiChannel.execute(
    makeBinding({ api: "v2" }),
    { ...HELLO_INPUT, contextSentence: "Hello, secret context sentence." },
    host,
  );
  await dictionaryApiChannel.execute(
    makeBinding({ api: "v2", baseUrl: "https://api.dictionaryapi.dev" }),
    HELLO_INPUT,
    host,
  );

  expect(calls).toHaveLength(2);
  expect(calls[0]!.url).toBe("https://api.opendictionary.dev/api/v2/entries/en/hello");
  expect(calls[0]!.init.method).toBe("GET");
  expect(calls[0]!.init.headers["User-Agent"]).toBe("Langnext Dictionary API");
  expect(calls[0]!.url).not.toContain("secret");
  expect(calls[0]!.url).not.toContain("context");
  expect(calls[1]!.url).toBe("https://api.dictionaryapi.dev/api/v2/entries/en/hello");
  expect(calls[1]!.init.method).toBe("GET");
});

test("dictionary-api v2: maps every phonetic, sense, relation, origin, license, and entry", async () => {
  const host = makeHost(async () => jsonResponse(V2_HELLO_FIXTURE));
  const result = await dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, host);

  expect(result.kind).toBe("entry");
  if (result.kind !== "entry") return;
  expect(result.entries).toBeUndefined();
  expect(result.entry.term).toBe("hello");
  expect(result.entry.etymology).toBe("early 19th century: variant of earlier hollo");
  expect(result.entry.licenseName).toBe("CC BY-SA 4.0");
  expect(result.entry.sourceUrls).toEqual(["https://en.wiktionary.org/wiki/hello"]);
  expect(result.entry.phonetics).toEqual([
    {
      label: "",
      ipa: "/həˈləʊ/",
      audioUrl:
        "https://upload.wikimedia.org/wikipedia/commons/transcoded/9/9f/En-uk-hello.ogg/En-uk-hello.ogg.mp3",
      audioSourceUrl: "https://commons.wikimedia.org/w/index.php?curid=9021983",
      audioLicense: "BY-SA 3.0",
    },
    {
      label: "",
      ipa: "/hɛˈloʊ/",
    },
  ]);
  expect(result.entry.senses).toEqual([
    {
      partOfSpeech: "interjection",
      glosses: [
        "A greeting (salutation) said when meeting someone or acknowledging someone's arrival or presence.",
      ],
      example: "Hello, everyone.",
    },
    {
      partOfSpeech: "interjection",
      glosses: ["A greeting used when answering the telephone."],
      example: "Hello? How may I help you?",
    },
  ]);
  expect(result.entry.synonyms).toEqual(["greetings", "hi"]);
  expect(result.entry.antonyms).toEqual(["bye", "goodbye"]);

  const twoEntriesHost = makeHost(async () =>
    jsonResponse([
      V2_HELLO_FIXTURE[0],
      {
        word: "hello-two",
        meanings: [
          {
            partOfSpeech: "noun",
            definitions: [{ definition: "A second entry gloss." }],
          },
        ],
      },
    ]),
  );
  const multi = await dictionaryApiChannel.execute(
    makeBinding({ api: "v2" }),
    HELLO_INPUT,
    twoEntriesHost,
  );
  expect(multi.kind).toBe("entry");
  if (multi.kind !== "entry") return;
  expect(multi.entries).toHaveLength(2);
  expect(multi.entries?.[1]?.term).toBe("hello-two");
  expect(multi.entries?.[1]?.senses[0]?.glosses[0]).toBe("A second entry gloss.");
});

test("dictionary-api v2: classifies 404, 429, 500, network errors, invalid JSON, and caller abort", async () => {
  const notFoundHost = makeHost(async () => ({
    ok: false,
    status: 404,
    json: async () => {
      throw new Error("not json");
    },
    text: async () => {
      throw new Error("body rejected");
    },
  }));
  expect(
    await dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, notFoundHost),
  ).toEqual({
    kind: "not_found",
    term: "hello",
  });

  const rateLimitHost = makeHost(async () => jsonResponse({}, 429));
  await expect(
    dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, rateLimitHost),
  ).rejects.toMatchObject({ failure: "rate_limit" });

  const serverErrorHost = makeHost(async () => jsonResponse({}, 500));
  await expect(
    dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, serverErrorHost),
  ).rejects.toMatchObject({ failure: "network" });

  const typeErrorHost = makeHost(async () => {
    throw new TypeError("connection failed");
  });
  await expect(
    dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, typeErrorHost),
  ).rejects.toMatchObject({ failure: "network" });

  const unexpectedHost = makeHost(async () => jsonResponse({ unexpected: true }));
  await expect(
    dictionaryApiChannel.execute(makeBinding({ api: "v2" }), HELLO_INPUT, unexpectedHost),
  ).rejects.toMatchObject({ failure: "invalid_response" });

  const controller = new AbortController();
  controller.abort();
  let fetchCalled = false;
  const abortHost = makeHost(async () => {
    fetchCalled = true;
    return jsonResponse(V2_HELLO_FIXTURE);
  });
  let caught: unknown = null;
  try {
    await dictionaryApiChannel.execute(
      makeBinding({ api: "v2" }),
      { ...HELLO_INPUT, signal: controller.signal },
      abortHost,
    );
  } catch (error) {
    caught = error;
  }
  expect(caught instanceof DictionaryChannelError).toBe(true);
  expect((caught as DictionaryChannelError).failure).toBe("cancelled");
  expect(fetchCalled).toBe(false);
});

const V3_RELATION_FIXTURE = {
  synonyms: [{ word: "hi", tags: ["informal"], sense: "greeting" }],
  antonyms: [{ word: "goodbye" }],
  hypernyms: [{ word: "salutation" }],
  hyponyms: [{ word: "howdy" }],
  meronyms: [{ word: "wave" }],
  holonyms: [{ word: "conversation" }],
  troponyms: [{ word: "hail" }],
  coordinateTerms: [{ word: "bye" }],
  related: [{ word: "hollo" }],
  derived: [{ word: "hello girl" }],
};

const V3_ENTRIES_FIXTURE = {
  word: "hello",
  entries: [
    {
      word: "hello",
      etymologyNumber: 1,
      etymology: "First attested in 1826. From holla, hollo (attested 1588).",
      pronunciations: [
        { ipa: "/həˈləʊ/", accents: ["UK"], tags: ["RP"], note: "common greeting" },
        { enpr: "hĕ-lōʹ", accents: ["US"] },
      ],
      audio: [
        {
          file: "En-uk-hello.ogg",
          mp3Url: "https://example.org/hello.mp3",
          oggUrl: "https://example.org/hello.ogg",
          accents: ["UK"],
          tags: ["studio"],
          sourceUrl: "https://commons.wikimedia.org/wiki/File:En-uk-hello.ogg",
          license: { name: "CC BY 3.0 US", url: "https://creativecommons.org/licenses/by/3.0/us/" },
          author: "Judith Franck",
        },
      ],
      rhymes: ["-ɛləʊ", "-əʊ"],
      homophones: ["hallow"],
      hyphenation: ["hel", "lo"],
      wikipedia: ["Thomas Edison"],
      partsOfSpeech: [
        {
          partOfSpeech: "interjection",
          headword: "hello",
          forms: [{ form: "hullo", tags: ["UK", "alternative"] }],
          relations: V3_RELATION_FIXTURE,
          senses: [
            {
              definition: "A greeting said when meeting someone.",
              parentDefinitions: ["An expression of welcome."],
              tags: ["polite"],
              topics: ["greetings"],
              qualifier: "general",
              examples: [
                { text: "Hello, everyone.", type: "example" },
                {
                  text: "Hello, old friend.",
                  type: "quotation",
                  reference: "1890, Example Novel, chapter 1",
                  translation: "你好，老朋友。",
                },
              ],
              relations: { synonyms: [{ word: "hey" }] },
              formOf: [{ word: "hollo", sense: "earlier spelling" }],
              altOf: [{ word: "hallo", sense: "variant" }],
            },
          ],
        },
        {
          partOfSpeech: "noun",
          headword: "hello",
          forms: [{ form: "hellos", tags: ["plural"] }],
          senses: [{ definition: "The utterance of the word hello." }],
        },
      ],
    },
    {
      word: "hello",
      etymologyNumber: 2,
      etymology: "A second distinct etymology.",
      partsOfSpeech: [
        {
          partOfSpeech: "verb",
          senses: [{ definition: "To greet with hello." }],
        },
      ],
    },
  ],
  license: {
    name: "CC BY-SA 4.0",
    url: "https://creativecommons.org/licenses/by-sa/4.0/",
  },
  sourceUrls: ["https://en.wiktionary.org/wiki/hello"],
  undocumentedNoise: "should-not-be-kept",
};

function makeV3TranslationsFixture(count = 30) {
  return {
    word: "hello",
    translations: Array.from({ length: count }, (_, index) => ({
      word: "hello",
      partOfSpeech: "interjection",
      language: `Language ${index + 1}`,
      languageCode: `l${index + 1}`,
      translation: index === 0 ? "こんにちは" : `term-${index + 1}`,
      sense: "greeting",
      roman: index === 0 ? "konnichiwa" : `roman-${index + 1}`,
      tags: ["polite"],
      note: `note-${index + 1}`,
    })),
  };
}

test("dictionary-api v3: fetches entries and translations and keeps every documented field", async () => {
  const calls: RecordedCall[] = [];
  const host = makeHost(async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/translations/")) return jsonResponse(makeV3TranslationsFixture(30));
    return jsonResponse(V3_ENTRIES_FIXTURE);
  });

  const result = await dictionaryApiChannel.execute(makeBinding({ api: "v3" }), HELLO_INPUT, host);

  expect(calls.map((call) => call.url).sort()).toEqual([
    "https://api.opendictionary.dev/api/v3/entries/en/hello",
    "https://api.opendictionary.dev/api/v3/translations/en/hello",
  ]);
  expect(result.kind).toBe("entry");
  if (result.kind !== "entry") return;

  expect(result.entry.term).toBe("hello");
  expect(result.entry.phonetics).toEqual([{ label: "UK", ipa: "/həˈləʊ/" }]);
  expect(result.entry.senses.map((sense) => sense.glosses[0])).toEqual([
    "A greeting said when meeting someone.",
    "The utterance of the word hello.",
    "To greet with hello.",
  ]);
  expect(result.entry.licenseName).toBe("CC BY-SA 4.0");

  const doc = result.entry.apiDocument;
  expect(doc).toBeDefined();
  expect(doc?.entries).toHaveLength(2);
  expect(doc?.entries[0]?.etymologyNumber).toBe(1);
  expect(doc?.entries[1]?.etymologyNumber).toBe(2);
  expect(doc?.entries[0]?.pronunciations).toEqual(V3_ENTRIES_FIXTURE.entries[0]!.pronunciations);
  expect(doc?.entries[0]?.audio).toEqual(V3_ENTRIES_FIXTURE.entries[0]!.audio);
  expect(doc?.entries[0]?.rhymes).toEqual(["-ɛləʊ", "-əʊ"]);
  expect(doc?.entries[0]?.homophones).toEqual(["hallow"]);
  expect(doc?.entries[0]?.hyphenation).toEqual(["hel", "lo"]);
  expect(doc?.entries[0]?.wikipedia).toEqual(["Thomas Edison"]);
  expect(doc?.entries[0]?.partsOfSpeech).toHaveLength(2);
  expect(doc?.entries[0]?.partsOfSpeech[0]?.headword).toBe("hello");
  expect(doc?.entries[0]?.partsOfSpeech[0]?.forms).toEqual([
    { form: "hullo", tags: ["UK", "alternative"] },
  ]);
  expect(doc?.entries[0]?.partsOfSpeech[0]?.relations).toEqual(V3_RELATION_FIXTURE);
  expect(doc?.entries[0]?.partsOfSpeech[0]?.senses[0]).toEqual(
    V3_ENTRIES_FIXTURE.entries[0]!.partsOfSpeech[0]!.senses[0],
  );
  expect(doc?.translations).toHaveLength(30);
  expect(doc?.translations?.[0]).toEqual({
    word: "hello",
    partOfSpeech: "interjection",
    language: "Language 1",
    languageCode: "l1",
    translation: "こんにちは",
    sense: "greeting",
    roman: "konnichiwa",
    tags: ["polite"],
    note: "note-1",
  });
  expect(doc?.license).toEqual(V3_ENTRIES_FIXTURE.license);
  expect(doc?.sourceUrls).toEqual(["https://en.wiktionary.org/wiki/hello"]);
  expect("undocumentedNoise" in (doc as unknown as Record<string, unknown>)).toBe(false);
});

test("dictionary-api v3: handles translations 404, entries 404, apostrophes, English-only guard, and timeouts", async () => {
  const missingTranslationsHost = makeHost(async (url) =>
    url.includes("/translations/") ? jsonResponse({}, 404) : jsonResponse(V3_ENTRIES_FIXTURE),
  );
  const partial = await dictionaryApiChannel.execute(
    makeBinding({ api: "v3" }),
    HELLO_INPUT,
    missingTranslationsHost,
  );
  expect(partial.kind).toBe("entry");
  if (partial.kind === "entry") {
    expect(partial.entry.apiDocument?.translations).toEqual([]);
  }

  const missingEntriesHost = makeHost(async (url) => {
    if (url.includes("/translations/")) {
      return {
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("should not be required");
        },
        text: async () => {
          throw new Error("should not be required");
        },
      };
    }
    return jsonResponse({}, 404);
  });
  expect(
    await dictionaryApiChannel.execute(makeBinding({ api: "v3" }), HELLO_INPUT, missingEntriesHost),
  ).toEqual({ kind: "not_found", term: "hello" });

  const apostropheUrls: string[] = [];
  const apostropheHost = makeHost(async (url) => {
    apostropheUrls.push(url);
    return url.includes("/translations/")
      ? jsonResponse({ word: "don't", translations: [] })
      : jsonResponse({
          word: "don't",
          entries: [
            {
              word: "don't",
              partsOfSpeech: [{ partOfSpeech: "contraction", senses: [{ definition: "do not" }] }],
            },
          ],
        });
  });
  await dictionaryApiChannel.execute(
    makeBinding({ api: "v3" }),
    {
      term: "don\u2019t",
      explanationLanguage: "zh-CN",
      sourceLanguage: "en-GB" as DictionaryLookupInput["sourceLanguage"],
    },
    apostropheHost,
  );
  expect(apostropheUrls.sort()).toEqual([
    "https://api.opendictionary.dev/api/v3/entries/en/don't",
    "https://api.opendictionary.dev/api/v3/translations/en/don't",
  ]);

  let guardCalls = 0;
  const guardHost = makeHost(async (url) => {
    guardCalls += 1;
    if (url.includes("/translations/")) return jsonResponse({ word: "hello", translations: [] });
    return jsonResponse(url.includes("/api/v2/") ? V2_HELLO_FIXTURE : V3_ENTRIES_FIXTURE);
  });
  await expect(
    dictionaryApiChannel.execute(
      makeBinding({ api: "v3" }),
      { term: "你好", explanationLanguage: "en", sourceLanguage: "auto" },
      guardHost,
    ),
  ).rejects.toMatchObject({ failure: "unsupported" });
  await expect(
    dictionaryApiChannel.execute(
      makeBinding({ api: "v2" }),
      {
        term: "hello",
        explanationLanguage: "zh-CN",
        sourceLanguage: "zh-CN" as DictionaryLookupInput["sourceLanguage"],
      },
      guardHost,
    ),
  ).rejects.toMatchObject({ failure: "unsupported" });
  expect(guardCalls).toBe(0);

  // `auto` and omitted `sourceLanguage` still request English words.
  await dictionaryApiChannel.execute(
    makeBinding({ api: "v2" }),
    { term: "hello", explanationLanguage: "zh-CN", sourceLanguage: "auto" },
    guardHost,
  );
  await dictionaryApiChannel.execute(
    makeBinding({ api: "v2" }),
    { term: "hello", explanationLanguage: "zh-CN" },
    guardHost,
  );
  expect(guardCalls).toBe(2);

  const timeoutHost = makeHost(
    async (_url, init) =>
      new Promise<HttpResponseLike>((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  await expect(
    dictionaryApiChannel.execute(
      makeBinding({ api: "v2" }),
      { ...HELLO_INPUT, timeoutMs: 20 },
      timeoutHost,
    ),
  ).rejects.toMatchObject({ failure: "timeout" });
});

test("dictionary-api: Anki note appends the dictionary license line and omits v3 translations", () => {
  const note = formatDictionaryAnkiNote({
    found: true,
    term: "hello",
    phonetics: [{ label: "UK", ipa: "/həˈləʊ/" }],
    senses: [{ partOfSpeech: "interjection", glosses: ["A greeting."] }],
    licenseName: "CC BY-SA 4.0",
    apiDocument: {
      word: "hello",
      entries: [],
      translations: [{ language: "Japanese", translation: "こんにちは", roman: "konnichiwa" }],
      license: { name: "CC BY-SA 4.0" },
    },
  });

  expect(note.sourceText).toBe("hello");
  expect(note.translatedText.endsWith("CC BY-SA 4.0")).toBe(true);
  expect(note.translatedText).not.toContain("こんにちは");
  expect(note.translatedText).not.toContain("konnichiwa");
});
