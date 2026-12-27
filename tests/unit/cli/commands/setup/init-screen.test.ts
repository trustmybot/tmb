// What `tmb init` shows, what its log keeps, and which failures it goes on after.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { styleText } from "node:util";
import type { HostAdapter } from "../../../../../src/adapters/index.ts";
import { writeSettings } from "../../../../lib/config.ts";
import { initLog, initProblems, startOf } from "../../../../lib/init-log.ts";
import { git } from "../../../../lib/git.ts";
import { type AppServer, tmbHooks, writeCodex } from "../../../adapters/codex/app-server-fixtures.ts";
import { A, B, fakeHost, init, project, screen, settings, setUpEachTest } from "../../setup-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A made-up host that starts as the shipped one of `id` does. */
const startsAs = (id: string): HostAdapter => ({ ...fakeHost(id, true), ...startOf(id) });
const failing = (id: string, reason = "its config is not readable"): HostAdapter => ({ ...fakeHost(id, true), setup: () => { throw new Error(reason); } });
/** Drops the lines of the last run. */
const clear = () => void (screen.length = 0);

describe("init's screen", () => {
  test("for Claude Code is the host, the numbered steps and the log, and a second init shows the same", async () => {
    const lines = ["tmb is set up for Claude Code.", "", "Start here", "  1. Run `claude` in this folder.", "  2. Trust the folder, if it asks.", "  3. Send `@bro`.", "", "Log: .tmb/init.log"];
    await init({ adapters: [startsAs("claude-code")] });
    expect(screen).toEqual(lines);
    clear();
    await init({ adapters: [startsAs("claude-code")] });
    expect(screen).toEqual(lines);
  });

  describe.skipIf(process.platform === "win32")("for Codex", () => {
    const savedPath = process.env.PATH;
    let bin: string;
    beforeEach(() => void (bin = mkdtempSync(path.join(tmpdir(), "tmb-init-codex-"))));
    afterEach(() => {
      process.env.PATH = savedPath;
      rmSync(bin, { recursive: true, force: true });
    });
    /** Codex with something left, whose program on PATH answers as `server`. */
    const codex = (server: AppServer): HostAdapter => {
      writeCodex(path.join(bin, "codex"), server);
      process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
      return { ...startsAs("codex"), leftovers: () => [{ problem: "the sandbox.", fix: "widen it." }] };
    };
    const LEFT = ["", "Some things are left; bro settles them with the user at the first session.", "Log: .tmb/init.log"];

    test.each<[string, AppServer, string]>([
      ["untrusted hooks", tmbHooks("untrusted"), "Codex says that these hooks of tmb's are not trusted: SessionStart, "],
      ["no answer", "fails", "Codex did not say whether tmb's hooks are trusted."],
    ])("with %s starts with trusting them in the command line", async (_, server, logged) => {
      await init({ adapters: [codex(server)] });
      expect(screen).toEqual([
        "tmb is set up for Codex.",
        "",
        "Start here",
        '  1. Run `codex` in this folder and choose "Trust all and continue" for the hooks: needed once, before you use the desktop app.',
        "  2. Send `@bro`, there or in a new session of the ChatGPT desktop app.",
        ...LEFT,
      ]);
      expect(initLog(project)).toContain(logged);
      // No detail on the screen; the log has it.
      expect(initLog(project)).toContain("- the sandbox. Fix: widen it.");
    });

    test("with trusted hooks asks for no hook step", async () => {
      await init({ adapters: [codex(tmbHooks("trusted"))] });
      expect(screen).toEqual([
        "tmb is set up for Codex.",
        "",
        "Start here",
        "  1. Run `codex` in this folder, or open the folder in the ChatGPT desktop app.",
        "  2. Trust the folder, if it asks.",
        "  3. Send `@bro`.",
        ...LEFT,
      ]);
      expect(initLog(project)).toContain("Codex says that tmb's hooks are trusted.");
    });

    test("highlights the whole trust step on a terminal, and no other line's words", async () => {
      await init({ adapters: [codex(tmbHooks("untrusted"))], colour: true });
      const step = screen.find((line) => line.includes("Trust all and continue"))!;
      expect(step).toStartWith(styleText(["bold", "green"], "  1. Run ", { validateStream: false }));
      expect(screen.find((line) => line.includes("@bro"))).toStartWith("  2. Send `");
    });
  });

  test("a host that fails to tell how to start it is still set up, with its command to run", async () => {
    await init({ adapters: [{ ...A, startNow: async () => { throw new Error("no answer"); } }] });
    expect(screen).toContain("  1. Run `host-a` in this folder.");
    expect(initProblems(project)).toHaveLength(1);
  });

  test("with several hosts has a block for each host set up, also one an earlier init wired, and says one is enough", async () => {
    await init({ adapters: [A] });
    clear();
    await init({ adapters: [A, B] });
    expect(screen[0]).toBe("tmb is set up for Host A and Host B.");
    expect(screen).toContain("Start here: one of these is enough");
    expect(screen).toContain("  1. Run `host-a` in this folder.");
    expect(screen).toContain("  1. Run `host-b` in this folder.");
  });

  test("a reviewer's host is not told to greet bro", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(screen.join("\n")).not.toContain("@bro");
    expect(screen).toContain("  It starts as the reviewer.");
  });

  test("names the conflict log when a kept file makes init exit 1", async () => {
    await init({ adapters: [{ ...A, conflicts: () => [{ file: ".claude/agents/worker.md", shipped: true }] }] });
    expect(screen.join("\n")).toContain("init ends with exit status 1: .tmb/init-conflicts.log names it.");
  });
});

