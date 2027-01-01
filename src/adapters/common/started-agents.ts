// The requests of an agent's log that are its own, and those of the agents started inside a run beside the run's own: how each host names
// them is its adapter's.
import type { MissingRequests, NewModelRequest, RequestReading, RunRequest } from "../../engine/index.ts";

/** What an agent's log says of the agents started inside it, at any depth: their requests by the agent's id, and those that may be missing. */
export type StartedAgents = { agents: readonly { agentId: string; requests: readonly NewModelRequest[] }[]; missing: readonly MissingRequests[] };

/** The ids of the requests in an agent's log that its starter made, as a fork's log opens with a copy of its starter's; null when nothing tells them. */
export type CopiedRequests = ReadonlySet<string> | null;

/** The requests of an agent's log without the copied ones; all of them, each said to be perhaps a copy, when nothing tells those. */
export function ownRequests(requests: readonly NewModelRequest[], copied: CopiedRequests): NewModelRequest[] {
  return copied === null ? requests.map((request) => ({ ...request, mayBeCopy: true })) : requests.filter(({ id }) => !copied.has(id));
}

/**
 * A run's own requests, then those of the agents started inside it, each under the agent that made it. A request several
 * logs hold, as a forked agent's log opens with a copy of its starter's, counts once, for the first; one in `copied`, which the
 * run's own log copied from its starter's, counts for none.
 */
export function withStartedAgents(own: readonly NewModelRequest[], { agents, missing }: StartedAgents, copied: CopiedRequests = null): RequestReading {
  const requests: RunRequest[] = [...own];
  const held = new Set([...own.map(({ id }) => id), ...(copied ?? [])]);
  for (const { agentId, requests: made } of agents) {
    for (const request of made) {
      if (held.has(request.id)) continue;
      held.add(request.id);
      requests.push({ ...request, agentId });
    }
  }
  return { requests, ...(missing.length === 0 ? {} : { missingRequests: [...missing] }) };
}
