import { cleanup, platform, setAccessibilityFocus, signal, Text, View, type ViewRef } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import paddleIcon from "../../../../assets/icons/paddlepaddle.svg";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { ConfirmDialog } from "../../../components/ui/dialog";
import { Icon } from "../../../components/ui/icon";
import { Progress } from "../../../components/ui/progress";
import { toast } from "../../../components/ui/toast";
import type {
  CapabilityChannelDefinition,
  ChannelSettingsProps,
} from "../../../framework/integrations";
import {
  canUsePaddleOcr,
  createPaddleOcrModel,
  defaultPaddleOcrNative,
  PADDLE_OCR_MODEL_REVISION,
  type PaddleOcrNativePort,
} from "../../../platform/paddle-ocr-native";
import type { FetchLike } from "../../../services/http";
import { createLogger } from "../../../services/log";
import { formatModelMegabytes } from "../../../services/model-download";
import {
  isJsonObject,
  OCR_TIMEOUT_MS,
  type OcrChannelOutcome,
  type OcrRecognizeInput,
} from "../recognition";

export interface PaddleOcrConfig {
  modelRevision: string | null;
}

export interface CreatePaddleOcrChannelOptions {
  native?: PaddleOcrNativePort;
  fetchImpl?: FetchLike;
  currentOs?: () => string;
  timeoutMs?: number;
}

const log = createLogger("ocr/paddle");

function parsePaddleOcrConfig(raw: unknown): PaddleOcrConfig | null {
  if (!isJsonObject(raw)) return null;
  if (raw.modelRevision === null) return { modelRevision: null };
  if (typeof raw.modelRevision === "string" && raw.modelRevision.trim().length > 0) {
    return { modelRevision: raw.modelRevision };
  }
  return null;
}

export function isPaddleOcrConfigured(config: PaddleOcrConfig): boolean {
  return config.modelRevision === PADDLE_OCR_MODEL_REVISION;
}

