// `tmb index`'s headline counts the calls by their three states, resolved, external and unresolved,
// with the unresolved ones split by reason, and labels no external call and no import of an outside
// package as unresolved; a layer's note, when it has one, follows on its own line with every part of
// either kind (trustmybot/tmb#728).
// The tool is the TypeScript compiler at code-graph's pin, which the test setup installs into tmb's
// tools folder (tests/lib/pinned-tools.ts): code-graph's Rust core runs each language's tool itself,
// so the test reads what the real tool answers. The first run downloads the compiler from the npm
// registry into a cache in the temporary files; a later run copies it from there, offline.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IndexCommand } from "../../../src/cli/commands/index-code.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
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
