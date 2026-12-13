import { expect, test } from "nsh/test";
import { initializeAiModules } from "../../../app/ai-setup";
import { aiRegistry } from "./registry";
import { createPiChatGeneration } from "./pi-generation";

initializeAiModules();

test("Pi Chat accepts a single JSON completion", async () => {
  const calls: string[] = [];
  const generation = createPiChatGeneration({
    registry: aiRegistry,
    fetchImpl: async (url) => {
      calls.push(url);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        json: async () => ({ choices: [{ message: { content: "Bonjour" } }] }),
      };
    },
  });
  const text = await generation.generateText(
    {
      providerTypeId: "openai",
      protocolId: "openai-completions",
      baseUrl: "https://api.openai.com/v1",
      credential: "sk-test",
    },
    { modelId: "gpt-4.1", system: "Sys", user: "Hello" },
  );
  expect(text).toBe("Bonjour");
  expect(calls).toEqual(["https://api.openai.com/v1/chat/completions"]);
});
