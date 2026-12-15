import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import fs from "fs/promises";
import { expect, test } from "nsh/test";
import { openAgentDatabase, openAgentStorage } from "../../../src/modules/agent/sqlite";
import { openAgentSession } from "../../../src/modules/agent/session";

async function tempDatabasePath(name: string): Promise<string> {
  // Headless runs have no data directory; the native module creates the folder and file.
  const directory = `${process.dataDir ?? "target/agent-test-data"}/agent-tests`;
  return `${directory}/${name}-${crypto.randomUUID()}.sqlite3`;
}

async function removeDatabase(path: string): Promise<void> {
  try {
    for (const suffix of ["", "-wal", "-shm"]) {
      const file = `${path}${suffix}`;
      if (await fs.exists(file)) await fs.unlink(file);
    }
  } catch {
    // The test workspace may deny file deletes; the files stay under target/.
  }
}

test("agent database: a rejecting transaction rolls back and reopen keeps committed rows", async () => {
  const path = await tempDatabasePath("transaction");
  try {
    const database = await openAgentDatabase(path);
    await database.exec("CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
    await database.run("INSERT INTO notes(body) VALUES (?1)", "committed");

    let caught: unknown;
    try {
      await database.transaction(async (transaction) => {
        await transaction.run("INSERT INTO notes(body) VALUES (?1)", "discarded");
        throw new Error("boom");
      });
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toBe("boom");

    expect(await database.all("SELECT body FROM notes ORDER BY id")).toEqual([
      { body: "committed" },
    ]);
    await database.close();

    const reopened = await openAgentDatabase(path);
    expect(await reopened.all("SELECT body FROM notes ORDER BY id")).toEqual([
      { body: "committed" },
    ]);
    await reopened.close();
  } finally {
    await removeDatabase(path);
  }
});

test("agent storage: a reopened session reads back the committed conversation", async () => {
  const path = await tempDatabasePath("storage");
  try {
    const first = await openAgentStorage(path);
    const session = await openAgentSession({ storage: first.storage });
    const root = await session.root();
    const submission = await root.submit(
      { type: "write", entry: { kind: "probe.note", data: { text: "durable" } } },
      BACKGROUND_CONTEXT,
    );
    const settled = await submission.wait(BACKGROUND_CONTEXT);
    expect(settled.status).toBe("done");
    await session.close();

    const second = await openAgentStorage(path);
    const reopened = await openAgentSession({ storage: second.storage });
    const rootAgain = await reopened.root();
    expect(rootAgain.id).toBe(root.id);
    const page = await rootAgain.entries({ order: "ascending" }, 10, undefined, BACKGROUND_CONTEXT);
    expect(page.items.map((entry) => entry.kind)).toContain("probe.note");
    await reopened.close();
  } finally {
    await removeDatabase(path);
  }
});
