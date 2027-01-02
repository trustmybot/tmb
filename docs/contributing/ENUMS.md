# DB enums

This page lists every set of allowed values in the record and the code graph, and the fixed vocabularies in tmb's code. A value follows an established convention where one exists and is invented only where none applies, the same rule as [`LABELS.md`](LABELS.md). The price list's vocabularies (vendors, kinds, tiers) are in [`PRICE_LIST.md`](PRICE_LIST.md#4-the-fields), not copied here.

The engine, the role prompts and the planner decide what to do from these values, so a typo or an unannounced rename breaks them without a compile error.

**This page lists the values as the schemas and the code define them.** The [lint guard](#lint-guard), [tests/lint/enums.test.ts](../../tests/lint/enums.test.ts), compares it with the code.

## Where a vocabulary is enforced

A vocabulary is owned in one of three places:

- **By the engine, for the record.** The record's schema has no `CHECK` on a list of values, but for the states each kind of [message](#messagesstate--how-a-notice-or-a-request-stands) may have ([`TRAJECTORY.md`](../architecture/TRAJECTORY.md#details-schema)). Its lists are in `src/engine/record/values.ts`, with the actor's lists in `src/engine/record/actor.ts`, and the engine checks them when it writes an event, never when it replays one (`src/engine/record/projections.ts`).
- **By a `CHECK` in the schema, for the code graph** (the [@trustmybot/code-graph](https://github.com/trustmybot/code-graph) package's `src/database/db.ts`).
- **By the code that writes it**, for the rest. `tasks.state`, `features.state`, `reviews.verdict`, and `runs.outcome` are such columns. Each table below names its source.

---

## Canonical ENUM tables

### `events.record_kind` — what an event is about

| Value | Projection table |
|---|---|
| `issue` | `issues` |
| `comment` | `comments` |
| `task` | `tasks` |
| `feature` | `features` |
| `run` | `runs` |
| `check_run` | `check_runs` |
| `review` | `reviews` |
| `gate_decision` | `gate_decisions` |
| `waiver` | `waivers` |
| `review_mark` | `review_marks` |
| `setting_change` | `setting_changes` |
| `freeze` | `freezes` |
| `feedback_report` | `feedback_reports` |
| `import` | `imports` |
| `role_change` | `role_changes` |
| `role` | `roles` |
| `repo` | `repos` |
| `remote` | `remotes` |
| `milestone` | `milestones` |
| `pull_request` | `pull_requests` |
| `session` | `sessions` |
| `conversation` | `conversations` |
| `issue_link` | `issue_links` |
| `doc` | `docs` |
| `extension` | `extensions` |
| `failed_check` | `failed_checks` |
| `pull_request_review` | `pull_request_reviews` |
| `label` | `labels` |
| `release` | `releases` |
| `passed_check` | `passed_checks` |
| `account` | `accounts` |
| `pending_change` | `pending_changes` |
| `message` | `messages` |
| `question` | `questions` |
| `pending_post` | `pending_posts` |
| `remote_edit` | `remote_edits` |
| `decision_link` | `decision_links` |

The engine checks it. Before schema version 32 a comment was a `discussion`, in the `discussions` table, and a gate decision a `guard_decision`, in `guard_decisions`; an older event keeps its kind as written and reads as the new one.

### `events.type` — event type

| Value | Meaning |
|---|---|
| `created` | The record's first event; it makes the projection row |
| `updated` | A change to the columns the record kind allows to change. A `gate_decision` is written whole since schema version 82 and never changes; one an older version left `pending` changes once, to its answer, by any later version too. A `session` changes its end, its cost and the conversation it belongs to. A `conversation` changes its address, its shown name and its areas. A `message` changes its state, who holds it and whom it is for. An `issue_link` changes only its `removed_at`: set when the link is removed, cleared when it is added again. A `doc` changes its location, body, title, purpose or state; retiring it sets its state and keeps its row. An `extension` changes its state and attachments; an uninstall sets its state to `removed` and keeps its row. A `review` changed only once, by the upgrade to version 24, which linked it to its task and its commit (trustmybot/tmb#406). `repo`, `waiver`, `setting_change`, `feedback_report`, `import` and `role_change` have none; a `failed_check` changes its pull request, when another one that holds its commit is tied closer to local work, the passes that say how it ended, and once the names of what failed inside it; a `pull_request_review` follows the remote's review, a `release` the remote's release or tag, and an `account` what the remote last said of the login and the `account` setting; a `pending_change` changes until it is settled; a `comment` changes only when it is mirrored, or once when a note or a decision is posted ([TRAJECTORY.md](../architecture/TRAJECTORY.md#comments)) |
| `accounts_named` | The remote accounts that made earlier events of the record, by event id, learned later by a backfill. It changes no row ([TRAJECTORY.md](../architecture/TRAJECTORY.md#events)) |

Owned by the code (`src/engine/record/projections.ts`); no `CHECK`.

### `events.actor_kind` and `actor_role` — who wrote

| Column | Value | Meaning |
|---|---|---|
| `actor_kind` | `human` | The user. Carries no role and no host |
| `actor_kind` | `agent` | An agent. Carries a role and a host |
| `actor_kind` | `tmb` | tmb itself, for a write no person or agent made. Carries a source, and no role or host |
| `actor_role` | `planner` | The host's main agent, addressed as bro |
| `actor_role` | `worker` | The subagent that carries out one task |
| `actor_role` | `reviewer` | The agent that judges a branch or a task it did not write |
| `actor_role` | a created role's name | An agent of a role the project created, in lowercase letters, digits and `-` |

The engine checks it. `runs.role` takes the same values. A `tmb` actor has no role and names its source in `actor_source`: `syncer`, `upgrade`, or `lifecycle`, for what tmb writes on its own: a move it makes after another one, such as closing an issue whose work is all on the base branch. An amount is no event of its own: it is worked out from the requests, at the prices the record holds, each time it is read. Only the syncer's events may name a remote account in `actor_remote`, and only an agent's may name its session in `actor_session`.

### `issues.state` — issue lifecycle

| Value | Source | Meaning |
|---|---|---|
| `open` | GitHub | Newly created, not yet closed |
| `closed` | GitHub | Resolved |

These two states deliberately match GitHub's issue states. The engine checks it.

### `issues.priority` — how pressing an issue is

| Value | Source | Meaning |
|---|---|---|
| `urgent` | tmb | Comes before everything else |
| `high` | tmb | Comes next |
| `medium` | tmb | Comes after high |
| `low` | tmb | Comes last of the list |

Owned by the code (`src/engine/record/values.ts`). The engine checks it on tmb's own writes. A value outside the list that the syncer mirrors from the remote is kept as it is and ordered after `low`; an issue with no priority comes last. NULL on an issue from before version 26 (trustmybot/tmb#402).

### `issues.status` — an issue's status, not a task's state

| Value | Source | Meaning |
|---|---|---|
| `draft` | GitHub | Open, not yet ready to be planned |
| `backlog` | GitHub | Open, waiting to be picked |
| `todo` | GitHub | Open, picked for the next work |
| `in_progress` | GitHub | Open, with work under way |
| `in_review` | GitHub | Open, with work waiting for review |
| `done` | GitHub | Closed as completed |
| `not_planned` | GitHub | Closed, will not be done |
| `duplicate` | GitHub | Closed as a duplicate of another issue |

An issue's status in GitHub's words, lower case with `_` for a space; it is not a task's state (`tasks.state`). The first five are open, the last three closed, and tmb's own writes keep an issue's `state`, `state_reason` and status in agreement (`done` is `completed`), and the engine checks them. A mirrored issue holds what the remote last showed, so when the remote's answer to a close shows no status on the list, the status follows at the next sync. A name the syncer mirrors from the remote that is off the list is kept as GitHub wrote it; NULL on a mirrored issue until the syncer reads it.

### `issues.status_category` — the category of an issue's status

| Value | Source | Meaning |
|---|---|---|
| `backlog` | GitHub | Open, not picked yet: `draft` and `backlog` |
| `planned` | GitHub | Open, picked for later: `todo` |
| `started` | GitHub | Open, with work under way: `in_progress` and `in_review`. An open issue in it is active |
| `completed` | GitHub | Closed as completed: `done` |
| `not_planned` | GitHub | Closed, will not be done: `not_planned` |
| `duplicate` | GitHub | Closed as a duplicate: `duplicate` |

The keys of GitHub's status categories, as it answered them on 2026-12-22. Owned by the code (`src/engine/record/values.ts`), whose map gives each status tmb sets its category. A category the remote gives is kept as it wrote it, on this list or off it. NULL on an issue with no status, on one whose status is off tmb's list and whose category the remote does not name, and on a mirrored issue until the syncer reads it.

### `issues.decided_by` — whose decision a post carries

| Value | Source | Meaning |
|---|---|---|
| `human` | tmb | Its attribution line says the user decided it, or the user typed it in tmb with no line |
| `planner` | tmb | Its attribution line says it is the planner's own, or an agent recorded or changed it in tmb with no line |

`comments.decided_by` and `pull_requests.decided_by` hold the same values. NULL when nothing says it ([ISSUES.md](../architecture/ISSUES.md#whose-decision-a-post-carries)). Owned by the code (`src/engine/record/attribution.ts`); the database checks it.

### `issue_links.kind` — how one issue links to another

| Value | Source | Meaning |
|---|---|---|
| `parent` | tmb | The target is the issue's parent |
| `blocked_by` | tmb | The target blocks the issue: while the target is open, the issue reads as blocked. Two issues never block each other |
| `duplicate_of` | tmb | The issue duplicates the target |

Owned by the code (`src/engine/record/values.ts`). The engine checks it (trustmybot/tmb#402).

### `issue_links.stage` — what a blocked_by link blocks

| Value | Source | Meaning |
|---|---|---|
| `implementation` | tmb | The target blocks starting the work on the issue |
| `validation` | tmb | The target blocks accepting the issue's work |
| `integration` | tmb | The target blocks merging the issue's work |

Owned by the code (`src/engine/record/values.ts`). The store checks it, and refuses it on a link that is not blocked_by. NULL, on a link the syncer mirrors and on every link from before version 38, reads as uncertain, which never permits a merge (IP-13).

### `decision_links.kind` — how a decision links to what it concerns

| Value | Source | Meaning |
|---|---|---|
| `replaces` | tmb | The target, a decision or a note, no longer applies |
| `narrows` | tmb | The target, a decision or a note, applies to less than it says |
| `conflicts_with` | tmb | The two entries cannot both hold; read from both ends |
| `waits_on` | tmb | The entry is to be looked at again once the target, an issue, closes |
| `applies_to` | tmb | The entry is about the target: an issue, a task or a pull request |

Owned by the code (`src/engine/record/values.ts`). The engine checks it, and the store checks the target's type ([TRAJECTORY.md](../architecture/TRAJECTORY.md#a-decision-links-to-what-it-concerns)).

### `decision_links.target_kind` — what a decision link points at

| Value | Source | Meaning |
|---|---|---|
| `comment` | tmb | A decision or a note |
| `issue` | tmb | An issue |
| `task` | tmb | A task |
| `pull_request` | tmb | A pull request |

The record kinds a link may point at. Owned by the code (`src/engine/record/values.ts`). The engine checks it.

### A decision's status

Worked out by `change_trace` on each read from the live links; there is no column. TRAJECTORY.md holds [the rule for each](../architecture/TRAJECTORY.md#a-decision-links-to-what-it-concerns).

| Value | Meaning |
|---|---|
| `replaced` | Another entry replaces it |
| `in conflict` | It conflicts with another entry, and neither is replaced |
| `waiting` | An issue it waits on is open |
| `due another look` | An issue it waited on is closed |
| `narrowed` | Another entry narrows it |
| `no later link recorded` | None of these, which is no proof that it still applies |

Owned by the code (`DECISION_STATUSES` in `src/engine/record/values.ts`).

### `comments.kind` — narrative kind in issue comments

| Value | Source | Meaning |
|---|---|---|
| `note` | tmb | Running narrative on an issue |
| `decision` | tmb | A decision and its reason |
| `comment` | GitHub | A comment on an issue, mirrored from the remote. Only the syncer writes one |

The engine checks it.

### `milestones.state` — milestone lifecycle

| Value | Source | Meaning |
|---|---|---|
| `open` | GitHub | Still taking issues |
| `closed` | GitHub | Closed: a mirrored one on the remote, a local one by the user |

The engine checks it.

### `pending_changes.state` — a change that waits for the remote

| Value | Meaning |
|---|---|
| `sending` | On its way in the user's call that asks for it. Once its `sending_until` ran out that run was killed, and the change waits |
| `waiting` | The remote was not reached or could not answer, or a setting holds the change back. The next sync tries again; one whose send got no answer it sends no second time |
| `conflict` | The user and the remote [changed the same](../architecture/TRAJECTORY.md#both-sides-changes-are-merged), or the remote refused the change on a later try, or a new issue still owes it to the remote and [issues left the setting](../architecture/TRAJECTORY.md#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind). Once [the value is guarded](../architecture/TRAJECTORY.md#the-guard-of-a-value), any other value there is a conflict. Only the user settles it |
| `applied` | The remote took it, or already held the value; or it is the state the issue showed already, named [while tmb may still close the issue](../architecture/TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept) |
| `applied_in_part` | The remote took only a part of it, in the call that asked for it: the state without its status, or some names of a list |
| `refused` | The remote took none of it, or did not say, in the call that asked for it, and trying again would not change that |
| `superseded` | Written by earlier builds only: the remote's own change was the newer one, so its value stood |
| `discarded` | The user kept the remote's value, took the change back or asked for another value later |

Owned by the code (`src/engine/record/values.ts`); no `CHECK`. The first three are live, the rest are settled and stay. [How a change comes to each](../architecture/TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept).

### `pending_posts.state` — a local issue or comment to be posted

| Value | Meaning |
|---|---|
| `waiting` | The next sync posts it, or a setting, a refusal of access by the remote, to it or to a post tried before it, an earlier note or decision on its issue that may still be on its way, or an issue in a repository no sync reads holds it back; `why` says which |
| `sending` | A sync is posting it, or no answer came, so it may be on the remote already. After its `sending_until`, a whole read of the issues, or of its issue's comments, finds it there; one that began at least two minutes later and does not find it sets it waiting again. Where no read can tell, it stays, and `why` says so |
| `refused` | The remote refused its text or a field, its text holds a bare record id, or a comment's issue is gone from the remote. An edit of the issue makes its row wait again; a note or a decision has no edit |
| `sent` | It is on the remote |
| `dropped` | It is not posted: its issue was closed first, or `sync.issues.push` no longer names its kind or the direction is `pull`, at the next sync, or at once with a write to the issue or a save on the dashboard's Sync card. Only the user's edit queues the issue again, in a new row |

Owned by the code (`src/engine/record/values.ts`); no `CHECK`. The first three are live, the rest are settled and stay.

### `remote_edits.state` — an edit on the remote of a text of the user's

| Value | Meaning |
|---|---|
| `checking` | The remote shows another text than the record, and is still to be asked who edited it. The next poll asks again where it gave no answer |
| `open` | Somebody else edited it, or nobody can say for sure that they did not. The record keeps its own text, and the user is to answer. It stays `open` while a later text is asked about, with `editors` NULL until then |
| `kept` | The user [kept their own text](../architecture/TRAJECTORY.md#a-text-the-user-kept-is-put-back-on-the-remote), which the remote does not hold yet |
| `ticked` | The edit of an issue's body [only ticked or unticked checkboxes](../architecture/TRAJECTORY.md#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation), and somebody other than the user, or nobody known, ticked a required outcome in it. The record holds the remote's text, and nobody confirmed the outcome |
| `taken` | Only the user edited it, somebody else ticked no required outcome or one that was then confirmed, or the user [took the edit](../architecture/TRAJECTORY.md#the-user-answers-somebody-elses-edit), and the record holds the remote's text |
| `gone` | There is nothing to answer: the remote shows the record's text again, or says that its own was never edited |

Owned by the code (`src/engine/record/values.ts`); no `CHECK`. The first three are live, the rest are ends and stay. [How an edit comes to each](../architecture/TRAJECTORY.md#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it).

### `pull_requests.state` — a pull request on the remote

| Value | Source | Meaning |
|---|---|---|
| `open` | GitHub | Open, a draft or not |
| `merged` | GitHub | Merged; final |
| `closed` | GitHub | Closed without a merge |

The engine checks it.

### `pull_requests.link_source` — how a pull request was linked to its work

| Value | Meaning |
|---|---|
| `tmb` | tmb linked it as the pull request that delivers its feature branch or old task: when tmb opened it, or when the syncer read it from that branch into its base branch |
| `commit` | The record's evidence: its head commit is of that work |
| `branch_name` | The record's evidence: its head branch is that work's branch |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. NULL exactly when the pull request has no link ([the rule](../architecture/TRAJECTORY.md#a-pull-request-is-linked-to-its-work-by-evidence)).

### `pull_request_tasks.link_source` — how a pull request was linked to a task

| Value | Meaning |
|---|---|
| `tmb` | The pull request delivers the task: tmb linked it to the task, or to the feature branch the task was merged into |
| `commit` | The record's evidence: the pull request holds a commit of the task |

Owned by the code (`src/engine/record/values.ts`). The engine checks it ([the rule](../architecture/TRAJECTORY.md#a-pull-request-is-linked-to-its-work-by-evidence)).

### `pull_requests.mergeable` — whether a pull request can merge

| Value | Source | Meaning |
|---|---|---|
| `mergeable` | GitHub | It merges with no conflict |
| `conflicting` | GitHub | It conflicts with its base branch |
| `unknown` | GitHub | GitHub has not worked it out yet, or it is closed or merged |

GitHub's words in lowercase, as the syncer's last ask read them (`src/syncer/github.ts`). A word off this list is kept as it comes. No `CHECK`.

### `pull_requests.merge_state` — how a pull request stands for its merge

| Value | Source | Meaning |
|---|---|---|
| `clean` | GitHub | Nothing holds the merge back |
| `unstable` | GitHub | It can merge, though a check that is not required has not passed |
| `has_hooks` | GitHub | It can merge, and the server runs a pre-receive hook |
| `behind` | GitHub | Its branch must take in the base branch first |
| `blocked` | GitHub | A rule of the repository holds the merge back |
| `dirty` | GitHub | It conflicts with its base branch |
| `draft` | GitHub | It is a draft; an older server's word |
| `unknown` | GitHub | GitHub has not worked it out yet, or it is closed or merged |

GitHub's words in lowercase, as the syncer's last ask read them (`src/syncer/github.ts`). A word off this list is kept as it comes. No `CHECK`.

### `pull_request_reviews.state` — a review's verdict on the remote

| Value | Source | Meaning |
|---|---|---|
| `approved` | GitHub | It approves the change |
| `changes_requested` | GitHub | It asks for changes |
| `commented` | GitHub | It comments with no verdict |
| `dismissed` | GitHub | Its verdict was dismissed and no longer counts |
| `pending` | GitHub | Begun and not submitted; only its author's account sees it |

GitHub's words in lowercase (`src/syncer/github.ts`), and not `reviews.verdict`, which is tmb's own reviewer's. A word off this list is kept as it comes. No `CHECK`.

### `accounts.role` — an account's role in a repo

| Value | Source | Meaning |
|---|---|---|
| `OWNER` | GitHub | Owns the repo |
| `MEMBER` | GitHub | A member of the organization that owns it |
| `COLLABORATOR` | GitHub | Invited to work on it |
| `CONTRIBUTOR` | GitHub | Has had a commit merged into it |
| `FIRST_TIME_CONTRIBUTOR` | GitHub | Has had no commit merged into it before |
| `FIRST_TIMER` | GitHub | Has had no commit merged on GitHub before |
| `NONE` | GitHub | Has no tie to the repo |

GitHub's words for an item's `author_association`, in its own capitals. Owned by the code (`src/engine/record/values.ts`). A word the remote gives off this list, such as `MANNEQUIN`, is kept as it wrote it. NULL while no read gave one. No `CHECK`.

### `failed_checks.ran_on` — where a failed check ran

| Value | Source | Meaning |
|---|---|---|
| `pull_request` | tmb | On a commit of a pull request |
| `merge_queue` | tmb | On the combined commit a merge queue tests before it merges |
| `base_branch` | tmb | On a base branch, after a merge |

Owned by the code (`FAILED_CHECK_PLACES` in `src/engine/record/values.ts`). A `CHECK` takes these three only, each with the columns [it needs](../architecture/TRAJECTORY.md#failed_checks).

### `failed_checks.conclusion` — how a failed check ended

| Value | Source | Meaning |
|---|---|---|
| `failure` | GitHub | The check run or the commit status failed |
| `timed_out` | GitHub | The check run ran out of time |
| `startup_failure` | GitHub | The check run never started |
| `action_required` | GitHub | The check run ended asking for someone to act |
| `error` | GitHub | The commit status is an error |

These are GitHub's words in lowercase. The syncer records an attempt that ended with one of them (`src/syncer/github.ts`); a skipped or neutral run is a [passed check](#passed_checksconclusion--how-a-passed-check-ended), and a canceled one is not kept. No `CHECK`.

### `passed_checks.conclusion` — how a passed check ended

| Value | Source | Meaning |
|---|---|---|
| `success` | GitHub | The check run or the commit status passed |
| `neutral` | GitHub | The check run ended with no verdict, and blocks nothing |
| `skipped` | GitHub | The check run was skipped, and blocks nothing |

These are GitHub's words in lowercase. The syncer records a run that ended with one of them (`src/syncer/github.ts`). No `CHECK`.

### A failed check's ending

How a failure ended, worked out on each read from its row's passes and its pull request's state; there is no column. TRAJECTORY.md holds the rule for [a pull request's](../architecture/TRAJECTORY.md#how-a-failed-check-ended) and for [a base branch's and a merge queue's](../architecture/TRAJECTORY.md#a-check-can-fail-after-the-merge), which the table below leaves out where it differs.

| Value | Meaning |
|---|---|
| `fixed` | The same check passed on a later commit of the pull request |
| `rerun` | The same check passed on the same commit |
| `merged_red` | The pull request merged with no later pass |
| `closed` | The pull request was closed unmerged with no later pass |
| `open` | The pull request is open and no later pass is known |

Owned by the code (`FAILED_CHECK_ENDINGS` in `src/engine/record/values.ts`); no `CHECK`. It is null while the pull request has ended and its last read is still to come.

### `tasks.state` — task lifecycle

| Value | Source | Meaning |
|---|---|---|
| `in_progress` | tmb | Started: its worktree is cut and a worker may run on it |
| `in_review` | tmb | Old records only: a task on its own branch waiting for its review or its pull request |
| `approved` | tmb | Old records only: such a task in a repo with no remote whose review passed or was waived; the user merges it locally |
| `done` | tmb | Its work is fast-forward merged into its feature branch, or merged |
| `abandoned` | tmb | Ended by the planner or the user without its work; `abandon_reason` says why |
| `failed` | tmb | Its worker stopped on a broken environment or a contradictory spec; the planner reopens it or abandons it |

Owned by the code (`TASK_STATES` in `src/engine/record/values.ts`, named in `src/engine/tools/handlers/common.ts`); no `CHECK`. Before schema version 31 they were `open`, `closed`, `ready` and `dropped`, and `abandon_reason` was `drop_reason`; an older event reads with the new names. [`3_TASKS.md`](../flows/3_TASKS.md) holds the lifecycle. `task_list` also takes `all` as a filter; it is not a state.

### Task move causes

Each move of a task's state names one cause and the id of the record it rests on. They are kept in the task event's data as `cause` and `cause_ref`, with `note` for a move by hand; there is no column. The engine refuses a move without them.

| Value | Move | Rests on |
|---|---|---|
| `started` | to `in_progress`, a new task with no cause given: new work | the issue |
| `folded` | `in_progress` to `done` | the check run |
| `checks_passed` | `in_progress` to `in_review`, on its own branch | the check run |
| `review_failed` | `in_review` to `in_progress` | the review |
| `rebase_conflict` | `in_review` to `in_progress` | the task's base commit |
| `rebase_checks_failed` | `in_review` to `in_progress` | the check run |
| `failed_check` | to `in_progress`, by a new task or a reopen that fixes a check which failed on a pull request, a base branch or a merge queue | the `failed_checks` row |
| `review_comment` | to `in_progress`, by a new task or a reopen that acts on a comment on a pull request | the comment |
| `human_feedback` | to `in_progress`, by a new task or a reopen the user's words asked for | the pull request, or the comment, note or decision on the task's issue that holds the words |
| `pull_request_fix` | `in_review` to `in_progress`, only on events written before the three above took its place: a reopen of a task on its own branch whose pull request was open | the pull request, with the note saying why |
| `passed_no_remote` | `in_review` to `approved` | the review or the waiver |
| `merged` | to `done`: its pull request merged, or the base branch holds a covered commit | the pull request, or the commit |
| `merged_unreviewed` | to `done`, a merge no pass or waiver covered: a bypass | the pull request, or the commit |
| `merged_locally` | `approved` to `done` | the commit |
| `base_holds_change` | `in_review` to `done` | the commit |
| `environment_broken`, `spec_contradictory` | `in_progress` to `failed` | the worker's run |
| `reopened` | `in_review`, `failed` or `in_progress` to `in_progress`, by a reopen with no cause given | the task itself, with the note saying why |
| `abandoned` | to `abandoned`, by `task_abandon` | none; `abandon_reason` is its note |

`checks_passed`, `review_failed`, `rebase_conflict`, `rebase_checks_failed`, `passed_no_remote` and `base_holds_change` are on old records only.

Owned by the code (`TASK_MOVE_CAUSES` in `src/engine/record/values.ts`; `REWORK_CAUSES` there are the three `task_start` takes). An event written before the cause took the name `abandoned` carries `dropped`; it stays as written and reads as `abandoned`, with no schema step since no column holds the cause. [`3_TASKS.md`](../flows/3_TASKS.md#task-lifecycle) holds the moves.

### `tasks.kind` — who writes the task

| Value | Meaning |
|---|---|
| `code` | The change touches code; a worker writes it |
| `docs` | The change touches only docs or prompts and no behaviour; the planner writes it itself |

Owned by the code (`TASK_KINDS` in `src/engine/tools/handlers/task-inputs.ts`). NULL on a task started before kinds.

### `tasks.spec` `review.value` — how the change is reviewed

The planner's pick at `task_start`, inside the task's stored spec. In order of strictness: a pull request gets the strictest pick of its tasks, or the review the planner opened when that is stricter.

| Value | Meaning |
|---|---|
| `standard` | The diff and its direct callers; a task that names no review counts as this |
| `deep` | The whole branch, callers at any depth, with a system review |

Owned by the code (`REVIEW_STRATEGIES` in `src/engine/record/values.ts`). Absent on a task that names none.

### `tasks.review_mode` — the mode a task follows

| Value | Meaning |
|---|---|
| `agile` | Old records only: reviewed with its feature branch as a whole <!-- doc-review-ignore: retired_name --> |
| `truest` | Old records only: reviewed on its own before its pull request <!-- doc-review-ignore: retired_name --> |

Owned by the code (`REVIEW_MODES` in `src/engine/record/tasks.ts`). NULL on every new task.

### `tasks.push_result` — the backup push at close

| Value | Meaning |
|---|---|
| `pushed` | The push to origin went through |
| `failed` | The push failed; `push_detail` says why |
| `skipped` | Nothing was pushed, such as in a repo with no remote |

Owned by the code (`src/engine/tools/handlers/fold.ts`).

### `features.state` — feature branch lifecycle

| Value | Source | Meaning |
|---|---|---|
| `open` | tmb | Takes tasks |
| `approved` | tmb | In a repo with no remote, its review passed or was waived; the user merges it locally, and a new task reopens it |
| `pr_open` | tmb | Its pull request is open; it still takes fix tasks |
| `merged` | GitHub | Its pull request merged, or the local base branch holds its tip; final |
| `closed` | GitHub | Its pull request closed without a merge; a task, `feature_start` or a new pull request reopens it |
| `abandoned` | tmb | Ended without its work; `abandon_reason` says why |

Owned by the code (`FEATURE_STATES` in `src/engine/record/values.ts`, named in `src/engine/tools/handlers/common.ts`); no `CHECK`. Before schema version 31 `approved` was `ready` and `abandoned` was `dropped`; an older event reads with the new names.

### `features.opened_review` — the review the planner last opened

| Value | Meaning |
|---|---|
| `standard` | A standard review; a task picked `deep` still gets the deep one |
| `deep` | A deep review, whatever the tasks pick |

Owned by the code (`REVIEW_STRATEGIES` in `src/engine/record/values.ts`). The engine checks it. NULL before the planner opened a standard or a deep review; a panel is stored in `features.panel`.

### `reviews.verdict` — reviewer verdict

| Value | Source | Meaning |
|---|---|---|
| `pass` | tmb | The commit may go on to its pull request |
| `fail` | tmb | Blocking findings |
| `panel` | tmb | One panel reviewer's report, or its answer to the other hosts' findings: never a verdict on the branch |

Owned by the code (`VERDICTS` in `src/engine/tools/handlers/review-inputs.ts`, the two the `feature_review` tool takes, and `PANEL_REPORT` in `src/engine/record/values.ts`). There is no `escalate`. Each entry of `reviews.findings` is `{text, blocking}`; one made from a checklist item a fail left undone also holds `undone`, true, and, when that item was a finding a panel reported, `reported`: `by`, the host and model that found it, and its `text`. In a panel's answer, each entry made from a checklist item holds `reported` and `answers`: `review`, the report that holds the finding, and `note`, what the answer says of it.

### `runs.outcome` — how a run ended

| Value | Meaning |
|---|---|
| `finished` | The run did what it was started for: a worker's task left `in_progress`, or a reviewer recorded a verdict, a panel report or an answer |
| `stopped` | The run ended any other way, including a reviewer host's session that ended before a verdict |

Owned by the code (`src/engine/team/host-runs.ts`). NULL while the run is open.

### `runs.stop_cause` — why a stopped run stopped

| Value | Meaning |
|---|---|
| `failed` | The agent failed |
| `max_turns` | The agent hit its turn limit (the Agent SDK's word) |
| `canceled` | It was stopped from outside: its task was abandoned; `stop_detail` holds the reason |
| `escalated` | The agent handed the work up |
| `stuck` | The agent made no progress: it ended with its work still open and handed nothing up; `stop_detail` holds its last words |
| `not_started` | The host failed to make the agent after the gate allowed its start; `stop_detail` holds the host's words |
| `max_budget` | The run reached the most it may spend; `stop_detail` names the limit |
| `input_required` | The agent asked the planner [a question](../architecture/TRAJECTORY.md#questions) and ended its turn to wait for the answer; `stop_detail` holds the question |

Owned by the code (`src/engine/record/values.ts`). The engine checks it, and refuses one on any run that did not end `stopped`. NULL when tmb does not know the cause (trustmybot/tmb#256). Before schema version 34 `max_turns` was stored `out_of_turns` and `canceled` was `killed`; the upgrade rewrites the rows, and an older event's old value reads as the new one.

### `questions.answered_by` — who gave an answer

| Value | Meaning |
|---|---|
| `planner` | The planner, from the spec and the record or as its own assumption |
| `user` | The user, whom the planner asked |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. NULL while the question is not answered.

### `runs.usage_source` — where a run's tokens came from

| Value | Meaning |
|---|---|
| `transcript` | Read from the host's transcript of the run |
| `host_report` | Reported by the host some other way |
| `not_measured` | The stop carried no usage |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. A Codex run whose subagent was interrupted has no stop and gets `transcript` [once its rollout is read](../architecture/ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from). NULL on any other run that ended with no stop, or from before version 25 (trustmybot/tmb#256).

### `runs.billing` and `sessions.billing` — how the host was billed

| Value | Meaning |
|---|---|
| `subscription` | The host is signed in with a plan |
| `api` | The host is billed by use, through an API key |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. NULL is unknown: [the host's own session file did not say](../architecture/ADAPTERS.md#how-a-run-was-billed), and [nothing was known at the start](../architecture/TRAJECTORY.md#how-a-run-was-billed-and-by-whom-its-model-was-served). So is a row from before version 65 whose host said nothing since (trustmybot/tmb#838).

### `conversations.name_source` — where a conversation's name came from

| Value | Meaning |
|---|---|
| `host` | The name the host showed for the conversation; a later rename there leaves it |
| `tmb` | A name tmb gave, as the host gave none |
| `user` | The user gave it |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. NULL on a conversation with no name. Until version 79 it was a column of `sessions`.

### `messages.kind` — what a message between sessions is

| Value | Meaning |
|---|---|
| `notice` | In an older build: told every session something, until its sender lifted it |
| `request` | A claim of an outside change; in an older build also a session's ask for work |
| `answer` | In an older build: replied to one session in a thread |

Owned by the code (`src/engine/record/values.ts`). The engine checks it.

### `messages.state` — how a notice or a request stands

| Value | Kind | Meaning |
|---|---|---|
| `active` | `notice` | In force: a session opened later is told of it too |
| `lifted` | `notice` | No longer in force |
| `submitted` | `request` | No session has claimed it yet |
| `working` | `request` | Claimed by the session in `held_by` |
| `completed` | `request` | The work is done |
| `canceled` | `request` | Ended before the work was done |
| `failed` | `request` | The session that claimed it could not do it |
| `rejected` | `request` | The session it was for declined |

Owned by the code (`src/engine/record/values.ts`). The engine checks the value, and a `CHECK` that it fits the kind. An answer has none, so it is NULL. tmb writes only requests now, each a [claim](../architecture/COMMUNICATION.md#5-one-session-claims-a-change), as `working`, `completed` or `failed`; the other values are on rows of older builds. After `canceled`, `failed` or `rejected` the outside change a request was about can be claimed again.

### `deliveries.rule` — why news was delivered to a session

A session that several rules fit has the first of them in the order of the table in COMMUNICATION.md.

| Value | Meaning |
|---|---|
| `only_open` | It was the only planner session open |
| `named` | The text named it as `bro:Name` |
| `doing` | It does that work now |
| `worked` | It worked on that issue before |
| `label` | The issue carries a label the user gave to it |
| `all` | No other rule picked a session, so each open one is told |
| `handed_over` | Another session handed it over, in an older build |
| `waits_for_other` | The sessions picked for the change are closed or were not told of it, and this open one is told so |
| `counted` | One of many old items, told as one line that counts them |

Owned by the code (`src/engine/record/values.ts`), which checks it when a row is written. NULL on the delivery of a claim. The rules are in [COMMUNICATION.md](../architecture/COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it).

### `message_routes.transport` — what a request's wake goes through

| Value | Meaning |
|---|---|
| `botob` | BoToB, the separate local messenger |

Owned by the code (`src/engine/record/values.ts`). Only older builds wrote a row.

### `message_routes.outcome` — how the send of a request's wake stands

| Value | Meaning |
|---|---|
| `sending` | Chosen, and no end kept yet. One that a crash left is read as `unknown` |
| `accepted` | The other program took the message |
| `not_sent` | It certainly took nothing, so tmb's own wake follows |
| `unknown` | It may have taken the message, so nobody is woken again |

Owned by the code (`src/engine/record/values.ts`), which checks it when a send's end is kept.

### `botob_wake_routes.enqueue` — submission evidence

| Value | Meaning |
|---|---|
| `queued` | BoToB recorded the wake for this binding |
| `duplicate` | BoToB had already recorded this wake for the binding |
| `target_changed` | The binding is different or no longer eligible |
| `not_enrolled` | The recipient has no eligible enrollment |
| `unauthorized` | BoToB rejected the service credential |
| `unknown` | Submission may have reached BoToB |
| `not_sent` | No submission reached BoToB |

Owned by the code (`src/engine/record/values.ts`). NULL means no submission response has been recorded. If a claim exists, the result is uncertain until evidence arrives. `botob_comment_routes.enqueue` holds the same values.

### `botob_wake_routes.delivery` — delivery evidence

| Value | Meaning |
|---|---|
| `queued` | The wake is queued |
| `waiting_for_idle` | The host session is still working |
| `waiting_for_permission` | The host needs permission |
| `waiting_for_host` | The host endpoint is unavailable |
| `dispatching` | BoToB started its single delivery attempt |
| `host_accepted` | The host reported acceptance |
| `host_written` | The host interface reported the signal was written |
| `unsupported_host` | No compatible host route exists |
| `expired` | The wake expired before delivery |
| `revoked` | The grant was revoked |
| `target_changed` | The binding changed or became ineligible |
| `host_refused` | The host refused the attempt |
| `ambiguous` | BoToB could not establish how the attempt ended |

Owned by the code (`src/engine/record/values.ts`). NULL means no delivery evidence. Host acceptance and writing describe the transport outcome. Reading and claiming are recorded separately in TMB. `botob_comment_routes.delivery` holds the same values.

### An amount's source — whose figure an amount of money is

| Value | Meaning |
|---|---|
| `computed` | tmb's: tokens at list prices, for use billed by the token (`billing` is `api`) |
| `estimate` | tmb's: tokens at list prices, for use on a subscription, or not known to be billed by the token |
| `vendor_reported` | The host's own, as it reported it |

Owned by the code (`src/engine/record/values.ts`). It is worked out when an amount is read and never stored; what each means for the bill is in [TRAJECTORY.md](../architecture/TRAJECTORY.md#an-amount-is-at-list-prices-not-the-bill) (trustmybot/tmb#949).

### `runs.effort_source` — where a run's effort came from

| Value | Meaning |
|---|---|
| `asked` | What its start asked for: the start call's effort, else its role's on that host |
| `transcript` | Read from the host's transcript of the run at its stop |
| `backfilled` | Filled in by the upgrade to version 46 on an ended run that had none: its role's at its start, else `medium` |

Owned by the code (`src/engine/record/values.ts`). The engine checks it. NULL exactly when the run's `effort` is.

### `check_runs.result` — result of a task's checks

| Value | Meaning |
|---|---|
| `passed` | Every command passed |
| `failed` | A command failed |
| `not_run` | A command could not start, or was not reached after an earlier one did not pass |

Owned by the code (`src/engine/gates/checks.ts`). Each entry of `check_runs.commands` carries the same three values as its `status`.

### `gate_decisions.decision` — the gate's answer

| Value | Meaning |
|---|---|
| `pending` | Only from before schema version 82: the gate had not answered the event; `reason` is empty (trustmybot/tmb#445) |
| `allow` | The event went through without the gate judging it, or with the claim of its start line turned down; `reason` says why. From before schema version 82, any event that went through |
| `deny` | The event is refused; `reason` says why |

Since schema version 82 [a gate decision](../architecture/TRAJECTORY.md#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason) is a refusal, a call allowed without judging it, or an allow that turned down the claim of a start line. A call not answered yet is a row of [`pending_gate_calls`](../architecture/TRAJECTORY.md#pending_gate_calls), and the newest allowed call of each kind one of [`allowed_gate_calls`](../architecture/TRAJECTORY.md#allowed_gate_calls). A call not answered ten minutes after it was asked, or an older decision still `pending`, is a finding of `tmb doctor`: its hook hung or crashed. Before schema version 33 a pending decision was stored as `asked`; an older event keeps it as written and reads as `pending`.

The engine checks it.

### `gate_decisions.event` — host events

`event` holds JSON whose `type` is one of the events below, as `pending_gate_calls.event` does; `allowed_gate_calls.type` holds the type alone. Every host adapter raises the same host-neutral ones (`src/engine/hooks/decide.ts`); The push gate also records its refusals and the pushes it did not judge here, with the type before-push, raised by git and carrying no role; it is not in the host events' list in code.

| Value | Raised when |
|---|---|
| `session-start` | A host session starts |
| `before-agent-start` | A subagent is about to start |
| `agent-start-failed` | A subagent's start failed |
| `after-agent-stop` | A subagent stopped |
| `worker-in-folder` | A worker names a task from the folder it works in, with `task_brief` or `task_close`; for a subagent that no run names, the call [binds it to the run its start prompt tells](../architecture/TRAJECTORY.md#which-subagent-a-run-is-of), and for one whose own work is over the call can open [a further run](../architecture/TRAJECTORY.md#a-run-on-another-task) |
| `agent-tool-call` | A subagent calls a tmb tool that needs its run open, and that call reopens the run its earlier stop ended (trustmybot/tmb#736); a call that reopens nothing is no call of the gate |
| `main-agent-prompt` | A main session's first prompt, which makes the session a task's worker, a feature branch's reviewer or a created role's agent when it opens with a start line (trustmybot/tmb#802); only that line, and a created role's `task_id=` line, are recorded |

The event's `role` is a role above, `main-agent` for the host's main agent, or `unnamed-agent` when the host does not say which agent is starting. `hostAgentId` is the host's own id for the subagent, when the host gives one.

### `review_marks.kind` and `review_marks.state` — review marks

| Column | Value | Meaning |
|---|---|---|
| `kind` | `pass` | The review passed |
| `kind` | `fail` | The review failed |
| `kind` | `waiver` | The user waived the review |
| `state` | `success` | What GitHub is told for a pass or a waiver, under the status check `tmb/review` |
| `state` | `failure` | What GitHub is told for a fail |

The engine checks both.

### `role_changes.change` — a grant or a revoke

| Value | Meaning |
|---|---|
| `grant` | The role holds the permission |
| `revoke` | The role does not hold the permission |

The engine checks it. The permissions themselves are the permission table's ([PERMISSIONS.md](../architecture/PERMISSIONS.md)), named in `role_changes.permission`, which was `action` before schema version 33.

### `roles.state` — a created role's life

| Value | Meaning |
|---|---|
| `active` | The role exists, and its agent file is written |
| `deleted` | The role was deleted. Its row stays so the records its agent wrote still name it |

The engine checks it.

### `docs.state` — a design document's life

| Value | Meaning |
|---|---|
| `current` | The document describes the repo as it is; a task may name it as its design |
| `retired` | The document no longer applies. Its row stays, so a task that named it still does, but a new task cannot name it |

Owned by the code (`src/engine/record/values.ts`). The engine checks it (trustmybot/tmb#302).

### `extensions.kind` — what a project adds to its team

| Value | Meaning |
|---|---|
| `agent` | A created agent; its runs name its row |
| `skill` | A project skill |
| `tool_server` | A tool server, such as an MCP server |
| `host_plugin` | A plugin of a host |

Owned by the code (`src/engine/record/values.ts`). The engine checks it (trustmybot/tmb#468).

### `extensions.state` — an extension's life

| Value | Meaning |
|---|---|
| `installed` | It landed and its wiring worked |
| `broken` | It landed but its wiring failed; the next session start reports it |
| `removed` | It was uninstalled. Its row stays, because its runs still point at it |

Owned by the code (`src/engine/record/values.ts`). The engine checks it (trustmybot/tmb#468).

---

## Code graph vocabularies

### `edges.resolution`

| Value | Meaning |
|---|---|
| `exact` | The target symbol was proved |
| `name` | The target was matched by name only |
| `unresolved` | The target could not be resolved |

Schema enforces via `CHECK`. For a call, `edges.call_state` (`resolved`, `external`, `unresolved`) says where it goes. An external call has `resolution = 'unresolved'` and `call_state = 'external'`, and answers show it as external, not as unresolved. `edges.strategy` and `layers.strategy` (`name-based`, `type-based`) say which resolution made an edge or a layer. `edges.reason` (`indirect`, `untyped-receiver`, `no-declaration`, `tool-error`, `ambiguous`, `outside-type-only`, `outside-produced`) says why an unresolved call has no target, null when none is stated; owned by the `@trustmybot/code-graph` package (its `UNRESOLVED_REASONS`), each value explained in [CODE_GRAPH.md, "The three states of a call site"](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#the-three-states-of-a-call-site).

### `concepts.kind` and `concepts.status`

| Column | Value | Meaning |
|---|---|---|
| `kind` | `flow` | A flow through the code |
| `kind` | `rule` | A rule the code keeps |
| `status` | `verified` | Its anchors, and its design page when it names one, were found at the last check |
| `status` | `broken` | An anchor or its design page is gone; `status_reason` says which |

Schema enforces via `CHECK`.

### `areas.status`

| Value | Meaning |
|---|---|
| `ok` | The area matches files |
| `broken` | The area matches no file |
| `review` | Its size moved by more than a quarter since it was written; the planner looks at it |

Schema enforces via `CHECK`.

### `edges.kind`

| Value | Meaning |
|---|---|
| `calls` | A call |
| `instantiates` | A construction of an object of a class, or a class's own `extends` |
| `references` | A name or a member read as a value, not called. A member read on no proof is kept unresolved, with no target, when a function, method or class of the repo has its name and the member is not known to hold data; otherwise it makes no edge |
| `imports` | An import |
| `sources` | A shell script reads in another script |
| `runs` | Code runs a script in a process of its own |
| `reads_file` | Code reads a file as text |
| `reads_data` | Code reads a data source, such as a table |
| `writes_data` | Code writes a data source |
| `triggers_on` | A SQL trigger fires on a table |
| `reads_config` | Code reads a settings key |
| `reads_field` | Code reads a field |
| `writes_field` | Code writes a field |
| `uses_type` | Code names a type, or the value of a `typeof`, in a type (TypeScript and TSX); it runs nothing |
| `implements` | A method written in a Rust `impl Trait for Type`, to the trait; it uses nothing |
| `re_exports` | A file gives out what another module defines, to that symbol or, for a star export, that module's file; it uses nothing |
| `bundles` | Declared by the package; it documents no meaning, and none of its languages makes it |
| `covers` | Declared by the package; it documents no meaning, and none of its languages makes it |

Owned by the `@trustmybot/code-graph` package (its `EdgeType`); how each is proven is in [CODE_GRAPH.md, "Edges on proof"](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#edges-on-proof).

### Owned by the code

| Column | Values |
|---|---|
| `layers.layer` | `base`, `task:<id>`, `feature:<id>` |
| `files.lane` | `test`, `product` |
| `dirs.summary_source` | `readme`, `none` |
| `files.summary_source` | `header` (a parsed file), `heading` (a file not parsed), `none` |
| `files.language_type` | `programming`, `data`, `markup`, `prose`: Linguist's types, null for a file with no language |
| `symbols.kind` | `file`, `type`, `function`, `method`, `field`, `global_variable`, `data_source`, `setting`, `selector`: the node labels ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#node-labels)) |
| `misses.lookup` | `code_graph_map`, `code_graph_find`, `code_graph_symbol`, `code_graph_scope`, `code_graph_stats`, `code_graph_unresolved`, `code_graph_duplicates`, `code_graph_dead`, `code_graph_impact`, `code_graph_tests_for`, `code_graph_path`, `code_graph_edges`, `code_graph_diff`, `code_search`: every read lookup tmb serves |

Symbol and edge kinds are the one contract every language of the code graph meets (`NODE_LABELS` and `EdgeType` in the @trustmybot/code-graph package's `src/languages/contract.ts`).

---

## Outside the databases

| Vocabulary | Values | Where |
|---|---|---|
| Channel | `dev`, `rc`, `stable` | `src/engine/platform/program.ts` |
| Operation refusal code | `invalid_input`, `not_found`, `refused` | `src/engine/tools/errors.ts` |
| Why the record did not open | `missing`, `unreadable`, `unwritable`, `newer` | `src/engine/record/open.ts` |
| `tmb doctor` check status | `ok`, `warn`, `fail` | `src/cli/commands/doctor/types.ts` |
| Feedback program setting | `on`, `off` | `src/engine/feedback/setting.ts` |
| Why `code_graph_diff` gives a changed file no symbols | `minified`, `too_large`, `unreadable`, `left_out`, `language_not_read`, `symbols_cut`, `no_named_symbol`, `symbols_unchanged` | `src/engine/tools/handlers/code-graph-passthrough.ts` |
| Stall judgment | `slow`, `quiet`, `unknown` | `src/engine/session/stalled-runs.ts` |

## How to add a new ENUM value

1. Open a PR that adds the value to the schema or code that consumes it, and to this page.
2. Add a test that covers the new value's path.
3. A value in a `CHECK`, which only the code graph and `messages` have, needs a new schema step: SQLite cannot change a `CHECK` in place.

---

## Lint guard

[tests/lint/enums.test.ts](../../tests/lint/enums.test.ts) compares every value table on this page with its source in code, in both directions: a value the code has must be documented, and a documented value must be in the code. The record's lists come from `values.ts`, `actor.ts` and the record kinds of `projections.ts`; the code graph's from the `CHECK` lists of a fresh graph database. One table in the test maps each section to its source; a section with no single exported list, such as one whose values are a type or separate constants, is skipped there with its reason. A new section needs a row in that table, or the lint fails.

---

## Related

- [`LABELS.md`](LABELS.md) — same governance rule for GH issue labels
- [`CONFIG.md`](../architecture/CONFIG.md) — the settings keys
