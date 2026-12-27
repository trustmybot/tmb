// What a tool's answer gives of a post by a stranger (`PostRow` 4 in record/post-row.ts): who wrote it,
// their role, the link and the facts the remote sets, and none of the words the stranger chose. The
// record keeps every word, and the code's own logic reads it there; only the answers go through here.
import { type Comment, type FailedCheck, type Issue, type IssueProgress, type IssueSummary, keptEditors, type PullRequest, type PullRequestReview, type SearchHit, type StoredEvent, type Store } from "../../record/index.ts";
import { postRow, repoOfPost, reviewWriterOf, strangerOf, TEXT_WITHHELD, type Writer, writerOf } from "../../session/index.ts";
import { type LoginsByRepo, loginsByRepo, type Settings } from "../../workspace/index.ts";
import type { ShownPendingChange } from "../errors.ts";

/** What stands in an answer beside a text left out. */
type WithheldMark = { remoteAuthor: string | null; authorAssociation: string; textWithheld: string };
/** An item as an answer gives it: whole, or marked and without its writer's words. */
export type Shown<T> = T & { textWithheld?: string };
/** An issue as an answer gives it; a stranger's has a null `remoteAuthor` when the remote names no account. */
export type ShownIssue = Omit<Issue, "remoteAuthor"> & { remoteAuthor?: string | null; textWithheld?: string };
/** An issue in a list; one by a stranger names its writer and link, which any other leaves out. */
export type ShownSummary = Shown<IssueSummary> & { remoteAuthor?: string | null; authorAssociation?: string; remoteUrl?: string | null };
/** Who wrote a stranger's issue, on an answer that names the issue without being it. */
type IssueWriter = { remoteAuthor: string | null; authorAssociation: string; remoteUrl: string | null };
/** A search hit; `issueWriter` stands on a hit whose text is shown or another's, when a stranger wrote the title of the issue it names. */
export type ShownHit = SearchHit & { textWithheld?: string; remoteAuthor?: string | null; authorAssociation?: string | null; remoteUrl?: string | null; url?: string | null; issueWriter?: IssueWriter };
/** An event of an issue's history; `withheld` names the fields left out of its data. */
export type ShownEvent = StoredEvent & { withheld?: string[]; remoteAuthor?: string | null; authorAssociation?: string; url?: string | null; textWithheld?: string };

const roleOf = ({ role }: Writer): string => role ?? "unknown";
const markOf = (writer: Writer): WithheldMark => ({ remoteAuthor: writer.login, authorAssociation: roleOf(writer), textWithheld: TEXT_WITHHELD });
const issueWriterOf = (writer: Writer): IssueWriter => ({ remoteAuthor: writer.login, authorAssociation: roleOf(writer), remoteUrl: writer.url });

/** The fields of each kind of record that hold its writer's words, or text made from them, by their names in an event's data. */
const WORDS = {
  // GitHub names an issue's linked branch after its title.
  issue: ["title", "body", "linked_branches", "agent_family"],
  comment: ["body", "path", "diff_hunk", "agent_family"],
  pull_request: ["title", "body", "head_branch", "head_remote", "agent_family"],
  pull_request_review: ["body"],
  // The names of a check and of the tests that failed in it come from the pull request's own code.
  failed_check: ["name", "workflow", "failures"],
  passed_check: ["name", "workflow"],
  // What a change would replace: the issue's own text, or a value set on the remote. Of a title or a body its value too (`wordsIn`).
  pending_change: ["base", "theirs"],
  remote_edit: ["theirs", "agent_family"],
} as const;

/** Whether a change of this field is of the issue's own text: the value the Human asks for is then an edit of it, so it may repeat its writer's words. */
const isOfText = (field: unknown): boolean => field === "title" || field === "body";
/** The fields that hold the writer's words in the events of one record, of which `first` is the first. */
const wordsIn = (kind: keyof typeof WORDS, first: StoredEvent): readonly string[] => (kind === "pending_change" && isOfText(first.data.field) ? [...WORDS[kind], "value"] : WORDS[kind]);

/** Leaves strangers' words out of the answers of one call. */
export class TextWithholder {
  private readonly logins: LoginsByRepo;

  /** `settings` are the ones in force, for a caller that holds them already, as when the config file cannot be read. */
  constructor(
    private readonly store: Store,
    settings?: Settings,
  ) {
    this.logins = loginsByRepo(store, settings);
  }

  /** Whether an issue's text was written on the remote by someone other than the project's account. */
  isOthersIssue(id: string): boolean {
    return (writerOf(this.store, "issue", id, this.logins)?.row ?? 1) >= 3;
  }

