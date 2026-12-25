// A pull request's commits, read from a throwaway repo beside a seeded record: which commits are its own, the
// task each is tied to, and what is said when the record or the clone lacks them.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import { type GitReader, PULL_REQUEST_COMMITS_CAP, pullRequestCommits, readGit } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { TEST_AUTHOR } from "../../lib/values.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const HUMAN: Actor = { kind: "human" };
const REMOTE = "github.com/o/r";
const READ_ONLY = ["cat-file", "log", "merge-base", "rev-list", "rev-parse"];

let record: TestRecord;
let store: Store;
let db: Database;
let clone: string;
let base: string;
let ran: string[][];

const recording: GitReader = (dir, args) => {
  ran.push([...args]);
  return readGit(dir, args);
};
const read = async (id: string) => (await pullRequestCommits(db, record.dir, id, recording))!;
const subjects = async (id: string) => (await read(id)).commits.map((commit) => commit.subject);
const change = (name: string) => commitFiles(clone, { [`${name}.txt`]: name }, name);

let number = 0;
function pullRequest(fields: Record<string, unknown>, repo = "tools"): string {
  number += 1;
  return store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: store.registerRepo(HUMAN, repo), state: "open", base_branch: "main", remote: REMOTE, remote_id: `P${number}`, ...fields });
}
function task(title: string, baseCommit: string): string {
  const issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "The goal", body: "", repo_id: store.registerRepo(HUMAN, "tools"), state: "open", remote: REMOTE, remote_id: title });
  return store.appendTask(PLANNER, { issueId, title, state: "in_progress", repo: "tools", baseCommit });
}

beforeEach(() => {
  record = openRecord();
  ({ store } = record);
  clone = path.join(record.dir, "tools");
  base = gitRepo(clone, { "a.txt": "a" });
  git(clone, "checkout", "-q", "-b", "feat/x");
  db = new Database(record.path, { readonly: true });
  ran = [];
});
afterEach(() => {
  db.close();
  record.close();
});

test("an open pull request lists the commits its base branch lacks, oldest first, with hash, subject, author and time", async () => {
  const [one, two] = [change("one"), change("two")];
  const answer = await read(pullRequest({ head_commit: two, commit_count: 2 }));
  expect(answer).toMatchObject({ total: 2, stored_count: 2, missing: null });
  expect(answer.commits.map(({ sha, subject, author }) => [sha, subject, author])).toEqual([[one, "one", TEST_AUTHOR.name], [two, "two", TEST_AUTHOR.name]]);
  expect(answer.commits[0]!.committed_at).toBe(git(clone, "show", "-s", "--format=%cI", one));
});

test("a merged pull request lists its commits from its merge commit's first parent, though the base branch holds them", async () => {
  const head = change("one");
  git(clone, "checkout", "-q", "main");
  change("other");
  git(clone, "merge", "-q", "--no-ff", "-m", "merge", head);
  const merge = git(clone, "rev-parse", "HEAD");
  expect(await subjects(pullRequest({ state: "merged", head_commit: head, merge_commit: merge }))).toEqual(["one"]);
});

test("a squash-merged pull request whose head is still in the clone lists its commits from the merge base", async () => {
  change("one");
  const head = change("two");
  git(clone, "checkout", "-q", "main");
  const squash = change("squash");
  expect(await subjects(pullRequest({ state: "merged", head_commit: head, merge_commit: squash }))).toEqual(["one", "two"]);
  expect(await subjects(pullRequest({ state: "merged", head_commit: head, merge_commit: "f".repeat(40) }))).toEqual(["one", "two"]);
});

test("a base branch with no local copy is read from origin's fetched one", async () => {
  const head = change("one");
  git(clone, "update-ref", "refs/remotes/origin/dev", base);
  expect(await subjects(pullRequest({ head_commit: head, base_branch: "dev" }))).toEqual(["one"]);
});

test("an open pull request whose local base branch is behind origin's fetched one lists its own commits alone", async () => {
  const own = change("own");
  git(clone, "checkout", "-q", "--detach", base);
  const newer = change("newer base");
  git(clone, "update-ref", "refs/remotes/origin/main", newer);
  git(clone, "checkout", "-q", "feat/x");
  git(clone, "merge", "-q", "--no-ff", "-m", "merge the base", newer);
  const head = git(clone, "rev-parse", "HEAD");
  expect(git(clone, "rev-parse", "main")).toBe(base);
  expect(await subjects(pullRequest({ head_commit: head }))).toEqual(["own", "merge the base"]);
});

test("an open pull request whose local base branch is ahead of origin's fetched one leaves out the local one's commits", async () => {
  git(clone, "update-ref", "refs/remotes/origin/main", base);
  git(clone, "checkout", "-q", "main");
  change("local base");
  git(clone, "checkout", "-q", "-b", "feat/y");
  expect(await subjects(pullRequest({ head_commit: change("own") }))).toEqual(["own"]);
});

