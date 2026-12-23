// What agent runs and tasks cost, from the amounts the record holds: the reads that turn a stored
// amount into totals, prices and reasons, and what Runs & Gates, Tasks and a task's page show of it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RecordQueries, type ShownAmount, type TaskAmountTotal } from "../../../src/dashboard/record/index.ts";
import { type Actor, type Amount, type AmountLine, openProjectStore, projectDbPath, type PublishedPrice, type Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

type Row = Record<string, unknown>;

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const WEB = path.join(REPO_ROOT, "src", "dashboard", "web");
const { TaskPage } = await import(path.join(WEB, "views", "tasks", "TaskPage.tsx"));
const { TASK_COLUMNS } = await import(path.join(WEB, "views", "tasks", "TasksView.tsx"));
const { RUN_LIST_COLUMNS, runsAndChecks } = await import(path.join(WEB, "views", "runs", "RunsView.tsx"));
const { AmountBreakdown } = await import(path.join(WEB, "shared", "amounts.tsx"));
const { DataTable } = await import(path.join(WEB, "shared", "DataTable.tsx"));

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "claude-code" };
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STARTED = "2026-12-22T10:00:00.000Z";

const price = (over: Partial<PublishedPrice>): PublishedPrice => ({
  vendor: "v", model: "opus", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 4, currency: "USD",
  validFrom: "2026-12-22T07:24:49.049Z", validFromBasis: "first_seen", fetchedAt: STARTED, source: "https://example.test/prices", ...over,
});
/** The rows get the ids 1 to 4, in this order. */
const PRICES = [
  price({}),
  price({ kind: "cache_write", cacheTtl: "1h", amount: 0.075 }),
  price({ kind: "output", tier: "fast", promptOver: 200_000, region: "us", amount: 20, validFrom: "2026-12-24T00:00:00Z" }),
  price({ model: "qwen", currency: "CNY", validFrom: "2026-12-01T00:00:00Z" }),
];

const line = (low: number, over: Partial<AmountLine> = {}): AmountLine => ({ model: "opus", day: "2026-12-22", currency: "USD", low, high: low, prices: [1], ...over });
const whole = (...lines: AmountLine[]): Amount => ({ lines, missing: [] });
const EARLY: Amount["missing"][number] = { model: "opus", day: "2026-12-10", why: "before_first_price" };
const NOTHING_PRICED: Amount = { lines: [], missing: [EARLY] };

let project: string;
let store: Store;
let db: Database;
let queries: RecordQueries;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-run-amounts-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  issueId = store.createIssue(PLANNER, { title: "An issue" });
  db = new Database(projectDbPath(project));
  queries = new RecordQueries(db);
  const insert = db.query(
    "INSERT INTO prices (vendor, model, kind, cache_ttl, tier, prompt_over, prompt_up_to, region, amount, currency, valid_from, valid_from_basis, fetched_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const p of PRICES) insert.run(p.vendor, p.model, p.kind, p.cacheTtl, p.tier, p.promptOver, p.promptUpTo, p.region, p.amount, p.currency, p.validFrom, p.validFromBasis, p.fetchedAt, p.source);
});

