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

  test("checking the host with no conflict deletes the log and says nothing of it", async () => {
    let kept = [WORKER];
    const host = hostKeeping(() => kept);
    await init({ adapters: [host] });
    expect(existsSync(LOG())).toBe(true);

    kept = [];
    output.length = 0;
    const outcome = await init({ adapters: [host], flags: { host: "a" } });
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
  async function initCommand(host: HostAdapter, args: string[] = []): Promise<number> {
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
    return new OnHost(new Runtime(ports)).run(args);
  }

  test("is 1 while a file of tmb's the Human edited is kept, and 0 without one", async () => {
    let kept = [WORKER];
    const host = hostKeeping(() => kept);
    expect(await initCommand(host)).toBe(1);
    expect(existsSync(LOG())).toBe(true);
    kept = [];
    expect(await initCommand(host, ["--host", "a"])).toBe(0);
    expect(existsSync(LOG())).toBe(false);
  });
});

describe("changing the program on a project with several hosts", () => {
  test("rewires configured hosts, preserves roles and keeps conflicts for hosts not checked", async () => {
    const commands = new Map<string, string[]>();
    let edited = true;
    const hosts = ["a", "b"].map((id): HostAdapter => {
      const base = fakeHost(id, true);
      return {
        ...base,
        setup(dir, command, roles) {
          commands.set(id, [...command]);
          return base.setup(dir, command, roles);
        },
        wiredCommand: () => commands.get(id) ?? null,
        conflicts: () => id === "b" && edited ? [{ file: "b/worker.md", shipped: true }] : [],
      };
    });
    await init({ adapters: hosts, flags: { role: "reviewer" } });
    setUpWith.length = 0;
    await init({ adapters: hosts });
    expect(setUpWith).toEqual([]);

    const next = { adapters: hosts, program: { name: "tmb-dev", version: "2" }, tmbCommand: ["tmb-dev"] };
    await init({ ...next, flags: { host: "a" } });
    expect(setUpWith).toEqual(["a"]);
    expect(readFileSync(LOG(), "utf8")).toContain("b/worker.md");
    expect(output.join("\n")).not.toContain("Moved this project");
    setUpWith.length = 0;
    await init(next);
    expect(setUpWith).toEqual(["a", "b"]);
    expect(commands.get("a")).toEqual(["tmb-dev"]);
    expect(commands.get("b")).toEqual(["tmb-dev"]);
    expect(settings().host_roles).toEqual({ a: "reviewer", b: "reviewer" });
    expect(readFileSync(LOG(), "utf8")).toContain("b/worker.md");
    edited = false;
    await init({ ...next, flags: { host: "a" } });
    expect(existsSync(LOG())).toBe(true);
    await init({ ...next, flags: { host: "b" } });
    expect(existsSync(LOG())).toBe(false);
  });

  test("a missing configured host prevents a complete move", async () => {
    await init({ adapters: [fakeHost("a", true), fakeHost("b", true)] });
    output.length = 0;
    setUpWith.length = 0;
    await init({ adapters: [fakeHost("a", true), fakeHost("b", false)], program: { name: "tmb-dev", version: "2" }, tmbCommand: ["tmb-dev"] });
    expect(setUpWith).toEqual(["a"]);
    expect(output.join("\n")).toContain("still has hosts to wire");
    expect(output.join("\n")).not.toContain("Moved this project");
  });
});
