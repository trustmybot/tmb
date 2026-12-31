// Runs & Gates' lists of runs, conversations and days under every filter of the page and its search, run as
// `tmb dashboard`: the three count the same agent runs, in their reads and on the page.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, openProjectStore } from "../../../src/engine/index.ts";
import { parseRunFilters, parseRunSort, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Row } from "../../../src/dashboard/web/api/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { giveAmount } from "../../lib/priced-usage.ts";
import { continueCleared, openRecord } from "../../lib/record.ts";
import type { RenderedStep, RenderStep } from "./render-page.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";
import { renderSteps } from "./api-fixtures.ts";
import { SUBSCRIPTION_VENDORS } from "./start-dashboard.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
type Seeded = { name: string; day: string; session: "first" | "second"; task: "Café menu" | "Checkout"; role: string; host: string; model: string; outcome: "finished" | "stopped" | null };
const RUNS: readonly Seeded[] = [
  { name: "a", day: "2026-01-01", session: "first", task: "Café menu", role: "worker", host: "claude-code", model: "opus", outcome: "finished" },
  { name: "b", day: "2026-01-01", session: "first", task: "Café menu", role: "reviewer", host: "claude-code", model: "sonnet", outcome: "finished" },
  { name: "c", day: "2026-01-02", session: "first", task: "Checkout", role: "worker", host: "claude-code", model: "opus", outcome: "stopped" },
  { name: "d", day: "2026-01-02", session: "second", task: "Checkout", role: "worker", host: "codex", model: "gpt-6", outcome: "finished" },
  { name: "e", day: "2026-01-03", session: "second", task: "Checkout", role: "reviewer", host: "codex", model: "gpt-6", outcome: null },
];

let scratch: string;
let dashboard: RunningDashboard;
const nameOf = new Map<string, string>();
const idOf = (name: string) => [...nameOf].find(([, held]) => held === name)![0];

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-run-filters-")));
  gitRepo(scratch, { "README.md": "shop\n" });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const issueId = store.createIssue(PLANNER, { title: "Shop" });
    const task = (title: string) => store.appendTask(PLANNER, { issueId, title, state: "in_progress", kind: "code", baseCommit: COMMIT });
    const tasks = { "Café menu": task("Café menu"), Checkout: task("Checkout") };
    const session = (hostSessionId: string, host = "claude-code") => store.openSession({ host, hostSessionId, role: "planner" });
    const sessions = { first: session("first"), second: session("second"), idle: session("idle") };
    const named = [sessions.first, session("again"), session("elsewhere", "codex")];
    named.forEach((id, at) => {
      store.sessions.setHostName(PLANNER, id, "Release Notes");
      store.sessions.setName(PLANNER, id, `release-notes-${at + 1}`, "host");
    });
    store.sessions.setName(PLANNER, sessions.second, "claude-code-2", "tmb");
    store.endSession("claude-code", "first", [{ model: "opus", inputTokens: 1, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }]);
    for (const { name, day, session: of, task: title, role, host, model, outcome } of RUNS) {
      const actor = { kind: "agent", role, host, session: sessions[of] } as Actor;
      const id = store.appendRun(actor, { role, taskId: tasks[title], startedAt: `${day}T12:00:00.000Z`, effort: "high" });
      if (outcome !== null) store.endRun(actor, id, { endedAt: `${day}T12:01:00.000Z`, outcome, model, ...(outcome === "stopped" ? { stopCause: "max_turns" as const } : {}), cost: [{ model, inputTokens: 1, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }] });
      nameOf.set(id, name);
    }
  } finally {
    store.close();
  }
  dashboard = await spawnDashboard(scratch);
}, 60_000);

