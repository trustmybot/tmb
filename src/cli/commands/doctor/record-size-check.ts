// Whether the project's record has grown large, and what fills it. It reads only, and is a warning at most: a large record works.
import { statSync } from "node:fs";
import { projectDbPath, type Store } from "../../../engine/index.ts";
import { formatBytes } from "../../updates/index.ts";
import { finding } from "./record-check.ts";
import type { Finding } from "./types.ts";

/** The check of the size of the record's file. */
export const RECORD_SIZE_CHECK = "record size";

/** Bytes that go by one name, as Store.filledBy gives them. */
type NamedBytes = ReturnType<Store["filledBy"]>["tables"][number];

/** The size past which doctor says what fills the record. A month of heavy use adds well under 100 MB, so this is years of use, or something wrong. */
export const LARGE_RECORD_BYTES = 500 * 1024 * 1024;

/** The share of the file from which its free space is named. */
const LARGE_FREE_SHARE = 0.2;

/** How many groups, and how many kinds of entry in the change log, are named. */
const NAMED = 3;

const sizeOf = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? 0;
const percent = (part: number, whole: number): string => `${Math.round((part / whole) * 100)}%`;
const inWords = (name: string): string => name.replaceAll("_", " ");

/** A table as the docs call it: its own name in words, but for the two that go by what they are. */
function groupName(table: string): string {
  if (table === "events") return "the change log";
  return table === "search" ? "the full-text search" : inWords(table);
}

/** The copies of the record beside it as one line; none when there is no copy. */
function copiesLine(copies: readonly NamedBytes[]): string[] {
  if (copies.length === 0) return [];
  const total = copies.reduce((sum, { bytes }) => sum + bytes, 0);
  return [`beside it, not counted: ${formatBytes(total)} of copies a past upgrade or repair left, which are the user's to delete: ${copies.map(({ name, bytes }) => `${name} (${formatBytes(bytes)})`).join(", ")}`];
}

/** The size of the record, and past `limit` what fills it. Below it only the files' sizes are read. `dbstat` is passed on to Store.filledBy. */
export function recordSizeCheck(projectDir: string, store: Store, { limit = LARGE_RECORD_BYTES, dbstat }: { limit?: number; dbstat?: boolean } = {}): Finding {
  const dbPath = projectDbPath(projectDir);
  const size = sizeOf(dbPath) + sizeOf(`${dbPath}-wal`);
  if (size <= limit) return finding(RECORD_SIZE_CHECK, { status: "ok", summary: `the record takes ${formatBytes(size)}` });
  const { estimated, tables, eventKinds, freeBytes, copies } = store.filledBy(dbstat);
  const about = estimated ? "about " : "";
  const logged = eventKinds.reduce((sum, { bytes }) => sum + bytes, 0);
  const kinds = eventKinds.slice(0, NAMED).map(({ name, bytes }) => `${inWords(name)} ${percent(bytes, logged)}`);
  return finding(RECORD_SIZE_CHECK, {
    status: "warn",
    summary: `the record takes ${formatBytes(size)}, more than ${formatBytes(limit)}`,
    details: [
      ...(estimated ? ["the sizes below are an estimate from the length of the data, as this SQLite cannot count them exactly"] : []),
      ...tables.slice(0, NAMED).map(({ name, bytes }) => `${groupName(name)}: ${about}${formatBytes(bytes)} (${percent(bytes, size)})${name === "events" && kinds.length > 0 ? `, the kinds of entry that take most of it: ${kinds.join(", ")}` : ""}`),
      ...(freeBytes >= size * LARGE_FREE_SHARE ? [`free space in the file: ${formatBytes(freeBytes)} (${percent(freeBytes, size)}), which new entries fill first`] : []),
      ...copiesLine(copies),
    ],
    fix: { say: "shown only: the record works at this size, and nothing in it may be deleted" },
  });
}
