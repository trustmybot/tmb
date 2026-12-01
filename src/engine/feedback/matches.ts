// Earlier or matching reports (trustmybot/tmb#446): before a new report is offered, tmb looks for
// the same failure in the project record's earlier reports and in the open issues on tmb's repo,
// so the Human can add to one instead of filing it again. A search that cannot run never blocks
// a new report: the draft says it was skipped and why.
import type { Store } from "../record/index.ts";
import type { FeedbackEnv } from "./environment.ts";
import { type CleanPaths, cleanText } from "./report.ts";

/** What makes two reports the same failure: the tool or command that failed and the error's first line, both cleaned. */
export type Signature = { command: string | null; errorLine: string };

/** An earlier report or an open issue that may be the same failure. */
export type ReportMatch = {
  /** The issue's link; null for an earlier report whose form tmb opened but cannot know was submitted. */
  url: string | null;
  title: string;
  /** Where it was found: the project record's earlier reports, or GitHub's search of the repo's open issues. */
  found: "record" | "github";
  /** When the earlier report was made; null for an issue GitHub found. */
  at: string | null;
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

/** The record's earlier reports with the same signature, oldest first, one per issue link. */
function recordMatches(store: Store, signature: Signature): ReportMatch[] {
  const matches: ReportMatch[] = [];
  for (const report of store.listFeedbackReports()) {
    const data = store.history(report.id)[0]?.data ?? {};
    const earlier = storedSignature(data);
    if (earlier === null || !sameSignature(earlier, signature)) continue;
    if (report.url !== null && matches.some((match) => match.url === report.url)) continue;
    matches.push({ url: report.url, title: typeof data.title === "string" ? data.title : "(no title kept)", found: "record", at: report.createdAt });
  }
  return matches;
}

function reasonOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim() || "no reason given";
}

/**
 * Looks for the same failure in the record's earlier reports and, with gh signed in, in the open
 * issues on the repo. Never throws: a search that cannot run is listed as skipped, with why.
 */
export function findMatches(env: FeedbackEnv, signature: Signature | null, store: Store | null): MatchSearch {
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
  let signedIn = false;
  try {
    signedIn = env.github.signedIn();
  } catch {
    // A gh that cannot say counts as not signed in.
  }
  if (!signedIn) skipped.push({ where: "github", reason: "the GitHub CLI (gh) is not installed or not signed in" });
  else {
    try {
      const text = signature.errorLine.replace(/"/g, " ").replace(/\s+/g, " ").trim().slice(0, SEARCH_TEXT_MAX);
      for (const issue of env.github.searchIssues(env.repo, text, GITHUB_MATCH_LIMIT).slice(0, GITHUB_MATCH_LIMIT)) {
        if (matches.some((match) => match.url === issue.url)) continue;
        matches.push({ url: issue.url, title: issue.title, found: "github", at: null });
      }
    } catch (error) {
      skipped.push({ where: "github", reason: `GitHub's search failed: ${reasonOf(error)}` });
    }
  }
  return { matches, skipped };
}

/** One line for a match, as the Human reads it. */
export function matchLine(match: ReportMatch): string {
  const where = match.found === "record" ? `an earlier report in this project's record${match.at === null ? "" : `, ${match.at.slice(0, 10)}`}` : "an open issue GitHub's search found";
  return `${match.title} (${where}): ${match.url ?? "no link: its form was opened, and tmb cannot know whether it was submitted"}`;
}

/** One line for a skipped search, as the Human reads it. */
export function skippedLine(skipped: SkippedSearch): string {
  return `The search of ${skipped.where === "record" ? "this project's earlier reports" : "the open issues on GitHub"} was skipped: ${skipped.reason}.`;
}
