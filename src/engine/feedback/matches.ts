// Earlier or matching reports (trustmybot/tmb#446): before a new report is offered, tmb looks for
// the same failure in the project record's earlier reports and in the open issues on tmb's repo,
// so the Human can add to one instead of filing it again. A search that cannot run never blocks
// a new report: the draft says it was skipped and why.
import { findBareIds } from "../platform/index.ts";
import { postRow, type Store, TEXT_WITHHELD } from "../record/index.ts";
import type { FeedbackEnv, FoundIssue } from "./environment.ts";
import { textOrNull } from "./form.ts";
import { type CleanPaths, cleanText } from "./report.ts";

/** What makes two reports the same failure: the tool or command that failed and the error's first line, both cleaned. */
export type Signature = { command: string | null; errorLine: string };

/** An earlier report or an open issue that may be the same failure. */
export type ReportMatch = {
  /** The issue's link; null for an earlier report whose form tmb opened but cannot know was submitted. */
  url: string | null;
  /** Left out when a stranger to the repo wrote it, or nobody knows who did. */
  title?: string;
  /** Where it was found: the project record's earlier reports, or GitHub's search of the repo's open issues. */
  found: "record" | "github";
  /** When the earlier report was made; null for an issue GitHub found. */
  at: string | null;
  /** The issue's writer, null when unknown, and their role on the repo; both left out for the project's own report. */
  remoteAuthor?: string | null;
  authorAssociation?: string;
  /** Stands in place of a title left out. */
  textWithheld?: string;
};

/** A search that did not run, and why. */
export type SkippedSearch = { where: "record" | "github"; reason: string };

export type MatchSearch = { matches: ReportMatch[]; skipped: SkippedSearch[] };

/** The most issues GitHub's search may add as matches. */
export const GITHUB_MATCH_LIMIT = 5;

/** GitHub refuses a search longer than 256 characters; the error's first line is cut well under it. */
const SEARCH_TEXT_MAX = 200;

/** Text compared without regard to case or whitespace. */
function normalized(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The report's signature, cleaned as the report is; null when there is no error to match on. */
export function signatureOf(command: string | null | undefined, error: string | null | undefined, paths: CleanPaths): Signature | null {
  const errorLine = (error ?? "").split("\n").map((line) => line.trim()).find((line) => line !== "");
  if (errorLine === undefined) return null;
  const trimmedCommand = command?.trim() ?? "";
  return { command: trimmedCommand === "" ? null : cleanText(trimmedCommand, paths), errorLine: cleanText(errorLine, paths) };
}

/** Whether two signatures name the same failing tool or command and the same first line of the error. */
export function sameSignature(a: Signature, b: Signature): boolean {
  return normalized(a.command ?? "") === normalized(b.command ?? "") && normalized(a.errorLine) === normalized(b.errorLine);
}

function storedSignature(data: Record<string, unknown>): Signature | null {
  const signature = data.signature as { command?: unknown; errorLine?: unknown } | undefined;
  if (typeof signature !== "object" || signature === null || typeof signature.errorLine !== "string") return null;
  return { command: typeof signature.command === "string" ? signature.command : null, errorLine: signature.errorLine };
}

/** An issue on the repo as a match: its title only when an owner, member or collaborator of the repo wrote it, as anyone can open one. */
function issueMatch({ url, title, login = null, role = null }: Omit<FoundIssue, "url"> & { url: string | null }, found: ReportMatch["found"], at: string | null): ReportMatch {
  const writer = { remoteAuthor: login || null, authorAssociation: role || "unknown" };
  // The project's own account gets no pass here: this repo is tmb's, not the project's.
  if (postRow(login, role, null, null) === 4) return { url, found, at, ...writer, textWithheld: TEXT_WITHHELD };
  return { url, title, found, at, ...writer };
}

/**
 * What the record keeps of a match a report was added to: its writer, and its title only when issueMatch
 * gave it. A match with no writer gives no title: it is from a draft kept before writers were read, or
 * the project's own report, whose first entry in the record holds its title.
 */
export function matchDetail({ title, remoteAuthor, authorAssociation, textWithheld }: ReportMatch): Record<string, unknown> {
  if (authorAssociation === undefined) return {};
  return { ...(textWithheld === undefined ? { title } : {}), remote_author: remoteAuthor, author_association: authorAssociation };
}

/** The record's earlier reports with the same signature, oldest first, one per issue link. */
function recordMatches(store: Store, signature: Signature): ReportMatch[] {
  const matches: ReportMatch[] = [];
  for (const report of store.listFeedbackReports()) {
    const data = store.history(report.id)[0]?.data ?? {};
    const earlier = storedSignature(data);
    if (earlier === null || !sameSignature(earlier, signature)) continue;
    if (report.url !== null && matches.some((match) => match.url === report.url)) continue;
    const title = typeof data.title === "string" ? data.title : "(no title kept)";
    // tmb or the Human wrote the title of a report filed or opened as a form; any other entry is an issue it was added to.
    const isOwn = report.route === "issue" || report.route === "form";
    matches.push(isOwn ? { url: report.url, title, found: "record", at: report.createdAt } : issueMatch({ url: report.url, title, login: textOrNull(data.remote_author), role: textOrNull(data.author_association) }, "record", report.createdAt));
  }
  return matches;
}

function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim() || "no reason given";
}

