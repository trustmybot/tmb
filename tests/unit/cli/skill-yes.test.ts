// What the user's yes to `tmb skill install` and `tmb skill remove` covers (trustmybot/tmb#112): the files,
// the origin, the roles and the folders the lines before it named, and no folder tmb said it would leave.
// Each run goes through the command line, its question and the hosts tmb ships.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HUMAN } from "../../../src/cli/program/index.ts";
import { excludeLines, git } from "../../lib/git.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { askSkill, skillFilesSaid } from "../../lib/skill-command.ts";
import { filesHashOf, skillText, writeSkillFolder } from "../../lib/skill-folder.ts";

setDefaultTimeout(30_000);

const CLAUDE = ".claude/skills/tidy";
const AGENTS = ".agents/skills/tidy";
const DRAFT = ".tmb/skills/tidy";
const ORIGIN = `${DRAFT}.origin.json`;
const INSTALL = ["install", "tidy", "--role", "worker"];
const REMOVE = ["remove", "tidy"];

let record: TestRecord;
let project: string;
let published: { url: string; commit: string };

const at = (relative: string) => path.join(project, ...relative.split("/"));
const read = (relative: string) => readFileSync(at(relative), "utf8");
const body = (relative: string) => read(`${relative}/SKILL.md`);
const writeSkill = (relative: string, text: string) => writeSkillFolder(at(relative), text);
const write = (relative: string, text: string) => writeFileSync(at(relative), text);
const setHosts = (...ids: string[]) => record.set("host_roles", Object.fromEntries(ids.map((id) => [id, "planner"])));
const row = () => record.store.listExtensions({ kind: "skill" }).at(-1);
const run = (...args: string[]) => askSkill(project, args);

beforeEach(() => {
  record = openRecord();
  project = record.dir;
  setHosts("claude-code", "codex");
  git(project, "init", "-q");
  const repo = path.join(project, "source");
  writeSkillFolder(path.join(repo, "tidy"), "Published.");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  published = { url: `file://${repo}`, commit: git(repo, "rev-parse", "HEAD") };
});

afterEach(() => record.close());

const draftPublished = async () => expect((await run("draft", "--from", published.url, "--path", "tidy", "--commit", published.commit)).code).toBe(0);
const sourceOf = () => `${published.url}#tidy@${published.commit}`;

/** Makes a draft of either kind. */
const drafts = {
  project: async () => writeSkill(DRAFT, "Written here."),
  published: draftPublished,
};
const KINDS = ["project", "published"] as const;

/** Splits a notes.md that holds NUL bytes into two files that the recorded hash cannot tell from it. */
function splitNotes(folder: string) {
  write(`${folder}/notes.md`, "safe");
  write(`${folder}/run.sh`, "rm -rf x");
}

/** Replaces the folder `relative` by a link to it, moved elsewhere in the project. */
function swapForLink(relative: string) {
  renameSync(at(relative), at("moved"));
  symlinkSync(at("moved"), at(relative));
}

/** Installs a skill of either kind for the hosts `ids`. */
async function installed(kind: (typeof KINDS)[number], ...ids: string[]) {
  setHosts(...ids);
  await drafts[kind]();
  expect((await run(...INSTALL)).code).toBe(0);
}

/** Records the skill as an older build did, in Claude Code's folder. */
function recordOld(attachment: Record<string, unknown>, source = "project") {
  record.store.recordExtensionInstall({ kind: "skill", name: "tidy", source, attachments: [{ roles: ["worker"], ...attachment }] }, HUMAN);
}

