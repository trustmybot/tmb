// `tmb issue show` prints the issue's delivery and its outcomes as two blocks, then its next action
// (IP-4, IP-14): a finished task count never reads as acceptance.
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
  dir = mkdtempSync(join(tmpdir(), "tmb-issue-show-"));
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

async function show(id: string): Promise<string> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }).run(["show", id]);
  expect({ code, err }).toEqual({ code: 0, err: [] });
  return out.join("\n");
}

const create = (body: string): string => OPERATIONS.issue_create.run(store, HUMAN, { title: "Show me", body }).id;

function mergeTaskOn(issueId: string): void {
  const id = store.appendTask(HUMAN, { issueId, title: "t", state: "in_progress", featureId: null });
  store.updateTask(HUMAN, id, { state: "done", move: { cause: "merged", causeRef: null } });
}

describe("tmb issue show", () => {
  test("prints the Delivery and Outcomes blocks apart, with the next action", async () => {
    const id = create("## Required outcomes\n- [x] login works: tests pass\n- [ ] logout works\n- [ ] ~~old~~");
    mergeTaskOn(id);
    const text = await show(id);
    expect(text).toContain(
      [
        "Delivery:",
        "  Tasks: 1 done, 0 in progress, 0 in review, 0 approved, 0 failed, 0 abandoned.",
        "  Its work is merged into the base branch.",
        "",
        "Outcomes, as recorded in the issue body (not verified acceptance):",
        "  The work is merged, but 1 required outcome is unmet, so the issue is not accepted.",
        "  - met: login works: tests pass",
        "  - unmet: logout works",
        "  - removed: old",
        "",
        "Next action: check the evidence for the 1 unmet outcome, then tick it with that evidence or get the Human's recorded removal, then close the issue.",
      ].join("\n"),
    );
  });

  test("an issue with no section says acceptance is the Human's, even with its work merged", async () => {
    const id = create("No section here.");
    mergeTaskOn(id);
    const text = await show(id);
    expect(text).toContain("Outcomes, as recorded in the issue body (not verified acceptance):\n  No required outcomes listed; acceptance is the Human's.\n");
    expect(text).toContain("Next action: the Human accepts the work or not, then the issue is closed.");
  });

  test("flags two Required outcomes sections as an ambiguity to fix in the body", async () => {
    const id = create("## Required outcomes\n- [x] import works\n\n## Notes\n\n## Required outcomes\n- [ ] export works");
    mergeTaskOn(id);
    const text = await show(id);
    expect(text).toContain('  Ambiguity: the body has 2 "## Required outcomes" sections; merge them into one canonical section.\n');
    expect(text).toContain("  - met: import works\n  - unmet: export works\n");
  });

  test("prints each parent's title and the first line of each of its decisions, oldest first", async () => {
    const parent = OPERATIONS.issue_create.run(store, HUMAN, { title: "Reports", body: "Constraint: reports never leave the tenant." }).id;
    const goal = OPERATIONS.issue_create.run(store, HUMAN, { title: "Grow", body: "" }).id;
    const child = create("Child body.");
    store.linkIssues(child, "parent", parent, HUMAN);
    store.linkIssues(parent, "parent", goal, HUMAN);
    OPERATIONS.issue_note.run(store, HUMAN, { issue_id: parent, kind: "decision", body: "No uploads\nbecause of the tenant rule" });
    OPERATIONS.issue_note.run(store, HUMAN, { issue_id: parent, kind: "decision", body: "CSV export" });
    const text = await show(child);
    expect(text).toContain(
      [
        "Parents, nearest first:",
        `- Reports (${parent}, open)`,
        "  Constraint: reports never leave the tenant.",
        "  Decisions, oldest first:",
        "  - No uploads",
        "  - CSV export",
        `- Grow (${goal}, open)`,
        "  No decisions.",
      ].join("\n"),
    );
    expect(text).not.toContain("because of the tenant rule");
  });
});
