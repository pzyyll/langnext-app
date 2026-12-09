/**
 * The wordbook domain: what a destination receives and reports. Nothing here is
 * an Anki type, so Quick Translate never sees a vendor contract.
 */

/** The configuration one Anki destination saves; the credential reference stays out of it. */
export interface AnkiDestinationConfig {
  profile: string;
  deckId: string;
  deckName: string;
  noteTypeId: string;
  noteTypeName: string;
  sourceField: string;
  translationField: string;
}

export const EMPTY_ANKI_CONFIG: AnkiDestinationConfig = {
  profile: "",
  deckId: "",
  deckName: "",
  noteTypeId: "",
  noteTypeName: "",
  sourceField: "",
  translationField: "",
};

/** Domain failures a destination may report to the collection action. */
export type WordbookFailure =
  | "unavailable"
  | "notCurrent"
  | "duplicate"
  | "rejected"
  | "unconfirmed"
  | "timeout";

/** One entry both Quick Translate surfaces hand to the selected destination. */
export interface WordbookEntryInput {
  sourceText: string;
  translatedText: string;
  /** True while the entry and the selected destination are still the ones to write. */
  isCurrent: () => boolean | Promise<boolean>;
}

/** What a destination reports after one submission attempt. */
export type WordbookResult =
  | { ok: true }
  | { ok: false; failure: WordbookFailure; message: string };
