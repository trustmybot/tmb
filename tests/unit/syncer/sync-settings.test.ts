// What each value of the `sync` setting brings in, on a made-up remote that answers as GitHub
// does. No network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { type Answer, type Request, startListener, syncProject } from "../../../src/syncer/index.ts";
import { keepRemoteLists, keptRemoteLists } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, failedChecksAnswer, graphqlStandIn, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { syncRowOf } from "../../lib/record.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";

setDefaultTimeout(30_000);
setUpEachTest();

let clock = 0;
beforeEach(() => {
  clock = Date.now() - 24 * 60 * 60_000;
  setSystemTime(new Date(clock));
});
afterEach(() => void setSystemTime());

const tick = (ms = 3 * 60_000): void => {
  clock += ms;
  setSystemTime(new Date(clock));
};

const at = (day: number): string => `2026-11-${String(day).padStart(2, "0")}T00:00:00Z`;
const URL_BASE = "https://github.com/trustmybot/tmb";
const users = (logins: string[]) => logins.map((login) => ({ login }));

type Extra = { author?: string; state?: "open" | "closed"; assignees?: string[]; reviewers?: string[]; milestone?: string | null; day?: number; head?: string; labels?: string[]; merged?: boolean };

const issue = (number: number, extra: Extra = {}) => ({
  node_id: `I_${number}`,
  number,
  title: `issue ${number}`,
  body: "",
  state: extra.state ?? "open",
  updated_at: at(extra.day ?? number),
  created_at: at(1),
  html_url: `${URL_BASE}/issues/${number}`,
  user: { login: extra.author ?? "octocat" },
  labels: (extra.labels ?? []).map((name) => ({ name })),
  assignees: users(extra.assignees ?? []),
  milestone: extra.milestone == null ? null : { node_id: extra.milestone },
});

const pull = (number: number, extra: Extra = {}) => ({
  ...issue(number, extra),
  node_id: `P_${number}`,
  html_url: `${URL_BASE}/pull/${number}`,
  merged_at: extra.merged === true ? at(extra.day ?? number) : null,
  requested_reviewers: users(extra.reviewers ?? []),
  head: { sha: "abc", ref: extra.head ?? `branch-${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { ref: "main", repo: { full_name: "trustmybot/tmb" } },
});

const comment = (number: number, on: string, day = 20) => ({
  node_id: `C_${number}`,
  body: `comment ${number}`,
  created_at: at(day),
  updated_at: at(day),
  html_url: `${URL_BASE}/${on}#issuecomment-${number}`,
  user: { login: "octocat" },
});

const milestone = (id: string, number: number) => ({ node_id: id, number, title: id, description: "", state: "open", updated_at: at(1), created_at: at(1), html_url: `${URL_BASE}/milestone/${number}`, creator: { login: "octocat" } });

type World = { issues: ReturnType<typeof issue>[]; pulls: ReturnType<typeof pull>[]; comments: ReturnType<typeof comment>[]; milestones: ReturnType<typeof milestone>[] };
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], milestones: [], ...over });

