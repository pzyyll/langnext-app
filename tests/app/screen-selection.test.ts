import { expect, test } from "nsh/test";
import {
  finishScreenSelection,
  requestScreenSelection,
  screenSelectionOpen,
} from "../../src/app/screen-selection";

const RECT = { origin: { x: 10, y: 20 }, size: { width: 30, height: 40 } };

test("screen selection: a request opens the surface and resolves with the answer", async () => {
  expect(screenSelectionOpen()).toBe(false);
  const pending = requestScreenSelection();
  expect(screenSelectionOpen()).toBe(true);

  finishScreenSelection(RECT);
  await expect(pending).resolves.toEqual(RECT);
  // Closing hides the surface again.
  expect(screenSelectionOpen()).toBe(false);
});

test("screen selection: cancelling resolves null and closes the surface", async () => {
  const pending = requestScreenSelection();
  finishScreenSelection(null);
  await expect(pending).resolves.toEqual(null);
  expect(screenSelectionOpen()).toBe(false);
});

test("screen selection: a newer request cancels the one still waiting", async () => {
  const first = requestScreenSelection();
  const second = requestScreenSelection();

  // The first request answers null as soon as the second one takes over.
  await expect(first).resolves.toEqual(null);
  expect(screenSelectionOpen()).toBe(true);

  finishScreenSelection(RECT);
  await expect(second).resolves.toEqual(RECT);
});

test("screen selection: an answer with nothing pending is ignored", () => {
  finishScreenSelection(RECT);
  finishScreenSelection(null);
  expect(screenSelectionOpen()).toBe(false);
});
