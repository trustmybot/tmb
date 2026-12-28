// What the feature and task operations share: where they run, who may call them, and the
// states and branch names they use.
import type { FeedbackEnv } from "../../feedback/index.ts";
import { type GithubGuardReader, type GithubRepo, hasNoCommit } from "../../platform/index.ts";
import type { ActivityProbe, CommandPlans, ProjectConnections, Question, Questionnaire, QuestionUi, SessionNames, SessionWakers } from "../../session/index.ts";
import type { ToolCatalog } from "../../rules/index.ts";
import type { LocalModelsFinder, LocalSession, ModelAdvice } from "../../team/index.ts";
import type { RemoteListsReader } from "../../workspace/index.ts";
import { ABANDONED, type Actor, APPROVED, CLOSED, CLOSED_ISSUE_STATUSES, DONE, type FieldValue, IN_PROGRESS, IN_REVIEW, ISSUE_STATUSES, type IssueStatus, MERGED, OPEN, type RemoteEdit, type RemoteEditJudgment, REVIEW_STRATEGIES, type ReviewStrategy, type Role, type StateWithStatus, type Store, type Task, type TextEditor } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";

/** A local role start from the tool server's environment (`TMB_START_*`): its start id and asked model. */
export type LocalRoleStart = { readonly id: string; readonly model: string };

/** A question as the session last showed it, and whether as numbered text, whose numbers then count in its answer. */
export type ShownQuestion = { question: Question; asText: boolean };

/** How a session last showed each questionnaire, by its name: whether as numbered text, and each question shown, by its id. */
export type ShownQuestions = Map<string, { asText: boolean; questions: Map<string, ShownQuestion> }>;

/**
 * A tool's answer that asks the user something, before it is known how the questions reach them. It is
 * plain JSON, so a form's answers can complete it in a later call.
 */
export type Asking = {
  questionnaire: Questionnaire;
  /** The answer, with `ask` and the step's field in their places, still empty. */
  answer: Record<string, unknown>;
  /** What the planner does next, under `field`: with the host's question UI, or with the numbered text. */
  step: { field: string; ui: string; text: string };
  /**
   * For a form, which shows before the planner can say anything: what the user must read whole `before` the
   * questions, and what the planner does next once they are `answered`. Null where no form may ask, as
   * the user must read the whole of a text of any length first. `refusesKeys` where no later tool checks the
   * answers: one with the shape of a key is then refused, not handed to the planner.
   */
  form: { before: string; answered: string; refusesKeys?: true } | null;
  /** Where the answer stands inside another: under `field`, beside the rest. */
  within?: { field: string; beside: Record<string, unknown> };
};

/** Questions a form may ask. */
export type FormAsking = Asking & { form: NonNullable<Asking["form"]> };

/** Asks in the host's forms and returns the tool's completed answer; the tool server gives it. */
export type AskInForms = (asking: FormAsking) => Promise<unknown>;

