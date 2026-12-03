import { readdir, unlink } from "fs/promises";
import { join } from "path";
import { appDataDirectory } from "../../services/app-data";
import {
  canPlayLocalAudio,
  playLocalAudioBytes,
  type LocalAudioPlaybackHandle,
} from "../../services/local-audio-playback";

/** App-owned directory under the data directory. Playback files live only here. */
export const TTS_PLAYBACK_DIRECTORY = "tts-playback";

/** Generated clip names. Startup cleanup deletes these and nothing else. */
export const TTS_PLAYBACK_FILE_NAME =
  /^tts-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.mp3$/i;

export function ttsPlaybackDirectory(): string | null {
  const root = appDataDirectory();
  if (root === null) return null;
  return join(root, TTS_PLAYBACK_DIRECTORY);
}

export const canPlayTts = canPlayLocalAudio;

/** Deletes generated clips in `directory`. Other names stay. A missing directory is ignored. */
export async function removeGeneratedPlaybackFiles(directory: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return;
  }
  await Promise.all(
    names
      .filter((name) => TTS_PLAYBACK_FILE_NAME.test(name))
      .map((name) => unlink(join(directory, name)).catch(() => undefined)),
  );
}

/** Deletes generated clips left by an earlier run. Other files in the directory stay. */
export async function cleanupTtsPlaybackFiles(): Promise<void> {
  const directory = ttsPlaybackDirectory();
  if (directory === null) return;
  await removeGeneratedPlaybackFiles(directory);
}

/** Stages the synthesized clip for the local playback engine. */
export function playMp3Bytes(
  bytes: Uint8Array,
  hooks?: { onPlaying?: () => void },
): LocalAudioPlaybackHandle {
  return playLocalAudioBytes(
    bytes,
    {
      directory: ttsPlaybackDirectory(),
      name: `tts-${crypto.randomUUID()}.mp3`,
      label: TTS_PLAYBACK_DIRECTORY,
      mimeType: "audio/mpeg",
    },
    hooks,
  );
}
