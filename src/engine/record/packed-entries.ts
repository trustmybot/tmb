// How an entry of the log keeps its long values: compressed together in `packed`, beside the short ones in `data`. SQL reads `data`
// alone, so only fields no SQL reads are packed, and every reader of a whole entry goes through `entryData`.
//
// The format is frozen, as every later tmb must read it: `packed` is the JSON object of the packed fields, compressed with zlib
// (RFC 1950), and each of them keeps its place in `data` with PACKED_MARK as its value. `packed` itself says which fields it holds, so a
// field whose own text is the mark is still read as it is.
import { deflateSync, inflateSync } from "node:zlib";

/**
 * The fields whose long values are packed. No SQL may read one from an entry's `data`, where its value may be the mark; it may ask whether the
 * field is there. Entries on disk hold them packed, so a field never leaves this list.
 */
export const PACKED_FIELDS: readonly string[] = ["body", "spec", "commands", "event", "findings", "cost", "amount", "tools", "usage_delta", "host_report", "commits", "diff_hunk", "theirs", "failures", "refresh"];

/** A value is packed when its JSON is longer than this, in characters. */
export const PACKED_OVER = 200;

/** What stands in `data` for a value that is packed. */
export const PACKED_MARK = "(packed)";

const HIGHEST_LEVEL = 9;

/** An entry's values as its row keeps them: `data` as JSON, and the packed values, null when none is. */
export type EntryColumns = { data: string; packed: Uint8Array | null };

/** The columns for an entry's values: its long values of `fields` packed, unless that is no smaller. */
export function entryColumns(data: Record<string, unknown>, fields: readonly string[] = PACKED_FIELDS, over: number = PACKED_OVER): EntryColumns {
  const plain = { data: JSON.stringify(data), packed: null };
  if (plain.data.length <= over) return plain;
  const long = Object.entries(data).filter(([field, value]) => fields.includes(field) && JSON.stringify(value).length > over);
  if (long.length === 0) return plain;
  const packed = deflateSync(JSON.stringify(Object.fromEntries(long)), { level: HIGHEST_LEVEL });
  const marked = JSON.stringify({ ...data, ...Object.fromEntries(long.map(([field]) => [field, PACKED_MARK])) });
  return Buffer.byteLength(marked) + packed.length < Buffer.byteLength(plain.data) ? { data: marked, packed } : plain;
}

/** An entry's values, in the order they were written. Throws, naming the entry, when its packed values cannot be read. */
export function entryData(row: EntryColumns & { id: string }): Record<string, unknown> {
  const data = JSON.parse(row.data) as Record<string, unknown>;
  if (row.packed === null) return data;
  for (const [field, value] of Object.entries(unpacked(row.id, row.packed))) {
    if (data[field] !== PACKED_MARK) throw new Error(`entry ${row.id} of the record's log cannot be read: its packed values do not match its data`);
    data[field] = value;
  }
  return data;
}

function unpacked(id: string, packed: Uint8Array): Record<string, unknown> {
  try {
    return JSON.parse(inflateSync(packed).toString("utf8")) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`entry ${id} of the record's log cannot be read: its packed values are damaged`, { cause: error });
  }
}
