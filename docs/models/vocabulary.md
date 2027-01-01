# The docs' vocabulary

One row per thing the docs and prompts name: its key, the other words pages use for it, and the names it had before. The doc review reads this table when a task closes: a retired name on a line the task added or changed refuses the close, unless the line explains the rename.

The docs task that renames a thing adds the old name to the retired column in the same commit.

The Human on three pages ([docs/README.md](../README.md), [the architecture's README](../architecture/README.md) and [PRINCIPLES.md](../architecture/PRINCIPLES.md)) is the user in the other pages, the prompts and the tools. The name stays an alias, not a retired one, because the doc review would refuse those pages.

| key | aliases | retired |
|---|---|---|
| tool:issue_create | opens an issue, open an issue, record an issue |  |
| tool:issue_form_list | issue forms, issue form |  |
| tool:issue_list | lists the issues, list of issues |  |
| tool:issue_get | read the issue, show an issue |  |
| tool:issue_update | retitles a mirrored issue |  |
| tool:issue_note | adds a note, add a note | discussion_append |
| tool:decision_link | links a decision, link a decision |  |
| tool:issue_search | search issues, searches issues |  |
| tool:issue_history |  |  |
| tool:doc | design doc, design docs, doc.manage action |  |
| tool:feature_start | starts a feature branch, start the feature branch, starts a feature |  |
| tool:feature_abandon |  |  |
| tool:feature_list | list the feature branches, feature list |  |
| tool:feature_brief | feature brief |  |
| tool:feature_review | review the branch, reviews a feature branch, feature branch review | review_record, task_review, review_task |
| tool:feature_waive |  | task_waive, task.waive |
| tool:task_start | start the task, starts the task, start a task, starts a task, reopens the task, reopen the task, reopens a task |  |
| tool:task_brief | task brief, task's brief |  |
| tool:task_close | close the task, closes the task, closes its task, closes a task, close a task, closing a task |  |
| tool:task_abandon | abandon a task, abandon the task, abandons the task, abandons a task, abandoning a task |  |
| tool:task_list | list the tasks, task list |  |
| tool:run_list |  |  |
| tool:failed_check_list | list the failed checks |  |
| tool:failed_review_list | list the failed reviews |  |
| tool:task_history | a task's whole trail |  |
| tool:change_trace | trace a change, traces a change |  |
| tool:check_dry_run | dry-run the checks, dry run of the checks |  |
| tool:settings_get | read the settings |  |
| tool:settings_set |  | branching_strategy_scan |
| tool:settings_questions | onboarding questions | onboard_questions |
| tool:settings_answer | answer a question | onboard_answer |
| tool:command_plan | command's plan |  |
| tool:command_apply | apply the plan |  |
| tool:team_role_list | role list | role_list |
| tool:team_role_permission_set |  | team_role_change |
| tool:team_role_create | creates a role, created role, created agent | role_create |
| tool:team_role_delete |  | role_delete |
| tool:code_search | search by topic |  |
| tool:code_graph_concept_set | record a concept | graph_concept_upsert |
| tool:code_graph_concept_remove | removes a concept |  |
| tool:code_graph_concept_list |  |  |
| tool:code_graph_area_set |  | graph_area_upsert |
| tool:code_graph_area_remove | removes an area |  |
| tool:code_graph_area_list |  |  |
| tool:code_graph_database_set |  |  |
| tool:code_graph_database_remove |  |  |
| tool:code_graph_database_list |  |  |
| tool:code_graph_database_diagram | entity-relationship diagram |  |
| tool:code_graph_feedback |  |  |
| tool:change_claim | claim of an outside change, claims of outside changes | session_message |
| tool:skill_eval | evaluate a skill |  |
| tool:skill_eval_report |  |  |
| tool:feedback_draft | draft a bug report, feedback draft |  |
| tool:feedback_send |  |  |
| tool:code_graph_find | code graph lookup, code graph lookups |  |
| tool:code_graph_symbol |  |  |
| tool:code_graph_impact |  |  |
| tool:code_graph_path |  |  |
| tool:code_graph_scope | scope from the code graph |  |
| tool:code_graph_map |  |  |
| tool:code_graph_stats |  |  |
| tool:code_graph_tests_for |  |  |
| tool:code_graph_dead |  |  |
| tool:code_graph_duplicates |  |  |
| tool:code_graph_unresolved |  |  |
| state:task.in_progress | in progress, `in_progress`, task stays in progress, task is in progress | |
| state:task.in_review | in review, `in_review` |  |
| state:task.approved | task is approved |  |
| state:task.done | task is done, task is fast-forward merged | |
| state:task.failed | marked its task failed |  |
| state:task.abandoned | abandoned task, task is abandoned, task was abandoned |  |
| life:task | task lifecycle, tasks.state |  |
| state:feature.open | open feature branch, feature branch is open |  |
| state:feature.approved |  |  |
| state:feature.pr_open | `pr_open` |  |
| state:feature.merged | merged feature branch, feature branch is merged, feature branch merged |  |
| state:feature.closed | closed feature branch |  |
| state:feature.abandoned |  |  |
| life:feature | feature branch lifecycle, features.state |  |
| state:issue.open | open issue, open issues, issue stays open |  |
| state:issue.closed | closed issue, closed issues, issue is closed |  |
| life:issue | issue lifecycle, issues.state |  |
| term:issue_status | issues.status, issue status, issue statuses, issue's status |  |
| term:issue_status_category | issues.status_category, status category, status categories |  |
| state:pull_request.open | open pull request, pull request is open, open pull requests |  |
| state:pull_request.merged | merged pull request, pull request merged, pull request is merged |  |
| state:pull_request.closed | pull request closed without a merge |  |
| life:pull_request | pull_requests.state |  |
| life:milestone | milestones.state, milestone lifecycle |  |
| state:doc.current | current doc, a current doc |  |
| state:doc.retired | retired doc |  |
| life:doc | docs.state |  |
| state:extension.installed |  |  |
| state:extension.broken |  |  |
| state:extension.removed |  |  |
| life:extension | extensions.state |  |
| state:gate_decision.pending |  |  |
| state:gate_decision.allow |  |  |
| state:gate_decision.deny |  |  |
| life:gate_decision | gate decision, gate decisions |  |
| life:run | runs.outcome |  |
| state:run.finished | finished run |  |
| state:run.stopped | stopped run, run is stopped, a stopped run |  |
| life:role | roles.state |  |
| life:session | open session, session is open |  |
| term:stop_cause | runs.stop_cause |  |
| term:stop_cause.max_turns | `max_turns`, turn limit | out_of_turns |
| term:stop_cause.canceled | stopped from outside |  |
| term:stop_cause.escalated | handed the work up |  |
| term:stop_cause.stuck |  |  |
| term:stop_cause.not_started | `not_started`, host failed to make the agent |  |
| term:stop_cause.max_budget | `max_budget`, spending limit |  |
| term:stop_cause.input_required | `input_required`, waits for an answer |  |
| term:stop_cause.failed |  |  |
| term:usage_source | runs.usage_source, host_report, not_measured |  |
| term:retired-key | retired key, retired keys | ignored key, ignored keys |
| term:billing | runs.billing, sessions.billing | host_billing |
| term:review_mark | review mark, review marks, review_marks.kind |  |
| term:review_verdict | reviews.verdict, reviewer verdict, review verdict |  |
| term:review_pass |  |  |
| term:review_fail | failed review, review failed |  |
| term:waiver | waiver, waivers |  |
| term:task_move_cause | task move causes, move causes |  |
| term:cause.started |  |  |
| term:cause.folded |  |  |
| term:cause.checks_passed | `checks_passed` |  |
| term:cause.review_failed | `review_failed` |  |
| term:cause.rebase_conflict | `rebase_conflict` |  |
| term:cause.rebase_checks_failed | `rebase_checks_failed` |  |
| term:cause.failed_check |  |  |
| term:cause.review_comment | `review_comment` |  |
| term:cause.human_feedback | `human_feedback` |  |
| term:cause.pull_request_fix | `pull_request_fix` |  |
| term:cause.passed_no_remote | `passed_no_remote` |  |
| term:cause.merged |  |  |
| term:cause.merged_unreviewed | `merged_unreviewed`, merge no pass or waiver covered |  |
| term:cause.merged_locally | `merged_locally`, merges it locally |  |
| term:cause.base_holds_change | `base_holds_change`, base branch holds a covered commit |  |
| term:cause.environment_broken | `environment_broken`, broken environment |  |
| term:cause.spec_contradictory | `spec_contradictory`, contradictory spec |  |
| term:cause.reopened |  |  |
| term:cause.abandoned |  |  |
| term:comment | comments.kind |  |
| term:comment_note |  |  |
| term:comment_decision |  |  |
| term:issue_priority | issues.priority, issue priority, priority field |  |
| term:priority_urgent |  |  |
| term:priority_high |  |  |
| term:issue_link | issue_links.kind, issue links |  |
| term:decision_link | decision_links.kind, decision links |  |
| term:possible_connection | possible connection, possible connections |  |
| term:link_parent |  |  |
| term:link_blocked_by | `blocked_by`, issue reads as blocked |  |
| term:link_duplicate_of | `duplicate_of`, duplicates the target |  |
| term:task_kind | tasks.kind |  |
| term:docs_task | docs task, docs tasks |  |
| term:code_task | code task, code tasks, kind `code` |  |
| term:tasks.push_result | push_result, backup push at close |  |
| term:tasks.review_mode | review mode, review_mode |  |
| term:planned | marked planned, is planned |  |
| term:actor_source | actor_source |  |
| term:actor_remote | actor_remote |  |
| term:actor_session | actor_session |  |
| role:human | the user, the Human |  |
| role:planner | the planner, bro, the host's main agent |  |
| role:worker | the worker |  |
| role:reviewer | the reviewer |  |
| role:consultant | consultant, consultants |  |
| role:created | agents a project creates |  |
| role:tmb | tmb itself |  |
| act:tmb.uninstall |  |  |
| act:project.remove |  |  |
| act:project.purge |  |  |
| act:project.freeze |  |  |
| act:permissions.manage |  |  |
| act:team.role_create | `team.role_create` | role.create |
| act:team.role_delete | `team.role_delete` | role.delete |
| act:extension.install |  |  |
| act:extension.remove |  |  |
| act:settings.set | `settings.set` | settings.branching-strategy, settings.review-mode |
| act:issue.create | `issue.create` |  |
| act:issue.update | `issue.update` |  |
| act:issue.note | `issue.note` |  |
| act:doc.manage |  |  |
| act:feature.start | `feature.start` |  |
| act:feature.abandon | `feature.abandon` | feature.drop |
| act:feature.waive | tmb feature waive |  |
| act:task.start | `task.start` |  |
| act:task.close | `task.close` |  |
| act:task.abandon | `task.abandon` | task.drop |
| act:review.record | `review.record` |  |
| act:checks.dry-run | `checks.dry-run` |  |
| act:code_graph.write |  | graph.write |
| act:command.apply | `command.apply` |  |
| act:feedback.send | `feedback.send` |  |
| act:change.claim | `change.claim` | session.message |
| act:session.rename | `session.rename` |  |
| act:skill.eval | `skill.eval` |  |
| act:record.read | read the record |  |
| act:code_graph.read | code graph read | graph.read |
| term:permission_set | role_changes.permission |  |
| term:role_changes.change | grant or a revoke, role grant, role revoke, tmb role grant, tmb role revoke |  |
| setting:host_roles | host_roles |  |
| setting:role_hosts | role_hosts |  |
| setting:base_branch | base branch, base_branch |  |
| setting:checks | the repo's checks, project's checks |  |
| setting:shared_folders | shared folders, shared folder, shared_folders |  |
| setting:graph_resolution |  |  |
| setting:repos | repos policy |  |
| setting:sync | sync setting, sync table |  |
| setting:role_models | role_models |  |
| setting:labels | labels list, label list |  |
| setting:account |  |  |
| setting:issue_remote | issue_remote |  |
| setting:exempt |  |  |
| setting:git |  |  |
| term:sync_off | sync off, sync is off |  |
| hook:session_start | session start, session-start, SessionStart |  |
| hook:pre_tool_use | pre-tool-use, PreToolUse, pretooluse hook |  |
| hook:user_prompt_submit | user-prompt-submit, UserPromptSubmit |  |
| hook:subagent_stop | subagent stop, subagent-stop, SubagentStop |  |
| hook:session_end | session end, session-end, SessionEnd |  |
| gate:push | push gate, pre-push hook, push hook |  |
| gate:merge | merge gate |  |
| gate:freeze |  |  |
| gate:checks | checks at close |  |
| gate:human_only | typed yes, human-only step, steps only you may take |  |
| gate:foreign_hooks |  |  |
| gate:worker | worker gate |  |
| gate:review | review gate, review gates |  |
| cmd:init | tmb init |  |
| cmd:config | tmb config |  |
| cmd:remove | tmb remove |  |
| cmd:purge | tmb purge |  |
| cmd:freeze | tmb freeze |  |
| cmd:unfreeze | tmb unfreeze |  |
| cmd:role | tmb role |  |
| cmd:skill | tmb skill, tmb skill install, tmb skill restore, tmb skill remove, tmb skill list, tmb skill vet, tmb skill draft |  |
| cmd:issue | tmb issue, tmb issue show, tmb issue list |  |
| cmd:feature | tmb feature, tmb feature list, tmb feature brief |  |
| cmd:task | tmb task, tmb task list, tmb task brief |  |
| cmd:search | tmb search |  |
| cmd:history | tmb history |  |
| cmd:session | tmb session, tmb session list, tmb session rename |  |
| cmd:sync | tmb sync |  |
| cmd:tools | tmb tools, tmb tools install |  |
| cmd:dashboard | tmb dashboard |  |
| cmd:update | tmb update, tmb update mode |  |
| cmd:doctor | tmb doctor |  |
| cmd:feedback | tmb feedback |  |
| cmd:help | tmb help |  |
| cmd:mcp |  |  |
| cmd:hook | tmb hook |  |
| cmd:pre-push |  |  |
| set:tools |  |  |
| set:states.task |  |  |
| set:states.feature |  |  |
| set:permissions |  |  |
| set:roles |  |  |
| set:settings |  |  |
| set:hooks |  |  |
| set:gates |  |  |
| set:commands |  |  |
| set:skills |  |  |
| set:stop_causes |  |  |
| set:move_causes |  |  |
| set:labels | label groups, area label, area labels |  |
| set:refusals.<tool> | refusal text, refusal texts |  |
| set:checks_at_close |  |  |
| set:quality_layers | quality layers |  |
| set:extension_kinds |  |  |
| sit:review-failed | reviewer fails the feature branch, the reviewer failed a branch, review fails |  |
| sit:close-refused | task_close refused, close is refused, refused close |  |
| sit:worktree-broken | worktree not ready, shared folder is missing, worktree is broken, broken worktree, ready worktree, not ready |  |
| sit:base-moved | base moves, base moved, when the base moves, base branch moved |  |
| sit:pr-check-failed | review comment fails an open pull request |  |
| sit:run-stalled | run never ended, may have stalled, stalled run, stalled task, stuck task, stuck work |  |
| sit:onboarding-unset | settings are not set, project's settings are not set, unset means not set |  |
| sit:base-merge-conflict | the base branch conflicts |  |
| sit:task-failed |  |  |
| sit:pr-merged-during-rework | pull request merged while the task was being reworked |  |
| sit:same-failure-twice | failed its close or its review twice |  |
| sit:docs-change | writing a docs change, docs change |  |
| sit:skill-authoring | write a skill |  |
| sit:tool-authoring |  |  |
| sit:feedback | reporting a tmb bug, feedback program |  |
| sit:parallel-sessions | parallel sessions, parallel session, splitting work into parallel sessions |  |
| sit:design-check | checking the design docs, model checkers |  |
| sit:freeze |  |  |
| sit:upgrade | upgrade, upgrades, hot update, new build |  |
| sit:install | three channels |  |
| sit:release | release channels, release workflow |  |
| skill:tmb-code-graph-knowledge | code graph knowledge |  |
| skill:tmb-code-review | tmb-code-review |  |
| skill:tmb-code-cleanup | tmb-code-cleanup | tmb-codebase-upkeep |
| skill:tmb-doc-review | doc review skill | tmb-design-check, tmb-rules-check |
| skill:tmb-system-review | system review skill, architecture review, design audit |  |
| skill:tmb-docs | tmb-docs |  |
| skill:tmb-feedback | tmb-feedback |  |
| skill:tmb-onboarding | tmb-onboarding |  |
| skill:tmb-paper-review | paper review skill |  |
| skill:tmb-parallel-sessions | tmb-parallel-sessions |  |
| skill:tmb-software-planning | tmb-software-planning | tmb-planning, tmb-truest, tmb-spec |
| skill:tmb-programming | tmb-programming |  |
| skill:tmb-recovery | tmb-recovery |  |
| skill:tmb-self-improving | tmb-self-improving |  |
| skill:tmb-prompt-engineering | tmb-prompt-engineering | tmb-skill-creator |
| term:feature-branch | feature branch, feature branches | branching_strategy, github-flow, trunk-based, agile, truest |
| term:worktree | worktree, worktrees |  |
| term:record | the record |  |
| term:fold |  |  |
| term:cheatcode | special-cased code, special-casing, special-case |  |
| term:area | code graph area |  |
| term:concept |  |  |
| term:area_symbols | symbols an area holds by name | placements |
| term:code_type | code type, codeType, from_code_type, to_code_type | lane, from_lane, to_lane |
| term:possible_caller | possible caller, possible callers, possibleCallers, possibleCallees, include_possible | may caller, may callers, may edge, may edges, mayCallers, mayCallees |
| term:search_terms | search terms, searchTerms | asked_as, askedAs |
| term:reporting-guideline | reporting guideline, reporting guidelines | reporting norm, reporting norms |
| term:automated-check-finding | automated check finding, automated check findings | mechanical defect, mechanical defects |
| term:audit-batch | audit batch, audit batches | audit load, audit loads |
| term:task-merge | merged into the feature branch, merges into the feature branch | folded into the feature branch, folds into the feature branch |
| term:permission-denial | permission denial, permission denials | gate denial, gate denials |
| term:shared-folder |  |  |
| term:code-graph | code graph, code-graph |  |
| term:syncer | syncer |  |
| term:botob | BoToB |  |
| term:dashboard |  |  |
| term:spec |  |  |
| term:brief |  |  |
| term:pull-request | pull request, pull requests |  |
| term:check-run | check run, check runs |  |
| term:events |  |  |
| term:table.issues |  |  |
| term:issue_links | issue_links |  |
| term:decision_links | decision_links |  |
| term:table.milestones |  |  |
| term:table.repos |  |  |
| term:table.remotes |  |  |
| term:table.extensions |  |  |
| term:table.comments |  |  |
| term:table.pull_requests | `pull_requests` |  |
| term:failed_checks | failed_checks |  |
| term:table.features |  |  |
| term:table.tasks |  |  |
| term:table.sessions |  |  |
| term:table.runs |  |  |
| term:check_runs | check_runs |  |
| term:table.reviews |  |  |
| term:gate_decisions | gate_decisions | guard_decisions |
| term:pending_gate_calls | pending_gate_calls, call not answered yet |  |
| term:allowed_gate_calls | allowed_gate_calls, newest allowed call |  |
| term:events.packed | events.packed, packed values, packed value |  |
| term:table.roles |  |  |
| term:table.docs |  |  |
| term:sync_state | sync_state |  |
| term:table.meta |  |  |
| term:waivers |  |  |
| term:review_marks | review_marks |  |
| term:setting_changes | setting_changes |  |
| term:freezes | freezes |  |
| term:feedback_reports | feedback_reports |  |
| term:table.imports |  |  |
| term:role_changes | role_changes |  |
| term:abandon_reason | abandon_reason | drop_reason |
| term:remote_gone_at | remote_gone_at |  |
| term:stop_detail | stop_detail |  |
| term:carried_from | carried_from |  |
| term:head_remote | head_remote |  |
| term:remote_id | remote_id |  |
| term:repo_id | repo_id |  |
| term:commit_sha | commit_sha |  |
| term:cause_ref | cause_ref |  |
| term:created_by | created_by |  |
| term:last_error | last_error |  |
| term:remote_updated_at | remote_updated_at |  |
| term:remote_url | remote_url |  |
| term:checks_runs_commands | check_runs.commands |  |
| term:reviews_findings | reviews.findings, blocking findings |  |
| term:issues_labels | issues.labels |  |
| term:issues_assignees | issues.assignees |  |
| term:issues_milestone_id | issues.milestone_id |  |
| term:issues_type | issues.type, issue type |  |
| term:tasks_branch | tasks.branch |  |
| term:events.record_kind | record_kind |  |
| term:events.actor_kind | actor_kind, actor_role |  |
| term:events.type | events.type |  |
| term:open-task | open task, open tasks, task is open, tasks are open, task open |  |
| term:closed-task | closed task, closed tasks |  |
| term:suggestion | suggestion, suggested answer, recommended answer |  |
| term:release-candidate | release candidate, passed rc, an rc |  |
