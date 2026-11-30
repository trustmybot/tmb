// Feedback drafts: a report drafted and kept as the Human read it, and sent only after their yes,
// by filing the issue through `gh` or opening the filled-in bug form.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Actor, type Store } from "../record/index.ts";
import type { FeedbackEnv } from "./environment.ts";
import { type BugForm, type KnownField, readBugForm } from "./form.ts";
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
  /** Set once the report is out: the issue's link, or the form that was opened. */
  sent: { at: string; route: "issue"; url: string } | { at: string; route: "form"; url: string } | null;
};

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
    return JSON.parse(readFileSync(draftFile(stateDir, id), "utf8")) as Draft;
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
 * Drafts a report: reads the form, fills in what tmb knows, cleans it, and keeps it as a file
 * the Human can read. Sends nothing.
 */
export async function draftReport(env: FeedbackEnv, input: ReportInput, context: { store: Store | null; projectDir: string | null }): Promise<Draft & { file: string }> {
  // What the record says is read before the form's download, while the caller's record is surely open.
  const facts = reportFacts(env, context.store);
  const form = await readBugForm(env.fetchForm);
  const paths: CleanPaths = { home: env.home, project: context.projectDir };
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
export function routeLine(env: FeedbackEnv): { route: "issue" | "form"; line: string } {
  const repo = `${env.repo.owner}/${env.repo.name}`;
  return env.github.signedIn()
    ? { route: "issue", line: `It becomes a public issue on ${repo}, filed from your GitHub account by the GitHub CLI.` }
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
  if (draft.sent !== null) throw new Error(`report ${draft.id} was already ${draft.sent.route === "issue" ? `filed: ${draft.sent.url}` : "opened as a form"}`);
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
      detail: result.route === "issue" ? { title: draft.title } : { title: draft.title, opened: result.opened },
    });
  }
  return result;
}
