// A host's main session as a task's worker or a branch's reviewer (trustmybot/tmb#802): the first prompt that
// claims the run, what the session is told and may do, and the end of the run with the session's own usage.
import { expectEveryRequestAsCost, expectRequestsAsCost, workIn } from "../../../lib/model-requests.ts";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decide, decideClaimed, handleEvent, MAIN_AGENT, OPEN_WORK_HEADING, writeSetting } from "../../../../src/engine/index.ts";
import { OUTSIDE_CHANGES_HEADING } from "../../../../src/engine/session/index.ts";
import { type Actor, type ModelUsage, type Store, usageOf } from "../../../../src/engine/record/index.ts";
import { featureStart, issueCreate, OPERATIONS, roleCreate, roleDelete, taskClose, taskStart } from "../../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { registerSkillFile } from "../../../../src/engine/team/index.ts";
import { git } from "../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { readSessionId } from "../../../lib/session-meta.ts";
import { allDone, reviewTicks } from "../../../lib/checklist.ts";
import { useGateCalls } from "../../../lib/gate-calls.ts";

setDefaultTimeout(30_000);

const gateCalls = useGateCalls();

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const HOST = "host-b";
const SESSION = "session-1";
const FEATURE = "feat/goal";
const usage = (inputTokens: number): ModelUsage[] => [{ model: "model-x", inputTokens, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }];

let scratch: string;
let project: string;
let store: Store;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-main-session-")));
  project = path.join(scratch, "project");
  mkdirSync(project);
  gitRepo(project, { ".gitignore": ".tmb/\n", "README.md": "hello\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
});

afterEach(() => {
  expectEveryRequestAsCost(store);
  store.close();
  rmSync(scratch, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

function startTask(): { id: string; worktree: string } {
  const issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
  if (store.findFeature(FEATURE) === null) featureStart(store, HUMAN, { name: FEATURE }, context());
  return taskStart(store, PLANNER, { issue_id: issueId, feature: FEATURE, kind: "code", intent: "Add a", files: ["src"], criteria: ["SC1"] }, context());
}

function commitWork(worktree: string): void {
  mkdirSync(path.join(worktree, "src"), { recursive: true });
  writeFileSync(path.join(worktree, "src", "a.ts"), "export const a = 1;\n");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "add a");
}

/** A feature branch that waits for a review; returns its tip. */
async function branchToReview(): Promise<string> {
  const task = startTask();
  commitWork(task.worktree);
  await taskClose(store, WORKER, allDone(store, task.id), context());
  return git(project, "rev-parse", FEATURE);
}

const start = (folder: string, hostSessionId = SESSION) =>
  handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId, folder }).context;
const prompt = (text: string, folder: string, extra: { requestedModel?: string; cost?: ModelUsage[] } = {}) =>
  handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: SESSION, folder, prompt: text, ...extra }).context;
const stop = (cost: ModelUsage[] | null) =>
  handleEvent({ type: "main-agent-stop", projectDir: project, host: HOST, hostSessionId: SESSION, read: () => ({ cost, effort: "high", toolCalls: 2, tools: { Bash: { calls: 2, resultChars: 4 } } }) });
const end = (cost: ModelUsage[] | null) => handleEvent({ type: "session-end", projectDir: project, host: HOST, hostSessionId: SESSION, cost });
const session = () => store.sessionOf(HOST, SESSION)!;
const runsOf = (task: string) => store.listTaskRuns(task);

/** Calls a tool as the session's main agent, naming no role. */
async function call(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const tools = new ToolSession(project, HOST, false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, readSessionId);
  try {
    const result = await tools.call(name, args, { sessionId: SESSION });
    return { isError: result.isError === true, text: (result.content[0] as { text: string }).text };
  } finally {
    tools.close();
  }
}

