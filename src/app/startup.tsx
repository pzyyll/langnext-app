import { ErrorBoundary, mount, platform, signal } from "nsh";
import { loadSplitRailWidths } from "../components/layout/split-rail";
import { dictionaryChannels } from "../features/dictionary/store";
import { languageDetectionPreferences } from "../features/language-detection/preferences";
import { detectChannels } from "../features/language-detection/store";
import { loadModelsState } from "../features/models/store";
import { ocrChannels } from "../features/ocr/store";
import { loadSkippedNoticeDismissal } from "../features/presets/skipped-notice";
import { presetsStore } from "../features/presets/store";
import { loadQuickTranslatePreferences } from "../features/quick-translate/preferences";
import { loadAppearance } from "../features/settings/appearance";
import { loadFontSettings } from "../features/settings/font";
import { loadLanguage } from "../features/settings/language";
import { loadLogLevel } from "../features/settings/log-level";
import { loadSentenceAlignment } from "../features/settings/quick-translate";
import { loadSelectionCopy } from "../features/settings/selection-copy";
import { loadSelectionHint } from "../features/settings/selection-hint";
import { loadSilentLaunch } from "../features/settings/silent-launch";
import { loadTransparency } from "../features/settings/transparency";
import { cleanupTtsPlaybackFiles } from "../features/tts/playback";
import { ttsChannels } from "../features/tts/store";
import { createLogger, logFile } from "../services/log";
import {
  loadFeatureModules,
  type AssembledFeatureModules,
  type FeatureModule,
} from "./feature-modules";
import { initializeIntegrations } from "./integrations-setup";
import { AppShell } from "./shell";
import { StartupError, startupFailureMessage } from "./startup-error";

const log = createLogger("app");

type StartupState =
  | "idle"
  | "loading"
  | { features: AssembledFeatureModules }
  | { message: string };

const startup = signal<StartupState>("idle");

function reportStartupFailure(error: unknown): string {
  log.error("Could not start the app", error);
  return startupFailureMessage(error);
}

async function startWork(featureModules: readonly FeatureModule[]) {
  try {
    await loadLogLevel();
    log.info(`Started on ${platform.os}; logs go to ${logFile() ?? "the platform's log"}`);
    initializeIntegrations();
    try {
      await cleanupTtsPlaybackFiles();
    } catch {
      // Best-effort. A missing data directory must not keep the shell from mounting.
    }
    // Assembly validates the list and reads no storage, so a bad list fails
    // before the module loaders start; their results join the same startup work.
    const features = loadFeatureModules(featureModules);
    await Promise.all([
      loadAppearance(),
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
      detectChannels.load(),
      dictionaryChannels.load(),
      ocrChannels.load(),
      ttsChannels.load(),
      features,
      loadSplitRailWidths(),
    ]);
    startup.set({ features: await features });
  } catch (error) {
    startup.set({ message: reportStartupFailure(error) });
  }
}

function App() {
  const startupError = () => {
    const state = startup();
    return typeof state === "object" && "message" in state ? state.message : null;
  };
  const readyFeatures = () => {
    const state = startup();
    return typeof state === "object" && "features" in state ? state.features : null;
  };

  // Declaring the closed error window keeps NSH from opening an implicit window while settings load.
  return [
    <StartupError message={startupError()} />,
    <If when={readyFeatures() !== null}>
      <ErrorBoundary fallback={(error) => <StartupError message={reportStartupFailure(error)} />}>
        <AppShell features={readyFeatures()!} />
      </ErrorBoundary>
    </If>,
  ];
}

/**
 * Mounts the shell and starts the startup work for one list of feature modules.
 * The entry calls it at module load: NSH reuses a synchronous mount during hot
 * reload, while a mount after an await is disposed first, which can close the
 * last window and exit the Windows host.
 */
export function startApp(featureModules: readonly FeatureModule[]): void {
  mount(App);
  if (startup() !== "idle") return;
  startup.set("loading");
  void startWork(featureModules);
}
