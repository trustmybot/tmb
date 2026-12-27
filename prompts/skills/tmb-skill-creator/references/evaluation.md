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
8. Comparing versions by what they produce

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

`skill_eval` already gives each case its own copy of the project's base branch with tmb set up. In a workspace that is each repo's base branch and the root's own files: those git tracks, or, where it tracks none, text files of at most 1 MB. A case that needs more (a large or binary file, a failing test, an open issue) adds a script beside `prompt.md` and names it:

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

## 8. Comparing versions by what they produce

For a skill whose result is used later by someone else: entries a search must find, a doc agents work from, a config. `skill_eval` says whether a run did its steps. It cannot say whether one version's result is better than another's; this loop can. It costs several agent runs a round, so use it for a skill that is written anew or that users find wanting, not for a wording fix.

### Before the first new version

1. **Ask the user which error costs more**, a miss or a false hit. It sets the measure, and what the skill says when in doubt.
2. **Pick a scope you know**, small enough for one agent, and write down the true answers from the code: what should be found or done, and the files that prove it. Score by those files, never by names the builds choose.
3. **Have the questions written by agents that see the code and the true answers, never a result.** Two models, several kinds (a few words, a plain question, a symptom). Questions written by whoever wrote the result share its words and flatter it.
4. **Set a second scope aside** with its own answers and questions. Change nothing because of it until the end; once you have studied its misses, it is no longer unseen.
5. **Make the test safe.** Each build gets its own copy of the project, record and scratch folder, and calls the tools through a wrapper that refuses any other folder.
6. **Write the scorer** and keep each question's full rank, not pass or fail: a later question about the measure then needs no new run.

### A round

1. Two builds or more for each version, by agents that get the skill, the tools' descriptions and a plain request, and nothing about the test. The first round is the skill as it is.
2. Ask each builder where the skill was unclear, wrong or silent. What two builders name unasked is the next thing to fix.
3. Score every build with the same questions.
4. List the misses, find what kind they are, and change the skill, the tool's inputs or the tool. A limit the model cannot check by eye goes into the tool as a refusal, or goes.

Take the skill's examples from another field than the test, or they give answers away.

### Reading the result

- **Two builds of one version differ**, by 10 points in one loop. A smaller gain between versions is noise until more builds show it.
- **Take one part away and score the finished builds again** before you credit a change. It needs no new build and shows what to work on next.
- **Count the cost beside the score**: entries written, tokens, words to keep true. Twice the output for the same score is worse.
- **Check truth apart from the score.** A blind judge reads a mixed sample from old and new versions against the source, without knowing which is which. A result can be easy to find and wrong.
- **A check inside the skill fits itself**: after a fix, try a new question, not the one that failed.

### When to stop

Stop when a round changes the cost and not the measure. Then build the text that will ship, whole and unchanged, on the second scope, once also with a smaller model. Then use it once on a real project at its full size: a list of 64 entries found 99% of the answers in its first ten, and one of 972 found 85% of the same. Report the numbers of the skill as it was beside the new ones, for both scopes, with the number of builds and what was not tested.

### What it costs to get wrong

| Shortcut | What it hid |
|---|---|
| Measuring the tool alone | The search was tuned first; most misses came from what the skill had the model write |
| Questions that share words with the result | The first set of questions flattered the search it was meant to test |
| One build a version | The same skill scored 65% and 75% |
| A rule that saves work, not scored on what it loses | "Leave out small helpers" left a whole topic out |
| A warning in the text, taken for a cure | Writers told to check every "all" and "only" still got one entry in four wrong; a second agent that reads each one found them |
| "When in doubt, add" with no size | Two to three times the entries, and nothing more found |
