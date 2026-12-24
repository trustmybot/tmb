// Brings the agent files of every host the project is set up for to the project's roles, each host's
// with its own models: after a role is created, changed or deleted, and after role_models or role_hosts
// changes, so a role starts on any of those hosts, whichever host's session made the change.
import { hostsSetUp, readSettings, runningName, type Store, type SubagentRole, subagentRolesOf } from "../engine/index.ts";
import type { HostAdapter } from "./host-adapter.ts";

/** What the rewrite did on one host: what changed, one line each, or why its files were not written. */
export type RoleFilesWrite = { readonly host: HostAdapter } & ({ readonly lines: string[] } | { readonly error: string });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Rewrites the agent files of each of `adapters` the project is set up for, through its writeRoles. A host
 * whose files cannot be written is an entry with its error, and the other hosts are still written.
 * Throws when the settings or the roles cannot be read, before any file is written.
 */
export function writeRoleFiles(store: Store, projectDir: string, adapters: readonly HostAdapter[]): RoleFilesWrite[] {
  const ids = new Set(hostsSetUp(readSettings(store)));
  const hosts = adapters.filter((adapter) => ids.has(adapter.id) && adapter.writeRoles !== undefined);
  // Each host's roles carry that host's own models.
  const roles = new Map<string, SubagentRole[]>(hosts.map((host) => [host.id, subagentRolesOf(store, host.id)]));
  return hosts.map((host) => {
    try {
      return { host, lines: host.writeRoles!(projectDir, roles.get(host.id)!) };
    } catch (error) {
      return { host, error: messageOf(error) };
    }
  });
}

/** What to tell of agent files that were not rewritten, on `host` or, with none, on any host: the change is recorded either way, and init writes them. */
export function roleFilesNotWritten(error: string, host?: HostAdapter): string {
  return `the change is recorded, but ${host === undefined ? "the" : `${host.name}'s`} agent files were not rewritten: ${error}. Run \`${runningName()} init\` to write them again.`;
}

/** The lines on the hosts whose files `writes` could not write; none when every host was written. */
export function roleFilesFailures(writes: readonly RoleFilesWrite[]): string[] {
  return writes.flatMap((write) => ("error" in write ? [roleFilesNotWritten(write.error, write.host)] : []));
}