describe("a main session's claim of a task", () => {
  test("opens a worker run of its host and session, answers with the worker's prompt, and lets it close the task with no role given", async () => {
    const task = startTask();
    start(task.worktree);
    const told = prompt(`task_id=${task.id}\nRead your brief.`, task.worktree, { requestedModel: "model-x" });
    expect(told).toStartWith(`task_id=${task.id}\n`);
    expect(told).toContain("# You are a worker");
    expect(runsOf(task.id)).toHaveLength(1);
    expect(runsOf(task.id)[0]).toMatchObject({ role: "worker", host: HOST, sessionId: session().id, requestedModel: "model-x", endedAt: null });
    expect(session().role).toBe("worker");

    commitWork(task.worktree);
    expect(await call("task_close", allDone(store, task.id))).toMatchObject({ isError: false });
    expect(store.getTask(task.id)!.state).toBe("done");
    stop(usage(10));
    expect(runsOf(task.id)[0]).toMatchObject({ outcome: "finished", model: "model-x", cost: usage(10), effort: "high" });
  });

  test("names the session tmb's own start was made from as the parent, also when no session start was seen, and none that the record does not hold", () => {
    const planner = store.openSession({ host: "host-a", hostSessionId: "planner", role: "planner" });
    const claim = (type: "session-start" | "planner-turn", hostSessionId: string, parent: string) => {
      const task = startTask();
      const line = `task_id=${task.id}`;
      const event = { projectDir: project, host: HOST, hostSessionId, folder: task.worktree, prompt: line, start: { line, id: `start-of-${hostSessionId}`, parent } };
      if (type === "session-start") handleEvent({ type, unattended: false, ...event });
      else handleEvent({ type, ...event });
      expect(runsOf(task.id)).toHaveLength(1);
      return store.sessionOf(HOST, hostSessionId)!;
    };
    expect(claim("session-start", "started", planner)).toMatchObject({ role: "worker", parentId: planner });
    expect(claim("planner-turn", "prompted", planner)).toMatchObject({ role: "worker", parentId: planner });
    expect(claim("session-start", "unknown-parent", "01MA0000000000000000000000").parentId).toBeNull();
  });

  test("opens no run from the main folder, for another task's worktree, or when the line is not the first of the first prompt", () => {
    const [task, other] = [startTask(), startTask()];
    prompt(`task_id=${task.id}`, project);
    expect(runsOf(task.id)).toEqual([]);
    expect(session().role).toBe("planner");
    const asked = (hostSessionId: string, folder: string, ...prompts: string[]) => {
      for (const text of prompts) handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId, folder, prompt: text });
    };
    asked("other-worktree", other.worktree, `task_id=${task.id}`);
    asked("second-line", task.worktree, `Please work.\ntask_id=${task.id}`);
    asked("second-prompt", task.worktree, "Hello.", `task_id=${task.id}`);
    expect(runsOf(task.id)).toEqual([]);
  });

  test("opens no run once a model answered in the session, though none of its prompts was judged", () => {
    const task = startTask();
    store.openSession({ host: HOST, hostSessionId: "answered", role: "planner" });
    store.sessions.recordUsage(HOST, "answered", [{ model: "m", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: "answered", folder: task.worktree, prompt: `task_id=${task.id}` });
    expect(runsOf(task.id)).toEqual([]);
  });

  test("raised twice opens one run, and another session's claim ends the earlier run as stopped", () => {
    const task = startTask();
    prompt(`task_id=${task.id}`, task.worktree);
    prompt(`task_id=${task.id}`, task.worktree);
    expect(runsOf(task.id)).toHaveLength(1);
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: "session-2", folder: task.worktree, prompt: `task_id=${task.id}` });
    expect(runsOf(task.id).map((run) => run.outcome).sort()).toEqual([null, "stopped"].sort());
  });

  test("keeps the Human's prompt out of the record", () => {
    const task = startTask();
    prompt(`task_id=${task.id}\nThe secret plan.`, task.worktree);
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: "session-2", folder: project, prompt: "Another secret." });
    expect(JSON.stringify(gateCalls())).not.toContain("secret");
  });

  test("is refused the close of another task from its worktree", () => {
    const [task, other] = [startTask(), startTask()];
    prompt(`task_id=${task.id}`, task.worktree);
    const close = (id: string) => decide({ type: "worker-in-folder", projectDir: project, host: HOST, hostSessionId: SESSION, role: MAIN_AGENT, action: task.worktree, task: id, closing: true });
    expect(close(other.id)).toMatchObject({ decision: "deny", worktreeOwner: task.id });
    expect(close(task.id)).toMatchObject({ decision: "allow" });
  });
});

describe("a main session's claim of a review", () => {
  const verdict = (tip: string) => call("feature_review", { feature: FEATURE, commit: tip, verdict: "fail", blocking: ["src/a.ts:1 a is wrong"], checklist: reviewTicks(store, project, FEATURE, tip) });

  test("lets it record a verdict, and its run ends finished with the session", async () => {
    const tip = await branchToReview();
    start(project);
    expect(prompt(`feature=${FEATURE}`, project)).toContain("# You are the reviewer");
    expect(session().role).toBe("reviewer");
    expect(await verdict(tip)).toMatchObject({ isError: false });
    const [review] = store.listFeatureReviews(store.findFeature(FEATURE)!.id);
    stop(usage(10));
    expect(store.getRun(review!.runId!)).toMatchObject({ role: "reviewer", host: HOST, sessionId: session().id, featureId: store.findFeature(FEATURE)!.id, outcome: "finished", cost: usage(10) });
  });

  test("is what a verdict needs: a session that made none is refused", async () => {
    const tip = await branchToReview();
    start(project);
    prompt("Review the branch.", project);
    expect(await call("feature_review", { feature: FEATURE, commit: tip, verdict: "fail", blocking: ["x"], checklist: reviewTicks(store, project, FEATURE, tip), role: "reviewer" })).toMatchObject({ isError: true, text: expect.stringContaining("no reviewer run is open") });
  });

  test("opens no run for a branch with no work to review", () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    prompt(`feature=${FEATURE}`, project);
    expect(store.openRuns("reviewer")).toEqual([]);
  });

  test("on a host set up as the reviewer names the branch on the run its start opened, and opens no second one", async () => {
    await branchToReview();
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" });
    start(project);
    const [opened] = store.openRuns("reviewer");
    prompt(`feature=${FEATURE}`, project);
    expect(store.getRun(opened!.id)!.runner).toBe("reviewer");
    expect(store.openRuns("reviewer").map((run) => [run.id, run.featureId])).toEqual([[opened!.id, store.findFeature(FEATURE)!.id]]);
    end(usage(10));
    expect(store.getRun(opened!.id)).toMatchObject({ outcome: "stopped", cost: usage(10) });
  });
});

