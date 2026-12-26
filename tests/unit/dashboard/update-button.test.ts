// The Code Graph's Update button: when it shows, the update it starts with one press, what stands in its place
// while the update runs, and the line that says how it ended.
import { Database } from "bun:sqlite";
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { parseRunFilters, parseRunSort } from "../../../src/dashboard/record/run-filters.ts";
import { openRecord } from "../../lib/record.ts";
import type { UpdateReport } from "./update-button-render.ts";

setDefaultTimeout(30_000);

const { endWords, namesBehind, outputOf, staleWords, stepWords } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "updateWords.ts"));

const names = (count: number) => Array.from({ length: count }, (_, i) => `Part ${i + 1}`);

let report: UpdateReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "update-button-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (exit !== 0) throw new Error(`update-button-render.ts exited ${exit}: ${err}`);
  report = JSON.parse(out) as UpdateReport;
});

describe("the Update button", () => {
  test("stands left of Search with the warning icon while something is stale, described by the counts", () => {
    expect(report.stale.buttons).toEqual(["Update", "Search"]);
    expect(report.stale).toMatchObject({ button: { icon: expect.stringContaining("octicon-alert") }, tip: "1 area and 2 concepts need an update" });
  });

  test("is not there when nothing is stale, nor on another level", () => {
    expect(report.current).toMatchObject({ buttons: ["Search"], button: null });
    expect(report.area.button).toBeNull();
  });

  test("one press starts the update with the page's token and asks nothing; Stop stops it", () => {
    expect(report.posts.slice(0, 2)).toEqual([
      { path: "graph/update", body: {}, token: "page-token" },
      { path: "graph/update/stop", body: {}, token: "page-token" },
    ]);
  });

  test("while the update runs, its place says Updating with an icon, the step in words and Stop", () => {
    expect(report.building).toMatchObject({ buttons: ["Stop", "Search"], updating: { text: "Updating", hasIcon: true, href: null }, tip: "Building the code graph", end: null });
    expect(report.writing).toMatchObject({ updating: { text: "Updating", href: "#/runs?q=RUN1" }, tip: "An agent is updating 1 area and 20 concepts" });
  });

  test("with a repo chosen, its link opens Runs with the run found, though a curator's run is in no repo", async () => {
    const { href } = report.inRepo.updating!;
    expect(href).toBe("#/runs?account=octocat&q=RUN1");
    const record = openRecord({ repos: { "shop-api": { base_branch: "main" } } });
    try {
      const runId = record.store.appendRun({ kind: "agent", role: "curator", host: "claude-code" }, { role: "curator", startedAt: "2026-01-01T10:00:00.000Z" });
      const db = new Database(record.path, { readonly: true });
      const params = new URLSearchParams(href!.split("?")[1]!.replace("RUN1", runId));
      const read = (repo?: string) => new RecordQueries(db).runList({ filters: parseRunFilters(params), sort: parseRunSort(params), offset: 0 }, repo).rows.map(({ row }) => row.id);
      expect(read(params.get("repo") ?? undefined)).toEqual([runId]);
      expect(read("shop-api")).toEqual([]);
      db.close();
    } finally {
      record.close();
    }
  });

  test("a page opened while it runs shows the same, also with nothing stale and on another level", () => {
    expect(report.reloaded).toEqual(report.writing);
    expect(report.onArea).toEqual(report.writing);
  });

  test("once told to stop, says so until the update ended", () => {
    expect(report.stopping).toMatchObject({ button: { text: "Stopping", disabled: true }, updating: { text: "Updating" } });
  });

  test("a refused start says why beside the button, which stays", () => {
    expect(report.refused).toMatchObject({ button: { text: "Update", disabled: false }, refused: "Not started: api is being updated, and one repo is updated at a time; try again once it ended" });
  });
});

describe("the line of an update's end", () => {
  test("shows with an icon, the names behind it, and the graph read again, whose stale entries keep the button", () => {
    expect(report.ended).toMatchObject({ button: { text: "Update" }, tip: "1 area needs an update", end: { text: "Update done: 1 renewed, 1 removed, 1 left.", state: "done", hasIcon: true, names: null } });
    expect(report.mapReads.onceEnded).toBeGreaterThan(report.mapReads.whileRunning);
    expect(report.named.end!.names).toBe("Areas still out of dateweb" + "Concepts removed though the agent was not asked toLogin");
  });

  test("goes when dismissed, and is not there for an update that ended before the page was opened", () => {
    expect(report.dismissed.end).toBeNull();
    expect(report.endedBefore.end).toBeNull();
    expect(report.busy.end).toMatchObject({ state: "busy", hasIcon: true });
  });

  const outcome = { state: "done", runId: null, nothingOutOfDate: false, renewed: 0, removed: 0, left: 0, leftNames: { areas: [], concepts: [] }, removedUnasked: { areas: [], concepts: [] }, failedStep: null, reason: null };

  test.each([
    [{ renewed: 19, removed: 1, left: 1 }, "Update done: 19 renewed, 1 removed, 1 left."],
    [{ nothingOutOfDate: true }, "Nothing was out of date: every area and concept still matches code that exists."],
    [{ state: "busy", left: 3, reason: "a curator is running" }, "Update not started: another agent is updating areas and concepts in this project. Try again once it has ended."],
    [{ state: "stopped" }, "Update stopped."],
    [{ state: "stopped", renewed: 2, left: 4 }, "Update stopped: 2 renewed, 0 removed, 4 left."],
    [{ state: "failed", left: 4, reason: "the project is frozen" }, "Update failed: the project is frozen."],
    [{ state: "failed", renewed: 1, left: 3, reason: "the host exited with code 1" }, "Update failed: the host exited with code 1. Before that: 1 renewed, 0 removed, 3 left."],
    [{ state: "failed", reason: "error: no code-graph\n  at load" }, "Update failed: it ended without a result. Its last output is below."],
  ])("%j reads as one line", (part, words) => {
    expect(endWords({ ...outcome, ...part })).toBe(words);
  });

  test("a reason of one line is in the line, and one of several stands under it", () => {
    expect(outputOf("frozen")).toBeNull();
    expect(outputOf("error\n  at load")).toBe("error\n  at load");
  });

  test("has no names behind it when nothing is left or gone unasked", () => {
    expect(namesBehind(outcome)).toEqual([]);
    expect(namesBehind({ ...outcome, leftNames: { areas: [], concepts: ["Paging"] }, removedUnasked: { areas: ["web"], concepts: [] } })).toEqual([
      { heading: "Concepts still out of date", names: ["Paging"] },
      { heading: "Areas removed though the agent was not asked to", names: ["web"] },
    ]);
  });
});

test("the words for what is stale and for a step count areas and concepts, in the singular for one alone", () => {
  expect(staleWords({ areas: names(1), concepts: names(20) })).toBe("1 area and 20 concepts need an update");
  expect(staleWords({ areas: [], concepts: names(1) })).toBe("1 concept needs an update");
  expect(staleWords({ areas: names(2), concepts: [] })).toBe("2 areas need an update");
  expect(staleWords({ areas: [], concepts: [] })).toBeNull();
  expect(stepWords({ name: "building" })).toBe("Building the code graph");
  expect(stepWords({ name: "writing", areas: 0, concepts: 1 })).toBe("An agent is updating 1 concept");
});
