import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { CredentialInput } from "../../../components/ui/credential-input";
import { Input } from "../../../components/ui/input";
import { Select, type SelectItem } from "../../../components/ui/select";
import { isExecutableApi } from "../runtime/executable-apis";
import type { ProviderCredentialMode, ProviderSettingsProps } from "./contracts";
import { FormField } from "./form-field";
import { getApiLabel } from "./labels";

/**
 * The shared controlled connection fields: wire API, URL, insecure-HTTP consent,
 * and credential input. Card actions, persistence, and request status stay with
 * the common editor.
 */
export function ConnectionFields(props: ProviderSettingsProps) {
  const supportedExecutableApis = () => props.provider.supportedApis.filter(isExecutableApi);
  const currentApiSupported = () =>
    isExecutableApi(props.api) && props.provider.supportedApis.includes(props.api);

  const apiItems = (): SelectItem[] => {
    const items: SelectItem[] = supportedExecutableApis().map((id) => ({
      value: id,
      title: getApiLabel(id),
    }));
    if (!currentApiSupported()) {
      // Keep an unsupported stored value visible so the user can replace it.
      items.unshift({ value: props.api, title: getApiLabel(props.api) });
    }
    return items;
  };

  const hasFixedApiType = () => currentApiSupported() && supportedExecutableApis().length <= 1;

  const urlPlaceholder = () =>
    props.provider.defaultBaseUrl ?? t("models.connection.baseUrlPlaceholder");

  const tokenPlaceholder = () => {
    if (props.mode === "saved" && props.credentialMode === "clear")
      return t("models.connection.tokenWillClear");
    return t("models.connection.apiKeyPlaceholder");
  };

  const showCredentialActions = () => props.mode === "saved" && props.hasSavedCredential;

  const requestCredentialMode = (mode: ProviderCredentialMode) => {
    props.onCredentialModeChange(mode);
  };

  return (
    <>
      <View class={props.compact ? "gap-3.5" : "flex-row items-start gap-4"}>
        <FormField
          label={t("models.connection.apiType")}
          class={props.compact ? undefined : "w-64 shrink-0"}
        >
          <If
            when={hasFixedApiType()}
            else={
              <Select
                testID="connection-adapter-select"
                accessibilityLabel={t("models.connection.apiType")}
                items={apiItems()}
                value={props.api}
                onChange={(value) => {
                  if (value) props.onApiChange(value);
                }}
              />
            }
          >
            <View
              testID="connection-fixed-api-type"
              class="h-9 flex-row items-center rounded-xl border border-border bg-muted px-3"
            >
              <Text class="truncate text-sm text-foreground">{getApiLabel(props.api)}</Text>
            </View>
          </If>
        </FormField>

        <FormField
          label={t("models.connection.baseUrl")}
          error={props.urlError}
          class={props.compact ? undefined : "min-w-0 flex-1"}
        >
          <Input
            testID="connection-url-input"
            accessibilityLabel={t("models.connection.baseUrl")}
            placeholder={urlPlaceholder()}
            inputClass="font-mono"
            value={props.baseUrl}
            onChange={(value) => props.onBaseUrlChange(value)}
          />
        </FormField>
      </View>

      <If when={props.isInsecureHttp}>
        <Checkbox
          testID="connection-insecure-checkbox"
          checked={props.allowInsecureHttp}
          onChange={(checked) => props.onInsecureHttpChange(checked)}
          label={t("models.connection.insecureHttp")}
        />
      </If>

      <FormField
        label={t("models.connection.apiKey")}
        labelAction={
          <If when={showCredentialActions()}>
            <If
              when={props.credentialMode === "clear"}
              else={
                <Button
                  testID="clear-token-button"
                  size="xs"
                  variant="ghost"
                  disabled={props.disabled}
                  label={t("models.connection.resetToken")}
                  onPress={() => requestCredentialMode("clear")}
                />
              }
            >
              <Button
                testID="keep-token-button"
                size="xs"
                variant="ghost"
                disabled={props.disabled}
                label={t("models.connection.keepToken")}
                onPress={() => requestCredentialMode("keep")}
              />
            </If>
          </If>
        }
      >
        <CredentialInput
          testID="connection-token-input"
          accessibilityLabel={t("models.connection.apiKey")}
          readonly={props.mode === "saved" && props.credentialMode === "clear"}
          placeholder={tokenPlaceholder()}
          value={props.credential}
          hasSavedValue={
            props.mode === "saved" && props.hasSavedCredential && props.credentialMode === "keep"
          }
          revealKey={props.credentialRevealKey}
          readSavedValue={props.readSavedCredential}
          onChange={(value) => props.onCredentialChange(value)}
        />
      </FormField>
    </>
  );
}
