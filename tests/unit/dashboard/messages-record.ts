// A record of messages between planner sessions, made through the engine's own acts, for the tests of the Messages page and its reads.
import { Database } from "bun:sqlite";
import type { MessageThread, MessageThreadDetail, MessageThreads } from "../../../src/dashboard/answers/index.ts";
import { type MessageFilters, parseMessageFilters, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { continueCleared, endUserNotice, hearingOf, messageActs, openRecord, routeOutsideChanges, sendUserNotice, takeMessages, takeOutsideChanges } from "../../lib/record.ts";

const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

export class MessagesRecord {
  private readonly record = openRecord();
  private readonly db = new Database(this.record.path, { readonly: true });
  private readonly queries = new RecordQueries(this.db);
  private readonly ids = new Map<string, string>();
  /** The sessions whose tool server is connected: the open ones. */
  private readonly connected = new Set<string>();
  private readonly signs = {
    connections: () => ({ sessions: [...this.connected].map((hostSessionId) => ({ host: this.hostOf(hostSessionId), hostSessionId })), unnamed: false, namingHosts: ["claude-code", "codex"] }),
  };
  /** The hosts whose sessions a command wakes. */
  readonly wakeHosts = new Set<string>();
  private changes = 0;

  get store(): Store {
    return this.record.store;
  }

  private hostOf(session: string): string {
    return this.store.getSession(this.ids.get(session)!)!.host;
  }

  /** Opens a planner session; `shown` is the name its host shows, which its address is made from. */
  open(session: string, shown: string | null = session, host = "claude-code"): void {
    const id = this.store.openSession({ host, hostSessionId: session, role: "planner" });
    this.ids.set(session, id);
    if (shown !== null) this.store.sessions.setHostName({ ...PLANNER, host }, id, shown);
    this.connected.add(session);
    routeOutsideChanges(this.store, id, this.signs);
  }

  /** The models the session's main agent used, each from its first use to its last. */
  used(session: string, ...models: readonly { model: string; from: string; to: string }[]): void {
    const usage = models.map(({ model, from, to }) => ({ model, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, firstUsedAt: from, lastUsedAt: to }));
    this.store.sessions.recordUsage(this.hostOf(session), session, usage);
  }

  /** The session's tool server ends without a word, as when its host is closed. */
  disconnect(session: string): void {
    this.connected.delete(session);
  }

  /** Damages the record's file with `sql`, as no act of the engine does, so a read that needs what is gone fails. */
  damage(sql: string): void {
    const db = new Database(this.record.path);
    try {
      db.run(sql);
    } finally {
      db.close();
    }
  }

  /** The user clears `session`, and `next` carries it on. */
  clear(session: string, next: string): void {
    const host = this.hostOf(session);
    this.store.sessions.endSession(host, session, null, true);
    this.connected.delete(session);
    this.open(next, null, host);
    continueCleared(this.store, this.ids.get(next)!);
  }

  as(session: string) {
    return messageActs(this.store, { ...PLANNER, host: this.hostOf(session), session: this.ids.get(session)! }, this.signs);
  }

  /** The user's own notice to every session, and its end. */
  readonly user = {
    notice: (text: string, replaces?: string) => sendUserNotice(this.store, { kind: "human" }, this.signs, text, replaces),
    end: (id: string) => endUserNotice(this.store, { kind: "human" }, id),
  };

  /** Tells each session what waits for it, as its next turn does. */
  tell(...sessions: string[]): void {
    for (const session of sessions) takeMessages(this.store, this.ids.get(session)!);
  }

  /** Tells the session the changes on GitHub that wait for it. */
  hear(session: string): void {
    takeOutsideChanges(this.store, this.ids.get(session)!);
  }

  issue(title: string): string {
    return this.store.createIssue(PLANNER, { title, labels: [] });
  }

  pullRequest(title: string, number: number): string {
    return this.store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: this.store.mirror.repoId(SYNCER, "."), title, state: "open", remote: REMOTE, remote_id: `P${number}` });
  }

  /** A pull request of tmb's own work, whose checks and reviews are news. */
  ownPullRequest(title: string, number: number): string {
    const feature_id = this.store.createFeature(PLANNER, { name: `feat/${number}`, baseBranch: "main", baseCommit: "abc1234" });
    return this.store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/${number}`, repo_id: this.store.mirror.repoId(SYNCER, "."), title, state: "open", head_commit: "aaa1111", feature_id, link_source: "tmb", remote: REMOTE, remote_id: `P${number}` });
  }

  mirroredIssue(title: string, number: number): string {
    return this.store.mirror.createMirrored(SYNCER, "issue", { title, body: "", remote: REMOTE, remote_id: `I${number}`, remote_url: `https://${REMOTE}/issues/${number}` });
  }

  /** What `login`, or someone the remote does not name, changes on GitHub, news to every open session; returns the change's event. */
  change(kind: "issue" | "comment" | "pull_request", id: string, data: Record<string, unknown>, login?: string): string {
    this.store.mirror.updateMirrored(login === undefined ? SYNCER : { kind: "tmb", source: "syncer", remote: login }, kind, id, data);
    this.route();
    return this.store.history(id).at(-1)!.id;
  }

  failCheck(pullRequest: string, name: string): string {
    this.store.recordFailedChecks(SYNCER, pullRequest, [{ remoteId: `CR-${name}`, name, headCommit: "aaa1111", conclusion: "failure", endedAt: null, url: null }]);
    this.route();
    return this.store.history(this.store.listFailedChecks(pullRequest).find((check) => check.name === name)!.id)[0]!.id;
  }

  review(pullRequest: string, state: string, author: string): string {
    const review = { remoteId: "R1", state, body: "See inside", author, authorAssociation: "NONE", commit: null, submittedAt: "2026-12-01T00:00:00Z", url: null };
    this.store.pullRequestReviews.recordReviews(SYNCER, pullRequest, [review], true, (login) => ({ kind: "tmb", source: "syncer", remote: login }));
    this.route();
    const [held] = this.db.query("SELECT id FROM pull_request_reviews WHERE pull_request_id = ?").all(pullRequest) as { id: string }[];
    return this.store.history(held!.id).at(-1)!.id;
  }

  private route(): void {
    routeOutsideChanges(this.store, [...this.ids.values()][0]!, this.signs);
  }

  /** A comment another person writes on GitHub, news to every open session; returns the change's event. */
  comment(on: { issue_id: string } | { pull_request_id: string }, body: string): string {
    this.changes += 1;
    const id = this.store.mirror.createMirrored(SYNCER, "comment", { ...on, kind: "comment", body, url: `https://${REMOTE}/issues/1#c${this.changes}`, remote: REMOTE, remote_id: `C${this.changes}`, remote_author: "octocat", author_association: "OWNER" });
    this.route();
    return this.store.history(id)[0]!.id;
  }

  list(query = "", offset = 0): MessageThreads {
    const filters: MessageFilters = parseMessageFilters(new URLSearchParams(query));
    return this.queries.messageThreads(this.signs, filters, offset);
  }

  detail(id: string): MessageThreadDetail | null {
    return this.queries.messageThread(this.signs, (session) => hearingOf(this.record.dir, session, (host) => (this.wakeHosts.has(host) ? () => {} : undefined)), id);
  }

  thread(id: string): MessageThread {
    return this.detail(id)!.thread;
  }

  issueDetail(id: string) {
    return this.queries.issueDetail(id);
  }

  close(): void {
    this.db.close();
    this.record.close();
  }
}
