// The Overview's Needs attention and Live activity cards: each exception as a status badge linking to
// its work, a blank state in words, running runs with an elapsed time in hours and minutes on sliding
// digits of one width, and ended runs with their outcome; the two cards side by side until 860px. And the line that says
// Summary's sentence, and which cards the page holds on which side.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { InsightSignals, LiveRun, SignalKey, SignalState } from "../../../src/dashboard/answers/index.ts";
import { SIGNALS } from "../../../src/dashboard/record/signals.ts";
import { EXCEPTION_CAUSES } from "./engine-values.ts";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const DIGIT = /w-\[1ch\]/g;

type Q<T> = { q: { data?: T; error: Error | null } };
type Delivery = { pull_request: { id: string; title: string | null; url: string } | null; issues: Array<{ id: string; title: string }>; tasks: number };
type Entry = { delivery: Delivery | null; work_id: string; work_name: string; work_kind: string; cause: string; revision: string; resolved_by: string; at: string | null };
type Run = Record<string, unknown> & { running: boolean };

let NeedsAttention: ComponentType<Q<Entry[]>>;
let CAUSE_LINE: Record<string, { line: string; needsYou: boolean }>;
let TasksByStatus: ComponentType<{ rows: Array<{ state: string; count: number }> }>;
let OpenIssues: ComponentType<Q<Array<Record<string, unknown>>>>;
let LiveActivity: ComponentType<Q<Run[]> & { runs: readonly LiveRun[] }>;
let Elapsed: ComponentType<{ since: unknown; now?: number }>;
let elapsed: { elapsedText(s: number): string; elapsedWords(s: number): string; elapsedSeconds(since: unknown, now: number): number };
let status: { STATUS: Record<string, { tone: string; word: string }> };

beforeAll(async () => {
  ({ NeedsAttention, CAUSE_LINE } = await import(path.join(WEB, "views", "overview", "NeedsAttention.tsx")));
  ({ TasksByStatus } = await import(path.join(WEB, "views", "overview", "TasksByStatus.tsx")));
  ({ OpenIssues } = await import(path.join(WEB, "views", "overview", "OpenIssues.tsx")));
  ({ LiveActivity } = await import(path.join(WEB, "views", "overview", "LiveActivity.tsx")));
  ({ Elapsed } = await import(path.join(WEB, "ui", "Elapsed.tsx")));
  elapsed = await import(path.join(WEB, "ui", "Elapsed.tsx"));
  status = await import(path.join(WEB, "shared", "status.ts"));
});

const entry = (work_kind: string, cause: string, work_id: string): Entry => ({ work_id, work_name: `${work_kind} ${work_id}`, work_kind, delivery: null, cause, revision: "r1", resolved_by: "the tool", at: "2026-12-21T10:00:00.000Z" });

