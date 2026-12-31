// Reads the vendors' token prices and the ECB's exchange rates into one JSON file, by adding rows only (trustmybot/tmb#840).
//   bun scripts/price-list/index.ts <file> [--accept <vendor|ecb>]...   update the file (a missing file starts empty)
//   bun scripts/price-list/index.ts <file> --history-since <YYYY-MM-DD>  only give prices an earlier start, from archived pages
//   bun scripts/price-list/index.ts --check <file>                      check that the file is whole and in the written form
// Each source is read on its own: one that cannot be read, or changes implausibly, changes nothing, prints
// "<source>: <reason>" on stderr and makes the exit code 1, while the others are still written. --accept lets a named
// source through the plausibility rules only. When only a few OpenRouter prices jump, the models they belong to are held
// back instead: they get no row and each jump is named on stderr, while its other prices are written. A held
// price makes the exit code 1 only when the run before did not hold it: held.json, beside the file, keeps the known ones.
// Nothing from a page is run or put in a command.
import { existsSync, readFileSync } from "node:fs";
import { fetchArchived } from "./archive.ts";
import { dayOf } from "./ecb.ts";
import { emptyFile, parseFile, problems, readFile, serialize, writeAtomic } from "./file.ts";
import { heldAfter, heldPath, readHeld, serializeHeld, type Held } from "./held.ts";
import { HISTORY_VENDORS, historyRows } from "./history.ts";
import { rowsToAdd } from "./merge.ts";
import { ecbImplausible, vendorImplausible, type Jump } from "./plausibility.ts";
import { SOURCE_NAMES, fetchText, readEcb, readVendor, sourceUrl, type Fetch, type SourceName } from "./sources.ts";
import { keyId, type PriceFile } from "./types.ts";

export type Io = { fetchText: Fetch; fetchArchived: Fetch; now: () => Date; out: (line: string) => void; err: (line: string) => void };
export const realIo: Io = { fetchText, fetchArchived: (url) => fetchArchived(url), now: () => new Date(), out: (l) => console.log(l), err: (l) => console.error(l) };

const USAGE = "usage: bun scripts/price-list/index.ts <file> [--accept <vendor|ecb>]...\n       bun scripts/price-list/index.ts <file> --history-since <YYYY-MM-DD>\n       bun scripts/price-list/index.ts --check <file>";

export type Args = { file: string; check: boolean; accept: Set<SourceName>; historySince?: string };

/** The round trip refuses a day no calendar has, such as February 30, which Date.parse may roll over. */
function isDate(text: string): boolean {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : NaN;
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}

export function parseArgs(argv: string[]): Args | string {
  let file: string | null = null;
  let check = false;
  let historySince: string | undefined;
  const accept = new Set<SourceName>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--check") {
      check = true;
      const next = argv[++i];
      if (!next || next.startsWith("--") || file) return USAGE;
      file = next;
    } else if (arg === "--accept") {
      const name = argv[++i] as SourceName | undefined;
      if (!name || !SOURCE_NAMES.includes(name)) return `--accept takes one of ${SOURCE_NAMES.join(", ")}, got ${name ?? "nothing"}\n${USAGE}`;
      accept.add(name);
    } else if (arg === "--history-since") {
      historySince = argv[++i];
      if (!historySince || !isDate(historySince)) return `--history-since takes a date as YYYY-MM-DD, got ${historySince ?? "nothing"}\n${USAGE}`;
    } else if (arg.startsWith("--") || file) return USAGE;
    else file = arg;
  }
  if (!file || [check, accept.size > 0, historySince !== undefined].filter(Boolean).length > 1) return USAGE;
  return { file, check, accept, ...(historySince !== undefined && { historySince }) };
}

type Outcome = { name: SourceName; value: Awaited<ReturnType<typeof readVendor>> | Awaited<ReturnType<typeof readEcb>> } | { name: SourceName; error: string };

