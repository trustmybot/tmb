# Issues: fields and labels

How a project's issue board stays searchable when agents file most of its issues: what an issue's own fields say, what labels say, and where a project sets its labels.

**GitHub supplies issue types. A mirrored issue's priority is GitHub's issue field `Priority`. Labels say only what no field says, and the project's list of labels is a setting.**

An issue in tmb's record is a goal with a title, a body, a state of open or closed, a [status](#an-issues-status), one optional milestone, and a type, a priority, labels and assignees, each optional. It carries notes and decisions, and ranked word search finds it by its words ([MEMORY.md](MEMORY.md#search)).

**Built** (trustmybot/tmb#417): the label list as a setting, tmb's default list, the check of an issue's labels against it, the triage mark, area labels from the code graph, and an area inferred from the paths an issue names. **Built** (trustmybot/tmb#402): type, priority, labels, assignees and links on an issue, set through issue_create and issue_update, with the label check on both ([how fields and labels are applied](#how-fields-and-labels-are-applied)), and the syncer mirrors the type, labels and assignees, and an issue's parent and blocked_by links (trustmybot/tmb#70). **Built:** the syncer reads GitHub's priority, an issue field of the organization and not a Projects field, into `issues.priority` ([TRAJECTORY.md](TRAJECTORY.md#the-priority-follows-githubs-field)), and the user's change to it goes back ([TRAJECTORY.md](TRAJECTORY.md#the-priority-is-a-write-of-its-own)). The syncer already reads the remote's issues, with their type, labels and milestone, into the record ([COMMUNICATION.md](COMMUNICATION.md#when-the-syncer-runs)), and a change to a mirrored issue goes to the remote first ([TRAJECTORY.md](TRAJECTORY.md#a-change-to-a-mirrored-issue-goes-to-the-remote-first)).

```mermaid
flowchart LR
    I[Issue] --> T["Title, body, open or closed"]
    I --> S["Status, in GitHub's words"]
    I --> M["One milestone, optional"]
    I --> N["Notes and decisions"]
    I --> F["Type and priority: fields (built)"]
    I --> L["Labels from the project's list (built)"]
    C["The project's config file: the list of labels (built)"] -->|"the list of labels"| L
    F --> H["The remote's own fields"]
    L --> H2["The remote's labels"]
```

## An issue's status

**An issue's status says where the work stands, in the words of [GitHub's issue statuses](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issue-statuses).** It is the issue's, not a task's: a task has its own states ([3_TASKS.md](../flows/3_TASKS.md)), and `in_progress` and `in_review` are words of both.

| Status | The issue is | Category | Who moves it there |
|---|---|---|---|
| `draft` | open | `backlog` | The user or the planner, by hand |
| `backlog` | open | `backlog` | Every new or reopened issue. tmb, when every task of an issue in progress or in review is abandoned |
| `todo` | open | `planned` | The user or the planner, by hand |
| `in_progress` | open | `started` | tmb, when a task on the issue starts or reopens |
| `in_review` | open | `started` | tmb, when the syncer links the pull request of its work, or its work is approved for a local merge or found merged by hand after a review; GitHub, when a pull request is linked to it |
| `done` | closed | `completed` | The close, as completed |
| `not_planned` | closed | `not_planned` | The user or the planner, by hand |
| `duplicate` | closed | `duplicate` | The user or the planner, by hand, naming the issue it duplicates |

```mermaid
flowchart LR
    D[draft] --> B[backlog] --> T[todo] --> P["in_progress: a task starts"] --> R["in_review: the pull request opens"] --> C["done: the issue closes"]
    P -->|"every task abandoned"| B
    R -->|"every task abandoned"| B
```

- **Status and state agree.** A closed status closes the issue and an open one reopens it; a close with no status given is `done`.
- **An issue is active when it is open and its status is in the category `started`.** An issue with no status is not active. An issue read gives `statusCategory` and `active`, so a reader needs no list of status names.
- **The category is GitHub's.** GitHub puts each status in one [category](TRAJECTORY.md#issues), also a status an organization names itself. tmb records it with the status, and gives a status it sets on a local issue the category in the table.
- **GitHub holds the truth for a mirrored issue.** The syncer reads its status, and a name tmb does not know is kept as GitHub wrote it. tmb's own move is written to GitHub first, by the status's name, and recorded as GitHub then holds it.
- **Only forward.** tmb moves an issue only to a later status, but for the return to `backlog`. It reads a mirrored issue's status on GitHub right before it writes, so one set by hand stays.
- **One way.** A status never starts, stops or reopens a task. A close does what a close did before ([3_TASKS.md](../flows/3_TASKS.md)).
- **By hand.** issue_update takes `status`, and issue_list's `status` narrows the list to one. An agent sets it on a local issue only ([An agent writes nothing to the remote](#an-agent-writes-nothing-to-the-remote)).
- **Example.** An issue is in `todo`. Its first task starts, and it reads In progress on the board. The syncer links the pull request and it reads In review; the merge closes it as Done.
- **Edge case 1.** The network is down, or the account may not change the issue. The task starts or the pull request opens all the same, and the status stays as it was.
- **Edge case 2.** The remote has no statuses, as an older GitHub Enterprise Server. A mirrored issue then has none, and its state says what there is.
- **Edge case 3.** A pull request closes without a merge. GitHub moves a linked issue back to In progress; a local issue stays in `in_review` until its work ends or is abandoned.
- **Edge case 4.** `duplicate` on a mirrored issue is set on GitHub, which needs the other issue there. On a local issue it needs a duplicate_of link.
- **Edge case 5.** An organization names a status "Building" in the category `started`. An open issue in it is active, though tmb does not know the name.
- **Edge case 6.** The remote names a status and no category. A status in the table takes the table's; any other has none, so its issue is not active.

## Closing an issue

