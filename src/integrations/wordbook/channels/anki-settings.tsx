import { signal, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { Button } from "../../../components/ui/button";
import { CredentialInput } from "../../../components/ui/credential-input";
import { Icon } from "../../../components/ui/icon";
import { InlineNotice } from "../../../components/ui/inline-notice";
import { Select } from "../../../components/ui/select";
import { buildTooltip } from "../../../components/ui/tooltip";
import type { ChannelSettingsProps } from "../../../framework/integrations";
import { createAnkiClient, type AnkiReadFailure } from "../../../features/wordbook/anki-client";
import { isCompleteAnkiConfig } from "../../../features/wordbook/settings";
import { FormField } from "../../../modules/ai/ui/form-field";
import type { AnkiDestinationConfig } from "../types";

const FAILURE_KEYS: Record<AnkiReadFailure, TranslationKey> = {
  unreachable: "settings.wordbook.failure.unreachable",
  unauthorized: "settings.wordbook.failure.unauthorized",
  forbidden: "settings.wordbook.failure.forbidden",
  unavailable: "settings.wordbook.failure.unavailable",
  noCollection: "settings.wordbook.failure.noCollection",
  staleSession: "settings.wordbook.failure.staleSession",
  malformed: "settings.wordbook.failure.malformed",
  timeout: "settings.wordbook.failure.timeout",
};

function items(values: readonly { id: string; name: string }[]) {
  return values.map((value) => ({ value: value.id, title: value.name }));
}

/** One labeled value of the read-only saved target. */
function SummaryValue(props: { label: string; value: string }) {
  return (
    <View class="min-w-0 gap-0.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text class="truncate text-sm font-medium text-foreground">{props.value}</Text>
    </View>
  );
}

/**
 * The Anki editor: it keeps its explicit connection check, the profile, deck,
 * note type and field mapping, and the optional API key. The host owns the
 * draft and its Save, so opening Settings never contacts Anki.
 */
export function AnkiSettings(props: ChannelSettingsProps<AnkiDestinationConfig>) {
  const config = () => props.binding.config;
  const status = signal<"idle" | "checking" | "ready" | "failed">("idle");
  const connectionError = signal<string | null>(null);
  const noteTypeError = signal<string | null>(null);
  const session = signal<string | null>(null);
  const decks = signal<{ id: string; name: string }[]>([]);
  const noteTypes = signal<{ id: string; name: string }[]>([]);
  const fields = signal<string[]>([]);
  let generation = 0;

  const connected = () => status() === "ready";
  const controlsDisabled = () => props.disabled || status() === "checking";

  async function apiKeyForCheck(): Promise<string> {
    const draft = props.credentialDraft.apiKey?.trim() ?? "";
    if (draft.length > 0) return draft;
    const saved = await props.host.readSavedCredential();
    return saved?.apiKey?.trim() ?? "";
  }

  async function checkConnection() {
    const ticket = ++generation;
    status.set("checking");
    connectionError.set(null);
    noteTypeError.set(null);
    session.set(null);
    decks.set([]);
    noteTypes.set([]);
    fields.set([]);
    const apiKey = await apiKeyForCheck();
    if (ticket !== generation) return;
    const found = await createAnkiClient(apiKey.length > 0 ? { apiKey } : {}).discover();
    if (ticket !== generation) return;
    if (!found.ok) {
      status.set("failed");
      connectionError.set(t(FAILURE_KEYS[found.failure]));
      return;
    }
    session.set(found.session);
    decks.set(found.decks);
    noteTypes.set(found.noteTypes);
    status.set("ready");
    // Drop selections Anki no longer offers; keep the rest so a check does not erase them.
    const keepDeck = found.decks.some((deck) => deck.id === config().deckId);
    const keepNoteType = found.noteTypes.some((noteType) => noteType.id === config().noteTypeId);
    props.onChange({
      profile: found.profile,
      ...(keepDeck ? {} : { deckId: "", deckName: "" }),
      ...(keepNoteType
        ? {}
        : { noteTypeId: "", noteTypeName: "", sourceField: "", translationField: "" }),
    });
    // Show the saved mapping again without another user action; this is still the
    // explicit connection check the user pressed.
    if (keepNoteType) await loadNoteType(config().noteTypeId, true);
  }

  async function loadNoteType(id: string, keepFields: boolean) {
    const ticket = generation;
    const currentSession = session();
    if (!currentSession) return;
    const apiKey = await apiKeyForCheck();
    if (ticket !== generation || config().noteTypeId !== id) return;
    const detail = await createAnkiClient(apiKey.length > 0 ? { apiKey } : {}).getNoteType(
      currentSession,
      id,
    );
    if (ticket !== generation || config().noteTypeId !== id) return;
    if (!detail.ok) {
      connectionError.set(t(FAILURE_KEYS[detail.failure]));
      return;
    }
    const usable =
      detail.kind === "normal" &&
      !detail.hasDeckOverride &&
      detail.templateCount >= 1 &&
      detail.fields.length >= 2;
    if (!usable) {
      fields.set([]);
      noteTypeError.set(t("settings.wordbook.incompatible"));
      return;
    }
    fields.set(detail.fields);
    noteTypeError.set(null);
    connectionError.set(null);
    const keepsMapping =
      keepFields &&
      detail.fields[0] === config().sourceField &&
      detail.fields.includes(config().translationField) &&
      config().translationField.length > 0;
    if (!keepsMapping) {
      props.onChange({ sourceField: detail.fields[0] ?? "", translationField: "" });
    }
  }

  async function selectNoteType(id: string) {
    const name = noteTypes().find((noteType) => noteType.id === id)?.name ?? "";
    fields.set([]);
    noteTypeError.set(null);
    connectionError.set(null);
    props.onChange({ noteTypeId: id, noteTypeName: name, sourceField: "", translationField: "" });
    await loadNoteType(id, false);
  }

  const checkLabel = () =>
    status() === "checking"
      ? t("settings.wordbook.checking")
      : connected()
        ? t("settings.wordbook.retest")
        : t("settings.wordbook.testConnection");

  const sourceFieldTip = () => t("settings.wordbook.sourceFieldTip");

  return (
    <>
      <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Text class="text-sm font-semibold text-card-foreground">
            {t("settings.wordbook.connection")}
          </Text>
          <If
            when={connected()}
            else={
              <Text class="text-xs text-muted-foreground">
                {t("settings.wordbook.prerequisite")}
              </Text>
            }
          >
            <View
              testID="settings-wordbook-connection-status"
              class="flex-row items-center gap-1.5"
            >
              <View class="size-1.5 shrink-0 rounded-full bg-success" />
              <Text class="text-xs font-medium text-success-ink">
                {t("settings.wordbook.connected")}
              </Text>
            </View>
          </If>
        </View>
        <FormField
          label={t("settings.wordbook.key")}
          hint={t("settings.wordbook.keyHelp")}
          labelAction={
            <If when={props.savedCredential}>
              <If
                when={props.credentialClearing === true}
                else={
                  <Button
                    testID="settings-wordbook-remove-key"
                    variant="destructive-ghost"
                    size="xs"
                    label={t("settings.wordbook.removeKey")}
                    disabled={controlsDisabled()}
                    onPress={() => props.onClearCredential()}
                  />
                }
              >
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-xs text-muted-foreground">
                    {t("settings.wordbook.pendingRemoveKey")}
                  </Text>
                  <Button
                    testID="settings-wordbook-undo-remove-key"
                    variant="ghost"
                    size="xs"
                    label={t("settings.wordbook.undo")}
                    disabled={controlsDisabled()}
                    onPress={() => props.onCancelClearCredential?.()}
                  />
                </View>
              </If>
            </If>
          }
        >
          <View class={props.compact ? "flex-col gap-2" : "flex-row items-center gap-2"}>
            <CredentialInput
              testID="settings-wordbook-key"
              toggleTestID="settings-wordbook-key-toggle"
              class={props.compact ? undefined : "flex-1"}
              value={props.credentialDraft.apiKey ?? ""}
              placeholder={t("settings.wordbook.keyPlaceholder")}
              hasSavedValue={props.savedCredential && props.credentialClearing !== true}
              revealKey={props.binding.credentialRef ?? ""}
              readSavedValue={async () => (await props.host.readSavedCredential())?.apiKey ?? null}
              disabled={controlsDisabled()}
              accessibilityLabel={t("settings.wordbook.key")}
              onChange={(value) => props.onCredentialChange("apiKey", value)}
            />
            <Button
              testID="settings-wordbook-check"
              variant="outline"
              size="md"
              accessibilityLabel={checkLabel()}
              disabled={controlsDisabled()}
              onPress={() => void checkConnection()}
            >
              <If when={connected()}>
                <Icon name="mdi:refresh" tone="foreground" class="size-4 shrink-0" />
              </If>
              <Text class="text-sm font-medium text-foreground">{checkLabel()}</Text>
            </Button>
          </View>
        </FormField>
        <If when={connectionError() !== null}>
          <InlineNotice
            testID="settings-wordbook-status"
            tone="destructive"
            message={connectionError() ?? ""}
            onDismiss={() => connectionError.set(null)}
          />
        </If>
      </View>

      <View class="h-px bg-border" />

      <View class="gap-3">
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Text class="text-sm font-semibold text-card-foreground">
            {t("settings.wordbook.destination")}
          </Text>
          <If when={config().profile.length > 0}>
            <Text testID="settings-wordbook-profile" class="text-xs text-muted-foreground">
              {config().profile}
            </Text>
          </If>
        </View>

        <If when={connected()}>
          <View class={props.compact ? "grid grid-cols-1 gap-4" : "grid grid-cols-2 gap-4"}>
            <FormField label={t("settings.wordbook.deck")}>
              <Select
                testID="settings-wordbook-deck"
                items={items(decks())}
                value={config().deckId.length > 0 ? config().deckId : null}
                placeholder={t("settings.wordbook.choose")}
                accessibilityLabel={t("settings.wordbook.deck")}
                onChange={(value) => {
                  if (value === null) return;
                  const deck = decks().find((item) => item.id === value);
                  props.onChange({ deckId: value, deckName: deck?.name ?? "" });
                }}
              />
            </FormField>
            <FormField label={t("settings.wordbook.noteType")} error={noteTypeError()}>
              <Select
                testID="settings-wordbook-note-type"
                items={items(noteTypes())}
                value={config().noteTypeId.length > 0 ? config().noteTypeId : null}
                placeholder={t("settings.wordbook.choose")}
                accessibilityLabel={t("settings.wordbook.noteType")}
                onChange={(value) => {
                  if (value !== null) void selectNoteType(value);
                }}
              />
            </FormField>
            <If when={fields().length >= 2}>
              <>
                <FormField
                  label={t("settings.wordbook.sourceField")}
                  tooltip={sourceFieldTip()}
                  labelAction={
                    <Text
                      class="text-xs text-muted-foreground"
                      accessibilityDescription={sourceFieldTip()}
                      tooltip={buildTooltip(sourceFieldTip(), "top", { align: "end" })}
                    >
                      {t("settings.wordbook.sourceFieldMeta")}
                    </Text>
                  }
                >
                  <View
                    class="h-9 flex-row items-center justify-between gap-2 rounded border border-border bg-surface-subtle px-3"
                    tooltip={buildTooltip(sourceFieldTip(), "top", { align: "start" })}
                  >
                    <Text
                      testID="settings-wordbook-source"
                      class="min-w-0 flex-1 truncate text-sm text-foreground"
                    >
                      {fields()[0]}
                    </Text>
                    <Icon
                      name="mdi:lock-outline"
                      tone="muted-foreground"
                      class="size-3.5 shrink-0"
                    />
                  </View>
                </FormField>
                <FormField label={t("settings.wordbook.translationField")}>
                  <Select
                    testID="settings-wordbook-translation"
                    items={fields()
                      .slice(1)
                      .map((name) => ({ value: name, title: name }))}
                    value={config().translationField.length > 0 ? config().translationField : null}
                    placeholder={t("settings.wordbook.choose")}
                    accessibilityLabel={t("settings.wordbook.translationField")}
                    onChange={(value) => {
                      if (value !== null) props.onChange({ translationField: value });
                    }}
                  />
                </FormField>
              </>
            </If>
          </View>
        </If>

        <If when={!connected() && isCompleteAnkiConfig(props.savedBinding.config)}>
          <View class="gap-2">
            <View
              testID="settings-wordbook-saved"
              class={`grid gap-x-6 gap-y-3 rounded-lg border border-border bg-surface-subtle p-4 ${props.compact ? "grid-cols-1" : "grid-cols-2"}`}
            >
              <SummaryValue
                label={t("settings.wordbook.deck")}
                value={props.savedBinding.config.deckName}
              />
              <SummaryValue
                label={t("settings.wordbook.noteType")}
                value={props.savedBinding.config.noteTypeName}
              />
              <SummaryValue
                label={t("settings.wordbook.sourceField")}
                value={props.savedBinding.config.sourceField}
              />
              <SummaryValue
                label={t("settings.wordbook.translationField")}
                value={props.savedBinding.config.translationField}
              />
            </View>
            <Text class="text-xs text-muted-foreground">{t("settings.wordbook.idleHint")}</Text>
          </View>
        </If>

        <If when={!connected() && !isCompleteAnkiConfig(props.savedBinding.config)}>
          <View class="items-center justify-center rounded-lg border border-dashed border-input bg-surface-subtle px-4 py-5">
            <Text class="text-center text-sm text-muted-foreground">
              {t("settings.wordbook.emptyTargetText")}
            </Text>
          </View>
        </If>
      </View>
    </>
  );
}
