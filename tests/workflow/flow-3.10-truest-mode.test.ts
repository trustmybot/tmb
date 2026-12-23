// Flow 3.10, Truest mode (docs/flows/FLOWS.md): this file is its scenario test.
// Workflow simulation: Truest mode, scripted as the calls a planner, a worker, a reviewer and the
// Human make, with no model. Every task is reviewed on its own commit: an unreviewed task cannot
// reach the base branch, and a fail reopens it. With an origin the passed commit is pushed with
// plain git; with none, the pass or the waiver rebases it onto a base branch that moved, carrying
// the review over only when the patch is the same. A bare repository stands in for origin.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeSettings } from "../lib/config.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { pointGithubOrigin } from "../lib/github-stand-in.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { scratch, env, git, tmb, human, tmbJson, setUpProject, commitFile, startSubagent, stopSubagent, connect, sessionStart, cleanup, tool } =
  tmbProcesses("tmb-workflow-truest-");
afterAll(cleanup);

const LINES = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";

/** A truest project, its checks `true`, with or without an origin. */
function truestProject(origin = true): string {
  const project = setUpProject("true", { "README.md": "hello\n", "src/lines.txt": LINES }, { origin });
  if (origin) pointGithubOrigin(project, git);
  tmb(["init"], project);
  writeSettings(project, { branching_strategy: "github-flow" });
  return project;
}

/** Someone else's change lands on origin's base branch, through a clone of its own with no hook. */
function landOnOrigin(project: string, file: string, text: string): string {
  const origin = git(project, "remote", "get-url", "origin");
  const other = mkdtempSync(path.join(scratch, "other-"));
  git(other, "clone", "-q", "-b", "main", origin, ".");
  git(other, "config", "user.name", "o");
  git(other, "config", "user.email", "o@example.com");
  return commitAndPush(other, file, text);
}

function commitAndPush(clone: string, file: string, text: string): string {
  writeFileSync(path.join(clone, file), text);
  git(clone, "commit", "-q", "-am", `change ${file}`);
  git(clone, "push", "-q", "origin", "main");
  return git(clone, "rev-parse", "HEAD");
}

/** A push typed by hand, through git's pre-push hook as any push goes. */
function handPush(cwd: string, ref: string): { status: number | null; stderr: string } {
  const result = spawnSync("git", ["push", "origin", ref], { cwd, env, encoding: "utf8", timeout: 60_000 });
  return { status: result.status, stderr: result.stderr };
}