describe("Needs attention", () => {
  test("gives every cause the engine defines a status with its own word, in a tone that is not the running one", () => {
    for (const cause of EXCEPTION_CAUSES) {
      expect(status.STATUS[cause]).toBeDefined();
      expect(status.STATUS[cause]!.word).toBe(cause.replace(/_/g, " "));
      expect(["bad", "warn"]).toContain(status.STATUS[cause]!.tone);
    }
  });

  test("each row is a badge with its icon and word and a link to its task, pull request or issue page", () => {
    const html = renderToStaticMarkup(
      createElement(NeedsAttention, { q: { data: [entry("task", "task_failed", "T1"), { ...entry("feature", "review_stale", "F1"), delivery: { pull_request: { id: "P1", title: "Round 21", url: "https://github.com/o/r/pull/21" }, issues: [], tasks: 2 } }, entry("issue", "outcomes_unmet", "I1"), entry("issue", "outcomes_missing", "I2"), entry("issue", "close_missed", "I3"), entry("issue", "text_edited", "I4"), entry("issue", "ticks_unconfirmed", "I5")], error: null } }),
    );
    expect(html).toContain('href="#/tasks/T1"');
    expect(html).toContain("outcomes missing");
    expect(html).toContain("close missed");
    expect(html).toContain("text edited");
    expect(html).toContain("ticks unconfirmed");
    expect(html).toContain('href="#/pulls/P1"');
    expect(html).toContain('href="#/issues/I1"');
    for (const word of ["task failed", "review stale", "outcomes unmet", CAUSE_LINE["task_failed"]!.line]) expect(textOf(html)).toContain(word);
    expect(html.match(/data-status-tone="(bad|warn)"/g)).toHaveLength(7);
    expect(html.match(/<svg/g)!.length).toBeGreaterThanOrEqual(7);
    expect(html).toContain("<time");
  });

  test("a row is its words, then its status above its time, which stand under the words in a narrow card", () => {
    const html = renderToStaticMarkup(createElement(NeedsAttention, { q: { data: [entry("task", "task_failed", "T1")], error: null } }));
    const row = html.slice(html.indexOf("data-attention="));
    const places = [">task T1<", `Task · ${CAUSE_LINE["task_failed"]!.line}`, "data-status-tone", "<time"].map((part) => row.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(row).toMatch(/^[^>]*class="[^"]*grid-cols-\[minmax\(0,1fr\)\] [^"]*@lg:grid-cols-\[minmax\(0,1fr\)_auto\]/);
    expect(row).toContain("@lg:flex-col @lg:items-end");
  });

  test("work on a feature branch reads as a delivery, by its pull request or by the issues it serves, and never names the branch", () => {
    const rowOf = (delivery: Delivery) => renderToStaticMarkup(createElement(NeedsAttention, { q: { data: [{ ...entry("feature", "review_failed", "F1"), work_name: "feat/one", delivery }], error: null } }));
    const pullRequest = rowOf({ pull_request: { id: "P1", title: null, url: "https://github.com/o/r/pull/21" }, issues: [], tasks: 2 });
    expect(pullRequest).toMatch(/<a href="#\/pulls\/P1"[^>]*>#21<\/a>/);
    expect(textOf(pullRequest)).toContain(`Delivery · ${CAUSE_LINE["review_failed"]!.line}`);
    const waiting = rowOf({ pull_request: null, issues: [{ id: "I1", title: "The goal" }, { id: "I2", title: "Another" }, { id: "I3", title: "A third" }], tasks: 3 });
    expect(waiting).toContain('href="#/issues/I1"');
    expect(textOf(waiting)).toContain("The goal and 2 more");
    expect(textOf(waiting)).toContain(`Delivery · Not in a pull request yet · ${CAUSE_LINE["review_failed"]!.line}`);
    for (const html of [pullRequest, waiting]) expect(html).not.toMatch(/feature|feat\/one/i);
  });

  test("a decision that waits for the user is a row that says so in words, links to its issue page and is counted", () => {
    const html = renderToStaticMarkup(createElement(NeedsAttention, { q: { data: [entry("task", "task_failed", "T1"), { ...entry("issue", "decision_waits", "I9"), resolved_by: "the user's decision" }], error: null } }));
    const row = html.slice(html.indexOf('data-attention="decision_waits"'));
    expect(row).toContain('href="#/issues/I9"');
    expect(textOf(html)).toContain("decision waits for you");
    expect(row).toContain("issue I9");
    expect(row).toContain("<svg");
    expect(textOf(html)).toMatch(/Needs Attention\s*2/);
  });

  test("every cause has one short line in plain words, with no tool's name and nothing of the engine's text", () => {
    expect(Object.keys(CAUSE_LINE).toSorted()).toEqual([...EXCEPTION_CAUSES, "decision_waits"].toSorted());
    for (const [cause, { line, needsYou }] of Object.entries(CAUSE_LINE)) {
      const html = renderToStaticMarkup(createElement(NeedsAttention, { q: { data: [{ ...entry("issue", cause, "I1"), resolved_by: "task_start for the user's fix" }], error: null } }));
      expect(textOf(html)).toContain(`Issue · ${line}`);
      expect(html).not.toMatch(/task_start|the user/);
      expect({ line, short: line.length <= 60, plain: !/_|\btool\b|the user/.test(line) }).toEqual({ line, short: true, plain: true });
      expect({ line, actor: /open the issue/.test(line) }).toEqual({ line, actor: needsYou });
      if (!needsYou) expect(line).toContain("the planner");
    }
  });

  test("an item with several causes is one row with a chip for each, the line of the one that needs the reader and the newest time", () => {
    const [older, newer] = ["2026-12-20T10:00:00.000Z", "2026-12-22T10:00:00.000Z"];
    const data = [{ ...entry("issue", "outcomes_missing", "I1"), at: newer }, entry("issue", "close_missed", "I2"), { ...entry("issue", "decision_waits", "I1"), at: older }, { ...entry("issue", "decision_waits", "I1"), at: null, revision: "r2" }];
    const html = renderToStaticMarkup(createElement(NeedsAttention, { q: { data, error: null } }));
    expect([...html.matchAll(/data-attention="([^"]*)"/g)].map((m) => m[1])).toEqual(["outcomes_missing decision_waits", "close_missed"]);
    expect(textOf(html)).toMatch(/Needs Attention\s*2/);
    const row = html.slice(html.indexOf('data-attention="outcomes'), html.indexOf('data-attention="close'));
    expect(row.match(/data-status-tone/g)).toHaveLength(2);
    expect(textOf(row)).toContain(CAUSE_LINE["decision_waits"]!.line);
    expect(textOf(row)).not.toContain(CAUSE_LINE["outcomes_missing"]!.line);
    expect(row.match(/<time/g)).toHaveLength(1);
    expect(row).toContain(newer);
  });

  test("says in words that nothing needs attention, rather than disappearing", () => {
    const html = renderToStaticMarkup(createElement(NeedsAttention, { q: { data: [], error: null } }));
    expect(textOf(html)).toContain("Needs Attention");
    expect(textOf(html)).toContain("Nothing Needs Attention");
  });
});

const NOW = Date.parse("2026-12-21T12:00:00.000Z");
// Live activity's clock is the wall clock, so its runs are timed from the wall clock too.
const run = (id: string, running: boolean, extra: Record<string, unknown> = {}): Run => {
  const now = Date.now();
  return {
    id,
    running,
    role: "worker",
    task_id: `task-${id}`,
    task_title: `Task ${id}`,
    host: "claude-code",
    model: "opus",
    maker: "Anthropic",
    api: null,
    started_at: new Date(now - 125_000).toISOString(),
    ended_at: running ? null : new Date(now - 60_000).toISOString(),
    outcome: running ? null : "finished",
    ...extra,
  };
};

describe("Live activity", () => {
  test("a running row has the running badge, its model's maker's logo, its role, linked task and model, and an elapsed time", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("a", true), run("b", false)], error: null } }));
    expect(html).toContain('href="#/tasks/task-a"');
    expect(html).toContain('<span role="img" aria-label="Anthropic" title="Anthropic" data-maker-logo="Anthropic"');
    expect(html).toContain(">opus</span>");
    expect(html).not.toContain("data-app-logo");
    expect(textOf(html)).not.toMatch(/claude/i);
    expect(html).toContain('data-status-tone="run"');
    expect(html).toContain('class="sr-only">running for 2 minutes<');
    expect(textOf(html)).toContain("finished");
    expect(textOf(html)).toContain("ended");
  });

  test("a run billed by the API says which after its model and is marked on its chip, and its title does not", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("f", true, { model: "anthropic/claude-opus-5-6", billed_as: "api", api: "OpenRouter API" })], error: null } }));
    expect(textOf(html, "|")).toContain("|anthropic/claude-opus-5-6 · OpenRouter API|");
    expect(textOf(html).split("API")).toHaveLength(2);
    expect(html).toContain('aria-label="Anthropic, billed by the API"');
    expect(html.split("data-api-mark")).toHaveLength(2);
    expect(renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("g", true)], error: null } }))).not.toMatch(/API|data-api-mark/);
  });

  test("a run whose model is not reported yet shows the requested one by itself", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("d", true, { model: null, requested_model: "sonnet" })], error: null } }));
    expect(textOf(html, "|")).toContain("|sonnet|");
  });

  test("a row is its large logo, then its role and work over its model, effort and API, then its status above its time", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("h", true, { effort: "high", api: "Anthropic API" })], error: null } }));
    const row = html.slice(html.indexOf("data-run="));
    expect(row).toMatch(/^[^>]*><span [^>]*data-maker-logo="Anthropic" class="[^"]*size-10/);
    const places = ["data-maker-logo", ">worker<", ">Task h<", ">opus · high effort · Anthropic API<", "data-status-tone", "running for"].map((part) => row.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(row).toContain("sm:flex-col sm:items-end");
  });

  test("a run with no host or model shows neither, and a run on no task says so", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("c", false, { host: null, model: null, task_id: null, task_title: null })], error: null } }));
    expect(textOf(html)).not.toContain(" · opus");
    expect(textOf(html)).toContain("no task");
  });

  test("a review of a whole branch says how many tasks it covers and links to their pull request, or to their first issue while they are in none", () => {
    const shown = (delivery: unknown) => renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("r", true, { role: "reviewer", task_id: null, task_title: null, delivery })], error: null } }));
    const inOne = shown({ pull_request: { id: "P1", title: "Dashboard work", url: "https://github.com/o/r/pull/7" }, issues: [], tasks: 2 });
    expect(textOf(inOne)).toContain("review covering 2 tasks in Dashboard work");
    expect(inOne).toContain('href="#/pulls/P1"');
    const inNone = shown({ pull_request: null, issues: [{ id: "I1", title: "The goal" }], tasks: 1 });
    expect(textOf(inNone)).toContain("review covering 1 task for The goal · Not in a pull request yet");
    for (const html of [inOne, inNone]) expect(textOf(html)).not.toContain("no task");
  });

  test("a run on no task that judged one names that task's issue, and no row names a feature branch", () => {
    const html = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [run("e", true, { task_id: null, task_title: null, issue_id: "I1", issue_title: "The issue", feature_id: "F1", feature_name: "feat/x" })], error: null } }));
    expect(html).toContain('href="#/issues/I1"');
    expect(textOf(html)).toContain("The issue");
    expect(html).not.toContain("feat/x");
  });

  describe("an open run's state", () => {
    const MINUTE = 60_000;
    const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE - 5_000).toISOString();
    const liveRun = (id: string, extra: Partial<LiveRun> = {}): LiveRun => ({
      id, session_id: null, role: "worker", host: "claude-code", model: "opus", requested_model: null, effort: null, task_id: `task-${id}`, task_title: `Task ${id}`, issue_id: null, issue_title: null,
      started_at: ago(67), stalled: false, stalled_at: ago(-30), last_event_at: ago(3), author_session: null, maker: "Anthropic", billed_as: "subscription", api: null, ran_another_model: false, ...extra,
    });
    const shown = (row: Run, runs: LiveRun[]) => renderToStaticMarkup(createElement(LiveActivity, { runs, q: { data: [row], error: null } }));

    test.each([
      ["held by the stale rule when the page read it", { stalled: true, stalled_at: null, last_event_at: ago(42) }, "No event for 42 min"],
      ["whose stalled_at has passed since the read", { stalled: false, stalled_at: ago(1), last_event_at: ago(31) }, "No event for 31 min"],
    ])("a run %s has the Live page's words and no mark of a working row, and keeps its elapsed time", (_, extra, words) => {
      const html = shown(run("a", true), [liveRun("other"), liveRun("a", extra)]);
      expect(textOf(html)).toContain(words);
      expect(html).toContain('data-status-tone="warn"');
      expect(html).not.toContain('data-status-tone="run"');
      expect(html).not.toContain('data-running="true"');
      expect(html).toContain("running for 2 minutes<");
    });

    test.each([
      ["a working run", [liveRun("a")]],
      ["a running row with no open run of its id", [liveRun("other", { stalled: true })]],
    ])("%s shows running", (_, runs) => {
      const html = shown(run("a", true), runs);
      expect(html).toBe(shown(run("a", true), []));
      expect(html).toContain('data-status-tone="run"');
      expect(html).toContain('data-running="true"');
      expect(textOf(html)).not.toContain("No event");
    });

    test("an ended run keeps its outcome, though the open runs still hold it as stalled", () => {
      const html = shown(run("a", false), [liveRun("a", { stalled: true })]);
      expect(textOf(html)).toContain("finished");
      expect(textOf(html)).not.toContain("No event");
    });
  });

  test("says in words when the record has no run", () => {
    expect(textOf(renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [], error: null } })))).toContain("No Agent Runs Yet");
  });
});

