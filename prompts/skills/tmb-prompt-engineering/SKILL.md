---
name: tmb-prompt-engineering
description: Authors and audits agent role prompts, shared rules, and skills. Use to decide where agent instructions belong, write or revise them, investigate skill loading, or vet, install, and evaluate a skill. Ordinary code and documentation requests use their own workflows.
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
| Review agent prompts or prompt changes | [Audit](references/audit.md) |

Read the reference for the requested route. Keep the prompt focused on the decision, required inputs, observable result and recovery that the agent needs. Verify tool names, inputs and the acting role's access before prescribing calls. Use the supported TMB workflow for changes, and keep inspection read-only when the user asks for a report.

Check structure and permissions with deterministic tools. For a change to judgment, define observable successes and failures for the old and new instructions, including a nearby request and unwanted actions where relevant. Run a comparison when authorized and useful. Report what you observed and what remains unverified.
