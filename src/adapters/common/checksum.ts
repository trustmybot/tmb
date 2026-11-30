// A file tmb writes carries its own checksum on one line, so a later update can tell whether anyone
// edited it since: the line holds the sha256 of the file's whole text with that one line taken out.
// A host gives the line's prefix and where tmb writes the line; a reader finds it wherever it sits now,
// so a line the Human inserted above it still leaves the checksum readable. The hashing is here, once.
import { createHash } from "node:crypto";

const ALGORITHM = "sha256";

/** Whether a text carries no checksum line, one its text matches, or one its text does not match. */
export type ChecksumState = "none" | "matches" | "differs";

function digest(text: string): string {
  return createHash(ALGORITHM).update(text, "utf8").digest("hex");
}

/** The checksum line for `text`: `<prefix>sha256:<hex>`. */
function checksumLine(text: string, prefix: string): string {
  return `${prefix}${ALGORITHM}:${digest(text)}`;
}

/** `text` with its checksum line inserted as line `at`, counted from 0. */
export function withChecksum(text: string, prefix: string, at: number): string {
  const lines = text.split("\n");
  if (!Number.isInteger(at) || at < 0 || at > lines.length) throw new Error(`the checksum line's place must be a line of the text, 0 to ${lines.length}; got ${at}`);
  lines.splice(at, 0, checksumLine(text, prefix));
  return lines.join("\n");
}

/**
 * Whether `text` carries a checksum line, the first line that starts with `prefix` at any place,
 * and if so whether the rest of the text, with that one line taken out, matches it.
 */
export function checksumState(text: string, prefix: string): ChecksumState {
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.startsWith(prefix));
  if (at === -1) return "none";
  const rest = [...lines.slice(0, at), ...lines.slice(at + 1)].join("\n");
  return lines[at] === checksumLine(rest, prefix) ? "matches" : "differs";
}
