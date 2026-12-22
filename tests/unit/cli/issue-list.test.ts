// `tmb issue list` shows an issue's status, or its state when it has none.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATIONS, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-issue-list-"));
  const ran = spawnSync("git", ["init", "-q"], { cwd: dir, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(ran.stderr);
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const localIssue = (status?: string): string => {
  const id = OPERATIONS.issue_create.run(store, HUMAN, { title: "Show me" }).id;
  if (status !== undefined) store.updateIssue(HUMAN, id, { status: status as never });
  return id;
};

describe("tmb issue list", () => {
  test("shows the status, or the state when there is none, in aligned columns", async () => {
    const working = localIssue("in_progress");
    const plain = localIssue();
    const mirrored = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "No status", state: "closed", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    const out: string[] = [];
    const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["list", "--state", "all"]);
    expect(code).toBe(0);
    const lines = out.join("\n").split("\n");
    expect(lines.find((line) => line.startsWith(working))).toContain(`${working}  in_progress  Show me`);
    expect(lines.find((line) => line.startsWith(plain))).toContain(`${plain}  backlog      Show me`);
    expect(lines.find((line) => line.startsWith(mirrored))).toContain(`${mirrored}  closed       No status`);
  });
});