async function readAll(io: Io): Promise<Outcome[]> {
  return Promise.all(
    SOURCE_NAMES.map(async (name): Promise<Outcome> => {
      try {
        return { name, value: name === "ecb" ? await readEcb(io.fetchText) : await readVendor(name, io.fetchText) };
      } catch (e) {
        return { name, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}

/** The line stderr names a held price in, with the cache lifetime and prompt sizes that tell it from the model's others. */
function describeJump({ key, was, is, from }: Jump, when: string): string {
  const ttl = key.cache_ttl ? ` ${key.cache_ttl}` : "";
  const over = key.prompt_over === null ? "" : `, prompt over ${key.prompt_over}`;
  const upTo = key.prompt_up_to === null ? "" : `, prompt up to ${key.prompt_up_to}`;
  const price = `${key.model} ${key.kind}${ttl} (${key.tier}${over}${upTo}) ${was} -> ${is}${from ? ` from ${from}` : ""}`;
  return `openrouter: held back ${price}, ${when}; nothing is written for this model: check the page, then run with --accept openrouter`;
}

/** The file after one source's read and the jumps whose models it holds back, or the reason it changes nothing. */
function apply(file: PriceFile, outcome: Outcome, accepted: boolean, now: string, io: Io): { file: PriceFile; held: Jump[] } | string {
  if ("error" in outcome) return outcome.error;
  const { name, value } = outcome;
  let next: PriceFile;
  let held: Jump[] = [];
  if (name === "ecb") {
    const feed = value as Awaited<ReturnType<typeof readEcb>>;
    const days = file.exchange_rates.days;
    const last = days.at(-1);
    if (last && feed.date < last.date) return `the feed's date ${feed.date} is older than the file's latest day ${last.date}`;
    const isNew = !last || feed.date > last.date;
    if (isNew && !accepted) {
      const why = ecbImplausible(last, feed);
      if (why) return `refused: ${why}; check the feed, then run with --accept ecb`;
    }
    next = { ...file, exchange_rates: { source: sourceUrl("ecb"), checked_at: now, days: isNew ? [...days, dayOf(feed, now)] : days } };
    io.out(`ecb: ${isNew ? `day ${feed.date} added` : `day ${feed.date} already in the file`}`);
  } else {
    const parsed = value as Awaited<ReturnType<typeof readVendor>>;
    if (!accepted) {
      const found = vendorImplausible(file.prices, name, parsed, now);
      if (typeof found === "string") return `refused: ${found}; check the page, then run with --accept ${name}`;
      held = found ?? [];
    }
    // A held model leaves both sides: listed on one only, it would get a row, a null one when the page's side is gone.
    const heldModels = new Set(held.map((j) => j.key.model));
    const prices = file.prices.filter((r) => !heldModels.has(r.model));
    const listed = parsed.listed.filter((l) => !heldModels.has(l.key.model));
    const added = rowsToAdd(prices, { ...parsed, listed }, { vendor: name, currency: "USD", source: sourceUrl(name), now });
    next = { ...file, vendors: { ...file.vendors, [name]: { source: sourceUrl(name), checked_at: now } }, prices: [...file.prices, ...added] };
    io.out(`${name}: ${added.length} rows added, ${parsed.listed.length} prices listed, ${parsed.skipped.length} models skipped`);
    for (const s of parsed.skipped) io.out(`${name}: skipped ${s.model}: ${s.reason}`);
  }
  const found = problems(next);
  return found.length > 0 ? `the result is not a whole price file, nothing written for it:\n${found.join("\n")}` : { file: next, held };
}

/** Adds the earlier rows archived pages give, vendor by vendor so the archive gets one request at a time. */
async function addHistory(file: PriceFile, since: string, now: string, io: Io): Promise<{ file: PriceFile; failed: boolean }> {
  let failed = false;
  for (const vendor of HISTORY_VENDORS) {
    try {
      const { rows, stopped } = await historyRows(file.prices, vendor, since, now, io);
      const next = { ...file, prices: [...file.prices, ...rows] };
      const found = problems(next);
      if (found.length > 0) throw new Error(`the result is not a whole price file, nothing written for it:\n${found.join("\n")}`);
      file = next;
      if (stopped) throw new Error(stopped);
    } catch (e) {
      io.err(`${vendor}: ${e instanceof Error ? e.message : String(e)}`);
      failed = true;
    }
  }
  return { file, failed };
}

export async function main(argv: string[], io: Io = realIo): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    io.err(args);
    return 2;
  }
  if (args.check) {
    try {
      const file = parseFile(readFileSync(args.file, "utf8"), args.file);
      io.out(`${args.file}: ${file.prices.length} price rows, ${file.exchange_rates.days.length} exchange rate days`);
      return 0;
    } catch (e) {
      io.err((e as Error).message);
      return 1;
    }
  }
  let before: string | null;
  let file: PriceFile;
  try {
    before = existsSync(args.file) ? readFileSync(args.file, "utf8") : null;
    file = before === null ? emptyFile() : readFile(args.file);
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  }
  const now = io.now().toISOString();
  if (args.historySince !== undefined) {
    if (before === null) {
      io.err(`${args.file} does not exist: --history-since adds to the prices a file already has`);
      return 1;
    }
    const history = await addHistory(file, args.historySince, now, io);
    const text = serialize(history.file);
    if (text !== before) writeAtomic(args.file, text);
    return history.failed ? 1 : 0;
  }
  let failed = false;
  let anyRead = false;
  const heldFile = heldPath(args.file);
  let known: Held[] = [];
  try {
    known = readHeld(heldFile);
  } catch (e) {
    io.err(`${(e as Error).message}; no held price counts as known, and it is written anew`);
    failed = true;
  }
  let held = known;
  for (const outcome of await readAll(io)) {
    let result: ReturnType<typeof apply>;
    try {
      result = apply(file, outcome, args.accept.has(outcome.name), now, io);
    } catch (e) {
      result = e instanceof Error ? e.message : String(e);
    }
    if (typeof result === "string") {
      io.err(`${outcome.name}: ${result}`);
      failed = true;
      if (outcome.name === "openrouter") for (const h of known) io.err(describeJump({ key: h, was: h.was, is: h.is }, `known since ${h.since.slice(0, 10)}, not read today`));
    } else {
      file = result.file;
      anyRead = true;
      if (outcome.name !== "openrouter") continue; // the only source whose prices are held back one by one
      held = heldAfter(known, result.held, now);
      const knownSince = new Map(known.map((h) => [keyId(h), h.since.slice(0, 10)]));
      for (const jump of result.held) {
        const since = knownSince.get(keyId(jump.key));
        io.err(describeJump(jump, since ? `known since ${since}` : `new on ${now.slice(0, 10)}`));
        if (!since) failed = true;
      }
    }
  }
  const after = serialize(file);
  if (anyRead && after !== before) writeAtomic(args.file, after);
  // After the price file: a run cut short between the two is red again, never silently green.
  if (held.length > 0 || existsSync(heldFile)) writeAtomic(heldFile, serializeHeld(held));
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
