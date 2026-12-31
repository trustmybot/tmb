// The model requests a host adapter reads from its host's log, each once, so that whoever holds them can tell a request read again.
import type { NewModelRequest } from "../record/index.ts";

export type { MissingRequests, RequestReading } from "../record/index.ts";
/** One request of a run's reading. One marked `isTotal` is no single request: tokens the host's own total holds beyond the requests it names. */
export type RunRequest = NewModelRequest;

/** The requests under `model`, for a local server whose host names other models. */
export const requestsUnderModel = (requests: readonly RunRequest[], model: string): RunRequest[] => requests.map((request) => ({ ...request, model }));
