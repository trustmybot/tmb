---
name: tmb-code-graph-knowledge
description: Writes the code graph's areas, the named parts of the project such as login or billing, marks which code is test code, names its SQL databases so each gets its own entity-relationship diagram, and records concepts, the flows and rules that span files. Use when onboarding has built the code graph, when code_graph_area_list shows files in no area or an area marked broken or for review, when the Human asks to change the project's parts ("split billing out", "add an area for the admin pages") to say what is test code ("the qa folder is tests too") or to tell its databases apart ("the shop and audit schemas are two databases"), and when you trace a flow or a rule that spans files and no concept names, most often while scoping a task. Do NOT use for scoping one task from the graph (use tmb-planning instead).
metadata:
  mcp-server: tmb
---

# The code graph's areas, databases and concepts

An area is a logical part of the project, a named group of files by path patterns with a one-line purpose; "tests" is there from the start, and it says which files the code graph calls test code. An area is worth writing when a task would want to keep to it or leave it out. You write, redraw and remove the areas yourself and ask the Human nothing: the code graph gives the signal and you judge. Write them after the first index, after a task that adds or moves code, and when the session start names files in no area or an area or concept marked broken or for review.

## The search words of areas and concepts

Someone who does not know the code searches in everyday words, so each area and each concept carries them, for `code_search` to find it by:
- At most 25 words: words and short phrases with commas between them, the likeliest first. Take everyday synonyms for its main action, as verbs; everyday synonyms for the things it handles; the symptom seen when it goes wrong; and the task someone would be given there.
- Leave out every word its name and text already hold, in any form; a word that would fit most other entries as well; and anything the code does not do.
- An area's go in `asked_as`, which no page or answer shows as its purpose.
- A concept's go in its body's last sentence, which starts "Also asked as:". They end with one or two whole questions such a person would ask, at most 25 words more, joined by commas so that it stays one sentence.

## Instructions

### Step 1: Draw the areas
Call MCP tool: `code_graph_map`
Parameters: none
Wait for: the project's layout.
Name the project's main parts from the map and what their READMEs say they are, one row each (name, patterns, purpose). A project too small to split keeps tests alone.

### Step 2: Write them
Call MCP tool: `code_graph_area_set`
Parameters: name, purpose, asked_as (its search words, by the rule above), include (the path patterns, from Step 1), exclude where needed; one call per area. When one file holds two parts, placements (each a function's or class's path and qualified name, as `code_graph_find` prints them) puts a symbol in an area by name.
Wait for: every file and symbol card names its areas.

### Step 3: Keep them current
Call MCP tool: `code_graph_area_list`
Parameters: none
Wait for: the areas, the files in no area, and each area marked broken or for review.
- Files in no area: add them to an area that fits (Step 2), or name a new one (Step 1).
- An area marked broken or for review: fix its patterns (Step 2).
- An area whose `askedAs` is empty, other than tests: write it again with `asked_as` (Step 2), its other fields as listed. A write without `asked_as` keeps the words an area has.
- An area that no longer fits: Call MCP tool: `code_graph_area_remove`, Parameters: name.

Then check the links between the areas:
Call MCP tool: `code_graph_edges`
Parameters: none for every pair of areas; from and to (two area names) for the calls and imports behind one pair
Wait for: how many calls and imports go from each area to each other one.
A link the design does not allow is either a file in the wrong area (Step 2) or a real break of the design: tell the Human about the second.

### Step 4: Mark the test code
The code graph calls code test code when the tests area holds it, or when the language marks it, which it reads in Rust only: a function with a test attribute such as `#[test]`, and what stands inside an item under `#[cfg(test)]`, unless it is placed by name in another area. Everything else is production code. The area starts with the files the built-in rule matches, such as `tests/` folders and `*.test.*` files. Compare it with the map and judge three things:
- A folder of tests the rule misses, such as `qa/`: add its pattern to include.
- A file the rule matches that production code runs, such as fixtures a server loads: add it to exclude.
- Tests written inside a production file with no such mark, such as a Python test class beside the code: place each by name. Its file stays production code. Rust's marked tests need no placement; the helpers in a file that `#[cfg(test)] mod checks;` loads do, or add that file to include.

