// The claims of outside changes by planner sessions (docs/architecture/COMMUNICATION.md, section 5): who may take, finish or give up one,
// and who is told of it. A claim is a request in the record about the change's event. Each act and its deliveries are one write, so
// nothing is told before it is in the record, and two claims at once are read one after the other.
import { BOTOB_COMMAND, HandlerError } from "../platform/index.ts";
import { type Actor, type Message, type MessageState, PLANNER_ROLE, sessionOfActor, type Store } from "../record/index.ts";
import { hearsAtTurns } from "../workspace/index.ts";
import { addressOf, readHostNames, type SessionNames } from "./addresses.ts";
import { botobNames } from "./botob.ts";
import { changeLines, POST_RULES, takeOutsideChanges } from "./outside-changes.ts";
import { plannerSessionsNow, sessionsNow, type SessionSigns } from "./open-sessions.ts";
import { takePendingNews } from "./pending-news.ts";
import { routeOutsideChanges } from "./routing.ts";
import { eventsCovered, requestAbout } from "./workflow-groups.ts";

/** The most characters of why a claim was given up, which the news of it quotes whole. */
export const WHY_MAX = 500;

/** A claim as the tool shows it, with its holder by address; `held_by` is null while nobody took up a change handed over by an older tmb. */
type ShownClaim = { change: string; line: string; held_by: string | null };
export type ClaimAnswer = ShownClaim & { note: string };
export type ClaimEnd = { change: string; state: MessageState };
/** `changes` is what changed outside this chat, for a session whose host tells it nothing at a turn. */
export type ClaimList = { note?: string; changes?: string; claims: (ShownClaim & { yours: "holds" | "may_take_over" })[] };

const refused = (message: string): HandlerError => new HandlerError("refused", message);

/** The claims as the session `actor` is in sees them. Refused for any session but a planner's own: a worker or a reviewer talks to the planner that started it. */
export function changeClaims(store: Store, actor: Actor, signs: SessionSigns, names?: SessionNames): ChangeClaims {
  const session = sessionOfActor(actor);
  if (actor.kind !== "agent" || actor.role !== PLANNER_ROLE) throw refused("only a planner's session claims a change: a worker or a reviewer puts what it has to say in its report to the planner that started it");
  if (session === null) throw refused("this host gave tmb no id for the session, so no claim could say who holds it; tell the user which change you wanted to claim");
  if (!store.sessions.isPlannerSession(session)) throw refused("this session is a worker's or a reviewer's, or was opened in a task's or a review's worktree, so it claims no change; put what you have to say in your report, or tell the user");
  return new ChangeClaims(store, actor, store.sessions.newestOf(session), signs, names);
}

