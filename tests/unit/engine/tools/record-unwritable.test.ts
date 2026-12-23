// A record in a read-only folder, as the gate and the tool server answer: the folder is named with
// its fix, and the record is never called unreadable.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, projectDbPath } from "../../../../src/engine/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let folder: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-unwritable-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
  // As Linux leaves a record after its last close: no -wal or -shm.
  const file = projectDbPath(project);
  const db = new Database(file);
  db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  db.close();
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
  folder = path.dirname(file);
  chmodSync(folder, 0o555);
});

afterEach(() => {
  chmodSync(folder, 0o755);
  rmSync(project, { recursive: true, force: true });
});

describe("a record in a read-only folder", () => {
  test("the gate denies, naming the folder and its chmod", () => {
    const answer = decide({ type: "worker-in-folder", projectDir: project, host: "host-a", role: "planner", action: "src/a.ts" });
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toStartWith(`tmb cannot open the project's record, so it allows nothing: ${folder} is not writable (`);
    expect(answer.reason).toContain(`\`chmod u+w ${folder}\``);
    expect(answer.reason).not.toMatch(/cannot read|move/);
  });

  test("a tool call is refused, naming the folder and its chmod", async () => {
    const session = new ToolSession(project, "test-host");
    try {
      const result = await session.call("issue_list", {});
      const text = (result.content[0] as { text: string }).text;
      expect(result.isError).toBe(true);
      expect(text).toContain(`tmb cannot use the record: ${folder} is not writable (`);
      expect(text).toContain(`\`chmod u+w ${folder}\``);
      expect(text).not.toContain("not a readable");
    } finally {
      session.close();
    }
  });
});
