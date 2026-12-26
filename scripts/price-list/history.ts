// Gives a price an earlier start, from archived copies of the vendor's own page. Only the time back to the oldest
// copy of an unbroken run of agreeing copies is covered: a copy that differs or lacks the price ends the run.
import { HTML_URL, isInHtmlTable, parseAnthropicHtml } from "./anthropic-html.ts";
import { DEPRECATIONS_URL } from "./anthropic.ts";
import { UnreadableCopy, isArchived, listCopies, type Copy } from "./archive.ts";
import { parseDeepSeek } from "./deepseek.ts";
import { FORMER_PRICING_URL as FORMER_GOOGLE_URL } from "./google.ts";
import { HTML_URL as GROQ_HTML_URL, parseGroqHtml } from "./groq.ts";
import { asMarkdown } from "./html.ts";
import { listsThroughout, rowsByKey } from "./merge.ts";
import { parseArchivedMiniMax } from "./minimax.ts";
import { readVendor, sourceUrl, type Fetch } from "./sources.ts";
import { keyId, type ParsedVendor, type Row, type Vendor } from "./types.ts";
import { VENDORS, VENDOR_SOURCES } from "./vendors.ts";
import { parseArchivedXai } from "./xai.ts";
import { CHAT_URL as ZAI_CHAT_URL, LAYOUT_URL as ZAI_LAYOUT_URL, parseArchivedZai } from "./zai.ts";

/** The vendors whose archived pages are read. */
export const HISTORY_VENDORS: readonly Vendor[] = VENDORS.filter((vendor) => VENDOR_SOURCES[vendor].archived);

export type HistoryIo = { fetchText: Fetch; fetchArchived: Fetch; out: (line: string) => void };
export type History = { rows: Row[]; /** Why older copies were not looked at, or null. */ stopped: string | null };

/** The other addresses of a vendor's page, such as a former one or that of its HTML form, whose archived copies are evidence as well. */
const OTHER_URLS: Partial<Record<Vendor, readonly string[]>> = {
  deepseek: ["https://api-docs.deepseek.com/quick_start/pricing"],
  google: [FORMER_GOOGLE_URL],
  groq: [GROQ_HTML_URL],
  // Until October 2026 the prices were on a page of their own, which the overview linked to.
  minimax: ["https://platform.minimax.io/docs/pricing/overview", "https://platform.minimax.io/docs/guides/pricing-paygo.md", "https://platform.minimax.io/docs/guides/pricing-paygo"],
  // Prices were on the models page before they had a page of their own, and the site has moved to docs.grok.com.
  xai: ["https://docs.x.ai/developers/pricing", "https://docs.x.ai/developers/models", "https://docs.grok.com/developers/pricing.md", "https://docs.grok.com/developers/pricing"],
  zai: ["https://docs.z.ai/guides/overview/pricing"],
};

/** The reader of a copy, for a vendor whose copies have forms today's page does not have. `current`: the pages it needs besides the copy, read as they are now. */
const COPY_READERS: Partial<Record<Vendor, { current?: readonly string[]; parse: (copy: string, ...current: string[]) => ParsedVendor }>> = {
  deepseek: { parse: (copy) => parseDeepSeek(asMarkdown(copy)) },
  minimax: { parse: parseArchivedMiniMax },
  xai: { parse: parseArchivedXai },
  zai: { current: [ZAI_CHAT_URL, ZAI_LAYOUT_URL], parse: parseArchivedZai },
};

/** `endedAt`: the time of the copy that ended the walk back, null while none did. */
type Candidate = { earliest: Row; oldestAgreeing: Copy | null; endedAt: string | null };
type Read = (copy: Copy) => Promise<ParsedVendor>;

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
    if (earliest.valid_from_basis === "first_seen" && earliest.amount !== null && inFirstRead) found.set(id, { earliest, oldestAgreeing: null, endedAt: null });
  }
  return found;
}

