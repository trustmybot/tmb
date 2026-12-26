import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { serverEntry } from "../../../../src/adapters/claude-code/mcp-json.ts";
import type { Actor, SkillEvalState } from "../../../../src/engine/index.ts";
import { openRecord } from "../../../lib/record.ts";
import { filesHashOf } from "../../../lib/skill-folder.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLUGIN_TOOL = (tool: string) => `mcp__plugin_tmbeval_tmb__${tool}`;
const evaluator = adapter.evaluateSkill;

let root: string;
let project: string;
let skillDir: string;
let fakeTmb: string;
const savedEnv = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, FAKE_MODE: process.env.FAKE_MODE, FAKE_RELEASE: process.env.FAKE_RELEASE, TMB_UNATTENDED: process.env.TMB_UNATTENDED, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 20_000 });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function write(file: string, text: string, mode?: number): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode !== undefined) chmodSync(file, mode);
}

/** Every file under `dir` with its text, to show a folder was not written to. */
function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else files[path.relative(dir, file)] = `${statSync(file).mode}:${readFileSync(file, "utf8")}`;
    }
  };
  walk(dir);
  return files;
}

// A fake `claude`: records its arguments next to the --json file, then, by FAKE_MODE, writes a
// result (a plugin with a skills/ folder scores 1, one without 0.25), fails, or waits for FAKE_RELEASE.
const FAKE_CLAUDE = `#!/usr/bin/env bash
json=""; prev=""
for arg in "$@"; do [ "$prev" = "--json" ] && json="$arg"; prev="$arg"; done
printf '%s\\n' "$@" > "$json.args"
printf '%s\\n' "TMB_UNATTENDED=\${TMB_UNATTENDED-unset}" "CLAUDE_PROJECT_DIR=\${CLAUDE_PROJECT_DIR-unset}" > "$json.env"
plugin="$3"
case "\${FAKE_MODE:-ok}" in
  fail) echo "eval: the plugin failed to load" >&2; exit 3 ;;
  wait) while [ ! -e "$FAKE_RELEASE" ]; do sleep 0.05; done ;;
esac
if [ -d "$plugin/skills" ]; then a=1; b=1; o=1; else a=0; b=0.5; o=0.25; fi
printf '{"cases":[{"name":"case-a","aggregates":{"score":%s}},{"name":"case-b","aggregates":{"score":%s}}],"aggregates":{"overallScore":%s}}' "$a" "$b" "$o" > "$json"
exit 1
`;

// A fake tmb: records each call's arguments, one call per line, after TMB_UNATTENDED when it is set.
const FAKE_TMB = `#!/usr/bin/env bash
echo "\${TMB_UNATTENDED+TMB_UNATTENDED=$TMB_UNATTENDED }$*" >> "$(dirname "$0")/tmb-calls.log"
echo "$CLAUDE_CONFIG_DIR" >> "$(dirname "$0")/tmb-config-dirs.log"
`;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-skill-eval-"));
  process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
  const bin = path.join(root, "bin");
  write(path.join(bin, "claude"), FAKE_CLAUDE, 0o755);
  fakeTmb = path.join(root, "tmb bin", "tmb");
  write(fakeTmb, FAKE_TMB, 0o755);
  process.env.PATH = `${bin}${path.delimiter}${savedEnv.PATH ?? ""}`;
  delete process.env.FAKE_MODE;
  delete process.env.TMB_UNATTENDED;

  project = path.join(root, "project");
  mkdirSync(project);
  run("git", ["init", "-q", "-b", "main"], project);
  write(path.join(project, "src", "app.ts"), "export const app = 1;\n");
  write(path.join(project, ".gitignore"), ".tmb/\n.mcp.json\n");
  run("git", ["add", "-A"], project);
  run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], project);
  write(path.join(project, "untracked.txt"), "not in the tree\n");
  write(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: serverEntry([fakeTmb, "--flag"]) } }));
  const opened = openRecord({}, project);
  opened.set("base_branch", "main");
  opened.set("checks", ["bun test", "bun run lint"]);
  opened.store.close();

  skillDir = path.join(project, ".claude", "skills", "demo");
  write(path.join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: A demo skill.\n---\n\nBody\n");
  write(
    path.join(skillDir, "evals", "case-a", "prompt.md"),
    "---\nmax_turns: 5\nallowed_tools: [Read, mcp__tmb__issue_list, mcp__tmb__task_list]\n---\n\nList the issues with mcp__tmb__issue_list.\n",
  );
  write(path.join(skillDir, "evals", "case-a", "case.yaml"), 'schema_version: "1.1"\nname: case-a\nexpected_outcome: |\n  Lists: the issues\ncontext:\n  scaffold_script: place-files.sh\n');
  write(path.join(skillDir, "evals", "case-a", "place-files.sh"), "#!/usr/bin/env bash\nset -eu\necho \"${TMB_UNATTENDED-unset}\" > placed-by-case\n", 0o755);
  write(path.join(skillDir, "evals", "case-a", "graders", "01-lists.md"), "---\ntype: llm\nfocus: trace\nweight: 1\n---\n\nIt lists the issues\n");
  write(path.join(skillDir, "evals", "case-b", "prompt.md"), "---\nallowed_tools:\n  - Read\n  - mcp__tmb__issue_get\n---\n\nRead an issue.\n");
  write(path.join(skillDir, "evals", "case-b", "case.yaml"), 'schema_version: "1.1"\nname: case-b\nexpected_outcome: |\n  Reads it\n');
  write(path.join(skillDir, "evals", "results", "old", "aggregate-result.json"), "{}\n");
});

