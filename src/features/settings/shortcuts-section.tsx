import { cleanup, effect, openUrl, signal, Text, View, type ViewRef } from "nsh";
import { t } from "nsh/i18n";
import { Badge } from "../../components/ui/badge";
import { Button, KeyboardButton } from "../../components/ui/button";
import { Card, SectionHeading } from "../../components/ui/card";
import { Icon } from "../../components/ui/icon";
import { Switch } from "../../components/ui/switch";
import { canUseDoubleCopy } from "../../platform/quick-translate";
import {
  SYSTEM_PERMISSION_PANES,
  requestSystemPermission,
  systemPermissionState,
  usesSystemPermission,
  type SystemPermission,
  type SystemPermissionState,
} from "../../platform/system-permissions";
import {
  requestSelectionPermission,
  selectionPermission,
  usesAppleSelectionPermission,
  type SelectionPermission,
} from "../../platform/selection-text";
import {
  doubleCopyEnabled,
  doubleCopyError,
  selectDoubleCopy,
} from "../quick-translate/preferences";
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
import {
  defaultTranslationShortcut,
  formatShortcut,
  recordQuickTranslateShortcut,
  TRANSLATION_SHORTCUTS,
  usesAppleKeys,
  type TranslationShortcutId,
  type TranslationShortcutSetting,
  type TranslationShortcutSettings,
} from "./shortcuts";

const RECORDING_CAPTURE_KEYS = ["escape"] as const;
const SHORTCUT_IDS = Object.keys(TRANSLATION_SHORTCUTS) as TranslationShortcutId[];

