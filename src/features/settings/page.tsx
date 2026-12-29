import { platform, Scroll, signal, Text, View } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import { contentBodyClass, isCompactPageLayout } from "../../components/layout/page-surface";
import { Radio, RadioGroup } from "nsh/base";
import { SplitPane } from "../../components/layout/split-pane";
import { motion } from "../../components/motion";
import { Button } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Select, type SelectItem } from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { canOpenLogsFolder, openLogsFolder } from "../../platform/logs";
import { logLevel, type LogLevel } from "../../services/log";
import { BUNDLED_FONTS } from "../../fonts";
import { appearance, appearanceError, selectAppearance, type Appearance } from "./appearance";
import { fontError, fontPreference, installedFonts, selectFont, SYSTEM_FONT } from "./font";
import { language, languageError, selectLanguage, type LanguagePreference } from "./language";
import { createLaunchAtLoginSetting } from "./launch-at-login";
import { logLevelError, selectLogLevel } from "./log-level";
import { ShortcutsSection } from "./shortcuts-section";
import type { TranslationShortcutSettings } from "./shortcuts";
import { selectSilentLaunch, silentLaunch, silentLaunchError } from "./silent-launch";
import { selectTransparency, transparency, transparencyError } from "./transparency";
import { TranslationSection } from "./translation-section";
import { BackupSection } from "./backup-section";

export type SettingsSection = "general" | "appearance" | "shortcuts" | "translation" | "backup";

interface SettingsSectionEntry {
  id: SettingsSection;
  labelKey: TranslationKey;
}

const SETTINGS_SECTIONS: readonly SettingsSectionEntry[] = [
  { id: "general", labelKey: "settings.sections.general" },
  { id: "appearance", labelKey: "settings.sections.appearance" },
  { id: "shortcuts", labelKey: "settings.sections.shortcuts" },
  { id: "translation", labelKey: "settings.sections.translation" },
  { id: "backup", labelKey: "settings.sections.backup" },
];

function sectionLabelKey(section: SettingsSection): TranslationKey {
  return (
    SETTINGS_SECTIONS.find((item) => item.id === section)?.labelKey ?? "settings.sections.general"
  );
}

const selectedSection = signal<SettingsSection>("general");

/** Reactive label key for the active Settings section, shown in the window title bar. */
export function activeSettingsSectionLabelKey(): TranslationKey {
  return sectionLabelKey(selectedSection());
}

interface ChoiceOptionProps {
  testID: string;
  checked: boolean;
  label: string;
  onSelect: () => void;
}

