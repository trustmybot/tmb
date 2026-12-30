// Local issues, and the notes on them, posted on GitHub under short random orders of events: syncs whose send lands or not and ends in every way, a killed process,
// another process's sync in the middle, a list that shows a new issue late, edits, closes, partial reads, and changes on GitHub. Afterwards there is one issue on GitHub and one
// row in the record for each issue and each note written, and neither side lost a value. GitHub is a stand-in: no network, no `gh`.
//
// Not among the events, as the design accepts them: a title or a body changed on GitHub before the first read of a send that lost its
// answer, by which that issue is no longer recognised.
import { Database } from "bun:sqlite";
import { beforeEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { Answer } from "../../../src/syncer/index.ts";
import { runTool } from "../../lib/record.ts";
import { IssuesStandIn, refusal, timedOut, unreachable } from "../../lib/issues-stand-in.ts";
import { dir, openedStore, set, setUpEachTest } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
Database.MAX_QUERY_CACHE_SIZE = 1_000;
setUpEachTest();

const HUMAN = { kind: "human" } as const;
const START = Date.parse("2026-12-01T00:00:00Z");
/** Longer than a poll's claim and a send last. */
const LAPSED_MS = 180_000;
const EVENTS = 6;
const ORDERS = 50;
const PRIVACY_ORDERS = 200;

/** A generator of the same numbers for the same seed (mulberry32). */
function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296 * below) | 0;
  };
}

type WrittenNote = { id: string; issueId: string; kind: string; body: string };
type Written = { id: string; title: string; closed: boolean; labels: Set<string> };
/** Longer than the shortest time between two syncs, and shorter than the longest. */
const LISTED_AFTER_MS = 7_000;
const ENDS = ["answered", "timeout", "502", "killed", "refused", "access refused", "rate limit", "offline"] as const;
const LABELS = ["area/tests", "theme/regression", "theme/tech-debt"];

class Play {
  readonly written: Written[] = [];
  readonly notes: WrittenNote[] = [];
  readonly told: string[] = [];
  private time = START;

  constructor(private readonly pick: (below: number) => number, readonly github: IssuesStandIn) {
    this.later(0);
  }

  private oneOf<T>(values: readonly T[]): T {
    return values[this.pick(values.length)]!;
  }

  private later(ms = LAPSED_MS): void {
    setSystemTime(new Date((this.time += ms)));
  }

  private tool(name: "issue_create" | "issue_update" | "issue_note", input: Record<string, unknown>): Promise<unknown> {
    return runTool(name, openedStore(), HUMAN, input, { projectDir: dir, remoteIssues: this.github.writer });
  }

  /** Titles are few, so issues of the same text are common. */
  private async write(): Promise<void> {
    const title = this.oneOf(["Same", "Same", "Other"]);
    const { id } = (await this.tool("issue_create", { title, body: "Text\nof two lines" })) as { id: string };
    this.written.push({ id, title, closed: false, labels: new Set() });
    this.told.push(`write ${title}`);
  }

  private async note(): Promise<void> {
    const issue = this.oneOf(this.written);
    const [kind, body] = [this.oneOf(["note", "decision"]), this.oneOf(["Same thought", "Same thought", "Other"])];
    const { id } = (await this.tool("issue_note", { issue_id: issue.id, kind, body })) as { id: string };
    this.notes.push({ id, issueId: issue.id, kind, body });
    this.told.push(`${kind} ${body} on ${this.written.indexOf(issue)}`);
  }

  private async edit(): Promise<void> {
    const issue = this.oneOf(this.written);
    const what = this.oneOf(["title", "label", "close"] as const);
    this.told.push(`${what} of ${this.written.indexOf(issue)}`);
    if (what === "title") {
      issue.title = this.oneOf(["Same", "Renamed"]);
      await this.tool("issue_update", { id: issue.id, title: issue.title });
    } else if (what === "close") {
      issue.closed = true;
      await this.tool("issue_update", { id: issue.id, state: "closed" });
    } else {
      const label = this.oneOf(LABELS);
      issue.labels.add(label);
      const held = openedStore().getIssue(issue.id)!.labels;
      await this.tool("issue_update", { id: issue.id, labels: [...held.filter((name) => name.split("/")[0] !== label.split("/")[0]), label] });
      for (const other of LABELS) if (other !== label && other.split("/")[0] === label.split("/")[0]) issue.labels.delete(other);
    }
  }

