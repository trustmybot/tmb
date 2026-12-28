// The Antigravity adapter as the command line sees it: detect, setup and remove of the tool server in
// .agents/mcp_config.json, tmb's hook set in .agents/hooks.json, the agent files in .agents/agents, the
// skills in .agents/skills, the Human's step, its limits and its place in the registry as a supported host.
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, AntigravityAdapter } from "../../../../src/adapters/antigravity/index.ts";
import { excludeLines, statusLines } from "../../../lib/git.ts";
import { SANDBOX_NOTE } from "../../../../src/adapters/antigravity/host.ts";
import { agentFileText, agentModel, agentTools } from "../../../../src/adapters/antigravity/role-files.ts";
import { withChecksum } from "../../../../src/adapters/common/index.ts";
import { adapterById, HOST_ADAPTERS, SUPPORTED_HOST_IDS } from "../../../../src/adapters/index.ts";
import type { SubagentRole } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord } from "../../../lib/record.ts";
import { referenceFiles } from "../skill-reference-fixtures.ts";

setDefaultTimeout(30_000);

const COMMAND = ["/opt/tmb/bin/tmb"];
const MARKER = "# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.";

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-antigravity-adapter-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const configFile = () => path.join(dir, ".agents", "mcp_config.json");
const agentFile = (name: string) => path.join(dir, ".agents", "agents", `${name}.md`);
const skillFile = (name: string) => path.join(dir, ".agents", "skills", name, "SKILL.md");
const readConfig = () => JSON.parse(readFileSync(configFile(), "utf8")) as Record<string, unknown>;
const hooksFile = () => path.join(dir, ".agents", "hooks.json");
const readHooks = () => JSON.parse(readFileSync(hooksFile(), "utf8")) as Record<string, unknown>;
const HUMAN_HOOKS = { mine: { SessionStart: [{ type: "command", command: "echo mine" }], Stop: [{ type: "command", command: "echo done" }] } };
const hookLine = (name: string) => `"${COMMAND[0]}" hook --host antigravity ${name}`;
const TMB_HOOKS = {
  SessionStart: [{ type: "command", command: hookLine("session-start") }],
  PreInvocation: [{ type: "command", command: hookLine("pre-invocation") }],
  PreToolUse: [{ matcher: "invoke_subagent|define_subagent|edit_file|write_file|call_mcp_tool", hooks: [{ type: "command", command: hookLine("pre-tool-use") }] }],
  PostToolUse: [{ matcher: "invoke_subagent", hooks: [{ type: "command", command: hookLine("post-tool-use") }] }],
  Stop: [{ type: "command", command: hookLine("stop") }],
};

/** An agent file's frontmatter, parsed, and its body. */
function agentParts(text: string): { frontmatter: Record<string, unknown>; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (match === null) throw new Error(`no frontmatter in ${text.slice(0, 80)}`);
  return { frontmatter: Bun.YAML.parse(match[1]!) as Record<string, unknown>, body: match[2]! };
}

/** tmb's skills, by their folders in the repository. */
const SKILL_NAMES = readdirSync(path.join(REPO_ROOT, "prompts", "skills")).sort();

/** The worker and the reviewer, made up as far as their role files need: each runs commands, as the shipped ones do. */
const ROLES: SubagentRole[] = ["worker", "reviewer"].map((name) => ({ name, description: `The ${name}.`, prompt: `You are the ${name}.\n`, capabilities: ["read-files", "run-commands"], model: "opus", effort: "medium" }));

const role = (extra: Partial<SubagentRole> = {}): SubagentRole => ({ name: "helper", description: "Helps: with \"quotes\".", prompt: "Help.\n", capabilities: ["read-files"], ...extra });

/** Every file under the project with its bytes, the record's folder left out. */
function snapshot(project: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const full = path.join(folder, name);
      if (path.relative(project, full) === ".tmb") continue;
      if (statSync(full).isDirectory()) walk(full);
      else files[path.relative(project, full)] = readFileSync(full, "utf8");
    }
  };
  walk(project);
  return files;
}

