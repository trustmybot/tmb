// Selecting rows of the Issues list and changing them together: which rows a press selects, what all or some of them
// hold, the changes collected for each, at what pace they are sent, and what is said of those changed, waiting and failed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ApiError as ApiErrorClass, BatchChange, BatchResult, ChosenChange, IssueChanges, IssueOptions, Row, runBatch as RunBatch, alreadyHolds as AlreadyHolds } from "../../../src/dashboard/web/api/index.ts";
import type { SelectStep, SelectView } from "./issue-filters-render.ts";
import { valuesToSend } from "../../../src/dashboard/web/api/issueWrites.ts";

type Result = BatchResult<BatchChange>;
type Chosen = ChosenChange<BatchChange>;
type Selected = { ids: ReadonlySet<string>; last: string | null };
type SelectionModule = {
  NONE_SELECTED: Selected;
  pressed(selected: Selected, id: string, press: { isRange: boolean; shown: readonly string[] }): Selected;
  onlyShown(selected: Selected, shown: readonly string[]): Selected;
  heldBy(rows: readonly Row[], holds: (row: Row) => boolean): "all" | "some" | "none";
};

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { alreadyHolds, ApiError, runBatch } = (await import(path.join(WEB, "api", "index.ts"))) as { alreadyHolds: typeof AlreadyHolds; ApiError: typeof ApiErrorClass; runBatch: typeof RunBatch };
const { heldBy, NONE_SELECTED, onlyShown, pressed } = (await import(path.join(WEB, "shared", "rows", "selection.ts"))) as SelectionModule;
const { applyName, resultWords, selectedWords } = (await import(path.join(WEB, "shared", "rows", "batchWords.ts"))) as { applyName(count: number, noun: string): string; resultWords(result: Result, noun: string): string[]; selectedWords(selected: number, toSave: number): string };
type Collected = ReadonlyMap<string, IssueChanges>;
const { pinnedAfter } = (await import(path.join(WEB, "shared", "rows", "index.ts"))) as { pinnedAfter(isPinned: boolean, changes: IssueChanges | undefined): boolean };
const { changeWords, collect, withChanges } = (await import(path.join(WEB, "views", "issues", "collected.ts"))) as {
  changeWords(changes: IssueChanges): string[];
  collect(collected: Collected, issues: readonly Row[], change: BatchChange, isPinned: (issue: Row) => boolean): Collected;
  withChanges(issue: Row, changes: IssueChanges | undefined): Row;
};
const { choicesOfAll } = (await import(path.join(WEB, "views", "issues", "repoChoices.ts"))) as { choicesOfAll(repos: IssueOptions[], field: string, onRemoteOnly: boolean): { value: string }[] };

const SHOWN = ["a", "b", "c", "d", "e"];
const press = (selected: Selected, id: string, isRange = false) => pressed(selected, id, { isRange, shown: SHOWN });
const ids = ({ ids }: Selected) => [...ids].sort();

describe("the selection", () => {
  test("a press turns a row over", () => {
    const one = press(NONE_SELECTED, "b");
    expect(ids(one)).toEqual(["b"]);
    expect(ids(press(one, "b"))).toEqual([]);
  });

  test("a range runs from the row pressed last, either way, and keeps what was selected", () => {
    const from = press(press(NONE_SELECTED, "a"), "d");
    expect(ids(press(from, "b", true))).toEqual(["a", "b", "c", "d"]);
    expect(ids(press(press(NONE_SELECTED, "c"), "e", true))).toEqual(["c", "d", "e"]);
  });

  test("a range with no row pressed before selects the one row", () => {
    expect(ids(press(NONE_SELECTED, "c", true))).toEqual(["c"]);
  });

  test("rows that no longer show leave it, and a range no longer starts from them", () => {
    const selected = press(press(NONE_SELECTED, "a"), "b");
    const left = onlyShown(selected, ["a", "c"]);
    expect(left).toEqual({ ids: new Set(["a"]), last: null });
    expect(onlyShown(left, ["a", "c"])).toBe(left);
  });

  test("a value is held by all, some or none of the rows", () => {
    const rows = [{ type: "bug" }, { type: "docs" }];
    expect([heldBy(rows, () => true), heldBy(rows, (row) => row["type"] === "bug"), heldBy(rows, () => false), heldBy([], () => true)]).toEqual(["all", "some", "none", "none"]);
  });
});

