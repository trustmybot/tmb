// `tmb issue list` shows an issue's status, or its state when it has none.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";
import { git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let record: TestRecord;
let dir: string;
let store: Store;

beforeEach(() => {
  record = openRecord();
  ({ dir, store } = record);
  git(dir, "init", "-q");
});

afterEach(() => record.close());

const localIssue = (status?: string): string => {
  const id = store.createIssue(HUMAN, { title: "Show me" });
  if (status !== undefined) store.updateIssue(HUMAN, id, { status: status as never });
  return id;
};

describe("tmb issue list", () => {
  test("shows the title and status, or state, and keeps links", async () => {
    const working = localIssue("in_progress");
    const plain = localIssue();
    const mirrored = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "No status", state: "closed", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    const out: string[] = [];
    const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["list", "--state", "all"]);
    expect(code).toBe(0);
    const lines = out.join("\n").split("\n");
    expect(lines).toContain("Show me  in_progress");
    expect(lines).toContain("Show me  backlog");
    expect(lines.some((line) => line.startsWith("No status  closed"))).toBe(true);
    expect(out.join("\n")).toContain("o/r#1");
    for (const id of [working, plain, mirrored]) expect(out.join("\n")).not.toContain(id);
  });
});
