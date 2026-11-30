// ABOUTME: Typed bridge to the native MDict dictionary module.
// ABOUTME: Features depend on this runtime shape so tests can substitute it.
import { DictionaryNative } from "langnext-native";

export interface LocalScanSource {
  path: string;
  title: string;
  entries: number;
  bytes: number;
  hasResources: boolean;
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
}

export interface LocalSummary {
  term: string;
  phonetics: LocalPhonetic[];
  senses: LocalSense[];
}

export interface LocalFullEntryReference {
  dictionary: string;
  term: string;
}

export interface LocalLookupHit {
  entry: LocalSummary;
  fullEntry?: LocalFullEntryReference | null;
}

export interface LocalLookup {
  hit?: LocalLookupHit | null;
  failure?: string | null;
}

export interface LocalRenderedEntry {
  html: string;
  oversize: boolean;
  skippedAssets: number;
}

/** Native dictionary operations, narrowed for feature code and replaceable in tests. */
export interface LocalDictionaryRuntime {
  scanLocal(directory: string): Promise<LocalScanResult>;
  sourcesAvailable(files: string[], directories: string[]): Promise<boolean>;
  lookupLocal(term: string, files: string[], directories: string[]): Promise<LocalLookup>;
  lookupInDictionary(dictionary: string, term: string): Promise<LocalLookup>;
  renderEntry(
    dictionary: string,
    term: string,
    includeAssets: boolean,
  ): Promise<LocalRenderedEntry>;
  readResource(dictionary: string, key: string): Promise<Uint8Array>;
  pickLocalDirectory(): Promise<string | null>;
  pickLocalFiles(): Promise<string[] | null>;
}

/** The production runtime backed by the native dictionary module. */
export const nativeDictionaryRuntime: LocalDictionaryRuntime = {
  scanLocal: (directory) => DictionaryNative.scanLocal(directory),
  sourcesAvailable: (files, directories) => DictionaryNative.sourcesAvailable(files, directories),
  lookupLocal: (term, files, directories) => DictionaryNative.lookupLocal(term, files, directories),
  lookupInDictionary: (dictionary, term) => DictionaryNative.lookupInDictionary(dictionary, term),
  renderEntry: (dictionary, term, includeAssets) =>
    DictionaryNative.renderEntry(dictionary, term, includeAssets),
  readResource: (dictionary, key) => DictionaryNative.readResource(dictionary, key),
  pickLocalDirectory: () => DictionaryNative.pickLocalDirectory(),
  pickLocalFiles: () => DictionaryNative.pickLocalFiles(),
};
