// The first planner session on Codex after a real `tmb init --host codex`: Codex takes one text of limited size, and
// what init left must be in it. Codex is a stand-in, its home a scratch folder, and no model runs.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { adapterById, readInitProblems } from "../../../src/adapters/index.ts";
import { afterStartDone } from "../../lib/after-start.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";
import { sessionStartHook, writeCodex } from "../../lib/app-server-fixtures.ts";

setDefaultTimeout(30_000);

describe.skipIf(process.platform === "win32")("the first session on Codex after init", () => {
  const processes = tmbProcesses("tmb-codex-first-");
  const { env, scratch } = processes;
  const started: string[] = [];

  beforeAll(() => {
    const [home, codexHome, bin] = ["home", "codex-home", "bin"].map((name) => path.join(scratch, name)) as [string, string, string];
    for (const dir of [home, codexHome, bin]) mkdirSync(dir);
    writeCodex(path.join(bin, "codex"), [sessionStartHook("trusted")]);
    Object.assign(env, { HOME: home, CODEX_HOME: codexHome, PATH: `${bin}${path.delimiter}${env.PATH}` });
  });

  afterAll(async () => {
    // Each start leaves a process that still writes in its project.
    for (const project of started) await afterStartDone(project);
    processes.cleanup();
  });

  /** The text the first session's start gives in `project`, which must fit Codex's budget. */
  function firstStart(project: string): string {
    const input = JSON.stringify({ session_id: "first", hook_event_name: "SessionStart", source: "startup", cwd: project, model: "gpt-6-luna" });
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, "hook", "session-start", "--host", "codex"], { cwd: project, env, input, encoding: "utf8", timeout: 30_000 });
    expect(stderr).toBe("");
    expect(status).toBe(0);
    started.push(project);
    expect(Buffer.byteLength(stdout, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
    return stdout;
  }

  test("gives what init left, the sandbox folders with their fix, whole, before what can wait and within the budget", () => {
    const project = processes.newProject();
    processes.tmb(["init", "--host", "codex"], project);
    const stdout = firstStart(project);

    const section = stdout.split(/^(?=## )/m).find((part) => part.startsWith("## Left from setting tmb up"));
    expect(section).toContain("so its workers cannot commit. Fix: ");
    expect(section).toContain("`writable_roots` under `[sandbox_workspace_write]`");
    expect(section).toContain("config.toml");
    expect(section).not.toContain(" more");
    // What can wait comes after it, as far as it fits.
    expect(stdout.indexOf("Left from setting tmb up")).toBeLessThan(stdout.indexOf("## What `tmb doctor` finds"));
    expect(stdout).toMatch(/^- Unset settings or requested changes: tmb-onboarding\.$/m);
    expect(stdout).toMatch(/^- Refused close, failed review, conflict, stall or unready environment: tmb-recovery\.$/m);
    expect(stdout).toMatch(/^- Skill, role or shared rule authoring, .*: tmb-prompt-engineering\.$/m);
  });

  for (const failed of [false, true]) {
    test(`names the unset settings, the incomplete code graph and doctor${failed ? ", beside a failed step of init named whole" : ""}`, () => {
      const project = processes.newProject();
      // A folder where init keeps its conflict log makes that step fail, and init goes on.
      if (failed) mkdirSync(path.join(project, ".tmb", "init-conflicts.log"), { recursive: true });
      processes.tmb(["init", "--host", "codex"], project);
      // As while init's own build in the background has not ended.
      rmSync(path.join(project, ".code-graph"), { recursive: true });

      const text = firstStart(project);
      const problems = readInitProblems(project);
      expect(problems).toHaveLength(failed ? 1 : 0);
      for (const { problem, fix } of problems) expect(text).toContain(`- ${problem} Fix: ${fix}\n`);
      // The checks run after the first start, so doctor has no count yet.
      expect(text).toContain("## What `tmb doctor` finds\n\nNot checked yet: run it.");
      const short = /^Unset: (.*)\. Load tmb-onboarding\.$/m.exec(text)?.[1]?.split(", ") ?? [];
      const full = /^Not set yet: ([^.]*)\./m.exec(text)?.[1]?.split(", ") ?? [];
      const syncLines = text.split("Issue sync is not set yet").slice(1).map(() => "issue sync");
      expect([...short, ...full, ...syncLines].sort()).toEqual(["base branch", "checks", "issue sync"]);
      expect(text).toMatch(/^(?:## The code graph is incomplete\n\nTell the user this in your first answer\.|Code graph incomplete \(`tmb doctor`\): tell the user\.)$/m);
      expect(text).toContain("Posted by Codex via");
    });
  }
});
