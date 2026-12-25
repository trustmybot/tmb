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

/** What a thrown value says: an Error's message, else the value as text. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What a thrown value says, cleaned of anything that may be a key, for a line tmb prints or a file it keeps: it may quote what was typed (trustmybot/tmb#1059). */
export function cleanMessageOf(error: unknown): string {
  return withoutKeys(messageOf(error));
}
