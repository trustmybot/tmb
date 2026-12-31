---
name: tmb-prompt-engineering
description: Writes and reviews TMB's shipped roles, rules, skills, tool descriptions and evaluation fixtures. Covers where an instruction belongs, what TMB validates and how to check prompt behavior.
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
| Judgment, or an order of tool calls, needed in one situation | A skill that names the tools it uses (step 5) |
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

**Portable format.** The [Agent Skills specification](https://agentskills.io/specification) defines `SKILL.md`: YAML frontmatter and a Markdown body. The required name is the folder name, 1–64 lowercase ASCII letters, digits or single hyphens, with no leading or trailing hyphen. The required description is 1–1,024 characters and explains what the skill does and when it applies. Optional fields are `license`, `compatibility` (1–500 characters), `metadata` (string keys and values) and experimental `allowed-tools` (a space-separated string).

**TMB constraints.** Keep the main file at or below 500 lines. The repository checker validates YAML and field types, checks explicitly marked `Call MCP tool:` names and local file links, and applies the TMB frontmatter restriction on angle brackets. Its character-based token estimate is a warning. Shipped prompts use host-neutral instructions. For skills under this repository’s `prompts/skills/`, the checker also runs the built-in loader and requires its header values to match the YAML values. Use unquoted single-line values and indented plain-string metadata entries there. Portable project drafts can use YAML quoting and literal multiline descriptions. Register a new skill or reference in `src/engine/team/prompt-files.ts`. A role preloads a skill by naming it in the role header's `skills`. Project skill installation and evaluation have their own product checks. See the [authoring checks](../../prompts/skills/tmb-skill-creator/references/checklist.md#authoring-checks).

**Writing advice.** Use language users recognize in the description. Add a distinction from a neighboring skill when the situations actually overlap. Start the body with the shortest reliable path. Link details from the point where they apply. Examples, output templates, ordered steps and troubleshooting help where they resolve a specific ambiguity. See [Agent Skills best practices](https://agentskills.io/skill-creation/best-practices) and the [Claude authoring guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices).

### 5. Pair the skill with TMB's tools

Check the real tool names and parameters in the tool server's definitions and the role's access in the [permission table](../architecture/PERMISSIONS.md). State the inputs the agent needs to find, the order when it matters, and the useful response to a refusal. A short sentence can explain a straightforward call. Explicit call labels let the repository checker validate those names.

Use MCP for TMB workflow actions. Project commands such as tests can run through the shell. Project skill vetting, drafting and restoring use the supported skill CLI route, and installing requires the user's terminal approval. Do not access the TMB database directly or bypass a tool or CLI gate.

Use project evidence and prior decisions before asking the user. Ask when an unanswered choice materially changes the work, or when permission is required. Leave fixed checks to the tools that enforce them. When an invariant lacks enforcement, report the gap and its impact. A vague tool refusal can be fixed in the tool so every caller benefits.

### 6. Write a rule

A rule is one short standing instruction more than one role needs on every run, with no steps. With no header it reaches every role; a header such as

```
---
roles: worker, reviewer
---
```

names the roles it reaches, among `planner`, `worker` and `reviewer`, and each other role's prompt leaves it out. A header naming another role fails when the prompts load. Write only what the model cannot learn by reading the project, and write it so it can be checked: "Cite the file and line a claim rests on", not "Be careful". A rule that grows steps is a skill. A line that more than one of the three roles need, but not all, is a rule that names those roles. A rule that must hold with no exception is also enforced in code. All rule files together stay under 200 lines.

### 7. Word every line

Use the relevant checks for the change. For an audit, record findings and evidence with the [prompt audit procedure](../../prompts/skills/tmb-skill-creator/references/checklist.md#prompt-audit).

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
| G16 | All | Checks cover the behavior in question. Evidence identifies which cases ran and what remains unverified. |
| G17 | Skill | The description says what the skill does and when it applies, within 1,024 characters. |
| G18 | Skill | Trigger changes consider representative requests and nearby cases where the skill would be a poor fit. |
| G19 | Role | A subagent's description says what work it takes and what its start prompt carries. |
| G20 | Skill | Each step that touches state names its tool, and no check the tool makes is restated. |
| G21 | Rule | Standing instructions only: no steps, nothing the project already shows. |
| G22 | Rule | Each instruction can be checked; one with no exception is also enforced in code. |

Cut on sight: a line that sells the skill once it loaded, a skill describing itself, a body restating the description, one point stretched over three sentences.

Also:

- **No host.** A file in `prompts/` names no host and no host tool, and names a model only in a role header's `model` field; the adapter writes it in each host's format. tmb's own tools are named freely. Say "ask the user with a short list of options", not the host's question tool.
- **Examples face the user.** A shipped prompt's examples come from a user's project, not from tmb's own repo.
- **No history.** No issue numbers, pull request links or change notes: they load on every run and belong in git.
- **Tool text is prompt text.** A tool's description, fields and refusals are checked by this step too.

### 8. Write the cases

Shipped skill tests live under `evals/`, outside the shipped prompt. Some skills also have a `tests/prompts/<skill>.ts` file for the [standalone runner](../../tests/prompts/README.md). The table below describes those standalone cases.

| Kind | Id | Passes when |
|---|---|---|
| Should load | `<skill>/load-<n>` | The session loaded the skill, on an obvious request and on paraphrased ones |
| Should not load | `<skill>/skip-<n>` | It did not; the case names the neighbour skill the message belongs to |
| Function | `<skill>/function` | It loaded and the check of the result held |

Use realistic requests and observable outcomes. Retain agreed wording. Change fixtures when the scenario or expected behavior changes and record the reason. When a run is authorized and useful, `bun run test:prompts <skill>` runs the standalone cases. Its `--baseline` option can run the function case with the skill removed. These cases run before `dev` becomes an rc.

Run skill-local cases with the planner's `skill_eval` tool. It compares runs with and without the skill in fresh copies of the project. See [skill evaluation](SKILLS_EVAL.md) for the supported hosts and what the scores mean.

### 9. Check and ship

Run `bun test tests/lint` and `bun run lint:links` for shipped prompt changes. Follow the project's scope and PR workflow. Summarize behavior changes, evidence from checks and evaluation runs, and any relevant limits. Report scores only from actual runs.

## Examples

**A new skill.** For “the check failed at close,” write how to use the failing output to decide who owns the fix. The close tool already blocks a failed check. If the new skill ships with TMB, register it in the loader and choose evaluation cases that cover its main workflow and its trigger boundary.

**A role over budget.** `bun test tests/lint` fails: "the planner's text, with the unattended section, and the session reviewer's, each with its rules, are at most 8000 characters under each program name", or "every subagent role, with its rules, is at most 200 lines and 40000 characters under each program name".
Steps: find the lines the role acts on only in one situation and move them to the skill for that situation, leaving a one-line pointer; delete the lines a check already enforces.
Result: the lint passes and the role reads as identity, loop, boundaries and pointers.

**A skill that loads too often.** A skip case for the planning skill fails on "why did the close fail?".
Narrow the description to planning new work. If testing is authorized, use both load and skip cases to verify the boundary.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| A load case fails: the skill never loads | The description lacks the words of the situation | Describe the request and the situation more directly |
| A skip case fails: the skill loads for its neighbour | The "when" is too wide | Narrow the situation and explain any distinction that still needs clarification |
| The skill loads, but a step is skipped or done out of order | The step is buried, too long or ambiguous | Put the critical step first and shorten it; when it must never vary, move it into a tool |
| A tool call fails only with the skill loaded | A wrong tool name, matched exactly, or wrong arguments | Correct the name or the arguments in the step |
| A tool call fails with the skill off too | The tool, its connection or the role's permission | Not the skill's fault: check the tool, or file it as a tmb bug |
| A step needs a read or a change no tool gives | tmb lacks the tool | Report the missing operation and describe the supported route when one exists |
| A skill bypasses a tool or directly accesses TMB's database | It bypasses the workflow | Use the supported tool and report any missing operation |
| Lint: "every skill's SKILL.md is at most 500 lines" | The skill does too much | Move checks into code and details into linked references |
| Lint: "all rule files together are under 200 lines" | A rule holds what one role needs, or steps | Move it to that role or to a skill, or name in its header only the roles that need it |
| Lint: "every file in prompts/roles/, prompts/skills/ and prompts/rules/ is one the loader loads" | A new skill or reference file the loader does not list | A code task registers it in the loader |
| tmb refuses a role header, naming the file | A missing or unknown field, a capability tmb lacks, or a skill tmb does not ship | Fix the field from step 3's table |
| Lint: a file "names Claude Code" | A host name in `prompts/` | Say it in tmb's words; host detail belongs in the adapter |
