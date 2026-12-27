// GitHub as a stand-in that opens issues and takes comments on them: it holds what it was sent, lists it, and takes edits. A repository can be
// renamed and an issue transferred: a read of the old address is answered as gh follows the redirect, and a write there gets the redirect
// itself. No network, no `gh`.
import type { RemoteIssueWriter } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Request, syncProject, writeIssue } from "../../../src/syncer/index.ts";
import type { Send } from "../../../src/syncer/transport.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir } from "./sync-fixtures.ts";

export type RawIssue = Record<string, any>;
export const refusal = (status: number, message: string, headers: Record<string, string> = {}, errors: unknown[] = []): Answer => ({ sent: true, status, headers, body: JSON.stringify({ message, errors }) });
export const unreachable: Answer = { sent: false, why: "no_network", said: "dial tcp: lookup api.github.com: no such host" };
export const timedOut: Answer = { sent: false, why: "no_network", said: "gh timed out" };

const HOST = "https://github.com";
const FIRST_NAME = "trustmybot/tmb";
const now = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

/** Whether a request asks who edited the texts of items. */
export const asksEdits = (request: Request): boolean => request.graphql?.query.includes("userContentEdits") === true;

type InTheWay<Given> = (given: Given) => Answer | undefined | Promise<Answer | undefined>;

/** An edit as sent, with the path it was sent to. */
type Edited = { path: string; fields: Record<string, unknown> };
type Version = { by: string; at: string; text: string };

export class IssuesStandIn {
  readonly issues: RawIssue[] = [];
  readonly milestones: RawIssue[] = [];
  /** Every request that opens an issue, as sent. */
  readonly opened: Record<string, unknown>[] = [];
  readonly comments: RawIssue[] = [];
  /** Every request that posts a comment, as sent, with the path it was sent to. */
  readonly commented: { path: string; body: string }[] = [];
  readonly edits: Record<string, unknown>[] = [];
  /** Every edit of a comment, as sent, with the path it was sent to. */
  readonly commentEdits: Edited[] = [];
  readonly asked: Request[] = [];
  /** `opening` answers in place of the request that opens an issue, before it lands; `landed` once it landed, in place of its answer; `listing` in place of the issues list. `commenting`, `commentLanded` and `commentListing` do so for comments. `asking` answers in place of any read; `editing` in place of an edit of an issue or a comment, before it lands, and `edited` once it landed. */
  inTheWay: { opening?: InTheWay<Record<string, unknown>>; landed?: InTheWay<RawIssue>; listing?: InTheWay<void>; commenting?: InTheWay<Record<string, unknown>>; commentLanded?: InTheWay<RawIssue>; commentListing?: InTheWay<void>; asking?: InTheWay<Request>; editing?: InTheWay<Edited>; edited?: InTheWay<Edited> } = {};
  /** The names GitHub knows as labels and as people it can assign; null takes any. */
  known: { labels: string[] | null; assignees: string[] | null } = { labels: null, assignees: null };
  /** How long after an issue was opened the issues list first shows it. */
  listedAfterMs = 0;
  /** How many issues a page of the issues list holds; null for all on one. */
  issuesPerPage: number | null = null;

  /** Where an old address leads: a repository's name to its new one, and an issue's `owner/name/issues/N` to where it was transferred. */
  private readonly led = new Map<string, string>();

  /** Every version of each title and body, the oldest first, with who made it. A text a test sets by itself, and not by `edit`, has none. */
  private readonly versions = new Map<RawIssue, Record<"title" | "body", Version[]>>();

  constructor(readonly login = "me") {}

  private noteVersions(item: RawIssue, by: string): void {
    const held = this.versions.get(item) ?? { title: [], body: [] };
    this.versions.set(item, held);
    for (const field of ["title", "body"] as const) if (typeof item[field] === "string" && held[field].at(-1)?.text !== item[field]) held[field].push({ by, at: item.updated_at, text: item[field] });
  }

