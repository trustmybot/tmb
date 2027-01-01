// The rule on a change of the Human's that GitHub did not take at once (docs/architecture/TRAJECTORY.md, "A change the remote did not
// take yet is kept"), tried in every short order of events, and not only in the orders someone thought of. GitHub is a stand-in that holds
// one issue: no network, no `gh`.
//
// What is right is judged from the test's own small account (`Account`): who set each value on GitHub and when, which of GitHub's values
// the Human was last shown and as of when, which sends lost their answer, and what the Human asks for now. None of it is read from the
// guards (`remote_guards`) or anything else the code decides by.
//
// A sync of another process can run while a write is on its way, before it lands or after it, whether its answer comes or is lost.
//
// Two calls that overlap are tried apart, each pair once from each of five starts: an edit, an answer to a conflict or a sync's send of what
// waits, and beside it a second edit, a sync or tmb's own move of the status, begun during its read or its send, each with every way it can
// go. A second edit is over before the older call is, or its read or its send ends only after it. One second edit sets the value back to the
// one the issue shows: while the older change is on its way that is an edit too, and GitHub ends with it.
//
// Cut from the space, to keep the test short: the orders are of three events and not four, as a second edit and tmb's move beside an edit
// are among the pairs; a pair is not followed by more events than the syncs that judge it; and a priority, a write of its own, has no
// pairs, and no sync beside its write. An edit GitHub takes only in part is tried of a state with its status alone, where GitHub drops the
// status, and with no sync beside it but in the pairs; one of labels or assignees is in pending-changes.test.ts. tmb's move never loses its answer: that it then looks like somebody's change is a limit the design accepts.
//
// Labels and a body, which merge, are tried in a play of their own (`MergePlay`), where the rule is that no name or line either side added is
// lost: a write replaces nothing of somebody else's but what the Human was shown and answered, or saw in the issue and took off themselves.
// The body has neighbouring lines, paragraphs that come and go with their blank line, and a line that stands twice. Where it may hold a send
// that got no answer, the Human is asked about it as a whole, by their text as typed.
//
// A body that settles an issue's outcomes is tried beside a state with its status, and the merge of the work, in a play of its own
// (`SettlingPlay`), where the rule is that tmb closes the issue against no wish of the Human's made with that body or later: a reopening, or a
// state named after the merge. One named before the merge holds nothing back. The outcome is ticked and unticked on both sides, and each
// settled stretch is judged by itself. One start is a tick that waits, which the Human may give up before it is sent. The clock moves on with every reading there, so two readings in one call never agree.
//
// Cut from that play, to keep the test short: an order is of three events, of which two may go wrong, or have a call of the Human's beside them,
// where the issue was open and its work merged first, and one elsewhere; and one that comes to the merge later than its first event tries fewer
// ways for a write to fail, and neither an untick of the Human's nor a status set back beside a tick. With each rule of the close undone in turn, these orders fail where the whole space of three events did.
// Left out too is what would only repeat: a way to go wrong where the write never came to that moment, the merge as the last event, as each
// state is judged by a merge that follows it, and the judging of a state judged before.
//
// Orders that lead to the same state are run on from there once: two states are the same when GitHub, the record, the kept changes and the
// account are, with each time replaced by its place among the others, as the code only asks which of two times is later.
//
// Each unit states how many events it runs over how many states (`Walked`), so a run that explores anything else fails. After a change to the
// events, to what tells two states apart or to what the code keeps, state the new counts.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { RemoteIssueWriter, Store } from "../../../src/engine/index.ts";
import { toIssue } from "../../../src/syncer/github.ts";
import { type Answer, type Ask, Folder, readDetails, writeIssue } from "../../../src/syncer/index.ts";
import { mergeSameTextsOnce } from "../../lib/merges-once.ts";
import { closeIssuesIfDone, moveIssues, runTool, sendPendingChanges } from "../../lib/record.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, openedStore, REMOTE, set, settings, setUpEachTest } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
// Bun keeps 20 prepared statements by default, fewer than an event runs, so most of the time went into preparing them again.
Database.MAX_QUERY_CACHE_SIZE = 1_000;
setUpEachTest();
mergeSameTextsOnce();
beforeEach(() => set("sync", { issues: { direction: "bidirectional", push: ["fields"] } }));

const realTicks = performance.now;
// `setSystemTime` leaves this clock running. The code then takes an event that lasts a real millisecond for one in which the machine's clock
// was put back, and dates its guard later, so how busy the machine is would decide which states are reached.
beforeEach(() => void (performance.now = () => Date.now()));
afterEach(() => void (performance.now = realTicks));

const HUMAN = { kind: "human" } as const;
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const START = Date.parse("2026-12-01T00:00:00Z");
/** The time between two events, in which GitHub's and this machine's clocks only go forward. */
const STEP_MS = 60_000;
/** Longer than the send of a run that was killed is waited for. */
const KILLED_FOR_MS = 180_000;
/** How much later than the issue's `updated_at` GitHub dates the event of a change of an issue field, as measured on 2026-12-24. */
const FIELD_EVENT_DELAY_MS = 2_000;
const offline: Answer = { sent: false, why: "no_network", said: "no route" };
const iso = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

type Values = Record<string, string | null>;
type PendingChange = ReturnType<Store["pendingChanges"]["list"]>[number];

const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const NETWORKS = ["well", "answer lost", "lost on its way", "out of reach"] as const;
/**
 * What becomes of the requests of one call: all is well, the write arrives and its answer is lost, the write is lost on its way, GitHub is out
 * of reach, it takes the state and drops the status, as for an account without triage access, it refuses the write for good or for its rate
 * limit, or the read, or the run is killed while it reads or while it sends.
 */
type Network = (typeof NETWORKS)[number] | "in part" | "refused" | "rate limited" | "read refused" | "killed at the read" | "killed at the send";
type When = "during the read" | "before it lands" | "after it landed";
/** How a call goes. `beside` is what another process does meanwhile; `hold` keeps the call's read or send on its way until it is over. */
type Sending = { network: Network; beside?: { when: When; run: () => Promise<void> }; hold?: { at: "read" | "send"; until: () => Promise<void> }; /** Set once a write of it, of which GitHub drops the status, changed the issue all the same. */ hasMoved?: true };
/** The ways a send can go, the plain one first, with a whole sync of another process while it is on its way or without. One lost on its way never lands, so a sync during it is always before that. */
type Way = { name: string; network: Network; sync?: When };
const SENDS: Way[] = [
  ...NETWORKS.map((network) => ({ name: network, network })),
  ...(["well", "answer lost"] as const).flatMap((network) => (["before it lands", "after it landed"] as const).map((sync) => ({ name: `${network}, a sync ${sync}`, network, sync }))),
  { name: "lost on its way, a sync during it", network: "lost on its way", sync: "before it lands" },
];
/** One more way for a write of a state with its status, the one value here GitHub can take a part of. */
const IN_PART: Way = { name: "in part", network: "in part" };
const alone = (network: Network): Sending => ({ network });

/** The ways the older of two overlapping calls can go, by when the other one begins. */
const OLDER: Record<When, Network[]> = {
  "during the read": ["well", "in part", "answer lost", "refused", "rate limited", "out of reach", "read refused", "killed at the read"],
  "before it lands": ["well", "in part", "answer lost", "lost on its way", "refused", "rate limited", "killed at the send"],
  "after it landed": ["well", "answer lost"],
};
/** The ways the second edit can go, by what is held of it until the older call is over; null is an edit that ends before that. */
const NEWER: { hold: "read" | "send" | null; networks: Network[] }[] = [
  { hold: null, networks: ["well", "in part", "out of reach", "refused", "rate limited", "killed at the read"] },
  { hold: "read", networks: ["well", "out of reach", "read refused"] },
  { hold: "send", networks: ["well", "in part", "answer lost", "refused", "rate limited"] },
];

/** How many events a walk runs, and how many states they lead to: the same on every run. */
type Walked = { events: number; states: number };

/**
 * One value that is changed as one: its fields as GitHub first holds them, the Human's edits, and other people's changes on GitHub.
 * The orders start where the record holds what GitHub does, and where the first of those changes was made and no sync read it yet.
 */
type Unit = { name: string; length: number; walked: Walked; /** How many pairs of overlapping calls are tried; left out where the unit has none. */ overlaps?: number; first: Values; edits: Values[]; others: Values[] };

const UNITS: Unit[] = [
  { name: "a title", length: 3, walked: { events: 1520, states: 556 }, overlaps: 1232, first: { title: "Old" }, edits: [{ title: "New" }, { title: "New 2" }], others: [{ title: "Theirs" }, { title: "Old" }] },
  {
    name: "a state with its status",
    length: 3,
    walked: { events: 3877, states: 1148 },
    overlaps: 1900,
    first: { state: "open", status: "todo" },
    edits: [{ state: "closed", status: "done" }, { state: "open", status: "in_progress" }, { state: "closed" }],
    others: [{ status: "done" }, { status: "todo" }, { state: "open" }, { state: "open", status: "todo" }],
  },
  { name: "a priority", length: 3, walked: { events: 878, states: 419 }, first: { priority: "high" }, edits: [{ priority: "low" }, { priority: "medium" }], others: [{ priority: "urgent" }, { priority: "high" }] },
];

const NAMES: Record<string, string> = { todo: "Todo", in_progress: "In progress", done: "Done", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
const wordOf = (name: string): string => Object.keys(NAMES).find((word) => NAMES[word] === name)!;

type Theirs = string | null | Values;
/** A change's value by the fields it names: a state goes with its status. */
const partsOf = (field: string, value: unknown): Values => (typeof value === "object" && value !== null ? (value as Values) : { [field]: value as string | null });

/** The issue on GitHub: its values, when it was last updated, and its timeline, which names no status. */
type GitHub = { values: Values; updatedAt: number; timeline: { __typename: string; at: number; to: string | null; by: string }[] };

/** The test's own account of what happened, by field where it says so. */
type Account = {
  /** Who set the value GitHub holds, and when. */
  setBy: Record<string, { who: "me" | "other"; at: number }>;
  /** Every value GitHub held, and since when. */
  history: { at: number; values: Values }[];
  /** GitHub's value the Human was last shown, and the time it was GitHub's. */
  shown: Record<string, { value: string | null; at: number }>;
  /** When the record last took the issue from GitHub, by a sync or by GitHub's answer to a call. */
  recordReadAt: Record<string, number>;
  /** Each send whose answer never came, by when it was over: what was read before that says nothing of what it did. */
  unheard: { at: number }[];
  /** What the Human asks for now; null once it was taken back or settled. */
  asks: Asked | null;
  /** The last thing asked for and not taken back or refused, however it ended. */
  owed: Asked | null;
  /** When the Human last asked for anything. */
  askedAt: number;
  /** When someone last changed the value on GitHub. */
  othersAt: number;
  /** The token of the last conflict a call was refused with. */
  token: string | null;
};

/** What the account said before a call that may come to nothing. */
type Earlier = Pick<Account, "asks" | "owed" | "shown">;
/**
 * One call for these values; `seenAt` is the time of the GitHub value the Human saw then. `isOver` once its answer said it is neither made nor
 * kept, `gaveWay` where it said so for a later one, and `isInPart` once GitHub took a part of it, which ends it and all before it.
 */
type Asked = { values: Values; at: number; seenAt: number; before: Earlier; /** Set where it asks for the value the issue shows, while an older change of it is on its way. */ isSetBack?: true; isOver?: true; gaveWay?: true; isInPart?: true };
type World = { now: number; github: GitHub; account: Account };
type Snapshot = { world: World; issue: Record<string, unknown>; rows: Record<string, Record<string, unknown>[]> };
/** The tables that hold what the code keeps of a change, whole. */
const TABLES = ["pending_changes", "remote_guards"];
/** `plain`: the event this one differs from only in how its write goes, so the two come to the same where that one sent none. */
type Event = { name: string; run: () => Promise<void>; plain?: string };

type RecordDb = { query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } };
const dbOf = (store: Store): RecordDb => (store as unknown as { log: { db: RecordDb } }).log.db;

/** Keeps every write of the test in one transaction that is never committed, and all of it in memory, so no event waits for the disk. */
function holdOpen(db: RecordDb): void {
  for (const pragma of ["temp_store = MEMORY", "cache_size = -200000", "cache_spill = OFF"]) db.query(`PRAGMA ${pragma}`).run();
  db.query("BEGIN").run();
}

/** Runs `each` on a copy of the play's world, then puts the record, its history too, and that world back. The events named before it can so be run after it. */
async function trial(db: RecordDb, play: { world: { now: number } }, each: () => Promise<void>): Promise<void> {
  const { world } = play;
  play.world = structuredClone(world);
  db.query("SAVEPOINT trial").run();
  try {
    await each();
  } finally {
    db.query("ROLLBACK TO trial").run();
    db.query("RELEASE trial").run();
    play.world = world;
    setSystemTime(new Date(world.now));
  }
}

