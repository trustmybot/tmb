// The backfills: past data that the record lacks and no poll fills. A poll only counts what each kind
// owes, from the record alone; `tmb sync backfill` runs one, after the Human's yes, for the repo it is run in and
// the items the user's own account wrote (docs/architecture/TRAJECTORY.md, "A backfill runs only on the Human's yes").
import {
  type BackfillOwed,
  type EvidenceMatch,
  type HeldPullRequest,
  type LinkedTask,
  type LinkEvidence,
  type PullRequestLinkSource,
  declineBackfill as keepDecline,
  emptySyncRow,
  issueRemoteOf,
  issueRepoOf,
  keepBackfill,
  keepBackfillAccount,
  keptBackfills,
  loginsOf,
  openProjectStore,
  readSettings,
  repoOf,
  type Settings,
  settingsSynced,
  type Store,
  type SyncRow,
  syncerRuns,
  syncOf,
} from "../engine/index.ts";
import { NAMED_COLUMNS, nameHeldChanges } from "./change-accounts.ts";
import { type DetailsWanted, Folder, syncerActor } from "./fold.ts";
import { ALL_BUT_LIST_FIELDS, ALL_BUT_TIMELINE, DETAILS_BATCH, type Repo, remoteName } from "./github.ts";
import { missedOf } from "./late.ts";
import { keepJudged, linkByEvidence, linksListed, linkTasks, notJudged, PULL_REQUEST_LINKS_ROW, tasksByEvidence } from "./pull-request-links.ts";
import { readDetailsInScope } from "./project-scope.ts";
import { type ReadDetailsOptions, refusalOf } from "./reader.ts";
import { type Ask, askThroughGh } from "./transport.ts";
import type { DetailsAnswer } from "./types.ts";

/** One repo's record, as a backfill works on it; `path` is the repo's path in the project, `.` for the project folder. */
export type BackfillScope = { store: Store; settings: Settings; path: string; remote: string };
/** The accounts, in lower case, whose items a backfill covers; null counts everyone's. */
type Authors = ReadonlySet<string> | null;
/** What a run did: the items answered, the requests sent, and why it stopped early, null when it did not. */
type Ran = { read: number; requests: number; stopped: string | null; links?: LinkCount };
/** A pull request whose evidence names several tasks or feature branches, so it is linked to none. */
export type AmbiguousPullRequest = { url: string } & Extract<EvidenceMatch, { ambiguous: unknown }>;
/**
 * How the pull requests a run covers are linked once it ran, those linked before included, so a second run says the same: each is counted once, by tmb's link, else by commit, else by branch name.
 * `unlinked` counts those the evidence names no work for, and `unreadLists` those, linked or not, whose commit list was never read, so only their head commit was matched.
 */
export type LinkCount = { tmb: number; commit: number; branchName: number; ambiguous: AmbiguousPullRequest[]; unlinked: number; unreadLists: number };

/** One kind of backfill. `owed` counts from the record alone, `all` whoever wrote them. A run keeps what it read as it goes. */
type BackfillKind = {
  name: string;
  what: string;
  /** Called before a poll's fold, so what that fold takes in, as a fresh import does, is never owed. */
  beforeFold: (scope: BackfillScope, now: Date) => void;
  owed: (scope: BackfillScope, authors: Authors) => { owed: number; all: number };
  requests: (owed: number) => number;
  /** Whether it is about pull requests alone, so that it does nothing while they are not synced. */
  needsPullRequests?: boolean;
  /** For the kind that links: what a run would say now, writing nothing. */
  links?: (scope: BackfillScope, authors: Authors) => LinkCount;
  run: (scope: BackfillScope, authors: Authors, repo: Repo, ask: Ask, clock: () => Date) => Promise<Ran>;
};

