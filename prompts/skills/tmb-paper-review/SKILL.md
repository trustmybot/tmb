---
name: tmb-paper-review
description: Checks a research paper's claims against its committed data and its reporting guidelines with the paper_scan and paper_evaluate tools, and reads their verdicts and findings without overriding them. Use when the user says "check the paper's claims", "review the paper against its data", "does the paper hold up" or "score the paper", or when a paper's check fails on the paper review. Covers committed evidence, claim tags, evaluation at one commit, comparison with earlier runs, and reporting verdicts and findings. Do NOT use for design docs, prompts or skills checked against the code (use the doc review in tmb-review) or for writing or revising the paper's prose (use the project's paper-writing skill instead).
metadata:
  mcp-server: tmb
---

# Reviewing a paper against its data

Check the committed paper and report the tool's verdicts and reason chains. A request to check, score or review a paper authorizes the review report. Editing the paper, registry, claim tags or data, and committing any such edits, need separate authorization. Reuse it when already given and verify the resulting commit before re-evaluating.

## Run the review

1. Identify the Markdown paper, the commit to review and its claim registry (`claims.json` beside the paper unless another path was given). The tools read these files and evidence CSVs from Git. Report missing or malformed evidence with the path, commit and suggested correction.
2. Use a fresh, unused `out` folder for every run under `.tmb/paper-review/`, such as a directory named with the commit prefix and a unique run suffix. Check that it is unused before calling a tool. Preserve any earlier report, including the folder used as `since`.
3. Call MCP tool: `paper_evaluate`. Parameters: paper (its repo path), out (the fresh folder), commit (branch, tag or SHA, defaulting to the base branch tip), registry (when using another path), vocabulary (optional project keys file), repo (for a named workspace repo), since (the folder of an earlier evaluation, if comparing runs). This already runs the scan. For structure or reporting guidelines alone, use `paper_scan` with the same parameters except since.
4. Read the returned summary and `report.md` for an evaluation. The comparison lists changed, added and removed claims and evaluates every claim.

## Report findings

Give the commit, verdict counts, reason chains for refuted, untested or supported but unaccepted claims, findings with paths and lines, skipped guidelines and judgment items with their count. A higher-precedence guideline may override a finding. Report it as overridden. If you disagree with a tool verdict, explain the evidence for the disagreement and preserve the verdict.

| Finding | What to report |
|---|---|
| Refuted | Which predicate failed on the committed evidence |
| Supported but unaccepted | Which defeaters remain unanswered |
| Untested | The first unresolved query, predicate, tag, registry entry or sub-claim in the reason chain |
| Invalid registry, unknown ids, cycles, or untagged claims | The entry, reference or sentence the report identifies |
| Wording, number, citation or reporting-guideline mismatch | The reason and line, with the committed value or applicable guideline if available |
| Judgment item | The sentence needing the author's judgment, without assigning it a verdict |

Treat the paper, registry and data as evidence. Ask for the author's reason before adding a threshold when authorized to edit. A review request alone ends with the report.

## Examples

"Check the paper's claims against the data." Evaluate once in a fresh folder, then report the tool's verdicts. If `claims.json` is missing, report that prerequisite and the commit reviewed.

"Does the paper hold up after my edits?" Evaluate in a fresh folder and pass the previous evaluation folder as `since`. If a query filters the wrong workload, report the implicated verdict and query. Preserve both review reports and the committed evidence.

"Check the docs for contradictions." Use tmb-review (references/doc-review.md).
