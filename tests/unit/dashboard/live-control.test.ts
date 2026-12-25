// The header's Live control: plain text with nothing to name, else a button whose popover names the
// remote account and the machine on labelled rows, closed by Escape or a press outside it.
import { beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { LiveControlReport } from "./live-control-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RENDER = path.join(import.meta.dir, "live-control-render.ts");
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");

let report: LiveControlReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", RENDER], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`live-control-render.ts exited ${code}: ${err}`);
  report = JSON.parse(out) as LiveControlReport;
});

test("with nothing to name, the Live control is text with its clock and no button", () => {
  expect(report.plain).toMatchObject({ tag: "span", name: null, expanded: null, popover: null, rows: [], clock: true });
});

test("with details, the Live control is one closed button named for what it opens, holding the indicator and the clock", () => {
  expect(report.closed).toMatchObject({ tag: "button", name: "Live, account and machine", expanded: "false", popover: null, rows: [], clock: true });
});

test("a press opens a popover that names the remote account and the machine on labelled rows", () => {
  expect(report.opened).toMatchObject({ expanded: "true", popover: "Account and machine", rows: ["Remote account: octo-cat", "Machine: build-box"] });
});

test("Escape closes the popover and returns the focus to the button; a press outside closes it too", () => {
  expect(report.afterEscape).toMatchObject({ expanded: "false", popover: null, focusOnControl: true });
  expect(report.afterPressOutside).toMatchObject({ expanded: "false", popover: null });
});

test("with no remote account set, the account's row says so in words and the machine's row is unchanged", () => {
  expect(report.noAccount).toMatchObject({ tag: "button", expanded: "true", rows: ["Remote account: No account set", "Machine: build-box"] });
});

test("the header holds no account or machine item of its own: the app hands them to the Live control", () => {
  const app = readFileSync(path.join(WEB, "App.tsx"), "utf8");
  expect(app).toContain("live={<ProjectIdentity />}");
  expect(readFileSync(path.join(WEB, "ui", "AppHeader.tsx"), "utf8")).not.toContain("identity");
  expect(readFileSync(path.join(WEB, "shared", "ProjectIdentity.tsx"), "utf8")).toContain("<LiveControl details=");
});
