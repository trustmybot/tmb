// `tmb paper`: the paper review's paper_scan, paper_evaluate and paper_compare from the command line,
// each run as its tool, with an exit code a CI job can gate on, and `snapshot`, which runs paper_evaluate
// and puts its review snapshot beside the paper in the working tree (docs/architecture/PAPER_REVIEW.md section 7).
import { readFileSync } from "node:fs";
import path from "node:path";
import { type ClaimFlip, type ClaimReview, type PaperComparison, type PaperCompareSummary, type PaperEvaluateSummary, type PaperScanSummary, placePaperSnapshot, resolveRepo, type Store } from "../../engine/index.ts";
import { listed, parseWithJson, UsageError } from "../program/index.ts";
import { JSON_NOTE, RecordCommand, type RecordRequest } from "./record.ts";

/** The tool ran and found nothing blocking. */
export const PAPER_CLEAN_EXIT = 0;
/** The tool ran and reports findings, a claim not accepted or a flip for the worse. */
export const PAPER_FINDINGS_EXIT = 1;
/** The tool refused the call, or the call was not one the command takes. */
export const PAPER_REFUSED_EXIT = 2;

const COMMON_OPTIONS = { repo: { type: "string" }, commit: { type: "string" }, registry: { type: "string" }, vocabulary: { type: "string" }, out: { type: "string" } } as const;

const COMMON_USAGE = "[--repo <name>] [--commit <commit>] [--registry <path>] [--vocabulary <path>] [--out <folder>]";
const ACTION_USAGE = {
  scan: `tmb paper scan <paper> ${COMMON_USAGE}`,
  evaluate: `tmb paper evaluate <paper> ${COMMON_USAGE} [--since <folder>]`,
  compare: `tmb paper compare <paper> --base <commit> ${COMMON_USAGE} [--base-paper <path>]`,
  snapshot: `tmb paper snapshot <paper> ${COMMON_USAGE}`,
} as const;
type PaperAction = keyof typeof ACTION_USAGE;

/** A parsed call with the action typed, since snapshot runs the same tool as evaluate. */
type PaperRequest = RecordRequest & { readonly action: PaperAction };

const VERDICTS_FILE = "verdicts.json";
const COMPARISON_FILE = "comparison.json";

/** A usage error of one action, with that action's usage after it. */
function actionUsageError(action: PaperAction, message: string): UsageError {
  return new UsageError(`${message}\n\nUsage:\n  ${ACTION_USAGE[action]}`);
}

function parseAction<const O extends Parameters<typeof parseWithJson>[1]>(action: PaperAction, args: readonly string[], options: O) {
  let parsed: ReturnType<typeof parseWithJson<O>>;
  try {
    parsed = parseWithJson(args, options);
  } catch (error) {
    throw actionUsageError(action, (error as Error).message);
  }
  if (parsed.positionals.length === 0) throw actionUsageError(action, `paper ${action} needs the repo path of a paper`);
  if (parsed.positionals.length > 1) throw actionUsageError(action, `paper ${action} takes one paper, got ${parsed.positionals.join(" ")}`);
  return { values: parsed.values, paper: parsed.positionals[0]! };
}

const sum = (counts: Record<string, number>) => Object.values(counts).reduce((total, count) => total + count, 0);
const yesNo = (accepted: boolean) => (accepted ? "accepted" : "not accepted");

/** A flip for the worse: from accepted to not accepted, or from supported to another verdict. */
export function flipsForTheWorse(flips: readonly ClaimFlip[]): ClaimFlip[] {
  return flips.filter((flip) => (flip.accepted.before && !flip.accepted.after) || (flip.finalVerdict.before === "supported" && flip.finalVerdict.after !== "supported"));
}

function scanLines(kind: string, summary: PaperScanSummary): string[] {
  const { claims, findings } = summary;
  return [
    `Paper ${kind} of ${summary.paper} at ${summary.commit.slice(0, 12)}`,
    `Out folder: ${summary.out}`,
    `Claims: ${claims.registered} registered, ${claims.inGraph} in the argument graph, ${claims.leftOut.length} left out`,
    `Findings: ${sum(findings)} (${Object.entries(findings).map(([layer, count]) => `${layer} ${count}`).join(", ")})`,
    `Judgment items: ${summary.judgmentItems}`,
  ];
}

function evaluateLines(summary: PaperEvaluateSummary, notAccepted: readonly ClaimReview[]): string[] {
  const lines = [...scanLines("evaluation", summary), `Verdicts: ${Object.entries(summary.verdicts).map(([status, count]) => `${status} ${count}`).join(", ")}`];
  if (summary.since !== null) lines.push(`Since ${summary.since.out}: ${summary.since.changed.length} changed, ${summary.since.added.length} added, ${summary.since.removed.length} removed`);
  if (notAccepted.length > 0) lines.push("Claims not accepted:", ...notAccepted.map((claim) => `  ${claim.id}  ${claim.verdict}, not accepted`));
  return lines;
}

function compareLines(summary: PaperCompareSummary, flips: readonly ClaimFlip[]): string[] {
  const lines = [
    `Paper comparison of ${summary.after.paper} at ${summary.after.commit.slice(0, 12)} against ${summary.before.paper} at ${summary.before.commit.slice(0, 12)}`,
    `Out folder: ${summary.out}`,
    `Claims: ${summary.claims.added} added, ${summary.claims.removed} removed, ${summary.claims.changed} changed, ${summary.claims.unchanged} unchanged`,
    `Flips: ${summary.flips}`,
    `Argument graph: ${summary.nodes.added} nodes added, ${summary.nodes.removed} removed; ${summary.edges.added} edges added, ${summary.edges.removed} removed`,
    `Findings: ${summary.findings.appeared} appeared, ${summary.findings.gone} gone`,
  ];
  if (flips.length > 0) {
    lines.push(
      "Flipped claims:",
      ...flips.map((flip) => `  ${flip.id}  ${flip.finalVerdict.before}, ${yesNo(flip.accepted.before)} -> ${flip.finalVerdict.after}, ${yesNo(flip.accepted.after)}`),
    );
  }
  return lines;
}

