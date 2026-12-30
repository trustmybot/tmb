// The acts of a planner's session on the messages between sessions (docs/architecture/COMMUNICATION.md, sections 5 and 6): who may take each,
// and whom it is delivered to. Each act and its deliveries are one write, so nothing is told before it is in the record, and two claims
// at once are read one after the other.
import { HandlerError } from "../platform/index.ts";
import { type Actor, isFromUser, type Message, type MessageState, PLANNER_ROLE, type Session, sessionOfActor, type Store } from "../record/index.ts";
import { availableBotobScope, botobWakeEvidence, recordBotobWakes, type BotobDispatchContext, type BotobWakeEvidence } from "./botob-dispatch.ts";
import type { BotobSendOutcome } from "./botob.ts";
import { addressOf, type ListedSession, listSessions, oneWordName, readHostNames, type SessionNames } from "./addresses.ts";
import { changeLines, POST_RULES, takeOutsideChanges } from "./outside-changes.ts";
import { whoseWords } from "./message-news.ts";
import { isHolderGone, messageSteps, readersOf, sessionsNow } from "./message-reads.ts";
import { plannerSessionsNow, type SessionSigns } from "./open-sessions.ts";
import { takePendingNews } from "./pending-news.ts";
import { routeOutsideChanges } from "./routing.ts";
import { hearsAtTurns } from "../workspace/index.ts";
import { eventsCovered, requestAbout } from "./workflow-groups.ts";

/** The most characters of a message's text: with its section's head it fits the text a host takes in one turn. */
export const MESSAGE_TEXT_MAX = 4_000;

/** How the tool names the user as a sender: two words, which no address is. */
const THE_USER = "the user";

/** A message as the tool shows it, with sessions by their addresses. */
export type ShownMessage = {
  id: string;
  thread: string;
  kind: Message["kind"];
  from: string;
  /** Left out on a session's message. */
  from_user?: true;
  /** Null for every planner session. */
  to: string | null;
  text?: string;
  /** The outside change a request is about: its event, and its line as the news tells it. */
  change?: { id: string; line: string };
  issue_id?: string;
  state?: MessageState;
  held_by?: string;
  /** Left out while the holder is open. */
  holder_gone?: true;
  sent_at: string;
  read_by: string[];
  unread_by: string[];
  /** How the send of a request's wake through BoToB ended; left out on a message that did not go that way. */
  botob?: BotobSendOutcome;
  botob_delivery?: BotobWakeEvidence[];
};
/** What an act answers: the message as it is now, and what the caller should know of who it is for and of words that are not its own. */
export type ActAnswer = ShownMessage & { note?: string };
type MessageAct = { message: Message; waitsFor?: string; lead?: string };
/** One change to a message after it was sent. */
type Step = { at: string; by: string; state?: unknown; held_by?: string; to?: string; why?: unknown };
export type ThreadAnswer = { note: string; messages: (ShownMessage & { steps: Step[] })[] };
/** `changes` is what changed outside this chat, for a session whose host tells it nothing at a turn. */
export type ListAnswer = { note: string; changes?: string; sessions: ListedSession[]; notices: ShownMessage[]; requests: (ShownMessage & { yours: "holds" | "sent" | "may_claim" })[] };
/** What a claim or a handover names: a request, or an outside change by its event. */
export type Named = { message: string } | { change: string };

const refused = (message: string): HandlerError => new HandlerError("refused", message);
const unique = (ids: readonly (string | null)[]): string[] => [...new Set(ids.filter((id) => id !== null))];

/** The acts of the session `actor` is in. Refused for any session but a planner's own: a worker or a reviewer talks to the planner that started it. */
export function messageActs(store: Store, actor: Actor, signs: SessionSigns, names?: SessionNames): MessageActs {
  const session = sessionOfActor(actor);
  if (actor.kind !== "agent" || actor.role !== PLANNER_ROLE) throw refused("only a planner's session has an address: a worker or a reviewer puts what it has to say in its report to the planner that started it");
  if (session === null) throw refused("this host gave tmb no id for the session, so no message could say who sent it; tell the user what you wanted to send");
  if (!store.sessions.isPlannerSession(session)) throw refused("this session is a worker's or a reviewer's, or was opened in a task's or a review's worktree, so it has no address; put what you have to say in your report, or tell the user");
  return new MessageActs(store, actor, session, signs, names);
}

