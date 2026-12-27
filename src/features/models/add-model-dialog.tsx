import { effect, signal, Text, untracked, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { AppDialog } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Select } from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toast";
import type { ProviderModel } from "../../modules/ai/contracts/model";
import type { Api } from "@earendil-works/pi-ai";
import type { ProviderTypeId } from "../../modules/ai/contracts/channel";
import { aiRegistry } from "../../modules/ai/runtime/registry";
import { FormField } from "../../modules/ai/ui/form-field";
import {
  getModelApiTypeItems,
  inferModelType,
  MODEL_AUTO_NATIVE_API_VALUE,
  MODEL_DEFAULT_API_VALUE,
} from "./model-helpers";
import { ModelTypeField } from "./model-type-field";

export interface AddModelSubmission {
  modelKey: string;
  modelType?: ProviderModel["modelType"];
  displayNameOverride: string | null;
  apiOverride: Api | null;
  autoNativeApi?: boolean;
  enabled: boolean;
}

interface AddModelDialogProps {
  open: boolean;
  presetId: ProviderTypeId;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: AddModelSubmission) => Promise<void> | void;
}

export function AddModelDialog(props: AddModelDialogProps) {
  const usesNativeApiInit = () => {
    try {
      return aiRegistry.getProvider(props.presetId).modelApiInitialization === "native";
    } catch {
      return false;
    }
  };
  const initialApiChoice = () =>
    usesNativeApiInit() ? MODEL_AUTO_NATIVE_API_VALUE : MODEL_DEFAULT_API_VALUE;

  const modelKey = signal("");
  const displayName = signal("");
  const apiType = signal<string>(initialApiChoice());
  const enabled = signal(true);
  const modelType = signal<ProviderModel["modelType"]>(undefined);
  const isEmbedding = () => (modelType() ?? inferModelType(modelKey())) === "embedding";
  const submitting = signal(false);
  const submitError = signal<string | null>(null);

  effect(() => {
    if (props.open) {
      untracked(() => {
        modelKey.set("");
        modelType.set(undefined);
        displayName.set("");
        apiType.set(initialApiChoice());
        enabled.set(true);
        submitting.set(false);
        submitError.set(null);
      });
    }
  });

  const handleSubmit = async () => {
    if (submitting()) return;
    const key = modelKey().trim();
    if (!key) {
      submitError.set(t("models.error.modelIdRequired"));
      return;
    }

    submitting.set(true);
    submitError.set(null);
    try {
      const choice = apiType();
      const embedding = isEmbedding();
      const autoNativeApi = !embedding && choice === MODEL_AUTO_NATIVE_API_VALUE;
      await props.onSubmit({
        modelKey: key,
        modelType: modelType(),
        displayNameOverride: displayName().trim() || null,
        apiOverride:
          embedding || choice === MODEL_DEFAULT_API_VALUE || autoNativeApi ? null : (choice as Api),
        ...(autoNativeApi ? { autoNativeApi: true } : {}),
        enabled: enabled(),
      });
      toast.success(t("models.model.added", { key }));
      props.onOpenChange(false);
    } catch (error) {
      submitError.set(error instanceof Error ? error.message : t("models.error.addModel"));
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
      testID="add-model-dialog"
      open={props.open}
      onOpenChange={(open) => {
        if (!submitting()) props.onOpenChange(open);
      }}
      title={t("models.model.add")}
      size="sm"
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
            testID="confirm-add-model"
            variant="primary"
            size="sm"
            label={submitting() ? t("common.adding") : t("models.model.add")}
            disabled={submitting()}
            onPress={() => void handleSubmit()}
          />
        </>
      }
    >
      <FormField label={t("models.model.id")}>
        <Input
          testID="add-model-key-input"
          accessibilityLabel={t("models.model.id")}
          placeholder={t("models.model.idPlaceholder")}
          autoFocus
          value={modelKey()}
          onChange={(v) => modelKey.set(v)}
          onSubmit={() => void handleSubmit()}
          onKeyPress={handleInputKeyPress}
        />
      </FormField>

      <FormField label={t("common.displayName")}>
        <Input
          testID="add-model-name-input"
          accessibilityLabel={t("common.displayName")}
          placeholder={t("common.optional")}
          value={displayName()}
          onChange={(v) => displayName.set(v)}
          onSubmit={() => void handleSubmit()}
          onKeyPress={handleInputKeyPress}
        />
      </FormField>

      <ModelTypeField
        testID="add-model-type-select"
        modelKey={modelKey()}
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
            testID="add-model-api-select"
            accessibilityLabel={t("models.column.apiType")}
            items={getModelApiTypeItems(props.presetId, null, { includeAutoNative: true })}
            value={apiType()}
            onChange={(v) => {
              if (v) apiType.set(v);
            }}
          />
        </FormField>
      </If>

      <Switch
        testID="add-model-enabled-switch"
        label={t("models.channel.enabled")}
        variant="row"
        checked={enabled()}
        onChange={(checked) => enabled.set(checked)}
      />

      <If when={submitError() !== null}>
        <Text role="alert" class="text-xs text-destructive-ink">
          {submitError()}
        </Text>
      </If>
    </AppDialog>
  );
}