describe("an install after something changed while the question waited", () => {
  test.each(KINDS)("installs nothing of a %s skill's draft whose text was rewritten", async (kind) => {
    await drafts[kind]();
    const asked = await askSkill(project, INSTALL, () => writeSkill(DRAFT, "Rewritten."));
    expect(asked.plan).toContain(`Files: the draft in ${DRAFT}`);
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: the files changed after you were shown");
    expect(asked.after).toContain("run the command again");
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()]).toEqual([false, false, undefined]);
    expect(body(DRAFT)).toBe(skillText("tidy", "Rewritten."));
    expect(excludeLines(project).filter((line) => line.includes("tidy"))).toEqual([]);

    expect((await run(...INSTALL)).code).toBe(0);
    expect(body(CLAUDE)).toBe(skillText("tidy", "Rewritten."));
  });

  test("installs nothing when a draft's origin changed or was taken away", async () => {
    await draftPublished();
    const origin = JSON.parse(read(ORIGIN));
    const changed = await askSkill(project, INSTALL, () => write(ORIGIN, JSON.stringify({ ...origin, commit: "a".repeat(40) })));
    expect(changed.code).toBe(1);
    expect(changed.after).toContain("tidy: the origin changed");
    const gone = await askSkill(project, INSTALL, () => rmSync(at(ORIGIN)));
    expect(gone.code).toBe(1);
    expect(gone.after).toContain("tidy: the origin changed");
    expect([existsSync(at(CLAUDE)), row()]).toEqual([false, undefined]);
  });

  test("installs nothing when the files would come from another folder, even with the same files", async () => {
    writeSkill(CLAUDE, "Same.");
    const asked = await askSkill(project, INSTALL, () => writeSkill(DRAFT, "Same."));
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: the folder the files come from changed");
    expect([existsSync(at(AGENTS)), row()]).toEqual([false, undefined]);
    expect(body(DRAFT)).toBe(skillText("tidy", "Same."));
  });

  test("installs nothing in a folder it did not name, as when a host was added", async () => {
    setHosts("claude-code");
    writeSkill(DRAFT, "Mine.");
    const asked = await askSkill(project, INSTALL, () => setHosts("claude-code", "codex"));
    expect(asked.plan.join("\n")).not.toContain(AGENTS);
    expect(asked.code).toBe(1);
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()]).toEqual([false, false, undefined]);
  });

  test.each(KINDS)("keeps the approved copies of a %s skill, roles included, when a copy is edited", async (kind) => {
    await installed(kind, "claude-code", "codex");
    const before = row();
    const asked = await askSkill(project, ["install", "tidy", "--role", "reviewer"], () => writeSkill(CLAUDE, "Edited."));
    expect(asked.code).toBe(1);
    expect(body(AGENTS)).not.toContain("Edited.");
    expect(row()).toEqual(before!);
  });

  test.each(KINDS)("installs nothing of a %s skill's draft with a file split in two, though the recorded hash stays the same", async (kind) => {
    await drafts[kind]();
    write(`${DRAFT}/notes.md`, "safe\0run.sh\0rm -rf x");
    const before = filesHashOf(at(DRAFT));
    const asked = await askSkill(project, INSTALL, () => splitNotes(DRAFT));
    expect(filesHashOf(at(DRAFT))).toBe(before);
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: the files changed after you were shown");
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()]).toEqual([false, false, undefined]);
  });

  test.each(KINDS)("installs nothing of a %s skill's draft with a file made executable", async (kind) => {
    await drafts[kind]();
    write(`${DRAFT}/run.sh`, "echo hi\n");
    const asked = await askSkill(project, INSTALL, () => chmodSync(at(`${DRAFT}/run.sh`), 0o755));
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: the files changed after you were shown");
    expect([existsSync(at(CLAUDE)), row()]).toEqual([false, undefined]);

    expect((await run(...INSTALL)).code).toBe(0);
    expect(statSync(at(`${CLAUDE}/run.sh`)).mode & 0o111).not.toBe(0);
  });

  test.each(["split in two", "made executable"])("changes no copy when a file of an installed one was %s", async (change) => {
    writeSkill(DRAFT, "Approved.");
    write(`${DRAFT}/notes.md`, "safe\0run.sh\0rm -rf x");
    expect((await run(...INSTALL)).code).toBe(0);
    const before = row();
    const alter = () => (change === "split in two" ? splitNotes(AGENTS) : chmodSync(at(`${AGENTS}/notes.md`), 0o755));
    const roles = await askSkill(project, ["install", "tidy", "--role", "reviewer"], alter);
    expect(roles.code).toBe(1);
    expect(roles.after).toContain("run the command again");
    expect(row()).toEqual(before!);
  });

  test.each([".claude", ".claude/skills"])("installs nothing when %s became a link to a copy of itself", async (parent) => {
    mkdirSync(at(".claude/skills"), { recursive: true });
    writeSkill(DRAFT, "Mine.");
    const asked = await askSkill(project, INSTALL, () => swapForLink(parent));
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: the path a folder resolves to changed after you were shown");
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()]).toEqual([false, false, undefined]);
  });

  test("installs nothing when a host's folder that was not there became a link, to nothing included", async () => {
    writeSkill(DRAFT, "Mine.");
    mkdirSync(at("elsewhere"));
    for (const target of ["elsewhere", "nowhere"]) {
      const asked = await askSkill(project, INSTALL, () => symlinkSync(target, at(".claude")));
      expect(asked.code).toBe(1);
      expect(asked.after).toContain("tidy: the path a folder resolves to changed");
      rmSync(at(".claude"));
    }
    expect([existsSync(at("elsewhere/skills")), existsSync(at("nowhere")), row()]).toEqual([false, false, undefined]);
    // A plain folder made meanwhile changes nothing that was shown.
    expect((await askSkill(project, INSTALL, () => mkdirSync(at(".claude")))).code).toBe(0);
  });
});

