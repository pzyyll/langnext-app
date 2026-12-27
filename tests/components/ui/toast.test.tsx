import { expect, open, test } from "nsh/test";

test("an informational toast reserves space for its icon and stays centered", async () => {
  const app = await open("./__tests__/toast-harness.tsx", { width: 480, height: 320 });
  await app.waitFor("id:toast-info");
  const card = app.layout("id:toast-info")!;
  const title = app.layout("text:Downloading model")!;
  expect(card.width).toBe(320);
  expect(card.x).toBe(80);
  expect(title.x - card.x).toBeGreaterThanOrEqual(48);
  app.dispose();
});
