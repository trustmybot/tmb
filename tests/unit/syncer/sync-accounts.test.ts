// The accounts of a repo in the record: each login the syncer's reads name, its role in the repo, and whether it is the
// project's own, kept without a request of its own.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Answer, type Changes, Folder, type Request, runBackfill, syncProject } from "../../../src/syncer/index.ts";
import type { RemoteDetails } from "../../../src/syncer/types.ts";
import { SCHEMA_VERSION } from "../../../src/engine/record/schema.ts";
import { runStepTo } from "../../lib/older-record.ts";
import { downgradeAccountsToV57 } from "../engine/record/store-fixtures.ts";
import { changes, dir, emptySyncRow, eventCount, everyList, graphqlStandIn, openedStore, pullRequestNode, queryRecord, recordedAsk, recordFile, REMOTE, set, settings, setUpEachTest, withStore } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

type Raw = Record<string, unknown>;

const ISSUE: Raw = {
  node_id: "I_1", number: 1, title: "Broken", body: "", state: "open", html_url: `https://${REMOTE}/issues/1`, user: { login: "Ann" }, author_association: "CONTRIBUTOR",
  labels: [], assignees: [], milestone: null, created_at: "2026-12-01T08:00:00Z", updated_at: "2026-12-02T08:00:00Z",
};
const COMMENT: Raw = {
  node_id: "IC_1", body: "Seen", html_url: `https://${REMOTE}/issues/1#issuecomment-1`, issue_url: "https://api.github.com/repos/trustmybot/tmb/issues/1", user: { login: "bo" }, author_association: "MEMBER",
  created_at: "2026-12-02T08:00:00Z", updated_at: "2026-12-02T08:00:00Z",
};

const list = (...items: Raw[]) => (): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(items) });

/** One forced poll of one issue and one comment; returns the requests it made. */
async function poll(issue: Raw = ISSUE, comment: Raw = COMMENT): Promise<Request[]> {
  const { ask, asked } = recordedAsk([["/issues/comments", list(comment)], ["/pulls/comments", list()], ["/issues?", list(issue)], ["/pulls?", list()], ["/milestones", list()], ...everyList()]);
  const [outcome] = await syncProject(dir, { askFor: () => ask, force: true });
  expect(outcome).toMatchObject({ ok: true });
  return asked;
}

const accounts = () => queryRecord("SELECT login, login_key, role, own, first_seen_at, last_seen_at FROM accounts ORDER BY login_key");
const accountEvents = () => queryRecord("SELECT * FROM events WHERE record_kind = 'account'").length;
const fold = (over: Partial<Changes>, details: [string, RemoteDetails][] = []) =>
  withStore((store) => new Folder(store, ".", false, settings()).fold({ issues: [], comments: [], milestones: [], pullRequests: [], ...over }, new Map(details)));

describe("a sync of an issue by one login with a comment by another", () => {
  test("leaves a row for each, asks for no user, and a rebuild from the events gives the same rows", async () => {
    set("account", "ann");
    const asked = await poll();
    // One request a list and the batched ask for the issue's details, as a poll that keeps no account sends.
    expect(asked.map((request) => (request.graphql === undefined ? /repos\/[^/]+\/[^/]+\/([^?]+)/.exec(request.path)![1] : "graphql")).sort()).toEqual(["graphql", "issues", "issues/comments", "milestones", "pulls", "pulls/comments"]);
    expect(accounts()).toEqual([
      { login: "Ann", login_key: "ann", role: "CONTRIBUTOR", own: 1, first_seen_at: "2026-12-01T08:00:00Z", last_seen_at: "2026-12-01T08:00:00Z" },
      { login: "bo", login_key: "bo", role: "MEMBER", own: 0, first_seen_at: "2026-12-02T08:00:00Z", last_seen_at: "2026-12-02T08:00:00Z" },
    ]);
    const kept = queryRecord("SELECT * FROM accounts ORDER BY id");
    openedStore().rebuildProjections();
    expect(queryRecord("SELECT * FROM accounts ORDER BY id")).toEqual(kept);
  });

  test("a repeat read with nothing new writes nothing, and a new role is one event", async () => {
    await poll();
    const before = eventCount();
    await poll();
    expect(eventCount()).toBe(before);
    const written = accountEvents();
    await poll(ISSUE, { ...COMMENT, author_association: "OWNER" });
    expect(accountEvents()).toBe(written + 1);
    expect(accounts()).toMatchObject([{ login: "Ann", role: "CONTRIBUTOR" }, { login: "bo", role: "OWNER" }]);
    // A read that names no role keeps it.
    await poll(ISSUE, { ...COMMENT, body: "Edited", author_association: undefined });
    expect(accounts()).toMatchObject([{ login: "Ann" }, { login: "bo", role: "OWNER" }]);
  });
});

