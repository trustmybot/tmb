// `tmb sync`: poll every repo's remote now, at the Human's request (trustmybot/tmb#70). The request
// skips the two-minute floor between polls, never another poll's live claim or the remote's own wait.
import { parseArgs } from "node:util";
import { activityProbeOf, HOST_ADAPTERS, sessionWakersOf, splitReaderOf } from "../../adapters/index.ts";
import { counted, openProjectStore, projectRootOf, type PushedMarksOptions, type RemoteIssueWriter, type Store, runningName, sendPushedMarks, withoutKeys } from "../../engine/index.ts";
import { BACKFILL_KINDS, type BackfillOutcome, type LinkCount, copyPrices, type CopyPricesOptions, declineBackfill, listBackfills, remoteIssueWriter, runBackfill, runListener, type RunListenerOptions, type SyncOptions, type SyncOutcome, syncerActor, syncProject } from "../../syncer/index.ts";
import { listed, managedBotobProvider, ParsedCommand, parseWithJson, type Runtime, UsageError } from "../program/index.ts";
import { connectionsOf } from "./connections.ts";
import { cannotOpenLine, taskTitle } from "./record.ts";
import { pendingJson, runPending } from "./sync-pending.ts";

/** What the command lets a test set: how each repo's remote is asked, and the clock; for `listen`, the listener's seams and what makes the BoToB provider; for `prices`, how the file is read; for `marks`, the clock, the pauses and the send; for `pending`, how an answer reaches the remote. */
export type SyncCommandOptions = Pick<SyncOptions, "askFor" | "sendFor" | "now"> & { listener?: Omit<RunListenerOptions, "signal" | "log">; botobProvider?: typeof managedBotobProvider; prices?: CopyPricesOptions; marks?: Omit<PushedMarksOptions, "log">; remoteIssues?: RemoteIssueWriter };

/** Plain `tmb sync` polls; `tmb sync listen` runs the session listener; `tmb sync prices` copies the price file; `tmb sync marks` sends the review marks a push's commits waited with; `tmb sync backfill` lists or runs the backfills; `tmb sync pending` lists the Human's changes GitHub did not take, and asks about each. */
type SyncAction = "poll" | "listen" | "prices" | MarksCall | PendingCall | BackfillCall;
/** The repo's folder and the pushed commits. */
type MarksCall = { marksIn: string; commits: string[] };
type PendingCall = { pending: true; json: boolean };
/** A `tmb sync backfill`: with no kind it lists them all. */
type BackfillCall = { kind: string | null; authors: string[]; dryRun: boolean; decline: boolean };

export class SyncCommand extends ParsedCommand<SyncAction> {
  readonly name = "sync";
  readonly summary = "Bring the remote's changes into the record now";
  readonly listing = listed("Work");
  override readonly actions = ["pending", "prices", "backfill", "listen", "marks"] as const;

