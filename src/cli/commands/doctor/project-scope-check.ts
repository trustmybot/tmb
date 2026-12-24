// Whether the sync leaves the issues' GitHub Projects out because the sign-in lacks the scope they need.
// Sends nothing: a batched ask of the sync learnt it.
import { listRepos, listsSource, remoteNamed, type Settings, settingsOf, type Store, syncOf } from "../../../engine/index.ts";
import { lacksProjectScope } from "../../../syncer/index.ts";
import { finding } from "./record-check.ts";
import { type Finding, PROJECT_SCOPE_CHECK } from "./types.ts";

/** One warning per host whose sign-in lacks the scope; none for a repo while its sync, or its issue sync, is off. */
export function projectScopeCheck(projectDir: string, store: Store, settings: Settings): Finding[] {
  const synced = listRepos(settings).filter((repo) => syncOf(settingsOf(settings, repo)).issues.enabled);
  const byRemote = Map.groupBy(synced, (repo) => listsSource(projectDir, settings, repo).remote);
  const lacking = Map.groupBy([...byRemote.keys()].filter((remote) => remote !== null && lacksProjectScope(store, remote)) as string[], (remote) => remote.split("/")[0]!);
  return [...lacking].map(([host, on]) =>
    finding(PROJECT_SCOPE_CHECK, {
      status: "warn",
      summary: `the sync leaves out the GitHub Projects of the issues of ${on.map((remote) => remoteNamed(settings, remote, byRemote.get(remote)!, "sync")).join(", ")}: gh's sign-in lacks the scope read:project`,
      fix: { say: `\`gh auth refresh -s read:project${host === "github.com" ? "" : ` -h ${host}`}\`, if you want them` },
    }),
  );
}
