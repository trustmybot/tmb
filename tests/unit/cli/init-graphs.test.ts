// tmb init and the code graphs of a project (2_ONBOARD.md, "When init builds the code graph"): a current
// one is left alone, and those that are missing or behind their base branch are built by one background
// process (trustmybot/tmb#1195). init runs as a child, so the background process is the real hidden
// command; tool installs are off.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { startAlone } from "../../../src/cli/updates/index.ts";
import { initLog, initLogLines } from "../../lib/init-log.ts";
import { type BackgroundBuilds, watchBackgroundBuilds } from "../../lib/background-build.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { fakeClaudeFolder } from "../../lib/fake-host.ts";
import { git } from "../../lib/git.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { commitFiles } from "../../lib/project.ts";
import { existingRecord, handleEvent } from "../../lib/record.ts";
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
    PATH: [signedOutGh(scratch).bin, fakeClaudeFolder(scratch), process.env.PATH].join(path.delimiter),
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

/** Runs `tmb init` in the workspace, which must pass; returns its log. */
function init(): string {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "init"], { cwd: workspace, env, encoding: "utf8" });
  expect(result).toMatchObject({ status: 0, stderr: "" });
  return initLog(workspace);
}

/** Runs init and waits for the background build it starts. */
async function initAndBuild(): Promise<void> {
  const before = builds.started();
  init();
  await builds.untilEnded(before + 1);
}

/** A lookup on the project's tool server, in a process of its own. */
function lookUp(repo: string): { isError: boolean; text: string } {
  const call = path.join(REPO_ROOT, "tests", "lib", "call-tool.ts");
  const result = spawnSync(process.execPath, [call, CLI_ENTRY, workspace, "code_graph_find", JSON.stringify({ query: "pick", repo })], { cwd: workspace, env, encoding: "utf8" });
  return JSON.parse(result.stdout) as { isError: boolean; text: string };
}

