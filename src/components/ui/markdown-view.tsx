import { Text } from "nsh";
import { TextView } from "nsh/base";

export interface MarkdownViewProps {
  testID?: string;
  text: string;
  class?: string;
}

/** Static, themed Markdown document block for read-only panels and notes. */
export function MarkdownView(props: MarkdownViewProps) {
  return (
    <TextView
      testID={props.testID}
      class={props.class ?? "text-sm leading-relaxed text-card-foreground"}
      markdown={props.text}
      options={{ streaming: false, html: false, math: false }}
      links="open"
      selectable
      classes={{
        heading1: "text-base font-semibold text-foreground",
        heading2: "text-sm font-semibold text-foreground",
        heading3: "text-sm font-medium text-foreground",
        paragraph: "text-sm text-card-foreground",
        code: "font-mono text-xs",
      }}
      renderImage={({ alt }) => <Text>{alt}</Text>}
    />
  );
}
