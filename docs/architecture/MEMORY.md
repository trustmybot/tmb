# Memory model

What an agent loads, keeps and writes back, and what each costs. Any change that adds context, a tool, a prompt line or a tool answer follows this page.

**The record is the only source of truth. Context is a disposable copy of part of it.**

| Tier | Like a computer's | In tmb | Cost |
|---|---|---|---|
| Cold | Disk | The record ([TRAJECTORY.md](TRAJECTORY.md)) and the code graph ([CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md)) | Paid once per load |
| Hot | RAM | The session's context | Paid on every call while it stays |
| Pinned | Kernel | The role prompt and the descriptions of tmb's tools | Paid on every call, never dropped |

```mermaid
flowchart LR
    P["Pinned: role and tools"] --> W[The work needs a fact]
    W --> I["Find it through an index"]
    I --> L["Load the smallest page into context"]
    L --> D[Decide]
    D --> R["Write the decision to the record at once"]
    R --> W
    R --> E["End the session at a task boundary: nothing is lost"]
```

## 1. Hot memory charges rent

Context is read again on every call. An item costs its size times the calls left in the session.

- **Example 1.** A fact read once comes back as a conclusion and does not stay.
- **Example 2.** A subagent has its own context. Only what it returns enters the caller's.
- **Edge case.** Nothing can be dropped from context one item at a time. The savings come from not loading, and from ending the session.

## 2. Write through

A decision reaches the record when it is made, before the work moves on. Dropping context then loses nothing.

- **Example 1.** A verdict, a spec and a status change are each written by the tool call that makes them.
- **Example 2.** A session ends mid-task. The next one reads the task from the record and goes on.
- **Edge case.** An agent keeps a notes file to carry state between sessions. That is a gap in the record, to fix in the record.

## 3. Load a page through an index

A read returns the smallest useful unit, and an index says where to read before anything is read.

