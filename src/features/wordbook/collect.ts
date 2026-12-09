import { t } from "nsh/i18n";
import type { HostModels, HostServices } from "../../framework/integrations";
import type {
  WordbookEntryInput,
  WordbookFailure,
  WordbookResult,
} from "../../integrations/wordbook/types";
import { createLogger } from "../../services/log";
import { wordbookDestinations } from "./destinations";

const log = createLogger("wordbook/collect");

/** Wordbook destinations never resolve a model; the contract still asks for access. */
const NO_MODELS: HostModels = {
  resolveSaved: async () => ({ ok: false, reason: "wordbook destinations do not use models" }),
  generateText: async () => {
    throw new Error("Wordbook destinations do not generate text.");
  },
  generateTextFromImage: async () => {
    throw new Error("Wordbook destinations do not generate text.");
  },
};

export type WordbookCollectResult = WordbookResult;

function failure(failure: WordbookFailure, message: string): WordbookCollectResult {
  return { ok: false, failure, message };
}

function hostServices(credential: HostServices["credential"]): HostServices {
  return { credential, models: NO_MODELS, log };
}

/**
 * Writes one entry to the one selected destination. This is a write, not a
 * search: it checks readiness for that destination only, captures its identity
 * before preflight, and submits at most once. A timeout after submission leaves
 * the outcome unknown; nothing is retried or sent to another destination.
 */
export async function collectWordbookEntry(
  input: WordbookEntryInput,
): Promise<WordbookCollectResult> {
  const selected = wordbookDestinations.selected();
  if (selected === null) return failure("unavailable", t("quickTranslate.collectUnavailable"));
  const identity = wordbookDestinations.identity(selected.id);
  const credential = await wordbookDestinations.readCredential(selected.id);
  const host = hostServices(credential);

  const readiness = await selected.definition.readiness(selected.binding, host);
  if (!readiness.ready) return failure("unavailable", readiness.reason);

  // The selection may have changed while readiness ran.
  if (!(await wordbookDestinations.isCurrent(selected.id, identity))) {
    return failure("notCurrent", t("quickTranslate.collectNotCurrent"));
  }
  if (!(await input.isCurrent())) {
    return failure("notCurrent", t("quickTranslate.collectNotCurrent"));
  }

  const stillCurrent = async () =>
    (await wordbookDestinations.isCurrent(selected.id, identity)) && (await input.isCurrent());
  let result: WordbookResult;
  try {
    result = (await selected.definition.execute(
      selected.binding,
      {
        sourceText: input.sourceText,
        translatedText: input.translatedText,
        isCurrent: stillCurrent,
      },
      host,
    )) as WordbookResult;
  } catch (cause) {
    log.warn("A Wordbook destination failed unexpectedly.", cause);
    result = failure("unavailable", t("quickTranslate.collectUnavailable"));
  }
  if (
    wordbookDestinations.selected()?.id !== selected.id ||
    wordbookDestinations.identity(selected.id) !== identity
  ) {
    return failure("notCurrent", t("quickTranslate.collectNotCurrent"));
  }
  return result;
}
