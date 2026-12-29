import { mount, Scroll, signal, Text, View } from "nsh";
import { Button } from "../../../../src/components/ui/button";
import { DictionaryApiEntryView } from "../../../../src/features/quick-translate/dictionary-api-entry";
import {
  DockedDictionaryDrawer,
  type DictionaryDrawerState,
} from "../../../../src/features/quick-translate/dictionary-drawer";
import { DictionaryEntryView } from "../../../../src/features/quick-translate/dictionary-entry";
import type { QuickSpeechCoordinator } from "../../../../src/features/quick-translate/speech";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";
import type {
  DictionaryApiDocument,
  DictionaryEntry,
} from "../../../../src/integrations/dictionary";

const POPULATED_V3_DOCUMENT: DictionaryApiDocument = {
  word: "hello",
  entries: [
    {
      word: "hello",
      etymologyNumber: 1,
      etymology: "First attested in 1826. From holla, hollo (attested 1588).",
      pronunciations: [
        { ipa: "/həˈləʊ/", accents: ["UK"], tags: ["RP"], note: "standard" },
        { enpr: "hĕ-lōʹ", accents: ["US"] },
      ],
      audio: [
        {
          file: "En-uk-hello.ogg",
          mp3Url: "https://example.org/en-uk-hello.mp3",
          accents: ["UK"],
          author: "Judith Franck",
          license: { name: "CC BY 3.0 US", url: "https://creativecommons.org/licenses/by/3.0/us/" },
          sourceUrl: "https://commons.wikimedia.org/wiki/File:En-uk-hello.ogg",
        },
      ],
      rhymes: ["-ɛləʊ"],
      homophones: ["hallow"],
      hyphenation: ["hel", "lo"],
      wikipedia: ["Thomas Edison"],
      partsOfSpeech: [
        {
          partOfSpeech: "interjection",
          headword: "hello-head",
          forms: [{ form: "hullo", tags: ["UK", "alternative"] }],
          relations: {
            synonyms: [{ word: "hi" }],
            antonyms: [{ word: "goodbye" }],
            hypernyms: [{ word: "salutation" }],
            hyponyms: [{ word: "howdy" }],
            meronyms: [{ word: "wave" }],
            holonyms: [{ word: "conversation" }],
            troponyms: [{ word: "hail" }],
            coordinateTerms: [{ word: "bye" }],
            related: [{ word: "hollo" }],
            derived: [{ word: "hello girl" }],
          },
          senses: [
            {
              definition: "A greeting said when meeting someone.",
              parentDefinitions: ["An expression of welcome."],
              tags: ["polite"],
              topics: ["greetings"],
              qualifier: "general",
              examples: [
                { text: "Hello, everyone.", type: "example" },
                {
                  text: "Hello, old friend.",
                  type: "quotation",
                  reference: "1890, Example Novel",
                  translation: "你好，老朋友。",
                },
              ],
              formOf: [{ word: "hollo" }],
              altOf: [{ word: "hallo" }],
            },
          ],
        },
      ],
    },
    {
      word: "hello",
      etymologyNumber: 2,
      etymology: "Second etymology origin.",
      partsOfSpeech: [
        {
          partOfSpeech: "verb",
          senses: [{ definition: "To greet with hello." }],
        },
      ],
    },
  ],
  translations: [
    {
      word: "hello",
      partOfSpeech: "interjection",
      language: "Japanese",
      languageCode: "ja",
      translation: "こんにちは",
      sense: "greeting",
      roman: "konnichiwa",
      tags: ["polite"],
      note: "daytime greeting",
    },
  ],
  license: { name: "CC BY-SA 4.0", url: "https://creativecommons.org/licenses/by-sa/4.0/" },
  sourceUrls: ["https://en.wiktionary.org/wiki/hello"],
};

const EMPTY_V3_DOCUMENT: DictionaryApiDocument = {
  word: "plain",
  entries: [
    {
      word: "plain",
      partsOfSpeech: [
        {
          partOfSpeech: "noun",
          senses: [{ definition: "A flat expanse of land." }],
        },
      ],
    },
  ],
  translations: [],
};

