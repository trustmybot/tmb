// `tmb index`'s headline counts the calls by their three states, resolved, external and unresolved,
// with the unresolved ones split by reason, and labels no external call and no import of an outside
// package as unresolved; a layer's note, when it has one, follows on its own line with every part of
// either kind (trustmybot/tmb#728).
// The tool is rust-analyzer's adapter with its answers replaced, on a stand-in rust-analyzer on PATH,
// so the test needs no Rust tools.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IndexCommand } from "../../../src/cli/commands/index-code.ts";
import { languageNamed } from "../../../src/engine/graph/index.ts";
import { openProjectStore } from "../../../src/engine/index.ts";
import { restoreEnv, setEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

// rust-analyzer's adapter, as the code graph package registers it for Rust, and the shapes of its answers.
const rustAnalyzer = languageNamed("rust")!.tool!;
type OpenedTool = Exclude<Awaited<ReturnType<typeof rustAnalyzer.open>>, { unavailable: string }>;
type ToolAnswer = Exclude<Awaited<ReturnType<OpenedTool["answer"]>>, { unavailable: string }>[number];

const CARGO_TOML = '[package]\nname = "orchard"\nversion = "0.1.0"\nedition = "2021"\n';

// `use serde::Serialize` imports an outside package; the calls take every state below.
const LIB = [
  "use serde::Serialize;",
  "",
  "pub fn walk(n: u32) -> u32 {",
  "    held(n) + dyn_call(n) + plain(n) + outside(n) + walk(n - 1)",
  "}",
  "",
].join("\n");

/** What the stand-in tool writes; the build prefixes it with the language and the tool, as layers.strategy_note holds it. */
const NOTE = "the repo's installed crates are missing; fetch them, then index again.";

let project: string;
let bin: string;
/** The note the stand-in tool writes on its next answer; null writes none. */
let note: string | null = null;
const realOpen = rustAnalyzer.open;

beforeAll(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-headline-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-headline-bin-")));
  writeFileSync(path.join(bin, "rust-analyzer"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'rust-analyzer 1.95.0 (fake 2026-01-01)'; exit 0; fi\nexit 1\n");
  chmodSync(path.join(bin, "rust-analyzer"), 0o755);
  setEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  // `held` and `dyn_call` are unresolved with a reason, `plain` with none; `outside` is external; `walk` resolves.
  const opened: OpenedTool = {
    answer(input, writeNote) {
      if (note !== null) writeNote(note);
      const walk = input.nodes.findIndex((n) => n.name === "walk");
      const answers: Record<string, ToolAnswer> = {
        held: { state: "unresolved", reason: "indirect" },
        dyn_call: { state: "unresolved", reason: "untyped-receiver" },
        plain: { state: "unresolved" },
        outside: { state: "external" },
        walk: { nodes: [walk] },
      };
      return input.calls.map((c) => answers[c.name] ?? { state: "unresolved" });
    },
  };
  rustAnalyzer.open = () => opened;
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, "Cargo.toml": CARGO_TOML, "src/lib.rs": LIB });
  const store = openProjectStore(project, { create: true });
  if (!store.ok) throw store.error;
  store.store.close();
});

afterEach(() => {
  note = null;
});

afterAll(() => {
  rustAnalyzer.open = realOpen;
  restoreEnv();
  rmSync(project, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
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
      " references, calls written: 5 (1 resolved, 1 external, 3 unresolved; unresolved calls by reason: indirect 1, not-stated 1, untyped-receiver 1), 0 imports of the repo's own code not resolved to a file;",
    );
    // The only count labelled unresolved is the calls' own: the outside import and the external call are in no unresolved count.
    expect(headline.match(/\d+ unresolved/g)).toEqual(["3 unresolved"]);
  });
});

describe("tmb index and the layer's note", () => {
  test("prints the note on its own line after the headline when the layer has one", async () => {
    note = NOTE;
    const { code, out } = await index();
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Indexed main at /);
    expect(out[1]).toBe(`Note: rust: rust-analyzer: ${NOTE}`);
  });

  test("prints every part of the note, the parts that only inform as well as those the user can act on", async () => {
    // A repo of its own beside the shared one, with a shell script: a language that has no language tool.
    const both = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-headline-both-")));
    try {
      git(both, "init", "-q", "-b", "main");
      commitFiles(both, { ".gitignore": RECORD_IGNORE, "Cargo.toml": CARGO_TOML, "src/lib.rs": LIB, "tools/run.sh": "go() {\n  wc -l\n}\n" });
      const store = openProjectStore(both, { create: true });
      if (!store.ok) throw store.error;
      store.store.close();
      note = NOTE;
      const { code, out } = await index(both);
      expect(code).toBe(0);
      expect(out[1]).toBe(`Note: bash: no language tool, so name-based resolution; rust: rust-analyzer: ${NOTE}`);
    } finally {
      rmSync(both, { recursive: true, force: true });
    }
  });

  test("prints nothing extra when the layer has none", async () => {
    const { code, out } = await index();
    expect(code).toBe(0);
    expect(out[0]).toMatch(/^Indexed main at /);
    expect(out.some((line) => line.startsWith("Note:"))).toBe(false);
    expect(out.some((line) => line.includes(NOTE))).toBe(false);
  });
});
