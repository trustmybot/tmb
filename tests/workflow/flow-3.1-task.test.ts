// Flow 3.1, Task (docs/flows/FLOWS.md): this file is its scenario test.
// Workflow simulation of a simple task: the planner records the
// issue, starts a feature branch and a task, a worker commits the work and closes it, and the
// close folds it into the feature branch. Along the way the worker is refused the planner's
// steps. Scripted as tool calls through the tool server, with no model.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";
import { closing } from "../lib/checklist.ts";

setDefaultTimeout(30_000);

const FEATURE = "feat/hello";
const FILE = "hello.txt";
const CHECK = `test -f ${FILE}`;

const { git, setUpProject, commitFile, connect, cleanup } = tmbProcesses("tmb-simple-task-");
afterAll(cleanup);

describe("a simple task: recorded, worked, closed and folded into its feature branch", () => {
  test("issue, feature branch, task, committed work and close fold it; a worker cannot start a feature branch or a task", async () => {
    const project = setUpProject(CHECK);
    const base = git(project, "rev-parse", "main");
    const client = await connect(project);
    try {
      // 1. The planner records the goal as an issue.
      const issue = await callJson(client, "issue_create", { title: "Add a hello file", body: "One file, no architecture impact." });
      expect(issue).toMatchObject({ title: "Add a hello file", state: "open", createdBy: { kind: "agent", role: "planner", host: "test" } });

      // 2. A worker cannot start the feature branch; the planner can.
      expect(await callRefused(client, "feature_start", { name: FEATURE, role: "worker" })).toBe("the worker may not start a feature branch (feature.start)");
      expect(git(project, "branch", "--list", FEATURE)).toBe("");
      const feature = await callJson(client, "feature_start", { name: FEATURE });
      expect(feature).toMatchObject({ name: FEATURE, baseCommit: base, state: "open", tasks: [] });

      // 3. A worker cannot start the task; the planner can, and gets its branch and worktree.
      const spec = { issue_id: issue.id, kind: "code", intent: "Add the hello file", files: [FILE], criteria: ["SC1: hello.txt exists"] };
      expect(await callRefused(client, "task_start", { ...spec, role: "worker" })).toBe("the worker may not start a task (task.start)");
      expect(await callJson(client, "task_list", {})).toEqual([]);
      const started = await callJson(client, "task_start", spec);
      expect(started.brief).toMatchObject({ state: "in_progress", feature: FEATURE, kind: "code", baseCommit: base, checks: [CHECK] });
      expect(existsSync(started.worktree)).toBe(true);
      expect(git(project, "worktree", "list", "--porcelain")).toContain(`branch refs/heads/${started.branch}`);

      // 4. The worker reads its brief, commits the work in the worktree and closes the task.
      const worker = { id: started.id, role: "worker" };
      const brief = await callJson(client, "task_brief", worker);
      expect(brief).toMatchObject({ worktree: started.worktree, spec: { criteria: ["SC1: hello.txt exists"] }, startLine: `task_id=${started.id}` });
      const commit = commitFile(started.worktree, FILE, "hello\n", "add hello");
      const closed = await callJson(client, "task_close", { ...closing(started), role: "worker" });
      expect(closed.fold).toEqual({ feature: FEATURE, from: base, to: commit, rebased: false });
      expect(closed.checks).toMatchObject([{ command: CHECK, status: "passed", exitCode: 0, outputTail: "" }]);
      expect(closed.brief.spec).toMatchObject({ intent: spec.intent, files: spec.files, criteria: spec.criteria });

      // 5. The task is closed at its commit, the feature branch holds it, the task's checkout is gone and the issue stays open.
      expect(git(project, "rev-parse", FEATURE)).toBe(commit);
      expect(git(project, "rev-parse", "main")).toBe(base);
      expect(existsSync(started.worktree)).toBe(false);
      expect(git(project, "branch", "--list", started.branch)).toBe("");
      expect(await callJson(client, "task_brief", worker)).toMatchObject({ state: "done", commitSha: commit });
      expect(await callJson(client, "feature_list", {})).toEqual([{ ...feature, tasks: [started.id] }]);
      expect((await callJson(client, "issue_get", { id: issue.id })).issue.state).toBe("open");
    } finally {
      await client.close();
    }
  });
});

