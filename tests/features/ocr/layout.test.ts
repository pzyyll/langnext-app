import { expect, open, test, type App } from "nsh/test";
import cubeIcon from "../../../assets/icons/cube-outline.svg";
import {
  OCR_CHANNELS_STORAGE_KEY,
  OCR_CREDENTIAL_NAMESPACE,
} from "../../../src/features/ocr/store";
import {
  imageLayoutChoices,
  selectImageLayoutBinding,
  type ImageLayoutChannels,
} from "../../../src/features/ocr/layout";

const APP = "./__tests__/layout-app.tsx";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAAAAAA6mKC9AAAAAElFTkSuQmCC";
const TOKEN_URL = "POST https://aip.baidubce.com/oauth/2.0/token";
const BAIDU_REF = "baidu-ref";

function channel(operation: string, options: { enabled?: boolean; configured?: boolean } = {}) {
  return {
    enabled: options.enabled ?? true,
    configured: options.configured ?? true,
    config: { operation },
    credentialRef: BAIDU_REF,
  };
}

/** One Baidu channel in priority order, plus the vault record its binding references. */
function seed(
  channels: Record<string, unknown>,
  order: string[],
  secret: Record<string, unknown> | null = { apiKey: "api-key", secretKey: "secret-key" },
): Record<string, string> {
  const storage: Record<string, string> = {
    "settings.language": "en",
    [OCR_CHANNELS_STORAGE_KEY]: JSON.stringify({ version: 1, order, channels }),
  };
  if (secret !== null) {
    storage[`${OCR_CREDENTIAL_NAMESPACE}.${BAIDU_REF}`] = JSON.stringify(secret);
  }
  return storage;
}

function ocrRoutes(operation: string, body: unknown) {
  return {
    [TOKEN_URL]: { status: 200, body: { access_token: "fixture-token" } },
    [`POST https://aip.baidubce.com/rest/2.0/ocr/v1/${operation}?access_token=fixture-token`]: {
      status: 200,
      body,
    },
  };
}

async function run(app: App): Promise<Record<string, unknown>> {
  await app.waitUntil(() => app.texts().includes("done"));
  return JSON.parse(app.texts().find((text) => text.startsWith("{")) ?? "{}");
}

function ocrRequests(app: App) {
  return app.requests().filter((request) => request.url.includes("/rest/2.0/ocr/"));
}

// The fixture PNG is 16 by 16 pixels: every rectangle must stay inside it.
const TWO_LINES = {
  words_result: [
    {
      words: "File",
      location: { left: 2, top: 2, width: 10, height: 5 },
    },
    {
      words: "  Edit  ",
      location: { left: 2, top: 9, width: 11, height: 5 },
    },
  ],
  words_result_num: 2,
};

test("image layout: general and accurate return ordered line rectangles", async () => {
  for (const operation of ["general", "accurate"] as const) {
    const app = await open(APP, {
      host: { params: { pngBase64: PNG } },
      storage: seed({ baidu: channel(operation) }, ["baidu"]),
      network: ocrRoutes(operation, TWO_LINES),
    });
    const outcome = await run(app);
    expect(outcome).toEqual({
      status: "recognized",
      text: "File\nEdit",
      regions: [
        { id: "0", text: "File", left: 2, top: 2, width: 10, height: 5 },
        { id: "1", text: "Edit", left: 2, top: 9, width: 11, height: 5 },
      ],
    });
    const requests = ocrRequests(app);
    expect(requests).toHaveLength(1);
    const form = new URLSearchParams(requests[0]!.body!);
    expect(Array.from(form.keys()).sort()).toEqual(["image", "language_type"]);
    expect(form.get("language_type")).toBe(operation === "general" ? "CHN_ENG" : "auto_detect");
  }
});

test("image layout: no text is reported without any translation", async () => {
  const app = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("general") }, ["baidu"]),
    network: ocrRoutes("general", { words_result: [], words_result_num: 0 }),
  });
  expect(await run(app)).toEqual({ status: "no_text" });
});

test("image layout: a text-only mode, a disabled channel, or no channel uploads nothing", async () => {
  const basic = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("general_basic") }, ["baidu"]),
  });
  const basicOutcome = await run(basic);
  expect(basicOutcome).toMatchObject({ status: "unavailable", reason: "position-mode" });
  expect(String(basicOutcome.message)).toContain("Integrations");
  expect(basic.requests()).toHaveLength(0);

  const disabled = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("accurate", { enabled: false }) }, ["baidu"]),
  });
  expect(await run(disabled)).toMatchObject({ status: "unavailable", reason: "not-enabled" });
  expect(disabled.requests()).toHaveLength(0);

  const missing = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({}, []),
  });
  expect(await run(missing)).toMatchObject({ status: "unavailable", reason: "no-channel" });
  expect(missing.requests()).toHaveLength(0);
});

test("image layout: another channel ahead of Baidu never receives the image", async () => {
  const app = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed(
      {
        "google-cloud": {
          enabled: true,
          configured: true,
          config: {},
          credentialRef: "google-ref",
        },
        baidu: channel("general"),
      },
      ["google-cloud", "baidu"],
    ),
    network: ocrRoutes("general", TWO_LINES),
  });
  expect(await run(app)).toMatchObject({ status: "recognized" });
  const urls = app.requests().map((request) => request.url);
  expect(urls.some((url) => url.includes("vision.googleapis.com"))).toBe(false);
  expect(ocrRequests(app)).toHaveLength(1);
});

