---
name: tmb-code-graph-knowledge
description: Writes the code graph's areas, the named parts of the project such as login or billing, and records concepts, the flows and rules that span files. Use when onboarding has built the code graph, when code_graph_area_list shows files in no area or an area marked broken or for review, when the Human asks to change the project's parts ("split billing out", "add an area for the admin pages"), and whenever you learn a flow or a rule that spans files. Do NOT use for scoping one task from the graph (use tmb-planning instead).
metadata:
  mcp-server: tmb
---

# The code graph's areas and concepts

An area is a logical part of the project, a named group of files by path patterns with a one-line purpose; "tests" is there from the start. An area is worth writing when a task would want to keep to it or leave it out. You write, redraw and remove the areas yourself and ask the Human nothing: the code graph gives the signal and you judge. Write them after the first index, after a task that adds or moves code, and when the session start names files in no area or an area or concept marked broken or for review.

## Instructions

### Step 1: Draw the areas
Call MCP tool: `code_graph_map`
Parameters: none
Wait for: the project's layout.
Name the project's main parts from the map and what their READMEs say they are, one row each (name, patterns, purpose). A project too small to split keeps tests alone.

### Step 2: Write them
Call MCP tool: `code_graph_area_set`
Parameters: name, purpose, include (the path patterns, from Step 1), exclude where needed; one call per area
Wait for: every file and symbol card names its areas.

### Step 3: Keep them current
Call MCP tool: `code_graph_area_list`
Parameters: none
Wait for: the areas, the files in no area, and each area marked broken or for review.
- Files in no area: add them to an area that fits (Step 2), or name a new one (Step 1).
- An area marked broken or for review: fix its patterns (Step 2).
- An area that no longer fits: Call MCP tool: `code_graph_area_remove`, Parameters: name.

### Step 4: Record a concept
When you learn a flow or a rule that spans files, look for one by that name first.
Call MCP tool: `code_graph_concept_list`
Parameters: name
Wait for: the concept, or none.
Call MCP tool: `code_graph_concept_set`
Parameters: name, kind (`flow` or `rule`), body (a few sentences), anchors (the files and symbols that carry it out, in order)
When `code_graph_concept_list` marks a concept whose code is gone, rewrite its anchors from the current code, or record it again under the design that replaced it.

## Examples

Example 1: onboarding a web shop
User says: "the code graph is built, set up the areas"
Actions:
1. `code_graph_map` → name the three areas below.
2. `code_graph_area_set` ×3.
Result:

| Area | Patterns | Purpose |
|---|---|---|
| checkout | `src/checkout`, `src/payments` | Cart, payment and order placement |
| catalog | `src/catalog`, `src/search` | Products, prices and search |
| admin | `src/admin` | Staff screens for orders and stock |

Example 2: a flow learned while scoping
User says: "why does a refund send two emails?"
Actions: you learn that a refund runs payment, then stock, then the email → `code_graph_concept_list` finds none named "refund" → `code_graph_concept_set` anchored to the three handlers in that order.
Result: a later session finds the refund flow without reading the files.

## Troubleshooting

Error: `these patterns match no file of the base branch: <patterns>`
Cause: `code_graph_area_set` got a pattern that matches no file.
Solution: correct it from `code_graph_map` and write it again.

Error: a new folder shows in no area
Cause: nobody wrote it yet.
Solution: Step 3.
