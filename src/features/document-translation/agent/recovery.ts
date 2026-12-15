import type { Api } from "@earendil-works/pi-ai";
import type { SqliteDatabase } from "@earendil-works/chord/sqlite";
import { createHash } from "crypto";
import { LocalDocumentNative } from "langnext-native";
import type { LanguageId } from "../../../framework/languages";
import type { CreateAgentModelOptions } from "../../../modules/agent/model";
import { openAgentStorage } from "../../../modules/agent/sqlite";
import { resolveSavedModelApi } from "../../models/store";
import type { TranslationPreset } from "../../presets/types";
import type { TranslateWithPresetOptions } from "../../../modules/translation/types";
import {
  runDocumentAgent,
  type DocumentAgentTranslation,
  type RunDocumentAgentResult,
  type TranslationJournal,
} from "./run";

/** Bumped whenever the native segmenter changes how it assigns IDs or text. */
export const DOCUMENT_SEGMENTER_VERSION = 1;

export interface DocumentTaskMetadata {
  readonly taskId: string;
  readonly sourceFingerprint: string;
  readonly segmenterVersion: number;
  readonly segmentIds: readonly string[];
  readonly sourceLanguage: string;
  readonly targetLanguage: string;
  readonly presetFingerprint: string;
  readonly modelFingerprint: string;
}

export interface DurableDocumentAgentInput {
  /** Dedicated agent database file, outside the history store. */
  databasePath: string;
  name: string;
  bytes: Uint8Array;
  preset: TranslationPreset;
  sourceLanguage: LanguageId;
  targetLanguage: LanguageId;
  /** Every segment this task may ever translate. */
  authorizedSegmentIds: readonly string[];
  model: CreateAgentModelOptions;
  signal?: AbortSignal;
  /** Seam for isolated unit tests to resolve saved preset models without Seeded Storage. */
  resolvePresetModel?: TranslateWithPresetOptions["resolveModelRequest"];
}

export interface ResumeDocumentAgentInput extends DurableDocumentAgentInput {
  /** Allows one resend for requests whose result was never committed. */
  confirmUnknown?: boolean;
}

