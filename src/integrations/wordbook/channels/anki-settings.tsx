import { cleanup, effect, signal, Text, untracked, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { Button } from "../../../components/ui/button";
import { CredentialInput } from "../../../components/ui/credential-input";
import { Select } from "../../../components/ui/select";
import type { ChannelActionControl, ChannelSettingsProps } from "../../../framework/integrations";
import { createAnkiClient, type AnkiReadFailure } from "../../../features/wordbook/anki-client";
import { isCompleteAnkiConfig } from "../../../features/wordbook/settings";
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

/**
 * The Anki editor: it keeps its explicit connection check, the profile, deck,
 * note type and field mapping, and the optional API key. The host owns the
 * draft and its Save, so opening Settings never contacts Anki.
 */
export function AnkiSettings(props: ChannelSettingsProps<AnkiDestinationConfig>) {
  const config = () => props.binding.config;
  const status = signal<"idle" | "checking" | "ready" | "failed">("idle");
  const message = signal<string | null>(null);
  const session = signal<string | null>(null);
  const decks = signal<{ id: string; name: string }[]>([]);
  const noteTypes = signal<{ id: string; name: string }[]>([]);
  const fields = signal<string[]>([]);
  let generation = 0;

  async function apiKeyForCheck(): Promise<string> {
    const draft = props.credentialDraft.apiKey?.trim() ?? "";
    if (draft.length > 0) return draft;
    const saved = await props.host.readSavedCredential();
    return saved?.apiKey?.trim() ?? "";
  }

  async function checkConnection() {
    const ticket = ++generation;
    status.set("checking");
    message.set(t("settings.wordbook.checking"));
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
      message.set(t(FAILURE_KEYS[found.failure]));
      return;
    }
    session.set(found.session);
    decks.set(found.decks);
    noteTypes.set(found.noteTypes);
    status.set("ready");
    message.set(null);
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
      message.set(t(FAILURE_KEYS[detail.failure]));
      return;
    }
    const usable =
      detail.kind === "normal" &&
      !detail.hasDeckOverride &&
      detail.templateCount >= 1 &&
      detail.fields.length >= 2;
    if (!usable) {
      message.set(t("settings.wordbook.incompatible"));
      return;
    }
    fields.set(detail.fields);
    const keepsMapping =
      keepFields &&
      detail.fields[0] === config().sourceField &&
      detail.fields.includes(config().translationField) &&
      config().translationField.length > 0;
    if (!keepsMapping) {
      props.onChange({ sourceField: detail.fields[0] ?? "", translationField: "" });
    }
    message.set(null);
  }

  async function selectNoteType(id: string) {
    const name = noteTypes().find((noteType) => noteType.id === id)?.name ?? "";
    fields.set([]);
    props.onChange({ noteTypeId: id, noteTypeName: name, sourceField: "", translationField: "" });
    await loadNoteType(id, false);
  }

  effect(() => {
    const control: ChannelActionControl = {
      testID: "settings-wordbook-check",
      label: () =>
        status() === "checking"
          ? t("settings.wordbook.checking")
          : t("settings.wordbook.testConnection"),
      disabled: () => status() === "checking" || props.disabled,
      press: () => {
        void checkConnection();
      },
    };
    untracked(() => props.host.onActionControlChange?.(control));
  });
  cleanup(() => props.host.onActionControlChange?.(null));

  return (
    <>
      <Text class="text-sm text-muted-foreground">{t("settings.wordbook.prerequisite")}</Text>
      <View class="gap-2">
        <Text class="text-sm font-medium text-card-foreground">{t("settings.wordbook.key")}</Text>
        <CredentialInput
          testID="settings-wordbook-key"
          toggleTestID="settings-wordbook-key-toggle"
          value={props.credentialDraft.apiKey ?? ""}
          placeholder={t("settings.wordbook.keyPlaceholder")}
          hasSavedValue={props.savedCredential}
          revealKey={props.binding.credentialRef ?? ""}
          readSavedValue={async () => (await props.host.readSavedCredential())?.apiKey ?? null}
          disabled={props.disabled}
          accessibilityLabel={t("settings.wordbook.key")}
          onChange={(value) => props.onCredentialChange("apiKey", value)}
        />
        <Text class="text-sm text-muted-foreground">{t("settings.wordbook.keyHelp")}</Text>
        <If when={props.savedCredential}>
          <Button
            testID="settings-wordbook-remove-key"
            variant="ghost"
            label={t("settings.wordbook.removeKey")}
            disabled={props.disabled}
            onPress={() => props.onClearCredential()}
          />
        </If>
      </View>
      <If when={message() !== null}>
        <Text
          role={status() === "failed" ? "alert" : undefined}
          testID="settings-wordbook-status"
          class={
            status() === "failed" ? "text-sm text-destructive-ink" : "text-sm text-muted-foreground"
          }
        >
          {message()}
        </Text>
      </If>
      <If when={config().profile.length > 0}>
        <View class="gap-1">
          <Text class="text-sm font-medium text-card-foreground">
            {t("settings.wordbook.profile")}
          </Text>
          <Text testID="settings-wordbook-profile" class="text-sm text-foreground">
            {config().profile}
          </Text>
        </View>
      </If>
      <If when={status() === "ready"}>
        <View class="gap-2">
          <Text class="text-sm font-medium text-card-foreground">
            {t("settings.wordbook.deck")}
          </Text>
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
        </View>
        <View class="gap-2">
          <Text class="text-sm font-medium text-card-foreground">
            {t("settings.wordbook.noteType")}
          </Text>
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
        </View>
      </If>
      <If when={fields().length >= 2}>
        <View class="gap-1">
          <Text class="text-sm font-medium text-card-foreground">
            {t("settings.wordbook.sourceField")}
          </Text>
          <Text testID="settings-wordbook-source" class="text-sm text-foreground">
            {fields()[0]}
          </Text>
        </View>
        <View class="gap-2">
          <Text class="text-sm font-medium text-card-foreground">
            {t("settings.wordbook.translationField")}
          </Text>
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
        </View>
      </If>
      <If when={isCompleteAnkiConfig(props.savedBinding.config)}>
        <View testID="settings-wordbook-saved" class="gap-1">
          <Text class="text-sm text-foreground">{props.savedBinding.config.deckName}</Text>
          <Text class="text-sm text-foreground">{props.savedBinding.config.noteTypeName}</Text>
          <Text class="text-sm text-foreground">{props.savedBinding.config.sourceField}</Text>
          <Text class="text-sm text-foreground">{props.savedBinding.config.translationField}</Text>
        </View>
      </If>
    </>
  );
}
