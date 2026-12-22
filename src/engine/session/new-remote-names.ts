// The planner's one line per repo on names new on its remote beside a list the Human edited.
import { clip, type Store } from "../record/index.ts";
import { takeNewRemoteNames } from "../workspace/index.ts";
import { oneLineText } from "./project-map.ts";

/** The most names of one kind a line gives. */
const NAMES_MAX = 20;

/** Text written on the remote, on one line, cut short and quoted, so it cannot forge a line. */
const named = (names: readonly string[]): string =>
  `${names.slice(0, NAMES_MAX).map((name) => JSON.stringify(clip(oneLineText(name)))).join(", ")}${names.length > NAMES_MAX ? ` and ${names.length - NAMES_MAX} more` : ""}`;

/** The lines, each repo's names told once; empty when there is nothing new. */
export function takeNewRemoteNameLines(store: Store, projectDir: string): string {
  return takeNewRemoteNames(store, projectDir)
    .map(({ repo, names }) => {
      const kinds = Object.entries(names).map(([kind, each]) => `${kind} ${named(each)}`);
      return `New on the remote of ${repo ?? "this project"}: ${kinds.join("; ")}. The project's own list was left as the Human edited it.`;
    })
    .join("\n");
}