describe("a main session's claim of a created role", () => {
  const LINE = "agent=designer";
  const create = () => roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
  const runs = () => store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs;

  test("opens a run of that role in the main folder, answers with its prompt, and ends it finished with the session's usage", async () => {
    create();
    start(project);
    const told = prompt(`${LINE}\nDraw the login.`, project);
    expect(told).toStartWith(`${LINE}\n`);
    expect(told).toContain("You draw screens.");
    expect(session().role).toBe("designer");
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ host: HOST, sessionId: session().id, runner: "designer", taskId: null, endedAt: null });
    expect(await call("team_role_create", { name: "x", purpose: "x", prompt: "x", permissions: [] })).toMatchObject({ isError: true, text: expect.stringContaining("designer") });
    stop(usage(10));
    end(usage(30));
    expect(runs()).toHaveLength(1);
    expect(runs()[0]).toMatchObject({ outcome: "finished", cost: usage(30), effort: "high", usageSource: "transcript" });
    expect(session()).toMatchObject({ cost: null, endedAt: expect.any(String) });
  });

  test("names the open task of its task_id= line, and none for a task that is not open", () => {
    create();
    const task = startTask();
    prompt(`${LINE}\nDraw it.\ntask_id=${task.id}`, project);
    expect(runs()[0]).toMatchObject({ taskId: task.id });
    store.updateTask(PLANNER, task.id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "x" } });
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: "session-2", folder: project, prompt: `${LINE}\ntask_id=${task.id}` });
    expect(runs().map((run) => run.taskId).sort()).toEqual([null, task.id].sort());
  });

  test("takes none of the planner's effects at a later start or prompt", () => {
    create();
    const issue = store.createIssue(PLANNER, { title: "Planned" });
    start(project, "planner-session");
    start(project);
    prompt(LINE, project);
    store.updateIssue(HUMAN, issue, { state: "closed" });
    expect(start(project)).toContain("You draw screens.");
    expect(prompt("Go on.", project)).toBe("");
    expect(store.previousSession("planner", null)!.hostSessionId).toBe("planner-session");
    expect(start(project, "next-planner")).toContain(OUTSIDE_CHANGES_HEADING);
  });

  test("opens no run for a role never created, one deleted, or a shipped one, nor while the project is frozen", () => {
    create();
    const asked = (hostSessionId: string, line: string) => handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId, folder: project, prompt: line });
    for (const name of ["ghost", "worker", "designer_2"]) asked(`s-${name}`, `agent=${name}`);
    const freeze = store.recordFreeze(HUMAN, { reason: "audit" });
    asked("s-frozen", LINE);
    store.liftFreeze(HUMAN, freeze, new Date().toISOString());
    roleDelete(store, PLANNER, { name: "designer" });
    asked("s-deleted", LINE);
    expect(store.unendedRuns()).toEqual([]);
    expect(store.sessionOf(HOST, "s-frozen")!.role).toBe("planner");
  });

  test("on a host set up as the reviewer leaves no reviewer's run open", () => {
    create();
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" });
    start(project);
    expect(store.openRuns("reviewer")).toHaveLength(1);
    prompt(LINE, project);
    expect(store.openRuns("reviewer")).toEqual([]);
    expect(runs()).toHaveLength(1);
  });
});

describe("the end of a claimed session", () => {
  test("puts its usage on the run and none on the session, and leaves the task in progress", () => {
    const task = startTask();
    start(task.worktree);
    prompt(`task_id=${task.id}`, task.worktree);
    stop(usage(10));
    stop(usage(10));
    end(usage(30));
    end(usage(30));
    expect(runsOf(task.id)).toHaveLength(1);
    expect(runsOf(task.id)[0]).toMatchObject({ outcome: "stopped", endedAt: expect.any(String), cost: usage(30), effort: "high", toolCalls: 2, usageSource: "transcript" });
    expect(session()).toMatchObject({ cost: null, endedAt: expect.any(String) });
    expect(store.getTask(task.id)!.state).toBe("in_progress");
    expect(store.sessionsEndedWithoutCost("2000-01-01T00:00:00Z")).toEqual({ recent: 0, older: 0 });
  });

  test("of a turn is undone by the session's next prompt, which reopens the same run", () => {
    const task = startTask();
    prompt(`task_id=${task.id}`, task.worktree);
    stop(usage(10));
    expect(prompt("Go on.", task.worktree, { cost: usage(10) })).toBe("");
    expect(runsOf(task.id)).toHaveLength(1);
    expect(runsOf(task.id)[0]!.endedAt).toBeNull();
    expect(session().cost).toBeNull();
  });

  test("a stop of a session that claimed nothing reads no transcript and ends no run", () => {
    const task = startTask();
    decide({ type: "before-agent-start", projectDir: project, host: HOST, hostSessionId: SESSION, role: "worker", action: `task_id=${task.id}` });
    handleEvent({ type: "main-agent-stop", projectDir: project, host: HOST, hostSessionId: SESSION, read: () => { throw new Error("read"); } });
    expect(runsOf(task.id)[0]!.endedAt).toBeNull();
  });
});