  /** A sync one of whose sends, the first of an issue or the first of a comment, ends as `end`, on GitHub or not, with something else happening while it is under way. */
  private async sync(): Promise<void> {
    const end = this.oneOf(ENDS);
    const lands = end === "answered" || (["timeout", "502", "killed"].includes(end) && this.pick(2) === 0);
    const beside = this.oneOf(["nothing", "nothing", "edit", "sync"] as const);
    const of = this.oneOf(["issue", "comment"] as const);
    this.told.push(`sync: ${of} ${end}, ${lands ? "landed" : "not landed"}, beside it ${beside}`);
    const reached = Promise.withResolvers<void>();
    const answers: Partial<Record<(typeof ENDS)[number], Answer>> = { timeout: timedOut, "502": refusal(502, "Bad gateway"), refused: refusal(422, "no"), "access refused": refusal(403, "Resource not accessible"), "rate limit": refusal(429, "slow", { "retry-after": "60" }), offline: unreachable };
    this.github.inTheWay[of === "issue" ? (lands ? "landed" : "opening") : lands ? "commentLanded" : "commenting"] = async () => {
      this.github.inTheWay = {};
      if (beside === "edit") await this.edit();
      if (beside === "sync") {
        this.later();
        await this.github.sync();
      }
      reached.resolve();
      return end === "killed" ? new Promise<undefined>(() => undefined) : answers[end];
    };
    await Promise.race([this.github.sync(), reached.promise.then(() => (end === "killed" ? undefined : new Promise(() => undefined)))]);
    this.github.inTheWay = {};
    if (this.pick(2) === 0) return;
    this.later(1_000);
    if (this.pick(2) === 0) this.changeOnGithub();
    this.told.push("a sync a second later");
    await this.github.sync();
  }

  private async partialSync(): Promise<void> {
    this.told.push("a sync that reads a part");
    const sends = () => this.github.opened.length + this.github.commented.length;
    const before = sends();
    this.github.inTheWay = { [this.oneOf(["listing", "commentListing"] as const)]: () => this.oneOf([refusal(500, "no"), unreachable]) };
    await this.github.sync();
    this.github.inTheWay = {};
    if (sends() !== before) throw new Error("a partial read posted something");
  }

  private changeOnGithub(): void {
    const issue = this.github.issues.length === 0 ? undefined : this.oneOf(this.github.issues);
    if (issue === undefined) return;
    const closes = this.pick(2) === 0;
    this.told.push(`GitHub ${closes ? "closes" : "labels"} #${issue.number}`);
    const updated_at = new Date(this.time).toISOString().replace(".000Z", "Z");
    if (closes) Object.assign(issue, { state: "closed", state_reason: "completed", closed_at: updated_at, updated_at });
    else if (!issue.labels.some(({ name }: { name: string }) => name === "from-github")) Object.assign(issue, { labels: [...issue.labels, { name: "from-github" }], updated_at });
  }

  async run(): Promise<void> {
    await this.github.sync();
    await this.write();
    await this.note();
    for (let event = 0; event < EVENTS; event++) {
      this.later(this.oneOf([1_000, LAPSED_MS]));
      const next = this.pick(12);
      if (next < 1 && this.written.length < 3) await this.write();
      else if (next < 4) await this.edit();
      else if (next < 8) await this.sync();
      else if (next < 9) await this.partialSync();
      else if (next < 10) this.changeOnGithub();
      else await this.note();
    }
    for (const { id } of this.written) if (openedStore().pendingPosts.liveOf({ issueId: id })?.state === "refused") await this.tool("issue_update", { id, body: "Another text" });
    for (let settle = 0; settle < 4; settle++) {
      this.later();
      await this.github.sync();
    }
  }