/** Reads one copy of a vendor's page with that vendor's parser. */
function copyReader(vendor: Vendor, idPages: readonly Copy[], io: HistoryIo): Read {
  const texts = new Map<string, string>();
  const textOf = async (copy: Copy): Promise<string> => {
    const text = texts.get(copy.digest) ?? (await io.fetchArchived(copy.link));
    texts.set(copy.digest, text);
    return text;
  };
  const currentPages = new Map<string, Promise<string>>();
  /** A page that only gives ids, as it is today. */
  const currentPage = (url: string): Promise<string> => {
    const page = currentPages.get(url) ?? io.fetchText(url);
    currentPages.set(url, page);
    return page;
  };
  const idsFor = async (copy: Copy): Promise<string> => {
    const distance = (other: Copy): number => Math.abs(Date.parse(other.time) - Date.parse(copy.time));
    if (idPages.length > 0) return textOf(idPages.reduce((a, b) => (distance(b) < distance(a) ? b : a)));
    return currentPage(DEPRECATIONS_URL);
  };
  const reader = COPY_READERS[vendor];
  return async (copy) => {
    if (reader) {
      const text = await textOf(copy);
      const current: string[] = [];
      for (const url of reader.current ?? []) current.push(await currentPage(url));
      try {
        return reader.parse(text, ...current);
      } catch (e) {
        throw new UnreadableCopy((e as Error).message);
      }
    }
    const pages = new Map([[sourceUrl(vendor), await textOf(copy)]]);
    if (vendor === "anthropic") pages.set(DEPRECATIONS_URL, await idsFor(copy));
    let missingPage: Error | null = null;
    const pageOf = async (url: string): Promise<string> => {
      try {
        return pages.get(url) ?? (await currentPage(url));
      } catch (e) {
        missingPage = e as Error;
        throw e;
      }
    };
    try {
      if (copy.link.endsWith(`/${GROQ_HTML_URL}`)) return parseGroqHtml(await textOf(copy));
      return await readVendor(vendor, pageOf);
    } catch (e) {
      // Without an id page nothing is known about the copy, so the walk must not go past it.
      if (missingPage) throw missingPage;
      throw new UnreadableCopy((e as Error).message);
    }
  };
}

type Walk = {
  vendor: Vendor;
  candidates: ReadonlyMap<string, Candidate>;
  firstRead: string;
  copies: readonly Copy[];
  read: Read;
  /** Whether a copy can move this price's start; a copy that can move none is not fetched. */
  concerns: (candidate: Candidate, copy: Copy) => boolean;
  /** Whether a page that does not list a price shows that there was none. */
  listsAll: boolean;
};

/** Takes each price back along the copies, newest first, until one ends it. */
async function walkBack({ vendor, candidates, firstRead, copies, read, concerns, listsAll }: Walk, io: HistoryIo): Promise<{ readable: number; stopped: string | null }> {
  let readable = 0;
  for (const copy of [...copies].sort((a, b) => b.time.localeCompare(a.time))) {
    const open = [...candidates].filter(([, c]) => (c.endedAt === null || copy.time > c.endedAt) && concerns(c, copy));
    if (open.length === 0) continue;
    let page: ParsedVendor;
    try {
      page = await read(copy);
    } catch (e) {
      if (!(e instanceof UnreadableCopy)) {
        // The copy may show another price, and a row once added stays: look no further back until it can be fetched.
        for (const [, candidate] of open) candidate.endedAt = copy.time;
        return { readable, stopped: `stopped at the copy ${copy.link}, run again to look further back: ${(e as Error).message}` };
      }
      io.out(`${vendor}: skipped the copy ${copy.link}: ${e.message}`);
      continue;
    }
    readable++;
    const listed = new Map(page.listed.map((l) => [keyId(l.key), l.steps]));
    /** Whether the copy shows another amount for the price this one is worked out from. That ends this one too, even where the copy says nothing of it. */
    const hasOtherBase = ({ earliest, oldestAgreeing }: Candidate): boolean => {
      const base = page.baseOf?.(earliest);
      const steps = base && listed.get(keyId(base));
      if (!steps) return false;
      const today = candidates.get(keyId(base))?.earliest.amount;
      return today == null || !listsThroughout(steps, today, copy.time, oldestAgreeing?.time ?? firstRead);
    };
    for (const [id, candidate] of open) {
      if (hasOtherBase(candidate)) {
        candidate.endedAt = copy.time;
        continue;
      }
      const steps = listed.get(id);
      if (!steps && (!listsAll || page.isSilentOn?.(candidate.earliest))) continue;
      if (listsThroughout(steps ?? [], candidate.earliest.amount!, copy.time, candidate.oldestAgreeing?.time ?? firstRead)) candidate.oldestAgreeing = copy;
      else candidate.endedAt = copy.time;
    }
  }
  return { readable, stopped: null };
}

