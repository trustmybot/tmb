# GitHub's fields, and where tmb keeps them

Each field GitHub's API gives on an issue, a pull request and what surrounds them, with the place the record keeps it, or the reason it does not. For whoever asks "does tmb know this about my issue?" or adds a field to the sync.

```mermaid
flowchart LR
    F["A field on GitHub"] --> Q{"Does the sync take it?"}
    Q -->|"Yes"| K["A column, a link between issues, or the kept lists"]
    Q -->|"No"| N["The reason"]
```

## How to read the tables

**The last cell names a column when tmb keeps the field, and starts with "Not kept" when it does not.** What a column holds, and when it is NULL, is in [TRAJECTORY.md](TRAJECTORY.md#details-schema). Which items come in at all is the user's choice ([the setting](TRAJECTORY.md#how-much-of-the-remote-comes-in)).

A field is named as GitHub's REST API names it, in `snake_case`, or as its GraphQL API does, in `camelCase`. A few fields that go together share a row.

| Words in the last cell | Mean |
|---|---|
| The event's account | `events.actor_remote`, on the event that made or changed the row ([how it is matched](TRAJECTORY.md#events)) |
| The kept lists | The last read of the repo's lists, `sync_state.resume` on the `remote_lists` row ([how they are read](TRAJECTORY.md#the-read-of-a-remotes-lists)) |
| Derived | Other fields the record keeps already say it |
| An API address | It says where to ask GitHub next, and is built from the number |
| One request per item | No list and no batched ask gives it, so each item would cost a request of its own |

**An item held from before tmb kept a field is filled when it next changes on GitHub, or by a backfill, never on its own.** The fields only the batched ask gives, such as `isPinned`, `additions` and `reviews`, need one: `tmb sync backfill github-fields` reads them once, after the user's yes, for one request per 100 items ([the rule, scope and cost](TRAJECTORY.md#a-backfill-runs-only-on-the-users-yes)). The fields a list gives are filled by `tmb sync backfill list-fields` ([which rows and which fields](TRAJECTORY.md#a-backfill-runs-only-on-the-users-yes)).

- **Example.** `html_url` on a comment is kept, in `comments.url`.
- **Edge case.** A field is kept in part, such as `auto_merge`: the cell names the column, then says what is lost.

## Issues

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `node_id` | GitHub's lasting id | `issues.remote_id` |
| `html_url` | Its page address | `issues.remote_url` |
| `number` | Its number in the repo | In `issues.remote_url`, which ends with it |
| `title` | Title | `issues.title` |
| `body` | Text | `issues.body` |
| `state` | Open or closed | `issues.state` |
| `state_reason` | Why it closed | `issues.state_reason` |
| `status` (`name`, `category`) | Where the issue stands | `issues.status`, `issues.status_category` |
| `type.name` | Issue type | `issues.type` |
| `labels[].name` | Label names | `issues.labels` |
| `assignees[].login` | Accounts it is assigned to | `issues.assignees` |
| `milestone` | Its milestone | `issues.milestone_id` |
| `issue_field_values` (name, value) | Issue fields, such as Priority | `issues.fields`, each value as text, and the one named `Priority` in `issues.priority` too |
| `user.login` | Who opened it | `issues.remote_author` |
| `author_association` | The opener's role: OWNER, MEMBER, NONE and so on | `issues.author_association` |
| `created_at` | When it was opened | `issues.remote_created_at` |
| `updated_at` | Last change | `issues.remote_updated_at` |
| `closed_at` | When it closed | `issues.remote_closed_at` |
| `closed_by` | Who closed it | The event's account |
| `locked` | Its conversation is locked | `issues.locked` |
| `active_lock_reason` | Why it is locked: off-topic, too heated, resolved, spam | `issues.lock_reason` |
| `isPinned` | Pinned to the top of the repo's issue list | `issues.pinned` |
| `pinned_comment`, `pinnedIssueComment` | The one comment pinned on the issue | `issues.pinned_comment` says there is one; `comments.pinned` marks which |
| `parent` | Parent issue | `issue_links.kind` `parent` |
| `blockedBy` | Issues that block it | `issue_links.kind` `blocked_by`. With more than 50 the list is not read, and the links held stay |
| `duplicateOf` | The issue it duplicates | `issue_links.kind` `duplicate_of` |
| `relatesTo` | "Relates to" links | Not kept, by design: it changes no order of work |
| `linkedBranches` | Branches linked in the Development box | `issues.linked_branches`, the first 100 |
| `reactions` | Count of each reaction | `issues.reactions` |
| `sub_issues_summary` | How many sub-issues it has, and how many are done | `issues.sub_issues` |
| `issue_dependencies_summary` | Counts of blocked-by and blocking | Not kept. Derived from the links |
| `blocking` | Issues it blocks | Not kept. Derived: it is `blockedBy` read from the other side |
| `subIssues` (with their order) | Its sub-issues | Not kept. Derived: it is `parent` read from the other side. Their order is lost |
| `closedByPullRequestsReferences` | Pull requests that close it | Not kept. Derived: `pull_requests.closes` holds it from the other side |
| `comments` (count) | How many comments it has | Not kept. Derived from the comments |
| `type` details (`description`, `color`) | The type's text and color | The kept lists |
| Field value details (`data_type`, option `color`) | A field's kind and its option's color | Not kept: it is for display only |
| `assignee` | The first assignee, an old field | Not kept. Derived from `assignees` |
| `id` | Numeric id | Not kept: `node_id` is the id |
| `lastEditedAt`, `editor`, `userContentEdits` | Who last edited the text, and its past versions | `remote_edits.editors`, for [an edit of a text of the user's](TRAJECTORY.md#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it) alone; one the user made also names them on its event. Of any other text, each version the sync saw is an event with no editor |
| `participants` | Accounts that took part | Not kept. Derived from the authors |
| `trackedIssues`, `trackedInIssues` | Old task-list tracking | Not kept: sub-issues replaced it |
| `performed_via_github_app` | The app that made it | Not kept: no work depends on it |
| `createdViaEmail`, `publishedAt`, `bodyHTML`, `bodyText`, `hovercard`, `viewer…` | Display forms, and what the asking account may do | Not kept: they are other forms of kept fields, or facts about the reader |
| `url`, `repository_url`, `labels_url`, `comments_url`, `events_url`, `timeline_url` | Where to ask next | Not kept. An API address |

## Pull requests

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `node_id` | GitHub's lasting id | `pull_requests.remote_id` |
| `html_url` | Its page address | `pull_requests.url` |
| `number` | Its number | In `pull_requests.url`, which ends with it |
| `title`, `body` | Title and text | `pull_requests.title`, `pull_requests.body` |
| `state`, `merged_at` | Open, merged or closed | `pull_requests.state` |
| `draft` | Still a draft | `pull_requests.draft` |
| `user.login` | Who opened it | `pull_requests.author`, on tmb's own work too: [what makes one tmb's own](TRAJECTORY.md#pull_requests) is not an empty author |
| `author_association` | The opener's role | `pull_requests.author_association` |
| `base.ref`, `head.ref` | The branch it merges into, and its own | `pull_requests.base_branch`, `pull_requests.head_branch` |
| `head.sha` | Commit at its tip | `pull_requests.head_commit` |
| `head.repo` | Repository its branch is in | `pull_requests.head_remote` |
| `base.repo` | Repository it merges into | `pull_requests.remote` |
| `base.sha` | Base commit when opened or updated | Not kept: git has it |
| `labels`, `assignees` | Labels and assigned accounts | `pull_requests.labels`, `pull_requests.assignees` |
| `milestone` | Its milestone | `pull_requests.milestone_id` |
| `requested_reviewers`, `requested_teams` | Accounts and teams asked to review | `pull_requests.requested_reviewers`, `pull_requests.requested_teams` |
| `reviewRequests` | The same, from GraphQL | Not kept. Derived from the two above |
| `created_at`, `updated_at` | Opened, last change | `pull_requests.remote_created_at`, `pull_requests.remote_updated_at` |
| `closed_at`, `merged_at` (the times) | When it closed and when it merged | `pull_requests.remote_closed_at`, `pull_requests.remote_merged_at` |
| `merged_by` | Who merged it | The event's account |
| `merge_commit_sha` | The commit the merge made | `pull_requests.merge_commit`, once it is merged |
| `auto_merge` | It merges by itself once it may, by whom, with which method | `pull_requests.auto_merge` holds the method. Who turned it on is not kept |
| `locked`, `active_lock_reason` | Its conversation is locked, and why | `pull_requests.locked`, `pull_requests.lock_reason` |
| `closingIssuesReferences` | Issues it closes | `pull_requests.closes`; `pull_requests.closes_read` says it was read |
| `reviewDecision` | Approved, changes requested, review required | `pull_requests.review_decision` |
| `statusCheckRollup.state` | Result of the checks on its head | `pull_requests.checks` |
| Failed check runs and commit statuses | Each failed attempt of a check | A row each, tied by `failed_checks.pull_request_id`; one after the merge or in a merge queue, by [`failed_check_pull_requests`](TRAJECTORY.md#a-check-can-fail-after-the-merge) |
| `commits` (count) | How many commits | `pull_requests.commit_count` |
| `commits` (ids) | The id of each commit, oldest first | `pull_request_commits.commit_sha`, at its place in `pull_request_commits.position`: the first 100. `pull_requests.commits_cut` says there are more, which are never read. It costs no extra request, and about 1 rate-limit point for each 100 pull requests |
| `additions`, `deletions`, `changed_files` | Size of the change | `pull_requests.additions`, `pull_requests.deletions`, `pull_requests.changed_files` |
| `mergeable`, `mergeable_state`, `mergeStateStatus` | Whether it can merge, and how it stands: clean, behind, blocked | `pull_requests.mergeable`, `pull_requests.merge_state`, as last read |
| `rebaseable` | Whether it can be rebased | Not kept: `mergeable` says whether it merges without a conflict |
| `isInMergeQueue`, `mergeQueueEntry` (position, state) | Its place in the merge queue | `pull_requests.in_merge_queue`, `pull_requests.merge_queue_position`. The entry's state is not kept. Leaving the queue unmerged is [told to the planner](ENGINE.md#tmbs-own-events); why it left is not kept, as the pull request's timeline on GitHub says it |
| `RemovedFromMergeQueueEvent` (`reason`, `createdAt`, `beforeCommit`) | When and why it left the queue, and with which of the queue's commits | Not kept as a field: it leads to the [failed checks of that commit](TRAJECTORY.md#how-the-checks-after-a-merge-are-read) |
| `reactionGroups` | Count of each reaction | `pull_requests.reactions` |
| `maintainer_can_modify` | Maintainers may push to the fork's branch | Not kept: no work depends on it |
| `isCrossRepository` | It comes from a fork | Not kept. Derived: `pull_requests.head_remote` then differs from `pull_requests.remote` |
| `comments`, `review_comments` (counts) | How many comments | Not kept. Derived from the comments |
| `files`, `commits` (the lists) | Changed files and commits | Not kept: git has both, and GitHub asks for one request per item |
| `id`, `head.label`, `head.user`, `diff_url`, `patch_url`, `_links` and the other API addresses | Numeric id, and where to ask next | Not kept. `node_id` is the id, and the rest is derived or an API address |
| `agentMerge`, `stack`, `stackEntry`, `planningStatus`, `isArchived` | Newer fields in the schema | Not kept: no use for them is known |

## Checks

A check that failed is kept for every pull request that is read, for the base branch and for a merge queue's commit. One that passed is kept only for a pull request [linked to local work](TRAJECTORY.md#passed-checks-are-kept-for-the-pull-requests-of-local-work).

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `checkRuns.id`, `status.contexts.id` | GitHub's lasting id for the run or the status | `failed_checks.remote_id`, `passed_checks.remote_id` |
| `checkRuns.name`, `status.contexts.context` | The check's name | `failed_checks.name`, `passed_checks.name` |
| `checkRuns.conclusion`, `status.contexts.state` | How it ended | `failed_checks.conclusion`, `passed_checks.conclusion`. Canceled and stale runs are not kept |
| `checkRuns.startedAt` | When it started | `passed_checks.started_at` |
| `checkRuns.completedAt`, `status.contexts.createdAt` | When it ended, or was set | `failed_checks.ended_at`, `passed_checks.ended_at` |
| `checkRuns.detailsUrl`, `status.contexts.targetUrl` | Its page address | `failed_checks.url`, `passed_checks.url` |
| `commit.oid` | The commit it ran on | `failed_checks.head_commit`, `passed_checks.head_commit` |
| `ref.target.history` (`parents`, `status.contexts`, `checkSuites`, `associatedPullRequests`) | The base branch's newest commits, how the checks of each stand and the pull request it came with | Not kept in the record's rows: it says [which commits to read](TRAJECTORY.md#how-the-checks-after-a-merge-are-read) and which pull requests a failure is tied to, in `failed_check_pull_requests` |
| `checkSuites.workflowRun.workflow.name`, `checkSuites.app.name` | Its workflow, and the app that made it | `failed_checks.workflow`, `passed_checks.workflow`: the workflow, else the app |
| `checkSuites.status` | Whether all its runs ended | Not kept: it says whether to [read a commit again](TRAJECTORY.md#how-the-checks-after-a-merge-are-read) |
| `checkSuites.conclusion`, `checkSuites.updatedAt`, `checkSuites.totalCount` | How a suite ended, when it last changed, and how many a commit has | Not kept: a signature of them in `sync_state` says whether a commit of the base branch has news |
| `checkSuites.workflowRun.event` | What started its workflow run | Not kept: it says [whether a check is the base branch's or a pull request's](TRAJECTORY.md#how-the-checks-after-a-merge-are-read) |
| `checkSuites.workflowRun.runAttempt` | The newest attempt of its workflow run | `passed_checks.suite_attempt`, as it was when the check was read |

## Reviews and review threads

A review is a verdict with a text. A thread groups the comments on one place of the change, and has no row of its own: its marks are on each of its comments.

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `reviews` | Each review of a pull request | A row each, tied by `pull_request_reviews.pull_request_id`: the 50 newest. `pull_requests.reviews_cut` says there are more |
| `reviews.id` | GitHub's lasting id | `pull_request_reviews.remote_id` |
| `reviews.state` | The verdict | `pull_request_reviews.state` |
| `reviews.body` | Its text | `pull_request_reviews.body`, and the record's [word search](TRAJECTORY.md#search) |
| `reviews.author`, `reviews.authorAssociation` | Who wrote it, and that account's role | `pull_request_reviews.remote_author`, `pull_request_reviews.author_association` |
| `reviews.commit` | The commit it was made on | `pull_request_reviews.commit_sha` |
| `reviews.submittedAt` | When it was submitted | `pull_request_reviews.submitted_at` |
| `reviews.url` | Its page address | `pull_request_reviews.url` |
| `latestReviews`, `latestOpinionatedReviews` | Each reviewer's latest verdict | Not kept. Derived from the reviews |
| `reviewThreads` | Review comments grouped by place | The marks below, on the comments of the 30 newest threads, 20 comments each. `pull_requests.review_threads_cut` says there are more |
| `reviewThreads.isResolved`, `reviewThreads.resolvedBy` | The thread is resolved, and by whom | `comments.thread_resolved`, `comments.thread_resolved_by` |
| `reviewThreads.isOutdated` | The change moved on past it | `comments.thread_outdated` |
| `reviewThreads.path`, `reviewThreads.line` | Where the thread is | `comments.path`, `comments.line` |

## Comments

Comments on issues and pull requests, and review comments, which are on a line or a file of a change, are one table in the record.

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `node_id` | GitHub's lasting id | `comments.remote_id` |
| `html_url` | Its page address | `comments.url` |
| `body` | Text | `comments.body` |
| `user.login` | Who wrote it | `comments.remote_author` |
| `author_association` | The writer's role | `comments.author_association` |
| `created_at` | When it was written | `comments.remote_created_at` |
| `updated_at` | Last edit | `comments.remote_updated_at`, `comments.updated_at` |
| `issue_url`, `pull_request_url` | What it is on | `comments.issue_id` or `comments.pull_request_id` |
| Review comment or not | GitHub has a list for each | `comments.review_comment` |
| `path` | File a review comment is on | `comments.path` |
| `line`, `start_line`, `side`, `start_side` | Its line or lines, and which side of the diff | `comments.line`, `comments.start_line`, `comments.side`, `comments.start_side` |
| `subject_type` | On a line or on the whole file | `comments.subject_type` |
| `in_reply_to_id` | The review comment it answers | `comments.reply_to` |
| `pull_request_review_id` | The review it belongs to | `comments.remote_review_id` |
| `commit_id`, `original_commit_id` | The commit it is on now, and was first on | `comments.commit_sha`, `comments.original_commit_sha` |
| `diff_hunk` | The lines of the diff around it | `comments.diff_hunk` |
| `outdated` | The change moved on past it | `comments.thread_outdated`, from its thread |
| `minimized`, `isMinimized`, `minimizedReason` | Hidden, and why: spam, off-topic, outdated, resolved | `comments.minimized`, `comments.minimized_reason` |
| `pin`, `isPinned` | Pinned on its issue | `comments.pinned` |
| `reactions` | Count of each reaction | `comments.reactions` |
| `original_line`, `original_start_line`, `position`, `original_position` | Old line numbers | Not kept: `comments.diff_hunk` shows the lines first commented on |
| `is_copilot_code_review`, `copilot_code_review_severity`, `copilot_code_review_sources` | Marks a Copilot review comment | Not kept. Its author names the bot; the severity and sources are lost |
| `performed_via_github_app` | The app that wrote it | Not kept: no work depends on it |
| `lastEditedAt`, `editor`, `userContentEdits` | Who edited it, and past versions | `remote_edits.editors`, for [an edit of a text of the user's](TRAJECTORY.md#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it) alone; one the user made also names them on its event. Of any other text, each version the sync saw is an event with no editor |
| `id`, `url`, `_links` | Numeric id, and where to ask next | Not kept. `node_id` is the id, and the rest are API addresses |

## Milestones

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `node_id` | GitHub's lasting id | `milestones.remote_id` |
| `number` | Its number in the repo | `milestones.number` |
| `html_url` | Its page address | `milestones.url` |
| `title` | Title | `milestones.title` |
| `description` | Text | `milestones.description` |
| `state` | Open or closed | `milestones.state` |
| `due_on` | Due day | `milestones.due_on`, the day only |
| `open_issues`, `closed_issues` | Counts of its issues | `milestones.open_issues`, `milestones.closed_issues` |
| `created_at`, `updated_at` | Made, last change | `milestones.remote_created_at`, `milestones.remote_updated_at` |
| `closed_at` | When it was closed | `milestones.remote_closed_at` |
| `creator.login` | Who made it | The event's account |
| `progressPercentage` | Share of its issues closed | Not kept. Derived from the counts |
| `id`, `url`, `labels_url` | Numeric id, and where to ask next | Not kept. `node_id` is the id, and the rest are API addresses |

## Accounts

Each login an item names is also a row of the record's [`accounts`](TRAJECTORY.md#accounts) table. No request asks for a user.

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `login` of a `user`, `assignees`, `requested_reviewers`, `author`, `creator`, `mergedBy` or `closed_by` | The account's name | `accounts.login`, beside the item's own column |
| `author_association` | Its role in the repo | `accounts.role`, the newest read |
| `created_at`, `submitted_at`, `published_at`, `closed_at` of the item | When the item was written, or ended by the account | `accounts.first_seen_at`, `accounts.last_seen_at`: the oldest and the newest |
| `name`, `avatar_url`, `type`, and a user's organizations | Its profile | Not kept. One request per user |

## Releases and tags

Read only while [`sync.releases`](CONFIG.md#sync) is on. A tag with no release is a row with only its name and commit.

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `node_id` (release) | GitHub's lasting id | `releases.remote_id` |
| `tag_name`, `name` (tag) | The tag | `releases.tag_name` |
| `name` (release) | Title | `releases.name` |
| `commit.sha` (tag) | The commit the tag is on | `releases.commit_sha`. The list of releases does not give it, so it comes from the list of tags |
| `target_commitish` | The branch, or the commit, the tag was made from | `releases.target_branch` |
| `draft`, `prerelease` | Not published yet; not ready for production | `releases.draft`, `releases.prerelease` |
| `created_at`, `published_at` | The date of the commit it is made from; when it was published | `releases.remote_created_at`, `releases.published_at` |
| `updated_at` | Last change | `releases.remote_updated_at` |
| `html_url` | Its page address | `releases.url` |
| `author.login` | Who made it | `releases.remote_author` |
| `body`, `reactions`, `discussion_url`, `mentions_count` | Its notes, and what was said of it | Not kept: the trace from a pull request to its release needs none, and they are at its `url` |
| `assets`, `tarball_url`, `zipball_url`, `upload_url` | The files to download | Not kept, by design |
| `immutable` | Whether it can still change | Not kept: no work depends on it |
| `node_id` (tag) | The tag's id | Not kept: its name is the id |
| `id`, `url`, `assets_url` | Numeric id, and where to ask next | Not kept. `node_id` is the id, and the rest are API addresses |

## Labels, issue types and issue fields

An item holds its labels by name. The record's [`labels`](TRAJECTORY.md#labels) table keeps what the lists of issues and pull requests say of each label an item carries, and the kept lists hold all the repo's labels.

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `name` | Label name | `issues.labels`, `pull_requests.labels`, `labels.name`, and the kept lists |
| `description`, `color` | What the label is for, and its color | `labels.description`, `labels.color`, and the kept lists |
| `node_id`, `id` | The label's lasting id | `labels.remote_id` and the kept lists hold the lasting id. The numeric one is not kept |
| `default`, `isDefault` | One of GitHub's starting labels | Not kept: no work depends on it |
| `archived_at`, `archived_by` | The label was archived | Not kept: the lists are read with GraphQL, which has no such field |
| `createdAt`, `updatedAt` | When the label was made and changed | Not kept: the lists do not give them, so `labels.remote_updated_at` stays empty |
| Issue types: `name`, `description`, `color`, `isEnabled` | The repo's issue types | The kept lists, the enabled ones only |
| Issue fields: `name`, options | The repo's issue fields | The kept lists |
| Issue field data type, option colors and descriptions | A field's kind and its options' looks | Not kept: it is for display only |

## Around them

| GitHub field | What it is | Where tmb keeps it, or why not |
|---|---|---|
| `projectItems` | Which Projects an issue is in | `issues.fields`, under `projects` by the Project's title, the first 10 only ([how they are read](#github-projects)). A pull request's are not read |
| Project item field values (Status, Priority, Iteration, dates, numbers, text) | The item's fields in a Project | `issues.fields`, under `projects` and the Project's title, each value as text and an iteration as its title, from the first 20 values only. The item's title is `issues.title`, and a kind that holds many values, such as labels or reviewers, is not read |
| Project item `isArchived`, `type`, `createdAt`, `updatedAt` | How the item stands in the Project | Not kept: an archived item is read like any other |
| The Project itself (title, number, fields, views) | The board | Not kept, by design: a board is a view. Its title is the key its values are kept under |
| Cross-references | Issues and pull requests that mention this one | Not kept. One request per item |
| A mention of an account, `@login`, in a text | Calls that account to the post | `issues.mentioned`, `pull_requests.mentioned` and `comments.mentioned`, for the project's own account only, read from the text ([what counts](TRAJECTORY.md#a-mention-of-the-projects-account)). Who else is mentioned is not kept: the text says it. GitHub's `mentioned` list filter is not used |
| A mention of a team, `@owner/team`, in a text | Calls the team's members to the post | `issues.mentioned_teams`, `pull_requests.mentioned_teams` and `comments.mentioned_teams`, the slugs of the teams the project's own account is in only, read from the text ([what counts](TRAJECTORY.md#a-team-of-the-projects-account)) |
| `Organization.teams` | The teams of the repo's owner | Of the account's logins only, their slugs in the `teams` row of [`sync_state`](TRAJECTORY.md#sync_state), read under the scope `read:org` ([when](TRAJECTORY.md#a-team-of-the-projects-account)) |
| Reactions, who reacted | Each account and its reaction | Not kept. One request per item; the counts are kept |
| Timeline, the close | Who closed it | The event's account |
| Timeline: `reopened`, `labeled`, `unlabeled`, `assigned`, `unassigned`, `milestoned`, `demilestoned`, renamed title, review requested or its request removed, `merged`, converted to draft, ready for review, `locked`, `unlocked`, and on an issue `pinned`, `unpinned`, and `issue_field_added`, `issue_field_changed` and `issue_field_removed` of the field `Priority` | Who made each change | The event's account, from the item's 30 newest, those of the issue fields apart. The time is not kept; `tmb sync backfill change-accounts` names older changes |
| Timeline, other events, such as `issue_type_added`, a new base branch or force-pushed | Who changed what, and when | Not kept. One request per item. The record's own events say what changed, at the time the sync saw it, with no account |
| Discussions | The repo's discussions and their comments | Not kept: they are another kind of item, with a list of their own, and the sync has no such kind |
| Pinned issues of the repo | The repo's pinned issues | `issues.pinned` on each |

### GitHub Projects

**An issue keeps every Project it is in, as `fields.projects.<Project title>.<field name>`, beside its issue fields, and no Project's value sets `issues.priority` or `issues.status`.** The [batched ask](TRAJECTORY.md#the-remote-columns) reads them, so they cost no request of their own.

- **Example.** `{"Priority": "High", "projects": {"Roadmap": {"Status": "In progress", "Sprint": "Sprint 7"}, "Launch": {"Status": "Done"}}}`: one issue field and two Projects.
- **The scope.** A Project needs the token scope `read:project`. Without it GitHub refuses the whole query, so the sync asks again without Projects and reads the rest. The `project_scope` row of [`sync_state`](TRAJECTORY.md#sync_state) remembers it, and later polls do not ask for Projects. `tmb doctor` names the command that grants it, `gh auth refresh -s read:project`. Once the `x-oauth-scopes` header of a batched answer names the scope, that ask is sent once more with Projects.
- **What is cut.** Past 10 Projects of an issue, or 20 values of one Project, the rest is not read and nothing marks it.
- **When a value is replaced.** Each batched answer about the issue replaces the whole `projects` key, and an issue in no Project has none. A list's answer, or an ask that left Projects out, keeps what is held.
- **When a value can be late.** An issue is asked for only when its `updated_at` moved; a full pass asks for no unchanged issue either. Unverified: whether editing a Project's field moves the issue's `updated_at`. If it does not, the new value comes in only when the issue itself changes. An issue held from before gets its Projects when it next changes, or from a `github-fields` backfill that still owes it.
- **Edge case 1.** Two Projects of one issue share a title. Each key then ends with the Project's number, such as `Launch #2`.
- **Edge case 2.** An issue field is itself named `projects`. It keeps its place, and the Projects are not kept.
- **Edge case 3.** GitHub lists an issue's Projects but lets the token read none of them. That is no answer, and what is held stays.
