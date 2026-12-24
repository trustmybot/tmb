// A mention of the project's account in what the sync reads: kept on the row of the issue, pull
// request or comment that makes it, and, with `mentioned` in a filter, a reason to take the item.
// A made-up remote that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { takeOutsideChanges } from "../../../src/engine/index.ts";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { MENTION_TAKES_MAX } from "../../../src/syncer/late.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, queryRecord, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { syncRowOf } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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
type Extra = { body?: string; author?: string; state?: "open" | "closed"; day?: number };

const issue = (number: number, extra: Extra = {}) => ({
  node_id: `I_${number}`,
  number,
  title: `issue ${number}`,
  body: extra.body ?? "",
  state: extra.state ?? "open",
  created_at: at(1),
  updated_at: at(extra.day ?? 10),
  html_url: `${URL_BASE}/issues/${number}`,
  user: { login: extra.author ?? "octocat" },
  labels: [],
  assignees: [],
  milestone: null,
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
const comment = (id: number, on: string, extra: Extra = {}) => ({
  node_id: `C_${id}`,
  body: extra.body ?? `comment ${id}`,
  created_at: at(extra.day ?? 12),
  updated_at: at(extra.day ?? 12),
  html_url: `${URL_BASE}/${on}#issuecomment-${id}`,
  user: { login: extra.author ?? "octocat" },
});

type Comment = ReturnType<typeof comment>;
type World = {
  issues: ReturnType<typeof issue>[];
  pulls: ReturnType<typeof pull>[];
  comments: Comment[];
  review: Comment[];
  /** Paths the remote refuses, with a 500. */
  broken: string[];
  /** Paths the remote refuses with a wait of ten minutes. */
  limited: string[];
};
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], review: [], broken: [], limited: [], ...over });

const ok = (body: unknown): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(body) });

