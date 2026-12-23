// `tmb skill` (trustmybot/tmb#437): the Human installs a project skill from the host's project skill
// folder and attaches it to roles, and removes it, on a terminal after a typed yes. The record holds
// one extensions row per skill; a refused install records nothing; a failed delete marks the row broken.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { MARKERS } from "../../../src/adapters/claude-code/host.ts";
import { SkillCommand } from "../../../src/cli/commands/skill.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { HUMAN, type Runtime, UsageError } from "../../../src/cli/program/index.ts";
import { openProjectStore, type Store, subagentRolesOf, writeSetting } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

let project: string;
/** The fake host's project skill folder, inside the project but at a path only this test names. */
let skillsDir: string;

/** A host whose project skills sit in `skillsDir`, and whose mark is the line `# fake mark`. */
const fakeHost = (): HostAdapter =>
  ({
    id: "fake-host",
    name: "Fake Host",
    projectSkills: {
      skillFile: (projectDir: string, name: string) => path.join(projectDir, "host-skills", name, "SKILL.md"),
      isTmbSkill: (file: string) => readFileSync(file, "utf8").startsWith("# fake mark\n"),
    },
  }) as unknown as HostAdapter;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-skill-")));
  skillsDir = path.join(project, "host-skills");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, HUMAN, "host_roles", { ["fake-host"]: "planner" });
  opened.store.createRole(HUMAN, { name: "designer", purpose: "Designs pages", prompt: "You design pages." });
  const gone = opened.store.createRole(HUMAN, { name: "gone", purpose: "Was here", prompt: "You were here." });
  opened.store.deleteRole(HUMAN, gone);
  opened.store.close();
});

afterEach(() => {
  if (existsSync(skillsDir)) chmodSync(skillsDir, 0o755);
  rmSync(project, { recursive: true, force: true });
});

function writeSkill(name: string, text = `---\nname: ${name}\ndescription: A project skill\n---\n\nDo it well.\n`): void {
  mkdirSync(path.join(skillsDir, name), { recursive: true });
  writeFileSync(path.join(skillsDir, name, "SKILL.md"), text);
}

/** Runs `tmb skill <args>` in the test's project; returns its exit code and its stdout and stderr. */
async function skill(args: string[], adapters: readonly HostAdapter[] = [fakeHost()]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new SkillCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }, adapters).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function withStore<T>(read: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return read(opened.store);
  } finally {
    opened.store.close();
  }
}

const skillRows = () => withStore((store) => store.listExtensions({ kind: "skill" }));

describe("tmb skill install", () => {
  test("records one extensions row: kind skill, source project, attachments naming the roles", async () => {
    writeSkill("tidy-css");
    const installed = await skill(["install", "tidy-css", "--role", "worker", "--role", "designer"]);
    expect(installed.code).toBe(0);
    expect(installed.out).toContain("Installed tidy-css.");
    expect(installed.out).toContain("roles: worker designer");
    const rows = skillRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "skill", name: "tidy-css", source: "project", state: "installed", attachments: [{ roles: ["worker", "designer"] }] });
  });

  test("a second install with other roles replaces the role list, on the same row", async () => {
    writeSkill("tidy-css");
    await skill(["install", "tidy-css", "--role", "worker"]);
    const again = await skill(["install", "tidy-css", "--role", "planner", "--role", "reviewer", "--role", "planner"]);
    expect(again.code).toBe(0);
    const rows = skillRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.attachments).toEqual([{ roles: ["planner", "reviewer"] }]);
    const listed = await skill(["list", "--json"]);
    expect(JSON.parse(listed.out)).toEqual([{ id: rows[0]!.id, name: "tidy-css", source: "project", state: "installed", roles: ["planner", "reviewer"] }]);
  });

  test("is refused with no SKILL.md, a SKILL.md with tmb's mark, or a role neither shipped nor active, and records nothing", async () => {
    const missing = await skill(["install", "absent", "--role", "worker"]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain(`there is no ${path.join("host-skills", "absent", "SKILL.md")}`);

    writeSkill("tmb-own", "# fake mark\n---\nname: tmb-own\n---\n");
    const marked = await skill(["install", "tmb-own", "--role", "worker"]);
    expect(marked.code).toBe(1);
    expect(marked.err).toContain("carries tmb's mark");

    writeSkill("tidy-css");
    for (const role of ["gone", "nobody", "human"]) {
      const unknown = await skill(["install", "tidy-css", "--role", "worker", "--role", role]);
      expect(unknown.code).toBe(1);
      expect(unknown.err).toContain(`"${role}" is no role of this project`);
    }
    expect(skillRows()).toEqual([]);
  });

  test("is refused with no --role, a usage error, and records nothing", async () => {
    writeSkill("tidy-css");
    await expect(skill(["install", "tidy-css"])).rejects.toThrow(UsageError);
    await expect(skill(["install", "--role", "worker"])).rejects.toThrow(UsageError);
    expect(skillRows()).toEqual([]);
  });

  test("a project whose host reads no project skills is refused", async () => {
    writeSkill("tidy-css");
    const plain = { id: "fake-host", name: "Fake Host" } as unknown as HostAdapter;
    const refused = await skill(["install", "tidy-css", "--role", "worker"], [plain]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("reads no project skills");
    expect(skillRows()).toEqual([]);
  });
});