/** One issue on the stand-in and in a record, on which the events of an order are played, and which can be put back to an earlier state. */
class Play {
  world!: World;
  readonly wrong: string[] = [];
  /** Whether the event under way sent a write. */
  hasSent = false;
  /** How many calls of the Human's are under way. */
  private underWay = 0;
  /** Whether a sync's write is under way. */
  private isSyncSending = false;
  /** The Human's calls of the event under way, the oldest first. */
  private calls: Asked[] = [];
  /** The rows a sync of the event under way sent and GitHub took. */
  private landed: string[] = [];
  private readonly db: RecordDb;
  private readonly settings = settings();
  private issueId = "";
  /** The states after one sync that a second one left as they should be. */
  private readonly rests = new Set<string>();

  constructor(private readonly store: Store, private readonly unit: Unit) {
    this.db = dbOf(store);
    holdOpen(this.db);
  }

  /** Runs `each` from the state the play is in, and comes back to it. */
  trial(each: () => Promise<void>): Promise<void> {
    this.wrong.length = 0;
    return trial(this.db, this, each);
  }

  async begin(): Promise<void> {
    const { first } = this.unit;
    const each = <T>(value: T) => Object.fromEntries(Object.keys(first).map((field) => [field, value]));
    this.world = {
      now: START,
      github: { values: { title: "Old", state: "open", status: "todo", priority: "high", ...first }, updatedAt: START, timeline: [] },
      account: {
        setBy: each({ who: "other" as const, at: START }),
        history: [{ at: START, values: { ...first } }],
        shown: Object.fromEntries(Object.entries(first).map(([field, value]) => [field, { value, at: START }])),
        recordReadAt: each(START),
        unheard: [],
        asks: null,
        owed: null,
        askedAt: 0,
        othersAt: 0,
        token: null,
      },
    };
    await this.at(() => this.poll());
    this.issueId = String(this.store.mirror.findMirrored("issue", "I1")!.id);
  }

  snapshot(): Snapshot {
    return {
      world: structuredClone(this.world),
      issue: this.db.query("SELECT * FROM issues WHERE id = ?").get(this.issueId) as Record<string, unknown>,
      rows: Object.fromEntries(TABLES.map((table) => [table, this.db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all() as Record<string, unknown>[]])),
    };
  }