test("image layout: a missing or unusable rectangle fails the whole job", async () => {
  const missingBox = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("accurate") }, ["baidu"]),
    network: ocrRoutes("accurate", {
      words_result: [
        { words: "No box", location: null },
        { words: "Second", location: { left: 1, top: 1, width: 8, height: 8 } },
      ],
      words_result_num: 2,
    }),
  });
  expect(await run(missingBox)).toMatchObject({ status: "failed" });

  const outside = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("accurate") }, ["baidu"]),
    network: ocrRoutes("accurate", {
      words_result: [{ words: "Off", location: { left: 12, top: 1, width: 8, height: 8 } }],
      words_result_num: 1,
    }),
  });
  expect(await run(outside)).toMatchObject({ status: "failed" });

  const fractional = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("accurate") }, ["baidu"]),
    network: ocrRoutes("accurate", {
      words_result: [{ words: "Half", location: { left: 1.5, top: 1, width: 8, height: 8 } }],
      words_result_num: 1,
    }),
  });
  expect(await run(fractional)).toMatchObject({ status: "failed" });
});

test("image layout: an unreadable key or a changed binding sends nothing", async () => {
  const noKey = await open(APP, {
    host: { params: { pngBase64: PNG } },
    storage: seed({ baidu: channel("general") }, ["baidu"], null),
  });
  expect(await run(noKey)).toMatchObject({ status: "unavailable" });
  expect(noKey.requests()).toHaveLength(0);

  const changed = await open(APP, {
    host: { params: { pngBase64: PNG, mutateBinding: true } },
    storage: seed({ baidu: channel("general") }, ["baidu"]),
    network: ocrRoutes("general", TWO_LINES),
  });
  expect(await run(changed)).toMatchObject({ status: "unavailable" });
  expect(ocrRequests(changed)).toHaveLength(0);
});

test("image layout: cancellation before upload starts nothing", async () => {
  const app = await open(APP, {
    host: { params: { pngBase64: PNG, abortAfterMs: 0 } },
    storage: seed({ baidu: channel("general") }, ["baidu"]),
    network: ocrRoutes("general", TWO_LINES),
  });
  expect(await run(app)).toEqual({ status: "cancelled" });
  expect(app.requests()).toHaveLength(0);
});

/** A collection double: the selector reads only saved ids, bindings, and definitions. */
function collection(bindings: Record<string, unknown>): ImageLayoutChannels {
  return {
    order: () => Object.keys(bindings),
    binding: (id) => (bindings[id] as never) ?? null,
    definition: () => null,
    readCredential: async () => null,
  };
}

test("image layout: select local OCR without falling back to a cloud upload", () => {
  const paddle = { enabled: true, configured: true, config: {}, credentialRef: null };
  const baidu = { ...paddle, config: { operation: "general" }, credentialRef: "r" };
  expect(selectImageLayoutBinding(collection({ paddle }))).toMatchObject({
    ok: true,
    id: "paddle",
  });
  expect(selectImageLayoutBinding(collection({ baidu, paddle }), "paddle")).toMatchObject({
    ok: true,
    id: "paddle",
  });
  expect(selectImageLayoutBinding(collection({ baidu }), "paddle")).toMatchObject({ ok: false });
});

test("image layout: selection reads the saved mode without contacting anything", () => {
  const selected = selectImageLayoutBinding(
    collection({
      baidu: {
        enabled: true,
        configured: true,
        config: { operation: "accurate" },
        credentialRef: "r",
      },
    }),
  );
  expect(selected).toMatchObject({
    ok: true,
    id: "baidu",
    binding: { config: { operation: "accurate" } },
  });

  expect(selectImageLayoutBinding(collection({}))).toMatchObject({
    ok: false,
    reason: "no-channel",
  });
  expect(
    selectImageLayoutBinding(
      collection({
        baidu: {
          enabled: true,
          configured: true,
          config: { operation: "accurate_basic" },
          credentialRef: "r",
        },
      }),
    ),
  ).toMatchObject({ ok: false, reason: "position-mode" });
});

test("image layout: selection and choices carry the channel's own icon", () => {
  const paddle = { enabled: true, configured: true, config: {}, credentialRef: null };
  const baidu = {
    enabled: true,
    configured: true,
    config: { operation: "accurate" },
    credentialRef: "r",
  };
  const channels: ImageLayoutChannels = {
    order: () => ["paddle", "baidu"],
    binding: (id) => (id === "paddle" ? paddle : baidu) as never,
    definition: (id) =>
      ({
        id,
        labelKey: "settings.ocr.baidu",
        icon: cubeIcon,
        iconTone: "brand",
        describe: () => "Accurate",
      }) as never,
    readCredential: async () => null,
  };
  expect(selectImageLayoutBinding(channels, "paddle")).toMatchObject({
    ok: true,
    id: "paddle",
    icon: cubeIcon,
    iconTone: "brand",
  });
  expect(imageLayoutChoices(channels)).toMatchObject([
    { id: "paddle", icon: cubeIcon, iconTone: "brand" },
    { id: "baidu", icon: cubeIcon, iconTone: "brand" },
  ]);
});