describe("the folder a session was launched in", () => {
  const launched = (folder: string | undefined, extra: { projectDir?: string; folderIsFallback?: boolean; prompt?: string; start?: { line: string; id: string } } = {}) => {
    const hostSessionId = `launched-${store.unendedSessions().length}`;
    const told = handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId, folder, ...extra }).context;
    expect(told).not.toContain("could not");
    return store.sessionOf(HOST, hostSessionId)!.launchFolder;
  };
  const folderAt = (...parts: string[]) => {
    const folder = path.join(scratch, ...parts);
    mkdirSync(folder, { recursive: true });
    return folder;
  };

  test("is `.` at the root, and a path relative to it inside the project", () => {
    expect(launched(project)).toBe(".");
    expect(launched(`${project}${path.sep}`)).toBe(".");
    expect(launched(folderAt("project", "shop"))).toBe("shop");
    expect(launched(folderAt("project", "shop", "src", "api"))).toBe("shop/src/api");
    // A name that only begins with two dots is no way out of the project.
    expect(launched(folderAt("project", "..shop"))).toBe("..shop");
  });

  test("is judged on real paths, for the project and for the folder", () => {
    const shop = folderAt("project", "shop");
    const link = path.join(scratch, "link");
    symlinkSync(project, link);
    expect(launched(link)).toBe(".");
    expect(launched(path.join(link, "shop"))).toBe("shop");
    expect(launched(shop, { projectDir: link })).toBe("shop");
    symlinkSync(folderAt("elsewhere"), path.join(project, "out"));
    expect(launched(path.join(project, "out"))).toBeNull();
  });

  test("is null outside the project, when it does not resolve or is not absolute, and when the host named none", () => {
    folderAt("project", "shop");
    expect(launched(scratch)).toBeNull();
    expect(launched(folderAt("project-two"))).toBeNull();
    expect(launched(`${project}/shop/../../project-two`)).toBeNull();
    expect(launched(path.join(project, "gone"))).toBeNull();
    expect(launched("shop")).toBeNull();
    expect(launched(".")).toBeNull();
    expect(launched("")).toBeNull();
    expect(launched(undefined)).toBeNull();
    expect(launched(project, { folderIsFallback: true })).toBeNull();
  });

  test("is kept by a session whose first prompt came with its start, whatever it opens with, and by one tmb started for a role", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const shop = folderAt("project", "shop");
    expect(launched(shop, { prompt: "Hello." })).toBe("shop");
    expect(launched(shop, { prompt: "agent=designer" })).toBe("shop");
    expect(launched(shop, { start: { line: "agent=designer", id: "start-1" } })).toBe("shop");
    expect(store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs).toHaveLength(2);
  });

  test("is a task's worktree for its worker's session", () => {
    const task = startTask();
    expect(launched(task.worktree)).toBe(path.relative(project, realpathSync(task.worktree)).split(path.sep).join("/"));
  });

  test("is kept through a compaction and a resume in another folder", () => {
    start(folderAt("project", "shop"));
    start(project);
    end(null);
    start(project);
    expect(session()).toMatchObject({ launchFolder: "shop", endedAt: null });
  });

  test("is null, and stays so, when a prompt or a tool call opened the row", async () => {
    prompt("Hello.", project);
    expect(session().launchFolder).toBeNull();
    start(project);
    expect(session().launchFolder).toBeNull();
    decide({ type: "worker-in-folder", projectDir: project, host: HOST, hostSessionId: "by-gate", role: "worker", action: project, task: "01ARZ3NDEKTSV4RRFFQ69G5FAV" });
    expect(store.sessionOf(HOST, "by-gate")!.launchFolder).toBeNull();
  });
});

describe("a session started in a task's worktree", () => {
  test("is told only how to start as its worker, and leaves outside changes and the planner's session to the planner", () => {
    const issue = store.createIssue(PLANNER, { title: "Planned" });
    start(project, "planner-session");
    store.updateIssue(HUMAN, issue, { state: "closed" });
    const task = startTask();

    const told = start(task.worktree);
    expect(told).toContain(`task_id=${task.id}`);
    expect(told).not.toContain(OPEN_WORK_HEADING);
    expect(told).not.toContain("You are bro");
    expect(handleEvent({ type: "session-role", projectDir: project, host: HOST, hostSessionId: SESSION, folder: task.worktree }).context).toBe("");
    expect(prompt("Hello.", task.worktree)).toBe("");
    expect(store.previousSession("planner", null)!.hostSessionId).toBe("planner-session");

    const planner = start(project, "next-planner");
    expect(planner).toContain(OUTSIDE_CHANGES_HEADING);
    expect(planner).toContain("Planned");
  });

  test("gets its role's prompt again when it resumes after its claim", () => {
    const task = startTask();
    start(task.worktree);
    prompt(`task_id=${task.id}`, task.worktree);
    expect(start(task.worktree)).toContain("# You are a worker");
  });
});