function ChoiceOption(props: ChoiceOptionProps) {
  return (
    <Radio
      testID={props.testID}
      checked={props.checked}
      onChange={() => props.onSelect()}
      class={`flex-1 rounded-lg border border-border bg-surface-subtle p-4 checked:border-primary checked:bg-card hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
    >
      <Text class="text-sm font-medium text-card-foreground">{props.label}</Text>
    </Radio>
  );
}

function ThemeOption(props: { value: Appearance; label: string }) {
  return (
    <ChoiceOption
      testID={`theme-${props.value}`}
      checked={appearance() === props.value}
      label={props.label}
      onSelect={() => void selectAppearance(props.value)}
    />
  );
}

function LanguageOption(props: { value: LanguagePreference; label: string }) {
  return (
    <ChoiceOption
      testID={`language-${props.value}`}
      checked={language() === props.value}
      label={props.label}
      onSelect={() => void selectLanguage(props.value)}
    />
  );
}

/** The font choices: the system font, the app's fonts, then the ones this system has. */
function fontItems(): SelectItem[] {
  const items: SelectItem[] = [{ value: SYSTEM_FONT, title: t("settings.font.system") }];
  for (const font of BUNDLED_FONTS) {
    items.push({
      value: font.family,
      title: t(font.labelKey),
      group: t("settings.font.bundled"),
    });
  }
  for (const family of installedFonts()) {
    items.push({ value: family, title: family, group: t("settings.font.installed") });
  }
  return items;
}

function GeneralSection(props: { compact: boolean; os: string }) {
  const launchAtLogin = createLaunchAtLoginSetting();
  const logsError = signal(false);
  const openLogs = async () => logsError.set(!(await openLogsFolder()));

  return (
    <>
      <Card testID="settings-general-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
        <SectionHeading title={t("settings.language.title")} />
        <RadioGroup accessibilityLabel={t("settings.language.title")} class="flex-row gap-3">
          <LanguageOption value="system" label={t("settings.language.system")} />
          <LanguageOption value="en" label={t("settings.language.en")} />
          <LanguageOption value="zh-CN" label={t("settings.language.zh-CN")} />
        </RadioGroup>
        <If when={languageError() !== null}>
          <Text role="alert" class="text-sm text-destructive-ink">
            {languageError()}
          </Text>
        </If>
      </Card>

      <Card
        testID="settings-general-options-card"
        class={props.compact ? "gap-2 p-2" : "gap-2 p-3"}
      >
        <View class="gap-2">
          <Switch
            testID="settings-launch-at-login-switch"
            label={t("settings.launchAtLogin.label")}
            checked={launchAtLogin.enabled() === true}
            disabled={launchAtLogin.pending() || launchAtLogin.enabled() === null}
            onChange={(checked) => void launchAtLogin.select(checked)}
          />
          <If when={launchAtLogin.error() !== null}>
            <Text
              testID="settings-launch-at-login-error"
              role="alert"
              class="px-3 pb-1 text-sm text-destructive-ink"
            >
              {launchAtLogin.error()}
            </Text>
          </If>
        </View>

        <View class="mx-3 h-px bg-border" />

        <View class="gap-2">
          <Switch
            testID="settings-silent-launch-switch"
            label={t("settings.silentLaunch.label")}
            checked={silentLaunch()}
            onChange={(checked) => void selectSilentLaunch(checked)}
          />
          <If when={silentLaunchError() !== null}>
            <Text
              testID="settings-silent-launch-error"
              role="alert"
              class="px-3 pb-1 text-sm text-destructive-ink"
            >
              {silentLaunchError()}
            </Text>
          </If>
        </View>

        <View class="mx-3 h-px bg-border" />

        <View class="gap-2">
          <View class="flex-row items-center justify-between gap-4 px-3 py-0.5">
            <Text class="text-sm font-medium text-card-foreground">
              {t("settings.logLevel.title")}
            </Text>
            <Select
              testID="settings-log-level"
              size="sm"
              items={[
                { value: "error", title: t("settings.logLevel.error") },
                { value: "warn", title: t("settings.logLevel.warning") },
                { value: "info", title: t("settings.logLevel.info") },
              ]}
              value={logLevel()}
              align="end"
              accessibilityLabel={t("settings.logLevel.title")}
              triggerClass="w-40"
              onChange={(value) => {
                if (value !== null) void selectLogLevel(value as LogLevel);
              }}
            />
          </View>
          <If when={logLevelError() !== null}>
            <Text
              testID="settings-log-level-error"
              role="alert"
              class="px-3 pb-1 text-sm text-destructive-ink"
            >
              {logLevelError()}
            </Text>
          </If>
        </View>

        <If when={canOpenLogsFolder(props.os)}>
          <View class="gap-2">
            <View class="mx-3 h-px bg-border" />
            <View class="gap-2">
              <View class="flex-row items-center justify-between gap-4 px-3 py-0.5">
                <Text class="text-sm font-medium text-card-foreground">
                  {t("settings.logs.label")}
                </Text>
                <Button
                  testID="settings-open-logs"
                  variant="outline"
                  size="sm"
                  label={t("settings.logs.open")}
                  accessibilityLabel={t("settings.logs.openLabel")}
                  onPress={() => void openLogs()}
                />
              </View>
              <If when={logsError()}>
                <Text
                  testID="settings-logs-error"
                  role="alert"
                  class="px-3 pb-1 text-sm text-destructive-ink"
                >
                  {t("settings.logs.error")}
                </Text>
              </If>
            </View>
          </View>
        </If>
      </Card>
    </>
  );
}

function AppearanceSection(props: { compact: boolean }) {
  return (
    <>
      <Card testID="settings-theme-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
        <SectionHeading title={t("settings.theme.title")} />
        <RadioGroup accessibilityLabel={t("settings.theme.title")} class="flex-row gap-3">
          <ThemeOption value="system" label={t("settings.appearance.system")} />
          <ThemeOption value="light" label={t("settings.appearance.light")} />
          <ThemeOption value="dark" label={t("settings.appearance.dark")} />
        </RadioGroup>
        <If when={appearanceError() !== null}>
          <Text role="alert" class="text-sm text-destructive-ink">
            {appearanceError()}
          </Text>
        </If>
      </Card>

      <Card testID="settings-font-card" class={props.compact ? "gap-4 p-4" : "gap-5 p-6"}>
        <SectionHeading title={t("settings.font.title")} />
        <Select
          testID="settings-font"
          items={fontItems()}
          value={fontPreference()}
          class="w-full"
          triggerClass="w-full"
          accessibilityLabel={t("settings.font.title")}
          onChange={(value) => {
            if (value !== null) void selectFont(value);
          }}
        />
        <If when={fontError() !== null}>
          <Text testID="settings-font-error" role="alert" class="text-sm text-destructive-ink">
            {fontError()}
          </Text>
        </If>
      </Card>

      <Card testID="settings-transparency-card" class={props.compact ? "gap-2 p-2" : "gap-2 p-3"}>
        <Switch
          label={t("settings.transparency.label")}
          checked={transparency()}
          onChange={(checked) => void selectTransparency(checked)}
        />
        <If when={transparencyError() !== null}>
          <Text role="alert" class="px-3 pb-1 text-sm text-destructive-ink">
            {transparencyError()}
          </Text>
        </If>
      </Card>
    </>
  );
}

export function SettingsPage(props: {
  platformOs?: string;
  shortcuts?: TranslationShortcutSettings;
  onManageModels?: () => void;
}) {
  const compact = isCompactPageLayout;
  const currentOs = () => props.platformOs ?? platform.os;

  return (
    <SplitPane
      page="settings"
      handleAccessibilityLabel={t("settings.resizeLabel")}
      rail={
        <View testID="settings-rail" class="min-w-0 flex-1 bg-surface-rail">
          <Scroll class="min-h-0 flex-1">
            <View
              role="navigation"
              accessibilityLabel={t("settings.navLabel")}
              class="gap-0.5 px-2.5 py-3"
            >
              <Each of={SETTINGS_SECTIONS} key={(item) => item.id}>
                {(item) => {
                  const isSelected = () => selectedSection() === item().id;
                  return (
                    <Button
                      testID={`settings-nav-${item().id}`}
                      variant="nav"
                      size="nav"
                      selected={isSelected()}
                      label={t(item().labelKey)}
                      onPress={() => selectedSection.set(item().id)}
                      class="w-full"
                    />
                  );
                }}
              </Each>
            </View>
          </Scroll>
        </View>
      }
      detail={
        <View testID="settings-detail" class="min-w-0 flex-1 bg-background">
          <Scroll class="min-h-0 flex-1">
            <View class={contentBodyClass(compact(), "gap-5", "max-w-4xl", "standalone")}>
              <If when={selectedSection() === "general"}>
                <GeneralSection compact={compact()} os={currentOs()} />
              </If>
              <If when={selectedSection() === "appearance"}>
                <AppearanceSection compact={compact()} />
              </If>
              <If when={selectedSection() === "shortcuts"}>
                <ShortcutsSection
                  compact={compact()}
                  platformOs={currentOs()}
                  shortcuts={props.shortcuts}
                />
              </If>
              <If when={selectedSection() === "translation"}>
                <TranslationSection
                  compact={compact()}
                  platformOs={currentOs()}
                  onManageModels={props.onManageModels}
                />
              </If>
              <If when={selectedSection() === "backup"}>
                <BackupSection compact={compact()} />
              </If>
            </View>
          </Scroll>
        </View>
      }
    />
  );
}
