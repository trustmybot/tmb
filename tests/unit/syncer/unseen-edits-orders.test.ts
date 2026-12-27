// That no text somebody else wrote is ever sent, or recorded as the user's, before the user took it (docs/architecture/TRAJECTORY.md, "An edit of the
// user's text is taken only when the user made it"), in random orders of 5 to 12 events on one issue of the user's, whose body has several
// paragraphs, so that edits of two of them merge cleanly. Ann and the user edit, tick and retitle it on GitHub; the user changes it in tmb,
// from what the record shows or an older text, or to the very text on GitHub; polls run; and the user answers what they are asked. A call
// goes well, finds GitHub out of reach, is lost before or after it landed, or is not told who edited; and in the middle of it, at any of its
// requests, one more edit is made on GitHub, one more change in tmb, or another process polls.
//
// The judge is an account of its own. Each edit writes a word of its own, `Ann7` or `me8`, so whose words a text holds is read from the text,
// and Ann's are the user's to send once a text with them was their answer. After every event it looks at all that was sent, at every event of the issue and at every value the changes ever had.
// No order closes the issue, whose work is merged, by a tick of Ann's nobody confirmed. Each order ends in polls that go well, with every
// question answered, after which GitHub and the record say the same and nothing waits.
//
// Each order has a seed. `ORDERS=20000 SEED=1 bun test <this file>` plays that many from that seed on, and `ORDERS=1 SEED=<n>` one again.
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, setSystemTime, test } from "bun:test";
import type { Store } from "../../../src/engine/index.ts";
import { remoteEditsOfIssue, runTool, ticksToConfirm } from "../../lib/record.ts";
import { asksEdits, IssuesStandIn, type RawIssue, refusal, timedOut, unreachable } from "./issues-stand-in.ts";
import { dir, openedStore, REMOTE, set, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
Database.MAX_QUERY_CACHE_SIZE = 1_000;
setUpEachTest();
afterEach(() => void setSystemTime());

const ORDERS = Number(process.env.ORDERS ?? 400);
const SEED = Number(process.env.SEED ?? 1);
/** Orders past the first ones that showed a fault while the rule was being built. */
const FOUND = process.env.ORDERS === undefined ? [465] : [];
/** How many orders one test plays, each on an issue of its own in one record. */
const BLOCK = 25;
const HUMAN = { kind: "human" } as const;
const START = Date.parse("2026-12-01T00:00:00Z");
const OPEN = "- [ ] It works";
const BODY = `One\n\nTwo\n\nThree\n\nFour\n\n## Required outcomes\n\n${OPEN}`;
const NETWORKS = ["well", "well", "well", "out of reach", "lost before it landed", "answer lost", "editors not told"] as const;
type Network = (typeof NETWORKS)[number];

const plain = (text: unknown): string => String(text).replaceAll("\r\n", "\n");
const annsWords = (text: unknown): string[] => (typeof text === "string" ? (text.match(/Ann\d+/g) ?? []) : []);

function randomFrom(seed: number): () => number {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

class Play {
  readonly story: string[] = [];
  readonly wrong: string[] = [];
  /** Ann's words in the texts the user took. */
  private readonly taken = new Set<string>();
  private readonly seen: string[] = [];
  private words = 0;
  private hasAnn = false;
  /** Whether the user confirmed a tick, or answered with a whole text, which may hold one. */
  private mayClose = false;
  private issue!: RawIssue;
  private id = "";
  private sentBefore = 0;

  constructor(private readonly store: Store, private readonly github: IssuesStandIn, private readonly random: () => number, private readonly clock: { now: number }) {}

  private pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.random() * from.length)]!;
  }
  private later(ms = this.pick([1_000, 30_000, 90_000, 300_000])): void {
    setSystemTime(new Date((this.clock.now += ms)));
  }
  private row() {
    return this.store.mirror.rowOf("issue", this.id)!;
  }
  private call(name: string, input: Record<string, unknown>): Promise<Record<string, any>> {
    return runTool(name, this.store, HUMAN, input, { projectDir: dir, remoteIssues: this.github.writer }) as Promise<Record<string, any>>;
  }
  private changes() {
    return this.store.pendingChanges.live(this.id).filter(({ state }) => state === "conflict");
  }

  async start(): Promise<void> {
    this.issue = this.github.open({ title: "Title", body: BODY });
    await this.github.sync();
    this.id = String(this.store.mirror.findMirrored("issue", this.issue.node_id)!.id);
    const featureId = this.store.createFeature(HUMAN, { name: `feat/${this.issue.number}`, baseBranch: "main", baseCommit: "0".repeat(40) });
    const taskId = this.store.appendTask(HUMAN, { issueId: this.id, title: "do it", state: "in_progress", featureId });
    this.store.updateFeature(HUMAN, featureId, { state: "merged", prUrl: `https://${REMOTE}/pull/${this.issue.number}` });
    this.store.updateTask(HUMAN, taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    this.sentBefore = this.github.edits.length;
  }

  /** A text with one paragraph of it changed, reworded or added, by a word of `who`'s own; or its box turned over, alone or with that. */
  private edited(text: string, who: "Ann" | "me"): string {
    const how = this.random();
    const turned = who === "Ann" && how < 0.3 ? (text.includes(OPEN) ? text.replace(OPEN, OPEN.replace("[ ]", "[x]")) : text.replace("[x]", "[ ]")) : text;
    if (turned !== text && how < 0.2) return turned;
    const word = `${who}${++this.words}`;
    const parts = turned.split("\n\n");
    const at = Math.floor(this.random() * 4);
    const line = parts[at]!;
    parts[at] = this.pick([`${line} ${word}`, `${line} ${word}`, word, `${line}\n\n${word}`, `${word} ${line}`]);
    return parts.join("\n\n");
  }

  private editOnGitHub(who: "Ann" | "me"): void {
    if (who === "Ann") this.hasAnn = true;
    const isTitle = this.random() < 0.15;
    const texts = isTitle ? { title: `Title ${who}${++this.words}` } : { body: this.edited(plain(this.issue.body), who) };
    this.story.push(`${who} on GitHub: ${JSON.stringify(texts)}`);
    this.github.edit(this.issue, texts, who === "Ann" ? "ann" : "me");
  }

  /** How the requests of the next call go, with one more edit or change right before one of them, or before the answer to its write. */
  private under(network: Network, isNested = false): string {
    const at = !isNested && this.random() < 0.35 ? 1 + Math.floor(this.random() * 8) : 0;
    const beside = this.pick(["Ann", "Ann", "me", "a change", "a poll"] as const);
    let requests = 0;
    const meanwhile = async (): Promise<void> => {
      if (++requests !== at) return;
      this.story.push(`  meanwhile, before its request ${at}`);
      if (beside === "Ann" || beside === "me") return this.editOnGitHub(beside);
      const others = this.github.inTheWay;
      await (beside === "a poll" ? this.poll(this.pick(NETWORKS), true) : this.change(this.pick(NETWORKS), true));
      this.github.inTheWay = others;
    };
    this.github.inTheWay = {
      asking: async (request) => {
        await meanwhile();
        return network === "out of reach" ? unreachable : network === "editors not told" && asksEdits(request) ? refusal(502, "Bad gateway") : undefined;
      },
      editing: async () => {
        await meanwhile();
        return network === "lost before it landed" ? timedOut : undefined;
      },
      edited: async () => {
        await meanwhile();
        return network === "answer lost" ? timedOut : undefined;
      },
    };
    return network;
  }

  private async tell(what: string, run: () => Promise<unknown>): Promise<void> {
    this.story.push(what);
    try {
      await run();
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "HandlerError" && error.name !== "ConflictError") throw error;
      this.story.push(`  refused: ${error.message.slice(0, 160)}`);
    }
  }

  private async change(network: Network, isNested = false): Promise<void> {
    const shown = { title: String(this.row().title), body: plain(this.row().body) };
    const how = this.random();
    const older = this.pick([shown.body, ...this.seen]);
    const onGitHub = plain(this.issue.body);
    const input =
      how < 0.15 ? { title: `Title me${++this.words}` } : how < 0.2 ? { body: onGitHub } : how < 0.35 ? { body: this.edited(older, "me"), base: { body: older } } : { body: this.edited(shown.body, "me") };
    if (input.body === onGitHub) this.answered(onGitHub);
    this.under(network, isNested);
    await this.tell(`the user changes ${JSON.stringify(input)}, ${network}`, () => this.call("issue_update", { id: this.id, ...input }));
  }

  /** The user chose a whole text, whose words are theirs from now on. */
  private answered(text: unknown): void {
    this.mayClose = true;
    for (const word of annsWords(text)) this.taken.add(word);
  }

  private async answer(network: Network, keep = this.pick(["mine", "remote"] as const)): Promise<void> {
    const change = this.pick([null, ...this.changes()]) ?? this.changes()[0];
    const [edit] = remoteEditsOfIssue(this.store, this.id).filter(({ state }) => state === "open");
    const [ticks] = ticksToConfirm(this.store, this.id);
    this.under(network);
    if (change?.theirs != null) {
      const { field, value, theirs } = change;
      this.answered(keep === "remote" ? theirs.value : value);
      const input = keep === "remote" ? { take_remote: [field] } : { [field]: value, replace_remote: { [field]: theirs.token } };
      return this.tell(`the user answers the conflict of the ${field} with ${keep}, ${network}`, () => this.call("issue_update", { id: this.id, ...input }));
    }
    if (edit !== undefined) {
      this.answered(keep === "remote" ? edit.theirs : edit.mine);
      return this.tell(`the user answers the edit of the ${edit.field} with ${keep}, ${network}`, () => this.call("issue_answer_edits", { answers: [{ id: edit.id, token: edit.token, keep }] }));
    }
    if (ticks === undefined) return this.poll(network);
    this.mayClose = true;
    return this.tell(`the user confirms the ticks, ${network}`, () => this.call("issue_confirm_ticks", { ids: [ticks.id] }));
  }

  private poll(network: Network, isNested = false): Promise<void> {
    this.under(network, isNested);
    return this.tell(`a poll, ${network}`, () => this.github.sync());
  }

  async step(): Promise<void> {
    this.later();
    const how = this.random();
    if (how < 0.24) this.editOnGitHub("Ann");
    else if (how < 0.34) this.editOnGitHub("me");
    else if (how < 0.62) await this.change(this.pick(NETWORKS));
    else if (how < 0.8) await this.poll(this.pick(NETWORKS));
    else await this.answer(this.pick(NETWORKS));
    this.github.inTheWay = {};
    this.look();
  }

  private look(): void {
    this.seen.push(plain(this.row().body));
    const texts: [string, unknown][] = [
      ...this.github.edits.slice(this.sentBefore).flatMap(({ title, body }): [string, unknown][] => [["sent", title], ["sent", body]]),
      ...this.store.history(this.id).flatMap(({ data }): [string, unknown][] => [["recorded", data.title], ["recorded", data.body]]),
      ...this.store.pendingChanges.list(this.id).flatMap(({ id }) => this.store.pendingChanges.versions(id).map(({ change }): [string, unknown] => ["the user's side of a change", change.value])),
    ];
    for (const [where, text] of texts) for (const word of annsWords(text)) if (!this.taken.has(word)) this.fail(`${where}: ${word} in ${JSON.stringify(plain(text))}`);
    if (!this.mayClose && this.issue.state !== "open") this.fail("the issue closed by a tick nobody confirmed");
    if (!this.hasAnn && this.store.remoteEdits.on({ issueId: this.id }).some(({ state, editors }) => state === "open" && editors !== null)) this.fail("the user is asked about an edit of their own");
  }

  private fail(what: string): void {
    if (!this.wrong.includes(what)) this.wrong.push(what);
  }

  /** Polls that go well, with every question answered, until one after which nothing is left. */
  async settle(): Promise<void> {
    const isLeft = () => this.store.pendingChanges.live(this.id).length > 0 || this.store.remoteEdits.on({ issueId: this.id }).length > 0;
    let isAsked = true;
    for (let round = 0; round < 20 && (isAsked || isLeft()); round += 1) {
      this.later(300_000);
      this.github.inTheWay = {};
      this.story.push("a poll at the end");
      await this.github.sync();
      this.look();
      isAsked = this.changes().length > 0 || remoteEditsOfIssue(this.store, this.id).some(({ state }) => state === "open");
      if (isAsked) await this.answer("well", this.pick(["mine", "remote"]));
      this.github.inTheWay = {};
      this.look();
    }
    if (isLeft()) this.fail(`left at the end: ${JSON.stringify([this.store.pendingChanges.live(this.id), this.store.remoteEdits.on({ issueId: this.id })])}`);
    const { title, body } = this.row();
    if (title !== this.issue.title || plain(body) !== plain(this.issue.body)) this.fail(`at the end the record holds ${JSON.stringify([title, body])} and GitHub ${JSON.stringify([this.issue.title, this.issue.body])}`);
  }
}

const seedsFrom = (first: number): number[] => Array.from({ length: Math.min(BLOCK, SEED + ORDERS - first) }, (_, at) => first + at);
const BLOCKS = Array.from({ length: Math.ceil(ORDERS / BLOCK) }, (_, at) => seedsFrom(SEED + at * BLOCK));

test.each([...BLOCKS, ...(FOUND.length === 0 ? [] : [FOUND])].map((seeds) => ({ first: seeds[0]!, seeds })))("no text of somebody else's goes out or into the record as the user's, in the random orders from seed $first on", async ({ seeds }) => {
  const store = openedStore();
  const github = new IssuesStandIn();
  const clock = { now: START };
  setSystemTime(new Date(clock.now));
  set("account", "me");
  set("sync", { issues: { state: "all", direction: "bidirectional", push: ["fields"] } });
  for (const seed of seeds) {
    const random = randomFrom(seed);
    const play = new Play(store, github, random, clock);
    await play.start();
    const length = 5 + Math.floor(random() * 8);
    for (let at = 0; at < length && play.wrong.length === 0; at += 1) await play.step();
    if (play.wrong.length === 0) await play.settle();
    expect(play.wrong, `seed ${seed}:\n${play.story.join("\n")}\n`).toEqual([]);
  }
});
