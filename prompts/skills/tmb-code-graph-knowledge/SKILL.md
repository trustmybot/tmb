---
name: tmb-code-graph-knowledge
description: Writes what a search for a topic finds in the code graph - the areas, the named parts of the project such as login or billing, and the concepts, the things the code does, each with its files and the everyday words people search by. Also marks which code is test code and names the SQL databases, so each gets its own entity-relationship diagram. Use when onboarding has built the code graph, when code_graph_area_list shows files in no area, when `tmb index` lists entries that commits made outdated, when an entry is marked broken or for review, when a search does not find code that exists, when you learn while scoping what a piece of code does and no concept says it, and when the user says "split billing out", "add an area for the admin pages", "fill the code graph", "the qa folder is tests too" or "the shop and audit schemas are two databases". Do NOT use for scoping one task from the graph (use tmb-software-planning instead).
metadata:
  mcp-server: tmb
---

# What a search finds: areas and concepts

Someone who does not know this code types a few words, a question or a symptom, and has to land on the files that do the work. An **area** is a part of the project: the files a task would keep to or leave out. A **concept** is one thing the project does, a flow or a rule, with the files and symbols that carry it out. What no entry says cannot be found, and a miss costs more than a needless result: a reader skips the second and never learns of the first. You write both and ask the user nothing.

| You were brought here by | Do |
|---|---|
| A graph with no areas or concepts yet, or a part with none | Steps 1 to 5, one area at a time |
| Something you learned about the code that no concept says | Steps 3 to 5, for that one thing |
| Files in no area | Step 6, for those files |
| Entries `tmb index` lists, or a request names | Step 6, for those entries alone |
| New files with no concept, which `tmb index` lists | Steps 3 to 5, for each that does something of its own |
| Test code the graph takes for product code, or several SQL databases | `references/tests-and-databases.md` |

## Instructions

### Step 1: Write the areas
Call MCP tool: `code_graph_map`
Parameters: none for the whole project, a path for one folder
Wait for: the layout. Name the main parts from it and from what their READMEs say.
Call MCP tool: `code_graph_area_set`
Parameters: name; purpose (one line); include and exclude (path patterns); parent when it is a part of a larger area (areas nest one level deep); search_terms (below). When one file holds two parts, symbols puts a function or a class in an area by name.
Wait for: the area as written. A project too small to split needs no area.

### Step 2: List what the code does
Call MCP tool: `code_graph_concept_list`
Parameters: path (the folder), limit 200; then no path, names_only `true`
Wait for: the concepts already there, and every name in use, since a write replaces the entry of that name. A full page is not the end: read on with offset. A file one of them names may still do things no concept says.
Go through every file of the folder: its opening comment and exported names first, then the bodies that decide an outcome, a limit or what happens on a failure. Write down each thing the code does that someone could ask about or be told to change.
- Every file with a job of its own is told by a concept: product code, small helpers others rely on, and the prompts, CI workflows and scripts that decide what happens. Leave out re-exports, plain types, constants, input schemas, settings, assets and docs.
- Of test code, only what other tests run on gets a concept: runners, stand-ins, shared helpers, rules a linter enforces. Leave out ordinary tests, fixtures and test cases: `code_graph_tests_for` finds them from the code they test.
- Two things people would ask about in one question are one concept. Split what would bring two different people.
- Expect one to one and a half concepts for each file of product code: a large file gives several, some small files share one. More finds nothing more and is more to keep true.

A project of more than about 100 files is shared out: one subagent for each 10,000 to 15,000 lines, by folder, with this skill, its folders and its areas. Each writes the concepts whose work is done in its folders, and leaves an entry of someone else's alone. Where a flow crosses folders, each tells its own half and names it for that half, such as "Refund request" and "Refund at the bank". One that may not write hands you its entries in a file.

