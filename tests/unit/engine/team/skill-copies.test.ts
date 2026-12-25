// An installed skill's copies, one in each folder the project's hosts read (trustmybot/tmb#112): what a
// failed install takes back, what a remove may delete, folders that are links, and the rows of older builds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installProjectSkill, installPublishedSkill, markMissingProjectSkills, type ProjectSkillHost, removeSkill, restoreSkills } from "../../../../src/engine/index.ts";
import { HUMAN } from "../../../../src/engine/record/index.ts";
import { placeCopies } from "../../../../src/engine/team/skill-copies.ts";
import { excludeLines, git } from "../../../lib/git.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
let project: string;

const hostOf = (root: string): ProjectSkillHost => ({ skillFile: (dir, name) => path.join(dir, root, "skills", name, "SKILL.md"), isTmbSkill: () => false });
const one = hostOf(".one");
const two = hostOf(".two");
const twoAgain = hostOf(".two");
const three = hostOf(".three");
const both = [one, two, twoAgain];

beforeEach(() => {
  record = openRecord();
  project = record.dir;
});

afterEach(() => {
  record.close();
});

const at = (relative: string) => path.join(project, relative);
const write = (relative: string, text: string) => {
  mkdirSync(path.dirname(at(relative)), { recursive: true });
  writeFileSync(at(relative), text);
};
const read = (relative: string) => readFileSync(at(relative), "utf8");
const row = () => record.store.listExtensions({ kind: "skill" })[0]!;
const install = (hosts = both, roles = ["worker"]) => installProjectSkill(record.store, hosts, project, "tidy", roles, HUMAN);
const remove = (hosts = both) => removeSkill(record.store, hosts, project, "tidy", HUMAN);
const restore = (hosts = both) => restoreSkills(record.store, hosts, project, HUMAN);
/** The record with `method` failing, as a full disk or a locked database makes it. */
const failingStore = () => new Proxy(record.store, { get: (store, key) => (key === "recordExtensionInstall" || key === "setExtensionAttachments" ? () => { throw new Error("disk full"); } : Reflect.get(store, key).bind?.(store) ?? Reflect.get(store, key)) });

describe("an install that fails", () => {
  test("takes back the copies and the folders it made, and puts a replaced copy back", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    expect(() => installProjectSkill(failingStore(), both, project, "tidy", ["worker"], HUMAN)).toThrow("disk full");
    expect(existsSync(at(".two"))).toBe(false);

    install();
    write(".one/skills/tidy/SKILL.md", "v2");
    expect(() => installProjectSkill(failingStore(), both, project, "tidy", ["worker"], HUMAN)).toThrow("disk full");
    expect(read(".two/skills/tidy/SKILL.md")).toBe("v1");
    expect(read(".one/skills/tidy/SKILL.md")).toBe("v2");
  });

  test("halfway through one copy takes that copy back too", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    write(".one/skills/tidy/z-unreadable", "x");
    chmodSync(at(".one/skills/tidy/z-unreadable"), 0o000);
    expect(() => placeCopies({ projectDir: project, from: at(".one/skills/tidy"), add: [at(".two/skills/tidy")], keepOutOfGit: false }, () => {})).toThrow("copying the skill failed");
    expect(existsSync(at(".two"))).toBe(false);
  });

  test("at a later folder takes the earlier ones back, and changes neither the row nor its neighbours", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one]);
    write(".two/skills/keep/SKILL.md", "mine");
    const blocked: ProjectSkillHost = { skillFile: (dir, name) => path.join(dir, ".two/skills/keep/SKILL.md", name, "SKILL.md"), isTmbSkill: () => false };
    expect(() => install([one, two, blocked])).toThrow("copying the skill failed");
    expect(readdirSync(at(".two/skills"))).toEqual(["keep"]);
    expect(row().attachments).toEqual([{ roles: ["worker"], sha256: expect.any(String), copies: [".one/skills/tidy"] }]);
  });
});

