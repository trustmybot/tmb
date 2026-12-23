## The claim registry

How to write `claims.json` so that the review tests the paper, not the registry. For the paper's author, and for Step 2 when the Human asks for a draft.

### The format


`claims.json` is one JSON object with five lists, a `norms` object and an optional `terms` list. Every entry has an `id` unique across the whole registry.

Its top-level `version` names the registry format, the integer `1` or `2`. A registry without it reads as version 1; any other value is a structural finding that names the versions the tools read. Every field below reads at either version. `summary.json` and `verdicts.json` name the version read.

| List | Entry |
|---|---|
| `claims` | `kind` (`finding` or `recommendation`), `scope` (the qualifier, such as "on the small workload"), `parents` (the claims it is a sub-claim of), `evidence` (ids), and a `predicate`; optional `argument`, `context` and `defeaters` (ids), `scopeWords` (words each of its tagged sentences must hold), `unchecked` (the numbers its tagged sentences write that need no check against the data: `text`, the number as written, and `reason`, why, each non-blank), `confirmed` (a person's confirmations of its tagged sentences: `sentence`, the text as written, `by` and `on`, an ISO date, each non-blank), on a comparison `varies` (the factor columns it is about) and `controlledBy` (entries of `factor` and `answeredBy` or `decision`, answering a factor that also differs), and `analysis` (the id of the plan's analysis it reports) and `planned` (true or false, whether the plan held it) |
| `evidence` | A `query` over a CSV file: `file`, `where` (column to value), `column`, `aggregate` (value, count, count_distinct, sum, mean, min or max); or a `query` over a JSON file: `file` and `path`, dotted keys to one number or ISO date, a list position written as a whole number (`runs.0.recall`); or a `derive` in place of a query: `op` (ratio, difference, share or sum) and `of` (evidence ids, in order; ratio and difference take two, share is the first over the sum of all). And a `label`, the words the paper writes beside the value, which an operand of a claim tagged on a sentence needs. A value is a number or an ISO date (YYYY-MM-DD, or a date-time compared by instant, UTC when it names no zone); min and max take dates, count_distinct counts the column's distinct non-blank values |
| `arguments` | The method and the test behind a claim |
| `context` | Assumptions and cited backing |
| `defeaters` | A reason a claim could be false. It is answered by `answeredBy`, the id of a registered claim that is accepted in the run (supported, with every defeater on it and beneath it answered, every sentence verified and no number written wrong), or by a `decision`: `by` (who accepted it), `on` (an ISO date such as 2026-12-13) and `text` (why), each non-blank. An `answer` with text alone is a response: the report shows it, and the defeater stays open. `raisedBy` says who raised it: `"author"` (the default when absent) or `"agent"`, a doubt the reviewing agent raised where code has no general rule, such as an ambiguous referent; any other value is a registry defect. Both propagate alike; the report lists the agent's apart from code's findings |

A predicate is an operator over evidence ids:

| `op` | Operands | Holds when |
|---|---|---|
| `equals` | Two | They are equal, at the precision the sentence writes them to (a whole number written for a fraction between -1 and 1 sets no precision); optional `tolerance`. Two dates: the same instant, or within `tolerance` whole days |
| `less_than`, `greater_than` | Two | The first is below, or above, the second |
| `lowest_of`, `highest_of` | Two or more, the subject first; optional `ties` and `over` | The subject is strictly below, or above, every other; with `ties` `allow`, equal counts too (`fail`, the default, refuses it) |
| `within` | One, with `lower` and `upper` | The value lies between the bounds |
| `changes_by_at_most` | Two, with `threshold` and `reason` | They differ by no more than the threshold; two dates by no more than that many whole days |
| `before`, `after` | Two dates | The first is earlier, or later, than the second |
| `equivalent_within` | Two, the lower and the upper bound of a difference's interval, with `margin` and `reason` | Both bounds lie inside minus and plus the margin, edges included; else it is refuted |
| `for_all` | None of its own: a `predicate` of any other operator, and `over` | The inner predicate holds in every group of `over` |

