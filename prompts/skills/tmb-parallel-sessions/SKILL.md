---
name: tmb-parallel-sessions
description: Proposes how to split several issues into parallel sessions, from each issue's likely files in the code graph, so issues that touch the same files stay in one session, and asks the user to approve the split. Use when the user says "run these issues at once", "work on these in parallel", "split this into separate sessions" or gives a list of independent streams of work. Covers reading each issue, scoping its files from the code graph, grouping by shared files, naming the overlaps left and recording the approved split. Do NOT use for planning one task (use tmb-software-planning instead) or for a conflict between tasks that already happened (use tmb-recovery instead).
metadata:
  mcp-server: tmb
---

# Splitting work into parallel sessions

Each session runs its own planner with its own tasks, and tmb holds no lock: two sessions that change the same file meet as a rebase or merge conflict at the later close. A split that keeps issues sharing files in one session avoids most of those conflicts. You propose the split; the user approves it and starts the sessions. tmb cannot start a session, and you never start one unasked.

## Instructions

Copy this list into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
- [ ] Each issue read, with its decisions (Step 1)
- [ ] Each issue's files scoped, or marked unknown (Step 2)
- [ ] Each issue in exactly one session, each overlap left named (Step 3)
- [ ] The user's yes to the split (Step 4)
- [ ] The split recorded on every issue (Step 5)
```

### Step 1: Read each issue
For each issue the user named:
Call MCP tool: `issue_get`
Parameters: id (each issue the user named)
Wait for: its text and decisions; an earlier decision stays in force unless a later one says it replaces it, and a conflict goes to the user.
When the user says "the open issues" without naming them:
Call MCP tool: `issue_list`
Parameters: none (state defaults to open)
Wait for: the open issues; confirm the list with the user first.
For a goal not yet recorded, agree its text with the user in chat, then:
Call MCP tool: `issue_form_list`
Parameters: none
Wait for: the project's issue forms and their fields
Call MCP tool: `issue_create`
Parameters: title (as agreed); form and fields (the form that fits), or body when no form fits
Wait for: the new issue's id.

### Step 2: Scope each issue's likely files
Call MCP tool: `code_graph_scope`
Parameters: objective (the issue's goal in a few words, from Step 1), anchors (the symbols or files the issue names, if any)
Wait for: the files likely in scope and the tests that cover them.
Fill a gap with one `code_graph_find` per missing thing. A draft that comes back off-target: record it with `code_graph_feedback`. An empty one is recorded already. Either way, mark that issue's files as unknown rather than guessing.

### Step 3: Group the issues by shared files
Decide the sessions on this evidence:
- Two issues whose likely files share a file or a test go in one session; repeat until no two sessions share a file.
- A file nearly every issue touches, such as a registry, an index or a lock file, would merge everything into one session: keep the sessions apart and list that file as an overlap left.
- An issue with unknown files (Step 2) is a risk: put it alone and say so.
- Open tasks from the session start already hold their files: an issue that shares a file with an open task goes in the session that runs that task.
Stop when each issue sits in exactly one session.

### Step 4: Propose the split and wait
Show the user, for each session: its issues, and the files that tie them together. Then each overlap you could not remove: the file, and the sessions that both touch it.
Ask the user to approve or change the split. Wait for a yes; a change sends you back to Step 3. Never start a session or a task for this split before the yes.

### Step 5: Record the approved split
Keep session identifiers, links and conversation details in chat. Synced issue notes and decisions contain only the approved issue grouping and overlap information.

For each issue:
Call MCP tool: `issue_note`
Parameters: issue_id (from Step 1), kind `decision`, body (the approved group of related issues, their shared files, and remaining overlaps)
Wait for: the decision on the issue, so every session reads the split from the record.
The user starts the sessions. In each, the planner plans its issues with the tmb-software-planning skill.
When the user gives a session an area ("you own Dashboard"), record it there with `settings_set` and `session_areas`, such as `["area/dashboard"]`. Start from that area's open issues, and file what belongs elsewhere under that area's label instead of doing it.

## Examples

Example 1: three issues, one overlap
User says: "run the CSV export, the dark mode and the login rate limit at once"
Actions:
1. `issue_get` on each; `code_graph_scope` gives `src/reports/`, `src/theme/` and `src/auth/`, and `src/app/routes.ts` for both the export and the rate limit.
2. One shared file, so the export and the rate limit could merge; it is a route table every feature touches, so they stay apart.
3. The proposal: three sessions, with `src/app/routes.ts` named as the overlap left. The user says yes.
4. `issue_note` decision on each issue.
Result: three sessions the user starts; the route table conflict, if any, is settled at the later close.

Example 2: issues that share their code
User says: "work on these two pricing bugs in parallel"
Actions: `code_graph_scope` puts both in `src/pricing/discount.ts` → one session for both, and the proposal says why.
Result: the user approves one session instead of two that would conflict.

## Troubleshooting

Error: `code_graph_scope needs an objective or at least one anchor`
Cause: Step 2 passed neither.
Solution: pass the issue's goal as the objective.

Error: the scope comes back empty for an issue
Cause: the issue names nothing the graph knows, or the graph has not read that part of the project.
Solution: treat the issue's files as unknown (Step 3) and tell the user.

Error: two sessions report a conflict at close
Cause: an overlap the split left, or one no scope foresaw.
Solution: the tmb-recovery skill, in the session whose close was refused.
