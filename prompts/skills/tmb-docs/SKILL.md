---
name: tmb-docs
description: Writes a docs change yourself in its task's worktree and closes it, keeping one fact in one place, links instead of copies, and docs in step with the code. Use when the work changes only the project's docs or prompts and no behaviour, such as a README, a guide, a design doc or a changelog, when the Human says "document", "update the README" or "write up", and when a code change leaves a doc that describes it out of date. Use it with the tmb-planning skill, which writes the task's spec. Not for a refused close: that is the tmb-recovery skill.
metadata:
  mcp-server: tmb
---

# Writing a docs change

A docs task changes only docs or prompts and no behaviour, and you write it yourself; anything else goes to a worker.

## Instructions

### Step 1: Pick the task's kind

| The change | Kind |
|---|---|
| A README, a guide, a design doc, a changelog or a diagram, alone | `docs` |
| A doc and the code it describes | `code`: name the doc in the worker's files and give it a criterion, so the two land in one commit |
| A config value, a switch in a data file, or a prompt line that changes what a program or an agent does | `code`: it changes behaviour, whatever the file's type |

### Step 2: Start it
Write the spec with the tmb-planning skill.
Call MCP tool: `task_start`
Parameters: the spec's fields, kind `docs`
Wait for: the task's worktree. Work there, never in the main folder: the main folder may hold the Human's own changes.

### Step 3: Find every place the fact lives
Read the code and the docs the change touches, then find each page that already states the fact.
Call MCP tool: `graph_find`
Parameters: query (the fact's key terms)
Wait for: the pages and symbols that hold them. A page you know states it and the graph misses: Call MCP tool: `graph_miss`, Parameters: lookup, query, detail; then search the docs folder.

### Step 4: Write it by these rules

| Rule | Why | Example |
|---|---|---|
| Each claim rests on the code or a decision on the issue | A doc that guesses is wrong the day it lands | "Orders over $50 ship free" is checked against the shipping code first |
| One fact lives in one place; other pages link to it | Two copies drift, and a reader cannot tell which holds | The config options live in the reference page; the install guide links there |
| Change a fact where it lives, then fix the links to it | Patching every copy keeps the drift | A renamed option changes in the reference page; the guide's link text follows |
| Each doc serves one reader | A page for two readers serves neither | Usage docs name the commands a user types; design docs say what the parts are and why, and leave function names to the code |
| A rule comes with an example and the edge case where it bends | A reader copies the example and meets the edge case first | "Dates are in UTC. Example: 2026-03-01T09:00Z. Edge case: a date with no time is midnight UTC." |
| Delete before you add | A stale paragraph patched with a caveat still misleads | A section on a dropped feature is removed, not marked "deprecated" |

### Step 5: Close it
Commit in the worktree.
Call MCP tool: `task_close`
Parameters: id (from Step 2)
Wait for: the task folds into the feature branch, and the reviewer sees it with the rest.

## Examples

Example 1: a new option
User says: "document the new --preview option of import"
Actions:
1. `task_start` kind `docs`.
2. `graph_find` "import options" finds the options table in the README and a word-for-word copy in `docs/guide/importing.md`.
3. Edit, commit, `task_close`.
Result:

```text
README.md: add --preview to the import command's options table, with one example run and its output.
docs/guide/importing.md: replace the copied table with a link to the README's, and add a step that runs --preview before the real import.
Edge case: --preview on an empty file prints "nothing to import"; the README shows it.
```

Example 2: a doc left behind by code
User says: "the guide still names the old config option"
Actions: `task_start` kind `docs` on the same feature branch → fix the reference page and its links → `task_close`.
Result: the docs and the code land in one pull request.

## Troubleshooting

Error: `task_close` refused on a file that is not a docs type
Cause: part of the change is code.
Solution: move that part to a `code` task for a worker.

Error: the doc and the code disagree, and nothing says which is meant
Cause: the doc may be the design and the code the mistake.
Solution: ask the Human before you change either.

Error: `graph_find` misses a page you know states the fact
Cause: the graph did not index it.
Solution: record it with `graph_miss`, and search the docs folder for it.