  constructor(
    private readonly runtime: Runtime,
    private readonly options: SyncCommandOptions = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb sync                  Poll every repo's remote now and fold its changes into the record,
                            then send what sync.issues.push names, and count the issues and comments
                            posted, then the posts GitHub refused and those still waiting.
                            Skips the two-minute floor between polls, never another poll's
                            claim or the remote's own wait. Prints one line per repo, and one
                            more for a repo whose sync setting has no effect on what is
                            read; exits 1 when a repo's remote could not be read (an
                            origin not on GitHub has nothing to sync and exits 0)
  tmb sync pending [--json] List your changes to GitHub's issues that GitHub did not take: the
                            issue, the field, both values, since when and why. On a terminal
                            it asks about each: keep yours, keep GitHub's or decide later, or
                            take back one that waits for GitHub. With --json, or with no
                            terminal, it only lists. Exits 1 when an answer could not be
                            carried out. It first lists the issues, notes and decisions
                            queued for GitHub that wait or were refused, each with why, and
                            asks nothing about them. Before all of that come the edits somebody
                            else made on GitHub of your own texts, with both texts and who edited
                            it when: keep yours, take GitHub's or decide later. After those come
                            the outcomes somebody else ticked, to confirm before tmb closes
                            their issue
  tmb sync prices           Copy what is new in tmb's public price file into the record now, for
                            the models your runs and sessions used, and split older usage stored
                            as totals only from the host's transcripts, so it can be priced. tmb
                            does it by itself once a day, and once a model is first used. Prints
                            one line; exits 1 when the prices could not be copied
  tmb sync backfill [<kind>] [--author <login>]... [--dry-run | --decline]
                            Fill past data the record lacks, for this folder's repo and the items
                            your own account wrote, and those of each --author. No backfill starts
                            by itself. With no kind, list each with what it owes and costs.
                            --dry-run says what it would do, and sends and writes nothing;
                            --decline keeps your no, so the planner names it again only once
                            more is owed. After a rate limit it asks nothing before the time
                            the remote named. Exits 1 when it stopped before the end; the rest stays owed
  tmb sync listen           Run the session listener in the foreground. Started by tmb itself
                            when a session opens, never typed by the user: it waits for the
                            remote's events on the open pull requests of tmb's own work and
                            ends when its lease runs out, its claim is taken, or 24 hours pass.
                            While wake_from names a login it stays as long as a session is
                            open, and wakes the sessions such a login's comment is for
  tmb sync marks <repo folder> <commit>...
                            Send the review marks of these commits to GitHub, trying again for
                            about two minutes while GitHub lacks a commit or cannot be reached.
                            Started by tmb itself when a push brings a commit whose mark waits,
                            never typed by the user`;
  }

  protected parse(args: readonly string[]): SyncAction {
    if (args[0] === "backfill") return parseBackfill(args.slice(1));
    if (args[0] === "pending") {
      const { values, positionals } = parseWithJson(args.slice(1), {});
      if (positionals.length > 0) throw new UsageError(`sync pending takes no arguments, got ${positionals.join(" ")}`);
      return { pending: true, json: values.json === true };
    }
    const { positionals } = parseArgs({ args: [...args], options: {}, allowPositionals: true, strict: true });
    const [action, ...rest] = positionals;
    if (action === undefined) return "poll";
    if (action === "marks") {
      const [marksIn, ...commits] = rest;
      if (marksIn === undefined || commits.length === 0) throw new UsageError("sync marks needs the repo's folder and the commits");
      return { marksIn, commits };
    }
    if (action !== "listen" && action !== "prices") throw this.actionError(action);
    if (rest.length > 0) throw new UsageError(`sync ${action} takes no arguments, got ${rest.join(" ")}`);
    return action;
  }

  protected async execute(action: SyncAction): Promise<number> {
    if (action === "listen") return this.listen();
    if (action === "prices") return this.copyPrices();
    if (typeof action !== "string" && "marksIn" in action) return this.sendMarks(action);
    if (action !== "poll") return "pending" in action ? this.pending(action) : this.backfill(action);
    const outcomes = await syncProject(projectRootOf(this.runtime.cwd()), { ...this.options, force: true });
    for (const outcome of outcomes) {
      this.runtime.out(withoutKeys(syncLine(outcome)));
      if (outcome.noEffect !== undefined) this.runtime.out(outcome.noEffect);
    }
    return outcomes.every(polled) ? 0 : 1;
  }

  /** Copies the price file, whatever the time of the last copy: TMB_NO_UPDATE stops only the copies tmb starts by itself. */
  private async copyPrices(): Promise<number> {
    const copy = await copyPrices(projectRootOf(this.runtime.cwd()), { splitsOf: splitReaderOf(HOST_ADAPTERS), ...this.options.prices });
    if (!copy.ok) {
      this.runtime.out(`prices: not copied: ${withoutKeys(copy.why)}`);
      return 1;
    }
    const failed = copy.splitFailure === undefined ? "" : `; ${withoutKeys(copy.splitFailure)}`;
    this.runtime.out(`prices: rows added: ${copy.added.rows}, exchange days added: ${copy.added.days}, runs and sessions split: ${copy.split}${failed}`);
    return 0;
  }

  /** Sends the marks a push's commits waited with; its lines go to its log. */
  private async sendMarks({ marksIn, commits }: MarksCall): Promise<number> {
    await sendPushedMarks(projectRootOf(this.runtime.cwd()), syncerActor(null), marksIn, commits, { ...this.options.marks, log: (line) => this.runtime.out(withoutKeys(line)) });
    return 0;
  }

  /** Lists the Human's changes GitHub did not take, and asks about each when a person is at both ends. */
  private async pending({ json }: PendingCall): Promise<number> {
    const projectDir = projectRootOf(this.runtime.cwd());
    const { output } = this.runtime;
    const opened = openProjectStore(projectDir, { create: false });
    if (!opened.ok) {
      output.err(cannotOpenLine(projectDir, opened.error));
      return 1;
    }
    const { store } = opened;
    const terminal = json ? null : this.runtime.terminal();
    try {
      if (json) {
        output.out(pendingJson(store));
        return 0;
      }
      return await runPending({ store, projectDir, remoteIssues: this.options.remoteIssues ?? remoteIssueWriter(projectDir), output, ask: terminal?.ask ?? null });
    } finally {
      terminal?.close();
      store.close();
    }
  }

  /** Lists the backfills, runs one or keeps the Human's no to it, for the repo of the folder the command runs in. */
  private async backfill({ kind, authors, dryRun, decline }: BackfillCall): Promise<number> {
    const folder = this.runtime.cwd();
    const projectDir = projectRootOf(folder);
    const say = (line: string): void => this.runtime.out(line);
    const refused = (why: string): number => (say(`backfill: ${withoutKeys(why)}`), 1);
    if (kind === null) {
      const kinds = await listBackfills(projectDir, folder);
      if ("refused" in kinds) return refused(kinds.refused);
      for (const each of kinds) say(`${each.kind}: ${counted(each.owed, "item")} owed${each.everyAuthor ? ", whoever wrote them" : ""}, ${counted(each.requests, "request")}: ${each.what}`);
      return 0;
    }
    if (decline) {
      const kept = await declineBackfill(projectDir, folder, kind);
      if ("refused" in kept) return refused(kept.refused);
      say(`${kind}: declined at ${counted(kept.owed, "item")} owed; the planner names it again only once more is owed`);
      return 0;
    }
    const outcome = await runBackfill(projectDir, folder, kind, { authors, dryRun, askFor: this.options.askFor, now: this.options.now });
    if ("refused" in outcome) return refused(outcome.refused);
    say(`${kind} (${outcome.remote}): ${outcome.links !== undefined ? linksLine(outcome, outcome.links, dryRun) : dryRun ? dryRunLine(outcome) : ranLine(outcome)}`);
    const ambiguous = outcome.links?.ambiguous ?? [];
    if (ambiguous.length > 0) {
      const opened = openProjectStore(projectDir, { create: false });
      try {
        for (const { url, by, ambiguous: work } of ambiguous) say(`  ambiguous: ${url}: its ${by === "commit" ? "head commit" : "head branch"} names ${namedWork(work, opened.ok ? opened.store : null)}`);
      } finally {
        if (opened.ok) opened.store.close();
      }
    }
    if ((outcome.links?.unreadLists ?? 0) > 0) say(`  not read: the commit list of ${counted(outcome.links!.unreadLists, "pull request")}, matched by head commit and branch name only; tmb sync backfill github-fields reads it`);
    if (outcome.skipped !== undefined) say(`  ${outcome.skipped}`);
    return outcome.stopped === null ? 0 : 1;
  }

  /** Runs the listener until it ends, or until the process is asked to stop; its lines go to its log. */
  private async listen(): Promise<number> {
    const stop = new AbortController();
    void this.runtime.untilStopped().then(() => stop.abort());
    // What tells an idle session from a closed one, as the tool server is handed it.
    const signs = { activity: activityProbeOf(HOST_ADAPTERS), connections: (projectDir: string) => connectionsOf(this.runtime.updater())(projectDir) };
    const projectDir = projectRootOf(this.runtime.cwd());
    const { stateDir, program } = this.runtime.updaterOptions();
    const botob = (this.options.botobProvider ?? managedBotobProvider)({ projectDir, stateDir, env: this.runtime.env, installedDev: this.runtime.compiled && program?.channel === "dev" });
    const ended = await runListener(projectDir, { signs, wakers: sessionWakersOf(HOST_ADAPTERS), botob, ...this.options.listener, signal: stop.signal, log: (line) => this.runtime.out(withoutKeys(line)) });
    return ended.end === "no_record" ? 1 : 0;
  }
}

function parseBackfill(args: readonly string[]): BackfillCall {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { author: { type: "string", multiple: true, default: [] }, "dry-run": { type: "boolean", default: false }, decline: { type: "boolean", default: false } },
    allowPositionals: true,
    strict: true,
  });
  const [kind = null, ...rest] = positionals;
  if (rest.length > 0) throw new UsageError(`sync backfill takes one kind, got ${positionals.join(" ")}`);
  if (kind !== null && !BACKFILL_KINDS.includes(kind)) throw new UsageError(`no backfill named ${kind}; the kinds are ${BACKFILL_KINDS.join(", ")}`);
  const call = { kind, authors: values.author, dryRun: values["dry-run"], decline: values.decline };
  if (kind === null && args.length > 0) throw new UsageError(`sync backfill needs a kind with an option: ${BACKFILL_KINDS.join(", ")}`);
  if (call.decline && (call.dryRun || call.authors.length > 0)) throw new UsageError("sync backfill --decline takes no other option");
  if (call.authors.some((login) => login.trim() === "")) throw new UsageError("sync backfill --author needs a login");
  return call;
}

const leftLine = (left: number): string => `${left} left, as another account wrote them (--author <login> covers one)`;

const whoseLine = ({ left, everyAuthor }: BackfillOutcome): string => (everyAuthor ? "the user's account is not known yet, so this counts everyone's items, and the run covers only theirs" : leftLine(left));

function dryRunLine(outcome: BackfillOutcome): string {
  return `would read ${counted(outcome.owed, "item")} in ${counted(outcome.requests, "request")}; ${whoseLine(outcome)}`;
}

/** How a run of the backfill that links leaves the pull requests it covers, or its dry run would. */
function linksLine(outcome: BackfillOutcome, { tmb, commit, branchName, ambiguous, unlinked }: LinkCount, dryRun: boolean): string {
  return `${dryRun ? "would leave linked" : "linked"}: ${tmb} by tmb, ${commit} by commit and ${branchName} by branch name in ${counted(outcome.requests, "request")}; ${ambiguous.length} ambiguous and ${unlinked} with no evidence, left unlinked; ${whoseLine(outcome)}`;
}

const namedWork = ({ tasks, features }: { tasks: string[]; features: string[] }, store: Store | null): string => [...tasks.map((id) => `task "${store === null ? "title unavailable" : taskTitle(store, id)}"`), ...features.map((name) => `feature branch ${name}`)].join(", ");

function ranLine({ read, requests, left, owed, stopped }: BackfillOutcome): string {
  return `read ${counted(read, "item")} in ${counted(requests, "request")}; ${leftLine(left)}; ${owed} still owed${stopped === null ? "" : `; stopped: ${stopped}`}`;
}

/** True when the poll read the remote, or rightly did not: held by a claim or the remote's wait, sync off, or an origin not on GitHub, which has nothing to sync. */
function polled(outcome: SyncOutcome): boolean {
  return outcome.ok || outcome.cannot === "held" || outcome.cannot === "off" || outcome.cannot === "not_github";
}

/** What is queued of a repo and not on GitHub, as the end of its line; nothing when nothing is. */
function queuedText({ refusedPosts = 0, waitingPosts = 0 }: SyncOutcome): string {
  const counts = [...(refusedPosts === 0 ? [] : [`${counted(refusedPosts, "post")} refused`]), ...(waitingPosts === 0 ? [] : [`${counted(waitingPosts, "post")} waiting`])];
  return counts.length === 0 ? "" : `, ${counts.join(", ")} (\`${runningName()} sync pending\` says why)`;
}

/** One repo's line: what changed, until when it is held, or why it was not read, then what of it is not posted. */
export const syncLine = (outcome: SyncOutcome): string => `${polledText(outcome)}${queuedText(outcome)}`;

function polledText(outcome: SyncOutcome): string {
  const where = outcome.remote === null ? outcome.repo : `${outcome.repo} (${outcome.remote})`;
  if (outcome.ok) {
    const { created, updated, skipped } = outcome.count;
    return `${where}: ${outcome.changed ? "changed" : "unchanged"}, ${created} created, ${updated} updated, ${skipped} skipped${outcome.posted === undefined ? "" : `, ${counted(outcome.posted, "issue")} posted`}${outcome.postedComments === undefined ? "" : `, ${counted(outcome.postedComments, "comment")} posted`}`;
  }
  if (outcome.cannot === "held") return `${where}: held until ${outcome.until} (${outcome.why})`;
  if (outcome.cannot === "not_github") return `${where}: not_github: ${outcome.why}, so there is nothing to sync`;
  return `${where}: ${outcome.cannot}: ${outcome.why}`;
}
