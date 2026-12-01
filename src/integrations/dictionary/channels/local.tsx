// ABOUTME: Local MDict dictionary channel: file and folder sources read by the native module.
// ABOUTME: Its settings preview scans the draft sources and never runs AI.
import { cleanup, effect, platform, signal, Text, View } from "nsh";
import { Switch } from "../../../components/ui/switch";
import { t } from "nsh/i18n";
import localMark from "../../../../assets/icons/icon-park-outline--document-folder.svg";
import { Button } from "../../../components/ui/button";
import { AppDialog } from "../../../components/ui/dialog";
import { Input } from "../../../components/ui/input";
import type {
  CapabilityChannelDefinition,
  ChannelSettingsProps,
} from "../../../framework/integrations";
import { FormField } from "../../../modules/ai/ui/form-field";
import { createLogger } from "../../../services/log";
import {
  nativeDictionaryRuntime,
  type LocalDictionaryRuntime,
  type LocalIndexStatus,
  type LocalLookup,
  type LocalScanError,
  type LocalScanResult,
  type LocalScanSource,
} from "../../../platform/dictionary-native";
import {
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  type DictionaryEntry,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../types";

export interface LocalDictionaryConfig {
  directories: string[];
  files: string[];
  /** Source paths left out of lookup. Omitted means every source is on. */
  disabled?: string[];
}

const MAX_LOCAL_SOURCES = 32;

const log = createLogger("dictionary/local");
const INDEX_STATUS_POLL_MS = 1_000;
const indexRequests = new Map<string, Promise<void>>();

function ensureIndex(runtime: LocalDictionaryRuntime, config: LocalDictionaryConfig): void {
  if (config.files.length + config.directories.length === 0) return;
  const key = [...config.files, ...config.directories].sort().join("\u0000");
  if (indexRequests.has(key)) return;
  const request = runtime
    .indexLocal(config.files, config.directories)
    .then((report) => {
      if (report.failed > 0) {
        log.warn("Some local dictionary sources could not be indexed.", {
          indexed: report.indexed,
          skipped: report.skipped,
          failed: report.failed,
        });
      }
    })
    .catch((error) => log.warn("Could not build the local dictionary index.", error))
    .finally(() => indexRequests.delete(key));
  indexRequests.set(key, request);
}

function readPathList(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const paths: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const trimmed = item.trim();
    if (!trimmed) return null;
    if (!paths.includes(trimmed)) paths.push(trimmed);
  }
  return paths;
}

function parseLocalConfig(raw: unknown): LocalDictionaryConfig | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const directories = readPathList(record.directories);
  const files = readPathList(record.files);
  const disabled = readPathList(record.disabled);
  if (directories === null || files === null || disabled === null) return null;
  if (directories.length + files.length > MAX_LOCAL_SOURCES) return null;
  return { directories, files, disabled };
}

function sourceCount(config: LocalDictionaryConfig): number {
  return config.directories.length + config.files.length;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

type LocalPreviewRow =
  | { kind: "source"; source: LocalScanSource }
  | { kind: "error"; error: LocalScanError };

type LocalPreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; rows: LocalPreviewRow[] }
  | { status: "failed" };

const PREVIEW_ERROR_KEYS: Readonly<Record<string, string>> = {
  open_failed: "settings.dictionary.local.preview.openFailed",
  corrupt: "settings.dictionary.local.preview.corrupt",
  unsupported: "settings.dictionary.local.preview.unsupported",
  limit: "settings.dictionary.local.preview.limit",
  too_many_entries: "settings.dictionary.local.preview.tooManyEntries",
  missing: "settings.dictionary.local.preview.missing",
};

function previewErrorKey(code: string): string {
  return PREVIEW_ERROR_KEYS[code] ?? "settings.dictionary.local.preview.unknown";
}

async function scanConfiguredSources(
  runtime: LocalDictionaryRuntime,
  config: LocalDictionaryConfig,
): Promise<LocalPreviewRow[]> {
  const rows: LocalPreviewRow[] = [];
  for (const directory of config.directories) {
    const result: LocalScanResult = await runtime.scanLocal(directory);
    rows.push(
      ...result.sources.map((source) => ({ kind: "source" as const, source })),
      ...result.errors.map((error) => ({ kind: "error" as const, error })),
    );
  }
  for (const file of config.files) {
    const result: LocalScanResult = await runtime.scanLocal(file);
    rows.push(
      ...result.sources.map((source) => ({ kind: "source" as const, source })),
      ...result.errors.map((error) => ({ kind: "error" as const, error })),
    );
  }
  return rows;
}

