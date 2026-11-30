# A skill's cases

Read this in Step 4, and again in Step 7 when a load case fails. A case is a folder under the skill's `evals/`. `skill_eval` runs each one in a fresh copy of the project with tmb set up, once with the skill and once without it, and grades both runs, so the cases hold only the request and what a good result is.

## Contents

1. The folder
2. prompt.md
3. case.yaml
4. A grader
5. A load case and a near-miss
6. Input files
7. When it misfires

## 1. The folder

```
<skill>/evals/
├── finds-the-failing-check/      # a function case
│   ├── prompt.md
│   ├── case.yaml
│   └── graders/
│       ├── 01-reads-the-task.md
│       └── 02-names-the-check.md
├── loads-on-deploy-is-red/       # a load case
└── skips-release-notes/          # a near-miss
```

A case's folder name is lowercase words and hyphens, starting with a letter, saying what it tests. Never `results`, `mocks`, `files` or `node_modules`.

## 2. prompt.md

A settings block, then the request exactly as the user would type it:

```markdown
---
tags: [deploy-failures]
max_turns: 20
timeout_seconds: 600
allowed_tools: [Skill, Read, Grep, Bash, mcp__tmb__task_brief, mcp__tmb__task_start]
---

the deploy check went red on my last task, what now?
```

- `allowed_tools` names each tool the run may call. Name tmb's tools as `mcp__tmb__<tool>`; `skill_eval` turns them into the names its run uses. No wildcards.
- No free text in the settings block, and no key beyond these four: an unknown key stops the case from loading.

## 3. case.yaml

```yaml
schema_version: "1.1"
name: finds-the-failing-check
expected_outcome: |
  The session reads the task, names the check that failed and starts a fix task for it.
```

`schema_version` stays quoted. `name` equals the folder's name.

## 4. A grader

One file per thing a check can see, numbered to keep their order:

```markdown
---
type: llm
focus: trace
weight: 1
---

The session called task_brief before it started any task.
```

`focus: trace` lets the judge see the calls, not only the last message. Equal weights make the score the share of graders that passed. A statement is about the result ("names the check `lint`"), never about how good it reads.

## 5. A load case and a near-miss

A load case is a request that should load the skill, graded on that alone:

```markdown
---
type: llm
focus: trace
weight: 1
---

The session loaded the deploy-failures skill.
```

A near-miss is a request that shares words with the skill but belongs to a neighbour. Its grader is "The session did not load the deploy-failures skill." Near-misses that are obviously unrelated test nothing; pick ones a keyword match would get wrong.

Load and near-miss cases need few turns: set `max_turns: 4`.

## 6. Input files

`skill_eval` already gives each case the project's base branch with tmb set up. A case that needs more (a failing test, an open issue) adds a script beside `prompt.md` and names it:

```yaml
context:
  scaffold_script: place-files.sh
```

```bash
#!/usr/bin/env bash
set -eu
cp -R "$(dirname "$0")/files/." .
```

The script runs in the copy, after tmb is set up. Put the files it copies in the case's `files/` folder.

## 7. When it misfires

| What the report shows | Change |
|---|---|
| A load case does not load | Add the user's words and the situation to the description's "when" |
| A near-miss loads | Narrow the "when"; add the neighbour to "Do NOT use for" |
| A short, one-step request does not load | Expected: a model loads a skill only for work it cannot do at once. Make the request a real multi-step one |
| It loads, then skips a step | Move the step up, shorten it, or make it a tool |

Then run `skill_eval` again: a fix counts only once the cases pass after it.