describe("a session started in a review worktree", () => {
  const reviewFolder = async () => ((await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as { worktree: string }).worktree;

  test("is told only how to start as the reviewer, leaves the planner's effects alone, and may claim the review", async () => {
    await branchToReview();
    const issue = store.createIssue(PLANNER, { title: "Planned" });
    start(project, "planner-session");
    store.updateIssue(HUMAN, issue, { state: "closed" });
    const folder = await reviewFolder();

    const told = start(path.join(folder, "src"));
    expect(told).toContain(`feature=${FEATURE}`);
    expect(told).not.toContain(OPEN_WORK_HEADING);
    expect(told).not.toContain("You are bro");
    expect(handleEvent({ type: "session-role", projectDir: project, host: HOST, hostSessionId: SESSION, folder }).context).toBe("");
    expect(store.previousSession("planner", null)!.hostSessionId).toBe("planner-session");
    expect(prompt(`feature=${FEATURE}`, folder)).toContain("# You are the reviewer");
    expect(store.openRuns("reviewer")).toHaveLength(1);

    expect(start(project, "next-planner")).toContain(OUTSIDE_CHANGES_HEADING);
  });

  test("is the planner's again once the feature branch takes no review", async () => {
    await branchToReview();
    const folder = await reviewFolder();
    store.updateFeature(PLANNER, store.findFeature(FEATURE)!.id, { state: "closed" });
    expect(start(folder)).toContain("You are bro");
  });

  test("on a host set up as the reviewer ends only the run its own feature_brief opened", async () => {
    await branchToReview();
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" });
    start(project, "other-reviewer");
    const [other] = store.openRuns("reviewer");
    start(await reviewFolder());
    end(usage(10));
    expect(store.getRun(other!.id)!.endedAt).toBeNull();
    store.endRun(PLANNER, other!.id, { outcome: "stopped" });

    start(project, "third");
    store.endRun(PLANNER, store.openRuns("reviewer")[0]!.id, { outcome: "stopped" });
    start(await reviewFolder());
    await call("feature_brief", { feature: FEATURE });
    expect(store.openRuns("reviewer")).toHaveLength(1);
    end(usage(20));
    expect(store.openRuns("reviewer")).toEqual([]);
  });
});

describe("the role a session started as a role writes in", () => {
  const started = (line: string, folder: string, hostSessionId: string) => {
    const session = { projectDir: project, host: HOST, hostSessionId, folder, start: { line, id: `start-${hostSessionId}` } };
    handleEvent({ type: "session-start", unattended: true, ...session });
    handleEvent({ type: "planner-turn", prompt: "Go.", ...session });
    return store.sessionOf(HOST, hostSessionId)!;
  };
  const writers = (row: { id: string; role: string }, run: { createdBy: Actor; role: string; sessionId: string | null }) => ({
    session: { role: row.role },
    run: { role: run.role, createdBy: run.createdBy.kind === "agent" ? run.createdBy.role : null, ownSession: run.sessionId === row.id },
  });
  const written = (role: string) => ({ session: { role }, run: { role, createdBy: role, ownSession: true } });

  test("is the worker's on its session row and its run, in a task's worktree", () => {
    const task = startTask();
    const row = started(`task_id=${task.id}`, task.worktree, "as-worker");
    expect(writers(row, runsOf(task.id)[0]!)).toEqual(written("worker"));
  });

  test("is the reviewer's on its session row and its run", async () => {
    await branchToReview();
    const row = started(`feature=${FEATURE}`, project, "as-reviewer");
    const [run] = store.pageRuns({ role: "reviewer", limit: 10, offset: 0 }).runs;
    expect(writers(row, run!)).toEqual(written("reviewer"));
  });

  test("is a created role's on its session row and its run, and on the decision that opened it", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const row = started("agent=designer", project, "as-designer");
    const [run] = store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs;
    expect(writers(row, run!)).toEqual(written("designer"));
    expect(gateCalls().map((decision) => decision.createdBy)).toEqual([{ kind: "agent", role: "designer", host: HOST, session: row.id }]);
  });

  test("is a created role's on the run a typed start line opens, in a session whose row its host's role opened", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    start(project);
    prompt("agent=designer", project);
    const [run] = store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs;
    expect(run!.createdBy).toMatchObject({ role: "designer" });
    expect(session()).toMatchObject({ role: "designer" });
  });

  test("stays the planner's for a subagent that is not a tmb role", () => {
    decide({ type: "before-agent-start", projectDir: project, host: HOST, hostSessionId: SESSION, role: "Explore", action: "Look around." });
    expect(gateCalls().map((decision) => decision.createdBy)).toEqual([{ kind: "agent", role: "planner", host: HOST, session: session().id }]);
  });
});

describe("a session whose start names a model for itself alone", () => {
  const claimed = (named: { requestedModel?: string; effort?: string; local?: true }) => {
    const task = startTask();
    const own = { projectDir: project, host: HOST, hostSessionId: SESSION, folder: task.worktree, start: { line: `task_id=${task.id}`, id: "start-1", ...named } };
    handleEvent({ type: "session-start", unattended: true, prompt: "Go.", requestedModel: "model-of-host", ...own });
    handleEvent({ type: "session-usage", ...own, cost: usage(10) });
    return { run: runsOf(task.id)[0]!, provider: session().provider };
  };

  test("is asked for that model and effort, and is no local session", () => {
    expect(claimed({ requestedModel: "model-named", effort: "low" })).toMatchObject({ run: { requestedModel: "model-named", effort: "low", provider: null }, provider: null });
  });

  test("asks for no effort when the start's command names none", () => {
    expect(claimed({ requestedModel: "model-named" }).run).toMatchObject({ requestedModel: "model-named", effort: null });
  });

  test("keeps the model its host names when the start names an effort alone", () => {
    expect(claimed({ effort: "max" }).run).toMatchObject({ requestedModel: "model-of-host", effort: "max" });
  });

  test("is a local session when the start says so", () => {
    expect(claimed({ requestedModel: "qwen3:8b", local: true })).toMatchObject({ run: { requestedModel: "qwen3:8b", effort: null }, provider: "local" });
  });
});

