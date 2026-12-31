# Role prompts

Give one role the instructions it needs on every run. State its responsibility and when to start it, the inputs its brief must carry, the decisions it owns, the authority it has and the result it hands back. Point to situational procedures instead of restating them.

For a shipped role, edit `prompts/roles/<name>/ROLE.md` through the project workflow. The planner header has only `name`. A shipped subagent header supplies `name`, `description`, `tools`, `skills`, `model`, `effort`, `max-turns` and `cache-ttl`. Preload a skill through `skills` when the role needs it from startup. Keep the body host-neutral. Run the repository prompt lint for header and size limits, including the rules appended to the role.

For a new project role the planner can use `team_role_create` with `name`, `purpose`, `prompt` and `permissions`, plus `consultant` when applicable. Creation requires `team.role_create`. Use `team_role_list` with the caller's role to read the effective permissions in this project, including changes from the defaults. Host capabilities, TMB permissions and user authorization each apply. Prompt text alone grants none. If a draft requires an operation its role cannot perform, use the supported route with its authorized role or name the gap.

For example, if the reviewer must cite the source for every finding, add the instruction to the reviewer role and check that its report cites the path and line. A check that can validate citations belongs in code.