export class ChangeClaims {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly me: string,
    private readonly signs: SessionSigns,
    private readonly names: SessionNames | undefined,
  ) {}

  list(): ClaimList {
    return this.store.transaction(() => {
      const standing = this.store.messages.openClaims();
      const free = new Set(claimsToTake(this.store, this.me, this.signs, standing));
      const open = standing.filter((claim) => claim.heldBy === this.me || free.has(claim));
      const claims = this.shown(open).map((claim, at) => ({ yours: open[at]!.heldBy === this.me ? ("holds" as const) : ("may_take_over" as const), ...claim }));
      const changes = this.takeChanges();
      return { ...(claims.length === 0 ? {} : { note: POST_RULES }), ...(changes === "" ? {} : { changes }), claims };
    });
  }

  /** What changed outside the chat and this session was not told of, now marked told; empty where the host tells it at each turn. */
  private takeChanges(): string {
    if (hearsAtTurns(this.store.sessions.getFacts(this.me)!.host)) return "";
    routeOutsideChanges(this.store, this.me, this.signs);
    return [takePendingNews(this.store, this.me, false), takeOutsideChanges(this.store, this.me)].filter((text) => text !== "").join("\n\n");
  }

  claim(change: string): ClaimAnswer {
    // The name the host shows makes the address that the others read the holder by.
    const { host, name } = this.store.sessions.getFacts(this.me)!;
    if (name === null) readHostNames(this.store, this.names, [host]);
    return this.store.transaction(() => {
      addressOf(this.store, this.me);
      const held = this.claimOf(change);
      if (held?.state === "working" && held.heldBy === this.me) return this.answer(held.id);
      if (held !== null && claimsToTake(this.store, this.me, this.signs, [held]).length === 0) throw refused(this.whyNotMine(held, change));
      if (held !== null) this.store.messages.update(this.actor, held.id, { state: "working", heldBy: this.me });
      const { id } = held ?? this.store.messages.claimChange(this.actor, { aboutEvent: change }, this.me).request;
      const claim = this.store.messages.get(id)!;
      this.dropUntold(claim);
      deliverNewest(this.store, id, knowingOf(this.store, claim));
      return this.answer(id, this.leadNote(claim));
    });
  }

  done(change: string): ClaimEnd {
    return this.end(change, "completed");
  }

  giveUp(change: string, why: string): ClaimEnd {
    if (why.length > WHY_MAX) throw new HandlerError("invalid_input", `why is at most ${WHY_MAX} characters, got ${why.length}; put the rest in a note on an issue and name it`);
    return this.end(change, "failed", why);
  }

  /** Ends this session's own claim and tells the sessions that know of it; one not told of the claim yet is told of its end alone. */
  private end(change: string, state: MessageState, why?: string): ClaimEnd {
    return this.store.transaction(() => {
      const claim = this.claimOf(change);
      if (claim === null) throw refused(`nobody holds the change ${change}; claim it first`);
      if (claim.state !== "working" || claim.heldBy !== this.me) throw refused(this.whyNotMine(claim, change));
      const knowing = knowingOf(this.store, claim);
      this.store.messages.update(this.actor, claim.id, { state }, why);
      this.store.deliveries.removeUntoldOf(claim.id);
      deliverNewest(this.store, claim.id, knowing);
      return { change: claim.aboutEvent!, state };
    });
  }

  /** The claim that stands for the change, null when it can be claimed anew; refused for a change that is no news. */
  private claimOf(change: string): Message | null {
    const claim = requestAbout(this.store, change);
    if (claim === null && !this.store.deliveries.ofEvents([change]).some(({ rule }) => rule !== null)) {
      throw new HandlerError("not_found", `no session was told of a change ${change}; give the change's id as its line gives it`);
    }
    return claim;
  }

  private whyNotMine({ state, heldBy }: Message, change: string): string {
    if (state === "submitted") return `nobody took up the change ${change} yet; claim it first`;
    if (state === "completed") return `the change ${change} is done, by ${this.name(heldBy!)}`;
    const botobName = this.botobNames().get(this.store.sessions.newestOf(heldBy!));
    const howToWrite = botobName === undefined ? "tmb knows no BoToB name of it, so tell the user" : `write to it with BoToB (${BOTOB_COMMAND} send ${botobName})`;
    return `the change ${change} is claimed by ${this.name(heldBy!)}, so leave the work to that session; ${howToWrite} if you have something for it`;
  }

  /** What the claimer of a change that other sessions were given too does for the parts of the work that are not its own; undefined for any other claim. */
  private leadNote(claim: Message): string | undefined {
    const others = sessionsNow(this.store, this.store.deliveries.ofEvents(eventsCovered(this.store, claim)).filter(({ rule }) => rule !== null)).filter((session) => session !== this.me);
    if (others.length === 0) return undefined;
    const names = this.botobNames();
    const given = others.map((session) => `${this.name(session)} (${names.has(session) ? `BoToB name ${names.get(session)}` : "tmb knows no BoToB name of it"})`);
    const isNamed = others.some((session) => names.has(session));
    const isUnnamed = others.some((session) => !names.has(session));
    const ways = [...(isNamed ? [`tell each of them whose part the work touches with BoToB (${BOTOB_COMMAND} send <BoToB name>)`] : []), ...(isUnnamed ? ["tell the user what one without a BoToB name needs to know"] : [])];
    return `You lead this change, which went to ${given.join(", ")} too: ${ways.join(", and ")}.`;
  }

  private answer(id: string, lead?: string): ClaimAnswer {
    const [shown] = this.shown([this.store.messages.get(id)!]);
    return { ...shown!, note: lead === undefined ? POST_RULES : `${lead} ${POST_RULES}` };
  }

  private shown(claims: readonly Message[]): ShownClaim[] {
    return shownClaims(this.store, claims, (session) => this.name(session));
  }

  private botobNames(): ReadonlyMap<string, string> {
    return botobNames(this.store, plannerSessionsNow(this.store, this.me, this.signs).open);
  }

  private name(session: string): string {
    return addressOf(this.store, session) ?? session;
  }

  /** Takes back what this session was not told yet of the claim and its change, as its own claim says it. */
  private dropUntold(claim: Message): void {
    this.store.deliveries.removeUntoldOf(claim.id, this.me);
    const events = eventsCovered(this.store, claim);
    // Deliveries of several checks are kept and marked told: which checks the claim covers is read from them.
    if (new Set(this.store.eventsById(events).map(({ recordId }) => recordId)).size > 1) this.store.deliveries.markTold(this.me, events);
    else for (const event of events) this.store.deliveries.removeUntold(this.me, event);
  }
}

/** Whether another session may take the claim: its holder is gone, or an older tmb handed the change over and nobody took it up. */
const mayClaim = ({ state, heldBy }: Message, isOpen: (session: string) => boolean): boolean => state === "submitted" || (state === "working" && !isOpen(heldBy!));

/** Those of the claims that the session `me` may take over from others, in their order. */
export function claimsToTake(store: Store, me: string, signs: SessionSigns, claims: readonly Message[]): Message[] {
  // Which sessions are open is read only here, as it is the slow part.
  if (claims.length === 0) return [];
  const open = new Set(plannerSessionsNow(store, me, signs).open.map(({ id }) => id));
  return claims.filter((claim) => mayClaim(claim, (session) => open.has(session)));
}

/** The claims as a session reads them, each with its change's line; `nameOf` gives the holder's address. */
export function shownClaims(store: Store, claims: readonly Message[], nameOf: (session: string) => string): ShownClaim[] {
  const lines = changeLines(store, claims);
  return claims.map(({ id, aboutEvent, heldBy }) => ({ change: aboutEvent!, line: lines.get(id) ?? "", held_by: heldBy === null ? null : nameOf(heldBy) }));
}

/** The sessions that know of the claim: those told of it or of its change, and those that acted on it. */
function knowingOf(store: Store, claim: Message): string[] {
  const { deliveries } = store;
  const told = [...deliveries.ofMessage(claim.id), ...deliveries.ofEvents(eventsCovered(store, claim))].filter(({ toldAt }) => toldAt !== null);
  return sessionsNow(store, [...told, ...store.history(claim.id).map(({ actor }) => ({ sessionId: sessionOfActor(actor) }))]);
}

/** Delivers the claim's newest act to these sessions, but for the one that made it. */
function deliverNewest(store: Store, id: string, sessions: readonly string[]): void {
  const { id: event, actor } = store.history(id).at(-1)!;
  const maker = sessionOfActor(actor);
  store.deliveries.add(event, sessions.filter((session) => session !== maker).map((sessionId) => ({ sessionId, messageId: id })));
}