  private wrongNotes(): string[] {
    const store = openedStore();
    const wrong: string[] = [];
    const rows = this.written.flatMap(({ id }) => store.listComments(id));
    if (rows.length !== this.notes.length) wrong.push(`${rows.length} rows for ${this.notes.length} notes`);
    const tied = this.notes.flatMap(({ id }) => store.mirror.rowOf("comment", id)!.remote_id ?? []);
    if (new Set(tied).size !== tied.length || tied.length !== this.github.comments.length) wrong.push(`${this.github.comments.length} comments on GitHub, tied to ${tied.join(", ")}`);
    for (const [index, { id, issueId, kind, body }] of this.notes.entries()) {
      const row = store.mirror.rowOf("comment", id)!;
      const on = this.github.comments.find(({ node_id }) => node_id === row.remote_id);
      const live = store.pendingPosts.liveOf({ commentId: id });
      if (row.kind !== kind || row.body !== body) wrong.push(`note ${index} is now ${row.kind} ${row.body}`);
      if (live !== null && live.state !== "refused") wrong.push(`note ${index} is still ${live.state}`);
      const issue = store.mirror.rowOf("issue", issueId)!;
      if (on === undefined ? issue.remote_id !== null && live === null : !on.body.startsWith(body) || !on.html_url.startsWith(`${issue.remote_url}#`)) wrong.push(`note ${index} is ${on === undefined ? "not on GitHub" : `${on.body} at ${on.html_url}`}`);
    }
    return wrong;
  }

  /** What is wrong once all is settled. */
  wrong(): string[] {
    const store = openedStore();
    const wrong: string[] = [];
    const rows = this.written.map((issue) => ({ issue, row: store.mirror.rowOf("issue", issue.id)! }));
    if (store.listIssues({}).length !== this.written.length) wrong.push(`${store.listIssues({}).length} rows for ${this.written.length} issues`);
    const tied = rows.flatMap(({ row }) => (row.remote_id === null ? [] : [String(row.remote_id)]));
    if (new Set(tied).size !== tied.length || tied.length !== this.github.issues.length) wrong.push(`${this.github.issues.length} issues on GitHub, tied to ${tied.join(", ")}`);
    for (const { issue, row } of rows) {
      const on = this.github.issues.find(({ node_id }) => node_id === row.remote_id);
      const name = `issue ${this.written.indexOf(issue)}`;
      if (store.pendingPosts.liveOf({ issueId: issue.id }) !== null) wrong.push(`${name} is still queued`);
      if (on === undefined) {
        if (!issue.closed) wrong.push(`${name} is not on GitHub`);
        continue;
      }
      const labels = on.labels.map((label: { name: string }) => label.name).sort();
      if (on.title !== issue.title || row.title !== issue.title) wrong.push(`${name} is titled ${on.title} on GitHub, ${row.title} here, not ${issue.title}`);
      if (issue.closed && on.state !== "closed") wrong.push(`${name} is open on GitHub`);
      if (row.state !== on.state) wrong.push(`${name} is ${row.state} here, ${on.state} on GitHub`);
      if ([...issue.labels].some((label) => !labels.includes(label))) wrong.push(`${name} lost a label: ${labels.join(", ")} for ${[...issue.labels].join(", ")}`);
      if (JSON.stringify((JSON.parse(String(row.labels)) as string[]).sort()) !== JSON.stringify(labels)) wrong.push(`${name} has ${row.labels} here, ${labels.join(", ")} on GitHub`);
    }
    return [...wrong, ...this.wrongNotes()];
  }
}

beforeEach(() => {
  set("account", "me");
  set("sync", { issues: { direction: "bidirectional", push: ["issues", "fields", "notes", "decisions"] } });
});

/** `bot` is a sign-in the account setting does not name. */
const ORDERS_BY_LOGIN = (["me", "bot"] as const).flatMap((login) => Array.from({ length: ORDERS }, (_, seed) => [seed, login] as const));

