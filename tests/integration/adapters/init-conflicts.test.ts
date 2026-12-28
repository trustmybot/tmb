// A file of tmb's the user edited, from the session start that logs it to the init that settles it, on the
// shipped adapters: which entries of .tmb/init-conflicts.log init drops, and which stay.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type HostAdapter, HOST_ADAPTERS, readConflictLog } from "../../../src/adapters/index.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { isolateCodexHome, isolateCodexProgram } from "../../lib/codex-home.ts";
import { initLogLines } from "../../lib/init-log.ts";

setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-init-conflicts-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const LOG = () => path.join(project, ".tmb", "init-conflicts.log");

describe("an edited file a session start logged, settled by the next init", () => {
  isolateCodexHome();
  isolateCodexProgram();

  const CODEX_WORKER = ".codex/agents/worker.toml";
  const CODEX_REVIEWER = ".codex/agents/reviewer.toml";
  const ANTIGRAVITY_WORKER = ".agents/agents/worker.md";
  const SHARED_SKILL = ".agents/skills/tmb-software-planning/SKILL.md";
  const RETIRED_SKILL = ".agents/skills/tmb-retired/SKILL.md";

  const hosts = HOST_ADAPTERS.map((host) => Object.create(host, { detect: { value: () => ({ installed: true }) } }) as HostAdapter);
  const onDisk = (file: string) => path.join(project, file);
  const logged = () => readConflictLog(project).map(({ file, host }) => `${file} ${host}`);

  const initHost = (host: string) =>
    runInit({ projectDir: project, tmbCommand: ["tmb"], program: { name: "tmb", version: "1.0.0" }, adapters: hosts, flags: { host }, out: () => {} });

  /** Sets up `ids`, edits `files`, and starts a session under the next version, which logs them. */
  async function sessionStartKeeping(ids: readonly string[], files: readonly string[]): Promise<void> {
    for (const id of ids) await initHost(id);
    for (const file of files) appendFileSync(onDisk(file), "# mine\n");
    expect(refreshProject({ projectDir: project, program: { name: "tmb", version: "1.1.0" }, tmbCommand: ["tmb"], adapters: hosts })).toContain("tmb refreshed");
    expect(new Set(readConflictLog(project).map(({ file }) => file))).toEqual(new Set(files));
  }

  /** Rewrites the log as an earlier build's session start left it. */
  const dropHosts = () => writeFileSync(LOG(), readFileSync(LOG(), "utf8").replace(/ \[host: .+\]$/gm, ""));

  test("the session start names the host each entry came from", async () => {
    await sessionStartKeeping(["codex", "antigravity"], [CODEX_WORKER, ANTIGRAVITY_WORKER]);
    expect(logged().sort()).toEqual([`${ANTIGRAVITY_WORKER} antigravity`, `${CODEX_WORKER} codex`]);
  });

  test("a skill two hosts share, still edited, is counted once by init while each host keeps its entry", async () => {
    await sessionStartKeeping(["codex", "antigravity"], [SHARED_SKILL]);
    await initHost("codex");
    expect(logged().sort()).toEqual([`${SHARED_SKILL} antigravity`, `${SHARED_SKILL} codex`]);
    expect(initLogLines(project).at(-1)).toStartWith("1 file of tmb's you edited is kept as yours, ");
  });

  for (const [log, asLogged] of [["with the host in its entry", () => {}], ["of an earlier build, with no host", dropHosts]] as const) {
    test(`a deleted file is written again and its entry dropped, for a log ${log}`, async () => {
      await sessionStartKeeping(["codex"], [CODEX_WORKER, SHARED_SKILL]);
      asLogged();
      rmSync(onDisk(CODEX_WORKER));
      rmSync(onDisk(SHARED_SKILL));

      expect((await initHost("codex")).conflicts).toEqual([]);
      expect(existsSync(onDisk(CODEX_WORKER))).toBe(true);
      expect(existsSync(onDisk(SHARED_SKILL))).toBe(true);
      expect(existsSync(LOG())).toBe(false);
    });

    test(`a file that is still edited stays, for a log ${log}`, async () => {
      await sessionStartKeeping(["codex"], [CODEX_WORKER, CODEX_REVIEWER]);
      asLogged();
      rmSync(onDisk(CODEX_WORKER));

      expect((await initHost("codex")).conflicts).toEqual([{ file: CODEX_REVIEWER, shipped: true }]);
      expect(logged()).toEqual([`${CODEX_REVIEWER} codex`]);
    });

    test(`a file of a host outside the run stays, deleted or not, for a log ${log}`, async () => {
      await sessionStartKeeping(["codex", "antigravity"], [CODEX_WORKER, ANTIGRAVITY_WORKER]);
      asLogged();
      rmSync(onDisk(CODEX_WORKER));
      rmSync(onDisk(ANTIGRAVITY_WORKER));

      expect((await initHost("codex")).conflicts).toEqual([{ file: ANTIGRAVITY_WORKER, shipped: true }]);
      expect((await initHost("antigravity")).conflicts).toEqual([]);
      expect(existsSync(LOG())).toBe(false);
    });

    test(`a skill two hosts share is settled by an init of either, for a log ${log}`, async () => {
      await sessionStartKeeping(["codex", "antigravity"], [SHARED_SKILL]);
      asLogged();
      rmSync(onDisk(SHARED_SKILL));

      expect((await initHost("codex")).conflicts).toEqual([]);
      expect(existsSync(LOG())).toBe(false);
    });
  }

  test("a file kept as the user's by deleting tmb's marker is dropped, though init writes nothing there", async () => {
    await sessionStartKeeping(["codex"], [CODEX_WORKER]);
    dropHosts();
    const theirs = readFileSync(onDisk(CODEX_WORKER), "utf8").replace(/^# Written by tmb.*\n/m, "");
    writeFileSync(onDisk(CODEX_WORKER), theirs);

    expect((await initHost("codex")).conflicts).toEqual([]);
    expect(readFileSync(onDisk(CODEX_WORKER), "utf8")).toBe(theirs);
  });

  test("a deleted file this version no longer ships is dropped", async () => {
    await initHost("codex");
    writeFileSync(LOG(), `${RETIRED_SKILL}: this version no longer ships it; to settle it, delete the file.\n`);
    expect((await initHost("codex")).conflicts).toEqual([]);
    expect(existsSync(LOG())).toBe(false);
  });
});