  restore({ world, issue, rows }: Snapshot): void {
    this.world = structuredClone(world);
    this.wrong.length = 0;
    const columns = Object.keys(issue);
    const { title, body } = this.db.query("SELECT title, body FROM issues WHERE id = ?").get(this.issueId) as Record<string, unknown>;
    this.db.query(`UPDATE issues SET ${columns.map((column) => `"${column}" = ?`).join(", ")} WHERE id = ?`).run(...columns.map((column) => issue[column]), this.issueId);
    // The write above goes past the store, which keeps the full-text index in step with these two; the record holds one issue, so it is soon made again.
    if (title !== issue.title || body !== issue.body) this.db.query("INSERT INTO search (search) VALUES ('rebuild')").run();
    for (const table of TABLES) {
      this.db.query(`DELETE FROM ${table}`).run();
      for (const row of rows[table]!) this.db.query(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
    }
  }

  /** Runs one event a step later than what came before it. */
  async at(run: () => Promise<void>): Promise<void> {
    this.world.now += STEP_MS;
    setSystemTime(new Date(this.world.now));
    this.hasSent = false;
    this.calls = [];
    this.landed = [];
    await run();
    for (const [at, { values, gaveWay }] of this.calls.entries()) {
      if (gaveWay && this.calls.slice(at + 1).every(({ isOver }) => isOver)) this.wrong.push(`the change to ${JSON.stringify(values)} gave way to a later one, which came to nothing itself`);
    }
    for (const id of this.landed) {
      const { value, state, why } = this.store.pendingChanges.get(id)!;
      if (state !== "applied") this.wrong.push(`a sync's send of ${JSON.stringify(value)} landed, and its row says ${state} (${why})`);
    }
  }

  // --- GitHub ---------------------------------------------------------------------------

  private tick(): number {
    this.world.now += 1_000;
    setSystemTime(new Date(this.world.now));
    return this.world.now;
  }

  private raw(): Record<string, unknown> {
    const { values, updatedAt } = this.world.github;
    return {
      node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: values.title, body: "", state: values.state, state_reason: null, status: { name: NAMES[values.status!] },
      issue_field_values: [{ issue_field_id: 7, issue_field_name: "Priority", data_type: "single_select", single_select_option: { name: NAMES[values.priority!] } }],
      labels: [], assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: iso(START), updated_at: iso(updatedAt),
    };
  }

  private async answerTo(request: Parameters<Ask>[0], network: Network): ReturnType<Ask> {
    if (network === "out of reach") return offline;
    if (network === "read refused") return { sent: true, status: 404, headers: {}, body: JSON.stringify({ message: "Not Found" }) };
    if (request.graphql !== undefined) {
      const node = ({ __typename, at, to, by }: GitHub["timeline"][number]) => ({ __typename, createdAt: iso(at), actor: { login: by }, ...(__typename.startsWith("IssueField") ? { issueField: { name: "Priority" }, newValue: to } : {}) });
      const items = (ofField: boolean) => ({ nodes: this.world.github.timeline.filter(({ __typename }) => __typename.startsWith("IssueField") === ofField).slice(-30).map(node) });
      return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: items(false), fieldTimeline: items(true) }] } });
    }
    if (request.path.startsWith("orgs/")) return ok([{ id: 7, name: "Priority", options: ["Urgent", "High", "Medium", "Low"].map((name) => ({ name })) }]);
    return ok(this.raw());
  }

  /** The writer of one call. `sender` is who makes it, and `kill` ends the run that does: a sync sends what waits, a call of the Human's what it asks for, and tmb a status of its own. */
  private writer(sender: "sync" | "human" | "tmb", sending: Sending, kill: () => void = () => {}): RemoteIssueWriter {
    const { network, beside, hold } = sending;
    let isRead = false;
    const besides = async (when: When) => {
      if (beside?.when !== when) return;
      this.tick();
      await beside.run();
      this.tick();
    };
    /** What this call's requests wait for: a run that is killed never hears of them. */
    const underWay = async (at: "read" | "send") => {
      if (hold?.at === at) await hold.until();
      if (network === `killed at the ${at}`) await new Promise(() => kill());
    };
    return (target, edit, beforeSend) =>
      writeIssue({
        target,
        edit,
        beforeSend,
        ask: async (request) => {
          const answer = await this.answerTo(request, network);
          if (!isRead) {
            isRead = true;
            await besides("during the read");
            await underWay("read");
          }
          return answer;
        },
        send: async ({ method, fields }) => {
          const priority = (fields.issue_field_values as { value: string }[] | undefined)?.[0]?.value;
          const values: Values = method === "POST" ? { priority: wordOf(priority!) } : { ...(fields as Values), ...(fields.status === undefined ? {} : { status: wordOf(String(fields.status)) }) };
          if (sender !== "tmb") this.judgeSend(values, sender);
          this.hasSent = true;
          if (sender === "sync") this.isSyncSending = true;
          await besides("before it lands");
          if (sender === "sync" && network === "well") this.landed.push(...this.live().filter(({ state, sendingUntil }) => state === "waiting" && sendingUntil !== null).map(({ id }) => id));
          if (network === "well" || network === "answer lost") this.change(sender === "tmb" ? "tmb" : "me", values);
          if (network === "in part") {
            const { updatedAt, values: held } = this.world.github;
            // With no status asked for there is none to drop, so GitHub sets its own.
            this.change("me", values.status === undefined ? values : { ...values, status: held.status! });
            if (this.world.github.updatedAt !== updatedAt) sending.hasMoved = true;
          }
          await besides("after it landed");
          if (sender === "sync") this.isSyncSending = false;
          if (network === "killed at the send") this.world.account.unheard.push({ at: this.tick() });
          await underWay("send");
          if (network === "refused") return { sent: true, status: 422, headers: {}, body: JSON.stringify({ message: "no" }) };
          if (network === "rate limited") return { sent: true, status: 429, headers: { "retry-after": "1" }, body: JSON.stringify({ message: "API rate limit exceeded" }) };
          if (network !== "well" && network !== "in part") {
            this.world.account.unheard.push({ at: this.tick() });
            return offline;
          }
          return ok(method === "POST" ? this.raw().issue_field_values : this.raw());
        },
      });
  }

  /** Someone sets these values on GitHub, a second later; one it holds already is no change. GitHub sets the status itself where the Human's write closes or reopens the issue and names none. */
  private change(who: "me" | "other" | "tmb", given: Values): void {
    const { github, account } = this.world;
    const values: Values = who !== "other" && given.state !== undefined && given.status === undefined ? { ...given, status: given.state === "closed" ? "done" : "todo" } : given;
    const changed = Object.entries(values).filter(([field, value]) => github.values[field] !== value);
    if (changed.length === 0) return;
    const at = this.tick();
    const by = who === "other" ? "bo" : "me";
    if (who === "other") account.othersAt = at;
    github.updatedAt = at;
    for (const [field, value] of changed) {
      // tmb's own status in place of one someone set and the Human never saw still hides theirs.
      const hidesTheirs = who === "tmb" && account.setBy[field]!.who === "other" && account.shown[field]!.value !== github.values[field];
      github.values[field] = value;
      account.setBy[field] = { who: who === "other" || hidesTheirs ? "other" : "me", at };
      if (field === "title") github.timeline.push({ __typename: "RenamedTitleEvent", at, to: value, by });
      if (field === "state") github.timeline.push({ __typename: value === "open" ? "ReopenedEvent" : "ClosedEvent", at, to: value, by });
      if (field === "priority") github.timeline.push({ __typename: "IssueFieldChangedEvent", at: at + FIELD_EVENT_DELAY_MS, to: NAMES[value!]!, by });
    }
    account.history.push({ at, values: Object.fromEntries(Object.keys(this.unit.first).map((field) => [field, github.values[field]!])) });
  }

  // --- the rules --------------------------------------------------------------------------

  /**
   * Judges a write as it leaves, whatever becomes of it. It replaces the whole value, a status with its state, whichever of the two it
   * carries. A value set again after a send whose answer never came is a new one, though it reads the same.
   */
  private judgeSend(values: Values, sender: "sync" | "human"): void {
    const { github, account } = this.world;
    const { asks } = account;
    for (const [field, value] of Object.entries(values)) {
      if (asks === null || asks.values[field] !== value) this.wrong.push(`sent ${field} ${JSON.stringify(value)}, which the Human ${asks === null ? "does not ask for any more" : `replaced by ${JSON.stringify(asks.values[field])}`}`);
    }
    for (const field of Object.keys(this.unit.first)) {
      const set = account.setBy[field]!;
      const shown = account.shown[field]!;
      if (set.who === "me") continue;
      const over = `sent ${JSON.stringify(values)} over the ${field} ${JSON.stringify(github.values[field])}, which someone set`;
      if (shown.value !== github.values[field]) this.wrong.push(`${over}, while the Human was last shown ${JSON.stringify(shown.value)}`);
      else if (account.unheard.some((sent) => sent.at > shown.at && sent.at < set.at)) this.wrong.push(`${over} again after a send whose answer never came, and the Human was not shown it since`);
    }
    if (sender === "sync" && this.live().some(({ state }) => state === "conflict")) this.wrong.push(`a sync sent ${JSON.stringify(values)}, which waits for the user's answer`);
  }

  /** Judges what is left once GitHub is in reach and two syncs ran. */
  async judgeRest(): Promise<void> {
    // Past the time in which the send of a run that was killed may still arrive.
    this.world.now += KILLED_FOR_MS;
    await this.at(() => this.poll());
    const synced = this.key();
    if (this.wrong.length === 0 && this.rests.has(synced)) return;
    await this.at(() => this.poll());
    this.judgeRows();
    if (this.wrong.length === 0) this.rests.add(synced);
  }

  private judgeRows(): void {
    const { github, account } = this.world;
    const rows = this.store.pendingChanges.list(this.issueId);
    for (const { field, value, state, why, theirs, sendingUntil } of rows) {
      if (state === "waiting" || (sendingUntil !== null && Date.parse(sendingUntil) > this.world.now)) this.wrong.push(`the change of its ${field} to ${JSON.stringify(value)} still waits, or is marked as being sent, with GitHub in reach`);
      if (state === "superseded") this.wrong.push(`the change of its ${field} to ${JSON.stringify(value)} gave way to GitHub's by its time`);
      if ((state === "conflict" || state === "discarded") && !why && theirs === null) this.wrong.push(`the ${state} change of its ${field} does not say what happened`);
    }
    const record = this.record();
    for (const [field, value] of Object.entries(record)) if (value !== github.values[field]) this.wrong.push(`the record says the ${field} is ${JSON.stringify(value)}, and GitHub holds ${JSON.stringify(github.values[field])}`);
    const { owed } = account;
    if (owed === null) return;
    const told = this.told(owed);
    if (owed.isSetBack && account.othersAt <= owed.at) {
      const isHeld = Object.entries(owed.values).every(([field, value]) => github.values[field] === value);
      if (!isHeld && told !== "conflict") this.wrong.push(`the value was set back to ${JSON.stringify(owed.values)}, and GitHub holds ${JSON.stringify(github.values)} (${told ?? "no row"})`);
      if (told === "conflict" && account.unheard.length === 0 && account.othersAt === 0) this.wrong.push(`the value was set back to ${JSON.stringify(owed.values)}, and the Human is asked about tmb's own write`);
    }
    if (told !== "conflict" && !this.wasHeldSince(owed.values, owed.at)) this.wrong.push(`the change to ${JSON.stringify(owed.values)} was never made, and no row says so (${told ?? "there is none"})`);
  }

  /** What the row of this call says became of it. */
  private told({ values, at }: Asked): string | undefined {
    const askedAt = new Date(at).toISOString();
    return this.store.pendingChanges.list(this.issueId).find((row) => row.askedAt === askedAt && Object.entries(values).every(([part, asked]) => partsOf(row.field, row.value)[part] === asked))?.state;
  }

  /** Whether GitHub held these values, all at once, at any time from `since` on. */
  private wasHeldSince(wanted: Values, since: number): boolean {
    const { history } = this.world.account;
    return history.some(({ values }, at) => Object.entries(wanted).every(([field, value]) => values[field] === value) && (history[at + 1]?.at ?? Infinity) > since);
  }

  // --- the events ---------------------------------------------------------------------------

  private live(): PendingChange[] {
    return this.store.pendingChanges.live(this.issueId);
  }

  private record(): Values {
    return this.db.query(`SELECT ${Object.keys(this.unit.first).join(", ")} FROM issues WHERE id = ?`).get(this.issueId) as Values;
  }

  /** The Human looks at the issue as the record has it, before acting on it: a value read later than the one last shown is the one shown now. */
  private look(): void {
    const { account } = this.world;
    for (const [field, value] of Object.entries(this.record())) if (account.recordReadAt[field]! > account.shown[field]!.at) account.shown[field] = { value, at: account.recordReadAt[field]! };
  }

  /** What is still asked for is what a live row says, as the Human is shown those. */
  private settleAsks(): void {
    if (this.underWay === 0 && this.live().length === 0) this.world.account.asks = null;
  }

  private async poll(sending: Sending = alone("well")): Promise<void> {
    await this.sync(sending);
    if (this.issueId !== "") this.settleAsks();
  }

  private async sync(sending: Sending): Promise<void> {
    const { account } = this.world;
    const began = new Date().toISOString();
    const folder = new Folder(this.store, ".", false, this.settings, () => began);
    const changes = { issues: [toIssue(this.raw(), REMOTE)], comments: [], pullRequests: [], milestones: [] };
    const ids = folder.wanted(changes as never).beforeFold.map(({ remoteId }) => remoteId);
    const details = ids.length === 0 ? new Map() : (await readDetails({ repo: REPO, ask: (request) => this.answerTo(request, sending.network), ids, now: new Date() })).found;
    folder.fold(changes, details);
    for (const field of Object.keys(this.unit.first)) account.recordReadAt[field] = this.world.now;
    await sendPendingChanges(this.store, REMOTE, this.writer("sync", sending));
  }

  /** The first of the edits that asks for neither what the Human asks for now nor what the record shows. */
  private otherEdit(): Values {
    const [asked, record] = [this.world.account.asks?.values, this.record()];
    return this.unit.edits.find((values) => JSON.stringify(values) !== JSON.stringify(asked) && Object.entries(values).some(([field, value]) => record[field] !== value))!;
  }

  /** tmb sets the status itself, as when a task starts. */
  private async move(network: Network = "well"): Promise<void> {
    const before = this.record().status;
    await moveIssues(this.store, LIFECYCLE, [this.issueId], "in_progress", this.writer("tmb", alone(network)));
    if (this.record().status !== before) this.world.account.recordReadAt.status = this.world.now;
  }

  /**
   * The Human's call: what it asks for, what the answer shows, and that it names each change it drops. A change that is refused and not kept
   * is asked for no more, so what was asked for before it is again, unless a second edit took its place meanwhile; that one is judged by what
   * the Human was shown when it was asked for.
   */
  private async call(input: Record<string, unknown>, sending: Sending, asked?: Asked): Promise<void> {
    const { account } = this.world;
    const before = this.live();
    let said: string;
    this.underWay += 1;
    try {
      const answer = (await new Promise<unknown>((resolve, reject) => {
        runTool("issue_update", this.store, HUMAN, { id: this.issueId, ...input }, { projectDir: dir, remoteIssues: this.writer("human", sending, () => resolve(null)) }).then(resolve, reject);
      })) as { changed: string[]; issue: Values; dropped?: string } | null;
      if (answer === null) return;
      const { changed, issue, dropped = "" } = answer;
      said = dropped;
      if (changed.length > 0 && asked !== undefined && this.told(asked) !== "applied") this.wrong.push(`the change to ${JSON.stringify(asked.values)} is answered as made, and its row says ${this.told(asked)}`);
      // An answer that names a field as changed says GitHub took it, and shows the whole value as GitHub answered it.
      if (changed.length > 0) {
        for (const field of Object.keys(this.unit.first)) {
          account.shown[field] = { value: issue[field]!, at: this.world.now };
          account.recordReadAt[field] = this.world.now;
        }
      }
    } catch (error) {
      const { conflicts, message } = error as Error & { conflicts?: { field: string; theirs: Theirs; token: string }[] };
      const isInPart = message.includes("did not take the status");
      if (conflicts === undefined && !isInPart && !message.includes("was not changed")) throw error;
      said = message;
      if (isInPart) for (const field of Object.keys(this.unit.first)) account.recordReadAt[field] = this.world.now;
      if (isInPart && asked !== undefined && this.isTakenInPart(asked, sending)) this.endInPart(asked, before, message);
      else if (conflicts === undefined && asked !== undefined) {
        asked.isOver = true;
        if (message.includes("is not kept: another change")) asked.gaveWay = true;
        while (account.asks?.isOver) Object.assign(account, account.asks.before);
        if (account.asks?.isInPart) account.asks = account.owed = null;
        if (message.includes("is not kept: another change") && account.askedAt <= asked.at) this.wrong.push(`the change to ${JSON.stringify(asked.values)} is refused for a later one, and there is none: ${JSON.stringify(message)}`);
      }
      for (const { field, theirs, token } of conflicts ?? []) {
        this.show(field, theirs, this.world.now);
        account.token = token;
      }
    } finally {
      this.underWay -= 1;
    }
    for (const { id, value } of before) {
      const names = typeof value === "object" && value !== null ? Object.keys(value).join(", ") : Object.keys(this.unit.first).join(", ");
      const { state, why } = this.store.pendingChanges.get(id)!;
      if (state === "discarded" && why?.startsWith("the user kept") && !said.includes(`Your earlier change to its ${names} is dropped, as you asked.`)) this.wrong.push(`the call drops the change to ${JSON.stringify(value)}, and its answer does not say so: ${JSON.stringify(said)}`);
    }
    this.settleAsks();
  }

  /**
   * Whether GitHub took a part of a call whose status it dropped: the issue changed, or holds a part of what was asked for, from before
   * even, that the change asked for before it would undo.
   */
  private isTakenInPart({ values, before }: Asked, { hasMoved }: Sending): boolean {
    let earlier = before.asks;
    while (earlier?.isOver) earlier = earlier.before.asks;
    const isUndone = ([field, value]: [string, string | null]) => this.world.github.values[field] === value && earlier?.values[field] !== undefined && earlier.values[field] !== value;
    return hasMoved === true || Object.entries(values).some(isUndone);
  }

  /** GitHub took a part of the last thing the Human asked for, so nothing asked for before is asked for any more, and the refusal says so of each change that ended with it. */
  private endInPart(asked: Asked, before: readonly PendingChange[], message: string): void {
    const { account, github } = this.world;
    for (const { id, value, field } of before) {
      const { state, why } = this.store.pendingChanges.get(id)!;
      if (state === "waiting" || state === "conflict") this.wrong.push(`the change to ${JSON.stringify(value)} is live after GitHub took a part of a later one`);
      // A later edit that waits by now took their place itself.
      if (this.calls.at(-1) === asked && state === "discarded" && field === "state" && !/earlier change to its [^.]* is over/.test(message)) this.wrong.push(`the change to ${JSON.stringify(value)} ended (${why}), and the refusal does not say so: ${JSON.stringify(message)}`);
    }
    if (!message.includes(`it holds ${github.values.status}`) || !message.includes(github.values.state!)) this.wrong.push(`the refusal does not say what GitHub holds: ${JSON.stringify(message)}`);
    asked.isInPart = true;
    // A later edit may have been made meanwhile, which is then what is asked for.
    if (account.asks === asked) account.asks = null;
    if (account.owed === asked) account.owed = null;
  }

  /** The Human is shown this value of GitHub's, both of a state and its status. */
  private show(field: string, theirs: Theirs, at: number): void {
    const parts = partsOf(field, theirs);
    if (!Object.keys(this.unit.first).every((part) => part in parts)) this.wrong.push(`the conflict shows only ${JSON.stringify(theirs)}`);
    for (const [part, value] of Object.entries(parts)) this.world.account.shown[part] = { value, at };
  }

  /** The Human asks for these values: a call that asks for what the issue shows is no edit, and takes an earlier one back, unless that one is on its way. */
  private asking(values: Values, shown: Account["shown"]): Asked | undefined {
    const { account } = this.world;
    const { asks, owed } = account;
    const record = this.record();
    const seenAt = Math.min(...Object.values(account.shown).map(({ at }) => at));
    const isShown = Object.entries(values).every(([field, value]) => record[field] === value);
    const isUnderWay = this.underWay > 0 || this.isSyncSending;
    const ask: Asked | null = isShown && !isUnderWay ? null : { values, at: this.world.now, seenAt, before: { asks, owed, shown }, ...(isShown ? { isSetBack: true } : {}) };
    account.asks = account.owed = ask;
    if (ask !== null) this.calls.push(ask);
    account.askedAt = this.world.now;
    return ask ?? undefined;
  }

  private async edit(values: Values, sending: Sending): Promise<void> {
    const { shown } = structuredClone(this.world.account);
    this.look();
    await this.call("status" in values ? { status: values.status } : values, sending, this.asking(values, shown));
  }

  /** The token goes under the name `status` as well as `state`: the two are one value. */
  private async answer(token: string, sending: Sending, name = this.live()[0]!.field): Promise<void> {
    const [{ field, value }] = this.live() as [PendingChange];
    const values = partsOf(field, value as Theirs);
    const { shown } = structuredClone(this.world.account);
    await this.call({ ...values, replace_remote: { [name]: token } }, sending, this.asking(values, shown));
  }

  /** The Human answers a conflict off the list, which shows its value as a sync, or the refusal, last read it. */
  private async answerListed({ field, theirs }: PendingChange, sending: Sending): Promise<void> {
    const { account } = this.world;
    this.show(field, theirs!.value as Theirs, Math.max(...Object.keys(this.unit.first).flatMap((part) => [account.shown[part]!.at, account.recordReadAt[part]!])));
    await this.answer(theirs!.token!, sending);
  }

  private async takeBack(): Promise<void> {
    const { account } = this.world;
    account.asks = account.owed = null;
    await this.call({ take_remote: this.live().map(({ field }) => field) }, alone("well"));
  }

  /** Someone's first change on GitHub, which no sync has read. */
  async changeUnread(): Promise<void> {
    this.change("other", this.unit.others[0]!);
  }

  /** The Human's edit meets someone's change that no sync has read, so the issue still shows the value from before both. */
  async meetUnread(): Promise<void> {
    await this.changeUnread();
    this.tick();
    await this.edit(this.unit.edits[0]!, alone("well"));
  }

  /** The events that can come next. */
  events(): Event[] {
    const { edits, others } = this.unit;
    const { github, account } = this.world;
    const said = (values: Values) => Object.entries(values).map(([field, value]) => `${field} ${value}`).join(", ");
    const events: Event[] = [];
    const add = (name: string, run: () => Promise<void>) => void events.push({ name, run });
    /** One event for each way its write can go; out of reach, it cannot read the issue either. */
    const addEach = (what: string, sends: typeof SENDS, run: (sending: Sending) => Promise<void>) => void events.push(...sends.map((way) => ({ name: `${what} (${way.name})`, run: () => run({ network: way.network, ...(way.sync === undefined ? {} : { beside: { when: way.sync, run: () => this.sync(alone("well")) } }) }), ...(way.name === "well" || way.network === "out of reach" ? {} : { plain: `${what} (well)` }) })));
    const ways = "status" in this.unit.first ? [...SENDS, IN_PART] : "priority" in this.unit.first ? SENDS.filter(({ sync }) => sync === undefined) : SENDS;
    for (const values of edits) addEach(`the Human sets ${said(values)}`, "state" in values && !("status" in values) ? SENDS : ways, (sending) => this.edit(values, sending));
    const isWaiting = this.live().some(({ state }) => state === "waiting");
    addEach("a sync", ways.filter(({ network }) => network === "well" || (isWaiting && (network === "answer lost" || network === "in part"))), (sending) => this.poll(sending));
    for (const values of others) {
      if (Object.entries(values).some(([field, value]) => github.values[field] !== value)) add(`someone sets ${said(values)} on GitHub`, async () => this.change("other", values));
    }
    const live = this.live();
    if (isWaiting && "status" in this.unit.first && github.values.status !== "in_progress") add("tmb moves the status to in_progress", () => this.move());
    if (live.length > 0) add("the user takes it back", () => this.takeBack());
    const [conflict] = live.filter(({ state, theirs }) => state === "conflict" && theirs?.token);
    if (conflict !== undefined) {
      const { field, theirs } = conflict;
      const token = theirs!.token!;
      addEach("the Human answers with the token listed", ways, (sending) => this.answerListed(conflict, sending));
      if (account.token !== null && account.token !== token) add("the Human answers with the token of the last refusal", () => this.answer(account.token!, alone("well"), field === "state" ? "status" : field));
    }
    return events;
  }

  /** What a second process does while an edit, or an answer to a conflict, is on its way: each kind, at each moment, with each way for the two of them to go. */
  overlaps(): Event[] {
    const [conflict] = this.live().filter(({ state }) => state === "conflict");
    const human = (sending: Sending) => (conflict === undefined ? this.edit(this.otherEdit(), sending) : this.answerListed(conflict, sending));
    const events: Event[] = [];
    this.addOverlaps(events, conflict === undefined ? "an edit" : "an answer", human, () => true);
    if (this.live().some(({ state }) => state === "waiting")) this.addOverlaps(events, "a sync's send", (sending) => this.sync(sending), (network) => !network.startsWith("killed"));
    return events;
  }

  private addOverlaps(events: Event[], call: string, older: (sending: Sending) => Promise<void>, goes: (network: Network) => boolean): void {
    const can = (network: Network) => network !== "in part" || "status" in this.unit.first;
    for (const when of Object.keys(OLDER) as When[]) {
      for (const network of OLDER[when].filter((each) => goes(each) && can(each))) {
        const add = (what: string, run: () => Promise<void>, after?: () => Promise<void>) =>
          void events.push({ name: `${call} (${network}), and ${what} ${when}`, run: async () => (await older({ network, beside: { when, run } }), await after?.()) });
        add("a sync", () => this.sync(alone("well")));
        if ("status" in this.unit.first) for (const way of ["well", "out of reach", "refused"] as const) add(`tmb's move (${way})`, () => this.move(way));
        add("a second edit that sets the value back", async () => {
          const shown = this.record();
          // A status names its state, so an open issue that shows "done" cannot be asked for.
          if (shown.state !== "open" || shown.status !== "done") await this.edit(shown, alone("well"));
        });
        for (const { hold, networks } of NEWER) {
          for (const way of networks.filter(can)) {
            if (hold === null) add(`a second edit (${way})`, () => this.edit(this.otherEdit(), alone(way)));
            else this.addHeld(add, hold, way);
          }
        }
      }
    }
  }

  /** A second edit whose read or send is still on its way when the older call is over. */
  private addHeld(add: (what: string, run: () => Promise<void>, after: () => Promise<void>) => void, at: "read" | "send", network: Network): void {
    let release = (): void => {};
    let done: Promise<void> = Promise.resolve();
    const run = async () => {
      const isReleased = new Promise<void>((resolve) => (release = resolve));
      await new Promise<void>((begun) => {
        done = this.edit(this.otherEdit(), { network, hold: { at, until: () => (begun(), isReleased) } });
        void done.then(begun, begun);
      });
    };
    add(`a second edit (${network}) whose ${at} ends after it, begun`, run, async () => {
      this.tick();
      release();
      await done;
      this.settleAsks();
    });
  }

  /** Brings the issue to where a change of the Human's waits, or is in conflict with someone's. */
  async keepOne(isConflict: boolean): Promise<void> {
    await this.edit(this.unit.edits[0]!, alone("out of reach"));
    if (!isConflict) return;
    this.world.now -= STEP_MS;
    this.change("other", this.unit.others[0]!);
    this.world.now += STEP_MS;
    await this.at(() => this.poll());
  }

  // --- the state ------------------------------------------------------------------------------

  /**
   * The state as one text, equal for two that no later event can tell apart. When a change was asked for, when GitHub last changed, when the
   * record read it and what the timeline says tell two states apart only for a value with no guard, as no guarded one is judged by a time,
   * and a guard goes only with a read or an answer that brings the record up to GitHub.
   */
  key(): string {
    const { github, account } = this.world;
    const fields = Object.keys(this.unit.first);
    const isGuarded = fields.some((field) => this.store.remoteGuards.get(this.issueId, field) !== null);
    const time = (at: string | null) => (at === null ? null : `@${Date.parse(at)}`);
    const readAt = String(this.store.mirror.rowOf("issue", this.issueId)!.remote_updated_at);
    const live = this.live();
    const oldest = Math.min(Date.parse(readAt), ...live.flatMap(({ baseUpdatedAt }) => (baseUpdatedAt === null ? [] : [Date.parse(baseUpdatedAt)])));
    const { owed } = account;
    const isUnheard = (from: number, to: number) => account.unheard.some(({ at }) => at > from && at < to);
    const state = {
      github: isGuarded ? [github.values] : [github.values, `@${github.updatedAt}`, github.timeline.filter(({ at }) => at > oldest).map(({ __typename, at, to, by }) => [__typename, `@${at}`, to, by])],
      record: [this.record(), ...(isGuarded ? [] : [time(readAt)])],
      rows: live.map((row) => [row.value, row.base, row.state, row.why !== null, row.theirs?.token, time(row.sendingUntil), ...(isGuarded ? [] : [time(row.baseUpdatedAt), time(row.askedAt)])]),
      // When a guard was set tells nothing more, as every sync to come reads the issue after it.
      guards: fields.map((field) => this.store.remoteGuards.get(this.issueId, field)).map((guard) => guard && [guard.sent, guard.read]),
      // Of the account's times, only what a send now, or after a later change, is judged by.
      account: fields.map((field) => {
        const { who, at: setAt } = account.setBy[field]!;
        const { value, at: shownAt } = account.shown[field]!;
        const read = account.recordReadAt[field]!;
        const judged = (since: number) => [who === "other" && isUnheard(since, setAt), isUnheard(since, Infinity)];
        return [who, value, judged(shownAt), read > shownAt && judged(read)];
      }),
      asks: account.asks?.values,
      owed: owed === null || this.wasHeldSince(owed.values, owed.at) ? null : [owed.values, this.told(owed), account.othersAt > owed.seenAt],
      token: account.token,
    };
    const text = JSON.stringify(state);
    const times = [...new Set(text.match(/@\d+/g))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    return text.replace(/@\d+/g, (at) => `@${times.indexOf(at)}`);
  }
}