function sha256(parts: readonly (string | Uint8Array)[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function sourceFingerprint(bytes: Uint8Array): string {
  return sha256([bytes]);
}

export function documentTaskId(fingerprint: string): string {
  return sha256(["langnext-document-task", fingerprint]);
}

function readModelApiSnapshot(
  modelApisByModelId: Readonly<Record<string, Api | null>>,
  modelId: string,
): Api | null {
  return Object.prototype.hasOwnProperty.call(modelApisByModelId, modelId)
    ? (modelApisByModelId[modelId] ?? null)
    : null;
}

/** Non-secret preset configuration: the stored credential reference is excluded. */
export function presetFingerprint(
  preset: TranslationPreset,
  modelApisByModelId: Readonly<Record<string, Api | null>>,
): string {
  const engine = preset.engine;
  const config =
    engine.kind === "ai"
      ? {
          kind: engine.kind,
          modelIds: engine.modelIds,
          modelRoutes: engine.modelIds.map((modelId) => [
            modelId,
            readModelApiSnapshot(modelApisByModelId, modelId),
            engine.thinkingLevelsByModelId?.[modelId] ?? null,
          ]),
          templates: engine.templates.map((template) => [
            template.id,
            template.systemTemplate,
            template.userTemplate,
          ]),
          defaultTemplateId: engine.defaultTemplateId,
        }
      : engine.kind === "deeplx"
        ? { kind: engine.kind, endpointUrl: engine.endpointUrl }
        : { kind: engine.kind };
  return sha256([JSON.stringify({ id: preset.id, config })]);
}

/** Model configuration without the credential or any request hook. */
export function modelFingerprint(model: CreateAgentModelOptions): string {
  return sha256([
    JSON.stringify({
      providerTypeId: model.providerTypeId,
      api: model.api,
      baseUrl: model.baseUrl,
      modelId: model.modelId,
      temperature: model.temperature ?? null,
      contextWindow: model.contextWindow ?? null,
      maxTokens: model.maxTokens ?? null,
      modelFacts: model.modelFacts ?? null,
    }),
  ]);
}

function now(): number {
  return Date.now();
}

async function ensureDocumentTables(database: SqliteDatabase): Promise<void> {
  await database.exec(
    "CREATE TABLE IF NOT EXISTS agent_document_tasks (" +
      "task_id TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL, " +
      "segmenter_version INTEGER NOT NULL, segment_ids TEXT NOT NULL, " +
      "source_language TEXT NOT NULL, target_language TEXT NOT NULL, " +
      "preset_fingerprint TEXT NOT NULL, model_fingerprint TEXT NOT NULL, " +
      "provider_session_id TEXT NOT NULL DEFAULT '', " +
      "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS agent_document_requests (" +
      "task_id TEXT NOT NULL, segment_id TEXT NOT NULL, state TEXT NOT NULL, " +
      "updated_at INTEGER NOT NULL, PRIMARY KEY (task_id, segment_id));" +
      "CREATE TABLE IF NOT EXISTS agent_document_translations (" +
      "task_id TEXT NOT NULL, segment_id TEXT NOT NULL, text TEXT NOT NULL, " +
      "translated_at INTEGER NOT NULL, PRIMARY KEY (task_id, segment_id));",
  );
  const columns = await database.all<{ name: string }>("PRAGMA table_info(agent_document_tasks)");
  if (!columns.some((column) => column.name === "provider_session_id")) {
    await database.exec(
      "ALTER TABLE agent_document_tasks ADD COLUMN provider_session_id TEXT NOT NULL DEFAULT ''",
    );
  }
}

interface StoredTaskRow {
  source_fingerprint: string;
  segmenter_version: number;
  segment_ids: string;
  source_language: string;
  target_language: string;
  preset_fingerprint: string;
  model_fingerprint: string;
  provider_session_id: string;
}

export async function readDocumentTask(
  database: SqliteDatabase,
  taskId: string,
): Promise<StoredTaskRow | undefined> {
  return database.get<StoredTaskRow>(
    "SELECT source_fingerprint, segmenter_version, segment_ids, source_language, target_language, preset_fingerprint, model_fingerprint, provider_session_id FROM agent_document_tasks WHERE task_id = ?1",
    taskId,
  );
}

export async function createDocumentTask(
  database: SqliteDatabase,
  metadata: DocumentTaskMetadata,
): Promise<"created" | "existing"> {
  const existing = await readDocumentTask(database, metadata.taskId);
  if (existing) return "existing";
  const timestamp = now();
  const providerSessionId = crypto.randomUUID();
  await database.run(
    "INSERT INTO agent_document_tasks (task_id, source_fingerprint, segmenter_version, segment_ids, source_language, target_language, preset_fingerprint, model_fingerprint, provider_session_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)",
    metadata.taskId,
    metadata.sourceFingerprint,
    metadata.segmenterVersion,
    JSON.stringify(metadata.segmentIds),
    metadata.sourceLanguage,
    metadata.targetLanguage,
    metadata.presetFingerprint,
    metadata.modelFingerprint,
    providerSessionId,
    timestamp,
  );
  return "created";
}

async function ensureTaskProviderSessionId(
  database: SqliteDatabase,
  taskId: string,
  storedSessionId: string | null | undefined,
): Promise<string> {
  const normalized = storedSessionId?.trim();
  if (normalized) return normalized;
  const generated = crypto.randomUUID();
  await database.run(
    "UPDATE agent_document_tasks SET provider_session_id = ?2 WHERE task_id = ?1",
    taskId,
    generated,
  );
  return generated;
}

export function metadataMatches(task: StoredTaskRow, metadata: DocumentTaskMetadata): boolean {
  return (
    task.source_fingerprint === metadata.sourceFingerprint &&
    Number(task.segmenter_version) === metadata.segmenterVersion &&
    task.segment_ids === JSON.stringify(metadata.segmentIds) &&
    task.source_language === metadata.sourceLanguage &&
    task.target_language === metadata.targetLanguage &&
    task.preset_fingerprint === metadata.presetFingerprint &&
    task.model_fingerprint === metadata.modelFingerprint
  );
}

/** Journal over the isolated agent database; each request is settled with its translation. */
export class SqliteTranslationJournal implements TranslationJournal {
  constructor(
    private readonly database: SqliteDatabase,
    readonly taskId: string,
  ) {}

  async committed(segmentId: string): Promise<string | null> {
    const row = await this.database.get<{ text: string }>(
      "SELECT text FROM agent_document_translations WHERE task_id = ?1 AND segment_id = ?2",
      this.taskId,
      segmentId,
    );
    return row?.text ?? null;
  }

  async begin(segmentId: string): Promise<"ready" | "unknown"> {
    return this.database.transaction(async (transaction) => {
      const row = await transaction.get<{ state: string }>(
        "SELECT state FROM agent_document_requests WHERE task_id = ?1 AND segment_id = ?2",
        this.taskId,
        segmentId,
      );
      if (row?.state === "sending") return "unknown";
      const timestamp = now();
      await transaction.run(
        "INSERT INTO agent_document_requests (task_id, segment_id, state, updated_at) VALUES (?1, ?2, 'sending', ?3) ON CONFLICT(task_id, segment_id) DO UPDATE SET state = 'sending', updated_at = excluded.updated_at",
        this.taskId,
        segmentId,
        timestamp,
      );
      return "ready";
    });
  }

  async complete(segmentId: string, text: string): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const timestamp = now();
      await transaction.run(
        "INSERT INTO agent_document_translations (task_id, segment_id, text, translated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(task_id, segment_id) DO UPDATE SET text = excluded.text, translated_at = excluded.translated_at",
        this.taskId,
        segmentId,
        text,
        timestamp,
      );
      await transaction.run(
        "INSERT INTO agent_document_requests (task_id, segment_id, state, updated_at) VALUES (?1, ?2, 'completed', ?3) ON CONFLICT(task_id, segment_id) DO UPDATE SET state = 'completed', updated_at = excluded.updated_at",
        this.taskId,
        segmentId,
        timestamp,
      );
    });
  }

  async failed(segmentId: string): Promise<void> {
    await this.database.run(
      "INSERT INTO agent_document_requests (task_id, segment_id, state, updated_at) VALUES (?1, ?2, 'failed', ?3) ON CONFLICT(task_id, segment_id) DO UPDATE SET state = 'failed', updated_at = excluded.updated_at",
      this.taskId,
      segmentId,
      now(),
    );
  }

  /** Requests whose send was recorded but whose result never committed. */
  async unknownSegments(): Promise<string[]> {
    const rows = await this.database.all<{ segment_id: string }>(
      "SELECT requests.segment_id AS segment_id FROM agent_document_requests requests LEFT JOIN agent_document_translations translations ON translations.task_id = requests.task_id AND translations.segment_id = requests.segment_id WHERE requests.task_id = ?1 AND requests.state = 'sending' AND translations.text IS NULL ORDER BY requests.segment_id",
      this.taskId,
    );
    return rows.map((row) => row.segment_id);
  }

  async confirm(segmentIds: readonly string[]): Promise<void> {
    for (const segmentId of segmentIds) {
      await this.database.run(
        "UPDATE agent_document_requests SET state = 'confirmed', updated_at = ?3 WHERE task_id = ?1 AND segment_id = ?2",
        this.taskId,
        segmentId,
        now(),
      );
    }
  }
}

