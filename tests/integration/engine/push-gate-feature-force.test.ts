setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// Integration: the push gate refuses a push that rewrites a feature branch tmb records, a force-push
// or a delete of an open one typed by hand, while a fast-forward goes freely. The one push that may
// replace a feature branch on the remote is tmb's own lease push after a squash-merge reopen moved the
// branch to the base tip: allowed only from the old tip the reopen moved away from to the tip tmb made,
// as the record holds them. Each push is a real git push to a bare origin.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { BASE_BRANCH, callJson } from "../../lib/tmb-processes.ts";
import { pushGateProcesses } from "./push-gate-harness.ts";

const { git, commitFile, connect, cleanup, push, pushDecisions, setUpProject } = pushGateProcesses("tmb-push-gate-force-");
afterAll(cleanup);

const FEATURE = "feat/round";
const REF = `refs/heads/${FEATURE}`;
const SYNCER = { kind: "tmb", source: "syncer", remote: "the-merger" } as const;
const OLD_PR = "https://github.com/o/r/pull/1";

function withStore<T>(project: string, use: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** Commits `file` on `branch` in the project folder, back on the base branch after; returns the commit. */
function commitOn(project: string, branch: string, file: string, message: string): string {
  git(project, "checkout", "-q", branch);
  const commit = commitFile(project, file, `${message}\n`, message);
  git(project, "checkout", "-q", BASE_BRANCH);
  return commit;
}

function remoteTip(project: string): string {
  return git(project, "ls-remote", "origin", REF).split(/\s+/)[0] ?? "";
}

/** A project with origin and the open feature branch FEATURE on it, through feature_start. */
async function projectWithFeature(): Promise<{ project: string; client: Client }> {
  const project = setUpProject("true", undefined, { origin: true });
  const client = await connect(project, "claude-code");
  await callJson(client, "feature_start", { name: FEATURE });
  return { project, client };
}

/**
 * A first round on FEATURE pushed to origin, whose pull request was squash-merged: the base branch
 * holds a new commit with its work (pushed past the gate, as GitHub's merge is), and the record holds
 * the pull request merged at the round's head. feature_start then reopens it by moving it to the base
 * tip (moved_to_base). Returns the old head origin holds and the base tip the branch moved to.
 */
async function squashMergedAndReopened(project: string, client: Client): Promise<{ head: string; moved: string }> {
  const head = commitOn(project, FEATURE, "round1.txt", "round one");
  expect(push(project, "-q", "origin", FEATURE).status).toBe(0);
  const moved = commitFile(project, "round1.txt", "round one\n", "round one (squashed)");
  expect(push(project, "-q", "--no-verify", "origin", BASE_BRANCH).status).toBe(0);
  withStore(project, (store) => {
    const id = store.findFeature(FEATURE)!.id;
    store.updateFeature(SYNCER, id, { state: "pr_open", prUrl: OLD_PR, prHeadCommit: head });
    store.updateFeature(SYNCER, id, { state: "merged" });
  });
  const reopened = await callJson(client, "feature_start", { name: FEATURE });
  expect(reopened.state).toBe("open");
  expect(git(project, "rev-parse", REF)).toBe(moved);
  return { head, moved };
}

describe("the push gate on a feature branch", () => {
  test("refuses a force-push typed by hand, and a delete of the open branch", async () => {
    const { project, client } = await projectWithFeature();
    try {
      const pushed = commitOn(project, FEATURE, "a.txt", "first try");
      expect(push(project, "-q", "origin", FEATURE).status).toBe(0);
      // Rewrite the branch: its new tip does not hold what origin has.
      git(project, "branch", "-f", FEATURE, BASE_BRANCH);
      const rewritten = commitOn(project, FEATURE, "b.txt", "second try");

      const forced = push(project, "--force", "origin", FEATURE);
      expect(forced.status).not.toBe(0);
      expect(forced.stderr).toContain("tmb refused the push to origin");
      expect(forced.stderr).toContain(`feature branch ${FEATURE}`);
      expect(remoteTip(project)).toBe(pushed);

      const deleted = push(project, "origin", `:${FEATURE}`);
      expect(deleted.status).not.toBe(0);
      expect(deleted.stderr).toContain("tmb refused the push to origin");
      expect(remoteTip(project)).toBe(pushed);

      // A branch that names no feature is not judged: its force-push goes through.
      git(project, "branch", "scratch", pushed);
      expect(push(project, "-q", "origin", "scratch").status).toBe(0);
      git(project, "branch", "-f", "scratch", rewritten);
      expect(push(project, "-q", "--force", "origin", "scratch").status).toBe(0);
      expect(pushDecisions(project).map((decision) => decision.decision)).toEqual(["allow", "deny", "deny", "allow", "allow"]);
    } finally {
      await client.close();
    }
  });

  test("lets a fast-forward push of the feature branch go", async () => {
    const { project, client } = await projectWithFeature();
    try {
      commitOn(project, FEATURE, "a.txt", "one");
      expect(push(project, "-q", "origin", FEATURE).status).toBe(0);
      const next = commitOn(project, FEATURE, "b.txt", "two");
      const forward = push(project, "-q", "origin", FEATURE);
      expect(forward.stderr).not.toContain("tmb refused");
      expect(forward.status).toBe(0);
      expect(remoteTip(project)).toBe(next);
    } finally {
      await client.close();
    }
  });

  test("lets tmb's own lease push replace the old round after a squash-merge reopen", async () => {
    const { project, client } = await projectWithFeature();
    try {
      const { head } = await squashMergedAndReopened(project, client);
      expect(remoteTip(project)).toBe(head);
      // A task's close folds its commit and pushes the branch: a plain push origin refuses, then the
      // lease push over the old round's head.
      const issue = await callJson(client, "issue_create", { title: "Round two", role: "planner" });
      const task = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", feature: FEATURE, intent: "Round two", files: ["later.txt"], criteria: ["SC1: it works"] });
      const later = commitFile(task.worktree, "later.txt", "later\n", "round two");
      const closed = await callJson(client, "task_close", { id: task.id, role: "worker" });
      expect(closed.push).toMatchObject({ result: "pushed" });
      expect(closed.push.detail).toContain(`replacing the previous round at ${head}`);
      expect(remoteTip(project)).toBe(later);
      expect(pushDecisions(project).every((decision) => decision.decision === "allow")).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("refuses a lease push over an old tip that is not the one the reopen moved away from", async () => {
    const { project, client } = await projectWithFeature();
    try {
      const { moved } = await squashMergedAndReopened(project, client);
      // Someone else's commit on origin's copy of the branch, put there past the gate.
      const foreign = git(project, "commit-tree", `${moved}^{tree}`, "-p", moved, "-m", "someone else's");
      expect(push(project, "-q", "--no-verify", "--force", "origin", `${foreign}:${REF}`).status).toBe(0);

      const leased = push(project, `--force-with-lease=${REF}:${foreign}`, "origin", `${FEATURE}:${REF}`);
      expect(leased.status).not.toBe(0);
      expect(leased.stderr).toContain("tmb refused the push to origin");
      expect(remoteTip(project)).toBe(foreign);
    } finally {
      await client.close();
    }
  });
});
