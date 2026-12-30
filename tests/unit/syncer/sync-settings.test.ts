// What each value of the `sync` setting brings in, on a made-up remote that answers as GitHub
// does. No network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { RepoPolicy, SyncSettings } from "../../../src/engine/workspace/index.ts";
import { type Answer, foldPullRequest, remoteIssueReader, type Request, startListener, syncProject } from "../../../src/syncer/index.ts";
import { keepRemoteLists, keptRemoteLists } from "../../../src/syncer/index.ts";
import { annotationsAnswer, asksAnnotations, dir, emptySyncRow, failedChecksAnswer, graphqlStandIn, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
import { runTool, syncOf, syncRowOf, unsetSetting } from "../../lib/record.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** A wait after which a full pass is due. */
const FULL = 8 * 24 * 60 * 60_000;
let clock = 0;
beforeEach(() => {
  // Further back than any test here moves it on: an id sorts after every one before it, so ids made ahead of
  // the real clock would date the rows of the test files that follow in this process ahead too.
  clock = Date.now() - FULL - 24 * 60 * 60_000;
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

type World = { issues: ReturnType<typeof issue>[]; pulls: ReturnType<typeof pull>[]; comments: ReturnType<typeof comment>[]; milestones: ReturnType<typeof milestone>[]; failed?: string[] };
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], milestones: [], ...over });

/** A pull request's one commit, on which one check failed. */
const failedCommit = (id: string) => {
  const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
  return { id: `COMMIT_${id}`, oid: "abc", status: null, checkSuites: page([{ id: `S_${id}`, checkRuns: page([{ id: `CR_${id}`, name: "test", conclusion: "FAILURE", completedAt: at(20), detailsUrl: null }]) }]) };
};

