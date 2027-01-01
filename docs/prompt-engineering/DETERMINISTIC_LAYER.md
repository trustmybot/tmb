# Deterministic layer

The rules for moving tmb doctrine out of prompts and into code: the layers, what each guarantees, which layer covers which interaction, and how to add a deterministic check. How to write the prompts that stay in layer 6 is in the guide, [`PROMPT_ENGINEERING.md`](PROMPT_ENGINEERING.md).

> **If a run of fixed steps, with no judgment between them, could fail because the LLM forgot, misordered, or misunderstood one, those steps do not belong in a prompt. They belong in a deterministic layer, usually one tool, and the prompt keeps one step that calls it by name. What stays in a prompt is the judgment and the recipe that orders the tools around it.**

## The 6 layers (hardest → softest)

| # | Layer | What it is for | What it guarantees |
|---|---|---|---|
| 1 | **Engine** (behind the tool server and the command line) | Role-bound tool access, input validation, server-side defaults for omitted args, and atomic composite tools that run a multi-step workflow as one call. | Wire-level rejection (`is_error: true`) regardless of prompt content; a composite's steps land together or not at all. |
| 2 | **Gates** | git's own hooks first (pre-push refuses an unreviewed push to the base branch), then the few host hooks an adapter writes: PreToolUse blocks an agent start until its prerequisite holds, ties a worker's brief or close to its worktree, and on Claude Code denies `session_message` to a subagent; SubagentStop records the run's end; PostToolUseFailure ends the run of an agent start that failed; SessionStart and UserPromptSubmit inject context; SessionEnd ends the session's row; FileChanged wakes an idle session for a request, its final outcome, the user's message to every session or a comment by a login in `wake_from`, and CwdChanged keeps the session's wake file watched after its folder changes. No hook guards each edit. | A block or side effect runs outside the LLM's context, whatever the prompt says. A fail-closed gate also denies when it errors or runs out of time; a fail-open gate lets the call through then. Injected context is advisory: it reaches the model but compliance stays at layer 6. |
| 3 | **Role file** | The tool list in each role file, written by the host's adapter from what the role may do. | The host withholds the listed tools at spawn. Claude Code does. |
| 4 | **Schema constraints** | `CHECK`, `UNIQUE`, `NOT NULL`, FK on the record's database. | Rejects malformed writes at the storage layer, including raw-SQL bypasses of MCP handlers. |
| 5 | **Skill `paths:`** | Skill auto-loads when matching files are in the active context. | Soft — reduces prompt noise; the model can still ignore loaded content. tmb's own skills set no `paths:`; each loads on its description. |
| 6 | **Prompts** | The role prompts in `prompts/roles/` and the skills: the judgment, and the recipe that orders the tools. | None — accept the compliance ceiling. |

**Doctrine: prefer the hardest layer that fits.** Layer 6 is the fallback, not the default. Move a constraint to a harder layer as soon as the softer layer it sits in fails to enforce it.

The layers stack: a rule a prompt states should also be caught by a harder layer, so a dropped prompt line fails loudly (a block, a rejection) instead of silently. Layers 1 and 4 and git's pre-push hook hold in every host configuration; the rest of layer 2 depends on the host firing tmb's hooks.

