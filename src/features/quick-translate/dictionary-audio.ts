import { Sound } from "nsh";
import { join } from "path";
import { appDataDirectory } from "../../services/app-data";
import {
  playLocalAudioBytes,
  type LocalAudioPlaybackHandle,
} from "../../services/local-audio-playback";
import { createLogger } from "../../services/log";

const log = createLogger("dictionary/audio");

const DICTIONARY_PLAYBACK_DIRECTORY = "dictionary-playback";
const ACCESS_DENIED_ERROR = "ERR_ACCESS_DENIED";
const PLATFORM_UNAVAILABLE_ERROR = "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM";

interface RecordingFormat {
  extension: string;
  mimeType: string;
}

export interface DictionaryAudioHooks {
  onPlaying?: () => void;
  /** Test seam for replacing the `AudioPlayer` fallback when `Sound.load` rejects. */
  playRecording?: (bytes: Uint8Array, format: RecordingFormat) => LocalAudioPlaybackHandle | null;
}

export type DictionaryAudioClip = Pick<
  Awaited<ReturnType<typeof Sound.load>>,
  "play" | "stop" | "dispose" | "duration"
>;

export interface DictionaryAudioLoader {
  load(bytes: Uint8Array): Promise<DictionaryAudioClip>;
}

export const nativeDictionaryAudioLoader: DictionaryAudioLoader = {
  load: (bytes) => Sound.load(bytes),
};

export type DictionaryAudioOutcome = "played" | "stale" | "failed";

export interface DictionaryAudio {
  /**
   * Replaces the current clip and resolves when it ends naturally. Stopping or
   * replacing the clip first resolves the pending play as `stale`.
   */
  play(bytes: Uint8Array, isCurrent: () => boolean): Promise<DictionaryAudioOutcome>;
  stop(): void;
  dispose(): void;
}

/** A single-clip player: loading a new clip stops and frees the previous one. */
export function createDictionaryAudio(
  loader: DictionaryAudioLoader = nativeDictionaryAudioLoader,
  hooks?: DictionaryAudioHooks,
): DictionaryAudio {
  let clip: DictionaryAudioClip | null = null;
  let recording: LocalAudioPlaybackHandle | null = null;
  let settleClip: ((outcome: "played" | "stale") => void) | null = null;
  let token = 0;

  const release = (target: DictionaryAudioClip | null) => {
    if (!target) return;
    try {
      target.stop();
    } catch {
      // The clip is already gone.
    }
    try {
      target.dispose();
    } catch {
      // The clip is already gone.
    }
  };

  const stop = () => {
    token++;
    const current = clip;
    clip = null;
    release(current);
    const settle = settleClip;
    settleClip = null;
    settle?.("stale");
    recording?.stop();
    recording = null;
  };

  return {
    async play(bytes, isCurrent) {
      stop();
      const id = token;
      const active = () => id === token && isCurrent();
      let loaded: DictionaryAudioClip;
      try {
        loaded = await loader.load(bytes);
      } catch (error) {
        if (!active()) return "stale";
        const code = readErrorCode(error);
        const message = error instanceof Error ? error.message : String(error);
        const format = recordingType(bytes);
        const allowFallback = shouldFallbackToPlayer(code) && format !== null;
        log.warn("sound load failed", {
          code,
          message,
          format: format?.extension ?? null,
          fallback: allowFallback,
        });
        if (!allowFallback) return "failed";
        const pending = hooks?.playRecording
          ? hooks.playRecording(bytes, format)
          : playRecording(bytes, format, hooks);
        if (!pending) return "failed";
        recording = pending;
        const outcome = await pending.result;
        if (!active()) return "stale";
        recording = null;
        if (outcome.status === "ended") return "played";
        if (outcome.status === "failed") {
          log.warn("audio player fallback failed", { failure: outcome.failure });
        }
        return "failed";
      }
      if (!active()) {
        release(loaded);
        return "stale";
      }
      clip = loaded;
      try {
        loaded.play();
        hooks?.onPlaying?.();
      } catch (error) {
        if (clip === loaded) {
          clip = null;
          release(loaded);
        }
        log.warn("sound play failed", {
          code: readErrorCode(error),
          message: error instanceof Error ? error.message : String(error),
        });
        return "failed";
      }
      if (!active() || clip !== loaded) {
        if (clip === loaded) {
          clip = null;
          release(loaded);
        }
        return "stale";
      }
      return await new Promise<DictionaryAudioOutcome>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        let settled = false;
        const finish = (outcome: "played" | "stale") => {
          if (settled) return;
          settled = true;
          if (timer !== null) clearTimeout(timer);
          if (settleClip === finish) settleClip = null;
          if (clip === loaded) {
            clip = null;
            release(loaded);
          }
          resolve(outcome);
        };
        settleClip = finish;
        // `Sound` has no ended event; its duration is the only signal that playback is over.
        timer = setTimeout(() => finish(active() ? "played" : "stale"), clipDurationMs(loaded));
      });
    },
    stop,
    dispose() {
      stop();
    },
  };
}

function clipDurationMs(clip: DictionaryAudioClip): number {
  const seconds = clip.duration;
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

function readErrorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    return typeof error.code === "string" ? error.code : null;
  }
  return null;
}

function shouldFallbackToPlayer(code: string | null): boolean {
  return code !== ACCESS_DENIED_ERROR && code !== PLATFORM_UNAVAILABLE_ERROR;
}

function recordingType(bytes: Uint8Array): RecordingFormat | null {
  const head = new TextDecoder().decode(bytes.subarray(0, 12));
  if (head.startsWith("RIFF") && head.slice(8) === "WAVE") {
    return { extension: "wav", mimeType: "audio/wav" };
  }
  if (head.startsWith("OggS")) {
    return { extension: "ogg", mimeType: "audio/ogg" };
  }
  const second = bytes[1] ?? 0;
  if (head.startsWith("ID3") || (bytes[0] === 0xff && (second & 0xe0) === 0xe0)) {
    return { extension: "mp3", mimeType: "audio/mpeg" };
  }
  return null;
}

function playRecording(
  bytes: Uint8Array,
  format: RecordingFormat,
  hooks?: { onPlaying?: () => void },
): LocalAudioPlaybackHandle | null {
  const root = appDataDirectory();
  return playLocalAudioBytes(
    bytes,
    {
      directory: root === null ? null : join(root, DICTIONARY_PLAYBACK_DIRECTORY),
      name: `pronunciation-${crypto.randomUUID()}.${format.extension}`,
      label: DICTIONARY_PLAYBACK_DIRECTORY,
      mimeType: format.mimeType,
    },
    hooks,
  );
}
