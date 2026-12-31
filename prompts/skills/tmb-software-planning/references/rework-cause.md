# Why a task is rework

For new or reopened corrective tasks, pass both `cause` and `cause_ref`. Omit both for new work.

| Trigger | `cause` | `cause_ref` |
|---|---|---|
| Failed PR, merge queue or base check | `failed_check` | Failed check ID from `failed_check_list` or startup changes |
| PR review comment | `review_comment` | Comment ID from startup changes |
| User feedback | `human_feedback` | PR ID or issue comment, note or decision ID from `issue_get` |

Use evidence from the task's branch, PR or issue, or a failed base check. If several failures share the work, cite the one that shows the root cause.
