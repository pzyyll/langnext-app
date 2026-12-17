import { expect, open, test } from "nsh/test";

const APP = "../../tests/features/quick-translate/__tests__/dictionary-mdx-parity-app.tsx";
const STYLE_APP = "../../tests/features/quick-translate/__tests__/dictionary-mdx-style-app.tsx";

async function openEntry(entry: string) {
  const app = await open(APP, {
    width: 900,
    height: 900,
    platform: "windows",
    storage: { "settings.language": "en", "__test.entry": entry },
  });
  await app.waitFor("id:parity-status", { timeout: 15_000 });
  await waitForText(app, "ready");
  return app;
}

async function waitForText(app: Awaited<ReturnType<typeof open>>, text: string, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (app.texts().includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`never showed ${text}; saw ${app.texts().join(" | ")}`);
}

async function openStyledEntry(entry: string) {
  const app = await open(STYLE_APP, {
    width: 900,
    height: 640,
    platform: "windows",
    storage: { "__test.styles.entry": entry },
  });
  await waitForText(app, "styles measured");
  return app;
}

test("entry-style: a stylesheet imports relative to its own directory", async () => {
  const app = await openStyledEntry("nested-styles");
  expect(app.texts()).toContain("style: rgb(0, 128, 0); local background");
});

test("entry-style: a nested stylesheet decodes a large background from a numbered archive", async () => {
  const app = await openEntry("large-background");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text === "background-decoded" || text === "background-missing"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("background-decoded");
});