test("an assignee, a requested reviewer, a review's author and who merged are accounts, found whatever the case of their letters", () => {
  const [pullRequest] = changes().pullRequests;
  const open = { ...pullRequest!, author: "ann", assignees: ["Bo"], requestedReviewers: ["cy", "BO"] };
  fold({ pullRequests: [open] });
  expect(accounts()).toMatchObject([{ login: "ann", role: "COLLABORATOR" }, { login_key: "bo", role: null }, { login: "cy", role: null }]);
  const details = {
    closedBy: "dee",
    reviews: { cut: false, items: [{ remoteId: "R1", state: "approved", body: "", author: "cy", authorAssociation: "MEMBER", commit: null, submittedAt: "2026-12-03T00:00:00Z", url: null }] },
  } as unknown as RemoteDetails;
  fold({ pullRequests: [{ ...open, state: "merged", closedAt: "2026-12-04T00:00:00Z", mergedAt: "2026-12-04T00:00:00Z", remoteUpdatedAt: "2026-12-04T00:00:00Z" }] }, [["P2", details]]);
  expect(accounts()).toMatchObject([
    { login: "ann" },
    { login_key: "bo" },
    { login: "cy", role: "MEMBER", first_seen_at: "2026-11-26T00:00:00Z", last_seen_at: "2026-12-03T00:00:00Z" },
    { login: "dee", role: null, first_seen_at: "2026-12-04T00:00:00Z" },
  ]);
});

test("items that disagree on a login's role settle on the newest one's, and reading them again writes nothing", () => {
  const [issue] = changes().issues;
  const older = { ...issue!, remoteId: "I2", number: 2, url: `https://${REMOTE}/issues/2`, author: "ann", authorAssociation: "NONE", assignees: [], milestoneRemoteId: null };
  const newer = { ...older, remoteId: "I3", number: 3, url: `https://${REMOTE}/issues/3`, authorAssociation: "CONTRIBUTOR", remoteUpdatedAt: "2026-12-05T00:00:00Z" };
  fold({ issues: [newer, older] });
  expect(accounts()).toMatchObject([{ login: "ann", role: "CONTRIBUTOR" }]);
  const before = eventCount();
  fold({ issues: [older] });
  fold({ issues: [newer, older] });
  expect(eventCount()).toBe(before);
});

describe("whether an account is the project's own", () => {
  test("every login of the list is, whatever its letter case, and a changed setting is applied at the start of the next sync, one event a changed row", async () => {
    set("account", ["ANN", "Cy"]);
    await poll({ ...ISSUE, assignees: [{ login: "cY" }] });
    expect(accounts().map((row) => [row.login_key, row.own])).toEqual([["ann", 1], ["bo", 0], ["cy", 1]]);
    set("account", ["ann", "BO"]);
    expect(accounts().map((row) => row.own)).toEqual([1, 0, 1]);
    const written = accountEvents();
    // The remote cannot be read, and the setting is applied all the same.
    await syncProject(dir, { askFor: () => async () => ({ sent: false, why: "no network" }) as unknown as Answer, force: true });
    expect(accounts().map((row) => [row.login_key, row.own])).toEqual([["ann", 1], ["bo", 1], ["cy", 0]]);
    expect(accountEvents()).toBe(written + 2);
  });

  test("the sync filter, which reads the table, takes the items it took by the setting alone", () => {
    const [issue] = changes().issues;
    const opened = (author: string | null, assignees: string[]) => ({ ...issue!, remoteId: "I9", author, assignees });
    const cases = [opened("ANN", []), opened("bo", ["Cy"]), opened("bo", []), opened(null, [])];
    /** Whose items each filter takes, read from the setting alone. */
    const expected = (own: string[]) => cases.map(({ author, assignees }) => [author, ...assignees].some((login) => login !== null && own.includes(login.toLowerCase())));
    for (const account of [["ann", "cy"], ["BO"], "Ann"]) {
      set("account", account);
      set("sync", { issues: { filter: ["authored", "assigned"] } });
      const own = [account].flat().map((login) => login.toLowerCase());
      const folder = withStore((store) => new Folder(store, ".", false, settings()));
      expect(cases.map((item) => folder.takes("issue", item))).toEqual(expected(own));
      // Now with a row for each login, made under this setting and kept for the next one.
      fold({ issues: [{ ...issue!, author: "ann", assignees: ["bo", "cy"] }] });
      expect(accounts().map((row) => row.own)).toEqual(["ann", "bo", "cy"].map((login) => Number(own.includes(login))));
      expect(cases.map((item) => folder.takes("issue", item))).toEqual(expected(own));
    }
  });
});

