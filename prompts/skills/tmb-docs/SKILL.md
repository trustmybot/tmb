---
name: tmb-docs
description: For tmb's planner: when the work changes only the project's docs or prompts and no behaviour, such as a README, a guide, a design doc or a changelog, and when a code change leaves a doc that describes it out of date. How to write a docs task yourself in its worktree and close it, and what makes a docs change good: one fact in one place, links instead of copies, docs kept in step with the code, examples and edge cases, with one worked example. Use it with the tmb-planning skill, which writes the task's spec. Not for a refused close: that is the tmb-recovery skill.
---

# Writing a docs change

## 1. Pick the task's kind

A docs task changes only docs or prompts and no behaviour, and you write it yourself. Anything else goes to a worker.

| The change | Kind |
|---|---|
| A README, a guide, a design doc, a changelog or a diagram, alone | `docs` |
| A doc and the code it describes | `code`: name the doc in the worker's files and give it a criterion, so the two land in one commit |
| A config value, a switch in a data file, or a prompt line that changes what a program or an agent does | `code`: it changes behaviour, whatever the file's type |

## 2. Write it in its task

1. Write the spec with the tmb-planning skill and start the task with `task_start`, kind `docs`.
2. Work in the worktree that answer names, never in the main folder: the main folder may hold the Human's own changes.
3. Read the code and the docs the change touches before you write a line, and search the docs for the fact's key terms to find every place that already states it.
4. Commit in the worktree, then close with `task_close`. When the close is refused, the tmb-recovery skill says what to do.

## 3. What makes a docs change good

| Rule | Why | Example |
|---|---|---|
| Each claim rests on the code or a decision on the issue | A doc that guesses is wrong the day it lands | "Orders over $50 ship free" is checked against the shipping code before it is written |
| One fact lives in one place; other pages link to it | Two copies drift, and a reader cannot tell which one holds | The list of config options lives in the reference page; the install guide links to it |
| Change a fact where it lives, then fix the links to it | Patching every copy keeps the drift | A renamed option is changed in the reference page, and the guide's link text follows |
| Each doc serves one reader | A page for two readers serves neither | Usage docs name the commands and options a user types; design docs say what the parts are, where their boundaries run and why, and leave function names to the code, where they cannot drift |
| A rule comes with an example and the edge case where it bends | A reader copies the example and meets the edge case first | "Dates are in UTC. Example: 2026-03-01T09:00Z. Edge case: a date with no time is midnight UTC." |
| A doc moves with the code it describes | A doc that names a removed command misleads every reader after it | A pull request that removes an option also removes it from each page that names it |
| Delete before you add | A stale paragraph patched with a caveat still misleads | A section on a dropped feature is removed, not marked "deprecated" |

When a doc and the code disagree and nothing says which side is meant, ask the Human before you change either: the doc may be the design and the code the mistake.

## Example

The Human asks to document the new `--preview` option of the project's `import` command. The search finds the command's options in the README's usage table and copied, word for word, in `docs/guide/importing.md`.

```text
kind: docs
files: README.md, docs/guide/importing.md
change:
  - README.md: add --preview to the import command's options table, with one example run and its output.
  - docs/guide/importing.md: replace the copied options table with a link to the README's table, and add a step that runs --preview before the real import.
  - Edge case: --preview on an empty file prints "nothing to import"; the README shows it, and the guide's link leads there.
```
