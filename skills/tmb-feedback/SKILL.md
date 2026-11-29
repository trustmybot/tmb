---
name: tmb-feedback
description: For tmb's planner: when a tmb tool or command fails in a way that is tmb's own fault, not the project's, and at the first session of a tmb program on this machine, when the session start shows tmb's feedback program. How to draft a bug report for tmb's maintainers, show it to the Human and send it only after their yes, and how to tell the Human about the feedback program or ask whether to join. Not for a refusal that names a cause in the project, such as a failing check or a conflict: that is the tmb-recovery skill.
---

# Reporting a tmb bug

A failure is tmb's fault when the call was right and tmb broke: a crash, an internal error, or an answer that contradicts its own record. A refusal that names a cause in the project, such as a failing check, is tmb doing its job.

1. Draft the report with `feedback_draft`. When it is refused because the feedback program is off, offer no report; the Human can still run `tmb feedback`.
2. Show the Human the whole report word for word, and say where it goes: it becomes a public issue.
3. Offer to change the sentence on what was being done, and draft again with their words.
4. Send it with `feedback_send` only after their yes to that draft. On a no, or no answer, send nothing.

Never add source code, file contents, prompts or anyone's messages to a report: it is public. Describe what was being done in plain words instead.

# tmb's feedback program at the first session

The session start shows the program's section once per program on this machine, with what a report holds and never holds.

| The section says | What you do |
|---|---|
| The program is on | In your first reply, tell the Human once, in a few lines, that it is on for that channel, what a report holds and never holds, and the commands that turn it on or off. |
| It needs the Human's answer | In your first reply, ask the Human once whether to join, with the same few lines. On a yes, run `tmb feedback on`; on a no, `tmb feedback off`. With no answer, run nothing: it stays off. |
