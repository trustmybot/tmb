// The project's running tool servers, as the engine's rule for an open session reads them, and the other projects a chat may be open in.
import { HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import type { ProjectConnections, RememberedProjects } from "../../engine/index.ts";
import type { Updater } from "../updates/index.ts";

/** The hosts whose tool server names its session (at its start or from its calls): only their sessions can be told live from a lease. */
export function namingHostsOf(adapters: readonly HostAdapter[] = HOST_ADAPTERS): string[] {
  return adapters.filter((adapter) => adapter.toolServerSessionId !== undefined || adapter.toolCallSessionId !== undefined).map((adapter) => adapter.id);
}

/** Reads the connections the leases of `updater` name for a project. */
export function connectionsOf(updater: Pick<Updater, "connections">, adapters: readonly HostAdapter[] = HOST_ADAPTERS): ProjectConnections {
  const namingHosts = namingHostsOf(adapters);
  const named = (sessions: readonly { host: string; id: string }[]) => sessions.map(({ host, id }) => ({ host, hostSessionId: id }));
  return (projectDir) => {
    const held = updater.connections(projectDir);
    return held && { sessions: named(held.sessions), unnamed: held.unnamed, namingHosts, ...(held.elsewhere && { elsewhere: named(held.elsewhere) }) };
  };
}

/** Reads the projects `updater` remembers, for the engine's rule that a chat is open in one project at a time; the program is asked for only when a chat opens somewhere. */
export function rememberedProjectsOf(updater: () => Pick<Updater, "connections" | "rememberedProjects">, adapters: readonly HostAdapter[] = HOST_ADAPTERS): RememberedProjects {
  return { folders: () => updater().rememberedProjects(), connections: (projectDir) => connectionsOf(updater(), adapters)(projectDir) };
}
