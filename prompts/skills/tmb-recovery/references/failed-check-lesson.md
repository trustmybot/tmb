# What keeps a failed check from coming back

Settle this once per cause, after its fix task is started, by the first step that answers:

1. Only the remote can run it, by its link: the table's first row, whatever `reviewTests` says.
2. What the fix's worker found when it reproduced the failure, or how the failed test ended in `reviewTests` of `failed_check_list`.
3. `no_result`, `no_names` and `not_known` settle nothing: run the failed test at that commit in the fix task's worktree. With no names, the link says what failed.

| What it was | What you do |
|---|---|
| Only the remote can run it: another system, a secret, a code scan | Nothing changes. |
| It can run locally and did not (`not_in_run`, or a check nobody runs here) | Quick, so seconds, as every close runs it: add its command to the checks in force. Call MCP tool: `settings_set`, Parameters: checks (the whole list). Slower: propose it for the review's tests, `pr_tests`, and set it only after the user's yes. |
| Something here kept it from running (`skipped`) | Find out what, then as the row above. |
| It failed locally too (`failed`), as it fails or is skipped on the base | The base is broken: its fix goes first, no new check. |
| It passed locally (`passed`), or passes when the same commit runs again (`ending` `rerun`) | A flaky test, or a difference between the machines: a fix task of its own, and no new check. |

- Prefer the project's own script that picks the tests a change touches, if it has one, to naming single tests.
- Record which it was. Call MCP tool: `issue_note`, Parameters: issue_id (the issue the fix serves), kind `note`, body (the failure, the row and what changed).
- "Came back" after such a note: the lesson did not hold. Say so to the user and settle it again. For a code scan it only means the rule was broken again.
