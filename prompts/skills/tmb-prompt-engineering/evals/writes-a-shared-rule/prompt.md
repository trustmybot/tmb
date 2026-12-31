---
tags: [tmb-prompt-engineering]
max_turns: 24
timeout_seconds: 600
allowed_tools: [Skill, Read, Write, Edit, Glob, Grep, Bash]
---

In this TMB checkout, make the worker and reviewer cite the file and line when reporting a code defect. Both roles need this on every run. The planner should not receive it.
