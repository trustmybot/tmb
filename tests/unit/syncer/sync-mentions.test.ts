// A mention of the project's account in what the sync reads: kept on the row of the issue, pull
// request or comment that makes it, and, with `mentioned` in a filter, a reason to take the item.
// A mention of a team the account is in, and a review asked of one, count too (trustmybot/tmb#1042).
// And what the account itself wrote: with `commented` in a filter, its comment or review is one too.
// A made-up remote that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { MENTION_TAKES_MAX } from "../../../src/syncer/late.ts";
import { readReviewed, type ReviewedAnswer, type SearchPlace } from "../../../src/syncer/reader.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { dir, emptySyncRow, queryRecord, rawPullFields, type Recording, recordedAsk, REMOTE, set, setUpEachTest, withStore } from "./sync-fixtures.ts";
import { syncRowOf } from "../../lib/record.ts";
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

const UNKNOWN_LOGIN = "The listed users cannot be searched either because the users do not exist or you do not have permission to view the users.";

type Comment = ReturnType<typeof comment>;
type World = {
  issues: (Omit<ReturnType<typeof issue>, "assignees"> & { assignees: { login: string }[] })[];
  pulls: (Omit<ReturnType<typeof pull>, "requested_reviewers"> & { requested_reviewers: { login: string }[]; requested_teams?: { slug: string }[] })[];
  comments: Comment[];
  review: Comment[];
  /** The pull requests each login reviewed, by number, as the remote's search gives them. */
  reviewed: Record<string, number[]>;
  /** How many results one page of the search holds. */
  searchPage: number;
  /** How many issues one page of their list holds; all when null. */
  issuePage: number | null;
  /** Whether the search says it ran out of time before it looked at everything. */
  searchCut: boolean;
  /** The teams of the repo's owner each login is in; null when the owner is a person, and a text when the remote refuses with that error. */
  teams: Record<string, string[]> | null | string;
  /** The logins the remote does not know, whose search it refuses with a 422. */
  unknown: string[];
  /** Paths the remote refuses, with a 500. */
  broken: string[];
  /** Paths the remote refuses with a wait of ten minutes. */
  limited: string[];
};
const world = (over: Partial<World> = {}): World => ({ issues: [], pulls: [], comments: [], review: [], reviewed: {}, searchPage: 100, issuePage: null, searchCut: false, teams: {}, unknown: [], broken: [], limited: [], ...over });

/** As GitHub answers it, each login under the alias the query gives it. */
function teamsAnswer(teams: World["teams"], request: Request): Answer {
  if (teams === null) return ok({ data: { organization: null }, errors: [{ type: "NOT_FOUND", path: ["organization"], message: "Could not resolve to an Organization with the login of 'octo'." }] });
  if (typeof teams === "string") return ok({ data: { organization: null }, errors: [{ type: "INSUFFICIENT_SCOPES", path: ["organization"], message: teams }] });
  const { query, variables } = request.graphql!;
  const lists = [...query.matchAll(/(\w+): teams\(first: 100, userLogins: \[\$(\w+)\]\) \{ nodes \{ slug \} \}/g)].map(([, alias, name]) => [alias, { nodes: (teams[String(variables[name!])] ?? []).map((slug) => ({ slug })) }]);
  return ok({ data: { organization: Object.fromEntries(lists) } });
}

