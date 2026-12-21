import type { DictionaryEntry, DictionaryPhonetic, DictionarySense } from "./types";

export const DICTIONARY_API_RELATION_KINDS = [
  "synonyms",
  "antonyms",
  "hypernyms",
  "hyponyms",
  "meronyms",
  "holonyms",
  "troponyms",
  "coordinateTerms",
  "related",
  "derived",
] as const;

export type DictionaryApiRelationKind = (typeof DICTIONARY_API_RELATION_KINDS)[number];

export interface DictionaryApiRelationItem {
  word: string;
  tags?: string[];
  sense?: string;
}

export type DictionaryApiRelations = Partial<
  Record<DictionaryApiRelationKind, DictionaryApiRelationItem[]>
>;

export interface DictionaryApiLicense {
  name: string;
  url?: string;
}

export interface DictionaryApiPronunciation {
  ipa?: string;
  enpr?: string;
  accents?: string[];
  tags?: string[];
  note?: string;
}

export interface DictionaryApiAudio {
  file?: string;
  mp3Url?: string;
  oggUrl?: string;
  accents?: string[];
  tags?: string[];
  sourceUrl?: string;
  license?: DictionaryApiLicense;
  author?: string;
}

export interface DictionaryApiForm {
  form: string;
  tags?: string[];
}

export interface DictionaryApiExample {
  text: string;
  type?: string;
  reference?: string;
  translation?: string;
}

export interface DictionaryApiWordRef {
  word: string;
  sense?: string;
}

export interface DictionaryApiSense {
  definition: string;
  parentDefinitions?: string[];
  tags?: string[];
  topics?: string[];
  qualifier?: string;
  examples?: DictionaryApiExample[];
  relations?: DictionaryApiRelations;
  formOf?: DictionaryApiWordRef[];
  altOf?: DictionaryApiWordRef[];
}

export interface DictionaryApiPartOfSpeech {
  partOfSpeech: string;
  headword?: string;
  forms?: DictionaryApiForm[];
  relations?: DictionaryApiRelations;
  senses: DictionaryApiSense[];
}

export interface DictionaryApiEtymologyEntry {
  word: string;
  etymologyNumber?: number;
  etymology?: string;
  pronunciations?: DictionaryApiPronunciation[];
  audio?: DictionaryApiAudio[];
  rhymes?: string[];
  homophones?: string[];
  hyphenation?: string[];
  wikipedia?: string[];
  partsOfSpeech: DictionaryApiPartOfSpeech[];
}

export interface DictionaryApiTranslation {
  word?: string;
  partOfSpeech?: string;
  language: string;
  languageCode?: string;
  translation: string;
  sense?: string;
  roman?: string;
  tags?: string[];
  note?: string;
}

export interface DictionaryApiDocument {
  word: string;
  entries: DictionaryApiEtymologyEntry[];
  translations: DictionaryApiTranslation[];
  license?: DictionaryApiLicense;
  sourceUrls?: string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    const text = nonEmptyString(item);
    if (text) items.push(text);
  }
  return items.length > 0 ? items : undefined;
}

function parseLicense(value: unknown): DictionaryApiLicense | undefined {
  const direct = nonEmptyString(value);
  if (direct) return { name: direct };
  const record = asRecord(value);
  if (!record) return undefined;
  const name = nonEmptyString(record.name);
  if (!name) return undefined;
  const url = nonEmptyString(record.url);
  return url ? { name, url } : { name };
}

function parseRelations(value: unknown): DictionaryApiRelations | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const relations: DictionaryApiRelations = {};
  let hasAny = false;
  for (const kind of DICTIONARY_API_RELATION_KINDS) {
    const rawList = record[kind];
    if (!Array.isArray(rawList)) continue;
    const items: DictionaryApiRelationItem[] = [];
    for (const rawItem of rawList) {
      const item = asRecord(rawItem);
      if (!item) continue;
      const word = nonEmptyString(item.word);
      if (!word) continue;
      const parsed: DictionaryApiRelationItem = { word };
      const tags = parseStringList(item.tags);
      if (tags) parsed.tags = tags;
      const sense = nonEmptyString(item.sense);
      if (sense) parsed.sense = sense;
      items.push(parsed);
    }
    if (items.length > 0) {
      relations[kind] = items;
      hasAny = true;
    }
  }
  return hasAny ? relations : undefined;
}

function parsePronunciations(value: unknown): DictionaryApiPronunciation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: DictionaryApiPronunciation[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const ipa = nonEmptyString(record.ipa);
    const enpr = nonEmptyString(record.enpr);
    if (!ipa && !enpr) continue;
    const item: DictionaryApiPronunciation = {};
    if (ipa) item.ipa = ipa;
    if (enpr) item.enpr = enpr;
    const accents = parseStringList(record.accents);
    if (accents) item.accents = accents;
    const tags = parseStringList(record.tags);
    if (tags) item.tags = tags;
    const note = nonEmptyString(record.note);
    if (note) item.note = note;
    items.push(item);
  }
  return items.length > 0 ? items : undefined;
}

