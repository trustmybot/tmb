// `tmb doctor`'s check of the running dashboards against the installed build.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { binDir, env, of, project, setUpEachTest, stateDir, VERSION } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const OLDER = "1.1.0";

function dashboard(pid: number, build: string, { port = 7477, startedAt = "2026-11-20T09:00:00.000Z", stays = null }: { port?: number; startedAt?: string; stays?: string | null } = {}): string {
  const file = path.join(stateDir, "dashboards", `${pid}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid, project, port, startedAt, build, stays }));
  return file;
}

const checked = (running: number[], overrides: Parameters<typeof env>[0] = {}) => runChecks(env({ installed: path.join(binDir, "tmb"), isRunning: (pid) => running.includes(pid), ...overrides }));
const found = (...args: Parameters<typeof checked>) => of(checked(...args), "dashboards");

describe("the running dashboards", () => {
  test("none is one fine line", () => {
    expect(found([])).toEqual([{ check: "dashboards", scope: "machine", status: "ok", summary: "no dashboard is running" }]);
  });

  test("those on the installed build are one fine line, and no session", () => {
    dashboard(41, VERSION);
    dashboard(42, VERSION, { port: 7615 });
    const findings = checked([41, 42]);
    expect(of(findings, "dashboards")).toEqual([{ check: "dashboards", scope: "machine", status: "ok", summary: "no running dashboard stays on an older build" }]);
    expect(of(findings, "session entries")[0]!.summary).toBe("every session entry names a running process");
  });

  test("one about to move is fine, and named with its project, address and build", () => {
    dashboard(41, OLDER);
    const [only, ...others] = found([41]);
    expect(others).toEqual([]);
    expect(only).toMatchObject({ status: "ok", summary: `the dashboard of ${project} at http://127.0.0.1:7477/ runs tmb ${OLDER} and is about to move to ${VERSION}` });
  });

  test("one that stays is a warning with its reason and how to start it again, its port named when it is not the default", () => {
    dashboard(41, OLDER, { stays: "this system cannot replace a running process" });
    dashboard(42, OLDER, { port: 7615, stays: "the installed build did not answer" });
    const [first, second] = found([41, 42]);
    expect(first).toMatchObject({ status: "warn", summary: `the dashboard of ${project} at http://127.0.0.1:7477/ runs tmb ${OLDER} and stays on it: this system cannot replace a running process` });
    expect(first!.fix).toEqual({ say: `press Ctrl+C where it runs, then run \`tmb dashboard\` in ${project} again` });
    expect(second).toMatchObject({ status: "warn", fix: { say: expect.stringContaining("`tmb dashboard --port 7615`") } });
  });

  test("several are named in the order they were started, then by process id", () => {
    dashboard(10, OLDER, { port: 7010 });
    dashboard(41, OLDER, { port: 7041, startedAt: "2026-11-20T08:00:00.000Z" });
    dashboard(9, OLDER, { port: 7009 });
    expect(found([9, 10, 41]).map(({ summary }) => /:(\d+)\//.exec(summary)?.[1])).toEqual(["7041", "7009", "7010"]);
  });

  test("the entry of an ended process is passed over and left as it is", () => {
    const file = dashboard(41, OLDER, { stays: "it could not" });
    expect(found([])[0]!.summary).toBe("no dashboard is running");
    expect(existsSync(file)).toBe(true);
  });

  test("a run from source, which is not the installed build, names only one that says it stays", () => {
    dashboard(41, OLDER);
    expect(found([41], { installed: null })[0]!.status).toBe("ok");
    dashboard(42, OLDER, { stays: "it could not" });
    expect(found([41, 42], { installed: null })).toMatchObject([{ status: "warn" }]);
  });
});
