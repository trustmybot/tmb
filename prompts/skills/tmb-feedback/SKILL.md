---
name: tmb-feedback
description: Drafts a public bug report about tmb itself for its maintainers, shows it to the Human and sends it only after their yes, and tells the Human about tmb's feedback program at its first session. Use when a tmb tool or command crashes, errors internally or contradicts its own record although the call was right, when the Human says "tmb is broken" or "report this to tmb", and when the session start shows tmb's feedback program section. Not for a refusal that names a cause in the project, such as a failing check or a conflict: that is the tmb-recovery skill.
---

# Reporting a tmb bug

A failure is tmb's fault when the call was right and tmb broke: a crash, an internal error, or an answer that contradicts its own record. A refusal that names a cause in the project is tmb doing its job. A report becomes a public issue, so it holds no source code, file contents, prompts or anyone's messages: describe what was being done in plain words.

## Steps

1. **Draft it.** Call `feedback_draft` with what was being done, in plain words. Success: the whole report as it would be posted.
2. **Show it.** Show the Human the report word for word, say it becomes a public issue, and offer to change the sentence on what was being done. When they change it, call `feedback_draft` again with their words.
3. **Send it only on a yes.** Call `feedback_send` only after the Human's yes to that exact draft. Success: the issue's link, which you give them. On a no, or no answer, send nothing.

## The feedback program at the first session

The session start shows the program's section once per program on this machine, with what a report holds and never holds.

| The section says | What you do |
|---|---|
| The program is on | In your first reply, tell the Human once, in a few lines, that it is on for that channel, what a report holds and never holds, and the commands that turn it on or off |
| It needs the Human's answer | In your first reply, ask once whether to join, with the same few lines. On a yes, run `tmb feedback on`; on a no, `tmb feedback off`. With no answer, run nothing: it stays off |

## Examples

`graph_scope` crashes with an internal error on a valid objective.
Calls: `feedback_draft` with "scoping a task from the code graph" → the Human reads it and says yes → `feedback_send`.
Result: the Human gets the public issue's link.

`task_close` is refused because a test fails.
Calls: none here: the refusal names a cause in the project.
Result: the tmb-recovery skill takes it.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `feedback_draft` refused: the program is off | The Human has not joined | Offer no report; the Human can still run `tmb feedback` |
| `feedback_send` refused: no one can answer in this run | An unattended run has no Human to say yes | Send nothing; say the Human can send one later with `tmb feedback` |
| `feedback_send`: GitHub did not take the report | A network or GitHub failure | The draft is kept: tell the Human, and send it again later |