/** Where an operation runs: the project's folder, and how long each check may take. */
/** `unattended` is true when no one can answer in the run the call comes from. */
/** `feedback` is the feedback program's environment, given by the entry point that runs the planner's tools. */
/** `remoteIssues` writes a change to a mirrored issue on its remote; given by the entry point, which wires the syncer. */
/** `readRemoteIssue` brings one issue the record lacks in from its remote; given by the entry point, which wires the syncer. */
/** `questionUi` is the host's own way to ask the Human, given by the entry point from the host's adapter; without it a questionnaire goes out as tmb words it. */
/** `askInForms` asks in the host's forms, given by the tool server when the adapter has them, the connected client shows them and someone can answer; without it `questionUi` or the text is used. */
/** `modelAdvice` is the host's advice on the models its subagents run on, given by the entry point from the host's adapter; without it no role's model is asked. */
/** `host` is the id of the host the call comes from: onboarding records the models it offered under it. */
/** `skillEvaluator` runs a skill's evaluation, given by the entry point from the host's adapter; without it the skill_eval tools refuse. */
/** `hostOwnFiles` names the files tmb's wiring wrote for the host, from the project folder, given by the entry point from the host's adapter; without it only tmb's folder and its .gitignore lines are tmb's own at a verdict. */
/** `spawnName` is the host's `task_name` for a start of a worker or reviewer, given by the entry point from the host's adapter; without it a brief carries no spawn name. */
/** `tmbCommand` runs this tmb, for a command the planner is told to run, given by the entry point; without it the command names the program alone. */
/** `activity` says when a host's agent last did something, given by the entry point from the adapters; without it no host can tell. */
/** `connections` names the sessions whose tool servers run, given by the entry point; without it recent activity tells which are open. */
/** `sessionNames` gives the names a host's sessions show, from the adapters; without it no session has one from there. */
/** `sessionWakers` gives a host's command that wakes an idle session, from the adapters; without it only a session whose host watches a wake file is woken. */
/** `toolCatalog` is tmb's tools as the rules scan reads them; the operation table gives it to every operation it runs. */
/** `hostFamily` is the family of the host's own models, such as Claude, given by the entry point from the host's adapter; without it an entry whose agent's model is not known names no family. */
/** `hostCheckVariables` names the host's environment variables a check must not inherit, given by the entry point from the host's adapter; without it a check loses only tmb's own. */
/** `checkTimeoutMs` shortens a close check's and a check_dry_run command's limit, `prTestsTimeoutMs` each run of the pr_tests command; tests set them, and unset each keeps its own default. */
export type OperationContext = {
  projectDir: string;
  checkTimeoutMs?: number;
  prTestsTimeoutMs?: number;
  unattended?: boolean;
  feedback?: FeedbackEnv;
  /** Reads one endpoint of GitHub, for the base branch's rules; without it the user's `gh` does. */
  githubApi?: GithubGuardReader;
  remoteIssues?: RemoteIssueWriter;
  readRemoteIssue?: RemoteIssueReader;
  /** Reads a repo's lists from its remote, for onboard's question on them; without it only the kept lists are used. */
  remoteLists?: RemoteListsReader;
  /** The most one settings_questions waits for those reads; LISTS_READ_TIMEOUT_MS unless a test shortens it. */
  remoteListsTimeoutMs?: number;
  /** Finds local model servers on this machine when settings_questions is asked for a role's model, never on a plain call; without it none is searched. */
  localModels?: LocalModelsFinder;
  questionUi?: QuestionUi;
  askInForms?: AskInForms;
  /** The questions as the session last showed them, which their answers are read against; without it, the present ones are, and no number is read. */
  shownQuestions?: ShownQuestions;
  /** The plans of the commands that ask, given by the entry point; without it the command_ tools refuse. */
  commandPlans?: CommandPlans;
  modelAdvice?: ModelAdvice;
  host?: string;
  hostFamily?: string;
  skillEvaluator?: SkillEvaluator;
  hostOwnFiles?: (projectDir: string) => string[];
  hostCheckVariables?: readonly string[];
  spawnName?: SpawnNamer;
  tmbCommand?: readonly string[];
  /** The program the project's wiring calls, by name, for tmb's line in another tool's pre-push hook; the running one without it. */
  wiredProgram?: () => string | null;
  /** The local server, model and optional effort of a local planner session, when the tool server runs in one. */
  localSession?: LocalSession;
  /** The start id and model of a local role start, when the tool server runs in one. */
  localRoleStart?: LocalRoleStart;
  activity?: ActivityProbe;
  connections?: ProjectConnections;
  sessionNames?: SessionNames;
  sessionWakers?: SessionWakers;
  toolCatalog?: ToolCatalog;
  /** Told that a call queued a post for the remote, once it is recorded, so a sync can start by itself; it must not wait for one. */
  onPostQueued?: () => void;
};

/** What a host that names a subagent's start by a plain `task_name` starts: a worker on a task, a reviewer on a task or on a feature branch. */
export type SpawnNameKind = "task" | "feature";

/** The host's `task_name` for a start of `kind` on the record `id`. */
export type SpawnNamer = (kind: SpawnNameKind, id: string) => string;

/** What a skill evaluation starts with: the project, the skill's folder in it, and the host's options, passed as given. */
export type SkillEvalStart = { projectDir: string; skillDir: string; runs?: number; model?: string };

/** One evaluation case's score with the skill and without it, and the difference. */
export type SkillEvalCase = { name: string; withSkill: number; withoutSkill: number; delta: number };

/**
 * Where a skill evaluation stands: still running since `startedAt` (an ISO time), with the cases that ended both with
 * the skill and without it so far, of `caseCount`; done with its scores; or failed, with the cases that ended with scores.
 */
