// The open runs that may have stalled: a role's threshold learnt from its finished runs, the judgment
// from the host's probe, and the session start's part on them. Nothing here ends a run.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ActivityProbe, handleEvent, PENDING_NEWS_HEADING } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { cutNote, OPEN_WORK_HEADING, OPEN_WORK_MAX, STALLED_RUNS_MAX, stalledRunLine, stalledRuns } from "../../../../src/engine/session/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { writeGateDecision, writeOlderGateDecision } from "../../../lib/record-rows.ts";

setDefaultTimeout(30_000);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const HOST_SESSION = "host-session-1";
const now = new Date();
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

let project: string;
let store: Store;
let actor: Actor;
let session: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-stalled-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  session = store.openSession({ host: "host-a", hostSessionId: HOST_SESSION, role: "planner" });
  actor = { kind: "agent", role: "planner", host: "host-a", session };
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

/** A worker run that took `minutes` and ended `endedAgo` ms before now. */
function ended(minutes: number, outcome = "finished", endedAgo = DAY, role = "worker"): void {
  const id = store.appendRun(actor, { role, startedAt: ago(endedAgo + minutes * MINUTE) });
  store.endRun(actor, id, { outcome, endedAt: ago(endedAgo) });
}

/** An open worker run started `minutes` ago, with the subagent `agent` bound to it unless null. */
function open(minutes: number, agent: string | null = "agent-1", role = "worker"): string {
  const id = store.appendRun(actor, { role, startedAt: ago(minutes * MINUTE) });
  if (agent !== null) store.bindRunAgent(actor, id, agent);
  return id;
}

/** The session the host goes on under in the same conversation, which ends the one before. */
function joinedSession(hostSessionId: string): string {
  const later = store.openSession({ host: "host-a", hostSessionId, role: "planner" });
  store.conversations.join(actor, later, store.getSession(session)!.conversationId!);
  return later;
}

const judged = (probe?: ActivityProbe) => stalledRuns(store, now, probe === undefined ? undefined : { projectDir: project, probe });
const activeAgo = (minutes: number): ActivityProbe => () => new Date(now.getTime() - minutes * MINUTE);
const thresholdMinutes = (role = "worker") => store.usualDuration(role, now).thresholdMs / MINUTE;

describe("a role's threshold", () => {
  test("is the p75 of its finished runs, with the p50 beside it, from 20 runs on", () => {
    for (let minutes = 1; minutes <= 20; minutes++) ended(minutes);
    expect(store.usualDuration("worker", now)).toEqual({ runs: 20, p50Ms: 10 * MINUTE, p75Ms: 15 * MINUTE, thresholdMs: 15 * MINUTE });
  });

  test("is 15 minutes for the worker, 5 for the reviewer and 30 for any other role with 19 runs, and with none", () => {
    for (let count = 0; count < 19; count++) ended(5);
    expect(thresholdMinutes()).toBe(15);
    expect(store.usualDuration("worker", now)).toMatchObject({ runs: 19, p50Ms: null, p75Ms: null });
    expect(thresholdMinutes("reviewer")).toBe(5);
    expect(thresholdMinutes("planner")).toBe(30);
    expect(thresholdMinutes("security-auditor")).toBe(30);
  });

  test("is not moved by stopped runs, another role's, runs older than 30 days, or an end before its start", () => {
    for (let count = 0; count < 20; count++) ended(5);
    for (let count = 0; count < 30; count++) {
      ended(3 * 24 * 60, "stopped");
      ended(90, "finished", DAY, "reviewer");
      ended(90, "finished", 31 * DAY);
      ended(-10);
    }
    expect(store.usualDuration("worker", now)).toMatchObject({ runs: 20, thresholdMs: 5 * MINUTE });
    expect(thresholdMinutes("reviewer")).toBe(90);
  });

  test("counts a reopened run from its reopening", () => {
    for (let count = 0; count < 20; count++) {
      const id = store.appendRun(actor, { role: "worker", startedAt: ago(5 * DAY) });
      store.endRun(actor, id, { outcome: "stopped", endedAt: ago(4 * DAY), hostAgentId: "a" });
      store.reopenRun(actor, id, "a");
      store.endRun(actor, id, { outcome: "finished", endedAt: new Date(Date.now() + MINUTE).toISOString() });
    }
    const usual = store.usualDuration("worker", now);
    expect(usual.runs).toBe(20);
    expect(usual.thresholdMs).toBeLessThan(2 * MINUTE);
  });
});

