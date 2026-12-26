// A record of messages between planner sessions, made through the engine's own acts, for the tests of the Messages page and its reads.
import { Database } from "bun:sqlite";
import { type MessageFilters, type MessageThread, type MessageThreadDetail, type MessageThreads, parseMessageFilters, RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor, Store } from "../../../src/engine/index.ts";
import { continueCleared, messageActs, openRecord, routeOutsideChanges, takeMessages, takeOutsideChanges } from "../../lib/record.ts";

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

  /** The session's tool server ends without a word, as when its host is closed. */
  disconnect(session: string): void {
    this.connected.delete(session);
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

  /** A comment another person writes on GitHub, news to every open session; returns the change's event. */
  comment(on: { issue_id: string } | { pull_request_id: string }, body: string): string {
    this.changes += 1;
    const id = this.store.mirror.createMirrored(SYNCER, "comment", { ...on, kind: "comment", body, url: `https://${REMOTE}/issues/1#c${this.changes}`, remote: REMOTE, remote_id: `C${this.changes}`, remote_author: "octocat", author_association: "OWNER" });
    routeOutsideChanges(this.store, [...this.ids.values()][0]!, this.signs);
    return this.store.history(id)[0]!.id;
  }

  list(query = "", offset = 0): MessageThreads {
    const filters: MessageFilters = parseMessageFilters(new URLSearchParams(query));
    return this.queries.messageThreads(this.signs, filters, offset);
  }

  detail(id: string): MessageThreadDetail | null {
    return this.queries.messageThread(this.signs, id);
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
