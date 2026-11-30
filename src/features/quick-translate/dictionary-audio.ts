// ABOUTME: One dictionary pronunciation clip at a time, decoded from MDD bytes.
// ABOUTME: Late loads for an inactive document are disposed without playing.
import { Sound } from "nsh";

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
  /** Replaces the current clip; `isCurrent` gates a load that finished too late. */
  play(bytes: Uint8Array, isCurrent: () => boolean): Promise<DictionaryAudioOutcome>;
  stop(): void;
  dispose(): void;
}

/** A single-clip player: loading a new clip stops and frees the previous one. */
export function createDictionaryAudio(
  loader: DictionaryAudioLoader = nativeDictionaryAudioLoader,
): DictionaryAudio {
  let clip: DictionaryAudioClip | null = null;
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
  };

  return {
    async play(bytes, isCurrent) {
      const id = ++token;
      const previous = clip;
      clip = null;
      release(previous);
      let loaded: DictionaryAudioClip;
      try {
        loaded = await loader.load(bytes);
      } catch {
        return "failed";
      }
      if (id !== token || !isCurrent()) {
        release(loaded);
        return "stale";
      }
      clip = loaded;
      try {
        loaded.play();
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