  /** Edits an issue or a comment on GitHub's own pages, as `by`. */
  edit(item: RawIssue, texts: { title?: string; body?: string }, by = this.login): void {
    Object.assign(item, texts, { updated_at: now() });
    this.noteVersions(item, by);
  }

  /** What GitHub's GraphQL says of who edited an item: the versions of its text once it was edited, and the renames of an issue. */
  private editsNode(id: string): Record<string, unknown> | null {
    const item = [...this.issues, ...this.comments].find(({ node_id }) => node_id === id);
    if (item === undefined) return null;
    const { title = [], body = [] } = this.versions.get(item) ?? {};
    const edits = body.length < 2 ? [] : body.toReversed().map(({ by, at, text }) => ({ editor: { login: by }, editedAt: at, deletedAt: null, diff: text }));
    const renames = title.slice(1).map(({ by, at, text }, index) => ({ actor: { login: by }, createdAt: at, previousTitle: title[index]!.text, currentTitle: text }));
    return {
      __typename: this.issues.includes(item) ? "Issue" : "IssueComment",
      id,
      author: item.user,
      createdAt: item.created_at,
      lastEditedAt: edits[0]?.editedAt ?? null,
      editor: edits[0]?.editor ?? null,
      includesCreatedEdit: edits.length > 0,
      userContentEdits: { pageInfo: { hasNextPage: false }, nodes: edits },
      renames: { pageInfo: { hasPreviousPage: false }, nodes: renames },
    };
  }

  private nameNow(name: string): string {
    const next = this.led.get(name);
    return next === undefined ? name : this.nameNow(next);
  }

  /** The issue at an address, an old one included. */
  private issueAt(name: string, number: number | string): RawIssue | undefined {
    const address = this.nameNow(`${this.nameNow(name)}/issues/${number}`);
    return this.issues.find(({ html_url }) => html_url === `${HOST}/${address}`);
  }

  private commentsOf(issue: RawIssue): RawIssue[] {
    return this.comments.filter(({ html_url }) => html_url.startsWith(`${issue.html_url}#`));
  }

  private address(issue: RawIssue, url: string): void {
    for (const comment of this.commentsOf(issue)) comment.html_url = comment.html_url.replace(issue.html_url, url);
    issue.html_url = url;
  }

  rename(to: string, from = FIRST_NAME): void {
    const [old, next] = [`${HOST}/${from}/`, `${HOST}/${to}/`];
    for (const issue of this.issues) if (issue.html_url.startsWith(old)) this.address(issue, issue.html_url.replace(old, next));
    this.led.set(from, to);
  }

  /** Moves an issue to another repository, where it has another number and another id. */
  transfer(issue: RawIssue, to: string, number: number): void {
    const from = issue.html_url.slice(HOST.length + 1);
    this.address(issue, `${HOST}/${to}/issues/${number}`);
    this.led.set(from, `${to}/issues/${number}`);
    Object.assign(issue, { number, node_id: `${issue.node_id}-moved` });
  }

  open(fields: Record<string, unknown>, by = this.login, name = this.nameNow(FIRST_NAME)): RawIssue {
    const number = this.issues.length + 1;
    const issue: RawIssue = {
      node_id: `I${number}`, number, html_url: `${HOST}/${name}/issues/${number}`, title: "", body: "", state: "open", state_reason: null, labels: [], assignees: [], milestone: null,
      user: { login: by }, author_association: "OWNER", created_at: now(), updated_at: now(),
    };
    this.issues.push(issue);
    this.take(issue, fields, by);
    return issue;
  }

  comment(number: number, body: string, by = this.login, issue = this.issues[number - 1]!): RawIssue {
    const id = this.comments.length + 1;
    const comment: RawIssue = { node_id: `C${id}`, html_url: `${issue.html_url}#issuecomment-${id}`, body: body.replaceAll(/\r?\n/g, "\r\n"), user: { login: by }, author_association: "OWNER", created_at: now(), updated_at: now() };
    this.comments.push(comment);
    this.noteVersions(comment, by);
    issue.updated_at = now();
    return comment;
  }

