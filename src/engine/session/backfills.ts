// Data the record lacks and a backfill could read: what each kind owes on each remote, kept by the syncer, and the
// planner's lines on it at a session start. No backfill starts on its own: the Human is asked first
// (docs/architecture/TRAJECTORY.md, "A backfill runs only on the Human's yes").
import { emptySyncRow, type Store } from "../record/index.ts";
import { listRepos, listsSource, readSettings, type Settings, settingsOf, syncerRuns } from "../workspace/index.ts";
import { oneLineText } from "./project-map.ts";

/** The sync_state row of a remote's backfills: not a list, but what each kind owes, in `resume`. */
export const BACKFILLS_ROW = "backfills";
// Written with the command in backticks, so namingProgram names the running program in it.
export const BACKFILLS_HEADING = "## Data the record lacks";

/**
 * What one kind owes: how many items, how many requests they cost, and `what` it reads. `everyAuthor`: the user's
 * account is not known yet, so everyone's items are counted.
 */
export type BackfillOwed = { owed: number; requests: number; what: string; everyAuthor: boolean };
/** `declined` is how much the kind owed when the Human said no, or the least it owed since; null when they did not. */
export type KeptBackfill = BackfillOwed & { declined: number | null };
/** `account` is the login the remote gave for the sign-in: a poll's batched ask reads it, as does a backfill in a project whose `account` is not set. */
export type KeptBackfills = { account: string | null; kinds: Record<string, KeptBackfill> };

const rowOf = (store: Store, remote: string) => store.mirror.syncRows(remote).find((row) => row.list === BACKFILLS_ROW) ?? emptySyncRow(remote, BACKFILLS_ROW);

/** What the remote's row holds; nothing when it has none or cannot be read. */
export function keptBackfills(store: Store, remote: string): KeptBackfills {
  try {
    const kept = JSON.parse(rowOf(store, remote).resume ?? "null") as Partial<KeptBackfills> | null;
    return { account: kept?.account ?? null, kinds: kept?.kinds ?? {} };
  } catch {
    return { account: null, kinds: {} };
  }
}

function change(store: Store, remote: string, next: (kept: KeptBackfills) => KeptBackfills): void {
  store.transaction(() => {
    const row = rowOf(store, remote);
    const resume = JSON.stringify(next(keptBackfills(store, remote)));
    if (resume !== row.resume) store.mirror.putSyncRow({ ...row, resume });
  });
}

/** Keeps what a kind owes now. A no given at a higher count holds from the lower one on, so any growth is told. */
export function keepBackfill(store: Store, remote: string, kind: string, owed: BackfillOwed): void {
  change(store, remote, (kept) => {
    const declined = kept.kinds[kind]?.declined ?? null;
    return { ...kept, kinds: { ...kept.kinds, [kind]: { ...owed, declined: declined === null ? null : Math.min(declined, owed.owed) } } };
  });
}

/** Keeps the Human's no to what the kind owes now. */
export function declineBackfill(store: Store, remote: string, kind: string): void {
  change(store, remote, (kept) => {
    const held = kept.kinds[kind];
    return held === undefined ? kept : { ...kept, kinds: { ...kept.kinds, [kind]: { ...held, declined: held.owed } } };
  });
}

export const keepBackfillAccount = (store: Store, remote: string, account: string): void => change(store, remote, (kept) => ({ ...kept, account }));

/**
 * The login the sync signs in as on the remote of each repo tmb works in, for those a poll or a backfill learnt it on; `repo` is null for
 * the project folder of a single-repo project. Sends nothing.
 */
export function signedInLogins(store: Store, projectDir: string, settings: Settings): { repo: string | null; remote: string; login: string }[] {
  return listRepos(settings).flatMap((repo) => {
    const { remote } = listsSource(projectDir, settings, repo);
    const login = remote === null ? null : keptBackfills(store, remote).account;
    return remote === null || login === null ? [] : [{ repo, remote, login }];
  });
}

export const counted = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The session start's section on what the backfills of the repos tmb works in owe, but for what the Human said no to; empty when there is none. */
export function backfillsSection(store: Store, projectDir: string): string {
  const settings = readSettings(store);
  const lines = listRepos(settings).filter((repo) => syncerRuns(settingsOf(settings, repo))).flatMap((repo) => {
    const { remote } = listsSource(projectDir, settings, repo);
    if (remote === null) return [];
    return Object.entries(keptBackfills(store, remote).kinds)
      .filter(([, kind]) => kind.owed > (kind.declined ?? 0))
      .map(([name, kind]) => {
        const where = repo === null ? "" : ` in the folder ${oneLineText(repo)}`;
        const whose = kind.everyAuthor ? "written by anyone, as the user's account is not known yet (the command covers only theirs)" : "written by the user's account";
        return `- \`tmb sync backfill ${name}\`${where}: ${counted(kind.owed, "item")} ${whose}, ${counted(kind.requests, "request")} to the remote. It reads ${kind.what}.`;
      });
  });
  if (lines.length === 0) return "";
  return `${BACKFILLS_HEADING}\n\nA backfill reads it. Ask the Human first, and never run one unasked: on their yes run the command, on their no run it with --decline, and it is named again only once more is owed.\n\n${lines.join("\n")}`;
}
