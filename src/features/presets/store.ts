import { computed, signal, Storage } from "nsh";
import { t } from "nsh/i18n";
import { documentTranslationAvailable } from "../../integrations/document-translation";
import { runConfigurationWrite } from "../../framework/configuration-access";
import { createLogger } from "../../services/log";
import { googleCloudUsageStorageKey } from "./google-cloud-usage";
import { readAvailableModelChoices, resolveModelThinkingLevels } from "./model-choices";
import { isValidStoredPreset, parsePresetEnvelope, PRESETS_STORAGE_KEY } from "./persistence";
import {
  PresetsStoreError,
  type SavePresetInput,
  type ModelChoiceId,
  type PresetsStorage,
  type PresetsStore,
  type PresetsStoreStatus,
  type TranslationPreset,
} from "./types";
import {
  validatePresetForSave,
  type ThinkingLevelLookup,
  type ValidatedPresetPayload,
} from "./validation";

export { PRESETS_STORAGE_KEY };

type CredentialEngineKind = "deepl" | "google-cloud";

export const DEEPL_CREDENTIAL_KEY_PREFIX = "presets.v1.deeplKeys.";
export const DEEPLX_TOKEN_KEY_PREFIX = "presets.v1.deeplxTokens.";
export const GOOGLE_CLOUD_CREDENTIAL_KEY_PREFIX = "presets.v1.googleCloudKeys.";

const log = createLogger("presets/store");

/** Storage key for one DeepL preset's key, addressed by its non-secret reference. */
export function deepLCredentialStorageKey(ref: string): string {
  return `${DEEPL_CREDENTIAL_KEY_PREFIX}${ref}`;
}

/** Storage key for one Google Cloud preset's key, addressed by its non-secret reference. */
export function googleCloudCredentialStorageKey(ref: string): string {
  return `${GOOGLE_CLOUD_CREDENTIAL_KEY_PREFIX}${ref}`;
}

/** Storage key for one DeepLX server token, addressed by its non-secret reference. */
export function deeplxTokenStorageKey(ref: string): string {
  return `${DEEPLX_TOKEN_KEY_PREFIX}${ref}`;
}

/** Whether one preset is enabled and configured for provider-native document upload. */
export function supportsNativeDocumentTranslation(
  preset: TranslationPreset,
  available = documentTranslationAvailable(),
): boolean {
  return (
    available &&
    preset.enabled &&
    preset.engine.kind === "deepl" &&
    preset.engine.documentTranslationEnabled === true &&
    preset.engine.credentialRef !== null &&
    preset.engine.credentialRef.trim().length > 0
  );
}

/**
 * Enabled DeepL presets the user opted into document translation.
 * A missing flag is off. This does not read the key or contact the network.
 */
export function eligibleDocumentTranslationPresets(
  records: readonly TranslationPreset[],
  available = documentTranslationAvailable(),
): TranslationPreset[] {
  if (!available) return [];
  return records.filter((preset) => supportsNativeDocumentTranslation(preset, true));
}

function parseStoredPresets(raw: string): unknown[] {
  const parsed = parsePresetEnvelope(raw);
  if (!parsed.ok) {
    throw new PresetsStoreError(
      parsed.code === "unsupported_version" ? "storage_unsupported_version" : "storage_malformed",
      t(
        parsed.code === "unsupported_version"
          ? "presets.error.storageUnsupportedVersion"
          : "presets.error.storageMalformed",
      ),
    );
  }
  return parsed.items;
}

function writeFailure(error: unknown): PresetsStoreError {
  const detail = error instanceof Error ? error.message : String(error);
  return new PresetsStoreError(
    "storage_write_failed",
    t("presets.error.storageWriteFailed", { detail }),
    { cause: error },
  );
}

async function writePresets(storage: PresetsStorage, items: unknown[]): Promise<void> {
  try {
    await storage.setItem(PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, items }));
  } catch (error) {
    throw writeFailure(error);
  }
}

/** Storage key for one engine's credential, addressed by its non-secret reference. */
function credentialStorageKey(kind: CredentialEngineKind, ref: string): string {
  return kind === "deepl" ? deepLCredentialStorageKey(ref) : googleCloudCredentialStorageKey(ref);
}

