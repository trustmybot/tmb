// The build the dashboard starts (`tmb dashboard --build-graph`): a repo with no commit, a graph a newer
// reader wrote and the tools its build installs. And `tmb graph` and `tmb index`, removed: one line each, and nothing built.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUILD_BEHIND_ARGS, buildGraphs } from "../../../src/cli/commands/graph-build.ts";
import { isBuilding } from "../../../src/engine/index.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { git } from "../../lib/git.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord } from "../../lib/record.ts";
import { spyOnBuildLayer } from "../../lib/spy-build.ts";
import { wireRoleHook } from "../../lib/wired-project.ts";

setDefaultTimeout(30_000);

const scratch: string[] = [];
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A fresh folder, removed with the others after the file's tests. */
function emptyFolder(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-build-")));
  scratch.push(dir);
  return dir;
}

/** A committed project of one file with a record. */
function project(): string {
  const dir = emptyFolder();
  git(dir, "init", "-q", "-b", "main");
  commitFiles(dir, { ".gitignore": RECORD_IGNORE, "main.ts": "export function hello() {}\n" });
  openRecord({}, dir).close();
  return dir;
}

/** Builds as the dashboard's child does; the exit code, the parsed answer and the error lines. */
async function build(dir: string): Promise<{ code: number; answer: unknown; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await buildGraphs({ cwd: () => dir, output: { out: (line) => out.push(line), err: (line) => err.push(line) } }, { rebuild: false, repo: undefined });
  return { code, answer: out.length === 0 ? null : JSON.parse(out.join("\n")), err };
}

/** A repo at `dir` on main, with one committed file unless `commit` is false. */
function repo(dir: string, commit: boolean): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
  if (commit) {
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
  }
}

describe("a build and a repo with no commit", () => {
  test("in a workspace, skips the repo with no commit with its reason, indexes the other, and builds it after its first commit", async () => {
    const dir = emptyFolder();
    repo(path.join(dir, "api"), true);
    repo(path.join(dir, "web"), false);
    const record = openRecord({ repos: { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } } }, dir);
    record.close();

    const first = await build(dir);
    expect(first).toMatchObject({ code: 0, err: [], answer: [{ repo: "api", files: 1 }, { repo: "web", skipped: "no commit yet" }] });
    expect(existsSync(record.graphFile("api"))).toBe(true);
    expect(existsSync(record.graphFile("web"))).toBe(false);

    const web = path.join(dir, "web");
    git(web, "add", ".");
    git(web, "commit", "-q", "-m", "first");
    expect(await build(dir)).toMatchObject({ code: 0, answer: [{ repo: "api" }, { repo: "web", files: 1 }] });
  });

  test("in a single-repo project with no commit, skips it with the reason and exits 0", async () => {
    const dir = emptyFolder();
    repo(dir, false);
    openRecord({ base_branch: "main" }, dir).close();
    expect(await build(dir)).toEqual({ code: 0, answer: { repo: null, skipped: "no commit yet" }, err: [] });
  });
});

describe("a build of a layer a newer reader wrote", () => {
  test("answers that it was skipped, in one line, and exits 0", async () => {
    const dir = project();
    expect((await build(dir)).code).toBe(0);
    const record = openRecord({}, dir);
    const db = record.openGraph();
    db.query("UPDATE layers SET extractor = extractor + 1").run();
    db.close();
    record.close();
    const { code, answer, err } = await build(dir);
    expect({ code, err }).toEqual({ code: 0, err: [] });
    expect((answer as { repo: null; skipped: string }).skipped).toStartWith(`Left the code graph of main at ${git(dir, "rev-parse", "HEAD").slice(0, 12)} as it is. A newer `);
  });
});