test("an open pull request whose local and fetched base branches have diverged leaves out the commits of both", async () => {
  git(clone, "checkout", "-q", "--detach", base);
  const fetched = change("fetched base");
  git(clone, "update-ref", "refs/remotes/origin/main", fetched);
  git(clone, "checkout", "-q", "main");
  change("local base");
  git(clone, "checkout", "-q", "-b", "feat/y");
  git(clone, "merge", "-q", "--no-ff", "-m", "merge the fetched base", fetched);
  expect(await subjects(pullRequest({ head_commit: change("own") }))).toEqual(["merge the fetched base", "own"]);
});

test("each commit is tied to the task that recorded it or whose branch contains it, and to none otherwise", async () => {
  const second = task("Second", base);
  const first = task("First", base);
  const [a1, a2, b1, b2] = [change("a1"), change("a2"), change("b1"), change("b2")];
  store.updateTask(PLANNER, first, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: a2, foldedFrom: base });
  store.updateTask(PLANNER, second, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: b2, foldedFrom: a2 });
  const head = change("by hand, for task Second");
  const { commits } = await read(pullRequest({ head_commit: head }));
  expect(commits.map(({ sha, task_id, task_title }) => [sha, task_id, task_title])).toEqual([
    [a1, first, "First"],
    [a2, first, "First"],
    [b1, second, "Second"],
    [b2, second, "Second"],
    [head, null, null],
  ]);
});

test("a task whose recorded base its commit does not descend from is tied to that commit alone", async () => {
  const id = task("Rewritten", "e".repeat(40));
  change("one");
  const head = change("two");
  store.updateTask(PLANNER, id, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: head });
  expect((await read(pullRequest({ head_commit: head }))).commits.map((commit) => commit.task_id)).toEqual([null, id]);
});

test("a list past the cap keeps the oldest commits and says how many there are", async () => {
  const count = PULL_REQUEST_COMMITS_CAP + 1;
  const tree = git(clone, "rev-parse", "HEAD^{tree}");
  let head = base;
  for (let at = 1; at <= count; at += 1) head = git(clone, "commit-tree", tree, "-p", head, "-m", `c${at}`);
  const answer = await read(pullRequest({ head_commit: head }));
  expect(answer.total).toBe(count);
  expect(answer.commits).toHaveLength(PULL_REQUEST_COMMITS_CAP);
  expect([answer.commits[0]!.subject, answer.commits.at(-1)!.subject]).toEqual(["c1", `c${PULL_REQUEST_COMMITS_CAP}`]);
});

test("with no head commit, one that is no hash, or no base branch, it says not stored and runs no git on that value", async () => {
  for (const head_commit of [null, "--output=x", "main", "abcdef1"]) expect(await read(pullRequest({ head_commit, commit_count: 3 }))).toEqual({ commits: [], total: 0, stored_count: 3, missing: "not_stored" });
  expect(ran).toEqual([]);
  expect((await read(pullRequest({ head_commit: change("one"), base_branch: null }))).missing).toBe("not_stored");
});

test("with a head commit, a base branch or a folder the machine lacks, it says not in the clone", async () => {
  const head = change("one");
  expect(await read(pullRequest({ head_commit: "f".repeat(40), commit_count: 3 }))).toEqual({ commits: [], total: 0, stored_count: 3, missing: "not_in_clone" });
  expect((await read(pullRequest({ head_commit: head, base_branch: "gone" }))).missing).toBe("not_in_clone");
  expect((await read(pullRequest({ head_commit: head }, "elsewhere"))).missing).toBe("not_in_clone");
  rmSync(path.join(clone, ".git"), { recursive: true });
  expect((await read(pullRequest({ head_commit: head }))).missing).toBe("not_in_clone");
});

test("a pull request the record does not hold gives null", async () => {
  expect(await pullRequestCommits(db, record.dir, "none")).toBeNull();
});

test("it runs read-only git commands alone and leaves every ref as it was", async () => {
  const head = change("one");
  const refs = git(clone, "for-each-ref");
  await read(pullRequest({ head_commit: head }));
  await read(pullRequest({ state: "merged", head_commit: head }));
  const commands = ran.map((args) => (args[0] === "-c" ? args[2]! : args[0]!));
  expect([...new Set(commands)].sort()).toEqual(READ_ONLY);
  expect(git(clone, "for-each-ref")).toBe(refs);
});

test("a commit a partial clone lacks is never fetched from its remote", async () => {
  const origin = path.join(record.dir, "origin");
  gitRepo(origin, { "a.txt": "a" }, "main", { "uploadpack.allowFilter": "true", "uploadpack.allowAnySHA1InWant": "true" });
  const partial = path.join(record.dir, "partial");
  git(record.dir, "clone", "-q", "--filter=blob:none", `file://${origin}`, partial);
  const later = commitFiles(origin, { "b.txt": "b" }, "later");
  expect((await read(pullRequest({ head_commit: later }, "partial"))).missing).toBe("not_in_clone");
  expect(await readGit(partial, ["cat-file", "-e", later])).toBeNull();
});
