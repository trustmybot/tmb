---
name: tmb-feedback
description: Drafts a public bug report about tmb itself for its maintainers, shows it to the Human and sends it only after their yes, and tells the Human about tmb's feedback program: a notice once per program, or a question at each session start until they answer. Use when a tmb tool or command crashes, errors internally or contradicts its own record although the call was right, when the Human says "tmb is broken" or "report this to tmb", and when the session start shows tmb's feedback program section. Do NOT use for a refusal that names a cause in the project, such as a failing check or a conflict (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Reporting a tmb bug

A failure is tmb's fault when the call was right and tmb broke: a crash, an internal error, or an answer that contradicts its own record. A refusal that names a cause in the project is tmb doing its job. A report becomes a public issue, so it holds no source code, file contents, prompts or anyone's messages: describe what was being done in plain words.

## Instructions

### Step 1: Draft it
Call MCP tool: `feedback_draft`
Parameters: summary (one sentence on what went wrong in tmb), what_happened (what was being done, in plain words), command (the tool or command that failed), error (its exact text)
Wait for: the whole report as it would be posted, its draft_id, its matches (earlier reports in the record and open issues on tmb's repo with the same failure) and search_skipped (each search that did not run, and why).

### Step 2: Show it
Show the Human the report word for word, say it becomes a public issue, and offer to change the sentence on what was being done. When they change it, call `feedback_draft` again with their words.

| The draft has | What you show and ask |
|---|---|
| Matches with a link | Each match's link and title, or who wrote it when the title is withheld, then ask: add this report to one of them, or send a new report |
| No matches | Nothing more: ask whether to send it |
| A search in search_skipped | That it was skipped, and why; a new report can still be sent |

### Step 3: Send it only on a yes
CRITICAL: Pass human_answer `yes` only after the Human's own yes in this chat; `feedback_send` cannot tell who said it.
Call MCP tool: `feedback_send`
Parameters: draft_id (from Step 1, or the newest draft from Step 2), human_answer `yes`, add_to (the match's url, only when the Human chose to add to that match)
Wait for: the issue's link, or with add_to the comment's link, or the match opened for the Human to add to without gh; give it to the Human. When the answer is a filled bug form instead, ask the Human to submit it; no issue link comes back. On a no, or no answer, send nothing.

### Step 4: The feedback program at the first session
The session start shows the program's section, with what a report holds and never holds: the notice once per program on this machine, the question at each session start until the Human answers.

| The section says | What you do |
|---|---|
| The program is on | In your first reply, tell the Human once, in a few lines, that it is on for that channel, what a report holds and never holds, and the commands that turn it on or off |
| It needs the Human's answer | In your first reply, ask whether to join, with the same few lines. On a yes, tell the Human to run `tmb feedback on`; on a no, `tmb feedback off`. With no answer, nothing changes: it stays off, and the next session start asks again |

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

Example 3: the same crash was reported before
User says: "tmb task list crashed again, report it"
Actions:
1. `feedback_draft` with the error; its matches hold the open issue filed last week.
2. Show the draft and the match; the Human picks adding to the match and says yes.
3. `feedback_send` with the draft_id and add_to the match's url.
Result: the Human gets the comment's link, and no second issue is filed.

## Troubleshooting

Error: `feedback_draft: the feedback program is off: <why>. Do not offer a report; …`
Cause: the program is off on this machine, as the refusal says: the Human never joined or left it, or an environment variable turns it off.
Solution: offer no report; the Human can still run `tmb feedback`.

Error: `feedback_send: no one can answer in this run, so no report is sent; …`
Cause: an unattended run has no Human to say yes.
Solution: send nothing; say the Human can send one later with `tmb feedback`.

Error: `feedback_send: GitHub did not take the report: <error>. The draft is kept at <id>.`
Cause: a network or GitHub failure.
Solution: the draft is kept: tell the Human, and send it again later.

Error: `feedback_send: add_to <url> is not one of draft <id>'s matches; …`
Cause: the url is not among the matches `feedback_draft` returned for this draft.
Solution: pass a match's url exactly as returned, or leave add_to out to send a new report.