function containsPrivateSearchText(text: string, paths: CleanPaths): boolean {
  const hasAuthorizationHeader = /(?:^|[^\w-])(?:proxy-)?authorization[\s"'`]*:/i.test(text);
  return hasAuthorizationHeader || /[\r\n]|[\\/]|<project>|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(text) ||
    cleanText(text, paths) !== text || findBareIds(text).length > 0;
}

/**
 * Looks for the same failure in the record's earlier reports and, with gh signed in, in the open
 * issues on the repo. Never throws: a search that cannot run is listed as skipped, with why.
 */
export function findMatches(
  env: FeedbackEnv,
  signature: Signature | null,
  store: Store | null,
  githubQuery?: { text: string | null; paths: CleanPaths },
): MatchSearch {
  if (signature === null) {
    const reason = "the report names no error to match on";
    return { matches: [], skipped: [{ where: "record", reason }, { where: "github", reason }] };
  }
  const matches: ReportMatch[] = [];
  const skipped: SkippedSearch[] = [];
  if (store === null) skipped.push({ where: "record", reason: "there is no project record here" });
  else {
    try {
      matches.push(...recordMatches(store, signature));
    } catch (error) {
      skipped.push({ where: "record", reason: `the record could not be read: ${reasonOf(error)}` });
    }
  }
  const query = githubQuery === undefined ? signature.errorLine : githubQuery.text;
  if (query === null) {
    skipped.push({ where: "github", reason: "a GitHub search was not requested" });
    return { matches, skipped };
  }
  const normalizedQuery = query.replace(/"/g, " ").replace(/\s+/g, " ").trim();
  if (githubQuery !== undefined && (
    !normalizedQuery || containsPrivateSearchText(query, githubQuery.paths) ||
    containsPrivateSearchText(normalizedQuery, githubQuery.paths)
  )) {
    skipped.push({ where: "github", reason: "the search query must be a public error excerpt without paths, secrets, or private identifiers" });
    return { matches, skipped };
  }
  const text = normalizedQuery.slice(0, SEARCH_TEXT_MAX);
  let signedIn = false;
  try {
    signedIn = env.github.signedIn();
  } catch {
    // A gh that cannot say counts as not signed in.
  }
  if (!signedIn) skipped.push({ where: "github", reason: "the GitHub CLI (gh) is not installed or not signed in" });
  else {
    try {
      for (const issue of env.github.searchIssues(env.repo, text, GITHUB_MATCH_LIMIT).slice(0, GITHUB_MATCH_LIMIT)) {
        if (matches.some((match) => match.url === issue.url)) continue;
        matches.push(issueMatch(issue, "github", null));
      }
    } catch (error) {
      skipped.push({ where: "github", reason: `GitHub's search failed: ${reasonOf(error)}` });
    }
  }
  return { matches, skipped };
}

/** One line for a match, as the Human reads it; an agent can run the command too, so a title left out stays out. */
export function matchLine(match: ReportMatch): string {
  const where = match.found === "record" ? `an earlier report in this project's record${match.at === null ? "" : `, ${match.at.slice(0, 10)}`}` : "an open issue GitHub's search found";
  const title = match.title ?? `(title withheld: opened by ${match.remoteAuthor == null ? "an unknown account" : JSON.stringify(match.remoteAuthor)}, role ${match.authorAssociation ?? "unknown"})`;
  return `${title} (${where}): ${match.url ?? "no link: its form was opened, and tmb cannot know whether it was submitted"}`;
}

/** One line for a skipped search, as the Human reads it. */
export function skippedLine(skipped: SkippedSearch): string {
  return `The search of ${skipped.where === "record" ? "this project's earlier reports" : "the open issues on GitHub"} was skipped: ${skipped.reason}.`;
}
