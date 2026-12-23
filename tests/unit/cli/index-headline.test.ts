// `tmb index`: its lines for the files per language, a repo with no commit, a graph a newer reader
// wrote and the tools its build installs, and its headline, which counts the calls by their three states, resolved, external and unresolved,
// with the unresolved ones split by reason, and labels no external call and no import of an outside
// package as unresolved; a layer's note, when it has one, follows on its own line with every part of
// either kind (trustmybot/tmb#728).
// The tool is the TypeScript compiler at code-graph's pin, which the test setup installs into tmb's
// tools folder (tests/lib/pinned-tools.ts): code-graph's Rust core runs each language's tool itself,
// so the test reads what the real tool answers. The first run downloads the compiler from the npm
// registry into a cache in the temporary files; a later run copies it from there, offline.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IndexCommand, languageCountsLine } from "../../../src/cli/commands/index-code.ts";
import * as graph from "../../../src/engine/graph/index.ts";
import { graphDbPath, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import { indexProject } from "../../../src/engine/workspace/fresh.ts";
import { git } from "../../lib/git.ts";
import { installPinnedTools } from "../../lib/pinned-tools.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The outside package LIB imports; the repo has no node_modules, so the compiler cannot find it. */
const OUTSIDE_PACKAGE = "left-pad";

// The import names an outside package; the calls take every state: `cb()` is unresolved as indirect,
// `x.save()` as untyped-receiver, `nope()` as no-declaration; `Math.max` is external; `walk` resolves.
const LIB = [
  `import { pad } from "${OUTSIDE_PACKAGE}";`,
  "",
  "export function walk(n: number, cb: () => number, x: any): number {",
  "  return cb() + x.save() + nope() + Math.max(n, 0) + walk(n - 1, cb, x);",
  "}",
  "",
].join("\n");

/** The compiler's note on the missing package, as layers.strategy_note holds it after the language prefix. */
const MISSING_PACKAGE_NOTE = `the TypeScript compiler: the files no tsconfig owns: 1 imported package (${OUTSIDE_PACKAGE}) could not be found, so calls into them are stored unresolved until the project's dependencies are installed`;

let project: string;
const scratch: string[] = [];

/** A committed project of `files` with a record. */
function projectOf(files: Record<string, string>): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-headline-")));
  scratch.push(dir);
  git(dir, "init", "-q", "-b", "main");
  commitFiles(dir, { ".gitignore": RECORD_IGNORE, ...files });
  const store = openProjectStore(dir, { create: true });
  if (!store.ok) throw store.error;
  store.store.close();
  return dir;
}

beforeAll(async () => {
  await installPinnedTools();
  project = projectOf({ "src/lib.ts": LIB });
}, 300_000);

afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** Runs `tmb index --rebuild` in a project, the shared one unless named; returns its exit code and its lines. */
async function index(dir: string = project): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new IndexCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }).run(["--rebuild"]);
  return { code, out, err };
}

describe("tmb index's headline", () => {
  test("states the calls as resolved, external and unresolved, with the unresolved split by reason, and counts no external call or outside import as unresolved", async () => {
    const { code, out, err } = await index();
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const headline = out[0]!;
    expect(headline).toMatch(/^Indexed main at [0-9a-f]{12}: /);
    expect(headline).toContain(
      " references, calls written: 5 (1 resolved, 1 external, 3 unresolved; unresolved calls by reason: indirect 1, no-declaration 1, untyped-receiver 1), 0 imports of the repo's own code not resolved to a file;",
    );
    // The only count labelled unresolved is the calls' own: the outside import and the external call are in no unresolved count.
    expect(headline.match(/\d+ unresolved/g)).toEqual(["3 unresolved"]);
  });
});

describe("tmb index and the layer's note", () => {
  test("prints the note on its own line after the headline when the layer has one", async () => {
    const { code, out } = await index();
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Indexed main at /);
    expect(out[1]).toBe(`Note: typescript, tsx, javascript: ${MISSING_PACKAGE_NOTE}`);
  });

  test("prints every part of the note, the parts that only inform as well as those the user can act on", async () => {
    // A repo of its own beside the shared one, with a shell script: a language that has no language tool.
    const both = projectOf({ "src/lib.ts": LIB, "tools/run.sh": "go() {\n  wc -l\n}\n" });
    const { code, out } = await index(both);
    expect(code).toBe(0);
    expect(out[1]).toBe(`Note: bash: no language tool, so name-based resolution; typescript, tsx, javascript: ${MISSING_PACKAGE_NOTE}`);
  });

  test("prints nothing extra when the layer has none", async () => {
    // Every import found and every language with its tool: the layer has no note.
    const plain = projectOf({ "src/lib.ts": "export function walk(n: number): number {\n  return walk(n - 1);\n}\n" });
    const { code, out } = await index(plain);
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Indexed main at /);
    expect(out.some((line) => line.startsWith("Note:"))).toBe(false);
  });
});

/** Runs `tmb index` in `dir` with the flags given, none unless named. */
async function runIndex(dir: string, args: string[] = []): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new IndexCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }).run(args);
  return { code, out, err };
}

