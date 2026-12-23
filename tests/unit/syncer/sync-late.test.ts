// What a poll owes after its fold: the comments of an item taken late, the open blockers and parents
// the `sync` setting leaves out, and a widening found by comparing with the last poll. A made-up
// remote that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { remoteSyncCheck } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { configFilePath, issueSyncAnswerOf, readSettings, type Settings } from "../../../src/engine/index.ts";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { COMMENT_ASKS_MAX, LINKED_TAKES_MAX } from "../../../src/syncer/late.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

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
type Extra = { state?: "open" | "closed"; assignees?: string[]; created?: number; day?: number; milestone?: string };

const issue = (number: number, extra: Extra = {}) => ({
  node_id: `I_${number}`,
  number,
  title: `issue ${number}`,
  body: "",
  state: extra.state ?? "open",
  created_at: at(extra.created ?? 1),
  updated_at: at(extra.day ?? 10),
  html_url: `${URL_BASE}/issues/${number}`,
  user: { login: "octocat" },
  labels: [],
  assignees: (extra.assignees ?? []).map((login) => ({ login })),
  milestone: extra.milestone === undefined ? null : { node_id: extra.milestone },
});
const pull = (number: number, extra: Extra = {}) => ({
  ...issue(number, extra),
  node_id: `P_${number}`,
  html_url: `${URL_BASE}/pull/${number}`,
  merged_at: null,
  requested_reviewers: [],
  head: { sha: "abc", ref: `branch-${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { ref: "main", repo: { full_name: "trustmybot/tmb" } },
});
const comment = (id: number, on: string, day: number) => ({
  node_id: `C_${id}`,
  body: `comment ${id}`,
  created_at: at(day),
  updated_at: at(day),
  html_url: `${URL_BASE}/${on}#issuecomment-${id}`,
  user: { login: "octocat" },
});

type Comment = ReturnType<typeof comment>;
type World = {
  issues: ReturnType<typeof issue>[];
  pulls: ReturnType<typeof pull>[];
  comments: Comment[];
  review: Comment[];
  /** Each issue's blocked-by issue numbers, and its parent's. */
  blockedBy: Record<number, number[]>;
  parent: Record<number, number>;
  /** Paths the remote refuses, with a 500. */
  broken: string[];
  /** The issues list has one more page than a read of one page takes. */
  cut: boolean;
};
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], review: [], blockedBy: {}, parent: {}, broken: [], cut: false, ...over });

const ok = (body: unknown, headers: Record<string, string> = {}): Answer => ({ sent: true, status: 200, headers, body: JSON.stringify(body) });
const failure: Answer = { sent: true, status: 500, headers: {}, body: "{}" };

