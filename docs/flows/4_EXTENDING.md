# Extending the team

What a project adds to its team: skills, published extensions, created agents and consultants. This page holds every case of flows 4.1 and 4.2 in [FLOWS.md](FLOWS.md). What each agent may do once it exists is in [ROLES.md](../architecture/ROLES.md).

tmb ships three agent roles, planner, worker and reviewer, and its own skills, one folder each in [prompts/skills/](../../prompts/skills/). Project skills, created agents, consultants and one kind of published extension, a published skill from git, work as this page says. Still **Planned**: the rest of published extensions: registry search, tool servers and host plugins.

```mermaid
flowchart LR
    P["The planner drafts or proposes"] --> H["The user approves each item"]
    H --> R["tmb records it"]
    R --> A["The adapter writes it into the project's host files"]
```

| Section | Flow | Adds |
|---|---|---|
| [tmb's own skills](#tmbs-own-skills) | | A procedure a shipped role loads when needed |
| [Skills](#skills) | 4.2 Creating an agent or a skill | A project skill |
| [Published extensions](#published-extensions) | 4.1 Published extension lifecycle | A published skill, tool server or host plugin |
| [Created agents](#created-agents) | 4.2 Creating an agent or a skill | A project agent |
| [Consultants](#consultants) | 4.2 Creating an agent or a skill | A second opinion |

## Nothing is written without the user's approval

This rule holds for skills and published extensions. A created agent is the planner's own call, signed in the record ([Created agents](#created-agents)). The planner drafts or proposes, the user approves each item, and only then does tmb record it and attach it. A skill's draft sits in `.tmb/skills/<name>`, tmb's own folder, until then: no host reads it, git does not show it and the record does not hold it ([One way in](#one-way-in-draft-check-approve-place)). The approval is the user's: a command the planner names, run on a terminal with a typed yes, like a waiver. It takes the action `extension.install`, or `extension.remove` to uninstall, which only the user holds ([PERMISSIONS.md](../architecture/PERMISSIONS.md#1-each-role-holds-a-set-of-permissions-and-nothing-else)). A project skill's commands are `tmb skill install` and `tmb skill remove` ([docs/reference](../reference/README.md#set-up-a-project)). A published skill's are the same, once it is a draft ([A published skill from git](#a-published-skill-from-git)). Planned (trustmybot/tmb#112): the commands for the other published extensions.

- **Example 1.** The planner drafts a skill and the user says yes. The skill lands in the project.
- **Example 2.** The planner drafts a skill and the user says no. The planner deletes the draft's folder and the origin file beside it, if any, and nothing is recorded.
- **Edge case 1.** The user asks for a change to the draft. The planner revises it and asks again.
- **Where.** Each recorded item is one `extensions` row ([TRAJECTORY.md](../architecture/TRAJECTORY.md#extensions)).
- **Edge case 2.** An agent writes the file itself, around the approval. tmb watches no file write, but the file is not in the record, so tmb never routes work to it. `tmb doctor` names it as a file the record does not hold ([The record is checked against the disk](#the-record-is-checked-against-the-disk)).

## tmb's own skills

**A tmb skill holds one situational procedure of tmb's own harness.** A role loads it when its trigger fires, so the role's always-loaded prompt stays short.

```mermaid
flowchart LR
    R["Role prompt: always loaded, short"] --> T{"A skill's trigger fires?"}
    T -- no --> W["Work goes on with the role prompt alone"]
    T -- yes --> L["The role loads that skill"]
    L --> P["The skill carries the procedure"]
```

- **Example 1.** The planner is about to start a task. It loads the planning skill.
- **Example 2.** A check fails at a task's close. The planner loads the recovery skill.
- **Edge case.** No trigger fires. The role works from its prompt alone.

Skills are written once, like the roles, and the adapter writes them in the host's format. [PROMPT_FILES.md](../prompt-engineering/PROMPT_FILES.md) decides what goes in a role's prompt, a skill or code, and [the prompt guide](../prompt-engineering/PROMPT_ENGINEERING.md#4-write-a-skill) says how a skill is built.

The procedures tmb's skills hold:

| Procedure | Loaded by | When |
|---|---|---|
| Writing a spec and scoping it from the code graph | Planner | Before each code task (flow 3.1) |
| The code graph's areas and concepts | Planner | It adds, changes or removes an area or a concept (flow 2.2) |
| Retry and escalation | Planner | A check fails at close, a review fails, a merge or rebase conflicts, or a run never ended ([3_TASKS.md](3_TASKS.md#retry-and-escalation)) |
| Onboarding the project: apply the settings it recommends, ask the user for theirs | Planner | The session start says the project's settings are not set, or the user asks to change one (flow 2.1) |
| Reporting a tmb bug, and the feedback program's notice | Planner | tmb itself breaks and the feedback program is on (flow 5.1), or the session start shows the feedback program: a notice once per program and machine ([Bug reports](1_INSTALL.md#bug-reports)) |
| Running parallel sessions | Planner | The user asks for several independent streams of work ([ROLES.md](../architecture/ROLES.md#parallel-sessions)) |
| Doc review: checking docs, prompts and skills for retired names, dead paths, wrong counts, contradictions, gaps and drift from the code | Planner, reviewer | The planner: a docs task's close is refused because the doc review finds defects ([3_TASKS.md](3_TASKS.md#31-task)), or the user asks to check or audit the docs. The reviewer: the range of a feature branch's review changes a doc, prompt or skill page (flow 3.9) |
| The review procedure: the range to judge, callers and tests from the code graph, read-only probes, the checklist and the verdict | Reviewer | It is started on a feature branch (flow 3.9) |
| Pull request comment triage | Planner | Review comments reach an open pull request of tmb's work (flow 3.5) |
| Creating, testing and improving a skill | Planner | A recurring pattern needs encoding (flow 4.2) |

**Planned (trustmybot/tmb#112):** installing a published extension, when a task needs a capability the project lacks (flow 4.1).

## Skills

**Finding a skill.** Install a skill and attach it to the role that needs it. The role can find it by the name and description in `SKILL.md` without an edit to its prompt. Describe the work in words a user would use. Put detailed procedures in linked references so the agent can read one without loading the rest.

Known work follows the role's existing instructions. For example, a reviewer starts with code review. For unfamiliar work the Planner can [search skills](../reference/README.md#find-a-skill) by goal. A request to check a design and its documentation can lead to two skills. Search returns metadata. The agent chooses which instructions to read.

Hosts can also list skills independently. The size of that list depends on the host. TMB uses MCP `tools/list` for available tools and keeps tool permissions separate from skill discovery.

Flow 4.2. A recurring pattern becomes a project skill: the planner drafts it, the user approves it, and it is attached to a role.

```mermaid
flowchart TD
    A["Recurring pattern"] --> D["The planner drafts the skill"]
    D -- "the name is already registered" --> Q2["The user picks another name, or edits the existing skill"]
    Q2 --> D
    G["A published skill, fetched at a pinned commit"] --> D
    D --> K{"tmb's skill check passes?"}
    K -- "no: every fault is named" --> D
    K -- yes --> H{"User approves?"}
    H -- revise --> D
    H -- no --> Z["Draft discarded; nothing is recorded"]
    H -- yes --> S["Skill lands in every host's folder"]
    S --> O["Attached to a role; the adapter writes it into the host's files"]
```

### One way in: draft, check, approve, place

A skill written in the project and a published one follow the same steps, and nothing is installed directly.

| Step | What happens |
|---|---|
| Draft | The skill's folder is `.tmb/skills/<name>/`. The planner writes it there, or `tmb skill draft` fetches a published skill into it and keeps its origin (url, path and commit) in `.tmb/skills/<name>.origin.json`, beside the folder and no part of the skill. For an installed skill, `tmb skill draft <name>` copies a copy that has the approved files into it, with the origin the record holds for a published one. |
| Fit | The planner changes the draft to fit tmb and the project's hosts, with [tmb-prompt-engineering](../../prompts/skills/tmb-prompt-engineering/SKILL.md), and gives it a test case. The planner can run `skill_eval` on the draft's folder when authorized and useful. |
| Check | `tmb skill install <name>` refuses a skill new to the record unless its `SKILL.md` has a valid name equal to its folder's (64 characters at most) and a description (1,024 at most), is 500 lines or fewer, and `evals/` holds a test case with a `prompt.md` and a `case.yaml`. `skill_eval` runs the same check. The refusal names every fault at once. An edit to an installed skill passes all of it but the test case. |
| Approve | Before the typed yes, the user sees each folder and the hosts that read it, where the files come from, the origin, the roles, and the scores of the skill's last evaluation or that there are none. When the run recorded its files and they changed since, the line says so. A skill with no scores can be installed. The yes covers what these lines said and nothing else: when the files, the folder they come from, the origin, the roles or the folders differ by then, the install is refused with nothing changed, and running the command again shows them as they are. A file split in two or made executable counts as a change, and so does a folder whose parent became a symbolic link. When no lines can be made, as for a draft that fails the check or holds a file that cannot be read, the command prints why and asks nothing. |
| Place | The files are copied into every host's folder and recorded. The draft and its origin are deleted once the record holds the skill; a refused or failed install leaves them as they were. |

- **With no draft, an install acts on what is in the hosts' folders.** For an installed skill, published ones included, it replaces the roles, and an edit made to one copy is approved and copied to the others. A skill in a host's folder that the record does not hold is installed from there, after the same check.
- **A change to an installed skill goes through a draft too.** `tmb skill draft <name>` asks no yes and records nothing. It refuses a draft that is there already, and a skill with no copy that has the approved files, naming what settles it. A copy made by hand of a published skill's folder has no origin, so its install is refused.
- **The origin file beside a draft is its origin.** The folder may be copied, synced or restored from a backup, and the install still knows the source. A file left behind by a draft whose folder is gone therefore counts for a folder written later under the same name: the lines before the yes name the origin, and say to delete the file first when the skill was written in the project instead. `tmb skill draft` refuses while such a file has no folder, naming the file to delete.
- **A draft of an installed skill replaces its unedited copies.** An edited copy is refused and named. A draft of a published skill at another commit takes the installed one's place; a draft from another source is refused, naming the holder.
- **A skill an earlier build installed keeps its row.** Its roles change, and it is restored and removed, with no test case asked of it. A row with no hash of the files changes its roles without the check, as nothing says they were edited; the hash is recorded then.

### Copies, hosts and removal

- **Example 1.** The user approves the draft. The skill lands in the project and is attached to a role ([Attachment](#attachment)).
- **Where the text lives.** The skill's folder is a project file, committed like any other, with no tmb mark, so tmb's setup never replaces or deletes it. The record holds its row and the roles it is attached to. A published skill differs: its folder stays on the machine, out of git ([A published skill from git](#a-published-skill-from-git)).
- **One copy per folder the hosts read.** Claude Code reads `.claude/skills`; Codex and Antigravity both read `.agents/skills`. An install puts the same files in the folder of every host set up, each folder once, and the row keeps the sha256 of the approved files and the folders tmb holds copies in. With no draft, the files are taken from these folders: when several hold the skill, they must hold the same files, or exactly one of the copies the record holds must differ from the approved hash: that is the edit the user now approves, and it replaces the unedited copies. Any other difference is refused, naming the folders. A folder the record does not hold is never taken as an edit, overwritten or deleted; one with the same files joins the copies at an install.
- **A host is added later.** The session start names each skill the new host's folder lacks. `tmb skill restore` copies it there from a copy that still has the approved hash. It copies only what the user approved, so it asks no yes, and it changes no folder that is there.
- **A remove deletes what tmb holds.** Each copy whose files still have the approved hash is deleted. A copy edited since, or a folder the record does not hold, is kept and named with the command that deletes it. The lines before the yes name each folder that is deleted and each that is kept; when one changed by then, nothing is removed. A row of an older build with no hash is the exception: nothing tells whether its folder was edited, so the lines say that it is deleted as it is.
- **Example 2.** The user downloaded a skill. The attach step takes it too.
- **Edge case.** The draft's name is already registered. The user picks another name, or edits the existing skill.

**The planner never edits a role's prompt.** Attaching a skill only extends the role's skill list.

## Published extensions

Flow 4.1. A published extension is a published skill, tool server or host plugin. The planner acquires one instead of building the capability by hand.

**What ships:** a standalone skill published in a git repository, vetted, made a draft, checked, and installed into every set-up host's skill folder by the user's command, and restored to hosts added later with `tmb skill restore` ([A published skill from git](#a-published-skill-from-git)). **Planned (trustmybot/tmb#112):** registry search, tool servers and host plugins. The rest of this section is the whole design; each part says whether it ships.

Up to the install:

```mermaid
flowchart TD
    A["Capability gap, the user asks for a published extension, or a reuse check"] --> S["Search registries"]
    S --> F{"A candidate fits?"}
    F -- no --> B["The planner builds the capability instead"]
    F -- yes --> V["Vet: trust tier and capabilities"]
    V --> H{"User approves?"}
    H -- no --> Z["Stop"]
    H -- yes --> T{"Consuming role resolved?"}
    T -- "no, and it is a skill" --> X["Install refused: no orphan skill"]
    T -- "yes, or a pure server tool" --> I["Install in one transaction"]
```

After the install:

```mermaid
flowchart LR
    I["Install"] --> L["Hot-load: now, or at the next restart"]
    L --> C["Reconcile at each session start and index"]
    C --> U["Uninstall, when the user confirms it"]
```

### Code runs the pipeline, the planner makes three calls

The pipeline (search, record, vet, install, activate) is deterministic: tools and gates, not a checklist in a prompt ([DETERMINISTIC_LAYER.md](../prompt-engineering/DETERMINISTIC_LAYER.md)). Three decisions stay with the planner's judgment.

| The planner's call | How it is made |
|---|---|
| Do I lack a capability this task needs? | A classification |
| Is this candidate trustworthy enough to install? | The planner weighs the signals and asks the user |
| Which role consumes it? | The one the user named, or one inferred from the domain |

- **Example 1.** The user names the role. That role consumes the published extension.
- **Example 2.** The user names none and two roles could fit. The user answers.
- **Edge case.** The published extension is a pure server tool. It needs no consuming role.

### Search asks real registries

Discovery queries real, reputable registries, never a self-built index. Each source has a tier, which also shows how far to trust it. Official sources always rank above curated ones.

| Tier | Sources |
|---|---|
| 1, official | The MCP registry and the host's own plugin marketplace |
| 2, curated | PulseMCP |
| 3, unlisted | A git repository the user names, in no registry |

**Planned (trustmybot/tmb#112):** the search itself. A git source reaches the vet only because the user or the planner names it.

- **Example 1.** A registry fails. It adds no candidates and the search goes on.
- **Example 2.** A rule denies web access. Discovery obeys it.
- **Edge case.** An environment without web access gets an empty result, never a crash.

### Vetting reports, the user approves

The vet reports a candidate's trust tier and capabilities. It never decides. The user sees the sources and approves each candidate, and the install fails closed without that approval.

- **Example 1.** The user approves a candidate. The approval is for one source at one version and is used up by one install.
- **Example 2.** The user approved a published extension and it was installed. A reinstall asks again, and so does a new version.
- **Edge case.** The user declines. The decline is recorded with the candidate.

### An install is one transaction

The external install runs first. Then one transaction writes the `extensions` row with its attachments to the consuming role. The install is idempotent on name and source.

| What happens | Result |
|---|---|
| The install succeeds | The adapter writes it into the host's files for the role |
| The external install fails | Nothing is recorded; the planner reports the error |
| The artifact landed but its attachment or record failed | The entry is recorded as broken; the next reconcile reports it |

- **Example.** A host plugin installs through the host's own marketplace, never by copying files or loading a plugin directory.
- **Edge case.** The candidate is a skill and no consuming role is resolved. The install is refused: no orphan skill.

### Attachment

Installing loads a published extension; attachment decides which role can use it. A skill, published or written in the project, is attached to a role once, and the adapter writes it into that role's host files. The published extension's kind decides whether it works in the current session; nothing is guessed.

| Kind | Attachment | Works |
|---|---|---|
| Standalone skill | Attached to the consuming role. Its files are those of its draft, fetched from its source before the install | At once |
| Host plugin contributing skills | The install loads its skills; a role with a restricted skill list gets the name added | At the next restart; the install reports that a restart is needed |
| Host plugin contributing a tool | The tool is added to what the consuming role may use | At the next restart; the install reports that a restart is needed |
| Tool server | Registering the server is the attachment: any role can call it | At the next restart; the install reports that a restart is needed |

- **Every attachment is recorded,** so an uninstall reverses exactly what was wired.
- **The user project only.** Materialization writes the project's host files, through the adapter. It never changes a shipped role's prompt; attaching to the worker or the reviewer only extends that role's lists.

### A published skill from git

This part ships. A published skill is a folder holding a `SKILL.md` in a git repository. It is vetted, made a draft at the commit the vet showed, fitted by the planner, and then installed by the user; `tmb skill install --from` is refused, naming the draft command. tmb runs `git` itself and needs no other tool; the record holds the source, the commit and a hash of the files as fitted, so no lock file is kept beside it.

**Credentials in the git url are taken out of the draft's origin, the recorded source and the draft command the vet prints:** a user, a password or a token, in the query too, and an ssh login that looks like a token. An ordinary ssh login such as `git` stays. A raw `?`, `#`, `"`, `<` or `>` in them can be read as the end of the host; [CONFIG.md](../architecture/CONFIG.md#no-setting-holds-a-key) names the three forms that then stay. git still gets the url as you typed it, so a source that needs credentials takes them again in the draft's `--from`.

| Step | Command | What it does |
|---|---|---|
| Vet | `tmb skill vet --from <git url> [--path <folder>] [--ref <tag, branch or commit>]` | Reads only. Fetches the source into a temporary folder, resolves the ref to a commit, and reports the tier (`unlisted`), the commit, each file with its size, and the `allowed-tools` the skill asks for. It keeps no files, so it ends by saying to make the draft and read it there, with the draft command pinned to that commit. |
| Draft | `tmb skill draft --from <git url> [--path <folder>] --commit <sha>` | Asks no yes and records nothing. Fetches that commit, checks the folder as the vet does, and copies it to `.tmb/skills/<name>` with its origin beside it. A draft that is there already is refused, so no fitting is lost. |
| Install | `tmb skill install <name> --role <role>...` | The user's, with a typed yes (`extension.install`) after the lines of [the approve step](#one-way-in-draft-check-approve-place). Checks the draft, copies it into every distinct skill folder the set-up hosts read, and records one row: kind `skill`, source `<url>#<path>@<sha>`, attachments the roles, `commit`, `sha256` and `copies`. The adapter writes the roles' agent files. |
| Keep out of git | (part of install and restore) | The folder of each copy the record holds, one an earlier build placed included, is added to `.git/info/exclude`, so it stays on the machine and is never committed. A project skill's copies, written in the project, are committed instead. |
| Restore | `tmb skill restore` | Asks no yes. Copies each installed skill into each host's skill folder that lacks it, from a copy that still has the recorded sha256, adds it to `copies` and rewrites the agent files. A skill broken only because its file was missing is installed again. A folder with other files, or without its `SKILL.md`, is left and named with what settles it. A skill with no recorded hash or no such copy is named with what settles it: for a published skill, whose commit does not hold the fitted files, making the draft again. |
| Remove | `tmb skill remove <name>` | The user's, with a typed yes (`extension.remove`) after lines naming each folder and the hosts that read it. Deletes every unedited copy in `copies` (and its line in `.git/info/exclude` for a published skill), keeps and names any edited copy or unheld folder with how to delete it, and marks the row removed. When a folder or one of its parents changed since those lines, it deletes nothing. The row of an older build names no `copies`: with a hash, its one folder is the one that has the approved files, or the only one there, and an edited one is kept; with no hash, its folder is the only one there, or the first set-up host's when several hold the same files, and is deleted as it is, which the lines say. When several are there and that does not tell which is the skill's, none is held and all are kept; the install's refusal, `tmb doctor` and `tmb skill restore` say to move away each one that is not the skill. |

- **Example 1.** The user vets `https://github.com/acme/skills` at `--path pdf-forms --ref v1.2`. The report names commit `3f9c2e1…`, three files and `allowed-tools: Read Bash`. The planner runs the draft command it printed and fits the draft; the user runs `tmb skill install pdf-forms --role worker`. The worker's agent file lists `pdf-forms`, and `git status` shows nothing new.
- **Example 2.** `tmb skill list` shows the skill with its source, so a published skill and a project skill are told apart.
- **Edge case 1.** The fetch fails, or the commit is not in the repository. Nothing is copied and nothing is recorded; the command names the git error.
- **Edge case 2.** The folder holds no `SKILL.md`, its name is not a valid skill name, or it carries tmb's mark. The vet and the draft refuse it.
- **Edge case 3.** A project skill already holds the name, or a published skill from another source does. A name is one folder, so the install is refused and names the holder.
- **Edge case 4.** The copy lands but writing an agent file fails. As for a project skill, the skill stays recorded; the command names the failed write and says `tmb init` writes the agent files again.
- **Edge case 5.** The user runs install again with other roles, by the skill's name alone. The roles are replaced, and a host's folder that lacks the skill gets it; nothing is fetched. A copy edited since is what the user then approves, as for a project skill. To change the files in one place instead, `tmb skill draft <name>` makes a draft that keeps the source.
- **Edge case 6.** `--commit` is a short sha. It is refused: a draft names the full commit the vet printed.
- **Edge case 7.** The skill's folder holds a symbolic link, or the `--path` is a link or goes through one. The vet and the draft refuse it, so nothing outside the folder is copied; the install refuses a link in a draft too.
- **Edge case 8.** One of the hosts' skill folders already has a folder of that name that no row holds and whose files are not the approved ones, or the project is not a git repository. The install is refused: it overwrites nothing, and it cannot keep the folder out of git.

### The record is checked against the disk

At each session start and in `tmb doctor`, the `extensions` rows are checked against what is on disk. A session start marks an installed project or published skill broken only when no set-up host's folder holds its `SKILL.md`; when only some lack it (such as after adding a host), it marks nothing and names the skills with `tmb skill restore`. A folder that is there without its `SKILL.md` gets the same step from the session start, `tmb doctor` and `tmb skill restore`: move it away and restore it, or, with no other approved copy, make the draft again or put the file back. `tmb doctor`, and so the session start's doctor line, names every broken row with its detail, each missing copy with `tmb skill restore`, each copy whose files are not the approved ones with the `tmb skill install` by which the user approves the edit (or, for a published copy, the restore or the draft command that puts the approved files back), each folder of an installed skill the record does not hold with the move and the restore, and each file the record does not hold, with what settles it. Unlike the rest of this section, this check ships for project skills, published skills and agent files; it reads host plugins and tool servers once those ship (trustmybot/tmb#112).

- **Example 1.** An install left an entry recorded as broken. `tmb doctor` names it, and a session start counts it once the checks after an earlier one found it.
- **Example 2.** The project already has a capability tmb does not track yet: a local skill with no tmb mark, or an agent file tmb did not write and no created role names. `tmb doctor` names it, and no work is routed to it until the user installs it ([the rule](#nothing-is-written-without-the-users-approval)). A published skill's folder is one the record holds, so it is not named; nor is a draft, which waits in `.tmb/skills`. A folder named as a skill tmb ships is named under `host files` instead, with how to take tmb's version or keep yours. Planned (trustmybot/tmb#112): an enabled host plugin or a configured tool server.

### Teardown

Acquisition must be reversible. In one transaction, an uninstall reverses each recorded attachment, removes the artifact through the host's own uninstall path, and records the removal. It is idempotent.

- **The planner proposes; the user runs it.** The user runs `tmb skill remove` on a terminal with a typed yes, the action `extension.remove` ([the rule](#nothing-is-written-without-the-users-approval)).
- **Example 1.** Uninstalling a standalone skill removes its file and its name from every role it was attached to.
- **Example 2.** An open task depends on the published extension. The planner says so before removing it.
- **Edge case.** Teardown fails. The entry stays, marked broken, and the result says so instead of claiming a clean removal.

## Created agents

**The planner creates a role, and the role becomes a real agent of the host.** A role is data in the record: a name, a purpose, a prompt and its permissions, with who created it ([PERMISSIONS.md](../architecture/PERMISSIONS.md#4-roles-are-data)). The adapter writes the agent's file, and later sessions start it like a worker. Its tool calls are checked against its permissions, and its work passes the same gates ([ROLES.md](../architecture/ROLES.md#agents-a-project-creates)).

```mermaid
flowchart TD
    A["The planner needs a role tmb does not ship"] --> B{"Name allowed?"}
    B -- "one of tmb's own, as planner, bro, worker or reviewer" --> X["Refused"]
    B -- "the project already has it" --> Y["Refused: change its permissions, or delete it first"]
    B -- new --> C{"Each permission one the planner holds and may grant?"}
    C -- no --> X
    C -- yes --> W["Role recorded: its purpose, prompt, permissions and who created it"]
    W --> P["The adapter writes its agent file"]
    P --> R["Later sessions start it"]
    W -. "deleted later" .-> D["Its grants are revoked, its file removed, and its skills detached"]
```

- **Example 1.** The planner creates `designer` with a prompt and the permission `task.close`. tmb records it, the adapter writes `designer`'s agent file, and the planner starts it on a task.
- **Example 2.** The name is planner, bro, worker or reviewer. The create is refused: a project agent with that name would shadow the workflow backbone.
- **Example 3.** The planner gives `designer` a permission it may not grant, such as `review.record`, which it holds for its ruling on a [panel review](3_WORKFLOW.md#panel-review) only. The create is refused; the user grants such a permission with `tmb role grant`.
- **Edge case 1.** The project already has an agent file of that name that tmb did not write. Setup leaves it alone and says so ([ENGINE.md](../architecture/ENGINE.md#a-file-tmb-wrote-at-an-update)).
- **Edge case 2.** The role is deleted while skills are attached to it. Each skill loses the role from its attachments; a skill left on no role stays installed until the user removes it.
- **Where.** The create signs the agent's `extensions` row, with the planner as author; the delete marks it removed ([TRAJECTORY.md](../architecture/TRAJECTORY.md#extensions)).

| Rule | What it means |
|---|---|
| **The prompt is the planner's draft** | There is no per-role template; the planner writes who the agent is, what it does, its boundaries and how it reports |
| **A backbone role is never copied** | Attaching a skill or a published extension to the worker or the reviewer extends that role's lists; the adapter writes the result |
| **The agent's files stay local** | They stay in this checkout, and the record writes them again at every setup |
| **tmb never touches an agent file it did not write** | Setup leaves such a file alone and says so, and replaces only its own while nobody edited it |

## Consultants

Flow 4.2. A consultant is one kind of created agent: it advises, and never decides or writes workflow state ([ROLES.md](../architecture/ROLES.md)).

```mermaid
flowchart TD
    A["User asks for a second opinion"] --> C{"Consultant exists?"}
    C -- yes --> S["The host starts the consultant on the question"]
    C -- no --> F["The planner creates it as a created agent"]
    F --> S
    S --> R["Analysis recorded on the issue as a note"]
    R --> B["The planner reports; the user decides"]
```

- **Example 1.** A consultant exists. The host starts it on the question, its analysis is recorded on the issue, the planner reports and the user decides.
- **Example 2.** No consultant exists. The planner creates one as a created agent, then starts it on the question.
- **Edge case.** The create is refused, as for a name tmb keeps. The planner answers the question itself and says so.

**A consultant holds no workflow state.** Its run and its analysis are recorded; it starts no task, closes none, records no verdict and records no decision. It writes its analysis as a note on the issue.

**The engine marks a consultant, never its text.** The planner creates it with `team_role_create`'s `consultant` flag, and tmb writes the mark into the agent's `extensions` row, which only tmb writes ([TRAJECTORY.md](../architecture/TRAJECTORY.md#extensions)). The engine reads that row: a consultant's task, status, verdict and decision writes are refused, and no change grants it those actions. A prompt that calls itself a consultant changes nothing.

**The planner judges when a question fits a consultant.** tmb's hooks serve gates, so nothing injects a routing hint on each prompt.
