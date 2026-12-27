import {
  mount,
  signal,
  Storage,
  Text,
  View,
  type Accessor,
  type ClipboardModule,
  type ClipboardWrite,
} from "nsh";
import { t } from "nsh/i18n";
import { initializeAiModules } from "../../../../src/app/ai-setup";
import { registerOnlineDictionaryChannel } from "./online-dictionary-channel";

function googleTtsConfig(): ReturnType<typeof googleCloudTtsConfig.defaults> {
  const binding = ttsChannels.binding("google-cloud");
  return binding === null
    ? googleCloudTtsConfig.defaults()
    : (binding.config as ReturnType<typeof googleCloudTtsConfig.defaults>);
}
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import {
  detectLanguage,
  type DetectLanguageOptions,
  type LanguageDetectionResult,
} from "../../../../src/features/language-detection/detect";
import { languageDetectionPreferences } from "../../../../src/features/language-detection/preferences";
import type {
  DictionaryChannelLookup,
  LookupWordOutcome,
} from "../../../../src/features/dictionary/lookup";
import type { WordbookResult } from "../../../../src/integrations/wordbook/types";
import { dictionaryChannels } from "../../../../src/features/dictionary/store";
import { detectChannels } from "../../../../src/features/language-detection/store";
import { loadModelsState } from "../../../../src/features/models/store";
import { createPresetsStore } from "../../../../src/features/presets/store";
import { loadAppearance } from "../../../../src/features/settings/appearance";
import { loadLanguage } from "../../../../src/features/settings/language";
import { googleCloudTtsConfig } from "../../../../src/integrations/tts";
import { ttsChannels } from "../../../../src/features/tts/store";
import {
  createQuickTranslatePreferencesStore,
  type QuickTranslatePreferencesStore,
} from "../../../../src/features/quick-translate/preferences";
import type {
  TranslateWithPresetInput,
  TranslateWithPresetOptions,
  TranslateWithPresetResult,
} from "../../../../src/modules/translation/types";
import { translateWithPreset } from "../../../../src/features/presets/translate";
import { DockedDictionaryDrawer } from "../../../../src/features/quick-translate/dictionary-drawer";
import { QuickTranslateLanguageBar } from "../../../../src/features/quick-translate/language-menu";
import {
  QuickTranslateFooter,
  QuickTranslatePopup,
  type QuickTranslateOcrStatus,
} from "../../../../src/features/quick-translate/popup";
import { createDictionarySelectionCoordinator } from "../../../../src/features/quick-translate/selection-coordinator";
import {
  createQuickTranslateSession,
  type QuickTranslateSessionOptions,
  type SourceDelivery,
} from "../../../../src/features/quick-translate/session";
import { createQuickSpeechCoordinator } from "../../../../src/features/quick-translate/speech";
import {
  QuickTranslateSplitLayout,
  resolveEffectiveAsideWidth,
} from "../../../../src/features/quick-translate/split-layout";

export type HarnessMode =
  | "live"
  | "preset-load-error-then-recover"
  | "clipboard-error"
  | "clipboard-deferred"
  | "out-of-order"
  | "dictionary-deferred"
  | "dictionary-compare-stale"
  | "dictionary-delivery"
  | "dictionary-compare-actions"
  | "late-after-close"
  | "language-resolution"
  | "ocr-status"
  | "streaming"
  | "multi-card"
  | "cancelled-query"
  | "cancelled-reverse"
  | "source-history"
  | "tts-switch";

export const POPUP_HARNESS_MODE_KEY = "__test.qt.popupMode";

