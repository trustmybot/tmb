// What a host says of the conversation a planner's session belongs to (docs/architecture/COMMUNICATION.md, section 3), asked through what its
// adapter registers, so the engine names no host and reads no host's file; and the joins that rest on the answer.
import { type HostConversation, type Store, TMB } from "../record/index.ts";

/** How an adapter gives its host's conversations. */
export type HostConversations = {
  /** The conversation of the main session with this id of the host's, which asks from this process; null when the host does not list it. */
  ofSession(hostSessionId: string): HostConversation | null;
  /** The conversations the host still knows of that hold one of these sessions. Throws when it could not look, so it is asked again later. */
  holding(hostSessionIds: readonly string[]): readonly HostConversation[];
  /** The host's id of the conversation this process's environment names, which a process started from inside that conversation inherits; null when it names none. */
  named(): string | null;
};

const hosts = new Map<string, HostConversations>();

/** Records how host `id` gives its conversations; a later call for the same id replaces it. */
export function registerHostConversations(id: string, conversations: HostConversations): void {
  hosts.set(id, conversations);
}

function saidOf(host: string, hostSessionId: string): HostConversation | null {
  const said = hosts.get(host)?.ofSession(hostSessionId) ?? null;
  return said?.hostSessionIds.includes(hostSessionId) === true ? said : null;
}

/**
 * Whether the start of this session may be a resume beside another open one of its conversation: not when its host names it as the current
 * one, which `goOnInHostConversation` then gives the conversation and opens. Never throws.
 */
export function mayStartBesideAnother(host: string, hostSessionId: string): boolean {
  try {
    return saidOf(host, hostSessionId)?.currentHostSessionId !== hostSessionId;
  } catch {
    return true;
  }
}

/** Returns whether the host names the session as its conversation's current one. */
function joinSaidConversation(store: Store, id: string, { isInUse }: { isInUse: boolean }): boolean {
  try {
    const session = store.sessions.getFacts(id);
    if (session === null || session.conversationId === null) return false;
    const said = saidOf(session.host, session.hostSessionId);
    if (said === null) return false;
    const isCurrent = said.currentHostSessionId === session.hostSessionId;
    store.conversations.joinListed(TMB, session.host, said, { isCurrentInUse: isInUse && isCurrent });
    return isCurrent;
  } catch {
    // A host's hook must not fail over it; the session's next prompt asks again.
    return false;
  }
}

/** Joins the planner's session `id`, which need not be in use now, with the others of the conversation its host names now; nothing for any other session, or when the host does not say. Never throws. */
export function joinHostConversation(store: Store, id: string): void {
  joinSaidConversation(store, id, { isInUse: false });
}

/** What the host says of the conversation a subagent's event comes from: null when it does not say, or when the session is no planner's or its conversation has its host's id already, which asks nothing. Never throws. */
export function unjoinedHostConversation(store: Store, host: string, hostSessionId: string | undefined): HostConversation | null {
  if (hostSessionId === undefined) return null;
  try {
    const session = store.sessions.factsOf(host, hostSessionId);
    if (session !== null && store.conversations.ofSession(session.id)?.hostConversationId !== null) return null;
    return saidOf(host, hostSessionId);
  } catch {
    return null;
  }
}

/** Joins the planner's session `id` with the others of the conversation its host `said`; the host's current session is opened when it is not on record, as else `id` would pass for it. Never throws: a failure changes nothing. */
export function joinSubagentConversation(store: Store, id: string, said: HostConversation): void {
  try {
    store.transaction(() => {
      const session = store.sessions.getFacts(id);
      if (session === null || session.conversationId === null) return;
      const { host, role, billing } = session;
      if (store.sessions.factsOf(host, said.currentHostSessionId) === null) store.openSession({ host, hostSessionId: said.currentHostSessionId, role, billing });
      store.conversations.joinListed(TMB, host, said, { isCurrentInUse: false });
    });
  } catch {
    // The event is judged as one of a session in no shared conversation.
  }
}

/** Joins the planner's session `id` to the conversation its environment names, when the host does not list it in one yet (`joinNamed`). Never throws. */
function joinNamedConversation(store: Store, id: string): void {
  try {
    const own = store.conversations.ofSession(id);
    if (own === null || own.hostConversationId !== null) return;
    const named = hosts.get(own.host)?.named() ?? null;
    if (named !== null) store.conversations.joinNamed(TMB, id, named);
  } catch {
    // The session's next prompt asks again.
  }
}

/**
 * Joins the planner's session `id`, which starts or takes a prompt now, with the others of the conversation its host names, else by the one
 * its environment names. One that the host names as current has the conversation at once. One recorded as ended is in use all the same,
 * and is open again as a resumed one is. Never throws.
 */
export function goOnInHostConversation(store: Store, id: string): void {
  const isNamed = joinSaidConversation(store, id, { isInUse: true });
  joinNamedConversation(store, id);
  try {
    const session = store.sessions.getFacts(id);
    if (session === null || session.conversationId === null || session.endedAt === null) return;
    store.openSession({ host: session.host, hostSessionId: session.hostSessionId, role: session.role, starting: !isNamed });
  } catch {
    // The session's next prompt asks again.
  }
}

/**
 * Groups the planner sessions recorded before tmb asked the hosts into the conversations their hosts know of, once in a record. A
 * conversation that has its host's id by then stays as it is, so sessions a clear joined stay together. Never throws: a failure leaves the
 * record as it was, for a later start to try.
 */
export function groupPastSessions(store: Store): void {
  try {
    if (store.conversations.arePastGrouped()) return;
    const newestFirst = store.sessions.plannerSessions().reverse();
    // Read before the write lock is held, as a host may have many conversations.
    const said = [...hosts].map(([host, conversations]) => {
      const ids = newestFirst.filter((session) => session.host === host).map(({ hostSessionId }) => hostSessionId);
      const holding = ids.length === 0 ? [] : conversations.holding(ids);
      return { host, bySession: new Map(holding.flatMap((conversation) => conversation.hostSessionIds.map((id) => [id, conversation] as const))) };
    });
    store.conversations.groupPastOnce(() => {
      for (const { host, bySession } of said) {
        for (const { id, hostSessionId } of newestFirst.filter((session) => session.host === host)) {
          const conversation = bySession.get(hostSessionId);
          if (conversation !== undefined && store.conversations.ofSession(id)?.hostConversationId === null) store.conversations.joinListed(TMB, host, conversation, { isCurrentInUse: false });
        }
      }
    });
  } catch {
    // The next planner session's start tries again.
  }
}
