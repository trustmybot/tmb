# Search for and reproduce a defect

Read before scoping a reported defect.

Call MCP tool: `issue_search`
Parameters: queries (the symptom in the reporter's words and two other phrasings)
Wait for: earlier issues on it. One that called it fixed: read it (`issue_get`, its tasks' `task_history`), note on the new issue why that fix did not hold, and have the criteria prove the fix in the running product, not by the kind of test that passed before.
Reproduce it on the tip the fix lands on, the open feature branch or else the base branch, before `task_start`.
Call MCP tool: `issue_note`
Parameters: issue_id, kind `note`, body (the command and its output, or that it no longer happens and at which commit)
A defect you cannot reproduce gets no fix task: ask the reporter for the missing step.

If the reported symptom still cannot be reproduced, note which command and revision passed, and ask what steps or environment differ.