function parseAudio(value: unknown): DictionaryApiAudio[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: DictionaryApiAudio[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const file = nonEmptyString(record.file);
    const mp3Url = nonEmptyString(record.mp3Url);
    const oggUrl = nonEmptyString(record.oggUrl);
    if (!file && !mp3Url && !oggUrl) continue;
    const item: DictionaryApiAudio = {};
    if (file) item.file = file;
    if (mp3Url) item.mp3Url = mp3Url;
    if (oggUrl) item.oggUrl = oggUrl;
    const accents = parseStringList(record.accents);
    if (accents) item.accents = accents;
    const tags = parseStringList(record.tags);
    if (tags) item.tags = tags;
    const sourceUrl = nonEmptyString(record.sourceUrl);
    if (sourceUrl) item.sourceUrl = sourceUrl;
    const license = parseLicense(record.license);
    if (license) item.license = license;
    const author = nonEmptyString(record.author);
    if (author) item.author = author;
    items.push(item);
  }
  return items.length > 0 ? items : undefined;
}

function parseForms(value: unknown): DictionaryApiForm[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: DictionaryApiForm[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const form = nonEmptyString(record.form);
    if (!form) continue;
    const item: DictionaryApiForm = { form };
    const tags = parseStringList(record.tags);
    if (tags) item.tags = tags;
    items.push(item);
  }
  return items.length > 0 ? items : undefined;
}

function parseExamples(value: unknown): DictionaryApiExample[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: DictionaryApiExample[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const text = nonEmptyString(record.text);
    if (!text) continue;
    const item: DictionaryApiExample = { text };
    const type = nonEmptyString(record.type);
    if (type) item.type = type;
    const reference = nonEmptyString(record.reference);
    if (reference) item.reference = reference;
    const translation = nonEmptyString(record.translation);
    if (translation) item.translation = translation;
    items.push(item);
  }
  return items.length > 0 ? items : undefined;
}

function parseWordRefs(value: unknown): DictionaryApiWordRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: DictionaryApiWordRef[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const word = nonEmptyString(record.word);
    if (!word) continue;
    const sense = nonEmptyString(record.sense);
    items.push(sense ? { word, sense } : { word });
  }
  return items.length > 0 ? items : undefined;
}

function parseSenses(value: unknown): DictionaryApiSense[] {
  if (!Array.isArray(value)) return [];
  const items: DictionaryApiSense[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const definition = nonEmptyString(record.definition);
    if (!definition) continue;
    const item: DictionaryApiSense = { definition };
    const parentDefinitions = parseStringList(record.parentDefinitions);
    if (parentDefinitions) item.parentDefinitions = parentDefinitions;
    const tags = parseStringList(record.tags);
    if (tags) item.tags = tags;
    const topics = parseStringList(record.topics);
    if (topics) item.topics = topics;
    const qualifier = nonEmptyString(record.qualifier);
    if (qualifier) item.qualifier = qualifier;
    const examples = parseExamples(record.examples);
    if (examples) item.examples = examples;
    const relations = parseRelations(record.relations);
    if (relations) item.relations = relations;
    const formOf = parseWordRefs(record.formOf);
    if (formOf) item.formOf = formOf;
    const altOf = parseWordRefs(record.altOf);
    if (altOf) item.altOf = altOf;
    items.push(item);
  }
  return items;
}

function parsePartsOfSpeech(value: unknown): DictionaryApiPartOfSpeech[] {
  if (!Array.isArray(value)) return [];
  const items: DictionaryApiPartOfSpeech[] = [];
  for (const rawItem of value) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const partOfSpeech = nonEmptyString(record.partOfSpeech) ?? "";
    const senses = parseSenses(record.senses);
    const headword = nonEmptyString(record.headword);
    const forms = parseForms(record.forms);
    const relations = parseRelations(record.relations);
    if (senses.length === 0 && !forms && !relations) continue;
    const item: DictionaryApiPartOfSpeech = { partOfSpeech, senses };
    if (headword) item.headword = headword;
    if (forms) item.forms = forms;
    if (relations) item.relations = relations;
    items.push(item);
  }
  return items;
}

