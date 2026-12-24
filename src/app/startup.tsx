import { ErrorBoundary, mount, platform, signal, Storage } from "nsh";
import { loadSplitRailWidths } from "../components/layout/split-rail";
import { documentPreferences } from "../features/document-translation/preferences";
import { dictionaryChannels } from "../features/dictionary/store";
import { languageDetectionPreferences } from "../features/language-detection/preferences";
import { detectChannels } from "../features/language-detection/store";
import { loadModelsState } from "../features/models/store";
import { ocrChannels } from "../features/ocr/store";
import { imagePreferences } from "../features/image-translation/preferences";
import { loadSkippedNoticeDismissal } from "../features/presets/skipped-notice";
import { presetsStore } from "../features/presets/store";
import { loadQuickTranslatePreferences } from "../features/quick-translate/preferences";
import { loadAppearance } from "../features/settings/appearance";
import { loadBackupPreferences } from "../features/settings/backup-preferences";
import { loadFontSettings } from "../features/settings/font";
import { loadLanguage } from "../features/settings/language";
import { loadLogLevel } from "../features/settings/log-level";
import { loadSentenceAlignment } from "../features/settings/quick-translate";
import { loadSelectionCopy } from "../features/settings/selection-copy";
import { loadSelectionHint } from "../features/settings/selection-hint";
import { loadSilentLaunch } from "../features/settings/silent-launch";
import { loadTransparency } from "../features/settings/transparency";
import {
  cancelPendingSyncReplacementForStartup,
  confirmStartedSyncReplacement,
  startAutomaticSync,
} from "../features/sync/automatic";
import { cleanupTtsPlaybackFiles } from "../features/tts/playback";
import { ttsChannels } from "../features/tts/store";
import { createLogger, logFile } from "../services/log";
import {
  ConfigurationRecoveryError,
  recoverConfigurationJournal,
  releaseCommittedConfigurationJournal,
} from "../features/configuration/recovery";
import {
  activatePreparedConfigurationReplacement,
  cancelStaleConfigurationReplacement,
} from "../features/configuration/replacement-application";
import { getIntegrationRegistry, type IntegrationRegistry } from "../framework/integrations";
import { wordbookDestinations } from "../features/wordbook/destinations";
import { initializeIntegrations } from "./integrations-setup";
import { AppShell } from "./shell";
import { StartupError, startupFailureMessage, type StartupFailure } from "./startup-error";

const log = createLogger("app");

type StartupState = "idle" | "loading" | "ready" | StartupFailure;

const startup = signal<StartupState>("idle");

function reportStartupFailure(error: unknown): StartupFailure {
  log.error("Could not start the app", error);
  const message = startupFailureMessage(error);
  if (
    error instanceof ConfigurationRecoveryError &&
    error.code === "review_required" &&
    typeof error.transactionId === "string" &&
    error.transactionId.length > 0
  ) {
    return {
      kind: "review_required",
      transactionId: error.transactionId,
      message,
    };
  }
  return { kind: "error", message };
}

export interface StartAppOptions {
  /** Which integrations this build registers; the entry supplies it and nothing else decides. */
  registerIntegrations?: (registry: IntegrationRegistry) => void;
}

async function startWork(options: StartAppOptions) {
  try {
    await loadLogLevel();
    log.info(`Started on ${platform.os}; logs go to ${logFile() ?? "the platform's log"}`);
    initializeIntegrations(options.registerIntegrations);
    const recovery = await recoverConfigurationJournal();
    if (recovery.status === "blocked") {
      throw new ConfigurationRecoveryError(recovery.code);
    }
    if (recovery.status === "committed" && recovery.origin === "file") {
      await releaseCommittedConfigurationJournal(recovery.transactionId, "file").catch(() => {});
    }
    if (recovery.status === "prepared") {
      const activated = await activatePreparedConfigurationReplacement({
        reader: { getItem: (key) => Storage.getItem(key) },
        registry: getIntegrationRegistry(),
      });
      if (activated.status === "blocked") {
        throw new ConfigurationRecoveryError(activated.code);
      }
      if (activated.status === "review_required") {
        throw new ConfigurationRecoveryError("review_required", activated.transactionId);
      }
      if (activated.status === "committed" && activated.origin === "file") {
        await releaseCommittedConfigurationJournal(activated.transactionId, "file").catch(() => {});
      }
    }
    try {
      await cleanupTtsPlaybackFiles();
    } catch {
      // Best-effort. A missing data directory must not keep the shell from mounting.
    }
    await Promise.all([
      loadAppearance(),
      loadBackupPreferences(),
      loadFontSettings(),
      loadLanguage(),
      loadSentenceAlignment(),
      loadSelectionCopy(),
      loadSelectionHint(),
      loadSilentLaunch(),
      loadTransparency(),
      loadQuickTranslatePreferences(),
      loadModelsState(),
      presetsStore.load(),
      loadSkippedNoticeDismissal(),
      languageDetectionPreferences.load(),
      documentPreferences.load(),
      imagePreferences.load(),
      detectChannels.load(),
      dictionaryChannels.load(),
      ocrChannels.load(),
      ttsChannels.load(),
      // Registrations are in the registry already, so this reads only the destinations this build has.
      wordbookDestinations.load(),
      loadSplitRailWidths(),
    ]);
    // Consume a committed sync-origin receipt locally before any Google operation or opt-in.
    try {
      await confirmStartedSyncReplacement();
    } catch {
      log.warn("Could not reconcile a staged sync receipt; it remains pending for retry.");
    }
    startup.set("ready");
    // Do not delay first paint for optional background sync; it starts only after recovery and
    // all store loads above have completed.
    void startAutomaticSync().catch(() => {
      log.warn("Could not start automatic sync; manual sync remains available.");
    });
  } catch (error) {
    startup.set(reportStartupFailure(error));
  }
}

async function cancelPendingProposal(transactionId: string): Promise<boolean> {
  const result = await cancelStaleConfigurationReplacement({
    transactionId,
    cancelSync: cancelPendingSyncReplacementForStartup,
  });
  return result.status === "cancelled";
}

function App() {
  const startupFailure = () => {
    const state = startup();
    return typeof state === "object" ? state : null;
  };
  // Declaring the closed error window keeps NSH from opening an implicit window while settings load.
  return [
    <StartupError failure={startupFailure()} onCancelPending={cancelPendingProposal} />,
    <If when={startup() === "ready"}>
      <ErrorBoundary fallback={(error) => <StartupError failure={reportStartupFailure(error)} />}>
        <AppShell />
      </ErrorBoundary>
    </If>,
  ];
}

/**
 * Mounts the shell and starts the startup work for the integrations the entry
 * supplies. The entry calls it at module load: NSH reuses a synchronous mount
 * during hot reload, while a mount after an await is disposed first, which can
 * close the last window and exit the Windows host.
 */
export function startApp(options: StartAppOptions = {}): void {
  mount(App);
  if (startup() !== "idle") return;
  startup.set("loading");
  void startWork(options);
}
