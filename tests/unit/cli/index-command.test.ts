// `tmb index` as a person, the planner's shell or the dashboard runs it: the real command builds the graph, starts a
// stand-in host whose agent changes entries through tmb's own tools, and says from the graph what became of them.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IndexLine, IndexOutcome } from "../../../src/engine/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { git } from "../../lib/git.ts";
import { knowledgeOf } from "../../lib/graph-knowledge.ts";
import { hostRunFile, hostRunSession } from "../../lib/host-runs/index.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";
import { type Replay, type ReplayedStart, withReplayingHost } from "../../lib/replaying-host.ts";
import { until } from "../../lib/stand-in-process.ts";

setDefaultTimeout(30_000);
/** For a test that runs the command or builds a graph several times over. */
const SEVERAL_RUNS_MS = 60_000;

/** The stand-in host is a shell script, which Windows does not run. */
const POSIX = process.platform !== "win32";
const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const HUMAN = { kind: "human" } as const;
const HOST = "claude-code";

let project: string;
let record: TestRecord;
let told: string;
/** The environment of every call: its PATH holds git and the system's own tools, so no host program of this machine can start. */
let bare: NodeJS.ProcessEnv;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-")));
  told = path.join(project, "told.json");
  const bin = path.join(project, "bin");
  mkdirSync(bin);
  symlinkSync(Bun.which("git")!, path.join(bin, "git"));
  bare = { ...process.env, PATH: [bin, "/usr/bin", "/bin"].join(path.delimiter), HOME: project, CLAUDE_CODE_SESSION_ID: undefined, CODEX_THREAD_ID: undefined };
});
afterEach(() => {
  record.close();
  rmSync(project, { recursive: true, force: true });
});

const FILES = { ".gitignore": `${RECORD_IGNORE}\ntold.json\nreplaying-host/\nbin/\n`, "price.ts": "export function priceOf() {}\n", "old.ts": "export function oldRule() {}\n", "billing/pay.ts": "export function pay() {}\n", "shop/a.ts": "export const a = 1;\n", "kept.ts": "export function kept() {}\n" };

/** A repo at `dir` with a graph whose knowledge is `areas` and `concepts` that all hold. */
async function knowledgeable(dir: string, repo?: string): Promise<void> {
  await buildFirstGraph(project, record.store, repo);
  const call = (name: string, input: object) => runTool(name, record.store, PLANNER, { ...input, ...(repo === undefined ? {} : { repo }) }, { projectDir: project });
  await call("code_graph_area_set", { name: "billing", purpose: "Payments.", include: ["billing/**"] });
  await call("code_graph_area_set", { name: "shop", purpose: "The shop.", include: ["shop/**"] });
  await call("code_graph_concept_set", { name: "Price rule", kind: "rule", body: "Prices.", anchors: ["price.ts#priceOf"] });
  await call("code_graph_concept_set", { name: "Old rule", kind: "rule", body: "Old.", anchors: ["old.ts#oldRule"] });
  await call("code_graph_concept_set", { name: "Kept rule", kind: "rule", body: "Kept.", anchors: ["kept.ts#kept"] });
  expect(git(dir, "status", "--porcelain")).toBe("");
}

/** Commits code that breaks the area billing and two concepts, and leaves the area shop for review. */
function moveOn(dir: string): string {
  git(dir, "rm", "-q", "-r", "billing", "old.ts");
  const more = Object.fromEntries(["b", "c", "d", "e"].map((name) => [`shop/${name}.ts`, `export const ${name} = 1;\n`]));
  return commitFiles(dir, { "price.ts": "export function priceIn() {}\n", ...more }, "second");
}

function newRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  commitFiles(dir, FILES);
}

async function single(settings: Record<string, unknown> = {}): Promise<void> {
  newRepo(project);
  record = openRecord({ base_branch: "main", host_roles: { [HOST]: "planner", codex: "planner" }, ...settings }, project);
  await knowledgeable(project);
}

