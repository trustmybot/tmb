// runCheck's environment: a check never sees tmb's handover variables or the host's names it is given,
// matched whatever their case on Windows and exactly on POSIX.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runCheck, runChecks } from "../../../../src/engine/gates/index.ts";
import { checkEnvironment } from "../../../../src/engine/gates/checks.ts";
import { isProcessRunning, processStartedAt } from "../../../../src/engine/platform/index.ts";

setDefaultTimeout(30_000);

const TMB_OWN = ["TMB_HANDED_OVER", "TMB_INSTALLED_FILE"] as const;
/** A made-up host variable, passed as an extra name, so this test names no host. */
const HOST_VARIABLE = "HOST_PROJECT_DIR";
const UNRELATED = "TMB_RUN_CHECK_TEST_UNRELATED";
const NAMES = [...TMB_OWN, HOST_VARIABLE, UNRELATED];

let cwd: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "tmb-run-check-"));
  saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));
  const missing = path.join(tmpdir(), "tmb-run-check-does-not-exist");
  process.env[HOST_VARIABLE] = path.join(missing, "project");
  process.env.TMB_HANDED_OVER = "1";
  process.env.TMB_INSTALLED_FILE = path.join(missing, "tmb");
  process.env[UNRELATED] = "1";
});

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  rmSync(cwd, { recursive: true, force: true });
});

/** A check that prints each of NAMES as name=value, or name=<unset>. */
const printNames = (names: readonly string[] = NAMES) => `"${process.execPath}" -e '${`for (const n of ${JSON.stringify(names)}) console.log(n + "=" + (process.env[n] ?? "<unset>"))`}'`;

test("a check sees neither of tmb's handover variables, and still sees the others", async () => {
  const result = await runCheck(printNames(), cwd);
  expect(result.status).toBe("passed");
  for (const name of TMB_OWN) expect(result.outputTail).toContain(`${name}=<unset>`);
  expect(result.outputTail).toContain(`${HOST_VARIABLE}=${process.env[HOST_VARIABLE]}`);
  expect(result.outputTail).toContain(`${UNRELATED}=1`);
});

test("a check sees none of the extra names it is given, and still sees an unrelated variable", async () => {
  const result = await runCheck(printNames(), cwd, undefined, [HOST_VARIABLE]);
  expect(result.status).toBe("passed");
  for (const name of [...TMB_OWN, HOST_VARIABLE]) expect(result.outputTail).toContain(`${name}=<unset>`);
  expect(result.outputTail).toContain(`${UNRELATED}=1`);
});

test("runChecks keeps the extra names from every command", async () => {
  const first = printNames();
  const second = printNames(NAMES.toReversed());
  const results = await runChecks([first, first, second], cwd, undefined, [HOST_VARIABLE]);
  expect(results.map((result) => result.command)).toEqual([first, second]);
  expect(results.map((result) => result.status)).toEqual(["passed", "passed"]);
  for (const result of results) {
    expect(result.outputTail).toContain(`${HOST_VARIABLE}=<unset>`);
    expect(result.outputTail).toContain(`${UNRELATED}=1`);
  }
});

test("runCheck leaves tmb's own environment as it was", async () => {
  await runCheck("true", cwd, undefined, [HOST_VARIABLE]);
  expect(process.env.TMB_HANDED_OVER).toBe("1");
  expect(process.env[HOST_VARIABLE]).toContain("tmb-run-check-does-not-exist");
});

test("on Windows a listed name set with a different case is kept from a check", () => {
  const otherCase = "Host_Project_Dir";
  const handover = "tmb_Handed_Over";
  process.env[otherCase] = "1";
  process.env[handover] = "1";
  try {
    const env = checkEnvironment([HOST_VARIABLE], "win32");
    expect(env[otherCase]).toBeUndefined();
    expect(env[handover]).toBeUndefined();
    expect(env[UNRELATED]).toBe("1");
  } finally {
    delete process.env[otherCase];
    delete process.env[handover];
  }
});

test("on POSIX names are case-sensitive: a listed name set with a different case stays", () => {
  const otherCase = "Host_Project_Dir";
  process.env[otherCase] = "1";
  try {
    const env = checkEnvironment([HOST_VARIABLE], "linux");
    expect(env[otherCase]).toBe("1");
    expect(env[HOST_VARIABLE]).toBeUndefined();
  } finally {
    delete process.env[otherCase];
  }
});

describe.skipIf(process.platform === "win32")("what a check started ends with it", () => {
  /** A runner that starts a worker in a process group of the worker's own, writes its id to worker.pid, and ends after `ms`. */
  const runner = (ms: number) => {
    writeFileSync(path.join(cwd, "runner.ts"), `
      const worker = require("node:child_process").spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      worker.unref();
      require("node:fs").writeFileSync("worker.pid", String(worker.pid));
      setTimeout(() => process.exit(0), ${ms});
    `);
    return `"${process.execPath}" runner.ts`;
  };
  const cases = [
    { what: "stopped at its limit", command: () => runner(60_000), limitMs: 3_000, status: "failed" },
    { what: "stopped at its limit, the worker's parent gone before", command: () => `${runner(1_500)}; sleep 60`, limitMs: 4_000, status: "failed" },
    { what: "that ended by itself", command: () => runner(1_500), limitMs: 20_000, status: "passed" },
  ] as const;
  for (const { what, command, limitMs, status } of cases) {
    test(`a worker that left the group of a command ${what} is stopped, and a process the command did not start stays`, async () => {
      const other = Bun.spawn(["sleep", "60"], { cwd });
      try {
        // A sandbox can refuse `ps`; only the command's own group is stopped then.
        if (processStartedAt(other.pid) === null) return;
        expect((await runCheck(command(), cwd, limitMs)).status).toBe(status);
        expect(existsSync(path.join(cwd, "worker.pid"))).toBe(true);
        expect(isProcessRunning(Number(readFileSync(path.join(cwd, "worker.pid"), "utf8")))).toBe(false);
        expect(isProcessRunning(other.pid)).toBe(true);
      } finally {
        other.kill("SIGKILL");
        await other.exited;
      }
    });
  }

  test("a process left in the group does not hold up a command that ended, and is stopped", async () => {
    const result = await runCheck("sleep 60 & echo $! > worker.pid; echo done", cwd, 20_000);
    expect(result).toMatchObject({ status: "passed", exitCode: 0, outputTail: "done\n" });
    expect(isProcessRunning(Number(readFileSync(path.join(cwd, "worker.pid"), "utf8")))).toBe(false);
  });
});
