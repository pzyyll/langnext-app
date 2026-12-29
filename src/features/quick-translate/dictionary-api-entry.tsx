import { List, signal, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { buildTooltip } from "../../components/ui/tooltip";
import {
  DICTIONARY_API_RELATION_KINDS,
  type DictionaryApiAudio,
  type DictionaryApiDocument,
  type DictionaryApiEtymologyEntry,
  type DictionaryApiExample,
  type DictionaryApiForm,
  type DictionaryApiPartOfSpeech,
  type DictionaryApiPronunciation,
  type DictionaryApiRelationItem,
  type DictionaryApiRelationKind,
  type DictionaryApiRelations,
  type DictionaryApiSense,
  type DictionaryApiTranslation,
  type DictionaryApiWordRef,
} from "../../integrations/dictionary";
import { formatAudioSourceLabel, formatSourceLinkLabel } from "./dictionary-source-label";
import type { QuickTranslateSelectionMenu, TextSelectionEventPayload } from "./selection-types";
import { SpeakerButton } from "./speaker-button";

export interface DictionaryApiEntryViewProps {
  testIdPrefix: string;
  document: DictionaryApiDocument;
  onLookup?: (term: string) => void;
  onPlayAudio?: (audio: DictionaryApiAudio) => void;
  playingAudioUrl?: string | null;
  onOpenUrl?: (url: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}

const WIDE_PANE_WIDTH = 420;
const LONG_RELATION_THRESHOLD = 24;

const RELATION_LABEL_KEYS: Readonly<Record<DictionaryApiRelationKind, TranslationKey>> = {
  synonyms: "dictionary.api.relation.synonyms",
  antonyms: "dictionary.api.relation.antonyms",
  hypernyms: "dictionary.api.relation.hypernyms",
  hyponyms: "dictionary.api.relation.hyponyms",
  meronyms: "dictionary.api.relation.meronyms",
  holonyms: "dictionary.api.relation.holonyms",
  troponyms: "dictionary.api.relation.troponyms",
  coordinateTerms: "dictionary.api.relation.coordinateTerms",
  related: "dictionary.api.relation.related",
  derived: "dictionary.api.relation.derived",
};

interface TranslationGroup {
  language: string;
  items: DictionaryApiTranslation[];
}

function groupTranslations(translations: readonly DictionaryApiTranslation[]): TranslationGroup[] {
  const groups = new Map<string, DictionaryApiTranslation[]>();
  for (const item of translations) {
    const existing = groups.get(item.language);
    if (existing) existing.push(item);
    else groups.set(item.language, [item]);
  }
  return [...groups.entries()].map(([language, items]) => ({ language, items }));
}

function formatPronunciationMeta(item: DictionaryApiPronunciation): string {
  const parts: string[] = [];
  if (item.tags && item.tags.length > 0) parts.push(item.tags.join(", "));
  if (item.note) parts.push(item.note);
  return parts.join(" · ");
}

function formatFormText(form: DictionaryApiForm): string {
  if (!form.tags || form.tags.length === 0) return form.form;
  return `${form.form} (${form.tags.join(", ")})`;
}

function formatRelationDetail(item: DictionaryApiRelationItem): string | undefined {
  const parts: string[] = [];
  if (item.tags && item.tags.length > 0) parts.push(item.tags.join(", "));
  if (item.sense) parts.push(item.sense);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function formatTranslationLine(item: DictionaryApiTranslation): string {
  const parts: string[] = [item.translation];
  if (item.roman) parts.push(item.roman);
  if (item.partOfSpeech) parts.push(item.partOfSpeech);
  if (item.sense) parts.push(item.sense);
  if (item.tags && item.tags.length > 0) parts.push(item.tags.join(", "));
  if (item.note) parts.push(item.note);
  return parts.join(" · ");
}

function wikipediaUrl(title: string): string {
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, "_"))}`;
}

function audioPlaybackUrl(clip: DictionaryApiAudio): string | undefined {
  return clip.mp3Url ?? clip.oggUrl;
}

function LinkText(props: {
  testID?: string;
  label: string;
  url: string;
  tooltip?: string;
  showExternalIcon?: boolean;
  onOpenUrl?: (url: string) => void;
}) {
  return (
    <If
      when={Boolean(props.onOpenUrl)}
      else={<Text class="text-xs text-muted-foreground">{props.label}</Text>}
    >
      <View
        role="link"
        focusable
        testID={props.testID}
        accessibilityLabel={props.tooltip ?? props.label}
        tooltip={props.tooltip ? buildTooltip(props.tooltip, "top") : undefined}
        onPress={() => props.onOpenUrl?.(props.url)}
        class={`min-w-0 max-w-full shrink flex-row items-center gap-0.5 rounded focus-visible:ring-2 focus-visible:ring-ring hover:opacity-80 ${motion.navigationFeedback}`}
      >
        <Text class="min-w-0 shrink text-xs text-muted-foreground underline">{props.label}</Text>
        <If when={Boolean(props.showExternalIcon)}>
          <Icon name="mdi:open-in-new" tone="muted-foreground" class="size-2.5 shrink-0" />
        </If>
      </View>
    </If>
  );
}

function RelationChip(props: {
  testID?: string;
  item: DictionaryApiRelationItem;
  onLookup?: (term: string) => void;
}) {
  const detail = () => formatRelationDetail(props.item);
  return (
    <If
      when={Boolean(props.onLookup)}
      else={
        <View class="rounded-md bg-secondary px-2 py-0.5">
          <Text class="text-xs text-secondary-foreground">{props.item.word}</Text>
        </View>
      }
    >
      <Button
        testID={props.testID}
        variant="secondary"
        size="xs"
        label={props.item.word}
        tooltip={detail()}
        onPress={() => props.onLookup?.(props.item.word)}
      />
    </If>
  );
}

function RelationGroups(props: {
  testIdPrefix: string;
  relations: DictionaryApiRelations;
  onLookup?: (term: string) => void;
}) {
  const kinds = () =>
    DICTIONARY_API_RELATION_KINDS.filter((kind) => (props.relations[kind]?.length ?? 0) > 0);

  return (
    <If when={kinds().length > 0}>
      <View class="gap-2">
        {kinds().map((kind) => {
          const items = () => props.relations[kind] ?? [];
          return (
            <View
              testID={`${props.testIdPrefix}-relation-${kind}`}
              class="flex-row items-start gap-2"
            >
              <Text class="w-24 shrink-0 pt-0.5 text-xs text-muted-foreground">
                {t(RELATION_LABEL_KEYS[kind])}
              </Text>
              <View class="min-w-0 flex-1">
                <If
                  when={items().length > LONG_RELATION_THRESHOLD}
                  else={
                    <View class="flex-row flex-wrap gap-1.5">
                      {items().map((item) => (
                        <RelationChip
                          testID={`${props.testIdPrefix}-relation-${kind}-${item.word}`}
                          item={item}
                          onLookup={props.onLookup}
                        />
                      ))}
                    </View>
                  }
                >
                  <List
                    testID={`${props.testIdPrefix}-relation-${kind}-list`}
                    each={items()}
                    keyExtractor={(item, index) => `${kind}:${index}:${item.word}`}
                    contentClass="gap-1 p-1.5"
                    class="h-52 rounded-lg border border-border bg-background"
                  >
                    {(item) => (
                      <View class="flex-row items-center gap-2">
                        <RelationChip
                          testID={`${props.testIdPrefix}-relation-${kind}-${item().word}`}
                          item={item()}
                          onLookup={props.onLookup}
                        />
                        <If when={Boolean(formatRelationDetail(item()))}>
                          <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                            {formatRelationDetail(item()) ?? ""}
                          </Text>
                        </If>
                      </View>
                    )}
                  </List>
                </If>
              </View>
            </View>
          );
        })}
      </View>
    </If>
  );
}

function WordRefRow(props: {
  testIdPrefix: string;
  label: string;
  refs: readonly DictionaryApiWordRef[];
  onLookup?: (term: string) => void;
}) {
  return (
    <View class="flex-row flex-wrap items-center gap-1.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      {props.refs.map((ref) => (
        <View class="max-w-full flex-row flex-wrap items-center gap-1">
          <If
            when={Boolean(props.onLookup)}
            else={
              <View class="rounded-md bg-secondary px-2 py-0.5">
                <Text class="text-xs text-secondary-foreground">{ref.word}</Text>
              </View>
            }
          >
            <Button
              testID={`${props.testIdPrefix}-ref-${ref.word}`}
              variant="secondary"
              size="xs"
              label={ref.word}
              tooltip={ref.sense}
              onPress={() => props.onLookup?.(ref.word)}
            />
          </If>
          <If when={Boolean(ref.sense)}>
            <Text class="text-xs text-muted-foreground">{ref.sense ?? ""}</Text>
          </If>
        </View>
      ))}
    </View>
  );
}

function ExamplesPanel(props: {
  examples: readonly DictionaryApiExample[];
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}) {
  return (
    <View class="gap-2 rounded-lg bg-secondary/70 px-3 py-2">
      {props.examples.map((example, index) => (
        <View class="gap-1.5">
          <If when={index > 0}>
            <View class="h-px w-full bg-border" />
          </If>
          <View class="flex-row items-start gap-2">
            <Icon
              name="mdi:format-quote-close"
              tone="muted-foreground"
              class="mt-0.5 size-3 shrink-0"
            />
            <View class="min-w-0 flex-1 gap-1">
              <If when={example.type === "quotation"}>
                <Text class="text-xs font-medium text-muted-foreground">
                  {t("dictionary.api.quotation")}
                </Text>
              </If>
              <View
                selectable
                onSelectionChange={(event) => props.onSelectionChange?.(event, example.text)}
                selectionMenu={props.selectionMenu}
              >
                <Text class="text-xs leading-snug text-foreground">{example.text}</Text>
              </View>
              <If when={Boolean(example.translation)}>
                <View
                  selectable
                  onSelectionChange={(event) =>
                    props.onSelectionChange?.(event, example.translation ?? "")
                  }
                  selectionMenu={props.selectionMenu}
                >
                  <Text class="text-xs text-muted-foreground">{example.translation ?? ""}</Text>
                </View>
              </If>
              <If when={Boolean(example.reference)}>
                <View class="gap-1 pt-0.5">
                  <View class="h-px w-full bg-border" />
                  <Text class="text-xs text-muted-foreground">{example.reference ?? ""}</Text>
                </View>
              </If>
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

function SenseBlock(props: {
  testIdPrefix: string;
  sense: DictionaryApiSense;
  onLookup?: (term: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}) {
  const metaLabels = () => {
    const items: string[] = [];
    if (props.sense.qualifier) items.push(props.sense.qualifier);
    if (props.sense.tags) items.push(...props.sense.tags);
    if (props.sense.topics) items.push(...props.sense.topics);
    return items;
  };

  return (
    <View class="gap-2">
      <If when={metaLabels().length > 0}>
        <View class="flex-row flex-wrap items-center gap-1.5">
          {metaLabels().map((label) => (
            <View class="rounded-md bg-secondary px-1.5 py-0.5">
              <Text class="text-xs text-muted-foreground">{label}</Text>
            </View>
          ))}
        </View>
      </If>

      <If when={(props.sense.parentDefinitions?.length ?? 0) > 0}>
        <View class="gap-0.5">
          {(props.sense.parentDefinitions ?? []).map((parent) => (
            <Text class="text-xs text-muted-foreground">{parent}</Text>
          ))}
        </View>
      </If>

      <View
        selectable
        class="min-w-0"
        onSelectionChange={(event) => props.onSelectionChange?.(event, props.sense.definition)}
        selectionMenu={props.selectionMenu}
      >
        <Text class="text-sm leading-snug text-foreground">{props.sense.definition}</Text>
      </View>

      <If when={(props.sense.formOf?.length ?? 0) > 0}>
        <WordRefRow
          testIdPrefix={`${props.testIdPrefix}-form-of`}
          label={t("dictionary.api.formOf")}
          refs={props.sense.formOf ?? []}
          onLookup={props.onLookup}
        />
      </If>

      <If when={(props.sense.altOf?.length ?? 0) > 0}>
        <WordRefRow
          testIdPrefix={`${props.testIdPrefix}-alt-of`}
          label={t("dictionary.api.altOf")}
          refs={props.sense.altOf ?? []}
          onLookup={props.onLookup}
        />
      </If>

      <If when={(props.sense.examples?.length ?? 0) > 0}>
        <ExamplesPanel
          examples={props.sense.examples ?? []}
          onSelectionChange={props.onSelectionChange}
          selectionMenu={props.selectionMenu}
        />
      </If>

      <If when={props.sense.relations !== undefined}>
        <RelationGroups
          testIdPrefix={props.testIdPrefix}
          relations={props.sense.relations ?? {}}
          onLookup={props.onLookup}
        />
      </If>
    </View>
  );
}

function PartOfSpeechBlock(props: {
  testIdPrefix: string;
  partOfSpeech: DictionaryApiPartOfSpeech;
  wide: boolean;
  onLookup?: (term: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}) {
  const formsText = () => (props.partOfSpeech.forms ?? []).map(formatFormText).join(" · ");
  const hasHeader = () =>
    Boolean(
      props.partOfSpeech.partOfSpeech ||
      props.partOfSpeech.headword ||
      (props.partOfSpeech.forms?.length ?? 0) > 0,
    );

  return (
    <View class="gap-3">
      <If when={hasHeader()}>
        <View
          class={
            props.wide
              ? "min-w-0 w-full flex-row flex-wrap items-baseline justify-between gap-2"
              : "min-w-0 gap-1.5"
          }
        >
          <View
            class={
              props.wide
                ? "min-w-0 flex-1 flex-row flex-wrap items-baseline gap-2"
                : "min-w-0 w-full flex-row flex-wrap items-baseline gap-2"
            }
          >
            <If when={Boolean(props.partOfSpeech.partOfSpeech)}>
              <View class="shrink-0 rounded-md bg-secondary px-2 py-0.5">
                <Text class="text-xs font-medium text-secondary-foreground">
                  {props.partOfSpeech.partOfSpeech}
                </Text>
              </View>
            </If>
            <If when={Boolean(props.partOfSpeech.headword)}>
              <Text
                testID={`${props.testIdPrefix}-headword`}
                class="min-w-0 flex-1 text-sm font-medium text-foreground"
              >
                {props.partOfSpeech.headword ?? ""}
              </Text>
            </If>
          </View>
          <If when={(props.partOfSpeech.forms?.length ?? 0) > 0}>
            <Text class="min-w-0 text-xs text-muted-foreground">
              {`${t("dictionary.forms")}: ${formsText()}`}
            </Text>
          </If>
        </View>
      </If>

      <View class="gap-3">
        {props.partOfSpeech.senses.map((sense, senseIndex) => (
          <SenseBlock
            testIdPrefix={`${props.testIdPrefix}-sense-${senseIndex}`}
            sense={sense}
            onLookup={props.onLookup}
            onSelectionChange={props.onSelectionChange}
            selectionMenu={props.selectionMenu}
          />
        ))}
      </View>

      <If when={props.partOfSpeech.relations !== undefined}>
        <RelationGroups
          testIdPrefix={props.testIdPrefix}
          relations={props.partOfSpeech.relations ?? {}}
          onLookup={props.onLookup}
        />
      </If>
    </View>
  );
}

function EtymologyInfoPanel(props: {
  testIdPrefix: string;
  entryIndex: number;
  entry: DictionaryApiEtymologyEntry;
  onPlayAudio?: (audio: DictionaryApiAudio) => void;
  playingAudioUrl?: string | null;
  onOpenUrl?: (url: string) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}) {
  const hasOrigin = () =>
    props.entry.etymologyNumber !== undefined || Boolean(props.entry.etymology);
  const hasPronunciations = () => (props.entry.pronunciations?.length ?? 0) > 0;
  const playableAudio = () =>
    (props.entry.audio ?? [])
      .map((clip, clipIndex) => ({ clip, clipIndex, url: audioPlaybackUrl(clip) }))
      .filter((item): item is { clip: DictionaryApiAudio; clipIndex: number; url: string } =>
        Boolean(item.url),
      );
  const hasMediaRow = () => hasPronunciations() || playableAudio().length > 0;
  const hasLexicalRow = () =>
    (props.entry.rhymes?.length ?? 0) > 0 ||
    (props.entry.homophones?.length ?? 0) > 0 ||
    (props.entry.hyphenation?.length ?? 0) > 0 ||
    (props.entry.wikipedia?.length ?? 0) > 0;
  const originLabel = () =>
    props.entry.etymologyNumber !== undefined
      ? `${t("dictionary.etymology")} ${props.entry.etymologyNumber}`
      : t("dictionary.etymology");

  return (
    <If when={hasOrigin() || hasMediaRow() || hasLexicalRow()}>
      <View class="gap-2.5 rounded-lg border border-border bg-secondary/70 px-3 py-2.5">
        <If when={hasOrigin()}>
          <View
            testID={`${props.testIdPrefix}-etymology-${props.entryIndex}`}
            class="flex-row flex-wrap items-baseline gap-2"
          >
            <View class="rounded-md border border-border bg-background px-2 py-0.5">
              <Text class="text-xs font-semibold text-foreground">{originLabel()}</Text>
            </View>
            <If when={Boolean(props.entry.etymology)}>
              <View
                selectable
                class="min-w-0 flex-1"
                onSelectionChange={(event) =>
                  props.onSelectionChange?.(event, props.entry.etymology ?? "")
                }
                selectionMenu={props.selectionMenu}
              >
                <Text class="text-xs leading-snug text-foreground">
                  {props.entry.etymology ?? ""}
                </Text>
              </View>
            </If>
          </View>
        </If>

        <If when={hasOrigin() && (hasMediaRow() || hasLexicalRow())}>
          <View class="h-px w-full bg-border" />
        </If>

        <If when={hasMediaRow()}>
          <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1.5">
            {(props.entry.pronunciations ?? []).map((item) => {
              const meta = formatPronunciationMeta(item);
              return (
                <View class="max-w-full flex-row flex-wrap items-baseline gap-1.5">
                  <If when={(item.accents?.length ?? 0) > 0}>
                    <Text class="text-xs font-medium text-muted-foreground">
                      {(item.accents ?? []).join(", ")}
                    </Text>
                  </If>
                  <If when={Boolean(item.ipa)}>
                    <Text class="text-xs text-foreground">{item.ipa ?? ""}</Text>
                  </If>
                  <If when={Boolean(item.enpr)}>
                    <Text class="text-xs text-muted-foreground">{item.enpr ?? ""}</Text>
                  </If>
                  <If when={Boolean(meta)}>
                    <Text class="text-xs text-muted-foreground">{meta}</Text>
                  </If>
                </View>
              );
            })}
            {playableAudio().map(({ clip, clipIndex, url }) => {
              const playing = props.playingAudioUrl === url;
              const accentLabel = clip.accents?.length ? clip.accents.join(", ") : "";
              const label = playing
                ? t("dictionary.api.stopAudio")
                : [t("dictionary.api.playAudio"), clip.author, clip.license?.name]
                    .filter(Boolean)
                    .join(" · ");
              return (
                <View class="max-w-full flex-row items-center gap-0.5">
                  <If when={Boolean(accentLabel)}>
                    <Text class="text-xs font-medium text-muted-foreground">{accentLabel}</Text>
                  </If>
                  <SpeakerButton
                    testID={`${props.testIdPrefix}-audio-${props.entryIndex}-${clipIndex}`}
                    control={{
                      disabled: false,
                      tooltip: label,
                      label,
                      icon: playing ? "mdi:stop-circle-outline" : "mdi:volume-high",
                      busy: playing,
                    }}
                    onPress={() => props.onPlayAudio?.(clip)}
                  />
                </View>
              );
            })}
          </View>
        </If>

        <If when={hasMediaRow() && hasLexicalRow()}>
          <View class="h-px w-full bg-border" />
        </If>

        <If when={hasLexicalRow()}>
          <View class="flex-row flex-wrap items-baseline gap-x-3 gap-y-1">
            <If when={(props.entry.rhymes?.length ?? 0) > 0}>
              <Text
                testID={`${props.testIdPrefix}-rhymes-${props.entryIndex}`}
                class="text-xs text-muted-foreground"
              >
                {`${t("dictionary.api.rhymes")} ${(props.entry.rhymes ?? []).join(" · ")}`}
              </Text>
            </If>
            <If when={(props.entry.homophones?.length ?? 0) > 0}>
              <Text
                testID={`${props.testIdPrefix}-homophones-${props.entryIndex}`}
                class="text-xs text-muted-foreground"
              >
                {`${t("dictionary.api.homophones")} ${(props.entry.homophones ?? []).join(" · ")}`}
              </Text>
            </If>
            <If when={(props.entry.hyphenation?.length ?? 0) > 0}>
              <Text
                testID={`${props.testIdPrefix}-hyphenation-${props.entryIndex}`}
                class="text-xs text-muted-foreground"
              >
                {`${t("dictionary.api.hyphenation")} ${(props.entry.hyphenation ?? []).join("·")}`}
              </Text>
            </If>
            <If when={(props.entry.wikipedia?.length ?? 0) > 0}>
              <View
                testID={`${props.testIdPrefix}-wikipedia-${props.entryIndex}`}
                class="max-w-full flex-row flex-wrap items-baseline gap-1.5"
              >
                <Text class="text-xs text-muted-foreground">{t("dictionary.api.wikipedia")}</Text>
                {(props.entry.wikipedia ?? []).map((title) => (
                  <LinkText label={title} url={wikipediaUrl(title)} onOpenUrl={props.onOpenUrl} />
                ))}
              </View>
            </If>
          </View>
        </If>
      </View>
    </If>
  );
}

/** Full structured view for an Open Dictionary v3 document and its translations. */
export function DictionaryApiEntryView(props: DictionaryApiEntryViewProps) {
  const wide = signal(false);
  const translationGroups = () => groupTranslations(props.document.translations);
  const translationsListHeight = () => {
    const rowCount = Math.max(translationGroups().length, props.document.translations.length);
    return Math.min(200, Math.max(56, rowCount * 56));
  };
  const audioCredits = () =>
    props.document.entries.flatMap((entry, entryIndex) =>
      (entry.audio ?? [])
        .map((clip, clipIndex) => ({ clip, entryIndex, clipIndex }))
        .filter(({ clip }) =>
          Boolean(
            clip.author ||
            clip.license?.name ||
            clip.sourceUrl ||
            clip.file ||
            (clip.tags?.length ?? 0) > 0,
          ),
        ),
    );
  const hasEntryAttribution = () =>
    Boolean(props.document.license?.name || (props.document.sourceUrls?.length ?? 0) > 0);
  const hasAttribution = () => hasEntryAttribution() || audioCredits().length > 0;

  return (
    <View
      testID={`${props.testIdPrefix}-api-entry`}
      class="gap-4"
      onLayout={({ bounds }) => wide.set(bounds.size.width >= WIDE_PANE_WIDTH)}
    >
      {props.document.entries.map((entry, entryIndex) => (
        <View class="gap-4">
          <If when={entryIndex > 0}>
            <View class="h-px w-full bg-border" />
          </If>
          <EtymologyInfoPanel
            testIdPrefix={props.testIdPrefix}
            entryIndex={entryIndex}
            entry={entry}
            onPlayAudio={props.onPlayAudio}
            playingAudioUrl={props.playingAudioUrl}
            onOpenUrl={props.onOpenUrl}
            onSelectionChange={props.onSelectionChange}
            selectionMenu={props.selectionMenu}
          />
          {entry.partsOfSpeech.map((pos, posIndex) => (
            <View class="gap-4">
              <If when={posIndex > 0}>
                <View class="h-px w-full bg-border" />
              </If>
              <PartOfSpeechBlock
                testIdPrefix={`${props.testIdPrefix}-entry-${entryIndex}-pos-${posIndex}`}
                partOfSpeech={pos}
                wide={wide()}
                onLookup={props.onLookup}
                onSelectionChange={props.onSelectionChange}
                selectionMenu={props.selectionMenu}
              />
            </View>
          ))}
        </View>
      ))}

      <If when={translationGroups().length > 0}>
        <View class="gap-4">
          <View class="h-px w-full bg-border" />
          <View testID={`${props.testIdPrefix}-translations`} class="gap-2">
            <Text class="text-xs font-medium text-muted-foreground">
              {t("dictionary.api.translations")}
            </Text>
            <List
              testID={`${props.testIdPrefix}-translations-list`}
              each={translationGroups()}
              keyExtractor={(group) => group.language}
              separator={<View class="h-px w-full bg-border" />}
              // Virtualized List inside Scroll requires an explicit height so Taffy does not collapse it to zero.
              style={{ height: translationsListHeight() }}
              class="rounded-lg border border-border bg-background"
            >
              {(group) => (
                <View class="flex-row items-start gap-2.5 px-3 py-2">
                  <Text class="w-24 shrink-0 text-xs font-semibold text-foreground">
                    {group().language}
                  </Text>
                  <View class="min-w-0 flex-1 gap-1">
                    {group().items.map((item) => (
                      <Text class="text-xs leading-snug text-foreground">
                        {formatTranslationLine(item)}
                      </Text>
                    ))}
                  </View>
                </View>
              )}
            </List>
          </View>
        </View>
      </If>

      <If when={hasAttribution()}>
        <View class="gap-3">
          <View class="h-px w-full bg-border" />
          <View testID={`${props.testIdPrefix}-attribution`} class="gap-1.5">
            <If when={audioCredits().length > 0}>
              <View class="flex-row items-baseline gap-2">
                <Text class="w-10 shrink-0 text-xs font-medium text-muted-foreground">
                  {t("dictionary.api.audio")}
                </Text>
                <View class="min-w-0 flex-1 gap-1">
                  {audioCredits().map(({ clip, entryIndex, clipIndex }) => {
                    const textParts = [
                      clip.accents?.length ? clip.accents.join(", ") : "",
                      clip.author ?? "",
                    ].filter(Boolean);
                    const tagsText = clip.tags?.length ? clip.tags.join(", ") : "";
                    const hasLicense = Boolean(clip.license?.name);
                    const hasPrefixBeforeTags = textParts.length > 0 || hasLicense;
                    const hasPrefixBeforeSource = hasPrefixBeforeTags || Boolean(tagsText);
                    return (
                      <View class="flex-row flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        {textParts.map((part, partIndex) => (
                          <View class="flex-row items-baseline gap-1.5">
                            <If when={partIndex > 0}>
                              <Text class="text-xs text-muted-foreground/50">·</Text>
                            </If>
                            <Text class="text-xs text-muted-foreground">{part}</Text>
                          </View>
                        ))}
                        <If when={hasLicense}>
                          <If when={textParts.length > 0}>
                            <Text class="text-xs text-muted-foreground/50">·</Text>
                          </If>
                          <LinkText
                            label={clip.license?.name ?? ""}
                            url={clip.license?.url ?? ""}
                            tooltip={clip.license?.url}
                            onOpenUrl={clip.license?.url ? props.onOpenUrl : undefined}
                          />
                        </If>
                        <If when={Boolean(tagsText)}>
                          <If when={hasPrefixBeforeTags}>
                            <Text class="text-xs text-muted-foreground/50">·</Text>
                          </If>
                          <Text class="text-xs text-muted-foreground">{tagsText}</Text>
                        </If>
                        <If when={Boolean(clip.sourceUrl || clip.file)}>
                          <If when={hasPrefixBeforeSource}>
                            <Text class="text-xs text-muted-foreground/50">·</Text>
                          </If>
                          <If
                            when={Boolean(clip.sourceUrl)}
                            else={
                              <Text class="min-w-0 text-xs text-muted-foreground">
                                {clip.file ?? ""}
                              </Text>
                            }
                          >
                            <LinkText
                              testID={`${props.testIdPrefix}-audio-source-${entryIndex}-${clipIndex}`}
                              label={formatAudioSourceLabel(clip.sourceUrl!, clip.file)}
                              url={clip.sourceUrl!}
                              tooltip={clip.sourceUrl!}
                              showExternalIcon
                              onOpenUrl={props.onOpenUrl}
                            />
                          </If>
                        </If>
                      </View>
                    );
                  })}
                </View>
              </View>
            </If>
            <If when={hasEntryAttribution()}>
              <View class="flex-row items-baseline gap-2">
                <If when={audioCredits().length > 0}>
                  <Text class="w-10 shrink-0 text-xs font-medium text-muted-foreground">
                    {t("dictionary.api.entry")}
                  </Text>
                </If>
                <View class="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-1.5 gap-y-1">
                  <If when={Boolean(props.document.license?.name)}>
                    <LinkText
                      label={props.document.license?.name ?? ""}
                      url={props.document.license?.url ?? ""}
                      tooltip={props.document.license?.url}
                      onOpenUrl={props.document.license?.url ? props.onOpenUrl : undefined}
                    />
                  </If>
                  {(props.document.sourceUrls ?? []).map((url, index) => (
                    <View class="min-w-0 max-w-full shrink flex-row items-center gap-1.5">
                      <If when={Boolean(props.document.license?.name) || index > 0}>
                        <Text class="text-xs text-muted-foreground/50">·</Text>
                      </If>
                      <LinkText
                        testID={`${props.testIdPrefix}-source-${index}`}
                        label={formatSourceLinkLabel(url)}
                        url={url}
                        tooltip={url}
                        showExternalIcon
                        onOpenUrl={props.onOpenUrl}
                      />
                    </View>
                  ))}
                </View>
              </View>
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