  issue(issue: Issue): ShownIssue {
    const stranger = strangerOf(this.store, "issue", issue.id, this.logins);
    if (stranger === null) return issue;
    const { linkedBranches: _branches, author: _author, ...facts } = issue;
    return { ...facts, title: "", body: "", ...markOf(stranger) };
  }

  /** A stranger's issue's pending changes: one of its title or body says only that it waits and how, with neither the text asked for nor the one it would replace. */
  pending<T extends ShownPendingChange & { held?: unknown }>(issueId: string, changes: readonly T[]): T[] {
    if (changes.length === 0 || strangerOf(this.store, "issue", issueId, this.logins) === null) return [...changes];
    return changes.map((change) => {
      if (!isOfText(change.field)) return change;
      const { value: _value, base: _base, theirs: _theirs, held: _held, ...facts } = change;
      return facts as unknown as T;
    });
  }

  /** A title and a state that name an issue, such as one whose task changed a file. */
  named<T extends { id: string; title: string }>(issue: T): T & Partial<IssueWriter> & { textWithheld?: string } {
    const stranger = strangerOf(this.store, "issue", issue.id, this.logins);
    return stranger === null ? issue : { ...issue, title: "", ...issueWriterOf(stranger), textWithheld: TEXT_WITHHELD };
  }

  summary(issue: IssueSummary): ShownSummary {
    const named = this.named(issue);
    return named.textWithheld === undefined ? named : { ...named, snippet: "" };
  }

  comment(comment: Comment): Shown<Comment> {
    const stranger = strangerOf(this.store, "comment", comment.id, this.logins);
    if (stranger === null) return comment;
    const { path: _path, author: _author, ...facts } = comment;
    return { ...facts, body: "", ...markOf(stranger) };
  }

  pullRequest(pullRequest: PullRequest): Shown<PullRequest> {
    const stranger = strangerOf(this.store, "pull_request", pullRequest.id, this.logins);
    if (stranger === null) return pullRequest;
    const { title: _title, body: _body, headBranch: _branch, author: _author, ...facts } = pullRequest;
    return { ...facts, ...markOf(stranger) };
  }

  /** A review with no text has nothing to leave out, so it carries no note. */
  review(review: PullRequestReview): Shown<PullRequestReview> {
    const writer = this.reviewWriter(review);
    if (writer.row !== 4 || review.body === undefined) return review;
    const { body: _body, ...facts } = review;
    return { ...facts, ...markOf(writer) };
  }

  private reviewWriter({ pullRequestId, remoteAuthor, authorAssociation, url }: Pick<PullRequestReview, "pullRequestId" | "remoteAuthor" | "authorAssociation" | "url">): Writer {
    return reviewWriterOf(this.store, { pull_request_id: pullRequestId, remote_author: remoteAuthor, author_association: authorAssociation, url }, this.logins);
  }

  /** The progress of an issue: an outcome's evidence is the text of the issue's body, so a stranger's is left out and its status stays. */
  progress(issueId: string, progress: IssueProgress): IssueProgress {
    if (progress.outcomes === null || strangerOf(this.store, "issue", issueId, this.logins) === null) return progress;
    return { ...progress, outcomes: progress.outcomes.map(({ status }) => ({ status, evidence: "" })) };
  }

  /** A hit without the snippet a stranger wrote, and without the title of a stranger's issue. */
  hit(found: SearchHit): ShownHit {
    const hit: ShownHit = found.kind === "pull_request_review" ? { ...found, authorAssociation: found.authorAssociation ?? "unknown" } : found;
    const opener = found.issueId === null ? null : strangerOf(this.store, "issue", found.issueId, this.logins);
    if (found.kind === "issue") return opener === null ? hit : ({ ...hit, title: "", snippet: "", ...issueWriterOf(opener), textWithheld: TEXT_WITHHELD } as ShownHit);
    const writer = this.hitWriter(found);
    return {
      ...hit,
      ...(opener === null ? {} : { title: "", issueWriter: issueWriterOf(opener), textWithheld: TEXT_WITHHELD }),
      ...(writer === null ? {} : { snippet: "", ...markOf(writer), url: writer.url }),
    } as ShownHit;
  }

  /** The stranger who wrote the text a hit found; null for any other writer, and for a task's or a doc's. */
  private hitWriter(hit: SearchHit): Writer | null {
    if (hit.kind === "comment") return strangerOf(this.store, "comment", hit.id, this.logins);
    if (hit.kind !== "pull_request_review") return null;
    const url = this.store.pullRequestReviews.list(hit.pullRequestId).find(({ id }) => id === hit.id)?.url;
    const writer = this.reviewWriter({ pullRequestId: hit.pullRequestId, remoteAuthor: hit.remoteAuthor, authorAssociation: hit.authorAssociation, url });
    return writer.row === 4 ? writer : null;
  }

