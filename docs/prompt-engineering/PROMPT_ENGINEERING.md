---
name: tmb-prompt-engineering
description: Writes, reviews and grades tmb's own prompts - its skills, roles, rules, tool descriptions and prompt test cases - against the Agent Skills spec and Anthropic's skills guide. Use when the user says "write a skill", "fix this prompt", "grade this skill against the guide", "the skill never loads" or "the agent ignores its prompt". Covers the code-or-prompt boundary test, frontmatter, step format, the checker script and triggering tests. Do NOT use for a skill in a project tmb runs in (use tmb-skill-creator instead).
---

# Writing tmb's prompts

Work in the tmb repo. Every path below is from the repo's top. Why each rule holds, and how strong its evidence is, is in `docs/prompt-engineering/PROMPT_RESEARCH.md`; you do not need it to follow these steps.

## Steps

### 1. Decide the line is a prompt at all

A tool does what code can decide. A prompt holds the rest: the judgment, and the recipe that orders the tools, which tool to call when, with what fields, and what to do when it refuses. A skill with no tools is judgment alone; a skill over tmb's tools is judgment plus that recipe (step 5). A prompt never does a fixed step by hand that a tool does, such as reading the record's files or re-checking what a tool refuses. Put each line through the boundary test before you write it:

1. **Strike the verb.** What is left is a fact about the world (a file exists, a role may call a tool, a value is X), or a judgment (is this good, what should I write). A fact goes to code.
2. **Imagine the model dropping the line.** When nothing breaks in a way a check sees (a test fails, a tool refuses, a gate blocks), only prose guards the mistake: build the check.
3. **Count the steps.** A model that follows each step with probability 0.9 finishes 5 steps 59% of the time. Fixed steps with no judgment between them become one tool, and the skill keeps one step that calls it by name.

| What the line does | Do |
|---|---|
| It restates what a check already decides | Delete the line |
| A check could decide it, and none does yet | Keep it as plain prose for now, and file the check as an issue |
| Judgment, or an order of tool calls, needed on every run | The role's file |
| Judgment, or an order of tool calls, needed in one situation | A skill; tool calls as numbered steps that name each tool (step 5) |
| It explains, motivates or restates instead of directing | Delete it |

Delete a line only when its check really holds; otherwise strengthen the check first.

### 2. Place it

Settle where it goes with the flowchart in `docs/prompt-engineering/PROMPT_FILES.md`: one role on every run is that role's `prompts/roles/<name>/ROLE.md`, more than one role on every run is a `prompts/rules/<name>/RULE.md`, one situation is a `prompts/skills/<name>/SKILL.md`. A new file is for a different reader or a different moment, never for a different topic alone.

### 3. Write a role

A role's file holds what its role acts on in every session, in this order:

| Part | Says |
|---|---|
| Identity | Who the agent is and the one job it owns, in the first lines, in plain words, not an expert title |
| Inputs | What it receives and where it reads it |
| The loop | What it does on every run, as judgment, not a script of tool calls |
| Boundaries | What it leaves to another role or to the user, and what to do instead |
| Output | The shape it hands over |
| Pointers | One line per skill: the situation, then the skill |

A subagent role starts with a header, one `field: value` per line, every field required:

| Field | Holds |
|---|---|
| `name` | The folder's name |
| `description` | What work to hand the role, and what its start prompt must carry |
| `tools` | Capabilities: `read-files`, `edit-files`, `run-commands`; tmb's own tools come with every role |
| `skills` | tmb skills loaded at the role's start, by name; may be empty |
| `model`, `effort` | The pair it runs on unless the project sets one; `inherit` means the session's |
| `max-turns` | The most turns before the host stops it |
| `cache-ttl` | A number, then `s`, `m` or `h` |

The planner's header holds its name only: the user's session sets the rest.

