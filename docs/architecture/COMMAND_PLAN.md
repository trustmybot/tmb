# The command plan

A tmb command that asks the user questions can say what it would do and what it needs, before it runs. `tmb <command> --plan` runs nothing and prints that plan as one JSON document, so the planner can explain it, recommend answers and ask the user with the host's own question UI, or as numbered text where the host has none. `tmb doctor --fix` is the first command with a plan.

```mermaid
flowchart LR
    H["User: 'set up tmb'"] --> P1["Planner asks for the plan"]
    P1 --> E1["Engine: the plan, run nothing"]
    E1 --> P2["Planner recommends and orders the answers"]
    P2 --> C["Host's cards"]
    C --> H2["User chooses"]
    H2 --> P3["Planner applies the answers"]
    P3 --> E2["Engine checks, runs, records who answered"]
```

Without the plan, an agent can only run a command and explain its output afterwards. With it, the agent knows the command's purpose, effects and questions before anything happens.

## 1. Only a command that asks has a plan

**`--plan` is for a command that asks the user questions. A command that asks nothing is static: its `--help` says what it does, and it takes no `--plan`.** A command that asks declares its purpose, its effects and its questions once, in the engine. `--help` shows the fixed part to a person; `--plan` adds what is true now, as data for an agent.

| | `tmb <command> --help` | `tmb <command> --plan` |
|---|---|---|
| For | A person on a terminal | An agent, or a script |
| Holds | Purpose, flags, examples | Purpose, effects, what tmb found, the questions with their options, the stored values, tmb's suggestions and defaults, how to apply, a fingerprint |
| Changes with the project | No | Yes |
| Form | Text | JSON |

- **Example 1.** `tmb doctor --help` lists the flags. `tmb doctor --fix --plan` also says what doctor found now, such as two old builds no session uses and a record that needs repair, as the options of one question.
- **Example 2.** `tmb doctor` alone asks nothing and has none. Onboarding has no command: its questions come from the planner's tools, `settings_questions` and `settings_answer` ([2_ONBOARD.md](../flows/2_ONBOARD.md#how-a-card-is-written)).
- **Example 3.** `tmb init`, `tmb remove`, `tmb update` and the waivers ask no questions, so they have no plan. A step only the user may take among them stays on the terminal, where the user types yes (section 7).
- **Example 4.** `tmb feedback` asks what to do with a report and still has no plan. Its question is about a draft that must be written first, and a plan writes nothing (section 2). In a session the question comes with the draft, from `feedback_draft`.
- **Edge case 1.** `--plan` on a command that has none is a usage mistake: tmb names the flag as unknown and exits with code 2, as for any flag a command does not take.
- **Edge case 2.** A command only a host or git calls, such as a hook, has no plan.
- **Edge case 3.** `--plan` applies nothing, so with a flag that carries an answer it is a usage mistake, as are `--plan` without `--fix` and `--plan` with `--json`.

## 2. A plan runs nothing

**`--plan` reads the project and the record, and writes nothing: no file, no record, no network.** Doctor's plan leaves out the checks' questions to GitHub, as no fix doctor can do rests on one.

- **Example 1.** `tmb doctor --fix --plan` lists the old builds it would delete, and deletes none of them.
- **Example 2.** Running `--plan` twice gives the same document, fingerprint included, while nothing changed in between.
- **Edge case.** A fact only running can show, such as whether the checks pass, is not in the plan. The plan says it was not checked.

## 3. Every question has a flag

**Each input in a plan maps to one flag of the command, so applying the answers is one plain command line that asks nothing.**

- **Example 1.** Doctor asks one question, which fixes to apply, and its flag is `--apply <fix>`. Answered, the command runs without a prompt. `--apply none` runs only the fixes that need no yes, those in `effects`.
- **Example 2.** A question that takes several answers repeats its flag, once per answer: `tmb doctor --fix --apply old-builds:1.1.0 --apply session-entries:ended`.
- **Edge case 1.** A step only the user may take still asks the user to type yes on a terminal, with every flag given (section 7). That is the one prompt left.
- **Edge case 2.** Any other prompt with all flags given is a defect.

## 4. tmb suggests, the planner recommends

