---
name: tmb-onboarding
description: Sets up a project for tmb - applies the base branch, the checks and the shared folders you recommend, and gets the user's own answers for their GitHub login, for issue sync, for which issue lists to use, the remote's or tmb's, and for how each host is billed. Use when the session start says the project's settings are not set, as after tmb init, before any other work, when it says issue sync, the issue lists question or how a host is billed is not answered yet, and when the user asks to change the base branch, the checks, the shared folders, issue sync or how tmb updates itself ("use main instead", "run lint on close", "ask me before you update"). Do NOT use for the project's areas, which come once the code graph is built (use tmb-code-graph-knowledge instead).
metadata:
  mcp-server: tmb
---

# Onboarding the project

The base branch, the checks and the shared folders are yours to recommend and apply; you tell the user what you applied and why, and ask nothing about them. The account card says which GitHub login is theirs, issue sync decides how much of the GitHub repo the record brings in, under participating a second card decides whose mentions count, and the issue lists decide which labels, types and fields the project files its issues with, and how each host is billed is their answer for runs whose host's session file does not say, so all are the user's choice: tmb writes their cards, you show them.

## Instructions

Copy this list into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
- [ ] The questions read (Step 1)
- [ ] The base branch, checks and shared folders worked out for every repo (Step 2) and stored (Step 3)
- [ ] The dependencies installed in the main folder (Step 3)
- [ ] Every card answered by the user, or left at its default in an unattended run (Step 4)
- [ ] The user told what was applied (Step 5)
```

### Step 1: Read the questions
Call MCP tool: `settings_questions`
Parameters: none
Wait for: the cards for the user (the account while none is set and a login is known, issue sync, whose mentions count while participating is in force, the issue lists, each role's model, and how each host is billed), what `then` says to do with them, tmb's `recommended` values for what has no card, how to name the shared folders, and `unread_lists`, the repos whose lists could not be read.

### Step 2: Work out your values
From Step 1 and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. From the project's install step: the shared folders, such as `node_modules` or `.venv`. In a workspace of several repos, each repo has its own.

Read the repo's lint config too. Where its linter lacks rules for magic numbers and repeated literals, such as ESLint's `no-magic-numbers`, `sonarjs/no-duplicate-string` or Ruff's `PLR2004`, recommend turning them on in that linter: the user decides, and a task changes the config. No lint tool of tmb's is added, and a repo with no linter gets no recommendation.

### Step 3: Apply your values
Call MCP tool: `settings_set`
Parameters: base_branch, checks, shared_folders (from Step 2); in a workspace, only `repos`, with each repo's base_branch, checks and shared_folders under `repos`. Where `recommended` holds labels, types or fields, each `"remote"`, a repo with tmb's own lists on the remote, pass them as they are, in a workspace in that repo's same `repos` entry
Wait for: the stored settings. Then install the dependencies in the main folder, so every task worktree has folders to link.

### Step 4: Ask the user's questions

| The run | What you do |
|---|---|
| Attended | Where `settings_questions` gave `answers`, the user has answered in a form: pass them on as they are, and show only what `ask` still holds. Else show every card through your host's question tool, exactly as `settings_questions` laid it out. Then Call MCP tool: `settings_answer`, Parameters: answers (all of the user's answers, in one call). Never answer for them. When that question tool is missing, refused or cancelled, call `settings_questions` again with `as_text` true and show its text as it is; word no question yourself. When its answer holds `next`, call `settings_questions` again and ask the question it now adds. |
| Attended, the user picks participating with no `account` set, and no account card | Before `settings_answer`: Call MCP tool: `settings_get`, offer the login under `detected.account`, or ask for theirs when it is null. Set `account` with `settings_set` on the user's word, then store the answers. |
| Attended, with an account card | Pass its answer with the others; never `settings_set` it first, or the card is no longer asked. |
| Attended, and the user wants nothing from GitHub | Ignore still brings in the least: their own and tmb's pull requests, and the issues tmb is asked to work on. For nothing at all, Call MCP tool: `settings_set` with sync `{"enabled": false}` on the user's word, and leave the issue sync card out of `settings_answer`: any answer to it turns sync on. |
| Attended, and the user offers an API key | Take none: tmb needs only how the host is billed. Say a key belongs in the operating system's credential store or an environment variable. |
| Unattended | Ask nothing and store no answer. Say in your answer that an unset account counts every issue as theirs, that issue sync, the issue lists and the models read as their defaults until the user answers, and that a run's billing is unknown until then unless its host's session file says it. |

### Step 5: Report
Where Step 1 gave `unread_lists`, pass it on: those repos are asked about once their lists can be read.

Tell the user what you applied: the base branch, the checks and the shared folders. Say you change any value when they ask. In an unattended run, name each value in your answer instead.

The user says "stop updating by yourself" or "ask me before you update": run `tmb update mode off` or `tmb update mode notify`; `tmb update mode auto` turns it back.

## Examples

Example 1: a fresh Node project
User says: "I just installed it here, set the project up"
Actions:
1. `settings_questions`; the CI runs `npm test` and `npm run lint` on pull requests into `main`.
2. `settings_set` with base_branch `main`, checks `npm test`, `npm run lint`; `npm ci` in the main folder.
3. The account card proposes the login `ann`, the user takes it, and picks participating on the issue sync card → `settings_answer` with both.
4. Its `next` → `settings_questions` → the card on whose mentions count → `settings_answer`.
Result: `task_start` works, and the user has read what you applied and why.

Example 2: a project with its own labels
User says: "set this up, we already sort our issues"
Actions: `settings_questions` gives the lists card, "99 labels, 3 types", the remote's recommended; the user picks it → `settings_answer`.
Result: the project files its issues with its own lists, and nothing on the remote changed.

Example 3: the user asks for a change later
User says: "run lint on close too"
Actions: `settings_set` with checks, the list in force and `npm run lint`.
Result: the next close runs both.

## Troubleshooting

Error: `settings_set` refuses a value
Cause: the refusal names it.
Solution: fix that value and call again.

Error: `settings_answer` says an answer `is not an answer` or `is not one of the questions settings_questions gave`
Cause: the answer is not one its card takes, or the cards differ from the ones shown; nothing was stored.
Solution: ask the user again with the card's options.

Error: `settings_answer` says `sync.preset = "participating" needs the account setting`
Cause: the user picked participating with no login set or answered; nothing was stored.
Solution: ask for the login, on the account card when there is one, else as Step 4 says, then pass all the answers again.

Error: `workflow is no question: there is nothing to choose. …`
Cause: an answer to an old card; under `review_mode` the refusal says `review_mode`.
Solution: leave that answer out and pass the others.

Error: a worker reports a dependency that does not resolve
Cause: Step 3's install was skipped or is stale.
Solution: install in the main folder. If the worker marked the task failed, reopen it with `task_start` and `reopen`; then start the worker again.
