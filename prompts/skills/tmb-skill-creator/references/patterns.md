# The five skill patterns, over tmb's tools

Read this in Step 2, while you write the use cases. Each pattern is from the Guide (chapter 5, p.22-24), rewritten so the example uses tmb's real tools. Most skills lean problem-first: the user names an outcome and the skill orders the calls. Tool-first skills teach the best use of tools the user already has.

Step format for every pattern (Guide p.22):

```markdown
### Step 2: Start the fix task
Call MCP tool: `task_start`
Parameters: issue_id, feature (from Step 1), kind, intent, files, criteria
Wait for: the task id and its worker brief
```

A script or command is ``Run `whole command` ``. A judgment step says what to decide and on what evidence.

## 1. Sequential workflow orchestration

Use when: several calls in a set order.
Holds: explicit order, what each step takes from the one before, a check at each stage, rollback on failure.

```markdown
## Workflow: Open the topic's pull request

### Step 1: Bring the base in
Call MCP tool: `feature_update`
Parameters: feature
Wait for: the base brought in (how: merged, fast_forward or none), or a refusal naming the conflicting files

### Step 2: Review the tip
Call MCP tool: `feature_brief`
Parameters: feature
Then start the reviewer with the brief's feature line at the head of its prompt.
Wait for: a pass recorded on the tip

### Step 3: Open the pull request
tmb's way, which also records it:
Call MCP tool: `feature_pr`
Parameters: feature, title, body
Wait for: the pull request's link
```

Fails if: Step 3 runs before Step 2's pass. `feature_pr` refuses a tip with no pass or waiver; the skill's job is to run the review first, so that refusal never comes up.

## 2. Multi-MCP coordination

Use when: one job spans tmb and another server.
Holds: clear phases, the data passed between them, a check before each phase, central error handling.

```markdown
### Phase 1: Read the goal (tmb)
Call MCP tool: `issue_get`
Parameters: id

### Phase 2: Read the upstream ticket (the project's tracker tools)
Read the ticket the issue links to.

### Phase 3: Record what was found (tmb)
Call MCP tool: `issue_note`
Parameters: issue_id (from Phase 1), kind `note`, body (the ticket's acceptance criteria, from Phase 2)
Wait for: the note on the issue
```

In a skill, name the other server by what it does ("the project's tracker tools"), never by a host tool name.

## 3. Iterative refinement

Use when: the result improves by rounds.
Holds: explicit quality criteria, the check that measures it, when to stop.

```markdown
### Step 1: Draft
Write the change: a function, a page, a description.

### Step 2: Quality check
Run `npm test`
A fail names the test and what it expected.

### Step 3: Refine
1. Change the draft for each failing test.
2. Run the check again (Step 2).
3. Stop when every test passes, or after three rounds: then ask the Human.
```

## 4. Context-aware tool selection

Use when: one goal, a different tool by case.
Holds: the decision criteria, a fallback, telling the user why.

```markdown
### Step 1: Choose the tool
Decide from `task_history`'s trail:
- The task's approach is wrong, or nobody will finish it → Call MCP tool: `task_abandon`, Parameters: id, reason
- The work is committed and only the close is missing → Call MCP tool: `task_close`, Parameters: id, reason
- The worker stalled with work left → start a new worker on the same task id

### Step 2: Tell the Human which you chose and why
```

## 5. Domain-specific intelligence

Use when: the tool can act, but the rule for acting is knowledge the tool lacks.
Holds: the rule before the action, the decision recorded, an audit trail.

```markdown
### Step 1: Scope check
Call MCP tool: `code_graph_scope`
Parameters: objective, anchors
Wait for: the draft files and the tests that cover them

### Step 2: Decide the scope
Decide the files a reviewer will need and the tests that prove it, from Step 1's draft; stop when each criterion has a test.

### Step 3: Start the task
Call MCP tool: `task_start`
Parameters: issue_id, kind, and intent, files and criteria (from Step 2)
Wait for: the task id

### Step 4: Record why
Call MCP tool: `issue_note`
Parameters: issue_id, kind `decision`, body (why these files were chosen)
Wait for: the decision on the issue
```

## Tool-first or problem-first

| Framing | User says | The skill gives |
|---|---|---|
| Problem-first | "Ship this topic." | The calls, in order |
| Tool-first | "How should I use code_graph_scope?" | When each field matters, and the best order |
