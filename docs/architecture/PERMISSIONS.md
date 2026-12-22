# Permissions

Who holds each permission in a tmb project, and why. What each role is for is in [ROLES.md](ROLES.md).

```mermaid
flowchart LR
    H["The Human<br/>command line or dashboard"] --> C{"One check:<br/>does the caller's role hold the permission?"}
    A["An agent<br/>tool call, with its role"] --> C
    D["tmb's defaults"] --> S["The role's permissions"]
    G["The project's grants and revokes, in the record"] --> S
    S --> C
    C -- yes --> R["The step runs; the record names who took it"]
    C -- no --> X["Refused, naming the permission"]
```

## 1. Each role holds a set of permissions, and nothing else

**Every permission has a name, and each role holds a set of them. Sets overlap, and a permission a role does not hold is denied.** A tool call and a command-line command ask the same check.

| Permission | Does | Human | Planner | Worker | Reviewer |
|---|---|---|---|---|---|
| `tmb.uninstall` | Remove tmb from the machine, with `tmb uninstall` | ✓ | | | |
| `project.remove` | Remove tmb's wiring from a project, keep the record | ✓ | | | |
| `project.purge` | Remove the wiring and delete the record for good | ✓ | | | |
| `issue.publish` | Publish a local issue to its repo's remote, with `tmb issue publish` | ✓ | | | |
| `project.freeze` | Freeze all work in a project, and lift the freeze | ✓ | | | |
| `permissions.manage` | Grant or revoke a role's permissions | ✓ | ✓ | | |
| `extension.install`, `extension.remove` | Install a project skill or a published skill from git and attach it to roles, or uninstall it ([4_EXTENDING.md](../flows/4_EXTENDING.md#nothing-is-written-without-the-humans-approval)). Planned for the registry, tool servers and host plugins (trustmybot/tmb#112) | ✓ | | | |
| `settings.branching-strategy` | Choose or change the branching strategy (was `settings.review-mode`, which a stored grant still reads as) | ✓ | ✓ where none is set; a change on the Human's ask | | |
| `feature.waive`, `task.waive` | Waive a review, with `tmb feature waive` or `tmb task waive` after a typed yes; an agent's `feature_waive` or `task_waive` is refused, and no role is granted either | ✓ | | | |
| `issue.create`, `issue.update`, `issue.note`, `feature.start`, `feature.update`, `feature.abandon`, `feature.pr`, `settings.set`, `team.role_create`, `team.role_delete`, `feedback.send` | Issues and their notes and decisions, feature branches and their pull requests, other settings, the project's roles, feedback to tmb | ✓ | ✓ | | |
| `doc.manage` | Add, update or retire a design doc with the `doc` tool; listing the docs is `record.read` | ✓ | ✓ | | |
| `task.start`, `task.abandon`, `task.pr`, `code_graph.write` | Start, reopen or abandon a task, open its pull request, the code graph's knowledge | | ✓ | | |
| `feature.merge` | Merge a feature branch's pull request with `feature_merge`, which refuses unless the project's `pr_merger` setting is `planner` ([CONFIG.md](CONFIG.md#pr_merger)); the Human merges on GitHub | | ✓ | | |
| `task.close` | Close a task, or mark it failed | | ✓ any task | ✓ its own | |
| `review.record` | Record a review verdict | | | | ✓ |
| `skill.eval` | Evaluate a skill: run its cases with it and without it in a throwaway copy of the project, and read the result | | ✓ | | |
| `checks.dry-run` | Run the checks on a branch tip in a throwaway worktree, before a task starts, the doc review's `rules_scan` and `rules_merge`, or the paper review's `paper_scan` and `paper_evaluate`, which write only scratch files; nothing is recorded. A worker's close still runs its doc review, inside `task_close` | | ✓ | | |
| `record.read`, `code_graph.read` | Read the record, a brief and the code graph: issues, tasks, agent runs, a task's whole trail | ✓ | ✓ | ✓ | ✓ |

- **Example 1.** A worker calls `task_start`. The worker does not hold `task.start`, so the call is refused, naming the permission.
- **Example 2.** The reviewer reads a task's brief, or its whole trail of close attempts and verdicts. Either is reading the record, which every role may do.
- **Example 3.** The planner dry-runs the checks on a feature branch's tip before it starts a task there. Only the planner holds that permission; a worker runs its checks by closing its task.
- **Edge case.** An agent names a role that is neither shipped nor created. It holds only what every role may: reading the record and the code graph.

## 2. The Human shares the planner's decisions, and stays out of its agents' work

**The Human and the planner hold the same permissions on what they decide together: issues, feature branches, settings, roles and feedback. The Human holds nothing between the planner and its agents: tasks, review verdicts and the code graph's knowledge, and no grant gives it any.** A Human edit there would change work under an agent that does not know of it, so the Human asks the planner instead. Holding an action is not a command: the Human takes these through the dashboard or the chat with the planner, and the command line keeps only the Human's own steps ([ENGINE.md](ENGINE.md#ways-into-the-engine)).

```mermaid
flowchart LR
    H["The Human"] -- "issues, feature branches, settings, roles" --- P["The planner"]
    P -- "tasks, verdicts, the code graph" --- A["Workers, the reviewer, created roles"]
```

- **Example 1.** The Human closes an issue on the dashboard. The Human holds the permission, so the close runs and the record names the Human. The planner is told before its next turn ([ENGINE.md](ENGINE.md#tmbs-own-events)).
- **Example 2.** The Human wants a task abandoned. There is no way to abandon it from the dashboard; they tell the planner, which abandons it and knows why.
- **Example 3.** The Human indexes a repo's code graph from the dashboard's Code Graph page. The index changes no knowledge of the graph, only brings it up to date as `tmb index` does on the command line, so it runs as the Human's own step and the code graph's knowledge stays the planner's.
- **Example 4.** The Human pins a task on the dashboard's Tasks list. A pin marks the row for the Human's own view and changes nothing in the task, so it is the Human's alone: no agent pins or unpins a row.
- **Example 5.** The Human types `tmb task waive T-3 --reason "typo fix"`. A waiver is the Human's call about a review, not a change to the task, and the command runs once the Human types yes on the terminal. Waivers are the Human's alone: no agent holds them (§3).
- **Edge case.** The Human runs `tmb role grant human task.close`. It is refused: the Human's own permissions are not granted or revoked.

## 3. The planner takes the Human's steps only when asked

**The planner changes a branching strategy already set only when the Human asked for it, in the Human's words.** Where none is set, it applies the preset it recommends ([2_ONBOARD.md](../flows/2_ONBOARD.md#the-planner-recommends-the-branching-strategy)). tmb cannot tell the Human's ask from the planner's own decision, so that rule lives in the planner's prompt.

**Only the Human waives a review, and tmb enforces it.** No agent role holds `feature.waive` or `task.waive`, and a project grants neither to one: an agent's `feature_waive` or `task_waive` is refused with the command the Human runs, `tmb feature waive <name> --reason <text>` or `tmb task waive <id> --reason <text>`, which asks for a typed yes on a terminal. Each waiver needs a reason, and the record names the Human. The tools stay listed, because the command line runs them as the Human.

- **Example 1.** Human: "That task only fixes a typo, waive its review." The planner tells the Human to run `tmb task waive <id> --reason "typo fix"`; it does not waive.
- **Example 2.** The reviewer failed a branch, and the planner thinks the finding is wrong. It reports to the Human and waives nothing; its `feature_waive` would be refused.
- **Edge case.** In an unattended run no one can ask, so the planner never changes a branching strategy already set there ([ENGINE.md](ENGINE.md#unattended-mode)), and no review is waived.

**The cost: none for review.** A pull request opens only after the reviewer passed it or the Human waived it on a terminal; the planner cannot open one no reviewer passed.

## 4. Roles are data

**A role is a row in the record, like a user in an access list. The planner creates a role with its prompt and its permissions, changes its permissions later, and deletes it.** Creating one gives the project a real agent of that name ([ROLES.md](ROLES.md#agents-a-project-creates)); deleting it takes the agent away.

- **Example 1.** The planner creates `designer` with the permission `task.close`. A designer agent holds reading the record and the code graph, and closing a task, only.
- **Example 2.** The planner later grants `designer` the permission `issue.note`, then deletes the role when the work is done. Its grants go with it, so a role made again under that name starts with none.
- **Example 3.** The Human runs `tmb role list`, then `tmb role grant worker task.abandon` on a terminal and types yes. The worker may now abandon only an active task named by its own open run.
- **Edge case.** A role's permissions are tmb's defaults, plus the project's grants, minus its revokes, and the newest change to one permission wins. So an update that changes a default keeps the project's change.

## 5. What no one can change

**Three limits hold whatever the grants say.**

| Limit | Why |
|---|---|
| The Human's fixed steps, remove, purge, uninstall, freeze, publishing an issue, installing or removing an extension, and waiving a review, are never granted | Remove, purge, uninstall, freeze, publish and the extension steps are command-line steps with no tool: remove and purge end tmb's work in a project; uninstall removes the program from the machine, and leaves each project's wiring and record alone; a freeze stops the agents' work; a publish puts the record's words on the remote; and an extension changes what the agents can run, so it waits on the Human's approval ([4_EXTENDING.md](../flows/4_EXTENDING.md#nothing-is-written-without-the-humans-approval)). A waiver has a tool, but only the command line runs it, as the Human (§3) |
| The roles tmb ships are never deleted | The workflow is built on them |
| The planner does not grant permissions to its own role, nor one it does not hold | An agent would widen its own reach; the Human grants those with `tmb role grant` |

- **Example 1.** `tmb role grant planner project.purge` is refused: it is the Human's alone.
- **Example 2.** The planner asks to grant itself `review.record`. It is refused, and the message names the command the Human runs instead.
- **Edge case.** Reading, which every role may do, is never revoked, and the Human's own permissions do not change, so the Human never holds a task, a verdict or the code graph's knowledge.

## 6. Every close is signed

**The planner may close any task, and every close names who closed it. A planner's close of a worker's task carries a reason, kept as a note on the task's issue.** The close rule is in [3_TASKS.md](../flows/3_TASKS.md#who-closes-a-task).

- **Example 1.** A worker closes its own task. The record names the worker; nothing more is asked.
- **Example 2.** A worker's run ended before it closed. The planner closes the task with the reason, and the issue shows the planner's note.
- **Edge case.** The planner closes a worker's task with no reason. The close is refused and says to pass one.
