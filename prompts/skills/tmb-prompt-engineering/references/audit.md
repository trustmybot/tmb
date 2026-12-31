# Prompt audit

1. Record the revision and scope. For a full audit, inventory `prompts/roles/`, `prompts/rules/`, `prompts/skills/` and their references against the loader. For a PR, use the base-to-head diff, including additions, deletions, renames and affected callers. Identify evaluation fixtures separately.
2. Track what was read, checked by a tool, unavailable or outside scope. For roles and rules, verify the audience and load point. For skills, check the description against plausible requests and the links against the decision that needs each reference.
3. Verify commands, inputs and role permissions against code, product docs and the live catalog. Trace requests for conflicting guidance, unsafe instructions in untrusted data, stale steps, needless questions, repeated tool calls and writes outside the user's request. Identify the decision or gate each questioned step serves.
4. Report authority and correctness failures first. Give each finding a path and line, triggering request, observed or predicted consequence and specific fix. Record coverage by category and any omissions, tests, hosts and runtime limits. A report-only audit ends with findings and makes no changes.

For example, when a role prompt calls a tool denied to that role, cite the prompt and the effective permission, state which task stops and identify the supported route. An unrun scenario is a prediction even if the permission check makes the refusal predictable.
