import { appInfo, openUrl, signal, Text, View } from "nsh";
import { Link as BaseLink } from "nsh/base";
import { t } from "nsh/i18n";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
} from "nsh/updater";
import type { LanguagePreference } from "../features/settings/language";
import { createLogger } from "../services/log";
import { motion } from "./motion";
import { Button } from "./ui/button";
import { AppDialog } from "./ui/dialog";
import { Icon } from "./ui/icon";
import { InlineNotice } from "./ui/inline-notice";
import { Progress } from "./ui/progress";

const log = createLogger("app/updater");

type FailureStage = "check" | "download" | "install";

type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "up-to-date"; version: string | null }
  | { kind: "available"; update: AppUpdate; currentVersion: string | null }
  | { kind: "downloading"; update: AppUpdate; received: number; total: number | null }
  | { kind: "ready"; update: AppUpdate }
  | { kind: "installing"; update: AppUpdate }
  | { kind: "error"; stage: FailureStage; message: string; update?: AppUpdate };

function formatError(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return String(error);
}

function formatByteCount(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.max(0, Math.round(bytes))} B`;
}

const GITHUB_RELEASES_URL = "https://github.com/pzyyll/langnext-app/releases";

/** Maps an update asset URL to its GitHub Release page. */
function releasePageUrl(update: AppUpdate): string {
  try {
    const url = new URL(update.url);
    const parts = url.pathname.split("/").filter(Boolean);
    if (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      parts.length >= 5 &&
      parts[2] === "releases" &&
      parts[3] === "download"
    ) {
      return `https://github.com/${parts[0]}/${parts[1]}/releases/tag/${parts[4]}`;
    }
  } catch {
    // Use the app-owned Release page for any non-GitHub or malformed update URL.
  }
  return `${GITHUB_RELEASES_URL}/tag/v${encodeURIComponent(update.version)}`;
}

export interface UpdaterOperations {
  checkForUpdate: typeof checkForUpdate;
  downloadUpdate: typeof downloadUpdate;
  installAndRestart: typeof installAndRestart;
  installOnQuit: typeof installOnQuit;
  shellInfo: typeof shellInfo;
  openUrl: typeof openUrl;
}

const DEFAULT_OPERATIONS: UpdaterOperations = {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  openUrl,
};

function installedVersion(getShellInfo: typeof shellInfo): string | null {
  return appInfo().version ?? getShellInfo().version ?? null;
}

export interface UpdateController {
  open: () => boolean;
  phase: () => UpdatePhase;
  startCheck: (selectedLanguage: LanguagePreference) => void;
  startDownload: () => void;
  openDownloadPage: () => void;
  openReleasePage: () => void;
  installNow: () => void;
  installOnNextQuit: () => void;
  retry: () => void;
  dismiss: () => void;
  handleOpenChange: (open: boolean) => void;
}