- **Example 1.** A worker gets its task's brief, not the issue's whole thread.
- **Example 2.** The planner asks the code graph which files a change touches, then reads those files.
- **Edge case.** A tool that could answer with a long list answers with the top of it and says how many more there are. The code map caps its own nodes first. Every tool's answer is then capped at 20,000 characters ([answer-cap.ts](../../src/engine/tools/answer-cap.ts)): a longer one is cut at an item boundary of its largest array, and of the next largest too when emptying the first is not enough (a paged answer has only the one cut); when no array cut fits, its longest string is cut at a line boundary, or mid-line when it has no line break that fits. A note names each field cut, how many items or lines were left out, and how to read the rest: the tool's offset or limit field when it has one (an answer that is not a page, such as one concept read by name, never points at an offset), else by asking about one entry of the cut field on its own (trustmybot/tmb#420). When the cut list is the page of a tool that takes an offset, the next offset is corrected to the call's offset plus the items kept: the note names it, and the answer's `nextOffset` and `more` say the same. When a list's first item alone is longer than the cap, that item is kept and its longest lists are shortened, each counted in the note; a page's or a one-item list's item with no such list has its longest string cut instead. A page's next offset still moves past that item. Some lists are cut before all others: an issue's pull requests, and `feature_brief`'s per-task lists, so its reviews, checks and review line stay. When its checklist or a panel's notes are cut all the same, the note names the `from` that reads on in them.

## 4. Pinned memory is the dearest

Every agent pays, on every call, for the role prompt and for what its tools load at session start: every tool description where the host does not defer tools, and the names and pinned tools where it does. A line or a tool stays pinned only if most calls need it.

- **Example 1.** A rule only the reviewer needs is in the reviewer's prompt, not the planner's.
- **Example 2.** Guidance needed for one kind of work loads when that work starts, not at session start. That guidance is a skill ([4_EXTENDING.md](../flows/4_EXTENDING.md#tmbs-own-skills)).
- **Edge case.** On a host that does not defer tools, a tool few sessions call still costs every session its full description, though it is not pinned. It is merged into another tool or cut. tmb managing discovery itself for those hosts, with a tool lookup table, is Planned, under the issue on finding tools for each agent.

tmb's tool listing has a budget on what loads at session start when the host defers tools. Claude Code does by default: only tool names and server instructions load at session start, full definitions load on a tool search, and a tool the server marks with `_meta: {"anthropic/alwaysLoad": true}` loads up front ([Claude Code, "Scale with MCP tool search"](https://code.claude.com/docs/en/mcp)). tmb pins the planner's most-called tools that way: task_start, issue_note and issue_get. Each role's session-start load, counting the name of each tool the role can reach, the server's instructions and the full definition of each pinned tool it can reach, is at most 8,000 characters for the planner and 4,000 each for the worker and the reviewer. At most 5 tools are pinned, the server's instructions are at most 4,096 characters, the host's upfront cut (280 [where Codex does not run tmb's hooks](ADAPTERS.md#where-codex-does-not-run-tmbs-hooks), the one case that sends any), and each of tmb's own tools' descriptions is at most 600 characters, and each code-graph tool's at most 794. [tool-budget.test.ts](../../tests/lint/tool-budget.test.ts) fails the build past any of them. A subagent's reach comes from its agent file, which denies it the tools its role may never call. The main agent's session still lists every tool; filtering it by role is Planned (trustmybot/tmb#472).

## 5. The engine enforces what it owns and advises the rest

The host owns the context. tmb cannot drop an item from it or end a session. tmb controls only what it puts in.

| tmb controls, so the engine enforces | The host controls, so the role prompt advises |
|---|---|
| The size of each tool's answer | When the session ends |
| What the session start adds ([1_INSTALL.md](../flows/1_INSTALL.md#session-start)) | What the agent reads with the host's own tools |
| The brief a worker or the reviewer starts with | Whether a search goes to a subagent |
| Writing each decision to the record | When the host compacts context |
| How many tools it offers, and how long each description is | |

- **Example 1.** The code map's answer is capped by the engine. No prompt line asks the agent to read less of it.
- **Example 2.** "End the session once the work is closed or parked" is advice in the planner's prompt. Nothing blocks a session that runs on.
- **Edge case.** tmb watches no shell command, so shell output enters context untrimmed.

## 6. Every agent keeps little hot

| Agent | Keeps hot | Loads from cold when needed |
|---|---|---|
| Planner | The user's current ask and the work in flight | Issues, decisions, the project map |
| Worker | One task's spec and the files it edits | Its brief, the code graph |
| Reviewer | One feature branch's diff, or one task's, and its findings | Its brief, check runs, the code graph |

The roles are in [ROLES.md](ROLES.md).

## Search

**Search is ranked word search plus the code graph. tmb ships no embedding model.**

| An agent asks about | It uses | Details |
|---|---|---|
| The work: issues, notes, decisions | Ranked word search over the record | [TRAJECTORY.md](TRAJECTORY.md#search) |
| How something works, or which part does it | `code_search`, the same search as `tmb search`: concepts and areas about the topic, each kind ranked by itself and found also by the everyday words the planner gave it, and apart from them the code. An agent gives the question in two or three different wordings in `queries`, or one in `query`; each is ranked by itself and the lists are merged by reciprocal rank fusion. An agent gets up to ten of each, the first three whole and the rest by name, since a miss costs it more than a needless result; `tmb search` shows a person up to three of each | [Areas and concepts](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) |
| The code | The code graph: find by name, path or words, then follow callers and tests | [CODE_GRAPH.md](https://github.com/trustmybot/code-graph/blob/main/docs/CODE_GRAPH.md) |

- **Any word.** A record entry matches any word of the query, and the ones matching more come first. One call takes several phrasings of the question and returns one list.
- **One hit per issue.** Measured on a copy of tmb's record (3 problems, 18 labelled issues, 10 questions of 3 phrasings each, top 10), the share of distinct labelled issues found rose from 0.50 with one hit per entry to 0.60 with one hit per issue, and the top 5 then found about what the top 10 found before.
- **Example.** The first words may not be the ones the earlier work used, so the agent passes other phrasings too, before it reads files by hand.
- **Edge case.** Search by meaning is added only if measured misses show that words and the graph do not find what is there. Measured on tmb's own record (one recurring problem, 9 labelled issues, 5 phrasings, top 10 of each, so 45 possible), the labelled issues found were: every-word search 10, any-word ranked search 20, any-word ranked search with two more phrasings from the agent 31 (an upper estimate: the phrasings were written knowing the answers), everything embedded with a small local model 22.

## Design test

Ask these of any change that adds context, a tool, a tool answer or a prompt line:

1. Which tier does it live in, and is that the cheapest one that works?
2. If it is hot or pinned, how many calls pay for it, and is it read often enough to earn that?
3. Is it already in the record before context is dropped?
4. If it is loaded from cold, is it the smallest page, found through an index?
5. Does the engine enforce it, or does it rest on advice? If on advice, can it be moved to something tmb controls?