/** The sync_state row of `github-fields`. A row apart from the details row, whose items the polls ask for. */
export const GITHUB_FIELDS_ROW = "backfill_github_fields";
/** The sync_state row of `change-accounts`. */
export const CHANGE_ACCOUNTS_ROW = "backfill_change_accounts";
/** The sync_state row of `list-fields`. */
export const LIST_FIELDS_ROW = "backfill_list_fields";

type HeldItem = ReturnType<Store["mirror"]["detailsUnread"]>[number];

/**
 * A kind that asks the remote for each held item once, in batches. Its sync_state row's `fullPassAt` is when the items
 * that lacked the data were listed, once, and `resume` holds those not answered yet; `waitUntil` is the wait the
 * remote asked a backfill for. `tag` is the `covers` the items were listed under.
 */
type ReadKind = {
  name: string;
  what: string;
  row: string;
  /** The items of the repo that lack the data now. */
  lacking: (store: Store, repoId: string) => HeldItem[];
  /**
   * What the kind reads since its first version, with the items that lack it: a list made before the kind covered it takes
   * those items in once, and none that was answered for the rest.
   */
  covers?: { name: string; lacks: (item: HeldItem) => boolean };
  /** The field groups its ask leaves out. */
  without?: ReadDetailsOptions["without"];
  /** Whether its ask is also for what the lists give of an item. */
  listFields?: boolean;
  /** Keeps what a batch's answer found, in the batch's transaction. */
  keep: (scope: BackfillScope, batch: readonly DetailsWanted[], found: DetailsAnswer["found"]) => void;
};

const rowNamed = ({ store, remote }: BackfillScope, list: string): SyncRow | undefined => store.mirror.syncRows(remote).find((row) => row.list === list);
/** The items of the scope's repo the kind lacks data of; none when the record holds no such repo. */
function lackingIn({ store, path }: BackfillScope, kind: ReadKind): HeldItem[] {
  const repoId = store.findRepo(path);
  return repoId === null ? [] : kind.lacking(store, repoId);
}

const toRead = (items: readonly { kind: DetailsWanted["kind"]; remoteId: string }[]): DetailsWanted[] => items.map(({ kind, remoteId }) => ({ kind, remoteId, close: false }));

/** The items the kind's row holds, and whether they were listed for all the kind covers; when not, what a listing would hold now. */
function listingOf(scope: BackfillScope, kind: ReadKind): { isCurrent: boolean; items: DetailsWanted[] } {
  const row = rowNamed(scope, kind.row);
  const isListed = row !== undefined && row.fullPassAt !== null;
  if (isListed && row.tag === (kind.covers?.name ?? null)) return { isCurrent: true, items: missedOf(row) };
  const lacking = lackingIn(scope, kind);
  if (!isListed) return { isCurrent: false, items: toRead(lacking) };
  const waiting = new Set(missedOf(row).map(({ remoteId }) => remoteId));
  return { isCurrent: false, items: toRead(lacking.filter((item) => waiting.has(item.remoteId) || kind.covers?.lacks(item) === true)) };
}

/** The items still owed of the kinds the `sync` setting takes, those `authors` wrote and the rest. One read or marked gone since is owed no more. */
function itemsOwed(scope: BackfillScope, kind: ReadKind, authors: Authors): { mine: DetailsWanted[]; others: DetailsWanted[] } {
  // Not listed yet, as in a dry run before the first poll: what a listing would hold now.
  const { items: listed } = listingOf(scope, kind);
  if (listed.length === 0) return { mine: [], others: [] };
  const { issues, pull_requests } = syncOf(scope.settings);
  const lacking = new Map(lackingIn(scope, kind).map((item) => [item.remoteId, item]));
  const owed = listed.filter((entry) => lacking.has(entry.remoteId) && (entry.kind === "issue" ? issues : pull_requests).enabled);
  const covered = ({ remoteId }: DetailsWanted): boolean => {
    const { author, ours } = lacking.get(remoteId)!;
    return authors === null || ours || (author !== null && authors.has(author.toLowerCase()));
  };
  return { mine: owed.filter(covered), others: owed.filter((entry) => !covered(entry)) };
}

