// ABOUTME: Shared data adapters for the Windows dictionary drawer tests.
import type { DictionaryNative } from "langnext-native";
import type { DictionaryEntry } from "../../../integrations/dictionary";
import type { QuickSpeechCoordinator } from "../speech";

export const fixtureSpeech = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
} as unknown as QuickSpeechCoordinator;

type LocalHit = NonNullable<Awaited<ReturnType<typeof DictionaryNative.lookupLocal>>["hit"]>;

export function toDrawerEntry(hit: LocalHit): DictionaryEntry {
  return {
    found: true,
    term: hit.entry.term,
    phonetics: hit.entry.phonetics,
    senses: hit.entry.senses.map((sense) => ({
      partOfSpeech: sense.partOfSpeech,
      glosses: sense.glosses,
      ...(sense.example ? { example: sense.example } : {}),
      ...(sense.exampleTranslation ? { exampleTranslation: sense.exampleTranslation } : {}),
    })),
    ...(hit.entry.notes ? { notes: hit.entry.notes } : {}),
    ...(hit.fullEntry ? { fullEntry: hit.fullEntry } : {}),
  };
}