const issue = (id: string, fields: Row = {}): Row => ({ id, title: id, state: "open", status: "todo", labels: [], assignees: [], ...fields });
const HIGH: BatchChange = { kind: "value", field: "priority", value: "high" };

describe("the issues a change is for", () => {
  test.each<[string, Row, BatchChange, boolean]>([
    ["the priority it sets", { priority: "high" }, HIGH, true],
    ["another priority", { priority: "low" }, HIGH, false],
    ["no priority, which it takes off", { priority: null }, { ...HIGH, value: "" }, true],
    ["the status", { status: "done", state: "closed" }, { kind: "status", state: "closed", status: "done" }, true],
    ["a closed state by another status", { status: "not_planned", state: "closed" }, { kind: "status", state: "closed", status: "done" }, false],
    ["the label added and not the one removed", { labels: ["ui", "x"] }, { kind: "list", field: "labels", add: ["ui"], remove: ["api"] }, true],
    ["the label added and the one removed", { labels: ["ui", "api"] }, { kind: "list", field: "labels", add: ["ui"], remove: ["api"] }, false],
  ])("an issue with %s", (_, fields, change, holds) => {
    expect(alreadyHolds(issue("a", fields), change, false)).toBe(holds);
  });

  test("a pinned issue is not pinned again, nor one that is not pinned unpinned", () => {
    expect([true, false].map((isPinned) => alreadyHolds(issue("a"), { kind: "pin", pin: true }, isPinned))).toEqual([true, false]);
    expect([true, false].map((isPinned) => alreadyHolds(issue("a"), { kind: "pin", pin: false }, isPinned))).toEqual([false, true]);
  });

  test("a label nobody touched stays, also one added on the record since the list was read", () => {
    const shown = ["ui", "api"];
    expect(valuesToSend({ values: ["ui", "new"], shown, base: shown, isList: true }, ["ui", "api", "since"])).toEqual(["ui", "since", "new"]);
  });
});

describe("collecting changes", () => {
  const LOW = issue("a", { priority: "low", labels: ["ui", "old"] });
  const chosen = (from: Row, ...changes: BatchChange[]) => changes.reduce<Collected>((all, change) => collect(all, [from], change, () => false), new Map());
  const wordsIn = (all: Collected, id = "a") => (all.has(id) ? changeWords(all.get(id)!) : null);
  const labels = (add: string[], remove: string[]): BatchChange => ({ kind: "list", field: "labels", add, remove });

  test("an issue holds one change per field, the newest, and several fields together, a status and the pin last", () => {
    const all = chosen(LOW, { kind: "pin", pin: true }, { kind: "status", state: "closed", status: "not_planned" }, HIGH, { ...HIGH, value: "" }, { kind: "value", field: "milestone", value: "v1" });
    expect(wordsIn(all)).toEqual(["Low → No priority", "No milestone → v1", "Todo → Not planned", "Pin"]);
    expect(withChanges(LOW, all.get("a"))).toMatchObject({ state: "closed", status: "not_planned", priority: null, milestone: "v1" });
    expect([pinnedAfter(false, all.get("a")), pinnedAfter(true, undefined)]).toEqual([true, true]);
  });

  test("a change back drops out, and so does an issue that already holds it", () => {
    expect(chosen(LOW, HIGH, { ...HIGH, value: "low" }).size).toBe(0);
    expect(chosen(LOW, labels(["new"], ["ui"]), labels(["ui"], ["new"])).size).toBe(0);
    expect([...collect(new Map(), [LOW, issue("b", { priority: "high" })], HIGH, () => false).keys()]).toEqual(["a"]);
  });

  test("a list's additions and removals add up over several choices", () => {
    const all = chosen(LOW, labels(["new", "x"], []), labels([], ["ui", "x"]));
    expect(wordsIn(all)).toEqual(["+new", "−ui"]);
    expect(withChanges(LOW, all.get("a"))["labels"]).toEqual(["old", "new"]);
  });

  test("a change keeps the issue as it was shown when it was chosen, and one chosen again takes the issue as shown then", () => {
    const later = { ...LOW, priority: "medium" };
    const once = chosen(LOW, HIGH);
    expect(once.get("a")!.chosen[0]!.over).toBe(LOW);
    expect(collect(once, [later], HIGH, () => false).get("a")!.chosen[0]!.over).toBe(later);
  });
});

