import { t, type TranslationKey } from "nsh/i18n";
import {
  type CapabilityChannelDefinition,
  type ChannelBinding,
  type CredentialRecord,
} from "../../framework/integrations";
import type { OcrBaiduConfig } from "../../integrations/ocr/channels/baidu";
import {
  type OcrChannelOutcome,
  type OcrLayoutLine,
  type OcrRecognizeInput,
} from "../../integrations/ocr/recognition";
import { createLogger } from "../../services/log";
import { ocrHostServices } from "./host";
import { ocrChannels } from "./store";

/** The Baidu modes that return line rectangles; the `_basic` modes return text only. */
export const IMAGE_LAYOUT_OPERATIONS = ["general", "accurate"] as const;

export type ImageLayoutOperation = (typeof IMAGE_LAYOUT_OPERATIONS)[number];

/** One recognized line: its text and the rectangle it occupies in the image. */
export interface ImageLayoutRegion {
  /** The response index, which is also the region id its translation is associated with. */
  id: string;
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type ImageLayoutUnavailableReason =
  /** No Baidu OCR channel is saved at all. */
  | "no-channel"
  /** Baidu OCR is saved but turned off. */
  | "not-enabled"
  /** Baidu is saved in a text-only mode that returns no rectangles. */
  | "position-mode"
  /** Baidu is saved without readable keys. */
  | "unavailable";

export type ImageLayoutOutcome =
  | { status: "recognized"; text: string; regions: ImageLayoutRegion[] }
  | { status: "no_text" }
  | { status: "cancelled" }
  | {
      status: "unavailable";
      reason: ImageLayoutUnavailableReason;
      /** Already user-facing, and always names the next step. */
      message: string;
    }
  | { status: "failed"; message: string };

/** What the image selector decided without contacting anything. */
export type ImageLayoutSelection =
  | {
      ok: true;
      operation: ImageLayoutOperation;
      binding: ChannelBinding<OcrBaiduConfig>;
      /** The channel and mode, already localized, as the row and history show it. */
      label: string;
    }
  | { ok: false; reason: ImageLayoutUnavailableReason; message: string };

/** The part of the OCR collection one layout call reads. */
export interface ImageLayoutChannels {
  order(): readonly string[];
  binding(id: string): ChannelBinding<unknown> | null;
  definition(id: string): CapabilityChannelDefinition<unknown, unknown, unknown> | null;
  readCredential(credentialRef: string | null): Promise<CredentialRecord | null>;
}

export interface RecognizeImageLayoutOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** The collection to read; the shared OCR store by default. */
  channels?: ImageLayoutChannels;
}

const log = createLogger("ocr/layout");

const BAIDU_LAYOUT_FAILURES: Record<string, TranslationKey> = {
  invalid_image: "ocr.failure.invalidImage",
  image_too_small: "ocr.failure.imageTooSmall",
  image_too_large: "ocr.failure.imageTooLarge",
  credentials: "ocr.failure.baiduCredentials",
  rate_limited: "ocr.failure.baiduLater",
  quota: "ocr.failure.baiduQuota",
  malformed: "ocr.failure.baiduResponse",
  timeout: "ocr.failure.timeout",
  service: "ocr.failure.failed",
};

function positionMode(): ImageLayoutSelection {
  return {
    ok: false,
    reason: "position-mode",
    message: t("imageTranslation.failures.positionMode"),
  };
}

/**
 * Chooses the one channel an image may go to, without uploading it: Baidu must be saved,
 * on, and in a position-bearing mode. Another channel never receives a copy and the
 * saved operation is never changed.
 */
