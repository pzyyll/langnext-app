import { Text, View, type ViewRef } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { buildTooltip } from "../../components/ui/tooltip";
import type { DictionaryEntry } from "../../integrations/dictionary";
import { formatAudioSourceLabel, formatSourceLinkLabel } from "./dictionary-source-label";
import type { QuickTranslateSelectionMenu, TextSelectionEventPayload } from "./selection-types";
import { SpeakerButton } from "./speaker-button";

export interface DictionaryEntryViewProps {
  testIdPrefix: string;
  entry: DictionaryEntry;
  contextSentence?: string;
  onLookupSynonym?: (term: string) => void;
  onPlayAudio?: (url: string) => void;
  playingAudioUrl?: string | null;
  onOpenUrl?: (url: string) => void;
  /** Opens the native full-entry view; offered only when the entry carries a local reference. */
  onOpenFullEntry?: () => void;
  /** Receives the opener so closing the full view can return focus to it. */
  fullEntryOpenerRef?: (node: ViewRef) => void;
  onSelectionChange?: (event: TextSelectionEventPayload, fullText: string) => void;
  selectionMenu?: QuickTranslateSelectionMenu;
}

const FORM_LABEL_KEYS: Readonly<Record<string, TranslationKey>> = {
  plural: "dictionary.form.plural",
  singular: "dictionary.form.singular",
  past: "dictionary.form.past",
  "past tense": "dictionary.form.past",
  "past simple": "dictionary.form.past",
  "past participle": "dictionary.form.pastParticiple",
  "present participle": "dictionary.form.presentParticiple",
  gerund: "dictionary.form.presentParticiple",
  "third person singular": "dictionary.form.thirdPerson",
  "third person": "dictionary.form.thirdPerson",
  "3rd person singular": "dictionary.form.thirdPerson",
  "3rd person": "dictionary.form.thirdPerson",
  "present tense third person singular": "dictionary.form.thirdPerson",
  comparative: "dictionary.form.comparative",
  superlative: "dictionary.form.superlative",
  noun: "dictionary.form.noun",
  verb: "dictionary.form.verb",
  adjective: "dictionary.form.adjective",
  adj: "dictionary.form.adjective",
  adverb: "dictionary.form.adverb",
  adv: "dictionary.form.adverb",
};

function formatPhoneticLabel(label: string): string {
  const normalized = label.trim().toUpperCase();
  if (normalized === "US") return t("dictionary.phonetic.us");
  if (normalized === "UK") return t("dictionary.phonetic.uk");
  return label;
}