describe("a main session its host says was started as a role, which claimed no run", () => {
  const close = (task: string, folder: string, fields: { runner?: string; role?: string; hostAgentId?: string } = {}) =>
    decideClaimed({ type: "worker-in-folder", projectDir: project, host: HOST, hostSessionId: SESSION, role: MAIN_AGENT, action: folder, task, closing: true, ...fields });

  test("is judged as the worker, and recorded as it", () => {
    const [task, other] = [startTask(), startTask()];
    expect(close(other.id, task.worktree, { runner: "worker" })).toMatchObject({ decision: "deny", worktreeOwner: task.id });
    expect(close(task.id, task.worktree, { runner: "worker" })).toMatchObject({ decision: "allow" });
    const decisions = gateCalls();
    expect(decisions).toHaveLength(2);
    for (const decision of decisions) {
      expect(JSON.parse(decision.event)).toMatchObject({ type: "worker-in-folder", role: "worker" });
      expect(decision.createdBy).toMatchObject({ role: "worker", host: HOST });
    }
  });

  test("is not judged when started as no agent, or as one that is no role of the project", () => {
    const [task, other] = [startTask(), startTask()];
    expect(close(other.id, task.worktree)).toEqual({ decision: "allow" });
    expect(close(other.id, task.worktree, { runner: "Explore" })).toEqual({ decision: "allow" });
    expect(gateCalls()).toEqual([]);
  });

  test("opens a subagent's run as paid by the key when the session was started so, and as its session otherwise", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws.", prompt: "You draw.", permissions: [] });
    const task = startTask();
    const billedIn = (options: { billing?: "api" }) => {
      const hostSessionId = `session-${options.billing ?? "plain"}`;
      const session = store.openSession({ host: HOST, hostSessionId, role: "worker", billing: options.billing ?? "subscription" });
      const actor: Actor = { kind: "agent", role: "worker", host: HOST, session };
      store.bindRunAgent(actor, store.appendRun(actor, { role: "worker", taskId: task.id, billing: "api" }), hostSessionId, `start-${hostSessionId}`, options);
      return ["reviewer", "designer", "worker"].map((role) => {
        decide({ type: "before-agent-start", projectDir: project, host: HOST, hostSessionId, role, action: `task_id=${task.id}` });
        return store.openRuns(role).at(-1)!.billing;
      });
    };
    expect(billedIn({ billing: "api" })).toEqual(["api", "api", "api"]);
    expect(billedIn({})).toEqual(["subscription", "subscription", "subscription"]);
  });

  test("leaves a subagent's event judged in the role its host names", () => {
    const [task, other] = [startTask(), startTask()];
    expect(decide({ type: "worker-in-folder", projectDir: project, host: HOST, hostSessionId: SESSION, role: "worker", hostAgentId: "agent-1", action: task.worktree, task: other.id, closing: true })).toMatchObject({ decision: "deny", worktreeOwner: task.id });
    expect(JSON.parse(gateCalls()[0]!.event)).toMatchObject({ role: "worker", hostAgentId: "agent-1" });
  });

  test("keeps the role of the run it claimed over the agent its host names", () => {
    roleCreate(store, PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] });
    const [task, other] = [startTask(), startTask()];
    prompt("agent=designer", project);
    expect(close(other.id, task.worktree, { runner: "worker" })).toMatchObject({ decision: "allow" });
    expect(JSON.parse(gateCalls().at(-1)!.event)).toMatchObject({ role: "designer" });
  });
});

describe("the end of a turn on a host with no session end event", () => {
  const turnEnd = (cost: ModelUsage[] | null, idle: boolean) => handleEvent({ type: "session-usage", projectDir: project, host: HOST, hostSessionId: SESSION, cost, idle });
  const inUse = () => handleEvent({ type: "session-in-use", projectDir: project, host: HOST, hostSessionId: SESSION });

  test("ends the session's row with its usage when nothing is left running, and not while something is", () => {
    start(project);
    workIn(store, HOST, SESSION);
    turnEnd(usage(10), false);
    expect(session()).toMatchObject({ endedAt: null, cost: usage(10) });
    turnEnd(usage(20), true);
    expect(session()).toMatchObject({ endedAt: expect.any(String), cost: usage(20) });
    expect(store.unendedSessions()).toEqual([]);
  });

  test("of a later turn moves the end and keeps the later usage, and a sign of use makes the row active again", () => {
    start(project);
    workIn(store, HOST, SESSION);
    turnEnd(usage(10), true);
    const first = session().endedAt!;
    inUse();
    expect(session()).toMatchObject({ endedAt: null, cost: usage(10), role: "planner" });
    const events = store.history(session().id).length;
    inUse();
    expect(store.history(session().id)).toHaveLength(events);
    turnEnd(usage(30), true);
    turnEnd(usage(40), true);
    expect(session().cost).toMatchObject(usage(40));
    expect(Date.parse(session().endedAt!)).toBeGreaterThanOrEqual(Date.parse(first));
  });

  test("opens no row for a session tmb never saw, and puts none of a claimed run's usage on the session", () => {
    turnEnd(usage(10), true);
    inUse();
    expect(store.sessionOf(HOST, SESSION)).toBeNull();
    const task = startTask();
    prompt(`task_id=${task.id}`, task.worktree);
    turnEnd(usage(10), true);
    expect(session()).toMatchObject({ endedAt: expect.any(String), cost: null });
  });
});

describe("a local planner session", () => {
  const localSession = { server: "http://127.0.0.1:11434", model: "gpt-oss:20b", effort: "medium" } as const;

  test("stores provider local from session-start, relabels usage to the server's model and leaves no price", () => {
    const usedAt = new Date().toISOString();
    const cost = [
      {
        model: "claude-opus-4-6",
        inputTokens: 150,
        outputTokens: 60,
        cacheReadTokens: 20,
        cacheWriteTokens: 0,
        firstUsedAt: usedAt,
        lastUsedAt: usedAt,
        parts: [{ firstUsedAt: usedAt, inputTokens: 150, outputTokens: 60, cacheReadTokens: 20, cacheWriteTokens: 0, tier: "standard", region: null, promptOver: null, promptUpTo: null }],
      },
    ];
    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId: SESSION, folder: project, localSession });
    expect(session()).toMatchObject({ role: "planner", provider: "local" });
    workIn(store, HOST, SESSION);

    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: SESSION, folder: project, prompt: "hi", cost, provider: "anthropic", localSession });
    expect(session()).toMatchObject({ role: "planner", provider: "local", amountSource: null });
    expect(session().cost).toEqual([expect.objectContaining({ model: "gpt-oss:20b", inputTokens: 150, outputTokens: 60, cacheReadTokens: 20 })]);
    expect(session().amount).toEqual({ lines: [], missing: [{ model: "gpt-oss:20b", day: usedAt.slice(0, 10), why: "no_price" }] });

    const finalCost = [{ ...cost[0]!, inputTokens: 250, outputTokens: 90, parts: [{ ...cost[0]!.parts![0]!, inputTokens: 250, outputTokens: 90 }] }];
    handleEvent({ type: "session-end", projectDir: project, host: HOST, hostSessionId: SESSION, cost: finalCost, provider: "anthropic", localSession });
    expect(session()).toMatchObject({ role: "planner", provider: "local", amountSource: null, endedAt: expect.any(String) });
    expect(session().cost).toEqual([expect.objectContaining({ model: "gpt-oss:20b", inputTokens: 250, outputTokens: 90 })]);
    expect(session().amount).toEqual({ lines: [], missing: [{ model: "gpt-oss:20b", day: usedAt.slice(0, 10), why: "no_price" }] });
  });
});

