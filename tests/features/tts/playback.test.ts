import { expect, test } from "nsh/test";
import {
  TTS_PLAYBACK_FILE_NAME,
  ttsPlaybackDirectory,
  ttsPlaybackMedia,
} from "../../../src/features/tts/playback";

test("tts playback: a missing data directory does not throw", () => {
  expect(ttsPlaybackDirectory()).toBe(null);
});

test("tts playback: cleanup names are generated mp3 and wav clips", () => {
  expect(TTS_PLAYBACK_FILE_NAME.test("tts-11111111-1111-1111-1111-111111111111.mp3")).toBe(true);
  expect(TTS_PLAYBACK_FILE_NAME.test("TTS-AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE.MP3")).toBe(true);
  expect(TTS_PLAYBACK_FILE_NAME.test("tts-11111111-1111-1111-1111-111111111111.wav")).toBe(true);
  expect(TTS_PLAYBACK_FILE_NAME.test("notes.txt")).toBe(false);
  expect(TTS_PLAYBACK_FILE_NAME.test("clip.mp3")).toBe(false);
  expect(TTS_PLAYBACK_FILE_NAME.test("tts-not-a-uuid.mp3")).toBe(false);
  expect(ttsPlaybackMedia("mp3")).toEqual({ extension: "mp3", mimeType: "audio/mpeg" });
  expect(ttsPlaybackMedia("wav")).toEqual({ extension: "wav", mimeType: "audio/wav" });
});