const POPULATED_V2_ENTRY: DictionaryEntry = {
  found: true,
  term: "hello",
  etymology: "early 19th century: variant of hollo",
  phonetics: [
    {
      label: "",
      ipa: "/həˈləʊ/",
      audioUrl: "https://example.org/v2-hello.mp3",
      audioSourceUrl: "https://commons.wikimedia.org/wiki/File:En-uk-hello.ogg",
      audioLicense: "BY-SA 3.0",
    },
    {
      label: "",
      ipa: "/həˈləʉ/",
      audioUrl: "https://example.org/v2-au-hello.mp3",
      audioSourceUrl: "https://commons.wikimedia.org/wiki/File:En-au-hello.ogg",
      audioLicense: "CC BY-SA 4.0",
    },
    { label: "", ipa: "/hɛˈloʊ/" },
    { label: "", ipa: "/hɛˈloː/" },
    { label: "", ipa: "/həˈlo(w)/" },
  ],
  senses: [
    {
      partOfSpeech: "interjection",
      glosses: ["A greeting said when meeting someone."],
      example: "Hello, everyone.",
    },
    {
      partOfSpeech: "interjection",
      glosses: ["A greeting used on the telephone."],
      example: "Hello? Who is speaking?",
    },
  ],
  synonyms: ["hi", "ciao"],
  antonyms: ["goodbye"],
  licenseName: "CC BY-SA 4.0",
  sourceUrls: ["https://en.wiktionary.org/wiki/hello"],
};

const PLAIN_V2_ENTRY: DictionaryEntry = {
  found: true,
  term: "plain",
  phonetics: [{ label: "", ipa: "/pleɪn/" }],
  senses: [{ partOfSpeech: "adjective", glosses: ["Not decorated or elaborate."] }],
};

const NARROW_V2_ENTRY: DictionaryEntry = {
  found: true,
  term: "origin",
  phonetics: [
    {
      label: "",
      ipa: "/ˈɒɹ.ɪ.dʒɪn/",
      audioUrl: "https://example.org/v2-origin.mp3",
    },
    { label: "", ipa: "/ˈɒɹ.ɪ.dʒɪn/" },
    { label: "", ipa: "/ˈoɹ.ə.dʒɪn/" },
    { label: "", ipa: "/ˈɑɹ.ɪ.dʒɪn/" },
    { label: "", ipa: "/ˈɔɹ.ɪ.dʒɪn/" },
    { label: "", ipa: "/ˈɑɹ.ə.dʒɪn/" },
  ],
  senses: [{ partOfSpeech: "noun", glosses: ["The beginning of something."] }],
};

const LONG_HEADWORD_DOCUMENT: DictionaryApiDocument = {
  word: "kanban",
  entries: [
    {
      word: "kanban",
      partsOfSpeech: [
        {
          partOfSpeech: "noun",
          headword: "kanban",
          senses: [{ definition: "A short headword." }],
        },
        {
          partOfSpeech: "noun",
          headword: "kanban (countable and uncountable, plural kanbans)",
          forms: [{ form: "kanbans", tags: ["plural"] }],
          senses: [{ definition: "A manufacturing card." }],
        },
      ],
    },
  ],
  translations: [],
};

const LONG_DERIVED_DOCUMENT: DictionaryApiDocument = {
  word: "bank",
  entries: [
    {
      word: "bank",
      partsOfSpeech: [
        {
          partOfSpeech: "noun",
          relations: {
            derived: Array.from({ length: 30 }, (_, index) => ({
              word: `bank-derived-${index + 1}`,
            })),
          },
          senses: [{ definition: "A financial institution." }],
        },
      ],
    },
  ],
  translations: [],
};

const DRAWER_SPEECH = {
  control: () => ({ disabled: true, label: "Speak", icon: "mdi:volume-high", busy: false }),
  toggle: () => {},
  drawerDictionaryError: () => null,
  dismissDrawerDictionaryError: () => {},
} as unknown as QuickSpeechCoordinator;