interface PreparedSegments {
  readonly ids: string[];
}

async function preparedSegmentIds(
  name: string,
  bytes: Uint8Array,
): Promise<PreparedSegments | null> {
  const prepared = await LocalDocumentNative.prepare(name, bytes);
  if (prepared.status !== "ready" || prepared.handle == null || prepared.segments == null) {
    return null;
  }
  const ids = prepared.segments.map((segment) => segment.id);
  LocalDocumentNative.release(prepared.handle);
  return { ids };
}

async function resolvePresetModelApis(
  input: DurableDocumentAgentInput,
): Promise<Record<string, Api | null>> {
  const engine = input.preset.engine;
  if (engine.kind !== "ai") return {};
  const snapshot: Record<string, Api | null> = Object.create(null);
  for (const modelId of engine.modelIds) {
    if (input.signal?.aborted) break;
    if (input.resolvePresetModel) {
      const resolved = await input.resolvePresetModel(modelId);
      snapshot[modelId] = resolved.ok ? resolved.connection.api : null;
    } else {
      snapshot[modelId] = resolveSavedModelApi(modelId);
    }
  }
  return snapshot;
}

async function metadataFor(
  input: DurableDocumentAgentInput,
  source: string,
  segmentIds: readonly string[],
): Promise<DocumentTaskMetadata> {
  const modelApisByModelId = await resolvePresetModelApis(input);
  return {
    taskId: documentTaskId(source),
    sourceFingerprint: source,
    segmenterVersion: DOCUMENT_SEGMENTER_VERSION,
    segmentIds,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage,
    presetFingerprint: presetFingerprint(input.preset, modelApisByModelId),
    modelFingerprint: modelFingerprint(input.model),
  };
}

