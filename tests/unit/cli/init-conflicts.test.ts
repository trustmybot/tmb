// trustmybot/tmb#461: tmb init keeps a file of tmb's the Human edited, writes everything else, logs the
// file in .tmb/init-conflicts.log with how to settle it, and exits 1; with no conflict it deletes the log.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter, HostFileConflict } from "../../../src/adapters/index.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import type { SetupFlags, SetupOptions } from "../../../src/cli/commands/setup.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import type { FeedbackEnv } from "../../../src/engine/index.ts";
import { fakeHost, init, output, project, settings, setUpEachTest, setUpWith } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const LOG = () => path.join(project, ".tmb", "init-conflicts.log");

/** A fake host whose set-up keeps the given files of tmb's as the Human edited them. */
function hostKeeping(conflicts: () => HostFileConflict[]): HostAdapter {
  return { ...fakeHost("a", true), conflicts: () => conflicts() };
}

const WORKER: HostFileConflict = { file: ".claude/agents/worker.md", shipped: true };
const GONE: HostFileConflict = { file: ".claude/skills/old/SKILL.md", shipped: false };

describe("tmb init with a file of tmb's the Human edited", () => {
  test("writes everything else, logs each conflict with how to settle it, and ends naming the log for the planner", async () => {
    const outcome = await init({ adapters: [hostKeeping(() => [WORKER, GONE])] });

    expect(outcome.conflicts).toEqual([WORKER, GONE]);
    // Everything else is still written: the host's wiring and its role.
    expect(setUpWith).toEqual(["a"]);
    expect(Object.keys(settings().host_roles ?? {})).toEqual(["a"]);
    const lines = readFileSync(LOG(), "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toStartWith(".claude/agents/worker.md: this version still ships it; to settle it, delete the file and run tmb init --host <host> again");
    expect(lines[1]).toStartWith(".claude/skills/old/SKILL.md: this version no longer ships it; ");
    expect(output.at(-1)).toBe(
      "2 files of tmb's you edited are kept as yours, so tmb init ends with exit status 1: .tmb/init-conflicts.log names each and how to settle it. The planner reads it at its session start and asks the Human.",
    );
  });

  test("a run with no conflict deletes the log and says nothing of it", async () => {
    let kept = [WORKER];
    const host = hostKeeping(() => kept);
    await init({ adapters: [host] });
    expect(existsSync(LOG())).toBe(true);

    kept = [];
    output.length = 0;
    const outcome = await init({ adapters: [host] });
    expect(outcome.conflicts).toEqual([]);
    expect(existsSync(LOG())).toBe(false);
    expect(output.join("\n")).not.toContain("init-conflicts.log");
  });

  test("a host that keeps no file of its own leaves no log", async () => {
    const outcome = await init({ adapters: [fakeHost("a", true)] });
    expect(outcome.conflicts).toEqual([]);
    expect(existsSync(LOG())).toBe(false);
  });
});

describe("init's exit status", () => {
  /** `tmb init` as the command line runs it, on the given host, in the test's project. */
  async function initCommand(host: HostAdapter): Promise<number> {
    const ports = {
      env: { ...process.env, NO_COLOR: "1" },
      stdin: { isTTY: false },
      stdout: { write: () => true, isTTY: false },
      stderr: { write: () => true, isTTY: false },
      execPath: process.execPath,
      pid: process.pid,
      ppid: process.ppid,
      platform: process.platform,
      cwd: () => project,
      main: Bun.main,
      readStdin: async () => "",
      once: () => undefined,
      exit: () => undefined,
    } as unknown as ProcessPorts;
    class OnHost extends InitCommand {
      protected override setupOptions(flags: SetupFlags, feedback: FeedbackEnv | undefined): SetupOptions {
        return { ...super.setupOptions(flags, feedback), adapters: [host], supportedHostIds: [host.id] };
      }
    }
    return new OnHost(new Runtime(ports)).run([]);
  }

  test("is 1 while a file of tmb's the Human edited is kept, and 0 without one", async () => {
    let kept = [WORKER];
    const host = hostKeeping(() => kept);
    expect(await initCommand(host)).toBe(1);
    expect(existsSync(LOG())).toBe(true);
    kept = [];
    expect(await initCommand(host)).toBe(0);
    expect(existsSync(LOG())).toBe(false);
  });
});