describe("init's log", () => {
  test("opens with the time and the version, and is written anew at each run", async () => {
    await init({ program: { name: "tmb-dev", version: "1.2.3" } });
    expect(initLog(project)).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z tmb-dev 1\.2\.3 init\n/);
    expect(initLog(project)).toContain("\nwired a\n");
    await init({ program: { name: "tmb-dev", version: "1.2.4" } });
    expect(initLog(project)).toContain(" tmb-dev 1.2.4 init\n");
    expect(initLog(project)).not.toContain("wired a");
  });

  test("holds no key a line quotes", async () => {
    const key = `ghp_${"a1B2".repeat(9)}`;
    await init({ adapters: [{ ...A, setup: (dir, command) => [...A.setup(dir, command), `read ${key}`] }] });
    expect(initLog(project)).toContain("read ");
    expect(initLog(project)).not.toContain(key);
  });

  test("of a run that stops after the record was made says why it stopped; one that stops before leaves none", async () => {
    await expect(init({ adapters: [failing("a")] })).rejects.toThrow("its config is not readable");
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
    await init();
    await expect(init({ adapters: [failing("a")], flags: { host: "a" } })).rejects.toThrow("its config is not readable");
    expect(initLog(project)).toContain("Init stopped: its config is not readable");
  });
});

