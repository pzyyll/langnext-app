import { cleanup, effect, openUrl, signal, Text, View, type ViewRef } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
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

/** One system grant: what it allows, whether the system gives it, and how to grant it. */
interface PermissionRow {
  /** The `testID` stem: `settings-<key>-permission-…`. */
  key: string;
  /** The access as the system names it. */
  nameKey: TranslationKey;
  /** What the access unlocks, shown while it is missing. */
  detailKey: TranslationKey;
  state: () => "granted" | "denied" | null;
  open: () => void;
  recheck: () => void;
}

/**
 * The grants macOS asks for, each with its state.
 *
 * A granted access is a status row and nothing else; a missing one adds what it unlocks
 * and the two ways to fix it, so a refusal never fails silently.
 */
function PermissionsCard() {
  const accessibility = signal<SelectionPermission | null>(null);
  const recording = signal<SystemPermissionState | null>(null);
  const monitoring = signal<SystemPermissionState | null>(null);

  effect(() => {
    let live = true;
    for (const [read, set] of [
      [selectionPermission, accessibility.set],
      [() => systemPermissionState("screenRecording"), recording.set],
      [() => systemPermissionState("inputMonitoring"), monitoring.set],
    ] as const) {
      void read().then((state) => {
        if (live) set(state);
      });
    }
    return () => {
      live = false;
    };
  });

  const rows = (): PermissionRow[] => [
    {
      key: "selection",
      nameKey: "settings.permissions.accessibility",
      detailKey: "settings.selectionPermission.denied",
      state: () => accessibility(),
      // The request adds the app to the pane's list, so the user only has to switch it on.
      open: () => void requestSelectionPermission().then((state) => accessibility.set(state)),
      recheck: () => void selectionPermission().then((state) => accessibility.set(state)),
    },
    {
      key: "screenRecording",
      nameKey: "settings.permissions.screenRecording",
      detailKey: "settings.systemPermissions.screenRecording",
      state: () => recording(),
      open: () =>
        void requestSystemPermission("screenRecording").then((state) => recording.set(state)),
      recheck: () =>
        void systemPermissionState("screenRecording").then((state) => recording.set(state)),
    },
    {
      key: "inputMonitoring",
      nameKey: "settings.permissions.inputMonitoring",
      detailKey: "settings.systemPermissions.inputMonitoring",
      state: () => monitoring(),
      open: () =>
        void requestSystemPermission("inputMonitoring").then((state) => monitoring.set(state)),
      recheck: () =>
        void systemPermissionState("inputMonitoring").then((state) => monitoring.set(state)),
    },
  ];

  const paneOf = (key: string): string | null =>
    key === "selection"
      ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
      : (SYSTEM_PERMISSION_PANES[key as SystemPermission] ?? null);

  return (
    <Card testID="settings-permissions-card" class="gap-3 p-4">
      <Each of={rows()} key={(row) => row.key}>
        {(row) => (
          <>
            <View
              testID={`settings-${row().key}-permission-card`}
              class="flex-row flex-wrap items-center justify-between gap-2"
            >
              <Text class="text-sm font-medium text-card-foreground">{t(row().nameKey)}</Text>
              <If when={row().state() !== null}>
                <Badge
                  testID={`settings-${row().key}-permission-status`}
                  tone={row().state() === "granted" ? "success" : "warning"}
                  dot={true}
                  label={t(
                    row().state() === "granted"
                      ? "settings.permissions.allowed"
                      : "settings.permissions.notAllowed",
                  )}
                />
              </If>
            </View>
            <If when={row().state() === "denied"}>
              <View class="gap-2">
                <Text
                  testID={`settings-${row().key}-permission-denied`}
                  class="text-sm text-muted-foreground"
                >
                  {t(row().detailKey)}
                </Text>
                <View class="flex-row flex-wrap items-center gap-2">
                  <Button
                    testID={`settings-${row().key}-permission-open`}
                    size="sm"
                    variant="outline"
                    label={t("settings.systemPermissions.open")}
                    onPress={() => {
                      row().open();
                      const pane = paneOf(row().key);
                      if (pane !== null) void openUrl(pane);
                    }}
                  />
                  <Button
                    testID={`settings-${row().key}-permission-recheck`}
                    size="sm"
                    variant="ghost"
                    label={t("settings.systemPermissions.recheck")}
                    onPress={() => row().recheck()}
                  />
                </View>
              </View>
            </If>
          </>
        )}
      </Each>
    </Card>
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
      <If when={usesSystemPermission(props.platformOs)}>
        <PermissionsCard />
      </If>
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