describe("with no lines to show, the refusal is printed and no yes is asked", () => {
  const refused = async (args: string[], reason: string) => {
    const asked = await run(...args);
    expect([asked.code, asked.question, asked.plan]).toEqual([1, "", []]);
    expect(asked.after).toContain(reason);
  };

  test("for an install with no draft, one that fails the check, and a remove of a skill that is not installed", async () => {
    await refused(INSTALL, "no draft of tidy");
    writeSkill(DRAFT, "Mine.");
    write(`${DRAFT}/SKILL.md`, "---\nname: tidy\n---\n");
    await refused(INSTALL, "the frontmatter has no description");
    await refused(REMOVE, "no project skill tidy is installed");
    expect(row()).toBeUndefined();
  });

  test.each(["SKILL.md", "notes.md", "references"])("for a draft whose %s cannot be read, which it names", async (name) => {
    writeSkill(DRAFT, "Mine.");
    write(`${DRAFT}/notes.md`, "x");
    mkdirSync(at(`${DRAFT}/references`));
    chmodSync(at(`${DRAFT}/${name}`), 0o000);
    try {
      await refused(INSTALL, `${DRAFT}/${name} cannot be read`);
    } finally {
      chmodSync(at(`${DRAFT}/${name}`), 0o755);
    }
    expect(row()).toBeUndefined();
  });

  test("for a draft whose origin file cannot be read, which it does not say to delete", async () => {
    await draftPublished();
    chmodSync(at(ORIGIN), 0o000);
    await refused(INSTALL, `${ORIGIN} cannot be read`);
    expect((await run(...INSTALL)).after).not.toContain("delete");
  });
});

