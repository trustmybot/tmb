// A task's timeline: which reviews the task's read answers, the order and numbers of its entries,
// and what the page says of each in words and icons.
import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { textOf } from "./html-text.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { foldTask } from "./record-fixtures.ts";

setDefaultTimeout(30_000);

type Row = Record<string, unknown>;
type Detail = { task: Row; runs: Row[]; reviews: Row[]; check_runs: Row[]; failed_checks: Row[]; fixes: Row[] };
type Entry = { kind: string; id: string; number?: number; startedAt: string; endedAt: string | null };

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const TASKS = path.join(REPO_ROOT, "src", "dashboard", "web", "views", "tasks");
const { taskTimeline } = (await import(path.join(TASKS, "timeline.ts"))) as { taskTimeline(detail: Detail): Entry[] };
const { TaskPage } = await import(path.join(TASKS, "TaskPage.tsx"));
const { TimelineSection } = await import(path.join(TASKS, "TimelineSection.tsx"));

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const at = (time: string) => `2026-01-01T${time}:00.000Z`;

const run = (id: string, start: string, end: string | null, more: Row = {}): Row => ({
  id,
  role: "worker",
  started_at: at(start),
  ended_at: end && at(end),
  outcome: end && "finished",
  created_by: { kind: "agent", role: "worker", host: "claude-code" },
  ...more,
});
const reviewer = (id: string, start: string, end: string | null) => run(id, start, end, { role: "reviewer", host: "codex", model: "gpt-x", maker: "OpenAI" });
const review = (id: string, made: string, by: Row | null, more: Row = {}): Row => ({ id, verdict: "pass", findings: [], feature_id: "f", task_id: null, commit_sha: COMMIT, carried_from: null, shared_with: 3, created_at: at(made), run: by, ...more });
const check = (id: string, start: string, result: string, statuses: string[] = []): Row => ({
  id,
  started_at: at(start),
  ended_at: at(start),
  result,
  commit_sha: COMMIT,
  commands: statuses.map((status) => ({ command: "bun test", status, exitCode: 0, startedAt: null, endedAt: null, outputTail: `${status} output` })),
});
const detail = (parts: Partial<Detail>): Detail => ({ task: { id: "t1" }, runs: [], reviews: [], check_runs: [], failed_checks: [], fixes: [], ...parts });
const failedCheck = (id: string, ended: string | null, more: Row = {}): Row => ({ id, name: "test (linux)", url: `https://ci.example/${id}`, ran_on: "pull_request", branch: null, pull_request_id: "p12", pull_request_url: "https://github.com/o/r/pull/12", pull_requests: [{ id: "p12", url: "https://github.com/o/r/pull/12", head_commit: COMMIT }], head_commit: COMMIT, commit_url: null, ended_at: ended && at(ended), recorded_at: at("23:00"), ending: "open", may_come_from: [{ id: "t1", title: "This task" }], fixed_by: [], ...more });
const named = (entries: Entry[]) => entries.map((e) => (e.number === undefined ? `${e.kind} ${e.id}` : `${e.kind} ${e.number}`));

