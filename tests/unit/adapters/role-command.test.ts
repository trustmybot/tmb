// The command each host runs a role with from another host's planner: its flags, the role's model and
// effort on that host, and the start line as the prompt's first line.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { git } from "../../lib/git.ts";

setDefaultTimeout(30_000);

const LINE = "task_id=01MAB0000000000000000000AB";
const REVIEW = "feature=feat/goal";

/** A folder in no git repo, so a command built for it names no git folder. */
let outside: string;
beforeAll(() => {
  outside = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-command-")));
});
afterAll(() => {
  rmSync(outside, { recursive: true, force: true });
});

const argv = (host: string, name: string, pair: { model?: string; effort?: string }, line = LINE, folder = outside) => adapterById(host).roleCommand({ name, ...pair }, line, folder);

const CLAUDE_FLAGS = ["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash", "mcp__tmb"];

describe("Claude Code", () => {
  test("runs the role's agent in print mode, on its pair, with permissions that ask nothing; the prompt comes before the list of tools, which would take it", () => {
    expect(argv("claude-code", "worker", { model: "claude-sonnet-5-5", effort: "high" })).toEqual(["claude", "-p", LINE, "--agent", "worker", "--model", "claude-sonnet-5-5", "--effort", "high", ...CLAUDE_FLAGS]);
    expect(argv("claude-code", "reviewer", { model: "claude-opus-5-5", effort: "medium" }, REVIEW)).toEqual(["claude", "-p", REVIEW, "--agent", "reviewer", "--model", "claude-opus-5-5", "--effort", "medium", ...CLAUDE_FLAGS]);
  });

  test("the session's pair names no model and no effort", () => {
    expect(argv("claude-code", "worker", { model: "session" })).toEqual(["claude", "-p", LINE, "--agent", "worker", ...CLAUDE_FLAGS]);
  });
});

describe("Codex", () => {
  test("runs codex exec on the role's pair, the worker writing in its folder and the reviewer reading only", () => {
    expect(argv("codex", "worker", { model: "gpt-6-luna", effort: "high" })).toEqual(["codex", "exec", "--json", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=high", "-s", "workspace-write", LINE]);
    expect(argv("codex", "reviewer", { model: "gpt-6.2-sol", effort: "low" }, REVIEW)).toEqual(["codex", "exec", "--json", "-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=low", "-s", "read-only", REVIEW]);
  });

  test("a role the project created writes in its folder", () => {
    expect(argv("codex", "designer", {})).toEqual(["codex", "exec", "--json", "-s", "workspace-write", LINE]);
  });

  test("a model Codex does not know runs on its counterpart; a pair with no effort names none", () => {
    expect(argv("codex", "worker", { model: "opus", effort: "medium" }).slice(0, 5)).toEqual(["codex", "exec", "--json", "-m", "gpt-6.2-sol"]);
    expect(argv("codex", "worker", { model: "gpt-6-luna" })).toEqual(["codex", "exec", "--json", "-m", "gpt-6-luna", "-s", "workspace-write", LINE]);
    expect(argv("codex", "worker", { model: "session" })).toEqual(["codex", "exec", "--json", "-s", "workspace-write", LINE]);
  });
});

describe("Codex in a linked worktree", () => {
  test("lets a role that writes write the worktree's own git dir and the common dir's objects, refs and logs, and the reviewer none", () => {
    const main = path.join(outside, "main");
    mkdirSync(main);
    git(main, "init", "-q");
    git(main, "commit", "-q", "--allow-empty", "-m", "base");
    // Two worktrees of one folder name: git names the second one's git dir after neither its path nor its branch.
    const [first, second] = ["a", "b"].map((parent) => path.join(outside, parent, "work"));
    for (const folder of [first!, second!]) git(main, "worktree", "add", "-q", "--detach", folder);
    const common = path.join(main, ".git");
    const roots = [git(second!, "rev-parse", "--absolute-git-dir"), ...["objects", "refs", "logs"].map((name) => path.join(common, name))];
    expect(path.basename(roots[0]!)).not.toBe("work");

    for (const name of ["worker", "designer"]) {
      expect(argv("codex", name, {}, LINE, second)).toEqual(["codex", "exec", "--json", "-s", "workspace-write", "-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`, LINE]);
    }
    expect(argv("codex", "reviewer", {}, REVIEW, second)).toEqual(["codex", "exec", "--json", "-s", "read-only", REVIEW]);
  });
});

describe("Codex with folders the user lets it write", () => {
  const saved = process.env.CODEX_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = saved;
  });

  /** The folders a worker's command names in a fresh repo, while the user's config holds `config`. */
  function rootsWith(name: string, config: string): { repo: string; roots: string[] } {
    const [repo, home] = [path.join(outside, name), path.join(outside, `${name}-home`)];
    for (const folder of [repo, home]) mkdirSync(folder);
    writeFileSync(path.join(home, "config.toml"), config);
    process.env.CODEX_HOME = home;
    git(repo, "init", "-q");
    const override = argv("codex", "worker", {}, LINE, repo).find((word) => word.startsWith("sandbox_workspace_write"))!;
    return { repo, roots: JSON.parse(override.slice(override.indexOf("=") + 1)) as string[] };
  }

  test("names them after tmb's own, each once", () => {
    const { repo, roots } = rootsWith("own", `[sandbox_workspace_write]\nwritable_roots = ["/user/cache", ${JSON.stringify(path.join(outside, "own", ".git", "objects"))}]\n`);
    expect(roots).toEqual([...["", "objects", "refs", "logs"].map((name) => path.join(repo, ".git", name)), "/user/cache"]);
  });

  test("names tmb's own alone when the config lists none or cannot be read", () => {
    expect(rootsWith("none", 'model = "gpt-6-luna"\n').roots).toHaveLength(4);
    expect(rootsWith("broken", "writable_roots = [").roots).toHaveLength(4);
  });
});

describe("Antigravity", () => {
  test("runs the role's agent in print mode on its pair, the prompt right after --print and last", () => {
    expect(argv("antigravity", "worker", { model: "flash", effort: "low" })).toEqual(["agy", "--agent", "worker", "--model", "flash", "--effort", "low", "--output-format", "stream-json", "--print", LINE]);
    expect(argv("antigravity", "reviewer", { model: "pro", effort: "high" }, REVIEW)).toEqual(["agy", "--agent", "reviewer", "--model", "pro", "--effort", "high", "--output-format", "stream-json", "--print", REVIEW]);
  });

  test("the session's pair names no model and no effort", () => {
    expect(argv("antigravity", "worker", { model: "session" })).toEqual(["agy", "--agent", "worker", "--output-format", "stream-json", "--print", LINE]);
  });
});
