import { expect, open, test } from "nsh/test";

const APP_ENTRY = "./__tests__/dictionary-api-entry-app.tsx";

test("dictionary-api entry: renders every populated v3 and v2 field, hides empty sections, and wires actions", async () => {
  const app = await open(APP_ENTRY, {
    width: 960,
    height: 1600,
    platform: "windows",
    storage: { "settings.language": "en", "settings.appearance": "light" },
  });

  await app.waitFor("id:pane-v3-full");
  await app.waitFor("id:pane-v2-full");

  const fullText = app.texts().join(" ");

  for (const expected of [
    "Etymology 1",
    "Etymology 2",
    "First attested in 1826",
    "Second etymology origin",
    "/həˈləʊ/",
    "hĕ-lōʹ",
    "Judith Franck",
    "CC BY 3.0 US",
    "-ɛləʊ",
    "hallow",
    "hel·lo",
    "Thomas Edison",
    "hello-head",
    "hullo",
    "UK, alternative",
    "polite",
    "greetings",
    "general",
    "An expression of welcome.",
    "Hello, everyone.",
    "Hello, old friend.",
    "1890, Example Novel",
    "你好，老朋友。",
    "Synonyms",
    "Antonyms",
    "Hypernyms",
    "Hyponyms",
    "Meronyms",
    "Holonyms",
    "Troponyms",
    "Coordinate terms",
    "Related",
    "Derived",
    "hello girl",
    "Translations",
    "Japanese",
    "こんにちは",
    "konnichiwa",
    "daytime greeting",
    "early 19th century: variant of hollo",
    "BY-SA 3.0",
    "En-uk-hello.ogg",
    "En-au-hello.ogg",
    "Hello? Who is speaking?",
    "CC BY-SA 4.0",
    "en.wiktionary.org/wiki/hello",
  ]) {
    expect(fullText).toContain(expected);
  }

  expect(app.layout("id:v2-full-phonetics")!.height).toBeLessThan(90);

  const narrowPane = app.layout("id:pane-v2-narrow")!;
  const narrowPhonetics = app.layout("id:v2-narrow-phonetics")!;
  const narrowPlain = app.layout("id:v2-narrow-phonetics-plain")!;
  expect(narrowPhonetics.x + narrowPhonetics.width).toBeLessThanOrEqual(
    narrowPane.x + narrowPane.width,
  );
  expect(narrowPlain.x + narrowPlain.width).toBeLessThanOrEqual(
    narrowPhonetics.x + narrowPhonetics.width,
  );
  expect(narrowPlain.height).toBeGreaterThan(20);

  // Empty v3 view omits optional section headers.
  expect(app.shows("id:v3-empty-etymology-0")).toBe(false);
  expect(app.shows("id:v3-empty-rhymes-0")).toBe(false);
  expect(app.shows("id:v3-empty-homophones-0")).toBe(false);
  expect(app.shows("id:v3-empty-hyphenation-0")).toBe(false);
  expect(app.shows("id:v3-empty-wikipedia-0")).toBe(false);
  expect(app.shows("id:v3-empty-translations")).toBe(false);

  // Plain v2 view omits optional blocks and play controls.
  expect(app.shows("id:v2-plain-etymology")).toBe(false);
  expect(app.shows("id:v2-plain-phonetic-play-0")).toBe(false);
  expect(app.shows("id:v2-plain-antonyms")).toBe(false);
  expect(app.shows("id:v2-plain-attribution")).toBe(false);

  await app.press("id:v3-full-audio-0-0");
  await app.waitUntil(() => app.texts().includes("api-audio:https://example.org/en-uk-hello.mp3"));

  await app.press("id:v3-full-entry-0-pos-0-relation-derived-hello girl");
  await app.waitUntil(() => app.texts().includes("api-lookup:hello girl"));

  await app.press("id:v2-full-phonetic-play-0");
  await app.waitUntil(() => app.texts().includes("v2-audio:https://example.org/v2-hello.mp3"));

  await app.press("id:v2-full-audio-source-0");
  await app.waitUntil(() =>
    app.texts().includes("v2-url:https://commons.wikimedia.org/wiki/File:En-uk-hello.ogg"),
  );

  await app.press("id:v2-full-source-0");
  await app.waitUntil(() => app.texts().includes("v2-url:https://en.wiktionary.org/wiki/hello"));

  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  if (screenshotDir) {
    await app.screenshot(`${screenshotDir}/dictionary-api-entry-light.png`);
  }
});

