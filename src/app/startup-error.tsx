import { effect, platform, signal, Text, untracked, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Button } from "../components/ui/button";
import { ConfigurationRecoveryError } from "../features/configuration/recovery";
import { logFile } from "../services/log";

const DESKTOP_OS: ReadonlySet<string> = new Set(["macos", "windows", "linux"]);

export type StartupFailure =
  | { kind: "review_required"; transactionId: string; message: string }
  | { kind: "error"; message: string };

/** The text a start that failed before the shell mounted shows. */
export function startupFailureMessage(error: unknown): string {
  if (error instanceof ConfigurationRecoveryError) {
    if (error.code === "review_required") return t("startup.failed.reviewRequired");
    return t("startup.failed.recoveryBlocked");
  }
  return error instanceof Error && error.message !== "" ? error.message : String(error);
}

/**
 * The window a start that failed before `AppShell` mounted shows. Window
 * model v2 creates no window until the app declares one, so without it a
 * failed start would leave nothing on the screen.
 */
export function StartupError(props: {
  failure: StartupFailure | null;
  onCancelPending?: (transactionId: string) => Promise<boolean>;
}) {
  const desktop = DESKTOP_OS.has(platform.os);
  const cancelling = signal(false);
  const cancelled = signal(false);
  const cancelError = signal(false);

  let lastFailureKey = "";
  effect(() => {
    const failure = props.failure;
    const key =
      failure === null
        ? ""
        : failure.kind === "review_required"
          ? `${failure.kind}:${failure.transactionId}`
          : `${failure.kind}:${failure.message}`;
    if (key !== lastFailureKey) {
      lastFailureKey = key;
      untracked(() => {
        cancelling.set(false);
        cancelled.set(false);
        cancelError.set(false);
      });
    }
  });

  const exit = () => {
    if (desktop) Application.quit();
  };

  const canOfferCancel = () =>
    props.failure?.kind === "review_required" &&
    props.onCancelPending !== undefined &&
    !cancelled();

  const cancelPending = async () => {
    const failure = props.failure;
    if (
      failure === null ||
      failure.kind !== "review_required" ||
      props.onCancelPending === undefined ||
      cancelling() ||
      cancelled()
    ) {
      return;
    }
    cancelling.set(true);
    cancelError.set(false);
    try {
      const ok = await props.onCancelPending(failure.transactionId);
      if (ok) cancelled.set(true);
      else cancelError.set(true);
    } catch {
      cancelError.set(true);
    } finally {
      cancelling.set(false);
    }
  };

  const bodyMessage = () =>
    cancelled() ? t("startup.failed.cancelled") : (props.failure?.message ?? "");

  return (
    <Window
      id="startup-error"
      open={props.failure !== null}
      // The system title bar keeps the window movable without the shell's drag row.
      titleBar={{ style: "default" }}
      closeOnPress={false}
      onClosePress={exit}
    >
      <View
        testID="startup-error"
        class="flex-1 items-center justify-center gap-4 bg-background p-8"
      >
        <Text role="header" class="text-center text-lg font-semibold text-foreground">
          {t("startup.failed.title")}
        </Text>
        <View selectable class="max-w-2xl">
          <Text class="text-center text-sm text-muted-foreground">{bodyMessage()}</Text>
        </View>
        <If when={props.failure?.kind === "review_required" && !cancelled()}>
          <Text
            testID="startup-error-cancel-note"
            class="text-center text-xs text-muted-foreground"
          >
            {t("startup.failed.cancelNote")}
          </Text>
        </If>
        <If when={cancelError()}>
          <Text
            testID="startup-error-cancel-error"
            role="alert"
            class="text-center text-sm text-destructive-ink"
          >
            {t("startup.failed.cancelFailed")}
          </Text>
        </If>
        <If when={logFile() !== null}>
          <Text class="text-center text-xs text-muted-foreground">
            {t("startup.failed.log", { path: logFile() ?? "" })}
          </Text>
        </If>
        <View class="flex-row flex-wrap items-center justify-center gap-3">
          <If when={canOfferCancel()}>
            <Button
              testID="startup-error-cancel-pending"
              variant="primary"
              label={
                cancelling() ? t("startup.failed.cancelling") : t("startup.failed.cancelPending")
              }
              disabled={cancelling()}
              onPress={() => void cancelPending()}
            />
          </If>
          <If when={desktop}>
            <Button
              testID="startup-error-exit"
              variant="outline"
              label={t("startup.failed.exit")}
              disabled={cancelling()}
              onPress={exit}
            />
          </If>
        </View>
      </View>
    </Window>
  );
}
