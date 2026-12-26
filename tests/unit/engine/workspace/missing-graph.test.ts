// A repo with no code graph (2_ONBOARD.md, "Until the first graph is there"): a lookup builds none and
// says at once whether one is being built, and the planner's session start tells of it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BASE_LAYER, graphDbPath, layerRow, listAreas, openGraphDb } from "../../../../src/engine/graph/index.ts";
import { handleEvent, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { runTool } from "../../../../src/engine/tools/handlers/index.ts";
import { graphFault, openView } from "../../../../src/engine/workspace/fresh.ts";
import { claim, failureOf, firstBuildFailureOf, handClaim, isBuilding, recordFailure, recordFirstBuild, waitForClaim } from "../../../../src/engine/workspace/graph-tools-state.ts";
import { resolveRepo } from "../../../../src/engine/workspace/repos.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { asyncRefusal } from "../../../lib/refusal.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
/** No process has this id. */
const GONE = 999_999_999;
const PROJECT = [{ name: null }];

let project: string;
let folder: string;
let store: Store;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-missing-graph-")));
  folder = path.join(project, ".tmb");
  gitRepo(project, { ".gitignore": RECORD_IGNORE, "main.ts": "export function hello() {}\n" });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const find = () => runTool("code_graph_find", store, PLANNER, { query: "hello" }, { projectDir: project });
const sessionStart = () => handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;

describe("with nothing building it", () => {
  test("a lookup is refused with the command that starts the build, and builds nothing", async () => {
    const refused = await asyncRefusal(find);
    expect(refused.code).toBe("refused");
    expect(refused.message).toMatch(/^This project has no code graph, and nothing is building it\. The planner asks the user whether to build it now: `tmb\S* init`, run again in .*, starts the build in the background\. Read the files directly meanwhile\.$/);
    expect(existsSync(graphDbPath(project))).toBe(false);
  });

  test("the session start has the planner tell the user and ask whether to build it", () => {
    const context = sessionStart();
    expect(context).toContain("it has no code graph, and nothing is building it, so its lookups are refused. Ask the user in that answer whether to build it now: ");
    expect(context).toMatch(/`tmb\S* init`, run again in /);
  });

  test("the session start says nothing of it once the graph is there", async () => {
    await buildFirstGraph(project, store);
    expect(sessionStart()).not.toContain("no code graph");
  });

  test("the reason the last build failed is told, and stops no build and no lookup of a graph that is there", async () => {
    recordFirstBuild(project, null, "the disk is full.");
    for (const said of [(await asyncRefusal(find)).message, sessionStart()]) expect(said).toMatch(/Its last build failed on \d{4}-\d\d-\d\d \d\d:\d\d UTC: the disk is full\. /);
    await buildFirstGraph(project, store);
    expect(await find()).toHaveProperty("hits");
  });

  test("a claim whose process is gone counts as no build", async () => {
    handClaim(folder, GONE, PROJECT);
    expect((await asyncRefusal(find)).message).toContain("nothing is building it");
  });
});

describe("while its first build runs or waits in the queue", () => {
  test.each(["queued", "building"])("%s: a lookup and the session start say so, and ask nothing", async (state) => {
    const held = claim(folder, Date.now)!;
    if (state === "queued") held.queued(PROJECT);
    else held.building({ name: null });
    const message = (await asyncRefusal(find)).message;
    expect(message).toBe("The code graph of this project is being built for the first time, which can take minutes. Read the files directly meanwhile, and look it up again later.");
    expect(sessionStart()).toContain("its code graph is being built for the first time in the background");
    expect(sessionStart()).not.toContain("nothing is building it");
    expect(existsSync(graphDbPath(project))).toBe(false);
    held.release();
    expect((await asyncRefusal(find)).message).toContain("nothing is building it");
  });
});

test("work goes on without a graph, a failed first build or not, and stops for a damaged graph file", async () => {
  const repo = resolveRepo(store, project, undefined);
  expect(await graphFault(project, store, repo)).toBeNull();
  recordFirstBuild(project, null, "the disk is full");
  expect(await graphFault(project, store, repo)).toBeNull();
  expect((await asyncRefusal(find)).message).toContain("the disk is full");
  expect(existsSync(graphDbPath(project))).toBe(false);
  mkdirSync(path.dirname(graphDbPath(project)), { recursive: true });
  writeFileSync(graphDbPath(project), "not a database at all ".repeat(200));
  expect((await graphFault(project, store, repo))?.message).toContain("is damaged");
});

test("a graph of an older schema is there: the lookup upgrades it and keeps what is written in it", async () => {
  await buildFirstGraph(project, store);
  await runTool("code_graph_area_set", store, PLANNER, { name: "all", purpose: "Everything.", include: ["main.ts"] }, { projectDir: project });
  const db = openGraphDb(project);
  const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
  db.exec(`PRAGMA user_version = ${version - 1}`);
  db.close();
  const view = await openView(project, store);
  expect(listAreas(view.db).map((area) => area.name)).toContain("all");
  expect(layerRow(view.db, BASE_LAYER)).not.toBeNull();
  view.db.close();
});

describe("the claim handed to the process just started", () => {
  const claimFile = () => path.join(folder, "graph-tools.claim");

  test("names its repos from the start; the process takes it with its queue, and lets it go", () => {
    handClaim(folder, process.pid, [{ name: "a" }, { name: "b" }]);
    expect(["a", "b", "c"].map((repo) => isBuilding(project, repo))).toEqual([true, true, false]);
    const taken = claim(folder, Date.now)!;
    expect(isBuilding(project, "b")).toBe(true);
    taken.building({ name: "a" });
    taken.building(null);
    expect(["a", "b"].map((repo) => isBuilding(project, repo))).toEqual([false, true]);
    taken.release();
    expect(existsSync(claimFile())).toBe(false);
  });

  test("leaves a running process's claim, which the started one waits for", async () => {
    mkdirSync(folder, { recursive: true });
    const other = JSON.stringify({ pid: process.pid, at: new Date().toISOString() });
    writeFileSync(claimFile(), other);
    handClaim(folder, GONE, PROJECT);
    expect(readFileSync(claimFile(), "utf8")).toBe(other);
    const waiting = waitForClaim(folder, () => []);
    await Bun.sleep(300);
    rmSync(claimFile());
    const { claimed, waited } = await waiting;
    expect(waited).toBe(true);
    claimed.release();
  });
});

describe("a process that waits for another's claim", () => {
  /** The claim of a running process that builds nothing named, and a child that runs until it is killed. */
  let other: ReturnType<typeof Bun.spawn>;
  const claimFile = () => path.join(folder, "graph-tools.claim");
  const waitingFiles = () => readdirSync(folder).filter((name) => name.startsWith("graph-tools.waiting"));
  beforeEach(() => {
    other = Bun.spawn(["sleep", "60"]);
    writeFileSync(claimFile(), JSON.stringify({ pid: process.ppid, at: new Date().toISOString() }));
  });
  afterEach(() => other.kill());

  test("handed to it, its repos count as being built until it dies", async () => {
    handClaim(folder, other.pid, [{ name: "a" }]);
    expect(["a", "b"].map((repo) => isBuilding(project, repo))).toEqual([true, false]);
    other.kill();
    await other.exited;
    expect(isBuilding(project, "a")).toBe(false);
  });

  test("by its own word, its repos count while it waits and once it has the claim, and nothing is left after", async () => {
    handClaim(folder, other.pid, [{ name: "gone" }]);
    other.kill();
    await other.exited;
    const waiting = waitForClaim(folder, () => [{ name: "a" }]);
    expect(isBuilding(project, "a")).toBe(true);
    rmSync(claimFile());
    const { claimed } = await waiting;
    expect(isBuilding(project, "a")).toBe(true);
    expect(waitingFiles()).toEqual([]);
    claimed.building({ name: "a" });
    claimed.building(null);
    expect(isBuilding(project, "a")).toBe(false);
    // init, slower than this process, enters it as waiting although it holds the claim.
    handClaim(folder, process.pid, [{ name: "a" }]);
    expect(isBuilding(project, "a")).toBe(false);
    claimed.release();
    expect(waitingFiles()).toEqual([]);
  });

  test("an entry written before the process of its id started counts for nothing", () => {
    writeFileSync(path.join(folder, `graph-tools.waiting.${process.pid}`), JSON.stringify({ pid: process.pid, at: new Date(performance.timeOrigin - 60_000).toISOString(), queued: ["a"] }));
    expect(isBuilding(project, "a")).toBe(false);
  });
});

test("a kept first-build failure is no language tool's, and a good build takes no tool's away", () => {
  recordFirstBuild(project, "a", "the disk is full");
  expect(failureOf(project, "a")).toBeNull();
  expect(firstBuildFailureOf(project, "a")).toMatchObject({ reason: "the disk is full" });
  recordFirstBuild(project, "a", null);
  expect(firstBuildFailureOf(project, "a")).toBeNull();

  recordFailure(folder, "a", { cause: "tools", reason: "offline", at: new Date().toISOString() });
  recordFirstBuild(project, "a", null);
  expect(failureOf(project, "a")).toMatchObject({ reason: "offline" });
});
