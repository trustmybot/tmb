---
name: tmb-prompt-engineering
description: Authors and reviews agent role prompts, shared rules, and Agent Skills. Use when deciding where agent instructions belong, changing how agents select or follow them, checking skill loading or tool permissions, or vetting, installing, or evaluating a skill.
metadata:
  mcp-server: tmb
---

# Author and audit agent prompts

Find the desired behavior and the current instructions, project evidence and permissions. Reuse decisions already made. Ask only when a missing answer would change the result materially or the action requires authorization.

| Request or instruction | Route |
|---|---|
| A check or fixed action code can decide | Put it in code or an MCP tool. Keep any judgment about when to call it in the prompt. |
| Standing instructions for one role | [Roles](references/roles.md) |
| Standing instructions shared by multiple roles | [Rules](references/rules.md) |
| A situational workflow, including a new or revised skill | [Skills](references/skills.md) |
| Vet, draft from an approved copy, install, restore or roll back a skill | [Installation](references/installation.md) |
| Diagnose loading or assess changed judgment | [Evaluation](references/evaluation.md) |
| Audit prompt behavior, skill selection or tool permissions | [Audit](references/audit.md) |

Use tmb-review (references/doc-review.md) for documentation consistency, including drift between prompts and product documentation.

Read the reference for the requested route. Keep the prompt focused on the decision, required inputs, observable result and recovery that the agent needs. Verify tool names, inputs and the acting role's access before prescribing calls. Use the supported TMB workflow for changes, and keep inspection read-only when the user asks for a report.

Check structure and permissions with deterministic tools. For a change to judgment, define observable successes and failures for the old and new instructions, including a nearby request and unwanted actions where relevant. Run a comparison when authorized and useful. Report what you observed and what remains unverified.