**The plan gives tmb's suggestion for each question, with its reason, and the options in tmb's fixed order. The planner chooses what to recommend and in what order to show it, and says why. tmb checks only that each answer is an allowed value.**

A suggestion is not a default. The default is the value a question takes when nobody answers it, with `--yes` or in an unattended run. A question only the user may answer has no default; it has a suggestion unless it is a consent question.

- **Example 1.** tmb's suggestion for the worker's model is Opus at medium effort. The project is a small docs site, so the planner recommends a cheaper model first and tells the user why.
- **Example 2.** tmb found three check commands. The planner shows the two that matter first and offers the third.
- **Edge case 1.** A consent question has no suggestion and no default, and the planner recommends nothing.
- **Edge case 2.** An unattended run has nobody to ask. Each question takes its default, and the planner names each value it applied in its answer ([ENGINE.md](ENGINE.md#unattended-mode)). A question with no default stays as it is.

## 5. A plan is a snapshot

**Each plan carries a fingerprint of the state it read. Applying with that fingerprint is refused when the state moved since, and the refusal carries the new plan.** The fingerprint covers what the questions and the effects are about, such as each file a fix deletes, and no time and no order.

- **Example 1.** The planner shows doctor's fix cards. Meanwhile the user runs `tmb doctor --fix` on a terminal and deletes an old build. The planner's apply is answered `stale` with the new plan, laid out in the form the session last showed, and the planner asks again only what is still open.
- **Example 2.** Nothing moved. The apply runs.
- **Edge case.** The user types the command by hand with no fingerprint. It runs against the state as it is now, as any command does.

## 6. Answers come back together, applied all or none

**The answers to one plan go back in one apply. tmb checks every answer first and changes nothing when one is wrong.**

- **Example 1.** All answers are allowed values. tmb applies them, and the record holds what each step records when it runs any other way.
- **Example 2.** One answer names a fix that is not in the plan. Nothing is changed, and the refusal says which of the answers is at fault, by its place, and what is allowed. It repeats no answer, as a key can be pasted into one.
- **Example 3.** On a second run, each question marks its stored option, so the same answers change nothing and record nothing. The stored option comes first.
- **Example 4.** The question was last shown as numbered text, and the user answers "1, 3". Each number is the option that text numbers so. The same holds for a number beside labels, as in "1, Old build 1.1.0".
- **Edge case 1.** The question was last shown as cards, or tmb does not know how, as after a restart. A card numbers nothing, so a number that is no option's value or label is refused, under a card's text or the question's id, and nothing changes. The refusal says to answer with an option's label or to ask again with `as_text`. An answer of numbers alone that names no option is refused too, also where the question takes typed text and has no option of that number, and so is one that starts as an option's number: [ADAPTERS.md](ADAPTERS.md#questions-reach-the-user-the-hosts-way) has the rule, and says which numbers are part of a typed text. `settings_answer` and `feedback_send` read a number by the same rule, and for a report only its own draft's question counts. `settings_answer` refuses that one answer and [stores the good ones](../flows/2_ONBOARD.md#answers-are-stored-one-by-one).
- **Edge case 2.** A fix that fails, or that keeps what it is about because its state moved while it ran, stops none of the others. The apply names it under `not_done`, with why.
- **Edge case 3.** In an unattended run the plan can be read, and an apply that names a fix needing a yes is refused.

## 7. Some answers are the user's alone

**A question the planner may not answer by itself is marked so in the plan. The planner asks; it never picks.**

| Mark | What it means | How the answer comes back | Example |
|---|---|---|---|
| The user must answer | The planner asks and never picks | The planner's card | [What setup may ask](../flows/2_ONBOARD.md#what-setup-may-ask), such as which of several logins is the user's |
| A step only the user may take | The user decides it ([PERMISSIONS.md](PERMISSIONS.md)) | The planner names the terminal command and never takes the step; the user types yes on a terminal. | A role's actions, in a plan of `tmb role grant` |

- **Example 1.** Onboarding's account card is the user's: the planner shows it, the user picks a login, and the planner stores the answer. It comes from `settings_questions`, not from a plan.
- **Example 2.** The user asks to remove tmb. `tmb remove` asks no questions and has no plan. The planner gives the user the command to type on a terminal.
- **Edge case.** An unattended run. A step only the user may take is not applied, as [the reference](../reference/README.md#steps-only-you-may-take) says.

## 8. A session reads the same plan through tools

**In a session the planner gets the plan and applies the answers through two of tmb's tools, `command_plan` and `command_apply`, which serve the same document as `--plan`.** Its `inputs` come as `ask`, laid out to show the user, or as `answers` where the host showed them in a form, and `then` says what to do with the answers. `command_apply` needs the fingerprint. A session never parses command output. Onboarding keeps its own tools, since it has no command.

- **Example 1.** The user asks the planner to fix what `tmb doctor` found. The planner calls `command_plan` for `doctor --fix`, shows each fix as a choice of one question, then calls `command_apply` with the ones the user picks and the fingerprint.
- **Example 2.** The host has no question UI, or the session's question tool is missing, refused or cancelled and the planner passes `as_text`, or [a form](ADAPTERS.md#questions-reach-the-user-the-hosts-way) was not answered or cannot show all of the effects and notes. `ask` then holds one text, worded by the engine, with each option numbered. An answer is an option's number, its value or its label, and [a number counts only from that text](#6-answers-come-back-together-applied-all-or-none). A text that is itself an option's value or label is that option. `settings_questions` and `settings_answer` do the same.
- **Edge case 1.** A fix moves or rewrites the project's record, such as its repair. The session's process holds the record open, so the fix is no option of a session's plan: a note gives the command to run on a terminal.
- **Edge case 2.** Doctor finds more than twenty fixes that need a yes. A session's plan offers twenty, so the answer reaches the planner whole, and a note says how many are left for the next plan.
- **Edge case 3.** A tool exists for the step already, such as the settings tools or `feedback_draft`, which asks its own question on the report it wrote. The planner uses it; the plan is for a command's questions, not a second way to every action.

How the adapter lays a plan's questions out as the host's cards is in [ADAPTERS.md](ADAPTERS.md#questions-reach-the-user-the-hosts-way). Shaping a command's output after it runs, such as logs, is a separate design and not this page.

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
| `notes` | Anything the user should hear before choosing, such as a file init would overwrite |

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
| `default` | The value taken when nobody answers, with `--yes` or in an unattended run, or `null`. Always `null` for a question only the user may answer |
| `required` | `true` when the command cannot run without it |
| `ask_human` | `true` when the planner must ask the user and never pick |
| `human_step` | `true` when the answer is a step only the user may take |

The answers are one object, keyed by input `id`: a string, or a list of strings for `pick_several`. The apply answers with one of:

| `state` | Holds |
|---|---|
| `applied` | `changed`: what changed, in the plan's `effects` terms; `not_done`: each fix asked for that changed nothing, `{ "what", "why" }` |
| `refused` | `reason`: the answer at fault and what is allowed |
| `stale` | `plan`: the new plan, to ask again from |

On the command line `applied` exits as `tmb doctor` does, 0 with no failed check left; `refused` and `stale` exit 1, and `stale` prints the new plan on stdout. With `--json` the apply prints this object.

An example, cut to one input:

```json
{
  "format": 1,
  "command": "doctor --fix",
  "purpose": "Checks this machine and project, and fixes what you say yes to.",
  "effects": [
    { "change": "Remove the retired key host from the config file and keep its value in host_roles", "where": "/work/app/.tmb/config.toml", "undo": null }
  ],
  "found": [
    { "label": "old builds", "value": "tmb 1.1.0 (99 MB) is kept on disk and no session uses it" }
  ],
  "inputs": [
    {
      "id": "fixes",
      "flag": "--apply",
      "topic": "Fixes",
      "lead_in": "tmb doctor found things it fixes only with your yes.",
      "question": "Which of these fixes should tmb apply?",
      "kind": "pick_several",
      "options": [
        { "value": "old-builds:1.1.0", "label": "Old build 1.1.0", "detail": "Delete it and free 99 MB; no running session uses it." },
        { "value": "none", "label": "None of them", "detail": "Leave all of these as they are." }
      ],
      "other": null,
      "current": null,
      "suggestion": null,
      "default": null,
      "required": false,
      "ask_human": true,
      "human_step": false
    }
  ],
  "apply": { "cli": "tmb doctor --fix", "tool": "command_apply" },
  "fingerprint": "sha256:9f2c…",
  "notes": []
}
```
