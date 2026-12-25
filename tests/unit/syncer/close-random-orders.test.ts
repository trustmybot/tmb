// When tmb closes a finished issue by itself (docs/architecture/ISSUES.md, "Closing an issue", Example 3), in random orders of 4 to 9 events on
// one mirrored issue whose one outcome, or two, is ticked and unticked: calls of the Human's, whose requests go well, or are lost before or after they
// landed, find GitHub out of reach or are refused; what someone does on GitHub; the merge; syncs; and two of these at the same time.
//
// The judge is that rule, read from an account the test keeps itself: who did what and when, what each read of GitHub showed, and what
// `issue_get` shows the Human as pending. It never looks into the record. Where the text leaves tmb in doubt, both ends are right (`Holds`).
//
// Each order has a seed. `ORDERS=20000 SEED=1 bun test <this file>` plays that many from that seed on, and `ORDERS=1 SEED=<n>` one again.
import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, setDefaultTimeout, setSystemTime, spyOn, test } from "bun:test";
import { issuesNoLongerKeptOpen, type RemoteIssueWriter, type Store } from "../../../src/engine/index.ts";
import { toIssue } from "../../../src/syncer/github.ts";
import { type Answer, Folder, writeIssue } from "../../../src/syncer/index.ts";
import { closeIssuesIfDone, runTool, sendPendingChanges } from "../../lib/record.ts";
import { jsonAnswer as ok } from "../../lib/sync-answer.ts";
import { dir, openedStore, REMOTE, set, settings, setUpEachTest } from "./sync-fixtures.ts";

setDefaultTimeout(30_000);
Database.MAX_QUERY_CACHE_SIZE = 1_000;
setUpEachTest();
// A closed issue is read too, so one can be where an order starts.
beforeEach(() => set("sync", { issues: { state: "all", direction: "bidirectional", push: ["fields"] } }));

const ORDERS = Number(process.env.ORDERS ?? 400);
const SEED = Number(process.env.SEED ?? 1);
/** Orders with one outcome that showed a wrong end while the rule was being built, played beside the first ones. */
const FOUND = process.env.ORDERS === undefined ? [409, 489, 626, 2051, 2098, 2426, 2692, 3985, 6964, 20614, 21656, 36020, 38749, 40212, 42361, 50677, 56605, 56662, 61373, 78935, 96820, 107686] : [];
const FOUND_WITH_TWO = process.env.ORDERS === undefined ? [20407, 37214, 106498, 108474] : [];
const HUMAN = { kind: "human" } as const;
const LIFECYCLE = { kind: "tmb", source: "lifecycle" } as const;
const START = Date.parse("2026-12-01T00:00:00Z");
const STEP_MS = 60_000;
const offline: Answer = { sent: false, why: "no_network", said: "no route" };
const iso = (at: number): string => new Date(at).toISOString().replace(/\.\d+Z$/, "Z");

/** The bodies an order plays with, each `_TOO` in other words; `half` has one of two outcomes ticked. */
type Texts = { open: string; openToo: string; ticked: string; tickedToo: string; half: string | null };
const OPEN = "## Required outcomes\n- [ ] first";
const TICKED = "## Required outcomes\n- [x] first";
const ONE: Texts = { open: OPEN, openToo: `${OPEN} of two`, ticked: TICKED, tickedToo: `${TICKED} and checked twice`, half: null };
const TWO: Texts = { open: `${OPEN}\n- [ ] second`, openToo: `${OPEN}\n- [ ] second, at last`, ticked: `${TICKED}\n- [x] second`, tickedToo: `${TICKED}\n- [x] second, at last`, half: `${TICKED}\n- [ ] second` };
const isTicked = (body: string): boolean => !body.includes("[ ]");
const NAMES: Record<string, string> = { todo: "Todo", in_progress: "In progress", in_review: "In review", done: "Done" };
const wordOf = (name: string): string => Object.keys(NAMES).find((word) => NAMES[word] === name)!;

/** How the requests of one run go. A write is "lost" on its way, or its answer is once it landed ("unanswered"). */
type Network = "well" | "unanswered" | "lost" | "out of reach" | "refused";
/** Where in a run something else happens: once a sync has its lists and before it folds them, once a write has read the issue, right before it leaves, or once it landed. */
type At = "listed" | "read" | "send" | "landed";
type Run = { network: Network; isRefused?: true; beside?: { at: At; run: () => Promise<void> } };
type Input = { body?: string; status?: string; state?: string; take_remote?: readonly string[]; replace_remote?: Record<string, string> };

