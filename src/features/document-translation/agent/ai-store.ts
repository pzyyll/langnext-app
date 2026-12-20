import { createHash } from "crypto";
import type { SqliteDatabase } from "@earendil-works/chord/sqlite";
import type { AiDocumentFormat } from "langnext-native";
import { parseTimelineState, type AiTimelineState } from "./timeline";

/** One task-relative workspace file with its UTF-8 byte length. */
export interface AiWorkspaceFile {
  path: string;
  byteLength: number;
}

export type AiWorkspaceEditResult =
  | { ok: true; lineRange: { start: number; end: number } }
  | { ok: false; reason: "missing" | "not-found" | "ambiguous" };

/** Task-scoped virtual workspace for one AI document job. */
export interface AiWorkspace {
  read(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<number>;
  edit(path: string, oldText: string, newText: string): Promise<AiWorkspaceEditResult>;
  list(): Promise<AiWorkspaceFile[]>;
  delete(path: string): Promise<boolean>;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

function exactEdit(
  current: string,
  oldText: string,
  newText: string,
):
  | { ok: true; updated: string; lineRange: { start: number; end: number } }
  | {
      ok: false;
      reason: "not-found" | "ambiguous";
    } {
  const first = current.indexOf(oldText);
  if (first < 0) return { ok: false, reason: "not-found" };
  if (current.indexOf(oldText, first + oldText.length) >= 0) {
    return { ok: false, reason: "ambiguous" };
  }
  const updated = `${current.slice(0, first)}${newText}${current.slice(first + oldText.length)}`;
  const start = lineNumberAt(updated, first);
  const end = start + (newText.match(/\n/g)?.length ?? 0);
  return { ok: true, updated, lineRange: { start, end } };
}

/** In-memory workspace for ephemeral jobs and tests. */
export class MemoryAiWorkspace implements AiWorkspace {
  private readonly files = new Map<string, string>();

  async read(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async write(path: string, content: string): Promise<number> {
    this.files.set(path, content);
    return new TextEncoder().encode(content).byteLength;
  }

  async edit(path: string, oldText: string, newText: string): Promise<AiWorkspaceEditResult> {
    const current = this.files.get(path);
    if (current === undefined) return { ok: false, reason: "missing" };
    const result = exactEdit(current, oldText, newText);
    if (!result.ok) return result;
    this.files.set(path, result.updated);
    return { ok: true, lineRange: result.lineRange };
  }

  async list(): Promise<AiWorkspaceFile[]> {
    return [...this.files.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([path, content]) => ({
        path,
        byteLength: new TextEncoder().encode(content).byteLength,
      }));
  }

  async delete(path: string): Promise<boolean> {
    return this.files.delete(path);
  }
}

function now(): number {
  return Date.now();
}

export type AiTaskStatus = "running" | "completed" | "cancelled" | "failed";

export type AiDraftKind =
  | "text_file"
  | "ooxml_patch"
  | "pdf_overlay"
  | "pdf_typst"
  | "pdf_assembled";

/** Inputs that identify one task independently of credentials. */
export interface AiTaskIdentity {
  sourceFingerprint: string;
  sourceName: string;
  sourceFormat: AiDocumentFormat;
  sourceLanguage: string;
  targetLanguage: string;
  presetFingerprint: string;
  modelFingerprint: string;
}

export interface AiTaskRecord extends AiTaskIdentity {
  taskId: string;
  providerSessionId: string;
  status: AiTaskStatus;
  finalOutputRef: string | null;
  detectedSourceLanguage: string | null;
  pendingRequest: boolean;
  conversationId: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface AiStoredDraft {
  draftId: string;
  kind: AiDraftKind;
  extension: string;
  mimeType: string;
  metaJson: string;
  bytes: Uint8Array;
  createdAt: number;
}

export function sha256Hex(parts: readonly (string | Uint8Array)[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function aiSourceFingerprint(bytes: Uint8Array): string {
  return sha256Hex([bytes]);
}

export function aiTaskId(identity: AiTaskIdentity): string {
  return sha256Hex([
    "langnext-ai-document-task",
    identity.sourceFingerprint,
    identity.sourceFormat,
    identity.sourceLanguage,
    identity.targetLanguage,
    identity.presetFingerprint,
    identity.modelFingerprint,
  ]);
}

export function aiTaskIdentityMatches(task: AiTaskRecord, identity: AiTaskIdentity): boolean {
  return (
    task.sourceFingerprint === identity.sourceFingerprint &&
    task.sourceFormat === identity.sourceFormat &&
    task.sourceLanguage === identity.sourceLanguage &&
    task.targetLanguage === identity.targetLanguage &&
    task.presetFingerprint === identity.presetFingerprint &&
    task.modelFingerprint === identity.modelFingerprint
  );
}

export async function ensureAiDocumentTables(database: SqliteDatabase): Promise<void> {
  await database.exec(
    "CREATE TABLE IF NOT EXISTS agent_ai_document_tasks (" +
      "task_id TEXT PRIMARY KEY, source_fingerprint TEXT NOT NULL, source_name TEXT NOT NULL, " +
      "source_format TEXT NOT NULL, source_language TEXT NOT NULL, target_language TEXT NOT NULL, " +
      "preset_fingerprint TEXT NOT NULL, model_fingerprint TEXT NOT NULL, " +
      "provider_session_id TEXT NOT NULL, status TEXT NOT NULL, final_output_ref TEXT, " +
      "detected_source_language TEXT, pending_request INTEGER NOT NULL DEFAULT 0, " +
      "conversation_id INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS agent_ai_workspace_files (" +
      "task_id TEXT NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL, " +
      "PRIMARY KEY (task_id, path));" +
      "CREATE TABLE IF NOT EXISTS agent_ai_assets (" +
      "task_id TEXT NOT NULL, asset_id TEXT NOT NULL, mime_type TEXT NOT NULL, " +
      "width INTEGER NOT NULL, height INTEGER NOT NULL, bytes BLOB NOT NULL, " +
      "created_at INTEGER NOT NULL, PRIMARY KEY (task_id, asset_id));" +
      "CREATE TABLE IF NOT EXISTS agent_ai_drafts (" +
      "task_id TEXT NOT NULL, draft_id TEXT NOT NULL, kind TEXT NOT NULL, extension TEXT NOT NULL, " +
      "mime_type TEXT NOT NULL, meta_json TEXT NOT NULL, bytes BLOB NOT NULL, " +
      "created_at INTEGER NOT NULL, PRIMARY KEY (task_id, draft_id));" +
      "CREATE TABLE IF NOT EXISTS agent_ai_timelines (" +
      "task_id TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at INTEGER NOT NULL);",
  );
}

/** Drops durable completed AI results so cleared history cannot be served from cache. */
export async function clearCompletedAiDocumentTasks(database: SqliteDatabase): Promise<void> {
  await ensureAiDocumentTables(database);
  await database.exec(
    "DELETE FROM agent_ai_document_tasks WHERE status = 'completed';" +
      "DELETE FROM agent_ai_timelines WHERE task_id NOT IN (SELECT task_id FROM agent_ai_document_tasks);" +
      "DELETE FROM agent_ai_drafts WHERE task_id NOT IN (SELECT task_id FROM agent_ai_document_tasks);" +
      "DELETE FROM agent_ai_workspace_files WHERE task_id NOT IN (SELECT task_id FROM agent_ai_document_tasks);" +
      "DELETE FROM agent_ai_assets WHERE task_id NOT IN (SELECT task_id FROM agent_ai_document_tasks);",
  );
}

/**
 * Removes one task's cached output and working state so an explicit retranslate starts fresh.
 * Its old durable conversation is no longer referenced by the task record.
 */
export async function resetAiDocumentTask(database: SqliteDatabase, taskId: string): Promise<void> {
  await database.transaction(async (transaction) => {
    await transaction.run("DELETE FROM agent_ai_timelines WHERE task_id = ?1", taskId);
    await transaction.run("DELETE FROM agent_ai_drafts WHERE task_id = ?1", taskId);
    await transaction.run("DELETE FROM agent_ai_workspace_files WHERE task_id = ?1", taskId);
    await transaction.run("DELETE FROM agent_ai_assets WHERE task_id = ?1", taskId);
    await transaction.run("DELETE FROM agent_ai_document_tasks WHERE task_id = ?1", taskId);
  });
}

export type AiStoredTimelineResult =
  | { status: "ok"; state: AiTimelineState }
  | { status: "missing" }
  | { status: "invalid" };

/** Reads the task-scoped Timeline checkpoint; corrupted JSON is reported as invalid. */
export async function readAiTimelineState(
  database: SqliteDatabase,
  taskId: string,
): Promise<AiStoredTimelineResult> {
  const row = await database.get<{ state_json: string }>(
    "SELECT state_json FROM agent_ai_timelines WHERE task_id = ?1",
    taskId,
  );
  if (!row) return { status: "missing" };
  try {
    const state = parseTimelineState(JSON.parse(row.state_json));
    return state ? { status: "ok", state } : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}

/** Persists one validated Timeline checkpoint for the existing task. */
export async function saveAiTimelineState(
  database: SqliteDatabase,
  taskId: string,
  state: AiTimelineState,
): Promise<void> {
  await database.run(
    "INSERT INTO agent_ai_timelines (task_id, state_json, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(task_id) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at",
    taskId,
    JSON.stringify(state),
    now(),
  );
}

interface TaskRow {
  task_id: string;
  source_fingerprint: string;
  source_name: string;
  source_format: string;
  source_language: string;
  target_language: string;
  preset_fingerprint: string;
  model_fingerprint: string;
  provider_session_id: string;
  status: string;
  final_output_ref: string | null;
  detected_source_language: string | null;
  pending_request: number;
  conversation_id: number | null;
  created_at: number;
  updated_at: number;
}

function taskRecord(row: TaskRow): AiTaskRecord {
  return {
    taskId: row.task_id,
    sourceFingerprint: row.source_fingerprint,
    sourceName: row.source_name,
    sourceFormat: row.source_format as AiDocumentFormat,
    sourceLanguage: row.source_language,
    targetLanguage: row.target_language,
    presetFingerprint: row.preset_fingerprint,
    modelFingerprint: row.model_fingerprint,
    providerSessionId: row.provider_session_id,
    status: row.status as AiTaskStatus,
    finalOutputRef: row.final_output_ref,
    detectedSourceLanguage: row.detected_source_language,
    pendingRequest: Number(row.pending_request) !== 0,
    conversationId: row.conversation_id == null ? null : Number(row.conversation_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export async function readAiTask(
  database: SqliteDatabase,
  taskId: string,
): Promise<AiTaskRecord | undefined> {
  const row = await database.get<TaskRow>(
    "SELECT task_id, source_fingerprint, source_name, source_format, source_language, target_language, preset_fingerprint, model_fingerprint, provider_session_id, status, final_output_ref, detected_source_language, pending_request, conversation_id, created_at, updated_at FROM agent_ai_document_tasks WHERE task_id = ?1",
    taskId,
  );
  return row ? taskRecord(row) : undefined;
}

export async function createAiTask(
  database: SqliteDatabase,
  taskId: string,
  identity: AiTaskIdentity,
  providerSessionId: string,
): Promise<AiTaskRecord> {
  const timestamp = now();
  await database.run(
    "INSERT INTO agent_ai_document_tasks (task_id, source_fingerprint, source_name, source_format, source_language, target_language, preset_fingerprint, model_fingerprint, provider_session_id, status, final_output_ref, detected_source_language, pending_request, conversation_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'running', NULL, NULL, 0, NULL, ?10, ?10)",
    taskId,
    identity.sourceFingerprint,
    identity.sourceName,
    identity.sourceFormat,
    identity.sourceLanguage,
    identity.targetLanguage,
    identity.presetFingerprint,
    identity.modelFingerprint,
    providerSessionId,
    timestamp,
  );
  return {
    taskId,
    ...identity,
    providerSessionId,
    status: "running",
    finalOutputRef: null,
    detectedSourceLanguage: null,
    pendingRequest: false,
    conversationId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function markAiTaskRunning(
  database: SqliteDatabase,
  taskId: string,
  clearPending: boolean,
): Promise<void> {
  await database.run(
    "UPDATE agent_ai_document_tasks SET status = 'running', pending_request = CASE WHEN ?2 = 1 THEN 0 ELSE pending_request END, updated_at = ?3 WHERE task_id = ?1",
    taskId,
    clearPending ? 1 : 0,
    now(),
  );
}

export async function setAiTaskConversation(
  database: SqliteDatabase,
  taskId: string,
  conversationId: number,
): Promise<void> {
  await database.run(
    "UPDATE agent_ai_document_tasks SET conversation_id = ?2, updated_at = ?3 WHERE task_id = ?1",
    taskId,
    conversationId,
    now(),
  );
}

export async function markAiTaskRequestIntent(
  database: SqliteDatabase,
  taskId: string,
): Promise<void> {
  await database.run(
    "UPDATE agent_ai_document_tasks SET pending_request = 1, updated_at = ?2 WHERE task_id = ?1",
    taskId,
    now(),
  );
}

export async function markAiTaskResponseCommitted(
  database: SqliteDatabase,
  taskId: string,
): Promise<void> {
  await database.run(
    "UPDATE agent_ai_document_tasks SET pending_request = 0, updated_at = ?2 WHERE task_id = ?1",
    taskId,
    now(),
  );
}

export async function markAiTaskFinished(
  database: SqliteDatabase,
  taskId: string,
  status: "completed" | "cancelled" | "failed",
): Promise<void> {
  if (status === "completed") {
    await database.run(
      "UPDATE agent_ai_document_tasks SET status = 'completed', pending_request = 0, updated_at = ?2 WHERE task_id = ?1",
      taskId,
      now(),
    );
    return;
  }
  await database.run(
    "UPDATE agent_ai_document_tasks SET status = CASE WHEN status = 'completed' THEN status ELSE ?2 END, pending_request = CASE WHEN status = 'completed' THEN 0 ELSE pending_request END, updated_at = ?3 WHERE task_id = ?1",
    taskId,
    status,
    now(),
  );
}

export async function publishAiTaskOutput(
  database: SqliteDatabase,
  taskId: string,
  draft: AiStoredDraft,
  detectedSourceLanguage: string | null,
): Promise<void> {
  const timestamp = now();
  await database.transaction(async (transaction) => {
    await transaction.run(
      "INSERT INTO agent_ai_drafts (task_id, draft_id, kind, extension, mime_type, meta_json, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(task_id, draft_id) DO UPDATE SET kind = excluded.kind, extension = excluded.extension, mime_type = excluded.mime_type, meta_json = excluded.meta_json, bytes = excluded.bytes, created_at = excluded.created_at",
      taskId,
      draft.draftId,
      draft.kind,
      draft.extension,
      draft.mimeType,
      draft.metaJson,
      draft.bytes,
      draft.createdAt,
    );
    await transaction.run(
      "UPDATE agent_ai_document_tasks SET status = 'completed', final_output_ref = ?2, detected_source_language = COALESCE(?3, detected_source_language), pending_request = 0, updated_at = ?4 WHERE task_id = ?1",
      taskId,
      draft.draftId,
      detectedSourceLanguage,
      timestamp,
    );
  });
}

export interface AiStoredAsset {
  assetId: string;
  mimeType: string;
  width: number;
  height: number;
  bytes: Uint8Array;
  createdAt: number;
}

export async function insertAiDraft(
  database: SqliteDatabase,
  taskId: string,
  draft: AiStoredDraft,
): Promise<void> {
  await database.run(
    "INSERT INTO agent_ai_drafts (task_id, draft_id, kind, extension, mime_type, meta_json, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT(task_id, draft_id) DO UPDATE SET kind = excluded.kind, extension = excluded.extension, mime_type = excluded.mime_type, meta_json = excluded.meta_json, bytes = excluded.bytes, created_at = excluded.created_at",
    taskId,
    draft.draftId,
    draft.kind,
    draft.extension,
    draft.mimeType,
    draft.metaJson,
    draft.bytes,
    draft.createdAt,
  );
}

export async function insertAiAsset(
  database: SqliteDatabase,
  taskId: string,
  asset: AiStoredAsset,
): Promise<void> {
  await database.run(
    "INSERT INTO agent_ai_assets (task_id, asset_id, mime_type, width, height, bytes, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT(task_id, asset_id) DO UPDATE SET mime_type = excluded.mime_type, width = excluded.width, height = excluded.height, bytes = excluded.bytes, created_at = excluded.created_at",
    taskId,
    asset.assetId,
    asset.mimeType,
    asset.width,
    asset.height,
    asset.bytes,
    asset.createdAt,
  );
}

interface AssetRow {
  asset_id: string;
  mime_type: string;
  width: number;
  height: number;
  bytes: Uint8Array;
  created_at: number;
}

export async function readAiAsset(
  database: SqliteDatabase,
  taskId: string,
  assetId: string,
): Promise<AiStoredAsset | undefined> {
  const row = await database.get<AssetRow>(
    "SELECT asset_id, mime_type, width, height, bytes, created_at FROM agent_ai_assets WHERE task_id = ?1 AND asset_id = ?2",
    taskId,
    assetId,
  );
  if (!row) return undefined;
  return {
    assetId: row.asset_id,
    mimeType: row.mime_type,
    width: Number(row.width),
    height: Number(row.height),
    bytes: row.bytes,
    createdAt: Number(row.created_at),
  };
}

interface DraftRow {
  draft_id: string;
  kind: string;
  extension: string;
  mime_type: string;
  meta_json: string;
  bytes: Uint8Array;
  created_at: number;
}

export async function readAiDraft(
  database: SqliteDatabase,
  taskId: string,
  draftId: string,
): Promise<AiStoredDraft | undefined> {
  const row = await database.get<DraftRow>(
    "SELECT draft_id, kind, extension, mime_type, meta_json, bytes, created_at FROM agent_ai_drafts WHERE task_id = ?1 AND draft_id = ?2",
    taskId,
    draftId,
  );
  if (!row) return undefined;
  return {
    draftId: row.draft_id,
    kind: row.kind as AiDraftKind,
    extension: row.extension,
    mimeType: row.mime_type,
    metaJson: row.meta_json,
    bytes: row.bytes,
    createdAt: Number(row.created_at),
  };
}

interface WorkspaceRow {
  path: string;
  content: string;
}

/** Workspace persisted per task in the dedicated agent database. */
export class SqliteAiWorkspace implements AiWorkspace {
  constructor(
    private readonly database: SqliteDatabase,
    private readonly taskId: string,
  ) {}

  async read(path: string): Promise<string | null> {
    const row = await this.database.get<{ content: string }>(
      "SELECT content FROM agent_ai_workspace_files WHERE task_id = ?1 AND path = ?2",
      this.taskId,
      path,
    );
    return row?.content ?? null;
  }

  async write(path: string, content: string): Promise<number> {
    await this.database.run(
      "INSERT INTO agent_ai_workspace_files (task_id, path, content, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(task_id, path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at",
      this.taskId,
      path,
      content,
      now(),
    );
    return new TextEncoder().encode(content).byteLength;
  }

  async edit(path: string, oldText: string, newText: string): Promise<AiWorkspaceEditResult> {
    const current = await this.read(path);
    if (current === null) return { ok: false, reason: "missing" };
    const result = exactEdit(current, oldText, newText);
    if (!result.ok) return result;
    await this.write(path, result.updated);
    return { ok: true, lineRange: result.lineRange };
  }

  async list(): Promise<AiWorkspaceFile[]> {
    const rows = await this.database.all<WorkspaceRow>(
      "SELECT path, content FROM agent_ai_workspace_files WHERE task_id = ?1 ORDER BY path",
      this.taskId,
    );
    return rows.map((row) => ({
      path: row.path,
      byteLength: new TextEncoder().encode(row.content).byteLength,
    }));
  }

  async delete(path: string): Promise<boolean> {
    const changes = await this.database.runCounted(
      "DELETE FROM agent_ai_workspace_files WHERE task_id = ?1 AND path = ?2",
      this.taskId,
      path,
    );
    return changes > 0;
  }
}