function formatFormLabel(label: string): string {
  const normalized = label
    .trim()
    .replace(/[:：]$/, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
  const key = FORM_LABEL_KEYS[normalized];
  return key ? t(key) : label.trim();
}

export function DictionaryEntryView(props: DictionaryEntryViewProps) {
  const phoneticsToShow = () => props.entry.phonetics;

  const forms = () => props.entry.forms ?? [];
  const synonyms = () => props.entry.synonyms ?? [];
  const antonyms = () => props.entry.antonyms ?? [];
  const sourceUrls = () => props.entry.sourceUrls ?? [];
  const hasRichPhonetics = () =>
    phoneticsToShow().some((p) => Boolean(p.audioUrl || p.audioLicense || p.audioSourceUrl));
  const playablePhonetics = () =>
    phoneticsToShow()
      .map((phonetic, index) => ({ phonetic, index }))
      .filter(({ phonetic }) => Boolean(phonetic.audioUrl));
  const plainPhonetics = () =>
    phoneticsToShow()
      .map((phonetic, index) => ({ phonetic, index }))
      .filter(({ phonetic }) => !phonetic.audioUrl);
  const audioCredits = () =>
    phoneticsToShow()
      .map((phonetic, index) => ({ phonetic, index }))
      .filter(({ phonetic }) => Boolean(phonetic.audioLicense || phonetic.audioSourceUrl));
  const hasAttribution = () =>
    Boolean(props.entry.licenseName || sourceUrls().length > 0 || audioCredits().length > 0);
  const isV2Structured = () =>
    Boolean(
      props.entry.etymology || hasRichPhonetics() || antonyms().length > 0 || hasAttribution(),
    );
  const contextText = () => props.contextSentence?.trim() || undefined;
  const hasContextBlock = () =>
    Boolean(props.entry.contextSenseSummary || props.entry.contextNote || contextText());

  return (
    <View testID={`${props.testIdPrefix}-entry`} class="gap-3">
      <If when={Boolean(props.entry.etymology)}>
        <View
          testID={`${props.testIdPrefix}-etymology`}
          class="flex-row flex-wrap items-baseline gap-2 rounded-lg border border-border bg-secondary/70 px-3 py-2"
        >
          <View class="rounded-md border border-border bg-background px-2 py-0.5">
            <Text class="text-xs font-semibold text-foreground">{t("dictionary.etymology")}</Text>
          </View>
          <View
            selectable
            class="min-w-0 flex-1"
            onSelectionChange={(event) =>
              props.onSelectionChange?.(event, props.entry.etymology ?? "")
            }
            selectionMenu={props.selectionMenu}
          >
            <Text class="text-xs leading-snug text-foreground">{props.entry.etymology ?? ""}</Text>
          </View>
        </View>
      </If>

      <If when={phoneticsToShow().length > 0}>
        <If
          when={hasRichPhonetics()}
          else={
            <View
              testID={`${props.testIdPrefix}-phonetics`}
              class="flex-row flex-wrap items-center gap-x-3 gap-y-1"
            >
              {phoneticsToShow().map((phonetic) => (
                <View class="flex-row items-center gap-1">
                  <If when={Boolean(phonetic.label)}>
                    <Text class="text-xs font-medium text-muted-foreground">
                      {formatPhoneticLabel(phonetic.label)}
                    </Text>
                  </If>
                  <Text class="text-xs text-foreground">{phonetic.ipa}</Text>
                </View>
              ))}
            </View>
          }
        >
          <View
            testID={`${props.testIdPrefix}-phonetics`}
            class="gap-1 rounded-lg border border-border bg-secondary/70 px-2.5 py-2"
          >
            <If when={playablePhonetics().length > 0}>
              <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
                {playablePhonetics().map(({ phonetic, index }) => {
                  const playing = Boolean(
                    phonetic.audioUrl && props.playingAudioUrl === phonetic.audioUrl,
                  );
                  const label = playing
                    ? t("dictionary.api.stopAudio")
                    : [t("dictionary.api.playAudio"), phonetic.audioLicense]
                        .filter(Boolean)
                        .join(" · ");
                  return (
                    <View class="max-w-full flex-row items-center gap-0.5">
                      <If when={Boolean(phonetic.label)}>
                        <Text class="text-xs font-medium text-muted-foreground">
                          {formatPhoneticLabel(phonetic.label)}
                        </Text>
                      </If>
                      <If when={Boolean(phonetic.ipa)}>
                        <Text class="text-xs text-foreground">{phonetic.ipa}</Text>
                      </If>
                      <SpeakerButton
                        testID={`${props.testIdPrefix}-phonetic-play-${index}`}
                        control={{
                          disabled: false,
                          tooltip: label,
                          label,
                          icon: playing ? "mdi:stop-circle-outline" : "mdi:volume-high",
                          busy: playing,
                        }}
                        onPress={() => props.onPlayAudio?.(phonetic.audioUrl!)}
                      />
                    </View>
                  );
                })}
              </View>
            </If>
            <If when={plainPhonetics().length > 0}>
              <View
                testID={`${props.testIdPrefix}-phonetics-plain`}
                class="flex-row flex-wrap items-center gap-x-1.5 gap-y-1"
              >
                {plainPhonetics().map(({ phonetic }, plainIndex) => (
                  <View class="max-w-full flex-row items-center gap-1.5">
                    <If when={plainIndex > 0}>
                      <Text class="text-xs text-muted-foreground/50">·</Text>
                    </If>
                    <View class="flex-row items-center gap-1">
                      <If when={Boolean(phonetic.label)}>
                        <Text class="text-xs font-medium text-muted-foreground">
                          {formatPhoneticLabel(phonetic.label)}
                        </Text>
                      </If>
                      <If when={Boolean(phonetic.ipa)}>
                        <Text class="text-xs text-muted-foreground">{phonetic.ipa}</Text>
                      </If>
                    </View>
                  </View>
                ))}
              </View>
            </If>
          </View>
        </If>
      </If>

      <If when={hasContextBlock()}>
        <View
          testID={`${props.testIdPrefix}-context`}
          class="gap-0.5 rounded-r-md border-l-2 border-brand bg-brand-soft/40 px-2.5 py-1.5"
        >
          <If when={Boolean(props.entry.contextSenseSummary)}>
            <Text class="text-xs font-medium text-foreground">
              {props.entry.contextSenseSummary ?? ""}
            </Text>
          </If>
          <If when={Boolean(props.entry.contextNote)}>
            <Text class="text-xs text-muted-foreground">{props.entry.contextNote ?? ""}</Text>
          </If>
          <If when={Boolean(contextText())}>
            <Text class="text-xs italic text-muted-foreground">{contextText() ?? ""}</Text>
          </If>
        </View>
      </If>

      <View class={isV2Structured() ? "gap-3" : "gap-2"}>
        {props.entry.senses.map((sense, senseIndex) => (
          <View class="gap-2">
            <If when={isV2Structured() && senseIndex > 0}>
              <View class="h-px w-full bg-border" />
            </If>
            <View class={isV2Structured() ? "gap-1.5" : "flex-row items-start gap-2"}>
              <If when={Boolean(sense.partOfSpeech)}>
                <View
                  class={
                    isV2Structured()
                      ? "self-start rounded-md bg-secondary px-2 py-0.5"
                      : "mt-0.5 shrink-0 rounded bg-surface-control px-1.5 py-0.5"
                  }
                >
                  <Text
                    class={
                      isV2Structured()
                        ? "text-xs font-medium text-secondary-foreground"
                        : "text-xs font-medium text-muted-foreground"
                    }
                  >
                    {sense.partOfSpeech}
                  </Text>
                </View>
              </If>
              <View
                selectable
                class={isV2Structured() ? "min-w-0" : "min-w-0 flex-1"}
                onSelectionChange={(event) =>
                  props.onSelectionChange?.(event, sense.glosses.join("; "))
                }
                selectionMenu={props.selectionMenu}
              >
                <Text class="text-sm leading-snug text-foreground">{sense.glosses.join("; ")}</Text>
              </View>
            </View>

            <If when={Boolean(sense.example)}>
              <View
                class={
                  isV2Structured()
                    ? "flex-row items-start gap-2 rounded-lg bg-secondary/70 px-3 py-1.5"
                    : "gap-0.5 pl-2"
                }
              >
                <If when={isV2Structured()}>
                  <Icon
                    name="mdi:format-quote-close"
                    tone="muted-foreground"
                    class="mt-0.5 size-3 shrink-0"
                  />
                </If>
                <View class="min-w-0 flex-1 gap-0.5">
                  <View
                    selectable
                    onSelectionChange={(event) =>
                      props.onSelectionChange?.(event, sense.example ?? "")
                    }
                    selectionMenu={props.selectionMenu}
                  >
                    <Text class="text-xs text-muted-foreground">{sense.example ?? ""}</Text>
                  </View>
                  <If when={Boolean(sense.exampleTranslation)}>
                    <View
                      selectable
                      onSelectionChange={(event) =>
                        props.onSelectionChange?.(event, sense.exampleTranslation ?? "")
                      }
                      selectionMenu={props.selectionMenu}
                    >
                      <Text class="text-xs text-muted-foreground/80">
                        {sense.exampleTranslation ?? ""}
                      </Text>
                    </View>
                  </If>
                </View>
              </View>
            </If>
          </View>
        ))}
      </View>

      <If when={(props.entry.notes?.length ?? 0) > 0}>
        <Text testID={`${props.testIdPrefix}-notes`} class="text-xs text-muted-foreground">
          {(props.entry.notes ?? []).join(" · ")}
        </Text>
      </If>

      <If when={forms().length > 0}>
        <View testID={`${props.testIdPrefix}-forms`} class="gap-1">
          <Text class="text-xs font-medium text-muted-foreground">{t("dictionary.forms")}</Text>
          <View class="gap-1">
            {forms().map((form) => (
              <View class="flex-row items-baseline gap-3">
                <Text class="min-w-20 shrink-0 text-xs text-muted-foreground">
                  {formatFormLabel(form.label)}
                </Text>
                <View
                  selectable
                  class="min-w-0 flex-1"
                  onSelectionChange={(event) => props.onSelectionChange?.(event, form.value)}
                  selectionMenu={props.selectionMenu}
                >
                  <Text class="text-xs text-foreground">{form.value}</Text>
                </View>
              </View>
            ))}
          </View>
        </View>
      </If>

      <If when={Boolean(props.entry.fullEntry && props.onOpenFullEntry)}>
        <View>
          <Button
            testID={`${props.testIdPrefix}-open-full-entry`}
            ref={(node) => props.fullEntryOpenerRef?.(node)}
            variant="secondary"
            size="xs"
            label={t("dictionary.openFullEntry")}
            onPress={() => props.onOpenFullEntry?.()}
          />
        </View>
      </If>

      <If when={synonyms().length > 0 || antonyms().length > 0}>
        <View class="gap-2">
          <If when={isV2Structured()}>
            <View class="h-px w-full bg-border" />
          </If>
          <If when={synonyms().length > 0}>
            <View class="flex-row items-start gap-2">
              <Text class="min-w-14 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground">
                {t("dictionary.synonyms")}
              </Text>
              <View class="min-w-0 flex-1 flex-row flex-wrap gap-1.5">
                {synonyms().map((synonym) =>
                  props.onLookupSynonym ? (
                    <Button
                      testID={`${props.testIdPrefix}-synonym-${synonym}`}
                      variant="secondary"
                      size="xs"
                      label={synonym}
                      onPress={() => props.onLookupSynonym?.(synonym)}
                    />
                  ) : (
                    <View class="rounded-md bg-surface-control px-2 py-0.5">
                      <Text class="text-xs text-foreground">{synonym}</Text>
                    </View>
                  ),
                )}
              </View>
            </View>
          </If>
          <If when={antonyms().length > 0}>
            <View testID={`${props.testIdPrefix}-antonyms`} class="flex-row items-start gap-2">
              <Text class="min-w-14 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground">
                {t("dictionary.api.relation.antonyms")}
              </Text>
              <View class="min-w-0 flex-1 flex-row flex-wrap gap-1.5">
                {antonyms().map((antonym) =>
                  props.onLookupSynonym ? (
                    <Button
                      testID={`${props.testIdPrefix}-antonym-${antonym}`}
                      variant="secondary"
                      size="xs"
                      label={antonym}
                      onPress={() => props.onLookupSynonym?.(antonym)}
                    />
                  ) : (
                    <View class="rounded-md bg-surface-control px-2 py-0.5">
                      <Text class="text-xs text-foreground">{antonym}</Text>
                    </View>
                  ),
                )}
              </View>
            </View>
          </If>
        </View>
      </If>

      <If when={hasAttribution()}>
        <View class="gap-2.5">
          <View class="h-px w-full bg-border" />
          <View testID={`${props.testIdPrefix}-attribution`} class="gap-1.5">
            <If when={audioCredits().length > 0}>
              <View class="flex-row items-baseline gap-2">
                <Text class="w-10 shrink-0 text-xs font-medium text-muted-foreground">
                  {t("dictionary.api.audio")}
                </Text>
                <View class="min-w-0 flex-1 gap-1">
                  {audioCredits().map(({ phonetic, index }) => {
                    const sourceUrl = phonetic.audioSourceUrl;
                    const textParts = [phonetic.ipa, phonetic.audioLicense].filter(Boolean);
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
                        <If when={Boolean(sourceUrl)}>
                          <If when={textParts.length > 0}>
                            <Text class="text-xs text-muted-foreground/50">·</Text>
                          </If>
                          <If
                            when={Boolean(props.onOpenUrl)}
                            else={
                              <Text
                                testID={`${props.testIdPrefix}-audio-source-${index}`}
                                class="min-w-0 text-xs text-muted-foreground"
                              >
                                {formatAudioSourceLabel(sourceUrl!)}
                              </Text>
                            }
                          >
                            <View
                              role="link"
                              focusable
                              testID={`${props.testIdPrefix}-audio-source-${index}`}
                              accessibilityLabel={sourceUrl!}
                              tooltip={buildTooltip(sourceUrl!, "top")}
                              onPress={() => props.onOpenUrl?.(sourceUrl!)}
                              class={`min-w-0 max-w-full shrink flex-row items-center gap-0.5 rounded hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
                            >
                              <Text class="min-w-0 shrink text-xs text-muted-foreground underline">
                                {formatAudioSourceLabel(sourceUrl!)}
                              </Text>
                              <Icon
                                name="mdi:open-in-new"
                                tone="muted-foreground"
                                class="size-2.5 shrink-0"
                              />
                            </View>
                          </If>
                        </If>
                      </View>
                    );
                  })}
                </View>
              </View>
            </If>
            <If when={Boolean(props.entry.licenseName || sourceUrls().length > 0)}>
              <View class="flex-row items-baseline gap-2">
                <If when={audioCredits().length > 0}>
                  <Text class="w-10 shrink-0 text-xs font-medium text-muted-foreground">
                    {t("dictionary.api.entry")}
                  </Text>
                </If>
                <View class="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-1.5 gap-y-1">
                  <If when={Boolean(props.entry.licenseName)}>
                    <Text class="text-xs text-muted-foreground">
                      {props.entry.licenseName ?? ""}
                    </Text>
                  </If>
                  {sourceUrls().map((url, index) => (
                    <View class="min-w-0 max-w-full shrink flex-row items-center gap-1.5">
                      <If when={Boolean(props.entry.licenseName) || index > 0}>
                        <Text class="text-xs text-muted-foreground/50">·</Text>
                      </If>
                      <If
                        when={Boolean(props.onOpenUrl)}
                        else={
                          <Text
                            testID={`${props.testIdPrefix}-source-${index}`}
                            class="min-w-0 text-xs text-muted-foreground"
                          >
                            {formatSourceLinkLabel(url)}
                          </Text>
                        }
                      >
                        <View
                          role="link"
                          focusable
                          testID={`${props.testIdPrefix}-source-${index}`}
                          accessibilityLabel={url}
                          tooltip={buildTooltip(url, "top")}
                          onPress={() => props.onOpenUrl?.(url)}
                          class={`min-w-0 max-w-full shrink flex-row items-center gap-0.5 rounded hover:opacity-80 focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
                        >
                          <Text class="min-w-0 shrink text-xs text-muted-foreground underline">
                            {formatSourceLinkLabel(url)}
                          </Text>
                          <Icon
                            name="mdi:open-in-new"
                            tone="muted-foreground"
                            class="size-2.5 shrink-0"
                          />
                        </View>
                      </If>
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
