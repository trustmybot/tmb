// The page's theme and the project's: the project's values replace the browser's, a choice shows at
// once and is saved, and one that is not saved goes back to the project's value with the reason.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { ThemeProjectReport } from "./theme-project-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let report: ThemeProjectReport;

beforeAll(async () => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "theme-project-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(err);
  report = JSON.parse(out) as ThemeProjectReport;
});

test("shows no other value on the way when the browser's cache agrees with the project", () => {
  expect(report.agreeing).toMatchObject({ background: "rain", stored: "rain" });
  expect(report.agreeing.changes.filter((value) => value !== "rain")).toEqual([]);
});

test("a read that answers after a choice corrects every setting but the one being saved", () => {
  expect(report["a read that answers after a choice"]).toEqual({ background: "aurora", font: "geist", stored: "aurora", failure: null });
});

test("a refused choice never replaces a newer one of the same setting, whose own save says how it ended", () => {
  expect(report["an older choice refused while a newer one is being saved"]).toMatchObject({ background: "static", failure: null });
  expect(report["the newer one saved"]).toMatchObject({ background: "static", stored: "static", failure: null });
});

test("a choice shows at once; refused, the page returns to the project's value, read again, and keeps the reason until the next choice", () => {
  expect(report["a choice not yet saved"]).toMatchObject({ background: "rain", failure: null });
  expect(report["refused"]).toMatchObject({ background: "static", stored: "static", failure: "background: the server refused it" });
  expect(report["refused, once the project is read again"]).toMatchObject({ background: "aurora", stored: "aurora", failure: "background: the server refused it" });
  expect(report["the next choice"]).toMatchObject({ font: "system", failure: null });
});

test("shows the project's value where the browser's storage takes none", () => {
  expect(report["the project's value where storage takes none"]).toMatchObject({ background: "stars", stored: "stars" });
});