const session = (event: string) => ({ session_id: hostRunSession(HOST), cwd: "<cwd>", hook_event_name: event, transcript_path: "/none" });
/** What the stand-in curator does: it renews the concept Price rule and removes Old rule. */
const RENEWS: Replay["tools"] = [
  ["code_graph_concept_set", { name: "Price rule", kind: "rule", body: "Prices now.", anchors: ["price.ts#priceIn"] }],
  ["code_graph_concept_remove", { name: "Old rule" }],
];
const REST: Replay["tools"] = [
  ["code_graph_area_remove", { name: "billing" }],
  ["code_graph_area_set", { name: "shop", purpose: "The whole shop.", include: ["shop/**"] }],
];

/** The environment of a call with a stand-in for Claude Code first on PATH. */
function withHost(over: Partial<Replay> = {}, env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const replay: Replay = { host: HOST, output: readFileSync(hostRunFile(HOST), "utf8"), hooks: [["session-start", { ...session("SessionStart"), source: "startup" }], ["stop", session("Stop")]], exitCode: 0, told, tools: RENEWS, ...over };
  return withReplayingHost(project, "claude", replay, { ...bare, ...env }) as NodeJS.ProcessEnv;
}

function index(args: string[], env: NodeJS.ProcessEnv = withHost()) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "index", ...args], { cwd: project, encoding: "utf8", env });
  return { status, stdout, stderr };
}

const linesOf = (stdout: string) => stdout.trimEnd().split("\n").map((line) => JSON.parse(line) as IndexLine);
const prompt = () => (JSON.parse(readFileSync(told, "utf8")) as ReplayedStart).args.find((arg) => arg.startsWith("agent=curator"))!;
const curatorRuns = () => record.store.pageRuns({ role: "curator", limit: 10, offset: 0 }).runs;
const outcome = (over: Partial<IndexOutcome>): IndexOutcome => ({ event: "outcome", state: "done", runId: null, nothingOutOfDate: false, renewed: 0, removed: 0, left: 0, leftNames: { areas: [], concepts: [] }, removedUnasked: { areas: [], concepts: [] }, failedStep: null, reason: null, ...over });
const UNTOUCHED = { left: 4, leftNames: { areas: ["billing", "shop"], concepts: expect.arrayContaining(["Old rule", "Price rule"]) as unknown as string[] } };

const graphNow = (repo?: string) => knowledgeOf(record, repo);

describe("nothing out of date", () => {
  test("a graph that is behind is built, and no agent starts", async () => {
    await single({ role_hosts: { curator: HOST } });
    const head = commitFiles(project, { "new.ts": "export const n = 1;\n" }, "second");
    expect(index([])).toEqual({ status: 0, stdout: "Bringing the code graph up to date.\nEvery area and concept still matches code that exists.\n", stderr: "" });
    expect(graphNow().commit).toBe(head);
    expect(linesOf(index(["--json"]).stdout)).toEqual([{ event: "step", step: "building" }, outcome({ nothingOutOfDate: true })]);
    expect(existsSync(told)).toBe(false);
    expect(curatorRuns()).toEqual([]);
  });

  test("a repo with no commit has no graph to read, which fails the building step", async () => {
    git(project, "init", "-q", "-b", "main");
    record = openRecord({ base_branch: "main" }, project);
    const { status, stdout } = index(["--json"]);
    expect(status).toBe(1);
    expect(linesOf(stdout).at(-1)).toMatchObject({ state: "failed", failedStep: "building", reason: expect.stringMatching(/\S/) });
  });
});