describe("the order and numbers of a task's timeline", () => {
  test("runs oldest first, whatever order the reads answer in, with work and reviews numbered apart and checks between", () => {
    const entries = taskTimeline(
      detail({
        runs: [run("w2", "12:00", null), run("w1", "10:00", "10:30")],
        reviews: [review("v2", "13:10", reviewer("r2", "13:00", "13:20")), review("v1", "11:10", reviewer("r1", "11:00", "11:20"))],
        check_runs: [check("c2", "12:30", "passed"), check("c1", "10:20", "failed")],
      }),
    );
    expect(named(entries)).toEqual(["work 1", "check c1", "review 1", "work 2", "check c2", "review 2"]);
  });

  test("times a review by its reviewer's run, and by when it was recorded with no run or when a rebase carried it", () => {
    const by = reviewer("r1", "11:00", "11:20");
    const [ran, noRun, carried] = taskTimeline(detail({ reviews: [review("v1", "11:10", by), review("v2", "12:00", null), review("v3", "13:00", by, { carried_from: "v1" })] }));
    expect(ran).toMatchObject({ startedAt: at("11:00"), endedAt: at("11:20") });
    expect(noRun).toMatchObject({ startedAt: at("12:00"), endedAt: null });
    expect(carried).toMatchObject({ startedAt: at("13:00"), endedAt: null });
  });

  test("keeps two reviews of one reviewer run in the order they were made", () => {
    const by = reviewer("r1", "11:00", "11:20");
    expect(taskTimeline(detail({ reviews: [review("v2", "11:15", by), review("v1", "11:10", by)] })).map((e) => [e.id, e.number])).toEqual([["v1", 1], ["v2", 2]]);
  });

  test("lists a reviewer's run on the task by itself only when no review shown came from it", () => {
    const wrote = reviewer("r1", "11:00", "11:20");
    const wroteNone = reviewer("r2", "12:00", "12:20");
    expect(named(taskTimeline(detail({ runs: [wroteNone, wrote], reviews: [review("v1", "11:10", wrote)] })))).toEqual(["review 1", "run r2"]);
  });

  test("places a failed remote check by its end, so after the review that passed its commit, and by when it was recorded with none", () => {
    const parts = { reviews: [review("v1", "11:10", reviewer("r1", "11:00", "11:20"))], check_runs: [check("c1", "10:20", "passed")], failed_checks: [failedCheck("f2", null), failedCheck("f1", "11:30")] };
    expect(named(taskTimeline(detail(parts)))).toEqual(["check c1", "review 1", "remote_check f1", "remote_check f2"]);
  });

  test("gives a panel report no number, so the reviews beside it keep theirs", () => {
    const by = (n: number) => reviewer(`r${n}`, `1${n}:00`, `1${n}:20`);
    const entries = taskTimeline(detail({ reviews: [review("v1", "11:10", by(1), { verdict: "panel" }), review("v2", "12:10", by(2), { verdict: "panel" }), review("v3", "13:10", by(3))] }));
    expect(named(entries)).toEqual(["panel_report v1", "panel_report v2", "review 1"]);
  });

  test("is one entry for a single run and empty for a task with none", () => {
    expect(named(taskTimeline(detail({ runs: [run("w1", "10:00", null)] })))).toEqual(["work 1"]);
    expect(taskTimeline(detail({}))).toEqual([]);
  });
});