export class PaperCommand extends RecordCommand {
  readonly name = "paper";
  readonly summary = "Scan, evaluate, compare or snapshot a research paper";
  readonly listing = listed("Code");
  override readonly actions = ["scan", "evaluate", "compare", "snapshot"] as const;
  protected override readonly refusedExit = PAPER_REFUSED_EXIT;

  usage(): string {
    return `  tmb paper <action> <paper> [<options>]
                            Review a committed paper and its claim registry, read through git
  ${ACTION_USAGE.scan}
                            Check its structure, its norms and its references
  ${ACTION_USAGE.evaluate}
                            Also test each claim against its data; lists the claims not accepted
  ${ACTION_USAGE.compare}
                            Evaluate it at --base and at --commit and list the claims that flipped
  ${ACTION_USAGE.snapshot}
                            Evaluate it and write its argument graph and verdicts beside it as
                            <paper without extension>.review.json, for you to commit
  <paper> is the repo path of the paper: LaTeX when it ends in .tex, read with its \\input and
  \\include files and .bib files, else Markdown. --commit defaults to the base branch's tip,
  --registry to claims.json beside the paper, --out to a folder under .tmb/paper-review/.
  Exit code: 0 when nothing blocks, 1 for findings, a claim not accepted or a flip for the worse
  (from accepted, or from supported), 2 when the call is refused. snapshot exits 0 once it writes
  the file, and 2 when the working tree's paper, its included files, registry or data differ
  from --commit.
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): PaperRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "scan": {
        const { values, paper } = parseAction(action, rest, COMMON_OPTIONS);
        return { action, operation: "paper_scan", input: { paper, ...commonInput(values) }, json: values.json === true, format: () => "" };
      }
      case "evaluate": {
        const { values, paper } = parseAction(action, rest, { ...COMMON_OPTIONS, since: { type: "string" } });
        return { action, operation: "paper_evaluate", input: { paper, ...commonInput(values), since: values.since }, json: values.json === true, format: () => "" };
      }
      case "compare": {
        const { values, paper } = parseAction(action, rest, { ...COMMON_OPTIONS, base: { type: "string" }, "base-paper": { type: "string" } });
        if (values.base === undefined) throw actionUsageError(action, "paper compare needs --base <commit>, the commit to compare from");
        return { action, operation: "paper_compare", input: { paper, ...commonInput(values), base: values.base, base_paper: values["base-paper"] }, json: values.json === true, format: () => "" };
      }
      case "snapshot": {
        const { values, paper } = parseAction(action, rest, COMMON_OPTIONS);
        return { action, operation: "paper_evaluate", input: { paper, ...commonInput(values) }, json: values.json === true, format: () => "" };
      }
      default:
        throw this.actionError(action);
    }
  }

  /** The tool's summary, short or as JSON, and the exit code its findings, verdicts or flips give. */
  protected override report(store: Store, projectDir: string, request: RecordRequest, result: unknown): number {
    const repoDir = () => resolveRepo(store, projectDir, request.input.repo as string | undefined).dir;
    const outFolder = (summary: { out: string }) => path.resolve(repoDir(), summary.out);
    const readJson = <T>(summary: { out: string }, file: string): T => JSON.parse(readFileSync(path.join(outFolder(summary), file), "utf8")) as T;
    if ((request as PaperRequest).action === "snapshot") {
      const summary = result as PaperEvaluateSummary;
      const snapshot = placePaperSnapshot(repoDir(), summary);
      this.context.output.out(request.json ? JSON.stringify({ ...summary, snapshot }, null, 2) : `Wrote ${snapshot} from ${summary.paper} at ${summary.commit.slice(0, 12)}; commit it beside the paper`);
      return PAPER_CLEAN_EXIT;
    }
    let lines: string[];
    let blocking: boolean;
    switch (request.operation) {
      case "paper_scan": {
        const summary = result as PaperScanSummary;
        lines = scanLines("scan", summary);
        blocking = sum(summary.findings) > 0;
        break;
      }
      case "paper_evaluate": {
        const summary = result as PaperEvaluateSummary;
        const notAccepted = readJson<{ claims: ClaimReview[] }>(summary, VERDICTS_FILE).claims.filter((claim) => !claim.accepted);
        lines = evaluateLines(summary, notAccepted);
        blocking = sum(summary.findings) > 0 || notAccepted.length > 0;
        break;
      }
      default: {
        const summary = result as PaperCompareSummary;
        const { flips } = readJson<PaperComparison>(summary, COMPARISON_FILE);
        lines = compareLines(summary, flips);
        blocking = flipsForTheWorse(flips).length > 0;
      }
    }
    this.context.output.out(request.json ? JSON.stringify(result, null, 2) : lines.join("\n"));
    return blocking ? PAPER_FINDINGS_EXIT : PAPER_CLEAN_EXIT;
  }
}

/** The options every action takes, as the tools' input fields. */
function commonInput(values: { repo?: string; commit?: string; registry?: string; vocabulary?: string; out?: string }) {
  return { repo: values.repo, commit: values.commit, registry: values.registry, vocabulary: values.vocabulary, out: values.out };
}
