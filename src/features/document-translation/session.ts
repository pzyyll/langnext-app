import { createLogger, type Logger } from "../../services/log";
import { AUTO_LANGUAGE, type LanguageId } from "../../framework/languages";
import type { ChannelBinding, HostServices } from "../../framework/integrations";
import type {
  DocumentTranslationInput,
  DocumentTranslationJob,
  DocumentTranslationPhase,
} from "../../integrations/document-translation";
import { toDeepLSourceLanguage, toDeepLTargetLanguage } from "../../modules/deepl/languages";
import { eligibleDocumentTranslationPresets } from "../presets/store";
import type { TranslationPreset } from "../presets/types";
import type { DocumentSaveResult } from "../../platform/document-files";

/** Wait between status calls when DeepL does not send Retry-After. */
export const DOCUMENT_STATUS_DELAY_MS = 2_000;

export type DocumentSessionPhase =
  | "no-preset"
  | "empty"
  | "selected"
  | "uploading"
  | "processing"
  | "ready"
  | "saving"
  | "saved"
  | "failed";

export type DocumentSessionFailure =
  | "no-preset"
  | "missing-key"
  | "storage"
  | "changed"
  | "unsupported-language"
  | "same-language"
  | "upload-unknown"
  | "poll"
  | "provider"
  | "download-unknown"
  | "save";

export interface DocumentSessionFile {
  name: string;
  bytes: Uint8Array;
  mediaType: string;
  sourcePath?: string | null;
}

export interface DocumentSessionView {
  phase: DocumentSessionPhase;
  failure: DocumentSessionFailure | null;
  fileName: string | null;
  fileBytes: number | null;
  presetId: string | null;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId | null;
  billedCharacters: number | null;
  savedPath: string | null;
  retry: "status" | "download" | null;
}

interface DocumentChannel {
  execute(
    binding: ChannelBinding,
    input: DocumentTranslationInput,
    host: HostServices,
  ): Promise<DocumentTranslationJob>;
}

export interface DocumentSessionSavedInfo {
  fileName: string;
  savedPath: string;
  sourceLanguage: LanguageId | typeof AUTO_LANGUAGE;
  targetLanguage: LanguageId;
  billedCharacters: number | null;
  fileBytes: number;
}

export interface DocumentSessionPorts {
  presets(): readonly TranslationPreset[];
  readCredential(presetId: string): Promise<string | null>;
  channel(): DocumentChannel | null;
  sleep(ms: number): Promise<void>;
  save(input: {
    name: string;
    bytes: Uint8Array;
    sourcePath: string | null;
    targetLanguage: string;
  }): Promise<DocumentSaveResult>;
  onTranslated?: (presetId: string) => void;
  onSaved?: (entry: DocumentSessionSavedInfo) => void;
  log?: Pick<Logger, "warn">;
  onChange?: () => void;
}

interface Snapshot {
  presetId: string;
  credentialRef: string;
  fileVersion: number;
  source: LanguageId | typeof AUTO_LANGUAGE;
  target: LanguageId;
  channel: DocumentChannel;
}

