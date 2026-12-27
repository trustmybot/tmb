// How much of the remote's issues comes in: the open ones, all, or none, on a made-up remote that
// answers as GitHub does, two items a page. No network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type Ask, LISTS, listsSynced, type Request, syncProject, unreadReason } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { SYNC_OFF } from "../../lib/values.ts";

setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const EMPTY = 'HTTP/2.0 200 OK\r\nEtag: "empty"\r\n\r\n[]';
const PER_PAGE = 2;

type RawIssue = { node_id: string; number: number; title: string; state: "open" | "closed"; updated_at: string };
type RawComment = { node_id: string; number: number; on: number; updated_at: string };

/**
 * What the made-up remote holds beyond its issues: `comments` on its issues; `hidden`, issue numbers
 * the lists leave out but a direct ask still finds; `refused`, issue numbers whose direct ask the
 * remote refuses with a 429 asking for a wait of `retryAfter` seconds; `failing`, issue numbers whose
 * direct ask the remote answers with a 500, which asks for no wait.
 */
type FakeRemoteOptions = { comments?: RawComment[]; hidden?: ReadonlySet<number>; refused?: ReadonlySet<number>; retryAfter?: number; failing?: ReadonlySet<number> };

/** A remote holding `issues`, and `comments` on them; every other list is empty. Lists and conditional answers as GitHub gives them. */
function fakeRemote(issues: RawIssue[], options: FakeRemoteOptions = {}): { ask: Ask; asked: Request[] } {
  const asked: Request[] = [];
  const comments = options.comments ?? [];
  const raw = (issue: RawIssue) => ({ ...issue, body: "", created_at: "2026-11-01T00:00:00Z", html_url: `https://github.com/trustmybot/tmb/issues/${issue.number}`, user: { login: "octocat" }, labels: [], assignees: [] });
  const rawComment = (comment: RawComment) => ({
    node_id: comment.node_id,
    body: `comment ${comment.number}`,
    created_at: comment.updated_at,
    updated_at: comment.updated_at,
    html_url: `https://github.com/trustmybot/tmb/issues/${comment.on}#issuecomment-${comment.number}`,
    issue_url: `https://api.github.com/repos/trustmybot/tmb/issues/${comment.on}`,
    user: { login: "octocat" },
  });
  const ask: Ask = async (request) => {
    asked.push(request);
    const one = /\/issues\/(\d+)$/.exec(request.path);
    if (one !== null) {
      const number = Number(one[1]);
      if (options.refused?.has(number)) return readGhOutput(`HTTP/2.0 429 Too Many Requests\r\nRetry-After: ${options.retryAfter ?? 600}\r\n\r\n{"message":"rate limited"}`, "");
      if (options.failing?.has(number)) return readGhOutput('HTTP/2.0 500 Internal Server Error\r\n\r\n{"message":"server error"}', "");
      const found = issues.find((issue) => issue.number === number);
      return readGhOutput(found === undefined ? "HTTP/2.0 404 Not Found\r\n\r\n{}" : `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(raw(found))}`, "");
    }
    if (request.path.includes("/issues/comments?")) {
      const url = new URL(`https://api.github.com/${request.path}`);
      const since = url.searchParams.get("since");
      const listed = comments.filter((comment) => since === null || comment.updated_at >= since).sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
      if (url.searchParams.get("direction") === "desc") listed.reverse();
      const tag = `"comments-${listed.map((comment) => `${comment.number}@${comment.updated_at}`).join(",")}"`;
      if (request.tag === tag) return readGhOutput("HTTP/2.0 304 Not Modified\r\n\r\n", "");
      return readGhOutput(`HTTP/2.0 200 OK\r\nEtag: ${tag}\r\n\r\n${JSON.stringify(listed.map(rawComment))}`, "");
    }
    if (!request.path.includes("/issues?")) return readGhOutput(request.tag === '"empty"' ? "HTTP/2.0 304 Not Modified\r\n\r\n" : EMPTY, "");
    const url = new URL(`https://api.github.com/${request.path}`);
    const state = url.searchParams.get("state");
    const since = url.searchParams.get("since");
    const page = Number(url.searchParams.get("page") ?? "1");
    const listed = issues
      .filter((issue) => !(options.hidden?.has(issue.number) ?? false))
      .filter((issue) => (state === "all" || issue.state === state) && (since === null || issue.updated_at >= since))
      .sort((a, b) => (a.updated_at < b.updated_at ? -1 : 1));
    if (url.searchParams.get("direction") === "desc") listed.reverse();
    const tag = `"${state}-${listed.map((issue) => `${issue.number}@${issue.updated_at}`).join(",")}"`;
    if (page === 1 && request.tag === tag) return readGhOutput("HTTP/2.0 304 Not Modified\r\n\r\n", "");
    url.searchParams.set("page", String(page + 1));
    const link = page * PER_PAGE < listed.length ? `Link: <${url.toString()}>; rel="next"\r\n` : "";
    return readGhOutput(`HTTP/2.0 200 OK\r\nEtag: ${tag}\r\n${link}\r\n${JSON.stringify(listed.slice((page - 1) * PER_PAGE, page * PER_PAGE).map(raw))}`, "");
  };
  return { ask, asked };
}