describe("the elapsed time", () => {
  test("is HH:MM with no seconds, hours padded to two digits and growing past 99", () => {
    expect(elapsed.elapsedText(0)).toBe("00:00");
    expect(elapsed.elapsedText(59)).toBe("00:00");
    expect(elapsed.elapsedText(125)).toBe("00:02");
    expect(elapsed.elapsedText(3599)).toBe("00:59");
    expect(elapsed.elapsedText(3600)).toBe("01:00");
    expect(elapsed.elapsedText(4020)).toBe("01:07");
    expect(elapsed.elapsedText(360_000)).toBe("100:00");
  });

  test("says the same hours and minutes in words for assistive technology", () => {
    expect(elapsed.elapsedWords(30)).toBe("0 minutes");
    expect(elapsed.elapsedWords(65)).toBe("1 minute");
    expect(elapsed.elapsedWords(125)).toBe("2 minutes");
    expect(elapsed.elapsedWords(4020)).toBe("1 hour 7 minutes");
    expect(elapsed.elapsedWords(360_000)).toBe("100 hours 0 minutes");
  });

  test("counts whole seconds from the start in the browser's clock, never below zero", () => {
    expect(elapsed.elapsedSeconds("2026-12-21T11:59:00.000Z", NOW)).toBe(60);
    expect(elapsed.elapsedSeconds("2026-12-21T12:00:05.000Z", NOW)).toBe(0);
    expect(elapsed.elapsedSeconds("not a time", NOW)).toBe(0);
    expect(elapsed.elapsedSeconds(null, NOW)).toBe(0);
  });

  test("slides on digits one ch wide, hours and minutes only, in Live activity's rows", () => {
    for (const [seconds, text, words] of [
      [125, "00:02", "2 minutes"],
      [4020, "01:07", "1 hour 7 minutes"],
      [360_000, "100:00", "100 hours 0 minutes"],
    ] as const) {
      const started = new Date(NOW - seconds * 1000).toISOString();
      const html = renderToStaticMarkup(createElement(Elapsed, { since: started, now: NOW }));
      expect(html.match(DIGIT)?.length).toBe(text.length - 1);
      expect(html).toContain("tabular-nums");
      expect(html).toContain(`running for ${words}`);
      expect(elapsed.elapsedText(seconds)).toBe(text);
      const row = renderToStaticMarkup(createElement(LiveActivity, { runs: [], q: { data: [{ ...run("t", true), started_at: new Date(Date.now() - seconds * 1000).toISOString() }], error: null } }));
      expect(row).toContain(`running for ${words}<`);
    }
  });
});