function mapFailure(failure: string): DictionaryChannelError {
  switch (failure) {
    case "unconfigured":
      return new DictionaryChannelError("unconfigured");
    case "cancelled":
      return new DictionaryChannelError("cancelled");
    default:
      return new DictionaryChannelError("invalid_response");
  }
}

function mapHit(hit: NonNullable<LocalLookup["hit"]>): DictionaryEntry {
  const entry: DictionaryEntry = {
    found: true,
    term: hit.entry.term,
    phonetics: hit.entry.phonetics.map((phonetic) => ({
      label: phonetic.label,
      ipa: phonetic.ipa,
    })),
    senses: hit.entry.senses.map((sense) => ({
      partOfSpeech: sense.partOfSpeech,
      glosses: sense.glosses,
      ...(sense.example ? { example: sense.example } : {}),
      ...(sense.exampleTranslation ? { exampleTranslation: sense.exampleTranslation } : {}),
    })),
  };
  if (hit.entry.notes && hit.entry.notes.length > 0) entry.notes = hit.entry.notes;
  if (hit.fullEntry) {
    entry.fullEntry = {
      dictionary: hit.fullEntry.dictionary,
      term: hit.fullEntry.term,
      ...(hit.fullEntry.title ? { title: hit.fullEntry.title } : {}),
    };
  }
  return entry;
}

interface LocalDictionarySettingsProps {
  settings: ChannelSettingsProps<LocalDictionaryConfig>;
  runtime: LocalDictionaryRuntime;
}

