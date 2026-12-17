import { beforeEach, expect, test } from "nsh/test";
import { setLocale } from "nsh/i18n";
import type { HostServices } from "../../../../src/framework/integrations";
import { createLogger } from "../../../../src/services/log";
import type {
  LocalDictionaryRuntime,
  LocalLookup,
} from "../../../../src/platform/dictionary-native";
import {
  createLocalDictionaryChannel,
  mapLocalHit,
  type LocalDictionaryConfig,
} from "../../../../src/integrations/dictionary/channels/local";
import {
  fallbackPathKind,
  fileUriToPath,
  hasMdxExtension,
  parseDroppedUris,
  parsePathInput,
  sourceDirectory,
} from "../../../../src/integrations/dictionary/channels/local-paths";
import {
  DictionaryChannelError,
  type DictionaryLookupInput,
} from "../../../../src/integrations/dictionary/types";

beforeEach(() => {
  setLocale("en");
});

function makeRuntime(overrides: Partial<LocalDictionaryRuntime> = {}): LocalDictionaryRuntime {
  return {
    classifyLocalPaths: async (paths) =>
      paths.map((path) => (hasMdxExtension(path) ? "file" : "folder")),
    scanLocal: async () => ({ sources: [], errors: [] }),
    sourcesAvailable: async () => true,
    lookupLocal: async () => ({ hit: null, failure: null }),
    lookupInDictionary: async () => ({ hit: null, failure: null }),
    renderEntry: async () => ({
      html: "<p>entry</p>",
      oversize: false,
      skippedAssets: 0,
      assetsDropped: false,
    }),
    readPronunciation: async () => new Uint8Array(),
    readCover: async () => new Uint8Array(),
    pickLocalDirectory: async () => null,
    pickLocalFiles: async () => null,
    indexLocal: async () => ({ indexed: 0, skipped: 0, failed: 0 }),
    indexStatus: async () => [],
    ...overrides,
  };
}

function makeBinding(config: LocalDictionaryConfig) {
  return {
    enabled: true,
    configured: config.files.length + config.directories.length > 0,
    credentialRef: null,
    config,
  };
}

function makeHost(): HostServices {
  return {
    credential: null,
    models: {
      resolveSaved: async (modelId) => ({ ok: false, reason: `unused:${modelId}` }),
      generateText: async () => "",
      generateTextFromImage: async () => "",
    },
    log: createLogger("test/local-dictionary"),
  };
}

const INPUT: DictionaryLookupInput = { term: "css", explanationLanguage: "zh" };

function hit(value: LocalLookup): LocalLookup {
  return value;
}

test("local dictionary: config trims, deduplicates, and rejects malformed sources", () => {
  const channel = createLocalDictionaryChannel(makeRuntime());
  expect(channel.config.defaults()).toEqual({ directories: [], files: [], disabled: [] });
  expect(channel.config.parse(channel.config.defaults())).toEqual({
    directories: [],
    files: [],
    disabled: [],
  });
  expect(
    channel.config.parse({
      files: ["  /a.mdx ", "/a.mdx"],
      directories: [" /dicts "],
      ignored: true,
    }),
  ).toEqual({ directories: ["/dicts"], files: ["/a.mdx"], disabled: [] });
  expect(channel.config.parse({ files: [1] })).toBeNull();
  expect(channel.config.parse({ files: ["   "] })).toBeNull();
  expect(channel.config.parse({ directories: [{ path: "/d" }] })).toBeNull();
  expect(channel.config.parse({ recursive: "yes" })).toBeNull();
  expect(channel.config.parse({ directories: ["/d"], recursive: true })?.recursive).toBe(true);
  expect(channel.config.parse(null)).toBeNull();
  expect(channel.config.parse("sources")).toBeNull();

  const many = Array.from({ length: 33 }, (_, index) => `/d${index}.mdx`);
  expect(channel.config.parse({ files: many.slice(0, 32) })).not.toBeNull();
  expect(channel.config.parse({ files: many })).toBeNull();
  expect(channel.credential).toBeNull();
  expect(channel.id).toBe("local");
});

