import { expect, test } from "nsh/test";
import {
  createDictionaryAudio,
  type DictionaryAudioClip,
  type DictionaryAudioLoader,
} from "../../../src/features/quick-translate/dictionary-audio";

interface FakeClip extends DictionaryAudioClip {
  events: string[];
}

function makeLoader(): { loader: DictionaryAudioLoader; clips: FakeClip[] } {
  const clips: FakeClip[] = [];
  const loader: DictionaryAudioLoader = {
    load: async () => {
      const events: string[] = [];
      const clip: FakeClip = {
        events,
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

test("dictionary audio: plays one clip and replaces the previous one", async () => {
  const { loader, clips } = makeLoader();
  const audio = createDictionaryAudio(loader);
  expect(await audio.play(BYTES, () => true)).toBe("played");
  expect(clips[0]!.events).toEqual(["play"]);

  expect(await audio.play(BYTES, () => true)).toBe("played");
  expect(clips[0]!.events).toEqual(["play", "stop", "dispose"]);
  expect(clips[1]!.events).toEqual(["play"]);

  audio.stop();
  expect(clips[1]!.events).toEqual(["play", "stop", "dispose"]);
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
      stop: () => {},
      dispose: () => {},
    }),
  };
  const failedPlay = createDictionaryAudio(failingPlay);
  expect(await failedPlay.play(BYTES, () => true)).toBe("failed");
});
