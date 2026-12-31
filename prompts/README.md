# Prompts

Everything in this folder is a template, written once in no host's format: no file here works on its own. `tmb init` wires it into a project, and each `tmb init` after an update wires it again. The planner's role and the shared rules also reach the planner's session through the host's session start event.

The host's adapter writes each role, skill and rule into that host's own files, marked as tmb's, and the project's settings fill in what they override, such as each role's model and effort. Which folder a prompt belongs in is in [PROMPT_FILES.md](../docs/prompt-engineering/PROMPT_FILES.md); what an adapter does is in [ADAPTERS.md](../docs/architecture/ADAPTERS.md).

| Folder | Holds | Lands on Claude Code |
|---|---|---|
| [roles/](roles/) | One folder per role, its `ROLE.md`; a subagent role's header also holds its tools, skills, default model and effort, turns and cache time | Each subagent role: `.claude/agents/<name>.md`, the header's fields under Claude Code's own keys. The planner: its session's start text. |
| [skills/](skills/) | One folder per skill, its `SKILL.md` and any reference files | `.claude/skills/<name>/`, with `SKILL.md` and the reference files beside it |
| [rules/](rules/) | One folder per shared rule, its `RULE.md` | Appended to every role's prompt, in its agent file and in the planner's start text |

The Planner reads [the planning skill](skills/tmb-software-planning/SKILL.md) for repository work. Its main file covers the ordinary path through task start and links to references for defects, issue setup, exceptional scoping and launches, review, acceptance and delivery. Read references when their phase or situation arises. Review and delivery details stay out of the ordinary planning path. During a task, use the status-only brief for monitoring and the full brief for launch or details.
