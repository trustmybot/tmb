// The Codex adapter's role and skill files: one .codex/agents/<role>.toml per subagent role and tmb's
// skills in .agents/skills/<name>/SKILL.md, marked as tmb's, kept as the Human's once edited, named by
// doctor when missing or stale, kept out of git, and taken out by remove.
import { anchorsOf } from "../../../../scripts/markdown-links.ts";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, CodexAdapter } from "../../../../src/adapters/codex/index.ts";
import { ClaudeCodeAdapter } from "../../../../src/adapters/claude-code/index.ts";
import { excludeLines, statusLines } from "../../../lib/git.ts";
import { CODEX_MODELS } from "../../../../src/adapters/codex/host.ts";
import { agentFileText, CodexRoleFiles } from "../../../../src/adapters/codex/role-files.ts";
import type { Skill, SubagentRole } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { handleEvent, openRecord } from "../../../lib/record.ts";
import { referenceFiles } from "../skill-reference-fixtures.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const COMMAND = ["/opt/tmb/bin/tmb"];
const MARKER = "# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.";

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-roles-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const agentFile = (name: string) => path.join(dir, ".codex", "agents", `${name}.toml`);
const skillFile = (name: string) => path.join(dir, ".agents", "skills", name, "SKILL.md");
const parsedAgent = (name: string) => Bun.TOML.parse(readFileSync(agentFile(name), "utf8")) as Record<string, unknown>;

/** tmb's skills, by their folders in the repository. */
const SKILL_NAMES = readdirSync(path.join(REPO_ROOT, "prompts", "skills")).sort();

/** The worker and the reviewer, made up as far as their role files need: each runs commands, as the shipped ones do. */
const ROLES: SubagentRole[] = ["worker", "reviewer"].map((name) => ({ name, description: `The ${name}.`, prompt: `You are the ${name}.\n`, capabilities: ["read-files", "run-commands"], model: "opus", effort: "medium" }));

const role = (extra: Partial<SubagentRole> = {}): SubagentRole => ({ name: "helper", description: "Helps.", prompt: "Help.\n", capabilities: ["read-files"], ...extra });

