// `tmb skill` (trustmybot/tmb#437, #112): the user installs a skill from its draft, or from a host's
// project skill folder, attaches it to roles, and removes it, on a terminal after a typed yes. The record holds
// one extensions row per skill; a refused install records nothing; a failed delete marks the row broken.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { SkillCommand } from "../../../src/cli/commands/skill.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { HUMAN, type Runtime, UsageError } from "../../../src/cli/program/index.ts";
import type { SubagentRole } from "../../../src/engine/index.ts";
import { excludeLines, git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { runSkill } from "../../lib/skill-command.ts";
import { addTestCase, skillText, writeSkillFolder } from "../../lib/skill-folder.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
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
  record = openRecord({ host_roles: { ["fake-host"]: "planner" } });
  project = record.dir;
  skillsDir = path.join(project, "host-skills");
  record.store.createRole(HUMAN, { name: "designer", purpose: "Designs pages", prompt: "You design pages." });
  const gone = record.store.createRole(HUMAN, { name: "gone", purpose: "Was here", prompt: "You were here." });
  record.store.deleteRole(HUMAN, gone);
});

afterEach(() => {
  if (existsSync(skillsDir)) chmodSync(skillsDir, 0o755);
  record.close();
});

function writeSkill(name: string, text = `---\nname: ${name}\ndescription: A project skill\n---\n\nDo it well.\n`): void {
  mkdirSync(path.join(skillsDir, name), { recursive: true });
  writeFileSync(path.join(skillsDir, name, "SKILL.md"), text);
  addTestCase(path.join(skillsDir, name));
}

const skill = (args: string[], adapters: Parameters<typeof runSkill>[2] = [fakeHost()]) => runSkill(project, args, adapters);

const skillRows = () => record.store.listExtensions({ kind: "skill" });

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
    expect(rows[0]!.attachments).toEqual([{ roles: ["planner", "reviewer"], sha256: expect.any(String), copies: ["host-skills/tidy-css"] }]);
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
    expect(record.store.history(row!.id).at(-1)!.data).toMatchObject({ state: "broken" });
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
    // Each write of the role files the host is asked for, as each role's skills.
    const writes: Record<string, readonly string[]>[] = [];
    const host = {
      ...fakeHost(),
      writeRoles: (dir: string, roles: readonly SubagentRole[]) => {
        expect(dir).toBe(project);
        writes.push(Object.fromEntries(roles.map((role) => [role.name, role.skills ?? []])));
        return ["Wrote the role files.", "planner.md: nothing to change."];
      },
    } as HostAdapter;
    writeSkill("tidy-css");

    const installed = await skill(["install", "tidy-css", "--role", "worker", "--role", "designer"], [host]);
    expect(installed.code).toBe(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.worker).toEqual(["tmb-programming", "tidy-css"]);
    expect(writes[0]!.designer).toEqual(["tidy-css"]);
    expect(installed.out).toContain("Wrote the role files.");
    expect(installed.out).not.toContain("nothing to change");

    const moved = await skill(["install", "tidy-css", "--role", "reviewer"], [host]);
    expect(moved.code).toBe(0);
    expect(writes[1]!.reviewer).toContain("tidy-css");
    expect(writes[1]!.designer).toEqual([]);

    const removed = await skill(["remove", "tidy-css"], [host]);
    expect(removed.code).toBe(0);
    expect(writes).toHaveLength(3);
    for (const role of ["worker", "reviewer", "designer"]) expect(writes[2]![role]).not.toContain("tidy-css");
    expect(writes[2]!.worker).toEqual(["tmb-programming"]);
    expect(existsSync(path.join(skillsDir, "tidy-css"))).toBe(false);
  });
});

