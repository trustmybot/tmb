// An ordinary poll that takes in an issue or a pull request the record did not hold brings its old comments in as new ones
// (trustmybot/tmb#1198). Someone who is not in wake_from can cause that, so no such comment may wake a session. A made-up remote
// that answers as GitHub does; no network, no `gh`.
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { SyncSettings } from "../../../src/engine/workspace/index.ts";
import { type Answer, type Request, syncProject } from "../../../src/syncer/index.ts";
import { routeOutsideChanges, wakeForComments } from "../../lib/record.ts";
import { dir, rawPullFields, recordedAsk, set, setUpEachTest, withStore } from "./sync-fixtures.ts";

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
type Item = { number: number; state: string; updated_at: string };
type Comment = { html_url: string; user: { login: string } };
type World = { issues: Item[]; pulls?: Item[]; comments: Comment[]; review?: Comment[] };

const issue = (number: number, { state = "open", assignees = [], updated = ago(40 * DAY) }: Fields = {}) => ({
  node_id: `I_${number}`, number, title: `issue ${number}`, body: "", state, created_at: ago(60 * DAY), updated_at: updated, html_url: `${URL_BASE}/issues/${number}`,
  user: { login: "mia" }, labels: [], assignees: assignees.map((login) => ({ login })), milestone: null,
});
const pull = (number: number, fields: Fields = {}) => ({ ...issue(number, fields), ...rawPullFields(number) });
const comment = (id: number, on: string, at: string, body: string, login = "octo") => ({
  node_id: `C_${id}`, body, created_at: at, updated_at: at, html_url: `${URL_BASE}/${on}#issuecomment-${id}`, user: { login }, author_association: login === "octo" ? "MEMBER" : "NONE",
});

/** Polls this world three minutes later, as an ordinary trigger does. */
async function poll({ issues, pulls = [], comments, review = [] }: World): Promise<void> {
  setSystemTime(new Date((clock += 3 * 60_000)));
  const ok = (body: unknown): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(body) });
  const listed = (items: Item[], path: string): Item[] =>
    items.filter(({ state }) => !path.includes("state=open") || state === "open").toSorted((a, b) => (path.includes("direction=asc") ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
  const one = ({ path }: Request): Answer => {
    const [, kind, number, ofItem] = /\/(issues|pulls)\/(\d+)(\/comments)?/.exec(path)!;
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
    ["/issues/comments", () => ok(comments)],
    ["/pulls/comments", () => ok(review)],
    ["/issues?", ({ path }) => ok(listed(issues, path))],
    ["/pulls?", ({ path }) => ok(listed(pulls, path))],
    ["/milestones?", () => ok([])],
    ["/issues/", one],
    ["/pulls/", one],
  ]);
  expect((await syncProject(dir, { askFor: () => ask }))[0]).toMatchObject({ ok: true });
}

const signs = { connections: () => ({ sessions: [{ host: "stub", hostSessionId: "a" }], unnamed: false, namingHosts: ["stub"] }) };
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
      set("sync", sync);
      const { before, after } = worlds(written);
      await poll(before);
      const session = withStore((store) => {
        const id = store.openSession({ host: "stub", hostSessionId: "a", role: "planner" });
        store.sessions.setName({ kind: "agent", role: "planner", host: "stub" }, id, "schema", "user");
        routeOutsideChanges(store, id, signs);
        return id;
      });
      expect(isHeld(5)).toBe(false);
      await poll(after);
      expect(isHeld(5)).toBe(true);
      const woken: string[] = [];
      withStore((store) => wakeForComments(store, dir, new Map(), new Date(), signs, () => (id) => void woken.push(id)));
      expect(woken).toEqual(wakes ? ["a"] : []);
      // It is news all the same.
      const comments = withStore((store) => store.eventsById(store.deliveries.untold(session).map(({ eventId }) => eventId)).filter(({ recordKind, data }) => recordKind === "comment" && data.body === "bro:schema please redo it"));
      expect(comments).toHaveLength(1);
      expect(comments[0]!.data.past).toBeUndefined();
    });
  }
}