test("entry-style: escaped quoted and unquoted CSS URLs decode local backgrounds", async () => {
  const app = await openEntry("escaped-background");
  await app.waitUntil(
    () =>
      app
        .texts()
        .some(
          (text) => text === "escaped-background-decoded" || text === "escaped-background-missing",
        ),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("escaped-background-decoded");
});

test("entry-style: url syntax inside quoted CSS content is shown as text", async () => {
  const app = await openEntry("literal-css");
  await app.waitUntil(
    () =>
      app
        .texts()
        .some((text) => text === "css-literal-preserved" || text === "css-literal-changed"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("css-literal-preserved");
});

test("entry-style: width ranges and visible CSS text preserve less-than signs", async () => {
  const app = await openEntry("range-styles");
  const result = () => app.texts().find((text) => text.startsWith("fixture-style-range-"));
  await app.waitUntil(() => result() !== undefined, { timeout: 15_000 });
  expect(result()).toBe("fixture-style-range-applied-text-preserved");
});

test("entry-style: CSS paths may reach but not cross the dictionary root", async () => {
  const app = await openEntry("css-path-bounds");
  const result = () => app.texts().find((text) => text.startsWith("fixture-style-path-"));
  await app.waitUntil(() => result() !== undefined, { timeout: 15_000 });
  expect(result()).toBe("fixture-style-path-relative-import-denied-url-denied");
});

for (const theme of ["light", "dark"]) {
  test(`entry-style: the inline budget reports dropped local assets in ${theme}`, async () => {
    const app = await open(
      "../../tests/features/quick-translate/__tests__/dictionary-inline-budget-app.tsx",
      {
        width: 900,
        height: 640,
        platform: "windows",
        storage: { "settings.language": "en", "settings.appearance": theme },
      },
    );
    await app.waitUntil(
      () =>
        app.texts().includes("inline-entry-shown") ||
        app.texts().some((text) => text.startsWith("inline-fallback-")),
      { timeout: 15_000 },
    );
    expect(app.texts()).toContain("inline-entry-shown");
    expect(app.shows("id:quick-translate-dictionary-full-entry-resource-notice")).toBe(true);
    expect(app.texts()).toContain("Some images, styles, or media in this entry are unavailable.");
    await app.screenshot(`.nsh/tmp/mdx-inline-limit-notice-${theme}.png`);
  });
}

test("entry-style: srcset selects and decodes a responsive local image", async () => {
  const app = await openEntry("responsive-image");
  await app.waitUntil(
    () =>
      app.texts().some((text) => text === "responsive-decoded" || text === "responsive-fallback"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("responsive-decoded");
});

test("entry-style: the local image map follows a hit-tested hot spot", async () => {
  const app = await openEntry("image-map");
  await app.waitUntil(
    () => app.texts().some((text) => text === "image-map-target" || text === "image-map-inactive"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("image-map-target");
});

test("entry-style: a large dictionary font decodes and changes the text width", async () => {
  const app = await openEntry("local-font");
  await app.waitUntil(
    () => app.texts().some((text) => text === "font-decoded" || text === "font-missing"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("font-decoded");
});

test("entry-style: an imported stylesheet respects its media condition", async () => {
  const app = await openStyledEntry("media-styles");
  expect(app.texts()).toContain("style: rgb(0, 128, 0); local background");
});

test("entry-style: stylesheet imports keep their layer and supports condition", async () => {
  const app = await openStyledEntry("qualified-styles");
  expect(app.texts()).toContain("style: rgb(128, 0, 128); local background");
});

test("entry-style: a checkbox label toggles a dictionary sense", async () => {
  const app = await openStyledEntry("checkbox-styles");
  expect(app.texts()).toContain("style: block to none");
});

test("dictionary-resource-origin-isolation: WebView2 decodes a large image in a numbered MDD", async () => {
  const app = await openEntry("transport-image");
  await app.waitUntil(
    () => app.texts().some((text) => text === "transport-decoded" || text === "transport-missing"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("transport-decoded");
});

function openAudioEntry(term: string) {
  return open("../../tests/features/quick-translate/__tests__/dictionary-long-audio-app.tsx", {
    width: 900,
    height: 640,
    platform: "windows",
    storage: { "__test.audio.term": term },
  });
}

test("long-dictionary-audio: a six-second local recording plays to its natural end", async () => {
  const app = await openAudioEntry("long-pronunciation");
  await app.waitUntil(() => app.texts().some((text) => /^(played|failed|stale):/.test(text)), {
    timeout: 20_000,
  });
  expect(app.texts()).toContain("pronunciation started");
  expect(app.texts()).toContain("played:long");
  expect(app.shows("id:quick-translate-dictionary-full-entry-webview")).toBe(true);
  expect(app.shows("id:quick-translate-dictionary-full-entry-error")).toBe(false);
});

test("long-dictionary-audio: a playing recording stops when the entry changes", async () => {
  const app = await openAudioEntry("long-pronunciation");
  await waitForText(app, "pronunciation started");
  await app.press("id:audio-switch-entry");
  await waitForText(app, "stale:short");
  expect(app.texts()).toContain("only-numbered");
  expect(app.texts()).not.toContain("played:long");
  expect(app.shows("id:quick-translate-dictionary-full-entry-error")).toBe(false);
});

test("long-dictionary-audio: a late older read does not interrupt the newer pronunciation", async () => {
  const app = await openAudioEntry("overlap-pronunciation");
  await waitForText(app, "older read delivered");
  await app.wait(400);
  expect(app.texts()).toContain("played:short");
  expect(app.texts()).not.toContain("older clip reached player");
});

test("long-dictionary-audio: a missing recording does not change the drawer scroll", async () => {
  const app = await openEntry("missing-pronunciation");
  await waitForText(app, "deep");
  const offset = () => Number(app.texts().find((text) => /^\d+$/.test(text)));
  const before = offset();
  expect(before).toBeGreaterThan(300);
  await waitForText(app, "Could not play this sound.");
  expect(app.texts()).toContain("missing-pronunciation");
  expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2);
});

const ENTRY_WEBVIEW = "id:quick-translate-dictionary-full-entry-webview";
const DRAWER_SCROLL = "id:quick-translate-dictionary-drawer-scroll";

for (const [term, reason] of [
  ["deep-styles", "an over-nested import"],
  ["budget-styles", "exhausted shared import budget"],
]) {
  test(`entry-style: ${reason} leaves the visible sense and drawer scroll intact`, async () => {
    const app = await openEntry(term);
    await waitForText(app, "deep");
    const offset = () => Number(app.texts().find((text) => /^\d+$/.test(text)));
    const before = offset();
    const view = app.layout(ENTRY_WEBVIEW);
    const scroll = app.layout(DRAWER_SCROLL);
    const surface = app.layout("id:parity-test-surface");
    if (!view || !scroll || !surface) throw new Error("No drawer style control");
    expect(before).toBeGreaterThan(300);
    await app.press("id:parity-test-surface", {
      position: { x: view.x - surface.x + 26, y: scroll.y - surface.y + 13 },
    });
    await app.waitUntil(
      () => app.texts().some((text) => /^fixture-style-(retained|changed)$/.test(text)),
      { timeout: 8_000 },
    );
    expect(app.texts().find((text) => text.startsWith("fixture-style-"))).toBe(
      "fixture-style-retained",
    );
    expect(app.texts()).toContain(term);
    expect(app.shows(ENTRY_WEBVIEW)).toBe(true);
    expect(app.shows("id:quick-translate-dictionary-full-entry-notice")).toBe(false);
    expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2);
  });
}

for (const [term, reason] of [
  ["inline-read-failure", "unreadable local source"],
  ["inline-decode-failure", "undecodable local WAV"],
]) {
  test(`inline-dictionary-media: ${reason} keeps the entry and drawer scroll`, async () => {
    const app = await openEntry(term);
    await waitForText(app, "deep");
    const offset = () => Number(app.texts().find((text) => /^\d+$/.test(text)));
    const before = offset();
    const view = app.layout(ENTRY_WEBVIEW);
    const scroll = app.layout(DRAWER_SCROLL);
    const surface = app.layout("id:parity-test-surface");
    if (!view || !scroll || !surface) throw new Error("No drawer media control");
    expect(before).toBeGreaterThan(300);
    expect(app.texts()).not.toContain("fixture-media-failed");
    await app.press("id:parity-test-surface", {
      position: { x: view.x - surface.x + 26, y: scroll.y - surface.y + 27 },
    });
    await waitForText(app, "fixture-media-failed", 8_000);
    expect(app.texts()).toContain(term);
    expect(app.shows(ENTRY_WEBVIEW)).toBe(true);
    expect(app.shows("id:quick-translate-dictionary-full-entry-notice")).toBe(false);
    expect(Math.abs(offset() - before)).toBeLessThanOrEqual(2);
  });
}

function openMediaEntry(term: string) {
  return open("../../tests/features/quick-translate/__tests__/dictionary-inline-media-app.tsx", {
    width: 900,
    height: 640,
    platform: "windows",
    storage: { "__test.media.term": term },
  });
}

async function waitForMediaControl(app: Awaited<ReturnType<typeof open>>) {
  await app.waitUntil(
    () =>
      app
        .texts()
        .some((text) => /^(media-controlled|media-autoplay|media-control-omitted)$/.test(text)),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("media-controlled");
  await app.wait(250);
  expect(app.texts()).not.toContain("media-playing");
}

async function pressMediaPlay(app: Awaited<ReturnType<typeof open>>, x: number, y: number) {
  const view = app.layout(ENTRY_WEBVIEW);
  const surface = app.layout("id:media-test-surface");
  if (!view || !surface) throw new Error("Media test surface is not laid out");
  await app.press("id:media-test-surface", {
    position: { x: view.x - surface.x + x, y: view.y - surface.y + y },
  });
}

test("inline-dictionary-media: the audio control plays the local recording", async () => {
  const app = await openMediaEntry("inline-audio");
  await waitForMediaControl(app);
  await pressMediaPlay(app, 26, 27);
  await waitForText(app, "media-advanced", 8_000);
  expect(app.texts()).toContain("media-playing");
  expect(app.texts()).toContain("inline-audio");
});

test("inline-dictionary-media: the video control displays decoded frames", async () => {
  const app = await openMediaEntry("inline-video");
  await waitForMediaControl(app);
  await pressMediaPlay(app, 25, 112);
  await waitForText(app, "media-frame-320x160", 8_000);
  await waitForText(app, "media-advanced", 8_000);
  expect(app.texts()).toContain("inline-video");
});

test("inline-dictionary-media: a playable source child supplies the audio", async () => {
  const app = await openMediaEntry("inline-source");
  await waitForMediaControl(app);
  await pressMediaPlay(app, 26, 27);
  await waitForText(app, "media-advanced", 8_000);
  expect(app.texts()).toContain("media-playing");
  expect(app.texts()).toContain("inline-source");
});

test("inline-dictionary-media: switching entries pauses a playing frame before replacement", async () => {
  const app = await openMediaEntry("inline-audio");
  await waitForMediaControl(app);
  await pressMediaPlay(app, 26, 27);
  await waitForText(app, "media-advanced", 8_000);
  await app.press("id:media-switch-entry");
  await waitForText(app, "media-replacement-pending", 5_000);
  await waitForText(app, "media-paused", 2_500);
  expect(app.texts()).not.toContain("media-ended");
  await app.press("id:media-show-replacement");
  expect(app.texts()).toContain("only-numbered");
});

async function expectDecodedImage(term: string, dimensions: string) {
  const app = await openMediaEntry(term);
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("image-")), {
    timeout: 15_000,
  });
  expect(app.texts()).toContain("image-decoded-" + dimensions);
}

test("additional-dictionary-resources: SVG displays as a decoded image", async () => {
  await expectDecodedImage("fixture-svg", "64x32");
});

test("additional-dictionary-resources: TIFF displays as a decoded image", async () => {
  await expectDecodedImage("fixture-tiff", "48x24");
});

test("additional-dictionary-resources: Speex plays from the local dictionary", async () => {
  const app = await openAudioEntry("fixture-speex");
  await app.waitUntil(() => app.texts().some((text) => /^(played|failed|stale):/.test(text)), {
    timeout: 15_000,
  });
  expect(app.texts()).toContain("pronunciation started");
  expect(app.texts()).toContain("played:short");
  expect(app.texts()).toContain("fixture-speex");
  expect(app.shows("id:quick-translate-dictionary-full-entry-error")).toBe(false);
});

test("drawer fit: the HTML entry grows and shrinks without its own scrollbar", async () => {
  const app = await openEntry("drawer-fit");
  const webview = "id:quick-translate-dictionary-full-entry-webview";
  const drawer = "id:quick-translate-dictionary-drawer-scroll";
  const height = () => app.layout(webview)?.height ?? 0;
  await app.waitUntil(() => height() >= 200, { timeout: 15_000 });
  expect(height()).toBe(232);
  const report = () => app.texts().find((text) => text.startsWith("fixture-fit-"));
  await app.waitUntil(() => report()?.endsWith("-232") === true);
  expect(report()).toBe("fixture-fit-hidden-visible-232");

  const tapToggle = async () => {
    const frame = app.layout(webview)!;
    const surface = app.layout("id:parity-test-surface")!;
    await app.press("id:parity-test-surface", {
      position: { x: frame.x - surface.x + 24, y: frame.y - surface.y + 16 },
    });
  };

  await tapToggle();
  await waitForText(app, "fixture-fit-hidden-visible-1032");
  await app.waitUntil(() => height() === 1032);
  await app.scroll(drawer, 400);
  await waitForText(app, "deep");
  await app.scroll(drawer, -400);

  await tapToggle();
  await waitForText(app, "fixture-fit-hidden-visible-232");
  await app.waitUntil(() => height() === 232);
});

test("entry-isolation: a dictionary script runs without access to the host document", async () => {
  const app = await openEntry("start-isolation");
  await app.waitUntil(
    () => app.texts().some((text) => text === "entry-isolated" || text === "entry-unisolated"),
    { timeout: 15_000 },
  );
  expect(app.texts()).toContain("entry-isolated");
});

test("entry-navigation: a fragment link scrolls the outer drawer", async () => {
  const app = await openEntry("start-local");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("start-local");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});

test("entry-navigation: a cross-entry anchor scrolls after the target loads", async () => {
  const app = await openEntry("start-entry");
  await waitForText(app, "long");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});

test("entry-navigation: entry scheme without a key stays in the entry", async () => {
  const app = await openEntry("start-entry-fragment");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("start-entry-fragment");
});

test("entry-navigation: a script-created entry link follows", async () => {
  const app = await openEntry("start-dynamic");
  await waitForText(app, "long");
  await waitForText(app, "deep");
});

test("entry-navigation: a script fragment jump keeps the entry and scrolls", async () => {
  const app = await openEntry("start-script-jump");
  await waitForText(app, "deep");
  expect(app.texts()).toContain("Navigation Test Dictionary");
  const height = app.layout("id:quick-translate-dictionary-full-entry-webview")?.height ?? 0;
  expect(height).toBeGreaterThan(200);
});

test("entry-navigation: bword uses an enabled local source", async () => {
  const app = await openEntry("start-bword");
  await waitForText(app, "Navigation Other Dictionary");
  expect(app.texts()).toContain("cross");
});

test("entry-navigation: a missing target leaves the entry in place", async () => {
  const app = await openEntry("start-missing");
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(app.texts()).toContain("start-missing");
  expect(app.texts()).not.toContain("Navigation Other Dictionary");
});

test("entry-navigation: back restores the source and position", async () => {
  const app = await openEntry("start-local-cross");
  await waitForText(app, "Navigation Other Dictionary", 20_000);
  await app.press("id:quick-translate-dictionary-drawer-back");
  await waitForText(app, "restored");
  expect(app.texts()).toContain("start-local-cross");
  expect(app.texts()).toContain("Navigation Test Dictionary");
});
