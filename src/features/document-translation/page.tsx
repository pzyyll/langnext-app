import { effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { Select } from "../../components/ui/select";
import { motion } from "../../components/motion";
import { AUTO_LANGUAGE, getLanguageLabel, type LanguageId } from "../../framework/languages";
import {
  DEEPL_SOURCE_LANGUAGE_IDS,
  DEEPL_TARGET_LANGUAGE_IDS,
} from "../../modules/deepl/languages";
import { fileUriToPath } from "../../platform/file-uri";
import { openFolder } from "../../platform/folders";
import { eligibleDocumentTranslationPresets, presetsStore } from "../presets/store";
import type {
  createPlatformDocumentFiles,
  DocumentFileFailure,
} from "../../platform/document-files";
import type { createDocumentSession, DocumentSessionFailure, DocumentSessionView } from "./session";

type Session = ReturnType<typeof createDocumentSession>;
type Files = ReturnType<typeof createPlatformDocumentFiles>;
type ChosenFile = Parameters<Session["select"]>[0];

interface DocumentTranslationPageProps {
  view: DocumentSessionView;
  session: Session;
  files: Files;
  onOpenPresets: () => void;
}

const SOURCE_IDS = new Set<string>(DEEPL_SOURCE_LANGUAGE_IDS);
const TARGET_IDS = new Set<string>(DEEPL_TARGET_LANGUAGE_IDS);

function phaseLabel(phase: DocumentSessionView["phase"]): string | null {
  if (
    phase === "uploading" ||
    phase === "processing" ||
    phase === "ready" ||
    phase === "saving" ||
    phase === "saved" ||
    phase === "failed"
  ) {
    return t(`documentTranslation.phases.${phase}`);
  }
  return null;
}

function fileFailureLabel(reason: DocumentFileFailure): string | null {
  switch (reason) {
    case "cancelled":
      return null;
    case "empty":
      return t("documentTranslation.files.empty");
    case "tooLarge":
      return t("documentTranslation.files.tooLarge");
    case "unsupported":
      return t("documentTranslation.files.unsupported");
    case "multiple":
      return t("documentTranslation.files.multiple");
    case "directory":
      return t("documentTranslation.files.directory");
    case "link":
      return t("documentTranslation.files.link");
    case "failed":
    case "exists":
      return t("documentTranslation.files.failed");
  }
}

function failureLabel(failure: DocumentSessionFailure | null): string | null {
  if (!failure || failure === "no-preset") return null;
  return t(`documentTranslation.failures.${failure}`);
}

/** Document translation. The session and its job live with the window, not this page. */
export function DocumentTranslationPage(props: DocumentTranslationPageProps) {
  const size = signal<number | null>(null);
  const fileError = signal<string | null>(null);
  const dragging = signal(false);
  let choosing = false;

  const presets = () => eligibleDocumentTranslationPresets(presetsStore.records());
  const locked = () =>
    props.view.phase === "uploading" ||
    props.view.phase === "processing" ||
    props.view.phase === "saving" ||
    props.view.phase === "ready" ||
    props.view.phase === "saved";
  const canStart = () => {
    if (props.view.fileName === null || props.view.presetId === null) return false;
    if (props.view.targetLanguage === null) return false;
    if (props.view.phase === "selected") return true;
    return (
      props.view.phase === "failed" &&
      (props.view.failure === "upload-unknown" ||
        props.view.failure === "changed" ||
        props.view.failure === "same-language" ||
        props.view.failure === "unsupported-language" ||
        props.view.failure === "missing-key" ||
        props.view.failure === "storage" ||
        props.view.failure === "provider")
    );
  };
  const needsAccount = () =>
    presets().length === 0 &&
    (props.view.phase === "no-preset" ||
      props.view.phase === "empty" ||
      props.view.phase === "selected");
  const hasDeepLAccount = () =>
    presetsStore
      .records()
      .some(
        (preset) =>
          preset.enabled &&
          preset.engine.kind === "deepl" &&
          preset.engine.credentialRef.trim().length > 0,
      );

  effect(() => {
    if (presetsStore.status().kind !== "ready") return;
    props.session.refresh();
  });

  const remember = (file: ChosenFile) => {
    fileError.set(null);
    size.set(file.bytes.byteLength);
    props.session.select(file);
  };

  const openFile = async () => {
    if (choosing || locked()) return;
    choosing = true;
    try {
      const result = await props.files.open();
      if (result.ok) remember(result);
      else {
        const message = fileFailureLabel(result.reason);
        if (message) fileError.set(message);
      }
    } finally {
      choosing = false;
    }
  };

  const acceptDrop = async (uris: readonly string[]) => {
    if (locked()) return;
    const result = await props.files.acceptDrop({ uris, links: [], files: [] });
    if (!result.ok) {
      const message = fileFailureLabel(result.reason);
      if (message) fileError.set(message);
      return;
    }
    const sourcePath = uris.length === 1 ? fileUriToPath(uris[0] ?? "") : null;
    remember({ ...result, sourcePath });
  };

  const openSaved = async () => {
    const path = props.view.savedPath;
    if (!path) return;
    const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const folder = slash > 0 ? path.slice(0, slash) : path;
    await openFolder(folder);
  };

  return (
    <View class="gap-8">
      <Text role="header" class="text-lg font-semibold text-foreground">
        {t("documentTranslation.title")}
      </Text>
      <If
        when={needsAccount()}
        else={
          <View class="gap-6">
            <View class="flex-row flex-wrap items-end gap-3">
              <Select
                testID="document-preset"
                accessibilityLabel={t("documentTranslation.account")}
                placeholder={t("documentTranslation.account")}
                items={presets().map((preset) => ({ value: preset.id, title: preset.name }))}
                value={props.view.presetId}
                disabled={locked()}
                class="w-52"
                onChange={(value) => {
                  if (value) props.session.setPreset(value);
                }}
              />
              <Select
                testID="document-source"
                accessibilityLabel={t("documentTranslation.source")}
                items={[
                  { value: AUTO_LANGUAGE, title: getLanguageLabel(AUTO_LANGUAGE) },
                  ...DEEPL_SOURCE_LANGUAGE_IDS.map((id) => ({
                    value: id,
                    title: getLanguageLabel(id),
                  })),
                ]}
                value={props.view.sourceLanguage}
                disabled={locked()}
                class="w-44"
                onChange={(value) => {
                  if (!value) return;
                  if (value === AUTO_LANGUAGE || SOURCE_IDS.has(value)) {
                    props.session.setSource(value as LanguageId | typeof AUTO_LANGUAGE);
                  }
                }}
              />
              <Select
                testID="document-target"
                accessibilityLabel={t("documentTranslation.target")}
                placeholder={t("documentTranslation.target")}
                items={DEEPL_TARGET_LANGUAGE_IDS.map((id) => ({
                  value: id,
                  title: getLanguageLabel(id),
                }))}
                value={props.view.targetLanguage}
                disabled={locked()}
                class="w-44"
                onChange={(value) => {
                  if (value && TARGET_IDS.has(value)) props.session.setTarget(value as LanguageId);
                }}
              />
            </View>
            <View
              testID="document-drop"
              accessibilityLabel={t("documentTranslation.empty")}
              onFileDragEnter={() => {
                if (!locked()) dragging.set(true);
              }}
              onFileDragLeave={() => dragging.set(false)}
              onFileDrop={(event) => {
                dragging.set(false);
                if (event.uris.length > 0) void acceptDrop(event.uris);
              }}
              class={`gap-4 rounded-xl border p-6 ${
                dragging() ? "border-brand bg-brand-soft/40" : "border-border bg-surface-subtle"
              } ${motion.navigationFeedback}`}
            >
              <View class="flex-row items-center gap-3">
                <View class="size-9 items-center justify-center rounded-lg bg-brand-soft">
                  <Icon name="mdi:file-outline" tone="brand" class="size-5" />
                </View>
                <View class="min-w-0 flex-1 gap-0.5">
                  <If
                    when={props.view.fileName !== null}
                    else={
                      <Text class="text-sm text-foreground">{t("documentTranslation.empty")}</Text>
                    }
                  >
                    <Text testID="document-file-name" class="text-sm font-medium text-foreground">
                      {props.view.fileName}
                    </Text>
                  </If>
                  <If when={props.view.fileName !== null && size() !== null}>
                    <Text class="text-xs text-muted-foreground">
                      {`${size()} ${t("documentTranslation.bytes")}`}
                    </Text>
                  </If>
                </View>
                <Button
                  testID="document-open"
                  variant="secondary"
                  size="sm"
                  label={t("documentTranslation.open")}
                  accessibilityLabel={t("documentTranslation.open")}
                  disabled={locked()}
                  onPress={() => void openFile()}
                />
              </View>
              <Text class="text-xs text-muted-foreground">
                {t("documentTranslation.characterLimit")}
              </Text>
            </View>
            <If when={fileError() !== null}>
              <Text class="text-sm text-destructive">{fileError()}</Text>
            </If>
            <If when={failureLabel(props.view.failure) !== null}>
              <Text testID="document-failure" class="text-sm text-destructive">
                {failureLabel(props.view.failure)}
              </Text>
            </If>
            <If when={phaseLabel(props.view.phase) !== null}>
              <Text testID="document-phase" class="text-sm text-muted-foreground">
                {phaseLabel(props.view.phase)}
              </Text>
            </If>
            <View class="flex-row flex-wrap gap-3">
              <Button
                testID="document-start"
                variant="primary"
                size="sm"
                label={t("documentTranslation.start")}
                accessibilityLabel={t("documentTranslation.start")}
                disabled={!canStart()}
                onPress={() => void props.session.start()}
              />
              <If when={props.view.retry !== null}>
                <Button
                  testID="document-check"
                  variant="secondary"
                  size="sm"
                  label={t("documentTranslation.checkAgain")}
                  accessibilityLabel={t("documentTranslation.checkAgain")}
                  onPress={() => void props.session.checkAgain()}
                />
              </If>
              <If when={props.view.phase === "ready" || props.view.phase === "saved"}>
                <Button
                  testID="document-save"
                  variant="secondary"
                  size="sm"
                  label={t("documentTranslation.saveAs")}
                  accessibilityLabel={t("documentTranslation.saveAs")}
                  disabled={props.view.phase !== "ready"}
                  onPress={() => void props.session.save()}
                />
              </If>
              <If when={props.view.phase === "saved"}>
                <Button
                  testID="document-open-result"
                  variant="secondary"
                  size="sm"
                  label={t("documentTranslation.openResult")}
                  accessibilityLabel={t("documentTranslation.openResult")}
                  onPress={() => void openSaved()}
                />
                <Button
                  testID="document-another"
                  variant="ghost"
                  size="sm"
                  label={t("documentTranslation.translateAnother")}
                  accessibilityLabel={t("documentTranslation.translateAnother")}
                  onPress={() => {
                    size.set(null);
                    fileError.set(null);
                    props.session.discard();
                  }}
                />
              </If>
            </View>
          </View>
        }
      >
        <View class="max-w-md gap-4 rounded-xl border border-border bg-surface-subtle p-6">
          <Text role="header" class="text-base font-semibold text-foreground">
            {hasDeepLAccount() ? t("documentTranslation.optIn") : t("documentTranslation.noPreset")}
          </Text>
          <Button
            testID="document-open-presets"
            variant="secondary"
            size="sm"
            label={t("documentTranslation.openPresets")}
            accessibilityLabel={t("documentTranslation.openPresets")}
            onPress={() => props.onOpenPresets()}
          />
        </View>
      </If>
    </View>
  );
}
