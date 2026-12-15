import { Text } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { HistoryCard, HistorySection } from "../../components/ui/history-list";
import { Icon } from "../../components/ui/icon";
import { Menu, MenuItem } from "../../components/ui/menu";
import { getLanguageLabel } from "../../framework/languages";
import { formatRelativeTime } from "../document-translation/format";
import type { ImageHistoryEntry } from "./history";

interface ImageHistorySectionProps {
  entries: readonly ImageHistoryEntry[];
  onOpen: (entry: ImageHistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

function historyMetadata(entry: ImageHistoryEntry): string {
  return t("imageTranslation.history.meta", {
    ocr: entry.ocrChannelLabel,
    source: getLanguageLabel(entry.sourceLanguage),
    target: getLanguageLabel(entry.targetLanguage),
    preset: entry.presetName,
    time: formatRelativeTime(entry.translatedAt),
  });
}

/** Recent image comparisons as single cards; a row only reopens local artifacts. */
export function ImageHistorySection(props: ImageHistorySectionProps) {
  const countLabel = () => {
    const count = props.entries.length;
    return count === 1
      ? t("imageTranslation.history.countOne")
      : t("imageTranslation.history.countMany", { count });
  };

  return (
    <If when={props.entries.length > 0}>
      <HistorySection
        testID="image-history-section"
        title={t("imageTranslation.history.title")}
        countTestID="image-history-count"
        countLabel={countLabel()}
        clearTestID="image-history-clear"
        clearLabel={t("imageTranslation.history.clear")}
        onClear={() => props.onClear()}
      >
        <Each of={props.entries} key={(entry) => entry.id}>
          {(entry) => (
            <HistoryCard
              testID={`image-history-item-${entry().id}`}
              icon="mdi:image-outline"
              title={entry().fileName}
              metadata={historyMetadata(entry())}
            >
              <Button
                testID={`image-history-open-${entry().id}`}
                variant="outline"
                size="sm"
                accessibilityLabel={`${t("imageTranslation.history.view")}: ${entry().fileName}`}
                onPress={() => props.onOpen(entry())}
              >
                <Icon name="mdi:compare" tone="foreground" class="size-3.5 shrink-0" />
                <Text class="text-sm font-medium text-foreground">
                  {t("imageTranslation.history.view")}
                </Text>
              </Button>
              <Menu
                align="end"
                placement="bottom"
                popupClass="w-44"
                trigger={
                  <Button
                    testID={`image-history-menu-${entry().id}`}
                    variant="ghost"
                    size="icon-sm"
                    accessibilityLabel={t("imageTranslation.history.moreActions", {
                      name: entry().fileName,
                    })}
                    tooltip={t("imageTranslation.history.moreActions", {
                      name: entry().fileName,
                    })}
                  >
                    <Icon name="mdi:dots-horizontal" tone="muted-foreground" class="size-4" />
                  </Button>
                }
              >
                <MenuItem
                  testID={`image-history-remove-${entry().id}`}
                  label={t("imageTranslation.history.remove")}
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
