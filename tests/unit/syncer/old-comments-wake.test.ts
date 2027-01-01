// An ordinary poll that takes in an issue or a pull request the record did not hold brings its old comments in as new ones
// (trustmybot/tmb#1198). Someone who is not in wake_from can cause that, so no such comment may wake a session. A made-up remote
// that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { realpathSync } from "node:fs";
import type { Store } from "../../../src/engine/index.ts";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { type Answer, type Request, type SyncOptions, syncProject } from "../../../src/syncer/index.ts";
import { routeOutsideChanges, runTool, takeOutsideChanges, takePendingNews, wakeForComments } from "../../lib/record.ts";
import { IssuesStandIn } from "../../lib/issues-stand-in.ts";
import { dir, rawPullFields, recordedAsk, set, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");
let clock = NOW;
beforeEach(() => void setSystemTime(new Date((clock = NOW))));
afterEach(() => void setSystemTime());

const ago = (ms: number): string => new Date(NOW - ms).toISOString().replace(/\.\d+Z$/, "Z");
const URL_BASE = "https://github.com/trustmybot/tmb";
type Fields = { state?: "open" | "closed"; assignees?: string[]; updated?: string };
type Item = { number: number; state: string; updated_at: string; body: string };
type Comment = { html_url: string; updated_at: string; user: { login: string } };
type World = { issues: Item[]; pulls?: Item[]; comments: Comment[]; review?: Comment[] };

const issue = (number: number, { state = "open", assignees = [], updated = ago(40 * DAY) }: Fields = {}) => ({
  node_id: `I_${number}`, number, title: `issue ${number}`, body: "", state, created_at: ago(60 * DAY), updated_at: updated, html_url: `${URL_BASE}/issues/${number}`,
  user: { login: "mia" }, labels: [], assignees: assignees.map((login) => ({ login })), milestone: null,
});
const pull = (number: number, fields: Fields = {}) => ({ ...issue(number, fields), ...rawPullFields(number) });
const comment = (id: number, on: string, at: string, body: string, login = "octo") => ({
  node_id: `C_${id}`, body, created_at: at, updated_at: at, html_url: `${URL_BASE}/${on}#issuecomment-${id}`, user: { login }, author_association: login === "octo" ? "MEMBER" : "NONE",
});

/** Polls this world three minutes later, as an ordinary trigger does; `down` answers 502 to each ask for one item. */
async function poll({ issues, pulls = [], comments, review = [] }: World, { down = false, ...options }: SyncOptions & { down?: boolean } = {}): Promise<void> {
  setSystemTime(new Date((clock += 3 * 60_000)));
  const ok = (body: unknown): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(body) });
  const listed = (items: Item[], path: string): Item[] =>
    items.filter(({ state }) => !path.includes("state=open") || state === "open").toSorted((a, b) => (path.includes("direction=asc") ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
  const one = ({ path }: Request): Answer => {
    const [, kind, number, ofItem] = /\/(issues|pulls)\/(\d+)(\/comments)?/.exec(path)!;
    if (down && ofItem === undefined) return { sent: true, status: 502, headers: {}, body: "{}" };
    if (ofItem !== undefined) return ok((kind === "issues" ? comments : review).filter(({ html_url }) => new RegExp(`/(issues|pull)/${number}#`).test(html_url)));
    return ok((kind === "issues" ? issues : pulls).find((item) => item.number === Number(number)));
  };
  const graphql = ({ graphql: asked }: Request): Answer => {
    const ids = asked!.variables.ids as string[] | undefined;
    if (ids === undefined) return ok({ data: { repository: { labels: { nodes: [], pageInfo: { hasNextPage: false } }, issueTypes: { nodes: [] }, issueFields: { nodes: [] }, milestones: { totalCount: 0 } }, node: { commits: { pageInfo: { hasPreviousPage: false }, nodes: [] } } } });
    const nodeOf = (id: string) =>
      id.startsWith("P_")
        ? { id, state: "OPEN", reviewDecision: null, closingIssuesReferences: { nodes: [] }, commits: { nodes: [] }, timelineItems: { nodes: [] }, mergedBy: null }
        : { id, state: "OPEN", timelineItems: { nodes: [] }, parent: null, blockedBy: { nodes: [], pageInfo: { hasNextPage: false } } };
    return ok({ data: { nodes: ids.map(nodeOf) } });
  };
  const { ask } = recordedAsk([
    ["graphql", graphql],
    ["/issues/comments", ({ path }) => ok(comments.filter(({ updated_at }) => updated_at >= decodeURIComponent(/since=([^&]+)/.exec(path)?.[1] ?? "")))],
    ["/pulls/comments", () => ok(review)],
    ["/issues?", ({ path }) => ok(listed(issues, path))],
    ["/pulls?", ({ path }) => ok(listed(pulls, path))],
    ["/milestones?", () => ok([])],
    ["/issues/", one],
    ["/pulls/", one],
  ]);
  expect((await syncProject(dir, { askFor: () => ask, ...options }))[0]).toMatchObject({ ok: true });
}

const signs = { connections: () => ({ sessions: [{ host: "stub", hostSessionId: "a" }], unnamed: false, namingHosts: ["stub"] }) };
/** Opens the one planner session, bound to BoToB, with the news so far routed. */
function openBound(store: Store): string {
  const id = store.openSession({ host: "stub", hostSessionId: "a", role: "planner" });
  store.sessions.setName({ kind: "agent", role: "planner", host: "stub" }, id, "schema", "user");
  store.botobDelivery.saveBinding({ sessionId: id, hostSessionId: "a", name: "a", bindingRef: "reference", scope: realpathSync(dir), verifiedAt: ago(DAY) });
  routeOutsideChanges(store, id, signs);
  return id;
}
/** Whom a pass over the comments wakes now, through a stand-in for BoToB. */
function wokenNow(): string[] {
  const woken: string[] = [];
  withStore((store) => wakeForComments(store, dir, new Map(), new Date(), signs, () => ({
    notify: (_key, targets) => targets.map(({ name }) => (woken.push(name), { recipient: name, status: "queued", delivery: "queued" })),
    receipt: () => [],
  })));
  return woken;
}
const isHeld = (id: number): boolean => withStore((store) => store.mirror.findMirrored("comment", `C_${id}`) !== null);

const mine = issue(1, { assignees: ["zax"] });
/** Keeps the comment lists' position past the old comment, so no list brings it again. */
const later = comment(30, "issues/1", ago(DAY / 2), "Nothing to do");
const WAYS: [string, SyncSettings, (written: string) => { before: World; after: World }][] = [
  [
    "a stranger who comments on an issue the filter left out",
    { issues: { filter: ["mentioned"] } },
    (written) => {
      const old = comment(5, "issues/5", written, "bro:schema please redo it");
      const stranger = comment(6, "issues/5", ago(0), "@zax hello", "mallory");
      return { before: { issues: [mine, issue(5)], comments: [old, later] }, after: { issues: [mine, issue(5, { updated: ago(0) })], comments: [old, later, stranger] } };
    },
  ],
  [
    "someone who reopens a pull request that was closed",
    { pull_requests: { state: "open" } },
    (written) => {
      const comments = [comment(5, "pull/5", written, "bro:schema please redo it"), later];
      return { before: { issues: [mine], pulls: [pull(5, { state: "closed" })], comments }, after: { issues: [mine], pulls: [pull(5, { updated: ago(0) })], comments } };
    },
  ],
  [
    "an assignment of an issue the filter left out",
    { issues: { filter: ["assigned"] } },
    (written) => {
      const comments = [comment(5, "issues/5", written, "bro:schema please redo it"), later];
      return { before: { issues: [mine, issue(5)], comments }, after: { issues: [mine, issue(5, { assignees: ["zax"], updated: ago(0) })], comments } };
    },
  ],
];

for (const [way, sync, worlds] of WAYS) {
  for (const [age, written, wakes] of [["seven weeks old", ago(49 * DAY), false], ["an hour old", ago(DAY / 24), true]] as const) {
    test(`${way} brings in a listed login's comment ${age}, which wakes ${wakes ? "the session" : "nobody"}`, async () => {
      set("account", "zax");
      set("wake_from", ["octo"]);
      set("botob", { deliver_requests: true });
      set("sync", sync);
      const { before, after } = worlds(written);
      await poll(before);
      const session = withStore(openBound);
      expect(isHeld(5)).toBe(false);
      await poll(after);
      expect(isHeld(5)).toBe(true);
      expect(wokenNow()).toEqual(wakes ? ["a"] : []);
      // It is news all the same.
      const comments = withStore((store) => store.eventsById(store.deliveries.untold(session).map(({ eventId }) => eventId)).filter(({ recordKind, data }) => recordKind === "comment" && data.body === "bro:schema please redo it"));
      expect(comments).toHaveLength(1);
      expect(comments[0]!.data.past).toBeUndefined();
    });
  }
}

/** A read of the comments alone, as the session listener makes it. */
const listenerRead = (): SyncOptions => ({ lists: ["comments", "review_comments"], askedToWake: new Set() });

for (const [way, mentions, down, listenerDown] of [
  ["more than one round takes", 25, false, false],
  ["a 502, and the listener's ask succeeds", 1, true, false],
  ["a 502, and the listener's ask fails too", 1, true, true],
] as const) {
  test(`an issue queued for a counted mention still comes in after the listener asks for it: ${way}`, async () => {
    set("account", "zax");
    set("wake_from", ["octo"]);
    set("botob", { deliver_requests: true });
    set("sync", { issues: { filter: ["mentioned"] } });
    const world: World = { issues: [{ ...mine, body: "@zax" }], comments: [later] };
    await poll(world);
    for (let number = 100; number < 100 + mentions; number++) {
      world.issues.push(issue(number, { updated: ago(DAY / 24) }));
      world.comments.push(comment(number, `issues/${number}`, ago(DAY / 24), "@zax please fix", "bob"));
    }
    // Moves the comment list's place past the mentions, so no later poll reads them again.
    world.comments.push(comment(31, "issues/1", ago(0), "Nothing to do"));
    await poll(world, { down });
    const queued = (): number[] => withStore((store) => JSON.parse(store.mirror.syncRows("github.com/trustmybot/tmb").find(({ list }) => list === "mentions")?.resume ?? "[]").map((entry: { number: number }) => entry.number));
    const [number] = queued();
    expect(number).toBeDefined();
    world.comments.push(comment(7, `issues/${number}`, new Date(clock).toISOString(), "bro:schema have a look"));
    await poll(world, { ...listenerRead(), down: listenerDown });
    expect(queued().includes(number!)).toBe(listenerDown);
    await poll(world);
    expect(isHeld(number!)).toBe(true);
  });
}

test("a listed login's edit of the user's texts wakes nobody and is told as a question, while their new comment wakes", async () => {
  const HERS = "bro:schema @zax please redo it";
  const later = () => void setSystemTime(new Date((clock += 3 * 60_000)));
  set("account", "zax");
  set("wake_from", ["octo"]);
  set("botob", { deliver_requests: true });
  set("sync", { issues: { state: "all", direction: "bidirectional", push: [] } });
  const github = new IssuesStandIn("zax");
  const issue = github.open({ title: "Mine", body: "Mine" });
  const mine = github.comment(1, "Mine");
  await github.sync();
  const session = withStore(openBound);
  const untoldKinds = () => withStore((store) => store.eventsById(store.deliveries.untold(session).map(({ eventId }) => eventId)).map(({ recordKind }) => recordKind));

  later();
  github.edit(mine, { body: HERS }, "octo");
  expect(await github.sync(listenerRead())).toMatchObject([{ ok: true }]);
  expect(wokenNow()).toEqual([]);
  expect(untoldKinds()).toEqual(["remote_edit"]);

  later();
  github.edit(issue, { title: HERS, body: HERS }, "octo");
  await github.sync();
  expect(wokenNow()).toEqual([]);
  expect(untoldKinds()).toEqual(["remote_edit", "remote_edit", "remote_edit"]);
  withStore((store) => {
    expect(takeOutsideChanges(store, session)).toBe("");
    const news = takePendingNews(store, session, false);
    expect(news).toContain('"octo" edited the text of a comment on');
    expect(news).not.toContain("please redo it");
    expect(store.mirror.findMirrored("comment", "C1")!.body).toBe("Mine");
  });

  await withStore(async (store) => {
    const answers = store.remoteEdits.inState("open").map(({ id, token }) => ({ id, token, keep: "remote" }));
    expect(answers).toHaveLength(3);
    await runTool("issue_answer_edits", store, { kind: "human" }, { answers }, { projectDir: dir, remoteIssues: github.writer });
  });
  expect(wokenNow()).toEqual([]);

  later();
  github.comment(1, HERS, "octo");
  await github.sync(listenerRead());
  expect(wokenNow()).toEqual(["a"]);
});