export type SkillEvalState =
  | { state: "running"; startedAt: string; cases: SkillEvalCase[]; caseCount: number }
  | { state: "done"; cases: SkillEvalCase[]; withSkill: number; withoutSkill: number; delta: number; reportPath: string }
  | { state: "failed"; error: string; cases?: SkillEvalCase[] };

/** The overall scores of a skill's newest finished run, when it started, and the hash of the files it ran on; null when that run kept none. */
export type SkillEvalScores = { startedAt: string; withSkill: number; withoutSkill: number; sha256: string | null };

/**
 * The host's way to evaluate a skill: `start` begins a run and returns at once with its id, which
 * the engine keeps opaque; `read` says where that run stands. A run takes minutes. `lastScores` finds
 * the newest run of the skill `name` that ended with scores; absent when the host keeps no runs.
 */
export type SkillEvaluator = {
  start(request: SkillEvalStart): { runId: string } | Promise<{ runId: string }>;
  read(runId: string): SkillEvalState | Promise<SkillEvalState>;
  lastScores?(projectDir: string, name: string): SkillEvalScores | null;
};

/** The fields of a mirrored issue a change writes to its remote. */
export type RemoteIssueField = "title" | "body" | "state" | "status" | "milestone" | "type" | "labels" | "assignees" | "priority";

/**
 * What the record holds of each edited field, as the syncer's fold stores it; the milestone by the remote's own id, null for
 * none. A field left out was never read from the remote, so the writer cannot tell whether it changed there.
 */
export type RemoteIssueBase = {
  title?: string;
  body?: string;
  /** With its status: the two are one value. */
  state?: StateWithStatus;
  milestone?: string | null;
  type?: string | null;
  labels?: readonly string[];
  assignees?: readonly string[];
  priority?: string | null;
};

/**
 * Which remote issue a write is for: the remote repository as host/owner/name, the issue's address
 * there, and the `updated_at` the remote showed at the last sync (null when the record holds none).
 */
type RemoteIssueAddress = { remote: string; url: string; remoteUpdatedAt: string | null };

/** The target of the Human's edit, sent at once or by a sync: the writer compares each edited field with the remote by it. Every key is required, so none can be left out unsaid. */
export type HumanEditTarget = RemoteIssueAddress & {
  base: RemoteIssueBase;
  /** The project's account's logins in lower case: only its own post has an attribution line, which is no part of a body compared. */
  logins: ReadonlySet<string> | null;
  /** By field, the token of the remote's value the person was shown and chose to replace: that value alone is replaced, whatever `base` holds. */
  shown: Readonly<Record<string, unknown>> | undefined;
  /** The state with its status the person was shown and answered with a token: the value the edit is to replace, in place of `base`'s. Undefined with no such token. */
  shownState: FieldValue | undefined;
  /** Brings the edit onto the values the remote holds right now, once they are read and before anything is compared. */
  rebase: Rebase | undefined;
  /** Whether the remote may ever have named a status of the issue: where it did not, an answer that names none is a server's that has none. */
  isStatusRead: boolean;
};

/** An edit of a text of the user's still to be judged: the record's text `inForce` that it is judged over, and the `logins` whose edits are the user's own. */
export type ArrivedEdit = { edit: RemoteEdit; inForce: string; logins: ReadonlySet<string> };
/** Asks the remote who made these edits, all on the one issue: a judgment of each, null where it does not say. */
export type JudgeEdits = (arrived: readonly ArrivedEdit[]) => Promise<(RemoteEditJudgment | null)[]>;

/** What the remote holds of the edited fields that are merged, each with the token that stands for it; a body without the account's attribution line. */
export type HeldValues = Partial<Record<RemoteIssueField, { value: FieldValue; token: string }>>;
/** Merges the edit with what the remote holds: the values to send and what they are compared by in place of the earlier ones, the fields both sides changed in ways that do not merge, and those another write of tmb's is about to replace. A title or a body of the user's in `issue` that the record does not hold is first judged by `judge`, and merged only where it is their own. */
export type Rebase = (held: HeldValues, issue: RemoteIssueState, judge: JudgeEdits) => Promise<{ edit: RemoteIssueEdit; base: RemoteIssueBase; shown: HumanEditTarget["shown"]; inConflict: readonly RemoteIssueField[]; underWay: readonly RemoteIssueField[] }>;