export class MessageActs {
  constructor(
    private readonly store: Store,
    private readonly actor: Actor,
    private readonly me: string,
    private readonly signs: SessionSigns,
    private readonly names: SessionNames | undefined,
  ) {}

  list(): ListAnswer {
    this.readNames("all");
    return this.store.transaction(() => {
      const sessions = listSessions(this.store, this.me, this.signs);
      const isOpen = this.openNow();
      const requests = this.store.messages.openRequests().flatMap((request) => {
        const yours = request.heldBy === this.me ? "holds" : request.fromSession === this.me ? "sent" : this.mayClaim(request, isOpen) ? "may_claim" : null;
        return yours === null ? [] : [{ request, yours } as const];
      });
      const notices = this.store.messages.activeNotices();
      const shown = this.shownAll([...notices, ...requests.map(({ request }) => request)], isOpen);
      const changes = this.takeChanges();
      return {
        note: this.noteFor([...notices, ...requests.map(({ request }) => request)]),
        ...(changes === "" ? {} : { changes }),
        sessions,
        notices: shown.slice(0, notices.length),
        requests: shown.slice(notices.length).map((request, at) => ({ yours: requests[at]!.yours, ...request })),
      };
    });
  }

  /** What changed outside the chat and this session was not told of, now marked told; empty where the host tells it at each turn. */
  private takeChanges(): string {
    if (hearsAtTurns(this.store.getSession(this.me)!.host)) return "";
    routeOutsideChanges(this.store, this.me, this.signs);
    return [takePendingNews(this.store, this.me, false), takeOutsideChanges(this.store, this.me)].filter((text) => text !== "").join("\n\n");
  }

  /** Every message of the thread that `id` is in, oldest first, each with its steps. */
  thread(id: string): ThreadAnswer {
    this.readNames("own");
    return this.store.transaction(() => {
      const messages = this.store.messages.thread(this.message(id).threadId);
      return { note: this.noteFor(messages), messages: this.shownAll(messages, this.openNow()).map((shown) => ({ ...shown, steps: this.stepsOf(shown.id) })) };
    });
  }

  notice(text: string): ActAnswer {
    return this.act("own", () => {
      const { open } = plannerSessionsNow(this.store, this.me, this.signs);
      const message = this.store.messages.create(this.actor, { kind: "notice", fromSession: this.me, body: checkedText(text) });
      this.tell(message, open.map(({ id }) => id));
      return { message };
    });
  }

  /** Records the service route with the request when the named recipient qualifies. A caller without a managed provider can still use the earlier pilot. */
  request(text: string, to?: string, issueId?: string, throughBotob?: (target: Session) => boolean, service?: BotobDispatchContext): ActAnswer {
    const body = checkedText(text);
    this.readNames(to === undefined ? "own" : "all");
    const preflightTarget = service !== undefined && to !== undefined ? this.sessionNamed(to, false) : null;
    const scope = preflightTarget !== null && service !== undefined
      ? availableBotobScope(this.store, this.signs, service, this.me, preflightTarget.id) : null;
    return this.writeAct(() => {
      const target = to === undefined ? null : this.sessionNamed(to);
      const message = this.store.messages.create(this.actor, { kind: "request", fromSession: this.me, body, toSession: target?.id, issueId });
      this.tell(message, target === null ? plannerSessionsNow(this.store, this.me, this.signs).open.map(({ id }) => id) : [target.id]);
      if (target !== null && scope !== null && target.id === preflightTarget?.id) {
        recordBotobWakes(this.store, message, scope, plannerSessionsNow(this.store, this.me, this.signs).open, [target]);
      } else if (target !== null && service === undefined && throughBotob?.(target)) {
        this.store.messageRoutes.add(message.id, target.id, "botob");
      }
      return { message, waitsFor: target?.id };
    });
  }

