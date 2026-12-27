// trustmybot/tmb#437: the record's extensions checked against the disk, by `tmb doctor` and at each session start.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { missingSkillsLine } from "../../../src/cli/commands/hook.ts";
import { addTestCase, writeSkillFolder } from "../../lib/skill-folder.ts";
import { runSkill } from "../../lib/skill-command.ts";
import { testHost } from "./doctor-host.ts";
import { env, host, HUMAN, of, PLANNER, project, record, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Writes a project skill, without tmb's mark, where the host reads project skills. */
function writeSkill(name: string): string {
  const file = host.projectSkills!.skillFile(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `---\nname: ${name}\ndescription: "Tidies things."\n---\n\nTidy.\n`);
  return file;
}

function installSkill(name: string, roles: string[] = ["worker"]): string {
  const file = writeSkill(name);
  withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name, source: "project", attachments: [{ roles }] }, HUMAN));
  return file;
}

function writeAgent(name: string): string {
  const file = path.join(path.dirname(host.roleFile(project)), `${name}.md`);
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

  test("is ok with a draft in tmb's own folder, which no host reads", () => {
    writeSkillFolder(path.join(project, ".tmb", "skills", "tidy-css"));
    writeFileSync(path.join(project, ".tmb", "skills", "tidy-css.origin.json"), "{}");
    expect(extensions()[0]!.status).toBe("ok");
  });

  test("names an untracked project skill folder and an agent file tmb did not write, each with what settles it", () => {
    writeSkill("tidy-css");
    writeAgent("helper");
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    const details = found!.details!.join("\n");
    expect(details).toContain(path.join(".test-host", "claude-code", "skills", "tidy-css", "SKILL.md"));
    expect(details).toContain("`tmb skill install tidy-css --role <role>`");
    expect(details).toContain(path.join(".test-host", "claude-code", "agents", "helper.md"));
    expect(details).toContain("team_role_create");
    expect(found!.details).toHaveLength(2);
  });

  test("leaves out an unmarked folder named as a skill tmb ships, which the host files check names; another one stays listed", () => {
    writeSkill("tmb-docs");
    expect(extensions()[0]!.status).toBe("ok");
    writeSkill("tidy-css");
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    expect(found!.details).toHaveLength(1);
    expect(found!.details![0]).toContain("tidy-css");
  });

  test("checks each host set up, not only one: an untracked skill in a second host's folder is named beside the first's", () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    writeSkill("tidy-css");
    const codexFile = testHost("codex", "Codex").projectSkills!.skillFile(project, "tidy-js");
    mkdirSync(path.dirname(codexFile), { recursive: true });
    writeFileSync(codexFile, `---\nname: tidy-js\ndescription: "Tidies things."\n---\n\nTidy.\n`);
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    const details = found!.details!.join("\n");
    expect(details).toContain(path.join(".test-host", "claude-code", "skills", "tidy-css", "SKILL.md"));
    expect(details).toContain(path.relative(project, codexFile));
  });

  test("leaves out an agent file a created role names, and a skill folder with tmb's mark", () => {
    withStore(project, (store) => store.createRole(PLANNER, { name: "helper", purpose: "Helps.", prompt: "Help." }));
    writeAgent("helper");
    const shipped = writeSkill("tmb-software-planning");
    writeFileSync(shipped, "# tmb's mark\n");
    expect(extensions()[0]!.status).toBe("ok");
  });

  test("names an installed skill whose SKILL.md is missing, with remove or restore", () => {
    const file = installSkill("tidy-css");
    rmSync(path.dirname(file), { recursive: true });
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    expect(found!.details).toHaveLength(1);
    expect(found!.details![0]).toContain("tidy-css is installed but");
    expect(found!.details![0]).toContain("`tmb skill restore`");
    expect(found!.details![0]).toContain("`tmb skill remove tidy-css`");
  });

  test("names a copy whose files differ from the approved hash with skill install", async () => {
    const file = writeSkill("tidy-css");
    addTestCase(path.dirname(file));
    expect((await runSkill(project, ["install", "tidy-css", "--role", "worker"], [{ ...host, writeRoles: () => [] }])).code).toBe(0);
    expect(extensions()[0]!.status).toBe("ok");
    writeFileSync(file, "---\nname: tidy-css\ndescription: Edited.\n---\n");
    const [found] = extensions();
    expect(found!.status).toBe("warn");
    expect(found!.details).toHaveLength(1);
    expect(found!.details![0]).toContain("differs from the approved files");
    expect(found!.details![0]).toContain("skill install tidy-css --role <role>` again to approve the edit");
  });

  test("a published copy whose files differ is settled by approving the edit, a restore or a new draft", () => {
    const commit = "a".repeat(40);
    writeSkill("tidy-css");
    withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name: "tidy-css", source: `https://example.com/r.git#css@${commit}`, attachments: [{ roles: ["worker"], commit, sha256: "b".repeat(64) }] }, HUMAN));
    const [detail] = extensions()[0]!.details!;
    expect(detail).toContain("`tmb skill restore`");
    expect(detail).toContain("skill install tidy-css --role <role>` again to approve the edit");
    expect(detail).toContain(`skill draft --from https://example.com/r.git --path css --commit ${commit}`);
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
    expect(line).toContain("and the draft command it prints");
    expect(line).not.toContain("skill install pdf-forms --role");
  });

  test("leaves the credentials out of a broken published skill's source and of its vet command", () => {
    const sha = "a".repeat(40);
    withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name: "pdf-forms", source: `https://ana:made-up-secret@example.com/o/r.git#skills/pdf-forms@${sha}`, broken: true }, HUMAN));
    const line = extensions()[0]!.details!.find((detail) => detail.includes("pdf-forms"))!;
    expect(line).toContain(`the published skill from https://example.com/o/r.git#skills/pdf-forms@${sha}`);
    expect(line).toContain(`tmb skill vet --from https://example.com/o/r.git --path skills/pdf-forms --ref ${sha}`);
    expect(line).not.toContain("made-up-secret");
  });

  test("quotes the url and path of a broken published skill as one shell word each, as vet's install line does", () => {
    const sha = "a".repeat(40);
    const url = "file:///my repo/it's";
    const folder = "skills/pdf forms";
    withStore(project, (store) => store.recordExtensionInstall({ kind: "skill", name: "pdf-forms", source: `${url}#${folder}@${sha}`, attachments: [{ roles: ["worker"], commit: sha, sha256: "b".repeat(64) }], broken: true }, HUMAN));
    const line = extensions()[0]!.details!.find((detail) => detail.includes("pdf-forms"))!;
    expect(line).toContain(`\`tmb skill vet --from 'file:///my repo/it'\\''s' --path 'skills/pdf forms' --ref ${sha}\``);
  });
});

