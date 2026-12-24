// A mention of the project's account in what the sync reads: kept on the row of the issue, pull
// request or comment that makes it, and, with `mentioned` in a filter, a reason to take the item.
// And what the account itself wrote: with `commented` in a filter, its comment or review is one too.
// A made-up remote that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { MENTION_TAKES_MAX } from "../../../src/syncer/late.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, queryRecord, rawPullFields, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";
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
type Extra = { body?: string; author?: string; role?: string; state?: "open" | "closed"; day?: number };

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
const pull = (number: number, extra: Extra = {}) => ({ ...issue(number, extra), ...rawPullFields(number) });
const comment = (id: number, on: string, extra: Extra = {}) => ({
  node_id: `C_${id}`,
  body: extra.body ?? `comment ${id}`,
  created_at: at(extra.day ?? 12),
  updated_at: at(extra.day ?? 12),
  html_url: `${URL_BASE}/${on}#issuecomment-${id}`,
  user: { login: extra.author ?? "octocat" },
  author_association: extra.role ?? "NONE",
});

type Comment = ReturnType<typeof comment>;
type World = {
  issues: ReturnType<typeof issue>[];
  pulls: ReturnType<typeof pull>[];
  comments: Comment[];
  review: Comment[];
  /** The pull requests each login reviewed, by number, as the remote's search gives them. */
  reviewed: Record<string, number[]>;
  /** How many results one page of the search holds. */
  searchPage: number;
  /** Whether the search says it ran out of time before it looked at everything. */
  searchCut: boolean;
  /** Paths the remote refuses, with a 500. */
  broken: string[];
  /** Paths the remote refuses with a wait of ten minutes. */
  limited: string[];
};
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], review: [], reviewed: {}, searchPage: 100, searchCut: false, broken: [], limited: [], ...over });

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
    const refused = refusing(request);
    if (refused !== null) return refused;
    const [, kind, number, comments] = /\/(issues|pulls)\/(\d+)(\/comments)?/.exec(request.path)!;
    if (comments !== undefined) return ok((kind === "issues" ? held.comments : held.review).filter((each) => new RegExp(`/(issues|pull)/${number}#`).test(each.html_url)));
    // As GitHub does, the issues address answers a pull request's number too, marked as one.
    const asIssue = held.pulls.find((each) => each.number === Number(number));
    const item = kind === "issues" ? (held.issues.find((each) => each.number === Number(number)) ?? (asIssue && { ...asIssue, pull_request: {} })) : asIssue;
    return item === undefined ? { sent: true, status: 404, headers: {}, body: "{}" } : ok(item);
  };
  const refusing = (request: Request): Answer | null => {
    if (held.broken.some((part) => request.path.includes(part))) return { sent: true, status: 500, headers: {}, body: "{}" };
    if (held.limited.some((part) => request.path.includes(part))) return { sent: true, status: 429, headers: { "retry-after": "600" }, body: "{}" };
    return null;
  };
  const search = (request: Request): Answer => {
    const refused = refusing(request);
    if (refused !== null) return refused;
    const url = new URL(request.path, "https://api.github.com/");
    const terms = url.searchParams.get("q")!.split(" ");
    const term = (name: string): string | undefined => terms.find((each) => each.startsWith(name))?.slice(name.length);
    if (term("repo:") !== "trustmybot/tmb" || !terms.includes("is:pr")) return { sent: true, status: 422, headers: {}, body: "{}" };
    const found = held.pulls
      .filter((each) => (held.reviewed[term("reviewed-by:")!] ?? []).includes(each.number) && each.updated_at >= (term("updated:>=") ?? "") && (!terms.includes("is:open") || each.state === "open"))
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at));
    const page = Number(url.searchParams.get("page") ?? 1);
    const items = found.slice((page - 1) * held.searchPage, page * held.searchPage);
    url.searchParams.set("page", String(page + 1));
    const headers: Record<string, string> = found.length > page * held.searchPage ? { link: `<${url.href}>; rel="next"` } : {};
    return { sent: true, status: 200, headers, body: JSON.stringify({ total_count: found.length, incomplete_results: held.searchCut, items }) };
  };
  return recordedAsk([
    ["graphql", graphql],
    ["search/issues", search],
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

async function poll(held: World, options: { lists?: ("comments" | "review_comments")[]; pageLimit?: number } = {}) {
  tick();
  const { ask, asked } = remote(held);
  const [outcome] = await syncProject(dir, { askFor: () => ask, ...options });
  const paths = asked.map((request) => request.path).filter((path) => path !== "graphql");
  return { outcome: outcome!, single: paths.filter((path) => /\/(issues|pulls)\/\d+$/.test(path)), own: paths.filter((path) => /\/(issues|pulls)\/\d+\/comments/.test(path)), searches: paths.filter((path) => path.includes("search/")).map((path) => new URL(path, "https://api.github.com/").searchParams.get("q")!) };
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
const reviewedRow = () => withStore((store) => syncRowOf(store, REMOTE, "reviewed"));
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
    expect(mentionsRow()).toMatchObject({ resume: JSON.stringify([{ kind: "issue", number: 2, reasons: ["mentioned"] }]), waitUntil: null });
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

  test("under members a stranger's comment asks for nothing, and a member's brings the item in with every comment, a stranger's too", async () => {
    sync({ preset: "participating", mentions_from: "members" });
    const there = world({
      issues: [issue(2), issue(3)],
      pulls: [pull(5)],
      comments: [comment(11, "issues/2", { body: "@zax" }), comment(12, "issues/3", { body: "@zax", author: "eve" }), comment(13, "issues/3", { body: "@zax", author: "mia", role: "MEMBER" })],
      review: [comment(14, "pull/5", { body: "@zax", role: "CONTRIBUTOR" })],
    });
    expect((await poll(there)).single).toEqual(["repos/trustmybot/tmb/issues/3"]);
    expect(marks()).toEqual({ I_3: 0, C_12: 1, C_13: 1 });
  });

  test("an item kept to ask for remembers that a member mentioned it, so members set meanwhile still takes it", async () => {
    sync({ preset: "participating" });
    const there = world({ issues: [issue(2), issue(3)], comments: [comment(11, "issues/2", { body: "@zax" }), comment(12, "issues/3", { body: "@zax", author: "mia", role: "OWNER" })] });
    await poll({ ...there, broken: ["/issues/2", "/issues/3"] });
    expect(JSON.parse(mentionsRow()!.resume!)).toEqual([{ kind: "issue", number: 2, reasons: ["mentioned"] }, { kind: "issue", number: 3, reasons: ["mentioned"], member: true }]);
    sync({ mentions_from: "members", preset: "participating" });
    await poll(there);
    expect(held()).toEqual(["C_12", "I_3"]);
    expect(mentionsRow()!.resume).toBeNull();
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

describe("commented in a filter", () => {
  const ISSUE = "repos/trustmybot/tmb/issues";
  const PULL = "repos/trustmybot/tmb/pulls";
  const mine = (id: number, on: string, extra: Extra = {}) => comment(id, on, { author: "Zax", body: "I can take this", ...extra });
  const both: SyncSettings = { issues: { filter: ["commented"] }, pull_requests: { filter: ["commented"] } };
  beforeEach(() => set("account", "zax"));

  test("the account's comment on an issue nobody else tied to it brings it in with its earlier comments, by one request, and a later reply too; a stranger's brings nothing", async () => {
    sync(both);
    const issues = [issue(1), issue(2)];
    const comments = [comment(11, "issues/2", { day: 11 }), mine(12, "issues/2"), comment(13, "issues/1", { body: "me too" })];
    const { single, own, searches } = await poll(world({ issues, comments }));
    expect({ single, own, searches }).toEqual({ single: [`${ISSUE}/2`], own: [`${ISSUE}/2/comments?per_page=100`], searches: [] });
    expect(held()).toEqual(["C_11", "C_12", "I_2"]);

    const reply = comment(14, "issues/2", { body: "yes, please do", author: "mia", role: "MEMBER", day: 20 });
    expect((await poll(world({ issues, comments: [...comments, reply] }))).single).toEqual([]);
    expect(held()).toEqual(["C_11", "C_12", "C_14", "I_2"]);
  });

  test("a comment on a pull request, one on a line of its change and a review with only a verdict each bring it in", async () => {
    sync(both);
    const { single, searches } = await poll(world({ pulls: [pull(5), pull(6), pull(7), pull(8)], comments: [mine(11, "pull/5")], review: [mine(12, "pull/6"), comment(13, "pull/8")], reviewed: { zax: [6, 7] } }));
    expect(single.sort()).toEqual([`${PULL}/5`, `${PULL}/6`, `${PULL}/7`]);
    expect(searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax"]);
    expect(held()).toEqual(["C_11", "C_12", "P_5", "P_6", "P_7"]);
  });

  test("any login of a list counts, each searched for by itself", async () => {
    set("account", ["zax", "ann"]);
    sync(both);
    const { searches } = await poll(world({ issues: [issue(1), issue(2), issue(3)], pulls: [pull(5), pull(6), pull(7)], comments: [mine(11, "issues/1"), mine(12, "issues/2", { author: "ann" })], reviewed: { zax: [5], ann: [6], eve: [7] } }));
    expect(searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax", "repo:trustmybot/tmb is:pr reviewed-by:ann"]);
    expect(held().filter((id) => !id.startsWith("C_"))).toEqual(["I_1", "I_2", "P_5", "P_6"]);
  });

  test("mentions_from does not touch it, and each kind's own filter decides", async () => {
    sync({ mentions_from: "members", issues: { filter: ["commented"] }, pull_requests: { filter: ["mentioned"] } });
    const { single, searches } = await poll(world({ issues: [issue(1), issue(2)], pulls: [pull(5)], comments: [mine(11, "issues/1"), comment(12, "issues/2", { body: "@zax" }), mine(13, "pull/5")], reviewed: { zax: [5] } }));
    expect({ single, searches }).toEqual({ single: [`${ISSUE}/1`], searches: [] });
    expect(held()).toEqual(["C_11", "I_1"]);
  });

  test("an item owed for two reasons comes in while either counts; one owed by a mention alone that no longer counts does not", async () => {
    sync({ preset: "participating" });
    const there = world({ issues: [issue(2), issue(3)], comments: [comment(11, "issues/2", { body: "@zax" }), mine(12, "issues/2"), comment(13, "issues/3", { body: "@zax" })] });
    await poll({ ...there, broken: ["/issues/2", "/issues/3"] });
    expect(JSON.parse(mentionsRow()!.resume!)).toEqual([{ kind: "issue", number: 2, reasons: ["mentioned", "commented"] }, { kind: "issue", number: 3, reasons: ["mentioned"] }]);
    expect(mentionsRow()!.lastError).toContain("the issue 3 a comment mentions the account on");
    sync({ mentions_from: "members", preset: "participating" });
    await poll(there);
    expect(held()).toEqual(["C_11", "C_12", "I_2"]);
    expect(mentionsRow()!.resume).toBeNull();
  });

  test("an entry an older tmb kept, with no reason, is a mention", async () => {
    sync(both);
    const there = world({ issues: [issue(2), issue(3)] });
    const keep = (entries: object[]) => withStore((store) => store.mirror.putSyncRow({ ...emptySyncRow(REMOTE, "mentions"), resume: JSON.stringify(entries) }));
    keep([{ kind: "issue", number: 2 }, { kind: "issue", number: 3, reasons: ["commented"] }]);
    await poll(there);
    expect(held()).toEqual(["I_3"]);
    sync({ issues: { filter: ["mentioned"] } });
    keep([{ kind: "issue", number: 2 }]);
    await poll(there);
    expect(held()).toEqual(["I_2", "I_3"]);
  });

  test("state decides: a closed issue and a closed pull request the account wrote on stay out under open, and the search asks for open ones alone", async () => {
    sync({ issues: { state: "open", filter: ["commented"] }, pull_requests: { state: "open", filter: ["commented"] } });
    const there = world({ issues: [issue(1, { state: "closed" })], pulls: [pull(5, { state: "closed" }), pull(6, { state: "closed" })], comments: [mine(11, "issues/1"), mine(12, "pull/5"), comment(13, "issues/1", { day: 20 })], reviewed: { zax: [6] } });
    const { single, searches } = await poll(there);
    expect(single).toEqual([`${ISSUE}/1`, `${PULL}/5`]);
    expect(searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax is:open"]);
    expect(held()).toEqual([]);
    expect(mentionsRow()!.resume).toBeNull();
    expect((await poll(there)).single).toEqual([]);
  });

  test.each([
    ["a kind that is off", { issues: { enabled: false, filter: ["commented"] }, pull_requests: { enabled: false, filter: ["commented"] } }],
    ["ignore", { preset: "ignore" }],
    ["a filter without it", { issues: { filter: ["mentioned"] }, pull_requests: { filter: ["authored"] } }],
  ] as [string, SyncSettings][])("%s takes nothing by it and asks for nothing", async (_, value) => {
    sync(value);
    const { single, searches } = await poll(world({ issues: [issue(1)], pulls: [pull(5), pull(6)], comments: [mine(11, "issues/1"), mine(12, "pull/5")], reviewed: { zax: [6] } }));
    expect({ single, searches, held: held(), row: reviewedRow() }).toEqual({ single: [], searches: [], held: [], row: undefined });
  });

  test("the search is made only when the list held a pull request the record lacks, and reads on from a little before the last one", async () => {
    sync(both);
    const reviewed = { zax: [5, 6] };
    expect((await poll(world({ pulls: [pull(5)], reviewed }))).searches).toHaveLength(1);
    // Nothing new, then a held one that changed: no search.
    expect((await poll(world({ pulls: [pull(5)], reviewed }))).searches).toEqual([]);
    const changed = pull(5, { day: 20 });
    expect((await poll(world({ pulls: [changed], reviewed }))).searches).toEqual([]);
    const from = new Date(Date.parse(reviewedRow()!.since!) - 10 * 60_000).toISOString().replace(/\.\d+Z/, "Z");
    const fresh = { ...pull(6), updated_at: new Date(clock).toISOString() };
    expect((await poll(world({ pulls: [changed, fresh], reviewed }))).searches).toEqual([`repo:trustmybot/tmb is:pr reviewed-by:zax updated:>=${from}`]);
    expect(held()).toEqual(["P_5", "P_6"]);
  });

  test("a refused search stops nothing else, is said on its row and is made again at the next poll, though no pull request came", async () => {
    sync(both);
    const there = world({ issues: [issue(1)], pulls: [pull(5)], comments: [mine(11, "issues/1")], reviewed: { zax: [5] } });
    const failed = await poll({ ...there, broken: ["search/"] });
    expect(failed.outcome).toMatchObject({ ok: true });
    expect(held()).toEqual(["C_11", "I_1"]);
    expect(reviewedRow()!.lastError).toContain("the pull requests zax reviewed");

    expect((await poll({ ...there, limited: ["search/"] })).searches).toHaveLength(1);
    expect(reviewedRow()!.waitUntil).not.toBeNull();
    expect((await poll(there)).searches).toEqual([]);
    tick(11 * 60_000);
    expect((await poll(there)).searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax"]);
    expect(held()).toEqual(["C_11", "I_1", "P_5"]);
    expect(reviewedRow()).toMatchObject({ resume: null, lastError: null, waitUntil: null });
    expect((await poll(there)).searches).toEqual([]);
  });

  test("a search cut short at the poll's page limit keeps what it found and goes on from there at the next poll", async () => {
    sync(both);
    const there = world({ pulls: [pull(5, { day: 5 }), pull(6, { day: 6 }), pull(7, { day: 7 })], reviewed: { zax: [5, 6, 7] }, searchPage: 2 });
    await poll(there, { pageLimit: 1 });
    expect(held()).toEqual(["P_5", "P_6"]);
    expect(JSON.parse(reviewedRow()!.resume!)).toEqual([{ login: "zax", from: at(6) }]);
    expect((await poll(there, { pageLimit: 1 })).searches).toEqual([`repo:trustmybot/tmb is:pr reviewed-by:zax updated:>=${at(6)}`]);
    expect(held()).toEqual(["P_5", "P_6", "P_7"]);
    expect(reviewedRow()!.resume).toBeNull();
  });

  test("a search the remote did not finish keeps what it found, and is made again from the same place", async () => {
    sync(both);
    const there = world({ pulls: [pull(5), pull(6, { day: 11 })], reviewed: { zax: [6] } });
    await poll({ ...there, searchCut: true });
    expect(held()).toEqual(["P_6"]);
    expect(reviewedRow()).toMatchObject({ resume: JSON.stringify([{ login: "zax", from: null }]), lastError: expect.stringContaining("ran out of time") });
    await poll({ ...there, reviewed: { zax: [5, 6] } });
    expect(held()).toEqual(["P_5", "P_6"]);
    expect(reviewedRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("a filter that no longer takes it drops the search still owed", async () => {
    sync(both);
    const there = world({ pulls: [pull(5)], reviewed: { zax: [5] } });
    await poll({ ...there, broken: ["search/"] });
    sync({ issues: { filter: ["commented"] }, pull_requests: { filter: ["authored"] } });
    expect((await poll(there)).searches).toEqual([]);
    expect(reviewedRow()).toMatchObject({ resume: null, lastError: null });
  });

  test("a project on participating before the update gets earlier threads by one whole read, with no change to its file", async () => {
    sync({ preset: "participating" });
    const there = world({ issues: [issue(1), issue(2)], pulls: [pull(5)], comments: [comment(11, "issues/2", { day: 11 }), mine(12, "issues/2")], reviewed: { zax: [5] } });
    // As the tmb before kept it: the lists read past these items, and filters without the value.
    await poll({ ...there, comments: [], reviewed: {} });
    withStore((store) => {
      const row = syncRowOf(store, REMOTE, "settings")!;
      const kept = JSON.parse(row.resume!);
      for (const kind of ["issues", "pull_requests"]) kept.sync[kind].filter = kept.sync[kind].filter.filter((value: string) => value !== "commented");
      store.mirror.putSyncRow({ ...row, resume: JSON.stringify(kept) });
      store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, "comments")!, since: at(20) });
    });
    expect(held()).toEqual([]);
    expect(await poll(there)).toMatchObject({ outcome: { fullPass: true }, searches: ["repo:trustmybot/tmb is:pr reviewed-by:zax"] });
    expect(held()).toEqual(["C_11", "C_12", "I_2", "P_5"]);
    expect(await poll(there)).toMatchObject({ outcome: { fullPass: false }, single: [], searches: [] });
  });

  test("what a comment ties to the account now is asked for before an older backlog", async () => {
    sync(both);
    const old = Array.from({ length: MENTION_TAKES_MAX + 1 }, (_, n) => n + 100);
    const issues = [...old, 2].map((n) => issue(n));
    const comments = [...old.map((n) => mine(n, `issues/${n}`)), comment(13, "issues/2", { day: 15 })];
    await poll(world({ issues, comments, broken: old.map((n) => `/issues/${n}`) }));
    const { single } = await poll(world({ issues, comments: [...comments, mine(12, "issues/2", { day: 20 })] }));
    expect(single[0]).toBe(`${ISSUE}/2`);
  });
});
