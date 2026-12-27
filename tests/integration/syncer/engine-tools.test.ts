// The syncer and the engine's tools together, the smallest case of each way they meet: a tool writes
// a mirrored issue through the syncer's writer, a tool brings in an issue through its reader, and a
// fold's finished checks reach the planner. Made-up answers: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Actor, keepTeams, projectDbPath } from "../../../src/engine/index.ts";
import { OPERATIONS } from "../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { type Ask, Folder, foldPullRequest, remoteIssueReader, runBackfill, type Send, syncProject, writeIssue } from "../../../src/syncer/index.ts";
import { toComment, toIssue, toMilestone, toPullRequest } from "../../../src/syncer/github.ts";
import { takeOutsideChanges } from "../../lib/outside-changes.ts";
import { runStepTo } from "../../lib/older-record.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { jsonAnswer as json } from "../../lib/sync-answer.ts";
import { downgradeGithubFieldsToV51 } from "../../unit/engine/record/store-fixtures.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "h" };
const REMOTE = "github.com/trustmybot/tmb";
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const URL = "https://github.com/trustmybot/tmb";

let record: TestRecord;

beforeEach(() => {
  record = openRecord();
  spawnSync("git", ["init", "-q", record.dir]);
  spawnSync("git", ["-C", record.dir, "remote", "add", "origin", `${URL}.git`]);
});
afterEach(() => record.close());