describe("role files", () => {
  test("setup writes an agent file for the worker and the reviewer, on gpt-6.2-sol at medium effort", () => {
    const lines = adapter.setup(dir, COMMAND);
    for (const { name } of ROLES) {
      expect(lines).toContain(`Wrote the ${name} role to .codex/agents/${name}.toml.`);
      expect(readFileSync(agentFile(name), "utf8").startsWith(`${MARKER}\n# checksum: sha256:`)).toBe(true);
      expect(parsedAgent(name)).toMatchObject({ name, model: "gpt-6.2-sol", model_reasoning_effort: "medium" });
    }
  });

  test("an agent file holds its role's name, description and prompt, with the counterpart of its model", () => {
    adapter.writeRoles(dir, ROLES);
    for (const shipped of ROLES) {
      expect(parsedAgent(shipped.name)).toEqual({ name: shipped.name, description: shipped.description, model: "gpt-6.2-sol", model_reasoning_effort: "medium", developer_instructions: shipped.prompt });
    }
  });

  test("a pair the Human set wins over the counterpart, the session's included, and a model Codex does not know is refused", () => {
    adapter.setup(dir, COMMAND);
    const opened = openRecord({}, dir);
    const setCodexModels = (models: Record<string, { model: string; effort?: string }>) => opened.set("role_models", { codex: models });
    try {
      for (const model of CODEX_MODELS) expect(() => setCodexModels({ worker: { model } })).not.toThrow();
      for (const model of ["opus", "another-model"]) expect(() => setCodexModels({ worker: { model } })).toThrow(`codex does not know the model "${model}"`);
      setCodexModels({ worker: { model: "gpt-6-luna", effort: "high" }, reviewer: { model: "session" } });
    } finally {
      opened.store.close();
    }
    adapter.setup(dir, COMMAND);
    expect(parsedAgent("worker")).toMatchObject({ model: "gpt-6-luna", model_reasoning_effort: "high" });
    expect(parsedAgent("reviewer")).not.toHaveProperty("model");
    expect(parsedAgent("reviewer")).not.toHaveProperty("model_reasoning_effort");
  });

  test("a role on a Codex model gets model and model_reasoning_effort, one on opus its counterpart with the role's effort; any other model, the session's included, gets neither", () => {
    const codexModels = ["codex-test-model"];
    const parse = (r: SubagentRole) => Bun.TOML.parse(agentFileText(r, codexModels)) as Record<string, unknown>;
    expect(parse(role({ model: "codex-test-model", effort: "low" }))).toMatchObject({ model: "codex-test-model", model_reasoning_effort: "low" });
    const noEffort = parse(role({ model: "codex-test-model" }));
    expect(noEffort.model).toBe("codex-test-model");
    expect(noEffort).not.toHaveProperty("model_reasoning_effort");
    expect(parse(role({ model: "opus", effort: "high" }))).toMatchObject({ model: "gpt-6.2-sol", model_reasoning_effort: "high" });
    for (const model of ["session", "another-model", "constructor", undefined]) {
      const parsed = parse(role({ model, effort: "high" }));
      expect(parsed).not.toHaveProperty("model");
      expect(parsed).not.toHaveProperty("model_reasoning_effort");
    }
  });

  test("tmb's Codex models are the ones real codex-cli 0.179.0 runs used, which a role's agent file then names", () => {
    expect(CODEX_MODELS).toEqual(["gpt-6.2-sol", "gpt-6-luna"]);
    for (const model of CODEX_MODELS) expect(Bun.TOML.parse(agentFileText(role({ model, effort: "medium" })))).toMatchObject({ model, model_reasoning_effort: "medium" });
  });

  test("the role files write the model only from the Codex models they are given", () => {
    const files = new CodexRoleFiles(["codex-test-model"]);
    files.setUp(dir, [role({ model: "codex-test-model", effort: "medium" })]);
    expect(parsedAgent("helper")).toMatchObject({ model: "codex-test-model", model_reasoning_effort: "medium" });
    expect(Bun.TOML.parse(agentFileText(role({ model: "codex-test-model" })))).not.toHaveProperty("model");
  });

  test("the prompt round-trips through TOML whatever it holds", () => {
    const prompt = 'Quotes """ and \'\'\' and "one", a \\ backslash, a tab\there, a bell \u0007, a DEL \u007f and a line\r\nend\\\n';
    expect((Bun.TOML.parse(agentFileText(role({ prompt }))) as Record<string, unknown>).developer_instructions).toBe(`${prompt.trimEnd()}\n`);
  });

  test("a refresh over the earlier tmb-codebase-upkeep skill leaves tmb-code-cleanup alone, and keeps a copy the Human edited", () => {
    adapter.setup(dir, COMMAND);
    // The same file under the folder's earlier name, as an earlier build left it.
    const earlier = () => renameSync(path.dirname(skillFile("tmb-code-cleanup")), path.dirname(skillFile("tmb-codebase-upkeep")));
    const skills = () => readdirSync(path.join(dir, ".agents", "skills")).sort();
    earlier();
    expect(skills()).not.toEqual(SKILL_NAMES);
    adapter.refresh(dir, COMMAND);
    expect(skills()).toEqual(SKILL_NAMES);

    earlier();
    const edited = `${readFileSync(skillFile("tmb-codebase-upkeep"), "utf8")}My own step.\n`;
    writeFileSync(skillFile("tmb-codebase-upkeep"), edited);
    adapter.refresh(dir, COMMAND);
    expect(readFileSync(skillFile("tmb-codebase-upkeep"), "utf8")).toBe(edited);
    expect(skills()).toEqual([...SKILL_NAMES, "tmb-codebase-upkeep"].sort());
  });

  test("writeRoles writes the roles given and takes out tmb's file of a role no longer listed", () => {
    adapter.setup(dir, COMMAND);
    const lines = adapter.writeRoles(dir, [...ROLES, role()]);
    expect(lines).toContain("Wrote the helper role to .codex/agents/helper.toml.");
    expect(adapter.writeRoles(dir, ROLES)).toContain("Removed tmb's role file .codex/agents/helper.toml, for a role this version no longer has.");
    expect(existsSync(agentFile("helper"))).toBe(false);
  });

  test("an agent file that is not tmb's is left alone", () => {
    adapter.setup(dir, COMMAND);
    writeFileSync(agentFile("worker"), 'name = "worker"\ndescription = "mine"\ndeveloper_instructions = "mine"\n');
    expect(adapter.setup(dir, COMMAND)).toContain(".codex/agents/worker.toml is not tmb's, so it was kept as it is and the worker role was not written.");
    expect(adapter.teamFiles.agentFiles(dir).map(({ name, tmb }) => ({ name, tmb }))).toEqual([
      { name: "reviewer", tmb: true },
      { name: "worker", tmb: false },
    ]);
    adapter.remove(dir);
    expect(readFileSync(agentFile("worker"), "utf8")).toContain("mine");
  });

  test("setup writes a created role with former skill and tool names updated, leaving the stored prompt unchanged", () => {
    const prompt = "Load tmb-codebase-upkeep and tmb-planning, call team_role_change, and ignore my-tmb-codebase-upkeep or team_role_change_log.";
    const opened = openRecord({}, dir);
    try {
      opened.store.createRole({ kind: "human" }, { name: "janitor", purpose: "Tidies code.", prompt });
    } finally {
      opened.store.close();
    }
    adapter.setup(dir, COMMAND);
    const instructions = parsedAgent("janitor").developer_instructions as string;
    expect(instructions).toContain("Load tmb-code-cleanup and tmb-software-planning, call team_role_permission_set, and ignore my-tmb-codebase-upkeep or team_role_change_log.");

    const reread = openRecord({}, dir);
    try {
      expect(reread.store.listRoles().find((entry) => entry.name === "janitor")!.prompt).toBe(prompt);
    } finally {
      reread.store.close();
    }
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
  });
});

