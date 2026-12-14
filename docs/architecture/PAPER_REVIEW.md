# Paper review

How tmb checks a research paper's logic with code: the paper as an argument graph, the three layers that check it, the part left to judgment, and what the method cannot find. Read it before building the paper review or changing what it decides.

**Built:** the structural, norm and semantic layers, evidence from CSV and JSON files, derived evidence and dates ([section 10.8](#108-dates-and-their-order-are-evidence) and [10.11](#1011-evidence-reads-the-released-data-and-words-match-by-phrase)), registry format version 2, the word table by phrase and clause, the binding of every number in a tagged sentence ([section 10.9](#109-every-number-in-a-tagged-sentence-is-bound)), comparisons held to the factors they name and defined terms held to their data filter ([section 10.1](#101-a-comparison-differs-only-in-the-factor-it-names) and [10.4](#104-a-defined-term-fixes-the-data-filter-of-its-numbers)), the bibliography checked against the paper and data pointers resolved at the commit ([section 10.6](#106-the-bibliography-is-consistent-with-the-paper) and [10.7](#107-a-data-pointers-file-and-key-exist)), dependency propagation, the two tools that run them at one commit (one scans, one evaluates), the review report, the per-claim fingerprints that list the claims changed since an earlier run, and the tmb-paper-review skill.

**Planned:** everything marked Planned below. In short: LaTeX source, recomputed statistics, numbers generated from the evidence, a registry checked for bounds copied from the prose, the other checks on the paper's reasoning of section 10, a paper's own check calling the tools on every change, and skipping the work for claims that have not changed.

```mermaid
graph TD
    A["Paper"] --> B["Document parser"]
    B --> C["Claim extraction:<br/>code, from claim tags and the registry"]
    C --> D[("Argument graph")]
    D --> E["Claim analysis"]
    D --> F["Evidence analysis"]
    D --> G["Assumption analysis"]
    D --> H["Consistency analysis"]
    E --> I["Verification results"]
    F --> I
    G --> I
    H --> I
    I --> J["Dependency propagation"]
    J --> D
    J --> K["Review report"]
```

The argument graph sits at the centre. Each run writes it to the run's out folder with a fingerprint per claim, so a later run lists the claims changed, added or removed since; every claim is still evaluated on every run, and re-checking only the claims a change touches is Planned. The three layers below are parts of this chart: the structural layer is the parser and the extraction, the norm layer is the consistency and assumption analyses, and the semantic layer is the claim and evidence analyses. Dependency propagation carries each verdict up the graph ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data)); the norm layer's rules over verdicts then run on the propagated verdicts, before the review report.

The order of the steps, from the Human's ask to the decisions written back, is [flow 6.1](../flows/FLOWS.md#61-paper-review).

## 1. Code decides every verdict

A program gives each registered claim its verdict from the committed data, as a test suite decides on code. No language model is part of any verdict, so the same commit always gets the same answer.

A verdict is about the registry's claim, not about the sentence. "Supported" means the claim's predicate holds on the data. Three checks tie the sentence to that claim: its claim words against the operators of the claims tagged on their clause, each number written beside an operand's label against that operand's value ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data)), and every other number against the labelled operands and the `unchecked` list of its clause's claims ([section 10.9](#109-every-number-in-a-tagged-sentence-is-bound)). What no check reads is not checked ([section 8](#8-what-the-review-cannot-find)).