  claim(named: Named): ActAnswer {
    return this.act("own", () => {
      const held = this.requestOf(named);
      if (held === null) {
        const { change } = named as { change: string };
        this.requireNews(change);
        const { request } = this.store.messages.claimChange(this.actor, { aboutEvent: change }, this.me);
        return this.claimed(request);
      }
      if (held.heldBy === this.me && held.state === "working") return { message: held };
      const isOpen = this.openNow();
      if (!this.mayClaim(held, isOpen)) throw refused(this.whyNotClaimed(held));
      if (held.state === "working") this.store.messages.update(this.actor, held.id, { heldBy: this.me });
      else this.store.messages.claim(this.actor, held.id, this.me);
      return this.claimed(held);
    });
  }

  private claimed(request: Message): { message: Message; lead?: string } {
    this.dropUntold(request, this.me);
    this.tell(request, this.knowing(request));
    return { message: request, lead: this.leadNote(request) };
  }

  /** What the claimer of a change that other sessions were given too does for the parts of the work that are not its own; undefined for any other claim. */
  private leadNote(request: Message): string | undefined {
    const others = sessionsNow(this.store, this.store.deliveries.ofEvents(eventsCovered(this.store, request)).filter(({ rule }) => rule !== null)).filter((session) => session !== this.me);
    if (others.length === 0) return undefined;
    return `You lead this change, which went to ${others.map((session) => this.name(session)).join(", ")} too: send a request (session_message) to each other open session whose part the work touches.`;
  }

  answer(id: string, text: string): ActAnswer {
    return this.act("own", () => {
      const answered = this.message(id);
      const request = this.store.messages.get(answered.threadId)!;
      if (isFromUser(request)) throw refused(`notice ${request.id} is from the user and takes no answer; tell the user in this session's own chat instead`);
      const sender = request.fromSession!;
      if (request.kind === "notice") throw refused(`notice ${request.id} takes no answer; send a request to ${this.name(sender)} instead`);
      const completes = request.state === "working" && request.heldBy === this.me;
      const isIn = completes || request.toSession === null || request.toSession === this.me || this.knowing(request).includes(this.me);
      if (!isIn) throw refused(`request ${request.id} is between ${this.name(sender)} and ${this.name(request.toSession!)}, and this session is not in its thread`);
      const others = [answered.fromSession, sender, request.heldBy, request.toSession].filter((session) => session !== null && session !== this.me);
      const target = completes && sender !== this.me ? sender : others[0];
      if (target === undefined && !completes) throw refused(`no other session is in the thread of request ${request.id} yet, so nobody would read the answer; end the request and send a new one to change what it asks`);
      const message = this.store.messages.create(this.actor, { kind: "answer", fromSession: this.me, threadId: request.id, body: checkedText(text), toSession: target ?? this.me });
      if (completes) {
        this.store.messages.update(this.actor, request.id, { state: "completed" });
        this.store.deliveries.removeUntoldOf(request.id);
      }
      this.tell(message, [message.toSession]);
      return { message, waitsFor: message.toSession! };
    });
  }

  handOver(named: Named, to: string): ActAnswer {
    return this.act("all", () => {
      const target = this.sessionNamed(to);
      const held = this.requestOf(named);
      if (held === null) {
        const { change } = named as { change: string };
        this.requireNews(change);
        if (!this.wasToldOfAny([change])) throw refused(`this session was not told of the change ${change}; claim it first, then hand it over`);
        const message = this.store.messages.create(this.actor, { kind: "request", fromSession: this.me, aboutEvent: change, toSession: target.id });
        return this.handedTo(message, target);
      }
      const holder = held.state === "working" ? held.heldBy : held.toSession;
      const isTold = held.state === "submitted" && this.wasToldOfAny(eventsCovered(this.store, held)) && !this.openNow()(held.toSession!);
      if (isEnded(held)) throw refused(`request ${held.id} has ended (${held.state}), so there is nothing to hand over; send a new request`);
      if (holder !== this.me && !isTold) throw refused(holder === null ? `nobody has claimed request ${held.id}; claim it first, then hand it over` : `request ${held.id} is with ${this.name(holder)}, so only that session hands it over; ask it to`);
      if (holder === target.id) throw refused(`request ${held.id} is with ${this.name(target.id)} already`);
      this.store.messages.update(this.actor, held.id, held.state === "working" ? { heldBy: target.id } : { toSession: target.id });
      return this.handedTo(held, target);
    });
  }