const claimFile = () => path.join(workspace, ".tmb", "graph-tools.claim");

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
  test("with every graph current, builds nothing, starts no process and names each commit", async () => {
    makeRepo("api");
    makeRepo("web");
    await initAndBuild();
    const before = ["api", "web"].map(layerOf);

    const said = init();

    expect(["api", "web"].map(layerOf)).toEqual(before);
    for (const repo of ["api", "web"]) expect(said).toContain(`\nThe code graph of ${repo} is current with main at ${headOf(repo).slice(0, 12)}.\n`);
    expect(said).not.toContain("in the background");
    expect(builds.started()).toBe(1);
  });

  test("with graphs behind, returns before their build ends, and one process builds only those", async () => {
    for (const repo of ["api", "lib", "web"]) makeRepo(repo);
    await initAndBuild();
    const web = layerOf("web");
    const old = { api: layerOf("api"), lib: layerOf("lib") };
    for (const repo of ["api", "lib"]) commitFiles(path.join(workspace, repo), { "b.ts": "export function newer() {}\n" }, "second");

    builds.hold();
    const said = init();
    await builds.untilStarted(2);
    expect(said).toContain("\nUpdating the code graphs of api and lib in the background; lookups work meanwhile, and `tmb doctor` shows the state.\n");
    expect(said).toContain("\nThe code graph of web is current with main at ");
    expect(builds.ended()).toBe(1);
    expect({ api: layerOf("api"), lib: layerOf("lib") }).toEqual(old);

    builds.release();
    await builds.untilEnded(2);
    expect(builds.started()).toBe(2);
    for (const repo of ["api", "lib"]) expect(layerOf(repo).commit_sha).toBe(headOf(repo));
    expect(layerOf("web")).toEqual(web);
  });

  test("with no graph, builds nothing itself and names the repos; from then on a lookup says each is being built, until the process has built it", async () => {
    makeRepo("api");
    makeRepo("web");
    // Held before it does anything, so all that says a build runs is what init left.
    builds.hold();
    const said = init();
    await builds.untilStarted(1);
    expect(said).toContain("\nBuilding the code graphs of api and web for the first time in the background; a first graph can take minutes, lookups in its repo work once it is there, and `tmb doctor` shows the state.\n");
    expect(said).not.toContain("Index");
    for (const repo of ["api", "web"]) {
      expect(lookUp(repo)).toEqual({ isError: true, text: expect.stringContaining(`The code graph of the repo ${repo} is being built for the first time`) });
      expect(existsSync(path.join(workspace, repo, ".code-graph"))).toBe(false);
    }
    const doctor = spawnSync(process.execPath, [CLI_ENTRY, "doctor"], { cwd: workspace, env, encoding: "utf8" }).stdout;
    expect(doctor).toContain("the code graph of api is being built for the first time");

    builds.release();
    await builds.untilEnded(1);
    expect(builds.started()).toBe(1);
    for (const repo of ["api", "web"]) {
      expect(layerOf(repo).commit_sha).toBe(headOf(repo));
      expect(lookUp(repo).isError).toBe(false);
    }
    expect(existsSync(claimFile())).toBe(false);
  });

  test("behind another process's claim, a repo added since counts as being built from init's end until its waiting process is killed", async () => {
    makeRepo("api");
    await initAndBuild();
    makeRepo("web");
    // This process stands for a build of api that goes on.
    writeFileSync(claimFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), repo: "api" }));
    const said = () => [
      lookUp("web").text,
      handleEvent({ type: "session-start", projectDir: workspace, unattended: false }).context,
      spawnSync(process.execPath, [CLI_ENTRY, "doctor"], { cwd: workspace, env, encoding: "utf8" }).stdout,
    ];
    // Held before it does anything, then waiting for the claim itself.
    builds.hold();
    init();
    await builds.untilStarted(2);
    for (const text of said()) expect(text).toContain("being built for the first time");
    builds.release();
    await Bun.sleep(1500);
    for (const text of said()) expect(text).toContain("being built for the first time");

    await builds.kill();
    const [lookup, start, doctor] = said();
    for (const text of [lookup, start]) expect(text).toContain("nothing is building it");
    expect(doctor).not.toContain("being built for the first time");

    // Init again builds it once the claim is free, and what the killed process left is gone.
    init();
    await builds.untilStarted(3);
    rmSync(claimFile());
    await builds.untilEnded(3);
    expect(layerOf("web").commit_sha).toBe(headOf("web"));
    expect(readdirSync(path.join(workspace, ".tmb")).filter((name) => /^graph-tools\.(claim|waiting)/.test(name))).toEqual([]);
  });

  test("with one graph missing and one behind, one line tells them apart", async () => {
    makeRepo("api");
    await initAndBuild();
    commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    makeRepo("web");
    const said = init();
    await builds.untilEnded(2);
    expect(said).toContain("\nBuilding the code graph of web for the first time and updating the code graph of api in the background; ");
    for (const repo of ["api", "web"]) expect(layerOf(repo).commit_sha).toBe(headOf(repo));
  });

  test("a base branch with no commit to build from is said, and no process starts", async () => {
    makeRepo("api");
    await initAndBuild();
    rmSync(path.join(workspace, "api", ".code-graph"), { recursive: true });
    const record = existingRecord(workspace);
    record.set("repos", { api: { base_branch: "gone", checks: [] } });
    record.close();
    const before = builds.started();
    expect(init()).toContain("\nThe code graph of api is not indexed yet: ");
    expect(builds.started()).toBe(before);
  });

  test("a graph a newer reader wrote is left, in the words of a build that leaves it", async () => {
    makeRepo("api");
    await initAndBuild();
    const record = existingRecord(workspace);
    const graph = record.openGraph("api");
    graph.run("UPDATE layers SET extractor = extractor + 1");
    graph.close();
    record.close();
    const before = layerOf("api");
    commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    expect(init()).toContain(`\nLeft the code graph of api from main at ${before.commit_sha.slice(0, 12)} as it is. A newer `);
    expect(layerOf("api")).toEqual(before);
    expect(builds.started()).toBe(1);
  });

  test("when no background process can start, builds a graph behind and a first one while init waits", async () => {
    makeRepo("api");
    await initAndBuild();
    const head = commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    makeRepo("web");
    await runInit({
      projectDir: workspace,
      tmbCommand: ["tmb"],
      adapters: [HOST],
      supportedHostIds: [HOST.id],
      flags: {},
      out: () => {},
      tools: { places: { searchPath: "", stateDir: env.TMB_STATE_DIR! } },
      startGraphBuild: () => startAlone(path.join(scratch, "no-such-program"), [], env, workspace),
    });
    const output = initLogLines(workspace);
    const at = output.indexOf("Indexing the code graph of api; this can take minutes.");
    expect(output[at + 1]).toStartWith(`Indexed the code graph of api from main at ${head.slice(0, 12)}`);
    expect(output).toContain("Indexing the code graph of web; this can take minutes.");
    expect(output.join("\n")).not.toContain("in the background");
    expect(layerOf("api").commit_sha).toBe(head);
    expect(layerOf("web").commit_sha).toBe(headOf("web"));
    expect(existsSync(claimFile())).toBe(false);
  });
});