/** Keeps the wait the remote asked a backfill for, null for none, so no run asks before it. Without `lastError`, which says that a poll failed. */
const keepWait = (scope: BackfillScope, list: string, waitUntil: string | null): void => scope.store.mirror.putSyncRow({ ...(rowNamed(scope, list) ?? emptySyncRow(scope.remote, list)), waitUntil });

/** Takes the answered items off the row for good, whatever the answers held, and puts the missed ones behind the others. */
function keepAnswered(scope: BackfillScope, list: string, asked: ReadonlySet<string>, missed: ReadonlySet<string>): void {
  const row = rowNamed(scope, list)!;
  const held = missedOf(row);
  const left = [...held.filter((entry) => !asked.has(entry.remoteId)), ...held.filter((entry) => asked.has(entry.remoteId) && missed.has(entry.remoteId))];
  scope.store.mirror.putSyncRow({ ...row, resume: left.length === 0 ? null : JSON.stringify(left) });
}

const readBackfill = (kind: ReadKind): BackfillKind => ({
  name: kind.name,
  what: kind.what,
  beforeFold(scope, now) {
    const { isCurrent, items: owed } = listingOf(scope, kind);
    if (isCurrent) return;
    scope.store.mirror.putSyncRow({ ...(rowNamed(scope, kind.row) ?? emptySyncRow(scope.remote, kind.row)), tag: kind.covers?.name ?? null, fullPassAt: now.toISOString(), resume: owed.length === 0 ? null : JSON.stringify(owed) });
  },
  owed(scope, authors) {
    const { mine, others } = itemsOwed(scope, kind, authors);
    return { owed: mine.length, all: mine.length + others.length };
  },
  requests: (owed) => Math.ceil(owed / DETAILS_BATCH),
  async run(scope, authors, repo, ask, clock) {
    const { mine } = itemsOwed(scope, kind, authors);
    const ran: Ran = { read: 0, requests: 0, stopped: null };
    for (let at = 0; at < mine.length && ran.stopped === null; at += DETAILS_BATCH) {
      const batch = mine.slice(at, at + DETAILS_BATCH);
      const answer = await readDetailsInScope(scope.store, { repo, ask, ids: batch.map((entry) => entry.remoteId), now: clock(), without: kind.without, listFields: kind.listFields });
      scope.store.transaction(() => {
        kind.keep(scope, batch, answer.found);
        keepAnswered(scope, kind.row, new Set(batch.map((entry) => entry.remoteId)), new Set(answer.missed));
        keepWait(scope, kind.row, answer.failure?.waitUntil ?? null);
      });
      ran.read += batch.length - answer.missed.length;
      ran.requests += answer.requests;
      ran.stopped = answer.failure === null ? null : `${answer.failure.cannot}: ${answer.failure.why}`;
    }
    return ran;
  },
});

const GITHUB_FIELDS = readBackfill({
  name: "github-fields",
  what: "the commit ids, size, merge state, reactions, reviews and resolved review threads of held pull requests, and the pin, linked branches and duplicate of held issues",
  row: GITHUB_FIELDS_ROW,
  lacking: (store, repoId) => store.mirror.detailsUnread(repoId),
  keep({ store, path, settings }, batch, found) {
    // A finished run of checks is news, told where a poll reads it, so a pull request's checks are left as they are.
    const quiet = new Map([...found].map(([remoteId, details]) => [remoteId, { ...details, checks: undefined }]));
    // Its reviews are from before the record kept them, so they are marked past and the planner is not told of them.
    new Folder(store, path, false, settings).settle(batch, quiet, true);
  },
});