/** Owns the update check, download progress, and install lifecycle for AppMenu. */
export function createUpdateController(operations?: Partial<UpdaterOperations>): UpdateController {
  const ops: UpdaterOperations = { ...DEFAULT_OPERATIONS, ...operations };
  const open = signal(false);
  const phase = signal<UpdatePhase>({ kind: "idle" });
  let lastLanguage: LanguagePreference = "system";
  let runId = 0;
  let inFlight: Promise<void> | null = null;

  const track = (work: Promise<void>) => {
    const tracked = work.finally(() => {
      if (inFlight === tracked) inFlight = null;
    });
    inFlight = tracked;
  };

  const startCheck = (selectedLanguage: LanguagePreference) => {
    lastLanguage = selectedLanguage;
    const current = phase();
    if (
      current.kind === "checking" ||
      current.kind === "downloading" ||
      current.kind === "installing"
    ) {
      open.set(true);
      return;
    }

    const id = ++runId;
    open.set(true);
    phase.set({ kind: "checking" });

    track(
      (async () => {
        if (inFlight !== null) {
          await inFlight.catch(() => {});
        }
        if (id !== runId || !open()) return;

        const options = selectedLanguage === "system" ? {} : { locale: selectedLanguage };
        try {
          const update = await ops.checkForUpdate(options);
          if (id !== runId || !open()) return;
          if (update === null) {
            phase.set({ kind: "up-to-date", version: installedVersion(ops.shellInfo) });
            return;
          }
          phase.set({
            kind: "available",
            update,
            currentVersion: installedVersion(ops.shellInfo),
          });
        } catch (error) {
          log.warn("Could not check for updates.", error);
          if (id !== runId || !open()) return;
          phase.set({ kind: "error", stage: "check", message: formatError(error) });
        }
      })(),
    );
  };

  const beginDownload = (update: AppUpdate) => {
    const id = ++runId;
    open.set(true);
    phase.set({ kind: "downloading", update, received: 0, total: null });

    track(
      (async () => {
        if (inFlight !== null) {
          await inFlight.catch(() => {});
        }
        if (id !== runId || !open()) return;

        try {
          await ops.downloadUpdate((progress) => {
            if (id !== runId || !open()) return;
            phase.set({
              kind: "downloading",
              update,
              received: progress.received,
              total: progress.total ?? null,
            });
          });
          if (id !== runId || !open()) return;
          phase.set({ kind: "ready", update });
        } catch (error) {
          log.warn("Could not download update.", error);
          if (id !== runId || !open()) return;
          phase.set({ kind: "error", stage: "download", message: formatError(error), update });
        }
      })(),
    );
  };

  const startDownload = () => {
    const current = phase();
    if (current.kind !== "available" || !current.update.canInstall) return;
    beginDownload(current.update);
  };

  const openDownloadPage = () => {
    const current = phase();
    if (current.kind !== "available") return;
    const { update } = current;
    const id = ++runId;
    void ops
      .openUrl(update.url)
      .then(() => {
        if (id === runId) {
          open.set(false);
          phase.set({ kind: "idle" });
        }
      })
      .catch((error) => {
        log.warn("Could not open update download link.", error);
        if (id !== runId || !open()) return;
        phase.set({ kind: "error", stage: "download", message: formatError(error), update });
      });
  };

  const openReleasePage = () => {
    const current = phase();
    if (current.kind !== "available") return;
    void ops
      .openUrl(releasePageUrl(current.update))
      .then((result) => {
        if (!result.opened) log.warn("Could not open the update release page.");
      })
      .catch((error) => {
        log.warn("Could not open the update release page.", error);
      });
  };

  const runInstall = (mode: "restart" | "quit") => {
    const current = phase();
    if (current.kind !== "ready") return;
    const { update } = current;
    const id = ++runId;
    phase.set({ kind: "installing", update });

    track(
      (async () => {
        try {
          if (mode === "restart") {
            await ops.installAndRestart();
            return;
          }
          await ops.installOnQuit();
          if (id === runId) {
            open.set(false);
            phase.set({ kind: "idle" });
          }
        } catch (error) {
          log.warn("Could not install update.", error);
          if (id !== runId) return;
          open.set(true);
          phase.set({ kind: "error", stage: "install", message: formatError(error), update });
        }
      })(),
    );
  };

  const installNow = () => runInstall("restart");
  const installOnNextQuit = () => runInstall("quit");

  const dismiss = () => {
    if (phase().kind === "installing") return;
    runId += 1;
    open.set(false);
    phase.set({ kind: "idle" });
  };

  const retry = () => {
    const current = phase();
    if (current.kind !== "error") return;
    if (current.stage === "download" && current.update?.canInstall) {
      beginDownload(current.update);
      return;
    }
    phase.set({ kind: "idle" });
    startCheck(lastLanguage);
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) dismiss();
  };

  return {
    open,
    phase,
    startCheck,
    startDownload,
    openDownloadPage,
    openReleasePage,
    installNow,
    installOnNextQuit,
    retry,
    dismiss,
    handleOpenChange,
  };
}

