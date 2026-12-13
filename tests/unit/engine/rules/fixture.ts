// A small docs repo for the rules scan's tests: a vocabulary, three pages that share keys, and one
// of each mechanical defect, committed on main; plus a fake record and tool catalog.
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RecordEntry, RulesRecord, ToolCatalog } from "../../../../src/engine/rules/index.ts";
import { git } from "../../../lib/git.ts";

export const VOCABULARY = ["| key | aliases | retired |", "|---|---|---|", "| listener | `cmd:sync`, the sync command | watcher |", "| ledger | book | |", ""].join("\n");

export const PAGES: Record<string, string> = {
  "docs/a.md": [
    "# A",
    "",
    "The listener only runs on push.",
    "See [B](b.md) and [gone](missing.md).",
    "The watcher is the old name.",
    "Call `task_close` then `task_nope` with `task_id`.",
    "Planned: the cache (trustmybot/tmb#7).",
    "",
    "The three hooks:",
    "",
    "- pre-push",
    "- post-merge",
    "- commit-msg",
    "- post-checkout",
    "",
  ].join("\n"),
  "docs/b.md": ["# B", "", "Run `cmd:sync` before the ledger always closes.", "The listener only runs on push.", "A watcher once ran here.", "Read `src/app.ts` and [A](a.md#a).", ""].join("\n"),
  "docs/c.md": ["# C", "", "The watcher, now the sync command, never stops.", "The LISTENER never reads ledgers.", "", "```mermaid", "flowchart LR", "  A -->|push| B --> C", "```", ""].join("\n"),
  "CHANGELOG.md": ["# Changes", "", "- the watcher was renamed", ""].join("\n"),
};

/** Makes the fixture repo in a temp folder, committed on main, and returns its folder. */
export function makeFixtureRepo(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  git(dir, "init", "-q", "-b", "main");
  const files = { ...PAGES, "docs/keys.md": VOCABULARY, "src/app.ts": "export {};\n" };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "docs");
  return dir;
}

export const TOOLS: ToolCatalog = { isToolName: (name) => name === "task_close", prefixes: ["task_"], inputFields: new Set(["task_id"]) };

/** A record holding trustmybot/tmb#7, closed in 2020, with a decision from 2000 and one from 2999. */
export const RECORD: RulesRecord = {
  issueOf: (ref) => (ref === "trustmybot/tmb#7" ? "ISSUE7" : null),
  refOf: (id) => (id === "ISSUE7" ? "trustmybot/tmb#7" : null),
  closedAt: (id, at) => (id === "ISSUE7" && Date.parse(at) >= Date.parse("2020-01-01T00:00:00Z") ? "2020-01-01T00:00:00.000Z" : null),
  entries: (id): RecordEntry[] =>
    id === "ISSUE7"
      ? [
          { id: "D1", kind: "decision", body: "keep the cache", createdAt: "2000-01-01T00:00:00.000Z" },
          { id: "D2", kind: "decision", body: "drop the cache", createdAt: "2999-01-01T00:00:00.000Z" },
        ]
      : [],
};