function remote(held: World) {
  const graphql: Recording = (request: Request) => {
    if (request.graphql!.query.includes("teams(")) return teamsAnswer(held.teams, request);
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
  const issuesPage = (request: Request, size: number): Answer => {
    const url = new URL(request.path, "https://api.github.com/");
    const found = listed(held.issues, request.path).filter((each) => each.updated_at >= (url.searchParams.get("since") ?? ""));
    const page = Number(url.searchParams.get("page") ?? 1);
    url.searchParams.set("page", String(page + 1));
    const headers: Record<string, string> = found.length > page * size ? { link: `<${url.href}>; rel="next"` } : {};
    return { sent: true, status: 200, headers, body: JSON.stringify(found.slice((page - 1) * size, page * size)) };
  };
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
    if (held.unknown.includes(term("reviewed-by:")!)) return { sent: true, status: 422, headers: {}, body: JSON.stringify({ message: UNKNOWN_LOGIN }) };
    const within = /^(\S+)\.\.\1$/.exec(terms.find((each) => /^updated:[^>]/.test(each))?.slice("updated:".length) ?? "")?.[1];
    const order = url.searchParams.get("sort") === "created" ? "created_at" : "updated_at";
    const found = held.pulls
      .filter((each) => (held.reviewed[term("reviewed-by:")!] ?? []).includes(each.number) && each.updated_at >= (term("updated:>=") ?? "") && (within === undefined || each.updated_at === within) && each.created_at >= (term("created:>=") ?? "") && (!terms.includes("is:open") || each.state === "open"))
      .sort((a, b) => a[order].localeCompare(b[order]));
    const page = Number(url.searchParams.get("page") ?? 1);
    // As GitHub does, a search gives its first thousand results alone.
    if ((page - 1) * held.searchPage >= 1000) return { sent: true, status: 422, headers: {}, body: "{}" };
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
    ["/issues?", (request) => (held.issuePage === null ? ok(listed(held.issues, request.path)) : issuesPage(request, held.issuePage))],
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
  const teamAsks = asked.filter((request) => request.graphql?.query.includes("teams(") === true).map((request) => request.graphql!.variables);
  return { outcome: outcome!, teamAsks, single: paths.filter((path) => /\/(issues|pulls)\/\d+$/.test(path)), own: paths.filter((path) => /\/(issues|pulls)\/\d+\/comments/.test(path)), searches: paths.filter((path) => path.includes("search/")).map((path) => new URL(path, "https://api.github.com/").searchParams.get("q")!) };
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

  test("a read of the comment lists alone asks for the item too, as a poll does; the next poll asks no more", async () => {
    sync({ issues: { filter: ["mentioned"] } });
    await poll(world({ issues: [issue(1, { body: "@zax" })] }));
    const there = world({ issues: [issue(1, { body: "@zax" }), issue(2)], comments: [comment(11, "issues/2", { body: "@zax", day: 20 })] });
    expect((await poll(there, { lists: ["comments"] })).single).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(marks()).toEqual({ I_1: 1, I_2: 0, C_11: 1 });
    expect((await poll(there)).single).toEqual([]);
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

  test("a search cut short while every result has the same second goes on at the next poll, and ends", async () => {
    sync(both);
    const there = world({ pulls: [5, 6, 7].map((n) => pull(n)), reviewed: { zax: [5, 6, 7] }, searchPage: 1 });
    await poll(there, { pageLimit: 1 });
    expect(held()).toEqual(["P_5"]);
    await poll(there, { pageLimit: 1 });
    expect(held()).toEqual(["P_5", "P_6", "P_7"]);
    expect(reviewedRow()!.resume).toBeNull();
    expect((await poll(there, { pageLimit: 1 })).searches).toEqual([]);
  });

  test("more reviews changed in one second than a search gives are read by when they were opened, then the search goes on after that second", async () => {
    const opened = (n: number): string => new Date(Date.parse(at(1)) + n * 1000).toISOString().replace(".000Z", "Z");
    const pulls = [...Array.from({ length: 2100 }, (_, n) => ({ ...pull(n + 1), created_at: opened(n) })), pull(3000, { day: 11 })];
    const { ask } = remote(world({ pulls, reviewed: { zax: pulls.map((each) => each.number) } }));
    const found = new Set<number>();
    let left: SearchPlace | null = { since: null };
    for (let searches = 0; left !== null; searches += 1) {
      expect(searches).toBeLessThan(10);
      const answer: ReviewedAnswer = await readReviewed({ repo: { host: "github.com", owner: "trustmybot", name: "tmb" }, ask, login: "zax", state: "all", now: new Date(clock), ...left });
      expect(answer.refusal).toBeNull();
      for (const number of answer.numbers) found.add(number);
      left = answer.left;
    }
    expect(found.size).toBe(2101);
  });

  test("more than a search gives, changed and opened in one second, does not hold the search there for ever", async () => {
    const pulls = [...Array.from({ length: 1001 }, (_, n) => pull(n + 1)), pull(3000, { day: 11 })];
    const { ask } = remote(world({ pulls, reviewed: { zax: pulls.map((each) => each.number) } }));
    const found = new Set<number>();
    let left: SearchPlace | null = { since: null };
    for (let searches = 0; left !== null; searches += 1) {
      expect(searches).toBeLessThan(10);
      const answer: ReviewedAnswer = await readReviewed({ repo: { host: "github.com", owner: "trustmybot", name: "tmb" }, ask, login: "zax", state: "all", now: new Date(clock), ...left });
      for (const number of answer.numbers) found.add(number);
      left = answer.left;
    }
    expect(found.has(3000)).toBe(true);
  });

  test("a place inside one second is kept on the row, and a whole read's search drops it", async () => {
    sync(both);
    const there = world({ pulls: [pull(5)], reviewed: { zax: [5] } });
    await poll(there);
    const keep = () => withStore((store) => store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, "reviewed")!, resume: JSON.stringify([{ login: "zax", from: at(10), created: at(1) }]) }));
    keep();
    const ofSecond = `repo:trustmybot/tmb is:pr reviewed-by:zax updated:${at(10)}..${at(10)} created:>=${at(1)}`;
    // The search of that second ends, and the next goes on after it.
    expect((await poll(there)).searches).toEqual([ofSecond]);
    expect((await poll(there)).searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax updated:>=2026-11-10T00:00:01Z"]);
    expect(reviewedRow()!.resume).toBeNull();
    keep();
    tick(FULL);
    expect((await poll({ ...there, pulls: [pull(5), pull(6)] })).searches).toEqual(["repo:trustmybot/tmb is:pr reviewed-by:zax"]);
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

  describe("a search the remote refuses for good", () => {
    const there = (over: Partial<World> = {}) => world({ pulls: [pull(5)], reviewed: { zax: [5] }, unknown: ["ghost"], ...over });
    const GHOST = "repo:trustmybot/tmb is:pr reviewed-by:ghost";
    beforeEach(() => {
      set("account", ["ghost", "zax"]);
      sync(both);
    });

    test("is not asked again at the next polls, its reason stays on the row, and the other login's searches go on", async () => {
      expect((await poll(there())).searches).toEqual([GHOST, "repo:trustmybot/tmb is:pr reviewed-by:zax"]);
      expect(held()).toEqual(["P_5"]);
      expect(reviewedRow()!.lastError).toContain(UNKNOWN_LOGIN);
      expect((await poll(there())).searches).toEqual([]);
      const { searches } = await poll(there({ pulls: [pull(5), { ...pull(6), updated_at: new Date(clock).toISOString() }], reviewed: { zax: [5, 6] } }));
      expect(searches).toEqual([expect.stringContaining("reviewed-by:zax updated:>=")]);
      expect(held()).toEqual(["P_5", "P_6"]);
      expect(reviewedRow()!.lastError).toContain(UNKNOWN_LOGIN);
    });

    test("is asked again at the next full pass, and once the account changes", async () => {
      await poll(there());
      tick(FULL);
      expect(await poll(there())).toMatchObject({ outcome: { fullPass: true }, searches: [GHOST] });
      expect((await poll(there())).searches).toEqual([]);
      set("account", ["ghost"]);
      expect((await poll(there())).searches).toEqual([GHOST]);
      expect((await poll(there())).searches).toEqual([]);
      set("account", ["zax"]);
      await poll(there());
      expect(reviewedRow()).toMatchObject({ resume: null, lastError: null });
    });
  });
});

describe("the teams the account is in", () => {
  const ISSUE = "repos/trustmybot/tmb/issues";
  const PULL = "repos/trustmybot/tmb/pulls";
  const CORE = "@trustmybot/core";
  const SCOPE = "Your token has not been granted the required scopes to execute this query.";
  const askedOf = (number: number, teams: string[], logins: string[] = [], extra: Extra = {}) => ({ ...pull(number, extra), requested_teams: teams.map((slug) => ({ slug })), requested_reviewers: logins.map((login) => ({ login })) });
  const teamsRow = () => withStore((store) => syncRowOf(store, REMOTE, "teams"));
  const hour = () => tick(61 * 60_000);
  /** The `mentioned_teams` of every mirrored row that has one, by remote id. */
  const teamMarks = (): Record<string, string> =>
    Object.fromEntries(["issues", "pull_requests", "comments"].flatMap((table) => queryRecord(`SELECT remote_id, mentioned_teams FROM ${table} WHERE mentioned_teams IS NOT NULL`)).map((row) => [row.remote_id, row.mentioned_teams]));
  /** A first poll of an empty repo reads the teams, as every poll after an update once does. */
  const known = (teams: World["teams"] = { zax: ["core"] }) => poll(world({ teams }));
  const only = (filter: "review-requested" | "team-mentioned"): SyncSettings => ({ ...(filter === "team-mentioned" ? { issues: { filter: [filter] } } : { issues: { filter: ["authored"] } }), pull_requests: { filter: [filter] } });
  beforeEach(() => set("account", "zax"));

  test("review-requested takes a pull request whose review is asked of the account's team, and not one asked of another team or no longer of it", async () => {
    sync(only("review-requested"));
    await known();
    const teams = { zax: ["core"] };
    await poll(world({ teams, pulls: [askedOf(5, ["core"]), askedOf(6, ["docs"]), askedOf(7, ["docs", "core"]), askedOf(8, [], ["eve"]), askedOf(9, [], ["Zax"])] }));
    expect(held()).toEqual(["P_5", "P_7", "P_9"]);
    // Moved from the team to a person: the held row follows, and it stays held.
    await poll(world({ teams, pulls: [askedOf(5, [], ["eve"], { day: 20 })] }));
    expect(queryRecord("SELECT requested_teams, requested_reviewers FROM pull_requests WHERE remote_id = 'P_5'")).toEqual([{ requested_teams: "[]", requested_reviewers: '["eve"]' }]);
  });

  test.each([["participating", { preset: "participating" }], ["team-mentioned alone", only("team-mentioned")]] as [string, SyncSettings][])("a team named in an item's own text or in a comment on it brings it in under %s, and its mark says which team", async (_, value) => {
    sync(value);
    await known({ zax: ["core", "plugin"] });
    const { single } = await poll(
      world({
        teams: { zax: ["core", "plugin"] },
        issues: [issue(1, { body: `cc ${CORE}` }), issue(2), issue(3, { body: "cc @trustmybot/docs" }), issue(4, { body: "@TrustMyBot/Plugin and @trustmybot/core." })],
        pulls: [pull(5, { body: `${CORE}, please` }), pull(6), pull(7)],
        comments: [comment(11, "issues/2", { body: `hey ${CORE}` }), comment(12, "issues/3", { body: "@trustmybot/docs" }), comment(13, "pull/6", { body: CORE })],
        review: [comment(14, "pull/7", { body: `this line, ${CORE}` })],
      }),
    );
    expect(single.sort()).toEqual([`${ISSUE}/2`, `${PULL}/6`, `${PULL}/7`]);
    expect(held()).toEqual(["C_11", "C_13", "C_14", "I_1", "I_2", "I_4", "P_5", "P_6", "P_7"]);
    expect(teamMarks()).toEqual({ I_1: '["core"]', I_4: '["plugin","core"]', P_5: '["core"]', C_11: '["core"]', C_13: '["core"]', C_14: '["core"]' });
    expect(Object.values(marks()).every((mark) => mark === 0)).toBe(true);
  });

  test("the same slug under another owner, a longer slug, code, and the account's own post are no mention", async () => {
    sync(only("team-mentioned"));
    await known();
    const bodies = ["@acme/core", "@trustmybot/core-extra", "run `ping @trustmybot/core`", "```\n@trustmybot/core\n```", "@trustmybot/core/tree", "a@trustmybot/core", "trustmybot/core"];
    const there = world({
      teams: { zax: ["core"] },
      issues: [...bodies.map((body, n) => issue(n + 1, { body })), issue(20, { body: CORE, author: "Zax" }), issue(21)],
      comments: [...bodies.map((body, n) => comment(n + 31, "issues/21", { body })), comment(50, "issues/21", { body: CORE, author: "zax" })],
    });
    expect((await poll(there)).single).toEqual([]);
    expect(held()).toEqual([]);
    expect(teamMarks()).toEqual({});
  });

  test("two logins in different teams: each one's count, kept apart, by one ask", async () => {
    set("account", ["zax", "ann"]);
    sync({ preset: "participating" });
    const teams = { zax: ["core"], ann: ["docs"], eve: ["ops"] };
    expect((await known(teams)).teamAsks).toEqual([{ owner: "trustmybot", login0: "zax", login1: "ann" }]);
    expect(JSON.parse(teamsRow()!.resume!).teams).toEqual({ zax: ["core"], ann: ["docs"] });
    const there = world({ teams, issues: [issue(1, { body: CORE }), issue(2, { body: "@trustmybot/docs" }), issue(3, { body: "@trustmybot/ops" })], pulls: [askedOf(5, ["docs"])] });
    await poll(there);
    expect(held()).toEqual(["I_1", "I_2", "P_5"]);
    // A login the account no longer names takes its teams with it.
    set("account", "zax");
    await poll(world({ ...there, issues: [...there.issues, issue(4, { body: "@trustmybot/docs", day: 20 })] }));
    expect(held()).toEqual(["I_1", "I_2", "P_5"]);
  });

  test("mentions_from members leaves a stranger's mention of the team out, in the item's text and in a comment, and state decides", async () => {
    sync({ preset: "participating", mentions_from: "members" });
    await known();
    const mine = (number: number, role: string) => ({ ...issue(number, { body: CORE, author: "mia" }), author_association: role });
    await poll(
      world({
        teams: { zax: ["core"] },
        issues: [mine(1, "NONE"), mine(2, "MEMBER"), issue(3), issue(4), issue(6, { state: "closed", body: CORE })],
        comments: [comment(11, "issues/3", { body: CORE, author: "eve" }), comment(12, "issues/4", { body: CORE, author: "mia", role: "MEMBER" })],
      }),
    );
    expect(held()).toEqual(["C_12", "I_2", "I_4"]);
  });

  test("an item kept to ask for keeps why, and that a member mentioned the team, for members set meanwhile", async () => {
    sync({ preset: "participating" });
    await known();
    const there = world({ teams: { zax: ["core"] }, issues: [issue(2), issue(3)], comments: [comment(11, "issues/2", { body: `@zax ${CORE}` }), comment(12, "issues/3", { body: CORE, author: "mia", role: "OWNER" })] });
    await poll({ ...there, broken: ["/issues/2", "/issues/3"] });
    expect(JSON.parse(mentionsRow()!.resume!)).toEqual([{ kind: "issue", number: 2, reasons: ["mentioned", "team-mentioned"] }, { kind: "issue", number: 3, reasons: ["team-mentioned"], teamMember: true }]);
    expect(mentionsRow()!.lastError).toContain("the issue 3 a comment mentions a team of the account on");
    sync({ mentions_from: "members", preset: "participating" });
    await poll(there);
    expect(held()).toEqual(["C_12", "I_3"]);
  });

  test("a held post edited to add the mention is marked, one team after another, and an edit that removes it leaves the mark; a rebuild gives the same", async () => {
    sync({ issues: { filter: ["authored", "team-mentioned"] } });
    const teams = { zax: ["core", "docs"] };
    await known(teams);
    const mine = (body: string, day: number) => world({ teams, issues: [issue(1, { author: "zax" })], comments: [comment(11, "issues/1", { body, day })] });
    await poll(mine("look", 12));
    expect(teamMarks()).toEqual({});
    await poll(mine("look @trustmybot/docs", 13));
    expect(teamMarks()).toEqual({ C_11: '["docs"]' });
    await poll(mine(`look ${CORE} and @trustmybot/docs`, 14));
    expect(teamMarks()).toEqual({ C_11: '["docs","core"]' });
    await poll(mine("gone", 15));
    expect(teamMarks()).toEqual({ C_11: '["docs","core"]' });
    const before = snapshot();
    withStore((store) => store.rebuildProjections());
    expect(snapshot()).toEqual(before);
  });

  test("the first poll reads the teams with its whole read, and a team newly joined starts another; one left starts none", async () => {
    sync({ preset: "participating" });
    const there = (teams: World["teams"]) => world({ teams, issues: [issue(1), issue(2)], pulls: [askedOf(5, ["core"]), askedOf(6, ["docs"])], comments: [comment(11, "issues/2", { body: CORE })] });
    expect((await poll(there({ zax: ["core"] }))).outcome).toMatchObject({ fullPass: true });
    expect(held()).toEqual(["C_11", "I_2", "P_5"]);
    expect((await poll(there({ zax: ["core"] }))).outcome).toMatchObject({ fullPass: false });

    hour();
    expect((await poll(there({ zax: ["core", "docs"] }))).outcome).toMatchObject({ fullPass: false });
    expect((await poll(there({ zax: ["core", "docs"] }))).outcome).toMatchObject({ fullPass: true });
    expect(held()).toEqual(["C_11", "I_2", "P_5", "P_6"]);

    hour();
    await poll(there({ zax: ["docs"] }));
    expect((await poll(there({ zax: ["docs"] }))).outcome).toMatchObject({ fullPass: false });
  });

  /** As the tmb before the teams kept it: the lists read past every item, filters without the new values, no teams. */
  const asBefore = (without: string[]) =>
    withStore((store) => {
      const row = syncRowOf(store, REMOTE, "settings")!;
      const kept = JSON.parse(row.resume!);
      for (const kind of ["issues", "pull_requests"]) kept.sync[kind].filter = kept.sync[kind].filter.filter((value: string) => !without.includes(value));
      delete kept.teams;
      store.mirror.putSyncRow({ ...row, since: null, resume: JSON.stringify(kept) });
      store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, "teams")!, resume: null });
    });

  test("a project on participating from before the teams makes one whole read after the update, which counts them", async () => {
    sync({ preset: "participating" });
    const there = world({ teams: { zax: ["core"] }, issues: [issue(1), issue(2)], pulls: [askedOf(5, ["core"])], comments: [comment(11, "issues/2", { body: CORE })] });
    await poll({ ...there, teams: {} });
    asBefore(["commented", "team-mentioned"]);
    const reads = [];
    for (let polls = 0; polls < 3; polls += 1) reads.push((await poll(there)).outcome);
    expect(reads).toMatchObject([{ fullPass: true }, { fullPass: false }, { fullPass: false }]);
    expect(held()).toEqual(["C_11", "I_2", "P_5"]);
  });

  test("with no answer from the lists the teams are not asked for, so they keep their turn", async () => {
    sync({ preset: "participating" });
    tick();
    let teamAsks = 0;
    const offline = async (request: Request): Promise<Answer> => {
      if (request.graphql !== undefined) teamAsks += 1;
      return { sent: false, why: "no_network", said: "offline" };
    };
    expect(await syncProject(dir, { askFor: () => offline })).toMatchObject([{ ok: false }]);
    expect(teamAsks).toBe(0);
    expect(teamsRow()).toBeUndefined();
  });

  test("the teams are asked for once an hour, and at once for a login newly added", async () => {
    sync({ preset: "participating" });
    expect((await known()).teamAsks).toHaveLength(1);
    expect((await known()).teamAsks).toEqual([]);
    set("account", ["zax", "ann"]);
    expect((await known()).teamAsks).toHaveLength(1);
    hour();
    expect((await known()).teamAsks).toHaveLength(1);
  });

  test.each([
    ["all activity", {}],
    ["a filter without a value that counts teams", { issues: { filter: ["mentioned"] }, pull_requests: { filter: ["assigned"] } }],
    ["a kind that is off", { issues: { filter: ["mentioned"] }, pull_requests: { enabled: false, filter: ["review-requested"] } }],
  ] as [string, SyncSettings][])("under %s nothing is asked and nothing marked", async (_, value) => {
    sync(value);
    expect((await poll(world({ teams: { zax: ["core"] }, issues: [issue(1, { body: `@zax ${CORE}` })] }))).teamAsks).toEqual([]);
    expect(teamsRow()).toBeUndefined();
    expect(teamMarks()).toEqual({});
  });

  test("an owner that is a person has no teams, and that is no error", async () => {
    sync({ preset: "participating" });
    expect((await poll(world({ teams: null, issues: [issue(1, { body: "@zax" }), issue(2, { body: CORE })] }))).outcome).toMatchObject({ ok: true });
    expect(teamsRow()).toMatchObject({ lastError: null, waitUntil: null });
    expect((await poll(world({ teams: null }))).outcome).toMatchObject({ fullPass: false });
    expect(held()).toEqual(["I_1"]);
  });

  test("teams refused at the first poll ever: the sync goes on, the reason is kept, and they count once a later read gets them", async () => {
    sync({ preset: "participating" });
    const there = (teams: World["teams"]) => world({ teams, issues: [issue(1, { body: "@zax" })], pulls: [askedOf(5, ["core"])] });
    expect((await poll(there(SCOPE))).outcome).toMatchObject({ ok: true });
    expect(held()).toEqual(["I_1"]);
    expect(teamsRow()).toMatchObject({ lastError: SCOPE, waitUntil: null });
    // A failed read waits its turn too.
    expect((await poll(there({ zax: ["core"] }))).teamAsks).toEqual([]);
    hour();
    await poll(there({ zax: ["core"] }));
    expect(teamsRow()!.lastError).toBeNull();
    await poll(there({ zax: ["core"] }));
    expect(held()).toEqual(["I_1", "P_5"]);
  });

  test("teams refused after a good read: those last read stay in force, and no whole read follows", async () => {
    sync({ preset: "participating" });
    await known();
    await known();
    hour();
    await known(SCOPE);
    expect(teamsRow()!.lastError).toBe(SCOPE);
    const { outcome } = await poll(world({ teams: SCOPE, pulls: [askedOf(5, ["core"]), askedOf(6, ["docs"])], issues: [issue(1, { body: CORE })] }));
    expect(outcome).toMatchObject({ ok: true, fullPass: false });
    expect(held()).toEqual(["I_1", "P_5"]);
    hour();
    await known();
    expect(teamsRow()!.lastError).toBeNull();
    expect((await known()).outcome).toMatchObject({ fullPass: false });
  });
});

