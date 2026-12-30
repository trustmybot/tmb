// The task flow driven as separate processes, the way the Human, an agent and the host use
// it: the task commands, the task tools over stdio, and the hooks setup wired, which let a
// worker start only on an open task and record its run.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/index.ts";
import type { Run, Store } from "../../../src/engine/record/index.ts";
import { callJson, type ToolResult, tmbProcesses } from "../../lib/tmb-processes.ts";
import { usingStore } from "../../lib/record.ts";
import { closing } from "../../lib/checklist.ts";

setDefaultTimeout(30_000);

const WORK_FILE = "src/a/work.ts";
const FEATURE = "feat/thing";

const { env, git, run, tmb, tmbJson, setUpProject, connect, cleanup, call, tool } = tmbProcesses("tmb-task-flow-");
afterAll(cleanup);

function commitWork(worktree: string): string {
  mkdirSync(path.join(worktree, path.dirname(WORK_FILE)), { recursive: true });
  writeFileSync(path.join(worktree, WORK_FILE), "export const work = 1;\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "work");
  return git(worktree, "rev-parse", "HEAD");
}

function withStore<T>(project: string, use: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), use);
}

describe("feature branches", () => {
  test("the Human lists feature branches from the command line; a second start or a bad name is refused", () => {
    const project = setUpProject("true");
    const main = git(project, "rev-parse", "main");
    expect(tmb(["feature", "list"], project)).toContain("No feature branches.");

    tool(project, "feature_start", { name: FEATURE });
    expect(git(project, "rev-parse", FEATURE)).toBe(main);
    expect(git(project, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    const listed = tmbJson<any[]>(["feature", "list"], project);
    expect(listed).toMatchObject([{ name: FEATURE, baseBranch: "main", baseCommit: main, state: "open", tasks: [] }]);
    expect(tmb(["feature", "list"], project)).toContain(`${FEATURE}  open    from main at ${main}`);

    const again = call(project, "feature_start", { name: FEATURE });
    expect(again.isError).toBe(true);
    expect(again.text).toContain(`the feature branch ${FEATURE} is still open; start its next task on it`);
    const bad = call(project, "feature_start", { name: "bad..name" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("is not a feature branch name");
    expect(run(["feature"], project).status).toBe(2);
    expect(run(["feature", "start", FEATURE], project).status).toBe(2);
  });

  test("the planner starts and lists feature branches through the tool server; a worker may not start one", async () => {
    const project = setUpProject("true");
    const client = await connect(project);
    try {
      const started = await callJson(client, "feature_start", { name: FEATURE });
      expect(started).toMatchObject({ name: FEATURE, baseBranch: "main", baseCommit: git(project, "rev-parse", "main"), state: "open" });
      expect(git(project, "rev-parse", FEATURE)).toBe(started.baseCommit);
      expect(await callJson(client, "feature_list", {})).toEqual([started]);
      const refused = (await client.callTool({ name: "feature_start", arguments: { name: "feat/mine", role: "worker" } })) as ToolResult;
      expect(refused.isError).toBe(true);
      expect(refused.content[0]!.text).toContain("the worker may not start a feature branch (feature.start)");
    } finally {
      await client.close();
    }
    withStore(project, (store) => expect(store.findFeature(FEATURE)!.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" }));
  });
});

describe("task commands", () => {
  test("the Human lists and briefs the tasks the planner starts and the worker closes", () => {
    const project = setUpProject(`test -f ${WORK_FILE}`);
    const issue = tool(project, "issue_create", { title: "Build the thing" });
    tool(project, "feature_start", { name: FEATURE });

    const started = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Add the work file", files: ["src/a"], criteria: ["SC1: the file exists"], checks: ["true"] });
    expect(started.branch).toMatch(/^tmb\/[0-9a-z]{8}$/);
    expect(started.worktree).toBe(path.join(project, ".tmb", "worktrees", started.branch.slice(4)));
    expect(git(started.worktree, "rev-parse", "HEAD")).toBe(git(project, "rev-parse", FEATURE));

    const inProgress = tmb(["task", "list"], project);
    expect(inProgress).toContain(`Add the work file  ${started.branch}`);
    expect(inProgress).not.toContain(started.id);
    expect(tmbJson<any[]>(["task", "list"], project).map((task) => task.id)).toEqual([started.id]);
    const brief = tmb(["task", "brief", started.id], project);
    expect(brief).toContain(`Worktree: ${started.worktree}`);
    expect(brief).toContain(`Feature branch: ${FEATURE}`);
    expect(brief).toContain("Kind: code");
    expect(brief).toContain(`- test -f ${WORK_FILE}`);
    expect(brief).toContain("Issue: Build the thing");
    expect(brief).not.toContain(started.id);
    expect(brief).not.toContain(issue.id);
    expect(tmbJson(["task", "brief", started.id], project)).toMatchObject({
      id: started.id,
      issueId: issue.id,
      startLine: `task_id=${started.id}`,
      checks: [`test -f ${WORK_FILE}`, "true"],
    });

    // A second task on a file the first holds starts too; the planner is told which open task shares it.
    const sharing = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Other", files: ["src"], criteria: ["SC1"] });
    expect(JSON.stringify(sharing)).toContain(started.id);

    // The work is committed without the file the check looks for, so the close is refused.
    writeFileSync(path.join(started.worktree, "other.txt"), "x\n");
    git(started.worktree, "add", ".");
    git(started.worktree, "commit", "-q", "-m", "not yet");
    const refused = call(project, "task_close", { ...closing(started), role: "worker" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`\`test -f ${WORK_FILE}\` exited 1`);
    expect(refused.text).toContain("stays in progress");

    const head = commitWork(started.worktree);
    const closed = tool(project, "task_close", { ...closing(started), role: "worker" });
    expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
    expect(git(project, "rev-parse", FEATURE)).toBe(head);
    expect(tmbJson<any[]>(["task", "list"], project).map((task) => task.title)).toEqual(["Other"]);
    expect(tmbJson(["task", "brief", started.id], project)).toMatchObject({ state: "done", commitSha: head });
    expect(tmbJson<any[]>(["task", "list", "--state", "done"], project)).toMatchObject([{ id: started.id, state: "done", commitSha: head }]);
    const all = tmb(["task", "list", "--state", "all"], project);
    expect(all).toContain(`Add the work file  done  ${started.branch}`);
    expect(all).toContain(`done at: ${head}`);
    expect(all).not.toContain(started.id);
    const badState = run(["task", "list", "--state", "closed"], project);
    expect(badState.status).toBe(1);
    expect(badState.stderr).toContain("state");
    withStore(project, (store) => {
      const checkRuns = store.listCheckRuns(started.id);
      expect(checkRuns.map((checkRun) => checkRun.result)).toEqual(["failed", "passed"]);
      for (const checkRun of checkRuns) expect(checkRun.endedAt).toBeString();
    });
  });

  test("the planner drops a task with its reason and starts the one that replaces it; the Human reads both", () => {
    const project = setUpProject("true");
    const issue = tool(project, "issue_create", { title: "Build the thing" });
    tool(project, "feature_start", { name: FEATURE });
    const old = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "First try", files: ["src"], criteria: ["SC1"] });

    expect(call(project, "task_abandon", { id: old.id }).isError).toBe(true);
    tool(project, "task_abandon", { id: old.id, reason: "the approach is wrong" });
    expect(existsSync(old.worktree)).toBe(false);
    expect(tmb(["task", "list"], project)).toContain("No in-progress tasks.");
    expect(tmb(["task", "list", "--state", "abandoned"], project)).toContain("abandoned: the approach is wrong");

    const next = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Second try", files: ["src"], criteria: ["SC1"], replaces: old.id });
    expect(next.brief.replaces).toBe(old.id);
    const original = tmb(["task", "brief", old.id], project);
    expect(original).toContain("Replaced by: Second try");
    expect(original).not.toContain(next.id);
    const replacement = tmb(["task", "brief", next.id], project);
    expect(replacement).toContain("Replaces task: First try");
    expect(replacement).not.toContain(old.id);
    expect(tmbJson(["task", "brief", old.id], project)).toMatchObject({ id: old.id, replacedBy: [next.id] });
    expect(tmbJson(["task", "brief", next.id], project)).toMatchObject({ id: next.id, replaces: old.id });
    withStore(project, (store) => expect(store.history(old.id).at(-1)!.actor).toEqual({ kind: "agent", role: "planner", host: "test" }));
  });

  test("refuses bad task input with what is allowed", () => {
    const project = setUpProject("true");
    expect(run(["task"], project).status).toBe(2);
    expect(run(["task", "start"], project).status).toBe(2);
    const issue = tool(project, "issue_create", { title: "x" });
    const noFeature = call(project, "task_start", { issue_id: issue.id, kind: "code", intent: "x", files: ["src"], criteria: ["SC1"] });
    expect(noFeature.text).toContain("no feature branch is open");
    tool(project, "feature_start", { name: FEATURE });
    expect(call(project, "task_start", { issue_id: issue.id, intent: "x", files: ["src"], criteria: ["SC1"] }).text).toContain("kind");
    expect(call(project, "task_start", { issue_id: issue.id, kind: "code", intent: "x", files: [], criteria: ["SC1"] }).text).toContain("files");
  });
});

describe("task tools", () => {
  test("the planner starts a task and the worker reads its brief and closes it, through the tool server", async () => {
    const project = setUpProject(`test -f ${WORK_FILE}`);
    const issue = tool(project, "issue_create", { title: "Build the thing" });
    const client = await connect(project);
    try {
      await callJson(client, "feature_start", { name: FEATURE });
      const started = await callJson(client, "task_start", { issue_id: issue.id, kind: "code", intent: "Add the work file", files: ["src/a"], criteria: ["SC1"] });
      expect(started.brief.startLine).toBe(`task_id=${started.id}`);
      expect((await callJson<any[]>(client, "task_list", {})).map((task) => task.id)).toEqual([started.id]);
      const brief = await callJson(client, "task_brief", { id: started.id, role: "worker" });
      expect(brief).toMatchObject({ worktree: started.worktree, branch: started.branch, checks: [`test -f ${WORK_FILE}`] });

      const early = (await client.callTool({ name: "task_close", arguments: { ...closing(started), role: "worker" } })) as ToolResult;
      expect(early.isError).toBe(true);
      expect(early.content[0]!.text).toContain("no commit past the base commit");

      const head = commitWork(started.worktree);
      const closed = await callJson(client, "task_close", { ...closing(started), role: "worker" });
      expect(closed.brief).toMatchObject({ state: "done", commitSha: head });
      expect(closed.checks[0]).toMatchObject({ command: `test -f ${WORK_FILE}`, status: "passed", exitCode: 0 });
      expect(await callJson<any[]>(client, "task_list", {})).toEqual([]);
    } finally {
      await client.close();
    }
    withStore(project, (store) => expect(store.getTask(store.listTasks("done")[0]!.id)!.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" }));
  });
});

describe("the worker gate through the hook process", () => {
  /** The command setup wired for a hook, run through a shell the way the host runs it. */
  function runHook(project: string, hook: "PreToolUse" | "SubagentStop", input: Record<string, unknown>): string {
    const settings = JSON.parse(readFileSync(path.join(project, ".claude", "settings.local.json"), "utf8"));
    const command: string = settings.hooks[hook][0].hooks[0].command;
    const result = spawnSync(command, { shell: true, cwd: project, env, input: JSON.stringify({ cwd: project, ...input }), encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(0);
    return result.stdout.trim();
  }

  /** The name setup wrote into the worker's agent file: the host starts the agent, and names it to the hooks, by it. */
  function workerAgentName(project: string): string {
    const text = readFileSync(path.join(project, ".claude", "agents", "worker.md"), "utf8");
    const line = /^name: (.*)$/m.exec(text);
    if (!line) throw new Error("setup wrote no name into the worker's agent file");
    return JSON.parse(line[1]!) as string;
  }

  function startWorker(project: string, prompt: string): string {
    const subagentType = workerAgentName(project);
    return runHook(project, "PreToolUse", { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: subagentType, prompt } });
  }

  function openWorkerRuns(project: string): Run[] {
    return withStore(project, (store) => store.openRuns("worker"));
  }

  test("denies a worker start with no open task, allows one naming its task and records the run from start to stop", () => {
    const project = setUpProject("true");
    const issue = tool(project, "issue_create", { title: "Build the thing" });
    tool(project, "feature_start", { name: FEATURE });
    const started = tool(project, "task_start", { issue_id: issue.id, kind: "code", intent: "Do it", files: ["src"], criteria: ["SC1"] });

    const denied = JSON.parse(startWorker(project, "Do the work, no task named."));
    expect(denied.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny" });
    expect(denied.hookSpecificOutput.permissionDecisionReason).toContain("task_id=<id>");
    expect(openWorkerRuns(project)).toEqual([]);

    expect(startWorker(project, `Carry out the task.\n${started.brief.startLine}`)).toBe("");
    const [run] = openWorkerRuns(project);
    expect(run).toMatchObject({ taskId: started.id, role: "worker", endedAt: null, createdBy: { kind: "agent", role: "worker", host: "claude-code" } });

    expect(runHook(project, "SubagentStop", { hook_event_name: "SubagentStop", agent_id: "a1", agent_type: workerAgentName(project) })).toBe("");
    expect(openWorkerRuns(project)).toEqual([]);
    withStore(project, (store) => {
      const [start, end] = store.history(run!.id);
      expect(start).toMatchObject({ type: "created", data: { task_id: started.id, ended_at: null } });
      expect(end).toMatchObject({ type: "updated", data: { ended_at: expect.any(String) } });
    });
  });
});
