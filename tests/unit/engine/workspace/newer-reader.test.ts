// Two tmb builds share one graph file: a layer a newer reader wrote is never rebuilt by this build,
// and an older reader's layer is rebuilt once.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IndexCommand } from "../../../../src/cli/commands/index-code.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import { openProjectStore } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { baseLayerState, indexProject, openView } from "../../../../src/engine/workspace/fresh.ts";
import { resolveRepo } from "../../../../src/engine/workspace/repos.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";

setDefaultTimeout(30_000);

const NEWER = graph.EXTRACTOR_VERSION + 1;
const NOTE = "wrote this graph; this session moves to that build at its next tool call or after a restart.";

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
  const opened = openProjectStore(project, { create: true });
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

  test("tmb index says it in one line and exits 0", async () => {
    setExtractor(NEWER);
    const out: string[] = [];
    const err: string[] = [];
    const context = { cwd: () => project, output: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
    const code = await new IndexCommand(context as unknown as ConstructorParameters<typeof IndexCommand>[0]).run([]);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toStartWith(`Left the code graph of main at ${head().slice(0, 12)} as it is. A newer `);
  });

  test("is not due for a rebuild on the dashboard", () => {
    setExtractor(NEWER);
    commitFiles(project, { "other.ts": "export function other() {}\n" });
    expect(baseLayerState(project, store, resolveRepo(store, project, undefined), head())?.current).toBe(true);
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
  await expect(openView(project, store)).rejects.toThrow("was made by a newer");
  await expect(indexProject(project, store, { rebuild: true })).rejects.toThrow("was made by a newer");
});