describe("sending the changes", () => {
  const issues = ["a", "b", "c", "d", "e", "f"].map((id): IssueChanges => ({ row: issue(id), chosen: [{ change: HIGH, over: issue(id) }] }));
  const waits = (state: string) => new ApiError(409, { error: "refused", message: "kept", pending: [{ id: "p", field: "priority", value: "high", state, askedAt: "" }] });
  const idOf = ({ over }: Chosen) => String(over["id"]);

  test("sends at most four issues at a time and tells how far it is", async () => {
    let [running, most] = [0, 0];
    const told: string[] = [];
    const result = await runBatch(
      issues,
      async () => {
        most = Math.max(most, (running += 1));
        await Bun.sleep(1);
        running -= 1;
      },
      ({ at, total }) => told.push(`${at} of ${total}`),
    );
    expect(most).toBe(4);
    expect([told[0], told.at(-1)]).toEqual(["1 of 6", "6 of 6"]);
    expect(result).toEqual({ changed: 6, waiting: 0, failed: [] });
  });

  test("tells apart what is changed, what waits for GitHub and what failed, in the list's order", async () => {
    const answers: Record<string, Error> = { a: new Error("no answer"), b: waits("waiting"), d: waits("conflict"), e: new ApiError(409, { error: "conflict", message: "GitHub holds low", conflicts: [{ field: "priority" }] }), f: new ApiError(409, { error: "stale", message: "Changed elsewhere." }) };
    const send = async (chosen: Chosen) => {
      const error = answers[idOf(chosen)];
      if (error) throw error;
    };
    const result = await runBatch(issues, send, () => {});
    expect([result.changed, result.waiting]).toEqual([1, 1]);
    expect(result.failed.map(({ row, reasons }) => [row["id"], reasons])).toEqual([["a", ["no answer"]], ["d", ["kept"]], ["e", ["GitHub holds low"]], ["f", ["Changed elsewhere. Choose the value again to set it over the one held now."]]]);
    expect(resultWords(result, "issue")).toEqual(["Changed 1 issue", "1 waits for GitHub", "4 not changed"]);
  });

  test("an issue's changes go one after the other, and only those that failed are kept", async () => {
    const TYPE: BatchChange = { kind: "value", field: "type", value: "Bug" };
    const sent: unknown[] = [];
    const over = issue("a");
    const { changed, failed } = await runBatch(
      [{ row: over, chosen: [HIGH, TYPE].map((change) => ({ change, over })) }],
      async ({ change }) => {
        sent.push(change);
        if (change === HIGH) throw new Error("refused");
      },
      () => {},
    );
    expect(sent).toEqual([HIGH, TYPE]);
    expect([changed, failed]).toEqual([0, [{ row: over, chosen: [{ change: HIGH, over }], reasons: ["refused"] }]]);
  });

  test("an issue is pinned only once those to unpin have made room", async () => {
    const order: string[] = [];
    const pin = (id: string, pins: boolean): IssueChanges => ({ row: issue(id), chosen: [{ change: { kind: "pin", pin: pins }, over: issue(id) }] });
    const send = async (chosen: Chosen) => {
      if (idOf(chosen) === "old") await Bun.sleep(5);
      order.push(idOf(chosen));
    };
    await runBatch([pin("new", true), pin("old", false)], send, () => {});
    expect(order).toEqual(["old", "new"]);
  });

  test("the result leaves out what is zero, and Apply is named by how many issues it changes", () => {
    const words = (changed: number, waiting: number, failed: number) => resultWords({ changed, waiting, failed: Array(failed).fill({}) as Result["failed"] }, "issue").join(", ");
    expect([words(2, 0, 0), words(0, 1, 0), words(0, 2, 1), words(0, 0, 1)]).toEqual(["Changed 2 issues", "1 issue waits for GitHub", "2 issues wait for GitHub, 1 not changed", "1 issue not changed"]);
    expect([0, 1, 2].map((count) => applyName(count, "issue"))).toEqual(["No changes to apply", "Apply changes to 1 issue", "Apply changes to 2 issues"]);
  });
});

