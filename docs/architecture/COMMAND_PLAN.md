# The command plan

A tmb command that asks the user questions can say what it would do and what it needs, before it runs. `tmb <command> --plan` runs nothing and prints that plan as one JSON document, so the planner can explain it, recommend answers and ask the Human with the host's own question UI. Planned (trustmybot/tmb#594).

```mermaid
flowchart LR
    H["Human: 'set up tmb'"] --> P1["Planner asks for the plan"]
    P1 --> E1["Engine: the plan, run nothing"]
    E1 --> P2["Planner recommends and orders the answers"]
    P2 --> C["Host's cards"]
    C --> H2["Human chooses"]
    H2 --> P3["Planner applies the answers"]
    P3 --> E2["Engine checks, runs, records who answered"]
```

Without the plan, an agent can only run a command and explain its output afterwards. With it, the agent knows the command's purpose, effects and questions before anything happens.

## 1. Only a command that asks has a plan

**`--plan` is for a command that asks the user questions. A command that asks nothing is static: its `--help` says what it does, and it takes no `--plan`.** Such a command declares its purpose, its effects and its questions once, in the engine. `--help` shows the fixed part to a person; `--plan` adds what is true now, as data for an agent.

| | `tmb <command> --help` | `tmb <command> --plan` |
|---|---|---|
| For | A person on a terminal | An agent, or a script |
| Holds | Purpose, flags, examples | Purpose, effects, what tmb found, the questions with their options, the stored values, tmb's suggestions and defaults, how to apply, a fingerprint |
| Changes with the project | No | Yes |
| Form | Text | JSON |

- **Example 1.** `tmb onboard --help` lists the flags. `tmb onboard --plan` also says the base branch it found is `dev`, the checks it found, and that no review mode is set.
- **Example 2.** `tmb doctor --fix` asks about each fix, so it has a plan. `tmb doctor` alone asks nothing and has none.
- **Example 3.** `tmb init`, `tmb remove`, `tmb update` and the waivers ask no questions, so they have no plan. A step only the Human may take among them stays on the terminal, where the Human types yes (section 7).
- **Edge case 1.** `--plan` on a command that has none is a usage mistake: tmb names the flag as unknown and exits with code 2, as for any flag a command does not take.
- **Edge case 2.** A command only a host or git calls, such as a hook, has no plan.
- **Edge case 3.** `--plan` with other flags plans that call: `tmb onboard --review-mode agile --plan` shows the review mode as answered.

## 2. A plan runs nothing

**`--plan` reads the project and the record, and writes nothing: no file, no record, no network.**

- **Example 1.** `tmb onboard --plan` detects the checks from the project's files and lists them, and stores none of them.
- **Example 2.** Running `--plan` twice gives the same document, fingerprint included, while nothing changed in between.
- **Edge case.** A fact only running can show, such as whether the checks pass, is not in the plan. The plan says it was not checked.

## 3. Every question has a flag

**Each input in a plan maps to one flag of the command, so applying the answers is one plain command line that asks nothing.**

- **Example 1.** Onboard's base branch question is `--base`. Answered, the command runs without a prompt.
- **Example 2.** A question that takes several answers repeats its flag: `--check "bun test" --check "bun run lint"`.
- **Edge case 1.** A step only the Human may take, such as `--review-mode`, still asks the Human to type yes on a terminal, with every flag given (section 7). That is the one prompt left.
- **Edge case 2.** Any other prompt with all flags given is a defect.

## 4. tmb suggests, the planner recommends

**The plan gives tmb's suggestion for each question, with its reason, and the options in tmb's fixed order. The planner chooses what to recommend and in what order to show it, and says why. tmb checks only that each answer is an allowed value.**

A suggestion is not a default. The default is the value a question takes when nobody answers it, with `--yes` or in an unattended run. A question only the Human may answer has a suggestion and no default.

