# What keeps a failed check from coming back

Settle this once per cause, after its fix task is started. In `failed_check_list`, `reviewTests` says how the review's tests ended for each failed test at that commit, and `ending` `rerun` that the check later passed on the same commit.

| What it was | What you do |
|---|---|
| It can run locally and did not (`not_in_run`, or a check nobody runs here) | Quick, so seconds, as every close runs it: add its command to the checks in force. Call MCP tool: `settings_set`, Parameters: checks (the whole list). Slower: propose it for the review's tests, `pr_tests`, and set it only after the user's yes. |
| It passed locally (`passed`), or passes when the same commit runs again | A flaky test, or a difference between the machines: a fix task of its own, and no new check. |
| Only the remote can run it: another system, a secret, a code scan | Nothing changes. |

- Prefer the project's own script that picks the tests a change touches, if it has one, to naming single tests.
- `no_result`, `no_names` and `not_known` settle nothing: run the failed test at that commit to find out.
- Record which it was. Call MCP tool: `issue_note`, Parameters: issue_id (the issue the fix serves), kind `note`, body (the failure, the row and what changed).
- A failure told as "came back" after such a note: the lesson did not hold. Say so to the user and settle it again.
