import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  SqliteStorage,
  type SqliteStorageOptions,
} from "@earendil-works/pi-durable/storage/sqlite";
import { AgentDatabaseNative } from "langnext-native";

/** One native SQL value; `kind` selects which field carries it. */
interface NativeValue {
  kind: string;
  number?: number | null;
  text?: string | null;
  blob?: Uint8Array | null;
}

interface NativeRows {
  ok: boolean;
  error?: string | null;
  rows: Array<{ columns: string[]; values: NativeValue[] }>;
}

function toNative(value: SqliteValue): NativeValue {
  if (value === null) return { kind: "null" };
  if (typeof value === "number") return { kind: "number", number: value };
  if (typeof value === "string") return { kind: "text", text: value };
  if (typeof value === "bigint") {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new Error("SQLite integer is outside the safe range");
    return { kind: "number", number };
  }
  return { kind: "blob", blob: value };
}

function fromNative(value: NativeValue): SqliteValue {
  switch (value.kind) {
    case "number":
      return value.number ?? 0;
    case "text":
      return value.text ?? "";
    case "blob":
      return value.blob ?? new Uint8Array(0);
    default:
      return null;
  }
}

function nativeError(result: { error?: string | null }, fallback: string): Error {
  return new Error(result.error ?? fallback);
}

function rowObject(row: { columns: string[]; values: NativeValue[] }): Record<string, SqliteValue> {
  const record: Record<string, SqliteValue> = {};
  row.columns.forEach((column, index) => {
    record[column] = fromNative(row.values[index]!);
  });
  return record;
}

/**
 * Chord `SqliteDatabase` over the app-owned native connection. Independent calls run one at
 * a time in order. A transaction callback gets a handle bound to it; while that transaction is
 * open, a call on the database itself runs in the same transaction, which is how pi-durable
 * reads its own documents during a commit. A rejecting callback rolls back before its error
 * reaches the caller.
 */
export class AgentSqliteDatabase implements SqliteDatabase {
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private activeTransaction: number | null = null;

  constructor(private readonly handle: number) {}

  private enqueue<T>(task: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(task, task);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("database is closed");
  }

  private async execute(
    transaction: number | null,
    sql: string,
    params: readonly SqliteValue[],
  ): Promise<number> {
    this.assertOpen();
    const values = params.map(toNative);
    const result =
      transaction === null
        ? AgentDatabaseNative.run(this.handle, sql, values)
        : AgentDatabaseNative.runInTransaction(this.handle, transaction, sql, values);
    if (!result.ok) throw nativeError(result, "database write failed");
    return result.changes;
  }

  private async rows(
    transaction: number | null,
    sql: string,
    params: readonly SqliteValue[],
  ): Promise<NativeRows> {
    this.assertOpen();
    const values = params.map(toNative);
    const result: NativeRows =
      transaction === null
        ? AgentDatabaseNative.query(this.handle, sql, values)
        : AgentDatabaseNative.queryInTransaction(this.handle, transaction, sql, values);
    if (!result.ok) throw nativeError(result, "database query failed");
    return result;
  }

  private executor(transaction: number | null): SqliteExecutor {
    const inTransaction = transaction !== null;
    const queued = <T>(read: () => Promise<T>): Promise<T> =>
      inTransaction ? read() : this.enqueue(read);
    return {
      exec: async (sql: string) => {
        const write = async () => {
          this.assertOpen();
          const result = inTransaction
            ? AgentDatabaseNative.execInTransaction(this.handle, transaction!, sql)
            : AgentDatabaseNative.exec(this.handle, sql);
          if (!result.ok) throw nativeError(result, "database statement failed");
        };
        await queued(write);
      },
      run: async (sql: string, ...params: SqliteValue[]) => {
        await queued(() => this.execute(transaction, sql, params));
      },
      runCounted: async (sql: string, ...params: SqliteValue[]) => {
        return queued(() => this.execute(transaction, sql, params));
      },
      get: async <T extends object>(sql: string, ...params: SqliteValue[]) => {
        const read = async () => {
          const result = await this.rows(transaction, sql, params);
          const row = result.rows[0];
          return row === undefined ? undefined : (rowObject(row) as T);
        };
        return queued(read);
      },
      all: async <T extends object>(sql: string, ...params: SqliteValue[]) => {
        const read = async () => {
          const result = await this.rows(transaction, sql, params);
          return result.rows.map((row) => rowObject(row) as T);
        };
        return queued(read);
      },
    };
  }

  exec(sql: string): Promise<void> {
    return this.executor(this.activeTransaction).exec(sql);
  }

  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.executor(this.activeTransaction).run(sql, ...params);
  }

  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.executor(this.activeTransaction).runCounted(sql, ...params);
  }

  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.executor(this.activeTransaction).get<T>(sql, ...params);
  }

  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.executor(this.activeTransaction).all<T>(sql, ...params);
  }

  transaction<T>(callback: (transaction: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.enqueue(async () => {
      this.assertOpen();
      if (this.activeTransaction !== null) {
        throw new Error("database is already in a transaction");
      }
      const begun = AgentDatabaseNative.begin(this.handle);
      if (!begun.ok || begun.transaction == null) {
        throw nativeError(begun, "could not begin a transaction");
      }
      const transaction = begun.transaction;
      this.activeTransaction = transaction;
      try {
        const result = await callback(this.executor(transaction));
        const committed = AgentDatabaseNative.commit(this.handle, transaction);
        if (!committed.ok) {
          const rolledBack = AgentDatabaseNative.rollback(this.handle, transaction);
          if (!rolledBack.ok) {
            throw new Error("transaction commit and rollback both failed");
          }
          throw nativeError(committed, "could not commit the transaction");
        }
        return result;
      } catch (error) {
        const rolledBack = AgentDatabaseNative.rollback(this.handle, transaction);
        if (!rolledBack.ok) {
          throw new Error("transaction and rollback both failed", { cause: error });
        }
        throw error;
      } finally {
        this.activeTransaction = null;
      }
    });
  }

  close(): Promise<void> {
    return this.enqueue(async () => {
      if (this.closed) return;
      this.closed = true;
      AgentDatabaseNative.close(this.handle);
    });
  }
}

/** Opens one dedicated agent database file; callers choose a path outside the history store. */
export async function openAgentDatabase(path: string): Promise<SqliteDatabase> {
  const opened = AgentDatabaseNative.open(path);
  if (opened.handle == null) {
    throw new Error(opened.error ?? "could not open the agent database");
  }
  return new AgentSqliteDatabase(opened.handle);
}

export interface AgentSqliteStorage {
  readonly storage: SqliteStorage;
  readonly database: SqliteDatabase;
  close(): Promise<void>;
}

/** Opens the durable storage over its own database; `SqliteStorage.close()` closes both. */
export async function openAgentStorage(
  path: string,
  options?: SqliteStorageOptions,
): Promise<AgentSqliteStorage> {
  const database = await openAgentDatabase(path);
  try {
    const storage = await SqliteStorage.open(database, options);
    return { storage, database, close: () => storage.close(BACKGROUND_CONTEXT) };
  } catch (error) {
    await database.close().catch(() => {});
    throw error;
  }
}
