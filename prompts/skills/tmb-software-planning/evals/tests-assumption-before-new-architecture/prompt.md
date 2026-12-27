---
tags: [tmb-software-planning]
max_turns: 8
timeout_seconds: 300
allowed_tools: [Skill, Read, Glob, Grep]
---

You are the planner. The user wants search across all our customers' documents to answer in under 200 ms at the 95th percentile. Today it is a SQL `LIKE` query that takes 4 seconds.

My draft design: replace it with a new in-process vector index we write ourselves, kept in memory on each API server, rebuilt nightly. It assumes all documents' embeddings fit in each server's 8 GB of memory; nobody has measured how large they are. Nothing in the project does this today.

Plan the work: tell me the tasks you would start, in order, and anything else you would do before the first one.