describe("the Runs & Gates container", () => {
  const html = (parts: Partial<Detail>) => renderToStaticMarkup(createElement(TimelineSection, { detail: detail(parts) }));
  const icon = (markup: string) => /<svg[^>]*class="octicon (octicon-[\w-]+) shrink-0 text-\(--tone-text\)/.exec(markup)?.[1];

  test("is headed by its name and by how many entries it has, its tokens, its amount and how long its agents took, a run counted once however many entries show it", () => {
    const [wrote, worked] = [reviewer("r1", "11:00", "11:20"), run("w1", "10:00", "10:30")];
    const totals = { tokens: { total: 1_500_000, runs: 2, notMeasured: 0 }, amount: { totals: [{ currency: "USD", low: 4.85, high: 4.85 }], partial: false, runs: 2, priced: 2, estimates: 0 } };
    const markup = html({ task: { id: "t1", ...totals }, runs: [worked, wrote, run("w2", "12:00", null)], reviews: [review("v1", "11:10", wrote), review("v2", "11:15", wrote)], check_runs: [check("c1", "10:20", "passed", ["passed"])] });
    expect(markup).toMatch(/<h3[^>]*>Runs &amp; Gates<\/h3>/);
    const total = textOf(/<span data-total="true"[^>]*>(.*?)<\/span><\/div>/s.exec(markup)![1]!);
    expect(total.replaceAll("\u00a0", " ").trim()).toBe("5 entries · 1.5M tokens · USD 4.85  · agents took 50 min");
    expect(html({})).not.toContain("agents took");
  });

  test("says so in words when nothing is recorded", () => {
    expect(html({})).toContain("No work, review or check run is recorded for this task yet.");
  });

  test("tells a failed review from a passed one by word and icon, with its findings to open", () => {
    const findings = [{ text: "It drops the last row.", blocking: true }, { text: "Names read well.", blocking: false }];
    const failed = html({ reviews: [review("v1", "11:10", reviewer("r1", "11:00", "11:20"), { verdict: "fail", findings })] });
    const passed = html({ reviews: [review("v1", "11:10", null)] });
    for (const text of ["Review 1", "failed", "2 findings, 1 blocking", "Blocking", "It drops the last row.", "Not blocking", 'data-maker-logo="OpenAI"', "gpt-x", "took 20 min"]) expect(failed).toContain(text);
    expect(failed).toContain("#/runs?q=r1");
    expect(passed).toContain("passed");
    expect(passed).toContain("No findings.");
    expect(icon(failed)).toBeDefined();
    expect(icon(failed)).not.toBe(icon(passed));
  });

  test("labels a panel report as one, with its findings and model, and never as a pass or a fail", () => {
    const findings = [{ text: "It drops the last row.", blocking: true }];
    const report = html({ reviews: [review("v1", "11:10", reviewer("r1", "11:00", "11:20"), { verdict: "panel", findings })] });
    for (const text of ["Panel report", "1 finding, 1 blocking", "It drops the last row.", 'data-maker-logo="OpenAI"', "gpt-x"]) expect(report).toContain(text);
    const answered = [{ text: "Found by codex, gpt: slow. Answer: holds: measured", blocking: false, answers: { review: "v0", note: "holds: measured" } }];
    expect(html({ reviews: [review("v2", "11:10", reviewer("r2", "11:00", "11:20"), { verdict: "panel", findings: answered })] })).toContain("Panel answer");
    const summary = report.slice(0, report.indexOf("</summary>"));
    for (const text of ["Review 1", "passed", "failed"]) expect(summary).not.toContain(text);
  });

  const session = { address: null, host: "claude-code", name: "Dashboard", started_at: at("08:00"), told_by: "name", billed_as: "not_recorded", api: null };
  const planner = { kind: "agent", role: "planner", host: "claude-code" };
  const LOGO_CHIP = '<span role="img" aria-label="Claude Code" title="Claude Code" data-app-logo="claude-code" class="[^"]*size-10';

  test("draws the planner's app on its ruling on a panel, with its session's name, and on any other review the maker of its reviewer's model, or a question mark with no run", () => {
    const UNKNOWN = '<span role="img" aria-label="Model not recorded" title="Model not recorded"';
    const by = (more: Row, run: Row | null = null) => html({ reviews: [review("v1", "11:10", run, more)] });
    for (const [author_session, name] of [[session, "Dashboard"], [null, "Planner"]] as const) {
      const ruling = by({ created_by: planner, author: "planner", author_session });
      expect(ruling).toMatch(new RegExp(LOGO_CHIP));
      expect(textOf(ruling)).toContain(`by ${name}`);
      expect(ruling).not.toContain(UNKNOWN);
    }
    expect(by({ created_by: { ...planner, role: "reviewer" }, author: "reviewer", author_session: null })).toContain(UNKNOWN);
    expect(by({})).toContain(UNKNOWN);
    expect(by({}, reviewer("r1", "11:00", "11:20"))).toContain('<span role="img" aria-label="OpenAI" title="OpenAI"');
  });

  test("a planner's run on the task is by its session, or by Planner with none, and a subagent's by its role beside its model's maker's logo", () => {
    const ran = (more: Row) => html({ runs: [run("r1", "10:00", "10:30", more)] });
    for (const [author_session, name] of [[session, "Dashboard"], [null, "Planner"]] as const) {
      const markup = ran({ role: "planner", created_by: planner, author_session });
      expect(textOf(markup)).toContain(`Run by ${name}`);
      expect(markup).toMatch(new RegExp(LOGO_CHIP));
    }
    const auditor = ran({ role: "auditor", host: "codex", model: "gpt-x", maker: "OpenAI", billed_as: "api", api: "OpenAI API" });
    expect(textOf(auditor)).toContain("Run by the auditor");
    expect(textOf(auditor)).toContain("gpt-x · OpenAI API · ");
    expect(auditor).toMatch(/<span role="img" aria-label="OpenAI, billed by the API"[^>]* class="[^"]*size-10/);
  });

  test("marks a review of several tasks with how many tasks share it, and not so a review of the task", () => {
    expect(html({ reviews: [review("v1", "11:10", null)] })).toContain("review covering 3 tasks");
    expect(html({ reviews: [review("v1", "11:10", null, { shared_with: 1 })] })).toContain("review covering 1 task<");
    expect(html({ reviews: [review("v1", "11:10", null, { feature_id: null, task_id: "t", shared_with: null })] })).not.toContain("review covering");
  });

  test("tells a failed check from a passed one by word and icon, and keeps its commands' output and its link", () => {
    const failed = html({ check_runs: [check("c1", "10:20", "failed", ["passed", "failed"])] });
    const passed = html({ check_runs: [check("c1", "10:20", "passed", ["passed"])] });
    for (const text of ["Check run", "failed", "1 of 2 commands failed", "failed output", "#/runs?q=c1"]) expect(failed).toContain(text);
    expect(passed).toContain("1 command");
    expect(passed).not.toContain("failed");
    expect(icon(failed)).not.toBe(icon(passed));
  });

  test("draws every kind of entry at one marker, icon and row size, and tells a check run apart by its own icon and words", () => {
    const parts: Partial<Detail>[] = [
      { runs: [run("w1", "10:00", "10:30")] },
      { reviews: [review("v1", "11:10", null)] },
      { check_runs: [check("c1", "10:20", "passed", ["passed"])] },
      { runs: [reviewer("r1", "11:00", "11:20")] },
    ];
    const drawn = parts.map((part) => {
      const markup = html(part);
      const [, tile, svg, icon] = /<li[^>]*><div[^>]*><span[^>]*class="([^"]*)"[^>]*>(<svg[^>]*>)(.*?)<\/svg>/.exec(markup)!;
      const sizes = (classes: string) => classes.split(" ").filter((c) => /^(size|h|w|text-(xs|sm)|p[xy]?|gap|rounded)\b/.test(c)).sort();
      return {
        size: { tile: sizes(tile!), icon: [/ width="(\d+)"/.exec(svg!)![1], / height="(\d+)"/.exec(svg!)![1]], row: /<summary\b[^>]*? class="([^"]*)"/.exec(markup)![1] },
        icon,
        words: markup,
      };
    });
    const [work, reviewed, checked, reviewerRun] = drawn;
    expect(work!.size.tile).toContain("size-10");
    for (const other of [reviewed, checked, reviewerRun]) expect(other!.size).toEqual(work!.size);
    expect(checked!.words).toContain("Check run");
    for (const other of [work, reviewed]) {
      expect(other!.icon).not.toBe(checked!.icon);
      expect(other!.words).not.toContain("Check run");
    }
  });

  test("shows a worker run's facts and link, and running with no length while it has no end", () => {
    const done = html({ runs: [run("w1", "10:00", "10:30", { model: "opus", maker: "Anthropic", requested_model: "best", runner: "tmb-worker", tool_calls: 7, outcome: "stopped", stop_cause: "max_turns", usage: { total: 48_563, kinds: [{ kind: "input", tokens: 1_200 }, { kind: "cache read", tokens: 47_363 }] } })] });
    for (const text of ["Work 1", "stopped", "max turns", 'data-maker-logo="Anthropic"', "opus", "took 30 min", "tmb-worker", "Tool calls", "#/runs?q=w1"]) expect(done).toContain(text);
    expect(done).not.toMatch(/asked|best/);
    const open = html({ runs: [run("w1", "10:00", null)] });
    expect(open).toContain("running");
    expect(open).not.toContain("took");
    expect(html({ runs: [run("w1", "10:00", null, { model: null, requested_model: "sonnet" })] })).toMatch(/\bsonnet\b/);
  });
});

