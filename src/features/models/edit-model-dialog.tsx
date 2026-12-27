import { effect, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Checkbox } from "../../components/ui/checkbox";
import { AppDialog } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Select } from "../../components/ui/select";
import { toast } from "../../components/ui/toast";
import type { Api, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ProviderTypeId } from "../../modules/ai/contracts/channel";
import { FormField } from "../../modules/ai/ui/form-field";
import {
  effectiveThinkingFacts,
  type ThinkingLevelMap,
  type ThinkingLevelRuleContext,
} from "../../modules/ai/runtime/thinking-levels";
import {
  resolveThinkingModel,
  resolveThinkingRuleContext,
} from "../../modules/ai/runtime/pi-model";
import {
  getModelApiTypeItems,
  inferModelType,
  MODEL_DEFAULT_API_VALUE,
  resolveEffectiveApi,
  resolveEffectiveCapabilities,
} from "./model-helpers";
import { ModelTypeField } from "./model-type-field";
import {
  createBuiltInThinkingLevelRows,
  restoreThinkingLevelRows,
  ThinkingLevelsField,
  type ThinkingLevelRow,
  toThinkingLevelMap,
  validateThinkingLevelRows,
} from "./thinking-levels-field";
import type { CapabilityFlags, ModelFacts, ProviderModel } from "../../modules/ai/contracts/model";

export interface EditModelSubmission {
  id: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  capabilities: CapabilityFlags;
  contextLimit: number | null;
  maxTokens: number | null;
  thinkingLevelsCustomized: boolean;
  customThinkingLevelMap: ThinkingLevelMap | null;
}

interface EditModelDialogProps {
  open: boolean;
  presetId: ProviderTypeId;
  channelDefaultApi: Api;
  channelBaseUrl?: string | null;
  model: ProviderModel | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: EditModelSubmission) => Promise<void> | void;
}

function parseOptionalPositiveInt(
  raw: string,
  label: string,
): {
  value: number | null;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null, error: null };
  if (!/^\d+$/.test(trimmed)) {
    return { value: null, error: t("models.error.positiveInteger", { label }) };
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num <= 0) {
    return { value: null, error: t("models.error.positive", { label }) };
  }
  return { value: num, error: null };
}

