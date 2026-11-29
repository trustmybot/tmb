---
name: tmb-code-graph-knowledge
description: Writes the code graph's areas, the named parts of the project such as login or billing, and records concepts, the flows and rules that span files. Use at onboarding once the code graph is built, when graph_areas shows files in no area or an area marked broken or for review, when the Human asks to change the project's parts ("split billing out", "add an area for the admin pages"), and whenever you learn a flow or a rule that spans files. Not for scoping one task from the graph: that is the tmb-planning skill.
---

# The code graph's areas and concepts

An area is a logical part of the project, a named group of files by path patterns with a one-line purpose; "tests" is there from the start. An area is worth writing when a task would want to keep to it or leave it out. The areas are how the Human names the parts of their project, so a new or removed area goes to them first.

## Steps

1. **Propose areas.** Call `graph_map`. Success: the project's layout. Show the Human the areas you propose, one row each, and wait for the ones they keep.
2. **Write the ones they keep.** Call `graph_area_upsert` for each. Success: every file and symbol card names its areas.
3. **Keep them current.** Call `graph_areas`. For files in no area, add them to an area that fits or propose a new one (step 1). For an area marked broken or for review, fix its patterns with `graph_area_upsert`, or remove one that no longer fits with `graph_area_remove` after the Human's yes.
4. **Record a concept.** When you learn a flow or a rule that spans files, call `graph_concepts` for one by that name first, then `graph_concept_upsert`, anchored to the files and symbols that carry it out in order. When `graph_concepts` marks a concept whose code is gone, rewrite its anchors from the current code, or record it again under the design that replaced it.

## Examples

At onboarding of a web shop.
Calls: `graph_map` → this proposal → the Human keeps all three → `graph_area_upsert` ×3.
Result:

| Area | Patterns | Purpose |
|---|---|---|
| checkout | `src/checkout`, `src/payments` | Cart, payment and order placement |
| catalog | `src/catalog`, `src/search` | Products, prices and search |
| admin | `src/admin` | Staff screens for orders and stock |

While scoping, you learn that a refund always runs payment, then stock, then the email.
Calls: `graph_concepts` finds none named "refund" → `graph_concept_upsert` anchored to the three handlers in that order.
Result: a later session finds the refund flow without reading the files.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `graph_area_upsert` refuses a pattern | It matches no file | Correct it from `graph_map` and write it again |
| A new folder shows in no area | Nobody wrote it yet | Step 3 |
