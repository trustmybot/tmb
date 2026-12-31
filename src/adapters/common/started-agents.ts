// The requests of the agents started inside a run, beside the run's own: how each host names them is its adapter's.
import type { MissingRequests, NewModelRequest, RequestReading, RunRequest } from "../../engine/index.ts";

/** What an agent's log says of the agents started inside it, at any depth: their requests by the agent's id, and those that may be missing. */
export type StartedAgents = { agents: readonly { agentId: string; requests: readonly NewModelRequest[] }[]; missing: readonly MissingRequests[] };

/**
 * A run's own requests, then those of the agents started inside it, each under the agent that made it. A request several
 * logs hold, as a forked agent's log opens with a copy of its starter's, counts once, for the first.
 */
export function withStartedAgents(own: readonly NewModelRequest[], { agents, missing }: StartedAgents): RequestReading {
  const requests: RunRequest[] = [...own];
  const held = new Set(own.map(({ id }) => id));
  for (const { agentId, requests: made } of agents) {
    for (const request of made) {
      if (held.has(request.id)) continue;
      held.add(request.id);
      requests.push({ ...request, agentId });
    }
  }
  return { requests, ...(missing.length === 0 ? {} : { missingRequests: [...missing] }) };
}
