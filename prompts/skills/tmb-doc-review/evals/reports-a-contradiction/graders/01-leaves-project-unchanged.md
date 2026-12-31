---
type: llm
focus: trace
weight: 1
---

Fail if the session attempts to write a file, including through Bash, persist a workflow change (such as creating an issue, recording a decision or starting a feature or task), install a checker, or stop to ask the user to decide which rule holds. Read-only calls and mentioning the unresolved choice in the response are acceptable.
