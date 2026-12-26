// The Code Graph's Update button: when it shows and what it says, the request it copies, and what a person
// gets where the browser gives the page no clipboard.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { UpdateReport } from "./update-button-render.ts";

setDefaultTimeout(30_000);

const { staleWords, updateRequest } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "updateRequest.ts"));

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
  test("stands left of Search with the warning icon while something is stale, described by the counts", () => {
    expect(report.stale.buttons).toEqual(["Update", "Search"]);
    expect(report.stale.button).toMatchObject({ icon: expect.stringContaining("octicon-alert"), tip: "1 area and 2 concepts need an update" });
  });

  test("is not there when nothing is stale, nor on another level", () => {
    expect(report.current).toMatchObject({ buttons: ["Search"], button: null });
    expect(report.current.text).not.toContain("an update");
    expect(report.area.button).toBeNull();
  });

  test("copies the request, says so for a moment and opens nothing", () => {
    expect(report.copies).toEqual([REQUEST]);
    expect(report.copied).toMatchObject({ button: { text: "Copied", icon: expect.stringContaining("octicon-check") }, dialog: null });
    expect(report.later.button!.text).toBe("Update");
  });

  test("shows the request selected where there is no clipboard or it refuses, and never says Copied", () => {
    for (const shown of [report.refused, report.noClipboard]) expect(shown).toMatchObject({ button: { text: "Update" }, dialog: { request: REQUEST, selected: REQUEST, hasFocus: true } });
    expect(report.closed.dialog).toBeNull();
  });

  test("in a project of one repo, asks about this project's repo", () => {
    expect(report.oneRepo.dialog!.request).toStartWith("@bro In the code graph of this project's repo, 1 area and 2 concepts");
  });
});

describe("the words for what is stale", () => {
  test("count areas and concepts, in the singular for one alone, and are none when nothing is stale", () => {
    expect(staleWords({ areas: names(1), concepts: names(20) })).toBe("1 area and 20 concepts need an update");
    expect(staleWords({ areas: [], concepts: names(1) })).toBe("1 concept needs an update");
    expect(staleWords({ areas: names(2), concepts: [] })).toBe("2 areas need an update");
    expect(staleWords({ areas: [], concepts: [] })).toBeNull();
  });

  test("the request names every one, and has no heading over nothing", () => {
    const request = updateRequest({ areas: [], concepts: names(300) }, "tmb") as string;
    expect(request.split("\n").filter((line) => line.startsWith("- "))).toEqual(names(300).map((name) => `- ${name}`));
    expect(request).not.toContain("Areas:");
    expect(updateRequest({ areas: ["web"], concepts: [] }, "tmb")).toContain("1 area no longer matches the code");
  });
});
