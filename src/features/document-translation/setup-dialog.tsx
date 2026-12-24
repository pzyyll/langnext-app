import { setAccessibilityFocus, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { CredentialInput } from "../../components/ui/credential-input";
import { AppDialog } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Select } from "../../components/ui/select";
import { toast } from "../../components/ui/toast";
import { FormField } from "../../modules/ai/ui/form-field";
import { presetsStore } from "../presets/store";
import { PresetsStoreError, type TranslationPreset } from "../presets/types";

interface DeepLSetupDialogProps {
  open: boolean;
  existingAccounts: readonly TranslationPreset[];
  onOpenChange: (open: boolean) => void;
  onConnected: (presetId: string) => void;
  onClose?: () => void;
}

/** Quick in-page dialog to connect a DeepL API key or turn on document translation for an existing DeepL preset. */
export function DeepLSetupDialog(props: DeepLSetupDialogProps) {
  const mode = signal<"enable" | "create">("create");
  const selectedPresetId = signal<string | null>(null);
  const name = signal("");
  const apiKey = signal("");
  const saving = signal(false);
  const errorMessage = signal<string | null>(null);
  const errorField = signal<"name" | "deeplKey" | null>(null);

  let nameInputRef: InputRef | null = null;
  let keyInputRef: InputRef | null = null;
  let enableConfirmRef: ViewRef | null = null;

  const isCreateMode = () => props.existingAccounts.length === 0 || mode() === "create";

  const resetForm = () => {
    const accounts = props.existingAccounts;
    mode.set(accounts.length > 0 ? "enable" : "create");
    selectedPresetId.set(accounts[0]?.id ?? null);
    name.set(t("documentTranslation.setup.defaultName"));
    apiKey.set("");
    saving.set(false);
    errorMessage.set(null);
    errorField.set(null);
  };

  const clearError = () => {
    errorMessage.set(null);
    errorField.set(null);
  };

  const handleSaveNew = async () => {
    if (saving() || presetsStore.mutating()) return;
    clearError();
    saving.set(true);
    try {
      const saved = await presetsStore.save({
        name: name(),
        enabled: true,
        engine: {
          kind: "deepl",
          apiKey: apiKey(),
          documentTranslationEnabled: true,
        },
      });
      toast.success(t("presets.editor.saved"));
      props.onOpenChange(false);
      props.onConnected(saved.id);
    } catch (error) {
      if (error instanceof PresetsStoreError) {
        errorMessage.set(error.message);
        if (error.field === "name") {
          errorField.set("name");
          queueMicrotask(() => nameInputRef?.focus());
        } else if (error.field === "deeplKey") {
          errorField.set("deeplKey");
          queueMicrotask(() => keyInputRef?.focus());
        } else {
          errorField.set(null);
        }
      } else {
        errorMessage.set(error instanceof Error ? error.message : String(error));
        errorField.set(null);
      }
    } finally {
      saving.set(false);
    }
  };

  const handleEnableExisting = async () => {
    if (saving() || presetsStore.mutating()) return;
    const target =
      props.existingAccounts.find((item) => item.id === selectedPresetId()) ??
      props.existingAccounts[0];
    if (!target) return;
    clearError();
    saving.set(true);
    try {
      const saved = await presetsStore.save({
        id: target.id,
        name: target.name,
        enabled: target.enabled,
        engine: {
          kind: "deepl",
          documentTranslationEnabled: true,
        },
      });
      toast.success(t("presets.editor.saved"));
      props.onOpenChange(false);
      props.onConnected(saved.id);
    } catch (error) {
      errorMessage.set(error instanceof Error ? error.message : String(error));
      errorField.set(null);
    } finally {
      saving.set(false);
    }
  };

  return (
    <AppDialog
      testID="document-setup-dialog"
      open={props.open}
      title={
        isCreateMode()
          ? t("documentTranslation.setup.createTitle")
          : t("documentTranslation.setup.enableTitle")
      }
      size="sm"
      closeOnEscape={!saving()}
      closeOnBackdropPress={!saving()}
      onOpen={() => {
        resetForm();
        queueMicrotask(() => {
          if (isCreateMode()) {
            keyInputRef?.focus();
          } else if (enableConfirmRef) {
            enableConfirmRef.focus();
            setAccessibilityFocus(enableConfirmRef);
          }
        });
      }}
      onClose={() => props.onClose?.()}
      onOpenChange={(open) => {
        if (!saving()) props.onOpenChange(open);
      }}
      footer={
        <>
          <Button
            testID="document-setup-cancel"
            variant="outline"
            size="sm"
            label={t("common.cancel")}
            disabled={saving()}
            onPress={() => props.onOpenChange(false)}
          />
          <If
            when={isCreateMode()}
            else={
              <Button
                testID="document-setup-enable-submit"
                ref={(node) => {
                  enableConfirmRef = node;
                }}
                variant="primary"
                size="sm"
                label={saving() ? t("common.saving") : t("documentTranslation.setup.enableAction")}
                disabled={saving()}
                onPress={() => void handleEnableExisting()}
              />
            }
          >
            <Button
              testID="document-setup-save"
              variant="primary"
              size="sm"
              label={saving() ? t("common.saving") : t("documentTranslation.setup.saveAndConnect")}
              disabled={saving()}
              onPress={() => void handleSaveNew()}
            />
          </If>
        </>
      }
    >
      <If when={errorMessage() !== null && errorField() === null}>
        <Text testID="document-setup-error" role="alert" class="text-xs text-destructive-ink">
          {errorMessage()}
        </Text>
      </If>

      <If
        when={isCreateMode()}
        else={
          <View class="gap-4">
            <FormField label={t("documentTranslation.setup.selectAccountLabel")}>
              <Select
                testID="document-setup-existing-select"
                accessibilityLabel={t("documentTranslation.setup.selectAccountLabel")}
                items={props.existingAccounts.map((preset) => ({
                  value: preset.id,
                  title: preset.name,
                }))}
                value={selectedPresetId() ?? props.existingAccounts[0]?.id ?? null}
                disabled={saving()}
                class="w-full"
                onChange={(value) => {
                  if (value) selectedPresetId.set(value);
                }}
              />
            </FormField>
            <Text class="text-xs text-muted-foreground">
              {t("documentTranslation.setup.billingNote")}
            </Text>
            <View class="flex-row">
              <Button
                testID="document-setup-switch-create"
                variant="ghost"
                size="xs"
                label={t("documentTranslation.setup.addAnother")}
                disabled={saving()}
                onPress={() => {
                  clearError();
                  mode.set("create");
                  queueMicrotask(() => keyInputRef?.focus());
                }}
              />
            </View>
          </View>
        }
      >
        <View class="gap-4">
          <FormField
            label={t("documentTranslation.setup.nameLabel")}
            error={errorField() === "name" ? errorMessage() : null}
          >
            <Input
              testID="document-setup-name"
              ref={(node) => {
                nameInputRef = node;
              }}
              value={name()}
              placeholder={t("documentTranslation.setup.namePlaceholder")}
              accessibilityLabel={t("documentTranslation.setup.nameLabel")}
              disabled={saving()}
              onChange={(value) => {
                name.set(value);
                if (errorMessage() !== null) clearError();
              }}
              onSubmit={() => void handleSaveNew()}
            />
          </FormField>
          <FormField
            label={t("documentTranslation.setup.keyLabel")}
            hint={t("documentTranslation.setup.billingNote")}
            error={errorField() === "deeplKey" ? errorMessage() : null}
          >
            <CredentialInput
              testID="document-setup-key"
              toggleTestID="document-setup-key-toggle"
              ref={(node) => {
                keyInputRef = node;
              }}
              value={apiKey()}
              placeholder={t("documentTranslation.setup.keyPlaceholder")}
              accessibilityLabel={t("documentTranslation.setup.keyLabel")}
              disabled={saving()}
              onChange={(value) => {
                apiKey.set(value);
                if (errorMessage() !== null) clearError();
              }}
              onSubmit={() => void handleSaveNew()}
            />
          </FormField>
        </View>
      </If>
    </AppDialog>
  );
}
