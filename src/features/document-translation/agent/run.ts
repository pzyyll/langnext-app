import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { createRegistry, defineExtension, defineTool } from "@earendil-works/pi-durable";
import { LocalDocumentNative } from "langnext-native";
import type { LanguageId } from "../../../framework/languages";
import {
  AGENT_PROVIDER_ID,
  createAgentModel,
  type CreateAgentModelOptions,
} from "../../../modules/agent/model";
import { openAgentSession, type AgentSession } from "../../../modules/agent/session";
import type { TranslationPreset } from "../../presets/types";
import { translateWithPreset } from "../../quick-translate/translate";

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
  | "turn-limit";

export type RunDocumentAgentResult =
  | { ok: true; translations: DocumentAgentTranslation[] }
  | { ok: false; cancelled: boolean; code: DocumentAgentFailureCode };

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
  /** The model and the app channel that reach it. */
  model: CreateAgentModelOptions;
  signal?: AbortSignal;
}

interface Segment {
  readonly id: string;
  readonly text: string;
}

interface TranslationState {
  readonly segments: Map<string, Segment>;
  readonly authorized: Set<string>;
  readonly translations: Map<string, string>;
  /** Segments a preset request was sent for, whether it succeeded or not. */
  readonly attempted: Set<string>;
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
      const committed = state.translations.get(segmentId);
      if (committed !== undefined) {
        return {
          output: [textContent(`Segment ${segmentId} already has a committed translation.`)],
        };
      }
      if (state.attempted.has(segmentId) || state.translatedCount >= 1) {
        return {
          isError: true,
          output: [textContent("No further translation is allowed for this task.")],
        };
      }
      state.attempted.add(segmentId);
      const result = await translateWithPreset(
        {
          preset,
          sourceText: segment.text,
          sourceLanguage,
          targetLanguage,
        },
        { privacy: "document", signal: context.abortSignal },
      );
      if (!result.ok) {
        if (result.cancelled) state.cancelled = true;
        return {
          isError: true,
          output: [
            textContent(
              state.cancelled ? "Translation was stopped." : "Translation did not complete.",
            ),
          ],
        };
      }
      state.translations.set(segmentId, result.text);
      state.translatedCount += 1;
      return { output: [textContent(`Segment ${segmentId} was translated and committed.`)] };
    },
  });
}

function promptFor(input: RunDocumentAgentInput, authorized: readonly string[]): string {
  return [
    "Translate one local document.",
    `Source language: ${input.sourceLanguage}. Target language: ${input.targetLanguage}.`,
    `Authorized segment IDs: ${authorized.join(", ")}.`,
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
 * Runs one bounded document task in memory: the native parser owns the source, the tool
 * translates only authorized segments through the configured preset, and the model only
 * chooses which segment IDs to translate.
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

  const state: TranslationState = {
    segments,
    authorized: new Set(authorized),
    translations: new Map(),
    attempted: new Set(),
    translatedCount: 0,
    cancelled: false,
  };
  const tool = createTranslateTool(state, input.preset, input.sourceLanguage, input.targetLanguage);
  const registry = createRegistry();
  registry.install(defineExtension({ name: "document-translation-agent", tools: [tool] }));
  const agentModel = createAgentModel(input.model);
  const context = input.signal
    ? withAbortSignal(input.signal, BACKGROUND_CONTEXT)
    : BACKGROUND_CONTEXT;
  let session: AgentSession | null = null;
  try {
    session = await openAgentSession({
      registry,
      models: agentModel.models,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    session.resume();
    const root = await session.root({
      agent: {
        model: { provider: AGENT_PROVIDER_ID, modelId: agentModel.model.id },
        tools: [tool],
        instructions:
          "Use only the translate_segment tool. Never translate text yourself, and only use IDs the user authorized.",
        maxTurns: 2,
      },
    });
    const submission = await root.submit(
      { type: "input", content: promptFor(input, authorized) },
      context,
    );
    const settled = await submission.wait(context);
    if (input.signal?.aborted || state.cancelled) return failure("model", true);
    if (settled.status !== "done") {
      return failure(settled.reason === "turn_limit" ? "turn-limit" : "model");
    }
    const translations = authorized.map((id) => ({ id, text: state.translations.get(id) ?? "" }));
    if (translations.some((translation) => translation.text.length === 0)) {
      return failure("incomplete");
    }
    return { ok: true, translations };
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
