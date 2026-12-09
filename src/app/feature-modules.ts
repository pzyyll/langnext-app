import type { JSX } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import type { AnkiAddInput, AnkiAddResult, AnkiTarget } from "../features/wordbook/anki-client";

/** What the settings host passes to every module section. */
export interface FeatureSettingsSectionProps {
  compact: boolean;
  onDirtyChange: (dirty: boolean) => void;
}

/** The discard dialog a section with a draft asks the host to show. */
export interface FeatureSettingsDraftKeys {
  titleKey: TranslationKey;
  descriptionKey: TranslationKey;
  confirmKey: TranslationKey;
}

/** One settings section a feature module contributes; its ID is the module ID. */
export interface FeatureSettingsSection {
  /** The rail label, and the heading above the section. */
  titleKey: TranslationKey;
  Component: (props: FeatureSettingsSectionProps) => JSX.Element;
  /** Present when the section keeps a draft the user can lose by leaving it. */
  draft?: FeatureSettingsDraftKeys;
}

export interface FeatureSettingsSectionEntry extends FeatureSettingsSection {
  id: string;
}

/** The Wordbook actions Quick Translate offers; a build without the module offers none. */
export interface WordbookFeatureService {
  /** Whether Settings holds one saved, enabled destination it can write to. */
  ankiEnabled(): boolean;
  /** The saved destination, or `null` while there is none to write to. */
  currentAnkiBinding(): AnkiTarget | null;
  /** Writes one entry, reading the credential only when this runs. */
  addToAnki(input: AnkiAddInput): Promise<AnkiAddResult>;
}

/** One trusted module the app ships and assembles at startup. */
export interface FeatureModule {
  /** Stable across builds: its settings section and any saved state carry it. */
  id: string;
  /** Reads the module state this startup needs; it never contacts a service. */
  load?: () => Promise<void>;
  /** At most one settings section per module. */
  settingsSection?: FeatureSettingsSection;
  /** The Wordbook service; only one module may provide it. */
  wordbook?: WordbookFeatureService;
}

/** What startup assembled from one list; every consumer reads this same instance. */
export interface AssembledFeatureModules {
  modules: readonly FeatureModule[];
  settingsSections: readonly FeatureSettingsSectionEntry[];
  wordbook: WordbookFeatureService | null;
}

/** The settings sections the host owns; a module may not take one of these IDs. */
export const CORE_SETTINGS_SECTION_IDS: readonly string[] = [
  "general",
  "appearance",
  "shortcuts",
  "quick-translate",
  "language-detection",
  "dictionary",
  "ocr",
  "tts",
];

/** Raised when one list cannot be assembled; startup shows it instead of the shell. */
export class FeatureModuleError extends Error {
  readonly id: string;

  constructor(message: string, id: string) {
    super(message);
    this.name = "FeatureModuleError";
    this.id = id;
  }
}

function invalidId(id: string): FeatureModuleError {
  return new FeatureModuleError(t("framework.featureModule.invalidId", { id }), id);
}

/**
 * Validates one list and flattens it into what consumers read: the ordered
 * modules, their settings sections, and the optional Wordbook service.
 * It reads no storage and runs no loader, so it can fail before any work starts.
 */
export function assembleFeatureModules(modules: readonly FeatureModule[]): AssembledFeatureModules {
  const ids = new Set<string>();
  const ordered: FeatureModule[] = [];
  const settingsSections: FeatureSettingsSectionEntry[] = [];
  let wordbook: WordbookFeatureService | null = null;

  for (const module of modules) {
    const id = module.id;
    if (typeof id !== "string" || id.trim().length === 0) throw invalidId(String(id));
    if (ids.has(id))
      throw new FeatureModuleError(t("framework.featureModule.duplicate", { id }), id);
    if (CORE_SETTINGS_SECTION_IDS.includes(id)) {
      throw new FeatureModuleError(t("framework.featureModule.reservedSection", { id }), id);
    }
    if (module.settingsSection) {
      settingsSections.push({ id, ...module.settingsSection });
    }
    if (module.wordbook) {
      if (wordbook !== null) {
        throw new FeatureModuleError(t("framework.featureModule.duplicateWordbook", { id }), id);
      }
      wordbook = module.wordbook;
    }
    ids.add(id);
    ordered.push(module);
  }

  return { modules: ordered, settingsSections, wordbook };
}

/**
 * Assembles one list and then loads every module once, in list order. A list
 * that cannot be assembled fails before any loader runs; a rejected loader
 * reaches the caller, which is startup.
 */
export async function loadFeatureModules(
  modules: readonly FeatureModule[],
): Promise<AssembledFeatureModules> {
  const assembled = assembleFeatureModules(modules);
  await Promise.all(assembled.modules.map((module) => module.load?.()));
  return assembled;
}

let assembledFeatures: AssembledFeatureModules = {
  modules: [],
  settingsSections: [],
  wordbook: null,
};

/** The modules startup assembled; the shell and its pages read the same instance. */
export function getFeatureModules(): AssembledFeatureModules {
  return assembledFeatures;
}

/** Replaces the assembled modules: startup sets them before the shell mounts. */
export function setFeatureModules(features: AssembledFeatureModules | null): void {
  assembledFeatures = features ?? { modules: [], settingsSections: [], wordbook: null };
}