describe("a failure that leaves a planner able to read its prompt", () => {
  test("one host of several: the others are set up, the failed one is not recorded or shown, and an init that works clears it", async () => {
    await init({ adapters: [failing("a"), B] });
    expect(settings().host_roles).toEqual({ b: "planner" });
    expect(screen[0]).toBe("tmb is set up for Host B.");
    expect(initProblems(project)).toEqual([{ problem: "tmb could not set up Host A: its config is not readable.", fix: "settle what it names, then run `tmb init --host a`.", host: "a" }]);
    expect(initLog(project)).toContain("Problems:\n- tmb could not set up Host A: its config is not readable.");
    await init({ adapters: [A, B] });
    expect(settings().host_roles).toEqual({ b: "planner", a: "planner" });
    expect(initProblems(project)).toEqual([]);
  });

  test("a new host beside one set up before, while --host for it alone fails init", async () => {
    await init({ adapters: [A] });
    clear();
    await init({ adapters: [A, failing("b")] });
    expect(screen[0]).toBe("tmb is set up for Host A.");
    expect(initProblems(project)).toHaveLength(1);
    await expect(init({ adapters: [A, failing("b")], flags: { host: "b" } })).rejects.toThrow("its config is not readable");
  });

  test("an init for one host clears that host's problem and the project's, and keeps and shows another host's", async () => {
    await init({ adapters: [failing("a"), failing("b"), fakeHost("c", true)] });
    writeFileSync(path.join(project, ".tmb", "init-problems.json"), JSON.stringify([...initProblems(project), { problem: "of the project.", fix: "run init." }]));
    clear();
    await init({ adapters: [A, failing("b"), fakeHost("c", true)], flags: { host: "a" } });
    expect(initProblems(project)).toMatchObject([{ problem: "tmb could not set up Host B: its config is not readable.", host: "b" }]);
    expect(initLog(project)).toContain("Problems:\n- tmb could not set up Host B");
    expect(screen.join("\n")).toContain("Some things are left");
    await init({ adapters: [A, B, fakeHost("c", true)], flags: { host: "b" } });
    expect(initProblems(project)).toEqual([]);
  });

  test("an init for one host keeps another host's long problem whole, in the file and in its new log", async () => {
    const long = `EACCES: permission denied, open '/${"folder/".repeat(100)}config.toml'`;
    const denied = { ...B, setup: () => { throw new Error(long); } };
    await init({ adapters: [A, denied] });
    await init({ adapters: [A, denied], flags: { host: "a" } });
    expect(initProblems(project)).toMatchObject([{ problem: `tmb could not set up Host B: ${long}.`, host: "b" }]);
    expect(initLog(project)).toContain(`- tmb could not set up Host B: ${long}. Fix: `);
  });

  describe("a host's agent files that could not be written after its default models were stored", () => {
    let writeError: string | null;
    let writes: string[];
    beforeEach(() => {
      writeError = "the disk is full";
      writes = [];
    });

    const withRoleFiles = (host: HostAdapter): HostAdapter => ({
      ...host,
      recommendModels: { choices: () => [{ model: "m", label: "m", detail: "m" }] },
      writeRoles: () => {
        writes.push(host.id);
        if (writeError !== null) throw new Error(writeError);
        return [];
      },
    });
    const problem = (error: string) => ({ problem: expect.stringContaining(`Host A's agent files were not rewritten: ${error}. Run \`tmb init\``), host: "a" });

    test("are tried again by each later init, which keeps the problem while the write fails and drops it once it works", async () => {
      const adapters = [withRoleFiles(A)];
      await init({ adapters });
      expect(initProblems(project)).toMatchObject([problem("the disk is full")]);
      writeError = "the disk is still full";
      await init({ adapters });
      expect(initProblems(project)).toMatchObject([problem("the disk is still full")]);
      expect(initLog(project)).toContain("the disk is still full");
      writeError = null;
      await init({ adapters });
      expect(initProblems(project)).toEqual([]);
      expect(writes).toEqual(["a", "a", "a"]);
      await init({ adapters });
      expect(writes).toEqual(["a", "a", "a"]);
    });

    test("are tried again by an init for another host too, whose problem is then kept once or dropped", async () => {
      await init({ adapters: [withRoleFiles(A)] });
      const adapters = [withRoleFiles(A), B];
      await init({ adapters, flags: { host: "b" } });
      expect(initProblems(project)).toMatchObject([problem("the disk is full")]);
      writeError = null;
      await init({ adapters, flags: { host: "b" } });
      expect(initProblems(project)).toEqual([]);
    });

    test("are tried again when the roles could not be read either", async () => {
      const unreadable = { ...withRoleFiles(A), get writeRoles(): never { throw new Error("the roles are not readable"); } };
      await init({ adapters: [unreadable] });
      expect(initProblems(project)).toMatchObject([problem("the roles are not readable")]);
      writeError = null;
      await init({ adapters: [withRoleFiles(A)] });
      expect(writes).toEqual(["a"]);
      expect(initProblems(project)).toEqual([]);
    });
  });

  test("a workspace whose repos are all exempt has no gate to write: a line of the log, and no problem", async () => {
    mkdirSync(path.join(project, "api"));
    git(path.join(project, "api"), "init", "--quiet");
    await init();
    writeSettings(project, { repos: { api: { base_branch: "main", checks: ["true"], exempt: true } } });
    await init();
    expect(initLog(project)).toContain("no repo tmb works in, so no pre-push hook was written");
    expect(initProblems(project)).toEqual([]);
  });

  test("the default models and the push hook", async () => {
    git(project, "init", "--quiet");
    // A file where git keeps its hooks folder, so no hook can be written there.
    git(project, "config", "core.hooksPath", path.join(project, "taken", "hooks"));
    writeFileSync(path.join(project, "taken"), "");
    await init({ adapters: [{ ...A, recommendModels: { choices: () => { throw new Error("no models"); } } }] });
    const problems = initProblems(project).map(({ problem }) => problem).join("\n");
    expect(problems).toContain("tmb could not store the hosts' default models: no models.");
    expect(problems).toContain("git's pre-push hook could not be written in ");
    expect(settings().host_roles).toEqual({ a: "planner" });
  });

  test("what the session start finds by itself is left, and not kept as a problem: no commit, another tool's hook", async () => {
    git(project, "init", "--quiet");
    mkdirSync(path.join(project, ".git", "hooks"), { recursive: true });
    writeFileSync(path.join(project, ".git", "hooks", "pre-push"), "#!/bin/sh\necho lint\n");
    await init();
    expect(screen.join("\n")).toContain("Some things are left");
    expect(initLog(project)).toContain("has no commit yet");
    expect(initLog(project)).toContain("The push gate is off in ");
    expect(initProblems(project)).toEqual([]);
  });

  test("with no host wired, init fails with the first host's error", async () => {
    await expect(init({ adapters: [failing("a", "first"), failing("b", "second")] })).rejects.toThrow("first");
  });
});
