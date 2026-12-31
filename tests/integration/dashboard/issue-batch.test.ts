// Several issues of the Issues page changed at once, against a running dashboard: changes of every field are collected on several issues and
// saved by one Apply, with an issue refused, by the engine or as it changed elsewhere, named with its reason and left selected with its change.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor } from "../../../src/engine/record/index.ts";
import { openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { gitRepo } from "../../lib/project.ts";
import { usingStore } from "../../lib/record.ts";
import { SYNC_OFF } from "../../lib/values.ts";
import type { BatchStep, BatchView } from "./issue-batch-render.ts";
import { type RunningDashboard, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const LABELS = { groups: { kind: { labels: { "kind/ui": "The pages.", "kind/api": "The routes.", "kind/cli": "The commands." } } } };

let project: string;
let server: RunningDashboard;
const made: Record<string, string> = {};

const withStore = <T>(use: (store: Store) => T): T => usingStore(openProjectStore(project, { create: false }), use);
const issueOf = (title: string) => withStore((store) => store.getIssue(made[title]!)!);

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-batch-")));
  gitRepo(project, { "README.md": "batch\n" });
  usingStore(openProjectStore(project, { create: true }), (store) => {
    writeSetting(store, HUMAN, "sync", SYNC_OFF);
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "labels", LABELS);
    const labels: Record<string, string[]> = { First: ["kind/ui"], Second: ["kind/api"], Third: ["kind/ui", "kind/api"], Busy: [] };
    for (const [title, held] of Object.entries(labels)) {
      made[title] = store.createIssue(HUMAN, { title, body: "" });
      store.updateIssue(HUMAN, made[title]!, { assignees: title === "Busy" ? ["kim"] : [], labels: held, status: "todo", type: "Bug", priority: "low" });
    }
    store.milestones.createMilestone(HUMAN, { title: "v1", repoId: store.registerRepo(HUMAN, null) });
    store.appendTask(PLANNER, { issueId: made["Busy"]!, title: "Still open", state: "in_progress", kind: "code" });
  });
  server = await spawnDashboard(project);
}, 60_000);

afterAll(() => {
  server?.process.kill("SIGTERM");
  rmSync(project, { recursive: true, force: true });
});

async function page(steps: BatchStep[], hash = "#/issues?sort=opened_at&order=asc"): Promise<BatchView[]> {
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "issue-batch-render.ts"), server.url, hash, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  return JSON.parse(out) as BatchView[];
}

const selected = (view: BatchView) => view.rows.filter((row) => row.selected).map((row) => row.title);
const ACTIONS = ["Mark as", "Set priority", "Set type", "Change labels", "Set milestone", "Change assignees", "Pin", "Unpin"];

describe("selecting", () => {
  test("the head's one checkbox turns it on, then selects and clears every row, and a row is turned over by a press, Space and a range", async () => {
    const [on, one, range, spaced, every, none, off] = await page([{ box: true }, { row: "First" }, { row: "Third", shift: true }, { row: "Second", space: true }, { box: true }, { box: true }, { press: "Cancel" }]);
    expect(on!.box).toEqual({ name: "Select all issues shown", checked: false, mixed: null });
    expect(on!.rows).toEqual(["First", "Second", "Third", "Busy"].map((title) => ({ title, pinned: false, selected: false })));
    expect([on!.count, on!.live, on!.pinButtons]).toEqual(["0 selected", "polite", 0]);
    expect(on!.head).toEqual(["No changes to apply", "Cancel", ...on!.head.slice(2, -8), ...ACTIONS.map((name) => `[${name}]`)]);
    expect([one!.count, one!.box!.mixed, one!.hash]).toEqual(["1 selected", "mixed", on!.hash]);
    expect(selected(range!)).toEqual(["First", "Second", "Third"]);
    expect(selected(spaced!)).toEqual(["First", "Third"]);
    expect([every!.count, every!.box!.checked, every!.box!.mixed]).toEqual(["4 selected", true, null]);
    expect(none!.count).toBe("0 selected");
    expect([off!.count, off!.box!.name, off!.rows[0]!.selected]).toEqual([null, "Select issues", null]);
    expect(off!.head).toContain("Filter by status and priority");
  });

  test("Escape closes an open menu first and then ends selecting, and rows a search leaves out are dropped", async () => {
    const [, , menu, closed, narrowed, back, ended] = await page([
      { box: true },
      { box: true },
      { menu: "Change labels", items: [] },
      { key: "Escape" },
      { goTo: "#/issues?label=kind/ui" },
      { goTo: "#/issues?sort=opened_at&order=asc" },
      { key: "Escape" },
    ]);
    expect(menu!.menu).toEqual([["kind/ui", "mixed"], ["kind/api", "mixed"], ["kind/cli", "false"], ...menu!.menu.slice(3)]);
    expect(menu!.menu.filter(([, checked]) => checked === null)).toEqual([]);
    expect([closed!.menu, closed!.count]).toEqual([[], "4 selected"]);
    expect(narrowed!.count).toBe("2 selected");
    expect(selected(back!)).toEqual(["First", "Third"]);
    expect(ended!.count).toBeNull();
  });
});