`over` is an object with `column`, and optionally `file`, a CSV file (the subject's own file when left out), and `where`, column to value. Its groups are the distinct non-blank values of the column in the rows `where` selects. The predicate is decided once per group, each operand's query, and each query a derived operand rests on, narrowed to that group's value; it is supported only when it holds in every group, refuted naming each group where it fails, and untested naming each group where an operand has no rows or does not resolve. An operand that reads a JSON file or already filters the column leaves the claim untested. `lowest_of` and `highest_of` take `over` themselves; `for_all` needs it. A `lowest_of` or `highest_of` with no `over` is counted in the coverage under `superlativesWithoutOver`: a comparison set nobody derived from the data.

```json
{ "op": "lowest_of", "operands": ["latency-alpha", "latency-beta", "latency-gamma"],
  "ties": "allow", "over": { "column": "workload" } }
{ "op": "for_all", "over": { "column": "site", "file": "data/latency.csv", "where": { "run": "final" } },
  "predicate": { "op": "less_than", "operands": ["latency-alpha", "latency-beta"] } }
{ "op": "equivalent_within", "operands": ["diff-lower", "diff-upper"],
  "margin": 0.1, "reason": "the Human, 2026-12-01: a difference under 0.1 s changes no user's choice" }
```

Dates go only to `before`, `after`, `equals` and `changes_by_at_most`; `equivalent_within` whose lower bound is above its upper is untested; a predicate mixing a date with a number is untested with the reason. An entry whose JSON path resolves to nothing, or a derivation over an unresolved or non-numeric part, a zero divisor or a cycle, is unresolved, and its claims untested.

The `norms` object holds the settings the norm rules check against: `venue` (`abstract_word_limit`, `anonymous`, `author_names`), `hypotheses` (id and label), `deviations` (id, text and reason), `internal_codes` (regular expressions), `artifact_hosts`, `release_tag_pattern`, `factors`, `bibliography`, `analyses` and `artifacts`. A setting left out skips its rule, and the report lists it as skipped.

`norms.factors` declares the study's design: `file` (a CSV file), `key` (the column naming a condition) and `columns` (its factor columns). A comparison claim (`less_than`, `greater_than`, `lowest_of`, `highest_of`, `equals`, `changes_by_at_most`, `before`, `after`) takes each operand's condition from its query's `where` value for the key, a derived operand's from its parts when they agree. Every factor column whose values differ between the operands and that `varies` does not name is the finding `uncontrolled_comparison`; it blocks acceptance like an open defeater until `controlledBy` answers that factor with an accepted claim or a decision, by the defeater's rules. A `varies` naming no factor column, a malformed `controlledBy`, or a condition missing from the query or the factors file leaves the claim untested.

`terms` lists defined terms: `id`, `words` (phrases, matched as whole words with case ignored, the longest first), `file` (a CSV file) and `where` (the filter that defines the term). Evidence querying that file whose `label`, or the clause of a tagged sentence its number is written in, holds a term word must hold every pair of the term's `where` in its own; otherwise it is the finding `term_filter_mismatch`. A wider sense used on purpose is a second term with longer words.

```json
{
  "norms": { "factors": { "file": "data/design.csv", "key": "arm", "columns": ["dose", "clinic"] } },
  "claims": [
    { "id": "high-dose-better", "kind": "finding", "scope": "in the trial", "parents": [],
      "evidence": ["score-high", "score-low"], "varies": ["dose"],
      "controlledBy": [{ "factor": "clinic", "decision": { "by": "the Human", "on": "2026-12-01", "text": "both clinics ran one protocol" } }],
      "predicate": { "op": "greater_than", "operands": ["score-high", "score-low"] } }
  ],
  "terms": [
    { "id": "dropout", "words": ["dropout", "dropouts"], "file": "data/visits.csv", "where": { "left_before_week": "4" } },
    { "id": "any-dropout", "words": ["any dropout"], "file": "data/visits.csv", "where": { "exited": "yes" } }
  ]
}
```

Here the two arms differ in dose and clinic; dose is what the claim varies and the Human's decision answers clinic, so the claim can be accepted. Evidence labelled "dropouts" must filter `data/visits.csv` by `left_before_week` = 4; one labelled "any dropout" is held to the second term, whose longer phrase wins, not to dropout.

`bibliography` declares the paper's own identity, so the reference list can be checked against it: `title` (required), `authors` and `identifiers` (the paper's own DOI or arXiv id), `checks` (any of `self_entry`, `duplicate_entry`, `uncited_entry`, `missing_field`; all when left out) and `required_fields` (any of `authors`, `title`, `year`, `doi`, `url`; `title` and `year` when left out). Titles are compared lower-cased, with punctuation dropped and spaces collapsed. With made-up names:

```json
"norms": { "bibliography": { "title": "Alpha and Beta on Small Workloads", "authors": ["Rivera"],
                             "identifiers": ["arXiv:2601.01234"], "required_fields": ["title", "year", "doi"] } }
```

`norms.analyses` names in `file` the committed plan, read relative to the paper: a CSV file with an `id` column and optional `label` and `planned` columns, or a JSON list of objects with those keys (or an object with an `analyses` list). A blank `planned` means true. A claim whose own clauses, or else the nearest heading above its sentence, call its `analysis` pre-registered, planned or confirmatory when the plan does not hold it, or exploratory or post hoc when it does, is the finding `analysis_label_mismatch`; so is a `planned` the plan contradicts, a sentence holding a plan entry's `label` with a label word that disagrees, and an analysis the plan holds that no sentence names. A plan file missing or unreadable at the commit is the finding too.

`norms.artifacts` lists the paper's artifacts: `id`, `words` (the phrases naming it), `access` (`public`, `on_request`, `private` or `embargoed`), and optionally `path` (a repo path, from the repo's root, that must exist at the commit) and `release` (a git tag). A clause holding an artifact's words with an availability phrase its access does not allow, such as "publicly available" on a private artifact or "will be released" on any but an embargoed one, is the finding `availability_mismatch`, and so is a `path` missing at the commit. The artifact whose `path` is the paper itself may name a `release`: the paper at the commit must equal the paper at that tag, or the finding `source_differs_from_release` names the tag and the differing files. A `release` that is no tag of the repo is a registry defect.

```json
{
  "norms": {
    "analyses": { "file": "plan/analyses.csv" },
    "artifacts": [
      { "id": "responses", "words": ["survey responses"], "access": "public", "path": "data/responses.csv" },
      { "id": "transcripts", "words": ["interview transcripts"], "access": "private" },
      { "id": "paper", "words": ["this paper"], "access": "public", "path": "papers/survey/paper.md", "release": "v1.0" }
    ]
  },
  "claims": [
    { "id": "sleep-longer", "kind": "finding", "scope": "in the trial", "parents": [], "evidence": ["hours-new", "hours-old"],
      "analysis": "duration", "planned": true,
      "predicate": { "op": "greater_than", "operands": ["hours-new", "hours-old"] } }
  ]
}
```

With `plan/analyses.csv` holding `id,label,planned` and the row `duration,the duration test,true`, "In a pre-registered test, sleep grew longer" on `sleep-longer` passes, and "the duration test was exploratory" anywhere in the paper is a finding. "The interview transcripts are publicly available" is a finding, since their access is private.

### An entry, with made-up names