function LocalDictionarySettings(view: LocalDictionarySettingsProps) {
  // Keep the controlled settings props and their live getters together.
  const props = view.settings;
  const folderDraft = signal("");
  const fileDraft = signal("");
  const draftError = signal<string | null>(null);
  const preview = signal<LocalPreviewState>({ status: "idle" });
  const scriptPrompt = signal<{
    kind: "folder" | "file";
    path: string;
    titles: string[];
  } | null>(null);
  const scriptCheck = signal(false);
  const picking = signal<"folder" | "file" | null>(null);
  const indexState = signal<LocalIndexStatus[] | null>(null);
  let previewRevision = 0;
  let indexGeneration = 0;
  let indexTimer: ReturnType<typeof setTimeout> | undefined;

  const config = () => props.binding.config;
  const total = () => sourceCount(config());
  const canBrowse = () => platform.os === "windows";
  const previewRows = () => {
    const state = preview();
    return state.status === "ready" ? state.rows : [];
  };

  effect(() => {
    const current = config();
    const revision = ++previewRevision;
    if (sourceCount(current) === 0) {
      preview.set({ status: "idle" });
      props.host.onPreviewBusyChange?.(false);
      return;
    }
    preview.set({ status: "loading" });
    props.host.onPreviewBusyChange?.(true);
    void scanConfiguredSources(view.runtime, current)
      .then((rows) => {
        if (revision !== previewRevision) return;
        preview.set({ status: "ready", rows });
        props.host.onPreviewBusyChange?.(false);
      })
      .catch(() => {
        if (revision !== previewRevision) return;
        preview.set({ status: "failed" });
        props.host.onPreviewBusyChange?.(false);
      });
  });

  effect(() => {
    const saved = props.savedBinding;
    const previewStatus = preview().status;
    const generation = ++indexGeneration;
    if (indexTimer !== undefined) {
      clearTimeout(indexTimer);
      indexTimer = undefined;
    }
    if (!saved.enabled || sourceCount(saved.config) === 0 || previewStatus === "loading") {
      indexState.set(null);
      return;
    }
    ensureIndex(view.runtime, saved.config);
    const poll = async () => {
      if (generation !== indexGeneration) return;
      try {
        const statuses = await view.runtime.indexStatus(
          saved.config.files,
          saved.config.directories,
        );
        if (generation !== indexGeneration) return;
        indexState.set(statuses);
        if (statuses.some((status) => status.state === "importing" || status.state === "stale")) {
          indexTimer = setTimeout(() => void poll(), INDEX_STATUS_POLL_MS);
        }
      } catch (error) {
        if (generation !== indexGeneration) return;
        indexState.set(null);
        log.warn("Could not read the local dictionary index status.", error);
      }
    };
    void poll();
  });

  cleanup(() => {
    indexGeneration++;
    if (indexTimer !== undefined) clearTimeout(indexTimer);
  });

  const commitPath = (kind: "folder" | "file", value: string) => {
    const current = config();
    props.onChange(
      kind === "folder"
        ? { directories: [...current.directories, value] }
        : { files: [...current.files, value] },
    );
    if (kind === "folder") folderDraft.set("");
    else fileDraft.set("");
  };

  /** The titles of the dictionaries in `path` whose entries carry scripts. */
  const scriptedTitles = async (path: string): Promise<string[]> => {
    try {
      const scanned = await view.runtime.scanLocal(path);
      return scanned.sources.filter((source) => source.hasScript).map((source) => source.title);
    } catch (error) {
      // A dictionary that cannot be read now is not a reason to block adding it.
      log.warn("Could not check a local dictionary for scripts.", error);
      return [];
    }
  };

  const addPath = async (kind: "folder" | "file", raw: string) => {
    const value = raw.trim();
    if (!value) {
      draftError.set(t("settings.dictionary.local.error.emptyPath"));
      return;
    }
    if (total() >= MAX_LOCAL_SOURCES) {
      draftError.set(t("settings.dictionary.local.error.tooMany"));
      return;
    }
    const current = config();
    const list = kind === "folder" ? current.directories : current.files;
    if (list.includes(value)) {
      draftError.set(t("settings.dictionary.local.error.duplicate"));
      return;
    }
    draftError.set(null);
    scriptCheck.set(true);
    const titles = await scriptedTitles(value);
    scriptCheck.set(false);
    if (titles.length > 0) {
      // The entries run code; the user says they trust where it came from.
      scriptPrompt.set({ kind, path: value, titles });
      return;
    }
    commitPath(kind, value);
  };

  const browse = async (kind: "folder" | "file") => {
    if (picking() !== null) return;
    picking.set(kind);
    draftError.set(null);
    try {
      if (kind === "folder") {
        const picked = await view.runtime.pickLocalDirectory();
        if (picked) await addPath("folder", picked);
      } else {
        const picked = await view.runtime.pickLocalFiles();
        for (const file of picked ?? []) await addPath("file", file);
      }
    } catch (error) {
      log.warn("Could not open the local dictionary picker.", error);
      draftError.set(t("settings.dictionary.local.error.pickFailed"));
    } finally {
      picking.set(null);
    }
  };

  const removePath = (kind: "folder" | "file", value: string) => {
    const current = config();
    draftError.set(null);
    props.onChange(
      kind === "folder"
        ? { directories: current.directories.filter((item) => item !== value) }
        : { files: current.files.filter((item) => item !== value) },
    );
  };

  const setSourceEnabled = (path: string, enabled: boolean) => {
    const current = config().disabled ?? [];
    const disabled = enabled
      ? current.filter((item) => item !== path)
      : current.includes(path)
        ? current
        : [...current, path];
    props.onChange({ disabled });
  };

  return (
    <View class="gap-4">
      <FormField label={t("settings.dictionary.local.folders")}>
        <View class="gap-2">
          <View class="flex-row items-center gap-2">
            <View class="min-w-0 flex-1">
              <Input
                testID="settings-dictionary-local-folder-input"
                value={folderDraft()}
                placeholder={t("settings.dictionary.local.folderPath")}
                disabled={props.disabled}
                accessibilityLabel={t("settings.dictionary.local.folderPath")}
                onChange={(value) => folderDraft.set(value)}
              />
            </View>
            <Button
              testID="settings-dictionary-local-add-folder"
              variant="secondary"
              size="sm"
              label={t("settings.dictionary.local.add")}
              disabled={props.disabled}
              onPress={() => addPath("folder", folderDraft())}
            />
            <If when={canBrowse()}>
              <Button
                testID="settings-dictionary-local-browse-folder"
                variant="ghost"
                size="sm"
                label={
                  picking() === "folder"
                    ? t("settings.dictionary.local.opening")
                    : t("settings.dictionary.local.browse")
                }
                disabled={props.disabled || picking() !== null}
                onPress={() => void browse("folder")}
              />
            </If>
          </View>
          {config().directories.map((directory) => (
            <View class="flex-row items-center justify-between gap-2 rounded-md bg-surface-control px-2 py-1">
              <Text class="min-w-0 flex-1 truncate text-xs text-foreground">{directory}</Text>
              <Button
                testID={`settings-dictionary-local-remove-folder-${directory}`}
                variant="ghost"
                size="xs"
                label={t("settings.dictionary.local.remove")}
                accessibilityLabel={t("settings.dictionary.local.removePath", { path: directory })}
                disabled={props.disabled}
                onPress={() => removePath("folder", directory)}
              />
            </View>
          ))}
        </View>
      </FormField>

      <FormField label={t("settings.dictionary.local.files")}>
        <View class="gap-2">
          <View class="flex-row items-center gap-2">
            <View class="min-w-0 flex-1">
              <Input
                testID="settings-dictionary-local-file-input"
                value={fileDraft()}
                placeholder={t("settings.dictionary.local.filePath")}
                disabled={props.disabled}
                accessibilityLabel={t("settings.dictionary.local.filePath")}
                onChange={(value) => fileDraft.set(value)}
              />
            </View>
            <Button
              testID="settings-dictionary-local-add-file"
              variant="secondary"
              size="sm"
              label={t("settings.dictionary.local.add")}
              disabled={props.disabled}
              onPress={() => addPath("file", fileDraft())}
            />
            <If when={canBrowse()}>
              <Button
                testID="settings-dictionary-local-browse-file"
                variant="ghost"
                size="sm"
                label={
                  picking() === "file"
                    ? t("settings.dictionary.local.opening")
                    : t("settings.dictionary.local.browse")
                }
                disabled={props.disabled || picking() !== null}
                onPress={() => void browse("file")}
              />
            </If>
          </View>
          {config().files.map((file) => (
            <View class="flex-row items-center justify-between gap-2 rounded-md bg-surface-control px-2 py-1">
              <Text class="min-w-0 flex-1 truncate text-xs text-foreground">{file}</Text>
              <Button
                testID={`settings-dictionary-local-remove-file-${file}`}
                variant="ghost"
                size="xs"
                label={t("settings.dictionary.local.remove")}
                accessibilityLabel={t("settings.dictionary.local.removePath", { path: file })}
                disabled={props.disabled}
                onPress={() => removePath("file", file)}
              />
            </View>
          ))}
        </View>
      </FormField>

      <If when={draftError() !== null}>
        <Text
          testID="settings-dictionary-local-error"
          role="alert"
          class="text-xs text-destructive"
        >
          {draftError() ?? ""}
        </Text>
      </If>

      <View testID="settings-dictionary-local-preview" class="gap-1.5">
        <Text class="text-xs font-medium text-muted-foreground">
          {t("settings.dictionary.local.preview.title")}
        </Text>
        <If when={preview().status === "idle"}>
          <Text class="text-xs text-muted-foreground">
            {t("settings.dictionary.local.preview.empty")}
          </Text>
        </If>
        <If when={preview().status === "loading"}>
          <Text class="text-xs text-muted-foreground">
            {t("settings.dictionary.local.preview.loading")}
          </Text>
        </If>
        <If when={preview().status === "failed"}>
          <Text class="text-xs text-destructive">
            {t("settings.dictionary.local.preview.failed")}
          </Text>
        </If>
        <If when={preview().status === "ready"}>
          <View class="gap-1">
            {previewRows().map((row, index) =>
              row.kind === "source" ? (
                <View
                  testID={`settings-dictionary-local-source-${index}`}
                  class="flex-row items-center gap-2 rounded-md border border-border px-2 py-1.5"
                >
                  <View class="min-w-0 flex-1 gap-0.5">
                    <Text class="truncate text-xs font-medium text-foreground">
                      {row.source.title || t("settings.dictionary.local.preview.untitled")}
                    </Text>
                    <Text class="text-xs text-muted-foreground">
                      {t("settings.dictionary.local.preview.source", {
                        entries: row.source.entries,
                        size: formatBytes(row.source.bytes),
                        resources: `${row.source.hasResources ? t("settings.dictionary.local.preview.resources") : ""}${row.source.hasScript ? t("settings.dictionary.local.preview.scripts") : ""}`,
                      })}
                    </Text>
                  </View>
                  <Switch
                    testID={`settings-dictionary-local-enabled-${index}`}
                    size="sm"
                    checked={!(config().disabled ?? []).includes(row.source.path)}
                    disabled={props.disabled}
                    accessibilityLabel={t("settings.dictionary.enableLabel", {
                      name: row.source.title || t("settings.dictionary.local.preview.untitled"),
                    })}
                    onChange={(checked) => setSourceEnabled(row.source.path, checked)}
                  />
                </View>
              ) : (
                <View
                  testID={`settings-dictionary-local-error-${index}`}
                  class="gap-0.5 rounded-md border border-destructive/40 px-2 py-1.5"
                >
                  <Text class="truncate text-xs text-foreground">{row.error.path}</Text>
                  <Text class="text-xs text-destructive">{t(previewErrorKey(row.error.code))}</Text>
                </View>
              ),
            )}
          </View>
        </If>
      </View>

      <If
        when={(indexState() ?? []).some(
          (status) => status.state === "importing" || status.state === "stale",
        )}
      >
        <Text testID="settings-dictionary-local-index-status" class="text-xs text-muted-foreground">
          {t("settings.dictionary.local.indexing")}
        </Text>
      </If>
      <If
        when={
          !(indexState() ?? []).some(
            (status) => status.state === "importing" || status.state === "stale",
          ) && (indexState() ?? []).some((status) => status.state === "failed")
        }
      >
        <Text
          testID="settings-dictionary-local-index-failed"
          role="alert"
          class="text-xs text-destructive"
        >
          {t("settings.dictionary.local.indexFailed")}
        </Text>
      </If>

      <AppDialog
        testID="settings-dictionary-local-script-dialog"
        open={scriptPrompt() !== null}
        onOpenChange={(open) => {
          if (!open) scriptPrompt.set(null);
        }}
        title={t("settings.dictionary.local.script.title")}
        description={t("settings.dictionary.local.script.description")}
        size="md"
        footer={
          <View class="flex-row justify-end gap-2">
            <Button
              testID="settings-dictionary-local-script-cancel"
              variant="outline"
              size="sm"
              label={t("common.cancel")}
              onPress={() => scriptPrompt.set(null)}
            />
            <Button
              testID="settings-dictionary-local-script-continue"
              variant="primary"
              size="sm"
              label={t("settings.dictionary.local.script.confirm")}
              onPress={() => {
                const pending = scriptPrompt();
                scriptPrompt.set(null);
                if (pending) commitPath(pending.kind, pending.path);
              }}
            />
          </View>
        }
      >
        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">
            {t("settings.dictionary.local.script.list")}
          </Text>
          <Each of={scriptPrompt()?.titles ?? []}>
            {(title) => <Text class="text-sm text-foreground">{title()}</Text>}
          </Each>
        </View>
      </AppDialog>
    </View>
  );
}