const rawIssue = (over: Record<string, unknown> = {}) => ({ node_id: "I1", number: 1, html_url: `${URL}/issues/1`, title: "Mirror the remote", body: "", state: "open", state_reason: null, labels: [], assignees: [], user: { login: "octocat" }, created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-26T00:00:00Z", ...over });

/** The issue as a poll reads it, closed once `closed`. */
const polled = (closed: boolean) => ({
  milestones: [],
  comments: [],
  pullRequests: [],
  issues: [
    { remote: REMOTE, remoteId: "I1", remoteUpdatedAt: closed ? "2026-11-28T00:00:00Z" : "2026-11-26T00:00:00Z", gone: false, url: `${URL}/issues/1`, author: "octocat", createdAt: "2026-11-26T00:00:00Z", number: 1, title: "Mirror the remote", body: "", state: closed ? ("closed" as const) : ("open" as const), stateReason: closed ? ("completed" as const) : null, status: null, statusCategory: null, type: null, labels: [], assignees: [], fields: null, milestoneRemoteId: null },
  ],
});

describe("the engine's tools with the syncer", () => {
  test("the Human's close of a mirrored issue goes to the remote first and is recorded as the Human's, so the next poll writes nothing", async () => {
    const { store, dir } = record;
    new Folder(store, ".").fold(polled(false));
    const id = store.listIssues()[0]!.id;
    const send: Send = async () => json(rawIssue({ state: "closed", state_reason: "completed", updated_at: "2026-11-28T00:00:00Z" }));
    const ask: Ask = async () => json(rawIssue());
    await OPERATIONS.issue_update.run(store, HUMAN, { id, state: "closed" }, { projectDir: dir, remoteIssues: (target, edit) => writeIssue({ ask, send, target, edit, now: new Date("2026-11-28T00:00:00Z") }) });
    expect(store.history(id).at(-1)).toMatchObject({ actor: HUMAN, data: { state: "closed", state_reason: "completed", remote_updated_at: "2026-11-28T00:00:00Z" } });
    const events = store.history(id).length;
    expect(new Folder(store, ".").fold(polled(true)).updated).toBe(0);
    expect(store.history(id)).toHaveLength(events);
  });

  test("a tool call brings in an issue the record lacks", async () => {
    const ask: Ask = async (request) =>
      request.graphql !== undefined
        ? json({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] } }] } })
        : json(rawIssue());
    const session = new ToolSession(record.dir, "host-a", false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, undefined, undefined, undefined, undefined, remoteIssueReader({ askFor: () => ask }));
    try {
      const answer = await session.call("issue_get", { id: "trustmybot/tmb#1" });
      expect(answer.isError).toBeUndefined();
      expect(record.store.listIssues().map((issue) => issue.title)).toEqual(["Mirror the remote"]);
    } finally {
      session.close();
    }
  });

  test("checks that finished on a pull request tmb opened before its first fold are told to the planner once", async () => {
    const { store } = record;
    const id = store.createFeature(PLANNER, { name: "feat/ci", baseBranch: "dev", baseCommit: "abc1234" });
    store.updateFeature(PLANNER, id, { prUrl: `${URL}/pull/2`, state: "pr_open" });
    takeOutsideChanges(store);
    const pull = { html_url: `${URL}/pull/2`, node_id: "P2", number: 2, title: "Mirror", body: "", state: "open", merged_at: null, draft: false, user: { login: "octocat" }, head: { sha: "abc1234", ref: "feat/ci", repo: { full_name: "trustmybot/tmb" } }, base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } }, labels: [], assignees: [], created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-27T00:00:00Z" };
    const node = { id: "P2", state: "OPEN", mergedBy: null, timelineItems: { nodes: [] }, closingIssuesReferences: { nodes: [] }, reviewDecision: null, commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] } };
    const ask: Ask = async (request) => {
      if (request.graphql === undefined) return json(pull);
      return request.graphql.variables.ids === undefined ? json({ data: { node: { commits: { pageInfo: { hasPreviousPage: false, startCursor: null }, nodes: [] } } } }) : json({ data: { nodes: [node] } });
    };
    await foldPullRequest(store, ".", REPO, ask, 2, { now: () => new Date("2026-11-30T00:00:00Z") });
    expect(takeOutsideChanges(store).split("\n").filter((line) => line.startsWith("- "))).toEqual([expect.stringContaining(`- pull request #2 ${URL}/pull/2 (feature branch feat/ci): checks passed`)]);
    expect(takeOutsideChanges(store)).toBe("");
  });

  test("the poll that fills the new columns after the upgrade to version 52 tells the planner nothing, and a change after it is told", () => {
    const { store, dir } = record;
    const saved = JSON.parse(readFileSync(join(import.meta.dir, "../../unit/syncer/fixtures/list-fields.json"), "utf8"));
    saved.comment.html_url = `${URL}/issues/947#issuecomment-8013492724`;
    saved.review_comment.html_url = `${URL}/pull/982#discussion_r5039176164`;
    const fold = (pullRequest: Record<string, unknown> = {}) =>
      new Folder(store, ".").fold({
        issues: [toIssue(saved.issue, REMOTE)],
        pullRequests: [toPullRequest({ ...saved.pull_request, ...pullRequest }, REMOTE)],
        comments: [toComment(saved.comment, REMOTE, false), toComment(saved.review_comment, REMOTE, true)],
        milestones: [toMilestone(saved.milestone, REMOTE)],
      });
    fold();
    const db = new Database(projectDbPath(dir));
    try {
      downgradeGithubFieldsToV51(db);
      runStepTo(db, 52);
      runStepTo(db, 53);
      runStepTo(db, 54);
      runStepTo(db, 55);
      runStepTo(db, 56);
      runStepTo(db, 57);
      runStepTo(db, 58);
      runStepTo(db, 59);
      runStepTo(db, 60);
      runStepTo(db, 61);
      runStepTo(db, 62);
      runStepTo(db, 63);
      runStepTo(db, 64);
      runStepTo(db, 65);
      runStepTo(db, 66);
      runStepTo(db, 67);
      runStepTo(db, 68);
      runStepTo(db, 69);
      runStepTo(db, 70);
      runStepTo(db, 71);
      runStepTo(db, 72);
      runStepTo(db, 73);
      runStepTo(db, 74);
      runStepTo(db, 75);
    } finally {
      db.close();
    }
    takeOutsideChanges(store);
    expect(fold().updated).toBe(5);
    expect(takeOutsideChanges(store)).toBe("");
    fold({ title: "Another title", updated_at: "2026-12-24T00:00:00Z" });
    expect(takeOutsideChanges(store)).toContain('retitled "Another title", opened by "Zax-TMB" (MEMBER) on the remote');
  });

  test("a mention of the project's account that a fold reads is told to the planner once, by its writer's row, and not at a later fold", () => {
    const { store } = record;
    record.set("account", "zax");
    const comment = (id: number, body: string, role: string) => toComment({ node_id: `C${id}`, body, html_url: `${URL}/issues/1#issuecomment-${id}`, user: { login: "ann" }, author_association: role, created_at: "2026-11-27T00:00:00Z", updated_at: "2026-11-27T00:00:00Z" }, REMOTE, false);
    const fold = (body: string, updated: string, comments: ReturnType<typeof comment>[]) => new Folder(store, ".", false, record.settings()).fold({ issues: [toIssue(rawIssue({ body, updated_at: updated, author_association: "MEMBER" }), REMOTE)], comments, pullRequests: [], milestones: [] });
    fold("", "2026-11-26T00:00:00Z", []);
    takeOutsideChanges(store);

    const comments = [comment(1, "@zax, a member asks", "MEMBER"), comment(2, "@zax, a stranger asks", "NONE"), comment(3, "no one is called", "MEMBER")];
    fold("now cc @zax", "2026-11-28T00:00:00Z", comments);
    const lines = takeOutsideChanges(store).split("\n").filter((line) => line.startsWith("- "));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toContain(`: body changed, mentions the project's account, opened by "octocat" (MEMBER)`);
    expect(lines[1]).toContain(`: comment added: "@zax, a member asks", mentions the project's account, by "ann" (MEMBER) on the remote, through tmb's syncer, "${URL}/issues/1#issuecomment-1" at`);
    expect(lines[2]).toContain(`: comment added, mentions the project's account, by "ann" (NONE) on the remote, through tmb's syncer, "${URL}/issues/1#issuecomment-2" at`);
    expect(lines[3]).toContain(`: comment added: "no one is called", by "ann" (MEMBER)`);

    // The same text read again, and an edit that drops the mention, tell no mention.
    fold("now cc @zax", "2026-11-28T00:00:00Z", comments);
    expect(takeOutsideChanges(store)).toBe("");
    fold("no mention left", "2026-11-29T00:00:00Z", comments);
    const later = takeOutsideChanges(store);
    expect(later).toContain(": body changed, opened by");
    expect(later).not.toContain("mentions the project's account");
  });

  test("the first read of the account's teams tells the planner nothing of what was held; the next mention of one, and a review asked of one, are told once with its name", async () => {
    const { store, dir } = record;
    record.set("account", "zax");
    record.set("sync", { preset: "participating" });
    const CORE = "@trustmybot/core";
    const comment = (id: number, body: string, day = 27) => ({ node_id: `C${id}`, html_url: `${URL}/issues/1#issuecomment-${id}`, body, user: { login: "ann" }, author_association: "MEMBER", created_at: "2026-11-27T00:00:00Z", updated_at: `2026-11-${day}T00:00:00Z` });
    const pull = (number: number, over: Record<string, unknown> = {}) => ({ ...rawIssue({ node_id: `P${number}`, number, html_url: `${URL}/pull/${number}`, assignees: [{ login: "zax" }], body: `cc ${CORE}` }), merged_at: null, requested_teams: [{ slug: "core" }], requested_reviewers: [], head: { sha: "abc1234", ref: `feat/${number}` }, base: { sha: "def5678", ref: "dev" }, ...over });
    let comments = [comment(1, `old words, ${CORE}`), comment(2, "words")];
    let pulls = [pull(2)];
    let slugs: string[] = [];
    const ask: Ask = async ({ path, graphql }) =>
      graphql?.query.includes("teams(") === true ? json({ data: { organization: { login0: { nodes: slugs.map((slug) => ({ slug })) } } } })
      : graphql !== undefined ? json({ data: { nodes: ((graphql.variables.ids ?? []) as string[]).map((id) => ({ id, state: "OPEN", timelineItems: { nodes: [] } })) } })
      : /\/issues\/comments/.test(path) ? json(comments)
      : path.includes("/issues?") ? json([rawIssue({ assignees: [{ login: "zax" }] })])
      : path.includes("/pulls?") ? json(pulls)
      : json([]);
    const poll = async () => expect(await syncProject(dir, { askFor: () => ask, force: true })).toMatchObject([{ ok: true }]);
    const news = () => takeOutsideChanges(store).split("\n").filter((line) => line.startsWith("- "));
    const teams = (kind: "comment" | "pull_request", id: string) => store.mirror.findMirrored(kind, id)!.mentioned_teams;
    // Read by a tmb that knew no team yet: held, with no team marked.
    await poll();
    news();
    expect([teams("pull_request", "P2"), teams("comment", "C1")]).toEqual([null, null]);
    store.mirror.putSyncRow({ ...store.mirror.syncRows().find((row) => row.list === "teams")!, resume: null });
    slugs = ["core"];
    // The first reads the teams, and the next reads whole with them.
    await poll();
    await poll();
    expect([teams("pull_request", "P2"), teams("comment", "C1")]).toEqual(['["core"]', '["core"]']);
    expect(news()).toEqual([]);

    comments = [comments[0]!, comment(2, `now ${CORE}`, 28)];
    pulls = [pull(2), pull(3, { body: "", updated_at: "2026-11-28T00:00:00Z" })];
    await poll();
    expect(news()).toEqual([
      expect.stringContaining(`- pull request #3 ${URL}/pull/3 (no feature branch is open for it): review requested from the account's team "core", opened by "octocat" (role unknown) on the remote, through tmb's syncer at`),
      expect.stringContaining(`: comment edited: "now ${CORE}", mentions the account's team "core", by "ann" (MEMBER) on the remote, through tmb's syncer, "${URL}/issues/1#issuecomment-2" at`),
    ]);
    await poll();
    expect(news()).toEqual([]);
  });

  test("a later reply on an issue that came in by the account's own comment is told to the planner", async () => {
    const { store, dir } = record;
    record.set("account", "carol");
    record.set("sync", { issues: { filter: ["commented"] }, pull_requests: { enabled: false } });
    const comment = (id: number, login: string, body: string, day: number) => ({ node_id: `C${id}`, html_url: `${URL}/issues/1#issuecomment-${id}`, body, user: { login }, author_association: "MEMBER", created_at: `2026-11-${day}T00:00:00Z`, updated_at: `2026-11-${day}T00:00:00Z` });
    const comments = [comment(1, "carol", "I can take this", 27)];
    const ask: Ask = async ({ path }) =>
      path === "graphql" ? json({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] } }] } })
      : path.includes("/comments") ? json(comments)
      : path.includes("/issues?") ? json([rawIssue()])
      : path.endsWith("/issues/1") ? json(rawIssue())
      : json([]);
    expect(await syncProject(dir, { askFor: () => ask, force: true })).toMatchObject([{ ok: true }]);
    expect(store.listIssues()).toHaveLength(1);
    takeOutsideChanges(store);

    comments.push(comment(2, "octocat", "yes, please do", 28));
    expect(await syncProject(dir, { askFor: () => ask, force: true })).toMatchObject([{ ok: true }]);
    expect(takeOutsideChanges(store)).toContain('comment added: "yes, please do", by "octocat" (MEMBER)');
    expect(takeOutsideChanges(store)).toBe("");
  });

  test("what a backfill fills tells the planner nothing: size, reviews, thread marks, a pin, and checks that finished since", async () => {
    const { store, dir } = record;
    record.set("sync", { issues: { state: "all" } });
    record.set("account", "octocat");
    const node = JSON.parse(readFileSync(join(import.meta.dir, "../../unit/syncer/fixtures/details-fields.json"), "utf8")) as { issue: Record<string, any>; pull_request: Record<string, any> };
    const commentId: string = node.pull_request.reviewThreads.nodes[0].comments.nodes[0].id;
    const feature = store.createFeature(PLANNER, { name: "feat/ci", baseBranch: "dev", baseCommit: "abc1234" });
    store.updateFeature(PLANNER, feature, { prUrl: `${URL}/pull/2`, state: "pr_open" });
    const pull = { ...rawIssue(), html_url: `${URL}/pull/2`, node_id: node.pull_request.id, number: 2, state: "closed", merged_at: "2026-11-27T00:00:00Z", head: { sha: "abc1234", ref: "feat/ci" }, base: { sha: "def5678", ref: "dev" } };
    const comment = { ...rawIssue(), node_id: commentId, html_url: `${URL}/pull/2#discussion_r1`, body: "words" };
    new Folder(store, ".").fold({ issues: [toIssue(rawIssue({ node_id: node.issue.id }), REMOTE)], pullRequests: [toPullRequest(pull, REMOTE)], comments: [toComment(comment, REMOTE, true)], milestones: [] });
    takeOutsideChanges(store);
    const outcome = await runBackfill(dir, dir, "github-fields", { askFor: () => async () => json({ data: { nodes: [node.issue, node.pull_request] } }) });
    expect(outcome).toMatchObject({ read: 2, left: 0, owed: 0 });
    expect(store.mirror.findMirrored("pull_request", node.pull_request.id)).toMatchObject({ commit_count: 3, checks: null });
    expect(store.mirror.findMirrored("comment", commentId)).toMatchObject({ thread_resolved: 1 });
    expect(takeOutsideChanges(store)).toBe("");
  });

  test("what the list-fields backfill fills tells the planner nothing, also a description that mentions the project's account and its team", async () => {
    const { store, dir } = record;
    record.set("account", "octocat");
    record.set("sync", { issues: { state: "all" }, pull_requests: { filter: ["authored", "team-mentioned"] } });
    keepTeams(store, REMOTE, new Map([["octocat", ["core"]]]), new Date());
    // Held as a record from before version 52 holds them once upgraded: the pull request with when it was opened, and the title and
    // branches the version 52 step copied from its events, and neither with a lock or the other columns a list fills since.
    const syncer: Actor = { kind: "tmb", source: "syncer", remote: "ann" };
    store.mirror.createMirrored(syncer, "issue", { title: "t", body: "words", state: "closed", remote: REMOTE, remote_id: "I1", remote_url: `${URL}/issues/1`, remote_updated_at: "2026-11-27T00:00:00Z" });
    store.mirror.createMirrored(syncer, "pull_request", { repo_id: store.mirror.repoId(syncer, "."), url: `${URL}/pull/2`, state: "merged", draft: false, head_commit: "abc1234", author: "ann", remote: REMOTE, remote_id: "P2", remote_updated_at: "2026-11-27T00:00:00Z", number: 2, remote_created_at: "2026-11-26T00:00:00Z", title: "Mirror the lists", base_branch: "dev", head_branch: "feat/ci" });
    expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ title: "Mirror the lists", body: null, locked: null });
    takeOutsideChanges(store);
    const listed = { author: { login: "ann" }, authorAssociation: "MEMBER", createdAt: "2026-11-26T00:00:00Z", closedAt: "2026-11-27T00:00:00Z", locked: true, activeLockReason: "RESOLVED" };
    const issue = { id: "I1", state: "CLOSED", ...listed, reactionGroups: [{ content: "HEART", reactors: { totalCount: 1 } }], subIssuesSummary: { total: 2, completed: 2 } };
    const pull = { id: "P2", state: "MERGED", ...listed, title: "Mirror", body: "cc @octocat and @trustmybot/core", mergedAt: "2026-11-27T00:00:00Z", mergeCommit: { oid: "fedcba9" }, baseRefName: "dev", headRefName: "feat/ci", autoMergeRequest: { mergeMethod: "SQUASH" }, reviewRequests: { totalCount: 1, nodes: [{ requestedReviewer: { __typename: "User", login: "bob" } }] } };
    const outcome = await runBackfill(dir, dir, "list-fields", { authors: ["ann"], askFor: () => async () => json({ data: { nodes: [pull, issue] } }) });
    expect(outcome).toMatchObject({ read: 2, left: 0, owed: 0 });
    expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ title: "Mirror the lists", body: "cc @octocat and @trustmybot/core", mentioned: 1, mentioned_teams: '["core"]', head_branch: "feat/ci", locked: 1, requested_reviewers: '["bob"]' });
    expect(store.mirror.findMirrored("issue", "I1")).toMatchObject({ remote_author: "ann", author_association: "MEMBER", locked: 1 });
    expect(takeOutsideChanges(store)).toBe("");
  });

  test("naming the author of tmb's own pull requests tells the planner nothing, by a backfill or by a fold", async () => {
    const { store, dir } = record;
    record.set("account", "octocat");
    for (const number of [2, 3]) {
      const feature = store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "dev", baseCommit: "abc1234" });
      store.updateFeature(PLANNER, feature, { prUrl: `${URL}/pull/${number}`, state: "pr_open" });
      store.mirror.updateMirrored({ kind: "tmb", source: "syncer" }, "pull_request", store.mirror.pullRequestAt(`${URL}/pull/${number}`)!.id, { remote: REMOTE, remote_id: `P${number}`, remote_updated_at: "2026-11-26T00:00:00Z", title: "Mirror", locked: false });
    }
    takeOutsideChanges(store);
    const node = (number: number) => ({ id: `P${number}`, state: "OPEN", author: { login: "tmb-bot" }, authorAssociation: "NONE", title: "Mirror", body: "", createdAt: "2026-11-26T00:00:00Z", locked: false });
    expect(await runBackfill(dir, dir, "list-fields", { askFor: () => async (request) => json({ data: { nodes: (request.graphql!.variables.ids as string[]).map((id) => node(Number(id.slice(1)))) } }) })).toMatchObject({ read: 2, left: 0, owed: 0 });
    expect(store.mirror.findMirrored("pull_request", "P2")).toMatchObject({ author: "tmb-bot" });
    expect(takeOutsideChanges(store)).toBe("");
    // The account is renamed, so the fold writes its new login.
    const pull = { ...rawIssue(), html_url: `${URL}/pull/3`, node_id: "P3", number: 3, title: "Mirror", merged_at: null, user: { login: "tmb-robot" }, author_association: "NONE", locked: false, updated_at: "2026-11-27T00:00:00Z", head: { sha: "abc1234", ref: "feat/3" }, base: { sha: "def5678", ref: "dev" } };
    new Folder(store, ".").fold({ issues: [], pullRequests: [toPullRequest(pull, REMOTE)], comments: [], milestones: [] });
    expect(store.mirror.findMirrored("pull_request", "P3")).toMatchObject({ author: "tmb-robot" });
    expect(takeOutsideChanges(store)).toBe("");
  });
});
