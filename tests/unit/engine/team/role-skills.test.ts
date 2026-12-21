// An installed project skill reaches the roles it is attached to, in their SubagentRole.skills and
// their agent files' `skills:` line; `tmb skill install` and `remove` write the files again; a
// deleted created role leaves every skill's roles (trustmybot/tmb#437).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { SkillCommand } from "../../../../src/cli/commands/skill.ts";
import { HUMAN } from "../../../../src/cli/program/index.ts";
import { openProjectStore, type Store, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import { detachRoleFromProjectSkills, projectSkillsOf, SUBAGENT_ROLES } from "../../../../src/engine/team/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const WORKER_OWN = SUBAGENT_ROLES.find((role) => role.name === "worker")!.skills ?? [];

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-skills-")));
  withStore((store) => {
    writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
    store.createRole(PLANNER, { name: "designer", purpose: "Designs pages", prompt: "You design pages." });
  }, true);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function withStore<T>(use: (store: Store) => T, create = false): T {
  const opened = openProjectStore(project, { create });
  if (!opened.ok) throw opened.error;
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

function writeSkill(name: string): void {
  const file = adapter.projectSkills.skillFile(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `---\nname: ${name}\ndescription: A project skill\n---\n\nDo it well.\n`);
}

/** Records a project skill row the way `tmb skill install` writes it. */
function recordSkill(store: Store, name: string, roles: string[]): string {
  return store.recordExtensionInstall({ kind: "skill", name, source: "project", attachments: [{ roles }] }, HUMAN).id;
}

async function skill(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new SkillCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }, [adapter]).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const agentFile = (role: string) => readFileSync(path.join(project, ".claude", "agents", `${role}.md`), "utf8");
const skillsLine = (role: string) => agentFile(role).match(/^skills: (.*)$/m)?.[1] ?? null;
const skillsOf = (role: string) => withStore((store) => subagentRolesOf(store, "host-a").find((each) => each.name === role)!.skills ?? []);

describe("subagentRolesOf lists a role's project skills", () => {
  test("a skill attached to worker and to a created role is in both, after the shipped role's own", () => {
    withStore((store) => recordSkill(store, "tidy-css", ["worker", "designer"]));
    expect(WORKER_OWN.length).toBeGreaterThan(0);
    expect(skillsOf("worker")).toEqual([...WORKER_OWN, "tidy-css"]);
    expect(skillsOf("designer")).toEqual(["tidy-css"]);
    expect(skillsOf("reviewer")).toEqual(SUBAGENT_ROLES.find((role) => role.name === "reviewer")!.skills ?? []);
  });

  test("each name once, oldest skill first; a removed or broken skill is on no role", () => {
    withStore((store) => {
      recordSkill(store, "b-skill", ["designer"]);
      recordSkill(store, "a-skill", ["designer", "designer"]);
      store.markExtensionRemoved(recordSkill(store, "gone-skill", ["designer"]), HUMAN);
      store.markExtensionBroken(recordSkill(store, "broken-skill", ["designer"]), "delete failed", HUMAN);
      recordSkill(store, WORKER_OWN[0]!, ["worker"]);
      expect(projectSkillsOf(store, "designer")).toEqual(["b-skill", "a-skill"]);
    });
    expect(skillsOf("designer")).toEqual(["b-skill", "a-skill"]);
    expect(skillsOf("worker")).toEqual([...WORKER_OWN]);
  });

  test("the written agent files carry the skills line", () => {
    withStore((store) => {
      recordSkill(store, "tidy-css", ["worker", "designer"]);
      adapter.writeRoles(project, subagentRolesOf(store, "host-a"));
    });
    expect(skillsLine("worker")).toBe(JSON.stringify([...WORKER_OWN, "tidy-css"]));
    expect(skillsLine("designer")).toBe(JSON.stringify(["tidy-css"]));
    expect(skillsLine("reviewer") ?? "").not.toContain("tidy-css");
  });
});

describe("tmb skill install and remove write the agent files again", () => {
  test("install adds the skill to its roles' files, remove takes it out of every file", async () => {
    writeSkill("tidy-css");
    const installed = await skill(["install", "tidy-css", "--role", "worker", "--role", "designer"]);
    expect(installed.code).toBe(0);
    expect(skillsLine("worker")).toBe(JSON.stringify([...WORKER_OWN, "tidy-css"]));
    expect(skillsLine("designer")).toBe(JSON.stringify(["tidy-css"]));

    const moved = await skill(["install", "tidy-css", "--role", "reviewer"]);
    expect(moved.code).toBe(0);
    expect(skillsLine("reviewer")).toContain("tidy-css");
    expect(skillsLine("designer")).toBeNull();

    const removed = await skill(["remove", "tidy-css"]);
    expect(removed.code).toBe(0);
    for (const role of ["worker", "reviewer", "designer"]) expect(agentFile(role)).not.toContain("tidy-css");
    expect(skillsLine("worker")).toBe(JSON.stringify([...WORKER_OWN]));
    expect(existsSync(path.dirname(adapter.projectSkills.skillFile(project, "tidy-css")))).toBe(false);
  });
});

describe("a deleted created role leaves every skill's roles", () => {
  test("team_role_delete drops the role from each skill; a skill on no role stays installed", async () => {
    const [shared, only] = withStore((store) => [recordSkill(store, "tidy-css", ["worker", "designer"]), recordSkill(store, "draw", ["designer"])]);
    const session = new ToolSession(project, "claude-code");
    try {
      const deleted = await session.call("team_role_delete", { name: "designer" });
      expect(deleted.isError).toBeFalsy();
    } finally {
      session.close();
    }
    withStore((store) => {
      expect(store.getExtension(shared!)).toMatchObject({ state: "installed", attachments: [{ roles: ["worker"] }] });
      expect(store.getExtension(only!)).toMatchObject({ state: "installed", attachments: [{ roles: [] }] });
    });
  });

  test("a delete that fails leaves the skills' roles as they were, in the same transaction", () => {
    withStore((store) => {
      const id = recordSkill(store, "tidy-css", ["worker", "designer"]);
      expect(() =>
        store.transaction(() => {
          detachRoleFromProjectSkills(store, "designer", HUMAN);
          throw new Error("the delete failed");
        }),
      ).toThrow("the delete failed");
      expect(store.getExtension(id)!.attachments).toEqual([{ roles: ["worker", "designer"] }]);
    });
  });
});
