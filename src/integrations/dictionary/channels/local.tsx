import {
  cleanup,
  computed,
  effect,
  Image,
  platform,
  setAccessibilityFocus,
  signal,
  Text,
  View,
  untracked,
  type ViewRef,
} from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import localMark from "../../../../assets/icons/icon-park-outline--document-folder.svg";
import { motion } from "../../../components/motion";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { AppDialog } from "../../../components/ui/dialog";
import { Icon } from "../../../components/ui/icon";
import { Input } from "../../../components/ui/input";
import { ReorderGrip } from "../../../components/ui/reorder-grip";
import { Select } from "../../../components/ui/select";
import { Switch } from "../../../components/ui/switch";
import { buildTooltip } from "../../../components/ui/tooltip";
import { createVerticalReorder } from "../../../components/vertical-reorder";
import type {
  CapabilityChannelDefinition,
  ChannelSettingsProps,
} from "../../../framework/integrations";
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
import { canOpenFolder, openFolder } from "../../../platform/folders";
import {
  DictionaryChannelError,
  dictionaryFailureKey,
  isDictionaryChannelFailure,
  type DictionaryEntry,
  type DictionaryLookupInput,
  type DictionaryLookupResult,
} from "../types";
import { LocalImportCard, type LocalPathKind, type LocalSourceItem } from "./local-import-card";
import { fallbackPathKind, parseDroppedUris, parsePathInput, sourceDirectory } from "./local-paths";

export interface LocalDictionaryConfig {
  directories: string[];
  files: string[];
  recursive?: boolean;
  /** Dictionary paths in user-defined lookup order. */
  priority?: string[];
  /** Source paths left out of lookup. Omitted means every source is on. */
  disabled?: string[];
}

const MAX_LOCAL_SOURCES = 32;
// Threshold for side-by-side preview header and single-line dictionary metadata rows.
const MIN_WIDTH_FOR_WIDE_LAYOUT = 560;

const log = createLogger("dictionary/local");
const INDEX_STATUS_POLL_MS = 1_000;
const indexRequests = new Map<string, Promise<void>>();

function ensureIndex(
  runtime: LocalDictionaryRuntime,
  config: LocalDictionaryConfig,
): Promise<void> | undefined {
  if (sourceCount(config) === 0) return;
  const recursive = config.recursive === true;
  const key = scanKey(config);
  const existing = indexRequests.get(key);
  if (existing) return existing;
  const request = runtime
    .indexLocal(config.files, config.directories, recursive)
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
  return request;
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
  const priority = readPathList(record.priority);
  if (directories === null || files === null || disabled === null || priority === null) return null;
  if (directories.length + files.length > MAX_LOCAL_SOURCES) return null;
  const recursive = record.recursive;
  if (recursive !== undefined && typeof recursive !== "boolean") return null;
  return {
    directories,
    files,
    disabled,
    ...(recursive === undefined ? {} : { recursive }),
    ...(record.priority === undefined ? {} : { priority }),
  };
}

