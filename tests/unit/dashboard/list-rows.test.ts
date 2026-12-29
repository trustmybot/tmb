// The shared rows of a list whose rows can only be pinned and unpinned: what waits on a row until Apply, what a refused pin
// says, and the rows that cannot be pinned or have no page of their own.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ListedRow, RowsStep, RowsView } from "./list-rows-render.ts";

setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "list-rows-render.ts");
const run = (title: string): ListedRow => ({ id: title.toLowerCase(), title, kind: "run", href: `#/runs/${title.toLowerCase()}` });
const ROWS: ListedRow[] = [run("A"), run("B"), { id: "remote", title: "Remote", kind: "remote_check" }, run("C"), run("D")];

async function steps(pinned: string[], ...taken: RowsStep[]): Promise<RowsView[]> {
  const child = Bun.spawn([process.execPath, RENDER, JSON.stringify(ROWS), JSON.stringify(pinned), JSON.stringify(taken)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as RowsView[];
}
const last = async (pinned: string[], ...taken: RowsStep[]) => (await steps(pinned, ...taken)).at(-1)!;

const selected = (view: RowsView) => view.rows.filter((row) => row.checkbox?.checked).map((row) => row.title);
const pinnedRows = (view: RowsView) => view.rows.filter((row) => row.pinned).map((row) => row.title);
const changes = (view: RowsView) => Object.fromEntries(view.rows.filter((row) => row.changes.length > 0).map((row) => [row.title, row.changes]));

describe("a list that only pins and unpins", () => {
  test("before selecting, the head has one checkbox named for the list's rows, and no row has a checkbox or a pin button", async () => {
    const view = await last(["d"]);
    expect(view.box).toEqual({ name: "Select runs", checked: false, mixed: false });
    expect([pinnedRows(view), view.count, view.pinButtonsOnRows]).toEqual([["D"], null, 0]);
    expect(view.rows.map((row) => row.checkbox)).toEqual([null, null, null, null, null]);
  });

  test("a pinned row stands above the others and is not repeated among them", async () => {
    expect((await last(["d", "b"])).rows.map(({ title, pinned }) => [title, pinned])).toEqual([["D", true], ["B", true], ["A", false], ["Remote", false], ["C", false]]);
  });

  test("several rows are pinned and unpinned: the changes wait on their rows in their places, and Apply sends them together, unpins first", async () => {
    const views = await steps(["d"], { box: true }, { row: "D" }, { press: "Unpin" }, { row: "D" }, { row: "A" }, { row: "B" }, { press: "Pin" }, { press: "Apply changes to 3 runs" });
    const [off, on, one] = views;
    expect(off!.head).not.toContain("Cancel");
    const [waiting, applied] = views.slice(-2);
    expect(on!.head.slice(0, 2)).toEqual(["[No changes to apply]", "Cancel"]);
    expect(on!.head).toEqual(expect.arrayContaining(["[Pin]", "[Unpin]"]));
    expect(on!.head.join()).not.toMatch(/Sort/);
    expect([on!.count, one!.count]).toEqual(["0 selected", "1 selected"]);
    expect(changes(waiting!)).toEqual({ D: ["Unpin"], A: ["Pin"], B: ["Pin"] });
    expect([waiting!.count, waiting!.sent, pinnedRows(waiting!)]).toEqual(["2 selected · 3 to save", [], ["D"]]);
    expect(applied!.sent[0]).toBe("pins/runs/unpin d");
    expect(applied!.sent.slice(1).sort()).toEqual(["pins/runs/pin a", "pins/runs/pin b"]);
    expect([pinnedRows(applied!).sort(), applied!.report, applied!.count, changes(applied!)]).toEqual([["A", "B"], "Changed 3 runs", null, {}]);
  });

  test("a change back drops out", async () => {
    const view = await last(["d"], { box: true }, { row: "A" }, { press: "Pin" }, { press: "Unpin" });
    expect([changes(view), view.count]).toEqual([{}, "1 selected"]);
  });

  test.each<[string, RowsStep]>([["Cancel", { press: "Cancel" }], ["Escape", { key: "Escape" }]])("%s drops the changes, sends nothing and ends selecting", async (_, leaving) => {
    const view = await last(["d"], { box: true }, { row: "A" }, { press: "Pin" }, leaving);
    expect([changes(view), view.sent, view.count, pinnedRows(view), view.box.name]).toEqual([{}, [], null, ["D"], "Select runs"]);
  });

  test("a pin past the cap is named with its reason and stays chosen and selected", async () => {
    const view = await last(["d", "c"], { box: true }, { row: "A" }, { press: "Pin" }, { press: "Apply changes to 1 run" });
    expect([view.report, view.failures]).toEqual(["1 run not changed", ["A: Runs keeps at most 2 pinned rows per repo; unpin one before pinning another."]]);
    expect([selected(view), changes(view), pinnedRows(view), view.failureLinks]).toEqual([["A"], { A: ["Pin"] }, ["D", "C"], 1]);
  });

  test("a row that cannot be pinned has a disabled checkbox that says so, takes no press, and select all and a range leave it out", async () => {
    const views = await steps([], { box: true }, { row: "Remote" }, { row: "Remote", key: " " }, { box: true }, { box: true }, { row: "B" }, { row: "D", shift: true });
    expect(views[1]!.rows.find((row) => row.title === "Remote")!.checkbox).toEqual({ name: "Remote cannot be pinned", checked: false, disabled: true });
    expect([selected(views[2]!), selected(views[3]!)]).toEqual([[], []]);
    expect([selected(views[4]!), views[4]!.box]).toEqual([["A", "B", "C", "D"], { name: "Select all runs shown", checked: true, mixed: false }]);
    expect(selected(views[5]!)).toEqual([]);
    expect([selected(views[7]!), views[7]!.box.mixed]).toEqual([["B", "C", "D"], true]);
  });

  test("Space selects a row, and Enter opens its page", async () => {
    const [, , spaced, entered] = await steps([], { box: true }, { row: "A", key: " " }, { row: "A", key: "Enter" });
    expect([selected(spaced!), spaced!.hash, entered!.hash]).toEqual([["A"], "#/runs", "#/runs/a"]);
  });
});

test("a press on a row opens its page, and a row with no page of its own takes no focus and opens nothing", async () => {
  const [before, clicked, entered] = await steps([], { row: "Remote" }, { row: "Remote", key: "Enter" });
  expect(before!.rows.map((row) => row.focusable)).toEqual([true, true, false, true, true]);
  expect([clicked!.hash, entered!.hash]).toEqual(["#/runs", "#/runs"]);
  expect((await last([], { row: "B" })).hash).toBe("#/runs/b");
});
