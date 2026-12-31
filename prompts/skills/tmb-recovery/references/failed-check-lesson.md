# What keeps a failed check from coming back

Settle this once per cause, after its fix task is started, by the first step that answers:

1. Only the remote can run it, by its link: the table's first row, whatever `reviewTests` says.
2. What the fix's worker found when it reproduced the failure, or how the failed test ended in `reviewTests` of `failed_check_list`.
3. `no_result`, `no_names` and `not_known` settle nothing: run the failed test at that commit in the fix task's worktree. With no names, the link says what failed.

| What it was | What you do |
|---|---|
| Only the remote can run it: another system, a secret, a code scan | Nothing changes. |
| It can run locally and did not (`not_in_run`, or a check nobody runs here) | Propose a quick command for close checks or a slower one for review tests (`pr_tests`). Explain the cost and what would have caught the failure. Apply only the authorized change. |
| Something here kept it from running (`skipped`) | Find out what, then as the row above. |
| It failed locally too (`failed`), as it fails or is skipped on the base | The base is broken: its fix goes first, no new check. |
| It passed locally (`passed`), or passes when the same commit runs again (`ending` `rerun`) | A flaky test, or a difference between the machines: a fix task of its own, and no new check. |

- Prefer the project's affected-test script. If adding review coverage, preserve the existing command's coverage and report contract. Propose a change to its script when it already selects tests.
- Before an authorized change, read `settings_get`. In a single repo, retain the current commands from `settings.checks` or `settings.pr_tests`. In a workspace, use the affected repo's policy under `settings.repos`. Preserve its fields and existing checks. If it inherits `pr_tests`, preserve the effective workspace review settings in the new repo override. Pass only the changed repo policy. Detected commands are suggestions. Use `settings_set` with the complete replacement value for the applicable policy and verify the result. Reuse existing authorization if it covers that change.
- When authorized to write a note, record which case applied. Call MCP tool: `issue_note`, Parameters: issue_id (the issue the fix serves), kind `note`, body (the failure, the row and what changed).
- "Came back" after such a note: the lesson did not hold. Say so to the user and settle it again. For a code scan it only means the rule was broken again.
