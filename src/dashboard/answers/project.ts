// The project's own lists and settings: its labels, its issue types, what it sends to GitHub and whose it is; and what the page needs to follow and change the record.

/** Why a dashboard stays on its build although another is installed: that one's version where it is known, and the command that starts it again on its port. */
export type OlderBuild = { installed: string | null; reason: string; command: string };

/** The build that serves the dashboard, and `stays` when it is not the installed one and will not move to it. */
export type ServingBuild = { build: string; stays: OlderBuild | null };

/** GET /api/version: `data_version` changes whenever another connection commits to the record. */
export type RecordVersion = { data_version: number } & ServingBuild;

/** GET /api/token: the token a change must carry. */
export type WriteToken = { token: string };

/** GET /api/identity: the choice of account in force, which is the selected login, one of the project's `account` setting, or `all` for every account, where `account` is null as it is when none is set; every login to choose from; the name of the machine the dashboard runs on; and `user`, git's `user.name` in the project's folder, null when it has none. */
export type Identity = { account: string | null; all: boolean; logins: string[]; machine: string; user: string | null };

/** How many issues are open and how many closed. */
export type IssueCount = { open: number; closed: number };

/** Whose list a page shows, for the labels and the types alike. */
export type ListSource = {
  /** Set where the list follows the issue remote, which the page shows read only; `unread` while nothing was read, `each` where each repo follows its own. */
  remote?: "read" | "unread" | "each";
  /** The chosen repo, where the list is that repo's own and read only. */
  of_repo?: string;
  /** With the project's list, the repos of a workspace that name their own. */
  own_repos?: string[];
};

/** The project's label list as the `labels` setting holds it: each label, `<group>/<value>`, with its description. */
export type LabelList = {
  groups: Record<string, { at_most?: number; labels: Record<string, string> }>;
  /** The project's own labels in no group, each name with its description. */
  other?: Record<string, string>;
  mapping?: Record<string, string>;
};

/** A code graph area as a label; `repos` is empty in a project of one repo. */
export type GraphAreaLabel = { name: string; description: string; repos: string[] };

/** GET /api/labels: the label list in force, and what the page says beside it. */
export type ProjectLabels = ListSource & {
  list: LabelList;
  /** Whether the list is tmb's default, as the project sets none, or sets one that breaks the rules. */
  default: boolean;
  /** The rule the project's own list breaks, or null. */
  problem: string | null;
  /** In force while the list names no area label. */
  graph_areas: GraphAreaLabel[];
  /** How many open issues carry each label, over every repo, as a save touches them all; one none carries is left out. */
  open_issues: Record<string, number>;
  /** The chosen repo's issues that carry each label, or every repo's with none chosen; one none carries is left out. */
  issues: Record<string, IssueCount>;
};

/** GET /api/types: the issue types in force, each with what it means, and what the page says beside them. */
export type ProjectTypes = ListSource & {
  list: Record<string, string>;
  /** Whether there is no list, so an issue takes any type. */
  unset: boolean;
  /** How many open issues have each type, over every repo, as a save touches them all; one none has is left out. */
  open_issues: Record<string, number>;
  /** The chosen repo's issues that have each type, or every repo's with none chosen; one none has is left out. */
  issues: Record<string, IssueCount>;
  /** Every type an issue of any repo has: the project's own list starts from them. */
  in_use: string[];
};

/** A kind of what tmb sends to GitHub, as the `sync.issues.push` setting names it. */
export type SyncPush = "fields" | "issues" | "notes" | "decisions";

/** What a `sync` setting sends, and whether sync, or its issues, is off, which holds it back. */
export type SyncSends = { push: SyncPush[]; sync_off: boolean; issues_off: boolean };

/** A repo whose own `sync` setting changes what it sends. */
export type RepoSync = SyncSends & {
  repo: string;
  /** Whether the project's list is the one in force there, so that only what is on or off differs. */
  follows_project: boolean;
};

/** A local issue, note or decision queued for GitHub. */
export type QueuedPost = {
  kind: Exclude<SyncPush, "fields">;
  state: "refused" | "waiting" | "sending";
  why: string | null;
  asked_at: string;
  issue_id: string;
  issue_title: string;
  /** Whether the project's choice decides for its repo, so that turning its kind off drops it. */
  follows_project: boolean;
  /** Whether the settings in force for its repo no longer send its kind, so that the next sync or save drops it unless it is being sent. */
  left: boolean;
  /** What is off in its repo and keeps it waiting; null when nothing is, or when its kind has left. */
  held_by: "sync" | "issues" | null;
};

/** GET /api/sync: what the project sends to GitHub, each repo whose own settings change that, and what is queued, the refused first. */
export type ProjectSync = SyncSends & {
  /** Every kind there is to choose, in the engine's order. */
  kinds: readonly SyncPush[];
  own_repos: RepoSync[];
  posts: QueuedPost[];
};