export function selectImageLayoutBinding(
  channels: ImageLayoutChannels = ocrChannels,
): ImageLayoutSelection {
  const binding = channels.binding("baidu");
  if (binding === null || !binding.configured) {
    return { ok: false, reason: "no-channel", message: t("imageTranslation.failures.noOcr") };
  }
  if (!binding.enabled) {
    return {
      ok: false,
      reason: "not-enabled",
      message: t("imageTranslation.failures.ocrDisabled"),
    };
  }
  const config = binding.config as OcrBaiduConfig;
  if (config.operation === "general_basic" || config.operation === "accurate_basic") {
    return positionMode();
  }
  const definition = channels.definition("baidu");
  const label = definition
    ? `${t(definition.labelKey)} · ${definition.describe(binding)}`
    : t("settings.ocr.baidu");
  return {
    ok: true,
    operation: config.operation,
    binding: binding as ChannelBinding<OcrBaiduConfig>,
    label,
  };
}

function mapRegions(lines: readonly OcrLayoutLine[]): ImageLayoutRegion[] {
  return lines.map((line) => ({
    id: line.id,
    text: line.text,
    left: line.left,
    top: line.top,
    width: line.width,
    height: line.height,
  }));
}

function baiduDefinition(
  channels: ImageLayoutChannels,
): CapabilityChannelDefinition<OcrBaiduConfig, OcrRecognizeInput, OcrChannelOutcome> | null {
  const definition = channels.definition("baidu");
  if (definition === null) return null;
  return definition as unknown as CapabilityChannelDefinition<
    OcrBaiduConfig,
    OcrRecognizeInput,
    OcrChannelOutcome
  >;
}

function sameBinding(left: ChannelBinding<unknown>, right: ChannelBinding<unknown>): boolean {
  return (
    left.enabled === right.enabled &&
    left.configured === right.configured &&
    left.credentialRef === right.credentialRef &&
    JSON.stringify(left.config) === JSON.stringify(right.config)
  );
}

/**
 * Recognizes positioned lines in one working PNG, through the selected Baidu mode only.
 * The binding is re-read before the upload so a settings change mid-start sends nothing.
 */
export async function recognizeImageLayout(
  png: Uint8Array,
  options: RecognizeImageLayoutOptions = {},
): Promise<ImageLayoutOutcome> {
  const channels = options.channels ?? ocrChannels;
  if (options.signal?.aborted) return { status: "cancelled" };
  const selection = selectImageLayoutBinding(channels);
  if (!selection.ok)
    return { status: "unavailable", reason: selection.reason, message: selection.message };

  const definition = baiduDefinition(channels);
  if (definition === null) {
    return {
      status: "unavailable",
      reason: "unavailable",
      message: t("imageTranslation.failures.noOcr"),
    };
  }
  const credential = await channels.readCredential(selection.binding.credentialRef);
  const readiness = await definition.readiness(selection.binding, ocrHostServices(credential, log));
  if (!readiness.ready) {
    return {
      status: "unavailable",
      reason: selection.binding.credentialRef === null ? "no-channel" : "unavailable",
      message: readiness.reason ?? t("imageTranslation.failures.noOcr"),
    };
  }

  const current = channels.binding("baidu");
  if (current === null || !sameBinding(current, selection.binding)) {
    return {
      status: "unavailable",
      reason: "no-channel",
      message: t("imageTranslation.failures.noOcr"),
    };
  }

  let outcome: OcrChannelOutcome;
  try {
    outcome = await definition.execute(
      selection.binding,
      {
        png,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        layout: true,
        privatePayloads: true,
      },
      ocrHostServices(credential, log),
    );
  } catch {
    log.warn("The Baidu layout request failed unexpectedly.");
    return { status: "failed", message: t("ocr.failure.failed") };
  }

  switch (outcome.status) {
    case "recognized_layout":
      return { status: "recognized", text: outcome.text, regions: mapRegions(outcome.lines) };
    case "no_text":
      return { status: "no_text" };
    case "cancelled":
      return { status: "cancelled" };
    case "unavailable":
      return { status: "unavailable", reason: "unavailable", message: outcome.reason };
    case "failed": {
      return {
        status: "failed",
        message: t(BAIDU_LAYOUT_FAILURES[outcome.failure] ?? "ocr.failure.failed"),
      };
    }
    case "recognized":
      // A channel that ignored the layout request returns no rectangles: refuse to guess.
      return { status: "failed", message: t("ocr.failure.baiduResponse") };
  }
}