function remote(held: World) {
  const linked = (number: number) => {
    const found = held.issues.find((each) => each.number === number)!;
    return { id: found.node_id, number, state: found.state.toUpperCase(), repository: { nameWithOwner: "trustmybot/tmb" } };
  };
  const graphql: Recording = (request: Request) => {
    const ids = (request.graphql!.variables.ids ?? []) as string[];
    if (!request.graphql!.variables.ids) return ok({ data: { repository: { labels: { nodes: [], pageInfo: { hasNextPage: false } }, issueTypes: { nodes: [] }, issueFields: { nodes: [] }, milestones: { totalCount: 0 } }, node: { commits: { pageInfo: { hasPreviousPage: false }, nodes: [] } } } });
    return ok({
      data: {
        nodes: ids.map((id) => {
          if (id.startsWith("P_")) return { id, state: "OPEN", reviewDecision: null, closingIssuesReferences: { nodes: [] }, commits: { nodes: [] }, timelineItems: { nodes: [] }, mergedBy: null };
          const number = Number(id.slice(2));
          const parent = held.parent[number];
          return { id, state: "OPEN", timelineItems: { nodes: [] }, parent: parent === undefined ? null : linked(parent), blockedBy: { nodes: (held.blockedBy[number] ?? []).map(linked), pageInfo: { hasNextPage: false } } };
        }),
      },
    });
  };
  const listed = <T extends { updated_at: string }>(list: T[], path: string): T[] => [...list].sort((a, b) => (path.includes("direction=asc") ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
  const own = (request: Request): Answer => {
    if (held.broken.some((part) => request.path.includes(part))) return failure;
    const found = /\/(issues|pulls)\/(\d+)(\/comments)?/.exec(request.path)!;
    const [, kind, number, comments] = found;
    if (comments !== undefined) return ok((kind === "issues" ? held.comments : held.review).filter((each) => new RegExp(`/(issues|pull)/${number}#`).test(each.html_url)));
    const item = (kind === "issues" ? held.issues : held.pulls).find((each) => each.number === Number(number));
    return item === undefined ? { sent: true, status: 404, headers: {}, body: "{}" } : ok(item);
  };
  return recordedAsk([
    ["graphql", graphql],
    ["/issues/comments", () => ok(held.comments)],
    ["/pulls/comments", () => ok(held.review)],
    ["/issues?", (request) => (held.broken.includes("/issues?") ? failure : ok(listed(held.issues.filter((each) => !request.path.includes("state=open") || each.state === "open"), request.path), held.cut ? { link: '<https://api.github.com/repositories/1/issues?page=2>; rel="next"' } : {}))],
    ["/pulls?", (request) => ok(listed(held.pulls, request.path))],
    ["/milestones?", () => ok([])],
    ["/repositories/1/issues", () => ok([])],
    ["/issues/", own],
    ["/pulls/", own],
  ]);
}

async function poll(held: World, options: { lists?: ("comments" | "review_comments")[]; pageLimit?: number } = {}) {
  tick();
  const { ask, asked } = remote(held);
  const [outcome] = await syncProject(dir, { askFor: () => ask, ...options });
  const paths = asked.map((request) => request.path).filter((path) => path !== "graphql");
  return { outcome: outcome!, paths, own: paths.filter((path) => /\/(issues|pulls)\/\d+\/comments/.test(path)), single: paths.filter((path) => /\/issues\/\d+$/.test(path)) };
}
const sync = (value: SyncSettings): void => {
  tick(60_000);
  set("sync", value);
};

const heldIssue = (number: number) => withStore((store) => store.mirror.findMirrored("issue", `I_${number}`));
const commentIds = () => withStore((store) => Array.from({ length: 40 }, (_, id) => id).filter((id) => store.mirror.findMirrored("comment", `C_${id}`) !== null));
const rowOf = (list: string) => withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === list));
const linksOf = (number: number) => withStore((store) => (store.getIssue(String(heldIssue(number)!.id))!.links ?? []).filter((link) => link.issueId === String(heldIssue(number)!.id)).map((link) => `${link.kind} ${link.targetId === String(heldIssue(1)?.id) ? 1 : store.getIssue(link.targetId)!.title.slice(6)}`).sort());

/** Another issue's comment moves the comment list's place to day 20, past the late item's own comments. */
const later = comment(30, "issues/1", 20);

