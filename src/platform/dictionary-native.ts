// ABOUTME: Typed bridge to the native MDict dictionary module.
// ABOUTME: Features depend on this runtime shape so tests can substitute it.
import { DictionaryNative, type LocalLinkedEntry } from "langnext-native";

export interface LocalScanSource {
  path: string;
  title: string;
  entries: number;
  bytes: number;
  hasResources: boolean;
  /** Sampled records carry a script or an inline handler. */
  hasScript: boolean;
}

export interface LocalScanError {
  path: string;
  code: string;
}

export interface LocalScanResult {
  sources: LocalScanSource[];
  errors: LocalScanError[];
}

export interface LocalPhonetic {
  label: string;
  ipa: string;
}

export interface LocalSense {
  partOfSpeech: string;
  glosses: string[];
  example?: string | null;
  exampleTranslation?: string | null;
}

export interface LocalSummary {
  term: string;
  phonetics: LocalPhonetic[];
  senses: LocalSense[];
  notes?: string[];
}

export interface LocalFullEntryReference {
  dictionary: string;
  term: string;
  /** Dictionary title from its header, index, or file name. */
  title?: string;
}

export interface LocalLookupHit {
  entry: LocalSummary;
  /** Process-scoped book identity. Not a path and not a render token. */
  sourceId?: string;
  /** Book title, present even when the HTML reference is absent. */
  sourceTitle?: string;
  fullEntry?: LocalFullEntryReference | null;
}

export interface LocalLookup {
  hit?: LocalLookupHit | null;
  /** Every enabled dictionary that matched, in source order. */
  hits?: LocalLookupHit[] | null;
  failure?: string | null;
  /** True when at least one configured source has no usable SQLite index yet. */
  indexPending?: boolean;
}

/** Result of one native index build pass. */
export interface LocalIndexReport {
  indexed: number;
  skipped: number;
  failed: number;
}

/** Index state of one configured source. */
export interface LocalIndexStatus {
  path: string;
  state: string;
  entries: number;
}

export interface LocalRenderedEntry {
  html: string;
  oversize: boolean;
  skippedAssets: number;
  /** The inline budget dropped this record's assets to fit the document. */
  assetsDropped: boolean;
}

/** Classification of a candidate import path on disk. */
export type LocalPathClassification = "folder" | "file" | "unsupported" | "missing";

/** Native dictionary operations, narrowed for feature code and replaceable in tests. */
export interface LocalDictionaryRuntime {
  classifyLocalPaths(paths: string[]): Promise<LocalPathClassification[]>;
  scanLocal(directory: string, recursive: boolean): Promise<LocalScanResult>;
  sourcesAvailable(files: string[], directories: string[], recursive: boolean): Promise<boolean>;
  lookupLocal(
    term: string,
    files: string[],
    directories: string[],
    disabled: string[],
    recursive: boolean,
    priority: string[],
  ): Promise<LocalLookup>;
  lookupInDictionary(dictionary: string, term: string): Promise<LocalLookup>;
  renderEntry(
    dictionary: string,
    term: string,
    includeAssets: boolean,
  ): Promise<LocalRenderedEntry>;
  renderLinkedEntry?(
    dictionary: string,
    term: string,
    documentId: string,
  ): Promise<LocalLinkedEntry>;
  readPronunciation(dictionary: string, key: string): Promise<Uint8Array>;
  /** PNG bytes beside an MDX file with the same name. Empty means there is no cover. */
  readCover(path: string): Promise<Uint8Array>;
  pickLocalDirectory(): Promise<string | null>;
  pickLocalFiles(): Promise<string[] | null>;
  indexLocal(files: string[], directories: string[], recursive: boolean): Promise<LocalIndexReport>;
  indexStatus(
    files: string[],
    directories: string[],
    recursive: boolean,
  ): Promise<LocalIndexStatus[]>;
}

/** The production runtime backed by the native dictionary module. */
export const nativeDictionaryRuntime: LocalDictionaryRuntime = {
  classifyLocalPaths: (paths) =>
    DictionaryNative.classifyLocalPaths(paths) as Promise<LocalPathClassification[]>,
  scanLocal: (directory, recursive) => DictionaryNative.scanLocal(directory, recursive),
  sourcesAvailable: (files, directories, recursive) =>
    DictionaryNative.sourcesAvailable(files, directories, recursive),
  lookupLocal: (term, files, directories, disabled, recursive, priority) =>
    DictionaryNative.lookupLocal(term, files, directories, disabled, recursive, priority),
  lookupInDictionary: (dictionary, term) => DictionaryNative.lookupInDictionary(dictionary, term),
  renderEntry: (dictionary, term, includeAssets) =>
    DictionaryNative.renderEntry(dictionary, term, includeAssets),
  renderLinkedEntry: (dictionary, term, documentId) =>
    DictionaryNative.renderLinkedEntry(dictionary, term, documentId),
  readPronunciation: (dictionary, key) => DictionaryNative.readPronunciation(dictionary, key),
  readCover: (path) => DictionaryNative.readCover(path),
  pickLocalDirectory: () => DictionaryNative.pickLocalDirectory(),
  pickLocalFiles: () => DictionaryNative.pickLocalFiles(),
  indexLocal: (files, directories, recursive) =>
    DictionaryNative.indexLocal(files, directories, recursive),
  indexStatus: (files, directories, recursive) =>
    DictionaryNative.indexStatus(files, directories, recursive),
};
