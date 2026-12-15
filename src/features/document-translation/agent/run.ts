import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTool } from "@earendil-works/pi-durable";
import type { Storage } from "@earendil-works/pi-durable";
import { LocalDocumentNative } from "langnext-native";
import type { LanguageId } from "../../../framework/languages";
import { createAgentModel, type CreateAgentModelOptions } from "../../../modules/agent/model";
import { openAgentSession, type AgentSession } from "../../../modules/agent/session";
import type { TranslationPreset } from "../../presets/types";
import type { TranslateWithPresetOptions } from "../../../modules/translation/types";
import { translateWithPreset } from "../../presets/translate";

const TRANSLATE_TOOL = "translate_segment";

/** One translation committed by the tool, in source order. */
export interface DocumentAgentTranslation {
  readonly id: string;
  readonly text: string;
}

export type DocumentAgentFailureCode =
  | "prepare"
  | "unsupported-format"
  | "empty"
  | "resolution"
  | "unauthorized"
  | "model"
  | "translation"
  | "incomplete"
  | "turn-limit"
  | "needs-confirmation"
  | "configuration"
  | "unknown-task";

export type RunDocumentAgentResult =
  | { ok: true; translations: DocumentAgentTranslation[] }
  | {
      ok: false;
      cancelled: boolean;
      code: DocumentAgentFailureCode;
      /** For `needs-confirmation`: requests that may already have been sent. */
      unknownSegmentIds?: readonly string[];
    };

/**
 * Translation state that must survive a session, so a resumed task never silently
 * pays for the same segment twice.
 */
export interface TranslationJournal {
  /** A committed translation for this segment, if any. */
  committed(segmentId: string): Promise<string | null>;
  /**
   * Records the intent to send before the request goes out. `unknown` means an earlier
   * attempt may still have been delivered, so this invocation must not send again.
   */
  begin(segmentId: string): Promise<"ready" | "unknown">;
  /** Commits the translation and settles the request in one durable step. */
  complete(segmentId: string, text: string): Promise<void>;
  /** Settles a request that definitely failed, so a later attempt may send again. */
  failed(segmentId: string): Promise<void>;
}

/** A fresh journal for a run that must not persist anything. */
export function memoryJournal(): TranslationJournal {
  const translations = new Map<string, string>();
  const sending = new Set<string>();
  return {
    committed: async (segmentId) => translations.get(segmentId) ?? null,
    begin: async (segmentId) => {
      if (sending.has(segmentId)) return "unknown";
      sending.add(segmentId);
      return "ready";
    },
    complete: async (segmentId, text) => {
      sending.delete(segmentId);
      translations.set(segmentId, text);
    },
    failed: async (segmentId) => {
      sending.delete(segmentId);
    },
  };
}

export interface RunDocumentAgentInput {
  /** File name, used only to select the native parser. */
  name: string;
  bytes: Uint8Array;
  /** The existing translation preset the tool calls; never chosen by the model. */
  preset: TranslationPreset;
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  /** Source segment IDs the tool may translate; IDs outside it are refused. */
  authorizedSegmentIds: readonly string[];
  /** Segment IDs to ask the model for; defaults to every authorized ID. */
  requestedSegmentIds?: readonly string[];
  /** Durable recovery state; defaults to a fresh in-memory journal. */
  journal?: TranslationJournal;
  /** Session persistence; defaults to a private MemoryStorage. */
  storage?: Storage;
  /** The model and the app channel that reach it. */
  model: CreateAgentModelOptions;
  /** Task-scoped random provider session ID forwarded only to session-aware factories. */
  providerSessionId?: string;
  /** Seam for isolated unit tests to resolve saved preset models. */
  resolvePresetModel?: TranslateWithPresetOptions["resolveModelRequest"];
  signal?: AbortSignal;
}

interface Segment {
  readonly id: string;
  readonly text: string;
}

interface TranslationState {
  readonly segments: Map<string, Segment>;
  readonly authorized: Set<string>;
  readonly journal: TranslationJournal;
  translatedCount: number;
  cancelled: boolean;
}

function textContent(text: string): { type: "text"; text: string } {
  return { type: "text", text };
}

function failure(code: DocumentAgentFailureCode, cancelled = false): RunDocumentAgentResult {
  return { ok: false, cancelled, code };
}

/**
 * The only capability the model gets: it names an authorized segment ID and the app
 * translates that segment with the preset the user configured.
 */