/** Creates the local MDict channel over a native runtime, so tests can substitute one. */
export function createLocalDictionaryChannel(
  runtime: LocalDictionaryRuntime,
): CapabilityChannelDefinition<
  LocalDictionaryConfig,
  DictionaryLookupInput,
  DictionaryLookupResult
> {
  return {
    id: "local",
    capability: "dictionary",
    labelKey: "settings.dictionary.local.title",
    icon: localMark,
    configurable: true,
    config: {
      parse: parseLocalConfig,
      defaults: () => ({ directories: [], files: [], disabled: [] }),
    },
    credential: null,
    describe: (binding) => {
      const count = sourceCount(binding.config);
      return count > 0
        ? t("settings.dictionary.local.sources", { count })
        : t("settings.dictionary.notConfigured");
    },
    validate: ({ config }) =>
      sourceCount(config) > 0
        ? { ok: true }
        : { ok: false, key: "settings.dictionary.local.error.empty" },
    saveAvailable: ({ config }) =>
      sourceCount(config) > 0 && sourceCount(config) <= MAX_LOCAL_SOURCES,
    readiness: async (binding) => {
      if (sourceCount(binding.config) === 0) return { ready: false, reason: "unconfigured" };
      try {
        const available = await runtime.sourcesAvailable(
          binding.config.files,
          binding.config.directories,
        );
        return available ? { ready: true } : { ready: false, reason: "unconfigured" };
      } catch {
        return { ready: false, reason: "unconfigured" };
      }
    },
    execute: async (binding, input) => {
      if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
      let lookup: LocalLookup;
      try {
        lookup = await runtime.lookupLocal(
          input.term,
          binding.config.files,
          binding.config.directories,
          binding.config.disabled ?? [],
        );
      } catch {
        throw new DictionaryChannelError("invalid_response");
      }
      if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
      if (lookup.indexPending) ensureIndex(runtime, binding.config);
      const hits = lookup.hits?.length ? lookup.hits : lookup.hit ? [lookup.hit] : [];
      if (hits.length > 0) {
        const entries = hits.map((hit) => mapHit(hit));
        const entry = entries[0];
        if (!entry) return { kind: "not_found", term: input.term };
        return { kind: "entry", entry, entries };
      }
      if (lookup.failure) throw mapFailure(lookup.failure);
      return { kind: "not_found", term: input.term };
    },
    failureKey: (reason) =>
      isDictionaryChannelFailure(reason) ? dictionaryFailureKey(reason) : null,
    Settings: (props) => <LocalDictionarySettings settings={props} runtime={runtime} />,
  };
}

export const localDictionaryChannel = createLocalDictionaryChannel(nativeDictionaryRuntime);
