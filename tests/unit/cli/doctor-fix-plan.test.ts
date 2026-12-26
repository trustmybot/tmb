// trustmybot/tmb#594: `tmb doctor --fix` as a plan on the command line: `--plan` reads it, `--apply` answers it with flags.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DOCTOR_USAGE, plannedDoctor, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { UsageError } from "../../../src/cli/program/index.ts";
import type { CommandPlan } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { buildDir, config, doneWorktree, endedSession, oldBuild, retiredKey, sessionFile } from "./doctor-fixable.ts";
import { answering, env, io, project, setUpEachTest, stateDir } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

async function run(args: string[], more: { unattended?: boolean } = {}) {
  const streams = io(null);
  const code = await runDoctorCommand(args, env(), { ...streams.io, ...more });
  return { code, out: streams.out.join("\n"), err: streams.err.join("\n") };
}

const planned = async (): Promise<CommandPlan> => JSON.parse((await run(["--fix", "--plan"])).out);
const optionsOf = (plan: CommandPlan) => plan.inputs[0]!.options.map((option) => option.value);

/** Every file below `dir` with its size and time of change; git's and SQLite's own bookkeeping left out. */
function filesUnder(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((file) => !/(-wal|-shm)$/.test(file) && statSync(path.join(dir, file)).isFile())
    .map((file) => `${file} ${statSync(path.join(dir, file)).size} ${statSync(path.join(dir, file)).mtimeMs}`)
    .sort();
}

describe("tmb doctor --fix --plan", () => {
  test("prints the plan's document, with one question on the fixes that need a yes and the others as effects", async () => {
    oldBuild();
    endedSession();
    const worktree = doneWorktree("wt-clean");
    retiredKey();
    const { code, out, err } = await run(["--fix", "--plan"]);
    expect([code, err]).toEqual([0, ""]);
    const plan = JSON.parse(out) as CommandPlan;
    expect(Object.keys(plan)).toEqual(["format", "command", "purpose", "effects", "found", "inputs", "apply", "fingerprint", "notes"]);
    expect(plan).toMatchObject({ format: 1, command: "doctor --fix", apply: { cli: "tmb doctor --fix", tool: "command_apply" }, notes: [] });
    expect(plan.effects).toEqual([{ change: expect.stringContaining("Remove the retired key host"), where: config(), undo: null }]);
    expect(plan.inputs).toHaveLength(1);
    expect(plan.inputs[0]).toMatchObject({ id: "fixes", flag: "--apply", kind: "pick_several", other: null, current: null, suggestion: null, default: null, required: false, ask_human: true, human_step: false });
    expect(optionsOf(plan).toSorted()).toEqual(["done-tasks:wt-clean", "none", "old-builds:1.1.0", "session-entries:ended"]);
    expect(optionsOf(plan).at(-1)).toBe("none");
    expect(existsSync(worktree)).toBe(true);
  });

  test("changes no file, record row or build and keeps no bug, and prints the same document again", async () => {
    oldBuild();
    endedSession();
    doneWorktree("wt-clean");
    retiredKey();
    const rows = () => {
      const db = new Database(path.join(project, ".tmb", "trajectory.db"), { readonly: true });
      const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
      const counts = tables.map(({ name }) => [name, db.query(`SELECT count(*) AS n FROM "${name}"`).get()]);
      db.close();
      return counts;
    };
    const before = { files: [filesUnder(stateDir), filesUnder(path.join(project, ".tmb"))], rows: rows(), branches: git(project, "branch", "--list") };
    const bugs: unknown[] = [];
    const streams = io(answering("y").ask);
    const first = await runDoctorCommand(["--fix", "--plan"], env(), { ...streams.io, keepBug: (finding) => bugs.push(finding) });
    expect(first).toBe(0);
    expect(streams.out).toEqual([(await run(["--fix", "--plan"])).out]);
    expect({ files: [filesUnder(stateDir), filesUnder(path.join(project, ".tmb"))], rows: rows(), branches: git(project, "branch", "--list") }).toEqual(before);
    expect(bugs).toEqual([]);
  });

  test("asks GitHub nothing", async () => {
    oldBuild();
    const streams = io(null);
    const asked: string[] = [];
    const watched = env({ gh: () => (asked.push("gh"), { installed: true, signedIn: true }), githubApi: () => (asked.push("api"), null) as never });
    await runDoctorCommand(["--fix", "--plan"], watched, streams.io);
    expect(asked).toEqual([]);
  });

  test("asks nothing when no fix needs a yes, and with none at all a note says so", async () => {
    expect(await planned()).toMatchObject({ effects: [], inputs: [], notes: ["Nothing here doctor can fix by itself."] });
    retiredKey();
    expect(await planned()).toMatchObject({ effects: [{ where: config() }], inputs: [], notes: [] });
  });

  test("tells two worktrees with one folder name apart", async () => {
    doneWorktree("one/same");
    doneWorktree("two/same");
    const options = (await planned()).inputs[0]!.options.slice(0, -1);
    expect(new Set(options.map((option) => option.value)).size).toBe(2);
    expect(new Set(options.map((option) => option.label)).size).toBe(2);
    for (const { value } of options) expect(value).toMatch(/^done-tasks:same:\w{26}$/);
  });

  test("a wrong mix of flags is a usage mistake", async () => {
    for (const args of [["--plan"], ["--apply", "none"], ["--fingerprint", "x"], ["--fix", "--plan", "--json"], ["--fix", "--plan", "--apply", "none"], ["--fix", "--fingerprint", "x"]]) {
      await expect(run(args), args.join(" ")).rejects.toBeInstanceOf(UsageError);
    }
  });
});