/** The target of tmb's own move of an issue, which has nothing to compare by field: the writer compares `remoteUpdatedAt` alone, or reads the edit's `onlyFrom`. */
export type OwnMoveTarget = RemoteIssueAddress & { [key in Exclude<keyof HumanEditTarget, keyof RemoteIssueAddress>]?: undefined };

export type RemoteIssueTarget = HumanEditTarget | OwnMoveTarget;

/**
 * An edited field whose value on the remote is not the one asked for and may not be replaced unseen; a state with its status is `state`.
 * `theirs` is that value, a milestone by its title; `changedAt` when it was set, or the issue's update time when the remote does not say;
 * `changedBy` the login that set it, null when the remote names none; `token` stands for the value, to replace it once shown. `asRead`: it
 * is the value the record read, so only a guard on it makes it a conflict.
 */
export type RemoteIssueConflict = { field: RemoteIssueField; theirs: FieldValue; changedAt: string; changedBy: string | null; token: string; asRead?: true; editors?: readonly TextEditor[]; sure?: boolean };

/** A list of label names or logins as one text, whatever its order and letter case, as GitHub reads a label's name and a login. */
export const namesKey = (names: readonly string[]): string => JSON.stringify([...new Set(names.map((name) => name.toLowerCase()))].sort());

/** A change to a mirrored issue as the remote takes it. A milestone is named by the remote's own id; null removes it. */
export type RemoteIssueEdit = {
  title?: string;
  body?: string;
  state?: "open" | "closed";
  /** The status to set; the writer sends it by the remote's name for it. */
  status?: IssueStatus;
  /**
   * Set only while the remote's issue is open and shows one of these statuses (null for none): the writer reads the
   * issue first, and when it is closed or shows another status it sends nothing and answers what the remote holds.
   */
  onlyFrom?: readonly (string | null)[];
  milestone?: { remoteId: string } | null;
  /** The whole list of labels the issue is to hold, by name; an empty list removes them all. */
  labels?: readonly string[];
  /** The whole list of logins the issue is to be assigned to; an empty list unassigns it. */
  assignees?: readonly string[];
  /** The issue type by its name on the remote; null removes it. */
  type?: string | null;
  /** The value of the remote's issue field `Priority`, in the record's word; null removes it. */
  priority?: string | null;
};

/** What an edit asks of the state and the status, which are one value; a status names its state too. Undefined when it names neither. */
export function wantedState({ state, status }: RemoteIssueEdit): StateWithStatus | undefined {
  if (status === undefined) return state === undefined ? undefined : { state };
  return { state: state ?? ((CLOSED_ISSUE_STATUSES as readonly string[]).includes(status) ? "closed" : "open"), status };
}

/** What the remote holds after it took the change, in the columns the syncer folds, so the next poll finds nothing new. */
export type RemoteIssueState = {
  title: string;
  body: string;
  /** The account that wrote the issue; absent or null when the remote names none. */
  author?: string | null;
  state: "open" | "closed";
  stateReason: string | null;
  /** The status the remote shows after the write, in the record's word for it, or null when it shows none. */
  status: string | null;
  /** Set where the answer does not name the status at all: `status` is then null and is no word on it. */
  statusLeftOut?: true;
  /** The category the remote puts that status in, by its key. */
  statusCategory: string | null;
  milestoneRemoteId: string | null;
  /** The issue type's name, the label names and the assignees' logins the remote shows, as the syncer folds them; absent when the answer does not say. */
  type?: string | null;
  labels?: string[];
  assignees?: string[];
  /** The issue's fields by name, its `Priority` among them; absent when the answer does not say. */
  fields?: Readonly<Record<string, string>>;
  remoteUpdatedAt: string;
};

/**
 * The `status` and `status_category` columns a writer's answer sets, or nothing: tmb's own actor is bound to the
 * record's list, so a status off it, or none, is left as it is and never makes the write throw.
 */
export function recordableStatus({ status, statusCategory }: Pick<RemoteIssueState, "status" | "statusCategory">): { status?: string; status_category?: string | null } {
  return status !== null && (ISSUE_STATUSES as readonly string[]).includes(status) ? { status, status_category: statusCategory } : {};
}

