// The open feature branches with no code graph area in a Feature branch repo (decision
// 01M8ZM09EFGR7EFPDXQRCV1MXR, item 5). Such a branch holds no area, so the one-open-branch-per-area
// rule does not see it. The check only reports: a warning, never a failure, as the branch keeps working.
import { presetOf, type Settings, type Store, workingRepos } from "../../../engine/index.ts";
import { finding } from "./record-check.ts";
import type { Finding } from "./types.ts";

export const AREA_LESS_CHECK = "area-less branches";

const FEATURE_BRANCH = "feature-branch";
/** The feature branch states that hold an area, as feature_start counts them. */
const HOLDS_AREA: ReadonlySet<string> = new Set(["open", "pr_open", "approved"]);

/** One warning naming each open, pr_open or approved feature branch with no area, in the Feature branch repos; ok when there are none. */
export function areaLessCheck(store: Store, settings: Settings): Finding[] {
  const repos = settings.repos === null ? [null] : workingRepos(settings.repos);
  const featureRepos = new Set(repos.filter((repo) => presetOf(settings, repo)?.id === FEATURE_BRANCH));
  if (featureRepos.size === 0) return [finding(AREA_LESS_CHECK, { status: "ok", summary: "no repo follows Feature branch: no branch needs an area" })];
  const areaLess = store.listFeatures().filter((feature) => featureRepos.has(feature.repo) && feature.area === null && HOLDS_AREA.has(feature.state));
  if (areaLess.length === 0) return [finding(AREA_LESS_CHECK, { status: "ok", summary: "every open feature branch has a code graph area" })];
  const names = areaLess.map((feature) => (feature.repo === null ? feature.name : `${feature.name} (${feature.repo})`));
  return [
    finding(AREA_LESS_CHECK, {
      status: "warn",
      summary: `${areaLess.length} open feature branch${areaLess.length === 1 ? " has" : "es have"} no code graph area, so the one-open-branch-per-area rule does not hold ${areaLess.length === 1 ? "it" : "them"}: ${names.join(", ")}`,
      details: names,
      fix: { say: "reopening the branch with feature_start, or the next feature_start, gives it an area; the branch keeps working meanwhile" },
    }),
  ];
}