describe("tmb doctor --fix --apply", () => {
  test("applies the fixes named and those that need no yes, with no question", async () => {
    oldBuild();
    endedSession();
    const worktree = doneWorktree("wt-clean");
    const before = retiredKey();
    const { fingerprint } = await planned();
    const { err } = await run(["--fix", "--apply", "old-builds:1.1.0", "--apply", "done-tasks:wt-clean", "--fingerprint", fingerprint]);
    expect(err).toContain("3 fixes done.");
    expect([existsSync(buildDir("1.1.0")), existsSync(worktree), existsSync(sessionFile())]).toEqual([false, false, true]);
    expect(readFileSync(config(), "utf8")).toBe(before);
  });

  test("none applies only the fixes that need no yes, with a question or without", async () => {
    oldBuild();
    const before = retiredKey();
    await run(["--fix", "--apply", "none"]);
    expect([existsSync(buildDir("1.1.0")), readFileSync(config(), "utf8")]).toEqual([true, before]);
    expect(await planned()).toMatchObject({ effects: [] });
    await run(["--fix", "--apply", "old-builds:1.1.0"]);
    retiredKey();
    await run(["--fix", "--apply", "none"]);
    expect(readFileSync(config(), "utf8")).toBe(before);
  });

  test("a wrong answer among right ones changes nothing and names what is allowed", async () => {
    oldBuild();
    endedSession();
    retiredKey();
    const held = readFileSync(config(), "utf8");
    for (const wrong of ["old-builds:9.9.9", "none", "1"]) {
      const { code, err } = await run(["--fix", "--apply", "old-builds:1.1.0", "--apply", wrong]);
      expect(code, wrong).toBe(1);
      expect(err, wrong).toContain("Nothing was changed.");
      expect(err, wrong).toContain("old-builds:1.1.0, session-entries:ended, none");
    }
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile()), readFileSync(config(), "utf8")]).toEqual([true, true, held]);
  });

  test("a state that moved since the plan is answered with the new plan, and nothing is applied", async () => {
    oldBuild();
    const { fingerprint } = await planned();
    endedSession();
    const { code, out, err } = await run(["--fix", "--apply", "old-builds:1.1.0", "--fingerprint", fingerprint]);
    expect(code).toBe(1);
    expect(err).toContain("nothing was applied");
    expect(JSON.parse(out)).toEqual(await planned());
    expect(existsSync(buildDir("1.1.0"))).toBe(true);
    const asJson = JSON.parse((await run(["--fix", "--json", "--apply", "none", "--fingerprint", fingerprint])).out);
    expect(asJson).toMatchObject({ state: "stale", plan: { fingerprint: (await planned()).fingerprint } });
  });

  test("a fix that keeps what it is about is told, not counted as done, and stops no other", async () => {
    oldBuild();
    const worktree = doneWorktree("wt-dirty");
    const planned = plannedDoctor(env());
    // Work nobody committed that came once the plan was read.
    writeFileSync(path.join(worktree, "unsaved.ts"), "export {};\n");
    const answer = await planned.run({ fixes: ["done-tasks:wt-dirty", "old-builds:1.1.0"] });
    expect(answer).toMatchObject({ changed: [{ where: buildDir("1.1.0") }], not_done: [{ what: "Worktree wt-dirty", why: expect.stringContaining("Kept") }] });
    expect([existsSync(worktree), existsSync(buildDir("1.1.0"))]).toEqual([true, false]);
  });

  test("with no one to answer, a fix that needs a yes is refused and none is not", async () => {
    oldBuild();
    expect((await run(["--fix", "--apply", "old-builds:1.1.0"], { unattended: true })).code).toBe(1);
    expect(existsSync(buildDir("1.1.0"))).toBe(true);
    expect((await run(["--fix", "--apply", "none"], { unattended: true })).err).toContain("0 fixes done.");
  });

  test("with no terminal, --fix alone says in one line that the planner can ask, and names --plan", async () => {
    oldBuild();
    const { err } = await run(["--fix"]);
    expect(err.trim().split("\n")).toHaveLength(1);
    expect(err).toContain("the planner can ask you");
    expect(err).toContain("tmb doctor --fix --plan");
  });
});

test("the command's usage names the plan's flags", () => {
  expect(DOCTOR_USAGE).toContain("[--fix [--plan | --apply <fix>...");
});