- **Example 1.** tmb's suggestion for the worker's model is Opus at medium effort. The project is a small docs site, so the planner recommends a cheaper model first and tells the Human why.
- **Example 2.** tmb found three check commands. The planner shows the two that matter first and offers the third.
- **Example 3.** tmb suggests agile for the review mode. The planner shows agile first with tmb's reason, and the Human picks.
- **Edge case 1.** A consent question has no suggestion and no default, and the planner recommends nothing.
- **Edge case 2.** An unattended run has nobody to ask. Each question takes its default, and the planner names each value it applied in its answer ([ENGINE.md](ENGINE.md#unattended-mode)). A question with no default, such as the review mode, stays as it is.

## 5. A plan is a snapshot

**Each plan carries a fingerprint of the state it read. Applying with that fingerprint is refused when the state moved since, and the refusal carries the new plan.**

- **Example 1.** The planner shows the onboard cards. Meanwhile the Human runs `tmb onboard` on a terminal and sets the base branch. The planner's apply is refused with the new plan, and the planner asks again only what is still open.
- **Example 2.** Nothing moved. The apply runs.
- **Edge case.** The Human types the command by hand with no fingerprint. It runs against the state as it is now, as any command does.

## 6. Answers come back together, applied all or none

**The answers to one plan go back in one apply. tmb checks every answer first and changes nothing when one is wrong. The record keeps who gave each answer.**

- **Example 1.** All answers are allowed values. tmb stores them and records that the Human gave them through the planner's cards.
- **Example 2.** One answer names a branch that does not exist. Nothing is stored, and the refusal names that answer and what is allowed.
- **Example 3.** On a second run, each question's stored value is its first option, so the same answers change nothing and record nothing.
- **Edge case.** In an unattended run the record says each value was a default, not the Human's answer.

## 7. Some answers are the Human's alone

**A question the planner may not answer by itself is marked so in the plan. The planner asks; it never picks.**

| Mark | What it means | How the answer comes back | Example |
|---|---|---|---|
| The Human must answer | The planner asks and never picks | The planner's card | Issue sync |
| A step only the Human may take | The Human decides it ([PERMISSIONS.md](PERMISSIONS.md)) | The planner's card, taken through the planner's tools only on the Human's ask, in the Human's words. On a terminal, the Human types yes | The review mode in onboard's plan |

- **Example 1.** The planner plans onboard. The review mode is marked as the Human's step. The planner shows its card, the Human picks agile, and the planner stores it with the Human's words, as PERMISSIONS.md allows.
- **Example 2.** The Human asks to remove tmb. `tmb remove` asks no questions and has no plan. The planner gives the Human the command to type on a terminal.
- **Edge case.** An unattended run. A step only the Human may take is not applied, except the review mode where none is set yet, as [the reference](../reference/README.md#steps-only-you-may-take) says.

## 8. A session reads the same plan through tools

**In a session the planner gets the plan and applies the answers through two of tmb's tools, a plan tool and an apply tool, which serve the same document as `--plan`.** A session never parses command output. They replace onboard's own question tools.

- **Example 1.** The planner calls the plan tool for `onboard`, shows the cards, then calls the apply tool with the answers and the fingerprint.
- **Example 2.** The Human asks the planner to fix what `tmb doctor` found. The planner plans `tmb doctor --fix`, shows each fix as a choice on one card, and applies the ones the Human picks.
- **Edge case.** A tool exists for the step already, such as the settings tools or the feedback draft, which the Human approves as a whole. The planner uses it; the plan is for a command's questions, not a second way to every action.

How the adapter lays a plan's questions out as the host's cards is in [ADAPTERS.md](ADAPTERS.md#questions-reach-the-human-the-hosts-way). Shaping a command's output after it runs, such as logs, is a separate design and not this page.

## The plan document

`--plan` prints one JSON object to stdout and exits 0. The field names are what an agent reads, so they stay stable.

| Field | Holds |
|---|---|
| `format` | The document's format number, `1` |
| `command` | The command as typed, such as `"onboard"` or `"task waive"` |
| `purpose` | What the command is for, in one or two plain sentences |
| `effects` | What running it would change, each `{ "change", "where", "undo" }`. `undo` is the command that reverses it, or `null`. Empty when it only reads |
| `found` | What tmb read that the questions are about, each `{ "label", "value" }` |
| `inputs` | The questions, in tmb's order |
| `apply` | `{ "cli", "tool" }`: the command line to run with the answers' flags added, and the name of the tool that applies them in a session |
| `fingerprint` | A hash of the state the plan read |
| `notes` | Anything the Human should hear before choosing, such as a file init would overwrite |

Each input:

| Field | Holds |
|---|---|
| `id` | The answer's key |
| `flag` | The flag that carries the answer |
| `topic` | A short label, a few words |
| `lead_in` | What tmb does here, one or two sentences |
| `question` | One decision, in plain English |
| `kind` | `pick_one`, `pick_several`, `consent` or `text` |
| `options` | For the pick kinds: each `{ "value", "label", "detail" }`, where `detail` gives the benefit and the cost in one line |
| `other` | What a typed answer outside the options means, or `null` when none is allowed |
| `current` | The value stored now, or `null` |
| `suggestion` | tmb's suggestion `{ "value", "reason" }`, or `null`. Always `null` for consent |
| `default` | The value taken when nobody answers, with `--yes` or in an unattended run, or `null`. Always `null` for a question only the Human may answer |
| `required` | `true` when the command cannot run without it |
| `ask_human` | `true` when the planner must ask the Human and never pick |
| `human_step` | `true` when the answer is a step only the Human may take |

The answers are one object, keyed by input `id`: a string, or a list of strings for `pick_several`. The apply answers with one of:

| `state` | Holds |
|---|---|
| `applied` | `changed`: what changed, in the plan's `effects` terms |
| `refused` | `reason`: the answer at fault and what is allowed |
| `stale` | `plan`: the new plan, to ask again from |

An example, cut to one input:

```json
{
  "format": 1,
  "command": "onboard",
  "purpose": "Sets how tmb works in this project: the base branch, the checks and the review mode.",
  "effects": [
    { "change": "Store the review mode", "where": "tmb's config file", "undo": "tmb onboard --review-mode <mode>" }
  ],
  "found": [
    { "label": "Base branch", "value": "dev" },
    { "label": "Checks", "value": "bun test, bun run lint" }
  ],
  "inputs": [
    {
      "id": "review_mode",
      "flag": "--review-mode",
      "topic": "Review mode",
      "lead_in": "tmb reviews work before it reaches your base branch. The mode sets how often, and so how many tokens it costs.",
      "question": "How should tmb review the work?",
      "kind": "pick_one",
      "options": [
        { "value": "agile", "label": "Agile", "detail": "One review per feature branch. Fewer tokens; a fail can cover several tasks." },
        { "value": "truest", "label": "Truest", "detail": "One review and pull request per task. Most tokens; each change judged alone." }
      ],
      "other": null,
      "current": null,
      "suggestion": { "value": "agile", "reason": "Most projects merge a feature at a time." },
      "default": null,
      "required": true,
      "ask_human": true,
      "human_step": true
    }
  ],
  "apply": { "cli": "tmb onboard", "tool": "the apply tool's name" },
  "fingerprint": "sha256:9f2c…",
  "notes": []
}
```
