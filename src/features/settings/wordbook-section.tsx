import { signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Switch } from "../../components/ui/switch";
import { getIntegrationRegistry, type ChannelBindingHost } from "../../framework/integrations";
import { wordbookDestinations } from "../wordbook/destinations";
import { CapabilityDetail } from "./capability-section";

/** The host the pane reads and writes one destination through; the store owns its record. */
function hostFor(id: string): ChannelBindingHost {
  return {
    binding: () => wordbookDestinations.binding(id),
    save: (_id, config, credential) => wordbookDestinations.save(id, config, credential),
    readCredential: () => wordbookDestinations.readCredential(id),
  };
}

/**
 * The Wordbook section renders every registered destination and nothing else:
 * registration alone decides whether it exists, and each destination owns its
 * editor. Priority and fallback chains do not apply to a collection write.
 */
export function WordbookSection(props: {
  compact: boolean;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const enableError = signal<string | null>(null);
  const definitions = () => getIntegrationRegistry().capabilities("wordbook");

  return (
    <Each of={definitions()} key={(definition) => definition.id}>
      {(definition) => {
        const id = definition().id;
        const binding = () => wordbookDestinations.binding(id);
        return (
          <View class="gap-3">
            <CapabilityDetail
              channelId={id}
              definition={definition()}
              host={hostFor(id)}
              testIdPrefix="settings-wordbook"
              compact={props.compact}
              hostServices={{}}
              onDialogOpenChange={() => {}}
              onDirtyChange={props.onDirtyChange}
              footer={() => (
                <Switch
                  testID="settings-wordbook-enabled"
                  label={t("settings.wordbook.enableDestination", {
                    destination: t(definition().labelKey),
                  })}
                  checked={binding()?.enabled === true}
                  onChange={(checked) => {
                    enableError.set(null);
                    void wordbookDestinations.setEnabled(id, checked).then((result) => {
                      if (!result.ok) enableError.set(result.message);
                    });
                  }}
                />
              )}
            />
            <If when={enableError() !== null}>
              <Text
                testID="settings-wordbook-enable-error"
                role="alert"
                class="px-1 text-sm text-destructive-ink"
              >
                {enableError()}
              </Text>
            </If>
            <If when={wordbookDestinations.error(id) !== null}>
              <Text
                testID="settings-wordbook-store-error"
                role="alert"
                class="px-1 text-sm text-destructive-ink"
              >
                {wordbookDestinations.error(id)?.message}
              </Text>
            </If>
          </View>
        );
      }}
    </Each>
  );
}
