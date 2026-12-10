import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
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

/** Recent image comparisons as one divided list; a row only reopens local artifacts. */
export function ImageHistorySection(props: ImageHistorySectionProps) {
  const countLabel = () => {
    const count = props.entries.length;
    return count === 1
      ? t("imageTranslation.history.countOne")
      : t("imageTranslation.history.countMany", { count });
  };

  return (
    <If when={props.entries.length > 0}>
      <View testID="image-history-section" class="gap-2">
        <View class="flex-row items-center justify-between gap-3 px-1">
          <Text role="header" class="text-sm font-semibold text-foreground">
            {t("imageTranslation.history.title")}
          </Text>
          <View class="flex-row items-center gap-1">
            <Text testID="image-history-count" class="text-xs tabular-nums text-muted-foreground">
              {countLabel()}
            </Text>
            <Button
              testID="image-history-clear"
              variant="ghost"
              size="icon-sm"
              accessibilityLabel={t("imageTranslation.history.clear")}
              tooltip={t("imageTranslation.history.clear")}
              onPress={() => props.onClear()}
            >
              <Icon name="mdi:delete-outline" tone="muted-foreground" class="size-4 shrink-0" />
            </Button>
          </View>
        </View>

        <View class="overflow-hidden rounded-xl border border-border bg-card">
          <Each of={props.entries} key={(entry) => entry.id}>
            {(entry) => (
              <View
                testID={`image-history-item-${entry().id}`}
                class="flex-row items-center justify-between gap-3 border-b border-border/60 px-4 py-3 last:border-b-0"
              >
                <View class="min-w-0 flex-1 flex-row items-center gap-3">
                  <View class="size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft">
                    <Icon name="mdi:image-outline" tone="brand" class="size-4 shrink-0" />
                  </View>
                  <View class="min-w-0 items-start gap-0.5">
                    <Text class="truncate text-sm font-medium text-foreground">
                      {entry().fileName}
                    </Text>
                    <Text class="truncate text-xs text-muted-foreground tabular-nums">
                      {historyMetadata(entry())}
                    </Text>
                  </View>
                </View>

                <View class="shrink-0 flex-row items-center gap-1.5">
                  <Button
                    testID={`image-history-open-${entry().id}`}
                    variant="outline"
                    size="sm"
                    accessibilityLabel={`${t("imageTranslation.history.view")}: ${entry().fileName}`}
                    onPress={() => props.onOpen(entry())}
                  >
                    <Icon name="mdi:compare" tone="brand" class="size-3.5 shrink-0" />
                    <Text class="text-xs font-medium text-foreground">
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
                        accessibilityLabel={t("imageTranslation.history.remove")}
                        tooltip={t("imageTranslation.history.remove")}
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
                </View>
              </View>
            )}
          </Each>
        </View>
      </View>
    </If>
  );
}