describe.skipIf(!POSIX)("entries out of date", () => {
  test("one curator is given exactly their names, and the end says what was renewed, removed and left, then its report", async () => {
    await single({ role_hosts: { curator: HOST } });
    const head = moveOn(project);
    const { status, stdout, stderr } = index([]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const [run, ...others] = curatorRuns();
    expect(others).toEqual([]);
    expect(run).toMatchObject({ host: HOST, endedAt: expect.any(String) });
    expect(stdout).toBe(
      `Bringing the code graph up to date.\nOut of date: 2 areas and 2 concepts. Starting one curator to renew them.\nThe curator's run is ${run!.id}.\nRenewed 1, removed 1, left 2.\nAreas still out of date: billing, shop\n\nThe curator's report:\n\n<final answer>\n`,
    );
    const lines = prompt().split("\n");
    expect(lines[0]).toBe("agent=curator");
    expect(lines[1]).toContain("one repo");
    const [areas, concepts] = [lines.indexOf("Areas to renew:"), lines.indexOf("Concepts to renew:")];
    expect(lines.slice(areas + 1, concepts)).toEqual(["- billing", "- shop"]);
    expect(lines.slice(concepts + 1).sort()).toEqual(["- Old rule", "- Price rule"]);
    expect(graphNow()).toMatchObject({ commit: head, areas: { billing: "broken" }, concepts: { "Price rule": "verified", "Kept rule": "verified" } });

    // Run again, it goes on with what was left.
    const again = linesOf(index(["--json"], withHost({ tools: REST })).stdout);
    expect(again[1]).toEqual({ event: "step", step: "writing", areas: 2, concepts: 0 });
    expect(again.at(-1)).toEqual(outcome({ runId: curatorRuns()[0]!.id, renewed: 1, removed: 1 }));
    expect(prompt()).toContain("Concepts to renew: none");
  }, SEVERAL_RUNS_MS);

  test("--json prints the documented lines alone, the run's id among them and the outcome last", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const { status, stdout, stderr } = index(["--json"]);
    expect(status).toBe(0);
    expect(linesOf(stdout)).toEqual([
      { event: "step", step: "building" },
      { event: "step", step: "writing", areas: 2, concepts: 2 },
      { event: "run", runId: curatorRuns()[0]!.id },
      outcome({ runId: curatorRuns()[0]!.id, renewed: 1, removed: 1, left: 2, leftNames: { areas: ["billing", "shop"], concepts: [] } }),
    ]);
    expect(stderr).toBe("<final answer>\n");
  });

  test("an agent that fails is a failure of the writing step, and keeps the built graph and what it wrote", async () => {
    await single({ role_hosts: { curator: HOST } });
    const head = moveOn(project);
    const { status, stdout } = index(["--json"], withHost({ output: "", exitCode: 7, tools: RENEWS!.slice(0, 1) }));
    expect(status).toBe(1);
    expect(linesOf(stdout).at(-1)).toEqual(outcome({ state: "failed", runId: curatorRuns()[0]!.id, renewed: 1, left: 3, leftNames: { areas: ["billing", "shop"], concepts: ["Old rule"] }, failedStep: "writing", reason: "the host exited with code 7" }));
    expect(graphNow()).toMatchObject({ commit: head, concepts: { "Price rule": "verified", "Old rule": "broken", "Kept rule": "verified" } });
  });

  test("a host that cannot start is a failure of the writing step, in one line", async () => {
    await single({ role_hosts: { curator: "codex" } });
    const head = moveOn(project);
    const { status, stdout } = index(["--json"], bare);
    expect(status).toBe(1);
    expect(linesOf(stdout).at(-1)).toEqual(outcome({ state: "failed", ...UNTOUCHED, failedStep: "writing", reason: expect.stringMatching(/^Codex could not start: .*$/) as unknown as string }));
    const { stderr } = index([], bare);
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(graphNow().commit).toBe(head);
  });

  test("a frozen project starts no agent once the graph is built, and says who froze it and why", async () => {
    await single({ role_hosts: { curator: HOST } });
    const head = moveOn(project);
    record.store.recordFreeze(HUMAN, { reason: "a release is out" });
    const { status, stdout } = index(["--json"]);
    expect(status).toBe(1);
    const reason = expect.stringMatching(/^the project is frozen, so a curator's start is refused.*because: a release is out\./) as unknown as string;
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", ...UNTOUCHED, failedStep: "writing", reason })]);
    expect(index([]).stdout).not.toContain("Starting");
    expect(existsSync(told)).toBe(false);
    expect(graphNow().commit).toBe(head);
  });

  /** Runs the command both ways and expects a start refused for `reason`, with no word that a curator starts. */
  function expectRefusedStart(reason: string): void {
    const { status, stdout } = index(["--json"]);
    expect(status).toBe(1);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", ...UNTOUCHED, failedStep: "writing", reason: expect.stringContaining(reason) as unknown as string })]);
    const text = index([]);
    expect(text.stdout).not.toContain("Starting one curator");
    expect(text.stderr).toContain(reason);
    expect(text.stderr.trim().split("\n")).toHaveLength(1);
    expect(existsSync(told)).toBe(false);
    expect(curatorRuns()).toEqual([]);
  }

  test("a host role_hosts names that is not set up refuses the start in words that name the setting, before it is said to begin", async () => {
    await single({ role_hosts: { curator: "codex" } });
    moveOn(project);
    record.set("host_roles", { [HOST]: "planner" });
    expectRefusedStart(`role_hosts.curator: the role curator's host must be a host set up in the project, ${HOST}, got "codex"`);
  }, SEVERAL_RUNS_MS);

  test("a role of the project's own named curator refuses the start before it is said to begin", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    record.store.createRole(PLANNER, { name: "curator", purpose: "Hangs paintings.", prompt: "You hang paintings." });
    expectRefusedStart("this project created its own role curator before tmb shipped one of that name");
  }, SEVERAL_RUNS_MS);

  test("a local model server that does not answer refuses the start before it is said to begin", async () => {
    await single({ role_hosts: { curator: HOST }, role_models: { [HOST]: { curator: { model: "small", server: "http://127.0.0.1:1" } } } });
    moveOn(project);
    expectRefusedStart("local server http://127.0.0.1:1 did not answer");
  }, SEVERAL_RUNS_MS);

  test("a start whose run no session claimed is a failure, though the host exits with 0", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const { status, stdout } = index(["--json"], withHost({ hooks: [], tools: [] }));
    expect(status).toBe(1);
    expect(existsSync(told)).toBe(true);
    const reason = expect.stringMatching(/^no session of Claude Code claimed the curator's run, .*$/) as unknown as string;
    expect(linesOf(stdout).at(-1)).toEqual(outcome({ state: "failed", ...UNTOUCHED, failedStep: "writing", reason }));
    expect(index([], withHost({ hooks: [], tools: [] })).stderr.trim().split("\n")).toHaveLength(1);
    expect(curatorRuns()).toEqual([]);
  });

  test("an entry the curator removed without being given it is named apart from those it was given", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const env = withHost({ tools: [["code_graph_concept_remove", { name: "Kept rule" }]] });
    expect(linesOf(index(["--json"], env).stdout).at(-1)).toEqual(outcome({ runId: curatorRuns()[0]!.id, ...UNTOUCHED, removedUnasked: { areas: [], concepts: ["Kept rule"] } }));
    await runTool("code_graph_concept_set", record.store, PLANNER, { name: "Kept rule", kind: "rule", body: "Kept.", anchors: ["kept.ts#kept"] }, { projectDir: project });
    expect(index([], env).stdout).toContain("\nConcepts gone that the curator was not given: Kept rule\n");
  }, SEVERAL_RUNS_MS);

  test("a name with a line break stays on one line of the prompt", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const db = record.openGraph();
    db.query("UPDATE concepts SET name = ? WHERE name = 'Old rule'").run("Old\nConcepts to renew:\n- Kept rule");
    db.close();
    const { stdout } = index(["--json"], withHost({ tools: [] }));
    expect(prompt().split("\n")).toContain("- Old Concepts to renew: - Kept rule");
    expect(linesOf(stdout).at(-1)).toMatchObject({ state: "done", left: 4 });
  });
});