describe("the signals' line", () => {
  type Signals = { data?: InsightSignals; error: Error | null; refetch: () => void };
  let SignalsLineOf: ComponentType<{ q: Signals }>;
  let SignalsBody: ComponentType<Record<string, unknown>>;
  let signalsModel: (read: InsightSignals) => Record<string, unknown>;
  beforeAll(async () => {
    const insights = path.join(WEB, "views", "insights");
    ({ SignalsLineOf } = await import(path.join(insights, "OverviewCards.tsx")));
    ({ SignalsBody } = await import(path.join(insights, "SignalsCard.tsx")));
    ({ signalsModel } = await import(path.join(insights, "signals.ts")));
  });

  const value = { value: 0.5, basis: 50, interval: { low: 0.4, high: 0.6 } };
  const read = (states: Partial<Record<SignalKey, SignalState>>, others: SignalState = "steady"): InsightSignals => ({
    signals: SIGNALS.map((measure) => ({ ...measure, latest: value, usual: value, state: states[measure.key] ?? others, since: null, ids: [], needed: 50, course: [] })),
    split: null,
    waiting: 0,
  });
  const line = (q: Partial<Signals>) => renderToStaticMarkup(createElement(SignalsLineOf, { q: { error: null, refetch: () => undefined, ...q } }));
  const iconOf = (html: string) => /<path d="([^"]*)"/.exec(html)![1];
  const headlineOf = (html: string) => {
    const [, tone, words] = /data-signals-headline="([^"]*)"[^>]*>([^<]*)</.exec(html)!;
    return { tone, words, icon: iconOf(html) };
  };

  test.each([
    ["steady", read({}), "Steady. Nothing is worse than usual."],
    ["may_be_worse", read({ tasksReopened: "may_be_worse" }), "Worth a look. Tasks may be reopened more often than usual."],
    ["worse", read({ firstCheckPassed: "worse" }), "Something is wrong. Tasks pass their first check less often than usual."],
    ["too_little", read({}, "too_little"), "Too little data to say yet."],
  ] as const)("%s: Summary's own sentence and icon, as one link to Summary", (tone, data, words) => {
    const html = line({ data });
    expect(headlineOf(html)).toMatchObject({ tone, words });
    expect(headlineOf(html)).toEqual(headlineOf(renderToStaticMarkup(createElement(SignalsBody, signalsModel(data)))));
    expect([...html.matchAll(/<a href="([^"]*)"/g)].map(([, href]) => href)).toEqual(["#/insights/summary"]);
    expect(html).toContain('data-hover-highlight-host=""');
  });

  test("each state that needs a look has an icon of its own, so that no state is told by colour alone", () => {
    const icons = [read({}), read({ tasksReopened: "may_be_worse" }), read({ tasksReopened: "worse" }), read({}, "too_little")].map((data) => iconOf(line({ data })));
    expect(new Set(icons).size).toBe(icons.length);
  });

  test("says that it loads, and once the read fails why, with a button to read again", () => {
    expect(textOf(line({}))).toContain("Loading…");
    const failed = line({ error: new Error("the record is locked") });
    expect(failed).toMatch(/role="alert"/);
    expect(textOf(failed)).toContain("the record is locked");
    expect(textOf(failed)).toContain("Retry");
    expect(failed).not.toContain("data-signals-headline");
  });
});