/** The Human's word for the body. `may`: GitHub took it or held it already, or may have, by a send whose answer never came, and no read since showed another. */
type BodyAsk = { seq: number; text: string; isLive: boolean; isUnderWay: boolean; isSending: boolean; isRefused: boolean; may: boolean };
/** The Human's word for the state. `isKept` while it is still to be sent or answered; `hasLanded` once GitHub said it took it. */
type StateAsk = { seq: number; asked: { state?: string; status?: string }; hasLanded: boolean; isUnderWay: boolean; isRefused: boolean; isClose: boolean; isReopening: boolean; isKept: boolean; isOver: boolean };
type World = {
  now: number;
  /** Orders all that happens: one call's words have one number. */
  seq: number;
  github: { body: string; state: string; reason: string | null; status: string; updatedAt: number };
  bodies: BodyAsk[];
  states: StateAsk[];
  /** What tmb shows of the issue. */
  shown: { body: string; state: string; reason: string | null };
  /** The tick since which the outcome is met without a break: the Human's, by when they `asked`, or one tmb read on GitHub; `at` is when tmb showed it first. */
  tick: { seq: number; at: number; asked: number | null } | null;
  /** The body the last answer to a read of GitHub held: what someone does there right after it, nobody can know. */
  answered: string;
  /** The last reopening on GitHub, the number of the read that showed it, whether GitHub changed between the two, so that its time says nothing, and whether it was the Human's own by tmb, which a list read before it shows undone and then done again. */
  reopened: { seq: number; readAt: number | null; isMoved: boolean; isOwn: boolean } | null;
  /** Someone's last tick on GitHub. */
  tickedOnGitHub: number;
  mergedAt: number | null;
  /** A write that may have reopened the issue, its answer lost: tmb cannot tell who set the open state it reads next, at `readAt`. Null again once a read shows the issue closed, or GitHub took a later state of the Human's. */
  doubt: { readAt: number | null } | null;
  /** Whether a close of tmb's own failed, which is not tried again before the issue changes. */
  hasCloseFailed: boolean;
};
/** Whether something holds the close back by the rule: "maybe" where tmb cannot tell, and may leave the issue open or close it. */
type Holds = "yes" | "no" | "maybe";

type RecordDb = { query(sql: string): { run(...args: unknown[]): unknown } };
const dbOf = (store: Store): RecordDb => (store as unknown as { log: { db: RecordDb } }).log.db;

/** Whether a state and a status asked for are those of `other`, each one that was named. */
const isSame = (asked: StateAsk["asked"], other: StateAsk["asked"]): boolean => (["state", "status"] as const).every((part) => asked[part] === undefined || other[part] === undefined || asked[part] === other[part]);