describe.skipIf(process.platform === "win32")("detect", () => {
  test("reports the version when agy runs, and nothing on a path without it", () => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "agy"), `#!/bin/sh\n[ "$1" = "--version" ] || exit 9\necho 'agy 1.6.1'\n`);
    chmodSync(path.join(bin, "agy"), 0o755);
    expect(adapter.detect(bin)).toEqual({ installed: true, version: "1.6.1" });
    expect(adapter.detect(dir)).toEqual({ installed: false });
  });
});

describe("the tool server", () => {
  test("setup on an empty project writes .agents/mcp_config.json with mcpServers.tmb, and a second setup changes nothing", () => {
    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toContain("Created .agents/mcp_config.json with the tmb tool server.");
    expect(readConfig()).toEqual({ mcpServers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: 3600 } } });
    expect(adapter.wiredCommand(dir)).toEqual(COMMAND);

    const after = snapshot(dir);
    expect(adapter.setup(dir, COMMAND)).toContain(".agents/mcp_config.json already registers the tmb tool server; nothing to add.");
    expect(snapshot(dir)).toEqual(after);
  });

  test("setup gives an entry without cwd, or with a stale one, the project folder, and keeps the Human's servers", () => {
    const mine = { command: "my-server", cwd: "/elsewhere" };
    const older = { command: COMMAND[0], args: ["mcp", "--host", "antigravity"] };
    mkdirSync(path.join(dir, ".agents"));
    for (const tmb of [older, { ...older, cwd: "/moved/from" }]) {
      writeFileSync(configFile(), JSON.stringify({ mcpServers: { mine, tmb } }));
      expect(adapter.wiredCommand(dir)).toEqual(COMMAND);
      expect(adapter.setup(dir, COMMAND)).toContain("Registered the tmb tool server in .agents/mcp_config.json.");
      expect(readConfig()).toEqual({ mcpServers: { mine, tmb: { ...older, cwd: dir, timeoutSeconds: 3600 } } });
      expect(adapter.wiredCommand(dir)).toEqual(COMMAND);
    }
  });

  test("the entry's cwd is absolute when setup gets a relative project folder", () => {
    adapter.setup(path.relative(process.cwd(), dir), COMMAND);
    expect(readConfig()).toMatchObject({ mcpServers: { tmb: { cwd: dir } } });
  });

  test("remove on a project setup made from nothing deletes exactly what setup created", () => {
    adapter.setup(dir, COMMAND);
    const lines = adapter.remove(dir);
    expect(lines).toContain("Removed the tmb tool server and the now-empty .agents/mcp_config.json.");
    expect(lines).toContain("Removed the now-empty .agents/ tmb created.");
    expect(lines.some((line) => line.startsWith("Kept the record at"))).toBe(true);
    expect(snapshot(dir)).toEqual({});
    expect(existsSync(path.join(dir, ".tmb", "antigravity-created.json"))).toBe(false);
    expect(adapter.ownFiles(dir)).toEqual([]);
  });

  test("setup keeps a server the Human has, and remove takes out only tmb's, giving back their files", () => {
    mkdirSync(path.join(dir, ".agents"));
    writeFileSync(configFile(), JSON.stringify({ mcpServers: { mine: { command: "my-server", args: ["--x"] } } }, null, 2) + "\n");
    const before = snapshot(dir);

    expect(adapter.setup(dir, COMMAND)).toContain("Registered the tmb tool server in .agents/mcp_config.json.");
    expect(readConfig()).toEqual({ mcpServers: { mine: { command: "my-server", args: ["--x"] }, tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: 3600 } } });
    expect(adapter.ownFiles(dir)).toEqual(expect.arrayContaining([".agents/agents/worker.md", ".agents/skills/tmb-software-planning/SKILL.md", ".agents/mcp_config.json"]));

    const lines = adapter.remove(dir);
    expect(lines).toContain("Removed the tmb tool server from .agents/mcp_config.json.");
    expect(lines).not.toContain("Removed the now-empty .agents/ tmb created.");
    expect(snapshot(dir)).toEqual(before);
    expect(readConfig()).toEqual({ mcpServers: { mine: { command: "my-server", args: ["--x"] } } });
  });

  test("a server the Human added after setup stays, with the file tmb created", () => {
    adapter.setup(dir, COMMAND);
    const config = readConfig() as { mcpServers: Record<string, unknown> };
    writeFileSync(configFile(), JSON.stringify({ mcpServers: { ...config.mcpServers, mine: { command: "my-server" } } }));
    adapter.remove(dir);
    expect(readConfig()).toEqual({ mcpServers: { mine: { command: "my-server" } } });
  });

  test("remove where tmb set nothing up says so and changes nothing", () => {
    expect(adapter.remove(dir)).toEqual(["No tmb tool server found in .agents/mcp_config.json; nothing to remove."]);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a config that is not a JSON object is refused, not overwritten", () => {
    mkdirSync(path.join(dir, ".agents"));
    writeFileSync(configFile(), "[1]\n");
    expect(() => adapter.setup(dir, COMMAND)).toThrow(/mcp_config\.json is not a JSON object/);
    expect(readFileSync(configFile(), "utf8")).toBe("[1]\n");
    expect(adapter.wiredCommand(dir)).toBeNull();
  });

  test("an entry without timeoutSeconds gets 3600 on setup/refresh as a change, and a second run changes nothing", () => {
    adapter.setup(dir, COMMAND);
    writeFileSync(configFile(), JSON.stringify({ mcpServers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir } } }, null, 2) + "\n");

    const first = adapter.setup(dir, COMMAND);
    expect(first).toContain("Registered the tmb tool server in .agents/mcp_config.json.");
    expect(readConfig()).toEqual({ mcpServers: { tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: 3600 } } });

    const afterFirst = snapshot(dir);
    const second = adapter.setup(dir, COMMAND);
    expect(second).toContain(".agents/mcp_config.json already registers the tmb tool server; nothing to add.");
    expect(snapshot(dir)).toEqual(afterFirst);
  });

  test("an entry whose timeoutSeconds is another number keeps it through setup, and other servers and keys stay; a non-number is replaced", () => {
    const mine = { command: "my-server", args: ["--x"] };
    mkdirSync(path.join(dir, ".agents"));
    writeFileSync(
      configFile(),
      JSON.stringify({ extra: { kept: true }, mcpServers: { mine, tmb: { command: "/old/tmb", args: ["mcp", "--host", "antigravity"], cwd: "/moved/from", timeoutSeconds: 600 } } }, null, 2) + "\n",
    );

    expect(adapter.setup(dir, COMMAND)).toContain("Registered the tmb tool server in .agents/mcp_config.json.");
    expect(readConfig()).toEqual({
      extra: { kept: true },
      mcpServers: { mine, tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: 600 } },
    });

    const after = snapshot(dir);
    expect(adapter.setup(dir, COMMAND)).toContain(".agents/mcp_config.json already registers the tmb tool server; nothing to add.");
    expect(snapshot(dir)).toEqual(after);

    for (const bad of ["600", null]) {
      writeFileSync(configFile(), JSON.stringify({ mcpServers: { mine, tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: bad } } }));
      expect(adapter.setup(dir, COMMAND)).toContain("Registered the tmb tool server in .agents/mcp_config.json.");
      expect(readConfig()).toEqual({ mcpServers: { mine, tmb: { command: COMMAND[0], args: ["mcp", "--host", "antigravity"], cwd: dir, timeoutSeconds: 3600 } } });
    }
  });
});

