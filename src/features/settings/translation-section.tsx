import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Card, SectionHeading } from "../../components/ui/card";
import { Switch } from "../../components/ui/switch";
import { canUseDoubleCopy } from "../../platform/quick-translate";
import {
  doubleCopyEnabled,
  doubleCopyError,
  selectDoubleCopy,
} from "../quick-translate/preferences";
import { QuickTranslateWindowCard } from "./quick-translate-section";
import {
  selectSelectionCopy,
  selectionCopyEnabled,
  selectionCopySaveFailed,
  selectionCopySaving,
} from "./selection-copy";
import {
  selectSelectionHint,
  selectionHintEnabled,
  selectionHintError,
  selectionHintSaving,
} from "./selection-hint";

/** The double-copy copy names the chord the platform listens for. */
function doubleCopyLabel(
  os: string,
): "settings.doubleCopy.label" | "settings.doubleCopy.labelMacos" {
  return os === "macos" ? "settings.doubleCopy.labelMacos" : "settings.doubleCopy.label";
}

function doubleCopyDescription(
  os: string,
): "settings.doubleCopy.description" | "settings.doubleCopy.descriptionMacos" {
  return os === "macos"
    ? "settings.doubleCopy.descriptionMacos"
    : "settings.doubleCopy.description";
}

/** Selection and copy triggers that bring text into translation. */
function TranslationCaptureCard(props: { compact: boolean; platformOs: string }) {
  return (
    <Card testID="settings-copy-card" class={props.compact ? "gap-2 p-2" : "gap-2 p-3"}>
      <SectionHeading title={t("settings.translation.captureTitle")} class="px-3 pt-1 pb-1" />
      <View class="gap-2">
        <Switch
          testID="settings-double-copy-switch"
          labelTestID="settings-double-copy-label"
          label={t(doubleCopyLabel(props.platformOs))}
          tooltip={t(doubleCopyDescription(props.platformOs))}
          checked={doubleCopyEnabled()}
          onChange={(checked) => void selectDoubleCopy(checked)}
        />
        <If when={doubleCopyError() !== null}>
          <Text
            testID="settings-double-copy-error"
            role="alert"
            class="px-3 pb-1 text-sm text-destructive-ink"
          >
            {doubleCopyError()}
          </Text>
        </If>
      </View>
      <View class="mx-3 h-px bg-border" />
      <View class="gap-2">
        <Switch
          testID="settings-selection-copy-switch"
          labelTestID="settings-selection-copy-label"
          label={t("settings.selectionCopy.label")}
          tooltip={t("settings.selectionCopy.description")}
          checked={selectionCopyEnabled()}
          disabled={selectionCopySaving()}
          onChange={(checked) => void selectSelectionCopy(checked)}
        />
        <If when={selectionCopySaveFailed()}>
          <Text
            testID="settings-selection-copy-error"
            role="alert"
            class="px-3 text-sm text-destructive-ink"
          >
            {t("settings.selectionCopy.saveError")}
          </Text>
        </If>
      </View>
      <View class="mx-3 h-px bg-border" />
      <View class="gap-2">
        <Switch
          testID="settings-selection-hint-switch"
          labelTestID="settings-selection-hint-label"
          label={t("settings.selectionHint.label")}
          tooltip={t("settings.selectionHint.description")}
          checked={selectionHintEnabled()}
          disabled={selectionHintSaving()}
          onChange={(checked) => void selectSelectionHint(checked)}
        />
        <If when={selectionHintError() !== null}>
          <Text
            testID="settings-selection-hint-error"
            role="alert"
            class="px-3 text-sm text-destructive-ink"
          >
            {selectionHintError() ?? ""}
          </Text>
        </If>
      </View>
    </Card>
  );
}

/** Settings → Translation: the Quick Translate window and the selection/copy triggers. */
export function TranslationSection(props: {
  compact: boolean;
  platformOs: string;
  onManageModels?: () => void;
}) {
  return (
    <View class={props.compact ? "gap-4" : "gap-5"}>
      <QuickTranslateWindowCard
        compact={props.compact}
        platformOs={props.platformOs}
        onManageModels={props.onManageModels}
      />
      <If when={canUseDoubleCopy(props.platformOs)}>
        <TranslationCaptureCard compact={props.compact} platformOs={props.platformOs} />
      </If>
    </View>
  );
}
