import { expect, test } from "nsh/test";
import {
  createDictionaryAudio,
  type DictionaryAudioClip,
  type DictionaryAudioLoader,
} from "../../../src/features/quick-translate/dictionary-audio";

interface FakeClip extends DictionaryAudioClip {
  events: string[];
}

function makeLoader(durationSeconds = 5): { loader: DictionaryAudioLoader; clips: FakeClip[] } {
  const clips: FakeClip[] = [];
  const loader: DictionaryAudioLoader = {
    load: async () => {
      const events: string[] = [];
      const clip: FakeClip = {
        events,
        get duration() {
          return durationSeconds;
        },
        play: () => events.push("play"),
        stop: () => events.push("stop"),
        dispose: () => events.push("dispose"),
      };
      clips.push(clip);
      return clip;
    },
  };
  return { loader, clips };
}

const BYTES = new Uint8Array([1, 2, 3]);

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

test("dictionary audio: plays one clip and replaces the previous one", async () => {
  const { loader, clips } = makeLoader();
  const audio = createDictionaryAudio(loader);
  const first = audio.play(BYTES, () => true);
  await flushMicrotasks();
  expect(clips[0]!.events).toEqual(["play"]);

  const second = audio.play(BYTES, () => true);
  expect(await first).toBe("stale");
  await flushMicrotasks();
  expect(clips[0]!.events).toEqual(["play", "stop", "dispose"]);
  expect(clips[1]!.events).toEqual(["play"]);

  audio.stop();
  expect(await second).toBe("stale");
  expect(clips[1]!.events).toEqual(["play", "stop", "dispose"]);
});

test("dictionary audio: keeps a native clip current until its duration ends", async () => {
  const { loader, clips } = makeLoader(0.03);
  const events: string[] = [];
  const audio = createDictionaryAudio(loader, { onPlaying: () => events.push("onPlaying") });
  let outcome: string | null = null;
  const pending = audio
    .play(BYTES, () => true)
    .then((value) => {
      outcome = value;
      return value;
    });
  await flushMicrotasks();
  expect(events).toEqual(["onPlaying"]);
  expect(outcome).toBeNull();
  expect(clips[0]!.events).toEqual(["play"]);

  expect(await pending).toBe("played");
  expect(clips[0]!.events).toEqual(["play", "stop", "dispose"]);
});

test("dictionary audio: stopping a native clip before its duration ends reports stale at once", async () => {
  const { loader, clips } = makeLoader(0.2);
  const audio = createDictionaryAudio(loader);
  const pending = audio.play(BYTES, () => true);
  await flushMicrotasks();
  audio.stop();
  expect(await pending).toBe("stale");
  expect(clips[0]!.events).toEqual(["play", "stop", "dispose"]);
});

test("dictionary audio: a native clip no longer current at its duration end reports stale", async () => {
  const { loader, clips } = makeLoader(0.03);
  const audio = createDictionaryAudio(loader);
  let current = true;
  const pending = audio.play(BYTES, () => current);
  await flushMicrotasks();
  current = false;
  expect(await pending).toBe("stale");
  expect(clips[0]!.events).toEqual(["play", "stop", "dispose"]);
});

test("dictionary audio: a late load for an inactive document never plays", async () => {
  const { loader, clips } = makeLoader();
  const audio = createDictionaryAudio(loader);
  let current = true;
  const pending = audio.play(BYTES, () => current);
  current = false;
  expect(await pending).toBe("stale");
  expect(clips[0]!.events).toEqual(["stop", "dispose"]);
});

test("dictionary audio: a failed load or play is reported, not thrown", async () => {
  const failingLoad: DictionaryAudioLoader = {
    load: async () => {
      throw new Error("decode");
    },
  };
  const failedLoad = createDictionaryAudio(failingLoad);
  expect(await failedLoad.play(BYTES, () => true)).toBe("failed");

  const failingPlay: DictionaryAudioLoader = {
    load: async () => ({
      play: () => {
        throw new Error("device");
      },
      duration: 0.1,
      stop: () => {},
      dispose: () => {},
    }),
  };
  const failedPlay = createDictionaryAudio(failingPlay);
  expect(await failedPlay.play(BYTES, () => true)).toBe("failed");
});

function codedError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

test("dictionary audio: falls back to audio player on decode errors for MP3 and OGG bytes", async () => {
  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const oggBytes = new TextEncoder().encode("OggS\x00\x02\x00\x00\x00\x00\x00\x00");
  const seen: string[] = [];
  const failingLoad: DictionaryAudioLoader = {
    load: async () => {
      throw codedError("decode", "cannot decode");
    },
  };
  const audio = createDictionaryAudio(failingLoad, {
    playRecording: (_bytes, format) => {
      seen.push(`${format.extension}:${format.mimeType}`);
      return {
        stop: () => {},
        result: Promise.resolve({ status: "ended" as const }),
      };
    },
  });

  expect(await audio.play(mp3Bytes, () => true)).toBe("played");
  expect(await audio.play(oggBytes, () => true)).toBe("played");
  expect(seen).toEqual(["mp3:audio/mpeg", "ogg:audio/ogg"]);

  const failedFallback = createDictionaryAudio(failingLoad, {
    playRecording: () => ({
      stop: () => {},
      result: Promise.resolve({ status: "failed" as const, failure: "playback" as const }),
    }),
  });
  expect(await failedFallback.play(mp3Bytes, () => true)).toBe("failed");
});

test("dictionary audio: skips player fallback for access, platform, or unrecognized bytes", async () => {
  const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  let fallbackCalls = 0;
  const playRecording = () => {
    fallbackCalls += 1;
    return {
      stop: () => {},
      result: Promise.resolve({ status: "ended" as const }),
    };
  };

  const denied = createDictionaryAudio(
    {
      load: async () => {
        throw codedError("ERR_ACCESS_DENIED", "denied");
      },
    },
    { playRecording },
  );
  expect(await denied.play(mp3Bytes, () => true)).toBe("failed");

  const unavailable = createDictionaryAudio(
    {
      load: async () => {
        throw codedError("ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "unavailable");
      },
    },
    { playRecording },
  );
  expect(await unavailable.play(mp3Bytes, () => true)).toBe("failed");

  const unknownFormat = createDictionaryAudio(
    {
      load: async () => {
        throw codedError("decode", "cannot decode");
      },
    },
    { playRecording },
  );
  expect(await unknownFormat.play(BYTES, () => true)).toBe("failed");

  expect(fallbackCalls).toBe(0);
});
