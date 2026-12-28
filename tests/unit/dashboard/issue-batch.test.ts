// Selecting rows of the Issues list and changing them together: which rows a press selects, what all or some of them
// hold, which issues a change is sent for and at what pace, and what is said of those changed, waiting and failed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ApiError as ApiErrorClass, BatchChange, BatchResult, IssueOptions, Row, runBatch as RunBatch, alreadyHolds as AlreadyHolds } from "../../../src/dashboard/web/api/index.ts";
import { valuesToSend } from "../../../src/dashboard/web/api/issueWrites.ts";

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
const { heldBy, NONE_SELECTED, onlyShown, pressed } = (await import(path.join(WEB, "views", "issues", "selection.ts"))) as SelectionModule;
const { resultWords } = (await import(path.join(WEB, "views", "issues", "batchWords.ts"))) as { resultWords(result: BatchResult): string[] };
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

describe("running a change", () => {
  const issues = ["a", "b", "c", "d", "e", "f"].map((id) => issue(id));
  const waits = (state: string) => new ApiError(409, { error: "refused", message: "kept", pending: [{ id: "p", field: "priority", value: "high", state, askedAt: "" }] });

  test("sends at most four at a time and tells how far it is", async () => {
    let [running, most] = [0, 0];
    const told: string[] = [];
    const result = await runBatch(
      issues,
      HIGH,
      async () => {
        most = Math.max(most, (running += 1));
        await Bun.sleep(1);
        running -= 1;
      },
      ({ at, total }) => told.push(`${at} of ${total}`),
    );
    expect(most).toBe(4);
    expect([told[0], told.at(-1)]).toEqual(["1 of 6", "6 of 6"]);
    expect(result).toEqual({ change: HIGH, changed: 6, waiting: 0, failed: [] });
  });

  test("tells apart what is changed, what waits for GitHub and what failed, in the list's order", async () => {
    const answers: Record<string, Error> = { a: new Error("no answer"), b: waits("waiting"), d: waits("conflict"), e: new ApiError(409, { error: "conflict", message: "GitHub holds low", conflicts: [{ field: "priority" }] }) };
    const send = async ({ id }: Row) => {
      const error = answers[String(id)];
      if (error) throw error;
    };
    const result = await runBatch(issues, HIGH, send, () => {});
    expect([result.changed, result.waiting]).toEqual([2, 1]);
    expect(result.failed.map(({ issue, reason }) => [issue["id"], reason])).toEqual([["a", "no answer"], ["d", "kept"], ["e", "GitHub holds low"]]);
    expect(resultWords(result)).toEqual(["Changed 2 issues", "1 waits for GitHub", "3 not changed"]);
  });

  test("says pins as pins, one as one, and a change nobody needed", () => {
    const words = (change: BatchChange, changed: number, waiting = 0) => resultWords({ change, changed, waiting, failed: [] });
    expect(words({ kind: "pin", pin: true }, 1)).toEqual(["Pinned 1 issue"]);
    expect(words({ kind: "pin", pin: false }, 3)).toEqual(["Unpinned 3 issues"]);
    expect(words(HIGH, 0, 2)).toEqual(["Changed 0 issues", "2 wait for GitHub"]);
    expect(words(HIGH, 0)).toEqual(["Nothing to change: every selected issue already has it"]);
  });
});

test("several repos offer only the values all of them have, and a mirrored issue only GitHub's milestones", () => {
  const options = (types: string[], milestones: [string, boolean][]) => ({ types, milestones: milestones.map(([title, on_remote]) => ({ title, state: "open", on_remote })) }) as unknown as IssueOptions;
  const repos = [options(["Bug", "Docs", "Task"], [["v1", true], ["v2", true]]), options(["Task", "Bug"], [["v2", false], ["v1", true]])];
  const values = (field: string, onRemoteOnly = false) => choicesOfAll(repos, field, onRemoteOnly).map(({ value }) => value);
  expect(values("type")).toEqual(["Bug", "Task"]);
  expect(values("milestone")).toEqual(["v1", "v2"]);
  expect(values("milestone", true)).toEqual(["v1"]);
});
