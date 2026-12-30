// Every command tmb prints for its reader to run names the running program (trustmybot/tmb#268):
// a program installed as tmb-dev tells its reader to run `tmb-dev init`, never `tmb init`. This
// builds tmb as tmb-dev and runs it as a person would, through help, usage errors, a folder with
// no project, init and a push the gate refuses, and fails on any printed `tmb <command>`.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileTmb } from "../../../scripts/build.ts";
import { CodeGraphReleases } from "../../lib/code-graph-release.ts";
import { writeSettings } from "../../lib/config.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { antigravityNotInstalledFolder, codexNotInstalledFolder, fakeClaudeFolder } from "../../lib/fake-host.ts";
import { buildGraphsAt } from "../../lib/first-graph.ts";
import { initLog } from "../../lib/init-log.ts";

setDefaultTimeout(30_000);

const WINDOWS = process.platform === "win32";
const NAME = "tmb-dev";
const COMMANDS = ["init", "config", "remove", "purge", "role", "issue", "note", "feature", "task", "search", "history", "graph", "index", "tools", "dashboard", "update", "feedback", "explain", "doctor", "help"];
// A printed command of plain tmb: `tmb` (not part of a longer name or a path) then a command or a flag.
const PLAIN = new RegExp(`(?<![\\w./-])tmb (?:(?:${[...COMMANDS, "mcp", "hook", "pre-push"].join("|")})\\b|--)`);

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-program-name-")));
const bin = path.join(root, "bin");
const home = path.join(root, "home");
const program = path.join(bin, WINDOWS ? `${NAME}.exe` : NAME);
afterAll(() => rmSync(root, { recursive: true, force: true }));
// The machine's PATH behind a Codex and an Antigravity that are not installed: init and doctor detect hosts, and must never run a real one.
// doctor asks gh, which answers as a signed-out one.
const machinePath = `${signedOutGh(root).bin}${path.delimiter}${codexNotInstalledFolder(root)}${path.delimiter}${antigravityNotInstalledFolder(root)}${path.delimiter}${process.env.PATH ?? ""}`;

const env = {
  ...process.env,
  PATH: machinePath,
  // A tmb that runs these tests as a handed-over call passes these on; with them, init would wire the
  // installed tmb into the project instead of this build.
  TMB_HANDED_OVER: undefined,
  TMB_INSTALLED_FILE: undefined,
  // A host sets this to its own project, which a hook reads before the project on stdin: the session start would show that project's record.
  CLAUDE_PROJECT_DIR: undefined,
  HOME: home,
  USERPROFILE: home,
  TMB_STATE_DIR: path.join(root, "state"),
  TMB_NO_UPDATE: "1",
  TMB_NO_FEEDBACK: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
};

/** Every run's output, by the command that printed it, for the check at the end. */
const printed: { run: string; text: string }[] = [];

function run(cwd: string, args: string[], pathEnv?: string, input = ""): string {
  const result = spawnSync(program, args, { cwd, input, encoding: "utf8", timeout: 30_000, env: { ...env, PATH: pathEnv ?? machinePath } });
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  printed.push({ run: `${NAME} ${args.join(" ")}`, text });
  return text;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env });
  const text = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  printed.push({ run: `git ${args.join(" ")}`, text });
  return text;
}

beforeAll(async () => {
  mkdirSync(bin, { recursive: true });
  mkdirSync(home, { recursive: true });
  await compileTmb({ outfile: program, gitSha: "test" });
  // Every run below finds its code-graph in place.
  const releases = CodeGraphReleases.installed();
  try {
    const placed = Bun.spawn([program, "place-code-graph"], { env: { ...env, ...releases.env() }, stdout: "ignore", stderr: "pipe" });
    const [stderr, status] = await Promise.all([new Response(placed.stderr).text(), placed.exited]);
    if (status !== 0) throw new Error(`place-code-graph failed: ${stderr}`);
  } finally {
    releases.stop();
  }
}, 120_000);