/** A remote holding `held`, and the requests made of it. */
function remote(held: World) {
  const graphql: Recording = (request: Request) => {
    const query = request.graphql!.query;
    if (query.includes("issueTypes")) return ok({ data: { repository: { labels: { nodes: [{ name: "from-remote", description: null }], pageInfo: { hasNextPage: false, endCursor: null } }, issueTypes: { nodes: [{ name: "Bug", description: null }] }, issueFields: { nodes: [] }, milestones: { totalCount: 1 } } } });
    return typeof request.graphql!.variables.id === "string" ? failedChecksAnswer([]) : graphqlStandIn()(request);
  };
  const one = (list: { number: number }[]): Recording => (request) => {
    const found = list.find((each) => request.path.endsWith(`/${each.number}`));
    return found === undefined ? { sent: true, status: 404, headers: {}, body: "{}" } : ok(found);
  };
  const byTime = <T extends { updated_at: string }>(list: T[], path: string): T[] => [...list].sort((a, b) => (path.includes("direction=asc") ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
  return recordedAsk([
    ["graphql", graphql],
    ["/issues/comments", () => ok(held.comments)],
    ["/pulls/comments", () => ok([])],
    ["/issues?", (request) => ok(byTime(held.issues.filter((each) => !request.path.includes("state=open") || each.state === "open"), request.path))],
    ["/pulls?", (request) => ok(byTime(held.pulls, request.path))],
    ["/milestones?", () => ok(held.milestones)],
    ["/issues/", (request) => (one(held.issues) as (r: Request) => Answer)(request)],
    ["/pulls/", (request) => (one(held.pulls) as (r: Request) => Answer)(request)],
  ]);
}

async function poll(held: World, lists?: ("comments" | "review_comments")[]) {
  tick();
  const { ask, asked } = remote(held);
  const [outcome] = await syncProject(dir, { askFor: () => ask, lists });
  expect(outcome).toMatchObject({ ok: true });
  return { outcome: outcome!, paths: asked.filter((request) => request.path !== "graphql").map((request) => request.path), asked };
}

/** Changes the sync setting a minute after the last poll, as the Human does. */
function sync(value: SyncSettings): void {
  tick(60_000);
  set("sync", value);
}

const issueNumbers = (): number[] => withStore((store) => store.listIssues().map((row) => Number(row.title.replace("issue ", ""))).sort((a, b) => a - b));
const pullNumbers = (): number[] => Array.from({ length: 30 }, (_, n) => n).filter((n) => withStore((store) => store.mirror.findMirrored("pull_request", `P_${n}`)) !== null);
const heldComment = (number: number) => withStore((store) => store.mirror.findMirrored("comment", `C_${number}`));
const heldIssue = (number: number) => withStore((store) => store.mirror.findMirrored("issue", `I_${number}`));
const rowOf = (list: string) => withStore((store) => syncRowOf(store, REMOTE, list));
const listName = (path: string): string => path.split("?")[0]!.split("/").slice(3).join("/");
const FULL = 8 * 24 * 60 * 60_000;

const both = world({ issues: [issue(1, { milestone: "M_1" })], pulls: [pull(2)], comments: [comment(1, "issues/1"), comment(2, "pull/2")], milestones: [milestone("M_1", 1)] });

describe("sync.issues.direction = bidirectional, with fields pushed", () => {
  test("brings in what pull brings in, by the same reads, and the remote's labels and assignees still replace the record's", async () => {
    const held = world({ issues: [issue(1, { labels: ["bug"], assignees: ["octocat"] })], pulls: [pull(2)] });
    const underPull = (await poll(held)).paths.map(listName);
    sync({ issues: { direction: "bidirectional", push: ["fields"] } });
    const changed = world({ issues: [issue(1, { labels: ["area/sync"], assignees: [], day: 9 })], pulls: [pull(2)] });
    const underBidirectional = await poll(changed);
    expect(underBidirectional.paths.map(listName)).toEqual(underPull);
    expect(issueNumbers()).toEqual([1]);
    expect(heldIssue(1)).toMatchObject({ labels: '["area/sync"]', assignees: "[]" });
  });
});

describe("each kind turned off alone", () => {
  const cases = [
    ["issues", ["issues/comments", "pulls/comments", "pulls", "milestones"]],
    ["pull_requests", ["issues", "issues/comments", "milestones"]],
    ["milestones", ["issues", "issues/comments", "pulls/comments", "pulls"]],
  ] as const;
  for (const [kind, expected] of cases) {
    test(`${kind}: its list is not asked for and its rows stay, after a poll and a full pass`, async () => {
      await poll(both);
      const rows = () => withStore((store) => ({ issue: store.mirror.findMirrored("issue", "I_1"), pull: store.mirror.findMirrored("pull_request", "P_2"), milestone: store.mirror.findMirrored("milestone", "M_1") }));
      const before = rows();
      sync({ [kind]: { enabled: false } } as SyncSettings);
      const empty = world({ issues: kind === "issues" ? [] : both.issues, pulls: kind === "pull_requests" ? [] : both.pulls, milestones: kind === "milestones" ? [] : both.milestones });
      expect((await poll(empty)).paths.map(listName).filter((name) => !/\/\d+$/.test(name))).toEqual([...expected]);
      tick(FULL);
      const full = await poll(empty);
      expect(full.outcome).toMatchObject({ fullPass: true });
      expect(full.paths.map(listName)).toEqual([...expected]);
      expect(rows()).toEqual(before);
      // With a list unread, the next poll is no full pass again.
      expect((await poll(empty)).outcome).toMatchObject({ fullPass: false });
    });
  }

  test("a comment of a kind that is off is skipped, held issue or not, and holds no place", async () => {
    await poll(world({ issues: [issue(1)] }));
    sync({ issues: { enabled: false } });
    const { outcome } = await poll(world({ comments: [comment(7, "issues/1"), comment(8, "issues/99")] }), ["comments", "review_comments"]);
    expect(outcome).toMatchObject({ count: { created: 0, skipped: 0 } });
    expect(heldComment(7)).toBeNull();
    expect(rowOf("comments")!.since).toBe(at(20));
  });

  test("with pull requests off, no listener starts", () => {
    sync({ pull_requests: { enabled: false } });
    expect(startListener(dir, { leaseMs: 1000, spawn: () => 1 })).toMatchObject({ started: false, why: "off" });
  });

  test("milestones off leaves a held item's milestone when the remote's is unknown; labels still come in", async () => {
    await poll(both);
    const id = heldIssue(1)!.milestone_id;
    expect(id).not.toBeNull();
    await poll(world({ ...both, pulls: [pull(2, { milestone: "M_1", day: 3 })] }));
    sync({ milestones: { enabled: false } });
    const moved = world({ issues: [issue(1, { milestone: "M_9", day: 21, labels: ["new"] })], pulls: [pull(2, { milestone: "M_9", day: 22, labels: ["new"], assignees: ["ann"] })] });
    await poll(moved);
    expect(heldIssue(1)).toMatchObject({ milestone_id: id, labels: '["new"]' });
    expect(withStore((store) => store.mirror.findMirrored("pull_request", "P_2"))).toMatchObject({ milestone_id: id, labels: '["new"]', assignees: '["ann"]' });
    tick(FULL);
    await poll(moved);
    expect(withStore((store) => store.mirror.findMirrored("milestone", "M_1"))!.remote_gone_at).toBeNull();
  });

  test("labels off: the label list is not read and the labels last kept stay; types are still read", async () => {
    set("labels", "remote");
    withStore((store) => keepRemoteLists(store, REMOTE, { labels: [{ name: "kept", description: null }], types: [], fields: [], openMilestone: false }, new Date(clock - FULL)));
    sync({ labels: { enabled: false } });
    const { asked } = await poll(world());
    const queries = asked.flatMap((request) => (request.graphql?.query.includes("issueTypes") ? [request.graphql.query] : []));
    expect(queries).toHaveLength(1);
    expect(queries[0]).not.toContain("labels");
    const kept = withStore((store) => keptRemoteLists(store, REMOTE))!.lists;
    expect(kept.labels).toEqual([{ name: "kept", description: null }]);
    expect(kept.types).toEqual([{ name: "Bug", description: null }]);
    expect(kept.openMilestone).toBe(true);
  });
});

describe("state and filter", () => {
  const items = world({
    issues: [issue(1, { assignees: ["Zax"] }), issue(3), issue(4, { state: "closed", assignees: ["zax"] })],
    pulls: [pull(5, { assignees: ["ZAX"] }), pull(6, { reviewers: ["Zax"] }), pull(7)],
    comments: [comment(3, "issues/3"), comment(7, "pull/7")],
  });
  beforeEach(() => set("account", "zax"));

  test("state closed takes closed and merged ones only", async () => {
    sync({ issues: { state: "closed" }, pull_requests: { state: "closed" } });
    await poll(world({ issues: [issue(1), issue(2, { state: "closed" })], pulls: [pull(5), pull(6, { state: "closed" }), pull(7, { state: "closed", merged: true })] }));
    expect(issueNumbers()).toEqual([2]);
    expect(pullNumbers()).toEqual([6, 7]);
  });

  test("a held item keeps following whatever its state, and state open takes no new merged pull request", async () => {
    await poll(world({ pulls: [pull(5)] }));
    sync({ pull_requests: { state: "open" } });
    await poll(world({ pulls: [pull(5, { state: "closed", day: 25 }), pull(6, { state: "closed", day: 26 })] }));
    expect(pullNumbers()).toEqual([5]);
    expect(withStore((store) => store.mirror.findMirrored("pull_request", "P_5"))!.state).toBe("closed");
  });

  test("any filter value is enough, account compared ignoring case", async () => {
    sync({ issues: { filter: ["assigned"] }, pull_requests: { filter: ["assigned", "review-requested"] } });
    await poll(items);
    expect(issueNumbers()).toEqual([1]);
    expect(pullNumbers()).toEqual([5, 6]);
  });

  test("authored takes what one of the account's logins opened, and narrowing to it deletes nothing held", async () => {
    await poll(world({ pulls: [pull(5, { author: "bob" })] }));
    set("account", ["zax", "Ann"]);
    sync({ issues: { filter: ["authored"] }, pull_requests: { filter: ["authored"] } });
    const theirs = world({ issues: [issue(1, { author: "ann" }), issue(2, { author: "bob" })], pulls: [pull(5, { author: "bob" }), pull(6, { author: "ZAX", day: 21 }), pull(7, { author: "ann", day: 22 }), pull(8, { author: "bob", day: 23, assignees: ["zax"] })] });
    await poll(theirs);
    expect(issueNumbers()).toEqual([1]);
    expect(pullNumbers()).toEqual([5, 6, 7]);
  });

  test("assigned and review-requested match any login of a list", async () => {
    set("account", ["ann", "zax"]);
    sync({ issues: { filter: ["assigned"] }, pull_requests: { filter: ["review-requested"] } });
    await poll(world({ issues: [issue(1, { assignees: ["Zax"] }), issue(2, { assignees: ["Ann"] }), issue(3, { assignees: ["bob"] })], pulls: [pull(5, { reviewers: ["ANN"] }), pull(6, { reviewers: ["bob"] })] }));
    expect(issueNumbers()).toEqual([1, 2]);
    expect(pullNumbers()).toEqual([5]);
  });

  test("a pull request of tmb's own feature branch follows though no filter or state matches", async () => {
    withStore((store) => store.createFeature({ kind: "human" }, { name: "branch-7", baseBranch: "main", baseCommit: "abc" }));
    set("base_branch", "main");
    sync({ pull_requests: { state: "closed", filter: ["assigned"] } });
    await poll(world({ pulls: [pull(7), pull(8)] }));
    expect(pullNumbers()).toEqual([7]);
  });

  const widenings = [
    ["a filter emptied", { issues: { filter: ["assigned"] } }, {}, [1], [1, 3]],
    ["a state that takes more", { issues: { state: "open" } }, { issues: { state: "all" } }, [1, 3], [1, 3, 4]],
    ["a kind enabled", { issues: { enabled: false } }, {}, [], [1, 3]],
    ["a preset that takes more", { preset: "participating" }, { preset: "all-activity" }, [1], [1, 3]],
  ] as const;
  for (const [name, narrow, wide, first, then] of widenings) {
    test(`${name} brings in what was skipped, with its comments, by one full pass`, async () => {
      sync(narrow as unknown as SyncSettings);
      await poll(items);
      expect(issueNumbers()).toEqual([...first]);
      sync(wide as SyncSettings);
      expect((await poll(items)).outcome).toMatchObject({ fullPass: true });
      expect(issueNumbers()).toEqual([...then]);
      expect(heldComment(3)).not.toBeNull();
      expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
      // Narrowing forces no pass and deletes nothing.
      sync(narrow as unknown as SyncSettings);
      expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
      expect(issueNumbers()).toEqual([...then]);
    });
  }

  test("mentions from anyone after members bring in a stranger's, by one full pass", async () => {
    const mentioning = { ...issue(3), body: "@zax", author_association: "NONE" };
    const commented = { ...comment(4, "issues/4"), body: "@zax", author_association: "NONE" };
    const there = world({ issues: [issue(1, { assignees: ["zax"] }), mentioning, issue(4)], comments: [commented] });
    sync({ preset: "participating", mentions_from: "members" });
    await poll(there);
    expect(issueNumbers()).toEqual([1]);
    sync({ preset: "participating", mentions_from: "anyone" });
    expect((await poll(there)).outcome).toMatchObject({ fullPass: true });
    expect(issueNumbers()).toEqual([1, 3, 4]);
    sync({ preset: "participating", mentions_from: "members" });
    expect((await poll(there)).outcome).toMatchObject({ fullPass: false });
    expect(issueNumbers()).toEqual([1, 3, 4]);
  });

  test("an item asked for on a stranger's comment is not taken once mentions count from members; one on a member's is", async () => {
    const there = world({ issues: [issue(3), issue(4)] });
    const poolOf = (entries: object[]) => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "mentions"), resume: JSON.stringify(entries) }));
    sync({ preset: "participating", mentions_from: "members" });
    poolOf([{ kind: "issue", number: 3 }, { kind: "issue", number: 4, member: true }]);
    await poll(there);
    expect(issueNumbers()).toEqual([4]);
    expect(rowOf("mentions")!.resume).toBeNull();
  });

  test("under participating nothing is polled for twice: the values kept read back as those in force", async () => {
    sync({ preset: "participating", mentions_from: "members" });
    await poll(items);
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    expect(issueNumbers()).toEqual([1]);
    expect(pullNumbers()).toEqual([5, 6]);
  });

  test("values an older tmb kept, with no preset and no mentions_from, still read: the same settings take nothing more, and looser ones do", async () => {
    sync({ issues: { filter: ["assigned"] } });
    await poll(items);
    const row = rowOf("settings")!;
    const kept = JSON.parse(row.resume!) as { sync: Record<string, unknown> };
    delete kept.sync.mentions_from;
    delete kept.sync.preset;
    withStore((store) => store.mirror.putSyncRow({ ...row, resume: JSON.stringify(kept) }));
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    withStore((store) => store.mirror.putSyncRow({ ...row, resume: JSON.stringify(kept) }));
    sync({ preset: "all-activity" });
    expect((await poll(items)).outcome).toMatchObject({ fullPass: true });
    expect(issueNumbers()).toEqual([1, 3]);
  });

  test("with sync.enabled = false nothing is asked and what is held stays; turned on again, what was skipped comes in by one full pass, under the same choice", async () => {
    const choice: SyncSettings = { preset: "participating", mentions_from: "members" };
    sync(choice);
    await poll(world({ issues: [issue(1, { assignees: ["zax"] })] }));
    sync({ ...choice, enabled: false });
    tick();
    const { ask, asked } = remote(items);
    expect(await syncProject(dir, { askFor: () => ask })).toMatchObject([{ ok: false, cannot: "off" }]);
    expect(asked).toEqual([]);
    expect(issueNumbers()).toEqual([1]);
    expect(startListener(dir, { leaseMs: 1000, spawn: () => 1 })).toMatchObject({ started: false, why: "off" });
    sync(choice);
    // Issue 2 was last changed before the poll that found sync off, so only a whole read shows it.
    const there = world({ ...items, issues: [...items.issues, issue(2, { assignees: ["zax"] })] });
    expect((await poll(there)).outcome).toMatchObject({ fullPass: true });
    expect(issueNumbers()).toEqual([1, 2]);
    expect(pullNumbers()).toEqual([5, 6]);
    expect((await poll(there)).outcome).toMatchObject({ fullPass: false });
  });

  test("sync turned off and on again with no poll between misses nothing", async () => {
    await poll(world({ issues: [issue(1)] }));
    sync({ enabled: false });
    sync({ enabled: true });
    await poll(world({ issues: [issue(1), issue(9, { day: 21 })] }));
    expect(issueNumbers()).toEqual([1, 9]);
  });

  test("under ignore the syncer does not run, and what is held stays", async () => {
    await poll(world({ issues: [issue(1)] }));
    sync({ preset: "ignore", releases: { enabled: true } });
    tick();
    const { ask, asked } = remote(items);
    expect(await syncProject(dir, { askFor: () => ask })).toMatchObject([{ ok: false, cannot: "off" }]);
    expect(asked).toEqual([]);
    expect(issueNumbers()).toEqual([1]);
  });

  test("the account changed under a filter brings in the new account's items", async () => {
    sync({ issues: { filter: ["assigned"] } });
    const theirs = world({ issues: [issue(1, { assignees: ["zax"] }), issue(3, { assignees: ["ann"] })] });
    await poll(theirs);
    tick(60_000);
    set("account", "ann");
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: true });
    expect(issueNumbers()).toEqual([1, 3]);
  });

  test("a login added to the account brings in its items; the same logins in another form, or one taken out, read nothing again", async () => {
    sync({ issues: { filter: ["assigned"] } });
    const theirs = world({ issues: [issue(1, { assignees: ["zax"] }), issue(3, { assignees: ["ann"] })] });
    await poll(theirs);
    set("account", ["ZAX"]);
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: false });
    set("account", ["zax", "ann"]);
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: true });
    expect(issueNumbers()).toEqual([1, 3]);
    set("account", "ann");
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: false });
    expect(issueNumbers()).toEqual([1, 3]);
  });

  test("an account an older tmb kept as a text is no login added", async () => {
    sync({ issues: { filter: ["assigned"] } });
    const theirs = world({ issues: [issue(1, { assignees: ["zax"] })] });
    await poll(theirs);
    const keptAs = (account: unknown) =>
      withStore((store) => {
        const [row] = store.mirror.syncRows(REMOTE).filter((each) => JSON.parse(each.resume ?? "null")?.account !== undefined);
        store.mirror.putSyncRow({ ...row!, resume: JSON.stringify({ ...JSON.parse(row!.resume!), account }) });
      });
    keptAs("zax");
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: false });
    // The row is the one the poll compares with: another login there is one added now.
    keptAs("ann");
    expect((await poll(theirs)).outcome).toMatchObject({ fullPass: true });
  });

  test("a comment on a skipped item, which the issues list was read past, holds no place", async () => {
    sync({ issues: { filter: ["assigned"] } });
    await poll(world({ issues: [issue(3, { day: 22 })] }));
    withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "comments"), since: at(19) }));
    const { outcome } = await poll(world({ comments: [comment(3, "issues/3", 20)] }), ["comments", "review_comments"]);
    expect(outcome).toMatchObject({ count: { skipped: 0 } });
    expect(rowOf("comments")!.since).toBe(at(20));
  });
});

