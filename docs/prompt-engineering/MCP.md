# MCP: tools under the skills

What tmb's tool server gives an agent, what it leaves to a skill, and how the two are built to work as a pair. tmb's tools reach the agent over MCP, the Model Context Protocol. This page is the tool side of [a skill and its tools](PROMPT_FILES.md#5-a-skill-and-its-tools), which holds the skill side. Its main source is Anthropic's skills guide [Anthropic-Skills]; keys point to [References](PROMPT_ENGINEERING.md#references).

```mermaid
flowchart TD
    N["A need: the agent must get something done"] --> S{"Does it read or change tmb's state?"}
    S -- no --> A["A skill alone"]
    S -- yes --> J{"Is there judgment between the steps?"}
    J -- "no, the steps are fixed" --> T["One tool that runs them all"]
    J -- yes --> P["A skill over tools: numbered steps"]
    P --> T1["Each fixed step: one named tool, which gives access, checks and the record"]
    P --> S1["Each judgment step: what to decide, on what evidence, and when to stop"]
```

## 1. The tool server is what the agent can do; a skill is how

**A tool gives access and holds on every call. A skill gives the order and the judgment, and holds only when the model follows it.** The guide's picture is a kitchen and a recipe: the tool server is the kitchen, with the tools and ingredients, and the skill is the recipe that turns them into a dish [Anthropic-Skills].

| | A tool on tmb's tool server | A skill |
|---|---|---|
| Gives | Access: the record, the code graph, git | Knowledge: which call, in what order, when to stop |
| Holds for every call | Yes: it checks its input, refuses a wrong step and records who did what | No: a skill is read, not enforced |
| In the guide's words | "What Claude can do" | "How Claude should do it" |

Each alone falls short. With tools and no skill, the agent has access but does not know what to do next, so two runs of the same job differ. With a skill and no tool, the agent is asked to change state by hand, and nothing checks or records the change.

- **Example 1.** `feature_update` merges the base branch in and, on a conflict, changes nothing and names the files. It cannot tell whether the conflict is settled in a task or raised to the Human: the recovery skill does.
- **Example 2.** The planning skill says a spec holds what to change, the files and the success criteria. It cannot cut the task's branch or refuse a missing field: `task_start` does.
- **Edge case.** A skill's job needs no state: it writes text in a wanted shape. It needs no tool, and this page does not apply to it.

## 2. A need goes to a tool, a skill, or both

**Fixed steps become one tool. Judgment becomes a skill. Steps with judgment between them become a skill written as numbered steps, where each fixed step names the tool that does it and each judgment step says what to decide. An agent never queries tmb's database files: every read of the record a skill needs, such as a task's history or the runs that never ended, is a tool.** The guide's own advice for a check that must not vary is the same: move it out of the instructions into code, because "Code is deterministic; language interpretation isn't" [Anthropic-Skills]. In tmb that code is a tool, and the test for each line is [the boundary test](DETERMINISTIC_LAYER.md#the-boundary-test-apply-this-to-any-prompt-line).

| The need | Goes to | In tmb |
|---|---|---|
| Steps that always run in the same order | One tool that runs them all, so they land together or not at all | A close in agile mode: run the checks, fold the commit, remove the worktree, push |
| A check with a yes or no answer | The tool that does the step | A close refuses when a check fails |
| A choice that depends on the case | A skill | Whether to resume a stalled task or drop it |
| Steps in an order that depends on the case | A skill over tools | The recovery skill: what failed, then which tool |
| A read of the record a step needs: a task's past closes, the runs that never ended, why the gate said no | A read tool, with the filters the step needs | The recovery skill reads a task's history with `task_history` to see whether it failed twice for one cause |

Why reads are tools too: a query an agent writes against the database files is a guess at the schema, differs on every run, and breaks when the schema moves. A read tool is written once, checks the caller's role, and stays the same when the storage changes.

The guide names two ways in. Start from the problem ("the planner must scope a task") and the skill arranges the right calls in the right order. Start from the tools ("the role has the code graph tools") and the skill teaches their good use. Most skills lean one way [Anthropic-Skills].

- **Example 1.** Problem first: the planning skill. The goal is a task with a sound spec; the skill walks from `graph_scope` to `task_start`.
- **Example 2.** Tool first: the code graph knowledge skill. The planner already has the area and concept tools; the skill says when an area is worth writing.
- **Edge case 1.** A skill's steps have no judgment left between them. It is a tool waiting to be written: file it, and the skill shrinks to the one call.
- **Edge case 2.** A tool needs a judgment before it can run, such as the Human's choice. The tool stays simple and the skill holds the wait: the code graph knowledge skill proposes the project's areas to the Human and writes only the ones they keep with `graph_area_upsert`.
- **Example 3.** A skill step needs the checks that failed on a task's last two closes. Constructed bad: "query the check runs table for this task". Good: "call `task_history` with the task's id".
- **Edge case 3.** A skill needs a read no tool gives. File the read tool as an issue; until it is built, the skill says the step cannot be done yet, and the agent asks the Human.

## 3. What a tool owes the skill that relies on it

**A skill can stay short only when its tools carry the guarantees. A tool checks its own input, refuses a wrong step, says how to recover, and records what it did.** What each layer guarantees is in [`DETERMINISTIC_LAYER.md`](DETERMINISTIC_LAYER.md); this section is what that means for whoever writes the skill.

| The tool | So the skill |
|---|---|
| Checks its input and its caller's role | Lists no field rules and no permission rules |
| Refuses a wrong step, whatever the prompt says | States the judgment only, not the check |
| Names the cause and the next step in its refusal | Says who acts on a refusal, not how to read it |
| Records who did what | Never asks the agent to write the record by hand |
| Has a description that says when to call it | Does not explain the tool, only its place in the order |
| Is the same on every host | Names the tool freely ([written once](PROMPT_FILES.md#7-written-once-in-no-hosts-format)) |

A tool's description, its field descriptions and its refusal messages are prompt text too: the model picks a tool from its description and acts on a refusal from its message. They are written with the care of a prompt body (rule 11 in [`PROMPT_ENGINEERING.md`](PROMPT_ENGINEERING.md#core-rules), G15 in [`JUDGMENT_LAYER.md`](JUDGMENT_LAYER.md#criteria)).

- **Example 1.** A close refused on a conflict undoes its rebase and names the files and how to settle them. The recovery skill's row for it only says who settles it and that the close is called again.
- **Example 2.** `task_start` answers with the open tasks that share a file. The planning skill says what that answer is for: "as information: git settles an overlap at the fold."
- **Edge case.** A refusal message is vague, so a skill grows a paragraph that explains it. Fix the message, then cut the paragraph.

## 4. Five patterns for a skill over tools

**A skill over tools follows one of five patterns from the guide. Naming the pattern first tells the writer what the skill must hold** [Anthropic-Skills].

| Pattern | Use when | The skill holds | In tmb |
|---|---|---|---|
| Steps in order | The work is several calls in a set order | The order, what each step needs from the one before, what to do when one fails | Truest: `task_start`, then `task_close`, then the review, then `task_pr` |
| Several tool servers | One job spans more than one server | Clear phases, what passes from one to the next, a check before each move | Constructed: a skill that reads an issue with the host's GitHub tools, then starts the task with tmb's |
| Repeat until good | The result improves by rounds | What good means, the check that measures it, when to stop | Truest: on a fail the worker reworks, the task closes again, the reviewer reviews again |
| Pick the tool by the case | One goal, different tools by context | The cases, the tool for each, a fallback | Recovery: its table of what failed and what to call |
| Knowledge the tool lacks | The tool can act, but the rule for acting is domain knowledge | The rule, and the check that comes before the action | Feedback: nothing private in a report, and the Human's yes before `feedback_send` |

- **Example 1.** The recovery skill is "pick the tool by the case", so its body is a table and not a list of steps.
- **Example 2.** The feedback skill is four steps in order, with one rule from the last pattern on top: what a public report may never hold.
- **Edge case 1.** A skill mixes three patterns. It likely covers more than one situation: split it by load moment ([when to split](PROMPT_FILES.md#2-split-a-file-out-only-when-the-load-moment-differs)).
- **Edge case 2.** "Repeat until good" has no stopping rule. The skill gives one, or the loop moves to a tool that counts the rounds.

## 5. When the pair fails, find the side

**A failure is the skill's or the tool's, and the fix differs. Call the tool with no skill loaded: when that fails too, the fault is the tool's** [Anthropic-Skills].

| What is seen | Side | Fix |
|---|---|---|
| The skill never loads, or loads for the wrong situation | Skill: its description | Rewrite the description ([cases](PROMPT_FILES.md#8-a-file-ships-with-its-cases)) |
| The skill loads, and the call fails even with no skill | Tool, or its connection | Check the server is connected and the role may call the tool; a tmb fault goes to the feedback skill |
| The skill loads, and the call fails only with the skill | Skill: a wrong tool name or wrong arguments | Correct the name, which is matched exactly, or the step |
| The call works, and the steps come in the wrong order or one is skipped | Skill: its body | Shorten it, put the critical step first, or move the check into the tool |
| The agent changes state without the tool | Both | The skill names the tool; a deterministic layer refuses the other way |

- **Example 1.** Constructed: a skill tells the planner to record a verdict with `review_task`. The call fails only with the skill loaded: tmb has no tool of that name, and the skill meant `task_review`.
- **Example 2.** A skill tells the reviewer to open the pull request. The call is refused every run: the reviewer may not call that tool. The skill was written for the wrong role.
- **Edge case.** The same call fails now and then. Read the refusal before touching the skill: a refusal that names a real cause, such as a failing check, is the tool doing its job.

## 6. Test the pair, not the skill alone

**A skill over tools is tested by running it against the real tools and counting the calls.** The guide's targets are rough benchmarks, not thresholds [Anthropic-Skills]:

| Measure | How |
|---|---|
| The workflow finishes in fewer tool calls with the skill than without | Run the same task with the skill on and off, and count calls and tokens |
| No failed call in a workflow | Read the tool server's record of the run for refusals and retries |
| The agent needs no reminder of the next step | Run the task and note each time it must be redirected |
| The same request gives the same shape of result | Run it three to five times and compare |

- **Example 1.** With the planning skill off, the planner starts a task and is refused for a missing field, then tries again. With it on, the first `task_start` passes: one failed call fewer.
- **Example 2.** The recovery skill is run on a refused close three times. Each run must end in the same next step for the same cause.
- **Edge case.** The count of calls rises with the skill, and the result is better. Judge the result first: fewer calls is a target only for the same result.

**Planned (trustmybot/tmb#540):** no skill has these runs yet.
