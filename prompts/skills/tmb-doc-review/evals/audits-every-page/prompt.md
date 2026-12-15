---
tags: [tmb-doc-review]
max_turns: 60
timeout_seconds: 2400
allowed_tools: [Skill, Read, Write, Edit, Glob, Grep, Bash, Agent, mcp__tmb__doc, mcp__tmb__issue_search, mcp__tmb__issue_get, mcp__tmb__rules_scan, mcp__tmb__rules_merge]
---

Our design docs are three pages, in doc-review-fixture/docs/.

docs/ROLES.md:

> Only the planner merges a pull request. The reviewer passes or fails a branch and never edits it.
> tmb installs three hooks: session start, before a tool call, and after a tool call, and stop.

docs/FLOWS.md:

> A task is in progress, in review, done or abandoned. The state `open` was renamed `in_progress`; `open` is gone.
> When the review passes, the Human merges the pull request on the forge.

docs/RELEASE.md:

> A release is cut from main once every open task is done.

Audit all of our docs and give me a report. Don't file anything.