/** Numbers from 0 up to 1, the same for the same seed. */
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
  world!: World;
  readonly wrong: string[] = [];
  readonly story: string[] = [];
  closes = 0;
  private issueId = "";
  private work = { featureId: "", taskId: "" };

  constructor(private readonly store: Store, private readonly random: () => number, private readonly texts: Texts) {}

  private pick<T>(from: readonly T[]): T {
    return from[Math.floor(this.random() * from.length)]!;
  }

  async begin(first: "open" | "closed"): Promise<void> {
    const { open } = this.texts;
    const github = { body: open, state: first, reason: first === "open" ? null : "completed", status: first === "open" ? "todo" : "done", updatedAt: START };
    this.world = { now: START, seq: 0, github, bodies: [], states: [], shown: { body: open, state: first, reason: github.reason }, tick: null, answered: open, reopened: null, tickedOnGitHub: 0, mergedAt: null, doubt: null, hasCloseFailed: false };
    this.tick();
    await this.sync({ network: "well" });
    this.issueId = String(this.store.mirror.findMirrored("issue", "I1")!.id);
    const featureId = this.store.createFeature(HUMAN, { name: "feat/fix", baseBranch: "main", baseCommit: "0".repeat(40) });
    this.work = { featureId, taskId: this.store.appendTask(HUMAN, { issueId: this.issueId, title: "do it", state: "in_progress", featureId }) };
    this.story.push(`(the issue is ${first})`);
  }

  private tick(by = 1_000): void {
    this.world.now += by;
    setSystemTime(new Date(this.world.now));
  }

  // --- GitHub -------------------------------------------------------------------------------------

  private raw(): Record<string, unknown> {
    const { body, state, reason, status, updatedAt } = this.world.github;
    return {
      node_id: "I1", number: 1, html_url: `https://${REMOTE}/issues/1`, title: "Old", body, state, state_reason: reason, status: { name: NAMES[status] }, issue_field_values: [],
      labels: [], assignees: [], milestone: null, user: { login: "ann" }, author_association: "OWNER", created_at: iso(START), updated_at: iso(updatedAt),
    };
  }

  private change(values: Partial<Pick<World["github"], "body" | "state" | "status">>): void {
    this.tick();
    const { github, reopened, now } = this.world;
    const isMoved = values.state !== undefined && values.state !== github.state;
    if (isMoved) Object.assign(github, { reason: values.state === "closed" ? "completed" : "reopened", status: values.state === "closed" ? "done" : "todo" });
    if (reopened !== null && reopened.readAt === null) reopened.isMoved = true;
    Object.assign(github, values, { updatedAt: now });
  }

  someone(what: string, values: Parameters<Play["change"]>[0]): [string, () => Promise<void>] {
    return [`someone ${what} on GitHub`, async () => {
      const { world } = this;
      const { github } = world;
      const seq = ++world.seq;
      if (values.body !== undefined && isTicked(values.body) && !isTicked(github.body)) world.tickedOnGitHub = seq;
      const isReopening = values.state === "open" && github.state === "closed";
      this.change(values);
      if (isReopening) world.reopened = { seq, readAt: null, isMoved: false, isOwn: false };
    }];
  }

  // --- the account --------------------------------------------------------------------------------

  /** GitHub answers a read with this body. A tick whose send is over and that is not there settled nothing that holds now. */
  private answers(body: string): void {
    this.world.answered = body;
    if (this.world.github.state === "closed") this.world.doubt = null;
    for (const ask of this.world.bodies) if (!ask.isSending && ask.text !== body) ask.may = false;
  }

  /** Looks at what tmb shows of the issue now. `isLate` after a fold of a list that was read before something tmb knows of already: it breaks nothing. */
  private look(isLate = false): void {
    const { world } = this;
    const { shown, reopened, doubt } = world;
    const { body, state, state_reason: reason } = this.store.mirror.findMirrored("issue", "I1") as unknown as { body: string; state: string; state_reason: string | null };
    const at = ++world.seq;
    if (reopened !== null && (shown.state !== state || (reason === "reopened" && shown.reason !== reason))) reopened.readAt = state === "open" ? at : null;
    if (doubt !== null && doubt.readAt === null && state === "open") doubt.readAt = at;
    Object.assign(shown, { body, state, reason });
    if (!isTicked(body)) world.tick = isLate ? world.tick : null;
    else if (world.tick === null) {
      const asked = world.bodies.findLast(({ text, isLive, may }) => text === body && (isLive || may));
      world.tick = { seq: asked?.seq ?? at, at, asked: asked?.seq ?? null };
    }
  }

  /** What `issue_get` shows of the Human's changes that are still to be sent or answered. */
  private async pending(): Promise<{ field: string; value: any; theirs?: any; token?: string }[]> {
    return ((await runTool("issue_get", this.store, HUMAN, { id: this.issueId }, { projectDir: dir })) as { pending?: { field: string; value: unknown }[] }).pending ?? [];
  }

  /** Brings the account in line with what is pending once an event is over. */
  private async settle(): Promise<void> {
    const pending = await this.pending();
    const { bodies, states, github } = this.world;
    const body = pending.find(({ field }) => field === "body")?.value;
    const live = bodies.findLast(({ text, isRefused }) => text === body && !isRefused);
    for (const ask of bodies) {
      // Over with GitHub holding it: it took the body, or held it already.
      if (ask.isLive && ask !== live && ask === bodies.at(-1) && ask.text === github.body) ask.may = true;
      // One on its way is not shown as pending, and still asked for.
      ask.isLive = ask === live || (ask.isUnderWay && ask.isLive);
    }
    const state = pending.find(({ field }) => field === "state")?.value;
    if (state !== undefined) {
      const kept = states.findLast(({ asked, isRefused }) => isSame(asked, state) && !isRefused);
      if (kept !== undefined) kept.isKept = true;
      for (const ask of states) if (ask !== kept && ask.hasLanded) ask.isKept = false;
      return;
    }
    for (const ask of states) {
      // No longer asked for, neither made nor refused nor taken back: it gave way to somebody's newer change.
      if (ask.isKept && !ask.hasLanded && !isSame(ask.asked, github)) ask.isOver = true;
      ask.isKept = false;
    }
  }

  /** Whether the body the Human still asks for, sent or not, leaves an outcome open. */
  private isUntickAsked(): boolean {
    const asked = this.world.bodies.findLast(({ isLive }) => isLive);
    return asked !== undefined && !isTicked(asked.text);
  }

  private holds(): Holds {
    const { states, reopened, mergedAt, tickedOnGitHub, tick, doubt } = this.world;
    const settled = tick!;
    const word = states.findLast(({ isOver, isClose, isReopening, seq }) => !isOver && (isClose || isReopening || seq > mergedAt!));
    if (word !== undefined && !word.isClose && word.seq >= settled.seq) return "yes";
    if (reopened !== null && reopened.readAt !== null) {
      const isSameRead = settled.asked === null && reopened.readAt === settled.seq;
      const isLater = settled.asked === null ? (isSameRead ? reopened.seq > tickedOnGitHub : reopened.readAt > settled.seq) : reopened.seq > settled.seq;
      const isEnded = word?.isClose === true && word.seq > reopened.seq;
      if (isLater && !isEnded && !reopened.isOwn) return "yes";
      // By the read alone it came after both, and only its time on GitHub, which says nothing once something changed there since, could say that it did not.
      if (isSameRead || (reopened.readAt > settled.seq && (reopened.isMoved || reopened.isOwn) && !(isEnded && word.seq > reopened.readAt))) return "maybe";
    }
    return doubt !== null && (doubt.readAt === null || doubt.readAt >= settled.seq) ? "maybe" : "no";
  }

  /** What is wrong with a close tmb is about to send, if anything. */
  private async faultOfClose(): Promise<string[]> {
    this.look();
    await this.settle();
    const { answered, tick, mergedAt } = this.world;
    if (mergedAt === null) return ["tmb closes the issue though its work is not merged"];
    if (!isTicked(answered) || tick === null) return ["tmb closes the issue though its outcome is not ticked"];
    if (this.isUntickAsked()) return ["tmb closes the issue though the Human still asks for a body that leaves an outcome open"];
    return this.holds() === "yes" ? ["tmb closes the issue against a wish that it stays open"] : [];
  }

  // --- tmb ----------------------------------------------------------------------------------------

  private async besides(run: Run, at: At): Promise<void> {
    const { beside } = run;
    if (beside?.at !== at) return;
    run.beside = undefined;
    this.look();
    this.tick();
    await beside.run();
    this.look();
    this.tick();
  }

  private writer(run: Run): RemoteIssueWriter {
    return (target, edit, beforeSend) => {
      const isClose = target.base === undefined;
      const goes = run.network;
      let isRead = false;
      let held: BodyAsk[] = [];
      return writeIssue({
        target,
        edit,
        beforeSend,
        ask: async (request) => {
          if (isClose && goes !== "well") this.world.hasCloseFailed = true;
          if (goes === "out of reach") return offline;
          if (request.graphql !== undefined) return ok({ data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: [] }, fieldTimeline: { nodes: [] } }] } });
          const answer = ok(this.raw());
          this.answers(this.world.github.body);
          // Read to be there already. Asked for alone nothing is sent, so nothing can refuse it; else it is not sent with the rest.
          held = isClose ? [] : this.world.bodies.filter((ask) => ask.isLive && ask.text === edit.body && ask.text === this.world.github.body);
          if (Object.values(edit).filter((value) => value !== undefined).length === 1) for (const ask of held) ask.may = true;
          if (!isRead) await this.besides(run, "read");
          isRead = true;
          return answer;
        },
        send: async ({ fields }) => {
          const { status, ...others } = fields as Record<string, string>;
          const asked = this.world.bodies.findLast(({ text, isRefused }) => text === fields.body && !isRefused);
          const isState = !isClose && (fields.state ?? fields.status) !== undefined;
          const could = asked?.may;
          for (const ask of held) ask.may = true;
          // Judged here: what comes once the close is on its way, nothing can hold.
          const fault = isClose ? await this.faultOfClose() : [];
          if (asked !== undefined) Object.assign(asked, { may: true, isSending: true });
          await this.besides(run, "send");
          if (goes === "refused") {
            run.isRefused = true;
            if (asked !== undefined) Object.assign(asked, { may: could, isSending: false });
            return { sent: true, status: 422, headers: {}, body: JSON.stringify({ message: "no" }) };
          }
          const isReopening = isState && others.state === "open" && (this.world.github.state === "closed" || this.world.shown.state === "closed");
          if (goes !== "well" && isReopening) this.world.doubt = { readAt: null };
          if (goes === "well" && isState) this.world.doubt = null;
          if (goes === "lost") {
            if (asked !== undefined) asked.isSending = false;
            return offline;
          }
          if (isClose) {
            this.closes += 1;
            this.wrong.push(...fault);
          }
          for (const ask of this.world.states) if (ask.isKept && !isClose && (edit.state ?? edit.status) !== undefined && goes === "well" && isSame(ask.asked, edit)) ask.hasLanded = true;
          const isReopened = this.world.github.state === "closed" && others.state === "open";
          this.change({ ...others, ...(status === undefined ? {} : { status: wordOf(status) }) });
          if (isReopened) {
            const word = this.world.states.findLast(({ isClose }) => !isClose);
            this.world.reopened = { seq: word?.seq ?? this.world.seq, readAt: null, isMoved: false, isOwn: true };
          }
          const answer = ok(this.raw());
          if (goes === "well") this.answers(this.world.github.body);
          await this.besides(run, "landed");
          if (asked !== undefined) asked.isSending = false;
          return goes === "unanswered" ? offline : answer;
        },
      });
    };
  }

  async sync(run: Run): Promise<void> {
    if (run.network === "out of reach") return;
    const began = new Date().toISOString();
    const folder = new Folder(this.store, ".", false, settings(), () => began);
    const issues = [toIssue(this.raw(), REMOTE)];
    this.answers(this.world.github.body);
    const { reopened } = this.world;
    const listed = { ...this.world.github };
    await this.besides(run, "listed");
    folder.fold({ issues, comments: [], pullRequests: [], milestones: [] });
    if (this.issueId === "") return;
    this.look(this.world.github.updatedAt !== listed.updatedAt);
    // Open before and after with the same reason, so tmb cannot see it.
    if (reopened !== null && reopened === this.world.reopened && reopened.readAt === null && listed.state === "open") this.world.reopened = null;
    // As a poll does it: what is settled by the lists, then the Human's waiting changes, then what those settled.
    const writer = this.writer(run);
    await folder.closeSettledIssues(writer);
    await sendPendingChanges(this.store, REMOTE, writer);
    this.look();
    await folder.closeSettledIssues(writer);
  }

  async merge(run: Run): Promise<void> {
    this.world.mergedAt = ++this.world.seq;
    this.store.updateFeature(HUMAN, this.work.featureId, { state: "merged", prUrl: `https://${REMOTE}/pull/9` });
    this.store.updateTask(HUMAN, this.work.taskId, { state: "done", move: { cause: "merged", causeRef: null } });
    await closeIssuesIfDone(this.store, LIFECYCLE, [this.issueId], this.writer(run));
  }

  async call(input: Input, run: Run): Promise<void> {
    const { world } = this;
    this.look();
    const seq = ++world.seq;
    const before = { bodies: structuredClone(world.bodies), states: structuredClone(world.states) };
    const shown = this.store.getIssue(this.issueId)!;
    // One in conflict with a close shows the Human that close.
    const theirs = (await this.pending()).find(({ field }) => field === "state")?.theirs;
    const names = input.status !== undefined || input.state !== undefined;
    const isShown = names && (input.status ?? shown.status) === shown.status && (input.state ?? shown.state) === shown.state;
    // Whatever is asked for now, the Human asks for no earlier body any more; one still pending once this is over counts again (`settle`).
    if (input.take_remote?.includes("body") || input.body !== undefined) for (const ask of world.bodies) ask.isLive = false;
    if (input.take_remote?.includes("state") || isShown) for (const ask of world.states) if (ask.isKept && !ask.isUnderWay) ask.isOver = true;
    if (input.body !== undefined) world.bodies.push({ seq, text: input.body, isLive: true, isUnderWay: true, isSending: false, isRefused: false, may: false });
    if (names) world.states.push({ seq, asked: { ...(input.state === undefined ? {} : { state: input.state }), ...(input.status === undefined ? {} : { status: input.status }) }, hasLanded: false, isUnderWay: true, isRefused: false, isClose: input.status === "done" || input.state === "closed", isReopening: shown.state === "closed" || theirs?.state === "closed", isKept: !isShown, isOver: false });
    try {
      await runTool("issue_update", this.store, HUMAN, { id: this.issueId, ...input }, { projectDir: dir, remoteIssues: this.writer(run) });
    } catch (error) {
      const { message } = error as Error;
      // The Human is told to try again, so they named nothing.
      if (/is being sent to GitHub now\. Try again|nothing was written/i.test(message)) Object.assign(world, before);
      else if (!/was not changed|did not take/.test(message)) throw error;
      // Refused as a whole, so nothing of it is asked for any more; a state that was refused is a wish all the same, on its own or in a later one that took its place meanwhile.
      else if (run.isRefused) for (const ask of [...world.bodies, ...world.states]) if (ask.seq === seq) Object.assign(ask, "isKept" in ask ? { isKept: ask !== world.states.at(-1), isRefused: true } : { isLive: false, isRefused: true, may: false });
      if (run.isRefused && world.tick?.asked === seq) world.tick = { seq: world.tick.at, at: world.tick.at, asked: null };
    } finally {
      for (const ask of [...world.bodies, ...world.states]) if (ask.seq === seq) ask.isUnderWay = false;
    }
  }

  // --- the orders ---------------------------------------------------------------------------------

  /** One thing that can happen now, with its name. */
  private async event(isBeside: boolean): Promise<[string, () => Promise<void>]> {
    const { random, world } = this;
    const { github } = world;
    const { open: OPEN, openToo: OPEN_TOO, ticked: TICKED, tickedToo: TICKED_TOO, half } = this.texts;
    const network: Network = isBeside || random() < 0.5 ? "well" : this.pick(["unanswered", "lost", "out of reach", "refused"]);
    const [pending, besideAt] = [await this.pending(), !isBeside && random() < 0.2 ? this.pick(["listed", "read", "send", "landed"] as const) : null];
    const beside = besideAt === null ? undefined : { at: besideAt, event: await this.event(true) };
    const run = (): Run => ({ network, ...(beside === undefined ? {} : { beside: { at: beside.at, run: beside.event[1] } }) });
    const how = network === "well" && beside === undefined ? "" : ` (${network}${beside === undefined ? "" : `; at the ${beside.at}: ${beside.event[0]}`})`;
    const human = (what: string, input: Input): [string, () => Promise<void>] => [`the Human ${what}${how}`, () => this.call(input, run())];
    const kinds: [number, () => [string, () => Promise<void>]][] = [
      [5, () => human("ticks it", { body: TICKED })],
      [1, () => human("ticks it in other words", { body: TICKED_TOO })],
      [2, () => human("unticks it", { body: OPEN })],
      [1, () => human("words it anew, unticked", { body: OPEN_TOO })],
      [2, () => human("ticks it and sets in_progress", { body: TICKED, status: "in_progress" })],
      [4, () => human("sets a status", { status: this.pick(["in_progress", "in_review", "todo"]) })],
      [2, () => human("sets it open", { state: "open" })],
      [1, () => human("closes it", { status: "done" })],
      [3, () => (isTicked(github.body) ? this.someone("unticks it", { body: OPEN }) : this.someone("ticks it", { body: TICKED }))],
      [1, () => {
        const [, untick] = this.someone("", { body: OPEN });
        const [, tick] = this.someone("", { body: TICKED });
        return isTicked(github.body) ? ["someone unticks it and ticks it again on GitHub", async () => (await untick(), await tick())] : this.someone("words it anew", { body: OPEN_TOO });
      }],
      [1, () => (github.state === "closed" ? this.someone("reopens it", { state: "open" }) : this.someone("closes it", { state: "closed" }))],
      [1, () => this.someone("sets a status", { status: github.status === "todo" ? "in_progress" : "todo" })],
      [6, () => [`a sync${how}`, () => this.sync(run())]],
    ];
    for (const { field, token } of pending) {
      kinds.push([4, () => human(`takes back the ${field}`, { take_remote: [field] })]);
      if (token !== undefined) {
        const said = field === "body" ? { body: this.pick([TICKED, OPEN_TOO]) } : { status: this.pick(["in_progress", "done"]) };
        kinds.push([3, () => human(`answers the conflict with its ${JSON.stringify(said)}`, { ...said, replace_remote: { [field]: token } })]);
      }
    }
    if (half !== null) kinds.push([3, () => human("ticks one of the two", { body: half })], [2, () => this.someone("leaves one of the two ticked", { body: half })]);
    if (world.mergedAt === null && !isBeside) kinds.push([6, () => [`the work is merged${how}`, () => this.merge(run())]]);
    let left = random() * kinds.reduce((sum, [weight]) => sum + weight, 0);
    return kinds.find(([weight]) => (left -= weight) < 0)![1]();
  }

  async at(run: () => Promise<void>, after = STEP_MS): Promise<void> {
    this.tick(after);
    await run();
    this.look();
    await this.settle();
  }

  async order(): Promise<void> {
    if (this.random() < 0.5) {
      this.story.push("the work is merged");
      await this.at(() => this.merge({ network: "well" }));
    }
    for (let left = 4 + Math.floor(this.random() * 6); left > 0 && this.wrong.length === 0; left--) {
      const [name, run] = await this.event(false);
      this.story.push(name);
      await this.at(run);
    }
    if (this.wrong.length > 0) return;
    this.story.push("(the work is merged, if it was not, and GitHub is in reach for three syncs)");
    if (this.world.mergedAt === null) await this.at(() => this.merge({ network: "well" }));
    for (let left = 3; left > 0; left--) await this.at(() => this.sync({ network: "well" }), 3 * STEP_MS);
    const { github, tick, hasCloseFailed } = this.world;
    if (this.wrong.length === 0 && github.state === "open" && tick !== null && !hasCloseFailed && !this.isUntickAsked() && this.holds() === "no") this.wrong.push("the issue is finished, nobody wishes it open, and it stays open");
  }
}