afterEach(() => {
  const release = process.env.FAKE_RELEASE;
  if (release !== undefined) write(release, "");
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function settled(runId: string): Promise<SkillEvalState> {
  for (let tries = 0; tries < 400; tries++) {
    const state = await evaluator.read(runId);
    if (state.state !== "running") return state;
    await Bun.sleep(25);
  }
  throw new Error("the run never ended");
}

const plugin = (runId: string, arm: string) => path.join(runId, "plugins", arm);
const argsOf = (runId: string, arm: string) => readFileSync(path.join(runId, `${arm}.json.args`), "utf8").trimEnd().split("\n");

describe("start", () => {
  test("builds two plugins of one name with tmb's server, one with the skill, and starts the eval on each with the fixed flags", async () => {
    const started = Date.now();
    const { runId } = await evaluator.start({ projectDir: project, skillDir, runs: 2, model: "haiku" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(runId.startsWith(path.join(project, ".tmb", "skill-evals"))).toBe(true);

    const entry = JSON.parse(readFileSync(path.join(project, ".mcp.json"), "utf8")).mcpServers.tmb;
    for (const arm of ["with-skill", "without-skill"]) {
      const dir = plugin(runId, arm);
      expect(JSON.parse(readFileSync(path.join(dir, ".claude-plugin", "plugin.json"), "utf8")).name).toBe("tmbeval");
      expect(JSON.parse(readFileSync(path.join(dir, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { tmb: entry } });
      expect(existsSync(path.join(dir, "evals", "case-a", "graders", "01-lists.md"))).toBe(true);
      expect(existsSync(path.join(dir, "evals", "results"))).toBe(false);
    }
    expect(readFileSync(path.join(plugin(runId, "with-skill"), "skills", "demo", "SKILL.md"), "utf8")).toContain("name: demo");
    expect(existsSync(path.join(plugin(runId, "without-skill"), "skills"))).toBe(false);

    await settled(runId);
    for (const arm of ["with-skill", "without-skill"]) {
      const args = argsOf(runId, arm);
      expect(args.slice(0, 3)).toEqual(["plugin", "eval", plugin(runId, arm)]);
      for (const flag of ["--scaffold", "--no-publish", "--trust-plugin"]) expect(args).toContain(flag);
      expect(args[args.indexOf("--ablation") + 1]).toBe("none");
      expect(args[args.indexOf("--mocks") + 1]).toBe("off");
      expect(args[args.indexOf("--json") + 1]).toBe(path.join(runId, `${arm}.json`));
      expect(args[args.indexOf("--output-dir") + 1]).toBe(path.join(runId, arm));
      expect(args[args.indexOf("--runs") + 1]).toBe("2");
      expect(args[args.indexOf("--model") + 1]).toBe("haiku");
    }
  });

  test("leaves --runs and --model to the eval when they are not given", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const args = argsOf(runId, "with-skill");
    expect(args).not.toContain("--runs");
    expect(args).not.toContain("--model");
  });

  test("renames tmb's tools to the plugin's in allowed_tools and --allow-tools, and never writes the skill folder", async () => {
    const before = snapshot(skillDir);
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    expect(snapshot(skillDir)).toEqual(before);

    for (const arm of ["with-skill", "without-skill"]) {
      const promptA = readFileSync(path.join(plugin(runId, arm), "evals", "case-a", "prompt.md"), "utf8");
      expect(promptA).toContain(`allowed_tools: [Read, ${PLUGIN_TOOL("issue_list")}, ${PLUGIN_TOOL("task_list")}]`);
      // Only the settings block is renamed; the prompt is the user's own words.
      expect(promptA).toContain("List the issues with mcp__tmb__issue_list.");
      const promptB = readFileSync(path.join(plugin(runId, arm), "evals", "case-b", "prompt.md"), "utf8");
      expect(Bun.YAML.parse(promptB.split("---")[1]!)).toEqual({ allowed_tools: ["Read", PLUGIN_TOOL("issue_get")] });
      const args = argsOf(runId, arm);
      expect(args[args.indexOf("--allow-tools") + 1]).toBe([PLUGIN_TOOL("issue_get"), PLUGIN_TOOL("issue_list"), PLUGIN_TOOL("task_list")].join(","));
    }
  });

  test("grants in --allow-tools each gated built-in tool any case allows, beside tmb's, and no ungated one", async () => {
    write(path.join(skillDir, "evals", "case-a", "prompt.md"), "---\nallowed_tools: [Skill, Read, Bash, Glob, Grep, mcp__tmb__issue_list]\n---\n\nRun it.\n");
    write(path.join(skillDir, "evals", "case-b", "prompt.md"), "---\nallowed_tools:\n  - Write\n  - Edit\n  - Agent\n  - WebFetch\n  - Bash\n---\n\nWrite it.\n");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    for (const arm of ["with-skill", "without-skill"]) {
      const args = argsOf(runId, arm);
      expect(args[args.indexOf("--allow-tools") + 1]).toBe(["Bash", "Edit", "WebFetch", "Write", PLUGIN_TOOL("issue_list")].join(","));
    }
  });

  test("grants no built-in tool when no case allows a gated one", async () => {
    write(path.join(skillDir, "evals", "case-a", "prompt.md"), "---\nallowed_tools: [Skill, Read, Glob]\n---\n\nRead it.\n");
    write(path.join(skillDir, "evals", "case-b", "prompt.md"), "---\nmax_turns: 4\n---\n\nRead it.\n");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    expect(argsOf(runId, "with-skill")).not.toContain("--allow-tools");
  });

  test("starts the eval without the server's TMB_UNATTENDED or CLAUDE_PROJECT_DIR", async () => {
    process.env.TMB_UNATTENDED = "1";
    process.env.CLAUDE_PROJECT_DIR = project;
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    for (const arm of ["with-skill", "without-skill"]) {
      const env = readFileSync(path.join(runId, `${arm}.json.env`), "utf8").trimEnd().split("\n");
      expect(env).toEqual(["TMB_UNATTENDED=unset", "CLAUDE_PROJECT_DIR=unset"]);
    }
    // The server's own environment is left as it was.
    expect(process.env.TMB_UNATTENDED).toBe("1");
  });

  test("loads the skill without its evals/, while the eval still gets every case", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const skill = path.join(plugin(runId, "with-skill"), "skills", "demo");
    expect(existsSync(path.join(skill, "SKILL.md"))).toBe(true);
    expect(existsSync(path.join(skill, "evals"))).toBe(false);
    for (const arm of ["with-skill", "without-skill"]) {
      expect(argsOf(runId, arm)[2]).toBe(plugin(runId, arm));
      for (const name of ["case-a", "case-b"]) {
        for (const file of ["prompt.md", "case.yaml"]) expect(existsSync(path.join(plugin(runId, arm), "evals", name, file))).toBe(true);
      }
    }
  });

  test("runs the private entry's server when the project has one, without the fields Claude Code added", async () => {
    const savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude-config");
    try {
      const entry = serverEntry([fakeTmb, "--private"]);
      const repo = run("git", ["rev-parse", "--show-toplevel"], project).trim();
      write(path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json"), JSON.stringify({ projects: { [repo]: { mcpServers: { tmb: { type: "stdio", ...entry, env: {} } } } } }));
      const { runId } = await evaluator.start({ projectDir: project, skillDir });
      await settled(runId);
      expect(JSON.parse(readFileSync(path.join(plugin(runId, "with-skill"), ".mcp.json"), "utf8"))).toEqual({ mcpServers: { tmb: entry } });
    } finally {
      process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
    }
  });

  test("refuses a project whose .mcp.json does not register tmb's server", () => {
    writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: {} }));
    expect(() => evaluator.start({ projectDir: project, skillDir })).toThrow(/does not register the tmb tool server/);
  });

  test("refuses a project with no base branch set", () => {
    rmSync(path.join(project, ".tmb"), { recursive: true });
    const opened = openRecord({}, project);
    opened.store.close();
    expect(() => evaluator.start({ projectDir: project, skillDir })).toThrow(/base branch is not set; ask the planner to set it with settings_set, or set it in \.tmb\/config\.toml/);
  });
});

describe("the case scaffold", () => {
  function runScaffold(runId: string, caseName: string): { dir: string; calls: string[] } {
    const caseDir = path.join(plugin(runId, "with-skill"), "evals", caseName);
    const caseYaml = Bun.YAML.parse(readFileSync(path.join(caseDir, "case.yaml"), "utf8")) as { context: { scaffold_script: string } };
    const dir = mkdtempSync(path.join(root, "scaffold-"));
    run("bash", [path.join(caseDir, caseYaml.context.scaffold_script)], dir);
    const log = path.join(path.dirname(fakeTmb), "tmb-calls.log");
    return { dir, calls: readFileSync(log, "utf8").trimEnd().split("\n") };
  }

  test("builds a tmb init copy of the base-branch tree with the project's settings in its config.toml, then runs the case's own scaffold", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const caseYaml = readFileSync(path.join(plugin(runId, "with-skill"), "evals", "case-a", "case.yaml"), "utf8");
    expect(Bun.YAML.parse(caseYaml)).toEqual({ schema_version: "1.1", name: "case-a", expected_outcome: "Lists: the issues\n", context: { scaffold_script: "tmb-scaffold.sh" } });

    const { dir, calls } = runScaffold(runId, "case-a");
    expect(readFileSync(path.join(dir, "src", "app.ts"), "utf8")).toBe("export const app = 1;\n");
    expect(existsSync(path.join(dir, "untracked.txt"))).toBe(false);
    expect(run("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir).trim()).toBe("main");
    expect(run("git", ["status", "--porcelain"], dir).split("\n").filter((line) => line !== "" && !line.endsWith("placed-by-case"))).toEqual([]);
    // tmb is called once, for init; the settings come from the written config file, not a command.
    expect(calls).toEqual(["--flag init --host claude-code"]);
    const config = Bun.TOML.parse(readFileSync(path.join(dir, ".tmb", "config.toml"), "utf8")) as Record<string, unknown>;
    expect(config.base_branch).toBe("main");
    expect(config.checks).toEqual(["bun test", "bun run lint"]);
    expect(config.host_roles).toEqual({ "claude-code": "planner" });
    // init writes the copy's private tool server into a throwaway config, never the user's own.
    const configDir = readFileSync(path.join(path.dirname(fakeTmb), "tmb-config-dirs.log"), "utf8").trim();
    expect(configDir).toContain("tmb-claude.");
    expect(existsSync(configDir)).toBe(false);
    // The case's own scaffold runs without unattended mode.
    expect(readFileSync(path.join(dir, "placed-by-case"), "utf8")).toBe("unset\n");
  });

  test("writes the config with the engine's writer and runs no onboard and no unattended line", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const script = readFileSync(path.join(plugin(runId, "with-skill"), "evals", "case-a", "tmb-scaffold.sh"), "utf8");
    expect(script).not.toContain("onboard");
    expect(script).not.toContain("TMB_UNATTENDED");
    for (const line of ['claude-code = "planner"', 'base_branch = "main"', '"bun run lint"']) expect(script).toContain(line);
  });

  describe("in a workspace", () => {
    let workspace: string;
    let workspaceSkill: string;
    const REPOS = { "api": { base_branch: "main" }, "libs/ui": { base_branch: "trunk" }, "r[1]": { base_branch: "main" }, "-dash": { base_branch: "main" }, "fixtures": { git: false as const } };

    function gitRepo(dir: string, branch: string, file: string): void {
      mkdirSync(dir, { recursive: true });
      run("git", ["init", "-q", "-b", branch], dir);
      write(path.join(dir, file), `${file} on ${branch}\n`);
      run("git", ["add", "-A"], dir);
      run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init"], dir);
    }

    function record(repos: Record<string, unknown>): void {
      const opened = openRecord({}, workspace);
      opened.set("repos", repos);
      opened.store.close();
    }

    beforeEach(() => {
      workspace = path.join(root, "workspace");
      mkdirSync(workspace);
      gitRepo(path.join(workspace, "api"), "main", "server.ts");
      gitRepo(path.join(workspace, "libs", "ui"), "trunk", "button.ts");
      write(path.join(workspace, "api", "uncommitted.txt"), "not on main\n");
      write(path.join(workspace, "fixtures", "data.json"), "{}\n");
      write(path.join(workspace, "node_modules", "dep", "index.js"), "\n");
      write(path.join(workspace, "README.md"), "the workspace\n");
      write(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: serverEntry([fakeTmb, "--flag"]), other: { command: "other-server", env: { TOKEN: "secret" }, headers: { Authorization: "secret" } } } }));
      gitRepo(path.join(workspace, "r[1]"), "main", "glob.ts");
      write(path.join(workspace, "r[1]", "uncommitted.txt"), "not on main\n");
      gitRepo(path.join(workspace, "-dash"), "main", "dash.ts");
      write(path.join(workspace, "-dash", "uncommitted.txt"), "not on main\n");
      write(path.join(workspace, ".env"), "TOKEN=secret\n");
      write(path.join(workspace, ".env.local"), "TOKEN=secret\n");
      write(path.join(workspace, "fixtures-root", ".env.test"), "TOKEN=secret\n");
      write(path.join(workspace, "fixtures-root", "kept.txt"), "kept\n");
      write(path.join(workspace, ".claude", "settings.local.json"), "{}\n");
      write(path.join(workspace, ".claude", "hooks", "h.sh"), "echo hook\n");
      write(path.join(workspace, ".claude", "worktrees", "x", "file"), "\n");
      write(path.join(workspace, "nested", ".tmb", "record"), "\n");
      workspaceSkill = path.join(workspace, ".claude", "skills", "demo");
      write(path.join(workspaceSkill, "SKILL.md"), "---\nname: demo\ndescription: A demo skill.\n---\n\nBody\n");
      write(path.join(workspaceSkill, "evals", "case-a", "prompt.md"), "---\nallowed_tools: [Read]\n---\n\nRead.\n");
      write(path.join(workspace, ".claude", "skills", "sibling", "SKILL.md"), "---\nname: sibling\ndescription: Another skill.\n---\n\nBody\n");
      record(REPOS);
    });

    test("copies the root's own files and each managed repo's base-branch tree as a git repo, with the workspace's repos in the config", async () => {
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      await settled(runId);
      const { dir, calls } = runScaffold(runId, "case-a");

      expect(readFileSync(path.join(dir, "api", "server.ts"), "utf8")).toBe("server.ts on main\n");
      expect(readFileSync(path.join(dir, "libs", "ui", "button.ts"), "utf8")).toBe("button.ts on trunk\n");
      expect(existsSync(path.join(dir, "api", "uncommitted.txt"))).toBe(false);
      expect(run("git", ["rev-parse", "--abbrev-ref", "HEAD"], path.join(dir, "api")).trim()).toBe("main");
      expect(run("git", ["rev-parse", "--abbrev-ref", "HEAD"], path.join(dir, "libs", "ui")).trim()).toBe("trunk");
      for (const repo of ["api", path.join("libs", "ui")]) {
        expect(statSync(path.join(dir, repo, ".git")).isDirectory()).toBe(true);
        expect(run("git", ["status", "--porcelain"], path.join(dir, repo))).toBe("");
      }

      expect(readdirSync(path.join(dir, ".claude", "skills")).sort()).toEqual(["demo", "sibling"]);
      expect(readFileSync(path.join(dir, "README.md"), "utf8")).toBe("the workspace\n");
      expect(existsSync(path.join(dir, ".mcp.json"))).toBe(true);
      expect(existsSync(path.join(dir, "fixtures"))).toBe(false);
      expect(existsSync(path.join(dir, "node_modules"))).toBe(false);
      // The root's record is not copied: only the config the scaffold writes after init.
      expect(readdirSync(path.join(dir, ".tmb"))).toEqual(["config.toml"]);
      expect(existsSync(path.join(dir, "nested", ".tmb"))).toBe(false);

      expect(calls).toEqual(["--flag init --host claude-code"]);
      const config = Bun.TOML.parse(readFileSync(path.join(dir, ".tmb", "config.toml"), "utf8")) as Record<string, unknown>;
      expect(config.repos).toEqual(REPOS);
      expect(config.host_roles).toEqual({ "claude-code": "planner" });
      expect(config.base_branch).toBeUndefined();
    });

    test("leaves out env files, local Claude settings, hooks and worktrees, and the .mcp.json servers' env and headers", async () => {
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      await settled(runId);
      const { dir } = runScaffold(runId, "case-a");

      for (const excluded of [".env", ".env.local", path.join("fixtures-root", ".env.test"), path.join(".claude", "settings.local.json"), path.join(".claude", "hooks"), path.join(".claude", "worktrees")]) {
        expect(existsSync(path.join(dir, excluded))).toBe(false);
      }
      expect(readFileSync(path.join(dir, "fixtures-root", "kept.txt"), "utf8")).toBe("kept\n");
      const mcpJson = readFileSync(path.join(dir, ".mcp.json"), "utf8");
      expect(mcpJson).not.toContain("secret");
      const servers = (JSON.parse(mcpJson) as { mcpServers: Record<string, Record<string, unknown>> }).mcpServers;
      expect(Object.keys(servers).sort()).toEqual(["other", "tmb"]);
      expect(servers.tmb).toEqual(serverEntry([fakeTmb, "--flag"]) as Record<string, unknown>);
      expect(servers.other).toEqual({ command: "other-server" });
    });

    test("copies a repo whose name holds glob characters or starts with - as its base-branch tree alone", async () => {
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      await settled(runId);
      const { dir } = runScaffold(runId, "case-a");

      expect(readdirSync(path.join(dir, "r[1]")).sort()).toEqual([".git", "glob.ts"]);
      expect(readdirSync(path.join(dir, "-dash")).sort()).toEqual([".git", "dash.ts"]);
      expect(run("git", ["status", "--porcelain"], path.join(dir, "r[1]"))).toBe("");
      expect(run("git", ["status", "--porcelain"], path.join(dir, "-dash"))).toBe("");
    });

    test("stops with a non-zero exit when a repo's base branch is missing", async () => {
      gitRepo(path.join(workspace, "stale"), "main", "stale.ts");
      record({ api: { base_branch: "main" }, stale: { base_branch: "gone" } });
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      await settled(runId);
      const caseDir = path.join(plugin(runId, "with-skill"), "evals", "case-a");
      const dir = mkdtempSync(path.join(root, "scaffold-"));
      const result = spawnSync("bash", [path.join(caseDir, "tmb-scaffold.sh")], { cwd: dir, encoding: "utf8", timeout: 20_000 });
      expect(result.status).not.toBe(0);
      expect(existsSync(path.join(dir, "stale", ".git"))).toBe(false);
    });

    test("refuses a managed repo with no base branch, naming it", () => {
      // A write refuses such a policy; a record from before config files holds it in its rows alone.
      const opened = openRecord({}, workspace);
      opened.store.recordSettingChange(HUMAN, { key: "repos", oldValue: JSON.stringify(REPOS), newValue: JSON.stringify({ ...REPOS, "libs/ui": {} }), how: null });
      opened.store.close();
      // Without the marker the missing file reads as one that never existed, as in such a record.
      const db = new Database(path.join(workspace, ".tmb", "trajectory.db"));
      db.query("DELETE FROM meta WHERE key = 'config_file_written'").run();
      db.close();
      rmSync(path.join(workspace, ".tmb", "config.toml"));
      expect(() => evaluator.start({ projectDir: workspace, skillDir: workspaceSkill })).toThrow(/the workspace repo libs\/ui has no base branch set; ask the planner to set it with settings_set/);
    });

    test("does not refuse for the root's own missing base branch", async () => {
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      expect((await settled(runId)).state).toBe("done");
    });
  });

  test("a case with no scaffold of its own gets tmb's alone", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const { dir, calls } = runScaffold(runId, "case-b");
    expect(existsSync(path.join(dir, "src", "app.ts"))).toBe(true);
    expect(calls).toHaveLength(1);
    expect(existsSync(path.join(dir, "placed-by-case"))).toBe(false);
  });
});

