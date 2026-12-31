// Feedback drafts: a report drafted and kept as the Human read it, and sent only after their yes,
// by filing the issue through `gh` or opening the filled-in bug form.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { bareIdRefusal, findBareIds } from "../platform/index.ts";
import { type Actor, type Store } from "../record/index.ts";
import type { FeedbackEnv } from "./environment.ts";
import { type BugForm, builtInBugForm, type KnownField, parseForm, readBugForm } from "./form.ts";
import { findMatches, matchDetail, type ReportMatch, type Signature, signatureOf, type SkippedSearch } from "./matches.ts";
import { type CleanPaths, formLink, issueBody, type ReportFacts, type ReportInput, reportTitle, reportValues } from "./report.ts";

/** A drafted report, kept as it was shown, so what is sent is exactly what the Human read. */
export type Draft = {
  id: string;
  createdAt: string;
  title: string;
  /** The issue body for the CLI route, in the form's headings: the report as the Human reads it. */
  body: string;
  /** The values tmb filled in, cleaned, for the form link: only the fields the form has. */
  values: Partial<Record<KnownField, string>>;
  form: { file: string; source: BugForm["source"]; fallbackReason: string | null };
  /** The failure this report is about, for finding earlier reports of it; null when it names no error. */
  signature: Signature | null;
  /** Earlier reports and open issues that may be the same failure, found when the draft was made. */
  matches: ReportMatch[];
  /** The searches for matches that did not run, and why. */
  searchSkipped: SkippedSearch[];
  /**
   * Set once the report is out: the issue's link, or the form that was opened; or, when the Human
   * added it to a match, the comment's link, or the match that was opened for them to add to.
   */
  sent: { at: string; route: "issue" | "form" | "comment" | "match"; url: string } | null;
};

/** tmb refused to send a draft because it holds a bare record id; GitHub was never asked. */
export class BareIdError extends Error {
  override readonly name = "BareIdError";
}

/** Throws a BareIdError when the draft's title or body, or `text`, holds a bare record id. */
function refuseBareIds(draft: Draft, where: string, text: string): void {
  const bareIds = findBareIds(text);
  if (bareIds.length > 0) throw new BareIdError(`${bareIdRefusal(where, bareIds)}. Draft it again without them.`);
}

/** What became of a sent draft, for a refusal to send it again. */
export function sentLine(sent: NonNullable<Draft["sent"]>): string {
  switch (sent.route) {
    case "issue":
      return `filed: ${sent.url}`;
    case "form":
      return "opened as a form";
    case "comment":
      return `added to a match: ${sent.url}`;
    case "match":
      return `opened at a match to add to: ${sent.url}`;
  }
}

const ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

export function draftsDir(stateDir: string): string {
  return path.join(stateDir, "feedback");
}

/** The file that holds a draft's report, for the Human to read and, for a long one, to attach. */
export function draftReportFile(stateDir: string, id: string): string {
  return path.join(draftsDir(stateDir), `${id}.md`);
}

function draftFile(stateDir: string, id: string): string {
  return path.join(draftsDir(stateDir), `${id}.json`);
}

function newDraftId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

export function writeAtomic(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, file);
}

function saveDraft(stateDir: string, draft: Draft): void {
  writeAtomic(draftFile(stateDir, draft.id), JSON.stringify(draft, null, 2) + "\n");
}

export function readDraft(stateDir: string, id: string): Draft | null {
  if (!ID_PATTERN.test(id)) return null;
  try {
    const draft = JSON.parse(readFileSync(draftFile(stateDir, id), "utf8")) as Draft;
    // A draft from before matches were searched for has none.
    return { ...draft, signature: draft.signature ?? null, matches: draft.matches ?? [], searchSkipped: draft.searchSkipped ?? [] };
  } catch {
    return null;
  }
}

/** The kinds of the newest events in the record, oldest first; never their content. */
export const RECENT_EVENT_KINDS = 10;

/** What the report says about where tmb ran. */
export function reportFacts(env: FeedbackEnv, store: Store | null): ReportFacts {
  let hosts: string[] = [];
  try {
    hosts = env.hosts();
  } catch {
    // A host that cannot say its version is left out; the report says what is known.
  }
  return { versionLine: env.versionLine, os: env.os(), hosts, eventKinds: store === null ? [] : store.recentEventKinds(RECENT_EVENT_KINDS) };
}

/**
 * Drafts a report: reads the form, fills in what tmb knows, cleans it, looks for earlier or
 * matching reports, and keeps it as a file the Human can read. Sends nothing. The signature comes
 * from the input's command and error unless `signatureFrom` names the error that failed, as when
 * the error field also says when it happened.
 */
export async function draftReport(
  env: FeedbackEnv,
  input: ReportInput,
  context: { store: Store | null; projectDir: string | null; signatureFrom?: { command: string | null; error: string | null }; mcp?: { githubQuery: string | null } },
): Promise<Draft & { file: string }> {
  const paths: CleanPaths = { home: env.home, project: context.projectDir };
  // What the record says is read before the form's download, while the caller's record is surely open.
  const facts = reportFacts(env, context.store);
  const from = context.signatureFrom ?? { command: input.command ?? null, error: input.error ?? null };
  const signature = signatureOf(from.command, from.error, paths);
  const search = findMatches(env, signature, context.store, context.mcp && { text: context.mcp.githubQuery, paths });
  const form = context.mcp === undefined ? await readBugForm(env.fetchForm) : parseForm(builtInBugForm, "built-in copy");
  const all = reportValues(input, facts, paths);
  // A field the form no longer has is not sent.
  const values = Object.fromEntries(form.fields.filter((field) => Object.hasOwn(all, field.id)).map((field) => [field.id, all[field.id as KnownField]]));
  const now = env.now();
  const draft: Draft = {
    id: newDraftId(now),
    createdAt: now.toISOString(),
    title: reportTitle(form, all),
    body: issueBody(form, values),
    values,
    form: { file: form.file, source: form.source, fallbackReason: form.fallbackReason },
    signature,
    matches: search.matches,
    searchSkipped: search.skipped,
    sent: null,
  };
  saveDraft(env.stateDir, draft);
  const file = draftReportFile(env.stateDir, draft.id);
  writeAtomic(file, `# ${draft.title}\n\n${draft.body}`);
  return { ...draft, file };
}

