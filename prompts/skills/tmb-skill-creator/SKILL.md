---
name: tmb-skill-creator
description: Creates, revises, vets, evaluates and audits Agent Skills and shipped prompts in tmb. Use for requests to make or install a skill, investigate when it loads, test its behavior, or review shipped roles, rules, skills and references.
metadata:
  mcp-server: tmb
---

# Create or audit a skill

The [Agent Skills specification](https://agentskills.io/specification) defines the portable format. TMB's loader, permissions, install gate and evaluator define what works in TMB. The [Agent Skills best practices](https://agentskills.io/skill-creation/best-practices) and vendor authoring guides offer optional techniques.

## Choose the route

| Request | Where to work |
|---|---|
| Change a skill shipped by TMB | Edit its source in `prompts/skills/` through the project workflow. Check loader registration for added or moved files. |
| Draft a new project skill | Write `.tmb/skills/<name>/SKILL.md` and any supporting files it needs. Hosts load the installed copies. |
| Revise an installed project or published skill | Use `tmb skill draft <name>` to start from the approved copy. Edit the draft and keep its recorded origin. |
| Install a published skill | Follow the [published skill route](references/checklist.md#published-skills). |
| Audit shipped prompts or prompt changes in a PR | Follow the [audit procedure](references/checklist.md#prompt-audit). Inspect and report within the requested scope. |

If a host is missing a previously approved copy, `tmb skill restore` can copy it from the recorded approved files without a new approval. Follow its diagnostics for anything it leaves.

## Write and check

1. Use the request, existing project files and prior decisions to capture what the agent needs to know. Proceed with reasonable defaults for reversible choices. Ask a focused question when the answer would materially change the result and the evidence leaves it open.
2. Start with the [minimal template](references/templates.md). Describe what the skill does and when it applies in language users recognize. Write the shortest reliable path, including judgment the tools cannot supply. Link specialized details where needed. See [workflow examples](references/patterns.md) when order, failure recovery or tool choice needs more detail.
3. Check format, links, tool names and role permissions with the available deterministic tools. Let the product enforce permissions and state transitions. Describe how to use a tool and recover from a relevant refusal. Keep host-specific instructions only where the skill depends on the host. See the [authoring checks](references/checklist.md#authoring-checks).
4. Add or update [evaluation fixtures](references/evaluation.md) for the behavior in question. A complete case is required for a new project skill install and for `skill_eval`. Use a model run when requested or authorized and useful for the decision. Report what was checked, what needs runtime evidence and any actual scores when a run produced them.

If the user wants to install the ready draft, give them `tmb skill install <name> --role <role>`, repeating `--role` for each intended role. Summarize what they will approve, including source and capabilities for a published skill. The user runs the command in a terminal and supplies the typed approval. Use the install gate's diagnostics to correct the draft if it refuses.

After a successful approved install, follow the [post-install checklist](references/checklist.md#after-installation) to choose the docs or code workflow for project skills. Keep published copies out of Git.