initializeAiModules();
registerOnlineDictionaryChannel();

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function PopupSessionView(
  props: QuickTranslateSessionOptions & {
    ocrState?: Accessor<QuickTranslateOcrStatus>;
    windowVisible?: Accessor<boolean>;
  },
) {
  const session = createQuickTranslateSession(props);
  const speech = createQuickSpeechCoordinator({ session });
  const selection = createDictionarySelectionCoordinator({ session });
  const scrollRevision = signal(0);
  const sourceDetached = signal(false);
  const preferredAsideWidth = signal<number | null>(null);
  let lastScrollOffset = { x: 0, y: 0 };
  const isDrawerOpen = () => {
    const drawer = session.dictionaryDrawer();
    return drawer.open && drawer.active !== null;
  };
  const asideWidthBounds = () =>
    resolveEffectiveAsideWidth({
      preferredWidth: preferredAsideWidth(),
    });
  return (
    <Card class="min-h-0 flex-1 gap-0 overflow-hidden p-0">
      <View
        testID={sourceDetached() ? "harness-source-detached" : undefined}
        class="shrink-0 flex-row items-center justify-between border-b border-border px-4 py-2"
      >
        <QuickTranslateLanguageBar
          sourceLanguage={session.sourceLanguage()}
          targetLanguage={session.targetLanguage()}
          sourceDetection={session.sourceDetection()}
          canSwap={session.canSwapLanguages()}
          onSelectSourceLanguage={(language) => session.handleSourceLanguageChange(language)}
          onSelectTargetLanguage={(language) => session.handleTargetLanguageChange(language)}
          onSwapLanguages={() => session.handleSwapLanguages()}
          onSourceOpenChange={(open) => session.notifyOverlayOpenChange("source-language", open)}
          onTargetOpenChange={(open) => session.notifyOverlayOpenChange("target-language", open)}
        />
      </View>
      <QuickTranslateSplitLayout
        scrollTestID="harness-popup-scroll"
        onScroll={({ offset }) => {
          if (offset.x === lastScrollOffset.x && offset.y === lastScrollOffset.y) return;
          lastScrollOffset = offset;
          scrollRevision.update((revision) => revision + 1);
        }}
        content={
          <QuickTranslatePopup
            session={session}
            onAttachSourceInput={(input) => {
              if (!input) sourceDetached.set(true);
            }}
            markdownEnabled={props.preferences?.preferences().markdownEnabled ?? false}
            ocrState={props.ocrState}
            scrollRevision={() => scrollRevision()}
            windowVisible={props.windowVisible}
            speech={speech}
            selection={selection}
          />
        }
        drawerOpen={isDrawerOpen()}
        drawerWidth={asideWidthBounds().width}
        maxDrawerWidth={asideWidthBounds().maxWidth}
        onDrawerResize={(width) => preferredAsideWidth.set(width)}
        drawer={
          <DockedDictionaryDrawer
            state={session.dictionaryDrawer()}
            speech={speech}
            onBack={session.handleLookupBack}
            onPromote={session.handlePromoteDictionaryTerm}
            onClose={session.handleCloseDictionaryDrawer}
            onRetry={session.handleRetryDictionaryDrawer}
            onSelectCompareTab={session.handleSelectDictionarySource}
            ankiEnabled={session.ankiEnabled()}
            onAddToAnki={session.handleAddDrawerDictionaryToAnki}
            onDismissAnkiError={session.handleDismissDrawerDictionaryAnkiError}
            onOverlayOpenChange={(open) =>
              session.notifyOverlayOpenChange("dictionary-sources", open)
            }
            onDrillDown={(term) =>
              session.handleLookupSelection({ term, region: "drawer" }, { drillDown: true })
            }
            onSelectionChange={(event, fullText) =>
              selection.handleSelection("drawer", event, { fullText })
            }
            selectionMenu={selection.selectionMenu()}
          />
        }
        footer={<QuickTranslateFooter session={session} />}
      />
    </Card>
  );
}

