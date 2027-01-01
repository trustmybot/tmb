// preparedProject, the feature-branch fixtures' own helper: a project a setup left is made once for the same start and
// copied, a start that differs in any way gets its own, and a copy shares nothing with the next.
import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectDbPath, readSettings, writeSetting } from "../../../../../src/engine/index.ts";
import { git } from "../../../../lib/git.ts";
import { recordTexts } from "../../../../lib/record-texts.ts";
import { closeFeatureProject, commitFile, FEATURE, featureWithWork, HUMAN, issueId, openFeatureProject, preparedProject, project, scratch, startTask, store, tip, useFeatureProject } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

/** Replaces the test's project with a new one, as the next test gets it. */
function nextProject(): void {
  closeFeatureProject();
  openFeatureProject();
}

/** Runs a setup under `name` in the project after `before`, and says whether it was played or a copy was given. */
async function played(name: string, args: unknown[] = [], before: () => void = () => {}): Promise<boolean> {
  nextProject();
  before();
  let ran = false;
  await preparedProject(name, args, async () => {
    ran = true;
    writeFileSync(path.join(project, "made.txt"), "made\n");
  });
  expect(existsSync(path.join(project, "made.txt"))).toBe(true);
  return ran;
}

test("the same start is played once, though each project has its own folder, ids and times", async () => {
  expect(await played("same")).toBe(true);
  expect(await played("same")).toBe(false);
});

const starts: { what: string; args?: unknown[]; before?: () => void }[] = [
  { what: "an argument", args: ["other"] },
  { what: "a setting", before: () => writeSetting(store, HUMAN, "checks", ["false"]) },
  { what: "a commit", before: () => void commitFile(project, "b.txt") },
  { what: "a file not committed", before: () => writeFileSync(path.join(project, "b.txt"), "b\n") },
  { what: "an empty folder", before: () => void mkdirSync(path.join(project, "empty")) },
  { what: "git's config", before: () => void git(project, "config", "core.abbrev", "12") },
];
for (const { what, args, before } of starts) {
  test(`${what} changed before the setup gives its own state`, async () => {
    await played(what);
    expect(await played(what, args, before)).toBe(true);
    expect(await played(what)).toBe(false);
  });
}

test("an empty folder made before the setup is still there after it, in a copy too", async () => {
  const before = () => void mkdirSync(path.join(project, "outer", "empty"), { recursive: true });
  await played("keeps an empty folder");
  for (const ran of [true, false]) {
    expect(await played("keeps an empty folder", [], before)).toBe(ran);
    expect(existsSync(path.join(project, "outer", "empty"))).toBe(true);
  }
});

test("a changed setting is still there after the setup, and not in the next test's copy", async () => {
  writeSetting(store, HUMAN, "checks", ["true", "true"]);
  await featureWithWork();
  expect(readSettings(store).checks).toEqual(["true", "true"]);
  nextProject();
  await featureWithWork();
  expect(readSettings(store).checks).toEqual(["true"]);
});

test("a project with a remote beside it, or one that names its scratch folder, is always played on as it is", async () => {
  const remote = () => mkdirSync(path.join(scratch, "origin.git"));
  const named = () => writeSetting(store, HUMAN, "pr_tests", { command: `touch ${scratch}/ran`, report: "out.xml" });
  for (const before of [remote, named]) {
    expect(await played("not copied", [], before)).toBe(true);
    expect(await played("not copied", [], before)).toBe(true);
  }
});

test("a change to one copy, in its files, its branches or its record, does not reach the next", async () => {
  const first = await featureWithWork();
  const made = tip();
  startTask(["b.txt"], { feature: FEATURE });
  commitFile(project, "base.txt");
  git(project, "update-ref", `refs/heads/${FEATURE}`, "main");
  first.tip = "changed";
  nextProject();
  const next = await featureWithWork();
  expect(next).toEqual({ featureId: store.findFeature(FEATURE)!.id, tip: made });
  expect(tip()).toBe(made);
  expect(existsSync(path.join(project, "base.txt"))).toBe(false);
  expect(store.listTasks()).toHaveLength(1);
});

test("a copy names its own folder where the record holds a path, and its events still refuse a change", async () => {
  await featureWithWork();
  const madeIn = scratch;
  nextProject();
  await featureWithWork();
  expect(scratch).not.toBe(madeIn);
  const db = new Database(projectDbPath(project));
  try {
    const held = recordTexts(db);
    expect(held).toContain(path.join(project, ".tmb", "worktrees"));
    expect(held).not.toContain(madeIn);
    expect(() => db.run("UPDATE events SET data = '{}'")).toThrow("append-only");
  } finally {
    db.close();
  }
});

test("a copy names its own folder inside a value the log packs too", async () => {
  const prepare = () => preparedProject("a packed scratch path", [], async () => {
    return store.appendComment(HUMAN, { issueId, kind: "note", body: `${scratch} `.repeat(20) });
  });
  const madeIn = scratch;
  const id = await prepare();
  nextProject();
  expect(await prepare()).toBe(id);
  expect(store.history(id)[0]!.data.body).toBe(`${scratch} `.repeat(20));
  const db = new Database(projectDbPath(project), { readonly: true });
  try {
    expect(db.query("SELECT packed IS NOT NULL AS packed FROM events WHERE record_id = ?").get(id)).toEqual({ packed: 1 });
    expect(recordTexts(db)).not.toContain(madeIn);
  } finally {
    db.close();
  }
});

test("search indexes the copy's scratch path and no longer matches the original", async () => {
  const prepare = () => preparedProject("an indexed scratch path", [], async () => {
    return store.appendComment(HUMAN, { issueId, kind: "note", body: scratch });
  });
  const madeIn = scratch;
  const id = await prepare();
  nextProject();
  expect(await prepare()).toBe(id);
  const db = new Database(projectDbPath(project), { readonly: true });
  try {
    const search = db.query<{ body: string }, [string, string]>("SELECT body FROM search WHERE record_id = ? AND search MATCH ?");
    expect(search.all(id, `"${path.basename(scratch)}"`)).toEqual([{ body: scratch }]);
    expect(search.all(id, `"${path.basename(madeIn)}"`)).toEqual([]);
  } finally {
    db.close();
  }
});

test("a copy's worktree is its own, though git keeps its path in files", async () => {
  const withWorktree = () => preparedProject("a worktree", [], async () => void git(project, "worktree", "add", "-q", path.join(project, ".tmb", "worktrees", "one"), "-b", "one"));
  await withWorktree();
  nextProject();
  await withWorktree();
  const worktree = path.join(project, ".tmb", "worktrees", "one");
  expect(git(worktree, "rev-parse", "--show-toplevel")).toBe(worktree);
  expect(git(project, "worktree", "list", "--porcelain")).toContain(`worktree ${worktree}\n`);
  commitFile(worktree, "b.txt");
  expect(git(project, "show", "one:b.txt")).toBe("b.txt");
});

const leftovers = [
  { what: "leaves a link into its scratch folder", setup: async () => symlinkSync(scratch, path.join(project, "link")) },
  { what: "returns a path in its scratch folder", setup: async () => project },
];
for (const { what, setup } of leftovers) {
  test(`a setup that ${what} is refused`, async () => {
    await expect(preparedProject<unknown>(what, [], setup)).rejects.toThrow("which a copy would keep");
  });
}

test("a setup that writes a file beside the project is refused, with the file's name", async () => {
  const setup = async () => writeFileSync(path.join(scratch, "report.xml"), "");
  await expect(preparedProject("writes beside the project", [], setup)).rejects.toThrow("leaves report.xml beside the project, which a copy would lose");
});