test("a record upgraded holds the accounts its rows name, equal to the fresh one that synced the same items once the setting is applied", async () => {
  set("account", "ann");
  const [pullRequest] = changes().pullRequests;
  await poll({ ...ISSUE, assignees: [{ login: "cy" }] });
  const open = { ...pullRequest!, author: "Ann", authorAssociation: "MEMBER", requestedReviewers: ["dee"], remoteUpdatedAt: "2026-12-05T00:00:00Z" };
  fold({ milestones: changes().milestones, pullRequests: [open] });
  const review = { remoteId: "R1", state: "approved", body: "", author: "dee", authorAssociation: "COLLABORATOR", commit: null, submittedAt: "2026-12-03T00:00:00Z", url: null };
  const details = { closedBy: "eve", reviews: { cut: false, items: [review] } } as unknown as RemoteDetails;
  fold({ pullRequests: [{ ...open, state: "merged", closedAt: "2026-12-04T00:00:00Z", mergedAt: "2026-12-04T00:00:00Z" }] }, [["P2", details]]);
  // Fay relabels the merged pull request, and Gil's older retitle is named only by a later event.
  const relabeled = { timeline: [{ kind: "labeled", account: "fay", at: "2026-12-06T00:00:00Z" }] } as unknown as RemoteDetails;
  const after = { ...open, state: "merged" as const, closedAt: "2026-12-04T00:00:00Z", mergedAt: "2026-12-04T00:00:00Z", labels: ["bug"], remoteUpdatedAt: "2026-12-06T00:00:00Z" };
  fold({ pullRequests: [after] }, [["P2", relabeled]]);
  fold({ pullRequests: [{ ...after, title: "Retitled", remoteUpdatedAt: "2026-12-07T00:00:00Z" }] });
  expect(accounts().map((row) => row.login)).not.toContain("gil");
  // The first poll listed what the backfill owes, before that retitle: listed again here.
  withStore((store) => store.mirror.putSyncRow(emptySyncRow(REMOTE, "backfill_change_accounts")));
  const { ask } = recordedAsk([["graphql", graphqlStandIn({ P2: { ...pullRequestNode(), timeline: { nodes: [{ __typename: "RenamedTitleEvent", createdAt: "2026-12-07T00:00:00Z", actor: { login: "gil" } }] } } })]]);
  expect(await runBackfill(dir, dir, "change-accounts", { askFor: () => ask, authors: ["ann", "octocat"] })).toMatchObject({ stopped: null });
  const fresh = accounts();
  expect(fresh.map((row) => [row.login, row.role, row.own])).toEqual([["Ann", "MEMBER", 1], ["bo", "MEMBER", 0], ["cy", null, 0], ["dee", "COLLABORATOR", 0], ["eve", null, 0], ["fay", null, 0], ["gil", null, 0], ["octocat", null, 0]]);

  const db = new Database(recordFile());
  try {
    downgradeAccountsToV57(db);
    runStepTo(db, 58);
    runStepTo(db, 59);
    runStepTo(db, 60);
    runStepTo(db, 61);
    runStepTo(db, 62);
    runStepTo(db, 63);
    for (let version = 64; version <= SCHEMA_VERSION; version += 1) runStepTo(db, version);
  } finally {
    db.close();
  }
  // The step cannot read the setting, so no account is own until the next sync.
  expect(accounts()).toEqual(fresh.map((row) => ({ ...row, own: 0 })));
  const seeded = queryRecord("SELECT * FROM accounts ORDER BY id");
  openedStore().rebuildProjections();
  expect(queryRecord("SELECT * FROM accounts ORDER BY id")).toEqual(seeded);
  await poll({ ...ISSUE, assignees: [{ login: "cy" }] });
  expect(accounts()).toEqual(fresh);
});