type Found = { orders: number; run: number; states: number; failures: { order: string[]; wrong: string[] }[] };

/** Runs every order of events up to `length`, the shorter first, and judges each. */
async function runOrders(play: Play, length: number, stopAfter: number): Promise<Found> {
  await play.begin();
  const starts = [{ key: play.key(), at: play.snapshot(), order: [] as string[] }];
  await play.at(() => play.changeUnread());
  starts.push({ key: play.key(), at: play.snapshot(), order: ["(someone's change is not read yet)"] });
  const failures: Found["failures"] = [];
  let run = 0;
  /** By state, the states each event that can come next leads to. */
  const leadsTo = new Map<string, string[]>();
  const seen = new Set(starts.map(({ key }) => key));
  let level = starts;
  for (let depth = 1; depth <= length && failures.length < stopAfter; depth++) {
    const next: typeof level = [];
    for (const { key: from, at, order } of level) {
      play.restore(at);
      const events = play.events();
      const reached: string[] = [];
      /** By event that sent no write, the state it led to. */
      const unsent = new Map<string, string>();
      for (let which = 0; which < events.length && failures.length < stopAfter; which++) {
        const { plain } = events[which]!;
        const same = plain === undefined ? undefined : unsent.get(plain);
        if (same !== undefined) {
          reached.push(same);
          continue;
        }
        await play.trial(async () => {
          const event = events[which]!;
          await play.at(event.run);
          run += 1;
          const key = play.key();
          reached.push(key);
          if (!play.hasSent) unsent.set(event.name, key);
          if (play.wrong.length === 0 && seen.has(key)) return;
          const after = play.snapshot();
          if (play.wrong.length === 0) await play.judgeRest();
          if (play.wrong.length > 0) failures.push({ order: [...order, event.name], wrong: [...play.wrong] });
          else next.push((seen.add(key), { key, at: after, order: [...order, event.name] }));
        });
      }
      leadsTo.set(from, reached);
    }
    level = next;
  }
  let ways = new Map(starts.map(({ key }) => [key, 1]));
  let orders = 0;
  for (let depth = 1; depth <= length; depth++) {
    const next = new Map<string, number>();
    for (const [key, many] of ways) for (const to of leadsTo.get(key) ?? []) next.set(to, (next.get(to) ?? 0) + many);
    ways = next;
    for (const many of ways.values()) orders += many;
  }
  return { orders, run, states: seen.size, failures };
}

const told = ({ order, wrong }: Found["failures"][number]): string => [...order.map((event) => `- ${event}`), ...wrong.map((each) => `=> ${each}`)].join("\n");

test.each(UNITS)("every short order of events on $name keeps the rule", async (unit) => {
  try {
    const { orders, run, states, failures } = await runOrders(new Play(openedStore(), unit), unit.length, 5);
    console.log(`${unit.name}: ${orders} orders of up to ${unit.length} events, run as ${run} events over ${states} states`);
    expect(failures.map(told)).toEqual([]);
    expect({ unit: unit.name, events: run, states }).toEqual({ unit: unit.name, ...unit.walked });
  } finally {
    setSystemTime();
  }
}, 120_000);

test.each(UNITS.slice(0, 2))("an edit of $name with a second call beside it, however each goes, loses neither unsaid", async (unit) => {
  try {
    const play = new Play(openedStore(), unit);
    await play.begin();
    const [fresh, failures] = [play.snapshot(), [] as string[]];
    let run = 0;
    for (const [start, reach] of [["", null], ["someone's change is not read yet", () => play.changeUnread()], ["an earlier change waits", () => play.keepOne(false)], ["an earlier change is in conflict", () => play.keepOne(true)], ["an edit is refused for someone's change no sync has read", () => play.meetUnread()]] as const) {
      play.restore(fresh);
      if (reach !== null) await play.at(reach);
      for (const event of play.overlaps()) {
        await play.trial(async () => {
          await play.at(event.run);
          run += 1;
          if (play.wrong.length === 0) await play.judgeRest();
          if (play.wrong.length > 0) failures.push(told({ order: [start, event.name], wrong: [...play.wrong] }));
        });
      }
    }
    console.log(`${unit.name}: ${run} overlaps, ${failures.length} wrong`);
    expect(failures).toEqual([]);
    expect({ unit: unit.name, overlaps: run }).toEqual({ unit: unit.name, overlaps: unit.overlaps! });
  } finally {
    setSystemTime();
  }
}, 120_000);

// --- labels and a body, which merge ---------------------------------------------------------------

/** A value by its parts: a label's name, or a line's number with its text. A label that is not there has no part. */
type Parts = Record<string, string>;
type Change = { name: string; to: (parts: Parts) => Parts };
/** `every`: of the last events of an order, about one in so many is run, the same ones each time, as each merge of a body starts git. `starts`: the events, by name, that lead to where the orders begin, and how many events follow. */
type MergedUnit = { field: "labels" | "body"; every: number; walked: Walked; starts: { after: string[]; length: number }[]; first: Parts; write: (parts: Parts) => unknown; read: (value: unknown) => Parts; edits: Change[]; others: Change[] };
/** All of the project's list, so an answer may name each again once GitHub took it off. */
const [HELD, ADDED, ADDED_LATER] = ["theme/tech-debt", "area/tests", "theme/docs-drift"];
const withPart = (key: string, text = "on"): Change => ({ name: `${key} ${text}`, to: (parts) => ({ ...parts, [key]: text }) });
const withoutPart = (key: string): Change => ({ name: `${key} off`, to: ({ [key]: _off, ...parts }) => parts });
/** Both changes in one edit, as an edit that inserts one line and deletes another. */
const both = (one: Change, other: Change): Change => ({ name: `${one.name} & ${other.name}`, to: (parts) => other.to(one.to(parts)) });
const SAME: Change = { name: "what the issue shows", to: (parts) => parts };
/** An edit whose answer is lost after GitHub took it, a change of someone's, and a second edit, which is asked about. */
const LOST_THEN_ASKED = (first: string, theirs: string, second: string): string[] => [`the Human sets ${first} (answer lost)`, `someone sets ${theirs} on GitHub`, `the Human sets ${second} (well)`];
/** The line of the body that no edit of another line touches, below a line that stands twice. */
const APART = "9";
const REPEATED = "---";
/** From this one on, each part is a paragraph with a blank line above it; those before it are neighbouring lines. */
const FIRST_PARAGRAPH = "5";
/** What stands above each part of the body. */
const above = (key: string): string[] => (key === APART ? ["", REPEATED, "", REPEATED, ""] : key >= FIRST_PARAGRAPH ? [""] : []);
const MERGED: MergedUnit[] = [
  {
    field: "labels",
    every: 2,
    walked: { events: 11807, states: 3750 },
    starts: [
      { after: [], length: 3 },
      { after: LOST_THEN_ASKED("area/tests on", "x on", "theme/docs-drift on"), length: 2 },
      { after: [...LOST_THEN_ASKED("area/tests on", "x on", "theme/docs-drift on"), "someone sets theme/tech-debt off on GitHub", "a sync (well)"], length: 2 },
    ],
    first: { [HELD]: "on" },
    write: (parts) => Object.keys(parts),
    read: (value) => Object.fromEntries((value as string[]).map((name) => [name, "on"])),
    edits: [withPart(ADDED), withPart(ADDED_LATER), withoutPart(HELD)],
    others: [withPart("x"), withoutPart(HELD), withPart(ADDED), withoutPart(ADDED)],
  },
  {
    field: "body",
    every: 19,
    walked: { events: 6561, states: 3824 },
    starts: [
      { after: [], length: 3 },
      { after: LOST_THEN_ASKED("1 one of mine", "3 two of theirs", "7 four of mine"), length: 2 },
      { after: ["someone sets 1 one of theirs on GitHub", "the Human sets 1 one of mine (well)"], length: 2 },
      { after: ["someone sets 1 one of theirs on GitHub", "the Human sets 1 one of mine (well)", "someone sets 3 two of theirs on GitHub", "a sync (well)"], length: 2 },
      { after: ["the Human sets 2 added (lost on its way)", "someone sets 3 two of theirs on GitHub"], length: 2 },
      { after: ["the Human sets 7 off (answer lost)", "someone sets 3 two of theirs on GitHub"], length: 2 },
      { after: ["the Human sets 7 off (lost on its way)", "someone sets 5 off on GitHub"], length: 2 },
    ],
    first: { 1: "one", 3: "two", 5: "three", 7: "four", [APART]: "end" },
    write: (parts) => Object.entries(parts).flatMap(([key, text]) => [...above(key), `${key} ${text}`]).join("\n"),
    read: (value) => Object.fromEntries((value as string).split("\n").filter((line) => line !== "" && line !== REPEATED).map((line) => [line[0]!, line.slice(2)])),
    edits: [withPart("1", "one of mine"), withPart("1", "one of mine, later"), withPart("7", "four of mine"), withPart("2", "added"), withoutPart("7"), both(withPart("6", "added"), withoutPart("1"))],
    others: [withPart("3", "two of theirs"), withPart("1", "one of theirs"), withPart("1", "one"), withoutPart("2"), withoutPart("5"), both(withPart("4", "added"), withPart("8", "added")), withPart(APART, "end of theirs")],
  },
];