describe("the source of a project skill", () => {
  test("an edited copy replaces the unedited ones, one for a host no longer set up included", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one, two, three]);
    write(".two/skills/tidy/SKILL.md", "v2");
    install();
    for (const root of [".one", ".two", ".three"]) expect(read(`${root}/skills/tidy/SKILL.md`)).toBe("v2");
    expect(remove().folders).toEqual([".one/skills/tidy", ".two/skills/tidy", ".three/skills/tidy"]);
  });

  test("with no hash approved before, folders that differ are refused by name", () => {
    write(".one/skills/tidy/SKILL.md", "a");
    write(".two/skills/tidy/SKILL.md", "b");
    expect(() => install()).toThrow(".one/skills/tidy and .two/skills/tidy hold different files");
    expect(record.store.listExtensions({ kind: "skill" })).toEqual([]);
  });
});

describe("a folder that is a link", () => {
  test("two hosts' skill folders that are one through a link hold one copy, removed once", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    symlinkSync(".one", at(".two"));
    install();
    expect(row().attachments[0]).toMatchObject({ copies: [".one/skills/tidy", ".two/skills/tidy"] });
    expect(remove()).toEqual({ removed: true, folders: [".one/skills/tidy", ".two/skills/tidy"], kept: [] });
    expect(existsSync(at(".one/skills/tidy"))).toBe(false);
  });

  test("a copy placed in one is found in the other, not refused", () => {
    write(".three/skills/tidy/SKILL.md", "v1");
    install([three]);
    mkdirSync(at(".one"));
    symlinkSync(".one", at(".two"));
    expect(restore([three, ...both]).restored).toEqual([{ name: "tidy", copied: [".one/skills/tidy", ".two/skills/tidy"], reinstalled: false }]);
    expect(read(".two/skills/tidy/SKILL.md")).toBe("v1");
  });

  test("a remove deletes the link and never what it points at", () => {
    write("shared/tidy/SKILL.md", "v1");
    mkdirSync(at(".one/skills"), { recursive: true });
    symlinkSync("../../shared/tidy", at(".one/skills/tidy"));
    install([one]);
    expect(remove([one]).folders).toEqual([".one/skills/tidy"]);
    expect(read("shared/tidy/SKILL.md")).toBe("v1");
    expect(lstatSync(at(".one/skills/tidy"), { throwIfNoEntry: false })).toBeUndefined();
  });

  test("a link to nothing is left by a restore and refused by an install", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one]);
    mkdirSync(at(".two/skills"), { recursive: true });
    symlinkSync("nowhere", at(".two/skills/tidy"));
    expect(restore()).toEqual({ restored: [], left: [{ name: "tidy", folder: ".two/skills/tidy" }], unrestorable: [] });
    expect(() => install()).toThrow(".two/skills/tidy is there already");
  });
});

describe("a row of an older build, which names no copies", () => {
  const recordOld = (attachment: Record<string, unknown> = {}) => record.store.recordExtensionInstall({ kind: "skill", name: "tidy", source: "project", attachments: [{ roles: ["worker"], ...attachment }] }, HUMAN);

  test("is removed from its folder, edited or not, also when a host added since comes first", () => {
    write(".two/skills/tidy/SKILL.md", "v1");
    recordOld();
    expect(remove([one, two])).toEqual({ removed: true, folders: [".two/skills/tidy"], kept: [] });
    expect(existsSync(at(".two/skills/tidy"))).toBe(false);
  });

  test("keeps and names a folder of another host, which that build never placed", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    write(".two/skills/tidy/SKILL.md", "v1");
    recordOld();
    expect(remove()).toEqual({ removed: true, folders: [".one/skills/tidy"], kept: [{ folder: ".two/skills/tidy", reason: "not_held", delete: "rm -rf .two/skills/tidy" }] });
    expect(read(".two/skills/tidy/SKILL.md")).toBe("v1");
  });

  test("has no hash to restore by, and an install again records one and fills the other folder", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    recordOld();
    expect(restore().unrestorable).toEqual([{ name: "tidy", source: "project", reason: "no_hash" }]);
    expect(existsSync(at(".two"))).toBe(false);
    install(both, ["reviewer"]);
    expect(row().attachments).toEqual([{ roles: ["reviewer"], sha256: expect.any(String), copies: [".one/skills/tidy", ".two/skills/tidy"] }]);
    expect(read(".two/skills/tidy/SKILL.md")).toBe("v1");
  });
});

