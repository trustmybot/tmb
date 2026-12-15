// `tmb feature order`'s lines: each repo and base branch's open feature branches in integration order,
// with ready or the reasons against, the next candidate marked, and a line that GitHub's own checks still decide.
import type { IntegrationGroup } from "../../engine/index.ts";

const REMOTE_NOT_READ = "Read from the record and local git only: remote checks and branch protection are not read, so GitHub's own mergeability still decides.";

/** The integration order as printed, one block per repo and base branch. */
export function integrationOrderText(groups: readonly IntegrationGroup[]): string {
  if (groups.length === 0) return "No open feature branches.";
  return groups.map(groupLines).join("\n\n");
}

function groupLines(group: IntegrationGroup): string {
  const where = group.repo === null ? `into ${group.baseBranch}` : `in ${group.repo} into ${group.baseBranch}`;
  const next = group.nextCandidate === null ? "none is ready" : `next candidate: ${group.nextCandidate}`;
  const lines = group.entries.map((entry) => {
    const mark = entry.feature === group.nextCandidate ? "->" : "  ";
    const state = entry.ready ? "ready" : `not ready: ${entry.reasons.join("; ")}`;
    return `${mark} ${entry.position}. ${entry.feature}  ${state}`;
  });
  return [`Integration order ${where} (${next}):`, ...lines, REMOTE_NOT_READ].join("\n");
}