describe("the hooks", () => {
  test("a model call and a tool call renew the session listener's lease, and nothing stops it", () => {
    expect(adapter.sessionListener).toEqual({ start: ["session-start"], renew: ["pre-invocation", "pre-tool-use"], stop: [], leaseMs: 30 * 60_000 });
  });

  test("setup on an empty project writes .agents/hooks.json with tmb's set under tmb, and a second setup changes nothing", () => {
    expect(adapter.setup(dir, COMMAND)).toContain("Created .agents/hooks.json with tmb's hooks.");
    expect(readHooks()).toEqual({ tmb: TMB_HOOKS });
    expect(adapter.ownFiles(dir)).toContain(".agents/hooks.json");
    const after = snapshot(dir);
    expect(adapter.setup(dir, COMMAND)).toContain(".agents/hooks.json already wires tmb's hooks; nothing to add.");
    expect(snapshot(dir)).toEqual(after);
  });

  test("remove deletes the hooks file setup created", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.remove(dir)).toContain("Removed tmb's hooks and the now-empty .agents/hooks.json.");
    expect(existsSync(hooksFile())).toBe(false);
  });

  test("setup adds tmb's set beside the Human's own, and remove takes out only tmb's, giving back their file", () => {
    mkdirSync(path.join(dir, ".agents"));
    writeFileSync(hooksFile(), JSON.stringify(HUMAN_HOOKS, null, 2) + "\n");
    const before = readFileSync(hooksFile(), "utf8");

    expect(adapter.setup(dir, COMMAND)).toContain("Wrote tmb's hooks to .agents/hooks.json.");
    expect(readHooks()).toEqual({ ...HUMAN_HOOKS, tmb: TMB_HOOKS });

    expect(adapter.remove(dir)).toContain("Removed tmb's hooks from .agents/hooks.json.");
    expect(readFileSync(hooksFile(), "utf8")).toBe(before);
    expect(adapter.ownFiles(dir)).not.toContain(".agents/hooks.json");
  });

  test("a set the Human added after setup stays, with the file tmb created", () => {
    adapter.setup(dir, COMMAND);
    writeFileSync(hooksFile(), JSON.stringify({ ...readHooks(), ...HUMAN_HOOKS }));
    adapter.remove(dir);
    expect(readHooks()).toEqual(HUMAN_HOOKS);
  });

  test("setup rewrites a tmb set that differs, as when the tmb command moved", () => {
    adapter.setup(dir, ["/old/tmb"]);
    expect(adapter.setup(dir, COMMAND)).toContain("Wrote tmb's hooks to .agents/hooks.json.");
    expect(readHooks()).toEqual({ tmb: TMB_HOOKS });
  });

  test("a hooks file that is not a JSON object is refused, not overwritten", () => {
    mkdirSync(path.join(dir, ".agents"));
    writeFileSync(hooksFile(), "[1]\n");
    expect(() => adapter.setup(dir, COMMAND)).toThrow(/hooks\.json is not a JSON object/);
    expect(readFileSync(hooksFile(), "utf8")).toBe("[1]\n");
  });
});

