// GitHub's answer to one request, as a test's stand-in gives it to the syncer.
import type { Answer } from "../../src/syncer/index.ts";

/** A sent request answered 200 with `body` as JSON. */
export const jsonAnswer = (body: unknown): Answer => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(body) });