/** What the Human asks for: the value typed, the one it was typed over, which the issue showed or a conflict did, and whether an older change was not over yet, which it takes the place of. */
type Wanted = { typed: Parts; over: Parts; at: string; isInstead: boolean; /** The parts someone changed on GitHub after a send of it changed them, or where it takes back an older change of the Human's. */ takesBack: string[]; /** The parts in which the Human's whole text and GitHub's differed when they were first asked about it as a whole. */ askedWhole?: string[] };
type MergeWorld = {
  now: number;
  github: { parts: Parts; updatedAt: number };
  /** Who set each part of GitHub's value last, one taken off too. */
  setBy: Record<string, "me" | "other">;
  wanted: Wanted | null;
  /** Each value the Human's writes sent for a part, landed or not. */
  tried: Record<string, string[]>;
  /** Each send whose answer never came: what it asked for, what GitHub held right before it, and when the Human asked for the change it sent. */
  unheard: { asked: Parts; replaced: Parts; wantedAt: string | undefined }[];
  /** What someone else set each part to last. */
  theirs: Parts;
  /** The parts someone else changed on GitHub, and those the Human ever asked to change. */
  touched: string[];
  asked: string[];
  /** The parts of the change the Human asks for that GitHub held as asked at some time since: someone may have changed them after that. */
  made: string[];
  /** Whether a send's answer never came, or a conflict was shown, so a value that merges may be asked about all the same. */
  isInDoubt: boolean;
  /** The conflict a call last showed the Human, as a dialog left open still holds it. */
  dialog: { mine: Parts; theirs: Parts; token: string } | null;
};

/** Says yes about once in `every` times, by a fixed seed. */
function sampler(every: number): () => boolean {
  let seed = 1;
  return () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed % every === 0;
  };
}

/** One value that merges, on GitHub and in a record, changed by both sides. Judged by its parts, from the test's own account of who set each. */
class MergePlay {
  world!: MergeWorld;
  readonly wrong: string[] = [];
  /** How many merges were sent that held a part of each side. */
  merges = 0;
  private underWay = 0;
  /** The states after one sync that a second one left as they should be. */
  private readonly rests = new Set<string>();
  private readonly db: RecordDb;
  private readonly settings = settings();
  private issueId = "";

  constructor(private readonly store: Store, private readonly unit: MergedUnit) {
    this.db = dbOf(store);
    holdOpen(this.db);
  }

  async begin(): Promise<void> {
    this.world = { now: START, github: { parts: this.unit.first, updatedAt: START }, setBy: {}, tried: {}, unheard: [], theirs: {}, wanted: null, touched: [], asked: [], made: [], isInDoubt: false, dialog: null };
    await this.at(() => this.sync("well"));
    this.issueId = String(this.store.mirror.findMirrored("issue", "I1")!.id);
  }

  trial(each: () => Promise<void>): Promise<void> {
    return trial(this.db, this, each);
  }

  async at(run: () => Promise<void>, after = STEP_MS): Promise<void> {
    this.tick(after);
    await run();
    this.noteAskedWhole();
  }

  private tick(by = 1_000): number {
    this.world.now += by;
    setSystemTime(new Date(this.world.now));
    return this.world.now;
  }

  private raw(): Record<string, unknown> {
    const { parts, updatedAt } = this.world.github;
    const value = this.unit.write(parts);
    return {
      node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "Old", body: this.unit.field === "body" ? value : "", state: "open", state_reason: null, issue_field_values: [],
      labels: this.unit.field === "labels" ? (value as string[]).map((name) => ({ name })) : [], assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: iso(START), updated_at: iso(updatedAt),
    };
  }

  /** GitHub holds these parts from now on. */
  private change(by: "me" | "other", parts: Parts): void {
    const { github, setBy, touched } = this.world;
    const changed = this.differing(github.parts, parts);
    if (changed.length === 0) return;
    const { wanted } = this.world;
    if (by === "other" && wanted !== null) wanted.takesBack = [...new Set([...wanted.takesBack, ...changed.filter((key) => setBy[key] === "me" && wanted.typed[key] !== github.parts[key])])].sort();
    for (const key of changed) setBy[key] = by;
    if (by === "other") for (const key of changed) this.world.theirs[key] = parts[key] ?? "off";
    if (by === "other") {
      touched.push(...changed.filter((key) => !touched.includes(key)));
      touched.sort();
    }
    this.world.github = { parts, updatedAt: this.tick() };
    this.noteMade();
  }

  private noteMade(): void {
    const { wanted, github, made } = this.world;
    if (wanted !== null) this.world.made = [...new Set([...made, ...this.differing(wanted.over, wanted.typed).filter((key) => github.parts[key] === wanted.typed[key])])].sort();
  }

  /** Whether the Human changed a line of the body, or was asked about it as part of their whole text, in the same block as this one: with no line between them that nobody changed. Git asks about such a block as one, and the Human's text stands in all of it. */
  private isInOwnBlock(key: string): boolean {
    if (this.unit.field === "labels") return false;
    const { touched, wanted } = this.world;
    const asked = [...this.world.asked, ...(wanted?.askedWhole ?? [])];
    const unchanged = Object.keys(this.unit.first).filter((each) => !asked.includes(each) && !touched.includes(each));
    const isApart = (one: string, other: string) => (one === APART) !== (other === APART) || unchanged.some((each) => (each > one && each < other) || (each > other && each < one));
    return asked.some((each) => !isApart(each, key));
  }

  /** Each line of a body stands once, in its place. */
  private judgeLines(value: unknown, where: string): void {
    if (this.unit.field === "body" && this.unit.write(this.unit.read(value)) !== value) this.wrong.push(`${where} has a line twice or out of its place: ${JSON.stringify(value)}`);
  }

  private differing(one: Parts, other: Parts): string[] {
    return [...new Set([...Object.keys(one), ...Object.keys(other)])].filter((key) => one[key] !== other[key]).sort();
  }

  /** Whether a part has what someone set there, which an older change of the Human's replaced and the newest, that takes its place, leaves alone. */
  private isGivenBack(key: string, now: string | undefined): boolean {
    const { wanted, theirs } = this.world;
    return wanted!.typed[key] === wanted!.over[key] && theirs[key] === (now ?? "off");
  }

  /** Each part a write replaces is one the Human changed, over the value they saw, or was their own before. */
  private judgeSend(sent: Parts): void {
    const { github, setBy, tried, wanted } = this.world;
    const changed = this.differing(github.parts, sent);
    for (const key of changed) tried[key] = [...new Set([...(tried[key] ?? []), sent[key] ?? "off"])].sort();
    if (wanted !== null) wanted.takesBack = [...new Set([...wanted.takesBack, ...changed])].sort();
    if (wanted === null) return void this.wrong.push(`sent ${JSON.stringify(sent)}, and the Human asks for nothing`);
    const { typed, over } = wanted;
    for (const key of this.differing(github.parts, sent)) {
      const [held, now] = [github.parts[key], sent[key]];
      if (now !== typed[key] && !this.isGivenBack(key, now)) this.wrong.push(`sent ${key} as ${now ?? "off"}, and the Human asked for ${typed[key] ?? "off"}`);
      // Someone may set a part to what the Human's own older change asked for: nothing GitHub answers tells the two apart.
      else if (setBy[key] !== "other" || tried[key]?.includes(held ?? "off")) continue;
      else if (held !== over[key]) this.wrong.push(`sent ${key} as ${now ?? "off"} over ${held ?? "off"}, which someone set and the Human did not see`);
      else if (typed[key] === over[key]) this.wrong.push(`sent ${key} as ${now ?? "off"} over ${held ?? "off"}, which someone set and the Human did not change`);
    }
    if (Object.keys(sent).some((key) => setBy[key] === "other" && sent[key] !== over[key]) && this.differing(over, typed).length > 0) this.merges += 1;
  }