describe("a failed remote check on a task's page", () => {
  const words = (markup: string) => markup.replaceAll(/<[^>]*>/g, "|").replaceAll(/\|+/g, "|");
  const others = [{ id: "t2", title: "Second task" }, { id: "t3", title: "Third task" }];
  const timeline = (more: Row) => renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ failed_checks: [failedCheck("f1", "11:30", more)] }) }));
  const page = (fixes: Row[]) => renderToStaticMarkup(createElement(TaskPage, { detail: detail({ fixes }) }));

  test("shows on the timeline its name, link, how it ended and the other tasks it may also come from, never one cause", () => {
    const markup = timeline({ ending: "fixed", may_come_from: [{ id: "t1", title: "This task" }, ...others] });
    const text = words(markup);
    for (const part of ["|Failed remote check|test (linux)|", "|fixed|", "may come from this task or 2 others", "|May Also Come From|Second task|Third task|"]) expect(text).toContain(part);
    for (const href of ["https://ci.example/f1", "#/pulls/p12", "#/tasks/t2", "#/tasks/t3"]) expect(markup).toContain(`href="${href}"`);
    expect(markup).not.toContain("#/tasks/t1");
    expect(text).not.toMatch(/cause|broke/i);
  });

  test("lists no other task when it may come from this one alone, and says when its ending is not known yet", () => {
    const text = words(timeline({ ending: null, url: null }));
    expect(text).toContain("may come from this task ·");
    expect(text).toContain("|not known yet|");
    expect(text).not.toContain("Also Come From");
  });

  test("shows on the timeline the time the check ended, and no Ended row for one whose end is not recorded", () => {
    const ended = renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ failed_checks: [failedCheck("f1", "11:30")] }) }));
    expect(words(ended)).toContain("|Ended|");
    expect(ended).toMatch(new RegExp(`Ended</dt><dd[^>]*><time dateTime="${at("11:30")}"[^>]*>[^<]+</time>`, "i"));
    const open = renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ failed_checks: [failedCheck("f1", null)] }) }));
    expect(words(open)).not.toContain("|Ended|");
    expect(open).not.toContain(at("11:30"));
  });

  test("a fix task's banner links each failed remote check to its pull request's page", () => {
    const markup = page([failedCheck("f1", "11:30"), failedCheck("f2", "11:40", { pull_request_id: "p13", pull_request_url: "https://github.com/o/r/pull/13" })]);
    const banners = markup.slice(0, markup.indexOf(">Spec<")).split("data-fixes-remote-check").slice(1);
    expect(banners.map((banner) => /<a\b[^>]*href="(#\/pulls\/[^"]*)"/.exec(banner)?.[1])).toEqual(["#/pulls/p12", "#/pulls/p13"]);
  });

  test("a failure on a base branch or in a merge queue names the branch, links the commit's page and its pull requests, and no pull request it ran on", () => {
    const tied = { pull_request_id: null, pull_request_url: null, branch: "dev", commit_url: `https://github.com/o/r/commit/${COMMIT}`, pull_requests: [12, 13].map((n) => ({ id: `p${n}`, url: `https://github.com/o/r/pull/${n}`, head_commit: null })) };
    for (const [ran_on, place, label] of [["base_branch", "dev", "Merged Since It Passed"], ["merge_queue", "the merge queue of dev", "Pull Requests in It"]] as const) {
      const failure = failedCheck("f1", "11:30", { ...tied, ran_on });
      const onTimeline = renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ failed_checks: [failure] }) }));
      for (const text of [`ran on ${place}`, label]) expect(words(onTimeline)).toContain(text);
      for (const href of [tied.commit_url, "#/pulls/p12", "#/pulls/p13"]) expect(onTimeline).toContain(`href="${href}"`);
      const banner = page([failure]).split("data-fixes-remote-check")[1]!;
      expect(banner).toContain(`on ${place} at `);
      expect(banner).toContain(`href="${tied.commit_url}"`);
    }
    // One that no pull request is tied to says so by leaving the row out.
    expect(words(renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ failed_checks: [failedCheck("f1", null, { ...tied, ran_on: "base_branch", pull_requests: [] })] }) })))).not.toContain("Merged Since");
  });

  test("a fix task's page names above its spec each check it fixes, how it ended and the tasks it may come from; another task's says nothing", () => {
    const markup = page([failedCheck("f1", "11:30", { ending: "merged_red", may_come_from: others })]);
    const text = words(markup);
    expect(text).toContain("|This task fixes a failed remote check:|test (linux)|");
    expect(text).toContain("|merged while failing|");
    expect(text).toContain("|It may come from any of 2 tasks|Second task|Third task|");
    for (const href of ["https://ci.example/f1", "#/tasks/t2", "#/tasks/t3"]) expect(markup).toContain(`href="${href}"`);
    expect(markup.indexOf("data-fixes-remote-check")).toBeLessThan(markup.indexOf(">Spec<"));
    expect(words(page([failedCheck("f1", "11:30", { may_come_from: [] })]))).not.toContain("may come from");
    expect(page([])).not.toContain("remote check");
  });
});

