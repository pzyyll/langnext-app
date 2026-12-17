import { expect, test } from "nsh/test";
import { OCR_MAX_IMAGE_BYTES } from "../../src/integrations/ocr/recognition";
import {
  IMAGE_INPUT_LIMIT_BYTES,
  createImageFiles,
  suggestedImageName,
  type ImageAnalysisRead,
  type ImageDrop,
  type ImageFilePorts,
} from "../../src/platform/image-files";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
const WORKING = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 9, 9]);

function analysis(overrides: Partial<ImageAnalysisRead> = {}): ImageAnalysisRead {
  return {
    status: "ok",
    format: "png",
    width: 40,
    height: 24,
    png: WORKING,
    ...overrides,
  };
}

function picked(name: string, bytes: Uint8Array, status: "read" | "tooLarge" = "read") {
  const file = status === "read" ? new File([bytes], name) : null;
  return { file, name, type: "image/png", size: bytes.byteLength, status };
}

function ports(overrides: Partial<ImageFilePorts> = {}) {
  const calls = { analyses: [] as number[], reads: [] as string[], saves: [] as string[] };
  const base: ImageFilePorts = {
    pickFiles: async () => [],
    readFile: async (path) => {
      calls.reads.push(path);
      return { status: "failed" };
    },
    readClipboardImage: async () => null,
    readResource: async () => "failed",
    analyze: async (bytes) => {
      calls.analyses.push(bytes.byteLength);
      return analysis();
    },
    chooseSavePath: async () => null,
    writeNewFile: async (path) => {
      calls.saves.push(path);
      return "saved";
    },
  };
  return Object.assign({ ...base, ...overrides }, { calls });
}

test("image files: open and drop keep the validated input and never upload", async () => {
  expect(IMAGE_INPUT_LIMIT_BYTES).toBe(10_000_000);
  expect(suggestedImageName("menu.png", "zh-CN", "png")).toBe("menu.zh-CN.png");
  expect(suggestedImageName("photo.jpeg", "en", "jpeg")).toBe("photo.en.jpg");
  expect(suggestedImageName("shot", "en", "png")).toBe("shot.en.png");
  // A clipboard name has no extension at all: the result format supplies it.
  expect(suggestedImageName("Clipboard image", "en", "png")).toBe("Clipboard image.en.png");

  let options:
    | {
        multiple?: boolean | null;
        maxSize?: number | null;
        filters?: { extensions: string[] }[] | null;
      }
    | undefined;
  const opened = ports({
    pickFiles: async (requested) => {
      options = requested;
      return [picked("menu.jpg", JPEG)];
    },
    analyze: async () => analysis({ format: "jpeg", width: 24, height: 40 }),
  });
  const files = createImageFiles(opened);
  const choice = await files.open();
  expect(options).toMatchObject({
    multiple: false,
    maxSize: IMAGE_INPUT_LIMIT_BYTES,
    filters: [{ extensions: ["png", "jpg", "jpeg", "webp"] }],
  });
  expect(choice).toEqual({
    ok: true,
    name: "menu.jpg",
    bytes: JPEG,
    format: "jpeg",
    width: 24,
    height: 40,
    png: WORKING,
    sourcePath: null,
  });

  const dropped = ports({
    readFile: async (path) => {
      dropped.calls.reads.push(path);
      return { status: "read", name: "菜单.webp", bytes: PNG };
    },
    analyze: async () => analysis({ format: "webp" }),
  });
  const drop: ImageDrop = { uris: ["file:///C:/Shots/menu.webp"], links: [], files: [] };
  const fromDrop = await createImageFiles(dropped).acceptDrop(drop);
  expect(dropped.calls.reads).toEqual(["C:\\Shots\\menu.webp"]);
  expect(fromDrop).toMatchObject({ ok: true, name: "菜单.webp", format: "webp", width: 40 });
});

test("image files: a cancelled picker, multiple files, a link, or text-only clipboard starts nothing", async () => {
  const cancelled = ports();
  expect(await createImageFiles(cancelled).open()).toEqual({ ok: false, reason: "cancelled" });

  const multiple = ports({ pickFiles: async () => [picked("a.png", PNG), picked("b.png", PNG)] });
  expect(await createImageFiles(multiple).open()).toEqual({ ok: false, reason: "multiple" });

  const twoFiles = ports();
  expect(
    await createImageFiles(twoFiles).acceptDrop({
      uris: [],
      links: [],
      files: [picked("a.png", PNG), picked("b.png", PNG)],
    }),
  ).toEqual({ ok: false, reason: "multiple" });

  const remote = ports();
  expect(
    await createImageFiles(remote).acceptDrop({
      uris: [],
      links: ["https://example.test/cat.png"],
      files: [],
    }),
  ).toEqual({ ok: false, reason: "link" });

  const textOnly = ports();
  expect(await createImageFiles(textOnly).paste()).toEqual({ ok: false, reason: "noImage" });
  expect(textOnly.calls.analyses).toEqual([]);
});