test("compact Worker replies keep the spec, check results, proofs and diagnostics", async () => {
  const check = `if test -f ${FILE}; then echo check-output; else echo missing-hello; exit 7; fi`;
  const silentCheck = `test -s ${FILE}`;
  const project = setUpProject(check);
  const base = git(project, "rev-parse", "main");
  const client = await connect(project);
  try {
    const issue = await callJson(client, "issue_create", { title: "Add a hello file", body: "One file." });
    await callJson(client, "feature_start", { name: FEATURE });
    const scopeEvidence = { base, source: "code_graph", anchors: ["README.md:1"], gaps: ["Read the new file"] };
    const started = await callJson(client, "task_start", {
      issue_id: issue.id, kind: "code", intent: "Add the hello file", files: [FILE],
      checks: [silentCheck, check], criteria: ["Hello is present"], scope_evidence: scopeEvidence,
    });
    const worker = { id: started.id, role: "worker" };
    const brief = await callJson(client, "task_brief", worker);
    const compact = await callJson(client, "task_brief", { ...worker, compact: true });
    const { checks: _duplicate, ...spec } = brief.spec;
    expect(compact).toMatchObject({
      id: started.id, state: "in_progress", worktree: started.worktree, projectFolder: started.worktree,
      baseCommit: base, checks: [check, silentCheck], scopeEvidenceStatus: "current",
    });
    expect(compact.spec).toEqual(spec);
    expect(compact).not.toHaveProperty("startLine");
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(brief).length);

    commitFile(started.worktree, "extra.txt", "unexpected\n", "add extra file");
    const close = { ...worker, ...closing(compact) };
    const refused = await callRefused(client, "task_close", close);
    expect(refused).toContain("exited 7");
    expect(refused).toContain("missing-hello");
    expect(await callRefused(client, "task_close", { ...close, compact: true })).toBe(refused);
    expect(git(project, "rev-parse", FEATURE)).toBe(base);

    const commit = commitFile(started.worktree, FILE, "hello\n", "add hello");
    writeFileSync(path.join(project, "main-folder.txt"), "unexpected\n");
    const receipt = await callJson(client, "task_close", { ...close, compact: true });
    expect(receipt).toMatchObject({
      brief: { id: started.id, state: "done", commitSha: commit, spec: { checklist: close.checklist } },
      fold: { feature: FEATURE, from: base, to: commit, rebased: false },
      checks: [{ command: check, status: "passed", outputTail: "check-output\n" }, { command: silentCheck, status: "passed" }],
      outsideSpec: ["extra.txt"],
      mainFolder: { changes: [{ path: "main-folder.txt", change: "added", putBack: expect.any(String) }] },
    });
    expect(receipt.checkRunId).toEqual(expect.any(String));
    expect(receipt.brief.spec).toEqual({ checklist: close.checklist });
    expect(receipt.checks[1]).toEqual({ command: silentCheck, status: "passed" });
    expect(receipt.notes.join("\n")).toContain("extra.txt");
    expect(receipt.notes.join("\n")).toContain("main-folder.txt");

    const stored = await callJson(client, "task_brief", worker);
    expect(stored.spec).toEqual({ ...brief.spec, checklist: close.checklist });
    expect(stored.commitSha).toBe(commit);
    const history = await callJson(client, "task_history", worker);
    const recordedRun = history.trail.find(({ id }: { id?: string }) => id === receipt.checkRunId);
    expect(recordedRun).toMatchObject({ what: "check_run", commands: [
      { command: check, status: "passed", exitCode: 0, outputTail: "check-output\n" },
      { command: silentCheck, status: "passed", exitCode: 0, outputTail: "" },
    ] });
  } finally {
    await client.close();
  }
});
