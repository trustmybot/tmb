---
name: tmb-onboarding
description: Sets up a project for tmb - applies the base branch, the checks and the shared folders you recommend, and tmb's defaults for the user's GitHub login, issue sync, whose mentions count and the issue lists, then tells the user what was set, and asks only what has no good or sure value, such as which of several logins is theirs. Use when the session start says the project's settings are not set, as after tmb init, before any other work, when it says issue sync or the issue lists are not set yet, and when the user asks to change the models, the base branch, the checks, the shared folders, their login, issue sync, the issue lists or how tmb updates itself ("change the models", "use main instead", "run lint on close", "ask me before you update"). Do NOT use for the project's areas, which come once the code graph is built (use tmb-code-graph-knowledge instead).
metadata:
  mcp-server: tmb
---

# Onboarding the project

Whatever has a good default is set without a question, and you tell the user afterwards what was set. The base branch, the checks and the shared folders are yours to work out. The account, issue sync, whose mentions count and the issue lists are tmb's defaults, which you apply as given. The models stay the ones `tmb init` stored until the user wants others (Step 5). tmb ranks what may be asked, in two groups, the remote's and the workspace's; you judge which questions this project needs, and mostly it needs none. tmb writes the cards, you show them.

## Instructions

Copy this list into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
- [ ] tmb's defaults and the questions that may be asked read (Step 1)
- [ ] The base branch, checks and shared folders worked out for every repo (Step 2)
- [ ] Those and tmb's defaults stored (Step 3)
- [ ] The dependencies installed in the main folder (Step 3)
- [ ] The checks nobody named tried on the base branch, and those that pass stored (Step 3)
- [ ] The questions worth asking picked, and answered by the user (Step 4)
- [ ] The user told what was set, and that they can change it by asking (Step 5)
```

### Step 1: Read the defaults and what may be asked
Call MCP tool: `settings_questions`
Parameters: none
Wait for: tmb's `recommended` values for what is still unset (the account, issue sync, whose mentions count under participating, the issue lists, the base branch and the checks), what `no_question` says to do with them, `may_ask`, the questions by group with the most harmful to get wrong first, each with its id, what tmb `sets` (null for no value) and what it `found`, and `unread_lists`, the repos whose lists could not be read.

### Step 2: Work out your values
From Step 1 and from the project's CI and scripts: the branch pull requests merge into, and the commands that test, type-check and lint. From the project's install step: the shared folders, such as `node_modules` or `.venv`. In a workspace of several repos, each repo has its own.

Call MCP tool: `settings_get`
Parameters: none
Wait for: `detected.check_details`, in a workspace under each repo of `detected.repos`, and `check_notes`, the CI tmb did not read and what it left out: read that CI yourself. Sort the checks:

| The check | What you do |
|---|---|
| `proven` is true: the repo or its CI names it | Store it in Step 3. |
| `proven` is false: a usual command of the language that nobody named | Try it in Step 3 first, also when `recommended` holds it. |
| It has `missing`: its tool is not on the machine | Do not store it. Tell the user the tool and how to install it (Step 5). |

Read the repo's lint config too. Where its linter lacks rules for magic numbers and repeated literals, such as ESLint's `no-magic-numbers`, `sonarjs/no-duplicate-string` or Ruff's `PLR2004`, recommend turning them on in that linter: the user decides, and a task changes the config. No lint tool of tmb's is added, and a repo with no linter gets no recommendation.

### Step 3: Apply the values
Call MCP tool: `settings_set`
Parameters: base_branch, checks, shared_folders (from Step 2); in a workspace, only `repos`, with each repo's base_branch, checks and shared_folders under `repos`. Pass the account, sync, labels, types and fields that `recommended` holds as they are, with no word from the user, unless the user already said otherwise, and leave out what you ask in Step 4; in a workspace, a repo's lists go in that repo's same `repos` entry
Wait for: the stored settings. Leave the checks not proven out of this call. Then install the dependencies in the main folder, so every task worktree has folders to link.

When Step 2 left checks to try, Call MCP tool: `check_dry_run`
Parameters: commands (the checks not proven whose tool is there); in a workspace, `repo`, one call for each
Wait for: each command's result on the base branch. Then `settings_set` with checks, the list in force and the commands that passed; leave out each that failed, and say so in Step 5. In a workspace, pass the repo's whole `repos` entry again.

### Step 4: Ask what needs the user
Read `may_ask` from the top of each group and pick a question only for one of these reasons:

| The reason | Example |
|---|---|
| Neither tmb nor what you read of the project gives a value. | `gh` is signed in as two logins, so tmb sets no account. |
| What you read makes tmb's value doubtful, and a wrong one would do harm. | tmb sets `main`, and the last pull requests merged into `dev`: pick `base_branch`. |
| Only the user may say yes to it. | `push_gate`: another tool's pre-push hook keeps tmb's push gate off. Pick it at the project's setup; after a no, only when the user brings it up. |

Else ask nothing: never fill a group for its own sake. Ask nothing about a value you worked out yourself in Step 2.

| The run | What you do |
|---|---|
| Attended, nothing picked | Ask nothing. |
| Attended, with questions picked | Call MCP tool: `settings_questions`, Parameters: ask (the ids you picked, at most four of each group). Show each group of `ask` in order, the remote's first, exactly as its `show` lays it out and as the `how` in it says: through your host's question tool, or in your message where `show` holds `text`. Then Call MCP tool: `settings_answer`, Parameters: answers (all of the user's answers, in one call, or some earlier where `how` says so). Never answer for them. When that question tool is missing, refused, cancelled or not answered in the time `how` gives, call again with the ids still open and `as_text` true, and show its text as it is; word no question yourself. Do what `then` says, and what `next` says when the answer holds it. Where the answer holds `push_gate`, tell the user for each repo whether the gate is on now, and why where it is not. Each good answer is stored: ask again only what `refused` names, never the whole set. |
| Unattended | Ask nothing and store no answer. Never add tmb's line to another tool's hook. Say in your answer that an unset account counts every issue as theirs, and that issue sync and the issue lists read as their defaults until a session the user attends sets them. |

### Step 5: Report
Where Step 1 gave `unread_lists`, pass it on: a later `settings_questions` recommends those repos' lists once they can be read.

Tell the user what you applied and why: the base branch, the checks, with those left out because they fail on the base branch or their tool is missing and how to install it, the shared folders, and each of tmb's defaults, such as the login taken as theirs and that everyone's issues and pull requests come in. Say you change any value when they ask. In an unattended run, name each value in your answer instead.

When the user asks for a change, Call MCP tool: `settings_set` with it:

| The user wants | What you do |
|---|---|
| Other models, a local one included | Call MCP tool: `settings_questions`, Parameters: ask (`role_model:worker` and `role_model:reviewer`, or the one they named; `may_ask` never lists them). Show the questions and pass the answers as in Step 4. When they pick a local model, `next` names the question on which one. |
| Another login, or several | Set `account` to it, or to the list. |
| Less from GitHub | Set sync `{"preset": "participating"}` for what involves them, or `{"preset": "ignore"}` for the least: their own and tmb's pull requests, and the issues tmb is asked to work on. Participating needs `account`: with none set, Call MCP tool: `settings_get`, offer the login under `detected.account`, or ask for theirs when it is null, and set both. Then call `settings_questions` again: its `recommended` holds whose mentions count. |
| Nothing from GitHub | Set sync `{"enabled": false}`; ignore still brings in the least. A preset set later needs `"enabled": true` beside it. |
| The remote's issue lists, or tmb's own | Set `labels`, `types` and `fields` to `"remote"`, or `labels` to tmb's default list, which `settings_get` gives while `labels` is unset; the user unsets it with Back to tmb's defaults on the dashboard's Labels page. |
| tmb to use their API key | Take none: a key belongs in the operating system's credential store or an environment variable. |

The user says "stop updating by yourself" or "ask me before you update": run `tmb update mode off` or `tmb update mode notify`; `tmb update mode auto` turns it back.

## Examples

Example 1: a fresh Node project
User says: "I just installed it here, set the project up"
Actions:
1. `settings_questions`; the CI runs `npm test` and `npm run lint` on pull requests into `main`.
2. `settings_set` with base_branch `main`, checks `npm test`, `npm run lint`, the recommended account `ann`, the login `gh` is signed in as, and sync all-activity; `npm ci` in the main folder.
3. Nothing is missing or doubtful, so you pick no question.
Result: `task_start` works, and the user has read what you applied and why.

Example 2: a project with its own labels
User says: "set this up, we already sort our issues"
Actions: `settings_questions` recommends labels and types `"remote"`, as the project has lists of its own → `settings_set` with them, and you say so.
Result: the project files its issues with its own lists, and nothing on the remote changed.

Example 3: two logins
User says: "set up this workspace"
Actions: `gh` is signed in as `ann` for one repo and `ann-work` for another, so tmb sets no account → `settings_questions` with ask `["account"]` → the user picks `ann` → `settings_answer`.
Result: one question, and the rest set and named.

Example 4: the user asks for a change later
User says: "run lint on close too"
Actions: `settings_set` with checks, the list in force and `npm run lint`.
Result: the next close runs both.

Example 5: other models
User says: "change the models, I want a local one for the worker"
Actions: `settings_questions` with ask `["role_model:worker", "role_model:reviewer"]` → the user picks "A local model" for the worker and keeps the reviewer's → `settings_answer`, whose `next` names `local_model:worker` → `settings_questions` with it → the user picks one of the models found → `settings_answer`.
Result: the worker's local model is stored with its server.

## Troubleshooting

Error: `settings_questions` says an id is `no question that may be asked now`, or a group `takes at most 4 questions`
Cause: the id is not in `may_ask`, or you picked too many. For a model's id, the refusal says why there is no question.
Solution: pick again from `may_ask`, leaving out those lowest in the group. Ask about the models in a call of their own.

Error: `settings_set` refuses a value
Cause: the refusal names it.
Solution: fix that value and call again.

Error: `settings_answer` says an answer `is not an answer` or `is not one of the questions settings_questions gave`, in `refused` or as an error
Cause: the answer is not one its card takes, or the cards differ from the ones shown. In `refused`, the other answers are stored; as an error, nothing is.
Solution: ask the user again only what was refused, as `next` says or with the answers the refusal names.

Error: `sync.preset = "participating" needs the account setting`
Cause: participating with no login set; it was not stored.
Solution: settle the login as Step 5's table says, then set both in one call.

Error: `workflow is no question: there is nothing to choose. …`
Cause: an answer to an old card; under `review_mode` the refusal says `review_mode`.
Solution: drop that answer; the others passed with it are stored.

Error: a worker reports a dependency that does not resolve
Cause: Step 3's install was skipped or is stale.
Solution: install in the main folder. If the worker marked the task failed, reopen it with `task_start` and `reopen`; then start the worker again.
