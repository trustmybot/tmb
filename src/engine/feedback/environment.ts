// The feedback program's environment: what it needs from the program that runs it, the real
// GitHub calls through `gh`, the browser opener and the repo a report goes to.
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { homedir, platform, release } from "node:os";
import { type Channel, channelOf, type Program, GH_TIMEOUT_MS } from "../platform/index.ts";
import { FEEDBACK_REPO, type FeedbackRepo, fetchBugForm, textOrNull } from "./form.ts";
import { feedbackStatus, type FeedbackStatus } from "./setting.ts";

/** An open issue GitHub's search found, with its writer's login and role on the repo; a role left out counts as a stranger's. */
export type FoundIssue = { url: string; title: string; login?: string | null; role?: string | null };

/** The GitHub calls a report needs, through the user's own `gh`. */
export type FeedbackGithub = {
  /** Whether `gh` is installed and signed in to github.com. */
  signedIn(): boolean;
  /** Files the issue and returns its link; throws with GitHub's answer when it cannot. */
  createIssue(repo: FeedbackRepo, title: string, body: string): string;
  /** The open issues on `repo` GitHub's search finds for `text`, at most `limit`; throws with GitHub's answer when it cannot search. */
  searchIssues(repo: FeedbackRepo, text: string, limit: number): FoundIssue[];
  /** Comments on the issue at `issueUrl` and returns the comment's link; throws with GitHub's answer when it cannot. */
  commentIssue(issueUrl: string, body: string): string;
};

/** Everything the feedback program needs from the program that runs it; tests give their own. */
export type FeedbackEnv = {
  /** The program's machine-wide state folder, where the setting and the drafts are kept. */
  stateDir: string;
  program: Program;
  version: string;
  /** What `tmb --version` prints. */
  versionLine: string;
  /** The environment, for the two off switches. */
  env: Record<string, string | undefined>;
  /** The home folder, which a report names `~`. */
  home: string;
  /** Each host with its version, as `<host> 2.1.0`. */
  hosts: () => string[];
  /** The OS, its release and its architecture. */
  os: () => string;
  github: FeedbackGithub;
  /** The bug form's text on the repo's default branch. */
  fetchForm: () => Promise<string>;
  /** Opens a link in the browser; false when there is none to open it in. */
  openUrl: (url: string) => boolean;
  repo: FeedbackRepo;
  now: () => Date;
};

export function channelFor(env: Pick<FeedbackEnv, "program" | "version">): Channel {
  return env.program.channel ?? channelOf(env.version);
}

export function statusOf(env: FeedbackEnv): FeedbackStatus {
  return feedbackStatus(env.stateDir, channelFor(env), env.env);
}


/** The GitHub issue type a feedback report is filed with: it is a bug report (trustmybot/tmb#403). */
export const FEEDBACK_ISSUE_TYPE = "Bug";

function ghAnswer(result: { stdout?: string | null; stderr?: string | null }): string {
  return `${result.stderr ?? ""} ${result.stdout ?? ""}`.replace(/\s+/g, " ").trim();
}

/** Whether GitHub refused the create call over its issue type, as a 422 naming the type field. */
function refusesType(answer: string): boolean {
  return /\b422\b|Validation Failed|Unprocessable/i.test(answer) && /\btype\b/i.test(answer);
}