  private writer(network: Network, beside?: { when: When; run: () => Promise<void> }): RemoteIssueWriter {
    let isRead = false;
    const besides = async (when: When) => {
      if (beside?.when !== when) return;
      this.tick();
      this.underWay += 1;
      await beside.run();
      this.underWay -= 1;
      this.tick();
    };
    return (target, edit, beforeSend) =>
      writeIssue({
        target,
        edit,
        beforeSend,
        ask: async (request) => {
          if (network === "out of reach") return offline;
          if (request.graphql !== undefined) return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: [] }, fieldTimeline: { nodes: [] } }] } });
          const answer = ok(this.raw());
          if (!isRead) await besides("during the read");
          isRead = true;
          return answer;
        },
        send: async ({ fields }) => {
          this.judgeLines(fields[this.unit.field], "what is sent");
          const sent = this.unit.read(fields[this.unit.field]);
          this.judgeSend(sent);
          const [replaced, wantedAt] = [this.world.github.parts, this.world.wanted?.at];
          await besides("before it lands");
          if (network !== "lost on its way") this.change("me", sent);
          await besides("after it landed");
          if (network === "well") return ok(this.raw());
          this.world.isInDoubt = true;
          this.world.unheard = [...this.world.unheard, { asked: sent, replaced, wantedAt }];
          return offline;
        },
      });
  }

  private async sync(network: Network, beside?: { when: When; run: () => Promise<void> }): Promise<void> {
    const began = new Date().toISOString();
    const folder = new Folder(this.store, ".", false, this.settings, () => began);
    folder.fold({ issues: [toIssue(this.raw(), REMOTE)], comments: [], pullRequests: [], milestones: [] });
    await sendPendingChanges(this.store, REMOTE, this.writer(network, beside));
  }

  private record(): Parts {
    const issue = this.store.getIssue(this.issueId)!;
    return this.unit.read(issue[this.unit.field]);
  }

  private live(): PendingChange[] {
    return this.store.pendingChanges.live(this.issueId);
  }

  /** The two values the Human is asked to choose between; null where they are not asked. */
  question(): { mine: Parts; theirs: Parts } | null {
    const conflict = this.live().find(({ state }) => state === "conflict");
    return conflict === undefined ? null : { mine: this.unit.read(conflict.value), theirs: this.unit.read(conflict.theirs!.value) };
  }

  private async call(input: Record<string, unknown>, writer: RemoteIssueWriter): Promise<void> {
    try {
      await runTool("issue_update", this.store, HUMAN, { id: this.issueId, ...input }, { projectDir: dir, remoteIssues: writer });
    } catch (error) {
      const { message, conflicts } = error as Error & { conflicts?: { mine: unknown; theirs: unknown; token: string }[] };
      if (!message.includes("was not changed")) throw error;
      if (conflicts === undefined) return;
      const [{ mine, theirs, token }] = conflicts as [(typeof conflicts)[number]];
      this.world.dialog = { mine: this.unit.read(mine), theirs: this.unit.read(theirs), token };
      const [kept] = this.live().filter(({ state }) => state === "conflict");
      if (JSON.stringify(kept?.value) !== JSON.stringify(mine)) this.wrong.push(`the refusal shows ${JSON.stringify(mine)} as the Human's, and ${JSON.stringify(kept?.value)} is kept`);
      this.judgeAsked();
      if (kept !== undefined) this.judgeMine(kept);
    }
  }

  /** The Human makes this change to what the issue shows. One that leaves it as shown takes an earlier one back, unless that is on its way. */
  private async edit({ to }: Change, writer: RemoteIssueWriter): Promise<void> {
    const over = this.record();
    const typed = to(over);
    this.world.wanted = this.differing(over, typed).length === 0 && this.underWay === 0 ? null : { typed, over, at: new Date().toISOString(), isInstead: this.underWay > 0 || this.world.isInDoubt || this.live().length > 0, takesBack: [] };
    this.world.asked = [...new Set([...this.world.asked, ...this.differing(over, typed)])].sort();
    this.world.made = [];
    this.noteMade();
    await this.call({ [this.unit.field]: this.unit.write(typed) }, writer);
  }

  /** The Human keeps their version of a conflict they were shown, whatever became of it since. */
  private async answer({ mine, theirs, token }: NonNullable<MergeWorld["dialog"]>, writer: RemoteIssueWriter): Promise<void> {
    // One that is what the issue shows by now asks for no change.
    this.world.wanted = this.differing(this.record(), mine).length === 0 && this.underWay === 0 ? null : { typed: mine, over: theirs, at: new Date().toISOString(), isInstead: false, takesBack: [] };
    this.world.made = [];
    this.noteMade();
    await this.call({ [this.unit.field]: this.unit.write(mine), replace_remote: { [this.unit.field]: token } }, writer);
  }

  /** A change of the Human's is asked about only where a send is in doubt, or where someone else changed a line in a block they changed too. */
  private judgeAsked(): void {
    const { touched, isInDoubt } = this.world;
    if (!isInDoubt && !touched.some((key) => this.isInOwnBlock(key))) this.wrong.push("the Human is asked about changes that merge");
    this.world.isInDoubt = true;
  }

  /** Whether a question's text only has a line twice, and the change asked about is itself a send with no answer: GitHub may hold that line already, and the merge then adds it again. */
  private isOwnLineTwice(value: unknown): boolean {
    const { unheard, wanted } = this.world;
    if (this.unit.field !== "body" || !unheard.some(({ wantedAt }) => wantedAt === wanted?.at)) return false;
    const parts = (text: string) => text.split("\n").filter((line) => line !== "" && line !== REPEATED);
    const [lines, once] = [parts(value as string), parts(this.unit.write(this.unit.read(value)) as string)];
    return lines.length > once.length && [...new Set(lines)].join("\n") === once.join("\n");
  }

  /** Whether the Human is asked about a body as a whole, by their text exactly as typed: only where GitHub holds neither what a send with no answer asked for nor what it replaced. */
  private isAskedWhole(kept: Parts): boolean {
    const { github, unheard, wanted } = this.world;
    const isHeld = (parts: Parts) => this.differing(parts, github.parts).length === 0;
    return this.unit.field === "body" && this.differing(kept, wanted!.typed).length === 0 && unheard.some(({ asked, replaced }) => !isHeld(asked) && !isHeld(replaced));
  }

  /** Notes what the Human's whole text and GitHub's differ in when the Human is first asked about it so. */
  private noteAskedWhole(): void {
    const { github, wanted } = this.world;
    const conflict = this.live().find(({ state }) => state === "conflict");
    if (conflict === undefined || wanted === null || conflict.askedAt !== wanted.at || wanted.askedWhole !== undefined) return;
    const kept = this.unit.read(conflict.value);
    if (this.isAskedWhole(kept)) wanted.askedWhole = this.differing(github.parts, kept);
  }

  /**
   * What a conflict keeps as the Human's holds each part someone set on GitHub that the Human did not change, but for one in a block the Human
   * changed too. Where they were asked about their whole text (`isAskedWhole`), the parts that differed then count as changed by them, and
   * what GitHub changes after that question is held as ever. One that reads as an older edit of theirs cannot be told from it.
   */
  private judgeMine({ askedAt, value }: PendingChange): void {
    const { github, setBy, tried, wanted } = this.world;
    if (!this.isOwnLineTwice(value)) this.judgeLines(value, "the Human's version of a conflict");
    if (wanted === null || askedAt !== wanted.at) return;
    const kept = this.unit.read(value);
    this.noteAskedWhole();
    const own = [...this.differing(wanted.over, wanted.typed), ...wanted.takesBack, ...(wanted.askedWhole ?? [])];
    for (const key of this.differing(github.parts, kept)) {
      if (setBy[key] === "other" && !own.includes(key) && !this.isInOwnBlock(key) && !tried[key]?.includes(github.parts[key] ?? "off")) this.wrong.push(`${key} is ${kept[key] ?? "off"} in the Human's version of a conflict, and someone set it to ${github.parts[key] ?? "off"}`);
    }
  }

  async judgeRest(): Promise<void> {
    await this.at(() => this.sync("well"), KILLED_FOR_MS);
    if (this.live().some(({ state }) => state === "conflict")) this.judgeAsked();
    // Beside the state, the rows that are over and that the rules below read.
    const over = this.store.pendingChanges.list(this.issueId).filter(({ askedAt, state }) => askedAt === this.world.wanted?.at || state === "superseded");
    const synced = `${this.key()} ${JSON.stringify(over.map(({ value, state }) => [value, state]))}`;
    if (this.wrong.length === 0 && this.rests.has(synced)) return;
    await this.at(() => this.sync("well"));
    this.judgeSettled();
    if (this.wrong.length === 0) this.rests.add(synced);
  }

  private judgeSettled(): void {
    const { github, wanted, setBy } = this.world;
    if (this.differing(this.record(), github.parts).length > 0) this.wrong.push(`the record says ${JSON.stringify(this.record())}, and GitHub holds ${JSON.stringify(github.parts)}`);
    const rows = this.store.pendingChanges.list(this.issueId);
    if (rows.some(({ state }) => state === "superseded")) this.wrong.push("a change gave way by its time");
    if (rows.some(({ state }) => state === "waiting" || state === "sending")) this.wrong.push("a change still waits with GitHub in reach");
    if (wanted === null) return;
    const row = rows.findLast(({ askedAt }) => askedAt === wanted.at);
    if (row === undefined) return void this.wrong.push("no row says what became of the change");
    if (row.state !== "applied" && row.state !== "conflict") this.wrong.push(`the change ends as ${row.state} (${row.why})`);
    if (row.state === "conflict") this.judgeMine(row);
    const value = this.unit.read(row.value);
    // Whether it was made or waits for the answer, its value has the Human's own changes, and all of GitHub's to other parts.
    const own = this.differing(wanted.over, wanted.typed);
    for (const key of own) if (value[key] !== wanted.typed[key] && !this.world.made.includes(key)) this.wrong.push(`${key} is ${value[key] ?? "off"} in the kept change, and the Human asked for ${wanted.typed[key] ?? "off"}`);
    if (row.state !== "applied") return;
    this.judgeLines(row.value, "a change that was made");
    for (const key of own) if (github.parts[key] !== wanted.typed[key] && !this.world.made.includes(key)) this.wrong.push(`the change is applied, and GitHub never held ${key} as ${wanted.typed[key] ?? "off"}`);
    if (!wanted.isInstead) return;
    for (const key of this.differing(wanted.typed, github.parts)) if (setBy[key] === "me" && !this.isGivenBack(key, github.parts[key])) this.wrong.push(`GitHub holds ${key} as ${github.parts[key] ?? "off"} by the Human's older change, and the newest is applied`);
  }

  events(): Event[] {
    const { edits, others } = this.unit;
    const { github } = this.world;
    const events: Event[] = [];
    const add = (name: string, run: () => Promise<void>) => void events.push({ name, run });
    const live = this.live();
    const isWaiting = live.some(({ state }) => state === "waiting");
    for (const change of edits) for (const network of NETWORKS) add(`the Human sets ${change.name} (${network})`, () => this.edit(change, this.writer(network)));
    for (const network of ["well", ...(isWaiting ? (["answer lost", "lost on its way"] as const) : [])] as const) add(`a sync (${network})`, () => this.sync(network));
    for (const change of others) if (this.differing(github.parts, change.to(github.parts)).length > 0) add(`someone sets ${change.name} on GitHub`, async () => this.change("other", change.to(github.parts)));
    // A second call beside one on its way: another edit, one that sets the value back, or a sync.
    const besides: [string, () => Promise<void>][] = [
      ...[edits[1]!, SAME].map((change): [string, () => Promise<void>] => [`the Human sets ${change.name}`, () => this.edit(change, this.writer("well"))]),
      ["a sync", () => this.sync("well")],
    ];
    for (const when of ["during the read", "before it lands", "after it landed"] as const) {
      for (const [what, run] of besides) {
        for (const network of ["well", "answer lost"] as const) {
          add(`the Human sets ${edits[0]!.name} (${network}), and ${what} ${when}`, () => this.edit(edits[0]!, this.writer(network, { when, run })));
          // A sync marks what it sends only once it read the issue.
          if (isWaiting && when !== "during the read") add(`a sync (${network}), and ${what} ${when}`, () => this.sync(network, { when, run }));
        }
      }
    }
    if (live.length > 0) {
      add("the Human takes it back", async () => {
        this.world.wanted = null;
        await this.call({ take_remote: [this.unit.field] }, this.writer("well"));
      });
    }
    const [conflict] = live.filter(({ state, theirs }) => state === "conflict" && theirs?.token);
    const { dialog } = this.world;
    if (conflict !== undefined) {
      const shown = { mine: this.unit.read(conflict.value), theirs: this.unit.read(conflict.theirs!.value), token: conflict.theirs!.token! };
      const keep = "the Human keeps theirs with the token shown";
      for (const network of ["well", "out of reach"] as const) add(`${keep} (${network})`, () => this.answer(shown, this.writer(network)));
      for (const when of ["before it lands", "after it landed"] as const) {
        for (const [what, run] of besides.slice(0, -1)) {
          for (const network of ["well", "answer lost"] as const) add(`${keep} (${network}), and ${what} ${when}`, () => this.answer(shown, this.writer(network, { when, run })));
        }
      }
      if (dialog !== null && dialog.token !== shown.token) for (const network of ["well", "out of reach"] as const) add(`the Human keeps theirs with an older token (${network})`, () => this.answer(dialog, this.writer(network)));
    }
    return events;
  }

  /** The state as one text, each time and id by its place among the others. */
  key(): string {
    const { now, github, ...world } = this.world;
    const all = (sql: string) => this.db.query(sql).all();
    const text = JSON.stringify([
      { ...world, parts: github.parts, updatedAt: iso(github.updatedAt) },
      all("SELECT labels, body, remote_updated_at FROM issues"),
      all("SELECT id, value, base, base_updated_at, asked_at, state, theirs, token, sending_until FROM pending_changes WHERE state IN ('sending', 'waiting', 'conflict') OR sending_until IS NOT NULL ORDER BY id"),
      all("SELECT set_at, sent, read FROM remote_guards"),
    ]);
    const times = [...new Set(text.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g))].sort((a, b) => Date.parse(a) - Date.parse(b));
    const ids = [...new Set(text.match(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g))].sort();
    return text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (at) => `@${times.indexOf(at)}`).replace(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g, (id) => `#${ids.indexOf(id)}`);
  }
}

test.each(MERGED)("in every short order of changes to its $field by both sides, no name or line of either is lost unless the Human answered or replaced it", async (unit) => {
  try {
    const play = new MergePlay(openedStore(), unit);
    await play.begin();
    const failures: string[] = [];
    const seen = new Set<string>();
    let run = 0;
    const isSampled = sampler(unit.every);
    const follow = async (order: string[], left: number): Promise<void> => {
      for (const { name, run: event } of play.events()) {
        if (failures.length >= 5) return;
        if (left === 1 && !isSampled()) continue;
        await play.trial(async () => {
          await play.at(event);
          run += 1;
          const state = `${left} ${play.key()}`;
          if (play.wrong.length === 0 && seen.has(state)) return;
          seen.add(state);
          if (play.wrong.length === 0) await play.trial(() => play.judgeRest());
          if (play.wrong.length > 0) failures.push(told({ order: [...order, name], wrong: play.wrong.splice(0) }));
          else if (left > 1) await follow([...order, name], left - 1);
        });
      }
    };
    for (const { after, length } of unit.starts) {
      await play.trial(async () => {
        for (const name of after) await play.at(play.events().find((event) => event.name === name)!.run);
        await follow(after, length);
      });
    }
    console.log(`its ${unit.field}: ${run} events over ${seen.size} states, ${play.merges} merges sent`);
    expect(failures).toEqual([]);
    expect(play.merges).toBeGreaterThan(0);
    expect({ unit: unit.field, events: run, states: seen.size }).toEqual({ unit: unit.field, ...unit.walked });
  } finally {
    setSystemTime();
  }
}, 120_000);