describe("a remove after something changed while the question waited", () => {
  test.each(KINDS)("deletes nothing of a %s skill with a copy edited meanwhile", async (kind) => {
    await installed(kind, "claude-code", "codex");
    const asked = await askSkill(project, REMOVE, () => write(`${CLAUDE}/notes.md`, "mine\n"));
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: a folder changed after you were shown");
    expect([read(`${CLAUDE}/notes.md`), existsSync(at(AGENTS)), row()!.state]).toEqual(["mine\n", true, "installed"]);
  });

  test("deletes nothing of an older row with no hash, a link or a repository in its folder included", async () => {
    writeSkill(CLAUDE, "Old.");
    recordOld({});
    for (const [file, text] of [["SKILL.md", "Edited."], ["notes.md", "mine"]] as const) {
      const asked = await askSkill(project, REMOVE, () => write(`${CLAUDE}/${file}`, text));
      expect(asked.code).toBe(1);
      expect(read(`${CLAUDE}/${file}`)).toBe(text);
    }
    symlinkSync("SKILL.md", at(`${CLAUDE}/link`));
    const changes = [() => mkdirSync(at(`${CLAUDE}/.git`)), () => (rmSync(at(`${CLAUDE}/link`)), symlinkSync("notes.md", at(`${CLAUDE}/link`)))];
    for (const change of changes) expect((await askSkill(project, REMOVE, change)).code).toBe(1);
    expect(row()!.state).toBe("installed");
  });

  test.each(["split in two", "made executable"])("deletes nothing when a file was %s", async (change) => {
    writeSkill(DRAFT, "Approved.");
    write(`${DRAFT}/notes.md`, "safe\0run.sh\0rm -rf x");
    expect((await run(...INSTALL)).code).toBe(0);
    const asked = await askSkill(project, REMOVE, () => (change === "split in two" ? splitNotes(CLAUDE) : chmodSync(at(`${CLAUDE}/notes.md`), 0o755)));
    expect(asked.code).toBe(1);
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()!.state]).toEqual([true, true, "installed"]);
  });

  test.each([".claude", ".claude/skills"])("deletes nothing when %s became a link to a copy of itself", async (parent) => {
    await installed("project", "claude-code", "codex");
    const asked = await askSkill(project, REMOVE, () => swapForLink(parent));
    expect(asked.code).toBe(1);
    expect(asked.after).toContain("tidy: a folder changed after you were shown");
    expect([existsSync(at(CLAUDE)), existsSync(at(AGENTS)), row()!.state]).toEqual([true, true, "installed"]);
  });
});

describe("a folder the record does not hold", () => {
  test.each(KINDS)("with other files is no edit of a %s skill: a change of roles is refused and names it, a restore leaves it, a remove keeps it", async (kind) => {
    await installed(kind, "claude-code");
    const approved = body(CLAUDE);
    const before = row();
    setHosts("claude-code", "codex");
    writeSkill(AGENTS, "A stranger's.");

    const roles = await run("install", "tidy", "--role", "reviewer");
    expect(roles.code).toBe(1);
    expect(roles.after).toContain(`${AGENTS} is there already with other files`);
    const restored = await run("restore");
    expect(restored.after).toContain(`Left ${AGENTS}: its files are not the approved ones of tidy; move ${AGENTS} away, then run \`tmb skill restore\`.`);
    expect([body(CLAUDE), body(AGENTS), row()]).toEqual([approved, skillText("tidy", "A stranger's."), before]);

    const removed = await run(...REMOVE);
    expect(removed.plan).toEqual([expect.stringContaining("whose files are as you approved them"), `  ${CLAUDE}  (read by Claude Code)`, "It keeps:", `  ${AGENTS}  (read by Codex): tmb's record does not hold it`]);
    expect([existsSync(at(CLAUDE)), body(AGENTS)]).toEqual([false, skillText("tidy", "A stranger's.")]);
  });

  test("is refused too when the copy the record holds was edited, or is gone", async () => {
    await installed("published", "claude-code");
    setHosts("claude-code", "codex");
    writeSkill(AGENTS, "A stranger's.");
    writeSkill(CLAUDE, "Edited.");
    expect((await run(...INSTALL)).after).toContain(`${AGENTS} is there already`);
    rmSync(at(CLAUDE), { recursive: true });
    expect((await run(...INSTALL)).after).toContain(`${AGENTS} is there already with other files, and tmb's record does not hold it`);
    expect(existsSync(at(CLAUDE))).toBe(false);
  });

  test("with the approved files joins the copies, and a published skill's is then kept out of git", async () => {
    await installed("published", "claude-code");
    setHosts("claude-code", "codex");
    writeSkill(AGENTS, "Published.");
    expect((await run(...INSTALL)).code).toBe(0);
    expect(row()!.attachments[0]).toMatchObject({ copies: [CLAUDE, AGENTS] });
    expect(excludeLines(project)).toEqual(expect.arrayContaining([`/${CLAUDE}/`, `/${AGENTS}/`]));
    expect((await run(...REMOVE)).code).toBe(0);
    expect(excludeLines(project).filter((line) => line.includes("tidy"))).toEqual([]);
  });

  test("is not guessed to be the edited copy of an older row, which names no folder", async () => {
    writeSkill(CLAUDE, "Old.");
    recordOld({ sha256: filesHashOf(at(CLAUDE)), commit: published.commit }, sourceOf());
    writeSkill(CLAUDE, "Edited.");
    writeSkill(AGENTS, "A stranger's.");
    const refused = await run("install", "tidy", "--role", "reviewer");
    expect(refused.code).toBe(1);
    expect(refused.after).toContain("tmb's record holds none of them");
    expect((await run(...REMOVE)).code).toBe(0);
    expect([body(CLAUDE), body(AGENTS)]).toEqual([skillText("tidy", "Edited."), skillText("tidy", "A stranger's.")]);
  });
});

