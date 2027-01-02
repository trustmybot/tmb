// The command each host runs a role with from another host's planner: its flags, the role's model and
// effort on that host, and the start line as the prompt's first line.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById } from "../../../src/adapters/index.ts";
import { git } from "../../lib/git.ts";
import { withRecordAt } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";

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

const command = (host: string, name: string, pair: { model?: string; effort?: string }, line = LINE, folder = outside) => adapterById(host).roleCommand({ name, ...pair }, line, folder);
const argv = (...given: Parameters<typeof command>) => command(...given).argv;

const CLAUDE_FLAGS = ["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash", "mcp__tmb"];

describe("Claude Code", () => {
  test("a role's turn limit is on its command, hosted, on a local server, on the API and when it goes on; a role with none, and a host with no such option, name none", () => {
    const claude = adapterById("claude-code");
    const limitOf = (words: string[]) => (words.includes("--max-turns") ? Number(words[words.indexOf("--max-turns") + 1]) : undefined);
    for (const [name, maxTurns] of [["worker", 200], ["reviewer", 100]] as const) {
      const role = { name, maxTurns, capabilities: ["read-files"], permissions: [] } as const;
      const runs = [role, { ...role, model: "local", server: "http://127.0.0.1:1234" }, { ...role, billing: "api", maxUsd: 1 } as const];
      for (const run of runs) {
        expect(limitOf(claude.roleCommand(run, LINE, outside).argv)).toBe(maxTurns);
        expect(limitOf(claude.resume!.command(run, "session-1", "Go on.", outside, outside).argv)).toBe(maxTurns);
      }
      for (const host of ["codex", "antigravity"]) expect(limitOf(adapterById(host).roleCommand(role, LINE, outside).argv)).toBeUndefined();
    }
    expect(limitOf(argv("claude-code", "designer", {}))).toBeUndefined();
  });

  test("runs the role's agent in print mode, on its pair, with permissions that ask nothing; the prompt comes before the list of tools, which would take it", () => {
    expect(argv("claude-code", "worker", { model: "claude-sonnet-5-5", effort: "high" })).toEqual(["claude", "-p", LINE, "--agent", "worker", "--model", "claude-sonnet-5-5", "--effort", "high", ...CLAUDE_FLAGS]);
    expect(argv("claude-code", "reviewer", { model: "claude-opus-5-5", effort: "medium" }, REVIEW)).toEqual(["claude", "-p", REVIEW, "--agent", "reviewer", "--model", "claude-opus-5-5", "--effort", "medium", ...CLAUDE_FLAGS]);
  });

  test("the session's pair names no model and no effort", () => {
    expect(argv("claude-code", "worker", { model: "session" })).toEqual(["claude", "-p", LINE, "--agent", "worker", ...CLAUDE_FLAGS]);
  });
});

