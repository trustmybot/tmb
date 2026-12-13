# Doc template

What every page in these docs looks like. A good page lets the Human understand a design in minutes: its sections follow the logic of the design, each section goes from high to low, and each rule is one or two plain sentences with examples.

The model page is [PRINCIPLES.md](architecture/PRINCIPLES.md). When in doubt, copy its shape.

```mermaid
flowchart LR
    T["Title and one-line purpose"] --> C["One chart of the whole"]
    C --> S["Sections: one item each"]
    S --> R["Rule: one or two sentences"]
    R --> E["Examples: easy first, edge case last"]
```

## The skeleton

````markdown
# Page title

One or two sentences: what this page covers and who needs it.

(One chart of the whole page, when the page has a flow or a shape.)

## 1. Item name, as a short rule

The rule in one or two sentences.

- **Example 1.** The easy, common case.
- **Example 2.** A less obvious case.
- **Edge case 1.** What happens at the boundary.
- **Edge case 2.** A second boundary, when the rule has one.

## 2. Next item

...
````

## The rules

| Rule | Good | Bad |
|---|---|---|
| **One page, one area.** A page covers its own area only. Where it must touch another area, it says so in one line and links to the page that owns it. | "The record's file and its states are in TRAJECTORY.md." | A memory page that also explains where the record lives, how gates fail and what the health check does |
| **Logic chain.** The order of the sections is the order of the design itself: each one builds on those before it, and none needs a later one to make sense. | "Idea to goal" first, because the roles and checks that follow exist to serve it | "One owner per check" first, before the reader knows what is being checked |
| **High to low.** Inside a section, start with the rule, then the common case, then the edge cases. | Rule, Example 1, Example 2, Edge case | Opening a section with a corner case or the history |
| **One item, one rule.** Each section states one rule in one or two sentences. | "What code can check, code checks." | A paragraph that holds four rules |
| **Show it.** Every rule has at least one concrete example. | "Human: 'Make it faster.' Planner: 'Which page, and how fast is fast enough?'" | "The planner clarifies ambiguous requests." |
| **Easy first.** Order examples from the common case to the edge case. Two to four are enough; do not cover every edge case. Number edge cases the way examples are numbered. | Example 1, Example 2, Edge case 1, Edge case 2 | Ten edge cases, the edge case first, or two lines both labelled "Edge case" |
| **Plain English.** Short sentences, common words, active voice. | "The worker stops and reports." | "Escalation is initiated by the worker." |
| **Precise.** One meaning per sentence. Name who does what. | "The close refuses the commit." | "It may be handled appropriately." |
| **One word per thing.** Use the glossaries' word every time ([architecture](architecture/README.md#glossary), [flows](flows/README.md#glossary)). | "the record" everywhere | "the record", "the DB", "the store" for one thing |
| **Latest design only.** Rewrite in place. No history, versions or schedule. | "The default is Auto." | "The default was Dark until we changed it." |
| **Mark what is unbuilt or unsettled.** | "Planned (trustmybot/tmb#305)", "Open, for the Human" | Unbuilt design written as if it exists |
| **Name an issue only while it is open.** When the design is built, the mark and the issue's id both go. | "A minified file is kept as a file and not parsed." | "(trustmybot/tmb#232)" after a built rule: that is history, and it lives in git |
| **One fact, one place.** State a fact once and link to it. | "Details are in MEMORY.md." | The same rule copied into three pages |

## The logic chain

The order of a page is part of the design. It shows what comes first in the system, what depends on what, and why. The same holds across pages: a folder's reading order follows the chain too.

```mermaid
flowchart LR
    W["Why: the purpose"] --> F["What happens first"]
    F --> N["What that makes necessary"]
    N --> X["What guards or limits it"]
```

- **Example 1.** PRINCIPLES.md starts with "Idea to goal, goal to tasks": all work begins there. "One owner per check" comes later, because checks only make sense once there are tasks to check.
- **Example 2.** A flow page follows time: install, then onboard, then a task, then review, then push.
- **Example 3.** A page about a part follows dependency: what the part is, what it holds, who reads it, then how it fails.
- **Edge case.** Two sections do not depend on each other. Put the one the reader meets first in real use first.
- **Test.** Read only the headings in order. They should tell the design as a short story. If moving a section changes nothing, the chain is missing.

## Which block to use

| The content | Use | Example |
|---|---|---|
| Steps in time, or parts and how they connect | A chart | The gates: close, review, push |
| The same questions asked of several things | A table | Each role: what it owns, with an example |
| One rule and how it plays out | A sentence and examples | "Gates fail closed." plus an edge case |
| Every member of a fixed list | A reference table, with no examples | Schema columns, settings keys, enum values |

- **Example 1.** A flow with a branch is a chart, not a paragraph of "if … then … otherwise".
- **Example 2.** Four roles compared on the same three points are a table, not four paragraphs.
- **Edge case.** A chart with more than about ten boxes is two charts, or a chart and a table.

## Length

A page is as short as its design allows. Cut words before cutting rules.

- **Example 1.** "In order to make sure that" becomes "so".
- **Example 2.** A sentence that only introduces the next sentence is deleted.
- **Example 3.** A section about another page's area becomes one line and a link.
- **Edge case.** A page still too long after cutting is two pages: the high-level one keeps the rules and one example each, and a low-level page takes the remaining cases.

## Exceptions

| Page | What differs |
|---|---|
| Reference tables: schema, settings keys, enums | Complete lists. A short rule on top, then the table; no examples per row |
| [reference/](reference/README.md) | Written for a user: what to type and what comes back |

## Before opening a pull request

| Check | Pass when |
|---|---|
| First screen | The purpose and the chart fit without scrolling |
| Area | Every section belongs to this page's area; another area is one line and a link |
| Order | The headings alone, read in order, tell the design |
| Each section | It has one rule of one or two sentences and at least one example |
| Wording | No sentence needs a second reading |
| Terms | Each one matches the glossaries |
| State | Unbuilt design is marked Planned with its issue. Built design names no issue |
| Links | The link check passes |
