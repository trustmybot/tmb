---
name: tmb-code-graph-knowledge
description: For tmb's planner: at onboarding once the code graph is built, when graph_areas shows files in no area or an area marked broken or for review, when the Human asks to change the project's areas, or when you learn a flow or a rule that spans files. How to propose and write the project's areas and record concepts, with an example proposal. Not for scoping one task from the graph: that is the tmb-planning skill.
---

# The code graph's areas and concepts

## Areas

An area is a logical part of the project, such as login, billing or the dashboard: a named group of files by path patterns, with a one-line purpose. "tests" is there from the start. An area is worth writing when a task would want to keep to it or leave it out; a folder nobody scopes by needs none.

1. **Propose them at onboarding.** Once the graph is built, read the layout with `graph_map`. Show the Human the areas you propose, one row each, and wait for the ones they keep: the areas are how they will name the parts of their project.
2. **Write the ones they keep** with `graph_area_upsert`. When it refuses a pattern that matches no file, correct the pattern from `graph_map` and write it again.
3. **Keep them current.** When `graph_areas` shows files in no area, add them to an area that fits or propose a new one. When it marks an area broken or for review, fix its patterns with `graph_area_upsert`, or remove an area that no longer fits with `graph_area_remove`. A new area or a removed one goes to the Human first, as in step 1.

An example proposal, for a web shop:

| Area | Patterns | Purpose |
|---|---|---|
| checkout | `src/checkout`, `src/payments` | Cart, payment and order placement |
| catalog | `src/catalog`, `src/search` | Products, prices and search |
| admin | `src/admin` | Staff screens for orders and stock |

## Concepts

When you learn a flow or a rule that spans files, record it with `graph_concept_upsert`, anchored to the files and symbols that carry it out in order, so later sessions find the design behind the code. Before you record one, check `graph_concepts` for one by that name to update instead. When `graph_concepts` marks a concept whose code is gone, rewrite its anchors from the current code, or record it again under the design that replaced it.
