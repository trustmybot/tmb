// tmb init and the code graphs of a project (2_ONBOARD.md, "When init builds the code graph"): a current
// one is left alone, one behind its base branch is brought forward by one background process, and one
// that is not there is built while init waits (trustmybot/tmb#1195). init runs as a child, so the
// background process is the real hidden command; tool installs are off.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { startAlone } from "../../../src/cli/updates/index.ts";
import { type BackgroundBuilds, watchBackgroundBuilds } from "../../lib/background-build.ts";
import { fakeClaudeFolder } from "../../lib/fake-host.ts";
import { git } from "../../lib/git.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { commitFiles } from "../../lib/project.ts";
import { existingRecord } from "../../lib/record.ts";
import { HOST } from "../../lib/workspace.ts";

setDefaultTimeout(30_000);

let scratch: string;
let workspace: string;
let env: Record<string, string>;
let builds: BackgroundBuilds;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-init-graphs-")));
  workspace = path.join(scratch, "workspace");
  const state = path.join(scratch, "state");
  mkdirSync(state);
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  builds = watchBackgroundBuilds(path.join(scratch, "builds"));
  env = {
    PATH: [fakeClaudeFolder(scratch), process.env.PATH].join(path.delimiter),
    HOME: path.join(scratch, "home"),
    XDG_CONFIG_HOME: path.join(scratch, "xdg-config"),
    CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
    TMB_STATE_DIR: state,
    TMB_NO_UPDATE: "1",
    TMB_NO_FEEDBACK: "1",
    ...builds.env,
  };
});

afterEach(async () => {
  // The folder goes only once no build works in it.
  builds.release();
  await builds.untilEnded(0);
  rmSync(scratch, { recursive: true, force: true });
});

function makeRepo(name: string): void {
  const dir = path.join(workspace, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitFiles(dir, { "a.ts": "export function pick() {}\n" });
}

/** Runs `tmb init` in the workspace, which must pass; returns what it printed. */
function init(): string {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "init"], { cwd: workspace, env, encoding: "utf8" });
  expect(result).toMatchObject({ status: 0, stderr: "" });
  return result.stdout;
}

/** The commit a repo's base layer is at and when it was built. */
function layerOf(repo: string): { commit_sha: string; built_at: string } {
  const record = existingRecord(workspace);
  const graph = record.openGraph(repo);
  try {
    return graph.query("SELECT commit_sha, built_at FROM layers WHERE layer = 'base'").get() as { commit_sha: string; built_at: string };
  } finally {
    graph.close();
    record.close();
  }
}

const headOf = (repo: string) => git(path.join(workspace, repo), "rev-parse", "HEAD");

describe("tmb init and the code graphs", () => {
  test("with every graph current, builds nothing, starts no process and names each commit", () => {
    makeRepo("api");
    makeRepo("web");
    init();
    const before = ["api", "web"].map(layerOf);

    const said = init();

    expect(["api", "web"].map(layerOf)).toEqual(before);
    for (const repo of ["api", "web"]) expect(said).toContain(`\nThe code graph of ${repo} is current with main at ${headOf(repo).slice(0, 12)}.\n`);
    expect(said).not.toContain("Index");
    expect(builds.started()).toBe(0);
  });

  test("with graphs behind, returns before their build ends, and one process builds only those", async () => {
    for (const repo of ["api", "lib", "web"]) makeRepo(repo);
    init();
    const web = layerOf("web");
    const old = { api: layerOf("api"), lib: layerOf("lib") };
    for (const repo of ["api", "lib"]) commitFiles(path.join(workspace, repo), { "b.ts": "export function newer() {}\n" }, "second");

    builds.hold();
    const said = init();
    await builds.untilStarted(1);
    expect(said).toContain("\nUpdating the code graphs of api and lib in the background; lookups work meanwhile, and `tmb doctor` shows the state.\n");
    expect(said).toContain("\nThe code graph of web is current with main at ");
    expect(said).not.toContain("Index");
    expect(builds.ended()).toBe(0);
    expect({ api: layerOf("api"), lib: layerOf("lib") }).toEqual(old);

    builds.release();
    await builds.untilEnded(1);
    expect(builds.started()).toBe(1);
    for (const repo of ["api", "lib"]) expect(layerOf(repo).commit_sha).toBe(headOf(repo));
    expect(layerOf("web")).toEqual(web);
  });

  test("with no graph, says which repo it indexes and that it can take minutes, then builds it", () => {
    makeRepo("api");
    makeRepo("web");
    const lines = init().split("\n");
    for (const repo of ["api", "web"]) {
      const at = lines.indexOf(`Indexing the code graph of ${repo}; this can take minutes.`);
      expect(at).toBeGreaterThan(-1);
      expect(lines[at + 1]).toStartWith(`Indexed the code graph of ${repo} from main at ${headOf(repo).slice(0, 12)}: 1 files`);
    }
    expect(builds.started()).toBe(0);
  });

  test("a graph a newer reader wrote is left, in the words of a build that leaves it", () => {
    makeRepo("api");
    init();
    const record = existingRecord(workspace);
    const graph = record.openGraph("api");
    graph.run("UPDATE layers SET extractor = extractor + 1");
    graph.close();
    record.close();
    const before = layerOf("api");
    commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    expect(init()).toContain(`\nLeft the code graph of api from main at ${before.commit_sha.slice(0, 12)} as it is. A newer `);
    expect(layerOf("api")).toEqual(before);
    expect(builds.started()).toBe(0);
  });

  test("when no background process can start, builds the graph behind while init waits", async () => {
    makeRepo("api");
    init();
    const head = commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    const output: string[] = [];
    await runInit({
      projectDir: workspace,
      tmbCommand: ["tmb"],
      adapters: [HOST],
      supportedHostIds: [HOST.id],
      flags: {},
      out: (line) => output.push(line),
      tools: { places: { searchPath: "", stateDir: env.TMB_STATE_DIR! } },
      startGraphBuild: () => startAlone(path.join(scratch, "no-such-program"), [], env, workspace),
    });
    const at = output.indexOf("Indexing the code graph of api; this can take minutes.");
    expect(output[at + 1]).toStartWith(`Indexed the code graph of api from main at ${head.slice(0, 12)}`);
    expect(output.join("\n")).not.toContain("in the background");
    expect(layerOf("api").commit_sha).toBe(head);
  });
});
