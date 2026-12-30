// Shared setup for the syncer tests: a fresh project per test, recorded `gh` answers and made-up remote changes. No network.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FailedCheck, Store, SyncRow } from "../../src/engine/index.ts";
import { type Answer, type Ask, type Changes, LISTS, type Request, type SyncOptions, syncProject } from "../../src/syncer/index.ts";
import { readGhOutput } from "../../src/syncer/transport.ts";
import { copyMade } from "./made-once.ts";
import { openRecord, type TestRecord } from "./record.ts";

export const REMOTE = "github.com/trustmybot/tmb";
export const recorded = (name: string): string => readFileSync(join(import.meta.dir, "../unit/syncer/fixtures", `${name}.txt`), "utf8");
export const onePage = (raw: string): string => raw.replace(/^Link:.*\r\n/m, "");

export let dir: string;
let record: TestRecord;

/** What GitHub's answer for a pull request of trustmybot/tmb holds beside an issue's fields, for the one numbered `number`. */
export const rawPullFields = (number: number) => ({
  node_id: `P_${number}`,
  html_url: `https://${REMOTE}/pull/${number}`,
  merged_at: null,
  requested_reviewers: [],
  head: { sha: "abc", ref: `branch-${number}`, repo: { full_name: "trustmybot/tmb" } },
  base: { ref: "main", repo: { full_name: "trustmybot/tmb" } },
});

export const withStore = <T>(work: (store: Store) => T): T => work(record.store);

/** The store of this test's record, open until the test ends. */
export const openedStore = (): Store => record.store;

export const dbPath = (): string => record.path;

/** A sync_state row that holds nothing yet, to seed one from. */
export const emptySyncRow = (remote: string, list: string): SyncRow => ({ remote, list, tag: null, since: null, resume: null, syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null });

/** Stores a setting of this test's record as the Human does. */
export const set: TestRecord["set"] = (name, value) => record.set(name, value);

/** Every setting of this test's record, as the engine reads it. */
export const settings: TestRecord["settings"] = () => record.settings();

/** The record's database file. */
export const recordFile = (): string => record.path;

/** The rows a query gives on the record's file, columns the store's own reads leave out included. */
export function queryRecord(sql: string): Record<string, any>[] {
  const db = new Database(recordFile(), { readonly: true });
  try {
    return db.query(sql).all() as Record<string, any>[];
  } finally {
    db.close();
  }
}

/** Ends the claims `by` holds, as time does for those of a poll whose process ended. */
export const endClaims = (by: string): void =>
  withStore((store) => {
    for (const row of store.mirror.syncRows(REMOTE)) if (row.claimedBy === by) store.mirror.putSyncRow({ ...row, claimedBy: null, claimUntil: null });
  });

/** A forced poll whose process ends after `waitMs`, while the remote or git still has not answered it; its claims have run out. */
export async function pollGivenUp(waitMs: number, options: SyncOptions): Promise<void> {
  let ended = false;
  void syncProject(dir, { force: true, by: "given-up", ...options }).then(() => (ended = true));
  await Bun.sleep(waitMs);
  if (ended) throw new Error("the poll ended before it was given up");
  endClaims("given-up");
}

export const eventCount = (): number => withStore((store) => store.recentEventKinds(10_000).length);

/** The failed checks the record holds, wherever they ran, the newest first. */
export const allFailedChecks = (): FailedCheck[] => withStore((store) => store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks);

/** A recording: what gh printed, an answer as the transport gives it, or one made from the request. */
export type Recording = string | Answer | ((request: Request) => Answer);

/** Answers each request from the first recording whose key its path contains, and counts the asks. */
export function recordedAsk(answers: [string, Recording][]): { ask: Ask; asked: Request[] } {
  const asked: Request[] = [];
  const ask: Ask = async (request) => {
    asked.push(request);
    const found = answers.find(([key]) => request.path.includes(key));
    if (found === undefined) throw new Error(`no recording for ${request.path}`);
    return typeof found[1] === "string" ? readGhOutput(found[1], "") : typeof found[1] === "function" ? found[1](request) : found[1];
  };
  return { ask, asked };
}

/**
 * The remote's GraphQL endpoint, standing in for GitHub's `nodes(ids:)`: each id asked gets its
 * node from `nodes`, in GitHub's GraphQL shape, and an id it does not hold gets null beside a
 * NOT_FOUND error, as GitHub answers for an item it no longer has.
 */
export function graphqlStandIn(nodes: Record<string, Record<string, unknown>> = {}): (request: Request) => Answer {
  return (request) => {
    if (asksAnnotations(request)) return annotationsAnswer();
    // The ask for one pull request's failed checks names it by `id`; here none has any.
    if (typeof request.graphql?.variables.id === "string") return failedChecksAnswer([]);
    const ids = (request.graphql?.variables.ids ?? []) as string[];
    const answered = ids.map((id) => (id in nodes ? { id, ...nodes[id] } : null));
    const errors = ids.filter((id) => !(id in nodes)).map((id) => ({ type: "NOT_FOUND", message: `Could not resolve to a node with the global id of '${id}'` }));
    return { sent: true, status: 200, headers: {}, body: JSON.stringify(errors.length === 0 ? { data: { nodes: answered } } : { data: { nodes: answered }, errors }) };
  };
}

/** Whether a request asks for a check run's annotations, to name what failed inside it; it names the check run by `id`, as the ask for failed checks does a pull request. */
export const asksAnnotations = (request: Request): boolean => request.graphql?.query.includes("annotations(") === true;