describe("the judgment of an open run", () => {
  test("a run at or under its threshold is none, whatever the probe says", () => {
    open(15);
    open(5, null);
    open(5, "agent-2", "reviewer");
    expect(judged(activeAgo(600))).toEqual([]);
  });

  test("slow when active less than 30 minutes ago, quiet from 30 minutes on", () => {
    const run = open(200);
    expect(judged(activeAgo(29))[0]).toMatchObject({ run: { id: run }, judgment: "slow", ranMs: 200 * MINUTE, lastActiveAt: ago(29 * MINUTE) });
    expect(judged(activeAgo(30))[0]!.judgment).toBe("quiet");
  });

  test("unknown with no probe, a host that cannot tell, a probe that throws, and a run that names no subagent", () => {
    open(200);
    const throwing: ActivityProbe = () => {
      throw new Error("unreadable");
    };
    for (const probe of [undefined, () => null, throwing, () => new Date(Number.NaN)]) expect(judged(probe)[0]).toMatchObject({ judgment: "unknown", lastActiveAt: null });
    store.endRun(actor, store.unendedRuns()[0]!.id);
    open(200, null);
    expect(judged(activeAgo(1))[0]!.judgment).toBe("unknown");
  });

  test("quiet once its host session ended in the record, even with no probe", () => {
    open(200);
    store.endSession("host-a", HOST_SESSION);
    expect(judged()[0]).toMatchObject({ judgment: "quiet", sessionEnded: true });
    expect(judged(activeAgo(1))[0]!.judgment).toBe("quiet");
  });

  test("under an ended session, is judged by its agent while the conversation is open, and quiet once no session of it is", () => {
    const run = open(200);
    const later = joinedSession("host-session-2");
    expect(store.getSession(session)!.endedAt).not.toBeNull();
    expect(judged(activeAgo(1))[0]).toMatchObject({ run: { id: run, sessionId: session }, judgment: "slow", sessionEnded: false });

    store.endSession("host-a", store.getSession(later)!.hostSessionId);
    expect(judged(activeAgo(1))[0]).toMatchObject({ judgment: "quiet", sessionEnded: true });
  });

  test("another conversation's open session does not keep the run of an ended one alive", () => {
    open(200);
    store.openSession({ host: "host-a", hostSessionId: "host-session-2", role: "planner" });
    store.endSession("host-a", HOST_SESSION);
    expect(judged(activeAgo(1))[0]).toMatchObject({ judgment: "quiet", sessionEnded: true });
  });

  test("takes the newest activity any session of the conversation shows for the subagent", () => {
    open(200);
    joinedSession("host-session-2");
    const under = (minutes: Record<string, number>): ActivityProbe => (_host, { hostSessionId, hostAgentId }) =>
      hostAgentId === "agent-1" && minutes[hostSessionId] !== undefined ? new Date(now.getTime() - minutes[hostSessionId] * MINUTE) : null;
    expect(judged(under({ [HOST_SESSION]: 90, "host-session-2": 2 }))[0]).toMatchObject({ judgment: "slow", lastActiveAt: ago(2 * MINUTE) });
    expect(judged(under({ [HOST_SESSION]: 3 }))[0]).toMatchObject({ judgment: "slow", lastActiveAt: ago(3 * MINUTE) });
    expect(judged(under({ "host-session-3": 1 }))[0]).toMatchObject({ judgment: "unknown", lastActiveAt: null });
  });

  test("a subagent only a call of the gate under the later session names is found", () => {
    const issueId = store.createIssue(actor, { title: "goal" });
    const taskId = store.appendTask(actor, { issueId, title: "task", state: "in_progress" });
    const run = store.appendRun(actor, { role: "worker", taskId, startedAt: ago(200 * MINUTE) });
    const decided = (id: string, agent: string) => store.askGateDecision({ ...actor, session: id } as Actor, JSON.stringify({ type: "worker-in-folder", role: "worker", task: taskId, hostAgentId: agent }));
    decided(store.openSession({ host: "host-a", hostSessionId: "elsewhere", role: "planner" }), "agent-other");
    expect(store.runningAgentId(store.getRun(run)!)).toBeNull();
    decided(joinedSession("host-session-2"), "agent-1");
    expect(store.runningAgentId(store.getRun(run)!)).toBe("agent-1");
  });

  const OLDER = { event: '{"type":"before-push"}', decision: "allow", reason: "ok" } as const;
  test.each([
    ["an allowed call", writeGateDecision],
    ["a decision an older tmb allowed", writeOlderGateDecision],
  ] as const)("the last sign of an open run, and the end of its last stretch, is the newest call of the gate on it: %s", (_, write) => {
    const run = store.backdated(ago(200 * MINUTE), () => open(200, null));
    const signs = () => [store.runs.lastEventAt(run), store.runs.runStretches(store.getRun(run)!).at(-1)!.lastSeenAt];
    expect(signs()).toEqual([ago(200 * MINUTE), ago(200 * MINUTE)]);
    for (const minutes of [50, 20]) store.backdated(ago(minutes * MINUTE), () => write(store, actor, { ...OLDER, runId: run }));
    expect(signs()).toEqual([ago(20 * MINUTE), ago(20 * MINUTE)]);
  });

  test("the last sign of an open run is the newest of its older decisions and its new calls, whichever came last", () => {
    const run = store.backdated(ago(200 * MINUTE), () => open(200, null));
    store.backdated(ago(30 * MINUTE), () => writeOlderGateDecision(store, actor, { ...OLDER, runId: run }));
    store.backdated(ago(40 * MINUTE), () => writeGateDecision(store, actor, { ...OLDER, runId: run }));
    expect(store.runs.lastEventAt(run)).toBe(ago(30 * MINUTE));
    store.backdated(ago(10 * MINUTE), () => writeGateDecision(store, actor, { ...OLDER, decision: "deny", runId: run }));
    expect(store.runs.lastEventAt(run)).toBe(ago(10 * MINUTE));
  });

  test("the probe is asked for the run's host, session and subagent", () => {
    open(200);
    const asked: unknown[] = [];
    judged((host, target) => (asked.push([host, target]), null));
    expect(asked).toEqual([["host-a", { projectDir: project, hostSessionId: HOST_SESSION, hostAgentId: "agent-1" }]]);
  });

  test("a reopened run counts from its reopening and names the subagent it was reopened for", () => {
    const run = open(600, null);
    store.endRun(actor, run, { outcome: "stopped", endedAt: ago(500 * MINUTE), hostAgentId: "agent-1" });
    store.reopenRun(actor, run, "agent-1");
    expect(judged()).toEqual([]);
    expect(store.runningAgentId(store.getRun(run)!)).toBe("agent-1");
    const later = new Date(Date.now() + 40 * MINUTE);
    expect(Math.round(stalledRuns(store, later)[0]!.ranMs / MINUTE)).toBe(40);
  });

  test("ends no run and writes nothing", () => {
    open(200);
    const before = store.newestEventId();
    judged(activeAgo(300));
    expect(store.newestEventId()).toBe(before);
    expect(store.unendedRuns()).toHaveLength(1);
  });

  test("the line gives the figures and where the threshold comes from", () => {
    const run = open(200);
    expect(stalledRunLine(judged(activeAgo(95))[0]!)).toBe(
      `run ${run} (worker) has run 3 h 20 min, past 15 min (the default, as its role has 0 finished runs); quiet, last active ${ago(95 * MINUTE)}`,
    );
    for (let minutes = 1; minutes <= 20; minutes++) ended(minutes);
    expect(stalledRunLine(judged()[0]!)).toContain("past 15 min (p75 of its role's 20 finished runs, p50 10 min); unknown: its host cannot tell when it was last active");
  });
});