describe.each([
  [".agents", () => new CodexAdapter()],
  [".claude", () => new ClaudeCodeAdapter()],
] as const)("skill upgrade in %s", (hostFolder, newHost) => {
  const releasedReference = {
    path: "references/patterns.md",
    text: readFileSync(new URL("../fixtures/retired-skill-creator-patterns.md", import.meta.url), "utf8"),
  };
  const creator: Skill = {
    name: "tmb-skill-creator",
    description: "Create skills.",
    prompt: "Read [patterns](references/patterns.md) before creating a skill.\n",
    references: [releasedReference],
  };
  const promptEngineering: Skill = {
    name: "tmb-prompt-engineering",
    description: "Write prompts and skills.",
    prompt: "Read [skill authoring](references/skills.md) before writing a skill.\n",
    references: [{ path: "references/skills.md", text: "# Skill authoring\n" }],
  };
  const skillPath = (skill: Skill, file = "SKILL.md") => path.join(dir, hostFolder, "skills", skill.name, file);

  function startUpgrade(previous: Skill = creator) {
    const host = newHost();
    const files = host.parts.skillFiles;
    const write = files.write.bind(files);
    let catalog = [previous];
    spyOn(files, "write").mockImplementation((projectDir) => write(projectDir, catalog));
    host.setup(dir, COMMAND);
    catalog = [promptEngineering];
    return {
      host,
      refresh: () => host instanceof CodexAdapter ? host.refresh(dir, COMMAND) : host.setup(dir, COMMAND),
    };
  }

  test("retires the unchanged creator and installs only the new skill on repeated refresh", () => {
    const { host, refresh } = startUpgrade();
    const retired = path.relative(dir, skillPath(creator));
    const installed = path.relative(dir, skillPath(promptEngineering));
    expect(readFileSync(skillPath(creator, releasedReference.path), "utf8")).toBe(releasedReference.text);

    const lines = refresh();
    expect(lines).toContain(`Removed tmb's skill file ${retired}, for a skill this version no longer has.`);
    expect(lines).toContain(`Wrote the tmb-prompt-engineering skill to ${installed}.`);
    expect(existsSync(path.dirname(skillPath(creator)))).toBe(false);
    expect(host.teamFiles.skillFolders(dir)).toEqual([promptEngineering.name]);
    expect(host.projectSkills.skillFile(dir, promptEngineering.name)).toBe(skillPath(promptEngineering));
    const main = readFileSync(skillPath(promptEngineering), "utf8");
    expect(main).toContain('name: "tmb-prompt-engineering"');
    expect(main).toContain(promptEngineering.prompt);
    expect(readFileSync(skillPath(promptEngineering, "references/skills.md"), "utf8")).toBe("# Skill authoring\n");

    expect(refresh()).toContain(`${installed} already holds the tmb-prompt-engineering skill; nothing to change.`);
    expect(readFileSync(skillPath(promptEngineering), "utf8")).toBe(main);
    expect(host.teamFiles.skillFolders(dir)).toEqual([promptEngineering.name]);
  });

  test("keeps an edited creator main file and its reference alongside the new skill", () => {
    const { refresh } = startUpgrade();
    const main = skillPath(creator);
    const edited = `${readFileSync(main, "utf8")}My own step.\n`;
    writeFileSync(main, edited);

    const lines = refresh();
    expect(lines).toContain(`${path.relative(dir, main)} differs from what tmb wrote, so it was kept as yours; this version no longer has that skill, so delete the file once you no longer want it.`);
    expect(readFileSync(main, "utf8")).toBe(edited);
    expect(readFileSync(skillPath(creator, releasedReference.path), "utf8")).toBe(releasedReference.text);
    expect(readFileSync(skillPath(promptEngineering), "utf8")).toContain(promptEngineering.prompt);
  });

  test("keeps a handwritten skill and its references at the new name on repeated refresh", () => {
    const { host, refresh } = startUpgrade();
    const main = skillPath(promptEngineering);
    const reference = skillPath(promptEngineering, "references/skills.md");
    const handwritten = "---\nname: tmb-prompt-engineering\ndescription: My own skill\n---\n\nUse my own procedure.\n";
    mkdirSync(path.dirname(reference), { recursive: true });
    writeFileSync(main, handwritten);
    writeFileSync(reference, "My own reference.\n");

    const kept = `${path.relative(dir, main)} is not tmb's, so it was kept as it is and the tmb-prompt-engineering skill was not written.`;
    expect(refresh()).toContain(kept);
    expect(refresh()).toContain(kept);
    expect(host.projectSkills.isTmbSkill(main)).toBe(false);
    expect(readFileSync(main, "utf8")).toBe(handwritten);
    expect(readFileSync(reference, "utf8")).toBe("My own reference.\n");
    expect(readFileSync(skillPath(creator, releasedReference.path), "utf8")).toBe(releasedReference.text);
  });

  test("renders working role links through a handwritten collision and migrates them after resolution", () => {
    const host = newHost();
    const oldEvaluation = `${hostFolder}/skills/tmb-skill-creator/references/evaluation.md`;
    const oldMainPath = `${hostFolder}/skills/tmb-skill-creator/SKILL.md`;
    const newEvaluation = `${hostFolder}/skills/tmb-prompt-engineering/references/evaluation.md`;
    const newInstallation = `${hostFolder}/skills/tmb-prompt-engineering/references/installation.md`;
    const customLink = `[My evaluation](${newEvaluation}#evaluate-skill-behavior)`;
    const formerMainLink = `[Published skills](${oldMainPath}#a-published-skill-vet-it-draft-it-fit-it)`;
    const formerEvaluationLink = `[Evaluation](${oldEvaluation}#minimal-fixture)`;
    const prompt = `Read ${formerMainLink}, ${formerEvaluationLink}, and ${customLink}. Call team_role_change if needed.`;
    const opened = openRecord({}, dir);
    try {
      opened.store.createRole({ kind: "human" }, { name: "skill-editor", purpose: "Edits skills.", prompt });
      opened.store.createRole({ kind: "human" }, { name: "custom-author", purpose: "Edits custom skills.", prompt: customLink });
    } finally {
      opened.store.close();
    }
    const formerEvaluation = "# Minimal fixture\n\nFormer evaluation.\n";
    const shippedCreator = {
      ...creator,
      prompt: `${creator.prompt}\n## A published skill: vet it, draft it, fit it\n`,
      references: [releasedReference, { path: "references/evaluation.md", text: formerEvaluation }],
    };
    host.parts.skillFiles.write(dir, [shippedCreator]);
    const oldMain = readFileSync(skillPath(creator), "utf8");
    const custom = skillPath(promptEngineering);
    const customRef = skillPath(promptEngineering, "references/custom.md");
    const customEvaluation = "# Evaluate skill behavior\n\nMy own evaluation.\n";
    const handwritten = "---\nname: tmb-prompt-engineering\ndescription: My own skill\n---\n";
    mkdirSync(path.dirname(customRef), { recursive: true });
    writeFileSync(custom, handwritten);
    writeFileSync(customRef, "My own reference.\n");
    writeFileSync(path.join(dir, newEvaluation), customEvaluation);

    const refresh = () => host instanceof CodexAdapter ? host.refresh(dir, COMMAND) : host.setup(dir, COMMAND);
    const roleText = (name: string) => readFileSync(host.parts.roleFiles.filePath(dir, name), "utf8");
    const claim = (hostSessionId: string, role: string) => handleEvent({
      type: "session-start",
      projectDir: dir,
      unattended: true,
      host: host.id,
      hostSessionId,
      folder: dir,
      start: { line: `agent=${role}`, id: hostSessionId },
      prompt: "Edit a skill.",
    }).context;

    for (let pass = 0; pass < 2; pass++) {
      const lines = refresh();
      expect(lines.some((line) => line.includes(`${path.relative(dir, custom)} is not tmb's`))).toBe(true);
      expect(readFileSync(custom, "utf8")).toBe(handwritten);
      expect(readFileSync(customRef, "utf8")).toBe("My own reference.\n");
      expect(readFileSync(path.join(dir, newEvaluation), "utf8")).toBe(customEvaluation);
      expect(readFileSync(skillPath(creator), "utf8")).toBe(oldMain);
      expect(readFileSync(path.join(dir, oldEvaluation), "utf8")).toBe(formerEvaluation);
      const mixed = roleText("skill-editor");
      expect(mixed).toContain(formerMainLink);
      expect(mixed).toContain(formerEvaluationLink);
      expect(mixed).toContain(customLink);
      expect(mixed).toContain("team_role_permission_set");
      expect(roleText("custom-author")).toContain(customLink);
    }
    const claimed = claim("collision", "skill-editor");
    expect(claimed).toContain(formerMainLink);
    expect(claimed).toContain(formerEvaluationLink);
    expect(claimed).toContain(customLink);
    expect(claimed).toContain(skillPath(creator));
    expect(claim("custom-collision", "custom-author")).toContain(customLink);
    const gaps = host.wiringGaps(dir, COMMAND);
    expect(gaps.some((gap) => gap.includes(`${path.relative(dir, custom)} is not tmb's`))).toBe(true);
    expect(gaps.some((gap) => gap.includes(`${path.relative(dir, skillPath(creator))} is tmb's skill file for a skill this version no longer has`))).toBe(false);

    rmSync(custom);
    rmSync(path.join(dir, newEvaluation));
    refresh();
    expect(existsSync(skillPath(creator))).toBe(false);
    expect(existsSync(skillPath(creator, releasedReference.path))).toBe(false);
    expect(readFileSync(customRef, "utf8")).toBe("My own reference.\n");
    expect(anchorsOf(readFileSync(path.join(dir, newInstallation), "utf8")).has("published-skills")).toBe(true);
    expect(anchorsOf(readFileSync(path.join(dir, newEvaluation), "utf8")).has("skill-fixtures")).toBe(true);
    const resolved = claim("resolved", "skill-editor");
    for (const text of [roleText("skill-editor"), resolved]) {
      expect(text).toContain(`[Published skills](${newInstallation}#published-skills)`);
      expect(text).toContain(`[Evaluation](${newEvaluation}#skill-fixtures)`);
      expect(text).toContain(customLink);
      expect(text).not.toContain(oldMainPath);
      expect(text).not.toContain(oldEvaluation);
    }
    expect(roleText("custom-author")).toContain(customLink);
    expect(claim("custom-resolved", "custom-author")).toContain(customLink);
  });

  test("retires the creator trigger while preserving edited, unknown and user-added references", () => {
    const unknown = { path: "references/unknown.md", text: "An older reference.\n" };
    const { refresh } = startUpgrade({ ...creator, references: [releasedReference, unknown] });
    const editedPath = skillPath(creator, releasedReference.path);
    const edited = `${releasedReference.text}My own note.\n`;
    const addition = skillPath(creator, "references/my-notes.md");
    writeFileSync(editedPath, edited);
    writeFileSync(addition, "My own notes.\n");

    refresh();
    refresh();
    expect(existsSync(skillPath(creator))).toBe(false);
    expect(readFileSync(editedPath, "utf8")).toBe(edited);
    expect(readFileSync(skillPath(creator, unknown.path), "utf8")).toBe(unknown.text);
    expect(readFileSync(addition, "utf8")).toBe("My own notes.\n");
    expect(readFileSync(skillPath(promptEngineering), "utf8")).toContain(promptEngineering.prompt);
  });

  test("an explicit uninstall still removes references recorded by the creator", () => {
    const { host } = startUpgrade();
    writeFileSync(skillPath(creator, releasedReference.path), "My own note.\n");

    host.remove(dir);
    expect(existsSync(path.dirname(skillPath(creator)))).toBe(false);
  });
});

