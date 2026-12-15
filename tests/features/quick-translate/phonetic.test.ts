import { expect, test } from "nsh/test";
import type { DictionaryEntry } from "../../../src/integrations/dictionary";
import { preferredPhonetic } from "../../../src/features/quick-translate/phonetic";

function entry(term: string, phonetics: { label: string; ipa: string }[]): DictionaryEntry {
  return { found: true, term, phonetics, senses: [] };
}

test("dictionary phonetic: takes the first hit that has one", () => {
  expect(
    preferredPhonetic([entry("你好", []), entry("你好", [{ label: "拼音", ipa: "nĭhăo" }])]),
  ).toBe("nĭhăo");
  expect(preferredPhonetic([entry("hello", [{ label: "US", ipa: "/həˈloʊ/" }])])).toBe("/həˈloʊ/");
  expect(preferredPhonetic([entry("hello", [])])).toBe("");
  expect(preferredPhonetic([])).toBe("");
});
