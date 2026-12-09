// Why an unresolved call has no target, as the build stores and shows it (CODE_GRAPH.md, "The three
// states of a call site"): a tool's unresolved answer may say why, from a closed set of reasons; the
// build stores the reason on the call's row only when the call is unresolved, counts the unresolved
// calls per reason with no reason counted as not-stated, the index summary prints the split, and the
// symbol card's callee row carries the reason and still no target. A graph of schema 23 opens with the
// column and its layers are rebuilt. The tool here is rust-analyzer's adapter with its answers
// replaced, on a stand-in rust-analyzer on PATH, so the test needs no Rust tools.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { unresolvedCallsText } from "../../../../src/cli/commands/index-code.ts";
import { buildLayer, type BuildStats, EXTRACTOR_VERSION } from "../../../../src/engine/graph/build.ts";
import { GRAPH_SCHEMA_VERSION, openGraphDb } from "../../../../src/engine/graph/database/db.ts";
import type { OpenedTool, ToolAnswer } from "../../../../src/engine/graph/languages/contract.ts";
import { rustAnalyzer } from "../../../../src/engine/graph/languages/rust/tool.ts";
import { lookupSymbol } from "../../../../src/engine/graph/lookups.ts";
import { git } from "../../../lib/git.ts";
import { restoreEnv, setEnv } from "../../../lib/env.ts";
import { commitFiles, RECORD_IGNORE } from "../../../lib/project.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const CARGO_TOML = '[package]\nname = "orchard"\nversion = "0.1.0"\nedition = "2021"\n';

const LIB = [
  "pub fn walk(n: u32) -> u32 {",
  "    held(n) + dyn_call(n) + plain(n) + outside(n) + walk(n - 1)",
  "}",
  "",
].join("\n");

let project: string;
let bin: string;
let db: Database;
let stats: BuildStats;
const realOpen = rustAnalyzer.open;

beforeAll(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-unresolved-reasons-")));
  bin = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-unresolved-reasons-bin-")));
  // A rust-analyzer on PATH, so the build finds a copy; its answers are the stand-in's below.
  writeFileSync(path.join(bin, "rust-analyzer"), "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo 'rust-analyzer 1.95.0 (fake 2026-01-01)'; exit 0; fi\nexit 1\n");
  chmodSync(path.join(bin, "rust-analyzer"), 0o755);
  setEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
  // `held` and `dyn_call` are unresolved with a reason, `plain` with none; `outside` is external with
  // a stray reason the build must not store; `walk` resolves.
  const opened: OpenedTool = {
    answer(input) {
      const walk = input.nodes.findIndex((n) => n.name === "walk");
      const answers: Record<string, ToolAnswer> = {
        held: { state: "unresolved", reason: "indirect" },
        dyn_call: { state: "unresolved", reason: "untyped-receiver" },
        plain: { state: "unresolved" },
        outside: { state: "external", reason: "indirect" } as unknown as ToolAnswer,
        walk: { nodes: [walk] },
      };
      return input.calls.map((c) => answers[c.name] ?? { state: "unresolved" });
    },
  };
  rustAnalyzer.open = () => opened;
  git(project, "init", "-q", "-b", "main");
  const sha = commitFiles(project, { ".gitignore": RECORD_IGNORE, "Cargo.toml": CARGO_TOML, "src/lib.rs": LIB });
  db = openGraphDb(project, null);
  stats = await buildLayer(db, project, sha, "b", { force: true, strategy: "type-based" });
});

afterAll(() => {
  rustAnalyzer.open = realOpen;
  db?.close();
  restoreEnv();
  rmSync(project, { recursive: true, force: true });
  rmSync(bin, { recursive: true, force: true });
});

type Row = { dst_name: string; call_state: string; reason: string | null };
const callRows = (): Row[] => db.query("SELECT dst_name, call_state, reason FROM edges WHERE layer = 'b' AND call_state IS NOT NULL ORDER BY pos").all() as Row[];

describe("an unresolved call says why", () => {
  test("the reason is stored on unresolved rows only: none on an external or a resolved call", () => {
    expect(callRows()).toEqual([
      { dst_name: "held", call_state: "unresolved", reason: "indirect" },
      { dst_name: "dyn_call", call_state: "unresolved", reason: "untyped-receiver" },
      { dst_name: "plain", call_state: "unresolved", reason: null },
      { dst_name: "outside", call_state: "external", reason: null },
      { dst_name: "walk", call_state: "resolved", reason: null },
    ]);
  });

  test("the stats count the unresolved calls per reason, with no reason counted as not-stated, most first then by name", () => {
    expect(stats.unresolvedCalls).toEqual([
      { reason: "indirect", calls: 1 },
      { reason: "not-stated", calls: 1 },
      { reason: "untyped-receiver", calls: 1 },
    ]);
  });

  test("the index summary prints the split beside the unresolved count, and nothing when no call is unresolved", () => {
    expect(unresolvedCallsText(stats.unresolvedCalls)).toBe("; unresolved calls by reason: indirect 1, not-stated 1, untyped-receiver 1");
    expect(unresolvedCallsText([])).toBe("");
  });

  test("the symbol card's callee row carries the reason, and no target", () => {
    const card = lookupSymbol(db, "b", "walk").cards[0]!;
    const byName = new Map(card.callees.map((c) => [c.name, c]));
    expect(byName.get("held")).toMatchObject({ state: "unresolved", reason: "indirect", target: null });
    expect(byName.get("dyn_call")).toMatchObject({ state: "unresolved", reason: "untyped-receiver", target: null });
    expect(byName.get("plain")?.reason).toBeUndefined();
    expect(byName.get("outside")?.reason).toBeUndefined();
  });

  test("a reason outside the set is refused by the table", () => {
    expect(() => db.run("UPDATE edges SET reason = 'guessed' WHERE layer = 'b' AND dst_name = 'plain'")).toThrow();
  });
});

describe(`schema ${GRAPH_SCHEMA_VERSION}: the upgrade from 23`, () => {
  test("a graph of schema 23 opens with the reason column, and its layers, built by an older extractor, are rebuilt", () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-unresolved-reasons-old-")));
    try {
      const old = openGraphDb(dir, null);
      old.run("INSERT INTO layers (layer, commit_sha, extractor, built_at, files, symbols, edges, unresolved) VALUES ('base', 'abc', 1, '2026-01-01', 0, 0, 0, 0)");
      old.run("ALTER TABLE edges DROP COLUMN reason");
      old.run("PRAGMA user_version = 23");
      old.close();
      const upgraded = openGraphDb(dir, null);
      try {
        expect(upgraded.query("PRAGMA user_version").get()).toEqual({ user_version: GRAPH_SCHEMA_VERSION });
        expect(upgraded.query("SELECT 1 AS found FROM pragma_table_info('edges') WHERE name = 'reason'").get()).toEqual({ found: 1 });
        // The layer keeps the older extractor it was built by, below the one that fills the column, so the next read rebuilds it.
        expect(upgraded.query("SELECT layer, extractor FROM layers").all()).toEqual([{ layer: "base", extractor: 1 }]);
        expect(EXTRACTOR_VERSION).toBeGreaterThan(1);
      } finally {
        upgraded.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