test("local dictionary: describe and readiness follow the configured sources", async () => {
  let available = true;
  const channel = createLocalDictionaryChannel(
    makeRuntime({
      sourcesAvailable: async () => available,
    }),
  );
  const host = makeHost();

  expect(channel.describe(makeBinding({ directories: [], files: [] }))).toBe("Not configured");
  expect(channel.describe(makeBinding({ directories: ["/dicts"], files: ["/a.mdx"] }))).toBe(
    "2 sources",
  );
  expect(await channel.readiness(makeBinding({ directories: [], files: [] }), host)).toEqual({
    ready: false,
    reason: "unconfigured",
  });

  available = false;
  expect(
    await channel.readiness(makeBinding({ directories: ["/dicts"], files: [] }), host),
  ).toEqual({ ready: false, reason: "unconfigured" });

  available = true;
  expect(
    await channel.readiness(makeBinding({ directories: ["/dicts"], files: [] }), host),
  ).toEqual({ ready: true });

  const failing = createLocalDictionaryChannel(
    makeRuntime({
      sourcesAvailable: async () => {
        throw new Error("io");
      },
    }),
  );
  expect(
    await failing.readiness(makeBinding({ directories: ["/dicts"], files: [] }), host),
  ).toEqual({ ready: false, reason: "unconfigured" });
});

test("local dictionary: finds a nested hit only when the saved option includes subfolders", async () => {
  const host = makeHost();
  const channel = createLocalDictionaryChannel(
    makeRuntime({
      sourcesAvailable: async (_files, _folders, recursive) => recursive,
      lookupLocal: async (_term, _files, _folders, _disabled, recursive) => ({
        hit: recursive
          ? {
              entry: { term: "css", phonetics: [], senses: [] },
              fullEntry: { dictionary: "nested", term: "css", title: "Nested dictionary" },
            }
          : null,
      }),
    }),
  );
  const shallow = makeBinding({ directories: ["/dicts"], files: [] });
  expect(await channel.readiness(shallow, host)).toMatchObject({ ready: false });
  expect(await channel.execute(shallow, INPUT, host)).toMatchObject({ kind: "not_found" });

  const recursive = makeBinding({ ...shallow.config, recursive: true });
  expect(await channel.readiness(recursive, host)).toMatchObject({ ready: true });
  expect(await channel.execute(recursive, INPUT, host)).toMatchObject({
    kind: "entry",
    entry: { fullEntry: { title: "Nested dictionary" } },
  });
});

test("local dictionary: removing the last source leaves a valid empty configuration", async () => {
  const channel = createLocalDictionaryChannel(makeRuntime());
  const config = channel.config.parse({ directories: [], files: [], recursive: true });
  expect(config).toMatchObject({ directories: [], files: [], recursive: true });
  expect(await channel.readiness(makeBinding(config!), makeHost())).toMatchObject({ ready: false });
});

test("local dictionary: forwards lookup priority and disabled sources", async () => {
  const host = makeHost();
  let skipped: string[] = [];
  let ranked: string[] = [];
  const channel = createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async (_term, _files, _directories, disabled, _recursive, priority) => {
        skipped = disabled;
        ranked = priority;
        return {
          hits: [
            {
              entry: {
                term: "css",
                phonetics: [],
                senses: [{ partOfSpeech: "", glosses: ["one"] }],
              },
              fullEntry: { dictionary: "a", term: "css", title: "A" },
            },
            {
              entry: {
                term: "css",
                phonetics: [],
                senses: [{ partOfSpeech: "", glosses: ["two"] }],
              },
              fullEntry: { dictionary: "b", term: "css", title: "B" },
            },
          ],
          failure: null,
        };
      },
    }),
  );
  const result = await channel.execute(
    makeBinding({
      directories: ["/d"],
      files: [],
      disabled: ["/off.mdx"],
      priority: ["/d/first.mdx"],
    }),
    INPUT,
    host,
  );
  expect(skipped).toEqual(["/off.mdx"]);
  expect(ranked).toEqual(["/d/first.mdx"]);
  expect(result).toMatchObject({
    kind: "entry",
    entries: [{ fullEntry: { title: "A" } }, { fullEntry: { title: "B" } }],
  });
});