describe("Planner guidance on a turn", () => {
  const current = (budget: number, updateNotice?: () => string) =>
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: SESSION, prompt: "Continue.", plannerGuidance: { hostNote: "Updated host instructions." }, budget, budgetUnit: "bytes", updateNotice }).context;
  const changeOutside = (title: string) => store.updateIssue(HUMAN, store.createIssue(PLANNER, { title }), { state: "closed" });

  test("an open Planner refreshes once when a review collision clears or returns", () => {
    const host = "review-collision";
    let collision = true;
    registerSkillFile(host, undefined, undefined, {
      file: (dir, name) => path.join(dir, name, "SKILL.md"),
      hasMark: () => false,
      reviewFallback: () => collision ? [] : undefined,
    });
    const session = { projectDir: project, host, hostSessionId: SESSION };
    const turn = () => handleEvent({ ...session, type: "planner-turn", prompt: "Continue.", plannerGuidance: {} }).context;
    expect(handleEvent({ ...session, type: "session-start", unattended: false }).context).toContain("Review skill conflict");
    expect(turn()).toBe("");
    collision = false;
    expect(turn()).toContain("tmb-review (references/doc-review.md)");
    expect(turn()).toBe("");
    collision = true;
    expect(turn()).toContain("Review skill conflict");
    expect(turn()).toBe("");
  });

  test("a session from before revision tracking keeps its pending news and receives guidance when it fits", () => {
    const id = store.openSession({ host: HOST, hostSessionId: SESSION, role: "planner" });
    const tmbVersion = session().tmbVersion;
    const notice = "A newer build is ready.";
    expect(current(2_000)).toBe("");
    changeOutside("Finish what you hold.");

    const small = current(2_000, () => notice);
    expect(small).toStartWith(notice);
    expect(small).toContain("Finish what you hold.");
    expect(small).not.toContain("supersedes earlier tmb Planner guidance");
    expect(store.sessions.plannerGuidance(id)).toBeNull();

    const roomy = current(10_000);
    expect(roomy).toContain("supersedes earlier tmb Planner guidance");
    expect(roomy).toContain("Updated host instructions.");
    expect(roomy).not.toContain("Finish what you hold.");
    expect(store.sessions.plannerGuidance(id)?.source).toBe("user-prompt-submit");
    expect(session().tmbVersion).toBe(tmbVersion);
    expect(current(10_000)).toBe("");
  });

  test("refreshed guidance precedes the update notice and pending news once", () => {
    start(project);
    const id = session().id;
    const startup = store.sessions.plannerGuidance(id);
    expect(startup?.source).toBe("session-start");
    const notice = "A newer build is ready.";
    const change = "Finish what you hold.";
    changeOutside(change);

    const turn = current(10_000, () => notice);
    expect(turn).toStartWith("Use the following tmb Planner guidance.");
    expect(turn).toContain(`Updated host instructions.\n\n${notice}\n\n`);
    expect(turn).toContain(change);
    expect(turn.indexOf(notice)).toBeLessThan(turn.indexOf(change));
    const refreshed = store.sessions.plannerGuidance(id);
    expect(refreshed?.digest).not.toBe(startup?.digest);
    expect(refreshed?.source).toBe("user-prompt-submit");

    expect(current(10_000)).toBe("");
    expect(store.sessions.plannerGuidance(id)).toEqual(refreshed);
  });

  test("a reviewer host never emits or records Planner guidance", () => {
    start(project);
    writeSetting(store, HUMAN, "host_roles", { [HOST]: "reviewer" });
    const before = store.sessions.plannerGuidance(session().id);
    expect(current(10_000)).toBe("");
    expect(store.sessions.plannerGuidance(session().id)).toEqual(before);
  });
});

