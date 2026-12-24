import { Text } from "nsh";
import { t } from "nsh/i18n";
import { Button } from "../../components/ui/button";
import { Icon } from "../../components/ui/icon";

export type CardAnkiState =
  | { status: "idle" }
  | { status: "adding" }
  | { status: "added" }
  | { status: "error"; message: string };

function addLabel(destination: string | null | undefined): string {
  return destination
    ? t("quickTranslate.addToDestination", { destination })
    : t("quickTranslate.ankiAdd");
}

function addedLabel(destination: string | null | undefined): string {
  return destination
    ? t("quickTranslate.addedToDestination", { destination })
    : t("quickTranslate.ankiAdded");
}

/** The collection control names the selected destination rather than assuming Anki. */
export function AnkiAddButton(props: {
  testID: string;
  anki: CardAnkiState;
  destination?: string | null;
  onPress: () => void;
}) {
  const tooltip = () =>
    props.anki.status === "added"
      ? addedLabel(props.destination)
      : props.anki.status === "adding"
        ? t("quickTranslate.ankiAdding")
        : addLabel(props.destination);

  return (
    <Button
      testID={props.testID}
      size="icon-xs"
      variant="ghost"
      tooltip={tooltip()}
      accessibilityLabel={tooltip()}
      onPress={props.onPress}
    >
      <Icon
        name={props.anki.status === "added" ? "mdi:check" : "mdi:share-variant-outline"}
        tone={props.anki.status === "added" ? "success" : "muted-foreground"}
        class="size-3.5"
      />
    </Button>
  );
}

export function AnkiStatusText(props: {
  testID: string;
  anki: CardAnkiState;
  destination?: string | null;
  class?: string;
}) {
  const message = () => {
    if (props.anki.status === "adding") return t("quickTranslate.ankiAdding");
    if (props.anki.status === "added") return addedLabel(props.destination);
    if (props.anki.status === "error") return props.anki.message;
    return "";
  };

  return (
    <If when={props.anki.status !== "idle"}>
      <Text
        testID={props.testID}
        role={props.anki.status === "error" ? "alert" : undefined}
        class={`text-xs ${props.anki.status === "error" ? "text-destructive-ink" : "text-muted-foreground"} ${props.class ?? ""}`}
      >
        {message()}
      </Text>
    </If>
  );
}