### Step 3: Write the concepts
Call MCP tool: `code_graph_concept_set`
Parameters:
- name: two to five plain words for what it does, not a file's name. Settle it first; a wrong one goes with `code_graph_concept_remove`.
- kind: `flow` for something that moves through steps, `rule` for what must always hold.
- body: two to four sentences, only what you read in the code. The first says what it does and when; the others what decides the outcome, the limits, and what happens when it fails. Write "all", "each", "only" or "never" once you have read every branch and caller it speaks of; else say what you saw.
- anchors: first the symbol where the work is done (`path#Name`, from the path and the qualified name `code_graph_find` gives), then the others someone must read to change it, at most six, in any folder. What only calls it stays out. Each must be on the base branch. Work inside a nested function is anchored to the function around it, work in a style sheet to the file; the body then names the part.
- design_page, when a doc describes it.
- search_terms and questions (below).
Wait for: the concept as written. A concept that already says it is written again under its own name, with what is missing.
An answer with `replaced` shows the entry that had this name. When it told something else, another writer's work is gone: write yours under a new name, then the entry in `replaced` again under the old one, with every field given: its `searchTerms` split into search_terms and questions, and design_page empty when it had none. A field left out keeps yours.

**search_terms**, for areas and concepts: at most 25 words, words and short phrases with commas between them, the likeliest first. Take everyday verbs for what it does, everyday nouns for what it handles, the short forms people type (PR, DB), the symptom when it goes wrong, and the change someone would be asked to make. Add what the name and the text lack, leave out what would fit most other entries, and claim nothing the code does not do. When the 25 words are full, a new one takes the place of the word that says least beyond the name, the text and the questions.

**questions**, for concepts: two whole questions of at most 15 words, as a user of the product would ask a colleague. One asks how it behaves, the other what it prevents or why it went wrong. No name from the code.

### Step 4: Check that nothing is missed
Call MCP tool: `code_graph_concept_list`
Parameters: path (the folder), gaps `files`, skip_areas `["tests"]` for product code; for a folder of tests or test helpers, a second call without it
Wait for: the files no concept is anchored in. Each that Step 2 does not leave out gets its concept (Step 3).
A file leaves this list with its first concept, whatever else it does. So for each file of more than about 300 lines, compare its concepts (`code_graph_concept_list` with its path) with what you wrote down in Step 2.
Call MCP tool: `code_search`
Parameters: query (for each entry you wrote: a question or a symptom of someone who has never read it), types `["concept"]`, or `["area"]` for an area
Wait for: the entry in the answer, `topics` or `also`. Not being first is fine; not being there is a miss, unless an entry that is there leads to the same files.
On a miss, find what kind of word the entry lacks and add that, not the query itself. Then try a new query once; the same query again proves nothing. Still a miss: leave it and go on.

### Step 5: Have another agent read them
In one project 244 of 962 concepts had to be corrected here, though their writers knew the rules above. So whatever you wrote or wrote again is read by a subagent that wrote none of it, one for about 150 concepts. Its prompt holds:
- the concepts' names, or the folder their first anchors are in;
- read the code at the anchors, and the branches and callers each claim speaks of; look first at "all", "each", "every", "only", "never" and "always";
- for each concept: true, or the wrong claim with the file and line that shows it, and the smallest change to the text that makes it true; the same for a search word or a question that claims what the code does not do;
- two concepts that tell the same thing: name the pair. They do when one request to change the code would change both texts. Compare those with the same first anchor, though several things done in one file or function are not a pair, nor are a command and the rule behind it, or a page and the read that fills it, when each can be changed alone;
- for more than a few corrections: a file with one row each, the name and the whole corrected fields, ready to write.
Then write the corrections (Step 3). Of each pair keep the one anchored where the work is done, or else the one that says more. Add what only the other says, and its anchors up to six, those where the work is done first; then remove the other. After that run the first call of Step 4 again: a file may have lost its only concept.
Only when it is one concept or two, read the code at their anchors once more yourself instead.

