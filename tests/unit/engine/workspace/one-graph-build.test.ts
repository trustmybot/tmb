// One build of a graph file at a time (src/engine/workspace/one-graph-build.ts): whoever needs the same graph waits for
// the build going on, in this process or another, and then reads it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as graph from "../../../../src/engine/graph/index.ts";
import * as platform from "../../../../src/engine/platform/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { GraphUnusable } from "../../../../src/engine/workspace/graph-unusable.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const MINUTE = 60_000;
/** No process has this id. */
const GONE = 999_999_999;

let scratch: string;
let project: string;
let store: Store;
let indexed: string;
let undo: (() => void)[];

beforeEach(async () => {
  undo = [];
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-one-build-")));
  const state = path.join(scratch, "state");
  mkdirSync(state);
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  setEnv("TMB_STATE_DIR", state);
  project = path.join(scratch, "project");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, "main.ts": "export function hello() {}\n" });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  await indexProject(project, store, { rebuild: false });
  indexed = head();
});

afterEach(() => {
  for (const restore of undo) restore();
  store.close();
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

const head = () => git(project, "rev-parse", "HEAD").trim();
const moveBaseBranch = () => commitFiles(project, { "other.ts": "export function other() {}\n" });
const lock = () => `${graph.graphDbPath(project)}.build.lock`;
/** Leaves the lock of a build that `pid` began `ago` ms ago. */
const lockBy = (pid: number, ago = 0) => writeFileSync(lock(), `${pid}\n${JSON.stringify({ id: "theirs", at: Date.now() - ago })}`);

async function read() {
  const view = await openView(project, store);
  try {
    const found = view.db.query("SELECT name FROM symbols WHERE layer = 'base' AND kind = 'function' ORDER BY name").all() as { name: string }[];
    return { commit: view.freshness.commit, from: view.freshness.broughtForwardFrom, functions: found.map(({ name }) => name) };
  } finally {
    view.db.close();
  }
}
const readAtOnce = () => Array.from({ length: 10 }, read);

/** Counts the builds from here on, each slowed so that calls made at once overlap, and failed while `fails` says so. */
function slowBuilds(fails: () => boolean = () => false) {
  const build = graph.buildLayer;
  const spy = spyOn(graph, "buildLayer").mockImplementation(async (...given) => {
    await Bun.sleep(300);
    if (fails()) throw new Error("the checker stopped");
    return build(...given);
  });
  undo.push(() => spy.mockRestore());
  return () => spy.mock.calls.length;
}

/** Holds each build from here on until its turn in `letGo` is called; `reached(n)` waits until the nth has begun. */
function heldBuilds() {
  const build = graph.buildLayer;
  const letGo: (() => void)[] = [];
  const spy = spyOn(graph, "buildLayer").mockImplementation(async (...given) => {
    await new Promise<void>((resolve) => letGo.push(resolve));
    return build(...given);
  });
  undo.push(() => spy.mockRestore());
  const reached = async (n: number) => {
    while (letGo.length < n) await Bun.sleep(10);
  };
  return { letGo, reached };
}

function moveClock(ms: number) {
  const now = Date.now;
  const spy = spyOn(Date, "now").mockImplementation(() => now() + ms);
  undo.push(() => spy.mockRestore());
}

describe("lookups at once in one process", () => {
  test("of an outdated graph run one build, and all answer from the newest commit", async () => {
    moveBaseBranch();
    const builds = slowBuilds();
    const answers = await Promise.all(readAtOnce());
    expect(builds()).toBe(1);
    expect(answers).toEqual(Array(10).fill({ commit: head(), from: indexed, functions: ["hello", "other"] }));
    expect(existsSync(lock())).toBe(false);
  });

  test("all get the error of a build that fails, and the next lookup builds again", async () => {
    moveBaseBranch();
    let failing = true;
    const builds = slowBuilds(() => failing);
    const outcomes = await Promise.allSettled(readAtOnce());
    expect(builds()).toBe(1);
    for (const outcome of outcomes) expect(String((outcome as PromiseRejectedResult).reason)).toContain("the build failed (the checker stopped)");
    expect(existsSync(lock())).toBe(false);

    failing = false;
    expect((await read()).commit).toBe(head());
    expect(builds()).toBe(2);
  });

  test("are refused once the build they share passes the wait limit, and the build goes on", async () => {
    moveBaseBranch();
    const { letGo, reached } = heldBuilds();
    const first = read();
    await reached(1);
    moveClock(15 * MINUTE - 500);
    const refused = await read().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GraphUnusable);
    expect((refused as GraphUnusable).message).toContain("a build of it has been going on for 15 minutes");
    expect((refused as GraphUnusable).message).not.toContain("another process");

    letGo[0]!();
    expect((await first).commit).toBe(head());
    expect(letGo).toHaveLength(1);
  });

  test("do not join a build over 30 minutes old, whose end leaves the new one to join", async () => {
    moveBaseBranch();
    const { letGo, reached } = heldBuilds();
    const old = read();
    await reached(1);
    moveClock(31 * MINUTE);
    const second = read();
    await reached(2);

    letGo[0]!();
    expect((await old).commit).toBe(head());
    expect(existsSync(lock())).toBe(true);
    // Behind again, so that the next lookup needs a build.
    const db = graph.openGraphDb(project);
    db.run("UPDATE layers SET commit_sha = ? WHERE layer = 'base'", [indexed]);
    db.close();
    const third = read();
    await Bun.sleep(300);
    letGo[1]!();
    expect((await Promise.all([second, third])).map(({ commit, from }) => ({ commit, from }))).toEqual(Array(2).fill({ commit: head(), from: indexed }));
    expect(letGo).toHaveLength(2);
    expect(existsSync(lock())).toBe(false);
  });
});

test("lookups at once in two processes run one build between them", async () => {
  moveBaseBranch();
  const start = path.join(scratch, "start");
  const log = path.join(scratch, "builds.log");
  const readers = [1, 2].map(() => Bun.spawn([process.execPath, path.join(import.meta.dir, "graph-reader.ts"), project, start, log], { stdout: "pipe", stderr: "inherit" }));
  try {
    const outputs = readers.map((reader) => reader.stdout.getReader());
    const next = async (output: (typeof outputs)[number]) => new TextDecoder().decode((await output.read()).value);
    for (const output of outputs) expect(await next(output)).toBe("ready\n");
    writeFileSync(start, "");
    const answers = (await Promise.all(outputs.map(next))).map((said) => JSON.parse(said) as { commit: string; from: string | null; symbols: number });
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    for (const answer of answers) expect(answer).toMatchObject({ commit: head(), symbols: 1 });
    expect(answers.map(({ from }) => from).sort()).toEqual([indexed, null]);
  } finally {
    for (const reader of readers) reader.kill();
    await Promise.all(readers.map((reader) => reader.exited));
  }
});

describe("the lock of another build", () => {
  test.each([
    { of: "an ended process", leave: () => lockBy(GONE) },
    { of: "an ended process whose id this one has now", leave: () => lockBy(process.pid, Date.now() - performance.timeOrigin + MINUTE) },
  ])("left by $of is taken over", async ({ leave }) => {
    moveBaseBranch();
    leave();
    expect((await read()).commit).toBe(head());
    expect(existsSync(lock())).toBe(false);
  });

  test("is taken over once its build began over 30 minutes ago, though its process lives", async () => {
    moveBaseBranch();
    const started = spyOn(platform, "processStartedAt").mockReturnValue(null);
    undo.push(() => started.mockRestore());
    lockBy(process.pid, 30 * MINUTE + 1_000);
    expect((await read()).commit).toBe(head());
    expect(existsSync(lock())).toBe(false);
  });

  test("ends the wait at its limit with a refusal, and stays", async () => {
    moveBaseBranch();
    const started = spyOn(platform, "processStartedAt").mockReturnValue(null);
    undo.push(() => started.mockRestore());
    lockBy(process.pid, 15 * MINUTE - 500);
    const builds = slowBuilds();
    const refused = await read().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(GraphUnusable);
    expect((refused as GraphUnusable).message).toContain("a build of it has been going on for 15 minutes");
    expect((refused as GraphUnusable).message).toContain("try again later");
    expect(builds()).toBe(0);
    expect(existsSync(lock())).toBe(true);
  });

  test("does not hold up a lookup of a current graph", async () => {
    lockBy(process.pid);
    const builds = slowBuilds();
    expect(await read()).toEqual({ commit: head(), from: null, functions: ["hello"] });
    expect(builds()).toBe(0);
    expect(existsSync(lock())).toBe(true);
  });

  test("holds up an index, its deletion of the cached parses included, which then builds", async () => {
    const parses = () => {
      const db = graph.openGraphDb(project);
      try {
        return (db.query("SELECT count(*) AS n FROM parsed").get() as { n: number }).n;
      } finally {
        db.close();
      }
    };
    const cached = parses();
    expect(cached).toBeGreaterThan(0);
    lockBy(process.pid);
    const builds = slowBuilds();
    const indexing = indexProject(project, store, { rebuild: true });
    await Bun.sleep(500);
    expect(builds()).toBe(0);
    expect(parses()).toBe(cached);
    rmSync(lock());
    await indexing;
    expect(builds()).toBe(1);
    expect(existsSync(lock())).toBe(false);
  });

  test("holds up an index, which then builds the commit the base branch moved to meanwhile", async () => {
    lockBy(process.pid);
    const indexing = indexProject(project, store, { rebuild: false });
    await Bun.sleep(300);
    moveBaseBranch();
    rmSync(lock());
    await indexing;
    const builds = slowBuilds();
    expect(await read()).toEqual({ commit: head(), from: null, functions: ["hello", "other"] });
    expect(builds()).toBe(0);
  });
});