const CHANGE_ACCOUNTS = readBackfill({
  name: "change-accounts",
  what: "the newest timeline items of held issues and pull requests, and names the login that made each change the record holds with none, where the kind and time match",
  row: CHANGE_ACCOUNTS_ROW,
  lacking: (store, repoId) => store.mirror.changesUnnamed(repoId, NAMED_COLUMNS),
  without: ALL_BUT_TIMELINE,
  keep({ store, settings }, batch, found) {
    for (const { kind, remoteId } of batch) {
      const timeline = found.get(remoteId)?.timeline;
      const held = timeline === undefined ? null : store.mirror.findMirrored(kind, remoteId);
      if (held === null) continue;
      const readAt = String(held.remote_updated_at);
      const seen = nameHeldChanges(store, kind, held.id, timeline!).map(({ login, at }) => ({ login, role: null, at: at ?? readAt, readAt, news: false }));
      store.accounts.recordSeen(syncerActor(null), String(held.repo_id), seen, loginsOf(settings.account));
    }
  },
});

const LIST_FIELDS = readBackfill({
  name: "list-fields",
  what: "the author, description, title, branches, author's role, times, lock and review requests of pull requests, and the author, role, times, lock, reactions and sub-issue counts of issues, held from before the record kept what a list gives",
  row: LIST_FIELDS_ROW,
  lacking: (store, repoId) => store.mirror.listFieldsLacking(repoId),
  covers: { name: "own-author", lacks: ({ kind, author, ours }) => kind === "pull_request" && ours && author === null },
  without: ALL_BUT_LIST_FIELDS,
  listFields: true,
  // Written by the fold a poll writes through, which fills only what a row lacks: old data, so the planner is told nothing of it.
  keep: ({ store, path, settings }, batch, found) => new Folder(store, path, false, settings).fillListed(batch, found),
});

const isUnlinked = ({ feature_id, task_id }: HeldPullRequest): boolean => feature_id === null && task_id === null;

/** The pull requests of the scope's repo; none when the record holds no such repo. */
function pullRequestsHeld({ store, path }: BackfillScope): HeldPullRequest[] {
  const repoId = store.findRepo(path);
  return repoId === null ? [] : store.mirror.heldPullRequests(repoId);
}

/** The pull requests of the scope's repo, those `authors` wrote or that are tmb's own work, and all; none while the `sync` setting takes no pull requests. */
function pullRequestsOf(scope: BackfillScope, authors: Authors): { mine: HeldPullRequest[]; all: HeldPullRequest[] } {
  const all = syncOf(scope.settings).pull_requests.enabled ? pullRequestsHeld(scope) : [];
  return { mine: all.filter(({ author, ours }) => authors === null || ours === 1 || (author !== null && authors.has(author.toLowerCase()))), all };
}

/** What the rule says of one pull request: how its one link is made, held or found, what its evidence names when it has none, and the tasks it is linked to. */
type Judged = { pullRequest: HeldPullRequest; linkSource: PullRequestLinkSource | null; match: EvidenceMatch | null; tasks: LinkedTask[] };

/** Applies the rule to one pull request: `write` keeps the links, else it only says them. */
function judge(store: Store, evidence: LinkEvidence, pullRequest: HeldPullRequest, write: boolean): Judged {
  const match = !isUnlinked(pullRequest) ? null : write ? linkByEvidence(store, syncerActor(null), evidence, pullRequest) : evidence.matchOf(pullRequest);
  const tasks = write ? linkTasks(store, syncerActor(null), evidence, pullRequest) : tasksByEvidence(store, evidence, pullRequest);
  return { pullRequest, linkSource: match !== null && "link" in match ? match.by : pullRequest.link_source, match, tasks };
}

/** Counts each pull request once, by the surest of its links. */
function countLinks(judged: readonly Judged[]): LinkCount {
  const count: LinkCount = { tmb: 0, commit: 0, branchName: 0, ambiguous: [], unlinked: 0, unreadLists: 0 };
  for (const { pullRequest, linkSource, match, tasks } of judged) {
    if (pullRequest.commits_cut === null) count.unreadLists += 1;
    const sources = [linkSource, ...tasks.map((task) => task.linkSource)];
    if (sources.includes("tmb")) count.tmb += 1;
    else if (sources.includes("commit")) count.commit += 1;
    else if (sources.includes("branch_name")) count.branchName += 1;
    else if (match !== null && "ambiguous" in match) count.ambiguous.push({ url: pullRequest.url, ...match });
    else count.unlinked += 1;
  }
  return count;
}

