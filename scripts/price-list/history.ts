// Gives a price an earlier start, from archived copies of the vendor's own page. Only the time back to the oldest
// copy of an unbroken run of agreeing copies is covered: a copy that differs or lacks the price ends the run.
import { DEPRECATIONS_URL } from "./anthropic.ts";
import { UnreadableCopy, isArchived, listCopies, type Copy } from "./archive.ts";
import { pageAmountAt, rowsByKey } from "./merge.ts";
import { SOURCE_URL, readVendor, type Fetch } from "./sources.ts";
import { keyId, type ParsedVendor, type Row, type Vendor } from "./types.ts";

export const HISTORY_VENDORS = ["anthropic", "openai", "google"] as const satisfies readonly Vendor[];

export type HistoryIo = { fetchText: Fetch; fetchArchived: Fetch; out: (line: string) => void };
export type History = { rows: Row[]; /** Why older copies were not looked at, or null. */ stopped: string | null };

type Candidate = { earliest: Row; oldestAgreeing: Copy | null };

/** When the job first read this vendor's page, or null when the file has no row from such a read. */
function firstReadOf(rows: readonly Row[]): string | null {
  return rows.filter((r) => !isArchived(r.source)).map((r) => r.fetched_at).sort()[0] ?? null;
}

/**
 * The prices whose start is only when we first looked, by key. A price that appeared after the first read is not one:
 * the reads before it did not list it.
 */
function candidatesOf(byKey: ReadonlyMap<string, Row[]>, firstRead: string): Map<string, Candidate> {
  const found = new Map<string, Candidate>();
  for (const [id, rows] of byKey) {
    const earliest = rows.reduce((a, b) => (b.valid_from <= a.valid_from ? b : a));
    const inFirstRead = isArchived(earliest.source) || earliest.fetched_at === firstRead;
    if (earliest.valid_from_basis === "first_seen" && earliest.amount !== null && inFirstRead) found.set(id, { earliest, oldestAgreeing: null });
  }
  return found;
}

/** Reads one copy of a vendor's page with that vendor's parser. */
function copyReader(vendor: Vendor, idPages: readonly Copy[], io: HistoryIo): (copy: Copy) => Promise<ParsedVendor> {
  const texts = new Map<string, string>();
  const textOf = async (copy: Copy): Promise<string> => {
    const text = texts.get(copy.digest) ?? (await io.fetchArchived(copy.link));
    texts.set(copy.digest, text);
    return text;
  };
  let currentIds: string | null = null;
  const idsFor = async (copy: Copy): Promise<string> => {
    const distance = (other: Copy): number => Math.abs(Date.parse(other.time) - Date.parse(copy.time));
    if (idPages.length > 0) return textOf(idPages.reduce((a, b) => (distance(b) < distance(a) ? b : a)));
    return (currentIds ??= await io.fetchText(DEPRECATIONS_URL));
  };
  return async (copy) => {
    const pages = new Map([[SOURCE_URL[vendor], await textOf(copy)]]);
    if (vendor === "anthropic") pages.set(DEPRECATIONS_URL, await idsFor(copy));
    try {
      return await readVendor(vendor, async (url) => pages.get(url)!);
    } catch (e) {
      throw new UnreadableCopy((e as Error).message);
    }
  };
}

/** The rows that give this vendor's prices an earlier start, from copies taken since a date ("YYYY-MM-DD"). */
export async function historyRows(prices: readonly Row[], vendor: Vendor, since: string, now: string, io: HistoryIo): Promise<History> {
  const byKey = rowsByKey(prices, vendor, "USD");
  const firstRead = firstReadOf([...byKey.values()].flat());
  if (firstRead === null) {
    io.out(`${vendor}: no price in the file to give an earlier start`);
    return { rows: [], stopped: null };
  }
  const copies = (await listCopies(SOURCE_URL[vendor], since, firstRead.slice(0, 10), io.fetchArchived)).filter((c) => c.time < firstRead);
  const idPages = vendor === "anthropic" && copies.length > 0 ? await listCopies(DEPRECATIONS_URL, since, now.slice(0, 10), io.fetchArchived) : [];
  const read = copyReader(vendor, idPages, io);
  const candidates = candidatesOf(byKey, firstRead);
  const open = new Set(candidates.keys());
  let readable = 0;
  let stopped: string | null = null;
  for (const copy of copies.sort((a, b) => b.time.localeCompare(a.time))) {
    if (open.size === 0) break;
    let page: ParsedVendor;
    try {
      page = await read(copy);
    } catch (e) {
      if (!(e instanceof UnreadableCopy)) {
        // The copy may show another price, and a row once added stays: look no further back until it can be fetched.
        stopped = `stopped at the copy of ${copy.time}, run again to look further back: ${(e as Error).message}`;
        break;
      }
      io.out(`${vendor}: skipped the copy of ${copy.time}: ${e.message}`);
      continue;
    }
    readable++;
    const listed = new Map(page.listed.map((l) => [keyId(l.key), l.steps]));
    for (const id of open) {
      const candidate = candidates.get(id)!;
      if (pageAmountAt(listed.get(id) ?? [], copy.time) === candidate.earliest.amount) candidate.oldestAgreeing = copy;
      else open.delete(id);
    }
  }
  const rows = [...candidates.values()].flatMap(({ earliest, oldestAgreeing }): Row[] =>
    oldestAgreeing && oldestAgreeing.time < earliest.valid_from ? [{ ...earliest, valid_from: oldestAgreeing.time, fetched_at: now, source: oldestAgreeing.link }] : [],
  );
  const oldest = rows.map((r) => r.valid_from).sort()[0];
  io.out(`${vendor}: ${rows.length} earlier rows added${oldest ? `, the oldest from ${oldest}` : ""}; ${copies.length} archived copies since ${since}, ${readable} read`);
  return { rows, stopped };
}
