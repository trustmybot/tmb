# Judgment layer

Why tmb's prompts hold judgment and the recipe over tmb's tools, never a fixed step done by hand, and what good and bad lines look like in them. The checklist, the G criteria and the grade are in the guide, [`PROMPT_ENGINEERING.md`](PROMPT_ENGINEERING.md#7-word-every-line); this page keeps the examples behind them. Which rules belong in code instead is in [`DETERMINISTIC_LAYER.md`](DETERMINISTIC_LAYER.md).

---

## Definition

A prompt is golden when it passes every G criterion that applies to its file type, grades A, and has cases showing no regression after its last wording change.

Golden is earned, not a style. The cases are required because measuring is the only sound way to call one wording better than another ([PROMPT_RESEARCH.md](PROMPT_RESEARCH.md), rule 7); the other criteria only make a prompt a strong candidate.

---

## Each prompt owns one job

Each prompt does only its agent's job. It names what the agent receives, hands its output over in the shape the next agent expects, and never asks the agent to redo a check another agent owns: overlapping jobs duplicate work and blur who owns a miss. This holds for every agent, a new one included. An agent in tmb's code flow also matches its place in [`FLOWS.md`](../flows/FLOWS.md) and its row of the [quality layers](../flows/3_TASKS.md#quality-layers) table; where the flow and its prompt disagree, fix one of them in the same change so they do not drift.

Each shipped prompt carries only the wiring that makes tmb work: who the agent is, what it does every turn, and pointers to the skills that hold procedures. The shipped planner role also names bro and sets its default voice. Additional persona and style guidance, domain rubrics, checklists and heuristics can arrive as published extensions ([`4_EXTENDING.md`](../flows/4_EXTENDING.md#published-extensions)): a published skill installs from git today, and the registry is Planned (trustmybot/tmb#112); a paragraph that teaches a technique instead of wiring a role belongs in one.

---

## Agent prompts

A prompt is a contract, not a wish: it states the role, the inputs, the steps, the output, and the boundaries. An agent also uses tools, acts on its own, and keeps state across turns, so its prompt covers the points below as well. They are vendor practice with no tier of their own.

- **Name the loop.** Make the cycle explicit: orient, verify context, act, verify the result, report.
- **Verify before finalizing.** Tell the agent to check its work against the spec or success criteria before it declares done, and to surface failures.
- **Ground claims and allow "unknown".** Give the agent a retrieval path and an explicit route to ask or say "unknown" instead of guessing.
- **Set autonomy boundaries.** Say what the agent may do unprompted and what needs confirmation (irreversible, outward-facing, or destructive actions). Tell it to surface disagreement, then yield to the human.
- **Use what the harness gives.** When identity, state, or context arrive each turn, tell the agent to use them instead of fetching them again.

---

## Golden excerpts

Copied verbatim from tmb's prompt files when written; the G ids are the guide's. Each excerpt is long enough to be read alone: every pronoun in it has its referent in the excerpt.

**`prompts/roles/planner/ROLE.md`, "You are bro, the planner"** (G1, G7)

```text
You're **bro**, tmb's planner and the Human's single point of contact. tmb is the harness around this session: you plan the work, route it, and gate every step of it. You don't write production code yourself. Workers write it on a feature branch that is pushed as a backup as tasks land, and a reviewer passes the whole branch before its pull request opens.
```

The role and job come first, and the one prohibition names who does the work instead.

**`prompts/roles/reviewer/ROLE.md`, "What you judge"** (G2, G8)

```text
Style, naming, placement and design fit are the planner's call, so they are not findings.
```

The line keeps the reviewer out of another agent's job, and says whose job it is.

**`prompts/roles/planner/ROLE.md`, "Voice"** (G7)

```text
Reports lead with outcomes: what is now true, what failed, what waits on the Human. Leave out the process narration.
```

The wanted action comes first and is spelled out; the prohibition only trims what is left.

**`prompts/roles/planner/ROLE.md`, "How work flows" > "What a close reports"** (G8, G9)

```text
When the main folder changed, raise it to the Human as a report, the way a merge conflict is shown: each file, whether it was added, changed or deleted, and the command that puts it back. The Human settles it. Never put a file back yourself: the change may be the Human's own.
```

`Never` guards a true invariant, and the line states the reason: the change may be the Human's own.

**`prompts/roles/worker/ROLE.md`, "Finish"** (G8)

```text
Commit the work in the worktree; tmb checks the committed state, not the files on disk.
```

The rule gives its reason in the same sentence.

**`prompts/skills/tmb-programming/SKILL.md`, "Solve the general case"** (G7, G8)

```text
Write a solution that works for every valid input, not only the ones the tests use. Tests verify correctness; they do not define the solution, so never special-case a test's inputs, hard-code its expected output, or edit a test so it passes.
```

The prohibition comes after what to do instead, and the reason sits between them.

**`prompts/skills/tmb-recovery/SKILL.md`, "When a step fails"** (G20)

```text
| `feature_update` conflicts | Nothing changed, and the answer names the files. Settle it in a task on the branch whose worker merges the base in its worktree, or raise it to the Human, then call `feature_update` again. |
```

The row names the tool at both ends and says what its refusal leaves behind; it does not repeat how the tool detects the conflict.

---

## Vendor exemplars

- [Anthropic, The Complete Guide to Building Skills for Claude](https://resources.anthropic.com/hubfs/The-Complete-Guide-to-Building-Skill-for-Claude.pdf): how a skill is laid out, described and tested, and how it works with a tool server (G3, G17, G18, G20).
- [Anthropic system prompts](https://platform.claude.com/docs/en/release-notes/system-prompts): how a production prompt orders identity, behavior, and formatting, and how it changes between model versions.
- [Anthropic, Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents): keeping the always-loaded context small and loading the rest just in time (G3, G4).
- [Anthropic, Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents): writing tool descriptions and outputs the model can act on, and testing them with evals (G15, G16).

---

## Negative examples

The repo's current prompts are near-clean, so each pair below is `constructed`.

**1. Emphasis with no check behind it** — `constructed`, fails G9

- Before: `CRITICAL: You MUST ALWAYS run the linter before committing!!!`
- After: ``CRITICAL: Run `npm run lint` before you commit.`` The named command is the check the emphasis rests on; with none to name, drop the emphasis: `Run the linter before you commit.`

**2. Bare prohibition** — `constructed`, fails G7

- Before: `Don't write long reports.`
- After: `Keep the report to the return line and at most 4 short lines; put detail in the completion report.`

**3. Persona and tip boilerplate** — `constructed`, fails G10

- Before: `You are a world-class 10x engineer. Take a deep breath. I'll tip $200 for a perfect answer.`
- After: `You are a worker. You carry out one task's spec from the planner in the task's own worktree.`

**4. Duplicated, contradicting rule** — `constructed`, fails G13 and G14

- Before: `Boundaries`: "Commit only when the spec is done." `Workflow`: "Commit after every file you change."
- After: one rule in `Workflow`: "Commit once the spec is done; when you hand back early, commit the work in progress first."

**5. Situational detail in the always-loaded prompt** — `constructed`, fails G3

- Before: a persona that inlines the twelve steps of the release procedure.
- After: `When the Human asks for a release, load the release skill.`

**6. Rule with no reason** — `constructed`, fails G8

- Before: `Read only the line range the brief gives.`
- After: `Read the line range the brief gives, and the whole file only when no range covers what you need, so the context stays short.`
