// trustmybot/tmb#461: tmb init keeps a file of tmb's the Human edited, writes everything else, logs the
// file in .tmb/init-conflicts.log with how to settle it, and exits 1; with no conflict it deletes the log.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter, HostFileConflict } from "../../../src/adapters/index.ts";
import { InitCommand } from "../../../src/cli/commands/init.ts";
import type { SetupFlags, SetupOptions } from "../../../src/cli/commands/setup.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import type { FeedbackEnv } from "../../../src/engine/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { fakeHost, init, output, project, settings, setUpEachTest, setUpWith, withoutGitIdentity } from "./setup-fixtures.ts";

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
      "2 files of tmb's you edited are kept as yours, so tmb init ends with exit status 1: .tmb/init-conflicts.log names each and how to settle it. The planner reads it at its session start and asks the user.",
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
  let shown: string;
  beforeEach(() => void (shown = ""));

  /** `tmb init` as the command line runs it, on the given host, in the test's project; `shown` gets what it prints. */
  async function initCommand(host: HostAdapter, args: string[] = []): Promise<number> {
    const ports = {
      env: { ...process.env, NO_COLOR: "1" },
      stdin: { isTTY: false },
      stdout: { write: (text: string) => { shown += text; return true; }, isTTY: false },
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

  test("is 0 with no git identity for the first commit, and the screen says that something is left", async () => {
    withoutGitIdentity();
    expect(await initCommand(fakeHost("a", true))).toBe(0);
    expect(shown).toContain("Some things are left; bro settles them with the user at the first session.\n");
  });
});

describe("a host set up earlier whose agent files init rewrites for its default models", () => {
  const OTHERS: HostFileConflict = { file: "b/worker.md", shipped: true };
  let edited: Record<string, HostFileConflict[]>;
  let rolesWritten: string[];
  let writeFails: boolean;

  /** Each line of the log as its file and host. */
  const logged = () => readFileSync(LOG(), "utf8").trimEnd().split("\n").map((line) => line.replace(/^(.+?): .* \[host: (.+)\]$/, "$1 $2"));

  const withDefaults = (id: string): HostAdapter => ({
    ...fakeHost(id, true),
    recommendModels: { choices: () => [{ model: `${id}-model`, label: id, detail: id }] },
    writeRoles: () => {
      if (writeFails) throw new Error("the disk is full");
      rolesWritten.push(id);
      return [];
    },
    conflicts: () => edited[id] ?? [],
  });

  test("logs an edited file once, also when a refresh logged it with no host, and keeps the entries of a host it did not write", async () => {
    edited = { a: [WORKER], b: [OTHERS] };
    rolesWritten = [];
    writeFails = false;
    const adapters = [withDefaults("a"), withDefaults("b")];
    await init({ adapters });
    writeFileSync(LOG(), readFileSync(LOG(), "utf8").replace(" [host: a]", ""));
    writeSettings(project, { role_models: { b: { worker: { model: "session" }, reviewer: { model: "session" }, curator: { model: "session" } } } });
    edited = { a: [WORKER] };
    rolesWritten = [];
    setUpWith.length = 0;

    const outcome = await init({ adapters });
    expect(setUpWith).toEqual([]);
    expect(rolesWritten).toEqual(["a"]);
    expect(outcome.conflicts).toEqual([OTHERS, WORKER]);
    expect(logged()).toEqual(["b/worker.md b", ".claude/agents/worker.md a"]);
  });

  test("keeps the earlier entries of a host whose files could not be written", async () => {
    edited = { a: [WORKER] };
    rolesWritten = [];
    writeFails = false;
    const adapters = [withDefaults("a")];
    await init({ adapters });
    writeSettings(project, { role_models: null });
    edited = {};
    writeFails = true;

    expect((await init({ adapters })).conflicts).toEqual([WORKER]);
    expect(logged()).toEqual([".claude/agents/worker.md a"]);
  });
});

describe("an entry with no host, as an earlier build's session start wrote it", () => {
  const managing = (id: string, edited: HostFileConflict[]): HostAdapter => ({
    ...fakeHost(id, true),
    conflicts: () => edited,
    managesFile: (_dir, file) => file.startsWith(`${id}/`),
  });

  test("is dropped once its file, of a host of the run, is in no conflict, and stays for a host outside the run", async () => {
    const adapters = [managing("a", [{ file: "a/edited.md", shipped: true }]), managing("b", [])];
    await init({ adapters });
    writeFileSync(LOG(), ["a/deleted.md", "a/edited.md", "b/deleted.md"].map((file) => `${file}: this version still ships it; to settle it, delete the file.\n`).join(""));

    expect((await init({ adapters, flags: { host: "a" } })).conflicts.map(({ file }) => file)).toEqual(["b/deleted.md", "a/edited.md"]);
    expect((await init({ adapters, flags: { host: "b" } })).conflicts.map(({ file }) => file)).toEqual(["a/edited.md"]);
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