describe("tmb skill remove", () => {
  test("deletes the skill's folder and marks the row removed; list leaves it out", async () => {
    writeSkill("tidy-css");
    await skill(["install", "tidy-css", "--role", "worker"]);
    const removed = await skill(["remove", "tidy-css"]);
    expect(removed.code).toBe(0);
    expect(removed.out).toContain("Removed tidy-css");
    expect(existsSync(path.join(skillsDir, "tidy-css"))).toBe(false);
    expect(skillRows()[0]!.state).toBe("removed");
    expect((await skill(["list"])).out).toBe("No project skill is installed.");
  });

  test("a failed delete marks the row broken and says so", async () => {
    writeSkill("tidy-css");
    await skill(["install", "tidy-css", "--role", "worker"]);
    chmodSync(skillsDir, 0o555);
    const failed = await skill(["remove", "tidy-css"]);
    expect(failed.code).toBe(1);
    expect(failed.err).toContain("tidy-css is marked broken");
    const [row] = skillRows();
    expect(row!.state).toBe("broken");
    expect(withStore((store) => store.history(row!.id).at(-1)!.data)).toMatchObject({ state: "broken" });
    expect((await skill(["list"])).out).toContain("tidy-css  (broken)");
  });

  test("a name with no installed row is refused, and so is one already removed", async () => {
    const never = await skill(["remove", "tidy-css"]);
    expect(never.code).toBe(1);
    expect(never.err).toContain("no project skill tidy-css is installed");
    writeSkill("tidy-css");
    await skill(["install", "tidy-css", "--role", "worker"]);
    await skill(["remove", "tidy-css"]);
    expect((await skill(["remove", "tidy-css"])).code).toBe(1);
  });
});

describe("tmb skill install and remove write the agent files again", () => {
  test("install adds the skill to its roles' files, remove takes it out of every file", async () => {
    const { adapter } = await import("../../../src/adapters/claude-code/index.ts");
    withStore((store) => writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" }));
    const own = withStore((store) => subagentRolesOf(store, "host-a").find((role) => role.name === "worker")!.skills ?? []);
    const source = adapter.projectSkills.skillFile(project, "tidy-css");
    mkdirSync(path.dirname(source), { recursive: true });
    writeFileSync(source, "---\nname: tidy-css\ndescription: A project skill\n---\n\nDo it well.\n");
    const agentFile = (role: string) => readFileSync(path.join(project, ".claude", "agents", `${role}.md`), "utf8");
    const skillsLine = (role: string) => agentFile(role).match(/^skills: (.*)$/m)?.[1] ?? null;

    const installed = await skill(["install", "tidy-css", "--role", "worker", "--role", "designer"], [adapter]);
    expect(installed.code).toBe(0);
    expect(skillsLine("worker")).toBe(JSON.stringify([...own, "tidy-css"]));
    expect(skillsLine("designer")).toBe(JSON.stringify(["tidy-css"]));

    const moved = await skill(["install", "tidy-css", "--role", "reviewer"], [adapter]);
    expect(moved.code).toBe(0);
    expect(skillsLine("reviewer")).toContain("tidy-css");
    expect(skillsLine("designer")).toBeNull();

    const removed = await skill(["remove", "tidy-css"], [adapter]);
    expect(removed.code).toBe(0);
    for (const role of ["worker", "reviewer", "designer"]) expect(agentFile(role)).not.toContain("tidy-css");
    expect(skillsLine("worker")).toBe(JSON.stringify(own));
    expect(existsSync(path.dirname(source))).toBe(false);
  });
});

describe("the skill folder comes from the host adapter", () => {
  test("the Claude Code adapter reads project skills where it writes tmb's own, and knows its mark", async () => {
    const { adapter } = await import("../../../src/adapters/claude-code/index.ts");
    const file = adapter.projectSkills.skillFile(project, "tidy-css");
    expect(file).toBe(adapter.parts.skillFiles.filePath(project, "tidy-css"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\n${MARKERS.current}\nname: tidy-css\n---\n`);
    expect(adapter.projectSkills.isTmbSkill(file)).toBe(true);
    writeFileSync(file, "---\nname: tidy-css\n---\n");
    expect(adapter.projectSkills.isTmbSkill(file)).toBe(false);
  });

  test("no file under src/engine or src/cli names a .claude path", () => {
    const root = path.join(import.meta.dir, "../../../src");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry) && /["'`/]\.claude[/"'`]/.test(readFileSync(full, "utf8"))) offenders.push(path.relative(root, full));
      }
    };
    walk(path.join(root, "engine"));
    walk(path.join(root, "cli"));
    expect(offenders).toEqual([]);
  });
});

describe("tmb skill install and remove are the Human's steps on a terminal", () => {
  /** A runtime with a terminal or none, whose terminal answers `answer`. */
  const runtime = (attended: boolean, answer: string, asked: string[]) =>
    ({
      attended,
      cwd: () => project,
      err: () => {},
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async (question: string) => (asked.push(question), answer), close: () => {} }),
    }) as unknown as Runtime;

  test("run only after a typed yes; with no terminal or another answer they are refused; list asks nothing", async () => {
    for (const args of [["skill", "install", "tidy-css", "--role", "worker"], ["skill", "remove", "tidy-css"]]) {
      const asked: string[] = [];
      expect(await new HumanGate(runtime(true, "yes", asked)).allows(args)).toBe(true);
      expect(asked).toHaveLength(1);
      expect(await new HumanGate(runtime(true, "no", [])).allows(args)).toBe(false);
      expect(await new HumanGate(runtime(false, "yes", [])).allows(args)).toBe(false);
    }
    const asked: string[] = [];
    expect(await new HumanGate(runtime(false, "", asked)).allows(["skill", "list"])).toBe(true);
    expect(asked).toEqual([]);
  });
});