Stop when the three are answered; a project whose tests the rule already finds needs no write.
Call MCP tool: `code_graph_area_set`
Parameters: name `tests`, purpose, include and exclude (all the patterns to add and to leave out: the write replaces the earlier ones), placements (each in-file test's path and qualified name, as `code_graph_find` prints them)
Wait for: the area as written. Each file's and each function's answer then says its lane, `test` or `product`.

### Step 5: Name the databases
A database is named by where the statements creating its tables are written, and each named database gets its own entity-relationship diagram. Until one is named, one diagram holds every table.
Call MCP tool: `code_graph_database_list`
Parameters: none
Wait for: the named databases with their table counts, and how many tables are in no named database.
Decide from the map and the folders' READMEs whether those tables are one database or several:
- No SQL tables, or one database: name nothing. One diagram of every table is already right.
- Several, each with its own folder of creating statements, such as one folder of migrations per service: name each.
- Stop there. A table the code only uses, with no creating statement in the repo, stays in no named database: the repo does not say where it lives.

Call MCP tool: `code_graph_database_set`
Parameters: name, purpose (one line), include (the path patterns of the files that hold its creating statements), exclude where needed; one call per database
Wait for: the database as written.
Call MCP tool: `code_graph_database_list`
Parameters: none
Wait for: no database marked as holding no creating statement; one so marked has wrong patterns, so write it again.
A database that is gone from the project: Call MCP tool: `code_graph_database_remove`, Parameters: name.

### Step 6: Record a concept
Record one when you traced a flow or a rule that spans files and no concept names it: while scoping a task, where the scope's answer lists the concepts on its files and its symbols are in front of you, from a worker's report, or answering a question. Every anchor must be in the base branch's graph, so code a task is still adding gets its concept the next time it is scoped. Look first by the path of its first anchor, since another name may already cover it.
Call MCP tool: `code_graph_concept_list`
Parameters: path (the first anchor's file), names_only `true`
Wait for: the concepts with a step in that file, or none. Read one that may cover it by `name`; when it does, write it again under that same name with what is missing.
Call MCP tool: `code_graph_concept_set`
Parameters: name, kind (`flow` or `rule`), body (a few sentences, then its search words, by the rule above), anchors (the files and symbols that carry it out, in order)
When `code_graph_concept_list` marks a concept whose code is gone, rewrite its anchors from the current code, or record it again under the design that replaced it.
To see what is not covered yet: Call MCP tool: `code_graph_concept_list`, Parameters: gaps `files`, and path or area to stay in one part. It lists the files no concept is anchored in; most need none, so record only a flow or a rule you traced.

## Examples

Example 1: onboarding a web shop
User says: "the code graph is built, set up the areas"
Actions:
1. `code_graph_map` → name the three areas below.
2. `code_graph_area_set` ×3.
Result:

| Area | Patterns | Purpose | `asked_as` |
|---|---|---|---|
| checkout | `src/checkout`, `src/payments` | Cart, payment and order placement | buy, purchase, basket, credit card, billing address, card declined, charged twice, empty basket, support another wallet |
| catalog | `src/catalog`, `src/search` | Products, prices and search | browse, look up, filter, items, goods, cost, item missing from results, wrong cost, import a supplier's list |
| admin | `src/admin` | Staff screens for orders and stock | back office, manage, employee, inventory, warehouse, wrong count, restock, export a sales report |

Example 2: a flow learned while scoping
User says: "why does a refund send two emails?"
Actions: you learn that a refund runs payment, then stock, then the email → `code_graph_concept_list` with the payment handler's path finds no refund flow → `code_graph_concept_set` anchored to the three handlers in that order, its body ending "Also asked as: give money back, reverse a charge, returned order, cancelled purchase, duplicate message, change what the customer is told, why did the customer get two messages, and when does the money arrive?"
Result: a later session that searches "money back" finds the refund flow without reading the files.

Example 3: two databases in one repo
User says: "the shop and audit schemas are two databases"
Actions: `code_graph_database_list` shows 14 tables in no named database → the map shows `db/shop/migrations` and `db/audit/migrations` → `code_graph_database_set` for shop and for audit → `code_graph_database_list` shows 11 and 3 tables and none left over.
Result: `code_graph_database_diagram` answers each database's own diagram.

Example 4: tests the rule misses
User says: "the qa folder is tests too, and our Python tests live next to the code"
Actions: `code_graph_find` "TestMoney" lists the class `TestMoney` in `src/money.py` → `code_graph_area_set` name `tests`, include `qa/**`, placements `src/money.py` with `TestMoney`.
Result: the files in `qa/` and the methods of that class answer lane `test`; `src/money.py` and its other functions answer `product`.

## Troubleshooting

Error: `these patterns match no file of the base branch: <patterns>`
Cause: `code_graph_area_set` got a pattern that matches no file.
Solution: correct it from `code_graph_map` and write it again.

Error: `the databases <one> and <other> would both hold <file>`
Cause: `code_graph_database_set` got patterns that match a file another database already holds; a statement belongs to one database.
Solution: narrow the include patterns, or leave the file out of one of them with exclude, and write it again.

Error: a new folder shows in no area
Cause: nobody wrote it yet.
Solution: Step 3.