  /**
   * The events of one record. Who wrote it is read from what the record holds now, so an event from
   * before the record kept a writer is judged as a new one, and a stranger's title stays out whoever last changed it.
   */
  events(events: readonly StoredEvent[]): ShownEvent[] {
    const first = events[0];
    if (first === undefined || !(first.recordKind in WORDS)) return [...events];
    const kind = first.recordKind as keyof typeof WORDS;
    const stranger = this.eventsWriter(kind, first.recordId, events);
    if (stranger === null) return [...events];
    const words = wordsIn(kind, first);
    return events.map((event) => {
      const withheld = Object.keys(event.data).filter((field) => words.includes(field));
      if (withheld.length === 0) return event;
      const data = Object.fromEntries(Object.entries(event.data).filter(([field]) => !withheld.includes(field)));
      return { ...event, data, withheld, ...markOf(stranger), url: stranger.url };
    });
  }

  private eventsWriter(kind: keyof typeof WORDS, id: string, events: readonly StoredEvent[]): Writer | null {
    if (kind === "pull_request_review") {
      const writer = reviewWriterOf(this.store, Object.assign({}, ...events.map(({ data }) => data)) as Record<string, unknown>, this.logins);
      return writer.row === 4 ? writer : null;
    }
    if (kind === "pending_change") return strangerOf(this.store, "issue", String(events[0]?.data.issue_id), this.logins);
    if (kind === "remote_edit") return this.editorWithheld(id, events);
    // A passed check never changes, so its first event names its pull request.
    if (kind === "passed_check") return this.pullRequestCodeWriter(String(events[0]?.data.pull_request_id));
    if (kind !== "failed_check") return strangerOf(this.store, kind, id, this.logins);
    const check = this.store.getFailedCheck(id);
    return check === null ? null : this.checkWriter(check);
  }

  /** Of the edits of a text of the user's, the first by an account that is a stranger to the repository, or whose editor the remote is yet to name; null where there is none. */
  private editorWithheld(id: string, events: readonly StoredEvent[]): Writer | null {
    const edit = this.store.remoteEdits.get(id)!;
    const row = edit.issueId === null ? this.store.mirror.rowOf("comment", edit.commentId!)! : this.store.mirror.rowOf("issue", edit.issueId)!;
    const repoId = String(repoOfPost(this.store, row));
    const writer = (login: string | null): Writer => {
      const role = login === null ? null : this.store.accounts.roleOf(repoId, login);
      return { row: postRow(login, role, this.logins(repoId), null), login, role, url: String(edit.issueId === null ? row.url : row.remote_url) };
    };
    let isNamed = true;
    for (const { data } of events) {
      if ("theirs" in data) {
        if (!isNamed) return writer(null);
        isNamed = false;
      }
      if (typeof data.editors !== "string") continue;
      const editors = keptEditors(data.editors);
      const stranger = editors.map(({ login }) => writer(login)).find((each) => each.row === 4);
      if (stranger !== undefined || (data.sure !== true && editors.every(({ yours }) => yours))) return stranger ?? writer(null);
      isNamed = true;
    }
    return isNamed ? null : writer(null);
  }

  /**
   * The stranger whose code chose a failed check's names; null for none. On a base branch the project's own code did, and on a
   * merge queue's commit that of each pull request in it, so one stranger's is enough.
   */
  checkWriter({ id, ranOn, pullRequestId }: Pick<FailedCheck, "id" | "ranOn" | "pullRequestId">): Writer | null {
    if (ranOn === "base_branch") return null;
    const pullRequestIds = pullRequestId === null ? this.store.failedChecks.pullRequestsTiedTo(id) : [pullRequestId];
    return pullRequestIds.map((each) => this.pullRequestCodeWriter(each)).find((writer) => writer !== null) ?? null;
  }

  /**
   * The stranger whose pull request this is; null for any other. A pull request tmb linked to its
   * own work runs the project's code, whoever's account opened it.
   */
  private pullRequestCodeWriter(pullRequestId: string): Writer | null {
    if (this.store.mirror.rowOf("pull_request", pullRequestId)?.link_source === "tmb") return null;
    return strangerOf(this.store, "pull_request", pullRequestId, this.logins);
  }

  /** What a failed check's answer gives of its names: none of them when a stranger's code chose them. */
  checkNames(check: FailedCheck): { name: string; failures: string[] | null } & Partial<WithheldMark> {
    const stranger = this.checkWriter(check);
    return stranger === null ? { name: check.name, failures: check.failures } : { name: "", failures: null, ...markOf(stranger) };
  }
}
