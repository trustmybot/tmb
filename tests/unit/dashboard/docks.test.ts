// The two floating docks stay shown unless the Docks setting hides them: each then leaves a handle at
// its edge, returns to a pointer at that edge and to keyboard focus, and leaves after a delay.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { DocksReport } from "./docks-render.ts";
import { escapeRegExp } from "./html-text.ts";
import { stepNamed } from "./steps-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
let report: DocksReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "docks-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`docks-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as DocksReport;
});

const step = (name: string) => stepNamed(report.steps, name);

describe("a dock not in use", () => {
  test("is shown by default, with no handle", () => {
    expect(step("by default")).toMatchObject({ pageAway: false, sideAway: false, handles: [], links: 10 });
  });

  test("is away once hiding is chosen, behind a named handle, with its links still in the page", () => {
    expect(step("at rest")).toMatchObject({
      pageAway: true,
      sideAway: true,
      handles: [{ name: "Parts dock", expanded: "false" }, { name: "Pages dock", expanded: "false" }],
      links: 10,
    });
  });

  test("opens at once when the pointer enters the strip along its window edge, and only that dock", () => {
    expect(step("bottom strip")).toMatchObject({ pageAway: false, sideAway: true, handles: [{ expanded: "false" }, { expanded: "true" }] });
    expect(step("left strip")).toMatchObject({ pageAway: true, sideAway: false });
  });

  test("opens along the whole of its edge, not only at its handle", () => {
    expect(step("bottom edge beside the dock")).toMatchObject({ pageAway: false, sideAway: true });
    expect(step("left edge above the dock")).toMatchObject({ pageAway: true, sideAway: false });
  });

  test("stays away while the pointer rests on the page outside the strip, even where the dock would lie", () => {
    for (const name of ["content where the side dock hides", "content where the page dock hides", "just right of the left strip", "just above the bottom strip", "outside the window"])
      expect(step(name)).toMatchObject({ pageAway: true, sideAway: true });
  });

  test("stays out while the pointer is over the dock itself", () => {
    expect(step("from the strip onto the page dock").pageAway).toBe(false);
    expect(step("from the strip onto the side dock").sideAway).toBe(false);
  });

  test("leaves only after a delay, which a pointer that comes back cancels", () => {
    expect(step("pointer just left").pageAway).toBe(false);
    expect(step("back before the delay ends").pageAway).toBe(false);
    expect(step("pointer long gone").pageAway).toBe(true);
    expect(step("pointer leaves the window").sideAway).toBe(true);
  });

  test("returns to keyboard focus on its handle or a tile and stays while focus is in it", () => {
    expect(step("keyboard on the side handle")).toMatchObject({ sideAway: false, pageAway: true, focus: "Parts dock" });
    expect(step("press the side handle")).toMatchObject({ sideAway: false, focus: "Trajectory" });
    expect(step("keyboard on a page tile")).toMatchObject({ sideAway: true, pageAway: false });
    expect(step("keyboard leaves")).toMatchObject({ sideAway: true, pageAway: true });
  });

  test("is not held out by the focus a click leaves on a tile, until a key is pressed there", () => {
    expect(step("click a page tile").pageAway).toBe(false);
    expect(step("pointer leaves the clicked tile").pageAway).toBe(true);
    expect(step("a shortcut with the clicked tile focused").pageAway).toBe(true);
    expect(step("a key with the clicked tile focused").pageAway).toBe(false);
    expect(step("focus dropped").pageAway).toBe(true);
  });
});

describe("the Docks setting", () => {
  test("Always shown keeps both docks out with no handle, and hiding can be chosen again", () => {
    for (const name of ["always shown", "always shown, pointer away"]) expect(step(name)).toMatchObject({ pageAway: false, sideAway: false, handles: [] });
    expect(step("hide again")).toMatchObject({ pageAway: true, sideAway: true });
  });

  test("a narrow or touch screen hides nothing, whatever the setting", () => {
    expect(step("narrow")).toMatchObject({ pageAway: false, sideAway: false, handles: [], links: 10 });
  });
});

describe("the docks' slide", () => {
  const css = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
  const rule = (selector: string) => new RegExp(`\\n  ${escapeRegExp(selector)} \\{([^}]*)\\}`).exec(css)?.[1] ?? "";

  test("moves an away dock past its own edge without taking it from the keyboard", () => {
    const bottom = rule('[data-dock-edge="bottom"][data-dock-away] > .tmb-dock');
    const left = rule('[data-dock-edge="left"][data-dock-away] > .tmb-dock');
    expect(bottom).toMatch(/translate:\s*0 calc\(100% \+/);
    expect(left).toMatch(/translate:\s*calc\(-100% -/);
    expect(bottom + left).not.toMatch(/display|visibility/);
  });

  test("takes its duration from the one component, and reduced motion cuts every transition", () => {
    expect(rule("[data-dock-edge] > .tmb-dock")).toMatch(/transition:\s*translate var\(--tmb-dock-slide\)/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,[^}]*transition-duration: 0\.01ms !important;/);
  });

  test("lies over the page: a side dock that hides takes no room from the content, away or shown", () => {
    expect(rule('.tmb-beside-side-dock:has([data-dock-edge="left"])')).toMatch(/padding-left:\s*0;/);
    expect(css.indexOf('.tmb-beside-side-dock:has([data-dock-edge="left"])')).toBeGreaterThan(css.indexOf(".tmb-beside-side-dock:has(.tmb-side-dock)"));
  });
});
