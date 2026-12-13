import { expect, test } from "nsh/test";

test("patched pi-ai registers its built-in protocols under QuickJS", async () => {
  const compat = await import("@earendil-works/pi-ai/compat");
  compat.registerBuiltInApiProviders();
  const apis = compat.getApiProviders().map((provider) => provider.api);
  expect(apis).toContain("openai-completions");
  expect(apis).toContain("openai-responses");
  expect(apis).toContain("anthropic-messages");
  expect(apis).toContain("google-generative-ai");
  expect(apis.length).toBeGreaterThanOrEqual(11);
});