function remote(held: World) {
  const graphql: Recording = (request: Request) => {
    const ids = (request.graphql!.variables.ids ?? []) as string[];
    if (!request.graphql!.variables.ids) return ok({ data: { repository: { labels: { nodes: [], pageInfo: { hasNextPage: false } }, issueTypes: { nodes: [] }, issueFields: { nodes: [] }, milestones: { totalCount: 0 } }, node: { commits: { pageInfo: { hasPreviousPage: false }, nodes: [] } } } });
    return ok({
      data: {
        nodes: ids.map((id) =>
          id.startsWith("P_") ? { id, state: "OPEN", reviewDecision: null, closingIssuesReferences: { nodes: [] }, commits: { nodes: [] }, timelineItems: { nodes: [] }, mergedBy: null } : { id, state: "OPEN", timelineItems: { nodes: [] }, parent: null, blockedBy: { nodes: [], pageInfo: { hasNextPage: false } } },
        ),
      },
    });
  };
  const listed = <T extends { updated_at: string }>(list: T[], path: string): T[] => [...list].sort((a, b) => (path.includes("direction=asc") ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
  const own = (request: Request): Answer => {
    if (held.broken.some((part) => request.path.includes(part))) return { sent: true, status: 500, headers: {}, body: "{}" };
    if (held.limited.some((part) => request.path.includes(part))) return { sent: true, status: 429, headers: { "retry-after": "600" }, body: "{}" };
    const [, kind, number, comments] = /\/(issues|pulls)\/(\d+)(\/comments)?/.exec(request.path)!;
    if (comments !== undefined) return ok((kind === "issues" ? held.comments : held.review).filter((each) => new RegExp(`/(issues|pull)/${number}#`).test(each.html_url)));
    // As GitHub does, the issues address answers a pull request's number too, marked as one.
    const asIssue = held.pulls.find((each) => each.number === Number(number));
    const item = kind === "issues" ? (held.issues.find((each) => each.number === Number(number)) ?? (asIssue && { ...asIssue, pull_request: {} })) : asIssue;
    return item === undefined ? { sent: true, status: 404, headers: {}, body: "{}" } : ok(item);
  };
  return recordedAsk([
    ["graphql", graphql],
    ["/issues/comments", () => ok(held.comments)],
    ["/pulls/comments", () => ok(held.review)],
    ["/issues?", (request) => ok(listed(held.issues, request.path))],
    ["/pulls?", (request) => ok(listed(held.pulls, request.path))],
    ["/milestones?", () => ok([])],
    ["/repositories/1/issues", () => ok([])],
    ["/issues/", own],
    ["/pulls/", own],
  ]);
}

async function poll(held: World, options: { lists?: ("comments" | "review_comments")[] } = {}) {
  tick();
  const { ask, asked } = remote(held);
  const [outcome] = await syncProject(dir, { askFor: () => ask, ...options });
  const paths = asked.map((request) => request.path).filter((path) => path !== "graphql");
  return { outcome: outcome!, single: paths.filter((path) => /\/(issues|pulls)\/\d+$/.test(path)), own: paths.filter((path) => /\/(issues|pulls)\/\d+\/comments/.test(path)) };
}
const sync = (value: SyncSettings): void => {
  tick(60_000);
  set("sync", value);
};

/** The `mentioned` of every mirrored row, by remote id. */
const marks = (): Record<string, number> =>
  Object.fromEntries(["issues", "pull_requests", "comments"].flatMap((table) => queryRecord(`SELECT remote_id, mentioned FROM ${table} WHERE remote_id IS NOT NULL`)).map((row) => [row.remote_id, row.mentioned]));
const held = (): string[] => Object.keys(marks()).sort();
const mentionsRow = () => withStore((store) => syncRowOf(store, REMOTE, "mentions"));
const snapshot = () => ["issues", "pull_requests", "comments"].map((table) => queryRecord(`SELECT * FROM ${table} ORDER BY id`));

test("with no account set nothing is marked", async () => {
  await poll(world({ issues: [issue(1, { body: "@zax" })], comments: [comment(11, "issues/1", { body: "@zax" })] }));
  expect(marks()).toEqual({ I_1: 0, C_11: 0 });
});

describe("the mark on the row", () => {
  beforeEach(() => set("account", "zax"));

  test("an issue, a pull request, a comment and a review comment that mention a login are marked, with the row's own link, author and time", async () => {
    await poll(
      world({
        issues: [issue(1, { body: "can @zax look?", author: "ann" }), issue(2)],
        pulls: [pull(5, { body: "cc @Zax", author: "ann" }), pull(6)],
        comments: [comment(11, "issues/2", { body: "@zax please", author: "ann", day: 13 }), comment(12, "issues/2")],
        review: [comment(13, "pull/6", { body: "this line, @zax" })],
      }),
    );
    expect(marks()).toEqual({ I_1: 1, I_2: 0, P_5: 1, P_6: 0, C_11: 1, C_12: 0, C_13: 1 });
    expect(queryRecord("SELECT remote_url, remote_author, remote_updated_at FROM issues WHERE remote_id = 'I_1'")).toEqual([{ remote_url: `${URL_BASE}/issues/1`, remote_author: "ann", remote_updated_at: at(10) }]);
    expect(queryRecord("SELECT url, author, remote_updated_at FROM pull_requests WHERE remote_id = 'P_5'")).toEqual([{ url: `${URL_BASE}/pull/5`, author: "ann", remote_updated_at: at(10) }]);
    expect(queryRecord("SELECT url, remote_author, remote_updated_at FROM comments WHERE remote_id = 'C_11'")).toEqual([{ url: `${URL_BASE}/issues/2#issuecomment-11`, remote_author: "ann", remote_updated_at: at(13) }]);
  });

  test("a login in code, inside a longer name, or written by the account itself is no mention", async () => {
    await poll(
      world({
        issues: [issue(1, { body: "run `ping @zax`" }), issue(2, { body: "thanks @zax-bot and zax@example.com" }), issue(3, { body: "note to self @zax", author: "Zax" }), issue(4, { body: "```\n@zax\n```" })],
        comments: [comment(11, "issues/1", { body: "@zax done", author: "zax" })],
      }),
    );
    expect(marks()).toEqual({ I_1: 0, I_2: 0, I_3: 0, I_4: 0, C_11: 0 });
  });

  test("any login of a list counts", async () => {
    set("account", ["zax", "ann"]);
    await poll(world({ issues: [issue(1, { body: "@ann?" }), issue(2, { body: "@ann?", author: "zax" })] }));
    expect(marks()).toEqual({ I_1: 1, I_2: 0 });
  });

  test("an edit that adds a mention marks the row; one that removes it leaves the mark; a rebuild from the events gives the same rows", async () => {
    const first = world({ issues: [issue(1), issue(2, { body: "@zax" })], pulls: [pull(5, { body: "@zax" })], comments: [comment(11, "issues/1", { body: "@zax" })] });
    await poll(first);
    expect(marks()).toEqual({ I_1: 0, I_2: 1, P_5: 1, C_11: 1 });
    await poll(world({ issues: [issue(1, { body: "now @zax", day: 20 }), issue(2, { body: "gone", day: 20 })], pulls: [pull(5, { body: "gone", day: 20 })], comments: [comment(11, "issues/1", { body: "gone", day: 20 })] }));
    expect(marks()).toEqual({ I_1: 1, I_2: 1, P_5: 1, C_11: 1 });
    expect(queryRecord("SELECT body FROM issues WHERE remote_id = 'I_2'")).toEqual([{ body: "gone" }]);
    const before = snapshot();
    withStore((store) => store.rebuildProjections());
    expect(snapshot()).toEqual(before);
  });
});

describe("what the planner is told", () => {
  beforeEach(() => set("account", "zax"));
  const told = () => withStore((store) => takeOutsideChanges(store)).split("\n").filter((line) => line.startsWith("- "));

  test("a mention the sync reads is named on its item's line once, and not at a later sync", async () => {
    await poll(world({ issues: [issue(1), issue(2)], pulls: [pull(5)] }));
    withStore((store) => takeOutsideChanges(store));
    const mentioning = world({
      issues: [issue(1, { body: "now @zax", day: 20 }), issue(2), issue(3, { body: "new, @zax" })],
      pulls: [pull(5, { body: "now @zax", day: 20 }), pull(6, { body: "new, @zax" })],
      comments: [comment(11, "issues/2", { body: "@zax" })],
    });
    await poll(mentioning);
    const lines = told();
    expect(lines).toHaveLength(5);
    expect(lines.every((line) => line.split("mentions the project's account").length === 2)).toBe(true);
    expect(lines.filter((line) => line.includes("pull request #")).map((line) => /#(\d)/.exec(line)![1])).toEqual(["5", "6"]);
    // The fixture's writers have no role on the remote, so their text is withheld.
    expect(lines.join("\n")).not.toContain("@zax");

    await poll({ ...mentioning, issues: [issue(1, { body: "still @zax", day: 21 }), issue(2), issue(3, { body: "new, @zax" })] });
    expect(told()).toEqual([expect.stringContaining(": body changed, opened by")]);
    await poll(mentioning);
    expect(told().join("\n")).not.toContain("mentions");
  });

  test("an item a comment's mention brings in tells the mention on the comment's line", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    await poll(world({ issues: [issue(1, { body: "@zax" })] }));
    withStore((store) => takeOutsideChanges(store));
    await poll(world({ issues: [issue(1, { body: "@zax" }), issue(2)], comments: [comment(11, "issues/2", { body: "@zax", day: 20 })] }));
    const lines = told();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(": recorded, opened by");
    expect(lines[1]).toContain(": comment added, mentions the project's account, by");
  });
});

describe("mentioned in a filter", () => {
  beforeEach(() => set("account", "zax"));

  test("takes an issue and a pull request whose body mentions the account, and no other", async () => {
    sync({ issues: { filter: ["mentioned"] }, pull_requests: { filter: ["mentioned"] } });
    const { single } = await poll(world({ issues: [issue(1, { body: "@zax" }), issue(2), issue(3, { body: "@zax", author: "zax" })], pulls: [pull(5, { body: "hi @zax" }), pull(6)] }));
    expect(held()).toEqual(["I_1", "P_5"]);
    expect(single).toEqual([]);
  });

  test("a comment that mentions the account on an issue not held brings the issue in with one request, and its comments with it", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    const there = world({ issues: [issue(1), issue(2)], comments: [comment(11, "issues/2", { body: "@zax see this" }), comment(12, "issues/2"), comment(13, "issues/1")] });
    const { single, own } = await poll(there);
    expect(single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(own).toEqual(["repos/trustmybot/tmb/issues/2/comments?per_page=100"]);
    expect(marks()).toEqual({ I_2: 0, C_11: 1, C_12: 0 });
    expect(mentionsRow()!.resume).toBeNull();
    // Held now, so the next poll asks for nothing.
    expect((await poll(there)).single).toEqual([]);
  });

  test("a comment and a review comment bring a pull request in", async () => {
    sync({ pull_requests: { filter: ["mentioned"] } });
    const { single } = await poll(world({ pulls: [pull(5), pull(6), pull(7)], comments: [comment(11, "pull/5", { body: "@zax" })], review: [comment(12, "pull/6", { body: "@zax" }), comment(13, "pull/7")] }));
    expect(single).toEqual(["repos/trustmybot/tmb/pulls/5", "repos/trustmybot/tmb/pulls/6"]);
    expect(marks()).toMatchObject({ P_5: 0, P_6: 0, C_11: 1, C_12: 1 });
    expect(held()).not.toContain("P_7");
  });

  test("the state the setting leaves out still decides", async () => {
    sync({ issues: { state: "open", filter: ["mentioned"] } });
    const { single } = await poll(world({ issues: [issue(2, { state: "closed" })], comments: [comment(11, "issues/2", { body: "@zax" })] }));
    expect(single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(held()).toEqual([]);
    expect(mentionsRow()!.resume).toBeNull();
  });

  test("a filter without mentioned fetches nothing new, and marks what it holds", async () => {
    sync({ issues: { filter: ["authored"] } });
    const { single } = await poll(world({ issues: [issue(1, { author: "zax" }), issue(2, { body: "@zax" })], comments: [comment(11, "issues/2", { body: "@zax" }), comment(12, "issues/1", { body: "@zax" })] }));
    expect(single).toEqual([]);
    expect(marks()).toEqual({ I_1: 0, C_12: 1 });
    expect(mentionsRow()).toBeUndefined();
  });

  test("no filter changes nothing but the column", async () => {
    const { single } = await poll(world({ issues: [issue(1), issue(2)], comments: [comment(11, "issues/2", { body: "@zax" })] }));
    expect(single).toEqual([]);
    expect(marks()).toEqual({ I_1: 0, I_2: 0, C_11: 1 });
    expect(mentionsRow()).toBeUndefined();
  });

  test("a comment by the account itself, or with the login in code, fetches nothing", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    const { single } = await poll(world({ issues: [issue(2), issue(3)], comments: [comment(11, "issues/2", { body: "@zax", author: "zax" }), comment(12, "issues/3", { body: "`@zax`" })] }));
    expect(single).toEqual([]);
    expect(held()).toEqual([]);
  });

  test("a failed ask is made again at the next poll, and a wait the remote asks for is kept", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    const there = world({ issues: [issue(2)], comments: [comment(11, "issues/2", { body: "@zax" })] });
    const failed = await poll({ ...there, broken: ["/issues/2"] });
    expect(failed.outcome).toMatchObject({ ok: true });
    expect(held()).toEqual([]);
    expect(mentionsRow()).toMatchObject({ resume: JSON.stringify([{ kind: "issue", number: 2 }]), waitUntil: null });
    expect(mentionsRow()!.lastError).toContain("issue 2");

    const limited = await poll({ ...there, limited: ["/issues/2"] });
    expect(limited.single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(mentionsRow()!.waitUntil).not.toBeNull();
    // Inside the wait nothing is asked.
    expect((await poll(there)).single).toEqual([]);
    tick(11 * 60_000);
    expect((await poll(there)).single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(marks()).toEqual({ I_2: 0, C_11: 1 });
    expect(mentionsRow()).toMatchObject({ resume: null, lastError: null, waitUntil: null });
  });

  test("an item the remote no longer has is dropped", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    const { single } = await poll(world({ comments: [comment(11, "issues/9", { body: "@zax" })] }));
    expect(single).toEqual(["repos/trustmybot/tmb/issues/9"]);
    expect(mentionsRow()!.resume).toBeNull();
  });

  test("one poll asks a bounded number and the next poll the rest", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    const numbers = Array.from({ length: MENTION_TAKES_MAX + 2 }, (_, n) => n + 2);
    const there = world({ issues: numbers.map((n) => issue(n)), comments: numbers.map((n) => comment(n + 100, `issues/${n}`, { body: "@zax" })) });
    expect((await poll(there)).single).toHaveLength(MENTION_TAKES_MAX);
    expect((await poll(there)).single).toHaveLength(2);
    expect(held().filter((id) => id.startsWith("I_"))).toHaveLength(numbers.length);
  });

  test("a read of the comment lists alone asks for no item; the next whole poll does", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    await poll(world({ issues: [issue(1, { body: "@zax" })] }));
    const there = world({ issues: [issue(1, { body: "@zax" }), issue(2)], comments: [comment(11, "issues/2", { body: "@zax", day: 20 })] });
    expect((await poll(there, { lists: ["comments"] })).single).toEqual([]);
    expect(held()).toEqual(["I_1"]);
    expect((await poll(there)).single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(marks()).toEqual({ I_1: 1, I_2: 0, C_11: 1 });
  });
});
