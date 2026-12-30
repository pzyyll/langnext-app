import { signal } from "nsh";
import { t } from "nsh/i18n";
import { expect, open, test } from "nsh/test";
import { createDictionarySelectionCoordinator } from "../../../src/features/quick-translate/selection-coordinator";
import type { QuickTranslateSession } from "../../../src/features/quick-translate/session";

const HARNESS = "./__tests__/dictionary-selection-app.tsx";
const viewport = { width: 520, height: 680, platform: "windows" as const };

test("dictionary selection native: emits selection text across source, output, and aligned views while preserving segment clicks", async () => {
  const app = await open(HARNESS, viewport);
  await app.waitFor("id:seam-source");

  // 1. Source RichEditor selection + onContextMenu Menu.popup
  await app.drag("id:seam-source >> text:Hello ephemeral world.", { x: 80, y: 0 });
  await app.waitUntil(() => !app.texts().includes("source:none"));
  const sourceState = app.texts().find((line) => line.startsWith("source:"))!;
  expect(sourceState).toContain("|true|");

  await app.rightClick("id:seam-source");
  await app.waitUntil(() => (app.menu()?.length ?? 0) > 0);
  expect(app.menu()!.some((entry) => entry.label === "Look up")).toBe(true);
  await app.chooseMenuItem("Look up");
  await app.waitUntil(() => app.texts().includes("menu:1"));

  // 2. Plain TranslationOutput selection + pressing DictionarySelectionPill on real desktop pointer
  await app.waitFor("id:seam-plain");
  await app.drag("id:seam-plain", { x: 90, y: 0 });
  await app.waitUntil(() => !app.texts().includes("plain:none"));
  expect(app.texts().find((line) => line.startsWith("plain:"))).toContain("|true");
  await app.waitFor("id:quick-translate-dictionary-pill");
  await app.press("id:quick-translate-dictionary-pill");
  await app.waitUntil(() => app.texts().some((line) => line.startsWith("pill:result:")));
  expect(app.shows("id:quick-translate-dictionary-pill")).toBe(false);

  // 3. Markdown TranslationOutput selection
  await app.waitFor("id:seam-md");
  await app.drag("id:seam-md", { x: 80, y: 0 });
  await app.waitUntil(() => !app.texts().includes("md:none"));
  expect(app.texts().find((line) => line.startsWith("md:"))).toContain("|true");

  // 4. Plain AlignedTranslation: dragging selects, pressing segment still invokes onPressSegment
  await app.waitFor("id:seam-aligned-plain");
  await app.drag("id:seam-aligned-plain >> text:First ephemeral clause.", { x: 80, y: 0 });
  await app.waitUntil(() => !app.texts().includes("alignedPlain:none"));
  expect(app.texts().find((line) => line.startsWith("alignedPlain:"))).toContain("|true");
  await app.press("id:seam-aligned-plain >> text:Second aligned clause.");
  await app.waitUntil(() => app.texts().includes("pressed:seg-2"));

  // 5. Markdown AlignedTranslation: dragging selects without losing segment press
  const infoLine = app.texts().find((line) => line.startsWith("mdDoc:"))!;
  expect(infoLine.startsWith("mdDoc:true:")).toBe(true);
  await app.waitFor("id:seam-aligned-md");
  await app.drag("id:seam-aligned-md >> text:First ephemeral sentence. Second segment follows.", {
    x: 80,
    y: 0,
  });
  await app.waitUntil(() => !app.texts().includes("alignedMd:none"));
  expect(app.texts().find((line) => line.startsWith("alignedMd:"))).toContain("|true");
  await app.press("id:seam-aligned-md >> text:Summary V1 >> nth=1", { position: { x: 20, y: 10 } });
  await app.waitUntil(() =>
    app.texts().some((line) => line.startsWith("pressed:") && line.split(",").length >= 2),
  );

  // 6. Source RichEditor selection + pressing DictionarySelectionPill on real desktop pointer
  await app.drag("id:seam-source >> text:Hello ephemeral world.", { x: 80, y: 0 });
  await app.waitFor("id:quick-translate-dictionary-pill");
  await app.press("id:quick-translate-dictionary-pill");
  await app.waitUntil(() => app.texts().some((line) => line.includes(",source:")));

  // 7. A sentence popover open when a selection arrives gives way to it: the popover closes and
  // the selection shows the pill, as a double click's word selection must (its first click opens
  // the popover, its second selects the word).
  await app.press("id:seam-open-sentence-popover");
  await app.waitUntil(() => app.texts().includes("sentence:open|closes:0"));
  await app.drag("id:seam-plain", { x: 90, y: 0 });
  await app.waitFor("id:quick-translate-dictionary-pill");
  await app.waitUntil(() => app.texts().includes("sentence:closed|closes:1"));
});

test("dictionary selection menu: keeps copy and selectAll roles beside lookup when configured", () => {
  const configured = signal(false);
  let lookups = 0;
  const mockSession = {
    notifyOverlayOpenChange: () => {},
    handleLookupSelection: () => {
      lookups += 1;
    },
  } as unknown as QuickTranslateSession;

  const coordinator = createDictionarySelectionCoordinator({
    session: mockSession,
    isConfigured: () => configured(),
  });

  expect(coordinator.selectionMenu()).toBeUndefined();

  configured.set(true);
  const items = coordinator.selectionMenu();
  expect(items).toBeDefined();
  expect(items?.length).toBe(4);
  expect(items?.slice(0, 3)).toEqual([
    { role: "copy" },
    { role: "selectAll" },
    { type: "separator" },
  ]);
  const lookupItem = items?.[3];
  expect(lookupItem && "label" in lookupItem ? lookupItem.label : undefined).toBe(
    t("dictionary.lookUp"),
  );

  coordinator.handleSelection("result", { text: "ephemeral" }, { fullText: "An ephemeral word." });
  if (lookupItem && "onSelect" in lookupItem && lookupItem.onSelect) {
    lookupItem.onSelect();
  }
  expect(lookups).toBe(1);
});