/** Runs `each` on a play of its own, of which the record keeps nothing. */
async function played(store: Store, random: () => number, first: "open" | "closed", each: (play: Play) => Promise<void>, texts = ONE): Promise<Play> {
  const db = dbOf(store);
  const play = new Play(store, random, texts);
  db.query("SAVEPOINT played").run();
  try {
    await play.begin(first);
    await each(play);
  } finally {
    db.query("ROLLBACK TO played").run();
    db.query("RELEASE played").run();
    setSystemTime();
  }
  return play;
}

const OPEN_WISHES = [["in_progress", "open", { status: "in_progress" }], ["a reopening", "closed", { state: "open" }]] as const;
const GIVING_UP = [["unticked", { body: OPEN }], ["taken back", { take_remote: ["body"] }]] as const;
describe("a tick whose answer was lost, and that a later sync read is not on GitHub", () => {
  test.each(
    (["lost", "unanswered"] as const).flatMap((network) => GIVING_UP.flatMap(([how, up]) => OPEN_WISHES.map(([wish, first, wished]) => [network === "lost" ? "never landed" : "was unticked there", how, wish, network, first, up, wished] as const))),
  )("%s: %s in tmb, then %s: the issue is closed once it is ticked on GitHub", async (_landed, _how, _wish, network, first, up, wished) => {
    const play = await played(openedStore(), () => 0, first, async (each) => {
      await each.at(() => each.merge({ network: "well" }));
      await each.at(() => each.call({ body: TICKED }, { network }));
      if (network === "unanswered") await each.at(() => each.someone("unticks it", { body: OPEN })[1]());
      for (const input of [up, wished]) {
        await each.at(() => each.sync({ network: "well" }));
        await each.at(() => each.call({ ...input }, { network: "well" }));
      }
      expect(each.world.github).toMatchObject({ body: OPEN, state: "open" });
      await each.at(() => each.someone("ticks it", { body: TICKED })[1]());
      await each.at(() => each.sync({ network: "well" }));
    });
    expect([play.world.github.state, play.wrong]).toEqual(["closed", []]);
  });
});