/** The draft as the Human reads it before saying yes or no. */
export function draftText(draft: Draft): string {
  return `Title: ${draft.title}\n\n${draft.body.trimEnd()}`;
}

/** Where a report goes, and how it gets there. */
export function routeLine(env: FeedbackEnv, deferAuth = false): { route: "issue" | "form" | "pending"; line: string } {
  const repo = `${env.repo.owner}/${env.repo.name}`;
  if (deferAuth) {
    return { route: "pending", line: `It becomes a public issue on ${repo}, filed by the GitHub CLI if signed in. Otherwise, tmb opens the filled-in bug form for you to submit.` };
  }
  return env.github.signedIn()
    ? { route: "issue", line: `It becomes a public issue on ${repo}, filed by the GitHub CLI from the account gh is signed in as.` }
    : { route: "form", line: `It opens ${repo}'s bug form on GitHub, filled in; it becomes a public issue when you submit it there.` };
}

export type SendResult =
  | { route: "issue"; url: string }
  | { route: "form"; url: string; opened: boolean; shortened: boolean; file: string };

/**
 * Sends a draft the Human said yes to: files the issue when `gh` is signed in, else opens the
 * filled-in form. Keeps it in the record when there is one. For an opened form tmb cannot know
 * whether the user pressed submit, so the record says opened, not sent.
 */
export function sendDraft(env: FeedbackEnv, draft: Draft, record: { store: Store; actor: Actor } | null): SendResult {
  if (draft.sent !== null) throw new Error(`report ${draft.id} was already ${sentLine(draft.sent)}`);
  // The maintainers on GitHub cannot open a record id of this project.
  refuseBareIds(draft, `report ${draft.id}'s title or body`, `${draft.title}\n${draft.body}`);
  const at = env.now().toISOString();
  let result: SendResult;
  if (env.github.signedIn()) {
    const url = env.github.createIssue(env.repo, draft.title, draft.body);
    result = { route: "issue", url };
    draft.sent = { at, route: "issue", url };
  } else {
    const file = draftReportFile(env.stateDir, draft.id);
    const shownFile = file.startsWith(env.home) ? `~${file.slice(env.home.replace(/[\\/]+$/, "").length)}` : file;
    const link = formLink(env.repo, draft.form.file, draft.title, draft.values, shownFile);
    const opened = env.openUrl(link.url);
    result = { route: "form", url: link.url, opened, shortened: link.shortened, file };
    draft.sent = { at, route: "form", url: link.url };
  }
  saveDraft(env.stateDir, draft);
  if (record !== null) {
    // A filed report keeps its link; for an opened form tmb cannot know whether it was sent (trustmybot/tmb#408).
    record.store.recordFeedbackReport(record.actor, {
      route: result.route,
      url: result.route === "issue" ? result.url : null,
      detail: { ...(result.route === "issue" ? { title: draft.title } : { title: draft.title, opened: result.opened }), signature: draft.signature },
    });
  }
  return result;
}

export type AddResult = { route: "comment"; url: string; issue: string } | { route: "match"; url: string; opened: boolean };

/** The comment that adds a draft to a match: the draft's details under a line that says what it is. */
export function matchComment(draft: Draft): string {
  return `Another report of this failure, from tmb feedback:\n\n${draft.body.trimEnd()}\n`;
}

/**
 * Adds a draft the Human said yes to to one of its matches instead of filing a new report: with
 * `gh` signed in, comments on the match with the draft's details; else opens the match's link for
 * the Human to add to. Keeps the choice in the record, under the match's link and the draft's
 * signature, so the next search finds it too.
 */
export function addToMatch(env: FeedbackEnv, draft: Draft, matchUrl: string, record: { store: Store; actor: Actor } | null): AddResult {
  if (draft.sent !== null) throw new Error(`report ${draft.id} was already ${sentLine(draft.sent)}`);
  const match = draft.matches.find((one) => one.url !== null && one.url === matchUrl.trim());
  if (match === undefined || match.url === null) {
    const links = draft.matches.flatMap((one) => (one.url === null ? [] : [one.url]));
    throw new Error(`${matchUrl} is not one of report ${draft.id}'s matches${links.length === 0 ? "; it has none to add to" : `: ${links.join(", ")}`}`);
  }
  // The comment is public on GitHub too, and the match's link is opened for the Human to paste the draft into.
  refuseBareIds(draft, `report ${draft.id}'s body`, matchComment(draft));
  const at = env.now().toISOString();
  let result: AddResult;
  if (env.github.signedIn()) {
    const comment = env.github.commentIssue(match.url, matchComment(draft));
    result = { route: "comment", url: comment, issue: match.url };
    draft.sent = { at, route: "comment", url: comment };
  } else {
    result = { route: "match", url: match.url, opened: env.openUrl(match.url) };
    draft.sent = { at, route: "match", url: match.url };
  }
  saveDraft(env.stateDir, draft);
  if (record !== null) {
    record.store.recordFeedbackReport(record.actor, {
      route: result.route,
      url: match.url,
      detail: result.route === "comment" ? { ...matchDetail(match), comment: result.url, signature: draft.signature } : { ...matchDetail(match), opened: result.opened, signature: draft.signature },
    });
  }
  return result;
}