function cancelledResult(): RunDocumentAgentResult {
  return { ok: false, cancelled: true, code: "model" };
}

async function durableRun(
  input: DurableDocumentAgentInput,
  mode: "start" | "resume",
  confirmUnknown: boolean,
): Promise<RunDocumentAgentResult> {
  if (input.signal?.aborted) return cancelledResult();
  const source = sourceFingerprint(input.bytes);
  const prepared = await preparedSegmentIds(input.name, input.bytes);
  if (!prepared) return { ok: false, cancelled: false, code: "prepare" };
  let metadata: DocumentTaskMetadata;
  try {
    metadata = await metadataFor(input, source, prepared.ids);
  } catch {
    return input.signal?.aborted
      ? cancelledResult()
      : { ok: false, cancelled: false, code: "resolution" };
  }
  if (input.signal?.aborted) return cancelledResult();
  const opened = await openAgentStorage(input.databasePath);
  try {
    await ensureDocumentTables(opened.database);
    let task = await readDocumentTask(opened.database, metadata.taskId);
    if (mode === "resume" && !task) {
      return { ok: false, cancelled: false, code: "unknown-task" };
    }
    if (task) {
      if (!metadataMatches(task, metadata)) {
        return { ok: false, cancelled: false, code: "configuration" };
      }
    } else {
      await createDocumentTask(opened.database, metadata);
      task = await readDocumentTask(opened.database, metadata.taskId);
    }
    const providerSessionId = await ensureTaskProviderSessionId(
      opened.database,
      metadata.taskId,
      task?.provider_session_id,
    );

    const journal = new SqliteTranslationJournal(opened.database, metadata.taskId);
    const unknown = await journal.unknownSegments();
    if (unknown.length > 0) {
      if (!confirmUnknown) {
        return {
          ok: false,
          cancelled: false,
          code: "needs-confirmation",
          unknownSegmentIds: unknown,
        };
      }
      await journal.confirm(unknown);
    }

    const authorized = input.authorizedSegmentIds.filter((id) => prepared.ids.includes(id));
    if (authorized.length === 0 || authorized.length !== input.authorizedSegmentIds.length) {
      return { ok: false, cancelled: false, code: "unauthorized" };
    }
    const committed = new Set<string>();
    for (const segmentId of authorized) {
      if ((await journal.committed(segmentId)) !== null) committed.add(segmentId);
    }
    const requested = authorized.filter((id) => !committed.has(id));

    const result = await runDocumentAgent({
      name: input.name,
      bytes: input.bytes,
      preset: input.preset,
      sourceLanguage: input.sourceLanguage,
      targetLanguage: input.targetLanguage,
      authorizedSegmentIds: authorized,
      requestedSegmentIds: requested,
      journal,
      storage: opened.storage,
      model: input.model,
      providerSessionId,
      ...(input.resolvePresetModel ? { resolvePresetModel: input.resolvePresetModel } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return result;
  } finally {
    // The run owns and closes the storage it was given; a second close is harmless.
    await opened.close().catch(() => {});
  }
}

/** First durable run: creates the task row and translates the requested segments. */
export function startDocumentAgent(
  input: DurableDocumentAgentInput,
): Promise<RunDocumentAgentResult> {
  return durableRun(input, "start", false);
}

/**
 * Reopens a durable task. Unknown sent requests block scheduling until confirmed.
 */
export function resumeDocumentAgent(
  input: ResumeDocumentAgentInput,
): Promise<RunDocumentAgentResult> {
  return durableRun(input, "resume", input.confirmUnknown === true);
}

export type { DocumentAgentTranslation };
