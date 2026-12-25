// An installed skill's copies, one in each folder the project's hosts read (trustmybot/tmb#112): what a
// failed install takes back, what a remove may delete, folders that are links, and the rows of older builds.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { draftPublishedSkill, markMissingProjectSkills, type ProjectSkillHost, restoreSkills } from "../../../../src/engine/index.ts";
import { HUMAN } from "../../../../src/engine/record/index.ts";
import { exactFilesHash, filesHash, placeCopies } from "../../../../src/engine/team/skill-copies.ts";
import { excludeLines, git } from "../../../lib/git.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";
import { addTestCase, skillText, writeSkillFolder } from "../../../lib/skill-folder.ts";
import { installSkill, removeSkill } from "../../../lib/skill-yes.ts";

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
const writeSkill = (relative: string, body: string) => writeSkillFolder(at(relative), body);
const read = (relative: string) => readFileSync(at(relative), "utf8");
const row = () => record.store.listExtensions({ kind: "skill" })[0]!;
const install = (hosts = both, roles = ["worker"]) => installSkill(record.store, hosts, project, "tidy", roles, HUMAN);
const remove = (hosts = both) => removeSkill(record.store, hosts, project, "tidy", HUMAN);
const restore = (hosts = both) => restoreSkills(record.store, hosts, project, HUMAN);
/** The record with `method` failing, as a full disk or a locked database makes it. */
const failingStore = () => new Proxy(record.store, { get: (store, key) => (key === "recordExtensionInstall" || key === "setExtensionAttachments" ? () => { throw new Error("disk full"); } : Reflect.get(store, key).bind?.(store) ?? Reflect.get(store, key)) });

