// What agent runs and tasks cost, from the amounts the record holds: the reads that turn a stored
// amount into totals, prices and reasons, and what Runs & Gates, Tasks and a task's page show of it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskAmountTotal } from "../../../src/dashboard/answers/index.ts";
import { RecordQueries, type ShownAmount } from "../../../src/dashboard/record/index.ts";
import { NO_RUN_FILTERS } from "../../../src/dashboard/record/run-filters.ts";
import type { Actor, Amount, AmountLine, PublishedPrice, Store } from "../../../src/engine/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { appendProgressTask, appendPassReview, foldTask } from "./record-fixtures.ts";

setDefaultTimeout(30_000);

type Row = Record<string, unknown>;

// Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
const WEB = path.join(REPO_ROOT, "src", "dashboard", "web");
const { TaskPage } = await import(path.join(WEB, "views", "tasks", "TaskPage.tsx"));
const { TASK_COLUMNS: TASK_SORT_COLUMNS } = await import(path.join(WEB, "views", "tasks", "taskColumns.ts"));
const { taskRow } = await import(path.join(WEB, "views", "tasks", "taskRow.tsx"));
const { listedRow, runRow, runsAndChecks } = await import(path.join(WEB, "views", "runs", "runRow.tsx"));
const { AmountBreakdown } = await import(path.join(WEB, "shared", "amounts.tsx"));
const { DataTable } = await import(path.join(WEB, "shared", "DataTable.tsx"));

/** What the Tasks list sorts by, each column showing the figure a task's row draws for it. */
const TASK_COLUMNS = TASK_SORT_COLUMNS.map((column: { header: string }) => ({
  ...column,
  cell: (row: Row) => {
    const figure = renderToStaticMarkup(taskRow(row).side).split("data-row-figure=").find((part) => part.startsWith(`"${column.header}"`));
    const html = figure?.slice(figure.indexOf("</svg></span>") + "</svg></span>".length).replace(/<[^>]*$/, "") ?? "";
    return createElement("span", { dangerouslySetInnerHTML: { __html: html } });
  },
}));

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

let record: TestRecord;
let store: Store;
let db: Database;
let queries: RecordQueries;
let issueId: string;

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  issueId = store.createIssue(PLANNER, { title: "An issue" });
  db = new Database(record.path);
  queries = new RecordQueries(db);
  const insert = db.query(
    "INSERT INTO prices (vendor, model, kind, cache_ttl, tier, prompt_over, prompt_up_to, region, amount, currency, valid_from, valid_from_basis, fetched_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const p of PRICES) insert.run(p.vendor, p.model, p.kind, p.cacheTtl, p.tier, p.promptOver, p.promptUpTo, p.region, p.amount, p.currency, p.validFrom, p.validFromBasis, p.fetchedAt, p.source);
});

afterEach(() => {
  db.close();
  record.close();
});