const PULL_REQUEST_LINKS: BackfillKind = {
  name: "pull-request-links",
  what: "the tasks, feature branches and reviews already in the record, and links each held pull request to the tasks whose commits it holds, and one with no link to the work its head commit or its head branch names",
  needsPullRequests: true,
  beforeFold(scope, now) {
    const row = scope.store.mirror.syncRows(scope.remote).find((each) => each.list === PULL_REQUEST_LINKS_ROW);
    if (row !== undefined && row.fullPassAt !== null) return;
    const held = pullRequestsHeld(scope).filter(isUnlinked).map(({ id }) => id);
    scope.store.mirror.putSyncRow({ ...(row ?? emptySyncRow(scope.remote, PULL_REQUEST_LINKS_ROW)), fullPassAt: now.toISOString(), resume: held.length === 0 ? null : JSON.stringify(held) });
  },
  // One judged before is owed again only once the record holds evidence that links it, and one with links to tasks not at all: a fold that changes it keeps them.
  owed(scope, authors) {
    const { store, remote } = scope;
    const { mine, all } = pullRequestsOf(scope, authors);
    if (all.length === 0) return { owed: 0, all: 0 };
    // Not listed yet, as in a dry run before the first poll: a listing would hold every one with no link.
    const waiting = linksListed(store, remote) ? notJudged(store, remote) : null;
    const evidence = store.mirror.linkEvidence();
    const owes = (pullRequest: HeldPullRequest): boolean => {
      if (isUnlinked(pullRequest)) {
        if (waiting === null || waiting.has(pullRequest.id)) return true;
        const match = evidence.matchOf(pullRequest);
        if (match !== null && "link" in match) return true;
      }
      return store.pullRequestTasks.list(pullRequest.id).length === 0 && tasksByEvidence(store, evidence, pullRequest).length > 0;
    };
    const owing = new Set(all.filter(owes));
    return { owed: mine.filter((each) => owing.has(each)).length, all: owing.size };
  },
  requests: () => 0,
  links(scope, authors) {
    const evidence = scope.store.mirror.linkEvidence();
    return countLinks(pullRequestsOf(scope, authors).mine.map((each) => judge(scope.store, evidence, each, false)));
  },
  // Every one is judged, not only those owed, so each run says how all of them stand.
  async run(scope, authors) {
    const { store, remote } = scope;
    return store.transaction(() => {
      const { mine } = pullRequestsOf(scope, authors);
      const evidence = store.mirror.linkEvidence();
      const links = countLinks(mine.map((each) => judge(store, evidence, each, true)));
      keepJudged(store, remote, mine.map(({ id }) => id));
      return { read: mine.length, requests: 0, stopped: null, links };
    });
  },
};

/** Every kind; a new one is one entry. */
const BACKFILLS: readonly BackfillKind[] = [GITHUB_FIELDS, PULL_REQUEST_LINKS, CHANGE_ACCOUNTS, LIST_FIELDS];
export const BACKFILL_KINDS: readonly string[] = BACKFILLS.map((kind) => kind.name);

/** The user's own logins on the remote, in lower case: the `account` setting's, else the sign-in a poll or an earlier run read; null when neither is known. */
const accountOf = ({ store, settings, remote }: BackfillScope): Authors => loginsOf(settings.account ?? keptBackfills(store, remote).account);
const authorsOf = (account: Authors, more: readonly string[] = []): Authors => (account === null ? null : new Set([...account, ...more.map((login) => login.toLowerCase())]));