describe("tmb skill install and remove are the Human's steps on a terminal", () => {
  /** A runtime with a terminal or none, whose terminal answers `answer`. */
  const runtime = (attended: boolean, answer: string, asked: string[]) =>
    ({
      attended,
      cwd: () => project,
      out: () => {},
      err: () => {},
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async (question: string) => (asked.push(question), answer), close: () => {} }),
    }) as unknown as Runtime;

  test("run only after a typed yes; with no terminal or another answer they are refused; list asks nothing", async () => {
    record.set("host_roles", { "claude-code": "planner" });
    skillsDir = path.join(project, ".claude", "skills");
    writeSkill("tidy-css");
    writeSkill("tidy-js");
    expect((await skill(["install", "tidy-js", "--role", "worker"], "every host")).code).toBe(0);
    for (const args of [["skill", "install", "tidy-css", "--role", "worker"], ["skill", "remove", "tidy-js"]]) {
      const asked: string[] = [];
      expect((await new HumanGate(runtime(true, "yes", asked)).ask(args)).allowed).toBe(true);
      expect(asked).toHaveLength(1);
      expect((await new HumanGate(runtime(true, "no", [])).ask(args)).allowed).toBe(false);
      expect((await new HumanGate(runtime(false, "yes", [])).ask(args)).allowed).toBe(false);
    }
    const asked: string[] = [];
    expect((await new HumanGate(runtime(false, "", asked)).ask(["skill", "list"])).allowed).toBe(true);
    expect(asked).toEqual([]);
  });

  test("a key typed in the command is not repeated in the question", async () => {
    const asked: string[] = [];
    // Made up and put together here, so no secret scanner reads one in the file.
    const key = ["sk", "ant", "Ab1c".repeat(10)].join("-");
    expect((await new HumanGate(runtime(true, "no", asked)).ask(["feature", "waive", "feat/x", "--reason", key])).allowed).toBe(false);
    expect(asked[0]).toContain("feature waive feat/x --reason <removed>");
  });

  test("restore asks no yes and runs with no terminal", async () => {
    const asked: string[] = [];
    expect((await new HumanGate(runtime(false, "", asked)).ask(["skill", "restore"])).allowed).toBe(true);
    expect(asked).toEqual([]);
  });

  test("install and remove print each distinct folder and the hosts that read it before the yes", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner", antigravity: "reviewer" });
    const events: string[] = [];
    const gateRuntime = {
      attended: true,
      cwd: () => project,
      out: (text: string) => events.push(`out:${text}`),
      err: () => {},
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async (q: string) => (events.push(`ask:${q}`), "yes"), close: () => {} }),
    } as unknown as Runtime;

    const skillFile = path.join(project, ".claude", "skills", "tidy-css", "SKILL.md");
    mkdirSync(path.dirname(skillFile), { recursive: true });
    writeFileSync(skillFile, "---\nname: tidy-css\ndescription: Tidies CSS.\n---\n");
    addTestCase(path.dirname(skillFile));
    const remove = ["skill", "remove", "tidy-css"];
    expect((await new HumanGate(gateRuntime).ask(remove)).allowed).toBe(true);
    expect(events.filter((entry) => entry.startsWith("out:"))).toEqual([]);

    for (const args of [["skill", "install", "--role", "worker", "tidy-css"], remove]) {
      if (args === remove) expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);
      events.length = 0;
      expect((await new HumanGate(gateRuntime).ask(args)).allowed).toBe(true);
      const askIndex = events.findIndex((entry) => entry.startsWith("ask:"));
      expect(askIndex).toBeGreaterThan(0);
      const planText = events.slice(0, askIndex).join("\n");
      expect(planText).toContain(".claude/skills/tidy-css  (read by Claude Code)");
      expect(planText).toContain(".agents/skills/tidy-css  (read by Antigravity, Codex)");
    }
  });

  test("when no host is set up, install and remove print no plan lines and let the command refuse", async () => {
    record.set("host_roles", {});
    const out: string[] = [];
    const gateRuntime = {
      attended: true,
      cwd: () => project,
      out: (text: string) => out.push(text),
      err: () => {},
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async () => "yes", close: () => {} }),
    } as unknown as Runtime;
    expect((await new HumanGate(gateRuntime).ask(["skill", "install", "tidy-css", "--role", "worker"])).allowed).toBe(true);
    expect(out).toEqual([]);
  });
});

