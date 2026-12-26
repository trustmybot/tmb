// Where a repo's graph is incomplete because a language's tool is missing or could not run: the
// session start and every graph read say so from what the graph stores, for each language with at
// least 5% of the repo's code files.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, writeSetting } from "../../../../src/engine/index.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { runTool } from "../../../../src/engine/tools/handlers/index.ts";
import { layerGaps, projectGapLines } from "../../../../src/engine/workspace/index.ts";
import { openView } from "../../../../src/engine/workspace/fresh.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { restoreEnv } from "../../../lib/env.ts";
import { git } from "../../../lib/git.ts";
import { machineWithoutTools, MOSTLY_RUST } from "../../../lib/no-tools.ts";
import { commitFiles, RECORD_IGNORE, gitRepo } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let scratch: string;
let project: string;
let bin: string;
let store: Store;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-tool-gaps-")));
  bin = machineWithoutTools(scratch).bin;
  project = path.join(scratch, "orchard");
  mkdirSync(project);
  gitRepo(project, { ".gitignore": RECORD_IGNORE, ...MOSTLY_RUST });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
});

afterEach(() => {
  store.close();
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

const sessionStart = () => handleEvent({ type: "session-start", projectDir: project, unattended: false }).context;
const index = () => buildFirstGraph(project, store);

/** Sets the base layer's note to the parts given, as a build writes it. */
function setNote(...parts: string[]): void {
  const db = graph.openGraphDb(project);
  try {
    db.run("UPDATE layers SET strategy_note = ?, actionable_note = ? WHERE layer = ?", [JSON.stringify(parts), JSON.stringify(parts), graph.BASE_LAYER]);
  } finally {
    db.close();
  }
}

const gaps = () => {
  const db = graph.openGraphDb(project);
  try {
    return layerGaps(db, graph.BASE_LAYER);
  } finally {
    db.close();
  }
};

const GO_NOTE = "go: Go's type checker (go/types) cannot run (the `go` command is missing: no `go` on PATH; install the language's toolchain, as tmb installs no language), so name-based resolution";

describe("a language whose tool is missing", () => {
  test("a graph answer warns, naming repo, language, file count and fix; a small language is left out of it and of the note", async () => {
    await index();
    const view = await openView(project, store);
    view.db.close();
    const { warning, resolution } = view.freshness;
    expect(warning).toContain("orchard: rust (30 files): its tool is missing, so its calls are resolved by name and callers may be missing. Fix: run `tmb tools install`; the next lookup of the code graph rebuilds it.");
    expect(warning).not.toContain("go (");
    expect(resolution.note).toContain("rust: ");
    expect(resolution.note).not.toContain("go: ");
    expect(Object.keys(view.freshness)[0]).toBe("warning");
  });

  test("each code graph lookup tool answers with the warning first", async () => {
    await index();
    for (const [name, input] of [["code_graph_find", { query: "part1" }], ["code_graph_concept_list", {}], ["code_graph_area_list", {}]] as const) {
      const answer = (await runTool(name, store, HUMAN, input, { projectDir: project })) as { freshness: { warning: string | null } };
      expect(Object.keys(answer)[0]).toBe("freshness");
      expect(answer.freshness.warning).toStartWith("WARNING, the code graph is incomplete. orchard: rust (30 files)");
    }
  });

  test("the planner's session start says it near the top, and to tell the Human", async () => {
    await index();
    const context = sessionStart();
    expect(context).toContain("## The code graph is incomplete\n\nTell the user this in your first answer.\n\n- orchard: rust (30 files): its tool is missing");
    expect(context).not.toContain("go (1 file)");
    expect(context.indexOf("## The code graph is incomplete")).toBeLessThan(context.indexOf("## The project, from the code graph"));
  });

  test("a graph with no gap says nothing", async () => {
    await index();
    setNote("bash: no language tool, so name-based resolution");
    expect(sessionStart()).not.toContain("incomplete");
    const view = await openView(project, store);
    view.db.close();
    expect(view.freshness.warning).toBeNull();
  });

  test("a language counts at 5% of the code files and not under it", async () => {
    const counts = async (rust: number) => {
      const files = Object.keys(MOSTLY_RUST).filter((file) => file.startsWith("src/"));
      for (const file of files.slice(rust)) rmSync(path.join(project, file), { force: true });
      git(project, "add", "-A");
      git(project, "commit", "-q", "--allow-empty", "-m", `keep ${rust}`);
      await index();
      setNote(GO_NOTE);
      return gaps();
    };
    // One Go file among 21 is under 5%, among 20 it is 5%.
    expect((await counts(20)).small.map((gap) => gap.language)).toEqual(["go"]);
    expect((await counts(19)).counted.map((gap) => gap.language)).toEqual(["go"]);
  });

  test("a toolchain's fix is the toolchain, a tool that could not run gets its reason from doctor, and a note tied to no language is shown whole", async () => {
    await index();
    const unnamed = "the checker cannot run (something new)";
    setNote(GO_NOTE, "rust: rust-analyzer failed (`rust-analyzer scip` exit 1), so name-based resolution", unnamed);
    const lines = projectGapLines(project, store);
    expect(lines).toContain(`orchard: built without a language tool ("${unnamed}"), so calls are resolved by name and callers may be missing. Fix: run \`tmb doctor\`, act on what it says, then press Re-index on the Code Graph page (\`tmb dashboard\`).`);
    expect(lines).toContain("orchard: rust (30 files): its tool could not run, so its calls are resolved by name and callers may be missing. Fix: act on the reason `tmb doctor` shows, then press Re-index on the Code Graph page (`tmb dashboard`).");
    commitFiles(project, Object.fromEntries(Array.from({ length: 5 }, (_, n) => [`cmd/c${n}.go`, "package main\n"])));
    await index();
    setNote(GO_NOTE);
    expect(projectGapLines(project, store)[0]).toContain("go (6 files): its tool is missing, so its calls are resolved by name and callers may be missing. Fix: install go's own toolchain; the next lookup of the code graph rebuilds it.");
  });
});

describe("a note whose reason holds a semicolon in brackets", () => {
  test("is still tied to its language", async () => {
    commitFiles(project, { "a.py": "def f():\n  pass\n", "b.py": "def g():\n  pass\n" });
    await index();
    setNote("python: ty (no Pyrefly or ty found; uv is found at /x/uv) cannot run (ty is missing: no `ty` on PATH), so name-based resolution");
    expect(gaps().counted.map((gap) => gap.language)).toEqual(["python"]);
  });
});

describe("finding a gap starts no language tool", () => {
  test("session start runs no tool on the PATH, and a read asks no tool's version", async () => {
    await index();
    const ran = path.join(scratch, "ran");
    for (const tool of ["rust-analyzer", "cargo", "rustc", "go", "node"]) writeFileSync(path.join(bin, tool), `#!/bin/sh\necho ${tool} >> '${ran}'\nexit 1\n`, { mode: 0o755 });
    expect(sessionStart()).toContain("rust (30 files)");
    expect(existsSync(ran)).toBe(false);
    const rows = spyOn(graph, "toolRows");
    const missing = spyOn(graph, "missingTools");
    try {
      projectGapLines(project, store);
      await index();
      expect(rows).not.toHaveBeenCalled();
      expect(missing).not.toHaveBeenCalled();
    } finally {
      rows.mockRestore();
      missing.mockRestore();
    }
  });
});

const TS_NOTE = "typescript, tsx, javascript: the TypeScript compiler cannot run (no `node` or `bun` on PATH to run the TypeScript compiler), so name-based resolution";

describe("languages that share one tool", () => {
  /** 30 Rust files, and `typescript` + `javascript` files of each. */
  const addScripts = async (typescript: number, javascript: number) => {
    commitFiles(project, Object.fromEntries([
      ...Array.from({ length: typescript }, (_, n) => [`web/t${n}.ts`, `export const t${n} = ${n};\n`]),
      ...Array.from({ length: javascript }, (_, n) => [`web/j${n}.js`, `export const j${n} = ${n};\n`]),
    ]));
    await index();
    setNote(TS_NOTE);
  };

  test("are one line, their files counted together against the 5%", async () => {
    // One file each is under 5% of 32 code files; the two together are not.
    await addScripts(1, 1);
    expect(gaps().counted.map((gap) => gap.language)).toEqual(["typescript", "tsx", "javascript"]);
    const lines = projectGapLines(project, store);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("orchard: typescript, tsx and javascript (2 files): ");
  });

  test("with no runtime on the PATH, the fix is Node.js or Bun; once one is there, it is the rebuild", async () => {
    await addScripts(2, 1);
    expect(projectGapLines(project, store)[0]).toContain("Fix: install Node.js or Bun; the next lookup of the code graph rebuilds it.");
    expect(gaps().counted[0]!.installedSince).toBe(false);
    writeFileSync(path.join(bin, "node"), "#!/bin/sh\n", { mode: 0o755 });
    expect(projectGapLines(project, store)[0]).toContain("its tool was missing when the graph was built, so its calls are resolved by name and callers may be missing. Fix: nothing to run: the next lookup of the code graph rebuilds it.");
    expect(gaps().counted[0]!.installedSince).toBe(true);
  });
});
