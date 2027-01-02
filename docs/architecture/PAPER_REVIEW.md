# Paper review

How tmb checks a research paper's logic with code: the paper as an argument graph, the three layers that check it, and the small part left to judgment. Read it before building the paper review or changing what it decides. **Built:** the structural, reporting guideline and semantic layers, dependency propagation, the two tools that run them at one commit (one scans, one evaluates), the review report, the per-claim fingerprints that list the claims changed since an earlier run, and the tmb-paper-review skill. **Planned:** LaTeX source, a paper's own check calling the tools on every change, and skipping the work for claims that have not changed.

```mermaid
graph TD
    A["Paper"] --> B["Document parser"]
    B --> C["Claim extraction:<br/>code, from claim tags and the registry"]
    C --> D[("Persistent argument graph")]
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

The argument graph sits at the centre and is kept between runs, so a change re-checks only the claims that depend on it. The three layers below are parts of this chart: the structural layer is the parser and the extraction, the reporting guideline layer is the consistency and assumption analyses, and the semantic layer is the claim and evidence analyses. Dependency propagation carries each verdict up the graph ([section 5](#5-semantic-formalization-tests-each-claim-against-the-data)); the reporting guideline layer's rules over verdicts then run on the propagated verdicts, before the review report.

The order of the steps, from the user's ask to the decisions written back, is [flow 6.1](../flows/FLOWS.md#61-paper-review).

## 1. Code decides every verdict

A program checks the paper on every change, as a test suite checks code, and fails on a broken claim. No language model is part of any verdict.

- **Example 1.** The abstract says a model's false-alarm rate is .68 and the data gives .71. The check fails, naming the sentence and the data it was computed from.
- **Example 2.** A results section says one model is "the lowest" and the data puts a second model below it. The check fails on the comparison, not on the number.
- **Edge case.** A sentence whose meaning code cannot decide is never passed or failed. It is reported as a judgment item ([section 6](#6-what-stays-judgment-is-counted-not-judged)).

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
- **Edge case 2.** Each claim gets one of three verdicts: supported, refuted or untested. A claim is accepted only when it is supported and each defeater on it is answered, as in eliminative argumentation.

## 3. Structural formalization builds the graph

The structural layer parses the paper's source into a document graph, with no reading of meaning, and checks that its parts connect. Extraction then builds the argument graph from the claim tags and the claim registry, by code; no model reads the prose. Parsing must succeed before the argument graph exists. Once it does, the four analyses run side by side over it, so one failing check never hides another.

It reads the paper's Markdown source; LaTeX source is Planned later. It builds the sections, sentences, tables, figures, references, citations, every number with its format, and every claim tag. It checks:

- **Example 1.** Each reference and citation resolves, and each label is used.
- **Example 2.** Each claim tag names a node of the registry, and each registry claim appears in the text.
- **Example 3.** A sentence holding a claim marker carries a tag. Markers are fixed lists: numbers, comparatives ("lower", "most"), quantifiers ("all", "little"), statistical words ("significant") and recommendation verbs ("should").
- **Edge case 1.** A failed structural check once parsing has succeeded, such as a claim tag naming no registry node, is reported and stops nothing else: the claim it concerns is left out of the graph and reported untested, and the other analyses still run.
- **Edge case 2.** A number written in APA style without a leading zero, such as .93, is a number like any other. A checker that skips it misses about half of a typical paper's numbers.

Dead paths and wrong counts are the same checks the doc review runs, and so are retired names when the paper keeps a vocabulary of its terms; the paper review reuses the rules scan's code for them.

## 4. The reporting guidelines state the rules a paper must follow

The reporting guideline layer holds the rules over the document graph and the argument graph, each an obligation, a prohibition or a permission, and checks each one.

| Source | Example rule |
|---|---|
| The venue | The page limit; no author names in an anonymous submission |
| Reporting standards: APA 7, JARS-Quant, LLM-study guidelines | Every inferential test reports its statistic, degrees of freedom, p, effect size and interval |
| The pre-registration | Each hypothesis is reported with its outcome; each deviation is stated with its reason |
| The project's own rules | No internal codes outside links; every artifact link points at a release tag |
| The argument graph | Every claim has evidence; no recommendation rests on a refuted claim |

- **Example 1.** A results paragraph reports a test with no effect size. The rule from the reporting standard fails, naming the sentence.
- **Example 2.** A pre-registered hypothesis never appears in the results. The pre-registration's rule fails.
- **Example 3.** A rule over verdicts, such as no recommendation resting on a refuted claim, runs after dependency propagation, on the same run's verdicts; every other rule runs side by side with the claim and evidence analyses.
- **Edge case.** Two rules conflict, such as the venue's citation format and APA's. A written order of precedence decides: the venue first. Deontic logic is used only to state that order; the rules themselves are plain checks.

## 5. Semantic formalization tests each claim against the data

The semantic layer gives each claim a meaning, a predicate over its evidence, and evaluates it on the committed data. The data is finite, so evaluation decides every predicate and no theorem prover is needed.

In a tagged sentence with “respectively,” the number check pairs operand labels and values in written order when the lists have the same length. The values can come before or after “respectively.” A numeric list in an earlier clause cannot take its labels from a later clause. After a values-first list and “respectively” enclosed in commas, the label list must immediately follow “for” or “on.” The preposition may be preceded by “was observed,” “were observed,” “was measured,” or “were measured.” Other continuations leave the values unpaired. Coordinated values such as “on 7 and on 9” form a single list. A complete list can be followed by unrelated counts, such as “over 3 seeds.”

- **Example 1.** A claim is written in the registry in a small fixed claim language: an operator (equals, less than, lowest of, within, changes by at most), its operands as evidence queries, its scope, and any threshold.
- **Example 2.** A fixed table maps claim words to operators: "lowest" to lowest of, "little change" to changes by at most a threshold. A sentence whose words do not match its claim's operator fails.
- **Example 3.** Numbers in claim sentences are generated from the evidence, so the prose cannot drift from the data.
- **Edge case 1.** What counts as "little change" is not decided by code: a person writes the threshold once in the registry, with its reason, and code applies it every time after.
- **Edge case 2.** Verdicts flow up the graph. A claim resting on a refuted or untested claim is untested.

## 6. What stays judgment is counted, not judged

What code cannot decide is listed and counted in the report, never given a verdict. In the cr-effort paper it was about one statement in 25.

| Item | The question |
|---|---|
| Faithfulness of free prose | Does a sentence say what its tagged claim says, beyond the word table? |
| The warrant | Was the chosen test the right test? |
| Defeater search | Have all threats to validity been considered? No method makes this complete. |

- **Example.** The report lists four sentences whose wording goes beyond their claim. The user rewrites two and records a threshold for the other two; the next run checks them by code.
- **Edge case.** A model may help a person review these items, as an aid. Its answer is recorded only after the person accepts it, as a defeater or a threshold in the registry.

## 7. A new skill drives the tools

The paper review is its own skill, tmb-paper-review, over its own tools: one scans the structural and reporting guideline layers, one evaluates the semantic layer. It is not part of the doc review.

Both tools read the selected repository independently of inherited Git directory and index settings. They honor Git’s replacement-object toggle, `GIT_NO_REPLACE_OBJECTS`. With no commit supplied, they use the configured base branch, preferring the last fetched tip from origin when present.

The output folder must resolve inside the selected repository and outside its Git metadata. A run refuses any output file it would overwrite or remove if that path is a symbolic link, a hard link, or another type of non-regular file. It checks these paths before changing existing outputs and preserves the permission bits of files it replaces.

- **Example 1.** "Check the paper's claims" loads tmb-paper-review; "check the docs for contradictions" loads tmb-review (references/doc-review.md). They check different things: a paper against its data and reporting guidelines, design docs against the code and the user's decisions.
- **Example 2.** A paper's own check calls the tools on every change, so a broken claim fails the build before review.
- **Edge case.** The writing side changes too: the tmb-research-paper skill gains the convention of tagging each claim, generating numbers and writing thresholds down. Without tags, the structural layer finds untagged claim sentences and reports them.

## 8. Seeded outcome evaluation

A [synthetic Markdown paper](../../tests/unit/engine/paper/fixtures/seeded-review/paper.md), [claim registry](../../tests/unit/engine/paper/fixtures/seeded-review/claims.json) and [CSV](../../tests/unit/engine/paper/fixtures/seeded-review/data/rates.csv) are committed to a disposable Git repository for each case. The test calls `paper_evaluate` twice on each commit and checks that all output files match byte for byte. Each seeded case changes one aspect of the clean control.

| Seed or control | Finding in `findings.jsonl` | Verdict and report |
|---|---|---|
| Drifted number. The prose gives .68 for Aster where the CSV rounds to .71. | `number_mismatch` | The report lists the mismatch. The registered range predicate remains supported and accepted. |
| Wrong superlative. The prose names Birch as the lowest while the registry still names Aster. | None | Missed. The verdict stays supported and accepted, and its reason describes Aster. The word check recognizes “lowest” and the registered operator without checking that the prose names the same subject. |
| Recommendation depending on a refuted claim. The registered target band excludes Aster. | `argument_graph.recommendation_support` | The target-band claim is refuted and the recommendation becomes untested. The report names the refuted dependency. |
| Unanswered defeater. The registry omits the answer to the label audit. | None | The minimum claim is supported but not accepted. The report names the defeater and its missing answer. |
| Clean control | None | All four claims are supported and accepted, with no judgment items. |

The findings file caught two of the four seeds and missed two. The report caught three of the four when claim details count, and missed the prose-only superlative. No unexpected finding rows appeared in the clean control or the seeded cases. These counts describe five synthetic cases with explicit tags, predicates and evidence queries. They do not estimate accuracy on real papers, free prose, or threats absent from a registry.

Run the same evaluation with:

```sh
bun test tests/unit/engine/tools/handlers/paper-review-tools.test.ts --test-name-pattern 'seeded paper review outcomes'
```

## Sources

- Toulmin, S. (1958). *The uses of argument*. Cambridge University Press.
- Dung, P. M. (1995). On the acceptability of arguments and its fundamental role in nonmonotonic reasoning, logic programming and n-person games. *Artificial Intelligence*, 77(2), 321–357. https://doi.org/10.1016/0004-3702(94)00041-X
- Object Management Group. *Structured Assurance Case Metamodel (SACM)*, version 2.3. https://www.omg.org/spec/SACM
- Wei, R., Kelly, T. P., Dai, X., Zhao, S., & Hawkins, R. (2019). Model based system assurance using the Structured Assurance Case Metamodel. https://arxiv.org/abs/1905.02427
- Goodenough, J. B., Weinstock, C. B., & Klein, A. Z. (2015). *Eliminative argumentation: A basis for arguing confidence in system properties* (CMU/SEI-2015-TR-005). https://doi.org/10.1184/R1/6573413.v1
- Bloomfield, R., Netkachova, K., & Rushby, J. (2024). *Defeaters and eliminative argumentation in Assurance 2.0*. https://arxiv.org/abs/2405.15800
- GSN Community Standard, version 1 (2011). https://www.faa.gov/about/office_org/headquarters_offices/ang/redac/redac-sas-201503-gsn-community-standard-v1.pdf