  private take(issue: RawIssue, fields: Record<string, any>, by = this.login): void {
    const { labels, assignees, milestone, type, ...plain } = fields;
    const taken = (names: string[], known: string[] | null) => names.filter((name) => known === null || known.includes(name));
    Object.assign(issue, plain, { updated_at: now() });
    if (typeof plain.title === "string") issue.title = plain.title.trim();
    if (typeof plain.body === "string") issue.body = plain.body.replaceAll(/\r?\n/g, "\r\n");
    if (labels !== undefined) issue.labels = taken(labels, this.known.labels).map((name) => ({ name }));
    if (assignees !== undefined) issue.assignees = taken(assignees, this.known.assignees).map((login) => ({ login }));
    if (milestone !== undefined) issue.milestone = this.milestones.find(({ number }) => number === milestone) ?? null;
    if (type !== undefined) issue.type = type === null ? null : { name: type };
    this.noteVersions(issue, by);
  }

  private issuesPage(path: string, issues: RawIssue[]): Answer {
    if (this.issuesPerPage === null) return ok(issues);
    const asked = new URLSearchParams(path.split("?")[1]);
    const at = Number(asked.get("page") ?? 1);
    const sorted = issues.toSorted((a, b) => (asked.get("direction") === "asc" ? 1 : -1) * a.updated_at.localeCompare(b.updated_at));
    asked.set("page", String(at + 1));
    const link: Record<string, string> = sorted.length > at * this.issuesPerPage ? { link: `<${path.split("?")[0]}?${asked}>; rel="next"` } : {};
    return { sent: true, status: 200, headers: link, body: JSON.stringify(sorted.slice((at - 1) * this.issuesPerPage, at * this.issuesPerPage)) };
  }

  /** Every answer names GitHub's time, as the real one's `date` header does. */
  readonly ask: Ask = async (request) => {
    const date = new Date().toUTCString();
    const answer = await this.answer(request);
    return answer.sent ? { ...answer, headers: { date, ...answer.headers } } : answer;
  };

  private readonly answer: Ask = async (request) => {
    this.asked.push(request);
    const answered = await this.inTheWay.asking?.(request);
    if (answered !== undefined) return answered;
    if (request.path === "user") return ok({ login: this.login });
    if (request.graphql !== undefined) {
      const ids = (request.graphql.variables.ids ?? []) as string[];
      if (asksEdits(request)) return ok({ data: { nodes: ids.map((id) => this.editsNode(id)) } });
      return ok({ data: { nodes: ids.map((id) => ({ id, state: this.issues.find((issue) => issue.node_id === id)?.state.toUpperCase(), timelineItems: { nodes: [] }, timeline: { nodes: [] }, fieldTimeline: { nodes: [] } })) } });
    }
    const [, name = "", rest = ""] = /^repos\/([^/]+\/[^/?]+)(.*)$/.exec(request.path) ?? [];
    const here = `${HOST}/${this.nameNow(name)}/`;
    if (rest === "") return ok({ id: this.nameNow(name), full_name: this.nameNow(name) });
    const comment = this.commentAt(name, rest);
    if (comment !== undefined) return comment === null ? refusal(404, "Not Found") : ok(comment);
    const one = /^\/issues\/(\d+)(\/comments)?/.exec(rest);
    if (one !== null) {
      const issue = this.issueAt(name, one[1]!);
      return issue === undefined ? refusal(404, "Not Found") : ok(one[2] === undefined ? issue : this.commentsOf(issue));
    }
    if (request.path.includes("/milestones")) return ok(this.milestones);
    const since = new URLSearchParams(request.path.split("?")[1]).get("since");
    if (request.path.includes("/issues/comments?")) return (await this.inTheWay.commentListing?.()) ?? ok(this.comments.filter(({ html_url, updated_at }) => html_url.startsWith(here) && (since === null || updated_at >= since)).toSorted((a, b) => b.updated_at.localeCompare(a.updated_at)));
    if (!request.path.includes("/issues?")) return ok([]);
    const answer = this.issuesPage(request.path, this.issues.filter(({ html_url, state, created_at, updated_at }) => Date.parse(created_at) + this.listedAfterMs <= Date.now() && html_url.startsWith(here) && (state === "open" || !request.path.includes("state=open")) && (since === null || updated_at >= since)));
    return (await this.inTheWay.listing?.()) ?? answer;
  };