describe("an item taken after its comments were made", () => {
  beforeEach(() => set("account", "zax"));

  test("a first import asks no item for its comments", async () => {
    expect((await poll(world({ issues: [issue(1)], pulls: [pull(5)], comments: [later] }))).own).toEqual([]);
  });

  test("an issue that comes to match a filter arrives with them; a failed ask is made again; one seen again in the list is held once", async () => {
    sync({ issues: { filter: ["assigned"] } });
    const mine = issue(1, { assignees: ["zax"] });
    await poll(world({ issues: [mine, issue(2)], comments: [comment(2, "issues/2", 5), later] }));
    const matched = world({ issues: [mine, issue(2, { assignees: ["zax"], day: 21 })], comments: [comment(2, "issues/2", 5), later] });
    const failed = await poll({ ...matched, broken: ["/issues/2/comments"] });
    expect(failed.outcome).toMatchObject({ ok: true });
    expect(rowOf("details")!.lastError).toContain("comments of issue 2");
    expect(commentIds()).toEqual([30]);
    await poll(matched);
    expect(commentIds()).toEqual([2, 30]);
    expect(rowOf("details")!.resume).toBeNull();
    // The comments list then shows the fetched comment too, as an edit would.
    expect((await poll({ ...matched, comments: [comment(2, "issues/2", 25), later] })).own).toEqual([]);
    expect(commentIds()).toEqual([2, 30]);
  });

  test("a reopened pull request under state open arrives with its comments and review comments", async () => {
    sync({ pull_requests: { state: "open" } });
    const closed = pull(5, { state: "closed" });
    await poll(world({ issues: [issue(1)], pulls: [closed], comments: [comment(5, "pull/5", 5), later], review: [comment(6, "pull/5", 6), comment(7, "pull/9", 22)] }));
    const { own } = await poll(world({ issues: [issue(1)], pulls: [pull(5, { day: 21 })], comments: [comment(5, "pull/5", 5), later], review: [comment(6, "pull/5", 6)] }));
    expect(own).toEqual(["repos/trustmybot/tmb/issues/5/comments?per_page=100", "repos/trustmybot/tmb/pulls/5/comments?per_page=100"]);
    expect(commentIds()).toEqual(expect.arrayContaining([5, 6, 30]));
  });

  test("one poll asks a bounded number and the next poll the rest; a pass that re-reads the comment lists asks none", async () => {
    sync({ issues: { filter: ["assigned"] } });
    const numbers = Array.from({ length: COMMENT_ASKS_MAX + 2 }, (_, n) => n + 2);
    const mine = issue(1, { assignees: ["zax"] });
    await poll(world({ issues: [mine, ...numbers.map((n) => issue(n))], comments: [later] }));
    const matched = world({ issues: [mine, ...numbers.map((n) => issue(n, { assignees: ["zax"], day: 21 }))], comments: [later] });
    expect((await poll(matched)).own).toHaveLength(COMMENT_ASKS_MAX);
    expect((await poll(matched)).own).toHaveLength(2);

    sync({});
    const widened = await poll(world({ issues: [mine, issue(40)], comments: [later] }));
    expect(widened.outcome).toMatchObject({ fullPass: true });
    expect(widened.own).toEqual([]);
  });
});

describe("an open blocker or parent the setting leaves out", () => {
  beforeEach(() => {
    set("account", "zax");
    sync({ issues: { filter: ["assigned"] } });
  });
  const mine = issue(1, { assignees: ["zax"] });

  test("is taken and linked; a closed one stays out", async () => {
    await poll(world({ issues: [mine, issue(2), issue(3), issue(4, { state: "closed" })], blockedBy: { 1: [2, 4] }, parent: { 1: 3 } }));
    expect(heldIssue(2)).not.toBeNull();
    expect(heldIssue(3)).not.toBeNull();
    expect(heldIssue(4)).toBeNull();
    expect(linksOf(1)).toEqual(["blocked_by 2", "parent 3"]);
  });

  test("a blocker itself blocked by one left out is followed to the bound, and the rest the next poll", async () => {
    const chain = Array.from({ length: LINKED_TAKES_MAX + 3 }, (_, n) => n + 2);
    const held = world({ issues: [mine, ...chain.map((n) => issue(n))], blockedBy: Object.fromEntries([1, ...chain.slice(0, -1)].map((n) => [n, [n + 1]])) });
    const first = await poll(held);
    expect(first.single).toHaveLength(LINKED_TAKES_MAX);
    expect(heldIssue(LINKED_TAKES_MAX + 1)).not.toBeNull();
    expect(heldIssue(LINKED_TAKES_MAX + 2)).toBeNull();
    const second = await poll(held);
    expect(second.single).toHaveLength(3);
    expect(linksOf(LINKED_TAKES_MAX + 1)).toEqual([`blocked_by ${LINKED_TAKES_MAX + 2}`]);
    expect(rowOf("details")!.resume).toBeNull();
    expect((await poll(held)).single).toEqual([]);
  });

  test("a setting that takes every open issue asks for none", async () => {
    sync({});
    expect((await poll(world({ issues: [mine, issue(2)], blockedBy: { 1: [2] } }))).single).toEqual([]);
  });
});

