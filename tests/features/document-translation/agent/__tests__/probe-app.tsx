import { LocalDocumentNative } from "langnext-native";
import { computed, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { initializeAiModules } from "../../../../../src/app/ai-setup";
import { Button } from "../../../../../src/components/ui/button";
import { Card } from "../../../../../src/components/ui/card";
import { getLanguageLabel, type LanguageId } from "../../../../../src/framework/languages";
import {
  loadModelsState,
  modelsStore,
  resolveSavedModelRequest,
} from "../../../../../src/features/models/store";
import type { TranslationPreset } from "../../../../../src/features/presets/types";
import { presetsStore } from "../../../../../src/features/presets/store";
import { loadLanguage } from "../../../../../src/features/settings/language";
import {
  resumeDocumentAgent,
  startDocumentAgent,
} from "../../../../../src/features/document-translation/agent/recovery";
import type { RunDocumentAgentResult } from "../../../../../src/features/document-translation/agent/run";

initializeAiModules();

/** Public, non-sensitive sample used by the probe; no user document is read. */
const SAMPLE =
  "The library opens at nine in the morning.\n\nVisitors may borrow up to five books at a time.\n";
const SAMPLE_NAME = "probe.txt";
const SAMPLE_BYTES = new TextEncoder().encode(SAMPLE);
const SOURCE_LANGUAGE = "en" as LanguageId;
const TARGET_LANGUAGE = "zh" as LanguageId;

type ProbeStatus = "idle" | "running" | "done" | "failed" | "cancelled" | "needs-confirmation";

function engineLabel(preset: TranslationPreset): string {
  switch (preset.engine.kind) {
    case "ai":
      return t("presets.engine.ai");
    case "deepl":
      return t("presets.engine.deepl");
    case "deeplx":
      return t("presets.engine.deeplx");
    case "google-cloud":
      return t("presets.engine.googleCloud");
    case "google-web":
      return t("presets.engine.googleWeb");
  }
}

export function ProbeApp() {
  const loaded = signal(false);
  const databasePath = `${process.dataDir ?? "target/agent-probe"}/agent-probe/probe-${crypto.randomUUID()}.sqlite3`;
  const status = signal<ProbeStatus>("idle");
  const modelRequests = signal(0);
  const translated = signal(0);
  const pending = signal(0);
  const elapsed = signal(0);
  const totalSegments = signal(0);
  let controller: AbortController | null = null;

  const enabledModels = computed(() =>
    modelsStore.models().filter((model) => model.enabled && model.capabilities.text),
  );
  const enabledPresets = computed(() => presetsStore.records().filter((preset) => preset.enabled));
  const model = computed(() => enabledModels()[0] ?? null);
  const preset = computed(() => enabledPresets()[0] ?? null);
  const modelLabel = computed(() => {
    const current = model();
    if (!current) return null;
    const channel = modelsStore.channels().find((entry) => entry.id === current.providerId);
    const name = current.displayName ?? current.modelKey;
    return channel ? `${channel.displayName} · ${name}` : name;
  });
  const presetLabel = computed(() => {
    const current = preset();
    return current ? `${current.name} · ${engineLabel(current)}` : null;
  });
  const authorized = computed(() => totalSegments());
  const canStart = computed(
    () => loaded() && model() !== null && preset() !== null && status() !== "running",
  );
  const statusText = computed(() => {
    switch (status()) {
      case "running":
        return t("agent.probe.status.running");
      case "done":
        return t("agent.probe.status.done");
      case "failed":
        return t("agent.probe.status.failed");
      case "cancelled":
        return t("agent.probe.status.cancelled");
      case "needs-confirmation":
        return t("agent.probe.status.needsConfirmation");
      default:
        return t("agent.probe.status.idle");
    }
  });

  void (async () => {
    try {
      await Promise.all([loadModelsState(), presetsStore.load(), loadLanguage()]);
    } finally {
      loaded.set(true);
    }
    const prepared = await LocalDocumentNative.prepare(SAMPLE_NAME, SAMPLE_BYTES);
    if (prepared.status === "ready" && prepared.handle != null && prepared.segments != null) {
      totalSegments.set(prepared.segments.length);
      LocalDocumentNative.release(prepared.handle);
    }
  })();

  async function configuration() {
    const currentModel = model();
    const currentPreset = preset();
    if (!loaded() || !currentModel || !currentPreset) return null;
    const resolution = await resolveSavedModelRequest(currentModel.id);
    if (!resolution.ok) return null;
    const prepared = await LocalDocumentNative.prepare(SAMPLE_NAME, SAMPLE_BYTES);
    if (prepared.status !== "ready" || prepared.handle == null || prepared.segments == null) {
      return null;
    }
    const ids = prepared.segments.map((segment) => segment.id);
    LocalDocumentNative.release(prepared.handle);
    if (ids.length === 0) return null;
    return {
      ids,
      preset: currentPreset,
      model: {
        providerTypeId: resolution.connection.providerTypeId,
        api: resolution.connection.api,
        baseUrl: resolution.connection.baseUrl,
        credential: resolution.connection.credential,
        modelId: resolution.modelKey,
        modelFacts: resolution.facts,
        onSend: () => modelRequests.update((count) => count + 1),
      },
    };
  }

  function finish(result: RunDocumentAgentResult, startedAt: number) {
    elapsed.set(Date.now() - startedAt);
    if (result.ok) {
      translated.set(result.translations.length);
      pending.set(0);
      status.set("done");
      return;
    }
    if (result.code === "needs-confirmation") {
      pending.set(result.unknownSegmentIds?.length ?? 0);
      status.set("needs-confirmation");
      return;
    }
    status.set(result.cancelled ? "cancelled" : "failed");
  }

  async function start() {
    if (status() === "running") return;
    const current = await configuration();
    if (!current) {
      status.set("failed");
      return;
    }
    status.set("running");
    modelRequests.set(0);
    translated.set(0);
    pending.set(0);
    elapsed.set(0);
    controller = new AbortController();
    const startedAt = Date.now();
    try {
      finish(
        await startDocumentAgent({
          databasePath,
          name: SAMPLE_NAME,
          bytes: SAMPLE_BYTES,
          preset: current.preset,
          sourceLanguage: SOURCE_LANGUAGE,
          targetLanguage: TARGET_LANGUAGE,
          authorizedSegmentIds: current.ids.slice(0, 1),
          signal: controller.signal,
          model: current.model,
        }),
        startedAt,
      );
    } catch {
      status.set("failed");
    } finally {
      controller = null;
    }
  }

  async function resume(confirmUnknown: boolean) {
    if (status() === "running") return;
    const current = await configuration();
    if (!current) {
      status.set("failed");
      return;
    }
    status.set("running");
    modelRequests.set(0);
    translated.set(0);
    elapsed.set(0);
    controller = new AbortController();
    const startedAt = Date.now();
    try {
      finish(
        await resumeDocumentAgent({
          databasePath,
          name: SAMPLE_NAME,
          bytes: SAMPLE_BYTES,
          preset: current.preset,
          sourceLanguage: SOURCE_LANGUAGE,
          targetLanguage: TARGET_LANGUAGE,
          authorizedSegmentIds: current.ids,
          confirmUnknown,
          signal: controller.signal,
          model: current.model,
        }),
        startedAt,
      );
    } catch {
      status.set("failed");
    } finally {
      controller = null;
    }
  }

  function cancel() {
    controller?.abort();
  }

  return (
    <View class="flex-1 gap-6 bg-background p-8">
      <Text role="header" class="text-xl font-semibold text-foreground">
        {t("agent.probe.title")}
      </Text>
      <Card class="gap-4">
        <View class="flex-row items-center justify-between gap-4">
          <Text class="text-sm text-muted-foreground">{t("agent.probe.model")}</Text>
          <Text testID="probe-model" class="text-sm text-foreground">
            {modelLabel() ?? "—"}
          </Text>
        </View>
        <View class="flex-row items-center justify-between gap-4">
          <Text class="text-sm text-muted-foreground">{t("agent.probe.preset")}</Text>
          <Text testID="probe-preset" class="text-sm text-foreground">
            {presetLabel() ?? "—"}
          </Text>
        </View>
        <View class="flex-row items-center justify-between gap-4">
          <Text class="text-sm text-muted-foreground">{t("agent.probe.scope")}</Text>
          <Text testID="probe-scope" class="text-sm text-foreground">
            {t("agent.probe.scopeValue", {
              authorized: authorized(),
              total: totalSegments(),
              source: getLanguageLabel(SOURCE_LANGUAGE),
              target: getLanguageLabel(TARGET_LANGUAGE),
            })}
          </Text>
        </View>
      </Card>
      <If when={!loaded()}>
        <Text class="text-sm text-muted-foreground">{t("agent.probe.loading")}</Text>
      </If>
      <If when={loaded() && (model() === null || preset() === null)}>
        <Text testID="probe-unconfigured" class="text-sm text-destructive">
          {t("agent.probe.unconfigured")}
        </Text>
      </If>
      <View class="flex-row items-center gap-3">
        <Button
          testID="probe-start"
          variant="primary"
          disabled={!canStart()}
          onPress={() => void start()}
        >
          <Text>{t("agent.probe.start")}</Text>
        </Button>
        <Button
          testID="probe-cancel"
          variant="outline"
          disabled={status() !== "running"}
          onPress={cancel}
        >
          <Text>{t("agent.probe.cancel")}</Text>
        </Button>
        <Button
          testID="probe-resume"
          variant="outline"
          disabled={!canStart()}
          onPress={() => void resume(false)}
        >
          <Text>{t("agent.probe.resume")}</Text>
        </Button>
      </View>
      <If when={status() === "needs-confirmation"}>
        <Button
          testID="probe-confirm"
          variant="primary"
          disabled={!canStart()}
          onPress={() => void resume(true)}
        >
          <Text>{t("agent.probe.confirm")}</Text>
        </Button>
      </If>
      <Card variant="subtle" class="gap-2 p-4">
        <Text testID="probe-status" class="text-sm font-medium text-foreground">
          {statusText()}
        </Text>
        <Text testID="probe-calls" class="text-sm text-muted-foreground">
          {t("agent.probe.calls", { count: modelRequests() })}
        </Text>
        <Text testID="probe-translated" class="text-sm text-muted-foreground">
          {t("agent.probe.translated", { count: translated() })}
        </Text>
        <Text testID="probe-elapsed" class="text-sm text-muted-foreground">
          {t("agent.probe.elapsed", { ms: elapsed() })}
        </Text>
        <If when={status() === "needs-confirmation"}>
          <Text testID="probe-pending" class="text-sm text-destructive">
            {t("agent.probe.pending", { count: pending() })}
          </Text>
        </If>
      </Card>
      <If when={status() === "failed"}>
        <Text testID="probe-failure" class="text-sm text-destructive">
          {t("agent.probe.failure")}
        </Text>
      </If>
    </View>
  );
}
