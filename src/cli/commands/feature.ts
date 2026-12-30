// `tmb feature`: list and brief feature branches, and waive a review. The planner starts, updates,
// opens and abandons them, with its tools.
import { endReadyLine, type FeatureBrief, type FeatureDropResult, type FeatureSummary, type IntegrationGroup, markLine, type PanelStatus, type Store, type WaiveResult } from "../../engine/index.ts";
import { listed, only, parseWithJson, UsageError } from "../program/index.ts";
import { integrationOrderText } from "./feature-order.ts";
import { displayTitle, JSON_NOTE, RecordCommand, type RecordRequest, reviewLines, taskTitle, who } from "./record.ts";

export class FeatureCommand extends RecordCommand {
  readonly name = "feature";
  readonly summary = "List feature branches and waive a review";
  readonly listing = listed("Work");
  override readonly actions = ["list", "order", "brief", "waive"] as const;

  usage(): string {
    return `  tmb feature list [--repo <name>]
                            List the feature branches with their base, state and tasks;
                            --repo keeps those cut in one repo
  tmb feature order         Show the open feature branches in integration order, ready or why not, and the next candidate
  tmb feature brief <name>  Show a feature branch's tip, its task groups, reviews and waivers
  tmb feature waive <name> --reason <text>
                            Waive the review of the feature branch at its tip (the user only, on a terminal)
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): RecordRequest {
    const [action, ...rest] = args;
    switch (action) {
      case "list": {
        const { values, positionals } = parseWithJson(rest, { repo: { type: "string" } });
        if (positionals.length > 0) throw new UsageError(`feature list takes no arguments, got ${positionals.join(" ")}`);
        const format = (features: FeatureSummary[], store: Store) => (features.length === 0 ? "No feature branches." : features.map((feature) => featureLine(feature, store)).join("\n"));
        return { operation: "feature_list", input: values.repo === undefined ? {} : { repo: values.repo }, json: values.json === true, format };
      }
      case "order": {
        const { values, positionals } = parseWithJson(rest, {});
        if (positionals.length > 0) throw new UsageError(`feature order takes no arguments, got ${positionals.join(" ")}`);
        return { operation: "feature_list", input: { order: true }, json: values.json === true, format: (groups: IntegrationGroup[]) => integrationOrderText(groups) };
      }
      case "brief": {
        const { values, positionals } = parseWithJson(rest, {});
        const format = (brief: FeatureBrief) => featureBriefLines(brief).join("\n");
        return { operation: "feature_brief", input: { feature: only(positionals, "feature branch name") }, json: values.json === true, format };
      }
      case "waive": {
        const { values, positionals } = parseWithJson(rest, { reason: { type: "string" } });
        if (values.reason === undefined) throw new UsageError("feature waive needs --reason <text>: why the review is waived");
        const format = (waiver: WaiveResult) =>
          [`Waived the review of ${waiver.feature} at ${waiver.commit}.`, `Next: ${waiver.next}.`, ...(waiver.localMerge === null ? [] : [`Merge in ${waiver.localMerge.dir} with: ${waiver.localMerge.command}`]), markLine(waiver.mark)].filter((line) => line !== null).join("\n");
        return { operation: "feature_waive", input: { feature: only(positionals, "feature branch name"), reason: values.reason }, json: values.json === true, format };
      }
      default:
        throw this.actionError(action);
    }
  }
}



function featureLine(feature: FeatureSummary, store: Store): string {
  const tasks = feature.tasks.length === 0 ? "no tasks" : `tasks: ${feature.tasks.map((id) => taskTitle(store, id)).join(", ")}`;
  const repo = feature.repo ? ` in ${feature.repo}` : "";
  const ended = feature.abandonReason === null ? "" : `\n  abandoned: ${feature.abandonReason}`;
  const ready = feature.state === "approved" ? `\n  ${endReadyLine("feature", feature.name)}` : "";
  return `${feature.name}  ${feature.state.padEnd(6)}${repo}  from ${feature.baseBranch} at ${feature.baseCommit}\n  ${tasks}${ready}${ended}`;
}

/** The panel review open at the tip: who reported and answered, who did not and why, and what the planner's ruling waits for, or that it is recorded. */
function panelLines({ hosts, approval, reports, missing, answers, missingAnswers, settled, waitsFor, baseMoved }: PanelStatus): string[] {
  return [
    `Panel review on ${hosts.join(", ")}  (approved: ${approval})`,
    ...reports.map(({ host, model, blocking }) => `  ${host} (${model ?? "model not known"}) reported ${blocking} blocking`),
    ...missing.map(({ host, why }) => `  ${host} has not reported: ${why}`),
    ...answers.map(({ host, model, blocking }) => `  ${host} (${model ?? "model not known"}) answered, with ${blocking} blocking of its own`),
    ...missingAnswers.map(({ host, why }) => `  ${host} has not answered: ${why}`),
    settled !== null ? `  ${settled}` : `  the planner ${waitsFor === null ? "may rule" : `rules after ${waitsFor}`}`,
    ...(baseMoved === undefined ? [] : [`  the base moved: ${baseMoved}`]),
  ];
}

function featureBriefLines(brief: FeatureBrief): string[] {
  const cover = brief.coveredBy === null ? "not yet: the reviewer has not passed this tip and no waiver holds it" : `yes, by a ${brief.coveredBy}`;
  return [
    `Feature branch ${brief.name}  ${brief.state}  into ${brief.baseBranch}`,
    `Tip: ${brief.tip}  (review the diff from ${brief.mergeBase})`,
    `Holds the base: ${brief.base === null ? "unknown: git cannot read the base branch" : brief.holdsBase ? `yes, ${brief.baseBranch} at ${brief.base}` : `no, ${brief.baseBranch} is at ${brief.base}; ${brief.lacksBase?.reviewHolds === true ? `a review of this tip holds all the same: ${brief.lacksBase.why}` : `merge it into the branch ${brief.panel === undefined ? "before the review" : "once the panel is ruled on"}`}`}`,
    `Covered at the tip: ${cover}`,
    ...(brief.projectFolder == null ? [] : [`Review in: ${brief.projectFolder}  (a clean worktree at the tip; it goes when the verdict is recorded)`]),
    ...(brief.panel === undefined || !("hosts" in brief.panel) ? [] : panelLines(brief.panel)),
    ...(brief.prUrl === null ? [] : [`Pull request: ${brief.prUrl}`]),
    "Task groups:",
    ...(brief.groups.length === 0 ? ["  (none)"] : brief.groups.map((group) => `  ${displayTitle(group.title, "Untitled task")}  ${group.from.slice(0, 12)}..${group.to.slice(0, 12)}`)),
    "Reviews:",
    ...reviewLines(brief.reviews),
    "Waivers:",
    ...(brief.waivers.length === 0 ? ["  (none)"] : brief.waivers.map((waiver) => `  at ${waiver.commit.slice(0, 12)}  ${waiver.at}  by ${who(waiver.by)}  ${waiver.reason}`)),
  ];
}
