import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter, roleFiles, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import { roleFileText } from "../../../../src/adapters/claude-code/role-files.ts";
import { skillFileText } from "../../../../src/adapters/claude-code/skill-files.ts";
import { parseRoleFolder, parseSkillFolder, type Skill, SKILLS, skillOf, SUBAGENT_ROLES, withRules } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const FIXTURE: Skill = { name: "tmb-fixture", description: "For a test: when a test runs, with a colon", prompt: "# Fixture\n\nDo the step.\n" };
const OTHER: Skill = { name: "tmb-other", description: "Another", prompt: "Other." };
const BINARY = [path.join(tmpdir(), "tmb bin", "tmb")];

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-skills-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Every file under a folder, by its path inside it, sorted. */
function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

function writeHumanSkill(name: string, text: string): string {
  const file = skillFiles.filePath(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

describe("skill files", () => {
  test("write each skill as SKILL.md in its own folder, with its name, description and procedure, marked as tmb's", () => {
    expect(skillFiles.write(project, [FIXTURE, OTHER])).toEqual({ written: ["tmb-fixture", "tmb-other"], current: [], notOurs: [], removed: [] });
    expect(skillFiles.filePath(project, "tmb-fixture")).toBe(path.join(project, ".claude", "skills", "tmb-fixture", "SKILL.md"));

    const text = readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8");
    expect(text).toBe(skillFileText(FIXTURE));
    const [, frontmatter, body] = text.split(/^---$/m);
    expect(frontmatter).toContain("# Written by tmb init");
    expect(frontmatter).toContain('name: "tmb-fixture"');
    expect(frontmatter).toContain('description: "For a test: when a test runs, with a colon"');
    expect(body!.trim()).toBe(FIXTURE.prompt.trim());
  });

  test("a second write changes nothing, and a changed skill rewrites tmb's own file", () => {
    skillFiles.write(project, [FIXTURE]);
    expect(skillFiles.write(project, [FIXTURE])).toEqual({ written: [], current: ["tmb-fixture"], notOurs: [], removed: [] });

    const changed = { ...FIXTURE, prompt: "Changed." };
    expect(skillFiles.write(project, [changed]).written).toEqual(["tmb-fixture"]);
    expect(readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8")).toBe(skillFileText(changed));
  });

  test("never overwrite or remove a skill file tmb did not write", () => {
    const human = "---\nname: tmb-fixture\ndescription: mine\n---\n\nThe Human's own skill.\n";
    const file = writeHumanSkill("tmb-fixture", human);
    expect(skillFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: ["tmb-fixture"], removed: [] });
    expect(skillFiles.remove(project)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(human);
  });

  test("a skill this version no longer has loses its file of tmb's, and a skill of the Human's stays", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    skillFiles.write(project, [FIXTURE, OTHER]);

    expect(skillFiles.write(project, [OTHER])).toEqual({ written: [], current: ["tmb-other"], notOurs: [], removed: [skillFiles.filePath(project, "tmb-fixture")] });
    expect(existsSync(path.dirname(skillFiles.filePath(project, "tmb-fixture")))).toBe(false);
    expect(existsSync(human)).toBe(true);
  });

  test("remove deletes only tmb's files and folders, and the skills folder once it is empty", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    skillFiles.write(project, [FIXTURE, OTHER]);

    expect(skillFiles.remove(project)).toEqual([skillFiles.filePath(project, "tmb-fixture"), skillFiles.filePath(project, "tmb-other")]);
    expect(readdirSync(skillFiles.dir(project))).toEqual(["helper"]);
    expect(existsSync(human)).toBe(true);

    rmSync(path.dirname(human), { recursive: true });
    skillFiles.write(project, [OTHER]);
    skillFiles.remove(project);
    expect(existsSync(skillFiles.dir(project))).toBe(false);
  });

  test("doctor names a missing, changed, foreign or left-over skill file, and nothing once init wrote them", () => {
    expect(skillFiles.gaps(project, [FIXTURE])).toEqual([`${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} is missing: the tmb-fixture skill is not written`]);
    skillFiles.write(project, [FIXTURE, OTHER]);
    expect(skillFiles.gaps(project, [FIXTURE, OTHER])).toEqual([]);
    expect(skillFiles.gaps(project, [{ ...FIXTURE, prompt: "New." }, OTHER])).toEqual([
      `${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} is not this version's tmb-fixture skill`,
    ]);
    expect(skillFiles.gaps(project, [FIXTURE])).toEqual([
      `${path.join(".claude", "skills", "tmb-other", "SKILL.md")} is tmb's skill file for a skill this version no longer has`,
    ]);
  });

  test("a skill's license, compatibility, metadata and allowed-tools reach its SKILL.md unchanged, in the spec's order after name and description", () => {
    const skill = skillOf(
      parseSkillFolder(
        "tmb-fixture",
        '---\nname: tmb-fixture\ndescription: For a test: with a colon\nlicense: Apache-2.0\ncompatibility: Needs git, "bun" and a shell\nmetadata:\n  mcp-server: tmb\n  version: 1.0\nallowed-tools: Bash(git:*) Read\n---\n\nBody\n',
      ),
    );
    skillFiles.write(project, [skill]);
    const text = readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8");
    const frontmatter = text.split(/^---$/m)[1]!;
    expect(Bun.YAML.parse(frontmatter)).toEqual({
      name: "tmb-fixture",
      description: "For a test: with a colon",
      license: "Apache-2.0",
      compatibility: 'Needs git, "bun" and a shell',
      metadata: { "mcp-server": "tmb", version: "1.0" },
      "allowed-tools": "Bash(git:*) Read",
    });
    const keys = frontmatter.split("\n").filter((line) => /^[a-z-]+:/.test(line)).map((line) => line.slice(0, line.indexOf(":")));
    expect(keys).toEqual(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
    expect(skillFiles.gaps(project, [skill])).toEqual([]);
  });

  test("a skill with no optional field writes only its name and description", () => {
    skillFiles.write(project, [FIXTURE]);
    const frontmatter = readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8").split(/^---$/m)[1]!;
    expect(Object.keys(Bun.YAML.parse(frontmatter) as object)).toEqual(["name", "description"]);
  });

  function withReferences(references: Readonly<Record<string, string>>): Skill {
    return skillOf(parseSkillFolder("tmb-fixture", "---\nname: tmb-fixture\ndescription: For a test\n---\n\n# Fixture\n\nRead [the table](table.md).\n", references));
  }

  test("a skill loaded with a reference file is written with that file beside its SKILL.md, which names it as tmb's", () => {
    const withRefs = withReferences({ "table.md": "| a | b |\n", "more/notes.md": "Notes.\n" });
    const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));

    expect(skillFiles.write(project, [withRefs]).written).toEqual(["tmb-fixture"]);
    const main = readFileSync(path.join(dir, "SKILL.md"), "utf8");
    expect(main).toBe(skillFileText(withRefs));
    expect(main.split(/^---$/m)[1]).toContain('# tmb wrote these files beside this one: ["more/notes.md","table.md"]');
    expect(readFileSync(path.join(dir, "table.md"), "utf8")).toBe("| a | b |\n");
    expect(readFileSync(path.join(dir, "more", "notes.md"), "utf8")).toBe("Notes.\n");
    expect(skillFiles.gaps(project, [withRefs])).toEqual([]);
    expect(skillFiles.write(project, [withRefs])).toEqual({ written: [], current: ["tmb-fixture"], notOurs: [], removed: [] });

    // A changed or dropped reference file of tmb's is rewritten or taken out, and doctor names it first.
    const changed = withReferences({ "table.md": "| c |\n" });
    expect(skillFiles.gaps(project, [changed])).toEqual([
      `${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} is not this version's tmb-fixture skill`,
      `${path.join(".claude", "skills", "tmb-fixture", "table.md")} is not this version's reference file of the tmb-fixture skill`,
      `${path.join(".claude", "skills", "tmb-fixture", "more", "notes.md")} is tmb's reference file of the tmb-fixture skill, which this version no longer has`,
    ]);
    expect(skillFiles.write(project, [changed]).written).toEqual(["tmb-fixture"]);
    expect(readFileSync(path.join(dir, "table.md"), "utf8")).toBe("| c |\n");
    expect(existsSync(path.join(dir, "more"))).toBe(false);
    expect(skillFiles.gaps(project, [changed])).toEqual([]);

    // Only tmb's files were in the folder, so it goes with them.
    expect(skillFiles.remove(project)).toEqual([skillFiles.filePath(project, "tmb-fixture")]);
    expect(existsSync(dir)).toBe(false);
  });

  test("the Human's file and folder in tmb's skill folder survive a refresh by a newer build, doctor, and remove", () => {
    const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
    skillFiles.write(project, [withReferences({ "table.md": "| a |\n", "old/gone.md": "Gone.\n" })]);
    writeFileSync(path.join(dir, "mine.md"), "Mine.\n");
    mkdirSync(path.join(dir, "notes", "empty"), { recursive: true });
    writeFileSync(path.join(dir, "notes", "todo.md"), "Todo.\n");
    writeFileSync(path.join(dir, "old", "kept.md"), "Kept.\n");

    // The newer build no longer ships old/gone.md: tmb's copy goes, the Human's files beside it stay.
    const newer = withReferences({ "table.md": "| b |\n" });
    expect(skillFiles.write(project, [newer]).written).toEqual(["tmb-fixture"]);
    expect(existsSync(path.join(dir, "old", "gone.md"))).toBe(false);
    expect(readFileSync(path.join(dir, "old", "kept.md"), "utf8")).toBe("Kept.\n");
    expect(readFileSync(path.join(dir, "mine.md"), "utf8")).toBe("Mine.\n");
    expect(readFileSync(path.join(dir, "notes", "todo.md"), "utf8")).toBe("Todo.\n");
    expect(existsSync(path.join(dir, "notes", "empty"))).toBe(true);
    expect(skillFiles.gaps(project, [newer])).toEqual([]);

    // Remove takes tmb's SKILL.md and table.md and leaves the folder, for the Human's files are in it.
    expect(skillFiles.remove(project)).toEqual([skillFiles.filePath(project, "tmb-fixture")]);
    expect(readdirSync(dir, { recursive: true }).map(String).sort()).toEqual(["mine.md", "notes", path.join("notes", "empty"), path.join("notes", "todo.md"), "old", path.join("old", "kept.md")].sort());
  });

  test("a file of the Human's where a newer build ships a reference file is left alone, and doctor says so", () => {
    const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
    skillFiles.write(project, [withReferences({ "table.md": "| a |\n" })]);
    writeFileSync(path.join(dir, "extra.md"), "Mine.\n");

    const newer = withReferences({ "table.md": "| a |\n", "extra.md": "tmb's.\n" });
    skillFiles.write(project, [newer]);
    expect(readFileSync(path.join(dir, "extra.md"), "utf8")).toBe("Mine.\n");
    expect(readFileSync(path.join(dir, "SKILL.md"), "utf8")).toBe(skillFileText(newer, ["table.md"]));
    expect(skillFiles.gaps(project, [newer])).toEqual([
      `${path.join(".claude", "skills", "tmb-fixture", "extra.md")} is not tmb's, so the tmb-fixture skill's reference file is not written; tmb leaves it alone`,
    ]);

    skillFiles.remove(project);
    expect(readdirSync(dir)).toEqual(["extra.md"]);
  });

  test("a path out of the skill's folder in the SKILL.md's list is never tmb's", () => {
    const outside = path.join(project, "keep.md");
    writeFileSync(outside, "Keep.\n");
    const file = skillFiles.filePath(project, "tmb-fixture");
    skillFiles.write(project, [FIXTURE]);
    writeFileSync(file, readFileSync(file, "utf8").replace("---\n# Written by tmb init and deleted by tmb remove; tmb init replaces any edit.\n", (head) => `${head}# tmb wrote these files beside this one: ["../../../keep.md"]\n`));
    expect(readFileSync(file, "utf8")).toContain("../../../keep.md");

    skillFiles.remove(project);
    expect(readFileSync(outside, "utf8")).toBe("Keep.\n");
  });

  /** Rewrites tmb's SKILL.md of the fixture so its frontmatter lists `refs` as the reference files tmb wrote. */
  function recordReferences(refs: readonly string[]): void {
    const file = skillFiles.filePath(project, "tmb-fixture");
    const text = readFileSync(file, "utf8").replace(/^# tmb wrote these files beside this one: .*\n/m, "");
    writeFileSync(file, text.replace("---\n# Written by tmb init and deleted by tmb remove; tmb init replaces any edit.\n", (head) => `${head}# tmb wrote these files beside this one: ${JSON.stringify(refs)}\n`));
    expect(readFileSync(file, "utf8")).toContain(JSON.stringify(refs));
  }

  test("a listed path through a symlinked folder out of the skill's folder is never deleted, on refresh or on remove", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "tmb-outside-"));
    try {
      const victim = path.join(outside, "victim.txt");
      writeFileSync(victim, "Keep.\n");
      const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
      skillFiles.write(project, [FIXTURE]);
      symlinkSync(outside, path.join(dir, "link"));

      recordReferences(["link/victim.txt"]);
      skillFiles.write(project, [FIXTURE]);
      expect(readFileSync(victim, "utf8")).toBe("Keep.\n");

      // Remove finishes past the symlinked folder: tmb's listed file goes, the symlink and its target stay.
      writeFileSync(path.join(dir, "table.md"), "tmb's.\n");
      recordReferences(["link/victim.txt", "table.md"]);
      expect(skillFiles.remove(project)).toEqual([skillFiles.filePath(project, "tmb-fixture")]);
      expect(readFileSync(victim, "utf8")).toBe("Keep.\n");
      expect(existsSync(path.join(dir, "table.md"))).toBe(false);
      expect(lstatSync(path.join(dir, "link")).isSymbolicLink()).toBe(true);
      expect(readdirSync(dir)).toEqual(["link"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a listed path with a backslash or a colon is refused", () => {
    const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
    skillFiles.write(project, [FIXTURE]);
    // On a system where these are plain file names, a file by that name shows tmb refused the path, not that it found nothing.
    const names = process.platform === "win32" ? [] : ["..\\..\\x", "C:x"];
    for (const name of names) writeFileSync(path.join(dir, name), "Mine.\n");
    recordReferences(["..\\..\\x", "C:x"]);

    expect(skillFiles.remove(project)).toEqual([skillFiles.filePath(project, "tmb-fixture")]);
    expect(readdirSync(dir).sort()).toEqual([...names].sort());
  });

  test("a shipped reference file is never written through a symlink, dangling or to a folder", () => {
    const outside = mkdtempSync(path.join(tmpdir(), "tmb-outside-"));
    try {
      const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
      const skill = withReferences({ "table.md": "| a |\n", "more/notes.md": "Notes.\n" });
      mkdirSync(dir, { recursive: true });
      symlinkSync(path.join(outside, "dangling.md"), path.join(dir, "table.md"));
      symlinkSync(outside, path.join(dir, "more"));

      skillFiles.write(project, [skill]);
      expect(readdirSync(outside)).toEqual([]);
      expect(readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8")).toBe(skillFileText(skill, []));
      expect(skillFiles.gaps(project, [skill])).toEqual([
        `${path.join(".claude", "skills", "tmb-fixture", "more", "notes.md")} is not tmb's, so the tmb-fixture skill's reference file is not written; tmb leaves it alone`,
        `${path.join(".claude", "skills", "tmb-fixture", "table.md")} is not tmb's, so the tmb-fixture skill's reference file is not written; tmb leaves it alone`,
      ]);

      // Even when the SKILL.md lists them as tmb's, a refresh does not write through the symlinks.
      recordReferences(["more/notes.md", "table.md"]);
      skillFiles.write(project, [withReferences({ "table.md": "| b |\n", "more/notes.md": "New.\n" })]);
      expect(readdirSync(outside)).toEqual([]);
      expect(lstatSync(path.join(dir, "table.md")).isSymbolicLink()).toBe(true);
      expect(lstatSync(path.join(dir, "more")).isSymbolicLink()).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("refuse a skill name that is not a plain folder name", () => {
    expect(() => skillFiles.write(project, [{ ...OTHER, name: "../escape" }])).toThrow(/skill name/);
  });
});

describe("adapter setup, doctor and remove with skills", () => {
  test("setup writes tmb's skills and says so, a second setup changes nothing, doctor finds no gap, and remove deletes them", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    const first = adapter.setup(project, BINARY);
    expect(SKILLS.map((skill) => skill.name)).toEqual(["tmb-planning", "tmb-docs", "tmb-truest", "tmb-recovery", "tmb-code-graph-knowledge", "tmb-feedback", "tmb-onboarding", "tmb-programming", "tmb-skill-creator"]);
    for (const skill of SKILLS) {
      expect(first).toContain(`Wrote the ${skill.name} skill to ${path.join(".claude", "skills", skill.name, "SKILL.md")}.`);
      expect(readFileSync(skillFiles.filePath(project, skill.name), "utf8")).toBe(skillFileText(skill));
    }
    expect(adapter.setup(project, BINARY).filter((line) => !/already|kept/.test(line))).toEqual([]);
    expect(adapter.wiringGaps!(project, BINARY)).toEqual([]);

    const removed = adapter.remove(project);
    for (const skill of SKILLS) expect(removed).toContain(`Removed tmb's skill file ${path.join(".claude", "skills", skill.name, "SKILL.md")}.`);
    expect(readdirSync(skillFiles.dir(project))).toEqual(["helper"]);
    expect(existsSync(human)).toBe(true);
  });

  test("a fresh setup writes each agent file and skill folder from its prompt folder's main file and reference files alone, never its evals/, so where the folder sits changes no byte", () => {
    // The temp project is no git work tree, so the agent files carry no worktree isolation.
    adapter.setup(project, BINARY);
    const agents = readdirSync(path.dirname(roleFiles.filePath(project, "worker"))).sort();
    expect(agents).toEqual(SUBAGENT_ROLES.map((role) => `${role.name}.md`).sort());
    for (const role of SUBAGENT_ROLES) {
      const file = parseRoleFolder(role.name, readFileSync(path.join(REPO_ROOT, "prompts", "roles", role.name, "ROLE.md"), "utf8"), { subagent: true });
      const fromDisk = { ...role, description: file.description!, prompt: withRules(file.body) };
      expect(readFileSync(roleFiles.filePath(project, role.name), "utf8")).toBe(roleFileText(fromDisk, { hostWorktree: false }));
    }
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILLS.map((skill) => skill.name).sort());
    for (const skill of SKILLS) {
      const folder = path.join(REPO_ROOT, "prompts", "skills", skill.name);
      const refs = filesIn(folder).filter((file) => file !== "SKILL.md" && !file.startsWith("evals/"));
      const references = Object.fromEntries(refs.map((ref) => [ref, readFileSync(path.join(folder, ref), "utf8")]));
      const fromDisk = skillOf(parseSkillFolder(skill.name, readFileSync(path.join(folder, "SKILL.md"), "utf8"), references));
      const written = path.dirname(skillFiles.filePath(project, skill.name));
      expect(filesIn(written)).toEqual(["SKILL.md", ...refs].sort());
      expect(readFileSync(skillFiles.filePath(project, skill.name), "utf8")).toBe(skillFileText(fromDisk));
      for (const ref of refs) expect(readFileSync(path.join(written, ref), "utf8")).toBe(references[ref]!);
    }
  });

  test("setup over an earlier build's tmb-spec skill removes tmb's folder, writes tmb-planning, and never removes a tmb-spec folder the Human made", () => {
    const old: Skill = { name: "tmb-spec", description: "An earlier build's skill", prompt: "Write the spec." };
    skillFiles.write(project, [old]);
    const oldFolder = path.dirname(skillFiles.filePath(project, "tmb-spec"));
    expect(existsSync(oldFolder)).toBe(true);

    const lines = adapter.setup(project, BINARY);
    expect(existsSync(oldFolder)).toBe(false);
    expect(lines.join("\n")).toContain("tmb-spec");
    expect(readdirSync(skillFiles.dir(project)).sort()).toEqual(SKILLS.map((skill) => skill.name).sort());
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-planning");

    const human = writeHumanSkill("tmb-spec", "---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    adapter.setup(project, BINARY);
    expect(readFileSync(human, "utf8")).toBe("---\nname: tmb-spec\ndescription: mine\n---\n\nThe Human's own spec skill.\n");
    expect(readdirSync(skillFiles.dir(project))).toContain("tmb-planning");
  });

  test("remove leaves no .claude folder when only tmb's files were in it", () => {
    adapter.setup(project, BINARY);
    adapter.remove(project);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
  });
});
