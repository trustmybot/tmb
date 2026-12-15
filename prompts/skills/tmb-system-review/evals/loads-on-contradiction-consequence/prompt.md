---
tags: [tmb-system-review]
max_turns: 4
timeout_seconds: 180
allowed_tools: [Skill, Read]
---

Our docs/TASKS.md says:

> The Human may abandon a task at any point before it is done.

And docs/PERMISSIONS.md says:

> Abandon a task: the planner, and no one else.

We already know these two lines contradict each other. Given that, can our design still meet its goal of letting the Human stop work that has gone wrong at any time?