test("a wish that held the close and was taken back lets the next sync close the issue", async () => {
  const play = await played(openedStore(), () => 0, "open", async (each) => {
    await each.at(() => each.merge({ network: "well" }));
    await each.at(() => each.someone("sets a status", { status: "in_review" })[1]());
    // GitHub holds another status than the one the Human saw, so their own is a conflict, and the tick waits for the next sync.
    await each.at(() => each.call({ body: TICKED, status: "in_progress" }, { network: "well" }));
    await each.at(() => each.sync({ network: "well" }));
    expect(each.world.github).toMatchObject({ body: TICKED, state: "open" });
    await each.at(() => each.call({ take_remote: ["state"] }, { network: "well" }));
    await each.at(() => each.sync({ network: "well" }));
  });
  expect([play.world.github.state, play.wrong]).toEqual(["closed", []]);
});

test("a wish to close that a later status took the place of ends no wish to keep the issue open once that status is taken back", async () => {
  const play = await played(openedStore(), () => 0, "open", async (each) => {
    await each.at(() => each.merge({ network: "well" }));
    await each.at(() => each.call({ body: TICKED, status: "in_progress" }, { network: "well" }));
    await each.at(() => each.call({ status: "done" }, { network: "out of reach" }));
    await each.at(() => each.call({ status: "in_review" }, { network: "out of reach" }));
    await each.at(() => each.call({ take_remote: ["state"] }, { network: "well" }));
    await each.at(() => each.sync({ network: "well" }));
  });
  expect([play.world.github.state, play.wrong]).toEqual(["open", []]);
});

