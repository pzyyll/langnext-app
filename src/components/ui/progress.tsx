import type { JSX } from "nsh";
import { Progress as BaseProgress } from "nsh/base";

export function Progress(props: {
  testID?: string;
  value?: number;
  indeterminate?: boolean;
  accessibilityLabel?: string | null;
  children?: JSX.Element;
}) {
  return (
    <BaseProgress
      testID={props.testID}
      value={props.value ?? 0}
      indeterminate={props.indeterminate}
      accessibilityLabel={props.accessibilityLabel}
      class="w-full gap-1.5"
      trackClass="h-2 w-full overflow-hidden rounded-full bg-muted"
      indicatorClass={`h-full rounded-full bg-primary ${props.indeterminate ? "w-1/3" : ""}`}
    >
      {props.children}
    </BaseProgress>
  );
}