```json
{
  "claims": [
    { "id": "alpha-fastest", "kind": "finding", "scope": "on the small workload",
      "parents": ["use-alpha"], "evidence": ["latency-alpha", "latency-beta"],
      "defeaters": ["warm-cache"], "scopeWords": ["small workload"],
      "confirmed": [{ "sentence": "Alpha had the lowest latency on the small workload, 12.4 ms for Alpha.",
                      "by": "the Human", "on": "2026-12-01" }],
      "predicate": { "op": "lowest_of", "operands": ["latency-alpha", "latency-beta"] } },
    { "id": "use-alpha", "kind": "recommendation", "scope": "for small workloads",
      "parents": [], "evidence": ["cost-alpha", "cost-beta"],
      "defeaters": ["slow-alpha", "price-list"],
      "predicate": { "op": "less_than", "operands": ["cost-alpha", "cost-beta"] } }
  ],
  "evidence": [
    { "id": "latency-alpha", "label": "Alpha",
      "query": { "file": "data/latency.csv", "where": { "system": "alpha", "workload": "small" }, "column": "ms", "aggregate": "mean" } },
    { "id": "latency-beta", "label": "Beta",
      "query": { "file": "data/latency.csv", "where": { "system": "beta", "workload": "small" }, "column": "ms", "aggregate": "mean" } },
    { "id": "cost-alpha", "label": "Alpha",
      "query": { "file": "data/cost.csv", "where": { "system": "alpha" }, "column": "usd", "aggregate": "value" } },
    { "id": "cost-beta", "label": "Beta",
      "query": { "file": "data/cost.csv", "where": { "system": "beta" }, "column": "usd", "aggregate": "value" } }
  ],
  "arguments": [], "context": [],
  "defeaters": [
    { "id": "warm-cache", "text": "Alpha ran second, on a warm cache", "answer": "" },
    { "id": "slow-alpha", "text": "The cheaper system may be too slow to use",
      "answeredBy": "alpha-fastest" },
    { "id": "price-list", "text": "The prices are list prices, not paid ones",
      "decision": { "by": "the Human", "on": "2026-12-01", "text": "list prices are what a reader pays" } }
  ],
  "norms": { "venue": { "abstract_word_limit": 250 } }
}
```

Here the finding is a sub-claim of the recommendation, so the recommendation fails its rule when the finding is refuted or untested; and the finding is supported but not accepted until someone answers the warm-cache defeater. On the recommendation, the slow-alpha defeater is answered only once the finding it names is accepted, and the price-list defeater is answered by the Human's decision; the recommendation still rests on the finding, so it is accepted only once warm-cache is answered too. A claim never answers a defeater on itself or on a claim it rests on.

A sentence is tagged with a claim by a comment at its end: `<!-- claim: id -->` in a Markdown paper, `% claim: id` in a LaTeX paper, where a tag alone on a line tags the sentence on the line before. In a LaTeX paper a sentence's text is as the reader reduces it, macros to their text, as the report shows it; a `confirmed` entry holds that text.

Each tagged sentence has a status. It is verified when its claim's `confirmed` holds its text, equal after trimming and collapsing whitespace; any edit makes the confirmation lapse, and the run reports it as stale. Unconfirmed, it is a mismatch when it holds a negation word, lacks the subject's label (the first operand of `lowest_of`, `highest_of`, `less_than` and `greater_than`), names another operand's label before the claim word while the subject's comes after, or lacks one of the claim's `scopeWords`; else it is unverified. A claim is accepted only when every sentence on it and beneath it is verified. Here the finding's sentence is confirmed; the recommendation's sentence is not, so the recommendation waits for a person's confirmation. Only the person writes a confirmation, never the agent on their behalf.

### Rules that make the registry test the paper

