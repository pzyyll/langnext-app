import { cleanup, platform, setAccessibilityFocus, signal, Text, View, type ViewRef } from "nsh";
import { t, type TranslationKey } from "nsh/i18n";
import paddleIcon from "../../../../assets/icons/paddlepaddle.svg";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import { Progress } from "../../../components/ui/progress";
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

const BYTES_PER_MEGABYTE = 1_000_000;
const log = createLogger("ocr/paddle");

function formatMegabytes(bytes: number): string {
  return (bytes / BYTES_PER_MEGABYTE).toFixed(1);
}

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
    const committing = signal(false);
    const actionDisabled = () => props.disabled || committing();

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
      <View class="gap-3">
        <View
          class={props.compact ? "gap-2" : "flex-row flex-wrap items-center justify-between gap-3"}
        >
          <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2">
            <Text class="text-sm font-medium text-foreground">
              {t("settings.ocr.paddleModelName")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {t("settings.ocr.paddleSize", { mb: formatMegabytes(model.totalBytes()) })}
            </Text>
          </View>

          <View class="flex-row flex-wrap items-center gap-2">
            <If when={windows() && status() === "ready"}>
              <Badge
                testID="settings-paddle-ready-badge"
                tone="success"
                label={t("settings.ocr.paddleReadyBadge")}
              />
            </If>
            <If when={windows() && status() === "ready" && !configured()}>
              <Button
                testID="settings-paddle-use-installed"
                variant="primary"
                size="sm"
                disabled={actionDisabled()}
                label={t("settings.ocr.paddleUseInstalled")}
                onPress={() => void commitInstalledRevision()}
              />
            </If>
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

        <If when={windows() && status() === "downloading"}>
          <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1">
              <Progress testID="settings-paddle-download-progress-bar" value={model.progress()}>
                <Text
                  testID="settings-paddle-download-progress"
                  class="text-xs text-muted-foreground"
                >
                  {t("settings.ocr.paddleDownloading", {
                    downloaded: formatMegabytes(model.downloadedBytes()),
                    total: formatMegabytes(model.totalBytes()),
                  })}
                </Text>
              </Progress>
            </View>
            <Button
              ref={(node) => {
                cancelNode = node;
              }}
              testID="settings-paddle-cancel"
              variant="outline"
              size="sm"
              disabled={committing()}
              label={t("settings.ocr.paddleCancel")}
              onPress={handleCancel}
            />
          </View>
        </If>

        <If when={windows() && status() === "missing" && configured()}>
          <Text testID="settings-paddle-recovery" role="alert" class="text-sm text-destructive-ink">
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
