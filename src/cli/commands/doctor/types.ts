// The shapes doctor's checks share: a finding, its fix, and a check over what it reads
// (trustmybot/tmb#160). DoctorEnv, what doctor works with, lives in program/doctor-env.ts and is
// passed on from here.
import type { Settings, Store } from "../../../engine/index.ts";
import type { DoctorEnv } from "../../program/index.ts";

export type { DoctorEnv };

export type Status = "ok" | "warn" | "fail";
export type Scope = "machine" | "project";

/**
 * How a finding is fixed. `say` is the command or the step, as the Human reads it. `apply`, when
 * set, is what `tmb doctor --fix` does after the Human's yes to `ask` (or without asking when
 * `confirm` is `false`, for fixes that delete nothing); it returns what it did.
 */
export type Fix = { say: string; ask?: string; confirm?: boolean; apply?: () => string | Promise<string> };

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
  /** The check itself failed: likely tmb's own bug, which `tmb feedback` reports. */
  bug?: boolean;
};

/** The check of the `code-graph` command that comes with tmb. */
export const CODE_GRAPH_COMMAND_CHECK = "code-graph command";

/** The check of the `account` setting against the login the sync signs in as. */
export const ACCOUNT_CHECK = "account";

/** The check of the token scope the issues' GitHub Projects need. */
export const PROJECT_SCOPE_CHECK = "github projects";

/** The check of whether the sync could read the teams the account is in. */
export const ACCOUNT_TEAMS_CHECK = "account teams";

/** The check of the changes to mirrored issues that wait for GitHub or the Human. */
export const PENDING_CHANGES_CHECK = "pending changes";

/** Checks a session start skips: they start other programs or ask GitHub, are brought up to date at that start anyway, the session start gives their lines itself (open tasks, account teams, pending changes), or they may name what the Human wants as it is (account, github projects). */
export const SLOW_CHECKS: ReadonlySet<string> = new Set(["other programs", CODE_GRAPH_COMMAND_CHECK, "code graph", "gh", "github guards", "open tasks", ACCOUNT_CHECK, ACCOUNT_TEAMS_CHECK, PROJECT_SCOPE_CHECK, PENDING_CHANGES_CHECK]);

/** One of doctor's checks: the name its findings, a skip and its own failure go by, and its run over what it reads. */
export interface Check<Context> {
  readonly name: string;
  run(context: Context): Finding | Finding[];
}

/** Where a project's checks look: the project holding the folder doctor runs in. */
export type ProjectPlace = { readonly env: DoctorEnv; readonly projectDir: string };

/** What the checks that read the record work with, once it opened. */
export type RecordContext = ProjectPlace & { readonly store: Store; readonly settings: Settings };