describe("the tokens on the timeline", () => {
  const usage = { total: 1_234_567, kinds: [{ kind: "input", tokens: 1_200 }, { kind: "output", tokens: 340 }, { kind: "cache read", tokens: 1_233_027 }] };
  const parts = (markup: string) => {
    const [summary, opened] = markup.split("</summary>");
    return { summary: summary!, opened: opened! };
  };
  const work = (more: Row) => parts(renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ runs: [run("w1", "10:00", "10:30", more)] }) })));
  const words = (markup: string) => markup.replaceAll(/<[^>]*>/g, "|").replaceAll(/\|+/g, "|");

  test("stand on the folded line of a worker's run and of a review, short with the exact count in the title", () => {
    const review1 = parts(renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ reviews: [review("v1", "11:10", { ...reviewer("r1", "11:00", "11:20"), usage })] }) })));
    for (const { summary } of [work({ usage }), review1]) {
      expect(summary).toContain('title="1,234,567 tokens"');
      expect(summary).toContain(">1.2M tokens<");
    }
  });

  test("opened, name each kind the record holds and their sum, and no kind it does not hold", () => {
    const { opened } = work({ usage });
    expect(words(opened)).toContain("|Tokens|Input|1.2k|Output|340|Cache read|1.2M|Total|1.2M|");
    expect(opened).not.toContain("Cache write");
    for (const exact of ["1,200 tokens", "340 tokens", "1,233,027 tokens", "1,234,567 tokens"]) expect(opened).toContain(`title="${exact}"`);
  });

  test("say not measured, never zero, for a run with none, and nothing for a check or a review with no run", () => {
    const { summary, opened } = work({ usage: null });
    expect(summary).toContain(">tokens not measured<");
    expect(words(opened)).toContain("|Tokens|not measured|");
    const without = renderToStaticMarkup(createElement(TimelineSection, { detail: detail({ reviews: [review("v1", "11:10", null)], check_runs: [check("c1", "10:20", "passed", ["passed"])] }) }));
    expect(without.toLowerCase()).not.toContain("tokens");
  });

  test("show no amount", () => {
    const { summary, opened } = work({ usage });
    expect(summary + opened).not.toMatch(/[$€£]|price|USD/i);
  });
});

