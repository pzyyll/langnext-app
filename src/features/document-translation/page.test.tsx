import { expect, open, test, type App } from "nsh/test";
import { deepLCredentialStorageKey, PRESETS_STORAGE_KEY } from "../presets/store";

const APP = "../../../App.tsx";
const viewport = { width: 1040, height: 720, platform: "windows" as const };
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46]);

const ACCOUNT = {
  id: "account",
  name: "Work",
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  engine: { kind: "deepl", credentialRef: "account-ref", documentTranslationEnabled: true },
};

function accountStorage() {
  return {
    "settings.language": "en",
    [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [ACCOUNT] }),
    [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
  };
}

function documentUploads(app: App): number {
  return app
    .requests()
    .filter((item) => item.method === "POST" && item.url.endsWith("/v2/document")).length;
}

function documentDownloads(app: App): number {
  return app.requests().filter((item) => item.url.endsWith("/result")).length;
}

test("document page: without an account, start is absent and presets opens", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [] }),
    },
  });
  expect(app.shows("id:models-page")).toBe(true);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-open-presets");
  expect(app.texts()).toContain("Set up a DeepL account");
  expect(app.shows("id:document-start")).toBe(false);
  await app.press("id:document-open-presets");
  await app.waitFor("id:presets-page");
});

test("document page: an account with document translation off asks for the switch", async () => {
  const textOnly = {
    ...ACCOUNT,
    engine: { kind: "deepl", credentialRef: "account-ref" },
  };
  const app = await open(APP, {
    ...viewport,
    storage: {
      "settings.language": "en",
      [PRESETS_STORAGE_KEY]: JSON.stringify({ version: 1, items: [textOnly] }),
      [deepLCredentialStorageKey("account-ref")]: "test-key:fx",
    },
  });
  await app.press("id:nav-document-translation");
  await app.waitFor("text:Turn on document translation");
  expect(app.texts()).not.toContain("Set up a DeepL account");
  expect(app.shows("id:document-start")).toBe(false);
  expect(documentUploads(app)).toBe(0);
});

test("document page: start is explicit, one job survives navigation, and save can be retried", async () => {
  let polls = 0;
  const savePaths: (string | null)[] = [null, "C:\\Out\\notes.en.pdf", "C:\\Out\\notes.en.pdf"];
  const saveResults = ["failed", "saved"];
  let savePath = 0;
  let saveResult = 0;
  const phase = (status: string, billed?: number) => ({
    headers: { "Retry-After": "0" },
    body: { document_id: "doc-1", status, billed_characters: billed },
  });

  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        "DocumentFilesNative.chooseSavePath": () => savePaths[savePath++] ?? null,
        "DocumentFilesNative.writeDocument": () => ({
          status: saveResults[saveResult++] ?? "failed",
        }),
        "AppPathsNative.openFolder": () => true,
      },
    },
    network: {
      "POST https://api-free.deepl.com/v2/document": () => ({
        body: { document_id: "doc-1", document_key: "doc-key" },
      }),
      "POST https://api-free.deepl.com/v2/document/doc-1": () => {
        polls += 1;
        if (polls === 1) return phase("queued");
        if (polls === 2) return phase("translating");
        return phase("done", 12);
      },
      "POST https://api-free.deepl.com/v2/document/doc-1/result": () => ({
        headers: { "content-type": "application/pdf" },
        body: "%PDF-1",
      }),
    },
  });

  expect(app.shows("id:models-page")).toBe(true);
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-preset");
  expect(app.texts()).toContain("50,000 characters");

  let rejected = false;
  try {
    await app.press("id:document-start");
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-preset");
  await app.waitFor("role:option[Work]");
  await app.press("role:option[Work]");
  await app.press("id:document-target");
  await app.waitFor("role:option[English]");
  await app.press("role:option[English]");
  rejected = false;
  try {
    await app.press("id:document-start");
  } catch {
    rejected = true;
  }
  expect(rejected).toBe(true);

  app.onPick(() => [{ name: "notes.pdf", type: "application/pdf", data: PDF }]);
  await app.press("id:document-open");
  await app.waitFor("text:notes.pdf");
  expect(documentUploads(app)).toBe(0);

  await app.press("id:document-start");
  await app.waitFor("text:Ready");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);
  await app.press("id:nav-models");
  await app.waitFor("id:models-page");
  await app.press("id:nav-document-translation");
  await app.waitFor("text:Ready");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);

  await app.press("id:document-save");
  await app.waitUntil(() => !app.texts().includes("Saving"));
  expect(app.texts()).not.toContain("The file was not saved. Try Save as again.");
  await app.press("id:document-save");
  await app.waitFor("text:The file was not saved. Try Save as again.");
  expect(documentUploads(app)).toBe(1);
  expect(documentDownloads(app)).toBe(1);
  await app.press("id:document-save");
  await app.waitFor("text:Saved");
  await app.press("id:document-open-result");
  await app.press("id:document-another");
  await app.waitFor("text:Open a PDF or DOCX");
  expect(documentUploads(app)).toBe(1);
});

test("document page: a dropped file is shown and not uploaded", async () => {
  const app = await open(APP, {
    ...viewport,
    storage: accountStorage(),
    modules: {
      "langnext-native": {
        "DocumentFilesNative.readDocument": () => ({
          status: "read",
          name: "dropped.pdf",
          bytes: PDF,
        }),
      },
    },
  });
  await app.press("id:nav-document-translation");
  await app.waitFor("id:document-drop");
  await app.dropFiles("id:document-drop", ["file:///C:/Docs/dropped.pdf"]);
  await app.waitFor("text:dropped.pdf");
  expect(documentUploads(app)).toBe(0);
});