test("image files: corrupt, animated, oversized, and uncompressed working images stop before OCR", async () => {
  for (const [status, reason] of [
    ["corrupt", "corrupt"],
    ["animated", "animated"],
    ["unsupported", "unsupported"],
    ["tooLarge", "tooLarge"],
    ["empty", "empty"],
    ["failed", "failed"],
  ] as const) {
    const file = ports({
      pickFiles: async () => [picked("shot.png", PNG)],
      analyze: async () => analysis({ status }),
    });
    expect(await createImageFiles(file).open()).toEqual({ ok: false, reason });
  }

  const oversizedWorking = ports({
    pickFiles: async () => [picked("shot.png", PNG)],
    analyze: async () => analysis({ png: new Uint8Array(OCR_MAX_IMAGE_BYTES + 1) }),
  });
  expect(await createImageFiles(oversizedWorking).open()).toEqual({
    ok: false,
    reason: "workingTooLarge",
  });

  const tooBig = ports({
    pickFiles: async () => [picked("huge.png", new Uint8Array(IMAGE_INPUT_LIMIT_BYTES + 1))],
  });
  expect(await createImageFiles(tooBig).open()).toEqual({ ok: false, reason: "tooLarge" });
  expect(tooBig.calls.analyses).toEqual([]);
});

test("image files: paste reads the clipboard only when asked", async () => {
  const pasted = ports({
    readClipboardImage: async () => ({ url: "data:image/png;base64,AAAA" }),
    readResource: async (url, limit) => {
      expect(url).toBe("data:image/png;base64,AAAA");
      expect(limit).toBe(IMAGE_INPUT_LIMIT_BYTES);
      return PNG;
    },
  });
  const choice = await createImageFiles(pasted).paste();
  expect(choice).toMatchObject({ ok: true, format: "png", sourcePath: null });
  if (choice.ok) expect(choice.name).toBe("Clipboard image");

  const oversized = ports({
    readClipboardImage: async () => ({ url: "data:image/png;base64,AAAA" }),
    readResource: async () => "tooLarge",
  });
  expect(await createImageFiles(oversized).paste()).toEqual({ ok: false, reason: "tooLarge" });

  const unreadable = ports({
    readClipboardImage: async () => ({ url: "data:image/png;base64,AAAA" }),
    readResource: async () => "failed",
  });
  expect(await createImageFiles(unreadable).paste()).toEqual({ ok: false, reason: "failed" });
  expect(unreadable.calls.analyses).toEqual([]);
});

test("image files: save refuses the source path and reports a cancelled or failed write", async () => {
  const bytes = Uint8Array.from([1, 2, 3]);
  let suggested = "";
  const same = ports({
    chooseSavePath: async (name) => {
      suggested = name;
      return "C:\\Shots\\menu.png";
    },
  });
  const exists = await createImageFiles(same).save({
    name: "menu.png",
    bytes,
    sourcePath: "c:/shots/menu.png",
    targetLanguage: "zh-CN",
    format: "png",
  });
  expect(suggested).toBe("menu.zh-CN.png");
  expect(exists).toEqual({ ok: false, reason: "exists" });
  expect(same.calls.saves).toEqual([]);

  const cancelled = ports({ chooseSavePath: async () => null });
  expect(
    await createImageFiles(cancelled).save({
      name: "menu.png",
      bytes,
      sourcePath: null,
      targetLanguage: "en",
      format: "png",
    }),
  ).toEqual({ ok: false, reason: "cancelled" });

  const failed = ports({
    chooseSavePath: async () => "C:\\Out\\menu.en.png",
    writeNewFile: async () => "failed",
  });
  expect(
    await createImageFiles(failed).save({
      name: "menu.png",
      bytes,
      sourcePath: null,
      targetLanguage: "en",
      format: "png",
    }),
  ).toEqual({ ok: false, reason: "failed" });

  const saved = ports({ chooseSavePath: async () => "C:\\Out\\menu.en.png" });
  expect(
    await createImageFiles(saved).save({
      name: "menu.png",
      bytes,
      sourcePath: null,
      targetLanguage: "en",
      format: "png",
    }),
  ).toEqual({ ok: true, path: "C:\\Out\\menu.en.png" });
  expect(saved.calls.saves).toEqual(["C:\\Out\\menu.en.png"]);
});