describe("read", () => {
  test("is running while an arm runs, then done with both arms' scores, the deltas and the report path", async () => {
    process.env.FAKE_MODE = "wait";
    process.env.FAKE_RELEASE = path.join(root, "release");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const running = await evaluator.read(runId);
    expect(running.state).toBe("running");
    if (running.state === "running") expect(Number.isNaN(Date.parse(running.startedAt))).toBe(false);

    write(process.env.FAKE_RELEASE, "");
    const done = await settled(runId);
    expect(done).toEqual({
      state: "done",
      cases: [
        { name: "case-a", withSkill: 1, withoutSkill: 0, delta: 1 },
        { name: "case-b", withSkill: 1, withoutSkill: 0.5, delta: 0.5 },
      ],
      withSkill: 1,
      withoutSkill: 0.25,
      delta: 0.75,
      reportPath: path.join(runId, "with-skill", "report.html"),
    });
  });

  test("is failed with the eval's error output when an arm exits non-zero with no result", async () => {
    process.env.FAKE_MODE = "fail";
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const failed = await settled(runId);
    expect(failed.state).toBe("failed");
    if (failed.state === "failed") {
      expect(failed.error).toContain("exited with 3");
      expect(failed.error).toContain("eval: the plugin failed to load");
    }
  });

  test("is failed for an id that is no run", async () => {
    const state = await evaluator.read(path.join(root, "nowhere"));
    expect(state.state).toBe("failed");
  });
});

describe("lastScores", () => {
  const start = async (dir = skillDir) => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir: dir });
    await settled(runId);
    return runId;
  };

  test("is none before a run, then the newest run's that ended with scores, with the hash of the files it ran on", async () => {
    expect(evaluator.lastScores!(project, "demo")).toBeNull();
    await start();
    const sha256 = filesHashOf(skillDir);
    expect(evaluator.lastScores!(project, "demo")).toEqual({ startedAt: expect.any(String), withSkill: 1, withoutSkill: 0.25, sha256 });
    write(path.join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: Changed.\n---\n");
    process.env.FAKE_MODE = "fail";
    await start();
    expect(evaluator.lastScores!(project, "demo")!.sha256).toBe(sha256);
    expect(evaluator.lastScores!(project, "other")).toBeNull();
  });

  test("has no hash for a run an older build recorded", async () => {
    const runId = await start();
    const file = path.join(runId, "run.json");
    const { sha256: _sha256, ...older } = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify(older));
    expect(evaluator.lastScores!(project, "demo")).toMatchObject({ withSkill: 1, sha256: null });
  });
});
