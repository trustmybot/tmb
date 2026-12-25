// The shared drawer: a modal dialog from the right that takes three quarters of the viewport, the full width
// on a narrow screen, closes by Escape, its close button and a press on the backdrop, keeps the focus inside
// and gives it back, slides out to the right when it closes, and comes in and leaves without the slide under reduced motion.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { DrawerReport, LeavingReport } from "./drawer-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "drawer-render.ts");
const { DRAWER_VIEWPORT_SHARE, DRAWER_FULL_WIDTH_BELOW_PX, drawerWidth, drawerSlide } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "shared", "Drawer.tsx"));

async function render<Report = DrawerReport>(...args: string[]): Promise<Report> {
  const proc = Bun.spawn(["bun", RENDER, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`drawer-render.ts exited ${code}: ${err}`);
  return JSON.parse(out) as Report;
}

let report: DrawerReport;
let calm: DrawerReport;
let leaving: LeavingReport;
let calmLeaving: LeavingReport;

beforeAll(async () => {
  [report, calm, leaving, calmLeaving] = await Promise.all([render(), render("calm"), render<LeavingReport>("animated"), render<LeavingReport>("calm", "animated")]);
});

describe("the drawer's width", () => {
  test("is three quarters of the viewport, and the full width below one breakpoint, each a named constant", () => {
    expect(DRAWER_VIEWPORT_SHARE).toBe(0.75);
    expect(DRAWER_FULL_WIDTH_BELOW_PX).toBe(768);
    expect(drawerWidth()).toBe("clamp(75vw, calc((768px - 100vw) * 9999), 100vw)");
  });

  test("is set on the dialog", () => {
    expect(report.opened.width).toBe(drawerWidth());
  });
});

describe("the drawer", () => {
  test("is not drawn until it is opened", () => {
    expect(report.closed).toMatchObject({ open: false, backdrop: false });
  });

  test("is a modal dialog named by its heading, over a backdrop, and takes the focus when it opens", () => {
    expect(report.opened).toMatchObject({ open: true, role: "dialog", modal: "true", name: "Manage", backdrop: true, focus: "dialog" });
  });

  test("has a close button with a name", () => {
    expect(report.closeName).toBe("Close Manage");
  });

  test("keeps the focus inside: Tab from its last control goes to its first, Shift+Tab from its first to its last, and Tab between them is the browser's", () => {
    expect(report.tabFromLast).toBe("Close Manage");
    expect(report.shiftTabFromFirst).toBe("inner-last");
    expect(report.tabInside).toBe(true);
  });

  test("leaves an Escape that a control inside it already took", () => {
    expect(report.afterHandledEscape).toMatchObject({ open: true, focus: "inner-field" });
  });

  test.each(["afterEscape", "afterCloseButton", "afterBackdrop"] as const)("closes and returns the focus to what opened it: %s", (how) => {
    expect(report[how]).toMatchObject({ open: false, backdrop: false, focus: "opener" });
  });

  test("opened from its address, with nothing focused, it closes to the control it names", () => {
    expect(report.fromAddress).toMatchObject({ open: true, focus: "dialog" });
    expect(report.fromAddressClosed).toMatchObject({ open: false, focus: "opener" });
  });
});

describe("the drawer's slide", () => {
  test("starts off the right edge and ends in place", () => {
    expect(drawerSlide(false)).toMatchObject({ initial: { x: "100%" }, animate: { x: 0 } });
    expect(report.opened.motion).toBe("slide");
  });

  test("is left out under reduced motion: the drawer is in place at once", () => {
    expect(drawerSlide(true)).toEqual({ initial: false });
    expect(calm.opened).toMatchObject({ open: true, motion: "none", focus: "dialog" });
  });

  test("runs back out to the right edge on close, the mirror of the slide in", () => {
    const slide = drawerSlide(false);
    expect(slide.exit).toEqual(slide.initial);
    expect(leaving.exit).toEqual({ x: "100%" });
  });

  test("keeps the closed drawer drawn while it slides out, inert and with the focus already back, then removes it", () => {
    expect(leaving.atOnce).toMatchObject({ open: true, backdrop: true, inert: true, focus: "opener" });
    expect(leaving.gone).toMatchObject({ open: false, backdrop: false, focus: "opener" });
    expect(leaving.msToGo).toBeGreaterThan(0);
  });

  test("is left out on close under reduced motion: the drawer is gone at once", () => {
    expect(calmLeaving.exit).toBeNull();
    expect(calmLeaving.atOnce).toMatchObject({ open: false, backdrop: false, focus: "opener" });
  });
});
