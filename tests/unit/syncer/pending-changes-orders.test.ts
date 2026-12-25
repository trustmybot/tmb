// The rule on a change of the Human's that GitHub did not take at once (docs/architecture/TRAJECTORY.md, "A change the remote did not
// take yet is kept"), tried in every short order of events, and not only in the orders someone thought of. GitHub is a stand-in that holds
// one issue: no network, no `gh`.
//
// What is right is judged from the test's own small account (`Account`): who set each value on GitHub and when, which of GitHub's values
// the Human was last shown and as of when, which sends lost their answer, and what the Human asks for now. None of it is read from
// `sent_after`, `shown_token` or any other column the code decides by.
//
// Orders that lead to the same state are run on from there once: two states are the same when GitHub, the record, the kept changes and the
// account are, with each time replaced by its place among the others, as the code only asks which of two times is later.
import { beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { RemoteIssueWriter, Store } from "../../../src/engine/index.ts";
import { toIssue } from "../../../src/syncer/github.ts";
import { type Answer, type Ask, Folder, readDetails, writeIssue } from "../../../src/syncer/index.ts";
import { runTool, sendPendingChanges } from "../../lib/record.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, openedStore, REMOTE, set, settings, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();
beforeEach(() => set("sync", { issues: { direction: "bidirectional", push: ["fields"] } }));

const HUMAN = { kind: "human" } as const;
const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const START = Date.parse("2026-12-01T00:00:00Z");
/** The time between two events, in which GitHub's and this machine's clocks only go forward. */
const STEP_MS = 60_000;
/** How much later than the issue's `updated_at` GitHub dates the event of a change of an issue field, as measured on 2026-12-24. */
const FIELD_EVENT_DELAY_MS = 2_000;
const offline: Answer = { sent: false, why: "no_network", said: "no route" };
const iso = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

type Values = Record<string, string | null>;
type PendingChange = ReturnType<Store["pendingChanges"]["list"]>[number];

/** What becomes of the requests of one event: all is well, the write arrives and its answer is lost, the write is lost on its way, or GitHub is out of reach. */
type Network = "well" | "answer lost" | "lost on its way" | "out of reach";

/**
 * One kind of change that is sent as one: its fields as GitHub first holds them, the Human's edits, and other people's changes on GitHub.
 * The orders start where the record holds what GitHub does, and where the first of those changes was made and no sync read it yet.
 */
type Unit = { name: string; length: number; first: Values; edits: Values[]; others: Values[] };

const UNITS: Unit[] = [
  { name: "a title", length: 4, first: { title: "Old" }, edits: [{ title: "New" }, { title: "New 2" }], others: [{ title: "Theirs" }, { title: "Old" }] },
  {
    name: "a state with its status",
    length: 4,
    first: { state: "open", status: "todo" },
    edits: [{ state: "closed", status: "done" }, { state: "open", status: "in_progress" }],
    others: [{ status: "done" }, { state: "open" }, { state: "open", status: "todo" }],
  },
  { name: "a priority", length: 3, first: { priority: "high" }, edits: [{ priority: "low" }, { priority: "medium" }], others: [{ priority: "urgent" }, { priority: "high" }] },
];

const NAMES: Record<string, string> = { todo: "Todo", in_progress: "In progress", done: "Done", low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
const wordOf = (name: string): string => Object.keys(NAMES).find((word) => NAMES[word] === name)!;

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
  /** Each send whose answer never came: when it left, the fields it carried, and whether GitHub took it, which only this account knows. */
  unheard: { at: number; fields: string[]; arrived: boolean }[];
  /** What the Human asks for now, since when; null once it was taken back or settled. */
  asks: { values: Values; at: number } | null;
  /** The last thing asked for and not taken back, however it ended. */
  owed: { values: Values; at: number } | null;
  /** The tokens of the last conflict a call was refused with. */
  tokens: Record<string, string>;
};

type World = { now: number; github: GitHub; account: Account };
type Snapshot = { world: World; issue: Record<string, unknown>; pending: Record<string, unknown>[] };
type Event = { name: string; run: () => Promise<void> };

/** One issue on the stand-in and in a record, on which the events of an order are played, and which can be put back to an earlier state. */
class Play {
  world!: World;
  readonly wrong: string[] = [];
  private network: Network = "well";
  /** By whom the write under way is made: a sync sends what waits, a call of the Human's what it asks for. */
  private sender: "sync" | "human" = "human";
  private readonly db: { query(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown; run(...args: unknown[]): unknown } };
  private issueId = "";
  /** The states after one sync that a second one left as they should be. */
  private readonly rests = new Set<string>();

  constructor(private readonly store: Store, private readonly unit: Unit) {
    this.db = (store as unknown as { log: { db: Play["db"] } }).log.db;
  }

  /** Keeps every write of the test in one transaction that is never committed, so no event waits for the disk. */
  holdOpen(): void {
    this.db.query("BEGIN").run();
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
        tokens: {},
      },
    };
    await this.at(() => this.poll("well"));
    this.issueId = String(this.store.mirror.findMirrored("issue", "I1")!.id);
  }

  snapshot(): Snapshot {
    return {
      world: structuredClone(this.world),
      issue: this.db.query("SELECT * FROM issues WHERE id = ?").get(this.issueId) as Record<string, unknown>,
      pending: this.db.query("SELECT * FROM pending_changes ORDER BY id").all() as Record<string, unknown>[],
    };
  }

  restore({ world, issue, pending }: Snapshot): void {
    this.world = structuredClone(world);
    this.wrong.length = 0;
    const columns = Object.keys(issue);
    this.db.query(`UPDATE issues SET ${columns.map((column) => `"${column}" = ?`).join(", ")} WHERE id = ?`).run(...columns.map((column) => issue[column]), this.issueId);
    this.db.query("DELETE FROM pending_changes").run();
    for (const row of pending) this.db.query(`INSERT INTO pending_changes (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  }

  /** Runs one event a step later than what came before it. */
  async at(run: () => Promise<void>): Promise<void> {
    this.world.now += STEP_MS;
    setSystemTime(new Date(this.world.now));
    await run();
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

  private readonly ask: Ask = async (request) => {
    if (this.network === "out of reach") return offline;
    if (request.graphql !== undefined) {
      const node = ({ __typename, at, to, by }: GitHub["timeline"][number]) => ({ __typename, createdAt: iso(at), actor: { login: by }, ...(__typename.startsWith("IssueField") ? { issueField: { name: "Priority" }, newValue: to } : {}) });
      const items = (ofField: boolean) => ({ nodes: this.world.github.timeline.filter(({ __typename }) => __typename.startsWith("IssueField") === ofField).slice(-30).map(node) });
      return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: items(false), fieldTimeline: items(true) }] } });
    }
    if (request.path.startsWith("orgs/")) return ok([{ id: 7, name: "Priority", options: ["Urgent", "High", "Medium", "Low"].map((name) => ({ name })) }]);
    return ok(this.raw());
  };

  private readonly writer: RemoteIssueWriter = (target, edit, beforeSend) =>
    writeIssue({
      target,
      edit,
      beforeSend,
      ask: this.ask,
      send: async ({ method, fields }) => {
        const priority = (fields.issue_field_values as { value: string }[] | undefined)?.[0]?.value;
        const values: Values = method === "POST" ? { priority: wordOf(priority!) } : { ...(fields as Values), ...(fields.status === undefined ? {} : { status: wordOf(String(fields.status)) }) };
        this.judgeSend(values);
        if (this.network === "answer lost" || this.network === "lost on its way") this.world.account.unheard.push({ at: this.world.now, fields: Object.keys(values), arrived: this.network === "answer lost" });
        if (this.network === "lost on its way") return offline;
        this.change("me", values);
        if (this.network === "answer lost") return offline;
        for (const field of Object.keys(this.unit.first)) this.world.account.recordReadAt[field] = this.world.now;
        return ok(method === "POST" ? this.raw().issue_field_values : this.raw());
      },
    });

  /** Someone sets these values on GitHub, a second later; one it holds already is no change. */
  private change(who: "me" | "other", values: Values): void {
    const { github, account } = this.world;
    const changed = Object.entries(values).filter(([field, value]) => github.values[field] !== value);
    if (changed.length === 0) return;
    const at = this.tick();
    const by = who === "me" ? "me" : "bo";
    github.updatedAt = at;
    for (const [field, value] of changed) {
      github.values[field] = value;
      account.setBy[field] = { who, at };
      if (field === "title") github.timeline.push({ __typename: "RenamedTitleEvent", at, to: value, by });
      if (field === "state") github.timeline.push({ __typename: value === "open" ? "ReopenedEvent" : "ClosedEvent", at, to: value, by });
      if (field === "priority") github.timeline.push({ __typename: "IssueFieldChangedEvent", at: at + FIELD_EVENT_DELAY_MS, to: NAMES[value!]!, by });
    }
    account.history.push({ at, values: Object.fromEntries(Object.keys(this.unit.first).map((field) => [field, github.values[field]!])) });
  }

  // --- the rules --------------------------------------------------------------------------

  /**
   * Judges a write as it leaves, whatever becomes of it. A value set again after a send that may have arrived is a new one, though it reads
   * the same. GitHub's timeline names no change of a status, so of one it is held to the sends that did arrive.
   */
  private judgeSend(values: Values): void {
    const { github, account } = this.world;
    const { asks } = account;
    for (const [field, value] of Object.entries(values)) {
      if (asks === null || asks.values[field] !== value) this.wrong.push(`sent ${field} ${JSON.stringify(value)}, which the Human ${asks === null ? "does not ask for any more" : `replaced by ${JSON.stringify(asks.values[field])}`}`);
      if (github.values[field] === value) continue;
      const set = account.setBy[field]!;
      const shown = account.shown[field]!;
      if (set.who === "me") continue;
      if (shown.value !== github.values[field]) this.wrong.push(`sent ${field} ${JSON.stringify(value)} over ${JSON.stringify(github.values[field])}, which someone set, while the Human was last shown ${JSON.stringify(shown.value)}`);
      else if (account.unheard.some((sent) => sent.at > shown.at && sent.at < set.at && sent.fields.includes(field) && (sent.arrived || field !== "status"))) this.wrong.push(`sent ${field} ${JSON.stringify(value)} over ${JSON.stringify(github.values[field])}, which someone set again after a send whose answer never came, and the Human was not shown it since`);
    }
    if (this.sender === "sync" && this.live().some(({ state }) => state === "conflict")) this.wrong.push(`a sync sent ${JSON.stringify(values)}, which waits for the Human's answer`);
  }

  /** Judges what is left once GitHub is in reach and two syncs ran. */
  async judgeRest(): Promise<void> {
    await this.at(() => this.poll("well"));
    const synced = this.key();
    if (this.wrong.length === 0 && this.rests.has(synced)) return;
    await this.at(() => this.poll("well"));
    this.judgeRows();
    if (this.wrong.length === 0) this.rests.add(synced);
  }

  private judgeRows(): void {
    const { github, account } = this.world;
    const rows = this.store.pendingChanges.list(this.issueId);
    for (const { field, value, state, why, theirs, sendingUntil } of rows) {
      if (state === "waiting" || sendingUntil !== null) this.wrong.push(`the change of its ${field} to ${JSON.stringify(value)} still waits, or is marked as being sent, with GitHub in reach`);
      if ((state === "conflict" || state === "superseded" || state === "discarded") && !why && theirs === null) this.wrong.push(`the ${state} change of its ${field} does not say what happened`);
    }
    const record = this.record();
    for (const [field, value] of Object.entries(record)) if (value !== github.values[field]) this.wrong.push(`the record says the ${field} is ${JSON.stringify(value)}, and GitHub holds ${JSON.stringify(github.values[field])}`);
    const { owed } = account;
    if (owed === null) return;
    for (const [field, value] of Object.entries(owed.values)) {
      const row = rows.findLast((each) => each.field === field && JSON.stringify(each.value) === JSON.stringify(value));
      const isTold = row !== undefined && (row.state === "conflict" || row.state === "superseded");
      if (!isTold && !this.wasHeldSince(field, value, owed.at)) this.wrong.push(`the change of its ${field} to ${JSON.stringify(value)} was never made, and no row says so (${row === undefined ? "there is none" : row.state})`);
    }
  }

  /** Whether GitHub held this value of the field at any time from `since` on. */
  private wasHeldSince(field: string, value: string | null, since: number): boolean {
    const { history } = this.world.account;
    return history.some(({ values }, at) => values[field] === value && (history[at + 1]?.at ?? Infinity) > since);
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
    if (this.live().length === 0) this.world.account.asks = null;
  }

  private async poll(network: Network): Promise<void> {
    Object.assign(this, { network, sender: "sync" });
    const { account } = this.world;
    const folder = new Folder(this.store, ".", false, settings());
    const changes = { issues: [toIssue(this.raw(), REMOTE)], comments: [], pullRequests: [], milestones: [] };
    const ids = folder.wanted(changes as never).beforeFold.map(({ remoteId }) => remoteId);
    const details = ids.length === 0 ? new Map() : (await readDetails({ repo: REPO, ask: this.ask, ids, now: new Date() })).found;
    folder.fold(changes, details);
    for (const field of Object.keys(this.unit.first)) account.recordReadAt[field] = this.world.now;
    await sendPendingChanges(this.store, REMOTE, this.writer);
    if (this.issueId !== "") this.settleAsks();
  }

  /** The Human's call: what it asks for, and what the answer shows. */
  private async call(input: Record<string, unknown>, network: Network): Promise<void> {
    Object.assign(this, { network, sender: "human" });
    const { account } = this.world;
    try {
      const { changed } = (await runTool("issue_update", this.store, HUMAN, { id: this.issueId, ...input }, { projectDir: dir, remoteIssues: this.writer })) as { changed: string[] };
      // An answer that names a field as changed says GitHub holds the value asked for, and the record then has the unit as GitHub answered it.
      if (changed.length > 0) {
        for (const [field, value] of Object.entries(account.asks?.values ?? {})) account.shown[field] = { value, at: this.world.now };
        for (const field of Object.keys(this.unit.first)) account.recordReadAt[field] = this.world.now;
      }
    } catch (error) {
      const { conflicts } = error as { conflicts?: { field: string; theirs: string | null; token: string }[] };
      if (conflicts === undefined) throw error;
      for (const { field, theirs, token } of conflicts) {
        account.shown[field] = { value: theirs, at: this.world.now };
        account.tokens[field] = token;
      }
    }
    this.settleAsks();
  }

  private async edit(values: Values, network: Network): Promise<void> {
    const { account } = this.world;
    this.look();
    const record = this.record();
    const asked = Object.fromEntries(Object.entries(values).filter(([field, value]) => record[field] !== value));
    // Asking for what the issue shows is no edit: it takes an earlier one back.
    account.asks = account.owed = Object.keys(asked).length === 0 ? null : { values: asked, at: this.world.now };
    await this.call("status" in values ? { status: values.status } : values, network);
  }

  private async answer(tokens: Record<string, string>, network: Network): Promise<void> {
    const { account } = this.world;
    const rows = this.live();
    const values = Object.fromEntries(rows.map(({ field, value }) => [field, value as string | null]));
    // A status asked for alone asks for the state it stands for too.
    const whole = this.unit.edits.find((edit) => Object.entries(values).every(([field, value]) => edit[field] === value))!;
    account.asks = { values: whole, at: this.world.now };
    // As in an edit, what the issue shows already is not asked for.
    const record = this.record();
    account.owed = { values: Object.fromEntries(Object.entries(values).filter(([field, value]) => record[field] !== value)), at: this.world.now };
    await this.call({ ...values, replace_remote: tokens }, network);
  }

  private async takeBack(): Promise<void> {
    const { account } = this.world;
    account.asks = account.owed = null;
    await this.call({ take_remote: this.live().map(({ field }) => field) }, "well");
  }

  /** Someone's first change on GitHub, which no sync has read. */
  async changeUnread(): Promise<void> {
    this.change("other", this.unit.others[0]!);
  }

  /** The events that can come next. */
  events(): Event[] {
    const { edits, others } = this.unit;
    const { github, account } = this.world;
    const said = (values: Values) => Object.entries(values).map(([field, value]) => `${field} ${value}`).join(", ");
    const events: Event[] = [];
    const add = (name: string, run: () => Promise<void>) => void events.push({ name, run });
    for (const values of edits) for (const network of ["well", "answer lost"] as const) add(`the Human sets ${said(values)} (${network})`, () => this.edit(values, network));
    for (const network of ["lost on its way", "out of reach"] as const) add(`the Human sets ${said(edits[0]!)} (${network})`, () => this.edit(edits[0]!, network));
    add("a sync", () => this.poll("well"));
    if (this.live().some(({ state }) => state === "waiting")) add("a sync, its send's answer lost", () => this.poll("answer lost"));
    for (const values of others) {
      if (Object.entries(values).some(([field, value]) => github.values[field] !== value)) add(`someone sets ${said(values)} on GitHub`, async () => this.change("other", values));
    }
    const live = this.live();
    if (live.length > 0) add("the Human takes it back", () => this.takeBack());
    const listed = Object.fromEntries(live.flatMap(({ state, field, theirs }) => (state === "conflict" && theirs?.token ? [[field, theirs.token]] : [])));
    if (Object.keys(listed).length > 0) {
      const list = () => {
        // The list shows each conflict's value as a sync, or the refusal, last read it.
        for (const { field, theirs } of this.live()) if (theirs !== null && field in listed) account.shown[field] = { value: theirs.value as string | null, at: Math.max(account.shown[field]!.at, account.recordReadAt[field]!) };
      };
      for (const network of ["well", "answer lost"] as const) add(`the Human answers with the token listed (${network})`, async () => (list(), await this.answer(listed, network)));
      const old = Object.fromEntries(Object.keys(listed).flatMap((field) => (account.tokens[field] === undefined ? [] : [[field, account.tokens[field]]])));
      if (Object.keys(old).length > 0 && JSON.stringify(old) !== JSON.stringify(listed)) add("the Human answers with the token of the last refusal", () => this.answer(old, "well"));
    }
    return events;
  }

  // --- the state ------------------------------------------------------------------------------

  /** The state as one text, equal for two that no later event can tell apart. */
  key(): string {
    const { github, account } = this.world;
    const issue = this.store.mirror.rowOf("issue", this.issueId)!;
    const all = this.store.pendingChanges.list(this.issueId);
    const isLive = ({ state }: PendingChange) => state === "waiting" || state === "conflict";
    // A settled row counts by its send in doubt, by the state it ended in where it is the newest of its field, and by its place.
    const rows = all.filter((row) => isLive(row) || row.sentAfter !== null || all.findLast(({ field }) => field === row.field) === row);
    const time = (at: string | null) => (at === null ? null : `@${Date.parse(at)}`);
    const oldest = Math.min(...Object.values(account.shown).map(({ at }) => at), ...Object.values(account.recordReadAt), Date.parse(String(issue.remote_updated_at)), ...rows.flatMap(({ sentAfter, baseUpdatedAt }) => [sentAfter, baseUpdatedAt].flatMap((at) => (at === null ? [] : [Date.parse(at)]))));
    const state = {
      github: [github.values, `@${github.updatedAt}`, github.timeline.filter(({ at }) => at > oldest).map(({ __typename, at, to, by }) => [__typename, `@${at}`, to, by])],
      record: [this.record(), time(String(issue.remote_updated_at))],
      rows: rows.map((row) =>
        isLive(row)
          ? [row.field, row.value, row.base, time(row.baseUpdatedAt), time(row.askedAt), row.state, row.why !== null, row.theirs && [row.theirs.token, time(row.theirs.changedAt)], row.shownToken, time(row.sendingUntil), time(row.sentAfter)]
          : [row.field, row.value, row.base, row.state, row.why !== null, time(row.sentAfter)],
      ),
      account: {
        setBy: Object.values(account.setBy).map(({ who, at }) => [who, `@${at}`]),
        shown: Object.values(account.shown).map(({ value, at }) => [value, `@${at}`]),
        read: Object.values(account.recordReadAt).map((at) => `@${at}`),
        unheard: account.unheard.filter(({ at }) => at > oldest).map(({ at, fields, arrived }) => [`@${at}`, fields, arrived]),
        asks: account.asks?.values,
        owed: account.owed && Object.entries(account.owed.values).map(([field, value]) => [field, value, this.wasHeldSince(field, value, account.owed!.at)]),
        tokens: account.tokens,
      },
    };
    const text = JSON.stringify(state);
    const times = [...new Set(text.match(/@\d+/g))].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    return text.replace(/@\d+/g, (at) => `@${times.indexOf(at)}`);
  }
}

type Found = { orders: number; run: number; states: number; failures: { order: string[]; wrong: string[] }[] };

/** Runs every order of events up to `length`, the shorter first, and judges each. */
async function runOrders(play: Play, length: number, stopAfter: number): Promise<Found> {
  play.holdOpen();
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
      const count = play.events().length;
      const reached: string[] = [];
      for (let which = 0; which < count && failures.length < stopAfter; which++) {
        play.restore(at);
        const event = play.events()[which]!;
        await play.at(event.run);
        run += 1;
        const key = play.key();
        reached.push(key);
        if (play.wrong.length === 0 && seen.has(key)) continue;
        const after = play.snapshot();
        if (play.wrong.length === 0) await play.judgeRest();
        if (play.wrong.length > 0) failures.push({ order: [...order, event.name], wrong: [...play.wrong] });
        else next.push((seen.add(key), { key, at: after, order: [...order, event.name] }));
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
  } finally {
    setSystemTime();
  }
});