describe("the planner's session start", () => {
  const told = (activity?: ActivityProbe) => handleEvent({ type: "session-start", projectDir: project, unattended: false, activity }).context;
  const HEADING = "May have stalled:";

  test("names quiet and unknown runs in the open work, never slow ones or ones under their threshold", () => {
    const quiet = open(200, "quiet");
    const slow = open(200, "slow");
    const normal = open(5, "normal");
    const unknown = open(200, null);
    const text = told((_host, { hostAgentId }) => new Date(Date.now() - (hostAgentId === "slow" ? 1 : 90) * MINUTE));
    expect(text).toContain(`\n\n${HEADING}\n\n- worker run, quiet, last active `);
    expect(text).toContain("\n- worker run, unknown: its host cannot tell when it was last active");
    for (const run of [quiet, slow, normal, unknown]) expect(text).not.toContain(run);
  });

  test("lists at most five, then a count", () => {
    for (let count = 0; count < STALLED_RUNS_MAX + 2; count++) open(200);
    const text = told();
    expect(text.split("\n").filter((line) => line.startsWith("- worker run"))).toHaveLength(5);
    expect(text).toContain("- …and 2 more; run_list with state stale shows them all.");
  });

  test("shrinks only once the open work is down to none, and the runs left out are counted", () => {
    const issues = OPEN_WORK_MAX + 3;
    const stalled = STALLED_RUNS_MAX + 2;
    for (let count = 0; count < issues; count++) store.createIssue(actor, { title: `Issue ${count}` });
    for (let count = 0; count < stalled; count++) open(200);
    const fittedTo = (budget?: number) => handleEvent({ type: "session-start", projectDir: project, unattended: false, texts: { withRole: false, budget } }).context;
    const listed = (text: string) => ["Issue ", "worker run"].map((kind) => text.split("\n").filter((line) => line.startsWith("- ") && line.includes(kind) && !line.startsWith("- …")).length);
    let text = fittedTo();
    expect(listed(text)).toEqual([20, 5]);
    // Each budget is one character short of the text before it, so the next size is the first that fits.
    for (const [shownIssues, shownRuns] of [[10, 5], [5, 5], [2, 5], [1, 5], [0, 5], [0, 2], [0, 1], [0, 0]] as const) {
      text = fittedTo(text.length - 1);
      expect(listed(text)).toEqual([shownIssues, shownRuns]);
      expect(text).toContain(HEADING);
      expect(text).toContain(`- …and ${stalled - shownRuns} more; run_list with state stale shows them all.`);
      expect(text).not.toContain("…cut to fit");
    }
  });

  test.each(["characters", "bytes"] as const)("when no version fits, comes once before news and lists and shows the runs that fit in %s", (budgetUnit) => {
    const issue = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "Export", state: "open", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    store.pendingChanges.keep({ kind: "human" }, { issueId: issue, field: "title", value: "Mine", base: "Old", baseUpdatedAt: null, askedAt: new Date().toISOString(), state: "waiting", why: null, theirs: null });
    const runs = Array.from({ length: 3 }, (_, index) => open(200 - index));
    const lines = runs.map(() => "- worker run, unknown: its host cannot tell when it was last active");
    const fittedTo = (budget?: number) => handleEvent({ type: "session-start", projectDir: project, unattended: false, texts: { withRole: false, budget, budgetUnit } }).context;
    const size = (text: string) => budgetUnit === "bytes" ? Buffer.byteLength(text, "utf8") : text.length;
    const part = (shown: number) => [HEADING, "", ...lines.slice(0, shown), ...(shown === lines.length ? [] : [`- …and ${lines.length - shown} more; run_list with state stale shows them all.`])].join("\n");

    let budget = size(fittedTo());
    let text = fittedTo(budget);
    while (budget > 100 && !text.includes("…cut to fit")) text = fittedTo((budget -= 100));
    expect(size(text)).toBeLessThanOrEqual(budget);
    expect(text.match(new RegExp(HEADING, "g"))).toHaveLength(1);
    const places = [part(3), PENDING_NEWS_HEADING, OPEN_WORK_HEADING].map((piece) => text.indexOf(piece));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));

    const before = text.slice(0, places[0]);
    for (const shown of [3, 2, 1, 0]) {
      // These cases use the same number of digits in the notice.
      const exact = size(before + part(shown) + cutNote(999, budgetUnit));
      expect(exact).toBeGreaterThanOrEqual(100);
      expect(exact).toBeLessThan(1_000);
      const atLimit = fittedTo(exact);
      expect(size(atLimit)).toBeLessThanOrEqual(exact);
      expect(atLimit).toContain(part(shown));
      expect(atLimit).toContain(cutNote(exact, budgetUnit).trim());
      const smaller = fittedTo(exact - 1);
      expect(size(smaller)).toBeLessThanOrEqual(exact - 1);
      if (shown === 0) expect(smaller).not.toContain(HEADING);
      else expect(smaller).toContain(part(shown - 1));
    }
  });

  test("says nothing when only slow runs are past their threshold", () => {
    open(200);
    expect(told(() => new Date())).not.toContain(HEADING);
  });
});
