# Prompt cases

This suite checks when shipped skills should load, when they should stay out and, where a result can be checked, how the skill performs. Its cases supplement the [evaluations beside each skill](../../docs/prompt-engineering/SKILLS_EVAL.md). See [the prompt guide](../../docs/prompt-engineering/PROMPT_ENGINEERING.md#8-write-the-cases) for how to write them.

| File | Holds |
|---|---|
| [cases.ts](cases.ts) | The shape of a case file. |
| `tmb-<skill>.ts` | One skill's cases, such as [tmb-software-planning.ts](tmb-software-planning.ts). |
| [run.ts](run.ts) | The runner: `bun run test:prompts`. |

**The cases run by hand, with the user's own host login, in the full test run before `dev` becomes an rc.** They never run in `bun test` or on a pull request: each case is a real session and costs usage.

- **Example 1.** `bun run test:prompts` runs every case; `bun run test:prompts tmb-software-planning` runs one skill's; `bun run test:prompts tmb-software-planning/load-2` runs one case.
- **Example 2.** `bun run test:prompts --baseline tmb-software-planning` also runs the function case with the skill's folder removed, and shows whether the check held without it.
- **Edge case.** The runner reads the same settings as the [agent runs](../agent-run/README.md): `TMB_BIN` and `TMB_AGENT_MODEL`. `TMB_PROMPT_MAX_TURNS` (by default 8) cuts a triggering case off once it has had time to load a skill.

## A case

| Kind | Id | Passes when |
|---|---|---|
| Should load | `<skill>/load-<n>` | The session loaded the skill. |
| Should not load | `<skill>/skip-<n>` | The session did not load it. The case names the neighbour skill the message belongs to. |
| Function | `<skill>/function` | The skill loaded and the case's check of the result held, such as a spec with 2 to 5 criteria. |

Each case runs in a fresh copy of the [shop fixture](../agent-run/fixtures/shop): after `tmb init` only (`fresh`), or with the settings written (setup `set`). A triggering case may look things up but not change code or start a subagent. Triggering cases may end at the configured turn cutoff; other process failures fail the case. Function cases require a successful completed session.

**A skill counts as loaded when the session calls the Skill tool naming it, or reads its `SKILL.md` under `.claude/skills/`.** The runner matches each call to its successful tool result by tool-use ID. Failed calls and calls without a result do not count.

**Set `preloadedBy` to the role whose header preloads the skill.** The function case counts the skill as loaded when the session successfully starts that role’s agent. Leave `load` empty for skills used only through preloading, such as [tmb-programming](tmb-programming.ts). Keep load cases when the Planner also selects the skill on demand. For example, the Reviewer preloads [tmb-review](tmb-review.ts), and its load case checks that the Planner selects it for contradictory docs. A lint test checks each role’s `skills:` header against `preloadedBy`.

## Messages

The case messages follow the [agent run's prompt rules](../agent-run/README.md#prompts): plain user words that name the goal, never tmb's tools. An agent drafts them and the user it works for approves the wording; no one edits a message to make a case pass. A failing case changes the skill's description, then the cases run again.
