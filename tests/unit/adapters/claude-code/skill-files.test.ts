// The skill files tmb writes to .claude/skills: written, refreshed, checked by doctor and removed, with their reference files.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isKeptGap, keptFile } from "../../../../src/adapters/index.ts";
import { adapter, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import { CHECKSUM_LINE_PREFIX, MARKERS } from "../../../../src/adapters/claude-code/host.ts";
import { withTmbChecksum } from "../../../../src/adapters/claude-code/role-files.ts";
import { skillFileText } from "../../../../src/adapters/claude-code/skill-files.ts";
import type { Skill } from "../../../../src/engine/index.ts";
import { project, useTempProject, writeHumanSkill } from "./skill-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

const FIXTURE: Skill = { name: "tmb-fixture", description: "For a test: when a test runs, with a colon", prompt: "# Fixture\n\nDo the step.\n" };
const OTHER: Skill = { name: "tmb-other", description: "Another", prompt: "Other." };

/** The text with its checksum line taken out, as a build before checksums wrote it or a Human who deleted it. */
function withoutChecksum(text: string): string {
  return text.split("\n").filter((line) => !line.startsWith(CHECKSUM_LINE_PREFIX)).join("\n");
}

describe("skill files", () => {
  test("write each skill as SKILL.md in its own folder, with its name, description and procedure, marked as tmb's", () => {
    expect(skillFiles.write(project, [FIXTURE, OTHER])).toEqual({ written: ["tmb-fixture", "tmb-other"], current: [], notOurs: [], edited: [], removed: [], editedGone: [] });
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
    expect(skillFiles.write(project, [FIXTURE])).toEqual({ written: [], current: ["tmb-fixture"], notOurs: [], edited: [], removed: [], editedGone: [] });

    const changed = { ...FIXTURE, prompt: "Changed." };
    expect(skillFiles.write(project, [changed]).written).toEqual(["tmb-fixture"]);
    expect(readFileSync(skillFiles.filePath(project, "tmb-fixture"), "utf8")).toBe(skillFileText(changed));
  });

  test("never overwrite or remove a skill file tmb did not write", () => {
    const human = "---\nname: tmb-fixture\ndescription: mine\n---\n\nThe Human's own skill.\n";
    const file = writeHumanSkill("tmb-fixture", human);
    expect(skillFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: ["tmb-fixture"], edited: [], removed: [], editedGone: [] });
    expect(skillFiles.remove(project)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(human);
  });

  test("the setup line of a file kept as it is gives that file, and whether this version ships its skill; any other line gives none", () => {
    skillFiles.write(project, [FIXTURE]);
    const file = skillFiles.filePath(project, "tmb-fixture");
    const shownFile = path.relative(project, file);
    const kept = (skills: Skill[]) => skillFiles.setUp(project, skills).map(keptFile);
    expect(kept([FIXTURE, OTHER])).toEqual([null, null]);
    writeFileSync(file, `${readFileSync(file, "utf8")}Mine.\n`);
    expect(kept([FIXTURE])[0]).toEqual({ file: shownFile, shipped: true });
    expect(kept([])).toEqual([{ file: shownFile, shipped: false }]);
    writeFileSync(file, "an unmarked copy\n");
    expect(kept([FIXTURE])).toEqual([{ file: shownFile, shipped: true }]);
  });

  test("a skill this version no longer has loses its file of tmb's, and a skill of the Human's stays", () => {
    const human = writeHumanSkill("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    skillFiles.write(project, [FIXTURE, OTHER]);

    expect(skillFiles.write(project, [OTHER])).toEqual({ written: [], current: ["tmb-other"], notOurs: [], edited: [], removed: [skillFiles.filePath(project, "tmb-fixture")], editedGone: [] });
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
    const skill: Skill = {
      name: "tmb-fixture",
      description: "For a test: with a colon",
      license: "Apache-2.0",
      compatibility: 'Needs git, "bun" and a shell',
      metadata: { "mcp-server": "tmb", version: "1.0" },
      allowedTools: "Bash(git:*) Read",
      prompt: "Body\n",
    };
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
    return { name: "tmb-fixture", description: "For a test", prompt: "# Fixture\n\nRead [the table](table.md).\n", references: Object.entries(references).sort(([a], [b]) => a.localeCompare(b)).map(([path, text]) => ({ path, text })) };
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
    expect(skillFiles.write(project, [withRefs])).toEqual({ written: [], current: ["tmb-fixture"], notOurs: [], edited: [], removed: [], editedGone: [] });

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
    writeFileSync(file, readFileSync(file, "utf8").replace("---\n# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.\n", (head) => `${head}# tmb wrote these files beside this one: ["../../../keep.md"]\n`));
    expect(readFileSync(file, "utf8")).toContain("../../../keep.md");

    skillFiles.remove(project);
    expect(readFileSync(outside, "utf8")).toBe("Keep.\n");
  });

  /** Rewrites tmb's SKILL.md of the fixture so its frontmatter lists `refs` as the reference files tmb wrote, with a checksum that matches, as tmb would write it. */
  function recordReferences(refs: readonly string[]): void {
    const file = skillFiles.filePath(project, "tmb-fixture");
    const text = readFileSync(file, "utf8")
      .replace(/^# tmb wrote these files beside this one: .*\n/m, "")
      .split("\n")
      .filter((line) => !line.startsWith(CHECKSUM_LINE_PREFIX))
      .join("\n");
    const listed = text.replace("---\n# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.\n", (head) => `${head}# tmb wrote these files beside this one: ${JSON.stringify(refs)}\n`);
    writeFileSync(file, withTmbChecksum(listed));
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

  // trustmybot/tmb#559: on a case-insensitive disk "skill.md" is the SKILL.md tmb just wrote.
  test("a listed SKILL.md in any case is refused, so a refresh keeps the skill file", () => {
    const file = skillFiles.filePath(project, "tmb-fixture");
    skillFiles.write(project, [FIXTURE]);
    recordReferences(["skill.md", "Skill.MD", "notes/SKILL.md"]);

    expect(skillFiles.write(project, [FIXTURE]).written).toEqual(["tmb-fixture"]);
    expect(readFileSync(file, "utf8")).toBe(skillFileText(FIXTURE));
    expect(readdirSync(path.dirname(file))).toEqual(["SKILL.md"]);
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

  test("a SKILL.md tmb wrote and the Human edited is kept with its reference files as they are, and setUp says how to take tmb's back", () => {
    const dir = path.dirname(skillFiles.filePath(project, "tmb-fixture"));
    skillFiles.write(project, [withReferences({ "table.md": "| a |\n", "old.md": "Old.\n" })]);
    const main = skillFiles.filePath(project, "tmb-fixture");
    const edited = `${readFileSync(main, "utf8")}My own step.\n`;
    writeFileSync(main, edited);

    const newer = withReferences({ "table.md": "| b |\n" });
    expect(skillFiles.write(project, [newer])).toEqual({ written: [], current: [], notOurs: [], edited: ["tmb-fixture"], removed: [], editedGone: [] });
    expect(readFileSync(main, "utf8")).toBe(edited);
    expect(readFileSync(path.join(dir, "table.md"), "utf8")).toBe("| a |\n");
    expect(readFileSync(path.join(dir, "old.md"), "utf8")).toBe("Old.\n");
    expect(skillFiles.setUp(project, [newer])).toEqual([
      `${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's tmb-fixture skill back.`,
    ]);
    expect(skillFiles.gaps(project, [newer])).toEqual([
      `${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} differs from what tmb wrote and is kept as yours; tmb leaves it alone`,
    ]);

    // No longer shipped, it is still kept; tmb remove takes it with the reference files it names.
    expect(skillFiles.write(project, [OTHER]).editedGone).toEqual([main]);
    expect(readFileSync(main, "utf8")).toBe(edited);
    expect(skillFiles.remove(project)).toEqual([main, skillFiles.filePath(project, "tmb-other")]);
    expect(existsSync(dir)).toBe(false);
  });

  test("a SKILL.md tmb wrote and nobody edited is replaced, or removed once the skill is no longer shipped; one under an earlier marker with no checksum line counts as unchanged", () => {
    skillFiles.write(project, [FIXTURE, OTHER]);
    const main = skillFiles.filePath(project, "tmb-fixture");
    expect(readFileSync(main, "utf8").split("\n")[2]).toMatch(/^# checksum: sha256:[0-9a-f]{64}$/);
    writeFileSync(main, `${withoutChecksum(readFileSync(main, "utf8")).replace(MARKERS.current, MARKERS.earlier[0])}Older.\n`);
    const changed = { ...FIXTURE, prompt: "Changed." };
    expect(skillFiles.write(project, [changed, OTHER]).written).toEqual(["tmb-fixture"]);
    expect(readFileSync(main, "utf8")).toBe(skillFileText(changed));
    expect(skillFiles.write(project, [OTHER]).removed).toEqual([main]);
    expect(existsSync(main)).toBe(false);
  });

  test("a SKILL.md whose checksum line was deleted along with an edit, or moved down by a line inserted after the marker, is kept as edited", () => {
    const main = skillFiles.filePath(project, "tmb-fixture");
    const edits = [
      (text: string) => `${withoutChecksum(text)}My own step.\n`,
      (text: string) => text.replace(`${MARKERS.current}\n`, `${MARKERS.current}\n# my own note\n`),
    ];
    for (const edit of edits) {
      skillFiles.write(project, [FIXTURE]);
      expect(skillFiles.write(project, [FIXTURE]).current).toEqual(["tmb-fixture"]);
      const edited = edit(readFileSync(main, "utf8"));
      writeFileSync(main, edited);
      expect(skillFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: [], edited: ["tmb-fixture"], removed: [], editedGone: [] });
      expect(readFileSync(main, "utf8")).toBe(edited);
      expect(skillFiles.conflicts(project, [FIXTURE])).toEqual([{ file: ".claude/skills/tmb-fixture/SKILL.md", shipped: true }]);
      rmSync(main);
    }
  });

  test("doctor's line for a SKILL.md that is not tmb's says tmb leaves it alone", () => {
    const main = skillFiles.filePath(project, "tmb-fixture");
    mkdirSync(path.dirname(main), { recursive: true });
    writeFileSync(main, "Mine.\n");
    const gaps = skillFiles.gaps(project, [FIXTURE]);
    expect(gaps).toEqual([`${path.join(".claude", "skills", "tmb-fixture", "SKILL.md")} is not tmb's, so the tmb-fixture skill is not tmb's either; tmb leaves it alone`]);
    expect(gaps.every(isKeptGap)).toBe(true);
  });

  test("refuse a skill name that is not a plain folder name", () => {
    expect(() => skillFiles.write(project, [{ ...OTHER, name: "../escape" }])).toThrow(/skill name/);
  });
});

describe("the project skills the adapter reads", () => {
  test("are where it writes tmb's own, and it knows its mark", () => {
    const file = adapter.projectSkills.skillFile(project, "tidy-css");
    expect(file).toBe(adapter.parts.skillFiles.filePath(project, "tidy-css"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\n${MARKERS.current}\nname: tidy-css\n---\n`);
    expect(adapter.projectSkills.isTmbSkill(file)).toBe(true);
    writeFileSync(file, "---\nname: tidy-css\n---\n");
    expect(adapter.projectSkills.isTmbSkill(file)).toBe(false);
  });
});
