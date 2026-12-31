# Create, take or link an issue

Read when the issue needs filing, required fields, assignment or links.
Check `feature_list` before `feature_start`, naming the branch for the work. Unless the user or contributing guide says otherwise, group related tasks on one feature branch and a small independent fix on its own. Narrow list tools with `repo` as needed.

When the goal has no issue yet, agree its text in chat, then record it (unattended: at once, as your reading):
Call MCP tool: `issue_form_list`
Parameters: none
Wait for: the project's issue forms and their fields
Call MCP tool: `issue_create`
Parameters: title (as agreed, by the [title guide](titles.md)); form and fields (the form that fits, answered by field id), or body when the project has no form or none fits
Wait for: the new issue's id. A required field you cannot answer stays empty: the issue is marked for triage.
An issue's title states the problem; a task's and a pull request's starts with a verb; 3 to 7 words each: `titles.md`.

With `posting` in the answer, tmb creates it on GitHub: don't. One you create there gets a type its organization defines.
Before you file an issue or open a pull request, read the repo's `required` with `settings_get` and fill it, with any tool, from the project's labels, types, fields and milestones; ask the user before you make a new label or milestone. When an answer has `lacks`, fill those.
An issue's status is GitHub's, not a task's state. tmb moves it: in_progress when a task starts, in_review when the pull request opens, done at the close, backlog when every task is abandoned. Set one yourself only for what tmb cannot see, such as todo for work chosen next or not_planned for work given up: a local issue's with `issue_update`, a remote's issue on the remote.

Assign an unassigned issue you file or take to `account` (`settings_get`; a repo's wins; any listed is ours: assign the first) or to whom the user names: a remote's on the remote, a local one with `issue_update`. `account` unset: ask the user once and store it; till then assign nobody. Change an assignee or review request only when the user asks.
Record how issues relate as links, not prose: tmb's intent and integration order read only links. An issue that serves a larger goal gets `issue_update` with link kind `parent`; one that cannot land before another gets `blocked_by`, with its stage (implementation, validation or integration) when known. Read `intent` again before you dispatch a task and before you accept the work.

Use the [issue checklist](acceptance.md#the-issues-checklist). Before filing on GitHub, follow the Planner role's remote privacy and attribution rules. GitHub tools may be used for issue changes; tmb sync records them.