/** The remote's answer to that ask: each annotation's title and level. */
export const annotationsAnswer = (...annotations: [title: string | null, level: string][]): Answer => ({
  sent: true,
  status: 200,
  headers: {},
  body: JSON.stringify({ data: { node: { annotations: { nodes: annotations.map(([title, annotationLevel]) => ({ title, annotationLevel })) } } } }),
});

/** The batched asks among the requests made, without the asks for one pull request's failed checks. */
export const batchedAsks = (asked: readonly Request[]): Request[] => asked.filter((request) => request.graphql?.variables.ids !== undefined);

/** The rows of the lists a poll reads, without those of the asks that follow it. */
export const listRows = (store: Store): SyncRow[] => store.mirror.syncRows(REMOTE).filter((row) => (LISTS as readonly string[]).includes(row.list));

/** The remote's answer to the ask for a pull request's failed checks: its commits, each in GitHub's GraphQL shape. */
export const failedChecksAnswer = (commits: Record<string, unknown>[], more: Record<string, unknown> = {}): Answer => ({
  sent: true,
  status: 200,
  headers: {},
  body: JSON.stringify({ data: { node: { commits: { pageInfo: { hasPreviousPage: false, startCursor: null }, nodes: commits.map((commit) => ({ commit })) } } }, ...more }),
});

/** An issue node as GitHub's GraphQL gives it: closed by `closer`, or open when null. */
export const issueNode = (closer: string | null) =>
  closer === null ? { state: "OPEN", timelineItems: { nodes: [] } } : { state: "CLOSED", timelineItems: { nodes: [{ actor: { login: closer } }] } };

/** A pull request node as GitHub's GraphQL gives it. */
export function pullRequestNode(fields: { state?: "OPEN" | "MERGED" | "CLOSED"; mergedBy?: string | null; closer?: string | null; closes?: number[]; reviewDecision?: string | null; checks?: string | null } = {}) {
  return {
    state: fields.state ?? "OPEN",
    mergedBy: fields.mergedBy === undefined || fields.mergedBy === null ? null : { login: fields.mergedBy },
    timelineItems: { nodes: fields.closer === undefined || fields.closer === null ? [] : [{ actor: { login: fields.closer } }] },
    closingIssuesReferences: { nodes: (fields.closes ?? []).map((number) => ({ number })) },
    reviewDecision: fields.reviewDecision ?? null,
    commits: { nodes: [{ commit: { statusCheckRollup: fields.checks === undefined || fields.checks === null ? null : { state: fields.checks } } }] },
  };
}

/** The batched ask's answer when the remote holds none of the items asked for, as gh prints it. */
export const noDetails = 'HTTP/2.0 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n\r\n{"data":{"nodes":[]}}';

export const everyList = (): [string, Recording][] => [
  ["graphql", (request) => (typeof request.graphql?.variables.id === "string" ? failedChecksAnswer([]) : readGhOutput(noDetails, ""))],
  ["/issues/comments", onePage(recorded("comments"))],
  ["/pulls/comments", recorded("review")],
  ["/issues?", onePage(recorded("issues"))],
  ["/pulls?", onePage(recorded("pulls"))],
  ["/milestones", onePage(recorded("ms"))],
];

/** Every list answers "not modified", as the remote does for a tag when nothing changed. */
export const nothingChanged = (): [string, string][] => [["repos/", recorded("not-modified")]];

export const item = (remoteId: string, url: string, at = "2026-11-26T00:00:00Z") => ({ remote: REMOTE, remoteId, remoteUpdatedAt: at, gone: false, url, author: "octocat", authorAssociation: "COLLABORATOR", createdAt: at });

export function changes(overrides: Partial<Changes> = {}): Changes {
  return {
    milestones: [{ ...item("M1", "https://github.com/trustmybot/tmb/milestone/1"), number: 1, title: "Level 1", description: "", dueOn: null, state: "open" }],
    issues: [
      {
        ...item("I1", "https://github.com/trustmybot/tmb/issues/1"),
        number: 1,
        title: "Mirror the remote",
        body: "bring it in",
        state: "open",
        stateReason: null,
        status: null,
        statusCategory: null,
        type: "Feature",
        labels: ["type/feature"],
        assignees: ["octocat"],
        fields: null,
        milestoneRemoteId: "M1",
      },
    ],
    comments: [
      { ...item("C1", "https://github.com/trustmybot/tmb/issues/1#issuecomment-1"), body: "first words", on: { kind: "issue", number: 1 }, review: false },
      { ...item("C2", "https://github.com/trustmybot/tmb/pull/2#issuecomment-2"), body: "on a pull request", on: { kind: "pull_request", number: 2 }, review: false },
    ],
    pullRequests: [
      {
        ...item("P2", "https://github.com/trustmybot/tmb/pull/2"),
        number: 2,
        title: "Mirror",
        body: "",
        state: "open",
        draft: false,
        headCommit: "abc1234",
        baseRemote: REMOTE,
        headRemote: REMOTE,
        baseBranch: "dev",
        headBranch: "feat/mirror",
        labels: [],
        assignees: [],
        milestoneRemoteId: null,
      },
    ],
    ...overrides,
  };
}

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  let activeRecord: TestRecord | undefined;

  beforeEach(() => {
    const nextRecord = openRecord();
    try {
      copyMade("sync repo", nextRecord.dir, (cwd) => {
        const options = { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } };
        execFileSync("git", ["init", "-q", "--template="], options);
        execFileSync("git", ["remote", "add", "origin", `https://${REMOTE}.git`], options);
      });
    } catch (error) {
      nextRecord.close();
      throw error;
    }
    activeRecord = record = nextRecord;
    dir = nextRecord.dir;
  });

  afterEach(() => {
    activeRecord?.close();
    activeRecord = undefined;
  });
}
