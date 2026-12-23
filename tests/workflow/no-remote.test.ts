// Workflow simulation: a project with no remote (trustmybot/tmb#183). Nothing is pushed and no
// pull request opens: once the reviewer passes a feature branch, or a truest task, tmb records it
// ready and tells the Human the merge command. The Human merges locally, and tmb records the
// feature branch merged, or the task closed, once the base branch holds its tip. A fake `gh` on PATH
// logs every call, so a step that reached GitHub would show.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { writeSettings } from "../lib/config.ts";
import type { FeatureSummary, TaskCloseResult } from "../../src/engine/index.ts";
import { callAnswer, callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { fakeGh } from "../lib/fake-gh.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { scratch, env, git, tmb, human, tmbJson, setUpProject, commitFile, startSubagent, stopSubagent, connect, sessionStart, cleanup, tool } = tmbProcesses("tmb-workflow-no-remote-");
afterAll(cleanup);

const { bin: fakeBin, log: ghLog } = fakeGh(scratch, { answer: "exit 1" });
env.PATH = `${fakeBin}${path.delimiter}${env.PATH}`;

/** Runs the merge command tmb gave, in its folder, as the Human would. */
function humanMerges(merge: { dir: string; command: string }): void {
  const result = spawnSync("sh", ["-c", merge.command], {
    cwd: merge.dir,
    env: { ...env, GIT_AUTHOR_NAME: "h", GIT_AUTHOR_EMAIL: "h@example.com", GIT_COMMITTER_NAME: "h", GIT_COMMITTER_EMAIL: "h@example.com", GIT_EDITOR: "true" },
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.status !== 0) throw new Error(`${merge.command}: ${result.stderr}`);
}

const ghCalled = (): boolean => existsSync(ghLog) && readFileSync(ghLog, "utf8").trim() !== "";

describe("a project with no remote ends with a local merge by the Human", () => {
  test("agile: the close skips the backup push, a passed branch is ready, and the Human's merge makes it merged", async () => {
    const project = setUpProject("true");
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    try {
      await callAnswer(client, "feature_start", { name: "feat/greet" });
      const task = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/greet", intent: "Add greet", files: ["src"], criteria: ["SC1: it greets"] });
      commitFile(task.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");

      // 1. The close folds the task and skips the backup push, with no error.
      const closed = await callJson<TaskCloseResult>(client, "task_close", { id: task.id, role: "worker" });
      expect(closed.push).toMatchObject({ result: "skipped" });
      const brief = await callAnswer(client, "feature_brief", { feature: "feat/greet" });

      // 2. The reviewer's pass says no pull request opens.
      expect(startSubagent(project, "reviewer", `${brief.reviewLine}\nReview the branch.`)).toBeNull();
      const passed = await callAnswer(client, "feature_review", { feature: "feat/greet", commit: brief.tip, verdict: "pass", role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(passed.next).toContain("no remote");
      expect(passed.next).not.toContain("pull request may open");
      // The pass itself approved the branch.
      expect(passed.localMerge).toEqual({ dir: project, command: "git switch main && git merge --no-ff feat/greet", otherwise: expect.any(String) });

      // 3. The branch is approved; nothing reached GitHub.
      expect((await callAnswer(client, "feature_brief", { feature: "feat/greet" })).state).toBe("approved");
      expect(ghCalled()).toBe(false);

      // 4. A fix task opens the ready branch again; its new tip needs a new pass or waiver before it is ready.
      const fix = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/greet", intent: "Greet by name", files: ["src"], criteria: ["SC1: x"] });
      expect((await callAnswer(client, "feature_brief", { feature: "feat/greet" })).state).toBe("open");
      const fixed = commitFile(fix.worktree, "src/greet.ts", "export const greet = (name) => 'hi ' + name;\n", "greet by name");
      await callJson<TaskCloseResult>(client, "task_close", { id: fix.id, role: "worker" });
      expect(await callAnswer(client, "feature_brief", { feature: "feat/greet" })).toMatchObject({ tip: fixed, covered: false });
      expect(human(["feature", "waive", "feat/greet", "--reason", "The Human read the fix"], project)).toContain(passed.localMerge!.command);

      // 5. Until the Human merges, it stays ready; after, it is merged and the session start says so.
      const list = async () => (await callJson<FeatureSummary[]>(client, "feature_list", {})).find((f) => f.name === "feat/greet");
      expect(await list()).toMatchObject({ state: "approved" });
      humanMerges(passed.localMerge!);
      expect(sessionStart(project)).toContain("feat/greet: the base branch main holds the work of its tip");
      expect(await list()).toMatchObject({ state: "merged" });

      // 6. The merge closed the issue itself, as tmb (docs/flows/3_TASKS.md, "The issue closes itself"); more work on the merged branch is refused even for another issue.
      const issueEvents = tmbJson<{ type: string; data: Record<string, unknown>; actor: { kind: string } }[]>(["history", issue.id], project);
      expect(issueEvents.findLast((event) => event.type === "updated" && event.data.state === "closed")).toMatchObject({ actor: { kind: "tmb" } });
      const other = await callAnswer(client, "issue_create", { title: "Greet in French" });
      expect(await callRefused(client, "task_start", { issue_id: other.id, kind: "code", feature: "feat/greet", intent: "More", files: ["src"], criteria: ["SC1: x"] })).toContain("is merged");
    } finally {
      await client.close();
    }
  }, 60_000);

  test("truest: a passed task is rebased onto the local base, ready, and closed once the Human merges it", async () => {
    const project = setUpProject("true", { "README.md": "hello\n", "src/lines.txt": "one\ntwo\n" });
    writeSettings(project, { branching_strategy: "github-flow" });
    const issue = tool(project, "issue_create", { title: "Fix the lines" });
    const client = await connect(project, "claude-code");
    try {
      const task = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Fix line two", files: ["src"], criteria: ["SC1: it works"] });
      const commit = commitFile(task.worktree, "src/lines.txt", "one\nTWO\n", "fix two");
      await callJson<TaskCloseResult>(client, "task_close", { id: task.id, role: "worker" });

      // 1. The local base branch moved. The reviewer's pass rebases the task onto it, keeps the review, and records it ready.
      commitFile(project, "OTHER.md", "other\n", "someone else's change");
      expect(startSubagent(project, "reviewer", `review_task=${task.id}`)).toBeNull();
      const passed = await callAnswer(client, "task_review", { id: task.id, commit, verdict: "pass", role: "reviewer" });
      stopSubagent(project, "reviewer");
      expect(passed.next).toContain("no remote");
      expect(passed).toMatchObject({ state: "approved", localMerge: { dir: project, command: `git switch main && git merge --no-ff ${task.branch}` } });

      // 2. The approved task's worktree is gone, its branch kept at the rebased commit.
      const rebased = (await callAnswer(client, "task_brief", { id: task.id })).commitSha as string;
      expect(rebased).not.toBe(commit);
      expect(git(project, "merge-base", "main", rebased)).toBe(git(project, "rev-parse", "main"));
      expect(existsSync(task.worktree)).toBe(false);
      expect(git(project, "rev-parse", task.branch)).toBe(rebased);
      expect(ghCalled()).toBe(false);

      // 3. The Human merges; the task is closed at the next look.
      expect((await callAnswer(client, "task_list", { state: "approved" })).map((t: { id: string }) => t.id)).toEqual([task.id]);
      humanMerges(passed.localMerge!);
      expect(await callAnswer(client, "task_list", { state: "approved" })).toEqual([]);
      expect(await callAnswer(client, "task_brief", { id: task.id })).toMatchObject({ state: "done" });
      expect(readFileSync(path.join(project, "src/lines.txt"), "utf8")).toBe("one\nTWO\n");

      // 4. The merge closed the issue, so the next tasks work a new one. A ready task the Human will not merge as it is is dropped; its branch is kept.
      expect(await callAnswer(client, "issue_get", { id: issue.id })).toMatchObject({ issue: { state: "closed" } });
      const next = await callAnswer(client, "issue_create", { title: "Add more lines" });
      const readyTask = async (intent: string, file: string): Promise<{ id: string; branch: string }> => {
        const started = await callAnswer(client, "task_start", { issue_id: next.id, kind: "code", intent, files: ["src"], criteria: ["SC1: it works"] });
        commitFile(started.worktree, file, `${intent}\n`, intent);
        await callJson<TaskCloseResult>(client, "task_close", { id: started.id, role: "worker" });
        expect(human(["task", "waive", started.id, "--reason", "The Human read it"], project)).toContain(`git merge --no-ff ${started.branch}`);
        return { id: started.id, branch: started.branch };
      };
      const squashed = await readyTask("Add three", "src/three.txt");
      expect((await callAnswer(client, "task_abandon", { id: squashed.id, reason: "The Human squashed it by hand" })).keptBranch).toContain(squashed.branch);
      expect(await callAnswer(client, "task_brief", { id: squashed.id })).toMatchObject({ state: "abandoned" });
    } finally {
      await client.close();
    }
  }, 60_000);
  test("a squash or a rebase merge by hand counts as merged too (trustmybot/tmb#214)", async () => {
    const project = setUpProject("true");
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    try {
      await callAnswer(client, "feature_start", { name: "feat/squash" });
      for (const [file, text] of [["src/a.ts", "export const a = 1;\n"], ["src/b.ts", "export const b = 2;\n"]] as const) {
        const task = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/squash", intent: `Add ${file}`, files: ["src"], criteria: ["SC1: x"] });
        commitFile(task.worktree, file, text, `add ${file}`);
        await callJson<TaskCloseResult>(client, "task_close", { id: task.id, role: "worker" });
      }
      human(["feature", "waive", "feat/squash", "--reason", "The Human read it"], project);

      // The Human squashes the branch into one commit on main: the tip is not on main, its work is.
      const list = async () => (await callJson<FeatureSummary[]>(client, "feature_list", {})).find((f) => f.name === "feat/squash");
      expect(await list()).toMatchObject({ state: "approved" });
      git(project, "merge", "--squash", "feat/squash");
      git(project, "commit", "-q", "-m", "squash feat/squash");
      expect(git(project, "branch", "--contains", git(project, "rev-parse", "feat/squash"))).not.toContain("main");
      expect(await list()).toMatchObject({ state: "merged" });

      // A ready branch whose work is only partly on main stays ready. The merge closed the first issue, so it works a new one.
      const second = await callAnswer(client, "issue_create", { title: "Add c" });
      await callAnswer(client, "feature_start", { name: "feat/part" });
      const part = await callAnswer(client, "task_start", { issue_id: second.id, kind: "code", feature: "feat/part", intent: "Add c", files: ["src"], criteria: ["SC1: x"] });
      commitFile(part.worktree, "src/c.ts", "export const c = 3;\n", "add c");
      await callJson<TaskCloseResult>(client, "task_close", { id: part.id, role: "worker" });
      human(["feature", "waive", "feat/part", "--reason", "The Human read it"], project);
      commitFile(project, "src/c.ts", "export const c = 4;\n", "a different c on main");
      expect((await callJson<FeatureSummary[]>(client, "feature_list", {})).find((f) => f.name === "feat/part")).toMatchObject({ state: "approved" });
    } finally {
      await client.close();
    }
  }, 60_000);

  test("the known limit: after a squash the base changed the same lines again, so the branch stays ready until it is dropped", async () => {
    const project = setUpProject("true");
    const issue = tool(project, "issue_create", { title: "Greet the user" });
    const client = await connect(project, "claude-code");
    try {
      await callAnswer(client, "feature_start", { name: "feat/limit" });
      const task = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", feature: "feat/limit", intent: "Add greet", files: ["src"], criteria: ["SC1: x"] });
      commitFile(task.worktree, "src/greet.ts", "export const greet = () => 'hi';\n", "add greet");
      await callJson<TaskCloseResult>(client, "task_close", { id: task.id, role: "worker" });
      human(["feature", "waive", "feat/limit", "--reason", "The Human read it"], project);
      // The list that names the ready branch says how to end it when tmb cannot see its merge.
      expect(tmb(["feature", "list"], project)).toContain("abandons feat/limit with feature_abandon");

      // The Human squashes it onto main, then main changes the same line again: tmb cannot tell.
      git(project, "merge", "--squash", "feat/limit");
      git(project, "commit", "-q", "-m", "squash feat/limit");
      commitFile(project, "src/greet.ts", "export const greet = () => 'hello';\n", "greet differently");
      const list = async () => (await callJson<FeatureSummary[]>(client, "feature_list", {})).find((f) => f.name === "feat/limit");
      expect(await list()).toMatchObject({ state: "approved" });

      // The Human ends it with the reason saying where the work went; the branch is kept.
      const dropped = await callAnswer(client, "feature_abandon", { feature: "feat/limit", reason: "squashed onto main, then changed there" });
      expect(JSON.stringify(dropped)).toContain("git branch -D feat/limit");
      expect(await list()).toMatchObject({ state: "abandoned", abandonReason: "squashed onto main, then changed there" });
      expect(git(project, "rev-parse", "--verify", "feat/limit")).not.toBe("");
    } finally {
      await client.close();
    }
  }, 60_000);

  test("a truest task cherry-picked onto the base branch by hand is closed", async () => {
    const project = setUpProject("true", { "README.md": "hello\n", "src/lines.txt": "one\ntwo\n" });
    writeSettings(project, { branching_strategy: "github-flow" });
    const issue = tool(project, "issue_create", { title: "Fix the lines" });
    const client = await connect(project, "claude-code");
    try {
      const task = await callAnswer(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Fix line two", files: ["src"], criteria: ["SC1: it works"] });
      commitFile(task.worktree, "src/lines.txt", "one\nTWO\n", "fix two");
      await callJson<TaskCloseResult>(client, "task_close", { id: task.id, role: "worker" });
      human(["task", "waive", task.id, "--reason", "The Human read it"], project);
      const approved = (await callAnswer(client, "task_brief", { id: task.id })).commitSha as string;
      commitFile(project, "OTHER.md", "other\n", "someone else's change");
      git(project, "cherry-pick", approved);
      expect(await callAnswer(client, "task_list", { state: "approved" })).toEqual([]);
      expect(await callAnswer(client, "task_brief", { id: task.id })).toMatchObject({ state: "done" });
    } finally {
      await client.close();
    }
  }, 60_000);
});