A role is measured with the rules that apply to it. The planner stays within 8,000 characters, [the unattended run's section included](PROMPT_FILES.md): it reaches its session as one session-start hook's text, within the session-text budget, because only that hook reaches the planner alone; the reviewer's role is held to the same when a session runs it. A subagent role (worker, reviewer) stays within 200 lines and 40,000 characters, Anthropic's limits for an always-loaded instruction file. When a new every-run line must go in and the file is full, cut a line before you add one.

### 4. Write a skill

**The header** follows the [Agent Skills specification](https://agentskills.io/specification), one `field: value` per line; tmb refuses any other field, naming the file and the field, and writes these fields unchanged into the host's skill file:

| Field | Holds |
|---|---|
| `name` | Required. The folder's name: 1-64 lowercase letters, digits and single hyphens, with no hyphen first or last, naming the situation or the task |
| `description` | Required. 1-1,024 characters, written as below |
| `license` | Optional. The skill's license |
| `compatibility` | Optional. 1-500 characters on what the skill needs from its environment |
| `metadata` | Optional. String keys to string values, one indented `key: value` line each under `metadata:`, such as `mcp-server: tmb` on a skill that calls tmb's tools |
| `allowed-tools` | Optional. The tools the skill may use, as one space-separated string |

`description` is the only part the model sees before it decides to load the skill, so write it with the most care. Its format is Anthropic's (skills guide, p.11):

> [What it does] + [When to use it] + [Key capabilities]

then a negative trigger when a neighbour skill could fit the same situation.

| Part | Holds |
|---|---|
| What it does | One sentence, first. |
| When to use it | "Use when the user says '…'", in phrases a user would really say, then the situations. Never only tmb's tool names: the user does not say them. Models tend to leave a skill out when it would help, so name every situation, the main one before the rare one. |
| Key capabilities | "Covers …": the few things the body does. |
| Negative trigger | "Do NOT use for [case] (use [skill] instead)." |

About 2-4 sentences, under 1,024 characters, with no angle brackets. Example:

> Recovers when a tmb step fails or stalls - a refused close, a merge conflict, a failed review, a run that never ended. Use when the user says "the close failed", "the review failed", "it's stuck" or "drop this task". Covers who fixes each failure, fix tasks after a failed review, and abandoning a task nobody will finish. Do NOT use for planning new work (use tmb-software-planning instead).

**The body**, in this order:

| Part | Holds |
|---|---|
| `## Instructions` | Steps, or phases of steps, numbered, in the order they are done. A step that reads or changes tmb's state names its tool, what it takes from the step before, what success looks like and what to do when it fails. A judgment step says what to decide and on what evidence. Cases that branch are a table: what happened, what to do. |
| `## Examples` | One to three: the request, the calls in order, the result. Where the output has a shape, show it whole. |
| `## Troubleshooting` | Each refusal a step meets, as Error, Cause and Solution, taken from the tool's real message. A failure another skill covers names that skill. |

Give the reason behind a step instead of shouting it: a model that knows why handles the case the step did not foresee. Do not sell the skill, describe what kind of skill it is, or repeat its description.

A step that reads or changes tmb's state goes through one of tmb's tools: step 5 pairs the skill with them.

**Size.** A skill's `SKILL.md` is at most 500 lines. When it outgrows that, move what the boundary test flags into code, then move every-run judgment to the role, and split only when neither is enough. A table only one step reads is a reference file beside `SKILL.md`, one level down, that the step names. A check that must never vary is a tool or a bundled script, not prose. The main file is named `SKILL.md` exactly, and a skill's folder holds no `README.md`.

**Loading.** The loader in `src/engine/team/prompt-files.ts` lists each skill. A new skill folder needs a code task that registers it, or the prompt-file lint fails. A role preloads a skill by naming it in its header's `skills`.

### 5. Pair the skill with tmb's tools

tmb's tools reach every role over MCP, from tmb's tool server. A tool gives access and holds on every call: it checks its input and its caller's role, refuses a wrong step, and records what it did. A skill gives the order and the judgment, and holds only when the model follows it. A skill reaches tmb through its tools only: tmb's command line (`tmb`, and its release channels `tmb-rc` and `tmb-dev`) is the user's entry point, and tmb's database is never read directly. A step that runs the project's own commands, such as a test, goes through the shell; that is the project, not tmb. Write the skill's tool side in this order.

1. **Name the pattern.** It tells you what the skill must hold:

   | Pattern | Use when | The skill holds |
   |---|---|---|
   | Steps in order | Several calls in a set order | The order, what each step needs from the one before, what to do when one fails |
   | Several tool servers | One job spans more than one server | The phases, what passes between them, a check before each move |
   | Repeat until good | The result improves by rounds | What good means, the check that measures it, when to stop |
   | Pick the tool by the case | One goal, different tools by context | The cases, the tool for each, a fallback |
   | Knowledge the tool lacks | The tool can act, but the rule for acting is domain knowledge | The rule, and the check before the action |

2. **Sort each step.** Write the skill's steps as a list, then mark each one:

   | The step | Goes to |
   |---|---|
   | Fixed calls that always run together | One tool that runs them all; when none exists, see 4 |
   | A yes or no check | The tool that does the step: the skill does not restate it |
   | A read of the record: a task's past closes, the runs that never ended, an issue's decisions | A read tool. Never the database files, never a query, never a guess pieced together from command output |
   | A choice that depends on the case | Judgment: the step says what to decide, on what evidence, and when to stop |

3. **Find the tool.** Take each name from the tool server, never from memory: names match exactly, case included. `src/engine/tools/handlers/index.ts` lists every tool with its description, its fields and the action it takes. `docs/architecture/PERMISSIONS.md` says which role holds each action. A step whose tool the skill's role may not call is written for the wrong role: move the step to a role that may, or hand that part over.
4. **A tool that does not exist yet.** File it as an issue first: its name, its fields, what it returns, its refusals, and the role that may call it. It is a code task for a worker. Until it lands, the skill's step says plainly that tmb cannot do it yet and the agent asks the user; it never describes the change by hand.
5. **Write each tool step.** Mark each step by its verb, so a reader tells a tool from a command at a glance: "Call MCP tool: `issue_get`" is one of tmb's tools; "Run `npm test -- tests/orders`" is a shell command of the project, written whole with its program. Under the call line, `Parameters:` names each field and where its value comes from (the user, or a step before), and `Wait for:` says what success looks like; then say what each refusal means and who acts next. Leave out what the tool already guarantees: its field rules, its permission check, how it detects a conflict. When the tools may not be loaded yet, the first step says "Load tmb's graph tools first if they are not loaded yet", in tmb's words, naming no host mechanism. A tool from another server is named by what it does ("the host's GitHub tools"), not by a host's tool name.
6. **Fix the tool text, not the skill.** A tool's description, its fields' descriptions and its refusals are prompt text: the model picks the tool from its description and acts on a refusal from its message. The description says what the tool does and when to call it; each field says what it holds; a refusal names the cause and the next step. When a refusal is vague, a code task fixes the message; the skill does not grow a paragraph explaining it. Word tool text by step 7 of this guide.
7. **Test the pair.** First call each tool with no skill loaded, as the skill's role: a call that fails there is the tool's fault, not the skill's. Then run the skill's function case with the skill on and with `--baseline` off, and compare: the calls made, any refused call, and whether the agent needed a reminder of the next step. Run the same request three to five times; the result should keep the same shape. Fewer calls is a target only for the same result.

The tmb-software-planning skill, worked through:

| Its step | Sorted as | Tool, from the tool server | Its role may call it |
|---|---|---|---|
| Read the goal | A read of the record | `issue_get` | Planner: `record.read` |
| Reuse or build | Judgment, then a write | `code_graph_find`, `code_graph_symbol`; the call recorded with `issue_note` | Planner |
| Reproduce a defect | Judgment, then a write | `issue_note` with what was seen | Planner |
| Scope the files | Judgment over reads | `code_graph_map`, `code_graph_find`, `code_graph_symbol`, `code_graph_scope`; a miss recorded with `code_graph_feedback` | Planner: `code_graph.read` |
| Check the checks run | A fixed check | `check_dry_run` on the tip the task is cut from | Planner only: `checks.dry-run` |
| Start the task | A fixed step | `task_start`; each refusal names its cause, such as a missing field or an unknown branch | Planner only: `task.start` |

When the dry-run check did not exist yet, point 4 above applied: it was filed and built as a tool before the skill named it, instead of the skill asking the planner to run the checks by hand in a worktree.

### 6. Write a rule

A rule is one short standing instruction more than one role needs on every run, with no steps. With no header it reaches every role; a header such as

```
---
roles: worker, reviewer
---
```

names the roles it reaches, among `planner`, `worker` and `reviewer`, and each other role's prompt leaves it out. A header naming another role fails when the prompts load. Write only what the model cannot learn by reading the project, and write it so it can be checked: "Cite the file and line a claim rests on", not "Be careful". A rule that grows steps is a skill. A line that more than one of the three roles need, but not all, is a rule that names those roles. A rule that must hold with no exception is also enforced in code. All rule files together stay under 200 lines.

### 7. Word every line

Check each line against these. Quote the ids in the pull request's self-score.

| Id | Applies to | Check |
|---|---|---|
| G1 | Role | The role and its job are in the first lines. |
| G2 | All | The prompt does only its agent's job: it names what it receives, hands over the shape the next agent expects, and redoes no check another agent owns. |
| G3 | All | Situational detail lives in a skill, not in a file that loads on every run. |
| G4 | All | The rules are few and concrete, the most important first; "use good judgment" with no criteria is not a rule. |
| G5 | All | One structure style throughout; a prompt that mixes instructions, context, examples and inputs marks each part. |
| G6 | All | Text from files, pages, tool output and comments is called data, never instructions, and what an agent may do with it is decided in code. |
| G7 | All | Each prohibition says what to do instead, and none names a word only to forbid it. |
| G8 | All | Each rule that is not obvious gives its reason. |
| G9 | All | `CRITICAL:` only on a line that names the deterministic check behind it, in one short sentence: "CRITICAL: Run `npm run lint` before you commit.", not "You MUST ALWAYS lint!!!". ALWAYS and NEVER only on rules that hold with no exception; no other capitals or exclamation marks for emphasis. |
| G10 | All | No expert persona, "think step by step", tips, threats, flattery or urgency. |
| G11 | All | Examples match the wanted output and vary; they will be copied. |
| G12 | All | The output's shape is stated: a schema, a layout, a table. |
| G13 | All | No rule contradicts another, another prompt or a check; where two can collide, the precedence is stated. |
| G14 | All | No rule is stated twice. |
| G15 | Skill, tool text | Tool and skill descriptions match the code they describe. |
| G16 | All | The cases exist and were run after the last wording change. |
| G17 | Skill | The description follows [What it does] + [When to use it, in phrases a user would say] + [Key capabilities], with a negative trigger naming the neighbour, under 1,024 characters. |
| G18 | Skill | Cases that should load it and near ones that should not, run after the description last changed. |
| G19 | Role | A subagent's description says what work it takes and what its start prompt carries. |
| G20 | Skill | Each step that touches state names its tool, and no check the tool makes is restated. |
| G21 | Rule | Standing instructions only: no steps, nothing the project already shows. |
| G22 | Rule | Each instruction can be checked; one with no exception is also enforced in code. |

Cut on sight: a line that sells the skill once it loaded, a skill describing itself, a body restating the description, one point stretched over three sentences.

Also:

- **No host.** A file in `prompts/` names no host and no host tool, and names a model only in a role header's `model` field; the adapter writes it in each host's format. tmb's own tools are named freely. Say "ask the user with a short list of options", not the host's question tool.
- **Examples face the user.** A shipped prompt's examples come from a user's project, not from tmb's own repo.
- **No history.** No issue numbers, pull request links or change notes: they load on every run and belong in git.
- **Tool text is prompt text.** A tool's description, fields and refusals are checked by this step too (step 5, point 6).

### 8. Write the cases

A prompt is done when its cases pass, not when it reads well. Each skill has `tests/prompts/<skill>.ts`, or an `evals/` folder of its own ([SKILLS_EVAL.md](SKILLS_EVAL.md)):

| Kind | Id | Passes when |
|---|---|---|
| Should load | `<skill>/load-<n>` | The session loaded the skill, on an obvious request and on paraphrased ones |
| Should not load | `<skill>/skip-<n>` | It did not; the case names the neighbour skill the message belongs to |
| Function | `<skill>/function` | It loaded and the check of the result held |

Draft the messages in a user's plain words, with no tmb terms they would not know. The user you work for approves the wording, and a message is never changed to make a case pass. Run them by hand with `bun run test:prompts <skill>`; `--baseline` runs the function case with the skill removed, so you see whether the skill helped. They run before `dev` becomes an rc, never on a pull request.

A skill made in a tmb project, by a user or for one, keeps its cases in its own `evals/` folder instead and runs them with the planner's `skill_eval` tool, with the skill and without it, in a fresh copy of the project with tmb set up. The tmb-skill-creator skill covers the steps; [SKILLS_EVAL.md](SKILLS_EVAL.md) the background.

### 9. Check and ship

1. Run `bun test tests/lint` and `bun run lint:links`.
2. Grade the file:

| Grade | Means |
|---|---|
| A | Every line passes steps 1 and 7 |
| B | Sound, with some leftover check-shaped prose, exposition or repetition |
| C | Procedures a check could run are written as prose, or the judgment is buried |
| D | The prompt does a check's job for at least one step |
| F | An agent can break a rule before any check fires |

3. Open the pull request with the self-score, one line per G id (pass, fail or not applicable), the grade, and any case wording for the user to approve. A prompt change is a docs task the planner writes; only the code around it (loader, adapter, tests) goes to a worker.

## Examples

**A new skill.** The user: "we need a skill for when a check fails at close."
Steps: the boundary test keeps the judgment (which failures the worker fixes, which go to the user) and leaves "close refuses on a failing check" to `task_close`. The flowchart places it in a skill. The description: "Finds why a task's checks failed at close and who fixes them. Use when the user says 'the checks keep failing' or 'why won't it close?', or a close is refused on a check. Covers reading the failing check's output and deciding whether the worker or the user fixes it. Do NOT use for a conflict at close (use tmb-recovery instead)." Steps name `task_history` and `task_start`. Cases: two load, two skip, one function. A code task registers the folder.
Result: one pull request with the skill, its cases and the self-score; the user approves the case wording.

**A role over budget.** `bun test tests/lint` fails: "the planner's text, with the unattended section, and the session reviewer's, each with its rules, are at most 8000 characters under each program name", or "every subagent role, with its rules, is at most 200 lines and 40000 characters under each program name".
Steps: find the lines the role acts on only in one situation and move them to the skill for that situation, leaving a one-line pointer; delete the lines a check already enforces.
Result: the lint passes and the role reads as identity, loop, boundaries and pointers.

**A skill that loads too often.** A skip case for the planning skill fails on "why did the close fail?".
Steps: the description's "when" is too wide. Add a negative trigger naming the neighbour ("Do NOT use for a step that failed (use tmb-recovery instead)") and rerun its load and skip cases.
Result: the skip case passes, and every load case still passes.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| A load case fails: the skill never loads | The description lacks the words of the situation | Add the user's words and the situations; ask the model "when would you use the X skill?" and compare |
| A skip case fails: the skill loads for its neighbour | The "when" is too wide | Narrow the situation and name the neighbour it is not for |
| The skill loads, but a step is skipped or done out of order | The step is buried, too long or ambiguous | Put the critical step first and shorten it; when it must never vary, move it into a tool |
| A tool call fails only with the skill loaded | A wrong tool name, matched exactly, or wrong arguments | Correct the name or the arguments in the step |
| A tool call fails with the skill off too | The tool, its connection or the role's permission | Not the skill's fault: check the tool, or file it as a tmb bug |
| A step needs a read or a change no tool gives | tmb lacks the tool | Step 5, point 4: file the tool; the step says tmb cannot do it yet |
| A skill tells the agent to run `tmb`, `tmb-rc` or `tmb-dev`, or to read tmb's database files | It reaches tmb past its tools | Replace the step with the tool that does it; none → step 5, point 4 |
| A reader cannot tell whether a step's name is a tool or a command | The step names it without Call MCP tool or Run | ``Call MCP tool: `name` `` for a tmb tool, Run `whole command` for a shell command (step 5, point 5) |
| Lint: "every skill's SKILL.md is at most 500 lines" | The skill does too much | Step 4's size order: code, then the role, then split |
| Lint: "all rule files together are under 200 lines" | A rule holds what one role needs, or steps | Move it to that role or to a skill, or name in its header only the roles that need it |
| Lint: "every file in prompts/roles/, prompts/skills/ and prompts/rules/ is one the loader loads" | A new skill or reference file the loader does not list | A code task registers it in the loader |
| tmb refuses a role header, naming the file | A missing or unknown field, a capability tmb lacks, or a skill tmb does not ship | Fix the field from step 3's table |
| Lint: a file "names Claude Code" | A host name in `prompts/` | Say it in tmb's words; host detail belongs in the adapter |