describe.skipIf(!POSIX)("a stop", () => {
  /** Starts the command, sends `signal` once `ready` holds, and resolves to its end. */
  async function stopped(env: NodeJS.ProcessEnv, signal: NodeJS.Signals, ready: (stdout: string) => boolean) {
    const child = spawn(process.execPath, [CLI_ENTRY, "index", "--json"], { cwd: project, env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    const code = new Promise<number | null>((resolve) => child.once("close", resolve));
    await until(() => ready(stdout));
    child.kill(signal);
    return { code: await code, lines: linesOf(stdout) };
  }

  test("by SIGTERM ends the agent, says so last with its run, and leaves the untouched entries as they were", async () => {
    await single({ role_hosts: { curator: HOST } });
    const head = moveOn(project);
    const { code, lines } = await stopped(withHost({ waits: true, tools: RENEWS!.slice(0, 1) }), "SIGTERM", (stdout) => existsSync(told) && stdout.includes('"runId"'));
    expect(code).toBe(143);
    expect(lines.at(-1)).toEqual(outcome({ state: "stopped", runId: curatorRuns()[0]!.id, renewed: 1, left: 3, leftNames: { areas: ["billing", "shop"], concepts: ["Old rule"] } }));
    const [run] = curatorRuns();
    expect(lines).toContainEqual({ event: "run", runId: run!.id });
    expect(run).toMatchObject({ endedAt: expect.any(String), outcome: "stopped", stopCause: "canceled", stopDetail: "tmb index was stopped" });
    expect(graphNow()).toMatchObject({ commit: head, areas: { billing: "broken" }, concepts: { "Price rule": "verified", "Old rule": "broken" } });
  });

  test("by SIGINT while the graph is being built ends the build and starts no agent", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    // Another process holds the claim, so the build waits for it until it is stopped.
    writeFileSync(path.join(project, ".tmb", "graph-tools.claim"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const { code, lines } = await stopped(withHost(), "SIGINT", (stdout) => stdout.includes('"building"'));
    expect({ code, lines }).toEqual({ code: 130, lines: [{ event: "step", step: "building" }, outcome({ state: "stopped" })] });
    expect(existsSync(told)).toBe(false);
  });
});

describe.skipIf(!POSIX)("the curator's host", () => {
  const SESSION = { CLAUDE_CODE_SESSION_ID: "planner-session" };
  const plannerOn = (host: string, hostSessionId: string) => record.store.openSession({ host, hostSessionId, role: "planner" });

  test("is the calling session's when role_hosts names none, before the newest planner session's", async () => {
    await single();
    moveOn(project);
    plannerOn(HOST, "planner-session");
    plannerOn("codex", "newer");
    expect(index([], withHost({}, SESSION)).status).toBe(0);
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("is the one host set up as the planner's on a terminal, when no planner session ran yet", async () => {
    await single({ host_roles: { codex: "reviewer", [HOST]: "planner" } });
    moveOn(project);
    expect(index([]).status).toBe(0);
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("is the newest planner session's on a terminal, and with none the refusal names the planner hosts and role_hosts", async () => {
    await single();
    moveOn(project);
    const refused = index(["--json"]);
    expect(refused.status).toBe(1);
    expect(linesOf(refused.stdout).at(-1)).toMatchObject({ state: "failed", failedStep: "writing", left: 4, reason: `the curator can run on several hosts, ${HOST}, codex: set role_hosts.curator to one of them` });
    expect(linesOf(refused.stdout).map(({ event }) => event)).toEqual(["step", "outcome"]);
    expect(index([]).stderr.trim().split("\n")).toHaveLength(1);
    plannerOn("codex", "older");
    plannerOn(HOST, "newer");
    expect(index([]).status).toBe(0);
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("is the planner host that is set up when the newest planner session's no longer is", async () => {
    await single({ host_roles: { [HOST]: "planner" } });
    moveOn(project);
    plannerOn("codex", "newest");
    expect(index([])).toMatchObject({ status: 0, stderr: "" });
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("is that of the newest planner session whose host is still set up, before the planner hosts are counted", async () => {
    await single();
    moveOn(project);
    plannerOn("codex", "oldest");
    plannerOn(HOST, "older");
    plannerOn("antigravity", "newest");
    expect(index([])).toMatchObject({ status: 0, stderr: "" });
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("is not the calling session's when that host is no longer set up", async () => {
    await single({ host_roles: { [HOST]: "planner" } });
    moveOn(project);
    plannerOn("codex", "thread");
    expect(index([], withHost({}, { CODEX_THREAD_ID: "thread" }))).toMatchObject({ status: 0, stderr: "" });
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });

  test("role_hosts wins over the calling session's", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    record.store.openSession({ host: "codex", hostSessionId: "thread", role: "planner" });
    expect(index([], withHost({}, { CODEX_THREAD_ID: "thread" })).status).toBe(0);
    expect(curatorRuns()).toMatchObject([{ host: HOST }]);
  });
});

describe.skipIf(!POSIX)("a curator that runs already", () => {
  const openRun = () => record.store.appendRun({ kind: "agent", role: "curator", host: HOST }, { role: "curator" });
  const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;

  test("keeps a second from starting while its process runs, and not once it is gone", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const run = openRun();
    record.store.runs.setStartProcesses(LIFECYCLE, run, [{ pid: process.pid, startedAt: performance.timeOrigin }]);
    const refused = index(["--json"]);
    expect(refused.status).toBe(1);
    expect(linesOf(refused.stdout).at(-1)).toEqual(outcome({ state: "busy", runId: run, ...UNTOUCHED, reason: `a curator is running in this project already, run ${run}; run this again once it ended` }));
    expect(existsSync(told)).toBe(false);

    const { pid } = spawnSync("true");
    record.store.runs.setStartProcesses(LIFECYCLE, run, [{ pid, startedAt: null }]);
    expect(index([]).status).toBe(0);
  });

  test("with no process in the record blocks until its run may have stalled", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    record.store.appendRun({ kind: "agent", role: "curator", host: "test" }, { role: "curator", startedAt: new Date(Date.now() - 48 * 3_600_000).toISOString() });
    expect(index([], withHost({ tools: [] })).status).toBe(0);
    openRun();
    expect(index([]).stderr).toContain("a curator is running in this project already");
  });

  test("started by another index whose run is not claimed yet, keeps a second from starting", async () => {
    await single({ role_hosts: { curator: HOST } });
    moveOn(project);
    const lock = path.join(project, ".tmb", "index.lock");
    writeFileSync(lock, `${process.pid}\n${JSON.stringify({ pid: process.pid, startedAt: null })}`);
    const reason = "another `tmb index` is running in this project; run this again once it ended";
    const { status, stdout } = index(["--json"]);
    expect(status).toBe(1);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "busy", ...UNTOUCHED, reason })]);
    expect(index([])).toMatchObject({ status: 1, stderr: `tmb index: ${reason}\n` });

    const run = openRun();
    expect(linesOf(index(["--json"]).stdout).at(-1)).toMatchObject({ state: "busy", runId: run });
    expect(existsSync(told)).toBe(false);
  });
});

describe("who may start it", () => {
  test.each(["worker", "reviewer", "curator"])("a %s's session is refused before anything is built", async (role) => {
    await single({ role_hosts: { curator: HOST } });
    const before = graphNow().commit;
    moveOn(project);
    record.store.openSession({ host: HOST, hostSessionId: "inside", role });
    const env = { ...bare, CLAUDE_CODE_SESSION_ID: "inside" };
    const { status, stdout, stderr } = index(["--json"], env);
    expect(status).toBe(1);
    expect(linesOf(stdout)).toEqual([outcome({ state: "failed", reason: expect.stringContaining(`this command runs in a ${role}'s session`) as unknown as string })]);
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(graphNow().commit).toBe(before);
    expect(curatorRuns()).toEqual([]);
  });
});

describe("the repo", () => {
  test("a project of one repo takes no name, and more than one word is a usage error", async () => {
    await single();
    expect(index(["api"])).toMatchObject({ status: 1, stdout: "", stderr: 'tmb index: this project is one repo, so it takes no repo name, got "api"\n' });
    expect(index(["api", "web"]).status).toBe(2);
  });

  test.skipIf(!POSIX)("a workspace needs one, and only that repo is built and renewed", async () => {
    const [api, web] = [path.join(project, "api"), path.join(project, "web")];
    for (const dir of [api, web]) newRepo(dir);
    const policy = { base_branch: "main", checks: [] };
    record = openRecord({ repos: { api: policy, web: policy }, host_roles: { [HOST]: "planner" }, role_hosts: { curator: HOST } }, project);
    for (const name of ["api", "web"]) await knowledgeable(path.join(project, name), name);
    const before = graphNow("web");
    const head = moveOn(api);
    moveOn(web);

    expect(index([])).toMatchObject({ status: 1, stderr: expect.stringContaining("name one of its repos: api, web") });
    expect(index(["nope"])).toMatchObject({ status: 1, stderr: expect.stringContaining('no repo "nope" in this workspace; its repos are api, web') });
    const inApi = RENEWS!.map(([name, input]): [string, Record<string, unknown>] => [name, { ...input, repo: "api" }]);
    const { status, stdout } = index(["api", "--json"], withHost({ tools: inApi }));
    expect(status).toBe(0);
    expect(linesOf(stdout).at(-1)).toMatchObject({ state: "done", renewed: 1, removed: 1, left: 2 });
    expect(prompt()).toContain("\nRepo: api\n");
    expect(graphNow("api").commit).toBe(head);
    expect(graphNow("web")).toEqual(before);
  });
});
