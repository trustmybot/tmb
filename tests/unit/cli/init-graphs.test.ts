// tmb init and the code graphs of a project (2_ONBOARD.md, "When init builds the code graph"): a current
// one is left alone, and those that are missing or behind their base branch are built by one background
// process (trustmybot/tmb#1195). The background process is the real hidden command, also where init itself
// runs in this process; tool installs are off.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { startAlone } from "../../../src/cli/updates/index.ts";
import { initLog, initLogLines } from "../../lib/init-log.ts";
import { type BackgroundBuilds, watchBackgroundBuilds } from "../../lib/background-build.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { pathWithFakeClaude } from "../../lib/fake-host.ts";
import { git } from "../../lib/git.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { commitFiles } from "../../lib/project.ts";
import { existingRecord, handleEvent, runTool } from "../../lib/record.ts";
import { until } from "../../lib/stand-in-process.ts";
import { HOST } from "../../lib/workspace.ts";
import { copyIndexedProject, firstCommit, installsOffState, tmbHere } from "./graph-project-fixtures.ts";

setDefaultTimeout(30_000);

let scratch: string;
let workspace: string;
let env: Record<string, string>;
let builds: BackgroundBuilds;

/** The environment of a machine in `scratch`, with its programs written there. */
function machine(scratch: string): Record<string, string> {
  return {
    PATH: [signedOutGh(scratch).bin, pathWithFakeClaude(scratch)].join(path.delimiter),
    HOME: path.join(scratch, "home"),
    XDG_CONFIG_HOME: path.join(scratch, "xdg-config"),
    CLAUDE_CONFIG_DIR: path.join(scratch, "claude-config"),
    TMB_STATE_DIR: installsOffState(),
    TMB_NO_UPDATE: "1",
    TMB_NO_FEEDBACK: "1",
  };
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-init-graphs-")));
  workspace = path.join(scratch, "workspace");
  builds = watchBackgroundBuilds(path.join(scratch, "builds"));
  env = { ...machine(scratch), ...builds.env };
});

afterEach(async () => {
  // The folder goes only once no build works in it.
  builds.release();
  await builds.untilEnded(0);
  rmSync(scratch, { recursive: true, force: true });
});

const FILES = { "a.ts": "export function pick() {}\n" };
const makeRepo = (name: string): void => firstCommit(path.join(workspace, name), FILES);

/** Makes the workspace with these repos, set up by an earlier init whose background build ended; `builds` counts only those started since. */
const indexed = (...repos: string[]) => copyIndexedProject(scratch, "workspace", Object.fromEntries(repos.map((repo) => [repo, FILES])), machine);

/** Runs `tmb init` in the workspace, in this process, which must pass; returns its log. */
async function init(): Promise<string> {
  expect(await tmbHere(workspace, ["init"], { env })).toMatchObject({ status: 0, stderr: "" });
  return initLog(workspace);
}

/** A lookup on the project's tool server, in a process of its own. */
function lookUp(repo: string): { isError: boolean; text: string } {
  const call = path.join(REPO_ROOT, "tests", "lib", "call-tool.ts");
  const result = spawnSync(process.execPath, [call, CLI_ENTRY, workspace, "code_graph_find", JSON.stringify({ query: "pick", repo })], { cwd: workspace, env, encoding: "utf8" });
  return JSON.parse(result.stdout) as { isError: boolean; text: string };
}

/** The text of the same lookup in this process, its refusal included. */
async function lookUpHere(repo: string): Promise<string> {
  const record = existingRecord(workspace);
  try {
    return JSON.stringify(await runTool("code_graph_find", record.store, { kind: "agent", role: "planner", host: "test" }, { query: "pick", repo }, { projectDir: workspace }));
  } catch (error) {
    return (error as Error).message;
  } finally {
    record.close();
  }
}