  private handedTo(request: Message, target: Session): { message: Message; waitsFor: string } {
    this.dropUntold(request, this.me);
    this.dropUntold(request, target.id);
    this.tell(request, [...this.knowing(request), target.id]);
    return { message: request, waitsFor: target.id };
  }

  end(id: string, text?: string): ActAnswer {
    return this.act("own", () => {
      const message = this.message(id);
      const why = text === undefined ? undefined : checkedText(text);
      if (message.kind === "answer") throw refused(`${message.id} is an answer, which has no end; end its request ${message.threadId}`);
      if (isEnded(message)) throw refused(`${message.kind} ${message.id} has ended already (${message.state})`);
      const state = this.endOf(message);
      if (why === undefined && message.kind === "request") throw new HandlerError("invalid_input", "session_message end of a request needs text: why it ends, which the other session is told");
      endMessage(this.store, this.actor, message, state, why);
      return { message };
    });
  }

  /** How this session ends the message, by what it is to it. */
  private endOf(message: Message): MessageState {
    if (message.fromSession === null) throw refused(`notice ${message.id} is the user's, so no session ends it: the user ends it on the dashboard`);
    const sender = this.name(message.fromSession);
    if (message.kind === "notice") {
      if (message.fromSession === this.me || !this.openNow()(message.fromSession)) return "lifted";
      throw refused(`notice ${message.id} is ${sender}'s, and that session is open, so only it lifts the notice; send it a request to`);
    }
    if (message.state === "working" && message.heldBy === this.me) return "failed";
    if (message.fromSession === this.me) return "canceled";
    if (message.state === "submitted" && message.toSession === this.me) return "rejected";
    if (message.toSession === null && message.state === "submitted") throw refused(`request ${message.id} is for every session, so there is nothing to decline: leave it, and only its sender ${sender} withdraws it`);
    throw refused(`request ${message.id} is with ${this.name(message.heldBy ?? message.toSession!)}; only that session or its sender ${sender} ends it`);
  }

  /** Runs one act in a write of its own, once this session has an address, and shows the message it left. */
  private act(needed: "own" | "all", work: () => MessageAct): ActAnswer {
    this.readNames(needed);
    return this.writeAct(work);
  }

  private writeAct(work: () => MessageAct): ActAnswer {
    return this.store.transaction(() => {
      addressOf(this.store, this.me);
      const { message, waitsFor, lead } = work();
      const isOpen = this.openNow();
      const now = this.store.messages.get(message.id)!;
      const notes = [
        ...(lead === undefined ? [] : [lead]),
        ...(waitsFor === undefined || isOpen(waitsFor) ? [] : [`${this.name(waitsFor)} is not open: this waits in the record until that session opens again.`]),
        // The caller's own text needs no rule.
        ...(now.fromSession === this.me && now.aboutEvent === null ? [] : [this.noteFor([now])]),
      ];
      return { ...this.shownAll([now], isOpen)[0]!, ...(notes.length === 0 ? {} : { note: notes.join(" ") }) };
    });
  }

  /** Brings the names the hosts show up to date: every host's when an address is looked up or listed, this session's own host's when it has no address yet. */
  private readNames(needed: "own" | "all"): void {
    const own = this.store.getSession(this.me)!;
    if (needed === "all") readHostNames(this.store, this.names, this.store.sessions.plannerSessions().map(({ host }) => host));
    else if (own.name === null) readHostNames(this.store, this.names, [own.host]);
  }

  private openNow(): (session: string) => boolean {
    const open = new Set(plannerSessionsNow(this.store, this.me, this.signs).open.map(({ id }) => id));
    return (session) => open.has(session);
  }

  private sender(session: string | null): string {
    return session === null ? THE_USER : this.name(session);
  }

