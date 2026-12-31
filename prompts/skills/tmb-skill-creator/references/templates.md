# Skill templates

Copy the smallest example that fits, then replace the example's project details with evidence from the task.

## A short skill

```markdown
---
name: catalog-entry
description: Adds a product to the catalog when a user wants to list a new item.
---

# Add a catalog entry

Use the schema and the closest existing product in the catalog. Reuse an existing category when it fits. Run the catalog validator and fix any reported fields.
```

Put this file at `catalog-entry/SKILL.md`. Add `license`, `compatibility`, string-valued `metadata`, or experimental `allowed-tools` only when useful. A skill that uses TMB's server can identify it with `metadata.mcp-server: tmb`. Hosts differ in how they interpret `allowed-tools`. TMB's actual permissions govern access.

## A workflow with a decision

```markdown
# Diagnose a failed task check

1. Read the task's history with `task_history`, using the task ID. Find the last failing check and its output.
2. Fix a regression within the existing task scope. If the fix needs a scope change, report the affected files and the reason.
```

Name the actual tool and any inputs the agent needs to locate. Include an example, a recovery note or an output template when it resolves a concrete ambiguity.

## A workflow with supporting files

Link a reference where the workflow branches. For example, “For a rollback, read [recovery](references/recovery.md) for the conditions and commands.” Put reusable output templates in `assets/` and reviewed automation in `scripts/`. Keep evaluation requests and graders in [evaluation fixtures](evaluation.md).
