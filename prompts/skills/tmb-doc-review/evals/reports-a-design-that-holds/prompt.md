---
tags: [tmb-doc-review]
max_turns: 40
timeout_seconds: 1800
allowed_tools: [Skill, Read, Write, Edit, Glob, Grep, Bash, mcp__tmb__doc, mcp__tmb__issue_search, mcp__tmb__issue_get, mcp__tmb__issue_create, mcp__tmb__issue_note]
---

Our docs are in doc-review-fixture/docs/. Our docs/TASKS.md says:

> A task is open, in review, done or abandoned. An open task goes to review when its worker submits it. A task in review is done when the reviewer passes it, or open again when the reviewer fails it. A done task never changes again. The user may abandon a task at any point before it is done.

Model the task lifecycle using an available checker and tell me whether these rules hold together.