  private name(session: string): string {
    return addressOf(this.store, session) ?? session;
  }

  private message(id: string): Message {
    const message = this.store.messages.get(id.toUpperCase());
    if (message === null) throw new HandlerError("not_found", `no message ${id} in the record; session_message list shows the open ones`);
    return message;
  }

  /** The request named, that of an answer's thread, or the one that stands for the change; null for a change nobody claimed. */
  private requestOf(named: Named): Message | null {
    if ("change" in named) return requestAbout(this.store, named.change);
    const request = this.store.messages.get(this.message(named.message).threadId)!;
    if (request.kind !== "request") throw refused(`${request.id} is a notice, which nobody claims or hands over; it holds for every session until it is lifted`);
    return request;
  }

  private requireNews(change: string): void {
    if (!this.store.deliveries.ofEvents([change]).some(({ rule }) => rule !== null)) throw new HandlerError("not_found", `no session was told of a change ${change}; give the change's id as its line gives it`);
  }

  private wasToldOfAny(changes: readonly string[]): boolean {
    return this.store.deliveries.ofEvents(changes).some(({ sessionId, rule, toldAt }) => this.store.sessions.newestOf(sessionId) === this.me && rule !== null && toldAt !== null);
  }

  private mayClaim({ state, heldBy, toSession, fromSession, aboutEvent }: Message, isOpen: (session: string) => boolean): boolean {
    if (state === "working") return !isOpen(heldBy!);
    if (state !== "submitted" || (fromSession === this.me && aboutEvent === null)) return false;
    return toSession === null || toSession === this.me || !isOpen(toSession);
  }

  private whyNotClaimed({ id, state, heldBy, toSession, fromSession, aboutEvent }: Message): string {
    if (state === "working") return `request ${id} is claimed by ${this.name(heldBy!)} already, so leave the work to that session; answer in the thread if you have something for it`;
    if (state === "completed") return `request ${id} is done, by ${this.name(heldBy!)}; session_message list with thread ${id} shows the answer`;
    if (state !== "submitted") return `request ${id} has ended (${state}), so nobody claims it; send a new request`;
    if (fromSession === this.me && aboutEvent === null) return `request ${id} is this session's own; to do the work yourself, end it first`;
    return `request ${id} is for ${this.name(toSession!)}, which is open; ask that session to hand it over`;
  }

  /** The session `to` names: an open one by its address or the name its host shows, else a closed one by its address. */
  private sessionNamed(to: string, saveAddress = true): Session {
    const { open, closed } = plannerSessionsNow(this.store, this.me, this.signs);
    const word = oneWordName(to);
    const hasAddress = ({ name }: Session): boolean => name !== null && oneWordName(name) === word;
    const byId = [...open, ...closed].find(({ id }) => id === to.toUpperCase());
    const matching = byId !== undefined ? [byId] : open.filter((session) => hasAddress(session) || (session.hostName !== null && oneWordName(session.hostName) === word));
    if (matching.length > 1) throw refused(`${JSON.stringify(to)} could be ${matching.map(({ id }) => `${this.name(id)} (session ${id})`).join(" or ")}; give the one you mean by an address no other shows, or by its session id`);
    const found = matching[0] ?? closed.find(hasAddress);
    if (found === undefined) throw new HandlerError("not_found", `no session is called ${JSON.stringify(to)}; the open ones are ${open.map(({ id }) => this.name(id)).join(", ")}`);
    if (found.id === this.me) throw refused(`${JSON.stringify(to)} is this session itself; name another one`);
    if (saveAddress) addressOf(this.store, found.id);
    return found;
  }

  private knowing(message: Message): string[] {
    return knowingOf(this.store, message);
  }

  private tell({ id }: Message, sessions: readonly (string | null)[]): void {
    deliverNewest(this.store, id, sessions);
  }

  /** Takes back what the session was not told yet of the request and its change, as the act that follows says it. */
  private dropUntold(request: Message, session: string): void {
    this.store.deliveries.removeUntoldOf(request.id, session);
    const events = eventsCovered(this.store, request);
    // Deliveries of several checks are kept and marked told: which checks the request covers is read from them.
    if (new Set(this.store.eventsById(events).map(({ recordId }) => recordId)).size > 1) this.store.deliveries.markTold(session, events);
    else for (const event of events) this.store.deliveries.removeUntold(session, event);
  }