/** Creates the built-in PaddleOCR channel over injectable native/OS seams for testing. */
export function createPaddleOcrChannel(
  options: CreatePaddleOcrChannelOptions = {},
): CapabilityChannelDefinition<PaddleOcrConfig, OcrRecognizeInput, OcrChannelOutcome> {
  const native = options.native ?? defaultPaddleOcrNative;
  const currentOs = options.currentOs ?? (() => platform.os);
  const defaultTimeoutMs = options.timeoutMs ?? OCR_TIMEOUT_MS;
  const model = createPaddleOcrModel({
    native,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    currentOs,
  });
  let nativeBusy = false;

  async function verifyReady(
    config: PaddleOcrConfig,
  ): Promise<{ ready: true } | { ready: false; reason: string }> {
    if (!canUsePaddleOcr(currentOs())) {
      return { ready: false, reason: t("ocr.failure.paddleUnsupported") };
    }
    // `ort` links Windows and Apple Silicon at build time; an Intel Mac loads the
    // library its bundle carries, so ask before offering the model.
    if (!(await native.runtimeAvailable())) {
      return { ready: false, reason: t("ocr.failure.paddleUnsupported") };
    }
    if (!isPaddleOcrConfigured(config)) {
      return { ready: false, reason: t("ocr.failure.unconfigured") };
    }
    try {
      const installed = await native.modelReady();
      if (!installed) {
        return { ready: false, reason: t("ocr.failure.paddleUnavailable") };
      }
      return { ready: true };
    } catch {
      return { ready: false, reason: t("ocr.failure.paddleUnavailable") };
    }
  }

  function OcrPaddleSettings(props: ChannelSettingsProps<PaddleOcrConfig>) {
    const supported = () => canUsePaddleOcr(currentOs());
    const runtime = signal<boolean | null>(null);
    // `ort` links Windows and Apple Silicon at build time; an Intel Mac loads the
    // library its bundle carries, so ask before offering the model.
    const windows = () => supported() && runtime() === true;
    const configured = () => isPaddleOcrConfigured(props.savedBinding.config);
    const status = () => model.status();
    const downloading = () => windows() && status() === "downloading";
    const connecting = () => downloading() && model.downloadedBytes() === 0;
    // Download and ready status bands carry the size, so the name row omits it there.
    const showRowSize = () =>
      status() !== "downloading" && status() !== "ready" && model.totalBytes() > 0;
    const progressBytesLabel = () => {
      const total = model.totalBytes();
      if (connecting() || total <= 0) return t("settings.ocr.paddleConnecting");
      return t("settings.ocr.paddleDownloading", {
        downloaded: formatModelMegabytes(model.downloadedBytes()),
        total: formatModelMegabytes(total),
      });
    };
    const committing = signal(false);
    const removing = signal(false);
    const removeFailed = signal(false);
    const removeDialogOpen = signal(false);
    const actionDisabled = () => props.disabled || committing() || removing();

    let mounted = true;
    let downloadNode: ViewRef | null = null;
    let cancelNode: ViewRef | null = null;
    let retryNode: ViewRef | null = null;

    void (async () => {
      let present = false;
      try {
        present = await native.runtimeAvailable();
      } catch {
        present = false;
      }
      if (!mounted) return;
      runtime.set(present);
      if (supported() && present) void model.checkInstalled();
    })();

    cleanup(() => {
      mounted = false;
      model.cancel();
    });

    async function commitInstalledRevision() {
      if (!mounted || configured()) return;
      committing.set(true);
      try {
        await props.onChange({ modelRevision: PADDLE_OCR_MODEL_REVISION });
      } finally {
        if (mounted) committing.set(false);
      }
    }

    async function openModelFolder() {
      try {
        if (await native.openModelFolder()) return;
        log.warn("The system file manager did not open the PaddleOCR model folder.");
      } catch (error) {
        log.warn("Could not open the PaddleOCR model folder.", error);
      }
      toast.error(t("settings.ocr.paddleOpenFolderFailed"));
    }

    async function handleRemove() {
      if (removing()) return;
      removing.set(true);
      removeFailed.set(false);
      try {
        const saved = await props.onChange({ modelRevision: null });
        if (!mounted || saved === false) return;
        await native.removeModel();
        if (!mounted) return;
        await model.checkInstalled();
      } catch (error) {
        if (mounted) removeFailed.set(true);
        log.warn("Could not remove the downloaded PaddleOCR model.", error);
      } finally {
        if (mounted) removing.set(false);
      }
    }

    async function handleDownload() {
      queueMicrotask(() => {
        if (cancelNode) setAccessibilityFocus(cancelNode);
      });
      const outcome = await model.download();
      if (!mounted) return;
      if (outcome === "ready") {
        await commitInstalledRevision();
        return;
      }
      if (outcome === "error") {
        queueMicrotask(() => {
          if (retryNode) setAccessibilityFocus(retryNode);
        });
      }
    }

    function handleCancel() {
      model.cancel();
      queueMicrotask(() => {
        if (downloadNode) setAccessibilityFocus(downloadNode);
      });
    }

    return (
      <>
        <View class="gap-3">
          <View
            class={
              props.compact ? "gap-2" : "flex-row flex-wrap items-center justify-between gap-3"
            }
          >
            <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
              <Text class="text-sm font-medium text-foreground">
                {t("settings.ocr.paddleModelName")}
              </Text>
              <If when={showRowSize()}>
                <Text
                  testID="settings-paddle-model-size"
                  class="text-xs text-muted-foreground tabular-nums"
                >
                  {t("settings.ocr.paddleSize", { mb: formatModelMegabytes(model.totalBytes()) })}
                </Text>
              </If>
            </View>

            <View class="flex-row flex-wrap items-center gap-2">
              <If when={windows() && status() === "missing"}>
                <Button
                  ref={(node) => {
                    downloadNode = node;
                  }}
                  testID="settings-paddle-download"
                  variant="primary"
                  size="sm"
                  disabled={actionDisabled()}
                  label={t("settings.ocr.paddleDownload")}
                  onPress={() => void handleDownload()}
                />
              </If>
            </View>
          </View>

          <If when={windows() && status() === "ready"}>
            <View
              testID="settings-paddle-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
                <Badge
                  testID="settings-paddle-ready-badge"
                  tone="success"
                  icon="mdi:check"
                  label={t("settings.ocr.paddleReadyBadge")}
                />
                <Text
                  testID="settings-paddle-model-size"
                  class="text-xs text-muted-foreground tabular-nums"
                >
                  {t("settings.ocr.paddleSize", { mb: formatModelMegabytes(model.totalBytes()) })}
                </Text>
              </View>
              <View class="shrink-0 flex-row items-center gap-1">
                <If when={!configured() && !removing()}>
                  <Button
                    testID="settings-paddle-use-installed"
                    variant="primary"
                    size="sm"
                    class="shrink-0"
                    disabled={actionDisabled()}
                    label={t("settings.ocr.paddleUseInstalled")}
                    onPress={() => void commitInstalledRevision()}
                  />
                </If>
                <Button
                  testID="settings-paddle-open-folder"
                  variant="ghost"
                  size="sm"
                  class="shrink-0"
                  accessibilityLabel={t("settings.ocr.paddleOpenFolder")}
                  onPress={() => void openModelFolder()}
                >
                  <Icon name="mdi:folder-outline" tone="foreground" class="size-3.5 shrink-0" />
                  <Text class="text-sm font-medium text-foreground">
                    {t("settings.ocr.paddleOpenFolder")}
                  </Text>
                </Button>
                <Button
                  testID="settings-paddle-remove"
                  variant="destructive-ghost"
                  size="sm"
                  class="shrink-0"
                  disabled={actionDisabled()}
                  accessibilityLabel={t("settings.ocr.paddleRemoveDownload")}
                  onPress={() => removeDialogOpen.set(true)}
                >
                  <Icon
                    name="mdi:delete-outline"
                    tone="destructive-ink"
                    class="size-3.5 shrink-0"
                  />
                  <Text class="text-sm font-medium text-destructive-ink">
                    {t("settings.ocr.paddleRemoveDownload")}
                  </Text>
                </Button>
              </View>
            </View>
          </If>

          <If when={removeFailed()}>
            <Text
              testID="settings-paddle-remove-error"
              role="alert"
              class="text-xs text-destructive-ink"
            >
              {t("settings.ocr.paddleRemoveFailed")}
            </Text>
          </If>

          <If when={downloading()}>
            <View
              testID="settings-paddle-status"
              class="flex-row items-center justify-between gap-3 rounded-lg border border-border bg-surface-subtle px-3.5 py-2.5"
            >
              <View class="min-w-0 flex-1 gap-1.5">
                <View class="flex-row items-center justify-between gap-3">
                  <Text
                    testID="settings-paddle-download-progress"
                    class="min-w-0 flex-1 text-xs text-muted-foreground tabular-nums"
                  >
                    {progressBytesLabel()}
                  </Text>
                  <If when={!connecting()}>
                    <Text
                      testID="settings-paddle-download-percent"
                      class="shrink-0 text-xs font-semibold text-card-foreground tabular-nums"
                    >
                      {`${model.progress()}%`}
                    </Text>
                  </If>
                </View>
                <Progress
                  testID="settings-paddle-download-progress-bar"
                  size="sm"
                  value={model.progress()}
                  indeterminate={connecting()}
                  accessibilityLabel={t("settings.ocr.paddleModelName")}
                />
              </View>
              <Button
                ref={(node) => {
                  cancelNode = node;
                }}
                testID="settings-paddle-cancel"
                variant="outline"
                size="sm"
                class="shrink-0"
                disabled={committing()}
                label={t("settings.ocr.paddleCancel")}
                onPress={handleCancel}
              />
            </View>
          </If>

          <If when={windows() && status() === "missing" && configured()}>
            <Text
              testID="settings-paddle-recovery"
              role="alert"
              class="text-sm text-destructive-ink"
            >
              {t("settings.ocr.paddleRecovery")}
            </Text>
          </If>

          <If when={windows() && status() === "error"}>
            <View class="flex-row items-center justify-between gap-3">
              <Text
                testID="settings-paddle-download-error"
                role="alert"
                class="min-w-0 flex-1 text-sm text-destructive-ink"
              >
                {t("settings.ocr.paddleDownloadError")}
              </Text>
              <Button
                ref={(node) => {
                  retryNode = node;
                }}
                testID="settings-paddle-retry"
                variant="outline"
                size="sm"
                disabled={actionDisabled()}
                label={t("settings.ocr.paddleRetry")}
                onPress={() => void handleDownload()}
              />
            </View>
          </If>

          <If when={!windows()}>
            <Text testID="settings-paddle-unsupported" class="text-sm text-muted-foreground">
              {t("ocr.failure.paddleUnsupported")}
            </Text>
          </If>
        </View>
        <ConfirmDialog
          testID="settings-paddle-remove-dialog"
          open={removeDialogOpen()}
          title={t("settings.ocr.paddleRemoveTitle")}
          description={t("settings.ocr.paddleRemoveDescription")}
          confirmLabel={t("settings.ocr.paddleRemoveConfirm")}
          confirmTestID="settings-paddle-remove-confirm"
          onOpenChange={(open) => removeDialogOpen.set(open)}
          onConfirm={() => {
            removeDialogOpen.set(false);
            void handleRemove();
          }}
        />
      </>
    );
  }

  return {
    id: "paddle",
    capability: "ocr",
    labelKey: "settings.ocr.paddle",
    icon: paddleIcon,
    iconTone: "brand",
    configurable: true,
    portability: { kind: "local-only" },
    settingsSave: "automatic",
    config: {
      parse: parsePaddleOcrConfig,
      defaults: () => ({ modelRevision: null }),
    },
    isConfigured: isPaddleOcrConfigured,
    credential: null,
    describe: (binding) =>
      isPaddleOcrConfigured(binding.config)
        ? t("settings.ocr.paddleReady")
        : t("settings.ocr.notConfigured"),
    readiness: async (binding) => verifyReady(binding.config),
    execute: async (binding, input): Promise<OcrChannelOutcome> => {
      if (input.signal?.aborted) return { status: "cancelled" };

      const ready = await verifyReady(binding.config);
      if (input.signal?.aborted) return { status: "cancelled" };
      if (!ready.ready) {
        return { status: "unavailable", reason: ready.reason };
      }

      if (nativeBusy) {
        log.warn("Skipped local PaddleOCR request while an earlier job is still running.");
        return { status: "failed", failure: "busy" };
      }

      const timeoutMs = input.timeoutMs ?? defaultTimeoutMs;
      nativeBusy = true;

      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let cleanupAbort: (() => void) | undefined;

      const rawJob = native
        .recognize(input.png)
        .catch((error): { status: "failed"; text?: null } => {
          log.warn("Local PaddleOCR execution threw.", error);
          return { status: "failed" };
        })
        .finally(() => {
          nativeBusy = false;
        });

      const outcome = await new Promise<OcrChannelOutcome>((resolve) => {
        const finish = (result: OcrChannelOutcome) => {
          if (settled) return;
          settled = true;
          if (timer !== undefined) clearTimeout(timer);
          cleanupAbort?.();
          resolve(result);
        };

        if (input.signal) {
          const onAbort = () => finish({ status: "cancelled" });
          if (input.signal.aborted) {
            onAbort();
            return;
          }
          input.signal.addEventListener("abort", onAbort, { once: true });
          cleanupAbort = () => input.signal?.removeEventListener("abort", onAbort);
        }

        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
          timer = setTimeout(() => {
            log.warn("Local PaddleOCR request timed out.");
            finish({ status: "failed", failure: "timeout" });
          }, timeoutMs);
        }

        void rawJob.then((result) => {
          if (settled) return;
          switch (result.status) {
            case "recognized": {
              const text = result.text?.trim() ?? "";
              if (!text) {
                finish({ status: "no_text" });
              } else if (input.layout && result.lines?.length) {
                finish({
                  status: "recognized_layout",
                  text,
                  lines: result.lines.map((line, index) => ({ ...line, id: String(index) })),
                });
              } else {
                finish({ status: "recognized", text });
              }
              return;
            }
            case "noText":
              finish({ status: "no_text" });
              return;
            case "unavailable":
              finish({ status: "unavailable", reason: t("ocr.failure.paddleUnavailable") });
              return;
            case "unsupported":
              finish({ status: "unavailable", reason: t("ocr.failure.paddleUnsupported") });
              return;
            case "invalidImage":
              finish({ status: "failed", failure: "invalid_image" });
              return;
            case "busy":
              finish({ status: "failed", failure: "busy" });
              return;
            case "failed":
            default:
              finish({ status: "failed", failure: "failed" });
              return;
          }
        });
      });

      return outcome;
    },
    failureKey: (failure): TranslationKey | null => {
      switch (failure) {
        case "invalid_image":
          return "ocr.failure.invalidImage";
        case "timeout":
          return "ocr.failure.timeout";
        case "busy":
          return "ocr.failure.paddleBusy";
        case "failed":
          return "ocr.failure.paddleFailed";
        default:
          return null;
      }
    },
    Settings: OcrPaddleSettings,
  };
}

export const paddleOcrChannel = createPaddleOcrChannel();
