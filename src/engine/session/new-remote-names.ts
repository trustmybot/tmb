// The planner's one line per repo on names new on its remote that a list written in the config file lacks.
import { clip, type Store } from "../record/index.ts";
import { markNamesTold, type NewNames, untoldRemoteNames } from "../workspace/index.ts";
import { oneLineText } from "./project-map.ts";

/** The most names of one kind a line gives; the rest come at a later start. */
const NAMES_MAX = 20;

/** Text written on the remote, on one line, cut short and quoted, so it cannot forge a line. */
const named = (name: string): string => JSON.stringify(clip(oneLineText(name)));

/** The lines for the session start, and `mark` to call with the text it sends: a line counts as told only when that holds it. */
export function newRemoteNames(store: Store, projectDir: string): { text: string; mark(open: Store, sent: string): void } {
  const lines = untoldRemoteNames(store, projectDir).map(({ repo, remote, names }) => {
    const given: NewNames = {};
    const kinds = Object.entries(names).map(([kind, each]) => {
      given[kind as keyof NewNames] = each.slice(0, NAMES_MAX);
      return `${kind} ${each.slice(0, NAMES_MAX).map(named).join(", ")}${each.length > NAMES_MAX ? ` and ${each.length - NAMES_MAX} more` : ""}`;
    });
    return { repo, remote, given, line: `New on the remote of ${repo ?? "this project"}: ${kinds.join("; ")}. The list in the config file is left as it is.` };
  });
  return {
    text: lines.map(({ line }) => line).join("\n"),
    mark(open, sent) {
      for (const { repo, remote, given, line } of lines) if (sent.includes(line)) markNamesTold(open, remote, repo, given);
    },
  };
}
