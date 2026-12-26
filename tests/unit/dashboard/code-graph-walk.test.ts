// The Code Graph walked from the map to a function's callers: the path at the top follows each step, and the
// address alone shows it again, after a reload, the browser's back button and from an address of before.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { WalkReport } from "./code-graph-walk-render.ts";

setDefaultTimeout(30_000);

let report: WalkReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "code-graph-walk-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (exit !== 0) throw new Error(`code-graph-walk-render.ts exited ${exit}: ${err}`);
  report = JSON.parse(out) as WalkReport;
});

const TOP = ["Code Graph"];

describe("a walk through the Code Graph", () => {
  test("goes from the map to an area, a concept and its function, the path one part longer each time", () => {
    expect([report.map, report.area, report.concept, report.dock].map((shown) => shown.path)).toEqual([TOP, [...TOP, "web"], [...TOP, "web", "Dock"], [...TOP, "web", "Dock", "PageDock"]]);
    expect([report.map, report.area, report.concept, report.dock].map((shown) => shown.heading)).toEqual(["Top areas", "web", "Dock", "PageDock"]);
  });

  test("keeps the level shown and its path while the next one loads, and says so", () => {
    expect(report.whileLoading).toMatchObject({ path: [...TOP, "web"], heading: "web", statuses: ["Loading the next level…"] });
  });

  test("adds each caller followed after the function it came from, with the line of the call", () => {
    expect(report.dock.callers).toEqual(["PageNav:104"]);
    expect(report.nav).toMatchObject({ path: [...TOP, "web", "Dock", "PageDock", "PageNav"], heading: "PageNav", callers: ["App:76"] });
    expect(report.app).toMatchObject({ path: [...TOP, "web", "Dock", "PageDock", "PageNav", "App"], heading: "App" });
  });

  test("shows the same level and path after a reload, and each earlier one by the browser or the path", () => {
    expect(report.reloaded).toEqual(report.app);
    expect(report.backOnce).toEqual(report.nav);
    expect(report.byPath).toEqual(report.dock);
    expect(report.dropped).toEqual(report.area);
  });

  test("a function opened by a link of its own stands under its main area and its file", () => {
    expect(report.fresh.path).toEqual([...TOP, "web", "PageNav.tsx", "PageNav"]);
  });

  test("an unknown area names the closest", () => {
    expect(report.unknown.statuses).toEqual(['no area "wbe" in the code graph; the closest is web']);
  });
});

describe("inside an area", () => {
  const AREA = [...TOP, "dashboard"];

  test("a neighbour takes the area's place, however often one is chosen, and the path grows no longer", () => {
    expect(report.around.map(({ hash }) => hash)).toEqual(Array.from({ length: 6 }, (_, i) => `#/code?area=${i % 2 === 0 ? "core" : "dashboard"}`));
    expect(report.around.map((shown) => shown.path)).toEqual(Array.from({ length: 6 }, (_, i) => [...TOP, i % 2 === 0 ? "core" : "dashboard"]));
  });

  test("with an area open, nothing a neighbour or a closed box holds is read or drawn", () => {
    expect(report.areaReads).toEqual({ closed: ["dashboard"], open: ["dashboard", "dashboard-web"] });
    expect(report.inside.closed.columns).toEqual([["dashboard-web", "index.ts"]]);
    expect(report.inside.area.columns).toEqual([["dashboard-web", "index.ts"], ["ui", "app.ts"]]);
  });

  test("each box opens one column further right, which comes into view, down to a file and its function", () => {
    const { reading, area, folder, file, fn } = report.inside;
    expect(reading).toMatchObject({ columns: [["dashboard-web", "index.ts"], []], statuses: ["Loading…", "Loading dashboard-web…"] });
    expect(area).toMatchObject({ path: [...AREA, "dashboard-web"], heading: "dashboard-web", scrolledTo: "Inside dashboard-web" });
    expect(folder).toMatchObject({ path: [...AREA, "dashboard-web", "ui"], heading: "web/ui", scrolledTo: "Inside ui", columns: [["dashboard-web", "index.ts"], ["ui", "app.ts"], ["PageNav.tsx"]] });
    expect(folder.open.every((text) => text.endsWith("Open"))).toBe(true);
    expect(folder.open).toHaveLength(2);
    expect(file.path).toEqual([...AREA, "dashboard-web", "ui", "PageNav.tsx"]);
    expect(file.columns).toEqual([]);
    expect(fn).toMatchObject({ path: [...AREA, "dashboard-web", "ui", "PageNav.tsx", "PageDock"], heading: "PageDock" });
  });

  test("a reload and the path show the same boxes open again, and a second press on a box closes it with all to its right", () => {
    expect(report.inside.reloaded).toEqual({ ...report.inside.fn, scrolledTo: report.inside.reloaded.scrolledTo });
    expect(report.inside.byPath).toEqual(report.inside.folder);
    expect(report.inside.shut).toMatchObject({ hash: "#/code?area=dashboard", path: AREA, columns: report.inside.closed.columns, open: [] });
  });

  test("a neighbour with the focus marks with a word the boxes that link to it", () => {
    expect(report.linked.map((text) => text.endsWith("Linked"))).toEqual([true, false]);
  });

  test("a long column shows eight boxes and a button that shows them all in place", () => {
    expect(report.more.before).toHaveLength(8);
    expect(report.more.button).toBe("2 more: show all");
    expect(report.more.after).toHaveLength(10);
  });
});

describe("an address from before the graph held the areas and the concepts", () => {
  test("opens the same area or concept in the graph", () => {
    expect(report.oldArea).toMatchObject({ hash: "#/code?area=web", heading: "web" });
    expect(report.oldConcept).toMatchObject({ hash: "#/code?concept=Dock", heading: "Dock" });
  });

  test("opens a folder in Files", () => {
    expect(report.oldFolder).toMatchObject({ hash: "#/code/files?dir=src", path: ["project"] });
  });
});
