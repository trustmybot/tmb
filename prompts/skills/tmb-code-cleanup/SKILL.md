---
name: tmb-code-cleanup
description: Finds code a project can remove or merge, and keeps its code and tests inside well-drawn modules, from the code graph - code nothing reaches, code only tests reach, copied helpers, and tests that load another module. Use when the user says "slim the codebase", "find dead code", "what can we delete", "remove duplicates", "the repo is bloated", "reorganize the tests by module" or "does any module break its boundary". Covers classing each candidate by what reaches it, the checks that rule out a false positive, removing a node together with its tests, one area per module and per module's tests, and handing the confirmed list to planning. Do NOT use for scoping or starting the change itself (use tmb-software-planning instead), for writing areas or concepts (use tmb-code-graph-knowledge instead) or for reviewing a finished branch (use tmb-code-review instead).
metadata:
  mcp-server: tmb
---

# Keeping a codebase small and its modules clean

The code graph lists candidates; it does not prove them. Its raw lists are mostly noise (a function passed as a value has no call edge), so every candidate is classed by what reaches it, confirmed by a text search, and checked against the project's design before it is removed. You produce a confirmed list and hand it to tmb-software-planning; you change no code here.

## Instructions

Copy the list of the phase you run into your working notes and tick each item as you finish it. An item you could not finish goes in your report, with why.

```markdown
What can go (Phase 1)
- [ ] Every page of both lists read (Step 1), each candidate classed (Step 2), its chain followed (Step 3)
- [ ] Each candidate confirmed outside the graph (Step 4) and against the design (Step 5)
- [ ] Each wrong row recorded (Step 6), the list handed over (Step 7)

Modules (Phase 2)
- [ ] Each module has a code area and a tests area (Step 8)
- [ ] Each crossing import judged by its line (Step 9), the rule made a check (Step 10)
- [ ] The tests of each move run (Step 11)
```

### Phase 1: Find what can go

#### Step 1: List the candidates
Call MCP tool: `code_graph_dead`
Parameters: category `unused`, skip_areas `["tests"]`, limit 200; then again with category `test-only`
Wait for: the rows of each list and its totals. A long answer is cut: page with offset until the totals are covered.
Call MCP tool: `code_graph_duplicates`
Parameters: by `name`, kind `function`, skip_areas `["tests"]`
Wait for: the groups of functions that share a short name across files.

#### Step 2: Class each candidate by what reaches it
Call MCP tool: `code_graph_symbol`
Parameters: name (the candidate), path (its file, when the name is shared)
Wait for: its callers, importers and tests.

| What reaches it | Class | How often it held | What goes |
|---|---|---|---|
| Nothing: no caller, importer, reference or test | No edge | Most, once Step 4 agrees | The node, and imports only it used |
| Only an index file that re-exports it | Re-export only | Most | The node and every re-export |
| Only test files | Test-only | About 4 in 10 | The node and its tests, after Step 5 |
| Only a node already on the list | Dies with its user | Most | Both, in one change |
| Same body in several files | Copy | Most when the bodies match | All but one definition |

#### Step 3: Follow the chains the lists miss
The lists look one call away. A production function whose only caller is test-only appears on no list, yet goes with it.
For each test-only row, take its callees from Step 2's card, then:
Call MCP tool: `code_graph_impact`
Parameters: name (the callee), limit 20
Wait for: its callers at every depth. When every caller is on your list, the callee joins it, and you repeat for its own callees. Stop at the first caller that is not on the list.

#### Step 4: Confirm each candidate outside the graph
Run `git grep -nw <name>` over the whole repo, not only the source folder.
A pass shows the definition and its re-exports alone. Any other line, in a script, a workflow, a doc, a prompt or a string, takes the candidate off the list.
Then rule out what the graph cannot see:

| The candidate is | Why it is in use |
|---|---|
| Passed as a value, such as `.filter(isDrawn)` | No call edge is drawn |
| A key of an object, or a method called through an interface | Called by a name the graph cannot prove |
| One of several functions that share a name but not a body | They are not copies: read the bodies |
| Required by a lint or a check, such as a line every test file must hold | Removing it fails the check |
| A package the lockfile keeps for another package | It leaves the manifest, not the lockfile |

For a copy, read each body: merge only bodies that give the same result for every input, into the lowest module every user may import.

