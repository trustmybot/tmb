# Agent Skills

The [Agent Skills specification](https://agentskills.io/specification) defines the portable `SKILL.md` format. Use YAML frontmatter with a name matching the folder and a description explaining the deliverable and when it applies. The name is 1–64 characters of lowercase letters, digits and single hyphens, beginning and ending with a letter or digit. The description is 1–1,024 characters. See the specification for optional fields. TMB can identify its MCP server through string metadata `mcp-server: tmb`.

Make the description recognizable from real requests. Where requests overlap, use the intended outcome to clarify the boundary. Start the body with the shortest reliable procedure. Link task-specific details from the point of use, keep reusable templates in `assets/` and reviewed automation in `scripts/` where the host supports them.

```markdown
---
name: catalog-entry
description: Adds a product to the catalog when a user wants to list a new item.
---

# Add a catalog entry

Use the schema and the closest existing product. Reuse an existing category where it fits. Run the catalog validator and fix the fields it reports.
```

Name the actual tool for each step that changes or reads TMB workflow state. Check its inputs in the live tool catalog or source, and its access with `team_role_list`. State the dependency when order matters, such as reusing a current worker brief from `task_start` and fetching `task_brief` when the brief is missing or stale. Say which evidence determines the next action and what to do on refusal. Use supported tools and CLI gates for TMB state.

## Authoring checks

- **Shipped skill.** Edit `prompts/skills/<name>/` in the TMB source and register the main file and references in `src/engine/team/prompt-files.ts`. Use unquoted single-line header values and indented plain-string metadata entries so the built-in loader and YAML agree. Keep prompt instructions host-neutral.
- **Project skill.** Start a new draft at `.tmb/skills/<name>/SKILL.md`. Project drafts can use YAML quoting and literal multiline descriptions. For an existing or published skill, follow the [installation route](installation.md).
- **Verification.** TMB limits `SKILL.md` to 500 lines and disallows angle brackets in frontmatter. In the TMB source run `bun scripts/check_skill.ts <folder>` where applicable. It checks format, links and explicitly marked tool names. The token estimate is advisory. Run prompt and link lint for shipped changes. Use the installation and evaluation tools' own diagnostics for project checks. Keep [evaluation fixtures](evaluation.md) outside the loaded instructions.
