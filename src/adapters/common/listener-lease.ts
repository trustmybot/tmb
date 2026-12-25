/**
 * How long a hook's start or renew holds the session listener's lease. No host has a session timeout
 * a hook can read, so the lease is tmb's own guess. A session with no activity for as long counts as
 * inactive to the look for updates too.
 */
export const LISTENER_LEASE_MS = 30 * 60_000;