function scanKey(config: LocalDictionaryConfig): string {
  return JSON.stringify([config.files, config.directories, config.recursive === true]);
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

type ReadyPreview = {
  status: "ready";
  rows: LocalPreviewRow[];
  scans: Map<string, LocalScanResult>;
};

type LocalPreviewState = ReadyPreview | { status: "idle" | "loading" | "failed" };

interface PreviewSnapshot {
  key: string;
  result: ReadyPreview;
}

// One ready view per runtime. Native scans revalidate every cached file independently.
const previewSnapshots = new WeakMap<LocalDictionaryRuntime, PreviewSnapshot>();

const PREVIEW_ERROR_KEYS: Readonly<Record<string, TranslationKey>> = {
  open_failed: "settings.dictionary.local.preview.openFailed",
  corrupt: "settings.dictionary.local.preview.corrupt",
  unsupported: "settings.dictionary.local.preview.unsupported",
  limit: "settings.dictionary.local.preview.limit",
  too_many_entries: "settings.dictionary.local.preview.tooManyEntries",
  missing: "settings.dictionary.local.preview.missing",
};

function previewErrorKey(code: string): TranslationKey {
  return PREVIEW_ERROR_KEYS[code] ?? "settings.dictionary.local.preview.unknown";
}

function previewRowPath(row: LocalPreviewRow): string {
  return row.kind === "source" ? row.source.path : row.error.path;
}

function dictionaryCountLabel(count: number): string {
  return t(
    count === 1
      ? "settings.dictionary.local.preview.dictionaryOne"
      : "settings.dictionary.local.preview.dictionaryCount",
    { count },
  );
}

async function scanConfiguredSources(
  runtime: LocalDictionaryRuntime,
  config: LocalDictionaryConfig,
): Promise<ReadyPreview> {
  const scans = new Map<string, LocalScanResult>();
  const rows = new Map<string, LocalPreviewRow>();
  const directories = new Set(config.directories);
  for (const path of new Set([...config.files, ...directories])) {
    let result: LocalScanResult;
    try {
      result = await runtime.scanLocal(path, directories.has(path) && config.recursive === true);
    } catch (error) {
      log.warn("Could not scan a local dictionary path.", error);
      result = {
        sources: [],
        errors: [{ path, code: typeof error === "string" ? error : "open_failed" }],
      };
    }
    scans.set(path, result);
    for (const source of result.sources) rows.set(source.path, { kind: "source", source });
    for (const error of result.errors) {
      if (!rows.has(error.path)) rows.set(error.path, { kind: "error", error });
    }
  }
  return { status: "ready", rows: [...rows.values()], scans };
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

export function mapLocalHit(hit: NonNullable<LocalLookup["hit"]>): DictionaryEntry {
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
  if (hit.sourceId) entry.sourceId = hit.sourceId;
  if (hit.sourceTitle) entry.sourceTitle = hit.sourceTitle;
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

function pngDataUri(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

/** The dictionary's same-name PNG, or the book icon when that file is absent. */
function DictionaryMark(props: { path: string; runtime: LocalDictionaryRuntime }) {
  const cover = signal<string | null>(null);

  effect(() => {
    const path = props.path;
    let current = true;
    void props.runtime.readCover(path).then(
      (bytes) => {
        if (!current) return;
        cover.set(bytes.byteLength > 0 ? pngDataUri(bytes) : null);
      },
      (error: unknown) => {
        if (!current) return;
        log.warn("Could not read the dictionary cover.", error);
        cover.set(null);
      },
    );
    cleanup(() => {
      current = false;
    });
  });

  const shown = () => cover() !== null;
  return (
    <View
      testID={`settings-dictionary-local-mark-${props.path}`}
      class={`size-10 shrink-0 overflow-hidden rounded-lg ${
        shown() ? "" : "items-center justify-center bg-brand-soft"
      }`}
    >
      <If
        when={shown()}
        else={<Icon name="mdi:book-open-variant-outline" tone="brand" class="size-5" />}
      >
        <Image
          testID={`settings-dictionary-local-cover-${props.path}`}
          src={cover() ?? ""}
          accessibilityElementsHidden={true}
          class="size-full object-cover"
          onError={() => cover.set(null)}
        />
      </If>
    </View>
  );
}

function LocalDictionarySettings(view: LocalDictionarySettingsProps) {
  // Keep the controlled settings props and their live getters together.
  const props = view.settings;
  const pathDraft = signal("");
  const search = signal("");
  const sortBy = signal<"priority" | "entries">("priority");
  const wide = signal(false);
  const draftError = signal<string | null>(null);
  const initialPreview = previewSnapshots.get(view.runtime);
  const preview = signal<LocalPreviewState>(
    initialPreview?.key === scanKey(props.binding.config)
      ? initialPreview.result
      : { status: "idle" },
  );
  const checkingPreview = signal(false);
  const scriptPrompt = signal<{
    titles: string[];
    apply: () => void;
  } | null>(null);
  const scriptCheck = signal(false);
  const classifying = signal(false);
  const picking = signal<LocalPathKind | null>(null);
  const indexState = signal<LocalIndexStatus[] | null>(null);
  let preparedPreview: PreviewSnapshot | undefined;
  let previewRevision = 0;
  let indexGeneration = 0;
  let indexTimer: ReturnType<typeof setTimeout> | undefined;
  let recursiveSwitch: ViewRef | undefined;
  let scriptReturnFocus: ViewRef | undefined;

  const config = () => props.binding.config;
  const configuredSources = computed<LocalSourceItem[]>(() => [
    ...config().directories.map((path) => ({ kind: "folder" as const, path })),
    ...config().files.map((path) => ({ kind: "file" as const, path })),
  ]);
  const previewKey = computed(() => scanKey(config()));
  const savedScanKey = computed(() => {
    const saved = props.savedBinding;
    return saved.enabled ? scanKey(saved.config) : null;
  });
  const total = () => sourceCount(config());
  const canBrowse = () => platform.os === "windows" || platform.os === "macos";
  const previewRows = computed(() => {
    const state = preview();
    return state.status === "ready" ? state.rows : [];
  });
  const dictionaryCount = computed(
    () => previewRows().filter((row) => row.kind === "source").length,
  );
  const indexByPath = computed(
    () => new Map((indexState() ?? []).map((status) => [status.path, status.state])),
  );
  const indexBusy = computed(() =>
    (indexState() ?? []).some((status) => status.state === "importing" || status.state === "stale"),
  );
  const indexFailed = computed(
    () => !indexBusy() && (indexState() ?? []).some((status) => status.state === "failed"),
  );
  const visibleRows = computed(() => {
    const query = search().trim().toLowerCase();
    const rows = previewRows()
      .map((row, index) => ({ row, index }))
      .filter(
        ({ row }) =>
          previewRowPath(row).toLowerCase().includes(query) ||
          (row.kind === "source" && row.source.title.toLowerCase().includes(query)),
      );
    if (sortBy() === "entries") {
      const entryCount = (row: LocalPreviewRow) =>
        row.kind === "source" ? row.source.entries : -1;
      rows.sort((left, right) => entryCount(right.row) - entryCount(left.row));
    } else {
      const ranks = new Map(config().priority?.map((path, index) => [path, index]));
      const rank = (row: LocalPreviewRow) =>
        ranks.get(previewRowPath(row)) ?? Number.MAX_SAFE_INTEGER;
      rows.sort((left, right) => rank(left.row) - rank(right.row));
    }
    return rows;
  });
  const dictionaryOrder = computed(() =>
    visibleRows().flatMap(({ row }) => (row.kind === "source" ? [row.source.path] : [])),
  );
  const showGrip = () =>
    sortBy() === "priority" && search().trim() === "" && dictionaryOrder().length > 1;
  const hasPendingEdit = () =>
    props.disabled || scriptCheck() || classifying() || picking() !== null;
  const reorder = createVerticalReorder({
    order: dictionaryOrder,
    disabled: () => !showGrip() || hasPendingEdit(),
    commit: async (_id, _target, priority) => (await props.onChange({ priority })) === true,
  });
  const reordering = () => reorder.moving() || reorder.dragging() !== null;
  const grips = new Map<string, ViewRef>();
  const focusGrip = (path: string) => {
    const node = grips.get(path);
    node?.focus();
    if (node) setAccessibilityFocus(node);
  };
  const pathMetadata = (kind: LocalPathKind, path: string) => {
    const state = preview();
    if (state.status !== "ready") return undefined;
    const result = state.scans.get(path);
    if (!result) return undefined;
    if (kind === "folder") return dictionaryCountLabel(result.sources.length);
    const source = result.sources[0];
    return source ? formatBytes(source.bytes) : undefined;
  };

  const publishPreview = (key: string, result: ReadyPreview) => {
    previewSnapshots.set(view.runtime, { key, result });
    preview.set(result);
  };

  effect(() => {
    const key = previewKey();
    untracked(() => {
      const current = config();
      const revision = ++previewRevision;
      const prepared = preparedPreview;
      preparedPreview = undefined;
      if (prepared?.key === key) {
        publishPreview(key, prepared.result);
        checkingPreview.set(false);
        return;
      }
      if (sourceCount(current) === 0) {
        previewSnapshots.delete(view.runtime);
        preview.set({ status: "idle" });
        checkingPreview.set(false);
        props.host.onPreviewBusyChange?.(false);
        return;
      }
      const cached = previewSnapshots.get(view.runtime);
      const cold = cached?.key !== key;
      checkingPreview.set(true);
      if (cold) {
        preview.set({ status: "loading" });
        props.host.onPreviewBusyChange?.(true);
      } else {
        preview.set(cached.result);
      }
      void scanConfiguredSources(view.runtime, current)
        .then((result) => {
          if (revision === previewRevision) publishPreview(key, result);
        })
        .catch(() => {
          if (revision === previewRevision && cold) preview.set({ status: "failed" });
        })
        .finally(() => {
          if (revision !== previewRevision) return;
          checkingPreview.set(false);
          if (cold) props.host.onPreviewBusyChange?.(false);
        });
    });
  });

  effect(() => {
    const key = savedScanKey();
    const saved = untracked(() => props.savedBinding);
    const checking = checkingPreview();
    const generation = ++indexGeneration;
    if (indexTimer !== undefined) {
      clearTimeout(indexTimer);
      indexTimer = undefined;
    }
    if (key === null || sourceCount(saved.config) === 0) {
      untracked(() => indexState.set(null));
      return;
    }
    if (checking) return;
    const request = ensureIndex(view.runtime, saved.config);
    let indexing = request !== undefined;
    void request?.then(() => {
      indexing = false;
    });
    const poll = async () => {
      if (generation !== indexGeneration) return;
      try {
        const statuses = await view.runtime.indexStatus(
          saved.config.files,
          saved.config.directories,
          saved.config.recursive === true,
        );
        if (generation !== indexGeneration) return;
        indexState.set(statuses);
        if (
          indexing ||
          statuses.some((status) => status.state === "importing" || status.state === "stale")
        ) {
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
    previewRevision++;
    indexGeneration++;
    if (indexTimer !== undefined) clearTimeout(indexTimer);
  });

  const applyWithScriptConsent = (titles: string[], apply: () => void, returnFocus?: ViewRef) => {
    if (titles.length === 0) {
      apply();
      return;
    }
    scriptReturnFocus = returnFocus;
    scriptPrompt.set({ titles, apply });
  };

  const changeRecursive = async (recursive: boolean) => {
    const current = config();
    if (!recursive || current.directories.length === 0) {
      props.onChange({ recursive });
      return;
    }

    const knownPaths = new Set(
      previewRows().flatMap((row) => (row.kind === "source" ? [row.source.path] : [])),
    );
    const next = { ...current, recursive };
    const revision = previewRevision;
    draftError.set(null);
    scriptCheck.set(true);
    props.host.onPreviewBusyChange?.(true);
    try {
      const result = await scanConfiguredSources(view.runtime, next);
      if (revision !== previewRevision) return;

      const titles = result.rows.flatMap((row) =>
        row.kind === "source" && row.source.hasScript && !knownPaths.has(row.source.path)
          ? [row.source.title]
          : [],
      );
      applyWithScriptConsent(
        titles,
        () => {
          const prepared = { key: scanKey(next), result };
          preparedPreview = prepared;
          void Promise.resolve(props.onChange({ recursive })).then((ok) => {
            if (ok !== true && preparedPreview === prepared) preparedPreview = undefined;
          });
        },
        recursiveSwitch,
      );
    } catch (error) {
      if (revision !== previewRevision) return;
      log.warn("Could not check dictionaries in subfolders.", error);
      draftError.set(t("settings.dictionary.local.preview.failed"));
    } finally {
      if (revision === previewRevision) {
        scriptCheck.set(false);
        props.host.onPreviewBusyChange?.(false);
      }
    }
  };

  const scriptedTitles = async (kind: LocalPathKind, path: string): Promise<string[]> => {
    try {
      const scanned = await view.runtime.scanLocal(
        path,
        kind === "folder" && config().recursive === true,
      );
      return scanned.sources.filter((source) => source.hasScript).map((source) => source.title);
    } catch (error) {
      // A dictionary that cannot be read now is not a reason to block adding it.
      log.warn("Could not check a local dictionary for scripts.", error);
      return [];
    }
  };

  const commitSources = async (resolved: {
    folders: string[];
    files: string[];
    unsupportedCount?: number;
    clearDraft?: boolean;
  }) => {
    const current = config();
    const newFolders = [
      ...new Set(resolved.folders.map((path) => path.trim()).filter(Boolean)),
    ].filter((path) => !current.directories.includes(path));
    const newFiles = [...new Set(resolved.files.map((path) => path.trim()).filter(Boolean))].filter(
      (path) => !current.files.includes(path),
    );
    if (newFolders.length + newFiles.length === 0) {
      if (resolved.folders.length + resolved.files.length > 0) {
        draftError.set(t("settings.dictionary.local.error.duplicate"));
      } else if ((resolved.unsupportedCount ?? 0) > 0) {
        draftError.set(t("settings.dictionary.local.error.unsupported"));
      } else {
        draftError.set(t("settings.dictionary.local.error.emptyPath"));
      }
      return;
    }
    if (total() + newFolders.length + newFiles.length > MAX_LOCAL_SOURCES) {
      draftError.set(t("settings.dictionary.local.error.tooMany"));
      return;
    }
    draftError.set(null);
    scriptCheck.set(true);
    const titles: string[] = [];
    for (const path of newFolders) titles.push(...(await scriptedTitles("folder", path)));
    for (const path of newFiles) titles.push(...(await scriptedTitles("file", path)));
    scriptCheck.set(false);
    applyWithScriptConsent([...new Set(titles)], () => {
      const patch: Partial<LocalDictionaryConfig> = {
        ...(newFolders.length > 0 ? { directories: [...current.directories, ...newFolders] } : {}),
        ...(newFiles.length > 0 ? { files: [...current.files, ...newFiles] } : {}),
      };
      void Promise.resolve(props.onChange(patch)).then((ok) => {
        if (resolved.clearDraft && ok === true) pathDraft.set("");
      });
    });
  };

  const addSmartPaths = async (candidates: string[], options: { clearDraft: boolean }) => {
    if (candidates.length === 0) {
      draftError.set(t("settings.dictionary.local.error.emptyPath"));
      return;
    }
    draftError.set(null);
    classifying.set(true);
    let classifications: Array<"folder" | "file" | "unsupported" | "missing">;
    try {
      classifications = await view.runtime.classifyLocalPaths(candidates);
    } catch (error) {
      log.warn("Could not classify local dictionary paths.", error);
      classifications = candidates.map((path) => fallbackPathKind(path));
    } finally {
      classifying.set(false);
    }

    const folders: string[] = [];
    const files: string[] = [];
    let unsupportedCount = 0;
    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!;
      const kind = classifications[index] ?? "missing";
      if (kind === "folder") {
        folders.push(candidate);
      } else if (kind === "file") {
        files.push(candidate);
      } else if (kind === "missing") {
        if (fallbackPathKind(candidate) === "file") {
          files.push(candidate);
        } else {
          folders.push(candidate);
        }
      } else {
        unsupportedCount += 1;
      }
    }

    await commitSources({
      folders,
      files,
      unsupportedCount,
      clearDraft: options.clearDraft,
    });
  };

  const browse = async (kind: LocalPathKind) => {
    if (picking() !== null) return;
    picking.set(kind);
    draftError.set(null);
    try {
      if (kind === "folder") {
        const picked = await view.runtime.pickLocalDirectory();
        if (picked) await commitSources({ folders: [picked], files: [] });
      } else {
        const picked = await view.runtime.pickLocalFiles();
        if (picked?.length) await commitSources({ folders: [], files: picked });
      }
    } catch (error) {
      log.warn("Could not open the local dictionary picker.", error);
      draftError.set(t("settings.dictionary.local.error.pickFailed"));
    } finally {
      picking.set(null);
    }
  };

  const removePath = (kind: LocalPathKind, value: string) => {
    const current = config();
    draftError.set(null);
    props.onChange(
      kind === "folder"
        ? { directories: current.directories.filter((item) => item !== value) }
        : { files: current.files.filter((item) => item !== value) },
    );
  };

  const openSourceDirectory = async (kind: LocalPathKind, path: string) => {
    const directory = sourceDirectory(kind, path);
    if (directory === null) {
      draftError.set(t("settings.dictionary.local.error.openFolder"));
      return;
    }
    draftError.set(null);
    const opened = await openFolder(directory);
    if (!opened) draftError.set(t("settings.dictionary.local.error.openFolder"));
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
    <View
      class="gap-5"
      onLayout={({ bounds }) => wide.set(bounds.size.width >= MIN_WIDTH_FOR_WIDE_LAYOUT)}
    >
      <LocalImportCard
        items={configuredSources()}
        draft={pathDraft()}
        disabled={hasPendingEdit() || reordering()}
        canBrowse={canBrowse()}
        canOpenFolder={canOpenFolder(platform.os)}
        picking={picking()}
        metadata={(kind, path) => pathMetadata(kind, path)}
        onDraftChange={pathDraft.set}
        onAdd={() => {
          if (!hasPendingEdit()) {
            void addSmartPaths(parsePathInput(pathDraft()), { clearDraft: true });
          }
        }}
        onDropUris={(uris) => {
          if (!hasPendingEdit()) {
            void addSmartPaths(parseDroppedUris(uris), { clearDraft: false });
          }
        }}
        onBrowse={(kind) => void browse(kind)}
        onOpen={(kind, path) => void openSourceDirectory(kind, path)}
        onRemove={(kind, path) => removePath(kind, path)}
        error={draftError()}
      >
        <Switch
          testID="settings-dictionary-local-recursive"
          ref={(node) => {
            recursiveSwitch = node;
          }}
          size="sm"
          variant="inline"
          label={t("settings.dictionary.local.recursive")}
          checked={config().recursive === true}
          disabled={hasPendingEdit() || reordering()}
          onChange={(checked) => void changeRecursive(checked)}
        />
      </LocalImportCard>

      <View testID="settings-dictionary-local-preview" class="gap-3">
        <View
          testID="settings-dictionary-local-preview-header"
          class={wide() ? "flex-row items-center justify-between gap-3" : "gap-2"}
        >
          <View class="min-w-0 shrink flex-row flex-wrap items-center gap-2">
            <Text
              testID="settings-dictionary-local-preview-title"
              role="header"
              class="text-sm font-semibold text-foreground"
            >
              {t("settings.dictionary.local.preview.title")}
            </Text>
            <If when={preview().status === "ready"}>
              <Badge label={dictionaryCountLabel(dictionaryCount())} pill />
            </If>
            <If when={indexBusy()}>
              <Text
                testID="settings-dictionary-local-index-status"
                role="status"
                class="text-xs text-muted-foreground"
              >
                {t("settings.dictionary.local.indexing")}
              </Text>
            </If>
            <If when={indexFailed()}>
              <Text
                testID="settings-dictionary-local-index-failed"
                role="alert"
                class="text-xs text-destructive-ink"
              >
                {t("settings.dictionary.local.indexFailed")}
              </Text>
            </If>
          </View>
          <View class="min-w-0 flex-row items-center gap-2">
            <Input
              testID="settings-dictionary-local-search"
              size="sm"
              class={wide() ? "w-44" : "min-w-0 flex-1"}
              leadingIcon="search"
              value={search()}
              placeholder={t("settings.dictionary.local.preview.search")}
              accessibilityLabel={t("settings.dictionary.local.preview.search")}
              disabled={reordering()}
              onChange={search.set}
              onClear={() => search.set("")}
            />
            <Select
              testID="settings-dictionary-local-sort"
              size="sm"
              class="w-32 shrink-0"
              value={sortBy()}
              items={[
                { value: "priority", title: t("settings.dictionary.local.preview.priorityOrder") },
                { value: "entries", title: t("settings.dictionary.local.preview.entryOrder") },
              ]}
              accessibilityLabel={t("settings.dictionary.local.preview.sort")}
              disabled={reordering()}
              onChange={(value) => sortBy.set(value === "entries" ? "entries" : "priority")}
            />
          </View>
        </View>
        <If when={preview().status === "idle"}>
          <Text class="text-sm text-muted-foreground">
            {t("settings.dictionary.local.preview.empty")}
          </Text>
        </If>
        <If when={preview().status === "loading" || scriptCheck()}>
          <Text class="text-sm text-muted-foreground">
            {t("settings.dictionary.local.preview.loading")}
          </Text>
        </If>
        <If when={preview().status === "failed"}>
          <Text role="alert" class="text-sm text-destructive-ink">
            {t("settings.dictionary.local.preview.failed")}
          </Text>
        </If>
        <If when={preview().status === "ready" && visibleRows().length === 0}>
          <Text class="text-sm text-muted-foreground">
            {t(
              previewRows().length === 0
                ? "settings.dictionary.local.preview.noDictionaries"
                : "settings.dictionary.local.preview.noMatches",
            )}
          </Text>
        </If>
        <Each of={visibleRows()} key={({ row }) => `${row.kind}:${previewRowPath(row)}`}>
          {(item) => {
            const row = () => item().row;
            const source = () => {
              const current = row();
              return current.kind === "source" ? current.source : null;
            };
            const error = () => {
              const current = row();
              return current.kind === "error" ? current.error : null;
            };
            return (
              <>
                <If when={source()}>
                  {(source) => {
                    const path = source().path;
                    const title = () =>
                      source().title || t("settings.dictionary.local.preview.untitled");
                    cleanup(() => {
                      reorder.forget(path);
                      grips.delete(path);
                    });
                    return (
                      <View
                        testID={`settings-dictionary-local-source-${item().index}`}
                        pan={reorder.canDrag() ? { y: reorder.offset(path) } : undefined}
                        onPanStart={(event) => reorder.start(path, event.origin.y)}
                        onTouchMove={(event) => reorder.track(path, event.pageY)}
                        onMouseMove={(event) => {
                          if (event.pressedButton !== null)
                            reorder.track(path, event.pagePosition.y);
                        }}
                        onPanEnd={(event) => void reorder.end(path, event)}
                        onLayout={({ bounds }) =>
                          reorder.setSlot(path, bounds.origin.y, bounds.size.height)
                        }
                        // The row tracks the native pointer and settle motion.
                        style={{ translate: [0, reorder.offset(path)] }}
                        class={`min-w-0 flex-row items-center gap-3 rounded-lg border bg-card p-3 ${motion.navigationFeedback} ${
                          reorder.dragging() === path
                            ? "z-10 cursor-grabbing border-primary"
                            : "border-border"
                        }`}
                      >
                        <If when={showGrip()}>
                          <ReorderGrip
                            testID={`settings-dictionary-local-grip-${item().index}`}
                            name={title()}
                            ref={(node) => grips.set(path, node)}
                            onFocus={() => focusGrip(path)}
                            onMove={(delta, refocus) => {
                              void reorder.moveBy(path, delta).then((ok) => {
                                if (ok && refocus) queueMicrotask(() => focusGrip(path));
                              });
                            }}
                          />
                        </If>
                        <DictionaryMark path={path} runtime={view.runtime} />
                        <View class="min-w-0 flex-1 gap-1">
                          <View class="min-w-0 flex-row flex-wrap items-center gap-1.5">
                            <Text class="min-w-0 shrink text-sm font-semibold text-foreground">
                              {title()}
                            </Text>
                            <Badge
                              label={t("settings.dictionary.local.preview.format")}
                              tone="primary"
                            />
                            <If when={indexByPath().get(source().path) === "ready"}>
                              <Badge
                                label={t("settings.dictionary.local.preview.indexed")}
                                tone="success"
                              />
                            </If>
                            <If when={source().hasResources}>
                              <Badge label={t("settings.dictionary.local.preview.resources")} />
                            </If>
                            <If when={source().hasScript}>
                              <Badge
                                label={t("settings.dictionary.local.preview.scripts")}
                                tone="warning"
                              />
                            </If>
                          </View>
                          <View
                            class={
                              wide() ? "min-w-0 flex-row items-center gap-2" : "min-w-0 gap-0.5"
                            }
                          >
                            <Text class="shrink-0 text-xs tabular-nums text-muted-foreground">
                              {t(
                                source().entries === 1
                                  ? "settings.dictionary.local.preview.entryOne"
                                  : "settings.dictionary.local.preview.entryCount",
                                { entries: source().entries, size: formatBytes(source().bytes) },
                              )}
                            </Text>
                            <Text
                              tooltip={buildTooltip(source().path, "top")}
                              class="min-w-0 shrink truncate font-mono text-xs text-muted-foreground"
                            >
                              {source().path}
                            </Text>
                          </View>
                        </View>
                        <Switch
                          testID={`settings-dictionary-local-enabled-${item().index}`}
                          size="sm"
                          checked={!(config().disabled ?? []).includes(source().path)}
                          disabled={hasPendingEdit() || reordering()}
                          accessibilityLabel={t("settings.dictionary.enableLabel", {
                            name: title(),
                          })}
                          onChange={(checked) => setSourceEnabled(source().path, checked)}
                        />
                      </View>
                    );
                  }}
                </If>
                <If when={error()}>
                  {(error) => (
                    <View
                      testID={`settings-dictionary-local-error-${item().index}`}
                      class="flex-row items-center gap-3 rounded-xl border border-destructive/40 p-3"
                    >
                      <Icon name="alert-circle" tone="destructive" class="size-5 shrink-0" />
                      <View class="min-w-0 flex-1 gap-1">
                        <Text class="text-sm text-destructive-ink">
                          {t(previewErrorKey(error().code))}
                        </Text>
                        <Text
                          tooltip={buildTooltip(error().path, "top")}
                          class="truncate font-mono text-xs text-muted-foreground"
                        >
                          {error().path}
                        </Text>
                      </View>
                    </View>
                  )}
                </If>
              </>
            );
          }}
        </Each>
      </View>

      <AppDialog
        testID="settings-dictionary-local-script-dialog"
        open={scriptPrompt() !== null}
        onOpenChange={(open) => {
          if (!open) scriptPrompt.set(null);
        }}
        onClose={() => {
          const node = scriptReturnFocus;
          scriptReturnFocus = undefined;
          node?.focus();
          if (node) setAccessibilityFocus(node);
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
                pending?.apply();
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
> & { dictionaryExecution: "on_device" } {
  return {
    id: "local",
    capability: "dictionary",
    dictionaryExecution: "on_device",
    labelKey: "settings.dictionary.local.title",
    icon: localMark,
    configurable: true,
    portability: { kind: "local-only" },
    settingsSave: "automatic",
    isConfigured: (config) => sourceCount(config) > 0,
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
    readiness: async (binding) => {
      if (sourceCount(binding.config) === 0) return { ready: false, reason: "unconfigured" };
      try {
        const available = await runtime.sourcesAvailable(
          binding.config.files,
          binding.config.directories,
          binding.config.recursive === true,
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
          binding.config.recursive === true,
          binding.config.priority ?? [],
        );
      } catch {
        throw new DictionaryChannelError("invalid_response");
      }
      if (input.signal?.aborted) throw new DictionaryChannelError("cancelled");
      if (lookup.indexPending) ensureIndex(runtime, binding.config);
      const hits = lookup.hits?.length ? lookup.hits : lookup.hit ? [lookup.hit] : [];
      if (hits.length > 0) {
        const entries = hits.map((hit) => mapLocalHit(hit));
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