const feature = (name: string) => store.createFeature(PLANNER, { name, baseBranch: "main", baseCommit: COMMIT });
const task = (featureId?: string) => appendProgressTask(store, PLANNER, issueId, featureId);
/** A run with this amount stored as it is, so what the pages show can come from nowhere else. */
function run(amount: Amount | null, taskId?: string, actor: Actor = WORKER): string {
  const id = store.appendRun(actor, { ...(taskId === undefined ? {} : { taskId }), role: actor.kind === "agent" ? actor.role : "worker", startedAt: STARTED });
  db.query("UPDATE runs SET amount = ? WHERE id = ?").run(amount === null ? null : JSON.stringify(amount), id);
  return id;
}
const review = (target: { taskId?: string; featureId?: string }, runId: string) => appendPassReview(store, REVIEWER, target.featureId === undefined ? COMMIT : tip, target, runId);
let folds = 0;
let tip = COMMIT;
/** A task folded into the feature branch at a commit of its own, which reviews of the branch then judge. */
const folded = (featureId: string) => {
  tip = `fold${++folds}`;
  return foldTask(store, PLANNER, task(featureId), tip);
};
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
/** A mark's words for a screen reader are left out: "est." stands for them. */
const textOf = (html: string) => html.replace(/<span class="sr-only"> estimate<\/span>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
/** What stands at the right of a run's row in Runs & Gates: its tokens, then its amount. */
const sideOf = (row: Row) => renderToStaticMarkup(createElement("div", null, runRow(row).side)).replaceAll("&#x27;", "'");
const amountIn = (row: Row) => textOf(sideOf(row)).replace(/^not measured /, "");
const runAmounts = () => (runsAndChecks(queries.runs(100), []) as Row[]).map(amountIn);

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

describe("an amount of a run whose provider is known", () => {
  const insertRouted = () => db.run("INSERT INTO prices (vendor, model, kind, tier, amount, currency, valid_from, valid_from_basis, fetched_at, source) VALUES ('openrouter', 'maker/opus', 'input', 'standard', 6, 'USD', '2026-12-21T00:00:00Z', 'first_seen', '2026-12-22', 'https://example.test/prices')");
  const servedBy = (provider: string, amount: Amount) => {
    const id = run(amount);
    db.query("UPDATE runs SET provider = ? WHERE id = ?").run(provider, id);
    return queries.runs(100).find((row) => row.id === id)!;
  };

  test("is explained with the rows that made it, also when the vendor writes the model another way", () => {
    insertRouted();
    const row = servedBy("openrouter", whole(line(6, { prices: [5] })));
    expect((row.amount as ShownAmount).prices).toEqual([{ model: "opus", kind: "input", conditions: "", amount: 6, currency: "USD", validFrom: "21 Dec 2026" }]);
    expect(row).not.toHaveProperty("provider");
  });

  test("names the first price of that vendor, not of another", () => {
    insertRouted();
    expect((servedBy("openrouter", NOTHING_PRICED).amount as ShownAmount).gaps[0]!.reason).toBe("no price published before 21 Dec 2026 for opus");
  });
});

describe("a task's amount", () => {
  test("is the same total whichever way its runs were billed, and a cost the host reported is not in it", () => {
    const id = task();
    const [api, subscription] = [run(whole(line(1)), id), run(whole(line(2)), id)];
    const totals = () => [listed(id).totals, queries.runs(100).map((row) => (row.amount as ShownAmount).totals)];
    const before = totals();
    db.query("UPDATE runs SET billing = 'api', host_report = ? WHERE id = ?").run(JSON.stringify({ vendorReportedCost: { amount: 50, currency: "USD" } }), api);
    db.query("UPDATE runs SET billing = 'subscription' WHERE id = ?").run(subscription);
    expect([api, subscription].map((each) => store.getRun(each)!.amountSource)).toEqual(["computed", "estimate"]);
    expect(listed(id)).toEqual({ totals: [{ currency: "USD", low: 3, high: 3 }], partial: false, runs: 2, priced: 2, estimates: 1 });
    expect(totals()).toEqual(before);
  });

  test("adds its own runs, its own reviews and the branch reviews that covered it per currency, over the runs its tokens count", () => {
    const branch = feature("feat/one");
    const id = folded(branch);
    run(whole(line(1)), id);
    run(whole(line(2, { high: 3 }), line(5, { currency: "CNY" })), id);
    review({ taskId: id }, run(whole(line(10)), undefined, REVIEWER));
    review({ featureId: branch }, run(whole(line(1000)), undefined, REVIEWER));
    expect(listed(id)).toEqual({ totals: [{ currency: "CNY", low: 5, high: 5 }, { currency: "USD", low: 1013, high: 1014 }], partial: false, runs: 4, priced: 4, estimates: 4 });
    const row = queries.tasks().find((each) => each.id === id)!;
    expect(row.tokens).toMatchObject({ runs: 4 });
  });

  test("counts the runs with a priced line, and is the same on the task's page and its pinned row", () => {
    const id = task();
    run({ lines: [line(1)], missing: [EARLY] }, id);
    run(NOTHING_PRICED, id);
    run(null, id);
    store.recordSettingChange({ kind: "human" }, { key: "pins.tasks", repo: null, oldValue: null, newValue: JSON.stringify([{ kind: "task", id, at: STARTED }]) });
    expect(listed(id)).toEqual({ totals: [{ currency: "USD", low: 1, high: 1 }], partial: true, runs: 3, priced: 1, estimates: 1 });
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
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 1,234.50 est.", "USD 1.00 est. partial, 1 of 2 runs, 1 not priced", "not priced", "not priced"]);
    expect(amountCells(queries.tasks(), TASK_COLUMNS, true)).toEqual(["USD 1,234.50 est.", "USD 1.00 est. partial, 1 of 2 runs, 1 not priced", "not priced", "not priced"]);
    expect(amountCells(queries.tasks(), TASK_COLUMNS, false)).toEqual(["USD 1.00 est. partial, 1 of 2 runs, 1 not priced", "USD 1,234.50 est.", "not priced", "not priced"]);
  });
});

describe("the reviews of a task's feature branch", () => {
  const measured = (runId: string, input: number) =>
    db.query("UPDATE runs SET cost = ? WHERE id = ?").run(JSON.stringify([{ model: "opus", inputTokens: input, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }]), runId);
  /** Two tasks of one branch, whose review used 9M tokens and USD 90, and a task on no branch that used more than either alone. */
  const seed = () => {
    const branch = feature("feat/one");
    const [small, large, alone] = [folded(branch), folded(branch), task()] as const;
    measured(run(whole(line(1)), small), 1_000_000);
    measured(run(whole(line(3)), large), 3_000_000);
    measured(run(whole(line(5)), alone), 5_000_000);
    const reviewer = run(whole(line(90)), undefined, REVIEWER);
    measured(reviewer, 9_000_000);
    review({ featureId: branch }, reviewer);
    return { small, alone, branch };
  };

  test("are in the one figure of the Tokens and Amount cells, which the columns sort by", () => {
    seed();
    const cells = (key: string, desc: boolean) => columnCells(queries.tasks(), TASK_COLUMNS, key, desc);
    const tokens = ["5M", "10M", "12M"];
    const amounts = ["USD 5.00 est.", "USD 91.00 est.", "USD 93.00 est."];
    expect(cells("tokens", false)).toEqual(tokens);
    expect(cells("tokens", true)).toEqual(tokens.toReversed());
    expect(cells("amount", false)).toEqual(amounts);
    expect(cells("amount", true)).toEqual(amounts.toReversed());
  });

  test("are in the totals under the task's title, and stay an entry of their own on its timeline", () => {
    const { small, alone, branch } = seed();
    const page = pageOf(small);
    const top = textOf(page.slice(0, page.indexOf("Tasks are written by the planner")));
    expect(top).toEndWith("10M tokens USD 91.00 est.");
    expect(textOf(/<li[^>]*data-timeline="review".*?<\/summary>/s.exec(page)![0])).toMatch(/review covering 2 tasks.*9M tokens · USD 90\.00/);
    for (const id of [alone, task(branch)]) expect(pageOf(id)).not.toContain("review covering");
  });

  test("say in words when they are not measured or not priced", () => {
    const branch = feature("feat/one");
    const id = folded(branch);
    run(whole(line(1)), id);
    review({ featureId: branch }, run(null, undefined, REVIEWER));
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 1.00 est. 1 of 2 runs, 1 not priced"]);
    expect(columnCells(queries.tasks(), TASK_COLUMNS, "tokens")).toEqual(["2 of 2 runs not measured"]);
    expect(pageOf(id)).toContain("tokens not measured");
  });
});

describe("the amount of a run in Runs & Gates", () => {
  test("stands right after its tokens, and a pinned run holds the same amount", () => {
    const id = run(whole(line(1)));
    expect(textOf(sideOf(runsAndChecks(queries.runs(1), [])[0]))).toBe("not measured USD 1.00 est.");
    store.recordSettingChange({ kind: "human" }, { key: "pins.runs", repo: null, oldValue: null, newValue: JSON.stringify([{ kind: "run", id, at: STARTED }]) });
    expect(queries.pins("runs").pins.map((pin) => pin.row.amount)).toEqual([queries.runs(1)[0]!.amount]);
  });

  test("says not priced, never zero, for a run with no amount and one with no priced line, and nothing for a check run", () => {
    run(null);
    run(NOTHING_PRICED);
    expect(runAmounts()).toEqual(["not priced", "not priced"]);
    expect(runRow(runsAndChecks([], [{ id: "c", started_at: STARTED, ended_at: STARTED, result: "passed", commands: [] }])[0]).side).toBeNull();
  });

  test("writes the currency's code, a range, the word partial, and an amount under a cent as more than zero", () => {
    run(whole(line(0.00123)));
    run({ lines: [line(2)], missing: [EARLY] });
    run(whole(line(1.2, { high: 3.4 })));
    run(whole(line(3.7095988)));
    expect(runAmounts()).toEqual(["USD 3.71 est.", "USD 1.20 to 3.40 est.", "USD 2.00 est. partial", "USD 0.0012 est."]);
  });

  test("keeps a currency, its figure and est. on one line, and lets a range wrap only before its high end", () => {
    const id = task();
    run(whole(line(1.29)), id);
    run(whole(line(1.2, { high: 3.4 })), id);
    const partsIn = (html: string) =>
      [...html.matchAll(/<span data-amount-part="true" class="whitespace-nowrap">(.*?)<\/span> /gs)].map(([part]) => textOf(part));
    expect(partsIn(runsAndChecks(queries.runs(100), []).map(sideOf).join(""))).toEqual(["USD 1.20", "to 3.40 est.", "USD 1.29 est."]);
    expect(partsIn(renderToStaticMarkup(createElement(DataTable, { rows: queries.tasks(), columns: TASK_COLUMNS, filter: false })))).toEqual(["USD 2.49", "to 4.69 est."]);
  });

  test("sorts by currency, then by the low end and the high end, with runs not priced last in both directions", () => {
    for (const amount of [whole(line(10)), null, whole(line(2)), whole(line(2, { high: 3 })), NOTHING_PRICED, whole(line(50, { currency: "CNY" }))]) run(amount);
    const inOrder = (desc: boolean) => queries.runList({ filters: NO_RUN_FILTERS, sort: { key: "amount", desc }, offset: 0 }).rows.map((entry) => amountIn(listedRow(entry)));
    expect(inOrder(false)).toEqual(["CNY 50.00 est.", "USD 2.00 est.", "USD 2.00 to 3.00 est.", "USD 10.00 est.", "not priced", "not priced"]);
    expect(inOrder(true)).toEqual(["USD 10.00 est.", "USD 2.00 to 3.00 est.", "USD 2.00 est.", "CNY 50.00 est.", "not priced", "not priced"]);
  });
});

describe("where an amount comes from", () => {
  const LIST_PRICES = "these tokens at the vendor's list prices.";
  const billed = (id: string, billing: "api" | "subscription") => db.query("UPDATE runs SET billing = ? WHERE id = ?").run(billing, id);
  const reports = (id: string, amount: number) => db.query("UPDATE runs SET host_report = ? WHERE id = ?").run(JSON.stringify({ vendorReportedCost: { amount, currency: "USD" } }), id);
  const cellHtml = () => sideOf(runsAndChecks(queries.runs(1), [])[0]);
  const breakdownOf = () => {
    const [row] = queries.runs(1);
    return renderToStaticMarkup(createElement(AmountBreakdown, { amount: row!.amount, cost: row!.cost })).replaceAll("&#x27;", "'");
  };
  const sourceLine = () => textOf(/<p data-amount-source[^>]*>.*?<\/p>/s.exec(breakdownOf())![0]);

  test("a run billed by the token is bare, and one on a subscription or of unknown billing is est., with why in the cell's title and in full in the breakdown", () => {
    const id = run(whole(line(3.07)));
    const cases = [
      { billing: null, cell: "USD 3.07 est.", source: `An estimate: ${LIST_PRICES} How this run was billed is not known.` },
      { billing: "subscription", cell: "USD 3.07 est.", source: `An estimate: ${LIST_PRICES} The run was on a subscription.` },
      { billing: "api", cell: "USD 3.07", source: `Computed: ${LIST_PRICES} The run was billed by the token.` },
    ] as const;
    for (const { billing, cell, source } of cases) {
      if (billing !== null) billed(id, billing);
      expect(runAmounts()).toEqual([cell]);
      expect(cellHtml()).toContain(`title="USD 3.07\n${source}"`);
      expect(cellHtml().includes('<span class="sr-only"> estimate</span>')).toBe(billing !== "api");
      expect(sourceLine()).toBe(source);
      expect(textOf(breakdownOf())).toStartWith(`${source} ${cell}`);
    }
  });

  test("a run on a custom endpoint or a local server never says it was on a subscription, in the cell's title and in the breakdown", () => {
    const id = run(whole(line(3.07)));
    const ENDPOINT = "The run went to a custom endpoint, so how it was billed is not known.";
    const LOCAL = "The model ran on a local server.";
    const cases = [
      { provider: "customEndpoint", billing: "subscription", source: `An estimate: ${LIST_PRICES} ${ENDPOINT}` },
      { provider: "customEndpoint", billing: null, source: `An estimate: ${LIST_PRICES} ${ENDPOINT}` },
      { provider: "customEndpoint", billing: "api", source: `Computed: ${LIST_PRICES} The run was billed by the token.` },
      { provider: "local", billing: "subscription", source: `An estimate: ${LIST_PRICES} ${LOCAL}` },
      { provider: "local", billing: null, source: `An estimate: ${LIST_PRICES} ${LOCAL}` },
      { provider: "local", billing: "api", source: `Computed: ${LIST_PRICES} ${LOCAL}` },
      { provider: "openrouter", billing: null, source: `An estimate: ${LIST_PRICES} How this run was billed is not known.` },
    ];
    for (const { provider, billing, source } of cases) {
      db.query("UPDATE runs SET provider = ?, billing = ? WHERE id = ?").run(provider, billing, id);
      expect(cellHtml()).toContain(`title="USD 3.07\n${source}"`);
      expect(sourceLine()).toBe(source);
    }
  });

  test("a vendor's cost stands beside tmb's own figure, which stays the cell's", () => {
    const id = run(whole(line(3.07)));
    reports(id, 1.2);
    expect(runAmounts()).toEqual(["USD 3.07 est."]);
    expect(textOf(breakdownOf())).toContain("USD 3.07 est. The vendor reported USD 1.20 for this run.");
  });

  test("a vendor's cost shows alone, marked as the vendor's, when tmb has none, and is in no sum", () => {
    const id = task();
    run(whole(line(2)), id);
    for (const amount of [null, NOTHING_PRICED]) {
      const own = run(amount, id);
      reports(own, 1.2);
      expect(runAmounts()[0]).toBe("USD 1.20 reported by the vendor");
      expect(textOf(breakdownOf())).toStartWith("This figure is reported by the vendor; tmb has none of its own for this run. USD 1.20 reported by the vendor");
      expect(breakdownOf()).not.toContain("The vendor reported");
    }
    expect(listed(id)).toEqual({ totals: [{ currency: "USD", low: 2, high: 2 }], partial: false, runs: 3, priced: 1, estimates: 1 });
    expect(textOf(pageOf(id))).toContain("USD 1.20 reported by the vendor");
  });

  test("the page is given the vendor's figure and not the host's whole report", () => {
    const id = run(whole(line(1)));
    reports(id, 1.2);
    expect(queries.runs(1)[0]).toMatchObject({ amount: { source: "estimate", billing: null, vendorReported: { amount: 1.2, currency: "USD" } } });
    expect(Object.keys(queries.runs(1)[0]!)).not.toContain("host_report");
  });

  test("a task's sum is an estimate when any of its runs is, and its title says how many are; with none it is bare", () => {
    const id = task();
    const [first, second] = [run(whole(line(1)), id), run(whole(line(2)), id)];
    billed(first, "api");
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 3.00 est."]);
    expect(pageOf(id)).toContain("An estimate: 1 of 2 priced runs is an estimate");
    billed(second, "api");
    expect(amountCells(queries.tasks(), TASK_COLUMNS)).toEqual(["USD 3.00"]);
  });

  test("the heading of the Tasks page's Amount column, and a run's amount on hover, explain the three sources", () => {
    run(null);
    const { title } = TASK_COLUMNS.find(({ key }: { key: string }) => key === "amount");
    for (const explained of [title, cellHtml().replaceAll("&quot;", '"')]) for (const words of ["computed", '"est."', '"reported by the vendor"']) expect(explained).toContain(words);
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
    expect(textOf(page.slice(0, page.indexOf("Tasks are written by the planner")))).toContain("USD 3.71 est. (partial, 1 of 2 runs, 1 not priced)");
    expect(page).toContain('title="USD 3.7095988\nAn estimate: these tokens at the vendor&#x27;s list prices. How this run was billed is not known.\n10 Dec 2026: no price published before 22 Dec 2026 for opus"');
    const [first, second] = [...page.matchAll(/<li[^>]*data-timeline="work".*?<\/details>/gs)].map(([entry]) => entry);
    expect(textOf(/<summary.*?<\/summary>/s.exec(first!)![0])).toEndWith("tokens not measured · USD 3.71 est. (partial)");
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