describe("a build of the graphs missing or behind, as tmb init starts it", () => {
  /** Builds with the real hidden command; the exit code and the parsed answer. */
  const buildBehind = (dir: string) => {
    const result = spawnSync(process.execPath, [CLI_ENTRY, ...BUILD_BEHIND_ARGS], { cwd: dir, encoding: "utf8", env: process.env });
    return { code: result.status, answer: JSON.parse(result.stdout) as unknown };
  };

  test("builds the repo whose graph is behind and the one with none, and leaves a current one", async () => {
    const dir = emptyFolder();
    for (const name of ["api", "web", "new"]) repo(path.join(dir, name), true);
    const policy = { base_branch: "main", checks: [] };
    const record = openRecord({ repos: { api: policy, web: policy } }, dir);
    expect((await build(dir)).code).toBe(0);
    record.set("repos", { api: policy, web: policy, new: policy });
    record.close();
    const head = commitFiles(path.join(dir, "api"), { "b.ts": "export const b = 1;\n" }, "second");

    const skipped = "its graph is current";
    expect(buildBehind(dir)).toMatchObject({ code: 0, answer: [{ repo: "api", commit: head, files: 2 }, { repo: "new", files: 1 }, { repo: "web", skipped }] });
    expect(existsSync(path.join(dir, ".tmb", "graph-tools.claim"))).toBe(false);
  });

  test("builds past a claim and a waiting entry whose process id a later process has", () => {
    const dir = project();
    // The child finds its parent, this process, running under both ids.
    const old = JSON.stringify({ pid: process.pid, at: new Date(performance.timeOrigin - 3_600_000).toISOString(), queued: [""] });
    const files = ["graph-tools.claim", `graph-tools.waiting.${process.pid}`].map((name) => path.join(dir, ".tmb", name));
    for (const file of files) writeFileSync(file, old);
    expect(isBuilding(dir, null)).toBe(false);
    // Where ps is refused, as in a sandbox, only this process knows when it started.
    if (Bun.spawnSync(["sh", "-c", "ps -o lstart= -p $$"]).exitCode !== 0) return;
    expect(buildBehind(dir)).toMatchObject({ code: 0, answer: { repo: null, files: 2 } });
    for (const file of files) expect(existsSync(file)).toBe(false);
  });

  test("in a project of one repo, builds it when it is missing or behind, and not when it is current", async () => {
    const dir = project();
    const skipped = { code: 0, answer: { repo: null, skipped: "its graph is current" } };
    expect(buildBehind(dir)).toMatchObject({ code: 0, answer: { repo: null, files: 2 } });
    expect(buildBehind(dir)).toEqual(skipped);
    const head = commitFiles(dir, { "b.ts": "export const b = 1;\n" }, "second");
    expect(buildBehind(dir)).toMatchObject({ code: 0, answer: { repo: null, commit: head } });
  });
});

describe("two builders started together", () => {
  /** Runs the hidden command with `args` beside others; its parsed answer. */
  const start = (dir: string, args: readonly string[]) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_ENTRY, ...args], { cwd: dir, env: process.env, stdio: ["ignore", "pipe", "ignore"] });
      let said = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => (said += text));
      child.once("close", (code) => (code === 0 ? resolve(JSON.parse(said) as Record<string, unknown>) : reject(new Error(`exited ${code}: ${said}`))));
    });

  test.each([
    ["two of init's", BUILD_BEHIND_ARGS, BUILD_BEHIND_ARGS],
    ["the dashboard's two", ["dashboard", "--build-graph"], ["dashboard", "--build-graph"]],
  ])("%s build a first graph once", async (_, one, other) => {
    const dir = project();
    // A claim this process holds, let go once both are up, so neither is done before the other looks.
    const claim = path.join(dir, ".tmb", "graph-tools.claim");
    writeFileSync(claim, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const both = [start(dir, one), start(dir, other)];
    await Bun.sleep(1500);
    rmSync(claim);
    const answers = await Promise.all(both);
    expect(answers.filter((answer) => "files" in answer)).toHaveLength(1);
    expect(existsSync(claim)).toBe(false);
  });
});