describe("role files", () => {
  test("setup writes .agents/agents/worker.md and reviewer.md", () => {
    const lines = adapter.setup(dir, COMMAND);
    for (const { name } of ROLES) {
      expect(lines).toContain(`Wrote the ${name} role to .agents/agents/${name}.md.`);
      expect(readFileSync(agentFile(name), "utf8").startsWith(`---\n${MARKER}\n# checksum: sha256:`)).toBe(true);
      expect(agentParts(readFileSync(agentFile(name), "utf8")).frontmatter).toMatchObject({ name, subagent: true, mainAgent: true });
    }
  });

  test("a role file holds its role's name, description, model, subagent, mainAgent, tools and prompt body", () => {
    adapter.writeRoles(dir, ROLES);
    for (const shipped of ROLES) {
      const { frontmatter, body } = agentParts(readFileSync(agentFile(shipped.name), "utf8"));
      expect(frontmatter).toEqual({ name: shipped.name, description: shipped.description, model: agentModel(shipped), subagent: true, mainAgent: true, tools: agentTools(shipped) });
      expect(body).toBe(`${shipped.prompt}\n${SANDBOX_NOTE}\n`);
    }
  });

  test("a role with run-commands ends with the agy sandbox note naming BypassSandbox, .git and bun; one without gets none", () => {
    expect(SANDBOX_NOTE).toMatch(/BypassSandbox: true/);
    expect(SANDBOX_NOTE).toMatch(/\.git/);
    expect(SANDBOX_NOTE).toMatch(/bun/);
    expect(agentParts(agentFileText(role({ capabilities: ["read-files", "edit-files"] }))).body).toBe("Help.\n");
    expect(agentParts(agentFileText(role({ capabilities: ["run-commands"] }))).body).toBe(`Help.\n\n${SANDBOX_NOTE}\n`);
  });

  test("model is the role's when flash or pro, the alias of an id's family, as agy lists no agent whose file names an id, pro for opus and for an id of its counterpart's family, else inherit", () => {
    for (const model of ["flash", "pro"]) expect(agentParts(agentFileText(role({ model }))).frontmatter.model).toBe(model);
    expect(agentParts(agentFileText(role({ model: "opus" }))).frontmatter.model).toBe("pro");
    for (const [id, alias] of [["gemini-4-hydrogen-low", "flash"], ["gemini-helium-medium", "pro"], ["gemini-4-neon-medium", "pro"], ["gemini-4-carbon-low", "inherit"], ["gemini-pro-orchestrator-neon", "inherit"], ["gemini-pro-orchestrator", "inherit"]]) expect(agentParts(agentFileText(role({ model: id }))).frontmatter.model).toBe(alias);
    for (const model of ["session", "gemini-3-pro", "constructor", "inherit", undefined]) expect(agentParts(agentFileText(role({ model }))).frontmatter.model).toBe("inherit");
  });

  test("with no role_models the worker and the reviewer run on pro; a pair the Human set wins, the session's included, and a model agy does not know is refused", () => {
    adapter.setup(dir, COMMAND);
    for (const name of ["worker", "reviewer"]) expect(agentParts(readFileSync(agentFile(name), "utf8")).frontmatter.model).toBe("pro");
    const opened = openRecord({}, dir);
    try {
      opened.set("role_models", { antigravity: { worker: { model: "flash" }, reviewer: { model: "session" } } });
      opened.set("role_models", { antigravity: { worker: { model: "flash" }, reviewer: { model: "gemini-4-neon-low" } } });
      opened.set("role_models", { antigravity: { worker: { model: "flash" }, reviewer: { model: "session" } } });
      for (const model of ["gemini-3-pro", "opus"]) {
        expect(() => opened.set("role_models", { antigravity: { reviewer: { model } } })).toThrow(`antigravity does not know the model "${model}"`);
      }
    } finally {
      opened.store.close();
    }
    adapter.setup(dir, COMMAND);
    expect(agentParts(readFileSync(agentFile("worker"), "utf8")).frontmatter.model).toBe("flash");
    expect(agentParts(readFileSync(agentFile("reviewer"), "utf8")).frontmatter.model).toBe("inherit");
  });

  test("setup gives the worker agy's edit and command tools and the reviewer none to edit with, as a flow list after model", () => {
    adapter.setup(dir, COMMAND);
    const worker = readFileSync(agentFile("worker"), "utf8");
    expect(worker).toMatch(/^model: .*\nsubagent: true\nmainAgent: true\ntools: \[read_file, edit_file, write_file, run_command, manage_task\]\n---\n/m);
    const reviewer = agentParts(readFileSync(agentFile("reviewer"), "utf8")).frontmatter;
    expect(reviewer).toMatchObject({ subagent: true, mainAgent: true });
    expect(reviewer.tools).toEqual(expect.arrayContaining(["read_file"]));
    expect(reviewer.tools).not.toContain("edit_file");
    expect(reviewer.tools).not.toContain("write_file");
  });

  test("tools follow the capability table's order with no duplicates, and a role with no capability gets read_file", () => {
    expect(agentTools(role({ capabilities: ["run-commands", "edit-files", "read-files", "run-commands"] }))).toEqual(["read_file", "edit_file", "write_file", "run_command", "manage_task"]);
    expect(agentTools(role({ capabilities: ["run-commands"] }))).toEqual(["run_command", "manage_task"]);
    expect(agentTools(role({ capabilities: [] }))).toEqual(["read_file"]);
    expect(agentParts(agentFileText(role({ model: "pro", capabilities: ["read-files", "edit-files"] }))).frontmatter).toEqual({
      name: "helper",
      description: 'Helps: with "quotes".',
      model: "pro",
      subagent: true,
      mainAgent: true,
      tools: ["read_file", "edit_file", "write_file"],
    });
  });

  test("a role file the previous tmb wrote, with no tools line and tmb's checksum, is rewritten by setup; one the Human edited is kept", () => {
    const previousText = (shipped: SubagentRole) =>
      withChecksum(
        ["---", MARKER, `name: ${JSON.stringify(shipped.name)}`, `description: ${JSON.stringify(shipped.description)}`, `model: ${agentModel(shipped)}`, "---", shipped.prompt.trimEnd(), ""].join("\n"),
        "# checksum: ",
        2,
      );
    const [worker, reviewer] = ROLES;
    mkdirSync(path.dirname(agentFile("worker")), { recursive: true });
    writeFileSync(agentFile("worker"), previousText(worker!));
    const edited = `${previousText(reviewer!)}mine\n`;
    writeFileSync(agentFile("reviewer"), edited);

    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toContain("Wrote the worker role to .agents/agents/worker.md.");
    // This build's text, not the made-up one the previous file held.
    expect(agentParts(readFileSync(agentFile("worker"), "utf8")).body).toStartWith("# You are a worker");
    expect(lines).toContain(
      ".agents/agents/reviewer.md differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's reviewer role back.",
    );
    expect(readFileSync(agentFile("reviewer"), "utf8")).toBe(edited);
  });

  test("writeRoles writes the roles given and takes out tmb's file of a role no longer listed", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.writeRoles(dir, [...ROLES, role()])).toContain("Wrote the helper role to .agents/agents/helper.md.");
    expect(adapter.writeRoles(dir, ROLES)).toContain("Removed tmb's role file .agents/agents/helper.md, for a role this version no longer has.");
    expect(existsSync(agentFile("helper"))).toBe(false);
  });

  test("a file whose marker line the Human deleted is no longer tmb's: setup and remove keep it", () => {
    adapter.setup(dir, COMMAND);
    const unmarked = readFileSync(agentFile("worker"), "utf8").replace(`${MARKER}\n`, "");
    writeFileSync(agentFile("worker"), unmarked);

    expect(adapter.setup(dir, COMMAND)).toContain(".agents/agents/worker.md is not tmb's, so it was kept as it is and the worker role was not written.");
    expect(adapter.teamFiles.agentFiles(dir).map(({ name, tmb }) => ({ name, tmb }))).toEqual([
      { name: "reviewer", tmb: true },
      { name: "worker", tmb: false },
    ]);
    expect(adapter.ownFiles(dir)).not.toContain(".agents/agents/worker.md");
    adapter.remove(dir);
    expect(readFileSync(agentFile("worker"), "utf8")).toBe(unmarked);
    expect(existsSync(agentFile("reviewer"))).toBe(false);
  });

  test("an edited agent file is kept as the Human's and reported as a conflict", () => {
    adapter.setup(dir, COMMAND);
    writeFileSync(agentFile("worker"), `${readFileSync(agentFile("worker"), "utf8")}mine\n`);
    const edited = readFileSync(agentFile("worker"), "utf8");
    expect(adapter.setup(dir, COMMAND)).toContain(
      ".agents/agents/worker.md differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's worker role back.",
    );
    expect(readFileSync(agentFile("worker"), "utf8")).toBe(edited);
    expect(adapter.conflicts(dir)).toEqual([{ file: ".agents/agents/worker.md", shipped: true }]);
  });
});