function dialogTitle(phase: UpdatePhase): string {
  switch (phase.kind) {
    case "checking":
      return t("app.update.checkingTitle");
    case "up-to-date":
      return t("app.update.upToDateTitle");
    case "available":
      return t("app.update.availableTitle", { version: phase.update.version });
    case "downloading":
      return t("app.update.downloadingTitle");
    case "ready":
    case "installing":
      return t("app.update.readyTitle", { version: phase.update.version });
    case "error":
      if (phase.stage === "download") return t("app.update.downloadFailedTitle");
      if (phase.stage === "install") return t("app.update.installFailedTitle");
      return t("app.update.checkFailedTitle");
    default:
      return t("app.update.label");
  }
}

function progressRatio(phase: UpdatePhase): number {
  if (phase.kind !== "downloading" || phase.total === null || phase.total <= 0) return 0;
  return Math.max(0, Math.min(100, (phase.received / phase.total) * 100));
}

function progressIndeterminate(phase: UpdatePhase): boolean {
  return phase.kind !== "downloading" || phase.total === null || phase.total <= 0;
}

function progressText(phase: UpdatePhase): string {
  if (phase.kind !== "downloading") return "";
  if (phase.total !== null && phase.total > 0) {
    return t("app.update.downloadProgress", {
      received: formatByteCount(phase.received),
      total: formatByteCount(phase.total),
    });
  }
  return t("app.update.downloadReceived", { received: formatByteCount(phase.received) });
}

