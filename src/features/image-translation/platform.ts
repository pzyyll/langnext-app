import { Storage } from "nsh";
import { ImageTranslationNative } from "langnext-native";
import { mkdir, readFile, rmdir, unlink, writeFile } from "fs/promises";
import { join } from "path";
import { appDataDirectory } from "../../services/app-data";
import { createLogger } from "../../services/log";
import { createPlatformImageFiles } from "../../platform/image-files";
import { detectLanguage } from "../language-detection/detect";
import { languageDetectionPreferences } from "../language-detection/preferences";
import { recognizeImageLayout, selectImageLayoutBinding } from "../ocr/layout";
import { presetsStore } from "../presets/store";
import { translateWithPreset } from "../presets/translate";
import {
  createImageHistoryStore,
  IMAGE_HISTORY_STORAGE_KEY,
  type ImageHistoryFiles,
  type ImageHistoryStore,
} from "./history";
import { imagePreferences } from "./preferences";
import { createImageSession, type ImageSessionPorts } from "./session";

const log = createLogger("image-translation/platform");

const HISTORY_DIRECTORY = "image-translation";

/**
 * Artifacts as app-owned files beside the app data directory. A host without files
 * (headless tests, the web) keeps them under storage keys of their own, never in the
 * history index; the index only ever holds paths.
 */
export function createPlatformImageHistoryFiles(): ImageHistoryFiles {
  const root = appDataDirectory();
  if (root === null) {
    const namespace = `${IMAGE_HISTORY_STORAGE_KEY}.artifact`;
    return {
      write: async (entryId, kind, bytes) => {
        const key = `${namespace}.${entryId}.${kind}`;
        await Storage.setItem(key, Buffer.from(bytes).toString("base64"));
        return key;
      },
      read: async (path) => {
        const encoded = await Storage.getItem(path);
        return encoded === null || encoded.length === 0
          ? null
          : Uint8Array.from(Buffer.from(encoded, "base64"));
      },
      remove: async (path) => {
        try {
          await Storage.setItem(path, "");
        } catch (error) {
          log.warn("Could not remove an image history artifact.", error);
        }
      },
    };
  }
  return {
    write: async (entryId, kind, bytes) => {
      const directory = join(root, HISTORY_DIRECTORY, entryId);
      await mkdir(directory, { recursive: true });
      const path = join(directory, `${kind}.bin`);
      await writeFile(path, bytes);
      return path;
    },
    read: async (path) => {
      try {
        return Uint8Array.from(await readFile(path));
      } catch {
        return null;
      }
    },
    remove: async (path) => {
      try {
        await unlink(path);
      } catch {
        // An artifact that is already gone needs no second removal.
      }
      try {
        await rmdir(join(path, ".."));
      } catch {
        // The entry directory may still hold the other artifact.
      }
    },
  };
}

let sharedHistory: ImageHistoryStore | null = null;

/** The app history store, built once so every surface reads the same rows. */
export function imageHistory(): ImageHistoryStore {
  sharedHistory ??= createImageHistoryStore(Storage, createPlatformImageHistoryFiles());
  return sharedHistory;
}

export function selectedImageOcr() {
  return selectImageLayoutBinding(undefined, imagePreferences.snapshot().ocrId);
}

/** Rebuilds a Uint8Array when `nsh/test` module stubs serialize typed arrays through JSON. */
function toByteArray(bytes: Uint8Array): Uint8Array {
  if (bytes instanceof Uint8Array) return bytes;
  const record = bytes as unknown as Record<string, number>;
  const out = new Uint8Array(Object.keys(record).length);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = record[String(i)] ?? 0;
  }
  return out;
}

/** The app session: positioned OCR, one preset per line, native composition, local history. */
export function createPlatformImageSession(
  history: ImageHistoryStore,
  onChange?: () => void,
  files = createPlatformImageFiles(),
) {
  const ports: ImageSessionPorts = {
    presets: () => presetsStore.records(),
    layoutSelection: selectedImageOcr,
    recognizeLayout: (png, signal, channelId) => recognizeImageLayout(png, { signal, channelId }),
    // Image text never reaches a log: the translation runs with private payloads.
    translate: (input, options) => translateWithPreset(input, { ...options, privacy: "image" }),
    compose: async (input) => {
      // The native call is awaitable so a host that answers asynchronously works too.
      const result = await ImageTranslationNative.compose({
        bytes: input.bytes,
        regions: input.regions.map((region, index) => ({
          id: region.id,
          text: input.translations[index] ?? "",
          left: region.left,
          top: region.top,
          width: region.width,
          height: region.height,
        })),
      });
      if (result.status !== "ok" || !result.bytes) {
        if (result.status === "unfittable") return { ok: false, reason: "unfittable" };
        if (result.status === "invalidInput" || result.status === "unsupported") {
          return { ok: false, reason: "invalid" };
        }
        return { ok: false, reason: "failed" };
      }
      return {
        ok: true,
        bytes: toByteArray(result.bytes),
        format: input.format,
        width: result.width,
        height: result.height,
      };
    },
    detectionSnapshot: () => languageDetectionPreferences.snapshot(),
    detectSourceLanguage: (text, detectors, signal) => detectLanguage(text, detectors, { signal }),
    onComplete: async (result) => {
      const saved = await history.record({
        fileName: result.fileName,
        ocrChannelLabel: result.ocrChannelLabel,
        presetId: result.presetId,
        presetName: result.presetName,
        sourceLanguage: result.sourceLanguage,
        targetLanguage: result.targetLanguage,
        format: result.imageFormat,
        width: result.width,
        height: result.height,
        sourceText: result.sourceText,
        targetText: result.targetText,
        sourceBytes: result.imageBytes,
        resultBytes: result.resultBytes,
      });
      if (saved === null) throw new Error("The comparison was not saved.");
    },
    onChange,
  };
  return { session: createImageSession(ports), files, history };
}
