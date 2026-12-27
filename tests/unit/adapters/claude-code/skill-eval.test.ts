import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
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
const ENV = ["PATH", "GIT_CONFIG_GLOBAL", "FAKE_MODE", "FAKE_CASE", "FAKE_RELEASE", "FAKE_SCAFFOLDS", "TMB_UNATTENDED", "CLAUDE_PROJECT_DIR"] as const;
const savedEnv = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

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

// A fake `claude`: records its arguments next to the --json file, then evaluates each case whose name the
// --case glob matches, as the real one does. By FAKE_MODE it fails, or first waits for the file FAKE_RELEASE or
// FAKE_RELEASE.<case>; FAKE_CASE limits that to one case. It runs a case's scaffold in FAKE_SCAFFOLDS/<arm>.<case>
// when that is set. A case scores 1 in a plugin with a skills/ folder; in one without, 0.5, and case-a 0.
const FAKE_CLAUDE = `#!/usr/bin/env bash
json=""; glob=""; prev=""
for arg in "$@"; do
  [ "$prev" = "--json" ] && json="$arg"
  [ "$prev" = "--case" ] && glob="$arg"
  prev="$arg"
done
printf '%s\\n' "$@" > "$json.args"
printf '%s\\n' "TMB_UNATTENDED=\${TMB_UNATTENDED-unset}" "CLAUDE_PROJECT_DIR=\${CLAUDE_PROJECT_DIR-unset}" > "$json.env"
plugin="$3"
results=""
for file in "$plugin"/evals/*/case.yaml; do
  name="$(sed -n 's/^name: *//p' "$file" | tr -d '"')"
  [[ "$name" == $glob ]] || continue
  case "\${FAKE_CASE:-$name}:\${FAKE_MODE:-ok}" in
    "$name:fail") echo "eval: the plugin failed to load" >&2; exit 3 ;;
    "$name:wait") while [ ! -e "$FAKE_RELEASE" ] && [ ! -e "$FAKE_RELEASE.$name" ]; do sleep 0.02; done ;;
  esac
  if [ -n "\${FAKE_SCAFFOLDS:-}" ]; then
    dir="$FAKE_SCAFFOLDS/$(basename "$plugin").$name"
    mkdir -p "$dir"
    (cd "$dir" && bash "$(dirname "$file")/tmb-scaffold.sh") >&2 || exit 4
  fi
  if [ -d "$plugin/skills" ]; then score=1; elif [ "$name" = case-a ]; then score=0; else score=0.5; fi
  results="$results\${results:+,}{\\"name\\":\\"$name\\",\\"aggregates\\":{\\"score\\":$score}}"
done
printf '{"cases":[%s],"aggregates":{"overallScore":0}}' "$results" > "$json"
exit 1
`;