test("local dictionary: keeps the book id and title when the html reference is absent", () => {
  const entry = mapLocalHit({
    entry: {
      term: "css",
      phonetics: [],
      senses: [{ partOfSpeech: "n.", glosses: ["style"] }],
    },
    sourceId: "book-a",
    sourceTitle: "Book A",
    fullEntry: { dictionary: "render-token", term: "css", title: "Render title" },
  });
  expect(entry.sourceId).toBe("book-a");
  expect(entry.sourceTitle).toBe("Book A");

  const summaryOnly = mapLocalHit({
    entry: {
      term: "css",
      phonetics: [],
      senses: [{ partOfSpeech: "n.", glosses: ["style"] }],
    },
    sourceId: "book-a",
    sourceTitle: "Book A",
  });
  expect(summaryOnly.fullEntry).toBeUndefined();
  expect(summaryOnly.sourceId).toBe("book-a");
  expect(summaryOnly.sourceTitle).toBe("Book A");
});

test("local dictionary: maps native hits, misses, and reader failures", async () => {
  const host = makeHost();
  const hitChannel = createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async () =>
        hit({
          hit: {
            entry: {
              term: "css",
              phonetics: [{ label: "", ipa: "/ˌsiː ɛs ˈɛs/" }],
              senses: [{ partOfSpeech: "n.", glosses: ["green", "red"] }],
            },
            fullEntry: { dictionary: "source-1", term: "css" },
          },
          failure: null,
        }),
    }),
  );
  expect(
    await hitChannel.execute(makeBinding({ directories: ["/d"], files: [] }), INPUT, host),
  ).toEqual({
    kind: "entry",
    entry: {
      found: true,
      term: "css",
      phonetics: [{ label: "", ipa: "/ˌsiː ɛs ˈɛs/" }],
      senses: [{ partOfSpeech: "n.", glosses: ["green", "red"] }],
      fullEntry: { dictionary: "source-1", term: "css" },
    },
    entries: [
      {
        found: true,
        term: "css",
        phonetics: [{ label: "", ipa: "/ˌsiː ɛs ˈɛs/" }],
        senses: [{ partOfSpeech: "n.", glosses: ["green", "red"] }],
        fullEntry: { dictionary: "source-1", term: "css" },
      },
    ],
  });

  const missChannel = createLocalDictionaryChannel(makeRuntime());
  expect(
    await missChannel.execute(makeBinding({ directories: ["/d"], files: [] }), INPUT, host),
  ).toEqual({ kind: "not_found", term: "css" });

  const failed = await createLocalDictionaryChannel(
    makeRuntime({ lookupLocal: async () => ({ hit: null, failure: "corrupt" }) }),
  )
    .execute(makeBinding({ directories: ["/d"], files: [] }), INPUT, host)
    .catch((error) => error);
  expect(failed instanceof DictionaryChannelError).toBe(true);
  expect((failed as DictionaryChannelError).failure).toBe("invalid_response");

  const unconfigured = await createLocalDictionaryChannel(
    makeRuntime({ lookupLocal: async () => ({ hit: null, failure: "unconfigured" }) }),
  )
    .execute(makeBinding({ directories: ["/d"], files: [] }), INPUT, host)
    .catch((error) => error);
  expect((unconfigured as DictionaryChannelError).failure).toBe("unconfigured");

  const thrown = await createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async () => {
        throw new Error("native failed");
      },
    }),
  )
    .execute(makeBinding({ directories: ["/d"], files: [] }), INPUT, host)
    .catch((error) => error);
  expect((thrown as DictionaryChannelError).failure).toBe("invalid_response");
});

test("local dictionary: cancellation is not a miss and skips the native result", async () => {
  const host = makeHost();
  const controller = new AbortController();
  controller.abort();
  let called = false;
  const channel = createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async () => {
        called = true;
        return { hit: null, failure: null };
      },
    }),
  );
  const before = await channel
    .execute(
      makeBinding({ directories: ["/d"], files: [] }),
      { ...INPUT, signal: controller.signal },
      host,
    )
    .catch((error) => error);
  expect((before as DictionaryChannelError).failure).toBe("cancelled");
  expect(called).toBe(false);

  const during = new AbortController();
  const late = createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async () => {
        during.abort();
        return { hit: null, failure: null };
      },
    }),
  );
  const result = await late
    .execute(
      makeBinding({ directories: ["/d"], files: [] }),
      { ...INPUT, signal: during.signal },
      host,
    )
    .catch((error) => error);
  expect((result as DictionaryChannelError).failure).toBe("cancelled");
});

