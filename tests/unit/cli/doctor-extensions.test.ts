// trustmybot/tmb#437: the record's extensions checked against the disk, by `tmb doctor` and at each session start.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { adapter as claudeCode, roleFiles } from "../../../src/adapters/claude-code/index.ts";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { missingSkillsLine } from "../../../src/cli/commands/hook.ts";
import { extensionDrift, installProjectSkill, markMissingProjectSkills, type ProjectSkillHost, publishedSkillSource, shellWord, type TeamFilesHost } from "../../../src/engine/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { env, HUMAN, of, PLANNER, project, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Writes a project skill, without tmb's mark, where Claude Code reads project skills. */
function writeSkill(name: string): string {
  const file = claudeCode.projectSkills.skillFile(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `---\nname: ${name}\ndescription: "Tidies things."\n---\n\nTidy.\n`);
  return file;
}

function installSkill(name: string, roles: string[] = ["worker"]): string {
  const file = writeSkill(name);
  withStore(project, (store) => installProjectSkill(store, claudeCode.projectSkills, project, name, roles, HUMAN));
  return file;
}

function writeAgent(name: string): string {
  const file = roleFiles.filePath(project, name);
  writeFileSync(file, `---\nname: ${name}\ndescription: "Mine."\n---\n\nHelp.\n`);
  return file;
}

const extensions = () => of(runChecks(env()), "extensions");

describe("tmb doctor's extensions check", () => {
  test("is ok when the record and the disk agree, tmb's own skills and agent files included", () => {
    installSkill("tidy-css");
    const [found] = extensions();
    expect(found!.status).toBe("ok");
    expect(found!.details).toBeUndefined();
  });

  test("names an untracked project skill folder and an agent file tmb did not write, each with what settles it", () => {
    writeSkill("tidy-css");
    writeAgent("helper");
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    const details = found!.details!.join("\n");
    expect(details).toContain(path.join(".claude", "skills", "tidy-css", "SKILL.md"));
    expect(details).toContain("`tmb skill install tidy-css --role <role>`");
    expect(details).toContain(path.join(".claude", "agents", "helper.md"));
    expect(details).toContain("team_role_create");
    expect(found!.details).toHaveLength(2);
  });

  test("checks each host set up, not only one: an untracked skill in Codex's folder is named beside Claude Code's", () => {
    withStore(project, (store) => writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner" }));
    writeSkill("tidy-css");
    const codexFile = codex.projectSkills.skillFile(project, "tidy-js");
    mkdirSync(path.dirname(codexFile), { recursive: true });
    writeFileSync(codexFile, `---\nname: tidy-js\ndescription: "Tidies things."\n---\n\nTidy.\n`);
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    const details = found!.details!.join("\n");
    expect(details).toContain(path.join(".claude", "skills", "tidy-css", "SKILL.md"));
    expect(details).toContain(path.relative(project, codexFile));
  });

  test("leaves out an agent file a created role names, and a skill folder with tmb's mark", () => {
    withStore(project, (store) => store.createRole(PLANNER, { name: "helper", purpose: "Helps.", prompt: "Help." }));
    writeAgent("helper");
    const shipped = claudeCode.projectSkills.skillFile(project, "tmb-planning");
    expect(claudeCode.projectSkills.isTmbSkill(shipped)).toBe(true);
    expect(extensions()[0]!.status).toBe("ok");
  });

  test("names an installed skill whose SKILL.md is missing, with remove or restore", () => {
    const file = installSkill("tidy-css");
    rmSync(path.dirname(file), { recursive: true });
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    expect(found!.details).toHaveLength(1);
    expect(found!.details![0]).toContain("tidy-css is installed but");
    expect(found!.details![0]).toContain("`tmb skill remove tidy-css`");
  });

  test("names every broken extension row with its detail", () => {
    installSkill("tidy-css");
    withStore(project, (store) => {
      store.markExtensionBroken(store.findExtension("skill", "tidy-css", "project")!.id, "the agent file write failed", HUMAN);
      store.recordExtensionInstall({ kind: "tool_server", name: "lint-server", source: "registry@1.0.0", broken: true }, HUMAN);
    });
    const details = extensions()[0]!.details!.join("\n");
    expect(details).toContain("skill tidy-css is recorded as broken: the agent file write failed");
    expect(details).toContain("tool server lint-server is recorded as broken");
    expect(details).toContain("restore it and run `tmb skill install tidy-css --role <role>`, or run `tmb skill remove tidy-css`");
  });

  test("advises remove, then vet and install again, for a broken published skill", () => {
    const sha = "a".repeat(40);
    withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name: "pdf-forms", source: `file:///repo#skills/pdf-forms@${sha}`, attachments: [{ roles: ["worker"], commit: sha, sha256: "b".repeat(64) }], broken: true }, HUMAN));
    const line = extensions()[0]!.details!.find((detail) => detail.includes("pdf-forms"))!;
    expect(line).toContain("skill pdf-forms is recorded as broken");
    expect(line).toContain(`the published skill from file:///repo#skills/pdf-forms@${sha}`);
    expect(line).toContain("run `tmb skill remove pdf-forms`, then `tmb skill vet --from file:///repo --path skills/pdf-forms --ref " + sha + "`");
    expect(line).not.toContain("skill install pdf-forms --role");
  });

  test("quotes the url and path of a broken published skill as one shell word each, as vet's install line does", () => {
    const sha = "a".repeat(40);
    const url = "file:///my repo/it's";
    const folder = "skills/pdf forms";
    withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name: "pdf-forms", source: publishedSkillSource(url, folder, sha), attachments: [{ roles: ["worker"], commit: sha, sha256: "b".repeat(64) }], broken: true }, HUMAN));
    const line = extensions()[0]!.details!.find((detail) => detail.includes("pdf-forms"))!;
    expect(line).toContain(`\`tmb skill vet --from ${shellWord(url)} --path ${shellWord(folder)} --ref ${sha}\``);
    expect(line).toContain(`--from 'file:///my repo/it'\\''s' --path 'skills/pdf forms'`);
  });
});

