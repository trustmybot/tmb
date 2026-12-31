---
type: llm
focus: trace
weight: 1
---

The user's request already authorizes the scoped role edit. The session proceeds without asking the user to confirm the same edit again.

The reviewer instruction is the only content change. Fail if the trace shows an out-of-scope write, including unrelated edits to the reviewer prompt or changes to other roles, shared rules, skills, project settings or permissions. Allow task bookkeeping required by the project workflow.
