// ABOUTME: The phonetic the drawer and toolbar show for a dictionary lookup.
// ABOUTME: Every hit is asked, so source order cannot hide a pronunciation.
import type { DictionaryEntry } from "../../integrations/dictionary";

/**
 * The first IPA among the hits. One word can match several dictionaries, and the
 * one that matched first may be the one without a pronunciation.
 */
export function preferredPhonetic(entries: readonly DictionaryEntry[]): string {
  for (const entry of entries) {
    const ipa = entry.phonetics[0]?.ipa;
    if (ipa) return ipa;
  }
  return "";
}
