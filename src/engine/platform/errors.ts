import { withoutKeys } from "./key-shapes.ts";

/** invalid_input: the request is malformed. not_found: it names no record. refused: the record's state does not allow it. */
export type HandlerErrorCode = "invalid_input" | "not_found" | "refused";

/** A refused request: the message says what was wrong and what is allowed. */
export class HandlerError extends Error {
  override name = "HandlerError";
  constructor(
    readonly code: HandlerErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** What SQLite says of a database file it cannot read. */
export const DAMAGED = /not a database|malformed|database corruption/i;

/** What a thrown value says: an Error's message, else the value, as text whatever its shape. Never throws. */
export function messageOf(error: unknown): string {
  try {
    return String(error instanceof Error ? error.message : error);
  } catch {
    return "an error with no text";
  }
}

/** An Error's stack; null when it has none that is text. Never throws. */
export function stackOf(error: unknown): string | null {
  try {
    return error instanceof Error && typeof error.stack === "string" ? error.stack : null;
  } catch {
    return null;
  }
}

/** What a thrown value says, cleaned of anything that may be a key, for a line tmb prints or a file it keeps: it may quote what was typed (trustmybot/tmb#1059). */
export function cleanMessageOf(error: unknown): string {
  return withoutKeys(messageOf(error));
}