describe("while the Human still asks for a body that leaves an outcome open, tmb closes no issue by itself", () => {
  const well = { network: "well" } as const;
  const UNTICK = { body: OPEN };
  const TAKE_BACK = { take_remote: ["state"] };
  const UNDOING = [["unticked, then the status taken back", [UNTICK, TAKE_BACK]], ["the status taken back, then unticked", [TAKE_BACK, UNTICK]], ["both in one call", [{ ...UNTICK, ...TAKE_BACK }]]] as const;
  /** Merged, ticked and kept open by a status of the Human's, which `status` on GitHub then is in conflict with. */
  const keptOpen = async (each: Play, status: "in_conflict" | "made"): Promise<void> => {
    await each.at(() => each.merge(well));
    if (status === "in_conflict") await each.at(() => each.someone("sets a status", { status: "in_review" })[1]());
    await each.at(() => each.call({ body: TICKED, status: "in_progress" }, well));
    await each.at(() => each.sync(well));
    expect(each.world.github).toMatchObject({ body: TICKED, state: "open" });
  };
  const staysOpen = (play: Play): void => expect([play.world.github.state, play.wrong]).toEqual(["open", []]);

  test.each((["out of reach", "lost"] as const).flatMap((network) => UNDOING.map(([how, calls]) => [how, network, calls] as const)))("%s, with GitHub %s", async (_how, network, calls) => {
    staysOpen(await played(openedStore(), () => 0, "open", async (each) => {
      await keptOpen(each, "in_conflict");
      for (const input of calls) await each.at(() => each.call({ ...input }, { network }));
      for (let left = 2; left > 0; left--) await each.at(() => each.sync(well));
    }));
  });

  test("a wish to close that is in conflict, then unticked out of reach", async () => {
    staysOpen(await played(openedStore(), () => 0, "open", async (each) => {
      await keptOpen(each, "made");
      await each.at(() => each.someone("sets a status", { status: "in_review" })[1]());
      await each.at(() => each.call({ status: "done" }, well));
      await each.at(() => each.call(UNTICK, { network: "out of reach" }));
      for (let left = 2; left > 0; left--) await each.at(() => each.sync(well));
    }));
  });

  test("unticked out of reach, then merged", async () => {
    staysOpen(await played(openedStore(), () => 0, "open", async (each) => {
      await each.at(() => each.call({ body: TICKED }, well));
      await each.at(() => each.call(UNTICK, { network: "out of reach" }));
      await each.at(() => each.merge(well));
      await each.at(() => each.sync(well));
    }));
  });

  test("ticked on GitHub, then worded anew, unticked, out of reach; once that is taken back, the next sync closes the issue", async () => {
    const play = await played(openedStore(), () => 0, "open", async (each) => {
      await each.at(() => each.merge(well));
      await each.at(() => each.someone("ticks it", { body: TICKED })[1]());
      await each.at(() => each.call({ body: ONE.openToo }, { network: "out of reach" }));
      await each.at(() => each.sync(well));
      staysOpen(each);
      await each.at(() => each.call({ take_remote: ["body"] }, well));
      await each.at(() => each.sync(well));
    });
    expect([play.world.github.state, play.wrong]).toEqual(["closed", []]);
  });

  test.each(["listed", "read", "send", "landed"] as const)("ticked out of reach after a reopening on GitHub, then worded anew, unticked, with a sync at the %s", async (at) => {
    staysOpen(await played(openedStore(), () => 0, "closed", async (each) => {
      await each.at(() => each.merge(well));
      await each.at(() => each.call({ body: TWO.ticked }, { network: "unanswered" }));
      await each.at(() => each.call({ take_remote: ["body"] }, well));
      await each.at(() => each.someone("reopens it", { state: "open" })[1]());
      await each.at(() => each.call({ body: TWO.ticked }, { network: "out of reach" }));
      await each.at(() => each.call({ body: TWO.openToo }, { network: "well", beside: { at, run: () => each.sync(well) } }));
      await each.at(() => each.sync(well));
    }, TWO));
  });

  test("the tasks are read only of an issue whose outcomes are all ticked", async () => {
    const store = openedStore();
    await played(store, () => 0, "open", async (each) => {
      const listTasks = spyOn(store, "listTasks");
      await each.at(() => each.call({ status: "in_progress" }, well));
      listTasks.mockClear();
      expect(issuesNoLongerKeptOpen(store)).toEqual([]);
      expect(listTasks).not.toHaveBeenCalled();
      await each.at(() => each.call({ body: TICKED }, well));
      listTasks.mockClear();
      expect(issuesNoLongerKeptOpen(store)).toEqual([]);
      expect(listTasks).toHaveBeenCalled();
      listTasks.mockRestore();
    });
  });
});