function PopupHarnessApp(props: {
  mode: HarnessMode;
  prefs: QuickTranslatePreferencesStore;
  onToggleWriteFail: () => void;
}) {
  const popupOpen = signal(true);
  const windowVisible = signal(true);
  const sourceText = signal("");
  const sourceDelivery = signal<SourceDelivery | null>(null);
  let deliverySeq = 0;
  const ankiNote = signal("");
  let ankiDeferred: Deferred<WordbookResult> | null = null;
  const ocrState = signal<QuickTranslateOcrStatus>({ phase: "idle", message: null });
  const presetsErrorFail = signal(props.mode === "preset-load-error-then-recover");
  const translateCalls = signal<string[]>([]);
  const historyWrites = signal<string[]>([]);
  const abortEvents = signal<string[]>([]);
  const languageCalls = signal<string[]>([]);
  const languageAborts = signal<string[]>([]);
  let languageDeferred: Deferred<LanguageDetectionResult> | null = null;

  const detectStub = async (
    text: string,
    detectors: Parameters<typeof detectLanguage>[1],
    options?: DetectLanguageOptions,
  ): Promise<LanguageDetectionResult> => {
    const seq = languageCalls().length + 1;
    languageCalls.set([...languageCalls(), text]);
    options?.signal?.addEventListener("abort", () => {
      languageAborts.set([...languageAborts(), `aborted-${seq}`]);
    });
    if (props.mode === "language-resolution" || props.mode === "ocr-status") {
      languageDeferred = createDeferred<LanguageDetectionResult>();
      return languageDeferred.promise;
    }
    return detectLanguage(text, detectors, options);
  };

  const customStorage = {
    async getItem(key: string) {
      if (presetsErrorFail()) {
        throw new Error("Presets disk failure");
      }
      return Storage.getItem(key);
    },
    setItem: (key: string, value: string) => Storage.setItem(key, value),
    removeItem: (key: string) => Storage.removeItem(key),
  };

  const store = createPresetsStore(customStorage, () => []);
  void store.load();

  let firstDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let secondDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let thirdDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let fourthDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let fifthDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let streamDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let cancelledDeferred: Deferred<TranslateWithPresetResult> | null = null;
  let streamOnText: ((text: string) => void) | null = null;
  let dictDeferred: Deferred<LookupWordOutcome> | null = null;
  const compareDeferred: Deferred<DictionaryChannelLookup>[] = [];
  let clipboardDeferred: {
    resolve: (value: ClipboardWrite) => void;
    reject: (err: Error) => void;
  } | null = null;

  const translateStub = async (
    input: TranslateWithPresetInput,
    options?: TranslateWithPresetOptions,
  ): Promise<TranslateWithPresetResult> => {
    const seq = translateCalls().length + 1;
    translateCalls.set([
      ...translateCalls(),
      `${input.preset.id}:${input.templateId ?? "default"}:${input.sourceLanguage}->${input.targetLanguage}:${input.sourceText}`,
    ]);
    options?.signal?.addEventListener("abort", () => {
      abortEvents.set([...abortEvents(), `aborted-${seq}`]);
    });

    if (props.mode === "out-of-order" || props.mode === "multi-card") {
      if (seq === 1) {
        firstDeferred = createDeferred<TranslateWithPresetResult>();
        return firstDeferred.promise;
      }
      if (seq === 2) {
        secondDeferred = createDeferred<TranslateWithPresetResult>();
        return secondDeferred.promise;
      }
      if (seq === 3) {
        thirdDeferred = createDeferred<TranslateWithPresetResult>();
        return thirdDeferred.promise;
      }
      if (seq === 4) {
        fourthDeferred = createDeferred<TranslateWithPresetResult>();
        return fourthDeferred.promise;
      }
      if (seq === 5) {
        fifthDeferred = createDeferred<TranslateWithPresetResult>();
        return fifthDeferred.promise;
      }
    }

    if (props.mode === "streaming") {
      streamDeferred = createDeferred<TranslateWithPresetResult>();
      streamOnText = options?.onText ?? null;
      options?.onText?.("Bon");
      return streamDeferred.promise;
    }

    if (props.mode === "late-after-close") {
      firstDeferred = createDeferred<TranslateWithPresetResult>();
      return firstDeferred.promise;
    }

    if (props.mode === "cancelled-query") {
      cancelledDeferred = createDeferred<TranslateWithPresetResult>();
      return cancelledDeferred.promise;
    }
    if (props.mode === "cancelled-reverse") {
      if (seq > 1) return { status: "cancelled" };
      return { status: "success", text: "Bonjour", modelId: "m-1", templateId: "tpl-1" };
    }

    return translateWithPreset(input, {
      ...options,
      readDeepLCredential: (presetId) => store.readDeepLCredential(presetId),
      readDeepLXToken: (credentialRef) => store.readDeepLXToken(credentialRef),
      readGoogleCloudCredential: (presetId) => store.readGoogleCloudCredential(presetId),
    });
  };

  const clipboardStub: Pick<ClipboardModule, "writeText"> | undefined =
    props.mode === "clipboard-error"
      ? {
          async writeText(): Promise<ClipboardWrite> {
            throw new Error("Clipboard locked");
          },
        }
      : props.mode === "clipboard-deferred"
        ? {
            writeText() {
              return new Promise<ClipboardWrite>((resolve, reject) => {
                clipboardDeferred = { resolve, reject };
              });
            },
          }
        : undefined;

  return (
    <View class="flex-1 bg-background p-3 text-foreground">
      <View class="mb-2 flex-row flex-wrap items-center gap-2">
        <Button
          testID="harness-toggle-auto"
          size="xs"
          variant="outline"
          label={
            props.prefs.autoTranslate()
              ? t("quickTranslate.disableAutoTranslate")
              : t("quickTranslate.enableAutoTranslate")
          }
          onPress={() =>
            void props.prefs.savePopupState({ autoTranslate: !props.prefs.autoTranslate() })
          }
        />
        <Button
          testID="harness-toggle-open"
          size="xs"
          variant="outline"
          label={popupOpen() ? "Close Harness Popup" : "Open Harness Popup"}
          onPress={() => {
            if (popupOpen()) {
              popupOpen.set(false);
              sourceText.set("");
            } else {
              popupOpen.set(true);
            }
          }}
        />
        <If when={props.mode === "tts-switch"}>
          <Button
            testID="harness-activate-google-tts"
            size="xs"
            variant="outline"
            label="Activate Google TTS"
            onPress={() => void ttsChannels.setEnabled("google-cloud", true)}
          />
          <Button
            testID="harness-save-inactive-google"
            size="xs"
            variant="outline"
            label="Save inactive Google"
            onPress={() =>
              void ttsChannels.save("google-cloud", googleTtsConfig(), {
                mode: "replace",
                value: { apiKey: "next-google-key" },
              })
            }
          />
          <Button
            testID="harness-change-google-preferences"
            size="xs"
            variant="outline"
            label="Change Google preferences"
            onPress={() =>
              void ttsChannels.save(
                "google-cloud",
                { preferences: { ...googleTtsConfig().preferences, speakingRate: 1.5 } },
                { mode: "keep" },
              )
            }
          />
        </If>
        <If when={props.mode === "preset-load-error-then-recover"}>
          <Button
            testID="harness-fix-storage"
            size="xs"
            variant="outline"
            label="Fix Storage"
            onPress={() => presetsErrorFail.set(false)}
          />
        </If>
        <If when={props.mode === "clipboard-deferred"}>
          <View class="flex-row gap-1">
            <Button
              testID="harness-resolve-clipboard"
              size="xs"
              variant="outline"
              label="Resolve Clipboard"
              onPress={() => clipboardDeferred?.resolve("written")}
            />
            <Button
              testID="harness-reject-clipboard"
              size="xs"
              variant="outline"
              label="Reject Clipboard"
              onPress={() => clipboardDeferred?.reject(new Error("Clipboard locked"))}
            />
          </View>
        </If>
        <If when={props.mode === "cancelled-query"}>
          <Button
            testID="harness-resolve-cancelled"
            size="xs"
            variant="outline"
            label="Resolve Cancelled"
            onPress={() => cancelledDeferred?.resolve({ status: "cancelled" })}
          />
        </If>
        <If when={props.mode === "streaming"}>
          <View class="flex-row gap-1">
            <Button
              testID="harness-complete-stream"
              size="xs"
              variant="outline"
              label="Complete Stream"
              onPress={() => {
                streamOnText?.("Bonjour");
                streamDeferred?.resolve({
                  status: "success",
                  text: "Bonjour",
                  modelId: "m-1",
                  templateId: "tpl-1",
                });
              }}
            />
            <Button
              testID="harness-fail-stream"
              size="xs"
              variant="outline"
              label="Fail Stream"
              onPress={() => {
                streamDeferred?.resolve({
                  status: "failed",
                  error: {
                    kind: "provider",
                    code: "invalid_response",
                    message: t("protocol.error.streamInterrupted"),
                  },
                });
              }}
            />
          </View>
        </If>
        <If when={props.mode === "out-of-order"}>
          <View class="flex-row gap-1">
            <Button
              testID="harness-resolve-second"
              size="xs"
              variant="outline"
              label="Resolve 2"
              onPress={() =>
                secondDeferred?.resolve({
                  status: "success",
                  text: "Result 2",
                  modelId: "m-1",
                  templateId: "tpl-1",
                })
              }
            />
            <Button
              testID="harness-resolve-first"
              size="xs"
              variant="outline"
              label="Resolve 1"
              onPress={() =>
                firstDeferred?.resolve({
                  status: "success",
                  text: "Result 1",
                  modelId: "m-1",
                  templateId: "tpl-1",
                })
              }
            />
          </View>
        </If>
        <If when={props.mode === "dictionary-compare-actions"}>
          <Text testID="harness-anki-note">{ankiNote()}</Text>
          <Button
            testID="harness-resolve-anki"
            size="xs"
            variant="outline"
            label="Resolve Anki"
            onPress={() => ankiDeferred?.resolve({ ok: true })}
          />
        </If>
        <If when={props.mode === "source-history"}>
          <View class="flex-row gap-1">
            <Button
              testID="harness-deliver-ocr"
              size="xs"
              variant="outline"
              label="Deliver OCR"
              onPress={() => {
                deliverySeq += 1;
                sourceText.set("Captured sentence");
                sourceDelivery.set({ kind: "ocr", seq: deliverySeq });
              }}
            />
            <Button
              testID="harness-deliver-clipboard"
              size="xs"
              variant="outline"
              label="Deliver Clipboard"
              onPress={() => {
                deliverySeq += 1;
                sourceText.set("Incoming clipboard");
                sourceDelivery.set({ kind: "clipboard", seq: deliverySeq });
              }}
            />
          </View>
        </If>
        <If when={props.mode === "dictionary-delivery"}>
          <Button
            testID="harness-deliver-word"
            size="xs"
            variant="outline"
            label="Deliver Word"
            onPress={() => {
              deliverySeq += 1;
              sourceText.set("css");
              sourceDelivery.set({ kind: "clipboard", seq: deliverySeq });
            }}
          />
        </If>
        <If when={props.mode === "dictionary-compare-stale"}>
          <Button
            testID="harness-resolve-compare"
            size="xs"
            variant="outline"
            label="Resolve Compare"
            onPress={() => {
              const pending = compareDeferred.shift();
              pending?.resolve({
                kind: "entry",
                entry: {
                  found: true,
                  term: "css",
                  phonetics: [],
                  senses: [{ partOfSpeech: "n.", glosses: ["LATE AI"] }],
                },
              });
            }}
          />
        </If>
        <If when={props.mode === "dictionary-deferred"}>
          <Button
            testID="harness-resolve-dict"
            size="xs"
            variant="outline"
            label="Resolve Dict"
            onPress={() =>
              dictDeferred?.resolve({
                ok: true,
                channelId: "ai",
                result: {
                  kind: "entry",
                  entry: {
                    found: true,
                    term: "ephemeral",
                    phonetics: [],
                    senses: [{ partOfSpeech: "adj.", glosses: ["短暂的"] }],
                  },
                },
              })
            }
          />
        </If>
        <If when={props.mode === "multi-card"}>
          <View class="flex-row flex-wrap gap-1">
            <Button
              testID="harness-fail-first"
              size="xs"
              variant="outline"
              label="Fail 1"
              onPress={() =>
                firstDeferred?.resolve({
                  status: "failed",
                  error: {
                    kind: "provider",
                    code: "timeout",
                    message: "Request timed out for card 1",
                  },
                })
              }
            />
            <Button
              testID="harness-resolve-second"
              size="xs"
              variant="outline"
              label="Resolve 2"
              onPress={() =>
                secondDeferred?.resolve({
                  status: "success",
                  text: "Card 2 Formal Result",
                  modelId: "m-1",
                  templateId: "tpl-2",
                })
              }
            />
            <Button
              testID="harness-resolve-third"
              size="xs"
              variant="outline"
              label="Resolve 3"
              onPress={() =>
                thirdDeferred?.resolve({
                  status: "success",
                  text: "Card 1 Retry Result",
                  modelId: "m-1",
                  templateId: "tpl-1",
                })
              }
            />
            <Button
              testID="harness-resolve-fourth"
              size="xs"
              variant="outline"
              label="Resolve 4"
              onPress={() =>
                fourthDeferred?.resolve({
                  status: "success",
                  text: "Stale Card 2 Late Result",
                  modelId: "m-1",
                  templateId: "tpl-2",
                })
              }
            />
            <Button
              testID="harness-resolve-fifth"
              size="xs"
              variant="outline"
              label="Resolve 5"
              onPress={() =>
                fifthDeferred?.resolve({
                  status: "success",
                  text: "Card 1 Expanded Result",
                  modelId: "m-1",
                  templateId: "tpl-1",
                })
              }
            />
          </View>
        </If>
        <If when={props.mode === "late-after-close"}>
          <Button
            testID="harness-resolve-late"
            size="xs"
            variant="outline"
            label="Resolve Late"
            onPress={() =>
              firstDeferred?.resolve({
                status: "success",
                text: "Stale Late Result",
                modelId: "m-1",
                templateId: "tpl-1",
              })
            }
          />
        </If>
        <If when={props.mode === "language-resolution"}>
          <View class="flex-row flex-wrap gap-1">
            <Button
              testID="harness-resolve-language-fr"
              size="xs"
              variant="outline"
              label="Resolve FR"
              onPress={() => languageDeferred?.resolve({ ok: true, language: "fr" })}
            />
            <Button
              testID="harness-resolve-language-zh"
              size="xs"
              variant="outline"
              label="Resolve ZH"
              onPress={() => languageDeferred?.resolve({ ok: true, language: "zh" })}
            />
            <Button
              testID="harness-resolve-language-und"
              size="xs"
              variant="outline"
              label="Resolve UND"
              onPress={() => languageDeferred?.resolve({ ok: false, code: "unknown_language" })}
            />
          </View>
        </If>
        <If when={props.mode === "ocr-status"}>
          <View class="flex-row flex-wrap gap-1">
            <Button
              testID="harness-ocr-recognizing"
              size="xs"
              variant="outline"
              label="OCR Recognizing"
              onPress={() => ocrState.set({ phase: "recognizing", message: null })}
            />
            <Button
              testID="harness-ocr-error"
              size="xs"
              variant="outline"
              label="OCR Error"
              onPress={() =>
                ocrState.set({ phase: "idle", message: t("ocr.failure.malformedAnswer") })
              }
            />
            <Button
              testID="harness-ocr-idle"
              size="xs"
              variant="outline"
              label="OCR Idle"
              onPress={() => ocrState.set({ phase: "idle", message: null })}
            />
            <Button
              testID="harness-resolve-language-fr"
              size="xs"
              variant="outline"
              label="Resolve FR"
              onPress={() => languageDeferred?.resolve({ ok: true, language: "fr" })}
            />
          </View>
        </If>
        <Text
          testID="harness-history-stats"
          class="pointer-events-none absolute top-0 left-0 size-0.5 overflow-hidden opacity-0"
        >{`history=${historyWrites().length}`}</Text>
        <Text testID="harness-popup-stats">{`calls=${translateCalls().length}|aborts=${abortEvents().join(",")}|detects=${languageCalls().length}|detectAborts=${languageAborts().join(",")}`}</Text>
        <Button
          testID="harness-toggle-window-visible"
          size="xs"
          variant="outline"
          label={windowVisible() ? "Hide Harness Window" : "Show Harness Window"}
          onPress={() => windowVisible.set(!windowVisible())}
        />
        <Button
          testID="harness-toggle-markdown"
          size="xs"
          variant="outline"
          label={
            props.prefs.preferences().markdownEnabled
              ? t("quickTranslate.showPlainText")
              : t("quickTranslate.showMarkdown")
          }
          onPress={() =>
            void props.prefs.savePopupState({
              markdownEnabled: !props.prefs.preferences().markdownEnabled,
            })
          }
        />
        <Button
          testID="harness-toggle-prefs-write-fail"
          size="xs"
          variant="outline"
          label="Toggle Prefs Write Fail"
          onPress={() => props.onToggleWriteFail()}
        />
      </View>

      <If when={popupOpen()}>
        <PopupSessionView
          sourceText={() => sourceText()}
          sourceDelivery={() => sourceDelivery()}
          onSourceTextChange={(text) => sourceText.set(text)}
          autoTranslate={() => props.prefs.autoTranslate()}
          ocrState={() => ocrState()}
          windowVisible={() => windowVisible()}
          presetsStore={store}
          preferences={props.prefs}
          translate={translateStub}
          beginHistoryAction={() => (result) => {
            historyWrites.set([...historyWrites(), result.text]);
          }}
          detectSource={detectStub}
          clipboard={clipboardStub}
          wordbookAvailable={props.mode === "dictionary-compare-actions" ? () => true : undefined}
          wordbookDestination={
            props.mode === "dictionary-compare-actions" ? () => "Anki" : undefined
          }
          collectWordbook={
            props.mode === "dictionary-compare-actions"
              ? (input) => {
                  ankiNote.set(`${input.sourceText}|${input.translatedText}`);
                  ankiDeferred = createDeferred();
                  return ankiDeferred.promise;
                }
              : undefined
          }
          lookupDictionary={
            props.mode === "dictionary-deferred"
              ? () => {
                  dictDeferred = createDeferred<LookupWordOutcome>();
                  return dictDeferred.promise;
                }
              : undefined
          }
          lookupDictionaryChannel={
            props.mode === "dictionary-compare-stale"
              ? (channelId, request) => {
                  if (channelId !== "ai") {
                    const entry = {
                      found: true as const,
                      term: request.term,
                      phonetics: [],
                      senses: [{ partOfSpeech: "n.", glosses: ["local alpha"] }],
                      synonyms: ["beta"],
                      sourceId: "book-a",
                      sourceTitle: "Book A",
                    };
                    const second = {
                      ...entry,
                      senses: [{ partOfSpeech: "n.", glosses: ["local beta"] }],
                      sourceId: "book-b",
                      sourceTitle: "Book B",
                    };
                    return Promise.resolve({
                      kind: "entry" as const,
                      entry,
                      entries: [entry, second],
                    });
                  }
                  const pending = createDeferred<DictionaryChannelLookup>();
                  compareDeferred.push(pending);
                  return pending.promise;
                }
              : undefined
          }
        />
      </If>
    </View>
  );
}