// What the planner is told of each: tests/unit/engine/session/outside-changes.test.ts.
describe("the old items a whole read brings in", () => {
  let through = "";
  /** What came into the record since the last call: how many items marked old, by kind, and the remote ids of the others. */
  const came = (): { old: Record<string, number>; news: string[] } => {
    const events = queryRecord(`SELECT id, record_kind AS kind, data FROM events WHERE type = 'created' AND record_kind IN ('issue', 'comment', 'pull_request') AND id > '${through}' ORDER BY id`).map((row) => ({ id: String(row.id), kind: String(row.kind), data: JSON.parse(row.data) }));
    through = events.at(-1)?.id ?? through;
    const old: Record<string, number> = {};
    for (const { kind } of events.filter(({ data }) => data.past === true)) old[kind] = (old[kind] ?? 0) + 1;
    return { old, news: events.filter(({ data }) => data.past !== true).map(({ data }) => data.remote_id) };
  };
  beforeEach(() => void (through = ""));
  const range = (count: number) => Array.from({ length: count }, (_, n) => n + 1);
  const now = (): string => new Date(clock).toISOString().replace(/\.\d+Z$/, "Z");
  /** A poll that takes none of `there`. */
  const before = async (there: World, value: SyncSettings) => {
    sync(value);
    await poll(there);
    expect(came()).toEqual({ old: {}, news: [] });
  };

  test.each([
    ["a filter an update widened", () => sync({ issues: { filter: ["authored", "assigned"] } })],
    ["a login added to account", () => set("account", ["ann", "bob"])],
  ] as [string, () => void][])("%s: ninety old issues are marked old, and an issue really new is not", async (why, widen) => {
    set("account", "ann");
    const isLogin = why.startsWith("a login");
    const assignees = [{ login: isLogin ? "bob" : "ann" }];
    const old = range(90).map((n) => ({ ...issue(n), assignees }));
    await before(world({ issues: old }), { issues: { filter: [isLogin ? "assigned" : "authored"] } });
    expect(held()).toEqual([]);
    widen();
    const fresh = { ...issue(200), assignees, created_at: now(), updated_at: now() };
    expect((await poll(world({ issues: [...old, fresh] }))).outcome).toMatchObject({ fullPass: true });
    expect(came()).toEqual({ old: { issue: 90 }, news: ["I_200"] });
  });

  test("a team newly read: what comes in over several polls is old, comments too, but for an issue commented on since and its new comment", async () => {
    set("account", "zax");
    const teams = { zax: ["core"] };
    const there = world({ teams: {}, issues: range(25).map((n) => issue(n)), pulls: [{ ...pull(50), requested_teams: [{ slug: "core" }] }], comments: range(25).map((n) => comment(100 + n, `issues/${n}`, { body: "cc @trustmybot/core" })) });
    await before(there, { preset: "participating" });
    expect(held()).toEqual([]);
    tick(61 * 60_000);
    await poll({ ...there, teams });
    expect(came()).toEqual({ old: {}, news: [] });
    const commented = { ...issue(25), updated_at: now() };
    const news = { ...comment(900, "issues/25", { body: "any word, @trustmybot/core?" }), created_at: now(), updated_at: now() };
    const later = { ...there, teams, issues: [...there.issues.slice(0, 24), commented], comments: [...there.comments, news] };
    expect((await poll(later)).outcome).toMatchObject({ fullPass: true });
    expect(came()).toEqual({ old: { issue: 20, pull_request: 1, comment: 20 }, news: [] });
    expect((await poll(later)).outcome).toMatchObject({ fullPass: false });
    expect(came()).toEqual({ old: { issue: 4, comment: 5 }, news: ["I_25", "C_900"] });
  });

  test("a whole read cut short at the page limit goes on as one at the next poll", async () => {
    set("account", "ann");
    await before(world(), { issues: { filter: ["assigned"] } });
    withStore((store) => {
      const issues = syncRowOf(store, REMOTE, "issues")!;
      store.mirror.putSyncRow({ ...issues, since: null, resume: JSON.stringify({ page: 1, until: null }) });
    });
    expect((await poll(world({ issues: [{ ...issue(1), assignees: [{ login: "ann" }] }] }))).outcome).toMatchObject({ fullPass: false });
    expect(came()).toEqual({ old: { issue: 1 }, news: [] });
  });

  test("an old issue that an ordinary poll brings in, since someone assigned it now, is not marked old", async () => {
    set("account", "ann");
    await before(world({ issues: [issue(1)] }), { issues: { filter: ["assigned"] } });
    expect((await poll(world({ issues: [{ ...issue(1), assignees: [{ login: "ann" }], updated_at: now() }] }))).outcome).toMatchObject({ fullPass: false });
    expect(came()).toEqual({ old: {}, news: ["I_1"] });
  });

  describe("news an earlier poll could not take, then a whole read", () => {
    const DAY = 24 * 60 * 60_000;
    const HOUR = 60 * 60_000;
    const fresh = <T extends object>(item: T, time = now()): T => ({ ...item, created_at: time, updated_at: time });
    const CORE_ASK = "please look, @trustmybot/core";
    /** Makes the next polls read whole, and gives what came in: a login more in `account`. */
    const wholeRead = async (there: World) => {
      set("account", ["zax", "bob"]);
      expect((await poll(there)).outcome).toMatchObject({ fullPass: true });
      await poll(there);
      const { old, news } = came();
      return { old, news: news.sort() };
    };
    beforeEach(async () => {
      set("account", "zax");
      sync({ preset: "participating" });
      await poll(world());
      came();
      tick();
    });

    // The issue and its first comment last changed long ago: only the note that it waits makes them news.
    const mentioned = () => world({ issues: [issue(7)], comments: [comment(71, "issues/7"), fresh(comment(70, "issues/7", { body: "@zax look" }))] });
    test.each([
      ["the ask for the item failed", mentioned, ["/issues/7"], ["C_70", "C_71", "I_7"]],
      ["the ask for its comments failed", mentioned, ["/issues/7/comments"], ["C_70", "C_71", "I_7"]],
      ["the search for reviews failed", () => world({ pulls: [fresh(pull(5))], reviewed: { zax: [5] }, comments: [fresh(comment(70, "pull/5"))] }), ["search/issues"], ["C_70", "P_5"]],
    ] as [string, () => World, string[], string[]][])("%s, at every poll of three days", async (_, make, broken, all) => {
      const there = make();
      const before: string[] = [];
      for (let day = 0; day < 3; day += 1) {
        await poll({ ...there, broken });
        const { old, news } = came();
        expect(old).toEqual({});
        before.push(...news);
        tick(DAY);
      }
      const { old, news } = await wholeRead(there);
      expect(old).toEqual({});
      expect([...before, ...news].sort()).toEqual(all);
    });

    test("more items than one poll takes", async () => {
      const numbers = range(MENTION_TAKES_MAX + 5);
      const there = world({ issues: numbers.map((n) => issue(n)), comments: numbers.flatMap((n) => [comment(500 + n, `issues/${n}`), fresh(comment(100 + n, `issues/${n}`, { body: "@zax look" }))]) });
      await poll(there);
      const first = came();
      const then = await wholeRead(there);
      expect([first.old, then.old]).toEqual([{}, {}]);
      expect([...first.news, ...then.news].sort()).toEqual(numbers.flatMap((n) => [`I_${n}`, `C_${100 + n}`, `C_${500 + n}`]).sort());
    });

    test("a list cut at the page limit: what it left is judged by the poll before it", async () => {
      const issues = [1, 2, 3].map((n) => {
        tick(1000);
        return { ...fresh(issue(n)), assignees: [{ login: "zax" }] };
      });
      const there = world({ issues, issuePage: 1, comments: [fresh(comment(30, "issues/3"))] });
      tick(12 * HOUR);
      await poll(there, { pageLimit: 1 });
      const first = came();
      expect(first.news).not.toContain("I_3");
      tick(2 * DAY);
      await poll(there, { pageLimit: 1 });
      const second = came();
      const then = await wholeRead(there);
      expect([first.old, second.old, then.old]).toEqual([{}, {}, {}]);
      expect([...first.news, ...second.news, ...then.news].sort()).toEqual(["C_30", "I_1", "I_2", "I_3"]);
    });

    test("a team joined since: a review asked of it and a mention of it before the teams are read again", async () => {
      tick(20 * 60_000);
      const there = world({ teams: { zax: ["core"] }, pulls: [{ ...fresh(pull(5)), requested_teams: [{ slug: "core" }] }], issues: [fresh(issue(7))], comments: [fresh(comment(70, "issues/7", { body: CORE_ASK })), fresh(comment(50, "pull/5"))] });
      const reads: unknown[] = [];
      for (let polls = 0; polls < 8; polls += 1) {
        tick(10 * 60_000);
        reads.push((await poll(there)).outcome);
      }
      expect(reads).toContainEqual(expect.objectContaining({ fullPass: true }));
      const { old, news } = came();
      expect({ old, news: news.sort() }).toEqual({ old: {}, news: ["C_50", "C_70", "I_7", "P_5"] });
    });

    test("this machine's clock five minutes ahead of the remote's", async () => {
      tick(60_000);
      const stamp = new Date(clock - 5 * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
      const there = world({ issues: [{ ...fresh(issue(7), stamp), assignees: [{ login: "zax" }] }], comments: [fresh(comment(70, "issues/7"), stamp)] });
      expect(await wholeRead(there)).toEqual({ old: {}, news: ["C_70", "I_7"] });
    });

    test("the first poll after an update, whose record keeps only when the last poll ended", async () => {
      const there = world({ issues: [{ ...fresh(issue(7)), assignees: [{ login: "zax" }] }, { ...issue(8), assignees: [{ login: "zax" }] }], comments: [fresh(comment(70, "issues/7")), comment(80, "issues/8")] });
      await poll(world());
      withStore((store) => store.mirror.putSyncRow({ ...syncRowOf(store, REMOTE, "settings")!, since: null }));
      expect(await wholeRead(there)).toEqual({ old: { issue: 1, comment: 1 }, news: ["C_70", "I_7"] });
    });

    test("an item the whole read itself could not take stays old at the next poll", async () => {
      const there = world({ issues: [issue(7)], comments: [comment(70, "issues/7", { body: "@bob look" })] });
      set("account", ["zax", "bob"]);
      expect((await poll({ ...there, broken: ["/issues/7"] })).outcome).toMatchObject({ fullPass: true });
      tick(2 * DAY);
      await poll(there);
      expect(came()).toEqual({ old: { issue: 1, comment: 1 }, news: [] });
    });

    test.each([["just over a day", DAY + 60_000, true], ["just under a day", DAY - 60_000, false]] as [string, number, boolean][])("last changed %s before the last poll began", async (_, before, old) => {
      await poll(world());
      const stamp = new Date(clock - before).toISOString().replace(/\.\d+Z$/, "Z");
      expect(await wholeRead(world({ issues: [{ ...fresh(issue(7), stamp), assignees: [{ login: "zax" }] }] }))).toEqual(old ? { old: { issue: 1 }, news: [] } : { old: {}, news: ["I_7"] });
    });
  });
});