/** One in-memory document job. It does not store the key, the receipt, or a history. */
export function createDocumentSession(ports: DocumentSessionPorts) {
  const log = ports.log ?? createLogger("document-translation/session");
  let token = 0;
  let running = false;
  let fileVersion = 0;
  let presetId: string | null = null;
  let source: LanguageId | typeof AUTO_LANGUAGE = AUTO_LANGUAGE;
  let target: LanguageId | null = null;
  let file: DocumentSessionFile | null = null;
  let downloaded: Uint8Array | null = null;
  let job: DocumentTranslationJob | null = null;
  let billedCharacters: number | null = null;
  let savedPath: string | null = null;
  let failure: DocumentSessionFailure | null = null;
  let retry: DocumentSessionView["retry"] = null;
  let phase: DocumentSessionPhase = idlePhase();
  let shownPreset: string | null = null;
  let shownSource: LanguageId | typeof AUTO_LANGUAGE = AUTO_LANGUAGE;
  let shownTarget: LanguageId | null = null;
  let shownFile: string | null = null;
  let shownBytes: number | null = null;

  function eligible() {
    return eligibleDocumentTranslationPresets(ports.presets(), ports.channel() !== null);
  }

  function syncDefaultPreset() {
    const list = eligible();
    if (list.length === 0) {
      presetId = null;
      return;
    }
    if (presetId === null || !list.some((item) => item.id === presetId)) {
      presetId = list[0]!.id;
    }
  }

  function idlePhase(): DocumentSessionPhase {
    if (eligible().length === 0) return "no-preset";
    return file ? "selected" : "empty";
  }

  function live(current: number): boolean {
    return current === token;
  }

  function touch() {
    ports.onChange?.();
  }

  function showIdle() {
    syncDefaultPreset();
    const nextPhase = idlePhase();
    const nextFile = file?.name ?? null;
    const nextBytes = file ? file.bytes.byteLength : null;
    const changed =
      phase !== nextPhase ||
      failure !== null ||
      retry !== null ||
      billedCharacters !== null ||
      savedPath !== null ||
      shownPreset !== presetId ||
      shownSource !== source ||
      shownTarget !== target ||
      shownFile !== nextFile ||
      shownBytes !== nextBytes;
    phase = nextPhase;
    failure = null;
    retry = null;
    billedCharacters = null;
    savedPath = null;
    shownPreset = presetId;
    shownSource = source;
    shownTarget = target;
    shownFile = nextFile;
    shownBytes = nextBytes;
    if (changed) touch();
  }

  function fail(
    current: number,
    reason: DocumentSessionFailure,
    next: DocumentSessionView["retry"] = null,
  ) {
    if (!live(current)) return;
    running = false;
    phase = "failed";
    failure = reason;
    retry = next;
    log.warn("Document translation needs attention.");
    touch();
  }

  function matches(snapshot: Snapshot): boolean {
    if (presetId !== snapshot.presetId || fileVersion !== snapshot.fileVersion) return false;
    if (source !== snapshot.source || target !== snapshot.target) return false;
    if (ports.channel() !== snapshot.channel) return false;
    const preset = eligible().find((item) => item.id === snapshot.presetId);
    return (
      preset?.engine.kind === "deepl" && preset.engine.credentialRef === snapshot.credentialRef
    );
  }

  function languageProblem(): DocumentSessionFailure | null {
    if (!target || !toDeepLTargetLanguage(target)) return "unsupported-language";
    if (source !== AUTO_LANGUAGE && !toDeepLSourceLanguage(source)) return "unsupported-language";
    if (source !== AUTO_LANGUAGE && source === target) return "same-language";
    return null;
  }

  async function poll(current: number, active: DocumentTranslationJob) {
    if (!live(current)) return;
    phase = "processing";
    failure = null;
    retry = null;
    touch();
    while (live(current)) {
      let status: DocumentTranslationPhase;
      try {
        status = await active.status();
      } catch {
        fail(current, "poll", "status");
        return;
      }
      if (!live(current)) return;
      if (status.status === "error") {
        fail(current, "provider");
        return;
      }
      if (status.status === "done") {
        billedCharacters = status.billedCharacters;
        break;
      }
      await ports.sleep(status.retryAfterMs ?? DOCUMENT_STATUS_DELAY_MS);
    }
    if (!live(current)) return;
    try {
      downloaded = await active.download();
    } catch {
      fail(current, "download-unknown", "download");
      return;
    }
    if (!live(current)) {
      downloaded = null;
      return;
    }
    job = null;
    running = false;
    phase = "ready";
    failure = null;
    retry = null;
    if (shownPreset) ports.onTranslated?.(shownPreset);
    touch();
  }

  async function start() {
    if (running || job) return;
    const problem = languageProblem();
    if (problem) {
      phase = "failed";
      failure = problem;
      touch();
      return;
    }
    const channel = ports.channel();
    const preset = eligible().find((item) => item.id === presetId);
    if (!file || !target || !channel || !preset || preset.engine.kind !== "deepl") {
      phase = "failed";
      failure = "no-preset";
      touch();
      return;
    }
    const current = token;
    const snapshot: Snapshot = {
      presetId: preset.id,
      credentialRef: preset.engine.credentialRef,
      fileVersion,
      source,
      target,
      channel,
    };
    const startedFile = file;
    running = true;
    phase = "uploading";
    failure = null;
    retry = null;
    savedPath = null;
    billedCharacters = null;
    shownPreset = preset.id;
    shownSource = source;
    shownTarget = target;
    shownFile = startedFile.name;
    shownBytes = startedFile.bytes.byteLength;
    touch();
    let key: string | null = null;
    try {
      key = await ports.readCredential(preset.id);
    } catch {
      fail(current, "storage");
      return;
    }
    if (!live(current)) return;
    if (!matches(snapshot)) {
      fail(current, "changed");
      return;
    }
    if (typeof key !== "string" || key.trim().length === 0) {
      fail(current, "missing-key");
      return;
    }
    const apiKey = key;
    key = null;
    try {
      job = await snapshot.channel.execute(
        {
          enabled: true,
          configured: true,
          config: {},
          credentialRef: snapshot.credentialRef,
        },
        {
          filename: startedFile.name,
          bytes: startedFile.bytes,
          sourceLanguage: snapshot.source,
          targetLanguage: snapshot.target,
        },
        {
          credential: { apiKey },
          models: {} as HostServices["models"],
          log: log as Logger,
        },
      );
    } catch {
      job = null;
      fail(current, "upload-unknown");
      return;
    }
    if (!live(current)) {
      job = null;
      return;
    }
    file = { ...startedFile, bytes: new Uint8Array() };
    const active = job;
    await poll(current, active);
  }

  return {
    view(): DocumentSessionView {
      return {
        phase,
        failure,
        fileName: shownFile,
        fileBytes: shownBytes,
        presetId: shownPreset,
        sourceLanguage: shownSource,
        targetLanguage: shownTarget,
        billedCharacters,
        savedPath,
        retry,
      };
    },
    setPreset(id: string) {
      presetId = id;
      if (!running) {
        shownPreset = id;
        touch();
      }
    },
    setSource(language: LanguageId | typeof AUTO_LANGUAGE) {
      source = language;
      if (!running) {
        shownSource = language;
        touch();
      }
    },
    setTarget(language: LanguageId) {
      target = language;
      if (!running) {
        shownTarget = language;
        touch();
      }
    },
    swapLanguages() {
      if (
        running ||
        phase === "ready" ||
        phase === "saving" ||
        phase === "saved" ||
        source === AUTO_LANGUAGE ||
        target === null ||
        toDeepLSourceLanguage(target) === null ||
        toDeepLTargetLanguage(source) === null
      ) {
        return;
      }
      const nextSource = target;
      const nextTarget = source;
      source = nextSource;
      target = nextTarget;
      shownSource = nextSource;
      shownTarget = nextTarget;
      touch();
    },
    refresh() {
      if (running) return;
      if (phase === "ready" || phase === "saved" || phase === "failed") return;
      showIdle();
    },
    select(next: DocumentSessionFile) {
      token += 1;
      running = false;
      job = null;
      downloaded = null;
      fileVersion += 1;
      file = next;
      showIdle();
    },
    discard() {
      token += 1;
      running = false;
      job = null;
      downloaded = null;
      file = null;
      fileVersion += 1;
      showIdle();
    },
    start,
    async checkAgain() {
      if (!job || running) return;
      const current = token;
      running = true;
      if (retry === "download") {
        try {
          downloaded = await job.download();
        } catch {
          fail(current, "download-unknown", "download");
          return;
        }
        if (!live(current)) {
          downloaded = null;
          return;
        }
        job = null;
        running = false;
        phase = "ready";
        failure = null;
        retry = null;
        if (shownPreset) ports.onTranslated?.(shownPreset);
        touch();
        return;
      }
      await poll(current, job);
    },
    async save() {
      if (phase !== "ready" || !downloaded || !shownTarget || !shownFile) return;
      const current = token;
      const bytes = downloaded;
      phase = "saving";
      touch();
      const result = await ports.save({
        name: shownFile,
        bytes,
        sourcePath: file?.sourcePath ?? null,
        targetLanguage: shownTarget,
      });
      if (!live(current)) return;
      if (!result.ok) {
        phase = "ready";
        failure = result.reason === "cancelled" ? null : "save";
        touch();
        return;
      }
      downloaded = null;
      phase = "saved";
      failure = null;
      savedPath = result.path;
      ports.onSaved?.({
        fileName: shownFile,
        savedPath: result.path,
        sourceLanguage: shownSource,
        targetLanguage: shownTarget,
        billedCharacters,
        fileBytes: shownBytes ?? 0,
      });
      touch();
    },
  };
}