describe("a list whose full pass an upgrade of the record forgot", () => {
  const forget = (list: string): void => withStore((store) => store.mirror.putSyncRow({ ...rowOf(list)!, fullPassAt: null }));
  // Issue 1 is older than the list's kept time, so only a read from the start shows it again.
  const items = world({ issues: [issue(1), issue(3)], pulls: [pull(2)], milestones: [milestone("M_1", 1)] });
  const withStatus = Object.assign(issue(1), { status: { id: 1, name: "In progress", category: "started" } });
  const filled = world({ ...items, issues: [withStatus, issue(3)] });
  const category = () => heldIssue(1)!.status_category;

  test("is read whole at the next poll though the others' is recent, once, and an unchanged issue gets its new field", async () => {
    await poll(items);
    expect((await poll(filled)).outcome).toMatchObject({ fullPass: false });
    expect(category()).toBeNull();
    forget("issues");
    expect((await poll(filled)).outcome).toMatchObject({ fullPass: true });
    expect(category()).toBe("started");
    expect((await poll(filled)).outcome).toMatchObject({ fullPass: false });
  });

  for (const list of ["pull_requests", "milestones"]) {
    test(`${list}: makes one full pass due too`, async () => {
      await poll(items);
      forget(list);
      expect((await poll(items)).outcome).toMatchObject({ fullPass: true });
      expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    });
  }

  test("a comment list, which no full pass reads from the start, makes none due", async () => {
    await poll(items);
    forget("comments");
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
  });

  for (const kind of ["issues", "pull_requests", "milestones"] as const) {
    test(`${kind} turned off: its list makes none due`, async () => {
      await poll(items);
      sync({ [kind]: { enabled: false } } as SyncSettings);
      forget(kind);
      expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
      expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    });
  }

  test("a read the remote refuses is tried again once the floor or the wait it asked for is over, not before", async () => {
    await poll(items);
    forget("issues");
    const refuse = async (answer: Answer) => {
      const { ask } = remote(filled);
      return (await syncProject(dir, { askFor: () => async (request) => (request.path.includes("/issues?") ? answer : ask(request)) }))[0];
    };
    tick();
    expect(await refuse({ sent: true, status: 500, headers: {}, body: "{}" })).toMatchObject({ ok: false, cannot: "failed" });
    tick(60_000);
    expect(await refuse({ sent: true, status: 500, headers: {}, body: "{}" })).toMatchObject({ ok: false, cannot: "held" });
    tick();
    expect(await refuse({ sent: true, status: 429, headers: { "retry-after": "600" }, body: "{}" })).toMatchObject({ ok: false, cannot: "rate_limited" });
    tick();
    expect(await refuse({ sent: true, status: 500, headers: {}, body: "{}" })).toMatchObject({ ok: false, cannot: "held" });
    tick(10 * 60_000);
    expect((await poll(filled)).outcome).toMatchObject({ fullPass: true });
    expect(category()).toBe("started");
    expect((await poll(filled)).outcome).toMatchObject({ fullPass: false });
  });

  test("milestones first read after the other lists, or turned on again, are not taken for forgotten", async () => {
    sync({ milestones: { enabled: false } });
    await poll(items);
    const lastFullPass = rowOf("issues")!.fullPassAt;
    // With no settings kept, nothing tells that the kind was turned on: its list is just read for the first time.
    withStore((store) => store.mirror.putSyncRow({ ...rowOf("settings")!, resume: null }));
    sync({});
    for (let each = 0; each < 2; each += 1) expect((await poll(items)).outcome).toMatchObject({ fullPass: false });

    sync({ milestones: { enabled: false } });
    await poll(items);
    forget("milestones");
    sync({});
    for (let each = 0; each < 2; each += 1) expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    // Reading them moved no weekly full pass.
    expect(rowOf("milestones")!.fullPassAt).toBe(lastFullPass);
  });
});