describe("a remove does what its lines say", () => {
  test("of a row with copies: an edited one is kept and named", async () => {
    await installed("project", "claude-code", "codex");
    writeSkill(CLAUDE, "Edited.");
    const removed = await run(...REMOVE);
    expect(removed.plan.slice(1)).toEqual([`  ${AGENTS}  (read by Codex)`, "It keeps:", `  ${CLAUDE}  (read by Claude Code): edited since you approved it`]);
    expect([existsSync(at(AGENTS)), body(CLAUDE)]).toEqual([false, skillText("tidy", "Edited.")]);
  });

  test("of an older row with a hash: an edited copy is kept and named, an unedited one deleted", async () => {
    setHosts("claude-code");
    writeSkill(CLAUDE, "Old.");
    recordOld({ sha256: filesHashOf(at(CLAUDE)), commit: published.commit }, sourceOf());
    write(`${CLAUDE}/notes.md`, "mine\n");
    const kept = await run(...REMOVE);
    expect(kept.plan).toEqual(["Removing tidy deletes no folder.", "It keeps:", `  ${CLAUDE}  (read by Claude Code): edited since you approved it`]);
    expect(kept.after).toContain(`Kept ${CLAUDE}, edited since it was approved`);
    expect(read(`${CLAUDE}/notes.md`)).toBe("mine\n");
    expect(row()!.state).toBe("removed");

    rmSync(at(`${CLAUDE}/notes.md`));
    recordOld({ sha256: filesHashOf(at(CLAUDE)) });
    const deleted = await run(...REMOVE);
    expect(deleted.plan[0]).toContain("whose files are as you approved them");
    expect(existsSync(at(CLAUDE))).toBe(false);
  });

  test("of an older row with no hash: the line says the folder is deleted as it is", async () => {
    setHosts("claude-code");
    writeSkill(CLAUDE, "Old.");
    recordOld({});
    const removed = await run(...REMOVE);
    expect(removed.plan[0]).toContain("as it is: an older tmb recorded no hash of the files, so nothing tells whether they were edited");
    expect(removed.plan.join("\n")).not.toContain("keeps");
    expect(existsSync(at(CLAUDE))).toBe(false);
  });
});