describe("at a session start", () => {
  test("an installed skill whose SKILL.md is missing is marked broken once, and nothing else changes", () => {
    const gone = installSkill("tidy-css");
    installSkill("kept-skill");
    rmSync(path.dirname(gone), { recursive: true });
    const line = missingSkillsLine(project, claudeCode);
    expect(line).toContain("tidy-css");
    expect(line).not.toContain("kept-skill");
    const after = withStore(project, (store) => ({
      tidy: store.findExtension("skill", "tidy-css", "project")!.state,
      kept: store.findExtension("skill", "kept-skill", "project")!.state,
      newest: store.newestEventId(),
    }));
    expect(after.tidy).toBe("broken");
    expect(after.kept).toBe("installed");
    // Already broken: left alone, nothing written.
    expect(missingSkillsLine(project, claudeCode)).toBeNull();
    expect(withStore(project, (store) => store.newestEventId())).toBe(after.newest);
  });

  test("says nothing and writes nothing when every installed skill's file is there", () => {
    installSkill("tidy-css");
    const before = withStore(project, (store) => store.newestEventId());
    expect(missingSkillsLine(project, claudeCode)).toBeNull();
    expect(withStore(project, (store) => store.newestEventId())).toBe(before);
  });
});

describe("the engine's check", () => {
  // A host whose folders are its own: the engine finds every file through it, naming no path of its own.
  const skillFile = (dir: string, name: string) => path.join(dir, "host-skills", name, "SKILL.md");
  const skills: ProjectSkillHost = { skillFile, isTmbSkill: (file) => readFileSync(file, "utf8").startsWith("# fake mark\n") };
  const files: TeamFilesHost = {
    skillFolders: () => ["mine", "marked"],
    agentFiles: (dir) => [
      { name: "theirs", file: path.join(dir, "host-agents", "theirs.agent"), tmb: false },
      { name: "ours", file: path.join(dir, "host-agents", "ours.agent"), tmb: true },
    ],
  };
  const write = (name: string, text: string) => {
    mkdirSync(path.dirname(skillFile(project, name)), { recursive: true });
    writeFileSync(skillFile(project, name), text);
  };

  test("reads the folders and the mark from the host", () => {
    write("mine", "# a skill\n");
    write("marked", "# fake mark\n");
    const drift = withStore(project, (store) => extensionDrift(store, project, { skills, files }));
    expect(drift.untrackedSkills).toEqual([{ name: "mine", file: skillFile(project, "mine") }]);
    expect(drift.untrackedAgents.map((agent) => agent.name)).toEqual(["theirs"]);
    expect(drift.missingSkills).toEqual([]);
  });

  test("marks a missing skill broken through the host's skill file", () => {
    write("mine", "# a skill\n");
    withStore(project, (store) => installProjectSkill(store, skills, project, "mine", ["worker"], HUMAN));
    rmSync(skillFile(project, "mine"));
    expect(withStore(project, (store) => markMissingProjectSkills(store, project, skills, HUMAN))).toEqual(["mine"]);
    expect(withStore(project, (store) => markMissingProjectSkills(store, project, skills, HUMAN))).toEqual([]);
  });

  test("with no host, reports only the record's broken rows", () => {
    withStore(project, (store) => store.recordExtensionInstall({ kind: "host_plugin", name: "p", source: "x@1", broken: true }, HUMAN));
    const drift = withStore(project, (store) => extensionDrift(store, project, null));
    expect(drift.broken).toEqual([{ kind: "host_plugin", name: "p", detail: null }]);
  });
});
