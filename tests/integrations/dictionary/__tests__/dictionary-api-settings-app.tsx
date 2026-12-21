import { mount, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../../../src/components/ui/button";
import { Card, SectionHeading } from "../../../../src/components/ui/card";
import { Icon } from "../../../../src/components/ui/icon";
import {
  dictionaryApiChannel,
  type DictionaryApiConfig,
} from "../../../../src/integrations/dictionary";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";

function DictionaryApiSettingsHarness() {
  const ready = signal(false);
  const config = signal<DictionaryApiConfig>(dictionaryApiChannel.config.defaults());
  const latestDraft = signal<string>(
    `${dictionaryApiChannel.config.defaults().api}|${dictionaryApiChannel.config.defaults().baseUrl}`,
  );
  const Settings = dictionaryApiChannel.Settings!;

  void Promise.all([loadLanguage(), loadAppearance()]).finally(() => ready.set(true));

  return (
    <If when={ready()}>
      <View class="flex-1 gap-4 bg-surface-subtle p-6">
        <View class="mx-auto w-full max-w-2xl gap-4 rounded-xl border border-border bg-background p-6">
          <View class="flex-row items-center gap-2">
            <Text class="text-xs text-muted-foreground">{t("settings.dictionary.title")}</Text>
            <Text class="text-xs text-muted-foreground">/</Text>
            <Text class="text-xs font-semibold text-foreground">
              {t("settings.dictionary.api.title")}
            </Text>
          </View>
          <Card class="gap-5 p-6">
            <View class="flex-row items-center gap-3">
              <View class="size-8 items-center justify-center rounded-lg border border-border bg-surface-control">
                <Icon name="mdi:book-open-variant-outline" tone="muted-foreground" class="size-4" />
              </View>
              <SectionHeading title={t("settings.dictionary.api.title")} />
            </View>
            <Settings
              binding={{
                enabled: true,
                configured: true,
                credentialRef: null,
                config: config(),
              }}
              savedBinding={{
                enabled: true,
                configured: true,
                credentialRef: null,
                config: config(),
              }}
              compact={false}
              disabled={false}
              savedCredential={false}
              credentialState="unknown"
              credentialDraft={{}}
              host={{ readSavedCredential: async () => null, onDialogOpenChange: () => {} }}
              onChange={(patch) => {
                const next: DictionaryApiConfig = { ...config(), ...patch };
                config.set(next);
                latestDraft.set(`${next.api}|${next.baseUrl}`);
              }}
              onCredentialChange={() => {}}
              onClearCredential={() => {}}
            />
          </Card>
          <Button
            testID="dictionary-api-draft-box"
            variant="ghost"
            size="xs"
            accessibilityLabel="draft status"
            class="self-start"
            onPress={() => {}}
          >
            <Text testID="dictionary-api-draft" class="text-xs text-muted-foreground">
              {`draft:${latestDraft()}`}
            </Text>
          </Button>
        </View>
      </View>
    </If>
  );
}

mount(DictionaryApiSettingsHarness);
