# Writing a model per checker

Read this in Step 7. Each template models one small rule pair from a design doc; copy the one that fits Step 6's choice, then replace the states, steps and rules with the docs' own. Keep the docs' words as names: a reader matches `inReview` to the page, not `s2`.

## Contents

1. Citing the docs
2. Quint: a lifecycle
3. TLA+ for TLC: many actors at once
4. Alloy 6: who may do what
5. Turning a trace into a story

## 1. Citing the docs

Every rule in a model has a comment above it with its source, so Step 17 can find the model when the page changes:

```
// rule: docs/tasks.md#states "A done task never changes again." (decision on issue "Who closes a task", 2026-03-01)
```

One model per topic, named for it: `task-lifecycle.qnt`, `permissions.als`. A rule no page states does not go in a model; it is a gap, and a question for the user.

## 2. Quint: a lifecycle

```quint
module taskLifecycle {
  type State = Open | InReview | Done | Abandoned
  type Actor = Planner | User
  var state: State
  var lastActor: Actor

  action init = all { state' = Open, lastActor' = Planner }
  action submit = all { state == Open, state' = InReview, lastActor' = Planner }
  action pass = all { state == InReview, state' = Done, lastActor' = Planner }
  // rule: docs/tasks.md#abandon "The user may abandon a task at any point."
  action abandon(a) = all { state != Done, state' = Abandoned, lastActor' = a }
  action step = any { submit, pass, nondet a = oneOf(Set(Planner, User)) abandon(a) }

  // rule: docs/roles.md#tasks "Only the planner abandons a task."
  val onlyPlannerAbandons = state == Abandoned implies lastActor == Planner
}
```

Run `npx quint run task-lifecycle.qnt --invariant=onlyPlannerAbandons`, then `quint verify` with the same invariant. Here both report a violation: the two pages disagree.

To ask whether a state can be reached at all, give the negation as the invariant, such as `val neverDone = state != Done`: a violation gives a run that reaches it. If a bounded search finds no violation, report the model and the explored bound. A simulation with no violation reports only what its sampled runs observed. Claim unreachability only if the check establishes it for all executions of the stated model.

## 3. TLA+ for TLC: many actors at once

```tla
---- MODULE Workers ----
EXTENDS Naturals, FiniteSets
CONSTANT Workers
VARIABLE holder
\* rule: docs/workers.md#locks "One worker at a time holds a task."
Init == holder = {}
Take(w) == holder = {} /\ holder' = {w}
Release(w) == w \in holder /\ holder' = {}
Next == \E w \in Workers : Take(w) \/ Release(w)
Spec == Init /\ [][Next]_holder /\ WF_holder(Next)
OneHolder == Cardinality(holder) <= 1
\* rule: docs/workers.md#locks "A taken task is always released."
Released == holder # {} ~> holder = {}
====
```

`Workers.cfg`:

```
SPECIFICATION Spec
CONSTANT Workers = {w1, w2}
INVARIANT OneHolder
PROPERTY Released
```

A liveness property (`~>`, `<>`) needs a fairness condition such as `WF_`, or TLC reports a run that stalls forever.

## 4. Alloy 6: who may do what

```alloy
abstract sig Role {}
one sig User, Planner, Worker extends Role {}
abstract sig Action {}
one sig AbandonTask, WaiveReview extends Action {}
sig Grant { role: one Role, action: one Action }

// rule: docs/roles.md#tasks "Only the planner abandons a task."
fact OnlyPlannerAbandons { all g: Grant | g.action = AbandonTask implies g.role = Planner }

// rule: docs/tasks.md#abandon "The user may abandon a task at any point."
pred UserAbandons { some g: Grant | g.role = User and g.action = AbandonTask }
run UserAbandons for 3

// rule: docs/roles.md#review "Only the user waives a review."
assert OnlyUserWaives { all g: Grant | g.action = WaiveReview implies g.role = User }
check OnlyUserWaives for 3
```

`run UserAbandons` ends `UNSAT`: no instance lets the user abandon a task, so the two pages cannot both hold. `check OnlyUserWaives` ends `SAT` here, a counterexample: no fact stops another role from waiving, a gap.

## 5. Turning a trace into a story

A trace is a list of states. Write one line per step, in the docs' words:

| Trace | Story |
|---|---|
| `state: Open` | Given an open task. |
| `state: InReview, lastActor: Planner` | When the planner sends it to review, |
| `state: Abandoned, lastActor: User` | and the user abandons it, |
| invariant `onlyPlannerAbandons` broken | then the user has done what roles.md gives the planner alone. |

Then quote the two lines that disagree, each with its page, and ask which one holds.