describe("a first build that fails", () => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  const tmb = (dir: string, args: readonly string[], input?: string) => spawnSync(process.execPath, [CLI_ENTRY, ...args], { cwd: dir, encoding: "utf8", env, input }).stdout;
  const lookUp = (dir: string) => {
    const result = spawnSync(process.execPath, [path.join(REPO_ROOT, "tests", "lib", "call-tool.ts"), CLI_ENTRY, dir, "code_graph_find", JSON.stringify({ query: "hello" })], { cwd: dir, encoding: "utf8", env: process.env });
    return JSON.parse(result.stdout) as { isError: boolean; text: string };
  };
  const sessionStart = (dir: string) => tmb(dir, ["hook", "session-start", "--host", "claude-code"], JSON.stringify({ session_id: "s", cwd: dir, hook_event_name: "SessionStart", source: "startup" }));

  test("keeps its reason for doctor, the session start and the lookup's refusal, until a good build", () => {
    const dir = project();
    // The role comes from a hook of its own, so the session start holds the project's state alone.
    wireRoleHook(dir);
    env.PATH = `${signedOutGh(emptyFolder()).bin}${path.delimiter}${process.env.PATH}`;
    // The commit's list of files gone from git: the commit is there, and its build fails.
    const tree = git(dir, "rev-parse", "HEAD^{tree}");
    const object = path.join(dir, ".git", "objects", tree.slice(0, 2), tree.slice(2));
    renameSync(object, `${object}.away`);
    const behind = () => spawnSync(process.execPath, [CLI_ENTRY, ...BUILD_BEHIND_ARGS], { cwd: dir, encoding: "utf8", env: process.env }).status;
    expect(behind()).not.toBe(0);
    const { reason } = (JSON.parse(readFileSync(path.join(dir, ".tmb", "graph-tools.json"), "utf8")) as Record<string, { reason: string }>)[""]!;
    expect(reason).not.toBe("");
    const failed = "Its last build failed on ";
    const said = () => [tmb(dir, ["doctor"]), sessionStart(dir), lookUp(dir).text];
    for (const text of said()) expect(text).toContain(failed);

    renameSync(`${object}.away`, object);
    expect(behind()).toBe(0);
    for (const text of said()) expect(text).not.toContain(failed);
    expect(existsSync(path.join(dir, ".tmb", "graph-tools.json"))).toBe(false);
  });
});

test("a build installs the missing language tools", async () => {
  const dir = project();
  const spy = spyOnBuildLayer();
  try {
    expect((await build(dir)).code).toBe(0);
    expect(spy.mock.calls).toHaveLength(1);
    expect(spy.mock.calls[0]![4]?.installTools).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

describe("tmb graph and tmb index, removed", () => {
  const cli = (dir: string, ...args: string[]) =>
    spawnSync(process.execPath, [`--config=${path.join(REPO_ROOT, "bunfig.toml")}`, path.join(REPO_ROOT, "src", "cli", "index.ts"), ...args], { cwd: dir, encoding: "utf8", env: process.env });
  const LINES = {
    graph: "tmb graph is gone: run `code-graph <command>` in the repo (`code-graph --help` lists them); agents use the code_graph_* tools.\n",
    index: "tmb index is gone: the next lookup of the code graph brings it up to date, and the Code Graph page of `tmb dashboard` has the Index and Rebuild from scratch buttons; a dashboard started before the update must be started again.\n",
  };

  test("each prints one line naming what replaced it, exits 1 and builds nothing, whatever its arguments", () => {
    const dir = project();
    for (const [command, line] of Object.entries(LINES)) {
      for (const args of [[], ["--rebuild"], ["symbol", "hello", "--json"], ["--help"]]) {
        const result = cli(dir, command, ...args);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe(line);
      }
    }
    expect(existsSync(path.join(dir, ".code-graph"))).toBe(false);
  });

  test("they are in no help, and the dashboard's build flag is in none either", () => {
    const dir = project();
    const help = cli(dir, "help", "--all").stdout;
    expect(help).toContain("tools");
    expect(help).not.toMatch(/^\s+(graph|index)\b/m);
    expect(cli(dir, "help", "dashboard").stdout).not.toContain("--build-graph");
  });
});