function ShortcutRow(props: {
  id: TranslationShortcutId;
  platformOs: string;
  setting: TranslationShortcutSetting;
}) {
  const error = signal<Awaited<ReturnType<TranslationShortcutSetting["save"]>>>(null);
  const recording = () => props.setting.recording();
  const chord = () => props.setting.shortcut();
  const definition = () => TRANSLATION_SHORTCUTS[props.id];
  const defaultChord = () => defaultTranslationShortcut(props.id, props.platformOs);
  const label = () => t(definition().labelKey);
  const testID = () => `settings-${props.id}-shortcut`;
  const editLabel = () => t("settings.shortcuts.edit", { action: label() });
  const clearLabel = () => t("settings.shortcuts.clear", { action: label() });
  const resetLabel = () => t("settings.shortcuts.reset", { action: label() });
  let editButton: ViewRef | undefined;

  const cancelRecording = () => {
    props.setting.setRecording(false);
    if (error() === "invalid") error.set(null);
  };
  cleanup(cancelRecording);

  const save = async (value: string | null, restoreFocus = false) => {
    if (props.setting.busy()) return;
    error.set(null);
    props.setting.setRecording(false);
    const result = await props.setting.save(value);
    error.set(result);
    if (restoreFocus && !result) editButton?.focus();
  };
  const alert = () => error() ?? (props.setting.unavailable() ? "inactive" : null);
  const alertMessage = () => {
    const current = alert();
    if (current === null) return null;
    if (current === "invalid" && usesAppleKeys(props.platformOs)) {
      return t("settings.shortcuts.invalidMacos");
    }
    return t(`settings.shortcuts.${current}`);
  };

  return (
    <View class="gap-2" testID={`${testID()}-row`}>
      <View class="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <SectionHeading title={label()} class="w-1/3 min-w-32" />
        <View class="flex-1 basis-36 flex-row flex-wrap items-center gap-1">
          <If when={!recording()}>
            <If when={chord() !== null}>
              <Badge testID={testID()} label={formatShortcut(chord()!, props.platformOs)} />
            </If>
            <If when={chord() === null}>
              <Text testID={`${testID()}-unassigned`} class="text-sm text-muted-foreground">
                {t("settings.shortcuts.unassigned")}
              </Text>
            </If>
          </If>
          <KeyboardButton
            testID={`${testID()}-record`}
            ref={(node) => {
              editButton = node;
            }}
            size={recording() ? "sm" : "icon-sm"}
            variant={recording() ? "outline" : "ghost"}
            label={recording() ? t("settings.shortcuts.pressShortcut") : undefined}
            accessibilityLabel={recording() ? t("settings.shortcuts.pressShortcut") : editLabel()}
            tooltip={recording() ? undefined : editLabel()}
            selected={recording()}
            disabled={props.setting.busy()}
            captureKeys={recording() ? RECORDING_CAPTURE_KEYS : "none"}
            onPress={() => {
              if (recording() || props.setting.busy()) return;
              error.set(null);
              props.setting.setRecording(true);
              editButton?.focus();
            }}
            onBlur={cancelRecording}
            onKeyUp={(event) => {
              // NSH can route Escape down to its navigation command before raw key handlers.
              if (recording() && event.key === "Escape") cancelRecording();
            }}
            onKeyDown={(event) => {
              if (!recording() || event.key === "Escape") return;
              const next = recordQuickTranslateShortcut(event);
              if (next === null) error.set("invalid");
              else if (next !== undefined) void save(next);
            }}
          >
            <If when={!recording()}>
              <Icon name="edit" tone="muted-foreground" />
            </If>
          </KeyboardButton>
          <If when={recording()}>
            {/* Esc cancels from the recorder. Tab must skip this transient pointer action. */}
            <KeyboardButton
              testID={`${testID()}-cancel`}
              focusable={false}
              size="sm"
              variant="ghost"
              label={t("common.cancel")}
              onPress={() => {
                cancelRecording();
                editButton?.focus();
              }}
            />
          </If>
        </View>
        <If when={!recording()}>
          <View class="w-16 shrink-0 flex-row items-center justify-end gap-1">
            <If when={chord() !== null}>
              <Button
                testID={`${testID()}-clear`}
                size="icon-sm"
                variant="ghost"
                accessibilityLabel={clearLabel()}
                tooltip={clearLabel()}
                disabled={props.setting.busy()}
                onPress={() => void save(null, true)}
              >
                <Icon name="delete" tone="muted-foreground" />
              </Button>
            </If>
            <If when={chord() !== defaultChord()}>
              <Button
                testID={`${testID()}-reset`}
                size="icon-sm"
                variant="ghost"
                accessibilityLabel={resetLabel()}
                tooltip={resetLabel()}
                disabled={props.setting.busy()}
                onPress={() => void save(defaultChord(), true)}
              >
                <Icon name="refresh" tone="muted-foreground" />
              </Button>
            </If>
          </View>
        </If>
      </View>
      <If when={recording()}>
        <Text class="text-xs text-muted-foreground">{t("settings.shortcuts.recordingHint")}</Text>
      </If>
      <If when={alertMessage() !== null}>
        <Text testID={`${testID()}-error`} role="alert" class="text-sm text-destructive">
          {alertMessage()}
        </Text>
      </If>
    </View>
  );
}

/** The system's grant the Accessibility read needs; there is nothing to decide once it is on. */
function SelectionPermissionCard() {
  const permission = signal<SelectionPermission | null>(null);

  effect(() => {
    let live = true;
    void selectionPermission().then((state) => {
      if (live) permission.set(state);
    });
    return () => {
      live = false;
    };
  });

  const openSettings = () => {
    // The request adds the app to the pane's list, so the user only has to switch it on.
    void requestSelectionPermission().then((state) => permission.set(state));
    void openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
  };

  return (
    <If when={permission() === "denied"}>
      <Card testID="settings-selection-permission-card" class="gap-3 p-4">
        <Text testID="settings-selection-permission-denied" class="text-sm">
          {t("settings.selectionPermission.denied")}
        </Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <Button
            testID="settings-selection-permission-open"
            size="sm"
            variant="outline"
            label={t("settings.selectionPermission.open")}
            onPress={openSettings}
          />
          <Button
            testID="settings-selection-permission-recheck"
            size="sm"
            variant="ghost"
            label={t("settings.selectionPermission.recheck")}
            onPress={() => void selectionPermission().then((state) => permission.set(state))}
          />
        </View>
      </Card>
    </If>
  );
}