### Step 6: Keep them current
`tmb index --commits <range>` names what a merge or a pull made outdated, and `--new` what the commits not compared yet did (tmb-software-planning, "After a merge"). It also lists the code files those commits added that no concept covers. Update those entries and no others, and write a concept for each of those files that does something of its own (Step 3), from the final diff of those commits: `git diff <old> <new> -- <files>`, which you may still have in your context. Read one concept with `code_graph_concept_list`, by its `name`. Once all are settled, run the `--done` command the list ended with. With entries to update and no list, take the marked ones of your own area from the two calls below.
Call MCP tool: `code_graph_area_list`
Parameters: none
Wait for: the areas, the files in no area, and the areas marked broken or for review.
Call MCP tool: `code_graph_concept_list`
Parameters: limit 200, and offset for each next page
Wait for: the concepts, those marked broken among them.
- Files in no area: add them to the area that fits, or write a new one (Step 1).
- An area marked broken: fix its patterns. One marked for review has grown or shrunk by more than a quarter: check that its patterns and purpose still fit, then write it again. One that no longer fits: `code_graph_area_remove`.
- A concept whose code changed in place: hold its text, search words and questions against the diff, also when the list says it was written again since: its writer may not have seen this change. Still true: leave it. Else read its anchored code as it stands now, as another merge may have changed it too, and write it again (Step 3).
- A concept marked broken: read the code again and rewrite its body and anchors (Step 3), or remove it when the code no longer does it.
- An area or a concept with no search_terms: write it again with one.

The concepts written again here go through Step 5.

After you redraw areas:
Call MCP tool: `code_graph_edges`
Parameters: none for every pair of areas; from and to for one pair
Wait for: the calls and imports between them. A link the project's design docs forbid is a file in the wrong area, or a real break of the design: tell the user about the second.

## Examples

Example 1: a web shop with no areas or concepts
User says: "the code graph is built, fill it"
Actions:
1. `code_graph_map` → `code_graph_area_set` for `checkout` (`src/checkout`, `src/payments`), purpose "Cart, payment and order placement", search_terms "buy, purchase, basket, credit card, card declined, charged twice, empty basket, support another wallet"; then `catalog` and `admin`.
2. Reading `src/payments` gives four things: taking a payment, trying a declined card again, refunds, and the daily check against the bank.
3. `code_graph_concept_set` for each. The second: name "Declined card retry"; kind `rule`; body "A declined card is tried again after one, three and seven days, and the order waits meanwhile. A card reported stolen is never tried again. After the third time the order is cancelled and the customer told."; anchors `src/payments/retry.ts#nextTry`, `src/orders/cancel.ts#cancelUnpaid`; search_terms "payment failed, reattempt, bounced, insufficient funds, give up, how many times, charge once more, change the waiting days"; questions "What happens to my order when the bank says no?" and "Why was my order cancelled a week later?"
4. `code_graph_concept_list` with gaps `files` names `src/payments/bank-file.ts`, which writes the file for the bank: it gets a concept. `code_search` "customer had no money on the account" → the retry is in the answer.
5. A subagent that wrote none of them reads the concepts against the code: a card reported stolen is tried once more after all, when the customer asks. The body is corrected.
Result: someone who has never seen the code finds each part by its symptom.

Example 2: a flow learned while scoping
User says: "why does a refund send two emails?"
Actions: you learn that a refund runs payment, then stock, then the email → `code_graph_concept_list` with the payment handler's path shows no refund flow → `code_graph_concept_set`, anchored to the three handlers in that order → `code_search` "money back" finds it → you read the three handlers once more against the text.
Result: a later session finds the flow without reading the files.

## Troubleshooting

Error: `these patterns match no file of the base branch: <patterns>`
Cause: `code_graph_area_set` got a pattern that matches no file.
Solution: correct it from `code_graph_map` and write it again.

Error: `a concept is anchored only to code in the graph, and these are not in the base branch: <anchors>`
Cause: a wrong path or name, or code a task is still adding.
Solution: look the name up with `code_graph_find`; code not merged yet gets its concept after the merge.
