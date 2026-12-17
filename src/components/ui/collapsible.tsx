import type { JSX } from "nsh";
import { Collapsible as BaseCollapsible } from "nsh/base";

interface CollapsibleProps {
  open: boolean;
  reveal?: boolean;
  content?: JSX.Element;
  class?: string;
  children?: JSX.Element;
}

/** Expandable disclosure region built over nsh/base Collapsible. */
export function Collapsible(props: CollapsibleProps) {
  return (
    <BaseCollapsible
      open={props.open}
      reveal={props.reveal ?? true}
      content={props.content}
      class={props.class}
    >
      {props.children}
    </BaseCollapsible>
  );
}