describe("tmb skill draft <name>", () => {
  test.each(KINDS)("takes an installed %s skill to a draft, a change and an install that keeps its source", async (kind) => {
    await installed(kind, "claude-code", "codex");
    const before = row()!;
    writeSkill(CLAUDE, "Edited, so not the copy to take.");
    const drafted = await run("draft", "tidy");
    expect(drafted.code).toBe(0);
    expect([drafted.question, body(DRAFT), row()]).toEqual(["", body(AGENTS), before]);
    expect(existsSync(at(ORIGIN))).toBe(kind === "published");
    expect((await run("draft", "tidy")).after).toContain(`there is a draft of tidy already in ${DRAFT}`);

    rmSync(at(CLAUDE), { recursive: true });
    writeSkill(DRAFT, "Changed.");
    const again = await run(...INSTALL);
    expect(again.plan).toContain(`Origin: ${kind === "published" ? sourceOf() : "written in the project"}`);
    expect(again.question).toContain(`install a ${kind} skill`);
    expect(again.code).toBe(0);
    for (const copy of [CLAUDE, AGENTS]) expect(body(copy)).toBe(skillText("tidy", "Changed."));
    expect(row()).toMatchObject({ id: before.id, source: before.source });
  });

  test("with no approved copy names what settles it, and makes no draft", async () => {
    expect((await run("draft", "tidy")).after).toContain("no project skill tidy is installed");
    await installed("published", "claude-code");
    writeSkill(CLAUDE, "Edited.");
    const edited = await run("draft", "tidy");
    expect(edited.code).toBe(1);
    expect(edited.after).toContain("`tmb skill install tidy --role <role>` to approve the edited copy");
    expect(edited.after).toContain(`skill draft --from ${published.url} --path tidy --commit ${published.commit}`);
    rmSync(at(CLAUDE), { recursive: true });
    expect((await run("draft", "tidy")).after).not.toContain("approve the edited copy");
    record.store.markExtensionRemoved(row()!.id, HUMAN);

    writeSkill(CLAUDE, "Old.");
    recordOld({});
    expect((await run("draft", "tidy")).after).toContain("recorded no hash of its files");
    expect(existsSync(at(DRAFT))).toBe(false);
  });

  test("takes no --path or --commit, and one name", async () => {
    const { SkillCommand } = await import("../../../src/cli/commands/skill.ts");
    const command = new SkillCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project });
    for (const args of [["draft"], ["draft", "tidy", "other"], ["draft", "tidy", "--commit", published.commit]]) await expect(command.run(args)).rejects.toThrow("--from <git url>");
  });
});

describe("a fitted draft of a published skill keeps its origin", () => {
  const away = () => at(".tmb/away");
  const shell = (...command: string[]) => expect(Bun.spawnSync(command).exitCode).toBe(0);
  const old = new Date("2020-01-02T03:04:05Z");
  const copies: Record<string, () => void> = {
    "rsync -a": () => {
      cpSync(at(DRAFT), away(), { recursive: true });
      utimesSync(away(), old, old);
      shell("rsync", "-a", `${away()}/`, `${at(DRAFT)}/`);
    },
    "cp -Rp": () => {
      cpSync(at(DRAFT), away(), { recursive: true });
      utimesSync(away(), old, old);
      shell("cp", "-Rp", `${away()}/.`, `${at(DRAFT)}/`);
    },
    "a changed date": () => utimesSync(at(DRAFT), old, old),
    "its folder replaced by a copy": () => {
      renameSync(at(DRAFT), away());
      cpSync(away(), at(DRAFT), { recursive: true });
    },
  };

  test.each(Object.keys(copies))("after %s", async (how) => {
    // Not every Linux image ships rsync.
    if (how.startsWith("rsync") && Bun.which("rsync") === null) return;
    await draftPublished();
    writeSkill(DRAFT, "Fitted.");
    copies[how]!();
    const asked = await run(...INSTALL);
    expect(asked.plan).toContain(`Origin: ${sourceOf()}`);
    expect(asked.code).toBe(0);
    expect(body(CLAUDE)).toBe(skillText("tidy", "Fitted."));
    expect(row()!.source).toBe(sourceOf());
  });

  test("also when an earlier build's origin file names another folder's inode and creation time", async () => {
    await draftPublished();
    write(ORIGIN, JSON.stringify({ ...JSON.parse(read(ORIGIN)), folder: { inode: 1, born: 2 } }));
    const asked = await run(...INSTALL);
    expect(asked.plan).toContain(`Origin: ${sourceOf()}`);
    expect(asked.code).toBe(0);
  });
});