describe("at a session start", () => {
  test("an installed skill whose SKILL.md is missing is marked broken once, and nothing else changes", () => {
    const gone = installSkill("tidy-css");
    installSkill("kept-skill");
    rmSync(path.dirname(gone), { recursive: true });
    const line = missingSkillsLine(project, host);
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
    expect(missingSkillsLine(project, host)).toBeNull();
    expect(withStore(project, (store) => store.newestEventId())).toBe(after.newest);
  });

  test("says nothing and writes nothing when every installed skill's file is there", () => {
    installSkill("tidy-css");
    const before = withStore(project, (store) => store.newestEventId());
    expect(missingSkillsLine(project, host)).toBeNull();
    expect(withStore(project, (store) => store.newestEventId())).toBe(before);
  });

  test("when a second host is added and lacks the skill, marks nothing broken and names skill restore", () => {
    installSkill("tidy-css");
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const codex = testHost("codex", "Codex");
    const before = withStore(project, (store) => store.newestEventId());
    const line = missingSkillsLine(project, codex, [host, codex]);
    expect(line).toContain("tidy-css");
    expect(line).toContain("skill restore");
    expect(withStore(project, (store) => store.findExtension("skill", "tidy-css", "project")!.state)).toBe("installed");
    expect(withStore(project, (store) => store.newestEventId())).toBe(before);
  });
});

