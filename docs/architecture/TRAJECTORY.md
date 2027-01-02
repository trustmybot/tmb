# The record

The record of the work: what was asked, what was decided, what each agent did and how it ended. Any session can resume from it without the conversation that came before, and it answers "why is this still running?" and "why did this stop?" from records, not guesses.

A task's own lifecycle is in [3_TASKS.md](../flows/3_TASKS.md#task-lifecycle). This page covers what a task runs inside: sessions, agent runs, gate decisions and check runs. The rules come first; the schema is under [Details: schema](#details-schema).

```mermaid
flowchart LR
    B["A run or a check run begins"] --> S["The engine writes its start"]
    S --> E["Later, a second event: the end and its outcome"]
    S --> F["No end: a finding"]
    F --> P["Listed for the planner, who decides"]
```

## What the record is for

**The record does three jobs, and every table serves one of them.**

| Job | What it means |
|---|---|
| Keep the record | What was asked, decided, done and judged on this machine, as events |
| Bridge local and remote | It ties the user's local work to the remote's issues, comments and pull requests, as the code graph ties the design to the code |
| Leave room | A new host, role, remote, kind of record or field on the remote is a new value or a new row, never a rewrite |

- **Example 1.** A teammate's comment on the remote and the worker's run that answered it are found from the same issue row.
- **Example 2.** The remote adds a field to its issues. The syncer keeps it in the event's data that day, and a column can be folded from those events later.
- **Edge case.** The project has no remote. The bridge has nothing to tie, and the record is whole without it.

## The record is local first

**The record works with no remote. A remote adds what teammates see, and replaces nothing in the record.**

```mermaid
flowchart LR
    subgraph L["The user's machine"]
        R["The record: issues, tasks, runs, checks, verdicts"]
    end
    subgraph G["The remote, when there is one"]
        I["Issues, comments, milestones, pull requests"]
    end
    I -->|"the syncer reads"| R
    R -->|"what tmb sends (table below)"| I
```

A person working with agents needs a memory that a remote has no place for: which task an agent took, what it cost, which commit a verdict judged, why the gate said no. The record keeps that on the user's machine, whether or not the project has a remote.

- **Example 1, local.** A project has no remote. Its issues, decisions, tasks, runs and verdicts are all in the record. It needs no account and no network, and a new session resumes from it.
- **Example 2, local with a remote.** The remote's issues, comments, milestones and pull requests are mirrored into the record, the issues as far as the user chose ([how much comes in](#how-much-of-the-remote-comes-in)). The tasks, runs and verdicts under them stay local.
- **Edge case 1.** The network is down. Work goes on from the record. The copy of the remote is as old as the last poll, and the record says how old.
- **Edge case 2.** The remote and the record disagree about a mirrored issue. The remote wins, and the change is written as an event made by tmb.

| | Local | Local with a remote |
|---|---|---|
| Issues | Made in the record | Mirrored from the remote, beside the local ones; a local one is posted there [when a setting says so](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) |
| Comments, milestones, pull requests | Notes and decisions, in the record | Mirrored from the remote; a note or decision is posted there [when a setting says so](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) |
| Tasks, runs, check runs, reviews, gate decisions | In the record | In the record only, never on the remote |
| Which side is the truth | The record | The remote for what it holds, the record for the rest |
| What tmb sends to the remote | Nothing | A branch pushed as a backup, a review mark on a commit, a change to a mirrored issue's title, body, milestone or state, and what [`sync.issues.push`](CONFIG.md#sync) names |

- **By default a poll changes nothing on the remote but what waits.** It sends the user's own [changes that wait](#a-change-the-remote-did-not-take-yet-is-kept), and changes no local issue. Only `sync.issues.push` lets it [post a local one](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind).
- **A row with no remote id is local, and stays local unless [`sync.issues.push` names its kind](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind).** Without that, an agent or the user puts a local issue on GitHub by creating it there with any GitHub tool, and the syncer brings it into the record as a mirrored issue of its own; the local one is not tied to it. An issue an older tmb published keeps its remote, remote id and address, and is followed like any mirrored one.
- **Teammates see only what is on the remote.** A note or a decision stays in the record unless the same setting names it. To say it on GitHub otherwise, comment there, and the syncer brings the comment into the record. A note or a decision posted as a comment, by this tmb or an older one, keeps its kind and its remote id, and the syncer finds the comment by its id. Its text changes only by [the user's own edit of it](#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it) on the remote.

### A list of issues is one page of the open ones

**A list of the record's issues shows the open ones, newest first, one page at a time; the closed ones or all come only when asked. When more remain, the answer says how many and how to read the next page.** A mirrored repo holds hundreds of issues, and most are closed, so a whole list is too long to read.

- **Example 1.** The planner lists the issues of a repo with 96 open and 165 closed. It gets the newest 50 open ones and a line saying 46 more are not shown and which offset reads them.
- **Example 2.** The user asks what was closed last week. The planner lists the closed ones.
- **Edge case.** The dashboard is not a list of this kind: it shows every issue, the closed ones on their own tab.

When the syncer reads the remote, and how the listener waits for its events, is in [COMMUNICATION.md](COMMUNICATION.md#when-the-syncer-runs).

### A pull request is linked to its work by evidence

**A pull request that no link ties to tmb's work is linked by what the record already holds: first its head commit, then its head branch's name, else not at all.** So the failed checks of one opened outside tmb still lead to a task. The rule reads the record only, with no git command and no request, so it gives the same answer on any machine. `link_source` says how each link was made.

| Step | It matches when | Sets | `link_source` |
|---|---|---|---|
| 0. Delivery | tmb opened it, or it is from a feature branch, or an old task's own branch, into its base branch ([the rule](../flows/3_WORKFLOW.md#merge-gate)) | `feature_id`, or `task_id` for an old task | `tmb` |
| 1. Commit | Its `head_commit` is on a feature branch: the commit of a task merged into it, an earlier merge of a reopened task included, a commit a review of the branch judged, or the merge tmb made to bring the base branch in | `feature_id` | `commit` |
| | Its `head_commit` is the commit of a task on no feature branch | `task_id` | `commit` |
| 2. Branch name | Its `head_branch` is a feature branch's name | `feature_id` | `branch_name` |
| | Its `head_branch` is a task's branch | `task_id` | `branch_name` |

- **The same repo.** Each step compares only with work of the pull request's own repo. A branch name counts only when `head_remote` is a remote of that repo, since a fork may name a branch anything.
- **Never guessed.** The first step that matches decides. One that names several tasks, or several feature branches, links none. A task and its own feature branch are one match. `tmb sync backfill pull-request-links` names each such pull request.
- **It only traces.** A link by evidence, `commit` or `branch_name`, says which feature branch or task a pull request or a failed check belongs to, and no more. A [trace](#when-a-trace-calls-work-merged) reads a merge by it. It never counts as the work's own delivery: it moves no feature branch, task or issue, and is never the feature branch's current pull request. It takes nothing away from the pull request tmb linked. It is never a reason to tell the planner something, nor to leave out what the planner would be told without it. Only a `tmb` link delivers work, and nothing changes one. One linked by evidence becomes `tmb` if it later meets the delivery rule. The dashboard shows a task under a pull request linked by evidence only when that pull request goes into the branch's own base branch.
- **When.** The syncer applies it, whoever the author is, when a fold brings in a pull request with no link or changes one, and only while the `sync` setting takes pull requests. The delivery link of step 0 does not depend on that setting. One held from before waits for the [backfill](#a-backfill-runs-only-on-the-users-yes).
- **Example.** Someone merges a pull request by hand from `feat/login` into `release`. Its head is the last task's commit, so it is linked to `feat/login` by `commit`, and the branch stays open.
- **Edge case.** A pull request says "Closes #12" and nothing else ties it. It is shown with issue 12 through `closes`, and has no task.

**Beside that one link, a pull request is linked to every task whose commit it holds, in [`pull_request_tasks`](#pull_request_tasks).** So one that brings the work of two feature branches leads to the tasks of both. Each row says how it was made:

| `link_source` | The task is |
|---|---|
| `tmb` | One the pull request delivers: the task tmb linked it to, or one merged into the feature branch tmb linked it to. Only task merges of the branch's round the pull request was opened in count, up to the pull request's end; a new round starts when a merged branch is started again |
| `commit` | One whose commit, or an earlier merge's when it was reopened, is in the pull request's [commit list](#pull_request_commits) or is its head commit, in the same repo |

- **Several are no problem.** Each task that matches gets its row, also two tasks of one commit. Both reasons at once give one row, `tmb`. A branch name gives none: it is the one link's alone.
- **A commit of the base branch links nothing.** The record holds it as one of the pull request's own base branch when a feature branch with that base started at it or took it in, or when another pull request merged it there, before this pull request ended.
- **It only traces**, as a link by evidence does: no delivery figure counts a `commit` row, and the planner is told of none. `issue_get` shows the rows as `linkedTasks`, and a failed check of a pull request with no one link [may come from](#a-failed-check-leads-to-the-work-it-may-come-from) these tasks.
- **When.** At each fold that changes the pull request or reads its commit list, after the list is written, while the `sync` setting takes pull requests; a pull request held from before waits for the backfill. A `commit` row that no longer holds is removed, a `tmb` row never.
- **Example.** A pull request into `release` holds the commits of a task on `feat/login` and of one on `feat/logout`. Its head commit is of the second, so its one link is `feat/logout`, and it has a row for each task.
- **Edge case.** A pull request has 250 commits, of which the record holds the first 100. A task whose commit is the 200th gets no row; one whose commit is the head does.

### A merged pull request is traced to its first release

**While [`sync.releases`](CONFIG.md#sync) is on, the syncer keeps the repo's [releases and tags](#releases), and `issue_get` shows on a merged pull request the first that holds its merge commit, as `firstRelease`.** It reads the record alone: no git is run, and a pull request the record cannot place has none.

1. The first published release whose commit is the pull request's `merge_commit`; when no release is on it, a tag that is, the one the record held first.
2. Else the one on the earliest later merge: of the pull requests the record holds as merged into the same base branch after this one, by `remote_merged_at`, the first whose `merge_commit` a release or tag is on.

A prerelease counts, and `prerelease` says so. A draft, and one gone from the remote, does not. The planner is told of no release.

- **Example.** #10, #11 and #12 merge into `main` in that order, and `v1.2` is tagged on the merge of #11. #10 and #11 show `v1.2`; #12 shows none until the next release.
- **Edge case 1.** The release is on a commit no recorded merge made, such as a version bump pushed by hand. No pull request is traced to it.
- **Edge case 2.** Two pull requests merge in the same second, and the release is on one of them. The other's place is not known, so only a later release answers for it.
- **Limit.** Rule 2 takes a base branch's history to be the order of its merges, so it is wrong for a base that was force-pushed to drop one.

**The two lists are read whole when their first page changed, and once a week.** An unchanged first page costs one free request a list. A change on a later page alone, such as an edit of the 150th release, waits for the next whole read. When a release changed, the tags are read with it, since only they say its commit.

### A backfill runs only on the user's yes

**A backfill fills past data that the record lacks and no poll fills. None starts on its own, not in a poll, an update or a schema step: tmb counts what is missing, the planner asks the user, and `tmb sync backfill <kind>` runs it.** Such a read can cost requests from the user's own rate limit, so it is theirs to allow. This rule holds for every kind, also for `pull-request-links`, which sends no request.

```mermaid
flowchart LR
    P["A poll counts what each kind owes, with no request"] --> S["The session start names the kind, count, cost and command"]
    S --> A{"The planner asks the user"}
    A -->|yes| R["tmb sync backfill, in the repo's folder"]
    A -->|no| N["--decline: not named again until more is owed"]
    R --> O["What was answered is never owed again"]
```

- **Its scope.** The repo of the folder it runs in, by the [settings in force for it](CONFIG.md#which-value-wins), and the items the user's own account wrote: the `account` setting. With none set, it is the login the sync signs in as, which a poll's batched ask says; when no poll has, the run asks the remote once and keeps the answer. Until then the count holds everyone's items and says so. A pull request of tmb's own work counts as the user's, and so does an issue made in tmb that an older tmb published itself, as the project's account did that. `--author <login>`, repeatable, adds another account. The run says how many items it read, how many it left as another account wrote them, and how many it still owes.
- **`github-fields`.** It reads the fields only the [batched ask](#the-remote-columns) gives, for each issue and pull request held from before the record kept them, closed and merged ones included, with a pull request's reviews, its commit ids and its comments' thread marks. The items are listed once, before the first poll's fold, so a fresh import owes nothing. The upgrade to version 54 added each pull request it held to a list already made, since none had its commit ids read. An item the lists show as changed is read by the poll and is then owed no more. A pull request's `checks` stay as they are, since a finished run is news that a poll tells.
  - **Its cost.** One request for each 100 items, about 36 rate-limit points when all are pull requests.
- **`pull-request-links`.** It applies [the rule above](#a-pull-request-is-linked-to-its-work-by-evidence) to the held pull requests: the one link to those with none, and the links to tasks to all. It says how many are linked by tmb, by commit and by branch name, those linked before included and each counted once, by the first of the three; how many are ambiguous, with each one's address and what it names; and how many have no evidence. A pull request whose commit list was never read is matched by its head commit and branch name only: it says how many those are, and that `github-fields` reads the lists. It costs zero requests, but for the one that asks who is signed in when no account is known.
  - **What it owes.** The pull requests with no link held before the first poll that knew this kind, until the rule judges them, in a run or in a fold. Their ids wait in the `resume` of the `backfill_pull_request_links` row. One judged and left unlinked is off that list, and is owed again only once the rule, tried at each count, finds a link for it. A linked one is owed while it has no row in `pull_request_tasks` and the rule finds one.
  - **Again.** A run judges every pull request in its scope, so it can be run at any time: with nothing new it changes nothing and reports the same.
- **`change-accounts`.** It names the login that made each change the record already held with none: a poll before this kind knew only the new value. It reads the 30 newest timeline items of each issue and pull request that held such a change when the items were listed, once, before the first poll that knew this kind. A change is matched by the rule a fold uses ([`events`](#events)): an item of the same kind, between the remote time held before the change and the one the change was read at; a priority's event, dated later, by when tmb read the change. With no match the change keeps no login.
  - **What it writes.** One `accounts_named` event for each issue or pull request with a match. It changes no stored event, count of changes or item, and a login named for the first time gets its row of [`accounts`](#accounts).
  - **Its cost.** One request for each 100 items, which leaves out what the timeline does not need.
  - **What it cannot name.** A change older than the item's 30 newest timeline items, and one whose timeline the remote does not give.
- **`list-fields`.** It reads what a list gives, for each issue and pull request held from before the record kept it (version 52), and fills only the columns the row holds nothing in. A poll reads a list down to the last change it kept, so an item that never changes again, as a merged pull request, would never get them. The items are listed once, before the first poll that knew this kind. The pull requests of tmb's own work that name no author are added once to a list already made, as tmb left their author out before; an item that run got an answer for is not asked for again.
  - **What it fills.** Of a pull request: `author`, `title`, `body`, with its attribution only where the row held no `body`, `base_branch`, `head_branch`, `author_association`, `requested_reviewers`, `requested_teams`, `auto_merge`, `remote_created_at`, `remote_closed_at`, `remote_merged_at`, `merge_commit`, `locked` and `lock_reason`. Of an issue: `remote_author`, `author_association`, `remote_created_at`, `remote_closed_at`, `locked`, `lock_reason`, `reactions` and `sub_issues`. It never changes a held value, the state or `remote_updated_at`, so the next poll still takes an item changed since as changed.
  - **Which rows.** A pull request with no `locked`, or one [tmb linked as its own work](#pull_requests) with no `author`; an issue with neither `author_association` nor `locked`, or with no `remote_created_at`: every fold since writes these. A pull request's `title`, `base_branch` and `head_branch` do not mark it: the version 52 step started them as its events left them, and its `remote_created_at` was kept before. An issue from before names no author in its row, so its author is the account its `created` event names, for every kind: what `github-fields` owes stays the same once this kind filled the author.
  - **What it leaves.** A pull request's `labels`, `assignees` and milestone, which a poll asks for once by its own rule; an issue's `status`, `fields` and `pinned_comment`, which only the REST list gives; and a review request to an app.
  - **Its cost.** One request for each 100 items, which leaves out every field group a poll's ask reads.
  - **Example.** The record holds 531 pull requests from before version 52, each with its title and branches and no `locked`. The run sends 6 requests, and each row gets its description and keeps its title.
  - **Edge case.** A pull request's description is empty on GitHub. Its `body` stays NULL and its `locked` is filled, so it is no longer such a row. One a fold stored since has a `locked` already, and is never listed for its description.
  - **Edge case.** The account that opened a pull request is deleted on GitHub, which then names none. The run asks for it once, its `author` stays NULL, and it is owed no more.
- **Pull requests off.** While the `sync` setting takes no pull requests, no backfill touches one: `pull-request-links` says so, changes nothing and exits 1, and `github-fields`, `change-accounts` and `list-fields` read the issues alone and say so.
- **`--dry-run`.** It says what a run would do, sends nothing and writes nothing to the record.
- **Once.** An item `github-fields`, `change-accounts` or `list-fields` got an answer for is never owed again for the same data, also when the remote no longer has it, gave no value or lacks the field. What it fills is not told to the planner.
- **Example.** The record holds 230 pull requests and issues by the user and 40 by others. The session start names 230 items and 3 requests. The user says yes, and the run reads 230 and leaves 40.
- **Edge case 1.** The remote refuses the second request, as at a rate limit. The run stops, keeps the 100 it read, says 130 are still owed and exits 1. The same command goes on from there. The wait it asked for is kept in the `wait_until` of the `backfill_github_fields` row, and a run before that time sends nothing and says when it may run. The polls of the lists do not wait on it.
- **Edge case 2.** The user says no at 230. The count falls to 200 as items change on the remote, and nothing is said. Were it to grow to 201, the next session start names it again.

### Failed checks are read attempt by attempt

**Whenever the syncer asks for the details of a new or changed pull request, whoever opened it, it also asks which checks finished on each of its commits, and keeps every failed attempt as a [`failed_checks`](#failed_checks) row. The same answer brings the [checks that passed](#passed-checks-are-kept-for-the-pull-requests-of-local-work). An open one whose checks are not known to have all passed is read again at each poll, also when nothing changed it. One that passed is asked only for its details again, in turns, to find a [merge queue's drop](#failed-checks-are-read-attempt-by-attempt).** The details hold only the checks' latest result, so without this a failure that a rerun or a new push replaced leaves no trace.

- **What counts.** A check run that failed, timed out, failed to start or asked for action, and a commit status that is a failure or an error. A canceled or skipped run does not count, nor does `tmb/review`, tmb's own mark of the local review.
- **What it costs.** One query for each pull request, and one more for each list that goes on, such as a check suite with more than 20 finished runs, passed ones included: about 21 rate-limit points for 100 commits. The query asks for no more commits than the pull request holds, so one of 10 commits costs 2 points. A pull request with a failure that has no ending yet costs one query more ([below](#how-a-failed-check-ended)). One too large for one query is [read in parts](#a-large-pull-request-is-read-in-parts). A poll asks about at most 10 pull requests and leaves the rest to the next poll.
- **Open ones are read again.** A check that finishes does not mark its pull request as changed on GitHub. So each poll asks again about the open pull requests whose overall result is pending, failed or not read, whoever opened them. One batched ask brings the overall result of up to 100, with their other details, for about 1 point for each 3 of them. Then their failures are read in turns, within the same 10. A turn ends early once the pull requests it read hold 100 commits in all: about 42 points a poll with one failed check name, more when the last one read is large or has more names. The `failed_checks_open` row of `sync_state` keeps whose turn comes next. The failures of one whose head commit has no check at all are not asked for, nor are those of one that passed and did not change.
- **Open ones that passed are asked for their details again.** A merge queue that drops a pull request changes neither its own checks nor when it was last updated. So the same batched ask also takes the open ones that passed, whoever opened them, in the places the new, the changed and those not passed leave free, and in at least 20 of its 100 while there are as many. When not all fit they take turns, and the `failed_checks_queue` row of `sync_state` keeps the last one asked: 90 of them are each asked within 5 polls. An ask that got no answer leaves the turn where it was. An answer that says nothing new writes no event. One whose checks no longer all passed is from then on read as the others that have not.
- **Who goes first.** The new and changed ones, then the open ones read again, then the past. Two places of the 10 are kept for each of the last two while they have any. A row whose last ask failed goes after the others, so a pull request the remote always refuses holds none of them back.
- **When it fails or is given up.** The ask runs after the lists and the details are kept, so it never costs either. The new and changed pull requests are kept in the `failed_checks` row of `sync_state` in the same transaction as the fold that wrote them, and each leaves it once read to its end. So a poll whose process ends at any point after the fold leaves them to the next poll. What was read is recorded. When the remote gives no answer at all, the asking stops there, so a server that does not know the query costs one request a poll.
- **A server that lacks a field.** An older GitHub Enterprise Server refuses the whole query for one field it does not have. A check run's start, its workflow run's attempt number and its workflow's name are each left out alone: the syncer asks again without the refused one, so the checks are still read and only that value stays NULL. The `failed_checks_fields` row of `sync_state` remembers it for the remote, and no later poll asks for that field, also after the server is upgraded. A server that lacks the workflow run altogether gives neither of its values, and `workflow` then names the app.
- **A first sync leaves the past of others alone.** A pull request that had ended before the first poll, and that tmb linked to no feature branch or task, is not read, whichever poll brings it in. One that changes after that is read, whoever opened it.
- **The past is read once.** The first poll lists the pull requests tmb linked to a feature branch or a task, of any age and not those [linked by evidence](#a-pull-request-is-linked-to-its-work-by-evidence), and polls ask about them newest first, after what each poll itself needs and within the same 10. The `failed_checks_past` row of `sync_state` keeps the ones still to ask. Once it is empty, nothing more is asked. A failure that ended before the first poll is marked `past` in its event, and the planner is not told of it.
- **What the planner reads.** The line that says a pull request's checks failed names each failed check the record holds on that head commit, with its record id, conclusion, link and the first 3 of the [names of what failed inside it](#what-failed-inside-a-failed-check), the rest counted, whether [a failure came back](#each-failure-is-settled-once-per-cause), and says how to list them with [`failed_check_list`](../reference/README.md#tools). In a cut text, when that line would name a failed check whose own event is still after the cut, it gives the head commit's count of failed checks instead (unless that would be longer) and keeps the `failed_check_list` end, so each failure after the cut is told by a line after it. Any other new failure on an open pull request that tmb linked to a feature branch or task is told once, with its record id, name, commit, link and the same names, [in one line with the others of its workflow on that commit](COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it). So a second failing check is told although the overall result stays `failure`. A failure on a pull request with no feature branch or task, on one [linked by evidence](#a-pull-request-is-linked-to-its-work-by-evidence), on an ended one or on abandoned work is kept and not told.

- **Example 1.** `test` fails on a commit, and a fix is pushed before the next poll. That poll reads the older commit too, and records the failure.
- **Example 2.** A contributor's pull request is open and its checks are pending. `test` fails and nothing else changes. The next poll records the failure. It is not tied to local work, so the planner is not told.
- **Edge case 1.** A force-push removes a commit before the first read. Its failures are never seen.
- **Edge case 2.** GitHub gives only the latest state of a commit status. A status that failed and passed again on the same commit between two reads is not seen.
- **Edge case 3.** The planner is told that checks failed before their ask ends. The line then names none of them. Each is told once it is read, and `failed_check_list` shows them.
- **Edge case 4.** A check finishes after its pull request merged or closed and was read a last time. Its failure is not seen, unless the pull request changes again.

### A large pull request is read in parts

**A pull request whose checks one request cannot bring is read in parts, the newest commits first, and a later poll goes on where the last one stopped.** GitHub refuses a query that costs it too much, such as one for 100 commits with many checks each, and gives at most 100 commits a page.

- **Which ones.** The first request is as above. The read goes on in parts when it leaves older commits, or when it, or the one for the passes, is refused or answered only in part. A wait, no network, no sign-in or a query the server does not know is no reason to ask for less, and ends the asking.
- **How.** One light request lists up to 100 commits, and the next ones ask for the checks of those commits. One that is refused, or answered only in part, is made again for half as many as it asked for, whatever came back, down to one. The size that worked is kept for a day, for the next read. A refused request for fewer than that, such as the last 4 commits of a page, leaves the size as it is: only its own commits are asked for in smaller parts.
- **At most 10 requests a poll for one pull request.** The further pages of the last request's suites and runs come on top. What was found is recorded after each request.
- **What counts as a change.** The record's head commit, state, time of the last change on the remote or result of the checks differs from what it was at the last poll of this read.
- **After a change the newest commits are read again.** That is the first thing the next poll does: it reads the commits of the read's newest request a second time, with those pushed since, and what they give replaces what was kept of them. Only that one request's commits are read again, so each poll also comes to older ones, and a pull request that changes at every poll is still read to its end. On a rewritten branch, all it holds now is read. When the pull request ends or is opened again, the read begins again.
- **A commit on which a check still ran** when an earlier poll read it is read again once the older ones were, before the read counts as over. That goes for the newest 20 such commits, each once, so a check that never ends holds up no read. Until then, a failure that such a check may still decide has no ending.
- **At most the newest 250 commits.** GitHub lists no more of a pull request, whatever its count, and gives no way past them there. The checks of older commits are not read. Seen on 2026-12-28 on a pull request of 848 commits.
- **A commit that cannot be read even alone** is passed over, and asked for again by itself after the others. Each further wait is as long as it has failed for. Until it is read, a failure it may have fixed has no ending, and one after it only lacks its last pass before. `last_error` names the commit in the poll that asked for it, and is empty again once a later poll reads others well.
- **A pull request that gives no commit at all** waits in the same way, until it changes as said above, and is asked for after the others.
- **What is kept.** The `failed_checks_parts` row of `sync_state` keeps, for each such pull request, what the record said of it at the last poll, where its read stopped, the commits that could not be read, those on which a check still ran, and the passes and the order of commits that can still decide an ending: about 3 KB for one of 250 commits with a check red on each, and 7 KB when a check also still ran on 20. It is dropped once the pull request is read to its end or no longer asked for, but for the size that worked while it is open.

- **Example 1.** A pull request has 250 commits and GitHub refuses more than 20 at once. The first poll asks for 100, 50, 25 and then 12, and after 3 polls every failure and its ending is recorded.
- **Example 2.** `test` failed on the head commit, and the first poll of a read records it. It is run again and passes, so the overall result becomes `success`. The second poll reads the newest commits again, finds the pass and goes on with the older ones.
- **Edge case.** A check is run again on an older commit that this read passed already, when none ran there. Its end is seen only at the next read of the pull request: at a later poll while it is open and its checks have not all passed, else once it changes. A check that still runs when its commit is read again, and ends before the read is over, is seen only then too.

### Passed checks are kept for the pull requests of local work

**The read of failed checks also brings the checks that passed, and the record keeps each as a [`passed_checks`](#passed_checks) row when its pull request is linked to local work.** So the record shows a check that failed and then passed on the same commit, and what passed on a commit that was merged.

- **What counts.** A check run that ended as `success`, `neutral` or `skipped`, and a commit status that is a success. A canceled run is not read, and tmb's own `tmb/review` does not count.
- **Which pull requests.** One linked to a task in [`pull_request_tasks`](#pull_request_tasks), however the link was made, or one that is a feature branch's own. The passes of any other are read and dropped. One linked later gets its passes at its next read.
- **When.** Whenever its failed checks are read, the past ones included, with no switch of its own: it follows `sync.pull_requests`. It is one query for each pull request, as before. A suite with more than 20 finished runs costs a further query for each 100 more, as a suite with that many failures did.
- **`suite_attempt` is GitHub's number for the whole workflow run**, the newest when the check was read, and not that of the one check.
- **The planner is told nothing** of a pass.

- **Example.** `test` of the workflow `CI` fails on a commit, is run again and passes. There is one `failed_checks` row and one `passed_checks` row.
- **Edge case.** GitHub gives only the latest state of a commit status, so a status that failed and then passed between two reads leaves only its pass.

### What failed inside a failed check

**A failed check also keeps the names of what failed inside it, in `failures`: its failed tests, or a code scan's alert titles.** The check's name alone, such as `test`, cannot say that one test keeps coming back.

- **Null and empty.** Null says the names are not read yet. An empty list says they were read and there are none, or that they can no longer be read.
- **A GitHub Actions job.** The syncer asks for the job's log and takes the failed tests from Bun's lines (`(fail) <name> [12.34ms]`, without the time) and Rust's (`test <name> ... FAILED`). A log with neither gives an empty list. The log itself is never stored.
- **Any other check run**, such as CodeQL. The syncer asks for its first 100 annotations and takes the titles of those of level `FAILURE`.
- **A commit status.** It has neither, so its list is empty at once and nothing is asked.
- **Whose job.** The link of a check is set by the app that runs it. So the job's id is taken only from a link of exactly the form `https://<host>/<owner>/<repo>/actions/runs/<digits>/job/<digits>`, in the repo the poll reads. No other link is ever asked for.
- **A failure outside any test.** Bun prints a hook at the top of a file that fails as `(fail) (unnamed)`, and an error such as one while a test file loads as `# Unhandled error between tests`. Neither names what failed. A log with either gives one entry more, `(outside any test)`, however many there are. It counts as never seen before: two failures that hold it have nothing in common by it.
- **Limits.** At most 100 names of at most 300 characters, each once, in the log's order. `(outside any test)` is one of the 100 and comes first, so a long log never loses it.
- **When.** Last in a poll, after its failures and passes and the [read of the remote's lists](#the-read-of-a-remotes-lists), so a poll given up while it reads names has done all the rest: the unread ones of that remote, wherever they ran, newest first, at most 10 a poll, one request each. A listener's event reads those of its own pull request, and those [tied to it](#a-check-can-fail-after-the-merge). Each is kept by one `updated` event as soon as it is read, so a poll given up keeps what it read.
- **When it fails.** With no answer, a rate limit or a server error (5xx), the names stay null and are asked for again. So they are after a 404 on the log of a check that ended less than an hour ago, as the log may not be there yet. Any other 404, a 410, or a 403 that is no rate limit gives an empty list. Each failed check goes behind the others before its ask, in the `failed_check_failures` row of `sync_state`, so one that always errs holds none of them back. A wait on any row of the remote stops this ask, and a wait asked for here stops the others.

- **Example.** `test` fails on a pull request. The next poll reads the job's log, and the planner's line names the failed test.
- **Edge case 1.** `gh api` holds back a log that has colour codes unless it is told to print them: it prints the 200 and its headers and exits 1. That is no answer, never an empty list.
- **Edge case 2.** An older `gh` does not know the flag that prints them. The log is asked for again without the flag, as such a `gh` prints the codes unasked, and the names are read as usual. Only when that is refused too do the names stay null, and `tmb doctor` says to update `gh`.
- **Edge case 3.** The planner is told of a failure before its names are read. The line then names none, and `failed_check_list` shows them later.

### How a failed check ended

**For each failure the syncer keeps two passes of the check with the same name on the same pull request: the first later one, which says how the failure ended, and the last one before it.** The ending itself is worked out on each read: `fixed`, `rerun`, `merged_red`, `closed` or `open` ([ENUMS.md](../contributing/ENUMS.md#a-failed-checks-ending)).

- **What is asked.** Only pull requests that hold a failure with no ending are asked, right after their failures are read, only for the names that failed, and only for successes. One query takes 5 names: about 21 rate-limit points for 100 commits and one name, and 20 more for each further name.
- **What comes later.** A pass on a later commit of the pull request, whenever it ended, or on the same commit after the failure. A pass on an earlier commit that ended late fixes nothing. A failing commit that was pushed away has no place in the pull request, so there the time decides. The first later pass is the one that ended first; the last one before is on the furthest commit.
- **A pull request [read in parts](#a-large-pull-request-is-read-in-parts)** brings its passes with its failures, so nothing more is asked. An ending is recorded only once every commit that decides it was read.
- **When the asking stops.** Once a later pass is known, or once the pull request has ended and was read a last time. A pull request opened again is asked about again.
- **No local work is needed.** A failure on a pull request that is closed unmerged ends as `closed`. That is a complete record, not a gap, whether tmb never worked on the pull request or abandoned the branch or task it is linked to. An abandoned one keeps the tasks its failure may come from.
- **Repeats.** `failed_check_list` says under each failure on which other pull requests of the repo the same check failed the same way: the newest 5, and how many in all. When both failures hold [names](#what-failed-inside-a-failed-check), they must share at least one, `(outside any test)` not counted, and then it counts however it ended, fixed included; `sharedFailures` gives the names they share. When either holds none, the other counts when it was merged red or is still red. A pull request closed unmerged is not one, nor is an open one with no feature branch or task.

- **Example.** `native` fails on a pull request that is merged anyway, as only `test` is required. The failure ends as `merged_red`, and the next `native` failure in the repo names it as a repeat.
- **Example.** `test` fails on one test and is fixed. It fails on the same test on another pull request, which names the first as a repeat with that test. A third that fails on other tests is no repeat.
- **Edge case 1.** A pull request merges and its last read fails. The ending is null until a later poll reads it.
- **Edge case 2.** Two workflows each have a check named `test`. GitHub's name does not tell them apart, so a pass of one counts for the other.
- **Edge case 3.** A commit status that failed on a commit and passed there later shows its pass only while it is the latest state.

### A check can fail after the merge

**A failed check says in `ran_on` where it ran: on a commit of a pull request, on a base branch after a merge (`base_branch`), or on the combined commit a merge queue tests before it merges (`merge_queue`). One of the last two ran on no pull request, so it is tied to those it may come from, in [`failed_check_pull_requests`](#failed_check_pull_requests).** [How the syncer reads them](#how-the-checks-after-a-merge-are-read) is below.

- **Which pull requests.** For a base branch: those merged since the check last passed there, up to the failing commit. For a merge queue: those it dropped with that commit; one read later is added to the row held.
- **How it ends.** On a base branch: `rerun` when the check next passes on the same commit, `fixed` on a later one, and `open` until then, as a base branch neither merges nor closes. One whose check [no longer runs there](#how-the-checks-after-a-merge-are-read) ends as `closed`. In a merge queue, the next pass is the check's pass on the commit that merged. With none, it is `open` while any of its pull requests is open, `merged_red` when one merged and `closed` when all closed unmerged.
- **A red stretch.** The failures of one check, by its repo, branch, workflow and name, on a base branch with no known pass between them; the field has no term for it. [The place of a commit on the branch](#the-place-of-a-commit-on-a-base-branch) says what lies between, and the time a check ended only orders the results on one commit. So a pass that is read late can part a stretch in two. A stretch whose check no longer runs ends right after its last failure, so a later failure begins another. The record tells which failure is the first of its stretch, and which failed tests no earlier failure of it named, so the same red branch is news once. Failures marked `past` belong to the stretch but do not count for either, as the planner is never told of them: the first one that is not past is told as the first.
- **What looks flaky.** A red stretch, when the names of what failed are read for each of its failures, and one earlier stretch of the same check or more named them all and ended in the 14 days before this one began. An earlier stretch counts whether or not anyone was told of it. One with no known pass before it does not count, as nothing says when its failure came. A stretch with a failure that holds [the most names tmb keeps](#what-failed-inside-a-failed-check) never looks flaky, as a new failed test may be among those left out. One that holds a [failure outside any test](#what-failed-inside-a-failed-check) never looks flaky either, and as an earlier stretch it does not count. This is worked out when it is read and never stored. [COMMUNICATION.md](COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it) says what planners are then told.
- **What it leads to.** The [tasks it may come from](#a-failed-check-leads-to-the-work-it-may-come-from) are those of each of its pull requests: its own task, or the tasks merged into its feature branch in the round of its head commit, or the tasks it holds commits of. The review that passed it, and the [review's tests](#what-the-reviews-tests-said-of-a-failure), are those of each pull request's head commit when the record took the failure in.
- **As a repeat.** It counts for a pull request's failure and the other way round: once for each other pull request, and once for each red stretch of a base branch other than its own.
- **As a cause.** A failure on a base branch can be the [cause](../flows/3_TASKS.md#why-a-task-is-rework) of any task, as its pull requests merged already. One in a merge queue is that of a task on one of its pull requests.
- **Whose words its names are.** On a base branch the project's own, so they are always shown. In a merge queue they are left out when any of its pull requests is a stranger's.

- **Example.** Pull requests 7 and 8 each pass alone and merge. `test` then fails on `dev`. The failure is tied to both, and may come from the tasks of either. The next merge fails on the same test: same stretch, nothing new. Then `test` passes on a later commit, and both failures end as `fixed`.
- **Edge case 1.** One failed attempt is read both on a pull request's commit and on a base branch, as after a fast-forward. It stays one row, of the kind recorded first. A pull request from the base branch itself, such as a release, does not take the branch's failures: [only those its own events started](#how-the-checks-after-a-merge-are-read) are its own.
- **Edge case 2.** A failure on a base branch with no pull request known, as after a direct push, is tied to none: `linked` is false and no task is a candidate.

### The place of a commit on a base branch

**Each failure on a base branch holds the place of its commit, a whole number that grows with each newer commit, and the places of the commits of its next and last pass.** A check on an older commit can end after one on a newer commit, so the time alone would put failures in the wrong [red stretch](#a-check-can-fail-after-the-merge). One order, the place and then the time, serves the stretch, the next and the last pass, the repeats, and [what planners are told](COMMUNICATION.md).

- **Where the places are kept.** The syncer keeps those of the newest 50 commits it read last in the `failed_checks_base` row of [`sync_state`](#sync_state). A place that a failure uses is also in that failure's row and events, so a rebuild gives it back.
- **How a commit gets one.** At each poll, a commit the row or a failure of the branch names keeps its place. The commits newer than all of those take the next places after the highest one known. That holds on a rewritten branch too: its new commits come after the dropped ones, and a dropped commit that a failure names has its old place when it comes back.
- **When no commit of the history is known**, as at the first read or after more than 50 commits landed at once, the places start a million after the highest one known. That leaves room for the older commits not shown.
- **After a lost row**, or one that cannot be read, the failures of the branch still name some places. An unnamed commit between two of them takes the nearest free place before the newer one, and none takes a place that a failure holds for another commit. The branch then counts as first read when the oldest failure held ended, so a failure since then is not taken for a past one. The same holds when `base_branch` changed away and back, as the row then holds the other branch.
- **When the order is not known.** After a lost row, a failure whose own commit is not in the history may be newer than a commit there that the record does not name as a later one, as after a rewritten branch. Such a commit says nothing about that failure, and only about that one: two results on commits of the history are ordered by the history. So a later failure there ends by its own pass, and the older one stays open until a pass on a commit that comes after every one of them, which ends each that is still open. A failure that had ended keeps its end. The failure's row keeps up to which place the order is not known, in `next_pass_place`, so a second lost row does not make those commits later ones.
- **Example, a lost row.** `test` fails on `m2` and is told. The row is lost, and 58 commits land unread. On one of them, `f2`, `test` fails, and on a later one, `p2`, it passes. `f2` is recorded as past with its pass on `p2`, and nothing is told. `m2` ends with the next new commit on which `test` passes.

- **Example.** `m2`, `m3` and `m4` have the places 12, 13 and 14. `test` fails on `m4` at 10:06. At 10:12 it fails on `m3`, and at 10:16 it passes there. The failure on `m4` comes after that pass, so it stands.
- **Edge case.** A failure written with no place counts as on the first commit of the branch. The syncer always gives one.

### How the checks after a merge are read

**Each poll looks at how the check suites and commit statuses of the base branch's newest 50 commits stand, and reads the checks only of a commit where they call for it. For a merge queue, it reads the checks of a red commit that a pull request was dropped with.** GitHub's combined result of a commit is not used on the base branch: it leaves scheduled runs out. In a merge queue it turns red as soon as one check fails, so a commit read there while other checks on it still run is read again at each poll until they ended, for a day at most. A check still runs when its suite is not completed, or its commit status is pending. The suite of an installed app that stays queued and shows no run is left out, as GitHub makes one at every push. A server that lacks the suite's status is asked without it, and then only a pending status or result says that a check runs. Both follow `sync.pull_requests`, run right after the [pull requests' failed checks](#failed-checks-are-read-attempt-by-attempt), count the same conclusions as failures, and leave out alone a field the server lacks. Push, schedule and merge queue runs are read alike, whatever their workflow is called.

**On the base branch:**

- **Which commits are the branch's.** Those along each commit's first parent. The commits a merge commit brings from its pull request's own branch are left out, as their checks ran there.
- **Which checks are the branch's.** The suites that an event of the branch started: `push`, `schedule`, `merge_group`, `workflow_dispatch`, `repository_dispatch`, `workflow_run` or `dynamic`. Also a suite with no workflow run, as another CI's, and every commit status but tmb's own mark. A run that an issue, a comment, a release or a pull request started is left out, though GitHub ties it to the same commit. A pull request whose head is the base branch itself, such as a release from `dev` into `main`, takes only what its own `pull_request` events started; the rest is read here. A failure such a pull request held from before stays its own. A server that does not name the event leaves this rule out. On one that cannot give the history nothing is read here, so there the pull request takes them all.
- **Which are read in detail.** tmb keeps a signature of each commit's checks: the status, end, time of change and event of each suite, and each commit status. A commit has news when its signature differs from the last one dealt with, so a check that ends, passes or fails is news whatever the commit's other checks say, also after newer commits landed. One that is not green is then read: a suite or a status failed, was canceled or still runs. So is the newest one at each poll while it is not green. So is a green one that has news, in two cases: a held failure of its age or older has no later pass, or it is no newer than the newest failure held, as its pass may part a red stretch. A commit with more than 30 suites may hide one that still runs, so it is read again without news until all ended: each wait is as long as the time since the first such read. A green result alone ends nothing: a workflow filtered by path may not have run there. A poll reads at most 10 such commits, those not green first and then the newest first, in one request; the rest are still new to the next poll.
- **Which passes.** One check is one name in one workflow. [The place](#the-place-of-a-commit-on-a-base-branch) says what is later. For a new failure the poll looks through the newer commits for the next pass, and through the 20 commits before it for the last one, unless an earlier failure of its red stretch already says it. It reads 10 commits a request, and each commit once a poll at most.
- **Which pass is the first.** A pass is recorded as the one after a failure only once every commit between the two was read or has no check. When more passing commits came than one request holds, the same poll reads on from the failure, 10 a request, up to the first pass. Where it cannot, the failure stays open and the next polls go on. **Known limit:** a commit that can never be read holds the pass back until it leaves the 50.
- **A check that no longer runs.** One renamed or removed while it is red never passes. Its failures end with no pass, by `no_pass`, once all this holds: the commit of the newest of them left the commits read, all of those came after it, they are at least 10, and each was read or has no check, with no result of the check on any. Ten are enough that a check a path filter skips on a few commits does not count as gone. A commit that could not be read keeps it open. So does one with any check still running, as the read does not say which, for a day after it was first read so. A commit that an older tmb dealt with keeps it open too, as its row does not say which checks ran there. After that the check costs no read. A check that runs rarely, such as a nightly one, may run again: a new failure begins a new red stretch, and a pass is not looked for. **Known limit:** the commits that merge commits bring count among the 50 asked for, so where they leave fewer than 10 of the branch's own, the failure stays open.
- **When the search does not finish.** A failure that was read is recorded in that poll all the same. Its last pass is then not known, and it is tied to the failing commit's own pull request alone. The next polls go on from the commit the search reached, and the last pass and the other pull requests are added once it is found. A nearer last pass that is read later takes the place of the one held, with the pull requests merged since. A newer commit that was not read stays new, so a later poll looks there for the next pass.
- **Which pull requests.** Those the record holds as merged into the branch, by the pull request GitHub names for each commit after the last pass or by their merge commit. With no last pass found, only the failing commit's own.
- **What it costs.** The history comes with the batched ask a poll makes anyway, for 1 rate-limit point. While no commit has a check, no request is made for the base branch. Once one had, a poll without a batched ask makes that query by itself. So a green base costs one request a poll at most. A base that stays red costs one more, for the newest commit: 2 points for 10 commits. An older commit whose checks still run costs nothing until they change. A new failure adds the search for its passes, and more than 10 passing commits at once after a failure add the requests that find the first.
- **The first read.** A failure that ended before it is marked `past`, unless it is on the newest commit with no later pass: that one is told once. At any time, a failure whose check already passed after it, on a newer commit or on its own, is recorded with that pass, and as `past`. One that passed again on its own commit before a poll came may not be read at all, as that commit is green.
- **When it fails.** A request for several commits that fails is made again with half as many, down to one, and a poll makes at most 10 such requests. The size that worked is kept for a day. A commit that fails by itself is asked for again at the next poll, by itself, one of those with news a poll, so it holds none of the others back. Each further wait is as long as the time it has failed for, or ends when its checks change: one that can never be read costs fewer and fewer requests, and one that failed for an hour is read at most about an hour late. A poll whose first commit fails by itself asks for no other, as the remote may answer none. When the remote rejects the batched ask with the history in it, that ask is made again without it, and the next poll asks for the history apart, if a check was ever seen.

**In a merge queue:**

- **Which commits.** The batched ask gives the last 3 times each pull request left a queue, with the queue's own commit, which GitHub keeps after the queue deleted its branch. It takes open pull requests again though nothing changed them, those that passed included, so a drop that no list shows is found by the next poll, or within a few when more are open than one ask holds. One that left because it merged was not dropped. A red commit is read once when all its checks ended; one whose checks still run is read again at each poll, for a day after the drop at most. A listener's event on a pull request does the same for that one.
- **Which pull requests.** Each held one dropped with that commit, or with a commit it was built on, as the queue tests several together. One whose drop is read later joins the failure.
- **How it ends.** When one of them merges, the checks of its merge commit are read: a pass there ends the failure. One without that pass whose checks still run is read again at each poll, for a day after the merge at most. `no_pass` is set once all ended and no merge commit had one. At most 5 merge commits a run, one request each.
- **What it costs.** The drop events add about 4 rate-limit points to a batched ask of 100 pull requests, an estimate from the 1 point measured with 40. No request is made while no pull request is dropped with a red commit. While checks still run, a poll makes one request for up to 10 of the queue's commits, and one for each merge commit.

- **Example 1.** `test` last passed on the merge of 6. Pull requests 7 and 8 merge between two polls, and `test` fails on the merge of 8. The poll reads that commit, then the ones before it, and ties the failure to 7 and 8.
- **Example 2.** A nightly run fails on a commit that passed all its checks a day ago. GitHub's combined result stays green, but the commit has a new failed suite, so the next poll reads it.
- **Edge case 1.** A commit has more than 30 check suites, of any event. The history gives only the first 30 and how many there are, so the commit never counts as green: it is read at each poll while it is the newest, and later when their number changes or while a read finds checks still running.
- **Edge case 2.** More than 50 commits land between two polls, or a merge commit brings many. What is past the 50 is never read.
- **Edge case 3.** A queued pull request goes into another branch than the repo's base. Its queue's failures are read; those of that branch after the merge are not.
- **Edge case 4.** A pull request was dropped and is then merged past the queue. Its merge commit is read once: when no check started there yet, the failure ends with no pass.

### What the review's tests said of a failure

**`failed_check_list` says in `reviewTests` how the review's own tests ([`pr_tests`](CONFIG.md#pr_tests)) ended, at the failed commit, for each name in `failures`. It is worked out on each read from the results tmb keeps on this machine, and never stored.**

- **The endings.** `passed`, `failed`, `skipped`, `not_in_run`, or `not_known` when two tests of that name ended differently. `rest` is the ending most names share; the other names are listed under theirs.
- **When nothing is known.** `no_result`: no result of that commit is kept, as when no review's tests ran there or a test newly failed. `no_names`: the names were not read, or there are none.
- **Which results.** Any kept for that commit, also one made with a command the project no longer sets. A test that did not run at that commit is looked up at the earlier commit its result builds on, and so on back.
- **How a name is matched.** The remote's log often names a test without its file. So a test matches when its kept name is the same or ends with the log's name after a ` > `. A name of 300 characters, the most the record keeps, may be cut, so it also matches a longer name that goes on from there.
- **What it does not say.** Whether a task's own checks ran the test: the record holds their commands, not the tests in them.

- **Example.** Three tests fail on the remote. Two passed in the review's tests and one was not in them: `{"rest": "passed", "not_in_run": ["cart > pays"]}`.

### Each failure is settled once per cause

**Once the fix of a failed check is started, the planner settles why it was not caught before the push, and records the answer as a note on the issue the fix serves.**

The cheapest answer comes first, as most failures have no kept result:

1. What only the remote can run is settled by its link, whatever `reviewTests` says of it.
2. Then counts what the fix's worker found when it reproduced the failure, or how the failed test ended in [`reviewTests`](#what-the-reviews-tests-said-of-a-failure).
3. `no_result`, `no_names` and `not_known` settle nothing. Only then is the failed test run at that commit, in the fix task's worktree. With no names, the failure's link says what failed.

| What the failure was | What changes |
|---|---|
| Only the remote can run it: another system, a secret, a code scan | Nothing |
| It can run locally and did not: `not_in_run`, or a check nobody runs here | A quick check, one of seconds, joins the project's [`checks`](CONFIG.md#checks). A slower one is proposed for [`pr_tests`](CONFIG.md#pr_tests), which takes the user's yes |
| `skipped`: something here kept it from running | Find out what, then as the row above |
| `failed`: the review's tests saw it fail and let it pass, as it fails or is skipped on the base too | The base is broken, so its fix goes first, and no new check |
| It passed locally (`passed`), or passes when the same commit runs again: a flaky test, or a difference between the machines | It gets a fix task of its own, and no new check |

- **When it comes back.** The planner's line on a failed check says so, with on how many other pull requests of the repo the same check failed with a failure in common ([repeats](#how-a-failed-check-ended)). The check's name alone in common is none. After such a note it means the lesson did not hold, so the planner says so and settles it again. A code scan's failure is named by the title of its rule, so there it means only that the rule was broken again, at this place or another.
- **tmb changes no setting by itself.** It gives the facts; the planner and the user decide.

### A failed check leads to the work it may come from

**`failed_check_list` gives each failed check the tasks it may come from, their worker runs, the review that had passed its commit, and the tasks started to fix it. All of it is worked out from the record on each read, and none of it is stored.** The remote says which commit failed, not which task broke it, so the tasks are candidates and not blame.

- **Which tasks.** On a feature branch's pull request: the tasks merged into the branch after the last known tip on which this check passed, up to the failing commit. On a task's own pull request: that task.
- **How commits are ordered.** By each task's merge into the branch, and each move of the tip that `feature_start`, or the former `feature_update`, recorded. tmb puts each task merge on the tip before it, so a commit holds every task merged up to it, and no commit of the pull request needs to be kept. The task merge records that tip as `from`, so a commit made by hand, as a base merge is, comes right before the task merge put on it. A failing commit that is none of these is a later tip than the task merges recorded by the time it is first seen, on any of the branch's pull requests or in a review. The tasks a branch review covers are read by the same rule, up to the reviewed commit.
- **What counts as passed.** The last pass of the same check before the failure ([how it is read](#how-a-failed-check-ended)), when it was on a tip named above; a pass on any other commit, such as a base merge made by hand with no task merge on it yet, is not placed, so the list may name more tasks, never fewer. Else the checks of the pull requests tmb linked to the branch as a whole, not of one [linked by evidence](#a-pull-request-is-linked-to-its-work-by-evidence), on the commit that was the head when the syncer read `success`. With no such commit, every task merged by then is a candidate.
- **Which runs.** Every worker run of those tasks. Each task comes with its `kind`: a docs task has no worker run, as the planner writes it.
- **Which review.** The latest verdict on the failing commit, of the same feature branch or task, given before the check ended. It counts only when it is a pass. A review that a rebase carried counts through the one it came from. A waiver is no review.
- **Which tasks fixed it.** `fixedBy` holds the tasks started or reopened with this failure as [their cause](../flows/3_TASKS.md#why-a-task-is-rework), with their worker runs. Unlike the candidates, this is certain.
- **What the review let through.** `escaped_review: true` lists only the failures whose commit that review had passed. One that no task names is listed too, with an empty `fixedBy`.
- **From the task's side.** `task_history` names, in `failedChecks`, the newest ten failures the task was started to fix and the newest ten it may have caused, each with the names of what failed inside it.
- **Linked to no single work.** A pull request with no feature branch or task of its own that holds commits of tasks gives each of [those tasks](#a-pull-request-is-linked-to-its-work-by-evidence), with `passedAt` null.
- **Not tied to local work.** A pull request with no feature branch or task, and no task's commit, gives `linked: false`, no task and no review. The syncer records its failures all the same.
- **Whose it is.** `ours` is a fact apart from `linked`: true when the pull request is linked to a feature branch or a task, by [evidence](#a-pull-request-is-linked-to-its-work-by-evidence) too and whoever opened it, or its author is a login of the [`account`](CONFIG.md#account) in force for the pull request's repo, in any case of letters. With no link, it is false when the author is another account, and null when no account is set or the record names no author.
- **Read once for a page.** What several failures of one read share, such as the failures of one check name, the reviews by commit and a task's runs, is read once for that read and dropped with it. A longer list then adds few statements, and a later read sees every change. No index serves this read.

- **Example.** Tasks A and B are merged into the branch and the checks pass. Task C is merged and `test` fails. The failure may come from C, not from A or B.
- **Example 2.** You open a pull request by hand, from a branch and at a commit the record does not know, and `test` fails. It is `ours`, and it is not `linked`.
- **Edge case 1.** `test` fails, task D is merged into the branch, and `test` fails again. The second failure may come from C or D, as nothing passed between.
- **Edge case 2.** The checks passed on a task merge, then only the base branch was merged in, and `test` fails. No task is a candidate: `mayComeFrom` is empty and `passedAt` names the commit that passed.
- **Edge case 3.** `lint` passed on a commit where `test` failed. A later `lint` failure lists only the tasks merged since that commit, though the checks as a whole never passed. When `lint` last passed on a commit the record cannot place, the list goes back to the last whole pass.
- **Edge case 4.** A merged feature branch is started again. The tasks of the merged round are no candidates in the next one.
- **Edge case 5.** A review passes a commit, a second one fails it, and then `test` fails on it. The failure did not escape the review: the latest verdict was a fail.
- **Edge case 6.** `test` passed and then failed on the same known tip. No task came between, so there is no candidate.

### Prices are copied once a day

**tmb copies what is new in the [published price file](../contributing/PRICE_LIST.md) into the record once a day, and early when a model was used for the first time, in a process of its own that nothing waits for.** Only the models that the record's runs and sessions used with their usage split into parts, or that a start with a limit needs, are copied, with every day's exchange rates. A model whose host spells its id in another way than the price list brings the rows of [the id that fits it](#whose-prices-make-an-amount). Rows are only added, so an old run keeps the price of its day. [An amount](#an-amount-is-at-list-prices-not-the-bill) is worked out when it is read, so a new row is in it at once.

- **When it starts.** A copy may start after the answer to a session start or to a host event that ends a run or a session, and after `tmb role start` has stored its host's report. The try is noted first, with the models that made it due, so those that come together start one copy. It is due in either case:
  - **Daily.** A model was used with its usage split, the last good read is over 24 hours old and the last try over 1 hour old.
  - **Early.** A model was used with its usage split that no good copy yet looked for at [the vendor its provider stands for](#whose-prices-make-an-amount). A provider that is no vendor of the price list, such as a local model's, makes no copy due. A model looked for with no provider named is not new once its vendor is named, but at OpenRouter, which spells ids its own way. After a try that failed or has not ended, it waits until that try is over 1 hour old.
- **What stops it.** `TMB_NO_UPDATE=1` ([CONFIG.md](CONFIG.md#environment-variables)), or a tmb run from source. Turning sync off does not: the copy reads no issue and sends nothing about the user.
- **By hand.** `tmb sync prices` copies at once, whatever the time of the last copy and whatever the switch says.
- **For a limit.** A role on Codex [on the user's API key](ADAPTERS.md#a-role-on-the-users-own-api-key) starts only once its model's prices are held, so `tmb role start` copies them itself and waits. Each copy looks for that model, though nothing used it yet, until its prices are held.
- **Where it is kept.** The tables [`prices`](#prices) and [`exchange_rates`](#exchange_rates), and in [`meta`](#meta) when the file was last read and last tried, what failed in the last try, which models good copies looked for, by vendor, which made the last started copy due, and which a start needs.

- **Example 1.** A vendor lowers a price. The next copy adds one row, and the row before it stays.
- **Example 2.** A run uses a model for the first time, minutes after a copy. When the run ends, a copy starts and adds that model's whole price history, and the run gets its amount at the prices in force when it ran.
- **Edge case 1.** The file cannot be read, such as with no network. After a server error (5xx) or a lost connection the same copy asks again, up to four asks in all with waits of 2, 4 and 8 seconds between them. A timeout, any other status or a file that cannot be used is not asked for again. When the copy still fails, no price changes, and the last reason is noted. Once the last good read is over 7 days old, or when none ever worked, `tmb doctor` says the prices are old and why.
- **Edge case 2.** A used model has no published price. It causes one early copy at its vendor, which notes that it looked for it, and is looked for again with each daily copy. So does a local model whose host names a vendor, or no provider, at the run's stop.
- **Edge case 4.** A model is used for the first time while a copy runs, too late for that copy to look for it. The next session start or end of a run or a session starts a copy for it.
- **Edge case 5.** A run's stop makes a copy due, and its host's report then changes the run's provider or renames its model before the copy ends. A good copy looks for the models that made it due as well as those the record holds by then, and notes both, so the next such run starts none. A failed copy notes neither.

### How much of the remote comes in

**The user chooses, in the [`sync`](CONFIG.md#sync) setting, which kinds come in, and which issues and pull requests the record takes that it does not hold yet: by a preset, or by their state and a filter on whose they are. An item the record holds keeps following the remote whatever its state, and narrowing the setting deletes nothing.** In a workspace each repo is read by its own `sync` and `account` where it sets them, [over the workspace's](CONFIG.md#which-value-wins). The presets, and the order of the rules that decide on an item, are in [CONFIG.md](CONFIG.md#the-presets). The defaults take open issues, every pull request, labels and milestones, and no releases. Onboarding sets all activity with no question ([2_ONBOARD.md](../flows/2_ONBOARD.md#issue-sync-starts-at-all-activity)), and under `participating` also [whose mentions count](../flows/2_ONBOARD.md#whose-mentions-count). Which of an item's fields on GitHub are kept, and why the others are not, is in [GITHUB_FIELDS.md](GITHUB_FIELDS.md).

#### Each kind

| Kind off | Not read | What stays |
|---|---|---|
| `issues` | The issues list, and an issue a tool names that the record lacks | Held issues, unchanged |
| `pull_requests` | The pull requests, their review comments and failed checks; no listener starts, unless [a comment may wake a session](COMMUNICATION.md#the-listener-stays-while-a-comment-may-wake-a-session) | Held pull requests, unchanged. tmb settles its own merges from git, as with sync off |
| `labels` | The repo's list of labels | The labels last read. Issue types, issue fields and the open milestone count are still read, and an item's own labels come in with it |
| `milestones` | The milestones list | Held milestones, and a held item's milestone that the record cannot name |
| `releases`, off by default | The releases and the tags | Held releases and tags, which still trace a pull request |

Comments on issues and on pull requests are one list on GitHub: it is read while either kind is on, and a comment of a kind that is off is not copied.

- **Example, issues.** With `issues` off, a pull request still comes in, and an issue retitled on the remote keeps its old title in the record.
- **Example, pull requests.** With `pull_requests` off, the user merges a feature branch's pull request. tmb records the merge once the fetched base branch holds the branch's work.
- **Example, labels.** With `labels` off, a label added to the repo is not in the list tmb keeps, and an issue that carries it shows it.
- **Example, milestones.** With `milestones` off, an issue moves to a milestone made since. The record keeps the milestone it had.

#### State and filter

- `state` is `open`, `closed` or `all`. A merged pull request is closed.
- `filter` takes an item when any of its values matches a login of the [`account`](CONFIG.md#account) setting, ignoring case: `assigned` when one is among the assignees, `authored` when one opened it, `review-requested` when one, or [a team one is in](#a-team-of-the-projects-account), is among the reviewers asked, `mentioned` when its text or a comment on it [mentions one](#a-mention-of-the-projects-account), `team-mentioned` when either mentions a team one is in, `commented` when one [commented on it or reviewed it](#a-comment-or-a-review-by-the-projects-account). An empty filter takes every item. An item that comes to match comes in with the change that made it match.
- A pull request of tmb's own feature branch or task comes in whatever `state` and `filter` say.
- Under the preset [`ignore`](CONFIG.md#the-presets) the lists are read whole as under any other, and what it leaves out is dropped: no issue comes in by itself, a pull request does when the account opened it, and no comment brings an item in.
- An issue or pull request the record takes after some of its comments were made gets them by asking for its own, at most 20 items a poll; the rest, and a failed ask, wait for the next.
- Under a filter, `state = "closed"` or the preset `ignore`, an open parent or blocker in the same repository comes in whatever the setting says, so a blocked issue does not read as ready, and so does the open issue one duplicates: at most 20 a poll, the rest at the next. A closed blocker stays out; one reopened later that the filter leaves out is seen when the blocked issue next changes.
- A tool that names an issue the record lacks takes it whatever the filter, and under `ignore`. It is refused under `open` when the issue is closed, and under `closed` when it is open.

- **Example, state.** A repo has 200 open and 9,000 closed issues. Under `open` the first import asks for the open ones only and brings in 200; under `all` it brings in 9,200 over several polls, the record answering with what it has meanwhile. An issue held under `open` that closes on the remote is closed in the record by the next poll.
- **Example, filter.** `account` is `ann` and `sync.pull_requests.filter` is `["review-requested"]`. A pull request comes in when someone asks ann to review it, and stays after her review.
- **Example, authored.** Two people work in one repo from two machines, each with their own `account` and `sync.pull_requests.filter = ["authored"]`. Each record takes only the pull requests its own person opens. One held from before the filter stays and is kept up to date.

#### Widening the setting

**A change that takes more brings in what was skipped.** For issues or pull requests that is the kind turned on, as all are when `sync.enabled` stops being `false`, a `state` that takes more, a filter loosened or emptied, as by a [preset](CONFIG.md#the-presets) that takes more, `ignore` changed to a choice that takes issues by themselves, `mentions_from` changed from `members` to `anyone` while a filter has `mentioned` or `team-mentioned`, a login added to `account` while a filter is set, or [a team the account is in](#a-team-of-the-projects-account) that no poll counted before: the next poll reads the issues, pull requests, milestones and comments whole, once. Milestones or labels turned on read only their own list; a held issue or pull request gets its milestone with the weekly full pass, except a closed issue under `state = "open"`, which gets it when it next changes. Each poll compares the setting in force for the repo with what the last one kept for its remote, so an edit of `config.toml` by hand counts too, and a repo's own change reads that repo alone whole.

- **Example.** The user changes `sync.issues.state` from `open` to `all`. The next poll brings the closed issues in, with their comments.
- **Edge case 1.** The user changes it back. No list is read again, and the closed issues already held stay.
- **Edge case 2.** `sync.enabled` is turned off and on again before any poll was due. Nothing was skipped, so the next poll reads on from the last one.

#### Which items of a whole read are old

**An issue, pull request or comment that a whole read brings in is old when the remote last changed it more than a day before the last poll began, and no earlier poll had noted it as waiting.** The planner is told of the old ones [in one count](ENGINE.md#tmbs-own-events) (sent before its events are marked told when a host's budget cuts the news: first in a cut text, or left untold until sent) and of any other by itself: a line too many costs little, and news lost costs a lot. The syncer marks the created event of an old one `past`.

- **The day** covers the ways a poll can run and miss news: the account's teams are read once an hour, this machine's clock may be ahead of GitHub's, and a poll may be cut short.
- **Waiting** is what a poll left for a later one, in the `mentions`, `reviewed` and `details` rows of [`sync_state`](#sync_state): an item whose ask failed or came after the 20 of one poll, a search for reviews not finished, or an item's comments still to ask for. What an ordinary poll left is news however long it waits, the item's comments included. While such a search waits, no pull request a whole read brings in is old, since the search might have found it. What a whole read left is judged by the last poll before that read, whose time its entry keeps as `lastPoll`, at whichever later poll it comes in.
- **The last poll** is the last that read the lists to their end, so what one cut short left out is judged by the poll before it.
- **Example.** A login is added to `account`. The next poll brings in 90 issues that login has been assigned for months, and one assigned to it this morning. The planner is told of that one, and of 90 issues in one line.
- **Edge case.** A comment mentions `ann` on an issue, and the ask for the issue fails for three days. Then a login is added, and the whole read brings the issue in. It and its comment are told by themselves.

#### Repos on one remote

**A remote several repos of a workspace share is read by the settings in force for the first of them, by path, whose sync is on.** A remote has one place kept for each list and one row of settings, so it can be read only one way. The other repos follow: each poll of them reads by that repo's `sync` and `account`, so none reads the whole remote again because they differ, and what comes in belongs to that repo.

**Sending needs both.** A change to an issue's labels, type, assignees or priority is sent only when the settings in force for the issue's own repo allow it, and those for the deciding repo too: sync on, `sync.issues.direction = "bidirectional"` and `fields` in `sync.issues.push`. A repo's own `pull` is a limit its owner set, so no other repo lifts it; and the remote is read by the deciding repo's settings, so a field that repo does not send would drift. Otherwise the change is refused, and the refusal names each repo and setting that stops it, or a value of the workspace's that stops several repos once, with no repo listed; while the own repo's `sync.enabled` is `false`, it names that alone.

**The deciding repo of a change goes by the remote the issue is on, not by the issue's repo.** It is the first repo by path on that remote whose sync is on, the letter case of the remote's name ignored. A repo is on the remote its issues come from: the one [`issue_remote`](CONFIG.md#issue_remote) names, and origin only when it is unset. So it is asked for an issue of an exempt repo too, and of one not in `repos`, as after it was taken out or renamed by hand: the settings in force for such a repo are the workspace's. When a repo's issues now come from another remote, its older issues stay on the remote they came from, and the repo that decides there is asked.

**When no repo whose sync is on takes its issues from the issue's remote, tmb cannot tell which repo decides, so each of them must allow the change, and the issue's own repo too.** A name that matches none of the remotes they take their issues from does not show that no repo syncs the remote. After a repository is renamed or moved on GitHub, its issues carry the new name, from their page address, while a clone's origin, or its `issue_remote`, keeps the old one. A change refused can still be made on GitHub, while one sent cannot be taken back unseen. The refusal names the repos that stop it and two ways out. One is to point each repo that takes its issues from the repository at the new name, which settles who decides: with no `issue_remote`, by `git remote set-url origin <address>` in its clone; with a git remote's name, by the same command for that remote; with an `owner/name`, by setting `issue_remote` to the new name, for the repo or the workspace, where it is set. On a fork, `issue_remote` names the upstream, so its origin, the fork itself, stays as it is. The other is to set the named settings; when the workspace's own value holds the issue's repo and every other repo that stops it, that value alone is named. When no repo's sync is on, and in a single-repo project, the issue's own settings decide alone.

- **Example.** `api` and `web` are clones of `acme/shop`, renamed to `acme/store`; `api` is `pull` and `web` sends fields. A change to the labels of `web`'s issue is refused, whether `web` syncs or is exempt.
- **Two clones under an old and a new name** count as two remotes until the names their issues come from agree, so the one that takes its issues from the issue's name decides.

- **What is said.** When a following repo's `sync` would read the remote otherwise, `tmb sync` and `tmb doctor` say in one line that it has no effect on what is read, and why. When it reads the same, nothing is said. A `direction` or `push` that differs is not named there, as it counts.
- **The account.** Whose post an item is still goes by the `account` of the repo the item belongs to, and so does [whose edit of the user's text](#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it) one on the remote is, whichever repo's poll finds it. A filter takes the items of the deciding repo's `account`.
- **A repo whose sync is off** decides nothing and is not polled, and the next by path decides. The remote's items still come in for the others.
- **Example.** `api` and `web` both have `github.com/octo/shop` as origin, `api` with no `sync` of its own and `web` with `sync.issues.state = "all"`. The open issues alone come in, by the default in force for `api`, and `tmb doctor` names `web`. Once `api` has `sync.enabled = false`, `web` decides, and the next poll brings the closed issues in by one whole read.
- **Example of sending.** `api` is `bidirectional` with `push = ["fields"]`, and `web` is `pull`. The user relabels an issue of `web`, such as one that came in while `api`'s sync was off: it is refused, naming `web`'s direction. An issue of `api` is relabelled on the remote. With the two the other way round, both changes are refused, naming `api`'s direction. Once `api` has `sync.enabled = false`, `web` decides for itself, and its own settings alone say whether its change is sent.
- **Example of a rename.** The workspace is `bidirectional` with `push = ["fields"]`. `web` is renamed `shop` in `config.toml`, and `shop` and `api` are `pull`. The user relabels an issue recorded under `web`: it is refused, naming `api`'s direction, though the workspace's values, in force for `web`, allow it.

#### A mention of the project's account

**The syncer marks each issue, pull request and comment whose text mentions the project's account, in the row's `mentioned` column, and the planner is told of it once ([ENGINE.md](ENGINE.md#tmbs-own-events)).** The account is every login of the [`account`](CONFIG.md#account) setting; with none set, nothing is a mention. The mark is written by the event that carries the item, so a rebuild from the events gives it back, and the row's own link, author and time say where, who and when.

- **What counts.** A login after an at sign, ignoring case, as GitHub reads one: `@ann` alone, in a sentence, in a quote or in brackets. A login inside a longer name does not count, so `@ann-bot`, `ann@example.com` and the team `@org/ann` are no mention of `ann`. A team she is in is [kept apart](#a-team-of-the-projects-account). Text in a fenced code block or an inline code span is skipped, and so is a post the account wrote itself.
- **Where it is looked for.** The text of an issue, of a pull request, and of a comment, a review comment included. A title, a commit message and a review's summary are not read for it.
- **Once set, it stays.** An edit that removes the mention leaves the mark, since the account was called. An edit that adds one sets it.
- **Old text is not scanned.** A row held from before version 59, or from before `account` was set or changed, is marked when its item is next read. Such a late mark is not told to the planner, since only a mention that comes with the text that makes it is news. Edge case: when that first read is itself an edit of the body that still mentions the account, the edit carries the text and the mention is told. Once the row is marked, by any read, a later edit tells no mention.
- **Under a filter with `mentioned`,** as `participating` has, an item whose own text mentions the account is taken, as `state` allows. A comment that mentions it, read from the repo's comment lists, on an item of that kind the record does not hold, brings the item in: one request for the item, at most 20 items a poll, then its comments as for [any item taken late](#state-and-filter). The `mentions` row of [`sync_state`](#sync_state) keeps the items still to ask for, each with why, what is new before what waited already, so a failed ask is made again at the next poll and a wait the remote asks for is kept. A read of the comment lists alone, as the [listener](COMMUNICATION.md#the-listener-lives-only-while-a-session-is-open) makes, asks for no item but [that of a comment that may wake a session](COMMUNICATION.md#the-listener-lives-only-while-a-session-is-open): the next poll reads the comment again and does.
- **Under `mentions_from = "members"`** only a mention by [a member](CONFIG.md#the-presets) brings an item in, or asks for one. The mark is set whoever wrote the mention. An item still to ask for is kept with whether a member mentioned it, so it is judged by the setting at the time of the ask.
- **Under any other filter** nothing more is asked for, and with no filter every item comes in already: only the column is set.
- **Example.** `account` is `ann` and `sync.issues.filter` is `["assigned", "mentioned"]`. `bo` comments "@ann can you look?" on an issue assigned to no one. The next poll reads the comment, asks for that issue and its comments, and the planner is told of a comment that mentions the project's account, by `bo`, with his role and the link.
- **Edge case 1.** The issue is closed and `sync.issues.state` is `open`. It is asked for once and not taken.
- **Edge case 2.** `ann` writes "note to self, @ann". It is her own post, so nothing is marked.
- **Edge case 3.** A code block indented by four spaces, with no fence, is read as text, so a login in it counts.

#### A team of the project's account

**A review asked of a team the account is in, and a mention of such a team, count as the account's (trustmybot/tmb#1042).** The teams are those of the organization that owns the repo, as GitHub lists each login of `account` in them. The planner is told of either once, with the team's name.

- **The read.** One GraphQL query asks for the teams of every login, after a poll whose filter in force has `review-requested` or `team-mentioned`, at most once an hour, and at once for a login newly added. A poll that reads the issues, pull requests and comments whole asks between that read and writing what it found, so it counts the teams at once and no second whole read follows. With no such filter nothing is asked. It is an ask of its own beside [the read of the lists](#the-read-of-a-remotes-lists), so an error costs the lists nothing. The `teams` row of [`sync_state`](#sync_state) keeps each login's slugs. The first 100 teams of a login are read. An owner that is a person has no teams.
- **When they cannot be read,** as when `gh`'s sign-in lacks the scope `read:org`, the sync goes on with the teams last read, or with none, and the row keeps the reason. The planner's session start says it once while it lasts, and `tmb doctor` says it each time, both with `gh auth refresh -s read:org`. A wait the remote asks for is not said: the read is made again by itself.
- **A review request** is matched by the team's slug among those the lists give, `requested_teams`. The news names the team: `review requested from the account's team "core"`, also for an open pull request new to the record.
- **A mention** is `@owner/slug`, read by the rules of [a login's](#a-mention-of-the-projects-account): code is skipped, a longer name is another team, the case does not matter, and the account's own post is none. The teams a post mentions are kept in its `mentioned_teams` column, which once set stays, and the news says `mentions the account's team "core"` only with the text that makes it.
- **Under a filter with `team-mentioned`,** as `participating` has, an item whose text mentions such a team is taken, and one a comment mentions it on is asked for by itself, as for a login's mention and by the same rules of `state` and `mentions_from`.
- **A team newly joined** [takes more](#widening-the-setting), so the next poll reads whole once. The first read of the teams after the update is such a change, unless that poll reads whole itself, as on `participating`. What was held already is marked and not told as news; [the old items that this read brings in](#which-items-of-a-whole-read-are-old) are told as one count.
- **Not covered.** A team of another organization, and a parent team GitHub does not list the account in.
- **Example.** `account` is `ann`, who is in `core` of `octo`, under `participating`. A CODEOWNERS file asks `core` to review `bo`'s pull request. The next poll brings it in, and the planner is told `review requested from the account's team "core"`, opened by `bo`.
- **Edge case 1.** The request moves from `core` to `eve`. The held pull request stays, and the planner is told of a review requested from `eve`.
- **Edge case 2.** A whole read brings in a merged pull request that asked `core` or mentions it. It is not told, since it waits for no one.
- **Edge case 3.** `ann` leaves `core`. What is held stays, and nothing is read again.

#### A comment or a review by the project's account

**Under a filter with `commented`, as `participating` has, an issue or a pull request the account commented on or reviewed comes in and is then followed like any held one, so a later answer reaches the record and the planner is told of it.** The kind and `state` decide first, as for any filter value; `mentions_from` does not touch it, since the comment is the account's own.

- **A comment,** on the item or on a line of a pull request's change, is found in the comment lists the poll reads. An item the record lacks is kept in the `mentions` row and asked for as one [a comment mentions the account on](#a-mention-of-the-projects-account) is: one request an item, at most 20 items a poll for all reasons together, then its comments and details. An item owed for several reasons comes in while one still counts.
- **A review with no line comment** is in no list, so the poll searches for the pull requests of the repo each login of the account reviewed, one search a login. It does so only when its list held a pull request the record lacks, and reads what changed since ten minutes before the last search, as GitHub's search may show a change late, or everything on a full pass.
- **When a search fails or is cut short,** the `reviewed` row of [`sync_state`](#sync_state) says why and keeps the time it goes on from. The next poll searches on, though no pull request came, and the rest of the sync goes on. A search stops at the poll's page limit only once that time moved, since the next would read the same pages again. When more pull requests changed in one second than the 1,000 a search gives, those are read by when they were opened, and the search goes on after that second; of more than 1,000 opened in one second too, the rest is left out. A search GitHub refuses for good, with a 422, as for a login it does not know, is made again only when `account` changes or at the next full pass; its reason stays on the row.
- **Earlier threads.** A filter that gains `commented` [takes more](#widening-the-setting), so the next poll reads whole once and finds what the account wrote before. A project on `participating` from before the value gets this at its first poll after the update.
- **Example.** `account` is `ann`. She writes "I can take this" on an open issue assigned to no one, and approves a pull request with no word. The next poll asks for the issue, searches once, asks for the pull request, and brings both in. `bo` answers "please do" on the issue, and the planner is told of his comment.
- **Edge case 1.** The issue ann commented on is closed and `sync.issues.state` is `open`. It is asked for once and not taken. If it opens again, it comes in with her next comment on it, or when the comments are next read whole.
- **Edge case 2.** `bo` comments on an issue ann has no part in. Nothing is asked for.

### A change to a mirrored issue goes to the remote first

**The user's change to a mirrored issue's title, body, milestone, state or [status](ISSUES.md#an-issues-status) is written to the remote first, through the user's own `gh`, and recorded only once the remote took it.** It comes from the dashboard or the command line, and the event names the user. An agent's change to these is refused ([ISSUES.md](ISSUES.md#an-agent-writes-nothing-to-the-remote)). A change the remote will not take is refused with the reason, and the record is unchanged; one it could not take now, or that meets a change made on the remote, [is kept](#a-change-the-remote-did-not-take-yet-is-kept). With `sync.issues.direction = "bidirectional"` and `sync.issues.push = ["fields"]` ([CONFIG.md](CONFIG.md#sync)) the user's change to its labels, type, assignees or priority goes the same way; otherwise, as by default, it is refused and the refusal names what to set. The priority goes to [GitHub's issue field `Priority`](#the-priority-is-a-write-of-its-own).

```mermaid
flowchart LR
    C["The user changes an issue"] --> M{"Mirrored from the remote?"}
    M -->|no| L["Recorded only"]
    M -->|yes| W["Written to the remote first"]
    W -->|"taken"| R["Recorded as the remote now holds it"]
    W -->|"refused for good"| X["Refused with the reason; the record is unchanged"]
    W -->|"out of reach, or a conflict"| P["Kept as a pending change; the issue keeps the remote's value"]
```

- **Example 1.** The user closes a mirrored issue on the dashboard. It is closed on the remote, then in the record by an event that names the user. The next poll finds the record already says what the remote says and writes no event.
- **Example 2.** The planner retitles a mirrored issue. The call is refused and nothing is written; a title changed on the remote comes in with the next sync.
- **Example 3.** The user closes a local issue. It is recorded only; nothing is sent, also when the issue [waited to be posted](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind).
- **Edge case 1.** The account has no write access, or the issue is gone. The close is refused and says which, and the issue stays open in the record. When the network is down, `gh` is missing or not signed in, or the remote's rate limit is reached, the issue stays open too, but the close is kept and answered as `pending`.
- **Edge case 2.** The milestone named is not one the record holds from that remote. The change is refused before anything is sent: a milestone is made on the remote first.
- **Edge case 3.** Sync is off. Off stops the polls only, so a change to a mirrored issue is still written to the remote first. Under `sync.enabled = false` a change to its labels, type, assignees or priority is refused, naming that key, and the issue's repo when the repo sets it.
- **Edge case 4.** tmb itself moves an issue's status as a task starts or a pull request opens. The same path runs in the background, and a move the remote did not take is left out: it never holds up the work.
- **Edge case 5.** With `fields` in `sync.issues.push`, GitHub answers a change to the milestone, labels, type or assignees without an error but drops it, as it does for an account with no push access; the milestone whatever `sync.issues.push` holds. Every other field is compared with the answer too: a title, a body, a state or a status it does not hold as asked was not taken. The record takes what the remote answered, and the call says the remote did not take the change and what it holds. Links the same call carried are not written, and the call says so, of a status too. Of the title or the body the refusal says only that GitHub holds another one, as an agent can read the reason later; of a description GitHub holds empty it says that GitHub holds none. Of a field the answer leaves out nothing is recorded; [what becomes of the change](#an-answer-that-leaves-a-sent-field-out) goes by the field. A priority is told by the answer to [its own write](#the-priority-is-a-write-of-its-own), which names the value GitHub holds: when that is not the one asked for, the priority is refused with what GitHub holds and nothing of it is recorded, while the call's other fields GitHub took are recorded.
- **Edge case 6.** The user changes an issue whose row holds no `remote_updated_at`, so the record never read GitHub's values. tmb cannot tell whether they changed: each edited field whose value on GitHub is not the one asked for is a conflict, as below. The write reads that one issue, so no sync is needed first: the refusal shows GitHub's value with its token, and the change repeated with that token is made.

**A field is written only over the value the user was last shown.** Each edited field is compared with GitHub right before the write, a list or a body once it is [merged with GitHub's](#both-sides-changes-are-merged). The value shown is the one the record holds, the base, unless the user [answered a conflict](#a-change-the-remote-did-not-take-yet-is-kept) with its token: then it is the one that token stands for, whatever the record holds by then.

| GitHub's value now | What happens |
|---|---|
| The value shown | No conflict: the field is written, unless [the value is guarded](#the-guard-of-a-value) |
| The value asked for | Nothing to write; the record takes it |
| Neither | A conflict: nothing of the call is sent, not even its other fields, and every field is kept as a pending change |

#### Both sides' changes are merged

**Changes on both sides that do not touch each other all stand. The user is asked where both sides changed one value differently, or touching lines and not by ticks alone, and where a send got no answer and GitHub does not hold what they ask for.** Right before the comparison, tmb merges the user's edit with GitHub's value in a [three-way merge](https://git-scm.com/docs/git-merge-file), as Git does. Its three values are the base the edit was made over, the edit, and what GitHub holds now. The merged value is then the one asked for, and GitHub's its base, in the pending change too. This holds for an edit made at once, one a later sync sends, and one that waits for the user's answer while GitHub's value changes again.

| The field | What is merged | A conflict |
|---|---|---|
| Labels, assignees | GitHub's list, with the names the user added and without those they took off, whatever the letter case | Never by itself |
| Body | Line by line, as `git merge-file` does, without its attribution line and whatever its line endings. In an issue of the user's, only with GitHub's text that [the user made](#an-edit-that-meets-a-change-of-the-users-own), or that only ticks checkboxes | Where both changed one block of lines differently, as said of neighbouring lines below |
| Title, state with its status, type, priority, milestone | One value, so nothing | Where both changed it to different values |

- **Neighbouring lines.** Git calls two edits that touch each other one conflict. Where each side only ticked or unticked checkboxes in such a block, tmb merges it line by line, so two neighbouring ticks both stand. Any other such block is in conflict as a whole, also where each side reworded another line of it.
- **What a body in conflict asks.** The user's side is the merged text: their own version of each block in conflict, and GitHub's edits everywhere else. That one text is shown, kept, and sent when they keep theirs. In an issue of the user's that somebody else edited, it is their own text alone, with none of the other's words.
- **Whose issue the examples are on.** Those here in which `ann` rewords a body are on an issue somebody else opened. On the user's own, her edit is [asked about whole](#an-edit-that-meets-a-change-of-the-users-own).
- **No side wins by time.** An edit made before or after GitHub's change is merged or asked about all the same.
- **Example, different labels.** Over `bug`, the user adds `ui` and `ann` adds `api` on GitHub. `bug, api, ui` is sent.
- **Example, assignees.** Over `ann, bob`, the user adds `cy` and GitHub's list loses `ann`. `bob, cy` is sent.
- **Example, two ticks.** The user ticks the first item of a checklist and `ann` the second, on the next line. Both ticks are sent.
- **Example, the same line.** Both reword the first line, and `ann` also adds a last one. The user is asked, and theirs holds their first line and her last one.
- **Example, a title.** `ann` retitles an issue "Export as CSV" and the user "CSV export". The user is asked. Had both written "CSV export", nothing would be asked or sent.
- **Example, offline.** The user adds a label and retitles the issue at 10:00 with no network, and `ann` retitles it at 11:00. The next sync sends the label, and asks about the title.
- **What is not merged** is asked about whole: a list or a body whose base the record never read, a body where git does not run, and a body that may hold an older edit of the user's whose send got no answer. That last one is still merged where GitHub holds exactly what that edit asked for, or exactly what it replaced; else theirs is their newest text alone, with only what GitHub changes after the question merged in, so keeping it also drops what somebody changed elsewhere in the body before, and the question shows both texts. A value that is [guarded](#the-guard-of-a-value) is merged, and asked about all the same unless GitHub holds it as asked.

**An edit is merged from the value it was made over, and the user's own lost sends are no change of somebody else's.** This one rule gives the base for an edit, a sync's send, an answer, and an edit made while another is being sent.

| The edit | Its base |
|---|---|
| Has no token | The value the record held when it was made, also once an older `base` it names was merged with that value. Where that merge is in conflict, the `base`, or, where that is the user's own change, the value the change replaced |
| Has a token | The value of GitHub's which that token was shown for, found in the history of the issue's changes, also once GitHub's value or the change that waits has moved on |
| Was made while another edit of the value was being sent, which landed | The same, merged with what that send found on GitHub; it then replaces what that send left |

- **What is taken out of GitHub's value first.** While the value is [guarded](#the-guard-of-a-value), it may hold older edits of the user's whose sends got no answer. Those that the edit's base does not show are taken out, the newest first, so what the user no longer asks for does not come back as GitHub's. Of a list only their names are, and whatever else is on GitHub stays; a body is [merged only where it is exact, or asked about whole](#both-sides-changes-are-merged).
- **Only a lost send leaves a doubt.** Once a conflict was shown and no send is in doubt, an edit whose merge is what GitHub holds is made, with nothing to ask.
- **Example, a lost send.** Over `a`, the user adds `b`, GitHub takes it and the answer is lost; `ann` adds `x`. The user sets `a, c`, is asked, and keeps theirs, `a, x, c`. While that is being sent they set `a`. The next sync sends `a, x`.
- **Example, an older token.** Both reword the first line and the user is asked. `ann` adds a last line, and a sync reads it. The user answers from a dialog opened before, with the token it showed. They are asked again, and theirs holds their first line and her last one.
- **An edit can name the older value it was typed over,** as one from a page that stayed open while the issue changed. `issue_update` takes `base`, an object with any of `body`, `labels` and `assignees`. Each named value is the base of a first merge, with what the record holds now as the other side.

  | That merge | A mirrored issue | A local issue |
  |---|---|---|
  | No conflict | The merged value is the edit, made over the record's value; from there every rule here holds as for an edit with no `base` | It is recorded |
  | Both changed the same lines of the body, or git does not run | The text as typed is kept over the base given, or, where that is the user's own change, over the value the change replaced, so what it asked for is not lost. The comparison with GitHub then asks: at once, or at the next sync for an edit made offline | Refused with `field`, `mine`, `theirs` and `changedAt` in `conflicts`, no `token`, and `changedBy` null. Nothing is written. To keep their own text, the user sends the one shown as `mine`, with `base` set to the one shown as `theirs` |

  - **Example, merged.** The user opens a description. An agent rewords its last line, and the user then saves a new first line. Both lines stand. With no `base`, the last line would be set back.
  - **Example, a label.** The page shows `bug`, and a sync brings in `api`. The user picks `ui`. With the base `bug`, `bug, api, ui` is sent.
  - **Example, the same line.** The user and `ann` both reword the first line, and a sync reads hers before the user saves. The user is asked, as if no sync had come between.
  - **Edge case.** The base is the record's value: the edit is as one with no `base`. The merge changes nothing of the record's value: that value is set again, which [takes back a change that waits](#a-change-the-remote-did-not-take-yet-is-kept).
  - **The base is the user's own change** when it is a value that change held at any time, as it was typed or as a merge left it. This holds while the change waits, is in conflict or is being sent, and once it landed or a newer edit took its place. What the record has not shown of that change is first put on the record's value, so it stands in the new edit too. Several changes may have held the value; the newest counts. A change taken back or refused is not the user's wish any more, so what only it asked for is left out. Any other base leaves a waiting change out, as an edit with no `base` does: the new edit takes its place.
  - **The dashboard's issue form** gives the body it opened on as the base, which is the user's own waiting edit where there is one. An edit in which every field names its base is taken over an issue that moved on since the page read it. One that also sets a title or a milestone, which have no base, is refused where that value changed elsewhere, and nothing of it is written. The form's body never takes the place of another waiting body unasked: where one waits that is neither the text the form opened on nor the one being saved, the page sends nothing and asks which to keep. Its check is of its own read, right before the send. Where the page asks so, or a local issue's body is refused, the form keeps what was typed until the user answers, and the title and the milestone of that save go with either answer.
  - **How the typed value is known.** The events of a pending change hold each value it had and the value it replaced. The first is the edit as typed, over the base given. The value it is kept over and the merged value follow, where they are others, in the same transaction.
  - **What the record showed since and lacks now** was changed on purpose and stays so, with one exception: the user's own newer edit took it out and was typed over a value without it, as one from another old page. Then it is put back, as an edit with no `base` would. Each name of a list is judged by itself, a body's change as a whole.
  - **Example, typed on.** GitHub and the record hold `ann, bo`, and the page still shows `ann`. The user adds `me1`, then `me2` with the base `ann, me1`. `ann, bo, me1, me2` is sent, also where the first edit is still being sent.
  - **Example, taken off since.** `me1` landed and was recorded, and `ann` then takes it off. The page still shows `ann, me1`, and the user adds `me2`. `me1` stays off.
  - **Edge case.** The value changes between the merge and the write. A local issue's edit is merged again; a mirrored issue's is merged with GitHub's value as ever.
  - **Refused, with nothing written:** an agent's `base`; one of a field with no new value in the call, or of any other field; and one beside the token of `replace_remote` for that field, which names its base already.
  - **Limit.** Where the base shows something of GitHub's that the record does not hold, as something taken off and set again there since, and the user's edit undoes it, the record's value says so already. That part of the edit is not made, and the next sync shows it still there. The mirror case is the same: the user adds a name that the record holds and GitHub has lost since, and the add is not made.
  - **Limit.** A base that is neither a value the record held nor one a change of the user's held reads as changed back by the record. What only such a base holds is left out.
  - **Limit.** Only the change that held the base is looked at, not the older changes it was typed over. Once the record showed one of those and the user's own edit from another old page took it out, it stays out.
  - **Limit.** A body's change is one whole. Where a part of it was changed on purpose and the user's own edit from another old page took out the rest, both parts come back or neither does. An edit of the user's from an old page can so bring back what they took off themselves, as one with no `base` does.
- **A token no conflict showed** names no base, so an edit of a list or a body with one is refused, nothing is sent, and the change that waits stays as it was.
- **Limit.** A name somebody sets, or a whole body, that is just what the user's own older edit asked for, whose send got no answer, cannot be told from that edit and may be replaced.
- **Limit.** Where both sides inserted or deleted beside the same lines, or GitHub already holds the edit from a send that got no answer, the merged text a question shows can hold a line twice, or lack a removal. The question shows it before anything is sent.
- **Limit.** A paragraph one side adds right after one the other side replaced or deleted is no conflict: both edits stand, and nothing is asked. Where the other side also added one there, neither side chose the order. Example: the user adds a paragraph on tests after the last step, and `ann` deletes that step and adds one on release. The body then holds hers first and the user's after it. Two paragraphs added at one place with nothing else changed there are a conflict, and the user is asked.
- **Limit.** Git reads lines moved within a body as removed in one place and added in another. Where the user deletes a paragraph that somebody moved, it stays at its new place, and nothing is asked.
- **Limit.** GitHub takes a body whole. A person or a tool that writes back a whole body read earlier undoes what landed in between, the user's edit too. tmb reads that as their change, and asks nothing.
- **A label group's `at_most`, where each side adds another label of a group that allows one,** is checked before anything is sent, on the labels as the record knows them. An edit with a `base` is merged with the record's labels first and checked after.
  - **The record has read the other label.** An edit with a `base` holds both labels, so it is refused and nothing is written. One with no `base` replaces the record's labels, so it holds the user's alone and is sent.
  - **Limit. The record has not read it yet.** The check sees the user's label alone. The merge with GitHub's value then adds the other, the issue carries both, and the next edit that leaves both is refused.
- **Limit.** Of two overlapping calls, the older may record the value it read before the newer one's write, until the next sync. An edit made over that value does not take off what the newer one added.

**The comparison, the answers and what they leave open:**

- **What counts as the same.** Labels, assignees, a type and a priority compare whatever their letter case, a list whatever its order, a milestone by GitHub's id, a body without its attribution line and whatever its line endings and trailing white space. Labels are sent as a whole list, merged with the one GitHub held right before the write. **A state and its status are one value:** a change of either alone is a change of both, a conflict shows both, one token stands for both, and they are sent and settled together.
- **Names GitHub may not know as given.** Two behaviours of GitHub are not confirmed, as its documentation, read on 2026-12-25, says nothing of either, and tmb is right whichever holds. No write was made to find out.
  - **A type in another letter case.** ["Update an issue"](https://docs.github.com/en/rest/issues/issues#update-an-issue) takes the type by its name and does not say whether the case counts, nor do the pages of [issue types](https://docs.github.com/en/rest/orgs/issue-types). [GraphQL](https://docs.github.com/en/graphql/reference/issues) takes a type by its id (`issueTypeId`). tmb sends the name as the user gave it, and the record takes the name in GitHub's answer. Where GitHub refuses the name, the change is refused with GitHub's reason.
  - **A label the repository lacks.** Neither "Update an issue" nor the pages of [labels](https://docs.github.com/en/rest/issues/labels) say whether a write creates it, and GraphQL takes labels by id (`labelIds`). tmb compares the labels in the answer with those sent: a label GitHub made is recorded, and one it dropped or refused is told as not taken.
- **The refusal shows the conflict.** It names each field with both values, a long body by its first line and length, when GitHub's changed and by which login, that the change is kept until it is answered, and how to answer it either way. The dashboard's 409 answer carries the same as `conflicts`: `field`, `mine`, `theirs`, `changedAt`, `changedBy` and `token`, and the change as it is kept as `pending`. The time and the login are those of the newest timeline event that sets the field, the time of a priority's moved back by [its event's delay](#events). A state's event counts only when the state is not the one the edit was to replace, or, where GitHub holds that value again after a send whose answer was lost, not the one asked for. For a body or a type, for a status changed without its state, though someone closed or reopened the issue earlier, or when the timeline names none or cannot be read, the time is the issue's `updated_at` and the login is null.
- **Keeping one's own.** The same change with `replace_remote`, a map of each field to its token, replaces the value shown; a state's token goes under `state` or `status`. GitHub's value must be the one the token stands for, whatever a sync brought into the record since: otherwise nothing is sent and the new value is shown with its own token. Where GitHub already holds the value asked for there is nothing to write.
- **An edit with no token, once a conflict over the value was shown,** is not written over another value, whatever GitHub holds, as [the value is guarded](#the-guard-of-a-value). Where GitHub holds it already, once merged, it is made.
- **Keeping GitHub's.** `take_remote`, a list of fields, drops the user's pending change of each and asks GitHub nothing.
- **What else changed on GitHub still comes in.** The row's `remote_updated_at` moves with the write only when the record had read everything before it; otherwise the next sync takes the issue as changed.
- **Example, no conflict.** `ann` retitles an issue on GitHub. Before the next sync the user adds the label `bug` in tmb. The labels on GitHub are still the record's, so the label is written, and the next sync brings in the title.
- **Example, a conflict.** `ann` retitles an issue "Export as CSV" on GitHub, and the user retitles it "CSV export" in tmb. Nothing is sent. The refusal says `yours is "CSV export"; GitHub's is "Export as CSV"`, when it changed and that `ann` changed it.
- **Example, one's own kept.** The user repeats that change with the token of "Export as CSV", and GitHub's title becomes "CSV export". Had `ann` changed the title again in between, the user would be shown her newer title instead.
- **What can still be lost.** GitHub offers no conditional write for an issue, so a change made there in the moment between tmb's read and its write is replaced unseen. tmb's own close of a done issue has the same moment: it sends nothing for an issue GitHub shows closed, so the reason the user closed it with stays, but a close as not planned that lands after that read is followed by tmb's, which sends the state and no reason. No request of tmb's comes between the two.

- **A comment.** A note or a decision stays local on every issue, unless [`sync.issues.push` names its kind](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind). To comment on a mirrored issue otherwise, comment on the remote; the syncer brings the comment into the record.

#### The priority is a write of its own

**A mirrored issue's priority is GitHub's issue field named `Priority`, whose value has a request of its own, sent after the call's other fields.** Every field is compared before the first of the two writes, so a conflict on any holds back both.

| The change | What tmb sends |
|---|---|
| A new priority | `POST /repos/{owner}/{repo}/issues/{number}/issue-field-values` with that field's id and the option's name alone |
| `""` | `DELETE` of that one field's value |
| The one the issue shows, where GitHub's was another at the last read, as of one set in tmb before the issue was mirrored | The same as for a new one |

No other issue field is ever written: tmb uses neither `PUT` nor the list "Update an issue" takes, since both replace every field's value.

- **The field and its options** are read from `GET /orgs/{owner}/issue-fields`, and only when a new priority is about to be sent. That needs the token scope `read:org`. An option matches by name in any letter case.
- **What is missing is named.** A personal repo has no issue fields, and an organization may have no field `Priority` or no such option. The change is refused with what is missing, and with the options there are; nothing of the call is sent, and tmb makes no field and no option.
- **When only the first write is taken**, the record holds what GitHub took. A priority GitHub could not take then waits as [a pending change](#a-change-the-remote-did-not-take-yet-is-kept); one it refuses for good is refused, and the refusal names the fields that were made.
- **Beside a new body, tmb reads the issue once more after it.** The answer to the second write names no update time, and [the close of a done issue](ISSUES.md#closing-an-issue) goes only by the newest one. Where that read shows a change that is not tmb's, the time stays the one before it, and the close waits for the next sync.
- **Example.** The user retitles an issue and sets it to `low` in one call, and the network drops after the title. The answer has the title in `changed` and the priority in `pending`, and the next sync sends the priority alone.
- **Edge case.** The answer to the second write is lost after GitHub took it. The priority waits, and the next sync finds GitHub holds it and writes nothing. Had someone changed it back meanwhile, [the user is asked](#the-guard-of-a-value) and it is not sent again.

### A change the remote did not take yet is kept

**A change of the user's to a mirrored issue is a [`pending_changes`](#pending_changes) row from before the remote is asked until it is settled, one row per edit and value.** A state with its status is one value, kept under the field `state`. The issue's own row keeps the remote's value until the remote took the change, so nothing shows the change as done. issue_update, issue_get, issue_list and the dashboard's issue read give what is left to be sent or answered as `pending`, one row a value, and leave out an edit that is on its way: `id`, `field`, `value`, `base`, `state`, `why`, `askedAt` and, in a conflict, `theirs`, `theirsChangedAt`, `theirsChangedBy` and `token`, and `inDoubt` while the answer to a send of it is missing. On an issue whose [text is withheld](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it) a change to the title or the body shows an agent no `value`, `base` or `theirs`.

| What the remote answers | What becomes of the change |
|---|---|
| That it took the change | `applied`, and the field is in `changed` |
| Nothing, or that it cannot now: no network, no `gh`, no sign-in, a rate limit, a 5xx, an answer that cannot be read | Kept as `waiting`; the call answers with `pending`, not with the field in `changed` |
| Another value than the one the record last read | Kept as `conflict`, and the call is refused with both values. The call's other fields are kept as `waiting` |
| A part of the value: the state without its status, or some names of a list | Refused, and the row is `applied_in_part` with what the remote holds, which the refusal says too. [Every older change of the value is over](#when-an-older-change-of-a-value-ends) |
| A refusal that trying again would not change: no write access, gone, a value it does not take; or an answer that shows it took nothing | Refused, and the row is `refused` with the reason. An earlier change of the value that waited, or was in conflict, is again the one that counts |
| An answer that leaves the field out | Kept as `waiting`, or refused, [by the field](#an-answer-that-leaves-a-sent-field-out) |

**The user is shown what waits in three places outside the issue itself.**

- **`tmb sync pending`** lists every one of them across issues, and on a terminal asks the user about each ([README](../reference/README.md)). An answer is the issue_update described here, with the tokens of the values shown. With no terminal, or with `--json`, it changes nothing. It asks about [others' edits of the user's texts](#the-user-answers-somebody-elses-edit) first.
- **The session start and the news before a turn.** Each session start says how many changes wait for the user's answer, how many wait for GitHub, and the command; a turn says it only once one began to wait that this session was not told of. A change an earlier build of tmb let give way to GitHub's newer one, as `superseded`, is named with its field and issue. So is [an edit of the user's text by somebody else](#the-user-answers-somebody-elses-edit) that opened, by who edited which text of what and its link, never by the new text, which is data, and so is [a tick](#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation) once it alone holds a close back; a session start counts those that wait and names the first three of each. For example, `"ann" edited the title of <issue>`. An edit in conflict with a change of the user's is told as that conflict only. All of them reach the sessions [the rules](COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it) pick by the issue or pull request, once each, as [deliveries](#deliveries); a change that is only on its way, or was settled otherwise, gets none. No build writes that state any more. The planner asks the user, and cannot answer itself.
- **`tmb doctor`** warns of a change that waited more than a day, or whose issue is gone.

**On the dashboard, an edit, a close or a reopen that was kept answers 409**, not 200: the message says that the change is kept, not made, and why, and what else of the same call was done, and `pending` holds the kept rows.

**What a row holds from its first moment.** Once an edit passed the checks made before GitHub is asked, one transaction writes a row for each value: the value, the `base` it replaces, when it was asked for, the state `sending`, and in `sending_until` the mark of the call that sends it. Every rule below holds for it from then on. No sync takes it while the mark lasts, two minutes that begin anew right before each write; the end of the call says what became of it. An agent's write and tmb's own make no row.

**The newest row of a value is the one that counts.** Only it is sent, and [the older ones](#when-an-older-change-of-a-value-ends) end with it or count again.

| State | Who moves it | To | When |
|---|---|---|---|
| `sending` | The call that made it | `applied`, `waiting`, `conflict`, `refused` or `applied_in_part` | The call ends: the remote took it, could not take it now, holds another value, took none of it for good, or took only a part |
| `sending` | A newer edit | `discarded` | The newer one landed, whole or in part, waits or is in conflict |
| `discarded`, as replaced | The call or the sync that sent it | `applied` or `applied_in_part` | Its own send landed after all, whole or in part. No other settled row changes |
| `sending` | A sync | `waiting` | The mark ran out, as the run was killed |
| `waiting` | A sync | `applied` or `conflict` | It sent the change, or found what GitHub holds |
| `conflict` | A sync | `conflict` | GitHub's value changed again, which it shows in `theirs` |
| `waiting`, `conflict` | The user | `discarded` | They keep GitHub's value, or a newer edit or an answer of theirs landed, whole or in part, waits or is in conflict |

#### When an older change of a value ends

**A row ends by what GitHub did with it, and the older rows of its value end once GitHub took any part of it.** They are then `discarded` with "the Human asked for another value later", and no sync sends one.

| What becomes of the newer change | The older one |
|---|---|
| On its way | Stays beneath it, also one that ends out of reach, or in conflict, meanwhile |
| Taken whole | Over |
| Taken in part | Over, and the refusal says so |
| Kept, as `waiting` or `conflict` | Over, as the newer one takes its place and only the user gives it up |
| Refused for good, or GitHub took nothing of it | Counts again, as it is by then |

- **What is a part.** GitHub took a part when the write changed the value it holds. It also counts when GitHub holds a part of what was asked for from before the write, and the older change would undo that: the user asked for it last, whoever set it. A list's parts are its names, and a state with its status has those two.
- **Example, the close taken without its status.** The user sets an issue to In progress with no network, which waits. Back online they close it as done, and GitHub, as for an account without triage access, takes the closed state and drops the status. The refusal says that GitHub holds the issue closed and which status, and "Your earlier change to its state, status is over and no sync sends it: you asked for another value later, and GitHub holds a part of that one". The next sync does not reopen the issue.
- **Example, one name of two.** The assignees `ann, bob` wait, and the user then asks for `cy, ghost`, of which GitHub takes `cy`. The older list is over.
- **Example, nothing taken.** The labels `bug, ui` wait over `bug`, and the user then asks for `bug, api`, which GitHub drops. It still holds `bug`, which the older change keeps too, so that one counts again and the next sync sends it.
- **Example, held already.** A close waits, and the user then sets In review, which GitHub drops while the issue is open. "Open" is a part of that later edit, and the close would undo it, so the close is over.
- **Example, both came to nothing.** "First" cannot reach GitHub while "Second" is on its way, so it waits beneath it. GitHub refuses "Second" for good, and the next sync sends "First".
- **An answer to a conflict taken in part** ends the conflict the same way. One a sync sent stays a conflict that says what GitHub holds, and no longer has the value and the token from before the write.
- **Edge case.** GitHub's answer leaves the field out, so it is not known whether it took anything. Whether the older change is over or counts again [goes by the field](#an-answer-that-leaves-a-sent-field-out).
- **Edge case.** A send lands after a newer edit began to wait. Its row is `applied`, as it was made, and the newer one still waits.

**The states say how a change ended, and `why` only words it for a person.** tmb's automatic close respects a wish of the user's that the issue stays open: a reopening, or a state or a status named after the merge, by [the rule on closing an issue](ISSUES.md#closing-an-issue):

| Such a wish is | It holds the close back |
|---|---|
| `sending`, `waiting`, `conflict`, `applied`, `applied_in_part`, `refused` | Yes: the user asked for it, whatever GitHub did with it |
| `discarded`, as replaced | Yes, a reopening too that a later status took the place of; no longer once they take that one back, which ends a replaced wish to close as well |
| `discarded`, as taken back, or `superseded`, which only earlier builds wrote | No: they gave it up, or GitHub's change stood |

A wish to close holds nothing back, whatever became of it, and ends the ones before it. Once no wish holds an issue open any more, the next sync closes it.

- **Edge case.** A call names the state the issue shows already, with a new body, while one waits, while the issue's outcomes are settled, or while a close of tmb's own is under way or failed. That state is no change to send, so its row is `applied` from the start, and it holds the close back as any other does. At any other time no row is written.

**The next sync sends what waits.** After it read a repo's issues, under the same claim that keeps two polls apart, it sends each `waiting` row through the same writer, compared with the row's own base, and records what the remote then holds as the user's change.

```mermaid
stateDiagram-v2
    [*] --> sending: the user asks for it
    sending --> applied: the remote took it, or holds it already
    sending --> waiting: the remote is out of reach, or the run was killed
    sending --> conflict: the remote holds another value
    sending --> refused: the remote takes none of it, for good
    sending --> applied_in_part: the remote takes only a part
    sending --> discarded: a newer edit takes its place
    discarded --> applied: replaced while its own send was on its way, which landed
    discarded --> applied_in_part: the same, and the remote took only a part
    waiting --> applied: the remote took it, or holds it already
    waiting --> conflict: both sides changed the same, the value is guarded, the remote refuses it for good, or a new issue owes it and issues left the setting
    waiting --> discarded: the user takes it back, or a newer edit takes its place
    conflict --> discarded: the user keeps the remote's value, or their answer takes its place
```

- **Example, waiting then applied.** The user retitles an issue "CSV export" on a train with no network. The call answers `pending` with the title and why, and the issue still shows "Export". The next sync that reaches GitHub sends the title once, and the row is `applied`.
- **Example, conflict.** The user retitles an issue with no network, and `ann` retitles it on GitHub, before or after. The next sync finds that both changed the title: nothing is sent, and the row waits as `conflict` with both titles. The user sends the title again with `replace_remote`, which is a new row that is `applied` and takes its place, or passes `take_remote ["title"]` and it is `discarded`.
- **Only what may be sent is sent.** The settings in force are read right before the write. A change to labels, type, assignees or priority waits while `sync.issues.direction` or `sync.issues.push` does not send it, and any change waits while the issue's repo has sync off; `why` names the setting. A waiting title, body, state, status or milestone is sent whatever the direction, as a live edit is. A close waits while a task on the issue is not finished. A poll the two-minute floor holds, one of a repo with sync off, and the listener's partial poll send nothing.
- **One issue holds back no other.** Where GitHub's answers for one issue cannot be used, as a list whose pages never end (tmb reads 100 at most), its changes wait and say why, and the sync goes on with the next issue. Only a cause that holds for all of them ends the sync's sending: no network, no `gh`, no sign-in or a rate limit.
- **An edit made while another of the value is on its way waits.** That is the one rule for an edit made during a send, a sync's or an edit's own, and in the two minutes after a run that was killed in one: what GitHub holds may be that send's own value, so nobody is asked about it, and a later sync sends the edit. A list or a body GitHub holds as asked just then waits too, as the send is about to replace it. Beside an edit that is only reading the issue, the newer one is sent at once and the older called off. An older edit that did not land waits beneath the newer while that is on its way, and is not kept once the newer landed or waits; its answer then says so: "Your change to its title is not kept: another change of yours to it was made while this one was on its way, and takes its place". Taking a change back with `take_remote` is refused while it is on its way. Setting the value back to the one the issue shows is an edit like any other then: it waits, and no sync sends it, or takes it for made, before the send is over.
  - **Example.** The user sets the title "Old" to "New" and, while that is being sent, back to "Old". "Old" waits. "New" lands, and the next sync sets "Old" with no question; had GitHub refused "New", it would find "Old" there and send nothing.
  - **Example.** The user saves the title "First" in one tab and, while it is being sent, "Second" in another. "Second" waits. "First" lands or is refused, and the next sync sends "Second" with no question. The same where "Second" could not be read or sent at all.
  - **Edge case.** The answer to "First" is lost, or its run is killed. "Second" still waits, but the value is [guarded](#the-guard-of-a-value), so the next sync shows the user what GitHub holds before "Second" replaces it.
  - **Edge case.** A change "Kept" waits, and "First" and then "Second" are both refused for good. "Kept" is as it was, and the next sync sends it.
  - **Edge case.** A run is killed before it sent anything. The first sync after its two minutes sends the edit, as one that waits.
- **A value tmb itself wrote is not somebody else's change.** When a write of tmb's lands on a field for which a change waits or is on its way, that change takes the value now held as the one it is to replace, also where GitHub took the write only in part. It does in two cases: the user asked for it after the change that write sent, whatever the issue in tmb showed then, as after an answer to a conflict no sync has read; or the value it was to replace until then is the one the write replaced. A list or a body asked for later is first merged with what that write found on GitHub, [by the rule for its base](#both-sides-changes-are-merged), so what the write merged in stays. It holds for the user's direct edit, a status move, the close of a done issue and a sync's own send. Otherwise somebody else changed the field in between, and the change is compared as ever. A change in conflict stays one.
  - **Example.** Over the label `a`, the user adds `b`, and `ann` has added `x` on GitHub. While `a, x, b` is being sent, the user sets the labels to `a, c`. The next sync sends `a, x, c`; had they set them back to `a`, it would send `a, x`.
  - **Example.** A close waits over "open, todo". A task starts, and tmb sets In progress on GitHub over that Todo, so the close now replaces "open, in progress". Once the task is done, the next sync closes the issue. Had `ann` set Backlog before tmb's move, the move would have replaced her value, and the user is asked about the close.
  - **Limit.** It takes GitHub's answer. A status move whose answer is lost, or that a sync reads on GitHub before that answer is recorded, looks like somebody's change, and the user is asked about the waiting change.
- **Sent once.** `sending_until` marks the row right before a sync's write too, so no other run sends it. Where that run died, the mark and the guard stay; the first sync after the mark ran out settles the row where GitHub holds the value, and else asks the user.
- **A lost answer is never settled by a guess.** The value stays [guarded](#the-guard-of-a-value), so the next sync finds GitHub holds it and settles the row, or asks the user. Each of a call's two writes is judged by itself. A refusal GitHub did give, such as a missing sign-in or a rate limit, leaves no doubt.
- **A conflict that waits follows GitHub.** A sync that reads a newer value of the field puts it in `theirs`, with its own `token`, and only that one answers it from then on.
- **An answer kept while GitHub is out of reach** waits with the value it is to replace. The next sync sends it only over that value; any other is a conflict again.
- **Edited or taken back.** A new edit of the field is a row of its own, with the value the record holds by then as its base. Setting the field to the value the issue shows, or `take_remote`, settles it as `discarded`, before anything else of the call is sent, so no process sends it from then on, whatever the call comes to. The answer says so in `dropped`, and so does every refusal of the call. When a send of it is in doubt, they add that GitHub may already hold it, and to look there when no sync will show it as sync is off. While a send of it is under way `take_remote` is refused and says so, and the value the issue shows is an edit that waits. Only the user does any of these. A change taken back or replaced while a sync reads the issue is not sent by that sync.
- **A state and its status go together,** as they are one value: a change of the status that GitHub makes itself when an issue is closed or reopened is taken in with the state.
- **Edge case.** The issue is gone from the remote, or the remote refuses the waiting change for good. The row becomes a `conflict` that says why, and no sync sends it again.
- **Edge case.** The issue moved to another repository. Nothing is sent there, and the row waits until tmb syncs the issue from where it is now.

#### An answer that leaves a sent field out

**An answer that does not name a field it was sent leaves open whether GitHub took the change, and the field decides what becomes of it.** Either way the value is [guarded](#the-guard-of-a-value), so the next sync settles a change that GitHub turns out to hold, and else asks the user before it sends one.

| The field left out | The user's edit | An older change of the value |
|---|---|---|
| Title, body, state, status, milestone | Kept as `waiting`, and so is every other field of that write | Over, as the newer one takes its place |
| Priority, by the answer to [its own write](#the-priority-is-a-write-of-its-own) | Kept as `waiting`; the call's other fields are recorded | Over, the same |
| Labels, assignees, type | Refused, and the row is `refused` and says that the answer leaves the field out | Counts again |

- **A change a sync sends** stays `waiting` in each group, as no call is there to refuse.
- **A status left out is no word on it,** and is not read as "the issue has none", which GitHub says with a null. The record keeps the status it holds, but where the state is another one it holds none, as GitHub moves the status with the state. When the read before a write leaves out the status of an issue that has one, nothing is sent, and the change of its state or status waits. A status GitHub never named, of an issue made in tmb that an older tmb published, is no status there where the answer leaves it out: a change of the state is sent. The record keeps that status until the state changes.
- **A type left out is no word on it either,** nor is a list of labels or assignees left out or null. When the read before a write leaves out one that the write names, nothing is sent and the change waits, also where it asks for no type or an empty list. Of a type the record read as none, a new one is sent all the same, as a server without types never names one.
- **Edge case.** The remote has no statuses, as an older GitHub Enterprise Server, so the read before the write names none either. A status sent there is refused, as a label is, and a state is written and compared by itself.

#### The guard of a value

**While a value of an issue is guarded, nothing writes it without the token of the value GitHub holds at that moment.** tmb never works out from times whether a send arrived. The guard is a [`remote_guards`](#remote_guards) row, one per issue and value, apart from the pending changes: replacing, taking back or settling a change never touches it. It holds for an edit, the same edit again, another value, an answer on the terminal or the dashboard, and a sync. One check reads it for all of them, right before the write, in the transaction that sets it for the send.

| When | The guard |
|---|---|
| Right before a write of the value is sent | Set |
| No answer says what became of the write: a killed run, a timeout, a 5xx, an answer that cannot be read | Stays |
| A conflict over the value is shown | Set, or left as it is while a send of the value is under way |
| GitHub's answer to a write names the value | Goes |
| GitHub refuses the write | The one from before the write, or of a conflict shown meanwhile, if any, stands in its place |
| No live change of the value is left, and the record read the issue by a read that began after the guard's time, `set_at` | Goes, with that read or with the next edit |

**The guard's time says which reads count.** A read that began earlier may show the value from before the write, so it ends no guard, whenever it is folded.

| The guard is of | Its time |
|---|---|
| A send under way, or one whose run was killed | When the send's two minutes run out |
| A send that ended with no answer | When it ended |
| A conflict that was shown | When it was shown, or when the sync that read the value began |

| A guarded value on GitHub | What happens to a change of it |
|---|---|
| Is the one asked for | The change is made, and nothing is written |
| Is another, and its token was given | The change is written |
| Is another, while a send of the value is under way | It waits until that send is over, and nobody is asked |
| Is another, with no token or that of another value | A conflict that shows GitHub's value, and nothing is sent |

A value with no guard is written, merged or asked about by [the rules above](#both-sides-changes-are-merged).

- **Example, a lost answer.** The user sets the title to "New", GitHub takes it, and the answer is lost. `ann` sets it back to "Old". The user sets "New" again, or "New 2", or a sync comes to the waiting change: each time nothing is sent, and the user is shown "Old" with its token. Had `ann` done nothing, "New" would be settled as made.
- **Example, a conflict.** The user closes an issue as done, and is shown that `ann` set it to In review. She then sets it back to Todo, the value the record holds. The user closes it again with no token, or with the token of "open, in review": nothing is sent, and "open, todo" is shown with its own token, which closes it.
- **Example, an edit out of reach.** The user sets the title with no network. Nothing was sent, so there is no guard: the next sync sends the title once, with no question, unless `ann` changed it too.
- **Example, a sync during a send.** The user sets the title to "New". While the write is on its way, a sync in another process reads the issue and folds it. The answer is lost, and `ann` sets the title back to "Old". The sync began before the send ended, so the guard stands: the next sync sends nothing, and the user is asked.
- **Edge case.** A run is killed in the middle of a send. For the rest of its two minutes the write may still arrive, so [an edit made then waits](#a-change-the-remote-did-not-take-yet-is-kept). After that the value is shown, and its token sends the change.
- **Edge case.** This machine's clock is put back during a send or a sync. The guard may then stand longer than needed, and never ends early.
- **Limit.** A record rebuilt from its events alone, or restored from a copy older than the guard, does not know of a send in doubt. A value changed back on GitHub since such a send may then be written over with no question.
- **Edge case.** The send never arrived. tmb cannot tell, so the user is asked once, and the answer sends it.
- **Edge case.** The send of an answer is lost. Its token is spent, so GitHub's value is shown again, though it may read the same.
- **Edge case.** GitHub still shows the old value for a second or two after it took the write. The waiting change becomes a conflict, never a second send.
- **Edge case.** GitHub lists only issues that changed. A guard whose change was taken back stays until the issue is read again, so a later edit of that value may be asked about once more than needed.
- **tmb's own moves** of an issue's status, and its closes, are no edit of the user's and set no guard. A waiting change [replaces the value they set](#a-change-the-remote-did-not-take-yet-is-kept).

### A local issue, note or decision is posted when a setting names its kind

**While `sync.issues.push` names `issues`, `notes` or `decisions`, each one the user or an agent writes in tmb is posted on GitHub by the next sync, once, under the account gh is signed in as.** The setting is empty by default, so nothing written in tmb leaves the machine unasked ([CONFIG.md](CONFIG.md#sync) says what each value posts). A public repo shows a post to anyone at once, an agent's words included, and an `@name` in it notifies that person.

- **It is queued with the write.** The same transaction writes the issue or note and its row in [`pending_posts`](#pending_posts), so no ended process loses it, and the answer of `issue_create`, `issue_update` or `issue_note` says that it goes up at the next sync. Nothing looks through the record for more, so what was written before the setting named its kind stays local. When a caller could expect a post and none is queued, the answer says why. A queued post starts the background sync, by its usual shortest interval.
- **An issue that is not queued goes up only when the user edits it.** The user's own edit, on the dashboard, queues any open local issue, which goes up whole as it then stands, without its older notes. An agent's edit goes up only while the issue is still queued, waiting or refused. It queues no other, also not one that was queued before and was dropped, and its answer says why: agents assign issues and add checklists as a matter of routine, and that must not make a text public that was written while nothing was to be posted.
- **A sync posts after it read.** Only a poll that read the remote's lists whole, and is not asked to wait, posts: the issues first, then the notes and decisions of issues that are on GitHub. The settings are asked again for each one. The notes and decisions of one issue go up in the order they were written, so one whose send keeps failing holds back the later ones of its issue until it goes up. Between issues, those of which nothing was tried go first, then the one tried longest ago. Before the first post of a poll, tmb asks GitHub which login gh is signed in as; when GitHub does not answer that, nothing is posted, and the post says why it waits.
- **A kind taken out of the setting is dropped.** At the next sync, each post of that kind that waits or was refused is dropped, with why, and an issue takes its waiting notes and decisions with it. A write to such an issue, or a note on it, drops them at once, in its own transaction, so no text written while `issues` is out of the setting waits to be posted. A save on the dashboard's Sync card drops at once, in its own transaction, first what the setting already left out and then what the save takes out. For example, `notes` is taken out in `config.toml` by hand and turned on again on the card before a sync: the notes that waited are dropped, not posted. So nothing goes up months later because the kind is named again. The same holds when the direction is `pull` again.
- **Once issues leave the setting, no text of a new issue that is not on GitHub yet goes up without the user's answer.** Issues leave it when `issues` is taken out of `push`, `push` is emptied or the direction is `pull`. An issue being sent then, or whose answer was lost, may be on GitHub already. When it is, an edit made since the send, and what GitHub left out of the new issue, wait as [pending changes](#a-change-the-remote-did-not-take-yet-is-kept) for the user's answer, and say that issues left the setting. The same holds for such a change that already waited to be sent. Naming `issues` again does not send one that waits for the answer. The issue's waiting notes and decisions follow their own kind: once the issue is found on GitHub, they go up while `notes` or `decisions` is still named.
- **What only holds posts back drops nothing.** Sync switched off, for the project or for issues, an exempt repo, and another repo on the same remote that does not name the kind each hold the posts back, and each post says why. Once that is lifted, the next sync posts what was queued. That includes text written meanwhile to an issue that was already queued, as an issue goes up as it then stands. A new issue, note or decision written meanwhile is not queued: it stays in tmb, and such an issue goes up only when the user edits it.
- **An exempt repo posts nothing,** whatever the workspace's setting says, and takes no new issue.
- **An earlier note or decision that did not go up holds back the later ones of its issue.** After a send that failed, was refused access or lost its answer, the later ones wait, and say why. The earlier one goes first at the next try, or is found on GitHub first. Two do not hold back the later ones: one GitHub refused for its own text, which is not sent again by itself, and one whose kind another repo on the remote does not name.
- **Refused access is no word on the text.** When GitHub answers that the account may not post, that the repo is not found, or that posts came too quickly, the post waits with GitHub's words, and no other is tried in that poll; only where GitHub refuses access to open an issue are notes and decisions still tried. Each post held back this way says so, and the issue of the refused one is tried last from then on, so it holds back no other issue for good. A comment whose issue is locked holds back only that issue's comments. Only a refusal of the text or a field makes a post `refused`.
- **A local issue becomes the mirrored one.** It keeps its record id, its tasks, notes and links, and gets the remote's id and address. From then on it follows the [rules of a mirrored issue](#a-change-to-a-mirrored-issue-goes-to-the-remote-first), so an agent changes it on GitHub. Its links stay in the record alone.
- **What GitHub did not take waits.** A priority, a milestone GitHub does not have, a label it left out, and an edit made while the issue was being posted are kept as [pending changes](#a-change-the-remote-did-not-take-yet-is-kept), in the name of whoever asked for them.
- **A posted issue counts as tmb's own, whichever login sent it.** Its attribution line is no part of its text in the record, in a read and in an edit alike, also once the issue is transferred to another repository tmb reads.
- **A note or a decision becomes a comment** of its text and its attribution line; nothing marks a decision as one. Its row keeps its text, kind and writer, and takes the comment's id, address and times from GitHub, so the issue shows it where it was posted. Of the edits of the comment on GitHub, the record takes only [the user's own edit of it](#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it), since others who may edit there could change what a decision of the user says.

- **Example, an issue.** Under `push = ["issues", "decisions"]` the planner files an issue, a note and a decision on it, and starts a task. The next sync opens the issue on GitHub and posts the decision under it. The note stays in tmb, and the task is still on the same issue.
- **Example, an older issue.** `issues` is added to the setting while the project has 800 local issues. None goes up. An agent assigns one, and its answer says that it stays in tmb. The user edits its title on the dashboard, and the next sync posts it.
- **Example, access lost.** The token may not write to the repo, and five notes wait with GitHub's words. The access is given back, and the next sync posts all five.
- **Example, one post refused.** GitHub answers the first of three issues with "User is blocked" at every try. The first sync ends there, and the other two say what holds them back. The next sync opens those two, then tries the first again. The session start names the first until GitHub takes it.
- **Example, two notes.** GitHub answers the first of two notes on an issue with a server error. The second waits. A sync at least two minutes on does not find the first on GitHub, sends it again, and then posts the second.
- **Example, a note.** Under `push = ["notes"]` an agent writes a note on a mirrored issue. It is a comment there after the next sync. A note on a local issue stays local, as nothing puts that issue on GitHub.
- **Edge case, closed first.** A local issue closed before it is posted is not posted, nor are the notes and decisions that waited with it. When the user opens it again, the issue is queued, not those. When an agent does, it stays local, and the answer says why.
- **Edge case, a bare record id.** A text with one is [not sent](ISSUES.md#how-a-tool-names-an-issue). It is `refused` with the reason, as is one whose text GitHub refuses, and an edit of the issue queues it again. A note cannot be edited, so a refused one stays local and is written again.
- **Edge case, the issue is gone from GitHub.** A note or decision that waits for it is refused.
- **The planner is not told of tmb's own posts** as changes made outside the chat. A close made on GitHub before tmb recorded the post is told.
- **Edge case, a repo gains a remote.** Its older local issues stay local until the user edits one.
- **Edge case, named again before a sync.** A kind taken out and named again, with no sync and no write to the issue between, drops nothing, and its posts go up.
- **Edge case, written to after a lost send.** The answer to an issue's send never came, and the issue is written to while `issues` is out of the setting. When the issue turns out not to be on GitHub, it is dropped. When it is there, what was written since waits as a pending change for the user's answer. The user's own edit, once `issues` is named again and before the issue is found, lets all of it go up.
- **Edge case, the setting left after an edit.** The answer to an issue's send never came, the user edits its body, and then `push` is emptied. The next sync finds the issue on GitHub. The edit waits for the user's answer, and GitHub keeps the body that was sent. Whether issues left the setting is asked when the issue is found: when `issues` is named again by then, the edit goes up.
- **Limit.** An edit the new issue still owes GitHub is held back by a setting issues left, not by an exempt repo or by another repo on the remote that does not name `issues`: its title, body, milestone and state are then sent as [any change to a mirrored issue](#a-change-to-a-mirrored-issue-goes-to-the-remote-first).
- **Edge case, a renamed repo.** While tmb still reads the repo's old name, its posts wait and say so, until tmb is pointed at the new one.
- **What waits is told.** `tmb sync` counts the posts that wait or were refused, and `tmb sync pending` lists each with why. `tmb doctor` warns of a refused one and of one that waited more than a day, and the session start names the refused ones and those that wait as GitHub refuses access.

**A post whose answer never came is looked for before it is sent again.** Its row stays `sending`, also when tmb was ended in between. Each whole read that began after the send was over looks for an issue, or a comment on that issue, by the login gh was signed in as, made since the send began, with the same text. A comment is looked for on its issue at the address the issue has now. Found, it takes the local row, so the record holds one and not two. It is sent again only when a whole read that began at least two minutes after the send was over holds none. GitHub's list shows a new issue some seconds late, so an earlier read may find the post but never tells that it is missing. So that a later change to another issue does not hide it, each read takes in every issue changed since the send began, until one that began at least those two minutes after the send was over was read whole. Later reads start from the newest change seen again, also when the post stays `sending` for good. A read that goes on from one cut short starts from its own place instead.

- **Example.** GitHub opens the issue and the connection is lost. The next sync reads the new issue, knows its text and ties the local issue to it.
- **Example, listed late.** The answer is lost, and a sync 3 seconds later does not see the new issue. The post stays `sending`. The sync two minutes on sees it and ties the local issue to it. Had GitHub still not shown it, that sync would have opened the issue again.
- **Edge case, the issue's address no longer answers.** A lost note on it stays `sending` and says so, since sending it again could make a second comment.
- **Limit.** After a lost answer, a second one can appear when, before a read finds it:
    - somebody changes the text on GitHub or deletes the post;
    - the issue is moved to another repository;
    - the login is renamed;
    - GitHub's list still does not show the post two minutes after the send was over;
    - or a read is cut short after about 10,000 changed items and had passed the time of the send before the list showed the post.

  Nothing GitHub offers tells tmb that a request is a repeat.
- **Limit.** A comment on an issue that moved can end as one comment on GitHub and two in the record, when tmb reads the new repository before it learns of the move.
- **Limit.** A label removed on GitHub between a lost send and its first read is asked for again.
- **Limit.** A sign-in with no user, such as an app's token, has no login: the text and the time alone tell a lost post.

### An edit of the user's text is taken only when the user made it

**A text of the user's that changed on the remote comes into the record once GitHub says that only the user edited it; an edit of anybody else's is noted beside the record's text.** Who may edit an issue or a comment on GitHub is not only its author, and the issue itself does not say who did. The record's text is what agents work from, so another's words must not stand there as the user's.

The user's texts are the title and body of an issue by [the project's account](#a-mention-of-the-projects-account), the body of a comment by it, on an issue or a pull request, and the body of a note or a decision tmb posted. With no `account` set, the login `gh` is signed in as counts, where the sync knows it. With neither known, every edit is taken, and so are the edits of a pull request's own title and description. An item the record does not hold yet comes in with the text it has.

```mermaid
flowchart LR
    D["A text of the user's differs on the remote"] --> N["Noted as checking; the record keeps its text"]
    N --> A{"Who edited it since the record's text?"}
    A -->|"only the user"| T["taken: the row gets it, by an event with the editor and the time"]
    A -->|"somebody else, or not certain"| O["open: noted with the editors, and the user is asked"]
    A -->|"somebody else, who only ticked or unticked checkboxes, in no posted note or decision"| T
    A -->|"nobody: never edited"| G["gone"]
    A -->|"no answer"| N
    O -->|"the user takes the remote's"| T
    O -->|"the user keeps their own"| K["kept: due to be put back on the remote"]
    K -->|"the remote shows the user's text"| G
    K -->|"the remote shows yet another text"| N
```

It holds for every way in: a poll, a listener's event, an item read late and GitHub's answer to a change tmb sent. Of that answer, only the very text the user's change asked for is taken at once; any other in it is noted. One more GraphQL request asks for the versions, up to 100 items in each, and only in a poll that has such an edit, or in a change of the user's own whose read finds one. The states are in [ENUMS.md](../contributing/ENUMS.md#remote_editsstate--an-edit-on-the-remote-of-a-text-of-the-users), the rows in [`remote_edits`](#remote_edits).

- **Example 1: the user's own edit.** The user fixes a typo in their issue on GitHub. The next poll takes the text, by an event that names their login and carries GitHub's time.
- **Example 2: somebody else's.** Ann rewrites the user's issue on GitHub. The record keeps the user's text and its attribution, and one `open` row holds Ann's text, her login and the time. The issue's other fields, such as its labels, come in as ever.
- **Example 3: an edit under a later one by the user.** Ann adds a line, then the user fixes a typo below it before a poll ran. The text now on GitHub is the user's newest, but holds Ann's line too: the row is `open` and names both, the user last. Each place that asks says that the newest edit is the user's own, which keeping the record's text replaces too: "ann edited it at 10:02, then you at 10:15. The newest edit is your own: keeping yours replaces it too, with the text from before both".
- **Example 4: a posted decision.** The user edits the comment of a decision on GitHub, and the decision in the record gets the new text. When Ann edits it, or blanks it, the decision stands as the user made it, and a row is `open`. The record holds no comment without a text, so a blank can only be answered with `mine`, and one the user made themselves leaves the record's text as it is, until GitHub's time of the comment moves: a comment blank then is a new edit, and GitHub is asked again who made it.
- **Example 5: GitHub does not answer.** The request for the versions fails. The record keeps its text, the row stays `checking`, and the next poll asks again.
- **Edge case.** GitHub answers but does not say who, as when a version names no account, the versions left out hold the record's text, or an older server lacks the fields. Nobody else is proven and neither is the user: the row is `open`.
- **Edge case.** The text changes on GitHub again. The one row takes the newer text with a new token and is asked about again; an `open` one stays open meanwhile. When GitHub shows the record's text again, the row is `gone`.
- **Edge case.** The user changes a text in tmb that has such a row. Nothing is sent over the other's edit before the user answered it ([below](#an-edit-that-meets-a-change-of-the-users-own)), and changes to other fields go out.
- **Edge case.** The text settles [the last outcome](ISSUES.md#closing-an-issue). Only a text the record took closes the issue.

Three edits come in as the user's though somebody else, or an agent, made them:

- **One made before tmb first read the text.** The record had no text of the user's to keep. Example: Ann rewrites the user's issue, and only then is the project set up for sync. The issue comes in with Ann's text.
- **One an agent makes on the remote under one of the user's logins.** GitHub names the login alone, so it cannot tell the two apart. Example: the planner edits the issue's body with `gh`, signed in as the user. The next poll takes the text as the user's own. So the planner is told not to edit a text there while an edit of it is `open`.
- **One of the attribution line alone.** The text itself is the same, so it is taken unasked and no row is made. Example: Ann changes the line below a comment of the user's from "Posted by Claude" to "Posted by Codex". The record then names Codex too. A note or a decision tmb posted keeps what the record says of it.

### Somebody else's ticks are taken, and an outcome waits for a confirmation

**An edit by somebody else that only ticks or unticks checkboxes in an issue's body or an ordinary comment is taken unasked, and a required outcome it ticks closes no issue until the user or the planner confirms it.** Whoever may tick on GitHub is trusted for what the record shows, not for the close. Ticks alone means the same lines in the same order, each changed one an item of a list whose `[ ]` or `[x]` alone differs. With any other change of the text, or another attribution line, the whole edit asks as before. So do ticks alone in a posted note or decision: what the user decided changes only by their answer.

The row is `taken`, or `ticked` where somebody else, or nobody known, ticked a [required outcome](ISSUES.md#closing-an-issue) of an issue in it. The text comes in by an event that names the newest editor who is not the user.

**A tick is its ticker's.** The versions' texts say who ticked which outcome: the first version that shows it met since it was last unmet. One that the user ticked needs no confirmation, whoever else edited the text. Where the versions do not say, the outcome waits and names nobody.

- **What it holds back.** While the body shows an outcome as met whose newest tick is a `ticked` row's, no close of tmb's own goes out. Once the issue's work is merged and its outcomes are settled, the row's `why` says who ticked it and what it waits for, the planner is told, and the issue is under [Needs attention](ROLES.md#parallel-sessions).
- **The confirmation.** issue_get shows such ticks in `ticks_to_confirm`: the row's id and each outcome with who ticked it when. `issue_confirm_ticks` confirms them by that id, by the user, or by the planner once it checked the evidence itself, as ticking an outcome is the planner's work. An outcome that is not met is unticked on GitHub, as `issue_update` refuses an agent the body of a mirrored issue. `tmb sync pending` asks the user on a terminal. The row is then `taken`, and an issue nothing else keeps open closes.
- **None is needed** for an outcome that was unticked again, that a later text ticked, or that was reworded, nor for a comment's ticks, as they close nothing.

- **Example 1.** Ann ticks the last outcome of an issue whose work is merged. The record shows it ticked, by her. The issue stays open, and closes once the planner checked the outcome and confirmed it.
- **Example 2.** Ann ticks an outcome and corrects a word below it. The whole edit is `open`, and the user is asked.
- **Example 3.** Ann ticks a checkbox in the comment of the user's decision. The decision keeps its text, and the row is `open`.
- **Example 4.** Ann ticks an outcome, unticks it, and the user ticks it. The issue closes with no confirmation.
- **Example 5.** Between two polls Ann ticks one outcome and the user the other. One row is `ticked`, and only Ann's outcome waits for a confirmation, with her name.
- **Edge case.** Ann ticks one outcome and Bob another. The issue waits for both, each with its own name, whether one poll finds them or two.
- **Edge case.** GitHub does not say who ticked. The ticks are taken and wait for a confirmation, as by somebody else.

### The user answers somebody else's edit

**Each `open` row is a question to the user: GitHub's text, or their own.** issue_get shows it in `remote_edits`, with both texts, every edit since the text in force and when, those by the user's logins as `yours`, beside the rows that are answered and not on GitHub yet. `tmb sync pending` lists them across issues and asks on a terminal. The answer names the row, its token and whose text to keep, `remote` or `mine`, for many rows in one call of issue_answer_edits.

- **Where the user answers.** On the dashboard, the page of the issue or the pull request marks the text itself, "Edited by ann on GitHub", and its Compare button shows both texts with every editor and says what "Keep mine" does before it is pressed. A `kept` text is marked "GitHub shows another text". The issue's page also confirms [somebody else's ticks](#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation). With two or more edited issue titles open, the Issues page answers them together in one dialog. On a terminal it is `tmb sync pending`, and in chat the planner.
- **How it is asked.** The planner is [told of each edit that opened](#a-change-the-remote-did-not-take-yet-is-kept), shows the user both texts and asks. `tmb doctor` warns of one that waited more than a day.
- **Who works by the text meanwhile.** The answers of `task_start`, `task_brief` and `feature_brief` hold `openEdits`, one line for each issue they serve that has such an edit, also one that [meets a change of the user's own](#an-edit-that-meets-a-change-of-the-users-own). It says how many texts were edited and by whom, never the new text. Example: "Issue 01K…: 1 text was edited on GitHub by ann. The text in force stands until the user answers; issue_get shows both."
- **`remote`.** The record takes GitHub's text with its attribution, by an event that names the editor, as it takes an edit of the user's own. The row is `taken`. A text that settles [the last outcome](ISSUES.md#closing-an-issue) closes the issue.
- **`mine`.** The row is `kept`. Nobody is asked again until GitHub shows another text.
- **Each answer is settled by itself.** One refused holds back none of the others, and the result says what came of each. An answer is refused with the row as it stands when its token is for an older text, while GitHub is still to be asked who edited the newer one, and when [a change of the user's own](#an-edit-that-meets-a-change-of-the-users-own) waits on the same text, and while the user's text [is being put back](#a-text-the-user-kept-is-put-back-on-the-remote).
- **Only the user answers.** The planner may pass on an answer the user gave in chat, with the user's words in `said`, which the event keeps. Any other agent is refused, and so is the planner without `said`.

- **Example 1.** Ann retitled two of the user's issues. The user takes one title and keeps the other in one call: the first row is `taken`, the second `kept`.
- **Example 2.** Ann edits the text again after it was shown to the user. The answer with the old token does nothing, and its result holds the newer text and its token.
- **Edge case.** The user answers a `kept` row again. The answer counts anew: `remote` takes GitHub's text after all, and `mine` has a text that GitHub refused sent once more.

### A text the user kept is put back on the remote

**Where the sync direction is `bidirectional`, for the item's own repo and for the one that [decides for its remote](#repos-on-one-remote), the next poll puts a `kept` text back on GitHub, over the very text the user answered and no other.** It covers an issue's title and body, a comment on an issue or a pull request, a review comment, and a posted note or decision. The direction alone decides, not `sync.issues.push`: the user asked for this very text. After it took what is new and sent [the waiting changes](#a-change-the-remote-did-not-take-yet-is-kept), the poll reads the item right before the write:

| GitHub holds | What tmb does |
|---|---|
| The record's text | Sends nothing. The row is `gone` |
| The text the user answered, by its token | Sends the title or the body, with its attribution line. The row is `gone` once GitHub's answer shows the text |
| Another text | Sends nothing. The text is noted like any new edit, and the user is asked anew |

Where nothing is sent, the row stays `kept`, and its `why` says the reason, which every place that shows the row gives. No text goes out for a row the user did not answer.

- **Example 1.** Ann rewrote the user's comment and the user kept their own. The next poll reads Ann's text, replaces it and ends the row.
- **Example 2: the answer to the write is lost.** The row stays `kept`. The next poll reads the user's text on GitHub and ends the row, with no second write.
- **Example 3: under `pull`.** GitHub goes on showing Ann's text and the record the user's. Once the direction is `bidirectional`, the next poll sends it.
- **Example 4: GitHub refuses the write,** as the account may not edit there. It is not tried again until the user answers the row again or the direction was changed.
- **Edge case.** No network, a rate limit or a 5xx: the next poll that may ask tries again.
- **Edge case.** The user changes the title or body in tmb before the poll. That newer text replaces the one they answered, with no second question, and the row ends.
- **Edge case: the user changes it while the kept text is on its way.** The older text could land after the newer one, so the newer one waits as a [pending change](#a-change-the-remote-did-not-take-yet-is-kept) until that send is over, and a later sync sends it. `sending_until` on the row marks the send, and goes once GitHub answered or the send never left. A poll that died, or an answer that was lost, holds the text back only until that time, two minutes after the send began.

### An edit that meets a change of the user's own

**When a change of the user's own waits on a text that somebody else edited, the user is asked one question.** While GitHub is still to say who edited it, the change waits. Once the row is `open`, the change is in [`conflict`](#a-change-the-remote-did-not-take-yet-is-kept) with GitHub's text and every edit of it beside it, the user's own among them, and it takes the answers of any conflict; `remote_edits` leaves the row out. The two texts are never [merged](#both-sides-changes-are-merged), since a merge would send Ann's words as the user's.

**An edit no poll has seen is held to the same rule.** Each send of a title or a body reads the issue first. Where GitHub shows a text that is neither the record's nor the one asked for, tmb notes it and asks GitHub who made it, before anything is merged or sent:

| Who made it | What becomes of the change |
|---|---|
| Only the user | The record takes the text, and the change is merged with it and sent, with no question. A title is one value, so the user is asked where both changed it |
| Somebody else, who only ticked or unticked checkboxes | The same, and a required outcome they ticked [waits for a confirmation](#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation) |
| Somebody else, or not certain | The change is in conflict with the whole of GitHub's text, and nothing is sent |
| GitHub does not answer | The change waits, its `why` says so, and the next poll asks again |

- **Keeping their own** sends the change over the text shown, and the row is `gone`.
- **Keeping GitHub's** drops the change and takes GitHub's text at once. The row is `taken`.

- **Example.** Offline, the user retitles an issue in tmb, and Ann retitles it on GitHub. The next poll finds both: one conflict shows the user's title and Ann's, and names her. No title is sent before the answer.
- **Example, an unseen edit.** Ann adds a sentence to the last paragraph of the user's issue. Before a poll ran, the user rewords the first one on the dashboard. The two would merge cleanly, and yet nothing is sent: the user is asked, their side holds their own words alone, and GitHub's side is Ann's whole text with her name.
- **Example, an unseen tick.** Ann ticks the last outcome, and the user rewords the introduction before a poll ran. Both stand on GitHub, and the issue stays open until the tick is confirmed.
- **Edge case.** The user asks for the very text Ann's edit left. It is then their own, and there is nothing to send or to ask.
- **Limit.** GitHub takes no conditional write. An edit made between that read and the write is replaced unseen.
- **Edge case.** GitHub's text changes again while the user is asked. The conflict shows the newer text, and its editor once GitHub said who, and an answer to the older one replaces nothing.
- **Edge case.** GitHub shows the text the change was made over again. Nothing is in the way any more, and the change is sent.

### Every kind of repo

**The record keeps what happened, a setting keeps the choice, and the remote's own id ties a row to its item on the remote.**

- **Example 1.** A teammate asks for changes on the user's pull request. The comment is recorded on that pull request, so the worker is shown it.
- **Example 2.** A teammate's pull request closes the user's issue. It is a pull request row with an author, no task and no feature branch.
- **Edge case 1.** An issue is assigned only to a teammate. The account is not the user's, which is a setting each repo may set for itself, so session start and `issue_list` mark the issue. It is not hidden.
- **Edge case 2.** The repo is renamed or moved on the remote. Each item keeps its remote id, so each row is kept and only its address changes.
- **Edge case 3.** A repo folder is renamed or moved inside the workspace. `tmb init` run again knows it by its root commit, so the repo keeps its `repos` row, and every record that names it by id; only the row's `path` and the repo's stored policy take the new name ([`repos`](#repos)).

| The project is | What the record does | Planned |
|---|---|---|
| A repo with no remote | Everything is local. The backup push is recorded as not run | |
| A repo with the user's own remote, worked on alone | Mirrors the remote's issues, comments, milestones and pull requests. A comment can be on a pull request in the record, and the comments on pull requests, review comments on a line of the change included, are mirrored onto their pull request | |
| A repo shared with teammates | The same, and each mirrored row names the account that wrote it. Which account is the user's is a setting. Work assigned only to someone else is marked, not hidden | trustmybot/tmb#411 |
| A fork | Two remotes. Issues come from the upstream, the branch is pushed to the fork, and the pull request opens on the upstream. Its row names the upstream in `remote` and the fork in `head_remote`. Which remote is the upstream is a setting | trustmybot/tmb#411 |
| A repo that takes pull requests from other people's forks | Each is a pull request row whose branch is in another remote, with its author and no task (trustmybot/tmb#405) | |
| A repo whose issues are kept in another repository | Which repository the issues come from is a setting. The issue names its own repository | trustmybot/tmb#411 |
| A repo with several remotes, such as a mirror | One remote is the one issues come from, by the same setting. The others only take pushes | trustmybot/tmb#411 |
| A multi-repo workspace | One record. Each repo is mirrored from its own remote. Each row names its repo | |
| A remote tmb cannot read: not GitHub, or no sign-in | Works as local. Pushes still go, and `tmb doctor` says the remote is not read | |
| A second clone of the same repo on one machine | A second project with its own record. A task's worktree is not a clone: it shares its project's record | |
| The same repo on a second machine | The record is per machine and out of git. Mirrored issues come back with the first full pass. Local issues, tasks and runs stay on the first machine | |

- **Edge case 3.** A repo gains a remote later. Its local issues stay local; one that belongs on the remote is created there, or [posted by the user's edit](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) under `sync.issues.push`.
- **Edge case 4.** A repo loses its remote, or the user loses access. The mirrored rows are kept and marked gone from the remote; nothing is deleted.

## 1. Outcomes are recorded at gates

tmb records outcomes at gates. It does not record each tool call or each step of an agent.

```mermaid
flowchart TD
    I[Issue] --> D["Comment: notes and decisions"]
    I --> T[Task]
    F[Feature branch] --> T
    T --> R1["Run: a worker"]
    T --> C[Check run]
    F --> R2["Run: the reviewer on the branch"]
    R2 --> V2["Review of the branch's tip"]
    G[Gate decision] -.-> R1
    G -.-> R2
```

- **Example 1.** A worker closes its task. The check run at close is recorded, with each command and its result.
- **Example 2.** The gate denies a worker's start. The deny is recorded with its reason.
- **Not recorded:** file writes and shell commands. tmb reads neither.

| Record | Holds |
|---|---|
| Issue | A goal, its state, its milestone, its priority, type, labels and assignees, the repo it belongs to, and its links to other issues |
| Comment | Notes and decisions on an issue. A decision stays in force until a later one says it replaces it, within its scope; one that conflicts with an earlier decision without saying so is settled by the user, never by date |
| Feature branch | A branch tasks are fast-forward merged into, its base, its state and its repo |
| Task | A spec, its kind, its state, its branch, its commit and its repo |
| Run | One start of a worker, the reviewer or a created agent, on a task, a review or the work its start names: start, end, how it ended, its cost |
| Check run | The checks run on a commit, each command and its result: start and end |
| Review | A verdict on a commit or a feature branch, a reviewer's or the planner's ruling on a panel review, or a panel reviewer's report or answer; its findings, and the run that wrote it, if any |
| Gate decision | Each refusal of the gate, each call it allowed without judging it, and each start line whose claim it turned down, with why |
| Waiver, review mark, setting change | Each waiver of the user's, each mark sent to the remote and each change to a setting is its own record, as are a feedback report and an import |
| Doc | One design document: where it lives, in a repo or outside it such as a wiki, what it is for, and its repo |
| Session | One host session, with its role, its start, its end and its own cost |
| Pull request | One pull request, its state on the remote, and the feature branch or task that opened it, with the issues it closes, its review decision and its checks (trustmybot/tmb#70) |
| Milestone | One milestone, open or closed, matched to the remote's |

### Which work gets a record

**Work worth keeping is an issue with its tasks. Ad hoc work in the chat leaves no record.** A task always belongs to one issue; there is no task without one.

- **Example 1, synced.** A teammate assigns the user an issue on the remote. The syncer brings it into the record, the planner cuts tasks under it, and its state and comments follow the remote.
- **Example 2, local only.** The user tries an exploratory fix. The planner opens an issue in the record only, and cuts tasks under it. Nothing reaches the remote, as `sync.issues.push` does not name `issues`.
- **Example 3, no record.** The user asks the planner for a throwaway review page and updates to it. That is conversation: no issue, no task, no run.
- **Edge case 1.** The exploratory fix proves worth sharing. With `issues` in `sync.issues.push`, the user's edit of the issue [posts it](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind), and it keeps its tasks. Otherwise the planner creates it on the remote, and the syncer brings it into the record as a mirrored issue, which is synced. The local issue and its tasks stay as they are.
- **Edge case 2.** The planner is unsure whether a request is worth a record. It asks the user; it never opens an issue to cover a chat.
- **Edge case 3.** Ad hoc work still costs tokens. The session's own cost counts them; no task does.

| Work | In the record | On the remote |
|---|---|---|
| A remote issue | Issue and tasks | Read into the record. A change to its title, body, milestone, state or status is written to the remote first; one to its labels, type, assignees or priority too under `sync.issues.direction = "bidirectional"` with `sync.issues.push = ["fields"]` |
| A local issue | Issue and tasks | Nothing, or the issue once [posted](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) under `sync.issues.push` |
| Ad hoc work in the chat | Nothing | Nothing |

## 2. A start and an end are two events

A run and a check run each write their start before any work. The end is a second event, and it carries the outcome.

- **Example.** A check run starts at close and writes its start. When the checks end, a second event adds the result. The start is never edited into an end: the record only adds events, and the current state is derived from them.
- **Edge case.** A start without an end is a finding: the work is still running, or it stopped without saying so.

**A run of a review's tests is two events of its feature branch, and no table holds it.** Each time tmb starts a [`pr_tests`](CONFIG.md#pr_tests) command for a review, at one commit, it writes an `updated` event of the `feature` with `suite_run` in its data: an id, the strategy that adds the suite, the commit, and `at`, whether that is the `tip` or the `base`. The end is a second event with the same id and `problem`: null when the run gave a report, else why it gave none that counts. The events' own times are the start and the end, and their actor is tmb's `lifecycle`. The fold changes no row for them. `feature_brief` reads them to say [how long the review took](../flows/3_WORKFLOW.md#how-long-a-review-took).

- **Example.** A review opens, and a test fails at the tip. tmb runs the suite at the tip, then at the base: two starts and two ends. The pass reuses the kept results, so it records nothing, and so does a call that waits for a run another call has going.
- **Edge case.** The server dies while the suite runs. Its start stands alone, and the next opening records a run of its own.
- **Edge case: the record is locked.** A start or an end that cannot be written is left out, and neither fails nor repeats the run. A run whose start was not saved writes no end.

## 3. Every record names what it belongs to and who made it

Each record points at its parent, so the work forms a tree. Each record also names its maker: the user, or the role and host that acted. tmb itself is the maker of a write no person or agent made, such as an upgrade. An agent also names the host session it acted in, when its host gives one (trustmybot/tmb#63).

```mermaid
flowchart TD
    S1["Session: the user's"] --> R1["Run: a worker on a task"]
    S1 --> R2["Run: the reviewer on a branch"]
    S1 --> H1["Gate decision: a start denied"]
    R1 --> V1["Check run at close, no end yet"]
    R2 --> W["Review: the verdict"]
```

| Record | Names |
|---|---|
| Run | Its task, or its feature branch for a branch review, or neither when its start prompt named none; and the session that started it |
| Review | The run that wrote it |
| Check run | Its task and its commit |

To find what is stuck, follow the records with no end downward: the lowest one is where the work stopped. The tree starts at the session: a run, and a task, names the session that started it. One started before the session record names none.

- **Example.** A push tmb makes for an agent is that agent's. A push typed by hand is the user's.
- **Edge case.** Every command-line call is the user's ([ENGINE.md](ENGINE.md#ways-into-the-engine)).

## 4. The engine is the only writer

Agents, the command line and the dashboard change the record only through the engine, so every rule is enforced in one place.

- **Ids never collide across machines.** A record can be copied to another machine without renumbering.
- **Writes stay cheap.** The database takes one writer at a time, so a record at a gate is one small insert.
- **Reads return small pieces** ([MEMORY.md](MEMORY.md#3-load-a-page-through-an-index)).

## 5. A run is one start of a worker, the reviewer or a created agent

A run opens when the gate allows a worker's or the reviewer's start. A created agent's start opens one unless it is refused, as during a freeze or [outside its role's `range`](ADAPTERS.md#each-role-runs-on-its-own-model). A reviewer host's session opens one with no gate. A run ends as finished or stopped.

```mermaid
stateDiagram-v2
    [*] --> running: the gate allows the start
    running --> finished: a worker's task left in progress
    running --> finished: a reviewer recorded a verdict, a panel report or an answer
    running --> finished: the agent of a run on no task and no branch ended by itself
    running --> stopped: any other end
    running --> stopped: the host failed to make the agent
    finished --> [*]
    stopped --> [*]
```

| A run ends as | When |
|---|---|
| Finished | A worker's task left in progress, or a reviewer recorded a verdict, or its report or answer in a [panel](../flows/3_WORKFLOW.md#panel-review), or the agent of a run on no task and no feature branch, such as a created role's, ended by itself |
| Stopped | Any other end, or the host failed to make the agent |

- **Example.** A reviewer gives neither a verdict nor a panel report or answer. Its run is stopped.
- **A run also ends with its task** (trustmybot/tmb#459). Its task's close ends it finished and abandoning it ends it stopped; a new run on the task stops the earlier one. Likewise a reviewer's new run on a feature branch, or on a task, stops its host's earlier open reviewer runs there, never another host's; a start that names nothing stops none. In a panel review, `tmb role start` stops them itself before the host starts, so a host that is not logged in and claims no run leaves none open. A stop that names no task and may be the stop of such a run ends no other run.
- **A reviewer run names its target from the start prompt.** A `feature=` line names the feature branch, a `task_id=` line names the task, and a prompt naming neither, or a name not in the record, names nothing. A verdict attaches to the reviewer's open run that names the branch it judges; only when none does, to the oldest run naming nothing.
- **Edge case 1.** The gate allows a start and the host then fails to make the agent. No agent ran, so no stop would come to end the run. The run is stopped.
- **A run also ends with its host's process.** When a session's end takes the process down, the open runs that this session, or an earlier one of its conversation, started for subagents end, each with [its own subagent's usage](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from). A run whose subagent [had ended by itself](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from) since it last began, and did not go on after that, ends as that subagent's own stop would have ended it. Runs of one role that name no work, when nothing tells whose subagent is whose, end so only when there are at least as many subagents as runs and all had ended by themselves. Any other counts as killed: it is finished only when its work was done since it last began, at its start or when its host last resumed it: a worker's or created role's task left in progress, or a reviewer recorded a verdict, or its report or answer in a panel. Else it is stopped, also one on no task and no feature branch, as its agent did not end by itself. A killed one that is stopped and waits for no answer is `canceled`, with the detail that its host session ended while it ran. Its task stays in progress, and the planner decides whether to start it again. A run of a later session, of another conversation or host, or one a session claimed as its own stays as it is. Only Claude Code tells of such an end.
  - **Example.** The user edits a message in the desktop app while a worker runs. The run ends stopped, `canceled`, with the tokens the worker used until then. If its host resumes that worker, the run opens again.
  - **Edge case.** A worker closed its task, which ended its run, and the process ends before the worker stops. The run stays finished and takes what the worker used.
  - **Edge case.** The user types `/clear` in a terminal while a worker runs. The process goes on and so does the worker, so its run stays open. It ends when the worker stops, or when the process ends under the conversation's next session. A crash of the host raises no session end, so its runs stay open and [are listed](#10-stuck-work-is-listed-never-ended).
  - **Example.** Two agents of a created role on no task ran side by side and both ended by themselves, but their stops could not be told apart, so both runs stayed open. When the process ends, both end finished. With one of them killed, only that one's run is stopped and `canceled`, also when it had ended by itself and its host resumed it before.
  - **Edge case.** Two such runs are open and only one subagent left files. A run without a subagent may have been killed, so both are stopped and `canceled`. Two that started in one message can be [paired in the wrong order](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from).
  - **Edge case.** A worker ended by itself with its task still in progress, and its run stayed open. When the process ends, the run is stopped with no cause.
  - **Edge case.** A reviewer gave a verdict, its host resumed it for a later round, and the process ended in that round. The earlier verdict does not count, so the run is stopped.
  - **Edge case.** After a typed `/clear` the planner starts a worker, and the user goes back to the earlier session with `/resume` and quits there. The worker's run is of a later session, so it stays open although its process ended.
  - **Edge case.** One session is open in two terminals, and the user quits the second. The runs of the agents still at work in the first end too, as the host gives both terminals the same session id.
- **A denied start opens no run.** It is recorded as a gate decision with its reason, so "why did the worker never start?" has a record. A main session whose start line is turned down opens none either, and its allowed prompt is [a gate decision with the reason](#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason).
- **The planner's own turns are not a run.** They belong to the session record ([§8](#8-a-session-holds-the-runs)).
- **A reviewer that is a host's main agent** gets a run when its session starts, and a new one when it calls `feature_brief` after giving a verdict, so each verdict it records has a run.

**Cost is tokens, per model:** input, output, cache read and cache write, given by the host's adapter. When the host log provides timestamps, each model also carries its first and last usage times. A usage given without its requests may omit them. Claude Code counts each assistant message ID once and excludes synthetic messages. It is the sum of the [requests](#model_requests) the record holds for the run, those of the agents started inside it included; the run's `model` stays the one of its own requests. No column and no event holds a cost or an amount.

**A model's tokens are also split into parts, by what a price depends on.** One part holds the tokens of one UTC day, service tier, region and range of prompt sizes, with its cache writes by lifetime when the host gives them. The tier and region use the [price list's words](../contributing/PRICE_LIST.md#4-the-fields); a tier the host did not say is null. The prompt range is over `promptOver` and up to `promptUpTo` tokens, where null is no bound and both null is not known. Written tokens that `cacheWrites` leaves out have an unknown lifetime. The parts always add up to the model's four totals.

- **Example.** A model wrote 80 cache tokens on December 21, 35 for five minutes and 45 for an hour, in requests of up to 100,000 prompt tokens:

  ```json
  { "firstUsedAt": "2026-12-21T10:00:00.000Z", "tier": "standard", "region": null, "promptOver": null, "promptUpTo": 100000, "inputTokens": 20, "outputTokens": 2, "cacheReadTokens": 0, "cacheWriteTokens": 80, "cacheWrites": { "5m": 35, "1h": 45 } }
  ```

- **Edge case 1.** A cost is not split: it has its totals and no `parts`. So is a usage from before parts were kept, and a model with one message without a time.
- **Edge case 2.** A run whose usage cannot be read has no cost, and that is not an error.
- **What it comes to** is worked out when it is read: [an amount is at list prices, not the bill](#an-amount-is-at-list-prices-not-the-bill).

**A run names its host and its effort, and says where the effort came from.** The effort is the one the host's transcript says the run ran at. Until the stop brings it, it is the one the start asked for: the start's own, else its role's on that host. One tmb filled in later is marked `backfilled`, and an unknown one stays empty. A new run of a role on a task, or on a feature branch for a branch review, whose latest earlier run there ended stopped names that run as the one it resumes (trustmybot/tmb#256).

A reviewer subagent's next tool call after a host resumes it can reopen its stopped run while the feature is `open`, `pr_open`, or `approved`, provided a newer run has not superseded it. If no reviewer run is open, `feature_review` directs the caller to start a fresh reviewer for the branch or open a run through `feature_brief` on the configured reviewer host.

A Codex subagent run stores the brief's `spawn_name` in the run's creation event. The name identifies the launch in [subagent lifecycle hooks](ADAPTERS.md#work-titles-in-agent-activity) and stays available after the task is renamed or another attempt begins. An optional planner-supplied `spawn_alias` lives in the task or feature update event and supplies a display name when the title and any issue fallback cannot produce one.

**A stopped run names its cause from a fixed list when tmb knows it:** `failed`, `max_turns`, `canceled`, `escalated`, `stuck`, `not_started`, `max_budget`, `input_required`. An abandoned task's runs are `canceled`, with the abandonment's reason as the detail, and so is a run whose agent was killed with its host's process; a start the host failed to make is `not_started`, with the host's words. A run whose host [tmb started itself](ADAPTERS.md#a-worker-or-reviewer-on-another-host) is `failed` when that host failed, and `stuck` when it exited well with the task still in progress or the review with no verdict, with the agent's last words as the detail. One that reached [its turn limit](ADAPTERS.md#a-worker-or-reviewer-on-another-host) on Claude Code is `max_turns`. One that reached [the most it may spend](ADAPTERS.md#a-role-on-the-users-own-api-key) is `max_budget`, with the limit in the detail. A run that ended after [its role asked a question](ADAPTERS.md#a-role-that-asks-a-question) is `input_required`, with the question as the detail. A run its host resumes loses its cause, except when a later prompt follows a run that ended `input_required`: that prompt starts a run of its own. Any other stop leaves the cause empty, and a finished run never has one: the engine refuses it.

**A stop says where its usage came from:** `transcript` when the cost was read from the host's transcript, `host_report` when the host reported it some other way, `not_measured` when the stop carried none. The transcript also gives the run's tool calls, per tool with the characters of their results.

### A stop after the run's end

**A stop that comes after its run ended replaces the run's usage when it holds more tokens of that run.** A worker's close ends its run before the worker stops, so the stop brings what the run lacks. A stop reads the run's whole part of the transcript again, so its reading takes the place of the earlier one and is never added to it. With it come the usage source, tool calls, model, effort, requests, provider and billing. The run keeps its outcome, and its end moves only when its last usage is later. A reading with the same or fewer tokens leaves the usage as it is.

The larger reading counts only when the work is known to be the run's:

- the run has no usage yet;
- the run was reopened after its usage was last read;
- the run could still be reopened: the subagent's own stop ended it, its task or feature branch still takes its work, and no newer run took that over; or
- the run is a host session's own, [started by `tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host).

Otherwise the subagent may have been given work that no run was opened for, so its usage goes to no run. A run that never started takes nothing. When the subagent [went on to another task](#a-run-on-another-task), the earlier run takes only its own part.

- **Example.** A worker stops with 10,000 tokens, is resumed on the same task, uses 7,000 more and closes it. Its next stop reads 17,000, and the run holds 17,000.
- **Edge case.** A worker's task is closed and its run measured. The planner then asks the worker a question, and it answers without naming a task in progress. The run keeps its usage, and the answer's tokens count on no run, unless the worker is then given another task: [that task's run](#a-run-on-another-task) takes all that was written after the earlier one's end.

### Which subagent a run is of

**A run is bound to its subagent by the subagent's start, or else by the prompt the subagent started with.** Codex and Antigravity [name the subagent at its start](ADAPTERS.md#when-an-agent-last-did-something). Claude Code does not, but it keeps the subagent's start prompt in a file that is there when the first tool call comes. So the first `task_brief` or `task_close` call of a worker that no run names binds it by that prompt. Its run is the one open worker's run on the task the prompt names, of the same host and planner's conversation, that names no subagent. The task the call itself names does not matter, and no later call changes the link. A reviewer or a created agent names no task in such a call, so on Claude Code its stop is what names it.

**With no start prompt to read, no call binds a run, and the subagent's stop finds its run.** This is an assumption: on such a host, a worker that goes from one task to the next with no stop between has all its usage on the first.

- **Example.** Two workers start on tasks A and C. The first reads C's brief and then A's. Its start prompt names A, so its first call binds it to A's run, and C's run stays free for the second worker.
- **Edge case.** The first worker then closes A and names task B with no stop between. B gets a run whose `resumed_from` names A's run, and the stop gives each run its own part.
- **Edge case of a file that comes late.** The file cannot be read at the first call. The next call that names a task reads it again.

### A run on another task

**A run is one worker's work on one task, so a worker subagent given another task gets another run.** It opens when the subagent names the other task with `task_brief` or `task_close` and the task of its newest run is no longer in progress. The same holds for the worker's own task when its close ended the run and the task is back in progress, as for a rework: the further run holds all that was written after the earlier one's end. The run is bound to the subagent, starts at that call, and takes the runner, effort and billing of the earlier run, which it names in `resumed_from`. [Each run holds its own part of the usage](ADAPTERS.md#a-subagent-given-another-task). The call is answered as it would be without the rule, and no run opens when:

- the subagent names another task while its own is in progress, as it may read that brief for context;
- the named task is not in progress, its worktree is missing, or a worker's run is open on it;
- the subagent has no earlier run in the planner's conversation, or that run never started;
- the project is frozen, or the call is refused;
- the worker is a host session of its own, [started by `tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host), and no subagent.

- **Example.** A worker closes task A, and the planner resumes it for task B. Its `task_brief` call on B opens a run on B that names A's run. Its stop ends B's run as finished once B is closed.
- **Edge case.** The worker stops with B in progress, and its host resumes it for B again. B's run opens again, and no third run is made.
- **Edge case of a brief only read.** A worker whose own task is closed reads the brief of task C, whose worker stopped with C in progress. Nothing tells this from a worker that was given C, so a run opens on C.
- **Edge case of a rework.** The worker closes task A, whose run ends finished. A review sends A back in progress, and the planner resumes the worker, which names A. A second run on A opens and names the first in `resumed_from`. With a new worker's run open on A, none opens.

### An amount is at list prices, not the bill

**A cost is read with its amount: what its tokens come to at the list API prices of [the vendor that served the model](#whose-prices-make-an-amount), in the vendor's currency, each [part](#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent) of a day's usage at the price in force when that part was first used.** It is never the bill. The amount holds one line per model and UTC day, with the price rows used, and names each model and day it could not price.

**Every amount of money names its source**, so that figures of different kinds are not taken for one another (trustmybot/tmb#949):

| Source | Whose figure | When |
|---|---|---|
| `computed` | tmb's, at list prices | The run or session is [billed](#how-a-run-was-billed-and-by-whom-its-model-was-served) as `api`, so by the token |
| `estimate` | tmb's, at list prices | It is on a subscription, where nobody is billed for these tokens one by one, or its `billing` is NULL, so not known |
| `vendor_reported` | The host's own | The host [reported a cost](#runs) for a run tmb started it for |

- **`computed` is still not the bill.** It is the tokens at list prices, as an `estimate` is; tmb does not know a discount or a contract rate.
- **`vendor_reported` says whose figure it is, not that it was charged.** Claude Code's documentation calls its own cost figure an estimate too.
- **It is worked out when it is read, not stored.** It follows from `billing` alone, so a column would hold the same fact twice, and would go stale when [the host's own word](#how-a-run-was-billed-and-by-whom-its-model-was-served) replaces the billing. A run's and a session's record give it as `amountSource`, which is null when nothing was priced.
- **tmb's figure and the host's stand side by side.** A run gives the host's as `vendorReportedCost`, `{source, amount, currency}`. Neither replaces the other, and no sum adds them. `run_list` gives `amount`, `amountSource` and `vendorReportedCost` of each run.
- **`tmb doctor` compares the two.** It names the runs of the last 30 days whose `amount` is more than 2% from the host's figure, as that shows a wrong count or a wrong price. Where the amount is a range, its nearer end counts. A run with tokens that have no price is not compared.
- **The dashboard says what a task's, a pull request's and an issue's figures cover: agent runs only.** What the planner used belongs to its conversation, and the record cannot split a conversation over its tasks. So it is in none of them, and stands with the conversation on Runs & Gates.
- **A run that [may miss requests](#runs) says so beside its total**, on the dashboard, and in `run_list` as `missingRequests`.
- **Example.** A task has a run on Codex, billed as `api`, and one on Claude Code, on a subscription. Each used 1,000,000 input tokens of a model at $3 per million. The first is `computed`, $3, and the second `estimate`, $3. The host of the second reported $2.90, which stands beside its amount as `vendor_reported`.

What holds for tmb's own figure, whichever its source:


- **Low and high.** They differ when the host does not say a condition the price depends on, such as a cache write's lifetime. They are then the cheapest and the dearest price that may apply. A vendor whose price depends on the time of day, such as DeepSeek, gives usage of the default tier its `off_peak` price as low and its `peak` price as high: tmb does not work the hour out. Usage of any other tier fits only rows of that tier.
- **Worked out at each read, never stored.** The [requests](#model_requests) and the [prices](#prices) are held, and the amount follows from them. A [price copy](#prices-are-copied-once-a-day) that adds a row, late or corrected, needs no write to a run or a session: the next read is at the price of the time of use.
- **A usage held as totals only says `not_split`.** tmb does not look for its days again. A later reading of the transcript that [adds up to it](#usage-held-as-totals) puts its requests in its place, and then it has an amount.
- **`run_list` reads them, per run.** It gives each run's `amount` with its lines and its gaps, and `amountSource`, `computed` or `estimate`. A sum of lines is whole only when no gap falls in it. Lines keep the vendor's currency.

| A gap's reason | Means |
|---|---|
| `not_split` | The model's usage has no `parts`, so its days and conditions are not known |
| `before_first_price` | The usage is from before the model's first known price. It is never priced at a later one |
| `no_price` | No known price [of the vendor that served the model](#whose-prices-make-an-amount) fits its usage that day |

- **Example.** A model's list price is $3 per million input tokens, and per million cache write tokens $3.75 for five minutes or $6 for an hour. A run used 1,000,000 input tokens and wrote 100,000 cache tokens of an unknown lifetime. Its line says low $3.375 and high $3.60.
- **Edge case 1.** A price changes at noon. A part of that day's usage first used in the morning keeps the morning's price, its afternoon tokens included. A part first used after noon, such as another service tier, region or prompt range, takes the new price that same day.
- **Edge case 2.** One count of a model's day has no price. The whole model and day is a gap, not a smaller line.
- **Edge case 3.** The prices cannot be read. The run or session is given with its cost and no amount.

#### Whose prices make an amount

**A run's and a session's tokens are priced with the rows of the vendor that served the model, never with another vendor's** (trustmybot/tmb#1093). The `provider` the host named says which vendor that is, in any case of letters:

| `provider` | The vendor whose rows price it |
|---|---|
| `alibaba` | `alibaba` |
| `anthropic`, `firstParty` | `anthropic` |
| `cerebras` | `cerebras` |
| `deepinfra` | `deepinfra` |
| `deepseek` | `deepseek` |
| `fireworks`, `fireworks-ai` | `fireworks` |
| `google`, `gemini` | `google` |
| `groq` | `groq` |
| `minimax` | `minimax` |
| `mistral` | `mistral` |
| `moonshot` | `moonshot` |
| `openai` | `openai` |
| `openrouter` | `openrouter` |
| `together`, `togetherai` | `together` |
| `xai` | `xai` |
| `zai` | `zai` |
| Any other word, such as a cloud or a name the user configured | None: `no_price` |
| NULL | The one vendor with rows of the exact model id. With rows of two, `no_price`. With none, Google when the id ends in an effort, below |

- **The model's exact id decides.** A vendor with no row of it gives `no_price`, but for the two spellings below.
- **OpenRouter spells ids its own way**, `anthropic/claude-opus-5.6` where a host writes `claude-opus-5-6`. With no row of the exact id there, the id fits that is the same without its maker's prefix and with each `.` as `-`. When two ids fit, such as two makers' models of one name, it is `no_price`. A variant such as `:free` fits only a model whose own name has it.
- **Antigravity ends a model's name with the effort it ran at**, `gemini-helium-medium` where Google's price list has `gemini-helium`. With no row of the exact id at any vendor, and the provider `google`, `gemini` or NULL, Google's rows of the id without its last `-low`, `-medium`, `-high` or `-xhigh` price it. Any other ending is `no_price`. The run keeps the name as Antigravity wrote it.
  - **Example.** Google lists `gemini-helium` at $2 per million input tokens. A run used 1,000,000 of `gemini-helium-medium`: $2, on a line that names `gemini-helium-medium`.
  - **Edge case.** Google later lists `gemini-helium-medium` itself. Its exact id wins, and the run's amount is at that row from then on, or is `before_first_price` when the run is older than it.
- **The order of the events does not matter.** A provider told after the usage is set on all the requests held, so the next read is at its prices.

- **Example.** A model costs $3 per million input tokens at Anthropic and $4 at OpenRouter. A run used 1,000,000 with the provider `firstParty`: $3. The same run with `openrouter` is $4, and with a cloud's name `no_price`.
- **Edge case.** A session changes from `anthropic` to `openrouter` halfway. It holds one provider, set on all its requests, so its whole amount is at the prices of the provider held at the end.

### First passes are counted per local build

**`localResults` gives, for each build of a local model and each server, how many tasks it did and how many of them passed the first time. It is worked out from the record on each read, and none of it is stored.** It gives both counts and no rate, so a rate from very few tasks is not taken for a sure one.

- **One row per build and server.** Two [builds](#model_builds) under one name are two rows. The runs whose build is not known are a row of their own per model and server, with the build NULL, and are never added to a known one.
- **Which tasks count.** A task belongs to the build of its first worker run, and only when a local server served that run. A run whose host never started (`stop_cause` `not_started`) did no work, so it is never the first worker run: when a local start fails and a cloud model then does the task, the task is in no row. A task counts once it is `done`, `failed` or `abandoned`. The reviewer's runs are not rated.
- **What passed the first time means.** All of these hold:
  1. The task is `done`.
  2. Its first check run passed.
  3. It was never reopened: once it left `in_progress`, it did not go back.
  4. No failed review counts against it.
- **Which failed reviews count.** One of the task itself, and one of its feature branch at a commit that holds the task, when a blocking finding names the task by its id. When no blocking finding names any task, the review counts against each task it covers that no earlier pass of the branch covers. [Which tasks a branch review covers](#a-failed-check-leads-to-the-work-it-may-come-from) is read by the commit it judged.

- **Example.** `gpt-oss:20b` at Q4 on Ollama did 4 tasks. Two closed on their first check run and passed the review, one failed its first check run, and one was reopened. The row says `tasks` 4 and `passedFirst` 2.
- **Edge case.** A worker asks the planner a question and goes on in a second run before the task closes. That is the same attempt, so the task can still pass the first time.
- **Edge case.** A cloud model did the first worker run and a local one took the task over. The task is in no row. The other way round, it counts for the local build.
- **Edge case.** An abandoned task counts in `tasks` and never in `passedFirst`. A task in progress or in review counts in neither.
- **Edge case.** The first check run has no result, or there is none. The task did not pass the first time.
- **Edge case.** A failed review names one of two tasks. The other can still pass the first time.
- **Edge case.** A task closes while the reviewer judges an older commit. That review does not hold it, so its fail does not count against the task.

## 6. A check run is one execution of a task's checks on one commit

Verification is recorded as check runs. The checks run at close, and again after a merge or a rebase moved the commit.

```mermaid
stateDiagram-v2
    [*] --> running: the checks start
    running --> passed: every command passed
    running --> failed: naming the command
    running --> not_run: with the reason
    passed --> [*]
    failed --> [*]
    not_run --> [*]
```

- **It ends one of three ways.** Passed: every command passed. Failed, naming the command. Not run, with the reason.
- **Edge case.** A check run killed with its session keeps its start and has no end, so it shows as a finding until its task is done or abandoned, or a later check run of the task ends.

## 7. A gate decision is a refusal or an allow kept for its reason

**A gate decision in the log is a refusal, an allow given without judging the call, or an allow that turned down the claim of a start line, each with the event and the reason.** A refusal says what would be allowed too. Any other allowed call says nothing about the work, so of those the record keeps one row per kind, outside the log: when the newest was. An allow kept for its reason moves that time too. The gates, and how one fails, are in [ENGINE.md](ENGINE.md#gates-fail-closed).

```mermaid
stateDiagram-v2
    [*] --> waiting: the host or git raises the event, a pending_gate_calls row
    waiting --> allowed: the row goes, its kind's allowed_gate_calls row takes its time
    waiting --> denied: the row goes, one gate decision with the reason
    waiting --> kept: not judged, or a start line's claim turned down, the row goes, one gate decision with the reason, and the time as for allowed
    waiting --> waiting: the hook hung or crashed, tmb doctor names it
    allowed --> [*]
    denied --> [*]
    kept --> [*]
```

- **Example 1.** A worker reads its brief, closes its task and stops. All three calls are allowed. The log gets no gate decision, and `allowed_gate_calls` says when the worker was last seen.
- **Example 2.** The gate denies a worker's start that names no task. The log gets one `created` event, whole, with the reason and what would be allowed.
- **Example 3.** A push comes from an exempt repo. The gate allows it with no rule applied. The log gets one `created` event, whole, with `allow` and the reason.
- **Example 4.** A session's first prompt is a task's start line, but its folder is not that task's worktree. The prompt goes through, no run opens, and the log gets one `created` event with `allow` and that reason. A first prompt with no start line leaves none.
- **Which calls are not judged.** A push from a repo the record does not register or registers as exempt, a push where no base branch is set, and the start of an agent whose role the host does not name. Any other allow is judged, also one whose reason only tells what was recorded, such as a stop that matched no open run.
- **Which claims are turned down.** A start line in a session tmb has no row for, in a session that claimed a run already, in a folder that is not the task's worktree, for a feature branch that waits for no review, or whose start the role's own rules deny, as during a freeze.
- **A call is kept before the gate's work and answered once.** Its row is committed before the hook's work, so a hook that hangs or crashes leaves a trace. The answer takes the row away in the transaction that writes the gate decision, the newest allowed call or both, and a second answer is refused (trustmybot/tmb#445).
- **What reads the allowed calls.** When an open run and a session were last seen, which agent works on a task, and whether a session's first prompt was judged.
- **Edge case.** A task's start and close are not events: a refusal there writes no gate decision.
- **Edge case.** Rules that throw answer `deny` with the error. When that write fails too, the call stays unanswered, and `tmb doctor` names it once it is ten minutes old.
- **Edge case.** A record from before version 82 holds a gate decision for every call, allowed ones too. They stay, they are read beside the new rows, and one still `pending` is named by `tmb doctor` and can be answered.

## 8. A session holds the runs

One host session is one `sessions` row (trustmybot/tmb#63). The host's session start opens it with the role the host was set up in, and the host's session end ends it. Every event an agent writes in it names it in `actor_session`, and a task or run started in it names it in `session_id`, so the work of two sessions on one project is told apart. The user at a terminal and tmb name no session.

```mermaid
stateDiagram-v2
    [*] --> active: session starts
    active --> active: compacted or resumed
    active --> ended: the host reports the session ended
    ended --> active: the user resumes it or it takes a prompt
    ended --> [*]
```

- **One row per host session id.** A compaction and a resume keep the host's id, so they keep the row. A Claude Code `/clear` starts a new session with a new id: a new row in the same [conversation](#conversations).
- **A session ends** when the host reports it ended, once. The user's resume, or [a prompt of it](COMMUNICATION.md#3-every-session-has-a-name), makes it active again: its end is cleared.
- **A tool call names its session too.** tmb's tool server reads the host's session id from the server's environment or from each tool call's metadata ([ADAPTERS.md](ADAPTERS.md#the-tool-server-learns-its-session-the-hosts-way)). A call that comes before any session start was seen opens the row with the host's role. A host that gives no id has nothing stamped.
- **Edge case.** After a Claude Code `/clear`, the tool server started before it keeps the id it was started with. That id stands for the current session of its conversation, so its calls and the hooks name one row. When two sessions are cleared in the same minute, neither new row joins an old one's conversation, and each server's calls name the earlier row.
- **A session with a start and no end is a finding,** like a run, unless its host shows it active ([what is listed](#10-stuck-work-is-listed-never-ended)): `tmb doctor` names it by its host session id, role, host and start (trustmybot/tmb#63).
- **A session's own tokens** are read from the main agent's transcript at prompt submission and reconciled at session end; on Antigravity, which has neither hook, at each end of the main agent's turn. Claude Code keeps its runs' tokens in separate transcripts, and only the requests the session itself made count, not those [copied from another session](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from). The [requests](#model_requests) a reading gives are recorded, and no event is written for them. The session's cost leaves out its runs, so no token is counted twice. A repeated reading adds nothing. A reading that gives totals and no requests takes the place of a model's held total unless one of its counts is lower. The dashboard charts main session tokens separately from run tokens by role and model. It puts a session's tokens and amount on the day or hour each request began, in the reader's time zone; a [carried total](#usage-held-as-totals) stands on the days of its parts, and an unsplit one on the day of its first use, or the session's start when it names none. Usage from before the record's first day is on the session's start too. The chart over time counts the sessions with an unsplit total whose last use is past the day, hour or week it stands on. Each day or hour has the amount of its own tokens; tokens with no price are a gap there, and a figure is partly priced only when it also holds a priced amount. So a session that began before a period shows in it what it used there. Repo and effort filters exclude sessions, which name neither. Run statistics count runs only. Usage can lag by a turn; a host without a readable transcript or end hook keeps the last usage recorded, if any. Events contain no transcript paths, prompts or message content.
- **tmb starts no session and assigns no work between sessions.** [ROLES.md](ROLES.md#parallel-sessions) covers parallel sessions.

## 9. Nothing is skipped silently

A step that did not run is recorded as not run, with the reason.

- **Examples.** A check that could not run, a backup push that was skipped, a commit status that could not be sent, a push allowed in an exempt repo ([section 7](#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason)).
- **Edge case.** The host does not name the role of an agent it starts. The start is allowed and recorded as a finding.

## 10. Stuck work is listed, never ended

tmb has no watcher of stuck work and no timer that ends it: besides the session listener for remote events, it runs only when something calls it.

```mermaid
flowchart TD
    A["A session start, or the health check"] --> B["List runs past their role's usual time, check runs with a start and no end<br/>whose task is still open and has no later check run that ended,<br/>and code tasks in progress with no run"]
    B --> C["Named to the planner in one line, and listed in full, with each open session, by the health check"]
    C --> D{The planner decides}
    D --> E["Leave it: still working"]
    D --> F["Resume: start a worker on the task in progress again"]
    D --> G[Abandon the task with a reason]
```

- **What is listed.** At a session start, and by the health check: runs past their role's threshold, check runs with a start and no end, and code tasks in progress with no run. A check run is left out once its task is done or abandoned, or a check run of the task that started later has ended. A docs task has no run, because the planner writes it, so it is not listed. The planner is told in one line, and the health check lists them in full ([1_INSTALL.md](../flows/1_INSTALL.md)). The health check also lists each session with a start and no end, by its host's session id, role and host, unless its host shows it active in the last 30 minutes. At a session start, the line of a task in progress names the current session of the conversation it was started in.
- **One rule for "never ended".** A run with a start and no end. The planner's list of stale runs holds every one of them.
- **One rule for "may have stalled".** A run with no end that has run longer than its role's threshold. The threshold is the 75th percentile (p75) of how long the role's finished runs of the last 30 days took, read from the project's own record. Runs that ended stopped are left out, because many are closed days later. A run reopened after a stop counts from its reopening. A run under its threshold is running normally, and nothing names it as stuck.
- **Each such run gets a judgment,** from when its host last saw its subagent do something ([ADAPTERS.md](ADAPTERS.md#when-an-agent-last-did-something)):

  | Judgment | When |
  |---|---|
  | `slow` | Active less than 30 minutes ago: alive, past its usual time |
  | `quiet` | Nothing for 30 minutes or more, or its host session ended in the record and no other session of [its conversation](COMMUNICATION.md#a-run-belongs-to-the-conversation) is open |
  | `unknown` | The host cannot tell |

  The list of stale runs gives each one's judgment, how long it has run, its threshold and its last activity. The health check says the same in one line per run. The planner's session start names the quiet and unknown ones in its open work, at most five and then a count; a slow run is alive, so there is nothing to decide.
  - **Example.** A project's last 40 finished worker runs have a p75 of 25 minutes. A worker has run for 3 h 20 min and its host last saw it write 95 minutes ago: it is `quiet`. One that has run for 40 minutes and wrote 2 minutes ago is `slow`. One that has run for 20 minutes is not named.
  - **Edge case 1.** A role has fewer than 20 finished runs in the 30 days. Its threshold is 15 minutes for the worker, 5 for the reviewer and 30 for any other role.
  - **Edge case 2.** A worker waits an hour on a long build and writes nothing. It is `quiet` and it is working: a judgment is not a fact, so tmb never ends a run for it.
  - **Edge case 3.** The host cannot tell, or the record names no subagent for the run. It is `unknown`, and the planner reads the task's trail instead.
- **The planner decides.** Leave it, because it is still working. Resume it: start a worker on the task again. Or abandon the task with a reason ([3_TASKS.md](../flows/3_TASKS.md#debugging-a-stuck-task)). A reviewer's run has no task: a new reviewer takes over the branch ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#feature-branch-review)).
- **Last activity needs no heartbeat.** The host is asked when a list is read; nothing polls.
- **Nothing is ended for the agent.** tmb lists what has no end and deletes nothing.

## 11. One database file per project

The file sits inside the project's folder and is left out of git. The engine creates it at init and is the only program that migrates it.

- **Example 1.** A multi-repo workspace shares one file, in the workspace folder ([3_GIT.md](../flows/3_GIT.md#multi-repo-workspaces)).
- **Example 2.** Each feature branch and task names its repo. The project folder itself is a repo too, with its own `repos` row.

| State | Gate | Other commands |
|---|---|---|
| No database | Allows: tmb stays out of projects it was never set up in | Offer `tmb init` |
| Readable | Decides normally | Run normally |
| Unreadable, empty, or made by a newer tmb | Denies, naming the cause, and for a newer one the version that wrote it | None runs. `tmb doctor` still runs and reads the record read-only |

- **The nearest record wins.** A tmb call looks in its folder, then in each folder above it. A session that moved into a subfolder still finds its project. With none found, a linked git worktree uses the project at the same path in its main checkout, or above that path, so a project in a subfolder of its repo is found too and the worktree never gets a record or a code graph of its own, and `init` there says so and changes nothing. Any other folder is its own project.
  - **Edge case 1.** A `.tmb` folder with no database in it is passed over.
  - **Edge case 2.** A second record above or below the project is listed by the health check, never merged.
- **A denied gate still lets the agent look.** Reading files and running shell commands go on, because tmb watches neither, so the agent can see what is wrong and tell the user.
- **Nothing downgrades a record.** For one made by a newer tmb, the user runs the newer program there or updates this one.
- **The code graph is separate.** It can be rebuilt from git at any time and lives in its own file, one per repo. Indexing is not recorded ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md)).

## 12. Debugging with it

**Agents read the record through tmb's tools, never through the database file.** Each common question has a read: the open issues and tasks, the agent runs, filtered by state, task or role, and one task's whole trail, oldest first. The trail holds the task's start, each close attempt with its check results, its closes and pushes, its runs, the verdicts and waivers on its commit, the permission denials that name it, its abandonment, and the task that replaced it. Every role may read these ([PERMISSIONS.md](PERMISSIONS.md)).

The planner can also dry-run the checks on a branch tip before it starts a task there. They run in a throwaway worktree that is removed afterwards, and nothing is recorded.

- **Example.** A task's close failed twice. The planner reads the task's trail and sees the same command fail with the same output both times, so it fixes the cause before it starts the task again.
- **Edge case.** A close refused before any check ran, such as one with uncommitted changes, leaves no record, so the trail does not show it.

| Question | Where the answer is |
|---|---|
| What is stuck? | `tmb doctor`: runs past their role's usual time, sessions with a start and no end, check runs with a start and no end whose task is not done or abandoned and has no later check run that ended, and code tasks in progress with no run |
| Why did the worker never start? | The gate decision for its start: a deny names the reason and what would be allowed, and an allow with "no run opened" says why a session's start line claimed nothing |
| Did the worker finish? | Its run's outcome: finished or stopped |
| Why did the close fail? | The task's newest check run: each command and its result |
| Why did the gate refuse this push? | The gate decision: the commits no pass or waiver covers. A push its rules allowed leaves none; the review or the waiver of its tip says what covered it. With no record in the project nothing is recorded, and the hook says so in one line |
| Why was this change made, and who worked on it? | `change_trace`, from an issue, a task, a pull request or a decision ([below](#one-change-is-followed-by-its-recorded-links)) |
| Who waived this review? | The waiver, with its reason and its commit |
| What did this task cost? | Its runs: `cost` in tokens per model, and `amount`, [what they come to at list prices](#an-amount-is-at-list-prices-not-the-bill), with its source, `computed` or `estimate`. `run_list` gives both per run, with the cost the host itself reported |
| Why three re-runs of this task? | The task's trail: its events in order, with its check runs, runs and reviews ([3_TASKS.md](../flows/3_TASKS.md#task-lifecycle)) |
| Will this check pass before the task starts? | A dry run of the checks on the branch tip the task will be cut from |
| Why does this session never end? | Its `sessions` row: a start and no `ended_at`, as the host never reported its end. `tmb doctor` names it |

### One change is followed by its recorded links

**`change_trace` gives one change whole, whichever sessions and hosts worked on it: its goal, decisions, work, what still waits and the issues linked to it.** It starts from an issue, a task, a pull request, a decision or a note with a link, finds the issues that belongs to, and reads the rest from them. A decision or a note of a pull request is refused, naming that pull request to trace. So each of the four gives the same answer where they belong to the same issues.

**The dashboard's Trace page shows the same read**, at `#/trace/<kind>/<id>`, where the kind is `issue`, `task`, `pull_request`, `decision` or `note`. It works out no link, status or reason of its own. As on the issue's page, text written on the remote is shown there, and only the tool leaves a stranger's out.

**Only a row of the record makes a link.** These are an issue's live links, a task's issue, feature branch and the task it replaced, a pull request's task, feature branch, [linked tasks](#a-pull-request-is-linked-to-its-work-by-evidence) and the issues it closes, a decision's issue and [its links](#a-decision-links-to-what-it-concerns), a run's task, and the session that wrote an event of a task. Sharing a session, a conversation, an area, a label or a milestone is never a link.

| Field | What it holds |
|---|---|
| `start` | What was asked for, and the issues it belongs to |
| `goal` | Each issue's parents, nearest first, and its milestone, as `issue_get` gives them |
| `decisions` | Every decision on those issues and their parents, and each note there with a link, newest first, so an answer that is too long loses the oldest. Each with its `kind`, who decided (`user`, `planner`, or `not recorded`), its [`status`](#a-decision-links-to-what-it-concerns), in `because` each link that gives it one, and in `appliesTo` the work it is linked to |
| `linkedEntries` | The decisions and notes elsewhere that a link joins to one of these, or to an issue, a task or a pull request of the trace, each with its issue, its own status and the link |
| `noRecordedRationale` | The issues that have a task and no decision of their own |
| `work` | Each task with its state, whether its work is [merged](#when-a-trace-calls-work-merged), its feature branch, sessions, agents and pull requests, and the task it replaced. An agent marked `"of": "branch"` ran on the feature branch for no task |
| `waiting` | The open tasks, and each issue's required outcomes that are not ticked |
| `affected` | Only from a decision, or a note with a link: [what rests on it](#what-rests-on-a-decision) |
| `linked` | The issues joined by `blocked_by`, `parent` or `duplicate_of`, each with that kind |

- **What the record lacks is said, never guessed.** A decision from before the record kept its author is `not recorded`, whatever its text says. A decision no link speaks of reads `no later link recorded`, as a missing link is no proof that it still applies.
- **Text written on the remote** is left out or marked as in `issue_get` ([ISSUES.md](ISSUES.md)).
- **Example.** One session decides and starts a task on Claude Code; another finishes the second task on Codex. Asked from either task, the trace shows the decision, both tasks and both sessions.
- **Edge case.** A pull request delivers the tasks of two issues. Asked from it, the trace holds both issues; asked from one of them, that issue's work alone.
- **Edge case.** A review of a feature branch is a run of the branch and of no task. Its agent stands after the agents of each task on that branch, marked as of the branch, so it is not taken for the task's own.
- **One row per conversation.** Under a task the Trace page lists each conversation once, with every role and host its sessions ran as. An agent's own session counts for the conversation that started it, as on the page's other lists. The tool lists every session.

#### When a trace calls work merged

**A finished task's work is merged when the record shows it on the base branch in any of three ways:** the task's close says so, its feature branch's history does, or a merged pull request proves it. `work`, `waiting` and `affected` all read this one answer. Many tasks from before feature branches have only the pull request.

**A pull request linked to the task, to its feature branch or [beside them](#a-pull-request-is-linked-to-its-work-by-evidence) proves it only when both hold:**

1. **It went into the work's own base.** tmb linked it as the delivery, or its base branch is that of the task's feature branch, else the repo's. A base the record does not know proves nothing.
2. **It has the latest work.** The task's commit is its head or in its commit list. Without that, the times decide, and only for the delivery, or for one linked by its branch's name whose commits the record does not all hold.

- **An earlier merge is not the latest work.** A reopened task has a new commit. A pull request that holds only the commit before it leaves the task open work.
- **Work done after the merge is not in it.** A task taken up again after the merge is open work, once finished too, until a later merge has it. Where the times decide, the same goes for one whose work reached the feature branch, or that was started on it, after the merge, and for one whose commit the record names as left out of the merge.
- **A time the record learned late proves nothing.** The merge counts from the time the remote gives. A task whose close was only recorded after it stays merged.
- **Closing an issue takes stricter proof.** tmb closes an issue, and orders feature branches, by the first two ways alone ([ISSUES.md](ISSUES.md)).
- **Example.** A task was finished in November, and its pull request #29 merged into `dev`, the repo's base branch, three minutes later. The task has no feature branch and its close names no merge, so its pull request alone, whose head is the task's commit, makes it merged.
- **Edge case.** The delivery merges at an older commit than the feature branch's tip. The tasks up to that commit are merged, and the task that came after it is not.

### A decision links to what it concerns

**A decision or a note, such as an assumption, links to another entry, an issue, a task or a pull request, with one kind and a reason of one line.** Whether an earlier decision still applies is then read from the record, not guessed from its words. `issue_note` writes the links with the entry, all or nothing; `decision_link` adds or removes one on an entry already recorded. Nothing is read from the text of older decisions. Links stay in tmb's record and are never posted.

| Kind | Points at | Says |
|---|---|---|
| `replaces` | A decision or a note | The target no longer applies |
| `narrows` | A decision or a note | The target applies to less than it says |
| `conflicts_with` | A decision or a note | The two cannot both hold; read from both ends, and one row whichever end names it |
| `waits_on` | An issue | The entry is to be looked at again once that issue closes |
| `applies_to` | An issue, a task or a pull request | What the entry is about |

`change_trace` works out a status from the live links on each read and stores none. The first that fits is the `status`; `because` gives each that fits, with its reason.

| Status | When |
|---|---|
| `replaced` | Another entry replaces it. Nothing else is said of it |
| `in conflict` | It conflicts with another entry, and neither is replaced |
| `waiting` | An issue it waits on is open |
| `due another look` | An issue it waited on is closed |
| `narrowed` | Another entry, not replaced itself, narrows it |
| `no later link recorded` | None of these |

- **A replaced entry's own links no longer count**, but for what it replaced: where C replaces B and B replaced A, A stays `replaced`.
- **Only the user's entry replaces or narrows the user's.** One signed as the planner's, or with no recorded author, that would is refused. When the user made the decision that has no recorded author, the planner records it again with the user's line and links the new entry. Where the target has no recorded author, the link is taken and the answer says so in `authorNotRecorded`.
- **The rule holds on each read too.** An entry can become the user's after the link was written, as when the user edits it on GitHub. A link the rule would refuse now no longer replaces or narrows: both entries read `in conflict`, with the link's reason, until the user settles it. The row keeps its kind, and a tool that gives the link itself, such as `issue_get`, adds `"readsAs": "conflicts_with"`.
- **A `replaces` or `narrows` link between two of the user's entries is never removed.** Without it, the user's decisions would say something else, so the removal is refused and writes nothing. When the user changed their mind, the planner asks, records their answer as a new decision with the user's line and links that. Any other link may be removed, one that reads as a conflict included.
- **An entry never replaces one recorded after it.** That link is refused. Narrowing goes either way.
- **Also refused:** a target the record lacks or of the wrong type for the kind, a link to itself, a `replaces` link that closes a circle, and any link by a [consultant](ROLES.md). A refused link refuses the whole note.
- **Example.** The user decides "default to dark" and the planner records it with a `replaces` link to "default to Auto", which then reads `replaced`, by which decision and why. A third decision, on fonts, keeps `no later link recorded`.
- **Edge case.** A decision of the planner's replaces another by mistake. `decision_link` removes the link, the earlier one reads as before, and the history keeps both steps.

### What rests on a decision

**Started from a decision, or from a note with a link, `change_trace` also gives `affected`: the work to look at again before the decision changes.** Each list is newest first. The Trace page names them Open Work, Merged, Worth Another Look, Follow-ups and, apart from these, Possible Connections.

| List | What it holds |
|---|---|
| `openWork` | Open issues, tasks whose work is not on the base branch yet, a done one included, and open pull requests that no task stands for |
| `merged` | Tasks whose work is [merged](#when-a-trace-calls-work-merged), with their pull requests, and merged pull requests that no task stands for: changes worth another look. Also what the decision applies to that was closed or given up, as below |
| `followUps` | The decisions and notes that narrow it, conflict with it or replace it, those it narrows or replaces, those that wait on the listed work, and the open issues blocked by an issue whose work is listed |
| `possible` | What only mentions it in text, written or changed after it. What names the decision itself comes before what names only its issue |

Only a row of the record confirms an entry of the first three, and `because` names each such row: its `relation`, the record it goes `from` and the one it goes `to`, and the `reason` a decision link gives.

| `relation` | Confirms |
|---|---|
| `applies_to` | The issue it applies to with each of its tasks: an open one under `openWork`, a closed one only where it has no task, under `merged` with its pull requests; the task; or the pull request's tasks, and the pull request itself where it has none or only abandoned ones |
| `own_issue` | A task of the decision's own issue, started after the decision was recorded |
| `parent` | A sub-issue of that issue, at any depth: itself, when it is open and was opened after the decision, and its tasks started after it |
| `narrows`, `conflicts_with`, `replaces` | The entry at the link's other end, as [`change_trace` counts links](#a-decision-links-to-what-it-concerns) |
| `waits_on` | The entry that waits on the decision's issue or on an issue whose work is listed, and the one on such an issue that waits on any other |
| `blocked_by` | The open issue that an issue with listed work blocks |

- **A mention is a possible connection, never a link.** It is the decision's record id, or its issue's address or `owner/repo#N`, in an issue's title or body, a note, a decision or a task's spec, code fences included. A bare `#N` counts only in a text of the same repo. `where` gives which of the two it `names`, the field, its line and the words found. tmb looks for mentions at each read and stores none.
- **A possible connection is later than the decision.** What was written before it cannot rest on it, so an older text counts only where the record shows that it changed since. Entries on the decision's own issue are left out, as the trace shows that issue.
- **Listed once.** Work that a row confirms is not repeated under `possible`. An abandoned task is in no list unless the decision applies to that task itself, and neither is work that only shares a session, a conversation, an area, a label or a milestone.
- **Each `applies_to` link ends in an entry.** An abandoned task stands for no other record. A pull request closed without a merge, and an abandoned task the decision applies to itself, are listed with their state: under `openWork` while an issue of theirs is open, else under `merged`, as a closed issue is.
- **After the decision is replaced**, what it applies to stays listed: that is the work the change concerns.
- **Example.** One issue settles what vendor means. A filter by vendor is built and merged under a second issue, whose note assumes a vendor until a third issue records it: the note has a `waits_on` link to the third. The filter's spec names the decision, so from the decision its task is under `possible`. Once an `applies_to` link joins the decision to the filter's issue, the task is under `merged`, with that link as its reason, and the note is a follow-up, with its `waits_on` link. When the third issue closes, a trace from it shows the note in `linkedEntries` as `due another look`, with the filter's issue.
- **Edge case.** A task of the decision's issue started before the decision is not confirmed, and it is not under `possible` either: `work` shows it.
- **Edge case.** An answer over the limit of 20,000 characters loses `possible` first, then all but the first line of the other decisions and of the parents' bodies, then its other lists. Confirmed entries go last, and `answer_cut` then counts those left out.

## Details: schema

Everything above is the high level: what the record is for and its rules. From here down is the detail: every table, column, index and trigger, and the rules the data keeps.

The record is one SQLite file, `.tmb/trajectory.db`, in the workspace folder and left out of git. Its schema is `src/engine/record/schema.ts`, at `SCHEMA_VERSION = 86` (`PRAGMA user_version`). Before an upgrade changes that schema, tmb copies the record to `.tmb/trajectory.before-upgrade.db` ([1_INSTALL.md](../flows/1_INSTALL.md#the-record-follows-the-program)). The code graph has its own file and schema ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#schema)); no foreign key crosses between the two.

**This section is the one schema the record is built to.** A table or column marked Planned, with its issue, is not built yet; one marked "goes" is built and will be removed. Everything unmarked is built. A schema change updates this section in the same pull request. [tests/lint/record-schema.test.ts](../../tests/lint/record-schema.test.ts) checks this section against a fresh store in both directions: every table, column with its type and null-ness, index and `SCHEMA_VERSION`, honouring the Planned and Goes marks.

The record is tmb's cold memory ([`MEMORY.md`](MEMORY.md)): the only source of truth for workflow state. Its tables fall into four groups:

- **Events** — `events`, append-only. Every write to the record is one event; nothing else is the source of truth.
- **Projections** — each row is the current state of one record, folded from its events. They can be emptied and rebuilt from `events`. Built: `issues`, `comments`, `features`, `tasks`, `runs`, `check_runs`, `reviews`, `gate_decisions`, `waivers`, `review_marks`, `setting_changes`, `freezes`, `feedback_reports`, `imports`, `role_changes`, `roles`, `pull_requests`, `milestones`, `repos`, `remotes`, `conversations`, `sessions`, `issue_links`, `docs`, `extensions`, `failed_checks`, `failed_check_pull_requests`, `passed_checks`, `pull_request_reviews`, `pull_request_commits`, `pull_request_tasks`, `labels`, `releases`, `accounts`, `pending_changes`, `messages`, `questions`, `pending_posts`, `remote_edits`, `local_runs`, `decision_links`.
- **Search** — `search`, one full-text index, with `search_entries`, which names each entry. The index keeps no text: [it reads them](#search) from the projections.
- **Not folded from events** — `meta`, the record's own facts, `sync_state`, where each poll of the remote stopped, `remote_guards`, the values nothing writes on the remote without the user's answer, `deliveries`, what each planner session is to be told of, `message_routes`, the first directed BoToB routes, `botob_bindings`, `botob_wake_routes` and `botob_comment_routes`, verified enrollment and per-recipient BoToB service wakes for messages and for comments, `prices` and `exchange_rates`, copied from the public price file and append-only, `models` and `model_builds`, the models that ran and the exact builds of the local ones, `model_requests`, `usage_groups` and `request_sources`, [the requests models answered](#model_requests), `request_reports`, [what a provider reports of them](#request_reports), and `pending_gate_calls` and `allowed_gate_calls`, [the gate's calls](#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason) not answered yet and the newest allowed one of each kind. A rebuild leaves them alone.

```mermaid
flowchart LR
    W["A write"] --> E["events (append-only)"]
    E -->|"same fold, live or rebuild"| P["projections"]
    E -->|"titles and bodies"| S["search"]
    Y["The syncer"] -->|"a change on the remote"| W
    Y --> T["sync_state"]
    Y -->|"the published price file"| Q["prices, exchange_rates (append-only)"]
    E -->|"a model ID named first, live only"| M["models"]
```

### Design requirements

Every table, and every change to one, meets these requirements.

- **The work's history.** The record exists to keep the history of the work. Every table either records a step in it (a fact) or describes something that takes part in it (a dimension). Anything else does not belong in it: a setting's value is in the config, and a choice is never a column.
- **Consistency.** A projection table is plural and its record kind is the singular: `tasks` → `task`, `check_runs` → `check_run`. Every projection row carries its id, `created_by` (the JSON actor of its first event) and `created_at` (that event's time). Ids are ULIDs, never autoincrement.
- **Room to grow.** A new session, host, vendor, role, remote or record kind is new rows, never a reshaped table. The schema checks shape only: valid JSON, a text that is not blank, which columns are set together. Every list of values is checked in tmb's code, by the fold or by the code that writes it ([ENUMS.md](../contributing/ENUMS.md)), so no list of values is a CHECK, but for two of [`messages`](#messages): which states a message may have depends on its kind, and only the user's notice names no session.
- **Nothing lost for want of a column.** A fact with no column stays in its event's data. A column added later is folded from the events already kept, so the schema can start small.
- **Fits the remote, names no vendor.** A mirrored row keeps the remote's own id, state and words as text. No column or table is named after a vendor, and which remote a row came from is on the row.
- **Local first.** No table needs a remote. On a table that holds local rows (issues, comments, milestones), every column that describes the remote is nullable, and a row with no `remote_id` is local. The tables only a remote fills (`pull_requests`, `failed_checks`, `passed_checks`, `pull_request_reviews`, `labels`, `releases`, `accounts`, `pending_changes`, `remote_edits`, `remote_guards`, `remotes`, `sync_state`) stay empty without one.

### Diagram

A solid line is a required link and a dashed line an optional one, as mermaid draws them. Every foreign key refuses the delete of a row that another row points at (`ON DELETE NO ACTION`), and the record opens with `foreign_keys = ON`. The links to `remotes` are checked when their transaction ends rather than at each statement: a rebuild replays an event from before version 20 that named the remote by its text, then the upgrade's event that points it at its row. The links to `sessions` are checked the same way: a rebuild replays a freeze from before version 23 that named a session by a text no row matches, then the upgrade's event that clears it. So are a review's link to its task and the links of a gate decision, `pending_gate_calls` and `allowed_gate_calls` to a session and a run. So is every link of `messages`, `deliveries`, `message_routes`, `botob_bindings` and `botob_wake_routes`, and a usage group's link to its run or session. A rebuild replays `runs`, `sessions` and `messages` while retaining the delivery, binding and usage records.

**A rebuild checks every link once, when its transaction commits.** The log of a record split off from another one may give an issue a milestone whose own entry stayed with the other record, and a later entry gives it the right one. So only the finished tables count: a link still broken then fails the rebuild, which changes nothing.

```mermaid
erDiagram
    issues ||--o{ tasks : "has"
    issues |o--o{ comments : "has"
    features |o--o{ tasks : "merges in"
    tasks |o--o{ tasks : "replaces"
    tasks |o--o{ runs : "worked by"
    features |o--o{ runs : "reviewed by"
    tasks ||--o{ check_runs : "checked by"
    runs |o--o{ reviews : "wrote"
    runs ||--o{ questions : "asked"
    runs ||--o| local_runs : "served locally as"
    models ||--o{ model_builds : "built as"
    model_builds |o--o{ local_runs : "ran in"
    runs |o--o{ usage_groups : "used"
    sessions |o--o{ usage_groups : "used"
    usage_groups ||--o{ model_requests : "groups"
    request_sources ||--o{ model_requests : "names the ids of"
    runs ||--o{ request_reports : "was reported on in"
    model_requests |o..o| request_reports : "has the id of"
    features |o--o{ reviews : "judged"
    tasks |o--o{ reviews : "judged"
    reviews |o--o{ reviews : "carried from"
    milestones |o..o{ issues : "groups"
    repos ||..o{ milestones : "holds"
    repos ||--o{ labels : "holds"
    repos |o--o{ issues : "holds"
    repos ||..o{ pull_requests : "holds"
    repos ||--o{ docs : "describes"
    repos |o--o{ features : "cut in"
    repos |o--o{ tasks : "cut in"
    repos |o..o{ setting_changes : "set for"
    repos ||--o{ remotes : "has"
    remotes |o--o{ issues : "mirrors"
    remotes |o--o{ comments : "mirrors"
    remotes |o--o{ pull_requests : "mirrors"
    remotes |o--o{ milestones : "mirrors"
    remotes |o--o{ labels : "mirrors"
    repos ||--o{ releases : "holds"
    repos ||--o{ accounts : "names"
    remotes ||--o{ releases : "mirrors"
    remotes ||--o{ sync_state : "polled as"
    issues ||--o{ issue_links : "from"
    issues ||--o{ issue_links : "to"
    issues ||--o{ pending_changes : "changed by"
    issues ||--o{ remote_guards : "guarded by"
    issues |o--o{ pending_posts : "posted by"
    comments |o--o{ pending_posts : "posted by"
    comments ||--o{ decision_links : "linked by"
    issues |o--o{ remote_edits : "edited in"
    comments |o--o{ remote_edits : "edited in"
    pull_requests |o--o{ comments : "has"
    pull_requests |o--o{ failed_checks : "failed"
    repos ||--o{ failed_checks : "failed in"
    remotes |o--o{ failed_checks : "failed on"
    failed_checks ||--o{ failed_check_pull_requests : "tied by"
    pull_requests ||--o{ failed_check_pull_requests : "tied to"
    pull_requests ||--o{ passed_checks : "passed"
    pull_requests ||--o{ pull_request_reviews : "reviewed in"
    pull_requests ||--o{ pull_request_commits : "holds"
    pull_requests ||--o{ pull_request_tasks : "traced by"
    tasks ||--o{ pull_request_tasks : "traced to"
    features |o--o{ pull_requests : "carried by"
    tasks |o--o{ pull_requests : "carried by"
    sessions |o--o{ sessions : "started"
    conversations |o--o{ sessions : "holds"
    sessions |o--o{ messages : "sent"
    sessions |o--o{ messages : "addressed in"
    sessions |o--o{ messages : "holds"
    messages ||--o{ messages : "starts the thread of"
    issues |o--o{ messages : "discussed in"
    events |o--o{ messages : "asked about in"
    sessions ||--o{ deliveries : "told by"
    events ||--o{ deliveries : "delivered as"
    messages |o--o{ deliveries : "delivered as"
    messages ||--o| message_routes : "woken for by"
    sessions ||--o{ message_routes : "woken by"
    sessions ||--o| botob_bindings : "enrolled as"
    messages ||--o{ botob_wake_routes : "woken for by"
    sessions ||--o{ botob_wake_routes : "woken by"
    events ||--o{ botob_comment_routes : "woken for by"
    sessions ||--o{ botob_comment_routes : "woken by"
    sessions |o--o{ runs : "started"
    sessions |o--o{ tasks : "started"
    sessions |o--o{ gate_decisions : "asked in"
    runs |o..o{ runs : "resumed from"
    runs |o--o{ gate_decisions : "about"
    sessions |o--o{ pending_gate_calls : "asked in"
    sessions |o--o{ allowed_gate_calls : "asked in"
    runs |o--o{ allowed_gate_calls : "about"
    docs |o--o{ tasks : "implemented by"
    tasks |o--o{ waivers : "waived"
    features |o--o{ waivers : "waived"
    features |o--o{ review_marks : "marked"
    tasks |o--o{ review_marks : "marked"
    waivers |o--o{ waivers : "carried from"
    sessions |o--o{ freezes : "asked in"
    issues |o--o{ feedback_reports : "filed as"
```

### Tables

In each table an empty last cell means built. In a Planned column, "Goes" marks a column that is built and will be removed, and any other entry names the issue that will build the column; a planned change to a built column is said in its Holds cell.

#### `events`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK | A ULID |  |
| `record_kind` | TEXT | NOT NULL | One of `issue`, `comment`, `task`, `run`, `check_run`, `review`, `gate_decision`, `feature`, `waiver`, `review_mark`, `setting_change`, `freeze`, `feedback_report`, `import`, `role_change`, `role`, `repo`, `remote`, `milestone`, `pull_request`, `session`, `issue_link`, `doc`, `extension`, `failed_check`, `pull_request_review`, `label`, `release`, `passed_check`, `account`, `pending_change`, `message`, `question`, `pending_post`, `remote_edit`, `decision_link`, checked by the engine. Old `audit` events stay and the fold skips them. Planned: one kind per planned projection |  |
| `record_id` | TEXT | NOT NULL |  |  |
| `type` | TEXT | NOT NULL | `created`, `updated` or `accounts_named` |  |
| `data` | TEXT | NOT NULL | The entry's values, a JSON object. A packed value reads `"(packed)"` here. CHECK `json_valid(data)` |  |
| `packed` | BLOB | nullable | The entry's long values, compressed ([how an entry is stored](#how-an-entry-is-stored)). NULL when none is packed |  |
| `actor_kind` | TEXT | NOT NULL | `human`, `agent`, or `tmb` for a write no person or agent made |  |
| `actor_role` | TEXT | nullable | `planner`, `worker`, `reviewer` or a role the project created, checked by the engine; rows of earlier versions may hold `curator` |  |
| `actor_host` | TEXT | nullable |  |  |
| `actor_source` | TEXT | nullable | Which part of tmb wrote it: `syncer`, `upgrade` or `lifecycle`. Set only for a `tmb` actor |  |
| `actor_session` | TEXT | nullable | The `sessions.id` of the session the agent acted in. NULL for the user at a terminal and for tmb, for an agent whose host gave no session id, and on every event from before version 23. CHECK: set only for an `agent` actor |  |
| `actor_remote` | TEXT | nullable | On an event the syncer wrote, the remote account that made the change, when the remote says who: the author of a new item, and the login its timeline names for a change. NULL when nothing names one. Set only for tmb's syncer |  |
| `at` | TEXT | NOT NULL |  |  |

Table constraint: a `human` actor has no role and no host; an `agent` actor has both; a `tmb` actor has no role and no host, and has a source. A NULL host on an agent, or a NULL source on tmb, is refused.

- **Example.** An upgrade moves a fact to a new record. It writes the event as `tmb`, source `upgrade`.
- **Example.** A teammate opens an issue on the remote. The syncer writes one `created` event: actor `tmb`, source `syncer`, `actor_remote` the teammate's account.
- **Edge case.** A pull request is merged in the browser. A list does not say who merged it, so the syncer's batched ask does, and the `updated` event that records the merge names that account. When that ask fails, the next poll asks again and writes one more `updated` event that names the account and changes no state, as events are never rewritten.
- **Who made a change.** A list gives only the new value, so the batched ask reads the item's 30 newest timeline items, and an issue's 30 newest changes of its issue fields. An `updated` event takes the login of the newest one that matches a field it changes: the state, title, labels, assignees, milestone, requested reviewers and teams, draft, lock, or an issue's pin or priority. A change of an issue field names the priority's only where it names the field `Priority`; an older server gives none. The item must be later than the `remote_updated_at` held before, or any when none was held, and not later than the one just read. GitHub dates the event of an issue field 2 to 3 seconds later than the `updated_at` the same change gives the issue (measured on 2026-12-24), so a priority's event may be later than the time just read, and counts only where it set the value read. With no such item, or one that names no login, the event names none: tmb never guesses from the item's author. Only a close or a merge then falls back to the account the ask names for it. A bot's login is kept as given.
  - **One event, several fields.** A poll writes one event for all that changed since the last one. It names the login of the newest matching item, also when another login made the other changes.
  - **Example.** Ann closes an issue at 10:00 and Bob labels it at 10:05. A poll at 10:10 writes one event with both changes, and its `actor_remote` is Bob.
  - **Edge case.** The batched ask fails. The changes are folded at once with no login, and only a close or a merge is named by a later poll.
- **An account learned later.** The `change-accounts` [backfill](#a-backfill-runs-only-on-the-users-yes) names the logins of older events. Those stay as written: one `accounts_named` event of the same record holds, in `data.accounts`, each event's id and its login. Every read of a record's events, such as `issue_history`, gives the login as the event's own `actor_remote` and leaves the `accounts_named` event out, as it is no change. The fold skips it, so a rebuild gives the same rows.
- **Edge case 1.** A write with an unknown record kind or role is still refused, by the engine.
- **Edge case 2.** A tool call or a hook names itself as tmb. The engine refuses it: only the engine's own code writes as tmb. A push hook that names tmb is taken as the user's.

##### How an entry is stored

**The full history of every record is kept: no event is removed or folded into another, and each keeps every value it was written with. Long values are only stored compressed.**

- **What is packed.** The fields `PACKED_FIELDS` names in `src/engine/record/packed-entries.ts`, such as `body`, `spec`, `commands` and `findings`, each when its JSON is longer than 200 characters. An entry that packing would not make smaller stays plain.
- **The format.** `packed` is one JSON object of an entry's packed fields, compressed with zlib (RFC 1950), which the standard library of most languages opens. Each of them keeps its place in `data` with `"(packed)"` as its value. The format never changes, as every later tmb must read it.
- **What SQL reads stays plain.** SQL sees `data` alone, so a field that any query reads, such as `state` or `title`, is never in the list, and a test holds that. A query may ask whether an entry set a field, as the names stay.
- **Reading.** Each read of whole entries in tmb's code gives the full values, in the order they were written. An entry whose `packed` cannot be read fails with an error that names the entry. It never shows the mark as if it were the value.
- **Older entries.** The upgrade to version 83 packed them, after [the copy every upgrade makes](../flows/1_INSTALL.md#the-record-follows-the-program). It is the one time that stored events were rewritten: it changed `data` and `packed` alone, read each rewritten entry back, and would have failed as a whole at the first difference. It compared the decoded text: bytes that are not valid UTF-8, which tmb never writes, would read as they did before, and not stay byte for byte the same. An entry whose JSON tmb writes in another form, such as `1.0` for `1`, stays plain.
- **Example.** A task starts with a spec of 4,000 characters. Its event holds `"spec":"(packed)"` beside the plain title and state, and the spec in `packed`. `task_history` gives the whole spec.
- **Edge case.** An issue's body is the text `(packed)`. It is short, so it is not in `packed`, and it is read as the text it is.
- **Measured.** On a copy of one real record (2027-01-01, 70,001 entries), the log's data went from 61.1 MB to 28.3 MB and the file from 155.5 MB to 119.3 MB. Every record's history and every table of a rebuild were the same before and after.

#### `issues`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `title` | TEXT | NOT NULL | CHECK `length(trim(title)) > 0` |  |
| `body` | TEXT | NOT NULL | Default `''` |  |
| `state` | TEXT | NOT NULL | Default `'open'`. `open` or `closed` |  |
| `state_reason` | TEXT | nullable | Why it closed, in the remote's words, such as completed, not planned or duplicate |  |
| `status` | TEXT | nullable | CHECK non-blank when set. Its status in GitHub's words, lower case with `_` for a space: `draft`, `backlog`, `todo`, `in_progress`, `in_review`, `done`, `not_planned`, `duplicate` ([ENUMS.md](../contributing/ENUMS.md)). The record's own writes are bound to that list, and `state` and `state_reason` agree with it; a name the syncer mirrors that is off the list is kept as it is. A local issue has one from the version-43 upgrade on, by its state and tasks; a mirrored issue stays NULL until the next poll reads every issue again |  |
| `status_category` | TEXT | nullable | CHECK non-blank when set. The category GitHub puts `status` in, by its key: `backlog`, `planned`, `started`, `completed`, `not_planned` or `duplicate` ([ENUMS.md](../contributing/ENUMS.md)). It is stored, not derived, as an organization can define status names tmb does not list. It is set in the same event as `status`: by tmb from its own map, by the syncer as the remote's answer gives it, with the map's for a listed status when the answer names none. A key off the list is kept as it is. NULL when `status` is NULL, and for a status off tmb's list whose category the remote does not name. The upgrade to version 49 set each local issue's from its status, by one `updated` event at the row's own last change; a mirrored issue stays NULL until the next poll reads every issue again |  |
| `milestone_id` | TEXT | nullable | FK → `milestones.id`. On a local issue the record sets it: issue_create and issue_update name the milestone by title, take the `milestones` row of the issue's repo with that title, made with no remote when there is none (the project folder's repo when the issue names none), and `""` clears it. On a mirrored issue the syncer sets it, as does a milestone change the remote took. The upgrade to version 37 moved each older issue's milestone text into it, by the same rules |  |
| `priority` | TEXT | nullable | `urgent`, `high`, `medium` or `low`, checked by the engine on tmb's own writes. On a mirrored issue it follows [GitHub's issue field `Priority`](#what-the-record-takes-from-a-github-issue). A remote's value outside the list, written by the syncer, is kept as it is and ordered after `low`; no priority comes last. NULL on an issue from before version 26 |  |
| `type` | TEXT | nullable | The kind of work, such as bug or feature. Set in the record or mirrored from the remote |  |
| `labels` | TEXT | NOT NULL | A JSON list of free labels. Default `'[]'`. Set in the record or mirrored from the remote |  |
| `fields` | TEXT | nullable | A JSON object of GitHub issue field name to value as text: a single select's option name, a multi-select's names joined with ", ". Under the key `projects`, an object of each GitHub Project's title to its field values ([GITHUB_FIELDS.md](GITHUB_FIELDS.md#github-projects)). CHECK valid JSON when set. NULL for a local issue, and on a mirrored one not read yet or whose remote answers no fields |  |
| `assignees` | TEXT | NOT NULL | A JSON list of remote accounts. Default `'[]'`. Set in the record or mirrored from the remote |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. The repo it belongs to, given when it is made and kept: a mirrored issue names the repo the syncer polls; a local issue the repo issue_create names, else the record's only `repos` row, else the project folder's (`.`), made for it when the record holds none; in a record of several repos issue_create refuses an issue that names none. issue_update's `repo` takes only the repo the issue names. The upgrade to version 30 filled an older issue that named none by the rules of then, in order: a mirrored issue its remote's repo, else the record's only repo when it holds exactly one, else the repo of its oldest task that names one, each by one `updated` event stamped at the issue's own last change. The upgrade to version 39 gives every issue still naming none the project folder's row, made by a `repo` event when the record holds none, by one `updated` event stamped at the issue's own last change, and makes the column NOT NULL (trustmybot/tmb#466) |  |
| `remote_url` | TEXT | nullable | Its address on the remote. UNIQUE |  |
| `remote`, `remote_id`, `remote_updated_at`, `remote_gone_at` | TEXT | nullable | [The remote columns](#the-remote-columns). All NULL for a local issue |  |
| `remote_created_at` | TEXT | nullable | When it was opened on the remote, so its age is the remote's, not the time it came in. NULL for a local issue |  |
| `remote_author`, `author_association` | TEXT | nullable | The remote account that opened it, and that account's role there, in the words `comments.author_association` has. NULL for a local issue. Together they decide what the planner is told of it ([ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it)) |  |
| `remote_closed_at` | TEXT | nullable | When it closed on the remote, which is before the poll that saw it. NULL while it is open and for a local issue |  |
| `locked` | INTEGER | nullable | 1 while its conversation is locked on the remote, else 0. NULL for a local issue |  |
| `lock_reason` | TEXT | nullable | Why it is locked, in the remote's words, such as `too heated`. NULL when the remote names no reason |  |
| `reactions` | TEXT | nullable | CHECK valid JSON when set. A JSON object of a reaction's name on the remote to its count, such as `{"+1":2}`; `{}` when it has none. NULL for a local issue |  |
| `sub_issues` | TEXT | nullable | CHECK valid JSON when set. How many sub-issues the remote counts and how many of them are completed, as `{"total":4,"completed":1}`, those the record does not hold included. NULL for a local issue |  |
| `pinned_comment` | INTEGER | nullable | 1 while a comment is pinned on it. NULL when none is, as the remote then gives nothing |  |
| `pinned` | INTEGER | nullable | 1 while it is pinned to its repository's issue list, else 0. From the [batched ask](#the-remote-columns): NULL until it next asks for the issue or a [backfill](#a-backfill-runs-only-on-the-users-yes) reads it, and for a local issue |  |
| `linked_branches` | TEXT | nullable | CHECK valid JSON when set. A JSON list of the names of the branches linked to it on the remote, the first 100; `[]` when it has none. Read with `pinned` |  |
| `decided_by` | TEXT | nullable | `human` or `planner`: whose decision it carries, by the attribution line its text ended with, or by who wrote it for a local entry with none ([ISSUES.md](ISSUES.md#whose-decision-a-post-carries)). NULL on a remote post with no line, on what tmb itself wrote, and on an older local entry |  |
| `agent_family` | TEXT | nullable | CHECK non-blank when set. The planner's family, such as Claude, from its line, or from the model or host of the agent that wrote a local entry with none. NULL for `human`, when `decided_by` is NULL, and when no family is known |  |
| `mentioned` | INTEGER | NOT NULL | DEFAULT 0, CHECK 0 or 1. 1 once its text, as the syncer read it, [mentioned the project's account](#a-mention-of-the-projects-account); an edit that removes the mention leaves it 1. 0 for a local row, and for a row held from before version 59 until its item is next read |  |
| `mentioned_teams` | TEXT | nullable | CHECK valid JSON when set. The [teams of the project's account](#a-team-of-the-projects-account) its text, as the syncer read it, mentioned: a JSON list of slugs, such as `["core"]`; an edit that removes the mention leaves it. NULL for none, for a local row, and for a row held from before version 64 until its item is next read |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |
| `updated_at` | TEXT | NOT NULL |  |  |

- **Example.** An issue an older tmb published has its `remote_id` and `remote_url` filled by one updated event, and the syncer follows it.
- **Edge case.** The repo's issues are kept in another repository. `remote_url` names that one and `repo_id` still names the code's.

#### `issue_links`

One row per link between two issues (trustmybot/tmb#402). Record kind `issue_link`. Removing a link writes an `updated` event that sets `removed_at`; adding the same link again clears it, so one pair of issues has at most one row of each kind. An issue reads its live links, both those on it and those pointing at it, and reads as blocked while one of its live `blocked_by` links points at an open issue.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `issue_id` | TEXT | NOT NULL | FK → `issues.id`. The issue the link is on |
| `kind` | TEXT | NOT NULL | `parent`, `blocked_by` or `duplicate_of` |
| `target_id` | TEXT | NOT NULL | FK → `issues.id`. UNIQUE with `issue_id` and `kind` |
| `removed_at` | TEXT | nullable | A removed link keeps its row |
| `stage` | TEXT | nullable | `implementation`, `validation` or `integration`, set on a blocked_by link only (IP-13). NULL reads as uncertain; a link the syncer mirrors, and every link from before version 38, has none. Adding a removed link again sets it anew |
| `created_by`, `created_at` | TEXT | NOT NULL |  |

- **Example.** Issue B is blocked by issue A. While A is open, the planner is shown B as blocked.
- **Edge case.** An issue links to itself, links to an issue the record does not hold, or two issues block each other by live links. The engine refuses the write.

#### `decision_links`

One row per link from a decision or a note to [what it concerns](#a-decision-links-to-what-it-concerns). Record kind `decision_link`. Removing a link writes an `updated` event that sets `removed_at`; adding it again clears it and takes the new reason, so an entry has at most one row of each kind for one target. Empty on a record upgraded to version 85.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `comment_id` | TEXT | NOT NULL | FK → `comments.id`. The decision or note the link is on; the engine refuses a mirrored comment |
| `kind` | TEXT | NOT NULL | `replaces`, `narrows`, `conflicts_with`, `waits_on` or `applies_to` |
| `target_kind` | TEXT | NOT NULL | `comment`, `issue`, `task` or `pull_request`: the record kind of the target, which the engine checks against `kind` |
| `target_id` | TEXT | NOT NULL | The target's id in the table of `target_kind`, so no FK; the engine checks that it exists. UNIQUE with `comment_id` and `kind`. CHECK `comment_id <> target_id` |
| `reason` | TEXT | NOT NULL | Why, in one line |
| `removed_at` | TEXT | nullable | A removed link keeps its row |
| `created_by`, `created_at` | TEXT | NOT NULL | Who recorded it first, and when |

- **Example.** A decision replaces an earlier one: one row of kind `replaces`, its `comment_id` the newer one.
- **Edge case.** B conflicts with A, and someone links A as in conflict with B. It is the same row, and it takes the newer reason.

#### `pending_changes`

**One row per value of a mirrored issue in each edit of the user's, written before the remote is asked.** [What becomes of one](#a-change-the-remote-did-not-take-yet-is-kept). The issue's own row keeps the remote's value until the remote took the change. A live row is `sending`, `waiting` or `conflict`, and of a value's live rows the newest, by `id`, counts; a settled row stays, and changes only where [a replaced one's own send landed](#when-an-older-change-of-a-value-ends). Record kind `pending_change`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `issue_id` | TEXT | NOT NULL | FK → `issues.id` |
| `field` | TEXT | NOT NULL | `title`, `body`, `state`, `milestone`, `type`, `labels`, `assignees` or `priority`. A status is under `state` |
| `value` | TEXT | NOT NULL | CHECK `json_valid(value)`. The value asked for, as it is sent, so [merged](#both-sides-changes-are-merged) with the remote's once that was read; the row's first event keeps it as typed: a text, a list or `null`, a milestone by the remote's own id, a state as an object of the `state` and the `status` asked for |
| `base` | TEXT | nullable | CHECK valid JSON when set. What the record held of the field when the value was asked for, never read from the issue's row later; the remote's value a list or a body was merged with since; or the value [a later write of tmb's own](#a-change-the-remote-did-not-take-yet-is-kept) set in its place. NULL when the record had never read it from the remote; the JSON `null` when it held none |
| `base_updated_at` | TEXT | nullable | The issue's `remote_updated_at` at that time |
| `asked_at` | TEXT | NOT NULL | When the value was asked for |
| `state` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#pending_changesstate--a-change-that-waits-for-the-remote) |
| `why` | TEXT | nullable | Why it waits, or how it was settled, in plain words |
| `theirs`, `theirs_changed_at`, `theirs_changed_by` | TEXT | nullable | The remote's value it is in conflict with, gave way to under an earlier build or, while it waits, is to replace as the user answered, as JSON, a milestone by its title, with when it was set and by which login |
| `token` | TEXT | nullable | Stands for `theirs`, for the user's answer |
| `sending_until` | TEXT | nullable | Set with a `sending` row and right before each send: until then the run that set it may still send the change, so no other does. It stays with the row, settled or replaced too, as the time the send ended where the remote took the value or its answer never came, and is NULL where no send may have reached the remote, or the remote took nothing. A body the remote was read to hold already is marked with the time that read began. Of a body that settles the outcomes the mark goes once the issue, read after that time, [holds one unticked](ISSUES.md#closing-an-issue). A time further ahead than a send can last, as after a clock was put back, holds nothing up |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL | `created_by` is the user who asked for it |

#### `pending_posts`

**One row per local issue, note or decision to be posted on the remote, written in the transaction of the write that asks for it.** Only a write of the user or an agent asks, while [`sync.issues.push`](CONFIG.md#sync) names its kind; for an issue with no live row, [only the user's](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind). An issue and a comment each have at most one live row, `waiting`, `sending` or `refused`; a settled row stays and never changes. Record kind `pending_post`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `issue_id` | TEXT | nullable | FK → `issues.id`. The local issue to post. CHECK exactly one of it and `comment_id` is set |
| `comment_id` | TEXT | nullable | FK → `comments.id`. The note or decision to post |
| `state` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#pending_postsstate--a-local-issue-or-comment-to-be-posted) |
| `why` | TEXT | nullable | Why it waits, was refused or was dropped, in plain words |
| `asked_at` | TEXT | NOT NULL | When it was asked for |
| `sending_until` | TEXT | nullable | Until when a send of it may run |
| `sent` | TEXT | nullable | CHECK valid JSON when set. What was sent and by which login, `sender`, so a later read recognises it on the remote. `writtenOut` in it says why issues had left the setting when the issue was written to during its send |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL | `created_by` is who asked for it |

#### `remote_edits`

**One row per edit found on the remote of a text of the user's that the record did not take before it was known who made it.** [When one is written, and how it ends](#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it). A text has at most one live row, `checking`, `open` or `kept`; one that ended stays and never changes. Record kind `remote_edit`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `issue_id` | TEXT | nullable | FK → `issues.id`. The issue whose text it is. CHECK exactly one of it and `comment_id` is set |
| `comment_id` | TEXT | nullable | FK → `comments.id`. The comment, note or decision whose text it is |
| `field` | TEXT | NOT NULL | `title` or `body`; a comment has only a `body` |
| `theirs` | TEXT | NOT NULL | The remote's text, a body without its attribution line |
| `decided_by`, `agent_family` | TEXT | nullable | What that line says, for the row to take with the text ([ENUMS.md](../contributing/ENUMS.md#issuesdecided_by--whose-decision-a-post-carries)) |
| `editors` | TEXT | nullable | CHECK valid JSON when set. The edits it was judged by, newest first: every one since the text in force, the user's own among them, or on a `taken` row the one the user alone made. Each has the `login`, `null` for an account the remote no longer names, the time, `at`, and `yours`, whether it is one of the user's logins; without `yours` it is somebody else's. On a `ticked` row each has `ticked` too, the required outcomes it ticked. NULL while the remote is still to be asked about this text |
| `sure` | INTEGER | nullable | CHECK 0 or 1, and NULL with `editors`. 1 when `editors` are all there were |
| `token` | TEXT | NOT NULL | Stands for `theirs`, for the user's answer; another text has another |
| `state` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#remote_editsstate--an-edit-on-the-remote-of-a-text-of-the-users) |
| `why` | TEXT | nullable | On a `kept` row, why the user's text was not put back on the remote; NULL before it was tried. On a `ticked` row, that its outcomes alone keep the issue open; NULL before a close was due |
| `refused` | INTEGER | nullable | CHECK 0 or 1. 1 when the remote refused the text for good, so that it is [not tried again](#a-text-the-user-kept-is-put-back-on-the-remote) until the user answers anew or the setting changes |
| `sending_until` | TEXT | nullable | Set right before each send of a `kept` text: until then it may still reach the remote, so [no newer text of the user's is sent](#a-text-the-user-kept-is-put-back-on-the-remote). NULL with no send on its way |
| `remote_updated_at` | TEXT | nullable | The remote's update time of the item when it showed this text |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

#### `remote_guards`

**One row per value of a mirrored issue that nothing writes on the remote without the user's answer.** [When one is set and goes, and what it holds back](#the-guard-of-a-value). It says what tmb does not know of the remote, so it is not folded from events, and a rebuild leaves it alone. The primary key is (`issue_id`, `field`).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `issue_id` | TEXT | NOT NULL | FK → `issues.id` |
| `field` | TEXT | NOT NULL | As in [`pending_changes`](#pending_changes) |
| `set_at` | TEXT | NOT NULL | By this machine's clock, the time after which a read must begin to end the guard: [when the send ended or its time runs out, or when the conflict was shown](#the-guard-of-a-value) |
| `sent` | INTEGER | NOT NULL | CHECK 0 or 1. 1 while the answer to a send is missing, 0 once GitHub's value was shown as a conflict |
| `read` | INTEGER | NOT NULL | CHECK 0 or 1. 1 once the record read the issue by a read that began after `set_at` |

#### `milestones`

One row per milestone. The syncer makes and changes the mirrored ones. A local one, with no remote, is made by the user on the dashboard, or by issue_create or issue_update naming a title a local issue's repo has no milestone for; the user changes its title, description and due date, closes it and reopens it on the dashboard. Each change is one event that names who made it. Record kind `milestone`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `title` | TEXT | NOT NULL | UNIQUE with `repo_id` |
| `description` | TEXT | NOT NULL | Default `''` |
| `due_on` | TEXT | nullable | CHECK the shape `YYYY-MM-DD` when set. The day it is due, under GitHub's own name for it; NULL when it has none. The upgrade to version 50 left it NULL on every row, and the next poll reads every mirrored milestone again |
| `state` | TEXT | NOT NULL | `open` or `closed` |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. A milestone belongs to exactly one repo |
| `number` | INTEGER | nullable | Its number on the remote. NULL for a local one |
| `url` | TEXT | nullable | Its page on the remote. NULL for a local one |
| `open_issues`, `closed_issues` | INTEGER | nullable | How many of its issues the remote counts as open and as closed, those the record does not hold included. NULL for a local one |
| `remote_created_at`, `remote_closed_at` | TEXT | nullable | When it was made and when it closed on the remote. NULL for a local one, and the second while it is open |
| `remote`, `remote_id`, `remote_updated_at`, `remote_gone_at` | TEXT | nullable | [The remote columns](#the-remote-columns) |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **One repo.** A goal that spans two repos is one milestone in each.
- **The due date is optional, and nothing acts on it.** It is a day, past or coming, with no time. The syncer brings in GitHub's, and a date set, moved or cleared there follows at the next poll. The user sets, changes and clears a local milestone's.
- **Example, due date.** A person picks January 18, 2027 on GitHub, which answers `2027-01-18T08:00:00Z`. The record holds `2027-01-18`.
- **Edge case, the day kept.** GitHub stores the picked day as an instant, at 00:00 to 08:00 UTC in nearly every case. The syncer keeps the day that instant names in UTC and drops the time. A date some other tool set late in the day, such as `2027-01-18T23:00:00Z`, is kept as `2027-01-18` too, whatever day it is where the reader sits.
- **Edge case, no such day.** A local due date of `2027-02-30`, a timestamp or a word is refused, naming the form, and nothing is written.
- **Example.** The user makes the local milestone "v1", retitles it "First release", then closes it. Its issues show the new title, since they hold its id, and stay open.
- **Edge case.** The user changes a milestone mirrored from a remote. The change is refused and nothing is written: it is made on the remote, and comes in with the next sync.
- **Edge case.** A new title is one another milestone of the repo has, local, mirrored or gone from its remote. The change is refused, naming the title.
- **Edge case.** An upgrade finds issues that name a milestone by text. It makes one row per name and repo and points each issue at it.
- **Edge case.** The remote has a milestone with the exact title of a row with no remote in the same repo. The syncer adopts that row, filling its remote columns, so its id and its issues stay. When GitHub instead renames a milestone the record already holds to that title, the local row becomes `<title> (local)`, or `<title> (local <short id>)` when that is taken, and keeps all else. Nothing is merged: one title need not mean one goal, and the user can move the issues.

#### `labels`

**One row per label of a repo, by its name, with its color and description**, so a page can show a label as the remote does. The syncer writes it from the lists of issues and pull requests, which say this of each label an item carries, so it costs no request of its own. Rows are never removed. Record kind `label`. An issue and a pull request still hold their labels as names, in `issues.labels` and `pull_requests.labels`, and no tool reads this table yet. The planner is not told of a new or changed label. With the `labels` kind of [the `sync` setting](#each-kind) off, the rows still come, as an item's own labels do.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id` |
| `name` | TEXT | NOT NULL | UNIQUE with `repo_id`. The name the items carry |
| `color` | TEXT | NOT NULL | As GitHub gives it: six hex digits with no `#`, such as `d73a4a` |
| `description` | TEXT | nullable | What it is for. NULL when it has none |
| `remote`, `remote_id`, `remote_updated_at`, `remote_gone_at` | TEXT | nullable | [The remote columns](#the-remote-columns). The last two stay NULL: the lists give a label no time, and one no item carries may still exist |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **Example.** An issue carries `bug` and `ui`. The poll that reads the issue writes two rows. When `bug` gets a new color, the next answer that holds an item with it changes its row by one event.
- **Edge case.** `bug` is renamed `defect` on GitHub. The next item read with it makes a `defect` row with the same `remote_id`. The `bug` row stays, since items not read again still hold that name.
- **Edge case.** A label no item carries has no row. [The kept lists](#the-read-of-a-remotes-lists) have it.
- **The upgrade to version 55** made the table empty and asked the remote for nothing. Rows come as items change, and at the latest with the next weekly full pass.

#### `repos`

**One row per repo tmb works in, so every record that belongs to a repo names it by foreign key and can be joined on it.** A single-repo project has one row. The table is identity only: a repo's policy stays in the settings ([CONFIG.md](CONFIG.md)). `tmb init` makes a row for the project folder (`.`) and for every repo of a workspace, keeping a row already there, so a second init adds none; a folder that is no repo gets none. A row is also made the first time the syncer mirrors something into a repo, a feature branch or task is cut in it, or a setting change or an import names it. Features, tasks, setting changes and imports name it by `repo_id` (trustmybot/tmb#466).

- **Example.** "Every task and pull request of this milestone's repo" is one join on `repo_id`.
- **Edge case.** A repo leaves the workspace. Its row stays, because its tasks still point at it.
- **Edge case.** A repo folder is renamed or moved inside the workspace. At `tmb init` run again, a new folder whose root commit is that of exactly one repo gone from the scan is that repo: its row's `path` takes the new name by one `updated` event, keeping its id, and the repo's policy moves to the new name in the `repos` setting. A repo still in the scan is never renamed, so a second clone of it is a new repo; a new folder that matches no gone repo, or several, is a new repo too.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `path` | TEXT | NOT NULL | UNIQUE. Relative to the project folder; `.` is the folder itself. Follows a rename or a move of the repo's folder inside the workspace, by an `updated` event |
| `root_commit` | TEXT | nullable | The lexicographically smallest sha `git rev-list --max-parents=0 HEAD` prints in the repo's folder, by which `tmb init` knows a renamed folder. Not unique: two clones of one project share it. Set by an `updated` event at `tmb init` while NULL and the folder has a commit. NULL on rows from before version 40 until then, and while the folder has no commit |
| `created_by`, `created_at` | TEXT | NOT NULL |  |

#### `remotes`

**One row per remote repository of a repo, so every mirrored row and every `sync_state` row names its remote by foreign key** (trustmybot/tmb#467). Record kind `remote`. The table is identity only: which remote issues come from is a setting ([CONFIG.md](CONFIG.md)). The syncer passes a remote as its text and the record finds its row by `url`, or makes it, before it writes a mirrored row or a `sync_state` row; readers get the text back through a join. A row made for no named repo belongs to the project folder's `repos` row (`.`); the syncer moves it, by one `updated` event that sets `repo_id`, to the repo it polls the remote for. An upgrade to version 20 makes one row, of the project folder's repo, for each remote a row named.

- **Example.** A fork has two rows for one repo: the fork and its upstream.
- **Edge case 1.** The remote repository is renamed. `remote_id`, which a rename does not change, is there to find the row by; nothing fills it yet, so the new name gets a row of its own.
- **Edge case 2.** A contributor's fork is not one of the project's remotes. It gets no row, and a pull request names it as text in `head_remote`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id` |
| `url` | TEXT | NOT NULL | UNIQUE. The remote repository as its host, owner and name |
| `remote_id` | TEXT | nullable | The remote's own id for the repository, which a rename does not change. NULL: nothing fills it yet |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

#### `extensions`

**One row per thing a project adds to its team: a created agent, a project skill or a published extension** ([4_EXTENDING.md](../flows/4_EXTENDING.md)). Record kind `extension`.

- **Example 1.** The planner creates an agent with `team_role_create`. Its row is made by the planner, with no approval asked, and each run of that agent names it in `runner` ([Created agents](../flows/4_EXTENDING.md#created-agents)).
- **Example 2.** The user approves a project skill or a published extension on a terminal. Its row is made by the user ([4_EXTENDING.md](../flows/4_EXTENDING.md#nothing-is-written-without-the-users-approval)).
- **Edge case 1.** An install lands but its wiring fails. The row's state is `broken`, and the next session start reports it.
- **Edge case 2.** An uninstall keeps the row, as `removed`, since its runs still name it in `runner`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `kind` | TEXT | NOT NULL | `agent`, `skill`, `tool_server` or `host_plugin` |
| `name` | TEXT | NOT NULL | UNIQUE with `kind` and `source`, a NULL source included |
| `source` | TEXT | nullable | Where it was published, with its version. `project` for a project skill, NULL for a created agent |
| `state` | TEXT | NOT NULL | `installed`, `broken` or `removed` |
| `attachments` | TEXT | NOT NULL | A JSON list: each role it is attached to and what was wired, so an uninstall reverses exactly that. On a skill's row, the first entry holds `roles`, `sha256` (the approved files' hash), `copies` (the skill folders tmb holds copies in, relative to the project with `/`), and for a published skill `commit`; rows written by an older build may omit `copies` (and `sha256` on a project skill). On an agent's row, it also marks a consultant; only tmb writes it, so the engine trusts the mark ([Consultants](../flows/4_EXTENDING.md#consultants)). Default `'[]'` |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

#### `comments`

Named `discussions` before version 32, its indexes too; an older event names its record kind `discussion` and reads as `comment`.

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `issue_id` | TEXT | nullable | FK → `issues.id`. The issue it is on. CHECK: exactly one of `issue_id` and `pull_request_id` is set, and the engine refuses neither or both. Every row from before version 28 names its issue |  |
| `pull_request_id` | TEXT | nullable | FK → `pull_requests.id`. The pull request it is on, in place of an issue. NULL on every row from before version 28 |  |
| `kind` | TEXT | NOT NULL | `note`, `decision`, or `comment` for one mirrored from the remote. Only the syncer writes a comment |  |
| `body` | TEXT | NOT NULL | CHECK `length(trim(body)) > 0`. A note's and a decision's body never changes; a comment's body follows the remote's |  |
| `remote_author` | TEXT | nullable | The remote account that wrote a comment |  |
| `author_association` | TEXT | nullable | That account's role on the remote, in the remote's words (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, FIRST_TIME_CONTRIBUTOR, FIRST_TIMER, NONE, MANNEQUIN). With the login it decides what the planner is told of a post ([ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it)); NULL reads as unknown, on every comment from before version 42 and where the remote names none | |
| `remote`, `remote_id`, `remote_updated_at`, `remote_gone_at` | TEXT | nullable | [The remote columns](#the-remote-columns). All NULL for a note and a decision, but one [posted](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind), by this tmb or an older one |  |
| `remote_created_at` | TEXT | nullable | When a comment was written on the remote, or a note or a decision posted there. NULL for any other note and decision |  |
| `url` | TEXT | nullable | A comment's page on the remote, a posted note's or decision's too. NULL for any other note and decision |  |
| `review_comment` | INTEGER | nullable | 1 for a review comment, written on a pull request's change, and 0 for any other comment. NULL for a note and a decision |  |
| `path` | TEXT | nullable | The file a review comment is on. NULL for any other row |  |
| `line`, `start_line` | INTEGER | nullable | The line a review comment is on; when it is on several, the last and the first. NULL for any other row, and where the remote names none, as on a whole file |  |
| `side`, `start_side` | TEXT | nullable | The side of the diff `line` and `start_line` are on, in the remote's words, `LEFT` or `RIGHT` |  |
| `subject_type` | TEXT | nullable | Whether a review comment is on a `line` or on the whole `file`, in the remote's words |  |
| `reply_to` | TEXT | nullable | The number the remote gives the review comment this one replies to, which ends that comment's `url`. It is not its `remote_id`, which the list does not give |  |
| `remote_review_id` | TEXT | nullable | The number the remote gives the review a review comment belongs to, which ends the `url` of its [`pull_request_reviews`](#pull_request_reviews) row. It is not that row's `remote_id` |  |
| `commit_sha`, `original_commit_sha` | TEXT | nullable | The commit a review comment is on now, and the one it was written on |  |
| `diff_hunk` | TEXT | nullable | The lines of the diff around a review comment, whole |  |
| `reactions` | TEXT | nullable | CHECK valid JSON when set. As [`issues.reactions`](#issues) |  |
| `pinned`, `minimized` | INTEGER | nullable | 1 while a comment is pinned on its issue, and while it is hidden on the remote. NULL when it is not, as the remote then gives nothing. A review comment's `minimized` comes with its thread, and is then 0 when it is not hidden |  |
| `minimized_reason` | TEXT | nullable | Why it is hidden, in the remote's words in lowercase, such as `spam` or `outdated` |  |
| `thread_resolved`, `thread_outdated` | INTEGER | nullable | 1 while the thread a review comment is in is resolved, and while the change moved on past it; else 0. Every comment of a thread has the same two. NULL for any other row, and until the [batched ask](#the-remote-columns) reads its thread |  |
| `thread_resolved_by` | TEXT | nullable | The remote account that resolved the thread |  |
| `decided_by` | TEXT | nullable | `human` or `planner`: whose decision it carries, by the attribution line its text ended with, or by who wrote it for a local entry with none ([ISSUES.md](ISSUES.md#whose-decision-a-post-carries)). NULL on a remote post with no line, on what tmb itself wrote, and on an older local entry |  |
| `agent_family` | TEXT | nullable | CHECK non-blank when set. The planner's family, such as Claude, from its line, or from the model or host of the agent that wrote a local entry with none. NULL for `human`, when `decided_by` is NULL, and when no family is known |  |
| `mentioned` | INTEGER | NOT NULL | DEFAULT 0, CHECK 0 or 1. 1 once its text, as the syncer read it, [mentioned the project's account](#a-mention-of-the-projects-account); an edit that removes the mention leaves it 1. 0 for a local row, and for a row held from before version 59 until its item is next read |  |
| `mentioned_teams` | TEXT | nullable | CHECK valid JSON when set. The [teams of the project's account](#a-team-of-the-projects-account) its text, as the syncer read it, mentioned: a JSON list of slugs, such as `["core"]`; an edit that removes the mention leaves it. NULL for none, for a local row, and for a row held from before version 64 until its item is next read |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |
| `updated_at` | TEXT | nullable | When a comment last changed |  |

- **Example.** A comment is edited on the remote. The row's body follows it, and each version stays in `events`.
- **Edge case.** A decision is local even on a mirrored issue, unless `sync.issues.push` names `decisions`. The syncer then [posts it](#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind), which fills its remote columns and its `url` by one `updated` event, and changes nothing else of it.
- **Edge case.** An older tmb published a note or a decision: one `updated` event filled its `remote` and `remote_id` and carries its address, `remote_url`, in the event's data only, since the table keeps an address only for a comment, in `url`, so `issue_history` shows it. The syncer then meets it as a held row, whose text changes only by [the user's own edit of it](#an-edit-of-the-users-text-is-taken-only-when-the-user-made-it). Its comment may hold the text in another form: where GitHub says that it was never edited, nothing is taken and nothing is asked.

#### `pull_requests`

One row per pull request, made by the syncer (trustmybot/tmb#405), which links it to the work it delivers when it can ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#merge-gate)). A feature branch or task keeps no address of its own: its pull request is the newest row whose `link_source` is `tmb`. The syncer finds a row by `url`, which is unique, and fills in its remote columns; it never makes a second row for it. Once the row has a remote id, the pull request whose end settles a feature branch is matched to the feature's current row by that id, so a url changed by a rename or a transfer still settles it; the url is the fallback for a row with no remote id yet. An upgrade to version 21 made a row, or linked the syncer's, for each address a feature or task kept in its former `pr_url` column. Record kind `pull_request`. `closes`, `review_decision` and `checks` come from the syncer's batched ask, for a pull request a list showed as new or changed, or showed open for one held from before `closes_read`; a value that did not change writes nothing. Its comment is the `comments` rows that name it, oldest first, which search finds with no issue (trustmybot/tmb#411). The syncer mirrors the remote's comments on it, review comments on a line of the change included, onto it by `pull_request_id`; one whose pull request the record does not hold yet waits for a later poll and is never put under an issue (trustmybot/tmb#70).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `url` | TEXT | NOT NULL | UNIQUE |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id` |
| `feature_id` | TEXT | nullable | FK → `features.id` |
| `task_id` | TEXT | nullable | FK → `tasks.id`. At most one of `feature_id` and `task_id` is set; a pull request of no work of tmb's has neither |
| `link_source` | TEXT | nullable | How that link was made: `tmb`, `commit` or `branch_name` ([the rule](#a-pull-request-is-linked-to-its-work-by-evidence)), checked by the engine. NULL exactly when it has none. The upgrade to version 53 marked each link already there `tmb` |
| `author` | TEXT | nullable | The remote account that opened it. Every pull request names it, tmb's own work included. NULL until the syncer reads a pull request tmb recorded as it opened it, on one of tmb's own work held from before tmb kept its author until it next changes or the [`list-fields` backfill](#a-backfill-runs-only-on-the-users-yes) reads it, and on one whose account no read has named. It follows a renamed account, and a name it holds stays once GitHub names none, as after the account is deleted |
| `closes` | TEXT | NOT NULL | A JSON list of the numbers of the issues it closes, such as `[12, 15]`. Default `'[]'` |
| `closes_read` | INTEGER | nullable | 1 once a read gave its closing issues, so an empty `closes` means it closes none. NULL means not read yet, or GitHub did not give the list. 0 once the pull request changed and the list could not be read again |
| `remote_created_at` | TEXT | nullable | When it was opened on the remote. NULL until the syncer reads it |
| `head_remote` | TEXT | nullable | The remote repository its branch is in, as text. It differs from `remote` for a fork |
| `state` | TEXT | NOT NULL | `open`, `merged` or `closed` |
| `draft` | INTEGER | NOT NULL | 1 while it is a draft. Default 0 |
| `head_commit` | TEXT | nullable | The commit at its tip when last seen |
| `title`, `body` | TEXT | nullable | Its title and text. `body` is NULL when it has none |
| `base_branch`, `head_branch` | TEXT | nullable | The branch it merges into and the branch it is from. A retarget on the remote changes the first. The upgrade to version 52 filled these two and `title` from the row's own events, which held them before the row did |
| `author_association` | TEXT | nullable | The opener's role on the remote, in the words `comments.author_association` has |
| `requested_reviewers`, `requested_teams` | TEXT | nullable | CHECK valid JSON when set. JSON lists of the remote accounts asked to review it, and of the teams by the name in their address |
| `remote_closed_at`, `remote_merged_at` | TEXT | nullable | When it closed and when it merged on the remote. A merged one has both |
| `merge_commit` | TEXT | nullable | The commit its merge made. NULL until it is merged: the trial merge GitHub names before that is not kept |
| `auto_merge` | TEXT | nullable | How it merges by itself once it may, in the remote's words, such as `squash`. NULL when that is not turned on |
| `locked` | INTEGER | nullable | As [`issues.locked`](#issues) |
| `lock_reason` | TEXT | nullable | As [`issues.lock_reason`](#issues) |
| `commit_count`, `additions`, `deletions`, `changed_files` | INTEGER | nullable | How many commits it holds, how many lines it adds and removes, and how many files it changes. From the [batched ask](#the-remote-columns), as are the columns from `mergeable` to `commits_cut` below: NULL until it next asks for the pull request or a [backfill](#a-backfill-runs-only-on-the-users-yes) reads it, or when the remote does not give the field |
| `mergeable`, `merge_state` | TEXT | nullable | Whether it can merge, and how it stands, in the remote's words in lowercase ([ENUMS.md](../contributing/ENUMS.md#canonical-enum-tables)). A snapshot of the last ask, not kept fresh between asks: GitHub works them out late and says `unknown` until then |
| `in_merge_queue` | INTEGER | nullable | 1 while it waits in the merge queue, else 0, also once it ended. The queue is read only of an open one, so one that had ended before its first read keeps NULL |
| `merge_queue_position` | INTEGER | nullable | Its place in the merge queue. NULL when it is in none |
| `reactions` | TEXT | nullable | CHECK valid JSON when set. As [`issues.reactions`](#issues) |
| `reviews_cut` | INTEGER | nullable | 1 when it has more reviews than the 50 newest, which are all one ask reads; else 0 |
| `review_threads_cut` | INTEGER | nullable | 1 when it has more review threads than the 30 newest one ask reads, or a thread more than its first 20 comments, so the marks of the others are not read; else 0 |
| `commits_cut` | INTEGER | nullable | 1 when it has more commits than the first 100, which are all one ask reads; else 0, also when it has none. NULL until its [list of commits](#pull_request_commits) is read |
| `labels`, `assignees` | TEXT | nullable | JSON lists of its labels and of the remote accounts it is assigned to. NULL until the syncer reads it |
| `milestone_id` | TEXT | nullable | FK → `milestones.id`. Its milestone, read with `labels`: NULL while `labels` is NULL means not read yet, else that it has none |
| `review_decision`, `checks` | TEXT | nullable | The remote's review decision and the result of the checks on its head commit, when last seen, in the remote's words in lowercase: such as `approved`, `changes_requested` or `review_required`, and `success`, `failure` or `pending`. NULL when the remote gives none |
| `remote`, `remote_id`, `remote_updated_at`, `remote_gone_at` | TEXT | nullable | [The remote columns](#the-remote-columns) |
| `decided_by` | TEXT | nullable | `human` or `planner`: whose decision the post on the remote says it is, by its attribution line ([ISSUES.md](ISSUES.md#whose-decision-a-post-carries)). NULL when no line was read |
| `agent_family` | TEXT | nullable | CHECK non-blank when set. The family the planner's line names, such as Claude. NULL for `human` and when no line was read |
| `mentioned` | INTEGER | NOT NULL | DEFAULT 0, CHECK 0 or 1. 1 once its text, as the syncer read it, [mentioned the project's account](#a-mention-of-the-projects-account); an edit that removes the mention leaves it 1. 0 for a local row, and for a row held from before version 59 until its item is next read |
| `mentioned_teams` | TEXT | nullable | CHECK valid JSON when set. The [teams of the project's account](#a-team-of-the-projects-account) its text, as the syncer read it, mentioned: a JSON list of slugs, such as `["core"]`; an edit that removes the mention leaves it. NULL for none, for a local row, and for a row held from before version 64 until its item is next read |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **What makes one tmb's own work.** An agent recorded it as it opened it (`created_by` is an agent) and `link_source` is `tmb`, whoever its author is: its text is never told as someone else's post, and a backfill counts it as the user's. Only a tmb from before trustmybot/tmb#901 recorded one so. Any other is judged by its author, also one the syncer made that tmb linked, as is every one opened since. One that tmb linked and that names no author counts as tmb's own; one that tmb did not link and that names none is an unknown account's.
- **Example.** `account` is `ana`, and the planner opens a feature branch's pull request with a tool signed in as `tmb-bot`. The next sync makes its row, names `tmb-bot` as its author and links it to the branch, and it is [judged as `tmb-bot`'s post](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it): with the role COLLABORATOR its text is given as a member's, with the role NONE it is withheld as a stranger's. Which such login belongs in `account`: [CONFIG.md](CONFIG.md#account). A row an older tmb recorded itself as it opened the pull request stays tmb's own, also with `tmb-bot` as its author and not in `account`.
- **Edge case.** A contributor opens a pull request from their fork. The row has their account as `author`, their fork as `head_remote`, and no task, unless its head commit is tmb's.

#### `pull_request_reviews`

**One row per review of a pull request on the remote, with its verdict and text**, written by the syncer from the batched ask. Rows are never removed. Record kind `pull_request_review`. The verdict of tmb's own reviewer is in [`reviews`](#reviews), never here. A review's comments on lines of the change are `comments` rows. The planner is told of a submitted review once, on a pull request tmb linked to a feature branch or a task: who reviewed, their role, the verdict, the address, and the text unless its writer's is withheld ([ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it)). A later change of its verdict, such as a dismissal, is told once too. It is not told of a review by the project's own account, one begun and not submitted (`pending`), one on a pull request [linked by evidence](#a-pull-request-is-linked-to-its-work-by-evidence) or to no work, one whose text alone changed, or one a [backfill](#a-backfill-runs-only-on-the-users-yes) read: that one's event is marked `past`, which is no column ([ENGINE.md](ENGINE.md#tmbs-own-events)). It is a table of its own because a review has a verdict and may have no text, and a comment has no verdict and never a blank text.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `pull_request_id` | TEXT | NOT NULL | FK → `pull_requests.id` |
| `remote_id` | TEXT | NOT NULL | UNIQUE. The remote's own id for the review |
| `state` | TEXT | NOT NULL | The remote's word in lowercase, such as `approved` or `changes_requested` ([ENUMS.md](../contributing/ENUMS.md#canonical-enum-tables)) |
| `body` | TEXT | NOT NULL | Its text; empty when it has none |
| `remote_author` | TEXT | nullable | The remote account that wrote it |
| `author_association` | TEXT | nullable | That account's role on the remote, in the words `comments.author_association` has |
| `commit_sha` | TEXT | nullable | The commit it was made on |
| `submitted_at` | TEXT | nullable | When it was submitted. NULL while it is pending |
| `url` | TEXT | nullable | Its page on the remote |
| `remote_gone_at` | TEXT | nullable | When a read of all the pull request's reviews first lacked it, as for a pending one its author threw away |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **Example.** A maintainer asks for changes, then dismisses the review. The row's `state` goes from `changes_requested` to `dismissed`, and both stay in `events`.
- **Edge case.** A pull request has 70 reviews. The syncer reads the 50 newest and sets `reviews_cut` on its row. One held from before that is past the 50 keeps its row as it was last read, and is not marked gone.

#### `pull_request_commits`

**One row per commit of a pull request on the remote, in the remote's order, oldest first**, so the record can say which commits a pull request brought. The syncer writes the list whole, from the batched ask: one `updated` event of the pull request holds all the ids in `commits`, beside `commits_cut`, and its rows take the place of those held. So it has no record kind, id or times of its own. A list that did not change writes nothing, and the planner is not told of one that did.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `pull_request_id` | TEXT | NOT NULL | FK → `pull_requests.id`. PRIMARY KEY together with `position` |
| `position` | INTEGER | NOT NULL | Its place in the list, from 1 |
| `commit_sha` | TEXT | NOT NULL | The commit's id |

- **Example.** A force-push turns three commits into two. The next ask gives two ids, and the three rows become two. The older list stays in `events`.
- **Edge case.** A pull request has 250 commits. Its rows are the first 100, and `commits_cut` is 1, so its head commit is not among them: `pull_requests.head_commit` has that one.
- **The upgrade to version 54** made the table empty and asked the remote for nothing. It put each pull request held then on the list of what the `github-fields` [backfill](#a-backfill-runs-only-on-the-users-yes) owes, when that list was already made.

#### `pull_request_tasks`

**One row per task a pull request is linked to, saying how the link was made** ([the rule](#a-pull-request-is-linked-to-its-work-by-evidence)). A pull request may have many, and a task may be on many. The syncer writes a pull request's rows whole: one `updated` event of the pull request holds them all in `linked_tasks`, and they take the place of those held. So it has no record kind, id or times of its own, and the event changes no column of the pull request, `updated_at` included. Links that did not change write nothing.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `pull_request_id` | TEXT | NOT NULL | FK → `pull_requests.id`. PRIMARY KEY together with `task_id` |
| `task_id` | TEXT | NOT NULL | FK → `tasks.id` |
| `link_source` | TEXT | NOT NULL | How the link was made: `tmb` or `commit`, checked by the engine |

- **Example.** A force-push drops a task's commit from the pull request. The next ask gives the new list, and the task's `commit` row is removed; it stays in `events`.
- **Edge case.** The same happens to a task the pull request delivers. Its row is `tmb`, so it stays.
- **The upgrade to version 54** made the table empty; the `pull-request-links` backfill fills it for the pull requests held then.

#### `releases`

**One row per release of a repo on its remote, and one per tag no release is made for**, written by the syncer while [`sync.releases`](CONFIG.md#sync) is on. Rows are never removed. Record kind `release`. [What it is for](#a-merged-pull-request-is-traced-to-its-first-release).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id` |
| `tag_name` | TEXT | NOT NULL | The tag's name |
| `name` | TEXT | nullable | The release's title; NULL when it has none |
| `commit_sha` | TEXT | nullable | The commit the tag is on. NULL for a draft, and for a release whose tag was not read yet |
| `target_branch` | TEXT | nullable | What GitHub calls `target_commitish`: the branch the tag was made from, or a commit's id when it was made from one |
| `draft`, `prerelease` | INTEGER | nullable | 0 or 1 |
| `remote_created_at`, `published_at` | TEXT | nullable | The date of the commit it is made from, as GitHub gives it, and when it was published. `published_at` is NULL for a draft |
| `url` | TEXT | nullable | Its page on the remote |
| `remote_author` | TEXT | nullable | The remote account that made it |
| `remote` | TEXT | NOT NULL | FK → `remotes.id` |
| `remote_id` | TEXT | nullable | The remote's id for the release; UNIQUE with `remote`. NULL for a tag with no release, whose name is its id |
| `remote_updated_at` | TEXT | nullable | The remote's time of last change |
| `remote_gone_at` | TEXT | nullable | When a read of the whole list first lacked it, or, for a tag's row, when a release held apart took the tag over |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

On a tag's row, every column from `name` to `remote_updated_at` but `commit_sha` and `remote` is NULL.

- **Example.** The tag `v1.0` is pushed, and a release is made for it a day later. The tag's row becomes the release's, with its id.
- **Edge case.** A release is deleted and its tag stays. The release's row is marked gone, and the tag gets a row of its own.
- **The upgrade to version 56** made the table empty and asked the remote for nothing.

#### `accounts`

**One row per login of a repo on its remote, with its role there and whether it is the project's own.** The syncer writes it from what it reads anyway, so it costs no request: who wrote an issue, a pull request, a comment, a review, a release or a milestone, who is assigned or asked to review, and who made a change, when [its event](#events) names one. Rows are never removed. Record kind `account`. A team is no account, and the record keeps no name, picture or organization of one.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id` |
| `login` | TEXT | NOT NULL | As GitHub writes it |
| `login_key` | TEXT | NOT NULL | The login in lower case, as GitHub's logins compare ignoring case. UNIQUE with `repo_id` |
| `role` | TEXT | nullable | Its role in the repo as the newest read gave it ([ENUMS.md](../contributing/ENUMS.md#accountsrole--an-accounts-role-in-a-repo)). NULL while no read gave one, as for a login only ever assigned |
| `own` | INTEGER | NOT NULL | 1 when the [`account`](CONFIG.md#account) in force for the row's repo names it, else 0 |
| `first_seen_at`, `last_seen_at` | TEXT | NOT NULL | The remote's times, not the sync's: when the oldest and the newest item that names it was written, or was changed, closed or merged by it |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **The role.** It changes only when an item that is new or changed gives one. Of two items read together, the one changed last on the remote says it. So a repeat read with nothing new writes nothing.
- **The project's own.** `own` is set from the setting as it is at the read. A changed setting is applied to every row of the repos it is in force for at the start of the next sync of any repo of the workspace, by one event for each row that changes, the rows of a repo whose own sync is off included; they wait only while no repo of the workspace syncs. Until then the rows say what the old setting did, so only the [sync filter](CONFIG.md#sync), which runs inside a sync, asks this table. Every other reader asks the setting.
- **Example.** `Ann` opens an issue and `bo`, a member, comments on it. There are two rows, `Ann` with the role the issue gives and `bo` with `MEMBER`. With `account = ["ann"]`, the row of `Ann` is the project's own.
- **Edge case.** `bo` is renamed `bob` on GitHub. The next item that names `bob` makes a new row, and the row of `bo` stays.
- **The upgrade to version 58** made a row for each login the record's rows named then, and asked the remote for nothing. The setting is in `config.toml`, which the upgrade does not read, so `own` was 0 until the next sync.

#### `failed_checks`

One row per failed attempt of a check on a pull request (trustmybot/tmb#864), or [on a base branch or a merge queue](#a-check-can-fail-after-the-merge), written by the syncer. Rows are never removed: they stay when the check later passes, so a task can name the check it fixes. Record kind `failed_check`; only its `pull_request_id`, the `repo_id` that follows from it, the pass columns and `failures` can change. [How the syncer reads them](#failed-checks-are-read-attempt-by-attempt), [what failed inside each](#what-failed-inside-a-failed-check), [how each ended](#how-a-failed-check-ended), and [the work each may come from](#a-failed-check-leads-to-the-work-it-may-come-from).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `ran_on` | TEXT | NOT NULL | Where it ran ([ENUMS.md](../contributing/ENUMS.md#canonical-enum-tables)). A CHECK ties it to the next columns: `pull_request` has a `pull_request_id` and neither `remote` nor `branch`; the other two have both and no `pull_request_id` |
| `pull_request_id` | TEXT | nullable | FK → `pull_requests.id`. The pull request it ran on |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. The repo of its pull request, or of its remote |
| `remote` | TEXT | nullable | FK → `remotes.id`. The remote its `branch` is on. NULL for one on a pull request, which names its own |
| `branch` | TEXT | nullable | The base branch it ran on, or that its merge queue merges into |
| `remote_id` | TEXT | NOT NULL | UNIQUE. The remote's own id for the attempt, so a second read of it writes nothing. A [copied job](#failed_checks) has another id and no row |
| `name` | TEXT | NOT NULL | The check's name, in the remote's words |
| `head_commit` | TEXT | NOT NULL | The commit it ran on |
| `conclusion` | TEXT | NOT NULL | The remote's word in lowercase ([ENUMS.md](../contributing/ENUMS.md#canonical-enum-tables)) |
| `ended_at` | TEXT | nullable | When it ended. For a commit status, when it was set. NULL when the remote names no time |
| `url` | TEXT | nullable | Its page. NULL when the remote gives no web address |
| `next_pass_commit`, `next_pass_at` | TEXT | nullable | The first later pass of the same check on the pull request or the base branch; for a merge queue's, its pass on the commit that merged: its commit and when it ended. NULL while none is known |
| `last_pass_commit`, `last_pass_at` | TEXT | nullable | The last pass of the same check before the failure. NULL when none is known |
| `commit_place` | INTEGER | nullable | For one on a base branch, [the place of its commit](#the-place-of-a-commit-on-a-base-branch) there. A CHECK keeps the three places NULL for one that ran elsewhere |
| `next_pass_place`, `last_pass_place` | INTEGER | nullable | The places of the commits of those two passes on the base branch. NULL while the pass is not known. With `no_pass`, `next_pass_place` is the place of the last failure of the red stretch that ended. While neither is known, it is the place up to which [the order of the commits to the failure is not known](#the-place-of-a-commit-on-a-base-branch), if any |
| `no_pass` | INTEGER | NOT NULL | Default 0. 1 once the pull request, or each of a merge queue's, had ended when its passes were read, and none came after the failure. On a base branch, 1 once the check [no longer runs there](#how-the-checks-after-a-merge-are-read) |
| `workflow` | TEXT | nullable | The workflow it belongs to, or the app that made it when it has none. NULL for a commit status, and on a row made before version 57 |
| `failures` | TEXT | nullable | A JSON list of the names of [what failed inside it](#what-failed-inside-a-failed-check): at most 100, of at most 300 characters. NULL: not read yet. `[]`: it names none, or can no longer be read |
| `created_by`, `created_at` | TEXT | NOT NULL |  |

- **Example.** `test` fails twice on one commit and passes the third time. There are two rows, with the same name and commit.
- **Edge case: a copied job.** When one job of a GitHub Actions run is run again, GitHub copies the run's other finished jobs into the new attempt, with new ids. A failure whose Actions run (the repo and the run number in its `url`), `name`, `head_commit` and `ended_at` are those of one already held, on whichever pull request, is that copy: it adds no row, and is treated as the held one read again. One with no end, or with no Actions run in its `url`, is told apart by its `remote_id` alone.
- **Edge case.** Two pull requests hold the same commit. A failed attempt on it is one row. A pull request tmb linked comes before one [linked by evidence](#a-pull-request-is-linked-to-its-work-by-evidence), and that one before one with no link. Of two linked the same way, the one whose feature branch or task has the commit comes first, else the one read first. When the closer one is read second, also through a copied job, an `updated` event moves the row to it.
- **The upgrade to version 75** marked every row held as `pull_request`, in its pull request's repo, and asked the remote for nothing. An event that names a pull request holds neither fact: the fold adds both.

#### `failed_check_pull_requests`

**One row per pull request a failure [on a base branch or in a merge queue](#a-check-can-fail-after-the-merge) may come from.** The failure's event holds them all in `pull_requests`, and they take the place of those held, as [`pull_request_tasks`](#pull_request_tasks) does. So it has no record kind, id or times of its own. A failure on a pull request has no row here: `failed_checks.pull_request_id` names it.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `failed_check_id` | TEXT | NOT NULL | FK → `failed_checks.id`. PRIMARY KEY together with `pull_request_id` |
| `pull_request_id` | TEXT | NOT NULL | FK → `pull_requests.id` |

- **Example.** A merge queue drops two pull requests with one combined commit. The first is read, then the second: one failure, two rows.
- **The upgrade to version 75** made the table empty.

#### `passed_checks`

One row per check that passed on a pull request linked to local work (trustmybot/tmb#1005), written by the syncer and never changed or removed. Record kind `passed_check`. [How they are read](#passed-checks-are-kept-for-the-pull-requests-of-local-work).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `pull_request_id` | TEXT | NOT NULL | FK → `pull_requests.id` |
| `remote_id` | TEXT | NOT NULL | UNIQUE. The remote's own id for the run, so a second read of it writes nothing |
| `name` | TEXT | NOT NULL | The check's name, in the remote's words |
| `workflow` | TEXT | nullable | The workflow it belongs to, or the app that made it when it has none. NULL for a commit status |
| `head_commit` | TEXT | NOT NULL | The commit it ran on |
| `conclusion` | TEXT | NOT NULL | The remote's word in lowercase ([ENUMS.md](../contributing/ENUMS.md#canonical-enum-tables)) |
| `suite_attempt` | INTEGER | nullable | The newest attempt of its workflow run when it was read, in GitHub's count. NULL for a check that is no workflow's |
| `started_at` | TEXT | nullable | When it started. NULL when the remote names no time, as for a commit status |
| `ended_at` | TEXT | NOT NULL | When it ended. For a commit status, when it was set. A pass with no end has no row |
| `url` | TEXT | nullable | Its page. NULL when the remote gives no web address |
| `created_by`, `created_at` | TEXT | NOT NULL |  |

- **Edge case: a copied job.** A passed job that GitHub copies into a later attempt of its run adds no row, by the rule of [`failed_checks`](#failed_checks).
- **Edge case.** Two linked pull requests hold the same commit. A pass on it is one row, on the one read first.
- **The upgrade to version 57** made the table empty, gave `failed_checks` its `workflow`, and asked the remote for nothing.

#### `features`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `name` | TEXT | NOT NULL | UNIQUE; CHECK `length(trim(name)) > 0` |  |
| `base_branch` | TEXT | NOT NULL |  |  |
| `base_commit` | TEXT | NOT NULL | The commit the branch was cut from. It never changes |  |
| `base_merged_commit` | TEXT | nullable | The base branch's commit the last reopen through `feature_start` brought in |  |
| `state` | TEXT | NOT NULL | Default `'open'`. `open`, `approved`, `pr_open`, `merged`, `closed` or `abandoned` ([ENUMS.md](../contributing/ENUMS.md)) |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. The repo it was cut in; the project folder itself is the row with path `.`. The upgrade to version 39 gives each row that named none the project folder's row, made by a `repo` event when the record holds none, by one `updated` event stamped at the row's own last change |  |
| `abandon_reason` | TEXT | nullable | Why it was abandoned |  |
| `area` | TEXT | nullable | The code graph area it belongs to, by the area's name in its repo's graph. feature_start records it when given, also on a reopen of a branch that had none; else NULL. Information only ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#the-feature-branch)) |  |
| `panel` | TEXT | nullable | The panel review the user approved, as JSON: `commit`, the tip it judges; `hosts`, the host ids in order; `approval`, the user's yes as the planner words it; `at`; and `base`, the commit of the base branch it is judged against, absent on a panel recorded before tmb kept it. It holds at its own commit only. NULL with no panel, and on a row from before version 66 |  |
| `opened_review` | TEXT | nullable | The ordinary review the planner last asked to open, `standard` or `deep` ([ENUMS.md](../contributing/ENUMS.md)), stored before its tests run. It holds at every later tip until the planner asks for the other ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#feature-branch-review)). NULL before the first, and on a row from before version 68 until the next |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |
| `updated_at` | TEXT | NOT NULL |  |  |

#### `tasks`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `issue_id` | TEXT | NOT NULL | FK → `issues.id`. No task lives without an issue |  |
| `feature_id` | TEXT | nullable | FK → `features.id` |  |
| `replaces` | TEXT | nullable | FK → `tasks.id`. The abandoned task it replaces |  |
| `session_id` | TEXT | nullable | FK → `sessions.id`. The session that started it. NULL on a task from before version 23 or started where the host gave no session id |  |
| `doc_id` | TEXT | nullable | FK → `docs.id`. The design it implements: a `current` doc when the task is made. NULL on a task from before version 27 or that names none |  |
| `title` | TEXT | NOT NULL | CHECK `length(trim(title)) > 0` |  |
| `spec` | TEXT | NOT NULL | Default `''` |  |
| `state` | TEXT | NOT NULL | `in_progress`, `in_review`, `approved`, `done`, `failed` or `abandoned` ([ENUMS.md](../contributing/ENUMS.md)). An event an older tmb wrote keeps the old name and is read by the new one |  |
| `kind` | TEXT | nullable |  |  |
| `review_mode` | TEXT | nullable |  |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. The repo it was cut in; the project folder itself is the row with path `.`. The upgrade to version 39 gives each row that named none the project folder's row, made by a `repo` event when the record holds none, by one `updated` event stamped at the row's own last change |  |
| `branch` | TEXT | nullable |  |  |
| `worktree` | TEXT | nullable |  |  |
| `base_commit` | TEXT | nullable |  |  |
| `commit_sha` | TEXT | nullable |  |  |
| `main_snapshot` | TEXT | nullable |  |  |
| `push_result` | TEXT | nullable |  |  |
| `push_detail` | TEXT | nullable |  |  |
| `abandon_reason` | TEXT | nullable | Why it was abandoned |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |
| `updated_at` | TEXT | NOT NULL |  |  |

#### `conversations`

One row per conversation the user has with a planner, above the [sessions](#sessions) its host keeps of it: an edit and a clear each give a conversation another session. Record kind `conversation`. Its rules are in [COMMUNICATION.md](COMMUNICATION.md#3-every-session-has-a-name). It has no column for its sessions or for being open: `sessions.conversation_id` says the first, and a session of it with no `ended_at` the second.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK | A ULID, the same through every clear |
| `host` | TEXT | NOT NULL | The host's id. A session joins only a conversation of its own host |
| `host_conversation_id` | TEXT | nullable | The host's own permanent id for the conversation, an opaque text. UNIQUE with `host` where it is set. Set once [the host lists one of its sessions](COMMUNICATION.md#3-every-session-has-a-name). NULL when the host gives none |
| `name` | TEXT | nullable | tmb's own address for the conversation, which it shows and routes by. UNIQUE where it is set, among open and closed ones, ignoring the case of ASCII letters. Made once, when one of its sessions is first listed, named or sends a message, from the host's name or its id, and changed by the user alone. NULL until then |
| `name_source` | TEXT | nullable | Where the `name` came from: [ENUMS.md](../contributing/ENUMS.md#conversationsname_source--where-a-conversations-name-came-from). NULL when `name` is |
| `host_name` | TEXT | nullable | The name as the host last gave it. A rename on the host changes this column and never `name`. Several conversations may have the same one |
| `areas` | TEXT | nullable | A JSON list of the labels of the areas the conversation owns, replaced by `settings_set`'s `session_areas` on the user's word, as an updated event. NULL or empty when it owns none. CHECK `areas IS NULL OR json_valid(areas)`. The session start of a session whose conversation owns some lists their open issues first |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **Example.** The user clears a Claude Code conversation twice. It has three rows in `sessions` and one here, whose `name` and `areas` never changed.
- **Edge case.** A conversation has the `name` `billing`, and its host then calls it "Session 4". `name` stays `billing`, and `host_name` is "Session 4". No other conversation can take the name `Billing`, also once this one is closed.
- **Edge case.** A session joins another conversation and leaves its own with none. That one's row stays, with `name` NULL, and no read gives it. A row whose only session claimed a run keeps its `name`.
- **Past sessions.** The first planner session start after the upgrade groups the sessions recorded before into the conversations their hosts know of. `meta` keeps under `conversations_grouped` that it is done, written with the joins or not at all.
- **Edge case.** The upgrade to version 79 made one row for each chain of planner sessions that a clear had linked, with what the newest one held, and one for each other planner session. Its events are made by tmb, so `created_at` is the upgrade's time.

#### `sessions`

One row per host session, by the host's own id for it (trustmybot/tmb#63). The host's session start opens it, or makes an ended one active again, and its session end ends it, as does [the chat's move to another project](COMMUNICATION.md#a-chat-is-open-in-one-project-at-a-time); a tool call opens it when no session start was seen. Record kind `session`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK | A ULID, stable across a compaction and a resume |
| `host` | TEXT | NOT NULL | The host's id |
| `host_session_id` | TEXT | NOT NULL | The host's own id for the session, an opaque text. UNIQUE with `host` |
| `role` | TEXT | NOT NULL | The role the host's main agent took: the one `tmb role start` started the host for, else the host's role in the settings when the row was made. A session that [claims a worker's or reviewer's run](ADAPTERS.md#a-worker-or-reviewer-on-another-host) takes that run's role, once |
| `parent_id` | TEXT | nullable | FK → `sessions.id`. The session that started this one: for a role [`tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host) started, the session that ran the command. Written with the row and never changed after. NULL for a session a person started, for a start typed on a terminal or from a host that does not name its session to the commands it runs, and on a row from before tmb recorded it |
| `started_at` | TEXT | NOT NULL |  |
| `ended_at` | TEXT | nullable | NULL while active. A resume or a prompt clears it. On a host with no session end event it is the end of the session's last turn ([ADAPTERS.md](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from)) |
| `tmb_version` | TEXT | NOT NULL | The tmb program that served it |
| `launch_folder` | TEXT | nullable | The folder the host session was launched in, [as its host told at its session start](ADAPTERS.md#what-the-host-can-deny): relative to the project root, with forward slashes, `.` for the root itself (trustmybot/tmb#1021). Written with the row and never changed after. NULL when it is not known or lies outside the project |
| `billing` | TEXT | nullable | As [`runs.billing`](#runs), for the session itself |
| `provider` | TEXT | nullable | As [`runs.provider`](#runs), for the session's own model |
| `conversation_id` | TEXT | nullable | FK → `conversations.id`, checked when its transaction ends. The conversation the session is a transcript file of. Written with the row of a planner's session, and changed when it joins another one, when it is split off as [in use on its own](COMMUNICATION.md#3-every-session-has-a-name), and to NULL when it claims a run. NULL for a session that is no planner's |
| `apart` | INTEGER | nullable | 1 while the session is [in use on its own](COMMUNICATION.md#3-every-session-has-a-name), apart from the conversation its host may list it in. 0 once its host named it as the current session. NULL when neither was said since it was last started or resumed, and on a session from before version 79. When it was last resumed is the time of its last event that cleared `ended_at`. CHECK `apart IN (0, 1)` |
| `created_at` | TEXT | NOT NULL | Who made the row, and when it last changed, are in its events |

- **Example.** One session plans and a second session reviews. That is two rows with two roles, in one record.
- **Example.** In a workspace with a repo `shop`, a planner launched at the workspace folder has `launch_folder` `.`, and one launched in the repo has `shop`, or `shop/src` from a folder of it. The dashboard's Live page shows the folder of a conversation's current session on the conversation's card, as "Whole workspace" or "Folder shop/src"; in a project of one repo it says nothing for `.`. A worker or reviewer with its own session has a card of its own.
- **Edge case.** `launch_folder` is NULL on a session from before version 63, when the host gave no folder, or one that is not absolute, no longer exists or lies outside the project root, such as a linked worktree elsewhere. So no home folder path enters the record. Folders are compared by their real paths, as macOS gives `/tmp` and `/private/tmp` for one folder.
- **Edge case.** A row that a tool call or a later event opened keeps `launch_folder` NULL, since the session may have moved by then. A resume or a compaction in another folder leaves the value. A session tmb first sees on a resume, a fork or a `/clear` holds the folder its Claude Code was opened in, wherever the agent works by then; on another host it holds the folder that start names.
- **Example.** A planner on Claude Code runs `tmb role start worker task_id=<id> --host codex`. The worker's row, on `codex`, names the planner's in `parent_id`.
- **Edge case.** A role that asked a question is continued from another planner session. Its row is the same one, so `parent_id` still names the session that first started it.
- **Edge case.** A Claude Code `/clear` gives the session a new id, so it is a new row. The event that ends the old one holds `end_reason` `clear`. In one write the new row joins the old one's conversation and takes its untold deliveries. What others wrote with the old id, such as a message's `held_by`, stays as it is and is read as the conversation's current session. When the user resumes the old one on its own, [the rule](COMMUNICATION.md#3-every-session-has-a-name) splits it off: its `conversation_id` names a new conversation and its `apart` is 1. The open requests and notices that named it in `held_by` or `to_session` then name the current session of the conversation it left, and each id is read as its own session again.
- **Edge case.** A chat moves to another project. The event that ends its row here holds `end_reason` `moved`. A row that had ended keeps its `ended_at`. The chat's next start or prompt here clears it.
- **No parallel sessions table.** A parallel session is a session; what it holds is the tasks and runs that name it.

#### `runs`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `task_id` | TEXT | nullable | FK → `tasks.id` |  |
| `feature_id` | TEXT | nullable | FK → `features.id`, for a branch review |  |
| `session_id` | TEXT | nullable | FK → `sessions.id`. The session that started the run, which stays when [its conversation](COMMUNICATION.md#a-run-belongs-to-the-conversation) goes on under another one. NULL on a run older than the session record, or started where the host gave no session id |  |
| `resumed_from` | TEXT | nullable | FK → `runs.id`, checked when its transaction ends. The latest earlier run of its role on its task, or feature branch, when that one stopped; for a run that continues a conversation with [an answer](#questions), the run that asked; for [a run on another task](#a-run-on-another-task) the subagent was given, or on its own one put back in progress, its run before, so this names a run of the same task only when both `task_id` are equal. NULL on a run from before version 25 |  |
| `role` | TEXT | NOT NULL | `worker` or `reviewer`, or a role the project created that is not deleted, checked by the engine; rows of earlier versions may hold `curator`; the planner's turns are no run ([§5](#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent)). A created role's agent opens its run at its start, naming the task in progress of its start prompt's `task_id=` line, if any. Its stop whose prompt names a task in the record, in any state, ends its host's one open run of it on that task, or, with none there, its one open run naming no task; a stop naming no task, and a failed start, end the one run of it its host has open. With several candidates none is ended |  |
| `host` | TEXT | nullable | The host that ran the agent, the event's host when the run opens. It can differ from the host of the session that started it. NULL on a run from before version 25 |  |
| `model`, `runner` | TEXT | nullable | The model that ran, and the name of the configured agent that ran it. Which agent serves which role is a setting; which one ran is a fact of the run. `runner` is set when the run opens; on Claude Code it is the Agent call's `subagent_type`. `model` holds only what the host reported the run ran on, exactly as reported: no list of models is consulted and no id is rewritten. It is NULL when the run opens, whatever the start asked for, and set at the run's stop to the model its transcript shows did most of the work: the one with the most output tokens, the first by name on a tie. A stop with no transcript evidence (no usage, a usage source other than `transcript`, or no models) sets nothing, so a run that ended without a transcript keeps it NULL, unless its `host_report` names one; a later stop of a reopened run applies the same rule. A message Claude Code marks `<synthetic>` names no model. Before this rule a start wrote the name it asked for here. The upgrade to version 48 corrected each ended run that held `opus`, `sonnet`, `haiku` or `fable`: `model` became the one its `cost` shows did most of the work, by the same rule whatever its usage source, or NULL when the cost names no exact model. A run still open then was left for its own stop. Both NULL on a run from before version 28 |  |
| `requested_model` | TEXT | nullable | The model the run's start asked for: the Agent call's `model`, often an alias such as `sonnet`, the ID tmb handed the host, or for a native start of a role with a `range` the model of its [checked pair](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from). For a Codex subagent of a role with no `range`, outside a local session, the model its agent file names comes before the call's. Set when the run opens and never changed; until `model` is set it alone says which model was meant, and the dashboard shows it alone, as "sonnet". Once `model` is set the dashboard shows that, and names both only when they are clearly different models, as "claude-sonnet-5-6, opus requested". NULL where the start named none, and on a run from before version 41, unless the upgrade to version 48 moved the short name its `model` held here, by an `updated` event |  |
| `effort` | TEXT | nullable | The effort it ran at. Set when the run opens to the one its start asked for: the checked pair's for a native start of a role with a `range`, else the one a Codex subagent's agent file names, outside a local session, else the start call's own, such as the Agent call's `effort`, else the one its role runs at on that host, the project's `role_models` pair over the role's header. The stop's transcript replaces it when it names one ([how each host's is read](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from)). NULL when nothing says: a role on the session's model, a pair with no effort, or a subagent on a host whose agent files take none, when its transcript names none either |  |
| `effort_source` | TEXT | nullable | Where `effort` came from: `asked`, `transcript` or `backfilled`, checked by the engine. NULL exactly when `effort` is. The upgrade to version 46 marked each effort already there `transcript`, and gave each ended run with none its host and role's effort in the newest `role_models` change made at or before its start, else `medium`, as `backfilled`. A run then open kept NULL |  |
| `started_at` | TEXT | NOT NULL |  |  |
| `ended_at` | TEXT | nullable | Never before the last time its usage names: usage a host stamps after the time the end was read at moves the end to it |  |
| `outcome` | TEXT | nullable | `finished` or `stopped` |  |
| `stop_cause` | TEXT | nullable | Set only on a stopped run, when tmb knows it: `failed`, `max_turns`, `canceled`, `escalated`, `stuck`, `not_started`, `max_budget` or `input_required`, checked by the engine; the last two from version 69. The engine refuses one on a finished run. `out_of_turns` and `killed` before version 34, and an older event's `out_of_turns` reads as `max_turns` and its `killed` as `canceled` |  |
| `stop_detail` | TEXT | nullable | The cause in words |  |
| `usage_source` | TEXT | nullable | Where the token count came from: `transcript`, `host_report` or `not_measured`, checked by the engine. Set by the stop, or later for [a Codex run whose subagent was interrupted](ADAPTERS.md#where-a-runs-model-effort-and-usage-come-from); NULL on any other run that ended with no stop, or before version 25 |  |
| `tool_calls` | INTEGER | nullable | Its number of tool calls, counted from the run's transcript, else from its host's output |  |
| `tools` | TEXT | nullable | JSON `{name: {calls, resultChars}}`: per tool, the calls and the characters of their results. CHECK `tools IS NULL OR json_valid(tools)` |  |
| `host_report` | TEXT | nullable | JSON `{vendorReportedCost: {amount, currency}}`: the cost the host itself reports for this run alone, when [`tmb role start`](ADAPTERS.md#a-worker-or-reviewer-on-another-host) started that host; set once its process ended, and never tmb's `amount`. A run gives it with its [source](#an-amount-is-at-list-prices-not-the-bill), `vendor_reported`. NULL when the host names no cost, and on every other run. Until version 81 it held the whole report, which the events keep. CHECK `host_report IS NULL OR json_valid(host_report)` |  |
| `missing_requests` | TEXT | nullable | JSON `{cause: count}`: how many agents may have been started inside the run whose [requests](#model_requests) its last reading did not give, per [cause](ADAPTERS.md#each-model-request), `starter_unknown` or `unreadable`. An agent with a run of its own is not counted. NULL when none is known to be missing, also on a run whose host gives no requests. CHECK `missing_requests IS NULL OR json_valid(missing_requests)` |  |
| `billing` | TEXT | nullable | How the run was billed: `subscription` or `api`, checked by the engine. Written with the row when [the start knows it](#how-a-run-was-billed-and-by-whom-its-model-was-served): as `api` when tmb started it [on the user's API key](ADAPTERS.md#a-role-on-the-users-own-api-key), which nothing changes. Else set again once the host's session file says it ([which host does](ADAPTERS.md#how-a-run-was-billed)), and a later reading that does not say keeps it. NULL is unknown: neither the start nor the host said it, or a row from before version 65 whose host said nothing since |  |
| `provider` | TEXT | nullable | Who served the model, in the host's own word, word for word ([which host gives one](ADAPTERS.md#who-served-the-model)), but for a start [on OpenRouter](ADAPTERS.md#on-openrouter), which holds `openrouter` whatever the host says. Set once the host names it, and a later reading that names none keeps it. One host may have two words for the same provider, as Claude Code has `anthropic` and `firstParty`. NULL is unknown: the host named none, or the row is from before version 65 |  |
| `tmb_version` | TEXT | nullable | The tmb program that served it, written when the run opens. NULL on a run from before version 24 |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |

What the host reported on its own output also fills `model`, `provider`, the run's [requests](#model_requests) as a total, `tool_calls` and `tools` where the host's transcript left them NULL, `usage_source` then being `host_report`, and gives a stopped run with no `stop_cause` one: `max_budget` when it reached its limit, `failed` when its host failed, else `stuck` when its work is still open. Calls made inside another tool's call, which no transcript counts, are added to `tool_calls` and `tools`.

##### How a run was billed and by whom its model was served

**`billing` is what the host's own session file says, else what the start knew, and `provider` is the host's word, except for a start on OpenRouter, where tmb knows it from the start. tmb guesses neither: not from a model's name, a login, an environment variable or a key.** `run_list` gives both, with `unknown` for NULL. The `amount` is at list prices whatever they say; `provider` decides [whose](#whose-prices-make-an-amount), and `billing` decides [the source it names](#an-amount-is-at-list-prices-not-the-bill): `computed` for `api`, else `estimate`.

What decides `billing`, the first that says it:

| Order | Source | When it is stored |
|---|---|---|
| 1 | tmb's own start [on the user's API key](ADAPTERS.md#a-role-on-the-users-own-api-key): `api` for the run, its session and the subagents in it | At the start, and nothing changes it |
| 2 | [The host's session file](ADAPTERS.md#how-a-run-was-billed), but for a run or a session on [a local model](ADAPTERS.md#a-role-on-a-local-model) | With `provider`: at the session's next prompt and its end, at the end of a turn that ends a claimed run, and at a subagent's stop |
| 3 | For a run opened inside a session of the same host: what that session holds, unless the session is on a local model | At the start |
| 4 | What the host's adapter registered for a host whose files never say it: [`subscription` for Antigravity](ADAPTERS.md#how-a-run-was-billed) | At the start |
| 5 | Nothing: NULL | At the start |

- **Example.** The user signed in to Claude Code with a plan. The planner's session starts with `billing` NULL and holds `subscription` from its next prompt on. A worker it then starts as its subagent holds `subscription` from its start, and keeps it when it is killed before its stop.
- **Example.** A planner on Claude Code starts a worker on Codex. The worker runs in a Codex session of its own, so both start with NULL, whatever the planner's session holds, until Codex's session file is read.
- **Example.** A worker on Antigravity: its run and session hold `subscription` from the start, and nothing changes that. So do those of a user who pays Antigravity with an API key, which is an accepted limit.
- **Example.** The worker's pair in `role_models` has `billing = "api"`. The worker's run and session hold `api`; the planner's session keeps `subscription`. A subagent that this worker starts inside its session is paid by the same key, so its run holds `api` too.
- **Edge case.** The planner's session is on a local model. Its subagents' runs take no billing from it and hold NULL.
- **Edge case.** A later reading of the file does not say. The run keeps what it holds.

##### Examples and edge cases of a run

- **Example.** The planner's session is on one vendor's host and the worker runs on a local model. The run's `host` and `runner` say so from its start and its `model` from its stop; the session's row does not change.
- **Edge case.** A worker starts with `sonnet` asked for, and its host dies before any stop. Its `requested_model` is `sonnet` and its `model` stays NULL: no one reported what it ran on.

#### `local_runs`

**One row per run a local server served: which build ran, on which server and computer, with which settings and how fast.** It is one to one with its `runs` row, and a run no local server served has none. It is folded from `local_run` in the run's updated events, so a rebuild gives the same rows. It is written when the run's host process ended, from what the server says before and after it ([what is asked](ADAPTERS.md#what-is-stored-of-a-run-on-a-local-server)). A resumed run may write again: the later write replaces the values it knows and leaves those it does not. NULL is always unknown.

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `run_id` | TEXT | PK | FK → `runs.id` |  |
| `build_id` | TEXT | nullable | FK → [`model_builds.id`](#model_builds) |  |
| `server` | TEXT | nullable | Ollama, vLLM, LM Studio or llama.cpp |  |
| `server_version`, `server_engine`, `server_address` | TEXT | nullable | The address is its origin alone |  |
| `context_window` | INTEGER | nullable | The context in force, in tokens; what the build supports is its `max_context` |  |
| `sampling` | TEXT | nullable | The sampling settings in force. A later write replaces the whole object. CHECK: a JSON object |  |
| `gpu_share` | REAL | nullable | The part of the model on the GPU. CHECK from 0 to 1 |  |
| `chip`, `os` | TEXT | nullable | The computer the server ran on |  |
| `memory_bytes` | INTEGER | nullable | That computer's memory |  |
| `read_tokens_per_second`, `write_tokens_per_second` | REAL | nullable | How fast the prompt was read and the answer written |  |
| `load_ms` | REAL | nullable | How long the model took to load |  |
| `server_answer` | TEXT | nullable | The server's own answers before and after the run, by path, [without bulk text and credentials](ADAPTERS.md#what-is-stored-of-a-run-on-a-local-server). CHECK `server_answer IS NULL OR json_valid(server_answer)` |  |

- **Example.** A run ends with `server` Ollama and `gpu_share` 0.85. It is resumed, and the second write knows only `load_ms`: the row holds all three.
- **Edge case.** The server answers nothing. The run has a row all the same, with every other column NULL.
- **Edge case.** A local run from before version 76 has no row, and its build stays unknown.

#### `questions`

**One row per question a role asked the planner in the middle of its run, with its answer (trustmybot/tmb#1167).** [How a role asks and goes on](ADAPTERS.md#a-role-that-asks-a-question). The row is made when the role asks and changes once, when a planner session of the project answers, be it the one that started the role or another. The run that goes on with the answer is a run of its own, whose `resumed_from` is the run that asked, in the same session. A run has at most one question with no answer. The table is local: no question is synced or in the dashboard's data.

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK | What `tmb role start <role> --resume` takes |  |
| `run_id` | TEXT | NOT NULL | FK → `runs.id`. The run that asked |  |
| `question` | TEXT | NOT NULL | The role's own words. CHECK not blank |  |
| `options` | TEXT | nullable | A JSON list of the answers it offered; NULL when it offered none. CHECK `options IS NULL OR json_valid(options)` |  |
| `recommended` | TEXT | nullable | The answer it recommends; NULL when it recommends none |  |
| `asked_at` | TEXT | NOT NULL |  |  |
| `answer` | TEXT | nullable | The answer, given to the role as its next prompt. CHECK not blank |  |
| `answered_by` | TEXT | nullable | [ENUMS.md](../contributing/ENUMS.md#questionsanswered_by--who-gave-an-answer). `answer`, `answered_by` and `answered_at` are set together, by CHECK |  |
| `answered_at` | TEXT | nullable |  |  |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |  |

A question waits until its run was continued with the answer. It waits for nothing any more once its task left `in_progress`, its feature branch closed, a verdict or a waiver was recorded on that branch after it was asked, or a newer run of the role took the same task or branch over. That is worked out when it is read and never stored.

Which start goes on with an answer is in the question's events, not in a column: `reserved_by` holds the start's id and its processes, each `{pid, startedAt}`. A run that tmb started names its processes the same way, in `start_processes` of its events. [How they are used](ADAPTERS.md#a-role-that-asks-a-question).

- **Example.** A worker asks which of two names to use and ends its turn. The planner answers, and the worker's conversation goes on in a second run, linked to the first.
- **Edge case.** The planner starts a new worker on the task instead. The question is over, though it has no answer.
- **Edge case.** A created role's run names no task and no feature branch, so no later run of the role is taken for its successor: its question waits until it is answered.

#### `check_runs`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `task_id` | TEXT | NOT NULL | FK → `tasks.id` |  |
| `commit_sha` | TEXT | NOT NULL |  |  |
| `commands` | TEXT | NOT NULL | Each command and its result. Default `'[]'`; CHECK `json_valid(commands)` |  |
| `started_at` | TEXT | NOT NULL |  |  |
| `ended_at` | TEXT | nullable |  |  |
| `result` | TEXT | nullable |  |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |

#### `reviews`

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK |  |  |
| `run_id` | TEXT | nullable | FK → `runs.id`. The run that wrote it |  |
| `feature_id` | TEXT | nullable | FK → `features.id`, for a review of a feature branch. CHECK: not set with `task_id`; the engine refuses a new review that names neither or both |  |
| `task_id` | TEXT | nullable | FK → `tasks.id`, for a review of one task |  |
| `carried_from` | TEXT | nullable | FK → `reviews.id`. The review a rebase carried over |  |
| `commit_sha` | TEXT | NOT NULL | The commit it judged |  |
| `verdict` | TEXT | NOT NULL | `pass`, `fail` or `panel` ([ENUMS.md](../contributing/ENUMS.md)). `panel` is one panel reviewer's report or, as its host's second in one panel, its answer to the others: it names its feature branch and its run, whose host and model say who found what, and it covers no commit |  |
| `findings` | TEXT | NOT NULL | Default `'[]'`; CHECK `json_valid(findings)` |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL |  |  |

- **Edge case.** A rebase leaves a task's patch unchanged. The pass is carried as a new row for the rebased commit, with the same verdict and findings, naming the newest review of the old commit.
- **Edge case.** Before version 24 a review named its target by `target_kind` and `target`, a name or a SHA (trustmybot/tmb#406). The upgrade rebuilt the table with every row and its id: a branch review kept its feature branch and commit; a commit review whose target was a task's id, as a task's review's is, took that task; any other commit review took its target as its commit and the task whose events ever set that commit as its task, the one still holding it first. A commit review of a commit no task ever held names neither a task nor a feature branch: the one row shape the engine never writes. A review that named no commit at all keeps the empty text. Each changed row got an `updated` event made by tmb, stamped at the review's own time, so a rebuild gives the same rows.

#### `gate_decisions`

**One row per refusal of the gate, per call it allowed without judging it, and per start line whose claim it turned down**, written whole by one event. Before version 82 every call was a row, written `pending` and then answered; those rows stay, allowed ones too. [The gate's calls](#7-a-gate-decision-is-a-refusal-or-an-allow-kept-for-its-reason) says what became of the rest.

Named `guard_decisions` before version 32, its indexes too; an older event names its record kind `guard_decision` and reads as `gate_decision`.

| Column | Type | Null | Holds and constraints | Planned |
|---|---|---|---|---|
| `id` | TEXT | PK | The id its call had in `pending_gate_calls` |  |
| `event` | TEXT | NOT NULL |  |  |
| `decision` | TEXT | NOT NULL | `deny`, or `allow` for a call not judged or a start line's claim turned down. On a row from before version 82 also `allow` for any other call, or `pending`. `asked` before version 33, and an older event's `asked` reads as `pending` |  |
| `reason` | TEXT | nullable | NULL while `pending` |  |
| `session_id` | TEXT | nullable | FK → `sessions.id`. The session the event came from. NULL on a decision from before version 24 |  |
| `run_id` | TEXT | nullable | FK → `runs.id`. The run the event started or was about, set with the answer; for a push, the one open run of the pusher's role that a session of [its conversation](COMMUNICATION.md#a-run-belongs-to-the-conversation) started. NULL when that is not known, and before version 24 |  |
| `created_by` | TEXT | NOT NULL |  |  |
| `created_at` | TEXT | NOT NULL | When it was answered; when it was asked on a row from before version 82 |  |
| `updated_at` | TEXT | NOT NULL | Its `created_at`. On a row from before version 82, when it was answered |  |

- **Example.** "Why did this worker never start?" is one lookup: the gate decisions of its session.
- **Edge case.** A push typed by hand has no session and no run. Its gate decision names neither.
- **Edge case.** An upgrade to version 22 rebuilt the table with every row and its id, `reason` nullable and `updated_at` set to `created_at`; no event was written, as no value changed.

#### `pending_gate_calls`

One row per call of the gate not answered yet, committed before the gate's work. The answer deletes it, so a row that stays is a hook that hung or crashed. Version 82 adds this table empty. It is not folded from events, and its rows survive a rebuild.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK | The id its gate decision gets when it becomes one |
| `event` | TEXT | NOT NULL | The event, as [`gate_decisions.event`](../contributing/ENUMS.md#gate_decisionsevent--host-events) holds it |
| `session_id` | TEXT | nullable | FK → `sessions.id`. The session the event came from. NULL when it is not known |
| `created_by` | TEXT | NOT NULL | Who made the call |
| `created_at` | TEXT | NOT NULL | When the gate was asked |

- **Example.** A hook is killed while the gate judges a worker's start. Ten minutes later `tmb doctor` names the call, its event and its time.

#### `allowed_gate_calls`

**One row per kind of allowed call, those that are a gate decision too, with the time of the newest.** A kind is a session, an event type, a run, a role, a task and a host's agent, and [a unique index](#indexes) reads a NULL of each as one value. An allowed call adds its kind's row or moves its time forward, never back. Version 82 adds this table empty. It is not folded from events, and its rows survive a rebuild.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `session_id` | TEXT | nullable | FK → `sessions.id`. The session the event came from |
| `type` | TEXT | NOT NULL | The type of the [event](../contributing/ENUMS.md#gate_decisionsevent--host-events), `unknown` for an event that names none |
| `run_id` | TEXT | nullable | FK → `runs.id`. The run the event started or was about, as in `gate_decisions` |
| `role` | TEXT | nullable | The role the event names, else that of the agent that made the call. NULL for a push typed by hand |
| `task_id` | TEXT | nullable | The task the event names, as it names it |
| `host_agent_id` | TEXT | nullable | The host's own id of the subagent, when the host gives one |
| `last_at` | TEXT | NOT NULL | When the gate was asked for the newest such call |

- **Example.** A worker calls `task_brief` and later `task_close` from its worktree. Both are one row, at the time of the close.
- **Edge case.** Two hooks answer out of order. The row keeps the later time.

#### The seven tables for single kinds of entry

**Each kind of entry is its own record, with its own columns.** There is no catch-all table.

- **Example 1.** The user waives a branch's review. The gate finds one `waivers` row for that branch and commit; it parses no text.
- **Example 2.** A setting changes. One `setting_changes` row says who changed it, from what and to what.
- **Edge case 1.** A record made before these tables kept every such entry in one catch-all table. The upgrade writes each old entry again as an event of its new kind, made by tmb. That upgrade rewrites none of the old events, and no entry is lost.
- **Edge case 2.** An old entry on how a review mode was chosen has no setting change beside it. It becomes its own row for the key `review_mode`, with no values.
- **Edge case 3.** tmb moved to a new program. Its row is history. The tie in force is the project's wiring itself, which tmb never reads from the record.
- **Edge case 4.** An old review mark names a commit that no review and no waiver covers, so its parent cannot be found. It gets no row; its old event stays in `events`.
- **Edge case 5.** An old entry holds a detail that has no column, such as a feedback report's title. The new event's data keeps it; the row takes only its columns.
- **Edge case 6.** A `setting_changes` row is history only, with one exception: the dashboard's pins (edge case 7). For every other key the value in force is in the config file ([CONFIG.md](CONFIG.md#project-settings-live-in-a-config-file)).
- **Edge case 7.** The dashboard's pins are in no config file. The user's pin or unpin of a row is a setting change by the user, keyed `pins.issues`, `pins.tasks` or `pins.runs` and naming the row's repo, and the newest one for a list and repo holds its pins in force: a JSON array of `{kind, id, at}`, newest first, at most three. A pin whose row is gone is left out of reads. A `pins.audit` change, from when the dashboard had an Audit page, stays in the record and the dashboard does not read it. Pins are never sent to GitHub.

| An entry for | Is |
|---|---|
| The user's waiver, of a task or a feature branch | A `waivers` row |
| A review mark sent to the remote, and a mark sent late | A `review_marks` row |
| A review carried over a rebase | A `reviews` row with `carried_from`, or a `waivers` row with `carried_from` when a waiver covered the old commit |
| A setting change | A `setting_changes` row for its key |
| Which tmb program the project is tied to, tmb moved, and tmb's wiring redone after an update | A `setting_changes` row with the key `program`. History only: the tie in force is the project's wiring |
| A feature branch reopened by `feature_start` | An `updated` event on the feature branch, which sets `base_merged_commit` |
| A freeze of every session's work, and its lifting | A `freezes` row, written by `tmb freeze` and closed by `tmb unfreeze`. A freeze does not pause the syncer ([3_TASKS.md](../flows/3_TASKS.md)) |
| A feedback report filed or its form opened | A `feedback_reports` row |
| A migration from the plugin | An `imports` row |
| A grant or a revoke of a role's permission | A `role_changes` row |

Each of the seven tables also has `id` (PK), `created_by` and `created_at`. Each is a projection, and its record kind is its name in the singular.

| Table | Column | Type | Null | Holds and constraints |
|---|---|---|---|---|
| `waivers` | `task_id` | TEXT | nullable | FK → `tasks.id` |
| | `feature_id` | TEXT | nullable | FK → `features.id`. Exactly one of the two is set |
| | `commit_sha` | TEXT | NOT NULL | The commit the waiver covers |
| | `reason` | TEXT | NOT NULL | Why the review is waived. `created_by` names who waived: the user. An agent's waiver is refused, so only rows written before that rule name the planner |
| | `carried_from` | TEXT | nullable | FK → `waivers.id`. The user's waiver that a rebase carried to this commit, with its reason |
| `review_marks` | `task_id` | TEXT | nullable | FK → `tasks.id`, for a mark on one task's commit |
| | `feature_id` | TEXT | nullable | FK → `features.id`. Exactly one of the two is set |
| | `commit_sha` | TEXT | NOT NULL |  |
| | `kind` | TEXT | NOT NULL | `pass`, `fail` or `waiver` |
| | `state` | TEXT | NOT NULL | What the remote is told: `success` or `failure` |
| | `sent_at` | TEXT | nullable | NULL until the remote has it |
| `setting_changes` | `key` | TEXT | NOT NULL |  |
| | `repo_id` | TEXT | nullable | FK → `repos.id`. The repo of one repo's own setting; NULL for the project's |
| | `old_value`, `new_value` | TEXT | nullable | JSON |
| | `how` | TEXT | nullable | In older rows, how a review setting was chosen: `init`, `onboard` or `planner`. NULL otherwise |
| `freezes` | `reason` | TEXT | NOT NULL | Only the user's request writes a freeze |
| | `session_id` | TEXT | nullable | FK → `sessions.id`. The session it was asked in. NULL on every freeze `tmb freeze` writes, since the user at a terminal names no session. The upgrade to version 23 cleared a value no session matched |
| | `lifted_by` | TEXT | nullable | The JSON actor that lifted it |
| | `lifted_at` | TEXT | nullable | NULL while frozen |
| `feedback_reports` | `route` | TEXT | NOT NULL | How it was sent |
| | `url` | TEXT | nullable | Where it landed |
| | `issue_id` | TEXT | nullable | FK → `issues.id` |
| `imports` | `source` | TEXT | NOT NULL | What was imported from, such as the plugin |
| | `repo_id` | TEXT | nullable | FK → `repos.id`. The repo the import names; NULL when it names none |
| | `detail` | TEXT | NOT NULL | JSON: what was carried and what was left behind |
| `role_changes` | `role` | TEXT | NOT NULL | The role whose permission changed: one tmb ships or one a project added |
| | `permission` | TEXT | NOT NULL | The permission, as `task.abandon` ([PERMISSIONS.md](PERMISSIONS.md)). Named `action` before version 33; an older event's `action` reads as `permission`. `task.drop` and `feature.drop` before version 35, and an older event's `task.drop` reads as `task.abandon` and its `feature.drop` as `feature.abandon` |
| | `change` | TEXT | NOT NULL | `grant` or `revoke`. The newest row for a role and a permission is in force |

tmb no longer writes `imports` rows since `tmb migrate` was removed (trustmybot/tmb#454); the rows already there keep marking migrated tasks as history. Local issue 01M8TK6A4N173DMHBWH33467C9 tracks dropping the table.

#### `roles`

**One row per role the project created, with what it is for and its prompt** ([PERMISSIONS.md](PERMISSIONS.md#4-roles-are-data)). Record kind `role`. Its permissions are `role_changes` rows.

- **Example.** The planner creates `designer`. Its row names the planner as creator, and a grant row follows for each of its permissions.
- **Edge case.** The role is deleted. Its row stays, as `deleted`, so the records its agent wrote still name it; its grants are revoked.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `name` | TEXT | NOT NULL | The role's name, also its agent's. One role of a name is `active` at a time |
| `purpose` | TEXT | NOT NULL | What it is for and when to start it |
| `prompt` | TEXT | NOT NULL | Its agent's prompt |
| `state` | TEXT | NOT NULL | `active` or `deleted` |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

#### `docs`

One row per design document, so the planner finds the design whether it lives in the repo, outside it such as on a wiki, or in the record itself (trustmybot/tmb#302). The upgrade to version 27 made the table empty. Record kind `doc`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `repo_id` | TEXT | NOT NULL | FK → `repos.id`. The repo the document describes |
| `location` | TEXT | NOT NULL | A path inside the repo, a link outside it, or a name for a document kept in the record. UNIQUE with `repo_id`; CHECK `length(trim(location)) > 0` |
| `body` | TEXT | nullable | The document's text, only for a document kept in the record |
| `title` | TEXT | NOT NULL | CHECK `length(trim(title)) > 0` |
| `purpose` | TEXT | NOT NULL | What the document is for and when to read it. CHECK `length(trim(purpose)) > 0` |
| `state` | TEXT | NOT NULL | `current` or `retired`. Default `'current'`. A retired row is kept |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **A document lives in one place.** One in the repo or outside it stays there, and the row says where that is and what it is for. One kept in the record has its text in `body`, for a project that keeps no docs in its code.
- **The planner records and updates it;** the user may. An updated event may change `location`, `body`, `title`, `purpose` and `state`.
- **A task's spec names a row** as the design it implements ([`3_TASKS.md`](../flows/3_TASKS.md)).

#### `messages`

**One row per [claim of an outside change](COMMUNICATION.md#5-one-session-claims-a-change): a request with the change's event in `about_event`.** The other rows are notices, requests and answers that sessions sent each other through an older tmb. They stay as history: nothing writes one or tells a session of it any more. What a row says, who sent it and its thread never change; an updated event may set only `state`, `held_by` and `to_session`. One that ends a message may also carry `why`, the reason, which stays in the event and has no column. Record kind `message`. The planner's tool `change_claim` writes it.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK |  |
| `thread_id` | TEXT | NOT NULL | FK → `messages.id`. The first message of its thread, itself for that one |
| `kind` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#messageskind--what-a-message-between-sessions-is) |
| `from_session` | TEXT | nullable | FK → `sessions.id`. The session that sent it. NULL: the user sent it. CHECK: NULL only on a notice whose `created_by` is the user |
| `to_session` | TEXT | nullable | FK → `sessions.id`. NULL for every planner session. CHECK: set on an answer |
| `body` | TEXT | nullable | Its text. CHECK: exactly one of `body` and `about_event` is set |
| `about_event` | TEXT | nullable | FK → `events.id`. The outside change a request is about. CHECK: only on a request. UNIQUE where it is set and `state` is none of `canceled`, `rejected` and `failed`, so a change is claimed once, and again when its request ended that way |
| `issue_id` | TEXT | nullable | FK → `issues.id` |
| `state` | TEXT | nullable | [ENUMS.md](../contributing/ENUMS.md#messagesstate--how-a-notice-or-a-request-stands). CHECK: one of its kind's, and NULL on an answer |
| `held_by` | TEXT | nullable | FK → `sessions.id`. The session that claimed it. CHECK: only on a request, and set when `state` is `working` |
| `created_by`, `created_at`, `updated_at` | TEXT | NOT NULL |  |

- **Example.** Two sessions claim one change at the same moment. Each claim reads the row and writes it under one write lock, so the second finds it `working` and is told who holds it.
- **Example.** A session claims a comment on the remote that every session was told of. That makes a request with the comment's event in `about_event`, `working` and held by that session.
- **Edge case.** The session gives the comment up, and its request ends `failed`. The next claim makes a new request about the same event.

#### `deliveries`

**One row per planner session and event it is to be told of.** It is not folded from events, since being told changes nothing of the work, and a rebuild leaves it alone. UNIQUE on `session_id` with `event_id`, so one event reaches a session at most once. When a planner's session asks for its news, the changes made outside every chat since the last routing, and [those of the user's that GitHub did not take](#a-change-the-remote-did-not-take-yet-is-kept), are routed: one write adds a row for each session a change concerns and moves the position in `meta` past them ([ENGINE.md](ENGINE.md#tmbs-own-events)). A claim's rows are written with the event they tell of, in one write. The end of a run that [stopped with its host's process](COMMUNICATION.md#a-planner-hears-of-its-work-that-stopped) gets one row, for the planner session that started the run or goes on in its conversation. 

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `session_id` | TEXT | NOT NULL | FK → `sessions.id` |
| `event_id` | TEXT | NOT NULL | FK → `events.id`. The change, or the event of the claim |
| `message_id` | TEXT | nullable | FK → `messages.id`. The claim. NULL on news. CHECK: exactly one of `rule` and `message_id` is set |
| `rule` | TEXT | nullable | Why the news goes to this session: [ENUMS.md](../contributing/ENUMS.md#deliveriesrule--why-news-was-delivered-to-a-session). NULL on a claim's row |
| `created_at` | TEXT | NOT NULL |  |
| `told_at` | TEXT | nullable | When the session was told. NULL until then |

- **Example.** Two other sessions know of a claim, and later its holder finishes it. Each of the two has two rows, one for the event that made the claim and one for the event that ended it.
- **Edge case.** A delivery the session was not told of yet can be taken back, and its row goes. One it was told of stays.
- **Edge case.** Every session with a row of a change leaves it untold. Each open session with no row of it gets one, [until a session is told](COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it). The end of a run is never offered this way.

#### `botob_bindings` and `botob_wake_routes`

Schema 78 adds two tables in TMB's own record. A rebuild preserves both. Each binding ties a TMB session to its host session, name, binding reference, canonical directory and verification time. Each wake route snapshotted that target for a message and recipient. Older builds wrote the routes, when a message between sessions could wake its receiver. Nothing adds or reads one now. Each event key, scope and target name is unique.

The claim time precedes any enqueue or delivery outcome. For example, a crash after claiming can leave both outcomes empty. Reading the route cannot authorize a second submission.

#### `message_routes`

Schema 77 recorded one legacy route per directed request. Nothing adds one now. These rows preserve earlier outcomes across rebuilds. They cannot establish a current binding.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `message_id` | TEXT | PK | FK → `messages.id`. The request |
| `session_id` | TEXT | NOT NULL | FK → `sessions.id`. The session it wakes |
| `transport` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#message_routestransport--what-a-requests-wake-goes-through) |
| `outcome` | TEXT | NOT NULL | [ENUMS.md](../contributing/ENUMS.md#message_routesoutcome--how-the-send-of-a-requests-wake-stands) |
| `created_at`, `updated_at` | TEXT | NOT NULL | When the route was chosen, and when its outcome was kept |

- **Example.** The client takes the message, and the row goes from `sending` to `accepted`.
- **Edge case.** tmb stops during the send. The row stays at `sending`, which every reader takes as `unknown`, and nothing sends it again.

#### `botob_bindings`

The latest verified BoToB enrollment each TMB session has recorded. Version 78 adds this table empty. Its rows survive a projection rebuild.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `session_id` | TEXT | PK | FK → `sessions.id`. The main planner |
| `host_session_id` | TEXT | NOT NULL | The host session ID confirmed at enrollment |
| `name` | TEXT | NOT NULL | The BoToB name from enrollment |
| `binding_ref` | TEXT | NOT NULL | The opaque BoToB binding reference |
| `scope` | TEXT | NOT NULL | The canonical directory of enrollment |
| `verified_at` | TEXT | NOT NULL | When enrollment was verified |

#### `botob_wake_routes`

One service wake route per message and recipient, as older builds wrote it. Nothing adds or updates one now; a [comment's wake](#botob_comment_routes) has its own table. Version 78 adds this table empty. Existing `message_routes` rows and their behavior are preserved.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `message_id` | TEXT | NOT NULL | FK → `messages.id`. PK with `session_id` |
| `session_id` | TEXT | NOT NULL | FK → `sessions.id`. The selected recipient |
| `name` | TEXT | NOT NULL | The BoToB name pinned at route selection |
| `binding_ref` | TEXT | NOT NULL | The binding reference pinned at route selection |
| `scope` | TEXT | NOT NULL | The canonical directory of the pinned enrollment |
| `event_key` | TEXT | NOT NULL | Stable correlation key for a wake. Unique with `scope` and `name` |
| `claimed_at` | TEXT | nullable | When a process claimed the only submission attempt |
| `enqueue` | TEXT | nullable | The submission result. See [ENUMS.md](../contributing/ENUMS.md#botob_wake_routesenqueue--submission-evidence) |
| `delivery` | TEXT | nullable | The latest confirmed delivery state. See [ENUMS.md](../contributing/ENUMS.md#botob_wake_routesdelivery--delivery-evidence) |
| `created_at`, `updated_at` | TEXT | NOT NULL | When the route was created and last updated |

- **Example.** For a message to every session, each recipient had a separate row, with the same event key for all recipients of that event. Binding changes leave those rows as recorded.
- **Edge case.** If the process stops after claiming a route, the claim remains. Receipt lookup can advance the recorded delivery state. The route cannot be claimed again, and final delivery evidence stays as recorded.

#### `botob_comment_routes`

One service wake route per comment on the remote and session, for a [comment's wake through BoToB](COMMUNICATION.md#a-comments-wake-may-go-through-botob). The route is written and claimed in one transaction before the send, under the same state rules as `botob_wake_routes`. A row is removed when BoToB says it did not record the wake, by [step 8 of a comment's wake](COMMUNICATION.md#a-comments-wake-may-go-through-botob). Version 80 adds this table empty. It is not folded from events, and its rows survive a projection rebuild. UNIQUE on `event_key` with `scope` and `name`.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `event_id` | TEXT | NOT NULL | FK → `events.id`. The event that made the comment. PK with `session_id` |
| `session_id` | TEXT | NOT NULL | FK → `sessions.id`. The session picked |
| `name` | TEXT | NOT NULL | The BoToB name pinned at route selection |
| `binding_ref` | TEXT | NOT NULL | The binding reference pinned at route selection |
| `scope` | TEXT | NOT NULL | The canonical directory of the pinned enrollment |
| `event_key` | TEXT | NOT NULL | The opaque key of the send: the event's id, the same for each recipient |
| `claimed_at` | TEXT | nullable | When a process claimed the only submission attempt. CHECK: set wherever `enqueue` or `delivery` is |
| `enqueue` | TEXT | nullable | The submission result, with the values of [`botob_wake_routes.enqueue`](../contributing/ENUMS.md#botob_wake_routesenqueue--submission-evidence) |
| `delivery` | TEXT | nullable | The latest confirmed delivery state, with the values of [`botob_wake_routes.delivery`](../contributing/ENUMS.md#botob_wake_routesdelivery--delivery-evidence) |
| `created_at`, `updated_at` | TEXT | NOT NULL | When the route was created and last updated |

- **Example.** A comment left untold for 10 minutes wakes a second bound session. It gets its own row, with the same event key.
- **Edge case.** BoToB refuses the wake. The row stays with the refusal, and nothing wakes that session for that comment again.

#### `sync_state`

One row per remote repository and list. It is not folded from events: a poll that finds nothing writes no event. A lost row costs one full pass.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `remote` | TEXT | NOT NULL | FK → `remotes.id`: the remote repository. PK with `list`. A fork has two remotes, so two sets of rows |
| `list` | TEXT | NOT NULL | Issues, comments, review comments, pull requests, milestones, releases or tags; or `listener`, the [session listener](COMMUNICATION.md#the-listener-lives-only-while-a-session-is-open)'s row on the origin remote, whose `claimed_by` names its process, `claim_until` the end of its lease, `synced_at` when it last started or was tried, `tag` the version of the build that started it and that process again, `resume` the length of its lease in milliseconds and `last_error` why its stream failed; or `details`, the batched ask's row, whose `resume` holds the items it missed or has still to ask. A remote whose batched ask never had an item to ask after a fold, nor missed one, has no such row; or `mentions`, whose `resume` holds the issues and pull requests the record lacks that a comment mentions [the project's account](#a-mention-of-the-projects-account) or [a team it is in](#a-team-of-the-projects-account) on, or that the account [commented on or reviewed](#a-comment-or-a-review-by-the-projects-account), still to ask for, by kind and number, with the `reasons` and whether a member of the project mentioned the account, or its team, an entry with no `reasons` being a mention, and one whose `reasons` list is empty an item with a comment that may wake a session, whose ask failed; or `reviewed`, the search for the pull requests the account reviewed, whose `resume` holds the logins still to search for, each with the time to go on from, NULL for the start, inside one second also the time opened, and why the remote refused the search for good, if it did; or `failed_checks`, the [ask for failed checks](#failed-checks-are-read-attempt-by-attempt)' row, whose `resume` holds the pull requests still to ask; or `failed_checks_open`, the same for the open ones read again at each poll, whose turn comes next; or `failed_checks_past`, the same for the pull requests tmb linked to a feature branch or a task before the first such ask, whose `full_pass_at` says when they were listed; or `failed_checks_parts`, whose `resume` holds [how far the read of each large pull request came](#a-large-pull-request-is-read-in-parts), by its remote id; or `failed_checks_base`, the [base branch's](#how-the-checks-after-a-merge-are-read), whose `resume` holds the branch, whether a commit of its history had a check, [the place](#the-place-of-a-commit-on-a-base-branch) of each commit of the last history, the signature of each commit's checks when it was last dealt with, the commits with more suites than the history gives of which one still runs, each with the times of its first and last such read, the commits whose read failed, each with that signature and the times of its first and last failure, how many commits a request may hold when the remote refused more, and since when, the failures whose last pass is still searched for, each with the oldest commit looked through, and whether the history is to be asked for apart, as the remote rejected the batched ask with it, and whose `full_pass_at` says when the branch was first read; or `failed_checks_queue`, the merge queue's, whose `resume` holds the newest 500 drops, each with its commit, the time of the drop and whether the commit still has to be read, as one whose checks still ran when read has for a day after the drop, the commits whose read failed, the merge commits read to their end, by the failure they were read for, and the last passed pull request asked again, where the next poll goes on, and whose `full_pass_at` says when a poll first looked for drops; or `failed_checks_fields`, whose `resume` holds the [fields of a check the remote refused](#failed-checks-are-read-attempt-by-attempt), made at the first refusal; or `failed_check_failures`, the ask for [what failed inside them](#what-failed-inside-a-failed-check), whose `resume` holds the failed checks asked for and not read, the longest ago first; or `remote_lists`, the [last read of the remote's lists](#the-read-of-a-remotes-lists), in `resume` with the time read and the names that are new; or `teams`, the [teams of the project's account](#a-team-of-the-projects-account), whose `resume` holds each login's slugs, when the remote was last asked and for which logins, and whether the planner was told that they cannot be read; or `backfills`, what each [backfill](#a-backfill-runs-only-on-the-users-yes) owes, its cost and the user's no, in `resume`; or `backfill_github_fields`, whose `resume` holds the items that backfill has still to read, `full_pass_at` when they were listed and `wait_until` the wait a backfill was asked for; or `backfill_pull_request_links`, the same for the pull requests with no link not judged yet, by their record ids; or `backfill_change_accounts`, the same as `backfill_github_fields` for the items whose timeline that backfill has still to read; or `backfill_list_fields`, the same for the items that backfill has still to read; or `project_scope`, whose `resume` names the token scope that [GitHub Projects](GITHUB_FIELDS.md#github-projects) need while the sign-in lacks it, NULL once it is granted |
| `tag` | TEXT | nullable | The tag the remote gave last time, sent back to ask "has anything changed?" On the `backfill_list_fields` row, what the list made last covers beside the first version's fields: `own-author`, the authors of tmb's own pull requests |
| `since` | TEXT | nullable | The time the next "what changed?" asks from. On the `failed_checks`, `failed_checks_open`, `failed_checks_past`, `failed_checks_base` and `failed_checks_queue` rows, when their last ask failed; NULL after a good one. On the `reviewed` row, when the last search was owed. On the `settings` row, when the last poll that read the lists to their end began. On the `releases` and `tags` rows, when the last read from the first page began, which says when the weekly whole read is due |
| `resume` | TEXT | nullable | Where a read that was cut short stopped, as the remote's reader gave it. The next read goes on from there. NULL after a complete read |
| `synced_at`, `full_pass_at` | TEXT | nullable | When the last poll ended and the last full pass started, so a reader knows how old the copy is |
| `wait_until` | TEXT | nullable | Set when the remote asks for a wait. On a list's row, no poll runs before it. On the `details` row, it holds back only the next batched ask: the lists are read as their own rows allow, and the items the ask is for wait in `resume`. On the `mentions` row, it holds back only the asks for those items, and on the `reviewed` row only that search. On the `failed_checks`, `failed_checks_open`, `failed_checks_past`, `failed_checks_base`, `failed_checks_queue`, `failed_check_failures`, `remote_lists`, `teams`, `backfill_github_fields` and `backfill_change_accounts` rows, it holds back neither the lists nor the batched ask. A wait on any row holds back the ask for failed checks, the one for what failed inside them, the read of the remote's lists, the one of the account's teams, and a [backfill](#a-backfill-runs-only-on-the-users-yes) that sends a request |
| `claimed_by`, `claim_until` | TEXT | nullable | The short claim one syncer holds, which runs out by itself |
| `last_error` | TEXT | nullable | Why the last poll failed, which `tmb doctor` shows. NULL after a good one. On the `details` row it also names each item the remote rejected even when asked for alone. On the `teams` row, why the account's teams could not be read. On the `reviewed` row, why a search was refused, which stays while one refused for good is not made |

- **Example.** A first read of a large repo is cut short. The row keeps where the read stopped, and the next read goes on from there. It never starts over.
- **When a full pass is due.** A full pass reads the issues, pull requests and milestones from the start. A poll makes one when the remote never had one, when the newest one started a week ago, when the `sync` setting [takes more issues or pull requests](#widening-the-setting), or when one of these lists has a `synced_at` and no `full_pass_at`. An upgrade of the record clears a list's `full_pass_at` so that the next poll fills a new field on every item the pass lists, whatever the other lists' times say. The upgrade to version 52 also cleared every list's tag and since-time, so the comments are read from the start too. A list whose kind is turned off makes none due. A pass that fails keeps the old `full_pass_at`, so the next poll past the two minutes, or past the remote's wait, tries again. A list read from the start by itself, as milestones just turned on, keeps its own `full_pass_at`, and takes the other lists' newest only when it has none.
- **Edge case 1.** Milestones are few and come in no order of change, so every read that finds a change lists them all. Their tag is kept only when the whole list fits one page: the first page's tag says nothing of the later pages, so a longer list keeps none and is read whole each time.
- **Edge case 2.** The remote cannot be read at all. `last_error` says why, and the project works as local. The reasons are told apart, because the fix differs: the host is not GitHub, the `gh` program is missing, no one is signed in, there is no network, or the remote asked for a wait.

#### `meta`

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `key` | TEXT | PK |  |
| `value` | TEXT | NOT NULL | CHECK `json_valid(value)` |

- **Example.** The record's facts apart from its history: which tmb wrote its shape, the newest event up to which the changes made outside the planners' chats and the user's changes that GitHub did not take were routed to their sessions (`routed_through`, [ENGINE.md](ENGINE.md#tmbs-own-events)), how the last [price copy](#prices-are-copied-once-a-day) went, when the [checks after a session start](COMMUNICATION.md#when-the-syncer-runs) were last started and how many things they last found (`start_checks`), which base commits of each repo [count as compared for which areas](../reference/README.md#updating-areas-and-concepts) (`compared_commits`), and how much usage of sessions with no tmb work [was not carried over](#usage-held-as-totals) (`usage_left_out`). Writing one is not an event.
- **Edge case.** A record from an older tmb has no `routed_through` and up to two positions of its own: `planner_told_through`, the newest outside change it told any planner of, and `pending_told_through`, the same for the user's changes that GitHub did not take. The first routing starts each kind where its own position stopped. In the write that keeps the deliveries it sets `routed_through` and removes both old keys, so nothing is told twice and nothing untold is lost. Where the older tmb never told any of the user's changes that GitHub did not take, all of them are routed.

#### `search_entries`

One row per entry of the full-text index ([Search](#search)). It is not a projection, and a rebuild makes it again with the index.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `entry` | INTEGER | PK | The entry's key in `search`. Two hits with the same score come in its order |
| `record_kind` | TEXT | NOT NULL | `issue`, `comment`, `task`, `doc` or `pull_request_review`. Unique with `record_id` |
| `record_id` | TEXT | NOT NULL | The record whose texts are searched |
| `issue_id` | TEXT | nullable | The issue it is on; NULL for a doc, a review and a comment on a pull request |

#### `prices`

One row per price copied from the [published price file](../contributing/PRICE_LIST.md#4-the-fields), whose fields its columns are. It is not folded from events, and rows are only added ([Prices are copied once a day](#prices-are-copied-once-a-day)).

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | INTEGER | PK | SQLite's own row number, not a ULID: it grows in the file's order for each model, which settles two prices valid from the same time |
| `vendor`, `model`, `kind` | TEXT | NOT NULL |  |
| `cache_ttl` | TEXT | nullable |  |
| `tier` | TEXT | NOT NULL |  |
| `prompt_over`, `prompt_up_to` | INTEGER | nullable |  |
| `region` | TEXT | nullable |  |
| `amount` | REAL | nullable | NULL once the vendor no longer lists the price |
| `currency`, `valid_from`, `valid_from_basis`, `fetched_at`, `source` | TEXT | NOT NULL |  |

- **Edge case.** A row equal to a held one in every field is not added again.

#### `exchange_rates`

One row per day of the published file's exchange rates, copied with the prices. It is not folded from events, and rows are only added.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `date` | TEXT | PK | The day, as `2026-12-21` |
| `base` | TEXT | NOT NULL | The currency the rates are for one unit of |
| `rates` | TEXT | NOT NULL | JSON `{currency: units}`. CHECK: a JSON object |
| `fetched_at` | TEXT | NOT NULL |  |

#### `model_requests`

**One row per request a model answered, held once whoever reads it.** What a run or a session used is the sum of its rows, one part per UTC day, service tier, region and prompt range, and what that comes to is worked out when it is read, each day's tokens at the [price](#prices) in force then. So a price that comes late needs no write. A usage that came with no requests is there as [totals](#usage-held-as-totals). These rows are the one source of tokens and amounts: every read of a run, a session, a task, a pull request or a page sums them, and no other column and no event holds either. The upgrade to version 81 dropped the columns `cost` and `amount` of `runs` and `sessions`. The events from before keep theirs with `usage_delta`, and a rebuild leaves those out.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `source_id` | INTEGER | NOT NULL | → [`request_sources`](#request_sources). With `request_id` the primary key |
| `request_id` | BLOB | NOT NULL | The request's own id. An id of Anthropic's, `msg_` and 24 digits and letters, is kept as 18 bytes, the number it writes in base 62; any other is kept as its text |
| `group_id` | INTEGER | NOT NULL | → [`usage_groups`](#usage_groups) |
| `first_at`, `last_at` | INTEGER | nullable | The time of its first and its last line, in milliseconds since 1970. NULL when the host's log gives none |
| `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens` | INTEGER | NOT NULL | Its tokens; the input leaves out what was read from or written to the cache |
| `cache_write_5m_tokens`, `cache_write_1h_tokens` | INTEGER | nullable | The part of `cache_write_tokens` written for five minutes and for an hour, NULL when the host does not say |
| `total` | TEXT | nullable | NULL on a request. On a [usage that came with no requests](#usage-held-as-totals), `split` for one part of a model's usage and `unsplit` for all of it. `unnamed` on the tokens a host counts [beyond the requests it names](ADAPTERS.md#each-model-request), which a reading gives beside its requests. CHECK: one of the three |

**It is not in the change log.** No write to it makes an event, and a rebuild leaves it alone, as it does `prices`. A request does not change once it is answered, so its row needs no history, and an event for each would take over ten times the row.

**A row takes about 100 bytes.** 100,000 real requests of Claude Code took 102 bytes each, with the indexes and the groups. The id is in the table and again in its index, so its length decides most of that: hence the packed ids, the short numbers for what rows share, and no index by time.

- **Read again.** A request held already is not added. Its counts and its last time grow to the later reading's and never fall, as a host writes the final usage last. Of a reading of more than 500 requests only the last 200 are looked at, when at least half of those are held and the earlier ones are as many as the owner holds of each kind: a host's log only grows, so the earlier ones are held as they are.
- **Who made it.** A request belongs to the run whose reading gives it, or to the session's when no run's does. One held under a session moves to the run that is then found to have made it: the run the session claimed, or that of an agent of its own read later. Else a request keeps its owner, also when another run's or a session's transcript holds a copy, and when its agent is resumed and gets a later run.
- **A fork's copy.** A run forked from a session, or from another run, has only the requests it made itself: those its transcript copied from its starter's are [left out of the reading](ADAPTERS.md#each-model-request), so the order of the two readings does not matter. Where nothing tells the copied ones, a request that a session holds stays with it, unless that session claimed the run. When the run ends before the session's first reading that gives such a request, the run holds it, and that later reading does not move it. Either way it is held once.
- **An agent started inside a run.** Its requests belong to its own run when it has one, else to the nearest run above it, whose group names the agent in `agent_id`. The run's cost counts them; its `model` does not. They move when the agent's own run, or a nearer one, records them later.
- **A session with no tmb work keeps none.** A session has tmb work when it, or another session of its [conversation](#conversations), started a task or a run, made or changed an issue, a note, a review or a feature branch, or sent, received or claimed a message. A notice to every session is no work of those it reaches. Until then nothing of its tokens is written. A reading covers the whole transcript, so the first one after the work starts records the earlier requests too.
- **A failure never stops a host's hook.** A reading that these tables refuse is held as totals.
- **Example 1.** A planner's session used 3,000 tokens and starts a worker as a fork of itself. The worker's transcript opens with a copy of those requests and then holds one of 50. The session has 3,000 and the run 50, whichever is read first.
- **Example 2.** A run's transcript and a copy of it in the session's both hold `msg_01A`. It is one row, the run's, whichever was read first.
- **Edge case.** A request with tokens has no time. Its model's usage then has totals and no parts, so its amount says `not_split`.
- **Edge case.** A session of a conversation ended with no tmb work, and a later session of the same conversation starts a task. The first one is not read again, so its usage is not recorded.
- **Edge case.** A forked session's transcript copies requests that the first session holds only within a total. The copy does not say so, and the fork counts them too until a reading of the first session proves its total.
- **Its model.** Recording a request adds the [`models`](#models) row of the model it names, and a rebuild adds those of all rows here.

##### Usage held as totals

**A usage that comes with no requests is held as rows that say they are totals, so none is lost.** Such are the output of a host [tmb started](ADAPTERS.md#a-worker-or-reviewer-on-another-host) that left no transcript, and a reading that gives a cost alone. A model's usage that is split gives one `split` row per part, and any other one `unsplit` row. A newer one takes the place of the owner's totals, and leaves out what the owner's own requests hold already. An output's own requests, which Antigravity's gives, are not recorded, as their ids are not those of the transcript.

**The upgrade to version 81 wrote the usage held until then as rows that say they are totals.** It read the `cost` of each run and of each session with tmb work: a model's usage that was split gave one `split` row per part, and any other gave one `unsplit` row. The rows of an owner add up to the cost it had.

- **An unsplit total stays unsplit.** Its days are not known, so its model's usage has no parts and its amount says `not_split`, whatever time the row holds.
- **Its times.** `first_at` is the part's or the model's first use, NULL when the cost names none. `last_at` is the cost's last use, else the owner's end, else the last event of the owner's that tmb did not write itself.
- **Its id** is `total:`, the owner, its place in the cost and the model, so the same record always gives the same ids.
- **The totals of a session with no tmb work** stay in the events only, and [`meta`](#meta) keeps under `usage_left_out` how many sessions and tokens those are.
- **A session that claimed a run** has its usage on that run, so a cost it holds too is not carried over a second time.

**A later reading takes a total's place only when it proves it.** The reading's requests up to the total's last time must add up, per model and in all four counts, to exactly the owner's total. Then the total goes and the requests come, in one transaction. Else the total stays and only the requests that began after its last time are added. The requests of agents started inside the run were never in its total: they take no part in the proof and are always added.

- **Example.** A run's total is 900 tokens up to 10:00. Its transcript holds requests of 600 and 300 tokens up to 10:00 and one of 50 after it. The three requests take the total's place.
- **Edge case.** The host dropped the first request from its transcript. The other two do not add up, so the run has its total and the request after 10:00.
- **Edge case.** A request began before the total's last time and ended after it, and the reading does not prove the total. The total may count a part of it, so it is not added.
- **Edge case.** The output of a run tmb started on the command line gave 900 tokens, and its transcript, read later, adds up to 850. The run keeps the output's 900.

#### `usage_groups`

What many requests share, each combination once, a NULL being a value like any other. It is not folded from events; a group that its last request leaves goes.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | INTEGER | PK | SQLite's own row number, not a ULID, so that a request names its group in two or three bytes |
| `run_id`, `session_id` | TEXT | nullable | → `runs` or → `sessions`: the run that made the requests, else the session that made them itself. CHECK: exactly one |
| `host`, `model` | TEXT | NOT NULL | As the host spells them |
| `provider`, `billing` | TEXT | nullable | [How they were billed and by whom served](#how-a-run-was-billed-and-by-whom-its-model-was-served), NULL when not known |
| `tier`, `region` | TEXT | nullable | In the price file's words. A NULL tier is one the host did not say, a NULL region the vendor's default |
| `prompt_over`, `prompt_up_to` | INTEGER | nullable | The whole prompt of each request was over the first and up to the second. NULL is no bound, and both NULL is not known |
| `agent_id` | TEXT | nullable | The host's own id of the agent that made them, when it was started inside the run and is not the run's own. NULL on the owner's own requests |

#### `request_sources`

Where a request's id is unique: at its host, or in one transcript of a host whose own ids are not. It is not folded from events, and it lets a request name both in one short number.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | INTEGER | PK | SQLite's own row number, not a ULID |
| `host` | TEXT | NOT NULL |  |
| `transcript` | TEXT | nullable | The transcript's own id, NULL when the host's ids are unique at the host |

#### `request_reports`

**One row per request that the provider itself reported on after it was answered.** A host's transcript gives a request's tokens; the provider says which company served it, at what real cost and how it went. OpenRouter is the one provider built (`src/engine/team/openrouter-reports.ts`). Like `model_requests` it is not folded from events: writing a report makes no event, and a rebuild leaves it alone. The table came with schema version 86, and an upgraded record starts with no row in it.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `provider` | TEXT | NOT NULL | Who reported, `openrouter`. With `request_id` the primary key |
| `request_id` | BLOB | NOT NULL | The id `model_requests` holds the request by, kept as [its `request_id`](#model_requests) is: the message's `msg_…` on Claude Code, the response's `gen-…` on Codex |
| `provider_request_id` | TEXT | NOT NULL | The id the provider reports the request by, `gen-…` at OpenRouter. The host's file names it; neither id is derived from the other |
| `run_id` | TEXT | NOT NULL | → `runs`: the run the report was asked for |
| `served_by` | TEXT | nullable | The company that served it, as the provider names it, such as `Morph` |
| `model` | TEXT | nullable | The exact model that answered, with its date |
| `upstream_id` | TEXT | nullable | The serving company's own id of the request |
| `tier`, `region` | TEXT | nullable | In the provider's words: its `default` is `standard` in the price file's |
| `cost_usd` | REAL | nullable | What the request really cost, in US dollars: OpenRouter's `total_cost` plus `upstream_inference_cost`, which is what the serving company charges when the user gave OpenRouter a key of their own for it, and else 0. `details` keeps both. NULL when the report has no `total_cost` |
| `input_tokens`, `output_tokens`, `reasoning_tokens`, `cache_read_tokens` | INTEGER | nullable | The provider's own counts, each as it defines it. They are not added to those of `model_requests`, whose input leaves out the cache. OpenRouter does not report cache writes |
| `first_token_ms`, `generation_ms` | INTEGER | nullable | The time to the first token and that of the generation |
| `finish_reason`, `native_finish_reason` | TEXT | nullable | Why it ended, in the provider's words and in the serving company's |
| `quantization` | TEXT | nullable | [How the served model was quantized](#the-quantization-of-a-request). NULL when it was never looked up |
| `attempts` | INTEGER | nullable | How many attempts at serving it the provider made |
| `made_at` | INTEGER | nullable | When the request was made, in milliseconds since 1970 |
| `details` | TEXT | nullable | JSON: the other fields of the report, under the provider's names. CHECK: valid JSON |

- **NULL is not said.** A field the report lacks stays NULL, never 0.
- **No account.** A member of `details`, at any depth, whose name says that it names an account, an app, a workspace or a user, such as `app_id`, `external_user` or `workspace_id`, is left out before the row is written.
- **Written again.** A later report of the same request replaces each value it says and keeps the others, those inside `details` too.
- **Its model.** Recording a report adds the [`models`](#models) row of the model it names, and a rebuild adds those of all rows here.

**It joins `model_requests` on `request_id`.** Both tables keep an id in the one form `src/engine/record/request-ids.ts` gives, text or packed bytes, so plain equality finds the pair, and an id given as text goes through `packedRequestId` first. `provider_request_id` takes no part in the join, as on Claude Code `model_requests` does not hold it. The key of `model_requests` begins with `source_id`, so a query goes through `request_sources`. `requestReports.joinedReportsOf(run)` is that join.

- **Example.** A run made `gen-1` and `gen-2`, and OpenRouter reported $0.002 for the first. The run's real cost is $0.002 over one request, and `gen-2` is the one still to ask for.
- **Edge case.** The transcript was not read yet, or a total stands for its requests. The report is there with no request beside it.
- **Edge case.** An agent started inside the run has a run of its own, which holds the request. The join finds it there, while the report stays with the run it was asked for.

##### The quantization of a request

A report does not say it. It is the one value that all endpoints of the model at the serving company hold. Where the report's tier ends the `tag` of some of them, as `flex` does `primeintellect/flex`, only those count.

- **Edge case.** The endpoints differ, one says `unknown`, or none is of that company: the value is `unknown`.
- **Edge case.** The endpoints could not be read: it stays NULL, as it was not looked up.

#### `models`

**One row per model ID a run, a session, a [request](#model_requests) or a [report](#request_reports) names**, in a run's `model`, in a request's group or in a report's `model`, spelled exactly as they hold it, so a join needs no rewriting. The row is added in the transaction of the event, the request or the report that first names the ID. `<synthetic>`, which Claude Code writes for a message no model made, gets none, nor does `unknown`, which stands for a model a usage does not name. The vendor is no column: who served a run is that run's [`provider`](#how-a-run-was-billed-and-by-whom-its-model-was-served).

It is not folded from events, since its names come from the running tmb's own table of names, and a rebuild leaves it alone.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK | The model ID. CHECK not blank |
| `family` | TEXT | nullable | The brand, such as Claude |
| `model` | TEXT | nullable | The tier, such as Opus |
| `version` | TEXT | nullable | The number with dots, such as `5.6` |

**NULL means that tmb could not tell the part.** When a later build of tmb can, opening the record fills it. A part that is set never changes, so two builds of tmb on one record do not undo each other.

- **Example.** An older tmb does not know a new brand and leaves all three NULL. The next tmb knows it: its first open fills them, and the older one leaves them as they are.
- **Edge case.** The record is locked or read-only at that open. The open succeeds, and the next one fills the parts.
- **Edge case.** The upgrade to version 76 added a row for each ID the runs and sessions held then, with no names, and its own open filled them. An ID that only an older event names, such as a short name the upgrade to version 48 replaced, has no row.

##### How a model's names are read from its ID

The ID is read in lower case, without a reseller's prefix or a bracketed variant, from its brand to the first word that is neither a tier nor a version. What stands after that word is not read, since a set part is never corrected.

| Rule | Example | Edge case |
|---|---|---|
| The family is the brand the ID begins with, by the one table of names in `model-names.ts` | `gpt-6-luna` → GPT / Luna / 6 | `mystery-1` begins with no brand the table knows: all three are NULL |
| A reseller's prefix and a bracketed variant are dropped | `anthropic/claude-opus-5.6[1m]` → Claude / Opus / 5.6 | `hf.co/someone/Llama-3.2-3B` → Llama / NULL / 3.2: the whole path goes |
| The model is the words beside the version | `gemini-3-flash-lite` → Gemini / Flash Lite / 3 | A prefix that is itself a model names it: `codestral:22b` → Mistral / Codestral / NULL |
| The version is the first number, or two whole numbers side by side | `claude-opus-5-6` → Claude / Opus / 5.6 | `o3-mini` → OpenAI o-series / Mini / 3: the digit in the brand's name is the version |
| A size, after a colon or as a word, is no version | `gpt-oss:20b` → GPT / OSS / NULL | `llama3.2:3b` → Llama / NULL / 3.2: a number joined to the brand is one |
| A trailing date or build number is no version | `claude-haiku-4-5-20251001` → Claude / Haiku / 4.5 | `gpt-5-2026-08-07` → GPT / NULL / 5: the parts of a date are not read as numbers |
| A trailing effort, `minimal`, `low`, `medium`, `high` or `xhigh`, is no part | `gemini-4-neon-medium` → Gemini / Neon / 4 | `gpt-5.1-codex-max` → GPT / Codex Max / 5.1: `max` also names tiers, so it stays |
| A word on how the model was tuned or packed, such as `instruct` or `preview`, ends the reading | `gemini-3-pro-preview` → Gemini / Pro / 3 | `deepseek-chat` → DeepSeek / NULL / NULL |
| Letters and digits in one word end it too | `deepseek-r1` → DeepSeek / NULL / NULL | `deepseek-v4` → DeepSeek / NULL / 4: a `v` before a number is a version |

#### `model_builds`

**One row per exact build of a local model**, so two builds under one name are two rows. With a digest, the same `model_id` and `digest` are the same build: its NULL columns are filled from a later answer, and its set ones stay. Without a digest, two answers are the same build when every column but `id` is the same, NULL counting as equal to NULL. A row is added when no held one is the same, and an answer that says nothing of the file adds none. It is not folded from events, since it is a fact about a file a server holds and not state of the project; a rebuild leaves it alone, so the ids that [`local_runs`](#local_runs) and its events name stay valid.

| Column | Type | Null | Holds and constraints |
|---|---|---|---|
| `id` | TEXT | PK | ULID |
| `model_id` | TEXT | NOT NULL | FK → `models.id`, whose row is added with the build when there is none |
| `digest`, `quantization`, `format` | TEXT | nullable |  |
| `size_bytes` | INTEGER | nullable |  |
| `parameter_size` | TEXT | nullable | As the server writes it, such as `20.9B` |
| `architecture` | TEXT | nullable |  |
| `max_context` | INTEGER | nullable | The longest context it supports, in tokens |

- **Example.** `gpt-oss:20b` is pulled again and its digest changes. The next run adds a second row under the same `model_id`.
- **Example.** The server gives the digest of `gpt-oss:20b`, but does not answer in time what its longest context is, so `max_context` is NULL. The next run gets that answer, and the same row takes it.
- **Edge case.** A server gives no digest once. That answer is a build of its own, as tmb cannot tell that it is the one it knows.
- **Edge case.** vLLM says nothing of the file, so its runs have no build and `build_id` stays NULL.

### The remote columns

**Every record the remote also holds carries the remote's own id.** The four mirrored tables are `issues`, `comments`, `pull_requests` and `milestones`; [`releases`](#releases) has the same columns by rules of its own.

| Column | Holds |
|---|---|
| `remote` | FK → `remotes.id`: the remote repository the row is mirrored from. For a fork it is the upstream |
| `remote_id` | The remote's own id for the item, which a rename does not change. UNIQUE with `remote`. NULL for a local row, which the syncer leaves alone, but for a [milestone's title](#milestones) |
| `remote_updated_at` | The remote's time of last change, so an unchanged item is skipped. When only this time moved, the syncer keeps the new one by one `updated` event carrying only this column, so the next poll does not ask for the item's details again and a rebuild gives the time back. Such an event leaves the row's `updated_at` as it was. Such an event is left out of the planner's list of changes made outside its chat |
| `remote_gone_at` | When the syncer found it deleted or out of reach. NULL while it is there |

- **Example 1.** An issue is closed in the browser. The syncer finds its row by `remote_id` and writes one `updated` event, made by tmb's syncer, whose `actor_remote` names the account that closed it.
- **Example 2.** Nothing changed since the last poll. The syncer sends back the tag it kept in `sync_state`, the remote answers "not modified", and no event is written.
- **Example 3.** A comment names its issue or pull request by number, not by id. The syncer finds the parent row by its remote and number.
- **Example 4.** A list answer leaves out who closed or merged an item, what a pull request closes, its review decision and checks, its size, merge state and reactions, its reviews and which review threads are resolved, and an issue's parent, the issues it is blocked by, the one it duplicates, its pin, its linked branches and its [Projects](GITHUB_FIELDS.md#github-projects). The syncer asks for these in a batched ask, only for the items a list showed as new or changed, for the [open pull requests, those whose checks passed in turns](#failed-checks-are-read-attempt-by-attempt), and once an open pull request held from before `closes_read`, so its closing issues are read, by the remote's id, at most 100 items an ask, one ask after another; a poll that changed nothing asks only for open pull requests, and for nothing when none is open. An item the record already holds and the list showed as changed is asked for before the fold, so the `updated` event that writes a change names [the login that made it](#events). A new issue or pull request is asked for after the fold and its keeping, with the items an earlier ask missed, and what the ask says of it is filled in by one more `updated` event. So a first import folds every list before it asks anything. The links between issues are asked the same way: the syncer writes an issue's parent, blocked_by and duplicate_of links as tmb's syncer, to the linked issues the record holds, and removes only the links of those kinds it wrote that the remote no longer reports, but for a duplicate_of to an issue gone from the remote, which ties a transferred issue to its old row (edge case 1); a link anyone else wrote stays ([ISSUES.md](ISSUES.md#how-fields-and-labels-are-applied)). A linked issue the record does not hold, and a link the engine refuses, such as one closing a cycle of blocked_by links, is skipped and fails nothing. GitHub has no built-in issue priority: the issue field `Priority`, which the issue list gives, sets [`issues.priority`](#what-the-record-takes-from-a-github-issue), and a Projects field never does. An ask that fails, or that the remote asks to wait, never holds the fold back: the `details` row of `sync_state` keeps the error, the wait and the items it missed, and the next poll asks for them again.
- **What one batched ask reads of a pull request.** Its 50 newest reviews, its 30 newest review threads with the first 20 comments of each, and the ids of its first 100 commits. One with more is marked cut on its row and is never asked again for the rest. For 100 pull requests GitHub counted 78,300 nodes of the 500,000 it allows and 35 rate-limit points (2026-12-23); for 5, 2 points. The commit ids came after that count: by the same rules they add 10,000 nodes and 1 point for 100 pull requests, and no request. The 30 newest timeline items, read of an issue too, add 3,000 nodes and 1 point for 100 items by the same rules, and no request; the 30 newest changes of an issue's fields add as much again for 100 issues. A thread's marks go to the review comments the record holds, matched by the remote's id.
- **When the marks can be late.** An item is asked for when a list shows it changed. The upgrade to version 52 makes no extra ask, so an item held from before gets these fields when it next changes, at the next poll for an open pull request whose checks have not passed, in its turn for an open one whose checks passed, or from the `github-fields` [backfill](#a-backfill-runs-only-on-the-users-yes).
- **A server that lacks a field.** An older GitHub Enterprise Server rejects the whole query for one field it does not have. The fields it may lack are asked in groups, such as the review threads or the timeline; the syncer asks once more without the groups the errors name, and the rest is read. A type or a timeline kind it does not know counts as such a field. What a group left out would fill stays as it is. Projects are such a group too, left out while the token lacks their scope ([GITHUB_FIELDS.md](GITHUB_FIELDS.md#github-projects)).
- **Edge case 1.** An issue is transferred to another repo. The full pass asks for each held item its lists no longer show. Where the answer keeps the remote's id, the row is kept and its `remote` and address updated. Where it comes back under a new id, the old row is marked gone, the answer is held as its own row, new or found by its remote id, and the new row links to the old as `duplicate_of`, written by tmb's syncer. The new row is held even when it is closed and only the open issues are copied, because the old one was held. A pull request that comes back under a new id is handled the same way, with no link: `duplicate_of` links issues only.
- **Edge case 2.** An issue is deleted on the remote. The full pass sets `remote_gone_at`; the row and its history stay.
- **Edge case 2a.** A milestone gone from the remote still holds its title, and a new remote milestone of the repo takes the same title. One title per repo allows no second row, so the syncer first renames the gone row `<title> (gone)`, or `<title> (gone <short id>)` when that is taken too; it keeps its id and its issues. A row of a remote the repo no longer reads is renamed the same way, and nothing else of it changes. A gone row is never adopted as a local milestone of that title. A row still on the remote that holds the title, as when two milestones swap titles, waits as `<title> (stand-in <short id>)` until a poll brings its own title, most often the same one; a full pass that finds it gone names it as above, or gives it its title back when that is free. A local row steps aside too ([`milestones`](#milestones)). When the title with the short id is taken as well, a counter follows the id: `<title> (gone <short id> 2)`.
- **Edge case 3.** GitHub rejects a batched ask whole, with no nodes in its answer, because of one item in it. The syncer splits the batch in halves and asks each again, one after another, until that item is alone, which costs at most 2·ceil(log2(batch)) asks more, 14 for a batch of 100. The others are answered; that item, rejected even alone, is not asked again, and the `details` row's `last_error` names it. GitHub also rejects a query whole for a timeout or its size, and may answer 502 or 504 for one that took too long: then no item is ever alone and rejected, the split stops within the same number of asks, and every item not answered is kept as missed for the next poll. A wait the remote asks for during the split ends the asking, and the items not answered are kept as missed.

### The read of a remote's lists

**The syncer reads a repo's labels, enabled issue types, issue fields and whether it has an open milestone with GraphQL queries alone, and writes nothing to the remote or to `config.toml`.** It is one query, and one more for each further page of labels. [Onboarding](../flows/2_ONBOARD.md#the-issue-lists-follow-the-project) asks for it. The last read is kept once for each remote, with its time, in the `remote_lists` row of `sync_state`, with the wait the remote asked for when it refused the read. Each label is kept with its description, its color and the remote's lasting id for it, and each issue type with its description and color. The same query says which login `gh` is signed in as and whether it belongs to the repo's project, for [whose mentions tmb recommends](../flows/2_ONBOARD.md#whose-mentions-count). That row is no polled list: it has no claim, full pass, synced time or error.

- **When.** After a whole poll that succeeded, the syncer reads a remote's lists when the last read is an hour old or more, or there is none, and they are of use: they were kept before, or a repo of that remote follows them or has a key of `required` on. A poll of some lists, such as the listener's tick, reads none, and neither does one while the remote asked for a wait, on any row of `sync_state`. It comes after the failed checks, so a wait asked for there holds it back in the same poll, and before the names of [what failed inside them](#what-failed-inside-a-failed-check), which a wait asked for here holds back. A failed read keeps the last lists, is not repeated before the next hour and never fails the poll.
- **Followed.** A list set to `"remote"` ([CONFIG.md](CONFIG.md#labels)) is the last read, converted, for every repo of that remote. With nothing read yet, tmb's default labels are in force, with no types or fields, and `settings_get`, `tmb config` and `tmb doctor` say so. A workspace's default, read for no repo in a folder with no remote, is no one list: each repo follows its own, which `settings_get` and the dashboard's Labels page say.
- **Written.** A list written in `config.toml` wins and is never changed. A name that a read brings, that the read before did not hold and the written list lacks, is named once, one line per repo, at the planner's session start.

- **Edge case.** A server or a repo refuses issue types or issue fields. The labels are still read, and what was not read is null, never an empty list. A null with no error says the repo has no issue types or fields, and reads as none; beside an error that names no path, it is not read. A part not read keeps what was last read. A read that gets no labels fails with its reason, and the kept lists stay.

### What the record takes from a GitHub issue

| On GitHub | In the record | Why |
|---|---|---|
| The issue field `Priority` | `issues.priority`, tmb's four values matched by name in any letter case, any other kept as GitHub gives it | The planner orders work by it. It comes in [under either direction](#the-priority-follows-githubs-field), and the user's change goes out only [where `push` allows it](#the-priority-is-a-write-of-its-own) |
| Type | `issues.type` | One fact per issue, so a column. On the remote it is GitHub's issue type, not a `type/` label |
| Labels | `issues.labels` | Free words a project chooses. The project's list of them is a setting, not in the record ([ISSUES.md](ISSUES.md#the-list-is-a-setting)) |
| Milestone | A `milestones` row, named by `issues.milestone_id` | The syncer mirrors its state and its due date, and a misspelt name cannot make a second one |
| Relationships: parent, blocked by, duplicate | `issue_links` | The order of work depends on them |
| Assignees | `issues.assignees` | On a shared repo the planner does not take work assigned to someone else |
| Issue fields | `issues.fields` | A repo may require one, so tmb names the ones an issue lacks. A GitHub Enterprise Server too old to answer them leaves the column NULL. `Priority` stays in it too, beside `issues.priority` |
| Projects | `issues.fields`, under `projects` | Each Project the issue is in, with its single-value fields ([GITHUB_FIELDS.md](GITHUB_FIELDS.md#github-projects)). The board and its views are left out: the dashboard is tmb's |
| Status and its category | `issues.status`, `issues.status_category` | GitHub's words for where the issue stands, and the group it puts them in ([ISSUES.md](ISSUES.md#an-issues-status)) |
| Effort, start and target dates as tmb's own | Left out | Effort belongs to a run, and the record schedules no issue: the one date it holds is a [milestone's due date](#milestones). As issue fields they are kept in `issues.fields` like any other |
| "Relates to" | Left out | It changes no order of work |

#### The priority follows GitHub's field

**Each time an issue's answer gives its issue fields, `issues.priority` takes the value of the one named `Priority`, whatever `sync.issues.direction` says.** Only the name counts: another field, or a Project's own `Priority`, sets nothing.

- **Example.** `ann` sets `Priority` to High on GitHub. The next sync writes `high`, in an event that names `ann` where the issue's timeline does.
- **Taken off on GitHub.** The priority is cleared, but only where the record held one of GitHub's. One set in tmb before the issue was mirrored stays on an issue that never had the field.
- **Issues already held.** The first whole sync after the upgrade takes the priority from the `fields` the record keeps, with no request and under no account's name, and only where the two differ. It is an old value, so the planner is not told of it.
- **Edge case.** An answer gives no issue fields, as an older GitHub Enterprise Server's does. The priority stays as it is.

### Proposed and left out

Each is a table the plugin had or a split that was weighed.

| Not added | Why |
|---|---|
| A table per review finding | A finding has no state of its own; the next review judges the next commit |
| A table for handoffs between sessions | The record is the handoff |
| A table of people | An account on the remote stays text on the row it acts on. Which account is the user's is a setting ([CONFIG.md](CONFIG.md)) |
| A parallel sessions table | A parallel session is a session |

### Search

One FTS5 virtual table, which keeps the words and where they stand but no copy of a text.

| Index | Indexed columns | Unindexed columns | Tokenizer |
|---|---|---|---|
| `search` | `title`, `body` | `record_kind`, `record_id`, `issue_id` | `porter unicode61 remove_diacritics 2` |

**Where the texts are.** `search` is an [external content table](https://www.sqlite.org/fts5.html#external_content_tables): FTS5 reads an entry's columns from the view `search_texts`, by its `entry`. The view takes what an entry names from [`search_entries`](#search_entries), and its `title` and `body` from the row of its issue, comment, task, doc or pull request review. So each text stands in its own table alone, and a snippet is cut from there.

**How it stays in step.** FTS5 is given an entry's old words to take them out, and the view gives those only until the row changes. So the fold takes an entry out before its row changes and puts it back after, in the transaction of the event; an event that changes none of the texts leaves the index alone. A rebuild empties the index and the entries and makes them again from the events. Nothing outside the fold changes an indexed column. [store-search-index.test.ts](../../tests/unit/engine/record/store-search-index.test.ts) compares the index with one built fresh from the rows after each kind of change.

**A write outside the fold would put the index out of step.** It never stops a change of the record.

- **FTS5 notices**, as when a text grew past the count of words the index holds. The next change of that text makes the whole index again from the rows, in its own transaction, and goes on. Any other error fails the change.
- **FTS5 does not notice**, which is the usual case. The change goes on, and a search still finds the entry by its old words until the index is made again, as a rebuild does.
- **Neither is damage to the record.** `tmb doctor` finds the record sound, as SQLite's own check does not compare the index with the texts.

**A schema step that drops or renames a table or a column the view reads** drops the view first and makes it again. Else SQLite refuses the change or leaves the view broken, by how it was built.

It covers issues, comments, and a task's title and spec, with the task's issue in `issue_id`; the upgrade to version 24 indexed every task it found. A doc's title is its `title` and its purpose and body its `body`, with `issue_id` NULL (trustmybot/tmb#302). A comment on a pull request has `issue_id` NULL, and its hit names its pull request (trustmybot/tmb#411). A mirrored comment is searched like any comment. A pull request review is searched by its body, with an empty `title` and `issue_id` NULL: the search finds its issue when it reads, the oldest of the issues whose `pullRequests` in issue_get hold its pull request, since a pull request can be linked after its review is written. Its hit names its pull request, its writer and that account's role, and leaves the text out when the writer is on [row 4](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it). A review marked gone from the remote has no entry, and gets one again if it returns. The upgrade to version 62 indexed every review it found, and asked the remote for nothing. The upgrade to version 84 took the texts out of the index, and each entry kept its place. There are no embedding tables: search is ranked word search plus the code graph.

A search takes one or more phrasings of a question, and its words, each repeat counted once, make one query: an entry matches when it holds any of them. Each word is quoted, so no text is read as FTS5 query syntax, and a query with no word finds nothing. FTS5's `bm25` ranks the matches, so an entry holding more of the words, or rarer ones, comes first, with a match in `title` weighted 10 and one in `body` 1. The result is one list with at most one hit per issue: the best-ranked of its matching entries, the issue's own row, its comments, its tasks and the reviews of its pull requests, in the order of those best entries. Each hit's `more` counts the other entries of its issue that matched. An entry with no issue, a doc, or a comment or a review on a pull request that is on no issue, is a hit of its own with `more` 0. The list is cut at the limit after this grouping, so it counts issues: 10 by default, 50 at most. `issue_search` takes the phrasings as `query`, `queries` (1 to 8) or both.

### Indexes

| Index | Table | Columns | Unique |
|---|---|---|---|
| `idx_events_record` | `events` | `record_id, id` | no |
| `idx_events_actor_session` | `events` | `actor_session, at` | no |
| `idx_issues_state` | `issues` | `state, id` | no |
| `idx_issues_repo` | `issues` | `repo_id, id` | no |
| `idx_issue_links_target` | `issue_links` | `target_id, id` | no |
| `idx_decision_links_target` | `decision_links` | `target_id, id` | no |
| `idx_pending_changes_live` | `pending_changes` | `issue_id, field` | no |
| `idx_pending_changes_issue` | `pending_changes` | `issue_id, id` | no |
| `idx_conversations_name` | `conversations` | `name` | yes |
| `idx_conversations_host` | `conversations` | `host, host_conversation_id` | yes |
| `idx_sessions_conversation` | `sessions` | `conversation_id` | no |
| `idx_messages_about_event` | `messages` | `about_event` | yes |
| `idx_messages_thread` | `messages` | `thread_id, id` | no |
| `idx_deliveries_untold` | `deliveries` | `session_id` | no |
| `idx_deliveries_event` | `deliveries` | `event_id, told_at` | no |
| `idx_deliveries_message` | `deliveries` | `message_id` | no |
| `idx_botob_wake_routes_session` | `botob_wake_routes` | `session_id, message_id` | no |
| `idx_botob_wake_routes_claimed` | `botob_wake_routes` | `claimed_at` | no |
| `idx_botob_comment_routes_session` | `botob_comment_routes` | `session_id, event_id` | no |
| `idx_botob_comment_routes_claimed` | `botob_comment_routes` | `claimed_at` | no |
| `idx_pending_posts_issue` | `pending_posts` | `issue_id` | yes |
| `idx_pending_posts_comment` | `pending_posts` | `comment_id` | yes |
| `idx_remote_edits_issue` | `remote_edits` | `issue_id, field` | yes |
| `idx_remote_edits_comment` | `remote_edits` | `comment_id, field` | yes |
| `idx_comments_issue` | `comments` | `issue_id, kind, id` | no |
| `idx_comments_pull_request` | `comments` | `pull_request_id, kind, id` | no |
| `idx_features_state` | `features` | `state, id` | no |
| `idx_tasks_feature` | `tasks` | `feature_id, id` | no |
| `idx_tasks_state` | `tasks` | `state, id` | no |
| `idx_tasks_issue` | `tasks` | `issue_id, id` | no |
| `idx_runs_feature` | `runs` | `feature_id, id` | no |
| `idx_runs_open` | `runs` | `role, ended_at, id` | no |
| `idx_runs_task` | `runs` | `task_id, id` | no |
| `idx_tasks_session`, `idx_runs_session` | `tasks`, `runs` | `session_id, id` | no |
| `idx_tasks_doc` | `tasks` | `doc_id, id` | no |
| `idx_questions_run` | `questions` | `run_id, id` | no |
| `idx_questions_open` | `questions` | `run_id` | yes |
| `idx_extensions_identity` | `extensions` | `kind`, `name` and `COALESCE(source, '')`, so a NULL source is one value | yes |
| `idx_check_runs_task` | `check_runs` | `task_id, id` | no |
| `idx_reviews_feature`, `idx_reviews_task` | `reviews` | the column, then `id` | no |
| `idx_gate_decisions_session`, `idx_gate_decisions_run` | `gate_decisions` | the column, then `id` | no |
| `idx_allowed_gate_calls_kind` | `allowed_gate_calls` | `type`, then every other column but `last_at`, each that may be NULL read as an empty text | yes |
| `idx_allowed_gate_calls_session` | `allowed_gate_calls` | `session_id, type` | no |
| `idx_allowed_gate_calls_run` | `allowed_gate_calls` | `run_id` | no |
| `idx_role_changes_role` | `role_changes` | `role, id` | no |
| `idx_roles_name` | `roles` | `name, id` | no |
| `idx_issues_milestone` | `issues` | `milestone_id, id` | no |
| `idx_issues_remote_url` | `issues` | `remote_url` | yes |
| `idx_milestones_title` | `milestones` | `repo_id, title` | yes |
| `idx_labels_name` | `labels` | `repo_id, name` | yes |
| `idx_remotes_repo` | `remotes` | `repo_id, id` | no |
| `idx_pull_requests_repo`, `idx_pull_requests_feature`, `idx_pull_requests_task` | `pull_requests` | the column, then `id` | no |
| `idx_failed_checks_pull_request` | `failed_checks` | `pull_request_id, id` | no |
| `idx_failed_check_pull_requests_pull_request` | `failed_check_pull_requests` | `pull_request_id, failed_check_id` | no |
| `idx_passed_checks_commit` | `passed_checks` | `head_commit, name` | no |
| `idx_accounts_login` | `accounts` | `repo_id, login_key` | yes |
| `idx_pull_request_reviews_pull_request` | `pull_request_reviews` | `pull_request_id, id` | no |
| `idx_pull_request_commits_commit` | `pull_request_commits` | `commit_sha, pull_request_id` | no |
| `idx_pull_request_tasks_task` | `pull_request_tasks` | `task_id, pull_request_id` | no |
| `idx_releases_remote` | `releases` | `remote, remote_id` | yes |
| `idx_releases_tag` | `releases` | `remote, tag_name, id` | no |
| `idx_releases_commit` | `releases` | `commit_sha, remote` | no |
| `idx_waivers_task`, `idx_waivers_feature`, `idx_waivers_commit` | `waivers` | `task_id`, `feature_id` or `commit_sha`, then `id` | no |
| `idx_review_marks_commit` | `review_marks` | `commit_sha, id` | no |
| `idx_model_builds_model` | `model_builds` | `model_id, id` | no |
| `idx_local_runs_build` | `local_runs` | `build_id, run_id` | no |
| `idx_prices_model` | `prices` | `model, id` | no |
| `idx_model_requests_group` | `model_requests` | `group_id` | no |
| `idx_request_reports_run` | `request_reports` | `run_id` | no |
| `idx_usage_groups_run`, `idx_usage_groups_session` | `usage_groups` | `run_id` or `session_id`, then every other column but `id`, each that may be NULL read as an empty text or -1 | yes |
| `idx_request_sources_host` | `request_sources` | `host` and `coalesce(transcript, '')`, so a NULL transcript is one value | yes |
| `idx_setting_changes_key` | `setting_changes` | `key, repo_id, id` | no |
| `idx_issues_remote`, `idx_comments_remote`, `idx_milestones_remote`, `idx_pull_requests_remote` | each mirrored table | `remote, remote_id` | yes |

### Triggers

| Trigger | Table | Does |
|---|---|---|
| `events_no_update` | `events` | Refuses every UPDATE: events are append-only |
| `events_no_delete` | `events` | Refuses every DELETE: events are append-only |
| `prices_no_update`, `prices_no_delete` | `prices` | Refuse every UPDATE and DELETE: a price is only added |
| `exchange_rates_no_update`, `exchange_rates_no_delete` | `exchange_rates` | Refuse every UPDATE and DELETE: a day is only added |

### How the groups connect

- Every task belongs to one issue. A task may also belong to a feature branch, and may name the abandoned task it replaces.
- A comment belongs to one issue or to one pull request, exactly one (trustmybot/tmb#411).
- A run links to what it worked on: a task, or a feature branch for a branch review. A review names the commit it judged, the run that wrote it, and its feature branch or its task.
- A feature branch and a task name the `repos` row of the repo they were cut in. Every record that belongs to a repo names its `repos` row (trustmybot/tmb#466), so an issue, a milestone, a pull request, a task and a document of one repo join on it.
- Settings are not in the record. The values are in the config file ([`CONFIG.md`](CONFIG.md#project-settings-live-in-a-config-file)), and a `setting_changes` row is only the history of who changed one. The dashboard's pins are the one exception: they are no setting in the config file, and their newest setting change holds them in force (edge case 7 of the setting changes above).
- A few references are soft: `tasks.branch`, every commit column and every remote account hold a name or a SHA with no declared foreign key.

### Rules the data keeps

- **Events are append-only.** Two triggers refuse any UPDATE or DELETE on `events`. One upgrade lifted them, to [pack the older entries](#how-an-entry-is-stored) with every value kept.
- **Current state is a fold.** The live write path and the rebuild apply the same function to each event, so a rebuilt projection matches the live one.
- **Three event types.** An event is `created` or `updated`, or `accounts_named`, which changes no row and names the remote accounts of earlier events. Each record kind lists the columns a created event fills and the columns an updated event may change, and a `feature` one key that only its events hold, [`suite_run`](#2-a-start-and-an-end-are-two-events); `comments`, `reviews`, `waivers`, `setting_changes`, `feedback_reports`, `imports` and `role_changes` rows never change, except a mirrored comment, the one comment that may, and a note or a decision posted on the remote, which changed once, by the event that filled its remote columns. A `gate_decisions` row never changes, but one from before version 82, which changed once, from `pending` to its answer. A `reviews` row changed once, by the upgrade to version 24's event that linked it to its task and its commit. A `runs` row's `requested_model` changes only by the upgrade to version 48's event.
- **Every write has an actor.** The user, or an agent named by its role and host. A human actor carries no role or host; an agent actor carries both. Or tmb, named by its source.
- **The remote is the truth for what it holds.** A mirrored row changes only by an event the syncer wrote, or by a change tmb first wrote to the remote for the user or for its own status moves and closes ([A change to a mirrored issue goes to the remote first](#a-change-to-a-mirrored-issue-goes-to-the-remote-first)).
- **Verdicts are append-only.** A new review adds a row. A review names the exact commit it judged, so a later commit is never taken as reviewed.
- **Checks are recorded, not re-run.** Each run of a task's checks is a `check_runs` row with each command it ran and the commit it ran at.
- **Cost is metered, not stored as totals.** The record holds [each request](#model_requests) with its tokens. A run's cost, [what it comes to at list prices](#an-amount-is-at-list-prices-not-the-bill) and every total are sums made when they are read.
- **Nothing is dropped silently.** An abandoned task or feature branch keeps its row and its `abandon_reason`.
- **Roles are enforced by the engine, not the schema.** Each operation checks that the caller's role holds its permission: tmb's defaults with the project's `role_changes` on top ([`PERMISSIONS.md`](PERMISSIONS.md)).

### Schema migration policy

The record's schema is a list of steps, one per version; step *i* takes a database from version *i* to *i + 1*, so a new database and an upgraded one end with the same tables. On open, every missing step runs in one transaction, so the file is never left between versions, and the shape is signed in `meta` with the version and program that wrote it. A record a newer tmb reshaped is refused, never downgraded, and the refusal names the program that wrote it.

- **Example.** A step removes a column. It moves the column's values to their new place in the same step, so no fact is lost.
- **Edge case.** A step changes a projection only. The projection is rebuilt from `events`, which the step never rewrites. Only the step to version 83 rewrote events, and no value of any ([how an entry is stored](#how-an-entry-is-stored)).
- **The space an upgrade frees goes back to the disk.** After the upgrade, the next open that may compact the file does so (SQLite's `VACUUM`), once at least 8 MB and a tenth of the file are free. With less to give, such an open only reads the sizes and goes on.
  - **Which opens.** The tool server's first, the dashboard's start and a sync, which the syncer's poll and `tmb sync` both run. A hook's never does, as its host waits for it with a time limit. A hook that writes while another process compacts waits for that write, as for any other: half a second for a record of 155 MB.
  - **Edge case 1.** Another process writes to the record. The open goes on with the record as it is, and a later one tries again.
  - **Edge case 2.** The disk has less free room than twice the record's size, which SQLite's second copy and the `-wal` file can take. The open does not try, and a later one with room does. Where the free room cannot be read, it tries.

```mermaid
flowchart TD
    O["Open the record"] --> V{"Stored version?"}
    V -->|"older"| U["Run the missing steps in one transaction"]
    U --> S["Sign the shape in meta"]
    V -->|"same"| R["Ready"]
    S --> R
    V -->|"newer"| X["Refuse, name the tmb that wrote it"]
```

A late subagent stop can fill a missing run cost using its host binding and a session of the same [conversation](COMMUNICATION.md#a-run-belongs-to-the-conversation), or an unambiguous target when no binding exists. The run keeps its end time and outcome. Repeated stops do not add cumulative totals; a resumed run records the later cumulative reading when it stops again, [also after its close ended it](#a-stop-after-the-runs-end).
