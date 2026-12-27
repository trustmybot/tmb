// tmb init drops a conflict log entry only when a host of its run manages the entry's file: each host tells
// its own agent and skill files by their place alone, as the file may be gone.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

const PROJECT = path.resolve("/no/such/project");

/** The hosts that manage `file`. */
const managing = (file: string) => HOST_ADAPTERS.filter((adapter) => adapter.managesFile!(PROJECT, file)).map(({ id }) => id).sort();

test.each([
  [".claude/agents/worker.md", ["claude-code"]],
  [".claude/skills/tmb-software-planning/SKILL.md", ["claude-code"]],
  [".codex/agents/worker.toml", ["codex"]],
  [".agents/agents/worker.md", ["antigravity"]],
  [".agents/skills/tmb-software-planning/SKILL.md", ["antigravity", "codex"]],
  [".agents/skills/no-longer-shipped/SKILL.md", ["antigravity", "codex"]],
  [".claude/agents/My role.old.md", ["claude-code"]],
])("%s is managed by %p", (file, hosts) => {
  expect(managing(file)).toEqual(hosts);
});

test.each([
  "worker.md",
  ".claude/settings.json",
  ".claude/agents/.md",
  ".claude/agents/worker.toml",
  ".claude/agents/deeper/worker.md",
  ".claude/skills/SKILL.md",
  ".claude/skills/tmb-software-planning/reference.md",
])("%s is managed by no host", (file) => {
  expect(managing(file)).toEqual([]);
});
