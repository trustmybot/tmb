// The record schema: one append-only events table, the projections of current state
// derived from it, and a full-text index over issues, comments, tasks and docs. Version 1 is the
// baseline; each later version is one step on top of the one before, so a new database
// and an upgraded one end up with the same tables.

import type { Database } from "bun:sqlite";
import { upgradeAbandonPermissions } from "./upgrade-abandon-permissions.ts";
import { upgradeAttribution } from "./upgrade-attribution.ts";
import { upgradeAudit } from "./upgrade-audit.ts";
import { upgradeBilling } from "./upgrade-billing.ts";
import { upgradeBudgetStopCauses } from "./upgrade-budget-stop-causes.ts";
import { upgradeDecisionLinks } from "./upgrade-decision-links.ts";
import { upgradeDocs } from "./upgrade-docs.ts";
import { upgradeExtensions } from "./upgrade-extensions.ts";
import { upgradeFailedCheckPlaces } from "./upgrade-failed-check-places.ts";
import { upgradeFailedChecks } from "./upgrade-failed-checks.ts";
import { upgradeFeatureArea } from "./upgrade-feature-area.ts";
import { upgradeGateCalls } from "./upgrade-gate-calls.ts";
import { upgradeGuardDecisions } from "./upgrade-guard-decisions.ts";
import { upgradeIssueStatus } from "./upgrade-issue-status.ts";
import { upgradeIssueStatusCategory } from "./upgrade-issue-status-category.ts";
import { upgradeRequiredReads } from "./upgrade-required-reads.ts";
import { upgradeIssueMilestone } from "./upgrade-issue-milestone.ts";
import { upgradeGithubFields } from "./upgrade-github-fields.ts";
import { upgradeLabels } from "./upgrade-labels.ts";
import { upgradeLaunchFolder } from "./upgrade-launch-folder.ts";
import { upgradeLinkSource } from "./upgrade-link-source.ts";
import { upgradeMessages } from "./upgrade-messages.ts";
import { upgradeMentionedTeams } from "./upgrade-mentioned-teams.ts";
import { upgradeMentions } from "./upgrade-mentions.ts";
import { upgradeReviewSearch } from "./upgrade-review-search.ts";
import { upgradeBotobCommentRoutes } from "./upgrade-botob-comment-routes.ts";
import { upgradeBotobDelivery } from "./upgrade-botob-delivery.ts";
import { upgradeConversations } from "./upgrade-conversations.ts";
import { upgradeMessageRoutes } from "./upgrade-message-routes.ts";
import { upgradeModelRequests } from "./upgrade-model-requests.ts";
import { upgradeModels } from "./upgrade-models.ts";
import { upgradeMilestoneDueOn } from "./upgrade-milestone-due-on.ts";
import { upgradeIssueRepo } from "./upgrade-issue-repo.ts";
import { upgradeIssueLinks } from "./upgrade-issue-links.ts";
import { upgradeAuthorAssociation } from "./upgrade-author-association.ts";
import { upgradeIssueLinkStage } from "./upgrade-issue-link-stage.ts";
import { upgradeOpenedReview } from "./upgrade-opened-review.ts";
import { upgradeUserNotices } from "./upgrade-user-notices.ts";
import { upgradePackedEntries } from "./upgrade-packed-entries.ts";
import { upgradeSearchIndex } from "./upgrade-search-index.ts";
import { upgradePanel } from "./upgrade-panel.ts";
import { upgradePassedChecks } from "./upgrade-passed-checks.ts";
import { upgradePendingChanges } from "./upgrade-pending-changes.ts";
import { upgradePendingPosts } from "./upgrade-pending-posts.ts";
import { upgradeRemoteEdits } from "./upgrade-remote-edits.ts";
import { upgradeQuestions } from "./upgrade-questions.ts";
import { upgradePrDiscussions } from "./upgrade-pr-discussions.ts";
import { upgradePrices } from "./upgrade-prices.ts";
import { upgradePullRequestCommits } from "./upgrade-pull-request-commits.ts";
import { upgradePullRequests } from "./upgrade-pull-requests.ts";
import { upgradeReleases } from "./upgrade-releases.ts";
import { upgradeRemotes } from "./upgrade-remotes.ts";
import { upgradeRepoId } from "./upgrade-repo-id.ts";
import { upgradeRepoRequired } from "./upgrade-repo-required.ts";
import { upgradeRequestReports } from "./upgrade-request-reports.ts";
import { upgradeRequestedModel } from "./upgrade-requested-model.ts";
import { upgradeRepoRoot } from "./upgrade-repo-root.ts";
import { upgradeReviewLinks } from "./upgrade-review-links.ts";
import { upgradeRunEffortSource } from "./upgrade-run-effort-source.ts";
import { upgradeRunMeasures } from "./upgrade-run-measures.ts";
import { upgradeRunModels } from "./upgrade-run-models.ts";
import { upgradeAccountsAfterMissedSteps, upgradeHostReportAfterMissedSteps, upgradeSessionRole } from "./upgrade-session-role.ts";
import { upgradeSessions } from "./upgrade-sessions.ts";
import { upgradeSettingImportRepo } from "./upgrade-setting-import-repo.ts";
import { upgradeStateNames } from "./upgrade-state-names.ts";
import { upgradeTableNames } from "./upgrade-table-names.ts";
import { upgradeStopCauses } from "./upgrade-stop-causes.ts";
import { upgradeVocabularyNames } from "./upgrade-vocabulary-names.ts";
import { SCHEMA_SQL } from "./schema-v1.ts";
import { VERSION_10_SQL, VERSION_11_SQL, VERSION_2_SQL, VERSION_3_SQL, VERSION_4_SQL, VERSION_5_SQL, VERSION_6_SQL, VERSION_7_SQL, VERSION_8_SQL, VERSION_9_SQL } from "./schema-v2-to-v11.ts";
import { VERSION_12_SQL } from "./schema-v12.ts";
import { VERSION_13_SQL, VERSION_14_SQL, VERSION_15_SQL, VERSION_16_SQL, VERSION_17_SQL } from "./schema-v13-to-v17.ts";