describe("restoreSkills", () => {
  test("a skill broken for its missing file stays broken while no host's folder holds the approved files", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one, three]);
    rmSync(at(".one/skills/tidy"), { recursive: true });
    expect(markMissingProjectSkills(record.store, project, [one], HUMAN).marked).toEqual(["tidy"]);
    write(".one/skills/tidy/SKILL.md", "other");
    expect(restore([one])).toEqual({ restored: [], left: [{ name: "tidy", folder: ".one/skills/tidy" }], unrestorable: [] });
    expect(row().state).toBe("broken");

    rmSync(at(".one/skills/tidy"), { recursive: true });
    expect(restore([one]).restored).toEqual([{ name: "tidy", copied: [".one/skills/tidy"], reinstalled: true }]);
    expect(row().state).toBe("installed");
  });

  test("a skill broken by a failed delete is not brought back", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one]);
    record.store.markExtensionBroken(row().id, "deleting it failed: EACCES", HUMAN);
    expect(restore()).toEqual({ restored: [], left: [], unrestorable: [] });
    expect(existsSync(at(".two"))).toBe(false);
  });

  test("one that fails is named and leaves nothing, and the next is still copied", () => {
    write(".one/skills/tidy/SKILL.md", "v1");
    install([one]);
    write(".one/skills/other/SKILL.md", "o1");
    installProjectSkill(record.store, [one], project, "other", ["worker"], HUMAN);
    const blockedTidy: ProjectSkillHost = { ...two, skillFile: (dir, name) => (name === "tidy" ? path.join(dir, ".one/skills/other/SKILL.md/tidy/SKILL.md") : two.skillFile(dir, name)) };
    const result = restore([one, blockedTidy]);
    expect(result.unrestorable).toMatchObject([{ name: "tidy", reason: "failed" }]);
    expect(result.restored).toEqual([{ name: "other", copied: [".two/skills/other"], reinstalled: false }]);
  });
});

describe("a published skill", () => {
  const publish = () => {
    git(project, "init", "-q");
    const repo = at("source");
    write("source/SKILL.md", "---\nname: tidy\ndescription: Tidies.\n---\n");
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "first");
    return { url: `file://${repo}`, commit: git(repo, "rev-parse", "HEAD") };
  };
  const installFrom = (from: { url: string; commit: string }, store = record.store, hosts = both) => installPublishedSkill(store, hosts, project, "tidy", ["worker"], from, HUMAN);

  test("whose row cannot be written leaves no copy, no made folder and no exclude line", () => {
    const from = publish();
    expect(() => installFrom(from, failingStore())).toThrow("disk full");
    expect([existsSync(at(".one")), existsSync(at(".two")), excludeLines(project)]).toEqual([false, false, []]);
  });

  test("installed again fills a folder that lacks it from its source when no copy is unedited, and leaves the edited one", () => {
    const from = publish();
    installFrom(from, record.store, [one]);
    write(".one/skills/tidy/SKILL.md", "edited");
    expect(restore().unrestorable).toMatchObject([{ name: "tidy", reason: "no_intact_copy" }]);
    installFrom(from);
    expect(read(".two/skills/tidy/SKILL.md")).toContain("Tidies.");
    expect(read(".one/skills/tidy/SKILL.md")).toBe("edited");
    expect(excludeLines(project)).toEqual(["/.one/skills/tidy/", "/.two/skills/tidy/"]);
  });

  test("installed again is refused by a folder the record does not hold, which keeps its files", () => {
    const from = publish();
    installFrom(from, record.store, [one]);
    write(".two/skills/tidy/SKILL.md", "mine");
    expect(() => installFrom(from)).toThrow(".two/skills/tidy is there already");
    expect(read(".two/skills/tidy/SKILL.md")).toBe("mine");
  });
});
