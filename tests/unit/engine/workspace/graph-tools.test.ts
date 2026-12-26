// A project's missing language tools are installed, and its base layer rebuilt with them, with no command
// run. No test downloads anything: the build is a stand-in, or puts the repo's own TypeScript in the
// tools folder itself, as an install would, before the real build.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bringGraphTools, type GraphToolsOptions, indexProject, writeSetting } from "../../../../src/engine/index.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { projectGapLines } from "../../../../src/engine/workspace/index.ts";
import { openView } from "../../../../src/engine/workspace/fresh.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { machineWithoutTools } from "../../../lib/no-tools.ts";
import { RECORD_IGNORE, gitRepo } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const TYPESCRIPT = path.resolve(import.meta.dir, "../../../../node_modules/typescript5");
const HOUR = 60 * 60 * 1000;

let scratch: string;
let project: string;
let state: string;
let bin: string;
let store: Store;
let lines: string[];

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-tools-")));
  ({ bin, state } = machineWithoutTools(scratch));
  // The TypeScript compiler's process runs on Node or Bun.
  symlinkSync(process.execPath, path.join(bin, "bun"));
  setEnv("TMB_NO_UPDATE", "0");
  lines = [];
});

afterEach(() => {
  store.close();
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

const MAIN = { "main.ts": "export function hello() {}\nexport const x = () => hello();\n" };

/** A repo holding the files, with no graph yet, on a machine with no tool; installs are off. */
function committed(files: Record<string, string> = MAIN): void {
  project = path.join(scratch, "project");
  mkdirSync(project);
  gitRepo(project, { ".gitignore": RECORD_IGNORE, ...files });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, { kind: "human" }, "base_branch", "main");
}

const lookUp = async () => (await openView(project, store)).db.close();
const installsOn = () => writeFileSync(path.join(state, "tools.json"), "{}");

/** As committed, indexed; installs are then on. */
async function indexed(files: Record<string, string> = MAIN): Promise<void> {
  committed(files);
  await buildFirstGraph(project, store);
  writeFileSync(path.join(state, "tools.json"), "{}");
}

const installTypeScript = () => cpSync(TYPESCRIPT, path.join(state, "tools", "typescript"), { recursive: true });

/** A build stand-in: counts its calls, and runs `run` in place of the build. */
function build(run: (...args: Parameters<typeof indexProject>) => Promise<unknown> = async () => {}) {
  const calls: Parameters<typeof indexProject>[2][] = [];
  const index = (async (...args: Parameters<typeof indexProject>) => {
    calls.push(args[2]);
    await run(...args);
    return {} as never;
  }) as typeof indexProject;
  return { calls, index };
}

const installing = () =>
  build(async (dir, record, options) => {
    installTypeScript();
    await indexProject(dir, record, options);
  });

const bring = (options: Partial<GraphToolsOptions>) => bringGraphTools(project, { version: "1.0.0", startDelayMs: 0, log: (line) => lines.push(line), ...options });

function baseNote(): string | null {
  const db = graph.openGraphDb(project);
  try {
    return graph.layerRow(db, graph.BASE_LAYER)!.strategy_note;
  } finally {
    db.close();
  }
}

function setBaseNote(note: string): void {
  const db = graph.openGraphDb(project);
  try {
    db.run("UPDATE layers SET strategy_note = ?, actionable_note = ? WHERE layer = 'base'", [JSON.stringify([note]), JSON.stringify([note])]);
  } finally {
    db.close();
  }
}

const recordFile = () => path.join(project, ".tmb", "graph-tools.json");
const claimFile = () => path.join(project, ".tmb", "graph-tools.claim");
const record = () => JSON.parse(readFileSync(recordFile(), "utf8")) as Record<string, { cause: string; reason: string; at: string }>;

describe("a project whose language tool is missing", () => {
  test("installs it and rebuilds the base layer, asking the build to install", async () => {
    await indexed();
    expect(baseNote()).toContain("the TypeScript compiler is missing");
    const stub = installing();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]).toMatchObject({ rebuild: false, installTools: true, places: { stateDir: state } });
    expect(baseNote()).toBeNull();
    expect(existsSync(recordFile())).toBe(false);
    expect(existsSync(claimFile())).toBe(false);
    expect(lines).toEqual(["rebuilding the code graph with its language tools"]);
    // Nothing is left to do, so the next server builds nothing.
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(1);
  });

  test("a language tmb installs no toolchain for gives no build", async () => {
    await indexed({ "go.mod": "module x\n\ngo 1.22\n", "main.go": "package main\n\nfunc main() {}\n" });
    const stub = build();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(0);
  });

  test("a graph left name-based by the setting is left alone", async () => {
    await indexed();
    writeSetting(store, { kind: "human" }, "graph_resolution", "name-based");
    const stub = build();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(0);
  });

  test("a layer a newer reader wrote is nothing to do", async () => {
    await indexed();
    const db = graph.openGraphDb(project);
    db.query("UPDATE layers SET extractor = ?").run(graph.EXTRACTOR_VERSION + 1);
    db.close();
    const stub = build();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(0);
  });

  test("a project with no record is left alone", async () => {
    await indexed();
    const stub = build();
    await bringGraphTools(scratch, { version: "1", startDelayMs: 0, index: stub.index });
    expect(stub.calls).toHaveLength(0);
    expect(existsSync(path.join(scratch, ".tmb"))).toBe(false);
  });
});

