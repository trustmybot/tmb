# Templates for a tmb skill

These templates follow the structure of Anthropic's [The Complete Guide to Building Skills for Claude](https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf): the frontmatter on pp.10-11, the description on pp.11-12, the body on pp.12-13 and phases in Pattern 2 on p.23. Copy a template, then replace each `[bracketed]` part. The examples are tmb's own.

## Contents

1. Skill folder
2. Frontmatter
3. Description
4. Body, one phase
5. Body, several phases
6. Step lines
7. Troubleshooting entry

## 1. Skill folder

```
tmb-[situation-name]/
├── SKILL.md          # required, exactly this name
├── scripts/          # optional: code a step runs
├── references/       # optional: detail one step needs, linked from that step
├── assets/           # optional: templates the output uses
└── evals/            # its cases (references/evaluation.md); never loaded with the skill
```

The folder is in kebab-case and has no README.md.

## 2. Frontmatter

```yaml
---
name: tmb-[situation-name]
description: [See section 3]
metadata:
  mcp-server: tmb
---
```

- **`name`:** kebab-case, the same as the folder, and never containing "claude" or "anthropic".
- **`metadata.mcp-server: tmb`:** set it on every skill that calls tmb's tools. Each value is a string.
- **`license` and `compatibility`:** add them only when needed. `compatibility` is 1-500 characters.
- **Anywhere in the frontmatter:** no `<` or `>`.

## 3. Description

The structure is `[What it does] + [When to use it] + [Key capabilities]`, then a negative trigger when a neighbour skill exists.

```
description: [What it does, one sentence]. Use when the user says "[phrase]", "[phrase]" or "[phrase]", or [the situation]. Covers [capability], [capability] and [capability]. Do NOT use for [the neighbour's case] (use [neighbour skill] instead).
```

Rules:
- Use 2-4 sentences and stay under 1,024 characters.
- The trigger phrases are words a user would really say, never only tmb's tool names.
- Mention file types when they matter.

**Good:**

```
# Specific, with trigger phrases, capabilities and a neighbour
description: Recovers when a tmb step fails or stalls - a refused close, a merge conflict, a failed review, a run that never ended. Use when the user says "the close failed", "the review failed", "it's stuck" or "drop this task". Covers who fixes each failure, fix tasks after a failed review, and abandoning a task nobody will finish. Do NOT use for planning new work (use tmb-software-planning instead).
```

**Bad:**

```
# Too vague
description: Helps with tmb tasks.

# No triggers: says what, never when
description: Writes thorough specs for tasks.

# Too technical: only tool names, nothing a user says
description: For tmb's planner: when task_close or task_start is refused.
```

**When it misfires:**
- **It never loads:** add the user's phrases and the situations, then ask the model "When would you use the [name] skill?" and compare its answer with the description.
- **It loads too often:** narrow the "when" and add or sharpen the negative trigger.

## 4. Body, one phase

````markdown
# [Skill title]

[One or two lines: what this skill is for and why, when that is not obvious.]

## Instructions

### Step 1: [First major step]
[What happens, and why when the reason is not obvious.]
Call MCP tool: `[tool_name]`
Parameters: [field] (from [where the value comes from])
Wait for: [what success looks like]

### Step 2: [Next step]
[...]

## Examples

Example 1: [common scenario]
User says: "[their words]"
Actions:
1. [first call or decision]
2. [next]
Result: [what is true at the end]

## Troubleshooting

Error: [the tool's real refusal message]
Cause: [why it happens]
Solution: [what to do, and who acts]
````

## 5. Body, several phases

Use phases when the work runs in stages, such as before, while and after a task. The steps are numbered straight through: Phase 2 starts at the step after Phase 1's last.

````markdown
# [Skill title]

## Instructions

### Phase 1: [Before ...]

#### Step 1: [name]
[...]

#### Step 2: [name]
[...]

### Phase 2: [While ...]

#### Step 3: [name]
[...]

### Phase 3: [After ...]

#### Step 4: [name]
[...]

## Examples
[as in section 4]

## Troubleshooting
[as in section 4]
````

## 6. Step lines

| Step does | Write |
|---|---|
| Calls a tmb tool | ``Call MCP tool: `name` `` then `Parameters:` (with where each value comes from) and `Wait for:` |
| Runs a script or command | ``Run `whole command` `` then what a pass and a fail look like |
| Makes a judgment | What to decide, on what evidence, and when to stop |
| Points to detail | ``Read `references/[file].md` for [what it holds]`` |
| Is critical | ``CRITICAL: Run `[the check]` before [the moment].`` Keep it short, and name the check behind it. |

Be specific and actionable:
- **Bad:** "Validate the links."
- **Good:** "Run `npm run lint`; each error names the file and line, so fix that line."

## 7. Troubleshooting entry

```markdown
Error: [the exact refusal or error text the step meets]
Cause: [why it happens]
Solution: [the fix, and who makes it; a failure another skill covers names that skill]
```
