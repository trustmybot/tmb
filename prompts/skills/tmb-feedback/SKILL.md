---
name: tmb-feedback
description: Drafts a public bug report about tmb itself for its maintainers, shows it to the user and sends it only after their yes, and tells the user about tmb's feedback program, with a notice once per program, or a question at each session start until they answer. Use when a tmb tool or command crashes, errors internally or contradicts its own record although the call was right, when the user says "tmb is broken" or "report this to tmb", and when the session start shows tmb's feedback program section. Do NOT use for a refusal that names a cause in the project, such as a failing check or a conflict (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Reporting a tmb bug

A failure is tmb's fault when the call was right and tmb broke: a crash, an internal error, or an answer that contradicts its own record. A refusal that names a cause in the project is tmb doing its job. A report becomes a public issue, so it holds no source code, file contents, prompts or anyone's messages: describe what was being done in plain words.

## Instructions

### Step 1: Draft it
Call MCP tool: `feedback_draft`
Parameters: summary (one sentence on what went wrong in tmb), what_happened (what was being done, in plain words), command (the tool or command that failed), error (its exact text)
Wait for: the whole report as it would be posted, its draft_id, its matches (earlier reports in the record and open issues on tmb's repo with the same failure), search_skipped (each search that did not run, and why) and ask (the question on what to do with the report), or answers, where a form showed the user the report and they answered: then go to Step 3 with it.

### Step 2: Show it, then ask
1. Show the user the whole report in your message, word for word, never inside a card, and offer to change the sentence on what was being done. When they change it, call `feedback_draft` again with their words and show the new draft.
2. Name each search in search_skipped, and why it was skipped.
3. Ask the question in ask exactly as it is written, through your host's question tool, or as its text where it comes as text. It names where the report goes and each match to add it to, so add no question of your own. When the question tool is missing, refused or cancelled, call `feedback_draft` with draft_id and as_text alone: the same question comes as numbered text, and no second draft is written.

### Step 3: Do what the user answered
CRITICAL: Pass only the user's own answer from this chat; `feedback_send` cannot tell who gave it. With no answer, do not call it.
Call MCP tool: `feedback_send`
Parameters: draft_id (from Step 1, or the newest draft from Step 2), answer (what the user picked, as the question tool or the user gave it)
Wait for: the issue's link, the comment's link, the match opened for the user to add to without gh, or word that nothing was sent; tell the user. When the answer is a filled bug form instead, ask the user to submit it; no issue link comes back.

### Step 4: The feedback program at the first session
The session start shows the program's section, with what a report holds and never holds: the notice once per program on this machine, the question at each session start until the user answers.

| The section says | What you do |
|---|---|
| The program is on | In your first reply, tell the user once, in a few lines, that it is on for that channel, what a report holds and never holds, and the commands that turn it on or off |
| It needs the user's answer | In your first reply, ask whether to join, with the same few lines. On a yes, tell the user to run `tmb feedback on`; on a no, `tmb feedback off`. With no answer, nothing changes: it stays off, and the next session start asks again |

## Examples

Example 1: a crash in a tmb tool
User says: "code_graph_scope just crashed, report it"
Actions:
1. `feedback_draft` with what_happened "scoping a task from the code graph" and the error.
2. Show the draft and ask its question; the user picks sending a new report.
3. `feedback_send` with the draft_id and that answer.
Result: the user gets the public issue's link.

Example 2: a refusal that is the project's
User says: "task_close refused, is tmb broken?"
Actions: none here: the refusal names a failing test in the project.
Result: the tmb-recovery skill takes it.

Example 3: the same crash was reported before
User says: "tmb task list crashed again, report it"
Actions:
1. `feedback_draft` with the error; its matches hold the open issue filed last week.
2. Show the draft and ask its question; the user picks adding to that issue.
3. `feedback_send` with the draft_id and that answer.
Result: the user gets the comment's link, and no second issue is filed.

## Troubleshooting

Error: `feedback_draft: the feedback program is off: <why>. Do not offer a report; …`
Cause: the program is off on this machine, as the refusal says: the user never joined or left it, or an environment variable turns it off.
Solution: offer no report; the user can still run `tmb feedback`.

Error: `feedback_send: no one can answer in this run, so no report is sent; …`
Cause: an unattended run has no one to answer.
Solution: send nothing; say the user can send one later with `tmb feedback`.

Error: `feedback_send: GitHub did not take the report: <error>. The draft is kept at <id>.`
Cause: a network or GitHub failure.
Solution: the draft is kept: tell the user, and send it again later.

Error: `feedback_send: Bug report: what was given is not an answer to …`
Cause: the answer is not one clear pick among this draft's options, such as a plain yes.
Solution: nothing was sent. Ask the question again and pass what the user picks; never choose the nearest option for them.