test("a row's waiting changes are read with a comma between them, and the words, not Apply, show how many issues are to be saved", async () => {
  const steps: SelectStep[] = [{ box: true }, { row: "a" }, { menu: "Set priority", items: ["Low"] }, { press: "Pin" }];
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "issue-filters-render.ts"), JSON.stringify([issue("a", { priority: "medium" })]), "#/issues", "select", JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  const [on, , one, two] = JSON.parse(out) as SelectView[];
  expect([on, one, two].map((view) => view!.rows[0]!.unsaved)).toEqual([null, "Not saved yet: Medium → Low", "Not saved yet: Medium → Low, Pin"]);
  expect([on, two].map((view) => [view!.apply!.name, view!.apply!.words])).toEqual([["No changes to apply", ""], ["Apply changes to 1 issue", ""]]);
  expect([on, two].map((view) => view!.count)).toEqual(["0 selected", "1 selected · 1 to save"]);
});

test("the selected words say how many issues are to be saved, and nothing of it with none", () => {
  expect([selectedWords(3, 0), selectedWords(3, 2), selectedWords(0, 1)]).toEqual(["3 selected", "3 selected · 2 to save", "0 selected · 1 to save"]);
});

describe("the head's controls while selecting", () => {
  const head = async (isOn: boolean, changed: number) => {
    const { SelectRows } = await import(path.join(WEB, "shared", "rows", "useSelecting.tsx"));
    const changing = { selection: { ...NONE_SELECTED, isOn }, collected: { changes: new Map(Array.from({ length: changed }, (_, i) => [String(i), {}])) }, batch: { progress: null, result: null } };
    return renderToStaticMarkup(createElement(SelectRows, { ...changing, noun: "issue", showing: [], box: { current: null } } as object));
  };
  const classesOf = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}[^>]*? class="([^"]*)"`, "g"))].map(([, classes]) => classes!.trim().split(/\s+/));

  test("the head's checkbox, the rows' and the icons of Apply and Cancel share one size", async () => {
    const { SelectBox } = await import(path.join(WEB, "shared", "rows", "SelectBox.tsx"));
    const boxLook = (html: string) => /<input[^>]*>/.exec(html)![0].match(/(?:class|style)="[^"]*"/g);
    const onRow = boxLook(renderToStaticMarkup(createElement(SelectBox, { name: "Select a", held: "none" } as object)));
    expect(onRow).toContain('style="width:16px;height:16px"');
    for (const isOn of [false, true]) expect(boxLook(await head(isOn, 0))).toEqual(onRow);
    expect([...(await head(true, 1)).matchAll(/<svg[^>]*? width="(\d+)"/g)].map(([, width]) => width)).toEqual(["16", "16"]);
  });

  test("Apply and Cancel are one glass group of the head's own buttons, Apply in the text colour once there is something to save, and the checkbox's press area is as high", async () => {
    const { BAR_BUTTON, BAR_GROUP } = (await import(path.join(WEB, "shared", "filters", "index.ts"))) as Record<string, string>;
    const button = BAR_BUTTON!.split(" ");
    expect(classesOf(await head(true, 0), "div")[1]).toEqual(BAR_GROUP!.split(" "));
    expect(classesOf(await head(true, 0), "button")).toEqual([button, button]);
    for (const changed of [1, 120]) expect(classesOf(await head(true, changed), "button")).toEqual([[...button, "text-fg!"], button]);
    expect(classesOf(await head(true, 0), "label")[0]).toContain("size-(--tmb-bar-control)");
  });

  test("Apply and Cancel follow the checkbox, and only while selecting", async () => {
    const names = (html: string) => [...html.matchAll(/<(?:input|button)[^>]*? aria-label="([^"]*)"/g)].map(([, name]) => name);
    expect(names(await head(false, 0))).toEqual(["Select issues"]);
    expect(await head(false, 0)).not.toContain("tmb-control");
    expect(names(await head(true, 0))).toEqual(["Select all issues shown", "No changes to apply", "Cancel"]);
  });

  test("no checkbox holds a check mark: checked is filled, unchecked is hollow, and some selected is a dash in a hollow box", () => {
    const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
    const rules = [...css.matchAll(/(\.tmb-select-box[^{}]*)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({ selectors: selectors!.split(",").map((selector) => selector.trim()), body: body! }));
    const drawn = (selector: string) => rules.filter(({ selectors }) => selectors.includes(selector)).map(({ body }) => body).join("");
    expect(drawn(".tmb-select-box")).toContain("background: transparent;");
    expect(drawn(".tmb-select-box:checked")).toContain("background: var(--tmb-teal);");
    expect(drawn(".tmb-select-box:indeterminate")).not.toContain("background");
    expect(rules.flatMap(({ selectors }) => selectors).filter((selector) => selector.includes("::"))).toEqual([".tmb-select-box:indeterminate::before", '.tmb-select-box[data-held="some"]::before']);
    expect(drawn(".tmb-select-box:indeterminate::before")).toMatch(/width: 8px;\s+height: 2px;/);
  });
});

