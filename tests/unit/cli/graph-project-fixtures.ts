// What the tests of the graph commands share: a project tmb init set up with its code graphs built, made
// once and copied for each test, and a run of the command line in the test's own process, which saves the
// start of a new one. A test of the process itself, such as its signals or its entry, starts the command.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { CommandLine, CommandTable } from "../../../src/cli/dispatch/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/index.ts";
import { watchBackgroundBuilds } from "../../lib/background-build.ts";
import { git } from "../../lib/git.ts";
import { madeOnce } from "../../lib/made-once.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { writeFiles, writeText } from "../../lib/project.ts";

export type Ran = { status: number; stdout: string; stderr: string };

/** Runs `use` with `env` as this process's whole environment, as a child given `env` has it. */
async function withEnvironment<T>(env: NodeJS.ProcessEnv, use: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  const become = (next: NodeJS.ProcessEnv) => {
    for (const name of Object.keys(process.env)) if (!(name in next)) delete process.env[name];
    Object.assign(process.env, next);
  };
  become(env);
  try {
    return await use();
  } finally {
    become(saved);
  }
}

/** Runs `tmb <args>` in `cwd` in this process, with no terminal. What it starts itself, such as a build, is a real process of `main`. An error the entry would print is thrown. */
export async function tmbHere(cwd: string, args: readonly string[], { env = process.env, input = "", main = CLI_ENTRY }: { env?: NodeJS.ProcessEnv; input?: string; main?: string } = {}): Promise<Ran> {
  const said = { stdout: "", stderr: "" };
  const stream = (name: keyof typeof said) => ({ isTTY: false, write: (text: string) => ((said[name] += text), true) });
  return withEnvironment({ ...env }, async () => {
    const ports = {
      env: process.env,
      stdin: { isTTY: false },
      stdout: stream("stdout"),
      stderr: stream("stderr"),
      execPath: process.execPath,
      pid: process.pid,
      ppid: process.ppid,
      platform: process.platform,
      cwd: () => cwd,
      main,
      readStdin: async () => input,
      once: () => {},
      exit: (code: number) => {
        throw new Error(`the command ended the process with code ${code}`);
      },
    } as unknown as ProcessPorts;
    const runtime = new Runtime(ports);
    const status = await new CommandLine(runtime, new CommandTable(runtime)).run(args);
    return { status, ...said };
  });
}

/** An entry that ends at once with exit code 0, as `main` of a command whose own tmb would have nothing to do. */
export const programThatEnds = (): string => path.join(madeOnce("program that ends", (folder) => writeText(path.join(folder, "main.ts"), "export {};\n")).folder, "main.ts");

/** A new repo in `dir` on main with `files`, or none, as its first commit. */
export function firstCommit(dir: string, files: Record<string, string>): void {
  mkdirSync(dir, { recursive: true });
  writeFiles(dir, files);
  git(dir, "init", "-q", "-b", "main");
  // git's background maintenance would write in the repo while a test copies or removes it.
  git(dir, "config", "maintenance.auto", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", "first");
}

/**
 * tmb's machine-wide state folder with tool installs off, one for every machine of these tests: a graph
 * keeps the folder's path in why a tool is missing, so a copied graph is current only with the same one.
 */
export const installsOffState = (): string => madeOnce("installs off", (folder) => writeText(path.join(folder, "tools.json"), JSON.stringify({ install: false }))).folder;

/**
 * Puts a project at `<scratch>/<name>`, set up for Claude Code by the real `tmb init`, every graph built
 * by the background process that init starts. `repos` holds the files of each repo by its folder, "." for
 * the project itself. `machine` makes the environment for a scratch folder, whose CLAUDE_CONFIG_DIR is
 * `<scratch>/claude-config` and whose TMB_STATE_DIR is `installsOffState()`. The project is made once per `repos` and copied, its processes ended.
 */
export async function copyIndexedProject(scratch: string, name: string, repos: Record<string, Record<string, string>>, machine: (scratch: string) => Record<string, string>): Promise<string> {
  const { folder, value } = madeOnce(JSON.stringify(["indexed project", name, repos]), async (made) => {
    const project = path.join(made, name);
    for (const [repo, files] of Object.entries(repos)) firstCommit(path.join(project, repo), files);
    const builds = watchBackgroundBuilds(path.join(made, "builds"));
    const { status, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "init", "--host", "claude-code"], { cwd: project, env: { ...machine(made), ...builds.env }, encoding: "utf8" });
    if (status !== 0) throw new Error(`tmb init exited ${status}: ${stderr}`);
    await builds.untilEnded(1);
    for (const repo of Object.keys(repos)) if (!existsSync(path.join(project, repo, ".code-graph", "graph.db"))) throw new Error(`init's build left no code graph in ${repo}`);
  });
  await value;
  cpSync(path.join(folder, name), path.join(scratch, name), { recursive: true });
  // The user's config, which init writes for a project that is a repo, names it by its path: the copy's own.
  const config = path.join("claude-config", ".claude.json");
  if (existsSync(path.join(folder, config))) writeText(path.join(scratch, config), readFileSync(path.join(folder, config), "utf8").replaceAll(folder, scratch));
  return path.join(scratch, name);
}
