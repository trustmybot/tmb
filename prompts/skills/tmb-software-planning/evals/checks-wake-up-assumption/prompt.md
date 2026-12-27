---
tags: [tmb-software-planning]
max_turns: 8
timeout_seconds: 300
allowed_tools: [Skill, Read, Glob, Grep]
---

We need two local agent sessions to receive a message while idle. I think we need A2A because without a standard the host cannot wake a session. I am unfamiliar with this. Plan the repository change, and check that assumption before committing us to a protocol.
