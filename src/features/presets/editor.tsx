import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import { Scroll, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import {
  contentBodyClass,
  contentCardClass,
  contentHeaderClass,
  isCompactPageLayout,
} from "../../components/layout/page-surface";
import { Badge } from "../../components/ui/badge";
import { BreadcrumbPrefix, type DetailBreadcrumbRoot } from "../../components/ui/breadcrumb";
import { Button } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { CredentialInput } from "../../components/ui/credential-input";
import { Icon } from "../../components/ui/icon";
import { Input } from "../../components/ui/input";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import { documentTranslationAvailable } from "../../integrations/document-translation";
import { normalizeDeepLXEndpoint } from "../../modules/deeplx/endpoint";
import { FormField } from "../../modules/ai/ui/form-field";
import { DeepLUsageSection } from "./deepl-usage-section";
import type { PresetDraft } from "./draft";
import { GoogleCloudUsageSection } from "./google-cloud-usage-section";
import { ModelsSection } from "./models-section";
import { PromptTemplates, type TemplateEditableField } from "./prompt-templates";
import type { ModelChoice, PresetValidationField, PromptTemplate } from "./types";

export type FocusableEditorField =
  | {
      kind: "name" | "deeplKey" | "deeplxEndpoint" | "deeplxToken" | "googleCloudKey";
    }
  | { kind: "template"; templateId: string; field: TemplateEditableField };

/** Saved credential kinds the preset editor can reveal on request. */
export type PresetCredentialKind = "deepl" | "google-cloud" | "deeplx";

interface PresetEditorProps {
  draft: PresetDraft;
  dirty: boolean;
  saving: boolean;
  selectedTemplateId: string | null;
  modelChoices: readonly ModelChoice[];
  modelsError: string | null;
  errorMessage: string | null;
  errorField: PresetValidationField | null;
  errorFallbackIndex: number | null;
  errorTemplateId: string | null;
  autoFocusName: boolean;
  breadcrumbRoot?: DetailBreadcrumbRoot;
  onChange: (patch: Partial<PresetDraft>) => void;
  onRename: (name: string) => Promise<void>;
  onSelectTemplate: (templateId: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: () => void;
  onManageModels: () => void;
  onNameRef: (node: InputRef) => void;
  onReadSavedCredential: (kind: PresetCredentialKind) => Promise<string | null>;
  onRenameButtonRef: (node: ViewRef) => void;
  onDeepLKeyRef: (node: InputRef) => void;
  onDeepLXEndpointRef: (node: InputRef) => void;
  onDeepLXTokenRef: (node: InputRef) => void;
  onGoogleCloudKeyRef: (node: InputRef) => void;
  onPrimaryModelRef: (node: ViewRef) => void;
  onFallbackRef: (index: number, node: ViewRef | null) => void;
  onDeleteRef: (node: ViewRef) => void;
  onTemplateFieldRef: (templateId: string, field: TemplateEditableField, node: InputRef) => void;
  onClearTemplateRefs: (templateId: string) => void;
  onFieldFocus: (target: FocusableEditorField) => void;
}

export function PresetEditor(props: PresetEditorProps) {
  const compact = isCompactPageLayout;
  const bodyClass = () => contentBodyClass(compact());
  const cardClass = () => contentCardClass(compact());

  const fieldError = (field: PresetValidationField): string | null =>
    props.errorField === field ? props.errorMessage : null;

  const canSave = () => {
    if (props.saving) return false;
    if (props.draft.sourceId === null) {
      if (
        props.draft.engineKind === "deepl" ||
        props.draft.engineKind === "deeplx" ||
        props.draft.engineKind === "google-cloud" ||
        props.draft.engineKind === "google-web"
      ) {
        return true;
      }
      return props.modelChoices.length > 0 && props.modelsError === null;
    }
    return props.dirty;
  };

  const isAi = () => props.draft.engineKind === "ai";
  const isDeepL = () => props.draft.engineKind === "deepl";
  const isDeepLX = () => props.draft.engineKind === "deeplx";
  const isGoogleCloud = () => props.draft.engineKind === "google-cloud";
  const isGoogleWeb = () => props.draft.engineKind === "google-web";
  const isNew = () => props.draft.sourceId === null;

  // A stored token belongs to its saved endpoint, so a change clears it unless one is typed.
  const deepLXEndpointChanged = () => {
    const saved = props.draft.deepLXEndpointSaved;
    if (props.draft.engineKind !== "deeplx" || saved === null) return false;
    const current = normalizeDeepLXEndpoint(props.draft.deepLXEndpointUrl);
    return current !== null && current !== saved;
  };

  const showDeepLXTokenWarning = () =>
    deepLXEndpointChanged() &&
    props.draft.deepLXTokenStored &&
    !props.draft.deepLXTokenRemoved &&
    props.draft.deepLXToken.trim().length === 0;

  const canCancel = () => {
    if (props.saving) return false;
    return props.draft.sourceId === null || props.dirty;
  };

  // The title renames in place and persists on its own, as a channel's does.
  const renaming = signal(false);
  const renameDraft = signal("");
  const renameSaving = signal(false);

  const startRename = () => {
    if (isNew()) return;
    renameDraft.set(props.draft.name);
    renaming.set(true);
  };

  const submitRename = async () => {
    const next = renameDraft().trim();
    if (!next || renameSaving() || props.saving) return;
    renameSaving.set(true);
    try {
      await props.onRename(next);
      renaming.set(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("presets.error.rename"));
    } finally {
      renameSaving.set(false);
    }
  };

  const addTemplate = () => {
    const usedNames = new Set(props.draft.templates.map((tpl) => tpl.name.trim()));
    let num = props.draft.templates.length + 1;
    let name = t("presets.prompt.numberedName", { index: num });
    while (usedNames.has(name)) {
      num += 1;
      name = t("presets.prompt.numberedName", { index: num });
    }
    const created: PromptTemplate = {
      id: crypto.randomUUID(),
      name,
      systemTemplate: t("presets.prompt.defaultSystem"),
      userTemplate: t("presets.prompt.defaultUser"),
    };
    props.onChange({ templates: [...props.draft.templates, created] });
    props.onSelectTemplate(created.id);
  };

  const updateTemplate = (templateId: string, patch: Partial<PromptTemplate>) => {
    const next = props.draft.templates.map((tpl) =>
      tpl.id === templateId ? { ...tpl, ...patch } : tpl,
    );
    props.onChange({ templates: next });
  };

  const setDefaultTemplate = (templateId: string) => {
    props.onChange({ defaultTemplateId: templateId });
  };

  const removeTemplate = (templateId: string) => {
    if (props.draft.templates.length <= 1 || templateId === props.draft.defaultTemplateId) {
      return;
    }
    const index = props.draft.templates.findIndex((tpl) => tpl.id === templateId);
    if (index === -1) return;
    const next = props.draft.templates.filter((tpl) => tpl.id !== templateId);
    const nextSelected = next[Math.min(index, next.length - 1)]?.id ?? null;
    props.onChange({ templates: next });
    if (nextSelected) {
      props.onSelectTemplate(nextSelected);
    }
  };

  // Reordering keeps a model's level; removing or newly picking a model starts it from Default.
  const applyModelIds = (modelIds: string[]) => {
    const previous = new Set(
      [props.draft.primaryModelId ?? "", ...props.draft.fallbackModelIds]
        .map((id) => id.trim())
        .filter((id) => id.length > 0),
    );
    const nextIds = modelIds.map((id) => id.trim()).filter((id) => id.length > 0);
    const next = new Set(nextIds);
    const thinkingLevelsByModelId = { ...props.draft.thinkingLevelsByModelId };
    for (const modelId of Object.keys(thinkingLevelsByModelId)) {
      if (!next.has(modelId)) delete thinkingLevelsByModelId[modelId];
    }
    for (const modelId of nextIds) {
      if (!previous.has(modelId)) delete thinkingLevelsByModelId[modelId];
    }
    props.onChange({
      primaryModelId: modelIds[0] || null,
      fallbackModelIds: modelIds.slice(1),
      thinkingLevelsByModelId,
    });
  };

  const changeThinkingLevel = (modelId: string, level: ModelThinkingLevel | null) => {
    const thinkingLevelsByModelId = { ...props.draft.thinkingLevelsByModelId };
    if (level === null) {
      delete thinkingLevelsByModelId[modelId];
    } else {
      thinkingLevelsByModelId[modelId] = level;
    }
    props.onChange({ thinkingLevelsByModelId });
  };

  const headerPaddingClass = () =>
    props.breadcrumbRoot ? (compact() ? "pl-2 pr-4" : "pl-4 pr-6") : undefined;

  return (
    <View testID="preset-editor" class="min-w-0 flex-1 bg-background">
      <View class="shrink-0">
        <View class={contentHeaderClass(compact(), headerPaddingClass())}>
          <View
            role={props.breadcrumbRoot ? "navigation" : undefined}
            testID={props.breadcrumbRoot ? "presets-breadcrumb" : undefined}
            accessibilityLabel={props.breadcrumbRoot?.accessibilityLabel}
            class="min-w-0 flex-1 flex-row items-center gap-1.5"
          >
            <If when={props.breadcrumbRoot}>{(root) => <BreadcrumbPrefix root={root()} />}</If>
            <View class="min-w-0 flex-1 flex-row items-center gap-2.5">
              <If
                when={!isNew() && renaming()}
                else={
                  <>
                    <Text
                      testID="preset-title"
                      role="header"
                      class="min-w-0 truncate text-lg font-semibold text-foreground"
                    >
                      {props.draft.name.trim() || t("presets.editor.untitled")}
                    </Text>
                    <If when={props.dirty || isNew()}>
                      <Badge tone="warning" label={t("presets.editor.unsaved")} />
                    </If>
                    <If when={!isNew()}>
                      <Button
                        testID="rename-preset-button"
                        ref={(node) => props.onRenameButtonRef(node)}
                        size="icon-sm"
                        variant="ghost"
                        tooltip={t("presets.editor.rename")}
                        accessibilityLabel={t("presets.editor.renameLabel")}
                        disabled={props.saving}
                        onPress={() => startRename()}
                      >
                        <Icon name="edit" tone="muted-foreground" class="size-3.5" />
                      </Button>
                    </If>
                  </>
                }
              >
                <View class="min-w-0 flex-1 flex-row items-center gap-1.5">
                  <Input
                    testID="rename-preset-input"
                    size="sm"
                    autoFocus
                    accessibilityLabel={t("presets.field.name")}
                    value={renameDraft()}
                    onChange={(name) => renameDraft.set(name)}
                    onSubmit={() => void submitRename()}
                    onKeyPress={(key) => {
                      if (key === "Escape") renaming.set(false);
                    }}
                    class="min-w-0 max-w-52 flex-1"
                  />
                  <Button
                    testID="confirm-rename-preset"
                    variant="primary"
                    size="sm"
                    label={renameSaving() ? t("common.saving") : t("common.save")}
                    disabled={renameDraft().trim().length === 0 || renameSaving() || props.saving}
                    onPress={() => void submitRename()}
                  />
                  <Button
                    testID="cancel-rename-preset"
                    variant="outline"
                    size="sm"
                    label={t("common.cancel")}
                    disabled={renameSaving()}
                    onPress={() => renaming.set(false)}
                  />
                </View>
              </If>
            </View>
          </View>

          <View class="shrink-0 flex-row items-center gap-2.5">
            <Switch
              testID="preset-enabled"
              variant="inline"
              label={t("presets.editor.enabled")}
              accessibilityLabel={t("presets.editor.enabledLabel")}
              checked={props.draft.enabled}
              disabled={props.saving}
              onChange={(checked) => props.onChange({ enabled: checked })}
            />
            <View class="h-4 w-px bg-border" />
            <If
              when={isNew() || props.dirty}
              else={
                <Button
                  testID="preset-delete"
                  ref={(node) => props.onDeleteRef(node)}
                  variant="destructive-ghost"
                  size="icon-sm"
                  tooltip={t("presets.action.delete")}
                  accessibilityLabel={t("presets.action.delete")}
                  disabled={props.saving}
                  onPress={() => props.onDelete()}
                >
                  <Icon name="delete" tone="muted-foreground" class="size-3.5" />
                </Button>
              }
            >
              <Button
                testID="preset-cancel"
                variant="ghost"
                size="sm"
                label={t("common.cancel")}
                disabled={!canCancel()}
                onPress={() => props.onCancel()}
              />
              <Button
                testID="preset-save"
                variant="primary"
                size="sm"
                label={props.saving ? t("common.saving") : t("common.save")}
                disabled={!canSave()}
                onPress={() => props.onSave()}
              />
            </If>
          </View>
        </View>
      </View>

      <Scroll class="min-h-0 flex-1">
        <View class={bodyClass()}>
          <If when={Boolean(props.errorMessage) && props.errorField === null}>
            <View
              testID="preset-error-banner"
              class="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3"
            >
              <Text role="alert" class="text-sm text-destructive-ink">
                {props.errorMessage}
              </Text>
            </View>
          </If>

          <If when={isNew()}>
            <Card class={cardClass()}>
              <FormField label={t("presets.field.name")} error={fieldError("name")}>
                <Input
                  testID="preset-name"
                  ref={(node) => props.onNameRef(node)}
                  value={props.draft.name}
                  placeholder={t("presets.field.namePlaceholder")}
                  accessibilityLabel={t("presets.field.name")}
                  autoFocus={props.autoFocusName}
                  disabled={props.saving}
                  onFocus={() => props.onFieldFocus({ kind: "name" })}
                  onChange={(name) => props.onChange({ name })}
                />
              </FormField>
            </Card>
          </If>

          <If when={isAi()}>
            <ModelsSection
              primaryModelId={props.draft.primaryModelId}
              fallbackModelIds={props.draft.fallbackModelIds}
              thinkingLevelsByModelId={props.draft.thinkingLevelsByModelId}
              saving={props.saving}
              modelChoices={props.modelChoices}
              modelsError={props.modelsError}
              errorMessage={props.errorMessage}
              errorField={props.errorField}
              errorFallbackIndex={props.errorFallbackIndex}
              onChangeModelIds={(modelIds) => applyModelIds(modelIds)}
              onChangeThinkingLevel={(modelId, level) => changeThinkingLevel(modelId, level)}
              onManageModels={() => props.onManageModels()}
              onPrimaryModelRef={(node) => props.onPrimaryModelRef(node)}
              onFallbackRef={(index, node) => props.onFallbackRef(index, node)}
            />

            <PromptTemplates
              templates={props.draft.templates}
              defaultTemplateId={props.draft.defaultTemplateId}
              selectedTemplateId={props.selectedTemplateId}
              saving={props.saving}
              errorMessage={props.errorMessage}
              errorField={props.errorField}
              errorTemplateId={props.errorTemplateId}
              onSelectTemplate={(id) => props.onSelectTemplate(id)}
              onAddTemplate={() => addTemplate()}
              onUpdateTemplate={(id, patch) => updateTemplate(id, patch)}
              onSetDefault={(id) => setDefaultTemplate(id)}
              onRemoveTemplate={(id) => removeTemplate(id)}
              onTemplateFieldRef={(tplId, field, node) =>
                props.onTemplateFieldRef(tplId, field, node)
              }
              onTemplateFieldFocus={(templateId, field) =>
                props.onFieldFocus({ kind: "template", templateId, field })
              }
              onClearTemplateRefs={(tplId) => props.onClearTemplateRefs(tplId)}
            />
          </If>

          <If when={isGoogleWeb()}>
            <Card class={cardClass()}>
              <Text testID="preset-google-web-disclosure" class="text-sm text-muted-foreground">
                {t("presets.googleWeb.disclosure")}
              </Text>
            </Card>
          </If>

          <If when={isGoogleCloud()}>
            <Card class={cardClass()}>
              <FormField
                label={t("presets.googleCloud.keyLabel")}
                error={fieldError("googleCloudKey")}
              >
                <CredentialInput
                  testID="preset-google-cloud-api-key"
                  toggleTestID="preset-google-cloud-api-key-toggle"
                  ref={(node) => props.onGoogleCloudKeyRef(node)}
                  value={props.draft.googleCloudApiKey}
                  placeholder={t("presets.googleCloud.keyPlaceholder")}
                  hasSavedValue={props.draft.googleCloudApiKeyStored}
                  revealKey={`${props.draft.sourceId ?? "new"}:google-cloud`}
                  readSavedValue={() => props.onReadSavedCredential("google-cloud")}
                  accessibilityLabel={t("presets.googleCloud.keyLabel")}
                  disabled={props.saving}
                  onFocus={() => props.onFieldFocus({ kind: "googleCloudKey" })}
                  onChange={(googleCloudApiKey) => props.onChange({ googleCloudApiKey })}
                />
              </FormField>
            </Card>

            <If when={props.draft.sourceId !== null}>
              <GoogleCloudUsageSection presetId={props.draft.sourceId!} />
            </If>
          </If>

          <If when={isDeepL()}>
            <Card class={cardClass()}>
              <FormField label={t("presets.deepl.keyLabel")} error={fieldError("deeplKey")}>
                <CredentialInput
                  testID="preset-deepl-api-key"
                  toggleTestID="preset-deepl-api-key-toggle"
                  ref={(node) => props.onDeepLKeyRef(node)}
                  value={props.draft.deepLApiKey}
                  placeholder={t("presets.deepl.keyPlaceholder")}
                  hasSavedValue={props.draft.deepLApiKeyStored}
                  revealKey={`${props.draft.sourceId ?? "new"}:deepl`}
                  readSavedValue={() => props.onReadSavedCredential("deepl")}
                  accessibilityLabel={t("presets.deepl.keyLabel")}
                  disabled={props.saving}
                  onFocus={() => props.onFieldFocus({ kind: "deeplKey" })}
                  onChange={(deepLApiKey) => props.onChange({ deepLApiKey })}
                />
              </FormField>
              <If when={documentTranslationAvailable()}>
                <View class="flex-row items-center justify-between gap-3">
                  <Text class="text-sm font-medium text-foreground">
                    {t("presets.deepl.documentTranslation")}
                  </Text>
                  <Switch
                    testID="preset-document-translation"
                    checked={props.draft.documentTranslationEnabled}
                    disabled={props.saving}
                    accessibilityLabel={t("presets.deepl.documentTranslation")}
                    onChange={(checked) => props.onChange({ documentTranslationEnabled: checked })}
                  />
                </View>
              </If>
            </Card>

            <If when={props.draft.sourceId !== null}>
              <DeepLUsageSection presetId={props.draft.sourceId!} />
            </If>
          </If>

          <If when={isDeepLX()}>
            <Card class={cardClass()}>
              <FormField
                label={t("presets.deeplx.endpointLabel")}
                error={fieldError("deeplxEndpoint")}
              >
                <Input
                  testID="preset-deeplx-endpoint"
                  ref={(node) => props.onDeepLXEndpointRef(node)}
                  value={props.draft.deepLXEndpointUrl}
                  placeholder={t("presets.deeplx.endpointPlaceholder")}
                  accessibilityLabel={t("presets.deeplx.endpointLabel")}
                  disabled={props.saving}
                  onFocus={() => props.onFieldFocus({ kind: "deeplxEndpoint" })}
                  onChange={(deepLXEndpointUrl) => props.onChange({ deepLXEndpointUrl })}
                />
              </FormField>

              <FormField label={t("presets.deeplx.tokenLabel")} error={fieldError("deeplxToken")}>
                <CredentialInput
                  testID="preset-deeplx-token"
                  toggleTestID="preset-deeplx-token-toggle"
                  ref={(node) => props.onDeepLXTokenRef(node)}
                  value={props.draft.deepLXToken}
                  placeholder={t("presets.deeplx.tokenPlaceholder")}
                  hasSavedValue={props.draft.deepLXTokenStored && !props.draft.deepLXTokenRemoved}
                  revealKey={`${props.draft.sourceId ?? "new"}:deeplx`}
                  readSavedValue={() => props.onReadSavedCredential("deeplx")}
                  accessibilityLabel={t("presets.deeplx.tokenLabel")}
                  disabled={props.saving}
                  onFocus={() => props.onFieldFocus({ kind: "deeplxToken" })}
                  onChange={(deepLXToken) =>
                    props.onChange({ deepLXToken, deepLXTokenRemoved: false })
                  }
                />
              </FormField>

              <If when={props.draft.deepLXTokenStored && !props.draft.deepLXTokenRemoved}>
                <View class="flex-row">
                  <Button
                    testID="preset-deeplx-remove-token"
                    variant="outline"
                    size="sm"
                    label={t("presets.deeplx.removeToken")}
                    disabled={props.saving}
                    onPress={() => props.onChange({ deepLXTokenRemoved: true, deepLXToken: "" })}
                  />
                </View>
              </If>

              <If when={showDeepLXTokenWarning()}>
                <Text testID="preset-deeplx-token-warning" class="text-xs text-muted-foreground">
                  {t("presets.deeplx.tokenWillBeRemoved")}
                </Text>
              </If>
            </Card>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