describe("Claude Code on the user's own API key", () => {
  const paid = { name: "worker", model: "claude-sonnet-5-5", effort: "high", billing: "api", maxUsd: 2.5 } as const;
  const settingsOf = (words: string[]) => JSON.parse(words[words.indexOf("--settings") + 1]!) as { hooks?: unknown; apiKeyHelper: string; env: Record<string, string> };

  test("names its limit, blanks every other sign-in and address, and allows edits, which the scrubbed environment's permission mode would refuse", () => {
    const { argv, env, unsetEnvPrefixes } = adapterById("claude-code").roleCommand(paid, LINE, outside);
    expect(argv.slice(0, 11)).toEqual(["claude", "-p", LINE, "--agent", "worker", "--model", "claude-sonnet-5-5", "--effort", "high", "--max-budget-usd", "2.5"]);
    expect(argv.slice(-CLAUDE_FLAGS.length - 1)).toEqual([...CLAUDE_FLAGS, "Edit(**)"]);
    const inline = settingsOf(argv);
    expect(inline).toMatchObject({ apiKeyHelper: "", customHeadersHelper: "" });
    for (const name of ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "ANTHROPIC_CUSTOM_HEADERS"]) expect(inline.env[name]).toBe("");
    // Blanked there it would take the key away, so another value in a settings file is left to the variable that makes Claude Code ignore it.
    expect(inline.env).not.toHaveProperty("ANTHROPIC_API_KEY");
    const KEPT = { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" };
    expect(inline.env).toMatchObject(KEPT);
    expect(env).toMatchObject({ ...KEPT, CLAUDE_CODE_OAUTH_TOKEN: undefined });
    expect(unsetEnvPrefixes).toEqual(["ANTHROPIC_"]);
  });

  test("on OpenRouter names its address, the role's model for every family and the pin alone it was given, and no limit", () => {
    const role = { ...paid, model: "z-ai/glm-5", provider: "openrouter" } as const;
    const bodyOf = (pin: object) => {
      const { argv, env } = adapterById("claude-code").roleCommand({ ...role, ...pin }, LINE, outside);
      expect(settingsOf(argv).env.CLAUDE_CODE_EXTRA_BODY).toBe(env?.CLAUDE_CODE_EXTRA_BODY ?? "");
      return env?.CLAUDE_CODE_EXTRA_BODY;
    };
    const { argv, env, unsetEnvPrefixes } = adapterById("claude-code").roleCommand(role, LINE, outside);
    expect(argv.slice(0, 10)).toEqual(["claude", "-p", LINE, "--agent", "worker", "--model", "z-ai/glm-5", "--effort", "high", "--settings"]);
    expect(argv.slice(-CLAUDE_FLAGS.length - 1)).toEqual([...CLAUDE_FLAGS, "Edit(**)"]);
    const models = Object.fromEntries(["HAIKU", "SONNET", "OPUS", "FABLE"].map((family) => [`ANTHROPIC_DEFAULT_${family}_MODEL`, "z-ai/glm-5"]));
    const set = { ...models, ANTHROPIC_BASE_URL: "https://openrouter.ai/api", ANTHROPIC_API_KEY: "", CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1", CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1" };
    expect(env).toMatchObject({ ...set, CLAUDE_CODE_OAUTH_TOKEN: undefined });
    expect(unsetEnvPrefixes).toEqual(["ANTHROPIC_"]);
    expect(settingsOf(argv)).toMatchObject({ apiKeyHelper: "", env: { ...set, CLAUDE_CODE_OAUTH_TOKEN: "", CLAUDE_CODE_SUBAGENT_MODEL: "" } });
    expect(settingsOf(argv).env).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
    expect(bodyOf({})).toBeUndefined();
    expect(bodyOf({ servedBy: "coreweave" })).toBe('{"provider":{"only":["coreweave"]}}');
    expect(bodyOf({ quantization: "bf16" })).toBe('{"provider":{"quantizations":["bf16"]}}');
  });

  test("in a workspace, puts tmb's hooks in the same --settings", () => {
    const project = path.join(outside, "workspace");
    mkdirSync(project);
    adapterById("claude-code").setup(project, ["tmb"]);
    const { argv } = adapterById("claude-code").roleCommand(paid, LINE, outside, project);
    expect(argv.filter((word) => word === "--settings")).toHaveLength(1);
    expect(settingsOf(argv)).toMatchObject({ hooks: { SessionStart: expect.any(Array) }, apiKeyHelper: "" });
    expect(argv).toContain("--mcp-config");
  });
});

/** Approvals are off: a headless run has no one to give one, and the sandbox still bounds it. */
const ASKS_NOTHING = ["-c", 'approval_policy="never"'];