describe("planner context after BoToB lifecycle enrollment", () => {
  const asked = (folder: string, extra: { hostSessionId?: string; prompt?: string; runner?: string; budget?: number; updateNotice?: () => string } = {}) =>
    handleEvent({ type: "planner-turn", projectDir: project, host: HOST, hostSessionId: SESSION, folder, prompt: "hi", ...extra }).context;

  test("keeps the update notice and never asks the model to join", () => {
    const notice = "A newer build is ready.";
    expect(asked(project, { updateNotice: () => notice, budget: 200 })).toBe(notice);
    const told = asked(project, { updateNotice: () => notice, budget: 2_000 });
    expect(told).toStartWith(notice);
    expect(told).not.toContain("btb join");
    expect(told.length).toBeLessThanOrEqual(2_000);
  });

  test("is not asked for in a session that claimed a run or started in a task's or a review's worktree, nor of a created role", async () => {
    const task = startTask();
    start(task.worktree);
    expect(asked(task.worktree)).not.toContain("btb");
    expect(asked(task.worktree, { prompt: `task_id=${task.id}` })).not.toContain("btb");
    expect(asked(task.worktree)).not.toContain("btb");
    await branchToReview();
    const { worktree } = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as { worktree: string };
    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: HOST, hostSessionId: "in-review", folder: worktree });
    expect(asked(worktree, { hostSessionId: "in-review" })).not.toContain("btb");
    roleCreate(store, PLANNER, { name: "tester", purpose: "Tests.", prompt: "You test.", permissions: [] });
    expect(asked(project, { hostSessionId: "tester", runner: "tester" })).not.toContain("btb");
  });
});

describe("a session with no tmb work", () => {
  const request = (id: string, minute: number) => ({
    id, model: "model-x", last: `2026-12-01T10:0${minute}:30.000Z`,
    request: { firstUsedAt: `2026-12-01T10:0${minute}:00.000Z`, tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  const reading = (...requests: ReturnType<typeof request>[]) => ({ cost: usageOf(requests), requests });
  const base = () => ({ projectDir: project, host: HOST, hostSessionId: SESSION, folder: project });
  const turn = (...requests: ReturnType<typeof request>[]) => handleEvent({ type: "planner-turn", ...base(), prompt: "go on", ...reading(...requests) });
  const held = () => store.modelRequests.requestsOf({ of: "session", id: session().id }).map(({ id }) => id);
  const [first, second, third] = [request("m1", 1), request("m2", 2), request("m3", 3)];
  /** What the record's rows and events say of its tokens. */
  const written = () => [session().cost, session().amount, held(), store.history(session().id).filter(({ data }) => data.cost != null || "usage_delta" in data || data.amount != null)];

  test("writes no token of it at a prompt, a turn's end or its end, and ends all the same", () => {
    start(project);
    turn(first);
    handleEvent({ type: "session-usage", ...base(), ...reading(first, second), idle: false });
    handleEvent({ type: "session-usage", ...base(), ...reading(first, second), idle: true });
    handleEvent({ type: "session-end", ...base(), ...reading(first, second, third) });
    expect(session().endedAt).not.toBeNull();
    expect(written()).toEqual([null, null, [], []]);
    expect(store["log"].db.query("SELECT count(*) AS n FROM model_requests").get()).toEqual({ n: 0 });
  });

  test("has every request of its transcript recorded at the first reading after it starts a task", () => {
    start(project);
    turn(first);
    turn(first, second);
    expect(written()).toEqual([null, null, [], []]);
    const issue = issueCreate(store, HUMAN, { title: "The goal" }).id;
    store.appendTask({ ...PLANNER, host: HOST, session: session().id }, { issueId: issue, title: "Work" });
    turn(first, second, third);
    expect(held()).toEqual(["m1", "m2", "m3"]);
    expect(session().cost).toEqual(usageOf([first, second, third]));
    expect(expectRequestsAsCost(store, { of: "session", id: session().id })).toEqual([]);
  });
});

test("a prompt, a turn's end, a session's end and a run's end record their tokens and write none of them, nor an amount, into an event", async () => {
  const task = startTask();
  start(task.worktree);
  prompt(`task_id=${task.id}`, task.worktree);
  stop(usage(100));
  const [run] = runsOf(task.id);
  expect(run).toMatchObject({ outcome: "stopped", usageSource: "transcript", cost: usage(100) });

  const planner = () => store.sessionOf(HOST, "planner")!;
  const base = { projectDir: project, host: HOST, hostSessionId: "planner", folder: project };
  start(project, "planner");
  workIn(store, HOST, "planner");
  handleEvent({ type: "planner-turn", ...base, prompt: "go on", cost: usage(10) });
  expect(planner().cost).toMatchObject(usage(10));
  handleEvent({ type: "session-usage", ...base, cost: usage(20), idle: false });
  expect(planner().cost).toMatchObject(usage(20));
  handleEvent({ type: "session-end", ...base, cost: usage(30) });
  expect(planner()).toMatchObject({ endedAt: expect.any(String), cost: usage(30) });

  const events = [...store.history(run!.id), ...store.history(planner().id)];
  expect(events.length).toBeGreaterThan(3);
  expect(events.filter(({ data }) => /tokens|amount|usage_delta|"cost"/i.test(JSON.stringify(data)))).toEqual([]);
});

test("a run's cost counts the requests of an agent started inside it, and its model stays the one its own requests used most", () => {
  const task = startTask();
  start(task.worktree);
  prompt(`task_id=${task.id}`, task.worktree);
  const request = (id: string, model: string, outputTokens: number, agentId?: string) => ({
    id, model, last: null, ...(agentId !== undefined && { agentId }),
    request: { firstUsedAt: new Date().toISOString(), tier: "standard", region: null, promptOver: null, promptUpTo: null, inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 },
  });
  const own = request("own", "model-x", 5);
  handleEvent({ type: "main-agent-stop", projectDir: project, host: HOST, hostSessionId: SESSION, read: () => ({ cost: usageOf([own]), requests: [own, request("inner", "model-y", 900, "helper")], effort: "high", toolCalls: 0, tools: {} }) });
  const [run] = runsOf(task.id);
  expect(run!.cost!.map(({ model, outputTokens }) => [model, outputTokens]).sort()).toEqual([["model-x", 5], ["model-y", 900]]);
  expect(run!.model).toBe("model-x");
});