/** A value a write set on the remote: what the remote held right before it, and what it holds since, each as the record stores it and with the token that stands for it. */
export type WrittenValue = { field: RemoteIssueField; before: { value: FieldValue; token: string }; after: { value: FieldValue; token: string } };

/**
 * The remote took the change, or it did not and `why` says so in plain words.
 * `remoteUpdatedAtBeforeWrite` is the remote's update time right before the write, when the writer read it (`onlyFrom`, or a `base`).
 * With `conflicts`, one for each field in conflict, nothing was sent. `temporary` marks a cause that can pass, such as no network or a
 * lost answer, so the same change may be taken later; `everyIssue`: that cause is not of this issue alone, so no other one's change can go now either; `waitUntil` is when the remote said to ask again. `stopped`: the write was called
 * off right before it was sent. The priority is a write of its own, after the other fields: with `left` the remote took those, or held
 * them already, and not the priority, for `why`; `temporary` and `waitUntil` say of it what they say of a whole change. `unheard`: the
 * write may have reached the remote though no answer said so; without it the remote took none of it. `named`: the answer to a refused priority names the value the remote holds instead.
 * `wrote`: the values this write set on the remote, each with the one it replaced; empty when nothing was sent.
 * `unsent`: the remote held the state of tmb's own move already, so somebody else set it.
 */
export type RemoteIssueAnswer =
  | { ok: true; issue: RemoteIssueState; remoteUpdatedAtBeforeWrite?: RemoteIssueState["remoteUpdatedAt"]; wrote?: readonly WrittenValue[]; unsent?: true; left?: { field: "priority"; why: string; temporary?: true; everyIssue?: true; waitUntil?: string; unheard?: true; named?: true } }
  | { ok: false; why: string; conflicts?: readonly RemoteIssueConflict[]; temporary?: true; everyIssue?: true; waitUntil?: string; stopped?: true; unheard?: true; named?: true };
/**
 * What a write is about to do, as asked right before it: the remote repository the issue was just read from; each edited field whose
 * value there is not the one asked for, with what the write would replace it `over`, the token given for it, the record's value, or
 * neither; the fields it sends now, none while it only asks; and the body
 * the issue holds.
 */
export type SendCheck = { remote: string; differing: readonly { field: RemoteIssueField; over: "token" | "base" | null }[]; sending: readonly RemoteIssueField[]; body?: string };
/** Answers the fields in conflict, for which nothing is sent; false calls the write off. */
export type BeforeSend = (check: SendCheck) => readonly RemoteIssueField[] | false;

/**
 * Writes a change to a mirrored issue on its remote, under the account gh is signed in as. The engine
 * names no remote: the command line hands it the syncer's writer.
 */
export type RemoteIssueWriter = (target: RemoteIssueTarget, edit: RemoteIssueEdit, beforeSend?: BeforeSend) => Promise<RemoteIssueAnswer>;

/** One issue to bring in: the registered repo it is asked for in, its remote repository and number, and whether only open issues are copied. */
export type RemoteIssueLookup = { repo: { path: string; dir: string }; remote: GithubRepo; number: number; openOnly: boolean };

/**
 * Brings that one issue from its remote into the record, within a few seconds. Null once done,
 * else why it was not. Never throws. The command line hands the engine the syncer's reader.
 */
export type RemoteIssueReader = (store: Store, lookup: RemoteIssueLookup) => Promise<string | null>;

// The task states and the feature branch states are the record's (values.ts); a task is in_progress
// where a feature branch is open, and a task is done where a feature branch is merged or closed.
/** A task being worked on: its worktree is cut and a worker may run on it. */
export { IN_PROGRESS };
/** A task whose work is done: folded into its feature branch, or merged. */
export { DONE };
/** A feature branch that takes tasks. */
export const FEATURE_OPEN = OPEN;
/** A feature branch whose pull request merged: final (trustmybot/tmb#131). */
export { MERGED };
/** An old per-task task whose checks passed at its commit and that waited for its review or its pull request. */
export { IN_REVIEW };
/** A task or a feature branch the planner or the Human ended without its work, with the reason (trustmybot/tmb#170). */
export { ABANDONED };
/**
 * A task whose worker stopped on a broken environment or a contradictory spec, through task_close
 * (trustmybot/tmb#438). Not final: the planner reopens it or abandons it.
 */
