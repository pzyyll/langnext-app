import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";
import { Menu, MenuItem } from "../../components/ui/menu";
import { buildTooltip } from "../../components/ui/tooltip";
import { getLanguageLabel } from "../../framework/languages";
import {
  documentFileIconName,
  formatCharacterCount,
  formatFileSize,
  formatRelativeTime,
} from "./format";
import type { DocumentHistoryEntry } from "./history";

interface DocumentHistorySectionProps {
  entries: readonly DocumentHistoryEntry[];
  onOpenFile: (entry: DocumentHistoryEntry) => void;
  onOpenFolder: (entry: DocumentHistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function historyMetadata(entry: DocumentHistoryEntry): string {
  const source = getLanguageLabel(entry.sourceLanguage);
  const target = getLanguageLabel(entry.targetLanguage);
  const time = formatRelativeTime(entry.translatedAt);
  if (entry.billedCharacters !== null) {
    return t("documentTranslation.history.metaWithBilled", {
      source,
      target,
      billed: formatCharacterCount(entry.billedCharacters),
      time,
    });
  }
  return t("documentTranslation.history.metaWithSize", {
    source,
    target,
    size: formatFileSize(entry.fileBytes),
    time,
  });
}

/** Recent saved document translations with direct file launch and folder/remove commands. */
export function DocumentHistorySection(props: DocumentHistorySectionProps) {
  const countLabel = () => {
    const count = props.entries.length;
    return count === 1
      ? t("documentTranslation.history.countOne")
      : t("documentTranslation.history.countMany", { count });
  };

  return (
    <View testID="document-history-section" class="gap-3">
      <View class="flex-row items-center justify-between gap-3">
        <Text role="header" class="text-base font-semibold text-foreground">
          {t("documentTranslation.history.title")}
        </Text>
        <View class="flex-row items-center gap-2">
          <Text testID="document-history-count" class="text-xs tabular-nums text-muted-foreground">
            {countLabel()}
          </Text>
          <If when={props.entries.length > 0}>
            <Button
              testID="document-history-clear"
              variant="ghost"
              size="xs"
              label={t("documentTranslation.history.clear")}
              accessibilityLabel={t("documentTranslation.history.clear")}
              onPress={() => props.onClear()}
            />
          </If>
        </View>
      </View>

      <If
        when={props.entries.length > 0}
        else={
          <View
            testID="document-history-empty"
            class="rounded-xl border border-border bg-surface-subtle px-4 py-4"
          >
            <Text class="text-center text-xs text-muted-foreground">
              {t("documentTranslation.history.empty")}
            </Text>
          </View>
        }
      >
        <View class="gap-2.5">
          <Each of={props.entries} key={(entry) => entry.id}>
            {(entry) => (
              <View
                testID={`document-history-item-${entry().id}`}
                class="flex-row items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 shadow-control"
              >
                <View class="size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft">
                  <Icon name={documentFileIconName(entry().fileName)} tone="brand" class="size-5" />
                </View>

                <View
                  class="min-w-0 flex-1 gap-0.5"
                  tooltip={buildTooltip(entry().savedPath, "top", { align: "start" })}
                >
                  <Text class="truncate text-sm font-medium text-foreground">
                    {entry().fileName}
                  </Text>
                  <Text class="truncate text-xs tabular-nums text-muted-foreground">
                    {historyMetadata(entry())}
                  </Text>
                </View>

                <View class="shrink-0 flex-row items-center gap-1.5">
                  <Button
                    testID={`document-history-open-${entry().id}`}
                    variant="outline"
                    size="sm"
                    accessibilityLabel={`${t("documentTranslation.openResult")}: ${entry().fileName}`}
                    onPress={() => props.onOpenFile(entry())}
                  >
                    <Icon name="mdi:download-outline" tone="foreground" class="size-3.5 shrink-0" />
                    <Text class="text-sm font-medium text-foreground">
                      {t("documentTranslation.openResult")}
                    </Text>
                  </Button>
                  <Menu
                    align="end"
                    placement="bottom"
                    popupClass="w-44"
                    trigger={
                      <Button
                        testID={`document-history-menu-${entry().id}`}
                        variant="ghost"
                        size="icon-sm"
                        accessibilityLabel={t("documentTranslation.history.moreActions", {
                          name: entry().fileName,
                        })}
                        tooltip={t("documentTranslation.history.moreActions", {
                          name: entry().fileName,
                        })}
                      >
                        <Icon name="mdi:dots-horizontal" tone="muted-foreground" class="size-4" />
                      </Button>
                    }
                  >
                    <MenuItem
                      testID={`document-history-folder-${entry().id}`}
                      label={t("documentTranslation.showInFolder")}
                      leading={
                        <Icon
                          name="mdi:folder-outline"
                          tone="muted-foreground"
                          class="size-4 shrink-0"
                        />
                      }
                      onSelect={() => props.onOpenFolder(entry())}
                    />
                    <MenuItem
                      testID={`document-history-remove-${entry().id}`}
                      label={t("documentTranslation.history.remove")}
                      leading={
                        <Icon
                          name="mdi:delete-outline"
                          tone="muted-foreground"
                          class="size-4 shrink-0"
                        />
                      }
                      onSelect={() => props.onRemove(entry().id)}
                    />
                  </Menu>
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
