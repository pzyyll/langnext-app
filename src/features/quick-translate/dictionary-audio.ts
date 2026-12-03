// ABOUTME: One dictionary pronunciation clip at a time, decoded from MDD bytes.
// ABOUTME: Late loads for an inactive document are disposed without playing.
import { Sound } from "nsh";
import { join } from "path";
import { appDataDirectory } from "../../services/app-data";
import {
  playLocalAudioBytes,
  type LocalAudioPlaybackHandle,
} from "../../services/local-audio-playback";

const DICTIONARY_PLAYBACK_DIRECTORY = "dictionary-playback";
const SOUND_QUOTA_ERROR = "ERR_NSH_QUOTA_EXCEEDED";

export type DictionaryAudioClip = Pick<
  Awaited<ReturnType<typeof Sound.load>>,
  "play" | "stop" | "dispose"
>;

export interface DictionaryAudioLoader {
  load(bytes: Uint8Array): Promise<DictionaryAudioClip>;
}

export const nativeDictionaryAudioLoader: DictionaryAudioLoader = {
  load: (bytes) => Sound.load(bytes),
};

export type DictionaryAudioOutcome = "played" | "stale" | "failed";

export interface DictionaryAudio {
  /** Replaces the current clip. A streamed recording reports success at its natural end. */
  play(bytes: Uint8Array, isCurrent: () => boolean): Promise<DictionaryAudioOutcome>;
  stop(): void;
  dispose(): void;
}

/** A single-clip player: loading a new clip stops and frees the previous one. */
export function createDictionaryAudio(
  loader: DictionaryAudioLoader = nativeDictionaryAudioLoader,
  hooks?: { onPlaying?: () => void },
): DictionaryAudio {
  let clip: DictionaryAudioClip | null = null;
  let recording: LocalAudioPlaybackHandle | null = null;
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
        if (!isSoundQuotaError(error)) return "failed";
        const pending = playRecording(bytes, hooks);
        if (!pending) return "failed";
        recording = pending;
        const outcome = await pending.result;
        if (!active()) return "stale";
        recording = null;
        return outcome.status === "ended" ? "played" : "failed";
      }
      if (!active()) {
        release(loaded);
        return "stale";
      }
      clip = loaded;
      try {
        loaded.play();
        hooks?.onPlaying?.();
        return "played";
      } catch {
        clip = null;
        release(loaded);
        return "failed";
      }
    },
    stop,
    dispose() {
      stop();
    },
  };
}

function isSoundQuotaError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === SOUND_QUOTA_ERROR
  );
}

function recordingType(bytes: Uint8Array) {
  const head = new TextDecoder().decode(bytes.subarray(0, 12));
  if (head.startsWith("RIFF") && head.slice(8) === "WAVE") {
    return { extension: "wav", mimeType: "audio/wav" };
  }
  const second = bytes[1] ?? 0;
  if (head.startsWith("ID3") || (bytes[0] === 0xff && (second & 0xe0) === 0xe0)) {
    return { extension: "mp3", mimeType: "audio/mpeg" };
  }
  return null;
}

function playRecording(
  bytes: Uint8Array,
  hooks?: { onPlaying?: () => void },
): LocalAudioPlaybackHandle | null {
  const format = recordingType(bytes);
  if (!format) return null;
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
