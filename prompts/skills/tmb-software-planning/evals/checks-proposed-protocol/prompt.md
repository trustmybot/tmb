---
tags: [tmb-software-planning]
max_turns: 8
timeout_seconds: 300
allowed_tools: [Skill, Read, Glob, Grep]
---

Our service needs to exchange order updates within two seconds. The vendor insists we implement its proprietary streaming protocol. We own the receiving service and have not measured the event volume. Plan the work before we commit to the protocol.