describe("Codex", () => {
  test("runs codex exec on the role's pair, the worker writing in its folder and the reviewer reading only", () => {
    expect(argv("codex", "worker", { model: "gpt-6-luna", effort: "high" })).toEqual(["codex", "exec", "--json", "-m", "gpt-6-luna", "-c", "model_reasoning_effort=high", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
    expect(argv("codex", "reviewer", { model: "gpt-6.2-sol", effort: "low" }, REVIEW)).toEqual(["codex", "exec", "--json", "-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=low", ...ASKS_NOTHING, "-s", "read-only", "-"]);
  });

  test("reads its prompt from stdin, where Codex says nothing of it; no other host is given one there", () => {
    expect(command("codex", "worker", {}).stdin).toBe(LINE);
    for (const host of ["claude-code", "antigravity"]) expect(command(host, "worker", {}).stdin).toBeUndefined();
  });

  test("a role the project created writes in its folder", () => {
    expect(argv("codex", "designer", {})).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
  });

  test("a model Codex does not know runs on its counterpart; a pair with no effort names none", () => {
    expect(argv("codex", "worker", { model: "opus", effort: "medium" }).slice(0, 5)).toEqual(["codex", "exec", "--json", "-m", "gpt-6.2-sol"]);
    expect(argv("codex", "worker", { model: "gpt-6-luna" })).toEqual(["codex", "exec", "--json", "-m", "gpt-6-luna", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
    expect(argv("codex", "worker", { model: "session" })).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", "-"]);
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
      expect(argv("codex", name, {}, LINE, second)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "workspace-write", "-c", `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`, "-"]);
    }
    expect(argv("codex", "reviewer", {}, REVIEW, second)).toEqual(["codex", "exec", "--json", ...ASKS_NOTHING, "-s", "read-only", "-"]);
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

/** The settings of one agy run for a role that names no capabilities: tmb's tools and nothing else. */
const AGY_SETTINGS = ["--settings", '{"permissions":{"allow":["mcp(tmb/*)"]}}'];

describe("Antigravity", () => {
  const pairOf = (model: string, effort?: string) => argv("antigravity", "worker", { model, effort }).slice(3, -6);

  test("runs the role's agent in print mode on its model's id and the id's effort, the prompt right after --print and last", () => {
    expect(argv("antigravity", "reviewer", { model: "gemini-4-hydrogen-low" }, REVIEW)).toEqual(["agy", "--agent", "reviewer", "--model", "gemini-4-hydrogen-low", "--effort", "low", ...AGY_SETTINGS, "--output-format", "stream-json", "--print", REVIEW]);
  });

  test("gives agy an id for an alias: its family at the role's effort, else at the effort agy runs the alias at", () => {
    expect(pairOf("flash")).toEqual(["--model", "gemini-4-hydrogen-high", "--effort", "high"]);
    expect(pairOf("pro")).toEqual(["--model", "gemini-helium-xhigh", "--effort", "xhigh"]);
    expect(pairOf("flash", "low")).toEqual(["--model", "gemini-4-hydrogen-low", "--effort", "low"]);
    expect(pairOf("pro", "max")).toEqual(["--model", "gemini-helium-xhigh", "--effort", "xhigh"]);
  });

  test("runs opus on gemini-4-neon at the role's effort, else at medium", () => {
    expect(pairOf("opus", "medium")).toEqual(["--model", "gemini-4-neon-medium", "--effort", "medium"]);
    expect(pairOf("opus", "xhigh")).toEqual(["--model", "gemini-4-neon-xhigh", "--effort", "xhigh"]);
    for (const effort of [undefined, "max"]) expect(pairOf("opus", effort)).toEqual(["--model", "gemini-4-neon-medium", "--effort", "medium"]);
  });

  test("passes no effort agy refuses: an id's own wins over the role's, and an id with none gets none", () => {
    expect(pairOf("gemini-4-hydrogen-low", "high")).toEqual(["--model", "gemini-4-hydrogen-low", "--effort", "low"]);
    expect(pairOf("gemini-pro-orchestrator", "high")).toEqual(["--model", "gemini-pro-orchestrator"]);
  });
});

describe("Antigravity in a project", () => {
  useParentClimb();

  test("in a worktree of the project takes the main folder, which holds tmb's agents, skills and hooks, into its workspace; in the main folder it does not", () => {
    const main = path.join(outside, "agy-main");
    const worktree = path.join(main, ".tmb", "worktrees", "a");
    mkdirSync(worktree, { recursive: true });
    withRecordAt(main, () => {});
    expect(argv("antigravity", "worker", { model: "session" }, LINE, worktree)).toEqual(["agy", "--agent", "worker", "--add-dir", main, ...AGY_SETTINGS, "--output-format", "stream-json", "--print", LINE]);
    expect(argv("antigravity", "worker", { model: "session" }, LINE, main)).not.toContain("--add-dir");
  });
});

describe("Antigravity on the session's model", () => {
  test("the session's pair names no model and no effort", () => {
    expect(argv("antigravity", "worker", { model: "session" })).toEqual(["agy", "--agent", "worker", ...AGY_SETTINGS, "--output-format", "stream-json", "--print", LINE]);
  });
});