describe("remove", () => {
  test("takes out tmb's agent and skill files and the folders it made, leaving none of tmb's", () => {
    adapter.setup(dir, COMMAND);
    const lines = adapter.remove(dir);
    expect(lines).toContain("Removed tmb's role file .codex/agents/worker.toml.");
    expect(lines).toContain("Removed tmb's skill file .agents/skills/tmb-software-planning/SKILL.md.");
    expect(lines).toContain("Removed the now-empty .agents/ tmb created.");
    expect(existsSync(path.join(dir, ".codex"))).toBe(false);
    expect(existsSync(path.join(dir, ".agents"))).toBe(false);
    expect(adapter.ownFiles(dir)).toEqual([]);
  });

  test("keeps the .agents folder the Human had", () => {
    mkdirSync(path.join(dir, ".agents"));
    adapter.setup(dir, COMMAND);
    const lines = adapter.remove(dir);
    expect(lines).not.toContain("Removed the now-empty .agents/ tmb created.");
    expect(existsSync(path.join(dir, ".agents"))).toBe(true);
    expect(existsSync(path.join(dir, ".agents", "skills"))).toBe(false);
  });
});

describe("edits, conflicts and gaps", () => {
  test("an edited role or skill file is kept as the Human's and reported as a conflict", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.conflicts(dir)).toEqual([]);
    writeFileSync(agentFile("worker"), `${readFileSync(agentFile("worker"), "utf8")}# mine\n`);
    writeFileSync(skillFile("tmb-software-planning"), `${readFileSync(skillFile("tmb-software-planning"), "utf8")}mine\n`);
    const edited = [readFileSync(agentFile("worker"), "utf8"), readFileSync(skillFile("tmb-software-planning"), "utf8")];

    const lines = adapter.setup(dir, COMMAND);
    expect(lines).toContain(".codex/agents/worker.toml differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's worker role back.");
    expect(lines).toContain(".agents/skills/tmb-software-planning/SKILL.md differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's tmb-software-planning skill back.");
    expect([readFileSync(agentFile("worker"), "utf8"), readFileSync(skillFile("tmb-software-planning"), "utf8")]).toEqual(edited);
    expect(adapter.conflicts(dir)).toEqual([
      { file: ".codex/agents/worker.toml", shipped: true },
      { file: ".agents/skills/tmb-software-planning/SKILL.md", shipped: true },
    ]);
    expect(adapter.wiringGaps(dir)).toEqual([
      ".codex/agents/worker.toml differs from what tmb wrote and is kept as yours; tmb leaves it alone",
      ".agents/skills/tmb-software-planning/SKILL.md differs from what tmb wrote and is kept as yours; tmb leaves it alone",
    ].map((line) => line.split("/").join(path.sep)));
  });

  test("doctor's gaps name a missing or stale role or skill file, and none once setup wrote them", () => {
    adapter.setup(dir, COMMAND);
    expect(adapter.wiringGaps(dir)).toEqual([]);
    adapter.writeRoles(dir, [role({ name: "worker", prompt: "An older prompt.\n" }), ROLES[1]!]);
    rmSync(agentFile("reviewer"));
    rmSync(skillFile("tmb-docs"));
    expect(adapter.wiringGaps(dir).sort()).toEqual(
      [
        `${path.join(".codex", "agents", "reviewer.toml")} is missing: the reviewer role is not written`,
        `${path.join(".codex", "agents", "worker.toml")} is not this version's worker role`,
        `${path.join(".agents", "skills", "tmb-docs", "SKILL.md")} is missing: the tmb-docs skill is not written`,
      ].sort(),
    );
  });
});