function parseEtymologyEntry(
  rawItem: unknown,
  fallbackWord: string,
): DictionaryApiEtymologyEntry | null {
  const record = asRecord(rawItem);
  if (!record) return null;
  const word = nonEmptyString(record.word) ?? fallbackWord;
  const entry: DictionaryApiEtymologyEntry = {
    word,
    partsOfSpeech: parsePartsOfSpeech(record.partsOfSpeech),
  };
  if (typeof record.etymologyNumber === "number" && Number.isFinite(record.etymologyNumber)) {
    entry.etymologyNumber = record.etymologyNumber;
  }
  const etymology = nonEmptyString(record.etymology);
  if (etymology) entry.etymology = etymology;
  const pronunciations = parsePronunciations(record.pronunciations);
  if (pronunciations) entry.pronunciations = pronunciations;
  const audio = parseAudio(record.audio);
  if (audio) entry.audio = audio;
  const rhymes = parseStringList(record.rhymes);
  if (rhymes) entry.rhymes = rhymes;
  const homophones = parseStringList(record.homophones);
  if (homophones) entry.homophones = homophones;
  const hyphenation = parseStringList(record.hyphenation);
  if (hyphenation) entry.hyphenation = hyphenation;
  const wikipedia = parseStringList(record.wikipedia);
  if (wikipedia) entry.wikipedia = wikipedia;
  return entry;
}

/** Parses the documented fields of an Open Dictionary v3 entries response. */
export function parseDictionaryApiEntries(
  raw: unknown,
  fallbackTerm: string,
): Omit<DictionaryApiDocument, "translations"> | null {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record.entries)) return null;
  const word = nonEmptyString(record.word) ?? fallbackTerm;
  const entries: DictionaryApiEtymologyEntry[] = [];
  for (const rawEntry of record.entries) {
    const parsed = parseEtymologyEntry(rawEntry, word);
    if (parsed) entries.push(parsed);
  }
  const doc: Omit<DictionaryApiDocument, "translations"> = { word, entries };
  const license = parseLicense(record.license);
  if (license) doc.license = license;
  const sourceUrls = parseStringList(record.sourceUrls);
  if (sourceUrls) doc.sourceUrls = sourceUrls;
  return doc;
}

/** Parses the documented fields of an Open Dictionary v3 translations response. */
export function parseDictionaryApiTranslations(raw: unknown): DictionaryApiTranslation[] {
  const rawList = Array.isArray(raw) ? raw : asRecord(raw)?.translations;
  if (!Array.isArray(rawList)) return [];
  const items: DictionaryApiTranslation[] = [];
  for (const rawItem of rawList) {
    const record = asRecord(rawItem);
    if (!record) continue;
    const language = nonEmptyString(record.language);
    const translation = nonEmptyString(record.translation);
    if (!language || !translation) continue;
    const item: DictionaryApiTranslation = { language, translation };
    const word = nonEmptyString(record.word);
    if (word) item.word = word;
    const partOfSpeech = nonEmptyString(record.partOfSpeech);
    if (partOfSpeech) item.partOfSpeech = partOfSpeech;
    const languageCode = nonEmptyString(record.languageCode);
    if (languageCode) item.languageCode = languageCode;
    const sense = nonEmptyString(record.sense);
    if (sense) item.sense = sense;
    const roman = nonEmptyString(record.roman);
    if (roman) item.roman = roman;
    const tags = parseStringList(record.tags);
    if (tags) item.tags = tags;
    const note = nonEmptyString(record.note);
    if (note) item.note = note;
    items.push(item);
  }
  return items;
}

/** Projects a full v3 document onto summary fields read by the toolbar and Anki export. */
export function summarizeDictionaryApiDocument(
  document: DictionaryApiDocument,
): DictionaryEntry | null {
  const phonetics: DictionaryPhonetic[] = [];
  for (const entry of document.entries) {
    for (const pronunciation of entry.pronunciations ?? []) {
      if (!pronunciation.ipa) continue;
      phonetics.push({
        label: pronunciation.accents?.join(", ") ?? "",
        ipa: pronunciation.ipa,
      });
    }
    if (phonetics.length > 0) break;
  }

  const senses: DictionarySense[] = [];
  for (const entry of document.entries) {
    for (const pos of entry.partsOfSpeech) {
      for (const sense of pos.senses) {
        const projected: DictionarySense = {
          partOfSpeech: pos.partOfSpeech,
          glosses: [sense.definition],
        };
        const example = sense.examples?.find((item) => item.text)?.text;
        if (example) projected.example = example;
        senses.push(projected);
      }
    }
  }

  if (senses.length === 0) return null;

  const entry: DictionaryEntry = {
    found: true,
    term: document.word || document.entries[0]?.word || "",
    phonetics,
    senses,
    apiDocument: document,
  };
  if (document.license?.name) entry.licenseName = document.license.name;
  if (document.sourceUrls && document.sourceUrls.length > 0) {
    entry.sourceUrls = document.sourceUrls;
  }
  return entry;
}