describe("an install that fails", () => {
  test("takes back the copies and the folders it made, and puts a replaced copy back", () => {
    writeSkill(".one/skills/tidy", "v1");
    expect(() => installSkill(failingStore(), both, project, "tidy", ["worker"], HUMAN)).toThrow("disk full");
    expect(existsSync(at(".two"))).toBe(false);

    install();
    writeSkill(".one/skills/tidy", "v2");
    expect(() => installSkill(failingStore(), both, project, "tidy", ["worker"], HUMAN)).toThrow("disk full");
    expect(read(".two/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
    expect(read(".one/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v2"));
  });

  test("halfway through one copy takes that copy back too", () => {
    writeSkill(".one/skills/tidy", "v1");
    write(".one/skills/tidy/z-unreadable", "x");
    chmodSync(at(".one/skills/tidy/z-unreadable"), 0o000);
    expect(() => placeCopies({ projectDir: project, from: at(".one/skills/tidy"), add: [at(".two/skills/tidy")], keepOutOfGit: false }, () => {})).toThrow("copying the skill failed");
    expect(existsSync(at(".two"))).toBe(false);
  });

  test("takes back a copy whose files are not the ones approved, and puts a replaced one back", () => {
    writeSkill("from", "v2");
    writeSkill(".one/skills/tidy", "v1");
    const place = (folders: { add: string[]; replace: string[] }) => () => placeCopies({ projectDir: project, from: at("from"), hash: "0".repeat(64), keepOutOfGit: false, ...folders }, () => {});
    expect(place({ add: [at(".two/skills/tidy")], replace: [] })).toThrow("changed while they were copied");
    expect(existsSync(at(".two"))).toBe(false);
    expect(place({ add: [], replace: [at(".one/skills/tidy")] })).toThrow("changed while they were copied");
    expect(read(".one/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
  });

  test("takes back a copy whose source no longer has the exact files the yes covers, though the recorded hash is the same", () => {
    writeSkill("from", "v1");
    write("from/run.sh", "echo hi\n");
    const [hash, exact] = [filesHash(at("from")), exactFilesHash(at("from"))];
    const place = () => placeCopies({ projectDir: project, from: at("from"), hash, exact, add: [at(".one/skills/tidy")], keepOutOfGit: false }, () => {});
    chmodSync(at("from/run.sh"), 0o755);
    expect(filesHash(at("from"))).toBe(hash);
    expect(place).toThrow("changed while they were copied");
    expect(existsSync(at(".one"))).toBe(false);
    chmodSync(at("from/run.sh"), 0o644);
    place();
    expect(read(".one/skills/tidy/run.sh")).toBe("echo hi\n");
  });

  test("at a later folder takes the earlier ones back, and changes neither the row nor its neighbours", () => {
    writeSkill(".one/skills/tidy", "v1");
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
    writeSkill(".one/skills/tidy", "v1");
    install([one, two, three]);
    writeSkill(".two/skills/tidy", "v2");
    install();
    for (const root of [".one", ".two", ".three"]) expect(read(`${root}/skills/tidy/SKILL.md`)).toBe(skillText("tidy", "v2"));
    expect(remove().folders).toEqual([".one/skills/tidy", ".two/skills/tidy", ".three/skills/tidy"]);
  });

  test("with no hash approved before, folders that differ are refused by name", () => {
    writeSkill(".one/skills/tidy", "a");
    writeSkill(".two/skills/tidy", "b");
    expect(() => install()).toThrow(".one/skills/tidy and .two/skills/tidy hold different files");
    expect(record.store.listExtensions({ kind: "skill" })).toEqual([]);
  });
});

describe("a folder that is a link", () => {
  test("two hosts' skill folders that are one through a link hold one copy, removed once", () => {
    writeSkill(".one/skills/tidy", "v1");
    symlinkSync(".one", at(".two"));
    install();
    expect(row().attachments[0]).toMatchObject({ copies: [".one/skills/tidy", ".two/skills/tidy"] });
    expect(remove()).toEqual({ removed: true, folders: [".one/skills/tidy", ".two/skills/tidy"], kept: [] });
    expect(existsSync(at(".one/skills/tidy"))).toBe(false);
  });

  test("a copy placed in one is found in the other, not refused", () => {
    writeSkill(".three/skills/tidy", "v1");
    install([three]);
    mkdirSync(at(".one"));
    symlinkSync(".one", at(".two"));
    expect(restore([three, ...both]).restored).toEqual([{ name: "tidy", copied: [".one/skills/tidy", ".two/skills/tidy"], reinstalled: false }]);
    expect(read(".two/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
  });

  test("a remove deletes the link and never what it points at", () => {
    writeSkill("shared/tidy", "v1");
    mkdirSync(at(".one/skills"), { recursive: true });
    symlinkSync("../../shared/tidy", at(".one/skills/tidy"));
    install([one]);
    expect(remove([one]).folders).toEqual([".one/skills/tidy"]);
    expect(read("shared/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
    expect(lstatSync(at(".one/skills/tidy"), { throwIfNoEntry: false })).toBeUndefined();
  });

  test("a link to nothing is left by a restore and refused by an install", () => {
    writeSkill(".one/skills/tidy", "v1");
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
    writeSkill(".two/skills/tidy", "v1");
    recordOld();
    expect(remove([one, two])).toEqual({ removed: true, folders: [".two/skills/tidy"], kept: [] });
    expect(existsSync(at(".two/skills/tidy"))).toBe(false);
  });

  test("keeps and names a folder of another host, which that build never placed", () => {
    writeSkill(".one/skills/tidy", "v1");
    writeSkill(".two/skills/tidy", "v1");
    recordOld();
    expect(remove()).toEqual({ removed: true, folders: [".one/skills/tidy"], kept: [{ folder: ".two/skills/tidy", reason: "not_held", delete: "rm -rf .two/skills/tidy" }] });
    expect(read(".two/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
  });

  test("has no hash to restore by, and an install again records one and fills the other folder", () => {
    writeSkill(".one/skills/tidy", "v1");
    recordOld();
    expect(restore().unrestorable).toEqual([{ name: "tidy", source: "project", reason: "no_hash" }]);
    expect(existsSync(at(".two"))).toBe(false);
    install(both, ["reviewer"]);
    expect(row().attachments).toEqual([{ roles: ["reviewer"], sha256: expect.any(String), copies: [".one/skills/tidy", ".two/skills/tidy"] }]);
    expect(read(".two/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v1"));
  });
});

describe("restoreSkills", () => {
  test("a skill broken for its missing file stays broken while no host's folder holds the approved files", () => {
    writeSkill(".one/skills/tidy", "v1");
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
    writeSkill(".one/skills/tidy", "v1");
    install([one]);
    record.store.markExtensionBroken(row().id, "deleting it failed: EACCES", HUMAN);
    expect(restore()).toEqual({ restored: [], left: [], unrestorable: [] });
    expect(existsSync(at(".two"))).toBe(false);
  });

  test("one that fails is named and leaves nothing, and the next is still copied", () => {
    writeSkill(".one/skills/tidy", "v1");
    install([one]);
    writeSkill(".one/skills/other", "o1");
    installSkill(record.store, [one], project, "other", ["worker"], HUMAN);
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
    write("source/SKILL.md", skillText("tidy", "Tidies."));
    addTestCase(repo);
    git(repo, "init", "-q");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "first");
    return { url: `file://${repo}`, commit: git(repo, "rev-parse", "HEAD") };
  };
  const installFrom = (from: { url: string; commit: string }, store = record.store, hosts = both) => {
    draftPublishedSkill(hosts, project, from);
    return installSkill(store, hosts, project, "tidy", ["worker"], HUMAN);
  };

  test("whose row cannot be written leaves no copy, no made folder and no exclude line, and keeps the draft with its origin", () => {
    const from = publish();
    expect(() => installFrom(from, failingStore())).toThrow("disk full");
    expect([existsSync(at(".one")), existsSync(at(".two")), excludeLines(project)]).toEqual([false, false, []]);
    expect(readdirSync(at(".tmb/skills")).sort()).toEqual(["tidy", "tidy.origin.json"]);
    install();
    expect(row().source).toBe(`${from.url}#@${from.commit}`);
    expect(readdirSync(at(".tmb/skills"))).toEqual([]);
  });

  test("with an edited copy and none unedited is not restored; an install with no draft approves the edit and keeps the source", () => {
    const from = publish();
    installFrom(from, record.store, [one]);
    writeSkill(".one/skills/tidy", "edited");
    expect(restore().unrestorable).toMatchObject([{ name: "tidy", reason: "no_intact_copy" }]);
    install();
    expect(read(".two/skills/tidy/SKILL.md")).toBe(skillText("tidy", "edited"));
    expect(row()).toMatchObject({ source: `${from.url}#@${from.commit}`, attachments: [{ commit: from.commit }] });
    expect(excludeLines(project)).toEqual(["/.one/skills/tidy/", "/.two/skills/tidy/"]);
  });

  test("drafted again is refused by a folder the record does not hold, which keeps its files", () => {
    const from = publish();
    installFrom(from, record.store, [one]);
    write(".two/skills/tidy/SKILL.md", "mine");
    expect(() => installFrom(from)).toThrow(".two/skills/tidy is there already");
    expect(read(".two/skills/tidy/SKILL.md")).toBe("mine");
  });
});

describe("a draft of an installed skill", () => {
  const draft = (body: string) => writeSkill(".tmb/skills/tidy", body);

  test("replaces the unedited copies on the same row, and is deleted", () => {
    draft("v1");
    install();
    const { id } = row();
    draft("v2");
    install(both, ["reviewer"]);
    for (const root of [".one", ".two"]) expect(read(`${root}/skills/tidy/SKILL.md`)).toBe(skillText("tidy", "v2"));
    expect(row()).toMatchObject({ id, source: "project", attachments: [{ roles: ["reviewer"] }] });
    expect(existsSync(at(".tmb/skills/tidy"))).toBe(false);
  });

  test("is refused by an edited copy, which is named, and every file stays as it was", () => {
    draft("v1");
    install();
    writeSkill(".two/skills/tidy", "edited");
    draft("v2");
    expect(() => install()).toThrow(".two/skills/tidy is there already with other files");
    expect(["one", "two"].map((root) => read(`.${root}/skills/tidy/SKILL.md`))).toEqual([skillText("tidy", "v1"), skillText("tidy", "edited")]);
    expect(read(".tmb/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v2"));
  });

  test("needs no test case, but passes the rest of the check", () => {
    draft("v1");
    install();
    write(".tmb/skills/tidy/SKILL.md", skillText("tidy", "v2"));
    install();
    expect(existsSync(at(".one/skills/tidy/evals"))).toBe(false);
    write(".tmb/skills/tidy/SKILL.md", "---\nname: tidy\n---\n");
    expect(() => install()).toThrow("no description");
    expect(read(".one/skills/tidy/SKILL.md")).toBe(skillText("tidy", "v2"));
  });

  test("that is a link, or whose origin file does not read, is refused", () => {
    writeSkill("elsewhere", "v1");
    mkdirSync(at(".tmb/skills"), { recursive: true });
    symlinkSync("../../elsewhere", at(".tmb/skills/tidy"));
    expect(() => install()).toThrow(".tmb/skills/tidy is a link");
    rmSync(at(".tmb/skills/tidy"));
    draft("v1");
    write(".tmb/skills/tidy.origin.json", "{");
    expect(() => install()).toThrow(".tmb/skills/tidy.origin.json does not say where the draft came from");
    expect(record.store.listExtensions({ kind: "skill" })).toEqual([]);
  });
});