describe("Truest mode: every task is reviewed before its own pull request", () => {
  test("an unreviewed task cannot reach the base branch; fail reopens, a pass lets its commit be pushed", async () => {
    const project = truestProject();
    const issue = tool(project, "issue_create", { title: "Fix the lines" });
    const client = await connect(project, "claude-code");
    const startTask = (intent: string, files = ["src"]) =>
      callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent, files, criteria: ["SC1: it works"] });
    try {
      // 1. No feature branches in truest mode: a task is cut from the base branch.
      expect(await callRefused(client, "feature_start", { name: "feat/x" })).toContain("follows github-flow, which has no feature branches");
      const main = git(project, "rev-parse", "main");
      const task = await startTask("Fix line two");
      expect(task.brief.review).toMatchObject({ from: main, to: null, covered: false, reviewLine: `review_task=${task.id}` });
      expect(git(task.worktree, "merge-base", "HEAD", "main")).toBe(main);

      // 2. The checks pass on close and the task waits in review; nothing is pushed.
      const first = commitFile(task.worktree, "src/lines.txt", LINES.replace("two", "TWO"), "fix two");
      const closed = await callJson(client, "task_close", { id: task.id, role: "worker" });
      expect(closed.next).toContain(`review_task=${task.id}`);
      let brief = await callJson(client, "task_brief", { id: task.id });
      expect(brief).toMatchObject({ state: "in_review", review: { from: main, to: first, covered: false } });
      expect(git(project, "ls-remote", "origin", task.branch)).toBe("");
      expect(sessionStart(project)).toContain(`Tasks in review`);

      // 3. Unreviewed, it cannot reach the base branch; its own branch goes freely as a backup.
      const unreviewed = handPush(task.worktree, `HEAD:refs/heads/${task.branch}`);
      expect(unreviewed.stderr).not.toContain("tmb refused");
      expect(unreviewed.status).toBe(0);
      expect(handPush(task.worktree, `:refs/heads/${task.branch}`).status).toBe(0);
      expect(git(project, "ls-remote", "origin", task.branch)).toBe("");
      const early = handPush(task.worktree, "HEAD:refs/heads/main");
      expect(early.status).not.toBe(0);
      expect(early.stderr).toContain("tmb task waive");
      // A remote-tracking ref moved by hand does not make the commit count as already on origin.
      git(project, "update-ref", "refs/remotes/origin/sneak", first);
      expect(handPush(task.worktree, "HEAD:refs/heads/main").status).not.toBe(0);
      // A branch of the Human's own, with no task's commit, pushes freely; onto the base branch it is refused.
      git(project, "switch", "-q", "-c", "human/notes");
      commitFile(project, "NOTES.md", "mine\n", "notes");
      expect(handPush(project, "human/notes").status).toBe(0);
      const ontoBase = handPush(project, "human/notes:refs/heads/main");
      expect(ontoBase.status).not.toBe(0);
      expect(ontoBase.stderr).toContain("onto the base branch main");
      git(project, "switch", "-q", "main");

      // 4. Only a reviewer the host started records a verdict; a fail reopens the task.
      const fail = { id: task.id, commit: first, verdict: "fail", blocking: ["src/lines.txt:2 shouts"] };
      expect(await callRefused(client, "task_review", { ...fail, role: "reviewer" })).toContain("no reviewer run is open");
      expect(startSubagent(project, "reviewer", `${brief.review.reviewLine}\nReview the task.`)).toBeNull();
      expect(await callRefused(client, "task_review", { ...fail, role: "planner" })).toContain("the planner may not record a review verdict");
      expect(await callJson(client, "task_review", { ...fail, role: "reviewer" })).toMatchObject({ state: "in_progress", covered: false });
      stopSubagent(project, "reviewer");
      expect((await callJson(client, "task_brief", { id: task.id })).state).toBe("in_progress");

      // 5. Rework in the same worktree, close again, and the reviewer passes the new commit only.
      const second = commitFile(task.worktree, "src/lines.txt", LINES.replace("two", "2"), "fix two quietly");
      await callJson(client, "task_close", { id: task.id, role: "worker" });
      expect(startSubagent(project, "reviewer", brief.review.reviewLine)).toBeNull();
      expect(await callRefused(client, "task_review", { id: task.id, commit: first, verdict: "pass", role: "reviewer" })).toContain(`in review at ${second}`);
      expect(await callJson(client, "task_review", { id: task.id, commit: second.slice(0, 10), verdict: "pass", role: "reviewer" })).toMatchObject({
        state: "in_review",
        covered: true,
      });
      stopSubagent(project, "reviewer");
      brief = await callJson(client, "task_brief", { id: task.id });
      expect(brief.review).toMatchObject({ covered: true, coveredBy: "review", to: second });

      // 6. The base moves, apart from the task's lines: with a remote nothing is rebased, and the reviewed commit is pushed with plain git.
      landOnOrigin(project, "README.md", "hello again\n");
      expect(handPush(task.worktree, `HEAD:refs/heads/${task.branch}`).status).toBe(0);
      expect(git(project, "ls-remote", "origin", `refs/heads/${task.branch}`)).toStartWith(second);
      expect(await callJson(client, "task_brief", { id: task.id })).toMatchObject({ state: "in_review", worktree: task.worktree });
      expect(existsSync(task.worktree)).toBe(true);

      // 7. A comment on the pull request asks for a fix: the planner reopens the task, and the new reviewed commit updates the branch.
      await callJson(client, "task_start", { reopen: task.id, note: "A review comment asks for a newline at the end" });
      const third = commitFile(task.worktree, "src/lines.txt", `${LINES.replace("two", "2")}eight\n`, "add line eight");
      await callJson(client, "task_close", { id: task.id, role: "worker" });
      expect(startSubagent(project, "reviewer", brief.review.reviewLine)).toBeNull();
      await callJson(client, "task_review", { id: task.id, commit: third, verdict: "pass", role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(handPush(task.worktree, `HEAD:refs/heads/${task.branch}`).status).toBe(0);
      expect(git(project, "ls-remote", "origin", `refs/heads/${task.branch}`)).toStartWith(third);
    } finally {
      await client.close();
    }
  }, 60_000);

  test("a changed patch needs a new review, a conflict reopens the task, and the Human's waiver lets a task through", async () => {
    const project = truestProject(false);
    const issue = tool(project, "issue_create", { title: "More lines" });
    const client = await connect(project, "claude-code");
    const startTask = (intent: string, files = ["src"]) =>
      callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent, files, criteria: ["SC1: it works"] });
    const passAt = async (id: string, commit: string) => {
      expect(startSubagent(project, "reviewer", `review_task=${id}`)).toBeNull();
      const answer = await callJson(client, "task_review", { id, commit, verdict: "pass", role: "reviewer" });
      stopSubagent(project, "reviewer");
      return answer;
    };
    try {
      // A change two lines away rebases cleanly but changes the patch's context: the review does not carry over.
      const near = await startTask("Change line two");
      const nearCommit = commitFile(near.worktree, "src/lines.txt", LINES.replace("two", "TWO"), "two");
      await callJson(client, "task_close", { id: near.id, role: "worker" });
      const movedNear = commitFile(project, "src/lines.txt", LINES.replace("four", "FOUR"), "four");
      expect((await passAt(near.id, nearCommit)).next).toContain("changed its patch");
      const nearBrief = await callJson(client, "task_brief", { id: near.id });
      expect(nearBrief).toMatchObject({ state: "in_review", review: { from: movedNear, covered: false } });
      expect(nearBrief.review.to).not.toBe(nearCommit);
      expect(await passAt(near.id, nearBrief.review.to)).toMatchObject({ state: "approved" });

      // A conflict with the moved base reopens the task for rework.
      const clash = await startTask("Change line six");
      const clashCommit = commitFile(clash.worktree, "src/lines.txt", LINES.replace("four", "FOUR").replace("six", "SIX"), "six");
      await callJson(client, "task_close", { id: clash.id, role: "worker" });
      commitFile(project, "src/lines.txt", LINES.replace("four", "FOUR").replace("six", "6"), "6");
      expect((await passAt(clash.id, clashCommit)).next).toContain("open again");
      expect((await callJson(client, "task_brief", { id: clash.id })).state).toBe("in_progress");
      expect(git(clash.worktree, "rev-parse", "HEAD")).toBe(clashCommit);

      // The Human waives a task's review from the command line; the worker cannot.
      const waived = await startTask("Add a file", ["docs"]);
      const waivedCommit = commitFile(waived.worktree, "docs/new.txt", "new\n", "new");
      await callJson(client, "task_close", { id: waived.id, role: "worker" });
      expect(await callRefused(client, "task_waive", { id: waived.id, reason: "tiny", role: "worker" })).toContain("the worker may not waive a task's review (task.waive)");
      expect(human(["task", "waive", waived.id, "--reason", "A file the Human read"], project)).toContain(`at ${waivedCommit}`);
      expect((await callJson(client, "task_brief", { id: waived.id })).state).toBe("approved");

      // When the base branch already holds the same change, the task closes and frees its files.
      const twin = await startTask("Add a guide", ["guide"]);
      const twinCommit = commitFile(twin.worktree, "guide/a.txt", "guide\n", "guide");
      await callJson(client, "task_close", { id: twin.id, role: "worker" });
      mkdirSync(path.join(project, "guide"), { recursive: true });
      writeFileSync(path.join(project, "guide/a.txt"), "guide\n");
      git(project, "add", "guide");
      git(project, "commit", "-q", "-m", "the same guide, landed apart");
      expect((await passAt(twin.id, twinCommit)).next).toContain("already holds the change");
      expect((await callJson(client, "task_brief", { id: twin.id })).state).toBe("done");
      await startTask("Edit the guide again", ["guide"]);
    } finally {
      await client.close();
    }
  }, 60_000);
});
