---
name: tmb-programming
description: Writes code a stranger can read, change and trust: general rather than fitted to tests, the least complexity the task needs, placed where the project's layout says, with names, comments and tests that explain it. Use whenever you write or change code for a task, from the first edit to the commit, even a one-line fix, and when a test fails in a way that might be the test's fault. Not for docs-only changes: that is the tmb-docs skill.
---

# Writing the code

Code is read far more often than it is written, by people and agents who never saw the spec. Each step below is here because skipping it makes the next reader's work harder or the change wrong.

## Steps

1. **Read before you write.** Read the code around the change and follow its naming, layout, error handling, test runner and libraries: a change that looks like its neighbours is one a reader already understands. Call `graph_find` for code that already does part of the work, and reuse it before you write a helper.
2. **Put it where it belongs.** Put new code where the spec says. When the spec is silent, put it in the folder of the functionality it serves, reached through that folder's entry file, with imports that run one way and never back up; a loose file beside unrelated ones tells the reader nothing about what belongs together.
3. **Solve the general case.** Write a solution that works for every valid input, not only the ones the tests use. Tests verify correctness; they do not define the solution, so never special-case a test's inputs, hard-code its expected output, or edit a test so it passes (Anthropic, prompting best practices).
4. **Build only what the task needs.** The right amount of complexity is the least the task needs: no extra files, layers, options or flexibility the spec did not ask for (Anthropic). Code is too complex when a reader cannot understand it quickly (Google's code review guide).
5. **Make each module deep.** Give a module a small interface that hides a lot behind it, so a caller learns little to use it (Ousterhout, A Philosophy of Software Design). Use a class only for state or for several implementations of one interface; plain functions otherwise. Split a file once it holds more than one responsibility.
6. **Name it and say why.** A name says what a thing is without its comment. A comment says why the code exists or why it takes this path, never what the next line does (Google's code review guide).
7. **Fail at the boundary.** Check input where it enters the program, and surface an error with what failed and what to do, rather than swallowing it or passing a bad value inward.
8. **Test the behaviour.** Write tests that fail when the behaviour breaks, not tests that mirror the code (Google's code review guide). When an existing test fails, decide which side is wrong before you touch either: a test that asserts behaviour the spec changed is stale, and a stale test is not a product bug.
9. **Check the callers.** Call `graph_symbol` with your task's `task_id` for each thing you changed. Success: its callers, importers and tests as your commit leaves them. Make sure each still works, and search the code for the unresolved references it counts, since it links a reference only on proof.

## Examples

Spec: "orders over $50 ship free". A test checks an order of $60.
Calls: `graph_find` "shipping cost" finds the shipping rule → change its threshold logic → `graph_symbol` on it shows the checkout page and the invoice call it.
Result: a comparison against the configured threshold that holds for $50.01 and $49.99 too, not a branch for $60; the invoice's own test still passes.

Spec: "add a CSV export to the orders report". The project already depends on a CSV library.
Calls: `graph_find` "csv" shows the library used in the customers report → the export goes in the orders report's folder, through its entry file.
Result: one function that calls the library, no new export framework, and a test that opens a value holding a comma as one cell.

## Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| A test fails and the code looks right | The test may be stale, or the spec may be wrong | Leave both as they are and report which side you think is wrong, with the evidence |
| A helper you need nearly exists | It covers a narrower case | Extend it when its callers still work (step 9); otherwise report it rather than copy it |
