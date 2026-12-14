import { t } from "nsh/i18n";
import type { ImageAsset } from "nsh";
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

export type ImageLayoutChannel = "baidu" | "paddle";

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
  | "no-channel"
  | "not-enabled"
  | "position-mode"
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
      id: ImageLayoutChannel;
      binding: ChannelBinding<unknown>;
      /** The channel and mode, already localized, as the row and history show it. */
      label: string;
      /** The channel's own mark, as its definition declares it; null when it has none. */
      icon?: ImageAsset | null;
      iconTone?: "brand" | "monochrome";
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
  channelId?: ImageLayoutChannel;
}

const log = createLogger("ocr/layout");

function selectChannel(
  channels: ImageLayoutChannels,
  id: ImageLayoutChannel,
): ImageLayoutSelection {
  const binding = channels.binding(id);
  if (!binding?.configured) {
    return { ok: false, reason: "no-channel", message: t("imageTranslation.failures.noOcr") };
  }
  if (!binding.enabled) {
    return {
      ok: false,
      reason: "not-enabled",
      message: t("imageTranslation.failures.ocrDisabled"),
    };
  }
  const definition = channels.definition(id);
  const icon = definition?.icon ?? null;
  const iconTone = definition?.iconTone;
  if (id === "paddle") {
    return { ok: true, id, binding, label: t("settings.ocr.paddle"), icon, iconTone };
  }

  const { operation } = binding.config as OcrBaiduConfig;
  if (operation !== "general" && operation !== "accurate") {
    return {
      ok: false,
      reason: "position-mode",
      message: t("imageTranslation.failures.positionMode"),
    };
  }
  const label = definition
    ? `${t(definition.labelKey)} · ${definition.describe(binding)}`
    : t("settings.ocr.baidu");
  return { ok: true, id, binding, label, icon, iconTone };
}

function layoutSelections(channels: ImageLayoutChannels) {
  return channels
    .order()
    .filter((id) => id === "baidu" || id === "paddle")
    .map((id) => selectChannel(channels, id));
}

export function imageLayoutChoices(channels: ImageLayoutChannels = ocrChannels) {
  return layoutSelections(channels).flatMap((choice) =>
    choice.ok
      ? [
          {
            id: choice.id,
            label: choice.label,
            icon: choice.icon ?? null,
            iconTone: choice.iconTone,
          },
        ]
      : [],
  );
}

/** Respect an explicit choice even when unavailable: never retry a local image in the cloud. */
export function selectImageLayoutBinding(
  channels: ImageLayoutChannels = ocrChannels,
  id?: ImageLayoutChannel,
): ImageLayoutSelection {
  if (id) return selectChannel(channels, id);
  const selections = layoutSelections(channels);
  return (
    selections.find((item) => item.ok) ??
    selections.find((item) => !item.ok && item.reason !== "no-channel") ?? {
      ok: false,
      reason: "no-channel",
      message: t("imageTranslation.failures.noOcr"),
    }
  );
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

function sameBinding(left: ChannelBinding<unknown>, right: ChannelBinding<unknown>): boolean {
  return (
    left.enabled === right.enabled &&
    left.configured === right.configured &&
    left.credentialRef === right.credentialRef &&
    JSON.stringify(left.config) === JSON.stringify(right.config)
  );
}

/**
 * Recognizes positioned lines in one working PNG, through the selected channel only.
 * The binding is re-read before the upload so a settings change mid-start sends nothing.
 */
export async function recognizeImageLayout(
  png: Uint8Array,
  options: RecognizeImageLayoutOptions = {},
): Promise<ImageLayoutOutcome> {
  const channels = options.channels ?? ocrChannels;
  if (options.signal?.aborted) return { status: "cancelled" };
  const selection = selectImageLayoutBinding(channels, options.channelId);
  if (!selection.ok)
    return { status: "unavailable", reason: selection.reason, message: selection.message };

  const definition = channels.definition(selection.id) as CapabilityChannelDefinition<
    unknown,
    OcrRecognizeInput,
    OcrChannelOutcome
  > | null;
  if (definition === null) {
    return {
      status: "unavailable",
      reason: "unavailable",
      message: t("imageTranslation.failures.noOcr"),
    };
  }
  const credential =
    selection.id === "paddle"
      ? null
      : await channels.readCredential(selection.binding.credentialRef);
  const readiness = await definition.readiness(selection.binding, ocrHostServices(credential, log));
  if (!readiness.ready) {
    return {
      status: "unavailable",
      reason: "unavailable",
      message: readiness.reason ?? t("imageTranslation.failures.noOcr"),
    };
  }

  const current = channels.binding(selection.id);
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
    log.warn("The OCR layout request failed unexpectedly.");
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
        message: t(definition.failureKey(outcome.failure) ?? "ocr.failure.failed"),
      };
    }
    case "recognized":
      // A channel that ignored the layout request returns no rectangles: refuse to guess.
      return {
        status: "failed",
        message: t(
          selection.id === "baidu" ? "ocr.failure.baiduResponse" : "ocr.failure.paddleFailed",
        ),
      };
  }
}