function DictionaryApiEntryHarness() {
  const ready = signal(false);
  const drawerMode = signal(false);
  const eventLog = signal("none");
  const drawerState: DictionaryDrawerState = {
    open: true,
    canGoBack: false,
    active: {
      status: "entry",
      query: { term: "hello", explanationLanguage: "zh-CN", region: "drawer" },
      entry: {
        found: true,
        term: "hello",
        phonetics: [{ label: "UK", ipa: "/həˈləʊ/" }],
        senses: [
          { partOfSpeech: "interjection", glosses: ["A greeting said when meeting someone."] },
        ],
        apiDocument: POPULATED_V3_DOCUMENT,
      },
      anki: { status: "idle" },
    },
  };

  void Promise.all([loadLanguage(), loadAppearance()]).finally(() => ready.set(true));

  return (
    <If when={ready()}>
      <If
        when={drawerMode()}
        else={
          <Scroll class="flex-1 bg-background p-4">
            <View class="gap-6">
              <View class="flex-row items-center gap-3">
                <Text testID="entry-event-log" class="text-xs text-muted-foreground">
                  {eventLog()}
                </Text>
                <Button
                  testID="toggle-drawer-mode"
                  variant="secondary"
                  size="xs"
                  label="Drawer mode"
                  onPress={() => drawerMode.set(true)}
                />
              </View>

              <View testID="pane-v3-full" class="rounded-xl border border-border p-4">
                <DictionaryApiEntryView
                  testIdPrefix="v3-full"
                  document={POPULATED_V3_DOCUMENT}
                  onLookup={(word) => eventLog.set(`api-lookup:${word}`)}
                  onPlayAudio={(clip) =>
                    eventLog.set(`api-audio:${clip.mp3Url ?? clip.oggUrl ?? ""}`)
                  }
                  onOpenUrl={(url) => eventLog.set(`api-url:${url}`)}
                />
              </View>

              <View testID="pane-v3-empty" class="rounded-xl border border-border p-4">
                <DictionaryApiEntryView
                  testIdPrefix="v3-empty"
                  document={EMPTY_V3_DOCUMENT}
                  onLookup={(word) => eventLog.set(`api-empty-lookup:${word}`)}
                />
              </View>

              <View testID="pane-v3-long" class="rounded-xl border border-border p-4">
                <DictionaryApiEntryView
                  testIdPrefix="v3-long"
                  document={LONG_DERIVED_DOCUMENT}
                  onLookup={(word) => eventLog.set(`api-long-lookup:${word}`)}
                />
              </View>

              <View testID="pane-v3-headword" class="w-80 rounded-xl border border-border p-4">
                <DictionaryApiEntryView
                  testIdPrefix="v3-headword"
                  document={LONG_HEADWORD_DOCUMENT}
                />
              </View>

              <View testID="pane-v2-full" class="rounded-xl border border-border p-4">
                <DictionaryEntryView
                  testIdPrefix="v2-full"
                  entry={POPULATED_V2_ENTRY}
                  onLookupSynonym={(word) => eventLog.set(`v2-lookup:${word}`)}
                  onPlayAudio={(url) => eventLog.set(`v2-audio:${url}`)}
                  onOpenUrl={(url) => eventLog.set(`v2-url:${url}`)}
                />
              </View>

              <View testID="pane-v2-plain" class="rounded-xl border border-border p-4">
                <DictionaryEntryView
                  testIdPrefix="v2-plain"
                  entry={PLAIN_V2_ENTRY}
                  onLookupSynonym={(word) => eventLog.set(`v2-plain-lookup:${word}`)}
                />
              </View>

              <View testID="pane-v2-narrow" class="w-80 rounded-xl border border-border p-4">
                <DictionaryEntryView
                  testIdPrefix="v2-narrow"
                  entry={NARROW_V2_ENTRY}
                  onPlayAudio={(url) => eventLog.set(`v2-narrow-audio:${url}`)}
                />
              </View>
            </View>
          </Scroll>
        }
      >
        <View class="h-[640px] flex-1 bg-background">
          <DockedDictionaryDrawer
            state={drawerState}
            speech={DRAWER_SPEECH}
            onBack={() => {}}
            onPromote={() => {}}
            onClose={() => {}}
            onRetry={() => {}}
            onDrillDown={(word) => eventLog.set(`drawer-lookup:${word}`)}
            onOpenUrl={(url) => eventLog.set(`drawer-url:${url}`)}
            fetchImpl={async () => ({
              ok: false,
              status: 500,
              json: async () => ({}),
              text: async () => "",
            })}
          />
        </View>
      </If>
    </If>
  );
}

mount(DictionaryApiEntryHarness);