/** Compact app-themed update modal replacing native OS accent dialogs. */
export function UpdateDialog(props: { controller: UpdateController }) {
  const phase = () => props.controller.phase();
  const appName = () => appInfo().name ?? t("app.name");
  const isBusy = () => phase().kind === "installing";
  const isAvailableWritable = () => {
    const p = phase();
    return p.kind === "available" && p.update.canInstall;
  };
  const isAvailableReadOnly = () => {
    const p = phase();
    return p.kind === "available" && !p.update.canInstall;
  };
  const currentVersionLabel = () => {
    const p = phase();
    if (p.kind !== "available" || p.currentVersion === null) return "";
    return t("app.update.currentVersion", { version: p.currentVersion });
  };
  const releaseUrl = () => {
    const p = phase();
    return p.kind === "available" ? releasePageUrl(p.update) : null;
  };
  const upToDateMessage = () => {
    const p = phase();
    if (p.kind !== "up-to-date") return "";
    return p.version
      ? t("app.update.upToDateBody", { version: p.version })
      : t("app.update.upToDateBodyFallback", { name: appName() });
  };
  const errorMessage = () => {
    const p = phase();
    return p.kind === "error" ? p.message : "";
  };

  return (
    <AppDialog
      testID="update-dialog"
      size="xs"
      role={phase().kind === "error" ? "alertdialog" : "dialog"}
      open={props.controller.open()}
      onOpenChange={(nextOpen) => props.controller.handleOpenChange(nextOpen)}
      title={dialogTitle(phase())}
      closeOnEscape={!isBusy()}
      closeOnBackdropPress={!isBusy()}
      footer={
        <>
          <If when={phase().kind === "checking" || phase().kind === "downloading"}>
            <Button
              testID="update-cancel-button"
              variant="outline"
              size="sm"
              label={t("common.cancel")}
              onPress={() => props.controller.dismiss()}
            />
          </If>

          <If when={phase().kind === "up-to-date"}>
            <Button
              testID="update-ok-button"
              variant="primary"
              size="md"
              class="flex-1"
              label={t("common.ok")}
              onPress={() => props.controller.dismiss()}
            />
          </If>

          <If when={isAvailableWritable()}>
            <Button
              testID="update-later-button"
              variant="outline"
              size="sm"
              label={t("app.update.later")}
              onPress={() => props.controller.dismiss()}
            />
            <Button
              testID="update-install-button"
              variant="primary"
              size="sm"
              label={t("app.update.install")}
              onPress={() => props.controller.startDownload()}
            />
          </If>

          <If when={isAvailableReadOnly()}>
            <Button
              testID="update-dismiss-button"
              variant="outline"
              size="sm"
              label={t("common.dismiss")}
              onPress={() => props.controller.dismiss()}
            />
            <Button
              testID="update-download-button"
              variant="primary"
              size="sm"
              label={t("app.update.download")}
              onPress={() => props.controller.openDownloadPage()}
            />
          </If>

          <If when={phase().kind === "ready" || phase().kind === "installing"}>
            <Button
              testID="update-install-on-quit-button"
              variant="outline"
              size="sm"
              disabled={isBusy()}
              label={t("app.update.installOnQuit")}
              onPress={() => props.controller.installOnNextQuit()}
            />
            <Button
              testID="update-restart-button"
              variant="primary"
              size="sm"
              disabled={isBusy()}
              label={isBusy() ? t("app.update.installing") : t("app.update.restart")}
              onPress={() => props.controller.installNow()}
            />
          </If>

          <If when={phase().kind === "error"}>
            <Button
              testID="update-dismiss-button"
              variant="outline"
              size="sm"
              label={t("common.dismiss")}
              onPress={() => props.controller.dismiss()}
            />
            <Button
              testID="update-retry-button"
              variant="primary"
              size="sm"
              label={t("common.retry")}
              onPress={() => props.controller.retry()}
            />
          </If>
        </>
      }
    >
      <If when={phase().kind === "checking"}>
        <Progress
          testID="update-checking-progress"
          indeterminate
          accessibilityLabel={t("app.update.checkingTitle")}
        />
      </If>

      <If when={phase().kind === "up-to-date"}>
        <Text testID="update-status-text" class="text-sm text-muted-foreground">
          {upToDateMessage()}
        </Text>
      </If>

      <If when={phase().kind === "available"}>
        <View class="gap-3">
          <If when={currentVersionLabel().length > 0}>
            <Text testID="update-current-version" class="text-xs text-muted-foreground">
              {currentVersionLabel()}
            </Text>
          </If>
          <View class="flex-row">
            <BaseLink
              testID="update-release-link"
              href={releaseUrl()}
              openWith="app"
              accessibilityLabel={t("app.update.whatsNew")}
              onOpen={() => props.controller.openReleasePage()}
              class={`-mx-1 flex-row items-center gap-1 rounded-md px-1 py-1 hover:bg-brand-soft active:bg-brand/20 focus-visible:ring-2 focus-visible:ring-ring ${motion.navigationFeedback}`}
            >
              <Text class="text-sm font-medium text-brand underline">
                {t("app.update.whatsNew")}
              </Text>
              <Icon name="mdi:open-in-new" tone="brand" class="size-3.5 shrink-0" />
            </BaseLink>
          </View>
          <If when={isAvailableReadOnly()}>
            <InlineNotice
              testID="update-readonly-notice"
              tone="warning"
              message={t("app.update.readOnlyNotice")}
            />
          </If>
        </View>
      </If>

      <If when={phase().kind === "downloading"}>
        <Progress
          testID="update-download-progress"
          value={progressRatio(phase())}
          indeterminate={progressIndeterminate(phase())}
          accessibilityLabel={t("app.update.downloadingTitle")}
        >
          <Text testID="update-download-bytes" class="text-xs text-muted-foreground tabular-nums">
            {progressText(phase())}
          </Text>
        </Progress>
      </If>

      <If when={phase().kind === "ready" || phase().kind === "installing"}>
        <Text testID="update-ready-text" class="text-sm text-muted-foreground">
          {t("app.update.readyBody")}
        </Text>
      </If>

      <If when={phase().kind === "error"}>
        <InlineNotice testID="update-error-notice" tone="destructive" message={errorMessage()} />
      </If>
    </AppDialog>
  );
}