/** After a send of the Human's that got no answer and somebody's change, an edit is asked about as a whole. Then GitHub changes again. */
const ASKED_WHOLE = ["the Human sets 7 off (answer lost)", "someone sets 3 two of theirs on GitHub", "the Human sets 7 four of mine (well)"];
test.each<{ name: string; order: string[]; mine: Parts }>([
  { name: "a line apart", order: [...ASKED_WHOLE, "someone sets 9 end of theirs on GitHub"], mine: { 1: "one", 3: "two", 5: "three", 7: "four of mine", [APART]: "end of theirs" } },
  { name: "a line beside one that differs, and one apart", order: [...ASKED_WHOLE.slice(0, 2), "the Human sets 7 off (well)", "someone sets 4 added & 8 added on GitHub"], mine: { 1: "one", 3: "two", 5: "three", 8: "added", [APART]: "end" } },
  { name: "a line apart, after the Human asks again for what the lost send asked (trustmybot/tmb#1209)", order: [...ASKED_WHOLE.slice(0, 2), "the Human sets 7 off (well)", "someone sets 9 end of theirs on GitHub"], mine: { 1: "one", 3: "two", 5: "three", [APART]: "end of theirs" } },
  { name: "a line apart, after an edit made out of reach", order: [...ASKED_WHOLE, "the Human sets 7 off (out of reach)", "someone sets 9 end of theirs on GitHub"], mine: { 1: "one", 3: "two", 5: "three", [APART]: "end of theirs" } },
])("a body asked about as a whole takes in what GitHub changes after the question, and nothing is sent: $name", async ({ order, mine }) => {
  try {
    const play = new MergePlay(openedStore(), MERGED.find(({ field }) => field === "body")!);
    await play.begin();
    for (const name of order) await play.at(play.events().find((event) => event.name === name)!.run);
    const { github } = structuredClone(play.world);
    await play.judgeRest();
    expect(play.wrong).toEqual([]);
    expect(play.question()).toEqual({ mine, theirs: github.parts });
    expect(play.world.github).toEqual(github);
  } finally {
    setSystemTime();
  }
});

// --- a body that settles the outcomes, beside a state with its status ---------------------------

const OPEN_OUTCOME = "## Required outcomes\n- [ ] first";
const TICKED = "## Required outcomes\n- [x] first";
const TICKED_AGAIN = `${TICKED} and checked twice`;
/** One call's name for the state, or its body: `seq` orders the calls, one call's two being equal. `isKept` while it is still to be sent or answered. */
type Named = { seq: number; isKept: boolean; /** Whether it is a wish that the issue stays open: a reopening, or named after the merge. */ holds: boolean; isTakenBack?: true };
type Settling = {
  now: number;
  github: { body: string; state: string; reason: string | null; status: string; updatedAt: number };
  seq: number;
  /** The Human's calls for a body. One they gave up before a send of it could reach GitHub is taken out: it settled nothing. `isKept` while it is still to be sent or answered. */
  bodies: { seq: number; text: string; isKept: boolean; isSent?: true }[];
  states: Named[];
  /** The call after which someone last changed the state or status on GitHub. */
  othersSeq: number;
  /** The call after which someone last reopened the issue on GitHub. */
  reopenedSeq: number;
  /** The call by which the outcomes GitHub holds were settled: the Human's for that body, or else a number of its own for someone's tick there; null while they are not. */
  settledSeq: number | null;
  /** The number of the sync that read someone's tick on GitHub: a wish the Human made before it is from before the tick, as the issue showed them none. Null while it is not read, or where the tick was the Human's here. */
  tickReadSeq: number | null;
  /** The call after which they were last not settled on GitHub. */
  unsettledSeq: number;
  /** Whether someone unticked and ticked the outcome on GitHub with no read between the two, of which tmb knows nothing. */
  isUntickUnread: boolean;
  isMerged: boolean;
  /** Whether tmb cannot tell when, or by whom, the issue was reopened: the answer to a write of a state named by the Human was lost, or the outcome was ticked before a sync read of a reopening. */
  isInDoubt: boolean;
  /** Whether a close of tmb's own was sent and not taken. */
  hasCloseFailed: boolean;
};
type Write = "body" | "close";
/** How the writes of one run go, and what the Human does meanwhile: while the body or tmb's close is read, or while the body is on its way. */
type Run = { network: Network; close?: Network; beside?: { of: Write; at: At; run: () => Promise<void> } };
type At = "read" | "send" | "landed";
/** A moment of a run at which it can go otherwise; "status sent" is a write that names a status, of which GitHub can take a part. */
type Moment = `${Write} ${At}` | "status sent";
/** The moments from which a run differs from the one where all is well: where that one came to none of them, the two are the same. */
const DIFFERS_AT: Partial<Record<Network, Moment[]>> = {
  "answer lost": ["body send", "close read"],
  "lost on its way": ["body send", "close read"],
  refused: ["body send", "close read"],
  "in part": ["status sent", "close read"],
  "out of reach": ["body read", "close read"],
};
/** Whether all of an event's writes go well, with no call of the Human's while they are on their way. */
const isPlain = (name: string): boolean => /^[^(,]*( \(well\))?$/.test(name);
/** `variant` names the event this one differs from, and the moments from which it does. */
type SettlingEvent = { name: string; run: () => Promise<void>; variant?: { of: string; at: Moment[] }; /** Whether the state before it was judged by what it does. */ isJudged?: true };

const FrozenDate = Date;
/** From now on the clock moves on by a millisecond each time it is read, as a real one may have, until the test sets it anew. Answers how to stop that. */
function moveClockByReads(): () => void {
  let [set, reads] = [0, 0];
  const now = (): number => {
    const at = FrozenDate.now();
    if (at !== set) [set, reads] = [at, 0];
    return at + reads++;
  };
  globalThis.Date = class extends FrozenDate {
    constructor(...given: unknown[]) {
      super(...((given.length === 0 ? [now()] : given) as [number]));
    }
    static override now = now;
  } as DateConstructor;
  return () => void (globalThis.Date = FrozenDate);
}

/**
 * An issue whose one outcome is open, and whose work is merged, or is to be. The rules judged: tmb never closes it against a wish the Human
 * made in the call that asked for the body GitHub holds, or later, unless they took it back or someone changed the state on GitHub since; a
 * wish is a reopening, or a state or status named after the merge. Nor against a later reopening on GitHub. And with no wish, it is closed.
 */
class SettlingPlay {
  world!: Settling;
  readonly wrong: string[] = [];
  closes = 0;
  /** The moments the event under way came to. */
  readonly moments = new Set<Moment>();
  /** Whether every way a write can fail is tried; else those the orders from the merge on try already are left out, to keep the test short. */
  isWhole = true;
  /** The states from which the rest was judged, by what was left to do, and kept the rule. */
  private readonly rests = new Set<string>();
  private readonly db: RecordDb;
  private readonly settings = settings();
  private issueId = "";
  private work = { featureId: "", taskId: "" };

  constructor(private readonly store: Store, private readonly first: "open" | "closed") {
    this.db = dbOf(store);
    holdOpen(this.db);
  }

  async begin(): Promise<void> {
    const isOpen = this.first === "open";
    this.world = { now: START, github: { body: OPEN_OUTCOME, state: this.first, reason: isOpen ? null : "completed", status: isOpen ? "todo" : "done", updatedAt: START }, seq: 0, bodies: [], states: [], othersSeq: 0, reopenedSeq: 0, settledSeq: null, tickReadSeq: null, unsettledSeq: 0, isUntickUnread: false, isMerged: false, isInDoubt: false, hasCloseFailed: false };
    await this.at(() => this.sync({ network: "well" }));
    this.issueId = String(this.store.mirror.findMirrored("issue", "I1")!.id);
    const featureId = this.store.createFeature(HUMAN, { name: "feat/fix", baseBranch: "main", baseCommit: "0".repeat(40) });
    this.work = { featureId, taskId: this.store.appendTask(HUMAN, { issueId: this.issueId, title: "do it", state: "in_progress", featureId }) };
  }

  /** The work is merged, and tmb closes the issue if nothing holds it open. */
  async merge(run: Run = { network: "well" }): Promise<void> {
    this.world.isMerged = true;
    this.store.updateFeature(HUMAN, this.work.featureId, { state: "merged", prUrl: `https://${REMOTE}/pull/9` });
    this.store.updateTask(HUMAN, this.work.taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    await closeIssuesIfDone(this.store, LIFECYCLE, [this.issueId], this.writer(run));
  }

  async at(run: () => Promise<void>, after = STEP_MS): Promise<void> {
    this.tick(after);
    this.moments.clear();
    await run();
    const isPending = this.store.pendingChanges.outstanding(this.issueId, Infinity).some(({ field }) => field === "state");
    if (!isPending) for (const named of this.world.states) named.isKept = false;
    if (!this.store.pendingChanges.outstanding(this.issueId, Infinity).some(({ field }) => field === "body")) for (const body of this.world.bodies) body.isKept = false;
  }

  /** Runs `each` from the state the play is in, and comes back to it. */
  trial(each: () => Promise<void>): Promise<void> {
    return trial(this.db, this, each);
  }

  private tick(by = 1_000): number {
    this.world.now += by;
    setSystemTime(new Date(this.world.now));
    return this.world.now;
  }

  private raw(): Record<string, unknown> {
    const { body, state, reason, status, updatedAt } = this.world.github;
    return {
      node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "Old", body, state, state_reason: reason, status: { name: NAMES[status] }, issue_field_values: [],
      labels: [], assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: iso(START), updated_at: iso(updatedAt),
    };
  }

  /** GitHub takes these values, from someone there or from tmb. */
  private change(values: Partial<Pick<Settling["github"], "body" | "state" | "status">>, by: "someone" | "tmb"): void {
    const { github } = this.world;
    const own = values.state !== undefined && values.state !== github.state && values.status === undefined ? { status: values.state === "closed" ? "done" : "todo" } : {};
    const reason = values.state !== undefined && values.state !== github.state ? { reason: values.state === "closed" ? "completed" : "reopened" } : {};
    const { world } = this;
    const [was, is] = [github.body, values.body ?? github.body].map((body) => body !== OPEN_OUTCOME);
    if (is && !was) {
      world.settledSeq = (by === "tmb" ? world.bodies.findLast(({ text }) => text === values.body)?.seq : this.askedFor(values.body!)) ?? ++world.seq;
      // A reopening no sync has read is known only by the issue's update time, which the tick then moved: it may as well have come after it.
      if (github.state !== this.store.getIssue(this.issueId)!.state) world.isInDoubt = true;
    }
    if (was && !is) Object.assign(world, { settledSeq: null, tickReadSeq: null, unsettledSeq: ++world.seq });
    Object.assign(github, own, reason, values, { updatedAt: this.tick() });
  }

  /** The Human's last call for this body since the outcomes were last not settled. */
  private askedFor(body: string): number | undefined {
    return this.world.bodies.findLast(({ text, seq }) => text === body && seq > this.world.unsettledSeq)?.seq;
  }

  private judgeClose(): void {
    const { github, states, othersSeq, reopenedSeq, settledSeq, tickReadSeq } = this.world;
    this.closes += 1;
    if (github.state === "closed") this.wrong.push("tmb closes an issue that is closed already");
    if (settledSeq === null) return void this.wrong.push("tmb closes the issue though its outcome is not ticked");
    // Asked for again, it is the later call that settles it, as the Human may not know that GitHub took the first.
    const since = Math.max(settledSeq, tickReadSeq ?? 0, this.askedFor(github.body) ?? 0);
    const wish = states.findLast(({ isTakenBack, holds }) => !isTakenBack && holds);
    if (reopenedSeq > Math.max(settledSeq, this.askedFor(github.body) ?? 0)) this.wrong.push("tmb closes the issue though someone reopened it on GitHub since");
    if (wish !== undefined && wish.seq >= since && othersSeq < wish.seq) this.wrong.push("tmb closes the issue against a state the Human named with the body or later");
  }

  private writer({ network, close = network, beside }: Run): RemoteIssueWriter {
    const besides = async (of: Write, at: At) => {
      this.moments.add(`${of} ${at}`);
      if (beside?.of !== of || beside.at !== at) return;
      const { run } = beside;
      beside = undefined;
      this.tick();
      await run();
      this.tick();
    };
    return (target, edit, beforeSend) => {
      const of: Write = target.base === undefined ? "close" : "body";
      const goes = of === "close" ? close : network;
      let isRead = false;
      return writeIssue({
        target,
        edit,
        beforeSend,
        ask: async (request) => {
          this.moments.add(`${of} read`);
          if (of === "close" && goes !== "well") this.world.hasCloseFailed = true;
          if (goes === "out of reach") return offline;
          if (request.graphql !== undefined) return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: [] }, fieldTimeline: { nodes: [] } }] } });
          const answer = ok(this.raw());
          if (!isRead) await besides(of, "read");
          isRead = true;
          return answer;
        },
        send: async ({ fields }) => {
          if (fields.status !== undefined) this.moments.add("status sent");
          await besides(of, "send");
          if (goes === "refused") return { sent: true, status: 422, headers: {}, body: JSON.stringify({ message: "no" }) };
          for (const body of this.world.bodies) if (body.isKept && body.text === fields.body) body.isSent = true;
          if (goes === "lost on its way") return offline;
          if (of === "close") this.judgeClose();
          const { status, ...others } = fields as Record<string, string>;
          this.change({ ...others, ...(status === undefined ? {} : { status: goes === "in part" ? this.world.github.status : wordOf(status) }) }, "tmb");
          await besides(of, "landed");
          if (goes === "answer lost" && of === "body" && (fields.state ?? fields.status) !== undefined) this.world.isInDoubt = true;
          return goes === "answer lost" ? offline : ok(this.raw());
        },
      });
    };
  }

  private async sync(run: Run): Promise<void> {
    if (run.network === "out of reach") return;
    const began = new Date().toISOString();
    const folder = new Folder(this.store, ".", false, this.settings, () => began);
    folder.fold({ issues: [toIssue(this.raw(), REMOTE)], comments: [], pullRequests: [], milestones: [] });
    const { world } = this;
    if (world.settledSeq !== null && world.tickReadSeq === null && this.askedFor(world.github.body) === undefined && !world.bodies.some(({ seq }) => seq === world.settledSeq)) world.tickReadSeq = ++world.seq;
    const writer = this.writer(run);
    await folder.closeSettledIssues(writer);
    await sendPendingChanges(this.store, REMOTE, writer);
  }

  /** The Human's call. A state the issue shows is no edit and takes an earlier one back, and is their last word on it all the same. One tmb refuses whole, as it is sending the state just then, named nothing: they are told to try again. */
  private async call(input: { body?: string; status?: string; take_remote?: string[] }, run: Run): Promise<void> {
    const { world } = this;
    const seq = ++world.seq;
    const before = structuredClone({ bodies: world.bodies, states: world.states });
    const { state, status: shown } = this.store.getIssue(this.issueId)!;
    const isShown = input.status === shown;
    if (input.take_remote?.includes("state") || isShown) for (const named of world.states) if (named.isKept) named.isTakenBack = true;
    if (input.body !== undefined || input.take_remote?.includes("body")) world.bodies = world.bodies.filter(({ isKept, isSent }) => !isKept || isSent);
    if (input.body !== undefined) world.bodies.push({ seq, text: input.body, isKept: true });
    if (input.status !== undefined) world.states.push({ seq, isKept: true, holds: world.isMerged || state === "closed" });
    try {
      await runTool("issue_update", this.store, HUMAN, { id: this.issueId, ...input }, { projectDir: dir, remoteIssues: this.writer(run) });
    } catch (error) {
      if (!/was not changed|did not take/.test((error as Error).message)) throw error;
      if (/is being sent to GitHub now\. Try again/.test((error as Error).message)) Object.assign(world, before);
    }
  }

  events(): SettlingEvent[] {
    const events: SettlingEvent[] = [];
    const add = (name: string, run: () => Promise<void>, variant?: SettlingEvent["variant"]) => void events.push({ name, run, variant });
    /** One event for each way its writes can go, the plain one first. */
    const addEach = (what: string, networks: readonly Network[], run: (network: Network) => Promise<void>) => {
      for (const network of networks) add(`${what} (${network})`, () => run(network), network === "well" ? undefined : { of: `${what} (well)`, at: DIFFERS_AT[network]! });
    };
    const { github } = this.world;
    const pending = this.store.pendingChanges.outstanding(this.issueId, Infinity);
    const isPending = (field: string) => pending.some((change) => change.field === field);
    const reopen = (network: Network) => this.call({ status: "in_progress" }, { network });
    addEach("the Human ticks the outcome", this.isWhole ? ["well", "answer lost", "lost on its way", "out of reach"] : ["well", "out of reach"], (network) => this.call({ body: TICKED }, { network }));
    add("the Human ticks it in other words (out of reach)", () => this.call({ body: TICKED_AGAIN }, { network: "out of reach" }));
    addEach("the Human ticks it and sets in_progress", ["well", "in part", "answer lost", "out of reach"], (network) => this.call({ body: TICKED, status: "in_progress" }, { network }));
    addEach("the Human sets in_progress", ["well", "in part", "answer lost", "out of reach", "refused"], reopen);
    if (isPending("body")) {
      add("the Human takes the body back", () => this.call({ take_remote: ["body"] }, { network: "well" }));
      if (this.store.getIssue(this.issueId)!.body === OPEN_OUTCOME) add("the Human unticks it before it is sent", () => this.call({ body: OPEN_OUTCOME }, { network: "well" }));
    }
    if (isPending("state")) add("the Human takes the state back", () => this.call({ take_remote: ["state"] }, { network: "well" }));
    add("someone sets the status on GitHub", async () => {
      this.world.othersSeq = ++this.world.seq;
      this.change({ status: github.status === "todo" ? "in_progress" : "todo" }, "someone");
    });
    if (github.state === "closed") {
      add("someone reopens it on GitHub", async () => {
        this.world.othersSeq = this.world.reopenedSeq = ++this.world.seq;
        this.change({ state: "open" }, "someone");
      });
    }
    if (github.body === OPEN_OUTCOME) {
      add("someone ticks it on GitHub", async () => {
        if (this.store.getIssue(this.issueId)!.body !== OPEN_OUTCOME) this.world.isUntickUnread = true;
        this.change({ body: TICKED }, "someone");
      });
    } else {
      add("someone unticks it on GitHub", async () => this.change({ body: OPEN_OUTCOME }, "someone"));
    }
    if (this.isWhole && this.store.getIssue(this.issueId)!.body !== OPEN_OUTCOME) add("the Human unticks it and sets in_progress", () => this.call({ body: OPEN_OUTCOME, status: "in_progress" }, { network: "well" }));
    if (!this.world.isMerged) {
      events.push({ name: "the work is merged", run: () => this.merge(), isJudged: true });
      add("the work is merged, and during its close the Human sets in_progress", () => this.merge({ network: "well", beside: { of: "close", at: "read", run: () => reopen("well") } }), { of: "the work is merged", at: ["close read"] });
    }
    // The status the issue shows is one set back then, as another one is on its way.
    const { status } = this.store.getIssue(this.issueId)!;
    if (this.isWhole && status !== "in_progress" && status !== "done") add("the Human sets in_progress, and during its body (send) ticks the outcome and names the status shown", () => this.call({ status: "in_progress" }, { network: "well", beside: { of: "body", at: "send", run: () => this.call({ body: TICKED, status: status! }, { network: "well" }) } }), { of: "the Human sets in_progress (well)", at: ["body send"] });
    addEach("a sync", pending.length > 0 ? ["well", "answer lost", "in part"] : ["well"], (network) => this.sync({ network }));
    for (const close of this.isWhole ? (["refused", "out of reach"] as const) : []) add(`a sync, whose close is ${close}`, () => this.sync({ network: "well", close }), { of: "a sync (well)", at: ["close read"] });
    for (const network of this.isWhole ? (["well", "in part", "out of reach"] as const) : (["well", "out of reach"] as const)) {
      for (const [of, at] of [["body", "read"], ["body", "send"], ["body", "landed"], ["close", "read"]] as const) {
        const run: Run = { network: "well", beside: { of, at, run: () => reopen(network) } };
        const when = `, and during its ${of} (${at}) the Human sets in_progress (${network})`;
        if (isPending("body")) add(`a sync${when}`, () => this.sync(run), { of: "a sync (well)", at: [`${of} ${at}`] });
        else if (github.body === OPEN_OUTCOME) add(`the Human ticks the outcome${when}`, () => this.call({ body: TICKED }, run), { of: "the Human ticks the outcome (well)", at: [`${of} ${at}`] });
      }
    }
    return events;
  }

  /** The merge, if it is still to come, and two syncs with all in reach; where the Human made no wish that it stays open, and nobody else changed its state, the settled issue is closed. */
  async judgeRest(): Promise<void> {
    const came: string[] = [];
    /** Whether what is left to do from here was judged from the same state already. */
    const isJudged = (left: string): boolean => {
      const state = `${left} ${this.key()}`;
      came.push(state);
      return this.wrong.length === 0 && this.rests.has(state);
    };
    if (!this.world.isMerged) await this.at(() => this.merge());
    if (isJudged("two syncs")) return;
    await this.at(() => this.sync({ network: "well" }), KILLED_FOR_MS);
    if (isJudged("a sync")) return;
    await this.at(() => this.sync({ network: "well" }));
    const { github, settledSeq, tickReadSeq, states, othersSeq, isUntickUnread, isInDoubt, hasCloseFailed } = this.world;
    if (settledSeq !== null && !states.some(({ holds, seq }) => holds && seq >= (tickReadSeq ?? settledSeq)) && othersSeq < settledSeq && !isUntickUnread && !isInDoubt && !hasCloseFailed && github.state !== "closed") this.wrong.push("the outcomes are settled, nobody wished it open, and the issue stays open");
    if (this.wrong.length === 0) for (const state of came) this.rests.add(state);
  }

  /** The state as one text, each time and each id by its place among the others. */
  key(): string {
    const { now, ...world } = this.world;
    const all = (sql: string) => this.db.query(sql).all();
    const text = JSON.stringify([
      { ...world, github: { ...world.github, updatedAt: iso(world.github.updatedAt) } },
      all("SELECT body, state, status, remote_updated_at FROM issues"),
      all("SELECT id, field, value, base, base_updated_at, asked_at, state, why, theirs, theirs_changed_at, token, sending_until FROM pending_changes ORDER BY id"),
      all("SELECT field, set_at, sent, read FROM remote_guards ORDER BY field"),
      all("SELECT body, created_at FROM comments ORDER BY id DESC LIMIT 1"),
      all("SELECT max(id) AS id FROM events WHERE json_extract(data, '$.state') IS NOT NULL AND record_kind = 'issue'"),
    ]);
    const placed = (found: string, at: string[]) => `#${at.indexOf(found)}`;
    const times = [...new Set(text.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g))].sort((a, b) => Date.parse(a) - Date.parse(b));
    const ids = [...new Set(text.match(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g))].sort();
    return text.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (at) => placed(at, times)).replace(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g, (id) => placed(id, ids));
  }
}