/** A remote holding `held`, and the requests made of it. */
function remote(held: World) {
  const graphql: Recording = (request: Request) => {
    const query = request.graphql!.query;
    if (query.includes("issueTypes")) return ok({ data: { repository: { labels: { nodes: [{ name: "from-remote", description: null }], pageInfo: { hasNextPage: false, endCursor: null } }, issueTypes: { nodes: [{ name: "Bug", description: null }] }, issueFields: { nodes: [] }, milestones: { totalCount: 1 } } } });
    if (asksAnnotations(request)) return annotationsAnswer();
    const { id } = request.graphql!.variables;
    return typeof id === "string" ? failedChecksAnswer(held.failed?.includes(id) === true ? [failedCommit(id)] : []) : graphqlStandIn()(request);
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

  describe("under ignore", () => {
    const mention = (number: number, on: string) => ({ ...comment(number, on), body: "@zax", author_association: "OWNER" });
    const there = world({
      issues: [issue(1, { assignees: ["zax"] }), { ...issue(2), body: "@zax" }, issue(3)],
      pulls: [pull(5, { author: "ZAX" }), pull(6, { reviewers: ["zax"], assignees: ["zax"] }), { ...pull(7), body: "@zax" }, pull(8)],
      comments: [mention(3, "issues/3"), comment(5, "pull/5"), mention(8, "pull/8")],
      failed: ["P_5", "P_6"],
    });

    test("the account's own pull request comes in with its comments, and its failed check reaches the planner; nobody else's item does, and a mention asks for none", async () => {
      sync({ preset: "ignore" });
      for (let each = 0; each < 2; each += 1) {
        const { paths, outcome } = await poll(there);
        expect(outcome).toMatchObject({ fullPass: each === 0 });
        expect(paths.filter((path) => /\/(issues|pulls)\/\d+$/.test(path))).toEqual([]);
        expect(issueNumbers()).toEqual([]);
        expect(pullNumbers()).toEqual([5]);
      }
      expect([3, 5, 8].filter((number) => heldComment(number) !== null)).toEqual([5]);
      const listed = await withStore((store) => runTool("failed_check_list", store, { kind: "agent", role: "planner", host: "h" }, {}, { projectDir: dir }));
      expect(listed).toMatchObject({ total: 1, failedChecks: [{ pullRequest: `${URL_BASE}/pull/5`, name: "test", ours: true }] });
    });

    test("a listener's event folds the account's pull request and leaves a stranger's out", async () => {
      sync({ preset: "ignore" });
      const { ask } = remote(there);
      const repo = { host: "github.com", owner: "trustmybot", name: "tmb" };
      for (const number of [5, 6, 7]) expect(await withStore((store) => foldPullRequest(store, ".", repo, ask, number))).toMatchObject({ ok: true });
      expect(pullNumbers()).toEqual([5]);
      expect(startListener(dir, { leaseMs: 1000, spawn: () => 1 })).toMatchObject({ started: true });
    });

    test("with no account, tmb's own pull request comes in though another login opened it, and nothing else", async () => {
      withStore((store) => unsetSetting(store, { kind: "human" }, "account"));
      set("base_branch", "main");
      withStore((store) => store.createFeature({ kind: "human" }, { name: "branch-8", baseBranch: "main", baseCommit: "abc" }));
      sync({ preset: "ignore" });
      await poll(there);
      expect(issueNumbers()).toEqual([]);
      expect(pullNumbers()).toEqual([8]);
    });

    test("what is held keeps following the remote, with its new comments", async () => {
      await poll(world({ issues: [issue(1)], pulls: [pull(8)] }));
      sync({ preset: "ignore" });
      await poll(world({ issues: [issue(1, { state: "closed", day: 25 }), issue(4, { day: 25 })], pulls: [pull(8, { state: "closed", day: 25 })], comments: [comment(9, "issues/1", 25)] }));
      expect(issueNumbers()).toEqual([1]);
      expect(heldIssue(1)!.state).toBe("closed");
      expect(withStore((store) => store.mirror.findMirrored("pull_request", "P_8"))!.state).toBe("closed");
      expect(heldComment(9)).not.toBeNull();
    });

    const wider = [
      ["all-activity", { preset: "all-activity" }, [1, 2, 3], [5, 6, 7, 8]],
      ["participating", { preset: "participating" }, [1, 2, 3], [5, 6, 7, 8]],
      ["custom", { preset: "custom", issues: { filter: ["assigned"] }, pull_requests: { filter: ["authored"] } }, [1], [5]],
    ] as [string, SyncSettings, number[], number[]][];
    for (const [name, to, issues, pulls] of wider) {
      test(`a change from it to ${name} brings in what was skipped by one full pass`, async () => {
        sync({ preset: "ignore" });
        await poll(there);
        sync(to);
        expect((await poll(there)).outcome).toMatchObject({ fullPass: true });
        expect(issueNumbers()).toEqual(issues);
        expect(pullNumbers()).toEqual(pulls);
        expect((await poll(there)).outcome).toMatchObject({ fullPass: false });
        sync({ preset: "ignore" });
        expect((await poll(there)).outcome).toMatchObject({ fullPass: false });
        expect(issueNumbers()).toEqual(issues);
      });
    }

    test("values an older poll kept, with no word on named issues, read as before: no whole read on the way in, one on the way out", async () => {
      await poll(world({ issues: [issue(1)] }));
      expect(rowOf("settings")!.resume).not.toContain("named_only");
      sync({ preset: "ignore" });
      expect((await poll(there)).outcome).toMatchObject({ fullPass: false });
      expect(rowOf("settings")!.resume).toContain('"named_only":true');
      expect(issueNumbers()).toEqual([1]);
      sync({});
      expect((await poll(there)).outcome).toMatchObject({ fullPass: true });
      expect(issueNumbers()).toEqual([1, 2, 3]);
    });

    test("with sync.enabled = false beside it nothing is asked and nothing comes in", async () => {
      sync({ preset: "ignore", enabled: false });
      tick();
      const { ask, asked } = remote(there);
      expect(await syncProject(dir, { askFor: () => ask })).toMatchObject([{ ok: false, cannot: "off" }]);
      expect(asked).toEqual([]);
      expect(pullNumbers()).toEqual([]);
    });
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

describe("two repos of one workspace, each by its own settings", () => {
  const FOLDERS = { web: "trustmybot/tmb", api: "trustmybot/api" } as const;
  type Name = keyof typeof FOLDERS;
  const remoteOf = (name: Name): string => `github.com/${FOLDERS[name]}`;
  /** A world's items as the repo `api` holds them: on its own remote, under ids of its own. */
  const onApi = (held: World): World => JSON.parse(JSON.stringify(held).replaceAll("trustmybot/tmb", FOLDERS.api).replace(/"([IPCM])_/g, '"$1_api_')) as World;
  const policies = (web: Partial<RepoPolicy>, api: Partial<RepoPolicy> = {}): void => {
    tick(60_000);
    set("repos", { web: { base_branch: "main", ...web }, api: { base_branch: "main", ...api } });
  };
  /** One poll of the workspace in which both remotes hold the same items; what each repo's outcome was and which lists it asked for. */
  async function pollBoth(held: World) {
    tick();
    const remotes = { web: remote(held), api: remote(onApi(held)) };
    const outcomes = await syncProject(dir, { askFor: (repoDir) => remotes[basename(repoDir) as Name].ask });
    const lists = (name: Name) => remotes[name].asked.filter((request) => request.path !== "graphql").map((request) => listName(request.path));
    return { outcomes, web: outcomes.find(({ repo }) => repo === "web"), api: outcomes.find(({ repo }) => repo === "api"), lists: { web: lists("web"), api: lists("api") } };
  }
  const heldIn = (name: Name, kind: "issue" | "pull_request", letter: string): number[] =>
    Array.from({ length: 10 }, (_, n) => n).filter((n) => withStore((store) => store.mirror.findMirrored(kind, `${letter}_${name === "api" ? "api_" : ""}${n}`)) !== null);
  const issuesIn = (name: Name) => heldIn(name, "issue", "I");
  const pullsIn = (name: Name) => heldIn(name, "pull_request", "P");
  const keptFor = (name: Name) => JSON.parse(withStore((store) => syncRowOf(store, remoteOf(name), "settings"))!.resume!) as Record<string, unknown>;
  const isOwn = (name: Name, login: string) => withStore((store) => store.accounts.isOwn(store.findRepo(name), login, null));

  beforeEach(() => {
    for (const [name, url] of Object.entries(FOLDERS)) {
      mkdirSync(join(dir, name));
      spawnSync("git", ["init", "-q", join(dir, name)]);
      spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://github.com/${url}.git`]);
    }
    policies({});
  });

  const items = world({
    issues: [issue(1, { assignees: ["ann"] }), issue(2, { assignees: ["zax"] }), issue(3, { state: "closed", assignees: ["zax"] }), issue(4)],
    pulls: [pull(5, { author: "ann" }), pull(6, { author: "zax" })],
    milestones: [milestone("M_1", 1)],
  });

  test("a filter, a state, kinds off and the account of one never reach the other in one poll", async () => {
    set("account", "zax");
    policies({ account: ["ann"], sync: { preset: "participating" } }, { sync: { issues: { state: "closed" }, pull_requests: { enabled: false }, milestones: { enabled: false } } });
    const { web, api, lists } = await pollBoth(items);
    expect([web, api]).toMatchObject([{ ok: true }, { ok: true }]);
    expect({ issues: issuesIn("web"), pulls: pullsIn("web") }).toEqual({ issues: [1], pulls: [5] });
    expect({ issues: issuesIn("api"), pulls: pullsIn("api") }).toEqual({ issues: [3], pulls: [] });
    expect(lists.web).toEqual(expect.arrayContaining(["pulls", "milestones"]));
    expect(lists.api.filter((list) => ["pulls", "milestones", "pulls/comments"].includes(list))).toEqual([]);
    expect([isOwn("web", "ann"), isOwn("web", "zax"), isOwn("api", "zax"), isOwn("api", "ann")]).toEqual([true, false, true, false]);
    expect([keptFor("web").account, keptFor("api").account]).toEqual([["ann"], ["zax"]]);
  });

  test("an account taken from one repo marks its login as own there alone, before the remote is read", async () => {
    set("account", "ann");
    await pollBoth(items);
    expect([isOwn("web", "ann"), isOwn("api", "ann")]).toEqual([true, true]);
    policies({}, { account: ["zax"] });
    tick();
    await syncProject(dir, { askFor: () => async () => ({ sent: true, status: 500, headers: {}, body: "{}" }) });
    expect([isOwn("web", "ann"), isOwn("api", "ann"), isOwn("api", "zax"), isOwn("web", "zax")]).toEqual([true, false, true, false]);
  });

  test("sync off in one repo leaves the other polled; on again, it alone is read whole", async () => {
    await pollBoth(items);
    policies({ sync: { enabled: false } });
    const off = await pollBoth(items);
    expect(off.web).toEqual({ repo: "web", remote: null, ok: false, cannot: "off", why: "sync is off" });
    expect(off.api).toMatchObject({ ok: true, fullPass: false });
    expect(off.lists.web).toEqual([]);
    policies({});
    const on = await pollBoth(items);
    expect([on.web, on.api]).toMatchObject([{ ok: true, fullPass: true }, { ok: true, fullPass: false }]);
  });

  test("with the workspace's sync off, a repo that turns it on is polled alone; with none on, nothing is and one outcome says so", async () => {
    set("sync", { enabled: false });
    expect((await pollBoth(items)).outcomes).toEqual([{ repo: ".", remote: null, ok: false, cannot: "off", why: "sync is off" }]);
    policies({}, { sync: { enabled: true } });
    const { web, api, lists } = await pollBoth(items);
    expect([web, api]).toMatchObject([{ cannot: "off" }, { ok: true }]);
    expect(lists.web).toEqual([]);
    expect([issuesIn("web"), issuesIn("api")]).toEqual([[], [1, 2, 4]]);
  });

  test("a repo's own change widens that repo alone", async () => {
    await pollBoth(items);
    policies({ sync: { issues: { state: "all" } } });
    const { web, api } = await pollBoth(items);
    expect([web, api]).toMatchObject([{ fullPass: true }, { fullPass: false }]);
    expect([issuesIn("web"), issuesIn("api")]).toEqual([[1, 2, 3, 4], [1, 2, 4]]);
    const after = await pollBoth(items);
    expect([after.web, after.api]).toMatchObject([{ fullPass: false }, { fullPass: false }]);
  });

  test("with no repo value, what an older tmb kept of each remote is kept as it is and no poll reads whole again", async () => {
    set("account", "zax");
    sync({ preset: "participating" });
    await pollBoth(items);
    // As the tmb before repo values wrote it: the workspace's values, in this order.
    const older = JSON.stringify({ sync: syncOf({ sync: { preset: "participating" } }), account: ["zax"] });
    for (const name of ["web", "api"] as const) expect(JSON.stringify(keptFor(name))).toBe(older);
    const { web, api } = await pollBoth(items);
    expect([web, api]).toMatchObject([{ fullPass: false }, { fullPass: false }]);
  });

  test("a repo off on a remote another repo syncs keeps nothing there, so no poll of the other reads whole", async () => {
    spawnSync("git", ["-C", join(dir, "api"), "remote", "set-url", "origin", `https://${remoteOf("web")}.git`]);
    policies({}, { sync: { enabled: false } });
    expect((await pollBoth(items)).web).toMatchObject({ fullPass: true });
    for (let each = 0; each < 2; each += 1) expect((await pollBoth(items)).web).toMatchObject({ fullPass: false });
  });

  test("an exempt repo, and a repo renamed since, follow no value of their own", async () => {
    set("account", "zax");
    policies({ exempt: true, account: ["ann"], sync: { issues: { state: "all" } } }, {});
    const { outcomes } = await pollBoth(items);
    expect(outcomes.map(({ repo }) => repo)).toEqual(["api"]);
    expect([issuesIn("web"), issuesIn("api")]).toEqual([[], [1, 2, 4]]);
  });

  test("an issue asked for by its number, and a pull request a listener folds, go by their repo", async () => {
    set("account", "zax");
    policies({ account: ["ann"], sync: { issues: { state: "all" }, pull_requests: { filter: ["authored"] } } }, { sync: { issues: { state: "closed" } } });
    const target = (name: Name) => ({ host: "github.com", owner: "trustmybot", name: FOLDERS[name].split("/")[1]! });
    const read = remoteIssueReader({ askFor: (repoDir) => remote(basename(repoDir) === "api" ? onApi(items) : items).ask });
    const ask = (name: Name, number: number) => withStore((store) => read(store, { repo: { path: name, dir: join(dir, name) }, remote: target(name), number, openOnly: false }));
    expect(await ask("web", 1)).toBeNull();
    expect(await ask("api", 1)).toContain("copies closed issues only");
    for (const name of ["web", "api"] as const) await withStore((store) => foldPullRequest(store, name, target(name), remote(name === "api" ? onApi(items) : items).ask, 5));
    expect([pullsIn("web"), pullsIn("api")]).toEqual([[5], [5]]);
    await withStore((store) => foldPullRequest(store, "web", target("web"), remote(items).ask, 6));
    expect(pullsIn("web")).toEqual([5]);
    expect([isOwn("web", "ann"), isOwn("api", "ann")]).toEqual([true, false]);
  });

  test("a changed account reaches the rows of a repo whose sync is off once any repo syncs, and waits while none does", async () => {
    set("account", "ann");
    await pollBoth(items);
    const own = () => [isOwn("web", "ann"), isOwn("web", "zax"), isOwn("api", "ann")];
    policies({ account: ["zax"], sync: { enabled: false } }, { sync: { enabled: false } });
    expect((await pollBoth(items)).outcomes).toMatchObject([{ repo: ".", cannot: "off" }]);
    expect(own()).toEqual([true, false, true]);
    policies({ account: ["zax"], sync: { enabled: false } });
    expect((await pollBoth(items)).web).toMatchObject({ cannot: "off" });
    expect(own()).toEqual([false, true, true]);
  });

  describe("on one remote (trustmybot/tmb#1048)", () => {
    type Repos = Record<string, Partial<RepoPolicy>>;
    const share = (repos: Repos): void => {
      tick(60_000);
      set("repos", Object.fromEntries(Object.entries(repos).map(([name, own]) => [name, { base_branch: "main", ...own }])));
    };
    /** One poll of the repos on the one remote: the outcomes by repo, the repos read whole, and each repo's requests. */
    async function pollShared(held: World, force = false) {
      tick();
      const asks: Record<string, ReturnType<typeof remote>> = {};
      const outcomes = await syncProject(dir, { force, askFor: (repoDir) => (asks[basename(repoDir)] ??= remote(held)).ask });
      const whole = outcomes.flatMap((outcome) => (outcome.ok && outcome.fullPass ? [outcome.repo] : []));
      const paths = Object.fromEntries(Object.entries(asks).map(([name, { asked }]) => [name, asked.filter(({ path }) => path !== "graphql").map(({ path }) => path)]));
      return { outcomes, whole, paths, lines: outcomes.flatMap(({ noEffect }) => noEffect ?? []) };
    }
    const RULE = "and a remote is read by the settings of the first of its repos, by path, whose sync is on";

    beforeEach(() => {
      for (const name of ["api", "lib", "web"]) {
        mkdirSync(join(dir, name), { recursive: true });
        spawnSync("git", ["init", "-q", join(dir, name)]);
        spawnSync("git", ["-C", join(dir, name), "remote", "remove", "origin"]);
        spawnSync("git", ["-C", join(dir, name), "remote", "add", "origin", `https://${REMOTE}.git`]);
      }
    });

    test.each([
      ["a state that takes more", { api: {}, web: { sync: { issues: { state: "all" } } } }],
      ["kinds that do not overlap", { api: { sync: { issues: { enabled: false }, pull_requests: { enabled: false }, milestones: { enabled: false } } }, web: {} }],
      ["an account of its own under a filter", { api: { account: ["ann"], sync: { preset: "participating" } }, web: { account: ["zax"], sync: { issues: { state: "all" } } } }],
    ] as [string, Repos][])("with different sync, %s: no poll after the first reads whole, and the first by path decides", async (_, repos) => {
      share(repos);
      await pollShared(items);
      const taken = [issuesIn("web"), pullsIn("web")];
      for (const force of [false, true, false, true, true]) {
        const { whole, lines } = await pollShared(items, force);
        expect(whole).toEqual([]);
        expect(lines).toHaveLength(1);
      }
      expect([issuesIn("web"), pullsIn("web")]).toEqual(taken);
      const alone = keptFor("web");
      expect(alone.sync).toEqual(JSON.parse(JSON.stringify(syncOf({ sync: repos.api!.sync ?? null }))));
      expect(alone.account).toEqual(repos.api!.account ?? null);
    });

    test("the repo whose own sync has no effect is named, with why; one that only follows the workspace's reads so", async () => {
      share({ api: {}, web: { sync: { issues: { state: "all" } } } });
      expect((await pollShared(items)).lines).toEqual([`web: its own sync has no effect on what is read: api is on ${REMOTE} too, ${RULE}`]);
      share({ api: { sync: { issues: { state: "all" } } }, web: {} });
      expect((await pollShared(items)).lines).toEqual([`web: the workspace's sync has no effect on what is read there: api is on ${REMOTE} too, ${RULE}`]);
    });

    test("with equal settings nothing is said, and a forced poll asks what one repo alone would, twice", async () => {
      share({ api: { sync: { issues: { state: "open" } } }, web: {} });
      expect((await pollShared(items)).whole).toEqual(["api"]);
      const { whole, lines, paths, outcomes } = await pollShared(items, true);
      expect([whole, lines]).toEqual([[], []]);
      expect(outcomes).toMatchObject([{ repo: "api", ok: true }, { repo: "web", ok: true }]);
      expect(paths.web).toEqual(paths.api!);
      expect((await pollShared(items)).outcomes).toMatchObject([{ repo: "api", ok: true }, { repo: "web", cannot: "held" }]);
    });

    test("a repo that is off decides nothing: the next by path does, for every repo after it", async () => {
      share({ api: { sync: { enabled: false } }, lib: { sync: { issues: { state: "closed" } } }, web: { sync: { issues: { state: "all" } } } });
      const { outcomes, lines } = await pollShared(items);
      expect(outcomes).toMatchObject([{ repo: "api", cannot: "off" }, { repo: "lib", ok: true }, { repo: "web" }]);
      expect(lines).toEqual([`web: its own sync has no effect on what is read: lib is on ${REMOTE} too, ${RULE}`]);
      expect(issuesIn("web")).toEqual([3]);
      expect((await pollShared(items, true)).whole).toEqual([]);
    });

    test("the deciding repo's sync turned off gives the remote to the next, whose wider settings read whole once", async () => {
      share({ api: {}, web: { sync: { issues: { state: "all" } } } });
      await pollShared(items);
      expect(issuesIn("web")).toEqual([1, 2, 4]);
      share({ api: { sync: { enabled: false } }, web: { sync: { issues: { state: "all" } } } });
      const { whole, lines } = await pollShared(items);
      expect([whole, lines]).toEqual([["web"], []]);
      expect(issuesIn("web")).toEqual([1, 2, 3, 4]);
      expect((await pollShared(items)).whole).toEqual([]);
    });

    test("a post is still its own repo's account's: a follower's poll marks no login as own in the deciding repo", async () => {
      share({ api: { account: ["ann"] }, web: { account: ["zax"] } });
      for (const force of [false, true]) await pollShared(items, force);
      const own = (repo: string, login: string) => withStore((store) => store.accounts.isOwn(store.findRepo(repo), login, null));
      expect([own("api", "ann"), own("api", "zax")]).toEqual([true, false]);
    });

    describe("once the repository was renamed on GitHub and the origins keep its old name", () => {
      const FIELDS: SyncSettings = { issues: { direction: "bidirectional", push: ["fields"] } };
      const PULL: SyncSettings = { issues: { direction: "pull" } };
      const pointAt = (name: string, address: string) => spawnSync("git", ["-C", join(dir, name), "remote", "set-url", "origin", address]);
      /** The Human's change to the assignees of issue 1: what was sent, and the refusal when there is one. */
      async function assign() {
        const sent: unknown[] = [];
        const { id } = heldIssue(1) as { id: string };
        const before = withStore((store) => store.getIssue(id));
        const remoteIssues: Parameters<typeof runTool>[4]["remoteIssues"] = async (_target, edit) => {
          sent.push(edit);
          return { ok: true, issue: { title: "issue 1", body: "", state: "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: at(21), assignees: ["hubot"] } };
        };
        try {
          await withStore((store) => runTool("issue_update", store, { kind: "human" }, { id, assignees: ["hubot"] }, { projectDir: dir, remoteIssues }));
          return { sent, refused: null };
        } catch (error) {
          if (!(error instanceof Error) || !("code" in error) || error.code !== "refused") throw error;
          expect(withStore((store) => store.getIssue(id))).toEqual(before);
          return { sent, refused: error.message };
        }
      }

      beforeEach(async () => {
        for (const name of ["api", "web"]) pointAt(name, "https://github.com/trustmybot/oldname.git");
        // web alone syncs at first, so the issue is web's; its page address gives the new name.
        share({ api: { sync: { enabled: false } }, web: { sync: FIELDS } });
        await pollShared(items);
        expect(heldIssue(1)).toMatchObject({ remote: REMOTE, repo_id: withStore((store) => store.findRepo("web")) });
      });

      test.each([
        ["web bidirectional with fields", { api: { sync: PULL }, web: { sync: FIELDS } }],
        ["web exempt under a workspace that sends fields", { api: { sync: PULL }, web: { exempt: true } }],
      ] as [string, Repos][])("api's pull holds a change to web's issue, with %s, and the origins at the new name leave api to decide", async (_, repos) => {
        set("sync", FIELDS);
        share(repos);
        await pollShared(items);
        const { sent, refused } = await assign();
        expect(sent).toEqual([]);
        expect(refused).toContain(`no repo whose sync is on takes its issues from ${REMOTE}`);
        expect(refused).toContain("the repo api's sync.issues.direction = \"pull\"");
        for (const name of ["api", "web"]) pointAt(name, `https://${REMOTE}.git`);
        const known = await assign();
        expect(known.sent).toEqual([]);
        expect(known.refused).toContain("as api decides for the remote");
        share({ ...repos, api: {} });
        expect(await assign()).toEqual({ sent: [{ assignees: ["hubot"] }], refused: null });
      });

      test("setting what the refusal names has the change sent, with the origins as they were", async () => {
        set("sync", FIELDS);
        share({ api: { sync: PULL }, web: {} });
        expect((await assign()).refused).toContain('set sync.issues.direction = "bidirectional" for the repo api');
        share({ api: { sync: { issues: { direction: "bidirectional" } } }, web: {} });
        expect(await assign()).toEqual({ sent: [{ assignees: ["hubot"] }], refused: null });
      });
    });
  });
});