describe("a widening is found against what the last poll kept", () => {
  const items = world({ issues: [issue(1), issue(2, { state: "closed" })], comments: [comment(2, "issues/2", 5), later] });
  /** As the Human edits config.toml: no settings history. */
  const edit = (from: string, to: string): void => {
    const path = configFilePath(withStore((store) => store.folder));
    const text = readFileSync(path, "utf8");
    expect(text).toContain(from);
    writeFileSync(path, text.replace(from, to));
  };
  beforeEach(() => sync({ issues: { state: "open" } }));

  test("by hand in config.toml: one full pass, no second one", async () => {
    await poll(items);
    edit('state = "open"', 'state = "all"');
    expect((await poll(items)).outcome).toMatchObject({ fullPass: true });
    expect(commentIds()).toEqual([2, 30]);
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    edit('state = "all"', 'state = "open"');
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
  });

  test("a full pass a refusal interrupts still runs at the next poll", async () => {
    await poll(items);
    edit('state = "open"', 'state = "all"');
    expect((await poll({ ...items, broken: ["/issues?"] })).outcome).toMatchObject({ ok: false });
    expect((await poll(items)).outcome).toMatchObject({ fullPass: true });
  });

  test("milestones or labels turned on read no comment list from the start and make no full pass", async () => {
    sync({ issues: { state: "open" }, milestones: { enabled: false }, labels: { enabled: false } });
    await poll(items);
    const since = rowOf("comments")!.since;
    sync({ issues: { state: "open" } });
    // A comment older than the list's place comes in only by a read from the start.
    const { outcome, paths } = await poll({ ...items, comments: [...items.comments, comment(9, "issues/1", 2)] });
    expect(outcome).toMatchObject({ fullPass: false });
    expect(paths.some((path) => path.includes("/milestones?"))).toBe(true);
    expect(commentIds()).not.toContain(9);
    expect(rowOf("comments")!.since).toBe(since);
    expect(rowOf("settings")!.resume).toContain('"milestones":{"enabled":true');
  });

  test("with nothing kept, the values in force are kept and no full pass is forced", async () => {
    await poll(items);
    withStore((store) => store.mirror.putSyncRow({ ...rowOf("settings")!, resume: null }));
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
    expect(rowOf("settings")!.resume).toContain('"state":"open"');
  });
});

test("labels and milestones are read with issues and pull requests off", async () => {
  sync({ issues: { enabled: false }, pull_requests: { enabled: false } });
  const { outcome, paths } = await poll(world());
  expect(outcome).toMatchObject({ ok: true });
  expect(paths).toEqual(["repos/trustmybot/tmb/milestones?state=all&per_page=100"]);
});

test("an issues list cut short keeps a comment the listener's tick cannot place yet", async () => {
  await poll(world({ issues: [issue(1)], comments: [comment(30, "issues/1", 5)] }));
  withStore((store) => store.mirror.putSyncRow({ ...rowOf("issues")!, since: at(9), tag: null }));
  await poll(world({ issues: [issue(3, { created: 2, day: 12 })], comments: [comment(30, "issues/1", 5)], cut: true }), { pageLimit: 1 });
  const before = rowOf("comments")!.since;
  await poll(world({ comments: [comment(8, "issues/8", 8)] }), { lists: ["comments", "review_comments"] });
  expect(rowOf("comments")!.since).toBe(before);
});

test("doctor does not warn about the last error of a list turned off", () => {
  withStore((store) => {
    store.mirror.remoteOf({ kind: "tmb", source: "syncer" }, REMOTE, ".");
    store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "pull_requests"), lastError: "failed: old" });
  });
  const check = (settings: Partial<Settings>) => withStore((store) => remoteSyncCheck({ now: () => new Date(clock) } as DoctorEnv, dir, store, { repos: null, ...settings } as Settings))[0]!.status;
  expect(check({ sync: null })).toBe("warn");
  expect(check({ sync: { pull_requests: { enabled: false } } })).toBe("ok");
});

test("a table without sync.issues leaves the issue sync card unanswered", () => {
  set("sync", { labels: { enabled: false } });
  expect(issueSyncAnswerOf(withStore(readSettings))).toBeNull();
});
