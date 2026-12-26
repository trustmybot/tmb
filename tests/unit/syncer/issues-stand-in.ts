// GitHub as a stand-in that opens issues and takes comments on them: it holds what it was sent, lists it, and takes edits. No network, no `gh`.
import type { RemoteIssueWriter } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Request, syncProject, writeIssue } from "../../../src/syncer/index.ts";
import type { Send } from "../../../src/syncer/transport.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, REMOTE } from "./sync-fixtures.ts";

export type RawIssue = Record<string, any>;
export const refusal = (status: number, message: string, headers: Record<string, string> = {}, errors: unknown[] = []): Answer => ({ sent: true, status, headers, body: JSON.stringify({ message, errors }) });
export const unreachable: Answer = { sent: false, why: "no_network", said: "dial tcp: lookup api.github.com: no such host" };
export const timedOut: Answer = { sent: false, why: "no_network", said: "gh timed out" };

const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

type InTheWay<Given> = (given: Given) => Answer | undefined | Promise<Answer | undefined>;

export class IssuesStandIn {
  readonly issues: RawIssue[] = [];
  readonly milestones: RawIssue[] = [];
  /** Every request that opens an issue, as sent. */
  readonly opened: Record<string, unknown>[] = [];
  readonly comments: RawIssue[] = [];
  /** Every request that posts a comment, as sent, with the path it was sent to. */
  readonly commented: { path: string; body: string }[] = [];
  readonly edits: Record<string, unknown>[] = [];
  readonly asked: Request[] = [];
  /** `opening` answers in place of the request that opens an issue, before it lands; `landed` once it landed, in place of its answer; `listing` in place of the issues list. `commenting`, `commentLanded` and `commentListing` do so for comments. */
  inTheWay: { opening?: InTheWay<Record<string, unknown>>; landed?: InTheWay<RawIssue>; listing?: InTheWay<void>; commenting?: InTheWay<Record<string, unknown>>; commentLanded?: InTheWay<RawIssue>; commentListing?: InTheWay<void> } = {};
  /** The names GitHub knows as labels and as people it can assign; null takes any. */
  known: { labels: string[] | null; assignees: string[] | null } = { labels: null, assignees: null };

  constructor(readonly login = "me") {}

  open(fields: Record<string, unknown>, by = this.login): RawIssue {
    const number = this.issues.length + 1;
    const issue: RawIssue = {
      node_id: `I${number}`, number, html_url: `https://${REMOTE}/issues/${number}`, title: "", body: "", state: "open", state_reason: null, labels: [], assignees: [], milestone: null,
      user: { login: by }, author_association: "OWNER", created_at: now(), updated_at: now(),
    };
    this.issues.push(issue);
    this.take(issue, fields);
    return issue;
  }

  comment(number: number, body: string, by = this.login): RawIssue {
    const id = this.comments.length + 1;
    const comment: RawIssue = { node_id: `C${id}`, html_url: `https://${REMOTE}/issues/${number}#issuecomment-${id}`, body: body.replaceAll("\n", "\r\n"), user: { login: by }, author_association: "OWNER", created_at: now(), updated_at: now() };
    this.comments.push(comment);
    this.issues[number - 1]!.updated_at = now();
    return comment;
  }

  private take(issue: RawIssue, fields: Record<string, any>): void {
    const { labels, assignees, milestone, type, ...plain } = fields;
    const taken = (names: string[], known: string[] | null) => names.filter((name) => known === null || known.includes(name));
    Object.assign(issue, plain, { updated_at: now() });
    if (typeof plain.title === "string") issue.title = plain.title.trim();
    if (typeof plain.body === "string") issue.body = plain.body.replaceAll("\n", "\r\n");
    if (labels !== undefined) issue.labels = taken(labels, this.known.labels).map((name) => ({ name }));
    if (assignees !== undefined) issue.assignees = taken(assignees, this.known.assignees).map((login) => ({ login }));
    if (milestone !== undefined) issue.milestone = this.milestones.find(({ number }) => number === milestone) ?? null;
    if (type !== undefined) issue.type = type === null ? null : { name: type };
  }

  /** Every answer names GitHub's time, as the real one's `date` header does. */
  readonly ask: Ask = async (request) => {
    const date = new Date().toUTCString();
    const answer = await this.answer(request);
    return answer.sent ? { ...answer, headers: { date, ...answer.headers } } : answer;
  };

  private readonly answer: Ask = async (request) => {
    this.asked.push(request);
    if (request.graphql !== undefined) {
      const ids = (request.graphql.variables.ids ?? []) as string[];
      return ok({ data: { nodes: ids.map((id) => ({ id, state: this.issues.find((issue) => issue.node_id === id)?.state.toUpperCase(), timelineItems: { nodes: [] }, timeline: { nodes: [] }, fieldTimeline: { nodes: [] } })) } });
    }
    const one = /\/issues\/(\d+)$/.exec(request.path);
    if (one !== null) return ok(this.issues[Number(one[1]) - 1]);
    if (request.path.includes("/milestones")) return ok(this.milestones);
    const since = new URLSearchParams(request.path.split("?")[1]).get("since");
    if (request.path.includes("/issues/comments?")) return (await this.inTheWay.commentListing?.()) ?? ok(this.comments.filter(({ updated_at }) => since === null || updated_at >= since).toSorted((a, b) => b.updated_at.localeCompare(a.updated_at)));
    if (!request.path.includes("/issues?")) return ok([]);
    const answer = ok(this.issues.filter(({ state, updated_at }) => (state === "open" || !request.path.includes("state=open")) && (since === null || updated_at >= since)));
    return (await this.inTheWay.listing?.()) ?? answer;
  };

  readonly send: Send = async ({ method, path, fields }) => {
    if (method === "POST" && path === "repos/trustmybot/tmb/issues") {
      this.opened.push(fields);
      const refused = await this.inTheWay.opening?.(fields);
      if (refused !== undefined) return refused;
      const issue = this.open(fields);
      return (await this.inTheWay.landed?.(structuredClone(issue))) ?? { ...ok(issue), status: 201 } as Answer;
    }
    const commentsOf = /\/issues\/(\d+)\/comments$/.exec(path);
    if (method === "POST" && commentsOf !== null) {
      const body = String(fields.body);
      this.commented.push({ path, body });
      const refused = await this.inTheWay.commenting?.(fields);
      if (refused !== undefined) return refused;
      const comment = this.comment(Number(commentsOf[1]), body);
      return (await this.inTheWay.commentLanded?.(structuredClone(comment))) ?? { ...ok(comment), status: 201 } as Answer;
    }
    this.edits.push(fields);
    const issue = this.issues[Number(path.split("/").at(-1)) - 1]!;
    this.take(issue, fields);
    return ok(issue);
  };

  readonly writer: RemoteIssueWriter = (target, edit, beforeSend) => writeIssue({ target, edit, beforeSend, ask: this.ask, send: this.send });

  /** A whole sync against this stand-in; `more` may change its options. */
  sync(more: Parameters<typeof syncProject>[1] = {}): ReturnType<typeof syncProject> {
    return syncProject(dir, { askFor: () => this.ask, issueWriterFor: () => this.writer, sendFor: () => this.send, force: true, ...more });
  }
}