/** The rows that give this vendor's prices an earlier start, from copies taken since a date ("YYYY-MM-DD"). */
export async function historyRows(prices: readonly Row[], vendor: Vendor, since: string, now: string, io: HistoryIo): Promise<History> {
  const byKey = rowsByKey(prices, vendor, "USD");
  const firstRead = firstReadOf([...byKey.values()].flat());
  if (firstRead === null) {
    io.out(`${vendor}: no price in the file to give an earlier start`);
    return { rows: [], stopped: null };
  }
  const copiesOf = async (url: string, per?: "day" | "hour"): Promise<Copy[]> =>
    (await listCopies(url, since, firstRead.slice(0, 10), io.fetchArchived, per)).filter((c) => c.time < firstRead);
  const candidates = candidatesOf(byKey, firstRead);
  const copies: Copy[] = [];
  for (const url of [sourceUrl(vendor), ...(OTHER_URLS[vendor] ?? [])]) copies.push(...(await copiesOf(url)));
  const idPages = vendor === "anthropic" && copies.length > 0 ? await listCopies(DEPRECATIONS_URL, since, now.slice(0, 10), io.fetchArchived) : [];
  const walk = await walkBack({ vendor, candidates, firstRead, copies, read: copyReader(vendor, idPages, io), concerns: () => true, listsAll: true }, io);
  const stops = [walk.stopped];
  let { readable } = walk;
  if (vendor === "anthropic") {
    // A model can be new for less than a day before the markdown page is archived, so every hour counts here.
    const htmlCopies = await copiesOf(HTML_URL, "hour");
    const ids = [...new Set([...candidates.values()].map((c) => c.earliest.model))];
    const html = await walkBack(
      {
        vendor,
        candidates,
        firstRead,
        copies: htmlCopies,
        read: async (copy) => {
          const text = await io.fetchArchived(copy.link);
          try {
            return parseAnthropicHtml(text, ids);
          } catch (e) {
            throw new UnreadableCopy((e as Error).message);
          }
        },
        concerns: ({ earliest, oldestAgreeing }, copy) => isInHtmlTable(earliest) && copy.time < earliest.valid_from && copy.time < (oldestAgreeing?.time ?? firstRead),
        listsAll: false,
      },
      io,
    );
    copies.push(...htmlCopies);
    readable += html.readable;
    stops.push(html.stopped);
  }
  const rows = [...candidates.values()].flatMap(({ earliest, oldestAgreeing }): Row[] =>
    oldestAgreeing && oldestAgreeing.time < earliest.valid_from ? [{ ...earliest, valid_from: oldestAgreeing.time, fetched_at: now, source: oldestAgreeing.link }] : [],
  );
  const oldest = rows.map((r) => r.valid_from).sort()[0];
  io.out(`${vendor}: ${rows.length} earlier rows added${oldest ? `, the oldest from ${oldest}` : ""}; ${copies.length} archived copies since ${since}, ${readable} read`);
  return { rows, stopped: stops.filter((stop) => stop !== null).join("; ") || null };
}
