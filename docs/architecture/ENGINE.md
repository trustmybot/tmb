# The engine

The engine is tmb itself: the record, the code graph, the workflow and its gates. This page says how it is reached, where it judges an outcome, and what it writes. A point where it judges an outcome is a gate: an agent's start, a task's close, the review, a push. How the host is wired to it is in [ADAPTERS.md](ADAPTERS.md).

```mermaid
flowchart LR
    AG["Agents in a host"] -- tool server --> EN["The engine"]
    HO["The host, at a gate"] -- host events --> AD["Host adapter"] --> EN
    GI["git, at a push"] -- "pre-push hook" --> EN
    HU["The user"] -- command line --> EN
    HU -- dashboard --> EN
    EN --> RC["The record"]
```

Everything before [Containment](#containment) is the design. Containment is detail for building and debugging.

## Ways into the engine

**Every way in calls the same engine.**

| Way in | Used by | Why |
|---|---|---|
| Tool server | Agents in a host | They read briefs and the code graph, and record their work. |
| Host events, through the host adapter | The host, at a gate | The engine can refuse an action no agent asked it about. |
| Git's pre-push hook | git | A push to the base branch is checked even when typed by hand. |
| Command line | The user | Every step the user runs by hand, such as init and `tmb doctor`, the health check, and the user-only steps the planner asks for, such as installing or removing a project skill or a published extension. The list is in the [reference](../reference/README.md). |
| Dashboard | The user | A local web page over the record, where the user also records and changes issues: a new issue, on the project's issue form where the repo has one, a note, a decision, an edit, a close or a reopen. An issue's page also changes its assignees, labels, type and priority, and its links to a parent, an issue that blocks it or the one it duplicates. The user also pins rows on its Issues, Tasks and Runs & Gates lists, at most three per list per repo, kept as setting changes ([TRAJECTORY.md](TRAJECTORY.md#the-seven-tables-for-single-kinds-of-entry)). It changes no task ([PERMISSIONS.md](PERMISSIONS.md)). Its Messages page shows what sessions send each other, to read only, and is where the user sends, replaces and ends [notices to every session](COMMUNICATION.md#5-a-notice-tells-every-session) ([COMMUNICATION.md](COMMUNICATION.md#8-sessions-speak-a2a-and-the-record-keeps-the-messages)). Its Code Graph page also builds the code graph: of one repo or of every repo when the user asks, and of a repo whose graph a page finds missing or behind its base branch, except one area's and one concept's page, which read the graph as it is and ask for no build. Each build is one repo's, in a separate process of the same tmb in the project folder, one at a time, and a request for a repo whose build is queued or running joins it, so the dashboard keeps answering meanwhile: from a graph that is behind as last built, or saying that a missing one is being built. A page's read brings the remote's changes in first ([COMMUNICATION.md](COMMUNICATION.md#when-the-syncer-runs)). |
| Desktop program | The user | Planned (trustmybot/tmb#1011), with the dashboard built in. |

**In a folder with no tmb project, host events and the tool server act as if tmb were not installed.** A folder has a project when the project folder tmb resolves for it, from a subfolder, a linked worktree or a repo in a workspace too, holds a record file, or `.tmb/config.toml` without its database, or when its repo's project is in another folder. In any other folder each host event gets the host's own answer for nothing to say, and the tool server starts, lists no tool and sends no instructions. Neither writes a file or asks a remote.

- **Example.** The user runs `tmb init` while a session is open there. The session sees tmb's tools once the host restarts.
- **Edge case.** The record file is damaged. tmb looks for the file and does not open it, so the folder still has a project, and the session start and each tool call say what is wrong.

tmb has no slash commands: each action is a terminal command or a tool the planner calls.

**Every way in asks one permission check, and the command line checks for a terminal on the user's rows.** A tool call and a command-line command name the permission they need, and the [permission table](PERMISSIONS.md) says which roles hold it. The command line records every caller as the user, so it runs a step of the user's own rows only on a terminal, after the user types yes.

The reference lists those steps in one place: [Steps only you may take](../reference/README.md#steps-only-you-may-take). An update is not one.

- **Example 1.** The user waives a review on a terminal and types yes. The command line runs the step.
- **Example 2.** An agent runs the same command in its shell, which has no terminal. The command line refuses and changes nothing.
- **Example 3.** The planner calls tmb's waive tool for the same review, even with the user's ask. No agent role holds that action, so the tool refuses and names the command the user runs on a terminal.
- **Edge case: a run with no one to ask.** In unattended mode, such as CI, nothing of the user's passes.
- **Edge case: the terminal check is not proof.** An agent that writes a script which opens its own terminal can pass it. tmb reads no shell command and builds no stronger check; the host's own permission prompt shows the user a command before an agent runs it.

## Unattended mode

**A session with no one to answer is started in unattended mode.** At session start the engine puts one fact first in its answer: no one can answer in this run. What the planner does then is in its role: apply its defaults and name each one it used.

- **Example 1.** A run in CI, a scheduled job or an agent test.
- **Example 2.** A question has a recommended answer. That answer counts as the answer: the agent records it on its issue as a note marked as its own assumption, with origin, scope and reason, names it in its answer, and goes on. It never counts as the user's decision.
- **Edge case.** A choice the agent's role leaves to the user alone is never a default. The agent stops only when no default is safe, and says why.

| Rule | Why |
|---|---|
| The fact comes first, before the role | A host may show the agent only the head of a long context, so a line at the end is seen only some of the time. |
| Whoever starts the run sets the mode, for that run only | It is not stored in the project, so the next session the user opens is a normal one. |
| It comes from the engine | The user's prompt needs no special wording. |
| It changes guidance only | The gate allows and denies exactly as in a normal session. |

## Containment

**tmb keeps a project's data inside the project, keeps its own program and state in two named places on the machine, and changes nothing it did not write.** For the code that enforces each rule, ask the code graph.

### Gates, not a guard on every write

**tmb checks what is delivered, like CI** ([PRINCIPLES.md](PRINCIPLES.md)). It builds no per-write guard, no shell parser and no sandbox. Judging every file write, or parsing every shell command to predict what it writes, cannot be done in general: it denies good commands and misses real writes. Whether the host's sandbox is on is the user's own setting.

```mermaid
flowchart LR
    W["An agent works in its worktree"] --> C1["Task close: the checks run on the commit"]
    C1 --> C2["Review: the reviewer judges what it did not write"]
    C2 --> C3["Merge gate: a pass or a waiver covers the commit<br/>git's hook refuses an unreviewed push to the base branch"]
    C3 --> C4["GitHub: a review mark that branch protection can require"]
```

| Mistake | Caught at |
|---|---|
| A worker starts with no task, or on a closed one | Its start: denied |
| A worker writes outside its worktree | Its host keeps a worker's edits in a folder of its own, where the host can. The close names anything that changed in the main folder since the task started, with the command that puts it back. tmb puts nothing back: the list can hold the user's own edits. |
| A task changes files outside its spec | The close names each file, and does not refuse for it. |
| A docs task changes code | The close refuses, and names the file |
| A task's commit writes a doc line with an automated check finding, such as a retired name or a missing path | The close refuses, and names each finding with its page and line ([3_TASKS.md](../flows/3_TASKS.md#31-task)) |
| The reviewer edits what it judges | Its role has no editing tool ([ROLES.md](ROLES.md#reviewer)) |
| An unreviewed commit heads for the base branch | git's pre-push hook refuses a push straight to the base branch, whoever typed it. tmb checks no review before a pull request or its merge ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#merge-gate)) |
| An agent takes a step its role holds no permission for | The permission check refuses it, and the command line's terminal check holds the user's rows ([Ways into the engine](#ways-into-the-engine)) |
| Two tasks change the same file | No lock. git settles it when the work is merged, and a clash holds back the later task's close. |

- **The engine does a task's local git steps and backup push.** It cuts branches and worktrees and fast-forward merges. A push or a pull request made with other tools is not refused: git's pre-push hook still guards the base branch.
- **A freeze stops tmb's own steps in a project until the user lifts it; it does not stop a pull request opened or merged elsewhere** (trustmybot/tmb#64). `tmb freeze --reason` and `tmb unfreeze` are the user's alone. While a freeze is in force the gate denies every agent start whose role the host names (a worker's, a reviewer's, a created role's) and opens no run, and `task_start` and `task_close` refuse, each with the one refusal text that names who froze, when, why and `tmb unfreeze`. Reads, `feature_abandon` and the other steps [3_TASKS.md](../flows/3_TASKS.md#31-task) lists stay allowed.
- **Edge case: deliberate evasion.** It is out of the threat model. Agents make mistakes but do not attack tmb. The fences stop the plain path, and the record shows each deny.

Planned:

- **A skipped gate is found later.** The sync with the remote records it as a finding (trustmybot/tmb#70).

### tmb's own events

Hosts can use work titles for a start's visible label. The gate binds starts and lifecycle events to records as described in [Work titles in agent activity](ADAPTERS.md#work-titles-in-agent-activity). A pending reviewer question holds the review on the host that asked it, so other hosts can still participate in a review panel.

**tmb has few hooks. Each is one tmb event, whatever raised it.**

| tmb event | Raised when | The engine's answer | Raised by | In Claude Code |
|---|---|---|---|---|
| Session start | A host session opens in a tmb project | The role, the rules and the open work, and for the planner [the two attribution lines](ISSUES.md#whose-decision-a-post-carries). Never a deny. | Host | Its session start event |
| Before an agent start | The host is about to start a subagent | A worker needs an open task with a ready worktree; a reviewer's run is opened | Host | Before a call of its agent tool |
| An agent start that failed | The host could not start the subagent | The run that was opened is ended | Host | After a failed call of its agent tool |
| A worker in its folder | A worker reads its brief or closes its task, which tells the engine which folder it works in | That folder becomes the task's worktree | Host | Before a call of tmb's brief or close tool |
| After an agent stop | A subagent has ended | Its run is ended, with the tokens it used where the host tells | Host | Its subagent stop event, with the subagent's token use |
| Before the planner's turn | The user sends the main agent a message; on a host with no event for a prompt, the main agent is about to call its model | [Its own work that stopped with the host's process](COMMUNICATION.md#a-planner-hears-of-its-work-that-stopped), the other planner sessions' messages, and what changed outside the chat and concerns this session, since it was last told, or nothing. On supported hosts, a [one-time refresh of changed Planner guidance](../flows/1_INSTALL.md#planner-guidance-in-an-open-conversation) precedes notices when it fits after allocating space for them. | Host | Its prompt submit event, in the main agent only |
| A wake | A request between sessions, its final outcome, the user's message to every session, or a comment by a login in `wake_from` wrote the session's wake file | The untold messages from other planner sessions and from the user, and the outside changes while such a comment is among them, which start a turn in an idle session; nothing when none waits, when the file was deleted or when the session has ended ([COMMUNICATION.md](COMMUNICATION.md#7-a-message-is-saved-first-then-delivered)) | Host | Its file changed event, for the one file tmb named at the session start, and names again when its folder changed event says that the session moved |
| Session usage | The main agent's turn has ended, on a host with no session end event | Nothing. The engine saves the session's tokens so far. When the host says nothing is left running it ends the session's row, which the session's next sign of use, a tool call or a model call, makes active again; otherwise it ends nothing | Host | Not raised: its prompt submit and session end events carry the tokens |
| Before a push | A push is about to leave the machine | Refused only when it brings unreviewed commits to the base branch, or deletes it | git | git's pre-push hook |
| Session end | The host's session ends | Nothing. The engine ends the session's row and a reviewer host's run, and records the session's tokens. When the host's process ended with it, [the open runs of its subagents end too](TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent) | Host | Its session end event |

- **Example 1.** An event carries the same fields whatever raised it: the role, the task and what is about to happen. A push tmb makes for an agent carries that agent's role. A push typed by hand is the user's.
- **Example 2.** A push is judged by git's pre-push hook, not by reading an agent's command.
- **Edge case 1.** A task's start and close are not events. The engine checks them itself when it is asked, and a refusal there goes to the caller without a recorded decision. One refusal is an event's: a worker's close from inside another task's worktree is denied at "A worker in its folder", with a recorded decision.
- **Edge case 2.** tmb ships its own rules only. Users cannot add rules of their own on these events.

**Each planner session is told of the changes outside its chat that concern it, each once.** A change the user makes on the dashboard is recorded, but the planner would not see it, so at a session start and before its next turn a planner's session gets a short list: which issue, what changed, who and when. When a planner's session asks, tmb first routes what changed since the last routing: [fixed rules, combined,](COMMUNICATION.md#4-every-open-session-a-change-concerns-hears-of-it) pick the sessions a change concerns, and each gets a [delivery](TRAJECTORY.md#deliveries) that says which rule chose it. The deliveries and the position the routing reached are one write, so two sessions that ask at once route a change once. Then the session is told of its own deliveries, and each is marked told; when nothing is new, nothing is said. A session is open when its host's tool server is connected to tmb or, where no connection can tell, when it was active in the last 30 minutes, as on the dashboard's Live page; its recorded end alone never says it is closed, unless a clear ended it. Workers and the reviewer are not told, and neither is a session that started in a task's or a review's worktree: the planner fits their work to the change. The user's own changes that GitHub did not take are routed by the same rules and told beside it ([which ones](TRAJECTORY.md#a-change-the-remote-did-not-take-yet-is-kept)). On a host with a text budget ([ADAPTERS.md](ADAPTERS.md#cold-start)), an item is marked as told only when the text sent holds it: any outside change or pending news item that does not fit whole in a session start spills to the planner's next turn, and each turn's text is fitted to the host's limit by cutting between items so anything left stays untold for the turn after. When a single item is longer than an empty turn's whole budget, it is told shortened within it — naming what changed, its link or reference, that the rest is cut (only when something was cut from it) and which tool shows it — so news always moves on. The counted line of old items from a whole read is told before its events are marked: it comes first in a cut text, or its events stay untold until it is sent. In a cut text, a checks-failed line that would name a failed check whose own event is still after the cut gives the head commit's count of failed checks instead (keeping `failed_check_list`), so those failures are told once by their own lines; and a review thread's last told state is the one before the session's first untold change of it, so sibling comments on both sides of a cut are not told a second time while a reopened thread resolved again is told each time. Two turns at once read and mark in one transaction, so they tell each change once; a session start reads and marks in two transactions, so a start and a turn of one session at the same moment may tell an item twice and never lose one.

- **Example 1.** The user closes an issue on the dashboard, then types "go on" in the chat. The planner's turn opens with that issue named as closed, after the user's message.
- **Example 2.** The user adds a decision while no session is open. The next session start lists it, last in the state's text (or, in a cut start, before the open work or in the next turn); once sent, later turns say nothing more.
- **Several sessions told.** A change that no rule gives to fewer sessions goes to every open one, and each line says how to claim it and ends with how many other sessions got it, as it does when one rule fits several. When only a closed session fits, the change waits for it, and each open session gets a line that names it and says how to claim the change. Once one is claimed, a session told later reads who has it.
- **Messages between sessions.** The same session start and turn first tell the session, in the same text budget and by the same rule on what is marked told, the notices, requests and answers of other planner sessions ([COMMUNICATION.md](COMMUNICATION.md)). The section says that they come from other sessions and are never the user's approval; it names the user's own notices by their ids, as [the user's instruction](COMMUNICATION.md#5-a-notice-tells-every-session).
- **Example 3.** The syncer brings in a remote comment. It joins the same list, named as the remote's, with its writer's login and role.
- **Who wrote a post decides what its line holds.** A post the planner signed as its own is not told. One by an account outside the project is told with its writer, role and link, and without its title or text, in this list, at session start and in every tool's answer; after the user's yes the planner reads it at that link. [ISSUES.md](ISSUES.md#who-wrote-a-post-decides-what-the-planner-does-with-it) holds the rows and what the planner may do on each.
- **What is told of the remote's marks.** A pull request retitled or retargeted, or a review of it requested, where a team the account is in is named as the account's and told on an open pull request new to the record too; a pull request of tmb's own work that left the merge queue and is still open; an issue or a pull request locked or unlocked; an issue pinned or unpinned, or its linked branches changed; a comment pinned or minimized, or no longer so; a review thread resolved, or no longer so, once for the thread and not for each of its comments.
- **A mention of the project's account.** The line of a new or edited issue, pull request or comment whose text [mentions the account](TRAJECTORY.md#a-mention-of-the-projects-account) says so, once, and so does one that mentions [a team the account is in](TRAJECTORY.md#a-team-of-the-projects-account), with the team's name. Its text is given or left out by its writer's row, as for any post.
- **What is quiet.** A change of only bookkeeping says nothing: counts such as reactions, sub-issues and a pull request's size, its merge state and its place in the merge queue (but not [its leaving the queue unmerged](../flows/3_WORKFLOW.md#when-the-base-has-a-merge-queue)), where a review comment stands after a push, and a field's first read, as when the poll after an upgrade fills a new column on every held row. The syncer filling a field that held nothing is such a read, unless holding nothing says the item has none, as an issue's milestone or labels do. A pull request's title and base branch in its first fold after the upgrade to version 52 count as a first read too, so a retitle from before it is not told. Nor is a mirrored issue's priority taken from the fields the record already held. `src/engine/session/outside-changes.ts` lists each quiet field and why, and the fields whose empty value says none. A milestone's own changes are not told either, nor is a repo's new or changed label or account.
- **What a whole read brings in is counted.** An update, a team newly joined, a login added to `account` or the weekly pass makes the syncer [read a remote whole](TRAJECTORY.md#widening-the-setting), which brings in old issues, pull requests and comments. [The old ones](TRAJECTORY.md#which-items-of-a-whole-read-are-old) are told as one line that counts them, whichever poll brings them in, and the line takes no place of the 20. Any other is told by itself.
- **A submitted review is told.** A review of a pull request tmb linked to a feature branch or a task joins the list once, with the time it was submitted, which may be long before it was read, and again when its verdict changes, with the time the syncer read the change too; [`pull_request_reviews`](TRAJECTORY.md#pull_request_reviews) says when one is not told. The review comments it holds are told as comments.
- **Edge case 3.** The first turn in a project lists nothing: the routing starts from the record as it is, except that what became of the user's changes GitHub did not take is routed from the record's start. In a record from an older tmb, each kind is routed from [where that one stopped](TRAJECTORY.md#meta). A session's first start lists none of the changes routed before it, as none was delivered to it.

### Where a repo's code graph lives

**tmb and the `code-graph` command share one graph file per repo: the repo's own `.code-graph/graph.db`.** A linked worktree reads its main checkout's file, and in a workspace each repo has its own; they are never merged. The folder ignores itself in git, so no tracked file changes. tmb and the command each write their own layers ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md#what-the-file-holds)); the areas, concepts, named databases and misses are one set per file.

- **What an earlier tmb's graph declares is copied.** It was `.tmb/graph.db`, or `.tmb/graphs/<repo>.db`. After the repo's base layer is built in the shared file, tmb copies what the old one declares and reads it back. `<old file>.copied.json` keeps what each declaration said when it was copied or settled, so one you remove later does not come back. The mark holds for that shared file only: after it is deleted and built again, everything is copied again, what you had removed included. Where both hold a name, the shared file's stays, except the built-in `tests` area while nobody has written it there.
- **The old file is compared again when it, the base or the graph schema of the tmb in use moves.** One of an older schema is upgraded first; until then `tmb doctor` says that the next lookup does it. A declaration new in it, which a session on an older build wrote, is copied. One changed there after its copy is not written over the shared file's: the lookups' warning and `tmb doctor` name it, with what the old file says, until the shared file says the same or you delete the old file by hand.
- **A declaration code-graph refuses**, such as a concept anchored to code that is gone, is named by the lookups' warning with code-graph's reason. `tmb doctor` lists it as missing, with its text and not the reason. The rest are copied. Write it again under the same name, which then stands.
- **tmb never deletes an old graph:** a session on an older build may still read it. [`tmb doctor`](../reference/README.md#check-this-machine-and-project) compares the two files as they are now, not by the mark. When the shared file holds every declaration of the old one with the same text, it gives the command that deletes the old one with its `-wal` and `-shm` files, to run once no session on an older tmb is open; otherwise it names what is missing or different and gives no command. An old graph of no repo of the project, or of an exempt repo, is copied by no lookup and gets no command.
- **A layer tmb drops is one its record holds as ended.** A `task:` or `feature:` layer of an id the record does not know may be another project's, and stays.

### A code graph that cannot be built

**A repo whose code graph cannot be built stops its own work that rests on it.** The graph is a must-have, so when a repo's graph file is damaged, not writable or written by a newer code-graph, or a build that brings it to its base branch fails, that repo's graph lookups, `task_start` and review briefs are refused with one line naming the repo, the reason and the fix, and `feature_brief` shows the planner that line as what blocks the branch. A build from the dashboard, `tools`, `doctor` and the session start say that same line once for the repo (`doctor` as a failure, the build and `tools` with a failing exit code), and go on with the others. Issues, notes, the close of work already under way and every other repo keep working. A language resolved by name, a layer a newer reader wrote and a repo with no commit refuse nothing here, and a graph not built yet, or whose first build failed, [refuses its lookups alone](../flows/2_ONBOARD.md#until-the-first-graph-is-there). A damaged graph file is never deleted by tmb: the line says to delete it, which also loses the areas, concepts and databases written into it.

### One program, one build, one engine

**A gate never runs twice or at two versions.** Several things could answer for one project: two channels' programs, or an old build beside a new one. Three rules keep it to one:

1. **One program per project.** The project is tied to the program whose init last wired it. Its host events, its tool server and git's push hook all call that program. A command typed with another channel's program still runs, with one warning line that names the project's program. These commands never say that line: `init`, `remove`, `mcp`, `hook`, `help`, `version`, `update` and `purge`; `pre-push` does. tmb reads the tie from the wiring, never from the record. To find the wiring it reads the hosts the settings name from `config.toml` alone, so the lookup never opens the record and never upgrades one at an older schema; when the settings name no host, it asks every host adapter in turn and takes the first wired one. A host whose entry other projects share counts only when no other host is wired. The record keeps the version that last wired the project as history, which a refresh starts from.

   **The exception is Codex, whose projects share [one entry in the user's Codex folder](ADAPTERS.md#where-codex-finds-the-tool-server-and-the-hooks).** That entry names one program, so the last init sets it for every project on it. No refresh does: an update refreshes the entry only when it already names the updated program. The user reviews the changed hooks in Codex before they answer events. The rest depends on the project's hosts:

   | The project's hosts | After `tmb-dev init` in another project on the entry |
   |---|---|
   | Codex alone | Its Codex runs `tmb-dev`. Its next Codex session start ties the project and its push hook to `tmb-dev`; until then the push hook calls `tmb`. |
   | Claude Code and Codex | Its Codex runs `tmb-dev`. Claude Code, the project's tie and its push hook stay on `tmb`, the program whose init wired the project, until init runs there again. `tmb doctor` names the difference. |
   | Codex, still wired in the project's own files | Nothing changes until its own init. |

   To move the entry back, run `tmb init` in a project on it: every project's Codex then runs `tmb`.
2. **One build at a time.** Every tmb call in a project runs the installed build, and a running session's engine moves to it at its next fresh tool list or tool call, whatever tasks are open. Fronts from before discovery refresh move at the next tool call. The front keeps each tool-list cursor tied to the engine that issued it while fresh tool lists go to the new engine. A replaced engine drains its requests and pending list pages. The front waits to replace itself until pending pages are resolved or expire and a tool result delivers the move notice. The host files are refreshed at the next session start ([1_INSTALL.md](../flows/1_INSTALL.md#hot-update)). Until a session has moved, a code graph that a newer reader wrote is never rebuilt by the older build: it answers from it as it is and says so. Only a code-graph [chosen by name, or put in the place of a newer one](../flows/1_INSTALL.md#the-code-graph-command), rebuilds it.
3. **One engine.** Every way in asks the same engine.

One host event, answered ([Gates fail closed](#gates-fail-closed) has every case):

```mermaid
flowchart TD
    A["The host raises an event"] --> B["The project's program answers, at the session's build"]
    B --> D{"The project's record?"}
    D -- none here --> SILENT2["Allow, nothing recorded"]
    D -- "damaged, empty or a newer tmb's" --> DENY2["Deny with the cause"]
    D -- readable --> E{"Which gate?"}
    E -- a worker starts --> F{"Open task, worktree ready?"}
    F -- no --> DENY["Deny with the reason, and record it"]
    F -- yes --> G
    E -- anything else --> G["Allow"]
    G --> H{"Decision recorded?"}
    H -- yes --> OK["The host goes on, and still asks the user as it would without tmb"]
    H -- no --> DENY2
```

### Gates fail closed

**A gate that cannot read the record or record its decision denies. A deny always says why, and what would be allowed.**

| Case | Result |
|---|---|
| **A record tmb cannot read** | Closed. A record that is damaged, empty, reshaped by a newer tmb, or not writable where opening it needs a write, denies every agent start and push. The deny names the cause and the way out. |
| **A decision tmb cannot record** | Closed: it denies. |
| **A push hook that fails** | Closed: it refuses the push. |
| **No record** | Open: it allows, and nothing is recorded. A project tmb was never set up in is not tmb's to gate. A push hook left in such a repo lets the push go and says so in one line. |
| **A host event tmb itself cannot answer**, such as input it cannot parse | Open: the host goes on and tmb writes a note. A tmb fault must never break the user's session. The close and the push still check everything. |
| **tmb's line in another tool's push hook**, on a machine without tmb | Open: it does nothing, so a teammate's push is not blocked. |

### A graph that is incomplete says so

**Wherever a language's tool is missing or could not run, tmb says so: the language, its code files, what it costs (its calls are resolved by name, so callers may be missing) and the one fix.** Languages that share one tool and one reason, such as typescript, tsx and javascript, are one line. They count when together they hold at least 5% of their repo's code files; the rule is `src/engine/workspace/tool-gaps.ts`.

| Where | What it says |
|---|---|
| The planner's session start | A section near the top, one line per missing tool, to tell the user in the first answer. A repo with a commit and [no graph at all](../flows/2_ONBOARD.md#until-the-first-graph-is-there) has its line there too |
| Every graph answer | `freshness.warning`, ahead of the results |
| `tmb doctor` | A warning per repo. A language under 5% is listed as information. A tool installed since the graph was built leaves nothing to run: the next lookup rebuilds the graph |
| `tmb init` | Names the languages that count; `tmb tools` lists every language |

- **Example 1.** A TypeScript repo's compiler was never installed. Every answer opens with the warning until `tmb tools install` has run and a lookup has rebuilt the graph.
- **Example 2.** Two Java files in a Rust repo, and no JDK: no warning anywhere; `tmb tools` and `tmb doctor` list it.
- **Edge case 1.** A session start and a read judge from what the graph stores, and start no tool's process; only `tmb doctor` looks for the tools now.
- **Edge case 2.** A graph that a newer code-graph built is left as it is, so the fix is to update or restart, never a lookup or a build. When the code-graph in use was chosen by name, or took the place of a newer one, the next lookup rebuilds the graph with it instead, if both have the same graph schema; a graph of a newer schema is refused ([1_INSTALL.md](../flows/1_INSTALL.md#the-code-graph-command)).
- **Edge case 3.** `tmb tools install` ends with status 0 when all it left out is a language whose own toolchain is missing, and 1 when an install it tried failed or the language named cannot be installed.

### A missing tool is installed without a command

**As a tool server starts serving a project, tmb installs each tool it may install that the project's languages miss, and rebuilds those repos' base layers, in the background.** It also rebuilds a layer built while a tool was missing or could not run that is found now. A repo with no graph yet is left to [the process `tmb init` starts](../flows/2_ONBOARD.md#when-init-builds-the-code-graph). Task and feature layers follow at their next read. The rule is `src/engine/workspace/graph-tools.ts`.

While this runs, a warning about such a gap says so in place of a command. After a failed install, the warning, the session start and `tmb doctor` say that it failed and when it is tried again.

- **Example 1.** A project set up before tmb installed tools gets the TypeScript compiler and a type-based graph at its next session, with no command run.
- **Example 2.** Two sessions start together: one holds `.tmb/graph-tools.claim`, and the other looks again every 2 seconds and does what is left once the claim is free. A claim whose process is gone is taken over, and so is one whose process id belongs to a process that started after it was written.
- **Example 3.** The process `tmb init` starts and a build from the dashboard hold the same claim, so a graph is built once. It names the repo being built and those queued. Init writes it for the process it starts, so from init's end on a lookup says the graph is being built. When another process holds the claim, the one init started waits for it, as a dashboard's build does, and `.tmb/graph-tools.waiting.<process id>` names the repos it will build, which count as being built for as long as it runs.
- **Edge case 1.** A build that leaves a tool missing is kept with its reason in `.tmb/graph-tools.json`, and not tried again for 24 hours unless the program's version, the missing tools, the tools found on the machine or its JavaScript runtime change. The reason a first build failed is kept there too; it delays no build, and the next good one removes it.
- **Edge case 2.** The server downloads nothing when `tools.json` turns installs off or `TMB_NO_UPDATE=1` is set. `TMB_NO_UPDATE=1` does not stop a build `tmb init` makes or starts, which still installs; `tools.json` does. Init builds nothing for a graph that is current ([When init builds the code graph](../flows/2_ONBOARD.md#when-init-builds-the-code-graph)), so there, with `TMB_NO_UPDATE=1`, the user installs a missing tool with `tmb tools install`. A language's own toolchain is never installed.
- **Edge case 3.** A server whose host closes its input waits 1.5 seconds for a build under way, then ends: a download that never answers cannot keep it alive. A build cut off leaves the graph as it was, and the next server takes its claim over.

### The TypeScript compiler needs no installed runtime

**The compiler runs on the user's `node`, else their `bun`, else on tmb's own binary, which acts as Bun.** tmb writes a `bun` script for that into its state folder and names the folder last on the PATH given to graph builds (`src/engine/graph/typescript-runtime.ts`). The programs tmb starts, such as checks and hosts, keep the PATH they had.

- **Edge case 1.** The script starts in its own folder, so the built-in runtime reads no `bunfig.toml` or `.env` of the repo being indexed.
- **Edge case 2.** Windows has no built-in runtime, since a script cannot be named `bun.exe`. With neither Node.js nor Bun there, TypeScript and JavaScript calls are resolved by name, and the warning says to install one.

### What a compiled tmb loads from its folder

**A compiled tmb's runtime loads no configuration from the folder it starts in: no `bunfig.toml`, `.env`, `tsconfig.json` or `package.json`.** That folder is a repo's, and tmb is configured only through its own settings and the environment it is started with. The compile options of every build say so (`scripts/build.ts`).

- **Example.** A repo's `.env` sets `TMB_STATE_DIR`; tmb started there keeps the state folder it had.
- **Edge case.** tmb run from source with `bun` is Bun's own program, which reads the folder's `bunfig.toml` and `.env`.

### What tmb writes, and where

**tmb writes only its own entries, only where the user ran it.**

| Rule | What it means |
|---|---|
| **A project's data stays in the project** | The record, the task worktrees and small notes on which host files init created sit in tmb's own folder there, and each repo's code graph in that repo's `.code-graph/` ([above](#where-a-repos-code-graph-lives)). Elsewhere on the machine is only what a host's own files need to find tmb: the entry in the user's files, and for Codex the paths of the projects that share it ([ADAPTERS.md](ADAPTERS.md#where-codex-finds-the-tool-server-and-the-hooks)). |
| **tmb writes only where the user ran it** | A project gets tmb's files when the user runs init in it, never because a session opened there. |
| **tmb changes only what it wrote** | In a host file or a hook it shares with the user or another tool, tmb adds its own marked entries and leaves the rest. Remove takes out exactly those ([1_INSTALL.md](../flows/1_INSTALL.md#upgrade)). |
| **Reads outside the project are read-only and named** | tmb looks for the host's program on the machine and reads GitHub through the user's own command line. |
| **The host's own instruction file is never written** | The role reaches a session as the engine's answer to its session start. Planned (trustmybot/tmb#112): a published extension may add one reference line and take it out again ([4_EXTENDING.md](../flows/4_EXTENDING.md#published-extensions)). |
| **No login, no trust, no host settings** | tmb never changes a repo's branch protection, and changes no host setting beyond its own entries. |

**In a project.** Outside its own folder, init writes only these:

| What | Limit |
|---|---|
| The host's files, through its adapter: the tool server's registration, the event wiring and the role files. Some registrations are in the user's own files of the host ([ADAPTERS.md](ADAPTERS.md)) | Each is marked as tmb's. A role file tmb did not write is never overwritten, and one the user edited is kept ([below](#a-file-tmb-wrote-at-an-update)). |
| git's pre-push hook in each repo tmb works in | A hook that is another tool's is left alone; with the user's yes tmb adds one line first in it. |
| Ignore lines for its folder and for the host files that are the user's alone | Remove leaves these lines. |
| `git init` | Once, in a folder that is in no repo and holds none. |
| Feature and task branches in git | tmb never deletes them while they hold work. |

### A file tmb wrote, at an update

**Each file tmb writes carries its own checksum, on the line after its marker: the sha256 of the file's whole text without that line. tmb reads the checksum line wherever it now sits, so a line inserted above it still counts as an edit. A file whose text matches it is unchanged, and an update replaces it. One whose text does not match is edited, and is the user's. A file with no checksum line is replaced once only when it carries an earlier build's marker, written before checksums; a file under this build's marker with no checksum line had it deleted, and is kept as edited.** tmb keeps no list of checksums in the project.

| The file | An update, a refresh, or init run again |
|---|---|
| Not written by tmb | Never touched |
| tmb's, unchanged | Replaced by this version's |
| tmb's, edited since | Kept, and named in the conflict log. Init and the health check say so, and that deleting it and running init brings tmb's back; init then exits 1, and the session start names it |
| tmb's, unchanged, for something this version no longer ships | Removed |
| The same, edited | Kept, named in the conflict log, and named by init and the health check |
| A created agent, or a skill the user approved | Never removed. It is in the record; a skill whose file is missing is marked broken, and the health check names it. Writing a missing file again from the record is Planned (trustmybot/tmb#112) |
| Missing | Written |

**The conflict log.** After writing tmb's files, `tmb init` and the session-start refresh both rewrite `.tmb/init-conflicts.log`, one line per edited file kept and host it belongs to, so a skill two hosts share has a line for each; init and the session start count and name that file once. A line gives the file's path from the project folder, whether this version still ships it, and the two ways to settle it. To take tmb's version back, delete the file and run `tmb init --host <host>` again, since a plain `tmb init` skips a host already set up. To keep it as yours, delete tmb's marker line; tmb then never touches the file again. Each entry names the host it came from. An init drops an entry once its file is one that a host of that run manages and is no longer edited: written again, no longer tmb's, or gone with nothing to replace it. An entry for a file still edited, or one no host of the run manages, stays. The log is deleted once it names no file. The record keeps nothing of it: the file on disk is the truth.

- **Init.** It writes everything else, then exits 1 while the log names any file. Its screen names the log, which the planner reads to ask the user.
- **The session start.** The refresh never fails for an edited file and does not count it as a change. While the log names any file, the session start adds one line naming them and the log, or, from five files on, how many. The planner reads it and asks the user.

- **Example.** The user tunes the worker's prompt in its role file. The next update leaves the file and logs it, the session start names it, and the health check says it differs from this version's.
- **Edge case 1.** A settings file holds the user's entries and tmb's. tmb changes only its own entries.
- **Edge case 2.** A file under an earlier marker, written before init kept edits or by `tmb setup`, still counts as tmb's.

The skill files tmb ships follow the same table; a skill whose SKILL.md is kept as edited keeps its reference files as they are. The created agents' files and the skills the user approved are checked against the record at each session start ([4_EXTENDING.md](../flows/4_EXTENDING.md#the-record-is-checked-against-the-disk)). Planned (trustmybot/tmb#112): writing them, and published extension files, again from the record.

**On the machine.** tmb is one program for every project, so its program and its state live outside any project. Each channel's program has its own, and one never touches another's. A host's entries in the user's own files are outside the project too: Claude Code's holds one entry per repo, and Codex's one entry that all channels' programs share, [set by the last init](#one-program-one-build-one-engine).

| Where | Holds |
|---|---|
| The user's program folder | The program, under its channel's name. The installer adds the folder to PATH unless told not to. |
| The program's state folder | Kept builds, the time and the outcome of the last look for an update, a marker per running session, an entry per [running dashboard](../flows/1_INSTALL.md#a-running-dashboard-moves-by-itself) with its project, port and build, the person's [settings](CONFIG.md#kept-per-machine-not-in-the-record), drafts of bug reports and the last error, the [downloaded code-graph](../flows/1_INSTALL.md#the-code-graph-command), and its language tools, their settings and its scratch folder |

- **Edge case 2.** Only two things are deleted by themselves: older copies of code-graph, and, at each install, the old builds no running session uses ([1_INSTALL.md](../flows/1_INSTALL.md#upgrade)).
- **Edge case 3.** tmb's own scratch files go to the system's temp folder and are removed when the step ends. code-graph's type tools work in the state folder's `scratch` folder, which stays.

### Tests never touch the live record

**A test works on scratch state and a project of its own, never the person's.**

- **Example 1.** Machine-wide state is swapped before any test runs. Every tmb a test starts, in its own process or as a child, keeps its state in a scratch folder. The feedback program is off for them.
- **Example 2.** Each test works in a project of its own. A fixture is copied into a fresh repo in a temp folder, removed on exit. The record is found only in a folder or above it, so a temp folder never reaches a real one.
- **Example 3.** A test run started inside a tmb project cannot reach its record. The test preload sets `TMB_TEST=1`, and under it the record is looked for only in the folder given, never in its parents (trustmybot/tmb#444).
- **Edge case.** A past run left rows behind. An agent never deletes them: `tmb doctor` shows what it finds, and the user decides.

### Enforcement

**Tests hold each rule, and two lints run with them.**

- **The tests.** A damaged, empty or newer record denies. Init and remove leave the user's entries alone, and remove takes out exactly what init added. A program updates only itself and keeps its own state. An action of the user's own rows is refused without a terminal, and every action is refused to a role that does not hold it.
- **The lints.** The engine never names a host outside its adapter, and every test's machine-wide state is a scratch folder.