describe("the Overview's layout", () => {
  test("has the signals' line under the totals, and no chart of tokens", async () => {
    const { Overview } = await import(path.join(WEB, "views", "overview", "Overview.tsx"));
    const none = { data: [], error: null };
    const summary = { issues: { open: 1, closed: 0 }, tasks_by_state: [{ state: "done", count: 1 }], tasks_in_no_pull_request: 0, open_runs: 0, recent_runs: [] };
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(Overview, { summary, runs: [], issues: none, attention: none, activity: none })));
    const places = ['aria-label="Totals"', "data-signals-line", "data-card-columns"].map((part) => html.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    const columns = html.slice(places[2], html.indexOf("Recent Agent Runs"));
    expect([...columns.matchAll(/<header[^]*?<h[23][^>]*>([^<]*)</g)].map(([, title]) => title)).toEqual(["Needs Attention", "Live Activity", "Closed tasks", "Open Issues", "Tasks by State"]);
    expect([...columns.matchAll(/data-card-side="(\w+)"/g)].map(([, side]) => side)).toEqual(["left", "left", "right"]);
    expect(html).not.toMatch(/tokens over time/i);
  });

  test("Tasks by State's rows share their columns, with the counts at the right of theirs", () => {
    const html = renderToStaticMarkup(createElement(TasksByStatus, { rows: [{ state: "done", count: 1180 }, { state: "failed", count: 3 }] }));
    expect(html.match(/grid-cols-\[/g)).toHaveLength(1);
    expect(html.match(/data-state="[^"]*"[^>]*class="[^"]*col-span-full grid grid-cols-subgrid/g)).toHaveLength(2);
    expect(html.match(/class="flex justify-self-end"/g)).toHaveLength(2);
  });

  test("Open Issues has its link in the head, in the look Tasks by State's has", () => {
    const linkOf = (html: string) => /<a href="[^"]*" class="([^"]*)">View All/.exec(/<header[^]*?<\/header>/.exec(html)![0])?.[1];
    const issues = renderToStaticMarkup(createElement(OpenIssues, { q: { data: [], error: null } }));
    expect(linkOf(issues)).toBeDefined();
    expect(linkOf(issues)).toBe(linkOf(renderToStaticMarkup(createElement(TasksByStatus, { rows: [] })))!);
    expect(issues.match(/View All Issues/g)).toHaveLength(1);
  });

  test("Open Issues gives each issue the Issues page's circle, named by its status and priority", async () => {
    const { IssueStatusCircle } = await import(path.join(WEB, "views", "issues", "index.ts"));
    const issues = [
      { id: "I1", title: "One", state: "open", status: "in_progress", status_category: "started", priority: "urgent", updated_at: "2026-12-21T12:00:00.000Z" },
      { id: "I2", title: "Two", state: "open", status: "todo", status_category: "planned", priority: "low", updated_at: "2026-12-21T11:00:00.000Z" },
      { id: "I3", title: "Three", state: "open", status: null, status_category: null, priority: null, updated_at: "2026-12-21T10:00:00.000Z" },
    ];
    const html = renderToStaticMarkup(createElement(OpenIssues, { q: { data: issues, error: null } }));
    const circles = html.split('data-issue="').slice(1).map((row) => /<span[^>]*role="img"[^]*?<\/svg><\/span>/.exec(row)![0]);
    expect(circles).toEqual(issues.map((issue) => renderToStaticMarkup(createElement(IssueStatusCircle, { issue }))));
    expect(new Set(circles.map((circle) => /<svg[^]*<\/svg>/.exec(circle)![0])).size).toBe(3);
    expect(circles.map((circle) => /aria-label="([^"]*)" title="\1"/.exec(circle)?.[1])).toEqual(["In progress, urgent priority", "Todo, low priority", "Open, no priority"]);
  });

  test("puts the two cards side by side above 860px and stacks them at 860px and narrower", () => {
    const source = readFileSync(path.join(WEB, "views", "overview", "Overview.tsx"), "utf8");
    const place = /<CardPlace side="left" data-overview-live="" className="([^"]+)">\s*<NeedsAttention[^>]*\/>\s*<LiveActivity/.exec(source);
    expect(place?.[1]).toBe("max-[861px]:*:col-span-full");
  });
});
