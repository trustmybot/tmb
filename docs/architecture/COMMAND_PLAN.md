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

- **Example 1.** `tmb doctor --help` lists the flags. `tmb doctor --fix --plan` also says what doctor found now, such as two old builds no session uses and a record that needs repair, each as a question.
- **Example 2.** `tmb doctor` alone asks nothing and has none. Onboarding has no command: its questions come from the planner's tools, `settings_questions` and `settings_answer` ([2_ONBOARD.md](../flows/2_ONBOARD.md#how-a-card-is-written)).
- **Example 3.** `tmb init`, `tmb remove`, `tmb update` and the waivers ask no questions, so they have no plan. A step only the Human may take among them stays on the terminal, where the Human types yes (section 7).
- **Edge case 1.** `--plan` on a command that has none is a usage mistake: tmb names the flag as unknown and exits with code 2, as for any flag a command does not take.
- **Edge case 2.** A command only a host or git calls, such as a hook, has no plan.
- **Edge case 3.** `--plan` with other flags plans that call: a flag that answers a question shows it as answered.

## 2. A plan runs nothing

**`--plan` reads the project and the record, and writes nothing: no file, no record, no network.**

- **Example 1.** `tmb doctor --fix --plan` lists the old builds it would delete, and deletes none of them.
- **Example 2.** Running `--plan` twice gives the same document, fingerprint included, while nothing changed in between.
- **Edge case.** A fact only running can show, such as whether the checks pass, is not in the plan. The plan says it was not checked.

## 3. Every question has a flag

**Each input in a plan maps to one flag of the command, so applying the answers is one plain command line that asks nothing.**

- **Example 1.** Each of doctor's fixes is a flag. Answered, the command runs without a prompt.
- **Example 2.** A question that takes several answers repeats its flag, once per answer.
- **Edge case 1.** A step only the Human may take still asks the Human to type yes on a terminal, with every flag given (section 7). That is the one prompt left.
- **Edge case 2.** Any other prompt with all flags given is a defect.

## 4. tmb suggests, the planner recommends

**The plan gives tmb's suggestion for each question, with its reason, and the options in tmb's fixed order. The planner chooses what to recommend and in what order to show it, and says why. tmb checks only that each answer is an allowed value.**

A suggestion is not a default. The default is the value a question takes when nobody answers it, with `--yes` or in an unattended run. A question only the Human may answer has no default; it has a suggestion unless it is a consent question.

- **Example 1.** tmb's suggestion for the worker's model is Opus at medium effort. The project is a small docs site, so the planner recommends a cheaper model first and tells the Human why.
- **Example 2.** tmb found three check commands. The planner shows the two that matter first and offers the third.
- **Edge case 1.** A consent question has no suggestion and no default, and the planner recommends nothing.
- **Edge case 2.** An unattended run has nobody to ask. Each question takes its default, and the planner names each value it applied in its answer ([ENGINE.md](ENGINE.md#unattended-mode)). A question with no default stays as it is.

## 5. A plan is a snapshot

**Each plan carries a fingerprint of the state it read. Applying with that fingerprint is refused when the state moved since, and the refusal carries the new plan.**

- **Example 1.** The planner shows doctor's fix cards. Meanwhile the Human runs `tmb doctor --fix` on a terminal and deletes an old build. The planner's apply is refused with the new plan, and the planner asks again only what is still open.
- **Example 2.** Nothing moved. The apply runs.
- **Edge case.** The Human types the command by hand with no fingerprint. It runs against the state as it is now, as any command does.

## 6. Answers come back together, applied all or none

**The answers to one plan go back in one apply. tmb checks every answer first and changes nothing when one is wrong. The record keeps who gave each answer.**

- **Example 1.** All answers are allowed values. tmb stores them and records that the Human gave them through the planner's cards.
- **Example 2.** One answer names a fix that is not in the plan. Nothing is stored, and the refusal names that answer and what is allowed.
- **Example 3.** On a second run, each question's stored value is its first option, so the same answers change nothing and record nothing.
- **Edge case.** In an unattended run the record says each value was a default, not the Human's answer.

## 7. Some answers are the Human's alone

**A question the planner may not answer by itself is marked so in the plan. The planner asks; it never picks.**

| Mark | What it means | How the answer comes back | Example |
|---|---|---|---|
| The Human must answer | The planner asks and never picks | The planner's card | Issue sync |
| A step only the Human may take | The Human decides it ([PERMISSIONS.md](PERMISSIONS.md)) | The planner names the terminal command and never takes the step; the Human types yes on a terminal. Only the branching strategy goes through the planner's tools on the Human's ask ([PERMISSIONS.md](PERMISSIONS.md#3-the-planner-takes-the-humans-steps-only-when-asked)) | A role's actions, in a plan of `tmb role grant` |

- **Example 1.** Onboarding's issue sync card is the Human's: the planner shows it, the Human picks, and the planner stores the answer. It comes from `settings_questions`, not from a plan.
- **Example 2.** The Human asks to remove tmb. `tmb remove` asks no questions and has no plan. The planner gives the Human the command to type on a terminal.
- **Edge case.** An unattended run. A step only the Human may take is not applied, as [the reference](../reference/README.md#steps-only-you-may-take) says.

## 8. A session reads the same plan through tools

**In a session the planner gets the plan and applies the answers through two of tmb's tools, a plan tool and an apply tool, which serve the same document as `--plan`.** A session never parses command output. Onboarding keeps its own tools, since it has no command.

- **Example 1.** The Human asks the planner to fix what `tmb doctor` found. The planner calls the plan tool for `doctor --fix`, shows each fix as a choice on one card, then calls the apply tool with the ones the Human picks and the fingerprint.
- **Edge case.** A tool exists for the step already, such as the settings tools or the feedback draft, which the Human approves as a whole. The planner uses it; the plan is for a command's questions, not a second way to every action.

How the adapter lays a plan's questions out as the host's cards is in [ADAPTERS.md](ADAPTERS.md#questions-reach-the-human-the-hosts-way). Shaping a command's output after it runs, such as logs, is a separate design and not this page.

## The plan document

`--plan` prints one JSON object to stdout and exits 0. The field names are what an agent reads, so they stay stable.

| Field | Holds |
|---|---|
| `format` | The document's format number, `1` |
| `command` | The command as typed, such as `"doctor --fix"` or `"role grant"` |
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
  "command": "doctor --fix",
  "purpose": "Checks this machine and project, and fixes what you say yes to.",
  "effects": [
    { "change": "Delete old builds no running session uses", "where": "tmb's state folder", "undo": null }
  ],
  "found": [
    { "label": "Old builds", "value": "3, 299 MB, no running session uses them" }
  ],
  "inputs": [
    {
      "id": "old_builds",
      "flag": "--remove-old-builds",
      "topic": "Old builds",
      "lead_in": "tmb keeps each build a session ran on, so a running session is never cut off.",
      "question": "Delete the 3 old builds no running session uses?",
      "kind": "consent",
      "options": [],
      "other": null,
      "current": null,
      "suggestion": null,
      "default": null,
      "required": false,
      "ask_human": true,
      "human_step": false
    }
  ],
  "apply": { "cli": "tmb doctor --fix", "tool": "the apply tool's name" },
  "fingerprint": "sha256:9f2c…",
  "notes": []
}
```
