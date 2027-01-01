# Task planning details

## Evaluate a consequential choice

Compare adoption, integration, building and doing nothing against the outcome, with evidence against the proposal and ownership costs. Test material assumptions in a small representative trial when authorized, or use independent reports. Record the decision and reason with `issue_note`. Revisit a design when several tasks deliver little gain.

## Change a decision

Run `change_trace` on the decision before you change it or propose a change to the user. Tell the user which open work, merged changes and follow-ups rest on it, and read each entry under `possible` before you call it related. Then record the new decision with `issue_note` and its `links`, each with a one-line reason. For an entry already recorded, use `decision_link`.

| Kind | Use it when |
|---|---|
| `replaces` | The older decision no longer holds at all |
| `narrows` | The older decision holds except in the scope you name |
| `conflicts_with` | Both cannot hold and the user has not chosen. Ask the user |
| `waits_on` | An assumption holds only until an issue closes, such as "until the data exists" |
| `applies_to` | An issue, task or pull request elsewhere was built on the decision |

## Trace the affected contracts

Use the relevant revision (`feature` or `task_id`) for graph lookups. Use `code_graph_map` for layout, `code_graph_edges` for module dependencies, `code_search` in several phrasings for behavior, `code_graph_symbol` for direct callers, `code_graph_impact` for transitive effects and `code_graph_stats` for completeness. Check stored formats and indirect calls in source, and record newly learned concepts with tmb-code-graph-knowledge. Pass relevant pointers and unresolved gaps in `scope_evidence`.

## Launch on a host or model

For an opened review or task, read its full brief before retrying a launch. Run `startOn` in its folder in the background if supplied, else follow the native subagent instructions. When `startOn.modelRange` is present, pick the pair within it that fits the work: the preferred pair needs no flags, another takes `--model` and `--effort`. A model in `between` takes any effort; an end's effort bounds that end's own model. A role with no `modelRange` has no such limit: for another model or effort on this host, follow the native subagent instructions, or use `tmb role start` with the host and full model ID. When the user asks for another host, use `tmb role start` with that host. Leave the stored preference alone and report any model substitution. For a dependency problem, follow the [task-start notices](../SKILL.md#step-7-start-and-dispatch-the-task) or use tmb-recovery. Process exit alone does not close a task.

## Docs tasks

Start a `docs` task and use tmb-docs to edit and close it yourself in its worktree. Use the same spec and close gates. For doc-only branch review, see [review strategy](review-strategy.md#the-review-strategy).

## Troubleshooting

- **Dry run cannot find a command.** Check the script and shared dependencies. Resolve environment failures with tmb-recovery before dispatch.
- **Dry run fails on the baseline.** Check the revision and the output to distinguish a setup problem from an existing failure. A missing test file for new coverage needs the existing runner dry-run, then the Worker proves the new case.
- **No open feature.** Use `feature_start` before retrying.
- **Several open features.** Pass the intended branch in `feature` to `task_start` before retrying.