const issue = (number: number, state: "open" | "closed", day: number): RawIssue => ({ node_id: `I_${number}`, number, title: `issue ${number}`, state, updated_at: `2026-11-${String(day).padStart(2, "0")}T00:00:00Z` });

let record: TestRecord;
let dir: string;
let clock: number;

beforeEach(() => {
  record = openRecord();
  dir = record.dir;
  spawnSync("git", ["init", "-q", dir]);
  spawnSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
  // A day back, so the ids made under it never run ahead of the real clock for the tests after this file.
  clock = Date.now() - 24 * 60 * 60_000;
  setSystemTime(new Date(clock));
});

afterEach(() => {
  setSystemTime();
  record.close();
});

const withStore = <T>(work: (store: TestRecord["store"]) => T): T => work(record.store);

/** The record's mirrored issues, by number, with their state. */
const held = (): Record<number, string> =>
  Object.fromEntries(withStore((store) => store.listIssues().map((row) => [Number(row.title.replace("issue ", "")), row.state])));

/** The Human's answer, a minute after the last poll. */
function choose(mode: "open" | "all" | "off"): void {
  clock += 60_000;
  setSystemTime(new Date(clock));
  record.set("sync", mode === "off" ? SYNC_OFF : { issues: { state: mode } });
}

/** One poll a floor after the last, as the session start or the planner's read starts it. */
async function poll(ask: Ask, pageLimit?: number) {
  clock += 3 * 60_000;
  setSystemTime(new Date(clock));
  const [outcome] = await syncProject(dir, { askFor: () => ask, pageLimit });
  return outcome!;
}

describe("only the open issues", () => {
  test("unset reads as open: the import asks for the open ones, and a later close of one comes in", async () => {
    const issues = [issue(1, "open", 1), issue(2, "closed", 2), issue(3, "open", 3)];
    const remote = fakeRemote(issues);
    expect(await poll(remote.ask)).toMatchObject({ ok: true });
    expect(remote.asked.find((request) => request.path.includes("/issues?"))!.path).toContain("state=open");
    expect(held()).toEqual({ 1: "open", 3: "open" });

    // Issue 1 closes, and the never-held closed issue 2 changes: the read sees both, and copies the close only.
    issues[0] = issue(1, "closed", 10);
    issues[1] = issue(2, "closed", 11);
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, count: { updated: 1, created: 0 } });
    expect(remote.asked.find((request) => request.path.includes("/issues?"))!.path).toContain("state=all");
    expect(held()).toEqual({ 1: "closed", 3: "open" });
  });

  test("choosing all brings the closed ones in at the next poll, and choosing open again removes nothing", async () => {
    const issues = [issue(1, "open", 1), issue(2, "closed", 2), issue(4, "closed", 4)];
    const remote = fakeRemote(issues);
    await poll(remote.ask);
    expect(held()).toEqual({ 1: "open" });

    choose("all");
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    expect(held()).toEqual({ 1: "open", 2: "closed", 4: "closed" });

    choose("open");
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: false });
    expect(held()).toEqual({ 1: "open", 2: "closed", 4: "closed" });
  });

  test("a weekly full pass of the open ones asks after a held open issue it no longer lists, and never after a held closed one", async () => {
    const issues = [issue(1, "open", 1), issue(2, "open", 2), issue(3, "closed", 3)];
    const remote = fakeRemote(issues);
    choose("all");
    await poll(remote.ask);
    choose("open");
    expect(held()).toEqual({ 1: "open", 2: "open", 3: "closed" });

    // Issue 2 closes, and the change is older than the kept time, so only a full pass can find it.
    issues[1] = { ...issue(2, "closed", 2) };
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE)) store.mirror.putSyncRow({ ...row, fullPassAt: new Date(clock - 8 * 24 * 60 * 60_000).toISOString() });
    });
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    expect(remote.asked.map((request) => request.path).filter((path) => /\/issues\/\d+$/.test(path))).toEqual(["repos/trustmybot/tmb/issues/2"]);
    expect(held()).toEqual({ 1: "open", 2: "closed", 3: "closed" });
  });
});

