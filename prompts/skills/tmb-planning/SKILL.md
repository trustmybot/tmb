---
name: tmb-planning
description: Turns a request into a task a worker can finish alone, by triaging reuse against build, reproducing a defect, scoping the files from tmb's code graph and writing a spec with sourced criteria and dry-run checks. Use before every task_start, and whenever the Human asks for a change, a feature or a fix ("add", "build", "make it", "this is broken"), even when the task looks too small to plan. Not for a task already started whose close or review failed: that is the tmb-recovery skill.
---

# Scoping a task and writing its spec

The worker and the reviewer judge the work from the spec alone, not from this conversation, so a spec built on a guess sends them after the wrong thing.

## Steps

1. **Read the goal.** Call `issue_get` with the issue the task serves. Success: its text and decisions; the newest decision is the one in force and beats the issue's first text. When the goal is vague, untestable or past what the Human asked, pin it down with the Human before you go on.
2. **Triage: reuse or build.** Ask whether something maintained already does the work, then record the call on the issue with `discussion_append`, kind `decision`, and one line of why.

   | What you find | What you do |
   |---|---|
   | A package the project can depend on covers it | Still a build: the spec depends on that package and says so in its assumptions |
   | The project already has code that does most of it | Build on it: name that code in the intent, from `graph_find` or `graph_symbol` |
   | Nothing fits | Build it from scratch |

3. **A defect: reproduce it first.** Reproduce it on the tip the fix lands on, the open feature branch or else the base branch, before `issue_create` or `task_start`. Record what you saw with `discussion_append`, kind `note`: the command and its output, or that it no longer happens and at which commit. A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.
4. **Scope from the code graph.** Load tmb's graph tools first if they are not loaded yet. Read a file only to settle what the graph cannot answer, and record each miss or wrong answer with `graph_miss`.

   | To learn | Call |
   |---|---|
   | The project's layout | `graph_map` |
   | Where a thing lives | `graph_find`, with `area` or `skip_areas` such as `["tests"]` to keep to one part |
   | What calls, imports and tests a symbol or file | `graph_symbol` |
   | A draft of the task's files and tests | `graph_scope`, with the objective and the symbols or files it is about |

   `graph_scope` reads the open feature branch; pass `feature` to the other lookups to read it too, and `task_id` to read an open task's commit.
5. **Name where new code lives.** When the task adds a module, a file or a folder, say in the intent which existing folder it belongs to and why, from `graph_map`'s layout: the worker follows the project's layout and does not invent one.
6. **Write the spec.**

   | `task_start` field | What goes in it |
   |---|---|
   | `intent` | What to change and why, in full. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. |
   | `files` | The files and folders in scope, from `graph_scope`'s draft and your judgment. |
   | `criteria` | 2 to 5 testable statements. Each ends with its source in brackets: the Human's words quoted, or the decision on the issue. A criterion with no source is an assumption: move it there or ask the Human. |
   | `checks` | Commands this task adds to the project's checks: the tests for the paths it touches, and the type check or lint where the project has one. Prefer the project's own scripts. |

   Split the task when it would pass 8 files, 8 checks, 5 criteria or about 5,000 characters of intent, so one worker run finishes it; each part's intent names the parts beside it. Then read the goal against the spec: each part of the goal maps to a criterion or an out-of-scope line, and no criterion reaches past the goal.
7. **Dry-run the checks.** Call `check_dry_run` with the `checks` you wrote. Success: each command runs and fails only for the missing work. A typo, a missing tool or a wrong path fails for a reason the worker cannot fix: correct the command and dry-run again.
8. **Start the task.** Call `task_start` with the spec. Success: its id, its worktree, and the open tasks that share a file with this one, as information: git settles an overlap at the fold.

## Examples

The Human: "add a CSV download to the orders report"
Calls: `issue_get` → `graph_find` shows the project already depends on a CSV library → `discussion_append` decision "build on the CSV library" → `graph_scope` drafts `src/reports/orders/` and its tests → `check_dry_run` → `task_start`.
Result:

```text
intent: Add a "Download CSV" button to the orders report, so finance can open the rows in a spreadsheet. The file holds the rows the report shows, with its current filters, one column per visible column, in the same order.
  Assumptions: use the CSV library the project already depends on; the file name is orders-<YYYY-MM-DD>.csv.
  Out of scope: other reports, scheduled exports, Excel files.
files: src/reports/orders/, tests/reports/orders/
criteria:
  - The button downloads a CSV of exactly the filtered rows shown on the page ["export what I'm looking at", the Human].
  - Columns and their order match the visible table [decision on the issue: same columns as the screen].
  - A value holding a comma or a quote opens as one cell in a spreadsheet [decision on the issue: reuse the CSV library].
checks:
  - npm test -- tests/reports/orders
  - npm run typecheck
```

The Human: "login is broken on Safari"
Calls: the login test run on the feature branch's tip passes in every browser it covers → `discussion_append` note with the run → no task.
Result: you ask the Human for the steps and the Safari version that fail.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `check_dry_run`: command not found | The tool is not installed in the main folder, or the script name is wrong | Use the project's own script, or install the dependency in the main folder |
| `check_dry_run`: a check passes already | It does not test the new work | Point it at the test the worker will write, or add a criterion it proves |
| `task_start` refused on a field | The refusal names the field | Fix that field and call again |
| `task_start` refused: the review mode is not set | Onboarding is not done | The tmb-onboarding skill |
