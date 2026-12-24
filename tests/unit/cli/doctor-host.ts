// A made-up host adapter for the doctor tests: it keeps its files under `.test-host/` in a project, so a
// check of doctor's reads what a real adapter would tell it without running one.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";

export type TestHost = HostAdapter & {
  /** The file `setup` writes for the worker role, which `wiringGaps` misses once it is gone. */
  roleFile(projectDir: string): string;
  /** When each session or subagent, by its host's id, last did something. */
  readonly active: Map<string, Date>;
};

const HOME = ".test-host";

/** With `sharedEntry`, a folder outside every project, the host keeps one wiring there for all of them, as Codex does. */
export function testHost(id = "claude-code", name = "Claude Code", sharedEntry?: string): TestHost {
  const home = (dir: string) => path.join(dir, HOME, id);
  const wiring = (dir: string) => path.join(sharedEntry ?? home(dir), "wiring.json");
  const roleFile = (dir: string) => path.join(home(dir), "agents", "worker.md");
  const skillsDir = (dir: string) => path.join(home(dir), "skills");
  const wiredCommand = (dir: string): string[] | null => (existsSync(wiring(dir)) ? (JSON.parse(readFileSync(wiring(dir), "utf8")) as string[]) : null);
  const active = new Map<string, Date>();
  return {
    id,
    name,
    command: id,
    restartHost: `restart ${name}`,
    reloadTools: "A new session",
    limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: [] },
    active,
    roleFile,
    roleCommand: (role, startLine) => ({ argv: [id, role.name, startLine] }),
    runReader: () => { throw new Error("this host runs no role in this test"); },
    detect: () => ({ installed: true }),
    setup(projectDir, command) {
      mkdirSync(path.dirname(roleFile(projectDir)), { recursive: true });
      mkdirSync(path.dirname(wiring(projectDir)), { recursive: true });
      writeFileSync(wiring(projectDir), JSON.stringify(command));
      writeFileSync(roleFile(projectDir), "worker\n");
      return [`wired ${name}`];
    },
    remove(projectDir) {
      rmSync(home(projectDir), { recursive: true, force: true });
      return [];
    },
    wiredCommand,
    ...(sharedEntry === undefined ? {} : { sharesWiring: () => true }),
    wiringGaps(projectDir, command) {
      const gaps = JSON.stringify(wiredCommand(projectDir)) === JSON.stringify(command) ? [] : [`${name} does not run this tmb`];
      return existsSync(roleFile(projectDir)) ? gaps : [...gaps, "the worker role file is missing"];
    },
    projectSkills: {
      skillFile: (projectDir, skill) => path.join(skillsDir(projectDir), skill, "SKILL.md"),
      isTmbSkill: (file) => readFileSync(file, "utf8").startsWith("# tmb's mark\n"),
    },
    teamFiles: {
      skillFolders: (projectDir) => (existsSync(skillsDir(projectDir)) ? readdirSync(skillsDir(projectDir)).sort() : []),
      agentFiles(projectDir) {
        const dir = path.dirname(roleFile(projectDir));
        return (existsSync(dir) ? readdirSync(dir).sort() : []).map((file) => ({ name: path.basename(file, ".md"), file: path.join(dir, file), tmb: file === "worker.md" }));
      },
    },
    lastActivity: (target) => active.get(target.hostAgentId ?? target.hostSessionId) ?? null,
    answerHook: () => "",
  };
}
