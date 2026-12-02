// ABOUTME: Unified local dictionary import card with browse menu, smart path input, and drop zone.
import { signal, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { basename } from "path";
import { motion } from "../../../components/motion";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Icon } from "../../../components/ui/icon";
import { Input } from "../../../components/ui/input";
import { Menu, MenuItem } from "../../../components/ui/menu";
import { buildTooltip } from "../../../components/ui/tooltip";

export type LocalPathKind = "folder" | "file";

export interface LocalSourceItem {
  kind: LocalPathKind;
  path: string;
}

interface LocalImportCardProps {
  items: LocalSourceItem[];
  draft: string;
  disabled: boolean;
  canBrowse: boolean;
  canOpenFolder: boolean;
  picking: LocalPathKind | null;
  metadata: (kind: LocalPathKind, path: string) => string | undefined;
  onDraftChange: (value: string) => void;
  onAdd: () => void;
  onDropUris: (uris: string[]) => void;
  onBrowse: (kind: LocalPathKind) => void;
  onOpen: (kind: LocalPathKind, path: string) => void;
  onRemove: (kind: LocalPathKind, path: string) => void;
  error?: string | null;
  children?: JSX.Element;
}

export function LocalImportCard(props: LocalImportCardProps) {
  const menuOpen = signal(false);
  const dragging = signal(false);
  let pendingBrowse: LocalPathKind | null = null;

  const showDropCue = () => dragging() && !props.disabled;
  const browseBusy = () => props.disabled || props.picking !== null;

  const chooseBrowse = (kind: LocalPathKind) => {
    pendingBrowse = kind;
    menuOpen.set(false);
  };

  return (
    <View
      testID="settings-dictionary-local-import"
      onFileDragEnter={() => {
        if (!props.disabled) dragging.set(true);
      }}
      onFileDragLeave={() => dragging.set(false)}
      onFileDrop={(event) => {
        dragging.set(false);
        if (!props.disabled && event.uris.length > 0) {
          props.onDropUris(event.uris);
        }
      }}
      class={`gap-3 rounded-xl border p-4 ${motion.navigationFeedback} ${
        showDropCue() ? "border-brand bg-brand-soft/40" : "border-border bg-surface-subtle"
      }`}
    >
      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <View class="min-w-0 flex-1 flex-row items-center gap-3">
          <View class="size-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft">
            <Icon name="mdi:folder-outline" tone="brand" class="size-5" />
          </View>
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="min-w-0 flex-row items-center gap-2">
              <Text role="header" class="min-w-0 shrink text-base font-semibold text-foreground">
                {t("settings.dictionary.local.importTitle")}
              </Text>
              <Badge label={String(props.items.length)} />
            </View>
            <Text class="text-xs text-muted-foreground">
              {t("settings.dictionary.local.importHint")}
            </Text>
          </View>
        </View>
        <If when={props.canBrowse}>
          <Menu
            open={menuOpen()}
            onOpenChange={(open) => {
              if (open && browseBusy()) return;
              menuOpen.set(open);
            }}
            onClose={() => {
              const kind = pendingBrowse;
              pendingBrowse = null;
              if (kind !== null) props.onBrowse(kind);
            }}
            placement="bottom"
            align="end"
            popupClass="min-w-44"
            trigger={
              <Button
                testID="settings-dictionary-local-browse"
                variant="outline"
                size="sm"
                selected={menuOpen()}
                disabled={browseBusy()}
                label={
                  props.picking !== null
                    ? t("settings.dictionary.local.opening")
                    : t("settings.dictionary.local.browse")
                }
              >
                <Icon name="mdi:chevron-down" tone="muted-foreground" class="size-3.5 shrink-0" />
              </Button>
            }
          >
            <MenuItem
              testID="settings-dictionary-local-browse-folder"
              leading={
                <Icon name="mdi:folder-outline" tone="muted-foreground" class="size-4 shrink-0" />
              }
              label={t("settings.dictionary.local.addFolder")}
              onSelect={() => chooseBrowse("folder")}
            />
            <MenuItem
              testID="settings-dictionary-local-browse-file"
              leading={
                <Icon name="mdi:file-outline" tone="muted-foreground" class="size-4 shrink-0" />
              }
              label={t("settings.dictionary.local.addFiles")}
              onSelect={() => chooseBrowse("file")}
            />
          </Menu>
        </If>
      </View>

      <If when={showDropCue()}>
        <View
          testID="settings-dictionary-local-drop-hint"
          class="flex-row items-center justify-center gap-2 rounded-lg border border-dashed border-brand bg-card px-3 py-2"
        >
          <Icon name="mdi:folder-outline" tone="brand" class="size-4 shrink-0" />
          <Text class="text-xs font-medium text-brand">
            {t("settings.dictionary.local.dropHint")}
          </Text>
        </View>
      </If>

      <View class="gap-3 rounded-xl border border-border bg-card p-3">
        <If when={props.items.length > 0}>
          <View class="gap-2">
            <Each of={props.items} key={(item) => `${item.kind}:${item.path}`}>
              {(item) => {
                const kind = () => item().kind;
                const path = () => item().path;
                const folder = () => kind() === "folder";
                const icon = () => (folder() ? "mdi:folder-outline" : "mdi:file-outline");
                const subtitle = () => props.metadata(kind(), path());
                return (
                  <View class="min-w-0 flex-row items-center gap-2 rounded-lg bg-surface-subtle px-2 py-1.5">
                    <Icon name={icon()} tone="muted-foreground" class="size-3.5 shrink-0" />
                    <View class="min-w-0 flex-1 gap-0.5" tooltip={buildTooltip(path(), "top")}>
                      <Text class="truncate font-mono text-xs text-foreground">
                        {folder() ? path() : basename(path().replaceAll("\\", "/"))}
                      </Text>
                      <If when={subtitle() !== undefined}>
                        <Text class="text-xs text-muted-foreground">{subtitle()}</Text>
                      </If>
                    </View>
                    <If when={props.canOpenFolder}>
                      <Button
                        testID={`settings-dictionary-local-open-${kind()}-${path()}`}
                        variant="ghost"
                        size="xs"
                        class="shrink-0"
                        label={t("settings.dictionary.local.openFolder")}
                        accessibilityLabel={t("settings.dictionary.local.openFolderLabel", {
                          path: path(),
                        })}
                        onPress={() => props.onOpen(kind(), path())}
                      />
                    </If>
                    <Button
                      testID={`settings-dictionary-local-remove-${kind()}-${path()}`}
                      variant="destructive-ghost"
                      size="xs"
                      label={t("settings.dictionary.local.remove")}
                      accessibilityLabel={t("settings.dictionary.local.removePath", {
                        path: path(),
                      })}
                      disabled={props.disabled}
                      onPress={() => props.onRemove(kind(), path())}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>

        <View class={`gap-3 ${props.items.length > 0 ? "border-t border-border pt-3" : ""}`}>
          <View class="gap-1.5">
            <View class="flex-row items-center gap-2">
              <Input
                testID="settings-dictionary-local-path-input"
                class="min-w-0 flex-1"
                size="sm"
                value={props.draft}
                placeholder={t("settings.dictionary.local.pathPlaceholder")}
                accessibilityLabel={t("settings.dictionary.local.pathPlaceholder")}
                disabled={props.disabled}
                onChange={(value) => props.onDraftChange(value)}
                onPaste={(event) => {
                  if (!props.disabled && event.uris.length > 0) {
                    props.onDropUris(event.uris);
                  }
                }}
                onSubmit={() => props.onAdd()}
              />
              <Button
                testID="settings-dictionary-local-add"
                variant="secondary"
                size="sm"
                label={t("settings.dictionary.local.add")}
                accessibilityLabel={t("settings.dictionary.local.addPath")}
                disabled={props.disabled}
                onPress={() => props.onAdd()}
              />
            </View>
            <If when={Boolean(props.error)}>
              <Text
                testID="settings-dictionary-local-error"
                role="alert"
                class="text-xs text-destructive"
              >
                {props.error}
              </Text>
            </If>
          </View>
          {props.children}
        </View>
      </View>
    </View>
  );
}
