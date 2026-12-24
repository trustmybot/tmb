// The command each host runs a role with from another host's planner: its flags, the role's model and
// effort on that host, and the start line as the prompt's first line.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapterById } from "../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

const LINE = "task_id=01MAB0000000000000000000AB";
const REVIEW = "feature=feat/goal";

const argv = (host: string, name: string, pair: { model?: string; effort?: string }, line = LINE) => adapterById(host).roleCommand({ name, ...pair }, line);

const CLAUDE_PERMISSIONS = ["--permission-mode", "acceptEdits", "--allowedTools", "Bash", "mcp__tmb"];

describe("Claude Code", () => {
  test("runs the role's agent in print mode, on its pair, with permissions that ask nothing; the prompt comes before the list of tools, which would take it", () => {
    expect(argv("claude-code", "worker", { model: "claude-sonnet-5-5", effort: "high" })).toEqual(["claude", "-p", LINE, "--agent", "worker", "--model", "claude-sonnet-5-5", "--effort", "high", ...CLAUDE_PERMISSIONS]);
    expect(argv("claude-code", "reviewer", { model: "claude-opus-5-5", effort: "medium" }, REVIEW)).toEqual(["claude", "-p", REVIEW, "--agent", "reviewer", "--model", "claude-opus-5-5", "--effort", "medium", ...CLAUDE_PERMISSIONS]);
  });

  test("the session's pair names no model and no effort", () => {
    expect(argv("claude-code", "worker", { model: "session" })).toEqual(["claude", "-p", LINE, "--agent", "worker", ...CLAUDE_PERMISSIONS]);
  });
});

describe("Codex", () => {
  test("runs codex exec on the role's pair, the worker writing in its folder and the reviewer reading only", () => {
    expect(argv("codex", "worker", { model: "gpt-6-luna", effort: "high" })).toEqual(["codex", "exec", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=high", "-s", "workspace-write", LINE]);
    expect(argv("codex", "reviewer", { model: "gpt-6.2-sol", effort: "low" }, REVIEW)).toEqual(["codex", "exec", "-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=low", "-s", "read-only", REVIEW]);
  });

  test("a role the project created writes in its folder", () => {
    expect(argv("codex", "designer", {})).toEqual(["codex", "exec", "-s", "workspace-write", LINE]);
  });

  test("a model Codex does not know runs on its counterpart; a pair with no effort names none", () => {
    expect(argv("codex", "worker", { model: "opus", effort: "medium" }).slice(0, 4)).toEqual(["codex", "exec", "-m", "gpt-6.2-sol"]);
    expect(argv("codex", "worker", { model: "gpt-6-luna" })).toEqual(["codex", "exec", "-m", "gpt-6-luna", "-s", "workspace-write", LINE]);
    expect(argv("codex", "worker", { model: "session" })).toEqual(["codex", "exec", "-s", "workspace-write", LINE]);
  });
});

describe("Antigravity", () => {
  test("runs the role's agent in print mode on its pair, the prompt right after --print and last", () => {
    expect(argv("antigravity", "worker", { model: "flash", effort: "low" })).toEqual(["agy", "--agent", "worker", "--model", "flash", "--effort", "low", "--print", LINE]);
    expect(argv("antigravity", "reviewer", { model: "pro", effort: "high" }, REVIEW)).toEqual(["agy", "--agent", "reviewer", "--model", "pro", "--effort", "high", "--print", REVIEW]);
  });

  test("the session's pair names no model and no effort", () => {
    expect(argv("antigravity", "worker", { model: "session" })).toEqual(["agy", "--agent", "worker", "--print", LINE]);
  });
});