  /** The comment at an address of its own, null where there is none, undefined for any other address. */
  private commentAt(name: string, rest: string): RawIssue | null | undefined {
    const [, id] = /^\/issues\/comments\/(\d+)$/.exec(rest) ?? [];
    return id === undefined ? undefined : (this.comments.find(({ html_url }) => html_url.startsWith(`${HOST}/${this.nameNow(name)}/`) && html_url.endsWith(`#issuecomment-${id}`)) ?? null);
  }

  readonly send: Send = async ({ method, path, fields }) => {
    const [, repo = "", rest = ""] = /^repos\/([^/]+\/[^/]+)(.*)$/.exec(path) ?? [];
    const comment = method === "PATCH" ? this.commentAt(repo, rest) : undefined;
    if (comment !== undefined) {
      this.commentEdits.push({ path, fields });
      const refused = await this.inTheWay.editing?.({ path, fields });
      if (refused !== undefined) return refused;
      if (comment === null) return refusal(404, "Not Found");
      this.edit(comment, { body: String(fields.body).replaceAll(/\r?\n/g, "\r\n") });
      return (await this.inTheWay.edited?.({ path, fields })) ?? ok(comment);
    }
    const [, name = "", number] = /^repos\/([^/]+\/[^/]+)\/issues(?:\/(\d+))?/.exec(path)!;
    const at = number === undefined ? undefined : this.issueAt(name, number);
    if (this.nameNow(name) !== name || (at !== undefined && at.html_url !== `${HOST}/${name}/issues/${number}`)) return refusal(307, "Moved");
    if (method === "POST" && number === undefined) {
      this.opened.push(fields);
      const refused = await this.inTheWay.opening?.(fields);
      if (refused !== undefined) return refused;
      const issue = this.open(fields, this.login, name);
      return (await this.inTheWay.landed?.(structuredClone(issue))) ?? { ...ok(issue), status: 201 } as Answer;
    }
    if (method === "POST" && path.endsWith("/comments")) {
      const body = String(fields.body);
      this.commented.push({ path, body });
      const refused = await this.inTheWay.commenting?.(fields);
      if (refused !== undefined) return refused;
      if (at === undefined) return refusal(404, "Not Found");
      const comment = this.comment(at.number, body, this.login, at);
      return (await this.inTheWay.commentLanded?.(structuredClone(comment))) ?? { ...ok(comment), status: 201 } as Answer;
    }
    this.edits.push(fields);
    const refused = await this.inTheWay.editing?.({ path, fields });
    if (refused !== undefined) return refused;
    this.take(at!, fields);
    return (await this.inTheWay.edited?.({ path, fields })) ?? ok(at);
  };

  readonly writer: RemoteIssueWriter = (target, edit, beforeSend) => writeIssue({ target, edit, beforeSend, ask: this.ask, send: this.send });

  /** A whole sync against this stand-in; `more` may change its options. */
  sync(more: Parameters<typeof syncProject>[1] = {}): ReturnType<typeof syncProject> {
    return syncProject(dir, { askFor: () => this.ask, issueWriterFor: () => this.writer, sendFor: () => this.send, force: true, ...more });
  }
}
