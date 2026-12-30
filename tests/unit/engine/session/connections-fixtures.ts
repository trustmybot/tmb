import type { ConnectionReader } from "../../../../src/engine/session/index.ts";

/** What tmb reads of the connected tool servers when these sessions of host-a are open. */
export const connectionsOf = (hostSessionIds: readonly string[]): NonNullable<ReturnType<ConnectionReader>> => ({
  sessions: hostSessionIds.map((hostSessionId) => ({ host: "host-a", hostSessionId })),
  unnamed: false,
  namingHosts: ["host-a"],
});