afterEach(() => {
  db.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const feature = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
const task = (featureId?: string) => store.appendTask(PLANNER, { issueId, title: "A task", state: "in_progress", kind: "code", ...(featureId === undefined ? {} : { featureId }) });
/** A run with this amount stored as it is, so what the pages show can come from nowhere else. */
function run(amount: Amount | null, taskId?: string, actor: Actor = WORKER): string {
  const id = store.appendRun(actor, { ...(taskId === undefined ? {} : { taskId }), role: actor.kind === "agent" ? actor.role : "worker", startedAt: STARTED });
  db.query("UPDATE runs SET amount = ? WHERE id = ?").run(amount === null ? null : JSON.stringify(amount), id);
  return id;
}
const review = (target: { taskId?: string; featureId?: string }, runId: string) => store.appendReview(REVIEWER, { ...target, commitSha: COMMIT, verdict: "pass", findings: [], runId });
const shown = (amount: Amount | null) => {
  const id = run(amount);
  return queries.runs(100).find((row) => row.id === id)!.amount as ShownAmount | null;
};
const listed = (id: string) => queries.tasks().find((row) => row.id === id)!.amount as TaskAmountTotal;
const pageOf = (id: string): string => renderToStaticMarkup(createElement(TaskPage, { detail: queries.taskDetail(id) }));

/** One column's cells of a table's rows, sorted by it when `desc` is given, tags left out, a space between two elements. */
function columnCells(rows: Row[], columns: Array<{ key: string }>, column: string, desc?: boolean): string[] {
  const sorting = desc === undefined ? {} : { sort: { key: column, desc }, onSort: () => {} };
  const html = renderToStaticMarkup(createElement(DataTable, { rows, columns, filter: false, ...sorting }));
  const at = columns.findIndex(({ key }) => key === column);
  const body = /<tbody>(.*)<\/tbody>/s.exec(html)![1]!;
  return [...body.matchAll(/<tr.*?<\/tr>/gs)].map(([row]) => textOf([...row.matchAll(/<td[^>]*>(.*?)<\/td>/gs)][at]![1]!));
}
const amountCells = (rows: Row[], columns: Array<{ key: string }>, desc?: boolean) => columnCells(rows, columns, "amount", desc);
const textOf = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const runCells = (desc?: boolean, checks: Row[] = []) => amountCells(runsAndChecks(queries.runs(100), checks), RUN_LIST_COLUMNS, desc);

describe("a stored amount as the reads answer it", () => {
  test("adds the lines of one currency, keeps both ends of a range, and never adds two currencies", () => {
    expect(shown(whole(line(0.1), line(0.2, { high: 0.5 }), line(7, { model: "qwen", currency: "CNY", prices: [4] })))).toMatchObject({
      totals: [{ currency: "CNY", low: 7, high: 7 }, { currency: "USD", low: 0.3, high: 0.6 }],
      partial: false,
      gaps: [],
    });
  });

  test("is partial only when some tokens are priced and some are not", () => {
    expect(shown({ lines: [line(1)], missing: [EARLY] })).toMatchObject({ totals: [{ currency: "USD", low: 1, high: 1 }], partial: true });
    expect(shown(NOTHING_PRICED)).toMatchObject({ totals: [], partial: false });
    expect(shown(null)).toBeNull();
  });

  test("says each gap's day and reason in words", () => {
    const missing: Amount["missing"] = [EARLY, { ...EARLY, model: "gone" }, { model: "opus", day: "2026-12-22", why: "no_price" }, { model: "opus", why: "not_split" }];
    expect(shown({ lines: [], missing })!.gaps).toEqual([
      { day: "10 Dec 2026", reason: "no price published before 22 Dec 2026 for opus" },
      { day: "10 Dec 2026", reason: "no price published yet for gone" },
      { day: "22 Dec 2026", reason: "no published price fits the tokens opus used" },
      { day: null, reason: "the record does not say on which days opus used its tokens, so no day's price applies" },
    ]);
  });

  test("names the price rows its lines used and no other, each with what it holds for", () => {
    expect(shown(whole(line(1, { prices: [2, 3] })))!.prices).toEqual([
      { model: "opus", kind: "cache write", conditions: "kept 1h", amount: 0.075, currency: "USD", validFrom: "22 Dec 2026" },
      { model: "opus", kind: "output", conditions: "fast tier, prompts over 200,000 tokens, region us", amount: 20, currency: "USD", validFrom: "24 Dec 2026" },
    ]);
  });
});

describe("a task's amount", () => {
  test("adds its own runs and its own reviews per currency, over the runs its tokens count, with its branch's reviews apart", () => {
    const branch = feature("feat/one");
    const id = task(branch);
    run(whole(line(1)), id);
    run(whole(line(2, { high: 3 }), line(5, { currency: "CNY" })), id);
    review({ taskId: id }, run(whole(line(10)), undefined, REVIEWER));
    review({ featureId: branch }, run(whole(line(1000)), undefined, REVIEWER));
    expect(listed(id)).toEqual({ totals: [{ currency: "CNY", low: 5, high: 5 }, { currency: "USD", low: 13, high: 14 }], partial: false, runs: 3, priced: 3 });
    const row = queries.tasks().find((each) => each.id === id)!;
    expect(row.tokens).toMatchObject({ runs: 3 });
    expect(row.branch_reviews).toMatchObject({ tasks: 1, amount: { totals: [{ currency: "USD", low: 1000, high: 1000 }], partial: false, runs: 1, priced: 1 } });
  });

  test("counts the runs with a priced line, and is the same on the task's page and its pinned row", () => {
    const id = task();
    run({ lines: [line(1)], missing: [EARLY] }, id);
    run(NOTHING_PRICED, id);
    run(null, id);
    store.recordSettingChange({ kind: "human" }, { key: "pins.tasks", repo: null, oldValue: null, newValue: JSON.stringify([{ kind: "task", id, at: STARTED }]) });
    expect(listed(id)).toEqual({ totals: [{ currency: "USD", low: 1, high: 1 }], partial: true, runs: 3, priced: 1 });
    expect((queries.taskDetail(id)!.task as Row).amount).toEqual(listed(id));
    expect(queries.pins("tasks").pins.map((pin) => pin.row.amount)).toEqual([listed(id)]);
  });

  test("shows on the Tasks list with how many runs are priced and how many are not only when not all are, and not priced when none is", () => {
    const [all, some, none] = [task(), task(), task()];
    run(whole(line(1234.5)), all);
    run({ lines: [line(1)], missing: [EARLY] }, some);
    run(null, some);
    run(NOTHING_PRICED, none);
    task();
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 1,234.50", "USD 1.00 partial, 1 of 2 runs, 1 not priced", "not priced", "not priced"]);
    expect(amountCells(queries.tasks(), TASK_COLUMNS, true)).toEqual(["USD 1,234.50", "USD 1.00 partial, 1 of 2 runs, 1 not priced", "not priced", "not priced"]);
    expect(amountCells(queries.tasks(), TASK_COLUMNS, false)).toEqual(["USD 1.00 partial, 1 of 2 runs, 1 not priced", "USD 1,234.50", "not priced", "not priced"]);
  });
});

describe("the branch reviews that covered a task", () => {
  const measured = (runId: string, input: number) =>
    db.query("UPDATE runs SET cost = ? WHERE id = ?").run(JSON.stringify([{ model: "opus", inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }]), runId);
  /** Two tasks one branch review of 9M tokens and USD 90 covers, the second the larger, and one on no branch between them. */
  const seed = () => {
    const branch = feature("feat/one");
    const [small, large, alone] = [task(branch), task(branch), task()] as const;
    measured(run(whole(line(1)), small), 1_000);
    measured(run(whole(line(3)), large), 3_000);
    measured(run(whole(line(2)), alone), 2_000);
    const reviewer = run(whole(line(90)), undefined, REVIEWER);
    measured(reviewer, 9_000_000);
    review({ featureId: branch }, reviewer);
    return { small, large, alone };
  };
  test("stand on one second line of the Tokens and Amount cells that never wraps, the full sentence in its tooltip; the cells sort by the task's own figure, and a task with none has no such line", () => {
    seed();
    const cells = (key: string, desc: boolean) => columnCells(queries.tasks(), TASK_COLUMNS, key, desc);
    const tokens = ["1k + 9M branch reviews", "2k", "3k + 9M branch reviews"];
    const amounts = ["USD 1.00 + USD 90.00 branch reviews", "USD 2.00", "USD 3.00 + USD 90.00 branch reviews"];
    expect(cells("tokens", false)).toEqual(tokens);
    expect(cells("tokens", true)).toEqual(tokens.toReversed());
    expect(cells("amount", false)).toEqual(amounts);
    expect(cells("amount", true)).toEqual(amounts.toReversed());
    const row = queries.tasks().find((each) => each.branch_reviews !== null)!;
    for (const [key, exact] of [["tokens", "9,000,000 tokens"], ["amount", "USD 90.00"]] as const) {
      const line = /<span data-branch-reviews[^>]*>/.exec(renderToStaticMarkup(TASK_COLUMNS.find((column: { key: string }) => column.key === key).cell(row)))![0];
      expect(line).toContain("whitespace-nowrap");
      expect(line).toContain(`title="${exact}\nPlus branch reviews, shared with 2 tasks: the tasks of the feature branch they covered, this one included.`);
    }
  });

  test("have one labelled line under the totals of the task's page, and none on a task without them", () => {
    const { small, alone } = seed();
    const page = pageOf(small);
    const top = textOf(page.slice(0, page.indexOf("Tasks are written by the planner")));
    expect(top).toContain("1k tokens USD 1.00 plus branch reviews, shared with 2 tasks: 9M tokens · USD 90.00");
    expect(textOf(/<li[^>]*data-timeline="review".*?<\/summary>/s.exec(page)![0])).toMatch(/branch review, shared with 2 tasks.*9M tokens · USD 90\.00/);
    expect(pageOf(alone)).not.toContain("branch review");
  });

  test("show no second line for a figure the record does not hold", () => {
    const branch = feature("feat/one");
    const id = task(branch);
    run(whole(line(1)), id);
    review({ featureId: branch }, run(null, undefined, REVIEWER));
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 1.00"]);
    expect(columnCells(queries.tasks(), TASK_COLUMNS, "tokens")).toEqual(["not measured"]);
    expect(pageOf(id)).not.toContain("data-branch-reviews");
  });
});

describe("the Amount column of Runs & Gates", () => {
  test("stands right after Tokens, and a pinned run holds the same amount", () => {
    const keys = RUN_LIST_COLUMNS.map(({ key }: { key: string }) => key);
    expect(keys[keys.indexOf("tokens") + 1]).toBe("amount");
    const id = run(whole(line(1)));
    store.recordSettingChange({ kind: "human" }, { key: "pins.runs", repo: null, oldValue: null, newValue: JSON.stringify([{ kind: "run", id, at: STARTED }]) });
    expect(queries.pins("runs").pins.map((pin) => pin.row.amount)).toEqual([queries.runs(1)[0]!.amount]);
  });

  test("says not priced, never zero, for a run with no amount and one with no priced line, and that it does not apply to a check run", () => {
    run(null);
    run(NOTHING_PRICED);
    expect(runCells(undefined, [{ id: "c", started_at: STARTED, ended_at: STARTED, result: "passed", commands: [] }])).toEqual(["not priced", "not priced", "not applicable to a check run"]);
  });

  test("writes the currency's code, a range, the word partial, and an amount under a cent as more than zero", () => {
    run(whole(line(0.00123)));
    run({ lines: [line(2)], missing: [EARLY] });
    run(whole(line(1.2, { high: 3.4 })));
    run(whole(line(3.7095988)));
    expect(runCells()).toEqual(["USD 3.71", "USD 1.20 to 3.40", "USD 2.00 partial", "USD 0.0012"]);
  });

  test("sorts by currency, then by the low end and the high end, with runs not priced last in both directions", () => {
    for (const amount of [whole(line(10)), null, whole(line(2)), whole(line(2, { high: 3 })), NOTHING_PRICED, whole(line(50, { currency: "CNY" }))]) run(amount);
    expect(runCells(false)).toEqual(["CNY 50.00", "USD 2.00", "USD 2.00 to 3.00", "USD 10.00", "not priced", "not priced"]);
    expect(runCells(true)).toEqual(["USD 10.00", "USD 2.00 to 3.00", "USD 2.00", "CNY 50.00", "not priced", "not priced"]);
  });
});

describe("the amount of each token kind", () => {
  const COST = [{ model: "opus", inputTokens: 500_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 2_000_000 }];
  const breakdown = (amount: Amount, cost: unknown = COST) => textOf(renderToStaticMarkup(createElement(AmountBreakdown, { amount: shown(amount), cost })));
  const NOT_KNOWN = "The amount of each token kind is not known";

  test("is its tokens at its price, and the kinds add up to the run's amount", () => {
    const text = breakdown(whole(line(2.15, { prices: [1, 2] })));
    expect(text).toContain("opus input USD 2.00 USD 4.00 22 Dec 2026");
    expect(text).toContain("opus cache write, kept 1h USD 0.15 USD 0.075 22 Dec 2026");
    expect(text).not.toContain(NOT_KNOWN);
  });

  test("is said to be not known, with no figure, when the kinds do not add up to the run's amount or the tokens are not held", () => {
    for (const text of [breakdown(whole(line(9, { prices: [1, 2] }))), breakdown(whole(line(2.15, { prices: [1, 2] })), null)]) {
      expect(text).toContain("opus input USD 4.00 22 Dec 2026");
      expect(text).toContain(NOT_KNOWN);
    }
  });

  test("reads not priced above the reasons when nothing was priced", () => {
    expect(breakdown(NOTHING_PRICED)).toBe("not priced 10 Dec 2026: no price published before 22 Dec 2026 for opus");
  });
});

describe("a task's page", () => {
  test("shows the total at its top and each run's amount on its line, with the prices and the reasons in its detail", () => {
    const id = task();
    run({ lines: [line(3.7095988, { prices: [1, 2] })], missing: [EARLY] }, id);
    run(null, id);
    const page = pageOf(id);
    expect(textOf(page.slice(0, page.indexOf("Tasks are written by the planner")))).toContain("USD 3.71 partial, 1 of 2 runs");
    expect(page).toContain('title="USD 3.7095988\n10 Dec 2026: no price published before 22 Dec 2026 for opus"');
    const [first, second] = [...page.matchAll(/<li[^>]*data-timeline="work".*?<\/details>/gs)].map(([entry]) => entry);
    expect(textOf(/<summary.*?<\/summary>/s.exec(first!)![0])).toEndWith("tokens not measured · USD 3.71 partial");
    expect([...first!.matchAll(/<tr data-price.*?<\/tr>/gs)].map(([row]) => textOf(row))).toEqual(["opus input USD 4.00 22 Dec 2026", "opus cache write, kept 1h USD 0.075 22 Dec 2026"]);
    expect(first).toContain("10 Dec 2026: no price published before 22 Dec 2026 for opus</li>");
    expect(second).not.toContain("USD");
    expect(second).not.toContain("Amount");
  });

  test("gives the reason alone for a run with nothing priced, and no figure", () => {
    const id = task();
    run(NOTHING_PRICED, id);
    const page = pageOf(id);
    expect(page).not.toContain('data-amount="');
    expect(page).not.toContain("USD");
    expect(page).toContain("no price published before 22 Dec 2026 for opus</li>");
  });
});