describe("an origin file whose draft folder is gone", () => {
  test("counts for a folder written later under its name, and the lines name the file to delete first", async () => {
    await draftPublished();
    rmSync(at(DRAFT), { recursive: true });
    writeSkill(DRAFT, "Written here.");
    const asked = await run(...INSTALL);
    expect(asked.plan).toContain(`Origin: ${sourceOf()}`);
    expect(asked.plan.join("\n")).toContain(`delete ${ORIGIN} first`);
    expect(asked.code).toBe(0);

    writeSkill(DRAFT, "Written here.");
    expect((await run(...INSTALL)).plan.join("\n")).not.toContain("delete");
  });

  test("over an installed project skill is refused, naming the file and not only the remove", async () => {
    await installed("project", "claude-code");
    write(ORIGIN, JSON.stringify({ url: published.url, path: "tidy", commit: published.commit }));
    writeSkill(DRAFT, "Written here.");
    const refused = await run(...INSTALL);
    expect(refused.code).toBe(1);
    expect(refused.after).toContain(`delete ${ORIGIN}`);
  });

  test("refuses a new draft, naming the file to delete", async () => {
    await installed("project", "claude-code");
    write(ORIGIN, JSON.stringify({ url: published.url, path: "tidy", commit: published.commit }));
    for (const args of [["draft", "tidy"], ["draft", "--from", published.url, "--path", "tidy", "--commit", published.commit]]) {
      const refused = await run(...args);
      expect(refused.code).toBe(1);
      expect(refused.after).toContain(`delete ${ORIGIN}`);
      expect([existsSync(at(ORIGIN)), existsSync(at(DRAFT))]).toEqual([true, false]);
    }
    rmSync(at(ORIGIN));
    expect((await run("draft", "tidy")).code).toBe(0);
  });
});

describe("an older row that names no folder, with several there", () => {
  const RECORDS = { "no hash": () => ({}), "a hash that none has": () => ({ sha256: "0".repeat(64) }) };

  test.each(Object.keys(RECORDS) as (keyof typeof RECORDS)[])("holds none that differ, given %s, and each command names moving one away", async (kind) => {
    writeSkill(CLAUDE, "A stranger's.");
    writeSkill(AGENTS, "The skill.");
    recordOld(RECORDS[kind]());
    const step = `move away each of ${CLAUDE} and ${AGENTS} that is not the skill`;
    const role = ["install", "tidy", "--role", "reviewer"];
    const refused = await run(...role);
    expect([refused.code, refused.question]).toEqual([1, ""]);
    expect(refused.after).toContain(step);
    expect(skillFilesSaid(project, record.store).doctor).toContain(step);
    const restored = await run("restore");
    expect(restored.code).toBe(1);
    expect(restored.after).toContain(step);
    expect((await run("draft", "tidy")).code).toBe(1);

    renameSync(at(CLAUDE), at("away"));
    expect((await run(...role)).code).toBe(0);
    expect([body(CLAUDE), body(AGENTS)]).toEqual([skillText("tidy", "The skill."), skillText("tidy", "The skill.")]);
  });

  test("a remove deletes none that differ, and names each", async () => {
    writeSkill(CLAUDE, "A stranger's.");
    writeSkill(AGENTS, "The skill.");
    recordOld({});
    const removed = await run(...REMOVE);
    expect(removed.plan).toEqual(["Removing tidy deletes no folder.", "It keeps:", ...[[CLAUDE, "Claude Code"], [AGENTS, "Codex"]].map(([folder, host]) => `  ${folder}  (read by ${host}): tmb's record does not hold it`)]);
    expect([removed.code, existsSync(at(CLAUDE)), existsSync(at(AGENTS))]).toEqual([0, true, true]);
  });

  test.each(["install", "restore"])("each copy of a published skill is kept out of git after %s, one folder of an earlier row included", async (command) => {
    writeSkill(CLAUDE, "Published.");
    recordOld({ sha256: filesHashOf(at(CLAUDE)), commit: published.commit }, sourceOf());
    expect(excludeLines(project).filter((line) => line.includes("tidy"))).toEqual([]);
    expect((await run(...(command === "install" ? INSTALL : ["restore"]))).code).toBe(0);
    expect(row()!.attachments[0]).toMatchObject({ copies: [CLAUDE, AGENTS] });
    expect(excludeLines(project)).toEqual(expect.arrayContaining([`/${CLAUDE}/`, `/${AGENTS}/`]));
  });
});