export { SCHEMA_SQL };

/** Projection tables, children before parents so they can be emptied in this order. */
export const PROJECTION_TABLES = [
  "roles",
  "role_changes",
  "waivers",
  "review_marks",
  "setting_changes",
  "freezes",
  "feedback_reports",
  "imports",
  "pending_posts",
  "remote_edits",
  "decision_links",
  "comments",
  "issue_links",
  "pending_changes",
  "failed_check_pull_requests",
  "failed_checks",
  "passed_checks",
  "pull_request_reviews",
  "pull_request_commits",
  "pull_request_tasks",
  "pull_requests",
  "releases",
  "accounts",
  "check_runs",
  "reviews",
  "questions",
  "local_runs",
  "runs",
  "extensions",
  "gate_decisions",
  "tasks",
  "docs",
  "messages",
  "sessions",
  "conversations",
  "features",
  "issues",
  "milestones",
  "labels",
  "remotes",
  "repos",
] as const;

export type ProjectionTable = (typeof PROJECTION_TABLES)[number];

// Version 18: features and tasks name their repo by `repo_id`, a foreign key to `repos`, in place
// of the `repo` text column (trustmybot/tmb#466); upgrade-repo-id.ts moves each row over.
// Version 19: setting changes and imports do the same, NULL staying NULL for no one repo
// (trustmybot/tmb#466); upgrade-setting-import-repo.ts moves each row over.
// Version 20: a `remotes` table, and every mirrored row and sync_state row names its remote by a
// foreign key to it in the `remote` column (trustmybot/tmb#467); upgrade-remotes.ts moves each row over.
// Version 21: a feature's or task's pull request is a `pull_requests` row linked to it, and the
// `pr_url` columns go (trustmybot/tmb#405); upgrade-pull-requests.ts makes or links each row.
// Version 22: a guard decision is written `asked` before the gate's work and answered once, so its
// `reason` is nullable and it has an `updated_at` (trustmybot/tmb#445); upgrade-guard-decisions.ts.
// Version 23: a `sessions` table, and the events, tasks and runs an agent writes name its session,
// while `freezes.session_id` becomes a foreign key to it (trustmybot/tmb#63); upgrade-sessions.ts.
// Version 24: a review names its task or feature branch and its commit, and `target_kind` and `target`
// go; guard decisions name their session and run, runs their tmb version, and search reads tasks
// (trustmybot/tmb#406); upgrade-review-links.ts.
// Version 25: a run names its host, its effort, the stopped run it resumes, why it stopped, where its
// tokens came from and its tool calls, all NULL on older runs (trustmybot/tmb#256); upgrade-run-measures.ts.
// Version 26: an issue has a priority and names its repo, both NULL on older issues, and an `issue_links`
// table links one issue to another (trustmybot/tmb#402); upgrade-issue-links.ts.
// Version 27: a `docs` table, one row per design document of a repo, and a task names the doc it
// implements in `doc_id`, NULL on older tasks (trustmybot/tmb#302); upgrade-docs.ts.
// Version 28: a discussion belongs to an issue or to a pull request, exactly one, and a run names its
// model and the configured agent that ran it, all NULL on older rows (trustmybot/tmb#411); upgrade-pr-discussions.ts.
// Version 29: an `extensions` table, one row per agent, skill, tool server or host plugin a project adds,
// and a run names the created agent that ran it in `extension_id`, NULL on older runs (trustmybot/tmb#468); upgrade-extensions.ts.
// Version 30: an issue that names no repo gets one by the rules that hold for a new issue: its remote's repo,
// the record's only repo, else its oldest task's repo; else it stays NULL (trustmybot/tmb#466); upgrade-issue-repo.ts.
// Version 31: tasks and feature branches take the adopted state names (a task's open is in_progress, closed is
// done, ready is approved, dropped is abandoned), and `drop_reason` becomes `abandon_reason`; old events read
// with the new names; upgrade-state-names.ts.
// Version 32: `discussions` becomes `comments` and `guard_decisions` becomes `gate_decisions`, with their indexes;
// old events read with the new record kinds; upgrade-table-names.ts.
// Version 33: a gate decision waiting for its answer is `pending`, no longer `asked`, and `role_changes.action`
// becomes `permission`; old events read with the new names; upgrade-vocabulary-names.ts.
// Version 34: a run's stop cause `out_of_turns` is `max_turns` and `killed` is `canceled`; old events read
// with the new names; upgrade-stop-causes.ts.
// Version 35: the permissions `task.drop` and `feature.drop` are `task.abandon` and `feature.abandon` in
// `role_changes`; old events read with the new names; upgrade-abandon-permissions.ts.
// Version 36: a feature branch names its code graph area in `area`, NULL on older feature branches
// (decision 01M8ZM09EFGR7EFPDXQRCV1MXR); upgrade-feature-area.ts.
// Version 37: a local issue names its milestone by `milestone_id`, a `milestones` row of its repo, and the
// `milestone` text column goes (decision 01M902CCS99MF4A471FYVSQSQA); upgrade-issue-milestone.ts.
// Version 38: a blocked_by issue link names the stage it blocks in `stage`, NULL (uncertain) on older links (IP-13);
// upgrade-issue-link-stage.ts.
// Version 39: every issue, task and feature branch names its repo: `repo_id` of `issues`, `tasks` and `features`
// becomes NOT NULL, and a row that named none takes the project folder's `.` row; upgrade-repo-required.ts.
// Version 40: a repo row keeps its repo's root commit in `root_commit`, NULL on older rows, so a renamed repo
// folder keeps its row; upgrade-repo-root.ts.
// Version 41: a run keeps the model its start asked for in `requested_model`, NULL on older runs, while `model`
// takes the one its transcript resolved; upgrade-requested-model.ts.
// Version 42: a mirrored comment keeps its author's role on the remote in `author_association`, NULL (unknown) on older
// comments; upgrade-author-association.ts.
// Version 43: an issue keeps its status in GitHub's words in `status`; each local issue gets one by its state and tasks,
// a mirrored one stays NULL until the next poll reads every issue again; upgrade-issue-status.ts.
// Version 44: `prices` and `exchange_rates` copy the published price file, rows only added and not folded from
// events, and a run and a session have an `amount`, NULL on older rows (trustmybot/tmb#840); upgrade-prices.ts.
// Version 45: an issue keeps its GitHub issue fields, a pull request its labels, assignees and milestone, and a session
// its areas, each NULL until read; the next poll reads every issue and pull request again; upgrade-required-reads.ts.
// Version 46: a run says where its effort came from in `effort_source`, and an ended run that had no effort gets its role's
// at its start, else medium, marked `backfilled`; upgrade-run-effort-source.ts.
// Version 47: a `failed_checks` table, one row per failed attempt of a check on a pull request and how it
// ended and what failed inside it, empty on an upgraded record (trustmybot/tmb#864); upgrade-failed-checks.ts.
// Version 48: an ended run whose `model` is the short name its start asked for keeps it in `requested_model`, and `model`
// takes the exact one its cost names, NULL when it names none (trustmybot/tmb#834); upgrade-run-models.ts.
// Version 49: an issue keeps the category GitHub puts its status in, in `status_category`; each local issue gets its status's,
// a mirrored one stays NULL until the next poll reads every issue again; upgrade-issue-status-category.ts.
// Version 50: a milestone keeps its due date, a day, in `due_on`, NULL when it has none; the next poll reads every milestone
// again; upgrade-milestone-due-on.ts.
// Version 51: a mirrored issue, comment and pull request keep whose decision their post's last line says it is in
// `decided_by` and the planner's family in `agent_family`, NULL on older rows; upgrade-attribution.ts.
// Version 52: a mirrored issue, pull request, comment and milestone keeps the rest of what the remote's lists and the batched
// ask say of it, such as who wrote it, when it closed and a review comment's line and thread, each NULL until read; a
// `pull_request_reviews` table holds each review of a pull request, empty on an upgraded record; a pull request's title and branches
// start as its events left them; the next poll reads every list again; upgrade-github-fields.ts.
// Version 53: a pull request linked to a feature branch or a task says how the link was made in `link_source`, `tmb` on
// each row linked before, NULL with no link; upgrade-link-source.ts.
// Version 54: a `pull_request_commits` table holds the ids of a pull request's commits in order, and `commits_cut` says whether
// the remote has more, both empty until read; a `pull_request_tasks` table links a pull request to each task it delivers or holds
// a commit of, empty until a fold or a backfill fills it; upgrade-pull-request-commits.ts.
// Version 55: a `labels` table holds each label of a repo by its name, with its color and description, empty until the
// syncer reads a label on an item; upgrade-labels.ts.
// Version 56: a `releases` table holds each release of a repo on its remote and each tag with none, empty until a poll with
// `sync.releases` on reads them; upgrade-releases.ts.
// Version 57: a `passed_checks` table holds each check that passed on a pull request linked to local work, empty on an upgraded
// record, and a failed check names its workflow in `workflow`, NULL on older rows; upgrade-passed-checks.ts.
// Version 58: an `accounts` table holds each login of a repo that the record's rows name, with its role there and whether it is the
// project's own, which the next sync sets from the `account` setting; upgrade-accounts.ts.
// Version 59: a mirrored issue, pull request and comment says whether its text mentioned the project's account in `mentioned`, 0 on
// every older row until the syncer next folds its item (trustmybot/tmb#952); upgrade-mentions.ts.
// Version 60: a session updated event may set `role`, when a main session claims a worker's or reviewer's run (trustmybot/tmb#802);
// a record a build of that branch left at its own version 51, 52, 55 or 56 gets the steps it missed, before version 58 reads
// their tables; upgrade-session-role.ts.
// Version 61: a run keeps what the host that tmb started for it reported on its own output in `host_report`, NULL on older
// runs and on every subagent's (trustmybot/tmb#802); a record a build of that branch left at its own version 59 or 60 gets
// version 59's step first; upgrade-host-report.ts, upgrade-session-role.ts.
// Version 62: the word search finds a pull request review by its body: a `search` row for each review held, and the fold writes
// one for each review from here on; upgrade-review-search.ts.
// Version 63: a session keeps the folder it was launched in, relative to the project root, in `launch_folder`, NULL on older
// sessions (trustmybot/tmb#1021); upgrade-launch-folder.ts.
// Version 64: a mirrored issue, pull request and comment keeps which of the account's teams its text mentioned in
// `mentioned_teams`, NULL on every older row (trustmybot/tmb#1042); upgrade-mentioned-teams.ts.
// Version 65: a run and a session keep how they were billed in `billing` and their host's word for the model's provider in
// `provider`, NULL on every older row (trustmybot/tmb#838); upgrade-billing.ts.
// Version 66: a feature branch keeps the panel review approved at one of its commits in `panel`, NULL on every older row and on a
// branch with no panel; upgrade-panel.ts.
// Version 67: a `pending_changes` table holds each change of the Human's to a mirrored issue from before the remote is asked, and
// a `remote_guards` table the values nothing writes there without the Human's answer, both empty on an upgraded record;
// upgrade-pending-changes.ts.
// Version 68: a feature branch keeps the ordinary review the planner last opened on it in `opened_review`, NULL on every older
// row; upgrade-opened-review.ts.
// Version 69: a session keeps its name, unique whatever its case, where that came from, its host's own name for it and the session it
// took over from, NULL on every older row; a `messages` table holds the messages between sessions and a `deliveries` table what each
// session is to be told of, both empty on an upgraded record (trustmybot/tmb#1146); upgrade-messages.ts.
// Version 70: a run's stop cause may also be `max_budget` or `input_required`; upgrade-budget-stop-causes.ts.
// Version 71: a `questions` table holds each question a role asked the planner in the middle of its run, with its answer, empty on
// an upgraded record (trustmybot/tmb#1167); upgrade-questions.ts.
// Version 72: a notice may come from the user, `from_session` NULL, where every other message names the session that sent it; every
// message held stays as it is (trustmybot/tmb#1198); upgrade-user-notices.ts.
// Version 73: a `pending_posts` table holds each local issue, note and decision that is to be posted on the remote, empty on an
// upgraded record; upgrade-pending-posts.ts.
// Version 74: a `remote_edits` table holds each edit on the remote of a text of the user's that the record did not take before it was
// known who made it, empty on an upgraded record; upgrade-remote-edits.ts.
// Version 75: a failed check says where it ran, a pull request, a merge queue or a base branch, with its repo, its branch and,
// on a base branch, the places of its commit and of its passes' commits, and a `failed_check_pull_requests` table ties one that ran on
// no pull request to those it may come from; every row held is a pull request's;
// upgrade-failed-check-places.ts.
// Version 76: a `models` table holds each model ID a run or a session names, with its family, model and version, a `model_builds`
// table each exact build of a local model, and a `local_runs` table the build, server, settings, computer and speed of each run a
// local server served; an upgraded record has a row for each ID it names, and no build and no local run (trustmybot/tmb#1348);
// upgrade-models.ts.
// Version 77: a `message_routes` table holds each request whose wake went through another program than tmb, with how that went, empty
// on an upgraded record; upgrade-message-routes.ts.
// Version 78: verified BoToB bindings and per-recipient service wake evidence start empty; upgrade-botob-delivery.ts.
// Version 79: a `conversations` table holds each conversation with a planner, with the address, the shown name and the labels that its
// sessions held, and `sessions.conversation_id` names it in place of `continues_id`; an upgraded record has one for each chain of
// planner sessions a clear linked and one for each other planner session. `sessions.apart` says whether a session is in use on its own;
// upgrade-conversations.ts.
// Version 80: a `botob_comment_routes` table holds each wake for a comment on the remote that went through BoToB, with how that went,
// empty on an upgraded record; upgrade-botob-comment-routes.ts.
// Version 81: a `model_requests` table holds each request a model answered, a `usage_groups` table what many of them share, such as the
// run or the session that made them, and a `request_sources` table where their ids are unique, not folded from events. An upgraded
// record holds the cost of its runs, and of its sessions with tmb work, there as totals (trustmybot/tmb#1436), and
// `cost` and `amount` of runs and sessions are gone, as is what nothing read of them; upgrade-model-requests.ts.
// Version 82: a gate decision is a refusal, a call allowed without judging it, or an allow that turned down the claim of a start line. A `pending_gate_calls` table holds each call of the gate not answered yet and an
// `allowed_gate_calls` table the newest allowed call of each kind, not folded from events and empty on an upgraded record, which keeps
// every gate decision it held; upgrade-gate-calls.ts.
// Version 83: an event keeps its long values compressed in `packed`, a mark in `data` holding the place of each; the older events are
// packed too, each with every value it held; upgrade-packed-entries.ts, packed-entries.ts.
// Version 84: the full-text index `search` keeps no copy of the texts it indexes: a `search_entries` table names each entry and the view
// `search_texts` gives its title and body from the record's tables, where the index reads them; upgrade-search-index.ts.
// Version 85: a `decision_links` table holds the links from a decision or a note to what it concerns, empty on an upgraded record;
// upgrade-decision-links.ts.
// Version 86: a `request_reports` table holds what a provider itself reports of each request it served, not folded from events and empty
// on an upgraded record; upgrade-request-reports.ts.