| Rule | Why | Example |
|---|---|---|
| Write the claim from the data and the plan, then tag the sentence | A registry copied from the prose agrees with the prose by construction | "Alpha is lowest" becomes lowest of over all the systems the data holds, not only the two the sentence names |
| Give every stated value a `label`, the exact words the sentence writes in the number's clause | A written number is compared with the data only through a label | "12.4 ms for Alpha" checks 12.4 against `latency-alpha` because its label is "Alpha" |
| Do not restate a number as bounds | `within` 12.4 and 12.4 would pass while the data stands, whatever the sentence says, so it is refused as `invalid_predicate` and the claim is untested | For a sentence that only states a value, bound it by what is known from outside the paper, such as a rate within 0 and 1 or a pre-registered limit, and let the label check the number |
| Compare over the whole set the words claim | "Lowest", "every" and "no other" speak of all members, and a value pooled over groups can hide a group where it fails | "Lowest of the five" names all five as operands, the subject first; "lowest at every site" adds `over` with the site column |
| Word no difference only on an interval inside a margin | A difference not found is not shown absent (absence_not_equivalence) | "The doses did not differ" rests on `equivalent_within` over the interval's bounds, or on `changes_by_at_most` |
| Write the scope the sentence gives, and filter the query by it | A number from the wrong run, metric or workload is the commonest wrong number | Scope "on the small workload" and `where` `workload: small` |
| Make each research question's finding a sub-claim of the claim it serves, through `parents` | Verdicts only flow up edges that exist | The paper's main claim is untested when a finding under it is refuted |
| Register each recommendation as a `recommendation`, and name it in the `parents` of each finding it rests on | The rule that no recommendation rests on a refuted or untested claim reads these edges | "Use Alpha for small workloads" rests on `alpha-fastest` |
| Register each threat to validity the paper names as a defeater on the claims it threatens | Accepted means supported with every defeater answered | Answer it with `answeredBy`, a claim registered for the paper's own answer, or leave the `decision` to the Human; text alone in `answer` is a response that keeps it open |
| Take a threshold only from the Human, with their reason | "Little change" is a decision, and the paper's own bound is the paper's claim | `threshold` 2, `reason` "the Human, 2026-12-01: two patches of 39 is within run-to-run noise" |
| One claim to a tagged sentence where the prose allows, else a tag at the end of each clause | The word and number checks read a clause against the claims tagged on it; a tag at the end of a sentence binds to every clause before it | "Alpha was lowest <!-- claim: a -->; Beta was cheapest. <!-- claim: b -->" |
| Query the released data files | A table flattened for the review adds a script nobody reviews | When only a flattened table can be queried, commit the script that makes it and name it in the report |

### Edge cases

- A label is matched as written, whole words, in the number's own clause; a clause ends at a comma, semicolon, colon or bracket. A number followed by "for", "of", "in", "on", "at", "by" or "with" and then a label takes that label. In a "respectively" sentence the numbers take the labels in order.
- One evidence entry has one label. Where two sentences name the same value by different words, write a second evidence entry with the same query and the other label.
- Every number of a tagged sentence must state a labelled operand of the claims of its clause, or be listed in one of their `unchecked` lists, else it is `unbound_number`. List a sample size or a year there with the reason it needs no check, written as the sentence writes it ("1,710", not "1710"). Citations, table, figure and section numbers are not counted.
- A date beside a date operand's label (2026-03-04, March 4, March 4, 2026 or 4 March) is checked at the precision written; a written date is not a number of the sentence, and a date with no label in its clause, or one listed in `unchecked`, is not checked.
- An interval or a p value is evidence only when a committed CSV or JSON file holds it: the query reads it, and does not compute it. A ratio, a difference, a share or a sum of registered values is a `derive`.
- A tagged clause that says "no difference", "did not differ", "no effect", "no gain", "equivalent" or "as good as", with no `equivalent_within` or `changes_by_at_most` claim tagged on it, is the norm finding `reporting_standard.absence_not_equivalence`. "No more than" stays a bound.
- "All", "every", "each" and "none" map to `for_all`; they agree with a `for_all`, a predicate with `over`, and a `lowest_of` or `highest_of`.
- A claim with no predicate is untested, so a recommendation needs one too: the condition it states, such as the cheaper setting costing less.
