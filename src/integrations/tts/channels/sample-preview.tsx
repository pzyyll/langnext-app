import { cleanup, effect, signal, Text, untracked } from "nsh";
import { t } from "nsh/i18n";
import type {
  CapabilityChannelDefinition,
  ChannelBinding,
  ChannelSettingsHost,
} from "../../../framework/integrations";
import type { LanguageId } from "../../../framework/languages";
import type { TtsChannelInput, TtsSynthesis } from "../types";
import { ttsHostServices } from "./host";

type PreviewPhase = "idle" | "loading" | "playing";

export interface TtsSamplePreviewProps<C> {
  definition: CapabilityChannelDefinition<C, TtsChannelInput, TtsSynthesis>;
  /** Draft binding; read at press time so a preview reflects unsaved edits. */
  binding: ChannelBinding<C>;
  host: ChannelSettingsHost;
  language: () => LanguageId;
  /** Why the button refuses to start, from the definition's draft rules. */
  disabled: () => boolean;
  note: () => string | undefined;
  /** Optional line above the button, such as the resolved Google voice. */
  label?: () => string | null;
  labelClass?: () => string;
  labelTestID?: string;
}

/**
 * Publishes the Play sample control to the host's action row, where it sits left of Save, and
 * renders the voice line and playback failure above that row.
 */
export function TtsSamplePreview<C>(props: TtsSamplePreviewProps<C>) {
  const phase = signal<PreviewPhase>("idle");
  const error = signal<string | null>(null);
  const ready = signal(false);
  let mounted = true;
  let token = 0;
  let abort: AbortController | null = null;
  let stop: (() => void) | null = null;

  cleanup(() => {
    mounted = false;
    token += 1;
    abort?.abort();
    abort = null;
    stop?.();
    stop = null;
  });

  effect(() => {
    const busy = phase() !== "idle";
    untracked(() => props.host.onPreviewBusyChange?.(busy));
  });
  cleanup(() => props.host.onPreviewBusyChange?.(false));

  effect(() => {
    const audio = props.host.audio;
    if (audio === undefined) {
      untracked(() => ready.set(false));
      return;
    }
    void audio.canPlay().then((can) => {
      if (mounted) ready.set(can);
    });
  });

  const controlsLocked = () => phase() !== "idle";
  const previewDisabled = () => {
    if (controlsLocked()) return false;
    return !ready() || props.disabled();
  };
  const previewNote = (): string | undefined => {
    if (!ready()) return t("settings.tts.previewUnavailable");
    return props.disabled() ? props.note() : undefined;
  };
  const previewLabel = (): string => {
    if (phase() === "loading") return t("common.cancel");
    if (phase() === "playing") return t("settings.tts.stop");
    return t("settings.tts.preview");
  };

  const previewTooltip = (): string | undefined => (previewDisabled() ? previewNote() : undefined);

  // The host owns the action row, so the preview registers a control instead of rendering a
  // second row of its own beside Save.
  effect(() => {
    untracked(() =>
      props.host.onActionControlChange?.({
        testID: "settings-tts-preview",
        label: previewLabel,
        disabled: previewDisabled,
        tooltip: previewTooltip,
        press: () => void play(),
      }),
    );
  });
  cleanup(() => props.host.onActionControlChange?.(null));

  const cancel = () => {
    token += 1;
    abort?.abort();
    abort = null;
    stop?.();
    stop = null;
    phase.set("idle");
    error.set(null);
  };

  const fail = (message: string) => {
    phase.set("idle");
    error.set(message);
  };

  const play = async () => {
    if (phase() === "loading" || phase() === "playing") {
      cancel();
      return;
    }
    if (previewDisabled()) return;
    const current = token + 1;
    token = current;
    const controller = new AbortController();
    abort = controller;
    error.set(null);
    phase.set("loading");
    const credential = await props.host.readSavedCredential();
    if (!mounted || current !== token) return;
    if (credential === null) {
      fail(t("settings.tts.previewNeedsKey"));
      return;
    }
    const binding = props.binding;
    const requested: TtsChannelInput = {
      text: "",
      language: props.language(),
      sample: true,
      signal: controller.signal,
    };
    const prepared = props.definition.prepare?.(binding, requested);
    if (prepared === undefined) {
      fail(t("settings.tts.previewUnavailable"));
      return;
    }
    if (!prepared.ok) {
      fail(prepared.message);
      return;
    }
    const synthesized = await props.definition.execute(
      binding,
      prepared.input,
      ttsHostServices(credential),
    );
    if (!mounted || current !== token || controller.signal.aborted) return;
    if (synthesized.status === "cancelled") {
      phase.set("idle");
      return;
    }
    if (synthesized.status === "failed") {
      const key = props.definition.failureKey(synthesized.failure);
      fail(t(key ?? "settings.tts.failure.playback"));
      return;
    }
    const audio = props.host.audio;
    if (audio === undefined) {
      fail(t("settings.tts.previewUnavailable"));
      return;
    }
    const play = synthesized.container === "wav" ? audio.playWav : audio.playMp3;
    const playback = play(synthesized.audio, {
      onPlaying: () => {
        if (!mounted || current !== token) {
          playback.stop();
          return;
        }
        phase.set("playing");
      },
    });
    stop = () => playback.stop();
    const played = await playback.result;
    if (!mounted || current !== token) return;
    stop = null;
    phase.set("idle");
    if (played.status === "failed") error.set(t("settings.tts.failure.playback"));
  };

  return (
    <>
      <If when={error() !== null}>
        <Text testID="settings-tts-preview-error" role="alert" class="text-sm text-destructive-ink">
          {error()}
        </Text>
      </If>
      <If when={props.label !== undefined && props.label() !== null}>
        <Text
          testID={props.labelTestID}
          class={props.labelClass?.() ?? "text-xs text-muted-foreground"}
        >
          {props.label?.()}
        </Text>
      </If>
    </>
  );
}