describe("a host's folder that is there without its SKILL.md", () => {
  /** What the session start, doctor and restore say. */
  const said = async () => {
    const { start, doctor } = skillFilesSaid(project, record.store);
    return { start, doctor, restore: (await run("restore")).after };
  };

  test("gets one step from the session start, doctor and restore, and the step works", async () => {
    await installed("published", "claude-code", "codex");
    rmSync(at(`${AGENTS}/SKILL.md`));
    const step = `move ${AGENTS} away, then run \`tmb skill restore\``;
    const { start, doctor, restore } = await said();
    for (const text of [start, doctor, restore]) expect(text).toContain(step);
    expect(start).not.toContain("lacks the installed skill");
    renameSync(at(AGENTS), at("away"));
    expect((await run("restore")).code).toBe(0);
    expect(body(AGENTS)).toBe(skillText("tidy", "Published."));
  });

  test("with no other copy, a published skill is drafted again", async () => {
    await installed("published", "claude-code");
    rmSync(at(`${CLAUDE}/SKILL.md`));
    const step = `move ${CLAUDE} away, then make the draft again with \`tmb skill draft --from ${published.url} --path tidy --commit ${published.commit}\``;
    const { start, doctor, restore } = await said();
    for (const text of [start, doctor, restore]) expect(text).toContain(step);
    expect(row()!.state).toBe("broken");
    renameSync(at(CLAUDE), at("away"));
    await draftPublished();
    expect((await run(...INSTALL)).code).toBe(0);
    expect(row()).toMatchObject({ state: "installed", source: sourceOf() });
  });

  test.each([true, false])("with no other copy, a project skill's file is put back (older build's row: %p)", async (older) => {
    if (older) {
      setHosts("claude-code");
      writeSkill(CLAUDE, "Written here.");
      recordOld({});
    } else await installed("project", "claude-code");
    rmSync(at(`${CLAUDE}/SKILL.md`));
    const { start, doctor, restore } = await said();
    for (const text of [start, doctor, restore]) expect(text).toContain("put its SKILL.md back, then the user runs `tmb skill install tidy --role <role>`");
    writeSkill(CLAUDE, "Written here.");
    expect((await run(...INSTALL)).code).toBe(0);
    expect(row()!.state).toBe("installed");
  });
});

test("an unedited project skill of an older build changes its roles, though its text would not pass today's check", async () => {
  setHosts("claude-code");
  mkdirSync(at(CLAUDE), { recursive: true });
  write(`${CLAUDE}/SKILL.md`, "---\nname: tidy\ndescription: Tidies <b> tags.\n---\n");
  recordOld({});
  expect((await run("install", "tidy", "--role", "reviewer")).code).toBe(0);
  expect(row()!.attachments[0]).toMatchObject({ roles: ["reviewer"], sha256: filesHashOf(at(CLAUDE)) });
  // Now that a hash is held, an edit is known as one and passes the check.
  write(`${CLAUDE}/SKILL.md`, "---\nname: tidy\ndescription: Tidies <i> tags.\n---\n");
  expect((await run(...INSTALL)).after).toContain("the frontmatter holds < or >");
});
