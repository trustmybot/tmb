// The builds that install a language's missing tool (code-graph's `installTools`): `indexProject` passes
// `installTools: true` to buildLayer when asked, and the bring-forward of a read never does. No test downloads
// anything: buildLayer is spied and calls through with installs turned off in the machine's tools.json.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexProject, openProjectStore } from "../../../../src/engine/index.ts";
import { IndexCommand } from "../../../../src/cli/commands/index-code.ts";
import { openView } from "../../../../src/engine/workspace/fresh.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";

type BuildOptions = NonNullable<Parameters<typeof graph.buildLayer>[4]>;
import { git } from "../../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let state: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-install-tools-")));
  state = path.join(scratch, "state");
  mkdirSync(state);
  // Installs off: a build that asks to install downloads nothing.
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  setEnv("TMB_STATE_DIR", state);
  project = path.join(scratch, "project");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, "main.ts": "export function hello() {}\n" });
});

afterEach(() => {
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

/** The options each buildLayer call of `run` was given. */
async function buildOptions(run: (store: Store) => Promise<unknown>): Promise<(BuildOptions | undefined)[]> {
  const spy = spyOn(graph, "buildLayer");
  try {
    const opened = open();
    if (!opened.ok) throw opened.error;
    try {
      await run(opened.store);
    } finally {
      opened.store.close();
    }
    return spy.mock.calls.map((call) => call[4]);
  } finally {
    spy.mockRestore();
  }
}
const open = () => openProjectStore(project, { create: true });

describe("installTools on the build", () => {
  test("indexProject with installTools passes installTools: true to buildLayer", async () => {
    const options = await buildOptions((store) => indexProject(project, store, { rebuild: false, installTools: true }));
    expect(options).toHaveLength(1);
    expect(options[0]?.installTools).toBe(true);
  });

  test("indexProject without installTools leaves it out", async () => {
    const options = await buildOptions((store) => indexProject(project, store, { rebuild: false }));
    expect(options[0]?.installTools).toBeUndefined();
  });

  test("`tmb index` passes installTools: true", async () => {
    const options = await buildOptions(async () => {
      const code = await new IndexCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }).run([]);
      expect(code).toBe(0);
    });
    expect(options).toHaveLength(1);
    expect(options[0]?.installTools).toBe(true);
  });

  test("the stale-layer bring-forward of a read does not pass it", async () => {
    const options = await buildOptions(async (store) => {
      const view = await openView(project, store);
      view.db.close();
    });
    expect(options.length).toBeGreaterThan(0);
    for (const given of options) expect(given?.installTools).toBeUndefined();
  });
});
