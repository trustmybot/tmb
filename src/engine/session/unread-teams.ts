// What the session start and tmb doctor say while the sync cannot read which teams the project's account is in
// (trustmybot/tmb#1042): the start once while it lasts, doctor each time.
import type { Store } from "../record/index.ts";
import { markTeamsTold, readSettings, remoteNamed, type Settings, unreadTeams } from "../workspace/index.ts";
import { quoted } from "./post-author.ts";

/** One line's worth: the remotes of one host refused for one reason, what it means and what to do. */
type UnreadTeams = { remotes: string[]; told: boolean; summary: string; fix: string };

/** The remotes whose teams the last read did not get, together where the host and the reason are the same. */
export function unreadTeamsFound(store: Store, projectDir: string, settings: Settings): UnreadTeams[] {
  const groups = Map.groupBy(unreadTeams(store, projectDir, settings), ({ remote, why, before }) => JSON.stringify([remote.split("/")[0], why, before]));
  return [...groups.values()].map((group) => {
    const [{ remote, why, before }] = group as [(typeof group)[number]];
    const remotes = group.map((each) => each.remote);
    const host = remote.split("/")[0]!;
    return {
      remotes,
      told: group.every((each) => each.told),
      summary: `the sync could not read the teams the account is in for ${group.map((each) => remoteNamed(settings, each.remote, each.repos, "account", "sync")).join(", ")}, and goes on with ${before ? "those last read" : "none, as none was read before"}: ${quoted(why)}`,
      fix: `\`gh auth refresh -s read:org${host === "github.com" ? "" : ` -h ${host}`}\`, if gh's sign-in lacks the scope read:org`,
    };
  });
}

/** The lines for the session start, and `mark` to call with the text it sends: a line counts as told only when that holds it. */
export function unreadTeamsNote(store: Store, projectDir: string): { text: string; mark(open: Store, sent: string): void } {
  const lines = unreadTeamsFound(store, projectDir, readSettings(store))
    .filter(({ told }) => !told)
    .map(({ remotes, summary, fix }) => ({ remotes, line: `The account's teams: ${summary}. For the Human to run: ${fix}.` }));
  return {
    text: lines.map(({ line }) => line).join("\n"),
    mark(open, sent) {
      for (const { remotes, line } of lines) if (sent.includes(line)) for (const remote of remotes) markTeamsTold(open, remote);
    },
  };
}