describe("multi-host install, restore, remove and older rows", () => {
  const writeAt = (relative: string, text: string) => {
    const file = path.join(project, ...relative.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (path.basename(file) === "SKILL.md") addTestCase(path.dirname(file));
  };

  test("with Claude Code, Codex and Antigravity set up, installing a project skill writes one copy in .claude/skills and one in .agents/skills", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner", antigravity: "reviewer" });
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: Tidies CSS.\n---\n\nTidy.\n");
    writeAt(".claude/skills/tidy-css/ref.txt", "guide\n");

    const installed = await skill(["install", "tidy-css", "--role", "worker"], "every host");
    expect(installed.code).toBe(0);
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "SKILL.md"), "utf8")).toBe(readFileSync(path.join(project, ".claude", "skills", "tidy-css", "SKILL.md"), "utf8"));
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "ref.txt"), "utf8")).toBe("guide\n");
    const [row] = skillRows();
    expect(row!.attachments[0]).toMatchObject({ roles: ["worker"], copies: [".agents/skills/tidy-css", ".claude/skills/tidy-css"], sha256: expect.any(String) });
  });

  test("editing one copy of a project skill and reinstalling replaces the unedited copy; two different edits are refused", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: v1\n---\n");
    expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);

    // Edit only Claude Code's copy -> replaces Codex's unedited copy.
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: v2\n---\n");
    expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "SKILL.md"), "utf8")).toContain("v2");

    // Edit both differently -> refused naming both folders, neither overwritten.
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: claude-v3\n---\n");
    writeAt(".agents/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: codex-v3\n---\n");
    const refused = await skill(["install", "tidy-css", "--role", "worker"], "every host");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(".claude/skills/tidy-css");
    expect(refused.err).toContain(".agents/skills/tidy-css");
    expect(readFileSync(path.join(project, ".claude", "skills", "tidy-css", "SKILL.md"), "utf8")).toContain("claude-v3");
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "SKILL.md"), "utf8")).toContain("codex-v3");
  });

  test("an unheld folder with different files at a target is never overwritten, and nothing is recorded", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: claude\n---\n");
    writeAt(".agents/skills/tidy-css/notes.txt", "do not overwrite\n");

    const refused = await skill(["install", "tidy-css", "--role", "worker"], "every host");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain(".agents/skills/tidy-css");
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "notes.txt"), "utf8")).toBe("do not overwrite\n");
    expect(skillRows()).toEqual([]);
  });

  test("tmb skill restore copies approved files to an added host, never overwrites, refuses edited content, and reinstalls missing-broken rows", async () => {
    record.set("host_roles", { "claude-code": "planner" });
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: v1\n---\n");
    expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);

    // Add Codex later and run restore.
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const restored = await skill(["restore"], "every host");
    expect(restored.code).toBe(0);
    expect(restored.out).toContain("Restored tidy-css into .agents/skills/tidy-css");
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "SKILL.md"), "utf8")).toContain("v1");
    expect(skillRows()[0]!.attachments[0]).toMatchObject({ copies: [".claude/skills/tidy-css", ".agents/skills/tidy-css"] });

    // A skill marked broken only because its file was missing becomes installed again when restored.
    rmSync(path.join(project, ".agents", "skills", "tidy-css"), { recursive: true });
    record.store.markExtensionBroken(skillRows()[0]!.id, "its skill file .agents/skills/tidy-css/SKILL.md is missing", HUMAN);
    const reinstalled = await skill(["restore"], "every host");
    expect(reinstalled.code).toBe(0);
    expect(reinstalled.out).toContain("(installed again)");
    expect(skillRows()[0]!.state).toBe("installed");

    // Existing folder with differing files is left alone and refused (exit 1).
    writeAt(".agents/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: edited\n---\n");
    const left = await skill(["restore"], "every host");
    expect(left.code).toBe(1);
    expect(left.out).toContain("Left .agents/skills/tidy-css: its files are not the approved ones");
    expect(readFileSync(path.join(project, ".agents", "skills", "tidy-css", "SKILL.md"), "utf8")).toContain("edited");

    // When no intact copy remains, restore refuses and names skill install.
    rmSync(path.join(project, ".claude", "skills", "tidy-css"), { recursive: true });
    const noIntact = await skill(["restore"], "every host");
    expect(noIntact.code).toBe(1);
    expect(noIntact.out).toContain("Could not restore tidy-css");
    expect(noIntact.out).toContain("skill install tidy-css");
    expect(existsSync(path.join(project, ".claude", "skills", "tidy-css"))).toBe(false);
  });

  test("remove deletes unedited copies, keeps and names edited copies and unheld folders in text and --json", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: v1\n---\n");
    expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);

    // Edit Claude Code's copy; leave Codex's copy unedited.
    writeAt(".claude/skills/tidy-css/SKILL.md", "---\nname: tidy-css\ndescription: edited\n---\n");
    const removed = await skill(["remove", "tidy-css", "--json"], "every host");
    expect(removed.code).toBe(0);
    const json = JSON.parse(removed.out);
    expect(json.removed).toBe(true);
    expect(json.folders).toEqual([".agents/skills/tidy-css"]);
    expect(json.kept).toEqual([{ folder: ".claude/skills/tidy-css", reason: "edited", delete: "rm -rf .claude/skills/tidy-css" }]);
    expect(existsSync(path.join(project, ".agents", "skills", "tidy-css"))).toBe(false);
    expect(existsSync(path.join(project, ".claude", "skills", "tidy-css"))).toBe(true);
    expect(skillRows()[0]!.state).toBe("removed");

    // Folder not held by the record is also kept and named.
    record.set("host_roles", { "claude-code": "planner" });
    writeAt(".claude/skills/second/SKILL.md", "---\nname: second\ndescription: v1\n---\n");
    expect((await skill(["install", "second", "--role", "worker"], "every host")).code).toBe(0);
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    writeAt(".agents/skills/second/SKILL.md", "---\nname: second\ndescription: unheld\n---\n");
    const removedSecond = await skill(["remove", "second"], "every host");
    expect(removedSecond.code).toBe(0);
    expect(removedSecond.out).toContain("Kept .agents/skills/second, which tmb's record does not hold");
    expect(removedSecond.out).toContain("rm -rf .agents/skills/second");
    expect(existsSync(path.join(project, ".claude", "skills", "second"))).toBe(false);
    expect(existsSync(path.join(project, ".agents", "skills", "second"))).toBe(true);
  });

  test("rows written by an older build (project and published) still list, take new roles, reach role files and are removed", async () => {
    git(project, "init", "-q");
    // As older builds left them: no test case was asked for.
    const writeOld = (name: string, text: string) => {
      mkdirSync(path.join(project, ".claude", "skills", name), { recursive: true });
      writeFileSync(path.join(project, ".claude", "skills", name, "SKILL.md"), text);
    };
    record.set("host_roles", { "claude-code": "planner" });

    // Older project skill row: roles alone, no sha256, no copies.
    writeOld("old-proj", "---\nname: old-proj\ndescription: old\n---\n");
    record.store.recordExtensionInstall({ kind: "skill", name: "old-proj", source: "project", attachments: [{ roles: ["worker"] }] }, HUMAN);

    // Older published skill row: roles, commit, sha256, no copies.
    const sha = "a".repeat(40);
    writeOld("old-pub", "---\nname: old-pub\ndescription: old pub\n---\n");
    writeFileSync(path.join(project, ".git", "info", "exclude"), "# tmb: start of the lines tmb added; tmb takes them out again\n/.claude/skills/old-pub/\n# tmb: end\n");
    const sha256 = new Bun.CryptoHasher("sha256").update("SKILL.md\0---\nname: old-pub\ndescription: old pub\n---\n\0").digest("hex");
    record.store.recordExtensionInstall({ kind: "skill", name: "old-pub", source: `file:///repo#old-pub@${sha}`, attachments: [{ roles: ["worker"], commit: sha, sha256 }] }, HUMAN);

    // List shows both.
    const listed = await skill(["list"], "every host");
    expect(listed.code).toBe(0);
    expect(listed.out).toContain("old-proj");
    expect(listed.out).toContain("old-pub");

    // Take new roles and reach role files.
    const writes: Record<string, readonly string[]>[] = [];
    const trackingClaude = {
      id: "claude-code",
      name: "Claude Code",
      projectSkills: { skillFile: (dir: string, name: string) => path.join(dir, ".claude", "skills", name, "SKILL.md"), isTmbSkill: () => false },
      writeRoles: (_dir: string, roles: readonly SubagentRole[]) => {
        writes.push(Object.fromEntries(roles.map((r) => [r.name, r.skills ?? []])));
        return [];
      },
    } as unknown as HostAdapter;

    expect((await skill(["install", "old-proj", "--role", "reviewer"], [trackingClaude])).code).toBe(0);
    expect(writes.at(-1)!.reviewer).toContain("old-proj");
    expect((await skill(["install", "old-pub", "--role", "reviewer"], [trackingClaude])).code).toBe(0);
    expect(writes.at(-1)!.reviewer).toContain("old-pub");

    // The published row keeps its source, commit and hash, and a host added later gets the copy.
    expect(record.store.findExtension("skill", "old-pub", `file:///repo#old-pub@${sha}`)).toMatchObject({ state: "installed", attachments: [{ roles: ["reviewer"], commit: sha, sha256 }] });
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    expect((await skill(["restore"], "every host")).code).toBe(0);
    for (const name of ["old-proj", "old-pub"]) {
      expect(readFileSync(path.join(project, ".agents", "skills", name, "SKILL.md"), "utf8")).toContain(`name: ${name}`);
      rmSync(path.join(project, ".agents", "skills", name), { recursive: true });
    }

    // Remove deletes both (and the published skill's exclude line).
    expect((await skill(["remove", "old-proj"], [trackingClaude])).code).toBe(0);
    expect(existsSync(path.join(project, ".claude", "skills", "old-proj"))).toBe(false);
    expect((await skill(["remove", "old-pub"], [trackingClaude])).code).toBe(0);
    expect(existsSync(path.join(project, ".claude", "skills", "old-pub"))).toBe(false);
    expect(readFileSync(path.join(project, ".git", "info", "exclude"), "utf8")).not.toContain("/.claude/skills/old-pub/");
  });

  test("a project draft with literal dashes in its description is installed in every host's folder and stays in git's view", async () => {
    git(project, "init", "-q");
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const draft = path.join(project, ".tmb", "skills", "tidy-css");
    addTestCase(draft);
    const source = "---\nname: tidy-css\ndescription: |\n  ---\n  Use for tools.\n---\n\nDo it well.\n";
    writeFileSync(path.join(draft, "SKILL.md"), source);
    expect((await skill(["install", "tidy-css", "--role", "worker"], "every host")).code).toBe(0);
    for (const root of [".claude", ".agents"]) expect(readFileSync(path.join(project, root, "skills", "tidy-css", "SKILL.md"), "utf8")).toBe(source);
    expect(skillRows()).toMatchObject([{ source: "project", state: "installed" }]);
    expect(existsSync(path.join(project, ".tmb", "skills", "tidy-css"))).toBe(false);
    expect(excludeLines(project).filter((line) => line.includes("skills"))).toEqual([]);
  });

  test("a new skill that fails the check is refused with every fault, from a draft or a host's folder, and nothing is written", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    for (const relative of [".tmb/skills/tidy-css", ".claude/skills/tidy-css"]) {
      mkdirSync(path.join(project, relative), { recursive: true });
      writeFileSync(path.join(project, relative, "SKILL.md"), "---\nname: tidy\n---\n");
      const refused = await skill(["install", "tidy-css", "--role", "worker"], "every host");
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(`${relative}/SKILL.md: the name "tidy" differs from its folder's name "tidy-css"`);
      expect(refused.err).toContain(`${relative}/SKILL.md: the frontmatter has no description`);
      expect(refused.err).toContain(`${relative}/evals/: there is no evals/ folder`);
      expect(existsSync(path.join(project, relative, "SKILL.md"))).toBe(true);
      expect(existsSync(path.join(project, ".agents"))).toBe(false);
      rmSync(path.join(project, relative), { recursive: true });
    }
    expect(skillRows()).toEqual([]);
  });

  test("usage text describes multi-host install, restore and safe remove", () => {
    const usage = new SkillCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }).usage();
    expect(usage).toContain("tmb skill restore");
    expect(usage).toContain("every host set up");
    expect(usage).toContain("a copy edited");
  });
});