/** One step: SQL, or code for a step SQL alone cannot take. A step's code is frozen with it and never reads today's projections. */
export type SchemaStep = string | ((db: Database) => void);

/** The step to each version, in order: the step at index i takes a database from version i to version i + 1. */
export const SCHEMA_STEPS: readonly SchemaStep[] = [SCHEMA_SQL, VERSION_2_SQL, VERSION_3_SQL, VERSION_4_SQL, VERSION_5_SQL, VERSION_6_SQL, VERSION_7_SQL, VERSION_8_SQL, VERSION_9_SQL, VERSION_10_SQL, VERSION_11_SQL, VERSION_12_SQL, (db) => upgradeAudit(db, VERSION_13_SQL), VERSION_14_SQL, VERSION_15_SQL, VERSION_16_SQL, VERSION_17_SQL, upgradeRepoId, upgradeSettingImportRepo, upgradeRemotes, upgradePullRequests, upgradeGuardDecisions, upgradeSessions, upgradeReviewLinks, upgradeRunMeasures, upgradeIssueLinks, upgradeDocs, upgradePrDiscussions, upgradeExtensions, upgradeIssueRepo, upgradeStateNames, upgradeTableNames, upgradeVocabularyNames, upgradeStopCauses, upgradeAbandonPermissions, upgradeFeatureArea, upgradeIssueMilestone, upgradeIssueLinkStage, upgradeRepoRequired, upgradeRepoRoot, upgradeRequestedModel, upgradeAuthorAssociation, upgradeIssueStatus, upgradePrices, upgradeRequiredReads, upgradeRunEffortSource, upgradeFailedChecks, upgradeRunModels, upgradeIssueStatusCategory, upgradeMilestoneDueOn, upgradeAttribution, upgradeGithubFields, upgradeLinkSource, upgradePullRequestCommits, upgradeLabels, upgradeReleases, upgradePassedChecks, upgradeAccountsAfterMissedSteps, upgradeMentions, upgradeSessionRole, upgradeHostReportAfterMissedSteps, upgradeReviewSearch, upgradeLaunchFolder, upgradeMentionedTeams, upgradeBilling, upgradePanel, upgradePendingChanges, upgradeOpenedReview, upgradeMessages, upgradeBudgetStopCauses, upgradeQuestions, upgradeUserNotices, upgradePendingPosts, upgradeRemoteEdits, upgradeFailedCheckPlaces, upgradeModels, upgradeMessageRoutes, upgradeBotobDelivery, upgradeConversations, upgradeBotobCommentRoutes, upgradeModelRequests, upgradeGateCalls, upgradePackedEntries, upgradeSearchIndex, upgradeDecisionLinks, upgradeRequestReports];

/** Runs one schema step on `db`. */
export function runStep(db: Database, step: SchemaStep): void {
  if (typeof step === "string") db.run(step);
  else step(db);
}

export const SCHEMA_VERSION = SCHEMA_STEPS.length;
