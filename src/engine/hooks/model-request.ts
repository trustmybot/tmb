// The model requests a host adapter reads from its host's log, each once, so that whoever holds them can tell a request read again.
import type { NewModelRequest } from "../record/index.ts";

/** One request of a run's reading. One marked `isTotal` is no single request: tokens the host's own total holds beyond the requests it names. */
export type RunRequest = NewModelRequest & {
  /** The host's own id for the agent that made it, when that is one started inside the run and not the run's own: the run's `cost` leaves its tokens out. */
  agentId?: string;
};

/**
 * Requests that may be a run's and are not among those its reading gives: those of the agent `agentId`, null when the host names none.
 * `starter_unknown`: the host does not say which agent started it. `unreadable`: it was started inside the run, and its log cannot be read.
 */
export type MissingRequests = { agentId: string | null; cause: "starter_unknown" | "unreadable" };

/** What a reading gives beside its `cost`, which is the sum of the requests with no `agentId`; `missingRequests` only when some may be missing. */
export type RequestReading = { requests?: RunRequest[]; missingRequests?: MissingRequests[] };

/** The requests under `model`, for a local server whose host names other models. */
export const requestsUnderModel = (requests: readonly RunRequest[], model: string): RunRequest[] => requests.map((request) => ({ ...request, model }));