function createTranslateTool(
  state: TranslationState,
  preset: TranslationPreset,
  sourceLanguage: LanguageId,
  targetLanguage: LanguageId,
  providerSessionId?: string,
  resolvePresetModel?: TranslateWithPresetOptions["resolveModelRequest"],
) {
  return defineTool({
    name: TRANSLATE_TOOL,
    description: "Translate one authorized document segment and commit its translation.",
    parameters: {
      type: "object",
      properties: {
        segmentId: {
          type: "string",
          description: "ID of a segment the user authorized for this task",
        },
      },
      required: ["segmentId"],
      additionalProperties: false,
    },
    execute: async (args, _api, context) => {
      const raw = (args as { segmentId?: unknown }).segmentId;
      const segmentId = typeof raw === "string" ? raw : "";
      const segment = state.segments.get(segmentId);
      if (!segment || !state.authorized.has(segmentId)) {
        return {
          isError: true,
          output: [textContent("That segment is not authorized for this task.")],
        };
      }
      if (state.cancelled) {
        return { isError: true, output: [textContent("Translation was stopped.")] };
      }
      const committed = await state.journal.committed(segmentId);
      if (committed !== null) {
        return {
          output: [textContent(`Segment ${segmentId} already has a committed translation.`)],
        };
      }
      if (state.translatedCount >= 1) {
        return {
          isError: true,
          output: [textContent("No further translation is allowed for this task.")],
        };
      }
      const intent = await state.journal.begin(segmentId);
      if (intent === "unknown") {
        return {
          isError: true,
          output: [
            textContent(
              "An earlier attempt for this segment may have been sent; confirm before retrying.",
            ),
          ],
          details: { segmentId, reason: "unknown" },
        };
      }
      const result = await translateWithPreset(
        {
          preset,
          sourceText: segment.text,
          sourceLanguage,
          targetLanguage,
        },
        {
          privacy: "document",
          signal: context.abortSignal,
          ...(providerSessionId ? { sessionId: providerSessionId } : {}),
          ...(resolvePresetModel ? { resolveModelRequest: resolvePresetModel } : {}),
        },
      );
      if (result.status !== "success") {
        await state.journal.failed(segmentId);
        if (result.status === "cancelled") state.cancelled = true;
        return {
          isError: true,
          output: [
            textContent(
              state.cancelled ? "Translation was stopped." : "Translation did not complete.",
            ),
          ],
        };
      }
      await state.journal.complete(segmentId, result.text);
      state.translatedCount += 1;
      return { output: [textContent(`Segment ${segmentId} was translated and committed.`)] };
    },
  });
}

function promptFor(input: RunDocumentAgentInput, requested: readonly string[]): string {
  return [
    "Translate one local document.",
    `Source language: ${input.sourceLanguage}. Target language: ${input.targetLanguage}.`,
    `Authorized segment IDs: ${requested.join(", ")}.`,
    "Call translate_segment once for each authorized segment ID.",
    "Do not translate, quote, or invent text yourself; the tool commits each translation.",
    'Reply "done" after the tool calls.',
  ].join("\n");
}

function prepareFailure(status: string): DocumentAgentFailureCode {
  if (status === "empty") return "empty";
  if (status === "unsupported") return "unsupported-format";
  return "prepare";
}

/**
 * Runs one bounded document task: the native parser owns the source, the tool
 * translates only authorized segments through the configured preset, and the model
 * only chooses which segment IDs to translate.
 */
export async function runDocumentAgent(
  input: RunDocumentAgentInput,
): Promise<RunDocumentAgentResult> {
  const prepared = await LocalDocumentNative.prepare(input.name, input.bytes);
  if (prepared.status !== "ready" || prepared.handle == null || prepared.segments == null) {
    return failure(prepareFailure(prepared.status));
  }
  const handle = prepared.handle;
  const segments = new Map<string, Segment>(
    prepared.segments.map((segment) => [segment.id, { id: segment.id, text: segment.text }]),
  );
  const authorized = input.authorizedSegmentIds.filter((id) => segments.has(id));
  if (authorized.length === 0 || authorized.length !== input.authorizedSegmentIds.length) {
    LocalDocumentNative.release(handle);
    return failure("unauthorized");
  }
  const requested = input.requestedSegmentIds ?? authorized;
  if (requested.some((id) => !authorized.includes(id))) {
    LocalDocumentNative.release(handle);
    return failure("unauthorized");
  }

  const journal = input.journal ?? memoryJournal();
  const state: TranslationState = {
    segments,
    authorized: new Set(authorized),
    journal,
    translatedCount: 0,
    cancelled: false,
  };

  const finish = async (): Promise<RunDocumentAgentResult> => {
    const translations = await Promise.all(
      authorized.map(async (id) => ({ id, text: (await journal.committed(id)) ?? "" })),
    );
    if (translations.some((translation) => translation.text.length === 0)) {
      return failure("incomplete");
    }
    return { ok: true, translations };
  };

  if (requested.length === 0) {
    LocalDocumentNative.release(handle);
    return finish();
  }

  const tool = createTranslateTool(
    state,
    input.preset,
    input.sourceLanguage,
    input.targetLanguage,
    input.providerSessionId,
    input.resolvePresetModel,
  );
  const registry = createRegistry();
  registry.install(defineExtension({ name: "document-translation-agent", tools: [tool] }));
  const agentModel = createAgentModel({
    ...input.model,
    ...(input.providerSessionId ? { sessionId: input.providerSessionId } : {}),
  });
  const context = input.signal
    ? withAbortSignal(input.signal, BACKGROUND_CONTEXT)
    : BACKGROUND_CONTEXT;
  let session: AgentSession | null = null;
  try {
    session = await openAgentSession({
      registry,
      models: agentModel.models,
      ...(input.storage ? { storage: input.storage } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    session.resume();
    const root = await session.root({
      agent: {
        model: { provider: agentModel.providerId, modelId: agentModel.model.id },
        tools: [tool],
        instructions:
          "Use only the translate_segment tool. Never translate text yourself, and only use IDs the user authorized.",
        maxTurns: 2,
      },
    });
    const submission = await root.submit(
      { type: "input", content: promptFor(input, requested) },
      context,
    );
    const settled = await submission.wait(context);
    if (input.signal?.aborted || state.cancelled) return failure("model", true);
    if (settled.status !== "done") {
      return failure(settled.reason === "turn_limit" ? "turn-limit" : "model");
    }
    return await finish();
  } catch {
    return failure("model", input.signal?.aborted === true || state.cancelled);
  } finally {
    if (session) {
      try {
        await session.close();
      } catch {
        // Closing is best effort; the native handle below is still released.
      }
    }
    LocalDocumentNative.release(handle);
  }
}