describe.skipIf(process.platform === "win32")(".git/info/exclude", () => {
  test("setup keeps each file and folder of tmb's out of git in one line, once, and no file of the Human's", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    mkdirSync(path.join(dir, ".codex", "agents"), { recursive: true });
    mkdirSync(path.join(dir, ".agents", "skills", "mine"), { recursive: true });
    writeFileSync(path.join(dir, ".codex", "agents", "mine.toml"), "name = 'mine'\n");
    writeFileSync(path.join(dir, ".agents", "skills", "mine", "SKILL.md"), "mine\n");
    const lines = adapter.setup(dir, COMMAND);
    expect(lines.filter((line) => line.includes(".git/info/exclude"))).toHaveLength(1);
    const excluded = excludeLines(dir);
    expect(excluded).toEqual(expect.arrayContaining(["/.tmb/", "/.codex/agents/worker.toml", "/.codex/agents/reviewer.toml", "/.agents/skills/tmb-software-planning/"]));
    expect(excluded.filter((line) => /config\.toml|hooks\.json/.test(line))).toEqual([]);
    expect(existsSync(path.join(dir, ".gitignore"))).toBe(false);
    expect(statusLines(dir)).toEqual(["?? .agents/skills/mine/SKILL.md", "?? .codex/agents/mine.toml"]);

    expect(adapter.setup(dir, COMMAND).filter((line) => line.includes(".git/info/exclude"))).toEqual([]);
    expect(excludeLines(dir)).toEqual(excluded);
  });

  test("a project an earlier tmb set up, with its lines in .gitignore, gets the missing ones and no change to .gitignore", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    adapter.setup(dir, COMMAND);
    writeFileSync(path.join(dir, ".gitignore"), ".tmb/\n.codex/agents/worker.toml\n");
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "/mine\n");
    expect(statusLines(dir)).toContain("?? .agents/skills/tmb-software-planning/SKILL.md");
    adapter.setup(dir, COMMAND);
    expect(statusLines(dir)).toEqual(["?? .gitignore"]);
    expect(readFileSync(path.join(dir, ".gitignore"), "utf8")).toBe(".tmb/\n.codex/agents/worker.toml\n");
    expect(excludeLines(dir)).not.toContain("/.tmb/");
    expect(excludeLines(dir)).not.toContain("/.codex/agents/worker.toml");
    expect(excludeLines(dir)).toContain("/.codex/agents/reviewer.toml");
  });

  test("remove takes its lines out, keeps the Human's, and keeps the record's while the record stays", () => {
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "/mine\n");
    adapter.setup(dir, COMMAND);
    adapter.remove(dir);
    expect(excludeLines(dir)).toEqual(["/mine", "/.tmb/"]);
  });
});
