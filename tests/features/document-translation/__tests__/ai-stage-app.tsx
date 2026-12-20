import { host, mount, signal, View } from "nsh";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { DocumentTranslationPage } from "../../../../src/features/document-translation/page";
import { createDocumentSession } from "../../../../src/features/document-translation/session";
import type {
  AiDocumentActivity,
  AiDocumentExecutionEvent,
  AiDocumentFailureCategory,
  AiDocumentFailureTechnical,
  AiDocumentJobFailureCode,
  AiDocumentJobResult,
  AiTimelineSnapshot,
} from "../../../../src/features/document-translation/agent/ai-job";
import { loadModelsState } from "../../../../src/features/models/store";
import { presetsStore } from "../../../../src/features/presets/store";
import { loadLanguage } from "../../../../src/features/settings/language";
import { createPlatformDocumentFiles } from "../../../../src/platform/document-files";

initializeAiModules();

interface StageParams {
  fileName: string;
  mediaType: string;
  fail?: {
    code: AiDocumentJobFailureCode;
    reason?: string;
    detail?: string;
    failureCategory?: AiDocumentFailureCategory;
    httpStatus?: number;
    failureTechnical?: AiDocumentFailureTechnical;
  };
  activities?: AiDocumentActivity[];
  resume?: boolean;
}

function normalizeResult(payload: unknown): AiDocumentJobResult {
  const result = payload as AiDocumentJobResult & { bytes?: Uint8Array | number[] };
  if (result.ok && !(result.bytes instanceof Uint8Array) && Array.isArray(result.bytes)) {
    return { ...result, bytes: Uint8Array.from(result.bytes) };
  }
  return result;
}

function StageApp() {
  const params = host.params as unknown as StageParams;
  const ready = signal(false);
  let publish: () => void = () => {};
  let timelineSink: ((snapshot: AiTimelineSnapshot) => void) | null = null;
  let eventSink: ((event: AiDocumentExecutionEvent) => void) | null = null;
  let activitySink: ((activity: AiDocumentActivity) => void) | null = null;
  let finish: ((result: AiDocumentJobResult) => void) | null = null;
  let resumeFinish: ((result: AiDocumentJobResult) => void) | null = null;
  host.on("timeline", (payload) => {
    timelineSink?.(payload as unknown as AiTimelineSnapshot);
  });
  host.on("documentEvent", (payload) => {
    eventSink?.(payload as unknown as AiDocumentExecutionEvent);
  });
  host.on("activity", (payload) => {
    activitySink?.(payload as unknown as AiDocumentActivity);
  });
  host.on("result", (payload) => {
    finish?.(normalizeResult(payload));
  });
  host.on("resumeResult", (payload) => {
    resumeFinish?.(normalizeResult(payload));
  });
  const session = createDocumentSession({
    presets: () => presetsStore.records(),
    readCredential: async () => null,
    channel: () => null,
    sleep: async () => {},
    save: async () => ({ ok: true, path: "C:\\Out\\result.txt" }),
    createAiJob: (request) => {
      timelineSink = request.onTimeline ?? null;
      eventSink = request.onDocumentEvent ?? null;
      activitySink = request.onActivity ?? null;
      for (const activity of params.activities ?? []) request.onActivity?.(activity);
      const pending = new Promise<AiDocumentJobResult>((resolve) => {
        finish = resolve;
      });
      const failed: AiDocumentJobResult | null = params.fail
        ? {
            ok: false,
            cancelled: false,
            code: params.fail.code,
            ...(params.fail.reason ? { reason: params.fail.reason } : {}),
            ...(params.fail.detail ? { detail: params.fail.detail } : {}),
            ...(params.fail.failureCategory
              ? { failureCategory: params.fail.failureCategory }
              : {}),
            ...(params.fail.httpStatus !== undefined ? { httpStatus: params.fail.httpStatus } : {}),
            ...(params.fail.failureTechnical
              ? { failureTechnical: params.fail.failureTechnical }
              : {}),
          }
        : null;
      return {
        start: () => (failed ? Promise.resolve(failed) : pending),
        cancel: () => finish?.({ ok: false, cancelled: true, code: "model" }),
        ...(params.resume
          ? {
              resume: () =>
                new Promise<AiDocumentJobResult>((resolve) => {
                  resumeFinish = resolve;
                }),
            }
          : {}),
      };
    },
    onChange: () => publish(),
  });
  const view = signal(session.view());
  publish = () => view.set(session.view());
  const files = createPlatformDocumentFiles();

  void (async () => {
    await Promise.all([loadModelsState(), presetsStore.load(), loadLanguage()]);
    session.restorePreferences({
      presetId: "ai-page",
      route: "ai",
      sourceLanguage: "en",
      targetLanguage: "zh",
    });
    session.select({
      name: params.fileName,
      bytes: Uint8Array.from([1, 2, 3]),
      mediaType: params.mediaType,
      sourcePath: `C:\\Docs\\${params.fileName}`,
    });
    ready.set(true);
  })();

  return (
    <View class="flex-1">
      <If when={ready()}>
        <DocumentTranslationPage
          view={view()}
          session={session}
          files={files}
          onOpenPresets={() => {}}
        />
      </If>
    </View>
  );
}

mount(StageApp);
