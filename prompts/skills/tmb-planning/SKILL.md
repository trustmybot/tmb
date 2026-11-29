---
name: tmb-planning
description: For tmb's planner: before each task_start, and when a defect is reported, before you file or fix it. How to triage the request (reuse or build), reproduce a defect, scope the task from tmb's code graph, and write its spec: intent with assumptions and what is out of scope, files, 2 to 5 success criteria that cite their source, and checks you dry-ran, with one example spec. Not for a task already started whose close or review failed: that is the tmb-recovery skill.
---

# Scoping a task and writing its spec

## 1. Read the goal

Read the issue the task serves with `issue_get`. Its newest decision is the one in force, and the spec follows it over the issue's first text. When the goal is vague, untestable or past what the Human asked, pin it down with the Human before you write a spec: a spec built on a guess sends the worker after the wrong thing.

## 2. Triage: reuse or build

Before you plan new code, ask whether something maintained already does the work.

| What you find | What you do |
|---|---|
| A package or library the project can depend on covers it | Still a build: the spec depends on that package and says so in its assumptions, instead of rewriting it. |
| The project already has code that does most of it | Build on it: name that code in the intent, from `graph_find` or `graph_symbol`. |
| Nothing fits | Build it from scratch. |

Record the call on the issue with `discussion_append`, kind `decision`, and one line of why: "reuse the date library the project already depends on", or "build: no package handles this file format".

## 3. A defect: reproduce it first

When the work is a reported defect, reproduce it on the tip the fix will land on, the open feature branch or else the base branch, before you file it with `issue_create` or start a task for it. Record what you saw on the issue with `discussion_append`, kind `note`: the command and its output, or that it no longer happens and at which commit. A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.

## 4. Scope from the code graph

Load tmb's graph tools first if they are not loaded yet.

| To learn | Call |
|---|---|
| The project's layout | `graph_map` |
| Where a thing lives | `graph_find` |
| What calls, imports and tests a symbol or file | `graph_symbol` |
| A draft of the task's files and tests, from the objective and the symbols or files it is about | `graph_scope` |

- `graph_scope` reads the open feature branch. Pass `feature` to the other lookups to read it too, and `task_id` to read an open task's commit.
- Pass `area` or `skip_areas` to `graph_find` and `graph_scope` to keep to one part of the project or leave one out, such as `["tests"]`.
- Read a file only to settle what the graph cannot answer.
- When the graph misses or answers wrong, record it with `graph_miss`.

## 5. Write the spec

The reviewer and the worker judge the work from the spec alone, not from this conversation, so everything they need is in it.

| `task_start` field | What goes in it |
|---|---|
| `intent` | What to change and why, in full. Then **Assumptions:** each default you picked where the goal is silent, matching the project's own libraries, test runner and layout. Then **Out of scope:** what a reader might expect that this task leaves out. |
| `files` | The files and folders in scope, from `graph_scope`'s draft and your judgment, in the project's own layout: source, tests, docs. |
| `criteria` | 2 to 5 testable statements, one per item. Each ends with its source in brackets: the Human's words quoted, or the decision on the issue. A criterion with no source is an assumption: move it to the assumptions or ask the Human. |
| `checks` | Commands this task adds to the project's checks: the tests for the paths it touches, and the project's type check or lint where it has one. Prefer the project's own test scripts, and commands that run the same on macOS and Linux. |

- **Dry-run each check** before `task_start`. It runs and fails only for the missing work, not for a typo, a missing tool or a wrong path: a check that cannot pass blocks the close for a reason the worker cannot fix.
- **Split the task** when it would pass 8 files, 8 checks, 5 criteria or about 5,000 characters of intent, so one worker run can finish it. Each part gets its own `task_start`, and its intent names the parts running beside it.
- **Read the goal against the spec.** Each part of the goal maps to a criterion or to an out-of-scope line, and no criterion reaches past the goal.

## 6. Start the task

Start it with `task_start`. Its answer names the open tasks that share a file with this one, as information: git settles an overlap at the fold. When `task_start` is refused, the refusal names the field or the state at fault: fix that and call it again.

## Example spec

A request to add a CSV download to an orders report, in a project that already depends on a CSV library:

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
