// Two tmb builds share one graph file: a layer a newer reader wrote is never rebuilt by this build,
// unless its own code-graph was chosen by name or took the place of a newer one, and an older reader's layer is rebuilt once.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as copy from "../../../../src/engine/graph/copy.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { baseLayerState, indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { resolveRepo } from "../../../../src/engine/workspace/repos.ts";
import { bringCheckedCodeGraph } from "../../../lib/bring-code-graph.ts";
import { chooseCodeGraph, CodeGraphReleases } from "../../../lib/code-graph-release.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const NEWER = graph.EXTRACTOR_VERSION + 1;
const NOTE = "or code-graph wrote this graph; this session moves to it at its next tool call or after a restart.";

let scratch: string;
let project: string;
let store: Store;

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-newer-reader-")));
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
});

afterEach(() => {
  store.close();
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

function withGraph<T>(use: (db: ReturnType<typeof graph.openGraphDb>) => T): T {
  const db = graph.openGraphDb(project);
  try {
    return use(db);
  } finally {
    db.close();
  }
}
const setExtractor = (extractor: number) => withGraph((db) => db.query("UPDATE layers SET extractor = ?").run(extractor));
const layer = () => withGraph((db) => graph.layerRow(db, graph.BASE_LAYER)!);
const head = () => git(project, "rev-parse", "HEAD").trim();

async function read() {
  const view = await openView(project, store);
  view.db.close();
  return view.freshness;
}

async function builds(run: () => Promise<unknown>): Promise<number> {
  const spy = spyOn(graph, "buildLayer");
  try {
    await run();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

/** The base layer and its stored parses as a newer reader leaves them, each symbol under a name only it gives. */
function leaveNewerLayer(): void {
  withGraph((db) => {
    db.run("UPDATE layers SET extractor = ?", [NEWER]);
    db.run("UPDATE OR REPLACE parsed SET extractor = ?, extraction = replace(extraction, 'hello', 'misread')", [NEWER]);
    db.run("UPDATE symbols SET name = 'misread', qualified_name = 'misread' WHERE name = 'hello'");
  });
}
const functions = () => withGraph((db) => (db.query("SELECT name FROM symbols WHERE layer = 'base' AND kind = 'function' ORDER BY name").all() as { name: string }[]).map(({ name }) => name));

describe("a layer a newer reader wrote", () => {
  test("is answered from unchanged after the base branch moved, and the freshness says so and names its commit", async () => {
    setExtractor(NEWER);
    const held = layer();
    commitFiles(project, { "other.ts": "export function other() {}\n" });

    let freshness!: Awaited<ReturnType<typeof read>>;
    expect(await builds(async () => (freshness = await read()))).toBe(0);
    expect(freshness.newerReader).toEndWith(NOTE);
    expect(freshness.commit).toBe(held.commit_sha);
    expect(freshness.commit).not.toBe(head());
    expect(freshness.broughtForwardFrom).toBeNull();
    expect(freshness.readerChanged).toBe(false);
    expect(layer()).toEqual(held);
  });

  test("is left by an index, with rebuild too", async () => {
    setExtractor(NEWER);
    const held = layer();
    commitFiles(project, { "other.ts": "export function other() {}\n" });
    const cached = () => withGraph((db) => db.query("SELECT count(*) AS n FROM parsed").get() as { n: number }).n;
    const parsed = cached();

    expect(
      await builds(async () => {
        await expect(indexProject(project, store, { rebuild: true })).rejects.toThrow(NOTE);
      }),
    ).toBe(0);
    expect(layer()).toEqual(held);
    expect(cached()).toBe(parsed);
  });

  test("is not due for a rebuild on the dashboard", () => {
    setExtractor(NEWER);
    commitFiles(project, { "other.ts": "export function other() {}\n" });
    expect(baseLayerState(project, store, resolveRepo(store, project, undefined), head())?.current).toBe(true);
  });
});

describe("a layer a newer reader wrote, once an older code-graph was chosen by name", () => {
  const OLDER = "0.1.0-dev.30.gh101";
  let undo = () => {};
  afterEach(() => {
    undo();
    undo = () => {};
  });

  test("is rebuilt whole by the next read, at the base branch's newest commit, with nothing the newer reader parsed", async () => {
    leaveNewerLayer();
    expect(functions()).toEqual(["misread"]);
    commitFiles(project, { "other.ts": "export function other() {}\n" });
    undo = chooseCodeGraph(OLDER);
    expect(baseLayerState(project, store, resolveRepo(store, project, undefined), head())?.current).toBe(false);

    let freshness!: Awaited<ReturnType<typeof read>>;
    expect(
      await builds(async () => {
        freshness = await read();
        await read();
      }),
    ).toBe(1);
    expect(freshness).toMatchObject({ newerReader: null, commit: head(), readerChanged: true });
    expect(layer()).toMatchObject({ extractor: graph.EXTRACTOR_VERSION, commit_sha: head() });
    expect(functions()).toEqual(["hello", "other"]);
  });

  test("is rebuilt at the commit it holds already, by a read or an index", async () => {
    undo = chooseCodeGraph(OLDER);
    for (const run of [read, () => indexProject(project, store, { rebuild: false })]) {
      leaveNewerLayer();
      await run();
      expect(layer().extractor).toBe(graph.EXTRACTOR_VERSION);
      expect(functions()).toEqual(["hello"]);
    }
  });

  test("is left by a process that runs another version than the one chosen", async () => {
    setExtractor(NEWER);
    undo = chooseCodeGraph(OLDER, "0.1.0-dev.31.gh102");
    expect(await builds(async () => expect((await read()).newerReader).toEndWith(NOTE))).toBe(0);
    expect(layer().extractor).toBe(NEWER);
  });
});

describe.each([
  { cause: "refused that code-graph", refuses: ["0.2.0"], program: "tmb-dev" },
  { cause: "found that code-graph outside its range", refuses: [], program: "tmb" },
])("a layer a newer reader wrote, once tmb $cause and put an older one in use", ({ refuses, program }) => {
  let releases: CodeGraphReleases;
  let undo = () => {};
  beforeEach(async () => {
    releases = new CodeGraphReleases("0.1.1", "0.2.0");
    const stateDir = path.join(scratch, "state");
    await bringCheckedCodeGraph(releases, stateDir, "1.0.0", []);
    expect(graph.codeGraphInUse()?.version).toBe("0.2.0");
    leaveNewerLayer();
    commitFiles(project, { "other.ts": "export function other() {}\n" });
    await bringCheckedCodeGraph(releases, stateDir, "2.0.0", refuses, program);
    expect(graph.codeGraphInUse()?.version).toBe("0.1.1");
  });
  afterEach(() => {
    undo();
    undo = () => {};
    releases.stop();
  });
  /** Has this process run code-graph `version`, as a compiled tmb runs a downloaded one. */
  function load(version: string): void {
    const running = spyOn(copy, "loadedCodeGraph").mockReturnValue(version);
    undo = () => running.mockRestore();
  }

  test("is rebuilt by the next read with the older one, at the base branch's newest commit, and no choice is claimed", async () => {
    load("0.1.1");
    expect(await read()).toMatchObject({ newerReader: null, commit: head(), readerChanged: true });
    expect(layer()).toMatchObject({ extractor: graph.EXTRACTOR_VERSION, commit_sha: head() });
    expect(functions()).toEqual(["hello", "other"]);
    expect(graph.runsChosenCodeGraph()).toBe(false);
  });

  test("is left by a process that runs another version than the one in use", async () => {
    load("0.1.0");
    const held = layer();
    expect((await read()).newerReader).toEndWith(NOTE);
    expect(layer()).toEqual(held);
  });
});

describe("an older reader's layer", () => {
  test("is rebuilt once, however many reads follow", async () => {
    setExtractor(graph.EXTRACTOR_VERSION - 1);
    let first!: Awaited<ReturnType<typeof read>>;
    expect(
      await builds(async () => {
        first = await read();
        await read();
      }),
    ).toBe(1);
    expect(first.readerChanged).toBe(true);
    expect(first.newerReader).toBeNull();
    expect(layer().extractor).toBe(graph.EXTRACTOR_VERSION);
  });
});

test("a graph file of a newer schema is refused by the open, not upgraded", async () => {
  withGraph((db) => db.run(`PRAGMA user_version = ${graph.GRAPH_SCHEMA_VERSION + 1}`));
  await expect(openView(project, store)).rejects.toThrow("was written by a code-graph newer than");
  await expect(indexProject(project, store, { rebuild: true })).rejects.toThrow("was written by a code-graph newer than");
});
