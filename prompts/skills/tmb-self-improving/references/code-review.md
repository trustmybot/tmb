# Learning from failed reviews

Read this in Step 2 when reviews fail often, or let faults through.

## Where the evidence is

| To see | Call MCP tool |
|---|---|
| Blocking findings of a period, over all branches | `failed_review_list`, with `since` and `until` |
| A fault the review passed and the remote then found | `failed_check_list`, with `escaped_review` true and the same period |
| One branch's rounds, notes and checklist | `feature_brief`, with its name |
| What the worker's own checks said before the review | `task_history`, with the task's id |

`round` above 1 is often a finding on the fix of an earlier one. Count the branch once for a cause.

## What usually lies behind it

| Cause | How it shows | What can hold it |
|---|---|---|
| A test was red and nobody ran it | The finding names a test that already exists | Which tests run: see `tests.md` beside this file |
| A reader of a changed value was missed | An old name, state or shape is still read elsewhere | A type check, or a search for the old name; the callers in the review's checklist |
| Only the first round works | It fails on a retry, a reopen, a second call, a failure halfway | A test that runs it twice, or makes the order of steps by chance |
| A doc says something else than the code | Two pages, or a page and the code, disagree | A lint for what a program can compare: names, paths, quoted messages. The rest is the doc review's |
| A list of known cases is taken for all cases | Each round finds one more case | A test that generates cases; not one more case in the list |
| The spec left it open | Worker and reviewer read a criterion in two ways | A clearer criterion at planning; no check can |

## How to try a change

- A check: run it at the commit the review failed, then at the commit that fixed it.
- A sentence for the worker or the reviewer: give a fresh reviewer two or three branches of the second part with the new text and as many without it, and compare what they find. One run of each shows little, since two runs of the same text differ.

## Do not learn the wrong thing

- Fewer failed reviews is no gain by itself: a review that finds less fails less. Look at `escaped_review` beside it.
- A finding is not always right. Leave out one that was refused or undone later.
- One branch with ten findings is one branch.
- A new check that refuses right code costs at every close. Before you propose it, run it on ordinary code of the project and count what it refuses.
