---
name: tmb-docs
description: Writes a docs-only change in its task's worktree and closes the task. Use when the user says "document this", "update the README", "write up the design" or "fix the docs", or when a code change leaves a doc out of date. Covers one fact in one place, links instead of copies, and docs kept in step with the code. Do NOT use for a change to behaviour (use tmb-software-planning instead), authoring agent prompts or installing or evaluating a skill (use tmb-prompt-engineering instead), checking the docs, prompts or skills for contradictions (use tmb-review (references/doc-review.md) instead) or a refused close (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Writing a docs change

A docs task changes only docs or prompts and no program behaviour, and you write it yourself; anything else goes to a worker. tmb-software-planning scopes the task and starts it; this skill writes it and closes it.

## Instructions

Copy this list into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
- [ ] It is a docs task (Step 1)
- [ ] The brief read, the work in its worktree (Step 2)
- [ ] Every page that states the fact found (Step 3)
- [ ] Each claim checked against the code or a decision, and stated in one place (Step 4)
- [ ] Committed, then closed with each criterion marked (Steps 5-6)
```

### Step 1: Confirm it is a docs task
Decide from what the change touches, before tmb-software-planning starts the task:

| The change | Kind |
|---|---|
| A README, a guide, a design doc, a changelog or a diagram, alone | `docs` |
| A prompt, skill or role file: words an agent reads | `docs`: you write it; the code around it (a loader, tests) is a `code` task |
| A doc and the code it describes, known when the task is planned | `code`: name the doc in the worker's files and give it a criterion, so the two land in one commit |
| A page that the branch's finished code made false, and no task named | `docs`, on the same branch before its review opens: tmb-software-planning (references/delivery.md, "Correct the docs") |
| A config value or a switch in a data file that changes what a program does | `code`: it changes behaviour, whatever the file's type |

### Step 2: Read the task's brief
Call MCP tool: `task_brief`
Parameters: id (the docs task tmb-software-planning started)
Wait for: its intent, files, criteria and worktree. Work in that worktree, never in the main folder: the main folder may hold the user's own changes.

### Step 3: Find every place the fact lives
Read the code and the docs the change touches in the worktree. To find other pages that state the fact:
Call MCP tool: `code_graph_find`
Parameters: query (the fact's key terms), task_id (from Step 2)
Compare `freshness.task.commit` with the worktree's HEAD. For uncommitted changes, a mismatch, or missing or incomplete results, search and read the relevant source and docs in the worktree.
A page you know states the fact and the graph misses:
Call MCP tool: `code_graph_feedback`
Parameters: lookup `code_graph_find`, query, detail (the page it missed)
Wait for: the miss recorded; then search the docs folder for the fact.

### Step 4: Write it by these rules

| Rule | Why | Example |
|---|---|---|
| Each claim rests on the code or a decision on the issue | A doc that guesses is wrong the day it lands | "Orders over $50 ship free" is checked against the shipping code first |
| One fact lives in one place; other pages link to it | Two copies drift, and a reader cannot tell which holds | The config options live in the reference page; the install guide links there |
| Change a fact where it lives, then fix the links to it | Patching every copy keeps the drift | A renamed option changes in the reference page; the guide's link text follows |
| Each doc serves one reader | A page for two readers serves neither | Usage docs name the commands a user types; design docs say what the parts are and why, and leave function names to the code |
| A rule comes with an example and the edge case where it bends | A reader copies the example and meets the edge case first | "Dates are in UTC. Example: 2026-03-01T09:00Z. Edge case: a date with no time is midnight UTC." |
| Delete before you add | A stale paragraph patched with a caveat still misleads | A section on a dropped feature is removed, not marked "deprecated" |

### Step 5: Commit in the worktree
Run `git -C <worktree> add -A` then `git -C <worktree> commit -m "<what changed>"`, with the worktree from Step 2 and the message in the project's own convention as `git log` shows it.
A pass prints the new commit; "nothing to commit" means no file changed: check you edited the worktree, not the main folder.

### Step 6: Close it
Call MCP tool: `task_close`
Parameters: id (from Step 2), checklist (one entry per criterion: item, its number in the brief from 1; done, true or false; note, one line: what proves it, or why it could not be finished)
Wait for: the checks pass and the task lands: fast-forward merged into the feature branch, where the reviewer sees it with the rest. An item marked not done keeps the task in progress. A refusal: tmb-recovery.

## Examples

Example 1: a new option
User says: "Document the new --preview option of import."
Actions:
1. tmb-software-planning starts a `docs` task; `task_brief` gives its worktree.
2. `code_graph_find` "import options" finds the options table in the README and a word-for-word copy in `docs/guide/importing.md`.
3. Add --preview to the README's table, replace the guide's copy with a link, commit, `task_close`.
Result: the README's table gains --preview with one example run; the guide links to that table instead of copying it.

Example 2: a doc left behind by code
User says: "The guide still names the old config option."
Actions: a `docs` task on the same feature branch → fix the reference page and its links → commit → `task_close`.
Result: the docs and the code land in one pull request.

## Troubleshooting

Error: `task <id> is a docs task, but its change touches files that are not prose, data or images, so it stays in progress. …`
Cause: part of the change is code.
Solution: follow tmb-recovery: that part moves to a `code` task for a worker.

Error: the doc and the code disagree, and nothing says which is meant
Cause: the doc may be the design and the code the mistake.
Solution: ask the user before you change either.

Error: `code_graph_find` misses a page you know states the fact
Cause: the graph did not index it.
Solution: record it with `code_graph_feedback`, and search the docs folder for it.
