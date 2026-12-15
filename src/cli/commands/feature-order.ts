// `tmb feature order`'s lines: each repo and base branch's open feature branches in integration order,
// with ready or the reasons against, and the next safe one marked.
import type { IntegrationGroup } from "../../engine/index.ts";

/** The integration order as printed, one block per repo and base branch. */
export function integrationOrderText(groups: readonly IntegrationGroup[]): string {
  if (groups.length === 0) return "No open feature branches.";
  return groups.map(groupLines).join("\n\n");
}

function groupLines(group: IntegrationGroup): string {
  const where = group.repo === null ? `into ${group.baseBranch}` : `in ${group.repo} into ${group.baseBranch}`;
  const next = group.nextSafe === null ? "none is ready" : `next safe: ${group.nextSafe}`;
  const lines = group.entries.map((entry) => {
    const mark = entry.feature === group.nextSafe ? "->" : "  ";
    const state = entry.ready ? "ready" : `not ready: ${entry.reasons.join("; ")}`;
    return `${mark} ${entry.position}. ${entry.feature}  ${state}`;
  });
  return [`Integration order ${where} (${next}):`, ...lines].join("\n");
}