void Promise.all([
  loadAppearance(),
  loadLanguage(),
  loadModelsState(),
  detectChannels.load(),
  languageDetectionPreferences.load(),
  ttsChannels.load(),
  dictionaryChannels.load(),
  Storage.getItem(POPUP_HARNESS_MODE_KEY),
]).then(async ([, , , , , , , modeRaw]) => {
  const mode: HarnessMode =
    modeRaw === "preset-load-error-then-recover" ||
    modeRaw === "clipboard-error" ||
    modeRaw === "clipboard-deferred" ||
    modeRaw === "out-of-order" ||
    modeRaw === "dictionary-deferred" ||
    modeRaw === "dictionary-compare-stale" ||
    modeRaw === "dictionary-delivery" ||
    modeRaw === "dictionary-compare-actions" ||
    modeRaw === "late-after-close" ||
    modeRaw === "language-resolution" ||
    modeRaw === "ocr-status" ||
    modeRaw === "streaming" ||
    modeRaw === "multi-card" ||
    modeRaw === "cancelled-query" ||
    modeRaw === "cancelled-reverse" ||
    modeRaw === "source-history" ||
    modeRaw === "tts-switch"
      ? modeRaw
      : "live";

  let simulateWriteFailure = false;
  const prefs = createQuickTranslatePreferencesStore({
    getItem: (key) => Storage.getItem(key),
    setItem: (key, value) => {
      if (simulateWriteFailure) {
        return Promise.reject(new Error("Simulated prefs write failure"));
      }
      return Storage.setItem(key, value);
    },
  });
  await prefs.load();
  mount(() => (
    <PopupHarnessApp
      mode={mode}
      prefs={prefs}
      onToggleWriteFail={() => {
        simulateWriteFailure = !simulateWriteFailure;
      }}
    />
  ));
});
