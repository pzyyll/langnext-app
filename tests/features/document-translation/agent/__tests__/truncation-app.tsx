import { LocalDocumentNative } from "langnext-native";
import { Button } from "../../../../../src/components/ui/button";
import { computed, mount, signal, Storage, Text, View } from "nsh";
import { initializeAiModules } from "../../../../../src/app/ai-setup";
import type { LanguageId } from "../../../../../src/framework/languages";
import {
  loadModelsState,
  modelsStore,
  resolveSavedModelRequest,
} from "../../../../../src/features/models/store";
import { presetsStore } from "../../../../../src/features/presets/store";
import { loadLanguage } from "../../../../../src/features/settings/language";
import {
  resumeDocumentAgent,
  startDocumentAgent,
} from "../../../../../src/features/document-translation/agent/recovery";
import type { RunDocumentAgentResult } from "../../../../../src/features/document-translation/agent/run";

initializeAiModules();

/** The scheduler model the test seeds; the preset points at a second one. */
const AGENT_MODEL_KEY = "agent-model";
/** Seed key that hands the isolated test database path to this entry. */
const DATABASE_PATH_KEY = "tests.document-translation.truncationDatabase";
const SAMPLE_NAME = "truncation.txt";
const SAMPLE = "The first truncation paragraph.\n\nThe second truncation paragraph.\n";
const SAMPLE_BYTES = new TextEncoder().encode(SAMPLE);
const SOURCE_LANGUAGE = "en" as LanguageId;
const TARGET_LANGUAGE = "zh" as LanguageId;

function describeOutcome(result: RunDocumentAgentResult): string {
  if (result.ok) return `ok=true,count=${result.translations.length}`;
  return `ok=false,cancelled=${result.cancelled},code=${result.code}`;
}

function TruncationApp() {
  const ready = signal(false);
  const running = signal(false);
  const databasePath = signal("");
  const first = signal("");
  const resumed = signal("");

  const agentModel = computed(
    () =>
      modelsStore.models().find((model) => model.enabled && model.modelKey === AGENT_MODEL_KEY) ??
      null,
  );
  const preset = computed(
    () => presetsStore.records().find((item) => item.enabled && item.engine.kind === "ai") ?? null,
  );
  const canStart = computed(
    () => ready() && !running() && agentModel() !== null && preset() !== null,
  );
  const canResume = canStart;

  void (async () => {
    try {
      await Promise.all([loadModelsState(), presetsStore.load(), loadLanguage()]);
      databasePath.set((await Storage.getItem(DATABASE_PATH_KEY)) ?? "");
    } finally {
      ready.set(true);
    }
  })();

  async function configuration() {
    const model = agentModel();
    const currentPreset = preset();
    const path = databasePath();
    if (!ready() || !model || !currentPreset || !path) return null;
    const resolution = await resolveSavedModelRequest(model.id);
    if (!resolution.ok) return null;
    const prepared = await LocalDocumentNative.prepare(SAMPLE_NAME, SAMPLE_BYTES);
    if (prepared.status !== "ready" || prepared.handle == null || prepared.segments == null) {
      return null;
    }
    const segmentIds = prepared.segments.map((segment) => segment.id);
    LocalDocumentNative.release(prepared.handle);
    if (segmentIds.length === 0) return null;
    return {
      databasePath: path,
      preset: currentPreset,
      authorizedSegmentIds: segmentIds.slice(0, 1),
      model: {
        providerTypeId: resolution.connection.providerTypeId,
        api: resolution.connection.api,
        baseUrl: resolution.connection.baseUrl,
        credential: resolution.connection.credential,
        modelId: resolution.modelKey,
        modelFacts: resolution.facts,
      },
    };
  }

  async function start() {
    if (running()) return;
    const current = await configuration();
    if (!current) {
      running.set(false);
      return;
    }
    running.set(true);
    first.set("");
    resumed.set("");
    try {
      const result = await startDocumentAgent({
        databasePath: current.databasePath,
        name: SAMPLE_NAME,
        bytes: SAMPLE_BYTES,
        preset: current.preset,
        sourceLanguage: SOURCE_LANGUAGE,
        targetLanguage: TARGET_LANGUAGE,
        authorizedSegmentIds: current.authorizedSegmentIds,
        model: current.model,
      });
      first.set(`first:${describeOutcome(result)}`);
    } catch {
      first.set("first:error");
    } finally {
      running.set(false);
    }
  }

  async function resume() {
    if (running()) return;
    const current = await configuration();
    if (!current) return;
    running.set(true);
    try {
      const result = await resumeDocumentAgent({
        databasePath: current.databasePath,
        name: SAMPLE_NAME,
        bytes: SAMPLE_BYTES,
        preset: current.preset,
        sourceLanguage: SOURCE_LANGUAGE,
        targetLanguage: TARGET_LANGUAGE,
        authorizedSegmentIds: current.authorizedSegmentIds,
        model: current.model,
      });
      resumed.set(`resume:${describeOutcome(result)}`);
    } catch {
      resumed.set("resume:error");
    } finally {
      running.set(false);
    }
  }

  return (
    <View class="flex-1 gap-3 bg-background p-6">
      <Button testID="truncation-start" disabled={!canStart()} onPress={() => void start()}>
        <Text>start</Text>
      </Button>
      <Button testID="truncation-resume" disabled={!canResume()} onPress={() => void resume()}>
        <Text>resume</Text>
      </Button>
      <Text testID="truncation-state">{running() ? "running" : "idle"}</Text>
      <Text testID="truncation-first">{first()}</Text>
      <Text testID="truncation-resume-result">{resumed()}</Text>
    </View>
  );
}

mount(TruncationApp);