test.each(ORDERS_BY_LOGIN)("order %d with gh signed in as %s leaves one issue or comment on GitHub and one row for each written", async (seed, login) => {
  const github = new IssuesStandIn(login);
  if (seed % 2 === 1) github.listedAfterMs = LISTED_AFTER_MS;
  const play = new Play(seeded(seed), github);
  try {
    await play.run();
    expect({ wrong: play.wrong(), told: play.told }).toEqual({ wrong: [], told: play.told });
  } finally {
    setSystemTime();
  }
});

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
/** The settings an order moves between; `names` says whether issues are in the setting, `posts` whether a write may queue one now. */
const SETTINGS = {
  "names issues": { names: true, posts: true, sync: { issues: { direction: "bidirectional", push: ["issues", "fields", "notes"] } } },
  "issues left out": { names: false, posts: false, sync: { issues: { direction: "bidirectional", push: ["fields", "notes"] } } },
  "pushes nothing": { names: false, posts: false, sync: { issues: { direction: "bidirectional", push: [] } } },
  "pulls": { names: false, posts: false, sync: { issues: { direction: "pull" } } },
  "sync off": { names: true, posts: false, sync: { enabled: false, issues: { direction: "bidirectional", push: ["issues", "fields", "notes"] } } },
} as const;
const PRIVACY_EVENTS = 16;
/** `isPublic` says whether it may go up without another word of the user's. A note goes by its own kind once its issue is on GitHub. */
type Text = { mark: string; isPublic: boolean; isNote?: true };
type Kept = { id: string; texts: Text[]; isAsked: boolean };

/** Orders of queueing, dropping, closing, reopening, writing and setting changes, with a model of its own of what may be public by then. */
class PrivacyPlay {
  readonly told: string[] = [];
  readonly wrong: string[] = [];
  private readonly issues: Kept[] = [];
  private setting: keyof typeof SETTINGS = "names issues";
  private marks = 0;
  private time = START;

  constructor(private readonly pick: (below: number) => number, readonly github: IssuesStandIn) {}

  private oneOf<T>(values: readonly T[]): T {
    return values[this.pick(values.length)]!;
  }

  private change(to: keyof typeof SETTINGS): void {
    set("sync", SETTINGS[(this.setting = to)].sync);
    this.told.push(to);
  }

  private text(): Text {
    return { mark: `text-${++this.marks}.`, isPublic: SETTINGS[this.setting].names };
  }

  private stateOf = ({ id }: Kept) => openedStore().pendingPosts.liveOf({ issueId: id })?.state;

  private async create(): Promise<void> {
    const text = this.text();
    const { id } = (await runTool("issue_create", openedStore(), PLANNER, { title: text.mark, body: "" }, { projectDir: dir })) as { id: string };
    this.issues.push({ id, texts: [text], isAsked: SETTINGS[this.setting].posts });
    this.told.push(`an agent files ${this.issues.length - 1}`);
  }

  private async write(): Promise<void> {
    const issue = this.oneOf(this.issues);
    const { id, texts } = issue;
    const row = openedStore().mirror.rowOf("issue", id)!;
    // Once on GitHub it takes no agent's edit, and the user's goes there by another rule.
    if (row.remote_id !== null) return;
    const actor = this.pick(4) === 0 ? HUMAN : PLANNER;
    const what = this.oneOf(["title", "body", "assign", "state", "note"] as const);
    this.told.push(`${actor.kind} ${what} of ${this.issues.indexOf(issue)}`);
    const text = this.text();
    if (what === "note") {
      await runTool("issue_note", openedStore(), actor, { issue_id: id, kind: "note", body: text.mark }, { projectDir: dir });
      texts.push({ ...text, isNote: true });
      if (!SETTINGS[this.setting].names && this.stateOf(issue) !== "sending") issue.isAsked = false;
      return;
    }
    const isClosed = row.state === "closed";
    const isSending = this.stateOf(issue) === "sending";
    const assigned = (JSON.parse(String(row.assignees ?? "[]")) as string[]).length > 0;
    const change = { title: { title: text.mark }, body: { body: text.mark }, assign: { assignees: assigned ? [] : ["octocat"] }, state: { state: isClosed ? "open" : "closed" } }[what];
    if (what === "title" || what === "body") texts.push(text);
    await runTool("issue_update", openedStore(), actor, { id, ...change }, { projectDir: dir });
    const isOpen = what === "state" ? isClosed : !isClosed;
    if (!SETTINGS[this.setting].names || (!isOpen && !isSending)) issue.isAsked = false;
    else if (isOpen && actor === HUMAN && SETTINGS[this.setting].posts) {
      issue.isAsked = true;
      for (const each of texts) each.isPublic = true;
    }
  }

