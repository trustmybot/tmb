// The dashboard header's order and home link, and a sortable table header cell as one steady
// hover and click target.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { HeaderReport } from "./header-and-table-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "header-and-table-render.ts");
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");

let report: HeaderReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", RENDER], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`header-and-table-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as HeaderReport;
});

describe("the header", () => {
  test("reads Help, Theme, Repo, then Live with its clock last", () => {
    expect(report.controls).toEqual(["Help", "Theme", "Repo", "Live"]);
  });

  test("holds the page's help as a control of the Theme button's size and radius, which starts the page's tour", () => {
    expect(report.help?.label).toBe("Start the tour of this page");
    expect(report.help?.className).toContain("tmb-control");
    expect(report.help?.className).toContain("size-(--tmb-ctl-h)");
  });

  test("the app puts the page's help in the header, so no page reserves a column for it", () => {
    const app = readFileSync(path.join(WEB, "App.tsx"), "utf8");
    expect(app).toMatch(/<AppHeader[^>]*help=\{tour && <PageHelp /);
    const main = /<main\b[\s\S]*?<\/main>/.exec(app)?.[0] ?? "";
    expect(main).not.toBe("");
    expect(main).not.toContain("PageHelp");
  });

  test("makes the logo and title one link to the Overview address, named for home and reachable by keyboard", () => {
    expect(report.home).toMatchObject({ tag: "a", href: "#/overview", name: "TMB Dashboard home", tabIndex: 0, heading: "TMB Dashboard", images: 2 });
    expect(report.focusable).toBe(true);
    expect(report.home?.className).toContain("focus-visible:outline-(--focus-outline-color)");
  });

  test("the app links the home to the same Overview address as the bottom navigation", () => {
    const app = readFileSync(path.join(WEB, "App.tsx"), "utf8");
    expect(app).toContain("<AppHeader home={pageHref('overview')}");
    expect(app).toContain("hrefOf={(key) => pageHref(key === TRAJECTORY_TAB ? (trajectoryPage ?? lastTrajectoryPage()) : key)}");
  });
});

describe("a sortable header cell", () => {
  test("is filled by its button, padding and border included, so the cell is one hover and click target", () => {
    const { thClass, button } = report.sort.before;
    expect(thClass.split(" ")).toContain("p-0");
    expect(thClass).not.toMatch(/(^| )(p[xy]-|border-b)/);
    expect(button.tag).toBe("button");
    expect(button.className.split(" ")).toEqual(expect.arrayContaining(["group", "flex", "w-full", "border-b", "px-4", "h-(--tmb-table-head-h)"]));
    expect(button.className).not.toMatch(/-m[xy]-/);
  });

  test("shows its arrow on hover or keyboard focus of the button while unsorted", () => {
    const { arrowClass, ariaSort, button } = report.sort.before;
    expect(ariaSort).toBe("none");
    expect(arrowClass?.split(" ")).toEqual(expect.arrayContaining(["opacity-0", "group-hover:opacity-100", "group-focus-visible:opacity-100"]));
    expect(button.className.split(" ")).toEqual(expect.arrayContaining(["hover:text-fg", "focus-visible:text-fg"]));
  });

  test("keeps the active sort direction shown without hover", () => {
    const { arrowClass, ariaSort, button } = report.sort.after;
    expect(ariaSort).toBe("ascending");
    expect(arrowClass).toContain("octicon-arrow-up");
    expect(arrowClass).not.toContain("opacity-0");
    expect(button.className.split(" ")).toContain("text-fg");
  });
});