describe("skill files", () => {
  test("setup writes each of tmb's skills to .agents/skills/<name>/SKILL.md, marked, with its reference files", () => {
    const lines = adapter.setup(dir, COMMAND);
    for (const name of SKILL_NAMES) {
      expect(lines).toContain(`Wrote the ${name} skill to .agents/skills/${name}/SKILL.md.`);
      const text = readFileSync(skillFile(name), "utf8");
      expect(text.startsWith(`---\n${MARKER}\n# checksum: sha256:`)).toBe(true);
      expect(text).toContain(`name: ${JSON.stringify(name)}`);
      for (const reference of referenceFiles(name)) {
        expect(readFileSync(path.join(path.dirname(skillFile(name)), reference), "utf8")).toBe(readFileSync(path.join(REPO_ROOT, "prompts", "skills", name, reference), "utf8"));
      }
    }
    expect(SKILL_NAMES.flatMap(referenceFiles).length).toBeGreaterThan(0);
    expect(adapter.teamFiles.skillFolders(dir)).toEqual(SKILL_NAMES);
    expect(adapter.projectSkills.skillFile(dir, "tmb-software-planning")).toBe(skillFile("tmb-software-planning"));
    expect(adapter.projectSkills.isTmbSkill(skillFile("tmb-software-planning"))).toBe(true);
    expect(adapter.wiringGaps(dir)).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")(".git/info/exclude", () => {
  test("setup keeps the config, the hooks file, each agent file and each skill folder of tmb's out of git in one line, once", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    mkdirSync(path.join(dir, ".agents", "agents"), { recursive: true });
    writeFileSync(path.join(dir, ".agents", "agents", "mine.md"), "mine\n");
    const lines = adapter.setup(dir, COMMAND);
    expect(lines.filter((line) => line.includes(".git/info/exclude"))).toHaveLength(1);
    const excluded = excludeLines(dir);
    expect(excluded).toEqual(expect.arrayContaining(["/.tmb/", "/.agents/mcp_config.json", "/.agents/hooks.json", "/.agents/agents/worker.md", "/.agents/skills/tmb-software-planning/"]));
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
    expect(statusLines(dir)).toEqual(["?? .agents/agents/mine.md"]);
    expect(adapter.setup(dir, COMMAND).filter((line) => line.includes(".git/info/exclude"))).toEqual([]);
    expect(excludeLines(dir)).toEqual(excluded);
  });

  test("tmb_files shared shows the agent files and keeps the config tmb made hidden, with no .gitignore either way", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    adapter.setup(dir, COMMAND);
    writeFileSync(path.join(dir, ".tmb", "config.toml"), 'tmb_files = "shared"\n');
    adapter.setup(dir, COMMAND);
    expect(excludeLines(dir)).toContain("/.agents/mcp_config.json");
    expect(excludeLines(dir)).not.toContain("/.agents/agents/worker.md");
    expect(statusLines(dir)).not.toContain("?? .agents/mcp_config.json");
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
  });

  test("remove takes its lines out and keeps the Human's", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "/mine\n");
    adapter.setup(dir, COMMAND);
    adapter.remove(dir);
    expect(excludeLines(dir)).toEqual(["/mine", "/.tmb/"]);
  });

  test("a project in no git work tree needs no line and gets no file", () => {
    expect(adapter.setup(dir, COMMAND).filter((line) => line.includes("exclude"))).toEqual([]);
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
  });
});