// Three TypeScript files, two Markdown, two JSON (a tie with Markdown), one shell script with no
// ending, one file Linguist does not know, and one `.inc` file its rules leave as one of several.
const MANY_LANGUAGES: Record<string, string> = {
  ".gitignore": ".tmb/\n",
  "src/a.ts": "export function a(): number { return 1; }\n",
  "src/b.ts": "export function b(): number { return 2; }\n",
  "src/c.ts": "export function c(): number { return 3; }\n",
  "README.md": "# Fixture\n\nA small repo.\n",
  "docs/guide.md": "# Guide\n",
  "package.json": "{}\n",
  "config/settings.json": "{}\n",
  "bin/run": "#!/usr/bin/env bash\necho hi\n",
  "notes.zzunknown": "nothing\n",
  "lib/shared.inc": "x\n",
};

describe("tmb index and the files per language", () => {
  test("`tmb index` prints the counts as one line", async () => {
    const project = projectOf(MANY_LANGUAGES);
    const lines: string[] = [];
    const output = { out: (text: string) => lines.push(text), err: (text: string) => lines.push(`err: ${text}`) };
    const code = await new IndexCommand({ output, cwd: () => project }).run([]);
    expect(code).toBe(0);
    // The layer's note, when the machine's language tools leave one, has its own line after the headline.
    const counted = lines.filter((line) => !line.startsWith("Note: "));
    expect(counted).toHaveLength(2);
    expect(counted[0]).toStartWith("Indexed main at ");
    expect(counted[1]).toBe("TypeScript 3, JSON 2, Markdown 2, Ignore List 1, Shell 1, no language 2");
  });

  test("the line names the files with no language as such, and is empty with no files", () => {
    expect(languageCountsLine([{ language: "TypeScript", files: 412 }, { language: "Markdown", files: 96 }, { language: null, files: 4 }])).toBe(
      "TypeScript 412, Markdown 96, no language 4",
    );
    expect(languageCountsLine([])).toBe("");
  });
});

/** A repo at `dir` on main, with one committed file unless `commit` is false. */
function repo(dir: string, commit: boolean): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
  if (commit) {
    git(dir, "add", ".");
    git(dir, "commit", "-q", "-m", "first");
  }
}

/** A fresh folder, removed with the others after the file's tests. */
function emptyFolder(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-no-commit-")));
  scratch.push(dir);
  return dir;
}

describe("tmb index and a repo with no commit", () => {
  test("in a workspace, skips the repo with no commit with its reason, indexes the other, and builds it after its first commit", async () => {
    const scratch = emptyFolder();
    repo(path.join(scratch, "api"), true);
    repo(path.join(scratch, "web"), false);
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, { kind: "human" }, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } });
    } finally {
      opened.store.close();
    }

    const first = await runIndex(scratch);
    expect(first.code).toBe(0);
    expect(first.err).toEqual([]);
    expect(first.out).toContainEqual(expect.stringMatching(/^Indexed api from main at /));
    expect(first.out).toContainEqual(expect.stringContaining("Skipped web: no commit yet"));
    expect(existsSync(graphDbPath(scratch, "api"))).toBe(true);
    expect(existsSync(graphDbPath(scratch, "web"))).toBe(false);

    const json = await runIndex(scratch, ["--json"]);
    expect(JSON.parse(json.out.join("\n"))).toContainEqual({ repo: "web", skipped: "no commit yet" });

    const web = path.join(scratch, "web");
    git(web, "add", ".");
    git(web, "commit", "-q", "-m", "first");
    const second = await runIndex(scratch);
    expect(second.code).toBe(0);
    expect(second.out).toContainEqual(expect.stringMatching(/^Indexed web from main at .*: 1 files/));
    expect(second.out.join("\n")).not.toContain("Skipped");
  });

  test("in a single-repo project with no commit, skips it with the reason and exits 0", async () => {
    const scratch = emptyFolder();
    repo(scratch, false);
    const opened = openProjectStore(scratch, { create: true });
    if (!opened.ok) throw opened.error;
    try {
      writeSetting(opened.store, { kind: "human" }, "base_branch", "main");
    } finally {
      opened.store.close();
    }
    const run = await runIndex(scratch);
    expect(run).toEqual({ code: 0, out: [expect.stringContaining("Skipped the project's repo: no commit yet")], err: [] });
  });
});

describe("tmb index and a layer a newer reader wrote", () => {
  test("tmb index says it in one line and exits 0", async () => {
    const project = projectOf({ "main.ts": "export function hello() {}\n" });
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      await indexProject(project, opened.store, { rebuild: false });
    } finally {
      opened.store.close();
    }
    const db = graph.openGraphDb(project);
    db.query("UPDATE layers SET extractor = ?").run(graph.EXTRACTOR_VERSION + 1);
    db.close();
    const out: string[] = [];
    const err: string[] = [];
    const context = { cwd: () => project, output: { out: (line: string) => out.push(line), err: (line: string) => err.push(line) } };
    const code = await new IndexCommand(context as unknown as ConstructorParameters<typeof IndexCommand>[0]).run([]);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toStartWith(`Left the code graph of main at ${git(project, "rev-parse", "HEAD").slice(0, 12)} as it is. A newer `);
  });
});

describe("tmb index and installTools", () => {
  test("`tmb index` passes installTools: true", async () => {
    const project = projectOf({ "main.ts": "export function hello() {}\n" });
    const spy = spyOn(graph, "buildLayer");
    try {
      expect((await runIndex(project)).code).toBe(0);
      expect(spy.mock.calls).toHaveLength(1);
      expect(spy.mock.calls[0]![4]?.installTools).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
