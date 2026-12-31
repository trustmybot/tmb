---
name: tmb-feedback
description: Drafts a public bug report about tmb itself for its maintainers, shows it to the user and sends it only after their yes, and tells the user about tmb's feedback program, with a notice once per program. Use when a tmb tool or command crashes, errors internally or contradicts its own record although the call was right, when the user says "tmb is broken" or "report this to tmb", and when the session start shows tmb's feedback program section. Do NOT use for a refusal that names a cause in the project, such as a failing check or a conflict (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Reporting a tmb bug

Use this workflow for an apparent tmb bug, such as an internal error on a valid call. For an inspection-only request, investigate and report findings without creating a feedback draft. For a refusal that names a project cause, use tmb-recovery.

1. Call `feedback_draft` with `summary`, `what_happened`, `command` and the relevant `error`. Exclude source code, file contents, prompts and messages. The default checks only the local record. Include `github_query` only when the user explicitly requests or authorizes GitHub duplicate lookup. Use a short, public-safe error excerpt without sensitive details. Omit it if no safe excerpt is available. Reuse the user's authorization and add no lookup question.
2. Show the user the whole report in your message and offer to change the sentence about what they were doing. Show the matches and each reason in `search_skipped`. For a draft-only request, stop after showing it. Otherwise ask `ask` exactly as given, through the host's question tool or as numbered text. If the question tool is unavailable, cancelled or gets no reply, call `feedback_draft` with only `draft_id` and `as_text` to show the same question. If the user changes the report, show the new draft before asking.
3. Pass only the user's own answer to `feedback_send` with the newest `draft_id`. With no answer, do not call it. Tell the user the outcome. If tmb opens a filled-in bug form, the user submits it. If GitHub refuses, report the error and where the draft was kept. If tmb refuses an unclear answer, retain the draft and let the user pick from its options.
4. When session start shows the feedback program's section, tell the user once per program on this machine that it is on, what a report holds and excludes, and how to turn it on or off. In your first reply, give the notice in a few lines without a question.

When the program is off, offer no report. When no one can answer, report the local file and leave sending to the user.
