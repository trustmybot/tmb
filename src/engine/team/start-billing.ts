// How a session or a run is billed when it starts, before its host's own session file says it
// (ADAPTERS.md, "How a run was billed"), and the provider that stands in place of the host's word.
import { billedAs } from "../workspace/index.ts";
import { type Billing, LOCAL_PROVIDER, type StartOptions, type Store } from "../record/index.ts";

/** What tmb's own start of the session's host was built with; null for a session that claimed no run. */
function claimedOptions(store: Store, session: string): StartOptions | null {
  const claimed = store.claimedRun(session);
  return claimed === null ? null : store.runs.startOptions(claimed.id);
}

function isOnLocalModel(store: Store, session: string): boolean {
  return claimedOptions(store, session)?.server !== undefined || store.sessions.getFacts(session)?.provider === LOCAL_PROVIDER;
}

/** How `session` is billed when tmb started its host with a billing of its own, which pays for the subagents in it too; undefined for any other session. */
export function ownBillingOf(store: Store, session: string | null): Billing | undefined {
  return session === null ? undefined : claimedOptions(store, session)?.billing;
}

/** The provider the record keeps for `session`: the one tmb's own start of its host chose, whatever the host calls it, else `reported`. */
export function providerToKeep(store: Store, session: string | null, reported: string | null | undefined): string | null | undefined {
  return (session === null ? undefined : store.runs.chosenProviderOf(session)) ?? reported;
}

/** Whether how a host says it was billed counts for the row of `session` and the runs in it: not when tmb started the host with a billing of its own, nor on a local model. */
export function takesDetectedBilling(store: Store, session: string | null): boolean {
  return session === null || (ownBillingOf(store, session) === undefined && !isOnLocalModel(store, session));
}

/**
 * The billing a session or a run on `host` starts with, the first that applies: `own`, which tmb's own start on the
 * user's API key gives; for a run opened inside `session`, a session of the same host and not on a local model, what
 * that session holds; what the host's adapter registered; null for unknown.
 */
export function startBilling(store: Store, host: string, { own, session }: { own?: Billing | null; session?: string | null } = {}): Billing | null {
  if (own != null) return own;
  const opener = session == null ? null : store.sessions.getFacts(session);
  const inherited = opener === null || opener.host !== host || isOnLocalModel(store, opener.id) ? null : opener.billing;
  return inherited ?? billedAs(host);
}