export function EditModelDialog(props: EditModelDialogProps) {
  const displayNameOverride = signal("");
  const apiOverride = signal(MODEL_DEFAULT_API_VALUE);
  const capText = signal(true);
  const capImage = signal(false);
  const capPdf = signal(false);
  const capVideo = signal(false);
  const contextLimit = signal("");
  const maxTokens = signal("");
  const modelType = signal<ProviderModel["modelType"]>(undefined);
  const isEmbedding = () =>
    (modelType() ?? (props.model ? inferModelType(props.model.modelKey) : "generation")) ===
    "embedding";
  const submitting = signal(false);
  const submitError = signal<string | null>(null);
  const thinkingCustomized = signal(false);
  const thinkingRows = signal<ThinkingLevelRow[]>([]);
  const thinkingInitialized = signal(false);
  const thinkingRowErrors = signal<Readonly<Record<string, string>>>({});
  const thinkingSummaryError = signal<string | null>(null);
  let focusThinkingRow: ((rowId: string) => void) | null = null;

  const thinkingRules = signal<ThinkingLevelRuleContext>({
    api: props.channelDefaultApi,
    modelId: "",
  });

  const effectiveApiFor = (override: string): Api =>
    resolveEffectiveApi(
      { apiOverride: override === MODEL_DEFAULT_API_VALUE ? null : (override as Api) },
      props.channelDefaultApi,
    );

  /** Resolves the unsaved API preview once; row checks then use pure rule data. */
  const refreshThinkingRules = (model: ProviderModel, override: string) => {
    const api = effectiveApiFor(override);
    try {
      thinkingRules.set(
        resolveThinkingRuleContext({
          providerTypeId: props.presetId,
          api,
          baseUrl: props.channelBaseUrl ?? null,
          modelId: model.modelKey,
        }),
      );
    } catch {
      thinkingRules.set({ api, modelId: model.modelKey });
    }
  };

  const builtInThinkingLevels = (
    model: ProviderModel,
    override: string,
  ): readonly ModelThinkingLevel[] => {
    const api = effectiveApiFor(override);
    const facts: ModelFacts = {
      capabilities: resolveEffectiveCapabilities(model),
      contextLimit: model.contextLimit,
      maxTokens: model.maxTokens,
      ...effectiveThinkingFacts({
        ...model,
        thinkingLevelsCustomized: false,
        customThinkingLevelMap: null,
      }),
    };
    try {
      return resolveThinkingModel({
        providerTypeId: props.presetId,
        api,
        baseUrl: props.channelBaseUrl ?? null,
        modelId: model.modelKey,
        modelFacts: facts,
      }).levels;
    } catch {
      return [];
    }
  };

  effect(() => {
    const model = props.model;
    if (props.open && model) {
      untracked(() => {
        const caps = resolveEffectiveCapabilities(model);
        modelType.set(model.modelType);
        displayNameOverride.set(model.displayNameOverride ?? "");
        apiOverride.set(model.apiOverride ?? MODEL_DEFAULT_API_VALUE);
        capText.set(caps.text);
        capImage.set(caps.image);
        capPdf.set(caps.pdf);
        capVideo.set(caps.video);
        contextLimit.set(model.contextLimit != null ? String(model.contextLimit) : "");
        maxTokens.set(model.maxTokens != null ? String(model.maxTokens) : "");
        const customMap = model.customThinkingLevelMap ?? null;
        const customized = Boolean(model.thinkingLevelsCustomized);
        const override = model.apiOverride ?? MODEL_DEFAULT_API_VALUE;
        refreshThinkingRules(model, override);
        thinkingCustomized.set(customized);
        thinkingInitialized.set(customMap !== null || customized);
        thinkingRows.set(
          customMap !== null
            ? restoreThinkingLevelRows(customMap)
            : customized
              ? createBuiltInThinkingLevelRows(model, builtInThinkingLevels(model, override))
              : [],
        );
        thinkingRowErrors.set({});
        thinkingSummaryError.set(null);
        submitting.set(false);
        submitError.set(null);
      });
    }
  });

  const handleThinkingEnabledChange = (enabled: boolean) => {
    if (enabled && !thinkingInitialized() && props.model) {
      thinkingRows.set(
        createBuiltInThinkingLevelRows(
          props.model,
          builtInThinkingLevels(props.model, apiOverride()),
        ),
      );
      thinkingInitialized.set(true);
    }
    thinkingCustomized.set(enabled);
    thinkingSummaryError.set(null);
  };

  const clearThinkingRowError = (rowId: string) => {
    const current = thinkingRowErrors();
    if (!(rowId in current)) return;
    const next = { ...current };
    delete next[rowId];
    thinkingRowErrors.set(next);
    thinkingSummaryError.set(null);
  };

  /** Blocks a save until every initialized row has a level and a protocol-valid value. */
  const validateThinking = (): boolean => {
    if (!thinkingInitialized()) return true;
    const errors = validateThinkingLevelRows(thinkingRows(), thinkingRules());
    if (errors.length === 0) {
      thinkingRowErrors.set({});
      thinkingSummaryError.set(null);
      return true;
    }
    const next: Record<string, string> = {};
    for (const error of errors) next[error.rowId] = error.message;
    thinkingRowErrors.set(next);
    if (!thinkingCustomized()) {
      thinkingSummaryError.set(t("models.error.thinkingLevelsHiddenIncomplete"));
      return false;
    }
    thinkingSummaryError.set(null);
    focusThinkingRow?.(errors[0]!.rowId);
    return false;
  };

  const handleSave = async () => {
    const model = props.model;
    if (!model || submitting()) return;

    const ctxParsed = parseOptionalPositiveInt(contextLimit(), t("models.model.contextLimit"));
    if (ctxParsed.error) {
      submitError.set(ctxParsed.error);
      return;
    }

    const maxParsed = parseOptionalPositiveInt(maxTokens(), t("models.model.maxTokens"));
    if (maxParsed.error) {
      submitError.set(maxParsed.error);
      return;
    }

    const embedding = isEmbedding();
    if (!embedding && !validateThinking()) return;

    submitting.set(true);
    submitError.set(null);
    try {
      await props.onSubmit({
        id: model.id,
        modelType: modelType(),
        displayNameOverride: displayNameOverride().trim() || null,
        apiOverride:
          embedding || apiOverride() === MODEL_DEFAULT_API_VALUE ? null : (apiOverride() as Api),
        capabilities: {
          text: capText(),
          image: capImage(),
          pdf: capPdf(),
          video: capVideo(),
        },
        contextLimit: ctxParsed.value,
        maxTokens: maxParsed.value,
        thinkingLevelsCustomized: thinkingCustomized(),
        customThinkingLevelMap: thinkingInitialized() ? toThinkingLevelMap(thinkingRows()) : null,
      });
      toast.success(t("models.model.updated", { key: model.modelKey }));
      props.onOpenChange(false);
    } catch (error) {
      submitError.set(error instanceof Error ? error.message : t("models.error.saveModel"));
    } finally {
      submitting.set(false);
    }
  };

  const handleInputKeyPress = (key: string) => {
    if (key === "Escape" && !submitting()) {
      props.onOpenChange(false);
    }
  };

  return (
    <AppDialog
      testID="edit-model-dialog"
      open={props.open}
      onOpenChange={(open) => {
        if (!submitting()) props.onOpenChange(open);
      }}
      title={t("models.model.configure")}
      size="md"
      closeOnEscape={!submitting()}
      closeOnBackdropPress={!submitting()}
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            label={t("common.cancel")}
            disabled={submitting()}
            onPress={() => props.onOpenChange(false)}
          />
          <Button
            testID="confirm-edit-model"
            variant="primary"
            size="sm"
            label={submitting() ? t("common.saving") : t("common.save")}
            disabled={submitting()}
            onPress={() => void handleSave()}
          />
        </>
      }
    >
      <If when={props.model}>
        {(model) => (
          <>
            <View class="rounded-xl border border-border bg-surface-subtle px-3 py-2">
              <Text class="font-mono text-xs font-medium text-muted-foreground">
                {model().modelKey}
              </Text>
            </View>

            <FormField label={t("common.displayName")}>
              <Input
                testID="edit-model-name-input"
                accessibilityLabel={t("common.displayName")}
                placeholder={model().displayName ?? model().modelKey}
                autoFocus
                value={displayNameOverride()}
                onChange={(v) => displayNameOverride.set(v)}
                onSubmit={() => void handleSave()}
                onKeyPress={handleInputKeyPress}
              />
            </FormField>

            <ModelTypeField
              testID="edit-model-type-select"
              modelKey={model().modelKey}
              value={modelType()}
              onChange={(value) => modelType.set(value)}
            />
            <If when={isEmbedding()}>
              <FormField label={t("models.column.apiType")}>
                <View class="h-9 flex-row items-center rounded border border-input bg-surface-control px-3">
                  <Text class="text-sm text-foreground">{t("models.api.embedding")}</Text>
                </View>
              </FormField>
            </If>
            <If when={!isEmbedding()}>
              <FormField label={t("models.column.apiType")}>
                <Select
                  testID="edit-model-api-select"
                  accessibilityLabel={t("models.column.apiType")}
                  items={getModelApiTypeItems(props.presetId, props.model?.apiOverride ?? null)}
                  value={apiOverride()}
                  onChange={(v) => {
                    if (v) {
                      apiOverride.set(v);
                      if (props.model) refreshThinkingRules(props.model, v);
                      thinkingRowErrors.set({});
                      thinkingSummaryError.set(null);
                    }
                  }}
                />
              </FormField>
            </If>

            <If when={!isEmbedding()}>
              <FormField label={t("models.model.capabilities")}>
                <View class="flex-row flex-wrap gap-4 pt-1">
                  <Checkbox
                    testID="edit-model-cap-text"
                    label={t("models.capability.text")}
                    checked={capText()}
                    onChange={(checked) => capText.set(checked)}
                  />
                  <Checkbox
                    testID="edit-model-cap-image"
                    label={t("models.capability.image")}
                    checked={capImage()}
                    onChange={(checked) => capImage.set(checked)}
                  />
                  <Checkbox
                    testID="edit-model-cap-pdf"
                    label={t("models.capability.pdf")}
                    checked={capPdf()}
                    onChange={(checked) => capPdf.set(checked)}
                  />
                  <Checkbox
                    testID="edit-model-cap-video"
                    label={t("models.capability.video")}
                    checked={capVideo()}
                    onChange={(checked) => capVideo.set(checked)}
                  />
                </View>
              </FormField>
            </If>

            <View class="flex-row gap-3">
              <FormField label={t("models.model.contextLimit")} class="min-w-0 flex-1">
                <Input
                  testID="edit-model-context-input"
                  accessibilityLabel={t("models.model.contextLimit")}
                  placeholder={t("common.optional")}
                  value={contextLimit()}
                  onChange={(v) => contextLimit.set(v)}
                  onSubmit={() => void handleSave()}
                  onKeyPress={handleInputKeyPress}
                />
              </FormField>
              <FormField label={t("models.model.maxTokens")} class="min-w-0 flex-1">
                <Input
                  testID="edit-model-max-tokens-input"
                  accessibilityLabel={t("models.model.maxTokens")}
                  placeholder={t("common.optional")}
                  value={maxTokens()}
                  onChange={(v) => maxTokens.set(v)}
                  onSubmit={() => void handleSave()}
                  onKeyPress={handleInputKeyPress}
                />
              </FormField>
            </View>

            <If when={submitError() !== null}>
              <Text role="alert" class="text-xs text-destructive-ink">
                {submitError()}
              </Text>
            </If>

            <If when={!isEmbedding()}>
              <ThinkingLevelsField
                context={thinkingRules()}
                enabled={thinkingCustomized()}
                rows={() => thinkingRows()}
                rowErrors={() => thinkingRowErrors()}
                summaryError={thinkingSummaryError()}
                disabled={submitting()}
                onEnabledChange={handleThinkingEnabledChange}
                onRowsChange={(rows) => {
                  thinkingRows.set(rows);
                  thinkingSummaryError.set(null);
                }}
                onEdit={clearThinkingRowError}
                onRegisterFocusRow={(focus) => {
                  focusThinkingRow = focus;
                }}
              />
            </If>
          </>
        )}
      </If>
    </AppDialog>
  );
}