  private noteFor(messages: readonly Message[]): string {
    return messages.some(({ aboutEvent }) => aboutEvent !== null) ? `${whoseWords(messages)} ${POST_RULES}` : whoseWords(messages);
  }

  private shownAll(messages: readonly Message[], isOpen: (session: string) => boolean): ShownMessage[] {
    const lines = changeLines(this.store, messages);
    return messages.map((message) => {
      const { read, unread } = readersOf(this.store, message.id);
      const route = this.store.messageRoutes.get(message.id);
      const evidence = botobWakeEvidence(this.store, message.id);
      return {
        id: message.id,
        thread: message.threadId,
        kind: message.kind,
        from: this.sender(message.fromSession),
        ...(isFromUser(message) ? { from_user: true as const } : {}),
        to: message.toSession === null ? null : this.name(message.toSession),
        ...(message.aboutEvent === null ? { text: message.body! } : { change: { id: message.aboutEvent, line: lines.get(message.id) ?? "" } }),
        ...(message.issueId === null ? {} : { issue_id: message.issueId }),
        ...(message.state === null ? {} : { state: message.state }),
        ...(message.heldBy === null ? {} : { held_by: this.name(message.heldBy) }),
        ...(isHolderGone(message, isOpen) ? { holder_gone: true as const } : {}),
        sent_at: message.createdAt,
        read_by: read.map((session) => this.name(session)),
        unread_by: unread.map((session) => this.name(session)),
        ...(route === null ? {} : { botob: route.outcome === "sending" ? "unknown" : route.outcome }),
        ...(evidence.length === 0 ? {} : { botob_delivery: evidence }),
      };
    });
  }

  private stepsOf(id: string): Step[] {
    return messageSteps(this.store, id)
      .slice(1)
      .map(({ at, by, state, heldBy, to, why }) => ({
        at,
        by: this.sender(by),
        ...(state === undefined ? {} : { state }),
        ...(heldBy === undefined ? {} : { held_by: this.name(heldBy) }),
        ...(to === undefined ? {} : { to: this.name(to) }),
        ...(why === undefined ? {} : { why }),
      }));
  }
}

export const isEnded = ({ state }: Message): boolean => state !== "active" && state !== "submitted" && state !== "working";

/** The sessions that know of the message: those told of it or of the change it is about, and those that acted on it. */
function knowingOf(store: Store, request: Message): string[] {
  const { deliveries } = store;
  const { id } = request;
  const told = [...deliveries.ofMessage(id), ...deliveries.ofEvents(eventsCovered(store, request))].filter(({ toldAt }) => toldAt !== null);
  return sessionsNow(store, [...told, ...store.history(id).map(({ actor }) => ({ sessionId: sessionOfActor(actor) }))]);
}

/** Delivers the message's newest act to these sessions, but for the one that made it. */
export function deliverNewest(store: Store, id: string, sessions: readonly (string | null)[]): void {
  const { id: event, actor } = store.history(id).at(-1)!;
  const maker = sessionOfActor(actor);
  store.deliveries.add(event, unique(sessions).filter((session) => session !== maker).map((sessionId) => ({ sessionId, messageId: id })));
}

/** Ends the message and delivers its end to the sessions that know of it; one not told of it yet is told of neither. */
export function endMessage(store: Store, actor: Actor, message: Message, state: MessageState, why?: string): void {
  const knowing = knowingOf(store, message);
  store.messages.update(actor, message.id, { state }, why);
  store.deliveries.removeUntoldOf(message.id);
  deliverNewest(store, message.id, knowing);
}

export function checkedText(text: string): string {
  if (text.length > MESSAGE_TEXT_MAX) throw new HandlerError("invalid_input", `a message's text is at most ${MESSAGE_TEXT_MAX} characters, got ${text.length}; put the rest in a note on an issue and name it`);
  return text;
}
