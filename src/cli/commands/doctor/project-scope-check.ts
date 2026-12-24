// Whether the sync leaves the issues' GitHub Projects out because the sign-in lacks the scope they need.
// Sends nothing: a batched ask of the sync learnt it.
import { listRepos, listsSource, type Settings, type Store, syncerRuns, syncOf } from "../../../engine/index.ts";
import { lacksProjectScope } from "../../../syncer/index.ts";
import { finding } from "./record-check.ts";
import { type Finding, PROJECT_SCOPE_CHECK } from "./types.ts";

/** One warning per host whose sign-in lacks the scope; none while sync, or issue sync, is off. */
export function projectScopeCheck(projectDir: string, store: Store, settings: Settings): Finding[] {
  if (!syncerRuns(settings) || !syncOf(settings).issues.enabled) return [];
  const remotes = new Set(listRepos(settings).flatMap((repo) => listsSource(projectDir, settings, repo).remote ?? []));
  const lacking = Map.groupBy([...remotes].filter((remote) => lacksProjectScope(store, remote)), (remote) => remote.split("/")[0]!);
  return [...lacking].map(([host, on]) =>
    finding(PROJECT_SCOPE_CHECK, {
      status: "warn",
      summary: `the sync leaves out the GitHub Projects of the issues of ${on.join(", ")}: gh's sign-in lacks the scope read:project`,
      fix: { say: `\`gh auth refresh -s read:project${host === "github.com" ? "" : ` -h ${host}`}\`, if you want them` },
    }),
  );
}
