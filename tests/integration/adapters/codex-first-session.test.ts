// The first planner session on Codex after a real `tmb init --host codex`: Codex takes one text of limited size, and
// what init left must be in it. Codex is a stand-in, its home a scratch folder, and no model runs.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";
import { sessionStartHook, writeCodex } from "../../unit/adapters/codex/app-server-fixtures.ts";

setDefaultTimeout(30_000);

describe.skipIf(process.platform === "win32")("the first session on Codex after init", () => {
  const processes = tmbProcesses("tmb-codex-first-");
  const { env, scratch } = processes;

  beforeAll(() => {
    const [home, codexHome, bin] = ["home", "codex-home", "bin"].map((name) => path.join(scratch, name)) as [string, string, string];
    for (const dir of [home, codexHome, bin]) mkdirSync(dir);
    writeCodex(path.join(bin, "codex"), [sessionStartHook("trusted")]);
    Object.assign(env, { HOME: home, CODEX_HOME: codexHome, PATH: `${bin}${path.delimiter}${env.PATH}` });
  });

  afterAll(() => processes.cleanup());

  test("gives what init left, the sandbox folders with their fix, whole, before what can wait and within the budget", () => {
    const project = processes.newProject();
    processes.tmb(["init", "--host", "codex"], project);
    const input = JSON.stringify({ session_id: "first", hook_event_name: "SessionStart", source: "startup", cwd: project, model: "gpt-6-luna" });
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, "hook", "session-start", "--host", "codex"], { cwd: project, env, input, encoding: "utf8", timeout: 30_000 });
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(Buffer.byteLength(stdout, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);

    const section = stdout.split(/^(?=## )/m).find((part) => part.startsWith("## Left from setting tmb up"));
    expect(section).toContain("so its workers cannot commit. Fix: ");
    expect(section).toContain("`writable_roots` under `[sandbox_workspace_write]`");
    expect(section).toContain("config.toml");
    expect(section).not.toContain(" more");
    // What can wait comes after it, as far as it fits.
    expect(stdout.indexOf("Left from setting tmb up")).toBeLessThan(stdout.indexOf("## What `tmb doctor` finds"));
  });
});