const changes = (view: BatchView) => Object.fromEntries(view.rows.flatMap(({ title, changes }) => (changes ? [[title, changes]] : [])));

describe("changing", () => {
  test("several changes on several issues, each its own, are saved by one Apply, and nothing is sent or read before", async () => {
    const views = await page([
      { box: true },
      { row: "First" },
      { menu: "Set priority", items: ["High"] },
      { menu: "Set milestone", items: ["v1"] },
      { menu: "Change assignees", items: ["kim"] },
      { outside: true },
      { row: "Second" },
      { menu: "Set type", items: ["No type"] },
      { row: "First" },
      { menu: "Change labels", items: ["kind/ui"] },
      { key: "Enter" },
      { press: "Apply changes to 2 issues" },
    ]);
    const [before, saved] = views.slice(-2);
    expect(changes(before!)).toEqual({ First: ["Low → High", "Bug → No type", "No milestone → v1", "+kim"], Second: ["Bug → No type", "+kind/ui"] });
    expect([before!.writes, before!.listReads, before!.report]).toEqual([[], views[0]!.listReads, null]);
    expect([saved!.report, saved!.count, saved!.failures, changes(saved!)]).toEqual(["Changed 2 issues", null, [], {}]);
    expect(saved!.writes).toHaveLength(6);
    const now = Object.fromEntries(["First", "Second", "Third"].map((title) => [title, issueOf(title)]));
    expect(now["First"]).toMatchObject({ priority: "high", type: null, milestone: "v1", assignees: ["kim"] });
    expect(now["Second"]).toMatchObject({ priority: "low", type: null, assignees: [] });
    expect(["First", "Second"].map((title) => now[title]!.labels.filter((label) => label.startsWith("kind/")).toSorted())).toEqual([["kind/ui"], ["kind/api", "kind/ui"]]);
    expect(now["Third"]).toMatchObject({ priority: "low", type: "Bug" });
  });

  test("a wheel over issues that differ starts on a row that says so, and changes them only when a value is turned to and kept", async () => {
    const views = await page([
      { box: true },
      { row: "First" },
      { menu: "Set priority", items: ["High"] },
      { row: "Third" },
      { menu: "Set priority", items: [] },
      { key: "Enter" },
      { menu: "Set priority", items: ["Medium"], stays: true },
      { key: "Escape" },
      { menu: "Set priority", items: ["Urgent", "Medium"], stays: true },
      { key: "Enter" },
      { menu: "Set priority", items: [] },
    ]);
    const [opened, unturned, , dropped, , kept, same] = views.slice(4);
    expect(opened!.menu).toEqual([["Different values", "true"], ...["No priority", "Urgent", "High", "Medium", "Low"].map((name): [string, string] => [name, "false"])]);
    const untouched = changes(views[3]!);
    expect([unturned!, dropped!].map((view) => [view.menu, changes(view)])).toEqual(Array(2).fill([[], untouched]));
    expect(Object.values(changes(kept!)).map((words) => words.filter((change) => change.endsWith("→ Medium")).length)).toEqual([1, 1]);
    expect(same!.menu.filter(([, turnedTo]) => turnedTo === "true")).toEqual([["Medium", "true"]]);
    expect(same!.menu.map(([name]) => name)).not.toContain("Different values");
    expect(same!.writes).toEqual([]);
  });

  test("labels ticked are kept by a click outside and by Enter, dropped by Escape, and none is sent before Apply", async () => {
    const views = await page([
      { box: true },
      { row: "Busy" },
      { menu: "Change labels", items: ["kind/ui"] },
      { outside: true },
      { menu: "Change labels", items: ["kind/api"] },
      { key: "Enter" },
      { menu: "Change labels", items: ["kind/cli"] },
      { key: "Escape" },
      { press: "Apply changes to 1 issue" },
    ]);
    const [ticked, outside, , entered, , escaped, saved] = views.slice(2);
    expect(changes(ticked!)).toEqual({});
    expect([outside, entered, escaped].map((view) => [view!.menu, changes(view!)["Busy"], view!.writes])).toEqual([[[], ["+kind/ui"], []], [[], ["+kind/ui", "+kind/api"], []], [[], ["+kind/ui", "+kind/api"], []]]);
    expect([saved!.report, saved!.writes.length]).toEqual(["Changed 1 issue", 1]);
    expect(issueOf("Busy").labels.filter((label) => label.startsWith("kind/")).toSorted()).toEqual(["kind/api", "kind/ui"]);
  });

  test("a value changed elsewhere since the change was chosen is not overwritten, until it is chosen again", async () => {
    const views = await page([
      { box: true },
      { row: "First" },
      { row: "Third" },
      { menu: "Set priority", items: ["Urgent"] },
      { elsewhere: made["Third"]!, change: { priority: "medium" } },
      { press: "Apply changes to 2 issues" },
      { press: "Apply changes to 1 issue" },
      { menu: "Set priority", items: ["Urgent"] },
      { press: "Apply changes to 1 issue" },
    ]);
    const [failed, again, chosen, saved] = views.slice(-4);
    expect([failed!.report, selected(failed!), changes(failed!)]).toEqual(["Changed 1 issue, 1 not changed", ["Third"], { Third: ["Low → Urgent"] }]);
    expect(failed!.failures).toEqual([{ text: expect.stringMatching(/^Third: Changed elsewhere .*priority.* Choose the value again/), href: `#/issues/${made["Third"]}` }]);
    expect([again!.report, again!.writes.length]).toEqual(["1 issue not changed", 1]);
    expect(changes(chosen!)).toEqual({ Third: ["Medium → Urgent"] });
    expect([saved!.report, saved!.count]).toEqual(["Changed 1 issue", null]);
    expect(["First", "Third"].map((title) => issueOf(title).priority)).toEqual(["urgent", "urgent"]);
  });

  test("issues are pinned and unpinned, and one past the cap is named with the reason and stays selected", async () => {
    const [, , , pinned, cancelled, , , , unpinned] = await page([{ box: true }, { box: true }, { press: "Pin" }, { press: "Apply changes to 4 issues" }, { press: "Cancel" }, { box: true }, { box: true }, { press: "Unpin" }, { press: "Apply changes to 3 issues" }]);
    expect(pinned!.report).toBe("Changed 3 issues, 1 not changed");
    expect(pinned!.failures[0]!.text).toContain("Issues keeps at most 3 pinned rows per repo; unpin one before pinning another.");
    expect(pinned!.rows.filter((row) => row.selected)).toEqual([expect.objectContaining({ changes: ["Pin"] })]);
    expect(cancelled!.rows.filter((row) => row.pinned)).toHaveLength(3);
    expect(unpinned!.report).toBe("Changed 3 issues");
    expect(unpinned!.rows.some((row) => row.pinned)).toBe(false);
  });

  test("a status closes the issues it can, and names the one the engine refuses, which stays selected and open", async () => {
    const views = await page([{ box: true }, { box: true }, { menu: "Mark as", items: ["Done"] }, { press: "Apply changes to 4 issues" }]);
    const last = views.at(-1)!;
    expect(last.report).toBe("Changed 3 issues, 1 not changed");
    expect(last.failures).toEqual([{ text: expect.stringMatching(/^Busy: .*task/), href: `#/issues/${made["Busy"]}` }]);
    expect([last.count, selected(last), changes(last)]).toEqual(["1 selected · 1 to save", ["Busy"], { Busy: ["Todo → Done"] }]);
    expect(last.writes.map(({ body }) => [body["state"], body["status"]])).toEqual(Array(4).fill(["closed", "done"]));
    expect(["First", "Second", "Third", "Busy"].map((title) => [issueOf(title).state, issueOf(title).status])).toEqual([["closed", "done"], ["closed", "done"], ["closed", "done"], ["open", "todo"]]);
  });

  test("a status that is open opens closed issues again, and the filters come back with their own", async () => {
    const views = await page([{ box: true }, { box: true }, { menu: "Mark as", items: ["Backlog"] }, { press: "Apply changes to 3 issues" }], "#/issues?state=closed");
    expect(views[3]!.report).toBe("Changed 3 issues");
    expect(["First", "Second", "Third"].map((title) => [issueOf(title).state, issueOf(title).status])).toEqual(Array(3).fill(["open", "backlog"]));
    expect(views[3]!.head).toContain("Filter by status and priority");
  });
});