test("local dictionary: an index-pending lookup starts one background build", async () => {
  const host = makeHost();
  let pending = true;
  let builds = 0;
  let release: (() => void) | undefined;
  const channel = createLocalDictionaryChannel(
    makeRuntime({
      lookupLocal: async () => ({
        hit: {
          entry: { term: "css", phonetics: [], senses: [{ partOfSpeech: "", glosses: ["green"] }] },
          fullEntry: { dictionary: "source-1", term: "css" },
        },
        failure: null,
        indexPending: pending,
      }),
      indexLocal: async () => {
        builds += 1;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { indexed: 1, skipped: 0, failed: 0 };
      },
    }),
  );
  const binding = makeBinding({ directories: ["/d"], files: [] });

  expect((await channel.execute(binding, INPUT, host)).kind).toBe("entry");
  expect((await channel.execute(binding, INPUT, host)).kind).toBe("entry");
  expect(builds).toBe(1);
  release?.();
  await new Promise((resolve) => setTimeout(resolve, 0));

  pending = false;
  await channel.execute(binding, INPUT, host);
  expect(builds).toBe(1);
});

test("local dictionary: path helpers parse file URIs, Explorer quotes, multi-line text, and fallback kinds", () => {
  expect(hasMdxExtension("dict.mdx")).toBe(true);
  expect(hasMdxExtension("DICT.MDX ")).toBe(true);
  expect(hasMdxExtension("dict.mdd")).toBe(false);

  expect(fallbackPathKind("C:\\dicts\\a.mdx")).toBe("file");
  expect(fallbackPathKind("C:\\dicts")).toBe("folder");

  expect(fileUriToPath("file:///C:/Users/My%20Dicts/%E8%AF%8D%E5%85%B8.mdx")).toBe(
    "C:\\Users\\My Dicts\\词典.mdx",
  );
  expect(fileUriToPath("file://localhost/C:/Dicts")).toBe("C:\\Dicts");
  expect(fileUriToPath("file://server/share/My%20Dicts/a.mdx")).toBe(
    "\\\\server\\share\\My Dicts\\a.mdx",
  );
  expect(fileUriToPath("file:///dicts")).toBe("/dicts");
  expect(fileUriToPath("https://example.com/a.mdx")).toBeNull();
  expect(fileUriToPath("file:///C:/%ZZ")).toBeNull();

  expect(
    parsePathInput(
      '  "C:\\My Dicts\\a.mdx" \r\n \'E:\\dict\'\nfile:///dicts\n"C:\\My Dicts\\a.mdx" ',
    ),
  ).toEqual(["C:\\My Dicts\\a.mdx", "E:\\dict", "/dicts"]);

  expect(
    parseDroppedUris([
      "file:///C:/Dicts/one.mdx",
      "file:///C:/Dicts/one.mdx",
      "https://ignored.test/foo",
      "/dicts",
    ]),
  ).toEqual(["C:\\Dicts\\one.mdx", "/dicts"]);
});

test("local dictionary: a source opens its folder, or the folder that holds an MDX file", () => {
  expect(sourceDirectory("folder", "  E:\\czllo\\Document\\dict  ")).toBe(
    "E:\\czllo\\Document\\dict",
  );
  expect(sourceDirectory("file", "C:\\Users\\czllo\\OneDrive\\文档\\dicts\\MOJi辞书.mdx")).toBe(
    "C:\\Users\\czllo\\OneDrive\\文档\\dicts",
  );
  expect(sourceDirectory("file", "/picked/one.mdx")).toBe("/picked");
  expect(sourceDirectory("file", "C:/Dicts/one.mdx")).toBe("C:/Dicts");
  expect(sourceDirectory("file", "C:\\one.mdx")).toBe("C:\\");
  expect(sourceDirectory("file", "\\\\server\\share\\a.mdx")).toBe("\\\\server\\share");
  expect(sourceDirectory("file", "MOJi辞书.mdx")).toBeNull();
  expect(sourceDirectory("file", "/one.mdx")).toBeNull();
  expect(sourceDirectory("folder", "   ")).toBeNull();
});