/** Removes a deleted preset's monthly usage; it is a local counter, not preset data. */
async function removeUsageQuietly(storage: PresetsStorage, presetId: string): Promise<void> {
  try {
    await storage.removeItem(googleCloudUsageStorageKey(presetId));
  } catch {
    log.warn("Could not remove a deleted Google Cloud preset's character usage.");
  }
}

/** Removes an unused DeepLX server token without undoing a committed record or leaking it. */
async function removeDeepLXTokenQuietly(storage: PresetsStorage, ref: string): Promise<void> {
  try {
    await storage.removeItem(deeplxTokenStorageKey(ref));
  } catch {
    log.warn("Could not remove an unused DeepLX server token.");
  }
}

/** Removes an orphaned key without undoing a committed record or leaking the secret. */
async function removeSecretQuietly(
  storage: PresetsStorage,
  kind: CredentialEngineKind,
  ref: string,
): Promise<void> {
  try {
    await storage.removeItem(credentialStorageKey(kind, ref));
  } catch {
    log.warn(
      kind === "deepl"
        ? "Could not remove an unused DeepL API key."
        : "Could not remove an unused Google Cloud API key.",
    );
  }
}

export function createPresetsStore(
  storage: PresetsStorage,
  readModelChoices: () => readonly ModelChoiceId[],
  readThinkingLevels?: ThinkingLevelLookup,
): PresetsStore {
  // Keep skipped entries in storage even when the user changes a readable preset.
  const itemsSignal = signal<unknown[]>([]);
  const records = computed(() => itemsSignal().filter(isValidStoredPreset));
  const statusSignal = signal<PresetsStoreStatus>({ kind: "idle" });
  const mutatingSignal = signal<boolean>(false);

  function assertReadyForMutation(): void {
    if (statusSignal().kind !== "ready") {
      throw new PresetsStoreError("storage_unreadable", t("presets.error.storageUnreadable"));
    }
    if (mutatingSignal()) {
      throw new PresetsStoreError("mutation_in_progress", t("presets.error.mutationInProgress"));
    }
  }

  const replaceItems = (existing: TranslationPreset | null, record: TranslationPreset) => {
    const items = itemsSignal();
    return existing ? items.map((item) => (item === existing ? record : item)) : [...items, record];
  };

  // The new key is written before its record, so an interrupted replacement never breaks a preset.
  const saveCredentialPreset = async (
    existing: TranslationPreset | null,
    meta: Pick<ValidatedPresetPayload, "name" | "enabled">,
    engine:
      | { kind: "deepl"; apiKey: string | null; documentTranslationEnabled: boolean }
      | { kind: "google-cloud"; apiKey: string | null },
    now: string,
  ): Promise<TranslationPreset> => {
    const previousRef =
      existing !== null && existing.engine.kind === engine.kind
        ? existing.engine.credentialRef
        : null;
    let nextRef = previousRef;
    let wroteSecret = false;

    if (engine.apiKey !== null) {
      nextRef = crypto.randomUUID();
      try {
        await storage.setItem(credentialStorageKey(engine.kind, nextRef), engine.apiKey);
      } catch (error) {
        throw writeFailure(error);
      }
      wroteSecret = true;
    }
    const keepsMissingReference =
      engine.apiKey === null &&
      existing !== null &&
      existing.engine.kind === engine.kind &&
      existing.engine.credentialRef === null;
    if (nextRef === null && !keepsMissingReference) {
      throw engine.kind === "deepl"
        ? new PresetsStoreError("deepl_key_required", t("presets.error.deeplKeyRequired"), {
            field: "deeplKey",
          })
        : new PresetsStoreError(
            "google_cloud_key_required",
            t("presets.error.googleCloudKeyRequired"),
            { field: "googleCloudKey" },
          );
    }

    const record: TranslationPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name: meta.name,
      enabled: meta.enabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      engine:
        engine.kind === "deepl"
          ? {
              kind: "deepl",
              credentialRef: nextRef,
              documentTranslationEnabled: engine.documentTranslationEnabled,
            }
          : { kind: "google-cloud", credentialRef: nextRef },
    };
    const next = replaceItems(existing, record);

    try {
      await writePresets(storage, next);
    } catch (error) {
      if (wroteSecret && nextRef !== null) await removeSecretQuietly(storage, engine.kind, nextRef);
      throw error;
    }
    itemsSignal.set(next);

    // The record now points at the new key; the replaced one is removable.
    if (wroteSecret && previousRef !== null) {
      await removeSecretQuietly(storage, engine.kind, previousRef);
    }
    return record;
  };

  // A DeepLX endpoint may change without a new token, which clears the old token after the commit.
  const saveDeepLXPreset = async (
    existing: TranslationPreset | null,
    meta: Pick<ValidatedPresetPayload, "name" | "enabled">,
    engine: { endpointUrl: string; token: string | null | undefined },
    now: string,
  ): Promise<TranslationPreset> => {
    const previous =
      existing !== null && existing.engine.kind === "deeplx" ? existing.engine : null;
    const previousRef = previous?.credentialRef ?? null;
    const endpointChanged = previous === null || previous.endpointUrl !== engine.endpointUrl;

    let nextRef = previousRef;
    if (engine.token === null || (engine.token === undefined && endpointChanged)) {
      nextRef = null;
    }

    let wroteToken = false;
    if (typeof engine.token === "string") {
      nextRef = crypto.randomUUID();
      try {
        await storage.setItem(deeplxTokenStorageKey(nextRef), engine.token);
      } catch (error) {
        throw writeFailure(error);
      }
      wroteToken = true;
    }

    const record: TranslationPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name: meta.name,
      enabled: meta.enabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      engine: { kind: "deeplx", endpointUrl: engine.endpointUrl, credentialRef: nextRef },
    };
    const next = replaceItems(existing, record);

    try {
      await writePresets(storage, next);
    } catch (error) {
      if (wroteToken && nextRef !== null) await removeDeepLXTokenQuietly(storage, nextRef);
      throw error;
    }
    itemsSignal.set(next);

    // The record now points at the new token or none; the replaced one is removable.
    if (previousRef !== null && previousRef !== nextRef) {
      await removeDeepLXTokenQuietly(storage, previousRef);
    }
    return record;
  };

  const readDeepLXToken = async (ref: string | null): Promise<string | null> => {
    if (ref === null) return null;
    let raw: string | null;
    try {
      raw = await storage.getItem(deeplxTokenStorageKey(ref));
    } catch (error) {
      throw new PresetsStoreError("storage_read_failed", t("presets.error.deeplxTokenUnreadable"), {
        cause: error,
      });
    }
    const trimmed = raw?.trim();
    return trimmed ? trimmed : null;
  };

  const readCredential = async (
    presetId: string,
    kind: CredentialEngineKind,
  ): Promise<string | null> => {
    const record = records().find((item) => item.id === presetId);
    if (!record || record.engine.kind !== kind) return null;
    if (record.engine.credentialRef === null) return null;
    let raw: string | null;
    try {
      raw = await storage.getItem(credentialStorageKey(kind, record.engine.credentialRef));
    } catch (error) {
      if (kind === "deepl") {
        const detail = error instanceof Error ? error.message : String(error);
        throw new PresetsStoreError(
          "storage_read_failed",
          t("presets.error.storageReadFailed", { detail }),
          { cause: error },
        );
      }
      throw new PresetsStoreError(
        "storage_read_failed",
        t("presets.error.googleCloudKeyUnreadable"),
        { cause: error },
      );
    }
    const trimmed = raw?.trim();
    return trimmed ? trimmed : null;
  };

  return {
    load: async () => {
      statusSignal.set({ kind: "loading" });
      let raw: string | null;
      try {
        raw = await storage.getItem(PRESETS_STORAGE_KEY);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        itemsSignal.set([]);
        statusSignal.set({
          kind: "error",
          key: "storage_read_failed",
          message: t("presets.error.storageReadFailed", { detail }),
        });
        return;
      }

      try {
        const items = raw === null ? [] : parseStoredPresets(raw);
        itemsSignal.set(items);
        statusSignal.set({ kind: "ready", skippedCount: items.length - records().length });
      } catch (error) {
        itemsSignal.set([]);
        if (error instanceof PresetsStoreError) {
          statusSignal.set({ kind: "error", key: error.key, message: error.message });
        } else {
          statusSignal.set({
            kind: "error",
            key: "storage_malformed",
            message: t("presets.error.storageMalformed"),
          });
        }
      }
    },
    records,
    status: () => statusSignal(),
    mutating: () => mutatingSignal(),
    save: async (input: SavePresetInput) => {
      assertReadyForMutation();

      const existing = input.id ? (records().find((item) => item.id === input.id) ?? null) : null;
      if (input.id && !existing) {
        throw new PresetsStoreError("not_found", t("presets.error.notFound"));
      }

      // DeepL presets never consult the Models snapshot.
      const availableIds =
        input.engine?.kind === "ai"
          ? new Set(readModelChoices().map((choice) => choice.id))
          : new Set<string>();
      const validated = validatePresetForSave(input, availableIds, existing, readThinkingLevels);
      const now = new Date().toISOString();

      mutatingSignal.set(true);
      try {
        return await runConfigurationWrite("presets", async () => {
          if (validated.engine.kind === "deeplx") {
            return await saveDeepLXPreset(existing, validated, validated.engine, now);
          }

          if (validated.engine.kind === "deepl" || validated.engine.kind === "google-cloud") {
            return await saveCredentialPreset(existing, validated, validated.engine, now);
          }

          const engine =
            validated.engine.kind === "ai"
              ? validated.engine.engine
              : ({ kind: "google-web" } as const);
          const record: TranslationPreset = {
            id: existing?.id ?? crypto.randomUUID(),
            name: validated.name,
            enabled: validated.enabled,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            engine,
          };
          const next = replaceItems(existing, record);
          await writePresets(storage, next);
          itemsSignal.set(next);
          return record;
        });
      } finally {
        mutatingSignal.set(false);
      }
    },
    rename: async (id: string, name: string) => {
      assertReadyForMutation();

      const trimmed = name.trim();
      if (!trimmed) {
        throw new PresetsStoreError("name_required", t("presets.error.nameRequired"), {
          field: "name",
        });
      }
      const existing = records().find((item) => item.id === id);
      if (!existing) {
        throw new PresetsStoreError("not_found", t("presets.error.notFound"));
      }
      if (existing.name === trimmed) {
        return existing;
      }

      const record: TranslationPreset = {
        ...existing,
        name: trimmed,
        updatedAt: new Date().toISOString(),
      };
      const next = replaceItems(existing, record);

      mutatingSignal.set(true);
      try {
        return await runConfigurationWrite("presets", async () => {
          await writePresets(storage, next);
          itemsSignal.set(next);
          return record;
        });
      } finally {
        mutatingSignal.set(false);
      }
    },
    setEnabled: async (id: string, enabled: boolean) => {
      assertReadyForMutation();

      const existing = records().find((item) => item.id === id);
      if (!existing) {
        throw new PresetsStoreError("not_found", t("presets.error.notFound"));
      }
      if (existing.enabled === enabled) {
        return existing;
      }

      const record: TranslationPreset = {
        ...existing,
        enabled,
        updatedAt: new Date().toISOString(),
      };
      const next = replaceItems(existing, record);

      mutatingSignal.set(true);
      try {
        return await runConfigurationWrite("presets", async () => {
          await writePresets(storage, next);
          itemsSignal.set(next);
          return record;
        });
      } finally {
        mutatingSignal.set(false);
      }
    },
    remove: async (id: string) => {
      assertReadyForMutation();

      const existing = records().find((item) => item.id === id);
      if (!existing) {
        throw new PresetsStoreError("not_found", t("presets.error.notFound"));
      }
      const next = itemsSignal().filter((item) => item !== existing);

      mutatingSignal.set(true);
      try {
        return await runConfigurationWrite("presets", async () => {
          await writePresets(storage, next);
          itemsSignal.set(next);
          if (existing.engine.kind === "deepl" || existing.engine.kind === "google-cloud") {
            if (existing.engine.credentialRef !== null) {
              await removeSecretQuietly(
                storage,
                existing.engine.kind,
                existing.engine.credentialRef,
              );
            }
          }
          if (existing.engine.kind === "deeplx" && existing.engine.credentialRef !== null) {
            await removeDeepLXTokenQuietly(storage, existing.engine.credentialRef);
          }
          if (existing.engine.kind === "google-cloud") {
            await removeUsageQuietly(storage, existing.id);
          }
        });
      } finally {
        mutatingSignal.set(false);
      }
    },
    readDeepLCredential: (presetId: string) => readCredential(presetId, "deepl"),
    readGoogleCloudCredential: (presetId: string) => readCredential(presetId, "google-cloud"),
    readDeepLXToken,
  };
}

export const presetsStore = createPresetsStore(
  Storage,
  readAvailableModelChoices,
  resolveModelThinkingLevels,
);