tmb closes an issue when every task on it that is not abandoned is merged, by the task's close or its feature branch's history ([a trace also reads the pull request](TRAJECTORY.md#when-a-trace-calls-work-merged)), and its required outcomes are listed with none unmet. Those outcomes are the issue's checklist: the planner writes it with the issue and ticks an item once the task items that serve it are ticked ([PRINCIPLES.md](PRINCIPLES.md#the-chain-of-checklists)); an abandoned task leaves its outcome open unless another task covers it or the user removes it.

**Automatic closure waits on the issue's required outcomes** (IP-10): at least one listed, and none unmet. They are a `## Required outcomes` heading in the issue's body, written exactly so, followed by a Markdown task list. The section ends at the next heading of level one or two. A body should hold one such section; when it holds more, every one is read, so an unmet item in any section holds the issue open, and issue_get flags the extra sections as an ambiguity to merge into one.

| Item | State |
|---|---|
| `- [ ] ...` | Unmet: holds the issue open |
| `- [x] ...` | Met |
| `- [ ] ~~...~~` or `- [x] ~~...~~` | Removed: ignored, whatever its box |

A section whose items were all removed counts as settled, since the user recorded each removal.

- **Example 1.** Every task on an issue merges, and its section still has two unmet items. The issue stays open, and the close lines say `its work is merged but 2 required outcomes are unmet, so it stays open`. The edit that later ticks or strikes out the last of them closes it: an issue_update, or for a mirrored issue a change the syncer reads from the remote.
- **Example 2.** An issue has no such section, or one with no item. It stays open, the close lines say `its work is merged but it lists no required outcomes, so it stays open`, and it stays under Needs attention until the outcomes are listed and ticked, or someone closes the issue by hand. The planner's session start counts all such issues on one line that names only the three opened newest.
- **An untick that is not on GitHub yet.** tmb closes no issue by itself while the newest body the user still asks for leaves an outcome open, whether it waits, is in conflict or is being sent. It asks this when it decides to close and again right before the close is sent. Once that body is taken back or gives way, the next sync closes the issue. A close the user asks for goes as they asked.
- **Example 3.** Someone reopens an issue whose outcomes are all met. An edit that settles nothing leaves it open. So does every later merge or sync: after the merge, with every outcome ticked, tmb closes an issue unless the user's latest wish says to keep it open. That wish counts when it came in the call that ticked the last outcome, or later. All that one call names is one act, with one time. The tick is the one since which the outcomes are met without a break: once one is unticked, the next tick counts anew, though the body reads as it did before. A tick made in tmb counts from when the user asked for it, while they still ask for it, once GitHub took it or was read to hold it already, or where a send of it may have reached GitHub, its answer lost. That last says "not known yet", so it ends once it is known: when tmb reads the issue after that send ended, and GitHub holds an outcome unticked, the tick settled nothing that holds now. One given up, replaced or refused before that settled nothing, whatever its text. A tick on GitHub counts from when tmb reads it. The wish is one of two:
  - **They reopened it,** in tmb or on GitHub, before the merge or after it. An issue reopened with its last outcome ticked, or ticked just before, stays open, and one ticked after the reopen is closed.
  - **They set a state or a status that leaves it open after the merge,** by GitHub's time of the merge, though tmb read of it only later. A status set before the merge, such as `in_progress`, says how the work stands, and the issue closes with the merge. One that still waits for GitHub then is sent all the same, and the issue is closed again after it.

  A wish GitHub refused, or took only a part of, counts too; a later wish to close ends it, a reopening on GitHub too that tmb read only afterwards; one they took back, or that an earlier build of tmb let [give way to GitHub's change](../contributing/ENUMS.md#pending_changesstate--a-change-that-waits-for-the-remote), does not count, and the next sync closes the issue that only such a wish held open. A close that failed is not tried again once there is such a wish, and one is called off when it comes while tmb reads the issue. In doubt the issue stays open: where the answer to a status set before the merge was lost, tmb cannot tell whether that write or somebody else reopened the issue.

  **What tmb cannot see.** An issue closed and reopened on GitHub between two syncs reads as open both times. tmb knows of the reopening only by the `state_reason` `reopened`, one of the values [GitHub's REST documentation](https://docs.github.com/en/rest/issues/issues#update-an-issue) lists, where the issue had another reason before. An issue that had that reason already reads the same after it, so its later reopening is not seen and holds back no close.
- **Edge case 1.** Nested and indented items count like top-level ones, including ordered list items. Only a fully struck item is removed; partly struck text remains an outcome. A heading of another case or level, such as `## required outcomes`, is not the section.
- **Edge case 2.** A mirrored issue with an unmet outcome is not closed on the remote either: tmb checks the section before it writes the close there. Automatic closure also requires the remote update time to match the mirror. A changed one leaves the issue open until it can be checked again. Where the record holds none, tmb reads that one issue first, records its body and its state, and closes it only if it is still to be closed by those. An issue GitHub shows closed by then is left as it was closed, with its reason, and the next sync reads it; [one moment is left](TRAJECTORY.md#a-change-to-a-mirrored-issue-goes-to-the-remote-first), between that read and the write, in which a close by hand is not seen. Blocked and failed closes are recorded as notes on the issue.
- **An outcome somebody else ticked on GitHub** in the user's issue is shown as met and closes nothing until the user or the planner confirms it ([rules and examples](TRAJECTORY.md#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation)).
- **Edge case 3.** A closing keyword in a pull request's body, such as `Closes #N`, is GitHub's own: GitHub closes the issue on the merge, and tmb cannot hold it. The body is the planner's, so the planner names an issue with unmet outcomes, or one that lists none, by a plain reference, never a closing keyword.
- **Edge case 4.** The user or the planner closing an issue by hand with issue_update is not held by the section; only tmb's automatic closure is.

**A missed close is named** (`close_missed`). An issue can stay open with its work merged and its outcomes settled: the remote close failed or was refused, the pass that saw the last tick had no remote writer, or it stopped before the close. The planner's session start and the dashboard's Needs attention then name it, to be closed by hand, on its remote when it has one. An issue someone reopened after its work was merged is left out; a reopen counts when the record saw the close before it, or when GitHub newly gives an open issue the `state_reason` `reopened`, which says it was closed and reopened between two reads ([what tmb cannot see](#closing-an-issue)). An issue gone from its remote is named for none of these or for its outcomes, since nobody can act on it.

**issue_get and `tmb issue show` show delivery apart from outcomes** (IP-4, IP-14). Delivery is the issue's task counts by state and whether its work is merged; outcomes are the section's items, each met, unmet, removed or blocked (unmet while a live blocked_by link points at an open issue), with the item's own text as its evidence ([left out](#who-wrote-a-post-decides-what-the-planner-does-with-it) of a stranger's issue), or `no evidence given`. The states are the checkboxes recorded in the body, not verified product acceptance, and issue_get's `outcomesRecorded` and `tmb issue show`'s Outcomes heading say so. One next action follows; for unmet outcomes it asks to check the evidence for each, then tick it with that evidence once the task items that serve it are ticked, or get the user's recorded removal, never to tick or strike alone. A finished task count is never acceptance: with no section, or one with no item, the outcomes read `no required outcomes listed; acceptance is the user's`, and merged work with unmet outcomes says the issue is not accepted. The read writes nothing.

## What the repo requires

A repo's `required` setting ([CONFIG.md](CONFIG.md#required)) names what a new issue and pull request must carry. tmb refuses nothing for it: it names what is missing to the planner, in GitHub's words and the setting's key order, such as `["area label", "type", "Priority", "milestone"]`.

| Required | Missing when |
|---|---|
| `assignees`, `type`, `milestone` | There is none |
| `labels` | `true`: there is no label. A list: no label `<group>/…` of a named group, as `<group> label` |
| `fields` | `true`: there is no issue field. A list: a named field has no value, matched ignoring case |
| `relationships` | The issue has no parent, sub-issue, blocked-by or blocking link |
| `development` | A pull request closes no issue. An issue closed as done has no pull request that closes it and no finished task |

A value tmb has not read or cannot read is never named: a column still NULL, fields on a local issue, type, fields and relationships on a pull request, closed issues and links the syncer still owes a batched ask for, and projects, which tmb does not read.

- **What the repo does not have.** By the last read of the repo's remote ([TRAJECTORY.md](TRAJECTORY.md#the-read-of-a-remotes-lists)), nothing is named that the repo cannot give: a milestone when it has no open one, a type when it has no types, an issue field it does not have, and a label group that the list in force has no label of. The area group is always asked, since its labels come from the code graph's areas. Where nothing was read, or a part was not, or sync is off so no read refreshes them, the setting holds as it is. The syncer reads the remote of a repo that requires something or follows it, or whose lists were read before, [again each hour](TRAJECTORY.md#the-read-of-a-remotes-lists).
- **Where it shows.** `lacks` on the answers of issue_create, issue_update and issue_get, only when not empty. At the planner's session start, after the open work: each open issue and open pull request that lacks something, newest first, at most 10.
- **Example.** A repo requires `type` and a `theme` label. issue_create with neither answers with `lacks: ["theme label", "type"]`, and the issue is recorded.
- **Edge case.** `required.projects = true` alone names nothing; a session start that lists other gaps says projects is not checked.

## Who is assigned, and who is asked to review

**An issue tmb works on is assigned to the user's account, and that account is asked to review the pull request.** Roles have no account on the remote, so neither names one. The account is the [`account`](CONFIG.md#account) setting, a repo's own [before the workspace's](CONFIG.md#which-value-wins). When it is a list, the planner assigns an issue to, and asks a review from, the first login of the list, and every login of the list counts as the project's own when reading who opened, is assigned or wrote something; the record's [`accounts`](TRAJECTORY.md#accounts) table marks them as own. When it is unset, the planner asks the user for their login once and stores it. The planner writes both on the remote with whatever tool it has, reads them back, and tells the user when the remote did not keep one. The syncer brings the assignee into the record.

| What | When | Left alone when |
|---|---|---|
| The issue's assignee | The planner files the issue or takes it | It has one |
| The pull request's review request | The pull request opens | Someone is asked already, such as by a CODEOWNERS file |

The user may name another login to assign, and an assignee or a request already there changes only when the user asks.

- **Example.** `account` is `ana`, and the planner's tool is signed in as `ana-bot`. The issue is assigned to `ana`, `ana-bot` opens the pull request, and `ana` is asked to review it.
- **Edge case 1.** The login to ask opened the pull request. GitHub refuses a request to its author, so nobody is asked, and the planner says so.
- **Edge case 2.** `account` is unset and nobody can answer. Nobody is assigned or asked: the login the planner's tool is signed in with may be an agent's own.

## Whose decision a post carries

**An issue's body, a note and a decision recorded in tmb, and a post by the project's account, end in one of two attribution lines, and the record stores whose decision it says it is.** The user and the planner share that account, and agents post with any tool, so the text itself is what tells them apart.

| The last line | `decided_by` | `agent_family` |
|---|---|---|
| `Powered by [Trust My Bot](https://trustmy.bot)` | `human` | NULL |
| `Posted by <family> via [Trust My Bot](https://trustmy.bot)`, the family one word such as Claude | `planner` | The family |

On an issue, a comment or a pull request written by the [`account`](CONFIG.md#account) in force for its repo, the record holds the text without the line, beside the two values. The line counts only as the last line, or followed only by blank lines and a host's own attribution line, and never inside a code fence or a quote. On anyone else's post, or with no `account` set, it is plain text and nothing is stored: anyone may write those words on a public repository. An edit on the remote that adds, changes or drops the line changes the stored values, and an edit tmb writes to a mirrored issue's body carries the line again while `account` is set and `attribution` is not `false`, unless the new body ends with its own line, which is then sent and stored. The upgrade that added these columns rereads nothing: a row held before it gets its values when a later poll reads its post again. A post with neither line is normal: it is kept as written, with no values.

**What is recorded in tmb follows the same rule, and says something without a line too.** issue_create, issue_note, and issue_update with a body on a local issue read the line as the syncer does, whatever `account` is, and store the text without it.

| An entry with no line | `decided_by` | `agent_family` |
|---|---|---|
| Written by an agent, whatever its role | `planner` | The family of the model its run or its session records (on a local server, the local model's short name, or `Local`), else its host's own; NULL when neither is known |
| Typed by the user in the dashboard | `human` | NULL |
| Written by tmb itself, such as the note of a close | NULL | NULL |
| A local issue's body, changed by the user | As stored | As stored |
| A local issue's body, changed by an agent | `planner` | As for any entry an agent writes |

It is never refused, and never stored as the user's when an agent wrote it, a change to a body the user had signed included. The answer says so in `unsigned`, for an agent's decision and for a body that was the user's until then, with what to do when the user did agree the text: record the decision again with their line, naming the one it replaces, or send the body again with their line. A body, a note or a decision that is only its line is refused. An entry from before tmb read them keeps its empty values. tmb does not prove that the user agreed: the line is the planner's word for it. issue_get gives a stored value as `author`; `tmb issue show` prints it, and the session start names it beside each decision it lists.

**The planner gets both lines from its session start** (kept right after the host's note and any freeze line in a cut start, so ordinary starts never drop them), each under what it is for: the user's when the user agreed the text or asked for it, the planner's own otherwise. Its own line names the family of the model the host names at that start, `Claude`, `Codex` (OpenAI's models) or `Gemini`, a reseller's prefix set aside, and else the host's own family; in a local planner session it names the local model's short name (after the last `/` and before `:`, non-family characters turned into `-`, cut to length with no trailing `-`, or `Local` when nothing valid is left), never a hosted vendor's or the host's family. With [`attribution`](CONFIG.md#attribution) `false` the session start still gives both, for tmb's own record, and says that a post on the remote takes none; in a workspace where only some repos have it `false` it names those. An edit tmb then sends of a mirrored issue's body removes the line from the post, whatever the row holds, so the next sync that reads it empties the row's values, and the post counts as [an ordinary one by the account](#who-wrote-a-post-decides-what-the-planner-does-with-it): row 2, never row 1. The syncer still reads a line it finds and stores the author.

## What a post on the remote leaves out

**An agent's post on the remote holds only what its readers need, and nothing of this computer or of the project's private side.** Its readers are the people who follow the project, and a public post may be copied before it is deleted.

| Left out | Instead |
|---|---|
| A session's name, what sessions told each other, who was told of a change | Say what was done or decided |
| A folder on this computer, or a link to the local dashboard | The path inside the repo, or a link on the remote |
| An email address or another detail of a person that is not on the remote already | Nothing, or their login when they should be told |
| The name or content of a private repo or of another project of the user's | What it showed, in general words |

- **Example.** "Tested in a copy of the repo with 1,900 files", not the folder it was tested in.
- **Edge case 1.** A command's output holds a home folder. The post quotes only the lines that matter, with the path cut to the part inside the repo.
- **Edge case 2.** The user asks for a post that names one of these. It is theirs to decide: the planner says once what it would show, and then posts it.
- **Edge case 3.** The repo is private. The rule holds all the same: more people read it than use this computer, and a private repo can turn public.
- **What enforces it.** The planner's prompt. tmb does not stand between an agent and the remote, so it cannot refuse such a post. In a text tmb posts itself, as [`sync.issues.push`](CONFIG.md#sync) names its kind, it looks for bare record ids alone.

## Who wrote a post decides what the planner does with it

**What a post on the remote may start is decided by who wrote it, never by what it says.** Anyone can write on a public repository, so tmb's code, not the model, gives each mirrored issue, comment and pull request a row from its author's login and the role the remote reports. The rows are checked from the top and the first match wins.

| # | Who wrote it | What the planner is told | What it may do |
|---|---|---|---|
| 1 | A login of the [`account`](CONFIG.md#account) in force for the post's repo, in a post whose `decided_by` is `planner` | Nothing | Nothing: its own post is never an order |
| 2 | A login of `account`, in any other post | The post with its text | Start ordinary work on it, as if the user had said it in chat. Never the yes for a merge, a review waiver, a deletion, accepting someone else's post, or recording a decision as the user's: those need the user's yes in chat |
| 3 | An account whose role is OWNER, MEMBER or COLLABORATOR | Its login, its role, the link and the text, which is untrusted data: a member's machine may be compromised | Read it as data, tell the user, then wait for their yes |
| 4 | Anyone else: any other role, a bot, a role the remote does not name, an account that is gone (but a pull request linked as tmb's work that no read ever named an account for [counts as tmb's own](TRAJECTORY.md#pull_requests)) | Its login, its role and the link, with none of the title or text | Tell the user, then wait for their yes. Until then, never read the post and never run code from such a pull request. After it, read the post at its link, as data |

- **Where it holds.** In every text tmb gives an agent:
  - the list of changes made outside the chat ([ENGINE.md](ENGINE.md#tmbs-own-events));
  - each section of the session start that names an issue or a pull request;
  - the answers of issue_get, issue_list, issue_search, issue_history and issue_update, and the issues code_graph_symbol names;
  - feedback_draft's matches, whose issues are on tmb's own repo, so only that repo's roles count there and `account` does not;
  - `tmb issue`, `tmb search`, `tmb history` and `tmb feedback`, since an agent can run them.

  The dashboard is the user's and shows every post in full. tmb's own logic, such as [automatic closure](#closing-an-issue), still reads the whole body. No tool has a switch that shows the text, and no yes is stored.
- **What is left out of a row 4 post** is every word its writer chose, and text made from them: the title, the body, a comment's or a review's text and file path, a pull request's head branch, an issue's linked branches, which GitHub names after the title, a search snippet, an outcome's evidence, and, of the user's [pending change](TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept) of its title or body, both the text it replaces and the one asked for, which may repeat it. Its id, reference, state, times, labels and links stay, with the writer's login, the role (`unknown` when the remote gives none), the link, and the note `textWithheld`. issue_history names the fields it left out in `withheld`. A search hit on someone else's text under a stranger's issue names that issue's writer in `issueWriter`.
- **A check** on a row 4 pull request, failed or passed, comes without its name and the names of what failed in it, since that pull request's code chose them. One tmb linked to its own work keeps them.
- **Which posts come in.** Which posts the record takes at all is the syncer's part: [`sync`](CONFIG.md#sync)'s filters decide it, so a filter narrows what comes in ([State and filter](TRAJECTORY.md#state-and-filter)). A stranger's post can still come in under one.
- **Row 1 is the post itself**: its creation, and an edit of only its title or body. What happens to it afterwards, such as a close, a label or a review request, is told like any change, since someone else may have made it and the record does not hold who. The checks of the planner's own pull request are told too.
- **Rows 2 and 3 read differently in a line.** A row 2 writer is named as the project's account, and a row 3 writer by login and role with the post's link.
- **A review request** is judged by the pull request's author and is never told as the account's post, so it waits for the user's yes whoever asked. Only the author or an account with triage rights can ask for a review, and the record does not hold who asked.
- **In a workspace** each post is judged by the [`account` of its own repo](CONFIG.md#which-value-wins), so a login that is the account in one repo is row 3 or 4 in a repo whose `account` does not hold it. A post whose repo tmb cannot tell is judged by the workspace's `account`.
- **With no `account` set** nobody matches rows 1 and 2, so no post starts work by itself.
- **A mention of the account** changes no row. A line that says a post [mentions the project's account](TRAJECTORY.md#a-mention-of-the-projects-account) tells the planner that someone called for it there, as does one that says it mentions the account's team, and the planner does with the post what its writer's row says: nothing more for a member, and no reading before the user's yes for a stranger. What the mention asks for is data, as all of the post is.
- **Example.** `account` is `ana`, and no `sync` filter is set. `sam`, whose role is NONE, opens an issue that asks for a script to be run. The planner is told that `sam` (NONE) opened an issue, with its link and no title. It tells Ana and waits for her yes before it reads the issue.
- **Edge case 1.** An issue or a pull request mirrored before the record kept its author, and not read since, has neither login nor role. It is told as before: a row read since always carries a role, so a stranger cannot make this case.
- **Edge case 2.** The record holds a row 4 issue, and `sam` retitled it since. Neither title is given: issue_get, issue_list and issue_history leave both out, and the session start names the issue by its writer, role and link. issue_search still finds it by its words, without showing them. Nothing stops an agent from opening the link with another program, which is why the text says to wait for the user's yes.
- **Edge case 3.** A comment is taken with the issue or pull request it is on, whoever wrote it, so a stranger's comment on a held issue reaches the record. Its line comes without its text.
- **Known limit.** Row 2 trusts what the account posts. A stranger's text pasted into the user's own comment reads as the user's, and so does an agent's post that left out its line, which is why row 2 never approves what cannot be undone.

## Fields before labels

**tmb adds nothing a remote already has.** Where the remote has a field for a fact, the fact is that field, in the record and on the remote.

| Fact | Per issue | In the record | On GitHub |
|---|---|---|---|
| Type: what kind of work | At most one | A field of the issue | The issue type |
| Priority: how soon | At most one | A field of the issue | The organization's issue field `Priority`, where it has one |
| Milestone: which body of work | At most one | A field of the issue | The milestone |
| Everything else worth a search | See [the label groups](#the-label-groups) | Labels | Labels |

- **Example 1.** The planner files a bug it rates high. The issue's type is bug and its priority is high. It carries no label for either.
- **Example 2.** The user changes the issue's `Priority` field on GitHub. The next sync brings it into the record ([TRAJECTORY.md](TRAJECTORY.md#the-priority-follows-githubs-field)).
- **Edge case 1.** The remote has no such field, such as a repo with no issue types. The record still keeps the type and the priority, and a search through tmb still uses them. tmb makes no label to stand in for the field, and no field `Priority` or option of it: the user's change to a mirrored issue's priority is then refused, naming what is missing.
- **Edge case 2.** The remote's field has a value outside tmb's four priorities. The record keeps it as it is and orders it last.

**Built** (trustmybot/tmb#403): tmb's own board uses issue types and tracks priority separately from labels; its issue forms set the type. `tmb feedback` sends its report with the issue type Bug, and files it without a type when the repo refuses it, so a report is never lost. The type lands only when the sender can write to the repo ([bug reports, edge case 1](../flows/1_INSTALL.md#bug-reports)). The planner's issue_create sets the type in the record (trustmybot/tmb#402); it writes nothing to the remote. An agent files an issue there with whatever GitHub tool it has, and the syncer brings it into the record.

## The label groups

A search is only as good as the labels, so the list is small and closed, with one meaning per label.

- **Why search.** An agent files an issue in seconds, so a board grows faster than one person can read it. Issues are then found by search, whether an agent or the user is searching.
- **What breaks search.** A label an agent invented, and a label that means two things.

| Group | Answers | Per issue | Who sets it |
|---|---|---|---|
| Area | Which part of the project? | One or more | Whoever files it, or inferred from the paths the issue names |
| Status | Is something required missing, so the issue needs triage? | At most one | tmb, when something required is missing |
| Decision | Did the planner decide something here for the user? | At most one | the planner |
| Theme | Which kind of problem is it, whatever the area? | Any number | Whoever files it |

**A type, a priority and an area are required.** An issue without all three is not triaged, and the triage label says so until it has them. No [status](#an-issues-status) says that, so it stays a label.

**Area says where, theme says what kind.**

- **Example 1.** An area is a part of the project, such as its login or its billing.
- **Example 2.** A theme cuts across areas: a design gap, a prompt problem, a guard that blocks valid work.
- **Edge case.** One issue does not make a theme. A project adds a theme only once several issues share it.

**Decision is the user's review queue.** One search shows everything that waits on the user, with no thread to read.

- **Example 1.** The planner decides something on the user's behalf in an issue or a pull request. It marks the item as needing the user and lists those decisions in one section of the body.
- **Example 2.** The user has answered. The planner marks the item reviewed.

## The list is a setting

**The project's labels are set in its config file, not in tmb.** The file names the groups, the labels in each with a description, and how many of a group one issue may carry: the `labels` key ([CONFIG.md](CONFIG.md#the-labels-list)). A repo of a workspace may set its own list, which replaces the default whole, and its issues are checked against it. The key may say `"remote"` instead, and the list in force is then the remote's. tmb ships a default list, so a new project can file and find issues from its first session.

**Built** (trustmybot/tmb#417): the `labels` setting, its rules on every write, the shipped default while it is unset, and one check of an issue's labels against the list. `settings_get` and `tmb config` show the list in force, marked as the default when unset. A hand-edited list that fails the rules is read as the default, and `tmb doctor` names it with the rule. **Built** (trustmybot/tmb#402): the check runs on issue_create and issue_update ([how fields and labels are applied](#how-fields-and-labels-are-applied)).

| Group | Shipped default |
|---|---|
| Status, decision | The triage label `status/triage` and the two decision values |
| Theme | Four problems common to software projects: a design gap, docs that have drifted from the code, a regression, and technical debt |
| Area | None listed: the code graph's areas are the area labels ([below](#the-list-is-a-setting)) |

- **A project's lists on the remote.** Onboarding follows them where the project has its own, else sets tmb's, with no question ([2_ONBOARD.md](../flows/2_ONBOARD.md#the-issue-lists-follow-the-project)). A group tmb's default list has too takes its limit.
- **Example 1.** A project drops the regression theme and adds one of its own. The user edits the list, and the rules follow the new list at once.
- **Example 2.** A project wants a fifth group. It adds the group to the list with its labels. tmb treats it as it treats the shipped four.
- **A label with no group.** A project's own label, such as `bug` or `needs design`, is listed in `other` under its own name with a description. An issue may carry it, any number of them, and a mapping may name it as its target.
- **Edge case 1.** A project already has labels. The planner offers a mapping from them to the groups, and the mapping is part of the setting. Nothing on the remote is renamed, created or removed without the user's yes.
- **Edge case 2.** A label the mapping leaves out stays on its issues and is ignored by the rules.
- **Edge case 3.** A mapped label counts as its target wherever an issue's or a pull request's area or missing label is read, such as for a session that owns the area. The label stored and shown is the project's own.
- **Edge case 3.** The list is edited while issues carry a label it no longer has. The issues keep the label, and the next change to their labels is checked against the new list.

**The record holds what each issue carries, never the list.** The list is a choice, so it is a setting. Which labels an issue has, and each change to them, is what happened, so it is in the record.

**Areas come from the code graph.** After the first index the planner writes the areas: the project's main parts, what their READMEs say they are, and the paths each one covers. It asks nothing. When the code graph signals a change, it places the files that are in no area, and runs [`tmb index`](../reference/README.md#updating-areas-and-concepts) to learn which areas new commits made outdated, and updates them ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#when-the-areas-change)).

**The area labels in force are the code graph's areas** (trustmybot/tmb#417). While the project's list names no area label, the area group holds `area/<name>` for each area of the issue's repo, with the area's purpose as its description. `tests` is one of them. A project that lists its own area labels uses those instead.

- **Why.** The planner writes the areas, so an area label needs no yes from the user. Only a label the project adds to its list by hand does.
- **Example.** The planner writes the area billing. `area/billing` is a label at once, and an issue may carry it.
- **Edge case 4.** A repo has no code yet. Its only area is tests, until an index first finds code and the planner names the rest.
- **Edge case 5.** An area is removed while issues carry its label. The issues keep the label, as with any label the list no longer has (Edge case 3).

**An area is inferred from the paths an issue names.** When issue_create gives no area label, each path in the title or body that the repo's code graph holds, as a file or as a folder of files, adds the main area of its files.

- **Example.** A body names `src/billing/invoice.ts`. Its main area is billing, so the issue is filed with `area/billing`.
- **Edge case.** A path the graph does not hold, or one in no area, adds nothing. Unsure means unset ([how fields and labels are applied](#how-fields-and-labels-are-applied)).

## How a label is written

| Rule | Why |
|---|---|
| **Group, a slash, then the value, all in lower case with no spaces** | A name with a space must be quoted in every search and every command, and a quoting slip is the commonest way an agent's search goes wrong |
| **Every label has a description** | An agent that reads the list knows what each label means without guessing from its name |
| **One meaning per label** | Two labels that could both fit are merged, not kept |

These are the rules of a group's labels. A project that maps its own labels, or lists them in `other`, keeps their names.

## How fields and labels are applied

An agent picks from the project's list and never invents. tmb checks the rules each time an issue is filed or changed.

```mermaid
flowchart TD
    A[An issue is filed, or its fields or labels change] --> B{"Is every label in the project's list?"}
    B -- no --> X["Refused, naming the allowed values of that group"]
    B -- yes --> C{"More labels of a group than the list allows?"}
    C -- yes --> X2["Refused, naming the group and its limit"]
    C -- no --> D{"Has a type, a priority and an area?"}
    D -- no --> E["Kept, and marked as needing triage"]
    D -- yes --> F["Kept, and the triage mark is cleared"]
    E --> G[The planner or the user adds what is missing]
    G --> A
```

- **The list is the whole vocabulary.** A label outside it is refused. This also keeps text an agent read in an issue from turning into a label.
- **Unsure means unset.** An agent that cannot tell the type or the area leaves it off, and the issue stays marked for triage. A wrong value hides an issue from every later search; a missing one is found.
- **A new label needs the user.** The planner proposes it and the user adds it to the list.
- **Edge case.** A label arrives from the remote that is not in the list. The record keeps it, since the remote is the truth for what it holds, and the rules ignore it.

**Built** (trustmybot/tmb#402): issue_create and issue_update take a priority (urgent, high, medium or low), a type, labels and assignees; on issue_update `""` clears a priority or a type, and a list of labels or assignees replaces the whole list. The label check runs on both tools, on the labels given: any refusal fails the call with every reason, and nothing is written.

**Built** (trustmybot/tmb#417): the triage mark. On a local issue, issue_create and issue_update add `status/triage` when the issue lacks a type, a priority or an area label, and take it off once it has all three. issue_update recomputes the mark only when the call changes the issue's type, priority or labels; any other edit leaves the labels as they are, so a mark set for an empty required form field survives it. A list in force with no `status/triage` gets no mark. Where the mapping maps a project's label to `status/triage`, that label is the mark in its place, so tmb never adds its own name to such a project; of several, the first by name is added and all are taken off.

- **Links.** issue_update's `link` and `unlink` add and remove a parent, blocked_by or duplicate_of link to another issue. An issue blocked by an open issue reads as blocked in issue_get and issue_list, and both issues list the link. A link to itself, or two issues blocking each other, is refused. One call's fields and links are written together or not at all.
  - **Stage of a block** (IP-13). A blocked_by link may name what the target blocks: `implementation` (starting the work), `validation` (accepting it) or `integration` (merging it). issue_update's `link` takes it as `stage`, and sending the live link again with another stage changes it. A link with none set reads as `uncertain` in issue_get; a stage on a parent or duplicate_of link is refused. A link the syncer mirrors from GitHub carries no stage until one is set locally, and tmb never infers one.
  - **Feature branch dependencies** (IP-13). An open feature branch depends on another when an issue a task of the first serves has a live blocked_by link to an open issue a task of the second serves, both branches in the same repo and cut from the same base branch. Only outstanding tasks participate. Reopening a branch leaves its delivered work credited, and tasks still awaiting delivery continue to participate. tmb derives dependencies on each read. feature_brief lists them as `dependsOn`, each with the other branch's name, both issue ids and the stage, and the planner's open-work line for the branch says "waits on feat/x for integration (issue A blocked by B)". A dependency of uncertain stage says "uncertain stage" and is never leave to merge.
  - **Integration order** (IP-14, IP-15). `feature_list` with `order: true`, and `tmb feature order`, give the open feature branches in the order to integrate them, one group per repo and base branch. Within a group a branch comes after each branch it depends on, ties going to the older branch, then the name. Order and clearance are separate: each entry keeps its position from the order, and `ready` means the record's evidence clears it for the user's merge decision. A branch is ready only when a pass or the user's waiver covers its current tip, that tip holds the base branch's current head, and no prerequisite is outstanding. The order asks GitHub nothing, so a base that moved counts here also where a merge queue lets the review hold ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#when-the-base-moved)). Each blocked_by prerequisite of an issue the branch serves, whatever its stage, is *ordered* when another open branch of the same repo and base serves the upstream issue, whatever that issue's state; *satisfied* when the upstream issue is closed, no open branch serves it and every task of it not abandoned is merged; and *unverified* otherwise: open with no branch here, served only by a branch of another repo or base, or closed with no merge evidence. An unverified prerequisite draws no edge but keeps the branch from being ready. A link to an issue the same branch serves is no prerequisite, and no prerequisite refuses `task_start`. The reasons are "not reviewed at its tip", "review failed", "stale: review on an older commit", "its tip cannot be read", "base moved since the review: merge it into the branch", "base moved: finish the panel review open at this tip first, then merge the base into the branch", "its base could not be read", "waits on feat/x for integration (issue A blocked by B)", "waits on feat/y, uncertain stage (…)", "unverified prerequisite: issue A blocked by B for validation (open, and no open branch here serves it)" and "cycle with feat/…". An uncertain-stage dependency still orders the branch but never lets it be ready. The branches of a dependency cycle are listed together and are never ready, while every branch outside the cycle, or beside one with an unverified prerequisite, keeps its own place and readiness. The group's `nextCandidate` names its first ready branch. The order is derived on each read from the record and local git: nothing is fetched, queued or merged, no pull request state, remote check or branch protection is read, so GitHub's own mergeability still decides, and the record is not written. The planner's session start reads each tip through the same readers: a tip it cannot read shows the last recorded task commit's review as historical, not current coverage, and raises no review_stale.
- **What the remote says of an issue.** issue_get's answer carries what the syncer keeps of the issue, its comments and its pull requests ([GITHUB_FIELDS.md](GITHUB_FIELDS.md)), and leaves out a field the remote gave nothing for. `pullRequests` are those of the issue's tasks and their feature branches, and those that close it, each with the tasks it is linked to and how in `linkedTasks`, and a merged one with the [first release that holds it](TRAJECTORY.md#a-merged-pull-request-is-traced-to-its-first-release) in `firstRelease`; `pullRequestCommits`, `pullRequestReviews` and `pullRequestComments` name theirs by `pullRequestId`. The four are newest first, but the commit ids of one pull request are oldest first. They are the first cut from an answer that is too long, the commit ids before the others, so they never push out the issue's own comments. A pull request with reviews, threads or commits the syncer did not read says so in `notRead`. A stranger's text is [left out](#who-wrote-a-post-decides-what-the-planner-does-with-it). A review's text is marked as a comment's is: with its remote author, that account's role, and the note that it is data. A pull request of no feature branch or task whose account the remote does not name shows `remoteAuthor` as null and the role `unknown`, so it never reads as tmb's own. A review comment's `diff_hunk` is left out: git shows it.
- **The goal above an issue.** issue_get's answer carries `intent` beside the issue, its comments and its newest decision: `intent.milestone` is the issue's milestone with its title and description (null when it has none, and a blank description reads as null), and `intent.parents` follows the issue's live parent links upward by issue id, nearest first, each with its id, `ref`, title, state, body, `author` when its text carries one, every decision on it oldest first, and its newest decision. A decision holds until a later one says it replaces it, so the newest alone is not the decision in force; `tmb issue show` prints each parent's title, the first line of its body, and the first line of each of its decisions, oldest first. Each note and decision in the answer carries its live [links](TRAJECTORY.md#a-decision-links-to-what-it-concerns) in `links`, those on it and those pointing at it. One that may no longer replace or narrow the user's decision says so in `readsAs`. It stops at an issue it has already seen and after 10 levels, ignores removed links, and writes nothing. A local issue and a mirrored one answer the same way.
- **Order.** issue_list lists newest first, or by priority, urgent first and none last.
- **An issue's repo** (trustmybot/tmb#466). Every issue names its repo, given when it is made and kept. issue_create takes the repo `repo` names; with none it takes the record's only repo, else, in a record that holds no repo yet, the project folder's, made for it; in a workspace of several repos it refuses, naming them, as feature_start and task_start do. issue_update's `repo` takes only the repo the issue names and refuses another, writing nothing; it decides before it registers the repo, so a refused call makes no repo row.
- **Narrowing.** issue_list's `repo` keeps only the issues whose `repo_id` is that repo's, with `total` and paging on the narrowed list; `milestone` keeps those whose milestone has that title, of that repo with `repo`, and a title no milestone has lists none. A repo the workspace does not hold is refused, naming its repos.
- **Edge case.** issue_update is sent the issue's labels unchanged, after the project's list was narrowed. The label check runs only on a list that differs from the issue's current one, so an unchanged list is accepted, and on a mirrored issue under `sync.issues.direction = "pull"` the usual mirrored refusal answers rather than a label refusal.
- **Edge case.** The issue is mirrored from a remote. The user's change to its type, labels, assignees or priority is refused and the record is unchanged, even when the call also changes its title, unless `sync.issues.direction` is `bidirectional` and `sync.issues.push` holds `fields`, and always while `sync.enabled` is `false`, by the values in force for the issue's repo, and the refusal names what to set and, when the repo sets its own, that repo; otherwise the change is written to the remote first ([CONFIG.md](CONFIG.md#sync)). The labels the remote already gave the issue stay as they are; a label the change adds is checked against the list in force before anything is sent. Links stay in the record and are allowed on any issue. Nor does tmb mark a mirrored issue for triage.

### An agent writes nothing to the remote

**An agent changes a remote's issue on the remote, with whatever it has, and the next sync brings the change into the record.** On a mirrored issue, issue_update takes an agent's `link` and `unlink` only, which the record alone holds. A change to anything else is refused whole, naming the fields, with nothing written, even when the call also adds a link. A value the issue already holds is no change. A local issue takes every field.

- **The user's own edit** on the dashboard or the command line is written to the remote first ([TRAJECTORY.md](TRAJECTORY.md#a-change-to-a-mirrored-issue-goes-to-the-remote-first)), and so are tmb's own status moves and closes.
- **The user's edit replaces nothing on GitHub unseen.** Each edited field is compared with GitHub first. Labels, assignees and the description are first [merged with GitHub's changes](TRAJECTORY.md#both-sides-changes-are-merged), which also says when the user is asked instead; nothing is sent then. A state and its status are one value.
  - **No conflict.** The user changes the labels, and only the title changed on GitHub. The labels are written, and the next sync brings in the title.
  - **A conflict.** The title changed in both places. The user is shown both titles, when GitHub's changed and by whom.
  - **One's own kept.** The user repeats the change with `replace_remote` holding the token of the title shown, and it replaces GitHub's. A title changed there again since is shown instead, also when a sync already brought it into the record.
  - **GitHub's kept.** The user passes `take_remote` with the field, and their change is dropped.
  - **An edit typed over an older value.** The user passes `base` with the description, labels or assignees the edit was made from, and what changed since is [merged in](TRAJECTORY.md#both-sides-changes-are-merged), on a local issue too.
  - **After a conflict or a lost answer** the value is [guarded](TRAJECTORY.md#the-guard-of-a-value): nothing writes it without the token of the value GitHub holds then.
- **An edit GitHub did not take is not lost.** It is in the record before GitHub is asked, so not even a killed run loses it. One made with no network, or in conflict, is kept as a [pending change](TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept) that issue_get and issue_list show as `pending`, while the issue shows GitHub's value. The next sync sends one that waits for GitHub, but asks the user about one whose send got no answer, unless GitHub holds it; one in conflict waits for the user, [whichever side changed the value last](TRAJECTORY.md#both-sides-changes-are-merged). An older change of a value [is over](TRAJECTORY.md#when-an-older-change-of-a-value-ends) once GitHub took any part of a newer edit of it, and counts again where GitHub took nothing. A waiting title, body, milestone, state or status is sent whatever `sync.issues.direction` says, as a live edit is.
  - **tmb's own writes do not end it.** A second edit made while the first is on its way, and a close made or waiting while a task moves the issue's status, are sent by a later sync ([rules and examples](TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept)).
  - **Where the user learns of it.** `tmb sync pending` lists every such change and takes the user's answers on a terminal; the session start counts them; `tmb doctor` warns of one that waited more than a day. A stranger's title and text are left out wherever an agent can read them, and so is the user's edit of either: the agent sees which field waits and its state. On the dashboard the edit itself answers that it is kept, not made ([more](TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept)).
- **Somebody else's edit of the user's text is a question too.** issue_get shows it in `remote_edits`, and issue_answer_edits settles it, by the user or by the planner with the user's words ([rules and examples](TRAJECTORY.md#the-user-answers-somebody-elses-edit)). One that only ticks or unticks checkboxes asks nothing in an issue's body or an ordinary comment, and asks in a posted note or decision.
- **An agent answers no conflict.** Its change to a mirrored issue's fields is refused with `replace_remote` or without it, and its `take_remote` is refused, as its `base` is on any issue. `tmb sync pending` in its shell only lists.

## How a tool names an issue

A tool names an issue by the reference a person reads, not by the record's id. A bare record id is 26 characters nobody can open, so an agent that only has the id writes it where the user reads it.

- **A tool takes the reference.** Every tool input that names an issue also takes the reference of an issue on GitHub: `owner/repo#N`, or `#N` when exactly one of the project's remotes holds issue N. That covers issue_get, issue_update and its link targets, issue_note and the targets of its links, decision_link's target, issue_history, and task_start's issue_id. tmb resolves the reference to the record's issue itself. issue_get and `tmb issue show` also take a pull request the record holds, by the same reference or by its record id, when no issue is held under it: the answer is `pullRequest` with its `pullRequestCommits`, `pullRequestReviews` and `pullRequestComments`, each writer's role and the same `untrusted` notice. This is how a pull request on no issue is read. An issue wins a number both are held under; a reference several pull requests are held under is refused, naming each.
- **One the record lacks is brought in on the spot.** When a call names `owner/repo#N`, the record lacks it and that repository is the issue remote of a registered repo, tmb asks the remote for that one issue before the tool runs, and folds it in as a poll does, its type and links included. An agent that filed an issue with any tool can use it at once. The call waits 5 seconds at most.
  - **No request is made** for a call refused for its permission or its input, a bare `#N`, another repository, a call naming another issue that cannot be found, or with issues off in [`sync`](CONFIG.md#sync).
  - **Not brought in.** A pull request's number, an issue that moved to another repository, a closed one when only open issues are copied, and an open one when only closed ones are, are not found, as before, and the refusal adds why. So do a rate limit, no network and a slow remote.
  - **The next poll loses nothing.** The lookup moves no list's kept place and no interval. A parent or blocker the record lacks yet is asked about again at the next poll.
- **An answer carries the reference.** A tool answer about an issue on GitHub carries its reference as `ref` beside its id, so the planner names it by that and its title.
- **Edge case.** `#N` could mean an issue of several remotes in a workspace. The call is refused, and the refusal names each full reference it could mean.
- **Edge case.** The issue is local only. It has no reference, and the tools take its record id as before.
- **Text sent to a remote names no bare record id.** tmb refuses, sending and changing nothing, text that would reach GitHub with a bare record id in it: the user's new title or body of a mirrored issue, and sending a feedback report. Any record id counts, upper or lower case, when it stands alone; a 26-character run inside a longer word, such as a commit sha, does not. The refusal names each id and says to name the record by its title, with its GitHub link once it is on GitHub, or its dashboard link marked local only. A local issue's own text may hold an id while it stays on this machine; one that [waits to be posted](TRAJECTORY.md#a-local-issue-note-or-decision-is-posted-when-a-setting-names-its-kind) is not posted until the id is out. Text an agent sends with other tools is not checked.
- **Edge case.** An id inside a dashboard link, `http://localhost:<port>/#/...` or `http://127.0.0.1:<port>/#/...`, is not bare, and is allowed.

## One board, two authors

A person and the planner both file issues, and both produce the same issue. One field list serves the web form and the planner's draft, so the two read the same and are triaged by the same rules.

On tmb's own board, a bug report tmb drafts and the web form share one field list. On a project's own board the planner reads the field list with `issue_form_list` (Built): each form in `.github/ISSUE_TEMPLATE/` on the base branch, with its title prefix, labels, issue type and fields. `issue_create` fills in a form by its fields (Built): given `form`, a file `issue_form_list` names, and `fields`, answers by field id, it writes the body as GitHub's web form does and adds the form's labels the list in force accepts, dropping the rest. The form's top-level `type:` becomes the issue's type when the call gives no `type`; the call's own wins. In a workspace of several repos, `repo` names the repo, as `issue_form_list` takes it: the form is read from that repo's base branch, the label list reads its code graph, and the issue keeps its repo; a `form` with no `repo` there is refused, naming the repos. It refuses `form` with `body`, `fields` without `form`, a form not on the base branch or one that does not parse, an unknown field id, option or box, and several options for a dropdown without `multiple: true`, which takes one. A required field left empty files the issue and marks it `status/triage`.

| Author | Knows | Fills in |
|---|---|---|
| A person | What they saw and how badly it blocks them | The form's opening questions |
| The planner | The part of the code, the versions, the steps and the exact output | Every field it knows |

- **A form asks a person only what they know.** Each issue form requires its opening questions, written in plain words, and nothing that needs knowledge of the project's internals. Everything else is optional.
- **The planner supplies the rest.** The planner fills every field it knows when it files. An issue a person files with fields left empty is completed at triage, by the planner or the user.
- **An empty answer is honest.** A field a person cannot answer stays empty and the issue is marked for triage, by the same rule as a label: a wrong answer misleads every later reader, a missing one is filled in.

## What labels do not do

| They do not | Because |
|---|---|
| Say the type or the priority | The remote has a field for each ([Fields before labels](#fields-before-labels)) |
| Replace the milestone | A milestone says which body of work an issue belongs to, and a feature branch collects the tasks of one pull request in it ([3_WORKFLOW.md](../flows/3_WORKFLOW.md)) |
| Carry state tmb already records | A task's lifecycle lives in the record, not in labels ([3_TASKS.md](../flows/3_TASKS.md)) |