describe("a tool that could not run at the build and is found now", () => {
  const NOTE = "go: Go's type checker (go/types) failed (`go list` exit 1), so name-based resolution";

  test("is rebuilt once, then not again for that cause when the note stays", async () => {
    await indexed({ "go.mod": "module x\n\ngo 1.22\n", "main.go": "package main\n\nfunc main() {}\n" });
    writeFileSync(path.join(bin, "go"), "#!/bin/sh\necho go version go1.30.0 darwin/arm64\n", { mode: 0o755 });
    setBaseNote(NOTE);
    const stub = build();
    await bring({ index: stub.index });
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(1);
    expect(record()[""]!.reason).toContain(NOTE);
  });
});

describe("a build that does not get the tools", () => {
  test("is recorded with its reason and tried again only for a new cause or after 24 hours", async () => {
    await indexed();
    let clock = Date.parse("2026-12-21T00:00:00Z");
    const failing = build(async () => {
      throw new Error("no network");
    });
    const run = (version = "1.0.0") => bring({ index: failing.index, version, now: () => clock });
    await run();
    expect(record()[""]).toMatchObject({ reason: "no network", at: "2026-12-21T00:00:00.000Z" });
    clock += 23 * HOUR;
    await run();
    expect(failing.calls).toHaveLength(1);
    await run("1.0.1");
    expect(failing.calls).toHaveLength(2);
    clock += 24 * HOUR;
    await run("1.0.1");
    expect(failing.calls).toHaveLength(3);
    // A success removes the record.
    const stub = installing();
    clock += 24 * HOUR;
    await bring({ index: stub.index, version: "1.0.1", now: () => clock });
    expect(existsSync(recordFile())).toBe(false);
  });

  test("a build that ends with the tool still missing is recorded with why it is missing", async () => {
    await indexed();
    const stub = build();
    await bring({ index: stub.index });
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(1);
    expect(record()[""]!.reason).toContain("the TypeScript compiler: the TypeScript compiler is missing");
    expect(lines.join("\n")).toContain("tried again in 24 hours");
  });

  test("a newer reader that takes the layer during the build is not a failure", async () => {
    await indexed();
    const { LeftToNewerReader } = await import("../../../../src/engine/index.ts");
    const stub = build(async () => {
      throw new LeftToNewerReader(null, "main", "0".repeat(40));
    });
    await bring({ index: stub.index });
    expect(existsSync(recordFile())).toBe(false);
  });

  test("never throws, and says what failed on the log", async () => {
    await indexed();
    mkdirSync(claimFile());
    await bring({ index: build().index });
    expect(lines.join("\n")).toContain("were not looked for");
  });
});

describe("servers that share a project", () => {
  test("two started together build once", async () => {
    await indexed();
    const gate = Promise.withResolvers<void>();
    const stub = build(async () => gate.promise);
    const first = bring({ index: stub.index });
    const second = bring({ index: stub.index, pollMs: 10 });
    await Bun.sleep(100);
    expect(stub.calls).toHaveLength(1);
    gate.resolve();
    await Promise.all([first, second]);
    // The failure the first kept is not tried again by the second.
    expect(stub.calls).toHaveLength(1);
  });

  const writeClaim = (pid: number, at = new Date().toISOString()) => writeFileSync(claimFile(), JSON.stringify({ pid, at }));

  test("a claim of a running process holds the work up until it is free", async () => {
    await indexed();
    writeClaim(process.ppid);
    const stub = installing();
    const done = bring({ index: stub.index, pollMs: 10 });
    await Bun.sleep(100);
    expect(stub.calls).toHaveLength(0);
    expect(existsSync(claimFile())).toBe(true);
    rmSync(claimFile());
    await done;
    expect(stub.calls).toHaveLength(1);
    expect(baseNote()).toBeNull();
  });

  test("a claim held until the session ends is waited for no longer", async () => {
    await indexed();
    writeClaim(process.ppid);
    const ended = new AbortController();
    const stub = build();
    const done = bring({ index: stub.index, pollMs: 10, ended: ended.signal });
    await Bun.sleep(50);
    ended.abort();
    await done;
    expect(stub.calls).toHaveLength(0);
  });

  test("a claim whose process is gone, or a day old, is taken over", async () => {
    await indexed();
    const gone = Bun.spawnSync(["true"]).pid;
    writeClaim(gone);
    const stub = build();
    await bring({ index: stub.index });
    writeClaim(process.ppid, new Date(Date.now() - 25 * HOUR).toISOString());
    await bring({ index: stub.index, version: "2" });
    expect(stub.calls).toHaveLength(2);
    expect(existsSync(claimFile())).toBe(false);
  });
});

