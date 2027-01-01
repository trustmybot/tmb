// A page whose dashboard is served by another build than it was loaded from reloads once, but not while the
// reader has something open or unsaved; and a page whose dashboard stays on an older build says so.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { STEP, type NewBuildReport } from "./new-build-render.ts";

setDefaultTimeout(30_000);

/** A run takes about 20 s, most of it spent watching a page do nothing; a machine several times slower fits too. */
const RUN_LIMIT_MS = 180_000;

let report: NewBuildReport;

beforeAll(async () => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-build-render.ts")], { stdout: "pipe", stderr: "pipe", timeout: RUN_LIMIT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) {
    const lines = err.split("\n");
    const step = lines.findLast((line) => line.startsWith(STEP))?.slice(STEP.length) ?? "its start";
    const why = proc.signalCode === null ? "failed" : `was ended by ${proc.signalCode}, as after its limit of ${RUN_LIMIT_MS} ms,`;
    throw new Error(`the run ${why} at the step "${step}"\n${lines.filter((line) => !line.startsWith(STEP)).join("\n")}`);
  }
  report = JSON.parse(out) as NewBuildReport;
}, RUN_LIMIT_MS + 10_000);

test("the page reloads once when another build serves it, and never for the same one", () => {
  expect(report["the same build"]).toMatchObject({ reloads: 0, notice: null });
  expect(report["another build"]).toMatchObject({ reloads: 1, notice: null });
});

for (const step of ["a dialog open", "a menu open", "unsaved text", "text typed into a search", "rows being selected", "rows being selected with a change chosen", "rows being selected with a change that is then applied", "a labels draft", "a labels draft that is then saved", "a choice in the New issue form", "a comment in preview", "a relationship search, with the focus and without it", "a relationship search whose form is then closed"]) {
  test(`with ${step} the page waits, and reloads once it ended`, () => {
    expect(report[step]).toMatchObject({ reloads: 0 });
    expect(report[`${step}, ended`]).toMatchObject({ reloads: 1 });
  });
}

test("a dashboard that stays says so with both versions, the reason and how to start it again", () => {
  const { notice, reloads } = report["a dashboard that stays"]!;
  expect(reloads).toBe(0);
  expect(notice).toBe("This dashboard runs an older tmbIt runs 1.0.0, and 2.0.0 is installed. It did not move by itself: this system cannot replace a running process.Press Ctrl+C where it runs, then start it again with tmb-dev dashboard --port 7615.");
  expect(report["with no installed version known"]!.notice).toContain("It runs 1.0.0, and another version is installed.");
  expect(report["with no installed version known"]!.notice).toEndWith("start it again with tmb dashboard.");
  expect(report["one that stays no more"]!.notice).toBeNull();
});