afterAll(() => {
  dashboard?.process.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

async function read(route: string, query: string): Promise<Row[]> {
  const res = await fetch(new URL(`api/${route}?${query}`, dashboard.url));
  expect(res.status).toBe(200);
  return (await res.json()) as Row[];
}

function render(steps: RenderStep[]): RenderedStep[] {
  return renderSteps(dashboard.url, steps, [], { TZ: "UTC" });
}

const runsIn = (rows: Row[]) => rows.reduce((sum, row) => sum + Number(row["runs"]), 0);

const CASES: ReadonlyArray<[query: string, kept: string]> = [
  ["", "abcde"],
  ["role=worker", "acd"],
  ["host=codex", "de"],
  ["host=~none", ""],
  ["model_id=opus", "ac"],
  ["kind=run", "abcde"],
  ["kind=run&kind=check", "abcde"],
  ["kind=check", ""],
  ["outcome=finished", "abd"],
  ["outcome=stopped&outcome=running", "ce"],
  ["outcome=failed", ""],
  ["ended_as=fixed", ""],
  ["q=checkout", "cde"],
  ["q=CAF%C3%89", "ab"],
  ["q=max_turns", "c"],
  ["q=claude-code", "abc"],
  ["q=nothing-holds-this", ""],
  ["started=2026-01-02", "cd"],
  ["started=2026-01-01..2026-01-02", "abcd"],
  ["started=2026-01-04..2026-01-09", ""],
  ["started=2026-01-01T12", "ab"],
  ["started=2026-01-01T13", ""],
  ["stop_cause=max_turns", "c"],
  ["stop_cause=~none&outcome=finished", "abd"],
  ["stop_cause=interrupted", ""],
  ["role=worker&outcome=finished", "ad"],
  ["role=reviewer&host=codex&outcome=running&q=checkout&kind=run", "e"],
];

const ZONED_CASES: typeof CASES = [
  ["started=2026-01-01T13&tz_offset=60", "ab"],
  ["started=2026-01-01T12&tz_offset=60", ""],
  ["started=2026-01-02&tz_offset=720", "ab"],
];

describe("the three reads", () => {
  test.each([...CASES, ...ZONED_CASES])("under %p keep the same runs", async (query, kept) => {
    const [list, conversations, days] = await Promise.all([read("runs", query), read("run-measures/conversations", query), read("run-measures/days", query)]);
    expect(list.map((run) => nameOf.get(String(run["id"]))).sort().join("")).toBe(kept);
    expect(runsIn(conversations)).toBe(kept.length);
    expect(runsIn(days)).toBe(kept.length);
  });

  test.each(CASES)("under %p the totals count the runs, the conversations and the days the lists hold, whatever their limit", async (query) => {
    const [totals, list, conversations, days] = await Promise.all([read("run-totals", `${query}&limit=1`), read("runs", query), read("run-measures/conversations", query), read("run-measures/days", query)]);
    expect(totals).toMatchObject({ runs: list.length, conversations: conversations.length, runsInNoConversation: 0, days: days.length });
  });

  test.each(["2026-1-2", "2026-02-30", "2026-01-03..2026-01-01", "2026-01-01..2026-01-02..2026-01-03", "2026-01-01T09..2026-01-01T11", "2026-01-01T24", "yesterday"])("a start of %p is refused, never read as every run", async (started) => {
    for (const route of ["runs", "run-list", "run-totals", "run-measures/conversations", "run-measures/days"]) {
      const res = await fetch(new URL(`api/${route}?started=${encodeURIComponent(started)}`, dashboard.url));
      expect([res.status, await res.text()]).toEqual([400, expect.stringContaining("started must be a day")]);
    }
  });

  test("a run is found by its own id, as the list names it", async () => {
    for (const route of ["runs", "run-measures/conversations", "run-measures/days"]) expect(await read(route, `q=run:${idOf("c")}`)).toHaveLength(1);
  });

  test("a filtered conversation counts only its matching runs and their tokens, and one with none is left out", async () => {
    const tokens = (rows: Row[]) => rows.map((s) => [s["runs"], (s["tokens"] as Row[]).map((t) => [t["model"], t["output"]])]);
    expect(tokens(await read("run-measures/conversations", "role=reviewer&outcome=finished"))).toEqual([[1, [["sonnet", 10]]]]);
    expect(await read("run-measures/conversations", "role=planner")).toEqual([]);
    const all = await read("run-measures/conversations", "");
    expect(all.map((s) => s["runs"]).sort()).toEqual([0, 0, 0, 2, 3]);
    expect(tokens(all.filter((s) => s["runs"] === 3))).toEqual([[3, [["opus", 1020], ["sonnet", 10]]]]);
  });

  test("the limit takes the newest of the conversations the filters keep", async () => {
    expect(await read("run-measures/conversations", "model_id=opus&limit=1")).toHaveLength(1);
  });
});

describe("the page", () => {
  const LIST = "main li[data-hover-highlight-row]";
  const ROWS = "tbody tr[data-hover-highlight-row]";
  const [CONVERSATION_RUNS, DAY_RUNS] = [`${ROWS} td:nth-child(5)`, `${ROWS} td:nth-child(2)`];
  /** The page under one query on each tab whose list answers it. */
  const tabs = (query: string): RenderStep[] => [
    { hash: `#/runs?${query}`, texts: ["Remote checks"], selectors: [LIST] },
    { hash: `#/runs?list=conversations&${query}`, texts: ["Unmeasured"], selectors: [CONVERSATION_RUNS] },
    { hash: `#/runs?list=days&${query}`, texts: ["Duration"], selectors: [DAY_RUNS] },
  ];
  const summed = (step: RenderedStep, column: string) => step.found[column]!.reduce((sum, text) => sum + Number(text), 0);
  const counts = ([runs, sessions, days]: RenderedStep[]) => [runs!.found[LIST]!.length, summed(sessions!, CONVERSATION_RUNS), summed(days!, DAY_RUNS)];

  test("lists as many agent runs as Conversations and Days count, whatever the filters", () => {
    const steps = render(CASES.flatMap(([query]) => tabs(query)));
    expect(CASES.map((_, at) => counts(steps.slice(3 * at, 3 * at + 3)))).toEqual(CASES.map(([, kept]) => [kept.length, kept.length, kept.length]));
  });

  test("Conversations names each conversation first, by its app's logo and its name, tells those of one name on one app apart, and has no Host column", () => {
    const [HEADER, HEADERS, NAMES] = ["thead th:first-child", "thead th", `${ROWS} td:first-child`];
    const logoOf = (app: string) => `${NAMES} [role=img][aria-label="${app}"][title="${app}"]`;
    const [shown] = render([{ hash: "#/runs?list=conversations", texts: ["Unmeasured"], selectors: [HEADER, HEADERS, NAMES, ...["Claude Code", "Codex"].map(logoOf)] }]);
    expect(shown!.found[HEADER]).toEqual(["Conversation"]);
    expect(shown!.found[NAMES]!.toSorted()).toEqual(["Claude Code", "Claude Code 2", "Release Notes", "Release Notes", "Release Notes (release-notes-1)"]);
    expect(shown!.found[HEADERS]).not.toContain("Host");
    expect(["Claude Code", "Codex"].map((app) => shown!.found[logoOf(app)]!.length)).toEqual([2, 1]);
  });

  test("a search typed in the box stays on the other tabs, and the menus still offer every value it leaves", () => {
    const ROLE_AND_HOST = '[data-filter-pair="role+host"]';
    const ROLES = `${ROLE_AND_HOST} [role=listbox][aria-label="Role"] [role=option]`;
    const TAB = (nth: number) => `[data-tour="run-lists"] button:nth-of-type(${nth})`;
    const [typed, sessions, days, chosen] = render([
      { hash: "#/runs", texts: ["Remote checks"], press: ['button[aria-label="Search runs"]'], fill: [{ selector: '[data-list-header] [role=search] input', value: "Checkout" }], selectors: [LIST] },
      { hash: "#/runs?q=Checkout", press: [TAB(2)], texts: ["search “Checkout”", "Unmeasured"], selectors: [CONVERSATION_RUNS] },
      { hash: "#/runs?list=conversations&q=Checkout", press: [TAB(3)], texts: ["search “Checkout”", "Duration"], selectors: [DAY_RUNS] },
      { hash: "#/runs?role=worker&outcome=finished", texts: ["Remote checks"], press: [`${ROLE_AND_HOST} > button`], selectors: [LIST, ROLES] },
    ]);
    expect(typed!.hash).toBe("#/runs?q=Checkout");
    expect(new URLSearchParams(days!.hash.split("?")[1]).get("q")).toBe("Checkout");
    expect(counts([typed!, sessions!, days!])).toEqual([3, 3, 3]);
    expect(chosen!.found[LIST]).toHaveLength(2);
    expect(chosen!.found[ROLES]).toContain("reviewer");
  });

  test("the days a run started in and its stop cause each have a button in words, only while in force", () => {
    const steps = render([...tabs("started=2026-01-01..2026-01-02&stop_cause=max_turns"), ...tabs("started=2026-01-01T12")]);
    const [both, hour] = [steps.slice(0, 3), steps.slice(3)];
    for (const button of ["Filter by started: 1 Jan to 2 Jan 2026", "Filter by stop cause: Max turns"]) expect(both[0]!.labels).toContain(button);
    expect(hour[0]!.labels.filter((label) => label.startsWith("Filter by stop cause"))).toEqual([]);
    expect(counts(both)).toEqual([1, 1, 1]);
    expect(hour[0]!.labels).toContain("Filter by started: 1 Jan 2026, 12:00 to 13:00");
    expect(counts(hour)).toEqual([2, 2, 2]);
  });

  test("where the filters leave nothing, both tables say so and name every filter and the search", () => {
    const query = "role=reviewer&outcome=stopped&q=checkout";
    const steps = render([
      { hash: `#/runs?list=conversations&${query}`, texts: ["No conversations match these filters"] },
      { hash: `#/runs?list=days&${query}`, texts: ["No agent runs match these filters"] },
    ]);
    for (const step of steps) expect(step.text).toContain("Filters in force: Role: reviewer, Status: Stopped, search “checkout”.");
  });
});

test("a run counts for the conversation its session is of or was started by, and with those in none the rows add up to the runs the filters keep", () => {
  const record = openRecord();
  const db = new Database(record.path);
  try {
    const { store } = record;
    const spent = (outputTokens: number) => [{ model: "opus", inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const open = (hostSessionId: string, role: string, parentId: string | null = null) => store.openSession({ host: "codex", hostSessionId, role, parentId });
    const before = open("before", "planner");
    store.sessions.endSession("codex", "before", spent(1000), true);
    const after = open("after", "planner");
    continueCleared(store, after);
    const idle = open("idle", "planner");
    const child = open("child", "worker", before);
    const ran = (session: string | null, role: string, output: number | null) => {
      const actor: Actor = { kind: "agent", role, host: "codex", ...(session === null ? {} : { session }) };
      const id = store.appendRun(actor, { role, startedAt: "2026-01-01T12:00:00.000Z" });
      store.endRun(actor, id, { endedAt: "2026-01-01T12:01:00.000Z", outcome: "finished", cost: output === null ? null : spent(output) });
    };
    ran(before, "worker", 1);
    ran(child, "worker", 2);
    ran(after, "worker", null);
    ran(after, "reviewer", 4);
    ran(open("alone", "worker"), "worker", 8);
    ran(null, "worker", 16);

    const queries = new RecordQueries(db);
    const conversation = store.getSession(before)!.conversationId!;
    const read = (query: string) => {
      const filters = parseRunFilters(new URLSearchParams(query));
      const rows = queries.conversationMeasures(10, undefined, filters);
      const figures = ({ runs, unmeasured, tokens }: Pick<(typeof rows)[number], "runs" | "unmeasured" | "tokens">) => [runs, unmeasured, tokens.reduce((sum, { output }) => sum + output, 0)];
      const totals = queries.runTotals(0, undefined, filters);
      expect(rows.reduce((sum, { runs }) => sum + runs, totals.runsInNoConversation)).toBe(totals.runs);
      expect(totals.conversations).toBe(rows.length);
      return { none: totals.runsInNoConversation, rows: Object.fromEntries(rows.map((row) => [row.id, [figures(row), Object.fromEntries(row.sessions.map((session) => [session.host_session_id, figures(session)]))]])) };
    };
    expect(read("")).toEqual({
      none: 2,
      rows: { [conversation]: [[4, 1, 1007], { after: [2, 1, 4], before: [2, 0, 1003] }], [store.getSession(idle)!.conversationId!]: [[0, 0, 0], { idle: [0, 0, 0] }] },
    });
    expect(read("role=worker")).toEqual({ none: 2, rows: { [conversation]: [[3, 1, 3], { after: [1, 1, 0], before: [2, 0, 3] }] } });
    expect(read("role=reviewer")).toEqual({ none: 0, rows: { [conversation]: [[1, 0, 4], { after: [1, 0, 4], before: [0, 0, 0] }] } });
    const row = queries.conversationMeasures(10).find(({ id }) => id === conversation)!;
    expect(row.started_at).toBe(store.getSession(before)!.startedAt);
    expect(row.sessions.map(({ id, ended_at }) => [id, ended_at === null])).toEqual([[after, true], [before, false]]);
  } finally {
    db.close();
    record.close();
  }
});

test("a conversation's amount and each session's cover what its tokens count: the sessions' own usage and the runs' over every run, the kept runs' alone under a filter", () => {
  const record = openRecord();
  const db = new Database(record.path);
  try {
    const { store } = record;
    const spent = [{ model: "opus", inputTokens: 0, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }];
    const priced = (table: "sessions" | "runs", id: string, low: number | null, { billing = "api", isPartial = false } = {}) => {
      db.query(`UPDATE ${table} SET billing = ? WHERE id = ?`).run(billing, id);
      if (low !== null) giveAmount(db, { of: table === "runs" ? "run" : "session", id }, { lines: [{ model: "opus", day: "2026-01-01", currency: "USD", low, high: low, prices: [] }], missing: isPartial ? [{ model: "opus", day: "2026-01-02", why: "no_price" }] : [] });
    };
    const open = (hostSessionId: string) => store.openSession({ host: "codex", hostSessionId, role: "planner" });
    const ran = (session: string, role: string) => {
      const actor: Actor = { kind: "agent", role, host: "codex", session };
      const id = store.appendRun(actor, { role, startedAt: "2026-01-01T12:00:00.000Z" });
      store.endRun(actor, id, { endedAt: "2026-01-01T12:01:00.000Z", outcome: "finished", cost: spent });
      return id;
    };
    const before = open("before");
    store.sessions.endSession("codex", "before", spent, true);
    const after = open("after");
    continueCleared(store, after);
    priced("sessions", before, 100, { billing: "subscription" });
    priced("runs", ran(before, "worker"), 1, { isPartial: true });
    priced("runs", ran(before, "reviewer"), 2);
    priced("runs", ran(after, "worker"), 4, { billing: "subscription" });
    priced("runs", ran(after, "reviewer"), null);

    const read = (query: string) => {
      const [row, ...more] = new RecordQueries(db).conversationMeasures(10, undefined, parseRunFilters(new URLSearchParams(query)));
      expect(more).toEqual([]);
      const summed = row!.sessions.reduce((sum, { amount }) => sum + (amount.totals[0]?.low ?? 0), 0);
      expect(row!.amount.totals).toEqual([{ currency: "USD", low: summed, high: summed }]);
      return { summed, row: row!.amount, sessions: Object.fromEntries(row!.sessions.map(({ host_session_id, amount }) => [host_session_id, amount])) };
    };
    const usd = (amount: number) => [{ currency: "USD", low: amount, high: amount }];
    const noConversation = { conversations: 0, pricedConversations: 0, estimatedConversations: 0 };
    const oneEstimated = { conversations: 1, pricedConversations: 1, estimatedConversations: 1 };
    expect(read("")).toEqual({
      summed: 107,
      row: { totals: usd(107), partial: true, runs: 4, priced: 3, estimates: 1, ...oneEstimated },
      sessions: {
        before: { totals: usd(103), partial: true, runs: 2, priced: 2, estimates: 0, ...oneEstimated },
        after: { totals: usd(4), partial: false, runs: 2, priced: 1, estimates: 1, ...noConversation },
      },
    });
    expect(read("role=reviewer")).toEqual({
      summed: 2,
      row: { totals: usd(2), partial: false, runs: 2, priced: 1, estimates: 0, ...noConversation },
      sessions: {
        before: { totals: usd(2), partial: false, runs: 1, priced: 1, estimates: 0, ...noConversation },
        after: { totals: [], partial: false, runs: 1, priced: 0, estimates: 0, ...noConversation },
      },
    });
  } finally {
    db.close();
    record.close();
  }
});

test("conversations stand by the last event of any of their sessions, before the limit cuts them", () => {
  const record = openRecord();
  const db = new Database(record.path);
  const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`;
  try {
    const { store } = record;
    const open = (second: number, hostSessionId: string) => {
      setSystemTime(new Date(at(second)));
      return store.openSession({ host: "codex", hostSessionId, role: "planner" });
    };
    const writes = (second: number, session: string) => {
      setSystemTime(new Date(at(second)));
      store.createIssue({ ...PLANNER, session }, { title: `At ${second}` });
    };
    const before = open(1, "before");
    store.sessions.endSession("codex", "before", null, true);
    const after = open(2, "after");
    continueCleared(store, after);
    const newer = open(3, "newer");
    writes(4, newer);
    writes(5, after);
    writes(6, before);
    const [twoSessions, one] = [before, newer].map((id) => store.getSession(id)!.conversationId!);
    const read = (limit: number) => new RecordQueries(db).conversationMeasures(limit).map(({ id, started_at, last_event_at }) => [id, started_at, last_event_at]);
    expect(read(10)).toEqual([[twoSessions!, at(1), at(6)], [one!, at(3), at(4)]]);
    expect(read(1)).toEqual([[twoSessions!, at(1), at(6)]]);
    writes(7, newer);
    expect(read(1)).toEqual([[one!, at(3), at(7)]]);
  } finally {
    setSystemTime();
    db.close();
    record.close();
  }
});

test("a billing keeps the agent runs billed so, every API under API, a custom endpoint and a local model never under Subscription, and no check or remote check", () => {
  const BILLED: ReadonlyArray<[name: string, billing: string | null, provider: string | null, billedAs: string]> = [
    ["subscription", "subscription", "anthropic", "Subscription"],
    ["anthropic", "api", "anthropic", "API"],
    ["openrouter", null, "openrouter", "API"],
    ["no vendor", "api", null, "API"],
    ["custom endpoint", "subscription", "customEndpoint", "API"],
    ["local", "subscription", "local", "Local"],
    ["not recorded", null, null, "Not recorded"],
  ];
  const record = openRecord();
  const db = new Database(record.path);
  try {
    const { store } = record;
    const repo_id = store.registerRepo({ kind: "human" }, ".");
    const taskId = store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "Shop" }), title: "Checkout", state: "in_progress" });
    const named = new Map(BILLED.map(([name, billing, provider]) => {
      const id = store.appendRun(PLANNER, { role: "worker", taskId, startedAt: "2026-01-01T12:00:00.000Z" });
      db.query("UPDATE runs SET billing = ?, provider = ? WHERE id = ?").run(billing, provider, id);
      return [id, name] as const;
    }));
    store.appendCheckRun(PLANNER, { taskId, commitSha: COMMIT, startedAt: "2026-01-01T12:00:00.000Z" });
    const syncer: Actor = { kind: "tmb", source: "syncer" };
    const pull = store.mirror.createMirrored(syncer, "pull_request", { url: "https://github.com/o/r/pull/1", repo_id, state: "open", remote: "github.com/o/r", remote_id: "P1" });
    store.recordFailedChecks(syncer, pull, [{ remoteId: "lint", name: "lint", headCommit: COMMIT, conclusion: "failure", endedAt: "2026-01-01T12:00:00.000Z", url: null }]);
    const queries = new RecordQueries(db);
    const list = (query: string) => {
      const params = new URLSearchParams(query);
      return queries.runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 });
    };
    const kept = (query: string) => list(query).rows.map(({ kind, row }) => (kind === "run" ? named.get(String(row.id)) : kind));
    expect(kept("").toSorted()).toEqual([...named.values(), "check", "remote_check"].toSorted());
    const APIS = ["anthropic", "custom endpoint", "no vendor", "openrouter"];
    for (const [billing, names] of [["Subscription", ["subscription"]], ["API", APIS], ["Local", ["local"]], ["Not recorded", ["not recorded"]]] as const) {
      expect(kept(new URLSearchParams({ billing }).toString()).toSorted()).toEqual([...names]);
    }
    expect(kept("billing=Local&billing=API").toSorted()).toEqual([...APIS, "local"].toSorted());
    expect(kept("billing=~none")).toEqual([]);
    const offered = new Map<string, number>();
    for (const { billings, count } of list("billing=Local").offered) for (const billing of billings) offered.set(billing, (offered.get(billing) ?? 0) + count);
    expect(Object.fromEntries(offered)).toEqual({ Subscription: 1, API: 4, Local: 1, "Not recorded": 1 });
  } finally {
    db.close();
    record.close();
  }
});

test("a family and a model keep the agent runs whose ID the models table lists so, whatever the name tells, in the list and the totals", () => {
  const record = openRecord();
  const db = new Database(record.path);
  try {
    const named = new Map(["claude-opus-5-6", "gpt-6.2-sol", "claude-sonnet-5", null].map((model) => {
      const id = record.store.appendRun(PLANNER, { role: "worker", startedAt: "2026-01-01T12:00:00.000Z" });
      db.query("UPDATE runs SET model = ? WHERE id = ?").run(model, id);
      return [id, model ?? "no model"] as const;
    }));
    db.run("INSERT INTO models (id, family, model) VALUES ('claude-opus-5-6', 'Gemini', 'Pro'), ('gpt-6.2-sol', 'Gemini', NULL)");
    const queries = new RecordQueries(db);
    for (const [query, kept] of [
      ["family=Gemini", ["claude-opus-5-6", "gpt-6.2-sol"]],
      ["family=Gemini&model=Pro", ["claude-opus-5-6"]],
      ["family=Claude", []],
      ["family=unknown", ["claude-sonnet-5"]],
      ["model=unknown", ["claude-sonnet-5", "gpt-6.2-sol"]],
      ["model=~none", ["no model"]],
      ["model_id=claude-sonnet-5", ["claude-sonnet-5"]],
      ["model=claude-opus-5-6", []],
    ] as const) {
      const params = new URLSearchParams(query);
      const filters = parseRunFilters(params);
      const { rows, matching } = queries.runList({ filters, sort: parseRunSort(params), offset: 0 });
      expect([query, rows.map(({ row }) => named.get(String(row.id))).toSorted(), matching]).toEqual([query, [...kept], kept.length]);
      expect(queries.runTotals(0, undefined, filters)).toMatchObject({ runs: kept.length });
    }
  } finally {
    db.close();
    record.close();
  }
});

test("a vendor keeps the agent runs it served, whoever made the model, in the list, Per Conversation and Per Day", () => {
  const SERVED: ReadonlyArray<[name: string, host: string, billing: string | null, provider: string | null, vendor: string]> = [
    ["openrouter", "claude-code", "api", "openrouter", "OpenRouter"],
    ["local", "claude-code", "subscription", "local", "Local"],
    ["old claude", "claude-code", "subscription", null, "Anthropic"],
    ["old codex", "codex", "subscription", null, "OpenAI"],
    ["not recorded", "claude-code", null, null, "~none"],
  ];
  const record = openRecord();
  const db = new Database(record.path);
  try {
    const { store } = record;
    const taskId = store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "Shop" }), title: "Checkout", state: "in_progress" });
    const named = new Map(SERVED.map(([name, host, billing, provider]) => {
      const id = store.appendRun({ kind: "agent", role: "worker", host }, { role: "worker", taskId, startedAt: "2026-01-01T12:00:00.000Z" });
      db.query("UPDATE runs SET billing = ?, provider = ?, model = 'claude-opus-5-5', host = NULL WHERE id = ?").run(billing, provider, id);
      return [id, name] as const;
    }));
    store.appendCheckRun(PLANNER, { taskId, commitSha: COMMIT, startedAt: "2026-01-01T12:00:00.000Z" });
    const queries = new RecordQueries(db, undefined, undefined, SUBSCRIPTION_VENDORS);
    for (const [name, , , , vendor] of SERVED) {
      const params = new URLSearchParams({ vendor, model_id: "claude-opus-5-5" });
      const filters = parseRunFilters(params);
      const { rows } = queries.runList({ filters, sort: parseRunSort(params), offset: 0 });
      expect([vendor, rows.map(({ row }) => named.get(String(row.id)))]).toEqual([vendor, [name]]);
      expect(queries.runTotals(0, undefined, filters)).toMatchObject({ runs: 1, days: 1 });
    }
  } finally {
    db.close();
    record.close();
  }
});