describe("nothing is downloaded", () => {
  test("when installs are off on the machine", async () => {
    await indexed();
    writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
    const stub = build();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(0);
  });

  test("when TMB_NO_UPDATE=1 is set", async () => {
    await indexed();
    setEnv("TMB_NO_UPDATE", "1");
    const stub = build();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(0);
  });
});

/** A build stand-in that fails as a download does, leaving the layer as it was. */
const offline = () =>
  build(async () => {
    throw new Error("the build's install failed: https://registry.npmjs.org/typescript.tgz could not be downloaded");
  });

describe("after a failed install", () => {
  test("a later build's words in the layer's note do not try it again", async () => {
    await indexed();
    const stub = offline();
    await bring({ index: stub.index });
    setBaseNote("typescript: the TypeScript compiler cannot run (the TypeScript compiler is missing: other words), so name-based resolution");
    await lookUp();
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(1);
  });

  test("a tool found on the machine since is a new cause", async () => {
    await indexed({ ...MAIN, "go.mod": "module x\n\ngo 1.22\n", "main.go": "package main\n\nfunc main() {}\n" });
    const stub = offline();
    await bring({ index: stub.index });
    writeFileSync(path.join(bin, "go"), "#!/bin/sh\necho go version go1.30.0 darwin/arm64\n", { mode: 0o755 });
    await bring({ index: stub.index });
    await bring({ index: stub.index });
    expect(stub.calls).toHaveLength(2);
  });

  test("the warning says the download failed and when it is tried again", async () => {
    await indexed();
    await bring({ index: offline().index, now: () => Date.parse("2026-12-21T05:39:45Z") });
    expect(record()[""]).toMatchObject({ download: true });
    expect(projectGapLines(project, store)[0]).toContain(
      "tmb's download of it failed on 2026-12-21 05:39 UTC; a session started after 2026-12-22 05:39 UTC tries again. Fix: run `tmb tools install`; the next lookup of the code graph rebuilds it.",
    );
    // With downloads turned off, no retry is promised.
    setEnv("TMB_NO_UPDATE", "1");
    expect(projectGapLines(project, store)[0]).toContain("tmb's download of it failed on 2026-12-21 05:39 UTC. Fix:");
  });

  test("a failure that was no download is not called one", async () => {
    await indexed();
    await bring({
      index: build(async () => {
        throw new Error("disk full");
      }).index,
    });
    expect(projectGapLines(project, store)[0]).toContain("tmb could not install it on ");
  });
});

describe("while a server installs and rebuilds", () => {
  test("the warning says so instead of a command, and the command is back once it ends", async () => {
    await indexed();
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const stub = build(async () => {
      started.resolve();
      await gate.promise;
    });
    const done = bring({ index: stub.index });
    await started.promise;
    const during = projectGapLines(project, store)[0]!;
    expect(during).toContain("Fix: nothing to run: tmb is installing language tools and rebuilding the graph in the background now");
    expect(during).not.toContain("`tmb ");
    gate.resolve();
    await done;
    expect(projectGapLines(project, store)[0]).toContain("`tmb tools install`");
  });
});

describe("a session that starts with no graph file", () => {
  test("installs once a build without the tool has made the graph", async () => {
    committed();
    installsOn();
    const stub = installing();
    const done = bring({ index: stub.index, pollMs: 10 });
    await Bun.sleep(100);
    expect(stub.calls).toHaveLength(0);
    writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
    await buildFirstGraph(project, store);
    installsOn();
    await done;
    expect(stub.calls).toHaveLength(1);
    expect(baseNote()).toBeNull();
  });

  test("waits no longer once the session ends", async () => {
    committed();
    installsOn();
    const ended = new AbortController();
    const stub = build();
    const done = bring({ index: stub.index, pollMs: 10, ended: ended.signal });
    await Bun.sleep(50);
    ended.abort();
    await done;
    expect(stub.calls).toHaveLength(0);
  });

  test("a session that ends before the work starts starts none", async () => {
    await indexed();
    const stub = build();
    await bring({ index: stub.index, ended: AbortSignal.abort() });
    expect(stub.calls).toHaveLength(0);
  });
});
