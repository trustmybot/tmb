# Permissions

Who holds each permission in a tmb project, and why. What each role is for is in [ROLES.md](ROLES.md).

```mermaid
flowchart LR
    H["The user<br/>command line or dashboard"] --> C{"One check:<br/>does the caller's role hold the permission?"}
    A["An agent<br/>tool call, with its role"] --> C
    D["tmb's defaults"] --> S["The role's permissions"]
    G["The project's grants and revokes, in the record"] --> S
    S --> C
    C -- yes --> R["The step runs; the record names who took it"]
    C -- no --> X["Refused, naming the permission"]
```

## 1. Each role holds a set of permissions, and nothing else

**Every permission has a name, and each role holds a set of them. Sets overlap, and a permission a role does not hold is denied.** A tool call and a command-line command ask the same check.

| Permission | Does | User | Planner | Worker | Reviewer |
|---|---|---|---|---|---|
| `tmb.uninstall` | Remove tmb from the machine, with `tmb uninstall` | ✓ | | | |
| `project.remove` | Remove tmb's wiring from a project, keep the record | ✓ | | | |
| `project.purge` | Remove the wiring and delete the record for good | ✓ | | | |
| `project.freeze` | Freeze all work in a project, and lift the freeze | ✓ | | | |
| `permissions.manage` | Grant or revoke a role's permissions | ✓ | ✓ | | |
| `extension.install`, `extension.remove` | Install a project skill or a published skill from git and attach it to roles, or uninstall it ([4_EXTENDING.md](../flows/4_EXTENDING.md#nothing-is-written-without-the-users-approval)). Planned for the registry, tool servers and host plugins | ✓ | | | |
| `session.rename` | Give a planner session another address, with `tmb session rename` after a typed yes | ✓ | | | |
| `feature.waive` | Waive a review, with `tmb feature waive` after a typed yes; an agent's `feature_waive` is refused, and no role is granted it | ✓ | | | |
| `issue.create`, `issue.update`, `issue.note`, `feature.start`, `feature.abandon`, `settings.set`, `team.role_create`, `team.role_delete`, `feedback.send` | Issues and their notes and decisions, feature branches, other settings, the project's roles, feedback to tmb | ✓ | ✓ | | |
| `command.apply` | Read the plan of a command that asks, such as `tmb doctor --fix`, with `command_plan`, and apply the user's answers with `command_apply` ([COMMAND_PLAN.md](COMMAND_PLAN.md)) | ✓ | ✓ | | |
| `doc.manage` | Add, update or retire a design doc with the `doc` tool; listing the docs is `record.read` | ✓ | ✓ | | |
| `change.claim` | Claim an outside change, finish it, give it up and list the claims with `change_claim`. Only a planner's own session may: a worker's or a reviewer's has no address ([COMMUNICATION.md](COMMUNICATION.md)), and a subagent's call is refused [where the host shows it](ADAPTERS.md#a-subagent-never-claims-as-its-main-session) | | ✓ | | |
| `task.start`, `task.abandon` | Start, reopen or abandon a task, start a role with `tmb role start` | | ✓ | | |
| `code_graph.write` | Write and remove the code graph's knowledge: its areas, concepts and named databases | | ✓ | | |
| `task.close` | Close a task, or mark it failed | | ✓ any task | ✓ its own | |
| `review.record` | Record a review verdict | | ✓ only its ruling on a [panel review](../flows/3_WORKFLOW.md#panel-review) | | ✓ |
| `question.ask` | Ask the planner a question in the middle of a run; a role the project created holds it too, a consultant included, until the project revokes it ([ADAPTERS.md](ADAPTERS.md#a-role-that-asks-a-question)) | | | ✓ | ✓ |
| `question.answer` | Answer a role's question, which gives the command that continues it | | ✓ | | |
| `skill.eval` | Evaluate a skill: run its cases with it and without it in a throwaway copy of the project, and read the result | | ✓ | | |
| `checks.dry-run` | Run the checks on a branch tip in a throwaway worktree, before a task starts, the doc review's `rules_scan` and `rules_merge`, or the paper review's `paper_scan` and `paper_evaluate`, which write only scratch files; nothing is recorded. A worker's close still runs its doc review, inside `task_close` | | ✓ | | |
| `record.read`, `code_graph.read` | Read the record, a brief and the code graph: issues, tasks, agent runs, a task's whole trail. `feature_brief` also lets the planner, and no other role, open a review, which runs its tests, and end a panel | ✓ | ✓ | ✓ | ✓ |

- **Example 1.** A worker calls `task_start`. The worker does not hold `task.start`, so the call is refused, naming the permission. `tmb role start` in the worker's session is refused the same way ([who may start a role](ADAPTERS.md#a-worker-or-reviewer-on-another-host)).
- **Example 2.** The reviewer reads a task's brief, or its whole trail of close attempts and verdicts. Either is reading the record, which every role may do.
- **Example 3.** The planner dry-runs the checks on a feature branch's tip before it starts a task there. Only the planner holds that permission; a worker runs its checks by closing its task.
- **Example 4.** `issue_answer_edits` takes `issue.update`, and of the agents only the planner may call it, even where another role was granted that permission. It must pass the user's words, as [the answer is the user's](TRAJECTORY.md#the-user-answers-somebody-elses-edit). `issue_confirm_ticks` takes the same permission and is the planner's alone among agents too, with no words of the user's, as [a tick is confirmed on the planner's own check](TRAJECTORY.md#somebody-elses-ticks-are-taken-and-an-outcome-waits-for-a-confirmation).
- **Example 5.** `decision_link` takes `issue.note`, as the links `issue_note` writes do. A consultant granted that permission still links nothing: it advises in a note, and the planner records what replaces or narrows a decision.
- **Edge case.** An agent names a role that is neither shipped nor created. It holds only what a role the project created starts with: reading the record and the code graph, and `question.ask`, which is refused outside a run tmb can continue.

## 2. The user shares the planner's decisions, and stays out of its agents' work

**The user and the planner hold the same permissions on what they decide together: issues, feature branches, settings, roles, a command's plan and feedback. The user holds nothing between the planner and its agents: tasks, review verdicts and the code graph's knowledge, and no grant gives it any.** An edit of the user's there would change work under an agent that does not know of it, so the user asks the planner instead. Holding an action is not a command: the user takes these through the dashboard or the chat with the planner, and the command line keeps only the user's own steps ([ENGINE.md](ENGINE.md#ways-into-the-engine)).

```mermaid
flowchart LR
    H["The user"] -- "issues, feature branches, settings, roles" --- P["The planner"]
    P -- "tasks, verdicts, the code graph" --- A["Workers, the reviewer, created roles"]
```

- **Example 1.** The user closes an issue on the dashboard. The user holds the permission, so the close runs and the record names the user. The planner is told before its next turn ([ENGINE.md](ENGINE.md#tmbs-own-events)).
- **Example 2.** The user wants a task abandoned. There is no way to abandon it from the dashboard; they tell the planner, which abandons it and knows why.
- **Example 3.** The user indexes a repo's code graph from the dashboard's Code Graph page. The index changes no knowledge of the graph, only brings it up to date as any lookup does, so it runs as the user's own step and the code graph's knowledge stays the planner's. [`tmb index`](../reference/README.md#updating-areas-and-concepts), which the page's Update button runs, only adds how many areas and concepts are outdated, or, for named commits, which ones.
- **Example 4.** The user pins a task on the dashboard's Tasks list. A pin marks the row for the user's own view and changes nothing in the task, so it is the user's alone: no agent pins or unpins a row.
- **Example 5.** The user types `tmb feature waive feat/signup --reason "typo fix"`. A waiver is the user's call about a review, not a change to the work, and the command runs once the user types yes on the terminal. Waivers are the user's alone: no agent holds them (§3).
- **Edge case.** The user runs `tmb role grant human task.close`. It is refused: the user's own permissions are not granted or revoked.

## 3. The planner never takes the user's steps

**Only the user waives a review, and tmb enforces it.** No agent role holds `feature.waive`, and a project grants it to none: an agent's `feature_waive` is refused with the command the user runs, `tmb feature waive <name> --reason <text>`, which asks for a typed yes on a terminal. Each waiver needs a reason, and the record names the user. The tools stay listed, because the command line runs them as the user.

- **Example 1.** User: "That branch only fixes a typo, waive its review." The planner tells the user to run `tmb feature waive <name> --reason "typo fix"`; it does not waive.
- **Example 2.** The reviewer failed a branch, and the planner thinks the finding is wrong. It reports to the user and waives nothing; its `feature_waive` would be refused.
- **Edge case.** In an unattended run no one can ask, so no review is waived ([ENGINE.md](ENGINE.md#unattended-mode)).

**The cost: none for review.** Only a pass or the user's waiver on a terminal covers a commit. The pass is the reviewer's, or the planner's ruling on a panel review the user said yes to, which tmb takes only once the reviewers' reports are in and each answer is [in or accounted for](../flows/3_WORKFLOW.md#panel-review); the planner can record no other.

## 4. Roles are data

**A role is a row in the record, like a user in an access list. The planner creates a role with its prompt and its permissions, changes its permissions later, and deletes it.** Creating one gives the project a real agent of that name ([ROLES.md](ROLES.md#agents-a-project-creates)); deleting it takes the agent away.

- **Example 1.** The planner creates `designer` with the permission `task.close`. A designer agent holds reading the record and the code graph, and closing a task, only.
- **Example 2.** The planner later grants `designer` the permission `issue.note`, then deletes the role when the work is done. Its grants go with it, so a role made again under that name starts with none.
- **Example 3.** The user runs `tmb role list`, then `tmb role grant worker task.abandon` on a terminal and types yes. The worker may now abandon only an active task named by its own open run.
- **Edge case.** A role's permissions are tmb's defaults, plus the project's grants, minus its revokes, and the newest change to one permission wins. So an update that changes a default keeps the project's change.

## 5. What no one can change

**Three limits hold whatever the grants say.**

| Limit | Why |
|---|---|
| The user's fixed steps, remove, purge, uninstall, freeze, installing or removing an extension, renaming a session, and waiving a review, are never granted | Remove, purge, uninstall, freeze and the extension steps are command-line steps with no tool: remove and purge end tmb's work in a project; uninstall removes the program from the machine, with the Codex entry all projects share when it runs that program, and leaves tmb's files in each project and its record alone; a freeze stops the agents' work; and an extension changes what the agents can run, so it waits on the user's approval ([4_EXTENDING.md](../flows/4_EXTENDING.md#nothing-is-written-without-the-users-approval)). A waiver has a tool, but only the command line runs it, as the user (§3) |
| The roles tmb ships are never deleted | The workflow is built on them |
| The planner does not grant permissions to its own role, nor one it does not hold, nor `review.record` | An agent would widen its own reach; the user grants those with `tmb role grant` |

- **Example 1.** `tmb role grant planner project.purge` is refused: it is the user's alone.
- **Example 2.** The planner asks to grant the worker `review.record`. The planner holds it for its ruling on a panel review only, so it lends it to no role: the grant is refused, and the message names the command the user runs instead.
- **Edge case.** Reading, which every role may do, is never revoked, and the user's own permissions do not change, so the user never holds a task, a verdict or the code graph's knowledge.

## 6. Every close is signed

**The planner may close any task, and every close names who closed it. A planner's close of a worker's task carries a reason, kept as a note on the task's issue.** The close rule is in [3_TASKS.md](../flows/3_TASKS.md#who-closes-a-task).

- **Example 1.** A worker closes its own task. The record names the worker; no reason is asked.
- **Example 2.** A worker's run ended before it closed. The planner closes the task with the reason, and the issue shows the planner's note.
- **Edge case.** The planner closes a worker's task with no reason. The close is refused and says to pass one.