test("a click on a row while a change's menu is open only closes the menu", async () => {
  const steps: SelectStep[] = [{ box: true }, { row: "a" }, { menu: "Set priority", items: [] }, { row: "b" }, { row: "b" }];
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "issue-filters-render.ts"), JSON.stringify([issue("a"), issue("b")]), "#/issues", "select", JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  const [, , opened, closed, pressed] = JSON.parse(out) as SelectView[];
  expect(opened!.menu).not.toEqual([]);
  expect([closed!.menu, closed!.count, pressed!.count]).toEqual([[], "1 selected", "2 selected"]);
});

test("labels ticked are kept as the menu closes by a click outside, Tab, Enter or its own button, dropped by Escape, and none is sent", async () => {
  const LABELS = "Change labels";
  const closedBy = async (...closing: SelectStep[]) => {
    const steps: SelectStep[] = [{ box: true }, { row: "a" }, { menu: LABELS, items: ["ui", "api"] }, ...closing];
    const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "issue-filters-render.ts"), JSON.stringify([issue("a", { repo: "shop", labels: ["api"] })]), "#/issues", "select", JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (code !== 0) throw new Error(err);
    const view = (JSON.parse(out) as SelectView[]).at(-1)!;
    return { menu: view.menu, changes: view.rows[0]!.changes, count: view.count, sent: view.sent };
  };
  const kept = { menu: [], changes: ["+ui", "−api"], count: "1 selected · 1 to save", sent: [] };
  const ways: SelectStep[] = [{ outside: true }, { key: "Tab" }, { key: "Enter" }, { press: LABELS }];
  expect(await Promise.all(ways.map((way) => closedBy(way)))).toEqual(ways.map(() => kept));
  const dropped = { menu: [], changes: [], count: "1 selected", sent: [] };
  expect(await closedBy({ key: "Escape" })).toEqual(dropped);
  expect(await closedBy({ key: "Escape" }, { menu: LABELS, items: [] }, { outside: true })).toEqual(dropped);
});

test("several repos offer only the values all of them have, and a mirrored issue only GitHub's milestones", () => {
  const options = (types: string[], milestones: [string, boolean][]) => ({ types, milestones: milestones.map(([title, on_remote]) => ({ title, state: "open", on_remote })) }) as unknown as IssueOptions;
  const repos = [options(["Bug", "Docs", "Task"], [["v1", true], ["v2", true]]), options(["Task", "Bug"], [["v2", false], ["v1", true]])];
  const values = (field: string, onRemoteOnly = false) => choicesOfAll(repos, field, onRemoteOnly).map(({ value }) => value);
  expect(values("type")).toEqual(["Bug", "Task"]);
  expect(values("milestone")).toEqual(["v1", "v2"]);
  expect(values("milestone", true)).toEqual(["v1"]);
});