/** Lets each kind see the record as it is before a poll's fold. Sends nothing. */
export function beforeBackfillFold(scope: BackfillScope, now: Date): void {
  for (const kind of BACKFILLS) kind.beforeFold(scope, now);
}

/** Counts what each kind owes the user's account and keeps it for the planner's session start. Sends nothing. */
export function countBackfills(scope: BackfillScope): void {
  const held = keptBackfills(scope.store, scope.remote).kinds;
  for (const kind of BACKFILLS) {
    const now = owedNow(scope, kind);
    if (now.owed > 0 || held[kind.name] !== undefined) keepBackfill(scope.store, scope.remote, kind.name, now);
  }
}

function owedNow(scope: BackfillScope, kind: BackfillKind): BackfillOwed {
  const account = accountOf(scope);
  const { owed } = kind.owed(scope, authorsOf(account));
  return { owed, requests: kind.requests(owed), what: kind.what, everyAuthor: account === null };
}

export type BackfillOptions = {
  /** Accounts covered beside the user's own. */
  authors?: readonly string[];
  /** Counts only: sends nothing and writes nothing. */
  dryRun?: boolean;
  askFor?: (repoDir: string) => Ask;
  now?: () => Date;
};
/** What a run, or its dry run, did in one repo: `left` counts the items other accounts wrote, `owed` what is still to read of those covered; `links` is how the kind that links leaves the pull requests, or would; `skipped` says that a setting left items out. */
export type BackfillOutcome = { remote: string; read: number; requests: number; left: number; owed: number; everyAuthor: boolean; stopped: string | null; links?: LinkCount; skipped?: string };
export type BackfillRefusal = { refused: string };

/** Said when a backfill meets the `sync` setting with pull requests off. */
const PULL_REQUESTS_OFF = "pull request sync is off (sync.pull_requests.enabled is false)";

/**
 * Opens the record for the repo `folder` is in and does `work` on it, or says why there is nothing to work on, as `refuses`
 * may for the settings in force there. With `write` false it lists nothing in the record first.
 */
async function inRepo<T>(projectDir: string, folder: string, now: Date, work: (scope: BackfillScope, repo: Repo, dir: string) => T | Promise<T>, write = true, refuses: (settings: Settings) => string | null = () => null): Promise<T | BackfillRefusal> {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return { refused: opened.error.message };
  const { store } = opened;
  try {
    const own = repoOf(store, projectDir, folder);
    const settings = settingsSynced(projectDir, readSettings(store))(own?.name ?? null);
    if (!syncerRuns(settings)) return { refused: "sync is off" };
    const why = refuses(settings);
    if (why !== null) return { refused: why };
    if (own === null) return { refused: "this folder is in no repo tmb works in; run it in the repo's own folder" };
    const repo = issueRepoOf(own.dir, issueRemoteOf(settings, own.name));
    if (repo === null) return { refused: "this repo's issues come from no GitHub repository" };
    const path = own.name ?? ".";
    const remote = remoteName(repo);
    const scope = { store, settings, path, remote };
    if (write) {
      store.mirror.remoteOf(syncerActor(null), remote, path);
      beforeBackfillFold(scope, now);
    }
    return await work(scope, repo, own.dir);
  } finally {
    store.close();
  }
}

/** What each kind owes in the repo `folder` is in, counted now. Sends nothing. */
export function listBackfills(projectDir: string, folder: string): Promise<(BackfillOwed & { kind: string })[] | BackfillRefusal> {
  return inRepo(projectDir, folder, new Date(), (scope) => {
    countBackfills(scope);
    return BACKFILLS.map((kind) => ({ kind: kind.name, ...owedNow(scope, kind) }));
  });
}

/** Keeps the Human's no to a kind, for the repo `folder` is in: the planner is told of it again only once more is owed. */
export function declineBackfill(projectDir: string, folder: string, name: string): Promise<{ owed: number } | BackfillRefusal> {
  return inRepo(projectDir, folder, new Date(), (scope) => {
    countBackfills(scope);
    keepDecline(scope.store, scope.remote, name);
    return { owed: keptBackfills(scope.store, scope.remote).kinds[name]?.owed ?? 0 };
  });
}