test("dictionary-api entry: wraps a long headword inside a narrow pane", async () => {
  const app = await open(APP_ENTRY, {
    width: 960,
    height: 1600,
    platform: "windows",
    storage: { "settings.language": "en", "settings.appearance": "light" },
  });
  await app.waitFor("id:pane-v3-headword");
  await app.waitFor("id:v3-headword-entry-0-pos-1-headword");

  const pane = app.layout("id:pane-v3-headword")!;
  const shortHeadword = app.layout("id:v3-headword-entry-0-pos-0-headword")!;
  const longHeadword = app.layout("id:v3-headword-entry-0-pos-1-headword")!;
  expect(app.texts().join(" ")).toContain(
    "kanban (countable and uncountable, plural kanbans)",
  );
  expect(longHeadword.x + longHeadword.width).toBeLessThanOrEqual(pane.x + pane.width);
  expect(longHeadword.height).toBeGreaterThan(shortHeadword.height);
});

test("dictionary-api entry: renders dark mode Chinese layout cleanly", async () => {
  const app = await open(APP_ENTRY, {
    width: 960,
    height: 1600,
    platform: "windows",
    storage: { "settings.language": "zh-CN", "settings.appearance": "dark" },
  });
  await app.waitFor("id:pane-v3-full");
  await app.waitFor("id:pane-v2-full");

  const fullText = app.texts().join(" ");
  for (const expected of [
    "词源 1",
    "录音",
    "词条",
    "押韵",
    "同音词",
    "分节",
    "维基百科",
    "引文",
    "译文",
    "派生词",
  ]) {
    expect(fullText).toContain(expected);
  }

  // Long relation group uses a virtualized List without truncating the source items.
  expect(app.shows("id:v3-long-entry-0-pos-0-relation-derived-list")).toBe(true);
  expect(
    app.layout("id:v3-long-entry-0-pos-0-relation-derived-list")!.height,
  ).toBeGreaterThanOrEqual(150);
  expect(app.layout("id:v3-full-translations-list")!.height).toBeGreaterThanOrEqual(40);

  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  if (screenshotDir) {
    await app.screenshot(`${screenshotDir}/dictionary-api-entry-dark-zh.png`);
  }
});

test("dictionary-api drawer: renders DictionaryApiEntryView for apiDocument and reports audio fetch failures", async () => {
  const app = await open(APP_ENTRY, {
    width: 520,
    height: 680,
    platform: "windows",
    storage: { "settings.language": "en", "settings.appearance": "light" },
  });
  await app.waitFor("id:toggle-drawer-mode");
  await app.press("id:toggle-drawer-mode");
  await app.waitFor("id:quick-translate-dictionary-drawer-api-entry");
  expect(app.shows("id:quick-translate-dictionary-drawer-entry")).toBe(false);

  await app.press("id:quick-translate-dictionary-drawer-audio-0-0");
  await app.waitFor("id:quick-translate-dictionary-drawer-audio-error");
  expect(app.texts().join(" ")).toContain("Could not play this sound.");
  expect(app.shows("id:quick-translate-dictionary-drawer-api-entry")).toBe(true);

  const screenshotDir = process.env.LANGNEXT_VISUAL_DIR;
  if (screenshotDir) {
    await app.screenshot(`${screenshotDir}/dictionary-api-drawer-light-error.png`);
  }
});