const doctor = async () => (await tmbHere(workspace, ["doctor"], { env })).stdout;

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
    const repos = ["api", "lib", "web"];
    await indexed(...repos);
    const before = repos.map(layerOf);

    const said = await init();

    expect(repos.map(layerOf)).toEqual(before);
    for (const repo of repos) expect(said).toContain(`\nThe code graph of ${repo} is current with main at ${headOf(repo).slice(0, 12)}.\n`);
    expect(said).not.toContain("in the background");
    expect(builds.started()).toBe(0);
  });

  test("with graphs behind, returns before their build ends, and one process builds only those", async () => {
    await indexed("api", "lib", "web");
    const web = layerOf("web");
    const old = { api: layerOf("api"), lib: layerOf("lib") };
    for (const repo of ["api", "lib"]) commitFiles(path.join(workspace, repo), { "b.ts": "export function newer() {}\n" }, "second");

    builds.hold();
    const said = await init();
    await builds.untilStarted(1);
    expect(said).toContain("\nUpdating the code graphs of api and lib in the background; lookups work meanwhile, and `tmb doctor` shows the state.\n");
    expect(said).toContain("\nThe code graph of web is current with main at ");
    expect(builds.ended()).toBe(0);
    expect({ api: layerOf("api"), lib: layerOf("lib") }).toEqual(old);

    builds.release();
    await builds.untilEnded(1);
    expect(builds.started()).toBe(1);
    for (const repo of ["api", "lib"]) expect(layerOf(repo).commit_sha).toBe(headOf(repo));
    expect(layerOf("web")).toEqual(web);
  });

  test("with no graph, builds nothing itself and names the repos; from then on a lookup says each is being built, until the process has built it", async () => {
    makeRepo("api");
    makeRepo("web");
    // Held before it does anything, so all that says a build runs is what init left.
    builds.hold();
    // A process of its own, which ends while the build it started goes on.
    const result = spawnSync(process.execPath, [CLI_ENTRY, "init"], { cwd: workspace, env, encoding: "utf8" });
    expect(result).toMatchObject({ status: 0, stderr: "" });
    const said = initLog(workspace);
    await builds.untilStarted(1);
    expect(said).toContain("\nBuilding the code graphs of api and web for the first time in the background; a first graph can take minutes, lookups in its repo work once it is there, and `tmb doctor` shows the state.\n");
    expect(said).not.toContain("Index");
    for (const repo of ["api", "web"]) {
      expect(await lookUpHere(repo)).toContain(`The code graph of the repo ${repo} is being built for the first time`);
      expect(existsSync(path.join(workspace, repo, ".code-graph"))).toBe(false);
    }
    expect(lookUp("api")).toEqual({ isError: true, text: expect.stringContaining("The code graph of the repo api is being built for the first time") });
    expect(await doctor()).toContain("the code graph of api is being built for the first time");

    builds.release();
    await builds.untilEnded(1);
    expect(builds.started()).toBe(1);
    for (const repo of ["api", "web"]) {
      expect(layerOf(repo).commit_sha).toBe(headOf(repo));
      // Its answer, not a refusal, which names no file.
      expect(await lookUpHere(repo)).toContain("a.ts");
    }
    expect(lookUp("api").isError).toBe(false);
    expect(existsSync(claimFile())).toBe(false);
  });

  test("behind another process's claim, a repo added since counts as being built from init's end until its waiting process is killed", async () => {
    await indexed("api");
    makeRepo("web");
    // This process stands for a build of api that goes on.
    writeFileSync(claimFile(), JSON.stringify({ pid: process.pid, at: new Date().toISOString(), repo: "api" }));
    const said = async () => [
      await lookUpHere("web"),
      handleEvent({ type: "session-start", projectDir: workspace, unattended: false }).context,
      await doctor(),
    ];
    // Held before it does anything, then waiting for the claim itself.
    builds.hold();
    await init();
    await builds.untilStarted(1);
    for (const text of await said()) expect(text).toContain("being built for the first time");
    builds.release();
    // Its own entry replaces the one init wrote for it, which says it was handed over.
    const waiting = () => readdirSync(path.join(workspace, ".tmb")).filter((name) => /^graph-tools\.waiting\.\d+$/.test(name)).map((name) => readFileSync(path.join(workspace, ".tmb", name), "utf8"));
    await until(() => waiting().length === 1 && !waiting()[0]!.includes('"handed"'));
    for (const text of await said()) expect(text).toContain("being built for the first time");

    await builds.kill();
    const [lookup, start, checked] = await said();
    for (const text of [lookup, start]) expect(text).toContain("nothing is building it");
    expect(checked).not.toContain("being built for the first time");

    // Init again builds it once the claim is free, and what the killed process left is gone.
    await init();
    await builds.untilStarted(2);
    rmSync(claimFile());
    await builds.untilEnded(2);
    expect(layerOf("web").commit_sha).toBe(headOf("web"));
    expect(readdirSync(path.join(workspace, ".tmb")).filter((name) => /^graph-tools\.(claim|waiting)/.test(name))).toEqual([]);
  });

  test("with one graph missing and one behind, one line tells them apart", async () => {
    await indexed("api");
    commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    makeRepo("web");
    const said = await init();
    await builds.untilEnded(1);
    expect(said).toContain("\nBuilding the code graph of web for the first time and updating the code graph of api in the background; ");
    for (const repo of ["api", "web"]) expect(layerOf(repo).commit_sha).toBe(headOf(repo));
  });

  test("a base branch with no commit to build from is said, and no process starts", async () => {
    await indexed("api");
    rmSync(path.join(workspace, "api", ".code-graph"), { recursive: true });
    const record = existingRecord(workspace);
    record.set("repos", { api: { base_branch: "gone", checks: [] } });
    record.close();
    expect(await init()).toContain("\nThe code graph of api is not indexed yet: ");
    expect(builds.started()).toBe(0);
  });

  test("a graph a newer reader wrote is left, in the words of a build that leaves it", async () => {
    await indexed("api");
    const record = existingRecord(workspace);
    const graph = record.openGraph("api");
    graph.run("UPDATE layers SET extractor = extractor + 1");
    graph.close();
    record.close();
    const before = layerOf("api");
    commitFiles(path.join(workspace, "api"), { "b.ts": "export function newer() {}\n" }, "second");
    expect(await init()).toContain(`\nLeft the code graph of api from main at ${before.commit_sha.slice(0, 12)} as it is. A newer `);
    expect(layerOf("api")).toEqual(before);
    expect(builds.started()).toBe(0);
  });

  test("when no background process can start, builds a graph behind and a first one while init waits", async () => {
    await indexed("api");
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
