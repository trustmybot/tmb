# Why a task is rework

A task that fixes something found on earlier work names what asked for it in `task_start`, a new task and a `reopen` alike. Then the record shows which work passed the local review and still failed in CI. New work has no cause: leave both fields out.

| What asked for it | `cause` | `cause_ref` |
|---|---|---|
| A check that failed on the pull request, in the merge queue or on the base branch | `failed_check` | The failed check's id, from `failed_check_list` or the list of changes outside this chat |
| A comment on the pull request | `review_comment` | The comment's id, from the same list of changes |
| The user's words | `human_feedback` | The pull request's id, or the id of the comment, note or decision on the task's issue that holds the words, from `issue_get` |

- Pass both or neither. The evidence must be of this task's own feature branch, pull request or issue, save a base branch's failed check, which any task may name; a refusal says what to pass instead.
- One task fixes several failures: name the one that shows the root cause.
- The tasks a failure may come from are candidates and not blame.