  private async sync(): Promise<void> {
    const end = this.oneOf(["answered", "lost", "lost", "landed and lost", "landed and lost", "no access"] as const);
    this.told.push(`sync, ${end}`);
    this.github.inTheWay = end === "lost" ? { opening: () => timedOut } : end === "landed and lost" ? { landed: () => timedOut } : end === "no access" ? { opening: () => refusal(403, "User is blocked") } : {};
    const isLeft = !SETTINGS[this.setting].names;
    for (const issue of this.issues) if (isLeft && this.stateOf(issue) !== "sending") issue.isAsked = false;
    const before = this.github.opened.length;
    const sentBefore = this.sent();
    await this.github.sync();
    this.github.inTheWay = {};
    // A send not settled yet is judged by the setting in force once it is.
    for (const issue of this.issues) if (isLeft && this.stateOf(issue) !== "sending") for (const text of issue.texts) if (text.isNote === undefined && !sentBefore.includes(text.mark)) text.isPublic = false;
    for (const issue of this.issues) if (isLeft && this.stateOf(issue) === undefined) issue.isAsked = false;
    for (const { title } of this.github.opened.slice(before)) {
      const issue = this.issues.find(({ texts }) => texts.some(({ mark }) => mark === title))!;
      if (!issue.isAsked) this.wrong.push(`issue ${this.issues.indexOf(issue)} was sent, though nothing asks for it`);
    }
    const sent = this.sent();
    for (const { texts } of this.issues) for (const { mark, isPublic } of texts) if (!isPublic && sent.includes(mark)) this.wrong.push(`${mark} was sent`);
  }

  private sent = (): string => JSON.stringify([this.github.opened, this.github.edits, this.github.commented]);

  async run(): Promise<void> {
    this.change("names issues");
    await this.github.sync();
    await this.create();
    for (let event = 0; event < PRIVACY_EVENTS; event++) {
      setSystemTime(new Date((this.time += this.oneOf([1_000, LAPSED_MS]))));
      const next = this.pick(10);
      if (next < 1 && this.issues.length < 3) await this.create();
      else if (next < 6) await this.write();
      else if (next < 8) this.change(this.oneOf(["names issues", "names issues", "issues left out", "pushes nothing", "pulls", "sync off"] as const));
      else await this.sync();
      if (this.wrong.length > 0) return;
    }
    this.change("names issues");
    for (let round = 0; round < 3; round++) {
      setSystemTime(new Date((this.time += LAPSED_MS)));
      await this.sync();
    }
  }
}

let sentInAll = 0;
test.each(Array.from({ length: PRIVACY_ORDERS }, (_, seed) => seed))("order %d of writes and setting changes posts no issue that is not queued and no text written while issues had left the setting", async (seed) => {
  const play = new PrivacyPlay(seeded(seed), new IssuesStandIn());
  try {
    await play.run();
    expect({ wrong: play.wrong, told: play.told }).toEqual({ wrong: [], told: play.told });
    sentInAll += play.github.issues.length;
  } finally {
    setSystemTime();
  }
});

test("the orders above post issues too", () => {
  expect(sentInAll).toBeGreaterThan(PRIVACY_ORDERS / 4);
});