Source of truth for each layer's implementation: the gate's rules in `src/engine/hooks/decide.ts` and `src/engine/hooks/push-gate.ts` (each host's hooks are wired under `src/adapters/`), tools under `src/engine/tools/handlers/`, role files from `prompts/roles/` and `src/engine/team/roles.ts`, constraints in `src/engine/record/schema.ts`, tmb's settings in [`CONFIG.md`](../architecture/CONFIG.md).

## What stays in layer 6

Recognizable by the verb. **Anything that is *classifying*, *composing*, or *weighing novel context*.**

| Verb class | tmb examples |
|---|---|
| **Classify / decide** | "Is this an architectural change?" "Is this scope creep?" |
| **Draft / compose** | Spec body, commit messages, issue descriptions, Q+A wording, discussion notes |
| **Weigh / trade off** | "Should I raise this concern with the user?" "Is the simpler alternative acceptable?" "Should the scope split into multiple tasks?" |
| **Synthesize from novel context** | Code review qualitative assessment, consultant-style analysis (a consultant is a created agent) |
| **Recognize patterns in unfamiliar input** | "Does this diff match the spec?" "Is this a regression in the diff?" |
| **Order the tools around a judgment** | "Read the issue with `issue_get`; when the goal is vague, ask the user; then draft the scope with `code_graph_scope`": the recipe a skill over tmb's tools holds, each fixed step naming its tool |

Code cannot replace these: each needs judgment in context, and the possible inputs are open-ended.

## What migrates out of layer 6

Recognizable by mechanism. **Anything that is *sequencing* fixed steps with no judgment between them, *defaulting*, *constraining*, or *measuring* against a stable specification.**

| Pattern in prompt prose | Migrates to |
|---|---|
| "Then call X with Y" (multi-step, no judgment between the steps) | Layer 1 atomic composite |
| "If config has X, use it; otherwise default Y" | Layer 1 server-side default |
| "Tool X is forbidden for role Y" | Layer 1 role check |
| "Validate input matches schema" | Layer 1 input validation, or a layer 4 constraint |
| "Probe the environment for X, Y, Z" | Layer 1 tool that runs deterministic code |
| "Don't proceed until Z has happened" | Layer 2 PreToolUse block |
| "After A, always do B" (no judgment between) | Layer 1 composite; a layer 2 PostToolUse side effect is Planned |
| "Use this file naming / commit format" | A check at task close; tmb has no lint hook on each edit |

## The boundary test (apply this to any prompt line)

For every numbered step or imperative in a skill or a role file:

1. **Strike the verb.** Is what remains a *fact about the world* (file exists, role has access, value is X)? → migrate. Is it a *judgment* (is this good, what should I write)? → keep.
2. **Imagine the LLM dropping this line.** Does the workflow break in a deterministic way (test fails, hook blocks, server rejects)? If not, only the prose guards against the mistake: build a check that catches it.
3. **Count the steps.** Failures compound in a multi-step workflow: if the model follows each step with probability p, an N-step procedure succeeds with probability pᴺ. Fixed steps with no judgment between them become one tool, and the prompt keeps one step that calls it by name.

| N (steps) | P(success) at p=0.95 | P(success) at p=0.90 |
|---:|---:|---:|
| 1 | 95% | 90% |
| 3 | 86% | 73% |
| 5 | 77% | 59% |
| 7 | 70% | 48% |

A composite turns N steps into one: the model decides once to make the call, and code runs the steps.

## Coverage matrix

The "Layer" column names the **strongest currently deployed** layer for each interaction. `6 only` means prompt-only — relies on LLM compliance. tmb gates the outcome, so a rule the plugin guarded at each step is checked at a gate instead, and the row names it: close, review or push. Which file implements a row lives in the sources named above.

### Planner (bro)

| Interaction | Layer |
|---|---|
| Session start: the planner's role, the open work and the empty settings injected | 2 (injection) |
| A docs task changes only docs file types; any other file refuses its close | 1 (close) |
| Every code change goes to a worker | 6 only |
| The planner's docs task commits pass the same checks and merge gate as code; how they are reviewed is in [3_TASKS.md](../flows/3_TASKS.md#docs-task) | 1 (close) + 2 (push) |
| The main folder never switches onto a branch an open task owns | 6 only; the close reports what changed in the main folder |
| A skill installs only after the user approves that candidate: `tmb skill install` runs only on a terminal after a typed yes | 1 (command line); the registry is Planned (trustmybot/tmb#112) |
| The planner's open work restored from the record at each session start | 2 (injection) |
| The repo's `.git/info/exclude` keeps tmb's project folder and files out of git, and `.gitignore` is not edited | 1 (init) |
| tmb cuts every task branch and worktree; a worker starts only on a task whose worktree is ready | 1 + 2 |
| Feature branch cut from the fetched base branch | 1 |
| Base branch brought into a feature branch before its review | 1: the verdict, except a panel's ruling, and with tests of its own to run, the opening of a review and the waiver, are refused on a tip that lacks the base, unless a merge queue on the base lets the review hold without it ([3_WORKFLOW.md](../flows/3_WORKFLOW.md#when-the-base-moved)) |
| Worktree cleanup on task close | 1 (close) |
| The code graph read before a task starts | 6 only |
| A decision recorded for every task | 6 only |
| A project skill's files change only with the user's approval (`tmb skill install` and `remove`); a created agent's only through the planner's recorded call | 1 |
| A tool call's `role` is one of the three agent roles or one the project created, and defaults to the role the host was set up in | 1 |
| Feature branch, task start and abandon, settings and areas are the planner's tools by default: the user shares the feature branch and settings ones, and only a grant gives the others to another role | 1 |
| The planner opens a pull request only once a pass or the user's waiver covers the tip | 6 |
| Sync: the remote's issues, comments, milestones and pull requests read in before the planner's issue reads; a change to a mirrored issue written to the remote before it is recorded | 1 |
| Verify-context before answering, voice | 6 only |

### Worker

| Interaction | Layer |
|---|---|
| Started only when its prompt names an open task whose worktree is ready | 2 |
| A role's model and effort written into its role file; no effort per task | 3 |
| Rework after a failed review | 6 only |
| Runs in the task's own worktree, which tmb cut or adopted from the host | 1 + 2 |
| Its start and stop recorded as a run | 2 |
| Cannot create branches | 6 only |
| Its commit builds on the task's base commit | 1 (close) |
| Reads its brief before any other call | 6 only |
| Writes only under its task's worktree | 3 (Claude Code); the close reports what changed in the main folder |
| Lint and other project checks | 1 (close), not on each edit |
| Planner-only tools refused | 1 |
| Tool calls name the caller's role | 1 (`human` or a malformed role name is refused); passing its own role is 6 only |
| Never records its own verdict | 1 |
| Close runs the project's and the task's checks on the committed work; refuses on any failure | 1 (close) |
| Close refuses a commit that writes a doc line with an automated check finding of the rules scan | 1 (close) |
| Edits stay inside the spec's files | 1 (close, reported and not refused) + review |
| No hardcoded value or branch that only serves a test ([3_TASKS.md](../flows/3_TASKS.md#guarding-against-special-cased-code)) | 1 (close: the repo's lint) + review |

### Reviewer

| Interaction | Layer |
|---|---|
| Its start recorded as a run, which a verdict needs | 2 + 1 |
| A task reaches a review only after its checks passed at close | 1 (close) |
| Push blocked unless a pass or the user's waiver covers the pushed commits | 2 (push) |
| The reviewer role is the caller's word, checked against an open reviewer run on that host | 1 |
| Recording a verdict is the reviewer's alone, except the planner's ruling on a [panel review](../flows/3_WORKFLOW.md#panel-review) | 1 |
| A verdict is taken only on the branch's current tip | 1 |
| On a fail the planner starts fix tasks | 6 only |
| Cannot edit code (read-only review) | 3 (Claude Code) |
| Diff-level judgment: whether a behaviour change the probes show is a bug | 6 only |
| Special-casing judged against the spec's rule, including existing test lines changed alongside code, which the reviewer lists with git | 6 only |

### Consultants

A consultant is one kind of created agent, recorded and harnessed like the worker and the reviewer ([`4_EXTENDING.md`](../flows/4_EXTENDING.md)). It reads and advises through notes on an issue: tmb refuses it a decision and every permission beyond reading and notes.

### Universal

| Interaction | Layer |
|---|---|
| A push that brings onto the base branch a commit no review or waiver covers is refused, typed by hand too | 2 (push) |
| Only a role that holds a permission takes its step: one permission table, one check | 1 |
| An action of the user's own rows runs from the command line only on a terminal, after a typed yes | 1 |
| The gate denies when it cannot read the record | 2 |
| Naming conventions, commit subjects, mechanical code-quality patterns | 1 (close) where the project's checks cover them; else 6 only |
| Specs live in the record: a task starts only through the tool that records its spec | 1 |
| The planner's role injected in every session | 2 |
| Project map at session start | 2 |
| Pull request comments brought in and named at session start; sorting them stays the planner's judgment | 2 |
| A close as one composite: checks, fast-forward merge, backup push | 1 |

## How to add a deterministic check

1. Identify the failure mode. What's the bad thing if the LLM doesn't comply?
2. Pick the hardest layer that fits ([The 6 layers](#the-6-layers-hardest--softest)).
3. Implement it in that layer's source (see above) with a test; a layer 4 change to an existing table also needs its migration.
4. If the guard covers version-control commands, put it in git's own hook, which holds whatever was typed. tmb reads no shell command.
5. Rules compare tmb's own role names: each adapter turns its host's agent name into one first, and a rule that silently skips a role it cannot name is a disabled safety gate.
6. Update the coverage matrix. A layer 6 row notes that it may need promotion.
7. **Moving a rule to a softer layer needs its reason in the PR.**

## Prompt cache zones

Claude Code's prompt cache matches from the start of the assembled prompt and stops at the first byte that differs. tmb orders its context in three zones so the stable prefix stays as long as possible:

| Zone | Content | Stability |
|------|---------|-----------|
| **A — stable identity** | The planner's role (`prompts/roles/planner/ROLE.md`), tool descriptions, fixed across all sessions and users | Stable |
| **B — semi-stable bodies** | Skill bodies, which change only on tmb updates | Semi-stable |
| **C — volatile hook tails** | Hook-injected context (counts, banners, branch, last commits), which changes every session or turn | Volatile |

**Contract for hook authors:** a hook that injects `additionalContext` puts its stable descriptive text first and its volatile fields at the tail of its own output, because a hook that opens with a volatile line breaks the cache for everything after it. Volatile fields include the branch name, commit and dirty-path counts, open-issue and pending-task counts, recent commit messages, the record's and tmb's paths, and any timestamp or PID.

In tmb three hook commands inject context. At session start the role is one hook's text and the record's sections another's, with the list of changes made outside the chat last. The prompt-submit hook adds that list only when it has something new. Where supported, it sends [changed Planner guidance once](../flows/1_INSTALL.md#planner-guidance-in-an-open-conversation), before the update notice and turn context when all fit. Notices and turn context get space first. Claude Code places the hook's output after the user's message, at the very tail. Review holds both to this order.

Codex uses the same `PreToolUse` hook for listener renewal and TMB gates. The adapter parses the hook input once and only interprets gate arguments for the named spawn, edit and lifecycle tools or the TMB tool-call wrapper. Ordinary tools in open sessions renew the listener through the same hook. Codex's sandbox governs shell commands.

Outside-change context keeps the remote author and role, the author's post link when available, and any claim instructions on the item, including when the item is shortened. The section sets out the trust rules once. When a host byte budget cuts a telling, the omitted changes remain queued. The 20-line summary names retrieval tools and leaves overflow failures queued for a later telling.

## See also

- [`PROMPT_ENGINEERING.md`](PROMPT_ENGINEERING.md) — how to write and grade the layer 6 prompts.
- [`PROMPT_FILES.md`](PROMPT_FILES.md) — which file a layer 6 prompt goes in.
- [`ROLES.md`](../architecture/ROLES.md) — agent roles and boundaries.
- [`FLOWS.md`](../flows/FLOWS.md) — workflows: who acts, what each step guarantees, and the state each flow leaves.
- [the schema in `TRAJECTORY.md`](../architecture/TRAJECTORY.md#details-schema) — schema.