export const FAILED = "failed";
/** The causes task_close's `failed` takes: what stopped the worker. */
export const FAILURE_CAUSES = ["environment_broken", "spec_contradictory"] as const;
export type FailureCause = (typeof FAILURE_CAUSES)[number];
/** A feature branch whose pull request is open; it still takes fix tasks (trustmybot/tmb#168). */
export const PR_OPEN = "pr_open";
/** A feature branch whose pull request closed without a merge; a task or a new pull request reopens it (trustmybot/tmb#152). */
export const CLOSED_UNMERGED = CLOSED;
/**
 * A feature branch, or an old per-task task, in a repo with no remote whose review passed or was waived:
 * nothing was pushed and no pull request opened; the Human merges it locally (trustmybot/tmb#183).
 * It moves on once the local base branch holds its tip: a feature to merged, a task to done.
 */
export { APPROVED };
/** The commands the Human runs, in `dir`, to merge `branch` into `base` locally. */
export function localMergeCommand(base: string, branch: string): string {
  return `git switch ${base} && git merge --no-ff ${branch}`;
}
/** An approved branch the Human will merge locally (trustmybot/tmb#183), with how to end it when tmb cannot see that merge (trustmybot/tmb#214). */
export type LocalMerge = { dir: string; command: string; otherwise: string };
/**
 * What to do with an approved branch tmb does not record merged: tmb sees a merge, a squash or a
 * rebase by hand, but not one after which the base changed the same lines again.
 */
export function endReadyLine(kind: "feature" | "task", name: string): string {
  return `If its work reached the base branch another way and tmb still shows it approved, the planner abandons ${name} with ${kind}_abandon, its reason saying where the work went`;
}
export const TRUEST = "truest";
/** Task branches live under this prefix, so no feature branch may take it. */
export const TASK_BRANCH_PREFIX = "tmb/";

/** How the Human makes a repo's first commit, as the refusal and init's line say it (trustmybot/tmb#464). */
export const FIRST_COMMIT_EXAMPLE = 'for example `git commit --allow-empty -m "first commit"`, or a commit of the files there';

/**
 * Refuses work in a repo with no commit yet: there is nothing to cut a branch from, and tmb
 * commits nothing in the Human's repo itself (trustmybot/tmb#464).
 */
export function requireFirstCommit(repo: { name: string | null; dir: string }): void {
  if (!hasNoCommit(repo.dir)) return;
  const which = repo.name === null ? `the repo at ${repo.dir}` : `the repo ${repo.name}`;
  throw new HandlerError(
    "refused",
    `${which} has no commit yet, so there is no first commit to cut branches from. The user makes one, ${FIRST_COMMIT_EXAMPLE}; tmb commits nothing itself. Then start the work again.`,
  );
}

/** The design doc a task names, as its brief and its feature's review groups show it. */
export type TaskDoc = { id: string; title: string; location: string };

/**
 * The `doc` field of a task's brief or review group: the design doc the task names, retired or
 * not, or nothing when it names none.
 */
export function docOf(store: Store, task: Task): { doc?: TaskDoc } {
  const doc = task.docId === null ? null : store.getDoc(task.docId);
  return doc === null ? {} : { doc: { id: doc.id, title: doc.title, location: doc.location } };
}

/** `lacks` as an answer holds it: left out when nothing is lacked. */
export const lacksEntry = (lacks: string[]): { lacks?: string[] } => (lacks.length === 0 ? {} : { lacks });

export { REVIEW_STRATEGIES, type ReviewStrategy };
/** What feature_brief's and `tmb role start`'s `review` name a panel review with; never a task's pick, as it needs the Human's yes at one tip. */
export const PANEL_REVIEW = "panel";
/** A review as the planner opens it. */
export type AskedReview = ReviewStrategy | typeof PANEL_REVIEW;
/** Every review strategy in order of strictness; each runs its own tests and those of the ones before it. */
export const ASKED_REVIEWS = [...REVIEW_STRATEGIES, PANEL_REVIEW] as const satisfies readonly AskedReview[];

/** A task's picked review, one of REVIEW_STRATEGIES, as its stored spec holds it. */
export type ReviewPick = { value: string; reason: string };

/** The remote tmb pushes to. */
export const ORIGIN = "origin";