- **Example 1.** The abstract says a model's false-alarm rate is .68 and the data gives .71. The evidence entry for that rate carries the label the sentence uses for it, so the check fails, naming the sentence and the data it was computed from.
- **Example 2.** A results section says one model is "the lowest" and the data puts a second model below it. The check fails on the comparison, not on the number.
- **Edge case 1.** A sentence whose meaning code cannot decide is never passed or failed. It is reported as a judgment item ([section 6](#6-what-stays-judgment-is-counted-not-judged)).
- **Edge case 2.** A number whose evidence entry has no label is compared with nothing: the report lists it under "Written numbers" only when it happens to equal an operand. In Example 1 without the label, .68 passes unseen.
- **Edge case 3.** A paper's own check that calls the tools on every change and fails the build on a broken claim is Planned. Today a run is asked for.

## 2. A paper is an argument graph

A paper is a directed acyclic graph of claims, arguments and evidence, the structure of an assurance case in safety engineering: Claims, Arguments and Evidence (CAE) and Goal Structuring Notation (GSN), both mapped onto OMG's Structured Assurance Case Metamodel (SACM). Both notations descend from Toulmin's model of an argument; which arguments stand against their defeaters is formalized by Dung's (1995) argumentation frameworks.

| Node | In a paper | Example |
|---|---|---|
| Claim | A finding or recommendation, with its scope written into it | "At high effort, model A has the lowest false-alarm rate of the five" |
| Argument | Why the evidence supports the claim: the method and the test | The pre-registered comparison, Holm-corrected |
| Evidence | A query over the paper's committed data | The false-alarm rate per model and effort |
| Context | Assumptions and cited backing | The labels are valid; the sample is representative |
| Defeater | A reason the claim could be false | "The blinding check failed for one model" |

- **Example 1.** A research question's finding is a sub-claim of the paper's main claim; the main claim holds only when its sub-claims do.
- **Example 2.** One table of rates supports three claims, so the graph is a DAG, not a tree. A changed datum is followed up to every claim that rests on it.
- **Edge case 1.** A qualifier has two parts. Its scope ("at high effort") is part of the claim. Its strength (an interval, a test result) sits on the edge from evidence to claim.
- **Edge case 2.** Each claim gets one of three verdicts: supported, refuted or untested. A claim is accepted only when it is supported and each defeater on it, or on any claim beneath it through its sub-claims, is answered, as in eliminative argumentation.
- **Edge case 3.** A graph of claims and evidence alone is a list of lookups. With no sub-claims, propagation has nothing to carry; with no defeaters, accepted means the same as supported; with no recommendation claims, the rule that a recommendation rests only on supported claims checks nothing. Both registries of the first two runs were of this kind ([section 8](#8-what-the-review-cannot-find)).
- **Edge case 4.** A defeater is in one of three states. Answered: its registry entry names in `answeredBy` a registered claim that is accepted in the run (its final verdict is supported, every sentence on it and beneath it is verified, and no defeater on it or beneath it is unanswered), or it carries a `decision` with `by` (who accepted it), `on` (an ISO date) and `text` (why), each non-blank. Responded: neither, but its `answer` holds text; the text is shown and the defeater stays open, so one answered "TODO" blocks acceptance. Open: none of these. Only an answered defeater lets acceptance through; a responded or open one blocks the acceptance of the claim it sits on and of every claim that rests on that claim, at any depth: a recommendation is not accepted while the finding under it has an unanswered defeater. An `answeredBy` naming no registered claim, the claim the defeater sits on or a claim resting on it leaves the defeater unanswered, with a reason that says which. An `answeredBy` naming a claim that is not accepted leaves it responded or open, as its `answer` says, with a reason naming that claim and, in one step, why it is not accepted: its verdict, a defeater on it or beneath it that is unanswered, or a sentence that is not verified; following those reasons from claim to claim leads to the cause. A doubt about the answer thus reaches the claim it defends. Acceptance and the answered defeaters are computed together as the least fixed point, so the result does not depend on the registry's order: when answering claims form a cycle (a defeater on A answered by B, one on B or beneath it answered by A, at any length), every defeater in the cycle stays unanswered with a reason that names the cycle. A `decision` answers a defeater whatever the state of its `answeredBy` claim. A `decision` missing a field, or whose `on` is no ISO date, is a structural finding of the registry, as its other malformed entries are, and leaves the claims naming the defeater untested. An answer naming evidence is a response like any other text. The report lists each unanswered defeater under every claim it blocks, with the claim it sits on, its state and a responded one's text, and lists each answered defeater under the claim it sits on, with the claim that answers it or the decision's `by` and `on`. Code does not check who wrote a decision: the reviewing agent never writes one for the Human.

## 3. Structural formalization builds the graph

The structural layer parses the paper's source into a document graph, with no reading of meaning, and checks that its parts connect. Extraction then builds the argument graph from the claim tags and the claim registry, by code; no model reads the prose. Parsing must succeed before the argument graph exists. Once it does, the four analyses run side by side over it, so one failing check never hides another.

It reads the paper's Markdown source; LaTeX source is Planned. A Markdown copy converted from LaTeX is not the submitted text: the review holds for the copy, and the report's reader must be told so. It builds the sections, sentences, tables, figures, references, citations, every number with its format, and every claim tag. It checks:

- **Example 1.** Each reference and citation resolves, and each label is used.
- **Example 2.** Each claim tag names a node of the registry, and each registry claim appears in the text.
- **Example 3.** A sentence holding a claim marker carries a tag. Markers are fixed lists: numbers, comparatives ("lower", "most"), quantifiers ("all", "little"), statistical words ("significant") and recommendation verbs ("should").
- **Example 4.** Each data file, CSV column and JSON path an evidence query names, and each path into a file the paper writes as code, exists at the commit, or it is the finding `dead_data_key` ([section 10.7](#107-a-data-pointers-file-and-key-exist)).
- **Edge case 1.** A failed structural check once parsing has succeeded, such as a claim tag naming no registry node, is reported and stops nothing else: the claim it concerns is left out of the graph and reported untested, and the other analyses still run.
- **Edge case 2.** A number written in APA style without a leading zero, such as .93, is a number like any other. A checker that skips it misses about half of a typical paper's numbers.
- **Edge case 3.** The marker lists err on the side of flagging. Any number marks a sentence, so a sample size in Method, a year in Related Work and a count in a caption's sentence are all reported as untagged claim sentences. Markers by section are Planned.

Dead paths and wrong counts are the same checks the doc review runs, and so are retired names when the paper keeps a vocabulary of its terms; the paper review reuses the rules scan's code for them.

### Who writes the registry

The registry states what the paper claims, in a form code can test. Whoever writes it decides what is tested, so it is written by the paper's author while the paper is written, and the Human approves it. The agent that runs the review does not write the registry it then checks against.

- **Example.** The author registers "A has the lowest rate of the five" with the five rates as evidence, each labelled as the sentence names it. A later edit that changes a rate in the text fails the labelled number; a later run that changes the data fails the predicate.
- **Edge case 1.** A paper arrives with no registry. The reviewing agent may draft one so that a run is possible, but a verdict from that draft says only that the agent's reading of the paper agrees with the data. The report says the registry is a draft, and the draft goes to the author and the Human before its verdicts count.
- **Edge case 2.** A predicate whose bounds are the sentence's own number, such as within .41 and .41, tests the registry against the data and passes for as long as the data stands. It does not test the paper: the labelled number does. Refusing such bounds in code is Planned.
- **Edge case 3.** The registry names its format in a top-level `version`, the integer 1. A registry without it reads as version 1. Any other value is a structural finding of the registry, as its other top-level defects are, naming the versions the tools read; the claims are still read. `summary.json` and `verdicts.json` name the version read, null for one the tools do not read.

## 4. Norm formalization states the rules a paper must follow

The norm layer holds the rules over the document graph and the argument graph, each an obligation, a prohibition or a permission, and checks each one.

| Source | Built | Planned |
|---|---|---|
| The venue | The abstract's word limit; no author names in an anonymous submission | The page limit; the citation format |
| Reporting standards: APA 7, JARS-Quant, LLM-study guidelines | A sentence reporting a test has its p value, an effect size and an interval in it or the next sentence; a p value has no leading zero; one below .001 is written *p* < .001; the reference list holds no entry for the paper itself, no work twice, no entry never cited and no entry missing a required field ([section 10.6](#106-the-bibliography-is-consistent-with-the-paper)) | Degrees of freedom; the p value recomputed from the statistic |
| The pre-registration | Each hypothesis appears in Results with an outcome word; each deviation is stated with its reason | The reported outcome compared with the test's result in the data |
| The project's own rules | No internal codes outside links; every artifact link points at a release tag | |
| The argument graph | Every claim has evidence, directly or through its sub-claims; no recommendation rests on a refuted or untested claim; a comparison's conditions differ only in the factors it names ([section 10.1](#101-a-comparison-differs-only-in-the-factor-it-names)) | |

A rule whose setting the registry leaves out is skipped, and the report lists it as skipped.

- **Example 1.** A results paragraph reports a test with no effect size. The rule from the reporting standard fails, naming the sentence.
- **Example 2.** A pre-registered hypothesis never appears in the results. The pre-registration's rule fails.
- **Example 3.** A rule over verdicts, such as no recommendation resting on a refuted claim, runs after dependency propagation, on the same run's verdicts; every other rule runs side by side with the claim and evidence analyses.
- **Edge case 1.** Two rules conflict, such as the venue's rule and a reporting standard's on the same words. A written order of precedence decides: the venue first. Deontic logic is used only to state that order; the rules themselves are plain checks.
- **Edge case 2.** The reporting rules match fixed patterns of text, not meaning. An exact test that has no conventional effect size is still reported as missing one; such a finding is the author's to answer, in the sentence or to the Human.

## 5. Semantic formalization tests each claim against the data

The semantic layer gives each claim a meaning, a predicate over its evidence, and evaluates it on the committed data. The data is finite, so evaluation decides every predicate and no theorem prover is needed.

- **Example 1.** A claim is written in the registry in a small fixed claim language: an operator (equals, less than, greater than, lowest of, highest of, within, changes by at most, before, after, equivalent within, for all), its operands as evidence entries, its scope, and any threshold, margin, tie policy or groups ([sections 10.2 and 10.3](#102-no-difference-wording-needs-an-interval-inside-a-margin)).
- **Example 2.** A fixed table maps claim words to operators: "lowest" to lowest of, "little change" to changes by at most a threshold. A sentence whose words map to an operator that none of its claims has fails.
- **Example 3.** Planned: numbers in claim sentences are generated from the evidence, so the prose cannot drift from the data, as Quarto's inline code does for a manuscript. Built today is the check after the fact: a number written in the same clause as an operand's label must equal that operand's value at the precision it is written to.
- **Edge case 1.** What counts as "little change" is not decided by code: a person writes the threshold once in the registry, with its reason, and code applies it every time after. The threshold is the Human's decision. A bound the paper states elsewhere is the paper's own claim, not a reason.
- **Edge case 2.** Verdicts flow up the graph. A claim resting on a refuted or untested claim is untested. This holds when the claim's own predicate fails too: it is reported untested, and the first link of its reason chain holds both its own refuting reasons and the sub-claims that fail. A claim that rests on itself through its sub-claims is untested.
- **Edge case 3.** The word table matches phrases before single words: "at most", "at least", "no more than", "no fewer than", "no less than" and "up to" are bounds, which agree with every operator since their number is checked against the data, and a percentage followed by less, more, lower, higher or fewer ("20% less") is a relative change, which agrees with within, changes by at most, less than and greater than. The words inside a matched phrase are not read again alone, so "at most 1" is not highest of and the "no" of "no more than" is no negation. A word is compared only with the claims tagged on its own clause. A sentence's clauses split at semicolons, colons and a comma followed by a conjunction (and, but, or, nor, yet, so, while, whereas), outside parentheses and brackets, by one function every clause-reading check uses. A tag binds to the clause it sits in or directly follows; a clause no tag binds to takes the claims of the next clause one binds to, or of the last when none follows, so tags written at the end of a sentence bind to all of it and a sentence of one clause reads as before. The negation and subject heuristics of [section 8](#8-what-the-review-cannot-find), Edge case 3, read the claim's own clauses the same way. A comparative on a noun the claim is not about, such as "more effort" outside a phrase, is out of reach of code and still gives the finding: the author rewords it, or a person answers it.
- **Edge case 4.** Evidence is a query or a derivation. A query reads one CSV file, rows chosen by equal values, one column and one aggregate (value, count, count_distinct, sum, mean, min or max), or one JSON file and a dotted path to one value. A derivation is a ratio, a difference, a share or a sum of other evidence entries. A value is a number or an ISO date ([section 10.8](#108-dates-and-their-order-are-evidence)). An interval or a test's p value is read where a script already wrote it, and is not recomputed; recomputed statistics are Planned ([section 9](#9-related-tools)).

## 6. What stays judgment is counted, not judged

What code cannot decide is listed and counted in the report, never given a verdict.

| Item | The question |
|---|---|
| Faithfulness of free prose | Does a sentence say what its tagged claim says, beyond the word table? |
| The warrant | Was the chosen test the right test? |
| Defeater search | Have all threats to validity been considered? No method makes this complete. |

- **Example.** The report lists four sentences whose wording goes beyond their claim. The Human rewrites two and records a threshold for the other two; the next run checks them by code.
- **Edge case 1.** A model may help a person review these items, as an aid. Its answer is recorded only after the person accepts it, as a defeater or a threshold in the registry.
- **Edge case 2.** The count is large today. The first two runs listed 291 judgment items beside 54 registered claims, and 181 beside 103 ([trustmybot/tmb#744](https://github.com/trustmybot/tmb/issues/744)). Most were sentences the marker lists flag for a number alone ([section 3](#3-structural-formalization-builds-the-graph), Edge case 3), so the count measures the markers more than the paper.

## 7. A new skill drives the tools

The paper review is its own skill, tmb-paper-review, over its own tools: one scans the structural and norm layers, one evaluates the semantic layer, and one, paper_compare, compares the paper's review at two commits. It is not part of the doc review. The tools are held by the Human and the planner under their own permission, `paper.review`, which a project may grant another role ([PERMISSIONS.md](PERMISSIONS.md)); the Human, or a CI job, runs them without an agent session with `tmb paper scan`, `evaluate` and `compare`, which exit 0 when nothing blocks, 1 on blocking results and 2 on a refusal, and write a review snapshot to commit beside the paper with `tmb paper snapshot` (Edge case 6) ([reference](../reference/README.md#review-a-papers-claims)).

- **Example 1.** "Check the paper's claims" loads tmb-paper-review; "check the docs for contradictions" loads tmb-doc-review. They check different things: a paper against its data and reporting norms, design docs against the code and the Human's decisions.
- **Example 2.** Planned: a paper's own check calls the tools on every change, so a broken claim fails the build before review.
- **Edge case 1.** Planned: the writing side changes too. The tmb-research-paper skill gains the convention of writing the registry with the paper, tagging each claim, labelling each stated value and writing thresholds down. Without tags, the structural layer finds untagged claim sentences and reports them.
- **Edge case 2.** Left to its default, the out folder is `.tmb/paper-review/<the full commit id>/<the paper's repo path without its extension>/scan/` for a scan and `.../evaluate/` for an evaluation, so each paper and each tool at a commit has its own folder, and a scan leaves an evaluation's verdicts and report in place. An out folder the caller names is used as given: a scan written there after an evaluation removes that evaluation's verdicts and report. An earlier run given for comparison whose verdicts name another paper is refused before anything is written.
- **Edge case 3.** A claim's fingerprint covers its registry entry, its tagged sentences, the registry entries of its defeaters and of the evidence its predicate names as operands, the values of those operands and its sub-claims' fingerprints. When a defeater names a registered claim in `answeredBy`, the claim the defeater sits on also takes that claim's fingerprint. A defeater's changed answer, a change in the claim that answers it, or an evidence query changed to another that gives the same value, changes the fingerprint, so the list of changed claims names the claim.
- **Edge case 4.** Both tools report the registry's coverage of the paper under `coverage` in `summary.json` and in their summary, and paper_evaluate's report shows it as a section, so a review where every claim is supported still shows how thin its registry is. Each line is a count with the sorted ids it counts: the claims by kind, those with sub-claims, those naming no defeater, the defeaters, split into those answered by a decision, those naming a claim in `answeredBy` (counted unjudged, since whether that claim answers needs the verdicts), those responded to with text alone and those open, the evidence with no label, the claims tagged on no sentence and on more than one, the superlatives with no `over` ([section 10.3](#103-a-superlative-or-a-universal-claim-covers-every-group-the-data-holds)), and the thresholds to confirm: each literal bound a predicate holds, `for_all`'s inner predicate's included (`within`'s `lower` and `upper`, `changes_by_at_most`'s `threshold`, `equals`' `tolerance`, `equivalent_within`'s `margin`, and a number written as an operand of `equals`, `less_than` or `greater_than`), with its claim, since a bound typed into the registry is a person's call and not data. Only paper_evaluate, which reads the data, also lists the claims none of whose tagged sentences holds a written number that states one of the claim's operands. The coverage is read from the registry and the paper alone and changes no verdict.
- **Edge case 5.** An edit spread over a pull request's commits is audited as the difference of two argument graphs, not two reports read side by side. paper_compare evaluates the paper at `base` (at `base_paper`, when it was renamed) and at `commit`, both from git through paper_evaluate's own code, and writes only `comparison.json` and `comparison.md`, to `.../compare/<the base's full commit id>/` beside the scan and the evaluation, so two bases never share a folder. It lists the claims added, removed, changed and unchanged; for each changed claim, the parts that differ before and after: its registry fields, the tagged sentences added and removed with their status, its operands' values, its defeaters' states, its sub-claims, its own and final verdicts, its acceptance and its fingerprint; the claims whose final verdict or acceptance flipped, first in `comparison.md`; the argument graph's nodes and edges added and removed; and the findings that appeared or went away, matched by layer, type and subject. A sentence that only moved to another line is no change. A side that cannot be read is refused naming the side and the commit, before anything is written. paper_evaluate's `since` stays as it is: it lists only the claims whose fingerprint changed, from an earlier run's folder on disk.
- **Edge case 6.** The out folder lies under `.tmb/`, which git ignores, so a project that wants a pull request's own `git diff` to show how an edit changed the argument commits a review snapshot beside the paper, opt-in. paper_evaluate also writes `snapshot.json` to its out folder: a format `version`, 1 today; the paper's and the registry's repo paths; `inputs`, the git blob hash of the paper, the registry and each data file read, by repo path; the argument graph's `nodes` (id, kind and registry entry) and `edges`; and `claims`, each claim's id, own verdict, final verdict, acceptance and fingerprint. It is canonical JSON, keys and lists sorted, with one input, node, edge and claim per line, so a line diff reads as one change each, and it holds no commit id, time or out path, so the same inputs give the same bytes at any commit. `tmb paper snapshot <paper>` evaluates the paper at `--commit` and copies `snapshot.json` into the working tree as `<the paper's path without its extension>.review.json`; it never commits, and it refuses, exit 2, when the working tree's paper, registry or a data file differs from that commit's, naming them, since the snapshot would be stale once committed. It also refuses, writing nothing, when that path is a symlink, or it or a parent folder resolves outside the repo or inside its git folder, by the out folder's own check, and when a file already there does not read as a snapshot of a known version, naming it, so no other file is overwritten; an existing snapshot is replaced. When a commit holds that file, paper_scan and paper_evaluate compare its input hashes with the blobs at the commit and report one structural `stale_snapshot` finding naming the inputs that changed, or that the file is unreadable or of an unknown version; paper_evaluate also reports one when the hashes match but the claims or the graph differ, as after a change in tmb's own engine. The finding counts like any other toward `tmb paper`'s exit 1, so a CI job can require a current snapshot. A commit without the file gets no finding. The file's name and place are fixed, it is neither parsed as the paper nor counted as a data file, and paper_compare still evaluates both sides from git rather than reading an old snapshot.

## 8. What the review cannot find

The review answers one question: does each registered predicate hold on the committed data, and do the tagged sentences' words and labelled numbers agree with it? A paper can pass and still be wrong in ways that question does not reach. Checks for two of these rows are Built and for several more Planned ([section 10](#10-planned-checks-on-the-papers-reasoning)).

| What goes wrong | Why the review misses it |
|---|---|
| A tagged sentence names another subject or another scope than its claim, or negates it, such as "Beta has the lowest" or "Alpha does not have the lowest" on the claim that Alpha has | Not missed silently: the sentence's status keeps its claim from being accepted until a person confirms it (Edge case 3). Three heuristics flag the plain cases as a mismatch; a sentence they pass is unverified, so what it says is a person's call, not the code's |
| A sentence claims more than its evidence shows, such as "a large gain" from a difference that was not significant | The predicate holds; the strength of the wording is judgment. Wording of no difference, such as "the gain stopped", is the finding `absence_not_equivalence` unless an interval inside a margin backs it ([section 10.2](#102-no-difference-wording-needs-an-interval-inside-a-margin)) |
| A superlative or universal claim that holds only on data pooled over groups | Not missed when the claim names the groups in `over`; a superlative without `over` is counted in the coverage, not judged ([section 10.3](#103-a-superlative-or-a-universal-claim-covers-every-group-the-data-holds)) |
| A comparison is confounded, such as two settings that also differ in tool and date | Found when the registry declares `norms.factors` ([section 10.1](#101-a-comparison-differs-only-in-the-factor-it-names)); without it, the evidence query holds no record of what else differs, and the coverage counts the comparison as undeclared |
| A term changes meaning between sections | Found for the terms the registry lists in `terms`, as a filter their evidence lacks ([section 10.4](#104-a-defined-term-fixes-the-data-filter-of-its-numbers)); a term it does not list is bound to no definition |
| A claim about the order of events, such as rules fixed before scoring | The data holds no log of events |
| A number in an untagged sentence that no labelled evidence entry stands for | It is compared with nothing; in a tagged sentence it is the finding `unbound_number` ([section 10.9](#109-every-number-in-a-tagged-sentence-is-bound)) |
| A figure cited from another paper | Its source is not in the committed data |
| The paper cites itself as another work, lists one work twice, or points at a data file, column or key that does not exist | Not missed: the bibliography's norms ([section 10.6](#106-the-bibliography-is-consistent-with-the-paper)) and `dead_data_key` ([section 10.7](#107-a-data-pointers-file-and-key-exist)) report them. Whether a cited work says what the paper quotes it for is still out of reach |
| A claim nobody registered | The registry is the list of what is tested |

- **Example.** A manual review of the second paper listed 20 problems. The run on that paper reported 2 of them, both registered comparisons the data refuted: a "lowest" that held only when some settings were pooled, and a "little change" that one model broke. The other 18 were of the kinds above ([trustmybot/tmb#744](https://github.com/trustmybot/tmb/issues/744)).
- **Edge case 1.** A high share of supported claims is not a measure of the paper. In that run 74 of 103 predicates were bounds copied from the sentence they sat on, and no evidence entry had a label, so no written number was compared with the data.
- **Edge case 2.** The review complements a reader; it does not replace one. Its findings are exact and repeat on every change, which a reader's are not. A reader finds the kinds in the table, which it does not.
- **Edge case 3.** Each pair of a claim and a sentence tagged with it has a status. Verified: the claim's registry entry holds a confirmation of that sentence in `confirmed`, a list of objects with `sentence` (its text), `by` and `on` (an ISO date), each non-blank. A confirmation matches when the texts are equal after trimming and collapsing whitespace, so any edit to the sentence makes it lapse, and a confirmation matching no tagged sentence of its claim is reported as stale. Mismatch: the sentence is not confirmed and a heuristic fires: it holds a negation word (not, no, never, neither, nor, without, cannot, or a word ending in n't); for `lowest_of`, `highest_of`, `less_than` and `greater_than` with a labelled subject, the first operand, the subject's label is absent, or another operand's label comes before the claim word while the subject's does not; or it lacks one of the claim's `scopeWords`. The negation and subject heuristics read only the clauses the claim's tag binds to, with the word table's phrases left out ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 3); the scope words are looked for in the whole sentence. Labels and scope words match whole words, case ignored. Unverified: neither. A confirmation wins over the heuristics, since a person has read the sentence. A status changes no verdict; it gates acceptance: a supported claim is accepted only when every sentence tagged with it or with a claim beneath it is verified, so every tagged sentence starts by blocking acceptance until a person confirms it. Each mismatch is a semantic `sentence_mismatch` finding naming the claim, the line, the heuristic and the word or label. `verdicts.json` gives each claim its sentences with status and reason, the sentences beneath it that are not verified and its stale confirmations; the report lists them under the claim; the coverage counts the sentences verified, mismatched and unverified and the stale confirmations, with their claims; the judgment items name each unverified sentence as one a person must confirm. A malformed `confirmed` or `scopeWords` is a registry defect that leaves its claim untested. Who writes a confirmation is not checked by code: the agent never writes one for a person. Generating a sentence from its claim is Planned.

## 9. Related tools

Other work checks parts of what the review checks. Each is a source for a part of the review, and none is used by the code.

| Tool | What it does | What the review takes from it |
|---|---|---|
| statcheck (Nuijten et al., 2016) | Recomputes a p value from the reported test statistic and degrees of freedom | Planned: the same recomputation in the reporting rules |
| GRIM (Brown & Heathers, 2017) | Tests whether a reported mean is possible for its sample size | Planned: a granularity check on means and shares |
| PaperAnchor (Nguyen & Bagci, 2026) | Keeps a recipe beside each written number and reruns it on the raw data when the number is typed | Built: evidence read from the released CSV and JSON files and derived from other evidence. Planned: generated numbers |
| A claim-to-evidence checker (Alfaqeeh et al., 2026) | Certifies a subset of an agent-written paper's numbers at over 90% precision; about four in five unsupported numbers came from the wrong experiment, metric or run | The scope written into each claim and the `where` of each query, which pin a number to its run |

- **Example.** Language models reading a paper for errors are a weak substitute for these checks: on the SPOT benchmark of 83 papers with 91 errors, no model passed 21.1% recall or 6.1% precision (Son et al., 2025). That is the reason verdicts here come from code.
- **Edge case.** None of these tools fails when prose contradicts the numbers, such as "lowest" beside a table that says otherwise. The predicate and the word table are the review's own part.

## 10. Planned: checks on the paper's reasoning

Everything in this section is Planned except [10.1](#101-a-comparison-differs-only-in-the-factor-it-names), [10.2](#102-no-difference-wording-needs-an-interval-inside-a-margin), [10.3](#103-a-superlative-or-a-universal-claim-covers-every-group-the-data-holds), [10.4](#104-a-defined-term-fixes-the-data-filter-of-its-numbers), [10.6](#106-the-bibliography-is-consistent-with-the-paper), [10.7](#107-a-data-pointers-file-and-key-exist), [10.8](#108-dates-and-their-order-are-evidence), [10.9](#109-every-number-in-a-tagged-sentence-is-bound) and [10.11](#1011-evidence-reads-the-released-data-and-words-match-by-phrase), which are Built. Each check below is a general rule from a named outside standard, turns one row of [section 8](#8-what-the-review-cannot-find)'s table into a finding, and reads a declaration the registry makes once. They come with registry format `version` 2, which the tools read today; a version 1 registry, or one with no version, still reads, the fields added so far read at either version, and its missing declarations are counted, not failed.

A check that needs a declaration cannot run without it, so the coverage record ([section 7](#7-a-new-skill-drives-the-tools), Edge case 4) counts each missing one, with the claims it leaves unchecked. A thin registry is then visible in the report instead of passing quietly.

### 10.1 A comparison differs only in the factor it names

Built. From the standard account of confounding in internal validity (Shadish et al., 2002). The registry declares the study's design once in `norms.factors`: `file`, a CSV file, `key`, the column that names a condition, and `columns`, the columns that are its factors, such as model, tool and date. A claim that compares conditions (`less_than`, `greater_than`, `lowest_of`, `highest_of`, `equals` between two queries, `changes_by_at_most`, `before` and `after`) names in `varies` the factors it is about. Each operand's condition is its query's `where` value for the key; a derived operand's is its parts' condition when they agree. Code reads each condition's factor values from the factors file and reports, as one norm finding `uncontrolled_comparison` per claim, every factor that differs between the operands and is not in `varies`, with the differing values.

- **Example.** A claim that one dose beat another names `varies: ["dose"]`. Its two conditions also ran in different clinics, so the finding names clinic.
- **Edge case 1.** The finding is not a verdict: the comparison may still be sound. It is answered like a defeater, in the claim's `controlledBy`: entries of `factor` and either `answeredBy`, a claim that bounds the factor's effect and answers once accepted, by the same rule and fixed point as a defeater's, or a recorded `decision` (`by`, `on`, `text`). Until then the factor blocks acceptance like an open defeater, of the claim and of every claim resting on it, and stands in the claim's reason chain.
- **Edge case 2.** A comparison claim with no `varies`, or a registry with no `norms.factors`, is counted in the coverage as a comparison whose design is undeclared. With no `norms.factors` the rule is listed as skipped.
- **Edge case 3.** A `varies` naming no factor column, a malformed `controlledBy`, and an operand whose condition is missing from its query or from the factors file are registry defects that leave the claim untested with the reason. A JSON file holds no factors table.

### 10.2 No-difference wording needs an interval inside a margin

Built. From equivalence testing (Lakens, 2017) and the rule that absence of evidence is not evidence of absence (Altman & Bland, 1995). The operator `equivalent_within` takes the lower and upper bound of a difference's interval as operands and a `margin` with its `reason`; it holds when the whole interval lies inside minus and plus the margin, edges included, and is refuted otherwise. An interval whose lower bound is above its upper, a date or an unresolved operand leaves it untested with the reason; a margin with no reason is `threshold_without_reason`. The word table maps phrases of no difference ("no difference", "did not differ", "no effect", "no gain", "equivalent", "equally", "the same", "comparable", "as good as", "stopped") to `equivalent_within` and `changes_by_at_most`, matched as phrases and read by clause ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 3). A tagged clause holding such a phrase whose claims have neither operator gets the norm finding `reporting_standard.absence_not_equivalence`, naming the sentence, its line, the phrase and the claims; it is not also a `word_operator_mismatch`, and it counts toward blocking results like any finding.

- **Example.** "The two doses worked equally well" rests on a test with *p* = .40 and an interval from −.05 to .19. With a margin of .10 the claim is refuted; with no margin it is the finding.
- **Edge case 1.** The margin is a threshold like any other: a person writes it with its reason, and the coverage lists it among the thresholds to confirm.
- **Edge case 2.** "No more than" stays a bound ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 3), since it bounds a value far more often than it denies a difference.

### 10.3 A superlative or a universal claim covers every group the data holds

Built. From the scope rule of [section 2](#2-a-paper-is-an-argument-graph): a claim's scope is part of the claim. `lowest_of`, `highest_of` and the operator `for_all` take `over`: the column that names the groups, and optionally a CSV file, the subject's own file by default, and a filter. Code reads the groups from the data, the distinct non-blank values of the column in the rows the filter selects, so the registry cannot leave a group out or pool several into one. The predicate, or `for_all`'s inner `predicate` of any other operator, is decided once per group, with the group's value added to the `where` of every operand's query and of each query a derived operand rests on. It is supported only when it holds in every group, refuted naming each group where it fails with that group's reason, and untested naming each group where an operand has no rows or does not resolve. An operand that reads a JSON file, or whose query already filters the column, leaves the claim untested. The word table maps universal words ("all", "every", "each", "none") to `for_all`; they agree with `for_all`, a predicate with `over`, and `lowest_of` and `highest_of`, whose subject is compared with all its comparison set. A claim's fingerprint covers `over`, `ties` and `for_all`'s inner predicate with its operands' evidence.

- **Example.** "Alpha was lowest at every site" over the column of sites is refuted when Alpha is not lowest at one site, though its mean over all sites is lowest; the reason names that site.
- **Edge case 1.** A tie follows a written policy in the predicate, `ties`: `fail` by default, or `allow`.
- **Edge case 2.** A superlative whose operands are typed by hand, without `over`, is counted in the coverage under `superlativesWithoutOver` as a comparison set nobody derived from the data.
- **Edge case 3.** An unqualified plural subject such as "the models" is out of reach of the word table, which matches words, not subjects.

### 10.4 A defined term fixes the data filter of its numbers

Built. From construct validity: one operational definition per construct (Shadish et al., 2002). The registry's top-level `terms` list gives each defined term an `id`, its `words` (phrases, matched as whole words with case ignored, the longest first where two overlap), and the filter that defines it on a CSV data file, `file` and `where`. Evidence querying that file whose `label` holds the term, or whose labelled number sits in a clause of a tagged sentence holding it, must filter the file by at least the term's filter: its query's `where` holds every pair of the term's. Otherwise the semantic finding `term_filter_mismatch` names the term, the evidence, the sentence and its line when there is one, and both filters. Clauses are split as the word table splits them ([section 10.11](#1011-evidence-reads-the-released-data-and-words-match-by-phrase)). A claim's fingerprint covers the terms its evidence is held to.

- **Example.** "Dropout" is defined as leaving before week 4. A count labelled as dropouts whose query also counts people excluded by the investigators gets the finding.
- **Edge case.** A paper that means a wider sense on purpose registers a second term with its own longer words, such as "soft dropout"; the longer phrase wins, so its evidence is not held to the shorter term. The coverage counts the terms and says when the registry declares none.

### 10.5 A label of pre-registered or exploratory matches the plan

From pre-registration reporting (Nosek et al., 2018; Appelbaum et al., 2018). `norms.analyses` lists each analysis with its label and whether the plan held it. A sentence naming a planned analysis as exploratory, or an unplanned one as pre-registered or confirmatory, gets the norm finding `analysis_label_mismatch`; so does an analysis the plan held that no sentence names.

- **Example.** The plan lists a recall test; the paper calls every test of that question exploratory. The finding names the sentence and the plan's entry.
- **Edge case.** Calling a planned analysis exploratory is the conservative error, and it is still reported: the reader is told a wrong thing about the plan.

### 10.6 The bibliography is consistent with the paper

Built. From citation practice in APA 7. `norms.bibliography` declares the paper's own identity: its `title`, and optionally its `authors` and `identifiers` (a DOI, an arXiv id); `checks`, which of the four checks run (all when left out); and `required_fields`, the fields every entry must hold, of authors, title, year, doi and url (title and year when left out). The checks read the reference list of the document graph, whichever reader built it, and are norms of the reporting standard, each a norm finding naming the entry and its line: `reporting_standard.bibliography_self_entry`, an entry that carries one of the paper's own identifiers, or whose title is the paper's own once case and punctuation are folded and spaces collapsed, by one of its `authors` when they are given, so the paper is cited or listed as another work; `reporting_standard.bibliography_duplicate_entry`, an entry with the folded title or an identifier of an earlier one, reported on the later; `reporting_standard.bibliography_uncited_entry`, an entry no citation names; and `reporting_standard.bibliography_missing_field`, an entry missing a required field. An entry's title, year, authors, DOI and URL are read from its text, as APA or a numbered style writes them. With no `norms.bibliography` each of the four rules is listed as skipped, as other norm rules are; a check `checks` leaves out is listed as skipped with that reason; a malformed declaration is a registry defect and skips them all. A cited number with no entry stays the structural `unresolved_citation`, and the structural `uncited_reference` still reports an uncited entry whatever the declaration.

- **Example.** A paper cites its earlier version as "a preprint" through an entry whose arXiv id is its own.
- **Edge case 1.** A title is compared only once folded, so a reprint whose title differs in a hyphen or in case is still a duplicate; a work retitled between versions is caught only by a shared identifier.
- **Edge case 2.** Whether a cited figure is quoted rightly from another paper stays out of reach: its source is not in the committed data. No DOI is fetched, and no network is read.

### 10.7 A data pointer's file and key exist

Built. The dead-path check of the doc review, taken one level down. Every file an evidence query names must exist at the commit, every CSV column it names (its `column` and each `where` key) must be a header of that file, and every JSON `path` must resolve; each that does not is the structural finding `dead_data_key`, naming the evidence entry, the file and the missing column or path, once per entry, whether or not a claim uses the entry. When a sentence, a table cell or a caption writes a path into a file as code, in backticks or `\texttt`, code checks that the file exists at the commit, read from the repo's top or from the paper's folder, and, for a CSV or JSON file, resolves the column or the dotted key path written after it, after a colon or a hash (`data/results.json:by_group.cost`, `data/rates.csv#rate`), or in the code span right after it. A `<name>` segment matches any one key. A pointer that does not resolve is `dead_data_key`, naming the pointer and its line. Both count toward blocking results like the other structural findings. paper_evaluate no longer refuses a data file missing at the commit: the finding names it, and the evidence reading it is unresolved. The tools read the files through git; the engine is given each file's text, its absence, or why it was not read.

- **Example.** A table's source note points at `results.json` and `by_group.<group>.cost`; the file keeps cost at the top level, so the finding names the pointer.
- **Edge case 1.** A code span that is not a path into a named file is left alone: a path with no folder is read only with a known file extension, so `np.mean` is no path, and a path with a URL scheme, an absolute path or one leaving the repo is not checked.
- **Edge case 2.** A file over 16 MiB or holding a NUL byte is not read: a pointer naming only the file is checked to exist, and one naming a key is the finding, with a detail saying the file was not read, rather than a guess.

### 10.8 Dates and their order are evidence

Built. Evidence gains dates. A query's value may be an ISO date (YYYY-MM-DD) or date-time, compared by instant; a date-time with no zone, like a date alone, is read in UTC. `count_distinct` joins the aggregates and counts the distinct non-blank values of its column; `min` and `max` take dates too. `before` and `after` join the operators and take two dates; `changes_by_at_most` on two dates counts whole days, and `equals` compares the instant, or whole days within its `tolerance`. A predicate mixing a date with a number, or a date under an operator that takes numbers, leaves its claim untested with the reason. A written date beside an operand's label in the operand's clause, ISO or an English month name and day with or without a year, is compared with a date operand at the precision written, as a written number is; one that differs is a `number_mismatch`. The word table maps "before" and "earlier" to `before`, "after" and "later" to `after`.

- **Example.** "The scoring rules were fixed before any scoring" is `before` over the latest rule's date and the earliest scoring date in the project's change log; a rule dated after the first scoring refutes it.
- **Edge case.** A claim about order with no dated record in the committed data stays untested and is listed as a judgment item: code never infers an order from prose.

### 10.9 Every number in a tagged sentence is bound

Built. From PaperAnchor's rule that each written number has a recipe (Nguyen & Bagci, 2026). In a tagged sentence, each number must equal, at the precision written, a labelled operand of one of the claims bound to its clause ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 3), or be listed in one of those claims' `unchecked`: a list of objects with `text`, the number as written, and `reason`, why it needs no check, such as a year, each non-blank. Any other number is the semantic finding `unbound_number`, naming the sentence, its line and the number; a number written beside an operand's label that misstates it is `number_mismatch` alone. The numbers of a citation, numeric ("[3]") or author-year ("(Lee, 2020)", "Lee (2020)", "Lee et al., 2020"), of a table, figure or section reference and of a claim tag are not numbers of the sentence. A malformed `unchecked` is a registry defect that leaves its claim untested, read at any registry version. An evidence entry without a `label` that is an operand of a claim tagged on a sentence is the semantic finding `unlabelled_operand`, once per entry, naming the entry and its claims; the coverage still counts every unlabelled entry. Both findings count toward blocking results like the other semantic findings.

- **Example.** A sentence gives two p values and its claim has evidence for one. The second is reported, and the author either registers what it measures or moves it to its own sentence.
- **Edge case.** A count stated before a list ("three reasons") is checked against the list's length by the doc review's count check, not here.

### 10.10 An availability word matches the artifact's access

From artifact review and badging (ACM, 2020). `norms.artifacts` lists each artifact with its label and its access: public, on request or private. A sentence holding an availability word ("public", "open", "released", "available") and an artifact's label, where the artifact is not public, gets the norm finding `availability_mismatch`. The existing rule that every artifact link names a release tag gains a second part: when the tag is in the paper's repo, the paper's source at the tag must equal its source at the reviewed commit, or the finding `source_differs_from_release` names the tag.

- **Example.** "A public dataset of reviews" where the transcripts are private gets the finding, naming the transcripts.
- **Edge case.** A tag in another repo cannot be read at the commit; the rule is listed as skipped for it.

### 10.11 Evidence reads the released data, and words match by phrase

Two parts of the existing layers change so that the checks above run on the data as released and without false alarms.

- **Evidence.** Built. A query may read a JSON file by a dotted path (keys, and list positions as whole numbers) to one number or ISO date, as well as a CSV file; a path that resolves to nothing, to null or to a list or an object leaves the evidence unresolved with a reason naming the path. An evidence entry may be derived from others with `derive`: `op` (ratio, difference, share or sum) over `of`, evidence ids in order, share being the first over the sum of all; a derivation over an unresolved or non-numeric part, a division by zero or a cycle of derivations is unresolved with the reason. The snapshot's input hashes, the fingerprints and the list of data files read cover JSON files as they do CSV files, and a claim's fingerprint covers the entries its derived operands rest on. A table flattened for the run is then no longer needed ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 4).
- **Words.** Built. The word table matches phrases before single words ("at most", "at least", "no more than", "% less") and compares a word only with the claims tagged on its own clause ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data), Edge case 3).

### 10.12 How the checks stay general

A check built to catch one paper's known faults would pass that paper's test and little else. Four rules guard against it.

- **A rule has an outside source.** Each check above states a standard that exists apart from any paper reviewed. A fault that fits no general rule gets no check.
- **Fixtures are made up.** Each check's tests use invented papers and data. No reviewed paper's text, data or review notes are in the repo.
- **A held-out paper.** A paper that no check was written against is reviewed beside the first, and recall and false alarms are tracked on both.
- **Judgment stays marked.** What code cannot decide by a general rule, such as an ambiguous referent, is raised by the reviewing agent as a defeater with `raisedBy: "agent"`. The report lists agent-raised defeaters apart from the findings of code, so a reader always knows which results repeat on every run and which are one model's reading.

## Sources

- Toulmin, S. (1958). *The uses of argument*. Cambridge University Press.
- Dung, P. M. (1995). On the acceptability of arguments and its fundamental role in nonmonotonic reasoning, logic programming and n-person games. *Artificial Intelligence*, 77(2), 321–357. https://doi.org/10.1016/0004-3702(94)00041-X
- Object Management Group. *Structured Assurance Case Metamodel (SACM)*, version 2.3. https://www.omg.org/spec/SACM
- Wei, R., Kelly, T. P., Dai, X., Zhao, S., & Hawkins, R. (2019). Model based system assurance using the Structured Assurance Case Metamodel. https://arxiv.org/abs/1905.02427
- Goodenough, J. B., Weinstock, C. B., & Klein, A. Z. (2015). *Eliminative argumentation: A basis for arguing confidence in system properties* (CMU/SEI-2015-TR-005). https://doi.org/10.1184/R1/6573413.v1
- Bloomfield, R., Netkachova, K., & Rushby, J. (2024). *Defeaters and eliminative argumentation in Assurance 2.0*. https://arxiv.org/abs/2405.15800
- GSN Community Standard, version 1 (2011). https://www.faa.gov/about/office_org/headquarters_offices/ang/redac/redac-sas-201503-gsn-community-standard-v1.pdf
- Nuijten, M. B., Hartgerink, C. H. J., van Assen, M. A. L. M., Epskamp, S., & Wicherts, J. M. (2016). The prevalence of statistical reporting errors in psychology (1985–2013). *Behavior Research Methods*, 48(4), 1205–1226. https://doi.org/10.3758/s13428-015-0664-2
- Brown, N. J. L., & Heathers, J. A. J. (2017). The GRIM test: A simple technique detects numerous anomalies in the reporting of results in psychology. *Social Psychological and Personality Science*, 8(4), 363–369. https://doi.org/10.1177/1948550616673876
- Nguyen, T.-H., & Bagci, U. (2026). *PaperAnchor: Trust the writing agent, recompute its numbers*. https://arxiv.org/abs/2611.39561
- Alfaqeeh, M., Horani, O. M., Hourani, M., & Alfaqeeh, H. (2026). *Beyond fabrication: Misattributed numbers in papers written by AI research agents*. https://arxiv.org/abs/2610.38691
- Quarto. *Inline code*. https://quarto.org/docs/computations/inline-code.html
- Son, G., Hong, J., Fan, H., Nam, H., Ko, H., Lim, S., Song, J., Choi, J., Paulo, G., Yu, Y., & Biderman, S. (2025). *When AI co-scientists fail: SPOT, a benchmark for automated verification of scientific research*. https://arxiv.org/abs/2505.11855
- Shadish, W. R., Cook, T. D., & Campbell, D. T. (2002). *Experimental and quasi-experimental designs for generalized causal inference*. Houghton Mifflin.
- Lakens, D. (2017). Equivalence tests: A practical primer for t tests, correlations, and meta-analyses. *Social Psychological and Personality Science*, 8(4), 355–362. https://doi.org/10.1177/1948550617697177
- Altman, D. G., & Bland, J. M. (1995). Absence of evidence is not evidence of absence. *BMJ*, 311(7003), 485. https://doi.org/10.1136/bmj.311.7003.485
- Nosek, B. A., Ebersole, C. R., DeHaven, A. C., & Mellor, D. T. (2018). The preregistration revolution. *Proceedings of the National Academy of Sciences*, 115(11), 2600–2606. https://doi.org/10.1073/pnas.1708274114
- Appelbaum, M., Cooper, H., Kline, R. B., Mayo-Wilson, E., Nezu, A. M., & Rao, S. M. (2018). Journal article reporting standards for quantitative research in psychology: The APA Publications and Communications Board task force report. *American Psychologist*, 73(1), 3–25. https://doi.org/10.1037/amp0000191
- Association for Computing Machinery. (2020). *Artifact review and badging*, version 1.1. https://www.acm.org/publications/policies/artifact-review-and-badging-current
