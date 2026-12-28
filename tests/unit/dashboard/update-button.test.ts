// The Code Graph's Update button: when it shows, the update it starts with one press, what stands in its place
// while the update runs, the line that says how it ended, and the request to copy for the outdated entries.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { UpdateReport } from "./update-button-render.ts";

setDefaultTimeout(30_000);

const { endWords, outputOf, staleWords, updateRequest } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "updateWords.ts"));

const REQUEST = `@bro In the code graph of the repo shop-api, 1 area and 2 concepts no longer match the code. Use the tmb-code-graph-knowledge skill to bring each one below up to date, or to remove it. This request approves nothing else.

Areas:
- web

Concepts:
- Paging
- Refund request`;

const names = (count: number) => Array.from({ length: count }, (_, i) => `Part ${i + 1}`);

let report: UpdateReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "update-button-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (exit !== 0) throw new Error(`update-button-render.ts exited ${exit}: ${err}`);
  report = JSON.parse(out) as UpdateReport;
});

describe("the Update button", () => {
  test("stands left of Copy request and Search with the warning icon while something is stale, described by the counts", () => {
    expect(report.stale.buttons).toEqual(["Update", "Copy request", "Search"]);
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

  test("while the update runs, its place says Updating with an icon, what it does and Stop, and links to no run", () => {
    expect(report.running).toMatchObject({ buttons: ["Stop", "Search"], updating: { text: "Updating", hasIcon: true, links: 0 }, tip: "Bringing the code graph up to date", end: null });
  });

  test("a page opened while it runs shows the same, also with nothing stale and on another level", () => {
    expect(report.reloaded).toEqual(report.running);
    expect(report.onArea).toEqual(report.running);
  });

  test("once told to stop, says so until the update ended", () => {
    expect(report.stopping).toMatchObject({ button: { text: "Stopping", disabled: true }, updating: { text: "Updating" } });
  });

  test("a refused start says why beside the button, which stays", () => {
    expect(report.refused).toMatchObject({ button: { text: "Update", disabled: false }, refused: "Not started: api is being updated, and one repo is updated at a time; try again once it ended" });
  });
});

describe("the line of an update's end", () => {
  test("says the graph is up to date and how much is outdated, and the graph read again keeps the buttons for it", () => {
    expect(report.ended).toMatchObject({
      buttons: ["Update", "Copy request", "Search"],
      tip: "1 area needs an update",
      end: { text: "The code graph is up to date. 1 area or concept is outdated.", state: "done", hasIcon: true },
    });
    expect(report.mapReads.onceEnded).toBeGreaterThan(report.mapReads.whileRunning);
  });

  test("goes when dismissed, and is not there for an update that ended before the page was opened", () => {
    expect(report.dismissed.end).toBeNull();
    expect(report.endedBefore.end).toBeNull();
    expect(report.failed.end).toEqual({ text: "Update failed: its base branch has no commit.", state: "failed", hasIcon: true });
  });

  const outcome = { state: "done", compared: null, areas: [], concepts: [], inOtherAreas: 0, outdatedBefore: 0, newFiles: [], newFilesInOtherAreas: 0, reason: null };

  test.each([
    [{}, "The code graph is up to date. No area or concept is outdated."],
    [{ outdatedBefore: 21 }, "The code graph is up to date. 21 areas and concepts are outdated."],
    [{ state: "stopped" }, "Update stopped."],
    [{ state: "failed", reason: "its base branch has no commit" }, "Update failed: its base branch has no commit."],
    [{ state: "failed", reason: "error: no code-graph\n  at load" }, "Update failed: it ended without a result. Its last output is below."],
  ])("%j reads as one line", (part, words) => {
    expect(endWords({ ...outcome, ...part })).toBe(words);
  });

  test("a reason of one line is in the line, and one of several stands under it", () => {
    expect(outputOf("no commit")).toBeNull();
    expect(outputOf("error\n  at load")).toBe("error\n  at load");
  });
});

describe("the request to copy", () => {
  test("names the outdated entries for a planner, and the button says it was copied and opens nothing", () => {
    expect(report.copies).toEqual([REQUEST]);
    expect(report.copied).toMatchObject({ buttons: ["Update", "Copied", "Search"], dialog: null });
  });

  test("shows selected where there is no clipboard or it refuses, and the button never says Copied", () => {
    for (const shown of [report.clipboardRefused, report.noClipboard]) {
      expect(shown).toMatchObject({ buttons: ["Update", "Copy request", "Search"], dialog: { request: REQUEST, selected: REQUEST, hasFocus: true } });
    }
    expect(report.closed.dialog).toBeNull();
  });

  test("names every entry, has no heading over nothing, and asks about this project's repo where that has no name", () => {
    const request = updateRequest({ areas: [], concepts: names(300) }, null) as string;
    expect(request).toStartWith("@bro In the code graph of this project's repo, 300 concepts no longer match the code.");
    expect(request.split("\n").filter((line) => line.startsWith("- "))).toEqual(names(300).map((name) => `- ${name}`));
    expect(request).not.toContain("Areas:");
    expect(updateRequest({ areas: ["web"], concepts: [] }, "tmb")).toContain("1 area no longer matches the code");
  });
});

test("the words for what is stale count areas and concepts, in the singular for one alone", () => {
  expect(staleWords({ areas: names(1), concepts: names(20) })).toBe("1 area and 20 concepts need an update");
  expect(staleWords({ areas: [], concepts: names(1) })).toBe("1 concept needs an update");
  expect(staleWords({ areas: names(2), concepts: [] })).toBe("2 areas need an update");
  expect(staleWords({ areas: [], concepts: [] })).toBeNull();
});
