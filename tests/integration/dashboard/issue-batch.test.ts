// Several issues of the Issues page changed at once, against a running dashboard: the status, the labels and the pin, with
// an issue the engine refuses named with its reason and left selected, those that hold the value not sent, and labels nobody touched kept.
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
      store.updateIssue(HUMAN, made[title]!, { labels: held, status: "todo", type: "Bug", priority: "low" });
    }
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
    expect(on!.head).toEqual([...on!.head.slice(0, -9), ...ACTIONS.map((name) => `[${name}]`), "Cancel"]);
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
      { escape: true },
      { goTo: "#/issues?label=kind/ui" },
      { goTo: "#/issues?sort=opened_at&order=asc" },
      { escape: true },
    ]);
    expect(menu!.menu).toEqual([["kind/ui", "mixed"], ["kind/api", "mixed"], ["kind/cli", "false"], ...menu!.menu.slice(3)]);
    expect(menu!.menu.at(-1)).toEqual(["Apply to 4 issues", null]);
    expect([closed!.menu, closed!.count]).toEqual([[], "4 selected"]);
    expect(narrowed!.count).toBe("2 selected");
    expect(selected(back!)).toEqual(["First", "Third"]);
    expect(ended!.count).toBeNull();
  });
});

describe("changing", () => {
  test("labels are added and removed for each issue, those not touched stay, and an issue that needs nothing is not sent", async () => {
    const views = await page([{ box: true }, { row: "First" }, { row: "Third", shift: true }, { menu: "Change labels", items: ["kind/ui", "Apply to 3 issues"] }]);
    const last = views.at(-1)!;
    expect([last.report, last.count, last.failures]).toEqual(["Changed 1 issue", "0 selected", []]);
    expect(last.writes).toEqual([{ path: `/api/issues/${made["Second"]}/edit`, body: { updated_at: expect.any(String), labels: ["kind/api", "kind/ui"] } }]);
    expect(["First", "Second", "Third"].map((title) => issueOf(title).labels.toSorted())).toEqual([["kind/ui"], ["kind/api", "kind/ui"], ["kind/api", "kind/ui"]]);
  });

  test("issues are pinned and unpinned, and one past the cap is named with the reason and stays selected", async () => {
    const [, , pinned, dismissed, , unpinned] = await page([{ box: true }, { box: true }, { press: "Pin" }, { press: "Dismiss" }, { box: true }, { press: "Unpin" }]);
    expect(pinned!.report).toBe("Pinned 3 issues, 1 not pinned");
    expect(pinned!.failures[0]!.text).toContain("Issues keeps at most 3 pinned rows per repo; unpin one before pinning another.");
    expect(pinned!.rows.filter((row) => row.pinned)).toHaveLength(3);
    expect(selected(pinned!)).toEqual(pinned!.rows.filter((row) => !row.pinned).map((row) => row.title));
    expect(dismissed!.report).toBeNull();
    expect(unpinned!.report).toBe("Unpinned 3 issues");
    expect(unpinned!.rows.some((row) => row.pinned)).toBe(false);
  });

  test("a status closes the issues it can, and names the one the engine refuses, which stays selected and open", async () => {
    const views = await page([{ box: true }, { box: true }, { menu: "Mark as", items: ["Done"] }]);
    const last = views.at(-1)!;
    expect(last.report).toBe("Changed 3 issues, 1 not changed");
    expect(last.failures).toEqual([{ text: expect.stringMatching(/^Busy: .*task/), href: `#/issues/${made["Busy"]}` }]);
    expect([last.count, selected(last)]).toEqual(["1 selected", ["Busy"]]);
    expect(last.writes.map(({ body }) => [body["state"], body["status"]])).toEqual(Array(4).fill(["closed", "done"]));
    expect(["First", "Second", "Third", "Busy"].map((title) => [issueOf(title).state, issueOf(title).status])).toEqual([["closed", "done"], ["closed", "done"], ["closed", "done"], ["open", "todo"]]);
  });

  test("a status that is open opens closed issues again, and the filters come back with their own", async () => {
    const views = await page([{ box: true }, { box: true }, { menu: "Mark as", items: ["Backlog"] }, { press: "Cancel" }], "#/issues?state=closed");
    expect(views[2]!.report).toBe("Changed 3 issues");
    expect(["First", "Second", "Third"].map((title) => [issueOf(title).state, issueOf(title).status])).toEqual(Array(3).fill(["open", "backlog"]));
    expect(views[3]!.head).toContain("Filter by status and priority");
  });
});
