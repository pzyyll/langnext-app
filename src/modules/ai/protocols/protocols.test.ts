import { t } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { anthropicProtocol } from "./anthropic";
import { geminiProtocol } from "./gemini";
import { geminiV1BetaProtocol } from "./gemini-v1beta";
import { openAIChatProtocol } from "./openai-chat";
import { openAIResponsesProtocol } from "./openai-responses";

test("ai protocol: Chat targets preserve a proxy prefix", () => {
  const connection = { baseUrl: "https://proxy.example.com/ai/v1/", credential: "sk-dummy" };

  const model = openAIChatProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "gpt-4.1",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://proxy.example.com/ai/v1/chat/completions");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");
  expect(model.headers["Content-Type"]).toBe("application/json");
});

test("ai protocol: Responses uses its own model target", () => {
  const connection = { baseUrl: "https://gateway.example.com/ai/v1", credential: "sk-dummy" };

  const model = openAIResponsesProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "gpt-4.1",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe("https://gateway.example.com/ai/v1/responses");
  expect(model.headers.Authorization).toBe("Bearer sk-dummy");
});

test("ai protocol: Gemini model targets encode the model ID", () => {
  const connection = { baseUrl: "https://proxy.example.com/gemini", credential: "AIza-dummy" };

  const model = geminiV1BetaProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "models/gemini-2.5-flash",
  });
  expect(model.method).toBe("POST");
  expect(model.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-dummy",
  );

  const nested = geminiV1BetaProtocol.resolveTarget(connection, {
    kind: "model",
    modelId: "publishers/google/models/gemini-2.5-pro",
  });
  expect(nested.url).toBe(
    "https://proxy.example.com/gemini/v1beta/models/publishers%2Fgoogle%2Fmodels%2Fgemini-2.5-pro:generateContent?key=AIza-dummy",
  );
});

test("ai protocol: blank model IDs are rejected before any request", () => {
  for (const protocol of [
    openAIChatProtocol,
    openAIResponsesProtocol,
    anthropicProtocol,
    geminiProtocol,
  ]) {
    expect(() =>
      protocol.resolveTarget(
        { baseUrl: "https://proxy.example.com/v1", credential: "sk-dummy" },
        { kind: "model", modelId: "   " },
      ),
    ).toThrow(t("models.error.modelIdRequired"));
  }
});

test("ai protocol: existing /v1 and /v1beta roots stay normalized", () => {
  const messagesBase = { credential: "sk-ant-dummy" };
  for (const baseUrl of [
    "https://proxy.example.com/claude",
    "https://proxy.example.com/claude/v1",
  ]) {
    const target = anthropicProtocol.resolveTarget(
      { ...messagesBase, baseUrl },
      { kind: "model", modelId: "claude-sonnet-4" },
    );
    expect(target.url).toBe("https://proxy.example.com/claude/v1/messages");
  }

  for (const baseUrl of [
    "https://proxy.example.com/gemini",
    "https://proxy.example.com/gemini/v1",
    "https://proxy.example.com/gemini/v1beta",
  ]) {
    const target = geminiV1BetaProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-2.5-pro" },
    );
    expect(target.url).toBe(
      "https://proxy.example.com/gemini/v1beta/models/gemini-2.5-pro:generateContent?key=AIza-dummy",
    );
  }

  for (const baseUrl of [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/v1",
    "https://generativelanguage.googleapis.com/v1beta",
  ]) {
    const target = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash" },
    );
    expect(target.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
  }
});

test("Gemini Interactions: always targets v1/interactions, whatever root the connection uses", () => {
  for (const baseUrl of [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1",
  ]) {
    const buffered = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "models/gemini-3.8-flash" },
    );
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(buffered.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(buffered.headers["Api-Revision"]).toBe("2026-05-20");

    const catalog = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "catalog" },
    );
    expect(catalog.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?key=AIza-dummy",
    );

    const streamed = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash", stream: true },
    );
    expect(streamed.method).toBe("POST");
    expect(streamed.url).toBe("https://generativelanguage.googleapis.com/v1/interactions");
    expect(streamed.headers.Accept).toBe("text/event-stream");
    expect(streamed.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(streamed.headers["Api-Revision"]).toBe("2026-05-20");
  }

  // A relay keeps the same wire surface: the channel never falls back to generateContent.
  for (const baseUrl of [
    "https://proxy.example.com/gemini",
    "https://proxy.example.com/gemini/v1beta",
  ]) {
    const buffered = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash" },
    );
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe("https://proxy.example.com/gemini/v1/interactions");
    expect(buffered.headers["x-goog-api-key"]).toBe("AIza-dummy");
    expect(buffered.headers["Api-Revision"]).toBe("2026-05-20");

    const streamed = geminiProtocol.resolveTarget(
      { baseUrl, credential: "AIza-dummy" },
      { kind: "model", modelId: "gemini-3.8-flash", stream: true },
    );
    expect(streamed.url).toBe("https://proxy.example.com/gemini/v1/interactions");
    expect(streamed.headers.Accept).toBe("text/event-stream");
  }
});

test("Gemini v1beta: always targets generateContent, whatever root the connection uses", () => {
  const cases = [
    {
      baseUrl: "https://proxy.example.com/gemini",
      generate:
        "https://proxy.example.com/gemini/v1beta/models/gemini-3.8-flash:generateContent?key=AIza-dummy",
      stream:
        "https://proxy.example.com/gemini/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse&key=AIza-dummy",
    },
    {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      generate:
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=AIza-dummy",
      stream:
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse&key=AIza-dummy",
    },
  ];

  for (const item of cases) {
    const connection = { baseUrl: item.baseUrl, credential: "AIza-dummy" };
    const buffered = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: "gemini-3.8-flash",
    });
    expect(buffered.method).toBe("POST");
    expect(buffered.url).toBe(item.generate);

    const streamed = geminiV1BetaProtocol.resolveTarget(connection, {
      kind: "model",
      modelId: "gemini-3.8-flash",
      stream: true,
    });
    expect(streamed.method).toBe("POST");
    expect(streamed.url).toBe(item.stream);
  }
});
