import { Text } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { HistoryCard, HistorySection } from "../../components/ui/history-list";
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

/** Recent saved document translations, rendered only when at least one entry exists. */
export function DocumentHistorySection(props: DocumentHistorySectionProps) {
  const countLabel = () => {
    const count = props.entries.length;
    return count === 1
      ? t("documentTranslation.history.countOne")
      : t("documentTranslation.history.countMany", { count });
  };

  return (
    <If when={props.entries.length > 0}>
      <HistorySection
        testID="document-history-section"
        title={t("documentTranslation.history.title")}
        countTestID="document-history-count"
        countLabel={countLabel()}
        clearTestID="document-history-clear"
        clearLabel={t("documentTranslation.history.clear")}
        onClear={() => props.onClear()}
      >
        <Each of={props.entries} key={(entry) => entry.id}>
          {(entry) => (
            <HistoryCard
              testID={`document-history-item-${entry().id}`}
              icon={documentFileIconName(entry().fileName)}
              title={entry().fileName}
              metadata={historyMetadata(entry())}
              tooltip={buildTooltip(entry().savedPath, "top", { align: "start" })}
            >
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
            </HistoryCard>
          )}
        </Each>
      </HistorySection>
    </If>
  );
}