/** The login `gh` is signed in as on the repo's host, or why it could not be read, with the wait the remote asked for. */
async function signedInAs(repo: Repo, ask: Ask, now: Date): Promise<{ login: string } | (BackfillRefusal & { waitUntil: string | null })> {
  const answer = await ask({ host: repo.host, path: "user" });
  const refusal = refusalOf(answer, repo, now);
  if (refusal !== null) return { refused: `the signed-in account could not be read: ${refusal.cannot}: ${refusal.why}`, waitUntil: refusal.waitUntil };
  let login: unknown = null;
  try {
    login = answer.sent ? (JSON.parse(answer.body) as { login?: unknown } | null)?.login : null;
  } catch {
    // Said below, as for an answer with no login.
  }
  return typeof login === "string" && login !== "" ? { login } : { refused: "the remote's answer named no signed-in account; set the account setting", waitUntil: null };
}

/**
 * Runs one kind for the repo `folder` is in, over the items the user's account and `authors` wrote. It stops at the
 * first refusal, and what was not answered stays owed. A wait the remote asks for is kept, and while one on this repo lasts it asks nothing.
 */
export function runBackfill(projectDir: string, folder: string, name: string, options: BackfillOptions = {}): Promise<BackfillOutcome | BackfillRefusal> {
  const clock = options.now ?? (() => new Date());
  const kind = BACKFILLS.find((each) => each.name === name);
  if (kind === undefined) return Promise.resolve({ refused: `no backfill named ${name}` });
  const pullRequestsOff = (settings: Settings): boolean => !syncOf(settings).pull_requests.enabled;
  return inRepo(projectDir, folder, clock(), async (scope, repo, dir) => {
    const { store, remote } = scope;
    const ask = (options.askFor ?? askThroughGh)(dir);
    let account = accountOf(scope);
    let requests = 0;
    const everyones = kind.owed(scope, null).owed;
    // A run that sends nothing waits for nothing.
    if (options.dryRun !== true && everyones > 0 && (account === null || kind.requests(everyones) > 0)) {
      const wait = store.mirror.syncRows(remote).flatMap((row) => row.waitUntil ?? []).sort().at(-1);
      if (wait !== undefined && Date.parse(wait) > clock().getTime()) return { refused: `the remote asked for a wait until ${wait}` };
      if (account === null) {
        const signedIn = await signedInAs(repo, ask, clock());
        if ("refused" in signedIn) {
          keepWait(scope, GITHUB_FIELDS_ROW, signedIn.waitUntil);
          return { refused: signedIn.refused };
        }
        account = loginsOf(signedIn.login);
        requests += 1;
        keepBackfillAccount(store, remote, signedIn.login);
      }
    }
    const authors = authorsOf(account, options.authors);
    const before = kind.owed(scope, authors);
    const everyAuthor = authors === null;
    const left = before.all - before.owed;
    const skipped = pullRequestsOff(scope.settings) ? { skipped: `no pull request was read: ${PULL_REQUESTS_OFF}` } : {};
    if (options.dryRun === true) return { remote, read: 0, requests: kind.requests(before.owed), left, owed: before.owed, everyAuthor, stopped: null, links: kind.links?.(scope, authors), ...skipped };
    const ran = await kind.run(scope, authors, repo, ask, clock);
    countBackfills(scope);
    return { remote, read: ran.read, requests: requests + ran.requests, left, owed: kind.owed(scope, authors).owed, everyAuthor, stopped: ran.stopped, links: ran.links, ...skipped };
  }, options.dryRun !== true, (settings) => (kind.needsPullRequests === true && pullRequestsOff(settings) ? `${PULL_REQUESTS_OFF}, so no pull request was linked` : null));
}