describe(`a tmb installed as ${NAME}`, () => {
  test("help and usage text name it", () => {
    const here = path.join(root, "help");
    mkdirSync(here);
    run(here, ["--help"]);
    run(here, ["help"]);
    for (const command of COMMANDS) {
      run(here, ["help", command]);
      run(here, [command, "--help"]);
    }
    for (const command of ["issue", "note", "feature", "task", "graph", "config"]) run(here, [command]);
    run(here, ["inti"]);
    run(here, ["task", "nosuch"]);
    expect(run(here, ["help", "init"])).toContain(`${NAME} init`);
    for (const [command, action, lookup] of [["task", "brief", "task list"], ["issue", "show", "issue list"], ["role", "start", "task brief <id>"]] as const) {
      const help = run(here, ["help", command]);
      expect(help).toContain(`${NAME} ${command} ${action}`);
      expect(help).toContain(`${NAME} ${lookup} --json`);
    }
  });

  test("a folder with no project, and init with no host, name it", () => {
    const here = path.join(root, "bare");
    mkdirSync(here);
    git(here, "init", "-q");
    for (const args of [["task", "list"], ["issue", "list"], ["feature", "list"], ["history"], ["search", "x"], ["graph", "map"], ["config"], ["doctor"]]) run(here, args);
    // No host on PATH, only git and a Codex that is not installed, or tmb would run the copy in the machine's ChatGPT app.
    // git is a link to it alone, as a host such as Codex may share git's folder.
    const pathOnlyGit = path.join(root, "git-only");
    mkdirSync(pathOnlyGit);
    const gitProgram = spawnSync(WINDOWS ? "where" : "which", ["git"], { encoding: "utf8" }).stdout.split(/\r?\n/)[0]!;
    // Windows links need extra rights, so there git's own folder goes on PATH.
    if (!WINDOWS) symlinkSync(gitProgram, path.join(pathOnlyGit, "git"));
    const searchPath = [codexNotInstalledFolder(root), pathOnlyGit, ...(WINDOWS ? [path.dirname(gitProgram)] : [])].join(path.delimiter);
    expect(run(here, ["init"], searchPath)).toContain(`${NAME} init`);
  });

  test.skipIf(WINDOWS)("init, doctor and a push the gate refuses name it", () => {
    const origin = path.join(root, "origin.git");
    const repo = path.join(root, "repo");
    mkdirSync(repo);
    spawnSync("git", ["init", "-q", "--bare", origin]);
    git(repo, "init", "-q", "-b", "main");
    git(repo, "commit", "-q", "--allow-empty", "-m", "start");
    git(repo, "remote", "add", "origin", origin);
    git(repo, "push", "-q", "origin", "main");
    // A Claude Code on PATH, so init finds a host and registers the tool server through it.
    const withHost = `${fakeClaudeFolder(root)}${path.delimiter}${bin}${path.delimiter}${machinePath}`;
    run(repo, ["init"], withHost);
    const log = initLog(repo);
    // The log is read too, so the last test looks for plain tmb in it.
    printed.push({ run: `${NAME} init's log`, text: log });
    expect(log).toContain(`This project runs ${NAME}:`);
    buildGraphsAt(repo, { ...env, PATH: withHost }, [program]);
    writeSettings(repo, { base_branch: "main", checks: ["true"] });
    // An ended session's entry gives doctor a finding, so the session start, which says what the last doctor found, shows its heading.
    mkdirSync(path.join(env.TMB_STATE_DIR, "sessions"), { recursive: true });
    writeFileSync(path.join(env.TMB_STATE_DIR, "sessions", "999999.json"), JSON.stringify({ pid: 999999, project: repo }));
    run(repo, ["doctor"], withHost);
    const started = run(repo, ["hook", "session-start"], withHost, JSON.stringify({ session_id: "program-name", cwd: repo, hook_event_name: "SessionStart", source: "startup" }));
    expect(started).toContain(`## What \`${NAME} doctor\` finds`);
    run(repo, ["task", "waive", "--help"], withHost);
    const missingId = "01M00000000000000000000000";
    for (const [args, lookup] of [
      [["task", "brief", missingId], "task list"],
      [["issue", "show", missingId], "issue list"],
      [["history", missingId], "issue list"],
    ] as const) {
      const refusal = run(repo, [...args], withHost);
      expect(refusal).toStartWith(`${NAME} ${args[0]}:`);
      expect(refusal).toContain(`Run ${NAME} ${lookup} --state all --json`);
      expect(refusal).not.toContain(missingId);
    }
    writeFileSync(path.join(repo, "f"), "x");
    git(repo, "add", "f");
    git(repo, "commit", "-q", "-m", "f");
    const refused = git(repo, "push", "origin", "main");
    expect(refused).toContain("refused the push");
    expect(refused).toContain(`${NAME} feature waive`);
  });

  test("nothing it printed tells its reader to run plain tmb", () => {
    const found = printed.flatMap(({ run, text }) => text.split(/\r?\n/).filter((line) => PLAIN.test(line)).map((line) => `${run}: ${line.trim()}`));
    expect(found).toEqual([]);
  });
});
