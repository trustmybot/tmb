// What a poll owes after its fold: the comments of an item taken late, the open blockers and parents
// the `sync` setting leaves out, and a widening found by comparing with the last poll. A made-up
// remote that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { COMMENT_ASKS_MAX, LINKED_TAKES_MAX } from "../../../src/syncer/late.ts";
import { type Answer, remoteIssueReader, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, rawPullFields, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";
import { syncRowOf } from "../../lib/record.ts";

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
const pull = (number: number, extra: Extra = {}) => ({ ...issue(number, extra), ...rawPullFields(number) });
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
  /** A request naming one of these throws, so the poll is given up there. A batched ask reads as `graphql` and its ids. */
  dropped: string[];
  /** A request naming one of these is refused with a wait of ten minutes. */
  limited: string[];
};
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], review: [], blockedBy: {}, parent: {}, broken: [], cut: false, dropped: [], limited: [], ...over });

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
  const recorded = recordedAsk([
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
  const ask = async (request: Request): Promise<Answer> => {
    const answer = await recorded.ask(request);
    const named = request.path === "graphql" ? `graphql ${((request.graphql!.variables.ids ?? []) as string[]).join(" ")}` : request.path;
    if (held.dropped.some((part) => named.includes(part))) throw new Error("given up");
    return held.limited.some((part) => named.includes(part)) ? { sent: true, status: 429, headers: { "retry-after": "600" }, body: "{}" } : answer;
  };
  return { ask, asked: recorded.asked };
}

async function poll(held: World, options: { lists?: ("comments" | "review_comments")[]; pageLimit?: number } = {}) {
  tick();
  const { ask, asked } = remote(held);
  const [outcome] = await syncProject(dir, { askFor: () => ask, ...options });
  const paths = asked.map((request) => request.path).filter((path) => path !== "graphql");
  const batched = asked.flatMap((request) => (request.path === "graphql" ? [(request.graphql!.variables.ids ?? []) as string[]] : [])).filter((ids) => ids.length > 0);
  return { outcome: outcome!, paths, batched, own: paths.filter((path) => /\/(issues|pulls)\/\d+\/comments/.test(path)), single: paths.filter((path) => /\/issues\/\d+$/.test(path)) };
}
const sync = (value: SyncSettings): void => {
  tick(60_000);
  set("sync", value);
};

const heldIssue = (number: number) => withStore((store) => store.mirror.findMirrored("issue", `I_${number}`));
const commentIds = () => withStore((store) => Array.from({ length: 40 }, (_, id) => id).filter((id) => store.mirror.findMirrored("comment", `C_${id}`) !== null));
const rowOf = (list: string) => withStore((store) => syncRowOf(store, REMOTE, list));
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

  test("under ignore an issue asked for by name comes in, then its open parent and blocker, and no other", async () => {
    sync({ preset: "ignore" });
    const held = world({ issues: [issue(1), issue(2), issue(3), issue(4, { state: "closed" }), issue(5, { assignees: ["zax"] })], blockedBy: { 1: [2, 4] }, parent: { 1: 3 } });
    await poll(held);
    expect([1, 2, 3, 4, 5].filter((number) => heldIssue(number) !== null)).toEqual([]);
    const lookup = { repo: { path: ".", dir }, remote: { host: "github.com", owner: "trustmybot", name: "tmb" }, number: 1, openOnly: true };
    expect(await withStore((store) => remoteIssueReader({ askFor: () => remote(held).ask })(store, lookup))).toBeNull();
    expect(heldIssue(1)).not.toBeNull();
    await poll(held);
    expect(linksOf(1)).toEqual(["blocked_by 2", "parent 3"]);
    expect([4, 5].filter((number) => heldIssue(number) !== null)).toEqual([]);
    // A blocker named later, by a change to the held issue, comes in too.
    await poll({ ...held, issues: [issue(1, { day: 12 }), ...held.issues.slice(1), issue(6)], blockedBy: { 1: [2, 6] } });
    expect(heldIssue(6)).not.toBeNull();
  });

  test("a first import brings a taken blocker's comments", async () => {
    await poll(world({ issues: [mine, issue(2)], blockedBy: { 1: [2] }, comments: [comment(2, "issues/2", 5)] }));
    expect(linksOf(1)).toEqual(["blocked_by 2"]);
    expect(commentIds()).toEqual([2]);
  });

  test("a poll given up after a take leaves the taken one's comments and blockers owed", async () => {
    const held = world({ issues: [mine, issue(2), issue(3), issue(4)], blockedBy: { 1: [2, 4], 2: [3] }, comments: [comment(2, "issues/2", 5)] });
    expect((await poll({ ...held, dropped: ["/issues/4"] })).outcome).toMatchObject({ ok: false });
    await poll(held);
    expect(commentIds()).toEqual([2]);
    expect(linksOf(2)).toEqual(["blocked_by 3"]);
    expect(rowOf("details")!.resume).toBeNull();
  });

  test.each([
    ["the read of a blocker", "/issues/3"],
    ["the batched ask for a taken one", "graphql I_2"],
  ])("a wait the remote asks for at %s stops the later asks until it ends", async (_, at) => {
    const held = world({ issues: [mine, issue(2), issue(3)], blockedBy: { 1: [2, 3] }, comments: [comment(2, "issues/2", 5)] });
    const refused = await poll({ ...held, limited: [at] });
    expect(refused.own).toEqual([]);
    expect(refused.batched.at(-1)).toEqual(at === "/issues/3" ? ["I_1"] : ["I_2", "I_3"]);
    expect(rowOf("details")).toMatchObject({ waitUntil: expect.any(String), lastError: expect.stringContaining("rate_limited") });
    const during = await poll(held);
    expect([during.single, during.own, during.batched]).toEqual([[], [], []]);
    tick(10 * 60_000);
    await poll(held);
    expect(heldIssue(3)).not.toBeNull();
    expect(commentIds()).toEqual([2]);
    expect(rowOf("details")!.resume).toBeNull();
  });

  test("a row that replaces a transferred blocker arrives with its comments, asked of the repository it moved to", async () => {
    await poll(world({ issues: [mine, issue(2)], blockedBy: { 1: [2] } }));
    const moved = { ...issue(2), node_id: "I_9", number: 9, html_url: "https://github.com/trustmybot/other/issues/9" };
    const { ask, asked } = remote(world({ issues: [mine], comments: [] }));
    sync({ issues: { filter: [] } });
    tick();
    const there: Answer = ok([{ ...comment(2, "issues/9", 5), html_url: "https://github.com/trustmybot/other/issues/9#issuecomment-2" }]);
    await syncProject(dir, { askFor: () => async (request) => (request.path.endsWith("/issues/2") ? ok(moved) : request.path.startsWith("repos/trustmybot/other/issues/9/comments") ? there : ask(request)) });
    expect(commentIds()).toEqual([2]);
    expect(asked.some((request) => request.path.startsWith("repos/trustmybot/tmb/issues/9"))).toBe(false);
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
    const path = join(withStore((store) => store.folder), "config.toml");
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
    // Nor does the poll after it: the milestones were just read whole.
    expect((await poll(items)).outcome).toMatchObject({ fullPass: false });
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

test("with only labels on, a full pass is not due at every poll", async () => {
  sync({ issues: { enabled: false }, pull_requests: { enabled: false }, milestones: { enabled: false } });
  expect((await poll(world())).outcome).toMatchObject({ ok: true, fullPass: false });
  expect((await poll(world())).outcome).toMatchObject({ ok: true, fullPass: false });
});

test("an issues list cut short keeps a comment the listener's tick cannot place yet", async () => {
  await poll(world({ issues: [issue(1)], comments: [comment(30, "issues/1", 5)] }));
  withStore((store) => store.mirror.putSyncRow({ ...rowOf("issues")!, since: at(9), tag: null }));
  await poll(world({ issues: [issue(3, { created: 2, day: 12 })], comments: [comment(30, "issues/1", 5)], cut: true }), { pageLimit: 1 });
  const before = rowOf("comments")!.since;
  await poll(world({ comments: [comment(8, "issues/8", 8)] }), { lists: ["comments", "review_comments"] });
  expect(rowOf("comments")!.since).toBe(before);
});