#### Step 5: Check the candidate against the design
Step 2's card names the concepts that anchor the candidate, in its `concepts` field. A search of concepts by the candidate's name does not: it matches a concept's name and body, never its anchors.
For each concept on the card:
Call MCP tool: `code_graph_concept_list`
Parameters: name (the concept, from Step 2's card)
Wait for: its body, its anchors in order and whether each still exists.
- A candidate a concept anchors is designed and not yet wired, or superseded. Never decide which: list it for the user.
- A concept that anchors one path while a parallel path is test-only points at the superseded one. List it for the user too.
- A file in no area that nothing imports may be run by a workflow or a script: Step 4 decides.

#### Step 6: Report what the graph got wrong
For each row Step 4 or Step 5 took off the list:
Call MCP tool: `code_graph_feedback`
Parameters: lookup (`code_graph_dead` or `code_graph_duplicates`), query (what you asked), detail (the row, and the line that uses it)
Wait for: the report recorded. Ten rows with one cause make one report.

#### Step 7: Hand the list over
Group the confirmed candidates by class, surest first, with the lines each removes. Give the user the list, and apart from it the ones only they can rule on (Step 5).
Then follow tmb-software-planning: one issue and one branch per group, with the tests of the touched modules as its checks. Never prune tests by coverage overlap: line coverage cannot show that a test is redundant.

### Phase 2: Keep code and tests inside their modules

#### Step 8: Give each module two areas
Call MCP tool: `code_graph_area_list`
Parameters: unplaced 50
Wait for: the areas and the files in no area.
A module rule needs one area for each module's code and one for its tests; one area holding both gives one number for both. Write the missing ones with the tmb-code-graph-knowledge skill, then place the unplaced files or name them as candidates for Phase 1.

#### Step 9: List what crosses a boundary
Call MCP tool: `code_graph_edges`
Parameters: from (a module's tests area), to (another module's area), kind `import`
Wait for: the file pairs, each with its count and sample edges.
Judge each pair by reading the import line: an import of types alone breaks no rule, and the graph does not mark it. In one reorganization 224 of 230 such imports were type-only. What is left is a test that loads another module's code: move the test to the module it exercises, or load through that module's entry file.

#### Step 10: Make the rule a check
A rule only prose guards drifts back. Put the project's boundary lint, where it has one, in the checks of every task that moves a file, and name it in the issue. With no such lint, say so to the user and propose one as its own issue.

#### Step 11: Pick the tests a move needs
Call MCP tool: `code_graph_tests_for`
Parameters: names (the files or symbols that moved)
Wait for: the tests that reach them, nearest first.
Run those under the moved module's own tests folder; a long list from other modules is the sign the boundary is still crossed (Step 9).

## Examples

Example 1: a slimming pass
User says: "the repo feels bloated, what can we delete?"
Actions:
1. `code_graph_dead` lists 292 unused and 42 test-only rows; `code_graph_duplicates` shows `isObject` in nine files.
2. `code_graph_symbol` and `git grep` leave 11 exports with no edge, 6 reached only through an index file, and one helper copied nine times with one body.
3. `code_graph_impact` adds a pricing function whose only caller is a test-only wrapper; its `code_graph_symbol` card names a concept that anchors it, so it goes to the user.
Result: three groups for tmb-software-planning (dead exports, re-exports, one shared helper) and one question for the user.

Example 2: tests that reach across modules
User says: "reorganize the tests by module"
Actions: `code_graph_area_list` shows one area per module holding code and tests → the tests get their own areas → `code_graph_edges` from the cli tests to the engine lists 230 imports → reading them leaves 6 that load code → the boundary lint goes into each task's checks.
Result: six tests to move, and a check that fails the next time one crosses.

Example 3: a candidate that is in use
User says: "this handler shows as unused, delete it"
Actions: `code_graph_symbol` shows no caller → `git grep` finds it as a value in a route table.
Result: it stays, and `code_graph_feedback` records the miss.

## Troubleshooting

Error: `code_graph_edges` answers that no areas are declared
Cause: the project has only the built-in tests area.
Solution: Step 8.

Error: an answer ends before its totals are covered
Cause: long answers are cut by size, not by `limit`.
Solution: narrow with `area`, `kind` or `category`, or page with `offset`.

Error: a removal passes the type check and a workflow fails later
Cause: a script or a workflow named the file, and Step 4 searched the source folder only.
Solution: search the whole repo, then put the file back in a fix task (tmb-software-planning).