const SETTLED: { first: "open" | "closed"; merged: Walked; mergedLaterToo: Walked }[] = [
  { first: "open", merged: { events: 6619, states: 5568 }, mergedLaterToo: { events: 8138, states: 6874 } },
  { first: "closed", merged: { events: 2745, states: 2341 }, mergedLaterToo: { events: 4468, states: 3825 } },
];
test.each(SETTLED)("in every short order, a body that settles the outcomes of an issue that was $first, its work merged before or later, closes it against no wish the Human made with it or later", async ({ first, merged, mergedLaterToo }) => {
  // A closed issue is read too, so one can be where the orders start.
  set("sync", { issues: { state: "all", direction: "bidirectional", push: ["fields"] } });
  const stopClock = moveClockByReads();
  try {
    const play = new SettlingPlay(openedStore(), first);
    await play.begin();
    const failures: string[] = [];
    let run = 0;
    /** By state, how many events were tried on from it, and how many of those could go wrong. */
    const tried = new Map<string, { left: number; wrong: number }[]>();
    const follow = async (order: string[], left: number, wrong: number): Promise<void> => {
      /** By event tried here, the moments it came to. */
      const cameTo = new Map<string, ReadonlySet<Moment>>();
      for (const { name, run: event, variant, isJudged } of play.events()) {
        const plain = variant === undefined ? undefined : cameTo.get(variant.of);
        if (plain !== undefined && !variant!.at.some((moment) => plain.has(moment))) continue;
        const isWrong = !isPlain(name);
        if ((left === 1 && isJudged) || (isWrong && wrong === 0)) continue;
        const rest = { left: left - 1, wrong: wrong - (isWrong ? 1 : 0) };
        await play.trial(async () => {
          await play.at(event);
          cameTo.set(name, new Set(play.moments));
          run += 1;
          const key = play.key();
          const before = tried.get(key) ?? [];
          if (play.wrong.length === 0 && before.some((each) => each.left >= rest.left && each.wrong >= rest.wrong)) return;
          if (play.wrong.length === 0 && before.length === 0) await play.trial(() => play.judgeRest());
          tried.set(key, [...before, rest]);
          if (play.wrong.length > 0) failures.push(told({ order: [...order, name], wrong: play.wrong.splice(0) }));
          else if (rest.left > 0 && failures.length < 5) await follow([...order, name], rest.left, rest.wrong);
        });
      }
    };
    await play.trial(async () => {
      await play.at(() => play.merge());
      await follow(["the work is merged"], 3, first === "open" ? 2 : 1);
      // A tick given up before it was sent, a wish, and then someone's tick on GitHub are three events more.
      const waits = play.events().find(({ name }) => name === "the Human ticks the outcome (out of reach)")!;
      await play.at(waits.run);
      await follow(["the work is merged", waits.name], 3, 0);
    });
    const walked = (work: string): Walked => {
      console.log(`an issue that was ${first}, its work ${work}: ${run} events over ${tried.size} states, ${play.closes} closes`);
      return { events: run, states: tried.size };
    };
    const fromMerge = walked("merged");
    // What comes after the merge was tried from there.
    play.isWhole = false;
    await follow([], 3, 1);
    const inAll = walked("merged later too");
    expect(failures).toEqual([]);
    expect(play.closes).toBeGreaterThan(0);
    expect({ unit: `an issue that was ${first}`, merged: fromMerge, mergedLaterToo: inAll }).toEqual({ unit: `an issue that was ${first}`, merged, mergedLaterToo });
  } finally {
    stopClock();
    setSystemTime();
  }
}, 120_000);