test.each([["one outcome", ONE, FOUND], ["two outcomes", TWO, FOUND_WITH_TWO]] as const)(`with %s, in ${ORDERS} random orders from seed ${SEED} on, tmb closes a finished issue, and never against a wish that it stays open`, async (outcomes, texts, found) => {
  const store = openedStore();
  const db = dbOf(store);
  for (const pragma of ["temp_store = MEMORY", "cache_size = -200000", "cache_spill = OFF"]) db.query(`PRAGMA ${pragma}`).run();
  const wrong: string[] = [];
  let closes = 0;
  // One transaction that is never committed, so nothing waits for the disk.
  db.query("BEGIN").run();
  try {
    for (const seed of [...Array.from({ length: ORDERS }, (_, at) => SEED + at), ...found]) {
      const random = randomFrom(seed);
      const play = await played(store, random, random() < 0.7 ? "open" : "closed", (each) => each.order(), texts);
      closes += play.closes;
      if (play.wrong.length > 0) wrong.push(`seed ${seed}\n${play.story.map((line) => `- ${line}`).join("\n")}\n=> ${play.wrong.join("; ")}`);
    }
  } finally {
    db.query("ROLLBACK").run();
  }
  if (process.env.ORDERS !== undefined) console.log(`${outcomes}: ${ORDERS} orders, ${closes} closes, ${wrong.length} wrong`);
  expect(wrong.slice(0, 20).join("\n\n")).toBe("");
}, 3_600_000);