// A fake tmb: records each call's folder and arguments, one call per line, after TMB_UNATTENDED when it is set.
const FAKE_TMB = `#!/usr/bin/env bash
echo "$(basename "$PWD") \${TMB_UNATTENDED+TMB_UNATTENDED=$TMB_UNATTENDED }$*" >> "$(dirname "$0")/tmb-calls.log"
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
  for (const name of ["FAKE_MODE", "FAKE_CASE", "FAKE_RELEASE", "FAKE_SCAFFOLDS"]) delete process.env[name];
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

async function until(isTrue: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 400; tries++) {
    if (await isTrue()) return;
    await Bun.sleep(25);
  }
  throw new Error("it never came true");
}

const plugin = (runId: string, arm: string) => path.join(runId, "plugins", arm);
const caseDirOf = (runId: string, arm: string, place: number) => path.join(runId, arm, String(place));
const argsOf = (runId: string, arm: string, place = 1) => readFileSync(path.join(caseDirOf(runId, arm, place), "result.json.args"), "utf8").trimEnd().split("\n");

describe("start", () => {
  test("builds two plugins of one name with tmb's server, one with the skill, and evaluates each case in each with the fixed flags", async () => {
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
      expect(readdirSync(path.join(runId, arm)).sort()).toEqual(["1", "2"]);
      for (const [place, name] of [[1, "case-a"], [2, "case-b"]] as const) {
        const args = argsOf(runId, arm, place);
        const dir = caseDirOf(runId, arm, place);
        expect(args.slice(0, 3)).toEqual(["plugin", "eval", plugin(runId, arm)]);
        for (const flag of ["--scaffold", "--no-publish", "--trust-plugin"]) expect(args).toContain(flag);
        const values = { "--case": name, "--ablation": "none", "--mocks": "off", "--json": path.join(dir, "result.json"), "--output-dir": path.join(dir, "output"), "--runs": "2", "--model": "haiku" };
        for (const [flag, value] of Object.entries(values)) expect(args[args.indexOf(flag) + 1]).toBe(value);
      }
    }
  });

  test("evaluates each case alone when names hold glob characters or repeat, and reports the names as given", async () => {
    write(path.join(skillDir, "evals", "case-a", "case.yaml"), 'schema_version: "1.1"\nname: "case-?"\n');
    write(path.join(skillDir, "evals", "case-c", "case.yaml"), 'schema_version: "1.1"\nname: case-b\n');
    write(path.join(skillDir, "evals", "case-c", "prompt.md"), "Read.\n");
    write(path.join(skillDir, "evals", "case-d", "case.yaml"), 'schema_version: "1.1"\nname: case-d\n');
    // The eval takes the name of prompt.md's settings block first.
    write(path.join(skillDir, "evals", "case-d", "prompt.md"), "---\nname: '*'\nmax_turns: 4\n---\n\nRead.\n");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const done = await settled(runId);
    expect(done.state === "done" && done.cases.map(({ name }) => name)).toEqual(["case-?", "case-b", "case-b", "*"]);
    const selectors = [1, 2, 3, 4].map((place) => argsOf(runId, "with-skill", place)).map((args) => args[args.indexOf("--case") + 1]!);
    expect(new Set(selectors).size).toBe(4);
    for (const selector of selectors) expect(selector).toMatch(/^case-\w+$/);
    const prompt = readFileSync(path.join(plugin(runId, "with-skill"), "evals", "case-d", "prompt.md"), "utf8");
    expect(Bun.YAML.parse(prompt.split("---")[1]!)).toEqual({ name: selectors[3], max_turns: 4 });
    expect(prompt).toEndWith("\n---\n\nRead.\n");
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
      const env = readFileSync(path.join(caseDirOf(runId, arm, 1), "result.json.env"), "utf8").trimEnd().split("\n");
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
  beforeEach(() => {
    process.env.FAKE_SCAFFOLDS = path.join(root, "scaffolds");
  });

  /** The folder a case's scaffold filled while its evaluation ran, and the tmb calls made in it. */
  function scaffolded(caseName: string, arm = "with-skill"): { dir: string; calls: string[] } {
    const folder = `${arm}.${caseName}`;
    const log = readFileSync(path.join(path.dirname(fakeTmb), "tmb-calls.log"), "utf8").trimEnd().split("\n");
    return { dir: path.join(process.env.FAKE_SCAFFOLDS!, folder), calls: log.filter((line) => line.startsWith(`${folder} `)).map((line) => line.slice(folder.length + 1)) };
  }

  test("builds a tmb init copy of the base-branch tree with the project's settings in its config.toml, then runs the case's own scaffold", async () => {
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await settled(runId);
    const caseYaml = readFileSync(path.join(plugin(runId, "with-skill"), "evals", "case-a", "case.yaml"), "utf8");
    expect(Bun.YAML.parse(caseYaml)).toEqual({ schema_version: "1.1", name: "case-a", expected_outcome: "Lists: the issues\n", context: { scaffold_script: "tmb-scaffold.sh" } });

    const { dir, calls } = scaffolded("case-a");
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
    const configDirs = readFileSync(path.join(path.dirname(fakeTmb), "tmb-config-dirs.log"), "utf8").trim().split("\n");
    expect(configDirs).toHaveLength(4);
    for (const configDir of configDirs) {
      expect(configDir).toContain("tmb-claude.");
      expect(existsSync(configDir)).toBe(false);
    }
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

  test("gives every case the one copy made at the run's start, unchanged by a case that edits its own, and deletes it at the end", async () => {
    write(path.join(skillDir, "evals", "case-a", "place-files.sh"), "#!/usr/bin/env bash\nset -eu\necho edited > src/app.ts\ngit add -A\ngit -c user.name=t -c user.email=t@t commit -qm edit\n", 0o755);
    process.env.FAKE_MODE = "wait";
    process.env.FAKE_RELEASE = path.join(root, "release");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    await until(() => existsSync(caseDirOf(runId, "with-skill", 1)));
    expect(readdirSync(path.join(runId, "copy")).sort()).toEqual([".git", ".gitignore", "src"]);
    // The base branch moves on after the copy was made: a copy made per case would hold this commit.
    write(path.join(project, "src", "later.ts"), "\n");
    run("git", ["add", "src"], project);
    run("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "later"], project);
    write(process.env.FAKE_RELEASE, "");
    expect((await settled(runId)).state).toBe("done");
    for (const arm of ["with-skill", "without-skill"]) {
      expect(readFileSync(path.join(scaffolded("case-a", arm).dir, "src", "app.ts"), "utf8")).toBe("edited\n");
      const { dir } = scaffolded("case-b", arm);
      expect(readFileSync(path.join(dir, "src", "app.ts"), "utf8")).toBe("export const app = 1;\n");
      expect(readdirSync(path.join(dir, "src"))).toEqual(["app.ts"]);
      expect(run("git", ["rev-list", "--count", "HEAD"], dir).trim()).toBe("1");
    }
    expect(existsSync(path.join(runId, "copy"))).toBe(false);
  });

  test("deletes the shared copy when a case's scaffold fails, and fails the run with its output", async () => {
    write(path.join(skillDir, "evals", "case-a", "place-files.sh"), "echo no such fixture >&2\nexit 9\n", 0o755);
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const failed = await settled(runId);
    expect(failed.state === "failed" && failed.error).toContain("no such fixture");
    expect(existsSync(path.join(runId, "copy"))).toBe(false);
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
      const { dir, calls } = scaffolded("case-a");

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
      const { dir } = scaffolded("case-a");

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
      const { dir } = scaffolded("case-a");

      expect(readdirSync(path.join(dir, "r[1]")).sort()).toEqual([".git", "glob.ts"]);
      expect(readdirSync(path.join(dir, "-dash")).sort()).toEqual([".git", "dash.ts"]);
      expect(run("git", ["status", "--porcelain"], path.join(dir, "r[1]"))).toBe("");
      expect(run("git", ["status", "--porcelain"], path.join(dir, "-dash"))).toBe("");
    });

    test("of a root git does not track, copies the text files up to 1 MB and what the project gives each host, and no state a host or a tool keeps", async () => {
      const MB = 1024 * 1024;
      const kept = ["empty.txt", "exactly-1-mb.txt", "docs/guide.md", ".claude/rules/r.md", ".claude/agents/a.md", ".claude/commands/c.md", ".claude/output-styles/o.md", ".claude/settings.json", ".claude/CLAUDE.md", ".codex/config.toml", ".codex/agents/a.toml", ".agents/skills/s/SKILL.md", ".gemini/settings.json", "nested/.claude/skills/n/SKILL.md"];
      const left = [".claude/cache/c.json", ".claude/old-tool/state.txt", ".codex/sessions/s.jsonl", ".codex/log/l.log", ".agents/history.txt", ".gemini/antigravity/brain/b.md", "nested/.claude/projects/p.jsonl", ".claude/skills/s/node_modules/d/index.js"];
      for (const file of [...kept, ...left]) write(path.join(workspace, file), file === "empty.txt" ? "" : `${file}\n`);
      writeFileSync(path.join(workspace, "exactly-1-mb.txt"), "a".repeat(MB));
      writeFileSync(path.join(workspace, "over-1-mb.txt"), "a".repeat(MB + 1));
      writeFileSync(path.join(workspace, "large.bin"), Buffer.alloc(2 * MB));
      writeFileSync(path.join(workspace, "small.bin"), Buffer.from([1, 0, 2]));
      symlinkSync("README.md", path.join(workspace, "AGENTS.md"));
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      expect((await settled(runId)).state).toBe("done");
      const { dir } = scaffolded("case-a");
      expect(kept.filter((file) => !existsSync(path.join(dir, file)))).toEqual([]);
      expect([...left, "over-1-mb.txt", "large.bin", "small.bin"].filter((file) => existsSync(path.join(dir, file)))).toEqual([]);
      expect(readlinkSync(path.join(dir, "AGENTS.md"))).toBe("README.md");
      expect(readFileSync(path.join(dir, "api", "server.ts"), "utf8")).toBe("server.ts on main\n");
    });

    test("of a root git tracks, copies the tracked files as they are on disk, of any size and kind, without env files and host state", async () => {
      write(path.join(workspace, ".gitignore"), "/api/\n/libs/\n/r*/\n/-dash/\nnode_modules/\n.tmb/\n.mcp.json\n");
      writeFileSync(path.join(workspace, "logo.bin"), Buffer.alloc(1024 * 1024 + 1));
      for (const file of ["deleted.txt", "-C", ".codex/sessions/s.jsonl", ".claude/rules/r.md"]) write(path.join(workspace, file), "tracked\n");
      run("git", ["init", "-q", "-b", "main"], workspace);
      run("git", ["add", "-A", "-f", ".env"], workspace);
      run("git", ["add", "-A"], workspace);
      write(path.join(workspace, "README.md"), "edited on disk\n");
      write(path.join(workspace, "untracked.txt"), "\n");
      rmSync(path.join(workspace, "deleted.txt"));
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      expect((await settled(runId)).state).toBe("done");
      const { dir } = scaffolded("case-a");
      expect(readFileSync(path.join(dir, "README.md"), "utf8")).toBe("edited on disk\n");
      for (const file of ["logo.bin", "-C", ".claude/rules/r.md", ".claude/skills/demo/SKILL.md", "api/server.ts", "fixtures-root/kept.txt"]) expect(existsSync(path.join(dir, file))).toBe(true);
      for (const file of ["untracked.txt", "deleted.txt", ".env", ".mcp.json", ".codex", "fixtures", ".git", ".claude/settings.local.json", ".claude/hooks"]) expect(existsSync(path.join(dir, file))).toBe(false);
    });

    test("fails the run with the reason when the shared copy cannot be built, and starts no case", async () => {
      gitRepo(path.join(workspace, "stale"), "main", "stale.ts");
      record({ api: { base_branch: "main" }, stale: { base_branch: "gone" } });
      const { runId } = await evaluator.start({ projectDir: workspace, skillDir: workspaceSkill });
      const failed = await settled(runId);
      expect(failed.state === "failed" && failed.error).toMatch(/copy of the project could not be built, so no case ran:\n[^]*gone/);
      expect(existsSync(path.join(runId, "copy"))).toBe(false);
      expect(existsSync(path.join(runId, "with-skill"))).toBe(false);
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
    const { dir, calls } = scaffolded("case-b");
    expect(existsSync(path.join(dir, "src", "app.ts"))).toBe(true);
    expect(calls).toHaveLength(1);
    expect(existsSync(path.join(dir, "placed-by-case"))).toBe(false);
  });
});

describe("read", () => {
  test("is running with each case that ended in both arms, then done with both arms' scores, the deltas and the report path", async () => {
    process.env.FAKE_MODE = "wait";
    process.env.FAKE_RELEASE = path.join(root, "release");
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const running = await evaluator.read(runId);
    expect(running).toEqual({ state: "running", startedAt: expect.any(String), cases: [], caseCount: 2 });
    if (running.state === "running") expect(Number.isNaN(Date.parse(running.startedAt))).toBe(false);

    const caseA = { name: "case-a", withSkill: 1, withoutSkill: 0, delta: 1 };
    write(`${process.env.FAKE_RELEASE}.case-a`, "");
    await until(async () => {
      const state = await evaluator.read(runId);
      return state.state !== "running" || state.cases.length > 0;
    });
    expect(await evaluator.read(runId)).toMatchObject({ state: "running", cases: [caseA], caseCount: 2 });

    write(process.env.FAKE_RELEASE, "");
    expect(await settled(runId)).toEqual({
      state: "done",
      cases: [caseA, { name: "case-b", withSkill: 1, withoutSkill: 0.5, delta: 0.5 }],
      withSkill: 1,
      withoutSkill: 0.25,
      delta: 0.75,
      reportPath: path.join(runId, "report.html"),
    });
    const page = readFileSync(path.join(runId, "report.html"), "utf8");
    for (const arm of ["with-skill", "without-skill"]) {
      for (const place of [1, 2]) {
        const args = argsOf(runId, arm, place);
        expect(page).toContain(`href="${path.relative(runId, args[args.indexOf("--report") + 1]!)}"`);
      }
    }
  });

  test("is failed when a case's eval exits with no result, naming the case, with its error output and the other cases' scores", async () => {
    process.env.FAKE_MODE = "fail";
    process.env.FAKE_CASE = "case-a";
    const { runId } = await evaluator.start({ projectDir: project, skillDir });
    const failed = await settled(runId);
    expect(failed).toEqual({ state: "failed", error: expect.any(String), cases: [{ name: "case-b", withSkill: 1, withoutSkill: 0.5, delta: 0.5 }] });
    if (failed.state === "failed") {
      expect(failed.error).toContain('case "case-a" with-skill: exited with 3');
      expect(failed.error).toContain('case "case-a" without-skill: exited with 3');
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

  test("reads a run an older build recorded, which evaluated an arm's cases with one command", async () => {
    const runId = path.join(project, ".tmb", "skill-evals", "20260102T030405000Z-abcdef");
    write(path.join(runId, "run.json"), JSON.stringify({ startedAt: "2026-01-02T03:04:05.000Z", skill: skillDir, arms: ["with-skill", "without-skill"] }));
    write(path.join(runId, "plugins", "with-skill", "evals", "case-a", "prompt.md"), "Read.\n");
    expect(await evaluator.read(runId)).toEqual({ state: "running", startedAt: "2026-01-02T03:04:05.000Z", cases: [], caseCount: 1 });
    for (const [arm, score] of [["with-skill", 0.9], ["without-skill", 0.5]] as const) {
      write(path.join(runId, `${arm}.json`), JSON.stringify({ cases: [{ name: "case-a", aggregates: { score } }], aggregates: { overallScore: score } }));
      write(path.join(runId, `${arm}.exit`), "0\n");
    }
    expect(await evaluator.read(runId)).toMatchObject({ state: "done", cases: [{ name: "case-a", delta: 0.4 }], reportPath: path.join(runId, "with-skill", "report.html") });
    expect(evaluator.lastScores!(project, "demo")).toEqual({ startedAt: "2026-01-02T03:04:05.000Z", withSkill: 0.9, withoutSkill: 0.5, sha256: null });
  });
});