describe("all issues", () => {
  test("a first import of many pages is bounded per poll and carries on where it stopped", async () => {
    const issues = [1, 2, 3, 4, 5, 6, 7].map((number) => issue(number, number % 2 === 0 ? "closed" : "open", number));
    const remote = fakeRemote(issues);
    choose("all");

    const asks = () => remote.asked.filter((request) => request.path.includes("/issues?")).length;
    const polls: { asks: number; held: number }[] = [];
    let outcome = await poll(remote.ask, 2);
    polls.push({ asks: asks(), held: Object.keys(held()).length });
    while (outcome.ok && outcome.incomplete.includes("issues") && polls.length < 10) {
      remote.asked.length = 0;
      outcome = await poll(remote.ask, 2);
      polls.push({ asks: asks(), held: Object.keys(held()).length });
    }
    expect(outcome).toMatchObject({ ok: true, incomplete: [] });
    expect(polls.length).toBeGreaterThan(1);
    for (const one of polls) expect(one.asks).toBeLessThanOrEqual(2);
    expect(polls[0]!.held).toBeLessThan(7);
    for (let i = 1; i < polls.length; i++) expect(polls[i]!.held).toBeGreaterThan(polls[i - 1]!.held);
    expect(Object.keys(held()).map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(withStore((store) => store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")!.since)).toBe("2026-11-07T00:00:00Z");
  });
});

describe("widening from the open issues to all", () => {
  test("a closed issue the widened pass imports comes in with the comments it already had", async () => {
    const issues = [issue(1, "open", 1), issue(2, "closed", 2)];
    const comments: RawComment[] = [
      { node_id: "IC_1", number: 1, on: 1, updated_at: "2026-11-03T00:00:00Z" },
      { node_id: "IC_2", number: 2, on: 2, updated_at: "2026-11-04T00:00:00Z" },
    ];
    const remote = fakeRemote(issues, { comments });
    await poll(remote.ask);
    expect(held()).toEqual({ 1: "open" });

    choose("all");
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    expect(held()).toEqual({ 1: "open", 2: "closed" });
    const commentsOf = (number: number) =>
      withStore((store) => {
        const summary = store.listIssues().find((row) => row.title === `issue ${number}`)!;
        return store.listComments(summary.id).map((comment) => comment.body);
      });
    expect(commentsOf(2)).toEqual(["comment 2"]);
    expect(commentsOf(1)).toEqual(["comment 1"]);

    // The pass after it reads the comments from where the widened one stopped, so nothing is read twice.
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: false, count: { created: 0, updated: 0 } });
  });
});

describe("a gone-check the remote refuses", () => {
  test("its wait is kept, the rest of the checks are not sent, and the poll is not ok", async () => {
    const issues = [issue(1, "open", 1), issue(2, "open", 2), issue(3, "open", 3)];
    const hidden = new Set<number>();
    const refused = new Set<number>();
    const remote = fakeRemote(issues, { hidden, refused, retryAfter: 600 });
    await poll(remote.ask);
    expect(held()).toEqual({ 1: "open", 2: "open", 3: "open" });

    // A week on, the full pass no longer lists 2 and 3, and the remote refuses every direct ask.
    hidden.add(2).add(3);
    refused.add(2).add(3);
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE)) store.mirror.putSyncRow({ ...row, fullPassAt: new Date(clock - 8 * 24 * 60 * 60_000).toISOString() });
    });
    remote.asked.length = 0;
    const outcome = await poll(remote.ask);
    expect(outcome).toMatchObject({ ok: false, cannot: "rate_limited" });
    const lookups = () => remote.asked.map((request) => request.path).filter((path) => /\/issues\/\d+$/.test(path));
    expect(lookups()).toHaveLength(1);
    const wait = new Date(clock + 600_000).toISOString();
    withStore((store) => {
      const issuesRow = store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")!;
      expect(issuesRow.waitUntil).toBe(wait);
      expect(issuesRow.lastError).toContain("rate_limited");
      expect(Date.parse(issuesRow.fullPassAt!)).toBeLessThan(clock - 24 * 60 * 60_000);
    });

    // The next poll, a floor later and inside the wait, sends nothing.
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: false, cannot: "held", until: wait });
    expect(remote.asked).toEqual([]);

    // Once the wait is over the full pass runs again, and this time learns 2 and 3 are gone.
    refused.clear();
    issues.splice(1, 2);
    clock += 10 * 60_000;
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    expect(lookups()).toHaveLength(2);
    withStore((store) => {
      const gone = store.listIssues().filter((summary) => store.getIssue(summary.id)!.remoteGoneAt !== null);
      expect(gone.map((summary) => summary.title).sort()).toEqual(["issue 2", "issue 3"]);
    });
  });

  test("one refused with no wait, a 500, is skipped: the other checks run, the full pass is recorded with the error, and the next poll is incremental", async () => {
    const issues = [issue(1, "open", 1), issue(2, "open", 2), issue(3, "open", 3)];
    const hidden = new Set<number>();
    const failing = new Set<number>();
    const remote = fakeRemote(issues, { hidden, failing });
    await poll(remote.ask);
    expect(held()).toEqual({ 1: "open", 2: "open", 3: "open" });

    // A week on, the full pass no longer lists 2 and 3; the remote answers 2's direct ask with a 500, and 3 is deleted.
    hidden.add(2).add(3);
    failing.add(2);
    issues.splice(2, 1);
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE)) store.mirror.putSyncRow({ ...row, fullPassAt: new Date(clock - 8 * 24 * 60 * 60_000).toISOString() });
    });
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    const lookups = () => remote.asked.map((request) => request.path).filter((path) => /\/issues\/\d+$/.test(path));
    expect(lookups().sort()).toEqual(["repos/trustmybot/tmb/issues/2", "repos/trustmybot/tmb/issues/3"]);
    withStore((store) => {
      const issuesRow = store.mirror.syncRows(REMOTE).find((row) => row.list === "issues")!;
      expect(issuesRow.fullPassAt).toBe(new Date(clock).toISOString());
      expect(issuesRow.syncedAt).not.toBeNull();
      expect(issuesRow.waitUntil).toBeNull();
      expect(issuesRow.lastError).toContain("the lookup of issue 2");
      const gone = store.listIssues().filter((summary) => store.getIssue(summary.id)!.remoteGoneAt !== null);
      expect(gone.map((summary) => summary.title)).toEqual(["issue 3"]);
    });

    // The next poll reads from the kept places: no full re-read, and no lookup again.
    remote.asked.length = 0;
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: false });
    expect(lookups()).toEqual([]);
    const issueReads = remote.asked.filter((request) => request.path.includes("/issues?"));
    expect(issueReads.length).toBeGreaterThan(0);
    for (const read of issueReads) expect(read.path.includes("since=") || read.tag !== null).toBe(true);
  });

  test("one refused with no wait is no reason the remote was not read, also while a later poll holds the claim; that poll's own failure is", async () => {
    const hidden = new Set<number>();
    const remote = fakeRemote([issue(1, "open", 1), issue(2, "open", 2)], { hidden, failing: new Set([2]) });
    await poll(remote.ask);
    hidden.add(2);
    withStore((store) => {
      for (const row of store.mirror.syncRows(REMOTE)) store.mirror.putSyncRow({ ...row, fullPassAt: new Date(clock - 8 * 24 * 60 * 60_000).toISOString() });
    });
    expect(await poll(remote.ask)).toMatchObject({ ok: true, fullPass: true });
    const reason = () => withStore((store) => unreadReason(store.mirror.syncRows(REMOTE), listsSynced(record.settings(), LISTS)));
    expect(reason()).toBeNull();
    let during: string | null = "never asked";
    await poll(async () => {
      during = reason();
      return { sent: false, why: "no_network", said: "offline" };
    });
    expect(during).toBeNull();
    expect(reason()).toStartWith("no_network: ");
  });
});

describe("a config file from before the sync tables", () => {
  for (const [old, state] of [["open", "open"], ["all", "all"], ["on", "all"], ["off", null]] as const) {
    test(`issue_sync = ${old} reads the same lists`, async () => {
      withStore((store) => {
        store.markConfigFileWritten();
        writeFileSync(path.join(store.folder, "config.toml"), `issue_sync = "${old}"\n`);
      });
      const remote = fakeRemote([issue(1, "open", 1)]);
      const outcome = await poll(remote.ask);
      if (state === null) {
        expect(outcome).toMatchObject({ ok: false, cannot: "off" });
        expect(remote.asked).toEqual([]);
      } else expect(remote.asked.find((request) => request.path.includes("/issues?"))!.path).toContain(`state=${state}`);
    });
  }
});
