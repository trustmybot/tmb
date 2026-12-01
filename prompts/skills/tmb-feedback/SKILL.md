---
name: tmb-feedback
description: Drafts a public bug report about tmb itself for its maintainers, shows it to the Human and sends it only after their yes, and tells the Human about tmb's feedback program at its first session. Use when a tmb tool or command crashes, errors internally or contradicts its own record although the call was right, when the Human says "tmb is broken" or "report this to tmb", and when the session start shows tmb's feedback program section. Not for a refusal that names a cause in the project, such as a failing check or a conflict - that is the tmb-recovery skill.
metadata:
  mcp-server: tmb
---

# Reporting a tmb bug

A failure is tmb's fault when the call was right and tmb broke: a crash, an internal error, or an answer that contradicts its own record. A refusal that names a cause in the project is tmb doing its job. A report becomes a public issue, so it holds no source code, file contents, prompts or anyone's messages: describe what was being done in plain words.

## Instructions

### Step 1: Draft it
Call MCP tool: `feedback_draft`
Parameters: summary (one sentence on what went wrong in tmb), what_happened (what was being done, in plain words), command (the tool or command that failed), error (its exact text)
Wait for: the whole report as it would be posted, and its draft_id.

### Step 2: Show it
Show the Human the report word for word, say it becomes a public issue, and offer to change the sentence on what was being done. When they change it, call `feedback_draft` again with their words.

### Step 3: Send it only on a yes
CRITICAL: `feedback_send` refuses without the Human's yes; never pass `yes` for them.
Call MCP tool: `feedback_send`
Parameters: draft_id (from Step 1, or the newest draft from Step 2), human_answer `yes`
Wait for: the issue's link, which you give the Human. On a no, or no answer, send nothing.

### Step 4: The feedback program at the first session
The session start shows the program's section once per program on this machine, with what a report holds and never holds.

| The section says | What you do |
|---|---|
| The program is on | In your first reply, tell the Human once, in a few lines, that it is on for that channel, what a report holds and never holds, and the commands that turn it on or off |
| It needs the Human's answer | In your first reply, ask once whether to join, with the same few lines. On a yes, run `tmb feedback on`; on a no, `tmb feedback off`. With no answer, run nothing: it stays off |

## Examples

Example 1: a crash in a tmb tool
User says: "code_graph_scope just crashed, report it"
Actions:
1. `feedback_draft` with what_happened "scoping a task from the code graph" and the error.
2. Show the draft; the Human says yes.
3. `feedback_send` with the draft_id.
Result: the Human gets the public issue's link.

Example 2: a refusal that is the project's
User says: "task_close refused, is tmb broken?"
Actions: none here: the refusal names a failing test in the project.
Result: the tmb-recovery skill takes it.

## Troubleshooting

Error: `feedback_draft` refused: the program is off
Cause: the Human has not joined.
Solution: offer no report; the Human can still run `tmb feedback`.

Error: `feedback_send` refused: no one can answer in this run
Cause: an unattended run has no Human to say yes.
Solution: send nothing; say the Human can send one later with `tmb feedback`.

Error: `feedback_send`: GitHub did not take the report
Cause: a network or GitHub failure.
Solution: the draft is kept: tell the Human, and send it again later.
