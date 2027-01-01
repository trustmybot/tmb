// The shapes doctor's checks share: a finding, its fix, and a check over what it reads
// (trustmybot/tmb#160). DoctorEnv, what doctor works with, lives in program/doctor-env.ts and is
// passed on from here.
import type { Settings, Store } from "../../../engine/index.ts";
import type { DoctorEnv } from "../../program/index.ts";

export type { DoctorEnv };

export type Status = "ok" | "warn" | "fail";
export type Scope = "machine" | "project";

/** What a fix came to: what it did, or why it left everything as it was. */
export type FixOutcome = string | { kept: string };

/**
 * A fix `tmb doctor --fix` does itself. `say` is the command or the step, as the Human reads it.
 * `apply` runs after the Human's yes to `ask`, or without asking when `confirm` is `false`, for
 * fixes that delete nothing.
 */
export type DoableFix = {
  say: string;
  ask?: string;
  confirm?: boolean;
  apply: () => FixOutcome | Promise<FixOutcome>;
  /** What it is about in a word, such as a build's version: with the check's name, the fix's name in a plan. */
  about: string;
  /** The same told apart from any other fix, for when two share `about`. */
  aboutWhole?: string;
  /** The fix as an option of a plan: a few words, then what applying it does. */
  label: string;
  detail: string;
  /** The place it changes. */
  where: string;
  /** Everything it deletes or changes, so a plan made before that changed is stale. */
  touches: readonly string[];
  /** It moves or rewrites the project's record, which no process that holds the record open may do. */
  rewritesRecord?: true;
};
/** A fix only told: the step someone else takes. */
type ToldFix = { say: string } & { [key in Exclude<keyof DoableFix, "say">]?: undefined };
export type Fix = DoableFix | ToldFix;

export type Finding = {
  /** The check's name, the same for every finding it gives. */
  check: string;
  scope: Scope;
  status: Status;
  /** One line: what is fine or what is wrong. */
  summary: string;
  /** More lines, one per item, when the check found several. */
  details?: string[];
  fix?: Fix;
  /** The session start says it in words by itself, so the count kept for it leaves it out. */
  saidAtStart?: true;
  /** A new project's normal state, so init's screen leaves it out. */
  expectedAtInit?: true;
  /** The check itself failed: likely tmb's own bug, which `tmb feedback` reports. */
  bug?: boolean;
};

/** The check of the `code-graph` command that comes with tmb. */
export const CODE_GRAPH_COMMAND_CHECK = "code-graph command";

/** The check of the running dashboards against the installed build. */
export const DASHBOARDS_CHECK = "dashboards";

/** The check of whether the shared BoToB can be used, and of its last install or update. */
export const BOTOB_CHECK = "BoToB";

/** The check of whether the owner approved BoToB enrollment for the project. */
export const BOTOB_ENROLLMENT_CHECK = "BoToB enrollment";

/** The check of what keeps the unread posts of BoToB groups from a chat. */
export const BOTOB_POSTS_CHECK = "BoToB group posts";

/** The check of what an earlier tmb kept of BoToB. */
export const OLD_BOTOB_CHECK = "old BoToB files";

/** The check of the `account` setting against the login the sync signs in as. */
export const ACCOUNT_CHECK = "account";

/** The check of the token scope the issues' GitHub Projects need. */
export const PROJECT_SCOPE_CHECK = "github projects";

/** The check of whether the sync could read the teams the account is in. */
export const ACCOUNT_TEAMS_CHECK = "account teams";

/** The check of the changes to mirrored issues that wait for GitHub or the Human. */
export const PENDING_CHANGES_CHECK = "pending changes";

/** The check of the edits somebody else made of the Human's texts that wait for the Human's answer. */
export const OPEN_EDITS_CHECK = "edited texts";

/** The check of the issues, notes and decisions queued for GitHub that were refused or have long waited. */
export const PENDING_POSTS_CHECK = "pending posts";

/** The check of what must hold for a comment to wake a session, while `wake_from` names a login. */
export const COMMENT_WAKES_CHECK = "comment wakes";

/** The check of the size of the record's file. */
export const RECORD_SIZE_CHECK = "record size";

/** Checks left out of the quick checks, and so of the count a session start says: they start other programs or ask GitHub, are brought up to date at that start anyway, the session start gives their lines itself (open tasks, account teams, pending changes, edited texts, refused posts), they may name what the Human wants as it is (account, github projects), they only inform (comment wakes, BoToB enrollment), or nothing the user does would end the warning, so it would be counted for good (record size). */
export const LEFT_OUT_OF_QUICK_CHECKS: ReadonlySet<string> = new Set(["other programs", BOTOB_CHECK, BOTOB_ENROLLMENT_CHECK, OLD_BOTOB_CHECK, CODE_GRAPH_COMMAND_CHECK, "code graph", "gh", "github guards", "open tasks", ACCOUNT_CHECK, ACCOUNT_TEAMS_CHECK, PROJECT_SCOPE_CHECK, PENDING_CHANGES_CHECK, OPEN_EDITS_CHECK, PENDING_POSTS_CHECK, COMMENT_WAKES_CHECK, RECORD_SIZE_CHECK]);

/** One of doctor's checks: the name its findings, a skip and its own failure go by, and its run over what it reads. */
export interface Check<Context> {
  readonly name: string;
  run(context: Context): Finding | Finding[];
}

/** Where a project's checks look: the project holding the folder doctor runs in. */
export type ProjectPlace = { readonly env: DoctorEnv; readonly projectDir: string };

/** What the checks that read the record work with, once it opened. */
export type RecordContext = ProjectPlace & { readonly store: Store; readonly settings: Settings };