describe("the reviews a task's read answers", () => {
  const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
  const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
  const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
  let record: TestRecord;
  let store: Store;
  let db: Database;
  let queries: RecordQueries;
  let issueId: string;

  beforeAll(() => {
    record = openRecord();
    ({ store } = record);
    issueId = store.createIssue(PLANNER, { title: "An issue" });
    db = new Database(record.path, { readonly: true });
    queries = new RecordQueries(db);
  });

  afterAll(() => {
    db.close();
    record.close();
  });

  const task = (featureId?: string) => store.appendTask(PLANNER, { issueId, title: "A task", state: "in_progress", kind: "code", ...(featureId === undefined ? {} : { featureId }) });
  const feature = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
  /** A task folded into the feature branch at `commitSha`, which becomes the branch's tip. */
  const folded = (featureId: string, commitSha: string) => foldTask(store, PLANNER, task(featureId), commitSha);
  const reviewed = (time: string, target: { taskId?: string; featureId?: string }, runId: string | null = null, commitSha = COMMIT) =>
    store.backdated(at(time), () => store.appendReview(REVIEWER, { ...target, commitSha, verdict: "fail", findings: [{ text: "Broken.", blocking: true }], runId }));
  const reviewsOf = (taskId: string) => queries.taskDetail(taskId)!.reviews as Row[];

  test("are its own and those of its branch at a commit that holds its work, not another branch's", () => {
    const branch = feature("feat/one");
    const taskId = folded(branch, "one-a");
    store.appendRun(WORKER, { taskId, role: "worker", startedAt: at("10:00") });
    const onBranch = reviewed("11:00", { featureId: branch }, null, "one-a");
    reviewed("11:30", { featureId: feature("feat/other") });
    const onTask = reviewed("12:00", { taskId });
    expect(reviewsOf(taskId).map((r) => r.id).sort()).toEqual([onBranch, onTask].sort());
  });

  test("leave out a branch review made before the task, whose commit does not hold the task's work, as its total does", () => {
    const branch = feature("feat/earlier");
    const first = folded(branch, "earlier-a");
    const before = reviewed("09:00", { featureId: branch }, store.appendRun(REVIEWER, { role: "reviewer", startedAt: at("08:50") }), "earlier-a");
    const later = folded(branch, "earlier-b");
    const unfolded = task(branch);
    expect(reviewsOf(first).map((r) => [r.id, r.shared_with])).toEqual([[before, 1]]);
    for (const id of [later, unfolded]) {
      expect(reviewsOf(id)).toEqual([]);
      expect((queries.taskDetail(id)!.task as Row).tokens).toMatchObject({ runs: 0 });
    }
    expect((queries.taskDetail(first)!.task as Row).tokens).toMatchObject({ runs: 1 });
    const after = reviewed("13:00", { featureId: branch }, null, "earlier-b");
    expect(reviewsOf(later).map((r) => [r.id, r.shared_with])).toEqual([[after, 2]]);
    expect(reviewsOf(first).map((r) => [r.id, r.shared_with])).toEqual([[before, 1], [after, 2]]);
  });

  test("keep every panel report of the branch, on a task the verdict review at its commit did not cover too", () => {
    const branch = feature("feat/panel");
    const first = folded(branch, "panel-a");
    const report = store.backdated(at("09:00"), () => store.appendReview(REVIEWER, { featureId: branch, commitSha: "panel-a", verdict: "panel", findings: [], runId: store.appendRun(REVIEWER, { role: "reviewer", startedAt: at("08:50") }) }));
    const verdict = reviewed("09:30", { featureId: branch }, null, "panel-a");
    const later = folded(branch, "panel-b");
    expect(reviewsOf(first).map((r) => [r.id, r.shared_with])).toEqual([[report, 2], [verdict, 1]]);
    expect(reviewsOf(later).map((r) => [r.id, r.shared_with])).toEqual([[report, 2]]);
    expect((queries.taskDetail(later)!.task as Row).tokens).toMatchObject({ runs: 1 });
  });

  test("say how many tasks each branch review covered, and none for a review of the task", () => {
    const branch = feature("feat/shared");
    const early = folded(branch, "shared-a");
    reviewed("11:00", { featureId: branch }, null, "shared-a");
    const late = folded(branch, "shared-b");
    task(branch);
    reviewed("13:00", { featureId: branch }, null, "shared-b");
    reviewed("14:00", { taskId: early });
    expect(reviewsOf(early).map((r) => r.shared_with)).toEqual([1, 2, null]);
    expect(reviewsOf(late).map((r) => r.shared_with)).toEqual([2]);
  });

  test("hold their findings and the reviewer's run", () => {
    const taskId = task();
    const runId = store.appendRun(REVIEWER, { role: "reviewer", startedAt: at("10:00"), requestedModel: "opus" });
    reviewed("10:30", { taskId }, runId);
    expect(reviewsOf(taskId)).toMatchObject([{ verdict: "fail", findings: [{ text: "Broken.", blocking: true }], run: { id: runId, role: "reviewer", model: null, requested_model: "opus" } }]);
  });

  test("hold the branch's while the task has no run, as its total does", () => {
    const branch = feature("feat/unstarted");
    const taskId = folded(branch, "unstarted-a");
    const onBranch = reviewed("11:00", { featureId: branch }, null, "unstarted-a");
    expect(reviewsOf(taskId).map((r) => r.id)).toEqual([onBranch]);
  });
});
