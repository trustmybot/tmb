// A planner is told once, at its next prompt, which of its subagents' work stopped when its host's process ended, while that work is still to
// be done. The host is a stand-in that lists the conversations each test tells it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, type HostConversation, type HostSubagent, registerHostConversations } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { changeClaims, CLAIMS_HEADING, plannerTurnOn, routeOutsideChanges, textSize } from "../../../../src/engine/session/index.ts";
import { INTERRUPTED_WORK_HEADING, takeInterruptedWork } from "../../../../src/engine/session/interrupted-work.ts";
import { openCopiedProjectStore, openedStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HOST = "host-interrupted";
const COMMIT = "a".repeat(40);
const LEAD =
  "These agents of yours stopped when their session's process ended, so no report of theirs will come, even where this chat says that they still run. Start the work again if it is still wanted.";
const KEPT = "The task's worktree keeps what was not committed.";

let project: string;
let store: Store;
let chats: HostConversation[];

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-interrupted-work-"));
  store = openedStore(openCopiedProjectStore(project));
  chats = [];
  registerHostConversations(HOST, { ofSession: (id) => chats.find(({ hostSessionIds }) => hostSessionIds.includes(id)) ?? null, holding: () => [], named: () => null });
  start("a");
});
afterEach(() => {
  registerHostConversations(HOST, { ofSession: () => null, holding: () => [], named: () => null });
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const base = (hostSessionId: string) => ({ projectDir: project, host: HOST, hostSessionId });
const start = (id: string): string => handleEvent({ type: "session-start", ...base(id), unattended: false, texts: { withRole: false } }).context;
const turn = (id: string): string => handleEvent({ type: "planner-turn", ...base(id), prompt: "go on" }).context;
/** Ends the session with its host's process. */
const kill = (id: string, subagents: HostSubagent[] = []): void => void handleEvent({ type: "session-end", ...base(id), subagents: () => subagents });
const listAsOneChat = (...hostSessionIds: string[]): void => void (chats = [{ id: "chat-1", hostSessionIds, currentHostSessionId: hostSessionIds.at(-1)! }]);
const idOf = (id: string): string => store.sessionOf(HOST, id)!.id;
const planner = (id = "a"): Actor => ({ kind: "agent", role: "planner", host: HOST, session: idOf(id) });
const newTask = (title: string, worktree: string | null = "/work/tree"): string =>
  store.appendTask(planner(), { issueId: store.createIssue(planner(), { title: "goal" }), title, spec: "{}", state: "in_progress", worktree });
const newBranch = (name: string): string => store.createFeature(planner(), { name, baseBranch: "main", baseCommit: COMMIT });
const startWorker = (taskId: string, session = "a"): string => store.appendRun(planner(session), { role: "worker", taskId });
const startReviewer = (featureId: string, session = "a"): string => store.appendRun(planner(session), { role: "reviewer", featureId });
const recordVerdict = (featureId: string, runId: string | null = null): string =>
  store.appendReview({ kind: "agent", role: "reviewer", host: HOST }, { featureId, commitSha: COMMIT, verdict: "pass", findings: [], runId });
const section = (...lines: string[]): string => `${INTERRUPTED_WORK_HEADING}\n\n${LEAD}\n\n${lines.join("\n")}`;
const taskLine = (id: string, title: string): string => `- The worker on task ${id} "${title}". ${KEPT}`;
const untold = (id = "a") => store.deliveries.untold(idOf(id));

describe("the chat's next prompt", () => {
  test("names each stopped work by its title once, and the prompt after it says nothing", () => {
    const task = newTask("Fix login");
    startWorker(task);
    startReviewer(newBranch("fix/login"));
    kill("a");
    expect(start("a")).not.toContain(INTERRUPTED_WORK_HEADING);
    // The newest run ends first.
    expect(turn("a")).toBe(section('- The reviewer on feature branch "fix/login".', taskLine(task, "Fix login")));
    expect(turn("a")).toBe("");
  });

  test("names it when the next session joined the conversation before the old one's end was handled", () => {
    const task = newTask("Fix login");
    startWorker(task);
    listAsOneChat("a", "b");
    start("b");
    kill("a");
    expect(untold("b")).toHaveLength(1);
    expect(turn("b")).toBe(section(taskLine(task, "Fix login")));
    expect(turn("b")).toBe("");
  });

  test("names it when the end itself joins the next session, which started before its host listed it", () => {
    const task = newTask("Fix login");
    startWorker(task);
    start("b");
    listAsOneChat("a", "b");
    kill("a");
    expect(turn("b")).toBe(section(taskLine(task, "Fix login")));
    expect(turn("b")).toBe("");
  });

  test("names it when the next session joins after the old one's end was handled", () => {
    const task = newTask("Fix login");
    startWorker(task);
    kill("a");
    start("b");
    expect(turn("b")).toBe("");
    listAsOneChat("a", "b");
    expect(turn("b")).toBe(section(taskLine(task, "Fix login")));
    expect(turn("b")).toBe("");
  });

  test("puts it before the news of claims", () => {
    start("a");
    start("c");
    const change = store.history(store.createIssue({ kind: "human" }, { title: "Export" }))[0]!.id;
    turn("a");
    startWorker(newTask("Fix login"));
    kill("a");
    start("a");
    changeClaims(store, planner("c"), {}).claim(change);
    const text = turn("a");
    expect(text.startsWith(INTERRUPTED_WORK_HEADING)).toBe(true);
    expect(text).toContain(CLAIMS_HEADING);
  });

  test("says nothing of a worktree for a task without one, and names no work the record does not", () => {
    const task = newTask("Fix login", null);
    startWorker(task);
    store.appendRun(planner(), { role: "reviewer" });
    kill("a");
    start("a");
    expect(turn("a")).toBe(section("- The reviewer, on work the record does not name.", `- The worker on task ${task} "Fix login".`));
  });
});

/** A reviewer's run that gave a verdict, ended, and was opened again for a later round. */
function startLaterRound(branch: string): string {
  const run = startReviewer(branch);
  recordVerdict(branch, run);
  store.endRun(planner(), run, { outcome: "finished" });
  Bun.sleepSync(5);
  store.reopenRun(planner(), run, "r1");
  return run;
}

test("names a review killed in a later round, whatever verdict an earlier round gave", () => {
  startLaterRound(newBranch("fix/login"));
  kill("a");
  start("a");
  expect(turn("a")).toBe(section('- The reviewer on feature branch "fix/login".'));
});

/** Ends the process, lets `then` happen, and expects the next prompt to say nothing and to leave nothing for later. */
function expectNothingSaid(then: () => void): void {
  kill("a");
  expect(untold()).toHaveLength(1);
  start("a");
  then();
  expect(turn("a")).toBe("");
  expect(untold()).toEqual([]);
}

describe("nothing is said of", () => {
  test.each(["done", "in_review", "failed", "abandoned"] as const)("a task that is %s meanwhile", (state) => {
    const task = newTask("Fix login");
    startWorker(task);
    expectNothingSaid(() => store.updateTask(planner(), task, { state, move: { cause: "folded", causeRef: null } }));
  });

  test("a task whose work runs again, or ran again and stopped by itself", () => {
    const task = newTask("Fix login");
    startWorker(task);
    expectNothingSaid(() => startWorker(task));
    store.endRun(planner(), store.openRuns("worker", task)[0]!.id, { outcome: "stopped" });
    expect(turn("a")).toBe("");
  });

  test("a run its own subagent opened again and ended by its own stop", () => {
    const run = startWorker(newTask("Fix login"));
    expectNothingSaid(() => {
      store.reopenRun(planner(), run, "w1");
      store.endRun(planner(), run, { outcome: "stopped" });
    });
  });

  test.each(["merged", "closed", "abandoned"] as const)("the review of a branch that is %s", (state) => {
    const branch = newBranch("fix/login");
    startReviewer(branch);
    expectNothingSaid(() => store.updateFeature(planner(), branch, { state }));
  });

  test("a review that is recorded, or that the user waived", () => {
    const reviewed = newBranch("fix/one");
    startReviewer(reviewed);
    expectNothingSaid(() => recordVerdict(reviewed));
    const waived = newBranch("fix/two");
    startReviewer(waived);
    expectNothingSaid(() => store.recordWaiver({ kind: "human" }, { featureId: waived, commitSha: COMMIT, reason: "small" }));
  });

  test("a review killed in a later round in which another reviewer gave the verdict", () => {
    const branch = newBranch("fix/login");
    startLaterRound(branch);
    recordVerdict(branch);
    expectNothingSaid(() => {});
  });

  test("a run that ended by its own stop before the process did", () => {
    const run = startWorker(newTask("Fix login"));
    store.endRun(planner(), run, { outcome: "stopped" });
    kill("a");
    expect(untold()).toEqual([]);
  });

  test("a run stopped with its task in progress whose agent had ended by itself, beside one that was killed", () => {
    const [ended, killed] = [newTask("Fix login"), newTask("Fix the menu")];
    const runs = [ended, killed].map((task) => startWorker(task));
    const now = new Date().toISOString();
    const workerOn = (task: string, endedAt: string | null): HostSubagent => ({ hostAgentId: `on-${task}`, role: "worker", endedAt, start: () => ({ prompt: `task_id=${task}`, at: now }), read: () => ({}) });
    kill("a", [workerOn(ended, now), workerOn(killed, null)]);
    expect(runs.map((id) => store.getRun(id)!).map(({ outcome, stopCause }) => ({ outcome, stopCause }))).toEqual([{ outcome: "stopped", stopCause: null }, { outcome: "stopped", stopCause: "canceled" }]);
    start("a");
    expect(turn("a")).toBe(section(taskLine(killed, "Fix the menu")));
  });

  test("a run whose task was closed when the process ended", () => {
    const task = newTask("Fix login");
    startWorker(task);
    store.updateTask(planner(), task, { state: "in_review", move: { cause: "folded", causeRef: null } });
    kill("a");
    expect(untold()).toEqual([]);
  });
});

test("a run on the same task in another role does not hide the worker's", () => {
  store.createRole({ kind: "human" }, { name: "tester", purpose: "Tests.", prompt: "Test." });
  const task = newTask("Fix login");
  startWorker(task);
  kill("a");
  start("a");
  store.appendRun(planner(), { role: "tester", taskId: task });
  expect(turn("a")).toBe(section(taskLine(task, "Fix login")));
});

test("work that stopped twice before a prompt is named once", () => {
  const task = newTask("Fix login");
  startWorker(task);
  kill("a");
  start("a");
  startWorker(task);
  kill("a");
  start("a");
  expect(turn("a")).toBe(section(taskLine(task, "Fix login")));
  expect(untold()).toEqual([]);
});

describe("within a budget", () => {
  test.each(["characters", "bytes"] as const)("counted in %s, whole lines are told and the rest the next time", (unit) => {
    const [first, second] = [newTask("Fix the café"), newTask("Fix the menu")];
    startWorker(first);
    startWorker(second);
    kill("a");
    const one = section(taskLine(second, "Fix the menu"), "- and 1 more, named the next time");
    const budget = textSize(one, unit);
    expect(takeInterruptedWork(store, idOf("a"), budget, unit, false)).toBe(one);
    expect(takeInterruptedWork(store, idOf("a"), budget, unit, false)).toBe(section(taskLine(first, "Fix the café")));
    expect(takeInterruptedWork(store, idOf("a"), budget, unit, false)).toBe("");
  });

  test("a line that does not fit is cut when it has the whole turn, else waits", () => {
    const task = newTask("Fix login");
    startWorker(task);
    kill("a");
    const budget = section(taskLine(task, "Fix login")).length - 1;
    expect(takeInterruptedWork(store, idOf("a"), budget, "characters", false)).toBe("");
    expect(untold()).toHaveLength(1);
    const cut = takeInterruptedWork(store, idOf("a"), budget, "characters", true);
    expect(cut.length).toBeLessThanOrEqual(budget);
    expect(cut).toContain(`- The worker on task ${task}`);
    expect(cut).toContain("run_list shows the rest");
    expect(untold()).toEqual([]);
  });

  test("a turn too small for the lead keeps it for the next one", () => {
    const task = newTask("Fix login");
    startWorker(task);
    kill("a");
    expect(plannerTurnOn(store, { host: HOST, session: idOf("a") }, 20)).toBe("");
    expect(plannerTurnOn(store, { host: HOST, session: idOf("a") })).toBe(section(taskLine(task, "Fix login")));
  });
});

test("no other session is told of it or offered it, also when its own chat never comes back", () => {
  start("c");
  startWorker(newTask("Fix login"));
  kill("a");
  expect(turn("c")).toBe("");
  start("d");
  expect(turn("d")).toBe("");
  routeOutsideChanges(store, idOf("c"));
  expect(store.deliveries.toldToNone()).toEqual([]);
  expect([untold("c"), untold("d")]).toEqual([[], []]);
  expect(untold()).toHaveLength(1);
});

test("a panel reviewer's work is not hidden by another host's part in the panel", () => {
  const branch = newBranch("fix/login");
  store.updateFeature(planner(), branch, { panel: { commit: COMMIT, hosts: [HOST, "codex"], approval: "yes", at: new Date().toISOString() } });
  startReviewer(branch);
  store.appendRun(planner(), { role: "reviewer", featureId: branch, host: "codex" });
  kill("a");
  start("a");
  expect(turn("a")).toBe(section('- The reviewer on feature branch "fix/login".'));
});