function gh(args: string[]): SpawnSyncReturns<string> {
  return spawnSync("gh", args, { encoding: "utf8", timeout: GH_TIMEOUT_MS, env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
}

/** Throws the call's error, or GitHub's answer when gh exited non-zero. */
function requireSuccess(result: SpawnSyncReturns<string>): void {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(ghAnswer(result) || `gh exited ${result.status}`);
}

/** The real GitHub calls, through `gh`, which holds the login. */
export const GH_FEEDBACK_GITHUB: FeedbackGithub = {
  signedIn() {
    const result = spawnSync("gh", ["auth", "status", "--hostname", "github.com"], {
      encoding: "utf8",
      timeout: GH_TIMEOUT_MS,
      env: { ...process.env, GH_PROMPT_DISABLED: "1" },
    });
    return result.error === undefined && result.status === 0;
  },
  createIssue(repo, title, body) {
    const create = (fields: string[]) =>
      spawnSync("gh", ["api", "--hostname", "github.com", "--method", "POST", `repos/${repo.owner}/${repo.name}/issues`, ...fields], {
        encoding: "utf8",
        timeout: GH_TIMEOUT_MS,
        env: { ...process.env, GH_PROMPT_DISABLED: "1" },
      });
    const fields = ["-f", `title=${title}`, "-f", `body=${body}`];
    let result = create([...fields, "-f", `type=${FEEDBACK_ISSUE_TYPE}`]);
    // A repo whose org has no such issue type refuses it; a report is never lost for want of a type.
    if (!result.error && result.status !== 0 && refusesType(ghAnswer(result))) result = create(fields);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(ghAnswer(result) || `gh exited ${result.status}`);
    const url = (JSON.parse(result.stdout) as { html_url?: unknown }).html_url;
    if (typeof url !== "string") throw new Error("GitHub's answer named no issue link");
    return url;
  },
  searchIssues(repo, text, limit) {
    const result = gh(["search", "issues", "--repo", `${repo.owner}/${repo.name}`, "--state", "open", "--limit", String(limit), "--json", "url,title,author,authorAssociation", "--", text]);
    requireSuccess(result);
    let found: unknown;
    try {
      found = JSON.parse(result.stdout);
    } catch {
      // The answer itself is not quoted: it may hold a stranger's title.
      throw new Error("gh search gave no list of issues");
    }
    if (!Array.isArray(found)) throw new Error("gh search gave no list of issues");
    return found
      .filter((issue): issue is { url: string; title: string; author?: { login?: unknown } | null; authorAssociation?: unknown } => typeof issue?.url === "string" && typeof issue?.title === "string")
      .slice(0, limit)
      .map((issue) => ({ url: issue.url, title: issue.title, login: textOrNull(issue.author?.login), role: textOrNull(issue.authorAssociation) }));
  },
  commentIssue(issueUrl, body) {
    const result = gh(["issue", "comment", issueUrl, "--body", body]);
    requireSuccess(result);
    // gh prints the comment's link; an older gh that prints nothing still commented on the issue.
    const link = result.stdout.trim().split(/\s+/).find((word) => word.startsWith("https://"));
    return link ?? issueUrl;
  },
};

/** Opens a link with the system's opener; false on a machine with no browser to open it in. */
export function openInBrowser(url: string, os: string = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  const command =
    os === "darwin"
      ? ["open", url]
      : os === "win32"
        ? ["rundll32", "url.dll,FileProtocolHandler", url]
        : env.DISPLAY || env.WAYLAND_DISPLAY
          ? ["xdg-open", url]
          : null;
  if (command === null) return false;
  const result = spawnSync(command[0]!, command.slice(1), { stdio: "ignore", timeout: 10_000 });
  return result.error === undefined && result.status === 0;
}

/** A repo named in TMB_FEEDBACK_REPO as owner/name, to try the routes on a fork; the tmb repo otherwise. */
export function feedbackRepoFrom(env: Record<string, string | undefined>): FeedbackRepo {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(env.TMB_FEEDBACK_REPO?.trim() ?? "");
  return match ? { owner: match[1]!, name: match[2]! } : FEEDBACK_REPO;
}

/** The feedback environment of the program that runs. */
export function feedbackEnv(options: { stateDir: string; program: Program; version: string; versionLine: string; hosts?: () => string[] }): FeedbackEnv {
  const repo = feedbackRepoFrom(process.env);
  return {
    stateDir: options.stateDir,
    program: options.program,
    version: options.version,
    versionLine: options.versionLine,
    env: process.env,
    home: process.env.HOME || process.env.USERPROFILE || homedir(),
    hosts: options.hosts ?? (() => []),
    os: () => `${platform()} ${release()} (${process.arch})`,
    github: GH_FEEDBACK_GITHUB,
    fetchForm: () => fetchBugForm(repo),
    openUrl: (url) => openInBrowser(url),
    repo,
    now: () => new Date(),
  };
}
