import { Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { basename } from "path";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Icon } from "../../../components/ui/icon";
import { Input } from "../../../components/ui/input";
import { buildTooltip } from "../../../components/ui/tooltip";

export type LocalPathKind = "folder" | "file";

interface LocalImportCardProps {
  kind: LocalPathKind;
  sideBySide: boolean;
  paths: string[];
  draft: string;
  disabled: boolean;
  canBrowse: boolean;
  picking: LocalPathKind | null;
  metadata: (path: string) => string | undefined;
  onDraftChange: (value: string) => void;
  onAdd: () => void;
  onBrowse: () => void;
  onRemove: (path: string) => void;
  children?: JSX.Element;
}

export function LocalImportCard(props: LocalImportCardProps) {
  const folder = () => props.kind === "folder";
  const icon = () => (folder() ? "mdi:folder-outline" : "mdi:file-outline");
  const inputLabel = () =>
    t(folder() ? "settings.dictionary.local.folderPath" : "settings.dictionary.local.filePath");

  return (
    <View
      testID={`settings-dictionary-local-import-${props.kind}`}
      class={`min-w-0 gap-3 rounded-xl border border-border bg-card p-3 ${props.sideBySide ? "flex-1" : "shrink-0"}`}
    >
      <View class="flex-row flex-wrap items-center justify-between gap-2">
        <View class="min-w-0 shrink flex-row items-center gap-2">
          <Icon name={icon()} tone="brand" class="size-4 shrink-0" />
          <Text role="header" class="min-w-0 shrink text-sm font-semibold text-foreground">
            {t(folder() ? "settings.dictionary.local.folders" : "settings.dictionary.local.files")}
          </Text>
          <Badge label={String(props.paths.length)} />
        </View>
        <If when={props.canBrowse}>
          <Button
            testID={`settings-dictionary-local-browse-${props.kind}`}
            variant="brand-ghost"
            size="xs"
            label={
              props.picking === props.kind
                ? t("settings.dictionary.local.opening")
                : t(
                    folder()
                      ? "settings.dictionary.local.addFolder"
                      : "settings.dictionary.local.addFiles",
                  )
            }
            disabled={props.disabled || props.picking !== null}
            onPress={() => props.onBrowse()}
          />
        </If>
      </View>
      {props.children}
      <If when={props.paths.length > 0}>
        <View class="gap-2 border-t border-border pt-3">
          <Each of={props.paths} key={(path) => path}>
            {(path) => (
              <View class="min-w-0 flex-row items-center gap-2 rounded-lg bg-surface-subtle px-2 py-1.5">
                <Icon name={icon()} tone="muted-foreground" class="size-3.5 shrink-0" />
                <View class="min-w-0 flex-1 gap-0.5" tooltip={buildTooltip(path(), "top")}>
                  <Text class="truncate font-mono text-xs text-foreground">
                    {folder() ? path() : basename(path().replaceAll("\\", "/"))}
                  </Text>
                  <If when={props.metadata(path()) !== undefined}>
                    <Text class="text-xs text-muted-foreground">{props.metadata(path())}</Text>
                  </If>
                </View>
                <Button
                  testID={`settings-dictionary-local-remove-${props.kind}-${path()}`}
                  variant="destructive-ghost"
                  size="xs"
                  label={t("settings.dictionary.local.remove")}
                  accessibilityLabel={t("settings.dictionary.local.removePath", { path: path() })}
                  disabled={props.disabled}
                  onPress={() => props.onRemove(path())}
                />
              </View>
            )}
          </Each>
        </View>
      </If>
      <View class="flex-row items-center gap-2">
        <Input
          testID={`settings-dictionary-local-${props.kind}-input`}
          class="min-w-0 flex-1"
          size="sm"
          value={props.draft}
          placeholder={inputLabel()}
          accessibilityLabel={inputLabel()}
          disabled={props.disabled}
          onChange={(value) => props.onDraftChange(value)}
          onSubmit={() => props.onAdd()}
        />
        <Button
          testID={`settings-dictionary-local-add-${props.kind}`}
          variant="secondary"
          size="sm"
          label={t("settings.dictionary.local.add")}
          accessibilityLabel={t(
            folder()
              ? "settings.dictionary.local.addFolderPath"
              : "settings.dictionary.local.addFilePath",
          )}
          disabled={props.disabled}
          onPress={() => props.onAdd()}
        />
      </View>
    </View>
  );
}
