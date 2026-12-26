# The host adapter

How tmb fits a host, the program that runs the agents: Claude Code, Codex or Antigravity (driven through its `agy` command line), each alone in a project, or one host's planner with another host's worker or reviewer ([A worker or reviewer on another host](#a-worker-or-reviewer-on-another-host)). Antigravity's rows below rest on real runs of agy 1.6.1 and on Antigravity's own docs. The page says what the adapter does, how subagents start, how a session learns its role, and what the host can deny. tmb is a program of its own, and the host is wired to it. The engine, with its gates and what it writes, is in [ENGINE.md](ENGINE.md).

```mermaid
flowchart LR
    H["User"] --> P
    subgraph Host["Host, under the user's own login"]
        P["Planner: the main agent"]
        W["Workers: subagents"]
        R["Reviewer: a subagent"]
        P -- starts --> W
        P -- starts --> R
    end
    subgraph tmb
        A["Host adapter"]
        E["Engine: every rule, every decision recorded"]
        A <--> E
    end
    P -- tools --> A
    W -- tools --> A
    R -- tools --> A
    Host -- "a few hooks: may this run?" --> A
    A -- "allow, or deny with the reason" --> Host
    GH["git's pre-push hook"] --> E
```

The words host, engine, host adapter and gate are in [the glossary](README.md#glossary).

## The engine never names a host

**The engine knows nothing about the host. Everything the host needs is in its adapter.**

- **Example 1: every rule is in the engine.** Each rule is written once, against tmb's own events. A host hook and git's hook only raise an event.
- **Example 2: hooks are for gates.** tmb gates the outcome and does not watch each step an agent takes. A host hook is wired only where a gate needs one, and git's own hook is used wherever git has one.
- **Example 3: tmb leaves the rest to the host.** tmb decides no start of an agent, runs no model, and starts and schedules no session. It only carries messages between planner sessions, on any host, that a person or the host started: notices, requests and claims, told at a session's start and before its next turn ([COMMUNICATION.md](COMMUNICATION.md)). It runs a host's own command in four cases, all under the user's login but for a role [on the user's own API key](#a-role-on-the-users-own-api-key): `skill_eval`, the host's eval command; the host's list of its open sessions, for [the names they show](#the-names-a-hosts-sessions-show); the host's command that [wakes an idle session](#waking-a-hosts-idle-session); and `tmb role start`, one run of a role on another host, when the planner runs it ([A worker or reviewer on another host](#a-worker-or-reviewer-on-another-host)). The host does that better. tmb ships what the host lacks: one record, one code graph, and one workflow with the gate that enforces it.
- **Edge case.** An adapter grows a rule of its own. That is a defect.

## What an adapter provides

**The adapter works with the host's building blocks: a tool server, role and skill files, and events.** Its parts:

| Part | What it does |
|---|---|
| Detect | Finds the host's program on the machine. |
| Set up | Registers tmb's tool server with the host, writes the roles and the skills in the host's format, and wires the host's events to the engine. When the user runs init in a project; [Codex's tool server and events](#where-codex-finds-the-tool-server-and-the-hooks) are one entry for all projects. |
| Share folders | Hands the host the project's shared folders, so every worktree the host makes links them from the main folder ([CONFIG.md](CONFIG.md#shared-folders-are-linked-not-installed)). Claude Code takes them as its own worktree-link setting, beside the user's own entries. The engine gives only the list and names no host key. |
| Name what is left | Lists the steps only the user can take, such as trusting the project, and any wiring that is missing. |
| Translate events | Turns a host event into the engine's neutral question, and the engine's allow or deny into the host's answer. |
| Ask the user | Shows the questions of a command's [plan](COMMAND_PLAN.md) with the host's own question UI and hands back the answers ([Questions reach the user the host's way](#questions-reach-the-user-the-hosts-way)). |
| Recommend models | Names the host's models and efforts, the pair it recommends for each role, and, where the host has a verified way, how a start names another ([Each role runs on its own model](#each-role-runs-on-its-own-model)). |
| Report limits | Says what the host cannot do, such as deny a tool call or set a model per role. The adapter states its limits. The engine reads two: how much text a session start may carry, and it cuts the project's state to fit; and whether the host tells a planner its news at its start only, as Antigravity does, and it [offers what comes later to other sessions](COMMUNICATION.md#4-the-first-rule-that-matches-picks-who-hears). |
| Session listener | Names the host's hooks that start, renew and stop the syncer's listener, and how long its lease lasts ([Session listener](#the-session-listener-follows-the-hosts-session)). The engine holds no default: a host whose adapter names none gets no listener. |
| Restart the host | Says how the user restarts the host, for a session whose tool server cannot move to a new build by itself. |
| Reload tool definitions | Says what loads a tool's full new definition in a running session, for the line of a session's move ([Hot update](../flows/1_INSTALL.md#hot-update)); a host with no such way names a new session. |
| Name the session | Says where the tool server finds the host's own id for the session that calls it ([The tool server learns its session the host's way](#the-tool-server-learns-its-session-the-hosts-way)). |
| Continue a role | Says how the host goes on with a session that ended to wait for an answer; Claude Code only for now ([A role that asks a question](#a-role-that-asks-a-question)). |
| Last activity | Says when a subagent, or a whole session, last did something, or that it cannot tell ([When an agent last did something](#when-an-agent-last-did-something)). |
| Remove | Undoes exactly what setup added. |

The roles, skills and rules themselves are written once, in no host's format ([the prompt guide](../prompt-engineering/PROMPT_ENGINEERING.md#7-word-every-line)). The adapter also writes a skill's reference files and names them in the skill's marked main file, the only proof it has that they are tmb's: any other file in the skill's folder is the user's and stays. Every role gets the shared rules at its start.

| Host | Support | Tools | Roles | Skills |
|---|---|---|---|---|
| Claude Code, command line and desktop app | Supported | Tool server from the user's private config for the repo, or a workspace folder's `.mcp.json` ([Where Claude Code finds the tool server](#where-claude-code-finds-the-tool-server)) | Agent files in the project's `.claude/agents/<role>.md` | `.claude/skills/<name>/SKILL.md` in the project |
| Codex, command line | Supported, alone in a project | Tool server from the user's own Codex `config.toml`, one entry for all projects, pre-approved ([Where Codex finds the tool server and the hooks](#where-codex-finds-the-tool-server-and-the-hooks)) | Agent files in the project's `.codex/agents/<role>.toml`, with `name`, `description` and the prompt as `developer_instructions`, and `model` and `model_reasoning_effort` only for a role on a Codex model or on one with a Codex counterpart. The adapter lists two Codex models, `gpt-6.2-sol` and `gpt-6-luna`, and maps the shipped headers' `opus` to `gpt-6.2-sol`. The sandbox, approvals and tool servers come from the parent session, so the pre-tool hook denies Codex's file-edit tool, `apply_patch`, to a role with no `edit-files`; shell commands are left to Codex's own sandbox | `.agents/skills/<name>/SKILL.md` in the project, in the same format as Claude Code's |
| Antigravity, `agy` command line | Supported, alone in a project | Tool server from the project's `.agents/mcp_config.json` (`mcpServers.tmb`, with `command`, `args`, `cwd` and `timeoutSeconds`). `cwd` is the absolute project folder: `tmb mcp` finds its project from the working folder, and the Antigravity app starts a server in `/` without it, while headless `agy` starts it in the project. `timeoutSeconds` defaults to 3600 (1 hour), because Antigravity ends an MCP tool call after 3 minutes without it and a worker's `task_close` runs checks that may each take 10 minutes; a numeric `timeoutSeconds` already on the entry is kept as the user's. The next init, or the refresh after a tmb version change, corrects a missing or stale `cwd` and adds `timeoutSeconds` when absent or not a number | Agent files in the project's `.agents/agents/<role>.md`: frontmatter `name`, `description`, `model`, `subagent: true`, `mainAgent: true` and `tools`, the prompt as the body, and for a role with `run-commands` an `## On agy` note after the prompt: agy's terminal sandbox refused `bun test` and writes under `.git` (`git add`, `git commit`) in a task worktree on agy 1.6.1, so the note tells the role to re-run a command the sandbox refused with `BypassSandbox: true`, as agy's own guidance says, and never by default. `mainAgent: true` lets `agy --agent <role>` run the role as a main agent, which agy 1.6.2 refuses as an unknown agent without it; agy's own UI then offers tmb's roles as main agents too. `model` takes `inherit`, `flash` or `pro`, and the adapter maps the shipped headers' `opus` and every `gemini-4-neon` id to `pro` there, as no word stands for `gemini-4-neon`, which [tmb's own command](#a-worker-or-reviewer-on-another-host) names. `tools` is always written, because agy gives an agent file without one only a small read-only default set: it lists agy's built-in tools for the role's capabilities, `read-files` as `read_file`, `edit-files` as `edit_file` and `write_file`, `run-commands` as `run_command` and `manage_task`, and only those names, as agy may hang a subagent on an unknown one. A role with none of them gets `read_file`. tmb's tools need no entry, as agy keeps `call_mcp_tool` and `send_message` beside any list. The pre-tool hook also denies `edit_file` and `write_file` to a role with no `edit-files`, as Codex's denies `apply_patch` | `.agents/skills/<name>/SKILL.md` in the project, the same folder and format as Codex's |

### The names a host's sessions show

**An adapter may give the names its host's open sessions show, each by the host's own id for the session.** tmb asks only when a name is needed: `session_message` when it lists the sessions, looks one up or first needs its own address, and `tmb session list`. A failure of any kind means no names, and a session with none gets its address from the host's id. tmb keeps the last name in the record beside the session's address, which never follows it ([COMMUNICATION.md](COMMUNICATION.md#3-every-session-has-a-name)).

- **Claude Code.** `claude agents --json`, with a limit of 3 seconds. The input of its session start and prompt hooks may carry the session's title too, which costs no command.
- **Codex and Antigravity.** Neither gives names yet, so their sessions are `codex`, `codex-2` and so on until the user renames one with `tmb session rename`.

### Waking a host's idle session

**An adapter may start a turn in an open session of its host, named by the host's own id for it.** `session_message` asks for it when a message wakes that session, and the dashboard's server when the user sends a message to every session. Neither waits, and a failure of any kind starts none ([who is woken, and when](COMMUNICATION.md#7-a-message-is-saved-first-then-delivered)).

- **Codex.** `codex queue`, with one fixed line that holds nothing of the message.
- **Claude Code.** It needs no command: it watches a file of the session's own, which its session start names.
- **Antigravity.** None yet.

## Where Claude Code finds the tool server

**In a git repo, tmb's tool server is the user's private entry, never in a file the repo may commit. Setup changes that entry only by running `claude`.** A running Claude Code rewrites the file that holds it, so a write of tmb's own could lose the user's data.

| The project's home folder | Where tmb's entry is | How setup writes it |
|---|---|---|
| In a git work tree | `projects[<top folder of the main checkout>].mcpServers.tmb` in `.claude.json`, which is in the folder `CLAUDE_CONFIG_DIR` names, else in the user's home folder. Claude Code calls this local scope | `claude mcp add -s local tmb -- <command> <args>`; a changed entry is removed first with `claude mcp remove -s local tmb`, and put back if the add fails |
| In no git work tree: a workspace folder that holds repos | `mcpServers.tmb` in the folder's own `.mcp.json`, enabled by `enabledMcpjsonServers` in `.claude/settings.local.json` | tmb writes both files. They are in nobody's repo, and Claude Code finds `.mcp.json` from the repos inside, which it does not do for a private entry |

- **Example 1.** A session starts in a subfolder or a linked worktree of the repo. Claude Code finds the main checkout's private entry, so tmb's tools are there.
- **Example 2.** An earlier tmb put its entry in the repo's `.mcp.json`. The next init, or the refresh after an update, adds the private entry, then takes the old one out of `.mcp.json` and `enabledMcpjsonServers`. The file is deleted if tmb made it and nothing else is left; if what is left says what git holds, git's own bytes go back, so `git status` shows no change.
- **Edge case 1.** The `.mcp.json` git holds has a tmb entry itself. Setup leaves it and its enabled line alone and says so: the private entry wins over it.
- **Edge case 2.** `claude` is missing or fails. Setup stops, naming the command and its output, and leaves `.mcp.json` as it was, so a project set up there keeps working.
- **Edge case 3.** A repo sits inside a home folder that is itself a git repo. A session started in the inner repo does not find the home's private entry; start it in the home folder.

## Where Codex finds the tool server and the hooks

**tmb wires Codex once, in the user's own Codex folder, for all projects. No file of the repo holds any of it.** Codex has no private place for one project. In a folder with no tmb project tmb says nothing, so one entry can serve every project. The folder is the one `CODEX_HOME` names, else `~/.codex`.

| File in the Codex folder | What is tmb's |
|---|---|
| `config.toml` | The table `[mcp_servers.tmb]`. It names no `cwd`, as Codex starts the server in the session's folder |
| `hooks.json` | The hooks that run `tmb hook --host codex --shared <event>`. The word `--shared` tells them from the hooks in a project's own file |
| `tmb-projects.json` | The whole file: the list of the projects that use the entry, by resolved path |

tmb changes only its own part: every other byte of `config.toml`, every other hook and each file's mode stay. It writes each file whole, in one step, because Codex rewrites `config.toml` itself. It never runs `codex mcp add`, which drops keys it does not know.

- **Example 1.** `tmb init` in a second project adds it to the list and changes nothing else. `tmb remove` there takes it off the list and says that the entry stays, naming the projects that use it. The last project's `tmb remove` takes the entry, the hooks and the list out; a listed project whose record is gone does not count.
- **Example 2.** An earlier tmb wired the project's own `.codex/config.toml` and `.codex/hooks.json`. The next `tmb init` wires the user's folder, then takes tmb's part out of those two files: from then on the shared hooks act there. A file is deleted if tmb made it and nothing else is left, and git's own bytes go back if what is left says what git holds.
- **Example 3.** The refresh after an update runs in that project before any init. It refreshes the project's own files and moves nothing: Codex does not run a new hook until the user reviews it, so moved hooks would leave tmb's gates off with no word. Until init, [the project's own hooks act and the shared ones stay silent](#until-a-project-is-moved-its-own-hooks-act).
- **Edge case 1.** The entry runs another tmb program, such as `tmb-dev`. Init replaces it and names both programs in one line: one entry runs one program, for every project on it. The refresh after an update never does: it leaves an entry of another program as it is ([ENGINE.md](ENGINE.md#one-program-one-build-one-engine)).
- **Edge case 2.** A file there cannot be parsed. Init, remove and uninstall stop, name the file, and write nothing to it.

### Until a project is moved, its own hooks act

**Codex runs the matching hooks of every file it reads. So a shared hook says and records nothing where a project's own hooks file still wires tmb's hooks, and each event is answered once.** It looks before it writes to the record or starts the session listener. It looks per project, not per event: one tmb hook without `--shared` in the project's file is enough. The tool server needs no such rule, as a project's entry replaces the shared one of the same name.

It looks in the `.codex/hooks.json` files Codex reads for the session: those from the repo's top folder down to the session's folder, or only the session's folder when it is in no repo. In a linked worktree Codex reads the main checkout's files instead, as real runs of codex-cli 0.179.0 showed: at each of those levels where the worktree has a `.codex` folder, even an empty one, it reads the main checkout's `.codex/hooks.json` at the same path. It never reads the worktree's own, and at a level with no `.codex` folder it reads neither. A session [tmb started](#a-worker-or-reviewer-on-another-host) in a worktree under the project folder also reads the project folder's own file, as its command names tmb's folder as the mark of Codex's project root; the hook knows such a session by the variables of its start, and takes them as that only in the session that owns the start: the one that claimed the start's run, or, while no session has claimed it, one that claimed no other run, for a start line the record holds. To a hook of any other session, and to one whose input names no session, the variables are absent.

- **Example 1.** Project A is moved, project B is not. A session starts in B, and Codex runs both hook lines. B's own line gives the planner its text, and the shared one ends silently. After `tmb init` in B, the shared line alone gives it.
- **Example 2.** The planner spawns a worker in B. The gate judges the spawn once and opens one run.
- **Edge case 1.** The user starts a session in a linked worktree of project B, and the worktree has no `.codex` folder. Codex does not read B's own hooks there, so the shared ones act. In a worker `tmb role start` runs in that worktree, Codex reads B's own hooks, so the shared ones stay silent.
- **Edge case 2.** The worktree's branch still commits tmb's old hooks, and the main checkout has none. Codex never reads the worktree's copy, so the shared hooks act.
- **Edge case 3.** The project's hooks file cannot be read as JSON. It wires nothing tmb can tell, so the shared hooks act.
- **Edge case 4.** `tmb init` moves a project while a Codex session runs in it. Codex may hold the hooks it read at its start, so restart that session.
- **Edge case 5.** A commit brings tmb's old hooks back into a moved project's own `.codex/hooks.json`, as a merge of an older branch can. The shared hooks go silent there, and Codex runs no hook the user has not reviewed, so no gate acts until they review those hooks in Codex or run `tmb init` again.
- **Edge case 6.** A worker that `tmb role start` runs in a worktree of B starts a plain `codex` itself. That Codex inherits the variables of the start but not the worker's command, and its session did not claim the worker's run, so the variables are absent to its hooks and only the files Codex reads by itself count. Where the worktree has no `.codex` folder, it reads none of B's own hooks, so the shared hooks act for it. Where the worktree has one and the main checkout's file wires tmb's hooks, Codex reads those, so they act and the shared hooks stay silent.

## The tool server learns its session the host's way

**Every record names the session that made it, so the tool server needs the host's own session id. The adapter says where the host puts it: in the server's environment, or in each tool call's metadata.**

| Host | Where the session id is | When the server knows it |
|---|---|---|
| Claude Code | The server process's environment | At its start |
| Codex | Each tool call's metadata: `sessionId`, with the turn and the model beside it | At the first call |
| Antigravity | Each tool call's metadata: `antigravity.google/root_conversation_id`, the main agent's conversation, beside `antigravity.google/conversation_id` and `antigravity.google/parent_conversation_id`; a subagent's call names its own conversation and the same root | At the first call |

The tool server's front also writes the session into its own lease: at its start when the environment names one, or when a tool call arrives whose metadata names a session id this front has not written yet (so later calls of the same session write nothing). Before its first named call, such a lease names no session.

- **Example 1.** Claude Code starts tmb's tool server for a session. The adapter reads the session id from the environment, and every call is recorded under it.
- **Example 2.** Codex starts tmb's tool server with no session in its environment. The first tool call carries the session id in its metadata. The adapter reads it there, and that call and each later one are recorded under it.
- **Example 3.** Antigravity starts tmb's tool server with no session in its environment; its lease names none until the first tool call arrives. That call's metadata names the root conversation, the front adds it to the lease once, and the dashboard reads that session as live by its connection.
- **Example 4.** The user clears a Claude Code conversation. The tool server runs on with the id of its start, which now stands for [the session that carries that one on](COMMUNICATION.md#3-every-session-has-a-name). The adapter tells the engine that the one session ended, and the other started, by a clear.
- **Edge case 1.** A host gives the id in neither place. The adapter names no source, and tmb cannot tie a call to a session of the host.
- **Edge case 2.** A call's metadata names another session than the one before it, on the same server. The server records each call under the id that call carries, and the front adds each session to the server's lease and keeps every one until the server ends; a closed conversation on a server still running therefore reads as live.

## What a host needs before its first session

**Some hosts run a project's tool server and hooks only after the user allowed them. Setup writes what it can, and names the rest as the user's steps.**

| Host | What setup writes | What is left to the user |
|---|---|---|
| Claude Code | [The tool server](#where-claude-code-finds-the-tool-server), and the hooks in the project's `.claude/settings.local.json` | Trusting the project, when the host asks |
| Codex | [The tool server and the hooks](#where-codex-finds-the-tool-server-and-the-hooks) in the user's Codex folder, the server marked so its tools need no approval per call | Trusting the project's path; adding `[sandbox_workspace_write] writable_roots` for the `objects`, `refs`, `logs` and `worktrees` folders under the git common dir, as absolute paths, to the user's `config.toml`, or to the `writable_roots` list already there; and reviewing tmb's hooks, once per machine and again when they change. Codex keeps trust per path, so each worktree is a new path for a session the user starts there; a role `tmb role start` runs in a worktree under the project folder needs the project folder's trust alone, as a real run of codex-cli 0.179.0 showed. Codex's sandbox keeps `.git` read-only, and a linked worktree's commits write under the main repository's git dir, so without those roots a worker cannot commit. tmb names the lines and never writes them: loosening the sandbox is the user's call |
| Antigravity | The tool server in `.agents/mcp_config.json`; the hooks in `.agents/hooks.json`, under the key `tmb` | Allowing tmb's tools: the rule `mcp(tmb/*)` under `permissions.allow` in agy's user settings, `~/.gemini/antigravity-cli/settings.json`, or in a run's `--settings`, which the command of a run tmb starts carries, so such a run needs no rule of the user's. agy reads no project file for permissions: a rule in the project's `.agents/settings.json` or `.gemini/settings.json` is ignored, and a hook's allow does not approve a tool server's call. Without the rule an interactive session asks the user at each call, and a headless run started by hand (`agy -p`) denies the call. tmb names the rule and never writes it to a file: the user's settings are the user's |

- **Example.** `tmb init` runs in a project with Codex installed. It wires the user's Codex folder and prints three steps: trust this folder in Codex, add the sandbox lines it names, and review tmb's hooks there. A config that already lets the folders be written gets no sandbox step.
- **Edge case 1.** Codex runs with no one to ask, as a worker does. A tool that needs approval is cancelled there, which is why setup marks tmb's server as approved: without it no headless agent can call a tmb tool.
- **Edge case 2.** agy runs headless with no allow rule for a call it would ask about, one of tmb's tools or a command. It denies the call, names it in the run's `denied_actions` and ends the run with no answer. A run tmb starts carries the rules its role needs. If agy still refuses an action and its output names it, the run's stop detail does too. The gates still hold, as they come from hooks, not from tmb's tools.
- **Edge case 3.** The user has not reviewed tmb's hooks in Codex, or in a project still wired in its own files has not trusted the project. Codex runs no hook of tmb's, so no gate is asked. The close and the push still check every change.

## The session listener follows the host's session

**The adapter decides how the syncer's listener lives and dies with the host's sessions. The engine only does what the hook's event says.** The listener waits for the remote's pull request events, and reads new issue and pull request comments every 2 minutes, while a session is open ([COMMUNICATION.md](COMMUNICATION.md#when-the-syncer-runs), [PRINCIPLES.md](PRINCIPLES.md#9-gate-the-outcome-never-babysit)). The adapter names four things: the hooks that start it, the hooks that renew its lease, the hooks that stop it, and how long the lease lasts. `tmb hook` looks the hook's name up in the adapter's lists and passes on its lease. The engine keeps no hook list and no lease of its own.

| Host | Starts | Renews | Stops | Lease |
|---|---|---|---|---|
| Claude Code | SessionStart | UserPromptSubmit, PreToolUse, SubagentStop | SessionEnd, once no other session of the project is open | 30 minutes, kept in the adapter: Claude Code has no session timeout setting a hook can read |
| Codex | SessionStart | UserPromptSubmit, PreToolUse | SessionEnd, once no other session of the project is open | 30 minutes, kept in the adapter |
| Antigravity | SessionStart of the main agent | PreToolUse | None: agy has no session end event, and its Stop ends a turn, not the session, so the lease runs out. A Stop with nothing left running ends the [session's row](#where-a-runs-model-effort-and-usage-come-from), and the next PreToolUse makes it active again, so a renew is never refused in a session that goes on | 30 minutes, kept in the adapter |

- **Example 1.** The user types a prompt 20 minutes into a session. The prompt's hook renews the lease, so the listener stays.
- **Example 2.** A listener's lease ran out while the planner waited on a long run. The run's SubagentStop hook comes from an open session, so it starts a new listener. A renew only restarts a listener from a hook of an open session, and never after the listener's stream failed, such as with no gh: then only a start hook tries again.
- **Example 3.** Two sessions are open in one project, and one ends. Its SessionEnd hook finds the other session still open, so the listener keeps running.
- **Edge case.** A host whose adapter names no listener hooks. No listener ever runs there, and the syncer polls only.

## The planner starts every subagent

**The planner, the host's main agent, starts and manages every subagent: tmb's worker and reviewer, and any agent the project adds.** tmb does not start the host's models, apart from `skill_eval`'s run of the host's eval command, and never reads, stores or passes on a login.

| Step | Who |
|---|---|
| Decide that a task needs a worker | Planner |
| Prepare the task's branch, a worktree and the brief | Engine |
| Start the worker as a subagent, in a folder of its own | Planner (the host) |
| Check that the start is allowed: the task is open, its worktree is ready | Engine, asked by the adapter |
| Make the worker's folder the task's worktree, when the worker first reads its brief | Engine |
| Do the work, reading the brief and the code graph through tmb's tools | Worker |
| Run the checks, record the result, close or refuse, and report what changed outside the task | Engine |

- **Example 1.** One task needs a worker. The planner asks the engine to start the task, then starts the worker as a subagent. The worker reads its brief through tmb's tools.
- **Example 2.** Several workers at once. That is the host's parallel subagents plus git: each worker has its own task, branch and worktree ([ROLES.md](ROLES.md#parallel-sessions)).
- **Edge case.** The planner starts a worker whose task is not open or whose worktree is not ready. The engine denies the start.

Why this way:

- **It runs on the user's subscription.** The work is ordinary use of the host by its own user. Anthropic's terms do not allow a third-party program to route requests through a user's subscription login, so a design where tmb starts Claude itself would need an API key.
- **It uses what the host already does well:** parallel subagents, a model and effort per role, isolation in worktrees that link the project's shared folders, and permission prompts shown to the user.
- **It works wherever the host runs.** Claude Code fires the same events in its command line and in its desktop app. Planned: tmb's own desktop program (trustmybot/tmb#79).

## A worker or reviewer on another host

**The planner runs one tmb command in its own shell; tmb starts the other host for that role, and records that host's main session, and what the host reports of it, as the run (trustmybot/tmb#802).** Another mix is a host set up as the project's reviewer ([CONFIG.md](CONFIG.md#host_roles)).

The rule of [the section above](#the-planner-starts-every-subagent) stays: the planner decides every start, and tmb handles no login. The other host runs under its own user's login, like any command the planner runs.

| Step | Who |
|---|---|
| Name the host that runs each role, once: the `role_hosts` setting, such as `worker = "codex"`, or `--host <id>` on `tmb role start` for one start alone. Unset, each role is the planner's own subagent unless its pair in `role_models` names a server or the API's billing, when `tmb role start` runs it ([A role on a local model](#a-role-on-a-local-model), [A role on the user's own API key](#a-role-on-the-users-own-api-key)) | The user; the planner sets `role_hosts` or passes `--host` only when the user asks |
| Prepare the task's branch, worktree and brief. When the role's host is not the planner's, the brief carries the tmb command to run instead of the subagent start | Engine |
| Run that command in the folder the brief names, in the background, and wait for it to exit: the task's worktree for a worker, the review folder for a reviewer | Planner |
| Start the host's own run of one prompt in that folder, with its stdin its prompt or nothing and the start line in its environment: `task_id=<id>` for a worker, `feature=<name>` for a reviewer, `agent=<role>` for a created role | `tmb role start`, with the command the host's adapter builds |
| Claim the task at the session's start, from that line | The started host's session start hook |
| Check the claim and open the run | Engine, asked by that host's adapter |
| Do the work and close the task, or record the verdict, through tmb's tools | That main agent |
| End the run at each stop of the session's turn, and reopen it at the session's next prompt or tool call | Engine, asked by that host's adapter |
| Read the host's output to its end, store what it reports on the run, print the final answer and exit with the host's exit code | `tmb role start`, through the adapter's reader |

**The planner's command is `tmb role start <role> <start line>`**, with `--host <id>` to name a host for that start alone and `--review standard` or `--review deep` for the reviewer. It is whole as the brief gives it when `role_hosts` names the host: the review is [the branch's strategy](../flows/3_WORKFLOW.md#feature-branch-review), the stricter of its tasks' picks and the one the planner last opened. When the user asks for another host for one start and not the whole project, the planner passes `--host <id>` for that role instead of changing `role_hosts`; `--host` wins over `role_hosts` for that start alone, writes no setting, and is checked against the hosts the project is set up for before anything starts. A reviewer of a [panel review](../flows/3_WORKFLOW.md#panel-review) still needs `--review panel --host <id>`, on a host the panel names, whatever `role_hosts` says. tmb reads the host from `--host` or `role_hosts` and the folder from the record when it runs, and refuses, before any host starts, work that takes no start now: a task that is not in progress, a branch with no review worktree, a host the project is not set up for, or a role that neither `--host` nor `role_hosts` names a host for. For a role the project created, what the agent is to do comes after the start line, as further arguments: tmb joins them with spaces and puts them on the lines after the start line. A lone `-` among them stands for what standard input holds, on a line of its own in the place the `-` stands. So the command holds no line break and no `\n`: `tmb role start counter agent=counter Count the lines of lines.txt.` A start line with the instructions after a line break in that same argument still works. With no `-`, standard input is never read: a planner's shell may leave a pipe open there, and a start that read it would wait the pipe out. Nor is it read for a worker or the reviewer, whose brief holds their work and whose start takes nothing after the start line, a `-` included. A first line that is not the role's start line is refused with what was given and the forms a start line takes. The `startOn` of `team_role_list` ends at `agent=<name>` and says where the instructions go in its `instructions`, as `tmb role start --help` does.

**One start may name its own model.** With no `--server`, `--model <model>` and `--effort <effort>` name a model of the host's own and an effort for that start alone, a panel review's included, in place of the role's [`role_models`](CONFIG.md#role_models) pair on that host. They write no setting, so the next start runs on `role_models` again. With `--server` they name a [local model](#a-role-on-a-local-model).

- **Either may be given alone.** `--model` alone runs at the role's stored effort where the host's command gives that model one, else at the host's own. `--effort` alone keeps the role's model. A stored pair that names a `server` is replaced whole by `--model`, its effort too, and kept with the new effort by `--effort` alone.
- **What tmb knows the host does not take is refused before a run opens**, with the reason: a model the adapter does not list, where it lists them (Codex and Antigravity); an effort Claude Code does not document, or one the host's command would not run that model at, such as `high` with agy's `gemini-4-neon-low`; a blank; and the word `session`. Claude Code's adapter lists no models, so Claude Code refuses an unknown one itself: the run ends with its reason, which the command prints.
- **The run keeps what was named.** Its `requested_model` is the model as named, its `effort` the one the host's command ran it at, its `model` what the host reports. `TMB_START_MODEL` and `TMB_START_EFFORT` carry the two to the host's hooks; `TMB_START_LOCAL=1` alone marks a local start.
- **Another model than the one named is told.** When a full model id was named and the host reports that it ran on another, the command names both on stderr. The id's dated form (`claude-haiku-4-5-20251001` for `claude-haiku-4-5`) is the same model. An alias, such as `opus` or `pro`, names no one model, so nothing is said of it.
- **A local planner's session refuses a hosted model**, as every role started there runs on that session's server.

**A role starts on any host the project is set up for, whichever host's session changed the team.** `team_role_create`, `team_role_permission_set` and `team_role_delete`, and a `settings_set` or `settings_answer` that changes `role_models` or `role_hosts`, rewrite the agent files of every host set up, each with its own models, as `tmb role grant` and `tmb role revoke` do. A host whose files cannot be written is named in the tool's answer, in `notes`, and the call still succeeds. When a started host fails, no session claims the run and that host holds no agent file for the role, `tmb role start` says so and names `tmb init`, which writes the files again.

**What tmb runs is the host's own run of one prompt, with its machine-readable output on.** The adapter builds it with the role's model and effort from [`role_models`](#each-role-runs-on-its-own-model), and the start line as the prompt's first line. A role on the session's own model names neither.

| Host | Command |
|---|---|
| Claude Code | `claude -p <start line> --agent <role> --model <model> --effort <effort> --add-dir <project folder> --settings '{"hooks":...}' --mcp-config '{"mcpServers":{"tmb":...}}' --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools Bash mcp__tmb`; `--add-dir`, `--settings` and `--mcp-config` only for a role running outside the project folder when the project folder is in no git work tree |
| Codex, worker | `codex exec --json -m <model> -c model_reasoning_effort=<effort> -c 'approval_policy="never"' -s workspace-write -c 'sandbox_workspace_write.writable_roots=[<git folders>, <the user's own>]' -c 'project_root_markers=[".tmb"]' -`, the start line on stdin; the last `-c` only in a worktree under the project folder |
| Codex, reviewer | `codex exec --json -m <model> -c model_reasoning_effort=<effort> -c 'approval_policy="never"' -s read-only -c 'project_root_markers=[".tmb"]' -`, the start line on stdin; the last `-c` only in a worktree under the project folder |
| Antigravity | `agy --agent <role> --model <model id> --effort <effort> --add-dir <main folder> --settings '{"permissions":{"allow":["command(*)","mcp(tmb/*)"]}}' --output-format stream-json --print <start line>`; `command(*)` only for a role with `run-commands` |

- **tmb ends the host's stdin.** `codex exec` reads a piped stdin to its end before it starts, and the planner's shell may never end it. Beside a prompt on its command line it also says that it waits for more, whatever its stdin is, so Codex gets the prompt on stdin and `-` in its place.
- **A Codex run asks for no approval.** No one can answer one there, and Codex rejects each by itself. The sandbox still bounds the run.
- **Each session can load the skills its role names, and nothing is written into the worktree for it.** They are in the main folder, untracked, so a worktree holds none. In a project of one repo, Claude Code finds the main checkout's skills from a worktree by itself; in a project of several repos, `--add-dir` adds the project folder so it loads its agents and skills there. agy reads agents, skills, hooks and tool servers from its workspace folders alone, so `--add-dir` adds the main folder when the role works in another; without it agy knows no agent `worker` there. Codex 0.179.0 looks no higher than its project root, by default the folder's git root. So the text of the claim gives the absolute path of each skill's file: the role's own, and tmb's that its prompt names.
- **A Claude Code role in a project of several repos names the project folder's agents, hooks and tool server on its command.** Claude Code looks for project agents, settings and `.mcp.json` from the git repo it runs in, so in a project of one repo it finds them in the main checkout by itself. In a workspace folder that is in no git work tree and holds repos, they sit in the project folder, so a role running in a repo's worktree gets `--add-dir <project folder>` (for its agents and skills), `--settings` with only tmb's own hook groups from `.claude/settings.local.json` (leaving out the user's own environment, permissions and hooks), and `--mcp-config` with tmb's tool server entry. Nothing is written into the worktree or the user's settings; an absent or unreadable settings or tool server file leaves its flag out rather than stopping the start. A role running in the project folder itself, such as a created agent, finds everything there and gets the plain command.
- **A Codex role in a worktree reads the project folder's own Codex config and hooks.** A worktree is its own git root, so Codex would read neither the project folder's `.codex/config.toml`, which may hold tmb's tool server, nor its `.codex/hooks.json`, and no session would claim the run. Codex loads every `.codex` folder from its project root down to the session's folder, and its `project_root_markers` setting names what marks that root. So the command names `.tmb` as the one marker, and the root is then the project folder while the role still works in its worktree. Codex stops at the nearest folder that holds the marker, so the command names it only when that folder is the project folder tmb resolved for the start: the role's folder lies under the project folder, is not the project folder, and neither it nor a folder between the two holds a `.tmb`. A hook learns that project folder from the `TMB_START_PROJECT` variable of the start, and a shared hook stays silent for the project's own hooks by the same rule. In real runs of codex-cli 0.179.0 (2026-12-24) a reviewer and a worker each loaded the tool server and the hooks of a project wired in its own files, and claimed its run, with the project folder alone trusted. By Codex's docs it then reads the project folder's `AGENTS.md` beside the worktree's own. In every other folder the command is unchanged: in the project folder itself, and in a folder under another folder that holds a `.tmb`, such as a worktree under `~/.codex/worktrees` when the home folder holds one, where the marker would make that other folder the root. The limit: for a role whose folder is outside the project folder, Codex loads neither the project's config nor its hooks, and `tmb role start` says so and why on stderr before it runs Codex; tmb's tool server and hooks reach that run only through the user's own Codex folder.
- **A Codex reviewer's commands cannot write temporary files.** In a real run of codex-cli 0.179.0 under `-s read-only`, `mktemp -d` failed in `$TMPDIR` and a write to `/tmp` failed, each with "Operation not permitted", so a test that writes temporary files fails there. Codex documents no flag that adds the temp folders to that sandbox: its `exclude_tmpdir_env_var` and `exclude_slash_tmp` settings are for `workspace-write` alone.
- **agy takes a model by its id.** `agy --model` refuses the words `flash` and `pro`, which only an agent file takes, and takes the ids `agy models` lists. Each word has one id: the one agy 1.6.2 runs a subagent of such a file on, `gemini-4-hydrogen-high` for `flash` and `gemini-helium-xhigh` for `pro`. The shipped headers' `opus` runs as `gemini-4-neon`, at `medium` when the role's effort is none agy lists. A role's effort picks its family's id at that effort where agy lists one. An id's own effort wins over the pair's, as agy refuses a second one.
- **An Antigravity run's permissions are on its command, for that run alone.** No one can answer a question there, so `--settings` allows tmb's tools, and every command for a role with `run-commands`; tmb writes no settings file. In real runs of agy 1.6.4 (2026-12-24) commands, a test run included, went through with the rule `command(*)`, and the rule `command` with no target did not help. The role's edit right stays with its agent file's `tools` and tmb's hook.
- **A host that cannot start is one error** that names the host and the reason, with exit code 1. A signal that stops the command stops the host too, and what it had reported is still stored.
- **A Codex worker's command names the git folders its commits write.** They are the git dir of the folder it runs in, which for a linked worktree is `worktrees/<name>` under the common dir, and the common dir's `objects`, `refs` and `logs`, all as git gives them. Codex 0.179.0 keeps the git dir of the folder it runs in read-only unless that exact folder is a writable root, so the `worktrees` folder in the user's config is not enough. The list on the command takes the place of the one in the user's `config.toml`, so tmb adds the folders that one lists after its own. A reviewer writes nothing, so its command names none.
- **Codex runs tmb's hooks only once the user has allowed them in Codex**, as `tmb init` [tells them](#what-a-host-needs-before-its-first-session). Without that no hook claims the task, nothing is recorded, and the command says so on stderr.

**The claim.** `tmb role start` sets `TMB_START_LINE` to the start line and `TMB_START_ID` to an id of that one start, which the host's hooks inherit. The session start hook claims with them, so the session is never the planner's, in the main folder either: its row and its run name the role it was started as in `created_by`, a created role too. One session may claim a start: a host started inside that session inherits the variables too, and they mean nothing to it, as they do in a project whose record does not hold the work. The first line of the first prompt is the claim for a start line that a person pastes, and for a host whose hooks do not inherit the environment.

**The session that started it.** A command that an agent runs has its host's session in the environment, where the host names it there: Claude Code sets `CLAUDE_CODE_SESSION_ID`. When the project's record holds that session, `tmb role start` hands its record id on as `TMB_START_PARENT`, and the started session's row names it in [`parent_id`](TRAJECTORY.md#sessions), on whichever host it runs. A start typed on a terminal has none, and neither does one from a host that does not name its session there, as tmb knows of no such variable on Codex and Antigravity. The host's own variable is taken out of the started host's environment, so no session takes the planner's id for its own.

**Who may start a role.** `tmb role start` takes the permission [`task.start`](PERMISSIONS.md), which the planner holds. The session it runs in is the one above, or, on a host that names none, the run of the start whose `TMB_START_ID` is in the environment. When the record holds it as a worker's, a reviewer's or a created role's, the command exits 1 with one line and starts nothing, unless the project granted that role `task.start` and it is no consultant. A role on a local model starts none even then. A subagent in the planner's own session carries the planner's session id, so tmb does not tell it apart and refuses it nothing here. A start typed on a terminal is not refused.

tmb makes a main session a worker only when all of these hold:

- The start line is in its environment, or is the first line of the session's first prompt.
- For a worker: the task is in progress, and the session's folder is that task's worktree.
- For a reviewer: the branch is waiting for a review.

Otherwise a session with a pasted line stays what its host's role says. One that tmb started is told that its start failed, and why, and is not the planner's either.

**What a claimed session is.**

- It gets its role's prompt with the claim, and its tool calls default to that role, not to the host's.
- A session that tmb started, or that starts inside a task's worktree, gets no planner prompt and none of the planner's session-start effects, such as taking the outside changes meant for the planner. The start of one tmb started also waits for no poll of the remote, refreshes no host file and starts no listener or price copy.
- The rule on [a worker in its folder](ENGINE.md#gates-not-a-guard-on-every-write) holds for it as for a subagent.

**What the record holds.**

- The run names the host and the session that did the work, so a task planned on Claude Code and written on Codex says so ([TRAJECTORY.md](TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent)).
- A second claim on the same task ends the first run as stopped, as a second subagent start does.
- The run ends at each stop of the session's turn, or at the session's end, and reopens at its next prompt or tool call. Its tokens, tool calls, model and effort go on the run and not on the session's row, so nothing is counted twice.
- **What the host reports of the run is kept whole in the run's `host_report`** ([TRAJECTORY.md](TRAJECTORY.md#runs)): the table below. It also fills each of the run's own columns that the host's hooks and transcript left empty, and nothing they filled.
- **A close removes the folder a worker's session runs in, and Codex runs no hook there after.** So `tmb role start` reads that session's rollout once Codex has ended, and the run gets the model, effort, provider, tokens and tool calls its stop hook would have given.
- **A host that exits well with the work still open leaves a run that says so**: a worker's whose task is in progress, or a reviewer's with no verdict, has `stuck` as its stop cause and the agent's final answer as the detail, cut to 1,000 characters. A run a newer start took over has none.
- **A host that exits closes nothing and passes nothing.** A task is done only by `task_close` with its checklist ticked and its checks passing, and a branch passes only by `feature_review`. A worker that exits without closing leaves its task in progress, for the planner to recover.

**What each host's output says of a run**, read from one real run each on 2026-12-23:

| | Claude Code 2.1.353 | Codex 0.179.0 | Antigravity, agy 1.6.2 |
|---|---|---|---|
| Session | `session_id` | `thread_id` | `conversation_id` |
| Models that answered | Each message's `model`, and the keys of `modelUsage` | Not named | `init.model` |
| Who served the model | `provider`, beside each model in `modelUsage`: `firstParty` in this run | Not named | Not named |
| Tokens | Per model, `model_usage_since_last_result`, shaped as `modelUsage`: input, output, thinking, cache read, cache write by lifetime | One total: input, cached, cache write, output, reasoning | One total: input, output, thinking, cache read |
| Cost | `costUSD` per model in `model_usage_since_last_result` | Not named | Not named |
| Tool calls | `tool_use` blocks | `exec`, and each call of a tool server its script made | Steps of type `tool` |
| Turns, duration, time to first token | All three | Turns | Turns and duration |
| End | `stop_reason`, `subtype`, `is_error`, service tier | `turn.completed` or `turn.failed` | `status` |

- **The reader is tolerant.** An event or a field it does not know is kept in `host_report` and is never an error. A line that is no event goes to stderr. Output that ends early still ends the run, with the exit code.
- **The cost a host reports is not tmb's amount.** It is stored as `vendorReportedCost` in `host_report` and read back with the source `vendor_reported`. The run's `amount` stays tmb's own figure at list prices, `computed` or `estimate`; neither replaces the other ([TRAJECTORY.md](TRAJECTORY.md#an-amount-is-at-list-prices-not-the-bill)). It says whose figure it is, not that it was charged.
- **A Claude Code run's report holds only what its own process used.** `total_cost_usd` and `modelUsage` are running totals of the conversation: after `claude -p --resume` they count the earlier runs again, and a process that writes several `result` lines, as when a background command's end starts another turn, repeats them in each. So tmb adds up `model_usage_since_last_result` over the process's result lines, with their turns and durations; the time to first token is the first one's, and the end is the last one's.
  - **Example.** Measured on 2.1.353: a first run cost $0.005025065. The run that continued it reported `total_cost_usd` 0.00707796 and 1,628 output tokens, of which its own were $0.002052895 and 886, and those are recorded.
  - **Edge case.** A Claude Code that does not write the field: a first run takes `total_cost_usd` and `modelUsage` of the last result, which are its own. A continued run's report has no cost and no tokens, since a missing number is better than one counted twice. `runs.cost` still comes from the transcript.
- **Codex's output names no model**, so its tokens go to the model its rollout names. With no rollout read, they stay in `host_report` alone.
- **Codex's nested calls of a tool server are added to the run's count.** The rollout counts a script as one call of `exec`; the output also names the tools of a tool server the script called, and those are added. A command the script ran is in the output as a `command_execution` item inside the `exec` item: that is the `exec` call seen again, as a file change or a web search there is, so it is not counted. A run whose rollout holds four calls of `exec`, the last of which ran one command, has 4 tool calls.

What real runs showed (codex-cli 0.179.0 and Claude Code 2.1.353, 2026-12-23, in a linked worktree under `.tmb/worktrees`):

| Question | Claude Code, `claude -p` | Codex, `codex exec` |
|---|---|---|
| Do the main agent's session start, prompt, stop and session end reach the hooks? | Yes | Yes |
| Does the prompt hook carry the prompt in plain text, the session and the folder? | Yes | Yes |
| Are tmb's hooks read in the worktree? | Yes, from the main checkout's private settings | Yes, from the user's Codex folder; the project folder's own only with `project_root_markers` on the command, which a worktree under the project folder gets (2026-12-24) |

Whole runs through `tmb role start`, each on its host's cheapest model (2026-12-23, agy 1.6.2): a worker on Codex, on Claude Code and on Antigravity each took a one-function task from claim to close, and a reviewer on Antigravity and on Codex each recorded its verdict. The variables were seen to reach Claude Code's session start hook, and agy's session start and stop hooks. A variable in the environment of `codex exec` was seen to reach Codex's session start hook (2026-12-24).

- **Example.** `role_hosts` has `worker = "codex"` and the planner is on Claude Code. `task_start` answers with `tmb role start worker task_id=<id>`; the planner runs it in the task's worktree; tmb starts `codex exec`, whose main agent claims the task, writes it and closes it; the run names Codex and holds what Codex reported.
- **Edge case 1.** The user pastes the start line as the first prompt of a session they opened by hand in the task's worktree. The claim is the same, so that session is the worker.
- **Edge case 2.** The prompt names a task, but the session is in the main folder. No run opens, and the session stays the planner.
- **Edge case 3.** `role_hosts` names the planner's own host. The role is a subagent, as when it is unset, unless its pair in `role_models` names a server or the API's billing, when `tmb role start` runs it ([A role on a local model](#a-role-on-a-local-model), [A role on the user's own API key](#a-role-on-the-users-own-api-key)).
- **Edge case 4.** A planner on Codex creates the agent `counter` with `role_hosts` naming Claude Code for it. `.claude/agents/counter.md` is written with the create, so `claude --agent counter` finds it.

## A role on a local model

**A worker, a reviewer or a created role can run on a model served by a local server on the user's own machine, while the planner's session stays on its own model.** tmb neither starts nor installs the server or the model: the server is the user's own to start before running the role.

- **Setting and options.** [`role_models`](CONFIG.md#role_models) takes an optional `server` key beside `model` (and optional `effort`): an `http` or `https` base address with no user, password, query or hash, stored without a trailing `/`, accepted only on a host whose adapter takes a local server; at setup, `settings_questions` finds running local servers on this machine and offers their usable models for the worker and the reviewer ([2_ONBOARD.md](../flows/2_ONBOARD.md#local-models-at-setup)). Because a subagent runs on its session's own server, a pair with a `server` is left out of the host's agent files, and the role starts through `tmb role start` — when `role_hosts` leaves the role out or names the caller's own host and the pair on that host has a `server`, the brief's `startOn` carries `tmb role start ...` (with `--host <that host>` when `role_hosts` leaves it out). For a single start without changing settings, `tmb role start` takes `--server <url>` and `--model <name>` together (with optional `--effort <effort>`), alongside a host from `--host` or `role_hosts`; they win over `role_models` for that start and write nothing. A role on a local model starts no other role: `tmb role start` refuses when its environment marks a local start (`TMB_START_LOCAL=1`).
- **Check before the host runs.** Before the host process starts and before the record changes, tmb checks the server with a short timeout: `GET <server>/v1/models` must answer with an OpenAI-style model list containing the requested model (a name with no `:tag` also matches `<name>:latest`), and `POST <server>/api/show` with `{"model": <name>}` (which Ollama serves) must not answer 200 with a `capabilities` list lacking `tools` (any other answer passes, since other servers do not serve it). Any refusal, or a host that takes no server, exits 1 with one line on stderr.
- **Record.** The start's environment carries the asked model and effort so the claimed run records those as `requestedModel` and `effort`, not the setting's or the role header's. When the host ends, every usage entry and the run's `model` are stored under the server's model name, `provider` is set to `local` on both the run and its session whatever the host called it, and `vendorReportedCost` is stripped because a host works it out from another model's price. With no price rows for `local`, the run's `amount` stays missing with `no_price`.
- **Claude Code command.** For a role with a `server`, `claude -p <start line> --agent <role> --model claude-opus-4-6 [--effort <effort>] [--add-dir <project folder>] --settings '{"hooks":...,"modelOverrides":{"claude-opus-4-6":"<model>"},"apiKeyHelper":"","customHeadersHelper":"","env":{...}}' --mcp-config '{"mcpServers":{"tmb":...}}' --strict-mcp-config --tools <Read,Edit,Write,Bash> --disable-slash-commands --disallowedTools <unused tmb tools> --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools Bash mcp__tmb`. `--model` names the older model `claude-opus-4-6` and `modelOverrides` maps it to the server's model: Claude Code sends system messages in mid-conversation to a model it does not know, and each makes the server read the last turns again, whereas to `claude-opus-4-6` it sends none and still sends the effort. `--tools` carries only Claude Code's built-in tools for the role's capabilities (`Read`; `Edit` and `Write`; `Bash`), `--disable-slash-commands` drops the skill list, `--strict-mcp-config` with `--mcp-config` loads tmb's tool server alone (in a single-repo project too), and `--disallowedTools` hides every tmb tool the role does not need (the worker keeps `task_brief`, `task_history`, `task_close`, `code_graph_find`, `code_graph_symbol`; the reviewer keeps `feature_brief`, `task_history`, `feature_review`, `issue_get`, `code_graph_find`, `code_graph_symbol`, `code_graph_impact`; a created role keeps every tool its permissions allow). In a project of several repos `--add-dir` stays and tmb's hooks merge into the single `--settings`, with one `--mcp-config`. List flags (`--add-dir`, `--mcp-config`, `--tools`, `--disallowedTools`, `--allowedTools`) are each separated by a non-list flag so none consumes the next, and `--allowedTools` stays last.
- **Claude Code environment.** The started process's environment and the `env` block of the inline `--settings` each set `ANTHROPIC_BASE_URL` to the server, `ANTHROPIC_AUTH_TOKEN` to a fixed non-secret word (`tmb-local`), `ANTHROPIC_API_KEY` to empty, `CLAUDE_CODE_AUTO_COMPACT_WINDOW` to `100000` (the smallest window Claude Code takes without warning), `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` to `55` (so Claude Code compacts at about 50,000 tokens), and `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to `12000` (so the conversation and its answer fit in the server's 64k window). Clearing credentials and provider choices works in two parts: (1) before applying tmb's own variables, the child process drops every inherited variable whose name starts with `ANTHROPIC_` (by prefix, supplied by the adapter as data so any name a later Claude Code adds is cleared too) and every listed `CLAUDE_CODE_*` provider, credential or model variable; (2) because Claude Code applies the user's or project's own settings files key by key rather than replacing their `env` block as a whole, the inline `--settings` sets `"apiKeyHelper": ""` and `"customHeadersHelper": ""` at the top level and blanks every known name to `""` in `env`: `CLAUDE_CODE_ENTRYPOINT` (when started from the Claude desktop app with `CLAUDE_CODE_ENTRYPOINT=claude-desktop`, Claude Code ignores the given token and sends the user's own sign-in token to the server), `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR`, `CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR`, `CLAUDE_CODE_OAUTH_REFRESH_TOKEN`, `CLAUDE_CODE_SESSION_ACCESS_TOKEN`, `CLAUDE_CODE_HOST_AUTH_ENV_VAR`, `CLAUDE_CODE_HOST_CREDS_FILE`, `CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER`, `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_USE_GATEWAY`, `ANTHROPIC_CUSTOM_HEADERS` (which can hold a key for the user's own gateway and is sent to whatever address Claude Code talks to), `ANTHROPIC_BETAS`, `CLAUDE_CODE_EXTRA_BODY` (which can hold a key in the extra request body), `CLAUDE_CODE_EXTRA_METADATA`, `ANTHROPIC_UNIX_SOCKET`, `ANTHROPIC_PROFILE`, `ANTHROPIC_IDENTITY_TOKEN`, `ANTHROPIC_IDENTITY_TOKEN_FILE`, `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_AWS_API_KEY`, `ANTHROPIC_FOUNDRY_API_KEY`, `ANTHROPIC_FOUNDRY_AUTH_TOKEN`, `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_MODEL`, `ANTHROPIC_DEFAULT_OPUS_MODEL`, `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `ANTHROPIC_DEFAULT_FABLE_MODEL`, `ANTHROPIC_CUSTOM_MODEL_OPTION`, `CLAUDE_CODE_SUBAGENT_MODEL` and `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`. The user's own Claude Code settings files are never modified.
- **Codex command.** For a role with a `server`, `codex exec --json -m <model> [-c model_reasoning_effort=<effort>] -c model_provider="<id>" -c model_providers.<id>={name="tmb local",base_url="<server>/v1",wire_api="responses"} -c features.multi_agent=false -c features.goals=false -c web_search="disabled" -c model_context_window=64000 [-c mcp_servers.tmb.enabled_tools=[...]] -c approval_policy="never" -s <sandbox> [-c sandbox_workspace_write.writable_roots=...] [-c project_root_markers=[".tmb"]] -`, where `<id>` is `tmb_local_` followed by a random suffix made for each start. Every difference is a `-c` override so no Codex config file is written. `-m` names the server's model as given (not a Codex counterpart) and `model_reasoning_effort` sets the role's effort when it has one. `model_provider` and `model_providers.<id>` point Codex at `<server>/v1` on the `responses` wire API with no key and no `requires_openai_auth`, so Codex sends no sign-in even when its own sign-in file holds a key; a fresh id per start prevents Codex from merging the inline table key by key with a provider of the same id in the user's own config (such as its `http_headers`). `features.multi_agent=false`, `features.goals=false` and `web_search="disabled"` trim the system prompt and tools, and `model_context_window=64000` matches the 64k context given to the server. `mcp_servers.tmb.enabled_tools` narrows tmb's tools to the role's short list (`worker` and `reviewer`; a created role keeps every tool its permissions allow) and is added only when a config Codex reads for the run (the user's own, or the project's when the run loads it) registers `mcp_servers.tmb` — alone it would define a server with no command, which Codex refuses. The user's other Codex tool servers stay, as Codex has no flag that leaves them out for one run. Because the model is not one Codex knows, Codex notes on its output that it has no metadata for the model and uses its fallback.
- **Instruction.** On both hosts, a blank line and a short role-specific instruction follow the prompt for a role with a `server` (in `-p` on Claude Code, on stdin on Codex), keeping the start line first for tmb's hook. The engine builds it for each role: do the whole task, review or work now without asking; for `worker` and `reviewer`, the exact names the host gives its tmb tools; pass its own `role` on every call to a tool of tmb's; for `worker`, it is done only when `task_close` says the task is closed, and for `reviewer`, only when `feature_review` has recorded its verdict; and leave out unused optional tool inputs. On Codex, a worker also gets one last sentence telling it to write files with short shell commands instead of `apply_patch`. Measured on local models such as `gpt-oss:20b`, without these sentences models repeat their brief and stop, pass a wrong role such as `"assistant"` to tmb's tools, call invented tool names such as `tmb__task_brief` in place of `mcp__tmb__task_brief`, or on Codex — which gives an unknown model no edit tool of its own — wrap a whole patch in one `apply_patch` shell command whose broken quoting cuts the server's answer. A role with no `server` keeps its plain prompt unchanged.
- **What to give the server.** Give the server a 64k context window (Claude Code compacts at about 50,000 tokens and Codex uses `model_context_window=64000`): for Ollama, start it with `OLLAMA_CONTEXT_LENGTH=65536`. For `gpt-oss` models, also set `LLAMA_ARG_SWA_FULL=1`, without which the prompt cache is lost between turns.
- **What to give the model.** A model that can call tools, at least 64k of context, and a small task whose spec names the files and gives the expected results. Run one local role at a time: two share the server's memory and its cache.
- **Which role suits it.** The worker, with a strong model as the reviewer. The checks of `task_close` catch a worker that is wrong or says it closed when it did not; nothing catches a reviewer that passes a branch without reading it, and the measured one did.

**Measured (2026-12-25).** `gpt-oss:20b` at medium effort on Ollama 0.40.8, on a Mac with an M2 Pro and 32 GB, with Claude Code 2.1.353 and codex-cli 0.179.0. The worker's task was one short function with its tests, in a small project; the code of each closed run also gave the right answer on cases its spec did not name.

| Role and host | Runs that ended as they should | Time of those | Input tokens, new and from the cache |
|---|---|---|---|
| Worker on Claude Code, with the instruction | 4 of 4 closed | 1.5 to 7.5 minutes | 7k to 14k and 135k to 484k |
| Worker on Codex, with the instruction | 4 of 4 closed | 2 to 5.5 minutes | 4k to 9k and 69k to 179k |
| Worker on Codex, with the start line alone | 0 of 8 closed | | |
| Reviewer on Claude Code, with the instruction | 2 of 2 recorded a verdict | 2 minutes | 12k and 120k to 147k |
| Reviewer on Codex, with the instruction | 1 of 2 recorded a verdict; the other wrote it as text and stopped | 1.5 minutes | 4k and 56k |

- **Every verdict was a pass.** One was on a branch whose worker had replaced a test instead of adding one, which the review did not say; it had not read its brief, and marked items of the checklist as not applicable.
- **A larger task.** On tmb's own code, a fix in one test file took 20 minutes, and left a commented-out line that a second run had to remove.
- **`qwen3.8:27b`** was too slow on this machine for a role's many turns.
- **Not tested:** any other server, llama.cpp among them, any other model that can call tools, Linux and Windows, and a planner on a real local model ([what was tested of it](#the-planner-on-a-local-model)).

### The planner on a local model

**A single command opens an interactive planner session on a local model server, and every role started from it runs on the session's server unless its own `role_models` pair names another local server.**

- **Command.** `tmb role start planner --host <id> --server <url> --model <name> [--effort <effort>] [<first words>...]` opens the host's interactive program in the project folder with stdin, stdout and stderr inherited, and exits with its exit code. The planner takes no start line; any words after the options are the session's opening prompt, passed as the last argument after `--` on both hosts so a prompt such as `- list issues` is never read as an option (and on Codex, a subcommand name such as `features` reaches the model). Claude Code 2.1.353 still matches a single-word operand after `--` against its subcommands (such as `mcp`), so Claude Code's adapter appends `\n` to a one-word prompt. All of `--host`, `--server` and `--model` are required, and `--review` is refused. The same pre-flight checks run first (`checkLocalModel`, a host that takes a server, and the refusal inside a local role's start). `SIGINT` goes to the host and tmb does not end on it. No run is claimed: the session is the planner's.
- **Claude Code command and what it leaves out.** `claude ... [-- <first words>]` shares the local server environment, credential removal and blanking, `modelOverrides` (from `claude-opus-4-6`), strict MCP config (`--mcp-config` with tmb's server alone and `--strict-mcp-config`) and the compaction and output limits of a local role run, adds `CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT=1` to both the process environment and inline `env`, and passes the planner's local instruction via `--append-system-prompt`. It keeps `Read`, `Edit`, `Write`, `Bash` and `Skill` in `--tools`, hides every tmb tool outside the planner's 19-tool list (`issue_create`, `issue_get`, `issue_list`, `issue_search`, `issue_note`, `issue_update`, `feature_start`, `feature_list`, `feature_brief`, `task_start`, `task_brief`, `task_close`, `task_abandon`, `check_dry_run`, `run_list`, `task_history`, `settings_get`, `code_graph_scope`, `code_graph_find`) with `--disallowedTools`, passes `--permission-mode manual` and `--allowedTools mcp__tmb 'Bash(<command> role start *)'` (where `<command>` is the tool server's own command as `startOn` begins with it), and leaves out `-p`, `--agent`, output format and `--disable-slash-commands`. Other MCP servers, built-in tools outside those five, and tmb's settings/onboarding, `doc`, `rules_*`, `paper_*`, `skill_eval*`, `feedback_*`, `team_*` and remaining `code_graph_*` tools are left out so the first request fits comfortably inside a 64k context window.
- **Starting permission mode.** Claude Code starts in `manual` mode with `mcp__tmb` and `Bash(<command> role start *)` pre-allowed: its default auto mode asks the local server's model to judge each action, which stalls the first tool call (and loses auto mode on February 16, 2027), so manual mode lets tmb's tools and role starts run without asking while every other command and edit asks the user, who can switch modes in the session. Codex starts in `-s workspace-write` with `-c approval_policy="on-request"` because the user is there, and asks once per escalated role start (or for good when they choose so).
- **Codex command.** `codex [-m <model>] [-c model_reasoning_effort=<effort>] -c model_provider="<id>" -c model_providers.<id>={name="tmb local",base_url="<server>/v1",wire_api="responses"} -c features.multi_agent=false -c features.goals=false -c web_search="disabled" -c model_context_window=64000 [-c mcp_servers.tmb.enabled_tools=[...]] [-c mcp_servers.tmb.env_vars=[...]] -c approval_policy="on-request" -s workspace-write [-c sandbox_workspace_write.writable_roots=...] [-c project_root_markers=[".tmb"]] [-- <first words>]` in the project folder, with no `exec`, no `--json` and no trailing `-`. It shares the inline provider with a random suffix (no sign-in, no user provider headers merged), the short-prompt overrides, the 64k context window, `mcp_servers.tmb.enabled_tools` (the planner's 19-tool list) and `project_root_markers` with `roleCommand`, writing no config file. When a loaded config registers `mcp_servers.tmb`, `-c mcp_servers.tmb.env_vars=[...]` forwards `TMB_LOCAL_SERVER`, `TMB_LOCAL_MODEL` and `TMB_LOCAL_EFFORT` to tmb's tool server (merged after any `env_vars` already on that entry), as Codex gives a tool server only the variables its entry names. tmb sets no `-c developer_instructions`, so Codex reads the user's and the project's own values by its own trust rule; the planner's local instruction comes first in tmb's `SessionStart` hook output (at start, resume and compaction), before the planner's role and anything else the start adds, and leaves out Codex's subagent note, fitted to [Codex's session-start byte budget](#cold-start). It runs in `-s workspace-write` with the same writable git folders as a worker and `-c approval_policy="on-request"`, because the user is there. Because Codex's sandbox blocks the network and cannot hold a second Codex, the planner's instruction tells it to run a `startOn` command with escalated permissions (Codex's own shell option for it), which asks the user once per start, or for good when they choose so.
- **Every role on the local server.** The session carries `TMB_LOCAL_SERVER`, `TMB_LOCAL_MODEL` and optional `TMB_LOCAL_EFFORT` to its tool server, hooks and shell (a nested local planner clears any outer `TMB_LOCAL_*` before setting its own). Inside such a session, `task_start`, `task_brief`, `feature_brief` and `team_role_list` always return `startOn` on the session's own host with `--server`, `--model` and optional `--effort`, and a typed `tmb role start` with no `--server` uses the same rule: the role's own `role_models` pair on that host when it names a server, else the session's values (`role_hosts` never sends a role to a hosted model). Each role started gets `TMB_START_*` as usual and none of `TMB_LOCAL_*`, so it still starts no other role.
- **Limits.** Starting a local planner on a host the project set up as its reviewer is refused before anything starts, because that host's session start gives it the reviewer's role; start the planner on another host. On Codex, the local planner uses the same 9,500-byte session-start budget as a hosted session (below Codex's 10,000-byte cap): when the opening and the role leave little room, tmb shortens or cuts the project's state and appends its line naming the tools that show the rest, never dropping tmb's own text before the role. A local Codex session also cannot be resumed through a new `tmb role start planner`, because each start names its inline provider anew with a fresh random suffix. A `shell_environment_policy` that drops `TMB_LOCAL_*` makes a typed `tmb role start` without `--server` run as in a normal session (the brief's `startOn` names the server and is safe). Where a thread Codex itself opens from the session runs was not proven.
- **Record.** The planner's session and its runs store the server's model (and effort on runs), `provider` set to `local`, and no price (`amount` missing with `no_price`), on both Claude Code and Codex. Attribution lines and unsigned entries name the local model's short name (or `Local`), never the host's or a hosted vendor's family.
- **Adapter contract.** The interactive command is an optional second function on `HostAdapter` beside `roleCommand`, implemented by Claude Code and Codex; Antigravity takes no local server and is refused before it.
- **What the server needs.** What a local role's server needs, a 64k window among it ([A role on a local model](#a-role-on-a-local-model), "What to give the server"). The planner's turns wait while a role it started runs, so one server is enough.

**Tested with a scripted server, not with a real model (2026-12-25).** The real Claude Code 2.1.353 and codex-cli 0.179.0 ran in a terminal, on macOS, against a server that answered with fixed tool calls. On each host the planner's session made an issue, a feature branch and a task, started the worker, which committed and closed it, and started the reviewer, whose pass covered the branch. Every request named the local model, and no key, sign-in or custom header of the user was in one. This proves the wiring, not that a local model can plan.

| Host | First request | Last request | Asked of the user |
|---|---|---|---|
| Claude Code | 61k characters | 76k | Nothing |
| Codex | 74k characters | 89k | Two approvals, one per role start |

## A role on the user's own API key

**A worker, a reviewer or a created role can run on Claude Code paid by the user's own Claude API key, with a limit on what each run may spend, while the planner's session stays on its subscription.** Codex and Antigravity take no key from tmb yet.

- **Setting and options.** [`role_models`](CONFIG.md#role_models) takes `billing = "api"` and `max_usd` beside a role's `model` and `effort`. For one start, `tmb role start` takes `--billing api` and `--max-usd <amount>`, which win over the pair and write nothing. The limit is $5 when neither names one. A subagent has its session's sign-in, so such a role starts through `tmb role start` on the planner's own host too, and the brief's `startOn` carries it. `--billing api` with `--server`, for the planner, or in a local planner's session is refused. A key is spent only on the user's word.
- **The key** is read from the environment variable `TMB_ANTHROPIC_API_KEY` alone. When it is missing or blank, the start is refused in one line, before the host runs and before the record changes; an `ANTHROPIC_API_KEY` in the environment is not used by itself. tmb checks nothing of the key's shape. The started process gets it as `ANTHROPIC_API_KEY`, and its value is in no argument, setting, record or line of output: what the host writes is shown with the key replaced.
- **Nothing else tmb starts has it.** tmb takes the variable out of its own environment as it starts, so no check of a task, other role's start, `git` or `gh` call inherits it. Inside a role paid by the key, tmb's hooks and tool server drop `ANTHROPIC_API_KEY` too. What the planner's own shell starts without tmb still inherits what the user exported there.
- **No other sign-in outranks it.** The other sign-ins, providers, addresses and model overrides are cleared from the process and blanked in the inline `--settings`, as [for a local model](#a-role-on-a-local-model). `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1` makes Claude Code ignore an `ANTHROPIC_API_KEY`, address or provider in the `env` of the user's or project's settings files. An organization's managed settings, or a sign-in to a Claude apps gateway, may still win; the next point catches one that Claude Code reports. `CLAUDE_CODE_ENTRYPOINT` is cleared too: with `claude-desktop` inherited, a working key was refused with "Credit balance is too low" (measured on Claude Code 2.1.353).
- **Which sign-in was used.** Claude Code's first event names its `apiKeySource`. On anything but `ANTHROPIC_API_KEY`, tmb ends the host at once, exits 1 with one line, and records the run as stopped, `failed`, with that line. A host that ends well and names no source is treated the same. The check does not prove which sign-in pays: in those refused runs Claude Code still named `ANTHROPIC_API_KEY`. So the environment is cleared first.
- **The limit** is Claude Code's `--max-budget-usd`, which counts by its own estimate and may be passed by the last answer. A run that reaches it is stopped with the cause `max_budget`, its detail naming the limit. A run that ends in an error of the API, such as an account with no credit, is stopped as `failed` with the API's words.
- **Permissions.** `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` makes Claude Code keep the key from the commands, hooks and tool servers it starts. It also makes Claude Code ignore `--permission-mode acceptEdits`, so the command allows `Edit(**)`, edits in the role's folder; the agent file still denies them to a role that may not edit.
- **Record.** The run and its session hold `billing` `api`, whatever [`host_billing`](CONFIG.md#host_billing) says, so the run's amount is [`computed`](TRAJECTORY.md#an-amount-is-at-list-prices-not-the-bill). So does the run of a subagent started inside that session. The planner's session keeps its own.

## A role that asks a question

**A role that `tmb role start` runs on Claude Code can ask the planner a question midway, and goes on in the same conversation once it is answered.** It works on the subscription, on [the user's own API key](#a-role-on-the-users-own-api-key) and on [a local server](#a-role-on-a-local-model). Codex, Antigravity and a subagent of the planner's session cannot be continued this way, so `question_ask` is refused there and the question goes in the role's report.

```mermaid
sequenceDiagram
    participant P as Planner
    participant T as tmb role start
    participant R as Role on its host
    P->>T: role start worker task_id=…
    T->>R: first prompt
    R->>R: question_ask, then ends its turn
    T-->>P: prints the question and exits 0
    P->>P: question_answer
    P->>T: role start worker --resume <question>
    T->>R: the answer, as the next prompt of the same conversation
```

1. **Ask.** The role calls `question_ask` with the question and, when it has them, the options and the one it recommends. tmb saves it as [a row of `questions`](TRAJECTORY.md#questions) and tells the role to end its turn. A run asks one question.
2. **End.** The run ends as `stopped` with the cause `input_required`, whatever the host's exit code, unless its task closed or its verdict was recorded after it asked. `tmb role start` prints the question, its options and the next step in place of the host's last answer, and exits 0. That exit is what wakes the planner.
3. **Answer.** The planner calls `question_answer` with the answer and whose it is, `planner` or `user`. It returns the folder and the command that continues the role. Any planner session of the project may answer and continue it, not only the one that started the role. In an unattended run the planner answers by its own recommendation and marks it as its own.
4. **Go on.** `tmb role start <role> --resume <question>` runs the host's command for the same conversation with the answer as the prompt. The host, the folder, the start line, the model, the effort, the server or the billing, and the limit are those of the run that asked. Only `--max-usd` may be passed beside it. A limit counts anew for each start.

- **A question goes on once.** Before the host starts, tmb keeps the question for this start, in the transaction that checks that it still waits: the question's event names the start and its processes, `tmb role start` and then its host, each by its id and start time. A second `--resume` meanwhile is refused in one line, exits 1 and starts no host. Once the new run is claimed, that run keeps the question. A start that ended before its claim keeps nothing, since its processes are gone. When its process id is in use and the system does not say when that process or the start's began, it may be another program's, so the refusal also names the ordinary start of the work.
- **The start that asked was killed.** The run then has no end. Its events name the same two processes, so `--resume` finds them gone, ends the run as `input_required` with the usage in its transcript, and goes on. While one still runs, `--resume` is refused. When the record names no process, or the system does not say when one started, tmb cannot tell, and the refusal names the ordinary start of the work: the new run ends the old one, and its brief shows the question with its answer.

- **Processes are told by their ids on one machine.** Planners whose sandboxes number processes apart, such as each in a Linux container of its own, cannot tell whether each other's starts still run, which the two rules above rest on.
- **The new run is one of its own.** It names the run that asked in `resumed_from`, in the same row of `sessions`, which is active again. The conversation's transcript also holds the earlier turns, so tmb counts only what was written since the new run started. Its limit, cost and `host_report` are its own.
- **How a start is kept.** The run's claim event holds the model, effort, server, billing, limit and review its host was started with, and never a key. The key is read from the environment at each start.
- **Where a question shows.** It is in `task_brief` or `feature_brief`, in `run_list`, and first under "Needs attention" at the planner's session start, until its role goes on. Nothing starts that work again by itself. An answered question of a task stays in the record's reads after that: on the task's group in `feature_brief`, with whose answer it is, since the reviewer judges the task by its answers as by its spec; and in `task_history`, which shows every question of the task, answered or not, with when it was asked and answered.
- **A long question or answer** is cut in these reads, so it pushes nothing else out, and `cut` beside it says so. `task_history` with the question's id gives the whole text, in parts by `offset` when it is too long for one answer. Every role has that tool, [on a local model](#a-role-on-a-local-model) too, and a brief cut to fit names only the tools its role has.
- **Once the work moved on** the question waits no more: its task ended, its feature branch was reviewed or closed, or a newer run took the work over. `question_answer` and `--resume` are then refused, and say what to do. An answer that never reached its conversation shows in the brief of the newer run.
- **Edge case: the host lost the conversation.** Claude Code deletes old transcripts. `--resume` is refused before the host starts, with the ordinary start command to run, the answer going with it.
- **What an adapter gives:** the optional `resume`, the command that goes on with a session, whether the host still has it, and what its files say of it. A host whose adapter has none refuses `question_ask`.

## Cold start

**A plain host agent does not work out that it is the planner, so tmb tells it at the start of every session.** `tmb init` wires this once ([1_INSTALL.md](../flows/1_INSTALL.md#session-start)).

- **Example 1.** A session opens. The host raises its session start event, and the engine answers with the role, the rules and the open work. The engine's own sections carry facts only; what to do with them is in the role and the skills.
- **Example 2.** The role prompts tell the planner to plan, write a spec and ask the engine to start a task.
- **Example 3.** In Antigravity the session start text reaches the main agent as a system message: the hook answers `{"injectSteps":[{"systemMessage":{"systemMessage":...}}]}`. A subagent's own SessionStart, whose `conversationId` is not its `rootConversationId`, gets no planner role.
- **Edge case: the first turn in the Antigravity app has no tmb tools.** The app starts the project's tool servers at the user's first message and fixes that turn's tool list at the same moment. So `call_mcp_tool` is missing for the whole turn, however long a hook or the agent waits; a new turn has it. The hook cannot see the list, so the session start text of an attended main agent has the planner check its own. When the tool is missing, the planner sets a one-shot timer of 3 seconds with Antigravity's `schedule` tool, tells the user that tmb is connecting, and ends the turn; the timer starts a new turn, which goes on with the request with no word from the user. It tries once more with 10 seconds, then tells the user the server did not start. The `agy` command line waits for its servers when headless, so runs started with `tmb role start` are not affected, and they and unattended runs get no such text. Subagents start after the server is up and get none either.
- **Edge case.** The agent ignores a prompt. The gate still holds: the host itself asks the engine at a gate, and the engine answers from the record.

| Part | What it does | Can an agent skip it? |
|---|---|---|
| The role prompts guide | They tell the planner what to do. | Yes. An agent can ignore a prompt. |
| The gate holds | The host asks the engine at a gate. | No. |

**Session-start and turn text limits.** When a host caps how much text one hook may give a session, its adapter names the cap, the unit it counts, and a budget below it so the host never cuts tmb's text itself. At session start, tmb keeps the opening (when there is one), the unattended head and the whole role, then fits the project's state: it halves the open-work and project-map lists down to none first, and only then the stalled runs, because a stalled run holds work back until the planner acts, while the rest can be looked up. Where a version fits whole, the text stays in its normal order. When not even the shortest version fits, the state gives first the host's note, the freeze line, the attribution lines, the refreshed files line, the doctor line and the questions not answered yet, then as many stalled runs as fit whole, with the rest counted, then the messages from other sessions, the pending news and the outside changes where each fits whole with its heading, and fills what is left from the shortest version (without repeating those questions or the stalled runs) before cutting without splitting a character and appending a line naming the tools that show the rest (`issue_list`, `feature_list`, `task_list`, `settings_get` and `code_graph_map`). When the text before the state leaves less room than that cut line needs, nothing before the role is dropped and the cut line is still given; the room between the budget and the host's cap holds it. One-time news (messages from other sessions, pending news and outside changes) is marked as told only when the text sent holds it: what does not fit whole at session start spills to the main agent's next turn, whose text is fitted to the host's limit too, cutting between items so anything left stays untold for the turn after; an item longer than an empty turn's whole budget is told shortened within it (naming what changed, its link or reference, that the rest is cut and which tool shows it) so news always moves on, and the counted line of old items is told before its events are marked. Two starts at the same moment may tell an item twice and never lose one. <!-- doc-review-ignore: count_mismatch -->

| Host | Cap per hook text | Unit | tmb's budget | What tmb leaves out to fit |
|---|---|---|---|---|
| Claude Code | 10,000 | Characters (UTF-16 code units) | 8,000 per session-start text (the role and the state are two hooks); 10,000 per turn | Older items from the state's lists, then the tail of the shortest state with a cut note naming the tools for the rest; on a turn, whole items that do not fit stay untold for the turn after, and a single item longer than an empty turn's budget is told shortened |
| Codex | 10,000 (2,500 tokens, counted as UTF-8 bytes / 4 rounded up; over it, Codex keeps the two ends and cuts the middle) | UTF-8 bytes | 9,500 for session start (opening, head, role, host note and state in one text; planner, local planner and reviewer host alike) and 9,500 per turn | Older items from the state's lists, then the tail of the shortest state with a cut note naming the tools for the rest; when the text before the state leaves less room than the cut line needs, nothing before the role is dropped and the room below the 10,000-byte cap holds the cut line; one-time news that does not fit whole spills to the next turn, cut between items, with an item longer than an empty turn's budget told shortened |
| Antigravity | None named | — | None | Nothing |

## Questions reach the user the host's way

**A command's questions come from its plan, which the engine words once ([COMMAND_PLAN.md](COMMAND_PLAN.md)). The adapter shows them with the host's own question UI. Where the host has none, the planner shows the engine's numbered text.**

```mermaid
flowchart TD
    A["A command's plan holds questions"] --> C{"Does the host have a question UI?"}
    C -- yes --> D["The adapter lays the questions out as the host's cards"]
    D --> F["The planner sums up what tmb found, then shows the cards, its recommendation first"]
    F --> G["All the answers come back in one apply"]
    C -- no --> T["The planner shows the engine's text, each option numbered"]
    G --> H["The engine checks and stores them, all or none"]
    T --> H
```

| Step | Who |
|---|---|
| Word each question and its options, give tmb's suggestion | Engine |
| Fit the questions to the host's question UI | Adapter |
| Recommend, order, sum up long output and show the cards | Planner |
| Choose | User |
| Check the answers and store them, all or none | Engine |

- **Example 1: in a Claude Code session.** The planner gets onboarding's questions from `settings_questions`. The adapter has laid its questions out for AskUserQuestion. The planner says in two lines what tmb found, shows the cards and sends every answer back at once.
- **Example 2: on a bare terminal.** `tmb doctor --fix` lists its fixes and asks once, `[y/N]`.
- **Example 3: long output.** A command prints forty lines. In a session the planner tells the user what matters in a few lines and offers the rest.
- **Edge case 1: the host's limits.** AskUserQuestion takes four questions a card and four options a question. The adapter splits a longer plan into cards. A question that takes several answers and has a "none" of its own, as doctor's fixes have, gets "None of these" on each part in its place. The engine knows no such limit.
- **Edge case 2: a command typed inside a session.** No terminal is there to answer. `tmb doctor --fix` changes nothing and prints one line saying that the planner can ask, and the planner shows the cards.
- **Edge case 4: the question tool is missing or refused.** The planner reads the questions again with `as_text`, and shows the numbered text as it is. Only then does a number answer: a card numbers nothing, so under one [a number is refused](COMMAND_PLAN.md#6-answers-come-back-together-applied-all-or-none).
- **Edge case 3: nobody can answer.** In an unattended run each question takes its default; a step only the user may take, such as waiving a review, is not taken ([COMMAND_PLAN.md](COMMAND_PLAN.md#7-some-answers-are-the-users-alone)).

No role prompt or skill words a question of its own, so the card and the terminal always ask the same thing. The feedback draft's question is one of them: `feedback_draft` lays it out in a session, and `tmb feedback` prints it as numbered text on a terminal.

## Each role runs on its own model

**The host runs the models. Each subagent role's header names its default model and effort, the project's own pair for a role wins, `tmb init` sets one for the worker and the reviewer, the adapter writes the result into the host's role definitions, and the planner may name another for one start.**

| Step | Who |
|---|---|
| Name a default model and effort in each subagent role's header ([the prompt guide](../prompt-engineering/PROMPT_ENGINEERING.md#3-write-a-role)) | tmb |
| Name the host's models and efforts, and the pair it recommends for each role | Adapter |
| Store the first pair the adapter recommends for the worker and the reviewer where the host has none ([the default models](CONFIG.md#the-default-models)) | `tmb init` |
| Choose another pair for the worker and for the reviewer, at onboarding or later ([2_ONBOARD.md](../flows/2_ONBOARD.md)) | User |
| Write each role's pair into its definition: the project's for this host when set, else the header's, with the header's other fields the host reads. A host reads its own table of `role_models` alone, with full model IDs ([CONFIG.md](CONFIG.md#role_models)) | Adapter |
| For a role with no pair, write the host's counterpart of a header's model the host does not know: Codex runs `opus` as `gpt-6.2-sol`, at the header's effort, and Antigravity runs it as `gemini-4-neon` at the header's effort in tmb's own command, and as `pro` in a subagent, whose agent file can name no other. A model with no counterpart leaves the role on the session's model | Adapter |
| Start one subagent on another pair when the task calls for it, the way the adapter says the host takes it | Planner |

- **Example 1.** Init in Claude Code stores Opus at medium effort for the worker and for the reviewer, and onboarding recommends it. The user keeps both. Every worker and reviewer then runs on them, whatever model the planner's session uses.
- **Example 2.** A feature branch holds only docs tasks. The planner starts the reviewer on a cheaper model for that review. The reviewer's stored pair does not change.
- **Example 3.** A task is hard. The planner starts its worker at a higher effort.
- **Edge case 1.** The user picks "same as this session". The project stores that choice, and the adapter writes the role to run on the session's model and effort, whatever its header names. In Claude Code the role's model is `inherit`, with no effort. In Antigravity it is `inherit` too: agy's agent file takes `inherit`, `flash` or `pro` and no effort, and agy lists no agent whose file names an id. So a role on an id gets the word of its family, at that word's own effort, one on a `gemini-4-neon` id, the default included, gets `pro`, as `opus` does, while tmb's own command names the exact id, and one on an id of another family, or on a model with no counterpart, gets `inherit`. In Codex the agent file names no model and no effort.
- **Edge case 2.** A role has no pair, as before an init of this tmb. A shipped role runs on its header's pair, or on the host's counterpart of it; a role the project created has no header, so it runs on the session's model and effort.
- **Edge case 3.** A pair names a model but no effort. The role takes no effort, so the host uses its default for that model: the header's effort may not suit another model.
- **Edge case 4.** The user types a model the adapter did not list, such as a local one. The engine stores the name as given and never checks it, and the model's provider is the host's own setup.

Every record names the role that made it. How the role is checked is in [ROLES.md](ROLES.md#how-roles-are-enforced).

## Where a run's model, effort and usage come from

**Claude Code and Codex read the main transcript on UserPromptSubmit and SessionEnd.** A prompt sees the previous turn, so usage can lag until the next prompt or end. Only main session hooks record it. Missing or unreadable transcripts leave the last measured cost in place; hosts without a usage reader or end hook cannot supply a final reading. Claude Code's SessionEnd records the end and its reason first and reads the transcript after, since Claude Code gives all SessionEnd hooks together about 1.5 seconds. Antigravity has neither hook, so it reads at each Stop of the main agent, below. Accounting failures do not change the hook's normal answer. No transcript path or message text is stored in usage events.

For a late subagent stop, Codex also reads the rollout's `session_meta.source.subagent.thread_spawn`: the final component of `agent_path` supplies the spawn name, and `parent_thread_id` identifies the parent session. Missing or unrecognized names give no task evidence. A conflicting parent or target prevents a stop from changing a bound run. Claude Code instead supplies the start prompt from its subagent transcript.

**A run's effort is what the host's own file says it ran at, and until its stop, what its start asked for.** The start's is the effort its call names, which only Claude Code's Agent call can, else the one the role runs at on that host ([above](#each-role-runs-on-its-own-model)). On a host whose agent files take no effort, as Antigravity's, a subagent is asked for none, so its run has none until its stop; a run tmb starts there names it in its command. A stop whose file names none leaves the run's effort as it was. [`runs.effort_source`](TRAJECTORY.md#runs) says which of the two a run holds.

**Claude Code writes the effort on each `assistant` line of a subagent's transcript, as a top-level `effort` such as `medium`.** The adapter takes the last line that has one, from the same read that gives the stop its tokens, tool calls and prompt. It skips a `<synthetic>` message, which no model answered.

- **Example.** An Agent call asks for `max`, and the last assistant line says `high`. The run shows `max`, `asked`, while it runs, then `high`, `transcript`.

**Codex gives its hooks no token use, so the adapter reads it from the agent's rollout, the JSON lines file Codex keeps for each thread.** A subagent's stop names its own rollout as `agent_transcript_path`, and the session's end names the main agent's as `transcript_path`. The adapter takes the last `turn_context` line's `model` and `effort`. It attributes each advance of the session's cumulative `total_token_usage` to the model active at that measurement; repeated totals add nothing. The timestamps of advances give each model's first and last usage times when present. Codex counts cached and cache write tokens inside its input and reasoning tokens inside its output, so tmb records input less both as input, cached input as cache read, and output as it is; `cache_write_input_tokens` is cache write when present. The [parts](TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent) take their prompt range from `last_token_usage`, the one request an event reports; a rollout names no tier, region or cache lifetime.

- **Example.** A reviewer's stop names a rollout whose last turn ran `gpt-6-luna` at `high` effort. The run ends with that model as its resolved model, `high` as its effort whatever its start asked for, that usage, and the usage source `transcript`. The main session's prompt hook reads the previous turn's rollout usage, and its end reconciles the final reading. The session row holds the cumulative cost; each advance also records `usage_delta` on the update event.
- **Edge case 1.** `agent_transcript_path` is null, or the file is missing or unreadable. The run ends with no cost and the usage source not measured, no model is guessed, and its effort stays as its start left it.
- **Edge case 2.** A `token_count` line's `info` is null. The line is skipped, and the last total before it stands. A rollout with a total and no `turn_context` records no usage, as there is no model to put it under.
- **Edge case 3.** A `turn_context` has no `effort`. The run's effort stays as its start left it.
- **Edge case 4.** A line the adapter cannot read is skipped, and a changed shape shows as a run not measured.

**Antigravity's hooks carry no token use either, so the adapter reads it from the conversation's transcript, the JSON lines file each hook input names as `transcriptPath`.** Each model response is a line with `model`, `input_tokens`, `cache_read_tokens` and `output_tokens`, summed per model. `input_tokens` already leaves out cached tokens, so tmb records all three as they are, with no cache write. `created_at` gives each model's first and last usage times, and a `step_index` written twice counts once. The [parts](TRAJECTORY.md#5-a-run-is-one-start-of-a-worker-the-reviewer-or-a-created-agent) take their day from `created_at` and their prompt range from input and cached input together, up to or over the 200,000 tokens where Google's prices change; a transcript names no tier or region. The model name is kept as written. It ends in the level the model ran at, so the run's effort is the level that ends the name of the model with the most output tokens: `low`, `medium`, `high` or `xhigh`, as `agy models` lists them. A name that ends in none of them, such as `gemini-pro-orchestrator`, gives no effort. A subagent's Stop gives its run's usage. agy has no session end event, so every Stop of the main agent saves the session's tokens so far, and a repeated reading adds nothing. No field of a Stop tells the last one of an `agy --print` run from a turn's end in a session that goes on, so each main agent's Stop whose `fullyIdle` is not false ends the session's row: the next PreToolUse of the session clears that end, and its next such Stop ends the row again at the later time. A session a person leaves open after such a Stop therefore reads as ended at its last turn.

- **Example.** A worker's last Stop names a transcript with four responses of `gemini-4-neon-medium`. Its run ends with that model, `medium` as its effort, the four responses' tokens and the usage source `transcript`.
- **Edge case 1.** A worker starts a test run in the background and ends its turn. Its Stop says `fullyIdle` false: it waits for a background command or another agent, so its run stays open. agy raises Stop again when the worker is done, with `fullyIdle` true, and that one ends the run.
- **Edge case 2.** The transcript is missing, unreadable or holds no model response. The run ends with no cost and the usage source not measured; a session keeps its last measured cost.
- **Edge case 3.** A run [tmb started](#a-worker-or-reviewer-on-another-host) ends and its Stop read no usage. tmb looks for the session's transcript itself, `<conversation id>/.system_generated/logs/transcript_full.jsonl` in `~/.gemini/antigravity-cli/brain`, where agy keeps its conversations, then in `~/.gemini/antigravity/brain`, where the desktop app keeps its own. With none there, the run gets the totals agy's output reports. Those say no request's time or prompt size, so they have no parts and the amount says `not_split`.

**The same read counts the tool calls, on every host in one shape: per tool, its calls and the characters of their results.** A call is one the model made. A tool server's tool is named `mcp__<server>__<tool>`.

| Host | A call | Its result |
|---|---|---|
| Claude Code | A `tool_use` block, once by its `id` | The `tool_result` block that names the `id` |
| Codex | A `response_item` line of type `function_call` or `custom_tool_call`, once by its `call_id`. The name is its `namespace`, if any, then its `name`, as Codex's hooks name it | The `function_call_output` or `custom_tool_call_output` line with the `call_id` |
| Antigravity | An entry of a response's `tool_calls`; a `call_mcp_tool` is named by its `ServerName` and `ToolName` | The `GENERIC` steps after the response, which answer its calls in order |

- **Edge case 1.** A Codex model runs a script with its `exec` tool, and the script runs commands and calls tmb's tools. That is one call of `exec` in the rollout: the script's own calls of tmb's tools are counted only on a run [tmb started](#a-worker-or-reviewer-on-another-host), from Codex's output, and its commands are not counted apart from the `exec` call.
- **Edge case 2.** A forked Codex subagent's rollout opens with a copy of its parent's history. Its calls count from the first line that names its own thread.
- **Edge case 3.** A transcript holds no call. The run has 0 calls. With no line tmb can read, the count stays empty.

### Who served the model

**A run's and a session's `provider` is the word the host itself gives for it, never derived from a model's name, a login, the environment or a key ([TRAJECTORY.md](TRAJECTORY.md#runs)).**

| Host | What names it | Else |
|---|---|---|
| Claude Code | The last `api-request-route` line of the session's own transcript that names one, such as `anthropic`, read with its next prompt or its end. Claude Code writes the line in an interactive session and in one [tmb started](#a-worker-or-reviewer-on-another-host). A subagent's own transcript holds no such line, so its run gets its session's, read at its stop. Where the transcript of a run tmb started names none, the `provider` beside the model in its `result`, such as `firstParty` | Unknown, as with `unrecorded`, Claude Code's word for a route it did not record, and in a version that writes no such line |
| Codex | `session_meta.model_provider` in the thread's own rollout, such as `openai` or the name of a provider the user configured. It is read with the tokens, so a session's comes with its next prompt or its end | Unknown |
| Antigravity | Nothing in its hooks, transcript or output | Always unknown |

- **Edge case.** Claude Code's `result` also names an `apiKeySource`, a service tier and a region, and its `api-request-route` line a `credential`. None is a provider, so tmb takes none of them as one.
- **Edge case.** Claude Code uses two words: `firstParty` in a `result` and `anthropic` in a transcript. tmb stores each as given, so runs of an older version may hold the first and newer ones the second. The transcript is read first, so the `result`'s word is kept only on a run whose transcript named none. Both give [the same prices](TRAJECTORY.md#whose-prices-make-an-amount).
- **Edge case.** A forked Codex subagent's rollout holds a copy of its parent's `session_meta` too. The first one, its own, counts.

## When an agent last did something

**The adapter answers with a time or with "cannot tell", and never guesses.** It reads when a file was last written, never what is in it, and it never fails the caller. What the engine makes of the answer is in [TRAJECTORY.md](TRAJECTORY.md#10-stuck-work-is-listed-never-ended).

| Host | What is read for a subagent | What is read for a session | Which subagent is on the run |
|---|---|---|---|
| Claude Code | The last write of `<session id>/subagents/agent-<agent id>.jsonl`, under `projects/<project>/` in `~/.claude` or the folder `CLAUDE_CONFIG_DIR` names | The newest write of the session's own transcript and its subagents' | The worker whose call of a tmb tool named the run's task, or the subagent whose resume reopened the run |
| Codex | The last write of its rollout, `sessions/<year>/<month>/<day>/rollout-<time>-<thread id>.jsonl` in `~/.codex` or the folder `CODEX_HOME` names | The same, for the session's own thread | The one its start bound to the run |
| Antigravity | Cannot tell | Cannot tell | The one its start bound to the run |

- **Example.** A Claude Code worker calls `task_brief` for its task, so the record holds its agent id. Two hours later the planner lists the stale runs, and the adapter finds that agent's transcript, last written 95 minutes ago.
- **Edge case 1.** A Claude Code reviewer or created agent names no task in a call that is recorded, so the record does not hold its id while it runs, and the answer is "cannot tell". So it is for a worker that stopped before its first call.
- **Edge case 2.** A transcript was deleted, or the host's folder is elsewhere. The answer is "cannot tell".

## What the host can deny

**What the host cannot raise or deny, a later gate catches.** The adapter reports the limit and nothing switches over.

| Question | Claude Code | Codex | Antigravity |
|---|---|---|---|
| Can it deny an action? | Yes, from the project's settings, inside subagents too | Yes, from the user's Codex `hooks.json`, in a headless run and inside its subagents too | Yes, from the project's `.agents/hooks.json`, in a headless run and inside subagents too: a PreToolUse hook answers `{"decision":"deny","reason":...}`, and agy gives the model the reason. A workspace hook that crashes, times out or prints no JSON fails open |
| When does it ask tmb? | Only for the tools named in [tmb's own events](ENGINE.md#tmbs-own-events) | The same tools: a subagent's start is its `spawn_agent` call, whose gate reads the task from the plain `task_name` (`task_<id>` or `feature_<feature id>`), because Codex encrypts the call's `message` before the hook sees it (the adapter's `spawnName` gives the exact name, which task_start's and feature_brief's answers carry as `spawnName`, and a denied spawn lists up to five valid ones with their titles), and SubagentStart and SubagentStop name the subagent. Also `apply_patch`, for a role with no edit right | The same tools: a subagent's start is PreToolUse of `invoke_subagent`, whose `TypeName` is the role and whose `Prompt` holds the start line in plain text. agy starts a subagent without waiting for it, and PostToolUse of `invoke_subagent` names the new subagent's `conversationId` in its result, which binds the run; that conversation's Stop ends it, unless its `fullyIdle` is false. A tool server's call reaches hooks as `call_mcp_tool`, with `ServerName`, `ToolName` and `Arguments`. Also `edit_file` and `write_file`, for a role with no edit right, and `define_subagent`, which is denied from any agent: tmb's subagents are the project's roles in `.agents/agents`, started with `invoke_subagent`, and an agent defined at run time would sidestep them |
| Does it name the agent that makes a call? | Yes | Yes: inside a subagent a hook's input names its `agent_type`, the role, and its `agent_id`. The main agent's names no `agent_id`, and an `agent_type` only in a session started with `--agent`: its events are then judged in that role when it is the worker, the reviewer or a created role, as a session that [claimed a run](#a-worker-or-reviewer-on-another-host) is in its run's | Not by role: each hook's input names its `conversationId` and the main agent's as `rootConversationId`, so a subagent's differ. The adapter knows a subagent's role from the `invoke_subagent` call that started it |
| Which project does an event belong to? | The one the host opened, `CLAUDE_PROJECT_DIR`; else the `cwd` in the event's input; else tmb's own working folder. From that folder tmb walks up to the nearest one that holds a record, and stays there when none does | The `cwd` in the event's input: Codex sets no variable that names the project. tmb walks up from it the same way | The `cwd` in the event's input, the project agy opened; agy runs the hook from `.agents/`, so not its own folder. tmb walks up from it the same way |
| Which folder was the session launched in? | The `cwd` in the session start's input, kept as the session's [`launch_folder`](TRAJECTORY.md#sessions); none when the input holds none | The same. tmb's own working folder, which finds the project when the input holds no `cwd`, is never taken for it | The `cwd` in the session start's input, else its first workspace path; none when it holds neither |

- **Example.** The engine refuses a worker's start. The adapter turns the refusal into the host's own deny, with the reason.
- **Edge case 1.** The host raises no event for an action. agy has no session end event, so an Antigravity session's row ends at its last turn's end, not when its process ends. The close and the push check every change, whatever the host raised.
- **Edge case 2.** An event's input names a `cwd` outside the project the host opened, such as a test's temporary folder. The adapter still answers for the opened project. A folder with no record is allowed with nothing recorded, so trusting that `cwd` would let the gates fail open; the opened project's record makes them fail closed ([ENGINE.md](ENGINE.md#gates-fail-closed)).