/** The grants the capture and event features need; a granted row leaves the list. */
function SystemPermissionCard(props: { platformOs: string }) {
  const [recording, monitoring] = [
    signal<SystemPermissionState | null>(null),
    signal<SystemPermissionState | null>(null),
  ];
  const states: Record<SystemPermission, () => SystemPermissionState | null> = {
    screenRecording: () => recording(),
    inputMonitoring: () => monitoring(),
  };
  const setters: Record<SystemPermission, (state: SystemPermissionState) => void> = {
    screenRecording: (state) => recording.set(state),
    inputMonitoring: (state) => monitoring.set(state),
  };
  const denied = (permission: SystemPermission) =>
    usesSystemPermission(props.platformOs) && states[permission]() === "denied";

  effect(() => {
    if (!usesSystemPermission(props.platformOs)) return;
    let live = true;
    for (const permission of ["screenRecording", "inputMonitoring"] as const) {
      void systemPermissionState(permission).then((state) => {
        if (live) setters[permission](state);
      });
    }
    return () => {
      live = false;
    };
  });

  const open = (permission: SystemPermission) => {
    void requestSystemPermission(permission).then((state) => setters[permission](state));
    void openUrl(SYSTEM_PERMISSION_PANES[permission]);
  };
  const recheck = (permission: SystemPermission) => {
    void systemPermissionState(permission).then((state) => setters[permission](state));
  };

  return (
    <>
      <Each of={["screenRecording", "inputMonitoring"] as const} key={(permission) => permission}>
        {(permission) => (
          <If when={denied(permission())}>
            <Card testID={`settings-${permission()}-permission-card`} class="gap-3 p-4">
              <Text testID={`settings-${permission()}-permission-denied`} class="text-sm">
                {t(`settings.systemPermissions.${permission()}`)}
              </Text>
              <View class="flex-row flex-wrap items-center gap-2">
                <Button
                  testID={`settings-${permission()}-permission-open`}
                  size="sm"
                  variant="outline"
                  label={t("settings.systemPermissions.open")}
                  onPress={() => open(permission())}
                />
                <Button
                  testID={`settings-${permission()}-permission-recheck`}
                  size="sm"
                  variant="ghost"
                  label={t("settings.systemPermissions.recheck")}
                  onPress={() => recheck(permission())}
                />
              </View>
            </Card>
          </If>
        )}
      </Each>
    </>
  );
}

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

export function ShortcutsSection(props: {
  compact: boolean;
  platformOs: string;
  shortcuts?: TranslationShortcutSettings;
}) {
  // A shortcut row exists only for the actions the platform can run.
  const offeredShortcuts = () =>
    SHORTCUT_IDS.filter((id) => (props.shortcuts?.[id] === undefined ? false : true));

  return (
    <>
      <If when={offeredShortcuts().length > 0}>
        <Card
          testID="settings-translation-shortcuts-card"
          class={props.compact ? "gap-3 p-5" : "gap-4 p-6"}
        >
          <Each of={offeredShortcuts()} key={(id) => id}>
            {(id, index) => (
              <>
                <If when={index() > 0}>
                  <View class="h-px bg-border" />
                </If>
                <ShortcutRow
                  id={id()}
                  platformOs={props.platformOs}
                  setting={props.shortcuts![id()]!}
                />
              </>
            )}
          </Each>
        </Card>
      </If>
      <If when={usesAppleSelectionPermission(props.platformOs)}>
        <SelectionPermissionCard />
      </If>
      <SystemPermissionCard platformOs={props.platformOs} />
      <If when={canUseDoubleCopy(props.platformOs)}>
        <Card testID="settings-copy-card" class={props.compact ? "gap-2 p-2" : "gap-2 p-3"}>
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
                class="px-3 pb-1 text-sm text-destructive"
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
                class="px-3 text-sm text-destructive"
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
                class="px-3 text-sm text-destructive"
              >
                {selectionHintError() ?? ""}
              </Text>
            </If>
          </View>
        </Card>
      </If>
      <If when={offeredShortcuts().length === 0}>
        <Card class={props.compact ? "p-4" : "p-6"}>
          <Text testID="settings-shortcuts-unavailable" class="text-sm text-muted-foreground">
            {t("settings.shortcuts.unavailableOnPlatform")}
          </Text>
        </Card>
      </If>
    </>
  );
}
