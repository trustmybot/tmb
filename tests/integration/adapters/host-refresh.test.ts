// After an update, a session start brings a project's real Claude Code files to what a fresh
// `tmb init` of the running version writes (trustmybot/tmb#128).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { AGENT_FILE_MARK } from "../../../src/adapters/antigravity/role-files.ts";
import { adapter as claudeCode, roleFiles, settingsFile, skillFiles } from "../../../src/adapters/claude-code/index.ts";
import { roleFileText } from "../../../src/adapters/claude-code/role-files.ts";
import { hookCommand } from "../../../src/adapters/claude-code/settings.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import type { SkillFiles } from "../../../src/adapters/common/index.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";
import { installPushGate, openProjectStore, SKILLS, SUBAGENT_ROLES, tiedProgram, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { refreshesOf } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const COMMAND = [path.join(tmpdir(), "tmb bin", "tmb")];
const A = "1.0.0";
const B = "1.1.0";

let root: string;
const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-refresh-"));
  process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
  process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
  delete process.env.CLAUDE_PROJECT_DIR;
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function newProject(name: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir);
  expect(spawnSync("git", ["init", "-q"], { cwd: dir, timeout: 10_000 }).status).toBe(0);
  // The Human's own entries, which a refresh must leave as they are.
  mkdirSync(path.join(dir, ".claude"), { recursive: true });
  writeFileSync(
    settingsFile.path(dir),
    JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] } }, null, 2),
  );
  writeFileSync(path.join(dir, ".mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "my-server" } } }, null, 2));
  writeFileSync(path.join(dir, ".claude", "agents-readme.txt"), "mine\n");
  return dir;
}

function withStore<T>(dir: string, use: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

/** The command a program installed beside COMMAND's tmb runs. */
const commandOf = (program: string): string[] => (program === "tmb" ? COMMAND : [path.join(path.dirname(COMMAND[0]!), program)]);

/** What `tmb init` of `program` at `version` leaves: the host's wiring, git's push hook, the tie and the host setting. */
function wire(dir: string, version: string, program = "tmb"): void {
  const command = commandOf(program);
  claudeCode.setup(dir, command);
  installPushGate(dir, command);
  withStore(dir, (store) => {
    tieProgram(store, HUMAN, { program, version, command });
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
  });
}

/** Makes the project's files look as an earlier version wrote them: a changed role, a role since dropped, a hook since moved. */
function ageFiles(dir: string): void {
  const worker = SUBAGENT_ROLES[0]!;
  writeFileSync(roleFiles.filePath(dir, worker.name), roleFileText({ ...worker, prompt: "An older prompt." }));
  writeFileSync(roleFiles.filePath(dir, "dropped-role"), roleFileText({ ...worker, name: "dropped-role" }));
  const settings = JSON.parse(readFileSync(settingsFile.path(dir), "utf8"));
  settings.hooks.Stop = [{ hooks: [{ type: "command", command: hookCommand(COMMAND, "session-end") }] }];
  writeFileSync(settingsFile.path(dir), JSON.stringify(settings, null, 2));
}

/** The files init writes, by path relative to the project. */
function wiredFiles(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const agents = path.join(dir, ".claude", "agents");
  for (const name of readdirSync(agents).sort()) files[`.claude/agents/${name}`] = readFileSync(path.join(agents, name), "utf8");
  for (const file of [".claude/settings.local.json", ".mcp.json", ".git/info/exclude", ".git/hooks/pre-push"]) files[file] = readFileSync(path.join(dir, file), "utf8");
  return files;
}

const refresh = (dir: string, version = B, program = "tmb") => refreshProject({ projectDir: dir, program: { name: program, version }, tmbCommand: COMMAND, adapters: HOST_ADAPTERS });
/** The refreshes the record holds: each a change of the program tie whose event names the refresh. */
const refreshes = (dir: string) => withStore(dir, refreshesOf);

describe("refreshing a project's host files after an update", () => {
  test("a project wired by A, opened by B, ends with the files a fresh init by B writes, and one refresh in the record", () => {
    const old = newProject("old");
    wire(old, A);
    ageFiles(old);
    const fresh = newProject("fresh");
    wire(fresh, B);

    const line = refresh(old);
    expect(line).toContain(`tmb refreshed this project's host files from tmb ${A} to ${B}`);
    expect(line).toContain("takes effect from the next session");
    expect(wiredFiles(old)).toEqual(wiredFiles(fresh));
    expect(existsSync(roleFiles.filePath(old, "dropped-role"))).toBe(false);

    const entries = refreshes(old);
    expect(entries).toHaveLength(1);
    const detail = entries[0]!;
    expect(detail).toMatchObject({ program: "tmb", from: A, to: B, hosts: ["claude-code"] });
    expect(detail.changed.join("\n")).toContain("dropped-role");
    expect(withStore(old, tiedProgram)).toEqual({ program: "tmb", version: B, command: COMMAND });
  });

  test("an Antigravity agent file an earlier tmb wrote as no main agent becomes one, and a file the Human edited is kept", () => {
    const dir = newProject("agy");
    wire(dir, A);
    antigravity.setup(dir, COMMAND);
    withStore(dir, (store) => writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", antigravity: "planner" }));
    const file = (role: string) => path.join(dir, ".agents", "agents", `${role}.md`);
    const current = readFileSync(file("worker"), "utf8");
    const asSubagentOnly = (text: string) => AGENT_FILE_MARK.withChecksum(text.replace("mainAgent: true", "mainAgent: false").replace(/^# checksum: .*\n/m, ""));
    writeFileSync(file("worker"), asSubagentOnly(current));
    const edited = `${asSubagentOnly(readFileSync(file("reviewer"), "utf8"))}mine\n`;
    writeFileSync(file("reviewer"), edited);

    refresh(dir);
    expect(current).toContain("\nmainAgent: true\n");
    expect(readFileSync(file("worker"), "utf8")).toBe(current);
    expect(readFileSync(file("reviewer"), "utf8")).toBe(edited);
  });

  test("refreshing an Antigravity project adds timeoutSeconds 3600 when absent and keeps a number the user set", () => {
    const missing = newProject("agy-no-timeout");
    wire(missing, A);
    antigravity.setup(missing, COMMAND);
    withStore(missing, (store) => writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", antigravity: "planner" }));
    const missingConfig = path.join(missing, ".agents", "mcp_config.json");
    const withoutTimeout = JSON.parse(readFileSync(missingConfig, "utf8")) as { mcpServers: { tmb: Record<string, unknown> } };
    delete withoutTimeout.mcpServers.tmb.timeoutSeconds;
    writeFileSync(missingConfig, JSON.stringify(withoutTimeout, null, 2));

    refresh(missing);
    const refreshedMissing = JSON.parse(readFileSync(missingConfig, "utf8")) as { mcpServers: { tmb: { timeoutSeconds?: unknown } } };
    expect(refreshedMissing.mcpServers.tmb.timeoutSeconds).toBe(3600);

    const custom = newProject("agy-custom-timeout");
    wire(custom, A);
    antigravity.setup(custom, COMMAND);
    withStore(custom, (store) => writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", antigravity: "planner" }));
    const customConfig = path.join(custom, ".agents", "mcp_config.json");
    const withCustom = JSON.parse(readFileSync(customConfig, "utf8")) as { mcpServers: { tmb: Record<string, unknown> } };
    withCustom.mcpServers.tmb.timeoutSeconds = 900;
    writeFileSync(customConfig, JSON.stringify(withCustom, null, 2));

    refresh(custom);
    const refreshedCustom = JSON.parse(readFileSync(customConfig, "utf8")) as { mcpServers: { tmb: { timeoutSeconds?: unknown } } };
    expect(refreshedCustom.mcpServers.tmb.timeoutSeconds).toBe(900);
  });

  describe.each(HOST_ADAPTERS.map((adapter) => [adapter.id, adapter] as const))("a project set up on %s with tmb-codebase-upkeep, now tmb-code-cleanup", (id, adapter) => {
    const skillsDir = (dir: string) => path.dirname(path.dirname(adapter.projectSkills!.skillFile(dir, "any")));
    const wiredWithOldSkill = (): { dir: string; old: string } => {
      const dir = newProject(`renamed-${id}`);
      wire(dir, A);
      adapter.setup(dir, COMMAND);
      withStore(dir, (store) => writeSetting(store, HUMAN, "host_roles", { [id]: "planner" }));
      const { skillFiles: files } = (adapter as unknown as { parts: { skillFiles: SkillFiles } }).parts;
      files.write(dir, [...SKILLS.filter(({ name }) => name !== "tmb-code-cleanup"), { name: "tmb-codebase-upkeep", description: "Finds code to remove.", prompt: "Find it." }]);
      const old = files.filePath(dir, "tmb-codebase-upkeep");
      expect([existsSync(old), readdirSync(skillsDir(dir)).includes("tmb-code-cleanup")]).toEqual([true, false]);
      return { dir, old };
    };

    test("gets the new skill, and tmb's old copy goes", () => {
      const { dir, old } = wiredWithOldSkill();
      expect(refresh(dir)).toContain("tmb refreshed this project's host files");
      expect(existsSync(path.dirname(old))).toBe(false);
      expect(readdirSync(skillsDir(dir)).sort()).toEqual(SKILLS.map(({ name }) => name).sort());
      expect(adapter.projectSkills!.isTmbSkill(adapter.projectSkills!.skillFile(dir, "tmb-code-cleanup"))).toBe(true);
    });

    test("keeps an old copy the user changed", () => {
      const { dir, old } = wiredWithOldSkill();
      const changed = `${readFileSync(old, "utf8")}My own step.\n`;
      writeFileSync(old, changed);
      refresh(dir);
      expect(readFileSync(old, "utf8")).toBe(changed);
      expect(readdirSync(skillsDir(dir))).toContain("tmb-code-cleanup");
    });

    test("keeps a folder of that name the user made, and the user's files beside tmb's old copy", () => {
      const { dir, old } = wiredWithOldSkill();
      const notes = path.join(path.dirname(old), "notes.md");
      writeFileSync(notes, "mine\n");
      refresh(dir);
      expect(readdirSync(path.dirname(old))).toEqual(["notes.md"]);

      const mine = "---\nname: tmb-codebase-upkeep\ndescription: mine\n---\n";
      writeFileSync(old, mine);
      refresh(dir, "1.2.0");
      expect([readFileSync(old, "utf8"), readFileSync(notes, "utf8")]).toEqual([mine, "mine\n"]);
    });
  });

  test("a skill without tmb's mark is named with the step that takes tmb's, and following that step replaces its whole folder", async () => {
    const dir = newProject("unmarked");
    wire(dir, A);
    const file = skillFiles.filePath(dir, "tmb-planning");
    const shipped = readFileSync(file, "utf8");
    writeFileSync(file, "an unmarked copy\n");

    const line = refresh(dir)!;
    expect(line).toContain(`: ${path.relative(dir, file)}. To take tmb's version, move or delete the file (for a skill, its whole folder), then run \`tmb init --host claude-code\`.`);
    expect(refreshes(dir)[0]!.changed.join("\n")).not.toContain("tmb-planning");
    expect(readFileSync(file, "utf8")).toBe("an unmarked copy\n");

    rmSync(path.dirname(file), { recursive: true });
    await runInit({ projectDir: dir, tmbCommand: COMMAND, program: { name: "tmb", version: B }, adapters: [claudeCode], supportedHostIds: ["claude-code"], flags: { host: "claude-code" }, out: () => {} });
    expect(readFileSync(file, "utf8")).toBe(shipped);
    expect(claudeCode.wiringGaps!(dir, COMMAND)).toEqual([]);
  });
});
